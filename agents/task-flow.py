# The Prefect flow behind Tasks. It walks a task's workflow: each step is a Prefect task that asks Homebot to
# start that step's chat, then waits for it to finish. Steps run as soon as the ones they wait for are done.
# Homebot deploys this file as is; it reaches Homebot through the ask endpoint on the Docker network's gateway.
import time

import httpx
from prefect import flow, task
from prefect.blocks.system import Secret


def call(base, key, path, body):
    for wait in [5] * 12 + [60] * 30 + [0]:  # Homebot restarts now and then: half an hour of that is not a failed ticket
        try:
            r = httpx.post(f"{base}{path}", json=body, headers={"authorization": f"Bearer {key}"}, timeout=120)
            break
        except httpx.TransportError:
            if not wait:
                raise
            time.sleep(wait)
    r.raise_for_status()
    return r.json()


@task(task_run_name="{name}", retries=2, retry_delay_seconds=30)  # a retry only asks again; a started step is not started twice
def step(base, key, task_id, step_id, name):
    s = call(base, key, "/task/start", {"task": task_id, "step": step_id})
    while s["state"] in ("waiting", "running"):
        time.sleep(10)
        s = call(base, key, "/task/status", {"task": task_id, "step": step_id})
    if s["state"] != "done":
        raise RuntimeError(s.get("line") or f"{name} failed")
    print(f"{name}: done")


@flow(name="homebot-task", log_prints=True, timeout_seconds=30 * 86400)  # a step may wait days for your answers
def run(task: str, homebot: str):
    key = Secret.load("homebot-task-key").get()
    started = {}
    for s in call(homebot, key, "/task/order", {"task": task})["steps"]:
        started[s["id"]] = step.submit(homebot, key, task, s["id"], s["name"], wait_for=[started[a] for a in s["after"]])
    for f in started.values():
        f.result()
