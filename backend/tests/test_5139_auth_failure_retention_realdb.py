"""story 5139 — the agent API-key failure ledger (`agent_auth_failure`) keeps its rows a number of days and a sweep deletes the older ones, a batch at a time.

prod 12-04 (PO read): 1 143 162 rows · 375 MB with indexes (the biggest table) · 30 543 new rows a day · the oldest from 08-21 · nothing in the code deleted a row; the only two readers look at the LAST 5 MINUTES
(`agent_auth_failure.py` threshold · `command_center.py` attention). The retention is OFF by default (`AUTH_FAILURE_PURGE_DAYS=0`): a deletion cannot be taken back, so a deploy alone deletes nothing on prod.

Real PG: (1) rows older than the days go, `batch` at a time, oldest first, and nothing newer · another organization's old rows go too (the retention is by time) · (2) off = days < 1 or batch < 1: nothing is touched, and a value below one day
can never reach the 5-minute window the readers use · (3) the readers' 5-minute count is the same before and after · (4) THE CONDITION the sweep was asked to meet: what ONE sweep reads does not grow with the table —
EXPLAIN (ANALYZE, BUFFERS) of the statement the function sends, once while a backlog is being taken down and once in the steady state (nothing old): an ordered index scan, no sequential scan; the control on an index-less copy
of the same rows reads the whole table · (5) a row someone else holds is skipped, never waited for · (6) the minute cron route does it, in its own savepoint (a failing sweep takes no other sweep with it), and does nothing while the setting is 0 ·
(7) the two settings come from the environment as `AUTH_FAILURE_PURGE_DAYS` / `AUTH_FAILURE_PURGE_BATCH`.

ISOLATION: the purge deletes by time across the whole table, so the tests that call it directly live TEN YEARS in the past (`_t0()` is the purge's `now` AND the moment their rows are written relative to): the cut is ten years back and only
this test's own rows (cleaned by their `api_key_id` at the end) can ever be eligible — a database that holds other old rows does not change what is deleted or counted. (The cron route test cannot move the clock: it deletes through the real one
and asserts only about its own rows.)
"""
from __future__ import annotations

import json
import uuid

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _session_factory,
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]

INDEX = "ix_agent_auth_failure_occurred_at"
DAY = 86_400


def _t0():
    """the clock these tests live by: TEN YEARS AGO (see the module text)"""
    from datetime import datetime, timedelta, timezone

    return datetime.now(timezone.utc) - timedelta(days=3650)


async def _insert(s, n: int, *, key: str, member: str, t0, org: str | None = None, age_seconds: int) -> None:
    """`n` ledger rows of this test, `age_seconds` + 1..n seconds before `t0`, inserted OLDEST FIRST (the way the table fills: the heap follows time)"""
    from sqlalchemy import text

    await s.execute(text(
        "INSERT INTO agent_auth_failure (id, org_id, api_key_id, member_id, key_prefix, reason, occurred_at) "
        "SELECT gen_random_uuid(), CAST(:o AS uuid), CAST(:k AS uuid), CAST(:m AS uuid), 'sk_live_5139test', 'expired', CAST(:t0 AS timestamptz) - (CAST(:a AS integer) + g) * interval '1 second' "
        "FROM generate_series(:n, 1, -1) g"), {"o": org or str(uuid.uuid4()), "k": key, "m": member, "a": age_seconds, "n": n, "t0": t0})


async def _count(s, key: str, where: str = "true", **params) -> int:
    from sqlalchemy import text

    return (await s.execute(text(f"SELECT count(*) FROM agent_auth_failure WHERE api_key_id = CAST(:k AS uuid) AND {where}"), {"k": key, **params})).scalar_one()


async def _xmin_holders(engine) -> list[tuple]:
    """the OTHER connections of this database that hold the vacuum horizon back — a VACUUM may remove only what is older than the smaller of `backend_xmin` (its snapshot) and `backend_xid` (a transaction id it
    was given by writing something) of EVERY open transaction, so an «idle in transaction» backend with an empty `backend_xmin` can still hold it: (pid, application_name, state, backend_xmin, backend_xid,
    age(backend_xid), transaction age, the first 60 characters of its last query). A VACUUM cannot remove a dead row any of them could still see; when the steady-state read below is big, this says WHO held it."""
    async with engine.connect() as c:
        rows = (await c.exec_driver_sql(
            "SELECT pid, application_name, state, backend_xmin::text, backend_xid::text, age(backend_xid)::text, now() - xact_start, left(query, 60) FROM pg_stat_activity "
            "WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend' "
            "AND (backend_xmin IS NOT NULL OR backend_xid IS NOT NULL OR state LIKE 'idle in transaction%') ORDER BY xact_start")).all()
        await c.rollback()
    return [tuple(str(x) for x in r) for r in rows]


async def _xmin_holders_text(engine):
    """`_xmin_holders` for a failure message: a failing diagnostic must never replace the assertion it is meant to explain"""
    try:
        return await _xmin_holders(engine)
    except Exception as exc:  # noqa: BLE001
        return f"<the holders could not be read: {type(exc).__name__}: {exc}>"


async def _cleanup(Session, key: str) -> None:
    from sqlalchemy import text

    async with Session() as s:
        await s.execute(text("DELETE FROM agent_auth_failure WHERE api_key_id = CAST(:k AS uuid)"), {"k": key})
        await s.commit()


@pytest.mark.anyio
async def test_old_rows_go_a_batch_at_a_time_oldest_first_and_nothing_newer_does():
    from app.services.agent_auth_failure import purge_old_failures

    engine, Session = await _session_factory()
    key, member, t0 = str(uuid.uuid4()), str(uuid.uuid4()), _t0()
    try:
        async with Session() as s:
            await _insert(s, 12, key=key, member=member, t0=t0, age_seconds=10 * DAY)                       # past 7 days
            await _insert(s, 7, key=key, member=member, t0=t0, age_seconds=10 * DAY, org=str(uuid.uuid4()))  # ANOTHER organization's old rows: the retention is by time
            await _insert(s, 5, key=key, member=member, t0=t0, age_seconds=1 * DAY)                          # inside
            await _insert(s, 6, key=key, member=member, t0=t0, age_seconds=0)                                # the readers' 5-minute window
            await s.commit()
            gone = []
            for _ in range(6):
                gone.append(await purge_old_failures(s, days=7, batch=8, now=t0))
                await s.commit()
            assert gone == [8, 8, 3, 0, 0, 0], f"batches of at most 8, then the rest, then nothing: {gone}"
            assert await _count(s, key, "occurred_at < CAST(:t0 AS timestamptz) - interval '7 days'", t0=t0) == 0
            assert await _count(s, key) == 11, "the 5 inside the 7 days and the 6 of the 5-minute window stay"
            # oldest first: with a batch smaller than the backlog the NEWEST of the old rows are the last to go
            await _insert(s, 10, key=key, member=member, t0=t0, age_seconds=20 * DAY)
            await _insert(s, 10, key=key, member=member, t0=t0, age_seconds=9 * DAY)
            await s.commit()
            assert await purge_old_failures(s, days=7, batch=10, now=t0) == 10
            await s.commit()
            assert await _count(s, key, "occurred_at < CAST(:t0 AS timestamptz) - interval '15 days'", t0=t0) == 0
            assert await _count(s, key, "occurred_at < CAST(:t0 AS timestamptz) - interval '7 days'", t0=t0) == 10, "the 20-day-old rows went before the 9-day-old ones"
    finally:
        await _cleanup(Session, key)
        await engine.dispose()


@pytest.mark.anyio
async def test_off_touches_nothing_and_no_value_can_reach_the_five_minute_window():
    from app.services.agent_auth_failure import AUTH_FAILURE_WINDOW_MINUTES, purge_old_failures

    engine, Session = await _session_factory()
    key, member, t0 = str(uuid.uuid4()), str(uuid.uuid4()), _t0()
    try:
        async with Session() as s:
            await _insert(s, 9, key=key, member=member, t0=t0, age_seconds=400 * DAY)
            await _insert(s, 6, key=key, member=member, t0=t0, age_seconds=0)
            await s.commit()
            for days, batch in ((0, 100), (-3, 100), (7, 0), (7, -1)):
                assert await purge_old_failures(s, days=days, batch=batch, now=t0) == 0, (days, batch)
            assert await _count(s, key) == 15
            # one day is the smallest retention: the readers' window is minutes, and that is far inside it
            assert AUTH_FAILURE_WINDOW_MINUTES * 60 < DAY
            assert await purge_old_failures(s, days=1, batch=100, now=t0) == 9
            await s.commit()
            window = await _count(s, key, "member_id = CAST(:m AS uuid) AND occurred_at >= CAST(:t0 AS timestamptz) - make_interval(mins => :w)", m=member, t0=t0, w=AUTH_FAILURE_WINDOW_MINUTES)
            assert window == 6, "the readers' 5-minute count is the same after the purge"
    finally:
        await _cleanup(Session, key)
        await engine.dispose()


def _walk(plan: dict, out: list) -> None:
    out.append(plan)
    for c in plan.get("Plans", []) or []:
        _walk(c, out)


async def _explain_delete(engine, statement: str, parameters, *, table: str = "agent_auth_failure", conn=None):
    """EXPLAIN (ANALYZE, BUFFERS) of the statement the function sent — executed inside a transaction that is rolled back (nothing is deleted) → (seq scans on the table, index names, buffers)"""
    async def run(c):
        raw = (await c.exec_driver_sql(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {statement}", parameters)).scalar_one()
        plan = (json.loads(raw) if isinstance(raw, str) else raw)[0]["Plan"]
        nodes: list = []
        _walk(plan, nodes)
        seq = [n for n in nodes if n["Node Type"] == "Seq Scan" and n.get("Relation Name") == table]
        indexes = {n.get("Index Name") for n in nodes if n.get("Index Name")}
        buffers = sum(plan.get(k, 0) for k in ("Shared Hit Blocks", "Shared Read Blocks", "Local Hit Blocks", "Local Read Blocks"))  # (a temporary table's blocks are «local»)
        return seq, indexes, buffers

    if conn is not None:
        return await run(conn)
    async with engine.connect() as c:
        out = await run(c)
        await c.rollback()
        return out


@pytest.mark.anyio
async def test_a_batch_is_exactly_what_the_subquery_picked_whatever_plan_the_planner_chooses():
    """CI (pytest shard 4) deleted 11 rows for a batch of 8: `id IN (SELECT … LIMIT … FOR UPDATE SKIP LOCKED)` let the planner run the inner side again per outer row. The batch must hold under every join strategy,
    so force the nested-loop shape (no hash / merge join, no materialize) that re-runs an inner side, and many more rows than the batch."""
    from sqlalchemy import text

    from app.services.agent_auth_failure import purge_old_failures

    engine, Session = await _session_factory()
    key, member, t0 = str(uuid.uuid4()), str(uuid.uuid4()), _t0()
    try:
        async with Session() as s:
            await _insert(s, 200, key=key, member=member, t0=t0, age_seconds=10 * DAY)
            await s.commit()
            for flag in ("enable_hashjoin", "enable_mergejoin", "enable_material", "enable_hashagg", "enable_bitmapscan"):
                await s.execute(text(f"SET LOCAL {flag} = off"))
            gone = []
            for _ in range(3):
                gone.append(await purge_old_failures(s, days=7, batch=8, now=t0))
            assert gone == [8, 8, 8], f"every sweep deletes exactly its batch: {gone}"
            await s.commit()
            assert await _count(s, key) == 200 - 24
    finally:
        await _cleanup(Session, key)
        await engine.dispose()


@pytest.mark.timeout(300)
@pytest.mark.anyio
async def test_what_one_sweep_reads_does_not_grow_with_the_table_backlog_and_steady_state():
    from sqlalchemy import event, text

    from app.services.agent_auth_failure import purge_old_failures

    engine, Session = await _session_factory()
    key, member, t0 = str(uuid.uuid4()), str(uuid.uuid4()), _t0()
    batch = 1000
    caught: list = []

    def _grab(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("DELETE FROM AGENT_AUTH_FAILURE"):
            caught.append((statement, parameters))

    event.listen(engine.sync_engine, "before_cursor_execute", _grab)
    try:
        async with Session() as s:
            await _insert(s, 240_000, key=key, member=member, t0=t0, age_seconds=10 * DAY)  # the backlog (prod: 81% of the table was past 7 days)
            await _insert(s, 60_000, key=key, member=member, t0=t0, age_seconds=1 * DAY)    # what stays
            await s.commit()
            await s.execute(text("ANALYZE agent_auth_failure"))
            await s.commit()
            assert await purge_old_failures(s, days=7, batch=batch, now=t0) == batch
            await s.commit()
        backlog_stmt, backlog_params = caught[-1]
        seq, indexes, backlog_buffers = await _explain_delete(engine, backlog_stmt, backlog_params)
        assert not seq, "a sequential scan of the ledger while a backlog is taken down"
        assert INDEX in indexes, f"the sweep must read {INDEX}, read {indexes}"
        # the statement deletes `batch` rows (each costs its index entries): the work is the batch's, not the table's
        assert backlog_buffers < 16 * batch, f"{backlog_buffers} buffers for a batch of {batch}"
        # take the backlog down to nothing, then the steady state: «nothing is old» must cost an index descent, not a table read
        async with Session() as s:
            while await purge_old_failures(s, days=7, batch=10_000, now=t0):
                await s.commit()
            await s.commit()
            assert await _count(s, key, "occurred_at < CAST(:t0 AS timestamptz) - interval '7 days'", t0=t0) == 0
            await s.execute(text("ANALYZE agent_auth_failure"))
            await s.commit()
            assert await purge_old_failures(s, days=7, batch=batch, now=t0) == 0
            await s.commit()
        steady_stmt, steady_params = caught[-1]
        # right after a mass delete, before any VACUUM: the sweep walks the dead index entries the delete left (bounded by the autovacuum trigger — see the reloptions test below), still no table scan
        seq, indexes, unvacuumed_buffers = await _explain_delete(engine, steady_stmt, steady_params)
        assert not seq and INDEX in indexes, f"before vacuum: seq={bool(seq)} indexes={indexes}"
        # the steady state is «autovacuum has run since the last purges»: nothing old, the dead entries are gone
        holders_before = await _xmin_holders_text(engine)  # who could keep the VACUUM from clearing the dead rows (named in the failure text below)
        async with engine.execution_options(isolation_level="AUTOCOMMIT").connect() as vac:
            await vac.exec_driver_sql("VACUUM agent_auth_failure")
        seq, indexes, steady_buffers = await _explain_delete(engine, steady_stmt, steady_params)
        assert not seq and INDEX in indexes, f"steady state: seq={bool(seq)} indexes={indexes}"
        async with Session() as s:
            blocks = (await s.execute(text("SELECT relpages FROM pg_class WHERE relname = 'agent_auth_failure'"))).scalar_one()
        assert steady_buffers <= 12, (
            f"{steady_buffers} buffers for a sweep that finds nothing old — connections holding a snapshot or a transaction just BEFORE the VACUUM: {holders_before}; "
            f"and now: {await _xmin_holders_text(engine)} (pid, application_name, state, backend_xmin, backend_xid, age(backend_xid), transaction age, query)"
        )
        assert blocks > 100, "the table must be big enough for the comparison to mean anything"
        assert steady_buffers * 10 < blocks, f"{steady_buffers} buffers vs a table of {blocks} blocks: the read must be a small part of it"

        # the control: this test's rows WITHOUT the index → the same question reads the table (this is what the minute sweep did to prod's ledger before the index)
        async with engine.connect() as c:
            await c.exec_driver_sql("CREATE TEMP TABLE ctrl_5139 (LIKE agent_auth_failure)")
            await c.exec_driver_sql("INSERT INTO ctrl_5139 SELECT * FROM agent_auth_failure WHERE api_key_id = CAST($1 AS uuid)", (key,))
            await c.exec_driver_sql("ANALYZE ctrl_5139")
            control_stmt = steady_stmt.replace("agent_auth_failure", "ctrl_5139")
            seq, indexes, control_buffers = await _explain_delete(engine, control_stmt, steady_params, table="ctrl_5139", conn=c)
            await c.rollback()
        assert seq, "the control without an index is expected to scan the table — if not, the index is no longer the reason the sweep is cheap"
        assert control_buffers > 5 * max(steady_buffers, 1), f"control {control_buffers} vs {steady_buffers}"
        # (the buffers of the un-vacuumed look are NOT compared with the control's: they are the dead entries a mass delete left, as many as the test deleted without an autovacuum — CI saw 1185 vs 985; what
        # is asserted for that look is «no table scan, the occurred_at index», above, and that the autovacuum trigger bounds the dead entries, in the reloptions test)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _grab)
        await _cleanup(Session, key)
        await engine.dispose()


@pytest.mark.anyio
async def test_a_row_someone_else_holds_is_skipped_never_waited_for():
    """`FOR UPDATE SKIP LOCKED`: the sweep (run inside a request's transaction) must not queue behind a writer that holds one of the old rows — it takes the others and leaves that one for the next minute"""
    from sqlalchemy import select, text

    from app.models.agent_auth_failure import AgentAuthFailure
    from app.services.agent_auth_failure import purge_old_failures

    engine, Session = await _session_factory()
    key, member, t0 = str(uuid.uuid4()), str(uuid.uuid4()), _t0()
    try:
        async with Session() as s:
            await _insert(s, 6, key=key, member=member, t0=t0, age_seconds=10 * DAY)
            await s.commit()
        async with Session() as holder, Session() as sweeper:
            held = (await holder.execute(select(AgentAuthFailure.id).where(AgentAuthFailure.api_key_id == uuid.UUID(key)).order_by(AgentAuthFailure.occurred_at).limit(1).with_for_update())).scalar_one()
            await sweeper.execute(text("SET LOCAL lock_timeout = '2s'"))  # a sweep that WAITS fails here instead of hanging the test
            assert await purge_old_failures(sweeper, days=7, batch=100, now=t0) == 5
            await sweeper.commit()
            left = (await sweeper.execute(select(AgentAuthFailure.id).where(AgentAuthFailure.api_key_id == uuid.UUID(key)))).scalars().all()
            assert left == [held], "the held row stays for the next sweep, the other five went"
            await holder.rollback()
    finally:
        await _cleanup(Session, key)
        await engine.dispose()


def test_the_retention_is_off_by_default_and_the_model_carries_the_index():
    """a deploy alone must delete nothing on prod (the default is 0 = off), and the model names the index the migration creates (a model without it would let a later autogenerate drop it)"""
    from app.core.config import Settings
    from app.models.agent_auth_failure import AgentAuthFailure

    assert Settings.model_fields["auth_failure_purge_days"].default == 0
    assert Settings.model_fields["auth_failure_purge_batch"].default == 5_000
    assert INDEX in {i.name for i in AgentAuthFailure.__table__.indexes}


def test_the_two_settings_come_from_the_environment_under_these_names(monkeypatch):
    """the person who turns the retention on does it with an environment variable: a misspelt alias or a broken conversion would leave prod's retention off while every other test passes"""
    from app.core.config import Settings

    monkeypatch.setenv("AUTH_FAILURE_PURGE_DAYS", "7")
    monkeypatch.setenv("AUTH_FAILURE_PURGE_BATCH", "2500")
    s = Settings()
    assert (s.auth_failure_purge_days, s.auth_failure_purge_batch) == (7, 2500)
    monkeypatch.delenv("AUTH_FAILURE_PURGE_DAYS")
    monkeypatch.delenv("AUTH_FAILURE_PURGE_BATCH")
    d = Settings()
    assert (d.auth_failure_purge_days, d.auth_failure_purge_batch) == (0, 5_000), "unset = off"


@pytest.mark.anyio
async def test_autovacuum_looks_at_the_ledger_early_so_the_sweeps_dead_index_entries_stay_few():
    from sqlalchemy import text

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            opts = (await s.execute(text("SELECT reloptions FROM pg_class WHERE relname = 'agent_auth_failure'"))).scalar_one()
        assert opts is not None and "autovacuum_vacuum_scale_factor=0.02" in opts and "autovacuum_vacuum_threshold=1000" in opts, opts
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_minute_cron_route_does_the_sweep_and_does_nothing_while_the_setting_is_off(monkeypatch):
    from datetime import datetime, timezone

    from httpx import ASGITransport, AsyncClient

    from app.core.config import settings
    from app.main import app
    from app.routers import cron as cron_mod

    monkeypatch.setattr(cron_mod, "CRON_SECRET", "test-cron-secret")
    engine, Session = await _session_factory()
    key, member = str(uuid.uuid4()), str(uuid.uuid4())

    async def sweep() -> dict:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as cron:
            r = await cron.post("/api/v2/internal/cron/changes-purge", headers={"Authorization": "Bearer test-cron-secret"})
        assert r.status_code == 200, r.text
        return r.json()["data"]

    now = datetime.now(timezone.utc)  # (the route uses the real clock: this test writes its rows relative to it and asserts only about them)
    try:
        async with Session() as s:
            await _insert(s, 30, key=key, member=member, t0=now, age_seconds=10 * DAY)
            await _insert(s, 4, key=key, member=member, t0=now, age_seconds=0)
            await s.commit()
        monkeypatch.setattr(settings, "auth_failure_purge_days", 0)
        assert (await sweep())["auth_failures_purged"] == 0
        async with Session() as s:
            assert await _count(s, key) == 34, "off (the default): a deploy alone deletes nothing"
        monkeypatch.setattr(settings, "auth_failure_purge_days", 7)
        monkeypatch.setattr(settings, "auth_failure_purge_batch", 20)
        first = (await sweep())["auth_failures_purged"]
        assert first == 20, "a full batch (this test's 30 old rows are more than 20, whatever else the database holds)"
        for _ in range(20):  # the rest of this test's old rows go in a few more sweeps, never more than a batch at a time
            more = (await sweep())["auth_failures_purged"]
            assert 0 <= more <= 20
            async with Session() as s:
                if await _count(s, key, "occurred_at < now() - interval '7 days'") == 0:
                    break
        async with Session() as s:
            assert await _count(s, key, "occurred_at < now() - interval '7 days'") == 0
            assert await _count(s, key) == 4, "the rows inside the retention stay"
    finally:
        await _cleanup(Session, key)
        await engine.dispose()


@pytest.mark.anyio
async def test_a_failing_ledger_sweep_takes_no_other_sweep_with_it(monkeypatch):
    """the step has its own savepoint and try: when its statement fails IN THE DATABASE the transaction of the request is still healthy — the route answers 200, the request's own commit (get_db's teardown) does not raise, and the
    sweeps that ran before it keep their work. Without the savepoint the failed statement leaves the transaction aborted and that commit fails."""
    from httpx import ASGITransport, AsyncClient

    from app.main import app
    from app.routers import cron as cron_mod
    from app.services import agent_auth_failure as svc

    monkeypatch.setattr(cron_mod, "CRON_SECRET", "test-cron-secret")

    async def boom(session, **k):
        from sqlalchemy import text

        await session.execute(text("SELECT 1/0"))  # a DATABASE error: it aborts the request's transaction unless the step runs in its own savepoint

    monkeypatch.setattr(svc, "purge_old_failures", boom)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as cron:
        r = await cron.post("/api/v2/internal/cron/changes-purge", headers={"Authorization": "Bearer test-cron-secret"})
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["auth_failures_purged"] is None, "the failed step says nothing was done"
    assert "record_tombstones_purged" in data and "cards_ended" in data, "the sweeps around it answered"
