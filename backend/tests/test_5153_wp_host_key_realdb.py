"""[SID:5153 · connect step C1] the computer's signing key on the server — `PUT /api/v2/desktop/relay/wp/host-key` (device token, proof of possession, WRITE-ONCE) — on a real database.

What holds, and the test that goes RED when the line is taken out:
  the first key is stored; the same key again is answered the same; a DIFFERENT key is refused with a word the computer can act on and nothing changes            → `test_the_first_key_wins_…`
  the proof binds the key to THIS computer and to the time; a signature by another key, for another computer or at another time, a malformed body: one refusal       → `test_a_proof_that_is_not_…`
  an unauthenticated caller gets the answer of a path that does not exist                                                                                        → `test_a_caller_without_a_live_token_…`
  the database itself refuses to change a key that is set (a trigger), whoever asks                                                                              → `test_the_database_refuses_…`
  the offer records the hash of the key the computer has; the exchange refuses when the key is not the one the offer saw (registered after the offer; the record altered) → `test_the_exchange_compares_…`
"""
from __future__ import annotations

import base64
import hashlib
import os
import time

import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app.routers import wp_host_key as keydoor
from app.services import wp_exchange_spend as spend_mod
from app.services import wp_handshake as hs
from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    OWNER,
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _person,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4529_desktop_relay_realdb import _device  # noqa: F401
from tests.test_5153_wp_exchange_door_realdb import (  # noqa: F401 — the autouse line fixture applies here too
    _consumed,
    _exchange,
    _sessions,
    _setup_id,
    _the_line,
    _verify,
    _world,
    spend_mod_session,
)
from tests.test_4533_agent_permissions_realdb import _remote_control_on  # noqa: F401

_REAL_DB = os.environ.get("ALEMBIC_DATABASE_URL") or os.environ.get("PARITY_TEST_DATABASE_URL")
pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(not _REAL_DB, reason="real Postgres needed (ALEMBIC/PARITY_TEST_DATABASE_URL)")]

URL = "/api/v2/desktop/relay/wp/host-key"
SK = ec.derive_private_key(0x2222222222222222222222222222222222222222222222222222222222222222, ec.SECP256R1())
SK2 = ec.derive_private_key(0x4444444444444444444444444444444444444444444444444444444444444444, ec.SECP256R1())


def _raw(sk) -> bytes:
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    return sk.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def _b(x: bytes) -> str:
    return base64.urlsafe_b64encode(x).rstrip(b"=").decode()


def _body(setup_id, sk=SK, *, signer=None, ts=None, for_setup=None) -> dict:
    ts = int(time.time() * 1000) if ts is None else ts
    pub = _raw(sk)
    msg = hs.host_key_message((for_setup or setup_id).bytes, pub, ts)
    return {"public_key": _b(pub), "ts_ms": ts, "sig": _b(hs.sign(signer or sk, msg))}


@pytest.fixture(autouse=True)
def _door():
    from app.main import app

    app.include_router(keydoor.router)
    yield
    # (the line fixture removes every route added after it)


async def _put(c, w, body, headers=None):
    return await c.put(URL, json=body, headers=headers if headers is not None else w.headers)


async def _stored(sid):
    return (await _sql(fetch=f"SELECT wp_host_sign_pub, wp_host_key_at FROM desktop_setups WHERE id = '{sid}'"))[0]


async def test_the_first_key_wins_the_same_key_is_answered_the_same_and_another_is_refused_with_a_word(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c1 key", svc, reg, offer=False, hostkey=False)
        assert (await _stored(w.sid)) == (None, None)
        r = await _put(c, w, _body(w.sid))
        assert r.status_code == 200 and r.json()["data"] == {"registered": True, "already": False}, r.text
        assert r.headers["cache-control"] == "no-store"
        key, at = await _stored(w.sid)
        assert bytes(key) == _raw(SK) and at is not None
        r = await _put(c, w, _body(w.sid))
        assert r.status_code == 200 and r.json()["data"] == {"registered": True, "already": True}
        r = await _put(c, w, _body(w.sid, SK2))  # a valid proof — for a different key
        assert r.status_code == 409 and r.json()["error"]["code"] == "host_key_already_registered", r.text
        assert bytes((await _stored(w.sid))[0]) == _raw(SK)  # nothing changed


async def test_a_proof_that_is_not_for_this_key_this_computer_and_this_time_is_refused_the_same_way(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c1 proof", svc, reg, offer=False, hostkey=False)
        other = await _world(c, "d5153 mac c1 proof other", svc, reg, offer=False, hostkey=False)
        now = int(time.time() * 1000)
        bad = {
            "signed by another key": _body(w.sid, SK, signer=SK2),
            "made for another computer": _body(w.sid, SK, for_setup=other.sid),
            "a time outside the window (past)": lambda: _body(w.sid, SK, ts=int(time.time() * 1000) - 61_000),  # read when SENT, not when listed
            "a time outside the window (future)": lambda: _body(w.sid, SK, ts=int(time.time() * 1000) + 61_000),
            "a signature of 63 bytes": {**_body(w.sid), "sig": _b(bytes(63))},
            "a key that is not on the curve": {**_body(w.sid), "public_key": _b(b"\x04" + bytes(64))},
            "a compressed key": {**_body(w.sid), "public_key": _b(b"\x02" + bytes(32))},
            "an extra field": {**_body(w.sid), "member_id": "x"},
            "a missing field": {"public_key": _body(w.sid)["public_key"], "ts_ms": now},
            "a time that is not a number": {**_body(w.sid), "ts_ms": "now"},
        }
        seen = set()
        for name, body in bad.items():
            r = await _put(c, w, body() if callable(body) else body)
            assert r.status_code == 422, (name, r.status_code, r.text)
            seen.add(r.text)
        assert len(seen) == 1  # the same bytes for every reason: it says nothing of what was wrong or sent
        assert (await _stored(w.sid)) == (None, None)
        raw = await c.put(URL, content=b"not json", headers={**w.headers, "content-type": "application/json"})
        assert raw.status_code == 422 and raw.text in seen


async def test_a_caller_without_a_live_token_gets_the_answer_of_a_path_that_does_not_exist(_the_line):
    from app.services import wp_pipe_wiring as wiring

    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c1 auth", svc, reg, offer=False, hostkey=False)
        for h in ({}, {"authorization": "Bearer nope"}, {"authorization": "Basic abc"}):
            r = await _put(c, w, _body(w.sid), headers=h)
            assert r.status_code == 404 and r.json() == {"detail": "Not Found"}
        await _sql(f"UPDATE desktop_device_tokens SET revoked_at = now() WHERE setup_id = '{w.sid}'")
        r = await _put(c, w, _body(w.sid))
        assert r.status_code == 404 and r.json() == {"detail": "Not Found"}
        assert (await _stored(w.sid)) == (None, None)
        w2 = await _world(c, "d5153 mac c1 auth2", svc, reg, offer=False, hostkey=False)
        wiring._streams = None  # the line did not start
        r = await _put(c, w2, _body(w2.sid))
        assert r.status_code == 404 and r.json() == {"detail": "Not Found"}
        wiring._streams = svc


async def test_the_database_refuses_to_change_a_key_that_is_set_and_to_set_a_key_of_the_wrong_shape(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c1 trigger", svc, reg, offer=False, hostkey=False)
        with pytest.raises(Exception, match="check|constraint"):
            await _sql(f"UPDATE desktop_setups SET wp_host_sign_pub = '\\x04'::bytea, wp_host_key_at = now() WHERE id = '{w.sid}'")  # the wrong length
        assert (await _put(c, w, _body(w.sid))).status_code == 200
        with pytest.raises(Exception, match="write-once"):
            await _sql(f"UPDATE desktop_setups SET wp_host_sign_pub = decode('04' || repeat('11', 64), 'hex') WHERE id = '{w.sid}'")
        with pytest.raises(Exception, match="write-once"):
            await _sql(f"UPDATE desktop_setups SET wp_host_sign_pub = NULL, wp_host_key_at = NULL WHERE id = '{w.sid}'")
        await _sql(f"UPDATE desktop_setups SET revoked_reason = 'x' WHERE id = '{w.sid}'")  # any other column is free
        assert bytes((await _stored(w.sid))[0]) == _raw(SK)


async def test_the_offer_records_the_hash_of_the_key_the_computer_has_and_the_exchange_compares_it_with_the_key_now(_the_line):
    from tests.test_5153_wp_exchange_door_realdb import _consumed, _exchange, _make_offer, _sessions, _verify

    reg, svc, _ = _the_line
    async with _client() as c:
        # (1) a computer with no key is offered nothing (C2): there is nothing to check a signature against
        w = await _w(c, "d5153 mac c1 cmp a", svc, reg)
        r = await c.post(f"/api/v2/desktop/computers/{w.sid}/wp/pipes", json={"phone_key_id": w.phone_id}, headers=_person(OWNER))
        assert r.status_code == 409 and r.json()["error"]["code"] == "computer_not_ready", r.text
        assert (await _sql(fetch=f"SELECT count(*) FROM wp_exchange_ids WHERE setup_id = '{w.sid}'"))[0][0] == 0
        # (2) the key is registered; the next offer records its hash and the exchange passes with signatures made by the keys on file
        assert (await _put(c, w, _body(w.sid, w.sk_h))).status_code == 200
        await _make_offer(w)
        assert bytes((await _sql(fetch=f"SELECT host_key_hash FROM wp_exchange_ids WHERE setup_id = '{w.sid}' AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1"))[0][0]) == hashlib.sha256(_raw(w.sk_h)).digest()
        await _verify(w)
        assert (await _exchange(w)).status_code == 200
        # (3) a record that says another key is refused (what a changed key would look like — the trigger forbids making one) — and a record with NO hash (an offer from before the key existed) is refused too
        for altered in ("decode(repeat('ab', 32), 'hex')", "NULL"):
            await _make_offer(w)
            await _sql(f"UPDATE wp_exchange_ids SET host_key_hash = {altered} WHERE setup_id = '{w.sid}' AND consumed_at IS NULL")
            await _verify(w)
            r = await _exchange(w)
            assert r.status_code == 409 and await _sessions() == 1, altered


# ---- codex round 1 (HIGH: the registration was not tied to the token's liveness; MED: the pair invariant; MED: no race tests) --------------------------------------------------------------------------------

async def _w(c, name, svc, reg):
    await _sql("DELETE FROM remote_devices")  # a person may hold only three phone keys: every world starts from none
    return await _world(c, name, svc, reg, offer=False, hostkey=False)


async def _register_direct(w, pub: bytes, *, token: str | None = None):
    from app.core.database import async_session_factory
    from app.services.wp_host_key import register

    async with async_session_factory() as db:
        word = await register(db, setup_id=w.sid, token_id=uuid_of(await _first_token_id(w.sid)), device_token=token or w.token, pub=pub)
        if word == "registered":
            await db.commit()
        else:
            await db.rollback()
        return word


def uuid_of(s):
    import uuid

    return uuid.UUID(str(s))


async def _first_token_id(sid):
    return (await _sql(fetch=f"SELECT id FROM desktop_device_tokens WHERE setup_id = '{sid}' LIMIT 1"))[0][0]


async def test_two_registrations_racing_for_one_computer_let_exactly_one_key_in(_the_line):
    import asyncio

    reg, svc, _ = _the_line
    async with _client() as c:
        for round_ in range(4):
            w = await _w(c, f"d5153 mac c1 race {round_}", svc, reg)
            first, second = await asyncio.gather(_put(c, w, _body(w.sid, SK)), _put(c, w, _body(w.sid, SK2)))
            codes = sorted([first.status_code, second.status_code])
            assert codes == [200, 409], (round_, codes, first.text, second.text)
            winner = SK if first.status_code == 200 else SK2
            assert bytes((await _stored(w.sid))[0]) == _raw(winner)
            # the same key racing itself: both are answered ok, one writes
            w2 = await _w(c, f"d5153 mac c1 race same {round_}", svc, reg)
            a, b = await asyncio.gather(_put(c, w2, _body(w2.sid, SK)), _put(c, w2, _body(w2.sid, SK)))
            assert sorted([a.json()["data"]["already"], b.json()["data"]["already"]]) == [False, True] and a.status_code == b.status_code == 200


async def test_a_token_that_is_gone_gets_no_answer_about_the_key_in_either_branch(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _w(c, "d5153 mac c1 gone", svc, reg)
        assert await _register_direct(w, _raw(SK)) == "registered"
        await _sql(f"UPDATE desktop_device_tokens SET revoked_at = now() WHERE setup_id = '{w.sid}'")
        # the token is revoked: neither the same key («already») nor another («different») is said — and nothing is written
        assert await _register_direct(w, _raw(SK)) == "gone"
        assert await _register_direct(w, _raw(SK2)) == "gone"
        w2 = await _w(c, "d5153 mac c1 gone2", svc, reg)
        await _sql(f"UPDATE desktop_device_tokens SET revoked_at = now() WHERE setup_id = '{w2.sid}'")
        assert await _register_direct(w2, _raw(SK)) == "gone" and (await _stored(w2.sid)) == (None, None)
        # the computer is disconnected / its switch is off
        w3 = await _w(c, "d5153 mac c1 gone3", svc, reg)
        await _sql(f"UPDATE desktop_setups SET revoked_at = now() WHERE id = '{w3.sid}'")
        assert await _register_direct(w3, _raw(SK)) == "gone" and (await _stored(w3.sid)) == (None, None)


async def test_a_revoke_that_commits_while_the_registration_waits_for_the_row_is_seen_after_the_wait(_the_line):
    """the real race: a writer holds the computer's row, revokes the token and commits while the registration waits — the registration re-reads the token AFTER the lock and writes nothing"""
    import asyncio

    from sqlalchemy import text

    from app.core.database import async_session_factory

    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _w(c, "d5153 mac c1 revoke race", svc, reg)

        async def revoker():
            async with async_session_factory() as db:
                await db.execute(text("SELECT id FROM desktop_setups WHERE id = CAST(:i AS uuid) FOR UPDATE"), {"i": str(w.sid)})
                held.set()
                await asyncio.sleep(0.1)  # (well inside the registration's 250 ms wait)
                await db.execute(text("UPDATE desktop_device_tokens SET revoked_at = now() WHERE setup_id = CAST(:i AS uuid)"), {"i": str(w.sid)})
                await db.commit()

        held = asyncio.Event()
        task = asyncio.create_task(revoker())
        await asyncio.wait_for(held.wait(), 5)
        word = await _register_direct(w, _raw(SK))
        await asyncio.wait_for(task, 5)
        assert word == "gone" and (await _stored(w.sid)) == (None, None), word


async def test_a_writer_that_holds_the_row_longer_than_the_wait_makes_the_answer_busy_and_writes_nothing(_the_line):
    import asyncio

    from sqlalchemy import text

    from app.core.database import async_session_factory

    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _w(c, "d5153 mac c1 busy", svc, reg)
        held = asyncio.Event()
        release = asyncio.Event()

        async def holder():
            async with async_session_factory() as db:
                await db.execute(text("SELECT id FROM desktop_setups WHERE id = CAST(:i AS uuid) FOR UPDATE"), {"i": str(w.sid)})
                held.set()
                await release.wait()
                await db.rollback()

        task = asyncio.create_task(holder())
        await asyncio.wait_for(held.wait(), 5)
        try:
            word = await _register_direct(w, _raw(SK))
        finally:
            release.set()  # (a failure above must never leave the holder waiting: the run would hang)
        await task
        assert word == "busy" and (await _stored(w.sid)) == (None, None)
        assert await _register_direct(w, _raw(SK)) == "registered"  # the same call goes through once the row is free


async def test_the_pair_invariant_a_time_without_a_key_a_key_without_a_time_an_insert_with_a_key_are_refused_by_the_database(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _w(c, "d5153 mac c1 pair", svc, reg)
        key_sql = "decode('04' || repeat('11', 64), 'hex')"
        with pytest.raises(Exception, match="check|constraint"):
            await _sql(f"UPDATE desktop_setups SET wp_host_key_at = now() WHERE id = '{w.sid}'")  # a time without a key
        with pytest.raises(Exception, match="check|constraint"):
            await _sql(f"UPDATE desktop_setups SET wp_host_sign_pub = {key_sql} WHERE id = '{w.sid}'")  # a key without a time
        assert (await _stored(w.sid)) == (None, None)
        assert (await _put(c, w, _body(w.sid))).status_code == 200
        with pytest.raises(Exception, match="write-once"):
            await _sql(f"UPDATE desktop_setups SET wp_host_key_at = now() WHERE id = '{w.sid}'")  # only the time
        with pytest.raises(Exception, match="write-once"):
            await _sql(f"UPDATE desktop_setups SET wp_host_key_at = NULL WHERE id = '{w.sid}'")
        # a row is never INSERTED with a key: the same row copied with its key is refused
        with pytest.raises(Exception, match="never inserted|registered with a proof"):
            await _sql(
                "INSERT INTO desktop_setups (id, org_id, device_name, code_hash, expires_at, wp_host_sign_pub, wp_host_key_at) "
                f"SELECT gen_random_uuid(), org_id, 'copy', 'copyhash' || gen_random_uuid(), expires_at, {key_sql}, now() FROM desktop_setups WHERE id = '{w.sid}'"
            )


def test_the_registration_is_the_only_writer_of_the_computers_signing_key():
    """a static scan: the column is assigned in one file (`app/services/wp_host_key.py`); other files only read it (the offer's hash, the exchange's compare)"""
    import re
    from pathlib import Path

    app = Path(__file__).resolve().parents[1] / "app"
    named = sorted(str(p.relative_to(app)) for p in app.rglob("*.py") if "wp_host_sign_pub" in p.read_text())
    assert named == ["models/desktop_setup.py", "routers/wp_offer.py", "services/wp_exchange_spend.py", "services/wp_host_key.py"], named
    writers = [n for n in named if re.search(r"wp_host_sign_pub\s*=[^=]|wp_host_key_at\s*=[^=]|\.values\([^)]*wp_host_sign_pub", (app / n).read_text()) and n != "models/desktop_setup.py"]
    assert writers == ["services/wp_host_key.py"], writers


async def test_an_offer_for_a_pairing_whose_generation_does_not_fit_32_bits_is_refused_and_makes_nothing(_the_line):
    from tests.test_5153_wp_exchange_door_realdb import _make_offer

    reg, svc, _ = _the_line
    async with _client() as c:
        await _sql("DELETE FROM remote_devices")
        w = await _world(c, "d5153 mac c1 gen range", svc, reg, offer=False)  # (with its signing key: a computer without one is offered nothing)
        await _sql(f"UPDATE remote_device_pairings SET generation = 4294967296 WHERE setup_id = '{w.sid}'")
        r = await c.post(f"/api/v2/desktop/computers/{w.sid}/wp/pipes", json={"phone_key_id": w.phone_id}, headers=_person(OWNER))
        assert r.status_code == 409 and r.json()["error"]["code"] == "pairing_generation_out_of_range", r.text
        assert (await _sql(fetch=f"SELECT count(*) FROM wp_exchange_ids WHERE setup_id = '{w.sid}'"))[0][0] == 0 and not [f for f in svc.drain(w.stream) if b"wp_offer" in f]
        await _sql(f"UPDATE remote_device_pairings SET generation = 4294967295 WHERE setup_id = '{w.sid}'")  # the largest u32 is carried as it is
        await _make_offer(w)
        assert (await _sql(fetch=f"SELECT pairing_generation FROM wp_exchange_ids WHERE setup_id = '{w.sid}'"))[0][0] == 4294967295


async def test_every_fact_that_makes_a_device_live_is_judged_after_the_locks_not_only_the_token(_the_line):
    """the same facts every other door of the line asks (`device_for_token`, the organization's switch): each one, taken away, makes the registration «gone» and writes nothing"""
    from tests.test_5153_wp_exchange_door_realdb import ORG

    reg, svc, _ = _the_line
    cases = {
        "the organization's switch is off": ("UPDATE organizations SET remote_control_enabled_at = NULL WHERE id = '%s'" % ORG, "UPDATE organizations SET remote_control_enabled_at = now() WHERE id = '%s'" % ORG),
        "the confirming person lost the seat": (
            "UPDATE org_members SET deleted_at = now() WHERE org_id = '%s' AND user_id = (SELECT confirmed_by FROM desktop_setups WHERE id = '{sid}')" % ORG,
            "UPDATE org_members SET deleted_at = NULL WHERE org_id = '%s'" % ORG,
        ),
    }
    async with _client() as c:
        for name, (take, give) in cases.items():
            w = await _w(c, f"d5153 mac c1 live {len(name)}", svc, reg)
            try:
                await _sql(take.replace("{sid}", str(w.sid)))
                assert await _register_direct(w, _raw(SK)) == "gone", name
                assert (await _stored(w.sid)) == (None, None), name
            finally:
                await _sql(give)
            assert await _register_direct(w, _raw(SK)) == "registered", name  # put back: the same call goes through


async def test_the_route_answers_each_word_of_the_registration_in_its_own_way(_the_line, monkeypatch):
    """the mapping of the service's words to answers: gone is the answer of a path that does not exist, different is the word the computer acts on, busy and error are «try again», nothing says more"""
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _w(c, "d5153 mac c1 words", svc, reg)
        want = {"gone": (404, None), "different": (409, "host_key_already_registered"), "busy": (503, "host_key_unavailable"), "error": (503, "host_key_unavailable")}
        for word, (status, code) in want.items():
            async def fake(db, **kw):
                return word
            monkeypatch.setattr(keydoor, "register", fake)
            r = await _put(c, w, _body(w.sid))
            assert r.status_code == status, (word, r.status_code, r.text)
            if code is not None:
                assert r.json()["error"]["code"] == code
        async def fake_already(db, **kw):
            return "already"
        monkeypatch.setattr(keydoor, "register", fake_already)
        r = await _put(c, w, _body(w.sid))
        assert r.status_code == 200 and r.json()["data"] == {"registered": True, "already": True}
