"""S22 AC: OrgMember router + repository 단위 테스트 (6건 이상)."""
import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

ORG_ID = uuid.uuid4()
USER_ID = uuid.uuid4()
CALLER_ID = uuid.uuid4()
MEMBER_ID = uuid.uuid4()
# story #3491 — caller의 org_member 행 id는 target(MEMBER_ID)과 별개다(둘 다
# MEMBER_ID로 겹치면 자기 자신 판정이 모든 표본에서 거짓양성으로 항상 참이 된다).
CALLER_MEMBER_ROW_ID = uuid.uuid4()


def _mock_member(role: str = "member", user_id: uuid.UUID | None = None, id: uuid.UUID | None = None) -> MagicMock:
    m = MagicMock()
    m.id = id or MEMBER_ID
    m.org_id = ORG_ID
    m.user_id = user_id or USER_ID
    m.role = role
    m.created_at = datetime(2026, 5, 1, tzinfo=timezone.utc)
    m.deleted_at = None
    m.email = None  # OrgMemberResponse.email: str | None
    m.name = "Test Member"  # E-ONBOARDING S2: OrgMemberResponse.name
    return m


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _client(caller_role: str = "admin"):
    from app.main import app

    ctx = MagicMock()
    ctx.user_id = str(CALLER_ID)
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

    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test"), mock_session, app, ctx


@pytest.mark.anyio
async def test_list_org_members_200_admin():
    """story #3231 — admin은 email 포함 전체 로스터를 그대로 받는다(무회귀)."""
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID)

        # list_org_members uses raw SQL text() — result is iterable rows with named attrs
        mock_row = MagicMock()
        mock_row.id = MEMBER_ID
        mock_row.org_id = ORG_ID
        mock_row.user_id = USER_ID
        mock_row.role = "member"
        mock_row.created_at = datetime(2026, 5, 1, tzinfo=timezone.utc)
        mock_row.deleted_at = None
        mock_row.email = "test@example.com"
        mock_row.name = "Test Member"  # E-ONBOARDING S2: COALESCE(member.name, display_name, email)

        mock_result = MagicMock()
        mock_result.__iter__ = MagicMock(return_value=iter([mock_row]))
        session.execute = AsyncMock(return_value=mock_result)

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin

            async with client as c:
                resp = await c.get("/api/v2/org-members")

        assert resp.status_code == 200
        assert len(resp.json()) == 1
        assert resp.json()[0]["role"] == "member"
        assert resp.json()[0]["email"] == "test@example.com"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_list_org_members_200_owner():
    """story #3231 — owner도 admin과 동일하게 통과(무회귀)."""
    client, session, app, _ = await _client()
    try:
        caller_owner = _mock_member("owner", user_id=CALLER_ID)

        mock_row = MagicMock()
        mock_row.id = MEMBER_ID
        mock_row.org_id = ORG_ID
        mock_row.user_id = USER_ID
        mock_row.role = "member"
        mock_row.created_at = datetime(2026, 5, 1, tzinfo=timezone.utc)
        mock_row.deleted_at = None
        mock_row.email = "test@example.com"
        mock_row.name = "Test Member"

        mock_result = MagicMock()
        mock_result.__iter__ = MagicMock(return_value=iter([mock_row]))
        session.execute = AsyncMock(return_value=mock_result)

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_owner

            async with client as c:
                resp = await c.get("/api/v2/org-members")

        assert resp.status_code == 200
        assert len(resp.json()) == 1
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_list_org_members_403_non_admin():
    """story #3231(카디르 버그사냥) 정면 재현 — 일반 Member는 email 포함 전체 로스터를
    조회할 수 없다(POST/PATCH/DELETE와 동일 경계로 GET도 admin/owner 전용)."""
    client, session, app, _ = await _client()
    try:
        caller_member = _mock_member("member", user_id=CALLER_ID)

        # 403이면 이 아래 raw SQL 로스터 쿼리까지 도달하면 안 된다 — 도달 시 email이
        # 새는 원 결함이 그대로 재현되므로, session.execute를 못 부르게 감시(호출되면
        # AssertionError로 즉시 드러나게 설계).
        async def _unexpected_execute(*args, **kwargs):
            raise AssertionError("caller_role 검증을 통과해 로스터 쿼리까지 도달함 — 원 결함 재발")
        session.execute = _unexpected_execute

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_member

            async with client as c:
                resp = await c.get("/api/v2/org-members")

        assert resp.status_code == 403
        assert "test@example.com" not in resp.text
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_create_org_member_201():
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID)
        new_member = _mock_member("member")

        with (
            patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user,
            patch("app.repositories.org_member.OrgMemberRepository.create", new_callable=AsyncMock) as mock_create,
        ):
            mock_get_by_user.return_value = caller_admin
            mock_create.return_value = new_member

            async with client as c:
                resp = await c.post("/api/v2/org-members", json={
                    "org_id": str(ORG_ID),
                    "user_id": str(USER_ID),
                    "role": "member",
                })

        assert resp.status_code == 201
        assert resp.json()["user_id"] == str(USER_ID)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_create_org_member_403_non_admin():
    """일반 멤버는 새 멤버 추가 불가."""
    client, session, app, _ = await _client()
    try:
        caller_member = _mock_member("member", user_id=CALLER_ID)

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_member

            async with client as c:
                resp = await c.post("/api/v2/org-members", json={
                    "org_id": str(ORG_ID),
                    "user_id": str(USER_ID),
                    "role": "member",
                })

        assert resp.status_code == 403
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_get_org_member_200():
    client, session, app, _ = await _client()
    try:
        mock_result = MagicMock()
        mock_result.scalar_one_or_none.return_value = _mock_member()
        session.execute = AsyncMock(return_value=mock_result)

        async with client as c:
            resp = await c.get(f"/api/v2/org-members/{MEMBER_ID}")

        assert resp.status_code == 200
        assert resp.json()["id"] == str(MEMBER_ID)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_get_org_member_404():
    client, session, app, _ = await _client()
    try:
        mock_result = MagicMock()
        mock_result.scalar_one_or_none.return_value = None
        session.execute = AsyncMock(return_value=mock_result)

        async with client as c:
            resp = await c.get(f"/api/v2/org-members/{uuid.uuid4()}")

        assert resp.status_code == 404
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_200():
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        updated = _mock_member("admin")

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin

            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = updated
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "admin"})

        assert resp.status_code == 200
        assert resp.json()["role"] == "admin"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_403_non_admin():
    """일반 멤버는 role 변경 불가."""
    client, session, app, _ = await _client()
    try:
        caller_member = _mock_member("member", user_id=CALLER_ID)

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_member

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "admin"})

        assert resp.status_code == 403
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_invalid_role_400():
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID)

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "superuser"})

        assert resp.status_code == 400
    finally:
        app.dependency_overrides.clear()


# story #3491(페드루 PO 確定 2026-09-05) — owner 보호 가드. _require_admin이
# "owner 또는 admin"만 통과시키지만 그 폭 안에서 admin이 owner 경계를 넘나들 수
# 있던 것을 서버가 명시로 거부한다.


@pytest.mark.anyio
async def test_update_role_403_admin_grants_owner():
    """admin caller — 아무에게나 owner를 부여할 수 없다."""
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        target_member = _mock_member("member")

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin
            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = target_member
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "owner"})

        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "ORG_MEMBER_OWNER_ONLY_ACTION"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_403_admin_touches_owner_row():
    """admin caller — 대상이 이미 owner면(강등 시도든 뭐든) 거부한다."""
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        target_owner = _mock_member("owner")

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin
            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = target_owner
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "admin"})

        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "ORG_MEMBER_OWNER_ONLY_ACTION"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_403_admin_touches_self():
    """admin caller — 자기 자신의 role은 못 바꾼다(대상 행 id == caller 행 id)."""
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        # 자기 자신 — 대상 행이 caller의 org_member 행 그 자체.
        self_row = _mock_member("admin", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin
            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = self_row
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{CALLER_MEMBER_ROW_ID}", json={"role": "member"})

        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "ORG_MEMBER_OWNER_ONLY_ACTION"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_200_admin_changes_other_member():
    """admin caller — owner도 자기 자신도 아닌 대상의 member↔admin은 정상 허용(회귀 0)."""
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        target_member = _mock_member("member")

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin
            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = target_member
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "admin"})

        assert resp.status_code == 200
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_409_owner_demotes_last_owner():
    """owner caller — 마지막 owner를 강등하면 조직이 owner 0이 된다, 거부한다."""
    client, session, app, _ = await _client()
    try:
        caller_owner = _mock_member("owner", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        target_owner = _mock_member("owner")

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user, \
             patch("app.repositories.org_member.OrgMemberRepository.list", new_callable=AsyncMock) as mock_list:
            mock_get_by_user.return_value = caller_owner
            mock_list.return_value = [target_owner]  # owner가 이 하나뿐.
            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = target_owner
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "admin"})

        assert resp.status_code == 409
        assert resp.json()["error"]["code"] == "ORG_LAST_OWNER"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_200_owner_demotes_non_last_owner():
    """owner caller — owner가 둘 이상이면 그중 하나를 강등해도 통과한다."""
    client, session, app, _ = await _client()
    try:
        caller_owner = _mock_member("owner", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        target_owner = _mock_member("owner")
        other_owner = _mock_member("owner", id=uuid.uuid4())

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user, \
             patch("app.repositories.org_member.OrgMemberRepository.list", new_callable=AsyncMock) as mock_list:
            mock_get_by_user.return_value = caller_owner
            mock_list.return_value = [target_owner, other_owner]
            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = target_owner
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "admin"})

        assert resp.status_code == 200
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_role_200_owner_promotes_to_owner():
    """owner caller — 다른 멤버를 owner로 승격은 허용(owner만 할 수 있는 일)."""
    client, session, app, _ = await _client()
    try:
        caller_owner = _mock_member("owner", user_id=CALLER_ID, id=CALLER_MEMBER_ROW_ID)
        target_member = _mock_member("member")

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_owner
            mock_result = MagicMock()
            mock_result.scalar_one_or_none.return_value = target_member
            session.execute = AsyncMock(return_value=mock_result)

            async with client as c:
                resp = await c.patch(f"/api/v2/org-members/{MEMBER_ID}", json={"role": "owner"})

        assert resp.status_code == 200
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_soft_delete_200():
    client, session, app, _ = await _client()
    try:
        caller_admin = _mock_member("admin", user_id=CALLER_ID)

        call_count = 0

        async def mock_execute(stmt, *args, **kwargs):
            nonlocal call_count
            call_count += 1
            result = MagicMock()
            # call 1: router get(id) for existing check
            # call 2: story 4782 — the person's session lock, EXCLUSIVE (`_lock_person_sessions`; first thing the revoke does)
            # call 3: revoke refresh tokens (UPDATE · live rows)
            # call 4: story #4630 — close the grace window of tokens a rotation just revoked (UPDATE expires_at)
            # call 5: story 5120 — `SET LOCAL statement_timeout = 0` (removing a member closes setups and bulk-deletes records: no request limit; after the sessions end, before the seat is locked)
            # call 6 (was 5): story #4769 — the seat row, FOR UPDATE (the order an exchange keeps)
            # (the calls below are one later than they were: 6→7 … 14→15)
            # call 6: story #4769 — the closer's one lookup of the person's open computers in this organization (nothing to close here)
            # call 7: story 4977 B2 — the person's sealed records in this organization go with them (DELETE session_records)
            # call 8: story 5216 (S2) — the invitations of this person in this organization that are open or taken (SELECT … FOR UPDATE, id order; none here), before any binding row is locked
            # call 9: story 5216 (S1) — the person's gateway bindings in this organization end (ONE UPDATE … RETURNING; nothing to end here), right after the closer, before the members anchor goes inactive
            # (the calls below are one later again: 8→9 … 14→15; one more with S2: 15→16)
            # call 9 (8 before story 5216): AC3-4 2-2 anchor-only UPDATE members is_active=false (레거시 team_members UPDATE 제거)
            # call 9: S-MBR-10 AC5 DELETE project_access
            # call 10: story #5032 — the person's member ids (SELECT members.id of this user in this organization), for the channel unseat
            # call 11: story #5032 — DELETE the person's seats from the organization's project channels (conversation_participants)
            # call 12: story 5049 — the same seats' unread channel lines are marked read (UPDATE events; ONE statement in the same transaction, `mark_room_words_lines_read` right after the DELETE above)
            # call 16 (14 before story 5216): soft_delete internal get(id)
            # call 16: soft_delete UPDATE deleted_at
            if call_count == 2:  # the person's session lock comes before any token row is touched (calls 3 and 4)
                assert "pg_advisory_xact_lock" in str(stmt) and "pg_advisory_xact_lock_shared" not in str(stmt)
            if call_count in (3, 4):
                assert "refresh_tokens" in str(stmt)
            result.scalar_one_or_none.return_value = _mock_member() if call_count in (1, 16) else None
            result.scalars.return_value.all.return_value = []
            return result

        session.execute = mock_execute

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_admin

            async with client as c:
                resp = await c.delete(f"/api/v2/org-members/{MEMBER_ID}")

        assert resp.status_code == 200
        assert resp.json()["ok"] is True
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_soft_delete_403_non_admin():
    """일반 멤버는 다른 멤버 삭제 불가."""
    client, session, app, _ = await _client()
    try:
        caller_member = _mock_member("member", user_id=CALLER_ID)

        with patch("app.repositories.org_member.OrgMemberRepository.get_by_user", new_callable=AsyncMock) as mock_get_by_user:
            mock_get_by_user.return_value = caller_member

            async with client as c:
                resp = await c.delete(f"/api/v2/org-members/{MEMBER_ID}")

        assert resp.status_code == 403
    finally:
        app.dependency_overrides.clear()
