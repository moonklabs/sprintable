import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, enforce_body_context, get_current_user, get_current_user_or_gateway, get_verified_org_id, get_verified_org_id_or_gateway
from app.dependencies.database import get_db, get_read_db
from app.models.pm import Story, Task
from app.repositories.task import TaskRepository
from app.schemas.task import TaskCreate, TaskResponse, TaskUpdate
from app.services.evidence_service import batch_has_evidence, batch_human_verified
from app.services.notification_dispatch import dispatch_notification

router = APIRouter(prefix="/api/v2/tasks", tags=["tasks", "Work"])


def _get_repo(
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TaskRepository:
    return TaskRepository(session, org_id)


# story #2451(§6 Phase3 A2): list_tasks 전용 — 목록 조회는 create→self-read 흐름이 약함
# (replica lag 0.86s, PO 승인). 다른 라우트가 공유하는 위 _get_repo(get_db)는 그대로.
def _get_repo_read(
    session: AsyncSession = Depends(get_read_db),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
) -> TaskRepository:
    return TaskRepository(session, org_id)


async def _attach_has_evidence(session: AsyncSession, tasks: list[Task]) -> None:
    """E-VERIFY V0-S2(story 3fbd048d) + Claimed vs Verified(doc
    claimed-vs-verified-spec-handoff §3) — stories.py `_attach_has_evidence`와 동형(배치 조회)."""
    if not tasks:
        return
    task_ids = [t.id for t in tasks]
    ids_with_evidence = await batch_has_evidence(session, task_ids, "task")
    verified_map = await batch_human_verified(session, task_ids, "task")
    for t in tasks:
        if t.id in ids_with_evidence:
            t.has_evidence = True
            t.self_reported = True
        verified = verified_map.get(t.id)
        if verified is not None:
            t.human_verified = True
            t.human_verified_by = verified.created_by
            t.human_verified_at = verified.created_at


async def _attach_org_project_slugs(session: AsyncSession, org_id: uuid.UUID, tasks: list[Task]) -> None:
    """story #2642: Task엔 project_id 컬럼이 없어(_assert_task_project_access와 동일 이유)
    story_id→project_id 1-hop 배치 조회부터 필요 — stories.py/goals.py의 `_attach_org_project_
    slugs`와 동형 N+1 회피(요청당 org_slug 1쿼리+distinct project_id 배치 slug 1쿼리), 여기에
    story_id→project_id 배치 조회 1개가 추가된다(총 3쿼리, 여전히 요청당 상수 — 행 수 무관)."""
    if not tasks:
        return
    from app.services.entity_slug import resolve_org_slug, resolve_project_slugs

    story_ids = {t.story_id for t in tasks}
    rows = (await session.execute(
        select(Story.id, Story.project_id).where(Story.id.in_(story_ids))
    )).all()
    project_by_story = {sid: pid for sid, pid in rows}

    org_slug = await resolve_org_slug(session, org_id)
    project_slug_map = await resolve_project_slugs(session, set(project_by_story.values()))
    for t in tasks:
        pid = project_by_story.get(t.story_id)
        t.project_id = pid
        t.org_slug = org_slug
        t.project_slug = project_slug_map.get(pid) if pid else None


async def _assert_task_project_access(
    session: AsyncSession, auth: AuthContext, org_id: uuid.UUID, story_id: uuid.UUID
) -> None:
    """E-SECURITY SEC-S8(story 83ea3d6a) G: Task는 project_id가 없어 story_id→project_id로
    해소(org-scope만 있고 project 접근권 미검증이던 갭 — 같은 org 다른 project 멤버가 개별
    task id만 알면 조회/수정 가능했다). upload_story_attachment와 동형으로 has_project_access
    재사용(휴먼 team_member·에이전트 project_access grant 양쪽 처리).

    ⛔story #2342(2026-07-30, PR#2624 「미완의 롤아웃」 후속): 무권한을 403이 아닌 404로
    낸다 — stories.py._assert_story_project_access와 같은 자로 통일한다(story #2322가 연
    존재-비노출 규율, 이 파일은 그 PR의 1/4 분할에서 빠졌었다). 조직 경계(다른 org)는 이미
    404다 — 이 함수가 새로 여는 것은 「조직 안·프로젝트 밖」과 「story_id 자체가 없음」 둘뿐이고,
    둘 다 이제 404다."""
    from app.services.project_auth import has_project_access

    project_id = (
        await session.execute(select(Story.project_id).where(Story.id == story_id))
    ).scalar_one_or_none()
    if project_id is None or not await has_project_access(session, uuid.UUID(auth.user_id), project_id, org_id):
        raise HTTPException(status_code=404, detail="Task not found")


@router.get("", response_model=list[TaskResponse])
async def list_tasks(
    project_id: uuid.UUID | None = Query(default=None),
    story_id: uuid.UUID | None = Query(default=None),
    assignee_id: uuid.UUID | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    status_ne: str | None = Query(default=None, description="이 status가 아닌 것만(예: done 제외 — 미완료 목록, get_overdue_tasks가 사용)"),
    ids: str | None = Query(default=None, description="comma-separated task ids — 배치 앵커 조회(정확한 집합, ORDER BY/limit 무관, story #2262 PR② 칩 상태 배치조회)"),
    limit: int | None = Query(default=None, ge=1, le=2000),
    cursor: str | None = Query(default=None, description="Cursor: ISO 8601 created_at, fetch before this time"),
    response: Response = None,  # type: ignore[assignment]
    repo: TaskRepository = Depends(_get_repo_read),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
    auth: AuthContext = Depends(get_current_user_or_gateway),
) -> list[TaskResponse]:
    """story #2428 PR③(⓪tasks ⓐ — 라이브 실측 667건, list_tasks/list_my_tasks/get_overdue_tasks
    3-way 공유 엔드포인트): true cursor 페이지네이션 + 전체 카운트(X-Total-Count 헤더) —
    goals.py list_goals와 동일 규약(필터 適用 後·limit 適用 前 COUNT, cursor=created_at, 새
    규약 발명 0). limit 미지정 시 기존 동작(최대 1000)과 호환.

    story #2706(디디 3157 작업 중 부수발견): 이 엔드포인트엔 `project_id` 필터 자체가 없어
    accessible한 «전» 프로젝트의 task가 한 응답에 섞여 나가고 있었다(#2697 「GET-by-id가
    X-Project-Id 무시」와 같은 클래스의 목록판) — MCP `list_tasks`/`list_my_tasks`/
    `get_overdue_tasks` 셋 다 이미 `project_id=client.require_project_id()`를 보내고
    있었지만(sprintable_mcp/tools/tasks.py·analytics.py 실측 확認) 라우터가 그 파라미터를
    안 받아 FastAPI가 조용히 버렸다(AC4 — 배선만으로 해소, MCP측 코드 변경 불요). 지정 시
    `require_project_access`(#2697 판정 함수 SSOT, 새 판정 발명 0)로 접근권 검증 後 그
    프로젝트로 좁힌다 — 미지정 시 기존 org-wide 동작 그대로(AC2, 회귀 0)."""
    # story 5216 (piece A): a gateway session reads the tasks of ONE story of its binding — `story_id` is required (no `ids` batch, no whole-organization list), the story must be of the bound
    # project (else the 404 of no story), and a `project_id` it names must be the bound one.
    from app.services.gateway_scope import gateway_of, project_query_in_scope, refuse_unscoped_task_list, story_id_in_scope

    if gateway_of(auth) is not None:
        refuse_unscoped_task_list(auth, story_id=story_id, ids=ids if isinstance(ids, str) else None)
        project_query_in_scope(auth, project_id)
        await story_id_in_scope(repo.session, auth, org_id, story_id)
    # story #2262 PR②(칩 상태 배치조회) — stories.py list_stories의 ids= 패턴 미러링. Task엔
    # project_id 컬럼이 없어(story_id NN) list_in_projects와 동형으로 Story JOIN을 거쳐야
    # 접근권 스코프를 낼 수 있다 — repo.list_by_ids(org-scope만)로 앵커 조회 後, 결과의
    # story_id→project_id를 별도 조회해 caller 접근권 project 집합으로 result-level narrowing.
    # 카디르 QA(PR#2905, 2026-08-07): Query(...) 기본값 센티널 함정(goals.py와 동형) —
    # isinstance로 실제 str만 통과시킨다.
    if isinstance(ids, str):
        try:
            task_ids = [uuid.UUID(x) for x in ids.split(",") if x.strip()]
        except ValueError:
            raise HTTPException(status_code=422, detail="invalid task id in ids")
        if not task_ids:
            return []
        if len(task_ids) > 200:
            raise HTTPException(status_code=422, detail="too many ids (max 200)")
        tasks = await repo.list_by_ids(task_ids)
        from app.services.project_auth import accessible_project_ids_in_org

        accessible = await accessible_project_ids_in_org(repo.session, uuid.UUID(auth.user_id), org_id)
        story_ids = {t.story_id for t in tasks}
        project_by_story: dict = {}
        if story_ids:
            rows = (
                await repo.session.execute(
                    select(Story.id, Story.project_id).where(Story.id.in_(story_ids))
                )
            ).all()
            project_by_story = {sid: pid for sid, pid in rows}
        tasks = [t for t in tasks if project_by_story.get(t.story_id) in accessible]
        await _attach_has_evidence(repo.session, tasks)
        await _attach_org_project_slugs(repo.session, org_id, tasks)
        return [TaskResponse.model_validate(t) for t in tasks]

    cursor_dt: datetime | None = None
    if cursor:
        try:
            cursor_dt = datetime.fromisoformat(cursor)
        except (ValueError, TypeError) as exc:
            raise HTTPException(
                status_code=400, detail="invalid cursor: expected ISO 8601 datetime"
            ) from exc

    # story_id 지정 시: round6(#2072)에서 _assert_task_project_access(기존 G-fix 재사용)로
    # caller의 story project 접근권을 직접 검증(단일 story 스코프).
    if story_id is not None:
        await _assert_task_project_access(repo.session, auth, org_id, story_id)
        filters: dict = {"story_id": story_id}
        if assignee_id:
            filters["assignee_id"] = assignee_id
        if status_filter:
            filters["status"] = status_filter
        tasks, total = await repo.list_paginated(limit=limit, cursor=cursor_dt, **filters)
    else:
        # d3e5ca89(SEC fast-follow): story_id 미지정(org-wide) 분기는 예전엔 org 전체 task를
        # result-level로 흘렸다 — 같은 org 다른 project의 task title/assignee_id/status를 접근권
        # 없이 열거. round6은 story_id 벡터만 닫고 이 result-level 누출은 분리 트래킹됐다(d3e5ca89).
        # caller가 실제 접근권을 가진 project의 task로만 스코프(Task엔 project_id가 없어 Story
        # JOIN으로 환원). 접근권 0이면 빈 리스트. assignee_id/status는 그 위 추가 narrowing 필터.
        from app.services.project_auth import accessible_project_ids_in_org, require_project_access

        if project_id is not None:
            # story #2706 AC1/AC3: project_id 지정 시 그 프로젝트로 좁힌다 — 접근권 없으면
            # require_project_access(#2697 SSOT)가 404(존재 비노출).
            await require_project_access(
                repo.session, uuid.UUID(auth.user_id), project_id, org_id,
                not_found_detail="Project not found",
            )
            accessible = [project_id]
        else:
            # AC2: 미지정 시 기존 org-wide 동작 그대로(회귀 0).
            accessible = await accessible_project_ids_in_org(
                repo.session, uuid.UUID(auth.user_id), org_id
            )
        tasks, total = await repo.list_in_projects(
            accessible, assignee_id=assignee_id, status=status_filter, status_ne=status_ne,
            limit=limit, cursor=cursor_dt,
        )
    await _attach_has_evidence(repo.session, tasks)
    await _attach_org_project_slugs(repo.session, org_id, tasks)
    if response is not None:
        response.headers["X-Total-Count"] = str(total)
        if tasks:
            response.headers["X-Next-Cursor"] = tasks[-1].created_at.isoformat()
    return [TaskResponse.model_validate(t) for t in tasks]


@router.post("", response_model=TaskResponse, status_code=201)
async def create_task(
    body: TaskCreate,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TaskResponse:
    await enforce_body_context(
        auth_org_id=org_id,
        body_org_id=body.org_id,
        auth_project_id=auth.claims.get("app_metadata", {}).get("project_id"),
        db=session,
        user_id=uuid.UUID(auth.user_id),
    )
    # E-SECURITY SEC-S8(story 83ea3d6a) S: create_task는 GET/PATCH/DELETE와 달리
    # `_assert_task_project_access`를 호출하지 않아 org-scope만(enforce_body_context는
    # body_project_id 미전달이라 project 검증 스킵) — 같은 org 다른 project 멤버가 임의
    # story_id로 task를 생성할 수 있었다(create 경로만 남은 갭). GET/PATCH/DELETE 동형 재사용.
    await _assert_task_project_access(session, auth, org_id, body.story_id)
    repo = TaskRepository(session, org_id)
    task = await repo.create(
        story_id=body.story_id,
        title=body.title,
        assignee_id=body.assignee_id,
        status=body.status,
        story_points=body.story_points,
    )
    await _attach_org_project_slugs(session, org_id, [task])
    return TaskResponse.model_validate(task)


@router.get("/{id}", response_model=TaskResponse)
async def get_task(
    id: uuid.UUID,
    repo: TaskRepository = Depends(_get_repo),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TaskResponse:
    task = await repo.get(id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    await _assert_task_project_access(repo.session, auth, org_id, task.story_id)
    await _attach_has_evidence(repo.session, [task])
    await _attach_org_project_slugs(repo.session, org_id, [task])
    return TaskResponse.model_validate(task)


@router.patch("/{id}", response_model=TaskResponse)
async def update_task(
    id: uuid.UUID,
    body: TaskUpdate,
    repo: TaskRepository = Depends(_get_repo),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TaskResponse:
    task_before = await repo.get(id)
    if task_before is None:
        raise HTTPException(status_code=404, detail="Task not found")
    await _assert_task_project_access(db, auth, org_id, task_before.story_id)
    old_status = task_before.status if task_before else None
    data = body.model_dump(exclude_unset=True)
    task = await repo.update(id, **data)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    # E-EVENTBUS P3 S9: task_completed → story assignee에게 알림
    if old_status != "done" and task.status == "done" and task.story_id:
        story_result = await db.execute(
            select(Story.assignee_id, Story.title, Story.org_id, Story.project_id).where(Story.id == task.story_id)
        )
        story_row = story_result.one_or_none()
        if story_row and story_row.assignee_id:
            await dispatch_notification(
                db,
                org_id=repo.org_id,
                event_type="task_completed",
                target_member_ids=[story_row.assignee_id],
                title=f"태스크 완료: {task.title}",
                body=f"스토리: {story_row.title}" if story_row.title else None,
                reference_type="task",
                reference_id=task.id,
                # S2: 멀티프로젝트 에이전트 assignee를 스토리 프로젝트로 정확 라우팅
                source_project_id=story_row.project_id,
                # story #1953(P1a-S3): task는 항상 story 소속(story_id NOT NULL) — 신규 조회
                # 없이 FK 그대로 payload에 실음(향후 story_detail 폴백 승격 발판).
                story_id=task.story_id,
                # story #2696: outbox 이관(동일 결함 클래스 예방).
                via_outbox=True,
            )
    await _attach_has_evidence(db, [task])
    await _attach_org_project_slugs(db, org_id, [task])
    return TaskResponse.model_validate(task)


@router.delete("/{id}", status_code=200)
async def delete_task(
    id: uuid.UUID,
    request: Request,
    repo: TaskRepository = Depends(_get_repo),
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    """E-SECURITY SEC-S1(story 70c9e92c) 확장: 까심 적대적 QA 발견 갭 봉쇄 — delete_story와
    동형으로 휴먼 전용화 + 삭제 감사(hard-delete의 에이전트 우회 벡터 차단)."""
    from app.models.deletion_audit import DeletionAuditLog
    from app.services.member_resolver import resolve_member

    resolved = await resolve_member(auth, org_id, session)
    if resolved.type != "human":
        # story 5041 — kept as an ask a person presses (see delete_story)
        from app.models.pm import Story
        from app.services import agent_action

        _asked = await repo.get(id)
        if _asked is None:
            raise HTTPException(status_code=404, detail="Task not found")
        _project_id = (await session.execute(select(Story.project_id).where(Story.id == _asked.story_id))).scalar_one_or_none()
        if _project_id is None:
            raise HTTPException(status_code=404, detail="Task not found")
        _decision = await agent_action.gate_agent_call(
            request, session, auth=auth, agent=resolved, org_id=org_id, project_id=_project_id, action_key="task.delete", target_label=_asked.title,
        )
        if _decision is not None:
            return _decision  # `auto` (the user's setting): no card — the call goes on, as the agent, under the agent's own rights
    task = await repo.get(id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    await _assert_task_project_access(session, auth, org_id, task.story_id)
    session.add(DeletionAuditLog(
        id=uuid.uuid4(), org_id=org_id, actor_id=resolved.id,
        entity_type="task", entity_id=id, entity_title=task.title,
    ))
    ok = await repo.delete(id)
    if not ok:
        raise HTTPException(status_code=404, detail="Task not found")
    return {"ok": True}
