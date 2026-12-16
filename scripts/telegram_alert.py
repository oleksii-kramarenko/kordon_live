#!/usr/bin/env python3
"""Telegram alerts for the queue-collection workflow (Python standard library only).

Usage:
    python3 scripts/telegram_alert.py --failure     # «the workflow itself failed» (GitHub Actions `if: failure()` step)
    python3 scripts/telegram_alert.py "text"        # send an arbitrary text

Configuration comes from the environment only: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (GitHub Actions secrets).
If either is missing, nothing is sent and the exit code is 0, so the workflow works without Telegram.

The bot token is part of the Bot API URL (https://api.telegram.org/bot<TOKEN>/sendMessage). It is never logged,
printed or written to a file: errors are reported by exception type and HTTP status only, never with the URL.
scripts/fetch_queues.py imports send_telegram() from here for its own ETL alerts.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable

TELEGRAM_API = "https://api.telegram.org/bot{token}/sendMessage"
TELEGRAM_TIMEOUT_S = 15
TELEGRAM_MAX_TEXT = 4000  # Bot API limit is 4096 characters


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def telegram_config(env: dict[str, str] | None = None) -> tuple[str, str] | None:
    """(token, chat_id) when both are set, else None («alerts are switched off»)."""
    env = os.environ if env is None else env
    token = (env.get("TELEGRAM_BOT_TOKEN") or "").strip()
    chat_id = (env.get("TELEGRAM_CHAT_ID") or "").strip()
    return (token, chat_id) if token and chat_id else None


def send_telegram(text: str, env: dict[str, str] | None = None,
                  opener: Callable[..., object] = urllib.request.urlopen) -> bool:
    """Send `text` to TELEGRAM_CHAT_ID. True when Telegram accepted it; False when skipped or failed.

    Never raises on network/API errors: a failed alert must not fail the data run. `opener` is injectable for tests.
    """
    cfg = telegram_config(env)
    if cfg is None:
        log("Telegram alert skipped: TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are not set.")
        return False
    token, chat_id = cfg
    body = urllib.parse.urlencode({
        "chat_id": chat_id,
        "text": text[:TELEGRAM_MAX_TEXT],
        "disable_web_page_preview": "true",
    }).encode("utf-8")
    req = urllib.request.Request(TELEGRAM_API.format(token=token), data=body, method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with opener(req, timeout=TELEGRAM_TIMEOUT_S) as r:  # type: ignore[attr-defined]
            payload = json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        # Only the status code: the URL (with the token) and the body are not logged.
        log(f"Telegram alert failed: HTTP {e.code}")
        return False
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        log(f"Telegram alert failed: {type(e).__name__}")
        return False
    if not isinstance(payload, dict) or payload.get("ok") is not True:
        log("Telegram alert failed: the Bot API did not answer ok=true")
        return False
    log("Telegram alert sent.")
    return True


def run_url(env: dict[str, str] | None = None) -> str | None:
    """Link to the current GitHub Actions run, when running inside one."""
    env = os.environ if env is None else env
    server, repo, run_id = env.get("GITHUB_SERVER_URL"), env.get("GITHUB_REPOSITORY"), env.get("GITHUB_RUN_ID")
    return f"{server}/{repo}/actions/runs/{run_id}" if server and repo and run_id else None


def failure_text(env: dict[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    lines = [
        "🔴 Kordon Live: збій оновлення черг",
        "Workflow «Update border queues» завершився з помилкою: live_status.json не оновлено, "
        "на сайті лишаються попередні дані (вони посіріють через 120 хв).",
    ]
    if env.get("GITHUB_EVENT_NAME"):
        lines.append(f"Подія: {env['GITHUB_EVENT_NAME']}")
    url = run_url(env)
    if url:
        lines.append(f"Лог: {url}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if not args:
        log(__doc__ or "")
        return 2
    text = failure_text() if args == ["--failure"] else " ".join(args)
    send_telegram(text)
    return 0  # an alert problem never fails the workflow step


if __name__ == "__main__":
    sys.exit(main())
