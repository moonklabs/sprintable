"""[SID:5216 · S3a] shared by the gateway tests (not collected): a test «Secure Enclave» — P-256 private keys of fixed numbers — and a way to get a real `Presence` out of the real `decide`, in its own committed transaction.

`ATTESTED` is a key the test makes `attested` (the owner's phone approved it — what a later piece writes; a test writes the row); `UNATTESTED` is a key that is registered and stays so. `sign` signs the message of an operation the way the
reference code in `test_5153_session_door_contract.py` does (this file shares its field lists with the server's own `MESSAGE_FIELDS` — the contract test compares both with the page).
"""
from __future__ import annotations

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy import text

from app.services import gateway_presence as gp

ATTESTED = ec.derive_private_key(0x5216A77E57ED5216A77E57ED5216A77E57ED5216A77E57ED5216A77E57ED0001, ec.SECP256R1())
UNATTESTED = ec.derive_private_key(0x5216FA11ED5216FA11ED5216FA11ED5216FA11ED5216FA11ED5216FA11ED0002, ec.SECP256R1())


def pub(priv) -> bytes:
    return priv.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def kid(priv) -> str:
    return gp.key_id_of(pub(priv))


def sign(priv, message: bytes) -> str:
    return priv.sign(message, ec.ECDSA(hashes.SHA256())).hex()


async def put_key(w, priv, state: str = "unattested") -> str:
    """The row of a key (made once; made `attested` when asked — the trigger lets that one step forward through)."""
    async with w.Session() as s:
        await s.execute(text("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p) ON CONFLICT (key_id) DO NOTHING"), {"k": kid(priv), "p": pub(priv)})
        if state == "attested":
            await s.execute(text("UPDATE gateway_presence_keys SET state = 'attested', attested_at = now() WHERE key_id = :k AND state = 'unattested'"), {"k": kid(priv)})
        await s.commit()
    return kid(priv)


async def challenge(w, host_id: str, key_id: str | None = None) -> dict:
    async with w.Session() as s:
        r = await gp.issue_nonce(s, host_id=host_id, key_id=key_id)
        await s.commit()
    return r


def values_for(op: str, host_id: str, **args) -> dict:
    """The signed values of a step, made from the arguments the step will be called with (None → the empty string, anything else → its `str`): what a door that reads one request does."""
    return default_values(op, host_id, **{k: ("" if v is None else str(v)) for k, v in args.items()})


async def consume_values(w, plain: str, pin: dict, **over) -> dict:
    """The signed values of a consume — all ten of the contract: the ones the step is called with, and the account · role · scope the invitation's own row holds (what a door shows the person)."""
    import hashlib

    try:
        h = hashlib.sha256(bytes.fromhex(plain)).digest()
    except ValueError:
        h = b""
    row = (await w.sql("SELECT planned_binding_id, account_user_id, max_role, org_id, project_id FROM gateway_invitations WHERE id_hash = :h", h=h)).one_or_none()
    if row is None:        # an invitation nobody has (the step answers `invitation_not_found`): any values will do
        row = type("NoRow", (), {"planned_binding_id": "", "account_user_id": "", "max_role": "", "org_id": "", "project_id": None})()
    return values_for("consume", pin["host_id"], **{
        "invitation_id": plain, "binding_id": row.planned_binding_id, "pin_type": pin.get("pin_type"), "pin_id": pin["pin_id"], "account_id": row.account_user_id, "role": row.max_role,
        "scope_hash": gp.scope_hash(row.org_id, [] if row.project_id is None else [row.project_id]), "app_key_hash": pin["app_key_hash"], "host_instance_nonce": pin["host_instance_nonce"], **over})


def confirm_values(c, **over) -> dict:
    """The signed values of the confirmation of a consumed binding `c` — all twelve of the contract (`c.plain` is the invitation's id as the door has it)."""
    host = over.pop("host_id", c.pin["host_id"])
    return values_for("confirm", host, **{
        "invitation_id": c.plain, "binding_id": c.binding_id, "pin_type": c.pin.get("pin_type"), "pin_id": c.pin["pin_id"], "account_id": c.account_user_id, "role": c.max_role,
        "scope_hash": gp.scope_hash(c.org_id, [] if c.project_id is None else [c.project_id]), "app_key_hash": c.pin["app_key_hash"], "host_instance_nonce": c.pin["host_instance_nonce"],
        "generation": c.generation, "attempt_handle": c.attempt_handle, **over})


def default_values(op: str, host_id: str, **over) -> dict:
    v = {n: f"{n}-value" for n in gp.MESSAGE_FIELDS[op]}
    v["host_id"] = host_id
    v.update(over)
    return v


async def evidence(w, op: str, host_id: str, values: dict, *, kind: str = "se", priv=None) -> dict:
    """What a computer sends: a nonce the server issued, and for `se` the signature of this operation's message under `priv`."""
    priv = priv or ATTESTED
    ch = await challenge(w, host_id, kid(priv) if kind == "se" else None)
    nonce = ch["nonce"]
    if kind == "password":
        return {"nonce": nonce, "kind": "password"}
    m = gp.operation_message(op, values, kid(priv), bytes.fromhex(nonce))
    return {"nonce": nonce, "kind": "se", "key_id": kid(priv), "sig": sign(priv, m)}


async def decide_for(w, op: str, host_id: str, *, values: dict | None = None, weak: bool = False, kind: str = "se", priv=None) -> gp.Presence:
    """A real `Presence` (committed): `weak=True` signs with the key that is NOT attested (so `requires_approver` is true), `kind="password"` sends a password evidence."""
    if priv is None:
        priv = UNATTESTED if weak else ATTESTED
    await put_key(w, ATTESTED, "attested")
    await put_key(w, UNATTESTED, "unattested")
    values = values or default_values(op, host_id)
    ev = await evidence(w, op, host_id, values, kind=kind, priv=priv)
    async with w.Session() as s:
        p = await gp.decide(s, op=op, host_id=host_id, values=values, evidence=ev)
        await s.commit()
    return p
