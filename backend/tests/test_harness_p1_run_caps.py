"""Harness P1 — per-run time and token caps."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.run_caps import (
    breach_kind,
    cap_decision_copy,
    cap_value_problem,
    enforce_run_cap,
    mark_cancel_for_cap,
)


def test_cap_values_reject_zero_and_oversize():
    assert cap_value_problem("max_runtime_seconds", None) is None
    assert cap_value_problem("max_runtime_seconds", 60) is None
    assert cap_value_problem("max_runtime_seconds", 0) == "invalid_run_cap"
    assert cap_value_problem("max_runtime_seconds", 24 * 60 * 60 + 1) == "invalid_run_cap"
    assert cap_value_problem("max_tokens", True) == "invalid_run_cap"
    assert cap_value_problem("max_tokens", 1000) is None


def test_breach_kind_time_before_tokens_and_ignores_unset():
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)
    started = now - timedelta(seconds=120)
    assert breach_kind(
        started_at=started, now=now, input_tokens=None, output_tokens=None,
        max_runtime_seconds=60, max_tokens=None,
    ) == "time"
    assert breach_kind(
        started_at=started, now=now, input_tokens=10, output_tokens=15,
        max_runtime_seconds=None, max_tokens=20,
    ) == "tokens"
    # time wins when both caps are already crossed
    assert breach_kind(
        started_at=started, now=now, input_tokens=100, output_tokens=0,
        max_runtime_seconds=60, max_tokens=20,
    ) == "time"
    assert breach_kind(
        started_at=started, now=now, input_tokens=None, output_tokens=None,
        max_runtime_seconds=None, max_tokens=20,
    ) is None
    assert breach_kind(
        started_at=now, now=now, input_tokens=1, output_tokens=1,
        max_runtime_seconds=60, max_tokens=100,
    ) is None


def test_mark_cancel_reuses_cancel_requested():
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)
    run = SimpleNamespace(status="running", cancel_requested_at=None, cancel_reason=None, run_metadata={})
    assert mark_cancel_for_cap(run, "tokens", now) is True
    assert run.status == "cancel_requested"
    assert run.cancel_reason == "run_cap:tokens"
    assert mark_cancel_for_cap(run, "tokens", now) is False


def test_decision_copy_names_the_cap():
    assert "시간" in cap_decision_copy("time")["question"]
    assert "토큰" in cap_decision_copy("tokens")["question"]
    assert len(cap_decision_copy("time")["options"]) == 2


@pytest.mark.asyncio
async def test_enforce_run_cap_stops_and_asks(monkeypatch):
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)
    run = SimpleNamespace(
        id=uuid.uuid4(), agent_id=uuid.uuid4(), org_id=uuid.uuid4(), project_id=uuid.uuid4(),
        status="running", started_at=now - timedelta(seconds=90),
        input_tokens=None, output_tokens=None, cancel_requested_at=None, cancel_reason=None, run_metadata={},
    )
    profile = SimpleNamespace(max_runtime_seconds=60, max_tokens=None)

    async def _profile(_session, _agent_id):
        return profile

    opened = AsyncMock()
    monkeypatch.setattr("app.services.run_caps._load_profile", _profile)
    monkeypatch.setattr("app.services.run_caps.open_cap_decision", opened)

    class _Nested:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

    session = AsyncMock()
    session.begin_nested = lambda: _Nested()
    kind = await enforce_run_cap(session, run, now=now)
    assert kind == "time"
    assert run.status == "cancel_requested"
    opened.assert_awaited()


@pytest.mark.asyncio
async def test_enforce_run_cap_noop_without_profile(monkeypatch):
    async def _profile(_session, _agent_id):
        return None

    monkeypatch.setattr("app.services.run_caps._load_profile", _profile)
    run = SimpleNamespace(agent_id=uuid.uuid4(), status="running")
    assert await enforce_run_cap(AsyncMock(), run) is None
