"""What an app's main.py imports: from homebot import app, step, secret, data_dir."""
import functools
import inspect
import json
import os
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

data_dir = Path(os.environ.get("HOMEBOT_DATA", "/data"))  # the only folder that is kept
_config = Path(os.environ.get("HOMEBOT_CONFIG", "/homebot"))  # app.json and secrets.json, written by Homebot


def _read(name):
    # read on every use, so a changed setting or secret needs no restart
    try:
        return json.loads((_config / name).read_text())
    except FileNotFoundError:
        return {}


def secret(name):
    value = _read("secrets.json").get(name)
    if not value:
        raise RuntimeError(f'Secret "{name}" is not set. Add it on the app\'s page in Homebot.')
    return value


def step(fn):
    """A step shown on the canvas. Keyword-only arguments with defaults are its settings."""
    names = [p.name for p in inspect.signature(fn).parameters.values() if p.kind is p.KEYWORD_ONLY and p.default is not p.empty]

    def filled(kwargs):
        saved = _read("app.json").get("settings", {}).get(fn.__name__, {})
        return {**{n: saved[n] for n in names if n in saved}, **kwargs}

    if inspect.iscoroutinefunction(fn):
        async def run(*args, **kwargs):
            return await fn(*args, **filled(kwargs))
    else:
        def run(*args, **kwargs):
            return fn(*args, **filled(kwargs))
    return functools.wraps(fn)(run)


def _hide_secrets(text):
    try:
        for value in _read("secrets.json").values():
            if isinstance(value, str) and len(value) >= 4:
                text = text.replace(value, "•••")
    except Exception:
        return "The app failed, and its secrets file cannot be read."
    return text


def _error(status, message):
    return JSONResponse({"error": message[:2000]}, status_code=status)


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)  # /docs belongs to the app's own page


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
