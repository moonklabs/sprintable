"""[SID:5216 · S3b] shared by the approval tests (not collected): test «phones» — P-256 private keys of fixed numbers — and a way to make the evidence of one approval operation (`door-v1-approval`)."""
from __future__ import annotations

import uuid

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.services import gateway_approval as ga
from app.services import gateway_presence as gp
from tests.gateway_presence_support import challenge

PHONE_A = ec.derive_private_key(0x5216B0A5E5216B0A5E5216B0A5E5216B0A5E5216B0A5E5216B0A5E5216B00001, ec.SECP256R1())
PHONE_B = ec.derive_private_key(0x5216B0B5E5216B0B5E5216B0B5E5216B0B5E5216B0B5E5216B0B5E5216B00002, ec.SECP256R1())
STRANGER = ec.derive_private_key(0x5216DEAD5216DEAD5216DEAD5216DEAD5216DEAD5216DEAD5216DEAD52160003, ec.SECP256R1())


def spki(priv) -> bytes:
    return priv.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)


def kid(priv) -> str:
    return ga.key_id_of_spki(spki(priv))


def pin_row(pin_id: str, priv) -> dict:
    return {"approver_pin_id": pin_id, "phone_spki": spki(priv).hex()}


async def evidence(w, op: str, host_id: str, values: dict, priv=PHONE_A, **over) -> dict:
    """What a phone sends through the door: a nonce the server issued for the host, its key id, the signature of THIS operation's message."""
    ch = await challenge(w, host_id)
    nonce = bytes.fromhex(ch["nonce"])
    m = ga.approval_message(op, values, kid(priv), nonce)
    ev = {"nonce": ch["nonce"], "key_id": kid(priv), "sig": priv.sign(m, ec.ECDSA(hashes.SHA256())).hex()}
    ev.update(over)
    return ev


def approve_values(c, **over) -> dict:
    """The eleven values of `approve_binding` for the consumed binding `c` (the confirm tuple and the generation, without the invitation's id and the attempt handle)."""
    return {
        "host_id": c.pin["host_id"], "binding_id": str(c.binding_id), "pin_type": c.pin.get("pin_type") or "", "pin_id": c.pin["pin_id"], "account_id": str(c.account_user_id), "role": c.max_role,
        "scope_hash": gp.scope_hash(c.org_id, [] if c.project_id is None else [c.project_id]), "app_key_hash": c.pin["app_key_hash"], "host_instance_nonce": c.pin["host_instance_nonce"],
        "generation": str(c.generation), **over}


def notice_values(c, **over) -> dict:
    return {"host_id": c.pin["host_id"], "binding_id": str(c.binding_id), "pin_id": c.pin["pin_id"], "account_id": str(c.account_user_id), "role": c.max_role,
            "scope_hash": gp.scope_hash(c.org_id, [] if c.project_id is None else [c.project_id]), **over}


def other_binding_id() -> str:
    return str(uuid.uuid4())
