"""story #4529 (E-DESKTOP-2 B-1) — the device relay: one outward connection per device (SSE down · POST up). Contract: doc
«E-DESKTOP-2 B-1 — 기기 줄 계약 v1» (02d2cf71).

Authenticated by the device token alone (`x-desktop-device-token`): an agent key or a person's token is no device here (401),
and the device token is no identity anywhere else (no other dependency reads that header). Nothing up carries terminal bytes,
prompt text, a path or a key — every body forbids extra fields.
"""
from __future__ import annotations

import asyncio
import json
import logging
import random
import re
import time
import uuid

from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import async_session_factory
from app.core.sse_event_name import sse_event_name
from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id_no_project_gate
from app.dependencies.database import get_db
from app.models.desktop_setup import DesktopSetup
from app.services import desktop_changes, desktop_clock, desktop_usage, pairing_sessions
from app.services import desktop_relay as relay
from app.services.agent_permissions import HostAdded, HostConfirm, PairingReveal, PairingSnapshot, PermissionRequestReport, SealTargetsRequest, Withdrawal
from app.services.desktop_relay import SESSION_KEY_PATTERN

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v2/desktop", tags=["desktop"])

_LIFESPAN_SEC = 300  # closed before Cloud Run's request timeout; the daemon reconnects from its last id
_LIFESPAN_JITTER_SEC = 30
_HEARTBEAT_SEC = 30
_RECHECK_SEC = 30
_BACKSTOP_SEC = 30  # a read even without a wake (a wake lost on the way) — new commands come by the wake (PO 05:43Z)
_STREAMS_PER_DEVICE = 2  # a reconnect may overlap the old connection for a moment


_LAST_EVENT_ID_RE = re.compile(r"^\d{1,20}$")


def _start_seq(header: str | None, *, latest: int) -> int:
    """story #4554 ②: the cursor the stream resumes from — 0 when none is given, 400 `invalid_last_event_id` when it is not a
    non-negative integer, and never past the device's latest command number."""
    if header is None or header.strip() == "":
        return 0
    value = header.strip()
    if not _LAST_EVENT_ID_RE.match(value):
        raise HTTPException(status_code=400, detail={"code": "invalid_last_event_id", "message": "Last-Event-ID must be a non-negative integer"})
    return min(int(value), latest)


def _error(exc: relay.DesktopRelayError) -> JSONResponse:
    error = {"code": exc.code, "message": exc.message, **({"detail": exc.detail} if exc.detail else {})}
    return JSONResponse(status_code=exc.status, content={"data": None, "error": error, "meta": None})


async def _device(
    db: AsyncSession = Depends(get_db),
    x_desktop_device_token: str | None = Header(default=None, alias="x-desktop-device-token"),
) -> DesktopSetup:
    setup = await relay.device_for_token(db, x_desktop_device_token)
    if setup is None:
        raise HTTPException(status_code=401, detail={"code": "DEVICE_TOKEN_INVALID", "message": "a valid device token is required"})
    from app.services import remote_control

    # story #4535 — the org's «원격 제어» off = the whole device line off (reports too · PO 08:55Z ⓐ); the token stays valid.
    # 409, never 401/403: a daemon reading any 401/403 as «revoked» would drop its token (PO 13:49Z (나) · Qadir) — a 409 it
    # knocks on again and keeps the token, so turning on reconnects it whatever the deploy order
    if not await remote_control.is_enabled(db, setup.org_id):
        raise HTTPException(status_code=409, detail={"code": remote_control.OFF_CODE, "message": "remote control is off for this organization"})
    return setup


@router.get("/relay/stream")
async def device_stream(request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)) -> StreamingResponse:
    setup_id, org_id = setup.id, setup.org_id
    confirmed_by = setup.confirmed_by  # story #4618 (Kadir 420 ③ · PO 05:36Z): read with the org, from the same token row
    # story #4554 ② (PO 11:45Z) — `Last-Event-ID` is a device_seq this device was given: not a number (letters · a sign · empty
    # after trimming) → 400 before the stream opens (the daemon drops its cursor and reconnects); a number past the device's
    # latest (or past int32) → «from after the latest»: nothing is sent again (before: a bad cursor meant «from the start» — every
    # unacked command, an approval among them, went down again — or a DB error ended the stream with an empty 200).
    start_seq = _start_seq(request.headers.get("last-event-id"), latest=int(setup.relay_command_seq or 0))
    await relay.touch_device(db, setup_id)
    await db.commit()

    from app.services import sse_lease

    conn_id = str(uuid.uuid4())
    scope = f"desktop:{setup_id}"
    from app.routers.events import _agent_connections

    # Qadir 07:19Z — with the Redis lease off (its default) acquire answers None, not False: the per-device limit then counts
    # this instance's open streams, as the agent stream does (agent_gateway.py). Read with .get(…, ()) — a refusal never
    # creates the map key (#2602: a refusal must not make the resource).
    lease = await sse_lease.acquire(scope, _STREAMS_PER_DEVICE, conn_id)
    if lease is False or (lease is None and len(_agent_connections.get(relay.wake_key(setup_id), ())) >= _STREAMS_PER_DEVICE):
        raise HTTPException(status_code=429, detail={"code": "DEVICE_STREAM_LIMITED", "message": "this device already has its connections"})

    wakes: asyncio.Queue[dict] = asyncio.Queue(maxsize=50)
    _agent_connections[relay.wake_key(setup_id)].add(wakes)  # the agent stream's wake reaches it (services.desktop_relay)
    deadline = time.monotonic() + _LIFESPAN_SEC + random.uniform(0, _LIFESPAN_JITTER_SEC)

    async def generate():
        from app.services import agent_permissions, capability_set

        last_seq = start_seq
        last_beat = last_check = last_capability = time.monotonic()  # story 5025 (C1): the host pulls the whole set when it connects; the first push of the half life is that far away
        removals_sent: set[str] = set()  # each connection sends a removal once; the next connection again until it is dropped
        offers_sent: set[str] = set()  # story #4531 — each live pairing offer once per connection, again on the next
        session_frames_sent: set[str] = set()  # story 4972 — each commitment · reveal of the new pairing once per connection
        reactivated_marks: set[str] = set()  # story 4739 — agents a wake named as turned on again (read below; each is looked at again before its frame)
        try:
            # story #4607 (run13b ⑪ · PO 21:02Z): a first byte now — the front end holds the response head until the body's first byte,
            # and the first heartbeat is 30 s away: the daemon counted every reconnect (each ~5 min 20 s) as 30 s closed and held its
            # approvals for them. An SSE comment: the daemon's parser drops it (inbox/sse.ts · a line starting with ':').
            yield ": open\n\n"
            while True:
                if await request.is_disconnected():
                    return
                now = time.monotonic()
                if now >= deadline:
                    yield "event: lifespan_reconnect\ndata: {}\n\n"
                    return
                # story 4922 — a terminal frame is sent AFTER this block: yielded from inside it, the session (a connection + an open read transaction) stays checked out while
                # the generator is parked at the yield. StreamingResponse never closes a generator whose send was interrupted by the client leaving — and these two frames are
                # the moments a daemon goes away (a revoked device drops its line) — so the place would be held until the garbage collector finds it (pool 3 + 1; see events.py)
                terminal: str | None = None
                async with async_session_factory() as s:
                    if now - last_check >= _RECHECK_SEC:
                        last_check = now
                        if not await relay.device_still_valid(s, setup_id):
                            terminal = f"event: access_revoked\ndata: {json.dumps({'reason': 'device_disconnected'})}\n\n"
                        else:
                            from app.services import remote_control

                            # story #4535 — turned off: its own frame, not access_revoked (a revocation drops the token · PO 13:49Z)
                            if not await remote_control.is_enabled(s, org_id):
                                terminal = f"event: {remote_control.OFF_CODE}\ndata: {{}}\n\n"
                    if terminal is None:
                        if now - last_capability >= capability_set.HALF_LIFE.total_seconds():  # story 5025 (C1 · §3.2): a computer that stays connected hears a fresh signed set at least every half life
                            last_capability = now
                            fresh_setup = await s.get(DesktopSetup, setup_id)
                            if fresh_setup is not None:
                                await capability_set.push_capability_set(s, fresh_setup, force=True)
                        commands = await relay.commands_to_send(s, setup_id, last_seq)
                        removals = [fp for fp in await agent_permissions.removals_to_send(s, setup_id) if fp not in removals_sent]
                        offers = [o for o in await agent_permissions.offers_to_send(s, setup_id) if o["offer_id"] not in offers_sent]
                        session_frames = [(k, f) for k, f in await pairing_sessions.frames_to_send(s, setup_id) if k not in session_frames_sent]
                        reactivated = await relay.reactivated_to_send(s, setup_id, reactivated_marks) if reactivated_marks else []
                        reactivated_marks.clear()
                        if now - last_beat >= _HEARTBEAT_SEC:
                            await relay.touch_device(s, setup_id, heard=False)  # story 4979: the SERVER's own tick — keeps `last_used_at` as it always did, is NOT the computer speaking
                        await s.commit()
                if terminal is not None:  # the session is closed (rolled back, as before: nothing was written); the stream ends with its frame
                    yield terminal
                    return
                for fp in removals:  # story #4533 — a removal only: no frame adds or changes a phone key on the device
                    removals_sent.add(fp)
                    yield f"event: pairing_removed\ndata: {json.dumps({'phone_key_fingerprint': fp})}\n\n"
                for o in offers:  # story #4531 — adds nothing by itself: the daemon pins only an offer it opened, its MAC and a person's [같아요]
                    offers_sent.add(o["offer_id"])
                    yield f"event: pairing_offer\ndata: {json.dumps(o)}\n\n"
                for k, f in session_frames:  # story 4972 — a frame carries a public message of a pairing in progress and adds nothing by itself (the computer checks it against the session it opened; it pins nothing before its person's [같아요])
                    session_frames_sent.add(k)
                    yield f"event: pairing_{k.split(':', 1)[0]}\ndata: {json.dumps(f)}\n\n"
                for aid in reactivated:  # story 4739 — a hint only: this agent's receiving may skip its wait now (the key still proves itself at the connect)
                    yield f"event: {sse_event_name(relay.AGENT_REACTIVATED_CODE)}\ndata: {json.dumps({'agent_member_id': str(aid)})}\n\n"
                for c in commands:
                    frame = {"command_id": str(c.id), "kind": c.kind, "session_key": c.session_key, "payload": c.payload,
                             "created_at": c.created_at.isoformat() if c.created_at else None}
                    yield f"event: command\nid: {c.device_seq}\ndata: {json.dumps(frame)}\n\n"
                    last_seq = c.device_seq
                if now - last_beat >= _HEARTBEAT_SEC:
                    last_beat = now
                    yield "event: heartbeat\ndata: {}\n\n"
                wait = max(0.05, min(_BACKSTOP_SEC, _HEARTBEAT_SEC - (time.monotonic() - last_beat), deadline - time.monotonic()))
                try:
                    woke = [await asyncio.wait_for(wakes.get(), timeout=wait)]
                    while not wakes.empty():  # several wakes → one read
                        woke.append(wakes.get_nowait())
                    # story #4554 ④: the disconnect's own signal — recheck now, not at the next 30-second check
                    if any(isinstance(w, dict) and w.get(relay.DISCONNECTED_CODE) for w in woke):
                        last_check = float("-inf")
                    # story 4739: an agent turned on again — its id is kept for the next read (which looks again before sending). The stream's wake queue holds 50, so one read
                    # never names more than 50 agents; a wake the full queue pushed out costs the daemon nothing worse than its own back-off (the frame is a hint, never the only way back)
                    for w in woke:
                        if isinstance(w, dict) and isinstance(w.get(relay.AGENT_REACTIVATED_CODE), str) and len(reactivated_marks) < 50:
                            reactivated_marks.add(w[relay.AGENT_REACTIVATED_CODE])
                except asyncio.TimeoutError:
                    pass
        finally:
            # story #4554 ⑤ (agent_gateway.py's own shape): the last stream of this device takes its key with it — an empty set
            # per device that ever connected is not left in the map for the instance's lifetime
            _agent_connections[relay.wake_key(setup_id)].discard(wakes)
            if not _agent_connections[relay.wake_key(setup_id)]:
                _agent_connections.pop(relay.wake_key(setup_id), None)
            await sse_lease.release(scope, conn_id)

    # story #4618 (PO 02:24Z): the setup's organization, so the daemon can give a phone paired on one setup to its sibling setups of
    # the same organization only (it pins only after a person matched the number on that Mac; the server still keeps each setup's
    # pairs from that setup's own report). Not a secret: the device token already names it. A header, not a frame: an older daemon
    # never sees an unknown event.
    # Kadir 420 ③ · PO 05:36Z: one Mac's daemon can hold setups of different people of the same organization (two people share the
    # Mac) — the phone goes only to setups the SAME person confirmed. `X-Desktop-Confirmed-By` = the setup's confirmed_by (the user who
    # confirmed it), from the token row like the org; absent when the row has none (the daemon then gives that setup nothing).
    headers = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "X-Desktop-Org-Id": str(org_id)}
    if confirmed_by is not None:
        headers["X-Desktop-Confirmed-By"] = str(confirmed_by)
    return StreamingResponse(generate(), media_type="text/event-stream", headers=headers)


@router.get("/relay/setup")
async def device_setup_facts(setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)) -> dict:
    """story 4695 — the organization this device's setup belongs to, named for the person at that computer. The Mac app's pairing list
    shows it per setup (the phone must be signed in to the same organization); a setup made before the app kept the name asks for it
    here, with its own device token. Not a secret: `X-Desktop-Org-Id` on the stream already names the org to this token's holder."""
    from app.models.organization import Organization

    from app.services import agent_permissions
    from app.services.desktop_computers import computer_index
    from app.services.desktop_setup import person_names

    name = (await db.execute(select(Organization.name).where(Organization.id == setup.org_id))).scalar_one_or_none()
    # story 5025 (AC2): the PERSON this setup belongs to (who confirmed it) — so `sprintable host pair-phone` on a computer several people connected can list «whose phone is this?» by name instead of by an id.
    # The name is the one the people lists show (`person_names`: a person who left — or has no name — is not named); this device's own setup only, and nothing but the name
    who = await person_names(db, setup.org_id, {setup.confirmed_by}) if setup.confirmed_by is not None else {}
    # story 4734: the computer this setup belongs to, and the phones a person removed from a setup of it (the device's one-time merge leaves them out) — and, on the same
    # grouping read, the ones of those that are NOT paired with the computer now (the device keeps these in its own record on every connect)
    removals = await agent_permissions.phone_removals(db, setup=setup)
    return {
        "org_id": str(setup.org_id), "org_name": name,
        "person_name": who.get(setup.confirmed_by),
        "computer_id": str((await computer_index(db, setup.org_id)).get(setup.id) or ""),  # (null removed_phones: the grouping is incomplete — do not merge now)
        "removed_phones": None if removals is None else removals[0],
        "removed_phones_now": None if removals is None else removals[1],
    }


@router.put("/relay/sessions")
async def put_sessions(body: relay.SessionSnapshot, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    from app.services import desktop_commands

    try:
        n = await relay.replace_sessions(db, setup, body)
        watchers = await desktop_commands.session_watchers(db, {s.agent_member_id for s in body.sessions})
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    desktop_commands.push_session_changed(watchers)  # story #4534 — the DM headers read the chip again
    return {"sessions": n}


@router.post("/relay/sessions/{session_key}/state")
async def post_session_state(
    body: relay.SessionStateReport,
    session_key: str = Path(pattern=SESSION_KEY_PATTERN),
    setup: DesktopSetup = Depends(_device),
    db: AsyncSession = Depends(get_db),
):
    from app.services import desktop_commands

    try:
        row = await relay.record_session_state(db, setup, session_key, body)
        watchers = await desktop_commands.session_watchers(db, {body.agent_member_id})
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    out = {"session_key": row.session_key, "state": row.state, "report_seq": row.last_report_seq}
    await db.commit()
    desktop_commands.push_session_changed(watchers)  # story #4534 — the DM headers read the chip again
    if body.restart_stopped is not None:
        # story 4863: after the report is committed — the notice is its echo (a failure there never touches the report)
        await relay.tell_restart_stopped(db, setup, agent_member_id=body.agent_member_id, session_key=session_key, at=body.at, also=body.restart_stopped.also)
    return out


@router.post("/relay/commands/{command_id}/result")
async def post_command_result(
    command_id: uuid.UUID, body: relay.CommandResult, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
):
    try:
        cmd = await relay.record_command_result(db, setup, command_id, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"command_id": str(cmd.id), "state": cmd.state}


@router.get("/startable")
async def get_startable_computers(
    phone_key_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story #4714 (contract v1.18): the phone's first screen in one read — this person's phone's paired computers, each with its agents
    and the projects an agent can be started for. A person's own session (an API key or an agent key is 403); ids and names, never a path."""
    from app.routers.auth import _requires_interactive_session
    from app.services import desktop_commands
    from app.services.member_resolver import resolve_member

    if _requires_interactive_session(auth):
        raise HTTPException(status_code=403, detail={"code": "person_session_required", "message": "a person's session is required"})
    member = await resolve_member(auth, org_id, db)
    if member.type != "human":
        raise HTTPException(status_code=403, detail={"code": "person_session_required", "message": "a person's session is required"})
    user_id = uuid.UUID(str(auth.user_id))
    return await desktop_commands.startable_computers_view(
        db, member_id=uuid.UUID(str(member.id)), member_role=await desktop_commands.org_role(db, org_id, user_id), user_id=user_id,
        org_id=org_id, phone_key_id=phone_key_id,
    )


async def _phone_person(db: AsyncSession, auth: AuthContext, org_id: uuid.UUID):
    """A person's own session (an API key or an agent key is 403) — the phone's presses and reads of a computer's clock."""
    from app.routers.auth import _requires_interactive_session
    from app.services.member_resolver import resolve_member

    if _requires_interactive_session(auth):
        raise HTTPException(status_code=403, detail={"code": "person_session_required", "message": "a person's session is required"})
    member = await resolve_member(auth, org_id, db)
    if member.type != "human":
        raise HTTPException(status_code=403, detail={"code": "person_session_required", "message": "a person's session is required"})
    return member


@router.post("/setups/{setup_id}/clock")
async def post_clock(
    setup_id: uuid.UUID,
    body: desktop_clock.ClockRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story #4733 (S2): a phone's signed clock-out / clock-in of one whole computer (`clock` command: action out_open · out_submit · out_cancel · in).
    A person's own session; who may press and the phone's pairing are checked in services.desktop_clock. The daemon judges whether the action fits."""
    member = await _phone_person(db, auth, org_id)
    try:
        cmd, state = await desktop_clock.create_clock(
            db, member_id=uuid.UUID(str(member.id)), user_id=uuid.UUID(str(auth.user_id)), org_id=org_id, setup_id=setup_id, body=body,
        )
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    content: dict = {"command_id": str(cmd.id), "state": state}
    if (cmd.payload or {}).get("computer"):  # story #4734 (B): a computer-wide press says how many of the computer's agents it covers — «N개 중 K개»; any other press answers as before
        content["agents"] = {"total": cmd.payload["scope_total"], "pressable": len(cmd.payload["scope"])}
    return JSONResponse(status_code=201, content=content)


@router.get("/setups/{setup_id}/clock")
async def get_clock(
    setup_id: uuid.UUID,
    phone_key_id: uuid.UUID,
    computer: bool = False,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story #4733 (S2): the closed clock view the computer reported (null when no flow is open), for the paired phone of a person who may command it.
    story #4734 (B): `computer=true` also says how many of the computer's agents a whole-computer press would name («N개 중 K개», counts only) — for the phone's confirm screen, before it signs."""
    member = await _phone_person(db, auth, org_id)
    try:
        body = await desktop_clock.clock_view_read(
            db, member_id=uuid.UUID(str(member.id)), user_id=uuid.UUID(str(auth.user_id)), org_id=org_id, setup_id=setup_id, phone_key_id=phone_key_id, computer=computer,
        )
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()  # an expired view is deleted by the read
    return body


@router.get("/setups/{setup_id}/clock/commands/{command_id}")
async def get_clock_command(
    setup_id: uuid.UUID,
    command_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story #4733 (S2): the result line of a clock press — for the person who pressed only."""
    member = await _phone_person(db, auth, org_id)
    try:
        return await desktop_clock.get_clock_command(db, member_id=uuid.UUID(str(member.id)), org_id=org_id, setup_id=setup_id, command_id=command_id)
    except relay.DesktopRelayError as exc:
        return _error(exc)


@router.get("/setups/{setup_id}/sessions")
async def get_device_sessions(
    setup_id: uuid.UUID,
    limit: int = Query(default=relay.SESSIONS_PAGE_DEFAULT, ge=1, le=relay.SESSIONS_PAGE_MAX),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """A person's view of a device's sessions (owner/admin, as the «연결된 기기» section) — `unknown` when the device is silent.
    story #4554 ①: live first, newest first, `limit` of them (default 50 · at most 200)."""
    from app.services.project_auth import is_org_owner_or_admin

    if not await is_org_owner_or_admin(db, uuid.UUID(auth.user_id), org_id):
        raise HTTPException(status_code=403, detail={"code": "NOT_ORG_ADMIN", "message": "owners and admins only"})
    exists = (await db.execute(
        select(DesktopSetup.id).where(DesktopSetup.id == setup_id, DesktopSetup.org_id == org_id)
    )).scalar_one_or_none()
    if exists is None:
        raise HTTPException(status_code=404, detail={"code": "SETUP_NOT_FOUND", "message": "no such device in this org"})
    return {"sessions": await relay.device_sessions_view(db, setup_id, limit=limit)}


# ── story #4533 (B-2) — permission requests up · the device's phone pairs (contract §9 ① · §10 ②) ───────────────────────────


@router.post("/relay/presence")
async def post_presence(
    setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
    x_desktop_device_token: str | None = Header(default=None, alias="x-desktop-device-token"),
    x_desktop_app_version: str | None = Header(default=None, alias="x-desktop-app-version"),
) -> dict:
    """story 4979 (PO 11-18): the computer's own «I am here», sent every ~60 s by a host that has this line. No body. The device is the token's own device (`_device`) — a presence can never stamp another device — and the
    UPDATE names the very token the request came with. Counted per VERIFIED device (never per an unverified header — the 4828 trap): over PRESENCE_LIMIT a request is answered 429 before anything is written. What it writes:
    `last_heard_at` · `last_presence_at` of that token — NOT `last_used_at` (the old rule that decides whether a command is accepted stays exactly as it was) — only when the last presence is older than a few seconds (one UPDATE; a flood writes nothing). It wakes nothing and touches no session.
    Answers `{ok: true}` whether or not it wrote."""
    from app.core.rate_limit import hit_person_limits

    retry = hit_person_limits("desktop-presence", str(setup.id), relay.PRESENCE_LIMIT)
    if retry is not None:
        raise HTTPException(status_code=429, detail={"code": "RATE_LIMITED", "message": "Too many requests"}, headers={"Retry-After": str(retry)})
    # story 5141: the app version the computer says it runs (an optional header: an app from before this line sends none — nothing is written, and the read says «모름 (오래된 앱)»). Bounded text, dropped silently when it is not one.
    await relay.record_app_version(db, setup.id, x_desktop_app_version)
    # story 5157 (H): the stamp first (skip-locked, takes no waiting), then the token touch — which takes the setup row's lock first (relay.lock_device_row): one lock order for every route
    await relay.touch_presence(db, setup.id, x_desktop_device_token)
    await db.commit()
    return {"ok": True}


# ── story 5025 (C1 · contract v1.2 §3 · §5 · §6): what a phone may do — signed by the server ──────────────────────────────────────────────────────────────────────────────────────────


@router.get("/relay/capabilities")
async def get_capabilities(setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """The computer's pull, whenever it (re)connects: the WHOLE current set of what each of its pinned phones may do with each agent — signed now (`{envelope: {v, kid, p, sig}, server_time}`). The host replaces what it holds with it.
    Once in ten seconds per computer (counted per VERIFIED device): over it, 429 + `Retry-After` — a host that is refused waits and asks again (never reads it as «no capability»). 404 `capability_not_available` on a server with no signing
    key: a host sees an older server."""
    from app.core.rate_limit import hit_person_limits
    from app.services import capability_set

    retry = hit_person_limits("desktop-capabilities", str(setup.id), capability_set.PULL_LIMIT)
    if retry is not None:
        raise HTTPException(status_code=429, detail={"code": "RATE_LIMITED", "message": "Too many requests"}, headers={"Retry-After": str(retry)})
    try:
        out = await capability_set.pull(db, setup)
    except relay.DesktopRelayError as exc:  # the computer was cut off between the token check and the lock: 409 device_disconnected, like every other relay answer
        return _error(exc)
    if out is None:
        raise HTTPException(status_code=404, detail={"code": "capability_not_available", "message": "this server does not sign capabilities"})
    await db.commit()
    return JSONResponse(content=out, headers={"Cache-Control": "no-store, private"})  # (codex: one computer's set is never kept by a shared cache)


@router.get("/relay/attest-keys")
async def get_attest_keys(setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """The keys a host checks capability sets with — for a computer that was paired BEFORE the server had a key (the first receipt: only when the host has pinned none). `{attest_keys: [{kid, public_key}], rotations: […], server_time}`;
    `rotations` are envelopes signed by a RETIRED key that hand the host on to the current one. 404 on a server with no signing key (an older server)."""
    from app.core.rate_limit import hit_person_limits
    from app.services import capability_set

    retry = hit_person_limits("desktop-attest-keys", str(setup.id), capability_set.ATTEST_LIMIT)  # (each answer signs one envelope per retired key; a host that is refused waits and asks again — never reads it as «no keys»)
    if retry is not None:
        raise HTTPException(status_code=429, detail={"code": "RATE_LIMITED", "message": "Too many requests"}, headers={"Retry-After": str(retry)})
    keys = capability_set.attest_keys()
    if not keys:
        raise HTTPException(status_code=404, detail={"code": "capability_not_available", "message": "this server does not sign capabilities"})
    return JSONResponse(content={"attest_keys": keys, "rotations": capability_set.rotations(), "server_time": capability_set.server_time()}, headers={"Cache-Control": "no-store, private"})


class _RejectionEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: Literal["no_capability", "capability_expired", "not_in_seal_to"]
    phone_key_id: uuid.UUID
    agent_member_id: uuid.UUID
    count: int = Field(ge=1, le=10_000)


class CapabilityRejectionReport(BaseModel):
    """What a computer says of its own refusals (§6): a closed word, the server's own two ids, a count — nothing about what was refused. At most 50 entries."""

    model_config = ConfigDict(extra="forbid")

    rejections: list[_RejectionEntry] = Field(max_length=50)


@router.put("/relay/capability-rejections")
async def put_capability_rejections(
    body: CapabilityRejectionReport, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
) -> dict:
    from app.core.rate_limit import hit_person_limits
    from app.services import capability_set

    retry = hit_person_limits("desktop-capability-rejections", str(setup.id), capability_set.REPORT_LIMIT)
    if retry is not None:
        raise HTTPException(status_code=429, detail={"code": "RATE_LIMITED", "message": "Too many requests"}, headers={"Retry-After": str(retry)})
    taken = await capability_set.record_rejections(db, setup, [e.model_dump() for e in body.rejections])
    await db.commit()
    return {"taken": taken}


@router.put("/relay/usage")
async def put_usage(
    body: desktop_usage.UsageReport, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
    x_desktop_device_token: str | None = Header(default=None, alias="x-desktop-device-token"),
) -> dict:
    """story 4981 (연결 ③): the computer's agent usage — closed numbers its host read (whole percent per limit window · the reset time) or the word `unavailable` with its reason. The device is the token's own (`_device`); the body
    names no computer. Counted per VERIFIED device, before anything is written (429 `RATE_LIMITED`). An older report than the stored one (by the host's `seen_at`) is ignored; a closed computer is refused (409). Nothing of the body is logged."""
    from app.core.rate_limit import hit_person_limits

    retry = hit_person_limits("desktop-usage", str(setup.id), desktop_usage.USAGE_LIMIT)
    if retry is not None:
        raise HTTPException(status_code=429, detail={"code": "RATE_LIMITED", "message": "Too many requests"}, headers={"Retry-After": str(retry)})
    try:
        written = await desktop_usage.apply_usage(db, setup, body, x_desktop_device_token)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"ok": True, "written": written}


@router.post("/relay/permission-requests")
async def post_permission_request(
    body: PermissionRequestReport, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
):
    from app.services import agent_permissions

    try:
        row, created = await agent_permissions.report_request(db, setup, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    content = {"id": str(row.id), "state": row.state, "recipient_reason": row.recipient_reason}
    if created and row.recipient_member_id is not None:
        await _push_permission_notice_live(db, row.id, row.recipient_member_id)
    return JSONResponse(status_code=201 if created else 200, content=content)


async def _push_permission_notice_live(db: AsyncSession, request_row_id: uuid.UUID, recipient: uuid.UUID) -> None:
    """story #4607 (PO 22:42Z · measured: phone card 0.76 s / 9.1 s — the 15 s poll's phase): the recipient's notice was only an Event
    row (dispatch_notification INSERTs a person's Event and never puts it on a live stream), so a phone whose event stream was open
    got it at its next reconnect's backfill at best — the approvals page's «a new request → read now» never ran. After the commit
    (never before — a push for a row a rollback undoes), the Event(s) dispatch_notification made for this request go to the
    recipient's open streams, in the backfill frame's shape (one event_id → the client's dedup holds across both). Best effort: a
    failed push leaves the 201 as it is (the poll and the next backfill still bring it)."""
    from app.models.event import Event
    from app.routers.events import _backfill_frame_data, _push_to_agent

    try:
        events = (await db.execute(
            select(Event).where(
                Event.recipient_id == recipient, Event.event_type == "dispatched",
                Event.source_entity_type == "agent_permission_request", Event.source_entity_id == request_row_id,
            )
        )).scalars().all()
        for evt in events:
            _push_to_agent(str(recipient), _backfill_frame_data(evt))
    except Exception:  # noqa: BLE001 — best effort: the notice row is committed already
        logger.warning("permission notice live push failed request=%s recipient=%s", request_row_id, recipient, exc_info=True)


@router.post("/relay/permission-requests/{request_id}/withdraw")
async def post_permission_withdraw(
    request_id: uuid.UUID, body: Withdrawal, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
):
    from app.services import agent_permissions

    try:
        row = await agent_permissions.withdraw_request(db, setup, request_id, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"id": str(row.id), "state": row.state}


@router.post("/relay/permission-requests/{request_id}/confirm-host")
async def post_permission_confirm_host(
    request_id: uuid.UUID, body: HostConfirm, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
):
    """story #4580 AC2 B — a network question answered «allow…»: the host read from Claude's own hook text, for a second answer."""
    from app.services import agent_permissions

    try:
        row = await agent_permissions.confirm_host(db, setup, request_id, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"id": str(row.id), "state": row.state, "stage": row.stage}


@router.post("/relay/permission-requests/{request_id}/host-added")
async def post_permission_host_added(
    request_id: uuid.UUID, body: HostAdded, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db),
):
    """story #4580 AC2 B (Kadir ⓐ) — the daemon checked the second signature and wrote the line: the row's host joins the list."""
    from app.services import agent_permissions

    try:
        added = await agent_permissions.host_added(db, setup, request_id, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"added": added}


# ── story 4972 — pairing on the new procedure (design ② §5-2): the computer's half (services/pairing_sessions.py) ──────────────────────────────


async def _session_call(db: AsyncSession, run):
    try:
        result = await run()
    except relay.DesktopRelayError as exc:
        if exc.code == pairing_sessions.BURNED:
            await db.commit()  # the burn is the point of the refusal: it stays
        else:
            await db.rollback()
        return _error(exc)
    await db.commit()
    return result


@router.post("/relay/pairing-sessions")
async def post_pairing_session(body: pairing_sessions.SessionRegister, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4972 — the computer opened a QR on the new procedure: its offer is registered (a commitment can come only for an offer that exists). A new one ends the one before it."""
    async def run():
        await pairing_sessions.register(db, setup, body)
        return JSONResponse(status_code=201, content={"state": "registered"})
    return await _session_call(db, run)


@router.post("/relay/pairing-sessions/{offer_id}/nonce")
async def post_pairing_session_nonce(offer_id: uuid.UUID, body: pairing_sessions.SessionNonce, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4972 — the computer's n_m and its signature over «offer ‖ C_p ‖ n_m», after the commitment came (once)."""
    async def run():
        await pairing_sessions.post_nonce(db, setup, offer_id, body)
        return {"state": "nonce"}
    return await _session_call(db, run)


@router.post("/relay/pairing-sessions/{offer_id}/confirmed")
async def post_pairing_session_confirmed(offer_id: uuid.UUID, body: pairing_sessions.SessionConfirmed, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4972 (wiring 4a) — the computer's signed receipt «I confirmed THIS offer», written once after the computer kept the phone. Only this setup's device token; the server carries it, the phone checks it."""
    async def run():
        await pairing_sessions.post_confirmed(db, setup, offer_id, body)
        return {"state": "confirmed"}
    return await _session_call(db, run)


@router.post("/relay/pairing-sessions/{offer_id}/close")
async def post_pairing_session_close(offer_id: uuid.UUID, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4972 — the computer's person pressed [달라요] (or the QR was closed): the offer ends."""
    async def run():
        await pairing_sessions.close_by_host(db, setup, offer_id)
        return {"state": "burned"}
    return await _session_call(db, run)


@router.post("/relay/pairing-offers/{offer_id}/reveal")
async def post_pairing_reveal(offer_id: uuid.UUID, body: PairingReveal, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story #4531 (contract v1.11 §10 ⑤ 3) — the daemon's random value for this pairing's number (drawn after the MAC bound the key)."""
    from app.services import agent_permissions

    try:
        await agent_permissions.reveal_pairing(db, setup, offer_id, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"state": "revealed"}


@router.put("/relay/startable")
async def put_startable(body: relay.StartableSnapshot, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story #4714: the computer's own list of the (agent, project) pairs it has a usable folder for — ids only; replaces the whole list. The list is
    narrowed first to the pairs its agents can really have (`accessible_startable`: the agent's project profile · a live project of this organization)."""
    try:
        narrowed, dropped = await relay.accessible_startable(db, setup, body)
        n, applied, held = await relay.replace_startable(db, setup, narrowed)
        if applied:  # story #4734 (B): a report a newer one has already covered says nothing about what the computer takes NOW
            await relay.note_capabilities(db, setup, {relay.COMPUTER_PRESS: body.computer_press is True, relay.SEALED_PROMPT: body.sealed_prompt is True, relay.FILE_WINDOW: body.file_window is True})  # story 4976 (A3): …and whether this Mac opens a sealed instruction · story 4987: …and accepts a window key
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    # `dropped_agents`: agents in the list this device was not set up with (left out, not refused) · `applied` False = a newer report had already been applied
    # `startable_seq`: the report number the server holds after this report (null = none yet) — when `applied` is false the computer goes on from it
    return {"startable": n, "dropped_agents": [str(a) for a in dropped], "applied": applied, "startable_seq": held}


@router.put("/relay/clock-view")
async def put_clock_view(body: desktop_clock.ClockViewReport, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story #4733 (S2): the computer's closed clock view while a clock-out / clock-in flow is open; `none` ends it. Numbered like the startable list: a report
    at or below the highest applied is ignored (`applied` false) and the computer goes on from `clock_view_seq`. Nothing of the body is logged."""
    try:
        applied, held, dropped = await desktop_clock.apply_clock_view(db, setup, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"applied": applied, "clock_view_seq": held, "dropped_rows": dropped}


@router.put("/relay/changes/{command_id}")
async def put_changes(command_id: uuid.UUID, request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story #4951 (①a): the computer's changed-file LIST for one read it was told to do — names · a status word · line counts, written once into a row of this computer. The body is read
    and judged here so that no refusal (and no log, no error report) ever carries what it held; the server cuts the list to its own limits whatever the computer sent."""
    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > desktop_changes.BODY_MAX:
            raise relay.DesktopRelayError(413, "changes_too_large", "the list is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > desktop_changes.BODY_MAX:
                raise relay.DesktopRelayError(413, "changes_too_large", "the list is larger than the server takes")
        count = await desktop_changes.write_result(db, setup, command_id, raw)
    except relay.DesktopRelayError as exc:
        await db.commit()  # a refusal changes nothing but what it deleted (a row past its end · a row whose asker no longer pairs this computer): that stays deleted
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return {"files": count}


@router.put("/relay/files/{command_id}")
async def put_files(command_id: uuid.UUID, request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4983 (P5): the computer's SEALED answer to one files request it was told to do — written once into a row of this computer. The body is read and judged here so that no refusal (and no log, no error report)
    ever carries what it held; it is an envelope the server cannot open: a size class, nothing else."""
    from app.services import desktop_files

    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > desktop_files.ANSWER_BODY_MAX:
            raise relay.DesktopRelayError(413, "files_too_large", "the answer is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > desktop_files.ANSWER_BODY_MAX:
                raise relay.DesktopRelayError(413, "files_too_large", "the answer is larger than the server takes")
        size = await desktop_files.write_answer(db, setup, command_id, raw)
    except relay.DesktopRelayError as exc:
        await db.commit()  # a refusal changes nothing but what it deleted (a row past its end · a row whose asker no longer pairs this computer)
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return {"bytes": size}


@router.put("/relay/direct-count")
async def put_direct_count(request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4993 (P3b): the computer's running totals of its same-network direct road — `{epoch, commands, doors}`, numbers only (no command, no phone, no address). Idempotent: the greater total is kept. A body past a few
    hundred bytes is refused before it is parsed; nothing of it is logged."""
    from app.services import desktop_direct

    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > desktop_direct.COUNT_BODY_MAX:
            raise relay.DesktopRelayError(413, "direct_count_too_large", "the report is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > desktop_direct.COUNT_BODY_MAX:
                raise relay.DesktopRelayError(413, "direct_count_too_large", "the report is larger than the server takes")
        body = desktop_direct.parse_count(raw)
        await desktop_direct.apply_count(db, setup, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await db.commit()
    return {"ok": True}


@router.put("/relay/direct/{command_id}")
async def put_direct(command_id: uuid.UUID, request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4993 (P2): the computer's SEALED answer to one ask for a direct door it was told to do — written once into a row of this computer. The body is read and judged here so that no refusal (and no log, no error report) ever carries
    what it held; it is an envelope the server cannot open: a size class, nothing else."""
    from app.services import desktop_direct

    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > desktop_direct.ANSWER_BODY_MAX:
            raise relay.DesktopRelayError(413, "direct_too_large", "the answer is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > desktop_direct.ANSWER_BODY_MAX:
                raise relay.DesktopRelayError(413, "direct_too_large", "the answer is larger than the server takes")
        size = await desktop_direct.write_answer(db, setup, command_id, raw)
    except relay.DesktopRelayError as exc:
        await db.commit()  # a refusal changes nothing but what it deleted (a row past its end · a row whose asker no longer pairs this computer)
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return {"bytes": size}


@router.put("/relay/pair-attach/{command_id}")
async def put_pair_attach(command_id: uuid.UUID, request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 5227 (④ · contract §15): the computer's SEALED answer to one ask to attach a second computer — written once into a row of this computer, by the same rules as a direct door's answer (`put_direct`). The body is read and judged here so that no
    refusal (and no log, no error report) ever carries what it held: an envelope the server cannot open — a size class, nothing else."""
    from app.services import desktop_direct

    road = desktop_direct.PAIR_ATTACH
    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > desktop_direct.ANSWER_BODY_MAX:
            raise relay.DesktopRelayError(413, road.word("direct_too_large"), "the answer is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > desktop_direct.ANSWER_BODY_MAX:
                raise relay.DesktopRelayError(413, road.word("direct_too_large"), "the answer is larger than the server takes")
        size = await desktop_direct.write_answer(db, setup, command_id, raw, road)
    except relay.DesktopRelayError as exc:
        await db.commit()  # a refusal changes nothing but what it deleted (a row past its end · a row whose asker no longer pairs this computer)
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return {"bytes": size}


@router.put("/relay/chat-add/{command_id}")
async def put_chat_add(command_id: uuid.UUID, request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 5227 (⑥): the computer's SEALED answer to one ask to add the chat key — written once into a row of this computer, by the same rules as a direct door's answer (`put_direct`). The body is read and judged here so that no
    refusal (and no log, no error report) ever carries what it held: an envelope the server cannot open — a size class, nothing else."""
    from app.services import desktop_direct

    road = desktop_direct.CHAT_ADD
    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > desktop_direct.ANSWER_BODY_MAX:
            raise relay.DesktopRelayError(413, road.word("direct_too_large"), "the answer is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > desktop_direct.ANSWER_BODY_MAX:
                raise relay.DesktopRelayError(413, road.word("direct_too_large"), "the answer is larger than the server takes")
        size = await desktop_direct.write_answer(db, setup, command_id, raw, road)
    except relay.DesktopRelayError as exc:
        await db.commit()  # a refusal changes nothing but what it deleted (a row past its end · a row whose asker no longer pairs this computer)
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return {"bytes": size}


@router.put("/relay/records")
async def put_record(request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4977 B2 (alembic 0493): the computer keeps one SEALED record of the person's history (a `chat_line` · an `approval_record` under the record key R_g, which the server never holds) — by (conversation,
    record id), replaced only by the same writer with a later counter. The body is read and judged here so that no refusal (and no log, no error report) ever carries what it held: a size class, nothing else."""
    from app.services import session_records

    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > session_records.BODY_MAX:
            raise relay.DesktopRelayError(413, "record_too_large", "the record is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > session_records.BODY_MAX:
                raise relay.DesktopRelayError(413, "record_too_large", "the record is larger than the server takes")
        body = session_records.parse_host_write(raw)
        out = await session_records.write(db, setup, body.envelope, person_must_be_in_room=True)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return JSONResponse(status_code=200 if out["replaced"] else 201, content=out)


@router.put("/relay/files/{command_id}/chunks/{i}")
async def put_files_chunk(command_id: uuid.UUID, request: Request, i: int = Path(ge=0, lt=57), setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4988 (P8): chunk i of the computer's SEALED answer to a DOWNLOAD it was told to do — put once, in order, at most a few ahead of what the phone has read (409 `files_chunks_ahead`: put it again a moment later). The body is read and judged here
    so that no refusal (and no log, no error report) ever carries what it held; it is an envelope the server cannot open: a size class, nothing else."""
    from app.services import desktop_files

    try:
        declared = request.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > desktop_files.ANSWER_BODY_MAX:
            raise relay.DesktopRelayError(413, "files_too_large", "the answer is larger than the server takes")
        raw = b""
        async for chunk in request.stream():  # never more than the limit is held, whatever the header said
            raw += chunk
            if len(raw) > desktop_files.ANSWER_BODY_MAX:
                raise relay.DesktopRelayError(413, "files_too_large", "the answer is larger than the server takes")
        size = await desktop_files.write_chunk(db, setup, command_id, i, raw)
    except relay.DesktopRelayError as exc:
        await db.commit()  # a refusal changes nothing but what it deleted (a row past its end · a row whose asker no longer pairs this computer)
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return {"bytes": size}


async def _read_capped(request: Request, limit: int, *, code: str) -> bytes:
    """The request body, never more than `limit` bytes held whatever the header said (413 `code`)."""
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > limit:
        raise relay.DesktopRelayError(413, code, "the envelope is larger than the server takes")
    raw = b""
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > limit:
            raise relay.DesktopRelayError(413, code, "the envelope is larger than the server takes")
    return raw


@router.put("/relay/record-handoffs/{phone_key_id}")
async def put_record_handoff_to_phone(phone_key_id: uuid.UUID, request: Request, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4978 (C2): the computer's SEALED record-key handoff for one phone of its organization (R is inside the envelope; the server cannot open it). 201 when new · 200 for the same envelope again · 409 `phone_not_paired` /
    `handoff_queue_full` · 422 `invalid_record_handoff` (the shape and the one fixed size are all the server judges)."""
    from app.services import desktop_record_handoff as handoff

    try:
        raw = await _read_capped(request, handoff.BODY_MAX, code="record_handoff_too_large")
        row_id, new, ends = await handoff.host_put(db, setup, phone_key_id, raw)
    except relay.DesktopRelayError as exc:
        await db.commit()
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return JSONResponse(status_code=201 if new else 200, content={"id": str(row_id), "expires_at": ends.isoformat()})


@router.get("/relay/record-handoffs")
async def get_record_handoffs_for_host(setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4978 (C2): the handoffs phones have put for THIS computer (oldest first; reading deletes nothing — `received` does)."""
    from app.services import desktop_record_handoff as handoff

    try:
        items = await handoff.host_list(db, setup)
    except relay.DesktopRelayError as exc:  # the switch went off between the device gate and the read: its own 409, not a 500
        await db.commit()
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return {"items": items}


@router.get("/relay/record-handoffs/waiting")
async def get_record_handoffs_waiting_for_host(setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4978 (C2): what THIS computer put that no phone has received yet — ids and ends with the server's own clock, never an envelope (a row gone before its end = received; one that ran out = not)."""
    from app.services import desktop_record_handoff as handoff

    out = await handoff.host_waiting(db, setup)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return out


@router.post("/relay/record-handoffs/{handoff_id}/received")
async def post_record_handoff_received_by_host(handoff_id: uuid.UUID, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 4978 (C2): the computer has the envelope — the row is deleted (only one addressed to this computer; any other id deletes nothing)."""
    from app.services import desktop_record_handoff as handoff

    deleted = await handoff.host_received(db, setup, handoff_id)
    await db.commit()
    return {"deleted": deleted}


@router.put("/setups/{setup_id}/record-handoffs/{phone_key_id}")
async def put_record_handoff_to_host(
    setup_id: uuid.UUID,
    phone_key_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story 4978 (C2): a person's phone puts its SEALED record-key handoff for a computer of the same organization. The phone is named by its own key id and must be the caller's (any other is 404 `phone_not_found`)."""
    from app.services import desktop_record_handoff as handoff

    member = await _phone_person(db, auth, org_id)
    try:
        raw = await _read_capped(request, handoff.BODY_MAX, code="record_handoff_too_large")
        row_id, new, ends = await handoff.phone_put(db, member_id=uuid.UUID(str(member.id)), org_id=org_id, setup_id=setup_id, phone_id=phone_key_id, raw=raw)
    except relay.DesktopRelayError as exc:
        await db.commit()
        return _error(exc)
    await db.commit()
    return JSONResponse(status_code=201 if new else 200, content={"id": str(row_id), "expires_at": ends.isoformat()})


@router.get("/record-handoffs")
async def get_record_handoffs_for_phone(
    phone_key_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story 4978 (C2): the handoffs computers have put for THIS phone (the caller's own key id; oldest first; reading deletes nothing — `received` does)."""
    from app.services import desktop_record_handoff as handoff

    member = await _phone_person(db, auth, org_id)
    try:
        items = await handoff.phone_list(db, member_id=uuid.UUID(str(member.id)), org_id=org_id, phone_id=phone_key_id)
    except relay.DesktopRelayError as exc:
        await db.commit()
        return _error(exc)
    await db.commit()
    return {"items": items}


@router.get("/record-handoffs/waiting")
async def get_record_handoffs_waiting_for_phone(
    phone_key_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story 4978 (C2): what THIS phone (the caller's own key id) put that no computer has received yet — ids and ends with the server's own clock, never an envelope."""
    from app.services import desktop_record_handoff as handoff

    member = await _phone_person(db, auth, org_id)
    try:
        out = await handoff.phone_waiting(db, member_id=uuid.UUID(str(member.id)), org_id=org_id, phone_id=phone_key_id)
    except relay.DesktopRelayError as exc:
        await db.commit()
        return _error(exc)
    await db.commit()
    return out


@router.post("/record-handoffs/{handoff_id}/received")
async def post_record_handoff_received_by_phone(
    handoff_id: uuid.UUID,
    phone_key_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story 4978 (C2): the phone has the envelope — the row is deleted (only one addressed to this phone of this person; any other id deletes nothing)."""
    from app.services import desktop_record_handoff as handoff

    member = await _phone_person(db, auth, org_id)
    try:
        deleted = await handoff.phone_received(db, member_id=uuid.UUID(str(member.id)), org_id=org_id, phone_id=phone_key_id, handoff_id=handoff_id)
    except relay.DesktopRelayError as exc:
        await db.commit()
        return _error(exc)
    await db.commit()
    return {"deleted": deleted}


@router.post("/relay/seal-targets")
async def post_seal_targets(body: SealTargetsRequest, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    """story 5025 (B1 · contract v1.2 §2.1): which of the phones the host pinned may read this agent's cards — asked BEFORE a card is sealed. Reads only; a refusal ends the transaction (`_error`)."""
    from app.services import agent_permissions

    try:
        return await agent_permissions.seal_targets(db, setup, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)


@router.put("/relay/pairings")
async def put_pairings(body: PairingSnapshot, setup: DesktopSetup = Depends(_device), db: AsyncSession = Depends(get_db)):
    from app.services import agent_permissions

    try:
        counts = await agent_permissions.replace_pairings(db, setup, body)
    except relay.DesktopRelayError as exc:
        await db.rollback()
        return _error(exc)
    await relay.touch_device(db, setup.id)
    await db.commit()
    return counts

