"""[SID:5153 · connect step C1] `PUT /api/v2/desktop/relay/wp/host-key` — the main computer (device token) registers its signing key for the work-space handshake.

The key is the P-256 public key the computer will sign `sigH` with (contract `contracts/wp-handshake-v1.json`). WRITE-ONCE: the first registration wins; the same key again is answered the same (so a computer that does not know whether
its first call arrived can ask again); a DIFFERENT key for a computer that has one is refused with a word the computer can act on (`host_key_already_registered` — the computer has lost its own key and must be set up again;
there is no way to replace a key). A trigger in the database refuses any change as well (alembic 0518).

PROOF OF POSSESSION: the body carries the key, a time and a signature made with that key over (label ‖ this computer's setup id ‖ the key ‖ the time) — so a key that someone else holds, or a proof made for another
computer or another time, is not accepted. Only a caller whose device token is live gets any answer but 404 (the same as every other door of the line); registered only while the pipe line is on.
Nothing here logs the key, the signature or the body.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import time
import uuid

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse, Response

from app.core.database import async_session_factory
from app.routers.wp_host_stream import LOOKUP_BUDGET_S, _host, _not_found
from app.services import wp_handshake as hs
from app.services import wp_pipe_wiring as wiring
from app.services.wp_host_key import register

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v2/desktop", tags=["wp-pipe"])

BODY_MAX = 512  # a 65-byte key, a 64-byte signature and a time are about 250 bytes in base64url
BODY_WAIT_S = 3.0
PROOF_WINDOW_MS = 60_000
_NO_STORE = {"Cache-Control": "no-store"}


def _json(status: int, code: str | None, message: str, data: dict | None = None) -> JSONResponse:
    body = {"data": data, "error": None if code is None else {"code": code, "message": message}, "meta": None}
    return JSONResponse(status_code=status, content=body, headers=_NO_STORE)


def _invalid() -> JSONResponse:
    return _json(422, "invalid_request", "the request body is not valid")


def _b64(value: object, length: int) -> bytes | None:
    if not isinstance(value, str) or len(value) > 200:
        return None
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (binascii.Error, ValueError):
        return None
    return raw if len(raw) == length else None


def _parse(raw: bytes) -> tuple[bytes, int, bytes] | None:
    """(public key, time, signature) — or None for anything else. Read by hand: a validation error of a model carries what it refused."""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return None
    if not isinstance(data, dict) or set(data) != {"public_key", "ts_ms", "sig"}:
        return None
    pub, sig, ts = _b64(data["public_key"], 65), _b64(data["sig"], 64), data["ts_ms"]
    if pub is None or sig is None or not isinstance(ts, int) or isinstance(ts, bool) or not 0 <= ts < 2**63:
        return None
    return pub, ts, sig


@router.put("/relay/wp/host-key", include_in_schema=False)
async def wp_host_key(request: Request) -> Response:
    if wiring.host_streams() is None:  # the line did not start: the same not-found
        return _not_found()
    try:
        who = await asyncio.wait_for(_host(request.headers.get("authorization")), LOOKUP_BUDGET_S)
    except Exception:  # noqa: BLE001 — a database error or a slow lookup is a refusal like any other, never a 500
        who = None
    if who is None:
        return _not_found()
    declared = request.headers.get("content-length")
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
    parsed = _parse(raw)
    if parsed is None:
        return _invalid()
    pub, ts, sig = parsed
    setup_id, token_id = uuid.UUID(who[0]), uuid.UUID(who[1])
    if abs(int(time.time() * 1000) - ts) > PROOF_WINDOW_MS:
        return _invalid()
    try:
        proved = hs.verify(pub, sig, hs.host_key_message(setup_id.bytes, pub, ts))  # (a point that is not on the curve is refused here too)
    except hs.HandshakeError:
        proved = False
    if not proved:
        return _invalid()
    device_token = (request.headers.get("authorization") or "")[len("bearer "):].strip()
    try:
        async with asyncio.timeout(4.0):
            async with async_session_factory() as db:
                word = await register(db, setup_id=setup_id, token_id=token_id, device_token=device_token, pub=pub)
                if word == "registered":
                    await db.commit()
                else:
                    await db.rollback()
    except Exception as exc:  # noqa: BLE001 — the CLASS is logged, never the text
        logger.warning("wp host key: the registration failed (%s)", type(exc).__name__)
        word = "error"
    if word in ("registered", "already"):
        return _json(200, None, "", {"registered": True, "already": word == "already"})
    if word == "different":
        return _json(409, "host_key_already_registered", "this computer already has a different signing key")
    if word == "gone":
        return _not_found()  # the computer or its token went away between the authentication and now
    return _json(503, "host_key_unavailable", "the key could not be registered right now — try again")
