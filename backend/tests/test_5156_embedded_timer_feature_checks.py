"""story 5156 — the 13 jobs that used to be «hosted-only» run on any server where their feature is on.

A fixed «off in local mode» was wrong for a server a team really uses: the phone relay holds words people typed, an account deleted must be anonymized as the deletion copy promises,
plan limits and payments are real on a server that has them. So each of the 13 asks, every lap, the SAME check its feature makes and is skipped when the server does not have
the feature on (no call, no «last run»). No database here — a fake session answers the one `EXISTS` each check asks (the realdb file next to it runs the real statements).
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest

from app.core.config import settings
from app.services import embedded_timers as et

JOBS = {j.route: j for j in et.LOCAL_JOBS}


@pytest.fixture
def anyio_backend():
    return "asyncio"


class _Db:
    """a session whose every `EXISTS` answers `exists`; remembers the statements it was asked"""

    def __init__(self, exists: bool) -> None:
        self.exists = exists
        self.asked: list[str] = []

    async def execute(self, stmt, *a, **k):
        self.asked.append(str(stmt))
        return SimpleNamespace(scalar=lambda: self.exists, first=lambda: (1,) if self.exists else None)


# ─── plan limits: the licence the limit gates ask + a subscription to measure ───────────────

@pytest.mark.anyio
@pytest.mark.parametrize("name", ["au-usage-warn", "storage-usage-warn"])
async def test_plan_limit_warnings_need_the_licence_and_an_active_subscription(monkeypatch, name) -> None:
    check = JOBS[name].precondition
    monkeypatch.setattr(settings, "license_consent", "")
    assert "plan limits are off" in await check(_Db(True))  # no licence: skipped even when subscriptions exist
    monkeypatch.setattr(settings, "license_consent", "agreed")
    assert "no active subscription" in await check(_Db(False))
    db = _Db(True)
    assert await check(db) is None
    assert "org_subscriptions" in db.asked[0] and "'active'" in db.asked[0]


def test_the_licence_check_is_the_one_the_limit_gates_make(monkeypatch) -> None:
    monkeypatch.setattr(settings, "license_consent", "agreed")
    assert settings.is_ee_enabled is True
    monkeypatch.setattr(settings, "license_consent", "")
    assert settings.is_ee_enabled is False


# ─── payments ────────────────────────────────────────────────────────────────

@pytest.mark.anyio
@pytest.mark.parametrize("name", ["billing-payment-attempts", "toss-daily-reconciliation"])
async def test_the_toss_only_jobs_need_the_toss_key_the_adapter_asks(monkeypatch, name) -> None:
    """both work through `TossAdapter` (Polar's charge and refund are not implemented): a Polar token alone does not make them run, and the key is the whole check — no row is read"""
    check = JOBS[name].precondition
    monkeypatch.setattr(settings, "toss_payments_secret_key", "")
    monkeypatch.setattr(settings, "polar_access_token", "polar-only")
    assert "no Toss secret key" in await check(_Db(True))
    monkeypatch.setattr(settings, "toss_payments_secret_key", "k")
    db = _Db(False)
    assert await check(db) is None and db.asked == []


@pytest.mark.anyio
@pytest.mark.parametrize("table", ["org_subscriptions", "billing_orders", "billing_ledger_entries"])
async def test_the_daily_billing_pass_also_runs_for_the_work_it_does_without_toss(monkeypatch, table) -> None:
    """expired credit grants · pending tier changes · dunning downgrades are done by the same pass and need no Toss call — a row of what they work on keeps it running when the key is gone"""
    check = JOBS["toss-billing-maintenance"].precondition
    monkeypatch.setattr(settings, "toss_payments_secret_key", "")
    assert await check(_Tables(**{table: True})) is None
    assert "no Toss secret key and no" in await check(_Tables())
    monkeypatch.setattr(settings, "toss_payments_secret_key", "k")
    db = _Tables()
    assert await check(db) is None and db.asked == []


# ─── onboarding ──────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_the_abandoned_sweep_waits_for_a_setup_left_unfinished(monkeypatch) -> None:
    import app.services.onboarding_funnel as of

    check = JOBS["onboarding-abandoned-sweep"].precondition
    async def none(db): return False
    async def some(db): return True
    monkeypatch.setattr(of, "has_abandon_candidates", none)
    assert "no setup left unfinished" in await check(_Db(True))
    monkeypatch.setattr(of, "has_abandon_candidates", some)
    assert await check(_Db(False)) is None


@pytest.mark.anyio
async def test_the_reminder_needs_a_mail_path_and_someone_in_its_window(monkeypatch) -> None:
    import app.services.email as em
    import app.services.onboarding_activation as oa

    check = JOBS["onboarding-reminder-sweep"].precondition
    async def nobody(db, **k): return False
    async def someone(db, **k): return True
    monkeypatch.setattr(em, "provider_configured", lambda: False)
    monkeypatch.setattr(oa, "has_reminder_window_users", someone)
    assert "no mail path" in await check(_Db(True))  # people to remind but nothing could be sent: skipped
    monkeypatch.setattr(em, "provider_configured", lambda: True)
    monkeypatch.setattr(oa, "has_reminder_window_users", nobody)
    assert "nobody in the reminder window" in await check(_Db(True))
    monkeypatch.setattr(oa, "has_reminder_window_users", someone)
    assert await check(_Db(True)) is None


def test_the_mail_check_is_the_one_send_email_makes(monkeypatch) -> None:
    from app.services import email as em

    for var in ("RESEND_API_KEY", "EMAIL_SMTP_HOST"):
        monkeypatch.delenv(var, raising=False)
    assert em.provider_configured() is False
    assert em.send_email("a@example.com", "s", "<p>x</p>") is False  # the console fallback — not a send
    monkeypatch.setenv("EMAIL_SMTP_HOST", "smtp.invalid")
    assert em.provider_configured() is True
    monkeypatch.delenv("EMAIL_SMTP_HOST")
    monkeypatch.setenv("RESEND_API_KEY", "k")
    assert em.provider_configured() is True


# ─── GA4 ─────────────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_outcomes_run_for_a_due_internal_ops_epic_even_with_no_ga4(monkeypatch) -> None:
    """the handler scores an `internal_ops` epic from its stories' progress with no outside call: no GA4 on this server must not hold that back"""
    from app.services import ga4_client

    check = JOBS["score-ga4-outcomes"].precondition
    monkeypatch.setattr(ga4_client, "has_credentials", lambda: False)
    assert await check(_Tables(internal_ops=True)) is None
    assert "no due internal-ops epic" in await check(_Tables(internal_ops=False, ga4=True))  # a GA4 target cannot be scored without credentials


@pytest.mark.anyio
async def test_outcomes_run_for_a_due_ga4_target_when_ga4_can_be_called(monkeypatch) -> None:
    from app.services import ga4_client

    check = JOBS["score-ga4-outcomes"].precondition
    monkeypatch.setattr(ga4_client, "has_credentials", lambda: True)
    assert await check(_Tables(ga4=True)) is None
    assert "no due outcome to score" in await check(_Tables())
    db = _Tables(ga4=True)
    await check(db)
    asked = " ".join(db.asked)
    assert "FROM sprints" in asked and "FROM stories" in asked and "FROM goals" in asked  # all three kinds of target
    assert "deleted_at IS NULL" in asked  # a deleted story is not scored (the handler's own filter)


def test_the_ga4_credential_check_is_the_one_fetch_makes(monkeypatch) -> None:
    from app.services import ga4_client

    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS", raising=False)
    monkeypatch.setattr(ga4_client, "_has_adc", lambda: False)
    assert ga4_client.has_credentials() is False
    assert ga4_client.fetch_ga4_metric("1", "activeUsers", 7) is None  # no call is tried without the check
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", "/nonexistent.json")
    assert ga4_client.has_credentials() is True
    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS")
    monkeypatch.setattr(ga4_client, "_has_adc", lambda: True)
    assert ga4_client.has_credentials() is True


# ─── the phone relay · account purge ──────────────────────────────────────────

@pytest.mark.anyio
@pytest.mark.parametrize("name", ["clock-edit-scrub", "changes-purge"])
async def test_the_phone_relay_sweeps_run_where_a_computer_has_been_set_up(monkeypatch, name) -> None:
    monkeypatch.setattr(settings, "auth_failure_purge_days", 0)
    check = JOBS[name].precondition
    assert ("not in use" if name == "clock-edit-scrub" else "nothing for changes-purge") in await check(_Db(False))
    db = _Db(True)
    assert await check(db) is None
    assert "desktop_setups" in db.asked[0]


class _Tables:
    """a session that answers each `EXISTS` by the table it names"""

    def __init__(self, **has: bool) -> None:
        self.has = has
        self.asked: list[str] = []

    async def execute(self, stmt, *a, **k):
        sql = str(stmt)
        self.asked.append(sql)
        hit = any(t in sql and v for t, v in self.has.items())
        return SimpleNamespace(scalar=lambda: hit)


@pytest.mark.anyio
@pytest.mark.parametrize("table", ["desktop_changes_audit", "session_records"])
async def test_changes_purge_also_runs_for_rows_that_outlive_a_computer(monkeypatch, table) -> None:
    """the audit lines and the session records (and their tombstones) have no setup key and survive a removed setup — the 90-day / 7-day promises must not wait for a computer"""
    monkeypatch.setattr(settings, "auth_failure_purge_days", 0)
    only_table = _Tables(**{table: True})  # no desktop_setups row at all
    assert await JOBS["changes-purge"].precondition(only_table) is None
    assert "nothing for changes-purge" in await JOBS["changes-purge"].precondition(_Tables())
    assert "not in use" in await JOBS["clock-edit-scrub"].precondition(only_table)  # the clock scrub sweeps the relay only


@pytest.mark.anyio
async def test_changes_purge_also_runs_for_the_auth_failure_ledger_it_sweeps_when_that_is_on(monkeypatch) -> None:
    """the handler also sweeps the agent API-key failure ledger (not the relay's): with `auth_failure_purge_days` ≥ 1 a server with no computer set up must still run it —
    and `clock-edit-scrub`, which sweeps the relay only, must not"""
    monkeypatch.setattr(settings, "auth_failure_purge_days", 30)
    db = _Db(False)
    assert await JOBS["changes-purge"].precondition(db) is None and db.asked == []
    assert "not in use" in await JOBS["clock-edit-scrub"].precondition(_Db(False))
    monkeypatch.setattr(settings, "auth_failure_purge_days", 0)
    assert "nothing for changes-purge" in await JOBS["changes-purge"].precondition(_Db(False))


@pytest.mark.anyio
async def test_account_purge_runs_where_a_deleted_account_waits() -> None:
    check = JOBS["account-purge"].precondition
    assert "no deleted account" in await check(_Db(False))
    db = _Db(True)
    assert await check(db) is None
    assert "deleted_at IS NOT NULL" in db.asked[0] and "anonymized_at IS NULL" in db.asked[0]


# ─── the two read-only checks just run · every skip is a skip ─────────────────

def test_the_reference_checks_have_no_prerequisite() -> None:
    assert JOBS["entity-references-orphan-check"].precondition is None
    assert JOBS["zero-referenced-entities-check"].precondition is None


@pytest.mark.anyio
@pytest.mark.parametrize("name", [
    "au-usage-warn", "storage-usage-warn", "billing-payment-attempts", "toss-billing-maintenance", "toss-daily-reconciliation", "onboarding-abandoned-sweep",
    "onboarding-reminder-sweep", "score-ga4-outcomes", "clock-edit-scrub", "changes-purge", "account-purge",
])
async def test_a_server_with_none_of_it_on_makes_no_call_and_writes_no_last_run(monkeypatch, caplog, name) -> None:
    """each of the 13, with the feature off on this server: the lap is skipped — no cron call, no «last run» — whatever the table holds"""
    import app.services.email as em
    import app.services.ga4_client as g4
    import app.services.onboarding_activation as oa
    import app.services.onboarding_funnel as of

    @asynccontextmanager
    async def factory():
        yield _Db(False)

    writes: list = []
    calls: list = []

    async def fake_write(*a):
        writes.append(a)

    async def call(app, job):
        calls.append(job.route)
        return 200

    async def no(db, **k):
        return False

    monkeypatch.setattr("app.core.database.async_session_factory", factory)
    monkeypatch.setattr(et, "_write_last_run", fake_write)
    monkeypatch.setattr(settings, "license_consent", "")
    monkeypatch.setattr(settings, "toss_payments_secret_key", "")
    monkeypatch.setattr(settings, "polar_access_token", "")
    monkeypatch.setattr(em, "provider_configured", lambda: False)
    monkeypatch.setattr(g4, "has_credentials", lambda: False)
    monkeypatch.setattr(oa, "has_reminder_window_users", no)
    monkeypatch.setattr(of, "has_abandon_candidates", no)
    with caplog.at_level(logging.DEBUG, logger=et.logger.name):
        assert await et._lap(object(), JOBS[name], call=call) == "skipped"
    assert calls == [] and writes == []
    assert any(f"skip {name}" in r.getMessage() for r in caplog.records)
