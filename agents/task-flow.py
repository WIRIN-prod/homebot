# The Prefect flow behind Tasks. It walks a task's workflow: each step is a Prefect task that asks Homebot to
# start that step's chat, then waits for it to finish. Steps run as soon as the ones they wait for are done.
# Homebot deploys this file as is; it reaches Homebot through the ask endpoint on the Docker network's gateway.
# Each task run is named after its step (and the sub-ticket it builds), and the step's report is published on it as a markdown artifact.
import re
import time

import httpx
from prefect import flow, get_client, task
from prefect.artifacts import create_markdown_artifact
from prefect.blocks.system import Secret
from prefect.runtime import task_run


def call(base, key, path, body, trace=""):
    for wait in [5] * 12 + [60] * 30 + [0]:  # Homebot restarts now and then: half an hour of that is not a failed ticket
        try:
            r = httpx.post(f"{base}{path}", json=body, headers={"authorization": f"Bearer {key}", **({"traceparent": trace} if trace else {})}, timeout=120)
            break
        except httpx.TransportError:
            if not wait:
                raise
            time.sleep(wait)
    r.raise_for_status()
    return r.json()


@task(task_run_name="{name}", retries=2, retry_delay_seconds=30)  # a retry only asks again; a started step is not started twice
def step(base, key, task_id, step_id, name, trace=""):
    s = call(base, key, "/task/start", {"task": task_id, "step": step_id}, trace)
    shown = name
    while True:
        shown = rename(shown, s.get("name"))
        if s["state"] not in ("waiting", "running"):
            break
        time.sleep(10)
        s = call(base, key, "/task/status", {"task": task_id, "step": step_id}, trace)
    if s["state"] == "later":  # a deploy waiting for Homebot to be quiet: it asks Prefect again then
        print(f"{name}: {s.get('line')}")
        return
    if s.get("report"):
        publish(shown, s["report"])
    if s["state"] != "done":
        raise RuntimeError(s.get("line") or f"{name} failed")
    print(f"{name}: done")


# showing the run better must never fail a step: these only print when Prefect says no
def rename(shown, wanted):
    if not wanted or wanted == shown:
        return shown
    try:
        with get_client(sync_client=True) as client:
            client.set_task_run_name(task_run.id, wanted)
        return wanted
    except Exception as e:
        print(f"could not rename the task run to {wanted!r}: {e}")
        return shown


def publish(name, report):
    # an agent wrote both: shown as text in a fence they cannot close, so no markup or link in them is live
    text = f"{name}\n\n{report}"
    fence = "`" * max([3] + [len(run) + 1 for run in re.findall("`+", text)])
    try:
        create_markdown_artifact(markdown=f"{fence}text\n{text}\n{fence}", description="A step's report")
    except Exception as e:
        print(f"could not publish the report of {name}: {e}")


@flow(name="homebot-task", log_prints=True, timeout_seconds=30 * 86400)  # a step may wait days for your answers
def run(task: str, homebot: str, traceparent: str = ""):
    name = f"homebot-run-{task.replace('_', '-')}"
    key = Secret.load(name).get()  # this run's own
    try:
        started = {}
        for s in call(homebot, key, "/task/order", {"task": task}, traceparent)["steps"]:
            started[s["id"]] = step.submit(homebot, key, task, s["id"], s["name"], traceparent, wait_for=[started[a] for a in s["after"]])
        for f in started.values():
            f.result()
    finally:
        forget(name, key)


# the run is over, and apps in this worker can read blocks: its key goes, unless a later run has written its own
def forget(name, key):
    try:
        if Secret.load(name).get() == key:
            Secret.delete(name)
    except Exception as e:
        print(f"could not remove this run's key: {e}")
