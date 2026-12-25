"""story 5216 (S3b) — the server's approval code against the contract's vectors (`contracts/session-door-v1-vectors.json`, `approval`): the field lists, the message bytes, the signatures that must verify and
the ones that must not, and the spelling of a phone key. A different answer here is RED on the server's side, as the contract test is RED on the page's."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.services import gateway_approval as ga
from app.services import gateway_presence as gp

VECTORS = Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json"


@pytest.fixture(scope="module")
def vec() -> dict:
    return json.loads(VECTORS.read_text(encoding="utf-8"))["approval"]


def test_the_servers_field_lists_are_the_contracts(vec):
    assert set(ga.APPROVAL_FIELDS) == {"approve_binding", "acknowledge_notice", "revoke_notice", "authorize_secret_op"}
    for op, names in ga.APPROVAL_FIELDS.items():
        assert vec[op]["fields"] == names, op


def test_the_servers_message_is_the_contracts_message_and_its_signature_verifies(vec):
    spki = bytes.fromhex(vec["phone_spki_hex"])
    assert ga.key_id_of_spki(spki) == vec["key_id_hex"]
    point = ga._x962_of_spki(spki)
    for op in ga.APPROVAL_FIELDS:
        q = vec[op]
        m = ga.approval_message(op, q["values"], vec["key_id_hex"], bytes.fromhex(vec["nonce_hex"]))
        assert m.hex() == q["message_hex"], op
        assert gp._verify(point, bytes.fromhex(q["signature_der_hex"]), m), op
        for bad in q["must_not_verify"]:
            assert not gp._verify(point, bytes.fromhex(q["signature_der_hex"]), bytes.fromhex(bad["message_hex"])), (op, bad["name"])


def test_a_phone_key_is_spelled_as_the_contract_says(vec):
    for good in vec["spki_valid"]:
        assert ga._x962_of_spki(bytes.fromhex(good))
    for name, bad in vec["spki_invalid"].items():
        with pytest.raises(ga.ApprovalError) as e:
            ga._x962_of_spki(bytes.fromhex(bad) if len(bad) % 2 == 0 and bad == bad.lower() and bad else b"")
        assert e.value.word == "bad_request", name
    assert ga.MAX_PINS == vec["pins_max"]


def test_the_tag_of_an_approval_is_not_the_tag_of_a_presence(vec):
    q = vec["approve_binding"]
    m = ga.approval_message("approve_binding", q["values"], vec["key_id_hex"], bytes.fromhex(vec["nonce_hex"]))
    assert m.startswith(b"door-v1-approval") and not m.startswith(b"door-v1-presence")
    assert set(ga.APPROVAL_FIELDS["approve_binding"]) >= {"binding_id", "generation"}
    assert set(gp.MESSAGE_FIELDS) == {"consume", "confirm", "create_invitation", "presence_key_register"}, "an approval is not one of the presence's operations"
