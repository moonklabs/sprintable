"""[SID:5216 · S1] the binding line of a second computer's person — the only writer of `gateway_bindings` (gateway design v3 §4.2 / §4.4).

Three things live here and nowhere else:
  · `create_binding` — the row a pin gets when an invitation is taken (the next piece, S2, calls it); it starts `pending`. It refuses what the table refuses (a pin type this server does not know, a key
    that is not 64 lower-case hex, an invited binding above `member`, a pin or key that was ever bound) with a NAMED reason instead of a database error.
  · `bump` — raise the generation of the OPEN bindings of one person in one organization (or the given ones) by one: what a role change is. Every reader of a binding compares the generation, so a bump
    is how «something that matters moved» reaches a session that is already alive.
  · `revoke_binding` and the three closers (`revoke_bindings_of_member` · `_of_account` · `_of_organization`) — the one way a binding ends: `state = 'revoked'`, the time, the reason and the generation
    raised by one, in ONE statement. Every path that takes a person's place away calls one of them in the same transaction (a removal, an account deletion, an organization deletion).
Both go through `_raise`, the one statement that writes `generation`; the table's trigger (alembic 0520) refuses any other write, and a test pins that no other module names the table.

Lock order (so a removal and a later confirm cannot make a deadlock pair): the person's SEAT row in `org_members` first — every caller below already holds it — then the binding rows, in id order.
"""
from __future__ import annotations

import re
import uuid
from typing import Iterable

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.gateway_binding import GatewayBinding

PIN_TYPES = ("workspace",)
KINDS = ("self", "invited")
ROLES = ("owner", "admin", "member")
OPEN_STATES = ("pending", "confirmed")

REASON_MEMBER_REMOVED = "member_removed"
REASON_ACCOUNT_DELETED = "account_deleted"
REASON_ORG_DELETED = "organization_deleted"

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
        id=uuid.uuid4(), host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash, pin_type=pin_type, kind=kind, org_id=org_id,
        account_user_id=account_user_id, max_role=max_role, requires_approver=bool(requires_approver), state="pending", generation=0,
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


async def _raise(session: AsyncSession, *where, revoke_reason: str | None = None) -> list[uuid.UUID]:
    """THE statement that writes `generation`: the OPEN bindings that match `where`, locked in id order, each raised by one — and, when `revoke_reason` is given, ended (`revoked`, the time, the reason) in the
    same statement. Returns the ids it wrote."""
    open_ids = (
        select(GatewayBinding.id).where(GatewayBinding.state.in_(OPEN_STATES), *where).order_by(GatewayBinding.id).with_for_update()
    )
    values: dict = {"generation": GatewayBinding.generation + 1}
    if revoke_reason is not None:
        from sqlalchemy import func

        values.update(state="revoked", revoked_at=func.now(), revoked_reason=revoke_reason)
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


async def revoke_bindings_of_member(session: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID) -> list[uuid.UUID]:
    """A person removed from one organization: their bindings IN THAT ORGANIZATION end (in the removal's transaction). Their bindings in other organizations are not touched."""
    return await _raise(session, GatewayBinding.org_id == org_id, GatewayBinding.account_user_id == user_id, revoke_reason=REASON_MEMBER_REMOVED)


async def revoke_bindings_of_account(session: AsyncSession, *, user_id: uuid.UUID) -> list[uuid.UUID]:
    """An account deleted: every binding of the account ends, in whatever organization."""
    return await _raise(session, GatewayBinding.account_user_id == user_id, revoke_reason=REASON_ACCOUNT_DELETED)


async def revoke_bindings_of_organization(session: AsyncSession, *, org_id: uuid.UUID) -> list[uuid.UUID]:
    """An organization deleted: every binding in it ends (the rows go with the organization right after; this ends them first so nothing that held one reads a live one)."""
    return await _raise(session, GatewayBinding.org_id == org_id, revoke_reason=REASON_ORG_DELETED)
