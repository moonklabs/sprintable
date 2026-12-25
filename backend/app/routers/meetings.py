import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_query import aware_datetime_query
from app.dependencies.auth import AuthContext, enforce_body_context, get_current_user, get_verified_org_id
from app.dependencies.database import get_db, get_read_db
from app.repositories.meeting import MeetingRepository
from app.schemas.meeting import MeetingCreate, MeetingResponse, MeetingType, MeetingUpdate

router = APIRouter(prefix="/api/v2/meetings", tags=["meetings", "Work"])

# story #4329 — MCP `list_meetings`가 보내던 날짜 거름을 서버가 실제로 읽는다(전엔 조용히 버려 전체 목록). 오프셋 규칙은 4294와 같다.
_DATE_FROM_QUERY = Depends(aware_datetime_query("date_from", description="Meeting date >= date_from (inclusive)"))
_DATE_TO_QUERY = Depends(aware_datetime_query("date_to", description="Meeting date <= date_to (inclusive)"))


async def _get_repo(
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    project_id_q: uuid.UUID | None = Query(default=None, alias="project_id"),
) -> MeetingRepository:
    """E-SECURITY SEC-S8(story 83ea3d6a) G: `get_verified_org_id`가 계산만 되고(dead
    computation) `MeetingRepository`는 project_id만으로 스코핑돼(org_id 개념 자체가 없는
    repo) org/project 접근권 미검증인 채 임의 project_id(query param 또는 JWT app_metadata)를
    그대로 받아들였다 — delete_meeting은 F에서 이미 봉쇄했으나 list/get/update/put은
    미봉쇄였음(같은 `_get_repo` 공유라 여기 한 곳에서 닫으면 4개 핸들러 전부 커버).
    has_project_access(org_id=)가 org-scope + project-scope(team_member/grant/owner-admin
    floor)를 한 번에 강제한다."""
    pid = (str(project_id_q) if project_id_q else None) or auth.claims.get("app_metadata", {}).get("project_id")
    if not pid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="project_id required (query param or JWT app_metadata)",
        )
    project_id = uuid.UUID(str(pid))

    from app.services.project_auth import has_project_access
    if not await has_project_access(session, uuid.UUID(auth.user_id), project_id, org_id):
        raise HTTPException(status_code=403, detail="No access to this project")

    return MeetingRepository(session, project_id)


# story #2451(§6 Phase3 A2): list_meetings 전용 — 목록 조회는 create→self-read 흐름이 약함
# (replica lag 0.86s, PO 승인). 위 _get_repo(get_db)의 인가검증 로직을 그대로 복제하되
# session만 get_read_db로 — 다른 라우트(post/get-by-id/put/delete)는 무접촉.
# ⚠️CI has_project_access-403-lint 지적: 위 _get_repo는 story #2342 baseline에 이미
# 동결된 기존 403(구 정책·현재는 존재-비노출 원칙상 404가 맞음, 이 파일 자체 수정은
# 이번 스코프 밖). 그 403을 그대로 복제하면 «새» 위반 site가 돼 CI가 잡는다(정확한 지적)
# — 새로 짓는 코드는 옛 빚을 안 베끼고 현재 정책(404)을 따른다.
async def _get_repo_read(
    session: AsyncSession = Depends(get_read_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    project_id_q: uuid.UUID | None = Query(default=None, alias="project_id"),
) -> MeetingRepository:
    pid = (str(project_id_q) if project_id_q else None) or auth.claims.get("app_metadata", {}).get("project_id")
    if not pid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="project_id required (query param or JWT app_metadata)",
        )
    project_id = uuid.UUID(str(pid))

    from app.services.project_auth import has_project_access
    if not await has_project_access(session, uuid.UUID(auth.user_id), project_id, org_id):
        raise HTTPException(status_code=404, detail="Project not found")

    return MeetingRepository(session, project_id)


@router.get("", response_model=list[MeetingResponse])
async def list_meetings(
    meeting_type: MeetingType | None = Query(default=None),
    date_from: datetime | None = _DATE_FROM_QUERY,
    date_to: datetime | None = _DATE_TO_QUERY,
    # story #4329 — MCP가 보내던 limit도 읽는다. 기본은 전부(웹 목록 회귀 0) · 주면 최신순 앞에서 그만큼.
    limit: int | None = Query(default=None, ge=1, le=200),
    repo: MeetingRepository = Depends(_get_repo_read),
) -> list[MeetingResponse]:
    if date_from is not None and date_to is not None and date_from > date_to:
        raise HTTPException(status_code=422, detail="date_from must not be after date_to")
    filters: dict = {}
    if meeting_type:
        filters["meeting_type"] = meeting_type
    meetings = await repo.list(date_from=date_from, date_to=date_to, limit=limit, **filters)
    return [MeetingResponse.model_validate(m) for m in meetings]


@router.post("", response_model=MeetingResponse, status_code=201)
async def create_meeting(
    body: MeetingCreate,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> MeetingResponse:
    await enforce_body_context(
        auth_org_id=org_id,
        body_org_id=None,
        body_project_id=body.project_id,
        auth_project_id=auth.claims.get("app_metadata", {}).get("project_id"),
        db=session,
        user_id=uuid.UUID(auth.user_id),
    )
    repo = MeetingRepository(session, body.project_id)
    # story #4337 — 생략한 필드는 싣지 않는다(서버 · ORM 기본값). 예전 `exclude_none=False`는 생략을 명시 None으로 바꿔 아래에서 다시
    # 걸러야 했다(«생략 = 명시 None» 혼동). 명시 null은 스키마(NOT_NULL_FIELDS)가 422로 먼저 막는다.
    # story 5244 — the author is the AUTHENTICATED caller (a person = their member · an agent = its own member), never the body's `created_by`: that word is accepted (the MCP client puts it on every body — a 422 would
    # take every create down, as story 5241 found on two other bodies) but never read, so a caller cannot write a meeting in another member's name. Same rule as docs (`docs.py` create) and retros.
    from app.services.member_resolver import canonicalize_member_id, resolve_member

    data = body.model_dump(exclude={"project_id", "created_by"}, exclude_unset=True)
    caller = await resolve_member(auth, org_id, session, project_id=body.project_id)
    data["created_by"] = await canonicalize_member_id(caller.id, session)  # AC3-2d(1b): canonical (a legacy human tm.id → members.id)
    meeting = await repo.create(**data)
    return MeetingResponse.model_validate(meeting)


@router.get("/{id}", response_model=MeetingResponse)
async def get_meeting(
    id: uuid.UUID,
    repo: MeetingRepository = Depends(_get_repo),
) -> MeetingResponse:
    meeting = await repo.get(id)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return MeetingResponse.model_validate(meeting)


@router.patch("/{id}", response_model=MeetingResponse)
async def update_meeting(
    id: uuid.UUID,
    body: MeetingUpdate,
    repo: MeetingRepository = Depends(_get_repo),
) -> MeetingResponse:
    data = body.model_dump(exclude_unset=True)
    meeting = await repo.update(id, **data)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return MeetingResponse.model_validate(meeting)


@router.put("/{id}", response_model=MeetingResponse)
async def put_meeting(
    id: uuid.UUID,
    body: MeetingUpdate,
    repo: MeetingRepository = Depends(_get_repo),
) -> MeetingResponse:
    data = body.model_dump(exclude_unset=True)
    meeting = await repo.update(id, **data)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return MeetingResponse.model_validate(meeting)


@router.delete("/{id}", status_code=200)
async def delete_meeting(
    id: uuid.UUID,
    request: Request,
    repo: MeetingRepository = Depends(_get_repo),
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    """E-SECURITY SEC-S8(story 83ea3d6a) F — 까심 전수스윕 CRITICAL: `_get_repo`가
    `get_verified_org_id`를 계산만 하고(`_org_id`, dead computation) `MeetingRepository`는
    project_id만으로 스코핑돼(org_id 개념 자체가 없는 repo) org 무관 임의 project_id를 그대로
    받아들였다 — Org B agent가 Org A meeting을 무인증 삭제(200·무감사) 가능했음. SEC-S1과
    동형으로 human-gate + 삭제 감사 추가, 그 위에 target project의 실 org를 caller org와 대조
    (SEC-S6/S7 헬퍼 재사용)."""
    from app.services.member_resolver import resolve_member
    from app.services.project_auth import assert_target_in_caller_org

    target_org_id = (await session.execute(
        text("SELECT org_id FROM projects WHERE id = :pid"), {"pid": str(repo.project_id)},
    )).scalar_one_or_none()
    assert_target_in_caller_org(org_id, target_org_id, not_found_detail="Meeting not found")

    resolved = await resolve_member(auth, org_id, session)
    if resolved.type != "human":
        # story 5041 — kept as an ask a person presses (see delete_story)
        from app.services import agent_action

        _asked = await repo.get(id)
        if _asked is None:
            raise HTTPException(status_code=404, detail="Meeting not found")
        _decision = await agent_action.gate_agent_call(
            request, session, auth=auth, agent=resolved, org_id=org_id, project_id=repo.project_id, action_key="meeting.delete", target_label=_asked.title,
        )
        if _decision is not None:
            return _decision  # `auto` (the user's setting): no card — the call goes on, as the agent, under the agent's own rights

    meeting = await repo.get(id)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")

    from app.models.deletion_audit import DeletionAuditLog
    session.add(DeletionAuditLog(
        id=uuid.uuid4(), org_id=org_id, actor_id=resolved.id,
        entity_type="meeting", entity_id=id, entity_title=meeting.title,
    ))

    ok = await repo.delete(id)
    if not ok:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return {"ok": True}


# ─── AI / Storage 스텁 (EE 기능, 후속 에픽에서 구현) ──────────────────────────

@router.post("/{id}/recording", status_code=501)
async def upload_recording(
    id: uuid.UUID,
    _auth: AuthContext = Depends(get_current_user),
) -> dict:
    raise HTTPException(status_code=501, detail="Recording upload not yet implemented in this environment")


@router.post("/{id}/transcribe", status_code=501)
async def transcribe_meeting(
    id: uuid.UUID,
    _auth: AuthContext = Depends(get_current_user),
) -> dict:
    raise HTTPException(status_code=501, detail="Transcription not yet implemented in this environment")


@router.post("/{id}/summarize", status_code=501)
async def summarize_meeting(
    id: uuid.UUID,
    _auth: AuthContext = Depends(get_current_user),
) -> dict:
    raise HTTPException(status_code=501, detail="AI summarization not yet implemented in this environment")


@router.post("/{id}/summary", status_code=501)
async def create_summary(
    id: uuid.UUID,
    _auth: AuthContext = Depends(get_current_user),
) -> dict:
    raise HTTPException(status_code=501, detail="AI summary not yet implemented in this environment")
