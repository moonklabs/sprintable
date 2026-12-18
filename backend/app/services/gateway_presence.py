"""[SID:5216 · S3a] the proof a person was at the computer (door contract `contracts/session-door-v1.md` §2.2, rules R1–R10).

Nothing here is reachable from a web route (a test pins it, as it does for the invitation steps): the door the supervisor holds calls these in the same transaction as the step they guard.

  · `issue_nonce`   — `presence_challenge`: 16 random bytes for ONE host, valid once and for 60 seconds by the server's own clock; the answer's `key_state` is a hint and decides nothing (R2).
  · `register_key`  — `presence_key_register`: the owner's Secure Enclave public key. Only `kind: "se"` with a signature that verifies under the very key being registered; the server computes `key_id`
                      (SHA-256 of the X9.62 bytes — a caller that sends one is `bad_request`, R3); the key is `unattested` and stays so — registering it again changes nothing (R9).
  · `decide`        — the evidence of ONE operation (`create_invitation` · `consume` · `confirm`) → a sealed `Presence`: the nonce is spent (atomically, for this host, within 60 s), the signature is checked against
                      the message of THIS operation built from the values the caller names (R5), and `requires_approver` is the contract's table: only `se` + a key that is `attested` WHEN THIS IS DECIDED + a valid signature
                      is «not needed» (R1 · R2 · R4). The step that follows takes the `Presence` and nothing else — a flag a caller could write is no longer an argument.

An evidence that is refused raises `PresenceError(word)` with the contract's word (§6): presence_missing · presence_stale · presence_bad_signature · bad_request. The nonce a refused evidence got as far as spending stays
spent (the spend is the first write); a nonce that was never found, was used, was issued to another host or is older than 60 s is the same answer, `presence_stale`. A transaction that is rolled back after `decide` takes the
spend with it — the caller commits the refusals it wants to keep (the invitation steps answer with results, so their callers do).
"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import struct
from dataclasses import dataclass, field
from typing import Mapping

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

NONCE_TTL_SECONDS = 60
NONCE_PRUNE_AFTER = "1 hour"      # a nonce older than 60 s is refused anyway; old rows only take room

# What each operation's signed message covers, in this order — the page lists the same line per operation and a test requires the words to be equal (R5).
MESSAGE_FIELDS: dict[str, list[str]] = {
    "consume": ["host_id", "invitation_id", "binding_id", "pin_type", "pin_id", "account_id", "role", "scope_hash", "app_key_hash", "host_instance_nonce"],
    "confirm": ["host_id", "invitation_id", "binding_id", "pin_type", "pin_id", "account_id", "role", "scope_hash", "app_key_hash", "host_instance_nonce", "generation", "attempt_handle"],
    "create_invitation": ["host_id", "kind", "account_ref", "max_role", "org_id", "project_ids", "ttl_s"],
    "presence_key_register": ["host_id", "public_key_x962_hex"],
}
DECIDED_OPS = ("create_invitation", "consume", "confirm")

_NONCE_HEX = re.compile(r"\A[0-9a-f]{32}\Z")
_KEY_ID = re.compile(r"\A[0-9a-f]{64}\Z")
_POINT_HEX = re.compile(r"\A04[0-9a-f]{128}\Z")
_SIG_HEX = re.compile(r"\A(?:[0-9a-f]{2}){8,72}\Z")     # a DER ECDSA signature over P-256 is at most 72 bytes
_SEAL_KEY = secrets.token_bytes(32)      # per process: a seal made by `decide` cannot be copied onto other values (see `_seal_of`)


class PresenceError(Exception):
    """A refused evidence. `word` is the contract's error word."""

    def __init__(self, word: str):
        super().__init__(word)
        self.word = word


@dataclass(frozen=True)
class Presence:
    """What `decide` made of one operation's evidence — the only thing a step that needs a presence takes. Made by `decide` alone (`genuine` says so): the seal is a MAC of every value it carries, so a copy with
    one value changed (`dataclasses.replace(p, requires_approver=False)`) or built by hand does not pass."""
    op: str
    host_id: str
    nonce: bytes
    requires_approver: bool
    key_id: str | None
    values: tuple[tuple[str, str], ...] = ()      # the request values the evidence was for (sorted name/value pairs): what the step is about to use must be among them
    _seal: bytes = field(default=b"", repr=False, compare=False)


def _seal_of(op: str, host_id: str, nonce: bytes, requires_approver: bool, key_id: str | None, values: tuple[tuple[str, str], ...]) -> bytes:
    if not isinstance(requires_approver, bool) or not (key_id is None or isinstance(key_id, str)):
        raise TypeError("requires_approver is a bool and key_id a str or None")     # (`0`, `None`, `""` are not spellings of the same value here)
    tagged_key = b"\x00" if key_id is None else b"\x01" + key_id.encode()
    body = b"".join(_lp(x) for x in (op.encode(), host_id.encode(), nonce, b"1" if requires_approver else b"0", tagged_key))
    body += b"".join(_lp(k.encode()) + _lp(v.encode()) for k, v in values)
    return hmac.new(_SEAL_KEY, body, hashlib.sha256).digest()


def _sealed(op: str, host_id: str, nonce: bytes, requires_approver: bool, key_id: str | None, values: Mapping[str, str]) -> Presence:
    pairs = tuple(sorted((k, v) for k, v in values.items()))
    return Presence(op, host_id, nonce, requires_approver, key_id, pairs, _seal_of(op, host_id, nonce, requires_approver, key_id, pairs))


def genuine(presence: object, *, op: str, host_id: str, signed: Mapping[str, object] | None = None) -> bool:
    """`presence` came out of `decide` for THIS operation and THIS host, with the values `decide` gave it (a step takes nothing that was made for another, or edited). `signed` — the request values the step is about to
    use (name → value): each must be the value the evidence was for (None counts as the empty string); a step that uses another pin, key, handle … than the one the person's evidence named is refused."""
    if not isinstance(presence, Presence) or not isinstance(presence._seal, bytes) or presence.op != op or presence.host_id != host_id:
        return False
    try:
        if not hmac.compare_digest(presence._seal, _seal_of(presence.op, presence.host_id, presence.nonce, presence.requires_approver, presence.key_id, presence.values)):
            return False
        have = dict(presence.values)
        return all(k in have and have[k] == ("" if v is None else str(v)) for k, v in (signed or {}).items())
    except (AttributeError, TypeError, UnicodeError, PresenceError):
        return False


def key_id_of(public_key_x962: bytes) -> str:
    return hashlib.sha256(public_key_x962).hexdigest()


def _lp(x: bytes) -> bytes:
    if len(x) > 0xFFFF:
        raise PresenceError("bad_request")
    return struct.pack(">H", len(x)) + x


def operation_message(op: str, values: Mapping[str, str], key_id: str, nonce: bytes) -> bytes:
    """What a Secure Enclave key signs: the operation, the evidence's `kind` (`se`) and `key_id`, every value of THAT operation's field list, and the server's nonce."""
    names = MESSAGE_FIELDS[op]
    if set(values) != set(names) or not all(isinstance(values[n], str) for n in names):
        raise ValueError(f"{op}: the signed values are exactly {names}, each a string")
    return b"door-v1-presence" + _lp(op.encode()) + _lp(b"se") + _lp(key_id.encode()) + b"".join(_lp(values[n].encode()) for n in names) + _lp(nonce)


def scope_hash(org_id: object, project_ids: list[object]) -> str:
    """The contract's scope hash (§2: `SHA-256("door-v1-scope" ‖ lp(org_id) ‖ u16 BE(count) ‖ lp(project id)…)`, project ids ascending): the server computes it from the invitation's own row — a value the caller gives is no authority."""
    ps = sorted(str(x) for x in project_ids)
    return hashlib.sha256(b"door-v1-scope" + _lp(str(org_id).encode()) + struct.pack(">H", len(ps)) + b"".join(_lp(x.encode()) for x in ps)).hexdigest()


def _verify(public_key_x962: bytes, signature_der: bytes, message: bytes) -> bool:
    try:
        key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), public_key_x962)
        key.verify(signature_der, message, ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError):
        return False


@dataclass(frozen=True)
class _Evidence:
    nonce: bytes
    kind: str
    key_id: str | None
    sig: bytes | None


def _parse(evidence: object) -> _Evidence:
    """The wire object → the words of §2.2: no evidence or no `kind` → presence_missing; an unreadable nonce → presence_stale; an `se` without key or signature → presence_missing; a malformed key id or signature → presence_bad_signature."""
    if not isinstance(evidence, dict) or evidence.get("kind") not in ("se", "password"):
        raise PresenceError("presence_missing")
    nonce = evidence.get("nonce")
    if not isinstance(nonce, str) or not _NONCE_HEX.match(nonce):
        raise PresenceError("presence_stale")
    kind = evidence["kind"]
    if kind == "password":
        return _Evidence(bytes.fromhex(nonce), kind, None, None)
    key_id, sig = evidence.get("key_id"), evidence.get("sig")
    if not key_id or not sig:
        raise PresenceError("presence_missing")
    if not isinstance(key_id, str) or not _KEY_ID.match(key_id) or not isinstance(sig, str) or not _SIG_HEX.match(sig):
        raise PresenceError("presence_bad_signature")
    return _Evidence(bytes.fromhex(nonce), kind, key_id, bytes.fromhex(sig))


def _host(host_id: object) -> str:
    if not isinstance(host_id, str) or not 1 <= len(host_id) <= 128:
        raise PresenceError("bad_request")
    return host_id


async def _spend(session: AsyncSession, nonce: bytes, host_id: str, used_for: str) -> None:
    """One conditional statement: this nonce, issued to this host, not spent, not older than 60 s by the DATABASE's clock (at exactly 60 s it still counts: the contract's scenario) — the row lock makes a second spender wait and then find it spent (R10)."""
    got = (await session.execute(
        text("UPDATE gateway_presence_nonces SET used_at = clock_timestamp(), used_for = :f "
             "WHERE nonce = :n AND host_id = :h AND used_at IS NULL AND issued_at >= clock_timestamp() - interval '60 seconds' RETURNING 1"),
        {"f": used_for, "n": nonce, "h": host_id},
    )).first()
    if got is None:
        raise PresenceError("presence_stale")


async def still_spent(session: AsyncSession, presence: Presence) -> bool:
    """The step that takes a presence asks the database whether its nonce is spent HERE (this transaction sees the spend: a spend that was rolled back is not) for this host (the nonce is the row's key, and only `decide` spends it, for the presence's own operation), and whether the spend is fresh
    (the nonce was issued not more than 60 s ago, and spent not more than 60 s ago, by the database clock): a presence that was held back, or whose transaction rolled back, does not carry a later step."""
    got = (await session.execute(
        text("SELECT 1 FROM gateway_presence_nonces WHERE nonce = :n AND host_id = :h AND used_at IS NOT NULL AND used_at >= clock_timestamp() - interval '60 seconds' AND issued_at >= clock_timestamp() - interval '60 seconds'"),
        {"n": presence.nonce, "h": presence.host_id},
    )).first()
    return got is not None


async def key_state(session: AsyncSession, key_id: str | None) -> str:
    """`none` | `unattested` | `attested` — what `presence_challenge` shows (a hint)."""
    if not key_id:
        return "none"
    row = (await session.execute(text("SELECT state FROM gateway_presence_keys WHERE key_id = :k"), {"k": key_id})).scalar_one_or_none()
    return row or "none"


async def issue_nonce(session: AsyncSession, *, host_id: str, key_id: str | None = None) -> dict:
    """`presence_challenge` → `{nonce, expires_in_s, key_state}`."""
    _host(host_id)
    if key_id is not None and (not isinstance(key_id, str) or not _KEY_ID.match(key_id)):
        raise PresenceError("bad_request")
    await session.execute(text(f"DELETE FROM gateway_presence_nonces WHERE issued_at < clock_timestamp() - interval '{NONCE_PRUNE_AFTER}'"))
    nonce = secrets.token_bytes(16)
    await session.execute(text("INSERT INTO gateway_presence_nonces (nonce, host_id) VALUES (:n, :h)"), {"n": nonce, "h": host_id})
    return {"nonce": nonce.hex(), "expires_in_s": NONCE_TTL_SECONDS, "key_state": await key_state(session, key_id)}


async def register_key(session: AsyncSession, *, host_id: str, public_key_x962_hex: object, key_id_sent: bool, evidence: object) -> dict:
    """`presence_key_register` → `{key_id, state}`. The order of the refusals is the contract's reference code (`register_precheck`, then the signature)."""
    _host(host_id)
    if not isinstance(evidence, dict) or evidence.get("kind") != "se":
        raise PresenceError("presence_missing")            # `password`, or none: a registration is Touch ID or nothing (R9)
    if key_id_sent:
        raise PresenceError("bad_request")                  # a caller never chooses the id (R3)
    if not evidence.get("sig"):
        raise PresenceError("presence_missing")
    if not isinstance(public_key_x962_hex, str) or not _POINT_HEX.match(public_key_x962_hex):
        raise PresenceError("bad_request")
    pub = bytes.fromhex(public_key_x962_hex)
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pub)   # a point that is on the curve
    except ValueError:
        raise PresenceError("bad_request")
    kid = key_id_of(pub)
    if evidence.get("key_id") != kid:
        raise PresenceError("presence_bad_signature")
    ev = _parse(evidence)
    await _spend(session, ev.nonce, host_id, "presence_key_register")
    if not _verify(pub, ev.sig, operation_message("presence_key_register", {"host_id": host_id, "public_key_x962_hex": public_key_x962_hex}, kid, ev.nonce)):
        raise PresenceError("presence_bad_signature")
    try:
        async with session.begin_nested():
            await session.execute(text("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p) ON CONFLICT (key_id) DO NOTHING"), {"k": kid, "p": pub})
    except IntegrityError:
        raise PresenceError("bad_request")
    return {"key_id": kid, "state": await key_state(session, kid)}


async def decide(session: AsyncSession, *, op: str, host_id: str, values: Mapping[str, str], evidence: object) -> Presence:
    """The evidence of one operation → `Presence`, or `PresenceError`. `values` are the request values the step will use, exactly the operation's field list (the signed message is built from THEM, never from the evidence)."""
    if op not in DECIDED_OPS:
        raise ValueError(f"{op}: not an operation that is decided here")
    _host(host_id)
    if values.get("host_id") != host_id:
        raise ValueError("the signed host_id is the host the request came from")
    ev = _parse(evidence)
    message = operation_message(op, values, ev.key_id or "", ev.nonce) if ev.kind == "se" else b""
    await _spend(session, ev.nonce, host_id, op)
    if ev.kind == "password":
        return _sealed(op, host_id, ev.nonce, True, None, values)         # R1
    # the key's state is read NOW, and held (FOR SHARE) until this transaction ends: the one step that changes it waits (R2 · R10)
    row = (await session.execute(text("SELECT public_key, state FROM gateway_presence_keys WHERE key_id = :k FOR SHARE"), {"k": ev.key_id})).first()
    if row is None or not _verify(bytes(row.public_key), ev.sig, message):
        raise PresenceError("presence_bad_signature")
    return _sealed(op, host_id, ev.nonce, row.state != "attested", ev.key_id, values)
