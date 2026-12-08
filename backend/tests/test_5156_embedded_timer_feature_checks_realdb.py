"""story 5156 — the checks of the 13 jobs, as the REAL statements on a real Postgres.

Every case runs in ONE transaction that is rolled back at the end (the shared test database may hold rows of other tests — «nothing there» is made inside the transaction, and a
row seeded here is seen by the same session): the check answers «skip» when the table holds nothing the feature works on, and «run» for the row seeded here.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from app.services import embedded_timers as et
from tests.test_4676_setup_key_one_receiver_realdb import _REAL_DB_URL

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _check(name: str):
    return next(j for j in et.LOCAL_JOBS if j.route == name).precondition


async def _org(db) -> uuid.UUID:
    oid = uuid.uuid4()
    await db.execute(text("INSERT INTO organizations (id, name, slug) VALUES (:i, 't5156', :s)"), {"i": oid, "s": f"t5156-{uuid.uuid4().hex[:8]}"})
    return oid


async def test_the_phone_relay_checks_see_a_computer_setup_row(monkeypatch) -> None:
    from app.core.config import settings
    from app.core.database import async_session_factory

    monkeypatch.setattr(settings, "auth_failure_purge_days", 0)
    async with async_session_factory() as db:
        try:
            await db.execute(text("DELETE FROM desktop_setups"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed — (cascades to the device tokens and what hangs off a setup — rolled back below)
            await db.execute(text("DELETE FROM desktop_changes_audit"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed
            await db.execute(text("DELETE FROM session_records"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed
            assert "not in use" in await _check("clock-edit-scrub")(db)
            assert "nothing for changes-purge" in await _check("changes-purge")(db)
            await db.execute(
                text("INSERT INTO desktop_setups (id, code_hash, code_challenge, device_name, expires_at, revoked_at) VALUES (:i, 'h', 'c', 't5156', now() + interval '1 hour', now())"),
                {"i": uuid.uuid4()},
            )
            for name in ("clock-edit-scrub", "changes-purge"):
                assert await _check(name)(db) is None  # a REVOKED setup counts: what the device left behind is swept after it goes
        finally:
            await db.rollback()


async def test_account_purge_sees_a_deleted_account_not_yet_anonymized() -> None:
    from app.core.database import async_session_factory

    check = _check("account-purge")
    async with async_session_factory() as db:
        try:
            await db.execute(text("UPDATE users SET anonymized_at = now() WHERE deleted_at IS NOT NULL AND anonymized_at IS NULL"))
            assert "no deleted account" in await check(db)
            uid = uuid.uuid4()
            await db.execute(
                text("INSERT INTO users (id, email, hashed_password, email_verified, deleted_at) VALUES (:i, :e, 'x', true, now() - interval '1 day')"),
                {"i": uid, "e": f"t5156-{uid.hex[:10]}@example.com"},
            )
            assert await check(db) is None
            await db.execute(text("UPDATE users SET anonymized_at = now() WHERE id = :i"), {"i": uid})
            assert "no deleted account" in await check(db)  # anonymized → nothing waits
        finally:
            await db.rollback()


async def test_outcomes_check_sees_a_due_pending_target(monkeypatch) -> None:
    """the real statements: an `internal_ops` epic due now (no GA4 needed) · a `ga4` sprint/story/epic due now (GA4 credentials needed) · a manual epic and a future one do not count"""
    from app.core.database import async_session_factory
    from app.services import ga4_client

    check = _check("score-ga4-outcomes")
    past, future = datetime.now(timezone.utc) - timedelta(hours=1), datetime.now(timezone.utc) + timedelta(days=3)
    md = lambda src: '{"source": "%s"}' % src  # noqa: E731
    async with async_session_factory() as db:
        try:
            for t in ("sprints", "stories", "goals"):
                await db.execute(text(f"UPDATE {t} SET outcome_status = 'n_a' WHERE outcome_status = 'pending'"))
            org = await _org(db)
            proj = uuid.uuid4()
            await db.execute(text("INSERT INTO projects (id, org_id, name) VALUES (:i, :o, 'p5156')"), {"i": proj, "o": org})

            async def seed(table: str, src: str, when, *, result: str | None = None) -> None:
                extra_col, extra_val = (", status", ", 'active'") if table == "goals" else ("", "")  # the epic table's default status is not one its own check accepts
                await db.execute(
                    text(
                        f"INSERT INTO {table} (id, org_id, project_id, title, metric_definition, measure_after, outcome_status, outcome_result{extra_col}) "
                        f"VALUES (:i, :o, :p, 't', CAST(:md AS jsonb), :w, 'pending', CAST(:r AS jsonb){extra_val})"
                    ),
                    {"i": uuid.uuid4(), "o": org, "p": proj, "md": md(src), "w": when, "r": result},
                )

            monkeypatch.setattr(ga4_client, "has_credentials", lambda: False)
            assert "no due internal-ops epic" in await check(db)
            await seed("goals", "internal_ops", future)
            assert "no due internal-ops epic" in await check(db)              # not due yet
            await seed("goals", "internal_ops", past, result='{"source": "manual"}')
            assert "no due internal-ops epic" in await check(db)              # a person already judged it
            await seed("goals", "internal_ops", past)
            assert await check(db) is None                                    # due · no outside call needed
            await db.execute(text("UPDATE goals SET outcome_status = 'n_a' WHERE org_id = :o"), {"o": org})
            assert "no due internal-ops epic" in await check(db)
            monkeypatch.setattr(ga4_client, "has_credentials", lambda: True)
            assert "no due outcome" in await check(db)
            await seed("sprints", "ga4", past)
            assert await check(db) is None
            await db.execute(text("UPDATE sprints SET outcome_status = 'n_a' WHERE org_id = :o"), {"o": org})
            await seed("stories", "ga4", past)
            assert await check(db) is None
            await db.execute(text("UPDATE stories SET deleted_at = now() WHERE org_id = :o"), {"o": org})
            assert "no due outcome" in await check(db)                        # a deleted story is not scored
            await seed("goals", "ga4", past)
            assert await check(db) is None
        finally:
            await db.rollback()


async def test_the_daily_billing_pass_check_sees_a_subscription_row(monkeypatch) -> None:
    """the same assertions whatever the shared database holds: the three tables are shadowed by EMPTY temporary tables of the same names inside this transaction (the ledger is append-only — a
    trigger refuses DELETE — and other tests leave rows), so «nothing there» is always made, never assumed"""
    from app.core.config import settings
    from app.core.database import async_session_factory

    monkeypatch.setattr(settings, "toss_payments_secret_key", "")
    check = _check("toss-billing-maintenance")
    async with async_session_factory() as db:
        try:
            for t in ("billing_ledger_entries", "billing_orders", "org_subscriptions"):
                await db.execute(text(f"CREATE TEMP TABLE {t} (LIKE public.{t} INCLUDING DEFAULTS) ON COMMIT DROP"))
            assert "no Toss secret key and no" in await check(db)
            await db.execute(text("INSERT INTO org_subscriptions (id, org_id, status) VALUES (:i, :o, 'active')"), {"i": uuid.uuid4(), "o": uuid.uuid4()})
            assert await check(db) is None
        finally:
            await db.rollback()


_LAP_OFF = ("au-usage-warn", "storage-usage-warn", "billing-payment-attempts", "toss-daily-reconciliation", "onboarding-reminder-sweep")
_LAP_ON = ("billing-payment-attempts", "toss-daily-reconciliation")


async def _last_run(name: str):
    from app.core.database import async_session_factory

    async with async_session_factory() as db:
        return tuple((await db.execute(text("SELECT count(*), max(last_run_at) FROM embedded_timer_runs WHERE job_name = :n"), {"n": name})).one())


@pytest.mark.parametrize("name", _LAP_OFF)
async def test_a_lap_with_the_feature_off_adds_no_last_run_row_and_calls_nothing(monkeypatch, name) -> None:
    """the REAL lap on the real database, the same assertion in every state: rows of `embedded_timer_runs` for the job before = after, and the cron is never called (feature off ← settings, not rows)"""
    from app.core.config import settings
    import app.services.email as em

    monkeypatch.setattr(settings, "license_consent", "")
    monkeypatch.setattr(settings, "toss_payments_secret_key", "")
    monkeypatch.setattr(em, "provider_configured", lambda: False)
    job = next(j for j in et.LOCAL_JOBS if j.route == name)
    calls: list = []

    async def call(app, j):
        calls.append(j.route)
        return 200

    before = await _last_run(name)
    assert await et._lap(None, job, call=call) == "skipped"
    assert calls == [] and await _last_run(name) == before


@pytest.mark.parametrize("name", _LAP_ON)
async def test_a_lap_with_the_feature_on_calls_once_and_writes_the_last_run(monkeypatch, name) -> None:
    """the other side of the same lap: the Toss key makes the check pass → one call and the last run is written (and put back as it was)"""
    from app.core.config import settings
    from app.core.database import async_session_factory

    monkeypatch.setattr(settings, "toss_payments_secret_key", "k")
    job = next(j for j in et.LOCAL_JOBS if j.route == name)
    calls: list = []

    async def call(app, j):
        calls.append(j.route)
        return 200

    before = await _last_run(name)
    try:
        assert await et._lap(None, job, call=call) == "ran"
        after = await _last_run(name)
        assert calls == [name] and after[0] == 1 and (before[1] is None or after[1] > before[1])
    finally:
        if before[0] == 0:
            async with async_session_factory() as db:
                await db.execute(text("DELETE FROM embedded_timer_runs WHERE job_name = :n"), {"n": name})
                await db.commit()


async def test_plan_limit_checks_see_an_active_subscription(monkeypatch) -> None:
    from app.core.config import settings
    from app.core.database import async_session_factory

    monkeypatch.setattr(settings, "license_consent", "agreed")
    async with async_session_factory() as db:
        try:
            await db.execute(text("UPDATE org_subscriptions SET status = 'canceled' WHERE status = 'active'"))
            for name in ("au-usage-warn", "storage-usage-warn"):
                assert "no active subscription" in await _check(name)(db)
            org = await _org(db)
            await db.execute(text("INSERT INTO org_subscriptions (org_id, status) VALUES (:o, 'active')"), {"o": org})
            for name in ("au-usage-warn", "storage-usage-warn"):
                assert await _check(name)(db) is None
        finally:
            await db.rollback()


async def test_the_abandoned_setup_candidate_is_the_sweeps_own_condition() -> None:
    from app.core.database import async_session_factory
    from app.services.onboarding_funnel import has_abandon_candidates

    agent = uuid.uuid4()
    async with async_session_factory() as db:
        try:
            await db.execute(text("DELETE FROM onboarding_events"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed
            assert await has_abandon_candidates(db) is False
            await db.execute(
                text("INSERT INTO onboarding_events (event, agent_id, server_ts) VALUES ('config_generated', :a, now() - interval '3 hours')"), {"a": agent},
            )
            assert await has_abandon_candidates(db) is True
            assert await has_abandon_candidates(db, older_than_minutes=60 * 24) is False  # not old enough yet
            await db.execute(text("INSERT INTO onboarding_events (event, agent_id, server_ts) VALUES ('verified', :a, now())"), {"a": agent})
            assert await has_abandon_candidates(db) is False  # a terminal event ends it — never counted twice
        finally:
            await db.rollback()


async def test_the_reminder_window_is_the_candidate_queries_own_condition() -> None:
    from app.core.database import async_session_factory
    from app.services.onboarding_activation import has_reminder_window_users

    async with async_session_factory() as db:
        try:
            await db.execute(text("UPDATE users SET onboarding_reminder_sent_at = now() WHERE onboarding_reminder_sent_at IS NULL"))
            assert await has_reminder_window_users(db) is False
            uid = uuid.uuid4()
            await db.execute(
                text("INSERT INTO users (id, email, hashed_password, email_verified, created_at) VALUES (:i, :e, 'x', true, now() - interval '30 hours')"),
                {"i": uid, "e": f"t5156-{uid.hex[:10]}@example.com"},
            )
            assert await has_reminder_window_users(db) is True
            await db.execute(text("UPDATE users SET marketing_email_opt_out = true WHERE id = :i"), {"i": uid})
            assert await has_reminder_window_users(db) is False  # opted out → not in the window
        finally:
            await db.rollback()


async def test_changes_purge_sees_an_audit_line_that_has_no_setup(monkeypatch) -> None:
    """`desktop_changes_audit` has no setup key: with no computer set up at all, a line there still makes the purge run"""
    from app.core.config import settings
    from app.core.database import async_session_factory

    monkeypatch.setattr(settings, "auth_failure_purge_days", 0)
    async with async_session_factory() as db:
        try:
            await db.execute(text("DELETE FROM desktop_setups"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed
            await db.execute(text("DELETE FROM desktop_changes_audit"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed
            await db.execute(text("DELETE FROM session_records"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed
            assert "nothing for changes-purge" in await _check("changes-purge")(db)
            org = await _org(db)
            await db.execute(
                text("INSERT INTO desktop_changes_audit (id, org_id, viewer_id, setup_id, command_id, file_count) VALUES (:i, :o, :v, :s, :c, 1)"),
                {"i": uuid.uuid4(), "o": org, "v": uuid.uuid4(), "s": uuid.uuid4(), "c": uuid.uuid4()},
            )
            assert await _check("changes-purge")(db) is None
            assert "not in use" in await _check("clock-edit-scrub")(db)  # the clock scrub still waits for a computer
        finally:
            await db.rollback()
