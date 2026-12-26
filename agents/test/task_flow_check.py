# A check of task-flow.py against a stand-in Homebot, run in a throwaway Prefect container (no network, a temporary Prefect server):
#   docker run --rm --network none -v "$PWD/agents:/src:ro" prefecthq/prefect:3-python3.12 python /src/test/task_flow_check.py
# It checks that each task run is named after its step (and the sub-ticket it builds), that each report is a markdown artifact on its
# task run, and that the flow still finishes when renaming and publishing fail.
import importlib.util
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

from prefect import get_client
from prefect.blocks.system import Secret

spec = importlib.util.spec_from_file_location("task_flow", "/src/task-flow.py")
tf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tf)

polls = {}


class Homebot(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers["content-length"])))
        assert self.headers["authorization"] == "Bearer k"
        if b["task"] == "p_1" and self.path != "/task/order":  # a deploy that has to wait for Homebot to be quiet
            polls["started"] = polls.get("started", []) + [b["step"]]
            out = {"state": "later", "line": "Waiting for quiet: a chat.", "name": b["step"]}
        elif b["task"] in ("p_2", "p_3") and self.path != "/task/order":  # a pipeline run: test then build; in p_3 the test fails
            polls.setdefault(b["task"], []).append(b["step"])
            out = {"state": "failed" if b["task"] == "p_3" else "done", "line": "Tests failed (exit 1).", "name": b["step"]}
        elif self.path == "/task/order":
            out = {"steps": [{"id": "plan", "name": "Plan", "after": []}, {"id": "build", "name": "Build", "after": ["plan"]}]}
        elif b["step"] == "plan":
            out = {"state": "done", "line": "", "name": "Plan", "report": "The **plan**."}
        else:  # building one sub-ticket, then done
            n = polls[b["task"]] = polls.get(b["task"], 0) + 1
            out = {"state": "running", "line": "", "name": "Build · #2 Login"} if n == 1 else {"state": "done", "line": "", "name": "Build", "report": "Built #2."}
        data = json.dumps(out).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(data)


server = HTTPServer(("127.0.0.1", 0), Homebot)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"
for run in ("t-1", "t-2", "p-1", "p-2", "p-3"):
    Secret(value="k").save(f"homebot-run-{run}", overwrite=True)

renamed = []
real_rename = tf.rename
tf.rename = lambda shown, wanted: (renamed.append(wanted), real_rename(shown, wanted))[1]
state = tf.run(task="t_1", homebot=base, return_state=True)
assert state.is_completed(), state
try:
    Secret.load("homebot-run-t-1")
    raise AssertionError("the run's key outlived the run")
except ValueError:
    pass
with get_client(sync_client=True) as c:
    runs = c.read_task_runs(flow_run_filter=None)
    names = sorted(r.name for r in runs)
    arts = c.read_artifacts()
    print("task runs:", names, "renamed:", renamed)
    assert "Plan" in names and "Build" in names, names
    assert "Build · #2 Login" in renamed, renamed
    md = [a.data for a in arts]
    print("artifacts:", md)
    # as text in a fence, so nothing in a report is live markup
    assert sorted(md) == ["```text\nBuild\n\nBuilt #2.\n```", "```text\nPlan\n\nThe **plan**.\n```"], md
    by_id = {r.id: r.name for r in runs}
    assert all(by_id.get(a.task_run_id) for a in arts), "every report sits on a task run"


# Prefect saying no to both: the steps still finish
def boom(*a, **k):
    raise RuntimeError("no artifacts here")


tf.create_markdown_artifact = boom
tf.get_client = boom
assert tf.run(task="t_2", homebot=base, return_state=True).is_completed()
# 'later' ends the run without failing it, step by step, and nothing is waited for
tf.rename = lambda shown, wanted: shown
assert tf.run(task="p_1", homebot=base, return_state=True).is_completed() and polls["started"] == ["plan", "build"]
# a pipeline run is walked step by step, and a failed one stops it: what comes after is never asked for
assert tf.run(task="p_2", homebot=base, return_state=True).is_completed() and polls["p_2"] == ["plan", "build"]
assert tf.run(task="p_3", homebot=base, return_state=True).is_failed() and set(polls["p_3"]) == {"plan"}, polls["p_3"]  # asked again by its retries, never past it
print("task-flow check: ok")
