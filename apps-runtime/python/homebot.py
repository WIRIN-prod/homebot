"""What an app's main.py imports: from homebot import app, step, secret, data_dir, notify, ask, start, run_state, result."""
import functools
import inspect
import json
import os
import time
from pathlib import Path

import httpx
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

import record

data_dir = Path(os.environ.get("HOMEBOT_DATA", "/data"))  # the only folder that is kept
_config = Path(os.environ.get("HOMEBOT_CONFIG", "/homebot"))  # app.json and secrets.json, written by Homebot


def _read(name):
    # read on every use, so a changed setting or secret needs no restart
    try:
        return json.loads((_config / name).read_text())
    except FileNotFoundError:
        return {}


record.configure(_read, data_dir)
record.keep_prints()


def secret(name):
    value = _read("secrets.json").get(name)
    if not value:
        raise RuntimeError(f'Secret "{name}" is not set. Add it on the app\'s page in Homebot.')
    return value


def _homebot(what, body, timeout=30):
    """A call to Homebot's ask endpoint, with the key that is this app's own."""
    at = _read("ask.json")
    if not at:
        raise RuntimeError("This app cannot reach Homebot: its ask endpoint is not set up (see the guide).")
    for wait in (5, 15, 40, 0):  # Homebot restarts now and then; only a failed connection is tried again, so nothing is sent twice
        try:
            r = httpx.post(f"{at['url']}/{what}/{at['app']}", json=body, headers={"authorization": f"Bearer {at['key']}"}, timeout=timeout)
            break
        except (httpx.ConnectError, httpx.ConnectTimeout):
            if not wait:
                raise
            time.sleep(wait)
    if r.is_error:
        try:
            why = r.json()["error"]
        except Exception:
            why = r.text
        raise RuntimeError(f"Homebot refused: {why}")
    return r.json()


def notify(title: str, text: str = "", link: str = "") -> None:
    """Send the user a notification. link: the Homebot page a tap opens, such as "/?app=my-app"; the app's own page when empty."""
    if not title.strip():
        raise ValueError("A notification needs a title.")
    if link and link != "/" and not link.startswith("/?"):
        raise ValueError('A link opens a Homebot page, like "/?app=my-app".')
    if os.environ.get("HOMEBOT_TEST"):
        print(f"Notification (a test, not sent): {title} | {text} | {link or 'the app page'}")
        return
    answer = _homebot("notify", {"title": title, "text": text, "link": link})
    print(f"Notification sent: {title}" if answer["sent"] else f"Notification not sent, {answer['why']}: {title}")


def ask(prompt: str, system: str = None, model: str = "sonnet") -> str:
    """One question to Claude: text in, text out. Works when the app's Claude switch is on, up to its daily limit."""
    if os.environ.get("HOMEBOT_TEST"):
        return "(a test: Claude was not asked)"
    return _homebot("ask", {"prompt": prompt, "system": system, "model": model}, timeout=250)["text"]


def _flows(method, path, **kwargs):
    # the app's own flows, served beside the page (homebot_flows.py)
    r = httpx.request(method, f"http://127.0.0.1:{os.environ.get('HOMEBOT_CONTROL_PORT', '8001')}{path}", timeout=30, **kwargs)
    if r.is_error:
        raise RuntimeError(r.json().get("error", r.text))
    return r.json()


def start(flow: str, /, **params) -> str:
    """Start one of the app's flows in the background, by its function's name. Returns the run's id."""
    by = record.run_now.get()  # a flow started by another keeps its trigger
    return _flows("POST", f"/run/{flow}?trigger={by.trigger if by else 'page'}", json=params)["run"]


def run_state(run: str) -> dict:
    """{"run", "state": "SCHEDULED" | "RUNNING" | "COMPLETED" | "FAILED" | ..., "message"}"""
    return _flows("GET", f"/runs/{run}")


def result(value):
    """As in the old apps: logs value as the run's result. It must be JSON, up to 100 kB. Returns value."""
    text = json.dumps(value)
    if len(text) > 100_000:
        raise ValueError("result() takes up to 100 kB of JSON.")
    try:
        from prefect import get_run_logger

        get_run_logger().info("HOMEBOT_RESULT " + text)
    except Exception:  # outside a flow run
        print("HOMEBOT_RESULT " + text)
    return value


def step(fn):
    """A step shown on the canvas. Keyword-only arguments with defaults are its settings."""
    signature = inspect.signature(fn)
    names = [p.name for p in signature.parameters.values() if p.kind is p.KEYWORD_ONLY and p.default is not p.empty]

    def given(args, kwargs):  # the step's input, as the record shows it: without its settings
        try:
            return {k: v for k, v in signature.bind_partial(*args, **kwargs).arguments.items() if k not in names}
        except TypeError:
            return {"args": args}

    def filled(kwargs):
        saved = _read("app.json").get("settings", {}).get(fn.__name__, {})
        return {**{n: saved[n] for n in names if n in saved}, **kwargs}

    if inspect.iscoroutinefunction(fn):
        async def run(*args, **kwargs):
            with record.stepping(fn.__name__, lambda: given(args, kwargs)) as entry:
                out = await fn(*args, **filled(kwargs))
                if entry is not None:
                    entry["output"] = record.shown(out)
                return out
    else:
        def run(*args, **kwargs):
            with record.stepping(fn.__name__, lambda: given(args, kwargs)) as entry:
                out = fn(*args, **filled(kwargs))
                if entry is not None:
                    entry["output"] = record.shown(out)
                return out
    return functools.wraps(fn)(run)


def _hide_secrets(text):
    try:
        return record.hide(text)
    except Exception:
        return "The app failed, and its secrets file cannot be read."


def _error(status, message):
    return JSONResponse({"error": message[:2000]}, status_code=status)


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)  # /docs belongs to the app's own page
app.add_middleware(record.Recorded)


@app.exception_handler(Exception)
async def _failed(request, e):
    return _error(500, _hide_secrets(f"{type(e).__name__}: {e}"))


@app.exception_handler(HTTPException)
async def _refused(request, e):
    return _error(e.status_code, str(e.detail))


@app.exception_handler(RequestValidationError)
async def _invalid(request, e):
    return _error(422, "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors()))


@app.get("/_homebot/health")
def _health():
    return {"ok": True}
