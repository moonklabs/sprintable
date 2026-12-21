"""[SID:5216 · S2] the invitation of a second computer's person, and the three steps that turn it into a binding: consume → confirm (or abort) (gateway design v3 §6).

Nothing here is reachable from a web route: the three steps are called only by the door the supervisor holds (a later piece) — a test pins that no route module imports this one. What a caller must bring
for the three steps that need it (`create_invitation` · `consume` · `confirm`) is the proof the person was at the computer: a `Presence` that `gateway_presence.decide` made of THAT operation's evidence for THAT host (the
nonce is issued by the server, valid once for 60 s; the signature is checked; `requires_approver` is decided there). Its nonce is spent once, ever, in `gateway_used_nonces` as well.

  · `create_invitation` — an owner or admin makes it for ONE account, fixed now: `self` (the owner's own second computer: the account is the owner's, nothing new), `invited` + an account that is on this
    server (it must be a member of the organization already, or a VERIFIED account — an unverified one proves nothing, a sign-up with anyone's address makes one), or `invited` + a new person: the
    invitation makes a device-only account for them (`users.device_only`, no password, a placeholder address) — whoever registers the same address later is nobody to it. The plan's member limit is asked
    the way an e-mail invitation asks it, when the account has no seat in the organization yet. The id is returned ONCE; only its hash is kept.
  · `consume` — a computer takes an invitation: the invitation (open, in time; or locked by an attempt whose lease ran out) is locked, a `pending` binding is made with a lease, a host instance and an
    attempt handle (returned once, kept hashed), and the invitation is `locked`.
  · `confirm` — ONE conditional statement turns the binding `confirmed` (see `confirm_binding`), in the same savepoint as the seat the person needs in the organization (made here for a new person) and the
    invitation turning `consumed`: if the statement changes nothing, the savepoint is rolled back and NOTHING is kept — not the seat, not the invitation's new state.
  · `abort` — the attempt gives up: the same three values must match (binding · generation · attempt handle); the invitation ends with it (`expired`): a new try is a new invitation.
  · `revoke_invitation` — the owner takes it back: the invitation is `revoked` and its binding, pending or confirmed, ends in the same transaction.

Lock order, outermost first: the ACCOUNTS · the ORGANIZATION · the PROJECT (all FOR SHARE: the deleters of those hold their own row first) · the person's SEAT row · the INVITATION row · the BINDING rows (a removal, an account / organization / project deletion ends the invitations first, then the bindings — `gateway_binding._end_invitations`).
The invitation's own time bounds taking it (consume); once it is taken, the attempt's lease bounds the confirmation (a lease is at most `LEASE_SECONDS` long and a binding that waits for its confirmation can only be confirmed by the attempt that made it).
Every step answers with a result, not an exception, so the nonce it spent stays spent even when the step is refused.
"""
from __future__ import annotations

import hashlib
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.gateway_invitation import GatewayInvitation, GatewayUsedNonce
from app.models.organization import Organization
from app.models.project import OrgMember, Project
from app.models.user import User
from app.services.gateway_approval import approval_exists, make_notice
from app.services.gateway_presence import Presence, genuine, scope_hash, still_spent
from app.services.gateway_binding import (
    GatewayBindingError,
    ROLES,
    abort_binding,
    abort_lapsed_binding,
    binding_facts,
    confirm_binding,
    create_binding,
    revoke_binding,
)

INVITATION_TTL_SECONDS = 300   # «QR / code ≤ 5 min» (decision sheet, point 4)
LEASE_SECONDS = 120            # how long a pending binding waits for its confirmation
# the shapes the door's handler checks BEFORE a nonce is spent are THESE (one place: a handler with its own copy of a number would refuse after the spend whatever the copies disagree on)
PERSON_NAME_MAX = 80           # code points, after the strip the person signs (contract §3)
TTL_MIN_S, TTL_MAX_S = 60, 900  # contract §3 `create_invitation`
KINDS = ("self", "invited")


def clean_person_name(raw: str | None) -> str | None:
    """the name that is signed and stored (stripped), or None when it is not 1..PERSON_NAME_MAX code points"""
    name = (raw or "").strip()
    return name if 1 <= len(name) <= PERSON_NAME_MAX else None


def ttl_in_range(ttl_s: object) -> bool:
    return isinstance(ttl_s, int) and TTL_MIN_S <= ttl_s <= TTL_MAX_S      # (`True` is 1: out of range)
PLACEHOLDER_DOMAIN = "gateway.invalid"   # only fills the e-mail column (NOT NULL · unique); no code reads an address to tell a device-only account — the column does

_ID_RE = re.compile(r"\A[0-9a-f]{32}\Z")


class GatewayInvitationError(ValueError):
    """An invitation the server will not make. `code` is a stable word."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass
class Result:
    ok: bool
    reason: str | None = None
    binding_id: uuid.UUID | None = None
    attempt_handle: str | None = None   # shown ONCE (consume)
    generation: int | None = None
    org_id: uuid.UUID | None = None
    account_user_id: uuid.UUID | None = None
    project_id: uuid.UUID | None = None
    kind: str | None = None
    max_role: str | None = None
    requires_approver: bool | None = None


class _Refused(Exception):
    def __init__(self, reason: str):
        self.reason = reason


def _sha(raw: bytes) -> bytes:
    return hashlib.sha256(raw).digest()


def _id_hash(plain: object) -> bytes | None:
    return _sha(bytes.fromhex(plain)) if isinstance(plain, str) and _ID_RE.match(plain) else None


@dataclass
class _Parents:
    users: dict[uuid.UUID, tuple[bool, bool]]   # id -> (is_active, deleted)
    org: bool
    project: bool


async def _lock_parents(session: AsyncSession, *, org_id: uuid.UUID, user_ids: list[uuid.UUID], project_id: uuid.UUID | None) -> _Parents:
    """The rows every gateway write hangs on, taken FOR SHARE and in the one order the deleters keep: the ACCOUNTS (id order), the ORGANIZATION, the PROJECT — before any seat, invitation or binding. An account,
    organization or project deletion holds its own row first and waits for the seats; a writer that held a seat and then waited for one of these rows would be the other half of a deadlock."""
    ids = sorted(set(user_ids), key=str)
    rows = (await session.execute(select(User.id, User.is_active, User.deleted_at).where(User.id.in_(ids)).order_by(User.id).with_for_update(read=True))).all()
    org = (await session.execute(select(Organization.id).where(Organization.id == org_id).with_for_update(read=True))).scalar_one_or_none() is not None
    project = True
    if project_id is not None:
        project = (await session.execute(select(Project.id).where(Project.id == project_id, Project.org_id == org_id, Project.deleted_at.is_(None)).with_for_update(read=True))).scalar_one_or_none() is not None
    return _Parents({r.id: (bool(r.is_active), r.deleted_at is not None) for r in rows}, org, project)


async def create_invitation(
    session: AsyncSession, *, host_id: str, presence: Presence, org_id: uuid.UUID, created_by: uuid.UUID, kind: str, max_role: str | None = None, project_id: uuid.UUID | None = None,
    existing_account_id: uuid.UUID | None = None, new_person_name: str | None = None, ttl_s: int = INVITATION_TTL_SECONDS,
) -> tuple[str, GatewayInvitation]:
    """Returns `(id, row)`; the id is the only time it is seen. Raises `GatewayInvitationError`: bad_kind · bad_max_role · invited_role_too_high · bad_target · creator_not_allowed · bad_project ·
    account_unavailable · account_not_verified · use_self_kind · bad_name · bad_ttl · plan_limit · presence_invalid · nonce_invalid. The `presence` is what `gateway_presence.decide` made of THIS operation's evidence
    at THIS host: an invitation is made by someone who was at the computer. Its `requires_approver` is not kept — it belongs to the steps that bind a computer."""
    # every value this step uses is one the person's evidence was for (contract R5): the account (`member:<id>` · `device_only:<name>`; `self` is the maker's own), the role it will really have, the project, the time
    account_ref = f"member:{created_by}" if kind == "self" else (f"member:{existing_account_id}" if existing_account_id is not None else (f"device_only:{new_person_name.strip()}" if isinstance(new_person_name, str) else ""))
    signed = {"kind": kind, "account_ref": account_ref, "max_role": "member" if kind == "invited" else ("owner" if max_role is None else max_role), "org_id": org_id, "project_ids": "" if project_id is None else project_id, "ttl_s": ttl_s}
    if not genuine(presence, op="create_invitation", host_id=host_id, signed=signed):
        raise GatewayInvitationError("presence_invalid")
    if not await still_spent(session, presence) or not await _spend_nonce(session, presence.nonce, "create_invitation"):
        raise GatewayInvitationError("nonce_invalid")
    if kind not in KINDS:
        raise GatewayInvitationError("bad_kind")
    if not ttl_in_range(ttl_s):
        raise GatewayInvitationError("bad_ttl")             # the contract's range (§3 `create_invitation`)
    if kind == "invited":
        if max_role not in (None, "member"):
            raise GatewayInvitationError("invited_role_too_high")   # an invited person is never owner or admin
        max_role = "member"
        if (existing_account_id is None) == (new_person_name is None):
            raise GatewayInvitationError("bad_target")             # exactly one: an account on this server, or a new person
    else:
        if existing_account_id is not None or new_person_name is not None:
            raise GatewayInvitationError("bad_target")             # `self` is the owner's own account — nothing to name
        max_role = "owner" if max_role is None else max_role
        if max_role not in ROLES:
            raise GatewayInvitationError("bad_max_role")
    # the accounts, the organization and the project first (the one lock order), then the maker's seat: a live seat, owner or admin (`self`: owner). FOR SHARE — a demotion in flight is waited for.
    parents = await _lock_parents(session, org_id=org_id, user_ids=[created_by] + ([existing_account_id] if existing_account_id is not None else []), project_id=project_id)
    if not parents.org:
        raise GatewayInvitationError("creator_not_allowed")
    maker_role = (await session.execute(
        select(OrgMember.role).where(OrgMember.org_id == org_id, OrgMember.user_id == created_by, OrgMember.deleted_at.is_(None)).with_for_update(read=True)
    )).scalar_one_or_none()
    if maker_role not in ("owner", "admin") or (kind == "self" and maker_role != "owner"):
        raise GatewayInvitationError("creator_not_allowed")
    if not parents.project:
        raise GatewayInvitationError("bad_project")

    account_id: uuid.UUID
    needs_seat: bool
    if kind == "self":
        account_id, needs_seat = created_by, False
    elif existing_account_id is not None:
        if existing_account_id == created_by:
            raise GatewayInvitationError("use_self_kind")
        user = (await session.execute(select(User).where(User.id == existing_account_id))).scalar_one_or_none()
        if user is None or not user.is_active or user.deleted_at is not None:
            raise GatewayInvitationError("account_unavailable")
        has_seat = (await session.execute(
            select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.user_id == existing_account_id, OrgMember.deleted_at.is_(None)).with_for_update(read=True)
        )).scalar_one_or_none() is not None
        if not has_seat and not (user.email_verified or user.device_only):
            raise GatewayInvitationError("account_not_verified")   # anyone can register any address: an unverified account is not who the owner means
        account_id, needs_seat = existing_account_id, not has_seat
    else:
        name = clean_person_name(new_person_name)
        if name is None:
            raise GatewayInvitationError("bad_name")
        account_id, needs_seat = uuid.uuid4(), True

    if needs_seat:
        # the organization's seat lock (the one the accept paths take): the limit is asked and the invitation that takes a place is written under it, so two invitations made together cannot both take the last place
        await session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:oid))"), {"oid": str(org_id)})
        if existing_account_id is not None:
            # (a wait for the lock is a wait for others: the person may have been given a seat meanwhile — then this invitation takes no place of its own)
            needs_seat = (await session.execute(
                select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.user_id == existing_account_id, OrgMember.deleted_at.is_(None)).with_for_update(read=True)
            )).scalar_one_or_none() is None
    if needs_seat and settings.is_ee_enabled:
        from ee.plan_limits import check_member_invite_limit  # type: ignore[import]

        try:
            await check_member_invite_limit(session, org_id)
        except Exception as exc:   # the plan's own refusal (an HTTP error with its code); this layer answers with one word
            if getattr(exc, "status_code", None) is None:
                raise
            raise GatewayInvitationError("plan_limit") from exc

    if kind == "invited" and existing_account_id is None:
        session.add(User(id=account_id, email=f"device-{account_id.hex}@{PLACEHOLDER_DOMAIN}", hashed_password="", is_active=True, email_verified=False,
                         display_name=name, device_only=True))
        await session.flush()
    plain = secrets.token_bytes(16).hex()
    row = GatewayInvitation(
        id=uuid.uuid4(), id_hash=_sha(bytes.fromhex(plain)), org_id=org_id, project_id=project_id, created_by=created_by, account_user_id=account_id, kind=kind, max_role=max_role,
        state="open", expires_at=func.clock_timestamp() + timedelta(seconds=ttl_s), seat_on_confirm=needs_seat, planned_binding_id=uuid.uuid4(),
    )
    session.add(row)
    await session.flush()
    return plain, row


async def revoke_invitation(session: AsyncSession, invitation_pk: uuid.UUID, reason: str = "invitation_revoked") -> bool:
    """The owner takes an invitation back (any state but already revoked): the invitation is `revoked` and its binding — pending or confirmed — ends in the same transaction. False when there is nothing to revoke."""
    inv = (await session.execute(select(GatewayInvitation).where(GatewayInvitation.id == invitation_pk).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if inv is None or inv.state == "revoked":
        return False
    binding_id = inv.binding_id
    inv.state = "revoked"
    await session.flush()
    if binding_id is not None:
        await revoke_binding(session, binding_id, reason)
    return True


async def _spend_nonce(session: AsyncSession, nonce: object, used_for: str) -> bool:
    """A nonce is spent once, ever (the SHA-256 is kept). False — nothing else is done — when it is not 16..64 bytes or was spent before."""
    if not isinstance(nonce, (bytes, bytearray)) or not 16 <= len(nonce) <= 64:
        return False
    try:
        async with session.begin_nested():
            session.add(GatewayUsedNonce(nonce_hash=_sha(bytes(nonce)), used_for=used_for))
            await session.flush()
    except IntegrityError:
        return False
    return True


async def consume(
    session: AsyncSession, *, invitation_id: str, binding_id: uuid.UUID, host_id: str, pin_id: str, app_key_hash: str, pin_type: str | None, host_instance_nonce: str, presence: Presence,
) -> Result:
    """A computer takes an invitation. `binding_id` is the one the server picked for the invitation (`planned_binding_id`; the creation returned it): the evidence signs it and it is compared with the row — it is never used as given. Refusals (`reason`): nonce_invalid · invitation_not_found · invitation_not_open · invitation_locked · account_unavailable · pin_already_bound · key_already_bound ·
    bad_pin_type · bad_app_key_hash · bad_host_id · bad_pin_id · bad_host_instance · tuple_mismatch · presence_invalid. `requires_approver` of the binding is what the presence decided (an approver must approve before it is confirmed)."""
    if not genuine(presence, op="consume", host_id=host_id, signed={"invitation_id": invitation_id, "binding_id": binding_id, "pin_id": pin_id, "app_key_hash": app_key_hash, "pin_type": pin_type, "host_instance_nonce": host_instance_nonce}):
        return Result(False, "presence_invalid")
    if not await still_spent(session, presence) or not await _spend_nonce(session, presence.nonce, "consume"):
        return Result(False, "nonce_invalid")
    requires_approver = presence.requires_approver
    digest = _id_hash(invitation_id)
    if digest is None:
        return Result(False, "invitation_not_found")
    if not isinstance(host_instance_nonce, str) or not 1 <= len(host_instance_nonce) <= 128:
        return Result(False, "bad_host_instance")
    try:
        async with session.begin_nested():
            # the order of every gateway path: the person's SEAT, their ACCOUNT, then the invitation, then the binding. The invitation is found without a lock first (to know whose seat and account to take), locked, and read again.
            found = (await session.execute(select(GatewayInvitation.id, GatewayInvitation.org_id, GatewayInvitation.account_user_id, GatewayInvitation.kind, GatewayInvitation.project_id, GatewayInvitation.created_by).where(GatewayInvitation.id_hash == digest))).one_or_none()
            if found is None:
                raise _Refused("invitation_not_found")
            parents = await _lock_parents(session, org_id=found.org_id, user_ids=[found.account_user_id], project_id=found.project_id)
            seat = (await session.execute(
                select(OrgMember.role).where(OrgMember.org_id == found.org_id, OrgMember.user_id == found.account_user_id, OrgMember.deleted_at.is_(None)).with_for_update(read=True)
            )).scalar_one_or_none()
            # the one who made the invitation must still be allowed to: a seat that is an owner's or an admin's (an owner's, for `self`) — an invitation carries the authority of its maker, which a removal or a demotion takes away
            maker = (await session.execute(
                select(OrgMember.role).where(OrgMember.org_id == found.org_id, OrgMember.user_id == found.created_by, OrgMember.deleted_at.is_(None)).with_for_update(read=True)
            )).scalar_one_or_none()
            active, deleted = parents.users.get(found.account_user_id, (False, True))
            live = active and not deleted
            inv = (await session.execute(select(GatewayInvitation).where(GatewayInvitation.id == found.id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
            if inv is None:
                raise _Refused("invitation_not_found")   # the organization or the account was deleted while this waited, and took the invitation with it
            # the whole tuple the person signed is the invitation's own (contract §3: `tuple_mismatch`): the binding id the server picked, the account, the role, the scope — read from the row this transaction holds locked, never
            # from the caller; compared FIRST, before anything below is written (a lapsed attempt is ended only by a call that is for this invitation)
            if not genuine(presence, op="consume", host_id=host_id, signed={
                "binding_id": inv.planned_binding_id, "account_id": inv.account_user_id, "role": inv.max_role, "scope_hash": scope_hash(inv.org_id, [] if inv.project_id is None else [inv.project_id])}):
                raise _Refused("tuple_mismatch")
            if inv.state == "locked" and inv.binding_id is not None and await abort_lapsed_binding(session, inv.binding_id):
                # the attempt that held it lapsed (its binding is `aborted`; its pin and key stay spent): an ended attempt ends its invitation (one invitation = one binding id = one signed tuple) — a new try is a new invitation
                inv.state = "expired"
                await session.flush()
                return Result(False, "invitation_not_open")   # leaves the savepoint WITHOUT raising: the lapse is kept
            if inv.state == "locked":
                raise _Refused("invitation_locked")
            expired = (await session.execute(select(func.clock_timestamp() >= GatewayInvitation.expires_at).where(GatewayInvitation.id == inv.id))).scalar_one()
            if inv.state != "open" or expired:
                raise _Refused("invitation_not_open")
            if not parents.org:
                raise _Refused("organization_gone")
            if not live:
                raise _Refused("account_unavailable")
            if maker not in ("owner", "admin") or (inv.kind == "self" and maker != "owner"):
                raise _Refused("creator_not_allowed")
            # a person who had a seat when the invitation was made and has none now (removed), or an owner who is no longer one, is bound to nothing
            # (a `self` invitation's person IS its maker: the owner check above is its seat check)
            if inv.kind == "invited" and not inv.seat_on_confirm and seat is None:
                raise _Refused("no_seat")
            if not parents.project:
                raise _Refused("project_gone")   # the project the invitation was for is deleted (the bindings of it ended with it)
            handle = secrets.token_bytes(16).hex()
            try:
                binding = await create_binding(
                    session, host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash, pin_type=pin_type, kind=inv.kind, org_id=inv.org_id, account_user_id=inv.account_user_id,
                    max_role=inv.max_role, requires_approver=requires_approver, project_id=inv.project_id, invitation_id=inv.id, host_instance_nonce=host_instance_nonce,
                    attempt_handle_hash=_sha(bytes.fromhex(handle)), lease_seconds=LEASE_SECONDS, binding_id=inv.planned_binding_id,
                )
            except GatewayBindingError as exc:
                raise _Refused(exc.code) from None
            await make_notice(session, binding)   # «a new device came in»: from the binding's own values, until a pin of the host acknowledges it
            # the insert above can wait for a binding another transaction holds on the same pin or key: the invitation's time is judged again at the end, on the statement clock
            if (await session.execute(select(func.clock_timestamp() >= GatewayInvitation.expires_at).where(GatewayInvitation.id == inv.id))).scalar_one():
                raise _Refused("invitation_not_open")
            inv.state, inv.binding_id = "locked", binding.id
            await session.flush()
            return Result(True, binding_id=binding.id, attempt_handle=handle, generation=binding.generation, org_id=inv.org_id, account_user_id=inv.account_user_id,
                          project_id=inv.project_id, kind=inv.kind, max_role=inv.max_role, requires_approver=bool(requires_approver))
    except _Refused as r:
        return Result(False, r.reason)


async def _ensure_seat(session: AsyncSession, *, org_id: uuid.UUID, account_user_id: uuid.UUID, kind: str, may_create: bool) -> None:
    """The person's seat in the organization, taken (FOR SHARE) or made, FIRST in the lock order, then their account (FOR SHARE: a closing account waits for this, or is seen closed). `self`: the owner's own seat
    must be there and be an owner's. `invited`: a live seat is taken as it is; a person who had none when the invitation was made (`may_create`) gets a `member` seat — under the organization's seat lock (the
    one the accept paths take, and taken BEFORE the seat is read so two first confirmations of one person do not both pass the read), with the plan's accept limit asked. A seat that EXISTED and was ended
    (a removal) is never made again here: a confirmation does not undo a removal."""
    if may_create:
        await session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:oid))"), {"oid": str(org_id)})
    seat = (await session.execute(
        select(OrgMember.role).where(OrgMember.org_id == org_id, OrgMember.user_id == account_user_id, OrgMember.deleted_at.is_(None)).with_for_update(read=True)
    )).scalar_one_or_none()
    live = (await session.execute(
        select(User.id).where(User.id == account_user_id, User.is_active.is_(True), User.deleted_at.is_(None)).with_for_update(read=True)
    )).scalar_one_or_none()
    if live is None:
        raise _Refused("account_unavailable")
    if kind == "self":
        if seat != "owner":
            raise _Refused("no_seat")
        return
    if seat is not None:
        return
    ever = (await session.execute(select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.user_id == account_user_id).limit(1))).scalar_one_or_none()
    if not may_create or ever is not None:
        raise _Refused("no_seat")
    if settings.is_ee_enabled:
        from ee.plan_limits import check_member_accept_limit  # type: ignore[import]

        try:
            await check_member_accept_limit(session, org_id)
        except Exception as exc:
            if getattr(exc, "status_code", None) is None:
                raise
            raise _Refused("plan_limit") from None
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    await session.execute(pg_insert(OrgMember).values(org_id=org_id, user_id=account_user_id, role="member").on_conflict_do_nothing(constraint="uq_org_members_org_user"))
    await session.flush()
    om_id = (await session.execute(select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.user_id == account_user_id, OrgMember.deleted_at.is_(None)).limit(1))).scalar_one_or_none()
    if om_id is None:
        raise _Refused("no_seat")   # a seat made and ended by someone else in between is not made again
    from app.services.agent_anchor_sync import ensure_human_member

    await ensure_human_member(session, om_id)


async def confirm(
    session: AsyncSession, *, binding_id: uuid.UUID, invitation_id: str, generation: int, attempt_handle: str, host_id: str, pin_id: str, app_key_hash: str, host_instance_nonce: str, presence: Presence,
) -> Result:
    """Confirm a pending binding. Refusals: presence_invalid · nonce_invalid · tuple_mismatch · not_found · not_pending · no_seat · plan_limit · invitation_not_locked · refused (the statement's conditions did not all hold: another generation,
    another handle, a lapsed lease, another host instance, an approver still needed …) · approval_required. A refusal keeps nothing — not the seat, not the invitation's state — and means «give up this attempt»."""
    if not genuine(presence, op="confirm", host_id=host_id, signed={"binding_id": binding_id, "invitation_id": invitation_id, "generation": generation, "attempt_handle": attempt_handle, "pin_id": pin_id, "app_key_hash": app_key_hash, "host_instance_nonce": host_instance_nonce}):
        return Result(False, "presence_invalid")
    if not await still_spent(session, presence) or not await _spend_nonce(session, presence.nonce, "confirm"):
        return Result(False, "nonce_invalid")
    facts = await binding_facts(session, binding_id)
    if facts is None:
        return Result(False, "not_found")
    if facts.state != "pending":
        return Result(False, "not_pending")
    # the tuple the person signed is the binding's own (contract §3): account · role · scope · pin type are read from the binding row (fixed at its insert — a trigger lets none change); the invitation is the one this binding came from
    if not genuine(presence, op="confirm", host_id=host_id, signed={
        "account_id": facts.account_user_id, "role": facts.max_role, "pin_type": facts.pin_type, "scope_hash": scope_hash(facts.org_id, [] if facts.project_id is None else [facts.project_id])}):
        return Result(False, "tuple_mismatch")
    needs_approval = bool(facts.requires_approver or presence.requires_approver)
    if needs_approval and not await approval_exists(session, binding_id=binding_id, generation=facts.generation, host_id=facts.host_id):
        return Result(False, "approval_required")   # (the statement that confirms asks for the approval again, in itself: this read only gives the word)
    digest = _id_hash(attempt_handle)
    if digest is None:
        return Result(False, "refused")
    try:
        async with session.begin_nested():
            parents = await _lock_parents(session, org_id=facts.org_id, user_ids=[facts.account_user_id], project_id=facts.project_id)
            if not parents.org:
                raise _Refused("organization_gone")
            if not parents.project:
                raise _Refused("project_gone")
            may_create = bool((await session.execute(select(GatewayInvitation.seat_on_confirm).where(GatewayInvitation.id == facts.invitation_id))).scalar_one_or_none())
            await _ensure_seat(session, org_id=facts.org_id, account_user_id=facts.account_user_id, kind=facts.kind, may_create=may_create)
            inv = (await session.execute(select(GatewayInvitation).where(GatewayInvitation.id == facts.invitation_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
            if inv is None or inv.state != "locked" or inv.binding_id != binding_id:
                raise _Refused("invitation_not_locked")
            if _id_hash(invitation_id) != inv.id_hash:
                raise _Refused("tuple_mismatch")   # the invitation the person's evidence named is not the one this binding was made from
            if not await confirm_binding(session, binding_id=binding_id, generation=generation, attempt_handle_hash=digest, host_id=host_id, pin_id=pin_id, app_key_hash=app_key_hash,
                                         host_instance_nonce=host_instance_nonce, needs_approval=needs_approval):
                raise _Refused("refused")
            inv.state = "consumed"
            await session.flush()
    except _Refused as r:
        return Result(False, r.reason)
    except IntegrityError:
        return Result(False, "refused")   # a row the confirmation needed went away between the read and the write (the savepoint rolled back: nothing is kept)
    after = await binding_facts(session, binding_id)
    return Result(True, binding_id=binding_id, generation=after.generation, org_id=facts.org_id, account_user_id=facts.account_user_id, project_id=facts.project_id, kind=facts.kind, max_role=facts.max_role)


async def abort(session: AsyncSession, *, binding_id: uuid.UUID, generation: int, attempt_handle: str) -> Result:
    """The attempt gives up. Only the attempt that made the binding can: its id, the generation it saw and its handle must all match, or nothing changes (`refused`). On success the invitation is ended too (`expired`): one invitation = one binding id = one signed tuple; a new try needs a new invitation."""
    digest = _id_hash(attempt_handle)
    facts = await binding_facts(session, binding_id)
    if digest is None or facts is None or facts.state != "pending" or facts.invitation_id is None:
        return Result(False, "refused")
    try:
        async with session.begin_nested():
            inv = (await session.execute(select(GatewayInvitation).where(GatewayInvitation.id == facts.invitation_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
            if not await abort_binding(session, binding_id=binding_id, generation=generation, attempt_handle_hash=digest):
                raise _Refused("refused")
            if inv is not None and inv.state == "locked" and inv.binding_id == binding_id:
                inv.state = "expired"   # an ended attempt ends its invitation (one invitation = one binding id = one signed tuple): a new try is a new invitation
                await session.flush()
    except _Refused as r:
        return Result(False, r.reason)
    return Result(True, binding_id=binding_id)
