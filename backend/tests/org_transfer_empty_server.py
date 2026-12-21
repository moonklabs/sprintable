"""story 5154 — an EMPTY server for the import tests: a brand-new schema of the test database that holds every table (built from the models), reached through its own
connection settings. The shared schema (`public`) is never touched, and the new one is dropped when the test ends — so unlike a test that rebuilds `public`, no other test sees it
and no second database is needed. (A helper module, not a test file: the destructive-schema guard is about tests that reset the SHARED schema.)"""
from __future__ import annotations

import contextlib
import os
import uuid

import pytest

# The destructive-schema scan (story 2643) looks at every tests/*.py by NAME — a `create_all` call — and cannot tell that this one builds a private schema and drops only that.
# The mark below answers the scan for this helper and nothing else: pytest never collects this module, so it changes no test's group. The tests that import it stay
# non-destructive on purpose (they read the shared migrated schema; only the empty server is built and dropped).
pytestmark = pytest.mark.destructive_schema

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL") or ""


def async_url() -> str:
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if _REAL_DB_URL.startswith(prefix):
            return "postgresql+asyncpg://" + _REAL_DB_URL[len(prefix):]
    return _REAL_DB_URL


@contextlib.asynccontextmanager
async def empty_server(isolated: bool = False):
    """an engine whose every connection lives in a brand-new schema holding all the tables, empty. `isolated`: the schema is the ONLY one on the search path (no fall-back
    to the shared `public` tables) — what a real target looks like; needed to test a table the target does not have."""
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
            # a migrated target has its own migration record, at the head of the database the bundle came from (the shared schema's); one built from the models gets the same line, so a test
            # that wants another head changes it here (the import refuses a bundle exported at another head than the database's)
            await c.execute(text(f'CREATE TABLE "{name}".alembic_version (version_num varchar(32) NOT NULL)'))
            if (await c.execute(text("SELECT to_regclass('public.alembic_version')"))).scalar_one() is not None:  # a shared schema built from the models alone has none: this one then has none either
                await c.execute(text(f'INSERT INTO "{name}".alembic_version (version_num) SELECT version_num FROM public.alembic_version'))
        if isolated:
            await eng.dispose()
            eng = create_async_engine(async_url(), connect_args={"server_settings": {"search_path": f'"{name}"'}})
        yield eng
    finally:
        await eng.dispose()
        async with admin.begin() as c:
            await c.execute(text(f'DROP SCHEMA "{name}" CASCADE'))
        await admin.dispose()
