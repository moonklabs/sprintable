"""story 5138 follow-up — the «Exception terminating connection» line SQLAlchemy writes AFTER our hook already closed the connection is one WARNING, not an ERROR.

prod 12-06 (after the 5138 fix): idle-in-transaction 0, yet «invalidated» N and «Exception terminating connection» N in the log. Reproduced on real PG with the 5138 storm: every such line was a `CancelledError`
(SQLAlchemy re-raises the request's cancel on purpose, connectors/asyncio.py terminate) and the connection was already `is_closed()` — no session left open on the server. The filter changes the level of exactly
that case; a line whose connection is NOT closed, or whose exception is not a cancellation, stays an ERROR with its traceback.

(1) pure: the filter's decisions on handmade records · (2) the app's three engines carry it · (3) real PG storm: with the filter no ERROR «terminating» line, and the lines are there as WARNING (nothing hidden) ·
(4) the discriminating control: the same storm without the filter writes ERROR lines (so (3) would fail without it).
"""
from __future__ import annotations

import asyncio
import logging

import pytest

from app.core.pool_log_filter import ClosedTerminateLogFilter, install_closed_terminate_log_filter
from tests.test_5138_invalidated_connection_is_closed_at_once_realdb import _storm, needs_pg


@pytest.fixture
def anyio_backend():
    return "asyncio"


class _Raw:
    def __init__(self, closed):
        self._closed = closed

    def is_closed(self):
        if isinstance(self._closed, BaseException):
            raise self._closed
        return self._closed


class _Adapted:
    def __init__(self, closed):
        self._connection = _Raw(closed)


def _record(*, conn, exc, msg="Exception terminating connection %r"):
    exc_info = (type(exc), exc, None) if exc is not None else None
    return logging.LogRecord("sqlalchemy.pool.impl.AsyncAdaptedQueuePool", logging.ERROR, __file__, 1, msg, (conn,), exc_info)


def _apply(rec):
    assert ClosedTerminateLogFilter().filter(rec) is True  # a filter never drops the line
    return rec


def test_a_cancel_on_an_already_closed_connection_is_one_warning_without_a_traceback():
    rec = _apply(_record(conn=_Adapted(True), exc=asyncio.CancelledError("Cancelled via cancel scope")))
    assert rec.levelno == logging.WARNING and rec.levelname == "WARNING"
    assert rec.exc_info is None and rec.exc_text is None
    assert "already closed" in rec.getMessage() and "not a failure" in rec.getMessage()


def test_a_connection_that_is_NOT_closed_stays_an_error_with_its_traceback():
    rec = _apply(_record(conn=_Adapted(False), exc=asyncio.CancelledError()))
    assert rec.levelno == logging.ERROR and rec.exc_info is not None
    assert rec.getMessage().startswith("Exception terminating connection")


def test_anything_but_a_cancellation_stays_an_error():
    rec = _apply(_record(conn=_Adapted(True), exc=OSError("socket")))
    assert rec.levelno == logging.ERROR and rec.exc_info is not None


def test_a_connection_that_cannot_say_stays_an_error():
    assert _apply(_record(conn=_Adapted(RuntimeError("no")), exc=asyncio.CancelledError())).levelno == logging.ERROR
    assert _apply(_record(conn=object(), exc=asyncio.CancelledError())).levelno == logging.ERROR
    rec = _record(conn=None, exc=asyncio.CancelledError())
    rec.args = ()
    assert _apply(rec).levelno == logging.ERROR


def test_a_connection_whose_state_check_raises_a_cancellation_does_not_break_logging():
    rec = _apply(_record(conn=_Adapted(asyncio.CancelledError()), exc=asyncio.CancelledError()))
    assert rec.levelno == logging.ERROR and rec.exc_info is not None


def test_only_an_ERROR_line_is_taken():
    rec = _record(conn=_Adapted(True), exc=asyncio.CancelledError())
    rec.levelno, rec.levelname = logging.CRITICAL, "CRITICAL"
    assert _apply(rec).levelno == logging.CRITICAL and rec.exc_info is not None


def test_other_lines_are_untouched():
    rec = _apply(_record(conn=_Adapted(True), exc=asyncio.CancelledError(), msg="Exception closing connection %r"))
    assert rec.levelno == logging.ERROR
    rec = logging.LogRecord("x", logging.ERROR, __file__, 1, "something else", (), None)
    assert _apply(rec).levelno == logging.ERROR


def test_the_installer_puts_one_filter_on_the_pool_logger_and_is_idempotent():
    from sqlalchemy.ext.asyncio import create_async_engine

    from sqlalchemy.pool import NullPool

    # (a pool class of its own: the filter sits on the pool CLASS's logger, shared by every engine of that class — the app's engines' proof below must not be borrowed from this test)
    eng = create_async_engine("postgresql+asyncpg://u:p@localhost:1/x", poolclass=NullPool)
    install_closed_terminate_log_filter(eng)
    install_closed_terminate_log_filter(eng)
    assert sum(isinstance(f, ClosedTerminateLogFilter) for f in eng.sync_engine.pool.logger.filters) == 1


def test_the_apps_own_engines_carry_it():
    from app.core import database

    for e in {id(x): x for x in (database.engine, database.read_engine, database.worker_engine)}.values():
        assert any(isinstance(f, ClosedTerminateLogFilter) for f in e.sync_engine.pool.logger.filters), "an engine of the app has no closed-terminate log filter"


def _terminating(caplog):
    return [r for r in caplog.records if str(r.msg).startswith("Terminating connection") or str(r.msg).startswith("Exception terminating connection")]


@needs_pg
@pytest.mark.timeout(150)
@pytest.mark.anyio
async def test_the_storm_leaves_no_error_line_and_the_lines_are_there_as_warnings(caplog):
    caplog.set_level(logging.DEBUG, logger="sqlalchemy.pool")
    left = await _storm(fixed=True)
    assert left.get("idle in transaction", 0) == 0
    lines = _terminating(caplog)
    assert lines, "the storm never reached the line this follow-up is about"
    assert [r for r in lines if r.levelno >= logging.ERROR] == [], "an «Exception terminating connection» ERROR line is left"
    assert all(r.levelno == logging.WARNING for r in lines)


@needs_pg
@pytest.mark.timeout(150)
@pytest.mark.anyio
async def test_the_same_storm_without_the_filter_writes_error_lines_so_the_test_above_discriminates(caplog, monkeypatch):
    from app.core import database

    monkeypatch.setattr(database, "install_closed_terminate_log_filter", lambda _e: None)
    # the filter may already sit on the pool class logger (the app's engines are made at import): take it off for this run
    lg = logging.getLogger("sqlalchemy.pool.impl.AsyncAdaptedQueuePool")
    saved = list(lg.filters)
    for f in saved:
        if isinstance(f, ClosedTerminateLogFilter):
            lg.removeFilter(f)
    try:
        caplog.set_level(logging.DEBUG, logger="sqlalchemy.pool")
        await _storm(fixed=True)
    finally:
        for f in saved:
            if f not in lg.filters:
                lg.addFilter(f)
    assert [r for r in _terminating(caplog) if r.levelno >= logging.ERROR], "the storm no longer writes the error line (nothing for the filter to change)"
