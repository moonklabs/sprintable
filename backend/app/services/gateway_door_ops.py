"""story 5216 (S7b) — the door operations that are not the invitation/approval services: the session (`issue_session` · `refresh_session`), the reads of a host's bindings (`list_bindings` · `snapshot`),
the owner's release (`revoke`) and the revoke outbox the door pushes from (contracts/session-door-v1.md §3 · §4).

Each function takes a database session and the VALUES the door handler already checked for shape; it answers a plain dict (what goes in the op's `result`) or raises `DoorOpError(err)` with one of the
page's §6 words. The shapes of the answers are the vectors' (`response_shapes.list_bindings_ok` · `snapshot_ok`): ids as the page spells them, `generation` as a decimal string, scope as `project_ids`
([] = the whole organization · or exactly one project).

A session is made ONLY when the line reads clean at this moment — the same read every gateway request does (`gateway_session.read_line`): the binding confirmed and not ended, the generation the one asked
for (refresh), the person's live seat, the active account, the live project. The token it returns says nothing a request does not re-read (`core/security.create_gateway_session_token`).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import GATEWAY_SESSION_MINUTES, create_gateway_session_token
from app.models.gateway_binding import GatewayBinding
from app.models.gateway_door import GatewayRevokeOutbox
from app.models.user import User
from app.services import gateway_binding as bindings
from app.services.gateway_session import ENDED, SCOPE, GatewaySessionRefused, read_line

SESSION_EXPIRES_IN_S = GATEWAY_SESSION_MINUTES * 60
REASON_OWNER_RELEASE = "owner_release"


class DoorOpError(Exception):
    """a §6 word (the door answers `{"ok": false, "err": err}`) and an optional short detail with no secret in it"""

    def __init__(self, err: str, detail: str | None = None) -> None:
        super().__init__(err)
        self.err, self.detail = err, detail


def _ms(moment: datetime) -> int:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return int(moment.timestamp() * 1000)


def _project_ids(project_id: uuid.UUID | None) -> list[str]:
    return [] if project_id is None else [str(project_id)]


async def _binding_of_pin(db: AsyncSession, *, host_id: str, pin_id: str, app_key_hash: str) -> GatewayBinding:
    """the row the pin names — `(host, pin)` and `(host, key)` are each unique, so the two must name the SAME row; a pin whose key is another's is nobody's"""
    row = (await db.execute(select(GatewayBinding).where(GatewayBinding.host_id == host_id, GatewayBinding.pin_id == pin_id))).scalar_one_or_none()
    if row is None or row.app_key_hash != app_key_hash:
        raise DoorOpError("binding_unknown")
    return row


async def _mint(db: AsyncSession, row: GatewayBinding, *, host_id: str, pin_id: str, app_key_hash: str) -> dict:
    claims = {"sub": str(row.account_user_id), "gw": {"binding_id": str(row.id), "generation": row.generation, "host_id": host_id, "pin_id": pin_id, "app_key_hash": app_key_hash}}
    try:
        line = await read_line(db, claims)
    except GatewaySessionRefused as e:
        if e.word == SCOPE:
            raise DoorOpError("scope_forbidden") from None
        assert e.word == ENDED
        # the line is over: tell WHICH end it is, from the row (a binding that is not confirmed is never a session; a confirmed one that fails the read lost its seat or its account)
        if row.state == "revoked":
            raise DoorOpError("binding_revoked") from None
        if row.state != "confirmed":
            raise DoorOpError("binding_unknown", "not confirmed") from None
        raise DoorOpError("membership_gone") from None
    token = create_gateway_session_token(
        account_user_id=str(line.account_user_id), binding_id=str(line.binding_id), generation=line.generation,
        host_id=line.host_id, pin_id=line.pin_id, app_key_hash=app_key_hash,
    )
    return {"session_token": token, "expires_in_s": SESSION_EXPIRES_IN_S, "binding_id": str(line.binding_id), "generation": str(line.generation)}


async def issue_session(db: AsyncSession, *, host_id: str, pin_id: str, app_key_hash: str) -> dict:
    row = await _binding_of_pin(db, host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash)
    return await _mint(db, row, host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash)


async def refresh_session(db: AsyncSession, *, host_id: str, pin_id: str, app_key_hash: str, generation: int) -> dict:
    """a new token for the SAME generation the caller holds — «not ended + generation equal + the seat alive» in one comparison; a changed generation is `generation_mismatch` (the caller asks again with `issue_session`)"""
    row = await _binding_of_pin(db, host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash)
    if row.state == "revoked":
        raise DoorOpError("binding_revoked")
    if row.generation != generation:
        raise DoorOpError("generation_mismatch")
    return await _mint(db, row, host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash)


async def list_bindings(db: AsyncSession, *, host_id: str) -> dict:
    """every binding of the host, whatever its state, with the scope it has NOW — no secret, no key hash (the owner's screen)"""
    rows = (await db.execute(
        select(GatewayBinding, User.display_name, User.device_only)
        .join(User, User.id == GatewayBinding.account_user_id)
        .where(GatewayBinding.host_id == host_id)
        .order_by(GatewayBinding.created_at, GatewayBinding.id)
    )).all()
    return {"bindings": [
        {
            "binding_id": str(b.id), "pin_id": b.pin_id, "kind": b.pin_type,
            "account": {"user_id": str(b.account_user_id), "display_name": display_name or "", "device_only": bool(device_only)},
            "role": b.max_role, "org_id": str(b.org_id), "project_ids": _project_ids(b.project_id), "state": b.state, "generation": str(b.generation),
            "requires_approver": bool(b.requires_approver), "created_at_ms": _ms(b.created_at),
        }
        for b, display_name, device_only in rows
    ]}


async def snapshot(db: AsyncSession, *, host_id: str, now: datetime | None = None) -> dict:
    """every binding of the host, in ONE read (the supervisor rebuilds its table from it); a failure here is an error, never a partial answer"""
    rows = (await db.execute(select(GatewayBinding).where(GatewayBinding.host_id == host_id).order_by(GatewayBinding.created_at, GatewayBinding.id))).scalars().all()
    taken = now or datetime.now(timezone.utc)
    return {"taken_at_ms": _ms(taken), "bindings": [
        {"binding_id": str(b.id), "pin_id": b.pin_id, "app_key_hash": b.app_key_hash, "org_id": str(b.org_id), "project_ids": _project_ids(b.project_id), "state": b.state, "generation": str(b.generation)}
        for b in rows
    ]}


async def revoke(db: AsyncSession, *, host_id: str, binding_id: uuid.UUID, reason: str) -> dict:
    """the owner's release of one binding of THIS host; ending an ended binding changes nothing and answers its generation again"""
    if reason != REASON_OWNER_RELEASE:
        raise DoorOpError("bad_request")
    row = (await db.execute(select(GatewayBinding.host_id).where(GatewayBinding.id == binding_id))).first()
    if row is None or row[0] != host_id:
        raise DoorOpError("binding_unknown")            # another host's binding is not there for this door
    await bindings.revoke_binding(db, binding_id, REASON_OWNER_RELEASE)
    generation = (await db.execute(select(GatewayBinding.generation).where(GatewayBinding.id == binding_id))).scalar_one()
    return {"generation": str(generation)}


async def open_revokes(db: AsyncSession, *, host_id: str, limit: int = 100) -> list[dict]:
    """the revocations this host has not been told about, oldest first — what the door pushes (`push: revoke`)"""
    rows = (await db.execute(
        select(GatewayRevokeOutbox).where(GatewayRevokeOutbox.host_id == host_id, GatewayRevokeOutbox.delivered_at.is_(None)).order_by(GatewayRevokeOutbox.id).limit(limit)
    )).scalars().all()
    return [{"outbox_id": r.id, "binding_id": str(r.binding_id), "pin_id": r.pin_id, "generation": str(r.generation)} for r in rows]


async def mark_revokes_delivered(db: AsyncSession, *, host_id: str, outbox_ids: list[int]) -> int:
    """after the push was written to the door: this host's rows are told (the same reach as `open_revokes`: a door never marks another host's line) (a push that is lost is caught up by `snapshot` — at least once, never silently dropped)"""
    if not outbox_ids:
        return 0
    result = await db.execute(
        update(GatewayRevokeOutbox).where(GatewayRevokeOutbox.id.in_(outbox_ids), GatewayRevokeOutbox.host_id == host_id, GatewayRevokeOutbox.delivered_at.is_(None)).values(delivered_at=datetime.now(timezone.utc))
        .execution_options(synchronize_session=False)
    )
    return result.rowcount or 0


async def confirmed_self_accounts(db: AsyncSession, *, host_id: str, org_id: uuid.UUID) -> list[uuid.UUID]:
    """the accounts of the `confirmed` `self` bindings of THIS host in this organization — who may be named the maker of an invited invitation (contract §3: the bullet on who makes an invitation)"""
    rows = (await db.execute(
        select(GatewayBinding.account_user_id).where(
            GatewayBinding.host_id == host_id, GatewayBinding.org_id == org_id, GatewayBinding.kind == "self", GatewayBinding.state == "confirmed",
        ).distinct()
    )).scalars().all()
    return list(rows)


async def explain_refused_confirm(db: AsyncSession, *, binding_id: uuid.UUID, generation: int) -> tuple[str, bool]:
    """the service's `confirm` answers one word (`refused`) for «one of the conditions of the statement did not hold»; the page has a word for each. Read the line again and say which: (word, aborts) — the
    attempt is over for a binding that is gone, revoked or ended, for another generation, or for a lapsed lease; a wrong handle or host instance (`handle_mismatch`) leaves it pending (§6 · R8)."""
    row = (await db.execute(
        select(GatewayBinding.state, GatewayBinding.generation, GatewayBinding.revoked_reason, (GatewayBinding.lease_expires_at <= func.clock_timestamp()).label("lapsed")).where(GatewayBinding.id == binding_id)
    )).one_or_none()
    if row is None:
        return "binding_unknown", True
    if row.state == "revoked":
        return "binding_revoked", True
    if row.state == "aborted":
        return ("lease_expired" if row.revoked_reason == "lease_expired" else "invitation_expired"), True
    if row.generation != generation:
        return "generation_mismatch", True
    if row.state != "pending":
        return "not_pending", False
    if row.lapsed:
        return "lease_expired", True
    return "handle_mismatch", False

