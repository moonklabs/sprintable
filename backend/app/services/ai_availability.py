"""story 5164 — «is an AI connected to this server?» asked ONCE, before a screen (or the job it queues) calls Vertex.

A server without Vertex credentials used to find that out on every call: `google.auth.default()` waits for the metadata server (about 3 s, measured on a copy
without credentials) and answers «no credentials» — the retro synthesis then ran its whole queue and told the person to «try again», the loop context panel said
«history skipped» and the hypothesis card «could not load», each in its own words and each after the wait.

`ai_connected()` is the one question. It reuses the check `embed_text` itself makes (`embedding_client.has_credentials`: the credentials variable or Application
Default Credentials) — nothing new is believed — and remembers the answer for `TTL_SECONDS`, so only the first ask (the server asks at start-up, in a thread) can wait.
It answers `True` for a server whose credentials are there even when Vertex later refuses a call (a refused call still ends as `None` at the caller, as before):
this is «is an AI connected», not «is the AI up».

Where it is asked: the entry of each screen (retro synthesis · loop context pack · similar-hypotheses search), the hypothesis «AI draft» and the briefing a status change makes.
Where it is NOT asked, on purpose: the retro worker for a job queued before the credentials went away (the entry already refused every later one) and the embedding
backlog timer / cron (no screen waits on it; it keeps its own lookup).
"""
from __future__ import annotations

import asyncio
import threading
import time

from app.services import embedding_client

AI_NOT_CONNECTED_CODE = "AI_NOT_CONNECTED"
TTL_SECONDS = 300.0

_lock = threading.Lock()
_answer: "tuple[bool, float] | None" = None  # (connected, monotonic time it was read)


def reset_cache() -> None:
    """forget the remembered answer (tests; and a start-up that has just changed the credentials)"""
    global _answer
    with _lock:
        _answer = None


def remember_answer_for_tests(connected: bool) -> None:
    """tests only: make the remembered answer `connected` for a day, so no credential is read (`tests/conftest.py::_ai_is_connected_by_default`)"""
    global _answer
    with _lock:
        _answer = (connected, time.monotonic() + 86400.0)


def ai_connected() -> bool:
    """True when this server has what a Vertex call needs. May block once per `TTL_SECONDS` (the credential lookup) — from async code use `ai_connected_async`."""
    global _answer
    with _lock:  # one lookup at a time: concurrent first askers wait for the same answer instead of each paying the ~3 s
        now = time.monotonic()
        if _answer is not None and now - _answer[1] < TTL_SECONDS:
            return _answer[0]
        connected = bool(embedding_client.has_credentials())
        _answer = (connected, time.monotonic())
        return connected


async def ai_connected_async() -> bool:
    """the same answer without holding the event loop: a remembered answer returns at once, only a first / expired ask goes to a thread"""
    if _answer is not None and time.monotonic() - _answer[1] < TTL_SECONDS:
        return _answer[0]
    return await asyncio.to_thread(ai_connected)


def not_connected_detail(locale: str) -> dict:
    """the body of the refusal: a code the web screens switch on, and the sentence (catalog `ai.not_connected`) for whoever reads it raw (an agent, a log)"""
    from app.services.i18n_catalog import t

    return {"code": AI_NOT_CONNECTED_CODE, "message": t("ai.not_connected", locale)}


def warm_in_background() -> None:
    """ask once at start-up in a daemon thread, so the first person to press an AI button does not pay the lookup (nothing awaits it; a failure is just «ask again later»)"""

    def _ask() -> None:
        try:
            ai_connected()
        except Exception:  # noqa: BLE001 — a failed warm-up changes nothing: the first real ask does the lookup
            pass

    threading.Thread(target=_ask, name="ai-availability-warmup", daemon=True).start()
