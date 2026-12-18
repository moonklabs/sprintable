"""story 5216 (S3a) — the server's presence code against the door contract's own vectors (no database).

`contracts/session-door-v1-vectors.json` is made by `test_5153_session_door_contract.py`'s reference code. Here the SERVER's code (`app/services/gateway_presence.py`) answers the same questions and must agree: the
field list of every operation, the bytes of every signed message, the key id, and the verdict on every signature (the good ones verify, the changed-message ones and the foreign one do not).
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.services import gateway_presence as gp
from tests import test_5153_session_door_contract as ref

VEC = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json").read_text())["presence"]
OPS = ["consume", "confirm", "create_invitation"]


def test_the_field_lists_are_the_contracts_and_the_references():
    assert gp.MESSAGE_FIELDS == ref.MESSAGE_FIELDS, "a field list changed on one side only"
    for op in OPS:
        assert VEC[op]["fields"] == gp.MESSAGE_FIELDS[op]
    assert VEC["register"]["fields"] == gp.MESSAGE_FIELDS["presence_key_register"]


def test_the_key_id_is_the_hash_of_the_public_key_bytes():
    pub = bytes.fromhex(VEC["public_key_x962_hex"])
    assert gp.key_id_of(pub) == VEC["key_id_hex"] == ref.key_id_of(pub)


@pytest.mark.parametrize("op", OPS + ["presence_key_register"])
def test_the_signed_message_is_byte_for_byte_the_vectors(op):
    case = VEC["register"] if op == "presence_key_register" else VEC[op]
    got = gp.operation_message(op, case["values"], VEC["key_id_hex"], bytes.fromhex(VEC["nonce_hex"]))
    assert got.hex() == case["message_hex"]


@pytest.mark.parametrize("op", OPS + ["presence_key_register"])
def test_the_good_signature_verifies_and_every_changed_message_does_not(op):
    case = VEC["register"] if op == "presence_key_register" else VEC[op]
    pub = bytes.fromhex(VEC["public_key_x962_hex"])
    assert gp._verify(pub, bytes.fromhex(case["signature_der_hex"]), bytes.fromhex(case["message_hex"])) is True
    for bad in case["must_not_verify"]:
        assert gp._verify(pub, bytes.fromhex(case["signature_der_hex"]), bytes.fromhex(bad["message_hex"])) is False, bad["name"]
    assert len(case["must_not_verify"]) >= 2


def test_a_signature_of_another_key_and_garbage_do_not_verify():
    pub = bytes.fromhex(VEC["public_key_x962_hex"])
    msg = bytes.fromhex(VEC["register"]["message_hex"])
    assert gp._verify(pub, bytes.fromhex(VEC["register"]["foreign_signature_der_hex"]), msg) is False
    assert gp._verify(pub, b"\x00" * 8, msg) is False and gp._verify(pub, b"", msg) is False
    assert gp._verify(b"\x04" + b"\x01" * 64, bytes.fromhex(VEC["register"]["signature_der_hex"]), msg) is False, "a point that is not on the curve"
    assert gp._verify(b"", bytes.fromhex(VEC["register"]["signature_der_hex"]), msg) is False


def test_the_message_is_made_of_exactly_the_operations_fields():
    v = {n: "x" for n in gp.MESSAGE_FIELDS["consume"]}
    gp.operation_message("consume", v, "k" * 64, bytes(16))
    for bad in ({**v, "extra": "x"}, {k: x for k, x in v.items() if k != "role"}, {**v, "role": 1}):
        with pytest.raises(ValueError):
            gp.operation_message("consume", bad, "k" * 64, bytes(16))
    with pytest.raises(gp.PresenceError) as e:
        gp.operation_message("consume", {**v, "role": "x" * 70000}, "k" * 64, bytes(16))
    assert e.value.word == "bad_request"


GOOD_NONCE = "0f" * 16


@pytest.mark.parametrize("evidence,word", [
    (None, "presence_missing"), ("se", "presence_missing"), ([], "presence_missing"), ({}, "presence_missing"), ({"nonce": GOOD_NONCE}, "presence_missing"),
    ({"nonce": GOOD_NONCE, "kind": "fingerprint"}, "presence_missing"), ({"nonce": GOOD_NONCE, "kind": None}, "presence_missing"),
    ({"kind": "password"}, "presence_stale"), ({"nonce": 5, "kind": "password"}, "presence_stale"), ({"nonce": "0F" * 16, "kind": "password"}, "presence_stale"),
    ({"nonce": "0f" * 15, "kind": "password"}, "presence_stale"), ({"nonce": "zz" * 16, "kind": "se", "key_id": "a" * 64, "sig": "30" * 9}, "presence_stale"),
    ({"nonce": GOOD_NONCE, "kind": "se"}, "presence_missing"), ({"nonce": GOOD_NONCE, "kind": "se", "key_id": "a" * 64}, "presence_missing"),
    ({"nonce": GOOD_NONCE, "kind": "se", "sig": "30" * 9}, "presence_missing"),
    ({"nonce": GOOD_NONCE, "kind": "se", "key_id": "A" * 64, "sig": "30" * 9}, "presence_bad_signature"), ({"nonce": GOOD_NONCE, "kind": "se", "key_id": "a" * 63, "sig": "30" * 9}, "presence_bad_signature"),
    ({"nonce": GOOD_NONCE, "kind": "se", "key_id": "a" * 64, "sig": "zz" * 9}, "presence_bad_signature"), ({"nonce": GOOD_NONCE, "kind": "se", "key_id": "a" * 64, "sig": "30" * 73}, "presence_bad_signature"),
    ({"nonce": GOOD_NONCE, "kind": "se", "key_id": "a" * 64, "sig": "30" * 3}, "presence_bad_signature"), ({"nonce": GOOD_NONCE, "kind": "se", "key_id": 7, "sig": "30" * 9}, "presence_bad_signature"),
])
def test_the_shape_of_an_evidence_has_one_word_each(evidence, word):
    with pytest.raises(gp.PresenceError) as e:
        gp._parse(evidence)
    assert e.value.word == word


def test_a_well_formed_evidence_is_read_whole():
    ev = gp._parse({"nonce": GOOD_NONCE, "kind": "se", "key_id": "a" * 64, "sig": "30" * 9, "extra": "ignored"})
    assert (ev.kind, ev.key_id, ev.nonce, ev.sig) == ("se", "a" * 64, bytes.fromhex(GOOD_NONCE), bytes.fromhex("30" * 9))
    pw = gp._parse({"nonce": GOOD_NONCE, "kind": "password", "key_id": "whatever", "sig": "x"})
    assert (pw.kind, pw.key_id, pw.sig) == ("password", None, None), "a password evidence takes nothing but its nonce"


def test_the_contract_page_lists_the_same_field_lines():
    page = (Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1.md").read_text()
    for op, names in gp.MESSAGE_FIELDS.items():
        assert f"- **M** `{op}`: {', '.join(names)}" in page, op


def test_the_servers_scope_hash_is_the_contracts_vector():
    """The server computes `scope_hash` from a row (consume · confirm); the door client matches the contract's vectors. The two must be the SAME function: the server's is compared with the vectors file, which the
    reference code of the contract test makes — not with itself."""
    sc = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json").read_text(encoding="utf-8"))["scope_hash"]
    assert gp.scope_hash(sc["org_id"], sc["project_ids"]) == sc["scope_hash_hex"]
    assert gp.scope_hash(sc["org_id"], list(reversed(sc["project_ids"]))) == sc["scope_hash_hex"] and sc["same_for_reordered_projects"]
    assert gp.scope_hash("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", ["11111111-1111-4111-8111-111111111111"]) == sc["other_for_one_project_less"]
    assert gp.scope_hash(sc["org_id"], []) not in (sc["scope_hash_hex"], sc["other_for_one_project_less"])
