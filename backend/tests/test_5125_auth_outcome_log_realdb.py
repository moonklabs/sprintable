"""story 5125 — the real sign-in route: a wrong password leaves exactly one closed `auth.outcome` line, and nothing of the person or the request is in any log line of that call (real PostgreSQL)."""
from __future__ import annotations

import logging
import os

import pytest

from tests.test_4782_switch_after_revoke_realdb import _PASSWORD, _close, _dispose_global_engine_after_test, _no_rate_limit, _world, anyio_backend  # noqa: F401

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

class _Collect(logging.Handler):
    """the first import of `app.main` (inside `_world()`) runs `configure_logging()`, which clears the root logger's handlers — pytest's `caplog` handler with them. This one is attached AFTER the world is built."""

    def __init__(self) -> None:
        super().__init__(level=logging.DEBUG)
        self.records: list[logging.LogRecord] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.records.append(record)


@pytest.fixture(autouse=True)
def _fresh_window():
    from app.routers import auth as auth_router

    auth_router._outcome_window.clear()
    yield
    auth_router._outcome_window.clear()


pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]


async def test_a_wrong_password_leaves_one_closed_line_and_no_person_data_in_any_line():
    engine, w = await _world()
    collect = _Collect()
    root = logging.getLogger()
    root.addHandler(collect)
    try:
        response = await w.client.post(
            "/api/v2/auth/token", json={"email": w.email, "password": "not-" + _PASSWORD},
            headers={"User-Agent": "Probe5125-UA/9.9", "X-Forwarded-For": "203.0.113.77"},
        )
        assert response.status_code == 401, response.text
        outcome = [r for r in collect.records if r.getMessage().startswith("auth.outcome ")]
        assert [r.getMessage() for r in outcome] == ["auth.outcome code=INVALID_CREDENTIALS status=401"]
        assert outcome[0].structured == {"event": "auth_outcome", "code": "INVALID_CREDENTIALS", "status": 401}
        everything = " ".join(f"{r.getMessage()} {getattr(r, 'structured', '')}" for r in collect.records)
        for leak in (w.email, str(w.user_id), "Probe5125-UA", "203.0.113.77", "not-" + _PASSWORD):
            assert leak not in everything, f"a log line of the refused sign-in carries {leak!r}"
    finally:
        root.removeHandler(collect)
        await _close(engine, w)


async def test_a_correct_password_leaves_no_outcome_line():
    engine, w = await _world()
    collect = _Collect()
    root = logging.getLogger()
    root.addHandler(collect)
    try:
        await w.login()
        assert [r for r in collect.records if r.getMessage().startswith("auth.outcome ")] == []
    finally:
        root.removeHandler(collect)
        await _close(engine, w)
