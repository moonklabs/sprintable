"""S33 AC: Dashboard + Current Project + Members 라우터 (7건 이상)."""
import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

ORG_ID = uuid.uuid4()
PROJECT_ID = uuid.uuid4()
MEMBER_ID = uuid.uuid4()


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _client():
    from app.main import app

    ctx = MagicMock()
    ctx.user_id = str(uuid.uuid4())
    ctx.email = "test@example.com"
    ctx.claims = {"app_metadata": {"org_id": str(ORG_ID)}}

    mock_session = AsyncMock()

    async def override_db():
        yield mock_session

    async def override_auth():
        return ctx

    from app.dependencies.auth import get_current_user

    from tests.conftest import override_db_and_read
    # story #2451(§6 Phase3 root-fix): get_db+get_read_db 항상 같이 거는 공용
    # 헬퍼 — legacy alias(예: /api/v2/epics=goals.router 재마운트) 누락 재발 차단.
    override_db_and_read(app, override_db)
    app.dependency_overrides[get_current_user] = override_auth

    from httpx import ASGITransport, AsyncClient
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test"), mock_session, app


# ── Dashboard ────────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_dashboard_200():
    client, session, app = await _client()
    try:
        empty = MagicMock()
        empty.all.return_value = []
        empty.first.return_value = (MEMBER_ID, "Member", "human")  # story 5100 — the identity lookup behind `for_member`
        session.execute = AsyncMock(return_value=empty)

        async with client as c:
            resp = await c.get(f"/api/v2/dashboard?member_id={MEMBER_ID}&project_id={PROJECT_ID}")

        assert resp.status_code == 200
        data = resp.json()
        assert data["for_member"] == {"id": str(MEMBER_ID), "name": "Member", "type": "human"}
        assert "my_stories" in data
        assert "my_tasks" in data
        assert "open_memos" in data
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_dashboard_missing_member_id_422():
    client, session, app = await _client()
    try:
        async with client as c:
            resp = await c.get("/api/v2/dashboard")

        assert resp.status_code == 422
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_dashboard_empty_result_200():
    client, session, app = await _client()
    try:
        empty = MagicMock()
        empty.all.return_value = []
        empty.first.return_value = (MEMBER_ID, "Member", "human")  # story 5100 — the identity lookup behind `for_member`
        session.execute = AsyncMock(return_value=empty)

        async with client as c:
            resp = await c.get(f"/api/v2/dashboard?member_id={MEMBER_ID}&project_id={PROJECT_ID}")

        assert resp.status_code == 200
        assert resp.json()["my_stories"] == []
        assert resp.json()["my_tasks"] == []
        assert resp.json()["open_memos"] == []
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_dashboard_404_when_member_not_in_caller_org():
    """prod 핫픽스(S20 MUST): member_id가 caller org 소속 아니면 404(cross-org 데이터 누출 차단)
    — project_id를 명시해도 member org 검증은 항상 수행된다."""
    client, session, app = await _client()
    try:
        not_found = MagicMock()
        not_found.scalar_one_or_none.return_value = None
        session.execute = AsyncMock(return_value=not_found)

        async with client as c:
            resp = await c.get(f"/api/v2/dashboard?member_id={MEMBER_ID}&project_id={PROJECT_ID}")

        assert resp.status_code == 404
    finally:
        app.dependency_overrides.clear()


# ── Current Project ──────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_current_project_get_200():
    client, session, app = await _client()
    try:
        call_count = 0

        async def mock_execute(stmt, *a, **kw):
            nonlocal call_count
            call_count += 1
            result = MagicMock()
            if call_count == 1:
                result.first.return_value = (PROJECT_ID, ORG_ID)
            else:
                result.scalar_one_or_none.return_value = "Test Project"
            return result

        session.execute = mock_execute

        with patch("app.routers.current_project.assert_caller_is_member", new_callable=AsyncMock, return_value=None):
            async with client as c:
                resp = await c.get(f"/api/v2/current-project?member_id={MEMBER_ID}")

        assert resp.status_code == 200
        assert resp.json()["project_id"] == str(PROJECT_ID)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_current_project_get_403_when_not_self():
    """S20(authz-coverage 스캐너 발견): member_id가 caller 본인 아니면 403(membership-existence
    오라클 차단 — S19 Phase C서 no-op 판단했다가 스캐너가 재발견)."""
    from fastapi import HTTPException

    client, session, app = await _client()
    try:
        with patch("app.routers.current_project.assert_caller_is_member", new_callable=AsyncMock,
                   side_effect=HTTPException(status_code=403, detail="Cannot act as another member")):
            async with client as c:
                resp = await c.get(f"/api/v2/current-project?member_id={MEMBER_ID}")
        assert resp.status_code == 403
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_current_project_post_200():
    client, session, app = await _client()
    try:
        call_count = 0

        async def mock_execute(stmt, *a, **kw):
            nonlocal call_count
            call_count += 1
            result = MagicMock()
            if call_count == 1:
                result.scalar_one_or_none.return_value = ORG_ID
            else:
                result.scalar_one_or_none.return_value = "Test Project"
            return result

        session.execute = mock_execute

        with patch("app.routers.current_project.assert_caller_is_member", new_callable=AsyncMock, return_value=None):
            async with client as c:
                resp = await c.post(
                    f"/api/v2/current-project?member_id={MEMBER_ID}",
                    json={"project_id": str(PROJECT_ID)},
                )

        assert resp.status_code == 200
        assert resp.json()["project_id"] == str(PROJECT_ID)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_current_project_post_403_when_not_self():
    """S20: POST도 GET과 동일 갭 — self-scope 강제."""
    from fastapi import HTTPException

    client, session, app = await _client()
    try:
        with patch("app.routers.current_project.assert_caller_is_member", new_callable=AsyncMock,
                   side_effect=HTTPException(status_code=403, detail="Cannot act as another member")):
            async with client as c:
                resp = await c.post(
                    f"/api/v2/current-project?member_id={MEMBER_ID}",
                    json={"project_id": str(PROJECT_ID)},
                )
        assert resp.status_code == 403
    finally:
        app.dependency_overrides.clear()


# ── Members ──────────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_members_list_200():
    client, session, app = await _client()
    try:
        member_mock = MagicMock()
        member_mock.id = MEMBER_ID
        member_mock.name = "Alice"
        member_mock.type = "human"
        member_mock.role = "admin"
        member_mock.is_active = True
        # story #3997 계약 — MemberResponse.runtime_type(str | None). 휴먼 행은 항상
        # None(members.py:28 주석 — TeamMember.runtime_type이 에이전트 전용 컬럼).
        member_mock.runtime_type = None

        mock_result = MagicMock()
        mock_result.scalars.return_value.all.return_value = [member_mock]
        # E-SECURITY SEC-S6: list_members가 먼저 project의 실 org_id를 조회해 caller org(ORG_ID)와
        # 대조한다 — 블랑켓 목이라 이 값을 맞춰야 그 가드를 통과한다.
        mock_result.scalar_one_or_none.return_value = ORG_ID
        session.execute = AsyncMock(return_value=mock_result)

        async with client as c:
            resp = await c.get(f"/api/v2/members?project_id={PROJECT_ID}")

        assert resp.status_code == 200
        assert len(resp.json()) == 1
        assert resp.json()[0]["name"] == "Alice"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_members_missing_project_id_returns_org_scope_200():
    """story #3687(PO CHANGES 2026-09-07) — project_id 없음은 더 이상 422가 아니다.
    org-level 대화(@멘션 등)는 애초에 project 접근권 개념이 없어 grant 판정 자체가
    무의미한 별도 분기(org 스코프) — 휴먼=org_members 전원, 에이전트=org의
    team_members(type=agent) 전원. IDOR 축(다른 org 멤버 0건) 실측 검증은
    test_3687_members_org_scope_realdb.py(실 PG)가 담당 — 이 파일은 mock 기반이라
    "project_id 없으면 더 이상 422가 아니라 200"이라는 계약 자체만 고정한다."""
    client, session, app = await _client()
    try:
        # 휴먼 분기(list_org_human_members) — raw SQL execute()를 직접 순회(row._mapping).
        human_result = MagicMock()
        human_result.__iter__ = MagicMock(return_value=iter([]))
        # 에이전트 분기(repo.list) — select().scalars().all().
        agent_result = MagicMock()
        agent_result.scalars.return_value.all.return_value = []
        session.execute = AsyncMock(side_effect=[human_result, agent_result])

        async with client as c:
            resp = await c.get("/api/v2/members")

        assert resp.status_code == 200, resp.text
        assert resp.json() == []
    finally:
        app.dependency_overrides.clear()
