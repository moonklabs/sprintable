"""eb1a8f95: 팀 presence 집계 API — dedup + presence_status/working 매핑 단위 테스트."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.routers import team_presence

ORG_ID = uuid.uuid4()


def _make_auth():
    from app.dependencies.auth import AuthContext

    return AuthContext(user_id=str(uuid.uuid4()), email=None, claims={"app_metadata": {"org_id": str(ORG_ID)}})


_AUTH = _make_auth()


@pytest.fixture(autouse=True)
def _accessible_projects_without_db():
    """story #4350 — 에이전트 «지금 하는 스토리»를 caller의 접근 가능 프로젝트로 거르며 그 집합을 먼저 푼다(목 세션이라 고정).
    app.main 대신 이 라우터 모듈을 이미 불렀으므로(모듈 머리 import) 패치가 다른 파일로 새지 않는다."""
    with patch("app.services.project_auth.accessible_project_ids_in_org", AsyncMock(return_value=[uuid.uuid4()])):
        yield


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _row(member_id, name="Agent", last_seen_ago: timedelta | None = timedelta(seconds=10), active_story_id=None):
    """one line of the columns `/team-presence` reads (it reads columns, not whole members)"""
    return SimpleNamespace(
        id=member_id, type="agent", name=name, avatar_url=None, agent_role="be", runtime_type=None,
        last_seen_at=None if last_seen_ago is None else datetime.now(timezone.utc) - last_seen_ago, active_story_id=active_story_id,
    )


def _session(rows):
    session = MagicMock()
    session.execute = AsyncMock(return_value=SimpleNamespace(all=lambda: rows))
    return session


def _seams(working=frozenset(), online=None):
    return (
        patch("app.routers.team_presence.chat_presence.working_member_ids", new=AsyncMock(return_value=set(working))),
        patch("app.services.presence_online.get_online_map", new=AsyncMock(return_value=online or {})),
        patch("app.services.desktop_commands.bound_devices", new=AsyncMock(return_value={})),
    )


@pytest.mark.anyio
async def test_team_presence_maps_presence_and_working():
    a_id, b_id, c_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    rows = [_row(a_id, "Alpha"), _row(b_id, "Beta", timedelta(minutes=10)), _row(c_id, "Gamma", None)]
    w, o, d = _seams(working={str(a_id)})
    with w, o, d:
        result = await team_presence.get_team_presence(session=_session(rows), org_id=ORG_ID, auth=_AUTH)

    by_id = {str(r.member_id): r for r in result}
    assert by_id[str(a_id)].presence_status == "online"
    assert by_id[str(a_id)].working is True   # a 는 working 집합에 있음
    assert by_id[str(b_id)].presence_status == "idle"
    assert by_id[str(b_id)].working is False  # b 는 없음
    assert by_id[str(c_id)].presence_status == "offline"


@pytest.mark.anyio
async def test_team_presence_redis_online_key_overrides_an_old_last_seen():
    """#2120 AC2 — a live online key in Redis wins over the database's last_seen_at, as on /team-members"""
    a_id = uuid.uuid4()
    w, o, d = _seams(online={str(a_id): datetime.now(timezone.utc).isoformat()})
    with w, o, d:
        result = await team_presence.get_team_presence(session=_session([_row(a_id, last_seen_ago=timedelta(hours=3))]), org_id=ORG_ID, auth=_AUTH)
    assert result[0].presence_status == "online"


@pytest.mark.anyio
async def test_team_presence_empty_when_no_agents():
    w, o, d = _seams()
    with w, o, d:
        result = await team_presence.get_team_presence(session=_session([]), org_id=ORG_ID, auth=_AUTH)
    assert result == []
