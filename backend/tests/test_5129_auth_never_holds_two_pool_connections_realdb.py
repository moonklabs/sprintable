"""story 5129 — an agent's key check never holds one pooled connection while asking the pool for a second one (migrated PG).

Prod 12-03 (the 14th promotion): a restart made every agent reconnect at once; each `/agent/stream` auth held the connection of its first read
(`_resolve_api_key`'s session) and then opened its own short sessions (the failed-key ledger row · the first-auth event · `last_used_at` · the
usage row) — a second connection of the SAME pool. When the held ones reached the pool size every request waited for a second connection nobody
could give back (pool 30/30 for minutes, `/api/v2/health` waited behind them, the deployer rolled the release back).

The pool here has ONE connection: a request that holds it while asking for another cannot be answered until the pool's wait runs out — then
the side writes are swallowed (they are fail-silent by design), so the proof is that every side write LANDED: the usage rows and the
failure-ledger rows exist for every call. Putting the second connection back under the first (revert) makes them all time out → RED.
"""
from __future__ import annotations

import asyncio
import os
import secrets
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")

ORG = uuid.UUID("d5129001-0000-0000-0000-000000000001")
PROJ = uuid.UUID("d5129001-0000-0000-0000-000000000002")
AGENT = uuid.UUID("d5129001-0000-0000-0000-000000000003")
CALLS = 3


def _async_url() -> str:
    url = _REAL_DB_URL or ""
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix):]
    return url


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _sql(*stmts: str, fetch: str | None = None):
    eng = create_async_engine(_async_url(), poolclass=NullPool)
    try:
        async with async_sessionmaker(eng)() as s:
            for st in stmts:
                await s.execute(text(st))
            rows = (await s.execute(text(fetch))).all() if fetch else None
            await s.commit()
            return rows
    finally:
        await eng.dispose()


_CLEAN = (
    f"DELETE FROM agent_api_key_usage_logs WHERE member_id='{AGENT}'",
    f"DELETE FROM agent_api_keys WHERE member_id='{AGENT}'",
    f"DELETE FROM agent_project_profiles WHERE member_id='{AGENT}'",
    f"DELETE FROM onboarding_events WHERE agent_id='{AGENT}'",
    f"DELETE FROM members WHERE id='{AGENT}'",
    f"DELETE FROM projects WHERE id='{PROJ}'",
    f"DELETE FROM organizations WHERE id='{ORG}'",
)


@pytest.fixture
async def agent_key():
    from app.core.security import hash_token

    await _sql(*_CLEAN)
    plain = "sk_live_" + secrets.token_urlsafe(24)
    await _sql(
        f"INSERT INTO organizations (id,name,slug,plan) VALUES ('{ORG}','O5129','d5129-org','free')",
        f"INSERT INTO projects (id,org_id,name,slug,violation_level) VALUES ('{PROJ}','{ORG}','P','d5129-proj','warn')",
        f"INSERT INTO members (id,org_id,user_id,type,name,is_active) VALUES ('{AGENT}','{ORG}',NULL,'agent','A5129',true)",
        f"INSERT INTO agent_project_profiles (id,member_id,project_id) VALUES (gen_random_uuid(),'{AGENT}','{PROJ}')",
        "INSERT INTO agent_api_keys (id,team_member_id,member_id,key_prefix,key_hash,scope) VALUES "
        f"(gen_random_uuid(),'{AGENT}','{AGENT}','{plain[:12]}','{hash_token(plain)}',ARRAY['core'])",
    )
    yield plain
    await _sql(*_CLEAN)


class _OneConnectionPool:
    """Replaces the process-wide session factory with one whose pool has ONE connection (and a long wait: a request that cannot be served
    is not slow, it is stuck — the side writes would time out and be swallowed)."""

    def __enter__(self):
        import app.core.database as dbmod
        import app.dependencies.auth as authmod

        self._dbmod, self._authmod = dbmod, authmod
        self._orig = (dbmod.async_session_factory, authmod.async_session_factory)
        self.engine = create_async_engine(_async_url(), pool_size=1, max_overflow=0, pool_timeout=10)
        factory = async_sessionmaker(self.engine, expire_on_commit=False)
        dbmod.async_session_factory = factory
        authmod.async_session_factory = factory
        return self

    async def close(self):
        self._dbmod.async_session_factory, self._authmod.async_session_factory = self._orig
        await self.engine.dispose()

    def __exit__(self, *exc):
        return False


async def _stream_auth(key: str):
    from starlette.datastructures import Headers

    from app.dependencies.auth import get_current_user_streaming

    class _Req:
        headers = Headers({"x-sprintable-client": "host"})
        client = type("C", (), {"host": "10.0.0.1"})()
        url = type("U", (), {"path": "/api/v2/agent/stream"})()
        method = "GET"
        scope = {"type": "http", "headers": []}

    return await get_current_user_streaming(credentials=None, x_agent_api_key=key, request=_Req())


@pytest.mark.anyio
async def test_a_valid_key_check_writes_its_usage_row_with_one_pooled_connection(agent_key):
    pool = _OneConnectionPool().__enter__()
    try:
        results = await asyncio.gather(*[_stream_auth(agent_key) for _ in range(CALLS)], return_exceptions=True)
    finally:
        await pool.close()
    assert [r for r in results if isinstance(r, BaseException)] == []
    rows = await _sql(fetch=f"SELECT count(*) FROM agent_api_key_usage_logs WHERE member_id='{AGENT}'")
    assert rows[0][0] == CALLS, "the usage row (its own connection) must be written for every check — it waited for a connection the check itself held"


@pytest.mark.anyio
async def test_a_wrong_key_check_writes_its_failure_row_with_one_pooled_connection(agent_key):
    from fastapi import HTTPException

    wrong = [("sk_live_" + secrets.token_urlsafe(24)) for _ in range(CALLS)]
    pool = _OneConnectionPool().__enter__()
    try:
        results = await asyncio.gather(*[_stream_auth(k) for k in wrong], return_exceptions=True)
    finally:
        await pool.close()
    assert all(isinstance(r, HTTPException) and r.status_code == 401 for r in results), results
    prefixes = ",".join(f"'{k[:16]}'" for k in wrong)  # the ledger keeps the first 16 characters (agent_auth_failure._KEY_PREFIX_LEN)
    rows = await _sql(fetch=f"SELECT count(*) FROM agent_auth_failure WHERE key_prefix IN ({prefixes})")
    assert rows[0][0] == CALLS, "the failure-ledger row (its own connection) must be written for every wrong key — it waited for a connection the check itself held"
    await _sql(f"DELETE FROM agent_auth_failure WHERE key_prefix IN ({prefixes})")
