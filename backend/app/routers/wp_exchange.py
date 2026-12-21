"""[SID:5153 · session exchange 10c-1 · connect step C2] THE EXCHANGE DOOR — `POST /api/v2/desktop/relay/wp/exchange`: the main computer (device token) hands in the x_id it was given with an offer, the phone's first message
and the two signatures of the handshake (contracts/wp-handshake-v1.json), and gets a work-space session.

Registered only while the pipe line is on (`WP_PIPE_ENABLED` and one worker certain — the same condition as the offer door and the computer's stream); off, the path does not exist. NOTHING READS A SESSION YET (no gateway):
this door is built so that the day one does, a session means what it says. There is NO list of forbidden paths and no check of who the caller is beyond the computer's device token; such a list is an acceptance criterion of
the gateway PR. Until then what protects the door is only what a test pins: it exists only with the line on (test_the_door_is_mounted_only_with_the_line_on…), a session is made only after BOTH signatures held against the registered
keys (test_5153_wp_exchange_signature_realdb.py), and the reader takes only `sig_v1` sessions.

The body is exactly `{"x_id", "m1", "e_h", "n_h", "ts_h_ms", "sig_h", "sig_a"}`: lower-case hex of the fixed lengths of the contract (32 · 141 · 32 · 32 bytes; two 64-byte signatures) and the computer's clock in
milliseconds. The server compares M1 with the x_id's record, recomputes the transcript from the two REGISTERED public keys and checks both signatures; who the session is for still comes from the x_id's record only.

An UNauthenticated caller — no token, a token that is not live, the switch off, a slow lookup — gets the same answer as for a path the server does not have (404). A caller whose token IS live gets: 200 with the
session; 422 for a body that is not exactly the one above (said without a word of what was sent); or ONE refusal, 409 `exchange_refused`, the same bytes for every reason (an x_id that is unknown · spent · expired ·
another computer's, a pairing that moved, a signature that does not hold (there is no clock check since M5; the one limit on `ts_h_ms` is its JSON shape, 0 ≤ ts < 2^63), a pipe that has closed, a database that was busy). Every answer of a live token carries `Cache-Control: no-store` (the 404 for an unauthenticated caller is the one the app gives for a path it does not have, and is the same bytes); nothing here logs a secret, the body or a header.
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

BODY_MAX = 1200  # the seven fields are about 900 bytes of JSON (hex: 64 + 282 + 64 + 64 + 128 + 128, a 13-digit clock, the keys)
BODY_WAIT_S = 3.0
SPEND_BUDGET_S = 4.0  # the whole transaction (the statement timeout and the lock timeout are inside it)
_NO_STORE = {"Cache-Control": "no-store"}


def _invalid() -> JSONResponse:
    return JSONResponse(status_code=422, content={"data": None, "error": {"code": "invalid_request", "message": "the request body is not valid"}, "meta": None}, headers=_NO_STORE)


_REFUSED_BODY = {"data": None, "error": {"code": "exchange_refused", "message": "the exchange was refused"}, "meta": None}


def _refused() -> JSONResponse:
    """the one refusal: the same bytes whatever the reason"""
    return JSONResponse(status_code=409, content=_REFUSED_BODY, headers=_NO_STORE)


_FIELDS = {"x_id": 32, "m1": 141, "e_h": 32, "n_h": 32, "sig_h": 64, "sig_a": 64}  # byte lengths: the contract's layout (contracts/wp-handshake-v1.json)
_HEX = frozenset("0123456789abcdef")


def _parse(raw: bytes) -> dict | None:
    """the seven fields decoded, or None for anything else. Read by hand: a validation error of a model carries the INPUT it refused, and the body is where a secret is."""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return None
    if not isinstance(data, dict) or set(data) != set(_FIELDS) | {"ts_h_ms"}:
        return None
    out: dict = {}
    for name, size in _FIELDS.items():
        v = data[name]
        if not isinstance(v, str) or len(v) != 2 * size or not _HEX.issuperset(v):
            return None
        out[name] = bytes.fromhex(v)
    ts = data["ts_h_ms"]
    if not isinstance(ts, int) or isinstance(ts, bool) or not 0 <= ts < 2**63:
        return None
    out["ts_h_ms"] = ts
    return out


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
    fields = _parse(raw)
    if fields is None:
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
                    result = await spend(db, **fields, setup_id=uuid.UUID(setup_id), token_id=uuid.UUID(token_id), device_token=device_token, pipe_alive=pipe_alive)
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
