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
    "bad_request", "unknown_op", "too_large", "not_ready", "rate_limited", "internal",
    "presence_missing", "presence_stale", "presence_bad_signature",
    "invitation_unknown", "invitation_expired", "invitation_locked", "invitation_revoked",
    "tuple_mismatch", "binding_unknown", "generation_mismatch", "lease_expired", "handle_mismatch",
    "approver_required", "binding_revoked", "membership_gone",
    "scope_forbidden", "role_forbidden", "pin_type_forbidden", "pin_reused",
]
OPS = [
    "presence_challenge", "presence_key_register", "create_invitation", "consume", "confirm", "abort",
    "issue_session", "refresh_session", "list_bindings", "revoke", "snapshot",
]
INVITATION_ID = re.compile(r"^[0-9a-f]{32}$")
U64_STRING = re.compile(r"^(0|[1-9][0-9]{0,19})$")
SEQ_LIMIT = 2**53 - 1  # both sides: a record number at or above this closes the channel (the TypeScript machine's own limit)

# The rules whose WORDS decide a security outcome. Each is written once here and must appear verbatim, as a line `- **R<n>** <text>`, in the page (a change on one side only is RED).
RULES = [
    "A `password` presence always gives `requires_approver = true`.",
    "A signature counts as Touch ID only if the key named by `presence.key_id` is `attested` when the operation is decided — the `key_state` that `presence_challenge` answered is a hint and is never used for the decision.",
    "`key_id` is `SHA-256` of the public key's X9.62 bytes (hex) — a caller never chooses it, so one `key_id` is one public key for ever; registering it again is a no-op and never changes its state.",
    "A key is `attested` only when the owner's phone (`approver` DeviceKey) approved that `key_id`; a key in any other state is treated as `password`.",
    "Every operation that needs a presence signs its own message (§2.2): the signature covers the operation name, the nonce and every value the server then uses.",
    "Counters of 64 bits (`generation`) travel as decimal strings; every other number is a JSON integer without fraction or exponent; a boolean or a float where a number is wanted is `bad_request`.",
    "A request whose `id` was already used on this connection, or one that arrives while another is open, closes the channel (no answer is sent).",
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


def task_tuple(t: dict) -> bytes:
    return b"".join(lp(t[k].encode()) for k in ("host_id", "invitation_id", "binding_id", "pin_type", "account_id", "role", "scope_hash", "app_key_hash"))


def presence_message(op: str, t: dict, nonce_hex: str) -> bytes:
    """`consume` and `confirm`: the eight-value tuple"""
    return b"door-v1-presence" + lp(op.encode()) + task_tuple(t) + lp(bytes.fromhex(nonce_hex))


def invitation_message(host_id: str, kind: str, account_ref: str, max_role: str, org_id: str, scope_hash_hex: str, ttl_s: int, nonce_hex: str) -> bytes:
    """`create_invitation`: what is known before the invitation exists (account_ref = `device_only:<display name>` or `member:<user id>`)"""
    return b"door-v1-presence" + lp(b"create_invitation") + b"".join(lp(x.encode()) for x in (host_id, kind, account_ref, max_role, org_id, scope_hash_hex, str(ttl_s))) + lp(bytes.fromhex(nonce_hex))


def register_message(host_id: str, key_id: str, public_key_x962: bytes, nonce_hex: str) -> bytes:
    """`presence_key_register`: signed by the key being registered (proof that the sender holds it)"""
    return b"door-v1-presence" + lp(b"presence_key_register") + lp(host_id.encode()) + lp(key_id.encode()) + lp(public_key_x962) + lp(bytes.fromhex(nonce_hex))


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
    t = {
        "host_id": "host-0001", "invitation_id": "00112233445566778899aabbccddeeff", "binding_id": "11111111-2222-4333-8444-555555555555",
        "pin_type": "workspace", "account_id": "66666666-7777-4888-9999-aaaaaaaaaaaa", "role": "member",
        "scope_hash": scope_hash("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", ["22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111"]),
        "app_key_hash": "ab" * 32,
    }
    nonce_hex = "0f" * 16
    msg = presence_message("consume", t, nonce_hex)
    priv = ec.derive_private_key(0x1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE1C0FFEE12345678, ec.SECP256R1())
    pub = priv.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    sig = priv.sign(msg, ec.ECDSA(hashes.SHA256()))
    inv_msg = invitation_message("host-0001", "invited", "device_only:Teacher Mac", "member", "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", t["scope_hash"], 600, nonce_hex)
    reg_msg = register_message("host-0001", key_id_of(pub), pub, nonce_hex)
    presence = {
        "task": t, "op": "consume", "nonce_hex": nonce_hex, "message_hex": msg.hex(), "message_sha256_hex": hashlib.sha256(msg).hexdigest(),
        "public_key_x962_hex": pub.hex(), "key_id_hex": key_id_of(pub), "signature_der_hex": sig.hex(),
        "must_verify": True,
        "must_not_verify": [
            {"name": "another op", "message_hex": presence_message("confirm", t, nonce_hex).hex()},
            {"name": "another nonce", "message_hex": presence_message("consume", t, "f0" * 16).hex()},
            {"name": "another role", "message_hex": presence_message("consume", {**t, "role": "admin"}, nonce_hex).hex()},
            {"name": "another key hash", "message_hex": presence_message("consume", {**t, "app_key_hash": "cd" * 32}, nonce_hex).hex()},
        ],
        "create_invitation": {
            "message_hex": inv_msg.hex(), "signature_der_hex": priv.sign(inv_msg, ec.ECDSA(hashes.SHA256())).hex(),
            "must_not_verify": [
                {"name": "another ttl", "message_hex": invitation_message("host-0001", "invited", "device_only:Teacher Mac", "member", "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", t["scope_hash"], 900, nonce_hex).hex()},
                {"name": "another account", "message_hex": invitation_message("host-0001", "invited", "device_only:Other", "member", "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", t["scope_hash"], 600, nonce_hex).hex()},
                {"name": "another role", "message_hex": invitation_message("host-0001", "invited", "device_only:Teacher Mac", "admin", "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", t["scope_hash"], 600, nonce_hex).hex()},
            ],
        },
        "register": {
            "message_hex": reg_msg.hex(), "signature_der_hex": priv.sign(reg_msg, ec.ECDSA(hashes.SHA256())).hex(),
            "must_not_verify": [
                {"name": "another key id", "message_hex": register_message("host-0001", "00" * 32, pub, nonce_hex).hex()},
                {"name": "another host", "message_hex": register_message("host-0002", key_id_of(pub), pub, nonce_hex).hex()},
            ],
        },
        "decision": [
            {"kind": "password", "key_state_of_key_id": "attested", "signature_valid": True, "result": True},
            {"kind": "se", "key_state_of_key_id": "attested", "signature_valid": True, "result": False},
            {"kind": "se", "key_state_of_key_id": "unattested", "signature_valid": True, "result": True},
            {"kind": "se", "key_state_of_key_id": "none", "signature_valid": True, "result": True},
            {"kind": "se", "key_state_of_key_id": "attested", "signature_valid": False, "result": "presence_bad_signature"},
            {"kind": "none", "key_state_of_key_id": "attested", "signature_valid": True, "result": "presence_missing"},
        ],
        "note": "the signature is ECDSA P-256 over the MESSAGE (the scheme hashes it with SHA-256); a verifier checks it against this very public key; ECDSA signatures are not deterministic — only the verification result is a vector",
    }
    scope = {
        "org_id": "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", "project_ids": ["22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111"],
        "scope_hash_hex": t["scope_hash"],
        "same_for_reordered_projects": True,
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
    return {
        "_about": "[SID:5153 · session door v1] vectors of contracts/session-door-v1.md — made by backend/tests/test_5153_session_door_contract.py (`--write`), recomputed by that test; the supervisor replays them from a pinned copy.",
        "version": 1,
        "constants": {"record_payload_max": RECORD_PAYLOAD_MAX, "frame_message_max": FRAME_MAX, "nonce_len": NONCE_LEN, "mac_len": 32},
        "handshake": handshake, "negative": negatives, "presence": presence, "scope_hash": scope, "invitation_id": invitation,
        "ops": OPS, "error_words": ERROR_WORDS, "rules": RULES,
        "numbers": {
            "id_valid": [0, 1, 4294967295], "id_invalid": [-1, 4294967296, 1.5, 1.0, True, "1", None],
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
        },
    }


def _dump(d: dict) -> str:
    return json.dumps(d, indent=2, ensure_ascii=False) + "\n"


def test_vectors_file_is_what_the_reference_code_makes():
    mine = build()
    have = json.loads(VECTORS.read_text(encoding="utf-8"))
    # the signature is the one non-deterministic value: it must VERIFY (below); every other byte is compared
    mine["presence"]["signature_der_hex"] = have["presence"]["signature_der_hex"]
    for part in ("create_invitation", "register"):
        mine["presence"][part]["signature_der_hex"] = have["presence"][part]["signature_der_hex"]
    assert have == mine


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
    assert _verifies(pub, p["signature_der_hex"], p["message_hex"])
    for bad in p["must_not_verify"]:
        assert not _verifies(pub, p["signature_der_hex"], bad["message_hex"]), bad["name"]
    for part in ("create_invitation", "register"):
        q = p[part]
        assert _verifies(pub, q["signature_der_hex"], q["message_hex"]), part
        assert q["message_hex"] != p["message_hex"]  # (no operation's message is another's: the op name is inside)
        for bad in q["must_not_verify"]:
            assert not _verifies(pub, q["signature_der_hex"], bad["message_hex"]), (part, bad["name"])
    # a signature made for one operation is nothing in another
    assert not _verifies(pub, p["create_invitation"]["signature_der_hex"], p["message_hex"])
    assert not _verifies(pub, p["register"]["signature_der_hex"], p["create_invitation"]["message_hex"])


def test_the_decision_table_is_what_the_reference_function_says():
    for c in json.loads(VECTORS.read_text(encoding="utf-8"))["presence"]["decision"]:
        assert decide_requires_approver(c["kind"], c["key_state_of_key_id"], c["signature_valid"]) == c["result"], c
    # no case reaches «not required» except a valid signature of an ATTESTED key
    for kind in ("password", "se", "none"):
        for st in ("none", "unattested", "attested"):
            for ok in (True, False):
                r = decide_requires_approver(kind, st, ok)
                assert (r is False) == (kind == "se" and st == "attested" and ok), (kind, st, ok, r)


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
    assert n["seq_limit"] == 2**53 - 1
    shapes = v["response_shapes"]
    assert shapes["confirm_refused"]["err"] in ERROR_WORDS and shapes["error"]["err"] in ERROR_WORDS
    assert set(shapes["confirm_refused"]) == {"v", "id", "ok", "err", "abort"}
    assert set(shapes["abort_noop"]["result"]) == {"aborted"}
    assert isinstance(shapes["push_revoke"]["generation"], str) and U64_STRING.fullmatch(shapes["push_revoke"]["generation"])


def test_every_rule_is_in_the_page_word_for_word():
    text = CONTRACT.read_text(encoding="utf-8")
    lines = [ln for ln in text.splitlines() if re.match(r"^- \*\*R\d+\*\* ", ln)]
    assert lines == [f"- **R{i}** {r}" for i, r in enumerate(RULES, 1)], "the page's rule lines are not the reference's rules"
    assert json.loads(VECTORS.read_text(encoding="utf-8"))["rules"] == RULES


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


def test_the_page_decides_the_four_things_and_names_where_its_one_copy_lives():
    text = CONTRACT.read_text(encoding="utf-8")
    for heading in ("## 0. 이 장의 하나뿐인 사본", "## 2. 정한 것 넷", "### 2.1 초대 ID", "### 2.2 터치 ID 맥과 암호만 되는 맥", "### 2.3 서버는 커널 상대 신원을 직접 보지 않는다", "### 2.4 한 사본"):
        assert heading in text, heading
    assert "contracts/door-pin.json" in text


if __name__ == "__main__":
    if "--write" in sys.argv:
        VECTORS.write_text(_dump(build()), encoding="utf-8")
        print("wrote", VECTORS)
    else:
        print(__doc__)
