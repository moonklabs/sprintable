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
