"""story 5246 — develop went red twice (12-21 PR 6391, 12-25 run 51769204327) on test_5139's «≤ 12 buffers»: a session that ANOTHER test of the shard had left «idle in transaction»
(`SELECT id FROM members …` = `push_to_org_members` of events.py, application name `local:dev` = the app's global engine) held the vacuum horizon, so the VACUUM of test_5139 could
not clear its dead rows. The holder was named in the failure text (story 5153) but the test that left it passed.

Why it was left: a non-destructive async test ended with `engine.dispose()` only. dispose closes the pool's IDLE connections; the one a `fire_and_forget` task of the test had checked out
stayed open, and the task was dropped when the test's loop closed (the destructive tests were given the drain in story 4395 for the same reason). The production path is not at fault:
`push_to_org_members` closes its session with `async with`, and a server has one loop that lives on (shutdown drains `fire_and_forget` work: pg_pubsub.drain_background_tasks).

Real Postgres (PARITY_TEST_DATABASE_URL / ALEMBIC_DATABASE_URL). Reverting the conftest (dispose only · naming only) turns the tests below red.
"""
from __future__ import annotations

import asyncio
import os
import types

import pytest

from tests import conftest as c

_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = pytest.mark.skipif(not _URL, reason="real Postgres needed")


def _idle_rows():
    return c._idle_tx_rows(c._idle_tx_probe_engine(_URL))


def _mark_what_is_already_open_as_named():
    """what an earlier test of the run left (named or not) is not what these tests make"""
    c._IDLE_TX_NAMED.update((r[0], r[3]) for r in _idle_rows())


def _the_session_fixture():
    fixture = c._idle_in_transaction_sessions_already_open_at_the_start_are_not_this_runs
    return fixture._get_wrapped_function() if hasattr(fixture, "_get_wrapped_function") else fixture.__wrapped__


@pytest.fixture(autouse=True)
def _fresh_record():
    seen, named, baseline = list(c._IDLE_TX_SEEN), set(c._IDLE_TX_NAMED), dict(c._IDLE_TX_BASELINE)
    c._IDLE_TX_SEEN.clear()
    _mark_what_is_already_open_as_named()
    yield
    c._IDLE_TX_SEEN[:] = seen
    c._IDLE_TX_NAMED.clear()
    c._IDLE_TX_NAMED.update(named)
    c._IDLE_TX_BASELINE.clear()
    c._IDLE_TX_BASELINE.update(baseline)


async def _in_executor(fn, *args):
    return await asyncio.get_running_loop().run_in_executor(None, fn, *args)


async def _task_that_holds_a_transaction(seconds: float, *, opened: asyncio.Event):
    from app.core.database import async_session_factory
    from sqlalchemy import text

    async with async_session_factory() as db:
        await db.execute(text("SELECT 'story5246_task_statement'"))
        opened.set()
        await asyncio.sleep(seconds)


async def test_the_end_of_a_test_waits_for_its_background_work_so_nothing_is_left_open():
    """the work of a test is still running at the end of the test (a connection checked out, a transaction open): the end waits for it and the pool is disposed AFTER it"""
    from app.services.pg_pubsub import fire_and_forget

    opened = asyncio.Event()
    task = fire_and_forget(_task_that_holds_a_transaction(0.4, opened=opened))
    await asyncio.wait_for(opened.wait(), 5)
    assert any("story5246_task_statement" in r[5] for r in await _in_executor(_idle_rows)), "the probe must see the open transaction before the end of the test"

    await c._dispose_global_engine()  # what the end of a non-destructive async test runs

    assert task.done() and not task.cancelled(), "the work of the test was finished, not dropped"
    assert not [r for r in await _in_executor(_idle_rows) if "story5246_task_statement" in r[5]], "nothing is left idle in a transaction"


async def test_work_that_does_not_end_inside_the_bound_is_cancelled_and_its_connection_goes_with_it(monkeypatch):
    from app.services.pg_pubsub import fire_and_forget

    monkeypatch.setattr(c, "NON_DESTRUCTIVE_DRAIN_TIMEOUT_S", 0.5)
    opened = asyncio.Event()
    task = fire_and_forget(_task_that_holds_a_transaction(60, opened=opened))
    await asyncio.wait_for(opened.wait(), 5)

    await c._dispose_global_engine()  # does not fail the test (it never did) — and does not leave the session behind

    assert task.cancelled()
    assert not [r for r in await _in_executor(_idle_rows) if "story5246_task_statement" in r[5]]


async def test_the_real_push_of_an_org_event_is_finished_at_the_end_of_the_test(monkeypatch):
    """the statement of the failing run: `push_to_org_members` without member ids reads the members of the org on a session of its own — made slow AFTER the read (the transaction is open and
    the task is in the middle of its work when the test ends), as it was on the CI machine"""
    import uuid

    from app.routers.events import push_to_org_members
    from app.services.pg_pubsub import fire_and_forget
    from sqlalchemy.ext.asyncio import AsyncSession

    original = AsyncSession.execute
    read = asyncio.Event()

    async def slow_after_the_members_read(self, statement, *a, **k):
        result = await original(self, statement, *a, **k)
        if "FROM members" in str(statement):
            read.set()
            await asyncio.sleep(0.5)
        return result

    monkeypatch.setattr(AsyncSession, "execute", slow_after_the_members_read)
    task = fire_and_forget(push_to_org_members(str(uuid.uuid4()), "presence.changed", {"n": 1}))
    await asyncio.wait_for(read.wait(), 5)
    assert [r for r in await _in_executor(_idle_rows) if "FROM members" in r[5]], "the members read must be an open transaction at the end of the test (the CI picture)"

    await c._dispose_global_engine()

    assert task.done() and task.exception() is None
    assert not [r for r in await _in_executor(_idle_rows) if "FROM members" in r[5]]


async def test_the_settle_step_has_one_bound_for_all_rounds_and_does_not_wait_for_a_task_that_ignores_its_cancellation(monkeypatch):
    from app.services.pg_pubsub import fire_and_forget

    monkeypatch.setattr(c, "NON_DESTRUCTIVE_DRAIN_TIMEOUT_S", 0.3)
    monkeypatch.setattr(c, "_SETTLE_CANCEL_GRACE_S", 0.3)
    stop = asyncio.Event()

    async def stubborn():
        while not stop.is_set():
            try:
                await asyncio.sleep(0.05)
            except asyncio.CancelledError:
                pass  # swallows the cancellation

    async def chain(n: int):  # every round starts the next one: the old per-round bound would add up to rounds x timeout
        await asyncio.sleep(0.2)
        if n:
            fire_and_forget(chain(n - 1))

    fire_and_forget(stubborn())
    fire_and_forget(chain(5))
    loop = asyncio.get_running_loop()
    started = loop.time()
    try:
        await c._dispose_global_engine()
        assert loop.time() - started < 1.5, "one bound (0.3 s) + one cancel grace (0.3 s), not rounds x bound"
    finally:
        stop.set()
        await asyncio.sleep(0.1)


async def test_the_end_of_an_anyio_test_runs_the_settle_step_in_its_own_loop():
    """the wrapper the conftest puts on anyio tests (`_in_test_loop` + `_dispose_global_engine`) — the work the test leaves is finished when the wrapped test returns"""
    from app.services.pg_pubsub import fire_and_forget

    opened = asyncio.Event()
    started = []

    async def a_test_that_leaves_work_behind():
        started.append(fire_and_forget(_task_that_holds_a_transaction(0.4, opened=opened)))
        await asyncio.wait_for(opened.wait(), 5)

    wrapped = c._in_test_loop(a_test_that_leaves_work_behind, c._dispose_global_engine, c.TEST_LOOP_DISPOSE_MARK)
    await wrapped()
    assert started[0].done() and not started[0].cancelled()
    assert not [r for r in await _in_executor(_idle_rows) if "story5246_task_statement" in r[5]]


def _hold_a_session(statement: str):
    import psycopg2

    conn = psycopg2.connect(c._sync_url(_URL).replace("postgresql+psycopg2://", "postgresql://"))
    conn.cursor().execute(statement)  # begins a transaction and leaves it open
    return conn


def test_a_session_a_test_left_open_fails_that_test_by_its_name_and_is_ended():
    conn = _hold_a_session("SELECT 'story5246_left_open'")
    try:
        line = c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_leaves_one", second_look_s=0.05)
        assert line is not None
        with pytest.raises(pytest.fail.Exception) as raised:
            c.fail_on_idle_in_transaction(_URL, "tests/test_x.py::test_leaves_one", line)
        text = str(raised.value)
        assert "tests/test_x.py::test_leaves_one" in text and "story5246_left_open" in text and "ended: [" in text, text
        import psycopg2  # the server side is what matters: the session was ended

        with pytest.raises(psycopg2.Error):
            conn.cursor().execute("SELECT 1")
    finally:
        conn.close()


def _run_the_autouse_guard(nodeid: str):
    """drive the real autouse fixture the way pytest does: set up, (the test), tear down"""
    fixture = c._name_an_idle_in_transaction_session_left_by_a_non_destructive_test
    body = fixture._get_wrapped_function() if hasattr(fixture, "_get_wrapped_function") else fixture.__wrapped__
    request = types.SimpleNamespace(node=types.SimpleNamespace(nodeid=nodeid, get_closest_marker=lambda _name: None))
    gen = body(request)
    next(gen)
    return gen


def test_the_real_autouse_guard_fails_the_test_that_left_a_session_open_and_not_a_clean_one():
    clean = _run_the_autouse_guard("tests/test_clean.py::test_clean")
    with pytest.raises(StopIteration):
        next(clean)  # nothing open: no failure

    conn = _hold_a_session("SELECT 'story5246_guard_leak'")
    try:
        gen = _run_the_autouse_guard("tests/test_leaver.py::test_leaves_a_session_open")
        with pytest.raises(pytest.fail.Exception) as raised:
            next(gen)
        assert "tests/test_leaver.py::test_leaves_a_session_open" in str(raised.value) and "story5246_guard_leak" in str(raised.value)
    finally:
        conn.close()


def test_a_session_that_was_open_before_the_run_began_is_not_blamed_on_a_test_nor_ended_even_in_a_new_transaction():
    """the REAL session-start fixture runs with an old session in the database: that session is neither blamed nor ended — also when it starts a NEW transaction later (a transaction start is not its identity)"""
    old = _hold_a_session("SELECT 'story5246_older_than_the_run'")
    try:
        c._IDLE_TX_NAMED.clear()  # nothing is «named» by hand: the identity record of the session fixture alone must protect it
        starter = _the_session_fixture()()
        next(starter)
        assert c._IDLE_TX_BASELINE["ok"] and c._IDLE_TX_BASELINE["sessions"]
        old.rollback()
        old.cursor().execute("SELECT 'story5246_older_new_transaction'")  # same connection, a new transaction: a different (pid, xact_start)
        gen = _run_the_autouse_guard("tests/test_innocent.py::test_innocent")
        with pytest.raises(StopIteration):
            next(gen)
        old.cursor().execute("SELECT 1")  # still alive: not ended
    finally:
        old.close()


def test_without_the_run_start_look_the_guard_only_names_and_fails_nothing():
    conn = _hold_a_session("SELECT 'story5246_no_baseline'")
    try:
        c._IDLE_TX_BASELINE["ok"] = False
        gen = _run_the_autouse_guard("tests/test_unsure.py::test_unsure")
        with pytest.raises(StopIteration):
            next(gen)
        assert any("tests/test_unsure.py::test_unsure" in line for line in c._IDLE_TX_SEEN)
        conn.cursor().execute("SELECT 1")  # not ended
    finally:
        conn.close()


def test_a_test_that_holds_a_transaction_on_purpose_is_still_left_out_by_name():
    conn = _hold_a_session("SELECT 'story5246_on_purpose'")
    try:
        for holder in c._IDLE_TX_NAMED_HOLDERS:
            gen = _run_the_autouse_guard(f"{holder}::test_waits")
            with pytest.raises(StopIteration):
                next(gen)
    finally:
        conn.close()


def test_when_the_identity_of_a_holder_cannot_be_looked_up_the_guard_says_nothing_and_ends_nothing(monkeypatch):
    conn = _hold_a_session("SELECT 'story5246_unsure_whose'")
    try:
        def broken(*_a, **_k):
            raise RuntimeError("pg_stat_activity could not be read")

        monkeypatch.setattr(c, "_session_identities", broken)
        gen = _run_the_autouse_guard("tests/test_unsure_whose.py::test_unsure_whose")
        with pytest.raises(StopIteration):
            next(gen)
        assert c._IDLE_TX_SEEN == []
        conn.cursor().execute("SELECT 1")  # not ended
    finally:
        conn.close()
