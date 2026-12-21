"""[SID:5153 AC0 · server line 1] The work-space pipe's connect route — `GET /wp/v1/pipe/{pipe_id_hex}` + `Authorization: Bearer <device token>` +
a WebSocket upgrade (AC0 design v2.4 W3). Registered only when `WP_PIPE_ENABLED` is on (default off); pipes come to be only by
`PipeRegistry.offer`, which no route calls yet. A role takes only a principal of its own kind (the host role: a computer's device token; the app role: a phone, whose credential comes in session exchange 10b).

EVERY failure looks the same: before the upgrade (a bad id · no or a wrong token · a revoked device · a pipe that is not here, is another
process's, another organization's or closed · too many unauthenticated sockets from one address) the answer is one 404 with an empty body and
the same headers, after a fixed floor of time; after the upgrade (a capability that is not 32 bytes, wrong, already spent · a role already
taken · a text frame · too slow) the socket is closed 1000 with no reason after the same floor. The reason goes to a counter word, never to
the caller. The server reads no record: after the capability it copies bytes; before the pair it reads one frame only to close on early data (see `wp_pipe_registry`).
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time

from fastapi import APIRouter, WebSocket
from starlette.responses import Response
from starlette.websockets import WebSocketDisconnect

from app.core.client_ip import audit_client_ip
from app.core.database import async_session_factory
from app.services import desktop_relay as relay
from app.services.wp_pipe_registry import CAP_LEN, PREAUTH_WAIT_S, REFUSAL_DELAY_S, registry

logger = logging.getLogger(__name__)
router = APIRouter(tags=["wp-pipe"])

_NO_BODY_HEADERS = {"cache-control": "no-store"}
LOOKUP_BUDGET_S = 0.25  # the device-token lookup (a database read) may take this long and no longer: a slow database must not make a refusal take longer than the floor, which would tell it apart
_BEARER = "bearer "
# A phone's ticket as the offer door hands it out: 32 random bytes as 64 lower-case hex. It can never be a device token: the one place that makes a device token is `desktop_relay.issue_device_token`
# (`"sdt_" + token_urlsafe(32)`, 47 characters, and `s` `t` `_` are not hex digits), and `device_for_token` refuses anything that does not start with `sdt_` — the two shapes cannot overlap, and a test pins it.
_TICKET = re.compile(r"[0-9a-f]{64}")


async def _floor(started: float) -> None:
    left = REFUSAL_DELAY_S - (time.monotonic() - started)
    if left > 0:
        await asyncio.sleep(left)


async def _deny(ws: WebSocket, started: float, word: str) -> None:
    """before the upgrade: the one 404 (empty body) after the floor; the word is counted, never sent"""
    registry().refused[word] = registry().refused.get(word, 0) + 1
    await _floor(started)
    await ws.send_denial_response(Response(status_code=404, content=b"", headers=_NO_BODY_HEADERS))


async def _device(token_header: str | None) -> tuple[str, str] | None:
    """(organization, device) of a live device token — None for anything else"""
    if not token_header or token_header[: len(_BEARER)].lower() != _BEARER:
        return None
    async with async_session_factory() as db:
        setup = await relay.device_for_token(db, token_header[len(_BEARER):].strip())
    if setup is None or setup.org_id is None:
        return None
    return str(setup.org_id), str(setup.id)


async def _credential(token_header: str | None) -> tuple[str, str, str] | None:
    """(organization, KIND, id) of what the caller authenticated as — None for anything else. Today the route knows one credential, a computer's
    device token, so the kind is `computer` (the host role); a phone does not come through here — its ticket is judged by `connect` itself, from memory. The kind comes from HOW the
    caller was authenticated, never from anything the client sent."""
    who = await _device(token_header)
    return None if who is None else (who[0], "computer", who[1])


def _ticket_of(token_header: str | None) -> bytes | None:
    """the 32 ticket bytes when the header is `Bearer <64 lower-case hex>` — None for anything else (then the header is judged as a device token, as before). Looks at the SHAPE only: no database, no secret compared here"""
    if not token_header or token_header[: len(_BEARER)].lower() != _BEARER:
        return None
    text = token_header[len(_BEARER):].strip()
    return bytes.fromhex(text) if _TICKET.fullmatch(text) else None


def _pipe_id(hex_id: str) -> bytes | None:
    if len(hex_id) != 32:
        return None
    try:
        return bytes.fromhex(hex_id)
    except ValueError:
        return None


@router.websocket("/wp/v1/pipe/{pipe_id_hex}")
async def connect(ws: WebSocket, pipe_id_hex: str) -> None:
    started = time.monotonic()
    reg = registry()
    ip = audit_client_ip(ws) or "unknown"  # type: ignore[arg-type]  # the same rule as every other address the server counts
    if not reg.preauth_enter(ip):
        await _deny(ws, started, "preauth_cap")
        return
    try:
        pid = _pipe_id(pipe_id_hex)
        who = None
        why = "no_pipe"
        ticket = _ticket_of(ws.headers.get("authorization"))
        if pid is not None and ticket is not None:
            # THE PHONE (session exchange 10b-3b-ii): its ticket opens only the phone side of the pipe it was made for. Memory only — not one database line on this path; a wrong ticket, a spent
            # pipe, another pipe's ticket and a pipe that is not here are the same answer (the 404 below, after the same floor). The ticket is not spent here: the capability frame and `claim` spend it.
            found = reg.find_by_ticket(pid, hashlib.sha256(ticket).digest())
        else:
            if pid is not None:
                try:
                    who = await asyncio.wait_for(_credential(ws.headers.get("authorization")), LOOKUP_BUDGET_S)
                except Exception:  # a database error or a lookup that took too long is a refusal like any other (the same 404), never a 500
                    who = None
                    why = "lookup_failed"
            found = reg.find(pid, *who) if (pid is not None and who is not None) else None
        if found is None:
            await _deny(ws, started, why)
            return
        pipe, role = found
        await ws.accept()
        taken = False
        attempted = False
        held = reg.pending_add(ws, (pid, role))  # type: ignore[arg-type]  # a socket the process closes when it goes down while this one still waits for its capability (and bounded: the registry counts why it refused)
        try:
            if held:
                msg = await asyncio.wait_for(ws.receive(), PREAUTH_WAIT_S)
                cap = msg.get("bytes")
                if msg.get("type") == "websocket.receive" and cap is not None and len(cap) == CAP_LEN:
                    attempted = True
                    taken = reg.claim(pipe, role, cap, ws)  # type: ignore[arg-type]  # (a refused claim counts its own reason)
        except (asyncio.TimeoutError, WebSocketDisconnect, RuntimeError):
            taken = False
        finally:
            reg.pending_discard(ws)  # type: ignore[arg-type]  # from here the socket belongs to the pipe (taken) or is closed below
        if not taken:
            if held and not attempted:  # no usable capability frame came (silence · a disconnect · a text frame · a wrong length); every other word is counted by the registry itself
                reg._connect_refused("no_cap")
            await _floor(started)
            try:
                await ws.close(code=1000)
            except Exception:
                pass
            return
    finally:
        reg.preauth_leave(ip)
    await reg.serve(pipe, role)
