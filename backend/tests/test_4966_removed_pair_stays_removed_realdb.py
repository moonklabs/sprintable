"""story 4966 — a phone a PERSON removed from a computer does not come back because a pin file was put back.

The computer reports its phone list at every connection. Until now a pair that was dropped and then listed again was taken for «a new QR pairing» and came back — which is exactly what an older copy of the computer's
pin file (put back by a process that can write its state folder) looks like: the removed phone was trusted again. Now a pair a PERSON removed (`removed_by`: taken off on the phone or the web, or named in the snapshot's
`removed` list — the computer says a person took it off) comes back only when the server has a row that only a person's session makes: the phone's half of a NEW pairing (a new-procedure session whose reveal came after
the removal and was not burned, or an old-procedure offer made after it) on this computer or another setup of it. Without one the pair stays removed: the server refuses the phone's commands (409 `phone_not_paired`,
the same `paired_phone` check) and sends `pairing_removed` again until the computer drops it.

What did not change: a pair the DEVICE dropped on its own (the daemon's list is empty for a moment while its identity or a file is not there yet — it reports at every connection) comes back as it always did, and a
snapshot without the new `removed` field is read exactly as before (an older daemon).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    ORG,
    ORG2,
    OUTSIDER,
    OWNER,
    OWNER_TM,
    PLAIN,
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _person,
    _sql,
    anyio_backend,
    world,
)
from tests.pairing_evidence import paired_again_by_qr
from tests.test_4529_desktop_relay_realdb import _device, _enqueue, _tok
from tests.test_4533_agent_permissions_realdb import PHONES, _fp, _pair, _register, _remote_control_on, _with_session  # noqa: F401
from tests.test_4531_pairing_offers_realdb import OFFERS, _offer, _phone_key
from tests.test_4972_pairing_sessions_realdb import NM, REL, SIG, _commit_body, _register_offer, _reveal_body

pytestmark = pytest.mark.anyio

SNAPSHOT = "/api/v2/desktop/relay/pairings"
STREAM = "/api/v2/desktop/relay/stream"


async def _put(c, token, *ders, removed=(), field=True):
    """the computer's report: the phones it lists now, and (when `field`) the ones a person took off it"""
    at = datetime.now(timezone.utc).isoformat()
    body = {"pairings": [{"phone_key_fingerprint": _fp(d), "paired_at": at} for d in ders]}
    if field:
        body["removed"] = [_fp(d) for d in removed]
    r = await c.put(SNAPSHOT, json=body, headers=_tok(token))
    assert r.status_code == 200, r.text
    return r.json()


async def _pair_row(sid, phone_id):
    r = (await _sql(fetch=f"SELECT removed_at IS NOT NULL, removed_by IS NOT NULL, removal_acked_at IS NOT NULL FROM remote_device_pairings WHERE setup_id = '{sid}' AND remote_device_id = '{phone_id}'"))[0]
    return {"removed": r[0], "by_person": r[1], "acked": r[2]}


async def _is_paired(phone_id, sid) -> bool:
    """the check every command and every answer goes through (`create_command` · a permission answer): this phone is paired with this computer now"""
    from app.core.database import async_session_factory
    from app.services.agent_permissions import paired_phone

    async with async_session_factory() as s:
        return await paired_phone(s, member_id=OWNER_TM, phone_id=uuid.UUID(phone_id), setup_id=uuid.UUID(sid)) is not None


@pytest.fixture(autouse=True)
def _short_stream(monkeypatch):
    from app.routers import desktop_relay as router_mod

    monkeypatch.setattr(router_mod, "_LIFESPAN_SEC", 0.3)
    monkeypatch.setattr(router_mod, "_LIFESPAN_JITTER_SEC", 0)


async def _setup_with_phone(c, name):
    device = await _device(c, name=name)
    token, sid = device["device_token"], device["setup_id"]
    phone_id, der = await _register(c)
    await _pair(c, token, der)
    assert await _is_paired(phone_id, sid)
    return device, token, sid, phone_id, der


async def test_01_a_pair_a_person_took_off_the_computer_stays_removed_when_an_older_pin_file_is_put_back(world):
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac a")
        # the person takes the phone off this Mac: the computer says so in its report (its list no longer holds the phone)
        await _put(c, token, removed=[der])
        row = await _pair_row(sid, phone_id)
        assert row == {"removed": True, "by_person": True, "acked": True}, row  # removed BY A PERSON (the confirmer of this computer) · nothing to send: the computer already dropped it
        confirmed = (await _sql(fetch=f"SELECT confirmed_by FROM desktop_setups WHERE id = '{sid}'"))[0][0]
        assert (await _sql(fetch=f"SELECT removed_by FROM remote_device_pairings WHERE setup_id = '{sid}' AND remote_device_id = '{phone_id}'"))[0][0] == confirmed
        assert not await _is_paired(phone_id, sid)
        # an agent puts the older pin file back; the computer starts and reports a list that holds the phone again — NO new pairing happened
        await _put(c, token, der, field=False)
        row = await _pair_row(sid, phone_id)
        assert row == {"removed": True, "by_person": True, "acked": False}, row  # stays removed, and the removal is to be sent again
        assert not await _is_paired(phone_id, sid), "the server still refuses this phone's commands"
        frame = 'event: pairing_removed\ndata: {"phone_key_fingerprint": "%s"}' % _fp(der)
        assert frame in (await c.get(STREAM, headers=_tok(token))).text, "…and the computer is told again to drop it"
        # the computer drops it again: done, no more frames
        await _put(c, token, field=False)
        assert "pairing_removed" not in (await c.get(STREAM, headers=_tok(token))).text
        assert (await _pair_row(sid, phone_id))["acked"] is True


async def test_02_a_new_pairing_through_a_qr_brings_the_phone_back_the_old_procedure_the_new_one_and_a_burned_one_does_not(world):
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac b")
        await _put(c, token, removed=[der])
        await _put(c, token, der, field=False)  # (no evidence: stays removed — test 01)
        assert not await _is_paired(phone_id, sid)
        # a new-procedure session of THIS phone key on this computer that was BURNED (a refusal by either side) is no pairing
        sess = uuid.uuid4()
        await _sql(
            "INSERT INTO remote_device_pairing_sessions (id, setup_id, offer_id, expires_at, commitment, committed_by, phone_key_id, committed_at, n_m, nonce_sig, nonced_at, reveal, revealed_at, burned_at, burn_reason) "
            f"VALUES (gen_random_uuid(), '{sid}', '{sess}', now() + interval '5 minutes', '{'c' * 43}', '{uuid.uuid4()}', '{phone_id}', now(), '{'n' * 22}', '{'s' * 70}', now(), '{{\"k\": 1}}'::jsonb, now(), now(), 'declined')"
        )
        await _put(c, token, der, field=False)
        assert not await _is_paired(phone_id, sid), "a burned session is not a pairing"
        # a new-procedure session that revealed and was not burned: the pairing through a QR
        sess2 = uuid.uuid4()
        await _sql(
            "INSERT INTO remote_device_pairing_sessions (id, setup_id, offer_id, expires_at, commitment, committed_by, phone_key_id, committed_at, n_m, nonce_sig, nonced_at, reveal, revealed_at) "
            f"VALUES (gen_random_uuid(), '{sid}', '{sess2}', now() + interval '5 minutes', '{'d' * 43}', '{uuid.uuid4()}', '{phone_id}', now(), '{'n' * 22}', '{'s' * 70}', now(), '{{\"k\": 1}}'::jsonb, now())"
        )
        await _put(c, token, der, field=False)
        assert await _is_paired(phone_id, sid), "a new pairing through a QR (new procedure) brings it back"
        assert await _pair_row(sid, phone_id) == {"removed": False, "by_person": False, "acked": False}
        # and the same through the OLD procedure
        await _put(c, token, removed=[der])
        assert not await _is_paired(phone_id, sid)
        await paired_again_by_qr(sid, phone_id)
        await _put(c, token, der, field=False)
        assert await _is_paired(phone_id, sid), "a new pairing through a QR (old procedure) brings it back"


async def test_03_the_proof_must_come_after_the_removal_and_be_for_that_phone_on_that_computer(world):
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac c")
        other_phone, other_der = await _register(c)
        await paired_again_by_qr(sid, phone_id)  # an OLD pairing (before the removal below)
        await _put(c, token, removed=[der])
        await paired_again_by_qr(sid, other_phone)  # another phone's pairing after it
        await _put(c, token, der, field=False)
        assert not await _is_paired(phone_id, sid), "an older pairing and another phone's pairing prove nothing"
        await paired_again_by_qr(sid, phone_id)  # this phone, after the removal
        await _put(c, token, der, field=False)
        assert await _is_paired(phone_id, sid)


async def test_04_a_pair_the_device_dropped_on_its_own_comes_back_as_before_an_empty_list_for_a_moment_is_not_a_removal(world):
    """the daemon reports at every connection and its list is EMPTY while its identity is not there yet or a file cannot be read: that must never end a pairing for good"""
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac d")
        await _put(c, token, field=False)  # an empty list, no `removed`
        assert await _pair_row(sid, phone_id) == {"removed": True, "by_person": False, "acked": True}
        assert not await _is_paired(phone_id, sid)
        await _put(c, token, der, field=False)  # the list is back: no evidence needed
        assert await _is_paired(phone_id, sid)
        # …also with the new field present but empty (a new daemon that was asked nothing)
        await _put(c, token, removed=[])
        await _put(c, token, der, removed=[])
        assert await _is_paired(phone_id, sid)


async def test_05_a_removal_a_person_made_on_the_phone_or_the_web_sticks_the_same_way(world):
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac e")
        gone = await c.delete(f"{PHONES}/{phone_id}/pairs/{sid}", headers=_person(OWNER))
        assert gone.status_code == 200 and gone.json() == {"removed": True}
        await _put(c, token, field=False)  # the computer drops it (acked)
        assert await _pair_row(sid, phone_id) == {"removed": True, "by_person": True, "acked": True}
        await _put(c, token, der, field=False)  # an older pin file put back
        assert not await _is_paired(phone_id, sid)
        assert (await _pair_row(sid, phone_id))["acked"] is False


async def test_06_the_removed_field_names_only_what_is_not_listed_and_only_this_computers_pairs(world):
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac f")
        other_phone, other_der = await _register(c)
        # a phone both listed and named: the list is the truth (it is paired again)
        await _put(c, token, der, removed=[der])
        assert await _is_paired(phone_id, sid)
        assert (await _pair_row(sid, phone_id))["removed"] is False
        # a fingerprint nobody registered, and a phone with no pair on this computer: nothing happens, no error
        unknown = "sha256:" + "0" * 64
        r = await c.put(SNAPSHOT, json={"pairings": [], "removed": [unknown, _fp(other_der)]}, headers=_tok(token))
        assert r.status_code == 200, r.text
        none = (await _sql(fetch=f"SELECT count(*) FROM remote_device_pairings WHERE remote_device_id = '{other_phone}'"))[0][0]
        assert none == 0
        # shape: a name that is not a fingerprint is refused, as every field of the snapshot
        bad = await c.put(SNAPSHOT, json={"pairings": [], "removed": ["not-a-fingerprint"]}, headers=_tok(token))
        assert bad.status_code == 422, bad.text


async def test_07_the_removal_frame_goes_down_before_any_command_in_the_same_read_so_a_removed_phones_command_is_never_taken_first(world):
    """the daemon takes frames one at a time, awaiting each (mobile client.ts: `await this.onPairingRemoved(...)` then the next): a `pairing_removed` before a `command` in one stream read is dropped on the computer before the command is looked at"""
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac g")
        await _put(c, token, removed=[der])
        await _put(c, token, der, field=False)  # put back: the removal is to go down again
        await _enqueue(sid, "stop_session", {"session_key": "s-1", "signed": "sig"}, "k4966")
        body = (await c.get(STREAM, headers=_tok(token))).text
        assert "event: pairing_removed" in body and "event: command" in body, body
        assert body.index("event: pairing_removed") < body.index("event: command"), "removal first, then the command"


async def test_08_a_person_who_pairs_the_phone_again_before_the_computer_heard_the_removal_is_not_blocked(world):
    """the removal is still on its way down (not acked) and the person has already paired the phone through a new QR: the computer lists it, a new pairing is on the books → it is paired, and no removal frame goes down any more"""
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac h")
        assert (await c.delete(f"{PHONES}/{phone_id}/pairs/{sid}", headers=_person(OWNER))).json() == {"removed": True}
        assert await _pair_row(sid, phone_id) == {"removed": True, "by_person": True, "acked": False}
        await _put(c, token, der, field=False)  # the computer has not heard it: no new pairing → stays removed
        assert not await _is_paired(phone_id, sid)
        await paired_again_by_qr(sid, phone_id)
        await _put(c, token, der, field=False)
        assert await _is_paired(phone_id, sid)
        assert "pairing_removed" not in (await c.get(STREAM, headers=_tok(token))).text


async def test_09_the_proof_is_what_the_real_old_procedure_route_leaves_not_only_the_helper_row(world):
    """the tests above write the proof with a helper row; this one lets the REAL route make it (the phone's `POST pairing-offers` — a person's session only, story 5135) so a column the route does not fill cannot hide behind the helper"""
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac i")
        await _with_session(c, device)
        spki = await _phone_key(phone_id)
        await _put(c, token, removed=[der])
        await _put(c, token, der, field=False)
        assert not await _is_paired(phone_id, sid), "a put-back list is no pairing"
        made = await c.post(OFFERS, json=_offer(device, phone_id, spki), headers=_person(OWNER))
        assert made.status_code == 202, made.text
        await _put(c, token, der, field=False)
        assert await _is_paired(phone_id, sid), "the phone answered a QR of this computer after the removal"


async def test_10_the_proof_is_what_the_real_new_procedure_routes_leave(world):
    async with _client() as c:
        device, token, sid, phone_id, der = await _setup_with_phone(c, "d4966 mac j")
        await _with_session(c, device)
        spki = await _phone_key(phone_id)
        await _put(c, token, removed=[der])
        offer_id, r = await _register_offer(c, device)  # the computer registers the QR's offer
        assert r.status_code in (200, 201, 202), r.text
        url = f"/api/v2/remote-devices/pairing-sessions/{offer_id}"
        assert (await c.post(f"{url}/commit", json=_commit_body(device, phone_id), headers=_person(OWNER))).status_code == 202
        await _put(c, token, der, field=False)
        assert not await _is_paired(phone_id, sid), "a commitment alone is no pairing (no reveal yet)"
        assert (await c.post(f"{REL}/pairing-sessions/{offer_id}/nonce", json={"n_m": NM, "sig": SIG}, headers=_tok(token))).status_code in (200, 202)
        assert (await c.post(f"{url}/reveal", json=_reveal_body(device, spki), headers=_person(OWNER))).status_code == 202
        await _put(c, token, der, field=False)
        assert await _is_paired(phone_id, sid), "the phone revealed in a session of this computer after the removal"
