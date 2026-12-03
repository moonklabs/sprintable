"""story 5120 — a person's request path gives each of its transactions a statement time limit (`get_db` · `get_read_db`), so ONE slow statement can no longer hold a pool place for twenty minutes.

dev 12-03: 15 copies of one statement ran for up to 1 100 s, held 11-12 of 30 pool places, and nothing ended them. Now `SET LOCAL statement_timeout` is sent at the beginning of EVERY transaction of a request session
(the `after_begin` event: a commit in the middle of a request starts a new transaction and `SET LOCAL` would be gone with the old one). NOT for: the worker pool (`get_worker_db`) · the internal routes
(`/api/v2/internal/…`: a scheduled cleanup that deletes 200 000 rows is meant to run long) · setting 0 (off). Real PG: the value the database reports inside the session, after a commit, for each kind of caller —
and the real effect: a statement longer than the limit is cancelled by the database.
"""
from __future__ import annotations

import time
import types

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]


def _request(path: str):
    """what the dependency reads of a Request: `.url.path`"""
    return types.SimpleNamespace(url=types.SimpleNamespace(path=path))


async def _shown(session) -> str:
    from sqlalchemy import text

    return (await session.execute(text("SHOW statement_timeout"))).scalar_one()


async def _first(agen):
    """the session a dependency generator yields; the generator is closed after (its teardown commits)"""
    session = await agen.__anext__()
    return session


async def _drain(agen):
    try:
        await agen.__anext__()
    except StopAsyncIteration:
        pass


@pytest.mark.anyio
async def test_a_persons_request_session_has_the_limit_in_every_transaction_even_after_a_commit(monkeypatch):
    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    agen = database.get_db(request=_request("/api/v2/stories"))
    session = await _first(agen)
    try:
        assert await _shown(session) == "30s", "the first transaction of the request"
        await session.commit()  # a mid-request commit: the next statement begins a NEW transaction
        assert await _shown(session) == "30s", "the transaction after a commit (SET LOCAL is per transaction — it must be set again)"
    finally:
        await _drain(agen)


@pytest.mark.anyio
async def test_the_read_session_has_it_too(monkeypatch):
    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    agen = database.get_read_db(request=_request("/api/v2/stories"))
    session = await _first(agen)
    try:
        assert await _shown(session) == "30s"
    finally:
        await _drain(agen)


@pytest.mark.anyio
async def test_the_internal_routes_the_worker_pool_and_setting_zero_are_left_alone(monkeypatch):
    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    # a scheduled cleanup (an internal route) is meant to run long
    agen = database.get_db(request=_request("/api/v2/internal/cron/expire-stale-events"))
    session = await _first(agen)
    try:
        assert await _shown(session) == "0", "an internal route has no statement limit"
    finally:
        await _drain(agen)
    # the worker pool
    agen = database.get_worker_db()
    session = await _first(agen)
    try:
        assert await _shown(session) == "0", "the worker pool has no statement limit"
    finally:
        await _drain(agen)
    # setting 0 = off
    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 0)
    from sqlalchemy import event

    sent: list[str] = []

    def _grab(conn, cursor, statement, parameters, context, executemany):
        sent.append(statement)

    event.listen(database.engine.sync_engine, "before_cursor_execute", _grab)
    agen = database.get_db(request=_request("/api/v2/stories"))
    session = await _first(agen)
    try:
        assert await _shown(session) == "0", "0 turns the limit off"
        # …and off means NOT SENT (a `SET LOCAL statement_timeout = 0` would look the same from inside and cost a statement per transaction)
        assert not [q for q in sent if "statement_timeout" in q and q.lstrip().upper().startswith("SET")], sent
    finally:
        event.remove(database.engine.sync_engine, "before_cursor_execute", _grab)
        await _drain(agen)


@pytest.mark.anyio
async def test_a_statement_over_the_limit_is_cancelled_by_the_database_not_waited_for(monkeypatch):
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 300)
    agen = database.get_db(request=_request("/api/v2/stories"))
    session = await _first(agen)
    try:
        started = time.monotonic()
        with pytest.raises(DBAPIError) as caught:
            await session.execute(text("SELECT pg_sleep(5)"))
        took = time.monotonic() - started
        assert took < 3, f"the 5-second statement was waited for ({took:.1f}s) — the limit did not end it"
        assert "statement timeout" in str(caught.value).lower() or "canceling statement" in str(caught.value).lower(), str(caught.value)[:200]
    finally:
        await session.rollback()
        await _drain(agen)
    # the same statement on an exempt route runs to its end (short sleep: the limit would have cut it)
    agen = database.get_db(request=_request("/api/v2/internal/cron/anything"))
    session = await _first(agen)
    try:
        await session.execute(text("SELECT pg_sleep(0.6)"))
    finally:
        await _drain(agen)


@pytest.mark.anyio
async def test_an_operation_that_lifts_the_limit_has_none_in_this_and_the_next_transactions(monkeypatch):
    """the few person-started operations whose ONE statement may run long (deleting a whole organisation = one cascading DELETE) lift the limit: no limit now, and none after a commit either"""
    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    agen = database.get_db(request=_request("/api/v2/organizations/x"))
    session = await _first(agen)
    try:
        assert await _shown(session) == "30s"
        await database.lift_statement_timeout(session)
        assert await _shown(session) == "0", "this transaction"
        await session.commit()
        assert await _shown(session) == "0", "the next transaction (the listener must not set the limit again)"
    finally:
        await _drain(agen)


def test_the_organisation_deleting_routes_lift_the_limit_before_the_cascading_delete():
    """the two routes that delete a whole organisation (the owner's `DELETE /organizations/{id}` and the account closure) call `lift_statement_timeout` BEFORE the repository's delete"""
    import inspect

    from app.routers import account, organizations

    org_src = inspect.getsource(organizations.delete_organization)
    assert org_src.index("lift_statement_timeout(session)") < org_src.index("repo.delete_by_user("), "organisation delete: lift first"
    acc_src = inspect.getsource(account.delete_account)
    assert acc_src.index("lift_statement_timeout(session)") < acc_src.index("repo.delete_for_account_closure("), "account closure: lift first"


@pytest.mark.anyio
async def test_asking_twice_for_the_same_session_sends_the_limit_once_and_a_rollback_keeps_it(monkeypatch):
    from sqlalchemy import event

    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    sent: list[str] = []

    def _grab(conn, cursor, statement, parameters, context, executemany):
        sent.append(statement)

    event.listen(database.engine.sync_engine, "before_cursor_execute", _grab)
    agen = database.get_db(request=_request("/api/v2/stories"))
    session = await _first(agen)
    try:
        assert database.apply_request_statement_timeout(session, _request("/api/v2/stories")) is True  # asked again for the same session
        assert await _shown(session) == "30s"
        sets = [q for q in sent if q.lstrip().upper().startswith("SET LOCAL STATEMENT_TIMEOUT")]
        assert len(sets) == 1, f"the limit was sent {len(sets)} times for one transaction: {sets}"
        await session.rollback()  # the transaction after a rollback begins again with the limit
        assert await _shown(session) == "30s"
    finally:
        event.remove(database.engine.sync_engine, "before_cursor_execute", _grab)
        await _drain(agen)
