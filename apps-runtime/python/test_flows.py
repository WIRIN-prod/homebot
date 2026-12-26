# Runs inside the app image (apps-runtime/test.sh): real app processes, each with a real Prefect server and runner.
import json
import os
import shutil
import sqlite3
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx

# the old format (run, @flow, @task, Secret.load, notify, result), a second flow, and a page route that starts one
MAIN = '''
import time
from prefect import flow, task
from prefect.blocks.system import Secret
from homebot import app, step, notify, result, ask, start, run_state

@task
def shout(text):
    return text.upper()

@flow(name="made-up", log_prints=True)
def run(city: str = "Delhi", payload: dict = {}):
    notify(f"hello {city}", payload.get("text", ""))
    return result({"city": shout(city), "token": Secret.load("token").get(), "payload": payload})

@flow
def slow(seconds: int = 1):
    time.sleep(seconds)

@flow
def broken():
    raise ValueError("it broke with " + Secret.load("token").get())

@task
def peek(token):
    print("peeked at", token)
    return token

@flow(log_prints=True)
def steps(n: int = 3, fail: bool = False):
    print("counting", n)
    with_task = peek(Secret.load("token").get())
    doubled = [f.result() for f in [peek.submit(with_task), peek.submit("plain")]]
    double(n)
    if fail:
        raise ValueError("no " + with_task)
    return len(doubled)

@task
async def twice(n):
    print("twice", n)
    return n * 2

@flow(log_prints=True)
async def later(n: int = 5):
    inner(await twice(n))

@flow
def inner(n):
    return n + 1

@flow
def renew(value: str = "renewed"):
    Secret(value=value).save("token", overwrite=True)

@step
def double(n):
    return n * 2

@app.get("/api/double")
def get_double(n: int):
    return double(n)

@app.post("/api/start")
def post_start():
    return {"run": start("slow", seconds=0)}

@app.get("/api/state")
def get_state(run: str):
    return run_state(run)

@app.get("/api/ask")
def get_ask():
    return ask("2+2?")
'''

KEY = {"authorization": "Bearer flows-key"}  # what port 8001 takes (config/control.json)
SENT = []  # what reached the stand-in ask endpoint
RUNS = {}  # the newest report of each run, as Homebot keeps it


class Ask(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        if self.path.startswith("/record/"):
            if body["seq"] > RUNS.get(body["run"], {}).get("seq", 0):
                RUNS[body["run"]] = body
        else:
            SENT.append((self.path, self.headers["authorization"], body))
        answer = {"sent": True, "text": "four"}
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(answer).encode())

    def log_message(self, *args):
        pass


def until(check, seconds=60, every=0.3):
    end = time.time() + seconds
    while True:
        try:
            value = check()
            if value:
                return value
        except httpx.HTTPError:
            pass
        if time.time() > end:
            raise AssertionError("timed out")
        time.sleep(every)


class Instance:
    def __init__(self, root, port, extra=None, script=None):
        self.page, self.control = f"http://127.0.0.1:{port}", f"http://127.0.0.1:{port + 1}"
        self.log = open(root / f"log{port}", "a")
        env = {**os.environ, "HOMEBOT_APP": str(root / "app"), "HOMEBOT_DATA": str(root / "data"), "HOMEBOT_CONFIG": str(root / "config"),
               "HOMEBOT_PORT": str(port), "HOMEBOT_CONTROL_PORT": str(port + 1), **(extra or {})}
        command = ["-c", script] if script else [str(Path(__file__).with_name("runner.py"))]
        self.process = subprocess.Popen([sys.executable, *command], cwd=Path(__file__).parent, env=env, stdout=self.log, stderr=subprocess.STDOUT,
                                        start_new_session=True)

    def health(self):
        return httpx.get(self.control + "/health", timeout=2)

    def ready(self):
        until(lambda: self.health().json()["state"] == "ready", 90)
        return self

    def run(self, flow, params=None, wait=60):
        r = httpx.post(f"{self.control}/run/{flow}?wait={wait}", json=params or {}, headers=KEY, timeout=wait + 10)
        r.raise_for_status()
        return r.json()

    def state(self, run):
        return httpx.get(f"{self.control}/runs/{run}", headers=KEY, timeout=10).json()

    def runs(self):
        return httpx.post("http://127.0.0.1:4200/api/flow_runs/filter", json={"sort": "EXPECTED_START_TIME_ASC", "limit": 200}, timeout=10).json()

    def stop(self, sig=signal.SIGKILL):  # the whole group, as when a container goes
        try:
            os.killpg(self.process.pid, sig)
        except ProcessLookupError:
            pass
        self.process.wait()
        self.log.close()
        # Prefect's server must be gone before the next one binds its port
        until(lambda: not _answers("http://127.0.0.1:4200/api/health"), 30)


def _answers(url):
    try:
        httpx.get(url, timeout=1)
        return True
    except httpx.HTTPError:
        return False


class Flows(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ask = ThreadingHTTPServer(("127.0.0.1", 0), Ask)
        threading.Thread(target=cls.ask.serve_forever, daemon=True).start()
        cls.root = Path(tempfile.mkdtemp())
        for name in ("app", "data", "config"):
            (cls.root / name).mkdir()
        (cls.root / "app" / "main.py").write_text(MAIN)
        cls.configure("app.json", cls.manifest())
        cls.configure("control.json", {"key": "flows-key"})
        cls.configure("secrets.json", {"token": "typed-1"})
        cls.configure("ask.json", {"url": f"http://127.0.0.1:{cls.ask.server_port}", "app": "made-up", "key": "app-key"})
        cls.app = Instance(cls.root, 8100).ready()

    @classmethod
    def tearDownClass(cls):
        cls.app.stop()
        cls.ask.shutdown()
        shutil.rmtree(cls.root, ignore_errors=True)

    @classmethod
    def manifest(cls, **more):
        return {"id": "made-up", "flows": True, "settings": {"run": {"city": "Pune", "gone": 1}}, **more}

    @classmethod
    def configure(cls, name, value):
        (cls.root / "config" / name).write_text(json.dumps(value))

    def token(self):
        r = self.app.run("run")
        self.assertEqual(r["state"], "COMPLETED", r)
        return json.loads(self.result(r["run"]))["token"]

    def result(self, run):
        def found():
            logs = httpx.post("http://127.0.0.1:4200/api/logs/filter", json={"logs": {"flow_run_id": {"any_": [run]}}}, timeout=10).json()
            return next((x["message"][len("HOMEBOT_RESULT "):] for x in logs if x["message"].startswith("HOMEBOT_RESULT ")), None)
        return until(found, 20)

    def scheduled(self):
        return [r for r in self.app.runs() if r.get("auto_scheduled") and r["state_type"] != "SCHEDULED"]

    def test_1_old_format_runs_unchanged_with_saved_settings_and_its_own_key(self):
        SENT.clear()
        r = self.app.run("run")
        self.assertEqual(r["state"], "COMPLETED", r)
        self.assertEqual(json.loads(self.result(r["run"])), {"city": "PUNE", "token": "typed-1", "payload": {}})
        self.assertEqual(SENT, [("/notify/made-up", "Bearer app-key", {"title": "hello Pune", "text": "", "link": ""})])
        self.assertEqual(httpx.get(self.app.page + "/api/ask", timeout=10).json(), "four")
        self.assertEqual(SENT[-1], ("/ask/made-up", "Bearer app-key", {"prompt": "2+2?", "system": None, "model": "sonnet"}))

    def test_1b_port_8001_needs_the_key_and_an_address(self):
        url = self.app.control
        for headers in ({}, {"authorization": "Bearer wrong"}, {**KEY, "host": "rebound.example:8001"}):
            self.assertEqual(httpx.post(url + "/run/slow", json={}, headers=headers, timeout=10).status_code, 403, headers)
            self.assertEqual(httpx.get(url + "/failed", headers=headers, timeout=10).status_code, 403, headers)
        self.assertEqual(httpx.get(url + "/health", timeout=10).status_code, 200)

    def test_2_a_click_is_answered_with_no_run_while_a_flow_runs(self):
        running = self.app.run("slow", {"seconds": 8}, wait=0)["run"]
        until(lambda: self.app.state(running)["state"] == "RUNNING", 30)
        before = len(self.app.runs())
        t = time.time()
        self.assertEqual(httpx.get(self.app.page + "/api/double?n=4", timeout=5).json(), 8)
        self.assertLess(time.time() - t, 1)
        self.assertEqual(len(self.app.runs()), before)
        # one run of a flow at a time, and the one left out is on record
        second = self.app.run("slow", {"seconds": 0})
        self.assertEqual(second["state"], "CANCELLED", second)
        self.assertIn("concurrency", second["message"].lower())
        # a webhook says so instead
        self.configure("app.json", self.manifest(webhook="slow"))
        self.assertEqual(httpx.post(self.app.control + "/hook", content=b"x", headers=KEY, timeout=10).status_code, 409)
        self.configure("app.json", self.manifest())
        until(lambda: self.app.state(running)["state"] == "COMPLETED", 30)

    def test_3_webhook_delivers_its_payload(self):
        r = httpx.post(self.app.control + "/hook", content=b'{"text":"from outside"}', headers=KEY, timeout=10)
        self.assertEqual(r.status_code, 202, r.text)
        self.assertEqual(json.loads(self.result(r.json()["run"]))["payload"], {"text": "from outside"})
        until(lambda: self.app.state(r.json()["run"])["state"] == "COMPLETED", 30)
        r = httpx.post(self.app.control + "/hook", content=b"plain words", headers=KEY, timeout=10)
        self.assertEqual(json.loads(self.result(r.json()["run"]))["payload"], {"text": "plain words"})
        until(lambda: self.app.state(r.json()["run"])["state"] == "COMPLETED", 30)

    def test_4_the_page_starts_a_background_job(self):
        run = httpx.post(self.app.page + "/api/start", timeout=10).json()["run"]
        until(lambda: httpx.get(f"{self.app.page}/api/state?run={run}", timeout=10).json()["state"] == "COMPLETED", 30)

    def test_5_a_failed_run_is_listed(self):
        since = time.time()
        r = self.app.run("broken")
        self.assertEqual(r["state"], "FAILED", r)
        failed = httpx.get(f"{self.app.control}/failed?since={since}", headers=KEY, timeout=10).json()
        self.assertEqual([(f["id"], f["flow"]) for f in failed], [(r["run"], "broken")])
        self.assertIn("it broke with •••", failed[0]["message"])
        self.assertNotIn("typed-1", r["message"])
        # a settings file caught half written must not stop the flows
        (self.root / "config" / "app.json").write_text("{")
        time.sleep(3)
        self.configure("app.json", self.manifest())
        self.assertEqual(self.app.health().json()["state"], "ready")
        self.assertEqual(self.app.run("slow", {"seconds": 0})["state"], "COMPLETED")

    def test_6_a_secret_the_app_renews_is_kept_until_a_new_one_is_typed(self):
        self.assertEqual(self.app.run("renew")["state"], "COMPLETED")
        self.assertEqual(self.token(), "renewed")
        said = self.app.run("broken")["message"]
        self.assertIn("it broke with", said)
        self.assertNotIn("renewed", said, "a value the app saved itself is hidden too")
        self.app.stop()
        type(self).app = Instance(self.root, 8100).ready()
        self.assertEqual(self.token(), "renewed", "kept through a restart")
        self.configure("secrets.json", {"token": "typed-2"})
        time.sleep(3)
        self.assertEqual(self.token(), "typed-2")

    def test_6b_secrets_kept_under_prefects_own_key_move_to_one_outside_the_data(self):
        def kept():
            db = sqlite3.connect(self.root / "data" / ".homebot" / "prefect" / "prefect.db")
            try:
                return db.execute("select count(*) from configuration where key = 'ENCRYPTION_KEY'").fetchone()[0]
            finally:
                db.close()

        self.assertEqual(kept(), 0)
        self.app.stop()
        shutil.rmtree(self.root / "data" / ".homebot")
        self.configure("control.json", {})  # as before: Prefect makes a key and keeps it beside the blocks
        old = Instance(self.root, 8100).ready()
        old.stop()
        self.assertEqual(kept(), 1)
        self.configure("control.json", {"key": "flows-key"})
        type(self).app = Instance(self.root, 8100).ready()
        self.assertEqual(kept(), 0)
        self.assertEqual(self.token(), "typed-2")

    def test_7_a_run_cut_off_by_a_restart_does_not_block_the_next(self):
        running = self.app.run("slow", {"seconds": 600}, wait=0)["run"]
        until(lambda: self.app.state(running)["state"] == "RUNNING", 30)
        since = time.time()
        self.app.stop()
        type(self).app = Instance(self.root, 8100).ready()
        self.assertEqual(self.app.state(running)["state"], "CRASHED")
        self.assertIn(running, [f["id"] for f in httpx.get(f"{self.app.control}/failed?since={since}", headers=KEY, timeout=10).json()])
        self.assertEqual(self.app.run("slow", {"seconds": 0})["state"], "COMPLETED")

    def test_8_a_new_version_takes_over_only_when_the_old_one_is_gone(self):
        second = Instance(self.root, 8200)
        try:
            until(lambda: second.health().status_code == 200, 60)
            self.assertEqual(second.health().json()["state"], "waiting")
            self.assertEqual(httpx.get(second.page + "/api/double?n=1", timeout=5).json(), 2)
            self.assertEqual(httpx.post(second.control + "/hook", headers=KEY, timeout=5).status_code, 503)
            self.app.stop()
            type(self).app = second.ready()
        except BaseException:
            second.stop()
            raise

    def test_9_a_schedule_runs_once_at_its_time_also_over_a_restart(self):
        self.assertEqual(self.scheduled(), [])
        at = (int(time.time()) // 60 + 3) * 60  # two minutes off at least: the restarts below must end before it
        minute = (at // 60 + 30) % 60  # India is half an hour off the hour
        self.configure("app.json", self.manifest(schedules={"run": {"cron": f"{minute} * * * *", "timezone": "Asia/Kolkata"}}))
        due = time.strftime("%Y-%m-%dT%H:%M:00Z", time.gmtime(at))
        laid_out = lambda: any(r["expected_start_time"] == due and r["state_type"] == "SCHEDULED" for r in self.app.runs())
        until(laid_out, 30, 0.1)
        # registering the flows again drops the coming runs: they are back before the app says it is ready
        for _ in range(3):
            self.app.stop()
            type(self).app = Instance(self.root, 8100).ready()
            self.assertLess(time.time(), at, "the restarts took too long for this test")
            self.assertTrue(laid_out(), "a run due now would be missed")
        self.app.stop()  # down when it is due
        time.sleep(at + 1 - time.time())
        type(self).app = Instance(self.root, 8100).ready()
        until(lambda: any(r["expected_start_time"] == due and r["state_type"] == "COMPLETED" for r in self.scheduled()), 90)
        times = [r["expected_start_time"] for r in self.scheduled()]
        self.assertEqual(len(times), len(set(times)), "once per time it was due")
        # paused: no more runs are laid out
        self.configure("app.json", self.manifest(paused=True, schedules={"run": {"cron": "* * * * *", "timezone": "UTC"}}))
        until(lambda: not [r for r in self.app.runs() if r["state_type"] == "SCHEDULED"], 20)
        self.configure("app.json", self.manifest())

    def next_minute(self):
        until(lambda: 2 < time.time() % 60 < 30, 90)
        at = (int(time.time()) // 60 + 1) * 60
        return at, time.strftime("%Y-%m-%dT%H:%M:00Z", time.gmtime(at))

    def ran_once(self, due):
        of = lambda: [r for r in self.app.runs() if r["expected_start_time"] == due]
        until(lambda: any(r["state_type"] == "COMPLETED" for r in of()), 90)
        self.assertEqual(len(of()), 1, "made twice")

    def test_9b_a_run_due_is_not_lost_when_stopped_while_the_flows_are_registered(self):
        at, due = self.next_minute()
        self.configure("app.json", self.manifest(schedules={"run": {"cron": "* * * * *", "timezone": "UTC"}}))
        until(lambda: any(r["expected_start_time"] == due and r["state_type"] == "SCHEDULED" for r in self.app.runs()), 30, 0.1)
        self.app.stop()
        # the flows alone, gone between registering (which drops the coming runs) and laying them out
        dies = """
import os, signal, homebot_flows as flows
register = flows.serve_flows
def gone(go):
    register(go)
    os.killpg(0, signal.SIGKILL)
flows.serve_flows = gone
flows.main()
"""
        stopped = Instance(self.root, 8100, script=dies)
        stopped.process.wait(90)
        stopped.stop()
        self.assertLess(time.time(), at, "stopped too late for this test")
        time.sleep(at + 1 - time.time())
        type(self).app = Instance(self.root, 8100).ready()
        self.ran_once(due)

    def test_9c_a_run_due_while_a_changed_schedule_is_written_is_not_lost(self):
        self.configure("app.json", self.manifest())
        until(lambda: not [r for r in self.app.runs() if r["state_type"] == "SCHEDULED"], 20)
        self.app.stop()
        at, due = self.next_minute()
        # written just before the run is due, and laid out only after it
        slow = f"""
import time, homebot_flows as flows
call = flows.api
def held(method, path, body=None):
    change = method == "PATCH" and "schedules" in body
    if change:
        time.sleep(max(0, {at - 0.3} - time.time()))
    answer = call(method, path, body)
    if change:
        time.sleep(max(0, {at + 0.5} - time.time()))
    return answer
flows.api = held
flows.main()
"""
        type(self).app = Instance(self.root, 8100, script=slow).ready()
        self.configure("app.json", self.manifest(schedules={"run": {"cron": "* * * * *", "timezone": "Europe/London"}}))
        self.ran_once(due)

    def test_9d_an_old_mark_left_behind_makes_up_one_run_only(self):
        before = {r["id"] for r in self.app.runs() if r["state_type"] != "SCHEDULED"}
        self.app.stop()
        at = (int(time.time()) // 60 + 1) * 60
        time.sleep(at + 2 - time.time())  # one run falls due while it is off
        old = datetime.now(timezone.utc) - timedelta(minutes=30)
        (self.root / "data" / ".homebot" / "since").write_text(old.isoformat())
        type(self).app = Instance(self.root, 8100).ready()
        time.sleep(10)
        ran = self.due_before(before, at + 30)
        # a second copy of that minute may be laid out; it is dropped as missed before the runner takes anything
        self.assertEqual([state for _, state, why in ran if why != "Missed while the app was off."], ["COMPLETED"], ran)
        self.configure("app.json", self.manifest())

    def due_before(self, before, until_time):
        """Runs due before `until_time` that are not in `before`, whatever became of them."""
        limit = datetime.fromtimestamp(until_time, timezone.utc)
        return [(r["expected_start_time"], r["state_type"], r["state"]["message"]) for r in self.app.runs()
                if r["id"] not in before
                and datetime.fromisoformat(r["expected_start_time"].replace("Z", "+00:00")) < limit]

    def test_9e_a_long_failure_during_a_schedule_change_makes_up_one_run_at_most(self):
        self.configure("app.json", self.manifest())
        until(lambda: not [r for r in self.app.runs() if r["state_type"] == "SCHEDULED"], 20)
        self.app.stop()
        down = self.root / "prefect-down"
        failing = f"""
import os, httpx, homebot_flows as flows
call = flows.api
def api(method, path, body=None):
    if os.path.exists({str(down)!r}):
        raise httpx.ConnectError("Prefect is down")
    return call(method, path, body)
flows.api = api
flows.main()
"""
        type(self).app = Instance(self.root, 8100, script=failing).ready()
        down.touch()
        self.configure("app.json", self.manifest(schedules={"run": {"cron": "* * * * *", "timezone": "UTC"}}))
        time.sleep(150)
        time.sleep((65 - time.time() % 60) % 60)  # restored just after a minute
        before = {r["id"] for r in self.app.runs()}
        restored = time.time()
        down.unlink()
        until(lambda: not (self.root / "data" / ".homebot" / "since").exists(), 40)
        time.sleep(10)
        made = self.due_before(before, restored)
        self.assertLessEqual(len(made), 1, made)
        self.configure("app.json", self.manifest())


def reported(run, seconds=30):
    return until(lambda: RUNS.get(run, {}).get("status", "running") != "running" and RUNS[run], seconds)


class Record(unittest.TestCase):
    """What Homebot is told of each run (record.py, record_flows.py)."""

    @classmethod
    def setUpClass(cls):
        Flows.setUpClass()

    @classmethod
    def tearDownClass(cls):
        Flows.tearDownClass()

    def test_flow_tasks_steps_lines_and_trigger_without_secrets(self):
        by_hand = Flows.app.run("steps", {"n": 4})
        self.assertEqual(by_hand["state"], "COMPLETED", by_hand)
        r = reported(by_hand["run"])
        self.assertEqual((r["trigger"], r["name"], r["status"]), ("hand", "steps", "ok"))
        self.assertEqual(r["log"], "counting 4\n")
        self.assertEqual([(s["name"], s["status"]) for s in r["steps"]], [("peek", "ok")] * 3 + [("double", "ok")])
        first, last = r["steps"][0], r["steps"][-1]
        self.assertEqual((first["input"], first["output"], first["log"]), ({"token": "•••"}, "•••", "peeked at •••\n"))
        self.assertEqual((last["input"], last["output"]), ({"n": 4}, 8))
        self.assertNotIn("typed-1", json.dumps(r))

        failed = Flows.app.run("steps", {"fail": True})
        r = reported(failed["run"])
        self.assertEqual(r["status"], "failed")
        self.assertIn("no •••", r["error"])

        hooked = httpx.post(Flows.app.control + "/hook", content=b"{}", headers=KEY, timeout=10).json()["run"]
        self.assertEqual((reported(hooked)["trigger"], reported(hooked)["name"]), ("webhook", "run"))
        self.assertEqual(reported(hooked)["steps"][0]["name"], "shout")
        clicked = httpx.post(Flows.app.page + "/api/start", timeout=10).json()["run"]
        self.assertEqual(reported(clicked)["trigger"], "page")

    def test_after_being_off_one_missed_run_is_made_up_and_being_busy_is_told(self):
        busy = lambda: httpx.get(Flows.app.control + "/busy", headers=KEY, timeout=10).json()["busy"]
        until(lambda: busy() is False, 60)
        going = Flows.app.run("slow", {"seconds": 5}, wait=0)["run"]
        until(busy, 10)
        until(lambda: RUNS.get(going, {}).get("status") == "ok", 40)
        Flows.configure("app.json", Flows.manifest(schedules={"slow": {"cron": "* * * * *"}}, settings={"slow": {"seconds": 0}}))
        until(lambda: httpx.get(Flows.app.control + "/upcoming", headers=KEY, timeout=10).json(), 30)
        Flows.app.stop()
        time.sleep(150)  # at least two runs are missed
        time.sleep((65 - time.time() % 60) % 60)  # started just after a minute, so no new one is due for a while
        RUNS.clear()
        Flows.app = Instance(Flows.root, 8100).ready()
        time.sleep(30)
        self.assertEqual([r["trigger"] for r in RUNS.values()], ["schedule"])
        Flows.configure("app.json", Flows.manifest())

    def test_async_flows_and_tasks_and_a_flow_inside_a_flow(self):
        run = Flows.app.run("later")
        self.assertEqual(run["state"], "COMPLETED", run)
        r = reported(run["run"])
        self.assertEqual([(s["name"], s["status"], s["input"], s.get("output"), s.get("log")) for s in r["steps"]],
                         [("twice", "ok", {"n": 5}, 10, "twice 5\n"), ("inner", "ok", {"n": 10}, 11, None)])

    def test_a_schedule_and_a_run_cut_off(self):
        RUNS.clear()
        Flows.configure("app.json", Flows.manifest(schedules={"slow": {"cron": "* * * * *"}}, settings={"slow": {"seconds": 0}}))
        scheduled = until(lambda: next((r for r in list(RUNS.values()) if r["trigger"] == "schedule" and r["status"] == "ok"), None), 100)
        self.assertEqual(scheduled["name"], "slow")
        Flows.configure("app.json", Flows.manifest())
        running = Flows.app.run("slow", {"seconds": 600}, wait=0)["run"]
        until(lambda: RUNS.get(running), 30)
        seq = RUNS[running]["seq"]
        until(lambda: RUNS[running]["seq"] > seq, 40)  # it says it is still going
        Flows.app.stop()
        Flows.app = Instance(Flows.root, 8100).ready()
        self.assertEqual(RUNS[running]["status"], "running", "Homebot closes it, being told nothing more")


class Testing(unittest.TestCase):
    def test_a_test_container_never_runs_a_schedule_and_a_bad_one_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("app", "data", "config"):
                (root / name).mkdir()
            (root / "app" / "main.py").write_text(MAIN)
            manifest = {"flows": True, "schedules": {"slow": {"cron": "* * * * *"}}}
            (root / "config" / "app.json").write_text(json.dumps(manifest))
            app = Instance(root, 8300, {"HOMEBOT_TEST": "1"})
            try:
                app.ready()
                time.sleep(3)
                self.assertEqual(app.runs(), [])
                self.assertEqual(httpx.get(app.page + "/api/ask", timeout=10).json(), "(a test: Claude was not asked)")
            finally:
                app.stop()
            manifest["schedules"] = {"nothing": {"cron": "* * * * *"}}
            (root / "config" / "app.json").write_text(json.dumps(manifest))
            app = Instance(root, 8300)
            try:
                time.sleep(8)
                self.assertFalse(_answers(app.control + "/health"))
                self.assertIn('no flow called "nothing"', (root / "log8300").read_text())
            finally:
                app.stop()


if __name__ == "__main__":
    unittest.main()
