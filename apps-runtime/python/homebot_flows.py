"""The flows of one app: a Prefect server and runner on 127.0.0.1, and port 8001, which Homebot and the app's own backend call.

The runner starts this beside the page when app.json says "flows". app.json and secrets.json are applied again whenever
they change, so a new schedule, setting or secret needs no restart.
"""
import asyncio
import base64
import fcntl
import hashlib
import hmac
import importlib
import inspect
import json
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

API = "http://127.0.0.1:4200/api"
FINAL = ("COMPLETED", "FAILED", "CRASHED", "CANCELLED")
DATA = Path(os.environ.get("HOMEBOT_DATA", "/data")) / ".homebot"
# before Prefect is imported; the server, the runner and every flow run get the same
os.environ.update(
    PREFECT_API_URL=API,
    PREFECT_HOME=str(DATA / "prefect"),
    PREFECT_SERVER_UI_ENABLED="false",
    PREFECT_SERVER_ANALYTICS_ENABLED="false",
    PREFECT_SERVER_SERVICES_DB_VACUUM_ENABLED="events,flow_runs",
    PREFECT_SERVER_SERVICES_DB_VACUUM_RETENTION_PERIOD="2592000",  # Homebot keeps the history; this is 30 days
    PREFECT_RUNNER_POLL_FREQUENCY="2",
    # registering a flow drops its coming runs; they are back within seconds, not a minute, so a woken app misses none
    PREFECT_SERVER_SERVICES_SCHEDULER_LOOP_SECONDS="5",
)

import httpx  # noqa: E402
from cryptography.fernet import Fernet  # noqa: E402  (as Prefect encrypts its blocks)
from prefect._vendor.croniter import croniter  # noqa: E402  (what Prefect reads a schedule with)

import homebot  # noqa: E402
import runner  # noqa: E402

state = "starting"  # or "waiting" (another container of this app still holds the flows), or "ready"
flows = {}  # function name: flow
ids = {}  # function name: deployment id
hooking = threading.Lock()


def api(method, path, body=None):
    for attempt in range(1, 6):
        r = httpx.request(method, API + path, json=body, timeout=30)
        if r.status_code != 503:  # its SQLite file is briefly busy
            break
        time.sleep(attempt * 0.4)
    r.raise_for_status()
    return r.json() if r.content else None


def load():
    folder = Path(os.environ.get("HOMEBOT_APP", "/app"))
    os.chdir(folder)
    paths = [str(Path(__file__).parent), str(folder / "packages"), str(folder)]
    os.environ["PYTHONPATH"] = os.pathsep.join(paths)  # for the process each run gets
    sys.path[1:1] = paths[1:]
    module = importlib.import_module("flows" if runner.backend() == "server.js" else "main")
    from prefect import Flow

    found = {f.fn.__name__: f for f in vars(module).values() if isinstance(f, Flow)}
    if not found:
        sys.exit('app.json says "flows", but there is no @flow')
    return found


def manifest():
    m = homebot._read("app.json")
    for name in [*m.get("schedules", {}), *([m["webhook"]] if m.get("webhook") else [])]:
        if name not in flows:
            raise ValueError(f'app.json: there is no flow called "{name}"')
    return m


def encryption_key():
    """The key of the app's secrets in Prefect, made from one that is not in the data folder. None without one."""
    key = homebot._read("control.json").get("key")
    return base64.urlsafe_b64encode(hmac.new(key.encode(), b"prefect", hashlib.sha256).digest()).decode() if key else None


def seal(database, key):
    """Blocks written under the key Prefect kept beside them are encrypted again with ours, and that key is removed."""
    if not database.exists():
        return
    db = sqlite3.connect(database)
    try:
        with db:  # all of it, or none
            kept = db.execute("select value from configuration where key = 'ENCRYPTION_KEY'").fetchone()
            if not kept:
                return
            old, new = Fernet(json.loads(kept[0])["fernet_key"]), Fernet(key)
            for block, data in db.execute("select id, data from block_document").fetchall():
                value = json.loads(data)
                if isinstance(value, str):
                    value = new.encrypt(old.decrypt(value.encode())).decode()
                    db.execute("update block_document set data = ? where id = ?", (json.dumps(value), block))
            db.execute("delete from configuration where key = 'ENCRYPTION_KEY'")
        db.execute("vacuum")  # so the old key is not left in a free page
    finally:
        db.close()


def sync_secrets():
    """A value typed in Homebot goes into the app's own Prefect once. What the app saves later stays until another is typed."""
    from prefect.blocks.system import Secret

    record = DATA / "seeded.json"
    seeded = json.loads(record.read_text()) if record.exists() else {}
    typed = {n: v for n, v in homebot._read("secrets.json").items() if isinstance(v, str) and v}
    key = (encryption_key() or "").encode()
    now = {n: hmac.new(key, v.encode(), hashlib.sha256).hexdigest() for n, v in typed.items()}
    for name, value in typed.items():
        # an unkeyed digest is one written before: the same value is not typed anew, so what the app saved since stays
        if seeded.get(name) not in (now[name], hashlib.sha256(value.encode()).hexdigest()):
            Secret(value=value).save(name, overwrite=True)
    for name in seeded.keys() - typed.keys():
        r = httpx.get(f"{API}/block_types/slug/secret/block_documents/name/{name}", timeout=30)
        if r.is_success:
            api("DELETE", f"/block_documents/{r.json()['id']}")
    record.write_text(json.dumps(now))


def mark():
    """A time from before Prefect drops the coming runs, on disk until they are laid out again: a stop in between loses none."""
    file = DATA / "since"
    if not file.exists():
        new = DATA / "since.new"
        new.write_text(datetime.now(timezone.utc).isoformat())
        new.replace(file)
    return file.read_text()


def lay_out_from(since, cron, zone):
    """No earlier than the latest time the schedule was due, so that one missed run is made, however old the mark is."""
    # shortcut: in the hour the clocks go back, a mark kept through a failure can still make several; once a year
    latest = croniter(cron, datetime.now(ZoneInfo(zone))).get_prev(datetime)
    return max(datetime.fromisoformat(since), latest).isoformat()


def sync_deployments():
    m = manifest()
    since = mark()
    quiet = bool(m.get("paused") or os.environ.get("HOMEBOT_TEST"))
    for name, flow in flows.items():
        d = api("GET", f"/deployments/{ids[name]}")
        takes = inspect.signature(flow.fn).parameters
        params = {k: v for k, v in m.get("settings", {}).get(name, {}).items() if k in takes}
        if d["parameters"] != params:
            api("PATCH", f"/deployments/{d['id']}", {"parameters": params})
        s = m.get("schedules", {}).get(name, {})
        want = [(s["cron"], s.get("timezone") or "UTC", not quiet)] if s.get("cron") else []
        has = [(x["schedule"].get("cron"), x["schedule"].get("timezone"), x["active"]) for x in d["schedules"]]
        if want == has:
            pass  # writing it again would drop a run that is due but not yet taken
        elif want:
            cron, zone, active = want[0]
            api("PATCH", f"/deployments/{d['id']}", {"schedules": [{"active": active, "schedule": {"cron": cron, "timezone": zone}}]})
        else:
            for x in d["schedules"]:  # an empty list changes nothing
                api("DELETE", f"/deployments/{d['id']}/schedules/{x['id']}")
        if want:
            # registering or changing a flow dropped its coming runs: laid out now, not when Prefect's loop next comes
            # round, and from before the change, so one that fell due since is not lost. A run is not made twice.
            api("POST", f"/deployments/{d['id']}/schedule", {"start_time": lay_out_from(since, *want[0][:2])})
    (DATA / "since").unlink()


def clear_orphans():
    """Runs that a stopped container left "running" would hold their flow's one place for good."""
    left = api("POST", "/flow_runs/filter", {"flow_runs": {"state": {"type": {"any_": ["RUNNING", "PENDING", "CANCELLING"]}}}})
    for run in left:  # not forced: that would skip the rule that frees the place
        api("POST", f"/flow_runs/{run['id']}/set_state", {"state": {"type": "CRASHED", "message": "The app was restarted while this ran."}})


def serve_flows(go):
    """Registers the flows. Runs are taken only once `go` is set, after the missed ones are sorted out."""
    from prefect.client.schemas.objects import ConcurrencyLimitConfig
    from prefect.runner import Runner

    os.environ["HOMEBOT_RECORD_FLOWS"] = "1"  # each run is a process of its own, which records itself (sitecustomize.py)

    async def serve():
        worker = Runner(limit=3)
        for name, flow in flows.items():
            one = ConcurrencyLimitConfig(limit=1, collision_strategy="CANCEL_NEW")
            ids[name] = str(await worker.aadd_deployment(await flow.ato_deployment(name=name, concurrency_limit=one)))
        await asyncio.to_thread(go.wait)
        await worker.start()

    thread = threading.Thread(target=asyncio.run, args=(serve(),), daemon=True)
    thread.start()
    while len(ids) < len(flows):
        if not thread.is_alive():
            raise RuntimeError("the runner stopped while the flows were being set up")
        time.sleep(0.2)
    return thread


def one_missed():
    """After the app was off, one missed run of each schedule is made up, not all of them (none while paused)."""
    late = {"state": {"type": {"any_": ["SCHEDULED"]}}, "expected_start_time": {"before_": datetime.now(timezone.utc).isoformat()}}
    paused = homebot._read("app.json").get("paused")
    seen, drop = set(), []
    for offset in range(0, 10_000, 200):  # newest first
        runs = api("POST", "/flow_runs/filter", {"flow_runs": late, "sort": "EXPECTED_START_TIME_DESC", "limit": 200, "offset": offset})
        for run in runs:
            if not run.get("auto_scheduled"):
                continue  # a webhook's or a hand's
            if paused or run["deployment_id"] in seen:
                drop.append(run["id"])
            seen.add(run["deployment_id"])
        if len(runs) < 200:
            break
    while drop:  # only now, so the pages above did not shift
        api("POST", f"/flow_runs/{drop.pop()}/set_state", {"state": {"type": "CANCELLED", "message": "Missed while the app was off."}})


def brief(run):
    message = homebot._hide_secrets((run.get("state") or {}).get("message") or "")  # it may end up in a notification
    return {"run": run["id"], "state": run["state_type"], "message": message[:2000]}


def start(name, params, wait=0, trigger=None):
    # the tag tells the record who started it (record_flows.py); none means by hand
    tags = [f"homebot:{trigger}"] if trigger in ("page", "webhook", "schedule") else []
    run = api("POST", f"/deployments/{ids[name]}/create_flow_run", {"parameters": params, "tags": tags, "state": {"type": "SCHEDULED"}})
    end = time.time() + wait
    while run["state_type"] not in FINAL and time.time() < end:
        time.sleep(0.5)
        run = api("GET", f"/flow_runs/{run['id']}")
    return brief(run)


def hook(raw):
    m = manifest()
    name = m.get("webhook") or ("run" if "run" in flows else next(iter(flows)))
    busy = {"deployments": {"id": {"any_": [ids[name]]}}, "flow_runs": {"state": {"type": {"any_": ["RUNNING", "PENDING", "SCHEDULED"]}}}}
    with hooking:  # two calls at once must not both find it idle
        due = datetime.now(timezone.utc).isoformat()
        busy["flow_runs"]["expected_start_time"] = {"before_": due}
        if api("POST", "/flow_runs/filter", busy):
            return 409, {"error": "This app is still running. Try again when it has finished."}
        try:
            sent = json.loads(raw or "{}")
        except ValueError:
            sent = None
        payload = sent if isinstance(sent, dict) else {"text": raw}
        return 202, start(name, {"payload": payload} if "payload" in inspect.signature(flows[name].fn).parameters else {}, trigger="webhook")


def failed(since):
    after = datetime.fromtimestamp(since, timezone.utc).isoformat()
    runs = api("POST", "/flow_runs/filter", {"flow_runs": {"state": {"type": {"any_": ["FAILED", "CRASHED"]}}, "end_time": {"after_": after}}, "limit": 50})
    names = {v: k for k, v in ids.items()}
    return [{"id": r["id"], "flow": names.get(r["deployment_id"], r["name"]), "message": brief(r)["message"]} for r in runs]


def upcoming():
    due = {"state": {"type": {"any_": ["SCHEDULED"]}}, "expected_start_time": {"after_": datetime.now(timezone.utc).isoformat()}}
    runs = api("POST", "/flow_runs/filter", {"flow_runs": due, "sort": "EXPECTED_START_TIME_ASC", "limit": 20})
    names = {v: k for k, v in ids.items()}
    return [{"flow": names.get(r["deployment_id"], r["name"]), "at": r["expected_start_time"]} for r in runs]


def busy():
    """Whether a run is going, or waiting to: the app is not put to sleep then."""
    now = datetime.now(timezone.utc).isoformat()
    going = api("POST", "/flow_runs/filter", {"flow_runs": {"state": {"type": {"any_": ["RUNNING", "PENDING", "CANCELLING"]}}}, "limit": 1})
    due = {"state": {"type": {"any_": ["SCHEDULED"]}}, "expected_start_time": {"before_": now}}
    return {"busy": bool(going or api("POST", "/flow_runs/filter", {"flow_runs": due, "limit": 1}))}


def refused(headers, open_to_all):
    """Why a request to port 8001 is not taken, or None. Homebot and the app's backend hold the app's key."""
    # an address, never a name: a web page cannot point a name of its own at this container
    if not re.fullmatch(r"(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?", headers.get("host", "")):
        return "Refused."
    if open_to_all:
        return None
    key = homebot._read("control.json").get("key")
    given = headers.get("authorization", "").encode()
    return None if key and hmac.compare_digest(given, f"Bearer {key}".encode()) else "Refused: this needs the app's key."


class Control(BaseHTTPRequestHandler):
    def answer(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_one(self, method):
        url = urlsplit(self.path)
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        parts = url.path.strip("/").split("/")
        try:
            why = refused(self.headers, method == "GET" and parts == ["health"])
            if why:
                return self.answer(403, {"error": why})
            length = int(self.headers.get("content-length") or 0)
            if not 0 <= length <= homebot.BODY:
                return self.answer(413, {"error": "The request is larger than 10 MB."})
            raw = self.rfile.read(length)
            if method == "GET" and parts == ["health"]:
                return self.answer(503 if state == "starting" else 200, {"state": state, "flows": sorted(flows)})
            if state != "ready":
                return self.answer(503, {"error": "The app's flows are still starting. Try again in a moment."})
            if method == "GET" and parts == ["busy"]:
                return self.answer(200, busy())
            if method == "GET" and parts == ["upcoming"]:
                return self.answer(200, upcoming())
            if method == "GET" and parts == ["failed"]:
                return self.answer(200, failed(float(query.get("since", 0))))
            if method == "GET" and parts[0] == "runs" and len(parts) == 2:
                return self.answer(200, brief(api("GET", f"/flow_runs/{uuid.UUID(parts[1])}")))
            if method == "POST" and parts == ["hook"]:
                return self.answer(*hook(raw.decode("utf-8", "replace")))
            if method == "POST" and parts[0] == "run" and len(parts) == 2:
                if parts[1] not in flows:
                    return self.answer(404, {"error": f'There is no flow called "{parts[1]}".'})
                return self.answer(200, start(parts[1], json.loads(raw or "{}"), min(float(query.get("wait", 0)), 300), query.get("trigger")))
            return self.answer(404, {"error": "Not found."})
        except Exception as e:
            print(f"flows: {method} {url.path}: {e}", file=sys.stderr)
            return self.answer(500, {"error": homebot._hide_secrets(f"{type(e).__name__}: {e}")[:2000]})

    def do_GET(self):
        self.handle_one("GET")

    def do_POST(self):
        self.handle_one("POST")

    def log_message(self, *args):
        pass


def main():
    global state
    flows.update(load())
    manifest()
    control = ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("HOMEBOT_CONTROL_PORT", "8001"))), Control)
    threading.Thread(target=control.serve_forever, daemon=True).start()

    # one at a time: while a new version is checked, the old one still runs on the same data
    DATA.mkdir(parents=True, exist_ok=True)
    lock = open(DATA / "flows.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        state = "waiting"
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = "starting"

    env = dict(os.environ)
    sealed = encryption_key()
    if sealed:
        seal(DATA / "prefect" / "prefect.db", sealed)
        env["PREFECT_SERVER_ENCRYPTION_KEY"] = sealed
    server = subprocess.Popen(["prefect", "server", "start", "--host", "127.0.0.1", "--port", "4200"], stdout=subprocess.DEVNULL, env=env)
    try:
        while True:
            if server.poll() is not None:
                raise RuntimeError("Prefect's server stopped")
            try:
                api("GET", "/health")
                break
            except httpx.HTTPError:
                time.sleep(0.3)
        sync_secrets()
        clear_orphans()  # before the runner takes anything
        mark()  # before the runner registers, which drops the coming runs
        go = threading.Event()
        worker = serve_flows(go)
        seen = None
        while server.poll() is None and worker.is_alive():
            try:
                now = (homebot._read("app.json"), homebot._read("secrets.json"))
                if now != seen:
                    sync_secrets()
                    sync_deployments()
                    if state != "ready":
                        one_missed()
                        go.set()
                    seen, state = now, "ready"
            except Exception as e:  # caught half written, say: tried again, unless the flows never got going
                if state != "ready":
                    raise
                print(f"flows: a change could not be applied: {e}", file=sys.stderr)
                time.sleep(9)
            time.sleep(1)
        raise RuntimeError("Prefect stopped")
    finally:
        server.terminate()


if __name__ == "__main__":
    try:
        main()
    except BaseException as e:
        print(f"flows: {e}", file=sys.stderr, flush=True)
    os._exit(1)  # the runner's thread would otherwise keep a failed start alive; the runner's loop starts this again
