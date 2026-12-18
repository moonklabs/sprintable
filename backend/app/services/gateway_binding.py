"""[SID:5216 · S1] the binding line of a second computer's person — the only writer of `gateway_bindings` (gateway design v3 §4.2 / §4.4).

Three things live here and nowhere else:
  · `create_binding` — the row a pin gets when an invitation is taken (the next piece, S2, calls it); it starts `pending`. It refuses what the table refuses (a pin type this server does not know, a key
    that is not 64 lower-case hex, an invited binding above `member`, a pin or key that was ever bound) with a NAMED reason instead of a database error.
  · `bump` — raise the generation of the OPEN bindings of one person in one organization (or the given ones) by one, the binding staying open. A role change is NOT a bump (S4, PO 12-18): a role is read afresh by every request, the generation is the binding's own life. No path calls it today —
    it stays as the one way to raise the generation without ending a binding (a later piece that changes a binding in place), pinned by its tests.
  · `revoke_binding` and the three closers (`revoke_bindings_of_member` · `_of_account` · `_of_organization`) — the one way a binding ends: `state = 'revoked'`, the time, the reason and the generation
    raised by one, in ONE statement. Every path that takes a person's place away calls one of them in the same transaction (a removal, an account deletion, an organization deletion).
  · `confirm_binding` / `abort_binding` / `abort_lapsed_binding` — the three steps of a pending binding (S2): confirmed (every fixed value matches, the lease is alive, the generation is the one seen), given up, or lapsed.
All of them go through `_raise`, the one statement that writes `generation`; the table's triggers (alembic 0520 · 0521) refuse any other write, and a test pins that no other module names the table.

Lock order (so a removal and a later confirm cannot make a deadlock pair): the person's SEAT row in `org_members` first — every caller below already holds it — then the binding rows, in id order.
"""
from __future__ import annotations

import re
import uuid
from datetime import timedelta
from typing import Iterable

from sqlalchemy import and_, exists, false, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.gateway_approval import GatewayApproverPin, GatewayBindingApproval
from app.models.gateway_invitation import GatewayInvitation
from app.models.gateway_binding import GatewayBinding

PIN_TYPES = ("workspace",)
KINDS = ("self", "invited")
ROLES = ("owner", "admin", "member")
OPEN_STATES = ("pending", "confirmed")

REASON_MEMBER_REMOVED = "member_removed"
REASON_ACCOUNT_DELETED = "account_deleted"
REASON_ORG_DELETED = "organization_deleted"
REASON_PROJECT_DELETED = "project_deleted"

_HEX64 = re.compile(r"\A[0-9a-f]{64}\Z")


class GatewayBindingError(ValueError):
    """A binding the server will not make. `code` is a stable word; the message never carries a key or a hash."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def is_app_key_hash(value: object) -> bool:
    """64 lower-case hex — the spelling of the supervisor's `pin` (`wp-gateway-record.ts`). Nothing else: no upper case, no prefix, no padding, no trailing newline."""
    return isinstance(value, str) and _HEX64.match(value) is not None


def _check_text_id(code: str, value: object) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        raise GatewayBindingError(code)
    return value


async def create_binding(
    session: AsyncSession, *, host_id: str, pin_id: str, app_key_hash: str, pin_type: str | None, kind: str,
    org_id: uuid.UUID, account_user_id: uuid.UUID, max_role: str, requires_approver: bool = False,
    project_id: uuid.UUID | None = None, invitation_id: uuid.UUID | None = None, host_instance_nonce: str | None = None,
    attempt_handle_hash: bytes | None = None, lease_seconds: int | None = None, binding_id: uuid.UUID | None = None,
) -> GatewayBinding:
    """A new `pending` binding. Raises `GatewayBindingError` with one of: bad_host_id · bad_pin_id · bad_app_key_hash · bad_pin_type · bad_kind · bad_max_role · invited_role_too_high ·
    pin_already_bound · key_already_bound."""
    _check_text_id("bad_host_id", host_id)
    _check_text_id("bad_pin_id", pin_id)
    if not is_app_key_hash(app_key_hash):
        raise GatewayBindingError("bad_app_key_hash")
    if pin_type not in PIN_TYPES:   # a missing or unknown type is refused — an old pin is never read as `workspace`
        raise GatewayBindingError("bad_pin_type")
    if kind not in KINDS:
        raise GatewayBindingError("bad_kind")
    if max_role not in ROLES:
        raise GatewayBindingError("bad_max_role")
    if kind == "invited" and max_role != "member":
        raise GatewayBindingError("invited_role_too_high")
    row = GatewayBinding(
        id=binding_id or uuid.uuid4(), host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash, pin_type=pin_type, kind=kind, org_id=org_id,
        account_user_id=account_user_id, max_role=max_role, requires_approver=bool(requires_approver), state="pending", generation=0,
        project_id=project_id, invitation_id=invitation_id, host_instance_nonce=host_instance_nonce, attempt_handle_hash=attempt_handle_hash,
        lease_expires_at=(func.clock_timestamp() + timedelta(seconds=lease_seconds)) if lease_seconds is not None else None,
    )
    try:
        async with session.begin_nested():
            session.add(row)
            await session.flush()
    except IntegrityError as exc:
        name = str(getattr(getattr(exc.orig, "__cause__", None), "constraint_name", "") or exc.orig)
        if "uq_gateway_bindings_host_pin" in name:
            raise GatewayBindingError("pin_already_bound") from None
        if "uq_gateway_bindings_host_key" in name:
            raise GatewayBindingError("key_already_bound") from None
        raise
    return row


async def _raise(
    session: AsyncSession, *where, revoke_reason: str | None = None, states: tuple[str, ...] = OPEN_STATES, move_to: str | None = None, reason: str | None = None,
) -> list[uuid.UUID]:
    """THE statement that writes `generation`: the bindings in `states` (default: the OPEN ones) that match `where`, locked in id order, each raised by one — and, when asked, moved:
    `revoke_reason` ends them (`revoked`, the time, the reason); `move_to='confirmed'` confirms them (the time); `move_to='aborted'` gives them up (the time, `reason`). All in the same statement.
    Returns the ids it wrote."""
    open_ids = (
        select(GatewayBinding.id).where(GatewayBinding.state.in_(states), *where).order_by(GatewayBinding.id).with_for_update()
    )
    values: dict = {"generation": GatewayBinding.generation + 1}
    if revoke_reason is not None:
        values.update(state="revoked", revoked_at=func.now(), revoked_reason=revoke_reason)
    elif move_to == "confirmed":
        values.update(state="confirmed", confirmed_at=func.now())
    elif move_to == "aborted":
        values.update(state="aborted", revoked_at=func.now(), revoked_reason=reason)
    result = await session.execute(
        update(GatewayBinding).where(GatewayBinding.id.in_(open_ids)).values(**values).returning(GatewayBinding.id)
        .execution_options(synchronize_session=False)
    )
    return list(result.scalars().all())


async def bump(
    session: AsyncSession, *, binding_ids: Iterable[uuid.UUID] | None = None, org_id: uuid.UUID | None = None, account_user_id: uuid.UUID | None = None,
) -> list[uuid.UUID]:
    """Raise the generation by one of the open bindings named by `binding_ids`, or those of one person in one organization (`org_id` AND `account_user_id` together). Returns the ids written.
    A call that names neither is refused — a bump never reaches every binding by accident."""
    where = []
    if binding_ids is not None:
        where.append(GatewayBinding.id.in_(list(binding_ids)))
    if org_id is not None or account_user_id is not None:
        if org_id is None or account_user_id is None:
            raise ValueError("bump: a person is named by organization AND account")
        where.extend([GatewayBinding.org_id == org_id, GatewayBinding.account_user_id == account_user_id])
    if not where:
        raise ValueError("bump: name the bindings")
    return await _raise(session, *where)


async def revoke_binding(session: AsyncSession, binding_id: uuid.UUID, reason: str) -> bool:
    """End one binding (pending or confirmed). False when it is not open (already ended, or not there) — a second call changes nothing."""
    return bool(await _raise(session, GatewayBinding.id == binding_id, revoke_reason=reason))


async def _end_invitations(session: AsyncSession, *where) -> list[uuid.UUID]:
    """The invitations (open or locked by an attempt) that match `where` are `revoked` — locked in id order BEFORE any binding row is (the one order of every gateway path: the seat, then the
    invitation, then the bindings), so a path that holds an invitation and waits for its binding never meets one that holds the binding and waits for the invitation."""
    ids = (await session.execute(
        select(GatewayInvitation.id).where(GatewayInvitation.state.in_(("open", "locked")), *where).order_by(GatewayInvitation.id).with_for_update()
    )).scalars().all()
    if ids:
        await session.execute(update(GatewayInvitation).where(GatewayInvitation.id.in_(ids)).values(state="revoked").execution_options(synchronize_session=False))
    return list(ids)


async def revoke_bindings_of_member(session: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID) -> list[uuid.UUID]:
    """A person removed from one organization: their bindings IN THAT ORGANIZATION end (in the removal's transaction). Their bindings in other organizations are not touched."""
    # (the invitations made FOR the person and the ones they MADE — an invitation carries the authority of the one who made it — and the attempts that came from them)
    ended = await _end_invitations(session, GatewayInvitation.org_id == org_id, or_(GatewayInvitation.account_user_id == user_id, GatewayInvitation.created_by == user_id))
    return await _raise(session, GatewayBinding.org_id == org_id, or_(GatewayBinding.account_user_id == user_id, GatewayBinding.invitation_id.in_(ended)), revoke_reason=REASON_MEMBER_REMOVED)


async def revoke_bindings_of_account(session: AsyncSession, *, user_id: uuid.UUID) -> list[uuid.UUID]:
    """An account deleted: every binding of the account ends, in whatever organization."""
    ended = await _end_invitations(session, or_(GatewayInvitation.account_user_id == user_id, GatewayInvitation.created_by == user_id))
    # (the bindings of the account, and the bindings that came from an invitation this account MADE — an invitation that is revoked takes its binding with it)
    return await _raise(session, or_(GatewayBinding.account_user_id == user_id, GatewayBinding.invitation_id.in_(ended)), revoke_reason=REASON_ACCOUNT_DELETED)


async def revoke_bindings_of_organization(session: AsyncSession, *, org_id: uuid.UUID) -> list[uuid.UUID]:
    """An organization deleted: every binding in it ends (the rows go with the organization right after; this ends them first so nothing that held one reads a live one)."""
    await _end_invitations(session, GatewayInvitation.org_id == org_id)
    return await _raise(session, GatewayBinding.org_id == org_id, revoke_reason=REASON_ORG_DELETED)


async def revoke_bindings_of_project(session: AsyncSession, *, org_id: uuid.UUID, project_id: uuid.UUID) -> list[uuid.UUID]:
    """A project deleted: every binding scoped to it ends (the binding rows keep the project's id — there is no foreign key — so the record of who was bound stays)."""
    await _end_invitations(session, GatewayInvitation.org_id == org_id, GatewayInvitation.project_id == project_id)
    return await _raise(session, GatewayBinding.org_id == org_id, GatewayBinding.project_id == project_id, revoke_reason=REASON_PROJECT_DELETED)


async def binding_facts(session: AsyncSession, binding_id: uuid.UUID):
    """The fixed values of a binding and where it stands (a read, no lock): organization · account · invitation · state · generation — what a caller needs to take its locks in the one order before it writes."""
    return (await session.execute(
        select(GatewayBinding.id, GatewayBinding.org_id, GatewayBinding.account_user_id, GatewayBinding.invitation_id, GatewayBinding.state, GatewayBinding.generation,
               GatewayBinding.requires_approver, GatewayBinding.max_role, GatewayBinding.kind, GatewayBinding.project_id, GatewayBinding.pin_type,
               GatewayBinding.host_id, GatewayBinding.pin_id, GatewayBinding.app_key_hash, GatewayBinding.host_instance_nonce)
        .where(GatewayBinding.id == binding_id)
    )).one_or_none()


def _approved_now():
    """An approval of THIS binding at its CURRENT generation, signed by a key that is still in the host's approver list at the moment of the statement (a phone taken off the host's list takes its approvals with it)."""
    return exists().where(
        GatewayBindingApproval.binding_id == GatewayBinding.id, GatewayBindingApproval.generation == GatewayBinding.generation, GatewayBindingApproval.host_id == GatewayBinding.host_id,
        exists().where(GatewayApproverPin.host_id == GatewayBindingApproval.host_id, GatewayApproverPin.key_id == GatewayBindingApproval.key_id).correlate(GatewayBindingApproval),
    ).correlate(GatewayBinding)


async def confirm_binding(
    session: AsyncSession, *, binding_id: uuid.UUID, generation: int, attempt_handle_hash: bytes, host_id: str, pin_id: str, app_key_hash: str, host_instance_nonce: str, needs_approval: bool = False,
) -> bool:
    """pending → confirmed, in ONE statement, only if EVERY condition holds at this moment: the binding is pending · the generation is the one the caller saw · the attempt handle, the host, the pin, the key
    and the host instance are the ones recorded · the lease (the DATABASE's clock — `clock_timestamp()`, the moment of the statement, not of the transaction's start) has not run out · it needs no approver — or an approval of this binding at this generation is there, by a key still on the host's list (S3b) (S3 adds the approval record). A false answer changed nothing."""
    # the approving keys' rows on the host's list are held FOR SHARE BEFORE the statement starts (its snapshot is taken then): a replacement of the list waits for this transaction, and one that has already committed is seen
    await session.execute(
        select(GatewayApproverPin.key_id).join(GatewayBindingApproval, and_(GatewayBindingApproval.host_id == GatewayApproverPin.host_id, GatewayBindingApproval.key_id == GatewayApproverPin.key_id))
        .where(GatewayBindingApproval.binding_id == binding_id, GatewayBindingApproval.generation == generation).with_for_update(read=True, of=GatewayApproverPin)
    )
    return bool(await _raise(
        session, GatewayBinding.id == binding_id, GatewayBinding.generation == generation, GatewayBinding.attempt_handle_hash == attempt_handle_hash,
        GatewayBinding.host_id == host_id, GatewayBinding.pin_id == pin_id, GatewayBinding.app_key_hash == app_key_hash,
        GatewayBinding.host_instance_nonce == host_instance_nonce, GatewayBinding.lease_expires_at > func.clock_timestamp(),
        or_(false() if needs_approval else GatewayBinding.requires_approver.is_(False), _approved_now()),
        states=("pending",), move_to="confirmed",
    ))


async def abort_binding(session: AsyncSession, *, binding_id: uuid.UUID, generation: int, attempt_handle_hash: bytes) -> bool:
    """pending → aborted by the attempt that made it: the id, the generation AND the handle must all match, or nothing changes (an attempt that is not this one cannot end it)."""
    return bool(await _raise(
        session, GatewayBinding.id == binding_id, GatewayBinding.generation == generation, GatewayBinding.attempt_handle_hash == attempt_handle_hash,
        states=("pending",), move_to="aborted", reason="aborted",
    ))


async def abort_lapsed_binding(session: AsyncSession, binding_id: uuid.UUID) -> bool:
    """A pending binding whose lease has run out (the database's clock) is given up (`lease_expired`); a live one, or one that is not pending, is left alone."""
    return bool(await _raise(session, GatewayBinding.id == binding_id, GatewayBinding.lease_expires_at <= func.clock_timestamp(), states=("pending",), move_to="aborted", reason="lease_expired"))
