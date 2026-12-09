"""[SID:5153 · session exchange 10c-1] THE EXCHANGE DOOR — `POST /api/v2/desktop/relay/wp/exchange`: the main computer (device token) hands in the x_id it was given with an offer and gets a work-space session.

Registered only while the pipe line is on (`WP_PIPE_ENABLED` and one worker certain — the same condition as the offer door and the computer's stream); off, the path does not exist. NOTHING READS A SESSION YET (no gateway):
this door is built so that the day one does, a session means what it says. It is on the list of paths that no computer-side product code may call until the connect step stands (the signature fields of design R6 come
with that step, which also voids every session made without them: `wp_sessions.proof`).

An UNauthenticated caller — no token, a token that is not live, the switch off, a slow lookup — gets the same answer as for a path the server does not have (404). A caller whose token IS live gets: 200 with the
session; 422 for a body that is not exactly `{"x_id": "<64 hex>"}` (said without a word of what was sent); or ONE refusal, 409 `exchange_refused`, the same bytes for every reason (an x_id that is unknown · spent · expired ·
another computer's, a pairing that moved, a pipe that has closed, a database that was busy). Who the session is for is read from the x_id's record, never from the request. `Cache-Control: no-store`; nothing here logs a
secret, the body or a header.
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse, Response

from app.core.database import async_session_factory
from app.routers.wp_host_stream import LOOKUP_BUDGET_S, _host, _not_found
from app.services import wp_pipe_wiring as wiring
from app.services.wp_exchange_spend import Issued, spend, void_session
from app.services.wp_pipe_registry import registry

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v2/desktop", tags=["wp-pipe"])

BODY_MAX = 128  # `{"x_id": "<64 hex>"}` is 78 bytes
BODY_WAIT_S = 3.0
SPEND_BUDGET_S = 4.0  # the whole transaction (the statement timeout and the lock timeout are inside it)
_NO_STORE = {"Cache-Control": "no-store"}


def _invalid() -> JSONResponse:
    return JSONResponse(status_code=422, content={"data": None, "error": {"code": "invalid_request", "message": "the request body is not valid"}, "meta": None}, headers=_NO_STORE)


_REFUSED_BODY = {"data": None, "error": {"code": "exchange_refused", "message": "the exchange was refused"}, "meta": None}


def _refused() -> JSONResponse:
    """the one refusal: the same bytes whatever the reason"""
    return JSONResponse(status_code=409, content=_REFUSED_BODY, headers=_NO_STORE)


def _parse(raw: bytes) -> bytes | None:
    """the x_id (32 bytes), or None for anything else. Read by hand: a validation error of a model carries the INPUT it refused, and the body is where a secret is."""
    try:
        data = json.loads(raw)
        if isinstance(data, dict) and set(data) == {"x_id"} and isinstance(data["x_id"], str) and len(data["x_id"]) == 64:
            return bytes.fromhex(data["x_id"])
    except (ValueError, TypeError, RecursionError):
        pass
    return None


@router.post("/relay/wp/exchange", include_in_schema=False)
async def wp_exchange(request: Request) -> Response:
    if wiring.host_streams() is None or wiring.guard() is None:  # the line did not start: the same not-found
        return _not_found()
    header = request.headers.get("authorization")
    try:
        who = await asyncio.wait_for(_host(header), LOOKUP_BUDGET_S)
    except Exception:  # a database error or a slow lookup is a refusal like any other — never a 500
        who = None
    if who is None:
        return _not_found()
    declared = request.headers.get("content-length")  # a body with no length (chunked) is not taken: the bound below needs the size first
    if declared is None or not declared.isdigit() or int(declared) > BODY_MAX:
        return _invalid()
    raw = b""
    try:
        async with asyncio.timeout(BODY_WAIT_S):
            async for chunk in request.stream():
                if len(raw) + len(chunk) > BODY_MAX:
                    return _invalid()
                raw += chunk
    except TimeoutError:
        return _invalid()
    x_id = _parse(raw)
    if x_id is None:
        return _invalid()
    setup_id, token_id = who
    device_token = header.split(None, 1)[1].strip()  # (`_host` accepted it: «Bearer <token>»)
    reg = registry()

    def pipe_alive(pipe_id: bytes, org_id: str, setup_key: str) -> bool:
        return reg.find(pipe_id, org_id, "computer", setup_key) is not None

    try:
        async with asyncio.timeout(SPEND_BUDGET_S):
            async with async_session_factory() as db:
                try:
                    result = await spend(db, x_id=x_id, setup_id=uuid.UUID(setup_id), token_id=uuid.UUID(token_id), device_token=device_token, pipe_alive=pipe_alive)
                    if not isinstance(result, Issued):
                        await db.rollback()
                        if result.reason == "moved" and result.pipe_id is not None:
                            reg.cancel(result.pipe_id)  # the pairing the pipe was offered under is gone: the pipe ends now, not at the guard's next round (idempotent)
                        logger.info("wp exchange refused (%s)", result.reason)
                        return _refused()
                    await db.commit()
                    # the pipe may have closed between the spend's look and now: a session for a pipe that is gone is voided before it is answered. (A pipe that closes AFTER this look, while the answer is on its way, is not made impossible
                    # here — nothing can: the READER asks the registry, `session_current(pipe_alive=…)`, so a token that arrives for a pipe that is gone has nothing behind it.)
                    if reg.find(result.pipe_id, result.org_id, "computer", setup_id) is None:  # (no await between this look and the return of the answer)
                        try:
                            await void_session(db, result.pipe_id)
                            await db.commit()
                        except Exception:  # noqa: BLE001 — nobody has the token (the answer is the refusal); the row ends by its own clock
                            logger.warning("wp exchange: the session of a closed pipe could not be voided")
                        logger.info("wp exchange refused (pipe_gone_after_commit)")
                        return _refused()
                except BaseException:
                    await db.rollback()
                    raise
    except Exception as exc:  # noqa: BLE001 — a timeout, a database error: the same refusal (the CLASS is logged, never the text)
        logger.warning("wp exchange failed (%s)", type(exc).__name__)
        return _refused()
    return JSONResponse(status_code=200, content={"session": result.token.hex(), "pipe_id": result.pipe_id.hex(), "expires_in_s": result.expires_in_s}, headers=_NO_STORE)
