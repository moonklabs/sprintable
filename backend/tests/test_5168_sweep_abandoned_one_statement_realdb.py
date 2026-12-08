"""story 5168 — `sweep_abandoned_onboarding` asks the database a fixed number of times, however many agents there are, and records `abandoned` for exactly the agents it did before.

Before: the sweep read EVERY agent that ever had a `config_generated` older than the threshold (finished ones too) and then asked «terminal event?» and «which events?» once per
agent — on dev one run was 2,744 statements · 3.4 s of SQL · 4.8 s. After: one statement picks the stalled agents (no terminal event, NOT EXISTS), the same statement's events come
back in one read, and the new `abandoned` rows go in with one flush.

Two things are pinned, on a real Postgres, in ONE transaction rolled back at the end (the sweep's own `commit` is replaced by a flush inside the test):
  ① the agents that get `abandoned` — and the reason each gets — are the ones the old per-agent loop (kept below, read-only, as the reference) would have given, on data that has every
     kind of agent: stalled at each stage, verified, already abandoned, left explicitly, too recent, no agent id, two `config_generated` rows;
  ② the number of statements the sweep sends is the same for 2 + 2 agents and for 40 + 60 agents (reverting to the per-agent loop makes it grow with the agents → RED).
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import event, func, select, text

from app.models.onboarding_event import OnboardingEvent
from app.services import onboarding_funnel as f
from tests.test_4676_setup_key_one_receiver_realdb import _REAL_DB_URL

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _event(db, name: str, agent: uuid.UUID | None, ago: str = "3 hours") -> None:
    await db.execute(
        text(f"INSERT INTO onboarding_events (event, agent_id, server_ts) VALUES (:e, :a, now() - interval '{ago}')"),
        {"e": name, "a": agent},
    )


async def _reset(db) -> None:
    await db.execute(text("DELETE FROM onboarding_events"))  # destructive-sql-allow: rolled back in this test's own transaction, never committed


async def _reference_old_loop(db, older_than_minutes: int = f.ABANDON_THRESHOLD_MINUTES) -> dict[uuid.UUID, str]:
    """The sweep as it was before story 5168 — read-only: which agent would get which reason (the per-agent loop, statement for statement)."""
    from datetime import datetime, timedelta, timezone

    threshold = datetime.now(timezone.utc) - timedelta(minutes=older_than_minutes)
    candidates = (await db.execute(
        select(OnboardingEvent.agent_id).where(
            OnboardingEvent.event == "config_generated",
            OnboardingEvent.agent_id.isnot(None),
            OnboardingEvent.server_ts < threshold,
        ).distinct()
    )).scalars().all()
    expected: dict[uuid.UUID, str] = {}
    for agent_id in candidates:
        terminal = (await db.execute(
            select(OnboardingEvent.id).where(
                OnboardingEvent.agent_id == agent_id,
                OnboardingEvent.event.in_(f.SWEEP_TERMINAL_EVENTS),
            ).limit(1)
        )).first()
        if terminal:
            continue
        events = set((await db.execute(select(OnboardingEvent.event).where(OnboardingEvent.agent_id == agent_id))).scalars().all())
        expected[agent_id] = f._derive_abandon_reason(events)
    return expected


async def _abandoned_rows(db) -> dict[uuid.UUID, str | None]:
    rows = (await db.execute(select(OnboardingEvent.id, OnboardingEvent.agent_id, OnboardingEvent.failure_reason).where(OnboardingEvent.event == "abandoned"))).all()
    return {r.id: (r.agent_id, r.failure_reason) for r in rows}  # type: ignore[misc]


async def test_the_same_agents_get_abandoned_with_the_same_reason_as_the_per_agent_loop(monkeypatch) -> None:
    from app.core.database import async_session_factory

    async with async_session_factory() as db:
        try:
            monkeypatch.setattr(db, "commit", db.flush)  # the sweep commits; this test rolls back
            await _reset(db)
            stages = {  # the events an agent has, and the reason the furthest one gives
                "no_copy": ["config_generated"],
                "no_auth": ["config_generated", "config_copied"],
                "stream_unreachable": ["config_generated", "config_copied", "first_auth_seen"],
                "verify_timeout": ["config_generated", "config_copied", "first_auth_seen", "stream_connected"],
                "no_ack": ["config_generated", "config_copied", "first_auth_seen", "stream_connected", "event_sent"],
            }
            by_reason: dict[str, uuid.UUID] = {}
            for reason, events in stages.items():
                agent = by_reason[reason] = uuid.uuid4()
                # the furthest event is NOT always the last row stored (two stages are stored furthest-first): the reason must come from the set of events, not their order
                for name in (reversed(events) if reason in ("verify_timeout", "no_ack") else events):
                    await _event(db, name, agent)
            finished = {}
            for terminal in ("verified", "abandoned", "abandoned_explicit"):
                agent = finished[terminal] = uuid.uuid4()
                await _event(db, "config_generated", agent)
                await _event(db, "config_copied", agent)
                await _event(db, terminal, agent, ago="1 hour")
            recent = uuid.uuid4()
            await _event(db, "config_generated", recent, ago="5 minutes")  # not old enough yet
            await _event(db, "config_generated", None)  # no agent id
            twice = uuid.uuid4()  # two config_generated rows — still one agent, one row
            await _event(db, "config_generated", twice, ago="4 hours")
            await _event(db, "config_generated", twice, ago="3 hours")
            await _event(db, "config_copied", twice)

            expected = await _reference_old_loop(db)
            assert expected == {**{a: r for r, a in by_reason.items()}, twice: "no_auth"}, expected  # the reference sees what the seed meant
            before = set(await _abandoned_rows(db))

            assert await f.sweep_abandoned_onboarding(db) == len(expected)

            after = await _abandoned_rows(db)
            new = {agent: reason for row_id, (agent, reason) in after.items() if row_id not in before}
            assert new == expected  # the same agents, the same reasons
            assert not set(new) & (set(finished.values()) | {recent})  # finished and too-recent agents get nothing
            assert await f.sweep_abandoned_onboarding(db) == 0  # a second run adds nothing: the first run's `abandoned` ended each of them
        finally:
            await db.rollback()


async def _statements_of_one_sweep(monkeypatch, *, stalled: int, finished: int) -> tuple[int, int]:
    from app.core.database import async_session_factory

    async with async_session_factory() as db:
        try:
            monkeypatch.setattr(db, "commit", db.flush)
            await _reset(db)
            for _ in range(stalled):
                agent = uuid.uuid4()
                await _event(db, "config_generated", agent)
                await _event(db, "config_copied", agent)
            for _ in range(finished):
                agent = uuid.uuid4()
                await _event(db, "config_generated", agent)
                await _event(db, "verified", agent, ago="1 hour")
            sent: list[str] = []
            engine = db.sync_session.get_bind()

            def _count(conn, cursor, statement, parameters, context, executemany):  # noqa: ARG001
                sent.append(statement)

            event.listen(engine, "before_cursor_execute", _count)
            try:
                emitted = await f.sweep_abandoned_onboarding(db)
            finally:
                event.remove(engine, "before_cursor_execute", _count)
            assert emitted == stalled
            assert (await db.execute(select(func.count()).select_from(OnboardingEvent).where(OnboardingEvent.event == "abandoned", OnboardingEvent.failure_reason == "no_auth"))).scalar_one() == stalled
            return len(sent), emitted
        finally:
            await db.rollback()


async def test_the_number_of_statements_does_not_grow_with_the_number_of_agents(monkeypatch) -> None:
    small, _ = await _statements_of_one_sweep(monkeypatch, stalled=2, finished=2)
    large, _ = await _statements_of_one_sweep(monkeypatch, stalled=40, finished=60)
    assert small == large, {"2 stalled + 2 finished": small, "40 stalled + 60 finished": large}
    assert large <= 4, large  # the lock · the one read · the one insert (· the closing statement the driver adds)
