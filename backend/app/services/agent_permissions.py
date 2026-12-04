"""story #4533 (E-DESKTOP-2 B-2) — an agent's permission request: from its desktop's daemon to the person who decides it, and the
phone's signed decision back down. Contract: doc «E-DESKTOP-2 B-1 — 기기 줄 계약 v1» §9 · §10 (02d2cf71 v1.7).

The server carries the phone's signed blob as it is: it never makes, opens, changes or checks one — the daemon checks it against
the phone key it pinned from a QR code, and a key kept here is never handed to it. What the server decides is who sees the
request, whether a person may still answer it, and its state.

Who receives it (PO 13:21Z): the chain ① the person on the recipe's next human stage after that agent's (on the device's own
setup) → ② the org's recipe-gate default approver → ③ the person who confirmed the device. The recipient is the first one in the
chain with a phone paired to that device (only that phone's signature is taken there); with none, the chain's head gets a card
to look at, with the reason.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import and_, case, exists, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.services.agent_runtime import DesktopRuntimeId
from app.models.agent_permission import AgentPermissionRequest, RemoteDevice, RemoteDevicePairing, RemoteDevicePairingOffer, RemoteDevicePairingSession
from app.models.desktop_relay import DesktopDeviceToken, DesktopSession
from app.models.desktop_setup import DesktopSetup
from app.services.envelope_shape import check_envelope
from app.services.desktop_relay import PRESENCE_AWARE_WINDOW, PRESENCE_STREAM_TICK_MAX, PRESENCE_UNKNOWN_AFTER, SESSION_KEY_PATTERN, UNKNOWN_AFTER, DesktopRelayError, _check_agent
from app.services.tool_names import shown_tool

logger = logging.getLogger(__name__)

MAX_WINDOW = timedelta(seconds=3600)  # a daemon's permission window is never longer (contract §9 ①)
OPEN_LIMIT = 50  # story 4972 (AC3 ① · lens push landing · PO 8787): the open questions (pending · window not passed) the server keeps for ONE computer — measured on dev over 30 days: at most 11 at once; past this a card is refused (422 open_limit), never silently dropped
RECENT_CAP = 100  # the newest rows of EVERY state one list answer starts from (before the waiting ones are added)
LIST_CAP = 200  # story 4972 (lens push landing): the most rows ONE list answer carries (the waiting ones first) — a response's size is bounded whatever a computer reported
PHONES_PER_PERSON = 3  # PO B-4 · story #4535 AC2 — registered phone keys a person may hold
_TOOL_PATTERN = r"^[A-Za-z0-9_.:-]{1,64}$"
_HASH_PATTERN = r"^sha256:[0-9a-f]{64}$"


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ── phone keys · the confirmation number (contract §10 — one computation on the phone, the desktop and the web) ─────────────


def fingerprint_of(der: bytes) -> str:
    return "sha256:" + hashlib.sha256(der).hexdigest()


def confirm_number(der: bytes) -> str:
    """The first four bytes of sha256(SPKI DER) as a big-endian unsigned integer, mod 1,000,000, six digits, «482 917»."""
    n = int.from_bytes(hashlib.sha256(der).digest()[:4], "big") % 1_000_000
    s = f"{n:06d}"
    return f"{s[:3]} {s[3:]}"


def _decode_public_key(value: str) -> bytes:
    """A base64url SPKI DER public key that parses — its algorithm is the phone's and the daemon's to choose (4531 · 4532)."""
    from cryptography.hazmat.primitives.serialization import load_der_public_key

    try:
        der = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
        load_der_public_key(der)
    except Exception as exc:  # noqa: BLE001 — any shape we cannot read is the same 422
        raise DesktopRelayError(422, "invalid_public_key", "public_key must be a base64url SPKI DER public key") from exc
    return der


class RegistrationProof(BaseModel):
    """story 5027 — the phone's proof that it holds the private key of the key it registers: the bytes it signed (base64url of a JSON object that carries the server's one-time value) and the signature
    (base64url · ECDSA P-256 / SHA-256 in DER — the same signature the phone makes for every command it signs)."""

    model_config = ConfigDict(extra="forbid")

    payload: str = Field(min_length=1, max_length=2048)
    sig: str = Field(min_length=1, max_length=512)


class RemoteDeviceRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=64)
    public_key: str = Field(min_length=1, max_length=2048)
    # story 5027: an app that can sign sends the proof; an older one sends none and is accepted as before (the key is then NOT proved — see `RemoteDevice.pop_verified_at`)
    pop: RegistrationProof | None = None
    # story #4629: the phone's own refresh token, added by the web route from its session cookie (never by the phone) — only
    # its hash is looked up, to record which session registered the key; never stored, never echoed back
    refresh_token: str | None = Field(default=None, max_length=4096, repr=False)


# ── story 5027 — a phone proves it holds the key it registers ──────────────────────────────────────────────────────────────────────────────────────────────────
# The server hands the logged-in person a one-time value; the phone signs `{v, kind, member_id, org_id, fingerprint, nonce}` with the key it is registering; the server checks the signature with the key it was
# handed. Without this a person could register ANOTHER person's phone key (public — a computer's owner sees it in the pins) in their own name first, and the server would hold «that key = them».
POP_KIND = "register_phone"
POP_WINDOW = timedelta(minutes=5)  # a value is good for this long
_POP_SLACK = timedelta(seconds=30)  # a value from the future by this much is a clock, not an attack


def _pop_key() -> bytes:
    """The key the one-time values are MAC'd with: derived from the app's signing secret under its own label, so the value cannot be made without the server and the secret is not used as it is."""
    secret = (getattr(settings, "jwt_secret", None) or os.environ.get("JWT_SECRET", "")).encode()  # the same source the app's own login tokens are signed with (`core/security.py`)
    if not secret:
        raise DesktopRelayError(503, "pop_unavailable", "the server cannot make a registration value now")
    return hmac.new(secret, b"sprintable/register_phone/challenge/v1", hashlib.sha256).digest()


def _pop_mac(member_id: uuid.UUID, org_id: uuid.UUID, issued: int, rnd: str) -> str:
    msg = f"{member_id}|{org_id}|{issued}|{rnd}".encode()
    return base64.urlsafe_b64encode(hmac.new(_pop_key(), msg, hashlib.sha256).digest()[:16]).rstrip(b"=").decode()


def issue_registration_challenge(*, member_id: uuid.UUID, org_id: uuid.UUID, now: datetime | None = None) -> dict:
    """The value for THIS person in THIS organization: `<issued>.<random>.<mac>`, good for five minutes, nothing stored. It is not single-use: a captured proof only proves, to the same person in the same organization, the same
    key it was made with — nobody else can submit it (the sign-in and the member it names must match) and it cannot be turned into another key's proof (the fingerprint is inside what was signed)."""
    at = now or _now()
    issued = int(at.timestamp())
    rnd = secrets.token_urlsafe(16)
    return {"nonce": f"{issued}.{rnd}.{_pop_mac(member_id, org_id, issued, rnd)}", "member_id": str(member_id), "org_id": str(org_id),
            "expires_at": (datetime.fromtimestamp(issued, timezone.utc) + POP_WINDOW).isoformat()}


def _b64url_strict(value: str) -> bytes:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ValueError("not base64url")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def check_registration_proof(pop: RegistrationProof, *, der: bytes, fingerprint: str, member_id: uuid.UUID, org_id: uuid.UUID, now: datetime | None = None) -> None:
    """Raises `DesktopRelayError` (422) unless the phone signed a value of THIS server for THIS person, THIS organization and THIS key. Every refusal is the same shape (`pop_invalid`, or `pop_expired` — fetch a new value —
    or `pop_unsupported_key` for a key that is not ECDSA P-256); none of them says which part was wrong."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import load_der_public_key

    invalid = DesktopRelayError(422, "pop_invalid", "the proof of holding this key was not accepted")
    try:
        payload_bytes = _b64url_strict(pop.payload)
        sig = _b64url_strict(pop.sig)
        body = json.loads(payload_bytes.decode("utf-8"))
    except Exception as exc:  # noqa: BLE001 — any shape we cannot read is the same refusal
        raise invalid from exc
    if not isinstance(body, dict) or set(body) != {"v", "kind", "member_id", "org_id", "fingerprint", "nonce"} or body.get("v") != 1 or body.get("kind") != POP_KIND:
        raise invalid
    if body["member_id"] != str(member_id) or body["org_id"] != str(org_id) or body["fingerprint"] != fingerprint or not isinstance(body["nonce"], str):
        raise invalid
    # the value: ours (MAC), for this person and organization, and not older than the window
    parts = body["nonce"].split(".")
    if len(parts) != 3 or not parts[0].isdigit() or len(parts[0]) > 12:
        raise invalid
    issued = int(parts[0])
    if not hmac.compare_digest(parts[2].encode(), _pop_mac(member_id, org_id, issued, parts[1]).encode()):
        raise invalid
    at = now or _now()
    issued_at = datetime.fromtimestamp(issued, timezone.utc)
    if issued_at - _POP_SLACK > at:
        raise invalid
    if at - issued_at > POP_WINDOW:
        raise DesktopRelayError(422, "pop_expired", "the value to sign has run out — ask for a new one")
    try:
        key = load_der_public_key(der)
    except Exception as exc:  # noqa: BLE001
        raise invalid from exc
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        raise DesktopRelayError(422, "pop_unsupported_key", "only an ECDSA P-256 key can prove it holds itself")
    try:
        key.verify(sig, payload_bytes, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature as exc:
        raise invalid from exc


async def _session_row_id(db: AsyncSession, *, user_id: uuid.UUID, raw: str | None) -> uuid.UUID | None:
    """story #4629: the live refresh-token row this raw token is — the person's own only (another person's token binds nothing)."""
    if not raw:
        return None
    from app.core.security import hash_token
    from app.models.user import RefreshToken

    return (await db.execute(
        select(RefreshToken.id).where(
            RefreshToken.token_hash == hash_token(raw), RefreshToken.user_id == user_id,
            RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > func.now(),
        )
    )).scalar_one_or_none()


def _device_view(d: RemoteDevice, pairs: list[dict] | None = None) -> dict:
    der = base64.urlsafe_b64decode(d.public_key + "=" * (-len(d.public_key) % 4))
    return {
        "id": str(d.id), "label": d.label, "fingerprint": d.fingerprint, "confirm_number": confirm_number(der),
        "created_at": d.created_at.isoformat() if d.created_at else None,
        "last_used_at": d.last_used_at.isoformat() if d.last_used_at else None,
        "pop_verified": d.pop_verified_at is not None,  # story 5027: the phone proved it holds this key's private key
        **({"pairs": pairs} if pairs is not None else {}),
    }


async def _key_of_same_person(db: AsyncSession, key: RemoteDevice, user_id: uuid.UUID | None) -> str | None:
    """story 4695 — the caller (by their login) is the person the key's member is? → `movable` (the key holds no live pairing) ·
    `has_pairings` (it holds one: it stays in its organization) · None (another person's key)."""
    from app.models.member import Member

    if user_id is None:
        return None
    owner = (await db.execute(select(Member.user_id).where(Member.id == key.member_id))).scalar_one_or_none()
    if owner is None or owner != user_id:
        return None
    live = (await db.execute(
        select(func.count()).select_from(RemoteDevicePairing).where(RemoteDevicePairing.remote_device_id == key.id, RemoteDevicePairing.removed_at.is_(None))
    )).scalar_one()
    return "movable" if live == 0 else "has_pairings"


async def _org_name_if_member(db: AsyncSession, *, key_org_id: uuid.UUID, user_id: uuid.UUID | None) -> str | None:
    """story 4695 — the name of an organization, only to a person who is (still) a member of it."""
    from app.models.organization import Organization
    from app.models.project import OrgMember

    if user_id is None:
        return None
    return (await db.execute(
        select(Organization.name).join(OrgMember, OrgMember.org_id == Organization.id)
        .where(Organization.id == key_org_id, OrgMember.user_id == user_id, OrgMember.deleted_at.is_(None))
    )).scalars().first()


async def _reclaim_unproved_key(db: AsyncSession, key: RemoteDevice, *, member_id: uuid.UUID, org_id: uuid.UUID, session_id: uuid.UUID | None, label: str) -> None:
    """story 5027 — the holder of a key's private key takes it from whoever registered it without proving they held it. The row keeps its pairings (a pair is the COMPUTER's pin of that key: the person who really holds it is who it now belongs
    to). The new owner's phone limit applies like any registration (nothing is changed when it is full)."""
    # only READ the taker's other phones: the key's row is already locked, the taker's own registrations are serialized by the person-level lock, and a second row lock here would let two people who each hold
    # the OTHER's key wait on each other (codex pass 3 — a test with the two requests held together went red with `FOR UPDATE` on this query)
    live = (await db.execute(
        select(RemoteDevice).where(RemoteDevice.member_id == member_id, RemoteDevice.revoked_at.is_(None), RemoteDevice.id != key.id)
        .order_by(RemoteDevice.created_at)
    )).scalars().all()
    if len(live) >= PHONES_PER_PERSON:
        raise DesktopRelayError(409, "remote_device_limit", "at most three phones", detail={"devices": [_device_view(d) for d in live]})
    previous = key.member_id
    key.member_id, key.org_id, key.label, key.revoked_at = member_id, org_id, label, None
    key.session_token_id = session_id
    key.pop_verified_at = _now()
    await db.flush()
    logger.warning("phone key taken back by the holder of its private key: device=%s from_member=%s to_member=%s", key.id, previous, member_id)


async def register_phone(
    db: AsyncSession, *, member_id: uuid.UUID, org_id: uuid.UUID, body: RemoteDeviceRegistration, user_id: uuid.UUID | None = None,
) -> tuple[dict, bool]:
    """The phone app registers its key under the person's own login. The same key again → the same row (created False); a
    fourth live key → 409 remote_device_limit with the three, to choose one to remove (PO B-4). story #4629: the session it
    registered from is recorded on the key (each registration — the latest login wins; none sent keeps what was there); a token
    sent that is not a live login of the person → 401 session_ended."""
    der = _decode_public_key(body.public_key)
    fp = fingerprint_of(der)
    # story 5027: a proof that is sent must hold — a bad one is refused before anything is read or written (never «accepted without the proof»); none sent = an older app (accepted as before, not proved)
    proven = False
    if body.pop is not None:
        check_registration_proof(body.pop, der=der, fingerprint=fp, member_id=member_id, org_id=org_id)
        proven = True
    # story 5027 (codex pass 1): ONE registration per person at a time. A row lock cannot hold the place where a NEW row lands, so two registrations (a new key and a reclaim, or two of either) could both count «two»
    # and make four phones. The lock is the person's own (transaction-scoped, taken before any row lock so every path takes them in the same order — no wait can go round in a circle).
    await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended("remote_device_registration:" + str(member_id), 0))))
    session_id = await _session_row_id(db, user_id=user_id, raw=body.refresh_token) if user_id is not None else None
    # Kadir (5012): a phone whose login was ended with its key still holds an access token for up to an hour, and the web sends its
    # now-dead refresh token along — that registration would bring the removed key back. A refresh token that is not a live login
    # of this person (ended · expired · someone else's) → refused: sign in again. None sent (no cookie) records nothing, as before.
    if body.refresh_token and user_id is not None and session_id is None:
        raise DesktopRelayError(401, "session_ended", "this login has ended — sign in again to register the phone")
    existing =(await db.execute(select(RemoteDevice).where(RemoteDevice.fingerprint == fp).with_for_update())).scalar_one_or_none()
    if existing is not None and existing.member_id != member_id:
        # story 4695: the SAME person's key, registered under their member of another organization (the phone's login rested on
        # another org of the account when it first registered) — it moves to the member of the org the QR is in, as long as it holds
        # no live pairing there (a pair belongs to its organization's computer: that key stays where it is). Another person's → taken.
        kind = await _key_of_same_person(db, existing, user_id)
        if kind is None:
            # story 5027: a key someone registered WITHOUT proving they hold it vouches for nothing — whoever DOES prove it (signed the server's one-time value with that very key) takes it. A key that was proved stays with
            # the one who proved it (409 as before): two people cannot both hold one private key
            if not (proven and existing.pop_verified_at is None):
                raise DesktopRelayError(409, "remote_device_taken", "this phone key is registered by someone else")
            await _reclaim_unproved_key(db, existing, member_id=member_id, org_id=org_id, session_id=session_id, label=body.label)
        elif kind == "has_pairings":
            # the same person's own key — not «someone else's»: it pairs with computers of another organization of theirs
            # which organization — the person is told where to remove the phone (they are a member there, so its name is theirs to see);
            # a person who has since left that organization is told without a name
            org_name = await _org_name_if_member(db, key_org_id=existing.org_id, user_id=user_id)
            raise DesktopRelayError(409, "remote_device_other_org", "this phone key is paired with a computer of another organization of yours",
                                    detail={"org_name": org_name} if org_name else None)
        else:
            # story 5027: the key of the SAME person moves to their member of another organization — what a proof said was said for the member and organization it had: it says nothing for the new ones (the registration
            # that moves it brings its own proof, set just below, or leaves it NULL)
            existing.pop_verified_at = None
        existing.member_id, existing.org_id = member_id, org_id
        await db.flush()
    if existing is not None and proven and existing.pop_verified_at is None:
        existing.pop_verified_at = _now()  # the holder of the private key signed the server's value for THIS person and organization (a key already proved keeps its first time)
        await db.flush()
    if existing is not None and existing.revoked_at is None:
        if session_id is not None:
            existing.session_token_id = session_id
            await db.flush()
        return _device_view(existing), False
    # count under the person's rows' lock: two registrations at once cannot both be the third
    live = (await db.execute(
        select(RemoteDevice).where(RemoteDevice.member_id == member_id, RemoteDevice.revoked_at.is_(None))
        .order_by(RemoteDevice.created_at).with_for_update()
    )).scalars().all()
    if len(live) >= PHONES_PER_PERSON:
        raise DesktopRelayError(409, "remote_device_limit", "at most three phones", detail={"devices": [_device_view(d) for d in live]})
    if existing is not None:  # the person's own key, removed before — back as it was
        existing.revoked_at, existing.label, existing.org_id = None, body.label, org_id
        if session_id is not None:
            existing.session_token_id = session_id
        await db.flush()
        return _device_view(existing), True
    row = RemoteDevice(
        id=uuid.uuid4(), member_id=member_id, org_id=org_id, label=body.label, public_key=body.public_key.rstrip("="), fingerprint=fp,
        session_token_id=session_id, pop_verified_at=_now() if proven else None,
    )
    db.add(row)
    await db.flush()
    return _device_view(row), True


async def list_phones(db: AsyncSession, *, member_id: uuid.UUID | None, org_id: uuid.UUID) -> list[dict]:
    """The person's phones (member_id) or, for an owner/admin, the org's (None) — each with the devices it is paired to now."""
    q = select(RemoteDevice).where(RemoteDevice.org_id == org_id, RemoteDevice.revoked_at.is_(None)).order_by(RemoteDevice.created_at)
    if member_id is not None:
        q = q.where(RemoteDevice.member_id == member_id)
    phones = (await db.execute(q)).scalars().all()
    if not phones:
        return []
    from app.services.desktop_computers import computer_index

    computers = await computer_index(db, org_id)  # story 4734: the computer each pair's setup belongs to (the web groups a phone's pairs by it)
    pairs = (await db.execute(
        select(RemoteDevicePairing.remote_device_id, RemoteDevicePairing.setup_id, RemoteDevicePairing.paired_at, DesktopSetup.device_name)
        .join(DesktopSetup, DesktopSetup.id == RemoteDevicePairing.setup_id)
        .where(RemoteDevicePairing.remote_device_id.in_([p.id for p in phones]), RemoteDevicePairing.removed_at.is_(None),
               DesktopSetup.revoked_at.is_(None), DesktopSetup.org_id == org_id)  # story 4734 (codex): a pair whose setup is of another org lists nothing of it
        .order_by(RemoteDevicePairing.paired_at)
    )).all()
    by_phone: dict[uuid.UUID, list[dict]] = {}
    for phone_id, setup_id, paired_at, device_name in pairs:
        by_phone.setdefault(phone_id, []).append(
            {"setup_id": str(setup_id), "device_name": device_name, "paired_at": paired_at.isoformat(),
             **({"computer_id": str(computers[setup_id])} if setup_id in computers else {})}
        )
    return [_device_view(p, by_phone.get(p.id, [])) for p in phones]


async def _tell_capabilities(db: AsyncSession, setup_ids) -> None:
    from app.services import capability_set

    await capability_set.tell(db, setup_ids)


async def remove_pair(
    db: AsyncSession, *, phone_id: uuid.UUID, setup_id: uuid.UUID, actor_member_id: uuid.UUID | None, actor_is_admin: bool, org_id: uuid.UUID,
) -> bool:
    """[빼기] — at once on the server (an answer with that key: 409 phone_not_paired), then sent down as `pairing_removed` until
    the device's snapshot drops it. The phone's owner or an owner/admin of the device's org. Already removed → False."""
    phone = (await db.execute(
        select(RemoteDevice).where(RemoteDevice.id == phone_id, RemoteDevice.org_id == org_id)
    )).scalar_one_or_none()
    if phone is None or not (actor_is_admin or phone.member_id == actor_member_id):
        raise DesktopRelayError(404, "pairing_not_found", "no such pairing")
    pair = (await db.execute(
        select(RemoteDevicePairing).where(RemoteDevicePairing.remote_device_id == phone_id, RemoteDevicePairing.setup_id == setup_id)
        .with_for_update()
    )).scalar_one_or_none()
    if pair is None:
        raise DesktopRelayError(404, "pairing_not_found", "no such pairing")
    if pair.removed_at is not None:
        return False
    pair.removed_at, pair.removed_by, pair.removal_acked_at = _now(), actor_member_id, None
    await db.flush()
    await _end_cards_without_phone(db, {setup_id})  # story 4972: a sealed card nobody can open any more does not wait out its window
    from app.services import desktop_record_handoff

    await desktop_record_handoff.forget_pairs(db, [(setup_id, phone_id)])  # story 4978: a removed phone takes no record key — what travels on this pair goes with it
    _wake_device_after_commit(db, setup_id)
    await _tell_capabilities(db, [setup_id])  # story 5025 (C1): the computer is told what its phones may do now
    return True


async def remove_computer_pairs(
    db: AsyncSession, *, phone_id: uuid.UUID, computer_id: uuid.UUID, actor_member_id: uuid.UUID | None, actor_is_admin: bool, org_id: uuid.UUID,
) -> int:
    """story 4734 — [빼기] for the COMPUTER: the phone's pair with every setup of it, at once on the server (as `remove_pair` does for one) and sent down
    as `pairing_removed` to each setup's device until its snapshot drops it. The same people may do it (the phone's owner · an owner/admin of the org).
    Returns how many pairs were removed now (0: every pair of this computer was already removed). A computer the phone is not paired with · another org's
    computer → 404 `pairing_not_found`."""
    from app.services.desktop_computers import ComputerGroupingIncomplete, setup_ids_of_computer

    phone = (await db.execute(
        select(RemoteDevice).where(RemoteDevice.id == phone_id, RemoteDevice.org_id == org_id)
    )).scalar_one_or_none()
    if phone is None or not (actor_is_admin or phone.member_id == actor_member_id):
        raise DesktopRelayError(404, "pairing_not_found", "no such pairing")
    try:
        setup_ids = await setup_ids_of_computer(db, org_id, computer_id, live_only=False, complete=True)
    except ComputerGroupingIncomplete:  # more setups than the grouping reads: part of the computer might be left out — refuse rather than do part
        raise DesktopRelayError(409, "computer_too_large", "this organization has more setups than a computer can be removed from in one step") from None
    pairs = (await db.execute(
        select(RemoteDevicePairing).where(RemoteDevicePairing.remote_device_id == phone_id, RemoteDevicePairing.setup_id.in_(setup_ids))
        .order_by(RemoteDevicePairing.setup_id).with_for_update()
    )).scalars().all() if setup_ids else []
    if not pairs:
        raise DesktopRelayError(404, "pairing_not_found", "no such pairing")
    now = _now()
    removed = 0
    for pair in pairs:
        if pair.removed_at is not None:
            continue
        pair.removed_at, pair.removed_by, pair.removal_acked_at = now, actor_member_id, None
        _wake_device_after_commit(db, pair.setup_id)
        removed += 1
    await db.flush()
    await _end_cards_without_phone(db, {p.setup_id for p in pairs})  # story 4972
    from app.services import desktop_record_handoff

    await desktop_record_handoff.forget_pairs(db, [(p.setup_id, phone_id) for p in pairs])  # story 4978: nor a record-key handoff on any of those pairs
    await _tell_capabilities(db, [p.setup_id for p in pairs])  # story 5025 (C1)
    return removed


async def phone_removals(db: AsyncSession, *, setup: DesktopSetup) -> tuple[list[str], list[str]] | None:
    """story 4734: what a person took off this setup's computer, in two lists from ONE grouping read and ONE clock (the server's rows) — or None when the grouping is incomplete
    (an org past the cap: the answer would be a partial list — «not now», never a short list the device acts on).
    (1) `removed`: the fingerprints of phones a PERSON removed (`removed_by` set — not a device dropping its own pin) from some still-connected setup of this computer (a removed
        phone KEY counts: removing the key removes its pairs). The device uses it once, when it first merges its setups' phone keys into one computer-wide list: a phone a person took
        away from a setup is not brought back to it by the merge. «A person» is ANY person: a phone another person of the same organization removed from one setup of this Mac is
        named to this computer's other setups too (a key hash, on the same Mac that held the pin, removal-only — lens review 10-20 · PO). Never from another organization's phone keys,
        and never from a disconnected setup.
    (2) `vetoed_now`: of those, the ones NOT paired with this computer now — no still-connected setup of it holds an ACTIVE pairing (removed_at null) of that key. A phone paired again
        through a QR is reported again by the setups that hear it and their pairing rows come back to life, but a setup that never reports again (an old one this Mac does not run)
        keeps its removal for good — so list (1) alone would take a phone away from a person who removed it and paired it again, on every connect. The device adds exactly this list to
        its own record of removed phones on every connect (a removal that could not be kept in its files is then still known after a restart). Removal-direction information only —
        it cannot add a key; a phone removed from ONE setup while another still holds it is in (1) and not here (it is still paired with the computer)."""
    from app.services.desktop_computers import ComputerGroupingIncomplete, computer_index, setup_ids_of_computer

    try:
        index = await computer_index(db, setup.org_id, complete=True)  # ONE grouping read: this setup's computer and its siblings come from the same snapshot
        mine = index.get(setup.id)
        if mine is None:
            return [], []
        siblings = await setup_ids_of_computer(db, setup.org_id, mine, live_only=True, index=index)
    except ComputerGroupingIncomplete:
        return None
    if not siblings:
        return [], []
    removed = {fp for (fp,) in (await db.execute(
        select(RemoteDevice.fingerprint).join(RemoteDevicePairing, RemoteDevicePairing.remote_device_id == RemoteDevice.id)
        .where(RemoteDevicePairing.setup_id.in_(siblings), RemoteDevicePairing.removed_at.is_not(None),
               RemoteDevicePairing.removed_by.is_not(None), RemoteDevice.org_id == setup.org_id)  # a revoked KEY counts too: removing the key removes its pairs by a person
    )).all()}
    if not removed:
        return [], []
    active = {fp for (fp,) in (await db.execute(
        select(RemoteDevice.fingerprint).join(RemoteDevicePairing, RemoteDevicePairing.remote_device_id == RemoteDevice.id)
        .where(RemoteDevicePairing.setup_id.in_(siblings), RemoteDevicePairing.removed_at.is_(None),
               RemoteDevice.org_id == setup.org_id, RemoteDevice.revoked_at.is_(None), RemoteDevice.fingerprint.in_(removed))
    )).all()}
    return sorted(removed), sorted(removed - active)


async def phones_removed_by_a_person(db: AsyncSession, *, setup: DesktopSetup) -> list[str] | None:
    """story 4734 (PO 10-20 · M2): list (1) of `phone_removals` — None when the grouping is incomplete."""
    both = await phone_removals(db, setup=setup)
    return None if both is None else both[0]


async def _end_phone_session(db: AsyncSession, phone: RemoteDevice, now: datetime) -> Literal["ended", "not_found"]:
    """story #4629 (PO 09:02Z: A2): the login session the phone registered its key from — that one only. Its refresh token rotates
    on every refresh (`replaced_by` · #2449), so the chain is followed to its live end and every live row of it is revoked through
    the one revoke seam (`_explicit_revoke_values` · #3649 — it also closes the refresh grace window). No recorded session (a key
    registered before 0446 · no token sent) or a chain with nothing live (already logged out · expired) → nothing is revoked:
    «not_found» (PO: no other session is ever touched to make up for it)."""
    from app.models.user import RefreshToken
    from app.routers.auth import _end_session_family, _explicit_revoke_values

    chain: list[uuid.UUID] = []
    at = phone.session_token_id
    while at is not None and at not in chain and len(chain) < 10_000:
        chain.append(at)
        at = (await db.execute(select(RefreshToken.replaced_by).where(RefreshToken.id == at))).scalar_one_or_none()
    if not chain:
        logger.info("phone removed: no session recorded — key and pairs only", extra={"structured": {"event": "phone_removed_session_not_found", "why": "none_recorded"}})
        return "not_found"
    live = (await db.execute(
        update(RefreshToken)
        .where(RefreshToken.id.in_(chain), RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > now)
        .values(**_explicit_revoke_values(now))
    )).rowcount
    # a row rotated out keeps its expiry (#2449: only revoked_at is set), so within the refresh grace window the phone could
    # present its previous token and fork a new session — every row of the chain is closed too (Min 09:27Z · its revoked_at kept)
    await db.execute(
        update(RefreshToken).where(RefreshToken.id.in_(chain), RefreshToken.expires_at > now).values(expires_at=now)
    )
    # story 4782 (third PR): the whole family of that sign-in — a fork a rotation race left (nothing points at it) is the same session; one statement over (person, family) instead of a walk
    # every row of the chain is looked at, not only the first: old pods (no family written) and new pods may have rotated the same session in turn, and a family can start in the middle of the chain
    families = (await db.execute(
        select(RefreshToken.user_id, RefreshToken.family_id).where(RefreshToken.id.in_(chain), RefreshToken.family_id.is_not(None)).distinct()
    )).all()
    for family in families:
        live += await _end_session_family(db, family.user_id, family.family_id, now)
    if not live:
        logger.info("phone removed: its session is no longer live — key and pairs only", extra={"structured": {"event": "phone_removed_session_not_found", "why": "not_live"}})
        return "not_found"
    return "ended"


async def remove_phone(
    db: AsyncSession, *, phone_id: uuid.UUID, actor_member_id: uuid.UUID | None, actor_is_admin: bool, org_id: uuid.UUID,
) -> tuple[bool, Literal["ended", "not_found"] | None]:
    """story #4624 (1선 · PO 07:58Z): [이 폰 빼기] — the key itself. Before, nothing ever set `revoked_at`: a phone reinstalled three
    times held three live keys for good (`remote_device_limit`), and the product's own advice («원격 기기에서 하나를 빼 주세요») could
    only remove pairs. Now: the key's owner or an owner/admin of its org — anyone else gets the same 404 as a key that does not exist.
    `revoked_at` set (the limit counts live keys only) · every live pair of it removed the [빼기] way (`pairing_removed` goes down to
    each setup until its snapshot drops it) · each of those setups woken. Already removed → False (idempotent). The same key
    registered again by its owner comes back (register_phone · unchanged). story #4629: also that phone's own login session
    (`_end_phone_session` → «ended» · «not_found»; None when nothing was removed)."""
    # story 4782 (second PR): the person's session lock FIRST — before the key row is locked below. The phone's login session may be rotating right now (a refresh in flight stores the
    # successor in one transaction); the chain `_end_phone_session` follows must be read after that transaction, or the phone's new token is missed and lives on. Lock order: the person's
    # lock → rows (a revoke that already holds the lock writes `remote_devices` rows — taking the key row first and the lock later would be a deadlock with it).
    from app.models.member import Member as _Member
    from app.routers.auth import _lock_person_sessions

    # the person is the key's OWNER (the member the key belongs to) — not whoever its recorded session token names: a re-registration can move that token between this read and the chain read.
    # Only for a caller who MAY remove the key (an owner/admin of the organization or the key's own member): anyone else gets the 404 below without ever taking somebody else's lock
    key_owner = (await db.execute(
        select(RemoteDevice.member_id, _Member.user_id).join(_Member, RemoteDevice.member_id == _Member.id).where(RemoteDevice.id == phone_id, RemoteDevice.org_id == org_id)
    )).first()
    if key_owner is not None and (actor_is_admin or key_owner.member_id == actor_member_id):
        await _lock_person_sessions(db, key_owner.user_id, exclusive=True)
    phone = (await db.execute(
        select(RemoteDevice).where(RemoteDevice.id == phone_id, RemoteDevice.org_id == org_id).with_for_update()
    )).scalar_one_or_none()
    if phone is None or not (actor_is_admin or phone.member_id == actor_member_id):
        raise DesktopRelayError(404, "phone_not_found", "no such phone")
    if phone.revoked_at is not None:
        return False, None
    now = _now()
    phone.revoked_at = now
    pairs = (await db.execute(
        select(RemoteDevicePairing).where(RemoteDevicePairing.remote_device_id == phone_id, RemoteDevicePairing.removed_at.is_(None))
        .with_for_update()
    )).scalars().all()
    for pair in pairs:
        pair.removed_at, pair.removed_by, pair.removal_acked_at = now, actor_member_id, None
    await db.flush()
    await _end_cards_without_phone(db, {p.setup_id for p in pairs})  # story 4972
    from app.services import desktop_record_handoff

    await desktop_record_handoff.forget_pairs(db, [(p.setup_id, phone_id) for p in pairs])  # story 4978: a revoked key takes no record key
    session = await _end_phone_session(db, phone, now)
    for setup_id in {p.setup_id for p in pairs}:
        _wake_device_after_commit(db, setup_id)
    await _tell_capabilities(db, [p.setup_id for p in pairs])  # story 5025 (C1): each computer it was pinned on hears what its phones may do now
    return True, session


class PairingReport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    phone_key_fingerprint: str = Field(pattern=_HASH_PATTERN)
    paired_at: AwareDatetime


SEAL_TO_V1 = "seal_to_v1"


class PairingSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pairings: list[PairingReport] = Field(max_length=16)
    # story 5025 (B1): what the computer says it does — `seal_to_v1`: it asks `seal-targets` before it seals a card. Words this server does not know are ignored (a newer host says more); a list of ordinary words, not a place for text
    capabilities: list[Annotated[str, Field(min_length=1, max_length=32, pattern=r"^[a-z0-9_]+$")]] = Field(default_factory=list, max_length=8)
    # story 4966: the phones a PERSON took off this computer (their key fingerprints) since its last report — said by name, because a snapshot that merely LACKS a phone cannot tell a person's removal from a list that was
    # empty for a moment (the daemon reports at every connection, and its list is empty while its identity is not here yet or a file could not be read). Absent = as before: a missing phone is «the device dropped it
    # on its own». Removal direction only: it names pairs of THIS computer that already exist, and adds nothing.
    removed: list[Annotated[str, Field(pattern=_HASH_PATTERN)]] = Field(default_factory=list, max_length=16)


async def _group_setup_ids(db: AsyncSession, setup: DesktopSetup) -> list[uuid.UUID]:
    """this setup and the other connected setups of the same computer (a phone paired through one of them is given to the others — story 4618); on its own when the grouping cannot be read whole"""
    from app.services.desktop_computers import ComputerGroupingIncomplete, computer_index, setup_ids_of_computer

    try:
        index = await computer_index(db, setup.org_id, complete=True)
        mine = index.get(setup.id)
        siblings = await setup_ids_of_computer(db, setup.org_id, mine, live_only=True, index=index) if mine is not None else []
    except ComputerGroupingIncomplete:
        siblings = []
    return sorted({setup.id, *siblings}, key=str)


async def _paired_again_since(db: AsyncSession, group: list[uuid.UUID], phone_id: uuid.UUID, since: datetime) -> bool:
    """story 4966: has this phone key gone through a NEW pairing — after `since` (the server's own clock: the removal) — with this computer or another setup of it? The proof is a row only a person's session can make
    (the phone's half of a pairing — `pairing-sessions/*` · `pairing-offers` — is a person's login session only, story 5135): a new-procedure session whose reveal came after the removal and was not burned, or an
    old-procedure offer made after it. A list that comes back WITHOUT one is not a pairing — it is a file put back (an older copy of the computer's pin list)."""
    session = (await db.execute(
        select(RemoteDevicePairingSession.id).where(
            RemoteDevicePairingSession.setup_id.in_(group), RemoteDevicePairingSession.phone_key_id == phone_id,
            RemoteDevicePairingSession.revealed_at.is_not(None), RemoteDevicePairingSession.revealed_at > since, RemoteDevicePairingSession.burned_at.is_(None),
        ).limit(1)
    )).first()
    if session is not None:
        return True
    offer = (await db.execute(
        select(RemoteDevicePairingOffer.id).where(
            RemoteDevicePairingOffer.setup_id.in_(group), RemoteDevicePairingOffer.remote_device_id == phone_id, RemoteDevicePairingOffer.created_at > since,
        ).limit(1)
    )).first()
    return offer is not None


async def replace_pairings(db: AsyncSession, setup: DesktopSetup, snapshot: PairingSnapshot) -> dict:
    """The device's whole list of QR-pinned phone keys. A key nobody registered in this org is counted, never stored (it can
    answer nothing here). A pair removed on the server stays removed while the device still lists it (the frame goes again);
    only once a snapshot has dropped it (`removal_acked_at`) does the same key listed again count as a new QR pairing. Never by
    comparing `paired_at` (the Mac's clock) with `removed_at` (the server's): a Mac clock ahead would revive a pair just removed,
    while the daemon still holds the key (PO 13:55Z)."""
    fps = [p.phone_key_fingerprint for p in snapshot.pairings]
    if len(set(fps)) != len(fps):
        raise DesktopRelayError(422, "duplicate_pairing", "a phone key appears twice in the snapshot")
    if SEAL_TO_V1 in snapshot.capabilities:
        # story 5025 (B1): the first word stands the mark (the server's now(), first one kept — a trigger keeps it one way). From then on every sealed card of this setup is checked against the receiver's phones (`report_request`), whoever sends it
        await db.execute(update(DesktopSetup).where(DesktopSetup.id == setup.id, DesktopSetup.seal_to_v1_at.is_(None)).values(seal_to_v1_at=func.now()))
    phones = {d.fingerprint: d for d in (await db.execute(
        select(RemoteDevice).where(RemoteDevice.fingerprint.in_(fps), RemoteDevice.org_id == setup.org_id,
                                   RemoteDevice.revoked_at.is_(None)).order_by(RemoteDevice.id).with_for_update(read=True)  # story 4978: the key row first (a revocation takes it FOR UPDATE, then the pairing rows) — a snapshot cannot list a key that was revoked while it read
    )).scalars().all()} if fps else {}
    rows = {r.remote_device_id: r for r in (await db.execute(
        select(RemoteDevicePairing).where(RemoteDevicePairing.setup_id == setup.id).with_for_update()
    )).scalars().all()}
    now = _now()
    # story 4966: the phones the computer says a PERSON took off it (not listed now — a phone listed again is a pairing again, whatever an earlier word said). Their pair rows are marked as a person's removal
    # (`removed_by` = the person who confirmed this computer): that mark is what makes the removal STICK — see below. Without the field a missing phone is «the device dropped it on its own», as before.
    removed_by_person: set[uuid.UUID] = set()
    if snapshot.removed and setup.confirmed_by is not None:
        named = set(snapshot.removed)  # (a phone that is listed too is skipped below — the list is the truth: it is paired again)
        if named:
            removed_by_person = {r.id for r in (await db.execute(
                select(RemoteDevice).where(RemoteDevice.fingerprint.in_(named), RemoteDevice.org_id == setup.org_id)
            )).scalars().all()}
    listed: set[uuid.UUID] = set()
    group: list[uuid.UUID] | None = None  # read once, only when a pair comes back that a person had removed
    for p in snapshot.pairings:
        phone = phones.get(p.phone_key_fingerprint)
        if phone is None:
            continue
        listed.add(phone.id)
        row = rows.get(phone.id)
        if row is None:
            db.add(RemoteDevicePairing(id=uuid.uuid4(), remote_device_id=phone.id, setup_id=setup.id, paired_at=p.paired_at, reported_at=now))
        elif row.removed_at is not None:
            # story 4966: a pair a PERSON removed (`removed_by`) comes back — acked or not — only through a new pairing. A list that comes back without one (an older copy of the computer's pin file put back, or a
            # computer that has not heard the removal yet) leaves the pair removed: the server refuses the phone's commands (409 phone_not_paired) and sends the removal again until the device drops it.
            if row.removed_by is not None:
                group = group if group is not None else await _group_setup_ids(db, setup)
                if not await _paired_again_since(db, group, phone.id, row.removed_at):
                    row.reported_at, row.removal_acked_at = now, None
                    continue
            elif row.removal_acked_at is None:
                row.reported_at = now  # still on the device: the removal is not done — the stream sends it again
                continue
            # a pair the DEVICE dropped on its own (an empty list while its identity or a file was not there — the daemon reports at every connection) is not a person's removal and comes back as it always did;
            # a person's, with the proof of a new pairing: a new QR pairing
            row.removed_at = row.removed_by = row.removal_acked_at = None
            row.paired_at, row.reported_at = p.paired_at, now
        else:
            row.paired_at, row.reported_at = p.paired_at, now
    dropped = False
    dropped_phones: list[uuid.UUID] = []
    for phone_id, row in rows.items():
        if phone_id in listed:
            continue
        if row.removed_at is None:
            row.removed_at = now  # the device dropped it on its own — or a person took it off here (named in `removed`)
            if phone_id in removed_by_person:
                row.removed_by = setup.confirmed_by
            dropped = True
            dropped_phones.append(phone_id)
        elif row.removed_by is None and phone_id in removed_by_person:
            row.removed_by = setup.confirmed_by  # dropped on its own earlier, now said to be a person's removal
        if row.removal_acked_at is None:
            row.removal_acked_at = now
    await db.flush()
    if dropped:
        await _end_cards_without_phone(db, {setup.id})  # story 4972: a snapshot that no longer lists the last phone of a person takes their sealed cards with it (nobody can open them now)
        from app.services import desktop_record_handoff

        await desktop_record_handoff.forget_pairs(db, [(setup.id, phone_id) for phone_id in dropped_phones])  # story 4978: a pair the device dropped takes what travelled on it (a re-added pair must not serve an old envelope)
    await _tell_capabilities(db, [setup.id])  # story 5025 (C1): a new pin · a dropped pin changes what the computer's phones may do — it is told in the same transaction (the set is only pushed when it changed)
    return {"pairings": len(listed), "unregistered": len(snapshot.pairings) - len(listed)}


async def removals_to_send(db: AsyncSession, setup_id: uuid.UUID) -> list[str]:
    """Fingerprints removed on the server that the device has not dropped yet — sent on every connection until it does."""
    return list((await db.execute(
        select(RemoteDevice.fingerprint).join(RemoteDevicePairing, RemoteDevicePairing.remote_device_id == RemoteDevice.id)
        .where(RemoteDevicePairing.setup_id == setup_id, RemoteDevicePairing.removed_at.is_not(None),
               RemoteDevicePairing.removal_acked_at.is_(None))
        .order_by(RemoteDevicePairing.removed_at)
    )).scalars().all())


# ── a pairing offer (story #4531 · contract v1.10 §10 ⑤) ─────────────────────────────────────────────────────────────────────

PAIRING_OFFER_TTL = timedelta(minutes=5)  # the QR's own window — an offer further out is not one the desktop opened
_MAC = r"^[A-Za-z0-9_-]{43}$"  # HMAC-SHA256 · 32 bytes · base64url, no padding


class PairingOffer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    setup_id: uuid.UUID
    offer_id: uuid.UUID
    phone_key_id: uuid.UUID
    label: str = Field(min_length=1, max_length=64)  # v1.11: inside the MAC
    expires_at: AwareDatetime
    mac: str = Field(pattern=_MAC)


class PairingReveal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reveal: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")  # 32 bytes · base64url, no padding


async def pairing_target_org(db: AsyncSession, *, user_id: uuid.UUID, setup_id: uuid.UUID) -> uuid.UUID | None:
    """story 4695 — which organization is the computer of this QR in, for a person who is a member of THAT organization? The phone's
    session may be on another org of the same account (the page sits outside the shell, so no org header is carried and the login's
    default org rules): the offer must go to the QR's org. Only a member of the computer's org gets the answer (the same «one answer»
    as the offer itself for anyone else — a live, exchanged computer; nothing is said about computers of organizations they are not in)."""
    from app.models.project import OrgMember

    return (await db.execute(
        select(DesktopSetup.org_id)
        .join(OrgMember, (OrgMember.org_id == DesktopSetup.org_id) & (OrgMember.user_id == user_id) & OrgMember.deleted_at.is_(None))
        .where(DesktopSetup.id == setup_id, DesktopSetup.revoked_at.is_(None), DesktopSetup.exchanged_at.is_not(None))
    )).scalars().first()


async def _log_setup_not_found(db: AsyncSession, *, member_id: uuid.UUID, org_id: uuid.UUID, setup_id: uuid.UUID) -> None:
    """story 4695 — the phone is told ONE thing for four causes (as the device-token code: nothing says which computers exist), so the
    server's own record is where they are told apart: no such computer · it is another organization's than the session's (and whether the
    caller is a member of THAT organization — the multi-org account whose session org is not the QR's) · disconnected · never exchanged.
    Words only — no id, no name, no value. A failing log never changes the answer."""
    try:
        from app.models.member import Member
        from app.models.project import OrgMember

        row = (await db.execute(
            select(DesktopSetup.org_id, DesktopSetup.revoked_at, DesktopSetup.exchanged_at).where(DesktopSetup.id == setup_id)
        )).first()
        if row is None:
            reason, caller_in_setup_org = "no_such_computer", None
        elif row.org_id != org_id:
            user_id = (await db.execute(select(Member.user_id).where(Member.id == member_id))).scalar_one_or_none()
            member_there = None if user_id is None else (await db.execute(
                select(OrgMember.id).where(OrgMember.org_id == row.org_id, OrgMember.user_id == user_id, OrgMember.deleted_at.is_(None))
            )).first() is not None
            reason, caller_in_setup_org = "computer_of_another_org", member_there
        elif row.revoked_at is not None:
            reason, caller_in_setup_org = "computer_disconnected", None
        else:
            reason, caller_in_setup_org = "computer_not_exchanged", None
        logger.info("pairing offer refused as setup_not_found: reason=%s caller_in_computers_org=%s", reason, caller_in_setup_org)
    except Exception as exc:  # noqa: BLE001 — a record that cannot be written is not a reason to change what the phone is told
        # the kind of failure only: a traceback or a message of a failed query carries its parameters (the setup · org ids)
        logger.warning("pairing offer refused as setup_not_found: reason could not be read (%s)", type(exc).__name__)


async def offer_pairing(db: AsyncSession, *, member_id: uuid.UUID, org_id: uuid.UUID, body: PairingOffer) -> RemoteDevicePairingOffer:
    """The phone scanned a desktop's QR: carry its registered key down to that desktop with the MAC the phone made from the QR's
    secret. The server never sees that secret, so it can neither make nor check the MAC — a key it swapped would not match it on
    the daemon. Only the key's owner, in their own session, may offer it."""
    from app.services import remote_control

    phone = (await db.execute(
        select(RemoteDevice).where(RemoteDevice.id == body.phone_key_id, RemoteDevice.member_id == member_id,
                                   RemoteDevice.revoked_at.is_(None))
    )).scalar_one_or_none()
    if phone is None:
        raise DesktopRelayError(404, "phone_key_not_found", "no such phone key of yours")
    # one answer for «not there · another org's · disconnected · not exchanged» (as the device-token code · PO 08:36Z)
    setup = (await db.execute(
        select(DesktopSetup).where(DesktopSetup.id == body.setup_id, DesktopSetup.org_id == org_id,
                                   DesktopSetup.revoked_at.is_(None), DesktopSetup.exchanged_at.is_not(None))
    )).scalar_one_or_none()
    if setup is None:
        await _log_setup_not_found(db, member_id=member_id, org_id=org_id, setup_id=body.setup_id)
        raise DesktopRelayError(404, "setup_not_found", "no such computer")
    # story 4972 (PO 11-16 · 내림 막기): a computer that registered an offer on the new procedure is on it for good — the old six-digit offer is refused for it (no downgrade)
    from app.services import pairing_sessions

    await pairing_sessions.lock_setup(db, setup.id)  # against a registration being made at the same moment
    if await pairing_sessions.has_session(db, setup.id):
        raise DesktopRelayError(409, "pairing_protocol_mismatch", "this computer pairs the new way")
    if not await remote_control.is_enabled(db, org_id):
        raise DesktopRelayError(409, remote_control.OFF_CODE, "remote control is off for this organization")
    now = _now()
    if not (now < body.expires_at <= now + PAIRING_OFFER_TTL + timedelta(seconds=5)):  # 5 s for the two clocks
        raise DesktopRelayError(422, "invalid_expiry", "the offer has expired or reaches beyond its window")
    if setup.id not in await _reachable(db, {setup.id}, now):
        raise DesktopRelayError(409, "device_unreachable", "that computer has not been heard from")
    existing = (await db.execute(
        select(RemoteDevicePairingOffer).where(RemoteDevicePairingOffer.setup_id == setup.id,
                                               RemoteDevicePairingOffer.offer_id == body.offer_id)
    )).scalar_one_or_none()
    if existing is not None:
        # the same phone sending the same offer again: the same row · another key or MAC for an offer already answered: no
        if existing.remote_device_id == phone.id and existing.mac == body.mac and existing.label == body.label:
            return existing
        raise DesktopRelayError(409, "offer_used", "this pairing code was already answered")
    row = RemoteDevicePairingOffer(id=uuid.uuid4(), setup_id=setup.id, offer_id=body.offer_id, remote_device_id=phone.id,
                                   offered_by=member_id, label=body.label, mac=body.mac, expires_at=body.expires_at)
    db.add(row)
    try:
        await db.flush()
    except IntegrityError:
        raise DesktopRelayError(409, "offer_used", "this pairing code was already answered") from None
    _wake_device_after_commit(db, setup.id)
    return row


async def offers_to_send(db: AsyncSession, setup_id: uuid.UUID) -> list[dict]:
    """Offers for this device not yet past their window — sent on every connection until then (the daemon keeps the offers it
    opened and drops any other). `label` and `expires_at` are outside the MAC: shown, never trusted (the daemon goes by the
    window of the offer it opened)."""
    from app.services import pairing_sessions

    if await pairing_sessions.has_session(db, setup_id):  # story 4972 (PO 11-16): a computer on the new procedure is sent no old-style offer — one made before its registration included
        return []
    now = _now()
    rows = (await db.execute(
        select(RemoteDevicePairingOffer, RemoteDevice)
        .join(RemoteDevice, RemoteDevice.id == RemoteDevicePairingOffer.remote_device_id)
        .where(RemoteDevicePairingOffer.setup_id == setup_id, RemoteDevicePairingOffer.expires_at > now,
               RemoteDevice.revoked_at.is_(None))
        .order_by(RemoteDevicePairingOffer.created_at)
    )).all()
    return [{"offer_id": str(o.offer_id), "phone_key_id": str(d.id), "public_key": d.public_key, "label": o.label,
             "mac": o.mac, "expires_at": o.expires_at.isoformat()} for o, d in rows]


async def reveal_pairing(db: AsyncSession, setup: DesktopSetup, offer_id: uuid.UUID, body: PairingReveal) -> None:
    """v1.11 — the desktop's random value for this pairing's number, drawn after the offer's MAC bound the key; kept for the phone
    that sent the offer. Once: the same value again is fine, another is refused (the number the person compares must not move)."""
    from app.services import pairing_sessions

    await pairing_sessions.lock_setup(db, setup.id)  # against a registration being made at the same moment
    if await pairing_sessions.has_session(db, setup.id):  # story 4972: an old-style offer is not carried on for a computer on the new procedure
        raise DesktopRelayError(409, "pairing_protocol_mismatch", "this computer pairs the new way")
    row = (await db.execute(
        select(RemoteDevicePairingOffer).where(RemoteDevicePairingOffer.setup_id == setup.id, RemoteDevicePairingOffer.offer_id == offer_id)
        .with_for_update()
    )).scalar_one_or_none()
    if row is None:
        raise DesktopRelayError(404, "offer_not_found", "no such pairing offer for this device")
    if row.expires_at <= _now():
        raise DesktopRelayError(410, "offer_expired", "the pairing offer has expired")
    if row.reveal is not None:
        if row.reveal != body.reveal:
            raise DesktopRelayError(409, "already_revealed", "this pairing offer was revealed with another value")
        return
    row.reveal, row.revealed_at = body.reveal, _now()
    await db.flush()


async def pairing_offer_state(db: AsyncSession, *, member_id: uuid.UUID, org_id: uuid.UUID, setup_id: uuid.UUID, offer_id: uuid.UUID) -> dict:
    """v1.11 — what the phone that sent the offer waits for: the desktop's value (then it shows the same pairing number) · the
    window over. Only the person who sent it — anyone else gets the same «not found»."""
    row = (await db.execute(
        select(RemoteDevicePairingOffer).join(DesktopSetup, DesktopSetup.id == RemoteDevicePairingOffer.setup_id)
        .where(RemoteDevicePairingOffer.setup_id == setup_id, RemoteDevicePairingOffer.offer_id == offer_id,
               RemoteDevicePairingOffer.offered_by == member_id, DesktopSetup.org_id == org_id)
    )).scalar_one_or_none()
    if row is None:
        raise DesktopRelayError(404, "offer_not_found", "no such pairing offer of yours")
    if row.reveal is not None:
        return {"state": "revealed", "reveal": row.reveal}
    return {"state": "expired" if row.expires_at <= _now() else "sent", "reveal": None}


def _wake_device_after_commit(db: AsyncSession, setup_id: uuid.UUID) -> None:
    from app.services.desktop_relay import _schedule_wake_after_commit

    _schedule_wake_after_commit(db, setup_id, 0)


# ── who receives a request ────────────────────────────────────────────────────────────────────────────────────────────────


async def _chain(db: AsyncSession, setup: DesktopSetup, agent_member_id: uuid.UUID) -> list[uuid.UUID]:
    from app.models.hitl_config import OrgGatePolicy
    from app.models.member import Member

    chain: list[uuid.UUID | None] = []
    members = setup.members or []
    agent_at = max((i for i, m in enumerate(members) if m.get("member_id") == str(agent_member_id)), default=None)
    if agent_at is not None:  # ① the next human stage after the agent's, when the recipe has one
        chain.append(next((_uuid(m.get("member_id")) for m in members[agent_at + 1:] if m.get("kind") == "human"), None))
    chain.append((await db.execute(
        select(OrgGatePolicy.recipe_gate_default_approver_member_id).where(OrgGatePolicy.org_id == setup.org_id)
    )).scalar_one_or_none())
    if setup.confirmed_by is not None:
        chain.append((await db.execute(
            select(Member.id).where(Member.org_id == setup.org_id, Member.user_id == setup.confirmed_by, Member.type == "human",
                                    Member.deleted_at.is_(None))
        )).scalar_one_or_none())
    ids = list(dict.fromkeys(m for m in chain if m is not None))
    if not ids:
        return []
    live = set((await db.execute(
        select(Member.id).where(Member.id.in_(ids), Member.org_id == setup.org_id, Member.type == "human",
                                Member.is_active.is_(True), Member.deleted_at.is_(None))
    )).scalars().all())
    return [m for m in ids if m in live]


async def _paired_members(db: AsyncSession, setup_id: uuid.UUID, member_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    if not member_ids:
        return set()
    return set((await db.execute(
        select(RemoteDevice.member_id).join(RemoteDevicePairing, RemoteDevicePairing.remote_device_id == RemoteDevice.id)
        .where(RemoteDevicePairing.setup_id == setup_id, RemoteDevicePairing.removed_at.is_(None),
               RemoteDevice.revoked_at.is_(None), RemoteDevice.member_id.in_(member_ids))
    )).scalars().all())


async def resolve_recipient(db: AsyncSession, setup: DesktopSetup, agent_member_id: uuid.UUID) -> tuple[uuid.UUID | None, str]:
    chain = await _chain(db, setup, agent_member_id)
    paired = await _paired_members(db, setup.id, chain)
    for m in chain:
        if m in paired:
            return m, "paired"
    return (chain[0] if chain else None), "no_paired_phone"


# ── who may READ a card: the receiver's phones (story 5025 · B1 · contract v1.2 §2.1 · §2.3 · §4) ─────────────────────────────────────────────────────


async def target_phones(db: AsyncSession, setup: DesktopSetup, recipient: uuid.UUID | None) -> set[uuid.UUID]:
    """The phone keys (`remote_devices.id` — what a sealed envelope names in `to`) a card of this setup may be sealed to: the ACTIVE pins of the card's one receiver.
    §4: a key that has not proved it holds its private key (`pop_verified_at` NULL — 5027) vouches for nothing once PEOPLE are mixed on the computer: with pins of more than one person on this setup, only a proved key is a target;
    with the pins of ONE person only there is no cross-person threat and an older app's unproved key stays a target (C1 — the setup of one person keeps working). A pin the server has no key for (never registered) is not a person
    and never a target — it is not in these rows at all."""
    if recipient is None:
        return set()
    rows = (await db.execute(
        select(RemoteDevice.id, RemoteDevice.member_id, RemoteDevice.pop_verified_at).join(RemoteDevicePairing, RemoteDevicePairing.remote_device_id == RemoteDevice.id)
        .where(RemoteDevicePairing.setup_id == setup.id, RemoteDevicePairing.removed_at.is_(None), RemoteDevice.revoked_at.is_(None),
               RemoteDevice.org_id == setup.org_id)  # (codex: a key that moved to another organization by a proof-based reclaim keeps its pairing row until the next snapshot — it is not this organization's person and must not make the computer «mixed»)
    )).all()
    mixed = len({r.member_id for r in rows}) > 1
    return {r.id for r in rows if r.member_id == recipient and (r.pop_verified_at is not None or not mixed)}


class SealTargetsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    agent_member_id: uuid.UUID
    # the phone key ids the host pinned (at most as many as a setup can list); words, not uuids — a name that is none of the server's keys simply is not chosen
    phones: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(max_length=16)
    nonce: str = Field(min_length=8, max_length=128)


async def seal_targets(db: AsyncSession, setup: DesktopSetup, body: SealTargetsRequest) -> dict:
    """«Which of the phones I pinned may read THIS agent's cards?» — the host knows keys, the server knows people. The receiver is chosen by the SAME function that serves the card (`resolve_recipient`), so what is sealed and what is
    listed cannot disagree; the answer is the host's own names, a subset of what it sent, in the order it sent them, with its value given back. No card is named and nothing is stored."""
    _check_agent(setup, body.agent_member_id)
    recipient, reason = await resolve_recipient(db, setup, body.agent_member_id)
    targets = {str(i) for i in await target_phones(db, setup, recipient)}
    chosen = [p for p in dict.fromkeys(body.phones) if p.lower() in targets]
    return {"seal_to": chosen, "nonce": body.nonce, "reason": reason, "server_time": _now().isoformat()}


def _uuid(value) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value)) if value else None
    except ValueError:
        return None


# ── ① the daemon reports · withdraws ─────────────────────────────────────────────────────────────────────────────────────


# story 4949 — the preview of a file tool's input (Write · Edit · MultiEdit). The Mac masks it (the 4938 free-text rules) and cuts it; these are the
# server's own limits (the same numbers as the daemon's) — a body over them is refused (422), never trimmed here
PREVIEW_LINE_MAX = 120
PREVIEW_REMOVED_MAX = 10
PREVIEW_ADDED_MAX = 12
PREVIEW_BLOCKS_MAX = 3
PREVIEW_CHARS_MAX = 2400
PREVIEW_COUNT_MAX = 10_000_000
# the tools whose input a preview may be made from, and the kind each is
PREVIEW_TOOL_OP = {"Write": "write", "Edit": "edit", "MultiEdit": "edit"}


# a preview line is plain text on one line: no control character (C0 · DEL · C1 — a line break, ESC, NUL included), no bidi control (U+200E/F · 061C · 202A–202E · 2066–2069 — an override can make
# later text read as if it belonged to another row: Trojan Source), no zero-width character (U+200B–200D · FEFF) and no line/paragraph separator (U+2028/2029). A conforming host replaces them (security lens, 4949)
_LINE_CHARS_REFUSED = re.compile("[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]")


def _u16(text: str) -> int:
    """JavaScript's `.length` of the text — UTF-16 code units. The Mac cuts by it; Python's `len` counts code points, so 120 emoji would be 120 here and 240 there (codex 4949)."""
    return len(text.encode("utf-16-le")) // 2


class PreviewBlock(BaseModel):
    """One edit shown: the lines taken out and the lines put in, and how many more of each were left out (counted, never guessed)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    removed: list[Annotated[str, Field(max_length=PREVIEW_LINE_MAX)]] = Field(default_factory=list, max_length=PREVIEW_REMOVED_MAX)
    added: list[Annotated[str, Field(max_length=PREVIEW_LINE_MAX)]] = Field(default_factory=list, max_length=PREVIEW_ADDED_MAX)
    removed_more: int = Field(default=0, ge=0, le=PREVIEW_COUNT_MAX)
    added_more: int = Field(default=0, ge=0, le=PREVIEW_COUNT_MAX)

    @model_validator(mode="after")
    def _something_to_show(self) -> "PreviewBlock":
        # a block that carries no line and no count is nothing (a body that draws as an empty preview — codex 4949)
        if not (self.removed or self.added or self.removed_more or self.added_more):
            raise ValueError("a preview block carries a line or a count")
        return self

    @field_validator("removed", "added")
    @classmethod
    def _one_line_each(cls, lines: list[str]) -> list[str]:
        # a «line» is one line: the Mac splits on line breaks, and a string that carries one would draw as several rows (codex 4949)
        if any(_LINE_CHARS_REFUSED.search(line) for line in lines):
            raise ValueError("a preview line is plain text: no control, bidi, zero-width or line-separator character")
        if any(_u16(line) > PREVIEW_LINE_MAX for line in lines):
            raise ValueError(f"a preview line is at most {PREVIEW_LINE_MAX} characters (UTF-16 units, as the Mac counts)")
        return lines


class PermissionPreview(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    op: Literal["write", "edit"]
    blocks: list[PreviewBlock] = Field(default_factory=list, max_length=PREVIEW_BLOCKS_MAX)
    blocks_more: int = Field(default=0, ge=0, le=PREVIEW_COUNT_MAX)
    replace_all: bool = False
    # a file that looks like a secrets file: its content is not sent at all — only that it was left out
    withheld: Literal["sensitive_path"] | None = None

    @model_validator(mode="after")
    def _shape(self) -> "PermissionPreview":
        if self.withheld is not None and (self.blocks or self.blocks_more or self.replace_all):
            raise ValueError("a withheld preview carries no lines")
        if self.op == "write" and self.withheld is None and len(self.blocks) != 1:
            raise ValueError("a write has one block of added lines")
        if self.op == "write" and (len(self.blocks) > 1 or any(b.removed or b.removed_more for b in self.blocks) or self.blocks_more or self.replace_all):
            raise ValueError("a write has one block of added lines only")
        if self.op == "edit" and self.withheld is None and not self.blocks:
            raise ValueError("an edit shows at least one block")
        chars = sum(_u16(line) for b in self.blocks for line in (*b.removed, *b.added))
        if chars > PREVIEW_CHARS_MAX:
            raise ValueError(f"a preview carries at most {PREVIEW_CHARS_MAX} characters")
        return self


class PermissionRequestReport(BaseModel):
    """What a person sees — a masked, cut summary; no raw input, no full path, no key (extra fields → 422)."""

    model_config = ConfigDict(extra="forbid")

    request_id: uuid.UUID
    session_key: str = Field(pattern=SESSION_KEY_PATTERN)
    agent_member_id: uuid.UUID
    runtime: DesktopRuntimeId
    tool: str | None = Field(default=None, pattern=_TOOL_PATTERN)
    summary: str | None = Field(default=None, min_length=1, max_length=200)
    masked: bool = False
    truncated: bool = False
    workdir: str | None = Field(default=None, max_length=200)
    # story 4949: only on an answerable request (a terminal-only one has nothing to sign and nothing to look at before pressing)
    preview: PermissionPreview | None = None
    input_hash: str | None = Field(default=None, pattern=_HASH_PATTERN)
    expires_at: AwareDatetime
    # story #4590 (Mirko's contract v1.14 ①): a question only that computer's terminal can answer — nothing to sign, so no hash;
    # its tool and summary only when the daemon read them. Every other report keeps all three, as before.
    terminal_only: bool = False
    # story 4972: the words (tool · summary · folder · preview) as ONE sealed envelope (kind `approval_card`) the server cannot open — in place of those four fields, never beside them
    envelope: dict | None = None

    @field_validator("envelope")
    @classmethod
    def _envelope_shape(cls, env: dict | None) -> dict | None:
        return None if env is None else check_envelope(env, kind="approval_card")

    @model_validator(mode="after")
    def _fields_for_its_kind(self) -> "PermissionRequestReport":
        if self.envelope is not None:
            # story 4972: sealed, the words are in the envelope and nowhere else — a request that also carries them as text would put them on the server
            if any(v is not None for v in (self.tool, self.summary, self.workdir, self.preview)):
                raise ValueError("a request with an envelope carries no tool · summary · workdir · preview as text")
            if self.terminal_only:
                # a sealed terminal-only question: words to read, nothing to sign (so no hash — as a plain one)
                if self.input_hash is not None:
                    raise ValueError("a terminal-only request carries no input_hash (nothing is signed)")
            elif self.input_hash is None:
                raise ValueError("input_hash is required unless the request is terminal_only")
            return self
        if self.terminal_only:
            if self.input_hash is not None:
                raise ValueError("a terminal-only request carries no input_hash (nothing is signed)")
            if self.preview is not None:
                raise ValueError("a terminal-only request carries no preview (nothing is pressed on a phone)")
        elif self.tool is None or self.summary is None or self.input_hash is None:
            raise ValueError("tool, summary and input_hash are required unless the request is terminal_only")
        if self.preview is not None and (self.runtime != "claude" or PREVIEW_TOOL_OP.get(self.tool or "") != self.preview.op):
            # the preview of a FILE tool only (Claude Write · Edit · MultiEdit) and the right kind of it — a Bash command's text has its own masking path (the summary)
            raise ValueError("a preview belongs to a Claude Write · Edit · MultiEdit request, as «write» / «edit»")
        return self


def _plain_words(body: "PermissionRequestReport") -> bool:
    """A request that carries any of its words as text (tool · summary · workdir · preview) — the words the server may not read once a computer has sealed."""
    return any(v is not None for v in (body.tool, body.summary, body.workdir, body.preview))


def _network_first_stage(body: "PermissionRequestReport") -> bool:
    """The one plain request a sealing computer still sends (contract §3 · AC3 exception): Claude's sandbox network question at its FIRST stage — the fixed word `network` and nothing else
    (the server needs its tool name to run the second step). Every field is pinned: a different word, a detail, a folder, a preview, a mask or a cut mark → not this question."""
    return (
        body.runtime == "claude" and body.tool == SANDBOX_NET_TOOL and body.summary == "network" and body.masked is False and body.truncated is False
        and body.terminal_only is False and body.workdir is None and body.preview is None and body.input_hash is not None and body.envelope is None
    )


async def _sealed_mark(db: AsyncSession, setup: DesktopSetup) -> bool:
    """Has this computer sealed a card before? — its own mark, or the mark of any setup of the same Mac in the same organization (`org_id + machine_key` — revoked ones included: a replaced
    setup keeps its mark, so a new setup_id does not open a plaintext window). A setup with no `machine_key` (an app that sent no device id) reads its own mark only."""
    same_mac = [DesktopSetup.id == setup.id] + ([DesktopSetup.machine_key == setup.machine_key] if setup.machine_key is not None else [])
    return bool((await db.execute(
        select(exists().where(DesktopSetup.org_id == setup.org_id, DesktopSetup.sealed_cards_at.is_not(None), or_(*same_mac)))
    )).scalar())


async def _lock_machine(db: AsyncSession, setup: DesktopSetup) -> None:
    """Serialize everything that reads or stands the sealed mark for ONE Mac: the mark is shared by `org_id + machine_key` (a sibling lane · a replaced setup), so the lock is on EVERY setup row of that machine — always taken in the same order (by id),
    so two siblings cannot wait for each other. (codex AC3 ① high: locking only this setup let setup A read «no mark» while sibling B committed its first sealed card — A's plaintext card then landed after the mark.) A setup with no machine key locks itself."""
    # (lens 5848 · low) the lock covers the LIVE siblings and this setup only: a revoked setup cannot report a card (its token is gone), so there is nothing to wait for — and a Mac that is installed again and again would otherwise pile up
    # revoked rows that every card then locks. The mark is still READ across revoked setups (`_sealed_mark`).
    live_siblings = [and_(DesktopSetup.machine_key == setup.machine_key, DesktopSetup.revoked_at.is_(None))] if setup.machine_key is not None else []
    await db.execute(select(DesktopSetup.id).where(DesktopSetup.org_id == setup.org_id, or_(DesktopSetup.id == setup.id, *live_siblings)).order_by(DesktopSetup.id).with_for_update())


async def _stand_sealed_mark(db: AsyncSession, setup: DesktopSetup, envelope: dict) -> None:
    """The mark stands with a freshly committed sealed card whose receivers ALL are active pins of this computer (the server cannot check a signature — it does not know the computer's identity key —
    so a form-only envelope naming unknown receivers does not close the plaintext road). The server's own now(), first one kept (COALESCE), in the card's transaction (a roll-back takes both)."""
    to = {str(t) for t in envelope["to"]}
    active = {str(i) for i in (await db.execute(
        select(RemoteDevicePairing.remote_device_id).join(RemoteDevice, RemoteDevice.id == RemoteDevicePairing.remote_device_id).where(
            RemoteDevicePairing.setup_id == setup.id, RemoteDevicePairing.removed_at.is_(None), RemoteDevice.revoked_at.is_(None),
        )
    )).scalars()}
    if to and to <= active:
        await db.execute(update(DesktopSetup).where(DesktopSetup.id == setup.id).values(sealed_cards_at=func.coalesce(DesktopSetup.sealed_cards_at, func.now())))


async def report_request(db: AsyncSession, setup: DesktopSetup, body: PermissionRequestReport) -> tuple[AgentPermissionRequest, bool]:
    _check_agent(setup, body.agent_member_id)
    now = _now()
    if not now < body.expires_at <= now + MAX_WINDOW:
        raise DesktopRelayError(422, "invalid_expiry", "expires_at must be in the next 3600 seconds")
    # LOCK ORDER (lens 5848 · codex deltas): the setup rows FIRST (the order an organization's delete takes: setup → its requests by cascade), and the purge below takes NO wait on a request row somebody else holds
    # (`SKIP LOCKED`) — so this report never waits for a request row while it holds the setup rows. `answer_request` takes request → setup; with this report waiting for no request row, the two cannot wait for each other.
    await _lock_machine(db, setup)
    # story 4949: a preview is kept while its question waits and no longer — a request of this computer whose window passed without an
    # answer or a withdrawal (the computer went quiet) lets go of its lines here, on the next report — an idempotent retry of an existing request included (so before that early return)
    await purge_open_cards(db, now=now, setup_id=setup.id)  # story 4972: the one purge (words · hash · state) — the minute job runs the same for every computer
    # (codex delta on lens 5848 · medium) a request that authenticated BEFORE its setup was revoked reaches this point after the revocation: under the lock the setup is read again — a revoked one takes no card (it is outside every live sibling's lock set, so a
    # card of it could stand a mark a new setup of the same Mac never read). The token check is a read without a lock; this is the fence.
    if (await db.execute(select(DesktopSetup.revoked_at).where(DesktopSetup.id == setup.id))).scalar_one_or_none() is not None:
        raise DesktopRelayError(401, "DEVICE_TOKEN_INVALID", "a valid device token is required")
    # story 4972 (AC3 ①): a computer that has sealed a card before takes no PLAINTEXT card — and the decision is made under the setup's lock (taken above), the same lock a sealed card takes to stand the mark (a card and a plaintext one at the
    # same moment: either order, no plaintext card is made AFTER the mark). The answer is ALWAYS 422, a re-send of a plaintext body included (no branch that tells the first from the second). No `detail`: not a word of the body comes back.
    if _plain_words(body) and not _network_first_stage(body) and await _sealed_mark(db, setup):
        raise DesktopRelayError(422, "sealed_required", "this computer sends sealed cards")
    q = select(AgentPermissionRequest).where(
        AgentPermissionRequest.setup_id == setup.id, AgentPermissionRequest.request_id == body.request_id,
    )
    existing = (await db.execute(q)).scalar_one_or_none()
    if existing is not None:
        return existing, False
    # story 4972 (AC3 ① · lens push landing): the open questions the server keeps for ONE computer — one device token cannot push the real ones out of every list; past the limit the card is refused (a fixed word — no count, no id)
    open_now = (await db.execute(
        select(func.count()).select_from(AgentPermissionRequest).where(
            AgentPermissionRequest.setup_id == setup.id, AgentPermissionRequest.state == "pending", AgentPermissionRequest.expires_at > now,
        )
    )).scalar_one()
    if open_now >= OPEN_LIMIT:
        raise DesktopRelayError(422, "open_limit", "this computer has the most open questions the server keeps")
    session = (await db.execute(
        select(DesktopSession.agent_member_id).where(DesktopSession.setup_id == setup.id, DesktopSession.session_key == body.session_key)
    )).scalar_one_or_none()
    if session is None:
        raise DesktopRelayError(422, "unknown_session", "no such session on this device")
    if session != body.agent_member_id:
        # Qadir · PO 16:17Z — another agent of the same device must not stand in for the session's own: its approval chain
        # would choose the recipient and its name would go on the bell
        raise DesktopRelayError(422, "session_agent_mismatch", "the session belongs to another agent of this device")
    if body.envelope is not None:
        # story 4972: the header the host sealed must be about THIS request (a server cannot read it, but it can see that it is not a copy of another's)
        e = body.envelope
        if e["setup_id"] != str(setup.id) or e["session_key"] != body.session_key or e["command_id"] != str(body.request_id) \
                or abs(e["expires_at"] - int(body.expires_at.timestamp() * 1000)) > 1000:
            raise DesktopRelayError(422, "envelope_header_mismatch", "the envelope's header is not this request's")
    recipient, reason = await resolve_recipient(db, setup, body.agent_member_id)
    # the mark is READ HERE, under the machine lock, from the database (codex: the `setup` object was loaded before the lock — a pin report that stood the mark in between would not show in it, and the card would slip through unchecked)
    mark = (await db.execute(select(DesktopSetup.seal_to_v1_at).where(DesktopSetup.id == setup.id))).scalar_one_or_none()
    if body.envelope is not None and mark is not None:
        # story 5025 (B1 · F6 · contract §2.3): a setup that has said `seal_to_v1` seals only to the receiver's phones — the envelope's `to` must be a non-empty subset of them. The server cannot read the card, but it can read WHO it is sealed to;
        # a host that sealed wider (a bug · an older build joined later · a copy of another person's) is refused here, before the card exists. (An envelope's receivers are named in its header — `check_envelope` made it whole already)
        to = {str(t).lower() for t in body.envelope["to"]}
        allowed = {str(i) for i in await target_phones(db, setup, recipient)}
        if not to or not to <= allowed:
            raise DesktopRelayError(422, "envelope_receivers_mismatch", "the envelope names a receiver this card may not go to")
    row = AgentPermissionRequest(
        id=uuid.uuid4(), setup_id=setup.id, request_id=body.request_id, session_key=body.session_key,
        agent_member_id=body.agent_member_id, runtime=body.runtime, tool=body.tool, summary=body.summary, masked=body.masked,
        truncated=body.truncated, workdir=body.workdir, input_hash=body.input_hash, expires_at=body.expires_at, state="pending",
        preview=body.preview.model_dump() if body.preview is not None else None, envelope=body.envelope, sealed=body.envelope is not None,
        recipient_member_id=recipient, recipient_reason=reason, terminal_only=body.terminal_only,
    )
    try:
        async with db.begin_nested():  # the same request twice at once: one row, the other reads it
            db.add(row)
    except IntegrityError:
        return (await db.execute(q)).scalar_one(), False
    if body.envelope is not None:
        await _stand_sealed_mark(db, setup, body.envelope)  # (same transaction: the router commits once, at the end)
    # story #4590 (Yuna §3): a terminal-only question sends no notice — the notice is the phone's push, and a push calls a person to
    # something they cannot do there; the card is on the approvals list (its count), the one at that computer sees the board
    if recipient is not None and not row.terminal_only:
        await _send_permission_notice(db, setup, row, recipient)
    return row, True


async def _send_permission_notice(db: AsyncSession, setup: DesktopSetup, row: AgentPermissionRequest, recipient: uuid.UUID) -> None:
    """The recipient's bell line (and the phone push channel every notice takes): an agent waits at a prompt with a window, so
    not knowing until the inbox is opened leaves it standing (PO 14:28Z). The words are the spec's (명세 B-2 · 폰 알림) — the
    agent and «an approval is waiting» only (story 4972, 선생님: not even the tool — it is inside the card): no summary, no working folder, no command (a lock screen · a notice history keeps them). Sent once,
    with the row (the same request_id again finds the row and sends nothing). To the chain's head too when no phone is paired —
    the look-only card is theirs."""
    from app.models.member import Member
    from app.services.i18n_catalog import t
    from app.services.notification_dispatch import dispatch_notification
    from app.services.org_locale import resolve_org_locale

    # the words in the org's language from the shared catalog (the push and a notice history read the server's title; the web
    # bell builds its own line from the type)
    locale = await resolve_org_locale(db, setup.org_id)
    agent_name = (await db.execute(select(Member.name).where(Member.id == row.agent_member_id))).scalar_one_or_none() or ""
    # story 4542: the computer once (its exact tail only) · the tool by the one naming rule (app/services/tool-names.json)
    from app.services.tool_names import agent_on_device

    who = agent_on_device(agent_name, setup.device_name) if agent_name else ""
    title = t("agent_permission.notice_title", locale, agent=who) if who else t("agent_permission.notice_title_bare", locale)
    await dispatch_notification(
        db, org_id=setup.org_id, event_type="agent.permission_request", target_member_ids=[recipient],
        title=title, body=t("agent_permission.notice_body", locale),
        reference_type="agent_permission_request", reference_id=row.id, source_project_id=setup.project_id,
        event={"payload": {"agent_name": agent_name}},
    )


class Withdrawal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # story #4590 (Mirko ②): `terminal_only` — the question the phone could answer became one only the terminal can; the daemon withdraws
    # the answerable row so and reports a new terminal-only one (a row never turns from answerable to not: the signing path is untouched)
    reason: Literal["answered_locally", "session_ended", "expired", "host_unread", "terminal_only"]


# story #4612 (PO 23:36Z · after 4607): a request's later change — answered · withdrawn · rejected by the daemon · back to pending
# for its second answer — told to the one person whose list shows it (`list_for_member`: recipient_member_id only), so a card left
# open on another screen leaves at once instead of at its next 15 s read. A transient SSE frame (no Event row — nothing for the
# bell), carrying only which request and its state (the 4533 rule: no summary · tool · folder), sent after the outer commit
# (`schedule_after_commit` — a rolled-back change sends nothing).
PERMISSION_CHANGED_EVENT = "agent.permission_request.changed"


def _schedule_changed(db: AsyncSession, request_id: uuid.UUID, recipient: uuid.UUID | None, state: str) -> None:
    if recipient is None:
        return
    import functools

    from app.services.after_commit import schedule_after_commit

    payload = {"event_type": PERMISSION_CHANGED_EVENT, "request_id": str(request_id), "state": state}
    schedule_after_commit(db, [functools.partial(_fire_changed, str(recipient), payload)])


def _fire_changed(member_id: str, payload: dict) -> None:
    from app.routers.events import _push_to_agent

    _push_to_agent(member_id, dict(payload))  # no event_id → the transient path (its own id · the reconnect replay buffer)


async def withdraw_request(db: AsyncSession, setup: DesktopSetup, request_id: uuid.UUID, body: Withdrawal) -> AgentPermissionRequest:
    row = (await db.execute(
        select(AgentPermissionRequest).where(AgentPermissionRequest.setup_id == setup.id, AgentPermissionRequest.request_id == request_id)
        .with_for_update()
    )).scalar_one_or_none()
    if row is None:
        raise DesktopRelayError(404, "request_not_found", "no such permission request on this device")
    if body.reason == "host_unread":
        # story #4580 AC2 F2: only a network question answered «allow…» at its first stage — the daemon pressed Esc and found no host
        # it may trust in Claude's own text; the request ends with nothing allowed (Yuna 2-7)
        if row.runtime != "claude" or row.tool != SANDBOX_NET_TOOL or row.stage != "ask" or row.state != "answered" or row.decision != "allow":
            raise DesktopRelayError(409, "not_allowed_yet", "only a network question answered «allow…» can end with its host unread")
        row.state, row.result_code, row.preview, row.envelope = "withdrawn", "host_unread", None, None
        if row.sealed:
            row.input_hash = None
        await db.flush()
        _schedule_changed(db, row.request_id, row.recipient_member_id, row.state)  # story #4612
        return row
    if row.state == "pending":
        row.state, row.result_code, row.preview, row.envelope = "withdrawn", body.reason, None, None  # story 4949: the lines go with the question (4972: so does the sealed card)
        _end_words_of(row)  # (and the plain words)
        if row.sealed:
            row.input_hash = None  # the hash of the raw input is the one value derived from the words that would stay: it goes when the question ends (카디르 lens M2)
        await db.flush()
        _schedule_changed(db, row.request_id, row.recipient_member_id, row.state)  # story #4612
    return row


# story 4972 (카디르 lens M1): a card's words are kept for as long as its question waits and not longer — a sealed card is opened by the phone's STATIC key (HPKE AUTH, no
# forward secrecy), so how long the envelope stays is how long a later leak of that key can read it. Three ways a question ends without an answer: its window passes (the
# sweep below, run by the existing minute job `changes-purge`), the computer's last paired phone is taken off (`_end_cards_without_phone`), and a withdrawal / an answer (above).
_OPEN_WORDS = or_(AgentPermissionRequest.envelope.is_not(None), func.jsonb_typeof(AgentPermissionRequest.preview) == "object")


# story 4972 (카디르 5848 알림 · PO 8821): the plaintext words of a plain card — `tool · summary · workdir` — go when the question ends, like the envelope · the preview · the hash do (선생님 11-16:
# the automatic deletion is for the delivery copy only, once the question is over). ONE exception, by shape: the network question's FIXED vocabulary (`tool = SandboxNetwork` of the claude runtime ·
# `summary = network` · no workdir) — no word of the person's, and the same row is opened again for its second (confirm) stage, which the card draws from that tool. (`host` — the address of the confirm stage —
# is not in this change: its result line still names it.)
def _is_net_question():
    # (codex: `tool` is nullable — a terminal-only row may lack it; `NOT (… tool = 'X')` would then be NULL and the row would never match a WHERE) so the comparison is made on COALESCE(tool, ''): always true or false
    # (카디르 5849 lens · low) the exception is for the FIXED vocabulary — the tool name AND `summary = 'network'`: a computer that does not seal yet (an older build) can send a plain card with that tool name and any summary (an address)
    return and_(AgentPermissionRequest.runtime == "claude", func.coalesce(AgentPermissionRequest.tool, "") == SANDBOX_NET_TOOL, func.coalesce(AgentPermissionRequest.summary, "") == "network")


def _ended_words() -> dict:
    """the `values(...)` part that takes a plain card's words with it when its question ends (an UPDATE statement)"""
    return {
        "tool": case((_is_net_question(), AgentPermissionRequest.tool), else_=None),
        "summary": case((_is_net_question(), AgentPermissionRequest.summary), else_=None),
        "workdir": None,
    }


def _end_words_of(row: AgentPermissionRequest) -> None:
    """the same on a row in hand (the answer · the withdrawal)"""
    if not (row.runtime == "claude" and row.tool == SANDBOX_NET_TOOL and row.summary == "network"):
        row.tool, row.summary = None, None
    row.workdir = None


def _holds_plain_words():
    """a row whose plain words are still there: a tool or a summary that is not the network question's fixed vocabulary, or any workdir"""
    return or_(
        AgentPermissionRequest.workdir.is_not(None),
        and_(~_is_net_question(), or_(AgentPermissionRequest.tool.is_not(None), AgentPermissionRequest.summary.is_not(None))),
    )


async def purge_open_cards(db: AsyncSession, *, now: datetime | None = None, setup_id: uuid.UUID | None = None) -> int:
    """(One computer's setup when `setup_id` is given — the report of that computer — else every one: the minute job.) Every pending request whose window has passed and that still holds words (a sealed envelope · the lines of a preview) lets go of them and ends as `expired` —
    without waiting for the computer's next report. A request that holds no words is left as it is (it only SHOWS as expired). → how many ended."""
    now = now or _now()
    scope = [AgentPermissionRequest.setup_id == setup_id] if setup_id is not None else []
    # `SKIP LOCKED`: a request row held by another transaction (an answer landing at the end of its window · an organization's delete) is left for the next report / the minute job — the purge never WAITS on a request row, so a report
    # that holds its computer's setup rows cannot be one side of a deadlock with a path that takes a request row first
    due = (select(AgentPermissionRequest.id)
           .where(AgentPermissionRequest.state == "pending", AgentPermissionRequest.expires_at <= now, or_(_OPEN_WORDS, _holds_plain_words()), *scope)
           .with_for_update(skip_locked=True))
    ended = (await db.execute(
        update(AgentPermissionRequest)
        .where(AgentPermissionRequest.id.in_(due))
        .values(state="expired", result_code="expired", envelope=None, preview=None,
                input_hash=case((AgentPermissionRequest.sealed.is_(True), None), else_=AgentPermissionRequest.input_hash), **_ended_words())
        .returning(AgentPermissionRequest.request_id, AgentPermissionRequest.recipient_member_id)
    )).all()
    for req_id, recipient in ended:
        _schedule_changed(db, req_id, recipient, "expired")
    return len(ended)


async def _end_cards_without_phone(db: AsyncSession, setup_ids: set[uuid.UUID], *, sealed_only: bool = False) -> int:
    """A person's last live pair with this computer was just removed (a pair · the computer's pairs · the whole phone): a pending request of that person that holds words
    can be opened by nobody now — it ends as `withdrawn` (`session_ended`) and the words go. A person with another live phone on the computer keeps their cards.
    `sealed_only` (the minute sweep): only a request that holds an ENVELOPE — a plain text card (a preview) of a person who never paired a phone is not touched (it ends as it always did: a window · an answer · a withdrawal)."""
    if not setup_ids:
        return 0
    has_phone = exists(
        select(1).select_from(RemoteDevicePairing).join(RemoteDevice, RemoteDevice.id == RemoteDevicePairing.remote_device_id)
        .where(RemoteDevicePairing.setup_id == AgentPermissionRequest.setup_id, RemoteDevicePairing.removed_at.is_(None),
               RemoteDevice.member_id == AgentPermissionRequest.recipient_member_id, RemoteDevice.revoked_at.is_(None))
    )
    # (0484 · codex) a plain card with no preview/envelope ends here only for a person who actually LOST a phone on this computer (a pair of theirs is now removed): a look-only card of a person who never paired one
    # (`no_paired_phone`) is not «lost» because somebody else's pair came off the same computer
    lost_a_pair = exists(
        select(1).select_from(RemoteDevicePairing).join(RemoteDevice, RemoteDevice.id == RemoteDevicePairing.remote_device_id)
        .where(RemoteDevicePairing.setup_id == AgentPermissionRequest.setup_id, RemoteDevicePairing.removed_at.is_not(None),
               RemoteDevicePairing.removed_at >= AgentPermissionRequest.created_at,  # (codex 3rd: a loss that came BEFORE the card was made is no reason to end it later — the loss must be one the card lived through)
               RemoteDevice.member_id == AgentPermissionRequest.recipient_member_id)
    )
    # (카디르 5849 lens · medium) `SKIP LOCKED` + update by id, as the purge does: a phone's revocation takes the PHONE row first and then waits here for the request rows; an answer takes the REQUEST row first and then the phone row —
    # waiting for a request row somebody holds closes that circle. A row held right now is being answered (or ended) by someone else; the window ends it otherwise.
    due = (select(AgentPermissionRequest.id)
           .where(AgentPermissionRequest.setup_id.in_(setup_ids), AgentPermissionRequest.state == "pending", AgentPermissionRequest.envelope.is_not(None) if sealed_only else or_(_OPEN_WORDS, and_(_holds_plain_words(), lost_a_pair)), ~has_phone)
           .with_for_update(skip_locked=True, of=AgentPermissionRequest))
    ended = (await db.execute(
        update(AgentPermissionRequest)
        .where(AgentPermissionRequest.id.in_(due))
        .values(state="withdrawn", result_code="session_ended", envelope=None, preview=None,
                input_hash=case((AgentPermissionRequest.sealed.is_(True), None), else_=AgentPermissionRequest.input_hash), **_ended_words())
        .returning(AgentPermissionRequest.request_id, AgentPermissionRequest.recipient_member_id)
    )).all()
    for req_id, recipient in ended:
        _schedule_changed(db, req_id, recipient, "withdrawn")
    return len(ended)


async def end_orphan_cards(db: AsyncSession) -> int:
    """The minute job's second sweep (story 4972): a pending SEALED request (it holds an envelope) that nobody can open any more ends here — (a) its person has no live phone on that computer (an account reclaim that revokes keys · two removals
    that ran at the same time and each saw the other's pair still standing — the paths above do their own check when they run and cannot see each other's uncommitted change), or (b) the computer was disconnected (`DesktopSetup.revoked_at`):
    the pairs stay as rows, so (a) does not see it, and the envelope would otherwise wait out its window. Only rows that hold an envelope: a plain text card (a preview) of a person who never paired a phone is NOT this sweep's —
    nothing was lost there, and it ends as it always did (lens 5833 M1). Reads only the setups that have such a request. → how many ended."""
    setup_ids = set((await db.execute(
        select(AgentPermissionRequest.setup_id).where(AgentPermissionRequest.state == "pending", AgentPermissionRequest.envelope.is_not(None)).distinct()
    )).scalars().all())
    ended = await _end_cards_without_phone(db, setup_ids, sealed_only=True)
    if setup_ids:
        cut = (await db.execute(
            update(AgentPermissionRequest)
            .where(AgentPermissionRequest.setup_id.in_(select(DesktopSetup.id).where(DesktopSetup.id.in_(setup_ids), DesktopSetup.revoked_at.is_not(None))),
                   AgentPermissionRequest.state == "pending", AgentPermissionRequest.envelope.is_not(None))
            .values(state="withdrawn", result_code="session_ended", envelope=None, preview=None, input_hash=None, **_ended_words())  # (only sealed rows hold an envelope: their hash goes with it)
            .returning(AgentPermissionRequest.request_id, AgentPermissionRequest.recipient_member_id)
        )).all()
        for req_id, recipient in cut:
            _schedule_changed(db, req_id, recipient, "withdrawn")
        ended += len(cut)
    return ended


# ── story #4580 AC2 B (Kadir ⓐ) — a network question's second answer · the host it added ────────────────────────────────


SANDBOX_NET_TOOL = "SandboxNetwork"  # the desktop daemon's value for Claude's sandbox network question (tool-names.json)


class HostConfirm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    host: str = Field(min_length=1, max_length=253)
    expires_at: AwareDatetime


class HostAdded(BaseModel):
    model_config = ConfigDict(extra="forbid")

    host: str = Field(min_length=1, max_length=253)


async def _own_row(db: AsyncSession, setup: DesktopSetup, request_id: uuid.UUID) -> AgentPermissionRequest:
    row = (await db.execute(
        select(AgentPermissionRequest).where(AgentPermissionRequest.setup_id == setup.id, AgentPermissionRequest.request_id == request_id)
        .with_for_update()
    )).scalar_one_or_none()
    if row is None:
        raise DesktopRelayError(404, "request_not_found", "no such permission request on this device")
    return row


async def confirm_host(db: AsyncSession, setup: DesktopSetup, request_id: uuid.UUID, body: HostConfirm) -> AgentPermissionRequest:
    """The daemon, after the first answer «allow…» on a network question: it pressed Esc (never a key that allows), read the host
    from Claude's own hook text, and asks the same person again with it — the row goes back to `pending` at stage `confirm`."""
    from app.services.agent_run_profile import clean_host

    row = await _own_row(db, setup, request_id)
    if row.runtime != "claude" or row.tool != SANDBOX_NET_TOOL:
        raise DesktopRelayError(409, "not_a_network_request", "only a network question has a second answer")
    host = clean_host(body.host)
    if host is None:
        raise DesktopRelayError(422, "invalid_host", "a DNS name only (no IP, wildcard, port or path)")
    if row.stage == "confirm":  # the same report again: the same row · another host: never replaced
        if row.host != host:
            raise DesktopRelayError(409, "host_mismatch", "this request already carries another host")
        return row
    if row.state != "answered" or row.decision != "allow":
        raise DesktopRelayError(409, "not_allowed_yet", "the first answer was not «allow»")
    now = _now()
    if not now < body.expires_at <= now + MAX_WINDOW:
        raise DesktopRelayError(422, "invalid_expiry", "expires_at must be in the next 3600 seconds")
    row.stage, row.host, row.state, row.expires_at = "confirm", host, "pending", body.expires_at
    row.decision = row.answered_by = row.answered_phone_key_id = row.answered_at = row.result_code = None
    await db.flush()
    _schedule_changed(db, row.request_id, row.recipient_member_id, row.state)  # story #4612: the card's second state
    return row


async def host_added(db: AsyncSession, setup: DesktopSetup, request_id: uuid.UUID, body: HostAdded) -> bool:
    """The daemon checked the second signature and wrote the agent folder's line: the host joins the agent's «허용 주소» list —
    only for a row of this device at stage `confirm` answered «allow», and only the row's own host (never one taken from here:
    Kadir ⓐ · a different host is refused). `added_by` = the person who signed it. True when a row was added."""
    from app.models.agent_allowed_host import AgentAllowedHost
    from app.services.agent_run_profile import _bump, clean_host

    row = await _own_row(db, setup, request_id)
    if row.stage != "confirm" or row.state != "answered" or row.decision != "allow" or row.host is None:
        raise DesktopRelayError(409, "not_confirmed", "no signed «allow» on this request's host")
    if clean_host(body.host) != row.host:
        raise DesktopRelayError(409, "host_mismatch", "not the host this request was answered for")
    added = (await db.execute(
        pg_insert(AgentAllowedHost).values(
            member_id=row.agent_member_id, host=row.host, added_by=row.answered_by, request_id=row.request_id,
        ).on_conflict_do_nothing(index_elements=[AgentAllowedHost.member_id, AgentAllowedHost.host])
    )).rowcount
    if added:
        await _bump(db, member_id=row.agent_member_id, updated_by=row.answered_by)
    return bool(added)


# ── ② the person's view ──────────────────────────────────────────────────────────────────────────────────────────────────


async def _reachable(db: AsyncSession, setup_ids: set[uuid.UUID], now: datetime) -> set[uuid.UUID]:
    """story 4979 (gate alignment): the computers a command, a clock press, a changed-files read, a pairing and an answer may go to — and the SAME computers a person is shown as connected (`_shown_reachable`: ONE rule, so
    the screen and the server never say different things). A computer whose host sends presence: connected while it has spoken within PRESENCE_UNKNOWN_AFTER (150 s) — a command is refused for one that has been silent longer
    (never queued into a dead stream), and accepted for one that has said it is here even while its stream is reconnecting. Any other computer: the old rule (`last_used_at` within UNKNOWN_AFTER, 90 s)."""
    return (await _shown_reachable(db, setup_ids, now))[0]


async def _shown_reachable(db: AsyncSession, setup_ids: set[uuid.UUID], now: datetime) -> tuple[set[uuid.UUID], dict[uuid.UUID, datetime | None]]:
    """story 4979 — the computers a person is SHOWN as connected, and the last time each one itself spoke (`last_heard_at`).

    A computer whose host sends `presence` (its last presence is younger than PRESENCE_AWARE_WINDOW) is connected while it has spoken within PRESENCE_UNKNOWN_AFTER (150 s) AND the server has heard its connection (the stream's tick or the host's own report · ack) within PRESENCE_STREAM_TICK_MAX (400 s) — `last_heard_at` is stamped only by what the device
    sends, so a stream whose peer is gone (the server's own tick keeps `last_used_at` fresh) is no longer «connected» for minutes. A computer whose host sends no presence (an older version) keeps the old rule exactly:
    `last_used_at` within UNKNOWN_AFTER (90 s). Also what `_reachable` returns (the same rule everywhere); `_reachable` is now this same rule (story 4979 gate alignment — before it, the old rule alone judged whether a command is accepted).
    Returns `(connected, last_heard_at by setup)` — a setup with no token row is in neither."""
    if not setup_ids:
        return set(), {}
    rows = (await db.execute(
        select(DesktopDeviceToken.setup_id, func.max(DesktopDeviceToken.last_used_at), func.max(DesktopDeviceToken.last_heard_at), func.max(DesktopDeviceToken.last_presence_at))
        .join(DesktopSetup, DesktopSetup.id == DesktopDeviceToken.setup_id)
        .where(DesktopDeviceToken.setup_id.in_(setup_ids), DesktopDeviceToken.revoked_at.is_(None), DesktopSetup.revoked_at.is_(None))
        .group_by(DesktopDeviceToken.setup_id)
    )).all()
    connected: set[uuid.UUID] = set()
    heard: dict[uuid.UUID, datetime | None] = {}
    for sid, used, said, presence in rows:
        heard[sid] = said
        if presence is not None and now - presence <= PRESENCE_AWARE_WINDOW:
            # it has spoken itself within 150 s AND the server has heard its connection (stream tick or the host's own report · ack) within 400 s — presence alone must not keep a host «connected» (Kadir 5853 ①)
            if said is not None and now - said <= PRESENCE_UNKNOWN_AFTER and used is not None and now - used <= PRESENCE_STREAM_TICK_MAX:
                connected.add(sid)
        elif used is not None and now - used <= UNKNOWN_AFTER:
            connected.add(sid)
    return connected, heard


def shown_state(row: AgentPermissionRequest, now: datetime) -> str:
    """`expired` is read, never swept: a pending request past its window shows as expired."""
    return "expired" if row.state == "pending" and row.expires_at <= now else row.state


async def list_for_member(db: AsyncSession, *, member_id: uuid.UUID, org_id: uuid.UUID, state: str | None) -> list[dict]:
    from app.models.member import Member

    now = _now()
    base = (
        select(AgentPermissionRequest, DesktopSetup)
        .join(DesktopSetup, DesktopSetup.id == AgentPermissionRequest.setup_id)
        .where(AgentPermissionRequest.recipient_member_id == member_id, DesktopSetup.org_id == org_id)
        .order_by(AgentPermissionRequest.created_at.desc())
    )
    A = AgentPermissionRequest
    if state is not None:
        # story 4972 (push landing · PO): the state is chosen BEFORE the 100 are cut — the SQL form of `shown_state` below (a pending row past its window is
        # «expired», read and never swept). Cut first, a person's waiting request is pushed out by 100 newer ended ones.
        shown = {
            "pending": and_(A.state == "pending", A.expires_at > now),
            "expired": or_(A.state == "expired", and_(A.state == "pending", A.expires_at <= now)),
        }.get(state, A.state == state)
        rows = (await db.execute(base.where(shown).limit(RECENT_CAP))).all()
    else:
        # no state: the newest 100 of everything — and every request still waiting or only just expired (the lists' own «still shown» window is ≤ 1 h = MAX_WINDOW),
        # so a screen that reads the whole list cannot lose a waiting request to 100 newer ended ones
        recent = (await db.execute(base.limit(RECENT_CAP))).all()
        # (codex AC3 ① medium) the ones still OPEN are taken first and apart from the ones that only just ran out: more than LIST_CAP newer «pending but past their window» rows cannot push an older still-open one out of the answer
        opened = (await db.execute(base.where(A.state == "pending", A.expires_at > now).limit(LIST_CAP))).all()
        # (codex · 0484: a plain card whose window passed is now ended as `expired` by the purge — still «just lapsed» for the list, like a `pending` one past its window)
        lapsed = (await db.execute(base.where(A.state.in_(("pending", "expired")), A.expires_at <= now, A.expires_at > now - MAX_WINDOW).limit(LIST_CAP))).all()
        merged = {r.id: (r, s) for r, s in [*recent, *lapsed, *opened]}
        # one answer carries at most LIST_CAP rows — the open ones first, then the just-lapsed ones (a flood of ended ones cannot push a waiting one out), then the newest of the rest; newest-first in the answer
        open_ids, lapsed_ids = {r.id for r, _s in opened}, {r.id for r, _s in lapsed}
        ordered = sorted(merged.values(), key=lambda rs: (0 if rs[0].id in open_ids else 1 if rs[0].id in lapsed_ids else 2, -rs[0].created_at.timestamp()))
        rows = sorted(ordered[:LIST_CAP], key=lambda rs: rs[0].created_at, reverse=True)
    rows = [(r, s) for r, s in rows if state is None or shown_state(r, now) == state]
    if not rows:
        return []
    from app.services import remote_control

    setup_ids = {s.id for _r, s in rows}
    reachable = await _reachable(db, setup_ids, now)
    # story #4589 (PO 00:37Z): with the org's «원격 제어» off no answer can go down (the command is refused 409) — read here, never
    # withdrawn: turned on again, the same rows are answerable again (a withdrawn row could never be: the daemon's same request_id
    # finds it). The card says why in place of its buttons; «unknown» would call it a lost connection
    off = not await remote_control.is_enabled(db, org_id)
    paired_setups = set((await db.execute(
        select(RemoteDevicePairing.setup_id).join(RemoteDevice, RemoteDevice.id == RemoteDevicePairing.remote_device_id)
        .where(RemoteDevice.member_id == member_id, RemoteDevice.revoked_at.is_(None), RemoteDevicePairing.removed_at.is_(None),
               RemoteDevicePairing.setup_id.in_(setup_ids))
    )).scalars().all())
    names = dict((await db.execute(
        select(Member.id, Member.name).where(
            Member.id.in_({r.agent_member_id for r, _s in rows} | {r.answered_by for r, _s in rows if r.answered_by}),
        )
    )).all())
    out = []
    for r, s in rows:
        shown = shown_state(r, now)
        # story #4590: a terminal-only question is never answerable here (no button · no signing values · the answer route refuses it)
        # story #4589: nor anything while the org's «원격 제어» is off
        answerable = shown == "pending" and s.id in reachable and s.id in paired_setups and not r.terminal_only and not off
        role = next((m.get("role") for m in (s.members or []) if m.get("member_id") == str(r.agent_member_id)), None)
        out.append({
            "id": str(r.id), "request_id": str(r.request_id), "setup_id": str(s.id), "device_name": s.device_name,
            "agent_member_id": str(r.agent_member_id), "agent_name": names.get(r.agent_member_id), "role": role,
            # story 4542: the name a person reads (web card) by the one rule, from the row's own runtime + tool — the phone's signing
            # sheet never shows it (it names the tool from the value it signs)
            "runtime": r.runtime, "tool": r.tool,
            # story #4590: no tool read (a terminal-only question) → no name; the card says «무엇을 묻는지는 … 볼 수 있어요» instead
            "tool_name": {lang: shown_tool(r.runtime, r.tool, lang) for lang in ("ko", "en")} if r.tool is not None else None,
            "terminal_only": r.terminal_only,
            "summary": r.summary, "masked": r.masked, "truncated": r.truncated, "workdir": r.workdir,
            # story 4949: the lines a file tool is about to write / change — only on a row the person can ANSWER now (the same condition as `input_hash`: remote control on, the computer reachable, a paired phone — else nothing can be decided and the lines have no reason to leave the Mac); never in a notice
            "preview": r.preview if shown == "pending" and answerable and not r.terminal_only else None,
            # story 4972: the sealed card — served as it came, to the phone's own app only (it cannot be read here), on a row the person can answer now
            # a sealed TERMINAL-ONLY card (no buttons — its words to read, nothing to sign) is served to a phone paired with that computer even when the computer is not reachable or remote control is off: the same as its plain words were
            "envelope": r.envelope if shown == "pending" and ((answerable and not r.terminal_only) or (r.terminal_only and s.id in paired_setups and s.revoked_at is None)) else None,
            "sealed": r.sealed,  # a card whose words were sealed — the phone knows what it is (and that it has none to show once the envelope is gone)
            "created_at": r.created_at.isoformat(), "expires_at": r.expires_at.isoformat(), "state": shown,
            "answered_by_name": names.get(r.answered_by) if r.answered_by else None, "decision": r.decision,
            "device_reachable": s.id in reachable, "recipient_reason": r.recipient_reason,
            "answerable": answerable, "remote_control_off": off,
            # story 4532 (PO 21:39Z · 까디르 1선): the values the phone signs, read by the phone's own shell from here — never handed
            # over by the web page (a page that passes them could have the phone sign another request of the same tool). Only on a
            # row the person can answer now (까디르 ② · PO 01:40Z): `input_hash` is an unsalted sha256 of the raw input, so a short
            # secret in it could be matched offline — no row carries it longer than its answer needs. (the keyed hash is second-line)
            "session_key": r.session_key if answerable else None, "input_hash": r.input_hash if answerable else None,
            # story #4580 AC2: the second answer of a network question — the card's second state shows the host (the daemon's value
            # from Claude's own hook text) and the phone signs it along
            "stage": r.stage, "host": r.host if r.stage == "confirm" else None,
            "host_unread": r.state == "withdrawn" and r.result_code == "host_unread",
        })
    return out


def open_requests_count(*, member_id, org_id: uuid.UUID):
    """A scalar subquery: the requests sent to this person still open — pending and inside the window (an expired one is still
    shown for a while, but waits for no answer). For the approvals badge's one statement (routers.gates). story #4589: none while
    the org's «원격 제어» is off — nothing can be answered here then (the list still shows them, with why)."""
    from app.models.organization import Organization

    return (
        select(func.count()).select_from(AgentPermissionRequest)
        .join(DesktopSetup, DesktopSetup.id == AgentPermissionRequest.setup_id)
        .join(Organization, Organization.id == DesktopSetup.org_id)
        .where(AgentPermissionRequest.recipient_member_id == member_id, AgentPermissionRequest.state == "pending",
               AgentPermissionRequest.expires_at > func.now(), DesktopSetup.org_id == org_id,
               # story #4590 (Yuna §3): a terminal-only question is on the list but never on the badge — nothing to do here
               AgentPermissionRequest.terminal_only.is_(False),
               # story #4589: nor anything while the org's «원격 제어» is off
               Organization.remote_control_enabled_at.is_not(None))
        .scalar_subquery()
    )


# ── ③ the phone answers ──────────────────────────────────────────────────────────────────────────────────────────────────


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["allow", "deny"]
    signed: str = Field(min_length=1, max_length=16384)  # the phone's blob — carried, never opened
    phone_key_id: uuid.UUID


async def answer_request(db: AsyncSession, *, member_id: uuid.UUID, org_id: uuid.UUID, request_pk: uuid.UUID, body: Answer) -> AgentPermissionRequest:
    from app.models.member import Member
    from app.services.desktop_relay import enqueue_command

    found = (await db.execute(
        select(AgentPermissionRequest, DesktopSetup).join(DesktopSetup, DesktopSetup.id == AgentPermissionRequest.setup_id)
        .where(AgentPermissionRequest.id == request_pk, AgentPermissionRequest.recipient_member_id == member_id,
               DesktopSetup.org_id == org_id)
        .with_for_update(of=AgentPermissionRequest)
    )).first()
    if found is None:
        raise DesktopRelayError(404, "request_not_found", "no such permission request for you")
    row, setup = found
    now = _now()
    if row.state in ("answered", "rejected"):
        who = (await db.execute(select(Member.name).where(Member.id == row.answered_by))).scalar_one_or_none() if row.answered_by else None
        raise DesktopRelayError(409, "already_answered", "this request was answered", detail={"answered_by_name": who, "decision": row.decision})
    if row.state == "withdrawn":
        raise DesktopRelayError(410, "withdrawn", "the agent no longer waits for this answer")
    # story #4590 (Mirko ③): only that computer's terminal answers it — no command goes down (its list row was never answerable)
    if row.terminal_only:
        raise DesktopRelayError(409, "terminal_only", "this question can only be answered in that computer's terminal")
    if shown_state(row, now) == "expired":
        raise DesktopRelayError(410, "expired", "the permission window has passed")
    # the phone must be this person's and paired to this device now — or the daemon would refuse it (unknown_key) and, the
    # first answer being the only one, a real answer after it could not come (PO 13:21Z): refused here, the request stays pending
    phone = await paired_phone(db, member_id=member_id, phone_id=body.phone_key_id, setup_id=setup.id)
    if phone is None:
        raise DesktopRelayError(409, "phone_not_paired", "this phone is not paired with that computer")
    if setup.id not in await _reachable(db, {setup.id}, now):
        raise DesktopRelayError(409, "device_unreachable", "that computer has not been heard from")
    # story #4580: the second answer (stage «confirm») is its own command — the first one's key would drop it as a repeat — and
    # carries the host the person saw, which the daemon checks against its own value and the signed payload
    confirm = row.stage == "confirm"
    await enqueue_command(
        db, setup=setup, kind="answer_approval", idempotency_key=f"perm:{row.request_id}{':confirm' if confirm else ''}",
        requested_by=member_id,
        payload={"session_key": row.session_key, "request_id": str(row.request_id), "decision": body.decision, "signed": body.signed,
                 **({"stage": "confirm", "host": row.host} if confirm else {})},
    )
    row.state, row.answered_by, row.answered_phone_key_id = "answered", member_id, phone.id
    row.decision, row.answered_at = body.decision, now
    row.preview = None  # story 4949: answered — the file's lines are no longer needed here
    row.envelope = None  # story 4972: nor the sealed card
    _end_words_of(row)  # the plain words too (the command above already carries what the daemon needs) — the network question keeps its fixed vocabulary: its confirm stage opens this row again
    if row.sealed:
        row.input_hash = None  # (the command above already carries what the daemon needs) — see the withdrawal
    phone.last_used_at = now
    await db.flush()
    _schedule_changed(db, row.request_id, row.recipient_member_id, row.state)  # story #4612: other open screens
    return row


async def paired_phone(db: AsyncSession, *, member_id: uuid.UUID, phone_id: uuid.UUID, setup_id: uuid.UUID, lock: bool = False) -> RemoteDevice | None:
    """The person's own phone key, paired with that computer now (not removed) — or None. One check for a permission answer
    (§9 ③) and a stop/instruction (§11 ②, story #4534). `lock`: hold the key and the pairing rows with a share lock until the transaction ends (story #4733 —
    a pairing removal or a key revocation that comes meanwhile waits for the press that relies on them)."""
    # story 4734: a DISCONNECTED setup holds no pair — «disconnect this computer» takes its paired phones' hands off it by this gate too (the
    # other gates — the setup list, the device token, the command queue — already refuse; this one no longer relies on them)
    stmt = (
        select(RemoteDevice).join(RemoteDevicePairing, RemoteDevicePairing.remote_device_id == RemoteDevice.id)
        .join(DesktopSetup, DesktopSetup.id == RemoteDevicePairing.setup_id)
        .where(RemoteDevice.id == phone_id, RemoteDevice.member_id == member_id, RemoteDevice.revoked_at.is_(None),
               RemoteDevicePairing.setup_id == setup_id, RemoteDevicePairing.removed_at.is_(None), DesktopSetup.revoked_at.is_(None))
    )
    if lock:
        stmt = stmt.with_for_update(read=True, of=(RemoteDevice, RemoteDevicePairing))  # (the setup row is only read: a disconnect is not held by a press)
    return (await db.execute(stmt)).scalar_one_or_none()


# ── ④ the daemon's verdict on the answer ────────────────────────────────────────────────────────────────────────────────


async def on_answer_result(db: AsyncSession, setup_id: uuid.UUID, request_id: str, state: str, result_code: str | None, *, stage: str = "ask") -> None:
    """Called with an `answer_approval` command's result: the daemon refused the signature (or failed) → `rejected` + its code.
    `done` leaves `answered` as it is."""
    if state not in ("rejected", "failed"):
        return
    rid = _uuid(request_id)
    if rid is None:
        return
    changed = (await db.execute(
        update(AgentPermissionRequest)
        .where(AgentPermissionRequest.setup_id == setup_id, AgentPermissionRequest.request_id == rid,
               AgentPermissionRequest.state == "answered", AgentPermissionRequest.stage == stage)
        .values(state="rejected", result_code=result_code or state)
        .returning(AgentPermissionRequest.request_id, AgentPermissionRequest.recipient_member_id)
    )).all()
    for req_id, recipient in changed:  # story #4612: only a row that really moved
        _schedule_changed(db, req_id, recipient, "rejected")
