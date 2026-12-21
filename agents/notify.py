# Homebot puts this next to every app's main.py as homebot.py, with the app's own address and key filled in.
import os
import time

import httpx

URL = ""
KEY = ""


def notify(title: str, text: str = "", link: str = "") -> None:
    """Send the user a notification. link: the Homebot page a tap opens, such as "/?app=my-app"; the app's own page when empty."""
    if not title.strip():
        raise ValueError("A notification needs a title.")
    if link and link != "/" and not link.startswith("/?"):
        raise ValueError('A link opens a Homebot page, like "/?app=my-app".')
    if os.environ.get("HOMEBOT_TEST"):
        print(f"Notification (a test, not sent): {title} | {text} | {link or 'the app page'}")
        return
    for wait in (5, 15, 40, 0):  # Homebot restarts now and then; only a failed connection is tried again, so nothing is sent twice
        try:
            r = httpx.post(URL, json={"title": title, "text": text, "link": link}, headers={"authorization": f"Bearer {KEY}"}, timeout=30)
            break
        except (httpx.ConnectError, httpx.ConnectTimeout):
            if not wait:
                raise
            time.sleep(wait)
    if r.is_error:
        raise RuntimeError(f"Homebot refused the notification: {r.text}")
    answer = r.json()
    print(f"Notification sent: {title}" if answer["sent"] else f"Notification not sent, {answer['why']}: {title}")


def result(value):
    """Hand value to the app's own page (homebot.call there gets it). It must be JSON. Returns value, so `return result(x)` works."""
    import json

    text = json.dumps(value)
    if len(text) > 100_000:
        raise ValueError("result() takes up to 100 kB of JSON.")
    try:
        from prefect import get_run_logger

        get_run_logger().info("HOMEBOT_RESULT " + text)
    except Exception:  # outside a flow run, as in app_test
        print("HOMEBOT_RESULT " + text)
    return value
