"""[SID:5153 · session exchange 10b-3b] the offer door — `POST /api/v2/desktop/computers/{id}/wp/pipes` — on a real database, through the real app's auth.

What holds, and the test that goes RED when the line is taken out (the PR lists the mutations):
  the answer carries `pipe_id` · `ticket` · `cap_phone` · `x_id` · `gen` (C2); the computer's box gets `cap_host` · `x_id`; the registry holds the HASHES that match; the x_id row keeps a hash and the pairing identity      → `test_an_offer_…happy`
  a credential leaves only after the commit; a failure after the registry `offer` ends the pipe and nothing has left (design §3 · order 2 → 3 → 4)                                                      → `test_…order…` · `test_a_commit_that_fails_…` · `test_an_insert_that_fails_…`
  every refusal is before any pipe or row exists: phone not paired · not the person's computer · the switch off · the computer not listening · the owner's slots full                              → `test_a_refusal_…`
  a full box ends the pipe again; no secret reaches a log; the answer is `no-store`; no command table is read or written                                                                               → `test_…`
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import uuid

import pytest

from app.routers import wp_offer as door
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
    _pair,
    _register,
    _remote_control_on,
)
from tests.test_5153_wp_guard_core import Clock, FakeConn, guarded, ready
from tests.wp_c2_actors import new_signing_key, raw_pub

_REAL_DB = os.environ.get("ALEMBIC_DATABASE_URL") or os.environ.get("PARITY_TEST_DATABASE_URL")
pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(not _REAL_DB, reason="real Postgres needed (ALEMBIC/PARITY_TEST_DATABASE_URL)")]


@pytest.fixture(autouse=True)
async def _the_line(world):
    """a process registry that takes offers (the guard has «succeeded»), the computer's stream service on it, and the door mounted on the real app (it is mounted by `main.py` only with the line on)"""
    from app.main import app

    import asyncio

    setup_loop = asyncio.get_running_loop()
    reg, clock = guarded(Clock())
    ready(reg)
    regmod.reset_registry_for_tests(reg)
    svc = hs.HostStreams(reg, clock=clock)
    svc.guard_apply(svc._now_ms(), set(), set())
    wiring._streams = svc
    wiring._guard = guardmod.PipeGuard(reg, lambda *a, **k: None, streams=svc)  # never started: the door only needs to know the line runs
    mounted_before = len(app.router.routes)
    assert not any(getattr(r, "path", "") == "/api/v2/desktop/computers/{setup_id}/wp/pipes" for r in app.router.routes)  # the real app mounts it only with the line on
    app.include_router(door.router)
    yield reg, svc, clock
    await _settle_sweep()  # a sweep an offer started does not outlive its test
    door._sweeping[0] = False
    door._last_purge[0] = float("-inf")
    door._sweep_task[0] = None
    assert asyncio.get_running_loop() is setup_loop, "the test and this fixture's teardown run on different event loops: a sweeper task made by the test could not be awaited here"
    for r_ in {id(x): x for x in (reg, regmod.registry())}.values():
        assert r_._sweeper is None or r_._sweeper.get_loop() is asyncio.get_running_loop(), (r_ is reg, r_._sweeper)
    del app.router.routes[mounted_before:]  # the door does not stay on the process's app for the tests that run after this file
    app.openapi_schema = None
    for service in {id(x): x for x in (svc, wiring._streams) if x is not None}.values():
        await service.aclose()
    await regmod.registry().aclose()  # whichever registry the test left as the process's, and the one made here
    await reg.aclose()
    wiring._streams = None
    wiring._guard = None
    regmod.reset_registry_for_tests(None)
    await _sql("DELETE FROM wp_exchange_ids")


async def _setup_id(name):
    return (await _sql(fetch=f"SELECT id FROM desktop_setups WHERE device_name = '{name}'"))[0][0]


async def _token_id(setup_id):
    return str((await _sql(fetch=f"SELECT id FROM desktop_device_tokens WHERE setup_id = '{setup_id}' AND revoked_at IS NULL"))[0][0])


async def _world(c, name, *, listening=True, svc=None, hostkey=True):
    device = await _device(c, name=name)
    phone_id, der = await _register(c)
    await _pair(c, device["device_token"], der)
    sid = await _setup_id(name)
    if hostkey:  # [C2] a computer that has registered no signing key is offered no pipe: here it has one, as after a registration
        await _sql(f"UPDATE desktop_setups SET wp_host_sign_pub = decode('{raw_pub(new_signing_key()).hex()}', 'hex'), wp_host_key_at = now() WHERE id = '{sid}'")
    stream = svc.open(str(sid), await _token_id(sid)) if listening and svc is not None else None
    return sid, phone_id, stream


def url(sid):
    return f"/api/v2/desktop/computers/{sid}/wp/pipes"


async def _offer(c, sid, phone_id, who=OWNER):
    return await c.post(url(sid), json={"phone_key_id": phone_id}, headers=_person(who))


async def _rows():
    return (await _sql(fetch="SELECT count(*) FROM wp_exchange_ids"))[0][0]


async def _settle_sweep():
    """wait for the sweep an offer started (the offer itself does not)"""
    task = door._sweep_task[0]
    if task is not None:
        await task


def frame_of(svc, stream):
    """the one wp_offer frame the computer's stream would send: (pipe_id, cap_host, x_id) as hex"""
    frames = [f for f in svc.drain(stream) if b"wp_offer" in f]
    assert len(frames) == 1, frames
    data = json.loads(frames[0].split(b"data: ", 1)[1].split(b"\n", 1)[0])
    return data["pipe_id"], data["cap_host"], data["x_id"]


async def test_an_offer_gives_the_phone_its_place_and_the_computer_its_part_and_keeps_only_hashes(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153a", svc=svc)
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-store"
        body = r.json()
        assert set(body) == {"pipe_id", "ticket", "cap_phone", "x_id", "gen"} and len(body["pipe_id"]) == 32 and len(body["ticket"]) == 64 and len(body["cap_phone"]) == 64
        pipe_id, cap_host, x_id = frame_of(svc, stream)
        assert pipe_id == body["pipe_id"] and len(cap_host) == 64 and len(x_id) == 64
        assert body["x_id"] == x_id and isinstance(body["gen"], int) and 0 <= body["gen"] < 2**32  # [C2] the phone puts these into its first handshake message
        assert len({body["ticket"], body["cap_phone"], cap_host, x_id}) == 4  # four independent secrets
        # the registry holds the hashes of exactly these secrets
        found = reg.find_by_ticket(bytes.fromhex(pipe_id), hashlib.sha256(bytes.fromhex(body["ticket"])).digest())
        assert found is not None and found[1] == "a"
        pipe = found[0]
        assert pipe.sides["a"].cap_hash == hashlib.sha256(bytes.fromhex(body["cap_phone"])).digest()
        assert pipe.sides["h"].cap_hash == hashlib.sha256(bytes.fromhex(cap_host)).digest()
        assert pipe.sides["a"].principal == ("phone", str(phone_id)) and pipe.sides["h"].principal == ("computer", str(sid))
        # the database holds the hash of x_id and who it is for — never the plaintext, never a ticket or a capability
        row = (await _sql(fetch="SELECT x_id_hash, pipe_id, setup_id, phone_key_id, consumed_at FROM wp_exchange_ids"))[0]
        assert bytes(row[0]) == pdb.hash_x_id(bytes.fromhex(x_id)) and bytes(row[1]) == bytes.fromhex(pipe_id)
        assert str(row[2]) == str(sid) and str(row[3]) == str(phone_id) and row[4] is None
        dump = json.dumps([[str(x) for x in r] for r in await _sql(fetch="SELECT * FROM wp_exchange_ids")])
        for secret in (body["ticket"], body["cap_phone"], cap_host, x_id):
            assert secret not in dump
        # and the two capabilities are really the ones the sides take (the guard has looked at the pipe)
        reg.guard_apply(reg._now(), {bytes.fromhex(pipe_id)}, {bytes.fromhex(pipe_id)})
        assert reg.claim(pipe, "a", bytes.fromhex(body["cap_phone"]), FakeConn()) is True
        assert reg.claim(pipe, "h", bytes.fromhex(cap_host), FakeConn()) is True


async def test_the_order_is_offer_then_insert_then_commit_then_the_box_then_the_answer(_the_line, monkeypatch):
    reg, svc, _ = _the_line
    events: list[str] = []
    real_offer, real_record, real_put = reg.offer, pdb.record_exchange_id, svc.put

    def offer(**kw):
        events.append("offer")
        return real_offer(**kw)

    async def record(db, **kw):
        events.append("insert")
        return await real_record(db, **kw)

    def put(*a, **kw):
        events.append("box")
        return real_put(*a, **kw)

    from sqlalchemy.ext.asyncio import AsyncSession

    real_commit = AsyncSession.commit

    async def commit(self, *a, **kw):
        if "insert" in events and "commit" not in events:
            events.append("commit")
        return await real_commit(self, *a, **kw)

    monkeypatch.setattr(reg, "offer", offer)
    monkeypatch.setattr(door, "record_exchange_id", record)
    monkeypatch.setattr(svc, "put", put)
    monkeypatch.setattr(AsyncSession, "commit", commit)
    async with _client() as c:
        sid, phone_id, _stream = await _world(c, "d4424 mac 5153b", svc=svc)
        events.clear()
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 200
        assert events == ["offer", "insert", "commit", "box"], events  # (the answer is built after the box: it is the last line of the handler)


async def test_a_commit_that_fails_ends_the_pipe_and_nothing_has_left(_the_line, monkeypatch, caplog):
    reg, svc, _ = _the_line
    from sqlalchemy.ext.asyncio import AsyncSession

    armed = {"on": False}
    real_record, real_commit = pdb.record_exchange_id, AsyncSession.commit

    async def record(db, **kw):
        out = await real_record(db, **kw)
        armed["on"] = True
        return out

    async def commit(self, *a, **kw):
        if armed["on"]:
            raise RuntimeError("the database went away")
        return await real_commit(self, *a, **kw)

    monkeypatch.setattr(door, "record_exchange_id", record)
    monkeypatch.setattr(AsyncSession, "commit", commit)
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153c", svc=svc)
        caplog.set_level(logging.DEBUG)
        r = await _offer(c, sid, phone_id)
        armed["on"] = False
        assert r.status_code == 500 and "pipe_id" not in r.text and "ticket" not in r.text and "cap_phone" not in r.text
        assert reg.open_pipes == 0 and reg.snapshot()["pipes"] == 0  # the pipe and its counters are given back
        assert svc.drain(stream) == [] and svc.box_size(str(sid)) == 0  # the computer was told nothing
        assert await _rows() == 0  # the insert was never committed


async def test_an_insert_that_fails_leaves_no_pipe_and_no_counter(_the_line, monkeypatch):
    reg, svc, _ = _the_line

    async def record(db, **kw):
        raise RuntimeError("insert failed")

    monkeypatch.setattr(door, "record_exchange_id", record)
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153d", svc=svc)
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 500
        assert reg.open_pipes == 0 and svc.drain(stream) == [] and await _rows() == 0


async def test_a_full_box_ends_the_pipe_again_and_says_the_computer_is_busy(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153e", svc=svc)
        for n in range(hs.BOX_MAX):  # the computer has not taken its earlier frames
            pid = reg.offer(org_id="o", member_id="m", principals={"a": ("phone", f"p{n}"), "h": ("computer", f"c{n}")}, cap_hashes={"a": b"a" * 32, "h": b"h" * 32},
                            ticket_hash=b"t" * 32, identity=pdb.PairIdentity("o", "m", "p", "s", "x", 1, 1))
            svc.put(str(sid), pid, b"H" * 32, b"X" * 32)
        before = reg.open_pipes
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 503 and r.json()["error"]["code"] == "computer_busy" and r.headers["retry-after"] == "5"
        assert "ticket" not in r.text and "cap_phone" not in r.text
        assert reg.open_pipes == before  # the pipe of this offer is gone again
        assert await _rows() == 0  # …and so is its committed row: nothing was handed on, nothing is left to say


async def test_a_refusal_before_any_pipe_exists_for_every_gate(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153f", svc=svc)
        other_phone, _der = await _register(c)  # a phone of the person's that is NOT paired with this computer
        cases = []
        r = await _offer(c, sid, other_phone)
        cases.append(("not paired", r.status_code, r.json()["error"]["code"]))
        r = await _offer(c, sid, phone_id, who=PLAIN)
        cases.append(("not the persons computer", r.status_code, r.json()["error"]["code"]))
        r = await _offer(c, uuid.uuid4(), phone_id)
        cases.append(("no such computer", r.status_code, r.json()["error"]["code"]))
        await _sql(f"UPDATE organizations SET remote_control_enabled_at = NULL WHERE id = '{ORG}'")
        r = await _offer(c, sid, phone_id)
        cases.append(("switch off", r.status_code, r.json()["error"]["code"]))
        assert r.headers["cache-control"] == "no-store"
        await _sql(f"UPDATE organizations SET remote_control_enabled_at = now() WHERE id = '{ORG}'")
        await _sql(f"UPDATE desktop_setups SET confirmed_by = '{PLAIN}' WHERE id = '{sid}'")  # the phone is still paired, but the computer was paired by someone else
        r = await _offer(c, sid, phone_id)
        cases.append(("computer paired by someone else", r.status_code, r.json()["error"]["code"]))
        await _sql(f"UPDATE desktop_setups SET confirmed_by = '{OWNER}', revoked_at = now() WHERE id = '{sid}'")  # the computer's line is cut
        r = await _offer(c, sid, phone_id)
        cases.append(("computer disconnected", r.status_code, r.json()["error"]["code"]))
        await _sql(f"UPDATE desktop_setups SET revoked_at = NULL WHERE id = '{sid}'")
        assert cases == [("not paired", 409, "phone_not_paired"), ("not the persons computer", 409, "phone_not_paired"),  # one answer for «that phone is not paired with it», whoever asks and whatever the computer is
                         ("no such computer", 409, "phone_not_paired"), ("switch off", 403, "remote_control_off"),
                         ("computer paired by someone else", 409, "phone_not_paired"), ("computer disconnected", 409, "phone_not_paired")]
        assert r.headers["cache-control"] == "no-store"  # a refusal is no-store too
        assert reg.open_pipes == 0 and svc.drain(stream) == [] and await _rows() == 0


async def test_a_computer_that_is_not_listening_is_refused_before_a_pipe_is_made(_the_line, monkeypatch):
    reg, svc, _ = _the_line
    calls = []
    real_record = door.record_exchange_id

    async def record(db, **kw):
        calls.append(1)
        return await real_record(db, **kw)

    monkeypatch.setattr(door, "record_exchange_id", record)
    async with _client() as c:
        sid, phone_id, _none = await _world(c, "d4424 mac 5153g", svc=svc, listening=False)
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 409 and r.json()["error"]["code"] == "computer_not_listening"
        assert reg.open_pipes == 0 and await _rows() == 0
        assert calls == []  # asked BEFORE anything is written: no row was made and taken back


async def test_an_owner_whose_slots_are_full_is_refused_with_a_retry_hint_and_nothing_is_left(_the_line):
    reg, svc, clock = _the_line
    real = regmod.PipeRegistry(clock=clock, sweep_s=3600, quotas={**regmod.NO_SLOT_QUOTAS, "phone": 1}, guard_required=True)
    ready(real)
    regmod.reset_registry_for_tests(real)
    svc2 = hs.HostStreams(real, clock=clock)
    svc2.guard_apply(svc2._now_ms(), set(), set())
    wiring._streams = svc2  # (the fixture closes the process's registry and the service it finds here)
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153h", svc=svc2)
        assert (await _offer(c, sid, phone_id)).status_code == 200
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 429 and r.json()["error"]["code"] == "pipe_slots_full" and r.headers["retry-after"] == "5"
        assert real.open_pipes == 1 and await _rows() == 1  # the second offer made neither a pipe nor a row


async def test_a_taker_that_holds_the_computers_row_for_update_is_waited_for_at_the_insert(_the_line):
    """the x_id row's foreign key holds the computer's row FOR KEY SHARE: a taker that holds it FOR UPDATE holds the offer back until it lets go. A plain disconnect (NO KEY UPDATE) is not waited for — see `_gate`"""
    import asyncio

    import psycopg2

    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153k", svc=svc)
        conn = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
        try:
            conn.cursor().execute(f"SELECT 1 FROM desktop_setups WHERE id = '{sid}' FOR UPDATE")
            task = asyncio.get_running_loop().create_task(_offer(c, sid, phone_id))
            await asyncio.sleep(1.0)
            assert not task.done(), "the offer did not wait for the holder of the computer's row"
            conn.commit()
            r = await asyncio.wait_for(task, 10)
        finally:
            conn.close()
        assert r.status_code == 200


async def test_a_line_that_did_not_start_takes_no_offer(_the_line):
    wiring._streams = None
    async with _client() as c:
        sid, phone_id, _s = await _world(c, "d4424 mac 5153i", svc=None, listening=False)
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 503 and r.json()["error"]["code"] == "pipe_line_not_ready" and await _rows() == 0


async def test_no_secret_of_an_offer_reaches_a_log(_the_line, caplog):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153j", svc=svc)
        caplog.set_level(logging.DEBUG)
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 200
        pipe_id, cap_host, x_id = frame_of(svc, stream)
        text = caplog.text + " ".join(str(x) for x in caplog.records)
        for secret in (r.json()["ticket"], r.json()["cap_phone"], cap_host, x_id):
            assert secret not in text


def test_the_door_is_mounted_only_with_the_line_on_and_reads_no_command_row():
    src = open("app/main.py").read()
    blocks = re.findall(r"\n( *)if _wp_pipe_line_on\(\):[^\n]*\n((?:\1 {4}[^\n]*\n|\n)+)", src)
    assert any("wp_offer" in body and "include_router(_wp_offer.router)" in body for _ind, body in blocks)
    assert len(re.findall(r"include_router\(_wp_offer\.router\)", src)) == 1  # nowhere outside that block
    code = open("app/routers/wp_offer.py").read()
    # no command row, no relay queue: the door imports the person helpers and the org role from the commands module and nothing that reads or writes the command tables
    assert not re.search(r"DesktopCommand|relay_command|desktop_relay_command|command_queue|enqueue|\bcmd\b", code)


async def test_a_commit_that_reaches_the_database_and_then_fails_ends_the_pipe_and_releases_nothing(_the_line, monkeypatch):
    """the ambiguous case: the row IS committed, the caller is told it failed — the pipe is cancelled, the box and the answer hold nothing, and the row is only a hash that expires"""
    reg, svc, _ = _the_line
    from sqlalchemy.ext.asyncio import AsyncSession

    real_commit = AsyncSession.commit

    async def commit(self, *a, **kw):
        out = await real_commit(self, *a, **kw)
        if _flag["armed"]:
            raise RuntimeError("the connection broke after the commit")
        return out

    _flag = {"armed": False}
    real_record = pdb.record_exchange_id

    async def record(db, **kw):
        out = await real_record(db, **kw)
        _flag["armed"] = True
        return out

    monkeypatch.setattr(door, "record_exchange_id", record)
    monkeypatch.setattr(AsyncSession, "commit", commit)
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153l", svc=svc)
        r = await _offer(c, sid, phone_id)
        _flag["armed"] = False
        assert r.status_code == 500 and "ticket" not in r.text and "cap_phone" not in r.text
        assert reg.open_pipes == 0 and svc.drain(stream) == [] and svc.box_size(str(sid)) == 0
        assert await _rows() == 1  # the row is there (a hash, 20 s) — and no pipe answers to it


async def test_an_answer_that_cannot_be_delivered_ends_the_pipe_and_takes_the_computers_frame_back(_the_line):
    """the phone left (or the request was cancelled) after the box was filled: nothing waits for a phone that never got its half"""
    import asyncio

    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153m", svc=svc)
        pid = reg.offer(org_id="o", member_id="m", principals={"a": ("phone", "p"), "h": ("computer", str(sid))}, cap_hashes={"a": b"a" * 32, "h": b"h" * 32},
                        ticket_hash=b"t" * 32, identity=pdb.PairIdentity("o", "m", "p", "s", "x", 1, 1))
        svc.put(str(sid), pid, b"H" * 32, b"X" * 32)
        assert svc.box_size(str(sid)) == 1 and reg.open_pipes == 1

        for failure in (OSError("the phone left"), asyncio.CancelledError()):
            resp = door._Delivered({"x": 1}, lambda pid=pid: door._undo(reg, svc, str(sid), pid), status_code=200)
            calls = []

            async def send(msg, failure=failure):
                calls.append(msg["type"])
                raise failure

            with pytest.raises(type(failure)):
                await resp({"type": "http"}, None, send)
            assert calls == ["http.response.start"]
            assert reg.open_pipes == 0 and str(sid) not in svc._box  # the plaintext frame is gone at once, not merely ignored until a purge
            assert svc.box_size(str(sid)) == 0 and svc.drain(stream) == []
            pid = reg.offer(org_id="o", member_id="m", principals={"a": ("phone", "p"), "h": ("computer", str(sid))}, cap_hashes={"a": b"a" * 32, "h": b"h" * 32},
                            ticket_hash=b"t" * 32, identity=pdb.PairIdentity("o", "m", "p", "s", "x", 1, 1))
            svc.put(str(sid), pid, b"H" * 32, b"X" * 32)
        # and a delivered answer is not undone
        ok = door._Delivered({"x": 1}, lambda: pytest.fail("undone"), status_code=200)

        async def fine(msg):
            return None

        await ok({"type": "http"}, None, fine)
        assert reg.open_pipes == 1


async def test_a_body_that_is_not_exactly_the_one_field_is_refused_without_echoing_a_word_of_it(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153n", svc=svc)
        secret = "sdt_story5153_a_credential_the_client_sent"
        for body in ({"phone_key_id": phone_id, "token": secret}, {"phone_key_id": secret}, {"other": secret}, [secret], secret, {"phone_key_id": [secret]}):
            r = await c.post(url(sid), json=body, headers=_person(OWNER))
            assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_request" and r.headers["cache-control"] == "no-store", (body, r.text)
            assert secret not in r.text and secret not in str(r.headers)
        r = await c.post(url(sid), content=b"{" + b"x" * 1000, headers={**_person(OWNER), "content-type": "application/json"})
        assert r.status_code == 422 and "xxxx" not in r.text
        good = json.dumps({"phone_key_id": phone_id}).encode()
        padded = await c.post(url(sid), content=good + b" " * 1000, headers={**_person(OWNER), "content-type": "application/json"})  # a valid body with a long tail: the read stops at the limit
        assert padded.status_code == 422 and padded.json()["error"]["code"] == "invalid_request"
        assert reg.open_pipes == 0 and await _rows() == 0


async def test_an_offer_and_an_account_cut_off_do_not_wait_for_each_other(_the_line):
    """the lock order: the phone's rows first, the computer's row after (the cut-off in `auth.py` revokes the phone keys, then locks the computers). The cut-off holds the phone's row and then reaches for the
    computer's row — an offer holding the computer's row while it waited for the phone's would deadlock with it; this offer waits first and sees the revocation."""
    import asyncio
    import os

    import psycopg2

    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153o", svc=svc)
        conn = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
        try:
            cur = conn.cursor()
            cur.execute(f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{phone_id}'")  # (1) the cut-off revokes the phone's key…
            task = asyncio.get_running_loop().create_task(_offer(c, sid, phone_id))
            await asyncio.sleep(0.8)
            assert not task.done()  # the offer is waiting for the phone's row — holding nothing of the computer's
            await asyncio.get_running_loop().run_in_executor(None, lambda: cur.execute(f"UPDATE desktop_setups SET revoked_reason = 'cut' WHERE id = '{sid}'"))  # (2) …and then reaches for the computer's row: no deadlock
            conn.commit()
            r = await asyncio.wait_for(task, 15)
        finally:
            conn.close()
        assert r.status_code == 409 and r.json()["error"]["code"] == "phone_not_paired"
        assert reg.open_pipes == 0 and await _rows() == 0


async def test_an_offer_nobody_takes_ends_by_its_own_clock_and_leaves_nothing_in_the_box(_the_line):
    """the app's middleware (BaseHTTPMiddleware) buffers the answer, so the door cannot SEE a phone that left: the guarantee is the registry's window — an offer whose phone never connects ends by the clock and the computer's frame goes with it"""
    reg, svc, clock = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153p", svc=svc)
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 200 and reg.open_pipes == 1 and str(sid) in svc._box
        clock.advance(120_000)
        reg._sweep_once()
        svc.sweep()
        assert reg.open_pipes == 0 and str(sid) not in svc._box and svc.drain(stream) == []


async def test_an_offer_and_the_pairing_replacement_take_the_computers_row_first_and_do_not_wait_in_a_ring(_the_line):
    """`replace_pairings` takes the computer's row (NO KEY UPDATE), then the key rows (share), then the pairing rows FOR UPDATE: an offer that holds the pairing rows share must not be waiting on the computer's row"""
    import asyncio

    import psycopg2

    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153r", svc=svc)
        conn = psycopg2.connect(os.environ["ALEMBIC_DATABASE_URL"].replace("postgresql+psycopg2", "postgresql"))
        try:
            cur = conn.cursor()
            cur.execute(f"UPDATE desktop_setups SET seal_to_v1_at = now() WHERE id = '{sid}'")  # (1) the replacement holds the computer's row…
            task = asyncio.get_running_loop().create_task(_offer(c, sid, phone_id))
            await asyncio.sleep(0.8)
            cur.execute(f"SELECT 1 FROM remote_device_pairings WHERE setup_id = '{sid}' FOR UPDATE")  # (2) …and then reaches for the pairing rows
            conn.commit()
            r = await asyncio.wait_for(task, 15)
        finally:
            conn.close()
        assert r.status_code == 200 and reg.open_pipes == 1  # no ring: both finished


async def test_a_body_that_stalls_is_refused_after_its_wait_and_the_wait_is_before_any_database_row_is_touched(_the_line, monkeypatch):
    import asyncio
    import time

    reg, svc, _ = _the_line
    monkeypatch.setattr(door, "BODY_WAIT_S", 0.5)
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153s", svc=svc)

        async def slow():
            yield b'{"phone_key_id": '
            await asyncio.sleep(5)
            yield b'"x"}'

        t0 = time.monotonic()
        r = await c.post(url(sid), content=slow(), headers={**_person(OWNER), "content-type": "application/json", "content-length": "60"})
        assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_request" and time.monotonic() - t0 < 3
        assert reg.open_pipes == 0 and await _rows() == 0


async def test_the_rows_of_offers_nobody_took_are_swept_by_a_later_offer(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153t", svc=svc)
        r = await _offer(c, sid, phone_id)
        await _settle_sweep()  # the first offer's own sweep has ended before the row is aged and the clock reset
        assert r.status_code == 200 and await _rows() == 1
        await _sql("UPDATE wp_exchange_ids SET created_at = now() - interval '3 hours', expires_at = now() - interval '3 hours' + interval '10 seconds'")
        door._last_purge[0] = float("-inf")
        r2 = await _offer(c, sid, phone_id)
        assert r2.status_code == 200
        await _settle_sweep()
        assert await _rows() == 1  # the old one is gone, the new one is there


async def test_a_body_without_a_length_is_not_taken_even_when_it_is_small_and_valid(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153u", svc=svc)
        good = json.dumps({"phone_key_id": phone_id}).encode()

        async def one():
            yield good

        r = await c.post(url(sid), content=one(), headers={**_person(OWNER), "content-type": "application/json"})
        assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_request"
        assert reg.open_pipes == 0 and await _rows() == 0


async def test_a_body_longer_than_its_own_length_header_says_is_cut_at_the_limit(_the_line):
    """a header that lies small (a proxy bug, a hand-made client): the read itself counts and stops before it joins the chunk that crosses the limit"""
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153v", svc=svc)
        good = json.dumps({"phone_key_id": phone_id}).encode()

        async def long():
            yield good + b" " * 400

        r = await c.post(url(sid), content=long(), headers={**_person(OWNER), "content-type": "application/json", "content-length": str(len(good))})
        assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_request"
        assert reg.open_pipes == 0 and await _rows() == 0


async def test_a_failure_while_the_body_of_the_answer_is_sent_also_ends_the_pipe(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153w", svc=svc)
        pid = reg.offer(org_id="o", member_id="m", principals={"a": ("phone", "p"), "h": ("computer", str(sid))}, cap_hashes={"a": b"a" * 32, "h": b"h" * 32},
                        ticket_hash=b"t" * 32, identity=pdb.PairIdentity("o", "m", "p", "s", "x", 1, 1))
        svc.put(str(sid), pid, b"H" * 32, b"X" * 32)
        resp = door._Delivered({"x": 1}, lambda: door._undo(reg, svc, str(sid), pid), status_code=200)
        seen = []

        async def send(msg):
            seen.append(msg["type"])
            if msg["type"] == "http.response.body":
                raise OSError("the connection broke while the body was sent")

        with pytest.raises(OSError):
            await resp({"type": "http"}, None, send)
        assert seen == ["http.response.start", "http.response.body"]
        assert reg.open_pipes == 0 and str(sid) not in svc._box


async def test_a_sweep_that_fails_is_tried_again_by_the_next_offer_and_never_touches_the_offers_session(_the_line, monkeypatch):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153x", svc=svc)
        calls = []

        async def flaky(db, **kw):
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError("the sweep failed")
            return 0

        monkeypatch.setattr(door, "purge_exchange_ids", flaky)
        door._last_purge[0] = float("-inf")
        r = await _offer(c, sid, phone_id)
        await _settle_sweep()
        assert r.status_code == 200 and calls == [1]  # the offer is not refused by a failed sweep
        assert door._last_purge[0] == float("-inf") and door._sweeping[0] is False  # nothing moved
        r2 = await _offer(c, sid, phone_id)
        await _settle_sweep()
        assert r2.status_code == 200 and calls == [1, 1]  # the next offer tried again…
        assert door._last_purge[0] > float("-inf")  # …and a sweep that succeeded moves the time
        r3 = await _offer(c, sid, phone_id)
        await _settle_sweep()
        assert calls == [1, 1]  # and then it is left alone for the period


async def test_a_slow_sweep_does_not_delay_the_offer_and_a_cancelled_or_timed_out_one_leaves_no_trace(_the_line, monkeypatch):
    import asyncio
    import time

    reg, svc, _ = _the_line
    started = []

    async def slow(db, **kw):
        started.append(1)
        await asyncio.sleep(30)

    monkeypatch.setattr(door, "purge_exchange_ids", slow)
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d4424 mac 5153y", svc=svc)
        door._last_purge[0] = float("-inf")
        t0 = time.monotonic()
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 200 and time.monotonic() - t0 < 1.5  # the offer did not wait for the sweep
        await asyncio.sleep(0.3)
        assert door._sweeping[0] is True and started == [1]
        r2 = await _offer(c, sid, phone_id)  # a second offer while the first sweep runs: no second sweep
        assert r2.status_code == 200 and started == [1]
        task = door._sweep_task[0]
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert door._sweeping[0] is False and door._last_purge[0] == float("-inf")  # cancelled: not marked as done, not stuck as running
        monkeypatch.setattr(door, "SWEEP_WAIT_S", 0.3)
        t1 = time.monotonic()
        door._maybe_purge()
        await door._sweep_task[0]  # a sweep that takes too long is given up on, at its limit
        assert 0.25 < time.monotonic() - t1 < 2.0
        assert started == [1, 1] and door._sweeping[0] is False and door._last_purge[0] == float("-inf")
        assert reg.open_pipes == 2  # both offers were served


async def test_a_sweep_cancelled_before_its_first_step_does_not_leave_the_running_mark(_the_line):
    import asyncio

    door._last_purge[0] = float("-inf")
    door._maybe_purge()
    assert door._sweeping[0] is True
    task = door._sweep_task[0]
    task.cancel()  # before the task ever ran: the `finally` inside `_sweep` is never reached
    with pytest.raises(asyncio.CancelledError):
        await task
    await asyncio.sleep(0)
    assert door._sweeping[0] is False and door._last_purge[0] == float("-inf")
    door._maybe_purge()  # and a later sweep is allowed again
    assert door._sweeping[0] is True
    await door._sweep_task[0]
    assert door._last_purge[0] > float("-inf")


async def test_a_computer_that_has_registered_no_signing_key_is_offered_no_pipe_and_nothing_is_made(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        sid, phone_id, stream = await _world(c, "d5153 mac nokey", svc=svc, hostkey=False)
        before = await _rows()
        r = await _offer(c, sid, phone_id)
        assert r.status_code == 409 and r.json()["error"]["code"] == "computer_not_ready", r.text
        assert await _rows() == before and not [f for f in svc.drain(stream) if b"wp_offer" in f]
        assert reg.open_pipes == 0
