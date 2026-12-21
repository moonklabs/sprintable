"""OB-4b: funnel BE seam 3종(first_auth_seen·stream_connected·abandoned) 가드.

abandoned 파생(furthest 단계 reason·terminal 이중계상 금지)은 단위 검증. first_auth_seen(auth 핫패스)·
stream_connected(SSE 제너레이터 lifecycle)은 무거운 경로라 배선 회귀 가드(emit isolation·non-blocking).
"""
from __future__ import annotations

import inspect
import uuid
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.services import onboarding_funnel as f


@pytest.fixture
def anyio_backend():
    return "asyncio"


# ─── abandoned 실패사유 도출(furthest 단계) ────────────────────────────────────

def test_derive_abandon_reason_by_furthest_stage():
    assert f._derive_abandon_reason({"config_generated"}) == "no_copy"
    assert f._derive_abandon_reason({"config_generated", "config_copied"}) == "no_auth"
    assert f._derive_abandon_reason({"config_copied", "first_auth_seen"}) == "stream_unreachable"
    assert f._derive_abandon_reason({"first_auth_seen", "stream_connected"}) == "verify_timeout"
    assert f._derive_abandon_reason({"stream_connected", "event_sent"}) == "no_ack"
    # 도출 사유는 전부 §4 taxonomy 안
    for ev in (
        {"config_generated"}, {"config_copied"}, {"first_auth_seen"},
        {"stream_connected"}, {"event_sent"}, {"ack_received"},
    ):
        assert f._derive_abandon_reason(ev) in f.FAILURE_REASONS


# ─── abandoned sweep(terminal dedup·이중계상 금지) ────────────────────────────

def _scalars(vals):
    r = MagicMock()
    r.scalars.return_value.all.return_value = vals
    return r


def _first(val):
    r = MagicMock()
    r.first.return_value = val
    return r


def _rows(pairs):
    r = MagicMock()
    r.all.return_value = pairs
    return r


@pytest.mark.anyio
async def test_sweep_emits_abandoned_for_stalled_agent():
    """config_generated 후 미verified·미abandoned → abandoned 1건(furthest reason)."""
    agent = uuid.uuid4()
    db = AsyncMock()
    db.add = MagicMock()
    db.add_all = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()
    db.execute = AsyncMock(side_effect=[
        MagicMock(),                                        # RC-2: sweep advisory xact lock
        _rows([(agent, "config_generated"), (agent, "first_auth_seen")]),  # 후보 에이전트들의 도달 이벤트 — 한 번의 읽기(story 5168)
        _scalars([agent]),                                  # 넣기 직전 다시 확인: 아직 끝나지 않음
    ])
    n = await f.sweep_abandoned_onboarding(db)
    assert n == 1
    (rows,) = db.add_all.call_args[0]
    assert len(rows) == 1
    row = rows[0]
    assert row.event == "abandoned" and row.agent_id == agent
    assert row.failure_reason == "stream_unreachable"
    assert db.execute.await_count == 3  # lock + one read + the re-check, however many agents
    db.commit.assert_awaited_once()


@pytest.mark.anyio
async def test_sweep_skips_terminal_no_double_count():
    """이미 verified/abandoned(FE explicit 포함)면 skip — 이중계상 금지(AC3). 이제 «terminal 없음»이 후보를 고르는 한 문장 안에 있어, 끝난
    에이전트는 읽기 결과에 아예 안 나온다 → 적을 것 없음(실 DB 시험은 test_5168_sweep_abandoned_one_statement_realdb)."""
    db = AsyncMock()
    db.add = MagicMock()
    db.add_all = MagicMock()
    db.commit = AsyncMock()
    db.execute = AsyncMock(side_effect=[MagicMock(), _rows([])])
    n = await f.sweep_abandoned_onboarding(db)
    assert n == 0
    db.add.assert_not_called()
    db.add_all.assert_not_called()


@pytest.mark.anyio
async def test_sweep_skips_an_agent_that_finished_between_the_read_and_the_insert():
    """story 5168 (codex): `verified` / `abandoned_explicit` writers do not take the sweep's lock — the re-check right before the insert drops them."""
    done, stalled = uuid.uuid4(), uuid.uuid4()
    db = AsyncMock()
    db.add = MagicMock()
    db.add_all = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()
    db.execute = AsyncMock(side_effect=[
        MagicMock(),
        _rows([(done, "config_generated"), (stalled, "config_generated")]),
        _scalars([stalled]),                                # `done` got a terminal event after the read
    ])
    assert await f.sweep_abandoned_onboarding(db) == 1
    (rows,) = db.add_all.call_args[0]
    assert [r.agent_id for r in rows] == [stalled]


# ─── first_auth_seen / stream_connected 배선 회귀 가드 ────────────────────────

def test_first_auth_seen_wired_with_dedup_and_isolation():
    from app.dependencies import auth
    src = inspect.getsource(auth)
    assert "_first_auth_seen = api_key.last_used_at is None" in src  # 첫인증 dedup 캡처
    # 까심 RC-1: streaming auth(commit 없음) 미persist 차단 — 전용 committed 세션.
    assert "_persist_first_auth_seen" in src and '"first_auth_seen"' in src
    # 산티아고 RC-1(deadlock): _persist_first_auth_seen 전용 세션은 api_key row 무접촉
    # (caller dirty와 cross-conn 데드락 회피) + onboarding_events 존재 dedup + advisory
    # lock 직렬화(TOCTOU). 이 가드는 _persist_first_auth_seen 함수 자체로 스코프한다 —
    # story #2457로 신설된 _touch_api_key_last_used(별도 함수, 아래 assert)는 api_key row를
    # UPDATE하지만, 데드락 전제 자체(caller db 세션이 같은 row를 dirty로 들고 있는 것)가
    # story #2457에서 제거됐다(caller는 더 이상 `api_key.last_used_at = now`를 하지 않는다
    # — 아래 assert로 그 전제 부재를 같이 고정).
    persist_src = inspect.getsource(auth._persist_first_auth_seen)
    assert "update(ApiKey)" not in persist_src        # api_key row UPDATE 금지(데드락 회피)
    assert "pg_advisory_xact_lock" in persist_src     # 동시 첫인증 직렬화
    assert "OnboardingEvent" in persist_src           # 이벤트 존재 dedup
    # story #2457: caller db 세션은 api_key row를 dirty-set 하지 않는다(데드락 전제 제거 —
    # 부재 시 _touch_api_key_last_used의 update(ApiKey)가 caller와 충돌할 수 없다).
    assert "api_key.last_used_at = now" not in src
    assert "update(ApiKey)" in inspect.getsource(auth._touch_api_key_last_used)


def test_stream_connected_wired_one_time_isolated():
    from app.routers import agent_gateway
    src = inspect.getsource(agent_gateway)
    assert '"stream_connected"' in src
    # 연결 establish(_pdb·presence) 블록 안에서 emit — 루프(_mark_agent_online)와 분리(1회)
    assert "emit_onboarding_event(" in src


def test_stream_connected_runtime_not_hardcoded_to_claude_code():
    """spec-2377 §3/§6(story #2466 별건 c 스코프): `stream_connected`가 실제 연결 에이전트의
    `runtime_type`과 무관하게 항상 `runtime="claude-code"`로 찍히던 하드코딩을 걷어냄 — 이제
    이미 로드된 team_member(`tm`)의 실제 `runtime_type`을 쓴다(추가 쿼리 0). sabotage: 이 문자열
    리터럴이 다시 생기면 이 테스트가 잡는다."""
    from app.routers import agent_gateway
    src = inspect.getsource(agent_gateway)
    assert 'runtime="claude-code", transport="stdio"' not in src
    assert "runtime=tm.runtime_type" in src
    # transport="stdio"는 하드코딩 버그가 아니라 이 엔드포인트(AGENT_GATEWAY_V2, sse_bridge.py=
    # stdio 전용)의 실제 불변 사실 — 그대로 유지돼야 한다(무회귀).
    assert 'transport="stdio"' in src


# ─── RC-1(산티아고): 전용 세션·api_key 무접촉·event 존재 dedup·advisory lock ──────

def _sess_cm(exists_row):
    """[advisory_lock execute, exists SELECT] 2회 execute 모킹. exists_row=None→첫인증, 값→이미 존재."""
    s = AsyncMock()
    s.add = MagicMock()
    s.flush = AsyncMock()
    s.commit = AsyncMock()
    exists_res = MagicMock()
    exists_res.first.return_value = exists_row
    s.execute = AsyncMock(side_effect=[MagicMock(), exists_res])  # advisory lock, then exists 조회
    cm = AsyncMock()
    cm.__aenter__ = AsyncMock(return_value=s)
    cm.__aexit__ = AsyncMock(return_value=False)
    return cm, s


@pytest.mark.anyio
async def test_persist_first_auth_emits_when_no_prior_event(monkeypatch):
    """advisory lock 후 onboarding_events 에 first_auth_seen 없으면 → emit + commit(api_key 무접촉)."""
    from app.dependencies import auth
    cm, s = _sess_cm(None)
    monkeypatch.setattr("app.core.database.async_session_factory", lambda: cm)
    await auth._persist_first_auth_seen(uuid.uuid4(), str(uuid.uuid4()), None)
    s.add.assert_called_once()  # first_auth_seen 저장(전용 commit→경로 무관 persist)
    s.commit.assert_awaited_once()


@pytest.mark.anyio
async def test_persist_first_auth_skips_when_event_exists(monkeypatch):
    """이미 first_auth_seen 이벤트 있으면 skip(idempotent dedup·이중 emit 0)."""
    from app.dependencies import auth
    cm, s = _sess_cm((uuid.uuid4(),))
    monkeypatch.setattr("app.core.database.async_session_factory", lambda: cm)
    await auth._persist_first_auth_seen(uuid.uuid4(), None, None)
    s.add.assert_not_called()
