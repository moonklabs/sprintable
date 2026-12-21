"""[SID:5153 · session exchange 10c-1] the exchange door — `POST /api/v2/desktop/relay/wp/exchange` — on a real database, through the real app's auth.

What holds, and the test that goes RED when the line is taken out (the PR lists the mutations):
  an x_id is spent for a session whose person · organization · phone key · computer · pairing come from the x_id's record; only hashes are stored                → `test_an_x_id_is_spent_…`
  A GENERATION MOVED AFTER THE GUARD'S LOOK: everything else is the same again, only the counter differs → refused, nothing spent, the pipe ended
                                                                                                           → `test_exchange_consumption_refuses_when_a_generation_moved_after_verification`
  a revocation right after the offer issues no session; before or after the spend, either the issue fails or the session is void
                                                                                                           → `test_revocation_right_after_offer_issues_no_session` · `test_revocation_before_or_after_x_id_consumption_either_fails_issue_or_voids_it`
  every other fact the answer rests on, one by one (the same verdict as the guard's)                       → `test_every_fact_the_answer_rests_on_refuses_when_it_changes`
  one refusal, the same bytes, for every reason; an x_id is spent once, for its own computer, before it expires, for a pipe that is alive                    → `test_…refusal…` · `test_…spent_once…`
  the locks: a writer that holds a row the other way round never deadlocks with the exchange, and the writer is never the one the detector picks   → `test_the_exchange_gives_up_…`
  the door is behind the flag and on no list of paths the computer's product code may call; the reading side voids a session whose pairing moved       → `test_the_door_is_mounted_…` · `test_a_session_whose_pairing_…`
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
import uuid

import psycopg2
import pytest

from app.routers import wp_exchange as xdoor
from app.routers import wp_offer as door
from app.services import wp_exchange_spend as spend_mod
from app.services import wp_host_streams as hs
from app.services import wp_pipe_db as pdb
from app.services import wp_pipe_guard as guardmod
from app.services import wp_pipe_registry as regmod
from app.services import wp_pipe_wiring as wiring
from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    ORG,
    OWNER,
    PLAIN,
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _person,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4529_desktop_relay_realdb import _device
from tests.test_4533_agent_permissions_realdb import (  # noqa: F401 — the autouse remote-control fixture applies here too
    PHONES,
    _pair,
    _register,
    _remote_control_on,
)
from tests.test_5153_wp_guard_core import Clock, FakeConn, guarded, ready
from tests.wp_c2_actors import body_of, new_signing_key, raw_pub, signed_fields, spki_b64

_REAL_DB = os.environ.get("ALEMBIC_DATABASE_URL") or os.environ.get("PARITY_TEST_DATABASE_URL")
pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(not _REAL_DB, reason="real Postgres needed (ALEMBIC/PARITY_TEST_DATABASE_URL)")]

EXCHANGE = "/api/v2/desktop/relay/wp/exchange"


@pytest.fixture(autouse=True)
async def _the_line(world):
    """a process registry that takes offers, the computer's stream service on it, and BOTH doors mounted on the real app (main.py mounts them only with the line on)"""
    from app.main import app

    setup_loop = asyncio.get_running_loop()
    reg, clock = guarded(Clock())
    ready(reg)
    regmod.reset_registry_for_tests(reg)
    svc = hs.HostStreams(reg, clock=clock)
    svc.guard_apply(svc._now_ms(), set(), set())
    wiring._streams = svc
    wiring._guard = guardmod.PipeGuard(reg, lambda *a, **k: None, streams=svc)
    mounted_before = len(app.router.routes)
    for path in ("/api/v2/desktop/computers/{setup_id}/wp/pipes", EXCHANGE):
        assert not any(getattr(r, "path", "") == path for r in app.router.routes)  # the real app mounts them only with the line on
    app.include_router(door.router)
    app.include_router(xdoor.router)
    yield reg, svc, clock
    task = door._sweep_task[0]
    if task is not None:
        await task
    door._sweeping[0] = False
    door._last_purge[0] = float("-inf")
    door._sweep_task[0] = None
    assert asyncio.get_running_loop() is setup_loop
    del app.router.routes[mounted_before:]
    app.openapi_schema = None
    for service in {id(x): x for x in (svc, wiring._streams) if x is not None}.values():
        await service.aclose()
    await regmod.registry().aclose()
    await reg.aclose()
    wiring._streams = None
    wiring._guard = None
    regmod.reset_registry_for_tests(None)
    await _sql("DELETE FROM wp_sessions")
    await _sql("DELETE FROM wp_exchange_ids")


async def _setup_id(name):
    return (await _sql(fetch=f"SELECT id FROM desktop_setups WHERE device_name = '{name}'"))[0][0]


async def _token_id(setup_id):
    return str((await _sql(fetch=f"SELECT id FROM desktop_device_tokens WHERE setup_id = '{setup_id}' AND revoked_at IS NULL"))[0][0])


class W:
    """one computer with its token, its stream, one phone paired with it, and ONE offer made through the real offer door: the x_id the computer was handed"""

    def __init__(self, **kw):
        self.__dict__.update(kw)

    @property
    def headers(self):
        return {"authorization": f"Bearer {self.token}"}


async def _register_key(c, sk, who=OWNER, label="iPhone"):
    """a phone whose private key THIS test holds (the exchange checks the phone's signature)"""
    key, der = spki_b64(sk)
    r = await c.post(PHONES, json={"label": label, "public_key": key}, headers=_person(who))
    assert r.status_code == 201, r.text
    return r.json()["id"], der


async def _set_host_key(sid, sk):
    """the computer's signing key on its row (the registration route has its own tests; here the key is just there, as after a registration)"""
    await _sql(f"UPDATE desktop_setups SET wp_host_sign_pub = decode('{raw_pub(sk).hex()}', 'hex'), wp_host_key_at = now() WHERE id = '{sid}'")


async def _world(c, name, svc, reg, *, offer=True, hostkey=True) -> W:
    device = await _device(c, name=name)
    sk_a, sk_h = new_signing_key(), new_signing_key()
    phone_id, der = await _register_key(c, sk_a)
    await _pair(c, device["device_token"], der)
    sid = await _setup_id(name)
    if hostkey:
        await _set_host_key(sid, sk_h)
    stream = svc.open(str(sid), await _token_id(sid))
    w = W(sid=sid, phone_id=phone_id, token=device["device_token"], stream=stream, pipe_id=None, x_id=None, c=c, reg=reg, svc=svc, sk_a=sk_a, sk_h=sk_h, eph_a=os.urandom(32), eph_h=os.urandom(32))
    if offer:
        await _make_offer(w)
    return w


async def _make_offer(w):
    r = await w.c.post(f"/api/v2/desktop/computers/{w.sid}/wp/pipes", json={"phone_key_id": w.phone_id}, headers=_person(OWNER))
    assert r.status_code == 200, r.text
    frames = [f for f in w.svc.drain(w.stream) if b"wp_offer" in f]
    assert len(frames) == 1
    data = json.loads(frames[0].split(b"data: ", 1)[1].split(b"\n", 1)[0])
    w.pipe_id, w.x_id = data["pipe_id"], data["x_id"]
    w.phone_answer = r.json()
    return w


async def _verify(w):
    """the guard has looked at the pipe and found it alive (so a claim would be allowed) — what the exchange must NOT rely on"""
    w.reg.guard_apply(w.reg._now(), {bytes.fromhex(w.pipe_id)}, {bytes.fromhex(w.pipe_id)})


async def _exchange(w, x_id=None, headers=None, *, fields=None, body=None, **kw):
    """the exchange request an honest pair would make for `w` (`fields`/`kw` change it; `body` replaces the JSON)"""
    raw_x = None
    if isinstance(x_id, bytes):
        kw["x_id"] = x_id
    elif x_id is not None:
        try:
            if len(x_id) != 64:
                raise ValueError
            kw["x_id"] = bytes.fromhex(x_id)
        except ValueError:
            raw_x = x_id  # not a 32-byte hex value: it goes into the body as it is
    payload = body if body is not None else body_of(fields if fields is not None else signed_fields(w, **kw))
    if raw_x is not None:
        payload = {**payload, "x_id": raw_x}
    return await w.c.post(EXCHANGE, json=payload, headers=headers if headers is not None else w.headers)


async def _sessions():
    return (await _sql(fetch="SELECT count(*) FROM wp_sessions"))[0][0]


async def _consumed():
    return (await _sql(fetch="SELECT count(*) FROM wp_exchange_ids WHERE consumed_at IS NOT NULL"))[0][0]


def _alive(w) -> bool:
    return w.reg.find(bytes.fromhex(w.pipe_id), str(ORG), "computer", str(w.sid)) is not None


REFUSED = {"data": None, "error": {"code": "exchange_refused", "message": "the exchange was refused"}, "meta": None}


async def test_an_x_id_is_spent_for_a_session_made_from_its_record_and_only_hashes_are_kept(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c a", svc, reg)
        await _verify(w)
        r = await _exchange(w)
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-store"
        body = r.json()
        assert set(body) == {"session", "pipe_id", "expires_in_s"} and len(body["session"]) == 64 and body["pipe_id"] == w.pipe_id and body["expires_in_s"] == 1800
        row = (await _sql(fetch="SELECT token_hash, pipe_id, org_id, member_id, phone_key_id, setup_id, pairing_id, pairing_generation, device_generation, proof, revoked_at, expires_at - created_at FROM wp_sessions"))[0]
        rec = (await _sql(fetch="SELECT org_id, member_id, phone_key_id, setup_id, pairing_id, pairing_generation, device_generation, consumed_at FROM wp_exchange_ids"))[0]
        assert bytes(row[0]) == hashlib.sha256(bytes.fromhex(body["session"])).digest() and bytes(row[1]) == bytes.fromhex(w.pipe_id)
        assert tuple(map(str, row[2:9])) == tuple(map(str, rec[:7]))  # who it is for, and the two generations: the x_id's record, field for field
        assert row[9] == "sig_v1" and row[10] is None and row[11].total_seconds() == 1800 and rec[7] is not None
        dump = json.dumps([[str(x) for x in r_] for r_ in await _sql(fetch="SELECT * FROM wp_sessions")] + [[str(x) for x in r_] for r_ in await _sql(fetch="SELECT * FROM wp_exchange_ids")])
        assert body["session"] not in dump and w.x_id not in dump
        # the reading side takes it, and a token it was not given is nothing
        async with spend_mod_session() as db:
            got = await session_current(db, bytes.fromhex(body["session"]))
            assert got is not None and str(got.setup_id) == str(w.sid)
            assert await session_current(db, bytes(32)) is None


async def test_exchange_consumption_refuses_when_a_generation_moved_after_verification(_the_line):
    """THE condition for 10c (PO 12-08): the guard looked and found the pipe alive; then the pairing's generation moves while EVERYTHING ELSE is the same again (removed, put back); the exchange refuses, spends nothing,
    makes no session, and ends the pipe. Same for the phone key's generation (revoked, un-revoked). RED when the generation comparison is taken out of `spend`."""
    reg, svc, _ = _the_line
    async with _client() as c:
        for which, moves in (
            ("pairing", ["UPDATE remote_device_pairings SET removed_at = now() WHERE setup_id = '{sid}'", "UPDATE remote_device_pairings SET removed_at = NULL WHERE setup_id = '{sid}'"]),
            ("device", ["UPDATE remote_devices SET revoked_at = now() WHERE id = '{phone}'", "UPDATE remote_devices SET revoked_at = NULL WHERE id = '{phone}'"]),
        ):
            w = await _world(c, f"d5153 mac 10c gen {which}", svc, reg)
            await _verify(w)  # the guard's look: «alive» (a claim would pass)
            before = (await _sql(fetch=f"SELECT p.generation, d.generation FROM remote_device_pairings p JOIN remote_devices d ON d.id = p.remote_device_id WHERE p.setup_id = '{w.sid}'"))[0]
            for stmt in moves:
                await _sql(stmt.format(sid=w.sid, phone=w.phone_id))
            after = (await _sql(fetch=f"SELECT p.generation, d.generation, p.removed_at, d.revoked_at FROM remote_device_pairings p JOIN remote_devices d ON d.id = p.remote_device_id WHERE p.setup_id = '{w.sid}'"))[0]
            assert after[2] is None and after[3] is None  # everything but the counter is as it was
            assert (after[0] > before[0]) if which == "pairing" else (after[1] > before[1])
            assert _alive(w)  # and the pipe is still open: the guard has not had its next round
            r = await _exchange(w)
            assert r.status_code == 409 and r.json() == REFUSED, r.text
            assert await _sessions() == 0 and await _consumed() == 0
            assert not _alive(w)  # the pipe ended with the refusal, not at the guard's next round
            await _sql("DELETE FROM wp_exchange_ids")
            reg.cancel(bytes.fromhex(w.pipe_id))


async def test_revocation_right_after_offer_issues_no_session(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c rev", svc, reg)
        await _sql(f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{w.phone_id}'")
        r = await _exchange(w)
        assert r.status_code == 409 and r.json() == REFUSED
        assert await _sessions() == 0 and await _consumed() == 0


async def test_revocation_before_or_after_x_id_consumption_either_fails_issue_or_voids_it(_the_line):
    """the two orders of the same two transactions, made deterministic by holding one of them open: (A) the revocation holds the key row first → the exchange waits for it and refuses; (B) the exchange holds
    its SHARE locks first → the revocation waits for the exchange's commit, the session is issued, and the moment the revocation lands the session is void to the reading side and the guard's next round ends the pipe"""
    reg, svc, _ = _the_line
    async with _client() as c:
        # (A) revoke first, uncommitted; the exchange meets it and gives up or waits (it holds the revoker's row only for its 250 ms)
        w = await _world(c, "d5153 mac 10c ord a", svc, reg)
        conn = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
        try:
            conn.cursor().execute(f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{w.phone_id}'")
            task = asyncio.get_running_loop().create_task(_exchange(w))
            await asyncio.sleep(0.05)
            conn.commit()  # the revocation lands while the exchange is waiting (or just after it gave up)
            r = await asyncio.wait_for(task, 10)
        finally:
            conn.close()
        assert r.status_code == 409 and await _sessions() == 0
        # (B) the exchange first: hold the revoker back until the exchange has issued
        w2 = await _world(c, "d5153 mac 10c ord b", svc, reg)
        r = await _exchange(w2)
        assert r.status_code == 200
        token = bytes.fromhex(r.json()["session"])
        async with spend_mod_session() as db:
            assert await session_current(db, token) is not None
        await _sql(f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{w2.phone_id}'")
        async with spend_mod_session() as db:
            assert await session_current(db, token) is None  # void to the reading side the moment the revocation commits
        # and the guard's next round ends the pipe (the session row itself stays as a record: the reader, not the row, says «void»)
        assert _alive(w2)
        at, asked = reg.guard_snapshot()
        verdict = await pdb.guard_query(asked)
        reg.guard_apply(at, {pid for pid, _ in asked}, set(verdict.pipe_ids))
        assert not _alive(w2)
        assert (await _sql(fetch=f"SELECT count(*), count(revoked_at) FROM wp_sessions WHERE setup_id = '{w2.sid}'"))[0] == (1, 0)


async def _token_id_any(setup_id):
    return str((await _sql(fetch=f"SELECT id FROM desktop_device_tokens WHERE setup_id = '{setup_id}'"))[0][0])


_SIG = frozenset({"sig_v1"})


async def session_current(db, token, *, alive=True, accepted=_SIG):
    """the reader as the gateway step will call it; `accepted` is what the test says the reader takes (production takes `sig_v1`)"""
    return await spend_mod.session_current(db, token, pipe_alive=lambda *a: alive, accepted_proofs=accepted)


def spend_mod_session():
    from app.core.database import async_session_factory

    return async_session_factory()


async def test_every_fact_the_answer_rests_on_refuses_when_it_changes(_the_line):
    """the same facts the guard asks (`GUARD_SQL`), one by one; each is a state change that moves NO generation or only the one counter — so each is a line of `spend` of its own"""
    reg, svc, _ = _the_line
    cases = {
        "the computer is disconnected": "UPDATE desktop_setups SET revoked_at = now() WHERE id = '{sid}'",
        "the computer's token is revoked": "UPDATE desktop_device_tokens SET revoked_at = now() WHERE setup_id = '{sid}'",
        "the organization's switch is off": "UPDATE organizations SET remote_control_enabled_at = NULL WHERE id = '{org}'",
        "the pairing is removed": "UPDATE remote_device_pairings SET removed_at = now() WHERE setup_id = '{sid}'",
        "the phone key is revoked": "UPDATE remote_devices SET revoked_at = now() WHERE id = '{phone}'",
        "the confirming person lost the seat": "UPDATE org_members SET deleted_at = now() WHERE org_id = '{org}' AND user_id = (SELECT confirmed_by FROM desktop_setups WHERE id = '{sid}')",
    }
    HOST_SIDE = {"the computer is disconnected", "the computer's token is revoked", "the organization's switch is off", "the confirming person lost the seat"}
    async with _client() as c:
        for n, (name, stmt) in enumerate(cases.items()):
            w = await _world(c, f"d5153 mac 10c fact {n}", svc, reg)
            await _verify(w)
            await _sql(stmt.format(sid=w.sid, org=ORG, phone=w.phone_id))
            if name in HOST_SIDE:
                # the door itself already says «not found» to a computer whose token is no longer good (the same answer as for a path that does not exist) …
                assert (await _exchange(w)).status_code == 404, name
                # … and the spend, asked directly, as a call that got past the door a moment BEFORE the change, refuses on its own
                async with spend_mod_session() as db:
                    got = await spend_mod.spend(db, **signed_fields(w), setup_id=w.sid, token_id=uuid.UUID(await _token_id_any(w.sid)), device_token=w.token, pipe_alive=lambda *a: True)
                    await db.rollback()
                assert isinstance(got, spend_mod.Refused) and got.reason == "moved", (name, got)
            else:
                r = await _exchange(w)
                assert r.status_code == 409 and r.json() == REFUSED, (name, r.status_code, r.text)
            assert await _sessions() == 0 and await _consumed() == 0, name
            await _sql("UPDATE organizations SET remote_control_enabled_at = now() WHERE id = '%s'" % ORG)
            await _sql("UPDATE org_members SET deleted_at = NULL WHERE org_id = '%s'" % ORG)
            reg.cancel(bytes.fromhex(w.pipe_id))
            await _sql("DELETE FROM remote_devices")  # (a person may hold three phone keys: each case starts from none)


async def test_an_x_id_is_spent_once_for_its_own_computer_before_it_expires_for_a_live_pipe(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        a = await _world(c, "d5153 mac 10c once a", svc, reg)
        b = await _world(c, "d5153 mac 10c once b", svc, reg)
        await _verify(a)
        await _verify(b)
        # another computer's token with this computer's x_id: refused, and nothing is spent
        r = await _exchange(a, headers=b.headers)
        assert r.status_code == 409 and r.json() == REFUSED and await _consumed() == 0
        # the right computer: once
        assert (await _exchange(a)).status_code == 200
        again = await _exchange(a)
        assert again.status_code == 409 and again.json() == REFUSED and await _sessions() == 1
        async with spend_mod_session() as db:  # asked directly, the second spend says WHY: the x_id is not there to spend (not «a database error stopped the second session»)
            second = await spend_mod.spend(db, **signed_fields(a), setup_id=a.sid, token_id=uuid.UUID(await _token_id(a.sid)), device_token=a.token, pipe_alive=lambda *x: True)
            await db.rollback()
        assert isinstance(second, spend_mod.Refused) and second.reason == "unknown", second
        # an unknown x_id
        r = await _exchange(b, x_id=os.urandom(32).hex())
        assert r.status_code == 409 and r.json() == REFUSED
        # an expired one
        await _sql(f"UPDATE wp_exchange_ids SET created_at = now() - interval '60 seconds', expires_at = now() - interval '40 seconds' WHERE setup_id = '{b.sid}'")
        r = await _exchange(b)
        assert r.status_code == 409 and r.json() == REFUSED and await _sessions() == 1


async def test_an_x_id_of_a_pipe_that_has_closed_spends_nothing_and_a_pipe_that_closes_during_the_spend_voids_the_session(_the_line, monkeypatch):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c pipe", svc, reg)
        await _verify(w)
        reg.cancel(bytes.fromhex(w.pipe_id))  # the pipe is gone (its window ran out, the guard closed it …)
        r = await _exchange(w)
        assert r.status_code == 409 and r.json() == REFUSED and await _sessions() == 0 and await _consumed() == 0
        # a pipe that is alive at the spend's look and gone before the answer: the committed session is voided, the answer is the refusal
        w2 = await _world(c, "d5153 mac 10c pipe2", svc, reg)
        await _verify(w2)
        real_find = reg.find
        calls = {"n": 0}

        def find(pid, org, kind, ident):
            calls["n"] += 1
            if calls["n"] >= 2:  # the second look is the one after the commit
                reg.cancel(pid)
            return real_find(pid, org, kind, ident)

        monkeypatch.setattr(reg, "find", find)
        r = await _exchange(w2)
        assert r.status_code == 409 and r.json() == REFUSED, r.text
        assert (await _sql(fetch="SELECT count(*), count(revoked_at) FROM wp_sessions"))[0] == (1, 1)  # made, then voided


async def test_a_body_that_is_not_exactly_the_one_field_is_refused_without_echoing_a_word_of_it(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c body", svc, reg)
        for raw in (b"{}", b'{"x_id": 5}', b'{"x_id": "zz"}', json.dumps({"x_id": w.x_id, "member_id": "someone"}).encode(), b"not json", b'{"x_id": "' + b"a" * 200 + b'"}', b""):
            r = await c.post(EXCHANGE, content=raw, headers={**w.headers, "content-type": "application/json"})
            assert r.status_code == 422, (raw[:30], r.status_code)
            assert r.json() == {"data": None, "error": {"code": "invalid_request", "message": "the request body is not valid"}, "meta": None}
        assert await _sessions() == 0 and await _consumed() == 0
        # no token, a wrong token, no line: the answer of a path that does not exist
        for h in ({}, {"authorization": "Bearer nope"}, {"authorization": "Basic abc"}):
            r = await _exchange(w, headers=h)
            assert r.status_code == 404 and r.json() == {"detail": "Not Found"}
        wiring._guard = None
        r = await _exchange(w)
        assert r.status_code == 404 and r.json() == {"detail": "Not Found"}


async def test_no_secret_of_an_exchange_reaches_a_log(_the_line, caplog):
    import logging

    reg, svc, _ = _the_line
    caplog.set_level(logging.DEBUG)
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c log", svc, reg)
        await _verify(w)
        bad = signed_fields(w, tamper={"sig_a": lambda b: bytes([b[0] ^ 1]) + b[1:]})
        await _exchange(w, fields=bad)  # a signature that does not hold: it reaches the signature step and is logged there (the x_id is not spent)
        fields = signed_fields(w)
        r = await _exchange(w, fields=fields)
        session = r.json()["session"]
        await _exchange(w, fields=fields)  # a refusal too (spent)
        await _exchange(w, x_id="g" * 64)
        text = "\n".join(rec.getMessage() for rec in caplog.records)
        every = [session, w.x_id, w.token] + [v.hex() for k, v in {**fields, **{"bad_" + k: v for k, v in bad.items()}}.items() if isinstance(v, bytes)]
        assert len(every) >= 3 + 6 + 6
        for secret in every:
            assert secret not in text, secret[:8]


async def test_the_exchange_gives_up_within_its_lock_timeout_when_a_writer_holds_a_row_the_other_way_round(_the_line):
    """the ring, made real: the exchange holds the computer's row (FOR SHARE) and waits for the phone key's row, which the account cut-off holds; the cut-off then reaches for the computer's row. Postgres' detector
    would pick one of them after a second — the exchange gives up first (250 ms): the cut-off finishes, nobody is aborted by the detector, the x_id is NOT spent, and a later try issues the session."""
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c ring", svc, reg)
        await _verify(w)
        conn = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
        try:
            cur = conn.cursor()
            cur.execute(f"UPDATE remote_devices SET label = label WHERE id = '{w.phone_id}'")  # (1) the key row, held (no generation moves: label is not an identity field)
            started = time.monotonic()
            task = asyncio.get_running_loop().create_task(_exchange(w))
            await asyncio.sleep(0.1)  # the exchange holds the computer's row and waits for the key's
            await asyncio.get_running_loop().run_in_executor(None, lambda: cur.execute(f"UPDATE desktop_setups SET revoked_reason = revoked_reason WHERE id = '{w.sid}'"))  # (2) the cut-off's second step: no deadlock
            r = await asyncio.wait_for(task, 10)
            elapsed = time.monotonic() - started
            conn.commit()
        finally:
            conn.close()
        assert r.status_code == 409 and r.json() == REFUSED
        assert elapsed < 0.95, elapsed  # inside the detector's second
        assert await _consumed() == 0 and await _sessions() == 0 and _alive(w)  # nothing spent; the pipe is untouched (a lock that timed out says nothing about the pairing)
        ok = await _exchange(w)
        assert ok.status_code == 200


async def test_an_exchange_that_finds_a_row_held_waits_for_it_and_its_own_four_locks_are_held_to_the_commit(_the_line):
    """(1) a row another writer holds is waited for (inside the 250 ms), not overrun; (2) from the spend until the commit the computer's row, its token's row, the phone key's row and the pairing's row each
    refuse a writer — the SHARE locks are really taken, on each of the four"""
    import psycopg2.errors

    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c wait", svc, reg)
        await _verify(w)
        conn = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
        try:
            cur = conn.cursor()
            cur.execute(f"SELECT 1 FROM remote_device_pairings WHERE setup_id = '{w.sid}' FOR UPDATE")
            task = asyncio.get_running_loop().create_task(_exchange(w))
            await asyncio.sleep(0.12)
            assert not task.done(), "the exchange did not wait for the holder of the pairing's row"
            conn.commit()  # released inside the 250 ms
            r = await asyncio.wait_for(task, 10)
        finally:
            conn.close()
        assert r.status_code == 200
        # (2) a spend that has not committed yet holds all four
        w2 = await _world(c, "d5153 mac 10c held", svc, reg)
        await _verify(w2)
        async with spend_mod_session() as db:
            got = await spend_mod.spend(db, **signed_fields(w2), setup_id=w2.sid, token_id=uuid.UUID(await _token_id(w2.sid)), device_token=w2.token, pipe_alive=lambda *a: True)
            assert isinstance(got, spend_mod.Issued)
            for table, where in (("desktop_setups", f"id = '{w2.sid}'"), ("desktop_device_tokens", f"setup_id = '{w2.sid}'"),
                                 ("remote_devices", f"id = '{w2.phone_id}'"), ("remote_device_pairings", f"setup_id = '{w2.sid}'")):
                other = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
                try:
                    ocur = other.cursor()
                    ocur.execute("SET lock_timeout = '150ms'")
                    col = {"desktop_setups": "revoked_reason", "desktop_device_tokens": "revoked_at", "remote_devices": "label", "remote_device_pairings": "reported_at"}[table]
                    with pytest.raises(psycopg2.errors.LockNotAvailable):
                        ocur.execute(f"UPDATE {table} SET {col} = {col} WHERE {where}")
                finally:
                    other.rollback()
                    other.close()
            await db.rollback()


async def test_a_session_whose_pairing_moved_after_the_issue_is_void_to_the_reading_side(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c read", svc, reg)
        await _verify(w)
        token = bytes.fromhex((await _exchange(w)).json()["session"])
        async with spend_mod_session() as db:
            assert await session_current(db, token) is not None
        await _sql(f"UPDATE remote_device_pairings SET removed_at = now() WHERE setup_id = '{w.sid}'")
        await _sql(f"UPDATE remote_device_pairings SET removed_at = NULL WHERE setup_id = '{w.sid}'")  # removed and put back: the state is as it was, the generation is not
        async with spend_mod_session() as db:
            assert await session_current(db, token) is None
        # and a session whose proof is not one the reader knows, or that is revoked or expired, is nothing either
        w2 = await _world(c, "d5153 mac 10c read2", svc, reg)
        await _verify(w2)
        t2 = bytes.fromhex((await _exchange(w2)).json()["session"])
        await _sql(f"UPDATE wp_sessions SET expires_at = now() - interval '1 second', created_at = now() - interval '1 hour' WHERE setup_id = '{w2.sid}'")
        async with spend_mod_session() as db:
            assert await session_current(db, t2) is None


def test_the_door_is_mounted_only_with_the_line_on_and_reads_no_command_row_and_no_request_names_a_person():
    src = open("app/main.py").read()
    blocks = re.findall(r"\n( *)if _wp_pipe_line_on\(\):[^\n]*\n((?:\1 {4}[^\n]*\n|\n)+)", src)
    assert any("wp_exchange" in body and "include_router(_wp_exchange.router)" in body for _ind, body in blocks)
    assert len(re.findall(r"include_router\(_wp_exchange\.router\)", src)) == 1  # nowhere outside that block
    for path in ("app/routers/wp_exchange.py", "app/services/wp_exchange_spend.py"):
        code = open(path).read()
        assert not re.search(r"DesktopCommand|relay_command|desktop_relay_command|command_queue|enqueue|\bcmd\b", code)
    code = open("app/routers/wp_exchange.py").read()
    assert 'set(data) != set(_FIELDS) | {"ts_h_ms"}' in code and set(xdoor._FIELDS) == {"x_id", "m1", "e_h", "n_h", "sig_h", "sig_a"}  # the body names the x_id, the handshake and the clock, and nothing else: no person, no organization, no role
    # the spend is the ONLY writer of the spent mark and of a session row
    for root, _dirs, files in os.walk("app"):
        for f in files:
            if f.endswith(".py") and f not in ("wp_exchange_spend.py", "wp_exchange.py"):
                text = open(os.path.join(root, f)).read()
                assert not re.search(r"WpSession\(", text), f
                assert not re.search(r"consumed_at\s*=", text) or "wp_exchange_ids" not in text or f == "wp_pipe_db.py", f


async def test_the_reader_takes_only_a_signed_session_and_none_for_a_pipe_that_is_gone(_the_line):
    """PO 12-09, condition 2: a session made without the signatures is no authority. The reader's accepted set is {sig_v1} in production code and a proof the row does not carry takes nothing. And a token that comes for a
    pipe the registry no longer has is nothing (the answer may have been sent after the pipe closed)"""
    reg, svc, _ = _the_line
    assert spend_mod.ACCEPTED_PROOFS == frozenset({"sig_v1"}) and spend_mod.PROOF_SIG == "sig_v1"
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c reader", svc, reg)
        await _verify(w)
        token = bytes.fromhex((await _exchange(w)).json()["session"])
        async with spend_mod_session() as db:
            assert await spend_mod.session_current(db, token, pipe_alive=lambda *a: True) is not None  # the production default
            assert await session_current(db, token) is not None
            assert await session_current(db, token, alive=False) is None
            assert await session_current(db, token, accepted=frozenset({"none"})) is None  # a proof the row does not carry
            assert await session_current(db, token, accepted=frozenset()) is None  # nothing accepted, nothing taken


async def test_a_spend_that_waits_for_a_pairing_row_re_reads_it_after_the_wait(_the_line):
    """the generation moves while the exchange WAITS for the pairing's row (a writer holds it with an uncommitted change): after the wait the exchange sees the committed generation and refuses"""
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac 10c reread", svc, reg)
        await _verify(w)
        conn = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
        try:
            cur = conn.cursor()
            cur.execute(f"UPDATE remote_device_pairings SET paired_at = paired_at + interval '1 second' WHERE setup_id = '{w.sid}'")  # an identity change: the trigger raises the generation; not committed yet
            task = asyncio.get_running_loop().create_task(_exchange(w))
            await asyncio.sleep(0.08)
            assert not task.done()
            conn.commit()  # inside the 250 ms
            r = await asyncio.wait_for(task, 10)
        finally:
            conn.close()
        assert r.status_code == 409 and r.json() == REFUSED
        assert await _sessions() == 0 and await _consumed() == 0 and not _alive(w)  # refused for «moved», not for «busy»: the pipe is ended
