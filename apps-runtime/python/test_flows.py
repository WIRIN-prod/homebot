# Runs inside the app image (apps-runtime/test.sh): real app processes, each with a real Prefect server and runner.
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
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

SENT = []  # what reached the stand-in ask endpoint


class Ask(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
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
    def __init__(self, root, port, extra=None):
        self.page, self.control = f"http://127.0.0.1:{port}", f"http://127.0.0.1:{port + 1}"
        self.log = open(root / f"log{port}", "a")
        env = {**os.environ, "HOMEBOT_APP": str(root / "app"), "HOMEBOT_DATA": str(root / "data"), "HOMEBOT_CONFIG": str(root / "config"),
               "HOMEBOT_PORT": str(port), "HOMEBOT_CONTROL_PORT": str(port + 1), **(extra or {})}
        self.process = subprocess.Popen([sys.executable, str(Path(__file__).with_name("runner.py"))], env=env, stdout=self.log, stderr=subprocess.STDOUT,
                                        start_new_session=True)

    def health(self):
        return httpx.get(self.control + "/health", timeout=2)

    def ready(self):
        until(lambda: self.health().json()["state"] == "ready", 90)
        return self

    def run(self, flow, params=None, wait=60):
        r = httpx.post(f"{self.control}/run/{flow}?wait={wait}", json=params or {}, timeout=wait + 10)
        r.raise_for_status()
        return r.json()

    def state(self, run):
        return httpx.get(f"{self.control}/runs/{run}", timeout=10).json()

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
        self.assertEqual(httpx.post(self.app.control + "/hook", content=b"x", timeout=10).status_code, 409)
        self.configure("app.json", self.manifest())
        until(lambda: self.app.state(running)["state"] == "COMPLETED", 30)

    def test_3_webhook_delivers_its_payload(self):
        r = httpx.post(self.app.control + "/hook", content=b'{"text":"from outside"}', timeout=10)
        self.assertEqual(r.status_code, 202, r.text)
        self.assertEqual(json.loads(self.result(r.json()["run"]))["payload"], {"text": "from outside"})
        until(lambda: self.app.state(r.json()["run"])["state"] == "COMPLETED", 30)
        r = httpx.post(self.app.control + "/hook", content=b"plain words", timeout=10)
        self.assertEqual(json.loads(self.result(r.json()["run"]))["payload"], {"text": "plain words"})
        until(lambda: self.app.state(r.json()["run"])["state"] == "COMPLETED", 30)

    def test_4_the_page_starts_a_background_job(self):
        run = httpx.post(self.app.page + "/api/start", timeout=10).json()["run"]
        until(lambda: httpx.get(f"{self.app.page}/api/state?run={run}", timeout=10).json()["state"] == "COMPLETED", 30)

    def test_5_a_failed_run_is_listed(self):
        since = time.time()
        r = self.app.run("broken")
        self.assertEqual(r["state"], "FAILED", r)
        failed = httpx.get(f"{self.app.control}/failed?since={since}", timeout=10).json()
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
        self.app.stop()
        type(self).app = Instance(self.root, 8100).ready()
        self.assertEqual(self.token(), "renewed", "kept through a restart")
        self.configure("secrets.json", {"token": "typed-2"})
        time.sleep(3)
        self.assertEqual(self.token(), "typed-2")

    def test_7_a_run_cut_off_by_a_restart_does_not_block_the_next(self):
        running = self.app.run("slow", {"seconds": 600}, wait=0)["run"]
        until(lambda: self.app.state(running)["state"] == "RUNNING", 30)
        since = time.time()
        self.app.stop()
        type(self).app = Instance(self.root, 8100).ready()
        self.assertEqual(self.app.state(running)["state"], "CRASHED")
        self.assertIn(running, [f["id"] for f in httpx.get(f"{self.app.control}/failed?since={since}", timeout=10).json()])
        self.assertEqual(self.app.run("slow", {"seconds": 0})["state"], "COMPLETED")

    def test_8_a_new_version_takes_over_only_when_the_old_one_is_gone(self):
        second = Instance(self.root, 8200)
        try:
            until(lambda: second.health().status_code == 200, 60)
            self.assertEqual(second.health().json()["state"], "waiting")
            self.assertEqual(httpx.get(second.page + "/api/double?n=1", timeout=5).json(), 2)
            self.assertEqual(httpx.post(second.control + "/hook", timeout=5).status_code, 503)
            self.app.stop()
            type(self).app = second.ready()
        except BaseException:
            second.stop()
            raise

    def test_9_a_schedule_runs_once_at_its_time_also_over_a_restart(self):
        self.assertEqual(self.scheduled(), [])
        until(lambda: 2 < time.time() % 60 < 30, 90)  # room before and after the turn of the minute
        self.configure("app.json", self.manifest(schedules={"run": {"cron": "* * * * *", "timezone": "Asia/Kolkata"}}))
        time.sleep(4)
        at = (int(time.time()) // 60 + 1) * 60
        due = time.strftime("%Y-%m-%dT%H:%M:00Z", time.gmtime(at))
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
