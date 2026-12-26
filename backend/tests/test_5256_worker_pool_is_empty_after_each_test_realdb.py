"""story 5256 — a test that connects through the WORKER pool must not leave that connection in the pool for the next test.

Red when: the teardown that ends a non-destructive async test disposes the global engine only. A pooled asyncpg connection is bound to the loop that opened it; one left in
`worker_engine` makes the FIRST later test that connects through it fail with «got Future attached to a different loop» (develop, test_5120 before test_5226 in one
process: 1 failed — it showed only where a shard's file split happened to put the two together).
The two tests below run in this order, in this file: the first opens a worker connection and ends with it in the pool (the premise, so the second cannot pass by nothing
having been there); the second finds the pool empty.
"""
from __future__ import annotations

import pytest
from sqlalchemy import text

from tests.test_4846_org_chat_rooms_realdb import _REAL_DB_URL

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def test_01_a_test_that_used_the_worker_pool_ends_with_a_connection_in_it_before_the_teardown():
    from app.core import database

    async with database.worker_engine.connect() as conn:
        assert (await conn.execute(text("SELECT 1"))).scalar_one() == 1
    assert database.worker_engine.pool.checkedin() == 1  # (the premise)


async def test_02_the_next_test_finds_the_worker_pool_empty():
    from app.core import database

    assert database.worker_engine.pool.checkedin() == 0


async def test_03_a_read_pool_of_its_own_is_emptied_by_the_same_teardown(monkeypatch):
    """`read_engine` is the global engine itself unless a read replica is configured; then it is a pool of its own and must be emptied too (a stand-in that counts its `dispose`)."""
    from app.core import database
    from tests.conftest import settle_global_background_work

    class _Pool:
        def __init__(self):
            self.disposed = 0

        async def dispose(self):
            self.disposed += 1

    own = _Pool()
    monkeypatch.setattr(database, "read_engine", own)
    await settle_global_background_work()
    assert own.disposed == 1


async def test_04_a_pool_that_fails_to_dispose_does_not_leave_the_pools_after_it_full(monkeypatch):
    """One pool that raises on `dispose` must not skip the ones after it: the others are still emptied, then the first error is raised (not hidden)."""
    from app.core import database
    from tests.conftest import settle_global_background_work

    class _Pool:
        def __init__(self, fail_first: bool):
            self.fail_first = fail_first
            self.calls = 0

        async def dispose(self):
            self.calls += 1
            if self.fail_first and self.calls == 1:
                raise RuntimeError("dispose failed")

    first = _Pool(fail_first=True)
    worker = _Pool(fail_first=False)
    monkeypatch.setattr(database, "engine", first)
    monkeypatch.setattr(database, "worker_engine", worker)
    with pytest.raises(RuntimeError, match="dispose failed"):
        await settle_global_background_work()
    assert worker.calls == 1


async def test_05_a_cleanup_that_raises_does_not_replace_the_failure_of_the_test_itself_and_is_not_lost():
    """The wrapper that runs the cleanup as the last step of an anyio test: when the test already failed, that failure is the one that reaches the report, whatever the cleanup does,
    and what the cleanup raised stays with it as a note (not swallowed without a trace)."""
    from tests.conftest import _in_test_loop

    async def failing_test():
        raise AssertionError("the test's own failure")

    async def cleanup_that_raises():
        raise RuntimeError("dispose failed")

    wrapped = _in_test_loop(failing_test, cleanup_that_raises, "__story_5256_mark__")
    with pytest.raises(AssertionError, match="the test's own failure") as caught:
        await wrapped()
    assert any("dispose failed" in note for note in caught.value.__notes__)


async def test_06_a_failure_that_refuses_a_note_is_still_the_one_that_is_raised():
    """An exception whose `__notes__` is not a list refuses `add_note` (TypeError); that refusal must not replace the failure of the test, nor the cleanup's error replace it."""
    from tests.conftest import _in_test_loop

    class _Stubborn(Exception):
        __notes__ = ()

    async def failing_test():
        raise _Stubborn("the test's own failure")

    async def cleanup_that_raises():
        raise RuntimeError("dispose failed")

    wrapped = _in_test_loop(failing_test, cleanup_that_raises, "__story_5256_mark__")
    with pytest.raises(_Stubborn):
        await wrapped()
