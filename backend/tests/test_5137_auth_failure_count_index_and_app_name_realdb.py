"""story 5137 — the rows of the restart stampede: (1) the failure ledger's windowed COUNT in `record_auth_failure` and (2) the name the VM backend's connections carry.

prod 12-04 (PO read): the ledger holds 1,139,559 rows (no way to delete) and a wrong-key agent adds one every ~3 s. The count ran WITHOUT `org_id`, the leading column of the table's only index
(org_id, member_id, occurred_at) → a sequential scan of the whole table per failed call (26–48 ms alone · 0.88 s when 30 came at once on a scratch copy of that size · the pool full for seconds).
The organization is known at that point (`_classify`), so the count now carries it: the same answer, read through the index.

Real PG: (a) the count statement `record_auth_failure` sends is explained with its own parameters — it reads the index, not the table · (b) the discriminating control: the OLD statement (kept here as text)
is a sequential scan of the same table → (a) would fail without the fix · (c) the answer is the same (the threshold fires on the 5th failure of the key's member, not before; another member's
failures in the same organization do not count) · (d) a key whose organization could not be told still counts by member alone.
No Postgres: the application_name the VM backend sets (no K_SERVICE · no K_REVISION there; the image's APP_COMMIT_SHA names the build).
"""
from __future__ import annotations

import hashlib
import json
import os
import uuid

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _seed,
    _session_factory,
    anyio_backend,  # noqa: F401
)

NOISE_ROWS = 120_000  # enough for the planner to prefer the table scan for the old statement (control below); the seeding itself must stay well inside the 30 s test limit
INDEX = "ix_agent_auth_failure_org_member_occurred"
OLD_COUNT = "SELECT count(*) FROM agent_auth_failure WHERE member_id = $1::UUID AND occurred_at >= $2"

needs_pg = pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")


# ───────────────────────── application_name (no database) ─────────────────────────

SHA = "0123456789abcdef0123456789abcdef01234567"


def _clear(monkeypatch):
    for name in ("K_SERVICE", "K_REVISION", "APP_COMMIT_SHA"):
        monkeypatch.delenv(name, raising=False)


def test_the_vm_backend_is_named_by_its_commit_not_local_dev(monkeypatch):
    from app.core.database import db_application_name

    _clear(monkeypatch)
    monkeypatch.setenv("APP_COMMIT_SHA", SHA)
    assert db_application_name() == "backend:" + SHA[:12]
    assert db_application_name("worker") == "backend:" + SHA[:12] + ":worker"


def test_cloud_run_names_still_win_over_the_commit(monkeypatch):
    from app.core.database import db_application_name

    _clear(monkeypatch)
    monkeypatch.setenv("APP_COMMIT_SHA", SHA)
    monkeypatch.setenv("K_SERVICE", "svc")
    monkeypatch.setenv("K_REVISION", "svc-0001")
    assert db_application_name() == "svc:svc-0001"
    monkeypatch.delenv("K_REVISION")
    assert db_application_name() == "svc:" + SHA[:12], "a service name alone keeps the commit as the revision"


def test_no_variable_or_a_malformed_commit_stays_local_dev(monkeypatch):
    from app.core.database import db_application_name

    _clear(monkeypatch)
    assert db_application_name() == "local:dev"
    for bad in ("unknown", "", "zzzzzzzzzzzz", "abc", "a" * 41, "ABCDEF1234567", "abc def1234"):
        monkeypatch.setenv("APP_COMMIT_SHA", bad)
        assert db_application_name() == "local:dev", f"{bad!r} is not a commit — never put it into a connection name"


def test_a_long_name_with_a_commit_keeps_the_suffix_and_the_limit(monkeypatch):
    from app.core.database import db_application_name

    _clear(monkeypatch)
    monkeypatch.setenv("APP_COMMIT_SHA", SHA)
    monkeypatch.setenv("K_SERVICE", "s" * 70)
    name = db_application_name("listen")
    assert len(name) <= 63 and name.endswith(":listen")


# ───────────────────────── the ledger count (real PG) ─────────────────────────

def _walk(plan: dict, out: list) -> None:
    out.append(plan)
    for child in plan.get("Plans", []) or []:
        _walk(child, out)


async def _world(Session, noise: int):
    """one organization with an agent and an expired key, and `noise` rows of other organizations/members in the ledger (the prod table's shape: thousands of members, one org's rows are a sliver)"""
    from sqlalchemy import text

    async with Session() as s:
        d = await _seed(s)
        d["noise_key"] = str(uuid.uuid4())  # api_key_id of every ledger row THIS test seeds as other people's: the cleanup deletes by it (a run of its own — never another run's rows, never the whole table)
        prefix = "sk_live_" + hashlib.md5(uuid.uuid4().bytes).hexdigest()[:8]
        await s.execute(text(
            "INSERT INTO agent_api_keys (id, team_member_id, member_id, key_prefix, key_hash, scope, expires_at) VALUES "
            "(gen_random_uuid(), CAST(:m AS uuid), CAST(:m AS uuid), :p, :h, ARRAY['core'], now() - interval '3 days')"),
            {"m": str(d["agent_id"]), "p": prefix, "h": hashlib.sha256(prefix.encode()).hexdigest()})
        if noise:
            await s.execute(text(
                "INSERT INTO agent_auth_failure (id, org_id, api_key_id, member_id, key_prefix, reason, occurred_at) "
                "SELECT gen_random_uuid(), gen_random_uuid(), CAST(:k AS uuid), gen_random_uuid(), 'sk_live_' || substr(md5(g::text), 1, 8), 'expired', now() - interval '1 day' - (g * interval '3 seconds') "
                "FROM generate_series(1, :n) g"), {"n": noise, "k": d["noise_key"]})
        await s.commit()
        await s.execute(text("ANALYZE agent_auth_failure"))
        await s.commit()
    return d, prefix


def _raw_key(prefix: str) -> str:
    return prefix + "z" * 8 + "y" * 16


async def _cleanup(Session, d) -> None:
    from sqlalchemy import text

    async with Session() as s:
        await s.execute(text("DELETE FROM agent_auth_failure WHERE api_key_id = CAST(:k AS uuid) OR member_id = CAST(:m AS uuid) OR org_id = CAST(:o AS uuid)"), {"k": d["noise_key"], "m": str(d["agent_id"]), "o": str(d["org_id"])})
        await s.execute(text("DELETE FROM agent_api_keys WHERE member_id = CAST(:m AS uuid)"), {"m": str(d["agent_id"])})
        await s.commit()


async def _record_and_catch_count(Session, engine, raw_key: str):
    """call the real `record_auth_failure` (its own session from `app.core.database.async_session_factory`, pointed at the test database) and return the (statement, parameters) of the COUNT it sent"""
    import app.core.database as dbmod
    from sqlalchemy import event

    from app.services.agent_auth_failure import record_auth_failure

    caught: list = []

    def _grab(conn, cursor, statement, parameters, context, executemany):
        if "count(" in statement.lower() and "agent_auth_failure" in statement:
            caught.append((statement, parameters))

    original = dbmod.async_session_factory
    dbmod.async_session_factory = Session
    event.listen(engine.sync_engine, "before_cursor_execute", _grab)
    try:
        await record_auth_failure(raw_key)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _grab)
        dbmod.async_session_factory = original
    return caught


async def _explain(engine, statement, parameters):
    async with engine.connect() as conn:
        raw = (await conn.exec_driver_sql(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {statement}", parameters)).scalar_one()
    plan = (json.loads(raw) if isinstance(raw, str) else raw)[0]["Plan"]
    nodes: list = []
    _walk(plan, nodes)
    on_table = [n for n in nodes if n.get("Relation Name") == "agent_auth_failure"]
    seq = [n for n in on_table if n["Node Type"] == "Seq Scan"]
    indexes = {n.get("Index Name") for n in nodes if n.get("Index Name")}
    buffers = plan.get("Shared Hit Blocks", 0) + plan.get("Shared Read Blocks", 0)
    return seq, indexes, buffers


@needs_pg
@pytest.mark.timeout(120)
@pytest.mark.anyio
async def test_the_count_a_failed_call_sends_reads_the_index_not_the_table():
    engine, Session = await _session_factory()
    d = None
    try:
        d, prefix = await _world(Session, NOISE_ROWS)
        caught = await _record_and_catch_count(Session, engine, _raw_key(prefix))
        assert len(caught) == 1, f"record_auth_failure must send exactly one count statement, sent {len(caught)}"
        statement, parameters = caught[0]
        assert "org_id" in statement.split("WHERE", 1)[1], "the count carries the organization (the leading column of the index)"
        seq, indexes, buffers = await _explain(engine, statement, parameters)
        assert not seq, f"a sequential scan of the {NOISE_ROWS}-row ledger"
        assert INDEX in indexes, f"the count must read {INDEX}, read {indexes}"
        assert buffers < 100, f"{buffers} buffers touched for a count of one member's last five minutes"
    finally:
        if d:
            await _cleanup(Session, d)
        await engine.dispose()


@needs_pg
@pytest.mark.timeout(120)
@pytest.mark.anyio
async def test_the_old_count_without_the_organization_reads_the_whole_table_so_the_test_above_discriminates():
    """the control: the OLD statement on a copy of the ledger that has only the indexes the table had when 6221 shipped (all of them lead with org_id, or are the key). Story 5139 later added an index on
    `occurred_at` alone — on the real table the old statement would now find the last five minutes through it — so the control copies the table WITHOUT that index (a temporary table: nothing shared is touched)."""
    from datetime import datetime, timedelta, timezone

    engine, Session = await _session_factory()
    d = None
    try:
        d, prefix = await _world(Session, NOISE_ROWS)
        async with engine.connect() as c:
            await c.exec_driver_sql("CREATE TEMP TABLE ctrl_5137 (LIKE agent_auth_failure INCLUDING INDEXES)")
            names = [r[0] for r in (await c.exec_driver_sql("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'ctrl_5137'")).all()
                     if r[1].rstrip().endswith("(occurred_at)")]
            for n in names:
                await c.exec_driver_sql(f'DROP INDEX "{n}"')
            await c.exec_driver_sql("INSERT INTO ctrl_5137 SELECT * FROM agent_auth_failure WHERE api_key_id = CAST($1 AS uuid) OR member_id = CAST($2 AS uuid)", (d["noise_key"], str(d["agent_id"])))  # (this test's own rows only)
            await c.exec_driver_sql("ANALYZE ctrl_5137")
            stmt = OLD_COUNT.replace("agent_auth_failure", "ctrl_5137")
            raw = (await c.exec_driver_sql(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {stmt}", (d["agent_id"], datetime.now(timezone.utc) - timedelta(minutes=5)))).scalar_one()
            plan = (json.loads(raw) if isinstance(raw, str) else raw)[0]["Plan"]
            nodes: list = []
            _walk(plan, nodes)
            seq = [n for n in nodes if n["Node Type"] == "Seq Scan" and n.get("Relation Name") == "ctrl_5137"]
            buffers = sum(plan.get(k, 0) for k in ("Shared Hit Blocks", "Shared Read Blocks", "Local Hit Blocks", "Local Read Blocks"))  # (a temporary table's blocks are «local»)
            await c.rollback()
        assert seq, "the old statement is expected to scan the table — if the planner now uses an index for it, the fix this story shipped is no longer the reason the new count is cheap"
        assert buffers > 500, f"only {buffers} buffers: the table is too small for this control to mean anything"
    finally:
        if d:
            await _cleanup(Session, d)
        await engine.dispose()


@needs_pg
@pytest.mark.anyio
async def test_the_answer_is_the_same_the_fifth_failure_of_the_member_fires_and_another_members_do_not_count(monkeypatch):
    from sqlalchemy import text

    import app.core.database as dbmod
    from app.services import agent_anchor_sync
    from app.services.agent_auth_failure import AUTH_FAILURE_THRESHOLD, record_auth_failure

    fired: list = []

    async def _spy(session, member_id, agent_status=None, **kw):
        fired.append((member_id, agent_status))

    monkeypatch.setattr(agent_anchor_sync, "sync_agent_profile_presence", _spy)
    engine, Session = await _session_factory()
    d = None
    original = dbmod.async_session_factory
    try:
        d, prefix = await _world(Session, 0)
        async with Session() as s:
            other_member = await _seed(s)
            # five failures of ANOTHER member of ANOTHER organization in the window: not this key's
            await s.execute(text(
                "INSERT INTO agent_auth_failure (id, org_id, api_key_id, member_id, key_prefix, reason, occurred_at) "
                "SELECT gen_random_uuid(), CAST(:o AS uuid), CAST(:k AS uuid), CAST(:m AS uuid), 'sk_live_00000000', 'expired', now() - (g * interval '10 seconds') FROM generate_series(1, 5) g"),
                {"o": str(other_member["org_id"]), "m": str(other_member["agent_id"]), "k": d["noise_key"]})
            await s.commit()
        dbmod.async_session_factory = Session
        for i in range(AUTH_FAILURE_THRESHOLD - 1):
            await record_auth_failure(_raw_key(prefix))
            assert fired == [], f"failure {i + 1} of {AUTH_FAILURE_THRESHOLD}: the threshold must not fire early"
        await record_auth_failure(_raw_key(prefix))
        assert fired == [(d["agent_id"], "auth_failed")], "the failure that reaches the threshold fires, once"
        async with Session() as s:
            rows = (await s.execute(text("SELECT org_id, reason FROM agent_auth_failure WHERE member_id = CAST(:m AS uuid)"), {"m": str(d["agent_id"])})).all()
        assert len(rows) == AUTH_FAILURE_THRESHOLD and {r.reason for r in rows} == {"expired"} and {r.org_id for r in rows} == {d["org_id"]}
    finally:
        dbmod.async_session_factory = original
        if d:
            await _cleanup(Session, d)
        await engine.dispose()


@needs_pg
@pytest.mark.anyio
async def test_a_key_whose_organization_is_unknown_is_still_counted_by_member(monkeypatch):
    """`_classify` can return org_id None for a key with a member; the count then has no organization to add and keeps the member-only form (the statement still runs and the threshold still counts)"""
    import app.core.database as dbmod
    from app.services import agent_auth_failure as mod

    engine, Session = await _session_factory()
    d = None
    original = dbmod.async_session_factory
    try:
        d, prefix = await _world(Session, 0)
        member = d["agent_id"]

        async def _no_org(session, prefix_, now):
            return "expired", None, uuid.uuid4(), member

        monkeypatch.setattr(mod, "_classify", _no_org)
        caught = await _record_and_catch_count(Session, engine, _raw_key(prefix))
        assert len(caught) == 1
        assert "org_id" not in caught[0][0].split("WHERE", 1)[1], "no organization known: no organization condition (and no `= NULL`, which would count nothing)"
    finally:
        dbmod.async_session_factory = original
        if d:
            await _cleanup(Session, d)
        await engine.dispose()
