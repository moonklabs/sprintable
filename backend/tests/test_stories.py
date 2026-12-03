"""S19 AC5: Story router + repository 단위 테스트."""
import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

ORG_ID = uuid.uuid4()
PROJECT_ID = uuid.uuid4()
STORY_ID = uuid.uuid4()


def _mock_story(status: str = "backlog") -> MagicMock:
    s = MagicMock()
    s.id = STORY_ID
    s.org_id = ORG_ID
    s.project_id = PROJECT_ID
    # story 4615: a live story — a MagicMock's automatic deleted_at is not None (GET /stories/{id} answers 404 for a deleted one)
    s.deleted_at = None
    # story 9ac9b80f: MagicMock 자동 속성은 Pydantic int|None 검증 실패 — 명시 세팅.
    s.story_number = 1
    s.epic_id = None
    s.sprint_id = None
    s.assignee_id = None
    # P0-03(doc trust-pipeline-be-design §5): 신규 필드 — MagicMock 반환 MagicMock이 Pydantic UUID
    # 검증 실패하므로 명시 세팅(위 outcome 필드와 동일 이유).
    s.human_owner_member_id = None
    s.agent_delegate_ids = []
    # story #2315 AC1: references(transient, dict|None) — 위와 동일 이유(MagicMock 자동
    # 속성이 Pydantic dict|None 검증 실패)로 명시 세팅.
    s.references = None
    # ⛔일반 함정(2026-07-29, PO 지적 — 오늘 두 번째로 같은 부류): MagicMock은 "모르는 속성"을
    # 에러 없이 그럴싸한 MagicMock 값으로 «조용히» 채운다 — StoryResponse에 새 필드를 추가할
    # 때마다 이 mock fixture(및 같은 패턴을 쓰는 다른 mock 기반 테스트 파일들)에도 그 필드를
    # 명시로 세팅해야 한다(안 하면 Pydantic 검증에서 "Input should be a valid X"로 실패).
    # story #2328(C-11 ㉡층): is_reference_candidate·matched_snippet(transient) — 명시 세팅.
    s.is_reference_candidate = False
    s.matched_snippet = None
    s.meeting_id = None
    s.title = "Story 1"
    s.status = status
    s.priority = "medium"
    s.story_points = 3
    s.description = None
    s.acceptance_criteria = None
    # story #2254 — 신규 필드(위 주석의 "매번 명시 세팅" 경고 그대로 적용).
    s.previous_description = None
    s.previous_acceptance_criteria = None
    s.position = None
    # E-CAGE-REFEREE P1: 오염 마킹 필드
    s.is_excluded = False
    # E-OUTCOME-LOOP: 신규 필드 (MagicMock이 반환하는 MagicMock 객체가 Pydantic 검증 실패하므로 명시 세팅)
    s.success_hypothesis = None
    s.metric_definition = None
    s.measure_after = None
    s.outcome_status = "n_a"
    s.outcome_result = None
    s.created_at = datetime(2026, 5, 1, tzinfo=timezone.utc)
    s.updated_at = datetime(2026, 5, 1, tzinfo=timezone.utc)
    return s


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
def _stub_list_fields():
    """story #4299 — 목록 · 단건 응답의 붙이기 칸은 한 SQL(`_attach_list_fields` · story_list_facts)로 읽는다. 이 파일은 mock 세션으로
    라우터 배선만 보므로 그 한 문장을 빈 채움으로 둔다(칸 값 자체는 test_4299_story_list_facts_realdb가 실 PG로 대조)."""
    with patch("app.routers.stories._attach_list_fields", new_callable=AsyncMock):
        yield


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

    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test"), mock_session, app


@pytest.mark.anyio
async def test_list_stories_200():
    client, session, app = await _client()
    try:
        mock_result = MagicMock()
        mock_result.scalars.return_value.all.return_value = [_mock_story()]
        # story #4299: 목록은 (Story, count(*) over()) 행 — 전체 수를 같은 문장에서 읽는다.
        mock_result.all.return_value = [(_mock_story(), 1)]
        # project_id query → get_project_scoped_org_id 의 project→org 조회. 실제 불변식
        # (project 는 스코프 org 소속)을 반영: 같은 org 여야 cross-org 가드(c6b82459) 통과.
        mock_result.scalar_one_or_none.return_value = ORG_ID
        # story #4299: project org 조회 · 접근 판정이 한 SQL(project_org_and_access) — 한 행 (org, 접근 여부).
        mock_result.one.return_value = (ORG_ID, True)
        session.execute = AsyncMock(return_value=mock_result)

        # story #2459: get_project_scoped_org_id가 전용 단명 세션(async_session_factory())을
        # 쓰므로 override_db_and_read로는 못 가로챈다 — 별도 patch.
        from app.dependencies import auth as auth_module
        from tests.conftest import FakeAsyncSessionCtx
        with patch.object(auth_module, "async_session_factory", return_value=FakeAsyncSessionCtx(session)):
            async with client as c:
                resp = await c.get(f"/api/v2/stories?project_id={PROJECT_ID}")

        assert resp.status_code == 200
        data = resp.json()
        assert len(data) == 1
        assert data[0]["status"] == "backlog"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_create_story_201():
    client, session, app = await _client()
    try:
        story = _mock_story()
        # story 9ac9b80f: StoryRepository.create()가 이제 BaseRepository.create() 前에
        # allocate_story_number()(실 DB advisory lock+MAX 쿼리)를 먼저 호출한다 — mock 세션에
        # 그 호출까지 재현하지 않고 라우터 wiring만 검증하려면 서브클래스 레벨(StoryRepository.create)
        # 을 patch해야 한다(BaseRepository.create만 patch하면 allocate_story_number가 mock
        # session.execute()에 그대로 부딪혀 TypeError).
        # story #2330(2026-07-30, dev 0/420 사고 수정): create_story가 이제
        # _reconcile_story_references_and_candidates도 부른다(mention_parser/
        # reference_semantic_candidates 실DB 쿼리) — 라우터 wiring만 보는 이 테스트는
        # 그 호출 자체를 no-op으로 patch한다(행동 검증은 test_2328_candidate_hook_on_create_realdb.py).
        with patch("app.repositories.story.StoryRepository.create", new_callable=AsyncMock) as mock_create, \
             patch("app.routers.stories._reconcile_story_references_and_candidates", new_callable=AsyncMock), \
             patch("app.routers.stories._attach_org_project_slugs", new_callable=AsyncMock), \
             patch("app.routers.stories._attach_trust_stage", new_callable=AsyncMock):
            # story #2642(카디르 QA 패턴 재적용, 2026-08-14): slug 부착은 이 테스트의
            # 관심사가 아니고 session이 그 신규 쿼리용으로 configure된 적 없다.
            mock_create.return_value = story

            async with client as c:
                resp = await c.post("/api/v2/stories", json={
                    "project_id": str(PROJECT_ID),
                    "org_id": str(ORG_ID),
                    "title": "Story 1",
                    "story_points": 3,
                })

        assert resp.status_code == 201
        assert resp.json()["story_points"] == 3
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_get_story_200():
    client, session, app = await _client()
    try:
        mock_result = MagicMock()
        mock_result.scalar_one_or_none.return_value = _mock_story()
        session.execute = AsyncMock(return_value=mock_result)

        async with client as c:
            resp = await c.get(f"/api/v2/stories/{STORY_ID}")

        assert resp.status_code == 200
        assert resp.json()["id"] == str(STORY_ID)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_get_story_404():
    client, session, app = await _client()
    try:
        mock_result = MagicMock()
        mock_result.scalar_one_or_none.return_value = None
        session.execute = AsyncMock(return_value=mock_result)

        async with client as c:
            resp = await c.get(f"/api/v2/stories/{uuid.uuid4()}")

        assert resp.status_code == 404
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_story_200():
    client, session, app = await _client()
    try:
        updated = _mock_story()
        updated.story_points = 5
        mock_result = MagicMock()
        mock_result.scalar_one_or_none.return_value = updated
        session.execute = AsyncMock(return_value=mock_result)

        async with client as c:
            resp = await c.patch(f"/api/v2/stories/{STORY_ID}", json={"story_points": 5})

        assert resp.status_code == 200
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_delete_story_200():
    client, session, app = await _client()
    try:
        mock_result = MagicMock()
        mock_result.scalar_one_or_none.return_value = _mock_story()
        session.execute = AsyncMock(return_value=mock_result)
        session.delete = AsyncMock()
        session.flush = AsyncMock()

        async with client as c:
            resp = await c.delete(f"/api/v2/stories/{STORY_ID}")

        assert resp.status_code == 200
        assert resp.json()["ok"] is True
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_status_transition_200():
    """backlog → ready-for-dev 순차 전이 성공."""
    client, session, app = await _client()
    try:
        backlog_story = _mock_story("backlog")
        ready_story = _mock_story("ready-for-dev")

        call_count = 0

        async def mock_execute(stmt, *args, **kwargs):
            nonlocal call_count
            call_count += 1
            result = MagicMock()
            if call_count == 1:
                result.scalar_one_or_none.return_value = backlog_story
            else:
                result.scalar_one_or_none.return_value = ready_story
            return result

        session.execute = mock_execute
        # story 5120: the status change reads the story the route already loaded from the session (`session.get`) instead of asking again — the double answers the same row
        session.get = AsyncMock(return_value=backlog_story)

        async with client as c:
            resp = await c.patch(
                f"/api/v2/stories/{STORY_ID}/status",
                json={"status": "ready-for-dev"},
            )

        assert resp.status_code == 200
        assert resp.json()["status"] == "ready-for-dev"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_status_nonsequential_jump_allowed_with_violation():
    """정공법 A(c1cd484b): 비순차 전진 점프(backlog→in-review)는 하드블록 폐지 → 200(allow) + violation flag.
    (이전엔 400 차단 — '정신병' 근원. /bulk 와 SSOT 동형.)"""
    client, session, app = await _client()
    try:
        story = _mock_story("backlog")

        async def mock_execute(stmt, *args, **kwargs):
            result = MagicMock()
            result.scalar_one_or_none.return_value = story
            return result
        session.execute = mock_execute
        # story 5120: the status change reads the story the route already loaded from the session (`session.get`) instead of asking again — the double answers the same row
        session.get = AsyncMock(return_value=story)

        # story #2687: 동기 webhook 재시도(최대 3회·1s/2s backoff)가 이 요청의 db 세션
        # 커넥션을 물고 있는 채로 돌아 PATCH 응답을 5초대까지 지연시켰다(pool_size=3+
        # overflow=1인 소형 풀) — via_outbox=True로 outbox 경유하게 고쳤으니 그 계약을 고정.
        fire_mock = AsyncMock()
        with patch("app.routers.stories.fire_webhooks", fire_mock):
            async with client as c:
                resp = await c.patch(
                    f"/api/v2/stories/{STORY_ID}/status",
                    json={"status": "in-review"},
                )

        assert resp.status_code == 200
        v = resp.json()["violation"]
        assert v is not None
        assert v["level"] == "warn" and v["from"] == "backlog" and v["to"] == "in-review"
        assert v["skipped"] == 2  # ready-for-dev, in-progress 건너뜀
        fire_mock.assert_awaited_once()
        assert fire_mock.await_args.kwargs["via_outbox"] is True
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_status_update_returns_new_value_not_stale():
    """update() ORM setattr 방식 — 항상 동일 객체 반환해도 setattr된 새 값이 나와야 함."""
    client, session, app = await _client()
    try:
        original = _mock_story("backlog")

        async def mock_execute(stmt, *args, **kwargs):
            result = MagicMock()
            result.scalar_one_or_none.return_value = original
            return result

        session.execute = mock_execute
        # story 5120: the status change reads the story the route already loaded from the session (`session.get`) instead of asking again — the double answers the same row
        session.get = AsyncMock(return_value=original)

        async with client as c:
            resp = await c.patch(
                f"/api/v2/stories/{STORY_ID}/status",
                json={"status": "ready-for-dev"},
            )

        assert resp.status_code == 200
        assert resp.json()["status"] == "ready-for-dev"
        assert resp.json()["status"] != "backlog"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
@pytest.mark.parametrize("from_status,to_status", [
    ("ready-for-dev", "in-progress"),
    ("in-progress", "in-review"),
    ("in-review", "done"),
])
async def test_status_transition_each_step_200(from_status: str, to_status: str):
    """순차 전이 각 단계 성공."""
    client, session, app = await _client()
    try:
        story = _mock_story(from_status)

        async def mock_execute(stmt, *args, **kwargs):
            result = MagicMock()
            result.scalar_one_or_none.return_value = story
            return result

        session.execute = mock_execute
        # story 5120: the status change reads the story the route already loaded from the session (`session.get`) instead of asking again — the double answers the same row
        session.get = AsyncMock(return_value=story)

        async with client as c:
            resp = await c.patch(
                f"/api/v2/stories/{STORY_ID}/status",
                json={"status": to_status},
            )

        assert resp.status_code == 200
        assert resp.json()["status"] == to_status
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
@pytest.mark.parametrize("status", ["backlog", "ready-for-dev", "in-progress", "in-review", "done"])
async def test_status_same_status_idempotent_200(status: str):
    """동일 status로 PATCH → 200 idempotent (no-op)."""
    client, session, app = await _client()
    try:
        story = _mock_story(status)
        mock_result = MagicMock()
        mock_result.scalar_one_or_none.return_value = story
        session.execute = AsyncMock(return_value=mock_result)
        # story 5120: the status change reads the story the route already loaded from the session (`session.get`) instead of asking again — the double answers the same row
        session.get = AsyncMock(return_value=story)

        async with client as c:
            resp = await c.patch(
                f"/api/v2/stories/{STORY_ID}/status",
                json={"status": status},
            )

        assert resp.status_code == 200
        assert resp.json()["status"] == status
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
@pytest.mark.parametrize("from_status,to_status", [
    ("done", "in-review"),
    ("in-review", "in-progress"),
    ("ready-for-dev", "backlog"),
])
async def test_status_backward_transition_allowed(from_status: str, to_status: str):
    """정공법 A: 역방향 전이(reopen)는 정당한 rework → 200(allow)·violation 없음(null). (이전엔 400.)"""
    client, session, app = await _client()
    try:
        story = _mock_story(from_status)

        async def mock_execute(stmt, *args, **kwargs):
            result = MagicMock()
            result.scalar_one_or_none.return_value = story
            return result
        session.execute = mock_execute
        # story 5120: the status change reads the story the route already loaded from the session (`session.get`) instead of asking again — the double answers the same row
        session.get = AsyncMock(return_value=story)

        async with client as c:
            resp = await c.patch(
                f"/api/v2/stories/{STORY_ID}/status",
                json={"status": to_status},
            )

        assert resp.status_code == 200
        assert resp.json()["violation"] is None
    finally:
        app.dependency_overrides.clear()


# ── E-OUTCOME-LOOP S2: 의도필드 + metric_definition 검증 ──────────────────────

_VALID_METRIC = {"metric": "velocity", "source": "internal_ops", "target": 30, "direction": "up"}


@pytest.mark.anyio
async def test_create_story_with_intent_fields_201():
    """create에 의도필드(success_hypothesis·metric_definition·measure_after) 전달 → 201 (AC1/AC2)."""
    client, session, app = await _client()
    try:
        story = _mock_story()
        story.success_hypothesis = "MAU 10% 증가"
        story.metric_definition = _VALID_METRIC
        story.measure_after = datetime(2026, 7, 1, tzinfo=timezone.utc)

        # story 9ac9b80f: StoryRepository.create()가 이제 BaseRepository.create() 前에
        # allocate_story_number()(실 DB advisory lock+MAX 쿼리)를 먼저 호출한다 — mock 세션에
        # 그 호출까지 재현하지 않고 라우터 wiring만 검증하려면 서브클래스 레벨(StoryRepository.create)
        # 을 patch해야 한다(BaseRepository.create만 patch하면 allocate_story_number가 mock
        # session.execute()에 그대로 부딪혀 TypeError).
        with patch("app.repositories.story.StoryRepository.create", new_callable=AsyncMock) as mock_create, \
             patch("app.routers.stories._reconcile_story_references_and_candidates", new_callable=AsyncMock), \
             patch("app.routers.stories._attach_org_project_slugs", new_callable=AsyncMock), \
             patch("app.routers.stories._attach_trust_stage", new_callable=AsyncMock):
            # story #2642(카디르 QA 패턴 재적용, 2026-08-14): test_create_story_201과 동형.
            mock_create.return_value = story

            async with client as c:
                resp = await c.post("/api/v2/stories", json={
                    "project_id": str(PROJECT_ID),
                    "org_id": str(ORG_ID),
                    "title": "Outcome Story",
                    "success_hypothesis": "MAU 10% 증가",
                    "metric_definition": _VALID_METRIC,
                    "measure_after": "2026-07-01T00:00:00Z",
                })

        assert resp.status_code == 201
        _, kwargs = mock_create.call_args
        assert kwargs.get("success_hypothesis") == "MAU 10% 증가"
        assert kwargs.get("metric_definition") == _VALID_METRIC
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
@pytest.mark.parametrize("bad_metric,desc", [
    ({"source": "ga4", "target": 100, "direction": "up"}, "metric 키 누락"),
    ({"metric": "MAU", "source": "bad_src", "target": 100, "direction": "up"}, "source 비정상값"),
    ({"metric": "MAU", "source": "ga4", "target": 100, "direction": "sideways"}, "direction 비정상값"),
    ({"metric": "MAU", "source": "ga4", "target": 100}, "direction 키 누락"),
])
async def test_create_story_invalid_metric_definition_422(bad_metric: dict, desc: str):
    """metric_definition 구조 오류 → 422 (AC3)."""
    client, session, app = await _client()
    try:
        async with client as c:
            resp = await c.post("/api/v2/stories", json={
                "project_id": str(PROJECT_ID),
                "org_id": str(ORG_ID),
                "title": "Test",
                "metric_definition": bad_metric,
            })
        assert resp.status_code == 422, f"expected 422 for {desc}"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_update_story_invalid_metric_definition_422():
    """update metric_definition 구조 오류 → 422 (AC3)."""
    client, session, app = await _client()
    try:
        async with client as c:
            resp = await c.patch(f"/api/v2/stories/{STORY_ID}", json={
                "metric_definition": {"bad": "structure"},
            })
        assert resp.status_code == 422
    finally:
        app.dependency_overrides.clear()


@pytest.mark.anyio
async def test_create_story_outcome_fields_ignored():
    """create 시 outcome_status/outcome_result는 무시 — 채점잡 전용 (AC4)."""
    client, session, app = await _client()
    try:
        story = _mock_story()
        # story 9ac9b80f: StoryRepository.create()가 이제 BaseRepository.create() 前에
        # allocate_story_number()(실 DB advisory lock+MAX 쿼리)를 먼저 호출한다 — mock 세션에
        # 그 호출까지 재현하지 않고 라우터 wiring만 검증하려면 서브클래스 레벨(StoryRepository.create)
        # 을 patch해야 한다(BaseRepository.create만 patch하면 allocate_story_number가 mock
        # session.execute()에 그대로 부딪혀 TypeError).
        with patch("app.repositories.story.StoryRepository.create", new_callable=AsyncMock) as mock_create, \
             patch("app.routers.stories._reconcile_story_references_and_candidates", new_callable=AsyncMock), \
             patch("app.routers.stories._attach_org_project_slugs", new_callable=AsyncMock), \
             patch("app.routers.stories._attach_trust_stage", new_callable=AsyncMock):
            # story #2642(카디르 QA 패턴 재적용, 2026-08-14): test_create_story_201과 동형.
            mock_create.return_value = story

            async with client as c:
                resp = await c.post("/api/v2/stories", json={
                    "project_id": str(PROJECT_ID),
                    "org_id": str(ORG_ID),
                    "title": "Test",
                    "outcome_status": "achieved",
                    "outcome_result": {"score": 90},
                })

        assert resp.status_code == 201
        _, kwargs = mock_create.call_args
        assert "outcome_status" not in kwargs, "outcome_status가 create에 전달되면 안됨"
        assert "outcome_result" not in kwargs, "outcome_result가 create에 전달되면 안됨"
    finally:
        app.dependency_overrides.clear()
