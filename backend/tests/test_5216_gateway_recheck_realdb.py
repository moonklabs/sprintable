"""story 5216 (S5) — a gateway session's line is asked AGAIN while it runs (real PG).

  WRITES (PO 12-18 decision 2): a write is committed only while the line it began with is still there — the same current-row reads as at its start, once more, just before the commit:
    01 the control: nothing changes between start and commit → 201 and the message is stored
    02 the binding ends between start and commit → 401 `gateway_session_ended`, nothing stored
    03 the person loses the project between start and commit → 403 `scope_forbidden`, nothing stored
    04 the organization role is lowered (admin → member) between start and commit → 403 `scope_forbidden`, nothing stored («the generation only» would let it through)
    05 the read mark: the same — a ended binding between start and commit leaves `last_read_at` as it was
    06 the binding's row is locked `FOR SHARE` by the commit check, so a revoke that comes at the same moment waits and happens AFTER the commit (never in between)
  STREAM (design §4.4④ · AC5): the open stream of a gateway session asks its line before every send and every ≤5 s while quiet, and ends `access_revoked`:
    07 recheck matrix (the function both use): same line ok · revoked / seat gone → ended · project access gone → scope · a LOWER role is fine for a stream and not for a commit
    08 a real socket stream: the bound project's event is carried, another project's and an event no row vouches for are not; a revoke ends the QUIET stream within the timer; an event pushed after
       the revoke is not delivered; the person's own stream is unchanged by all this (test_4774).
  (… 09 · 10 · 15: see their own lines below · 16 (story 5153 ① B4): the stream is the person's OWN seat's: another member's seat is 403, no seat is 400 — a binding of a project and a binding of the whole organization alike)"""
from __future__ import annotations

import asyncio
import uuid

import httpx
import pytest

from tests.test_4774_open_connections_recheck_realdb import _Server
from tests.test_5216_gateway_conversation_lines_realdb import _call, _line, _room, _seat
from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)

pytestmark = pytestmark


async def _scene(*, role="member"):
    """Me (an organization `role`, a grant of `role` on P · a binding of max_role `role` on P), a mate, the room R1 of P that both are in."""
    engine, w = await _world()
    owner, owner_email, org_id = await w.person(org=True)
    me = await w.add_member(org_id, role=role, name="Me")
    mate = await w.add_member(org_id, role="member", name="Mate")
    p = await _project(w, org_id, member_user=me, role=role)
    my_seat, mate_seat = await _seat(w, org_id, me), await _seat(w, org_id, mate)
    r1 = await _room(w, org_id, p, [my_seat, mate_seat], title="R1")
    b = await _binding(w, org_id=org_id, user_id=me, project_id=p, max_role=role, kind=("self" if role != "member" else "invited"))   # an invited binding is at most a member's
    return dict(engine=engine, w=w, org=org_id, me=me, p=p, my_seat=my_seat, mate_seat=mate_seat, r1=r1, b=b, tok=_token(me, b))


def _arm(monkeypatch):
    """`room_in_scope` is the first thing a write route asks after its authentication and before it writes anything: the seam where a change is let in «between the start and the commit»"""
    from app.services import gateway_scope

    slot = {"fn": None}
    original = gateway_scope.room_in_scope

    async def wrapped(*a, **k):
        r = await original(*a, **k)
        if slot["fn"] is not None:
            fn, slot["fn"] = slot["fn"], None
            await fn()
        return r

    monkeypatch.setattr(gateway_scope, "room_in_scope", wrapped)
    return slot


async def _revoke(s):
    from app.services.gateway_binding import revoke_binding

    async with s["w"].Session() as db:
        assert await revoke_binding(db, s["b"][0], "owner_phone")
        await db.commit()


async def _stored(s, text: str) -> int:
    return (await s["w"].sql("SELECT count(*) FROM conversation_messages WHERE conversation_id = :c AND content = :t", c=s["r1"], t=text)).scalar_one()


def _send(s, text, nonce):
    return _call(s["w"], s["tok"], "POST", f"/api/v2/conversations/{s['r1']}/messages", json={"content": text, "mentioned_ids": [], "client_nonce": nonce})


async def test_01_the_control_nothing_changes_between_start_and_commit_the_write_lands(monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        _arm(monkeypatch)
        r = await _send(s, "s5-control", "n-control")
        assert r.status_code == 201, r.text[:200]
        assert await _stored(s, "s5-control") == 1
    finally:
        await _close(s["engine"], w)


async def test_02_the_binding_ends_between_start_and_commit_nothing_is_stored(monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        slot = _arm(monkeypatch)
        slot["fn"] = lambda: _revoke(s)
        r = await _send(s, "s5-revoked", "n-revoked")
        assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), r.text[:200]
        assert await _stored(s, "s5-revoked") == 0
        again = await _send(s, "s5-revoked", "n-revoked")           # the next request does not even start
        assert (again.status_code, _word(again)) == (401, "gateway_session_ended")
    finally:
        await _close(s["engine"], w)


async def test_03_the_person_loses_the_project_between_start_and_commit_nothing_is_stored(monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        slot = _arm(monkeypatch)

        async def drop_access():
            await w.sql("DELETE FROM project_access WHERE project_id = :p AND org_member_id = :m", p=s["p"], m=s["my_seat"])

        slot["fn"] = drop_access
        r = await _send(s, "s5-lost-project", "n-lost")
        assert (r.status_code, _word(r)) == (403, "scope_forbidden"), r.text[:200]
        assert await _stored(s, "s5-lost-project") == 0
    finally:
        await _close(s["engine"], w)


async def test_04_a_lowered_organization_role_between_start_and_commit_is_not_committed_the_generation_alone_would_let_it_through(monkeypatch):
    s = await _scene(role="admin"); w = s["w"]
    try:
        gen_before = s["b"][4]
        slot = _arm(monkeypatch)

        async def demote():
            await w.sql("UPDATE org_members SET role = 'member' WHERE id = :m", m=s["my_seat"])

        slot["fn"] = demote
        r = await _send(s, "s5-demoted", "n-demoted")
        assert (r.status_code, _word(r)) == (403, "scope_forbidden"), r.text[:200]
        assert await _stored(s, "s5-demoted") == 0
        gen_after = (await w.sql("SELECT generation FROM gateway_bindings WHERE id = :i", i=s["b"][0])).scalar_one()
        assert gen_after == gen_before                                 # a demotion never raised the generation (S4): only the second read of the line sees it
    finally:
        await _close(s["engine"], w)


async def test_05_the_read_mark_is_checked_too(monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        await _line(w, s["r1"], s["mate_seat"], "something to read")
        before = (await w.sql("SELECT last_read_at FROM conversation_participants WHERE conversation_id = :c AND member_id = :m", c=s["r1"], m=s["my_seat"])).scalar_one()
        slot = _arm(monkeypatch)
        slot["fn"] = lambda: _revoke(s)
        r = await _call(w, s["tok"], "POST", f"/api/v2/conversations/{s['r1']}/read", json={})
        assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), r.text[:200]
        after = (await w.sql("SELECT last_read_at FROM conversation_participants WHERE conversation_id = :c AND member_id = :m", c=s["r1"], m=s["my_seat"])).scalar_one()
        assert after == before
    finally:
        await _close(s["engine"], w)


async def test_06_the_commit_check_locks_the_binding_row_so_a_revoke_comes_after_the_commit(monkeypatch):
    """the check is `FOR SHARE` on the binding's row: a revoke started while the check's transaction is open waits, and the write is committed under the line it was checked against"""
    s = await _scene(); w = s["w"]
    try:
        from app.services import gateway_session as gs
        from app.services.gateway_binding import revoke_binding

        auth_claims = _claims(s)
        async with w.Session() as checker:
            line = await gs.read_line(checker, auth_claims, lock_binding=True)      # the checker's transaction stays open: the row is share-locked
            assert line.binding_id == s["b"][0]
            revoker_done = asyncio.Event()

            async def revoker():
                async with w.Session() as db:
                    await revoke_binding(db, s["b"][0], "owner_phone")
                    await db.commit()
                revoker_done.set()

            task = asyncio.create_task(revoker())
            await asyncio.sleep(1.0)
            assert not revoker_done.is_set(), "the revoke must wait for the transaction that checked the line"
            await checker.commit()                                                  # the «commit»: the lock goes
            await asyncio.wait_for(task, 10)
        assert revoker_done.is_set()
        state = (await w.sql("SELECT state FROM gateway_bindings WHERE id = :i", i=s["b"][0])).scalar_one()
        assert state == "revoked"
    finally:
        await _close(s["engine"], w)


def _claims(s):
    b = s["b"]
    return {"sub": str(s["me"]), "gw": {"binding_id": str(b[0]), "generation": b[4], "host_id": b[1], "pin_id": b[2], "app_key_hash": b[3]}}


def _auth_of(s, line):
    from app.dependencies.auth import GatewayAuth

    b = s["b"]
    return GatewayAuth(
        user_id=str(s["me"]), email=None, claims={}, org_id=str(s["org"]), binding_id=line.binding_id, generation=line.generation, project_id=line.project_id, role=line.role,
        token_claims={"sub": str(s["me"]), "gw": {"binding_id": str(b[0]), "generation": b[4], "host_id": b[1], "pin_id": b[2], "app_key_hash": b[3]}},
    )


async def test_07_the_recheck_matrix_the_stream_and_the_commit_ask_the_same_function():
    from app.services import gateway_session as gs
    from app.services.stream_access import GatewayRecheck

    s = await _scene(role="admin"); w = s["w"]
    try:
        async with w.Session() as db:
            line = await gs.read_line(db, _claims(s))
        auth = _auth_of(s, line)
        stream = GatewayRecheck(auth)
        async with w.Session() as db:
            assert (await gs.recheck(db, auth)).role == "admin" and (await gs.recheck(db, auth, at_commit=True)).role == "admin"
        assert await stream.due(0) is None
        # a LOWER role: the stream lives on (what it reads is a member's at most), a commit is refused
        await w.sql("UPDATE org_members SET role = 'member' WHERE id = :m", m=s["my_seat"])
        assert await stream.due(0) is None
        async with w.Session() as db:
            await gs.recheck(db, auth)
        async with w.Session() as db:
            with pytest.raises(gs.GatewaySessionRefused) as e:
                await gs.recheck(db, auth, at_commit=True)
        assert (e.value.word, e.value.status_code) == (gs.SCOPE, 403)
        # the project access gone → scope (both)
        await w.sql("DELETE FROM project_access WHERE project_id = :p AND org_member_id = :m", p=s["p"], m=s["my_seat"])
        assert await stream.due(0) == gs.SCOPE
        # the seat gone → ended
        await w.sql("UPDATE org_members SET deleted_at = now() WHERE id = :m", m=s["my_seat"])
        assert await stream.due(0) == gs.ENDED
        # a line that is not the one the stream began with (another generation) → ended, even though the binding lives
        s2 = await _scene(); w2 = s2["w"]
        try:
            async with w2.Session() as db:
                line2 = await gs.read_line(db, _claims(s2))
            a2 = _auth_of(s2, line2)
            assert await GatewayRecheck(a2).due(0) is None
            a2.generation = a2.generation + 1
            assert await GatewayRecheck(a2).due(0) == gs.ENDED
        finally:
            await _close(s2["engine"], w2)
    finally:
        await _close(s["engine"], w)


async def _event_row(w, org_id, project_id, recipient_seat):
    from app.models.event import Event

    eid = uuid.uuid4()
    async with w.Session() as db:
        db.add(Event(id=eid, org_id=org_id, project_id=project_id, event_type="probe", recipient_id=recipient_seat, recipient_type="human", payload={}, status="pending"))
        await db.commit()
    return eid


async def test_08_a_real_gateway_stream_carries_its_project_only_and_ends_within_the_timer_after_a_revoke(monkeypatch):
    from app.routers import events as ev

    monkeypatch.setattr(ev, "_GATEWAY_RECHECK_SEC", 0.3)       # the contract is ≤ 5 s (unit test 04); the test runs the timer fast and bounds the end by a generous second figure
    s = await _scene(); w = s["w"]
    try:
        other_project = await _project(w, s["org"], member_user=s["me"])

        async def replay(member_id, since):                      # the reconnect gap's transient pushes (Redis in the product): one names the bound project, one another
            return [{"event_type": "probe", "project_id": str(s["p"]), "note": "T-MINE", "_sse_transient_id": str(uuid.uuid4())},
                    {"event_type": "probe", "project_id": str(other_project), "note": "T-THEIRS", "_sse_transient_id": str(uuid.uuid4())},
                    {"event_type": "probe", "note": "T-NOPROJECT", "_sse_transient_id": str(uuid.uuid4())}]

        from app.services import sse_transient_replay
        monkeypatch.setattr(sse_transient_replay, "replay", replay)
        seat = str(s["my_seat"])
        mine0 = await _event_row(w, s["org"], s["p"], s["my_seat"])          # BACKFILL: rows that exist when the stream opens
        theirs0 = await _event_row(w, s["org"], other_project, s["my_seat"])
        got: list[str] = []
        async with _Server(w.app) as srv:
            async def reader():
                async with httpx.AsyncClient(timeout=None) as c:
                    async with c.stream("GET", f"http://127.0.0.1:{srv.port}/api/v2/events/stream?member_id={seat}", headers={"Authorization": f"Bearer {s['tok']}", **GOOD}) as resp:
                        got.append(f"STATUS {resp.status_code}")
                        async for line in resp.aiter_lines():
                            if line:
                                got.append(line)

            task = asyncio.create_task(reader())
            await asyncio.sleep(2.0)
            assert got and got[0] == "STATUS 200", got[:3]
            text0 = "\n".join(got)
            assert str(mine0) in text0 and str(theirs0) not in text0, got        # the backfill carries the bound project's row only
            assert "T-MINE" in text0 and "T-THEIRS" not in text0 and "T-NOPROJECT" not in text0, got   # the transient replay: what NAMES the bound project, nothing else
            mine, theirs = await _event_row(w, s["org"], s["p"], s["my_seat"]), await _event_row(w, s["org"], other_project, s["my_seat"])   # LIVE: rows made after it opened
            ev._push_to_agent(seat, {"event_type": "probe", "event_id": str(mine), "note": "MINE"})
            ev._push_to_agent(seat, {"event_type": "probe", "event_id": str(theirs), "note": "THEIRS"})
            ev._push_to_agent(seat, {"event_type": "probe", "event_id": str(uuid.uuid4()), "note": "NOROW"})
            ev._push_to_agent(seat, {"event_type": "probe", "note": "TRANSIENT"})
            await asyncio.sleep(2.0)
            text = "\n".join(got)
            assert "MINE" in text, got
            assert "THEIRS" not in text and "NOROW" not in text and "TRANSIENT" not in text, got
            assert "access_revoked" not in text
            before = len(got)
            await _revoke(s)                                                      # nothing is pushed: a QUIET stream must notice by its timer
            await asyncio.wait_for(task, 12)
            tail = "\n".join(got[before:])
            assert "access_revoked" in tail and "gateway_session_ended" in tail, got[before:]
        # an event pushed AFTER the revoke finds no stream to carry it (and a new stream is refused)
        again = await w.client.get(f"/api/v2/events/stream?member_id={seat}", headers={"Authorization": f"Bearer {s['tok']}", **GOOD})
        assert (again.status_code, _word(again)) == (401, "gateway_session_ended")
    finally:
        await _close(s["engine"], w)


async def test_09_an_event_pushed_after_the_revoke_is_not_delivered_even_before_the_timer_ticks(monkeypatch):
    """the check BEFORE EVERY SEND: with the timer far away (the heartbeat's 30 s), the first event after the revoke is not carried and ends the stream"""
    from app.routers import events as ev

    s = await _scene(); w = s["w"]
    try:
        seat = str(s["my_seat"])
        got: list[str] = []
        async with _Server(w.app) as srv:
            async def reader():
                async with httpx.AsyncClient(timeout=None) as c:
                    async with c.stream("GET", f"http://127.0.0.1:{srv.port}/api/v2/events/stream?member_id={seat}", headers={"Authorization": f"Bearer {s['tok']}", **GOOD}) as resp:
                        async for line in resp.aiter_lines():
                            if line:
                                got.append(line)

            task = asyncio.create_task(reader())
            await asyncio.sleep(2.0)
            later = await _event_row(w, s["org"], s["p"], s["my_seat"])      # (made AFTER the stream opened: a row that existed then is a backfilled one, and a live push of it is a duplicate)
            await _revoke(s)
            ev._push_to_agent(seat, {"event_type": "probe", "event_id": str(later), "note": "AFTER-REVOKE"})
            await asyncio.wait_for(task, 8)
            text = "\n".join(got)
            assert "AFTER-REVOKE" not in text and "access_revoked" in text, got
    finally:
        await _close(s["engine"], w)


async def test_10_a_line_that_cannot_be_read_closes_the_stream_and_nothing_more_is_carried(monkeypatch):
    """the check fails (database error) while the stream is open: the stream ends — plainly, no access_revoked word — and an event pushed after is not delivered; the person's stream is
    not changed (test_4774)"""
    from sqlalchemy.exc import OperationalError

    from app.routers import events as ev
    from app.services import stream_access

    monkeypatch.setattr(ev, "_GATEWAY_RECHECK_SEC", 0.3)
    s = await _scene(); w = s["w"]
    try:
        seat = str(s["my_seat"])
        got: list[str] = []
        async with _Server(w.app) as srv:
            async def reader():
                async with httpx.AsyncClient(timeout=None) as c:
                    async with c.stream("GET", f"http://127.0.0.1:{srv.port}/api/v2/events/stream?member_id={seat}", headers={"Authorization": f"Bearer {s['tok']}", **GOOD}) as resp:
                        got.append(f"STATUS {resp.status_code}")
                        async for line in resp.aiter_lines():
                            if line:
                                got.append(line)

            task = asyncio.create_task(reader())
            await asyncio.sleep(2.0)
            assert got and got[0] == "STATUS 200", got[:3]

            async def broken(auth):
                raise OperationalError("select", {}, Exception("db down"))

            monkeypatch.setattr(stream_access, "gateway_line_ended_db", broken)
            before = len(got)
            await asyncio.wait_for(task, 12)                                  # a quiet stream: its timer asks, cannot read, closes
            assert "access_revoked" not in "\n".join(got[before:]), got[before:]
    finally:
        await _close(s["engine"], w)


async def _lock_race(s, change_sql: str, **binds):
    """the commit check's transaction stays open (as a write waiting for its commit); a person's change to a row the line is read from must WAIT for it, and lands after the commit"""
    from app.services import gateway_session as gs

    w = s["w"]
    async with w.Session() as db:
        line = await gs.read_line(db, _claims(s))
    auth = _auth_of(s, line)
    done = asyncio.Event()

    async def changer():
        async with w.Session() as other:
            await other.execute(__import__("sqlalchemy").text(change_sql), binds)
            await other.commit()
        done.set()

    async with w.Session() as checker:
        await gs.recheck(checker, auth, at_commit=True)          # passes, and holds its locks
        task = asyncio.create_task(changer())
        await asyncio.sleep(1.0)
        assert not done.is_set(), "the change must wait for the transaction that checked the line"
        await checker.commit()
    await asyncio.wait_for(task, 10)
    assert done.is_set()


async def test_11_a_persons_change_to_the_seat_a_grant_or_the_project_waits_for_the_commit_of_a_checked_write():
    s = await _scene(role="admin"); w = s["w"]
    try:
        await _lock_race(s, "UPDATE org_members SET role = 'member' WHERE id = :m", m=s["my_seat"])
        await w.sql("UPDATE org_members SET role = 'admin' WHERE id = :m", m=s["my_seat"])
        await _lock_race(s, "DELETE FROM project_access WHERE project_id = :p AND org_member_id = :m", p=s["p"], m=s["my_seat"])
    finally:
        await _close(s["engine"], w)


async def test_12_the_project_row_is_locked_too():
    s = await _scene(); w = s["w"]
    try:
        await _lock_race(s, "UPDATE projects SET deleted_at = now() WHERE id = :p", p=s["p"])
    finally:
        await _close(s["engine"], w)


async def test_13_the_accounts_active_flag_is_locked_too():
    """`read_line` also reads `users.is_active`: an account deactivated between the check and the commit must wait for the commit"""
    s = await _scene(); w = s["w"]
    try:
        await _lock_race(s, "UPDATE users SET is_active = false WHERE id = :u", u=s["me"])
    finally:
        await _close(s["engine"], w)


async def test_14_the_lock_order_is_the_writers_the_seat_first_then_the_binding_no_deadlock_with_a_member_removal():
    """a member removal locks the SEAT, then the binding rows (`revoke_bindings_of_member`). The commit check must not hold the binding row while it waits for the seat — that is a deadlock pair (one of the two
    is aborted: a 500). With the order «seat rows first, binding last» the check waits for the removal, the removal ends the binding, and the check then answers `gateway_session_ended`."""
    from sqlalchemy import text

    from app.services import gateway_session as gs
    from app.services.gateway_binding import revoke_bindings_of_member

    s = await _scene(); w = s["w"]
    try:
        async with w.Session() as db:
            line = await gs.read_line(db, _claims(s))
        auth = _auth_of(s, line)
        result: dict = {}

        async def checker():
            async with w.Session() as c:
                try:
                    await gs.recheck(c, auth, at_commit=True)
                    result["checker"] = "passed"
                except gs.GatewaySessionRefused as r:
                    result["checker"] = r.word
                except Exception as e:                              # a deadlock abort lands here
                    result["checker"] = f"error:{type(e).__name__}"

        async with w.Session() as remover:
            await remover.execute(text("SELECT id FROM org_members WHERE id = :m FOR UPDATE"), {"m": s["my_seat"]})     # the removal has the seat
            task = asyncio.create_task(checker())
            await asyncio.sleep(1.5)                                  # the check is waiting for the seat (it holds nothing the removal needs)
            assert "checker" not in result, result
            await revoke_bindings_of_member(remover, org_id=s["org"], user_id=s["me"])        # the removal reaches the binding row
            await remover.commit()
        await asyncio.wait_for(task, 10)
        assert result["checker"] == gs.ENDED, result
    finally:
        await _close(s["engine"], w)


async def test_15_the_transient_replay_is_one_bundle_asked_after_its_read_and_before_its_send(monkeypatch):
    """the replay read can be slow (Redis): a line that ended WHILE it ran must not receive what it returned"""
    from app.routers import events as ev
    from app.services import sse_transient_replay

    s = await _scene(); w = s["w"]
    try:
        seat = str(s["my_seat"])

        async def replay(member_id, since):
            await _revoke(s)                                          # the binding ends while the read runs
            return [{"event_type": "probe", "project_id": str(s["p"]), "note": "T-AFTER-REVOKE", "_sse_transient_id": str(uuid.uuid4())}]

        monkeypatch.setattr(sse_transient_replay, "replay", replay)
        got: list[str] = []
        async with _Server(w.app) as srv:
            async with httpx.AsyncClient(timeout=20) as c:
                async with c.stream("GET", f"http://127.0.0.1:{srv.port}/api/v2/events/stream?member_id={seat}", headers={"Authorization": f"Bearer {s['tok']}", **GOOD}) as resp:
                    got.append(f"STATUS {resp.status_code}")
                    async for line in resp.aiter_lines():
                        if line:
                            got.append(line)
        text_ = "\n".join(got)
        assert "T-AFTER-REVOKE" not in text_, got
        assert "access_revoked" in text_ and "gateway_session_ended" in text_, got
    finally:
        await _close(s["engine"], w)


async def test_16_a_gateway_stream_is_the_persons_own_seat_only_another_members_seat_is_refused_and_no_seat_is_a_bad_request():
    """story 5153 ① (B4): the second computer's event line is `GET /api/event-stream?member_id=<seat>`; the door cannot bind `member_id` (the binding holds the project and the organization), so THIS is where it is held:
    the seat named must be the binding person's own (`_resolve_stream_member`: the seat's user is the session's user). Another member's seat → 403 and no stream; no seat → 400. Tested for a binding of a project and for
    one of the whole organization. The control (the person's OWN seat opens a stream that carries events) is test_08."""
    s = await _scene(); w = s["w"]
    try:
        wide = _token(s["me"], await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None))
        for name, tok in (("project", s["tok"]), ("organization", wide)):
            other = await w.client.get(f"/api/v2/events/stream?member_id={s['mate_seat']}", headers={"Authorization": f"Bearer {tok}", **GOOD})
            assert other.status_code == 403 and "another member's stream" in other.text, (name, other.status_code, other.text[:200])
            assert "text/event-stream" not in other.headers.get("content-type", ""), name
            none_named = await w.client.get("/api/v2/events/stream", headers={"Authorization": f"Bearer {tok}", **GOOD})
            assert none_named.status_code == 400 and "member_id" in none_named.text, (name, none_named.status_code, none_named.text[:200])
    finally:
        await _close(s["engine"], w)

