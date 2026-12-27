# Runs inside the app image (apps-runtime/test.sh), where FastAPI is.
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

MAIN = '''
from homebot import app, step, secret, data_dir

@step
def greet(name, *, word="hello", loud=False):
    text = f"{word} {name}"
    return text.upper() if loud else text

@step
async def later(*, n=1):
    return n

@app.get("/api/greet")
def get_greet(name: str = "you"):
    return {"text": greet(name), "explicit": greet(name, word="yo")}

@app.get("/api/later")
async def get_later():
    return {"n": await later()}

@app.get("/api/secret")
def get_secret():
    return {"value": secret("token")}

@app.get("/api/boom")
def boom():
    raise ValueError("it broke with " + secret("token"))

@app.post("/api/keep")
def keep(item: dict):
    (data_dir / "kept.json").write_text(__import__("json").dumps(item))
    return item
'''


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app, self.data, self.config = self.root / "app", self.root / "data", self.root / "config"
        for folder in (self.app / "ui", self.data, self.config):
            folder.mkdir(parents=True)
        (self.app / "main.py").write_text(MAIN)
        (self.app / "ui" / "index.html").write_text("<h1>page</h1>")
        (self.app / "ui" / "app.js").write_text("// js")
        (self.root / "outside.txt").write_text("not yours")

    def client(self):
        os.environ.update(HOMEBOT_APP=str(self.app), HOMEBOT_DATA=str(self.data), HOMEBOT_CONFIG=str(self.config))
        path = list(sys.path)
        self.addCleanup(lambda: sys.path.__setitem__(slice(None), path))
        for name in ("homebot", "record", "runner", "main"):
            sys.modules.pop(name, None)
        import runner

        return TestClient(runner.build(), raise_server_exceptions=False)

    def configure(self, name, value):
        (self.config / name).write_text(json.dumps(value))


class Routes(Base):
    def test_get_and_post(self):
        c = self.client()
        self.assertEqual(c.get("/api/greet?name=Sam").json()["text"], "hello Sam")
        self.assertEqual(c.post("/api/keep", json={"a": 1}).json(), {"a": 1})
        self.assertEqual(json.loads((self.data / "kept.json").read_text()), {"a": 1})

    def test_health(self):
        self.assertEqual(self.client().get("/_homebot/health").json(), {"ok": True})

    def test_error_is_json_hides_secrets_and_the_app_goes_on(self):
        self.configure("secrets.json", {"token": "s3cr3t-value"})
        c = self.client()
        r = c.get("/api/boom")
        self.assertEqual(r.status_code, 500)
        self.assertEqual(r.json(), {"error": "ValueError: it broke with •••"})
        self.assertEqual(c.get("/api/greet").status_code, 200)

    def test_bad_input_and_unknown_address_answer_with_error(self):
        c = self.client()
        r = c.post("/api/keep", content="not json")
        self.assertEqual(r.status_code, 422)
        self.assertIsInstance(r.json()["error"], str)
        r = c.get("/api/nothing")
        self.assertEqual(r.status_code, 404)
        self.assertIn("error", r.json())


class Settings(Base):
    def test_defaults_without_saved_settings(self):
        self.assertEqual(self.client().get("/api/greet?name=Sam").json()["text"], "hello Sam")

    def test_saved_settings_filled_in_but_the_caller_wins(self):
        self.configure("app.json", {"settings": {"greet": {"word": "namaste", "loud": True, "gone": 1, "name": "x"}, "later": {"n": 5}}})
        c = self.client()
        self.assertEqual(c.get("/api/greet?name=Sam").json(), {"text": "NAMASTE SAM", "explicit": "YO SAM"})
        self.assertEqual(c.get("/api/later").json(), {"n": 5})

    def test_a_change_applies_to_the_next_call(self):
        c = self.client()
        self.configure("app.json", {"settings": {"greet": {"word": "hi"}}})
        self.assertEqual(c.get("/api/greet").json()["text"], "hi you")


class Secrets(Base):
    def test_read(self):
        self.configure("secrets.json", {"token": "abc123"})
        self.assertEqual(self.client().get("/api/secret").json(), {"value": "abc123"})

    def test_missing_names_the_secret(self):
        for secrets in (None, {}, {"token": ""}):
            if secrets is not None:
                self.configure("secrets.json", secrets)
            r = self.client().get("/api/secret")
            self.assertEqual(r.status_code, 500)
            self.assertIn('Secret "token" is not set', r.json()["error"])


class Page(Base):
    def test_serves_ui(self):
        c = self.client()
        self.assertEqual(c.get("/").text, "<h1>page</h1>")
        self.assertEqual(c.get("/app.js").text, "// js")

    def test_nothing_outside_ui(self):
        os.symlink(self.root / "outside.txt", self.app / "ui" / "link.txt")
        os.symlink(self.root, self.app / "ui" / "up")
        c = self.client()
        for path in ("/link.txt", "/up/outside.txt", "/%2e%2e/main.py", "/..%2fmain.py", "/%2e%2e%2f%2e%2e%2foutside.txt", "/main.py"):
            r = c.get(path)
            self.assertEqual(r.status_code, 404, path)
            self.assertNotIn("not yours", r.text)

    def test_ui_that_is_a_link_is_not_served(self):
        import shutil

        shutil.rmtree(self.app / "ui")
        os.symlink(self.root, self.app / "ui")
        self.assertEqual(self.client().get("/outside.txt").status_code, 404)

    def test_no_ui(self):
        import shutil

        shutil.rmtree(self.app / "ui")
        self.assertEqual(self.client().get("/").status_code, 404)


class Limits(Base):
    def test_a_body_over_the_limit_is_refused(self):
        c = self.client()
        self.assertEqual(c.post("/api/keep", json={"a": "x" * 10_000_001}).status_code, 413)
        chunks = (b"x" * 1_000_000 for _ in range(11))  # no length announced
        self.assertEqual(c.post("/api/keep", content=chunks, headers={"content-type": "application/json"}).status_code, 413)
        self.assertFalse((self.data / "kept.json").exists())

    def test_the_secrets_are_read_once_for_a_value_and_only_so_much_is_looked_at(self):
        self.client()
        import record

        reads, read = [], record._read
        record._read = lambda name: reads.append(name) or read(name)
        self.addCleanup(setattr, record, "_read", read)
        deep = [[["x"] * 50] * 50] * 50
        record.shown(deep)
        self.assertEqual(reads, ["secrets.json"])

    def test_secrets_are_hidden_before_anything_is_cut(self):
        self.configure("secrets.json", {"token": "s3cr3t-value"})
        self.configure("ask.json", {"url": "http://127.0.0.1:9", "app": "a", "key": "k"})
        self.client()
        import record

        run = record.Run("hand", "x", prints=True)
        run.open()
        token = record.run_now.set(run)
        self.addCleanup(record.run_now.reset, token)
        record.printed("s3cr3t-value" * 600 + "." * 3000 + "s3cr3t-value")
        run.fail("s3cr3t-value" * 2000)
        self.assertNotIn("s3c", run.record["log"] + run.record["error"])

    def test_only_a_run_id_goes_into_the_address(self):
        self.client()
        import homebot

        with self.assertRaises(homebot.HTTPException):
            homebot.run_state("../failed?since=0")

    def test_a_refusal_hides_secrets(self):
        self.configure("secrets.json", {"token": "s3cr3t-value"})
        (self.app / "main.py").write_text(MAIN + """
from fastapi import HTTPException

@app.get("/api/upstream")
def upstream():
    raise HTTPException(502, "failed for " + secret("token"))
""")
        self.assertEqual(self.client().get("/api/upstream").json(), {"error": "failed for •••"})


class Recording(Base):
    def test_a_step_after_its_run_ended_does_not_leave_the_run_open(self):
        self.configure("ask.json", {"url": "http://127.0.0.1:9", "app": "x", "key": "k"})
        self.client()
        import record

        run = record.Run("page", "GET /late")
        run.end()  # nothing to keep yet
        token = record.run_now.set(run)
        self.addCleanup(record.run_now.reset, token)
        with record.stepping("late", lambda: None):
            pass
        self.assertNotIn(run, record._open)
        self.assertEqual((run.record["status"], run.record["steps"][0]["status"]), ("ok", "ok"))
        self.assertIn("ended", run.record)

    def test_a_broken_ask_file_costs_the_record_not_the_click(self):
        c = self.client()
        (self.config / "ask.json").write_text("{")
        self.assertEqual(c.get("/api/greet?name=Sam").status_code, 200)

    def test_a_secret_learned_late_is_hidden_without_spoiling_numbers(self):
        self.client()
        import record

        self.addCleanup(record.learned.clear)
        record.learned.add("1234")
        kept = record._finished({"name": "s", "output": {"n": 12345, "text": "pin 1234"}}, record.hiding())
        self.assertEqual(kept["output"], {"n": 12345, "text": "pin •••"})


if __name__ == "__main__":
    unittest.main()
