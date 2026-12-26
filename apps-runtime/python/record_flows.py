"""Records each flow run and its tasks and steps, by wrapping Prefect's engines. sitecustomize.py loads this in the
processes that run flows, so the app's code needs nothing: also the old format's @flow and @task are recorded."""
import contextlib
import logging

from prefect import flow_engine, task_engine
from prefect.blocks.system import Secret

import homebot  # noqa: F401  configures record
import record


def _trigger(flow_run):
    if flow_run.auto_scheduled:
        return "schedule"
    # homebot_flows.py tags what a webhook or the app itself started
    return next((t[len("homebot:"):] for t in flow_run.tags if t.startswith("homebot:")), "hand")


def _outcome(engine, part):
    """Prefect keeps a failure in the run's state rather than raising it here."""
    state = engine.state
    if state.is_completed():
        if hasattr(engine, "_homebot_output"):
            part["output"] = record.shown(engine._homebot_output)
    else:
        part.update(status="failed", error=record._safe(str(state.message or state.name))[:20_000])


@contextlib.contextmanager
def _as_step(engine, name):
    with record.stepping(name, lambda: engine.parameters or {}) as entry:
        yield
        if entry is not None:
            entry["input"] = record.shown(engine.parameters or {})  # futures passed in are values by now
            _outcome(engine, entry)


@contextlib.contextmanager
def _around_task(engine):
    with _as_step(engine, engine.task.fn.__name__):
        yield


@contextlib.contextmanager
def _around_flow(engine):
    name = engine.flow.fn.__name__
    if record.run_now.get() is not None:  # a flow inside a flow is a step of it
        with _as_step(engine, name):
            yield
        return
    for logger in ("prefect.flow_runs", "prefect.task_runs"):  # here, after Prefect has set up its logging
        if not any(isinstance(h, record.Lines) for h in logging.getLogger(logger).handlers):
            logging.getLogger(logger).addHandler(record.Lines())
    run = record.Run(_trigger(engine.flow_run), name, run=str(engine.flow_run.id), prints=True)
    run.open()
    if run.record is not None:
        run.save()
    token = record.run_now.set(run)
    try:
        yield
        if run.record is not None:
            _outcome(engine, run.record)
    except BaseException as e:
        run.fail(f"{type(e).__name__}: {e}")
        raise
    finally:
        record.run_now.reset(token)
        run.end()


def _wrap(engine_class, around, asynchronous):
    start, success = engine_class.start, engine_class.handle_success

    if asynchronous:
        @contextlib.asynccontextmanager
        async def wrapped(self, *args, **kwargs):
            with around(self):
                async with start(self, *args, **kwargs):
                    yield
    else:
        @contextlib.contextmanager
        def wrapped(self, *args, **kwargs):
            with around(self):
                with start(self, *args, **kwargs):
                    yield

    def handle_success(self, result, *args, **kwargs):
        self._homebot_output = result
        return success(self, result, *args, **kwargs)  # a coroutine in the async engines, awaited by the caller

    engine_class.start, engine_class.handle_success = wrapped, handle_success


def _learn_secrets():
    get, save = Secret.get, Secret.save

    def learning_get(self):
        value = get(self)
        if isinstance(value, str):
            record.learned.add(value)
        return value

    def learning_save(self, *args, **kwargs):
        learning_get(self)
        return save(self, *args, **kwargs)

    Secret.get, Secret.save = learning_get, learning_save


def install():
    _wrap(flow_engine.FlowRunEngine, _around_flow, False)
    _wrap(flow_engine.AsyncFlowRunEngine, _around_flow, True)
    _wrap(task_engine.SyncTaskRunEngine, _around_task, False)
    _wrap(task_engine.AsyncTaskRunEngine, _around_task, True)
    _learn_secrets()
    record.keep_prints()
