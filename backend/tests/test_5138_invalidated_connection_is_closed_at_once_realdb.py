"""story 5138 — a connection the pool invalidates while its request is being cancelled must be CLOSED on the database side, not left «idle in transaction» for the server's 15-minute limit.

prod 12-04 (PO read): sessions of the backend stayed «idle in transaction», last statement «;» (the dialect's pool ping), 7–11 minutes old, new ones every few minutes; the log at the same
instant: `pool_holders connection invalidated … CancelledError` then `Exception terminating connection … CancelledError: Cancelled via cancel scope … BaseHTTPMiddleware`. The place: the events SSE
generator rechecks a person's seat at every tick with a session of its own; the stream ends by cancellation when the client leaves, and the cancel lands in the pool's ping.

Real PG, through a loopback proxy that delays every chunk (a real network is not a unix socket — on a socket the graceful close finishes before the cancel is felt and nothing is left):
(1) with `database.abort_connection_on_invalidate` on the engine, N checkouts cancelled at random moments of their ping leave NO session open on the server · (2) the discriminating control: the same storm on an engine
WITHOUT it leaves sessions «idle in transaction» (so (1) would fail without the fix) · (3) the app's own three engines carry the listener · (4) it never raises (a connection that cannot be closed must not break the request).
"""
from __future__ import annotations

import asyncio
import os
import random
import uuid

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
needs_pg = pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")

LATENCY_MS = 2.0
CHECKOUTS = 60
CONTROL_ROUNDS = 3


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _asyncpg_url():
    from sqlalchemy.engine import make_url

    url = make_url(_REAL_DB_URL)
    return url.set(drivername="postgresql+asyncpg")


async def _start_proxy(url, delay_ms: float):
    """a loopback TCP proxy to the test database that sleeps `delay_ms` before forwarding each chunk; when either side ends, both sockets are closed at once (what a network does)"""
    host = url.query.get("host") or url.host
    unix_path = None
    if host and str(host).startswith("/"):
        unix_path = f"{host}/.s.PGSQL.{url.port or 5432}"

    async def pipe(r, w):
        try:
            while True:
                data = await r.read(65536)
                if not data:
                    break
                await asyncio.sleep(delay_ms / 1000)
                w.write(data)
                await w.drain()
        except Exception:  # noqa: BLE001 — a closed peer ends the pipe
            pass

    pairs: list = []

    async def handle(cr, cw):
        try:
            if unix_path:
                sr, sw = await asyncio.open_unix_connection(unix_path)
            else:
                sr, sw = await asyncio.open_connection(host, url.port or 5432)
        except Exception:  # noqa: BLE001
            cw.close()
            return
        pairs.append((cw, sw))
        t1, t2 = asyncio.ensure_future(pipe(cr, sw)), asyncio.ensure_future(pipe(sr, cw))
        await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
        for w in (sw, cw):
            try:
                w.transport.abort()
            except Exception:  # noqa: BLE001
                pass
        for t in (t1, t2):
            t.cancel()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)

    def abort_all() -> None:
        """what the control leaves open on purpose is closed here, on BOTH sides of the proxy — the test must not leave sessions on the database server (works on any Python: no `close_clients`)"""
        server.close()
        for cw, sw in pairs:
            for w in (cw, sw):
                try:
                    w.transport.abort()
                except Exception:  # noqa: BLE001
                    pass
    return server, server.sockets[0].getsockname()[1], abort_all


async def _leftover_sessions(direct_engine, app_name: str) -> dict:
    from sqlalchemy import text

    async with direct_engine.connect() as c:
        rows = (await c.execute(text("SELECT state, count(*) FROM pg_stat_activity WHERE application_name = :a AND pid <> pg_backend_pid() GROUP BY 1"), {"a": app_name})).all()
    return {r[0]: r[1] for r in rows}


async def _storm(fixed: bool) -> dict:
    """warm a pool, then check each connection out again (the pool pings it: BEGIN · `;` · ROLLBACK) inside an anyio cancel scope that is cancelled at a random moment of that ping"""
    import anyio
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    from app.core.database import abort_connection_on_invalidate

    url = _asyncpg_url()
    server, port, abort_all = await _start_proxy(url, LATENCY_MS)
    app_name = f"t5138-{uuid.uuid4().hex[:12]}"
    proxied = url.set(host="127.0.0.1", port=port, query={})
    eng = create_async_engine(proxied, pool_size=CHECKOUTS, max_overflow=0, pool_pre_ping=True, connect_args={"server_settings": {"application_name": app_name}})
    if fixed:
        abort_connection_on_invalidate(eng)
    direct = create_async_engine(url, poolclass=NullPool)
    try:
        warm = [await eng.connect() for _ in range(CHECKOUTS)]
        for c in warm:
            await c.close()
        rng = random.Random(5138)

        async def cancelled_checkout(after_s: float) -> None:
            with anyio.CancelScope() as scope:
                async def killer() -> None:
                    await asyncio.sleep(after_s)
                    scope.cancel()
                k = asyncio.ensure_future(killer())
                try:
                    c = await eng.connect()
                    await c.close()
                except BaseException:  # noqa: BLE001 — the cancel
                    pass
                finally:
                    k.cancel()

        await asyncio.gather(*[cancelled_checkout(rng.uniform(0.0, 18 * LATENCY_MS / 1000)) for _ in range(CHECKOUTS)])
        await asyncio.sleep(2.5)  # what the server still holds after the storm
        left = await _leftover_sessions(direct, app_name)
        abort_all()
        for _ in range(50):  # the server notices the closed sockets: nothing of this test stays on it
            if not await _leftover_sessions(direct, app_name):
                break
            await asyncio.sleep(0.2)
        assert not await _leftover_sessions(direct, app_name), "the test left sessions open on the database server"
        return left
    finally:
        abort_all()
        await eng.dispose()
        await direct.dispose()


@needs_pg
@pytest.mark.timeout(150)
@pytest.mark.anyio
async def test_a_connection_cancelled_in_its_ping_is_closed_on_the_database_side():
    left = await _storm(fixed=True)
    assert left.get("idle in transaction", 0) == 0, f"sessions left inside a transaction on the server: {left}"


@needs_pg
@pytest.mark.timeout(150)
@pytest.mark.anyio
async def test_the_same_storm_without_the_listener_leaves_sessions_in_a_transaction_so_the_test_above_discriminates():
    seen = {}
    for _ in range(CONTROL_ROUNDS):
        seen = await _storm(fixed=False)
        if seen.get("idle in transaction", 0) >= 1:
            break
    assert seen.get("idle in transaction", 0) >= 1, f"the storm never left a session open ({seen}) — it no longer reaches the window the fix is for"


def _listeners(target_engine) -> list:
    return [fn for fn in target_engine.sync_engine.pool.dispatch.invalidate if getattr(fn, "__name__", "") == "_abort_now"]


def test_the_apps_own_engines_carry_the_listener():
    from app.core import database

    assert _listeners(database.engine), "the request engine has no abort-on-invalidate listener"
    assert _listeners(database.engine_outside_the_pools(database.engine)), "a connection outside the pools (story 5226) has no abort-on-invalidate listener"
    assert _listeners(database.worker_engine), "the worker engine has no abort-on-invalidate listener"
    if database.read_engine is not database.engine:
        assert _listeners(database.read_engine), "the read engine has no abort-on-invalidate listener"


def test_the_listener_never_raises_and_terminates_once_with_no_await():
    from app.core import database

    (fn,) = _listeners(database.engine)[:1] or [None]
    assert fn is not None

    class Raw:
        calls = 0

        def terminate(self):
            Raw.calls += 1

    class Adapted:
        _connection = Raw()

    fn(Adapted(), None, RuntimeError("x"))
    assert Raw.calls == 1, "terminate() of the asyncpg connection is called once, synchronously"

    class Broken:
        class _connection:  # noqa: N801
            @staticmethod
            def terminate():
                raise OSError("already gone")

    fn(Broken(), None, None)       # a connection that cannot be closed must not break the request
    fn(object(), None, None)       # no asyncpg connection under the adapter: nothing to do
