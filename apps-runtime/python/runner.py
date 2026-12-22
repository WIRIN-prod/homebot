"""Serves one app: its main.py's routes and its ui/ folder, on one port."""
import os
import sys
from pathlib import Path

from fastapi.staticfiles import StaticFiles

import homebot


def build():
    folder = Path(os.environ.get("HOMEBOT_APP", "/app"))
    sys.path[1:1] = [str(folder / "packages"), str(folder)]  # after /opt/homebot, so an app cannot replace homebot.py
    import main  # noqa: F401  registers the app's routes, ahead of the page files

    ui = folder / "ui"
    # StaticFiles refuses ".." and links that lead out of the folder, but follows the folder itself
    if ui.is_dir() and not ui.is_symlink():
        homebot.app.mount("/", StaticFiles(directory=ui, html=True))
    return homebot.app


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(build(), host="0.0.0.0", port=int(os.environ.get("HOMEBOT_PORT", "8000")))
