"""story 5225 — a database of its own for the moved-organization tests (the switch puts triggers on every table of `public`: never on the shared test database), built from the models ONCE for a test file
(`moved_database`) and dropped when the file is done. Each test seeds organizations of its own and leaves no switch on (`own_database`). (A helper module, not a test file: pytest never collects it.)"""
from __future__ import annotations

import contextlib
import uuid

import pytest

from tests.org_transfer_empty_server import async_url

pytestmark = pytest.mark.destructive_schema  # (answers the scan of story 2643, which reads every tests/*.py for `create_all` — this one builds and drops only its own database)


def _sync(url) -> str:
    return url.set(drivername="postgresql+psycopg2")


@pytest.fixture(scope="module")
def moved_database():
    """the address of a new database that holds every table, empty"""
    from sqlalchemy import create_engine, text
    from sqlalchemy.engine import make_url

    import app.models  # noqa: F401
    from app.core.database import Base

    here = make_url(async_url())
    url = here.set(database=f"test_moved_{uuid.uuid4().hex[:10]}")
    admin = create_engine(_sync(here), isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'CREATE DATABASE "{url.database}" TEMPLATE template0'))
    try:
        eng = create_engine(_sync(url))
        with eng.begin() as c:
            for ext in ("vector", "pgcrypto", "pg_trgm"):
                c.execute(text(f"CREATE EXTENSION IF NOT EXISTS {ext}"))
            Base.metadata.create_all(c)
        eng.dispose()
        yield url
    finally:
        with admin.connect() as c:
            c.execute(text(f'DROP DATABASE "{url.database}" WITH (FORCE)'))
        admin.dispose()


@contextlib.asynccontextmanager
async def own_database(url):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.services import moved_org

    eng = create_async_engine(url)
    try:
        yield eng
        async with eng.connect() as c:
            on = await moved_org.moved_orgs(c)
        for org in on:
            await moved_org.switch_off(eng, org)
    finally:
        await eng.dispose()
