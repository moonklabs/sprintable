import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id
from app.dependencies.database import get_db
from app.models.dependency import ITEM_TYPES
from app.models.pm import Goal, Sprint, Story
from app.repositories.dependency import DependencyRepository
from app.schemas.dependency import (
    DependencyCreate,
    DependencyGraphResponse,
    DependencyResponse,
    DependencyUpdate,
)
from app.services.agent_onboarding_config import resolve_locale_from_request
from app.services.dependency_graph import get_graph, would_create_cycle
from app.services.i18n_catalog import t
from app.services.project_auth import accessible_project_ids_in_org, has_project_access

router = APIRouter(prefix="/api/v2/dependencies", tags=["dependencies", "Work"])

# item_type → project-소속 모델. epic/sprint/story 셋 다 project_id 직접 컬럼(pm.py) — polymorphic
# 간접(task→story) 없음. dependency 자체엔 project_id가 없어 아이템→project로 해소해 게이팅한다.
_ITEM_MODEL = {"epic": Goal, "sprint": Sprint, "story": Story}


def _get_repo(
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> DependencyRepository:
    return DependencyRepository(session, org_id)


async def _item_project_id(
    session: AsyncSession, org_id: uuid.UUID, item_id: uuid.UUID, item_type: str
) -> uuid.UUID | None:
    model = _ITEM_MODEL[item_type]
    return (
        await session.execute(
            select(model.project_id).where(model.id == item_id, model.org_id == org_id)
        )
    ).scalar_one_or_none()


async def _assert_item_project_access(
    session: AsyncSession, user_id: uuid.UUID, org_id: uuid.UUID, item_id: uuid.UUID, item_type: str,
    locale: str,
) -> None:
    """dependency 대상 아이템(epic/sprint/story)의 실 project 접근권을 resource-actual 검증(404·존재
    비노출). dependency는 project_id 컬럼이 없어 아이템→project로 해소한다. 서브시스템 전체(create/
    delete/list/graph) 공통 게이트 — 반쪽 전환 금지(story aa365768·스캐너 #6).

    story #3786 — `locale`은 이미 각 라우트 함수가 `resolve_locale_from_request()`로 풀어 넘기는
    plain str(Header() DI 마커 없음 — 까심 QA CI FAILURE 원칙, i18n_catalog.py 모듈 docstring)."""
    project_id = await _item_project_id(session, org_id, item_id, item_type)
    if project_id is None or not await has_project_access(session, user_id, project_id, org_id):
        raise HTTPException(status_code=404, detail=t("dependencies.item_not_found", locale))


async def _items_project_map(
    session: AsyncSession, org_id: uuid.UUID, item_type: str, ids: list[uuid.UUID]
) -> dict[uuid.UUID, uuid.UUID]:
    """아이템 id 집합 → project_id 맵(graph 응답 필터용·배치 조회)."""
    if not ids:
        return {}
    model = _ITEM_MODEL[item_type]
    rows = (
        await session.execute(
            select(model.id, model.project_id).where(model.id.in_(ids), model.org_id == org_id)
        )
    ).all()
    return {row[0]: row[1] for row in rows}


@router.post("", response_model=DependencyResponse, status_code=201)
async def create_dependency(
    body: DependencyCreate,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
    locale: str | None = None,
    accept_language: str | None = Header(None, alias="Accept-Language"),
) -> DependencyResponse:
    """story #3786 — 라우트 진입점, `Header()` DI 마커는 여기서만 받는다(까심 QA CI FAILURE
    원칙 — 직접 호출하면 `Header` 객체가 그대로 새는 클래스, i18n_catalog.py 모듈 docstring
    참조). 직접-호출(realdb·유닛) 테스트는 `_create_dependency`를 불러야 한다."""
    return await _create_dependency(
        body, session=session, org_id=org_id, auth=auth,
        resolved_locale=resolve_locale_from_request(locale, accept_language),
    )


async def _create_dependency(
    body: DependencyCreate,
    *,
    session: AsyncSession,
    org_id: uuid.UUID,
    auth: AuthContext,
    resolved_locale: str,
) -> DependencyResponse:
    if body.item_type not in ITEM_TYPES:
        raise HTTPException(status_code=422, detail=f"item_type must be one of {sorted(ITEM_TYPES)}")
    if body.from_id == body.to_id:
        # story #3786(유나 定 §2) — explicit code(house 관례: admin_billing.py 등 {"code",
        # "message"} dict detail → main.py:282가 error.code로 실음). FE story-detail-panel.tsx가
        # 예전엔 message 문자열에서 "사이클"을 찾아 cycle/self-reference를 갈랐는데(en 로케일
        # 착지 순간 거짓이 되는 반창고, 파일 자체 주석도 인정) 이 code로 갈아탄다.
        raise HTTPException(
            status_code=422,
            detail={"code": "DEPENDENCY_SELF_REFERENCE", "message": t("dependencies.self_reference_not_allowed", resolved_locale)},
        )

    # 양쪽-아이템 게이트(AC1): from·to 둘 다 caller 접근권 있는 project의 아이템이어야 한다. 접근권
    # 없는 project의 아이템을 링크에 끼워 그 project 상태를 조작하는 것을 차단(cross-project 자체는
    # (a)설계상 허용이나 양쪽 모두 접근권 요구·반쪽 금지).
    user_id = uuid.UUID(auth.user_id)
    await _assert_item_project_access(session, user_id, org_id, body.from_id, body.item_type, resolved_locale)
    await _assert_item_project_access(session, user_id, org_id, body.to_id, body.item_type, resolved_locale)

    repo = DependencyRepository(session, org_id)

    if await repo.exists(body.from_id, body.to_id, body.item_type):
        raise HTTPException(status_code=409, detail=t("dependencies.already_exists", resolved_locale))

    # 사이클 탐지는 org-wide 유지(AC3 — cross-project 사이클도 잡아야 하므로 project-partition 금지).
    if await would_create_cycle(session, org_id, body.from_id, body.to_id, body.item_type):
        raise HTTPException(
            status_code=422,
            detail={"code": "DEPENDENCY_CYCLE", "message": t("dependencies.cycle_not_allowed", resolved_locale)},
        )

    # P0-04(doc trust-pipeline-be-design §4 훅②): trust_stage mutation 전 스냅샷(blocked 신호는 story
    # +blocks 타입만 영향 — to_id가 막히는 쪽).
    _trust_before = None
    if body.item_type == "story" and body.dep_type == "blocks":
        from app.services.trust_pipeline import compute_trust_facts

        _trust_before = await compute_trust_facts(session, org_id, body.to_id)

    dep = await repo.create(
        from_id=body.from_id,
        to_id=body.to_id,
        dep_type=body.dep_type,
        item_type=body.item_type,
    )

    if _trust_before is not None:
        from app.services.trust_pipeline import maybe_emit_trust_stage_changed

        await maybe_emit_trust_stage_changed(
            session, org_id, body.to_id, _trust_before,
            actor_id=user_id,  # member-id-lint: user-id-field — SSE 이벤트 payload용(비영속, 사람 이름 해소 소비처 없음, story #3370 2026-09-11 확認)
        )

    # story #3180 후속(카디르 QA REQUEST_CHANGES, PR#3593) — «attention.changed»는 FE가 수신
    # 즉시 my-actions를 재조회한다. get_db가 커밋을 핸들러 반환 後(implicit, app/dependencies/
    # database.py::get_db)로 미루므로, 여기서 커밋 前에 push하면 재조회가 아직 안 보이는 상태를
    # 읽어 마치 «해소 안 됐다»처럼 보이는 창이 생긴다 — 폴백 폴링이 그 실패를 가려 조용히
    # 넘어가던 것(REQUEST_CHANGES 근거). 이 라우트는 이 지점 이후 추가 쓰기가 없으므로 명시
    # commit으로 반환-前 확定 후에만 push한다(session async_session_factory는 expire_on_commit
    # =False라 이후 model_validate(dep) 접근에 안전 — app/core/database.py 확認).
    if body.item_type == "story" and body.dep_type == "blocks":
        from app.services.attention_events import notify_attention_changed

        await session.commit()
        # story 5226 — right after the commit and BEFORE the refresh: the refresh takes a connection again, and the notice needs one of its own.
        await notify_attention_changed(org_id)
        # story 50662d49(commit-then-model_validate refresh lint, 카디르 QA 재지적) — commit
        # 직후 model_validate 前 명시 refresh. expire_on_commit=False라 즉시 크래시는 안 나지만
        # (MissingGreenlet류) 이 레포 성문 규칙은 그 안전판에 기대지 말고 항상 refresh하라는
        # 것 — 다른 세션/인스턴스가 commit 사이에 같은 행을 바꿨을 stale-read 가능성까지 닫는다.
        await session.refresh(dep)

    return DependencyResponse.model_validate(dep)


@router.get("", response_model=list[DependencyResponse])
async def list_dependencies(
    item_type: str = Query(...),
    item_id: uuid.UUID = Query(...),
    repo: DependencyRepository = Depends(_get_repo),
    auth: AuthContext = Depends(get_current_user),
    locale: str | None = None,
    accept_language: str | None = Header(None, alias="Accept-Language"),
) -> list[DependencyResponse]:
    """story #3786 — Header() DI는 이 진입점에서만. 직접-호출 테스트는 `_list_dependencies`를
    불러야 한다."""
    return await _list_dependencies(
        item_type, item_id, repo=repo, auth=auth,
        resolved_locale=resolve_locale_from_request(locale, accept_language),
    )


async def _list_dependencies(
    item_type: str,
    item_id: uuid.UUID,
    *,
    repo: DependencyRepository,
    auth: AuthContext,
    resolved_locale: str,
) -> list[DependencyResponse]:
    if item_type not in ITEM_TYPES:
        raise HTTPException(status_code=422, detail=f"item_type must be one of {sorted(ITEM_TYPES)}")
    # 조회 아이템의 project 접근권(AC2·read exposure 봉인) — 접근권 없는 아이템의 의존성 로스터 차단.
    await _assert_item_project_access(repo.session, uuid.UUID(auth.user_id), repo.org_id, item_id, item_type, resolved_locale)
    deps = await repo.list_by_item(item_id, item_type)
    return [DependencyResponse.model_validate(d) for d in deps]


@router.patch("/{id}", response_model=DependencyResponse)
async def update_dependency(
    id: uuid.UUID,
    body: DependencyUpdate,
    repo: DependencyRepository = Depends(_get_repo),
    auth: AuthContext = Depends(get_current_user),
    locale: str | None = None,
    accept_language: str | None = Header(None, alias="Accept-Language"),
) -> DependencyResponse:
    """story #2258 AC3: 대기 해제 조건(dep_type) «수정» — 생성+삭제로 흉내내지 않는다(같은 id·
    created_at 보존, 감사 기록이 「삭제 후 생성」이 아니라 「수정」으로 남는다). create/delete와
    동일하게 양쪽-아이템 project 접근권 게이트(반쪽 금지) + trust_pipeline 훅 유지.

    story #3786 — Header() DI는 이 진입점에서만(까심 QA CI FAILURE 원칙). 직접-호출 테스트는
    `_update_dependency`를 불러야 한다."""
    return await _update_dependency(
        id, body, repo=repo, auth=auth,
        resolved_locale=resolve_locale_from_request(locale, accept_language),
    )


async def _update_dependency(
    id: uuid.UUID,
    body: DependencyUpdate,
    *,
    repo: DependencyRepository,
    auth: AuthContext,
    resolved_locale: str,
) -> DependencyResponse:
    dep = await repo.get(id)
    if dep is None:
        raise HTTPException(status_code=404, detail=t("dependencies.not_found", resolved_locale))
    user_id = uuid.UUID(auth.user_id)
    await _assert_item_project_access(repo.session, user_id, repo.org_id, dep.from_id, dep.item_type, resolved_locale)
    await _assert_item_project_access(repo.session, user_id, repo.org_id, dep.to_id, dep.item_type, resolved_locale)

    # P0-04: dep_type 변경으로 blocks 여부가 어느 방향으로든 뒤집힐 수 있어(depends_on→blocks도
    # blocks→depends_on도) create/delete와 달리 "old이거나 new이거나 blocks"로 넓게 게이트한다.
    _trust_before = None
    if dep.item_type == "story" and (dep.dep_type == "blocks" or body.dep_type == "blocks"):
        from app.services.trust_pipeline import compute_trust_facts

        _trust_before = await compute_trust_facts(repo.session, repo.org_id, dep.to_id)

    updated = await repo.update_dep_type(id, body.dep_type)
    if updated is None:
        raise HTTPException(status_code=404, detail=t("dependencies.not_found", resolved_locale))

    if _trust_before is not None:
        from app.services.trust_pipeline import maybe_emit_trust_stage_changed

        await maybe_emit_trust_stage_changed(
            repo.session, repo.org_id, dep.to_id, _trust_before,
            actor_id=user_id,  # member-id-lint: user-id-field — SSE 이벤트 payload용(비영속, 사람 이름 해소 소비처 없음, story #3370 2026-09-11 확認)
        )

    # story #3180 후속(카디르 QA REQUEST_CHANGES, PR#3593) — commit-then-publish로 정렬(create_
    # dependency와 동일 근거 — 이 지점 이후 추가 쓰기 없음, expire_on_commit=False라 이후
    # model_validate(updated) 접근 안전).
    if dep.item_type == "story" and (dep.dep_type == "blocks" or body.dep_type == "blocks"):
        from app.services.attention_events import notify_attention_changed

        await repo.session.commit()
        # story 5226 — right after the commit and BEFORE the refresh: the refresh takes a connection again, and the notice needs one of its own.
        await notify_attention_changed(repo.org_id)
        # story 50662d49(commit-then-model_validate refresh lint) — create_dependency와 동형.
        await repo.session.refresh(updated)

    return DependencyResponse.model_validate(updated)


@router.delete("/{id}", status_code=200)
async def delete_dependency(
    id: uuid.UUID,
    repo: DependencyRepository = Depends(_get_repo),
    auth: AuthContext = Depends(get_current_user),
    locale: str | None = None,
    accept_language: str | None = Header(None, alias="Accept-Language"),
) -> dict:
    """story #3786 — Header() DI는 이 진입점에서만(까심 QA CI FAILURE 원칙). 직접-호출 테스트는
    `_delete_dependency`를 불러야 한다."""
    return await _delete_dependency(
        id, repo=repo, auth=auth,
        resolved_locale=resolve_locale_from_request(locale, accept_language),
    )


async def _delete_dependency(
    id: uuid.UUID,
    *,
    repo: DependencyRepository,
    auth: AuthContext,
    resolved_locale: str,
) -> dict:
    # 대상 dependency를 선조회해 from·to 양쪽 아이템 project 접근권을 사전검증(AC1). id+org로만 잡던
    # 것을 양쪽-아이템 게이트로(반쪽 금지). dep 미존재 시 404.
    dep = await repo.get(id)
    if dep is None:
        raise HTTPException(status_code=404, detail=t("dependencies.not_found", resolved_locale))
    user_id = uuid.UUID(auth.user_id)
    await _assert_item_project_access(repo.session, user_id, repo.org_id, dep.from_id, dep.item_type, resolved_locale)
    await _assert_item_project_access(repo.session, user_id, repo.org_id, dep.to_id, dep.item_type, resolved_locale)

    # P0-04(doc trust-pipeline-be-design §4 훅②): trust_stage mutation 전 스냅샷.
    _trust_before = None
    if dep.item_type == "story" and dep.dep_type == "blocks":
        from app.services.trust_pipeline import compute_trust_facts

        _trust_before = await compute_trust_facts(repo.session, repo.org_id, dep.to_id)

    ok = await repo.delete(id)
    if not ok:
        raise HTTPException(status_code=404, detail=t("dependencies.not_found", resolved_locale))

    if _trust_before is not None:
        from app.services.trust_pipeline import maybe_emit_trust_stage_changed

        await maybe_emit_trust_stage_changed(
            repo.session, repo.org_id, dep.to_id, _trust_before,
            actor_id=user_id,  # member-id-lint: user-id-field — SSE 이벤트 payload용(비영속, 사람 이름 해소 소비처 없음, story #3370 2026-09-11 확認)
        )

    # story #3180 후속(카디르 QA REQUEST_CHANGES, PR#3593) — commit-then-publish로 정렬(위
    # create/update와 동일 근거). 삭제된 `dep`은 model_validate 대상이 아니라 여기선 그냥
    # {"ok": True} 반환이라 커밋 순서가 응답 직렬화에 영향 없음 — push 타이밍만의 문제.
    if dep.item_type == "story" and dep.dep_type == "blocks":
        from app.services.attention_events import notify_attention_changed

        await repo.session.commit()
        await notify_attention_changed(repo.org_id)

    return {"ok": True}


@router.get("/graph", response_model=DependencyGraphResponse)
async def dependency_graph(
    item_type: str = Query(...),
    item_id: uuid.UUID | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
    locale: str | None = None,
    accept_language: str | None = Header(None, alias="Accept-Language"),
) -> DependencyGraphResponse:
    """story #3786 — Header() DI는 이 진입점에서만. 직접-호출 테스트는 `_dependency_graph`를
    불러야 한다."""
    return await _dependency_graph(
        item_type, item_id, session=session, org_id=org_id, auth=auth,
        resolved_locale=resolve_locale_from_request(locale, accept_language),
    )


async def _dependency_graph(
    item_type: str,
    item_id: uuid.UUID | None,
    *,
    session: AsyncSession,
    org_id: uuid.UUID,
    auth: AuthContext,
    resolved_locale: str,
) -> DependencyGraphResponse:
    if item_type not in ITEM_TYPES:
        raise HTTPException(status_code=422, detail=f"item_type must be one of {sorted(ITEM_TYPES)}")
    user_id = uuid.UUID(auth.user_id)
    if item_id is not None:
        await _assert_item_project_access(session, user_id, org_id, item_id, item_type, resolved_locale)

    item_ids = [item_id] if item_id else None
    # 그래프/사이클 계산은 org-wide 유지(AC3) — 응답만 caller-accessible project로 필터해 접근권 없는
    # project의 노드·엣지를 노출하지 않는다(graph read-exposure 봉인).
    nodes, edges = await get_graph(session, org_id, item_type, item_ids)
    accessible = set(await accessible_project_ids_in_org(session, user_id, org_id))
    node_project = await _items_project_map(session, org_id, item_type, nodes)
    visible = {n for n in nodes if node_project.get(n) in accessible}
    visible_nodes = [n for n in nodes if n in visible]
    visible_edges = [
        e for e in edges
        if uuid.UUID(e["from_id"]) in visible and uuid.UUID(e["to_id"]) in visible
    ]
    return DependencyGraphResponse(item_type=item_type, nodes=visible_nodes, edges=visible_edges)
