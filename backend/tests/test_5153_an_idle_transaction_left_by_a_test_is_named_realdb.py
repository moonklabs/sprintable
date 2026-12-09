"""story 5153 — the naming step for «a test left a session idle in transaction» (conftest `note_idle_in_transaction_after_test`).

Real Postgres (PARITY_TEST_DATABASE_URL / ALEMBIC_DATABASE_URL). A session that sits in an open transaction is named with the test, its last statement and the
`fire_and_forget` tasks still alive; a test that holds one on purpose (named in the conftest) and a database with nothing open say nothing; it never fails a test.
"""
from __future__ import annotations

import asyncio
import os

import pytest

from tests import conftest as c

_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = pytest.mark.skipif(not _URL, reason="real Postgres needed")


def _open_transaction(statement: str):
    import psycopg2

    conn = psycopg2.connect(c._sync_url(_URL).replace("postgresql+psycopg2://", "postgresql://"))
    cur = conn.cursor()
    cur.execute(statement)  # psycopg2 begins a transaction and leaves it open
    return conn


def _count_what_is_already_open_as_named():
    """what already sits idle in a transaction on this database (a leak of an earlier test of the run, named or not) is not what these tests make: it counts as named for them"""
    c._IDLE_TX_NAMED.update((r[0], r[3]) for r in c._idle_tx_rows(c._idle_tx_probe_engine(_URL)))


@pytest.fixture(autouse=True)
def _fresh_seen():
    """the lists are the RUN's — what earlier files recorded must reach the terminal summary: work on empty copies and put the run's own back"""
    seen, named = list(c._IDLE_TX_SEEN), set(c._IDLE_TX_NAMED)
    c._IDLE_TX_SEEN.clear()
    _count_what_is_already_open_as_named()
    yield
    c._IDLE_TX_SEEN[:] = seen
    c._IDLE_TX_NAMED.clear()
    c._IDLE_TX_NAMED.update(named)  # the run's own record, exactly as it was


def test_a_session_left_in_a_transaction_is_named_with_the_test_and_its_statement():
    conn = _open_transaction("SELECT 'story5153_marker_statement' AS m")
    try:
        line = c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_leaves_one", second_look_s=0.05)
        assert line is not None and line.startswith("tests/test_x.py::test_leaves_one left 1 session(s) idle in transaction")
        assert "story5153_marker_statement" in line and "idle_for=" in line and "fire_and_forget tasks alive: none" in line
        assert c._IDLE_TX_SEEN == [line]
    finally:
        conn.close()


def test_nothing_open_says_nothing_and_a_closed_session_is_not_named():
    assert c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_clean", second_look_s=0.05) is None
    conn = _open_transaction("SELECT 1")
    conn.rollback()
    try:
        assert c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_rolled_back", second_look_s=0.05) is None
    finally:
        conn.close()
    assert c._IDLE_TX_SEEN == []


@pytest.mark.parametrize("holder", c._IDLE_TX_NAMED_HOLDERS)
def test_a_test_that_holds_a_transaction_on_purpose_is_left_out_by_name(holder):
    conn = _open_transaction("SELECT 'story5153_on_purpose'")
    try:
        assert c.note_idle_in_transaction_after_test(_URL, f"{holder}::test_waits", second_look_s=0.05) is None
        assert c.note_idle_in_transaction_after_test(_URL, "tests/test_other.py::test_waits", second_look_s=0.05) is not None  # the same session under another name IS named
    finally:
        conn.close()


async def test_a_background_task_still_alive_is_named_beside_the_holder():
    from app.core.database import async_session_factory
    from app.services.pg_pubsub import fire_and_forget
    from sqlalchemy import text

    opened = asyncio.Event()

    async def story5153_held_work():
        async with async_session_factory() as db:
            await db.execute(text("SELECT 'story5153_task_statement'"))
            opened.set()
            await asyncio.sleep(30)

    task = fire_and_forget(story5153_held_work())
    try:
        await asyncio.wait_for(opened.wait(), 5)
        line = await asyncio.get_running_loop().run_in_executor(None, lambda: c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_task", second_look_s=0.05))
        assert line is not None and "story5153_task_statement" in line and "story5153_held_work" in line
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def test_the_fixture_is_autouse_and_a_failing_probe_fails_nothing(request):
    assert "_name_an_idle_in_transaction_session_left_by_a_non_destructive_test" in request.fixturenames  # an autouse fixture is on every test without being asked for
    assert c.note_idle_in_transaction_after_test("postgresql://nobody@127.0.0.1:1/none", "tests/test_x.py::t", second_look_s=0.01) is None


def test_a_session_that_stays_open_is_named_once_and_not_waited_for_again():
    import time

    conn = _open_transaction("SELECT 'story5153_stays_open'")
    try:
        first = c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_first", second_look_s=0.05)
        assert first is not None and "test_first" in first
        started = time.monotonic()
        for n in range(5):  # the following tests: the same session is still there — said nothing, and no second look (a 1 s look would show)
            assert c.note_idle_in_transaction_after_test(_URL, f"tests/test_x.py::test_later_{n}", second_look_s=1.0) is None
        assert time.monotonic() - started < 1.0 and len(c._IDLE_TX_SEEN) == 1
    finally:
        conn.close()
    conn2 = _open_transaction("SELECT 'story5153_another'")  # a NEW holder after that is still named
    try:
        assert c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_new", second_look_s=0.05) is not None
    finally:
        conn2.close()


def test_a_changed_url_closes_the_old_probe_engine_and_the_probe_is_bounded():
    c._idle_tx_probe_engine(_URL)
    old = c._IDLE_TX_PROBE["engine"]
    disposed = []
    real_dispose = old.dispose
    old.dispose = lambda *a, **k: (disposed.append(1), real_dispose(*a, **k))[1]
    from sqlalchemy.engine import make_url

    other = make_url(_URL).update_query_dict({"application_name": "story5153_other"}).render_as_string(hide_password=False)  # a URL that may already carry parameters
    c._idle_tx_probe_engine(other)
    assert disposed == [1] and c._IDLE_TX_PROBE["engine"] is not old and c._IDLE_TX_PROBE["url"] == other
    c._idle_tx_probe_engine(_URL)
    with c._IDLE_TX_PROBE["engine"].connect() as conn:
        assert conn.exec_driver_sql("SHOW statement_timeout").scalar() == f"{c._IDLE_TX_BOUND_S}s"


def test_the_terminal_summary_prints_the_lines_and_closes_the_probe():
    class Reporter:
        def __init__(self):
            self.out = []

        def section(self, title):
            self.out.append(("section", title))

        def write_line(self, line):
            self.out.append(("line", line))

    c._idle_tx_probe_engine(_URL)
    c._IDLE_TX_SEEN.append("tests/test_x.py::t left 1 session(s) idle in transaction: pid=1")
    r = Reporter()
    c.pytest_terminal_summary(r)
    assert r.out == [("section", "story 5153: tests that left a session idle in transaction"), ("line", "tests/test_x.py::t left 1 session(s) idle in transaction: pid=1")]
    assert c._IDLE_TX_PROBE["engine"] is None
    empty = Reporter()
    c._IDLE_TX_SEEN.clear()
    c.pytest_terminal_summary(empty)
    assert empty.out == []  # a clean run prints nothing


def test_a_url_that_carries_its_own_options_keeps_them_beside_the_bound():
    from sqlalchemy.engine import make_url

    url = make_url(_URL).update_query_dict({"options": "-c application_name=story5153_opt"}).render_as_string(hide_password=False)
    c._idle_tx_probe_engine(url)
    with c._IDLE_TX_PROBE["engine"].connect() as conn:
        assert conn.exec_driver_sql("SHOW application_name").scalar() == "story5153_opt"
        assert conn.exec_driver_sql("SHOW statement_timeout").scalar() == f"{c._IDLE_TX_BOUND_S}s"
    c._idle_tx_probe_engine(_URL)  # leave the probe on the run's own URL


def test_a_leak_that_was_already_open_when_these_tests_began_is_not_named_but_a_later_one_is():
    older = _open_transaction("SELECT 'story5153_older_leak'")  # open BEFORE the look the fixture takes at the start of a test
    try:
        _count_what_is_already_open_as_named()  # (what the fixture does at the start of each test of this file)
        assert c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_a", second_look_s=0.05) is None  # the earlier test's leak: not these tests' to name
        newer = _open_transaction("SELECT 'story5153_newer_leak'")
        try:
            line = c.note_idle_in_transaction_after_test(_URL, "tests/test_x.py::test_b", second_look_s=0.05)
            assert line is not None and "story5153_newer_leak" in line and "story5153_older_leak" not in line
        finally:
            newer.close()
    finally:
        older.close()
