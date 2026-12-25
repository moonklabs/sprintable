"""[SID:5153 · session door] The contract `contracts/session-door-v1.md` and its vectors `contracts/session-door-v1-vectors.json`.

The vectors are made HERE, by this file's own reference code (stdlib `hmac` / `hashlib` + `cryptography` for the one P-256 signature), and this test recomputes every one of them and compares:
a vector that was edited by hand, or a rule that was changed in one place only, is RED. The supervisor (the app repository) replays the same vectors in TypeScript from a pinned copy of this file (contracts/door-pin.json
there) — a different answer on either side is RED on that side. `python backend/tests/test_5153_session_door_contract.py --write` rewrites the vectors file (a review reads the diff of the JSON, never trusts the test alone).

Nothing here touches the database, the network or the server's code: the door itself is not built yet (the server side is a later piece).
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import struct
import sys
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

ROOT = Path(__file__).resolve().parents[2]
VECTORS = ROOT / "contracts" / "session-door-v1-vectors.json"
CONTRACT = ROOT / "contracts" / "session-door-v1.md"

VERSION = 1
NONCE_LEN = 32
RECORD_PAYLOAD_MAX = 262_144
FRAME_MAX = 1 + 8 + 4 + RECORD_PAYLOAD_MAX + 32  # the largest channel message: a RECORD
T_HELLO, T_PROOF, T_RECORD = 1, 2, 3
LABEL_PROOF = {"server": b"door-v1-srv", "supervisor": b"door-v1-sup"}
LABEL_KEY = {"srv2sup": b"door-v1-key-srv2sup", "sup2srv": b"door-v1-key-sup2srv"}

ERROR_WORDS = [
    "bad_request", "unknown_op", "too_large", "not_ready", "rate_limited", "plan_limit", "internal",
    "presence_missing", "presence_stale", "presence_bad_signature",
    "invitation_unknown", "invitation_expired", "invitation_locked", "invitation_revoked",
    "tuple_mismatch", "binding_unknown", "generation_mismatch", "lease_expired", "handle_mismatch",
    "approver_required", "binding_revoked", "membership_gone",
    "scope_forbidden", "role_forbidden", "pin_type_forbidden", "pin_reused",
    "approver_missing", "approver_unknown", "approval_bad_signature", "not_pending",
    "secret_request_unknown", "secret_request_not_open",
]
OPS = [
    "presence_challenge", "presence_key_register", "create_invitation", "consume", "confirm", "abort",
    "issue_session", "refresh_session", "list_bindings", "revoke", "snapshot", "set_approver_pins", "approve_binding",
    "authorize_secret_op", "open_secret_op_requests",
]
INVITATION_ID = re.compile(r"^[0-9a-f]{32}$")
U64_STRING = re.compile(r"^(0|[1-9][0-9]{0,19})$")
SEQ_LIMIT = 2**53 - 1  # both sides: a record number at or above this closes the channel (the TypeScript machine's own limit)

# The rules whose WORDS decide a security outcome. Each is written once here and must appear verbatim, as a line `- **R<n>** <text>`, in the page (a change on one side only is RED).
RULES = [
    "A `password` presence always gives `requires_approver = true`.",
    "A signature counts as Touch ID only if the key named by `presence.key_id` is `attested` when the operation is decided — the `key_state` that `presence_challenge` answered is a hint and is never used for the decision.",
    "`key_id` is `SHA-256` of the public key's X9.62 bytes (hex) — a caller never chooses it (a registration that sends one is `bad_request`; a `presence.key_id` that is not the hash of the registered public key is `presence_bad_signature`), so one `key_id` is one public key for ever; registering it again is a no-op and never changes its state.",
    "A key is `attested` only when the owner's phone (`approver` DeviceKey) approved that `key_id`; a key in any other state is treated as `password`.",
    "Every operation that needs a presence signs its own message (§2.2): the signature covers the operation name, the evidence's `kind` and `key_id`, every value of that operation's field list and the server's nonce — and the server uses no value from the request that is not in that list.",
    "Counters of 64 bits (`generation`) travel as decimal strings; both senders write every other number as plain digits (no fraction, exponent, sign or leading zero) — a receiver that can see the text rejects anything else, a receiver that cannot (JSON.parse) accepts exactly the integers of the allowed range; a boolean, a string or a non-integer where a number is wanted is `bad_request`.",
    "A request whose `id` was already used on this connection, or one that arrives while another is open, closes the channel (no answer is sent).",
    "A refused `confirm` carries `abort: true` exactly when its error is one of the list in §6 (`confirm` aborting errors); every other error leaves `abort: false` — the attempt is still pending and may be tried again.",
    "A registration is accepted only with `kind: \"se\"` and a signature that verifies under the very public key being registered (`password`, no signature or another key's signature is `presence_missing` or `presence_bad_signature`); it registers the key as `unattested` and nothing more.",
    "A nonce is valid once, for 60 seconds from its issue by the server's own clock, for the host it was issued to; the state of the key is read when the operation is decided, not when the nonce was issued.",
]


def decide_requires_approver(kind: str, key_state_of_key_id: str, signature_valid: bool) -> bool | str:
    """what the server writes into `requires_approver` — or the error word when the evidence is not acceptable"""
    if kind == "password":
        return True
    if kind == "se":
        if not signature_valid:
            return "presence_bad_signature"
        return key_state_of_key_id != "attested"
    return "presence_missing"


def key_id_of(public_key_x962: bytes) -> str:
    return hashlib.sha256(public_key_x962).hexdigest()


def lp(x: bytes) -> bytes:
    assert len(x) <= 0xFFFF
    return struct.pack(">H", len(x)) + x


def mac(key: bytes, *parts: bytes) -> bytes:
    return hmac.new(key, b"".join(parts), hashlib.sha256).digest()


def ident(pid: int) -> bytes:
    """what each side means by «that process»: its pid (u32 BE) — the server is the supervisor's DIRECT child, so the server's pid is the child's and the supervisor's is the server's parent pid"""
    return struct.pack(">I", pid)


def hello(nonce: bytes) -> bytes:
    return bytes([T_HELLO, VERSION]) + nonce


def proof(key: bytes, role: str, nonce_asker: bytes, nonce_answerer: bytes, id_srv: bytes, id_sup: bytes) -> bytes:
    return bytes([T_PROOF]) + mac(key, lp(LABEL_PROOF[role]), lp(nonce_asker), lp(nonce_answerer), lp(id_srv), lp(id_sup))


def direction_key(key: bytes, which: str, nonce_srv: bytes, nonce_sup: bytes, id_srv: bytes, id_sup: bytes) -> bytes:
    return mac(key, lp(LABEL_KEY[which]), lp(nonce_srv), lp(nonce_sup), lp(id_srv), lp(id_sup))


def record(k_sender: bytes, seq: int, payload: bytes) -> bytes:
    head = bytes([T_RECORD]) + struct.pack(">QI", seq, len(payload))
    return head + payload + mac(k_sender, head, payload)


def frame(msg: bytes) -> bytes:
    return struct.pack(">I", len(msg)) + msg


def scope_hash(org_id: str, project_ids: list[str]) -> str:
    ps = sorted(project_ids)
    body = b"door-v1-scope" + lp(org_id.encode()) + struct.pack(">H", len(ps)) + b"".join(lp(p.encode()) for p in ps)
    return hashlib.sha256(body).hexdigest()


# The fields each operation's signed message covers, in this order (the page lists the same line per operation; the test requires the words to be equal).
MESSAGE_FIELDS = {
    "consume": ["host_id", "invitation_id", "binding_id", "pin_type", "pin_id", "account_id", "role", "scope_hash", "app_key_hash", "host_instance_nonce"],
    "confirm": ["host_id", "invitation_id", "binding_id", "pin_type", "pin_id", "account_id", "role", "scope_hash", "app_key_hash", "host_instance_nonce", "generation", "attempt_handle"],
    "create_invitation": ["host_id", "kind", "account_ref", "max_role", "org_id", "project_ids", "ttl_s"],
    "presence_key_register": ["host_id", "public_key_x962_hex"],
}
# What the owner's phone signs (§2.5): its DeviceKey over `"door-v1-approval" ‖ lp(op) ‖ lp(key_id) ‖ lp(each value of THAT operation's list) ‖ lp(nonce)`, `key_id` = SHA-256 of the phone's SPKI DER (hex).
APPROVAL_FIELDS = {
    "approve_binding": ["host_id", "binding_id", "pin_type", "pin_id", "account_id", "role", "scope_hash", "app_key_hash", "host_instance_nonce", "generation"],
    "acknowledge_notice": ["host_id", "binding_id", "pin_id", "account_id", "role", "scope_hash"],
    "revoke_notice": ["host_id", "binding_id", "pin_id", "account_id", "role", "scope_hash"],
    "authorize_secret_op": ["host_id", "binding_id", "generation", "request_handle", "op", "agent_id", "args_hash"],
}
SPKI_HEADER = bytes.fromhex("3059301306072a8648ce3d020106082a8648ce3d030107034200")   # SubjectPublicKeyInfo of a P-256 key up to its 0x04 point (26 bytes) — a phone key is this + 65 bytes = 91
# A refused `confirm` says «abort: true» exactly for these errors (the attempt can never succeed); every other error — `handle_mismatch` included: a mistyped handle says nothing about the real attempt, which the lease ends — leaves it false.
CONFIRM_ABORTING = [
    "invitation_unknown", "invitation_expired", "invitation_revoked", "binding_unknown", "binding_revoked", "membership_gone",
    "tuple_mismatch", "generation_mismatch", "lease_expired",
]


def op_message(op: str, values: dict, key_id: str, nonce_hex: str) -> bytes:
    """what a Secure Enclave key signs: the operation, the evidence's own `kind` and `key_id`, every value the server then uses, and the server's nonce"""
    names = MESSAGE_FIELDS[op]
    assert set(values) == set(names), (op, sorted(set(values) ^ set(names)))
    return b"door-v1-presence" + lp(op.encode()) + lp(b"se") + lp(key_id.encode()) + b"".join(lp(str(values[n]).encode()) for n in names) + lp(bytes.fromhex(nonce_hex))


def approval_message(op: str, values: dict, key_id: str, nonce_hex: str) -> bytes:
    """what a phone's DeviceKey signs (§2.5)"""
    names = APPROVAL_FIELDS[op]
    assert set(values) == set(names), (op, sorted(set(values) ^ set(names)))
    return b"door-v1-approval" + lp(op.encode()) + lp(key_id.encode()) + b"".join(lp(str(values[n]).encode()) for n in names) + lp(bytes.fromhex(nonce_hex))


def secret_op_args_hash(op: str, binding_id: str, generation: str, agent_id: str, scope: list[str] | None, expires_at_utc_seconds: str, key_id: str | None) -> str:
    """[SID:5236] `SHA-256("secret-op-v1" ‖ lp(op) ‖ lp(binding_id) ‖ lp(generation) ‖ lp(agent_id) ‖ u16 BE(count) ‖ lp(scope entry)… ‖ lp(expires_at) ‖ lp(key_id))` — the arguments of a secret operation as the phone SHOWS them:
    ids lower-case, scope ascending without repeats, the expiry in UTC to the second as `YYYY-MM-DDTHH:MM:SSZ`; an issue has a scope and an expiry and no key (its key is the empty string), a revoke has a key and neither (empty scope, empty expiry)."""
    entries = sorted(set(scope or []))
    body = b"secret-op-v1" + lp(op.encode()) + lp(binding_id.encode()) + lp(generation.encode()) + lp(agent_id.encode()) + struct.pack(">H", len(entries))
    body += b"".join(lp(x.encode()) for x in entries) + lp(expires_at_utc_seconds.encode()) + lp((key_id or "").encode())
    return hashlib.sha256(body).hexdigest()


class NonceTable:
    """the server's used-nonce table, as the page states it (R10): one use, 60 seconds, one host; the clock is the server's own (a number of seconds is given)"""

    def __init__(self) -> None:
        self.issued: dict[str, tuple[str, float, bool]] = {}

    def issue(self, nonce: str, host_id: str, now: float) -> None:
        self.issued[nonce] = (host_id, now, False)

    def use(self, nonce: str, host_id: str, now: float) -> str | None:
        got = self.issued.get(nonce)
        if got is None or got[0] != host_id or got[2] or now - got[1] > 60:
            return "presence_stale"
        self.issued[nonce] = (got[0], got[1], True)
        return None


def register_signature_error(presence_kind: str, has_sig: bool, verified: bool) -> str | None:
    """R9 after the precheck: a registration is accepted only with `se` and a signature that verifies under the registered key"""
    if presence_kind != "se" or not has_sig:
        return "presence_missing"
    return None if verified else "presence_bad_signature"


def register_precheck(args: dict, presence: dict) -> str | None:
    """the checks on a registration's wire objects BEFORE the signature: the error word, or None"""
    if presence.get("kind") != "se":
        return "presence_missing"
    if "key_id" in args:
        return "bad_request"
    if not presence.get("sig"):
        return "presence_missing"
    if presence.get("key_id") != key_id_of(bytes.fromhex(args["public_key_x962"])):
        return "presence_bad_signature"
    return None


def build() -> dict:
    key = bytes(range(32))
    n_sup = bytes(range(0x20, 0x40))
    n_srv = bytes(range(0x40, 0x60))
    pid_srv, pid_sup = 4242, 1313
    i_srv, i_sup = ident(pid_srv), ident(pid_sup)
    p_srv = proof(key, "server", n_sup, n_srv, i_srv, i_sup)
    p_sup = proof(key, "supervisor", n_srv, n_sup, i_srv, i_sup)
    k_s2u = direction_key(key, "srv2sup", n_srv, n_sup, i_srv, i_sup)
    k_u2s = direction_key(key, "sup2srv", n_srv, n_sup, i_srv, i_sup)
    ready = json.dumps({"v": 1, "push": "ready", "server_gen_id": "0123456789abcdef0123456789abcdef"}, separators=(",", ":")).encode()
    snap = json.dumps({"v": 1, "id": 1, "op": "snapshot", "args": {"host_id": "host-0001"}}, separators=(",", ":")).encode()
    rec_srv = record(k_s2u, 0, ready)
    rec_sup = record(k_u2s, 0, snap)
    flipped = bytearray(rec_srv)
    flipped[-1] ^= 1
    bad_seq = record(k_s2u, 5, ready)  # a record that skips numbers 1..4 (the first one received must be 0)
    handshake = {
        "key_hex": key.hex(), "nonce_supervisor_hex": n_sup.hex(), "nonce_server_hex": n_srv.hex(),
        "pid_server": pid_srv, "pid_supervisor": pid_sup, "id_server_hex": i_srv.hex(), "id_supervisor_hex": i_sup.hex(),
        "hello_supervisor_hex": hello(n_sup).hex(), "hello_server_hex": hello(n_srv).hex(),
        "proof_server_hex": p_srv.hex(), "proof_supervisor_hex": p_sup.hex(),
        "key_srv2sup_hex": k_s2u.hex(), "key_sup2srv_hex": k_u2s.hex(),
        "record_server_seq0": {"payload_utf8": ready.decode(), "record_hex": rec_srv.hex(), "frame_hex": frame(rec_srv).hex()},
        "record_supervisor_seq0": {"payload_utf8": snap.decode(), "record_hex": rec_sup.hex(), "frame_hex": frame(rec_sup).hex()},
    }
    negatives = [
        {"name": "the server's proof sent back to the server (reflected)", "to": "server", "after": "hello_exchanged", "message_hex": p_srv.hex(), "closes_because": "bad_proof"},
        {"name": "a record before both proofs", "to": "supervisor", "after": "hello_exchanged", "message_hex": rec_srv.hex(), "closes_because": "record_before_auth"},
        {"name": "a record with one bit of its MAC flipped", "to": "supervisor", "after": "open", "message_hex": bytes(flipped).hex(), "closes_because": "bad_mac"},
        {"name": "the same record twice (second one)", "to": "supervisor", "after": "open_and_seq0_received", "message_hex": rec_srv.hex(), "closes_because": "bad_seq"},
        {"name": "a record that skips numbers (first one received is 5)", "to": "supervisor", "after": "open", "message_hex": bad_seq.hex(), "closes_because": "bad_seq"},
        {"name": "a hello of another version", "to": "server", "after": "start", "message_hex": (bytes([T_HELLO, 2]) + n_sup).hex(), "closes_because": "bad_version"},
        {"name": "a frame of length 0", "frame_hex": "00000000", "reader_closes_because": "bad_frame"},
        {"name": "a frame announcing one byte more than the largest message", "frame_hex": struct.pack(">I", FRAME_MAX + 1).hex(), "reader_closes_because": "too_long"},
    ]
    org = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"
    projects = ["22222222-2222-4222-8222-222222222222"]  # (v1: a request names ONE project or none — the scope-hash vector below keeps a list of two because the function takes any list)
    t = {
        "host_id": "host-0001", "invitation_id": "00112233445566778899aabbccddeeff", "binding_id": "11111111-2222-4333-8444-555555555555",
        "pin_type": "workspace", "pin_id": "pin-0001", "account_id": "66666666-7777-4888-9999-aaaaaaaaaaaa", "role": "member",
        "scope_hash": scope_hash(org, projects), "app_key_hash": "ab" * 32, "host_instance_nonce": "c3" * 16,
    }
    nonce_hex = "0f" * 16
    priv = ec.derive_private_key(0x1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE12345678, ec.SECP256R1())
    pub = priv.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    kid = key_id_of(pub)
    ecd = ec.ECDSA(hashes.SHA256())

    def case(op: str, values: dict, bads: list[tuple[str, str, dict, str, str]]) -> dict:
        m = op_message(op, values, kid, nonce_hex)
        return {
            "fields": MESSAGE_FIELDS[op], "values": values, "message_hex": m.hex(), "signature_der_hex": priv.sign(m, ecd).hex(),
            "must_not_verify": [{"name": n, "message_hex": op_message(op if o is None else o, v, k, nn).hex()} for n, o, v, k, nn in bads],
        }

    cons = {k: t[k] for k in MESSAGE_FIELDS["consume"]}
    conf = {**{k: t[k] for k in MESSAGE_FIELDS["confirm"] if k in t}, "generation": "1", "attempt_handle": "d4" * 16}
    inv = {"host_id": "host-0001", "kind": "invited", "account_ref": "device_only:Studio Mac", "max_role": "member", "org_id": org, "project_ids": ",".join(sorted(projects)), "ttl_s": "600"}
    reg = {"host_id": "host-0001", "public_key_x962_hex": pub.hex()}
    other_kid = "00" * 32
    presence = {
        "nonce_hex": nonce_hex, "public_key_x962_hex": pub.hex(), "key_id_hex": kid, "task": t,
        "consume": case("consume", cons, [
            ("another op", "confirm", {**conf}, kid, nonce_hex), ("another nonce", None, cons, kid, "f0" * 16), ("another role", None, {**cons, "role": "admin"}, kid, nonce_hex),
            ("another key hash", None, {**cons, "app_key_hash": "cd" * 32}, kid, nonce_hex), ("another pin", None, {**cons, "pin_id": "pin-0002"}, kid, nonce_hex),
            ("another host instance", None, {**cons, "host_instance_nonce": "00" * 16}, kid, nonce_hex), ("another key id in the evidence", None, cons, other_kid, nonce_hex),
        ]),
        "confirm": case("confirm", conf, [
            ("another generation", None, {**conf, "generation": "2"}, kid, nonce_hex), ("another attempt handle", None, {**conf, "attempt_handle": "00" * 16}, kid, nonce_hex),
            ("another pin", None, {**conf, "pin_id": "pin-0002"}, kid, nonce_hex), ("another host instance", None, {**conf, "host_instance_nonce": "00" * 16}, kid, nonce_hex),
        ]),
        "create_invitation": case("create_invitation", inv, [
            ("another ttl", None, {**inv, "ttl_s": "900"}, kid, nonce_hex), ("another account", None, {**inv, "account_ref": "device_only:Other"}, kid, nonce_hex),
            ("another role", None, {**inv, "max_role": "admin"}, kid, nonce_hex), ("no project", None, {**inv, "project_ids": ""}, kid, nonce_hex),
            ("another org", None, {**inv, "org_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc"}, kid, nonce_hex),
        ]),
        "register": {
            **case("presence_key_register", reg, [("another host", None, {**reg, "host_id": "host-0002"}, kid, nonce_hex), ("another public key in the message", None, {**reg, "public_key_x962_hex": ec.derive_private_key(7, ec.SECP256R1()).public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint).hex()}, kid, nonce_hex)]),
            "precheck": [
                {"args": {"host_id": "host-0001", "public_key_x962": pub.hex()}, "presence_key_id": kid, "presence_sig": True, "result": None},
                {"args": {"host_id": "host-0001", "public_key_x962": pub.hex()}, "presence_key_id": kid, "presence_sig": False, "result": "presence_missing"},
                {"args": {"host_id": "host-0001", "public_key_x962": pub.hex()}, "presence_key_id": other_kid, "presence_sig": True, "result": "presence_bad_signature"},
                {"args": {"host_id": "host-0001", "public_key_x962": pub.hex(), "key_id": kid}, "presence_key_id": kid, "presence_sig": True, "result": "bad_request"},
                {"args": {"host_id": "host-0001", "public_key_x962": pub.hex()}, "presence_key_id": kid, "presence_kind": "password", "presence_sig": True, "result": "presence_missing"},
            ],
            "signature_outcome": [
                {"presence_kind": "se", "has_sig": True, "verified": True, "result": None},
                {"presence_kind": "se", "has_sig": True, "verified": False, "result": "presence_bad_signature"},
                {"presence_kind": "se", "has_sig": False, "verified": False, "result": "presence_missing"},
                {"presence_kind": "password", "has_sig": True, "verified": True, "result": "presence_missing"},
            ],
            "foreign_signature_der_hex": ec.derive_private_key(7, ec.SECP256R1()).sign(op_message("presence_key_register", reg, kid, nonce_hex), ecd).hex(),
        },
        "decision": [
            {"kind": "password", "key_state_of_key_id": "attested", "signature_valid": True, "result": True},
            {"kind": "se", "key_state_of_key_id": "attested", "signature_valid": True, "result": False},
            {"kind": "se", "key_state_of_key_id": "unattested", "signature_valid": True, "result": True},
            {"kind": "se", "key_state_of_key_id": "none", "signature_valid": True, "result": True},
            {"kind": "se", "key_state_of_key_id": "attested", "signature_valid": False, "result": "presence_bad_signature"},
            {"kind": "none", "key_state_of_key_id": "attested", "signature_valid": True, "result": "presence_missing"},
        ],
        "confirm_aborting": CONFIRM_ABORTING,
        "key_state_read_at_decision": {"note": "R10: the challenge said `attested`, the key was un-attested before the decision → `requires_approver` is true (decide_requires_approver is called with the state AT the decision)", "challenge_key_state": "attested", "state_at_decision": "unattested", "result": True},
        "note": "a signature is ECDSA P-256 over the MESSAGE (the scheme hashes it with SHA-256); a verifier checks it against this very public key; ECDSA signatures are not deterministic — only the verification result is a vector",
    }
    phone = ec.derive_private_key(0x5216B0A5E5216B0A5E5216B0A5E5216B0A5E5216B0A5E5216B0A5E5216B00001, ec.SECP256R1())
    spki = phone.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    assert len(spki) == 91 and spki[:26] == SPKI_HEADER
    phone_kid = key_id_of(spki)
    appr = {k: t[k] for k in APPROVAL_FIELDS["approve_binding"] if k in t}
    appr["generation"] = "1"
    note = {k: t[k] for k in APPROVAL_FIELDS["acknowledge_notice"]}
    approval_nonce = "1e" * 16

    def acase(op: str, values: dict, bads: list[tuple[str, str | None, dict, str, str]]) -> dict:
        m = approval_message(op, values, phone_kid, approval_nonce)
        return {
            "fields": APPROVAL_FIELDS[op], "values": values, "message_hex": m.hex(), "signature_der_hex": phone.sign(m, ecd).hex(),
            "must_not_verify": [{"name": n, "message_hex": approval_message(op if o is None else o, v, k, nn).hex()} for n, o, v, k, nn in bads],
        }

    # [SID:5236] the phone's «yes» to one secret operation: a binding at a generation, a request, an agent, and the hash of ALL the arguments the phone showed
    so = {
        "binding": "11111111-2222-4333-8444-555555555555", "agent": "99999999-8888-4777-8666-555555555555", "key": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "expiry": "2027-06-30T12:00:00Z",
        "scope": ["docs", "stories"], "handle": "0123456789abcdef0123456789abcdef",
    }
    so_issue = secret_op_args_hash("agent_key_issue", so["binding"], "1", so["agent"], so["scope"], so["expiry"], None)
    so_revoke = secret_op_args_hash("agent_key_revoke", so["binding"], "1", so["agent"], None, "", so["key"])
    secret = {k: t[k] for k in ("host_id",)} | {"binding_id": so["binding"], "generation": "1", "request_handle": so["handle"], "op": "agent_key_issue", "agent_id": so["agent"], "args_hash": so_issue}
    secret_op = {
        "hash_note": "ids lower-case · scope ascending without repeats · expiry UTC to the second `YYYY-MM-DDTHH:MM:SSZ` (cut, never rounded) · an issue has no key (empty) · a revoke has a key and an empty scope and expiry",
        "issue": {"op": "agent_key_issue", "binding_id": so["binding"], "generation": "1", "agent_id": so["agent"], "scope": so["scope"], "expires_at": so["expiry"], "key_id": None, "args_hash_hex": so_issue},
        "revoke": {"op": "agent_key_revoke", "binding_id": so["binding"], "generation": "1", "agent_id": so["agent"], "scope": None, "expires_at": "", "key_id": so["key"], "args_hash_hex": so_revoke},
        "same_hash": [
            {"name": "the scope in another order and with a repeat", "scope": ["stories", "docs", "docs"], "expires_at": so["expiry"], "args_hash_hex": so_issue},
        ],
        "other_hash": [
            {"name": "one more tool", "args_hash_hex": secret_op_args_hash("agent_key_issue", so["binding"], "1", so["agent"], so["scope"] + ["agents"], so["expiry"], None)},
            {"name": "another second", "args_hash_hex": secret_op_args_hash("agent_key_issue", so["binding"], "1", so["agent"], so["scope"], "2027-06-30T12:00:01Z", None)},
            {"name": "another generation", "args_hash_hex": secret_op_args_hash("agent_key_issue", so["binding"], "2", so["agent"], so["scope"], so["expiry"], None)},
            {"name": "another agent", "args_hash_hex": secret_op_args_hash("agent_key_issue", so["binding"], "1", "99999999-8888-4777-8666-555555555556", so["scope"], so["expiry"], None)},
            {"name": "the revoke of a key instead", "args_hash_hex": so_revoke},
        ],
        "limits": {"request_open_s": 60, "approval_valid_s": 60, "request_gap_s": 10, "expiry_max_days": 365},
    }
    approval = {
        "nonce_hex": approval_nonce, "phone_spki_hex": spki.hex(), "key_id_hex": phone_kid,
        "approve_binding": acase("approve_binding", appr, [
            ("another generation", None, {**appr, "generation": "2"}, phone_kid, approval_nonce), ("another role", None, {**appr, "role": "admin"}, phone_kid, approval_nonce),
            ("another pin", None, {**appr, "pin_id": "pin-0002"}, phone_kid, approval_nonce), ("another key hash", None, {**appr, "app_key_hash": "cd" * 32}, phone_kid, approval_nonce),
            ("another binding", None, {**appr, "binding_id": "11111111-2222-4333-8444-555555555556"}, phone_kid, approval_nonce), ("another nonce", None, appr, phone_kid, "f0" * 16),
            ("another key id in the message", None, appr, "00" * 32, approval_nonce),
        ]),
        "acknowledge_notice": acase("acknowledge_notice", note, [
            ("another binding", None, {**note, "binding_id": "11111111-2222-4333-8444-555555555556"}, phone_kid, approval_nonce),
            ("the revocation's message", "revoke_notice", note, phone_kid, approval_nonce),
        ]),
        "revoke_notice": acase("revoke_notice", note, [("the acknowledgement's message", "acknowledge_notice", note, phone_kid, approval_nonce)]),
        "authorize_secret_op": acase("authorize_secret_op", secret, [
            ("another hash", None, {**secret, "args_hash": so_revoke}, phone_kid, approval_nonce), ("another request", None, {**secret, "request_handle": "f" * 32}, phone_kid, approval_nonce),
            ("another generation", None, {**secret, "generation": "2"}, phone_kid, approval_nonce), ("another agent", None, {**secret, "agent_id": "99999999-8888-4777-8666-555555555556"}, phone_kid, approval_nonce),
            ("another operation", None, {**secret, "op": "agent_key_revoke"}, phone_kid, approval_nonce), ("an approval of a binding", "approve_binding", appr, phone_kid, approval_nonce),
        ]),
        "spki_valid": [spki.hex()],
        "spki_invalid": {
            "short": spki.hex()[:-2], "wrong_header": "00" + spki.hex()[2:], "upper_case": spki.hex().upper(), "off_the_curve": spki.hex()[:-2] + format((spki[-1] + 1) % 256, "02x"), "empty": "",
        },
        "pins_max": 16,
        "note": "the signature is ECDSA P-256 over the MESSAGE (SHA-256); the verifier holds the phone's SPKI (the host's `approver` pin) and `key_id` is SHA-256 of that SPKI, hex; signatures are not deterministic — only the verification result is a vector",
    }
    scope = {
        "org_id": "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", "project_ids": ["22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111"],
        "scope_hash_hex": scope_hash("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", ["22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111"]),
        "same_for_reordered_projects": True,
        "note": "the function takes any list (the hash is over the sorted ids); a v1 invitation names at most ONE project (section 3), so these two-id vectors check the function, not a request",
        "other_for_one_project_less": scope_hash("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", ["11111111-1111-4111-8111-111111111111"]),
    }
    invitation = {
        "wire": "32 lowercase hex = 128 bits",
        "valid": ["00112233445566778899aabbccddeeff", "ffffffffffffffffffffffffffffffff"],
        "invalid": [
            "00112233445566778899AABBCCDDEEFF", "00112233445566778899aabbccddeef", "00112233445566778899aabbccddeeff0",
            "0011-2233-4455-6677-8899-aabb-ccdd-eeff", "00112233445566778899aabbccddeefg", "", " 00112233445566778899aabbccddeeff",
        ],
        "display_of": {"00112233445566778899aabbccddeeff": "0011-2233-4455-6677-8899-AABB-CCDD-EEFF"},
    }
    # the display name of a device-only person (contract §3): the outer whitespace is cut, the rest is kept AS SENT (no normalisation, no cut), and the length is counted in code points (Python `len`): 1..80
    names = {
        "rule": "name = sent.strip() (Python); valid iff 1 <= len(name) <= 80 code points; the stored and returned name is `name`, byte for byte",
        "cases": [
            {"name": "80 emoji pass", "repeat": {"text": "\U0001F600", "count": 80}, "code_points": 80, "valid": True},
            {"name": "81 emoji are refused", "repeat": {"text": "\U0001F600", "count": 81}, "code_points": 81, "valid": False},
            {"name": "a decomposed accent is kept as sent", "text": "e\u0301", "code_points": 2, "valid": True, "stored": "e\u0301"},
            {"name": "outer whitespace is cut, inner is kept", "text": "  Kim  Lee ", "code_points": 8, "valid": True, "stored": "Kim  Lee"},
            {"name": "only whitespace is empty", "text": "   ", "code_points": 0, "valid": False},
        ],
    }
    return {
        "_about": "[SID:5153 · session door v1] vectors of contracts/session-door-v1.md — made by backend/tests/test_5153_session_door_contract.py (`--write`), recomputed by that test; the supervisor replays them from a pinned copy.",
        "version": 1,
        "constants": {"record_payload_max": RECORD_PAYLOAD_MAX, "frame_message_max": FRAME_MAX, "nonce_len": NONCE_LEN, "mac_len": 32},
        "handshake": handshake, "negative": negatives, "presence": presence, "approval": approval, "secret_op": secret_op, "scope_hash": scope, "invitation_id": invitation, "display_name": names,
        "ops": OPS, "error_words": ERROR_WORDS, "rules": RULES,
        "nonce_scenarios": [
            {"name": "used once", "steps": [{"do": "issue", "nonce": "aa" * 16, "host": "host-0001", "at": 0}, {"do": "use", "nonce": "aa" * 16, "host": "host-0001", "at": 30}], "expect": [None]},
            {"name": "used twice", "steps": [{"do": "issue", "nonce": "aa" * 16, "host": "host-0001", "at": 0}, {"do": "use", "nonce": "aa" * 16, "host": "host-0001", "at": 1}, {"do": "use", "nonce": "aa" * 16, "host": "host-0001", "at": 2}], "expect": [None, "presence_stale"]},
            {"name": "used after 60 seconds", "steps": [{"do": "issue", "nonce": "aa" * 16, "host": "host-0001", "at": 0}, {"do": "use", "nonce": "aa" * 16, "host": "host-0001", "at": 61}], "expect": ["presence_stale"]},
            {"name": "used at exactly 60 seconds", "steps": [{"do": "issue", "nonce": "aa" * 16, "host": "host-0001", "at": 0}, {"do": "use", "nonce": "aa" * 16, "host": "host-0001", "at": 60}], "expect": [None]},
            {"name": "used for another host", "steps": [{"do": "issue", "nonce": "aa" * 16, "host": "host-0001", "at": 0}, {"do": "use", "nonce": "aa" * 16, "host": "host-0002", "at": 1}], "expect": ["presence_stale"]},
            {"name": "never issued", "steps": [{"do": "use", "nonce": "bb" * 16, "host": "host-0001", "at": 1}], "expect": ["presence_stale"]},
        ],
        "numbers": {
            "id_valid": [0, 1, 4294967295], "id_invalid": [-1, 4294967296, 1.5, True, "1", None],
            "id_invalid_by_text_only": ["1.0", "1e0", "01", "+1"],
            "u64_string_valid": ["0", "1", "9007199254740993", "18446744073709551615"], "u64_string_invalid": ["", "01", "-1", "18446744073709551616", "1e3", " 1"],
            "seq_limit": SEQ_LIMIT,
        },
        "response_shapes": {
            "ok": {"v": 1, "id": 7, "ok": True, "result": {}},
            "error": {"v": 1, "id": 7, "ok": False, "err": "generation_mismatch"},
            "confirm_refused": {"v": 1, "id": 7, "ok": False, "err": "generation_mismatch", "abort": True},
            "abort_noop": {"v": 1, "id": 7, "ok": True, "result": {"aborted": False}},
            "push_ready": {"v": 1, "push": "ready", "server_gen_id": "0123456789abcdef0123456789abcdef"},
            "push_revoke": {"v": 1, "push": "revoke", "binding_id": "11111111-2222-4333-8444-555555555555", "pin_id": "pin-0001", "generation": "7"},
            "approve_binding_ok": {"v": 1, "id": 7, "ok": True, "result": {"binding_id": "11111111-2222-4333-8444-555555555555", "generation": "1", "state": "approved"}},
            "snapshot_ok": {"v": 1, "id": 3, "ok": True, "result": {"taken_at_ms": 1800000000000, "bindings": [{"binding_id": "11111111-2222-4333-8444-555555555555", "pin_id": "pin-1", "app_key_hash": "a" * 64, "org_id": "44444444-2222-4222-8222-222222222222", "project_ids": ["55555555-2222-4222-8222-222222222222"], "state": "confirmed", "generation": "1"}]}},
            "list_bindings_ok": {"v": 1, "id": 4, "ok": True, "result": {"bindings": [{"binding_id": "11111111-2222-4333-8444-555555555555", "pin_id": "pin-1", "kind": "workspace", "account": {"user_id": "22222222-2222-4222-8222-222222222222", "display_name": "Anna", "device_only": True}, "role": "member", "org_id": "44444444-2222-4222-8222-222222222222", "project_ids": ["55555555-2222-4222-8222-222222222222"], "state": "confirmed", "generation": "1", "requires_approver": True, "created_at_ms": 1800000000000}]}},
        },
        "request_shapes": {"create_invitation_project_ids": {"max": 1, "valid": [[], ["55555555-2222-4222-8222-222222222222"]], "bad_request": [["55555555-2222-4222-8222-222222222222", "66666666-2222-4222-8222-222222222222"]]}, "approve_binding": {"args": APPROVAL_FIELDS["approve_binding"] + ["approval"], "approval": ["nonce", "key_id", "sig"], "approval_nonce_hex_len": 32, "approval_key_id_hex_len": 64, "check_order": ["bad_request", "approver_missing", "presence_stale", "approver_missing", "approval_bad_signature", "presence_stale", "approver_unknown", "approval_bad_signature", "binding_unknown", "not_pending", "tuple_mismatch"], "nonce_spent_at_step": 6,
            "nonce_scenarios": [
                {"name": "a nonce read by an approval that failed a later check is spent", "steps": [{"do": "issue", "nonce": "aa" * 16, "host": "host-0001", "at": 0}, {"do": "approve_binding", "nonce": "aa" * 16, "host": "host-0001", "at": 1, "key": "not on the host's list"}, {"do": "approve_binding", "nonce": "aa" * 16, "host": "host-0001", "at": 2, "key": "on the host's list"}], "expect": ["approver_unknown", "presence_stale"]},
                {"name": "a request that failed before step 6 does not spend the nonce", "steps": [{"do": "issue", "nonce": "aa" * 16, "host": "host-0001", "at": 0}, {"do": "approve_binding", "nonce": "aa" * 16, "host": "host-0001", "at": 1, "key": "empty"}, {"do": "approve_binding", "nonce": "aa" * 16, "host": "host-0001", "at": 2, "key": "on the host's list"}], "expect": ["approver_missing", None]},
            ]}},
    }


def _dump(d: dict) -> str:
    return json.dumps(d, indent=2, ensure_ascii=False) + "\n"


def test_vectors_file_is_what_the_reference_code_makes():
    mine = build()
    have = json.loads(VECTORS.read_text(encoding="utf-8"))
    # the signature is the one non-deterministic value: it must VERIFY (below); every other byte is compared
    for part in ("consume", "confirm", "create_invitation", "register"):
        mine["presence"][part]["signature_der_hex"] = have["presence"][part]["signature_der_hex"]
    mine["presence"]["register"]["foreign_signature_der_hex"] = have["presence"]["register"]["foreign_signature_der_hex"]
    for part in APPROVAL_FIELDS:
        mine["approval"][part]["signature_der_hex"] = have["approval"][part]["signature_der_hex"]
    assert have == mine


def test_display_name_vectors_follow_the_rule():
    cases = json.loads(VECTORS.read_text(encoding="utf-8"))["display_name"]["cases"]
    assert len(cases) >= 5
    for c in cases:
        sent = c["repeat"]["text"] * c["repeat"]["count"] if "repeat" in c else c["text"]
        name = sent.strip()
        assert len(name) == c["code_points"], c["name"]
        assert (1 <= len(name) <= 80) is c["valid"], c["name"]
        if "stored" in c:
            assert name == c["stored"], c["name"]


def _verifies(pub, sig_hex: str, msg_hex: str) -> bool:
    try:
        pub.verify(bytes.fromhex(sig_hex), bytes.fromhex(msg_hex), ec.ECDSA(hashes.SHA256()))
        return True
    except Exception:  # noqa: BLE001 — InvalidSignature
        return False


def test_presence_signatures_verify_and_changed_messages_do_not():
    p = json.loads(VECTORS.read_text(encoding="utf-8"))["presence"]
    pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), bytes.fromhex(p["public_key_x962_hex"]))
    assert p["key_id_hex"] == key_id_of(bytes.fromhex(p["public_key_x962_hex"]))
    seen = set()
    for op in ("consume", "confirm", "create_invitation", "register"):
        q = p[op]
        assert _verifies(pub, q["signature_der_hex"], q["message_hex"]), op
        assert q["fields"] == MESSAGE_FIELDS["presence_key_register" if op == "register" else op]
        assert q["message_hex"] not in seen  # (no operation's message is another's: the op name is inside)
        seen.add(q["message_hex"])
        assert q["must_not_verify"], op
        for bad in q["must_not_verify"]:
            assert not _verifies(pub, q["signature_der_hex"], bad["message_hex"]), (op, bad["name"])
    # a signature made for one operation is nothing in another
    for a, b in (("create_invitation", "consume"), ("consume", "confirm"), ("register", "create_invitation")):
        assert not _verifies(pub, p[a]["signature_der_hex"], p[b]["message_hex"]), (a, b)
    for c in p["register"]["precheck"]:
        assert register_precheck(c["args"], {"kind": c.get("presence_kind", "se"), "key_id": c["presence_key_id"], **({"sig": "00"} if c["presence_sig"] else {})}) == c["result"], c
    for c in p["register"]["signature_outcome"]:
        assert register_signature_error(c["presence_kind"], c["has_sig"], c["verified"]) == c["result"], c
    assert _verifies(pub, p["register"]["signature_der_hex"], p["register"]["message_hex"]) is True  # (the verified=True case is this one)
    d = p["key_state_read_at_decision"]
    now = decide_requires_approver("se", d["state_at_decision"], True)
    assert now == d["result"] is True
    assert decide_requires_approver("se", d["challenge_key_state"], True) is False  # (the stale state WOULD have let it through: that is what the rule forbids)
    foreign = p["register"]["foreign_signature_der_hex"]  # (made by ANOTHER private key over the very message: it must not verify under the supplied public key)
    assert not _verifies(pub, foreign, p["register"]["message_hex"])
    assert _verifies(ec.derive_private_key(7, ec.SECP256R1()).public_key(), foreign, p["register"]["message_hex"])  # (it is a real signature, of ANOTHER key)
    # the nonce rules, scenario by scenario
    for sc in json.loads(VECTORS.read_text(encoding="utf-8"))["nonce_scenarios"]:
        nt, got = NonceTable(), []
        for st in sc["steps"]:
            if st["do"] == "issue":
                nt.issue(st["nonce"], st["host"], st["at"])
            else:
                got.append(nt.use(st["nonce"], st["host"], st["at"]))
        assert got == sc["expect"], sc["name"]


def test_the_decision_table_is_what_the_reference_function_says():
    for c in json.loads(VECTORS.read_text(encoding="utf-8"))["presence"]["decision"]:
        assert decide_requires_approver(c["kind"], c["key_state_of_key_id"], c["signature_valid"]) == c["result"], c
    # no case reaches «not required» except a valid signature of an ATTESTED key
    for kind in ("password", "se", "none"):
        for st in ("none", "unattested", "attested"):
            for ok in (True, False):
                r = decide_requires_approver(kind, st, ok)
                assert (r is False) == (kind == "se" and st == "attested" and ok), (kind, st, ok, r)


def test_approval_signatures_verify_and_changed_messages_do_not():
    a = json.loads(VECTORS.read_text(encoding="utf-8"))["approval"]
    spki = bytes.fromhex(a["phone_spki_hex"])
    assert len(spki) == 91 and spki[:26] == SPKI_HEADER and a["key_id_hex"] == key_id_of(spki)
    pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), spki[26:])
    seen = set()
    for op in APPROVAL_FIELDS:
        q = a[op]
        assert q["fields"] == APPROVAL_FIELDS[op]
        assert _verifies(pub, q["signature_der_hex"], q["message_hex"]), op
        assert q["message_hex"] not in seen
        seen.add(q["message_hex"])
        assert q["must_not_verify"], op
        for bad in q["must_not_verify"]:
            assert not _verifies(pub, q["signature_der_hex"], bad["message_hex"]), (op, bad["name"])
    # (an approval is nothing as a presence signature and the other way round: the tags differ)
    p = json.loads(VECTORS.read_text(encoding="utf-8"))["presence"]
    assert all(a[op]["message_hex"].startswith(b"door-v1-approval".hex()) for op in APPROVAL_FIELDS)
    assert p["consume"]["message_hex"].startswith(b"door-v1-presence".hex())
    for good in a["spki_valid"]:
        assert re.fullmatch(r"(?:[0-9a-f]{2}){91}", good)
    for name, bad in a["spki_invalid"].items():
        ok = bool(re.fullmatch(r"(?:[0-9a-f]{2}){91}", bad)) and bytes.fromhex(bad)[:26] == SPKI_HEADER
        if ok:
            try:
                ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), bytes.fromhex(bad)[26:])
            except ValueError:
                ok = False
        assert not ok, name
    assert a["pins_max"] == 16


def test_numbers_and_shapes():
    v = json.loads(VECTORS.read_text(encoding="utf-8"))
    n = v["numbers"]
    for ok in n["u64_string_valid"]:
        assert U64_STRING.fullmatch(ok) and int(ok) <= 2**64 - 1, ok
    for bad in n["u64_string_invalid"]:
        assert not (U64_STRING.fullmatch(bad) and int(bad) <= 2**64 - 1), bad
    for ok in n["id_valid"]:
        assert type(ok) is int and 0 <= ok <= 0xFFFFFFFF
    for bad in n["id_invalid"]:
        assert not (type(bad) is int and 0 <= bad <= 0xFFFFFFFF), bad
    for bad in n["id_invalid_by_text_only"]:  # (a receiver that sees the TEXT of the number rejects these; JSON.parse cannot tell them from a valid integer or throws — R6)
        assert not re.fullmatch(r"0|[1-9][0-9]{0,9}", bad), bad
    assert n["seq_limit"] == 2**53 - 1
    shapes = v["response_shapes"]
    assert shapes["confirm_refused"]["err"] in ERROR_WORDS and shapes["error"]["err"] in ERROR_WORDS
    assert set(shapes["confirm_refused"]) == {"v", "id", "ok", "err", "abort"}
    assert set(shapes["abort_noop"]["result"]) == {"aborted"}
    assert isinstance(shapes["push_revoke"]["generation"], str) and U64_STRING.fullmatch(shapes["push_revoke"]["generation"])
    rq = v["request_shapes"]["approve_binding"]  # the door op carries the ten values the phone signed (the supervisor builds them from its own table) and the three the phone sends
    assert rq["args"] == ["host_id", "binding_id", "pin_type", "pin_id", "account_id", "role", "scope_hash", "app_key_hash", "host_instance_nonce", "generation", "approval"]
    assert rq["approval"] == ["nonce", "key_id", "sig"] and rq["approval_nonce_hex_len"] == 32 and rq["approval_key_id_hex_len"] == 64
    ok = shapes["approve_binding_ok"]
    assert set(ok["result"]) == {"binding_id", "generation", "state"} and ok["result"]["state"] == "approved" and U64_STRING.fullmatch(ok["result"]["generation"])
    # the scope every line of `snapshot` and `list_bindings` carries (PO 12-19): org_id and project_ids — [] or exactly one, in v1
    uuid_lower = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
    snap = shapes["snapshot_ok"]["result"]
    assert set(snap) == {"taken_at_ms", "bindings"} and snap["bindings"]
    for row in snap["bindings"]:
        assert set(row) == {"binding_id", "pin_id", "app_key_hash", "org_id", "project_ids", "state", "generation"}
        assert uuid_lower.fullmatch(row["org_id"]) and isinstance(row["project_ids"], list) and len(row["project_ids"]) <= 1 and all(uuid_lower.fullmatch(x) for x in row["project_ids"])
    lst = shapes["list_bindings_ok"]["result"]
    assert set(lst) == {"bindings"} and lst["bindings"]
    for row in lst["bindings"]:
        assert set(row) == {"binding_id", "pin_id", "kind", "account", "role", "org_id", "project_ids", "state", "generation", "requires_approver", "created_at_ms"}
        assert set(row["account"]) == {"user_id", "display_name", "device_only"}
        assert uuid_lower.fullmatch(row["org_id"]) and isinstance(row["project_ids"], list) and len(row["project_ids"]) <= 1 and all(uuid_lower.fullmatch(x) for x in row["project_ids"])
    signed_projects = v["presence"]["create_invitation"]["values"]["project_ids"]  # the joined string a person signs: none or ONE id (v1) — a canonical vector must not show a request the page refuses
    assert "," not in signed_projects and (signed_projects == "" or uuid_lower.fullmatch(signed_projects)), signed_projects
    cp = v["request_shapes"]["create_invitation_project_ids"]
    assert cp["max"] == 1 and cp["valid"] == [[], [cp["valid"][1][0]]] and len(cp["valid"][1]) == 1 and all(len(x) == 2 for x in cp["bad_request"]) and cp["bad_request"]
    page = CONTRACT.read_text(encoding="utf-8")
    assert "project_ids([] 또는 하나 · v1)" in page and "project_ids[≤16]" not in page, "the page still allows up to 16 projects"
    assert "org_id, project_ids, state, generation }] }`" in page, "the page's `snapshot` rows do not carry the scope"
    assert "role, org_id, project_ids, state, generation, requires_approver, created_at_ms }" in page, "the page's `list_bindings` rows do not carry the scope"
    assert "**둘 이상은 `bad_request`**" in page and "감독자 쪽 초대 만들기도 둘 이상을 보내지 않는다" in page
    assert "**`project_ids: []`는 «조직 전체»(정함 · PO 12-19)**" in page and "«아무 프로젝트도 아님»이라는 상태는 서버에 없다" in page and "범위 모름 = 거절" not in page
    assert "`project_id` null)의 뜻**" not in page, "the open item was closed: §9 must not list it any more"


def test_every_rule_and_field_list_is_in_the_page_word_for_word():
    text = CONTRACT.read_text(encoding="utf-8")
    lines = [ln for ln in text.splitlines() if re.match(r"^- \*\*R\d+\*\* ", ln)]
    assert lines == [f"- **R{i}** {r}" for i, r in enumerate(RULES, 1)], "the page's rule lines are not the reference's rules"
    assert json.loads(VECTORS.read_text(encoding="utf-8"))["rules"] == RULES
    fl = [ln for ln in text.splitlines() if re.match(r"^- \*\*M\*\* ", ln)]
    assert fl == [f"- **M** `{op}`: " + ", ".join(names) for op, names in MESSAGE_FIELDS.items()], "the page's signed-message field lists are not the reference's"
    sl = [ln for ln in text.splitlines() if re.match(r"^- \*\*S\*\* ", ln)]
    assert sl == [f"- **S** `{op}`: " + ", ".join(names) for op, names in APPROVAL_FIELDS.items()], "the page's approval field lists are not the reference's"
    ab = [ln for ln in text.splitlines() if ln.startswith("- **A** ")]
    assert ab == ["- **A** " + ", ".join(f"`{w}`" for w in CONFIRM_ABORTING)], "the page's `confirm` aborting errors are not the reference's"
    assert set(CONFIRM_ABORTING) <= set(ERROR_WORDS)


def test_invitation_id_spelling():
    v = json.loads(VECTORS.read_text(encoding="utf-8"))["invitation_id"]
    for ok in v["valid"]:
        assert INVITATION_ID.fullmatch(ok)
    for bad in v["invalid"]:
        assert not INVITATION_ID.fullmatch(bad), bad
    for wire, shown in v["display_of"].items():
        assert "-".join(wire[i:i + 4] for i in range(0, 32, 4)).upper() == shown


def test_the_page_names_every_op_and_every_error_word_and_no_other_error_word():
    text = CONTRACT.read_text(encoding="utf-8")
    for w in OPS + ERROR_WORDS:
        assert f"`{w}`" in text, f"the page does not name `{w}`"
    section = text.split("## 6. 오류 낱말", 1)[1].split("\n## ", 1)[0]
    named = set(re.findall(r"^\| `([a-z_]+)` \|", section, flags=re.M))
    assert named == set(ERROR_WORDS), sorted(named ^ set(ERROR_WORDS))


def test_the_op_table_has_one_row_per_op_and_the_approve_binding_row_names_its_args():
    text = CONTRACT.read_text(encoding="utf-8")
    rows = {m.group(1): m.group(0) for m in re.finditer(r"^\| `([a-z_]+)` \| `\{.*$", text, flags=re.M)}
    ops_table = {k: r for k, r in rows.items() if k in OPS}
    assert set(ops_table) == set(OPS), sorted(set(OPS) ^ set(ops_table))
    row = ops_table["approve_binding"]
    rq = json.loads(VECTORS.read_text(encoding="utf-8"))["request_shapes"]["approve_binding"]
    for arg in rq["args"]:
        assert arg in row, arg
    for part in ("nonce", "key_id", "sig"):
        assert part in row.split("approval:{", 1)[1].split("}", 1)[0], part
    answers = row.split("실패 낱말 =", 1)[1].split("(`abort`", 1)[0]  # (the words the op can answer — the list after «실패 낱말 =», not any mention in the args text)
    order = rq["check_order"]
    assert re.findall(r"`([a-z_]+)`", answers) and set(re.findall(r"`([a-z_]+)`", answers)) == set(order), (answers, order)  # (exactly these words: an extra word such as `lease_expired` or `binding_revoked` fails)
    tail = row.split("검사 순서", 1)[1]
    steps = re.findall(r"(\d+) `([a-z_]+)`", tail.split("‖", 1)[0])
    assert [int(n) for n, _ in steps] == list(range(1, len(order) + 1)) and [w for _, w in steps] == order, (steps, order)  # (the page states the steps, in the order and with the words the vectors state — the service's own order)
    assert rq["nonce_spent_at_step"] == 6 and order[5] == "presence_stale" and order[:5].count("presence_stale") == 1  # (step 6 is the nonce spend; step 3 is only the spelling of the nonce)
    assert [w for w in order[6:]] == ["approver_unknown", "approval_bad_signature", "binding_unknown", "not_pending", "tuple_mismatch"]  # (the binding is read only after the signature verified)
    s1, s2 = rq["nonce_scenarios"]
    assert s1["expect"] == ["approver_unknown", "presence_stale"] and [(st["do"], st.get("key")) for st in s1["steps"]] == [("issue", None), ("approve_binding", "not on the host's list"), ("approve_binding", "on the host's list")]  # (a failure AFTER step 6 spends the nonce)
    assert s2["expect"] == ["approver_missing", None] and [(st["do"], st.get("key")) for st in s2["steps"]] == [("issue", None), ("approve_binding", "empty"), ("approve_binding", "on the host's list")]  # (a failure BEFORE step 6 does not)
    for sc in (s1, s2):
        assert len({st["nonce"] for st in sc["steps"]}) == 1 and [st["at"] for st in sc["steps"]] == [0, 1, 2]
    for sentence in ("6단계 이후의 실패는 nonce를 되돌리지 않고 1~5단계의 실패는 쓰지 않는다(S2)", "결속은 **서명이 맞은 뒤에야 읽는다**", "pending 결속의 임대는 보지 않는다", "같은 세대의 두 번째 승인은 오류가 아니라 성공이다"):
        assert sentence in tail, sentence  # (the rules the order and the scenarios show, each said in the row — the whole sentence)
    assert "binding_revoked" in tail and "lease_expired" in tail and "답하지 않는다" in tail  # (and says the op does not answer those two)
    assert "(확정됨 · 철회됨 · 끝남)는 `not_pending` 하나" in tail and "이미 승인됨" not in row  # (the row and section 6 name the same states: a binding that is only approved is still pending, and its second approval is a success)
    assert "열 칸 중 빠진 칸(`approval` 자체가 빠진 것은 2단계)" in tail  # (step 1 does not claim the missing `approval`)
    section = text.split("## 6. 오류 낱말", 1)[1].split("\n## ", 1)[0]
    w6 = {m.group(1): m.group(0) for m in re.finditer(r"^\| `([a-z_]+)` \|.*$", section, flags=re.M)}
    assert "임대 지남은 보지 않고" in w6["not_pending"] and "두 번째 승인은 성공" in w6["not_pending"] and "이미 승인됨" not in w6["not_pending"]  # (section 6 says what the row says: an expired lease and a repeated approval are not `not_pending`)
    assert "S5" in w6["approver_required"] and "호스트 목록에 더는 없음" in w6["approver_required"]  # (the word of S5: the approval is there, its key left the list)


def test_the_page_decides_the_four_things_and_names_where_its_one_copy_lives():
    text = CONTRACT.read_text(encoding="utf-8")
    for heading in ("## 0. 이 장의 하나뿐인 사본", "## 2. 정한 것 넷", "### 2.1 초대 ID", "### 2.2 터치 ID 맥과 암호만 되는 맥", "### 2.3 서버는 커널 상대 신원을 직접 보지 않는다", "### 2.4 한 사본"):
        assert heading in text, heading
    assert "contracts/door-pin.json" in text


if __name__ == "__main__":
    if "--write" in sys.argv:
        fresh = build()
        if VECTORS.exists():  # ECDSA is not deterministic: a signature whose message did not change is kept, so a regeneration's diff shows only what really changed
            old = json.loads(VECTORS.read_text(encoding="utf-8"))["presence"]
            pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), bytes.fromhex(fresh["presence"]["public_key_x962_hex"]))
            oa = json.loads(VECTORS.read_text(encoding="utf-8")).get("approval")
            if oa:
                ph = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), bytes.fromhex(fresh["approval"]["phone_spki_hex"])[26:])
                for part in APPROVAL_FIELDS:
                    if part in oa and oa[part]["message_hex"] == fresh["approval"][part]["message_hex"] and _verifies(ph, oa[part]["signature_der_hex"], oa[part]["message_hex"]):
                        fresh["approval"][part]["signature_der_hex"] = oa[part]["signature_der_hex"]
            for part in ("consume", "confirm", "create_invitation", "register"):
                if old[part]["message_hex"] == fresh["presence"][part]["message_hex"] and _verifies(pub, old[part]["signature_der_hex"], old[part]["message_hex"]):
                    fresh["presence"][part]["signature_der_hex"] = old[part]["signature_der_hex"]
                    if part == "register":  # the foreign one is kept only if it is a REAL signature of that other key over this message (a malformed one would pass «does not verify under the right key»)
                        other = ec.derive_private_key(7, ec.SECP256R1()).public_key()
                        if _verifies(other, old[part]["foreign_signature_der_hex"], old[part]["message_hex"]):
                            fresh["presence"][part]["foreign_signature_der_hex"] = old[part]["foreign_signature_der_hex"]
        VECTORS.write_text(_dump(fresh), encoding="utf-8")
        print("wrote", VECTORS)
    else:
        print(__doc__)
