"""story 5154 — an EMPTY server for the import tests: a brand-new schema of the test database that holds every table (built from the models), reached through its own
connection settings. The shared schema (`public`) is never touched, and the new one is dropped when the test ends — so unlike a test that rebuilds `public`, no other test sees it
and no second database is needed. (A helper module, not a test file: the destructive-schema guard is about tests that reset the SHARED schema.)"""
from __future__ import annotations

import contextlib
import os
import uuid

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL") or ""


def async_url() -> str:
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if _REAL_DB_URL.startswith(prefix):
            return "postgresql+asyncpg://" + _REAL_DB_URL[len(prefix):]
    return _REAL_DB_URL


@contextlib.asynccontextmanager
async def empty_server():
    """an engine whose every connection lives in a brand-new schema holding all the tables, empty"""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine

    import app.models  # noqa: F401
    from app.core.database import Base

    name = f"t5154_{uuid.uuid4().hex[:10]}"
    admin = create_async_engine(async_url())
    async with admin.begin() as c:
        await c.execute(text(f'CREATE SCHEMA "{name}"'))
    eng = create_async_engine(async_url(), connect_args={"server_settings": {"search_path": f'"{name}",public'}})
    try:
        async with eng.begin() as c:
            # checkfirst=False: the shared schema is on the search path behind this one and already holds tables of these names, so «does it exist?» would say yes and build nothing here
            await c.run_sync(lambda sync_conn: Base.metadata.create_all(sync_conn, checkfirst=False))
            built = (await c.execute(text("SELECT count(*) FROM pg_tables WHERE schemaname = :s"), {"s": name})).scalar_one()
            assert built >= 200, f"the empty server was not built in its own schema ({built} tables)"
        yield eng
    finally:
        await eng.dispose()
        async with admin.begin() as c:
            await c.execute(text(f'DROP SCHEMA "{name}" CASCADE'))
        await admin.dispose()
