"""Starts one app: its main.py's routes and its ui/ folder, on one port. A server.js app is handed to runner.js."""
import json
import os
import sys
from pathlib import Path


def build():
    from fastapi.staticfiles import StaticFiles

    import homebot

    folder = Path(os.environ.get("HOMEBOT_APP", "/app"))
    sys.path[1:1] = [str(folder / "packages"), str(folder)]  # after /opt/homebot, so an app cannot replace homebot.py
    import main  # noqa: F401  registers the app's routes, ahead of the page files

    ui = folder / "ui"
    # StaticFiles refuses ".." and links that lead out of the folder, but follows the folder itself
    if ui.is_dir() and not ui.is_symlink():
        homebot.app.mount("/", StaticFiles(directory=ui, html=True))
    return homebot.app


def manifest():
    try:
        return json.loads((Path(os.environ.get("HOMEBOT_CONFIG", "/homebot")) / "app.json").read_text())
    except FileNotFoundError:
        return {}


def backend():
    return manifest().get("backend", "main.py")


if __name__ == "__main__":
    chosen = backend()
    if manifest().get("flows"):
        import subprocess  # beside the page, so a run never holds up a click; started again if it ends

        subprocess.Popen(["sh", "-c", 'while true; do "$0" "$1"; sleep 10; done', sys.executable, str(Path(__file__).with_name("homebot_flows.py"))])
    if chosen == "server.js":  # same process id, so signals reach Node
        os.execvp("node", ["node", "--disable-warning=ExperimentalWarning", str(Path(__file__).with_name("runner.js"))])
    if chosen != "main.py":
        sys.exit(f'app.json: "backend" must be "main.py" or "server.js", not {chosen!r}')
    import uvicorn

    built = build()
    import record

    record.start_sending()  # what ran, here and in the flows, told to Homebot
    uvicorn.run(built, host="0.0.0.0", port=int(os.environ.get("HOMEBOT_PORT", "8000")))
