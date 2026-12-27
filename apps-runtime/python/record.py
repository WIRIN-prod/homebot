"""The record of what ran in this app: each run with its steps, told to Homebot (agents/app-runs.js keeps it).

A run is reported whole, again after every change: it waits in data/.homebot/outbox/ until Homebot has it, so a restart
on either side loses nothing, and the same report twice does no harm. Writing is all a page click waits for; the page
server sends beside it. A flow run is a process of its own and leaves its report in the same folder.
"""
import contextlib
import contextvars
import json
import logging
import os
import sys
import threading
import time
import uuid
import urllib.request
from urllib.parse import quote

STEPS, TEXT, LOG, VALUE, ITEMS, WAITING = 50, 2000, 4000, 4000, 50, 200
NODES = 2000  # values looked at in one input or output: more than the record can hold
BEAT = 20  # a run that is going reports again this often; Homebot closes one that has gone silent

run_now = contextvars.ContextVar("homebot_run", default=None)
step_now = contextvars.ContextVar("homebot_step", default=None)
learned = set()  # secrets the app itself saved or loaded, which secrets.json does not hold
_open, _lock, _wake = set(), threading.RLock(), threading.Event()
_beating = False


def configure(read_file, data_dir):
    """homebot.py hands over how it reads app.json and the like, and the folder that is kept."""
    global _read, _outbox
    _read, _outbox = read_file, data_dir / ".homebot" / "outbox"


def load_saved():
    """Adds the values the app keeps in its Prefect Secret blocks, for a process that never loaded them itself."""
    body = {"block_types": {"slug": {"any_": ["secret"]}}, "include_secrets": True, "limit": 200}
    try:
        asked = urllib.request.Request("http://127.0.0.1:4200/api/block_documents/filter", json.dumps(body).encode(), {"content-type": "application/json"})
        with urllib.request.urlopen(asked, timeout=2) as answer:
            for block in json.load(answer):
                value = (block.get("data") or {}).get("value")
                if isinstance(value, str):
                    learned.add(value)
    except Exception:
        pass  # an app without flows has no Prefect


def hiding():
    """A hide() that reads the secrets once, for however many strings are then hidden."""
    values = [v for v in [*_read("secrets.json").values(), *learned] if isinstance(v, str) and len(v) >= 4]
    # also as they look inside JSON and in an address
    forms = {f for v in values for f in (v, json.dumps(v)[1:-1], json.dumps(v, ensure_ascii=False)[1:-1], quote(v, safe="", errors="replace"))}
    ordered = sorted(forms, key=len, reverse=True)

    def hidden(text):
        for form in ordered:
            text = text.replace(form, "•••")
        return text

    return hidden


def hide(text):
    return hiding()(text)


def _safe(text):
    """For what is cut as it is kept: hidden first, so no half of a secret is left at the cut."""
    try:
        return hide(text)
    except Exception:
        return ""


def cut(text, n=TEXT):
    return text if len(text) <= n else text[: n - 7] + "… (cut)"


def _plain(value, hidden, left, depth=0):
    left[0] -= 1
    if left[0] < 0:
        return "…"
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if value - value == 0 else str(value)  # JSON has no NaN
    if isinstance(value, str):
        return cut(hidden(value))  # secrets first, so no half of one is left
    if isinstance(value, (bytes, bytearray)):
        return f"({len(value)} bytes)"
    if depth > 6:
        return "…"
    if hasattr(value, "model_dump"):
        value = value.model_dump()
    if isinstance(value, dict):
        return {cut(hidden(str(k)), 200): _plain(value[k], hidden, left, depth + 1) for k, _ in zip(value, range(ITEMS))}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_plain(x, hidden, left, depth + 1) for x, _ in zip(value, range(ITEMS))]
    return cut(hidden(repr(value)))


def shown(value):
    """A value as the record keeps it: JSON, cut, without secrets."""
    try:
        plain = _plain(value, hiding(), [NODES])
        text = json.dumps(plain, ensure_ascii=False)
        return plain if len(text) <= VALUE else cut(text, VALUE)
    except Exception:
        return "(cannot be shown)"


def _rehide(value, hidden):
    if isinstance(value, str):
        return hidden(value)
    if isinstance(value, dict):
        return {hidden(k): _rehide(v, hidden) for k, v in value.items()}
    return [_rehide(v, hidden) for v in value] if isinstance(value, list) else value


def _on():
    """Whether there is a way to Homebot (a test has none, and nothing is recorded)."""
    try:
        return bool(_read("ask.json"))
    except Exception:  # half written, say: this run goes without a record
        return False


def _now():
    return int(time.time() * 1000)


def _finished(part, hidden):
    """A step or a run as it is sent: what it holds may include a secret learned after it was kept."""
    out = {k: v for k, v in part.items() if k != "steps"}
    for key, size in (("log", LOG), ("error", TEXT)):
        if key in out:
            out[key] = cut(hidden(out[key]), size)
    for key in ("input", "output"):
        if key in out and learned:
            out[key] = _rehide(out[key], hidden)
    return out


class Run:
    """One run. Nothing is kept until it has a step or an error, unless it is opened at once."""

    def __init__(self, trigger, name, run=None, prints=False):
        self.trigger, self.name, self.id = trigger, name, run
        self.prints = prints  # a flow's own prints are part of it; a page request's are not
        self.record, self.seq, self.file = None, 0, None
        self.over = False

    def open(self):
        global _beating
        with _lock:
            if self.record is not None or not _on():
                return
            name = self.name() if callable(self.name) else self.name
            self.record = {"run": self.id or uuid.uuid4().hex, "trigger": self.trigger, "name": name,
                           "version": int(os.environ.get("HOMEBOT_VERSION") or 0), "status": "running", "started": _now(), "steps": []}
            if self.over:  # first step after end(): nothing will end it again, so it is kept as ended
                self.record.update(status="ok", ended=self.record["started"])
                return
            _open.add(self)
            if not _beating:
                _beating = True
                threading.Thread(target=_beat, daemon=True).start()

    def add_step(self, name, given):
        self.open()
        if self.record is None:
            return None
        if len(self.record["steps"]) >= STEPS:
            self.record["dropped"] = self.record.get("dropped", 0) + 1
            return None
        entry = {"name": name, "status": "running", "started": _now(), "input": shown(given)}
        self.record["steps"].append(entry)
        self.save()
        return entry

    def fail(self, error):
        self.open()
        if self.record is not None:
            self.record.update(status="failed", error=_safe(error)[:10 * TEXT])

    def end(self):
        with _lock:  # a step in another thread may be opening the run
            self.over = True
        if self.record is None:
            return
        if self.record["status"] == "running":
            self.record["status"] = "ok"
        self.record["ended"] = _now()
        _open.discard(self)
        self.save()

    def save(self):
        """Never breaks the app: a full disk or an odd value only costs the record."""
        try:
            with _lock:
                self.seq = max(self.seq + 1, time.time_ns() // 1000)
                hidden = hiding()
                record = {**_finished(self.record, hidden), "seq": self.seq, "steps": [_finished(s, hidden) for s in list(self.record["steps"])]}
                body = json.dumps(record)
                if len(body) > 300_000:  # more than Homebot takes
                    record["steps"] = [{k: v for k, v in s.items() if k not in ("input", "output", "log")} for s in record["steps"]]
                    body = json.dumps(record)
                _outbox.mkdir(parents=True, exist_ok=True)
                if self.file is None:  # Homebot has been away a long time: the oldest go
                    for old in sorted(_outbox.glob("*.json"), key=_seq_of)[: -WAITING]:
                        old.unlink(missing_ok=True)
                part = _outbox / f".{record['run']}.tmp"
                part.write_text(body)
                before, self.file = self.file, _outbox / f"{record['run']}.{self.seq}.json"
                os.replace(part, self.file)
                if before is not None:
                    before.unlink(missing_ok=True)
            _wake.set()
        except Exception as e:
            print(f"record: this run could not be kept: {type(e).__name__}", file=sys.stderr)


def _beat():
    while True:
        time.sleep(BEAT)
        for run in list(_open):
            run.save()


@contextlib.contextmanager
def stepping(name, given):
    """Around one step: yields what is kept of it (None when there is no record); given() is its input."""
    run, outer = run_now.get(), step_now.get()
    if run is None or (outer is not None and outer["name"] == name):  # @task over @step is one step
        yield None
        return
    entry = run.add_step(name, given())
    token = step_now.set(entry)
    try:
        yield entry
        if entry is not None and entry["status"] == "running":
            entry["status"] = "ok"
    except BaseException as e:
        if entry is not None:
            entry.update(status="failed", error=_safe(f"{type(e).__name__}: {e}")[:10 * TEXT])
        raise
    finally:
        step_now.reset(token)
        if entry is not None:
            entry["ended"] = _now()
            run.save()


def printed(text):
    entry = step_now.get()
    if entry is None:
        run = run_now.get()
        entry = run.record if run is not None and run.prints else None
    if entry is not None and len(entry.get("log", "")) < 2 * LOG:  # some room, so hiding comes before the cut
        entry["log"] = _safe(entry.get("log", "") + text)[: 2 * LOG]


class _Tee:
    def __init__(self, stream):
        self.stream = stream

    def write(self, text):
        printed(text)
        return self.stream.write(text)

    def __getattr__(self, name):
        return getattr(self.stream, name)


def keep_prints():
    if not isinstance(sys.stdout, _Tee):
        sys.stdout = _Tee(sys.stdout)


class Lines(logging.Handler):
    """What the app's own code logs in a flow (get_run_logger, log_prints), without Prefect's own messages."""

    def emit(self, entry):
        if "/site-packages/prefect/" not in entry.pathname or entry.funcName == "print_as_log":
            printed(entry.getMessage() + "\n")


class Recorded:
    """The page server's part: each request is a run by a page click, kept if it runs a step or fails."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["path"].startswith("/_homebot/"):
            return await self.app(scope, receive, send)
        # the route's pattern, known by the time a step asks: /api/items/{item_id}, not every item
        run = Run("page", lambda: f"{scope['method']} {getattr(scope.get('route'), 'path', scope['path'])}")
        token = run_now.set(run)
        try:
            await self.app(scope, receive, send)
        except Exception as e:
            run.fail(f"{type(e).__name__}: {e}")
            raise
        finally:
            run.end()
            run_now.reset(token)


def _seq_of(file):
    return int(file.name.split(".")[1])


def send():
    """Everything that waits, the newest report of each run. False when Homebot did not take one."""
    import httpx

    at = _read("ask.json")
    if not at or not _outbox.is_dir():
        return True
    runs = {}
    for file in sorted(_outbox.glob("*.json"), key=_seq_of):
        runs.setdefault(file.name.split(".")[0], []).append(file)
    for files in runs.values():
        try:
            body = files[-1].read_bytes()
        except FileNotFoundError:
            continue  # a newer one has taken its place
        r = httpx.post(f"{at['url']}/record/{at['app']}", content=body, timeout=10,
                       headers={"authorization": f"Bearer {at['key']}", "content-type": "application/json"})
        if r.status_code not in (200, 400, 413):  # 400 and 413 would never be taken
            return False
        for file in files:
            file.unlink(missing_ok=True)
    return True


def _send_forever():
    while True:
        _wake.wait(1)  # a flow run leaves its reports without waking this
        _wake.clear()
        try:
            taken = send()
        except Exception:
            taken = False
        if not taken:
            time.sleep(5)


def start_sending():
    threading.Thread(target=_send_forever, daemon=True).start()
