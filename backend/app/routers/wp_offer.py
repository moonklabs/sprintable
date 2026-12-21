"""[SID:5153 · session exchange 10b-3b] THE OFFER DOOR — `POST /api/v2/desktop/computers/{setup_id}/wp/pipes`: a logged-in person's phone asks for a place on the pipe to ONE of the person's computers.

Registered only while the pipe line is on (`WP_PIPE_ENABLED` and one worker certain — the same condition as the computer's stream); off, the path does not exist.

The order is the design's §3 and it is the point — «a credential leaves only after the commit»:
  1. the transaction reads the pairing identity (the person's own phone key, paired with that computer now) and holds the key row, the pairing row and the computer's row with a SHARE lock;
  2. the registry `offer` (memory only, undoable; every limit refuses HERE, before any database write);
  3. the x_id row is inserted and COMMITTED (hash only — the plaintext `x_id` is kept nowhere);
  4. only after the commit: (a) the computer's stream box gets `cap_host` and `x_id`, (b) the answer gives the phone `pipe_id`, `ticket`, `cap_phone` and — [C2] — the `x_id` and the pairing's `gen` it puts into its first handshake message (M1; contracts/wp-handshake-v1.json). The phone holding the x_id gives it no power to spend it: the exchange needs the computer's device token, the computer's signature and the phone's own.
  Anything that fails after 2 ends the pipe again (`registry.cancel`, synchronous) — so no credential has left, because 4 had not run yet. A process that dies between 2 and 4 loses the memory; the row expires in 20 s.

The three secrets are 32 random bytes each, made here, in this process; the registry gets their hashes only (`ticket_hash` · `cap_hash` ×2). The answer is `Cache-Control: no-store`; nothing in this module logs a secret, the body or the headers.
No relay command row is read or written.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import secrets
import time
import uuid

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import async_session_factory
from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id_no_project_gate
from app.dependencies.database import get_db
from app.models.desktop_setup import DesktopSetup
from app.models.wp_exchange import WpExchangeId
from app.routers.desktop_commands import _error, _person
from app.services import wp_pipe_wiring as wiring
from app.services.pg_pubsub import fire_and_forget
from app.services.desktop_relay import DesktopRelayError
from app.services.wp_host_streams import BoxFull, NoStream
from app.services.wp_pipe_db import hash_x_id, purge_exchange_ids, read_pair_identity, record_exchange_id
from app.services.wp_pipe_registry import PipeLimit, RegistryClosing, RegistryNotReady, SlotLimit, registry

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v2/desktop", tags=["wp-pipe"])

_NO_STORE = {"Cache-Control": "no-store"}


BODY_MAX = 256  # `{"phone_key_id": "<uuid>"}` is about 60 bytes
BODY_WAIT_S = 3.0  # a body that has not arrived by now is refused (the request holds a database connection while it waits)
PURGE_EVERY_S = 600.0  # the x_id rows of offers nobody took are swept this often, by whichever offer comes first
_last_purge = [float("-inf")]
_sweeping = [False]  # one sweep at a time (one event loop: the check and the set have no await between them)
_sweep_task: list = [None]  # the running sweep (tests wait on it; `fire_and_forget` is what keeps it alive)
SWEEP_WAIT_S = 2.0


def _maybe_purge() -> None:
    """best effort: start a sweep of the rows that expired long ago (no other caller sweeps them until the exchange exists). The offer does NOT wait for it: the sweep is a task of its own in ITS OWN session,
    so whatever happens to it (an error, a timeout, a slow close) or to the offer (a cancellation) never touches the other, and the offer's latency does not include it."""
    now = time.monotonic()
    if _sweeping[0] or now - _last_purge[0] < PURGE_EVERY_S:
        return
    _sweeping[0] = True
    _sweep_task[0] = fire_and_forget(_sweep(now))  # the repo's one way to start a task nobody awaits: it holds the task and is drained at shutdown
    if _sweep_task[0] is None:  # no running loop: nothing started
        _sweeping[0] = False
    else:  # cleared when the TASK ends, however it ends — a task cancelled before its first step never reaches the `finally` of `_sweep`
        _sweep_task[0].add_done_callback(_sweep_ended)


def _sweep_ended(_task) -> None:
    _sweeping[0] = False


async def _sweep(started: float) -> None:
    """the time of the last sweep moves only when a sweep succeeded (a failed one is tried again by the next offer); the running mark is cleared by `_sweep_ended` when the task ends, however it ends"""
    try:
        async with asyncio.timeout(SWEEP_WAIT_S):
            async with async_session_factory() as sweep:
                await purge_exchange_ids(sweep)
                await sweep.commit()
        _last_purge[0] = started
    except Exception:  # noqa: BLE001 — a sweep that failed is logged and the next offer tries again
        logger.warning("wp offer: the x_id sweep failed")


async def _forget_row(db: AsyncSession, x_id: bytes) -> None:
    """the offer ended before anything was handed on: its committed row has nothing left to say"""
    try:
        await db.execute(delete(WpExchangeId).where(WpExchangeId.x_id_hash == hash_x_id(x_id)))
        await db.commit()
    except Exception:  # noqa: BLE001 — the row expires by itself
        await db.rollback()


def _parse(raw: bytes) -> uuid.UUID | None:
    """the phone's key id, or None for anything else. Read by hand, not by a model: a validation error of a model carries the INPUT it refused, and a body that is not the one field is
    where a client could put a credential — nothing a refusal says may contain what the client sent."""
    try:
        data = json.loads(raw)
        if isinstance(data, dict) and set(data) == {"phone_key_id"} and isinstance(data["phone_key_id"], str):
            return uuid.UUID(data["phone_key_id"])
    except (ValueError, TypeError, RecursionError):
        pass
    return None


class _Delivered(JSONResponse):
    """the answer, with a cleanup that runs if it cannot be sent (the request was cancelled, the send raised): the pipe is ended and the computer's frame is taken back.
    BEST EFFORT, said plainly: the app's middleware (BaseHTTPMiddleware) buffers the answer between this class and the real connection, so a phone that left AFTER this send is not seen here.
    What holds in every case is the registry's own window — an offer whose phone never connects ends by the clock, and the computer's frame is swept with it (a test pins that)."""

    def __init__(self, content, cleanup, **kw) -> None:
        super().__init__(content, **kw)
        self._cleanup = cleanup

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except BaseException:
            self._cleanup()
            raise


def _secret() -> bytes:
    return secrets.token_bytes(32)


def _h(value: bytes) -> bytes:
    return hashlib.sha256(value).digest()


async def _gate(db: AsyncSession, auth: AuthContext, org_id: uuid.UUID, setup_id: uuid.UUID, member, phone_key_id: uuid.UUID):
    """the computer is the person's, the switch is on, and the person's own phone is paired with it NOW (the pairing identity: the key row and the pairing row are held FOR SHARE until the commit).
    THE LOCKS, said exactly: the computer's row is READ here with no lock of its own; the only hold on it is the foreign-key check of the x_id insert (FOR KEY SHARE), which neither a disconnect nor an
    account cut-off (`auth.py`: the phone keys revoked, then the computers' rows updated) nor `replace_pairings` (the computer's row, then the key rows, then the pairing rows FOR UPDATE) waits for — so no ring
    is possible with any of them (three tests hold each of them open and watch the offer finish). A stronger lock on the computer's row taken here BEFORE the phone's rows would make a ring with the cut-off;
    one taken AFTER them would make a ring with `replace_pairings`.
    What this does NOT do: wait for a disconnect that is still in flight. The guard ends the pipe within its own two periods (revocation + ≤ one period + 1 s) — the residual the design states."""
    from app.services import remote_control
    from app.services.desktop_changes import may_read
    from app.services.desktop_commands import org_role

    user_id = uuid.UUID(str(auth.user_id))
    setup = (await db.execute(
        select(DesktopSetup).where(DesktopSetup.id == setup_id, DesktopSetup.org_id == org_id).execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if setup is None or not may_read(setup, user_id):  # one answer for «no such computer» · «not yours» · «that phone is not paired with it»
        raise DesktopRelayError(409, "phone_not_paired", "this phone is not paired with that computer")
    if setup.exchanged_at is None or await org_role(db, org_id, user_id) is None:
        raise DesktopRelayError(403, "not_allowed_to_use_the_pipe", "only the person who paired this computer can open a pipe to it")
    if not await remote_control.is_enabled(db, org_id):
        raise DesktopRelayError(403, "remote_control_off", "remote control is off for this organization")
    identity = await read_pair_identity(db, member_id=uuid.UUID(str(member.id)), phone_id=phone_key_id, setup_id=setup_id)
    if identity is None:
        raise DesktopRelayError(409, "phone_not_paired", "this phone is not paired with that computer")
    return setup, identity


def _undo(reg, streams, setup_key: str, pipe_id: bytes) -> None:
    reg.cancel(pipe_id)
    streams.withdraw(setup_key, pipe_id)


def _no_store(response: JSONResponse) -> JSONResponse:
    response.headers["Cache-Control"] = "no-store"
    return response


def _invalid() -> JSONResponse:
    """the body is not exactly `{"phone_key_id": <uuid>}` — said without a word of what was sent"""
    return JSONResponse(status_code=422, content={"data": None, "error": {"code": "invalid_request", "message": "the request body is not valid"}, "meta": None}, headers=_NO_STORE)


def _refusal(word: str) -> JSONResponse:
    table = {
        "line_off": (503, "pipe_line_not_ready", "the pipe line is not ready — try again in a moment"),
        "computer_not_listening": (409, "computer_not_listening", "the computer is not connected to the server right now"),
        "slots_full": (429, "pipe_slots_full", "too many pipes are open for this phone, person or computer — try again in a moment"),
        "capacity": (503, "pipe_capacity", "the server has no free place for a pipe right now — try again in a moment"),
        "computer_not_ready": (409, "computer_not_ready", "the computer has not finished setting up the work-space pipe — update its app and try again"),
        "generation_range": (409, "pairing_generation_out_of_range", "this pairing cannot be used for a pipe — set the phone up again"),
        "box_full": (503, "computer_busy", "the computer has not taken its earlier requests yet — try again in a moment"),
    }
    status, code, message = table[word]
    return JSONResponse(status_code=status, content={"data": None, "error": {"code": code, "message": message}, "meta": None}, headers={**_NO_STORE, **({"Retry-After": "5"} if status in (429, 503) else {})})


@router.post("/computers/{setup_id}/wp/pipes")
async def offer_pipe(
    setup_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    declared = request.headers.get("content-length")  # a body with no length (chunked) is not taken: the bound below needs the size first
    if declared is None or not declared.isdigit() or int(declared) > BODY_MAX:
        return _invalid()
    raw = b""
    try:
        async with asyncio.timeout(BODY_WAIT_S):  # read BEFORE the person's rows are touched, and never longer than this
            async for chunk in request.stream():
                if len(raw) + len(chunk) > BODY_MAX:  # checked before the chunk is joined
                    return _invalid()
                raw += chunk
    except TimeoutError:
        return _invalid()
    phone_key_id = _parse(raw)
    if phone_key_id is None:
        return _invalid()
    member = await _person(db, auth, org_id, interactive=True)
    _maybe_purge()
    streams, guard = wiring.host_streams(), wiring.guard()
    if streams is None or guard is None:
        return _refusal("line_off")  # the line did not start (see main.py): no offer is taken
    try:
        setup, identity = await _gate(db, auth, org_id, setup_id, member, phone_key_id)
    except DesktopRelayError as exc:
        await db.rollback()
        return _no_store(_error(exc))
    if not 0 <= int(identity.pairing_generation) < 2**32:  # the handshake carries the generation as u32 (contracts/wp-handshake-v1.json): a larger one is never cut to fit
        await db.rollback()
        return _refusal("generation_range")
    setup_key, member_key, org_key = str(setup.id), str(member.id), str(org_id)  # read now: after the commit the rows are expired and are not read again
    if not setup.wp_host_sign_pub:  # [C2] the exchange checks the computer's signature: a computer that has registered no signing key cannot be offered a pipe (nothing is made for it)
        await db.rollback()
        return _refusal("computer_not_ready")
    host_key_hash = _h(bytes(setup.wp_host_sign_pub))  # the key the computer has NOW (write-once): the exchange compares it with the key then
    if not streams.has_stream(setup_key):
        await db.rollback()
        return _refusal("computer_not_listening")  # asked before anything is made: a pipe nobody can be told about is not offered
    ticket, cap_phone, cap_host = _secret(), _secret(), _secret()
    reg = registry()
    try:  # (2) memory only; the limits refuse here, before any database write
        pipe_id = reg.offer(
            org_id=org_key, member_id=member_key,
            principals={"a": ("phone", str(phone_key_id)), "h": ("computer", setup_key)},
            cap_hashes={"a": _h(cap_phone), "h": _h(cap_host)}, ticket_hash=_h(ticket), identity=identity,
        )
    except SlotLimit:
        await db.rollback()
        return _refusal("slots_full")
    except (PipeLimit, RegistryClosing, RegistryNotReady) as exc:
        await db.rollback()
        return _refusal("capacity" if isinstance(exc, PipeLimit) else "line_off")
    try:  # (3) the x_id row, committed: the credentials leave only after this
        x_id = await record_exchange_id(db, pipe_id=pipe_id, identity=identity, host_key_hash=host_key_hash)
        await db.commit()
    except BaseException:
        reg.cancel(pipe_id)  # nothing has left: no credential was released yet
        raise
    try:  # (4a) the computer's box — synchronous, no await between the commit and the answer
        streams.put(setup_key, pipe_id, cap_host, x_id)
    except (NoStream, BoxFull) as exc:
        reg.cancel(pipe_id)
        await _forget_row(db, x_id)
        return _refusal("computer_not_listening" if isinstance(exc, NoStream) else "box_full")
    except BaseException:
        reg.cancel(pipe_id)
        raise
    # (4b) the phone's answer — if it cannot be delivered, the pipe is ended and the computer's frame is taken back
    return _Delivered({"pipe_id": pipe_id.hex(), "ticket": ticket.hex(), "cap_phone": cap_phone.hex(), "x_id": x_id.hex(), "gen": int(identity.pairing_generation)}, lambda: _undo(reg, streams, setup_key, pipe_id), status_code=200, headers=_NO_STORE)
