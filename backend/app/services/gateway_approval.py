"""[SID:5216 · S3b] the owner's phone says yes (door contract `contracts/session-door-v1.md` §2.3).

Nothing here is reachable from a web route (a test pins it, as it does for the invitation steps and the presence): the door the supervisor holds calls these.

  · `set_approver_pins`   — the supervisor's list of the keys of the host's `approver` pins (the phones the owner confirmed on the host's screen): `[{approver_pin_id, phone_spki}]`, ALL of them, replacing the old list in
                            one transaction (the last one wins). The server trusts a phone's signature only if its key is on THIS host's list.
  · `approve_binding`     — a pin's signed «yes» for ONE pending binding at its CURRENT generation: the signed tuple is compared with the binding's own row; the row it makes is what `confirm` looks for.
  · `acknowledge_notice`  — «a new device came in» is acknowledged by a pin's signature, once; `revoke_notice` — the same notice answered with a revocation (the binding ends, the notice is acknowledged).
                            An acknowledgement is NOT an approval (T31): it never lets a `confirm` through.
  · `make_notice`         — the binding's creation puts the notice on the line, from the binding's own fixed values.

The signature is ECDSA P-256 / SHA-256 (DER) over `"door-v1-approval" ‖ lp(op) ‖ lp(key_id) ‖ lp(each value of the operation's field list) ‖ lp(nonce)` — the nonce is the S3a one (server-issued for the host, once,
60 s by the database clock). A refused signature raises `ApprovalError(word)`; the nonce it was given is spent (the spend is the first write), as in the presence.
"""
from __future__ import annotations

import hashlib
import re
import struct
import uuid
from dataclasses import dataclass
from typing import Mapping

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_der_public_key
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.gateway_approval import GatewayApproverPin, GatewayBindingApproval, GatewayBindingNotice
from app.services.gateway_binding import binding_facts, revoke_binding
from app.services.gateway_presence import PresenceError, _KEY_ID, _NONCE_HEX, _SIG_HEX, _lp, _spend, _verify, scope_hash

REASON_OWNER_PHONE = "owner_phone"
MAX_PINS = 16

_NOTICE_FIELDS = ["host_id", "binding_id", "pin_id", "account_id", "role", "scope_hash"]
APPROVAL_FIELDS: dict[str, list[str]] = {
    "approve_binding": ["host_id", "binding_id", "pin_type", "pin_id", "account_id", "role", "scope_hash", "app_key_hash", "host_instance_nonce", "generation"],
    "acknowledge_notice": _NOTICE_FIELDS,
    "revoke_notice": _NOTICE_FIELDS,
    # [SID:5236] the phone's «yes» to ONE secret operation a connected computer asked for (`gateway_secret_op`): the request, the binding at its generation, the operation, the agent and the hash of ALL the arguments
    "authorize_secret_op": ["host_id", "binding_id", "generation", "request_handle", "op", "agent_id", "args_hash"],
}
_SPKI_HEADER = bytes.fromhex("3059301306072a8648ce3d020106082a8648ce3d030107034200")


class ApprovalError(Exception):
    """A refused approval. `word` is a stable word: bad_request · presence_stale (the nonce) · approver_missing · approver_unknown · approval_bad_signature · tuple_mismatch · binding_unknown · not_pending ·
    notice_unknown · already_acknowledged."""

    def __init__(self, word: str):
        super().__init__(word)
        self.word = word


def key_id_of_spki(spki: bytes) -> str:
    return hashlib.sha256(spki).hexdigest()


def approval_message(op: str, values: Mapping[str, str], key_id: str, nonce: bytes) -> bytes:
    """What a phone's DeviceKey signs: the operation, its own `key_id`, every value of THAT operation's field list, the server's nonce."""
    names = APPROVAL_FIELDS[op]
    if set(values) != set(names) or not all(isinstance(values[n], str) for n in names):
        raise ValueError(f"{op}: the signed values are exactly {names}, each a string")
    return b"door-v1-approval" + _lp(op.encode()) + _lp(key_id.encode()) + b"".join(_lp(values[n].encode()) for n in names) + _lp(nonce)


def tuple_hash(values: Mapping[str, str]) -> bytes:
    """What an approval row keeps of the tuple it covered (the values of `approve_binding`, in the contract's order)."""
    return hashlib.sha256(b"door-v1-approval-tuple" + b"".join(_lp(values[n].encode()) for n in APPROVAL_FIELDS["approve_binding"])).digest()


def _x962_of_spki(spki: bytes) -> bytes:
    """The 65 bytes of the point of a P-256 SubjectPublicKeyInfo — or `bad_request` (any other length, header, curve, or a point that is not on it)."""
    if len(spki) != 91 or spki[:26] != _SPKI_HEADER:
        raise ApprovalError("bad_request")
    try:
        key = load_der_public_key(spki)
        if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
            raise ApprovalError("bad_request")
        return key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    except (ValueError, TypeError):
        raise ApprovalError("bad_request") from None


def _host(host_id: object) -> str:
    if not isinstance(host_id, str) or not 1 <= len(host_id) <= 128:
        raise ApprovalError("bad_request")
    return host_id


async def set_approver_pins(session: AsyncSession, *, host_id: str, pins: object) -> int:
    """The host's list of `approver` pins, whole: `[{pin_id, phone_spki(hex)}]`, at most 16, replacing what was there (an empty list takes every phone off). Returns the number of pins kept.
    A bad list changes nothing. Two pins with one `pin_id` are `bad_request`."""
    _host(host_id)
    if not isinstance(pins, list) or len(pins) > MAX_PINS:
        raise ApprovalError("bad_request")
    rows: dict[str, bytes] = {}
    for p in pins:
        if not isinstance(p, dict) or set(p) != {"approver_pin_id", "phone_spki"}:
            raise ApprovalError("bad_request")
        pin_id, spki_hex = p["approver_pin_id"], p["phone_spki"]
        if not isinstance(pin_id, str) or not 1 <= len(pin_id) <= 128 or pin_id in rows or not isinstance(spki_hex, str) or not re.fullmatch(r"(?:[0-9a-f]{2}){91}", spki_hex):
            raise ApprovalError("bad_request")
        spki = bytes.fromhex(spki_hex)
        _x962_of_spki(spki)
        rows[pin_id] = spki
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"approver-pins:{host_id}"})      # two lists for one host do not interleave
    await session.execute(text("DELETE FROM gateway_approver_pins WHERE host_id = :h"), {"h": host_id})
    for pin_id, spki in rows.items():
        session.add(GatewayApproverPin(host_id=host_id, approver_pin_id=pin_id, phone_spki=spki, key_id=key_id_of_spki(spki)))
    await session.flush()
    return len(rows)


@dataclass(frozen=True)
class _Signed:
    key_id: str
    nonce: bytes
    signature: bytes


async def _verified(session: AsyncSession, *, op: str, host_id: str, values: Mapping[str, str], evidence: object) -> _Signed:
    """The evidence `{nonce, key_id, sig}` of one operation: the nonce is spent (for this host, once, 60 s), the key is on THIS host's list (held FOR SHARE until the transaction ends: the list's replacement
    waits), and the signature verifies over the message built from `values` — never from anything the caller sends besides the evidence."""
    _host(host_id)
    if values.get("host_id") != host_id:
        raise ValueError("the signed host_id is the host the request came from")
    if not isinstance(evidence, dict):
        raise ApprovalError("approver_missing")
    nonce, key_id, sig = evidence.get("nonce"), evidence.get("key_id"), evidence.get("sig")
    if not isinstance(nonce, str) or not _NONCE_HEX.match(nonce):
        raise ApprovalError("presence_stale")
    if not key_id or not sig:
        raise ApprovalError("approver_missing")
    if not isinstance(key_id, str) or not _KEY_ID.match(key_id) or not isinstance(sig, str) or not _SIG_HEX.match(sig):
        raise ApprovalError("approval_bad_signature")
    nonce_b = bytes.fromhex(nonce)
    message = approval_message(op, values, key_id, nonce_b)
    try:
        await _spend(session, nonce_b, host_id, f"approval:{op}")
    except PresenceError:
        raise ApprovalError("presence_stale") from None
    spki = (await session.execute(
        text("SELECT phone_spki FROM gateway_approver_pins WHERE host_id = :h AND key_id = :k LIMIT 1 FOR SHARE"), {"h": host_id, "k": key_id},
    )).scalar_one_or_none()
    if spki is None:
        raise ApprovalError("approver_unknown")
    if not _verify(_x962_of_spki(bytes(spki)), bytes.fromhex(sig), message):
        raise ApprovalError("approval_bad_signature")
    return _Signed(key_id, nonce_b, bytes.fromhex(sig))


def _as_text(v: object) -> str:
    return "" if v is None else str(v)


async def approve_binding(session: AsyncSession, *, host_id: str, binding_id: uuid.UUID, values: Mapping[str, str], evidence: object) -> bool:
    """The signed «yes» of a pin for the pending binding `binding_id` at the generation it has NOW. The signed values must be the binding's own (host · pin · pin type · account · role · scope · key · host instance ·
    generation) — `tuple_mismatch` otherwise. Returns True; a second approval of the same generation changes nothing (the first one stays)."""
    if values.get("binding_id") != str(binding_id):
        raise ValueError("the signed binding_id is the binding the call is for")
    signed = await _verified(session, op="approve_binding", host_id=host_id, values=values, evidence=evidence)
    facts = await binding_facts(session, binding_id)
    if facts is None or facts.host_id != host_id:
        raise ApprovalError("binding_unknown")
    if facts.state != "pending":
        raise ApprovalError("not_pending")
    mine = {
        "host_id": facts.host_id, "binding_id": str(facts.id), "pin_type": facts.pin_type, "pin_id": facts.pin_id, "account_id": str(facts.account_user_id), "role": facts.max_role,
        "scope_hash": scope_hash(facts.org_id, [] if facts.project_id is None else [facts.project_id]), "app_key_hash": facts.app_key_hash, "host_instance_nonce": _as_text(facts.host_instance_nonce),
        "generation": str(facts.generation),
    }
    if any(values[k] != v for k, v in mine.items()):
        raise ApprovalError("tuple_mismatch")
    await session.execute(
        text("INSERT INTO gateway_binding_approvals (binding_id, host_id, generation, tuple_hash, key_id, nonce, signature) VALUES (:b, :h, :g, :t, :k, :n, :s) "
             "ON CONFLICT (binding_id, generation) DO NOTHING"),
        {"b": binding_id, "h": host_id, "g": facts.generation, "t": tuple_hash(mine), "k": signed.key_id, "n": signed.nonce, "s": signed.signature},
    )
    return True


async def approval_exists(session: AsyncSession, *, binding_id: uuid.UUID, generation: int, host_id: str) -> bool:
    """A read for the caller that wants the word `approval_required` before it writes anything: an approval of this binding at this generation by a key still on the host's list. (The statement that confirms
    asks the same thing again in itself — this read decides nothing.)"""
    got = (await session.execute(
        select(GatewayBindingApproval.id).where(
            GatewayBindingApproval.binding_id == binding_id, GatewayBindingApproval.generation == generation, GatewayBindingApproval.host_id == host_id,
            select(GatewayApproverPin.host_id).where(GatewayApproverPin.host_id == GatewayBindingApproval.host_id, GatewayApproverPin.key_id == GatewayBindingApproval.key_id).exists(),
        ).limit(1)
    )).first()
    return got is not None


async def make_notice(session: AsyncSession, binding) -> None:
    """The notice of a new binding, from the binding's OWN fixed values (nothing a caller names): `binding` is the row `create_binding` just made."""
    session.add(GatewayBindingNotice(
        binding_id=binding.id, org_id=binding.org_id, host_id=binding.host_id, pin_id=binding.pin_id, account_user_id=binding.account_user_id, kind=binding.kind, max_role=binding.max_role,
        project_id=binding.project_id,
    ))
    await session.flush()


def _notice_values(n: GatewayBindingNotice) -> dict[str, str]:
    return {"host_id": n.host_id, "binding_id": str(n.binding_id), "pin_id": n.pin_id, "account_id": str(n.account_user_id), "role": n.max_role,
            "scope_hash": scope_hash(n.org_id, [] if n.project_id is None else [n.project_id])}


async def _notice_for(session: AsyncSession, *, host_id: str, binding_id: uuid.UUID, values: Mapping[str, str], binding_first: bool = False) -> GatewayBindingNotice:
    """The notice of `binding_id` (locked) whose facts the signed values are. `binding_first`: the caller is about to end the binding, so the binding's row is locked BEFORE the notice's — the one order of every gateway
    path (the seat, the invitation, the binding; the notice hangs on the binding and goes with it), so an organization that is being deleted and a phone that revokes never wait for each other's row."""
    if values.get("binding_id") != str(binding_id):
        raise ValueError("the signed binding_id is the binding the call is for")
    if binding_first:
        await session.execute(text("SELECT 1 FROM gateway_bindings WHERE id = :b FOR UPDATE"), {"b": binding_id})
    n = (await session.execute(select(GatewayBindingNotice).where(GatewayBindingNotice.binding_id == binding_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if n is None or n.host_id != host_id:
        raise ApprovalError("notice_unknown")
    if any(values[k] != v for k, v in _notice_values(n).items()):
        raise ApprovalError("tuple_mismatch")
    return n


async def _acknowledge(session: AsyncSession, n: GatewayBindingNotice, key_id: str) -> None:
    got = (await session.execute(
        text("UPDATE gateway_binding_notices SET acknowledged_at = clock_timestamp(), acknowledged_key_id = :k WHERE id = :i AND acknowledged_at IS NULL RETURNING 1"), {"k": key_id, "i": n.id},
    )).first()
    if got is None:
        raise ApprovalError("already_acknowledged")


async def acknowledge_notice(session: AsyncSession, *, host_id: str, binding_id: uuid.UUID, values: Mapping[str, str], evidence: object) -> bool:
    """A pin's signature acknowledges the notice of `binding_id` (the values signed are the notice's own). Once: a second one is `already_acknowledged`. It approves nothing."""
    signed = await _verified(session, op="acknowledge_notice", host_id=host_id, values=values, evidence=evidence)
    n = await _notice_for(session, host_id=host_id, binding_id=binding_id, values=values)
    await _acknowledge(session, n, signed.key_id)
    return True


async def revoke_notice(session: AsyncSession, *, host_id: str, binding_id: uuid.UUID, values: Mapping[str, str], evidence: object) -> bool:
    """A pin's signature answers the notice with a revocation: the binding ends (`owner_phone`) and the notice is acknowledged, in one transaction. False when the binding was already over."""
    signed = await _verified(session, op="revoke_notice", host_id=host_id, values=values, evidence=evidence)
    n = await _notice_for(session, host_id=host_id, binding_id=binding_id, values=values, binding_first=True)
    ended = await revoke_binding(session, binding_id, REASON_OWNER_PHONE)
    if n.acknowledged_at is None:
        await _acknowledge(session, n, signed.key_id)
    return ended


async def open_notices(session: AsyncSession, *, org_id: uuid.UUID) -> list[dict]:
    """The notices of the organization nobody has acknowledged yet (oldest first): what a phone that was off shows when it comes on."""
    rows = (await session.execute(
        select(GatewayBindingNotice).where(GatewayBindingNotice.org_id == org_id, GatewayBindingNotice.acknowledged_at.is_(None)).order_by(GatewayBindingNotice.created_at, GatewayBindingNotice.id)
    )).scalars().all()
    return [{"binding_id": n.binding_id, "host_id": n.host_id, "pin_id": n.pin_id, "account_id": n.account_user_id, "kind": n.kind, "role": n.max_role, "project_id": n.project_id, "created_at": n.created_at} for n in rows]
