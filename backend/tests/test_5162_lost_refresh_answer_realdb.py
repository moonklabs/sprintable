"""story 5162 — a refresh whose ANSWER IS LOST must not end the session three minutes later.

The walk (5123 ① on five app PRs) ends on the sign-in page while `sp_rt` is still in the window. A refresh the server finished but whose Set-Cookie never reached the browser (the page moved on and the
request was cancelled) leaves the browser holding the OLD refresh token. Inside the 180 s rotation window (`auth_refresh_chain_resolve_window_seconds`) a replay of it forks a new pair and nothing shows;
past the window the old token is `TOKEN_REVOKED` → the BFF clears both cookies → the sign-in page — on a session that was alive on the server.

«Presenting a rotated token again = theft» is true only once its successor has been USED (the real holder is on the new one). While the successor has never been used, the answer was lost: the family is
continued. Measured here against the real auth.py and a real database: the window is set to 2 s and the test really waits past it (no back-dating).

The continuation SPENDS the unused successor (a rotation's end) and names the new pair as successor of it and of the presented token: the session has ONE live token (a fork would leave the person and a
holder of the old key each a live pair that does not know of the other). No age number: the bound is the successor's own lifetime.

What this does NOT open (cases below): a token whose successor was used (and then the whole family ends: reuse) · a token ended by a logout / password change / switch (explicit revoke lowers `expires_at`) ·
a successor that has expired.
"""
from __future__ import annotations

import asyncio
import os
import uuid

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
]

import app.main  # noqa: E402,F401  (the same early import the sibling refresh tests make: logging config before caplog)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


def _async_url() -> str:
    url = _REAL_DB_URL
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix):]
    return url


async def _session_factory():
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
    engine = create_async_engine(_async_url())
    return engine, async_sessionmaker(engine, expire_on_commit=False)


def _client_for(app):
    from httpx import AsyncClient, ASGITransport
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def _seed_user_with_refresh_token(session):
    from app.core.security import create_refresh_token, hash_token, hash_password
    from app.models.user import RefreshToken, User

    user_id = uuid.uuid4()
    session.add(User(id=user_id, email=f"5162-{user_id.hex[:8]}@test.com", hashed_password=hash_password("x"), is_active=True, email_verified=True))
    await session.commit()
    raw_refresh, exp = create_refresh_token(str(user_id))
    session.add(RefreshToken(id=uuid.uuid4(), user_id=user_id, token_hash=hash_token(raw_refresh), expires_at=exp, revoked_at=None))
    await session.commit()
    return {"user_id": user_id, "raw_refresh": raw_refresh}


async def _setup_app(app, Session):
    from tests.conftest import override_db_and_read  # story 2451: get_db is overridden only through this helper (it also covers get_read_db)

    async def _db():
        async with Session() as s:
            try:
                yield s
                await s.commit()
            except Exception:
                await s.rollback()
                raise

    override_db_and_read(app, _db)


class _World:
    """one real app + real DB + a seeded person, and the browser's one cookie (the refresh token it holds)"""

    def __init__(self, app, Session, client, seeded):
        self.app, self.Session, self.client, self.seeded = app, Session, client, seeded
        self.cookie = seeded["raw_refresh"]

    async def refresh(self, *, answer_arrives: bool, token: str | None = None):
        r = await self.client.post("/api/v2/auth/refresh", json={"refresh_token": token or self.cookie})
        if answer_arrives and r.status_code == 200:
            self.cookie = r.json()["data"]["refresh_token"]
        return r


async def _world(monkeypatch, window_s: int):
    from app.main import app
    from app.core.config import settings

    monkeypatch.setattr(settings, "auth_refresh_chain_resolve_window_seconds", window_s)
    engine, Session = await _session_factory()
    async with Session() as s:
        seeded = await _seed_user_with_refresh_token(s)
    await _setup_app(app, Session)
    client = _client_for(app)
    return engine, _World(app, Session, client, seeded)


async def _close(engine, w):
    await w.client.aclose()
    w.app.dependency_overrides.clear()
    await engine.dispose()


@pytest.mark.anyio
async def test_control_every_answer_arrives_the_session_carries_on_realdb(monkeypatch):
    engine, w = await _world(monkeypatch, window_s=2)
    try:
        for _ in range(5):
            r = await w.refresh(answer_arrives=True)
            assert r.status_code == 200, r.text
        await asyncio.sleep(3)                       # past the window: the browser holds the NEWEST token — nothing is replayed
        r = await w.refresh(answer_arrives=True)
        assert r.status_code == 200, r.text
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_lost_answer_replay_inside_the_window_forks_realdb(monkeypatch):
    engine, w = await _world(monkeypatch, window_s=2)
    try:
        first = await w.refresh(answer_arrives=False)           # the server rotated; the browser never saw the new pair
        assert first.status_code == 200, first.text
        again = await w.refresh(answer_arrives=True)            # the browser still holds the old token
        assert again.status_code == 200, again.text
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_lost_answer_replay_after_the_window_continues_the_family_realdb(monkeypatch):
    """⭐ the defect: with the successor never used, the old token past the window was 401 TOKEN_REVOKED (the session ended). It is answered with a new pair now."""
    engine, w = await _world(monkeypatch, window_s=2)
    try:
        lost = await w.refresh(answer_arrives=False)
        assert lost.status_code == 200, lost.text
        await asyncio.sleep(3)                                  # really past the 2 s window
        again = await w.refresh(answer_arrives=True)
        assert again.status_code == 200, f"the session ended after a lost answer: {again.status_code} {again.text}"
        # and the session goes on from the new token
        nxt = await w.refresh(answer_arrives=True)
        assert nxt.status_code == 200, nxt.text
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_old_token_after_its_successor_was_used_is_still_refused_realdb(monkeypatch):
    """the theft signal stays: the real holder moved on (used the successor), so the old token past the window is dead"""
    engine, w = await _world(monkeypatch, window_s=2)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        used = await w.refresh(answer_arrives=True, token=successor)       # the successor is USED (rotated)
        assert used.status_code == 200, used.text
        await asyncio.sleep(3)
        replay = await w.refresh(answer_arrives=True, token=old)
        assert replay.status_code == 401, replay.text
        assert replay.json()["error"]["code"] == "TOKEN_REVOKED"
    finally:
        await _close(engine, w)


async def _live_count(w) -> int:
    """how many tokens of the person are alive (not ended, not expired)"""
    from datetime import datetime, timezone
    from sqlalchemy import func, select
    from app.models.user import RefreshToken

    async with w.Session() as s:
        return (await s.execute(
            select(func.count()).select_from(RefreshToken).where(
                RefreshToken.user_id == w.seeded["user_id"], RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > datetime.now(timezone.utc),
            )
        )).scalar_one()


@pytest.mark.anyio
async def test_the_continuation_leaves_exactly_one_live_token_realdb(monkeypatch):
    """⭐ one live successor, always: the old key used twice past the window → the first new pair is spent (not left alive beside the second)"""
    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        assert lost.status_code == 200 and await _live_count(w) == 1
        await asyncio.sleep(2)
        first = await w.refresh(answer_arrives=False, token=old)          # the answer is lost again
        assert first.status_code == 200, first.text
        assert await _live_count(w) == 1, "a fork would leave two live pairs"
        await asyncio.sleep(2)
        second = await w.refresh(answer_arrives=True, token=old)
        assert second.status_code == 200, second.text
        assert await _live_count(w) == 1, "the first continuation's pair must have been spent by the second"
        nxt = await w.refresh(answer_arrives=True)                        # the session goes on from the newest token
        assert nxt.status_code == 200, nxt.text
        assert await _live_count(w) == 1
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_reuse_after_the_successor_was_used_ends_the_whole_family_realdb(monkeypatch):
    """⭐ once the new pair has been USED, the old key shown again is reuse: 401 and the family of that sign-in ends (the newest token too)"""
    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        used = await w.refresh(answer_arrives=True, token=successor)       # the person is on the newer token
        assert used.status_code == 200, used.text
        newest = w.cookie
        assert await _live_count(w) == 1
        await asyncio.sleep(2)
        replay = await w.refresh(answer_arrives=False, token=old)
        assert replay.status_code == 401, replay.text
        assert await _live_count(w) == 0, "the family must be ended"
        after = await w.refresh(answer_arrives=False, token=newest)
        assert after.status_code == 401, after.text
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_reuse_ends_the_family_only_for_a_rotation_end_not_an_explicit_one_realdb(monkeypatch):
    """the narrowing: an old token that an EXPLICIT end (switch · logout · orphan clean-up — `expires_at` lowered) ended is refused as before and does NOT end the live session"""
    from datetime import datetime, timezone
    from sqlalchemy import update as sa_update
    from app.core.security import hash_token
    from app.models.user import RefreshToken
    from app.routers.auth import _explicit_revoke_values

    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        used = await w.refresh(answer_arrives=True, token=successor)
        assert used.status_code == 200, used.text
        async with w.Session() as s:
            await s.execute(sa_update(RefreshToken).where(RefreshToken.token_hash == hash_token(old)).values(**_explicit_revoke_values(datetime.now(timezone.utc))))
            await s.commit()
        await asyncio.sleep(2)
        replay = await w.refresh(answer_arrives=False, token=old)
        assert replay.status_code == 401, replay.text
        assert await _live_count(w) == 1, "an explicit end is not reuse: the live session stays"
        ok = await w.refresh(answer_arrives=True)
        assert ok.status_code == 200, ok.text
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_old_token_after_a_logout_is_still_refused_realdb(monkeypatch):
    """a logout ends the session: the old token of a lost answer is not a way back in (explicit revoke lowers expires_at · the successor is ended)"""
    engine, w = await _world(monkeypatch, window_s=2)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        assert lost.status_code == 200, lost.text
        out = await w.client.post("/api/v2/auth/logout", json={"refresh_token": old})
        assert out.status_code == 200, out.text
        await asyncio.sleep(3)
        replay = await w.refresh(answer_arrives=True, token=old)
        assert replay.status_code == 401, replay.text
        assert replay.json()["error"]["code"] == "TOKEN_REVOKED"
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_a_token_the_continuation_answers_is_counted_against_the_person_realdb(monkeypatch):
    """the per-person count (story 4915 AC6) counts a token the rotation continues like one inside the 180 s window — a replay of it cannot bypass the count"""
    import app.routers.auth as auth_mod

    counted: list[str] = []
    monkeypatch.setattr(auth_mod, "hit_refresh_person_limit", lambda person: counted.append(person) or None)
    engine, w = await _world(monkeypatch, window_s=1)
    try:
        lost = await w.refresh(answer_arrives=False)
        assert lost.status_code == 200, lost.text
        counted.clear()                                          # the first rotation was counted (a live token); what follows is the replay past the window
        await asyncio.sleep(2)
        again = await w.refresh(answer_arrives=True)
        assert again.status_code == 200, again.text
        assert counted == [str(w.seeded["user_id"])], counted
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_an_explicit_end_of_the_old_token_with_a_live_successor_is_not_a_lost_answer_realdb(monkeypatch):
    """a switch ends the old token explicitly (`expires_at` lowered to `revoked_at`) and its successor is alive and unused — that is NOT a lost answer: the old token stays dead"""
    from sqlalchemy import update as sa_update
    from app.core.security import hash_token
    from app.models.user import RefreshToken
    from app.routers.auth import _explicit_revoke_values
    from datetime import datetime, timezone

    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        assert lost.status_code == 200, lost.text
        async with w.Session() as s:                              # the explicit end a switch / password change writes on the OLD token; its successor stays alive
            await s.execute(sa_update(RefreshToken).where(RefreshToken.token_hash == hash_token(old)).values(**_explicit_revoke_values(datetime.now(timezone.utc))))
            await s.commit()
        await asyncio.sleep(2)
        replay = await w.refresh(answer_arrives=True, token=old)
        assert replay.status_code == 401, replay.text                # refused — a switch's end answers «superseded» (the session moved on), never a new pair
        assert replay.json()["error"]["code"] in ("TOKEN_SUPERSEDED", "TOKEN_REVOKED")
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_a_successor_that_has_expired_is_not_continued_realdb(monkeypatch):
    """the successor must still be alive: an expired one is nothing to continue"""
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import update as sa_update
    from app.core.security import hash_token
    from app.models.user import RefreshToken

    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        async with w.Session() as s:
            await s.execute(sa_update(RefreshToken).where(RefreshToken.token_hash == hash_token(successor)).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
            await s.commit()
        await asyncio.sleep(2)
        replay = await w.refresh(answer_arrives=True, token=old)
        assert replay.status_code == 401, replay.text
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_reuse_needs_the_successor_to_have_been_spent_by_a_rotation_not_ended_explicitly_realdb(monkeypatch):
    """the narrowing on the other side: a successor that an EXPLICIT end (orphan clean-up · logout) ended was not «used by the person» — the old key is refused and the family is left alone"""
    from datetime import datetime, timezone
    from sqlalchemy import update as sa_update
    from app.core.security import hash_token
    from app.models.user import RefreshToken
    from app.routers.auth import _explicit_revoke_values

    engine, w = await _world(monkeypatch, window_s=2)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        fork = await w.refresh(answer_arrives=False, token=old)           # inside the window: a fork, alive, same family, nothing points at it
        assert fork.status_code == 200, fork.text
        async with w.Session() as s:
            await s.execute(sa_update(RefreshToken).where(RefreshToken.token_hash == hash_token(successor)).values(**_explicit_revoke_values(datetime.now(timezone.utc))))
            await s.commit()
        assert await _live_count(w) == 1
        await asyncio.sleep(3)
        replay = await w.refresh(answer_arrives=False, token=old)
        assert replay.status_code == 401, replay.text
        assert await _live_count(w) == 1, "the fork must still be alive: no reuse happened"
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_a_successor_ended_explicitly_between_the_read_and_the_spend_is_not_revived_realdb(monkeypatch):
    """the race fallback: the spend finds 0 rows because an EXPLICIT end (a switch · the orphan clean-up) took the successor; a fork from the old token would bring back what that end ended → refused.
    (The read is forced to still see the successor as open — the state the other request leaves a moment before its end commits.)"""
    from datetime import datetime, timezone
    from sqlalchemy import true, update as sa_update
    import app.routers.auth as auth_mod
    from app.core.security import hash_token
    from app.models.user import RefreshToken
    from app.routers.auth import _explicit_revoke_values

    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        async with w.Session() as s:
            await s.execute(sa_update(RefreshToken).where(RefreshToken.token_hash == hash_token(successor)).values(**_explicit_revoke_values(datetime.now(timezone.utc))))
            await s.commit()
        await asyncio.sleep(2)
        monkeypatch.setattr(auth_mod, "_lost_answer_open", lambda now: true())
        replay = await w.refresh(answer_arrives=False, token=old)
        assert replay.status_code == 401, f"an explicitly ended successor came back through the old token: {replay.status_code}"
        assert await _live_count(w) == 0
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_a_successor_spent_by_a_rotation_between_the_read_and_the_spend_is_a_fork_realdb(monkeypatch):
    """the other side of the same fallback: another request spent the successor by a rotation (the person used it) → this request is that race's straggler: a fork, as the 180 s window gives"""
    from sqlalchemy import true
    import app.routers.auth as auth_mod

    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        used = await w.refresh(answer_arrives=True, token=successor)
        assert used.status_code == 200, used.text
        await asyncio.sleep(2)
        monkeypatch.setattr(auth_mod, "_lost_answer_open", lambda now: true())
        monkeypatch.setattr(auth_mod.settings, "auth_refresh_reuse_ends_family", False)
        replay = await w.refresh(answer_arrives=False, token=old)
        assert replay.status_code == 200, replay.text
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_the_family_end_takes_the_exclusive_person_lock_realdb(monkeypatch):
    """the reuse path ends the family under the EXCLUSIVE person lock (a refresh of the live token in flight must have committed before the statement reads) — and after it holds no shared one"""
    import app.routers.auth as auth_mod

    calls: list[bool] = []
    real = auth_mod._lock_person_sessions

    async def _spy(session, user_id, *, exclusive):
        calls.append(exclusive)
        return await real(session, user_id, exclusive=exclusive)

    monkeypatch.setattr(auth_mod, "_lock_person_sessions", _spy)
    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        used = await w.refresh(answer_arrives=True, token=lost.json()["data"]["refresh_token"])
        assert used.status_code == 200
        await asyncio.sleep(2)
        calls.clear()
        replay = await w.refresh(answer_arrives=False, token=old)
        assert replay.status_code == 401
        assert calls == [False, True], calls                       # the issuer's shared lock first, then the exclusive one for the family end
        assert await _live_count(w) == 0
    finally:
        await _close(engine, w)


# ───────────────────────────── two REAL connections (no forced read · no «already finished» ordering) ─────────────────────────────
# The tests above force the interleavings (a patched read, a refresh that finished before the replay began). These two put the other side on a SECOND connection and make Postgres do the waiting:
# a row lock held by the other connection parks the request between its read and its write, so what runs is the real READ COMMITTED re-check, not a story about it.

async def _blocked_by(Session, pid: int, *, timeout_s: float = 20.0) -> None:
    """returns once some backend is waiting for an advisory lock or a ROW held by backend `pid` (a table-level waiter — DDL — is not what these tests wait for); bounded poll of the server's own state, no fixed sleep"""
    from sqlalchemy import text
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_s
    while loop.time() < deadline:
        async with Session() as s:
            n = (await s.execute(text("select count(*) from pg_stat_activity where :pid = any(pg_blocking_pids(pid)) and wait_event in ('advisory', 'transactionid', 'tuple')"), {"pid": pid})).scalar_one()
        if n:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"no request ever waited on backend {pid}: the interleaving this test is about never happened")


async def _drain(*tasks) -> None:
    """cancel what is still running and wait until it is really gone (a request left behind keeps its connection and its locks into the next test)"""
    live = [t for t in tasks if t is not None and not t.done()]
    for t in live:
        t.cancel()
    await asyncio.wait_for(asyncio.gather(*[t for t in tasks if t is not None], return_exceptions=True), 30)


@pytest.mark.anyio
async def test_a_successor_ended_by_another_connection_while_the_spend_waits_is_not_revived_realdb(monkeypatch):
    """«read → (another connection ends the successor explicitly) → spend», for real: connection X holds the successor's row (its explicit end, not yet committed) so the replay's read still sees
    the successor open and its spend UPDATE parks on that row. X commits → Postgres re-checks the spend's WHERE against the ended row → 0 rows → the fallback must REFUSE (an explicit end is not a rotation).
    Undo the fallback's check (auth.py `_successor_was_spent_by_a_rotation`) or the spend's `revoked_at IS NULL` → the old token revives what the end ended → 200 and a live token."""
    from datetime import datetime, timezone
    from sqlalchemy import text, update as sa_update
    from app.core.security import hash_token
    from app.models.user import RefreshToken
    from app.routers.auth import _explicit_revoke_values

    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)
        successor = lost.json()["data"]["refresh_token"]
        await asyncio.sleep(2)                                              # past the window: the replay goes the continuation way, not the straggler fork
        async with w.Session() as x:
            x_pid = (await x.execute(text("select pg_backend_pid()"))).scalar_one()
            await x.execute(sa_update(RefreshToken).where(RefreshToken.token_hash == hash_token(successor)).values(**_explicit_revoke_values(datetime.now(timezone.utc))))
            replay = asyncio.ensure_future(w.refresh(answer_arrives=False, token=old))      # reads the successor (X's end is not visible yet) and parks on the spend
            try:
                await _blocked_by(w.Session, x_pid)
                await x.commit()                                            # the explicit end lands; the parked spend re-checks
            except BaseException:
                await x.rollback()                                          # never leave X's row lock behind: the parked request would wait on it forever
                await _drain(replay)
                raise
        r = await asyncio.wait_for(replay, 30)
        assert r.status_code == 401, f"an explicitly ended successor came back through the old token: {r.status_code} {r.text}"
        assert await _live_count(w) == 0
    finally:
        await _close(engine, w)


@pytest.mark.anyio
async def test_the_family_end_waits_for_a_refresh_in_flight_and_leaves_no_live_token_realdb(monkeypatch):
    """«family end ↔ a refresh in flight», for real: the person's refresh of the live token has rotated it and is parked just before its new row is written (it holds the shared person lock, nothing committed).
    A replay of the family's old token (successor already used → reuse) must end the family AFTER that refresh committed: its new row is then ended too → 0 live tokens.
    Take the exclusive person lock out of the family end → the statement runs beside the refresh, waits on the rotated row, wakes up blind to the row inserted after its snapshot → one live token survives."""
    import app.routers.auth as auth_mod

    engine, w = await _world(monkeypatch, window_s=1)
    try:
        old = w.cookie
        lost = await w.refresh(answer_arrives=False)                        # old → B (the answer is lost)
        used = await w.refresh(answer_arrives=True, token=lost.json()["data"]["refresh_token"])    # B used → C: the cookie now holds C
        assert used.status_code == 200, used.text
        await asyncio.sleep(2)

        real_store = auth_mod._store_refresh_token
        reached, release = asyncio.Event(), asyncio.Event()
        parked_pid: list[int] = []
        armed = {"on": True}

        async def _parked_store(*a, **kw):
            if armed["on"]:
                armed["on"] = False
                from sqlalchemy import text
                parked_pid.append((await a[0].execute(text("select pg_backend_pid()"))).scalar_one())    # this request's own connection: what the replay must end up waiting for
                reached.set()
                await release.wait()                                        # the rotation of C is done in this transaction; the row that follows is not written
            return await real_store(*a, **kw)

        monkeypatch.setattr(auth_mod, "_store_refresh_token", _parked_store)
        victim = asyncio.ensure_future(w.refresh(answer_arrives=False))     # the person refreshes C (cookie)
        replay = None
        try:
            await asyncio.wait_for(reached.wait(), 20)
            replay = asyncio.ensure_future(w.refresh(answer_arrives=False, token=old))      # the old token comes back: reuse → family end
            await _blocked_by(w.Session, parked_pid[0])                     # the replay waits for a lock THE PARKED REFRESH holds (the person lock, or — if the family end ran beside it — the rotated row)
        except BaseException:
            release.set()
            await _drain(victim, replay)
            raise
        release.set()
        try:
            v = await asyncio.wait_for(victim, 30)
            r = await asyncio.wait_for(replay, 30)
        except BaseException:
            await _drain(victim, replay)                                    # whichever one is still running goes with the failure, not into the next test
            raise
        assert v.status_code == 200, v.text
        assert r.status_code == 401, r.text
        assert await _live_count(w) == 0, "the family end ran beside the refresh in flight and missed the row it wrote: a live token survives the end"
    finally:
        await _close(engine, w)
