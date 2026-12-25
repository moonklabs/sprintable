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
import inspect
import os

import pytest

from tests import conftest as c

_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = pytest.mark.skipif(not _URL, reason="real Postgres needed")


def _idle_rows():
    return c._idle_tx_rows(c._idle_tx_probe_engine(_URL))


def _mark_what_is_already_open_as_named():
    """what an earlier test of the run left (named or not) is not what these tests make"""
    c._IDLE_TX_NAMED.update((r[0], r[3]) for r in _idle_rows())


@pytest.fixture(autouse=True)
def _fresh_record():
    seen, named = list(c._IDLE_TX_SEEN), set(c._IDLE_TX_NAMED)
    c._IDLE_TX_SEEN.clear()
    _mark_what_is_already_open_as_named()
    yield
    c._IDLE_TX_SEEN[:] = seen
    c._IDLE_TX_NAMED.clear()
    c._IDLE_TX_NAMED.update(named)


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


async def test_the_real_push_of_an_org_event_is_finished_at_the_end_of_the_test():
    """the statement of the failing run: `push_to_org_members` without member ids reads the members of the org on a session of its own"""
    import uuid

    from app.routers.events import push_to_org_members
    from app.services.pg_pubsub import fire_and_forget

    task = fire_and_forget(push_to_org_members(str(uuid.uuid4()), "presence.changed", {"n": 1}))
    await c._dispose_global_engine()
    assert task.done() and task.exception() is None
    assert not [r for r in await _in_executor(_idle_rows) if "FROM members" in r[5]]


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
        assert "tests/test_x.py::test_leaves_one" in text and "story5246_left_open" in text, text
        import psycopg2  # the server side is what matters: the session was ended

        with pytest.raises(psycopg2.Error):
            conn.cursor().execute("SELECT 1")
    finally:
        conn.close()


def test_the_autouse_guard_fails_instead_of_only_naming():
    source = inspect.getsource(c)
    assert "fail_on_idle_in_transaction(url, request.node.nodeid, line)" in source


def test_a_test_that_holds_a_transaction_on_purpose_is_still_left_out_by_name():
    conn = _hold_a_session("SELECT 'story5246_on_purpose'")
    try:
        for holder in c._IDLE_TX_NAMED_HOLDERS:
            assert c.note_idle_in_transaction_after_test(_URL, f"{holder}::test_waits", second_look_s=0.05) is None
    finally:
        conn.close()
