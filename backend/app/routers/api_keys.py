import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import (
    AuthContext,
    GatewayAuth,
    gateway_commit_guard,
    get_current_user,
    get_current_user_or_gateway,
    get_verified_org_id,
    get_verified_org_id_or_gateway,
)
from app.dependencies.database import get_db
from app.dependencies.ownership import assert_agent_owner, assert_agent_owner_mutable
from app.repositories.api_key import ApiKeyRepository
from app.schemas.api_key import (
    ApiKeyCreatedResponse,
    ApiKeyResponse,
    ApiKeyUsageLogResponse,
    ApiKeyUsageSummaryResponse,
    CreateApiKeyRequest,
    RotateApiKeyRequest,
)
from app.services.agent_api_key_usage import (
    DEFAULT_LIST_LIMIT,
    DEFAULT_SUMMARY_DAYS,
    MAX_SUMMARY_DAYS,
    list_api_key_usage,
    summarize_api_key_usage,
)
from app.services import gateway_agent_keys
from app.services.recruit_service import acquire_agent_mutation_lock

router = APIRouter(prefix="/api/v2", tags=["api-keys", "Organization"])


def _get_repo(session: AsyncSession = Depends(get_db)) -> ApiKeyRepository:
    return ApiKeyRepository(session)


@router.post("/api-keys/rotate", response_model=ApiKeyCreatedResponse, status_code=201)
async def rotate_api_key(
    body: RotateApiKeyRequest,
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    repo: ApiKeyRepository = Depends(_get_repo),
    session: AsyncSession = Depends(get_db),
) -> ApiKeyCreatedResponse:
    """story 561fd294(CRITICAL 보안): cross-org IDOR fix — 자매 3엔드포인트(list/create/revoke)와
    달리 이 엔드포인트만 org_id dependency 자체가 없어 ``repo.get(body.api_key_id)``이 org 무관
    글로벌 lookup이었다 — 인증만 되면 타 org api_key_id로 그 키를 회전시켜 새 평문 시크릿을 탈취
    할 수 있었다(크로스-테넌트, prod 실존 확認). 자매 엔드포인트와 동일하게
    ``assert_agent_owner``로 대상 키가 가리키는 agent가 호출자의 org 소속(+생성자 or org
    admin/owner)인지 검증 — lock/rotate 전에 반드시 통과해야 한다."""
    existing = await repo.get(body.api_key_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="API key not found")
    await assert_agent_owner_mutable(existing.team_member_id, session, org_id, uuid.UUID(auth.user_id))
    # E-RECRUIT S3 QA 재QA 잔여1건(크로스엔드포인트 레이스): recruit_agent()와 같은 agent-scoped
    # lock을 여기도 걸어 동시 rotate가 CAS 손실→AssertionError→500으로 새는 걸 막는다(PO 선호안 a).
    await acquire_agent_mutation_lock(session, existing.team_member_id)
    result = await repo.rotate(body.api_key_id)
    if result is None:
        raise HTTPException(status_code=404, detail="API key not found")
    new_key, plaintext = result
    # E-MSG-POLICY S2: rotate 시에도 creator allow_list entry 보장(멱등 — 기존 entry 보존, 중복 없음).
    from app.services.agent_message_policy import ensure_creator_allowlisted
    await ensure_creator_allowlisted(session, new_key.team_member_id)
    data = ApiKeyResponse.model_validate(new_key)
    return ApiKeyCreatedResponse(**data.model_dump(), api_key=plaintext)


@router.get("/api-keys/{key_id}/logs", response_model=list[ApiKeyUsageLogResponse])
async def list_api_key_logs(
    key_id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    repo: ApiKeyRepository = Depends(_get_repo),
    limit: int = Query(DEFAULT_LIST_LIMIT, ge=1, le=200),
) -> list[ApiKeyUsageLogResponse]:
    """story #2087 — FE `apps/web/src/app/api/api-keys/[id]/logs/route.ts`가 그동안 가리키던
    죽은 경로를 살린다. 자매 엔드포인트(rotate/list/create/revoke)와 동일하게
    ``assert_agent_owner``로 대상 키의 소유(호출자 org+생성자 or org admin/owner)를
    먼저 확認한다(story 561fd294 IDOR 교훈 — org_id dependency·ownership 검증 없이 열면
    타 org 키의 사용 이력이 그대로 샌다)."""
    existing = await repo.get(key_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="API key not found")
    await assert_agent_owner(existing.team_member_id, session, org_id, uuid.UUID(auth.user_id))
    logs = await list_api_key_usage(session, key_id, limit=limit)
    return [ApiKeyUsageLogResponse.model_validate(log) for log in logs]


@router.get("/api-keys/{key_id}/usage-summary", response_model=ApiKeyUsageSummaryResponse)
async def api_key_usage_summary(
    key_id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    repo: ApiKeyRepository = Depends(_get_repo),
    days: int = Query(DEFAULT_SUMMARY_DAYS, ge=1, le=MAX_SUMMARY_DAYS),
) -> ApiKeyUsageSummaryResponse:
    """story #4546 AC3 — where one key's calls came from: through our MCP client vs direct, top paths · tools · client addresses.
    The same gate as the row list above (assert_agent_owner: the caller's org + the agent's creator or an org owner/admin) — it
    summarises exactly the rows that list already shows them."""
    existing = await repo.get(key_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="API key not found")
    await assert_agent_owner(existing.team_member_id, session, org_id, uuid.UUID(auth.user_id))
    return ApiKeyUsageSummaryResponse(**await summarize_api_key_usage(session, key_id, days=days))


@router.get("/agents/{agent_id}/api-keys", response_model=list[ApiKeyResponse])
async def list_agent_api_keys(
    agent_id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5236: one of the three key routes a gateway session may call (the person's own path below is as it was)
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
    repo: ApiKeyRepository = Depends(_get_repo),
) -> list[ApiKeyResponse]:
    if isinstance(auth, GatewayAuth):
        return await gateway_agent_keys.list_keys(session, repo, auth, org_id, agent_id)
    await assert_agent_owner(agent_id, session, org_id, uuid.UUID(auth.user_id))
    keys = await repo.list_by_member(agent_id)
    return [ApiKeyResponse.model_validate(k) for k in keys]


@router.post("/agents/{agent_id}/api-keys", response_model=ApiKeyCreatedResponse, status_code=201, dependencies=[Depends(gateway_commit_guard)])   # story 5236: a gateway session's commit asks its line again
async def create_agent_api_key(
    agent_id: uuid.UUID,
    body: CreateApiKeyRequest,
    response: Response,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
    repo: ApiKeyRepository = Depends(_get_repo),
) -> ApiKeyCreatedResponse:
    if isinstance(auth, GatewayAuth):
        return await gateway_agent_keys.issue_key(
            session, repo, auth, org_id, agent_id, scope=body.scope, expires_at=body.expires_at, request_handle=body.request_handle, response=response,
        )
    await assert_agent_owner_mutable(agent_id, session, org_id, uuid.UUID(auth.user_id))
    # story #2944(PO 정책 확定, 카디르 HIGH 발견 후속) — 「발급=교체」 통일: 이 엔드포인트가
    # 예전엔 기존 활성 키 확인 없이 무조건 신규 발급이라 다건 활성 키가 합법으로 생겼다(2941의
    # 다중 키 방어는 그 결과를 다루는 임시 봉합, 이건 유입 자체를 막는 정본). FE
    # (agent-api-key-manager.tsx)도 이미 이 의도(활성 키 있으면 revoke-확認 다이얼로그)로 설계돼
    # 있었다 — 서버가 그 의도를 원자적으로 강제한다. rotate()와 같은 agent-scoped lock으로
    # recruit_agent()/rotate와도 직렬화(크로스엔드포인트 레이스 봉인, 기존 컨벤션 재사용).
    await acquire_agent_mutation_lock(session, agent_id)
    await repo.revoke_all_active(agent_id)
    key, plaintext = await repo.create(
        team_member_id=agent_id,
        scope=body.scope,
        expires_at=body.expires_at,
    )
    # E-MSG-POLICY S2: creator를 agent allow_list에 자동 등록(멱등).
    from app.services.agent_message_policy import ensure_creator_allowlisted
    await ensure_creator_allowlisted(session, agent_id)
    data = ApiKeyResponse.model_validate(key)
    return ApiKeyCreatedResponse(**data.model_dump(), api_key=plaintext)


@router.delete("/agents/{agent_id}/api-keys/{key_id}", status_code=200, dependencies=[Depends(gateway_commit_guard)])   # story 5236: a gateway session's commit asks its line again
async def revoke_agent_api_key(
    agent_id: uuid.UUID,
    key_id: uuid.UUID,
    request_handle: str | None = Query(default=None, pattern=r"^[0-9a-f]{32}$"),     # story 5236: the retry of a connected computer names the request the owner's phone said yes to (a person's call ignores it)
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
    repo: ApiKeyRepository = Depends(_get_repo),
) -> dict:
    if isinstance(auth, GatewayAuth):
        return await gateway_agent_keys.revoke_key(session, repo, auth, org_id, agent_id, key_id, request_handle=request_handle)
    await assert_agent_owner_mutable(agent_id, session, org_id, uuid.UUID(auth.user_id))
    key = await repo.get(key_id)
    if key is None or key.team_member_id != agent_id:
        raise HTTPException(status_code=404, detail="API key not found for this agent")
    result = await repo.revoke(key_id)
    if result is None:
        raise HTTPException(status_code=404, detail="API key not found")
    return {"ok": True}
