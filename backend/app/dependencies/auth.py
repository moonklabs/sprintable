from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import Depends, Header, HTTPException, Query, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import func, select, union, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import async_session_factory
from app.core.security import JWTError, decode_jwt, hash_token
from app.dependencies.database import get_db
from app.services.au_metering import STREAMING_PATHS as _AU_STREAMING_PATHS

logger = logging.getLogger(__name__)

bearer_scheme = HTTPBearer(auto_error=False)


@dataclass
class AuthContext:
    user_id: str
    email: str | None
    claims: dict
    org_id: str | None = field(default=None)


@dataclass
class GatewayAuth(AuthContext):
    """story 5216 (S4a) — the AuthContext of a request that came in on a GATEWAY session, built in one place (`_resolve_gateway_session`) from what the database says NOW. Nothing a request carries can
    make one. The `claims` are those a route reads for a person (`app_metadata.org_id` · `role` · `project_id`), filled from the current line — the role is the `min()` of organization · project · the binding."""
    binding_id: uuid.UUID | None = None
    generation: int | None = None
    project_id: uuid.UUID | None = None
    role: str | None = None
    token_claims: dict | None = None   # the token's own `sub` + `gw`: what the later reads of the SAME line (the stream's rechecks · the commit-time check) ask the database with


@dataclass
class ServerIssuedAuth(AuthContext):
    """story #4846 — an AuthContext that only SERVER code builds, for a message or notice the server itself issues (the system publisher's automatic
    notices, an operator alert, the repeat scheduler, a server-executed chat command). `get_current_user` and every other dependency return a plain
    `AuthContext`, never this class, and nothing a request carries (key, header, body, token claims) can make one — which is why the checks that must not
    stop the server's own voice (the agent's-project term of a room, AC12) test `isinstance(auth, ServerIssuedAuth)` and NOT a string in the claims."""


@dataclass
class RecipeBoundAuth(AuthContext):
    """story #4846 (AC12) — an AuthContext that only SERVER code builds, in ONE place: the recipe publish (`_publish_registry_event_core`), after it has
    checked that THIS agent is bound to THIS recipe (an organization-wide binding, or a binding of the work item's project while the agent still holds that
    project). The agent stays the sender; what the mark does is let that one notice past the room's «an agent needs the room's project» term, for a room of
    `bound_project_id` and no other. The binding is a setting the user gave the agent themselves, so it is the ground of the notice; revoking the project
    takes the project binding's notices away with it. Like `ServerIssuedAuth`, no dependency returns this class and nothing a request carries can make one,
    so the term tests `isinstance` and never a string in the claims."""

    bound_project_id: uuid.UUID | None = None


async def _persist_first_auth_seen(
    member_id: uuid.UUID, org_id: str | None, project_id: str | None,
    transport: str | None = None,
) -> None:
    """OB-4b: 첫 인증 1회 ``first_auth_seen`` — caller 세션 commit 여부와 **무관하게** persist.

    E-MCP-OPT S5(#5): 이 인증 경로(API키)는 REST 전반의 공용 진입점이라 ``transport``(stdio/http)를
    자체적으론 전혀 알 수 없다 — MCP 클라이언트(``sprintable_mcp``)가 자기 신고하는
    ``X-MCP-Transport`` 헤더(``get_current_user``가 읽어 여기로 전달)만이 유일한 신호. 헤더 미전송
    (구버전 클라이언트·MCP 아닌 직접 API 호출)이면 기존 하드코딩과 동일하게 ``"stdio"`` 로 폴백
    (레거시 무회귀 — 관측용 필드일 뿐 인가에 쓰이지 않음).

    ⚠️ streaming auth(``get_current_user_streaming``)는 세션을 commit 없이 close 하므로 caller-session
    emit 은 rollback 으로 미persist(V2 통일로 에이전트 첫 인증이 ``/agent/stream`` 인 게 가장 흔함) →
    **전용 committed 세션**에서 persist.

    ⚠️ RC-1(산티아고 concurrency, story #2457 이전 히스토리): 과거엔 caller ``_resolve_api_key``
    가 caller ``db`` 세션에서 api_key row 를 dirty 로 들고 있어(``last_used_at`` 갱신, autoflush
    가 다음 조회 시 그 row lock 획득), 이 _persist 가 같은 api_key row 를 건드리면 **cross-connection
    데드락**(전용 세션이 caller lock 대기 ↔ caller 는 이 await 끝나야 close) 위험이 있었다 →
    **api_key row 를 일절 건드리지 않는다.** dedup 은 ``onboarding_events`` 존재로 판정하고,
    동시 첫 인증은 agent-scoped advisory xact lock 으로 직렬화(TOCTOU 중복 emit 방지). 인증
    무중단(fail-silent). (story #2457로 caller ``db`` 세션의 api_key dirty-set 자체가 없어져
    이 데드락 전제는 현재 존재하지 않지만, api_key row 무접촉은 이 함수의 최소 책임 원칙으로도
    유지한다 — 실 last_used_at 갱신은 아래 ``_touch_api_key_last_used`` 전담.)
    """
    from app.core.database import async_session_factory
    from app.models.onboarding_event import OnboardingEvent
    from app.services.onboarding_funnel import record_onboarding_event
    try:
        async with async_session_factory() as s:
            # 동시 첫인증 직렬화(check-then-insert TOCTOU) — agent-scoped advisory xact lock(api_key 무접촉).
            await s.execute(
                select(func.pg_advisory_xact_lock(func.hashtext(f"onboarding_first_auth:{member_id}")))
            )
            exists = (await s.execute(
                select(OnboardingEvent.id).where(
                    OnboardingEvent.agent_id == member_id,
                    OnboardingEvent.event == "first_auth_seen",
                ).limit(1)
            )).first()
            if exists is not None:
                return  # 이미 첫 인증 기록(경로 무관·idempotent dedup)
            await record_onboarding_event(
                s, event="first_auth_seen", agent_id=member_id,
                org_id=(uuid.UUID(org_id) if org_id else None),
                project_id=(uuid.UUID(project_id) if project_id else None),
                runtime="claude-code", transport=(transport or "stdio"),
            )
            await s.commit()
    except Exception:
        logger.warning("first_auth_seen persist failed agent=%s", member_id, exc_info=True)


_LAST_USED_AT_THROTTLE = timedelta(minutes=5)


async def _touch_api_key_last_used(api_key_id: uuid.UUID) -> None:
    """story #2457(§6 primary 풀 고갈 근본원인): 부하 中 pg_stat_activity 실측(PO probe,
    2026-08-05) — ``last_used_at`` 갱신을 caller ``db``(primary) 세션에서 dirty-set 하면
    그 row-lock 이 caller 트랜잭션 커밋(=응답 전체 완료)까지 유지된다. 20개 시드 identity가
    공유되는 부하테스트에서 ~44 세션이 이 row-lock 대기로 막혀 있었다(같은 row 재사용이
    prod 보다 과장되긴 하나, «읽기 요청도 last_used_at UPDATE 로 primary 커넥션을 응답
    끝까지 문다»는 구조 자체는 prod에도 동일).

    ``_persist_first_auth_seen``(OB-4b)과 동형으로 전용 세션 + 단독 짧은 트랜잭션으로
    분리 — lock hold를 이 UPDATE 자체의 찰나로 줄인다. 인증 무중단(fail-silent).
    """
    from app.models.api_key import ApiKey
    try:
        async with async_session_factory() as s:
            await s.execute(
                update(ApiKey).where(ApiKey.id == api_key_id).values(last_used_at=datetime.now(timezone.utc))
            )
            await s.commit()
    except Exception:
        logger.warning("_touch_api_key_last_used failed api_key_id=%s", api_key_id, exc_info=True)


# story 4739 — what an AGENT key's 401 says in a closed word (a response header; the status and the `detail` text are unchanged — MCP, the web and realtime read those).
# The desktop daemon reads it to tell «this key is gone for good» from «this agent cannot act right now» (stopped on the web · removed): the same words the open stream's
# closing `access_revoked` frame carries (`stream_access.py`). A 401/403 without the header is UNKNOWN to the reader — never a revocation by itself.
AUTH_REASON_HEADER = "X-Sprintable-Auth-Reason"
AUTH_REASON_KEY_REVOKED = "key_revoked"  # no live key by this hash (unknown · revoked · expired — the lookup cannot tell them apart, and none of them comes back)
AUTH_REASON_AGENT_INACTIVE = "agent_inactive"  # the key is live but its agent is not (stopped on the web · deleted · no project access): it can come back


def _agent_key_401(detail: str, reason: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail, headers={AUTH_REASON_HEADER: reason})


async def _member_missing_401(db: AsyncSession, api_key: object) -> HTTPException:
    """«API key member not found» — the key was live when it was read, but its agent is not. The two are separate reads: a disconnect commits the key's revocation AND the
    agent's deactivation together, and may land between them — then the agent is inactive BECAUSE the key was revoked, and saying `agent_inactive` (can come back) would make the
    daemon retry a key that never will. So the key is read once more and a key that is no longer live says `key_revoked` (codex 4739). Revoked after this read as well: the next
    request says it."""
    from app.models.api_key import ApiKey

    now = datetime.now(timezone.utc)
    live = (await db.execute(
        select(ApiKey.id).where(ApiKey.id == api_key.id, ApiKey.revoked_at.is_(None), (ApiKey.expires_at.is_(None)) | (ApiKey.expires_at > now))  # type: ignore[attr-defined]
    )).first() is not None
    return _agent_key_401("API key member not found", AUTH_REASON_AGENT_INACTIVE if live else AUTH_REASON_KEY_REVOKED)


async def _release_pooled_connection(db: AsyncSession) -> None:
    """story 5129 — give the pooled connection back BEFORE asking the pool for another one.

    `_resolve_api_key` reads with `db` (one pooled connection, held until the transaction ends) and then writes on its own short
    sessions (a failed key's ledger row · the first-auth event · `last_used_at` · the usage row), each of which needs a SECOND
    connection from the same pool. A restart makes every agent reconnect at once: when the connections held by the first reads
    reach the pool size, every request holds one and waits for the second until the pool's wait runs out — the pool is full of
    requests waiting on each other, and `/health` (one more pooled `SELECT 1`) waits behind them (prod 12-03: 30/30 for minutes,
    the deployer's health check failed, the new release was rolled back). A read-only transaction ends with a ROLLBACK (nothing to
    keep); the caller's session is private to the auth call, so nothing else reads it afterwards."""
    await db.rollback()


async def _resolve_api_key(
    raw_key: str, db: AsyncSession, transport: str | None = None,
    request: Request = None,  # type: ignore[assignment]
    *, release_before_side_writes: bool = True,
) -> AuthContext:
    """sk_live_* API key를 DB에서 조회하여 AuthContext 반환.

    story #2295 갭 후속(2026-08-17, 페드루 PO 판정) — realtime-gateway가 backplane=redis일 때
    (현재 dev/prod 실값) pg_pubsub.listen_loop()가 아예 안 떠서 그 신호에 기댄 readiness가
    영구 fail-open이었다(원 인시던트 2026-07-28을 실제로 재현 못 함이 드러난 갭). 그라운딩
    결과 — cloud-sql-proxy가 죽으면 실제로 망가지는 건 이 함수(신규 SSE 연결마다 agent API키
    인증이 DB 왕복)다: 원 인시던트의 실증상("신규 연결만 거부·기존 스트림 유지")과 정합.

    아래 db.execute()만 감싼다(그 밑 `if not api_key: raise 401`은 DB가 멀쩡히 응답했는데
    키가 틀린 정상 인증실패라 readiness 신호와 무관 — 틀린 키가 UNHEALTHY를 만들면 안 된다,
    PO 명시 조건). auth.py는 backend/realtime 공유 파일이라 이 계측은 backend에도 걸리지만
    무해(어떤 LB도 backend `/ready`를 안 본다 — story #2295가 그 표면 자체는 이미 노출해 둠)."""
    from app.models.api_key import ApiKey
    from app.models.team import TeamMember

    key_hash = hash_token(raw_key)
    now = datetime.now(timezone.utc)

    try:
        result = await db.execute(
            select(ApiKey)
            .where(ApiKey.key_hash == key_hash)
            .where(ApiKey.revoked_at.is_(None))
            .where((ApiKey.expires_at.is_(None)) | (ApiKey.expires_at > now))
        )
    except Exception as exc:
        from app.services import realtime_readiness
        realtime_readiness.mark_disconnected(f"{type(exc).__name__}: {exc}")
        raise
    from app.services import realtime_readiness
    realtime_readiness.mark_connected()

    api_key = result.scalar_one_or_none()
    if not api_key:
        # story #2836 — 이 401이 어떤 표면에도 안 뜨던 것(유나 6시간+ 침묵·미르코 revoke 실사고)의
        # 근본원인. 원장 기록은 자기 세션(caller는 곧 401 예외로 rollback)+실패해도 401 자체는
        # 절대 안 막는다(agent_auth_failure.py docstring 참고).
        from app.services.agent_auth_failure import record_auth_failure
        if release_before_side_writes:
            await _release_pooled_connection(db)  # story 5129 — the ledger row below takes its own connection: do not hold two
        await record_auth_failure(raw_key)
        raise _agent_key_401("Invalid API key", AUTH_REASON_KEY_REVOKED)

    # OB-4b seam(first_auth_seen): 이 키의 최초 인증(last_used_at None)을 갱신 전 캡처 — 1회 dedup.
    # api_key 경로 = 에이전트 인증(휴먼은 JWT). 실제 emit 은 member_id/org_id 해소 후(return 직전).
    _first_auth_seen = api_key.last_used_at is None
    # story #2457: caller `db`(primary) 세션에서 더 이상 dirty-set 하지 않는다(autoflush가
    # 다음 SELECT 前 UPDATE를 내보내 caller 커밋까지 row-lock을 물던 것이 primary 풀 고갈의
    # 지배 원인이었다 — pg_stat_activity 실측 확認). 스로틀(5분)도 여기서 메모리 값으로
    # 판정해 대부분의 요청은 아래 _touch_api_key_last_used 호출 자체를 스킵한다.
    _needs_touch = api_key.last_used_at is None or (now - api_key.last_used_at) > _LAST_USED_AT_THROTTLE
    scope: list[str] = api_key.scope or ["read", "write"]
    api_key_id = api_key.id  # story 5129 — read once: the transaction ends below and an ORM row is not read after that

    # AC3-1: 신원 해소를 플래그로 cut. ⚠️ 생명선 — 0075 1:1(member.id=team_member.id)로
    # user_id 동일 = 무중단. 기본 off(레거시), 실 에이전트 무중단 실증 후 단계 on.
    from app.core.config import settings as _settings
    if _settings.member_ssot_apikey_cut:
        # anchor cut: members.id 기반.
        from app.models.member import AgentProjectProfile, Member
        from app.models.project_access import ProjectAccess
        m = (await db.execute(
            select(Member).where(
                Member.id == api_key.member_id,
                Member.type == "agent",
                Member.is_active.is_(True),
                Member.deleted_at.is_(None),
            )
        )).scalar_one_or_none()
        if not m:
            raise await _member_missing_401(db, api_key)
        # 기본 project = legacy(team_members ORDER BY project_id LIMIT 1)와 동치 해소. team_members 뷰(0110)의
        # 에이전트 set = agent_project_profiles(profile) ∪ project_access(permission='granted', grant-only).
        # profile 만 보면 grant-only 최소 project_id 누락 → cut 후 기본프로젝트 드리프트(까심 BLOCKER). 두 anchor
        # 소스 UNION 후 project_id ASC 로 legacy 와 동일 set·정렬 → 전 agent 드리프트 0(behavior-preserving).
        _proj_union = union(
            select(AgentProjectProfile.project_id).where(AgentProjectProfile.member_id == m.id),
            select(ProjectAccess.project_id).where(
                ProjectAccess.member_id == m.id, ProjectAccess.permission == "granted"
            ),
        ).subquery()
        proj = (await db.execute(
            select(_proj_union.c.project_id).order_by(_proj_union.c.project_id.asc()).limit(1)
        )).scalar_one_or_none()
        # legacy 는 team_members 행이 없으면(=접근 프로젝트 0) 401(아래 else 분기). cut-on 도 동치로 401 —
        # union 이 비면(profile·grant 모두 없음) 인증 거부(무프로젝트 키를 project_id=None 으로 통과시키면
        # legacy 대비 인증 widening). 까심 finding①.
        if proj is None:
            raise await _member_missing_401(db, api_key)
        member_id = m.id
        org_id = str(m.org_id)
        project_id = str(proj)
    else:
        # 레거시: team_members 경로.
        # team_members 는 0088 이후 projection VIEW라 멀티프로젝트 에이전트(org-level grant)는
        # 같은 id 로 프로젝트 수만큼 행을 낸다 → 무필터 scalar_one_or_none 은 MultipleResultsFound
        # 로 크래시. .limit(1)(order_by project_id 로 결정성)로 한 행만 취해 scalar_one_or_none 이
        # 절대 raise 하지 않게 한다(identity 해소). 단일 프로젝트 에이전트는 1행이라 거동 동일.
        # 실제 접근 가능 프로젝트 집합은 아래 accessible 로 별도 산출한다.
        member = (await db.execute(
            select(TeamMember)
            .where(TeamMember.id == api_key.team_member_id)
            .where(TeamMember.is_active.is_(True))
            .order_by(TeamMember.project_id)
            .limit(1)
        )).scalar_one_or_none()
        if not member:
            raise await _member_missing_401(db, api_key)
        member_id = member.id
        org_id = str(member.org_id)
        project_id = str(member.project_id)

    # S1 (org-level 멀티프로젝트 에이전트): 키를 단일 project 에 핀하지 않는다. grant SSOT
    # (project_access)에서 접근 가능한 전 프로젝트 집합을 project_ids claim 으로 싣어, 키 1개가
    # org 내 허용 프로젝트 어디서든 인가받게 한다(has_project_access 와 lockstep SSOT). project_id
    # (단수)는 MCP 자동주입·레거시 호환을 위한 **기본 프로젝트**로만 유지(없으면 첫 accessible 폴백).
    # require_project_access 는 이 project_ids 를 읽어 정확히 게이트한다(현재 사용처 0 → 순수 additive).
    #
    # ⚠️ 생명선 보호: project_ids 산출은 **순수 additive** 이므로 어떤 이유로든(org_id 비-UUID·
    # 쿼리 실패 등) 예외가 나도 API key 인증 자체를 깨면 안 된다. try/except 로 격리하고 실패 시
    # 기본 project_id 만으로 폴백. 단일 project_id 핀(레거시)과 동치 → 무중단.
    project_ids: list[str] = []
    try:
        from app.services.project_auth import accessible_project_ids_in_org
        accessible = await accessible_project_ids_in_org(db, member_id, uuid.UUID(org_id))
        project_ids = [str(pid) for pid in accessible]
    except Exception:
        logger.warning("_resolve_api_key: project_ids 산출 실패 — 기본 project_id 폴백", exc_info=True)
    if project_id is None and project_ids:
        project_id = project_ids[0]
    # 방어(백필 갭·산출 실패): 기본 project_id 가 집합에 없더라도 자기 기본 프로젝트는 항상 포함 —
    # project_ids=[] 인데 project_id 가 set 인 모순(require_project_access 자기차단)을 차단.
    if project_id and project_id not in project_ids:
        project_ids.append(project_id)

    # story 5129 — every read is done: end the transaction (the connection goes back to the pool) before the side writes below, each of
    # which takes a connection of its own
    if release_before_side_writes:
        await _release_pooled_connection(db)

    # OB-4b seam(first_auth_seen): 최초 인증 1회. caller 세션(특히 streaming auth=commit 없음)에 의존하면
    # 미persist + dedup 깨짐(까심 RC-1) → 전용 committed 세션에서 atomic 처리(경로 무관·race-safe·무중단).
    if _first_auth_seen:
        await _persist_first_auth_seen(member_id, org_id, project_id, transport=transport)
    if _needs_touch:
        await _touch_api_key_last_used(api_key_id)

    # story #2087 — 성공 인증마다 사용 이력 1행(스로틀 없음, last_used_at과 다름 — 위 모듈
    # docstring/agent_api_key_usage.py 참조).
    from app.services.agent_api_key_usage import record_api_key_usage
    await record_api_key_usage(
        api_key_id=api_key_id, org_id=uuid.UUID(org_id), member_id=member_id, request=request,
    )

    return AuthContext(
        user_id=str(member_id),
        email=None,
        claims={
            "sub": str(member_id),
            "app_metadata": {
                "org_id": org_id,
                "project_id": project_id,
                "project_ids": project_ids,
                "scope": scope,
                "api_key_id": str(api_key_id),
            },
        },
        org_id=org_id,
    )


async def _touch_human_api_key_last_used(key_id: uuid.UUID) -> None:
    """_touch_api_key_last_used(agent)와 동형 — 전용 세션·단독 짧은 트랜잭션·fail-silent."""
    from app.models.human_api_key import HumanApiKey
    try:
        async with async_session_factory() as s:
            await s.execute(
                update(HumanApiKey).where(HumanApiKey.id == key_id)
                .values(last_used_at=datetime.now(timezone.utc))
            )
            await s.commit()
    except Exception:
        logger.warning("_touch_human_api_key_last_used failed key_id=%s", key_id, exc_info=True)


async def _resolve_human_api_key(raw_key: str, db: AsyncSession) -> AuthContext:
    """story #1940 — hu_live_* 휴먼 개인 API key(MCP 셀프서브)를 DB에서 조회하여 AuthContext 반환.

    ⚠️ ``resolve_member()``류(member_resolver.py:64/133)의
    ``is_api_key = bool(app_metadata.get("api_key_id"))`` 휴리스틱(에이전트 판별용 —
    ``app/dependencies/auth.py``의 "api_key 경로 = 에이전트 인증" 불변식, PO A안 판정의
    핵심 근거)을 절대 안 건드린다 — 그래서 이 경로는 ``api_key_id`` claim을 «싣지 않는다».
    대신 JWT 휴먼 인증과 **똑같은 모양**의 AuthContext를 만든다(``user_id=users.id``,
    ``OrgMember``로 조직 신원 해소되는 것과 동치 입력) — resolve_member()가 이 요청을
    무수정으로 "JWT 휴먼" 분기 그대로 태운다. 감사·last_used_at 추적용 식별자는 별도 키
    (``human_api_key_id``)로만 싣는다(이름이 달라 어떤 기존 소비처의 ``api_key_id`` 판정도
    안 건드림)."""
    from app.models.human_api_key import HumanApiKey
    from app.models.member import Member

    key_hash = hash_token(raw_key)
    now = datetime.now(timezone.utc)

    result = await db.execute(
        select(HumanApiKey)
        .where(HumanApiKey.key_hash == key_hash)
        .where(HumanApiKey.revoked_at.is_(None))
        .where((HumanApiKey.expires_at.is_(None)) | (HumanApiKey.expires_at > now))
    )
    api_key = result.scalar_one_or_none()
    if not api_key:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid API key")

    # fail-closed: 발급 시점엔 human이었어도 재조회 시점엔 반드시 다시 확인한다(예: 역할
    # 전환·비활성화·삭제) — type=="human" 명시(agent로 오판정될 조합을 원천 차단).
    member = (await db.execute(
        select(Member).where(
            Member.id == api_key.member_id,
            Member.type == "human",
            Member.is_active.is_(True),
            Member.deleted_at.is_(None),
        )
    )).scalar_one_or_none()
    if member is None or member.user_id is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="API key member not found")

    needs_touch = api_key.last_used_at is None or (now - api_key.last_used_at) > _LAST_USED_AT_THROTTLE
    if needs_touch:
        await _touch_human_api_key_last_used(api_key.id)

    return AuthContext(
        user_id=str(member.user_id),
        email=None,
        claims={
            "sub": str(member.user_id),
            "app_metadata": {
                "org_id": str(member.org_id),
                "human_api_key_id": str(api_key.id),
                "actor_type": "human",
            },
        },
        org_id=str(member.org_id),
    )


async def _reject_if_before_cutover(user_id: str | uuid.UUID, unix_timestamp: int | None, db: AsyncSession) -> None:
    """story bea25062(§17d-1 cutover epoch authority): legacy iat/Firebase auth_time이
    이 사용자의 auth_valid_after 이전(또는 동일)이거나, migration.state가 강제 재설정
    대상(`reset_required`)이면 거부. AuthMigration 행이 없으면(Phase 1~3 cohort 미편입
    대부분의 현재 사용자) 제약 없음 — 기존 동작 100% 무변화.

    ⚠️산티아고 RED 조건 ①③(2026-07-16): 이전엔 전역 존재-캐시로 DB 조회를 생략했으나 —
    다른 인스턴스의 캐시 지연·DB 장애 시 기본값 반환이 전부 fail-open이었다(BLOCKER 1).
    캐시를 제거하고 **매 호출마다 무조건** `AuthMigration`을 PK 조회한다 — DB 조회가
    실패하면 예외를 그대로 전파해(auth 요청 실패) fail-closed를 유지한다.

    ⚠️조건 ②: `auth_valid_after`만 보면 `reset_required`인데 아직 epoch가 안 채워진(또는
    부분 커밋된) 사용자가 그냥 통과한다 — state 자체도 함께 거부 조건에 넣는다.

    ⚠️조건 ③: iat/auth_time이 없거나 정수가 아니면(위조/손상 클레임) 예전엔 "제약 없음"으로
    통과시켰다 — 이제 fail-closed(401)로 뒤집는다. 정상 발급 토큰은 항상 iat/auth_time을
    갖고 있어 무회귀.

    ⚠️까심 결함 A(2026-07-16): `uuid.UUID(user_id)`가 user_id를 항상 str로 가정해 이미
    `uuid.UUID` 객체인 호출부에서 `ValueError`. isinstance로 방어해 4 verifier 전 경로에서
    타입 일관 처리."""
    if not isinstance(unix_timestamp, int):
        logger.warning("auth.cutover.reject reason=missing_or_invalid_timestamp")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid authentication timestamp")

    from app.models.auth_identity import AuthMigration
    from app.services.auth_cutover import is_before_cutover

    user_uuid = user_id if isinstance(user_id, uuid.UUID) else uuid.UUID(user_id)
    migration = await db.get(AuthMigration, user_uuid)
    if migration is None:
        return

    reference_time = datetime.fromtimestamp(unix_timestamp, tz=timezone.utc)
    if migration.state == "reset_required" or is_before_cutover(migration.auth_valid_after, reference_time):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session revoked")


async def verify_access_token(token: str, db: AsyncSession) -> dict:
    """story 4725 — THE one place an access token WE issued is turned into claims: signature + expiry, the token TYPE (a refresh token is not an access token),
    a subject, and the per-user cut-off (`auth_valid_after`: a reclaimed account's older tokens, and any other revoke). Every route that authenticates a
    person's access token by hand (websocket, the onboarding event, the two `get_current_user` variants) comes through here, so a new revoke reason is added in
    one place; `tests/test_4725_access_token_decode_ratchet.py` fails when a new hand decode appears elsewhere. Raises 401 HTTPException."""
    try:
        payload = decode_jwt(token)
    except JWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token") from exc
    # E-SECURITY SEC-S5(story 278fe427·P0 핫픽스): refresh 토큰이 access 토큰 자리로 통과하던 타입혼동 봉인(모든 호출부 공통)
    if payload.get("type") != "access":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type")
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token missing sub claim")
    try:
        await _reject_if_before_cutover(user_id, payload.get("iat"), db)
    except ValueError as exc:
        # a signed token whose subject is not a UUID (only ours are signed, and ours carry UUIDs): refused like any other bad token, not an unhandled error
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject") from exc
    return payload


async def _resolve_firebase_session(token: str, db: AsyncSession) -> AuthContext:
    """story 455e528d(doc §3.3): Firebase 세션 검증 후 resource-actual AuthContext 구성.

    (issuer, sub) → auth_identities → 실 users.id 매핑. disabled/deleted/unmapped 거부.

    ⚠️발견 즉시 수정: get_org_scope/require_role/require_admin이 전부 auth.claims의
    app_metadata.role/org_id를 읽는다(legacy JWT는 로그인 시점에 이 claim을 정적으로 굽는다).
    Firebase 세션쿠키는 이 필드를 안 실어(doc §3.3 명시 — custom claim에 org/role 안 옮김)
    role을 안 채우면 require_role/require_admin이 전부 기본값 "member"로 평가돼 실제 admin도
    권한 거부당한다 — **매 요청 실 DB에서 org role을 조회**해 채운다(legacy처럼 로그인 시점
    1회 굽는 게 아니라 요청마다 live 조회라 오히려 stale 위험이 legacy보다 낮음. _build_app_
    metadata() 전체는 재사용 안 함 — 그건 invite 자동수락 등 로그인 전용 side effect가 있어
    매 요청 호출에 부적합, 여기선 role만 순수 조회).
    """
    from app.core.config import settings as _settings
    from app.models.auth_identity import AuthIdentity
    from app.models.project import OrgMember
    from app.models.user import User
    from app.services.firebase_verifier import verify_firebase_session

    verified = await verify_firebase_session(token, _settings.firebase_project_id)
    if verified is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    identity_row = (await db.execute(
        select(AuthIdentity).where(
            AuthIdentity.issuer == verified.issuer,
            AuthIdentity.subject == verified.firebase_uid,
            AuthIdentity.unlinked_at.is_(None),
        )
    )).scalar_one_or_none()
    if identity_row is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unmapped Firebase identity")

    user = await db.get(User, identity_row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    await _reject_if_before_cutover(str(user.id), verified.auth_time, db)

    org_id = str(user.last_org_id) if user.last_org_id else None
    app_metadata: dict = {}
    if org_id:
        app_metadata["org_id"] = org_id
        role = (await db.execute(
            select(OrgMember.role).where(
                OrgMember.org_id == user.last_org_id,
                OrgMember.user_id == user.id,
                OrgMember.deleted_at.is_(None),
            ).limit(1)
        )).scalar_one_or_none()
        if role:
            app_metadata["role"] = role

    return AuthContext(
        user_id=str(user.id),
        email=user.email,
        claims={"auth_issuer": verified.issuer, "auth_time": verified.auth_time, "app_metadata": app_metadata},
        org_id=org_id,
    )


def is_au_billable_agent(auth: AuthContext) -> bool:
    """story #3173(결제②-B) — AU(automation_units) 과금 판별자. doc `pricing-policy-
    proposal-v1` §4.5: "사람이 웹 UI에서 수행한 작업 = 0 AU(좌석이 이미 받음)" — AU는
    MCP/API(에이전트) 트래픽만 잰다.

    ⛔단순히 `api_key_id` claim 존재만 보면 안 된다 — `_resolve_human_api_key`(hu_live_*,
    휴먼 개인 API key)가 `"human_api_key_id"`로 싣고 `"actor_type": "human"`을 명시하는
    기존 예외 경로가 있다(§6 참고). 그 경로를 에이전트로 오분류하면 사람 UI/개인키
    작업에 AU를 잘못 부과해 스펙(사람=0)을 위반한다. 판별자는 반드시 이 둘을 함께 본다.
    """
    app_metadata = auth.claims.get("app_metadata", {})
    is_api_key = bool(app_metadata.get("api_key_id"))
    is_human_claimed = app_metadata.get("actor_type") == "human"
    return is_api_key and not is_human_claimed


GATEWAY_ROUTE_NOT_ALLOWED = "gateway_route_not_allowed"


async def _authenticate_request(
    credentials: HTTPAuthorizationCredentials | None,
    x_agent_api_key: str | None,
    x_mcp_transport: str | None,
    request: Request,
    *,
    allow_gateway: bool,
) -> AuthContext:
    """story 5216 (S4a, PO 12-18): the one body of `get_current_user` and `get_current_user_or_gateway`. `allow_gateway` is the ROUTE's own choice: a gateway session is let in only where the
    route took the dependency that says so (default: refused, `gateway_route_not_allowed`), so a new kind of session is never «allowed everywhere» by being an AuthContext.

    story #2459(§6 봉합①): 요청-수명 ``Depends(get_db)`` 대신 브랜치별 전용 단명 세션 —
    get_current_user_streaming(SSE 전용 변형, 아래)과 동일 패턴을 기본 경로에도 적용한다.

    ⚠️ 이 전환이 안전한 전제(story #2457로 이미 성립): 이 함수가 건드리는 모든 DB 접근
    (``_resolve_api_key``·``_reject_if_before_cutover``·``_resolve_firebase_session``)이
    현재 순수 읽기 전용이다 — `_resolve_api_key`의 ``last_used_at`` 갱신은 #2457로 이미
    ``_touch_api_key_last_used``(별도 committed 세션)로 분리되어 caller 세션에 write가 없다.
    caller 세션에 write가 남아있었다면 여기서 명시 커밋 없이 `async with`만 쓰는 건 그 write를
    조용히 롤백시키는 회귀였을 것 — 이 순서(② #2457 → #2459) 자체가 안전장치다.
    """
    auth = await _resolve_current_user_auth_context(
        credentials=credentials, x_agent_api_key=x_agent_api_key,
        x_mcp_transport=x_mcp_transport, request=request, allow_gateway=allow_gateway,
    )
    if isinstance(auth, GatewayAuth) and not allow_gateway:      # the same refusal once more, on the result (the resolver refuses a gateway token before it reads anything)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=GATEWAY_ROUTE_NOT_ALLOWED)
    # story #3173(결제②-B) — 소비처①: app/services/au_metering.py(AUMeteringMiddleware,
    # app/main.py에 등록)가 응답 완료 후 이 값들을 읽어 AU 계측 대상 여부·귀속 조직을 정한다.
    # FastAPI dependency는 라우터 안에서만 살고 ASGI 미들웨어 레이어로 안 새어나가므로,
    # 여기서 request.state에 명시 기록해야 미들웨어가 볼 수 있다.
    # ⛔소비처②(story #3176, 결제②-C, 2026-08-28 추가): AU 한도 집행(check_au_not_paused)도
    # 여기서 직접 부른다 — AUMeteringMiddleware.dispatch()에 얹지 못한 이유는 그 미들웨어가
    # `call_next()`(=이 dependency 포함 전체 라우팅)보다 **먼저** 실행돼 request.state.
    # au_actor 자체가 아직 없는 시점이기 때문(doc `au-limit-enforcement-grounding-3176` §1.4
    # 원안은 미들웨어 사전체크였으나, 실제 타이밍 제약 확認 후 이 지점으로 옮김). 새 소비처가
    # 또 생기면 이 주석도 같이 갱신할 것(형제 드리프트 재발 방지, #3175 교훈).
    if request is not None:
        request.state.au_actor = "agent" if is_au_billable_agent(auth) else "human"
        request.state.au_org_id = auth.org_id
        # story #3672 — 소비처③: main.py::unhandled_exception_handler가 미처리 500
        # 발생 시 「누구 요청이었나」를 지어내지 않고 알 때만 싣는다(au_org_id와 동일
        # 자리·동일 이유 — FastAPI dependency는 라우터 밖 미들웨어/전역 예외 핸들러로
        # 안 새어나가 request.state에 명시 기록해야 그쪽이 볼 수 있다).
        request.state.au_user_id = auth.user_id
        if (
            request.state.au_actor == "agent"
            and request.method in _WRITE_METHODS
            and request.url.path not in _AU_STREAMING_PATHS
            and auth.org_id
        ):
            from app.core.config import settings as _settings
            if _settings.is_ee_enabled:
                from ee.plan_limits import check_au_not_paused  # type: ignore[import]
                async with async_session_factory() as _au_session:
                    await check_au_not_paused(_au_session, uuid.UUID(auth.org_id))
    return auth


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    x_agent_api_key: str | None = Header(default=None, alias="x-agent-api-key"),
    x_mcp_transport: str | None = Header(default=None, alias="X-MCP-Transport"),
    request: Request = None,  # type: ignore[assignment]
) -> AuthContext:
    """Who is calling — a person, a person's key or an agent key. A GATEWAY session is refused here (403 `gateway_route_not_allowed`), and so by every dependency built on this one: the
    routes a gateway session may call say so themselves (`get_current_user_or_gateway` · `get_gateway_auth`). The body is `_authenticate_request` (story #2459 and the rest)."""
    return await _authenticate_request(credentials, x_agent_api_key, x_mcp_transport, request, allow_gateway=False)


async def get_current_user_or_gateway(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    x_agent_api_key: str | None = Header(default=None, alias="x-agent-api-key"),
    x_mcp_transport: str | None = Header(default=None, alias="X-MCP-Transport"),
    request: Request = None,  # type: ignore[assignment]
) -> AuthContext:
    """story 5216 (S4a): `get_current_user` that ALSO lets a gateway session in — a person and a gateway session both. A route takes it by choice (S4b: the routes of the allow table); no route does yet."""
    return await _authenticate_request(credentials, x_agent_api_key, x_mcp_transport, request, allow_gateway=True)


async def gateway_commit_guard(
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),
) -> None:
    """story 5216 (S5): the dependency of every WRITE route a gateway session may call — its commits are checked against the line the write began with (`gateway_scope.install_commit_guard`). The session is the
    request's own (`get_db` is one per request); a person's session or a key passes untouched. A write route of the allow table without this dependency is a RED test (test_5216_gateway_commit_recheck)."""
    from app.services.gateway_scope import install_commit_guard

    install_commit_guard(db, auth)


async def get_gateway_auth(auth: AuthContext = Depends(get_current_user_or_gateway)) -> GatewayAuth:
    """story 5216 (S4a) — the dependency of a route ONLY a gateway session may call: the request MUST be one (a person's own session is refused here, `gateway_session_required`). The routes of the
    allow table that are for the gateway alone take it in the next piece (S4b)."""
    if not isinstance(auth, GatewayAuth):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="gateway_session_required")
    return auth


_ORG_SCOPED_CLAIMS = ("org_id", "project_id", "project_ids", "role")


async def _drop_org_claims_without_live_seat(payload: dict, user_id: str, db: AsyncSession, request: Request | None) -> None:
    """story #4772 — the organization a SIGNED token names is only as good as the day it was signed: removing a member ends their refresh tokens and nothing else, so the access
    token they already hold kept naming the organization — and ~12 routers read that claim themselves (`_get_org_project` and its copies), the `role` claim answered `require_admin`,
    and `_resolve_verified_org_id` took it without a header — until the token expired, about an hour. The request authentication is the one place every route goes through, so the
    judgement lives here: if the token names an organization the person has no live seat in (`org_members.deleted_at IS NULL`; an organization that was deleted has its seats ended
    with it), the organization-scoped claims are dropped from THIS request's view of the token (`org_id` · `project_id` · `project_ids` · `role`) and `org_left` says why, so a route
    that needs an organization answers 403 (`_resolve_verified_org_id`) or «org_id required», and the person's identity (`/auth/me`, a switch to an organization they are in, a
    fresh login) still works. The answer is the seat lookup `_verify_org_membership` keeps on `request.state` for this request only, so a removal is seen by the very next request.
    Not applied to an agent key (it reads its organization from its member row in the request itself); a person's own API key (`hu_live_`) is judged like a token — its member row says «active», not «still seated», and an older removal can leave the anchor active."""
    meta = payload.get("app_metadata")
    if not isinstance(meta, dict):
        return
    raw = meta.get("org_id")
    if not raw or meta.get("api_key_id"):
        return  # an agent key reads its organization from its member row in this request — never from a claim that can be old
    try:
        org_id = uuid.UUID(str(raw))
    except ValueError:
        return
    try:
        await _verify_org_membership(str(user_id), org_id, db, request)
    except HTTPException as e:
        if e.status_code != status.HTTP_403_FORBIDDEN:
            raise
        for claim in _ORG_SCOPED_CLAIMS:
            meta.pop(claim, None)
        # the per-project list (`projects`: {id, org_id, role} across every organization of the person) keeps the entries of the organizations they are still in
        projects = meta.get("projects")
        if isinstance(projects, list):
            meta["projects"] = [p for p in projects if not (isinstance(p, dict) and str(p.get("org_id")) == str(org_id))]
        meta["org_left"] = str(org_id)


async def _resolve_gateway_session(token: str, request: Request | None) -> GatewayAuth:
    """story 5216 (S4a): the headers the gateway's upstream sends, the token, then the CURRENT line (binding · seat · account · project · role) — every request, nothing cached."""
    from app.core.config import settings as _settings
    from app.core.security import JWTError, decode_gateway_session_token
    from app.services import gateway_session as gs

    try:
        if request is None:
            raise gs.GatewaySessionRefused(gs.HEADERS, 403)
        gs.check_upstream_headers(request.headers, request.method, _settings.gateway_upstream_origin)
        try:
            claims = decode_gateway_session_token(token)
        except JWTError:
            raise gs.GatewaySessionRefused(gs.ENDED, 401) from None
        async with async_session_factory() as db:
            try:
                await _reject_if_before_cutover(claims["sub"], claims.get("iat"), db)
            except ValueError:
                raise gs.GatewaySessionRefused(gs.ENDED, 401) from None
            line = await gs.read_line(db, claims)
    except gs.GatewaySessionRefused as r:
        raise HTTPException(status_code=r.status_code, detail=r.word) from None
    meta: dict = {"org_id": str(line.org_id), "role": line.role, "gateway": True}
    if line.project_id is not None:
        meta["project_id"] = str(line.project_id)
        meta["project_ids"] = [str(line.project_id)]
    return GatewayAuth(
        user_id=str(line.account_user_id), email=None, claims={"sub": str(line.account_user_id), "type": "gateway", "app_metadata": meta}, org_id=str(line.org_id),
        binding_id=line.binding_id, generation=line.generation, project_id=line.project_id, role=line.role,
        token_claims={"sub": claims["sub"], "gw": claims["gw"]},
    )


async def _resolve_current_user_auth_context(
    credentials: HTTPAuthorizationCredentials | None,
    x_agent_api_key: str | None,
    x_mcp_transport: str | None,
    request: Request,
    allow_gateway: bool = False,
) -> AuthContext:
    # x-agent-api-key 헤더 우선 처리 (SSE 브릿지 직접 연결용)
    if x_agent_api_key and x_agent_api_key.startswith("sk_live_"):
        async with async_session_factory() as db:
            return await _resolve_api_key(x_agent_api_key, db, transport=x_mcp_transport, request=request)

    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing Authorization header")

    token = credentials.credentials

    # sk_live_* prefix → API key 경로 (DB 조회)
    if token.startswith("sk_live_"):
        async with async_session_factory() as db:
            return await _resolve_api_key(token, db, transport=x_mcp_transport, request=request)

    # story #1940 — hu_live_* 휴먼 개인 API key. ⛔의도적으로 x-agent-api-key 헤더 경로(위)에는
    # 이 분기를 안 붙인다 — 그 헤더는 이 코드베이스에서 "에이전트 SSE 브릿지 전용"으로 이미
    # 굳어진 표면(PO AC2: 휴먼 키가 agent 전용 표면을 못 열게 서버가 거부)이라, hu_live_ 토큰을
    # 거기로 보내면 이 분기가 아예 없어 그대로 미인증(자연 차단 — 별도 판별 코드 불요).
    if token.startswith("hu_live_"):
        async with async_session_factory() as db:
            ctx = await _resolve_human_api_key(token, db)
            await _drop_org_claims_without_live_seat(ctx.claims, ctx.user_id, db, request)  # story #4772
            ctx.org_id = (ctx.claims.get("app_metadata") or {}).get("org_id")
            return ctx

    # story 455e528d(E-AUTH-REBUILD Phase1-S2·doc §4.2): Firebase 세션(RS256)은 alg 헤더로
    # 정확 분기 — 순차 fallback 아님. FIREBASE_AUTH_ACCEPT_SESSION=false(기본)면 이 분기는
    # 절대 안 타므로(alg 판정과 무관하게) 기존 동작 100% 유지 — dead code.
    from app.core.config import settings as _settings
    from app.services.firebase_verifier import looks_like_rs256

    if _settings.firebase_auth_accept_session and looks_like_rs256(token):
        async with async_session_factory() as db:
            ctx = await _resolve_firebase_session(token, db)
            await _drop_org_claims_without_live_seat(ctx.claims, ctx.user_id, db, request)
            ctx.org_id = (ctx.claims.get("app_metadata") or {}).get("org_id")
            return ctx

    # story 5216 (S4a): a gateway session token (its own type, its own header) is read by its own branch and by nothing else; an access token never gets there, a gateway token never gets past here
    from app.core.security import looks_like_gateway_token

    if looks_like_gateway_token(token):
        if not allow_gateway:      # default: refused before anything is read — only a route that chose `get_current_user_or_gateway` / `get_gateway_auth` lets one in (PO 12-18)
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=GATEWAY_ROUTE_NOT_ALLOWED)
        return await _resolve_gateway_session(token, request)

    # JWT 경로 (기존) — story 4725: 서명·타입·sub·cut-off는 verify_access_token 한 곳
    async with async_session_factory() as db:
        payload = await verify_access_token(token, db)
        await _drop_org_claims_without_live_seat(payload, str(payload["sub"]), db, request)
    user_id: str = payload["sub"]

    org_id: str | None = payload.get("app_metadata", {}).get("org_id")

    return AuthContext(
        user_id=user_id,
        email=payload.get("email"),
        claims=payload,
        org_id=org_id,
    )


# ─── Scope dependencies ───────────────────────────────────────────────────────

async def _verify_org_membership(
    user_id: str,
    org_id: uuid.UUID,
    db: AsyncSession,
    request: Request,
) -> None:
    """caller가 org 멤버인지 DB 조회 — request.state 캐시로 N+1 방지.

    story #4772 — the answer is kept for THIS request only (never longer): a removal must be seen by the very next request. `request` may be None for a direct call (no cache then),
    and a user id that is not a uuid is simply not a member (403), never a 500."""
    cache_key = f"_org_mbr_{user_id}_{org_id}"
    state = getattr(request, "state", None)
    cached = getattr(state, cache_key, None) if state is not None else None
    if cached is True:
        return
    if cached is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="해당 조직의 멤버가 아닌",
        )

    from app.models.project import OrgMember

    try:
        user_uuid = uuid.UUID(str(user_id))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="해당 조직의 멤버가 아닌") from None
    result = await db.execute(
        select(OrgMember.id).where(
            OrgMember.org_id == org_id,
            OrgMember.user_id == user_uuid,
            OrgMember.deleted_at.is_(None),
        )
    )
    is_member = result.scalar_one_or_none() is not None
    # story f84227b5(2026-09-03, 페드루 PO 실측) — org_members는 human 전용 테이블(story #2058
    # AC5②와 동일 구조적 사유)이라 에이전트 API 키 호출은 여기서 항상 미스한다. 에이전트의
    # AuthContext.user_id는 User.id가 아니라 TeamMember.id(_resolve_api_key, auth.py 상단
    # 참조)라 OrgMember.user_id와 애초에 다른 id 공간이다 — X-Org-Id 헤더를 실어 자기 조직을
    # 명시한 에이전트가 «해당 조직의 멤버가 아닌」 403을 맞았다(헤더 생략 시엔 이 검증 자체를
    # 안 타 우연히 통과 — 그래서 "헤더 붙이면 403·생략하면 200"이라는 비대칭 실사고가 났다).
    # OrgMember 미스 시 TeamMember(해당 org·active)로 재확인 — is_org_owner_or_admin이 이미
    # 세운 "agent 판정은 positive-match, human 미등재는 별개 갭"과 대칭인 축.
    if not is_member:
        from app.models.team import TeamMember

        agent_result = await db.execute(
            select(TeamMember.id)
            .where(
                TeamMember.org_id == org_id,
                TeamMember.id == user_uuid,
                TeamMember.is_active.is_(True),
            )
            .limit(1)  # team_members는 0088 이후 projection VIEW — 멀티프로젝트 에이전트는
            # 같은 id로 여러 행(프로젝트당 1행)을 낸다. scalar_one_or_none은 그 경우
            # MultipleResultsFound로 크래시하므로 limit(1)+first()로 존재만 본다.
        )
        is_member = agent_result.first() is not None
    if state is not None:
        setattr(state, cache_key, is_member)
    if not is_member:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="해당 조직의 멤버가 아닌",
        )


_WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def _check_api_key_scope(auth: AuthContext, method: str, path: str | None = None) -> None:
    """API Key 경로일 때만 scope 체크 — JWT 사용자(웹 UI)는 미적용.

    1) Stage 1=레거시 scope(read/write) 한정 coarse read/write 게이팅. 툴그룹 scope 키
       (예 ['stories'])는 'write' 토큰이 없어 coarse 게이팅이 모든 write 를 잘못 403하므로
       (1d109a96 BYOA), 레거시 scope 를 보유한 키에만 적용한다. 툴그룹 키의 write 경계는
       Stage 2(path) 가 강제한다.
    2) 7b63c226: Stage 2=path→toolset group 서버사이드 강제 — 키 scope 외 그룹 엔드포인트 직접
       호출 차단(MCP 클라 우회 방어·진짜 boundary). always-allowed/미매핑 면제·일반키 무회귀.
    """
    if not auth.claims.get("app_metadata", {}).get("api_key_id"):
        return  # JWT 경로 → 스킵
    scope: list[str] = auth.claims.get("app_metadata", {}).get("scope", ["read", "write"])
    from app.services.mcp_toolset import _LEGACY_SCOPES
    # Stage 1: 레거시(read/write) scope 키에만 coarse 게이팅. 툴그룹 scope 키는 Stage 2(path)가 강제.
    if set(scope) & _LEGACY_SCOPES:
        required = "write" if method.upper() in _WRITE_METHODS else "read"
        if required not in scope:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"API Key scope '{required}' required",
            )
    if path is not None:
        from app.services.mcp_toolset import path_allowed_for_scope, path_to_tool_group
        if not path_allowed_for_scope(path, scope):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"API Key scope does not permit '{path_to_tool_group(path)}' tools",
            )


def require_api_scope(required_scope: str):
    """특정 scope를 명시적으로 요구하는 dependency factory."""
    def _check(auth: AuthContext = Depends(get_current_user)) -> None:
        if not auth.claims.get("app_metadata", {}).get("api_key_id"):
            return  # JWT 사용자 → 스킵
        scope: list[str] = auth.claims.get("app_metadata", {}).get("scope", ["read", "write"])
        if required_scope not in scope:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"API Key scope '{required_scope}' required",
            )
    return _check


async def _resolve_verified_org_id(
    auth: AuthContext,
    x_org_id: str | None,
    request: Request | None,
    *,
    skip_key_scope_check: bool = False,
) -> uuid.UUID:
    """``get_verified_org_id``/``get_verified_org_id_no_project_gate`` 공유 atom — X-Org-Id 헤더
    fallback 시 DB membership 검증까지의 org_id 해소. X-Project-Id 프로젝트-멤버십 체크는
    여기 없다(호출부가 필요할 때만 추가로 얹는다 — 아래 두 함수 참고).

    story #2708(2026-08-17, 페드루 PO 판정) — ``skip_key_scope_check``는 story b4027b2e가 세운
    별개 보안축(API키 **toolgroup** scope, 예 canvas/docs)을 건너뛴다 — org/project **멤버십**
    검증(has_project_access)과는 무관, 그건 아래서 항상 선다. 이 파라미터는 내부 전용(plain
    함수 인자, FastAPI Depends() 그래프에 직접 노출 안 됨) — Header/Query로 새는 걸 막기 위해
    공개 dependency 쪽(get_scope_context 계열)에서 얇은 wrapper 둘로 분기하고, 이 함수
    자체에는 bare bool 파라미터를 절대 노출하지 않는다(그러면 `?skip_key_scope_check=true`
    쿼리로 호출자가 자기 자신의 toolgroup 게이트를 끌 수 있는 구멍이 열린다)."""
    # API Key scope 체크 (request 있을 때만 — 직접 단위 테스트 호출 시 스킵)
    if request is not None and not skip_key_scope_check:
        _check_api_key_scope(auth, request.method, request.url.path)

    jwt_org_id = auth.claims.get("app_metadata", {}).get("org_id")
    # X-Org-Id 헤더 우선 — org 전환 프리뷰(unified-switcher) 지원. 항상 membership 검증.
    raw = x_org_id or jwt_org_id
    if not raw:
        if auth.claims.get("app_metadata", {}).get("org_left"):
            # story #4772: the token names an organization the person no longer has a live seat in (dropped by the request authentication) — the same 403 a header gets
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="해당 조직의 멤버가 아닌")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="org_id required (X-Org-Id header or JWT app_metadata)",
        )
    try:
        org_id = uuid.UUID(str(raw))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid org_id format")

    if x_org_id:
        # 헤더 사용 시 항상 membership 검증 (JWT org_id와 다를 수 있음)
        async with async_session_factory() as db:
            await _verify_org_membership(auth.user_id, org_id, db, request)

    return org_id


async def get_verified_org_id_no_project_gate(
    auth: AuthContext = Depends(get_current_user),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    request: Request = None,
) -> uuid.UUID:
    """org_id 추출 — ``get_verified_org_id``와 org 해소/membership 검증은 동일하나,
    X-Project-Id 헤더가 있어도 project-membership 을 검사하지 **않는다**.

    story #2486 그라운딩(2026-08-06) — role_templates 에 이어 ``agents.py`` 라우터에서도
    재현: BFF(``fastapi-proxy.ts``)가 모든 프록시 호출에 브라우저 탭의 "effective project"를
    X-Project-Id 로 무조건 실어 보내는데, ``agents.py`` 6개 엔드포인트(생성/recruit/
    connection-artifact/verify-connection/verification-status/access-matrix)는 전부 agent_id
    소유권(``assert_agent_owner``)·요청 body(scope_mode/project_ids)·org owner/admin 여부로
    인가를 자체 판정한다 — "지금 탭이 보고 있는 프로젝트"와는 무관하다. 그런데
    ``get_verified_org_id``를 그대로 썼던 탓에, org owner라도 탭이 자신이 속하지 않은
    프로젝트를 가리키고 있으면 이 엔드포인트들이 project-access 403으로 막혔다(라이브 재현:
    채용 위저드 1단계 role-catalog 다음, 2단계 "채용하기"에서 재발). project 스코프가 실제로
    필요한 호출은 (이 함수가 아니라) ``get_verified_org_id``를 그대로 쓴다."""
    return await _resolve_verified_org_id(auth, x_org_id, request)


async def get_verified_org_id_no_project_gate_or_gateway(
    auth: AuthContext = Depends(get_current_user_or_gateway),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    request: Request = None,
) -> uuid.UUID:
    """story 5216 (S4b): `get_verified_org_id_no_project_gate` for the routes that took `get_current_user_or_gateway`. A gateway session's organization is the binding's (an `X-Org-Id` that names
    another one is refused, never followed — `services/gateway_scope.organization_for`); anyone else is resolved exactly as before."""
    from app.services.gateway_scope import organization_for

    bound = organization_for(auth, x_org_id)
    if bound is not None:
        return bound
    return await _resolve_verified_org_id(auth, x_org_id, request)


async def get_verified_org_id_or_gateway(
    auth: AuthContext = Depends(get_current_user_or_gateway),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    x_project_id: str | None = Header(default=None, alias="X-Project-Id"),
    request: Request = None,
) -> uuid.UUID:
    """story 5216 (piece A): `get_verified_org_id` for the routes that took `get_current_user_or_gateway`. A gateway session's organization is the binding's (another `X-Org-Id` is refused); it names no
    project in a header (an `X-Project-Id` other than the bound project is refused). Anyone else is resolved exactly as before."""
    from app.services.gateway_scope import organization_for, project_query_in_scope

    bound = organization_for(auth, x_org_id)
    if bound is not None:
        if x_project_id:
            try:
                named = uuid.UUID(str(x_project_id))
            except ValueError:
                named = None
            project_query_in_scope(auth, named if named is not None else uuid.UUID(int=0))
        return bound
    return await get_verified_org_id(auth=auth, x_org_id=x_org_id, x_project_id=x_project_id, request=request)


async def get_project_scoped_org_id_or_gateway(
    project_id: uuid.UUID | None = Query(default=None),
    auth: AuthContext = Depends(get_current_user_or_gateway),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    request: Request = None,
) -> uuid.UUID:
    """story 5216 (piece A): `get_project_scoped_org_id` for the routes that took `get_current_user_or_gateway`. A gateway session's organization is the binding's (another `X-Org-Id` is refused), and a
    `project_id` it names must be the bound project (any other → 403 `scope_forbidden`); anyone else is resolved exactly as before."""
    from app.services.gateway_scope import organization_for, project_query_in_scope

    bound = organization_for(auth, x_org_id)
    if bound is not None:
        project_query_in_scope(auth, project_id)
        if project_id is not None and getattr(auth, "project_id", None) is None:
            # a whole-organization binding that names a project: the person's own project access still decides (a project they cannot read is «no project»)
            from app.services.project_auth import require_project_access

            async with async_session_factory() as db:
                await require_project_access(db, uuid.UUID(auth.user_id), project_id, bound, not_found_detail="Project not found")
        return bound
    return await get_project_scoped_org_id(project_id=project_id, auth=auth, x_org_id=x_org_id, request=request)


async def _resolve_verified_org_id_with_project(
    auth: AuthContext,
    x_org_id: str | None,
    x_project_id: str | None,
    request: Request | None,
    *,
    skip_key_scope_check: bool = False,
) -> uuid.UUID:
    """``get_verified_org_id``/``get_verified_org_id_no_key_scope_check`` 공유 core.

    org_id 추출 — X-Org-Id 헤더 fallback 시 DB membership 검증, X-Project-Id 헤더 시 project 소속 검증.
    ``skip_key_scope_check=False``(기본)면 API Key 경로는 HTTP method/path 기반 toolgroup scope
    자동 체크(story b4027b2e) — 이 축은 project 멤버십 검증과 독립이라 always-on.

    story #2459(§6 봉합①): 요청-수명 ``Depends(get_db)`` 대신 검증마다 전용 단명 세션 —
    get_current_user와 동일 근거(호출 대상이 전부 읽기 전용, #2457로 이미 성립)."""
    org_id = await _resolve_verified_org_id(
        auth, x_org_id, request, skip_key_scope_check=skip_key_scope_check
    )

    # X-Project-Id 헤더 = per-request 프로젝트 스코프 **override**(d802da27/85614dd9).
    # JWT project_id 는 탭 공유라, 같은 유저가 여러 프로젝트 탭을 열어도 mutation 이 JWT 의 단일
    # project 로 잘못 바인딩된다(48 mutation 라우트가 app_metadata.project_id 를 직접 읽음). FE 가
    # 탭별로 보내는 X-Project-Id 를 JWT project_id 보다 **우선** 적용해 effective project 를
    # 교체한다 — 헤더 프로젝트를 app_metadata.project_id 에 써 downstream 전 라우트에 1점 반영.
    #
    # ⚠️ 보안 critical: 헤더 프로젝트는 **반드시 has_project_access 멤버십 검증**(team_member ∪
    # grant ∪ owner/admin). 미검증 시 헤더로 org 내 임의 프로젝트를 mutation 하는 권한상승 취약점.
    # (기존 코드는 JWT project_id 부재 시에만·_verify_project_in_org=project∈org 만 봐서 멤버 아닌
    # 프로젝트도 통과하던 갭.) 멤버십 미달이면 403. ⚠️ skip_key_scope_check와 무관하게 항상 선다
    # (toolgroup scope 면제와 project 멤버십 검증은 독립된 두 축 — story #2708 PO 판정).
    if x_project_id:
        try:
            header_project_id = uuid.UUID(x_project_id)
        except ValueError:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid X-Project-Id format")
        from app.services.project_auth import has_project_access
        async with async_session_factory() as db:
            allowed = await has_project_access(db, uuid.UUID(auth.user_id), header_project_id, org_id)
        if not allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="No access to the specified project",
            )
        auth.claims.setdefault("app_metadata", {})["project_id"] = str(header_project_id)

    return org_id


async def get_verified_org_id(
    auth: AuthContext = Depends(get_current_user),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    x_project_id: str | None = Header(default=None, alias="X-Project-Id"),
    request: Request = None,
) -> uuid.UUID:
    """org_id 추출 — X-Org-Id 헤더 fallback 시 DB membership 검증, X-Project-Id 헤더 시 project 소속 검증.
    API Key 경로는 HTTP method 기반 scope 자동 체크.

    story #2459(§6 봉합①): 요청-수명 ``Depends(get_db)`` 대신 검증마다 전용 단명 세션 —
    get_current_user와 동일 근거(호출 대상이 전부 읽기 전용, #2457로 이미 성립)."""
    return await _resolve_verified_org_id_with_project(auth, x_org_id, x_project_id, request)


async def get_verified_org_id_no_key_scope_check(
    auth: AuthContext = Depends(get_current_user),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    x_project_id: str | None = Header(default=None, alias="X-Project-Id"),
    request: Request = None,
) -> uuid.UUID:
    """``get_verified_org_id``와 동일하나 API키 **toolgroup** scope 체크(story b4027b2e)만
    건너뛴다 — org/project **멤버십** 검증(has_project_access)은 그대로 항상 선다.

    story #2708(2026-08-17, 페드루 PO 판정) — visual_artifacts.py의 read 7라우트가
    project_id 헤더 인식(이 스토리의 목적)을 얻으면서도, b4027b2e가 테스트로 pin까지 한
    「read는 toolgroup scope 면제」 의도적 동작을 안 깨야 한다. 두 축(project 접근 판정 vs
    toolgroup 판정)은 원래 독립이라 판정 함수는 각각 한 곳(_check_api_key_scope·
    has_project_access)씩 그대로 — 이 함수는 그 둘을 조합만 다르게 하는 얇은 wrapper."""
    return await _resolve_verified_org_id_with_project(
        auth, x_org_id, x_project_id, request, skip_key_scope_check=True
    )


async def get_project_scoped_org_id(
    project_id: uuid.UUID | None = Query(default=None),
    auth: AuthContext = Depends(get_current_user),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    request: Request = None,
) -> uuid.UUID:
    """project_id query param 으로 project 스코프 org_id를 해소.

    cross-org 접근(project 가 현재 스코프 org 와 다른 org 소속)은 **명시적으로 요청된 경우에만**
    허용한다: X-Org-Id 헤더가 그 org 를 지정하면 get_verified_org_id 가 base_org_id 를 해당
    org 로 멤버십 검증해 해소하므로 project_org_id 와 일치한다. 헤더 없이 들어온 cross-org
    project_id(JWT 스코프와 불일치)는 거부한다(403).

    has_project_access(team_member ∪ grant ∪ owner/admin) 로 project 멤버십 검증.
    project_id 가 없으면 get_verified_org_id 동작과 동일.

    story #2459(§6 봉합①): 요청-수명 ``Depends(get_db)`` 대신 검증마다 전용 단명 세션."""
    base_org_id = await get_verified_org_id(
        auth=auth, x_org_id=x_org_id, x_project_id=None, request=request
    )
    if not project_id:
        return base_org_id

    # story #4299: project의 org와 접근 판정(has_project_access와 같은 SSOT predicate)을 한 SQL · 한 세션으로 읽는다.
    # 판정은 스코프 org(base_org_id) 기준 — 아래에서 project org가 그와 다르면 판정과 무관하게 403이고, 같으면
    # has_project_access(…, project_org_id)와 같은 값이다.
    from app.services.project_auth import project_org_and_access
    async with async_session_factory() as db:
        project_org_id, allowed = await project_org_and_access(
            db, uuid.UUID(auth.user_id), project_id, base_org_id,
        )
    if not project_org_id:
        return base_org_id

    # c6b82459: cross-org re-entry 차단. project 가 현재 스코프 org(base_org_id)와 다른 org
    # 소속이면, 그 cross-org 가 X-Org-Id 헤더로 명시 요청된 경우에만 허용한다(헤더 지정 시
    # base_org_id 가 그 org 로 해소되어 일치). 헤더 없이 들어온 stale project_id(예: 0-project
    # org 로 switch 직후 옛 프로젝트 쿼리)는 거부하여, FE 가 옛 org 보드로 재진입하지 않고
    # EmptyState 를 렌더하도록 한다. (#1260 refresh 경로가 못 덮은 switch 직후 즉시경로 edge.)
    if project_org_id != base_org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="요청한 org 스코프와 다른 org 의 프로젝트에 접근할 수 없습니다",
        )

    # E-MEMBER-SSOT AC2-2: "TeamMember 존재 = 인가" 대신 has_project_access SSOT로 전환.
    # team_member(active) ∪ project_access(granted) ∪ owner/admin org-wide 3-branch이므로
    #   - owner/admin은 rowless 접근 유지 (OSS fresh install, team_members 미생성 포함)
    #   - grant-only 휴먼(project_access)도 project 접근 허용 (740e3b7e 에픽403 해소)
    #   - 동일 org 내 다른 project 미멤버 우회 방지(project 스코프)는 그대로 유지
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="해당 프로젝트의 멤버가 아닌",
        )
    return project_org_id


def get_org_scope(
    auth: AuthContext = Depends(get_current_user),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
) -> uuid.UUID:
    """org_id를 JWT app_metadata 또는 X-Org-Id 헤더에서 추출. 없으면 400."""
    raw = auth.claims.get("app_metadata", {}).get("org_id") or x_org_id
    if not raw:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="org_id required (JWT app_metadata.org_id or X-Org-Id header)",
        )
    try:
        return uuid.UUID(str(raw))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid org_id format")


RoleType = Literal["admin", "member", "viewer", "owner"]


def require_role(*allowed_roles: RoleType):
    """JWT app_metadata.role이 허용 역할 중 하나인지 검증하는 dependency factory."""
    def _check(auth: AuthContext = Depends(get_current_user)) -> AuthContext:
        role = auth.claims.get("app_metadata", {}).get("role", "member")
        if role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{role}' not allowed. Required: {list(allowed_roles)}",
            )
        return auth
    return _check


def require_admin(auth: AuthContext = Depends(get_current_user)) -> AuthContext:
    """admin 또는 owner role 전용 엔드포인트 가드."""
    role = auth.claims.get("app_metadata", {}).get("role", "member")
    if role not in ("admin", "owner"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required",
        )
    return auth


# story #4772 — `require_project_access` (a dependency that read the `project_ids` CLAIM and let a token WITHOUT that claim through as «legacy») was removed: no route used it
# (the one every route uses is `app.services.project_auth.require_project_access`, which asks the database), and after this story a token that names an organization the person
# left has its `project_ids` dropped — so the old function would have let such a token through any project. A function nobody uses and that opens the door on an absent claim is
# a trap for the next person; the DB-asking one is the only one.


async def enforce_body_context(
    auth_org_id: uuid.UUID,
    body_org_id: uuid.UUID | None = None,
    body_project_id: uuid.UUID | None = None,
    auth_project_id: str | None = None,
    *,
    db: AsyncSession | None = None,
    user_id: uuid.UUID | None = None,
) -> None:
    """AC6/AC7: body의 org_id/project_id가 auth context와 일치하는지 검증.

    org_id: auth org와 불일치 시 403.
    project_id:
      - db+user_id 전달 시(create 라우터): **has_project_access SSOT 게이트** — JWT project_id 핀과
        무관하게 접근권(team_member ∪ grant ∪ owner/admin org-wide)만 있으면 통과. 740e3b7e:
        grant/admin이 JWT에 안 핀된(그러나 접근 가능한) 프로젝트서 epic/task/meeting/story/doc 생성 시
        나던 403 제거. 접근권 없으면 403 유지.
      - db 미전달 시(레거시/단위테스트): 기존 JWT project_id 정확일치 검증으로 폴백.
    """
    if body_org_id is not None and body_org_id != auth_org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="body.org_id가 auth context와 불일치인")
    if body_project_id is None:
        return
    if db is not None and user_id is not None:
        from app.services.project_auth import has_project_access
        if not await has_project_access(db, user_id, body_project_id, auth_org_id):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="해당 프로젝트 접근권이 없는")
        return
    # 레거시 폴백(db 미전달): JWT project_id 핀 정확일치
    if auth_project_id and str(body_project_id) != str(auth_project_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="body.project_id가 auth context와 불일치인")


async def _verify_project_in_org(
    project_id: uuid.UUID,
    org_id: uuid.UUID,
    db: AsyncSession,
    request: Request,
) -> None:
    """project가 org에 속하는지 DB 조회 — request.state 캐시로 N+1 방지."""
    cache_key = f"_proj_in_org_{project_id}_{org_id}"
    cached = getattr(request.state, cache_key, None)
    if cached is True:
        return
    if cached is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="해당 조직에 속하지 않는 프로젝트인",
        )

    from app.models.project import Project

    result = await db.execute(
        select(Project.id).where(
            Project.id == project_id,
            Project.org_id == org_id,
            Project.deleted_at.is_(None),
        )
    )
    exists = result.scalar_one_or_none() is not None
    setattr(request.state, cache_key, exists)
    if not exists:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="해당 조직에 속하지 않는 프로젝트인",
        )


async def _resolve_scope_context(
    auth: AuthContext,
    x_org_id: str | None,
    x_project_id: str | None,
    request: Request | None,
    *,
    skip_key_scope_check: bool = False,
) -> dict:
    """``get_scope_context``/``get_scope_context_no_key_scope_check`` 공유 core."""
    org_id = await _resolve_verified_org_id_with_project(
        auth, x_org_id, x_project_id, request, skip_key_scope_check=skip_key_scope_check
    )
    jwt_project_id = auth.claims.get("app_metadata", {}).get("project_id")
    project_id_raw = jwt_project_id or x_project_id
    project_id = uuid.UUID(str(project_id_raw)) if project_id_raw else None
    return {"org_id": org_id, "project_id": project_id, "user_id": auth.user_id}


async def get_scope_context(
    auth: AuthContext = Depends(get_current_user),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    x_project_id: str | None = Header(default=None, alias="X-Project-Id"),
    request: Request = None,
) -> dict:
    """org_id + project_id 컨텍스트를 한번에 추출 — 헤더 fallback 시 membership/소속 검증
    (org·project 멤버십 + API키 toolgroup scope 전부 always-on).

    story #2459(§6 봉합①): get_verified_org_id가 이제 자체 단명 세션을 쓰므로 이 함수는
    db 의존 자체가 불요."""
    return await _resolve_scope_context(auth, x_org_id, x_project_id, request)


async def get_scope_context_no_key_scope_check(
    auth: AuthContext = Depends(get_current_user),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    x_project_id: str | None = Header(default=None, alias="X-Project-Id"),
    request: Request = None,
) -> dict:
    """``get_scope_context``와 동일(org/project 멤버십 검증 always-on)하나 API키 toolgroup
    scope 체크(story b4027b2e)만 건너뛴다 — read 전용 라우트에서 쓴다(story #2708, PO 판정).

    org/project 접근 판정(has_project_access)과 toolgroup 판정(_check_api_key_scope)은
    독립된 두 축이고, 각 축의 판정 함수는 여전히 한 곳씩이다 — 이 함수는 조합만 다르게
    하는 얇은 wrapper(사본 최소화)."""
    return await _resolve_scope_context(auth, x_org_id, x_project_id, request, skip_key_scope_check=True)


# ─── SSE/스트림 전용 auth (커넥션 비점유) ──────────────────────────────────────
# P0 connection leak fix (#abaf6279):
# get_current_user/get_verified_org_id는 Depends(get_db)로 요청 수명 동안 세션을
# 점유한다. SSE 같은 long-lived 응답에서는 API key 해석의 team_members 쿼리가
# 연 커넥션이 yield 구간 내내 idle-in-transaction으로 잔존 → max_connections 포화.
# 아래 streaming 변형은 자체 단명 세션(async with)으로 즉시 닫아 미점유를 보장한다.


async def get_current_user_streaming(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    x_agent_api_key: str | None = Header(default=None, alias="x-agent-api-key"),
    request: Request = None,  # type: ignore[assignment]
) -> AuthContext:
    """get_current_user의 SSE 전용 변형 — get_db 미점유.

    API key 경로는 자체 단명 세션으로 _resolve_api_key 후 즉시 close →
    스트림 yield 구간에 커넥션을 들고 있지 않음. JWT 경로는 DB 불필요(기존과 동일).
    """
    if x_agent_api_key and x_agent_api_key.startswith("sk_live_"):
        async with async_session_factory() as db:
            return await _resolve_api_key(x_agent_api_key, db, request=request)

    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing Authorization header")

    token = credentials.credentials
    if token.startswith("sk_live_"):
        async with async_session_factory() as db:
            return await _resolve_api_key(token, db, request=request)

    # story #1940 — get_current_user와 동형(x-agent-api-key 헤더 경로엔 의도적으로 안 붙임).
    if token.startswith("hu_live_"):
        async with async_session_factory() as db:
            ctx = await _resolve_human_api_key(token, db)
            await _drop_org_claims_without_live_seat(ctx.claims, ctx.user_id, db, request)  # story #4772 — as in get_current_user
            ctx.org_id = (ctx.claims.get("app_metadata") or {}).get("org_id")
            return ctx

    # story 455e528d(doc §4.3 "mirror the dual verifier in get_current_user_streaming"):
    # get_current_user와 동일하게 alg 헤더로 정확 분기(순차 fallback 아님). 단명 세션으로
    # 매핑만 수행 후 즉시 close(스트림 yield 구간에 커넥션 미점유, 기존 API key 경로와 동형).
    from app.core.config import settings as _settings
    from app.services.firebase_verifier import looks_like_rs256

    if _settings.firebase_auth_accept_session and looks_like_rs256(token):
        async with async_session_factory() as db:
            ctx = await _resolve_firebase_session(token, db)
            await _drop_org_claims_without_live_seat(ctx.claims, ctx.user_id, db, request)  # story #4772 — as in get_current_user
            ctx.org_id = (ctx.claims.get("app_metadata") or {}).get("org_id")
            return ctx

    # 단명 세션(async with)만 열고 즉시 close(스트림 yield 구간 미점유 유지) — story 4725: 서명·타입·sub·cut-off는 verify_access_token 한 곳
    async with async_session_factory() as db:
        payload = await verify_access_token(token, db)
        await _drop_org_claims_without_live_seat(payload, str(payload["sub"]), db, request)  # story #4772 — as in get_current_user (the seat lookup uses this short session)
    user_id = payload["sub"]

    return AuthContext(
        user_id=user_id,
        email=payload.get("email"),
        claims=payload,
        org_id=payload.get("app_metadata", {}).get("org_id"),
    )


async def resolve_request_org_id(
    auth: AuthContext, x_org_id: str | None, request: Request | None,
) -> uuid.UUID | None:
    """요청의 «현재 org» 규칙 — X-Org-Id 헤더가 있으면 그 org(가입 확인, 아니면 403),
    없으면 JWT app_metadata.org_id, 둘 다 없으면 None. 형식 오류는 400.

    story #4178(PO CHANGES) — /events/stream과 /auth/me가 이 한 함수를 공유한다. 예전엔
    /auth/me가 JWT org만 봐서, 헤더로 org B를 고른 다중 org 사용자가 /auth/me의 org A 기준
    org_member_id로 스트림에 붙으면 404가 났다(이번 에스컬레이션과 같은 부류). None 처리는
    호출부 몫 — 스트림은 400, /auth/me는 «무 org여도 200» 계약대로 그대로 None."""
    jwt_org_id = auth.claims.get("app_metadata", {}).get("org_id")
    raw = x_org_id or jwt_org_id
    if not raw:
        return None
    try:
        org_id = uuid.UUID(str(raw))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid org_id format")

    if x_org_id:
        async with async_session_factory() as db:
            await _verify_org_membership(auth.user_id, org_id, db, request)
    return org_id


async def get_verified_org_id_streaming(
    auth: AuthContext = Depends(get_current_user_streaming),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    x_project_id: str | None = Header(default=None, alias="X-Project-Id"),
    request: Request = None,
) -> uuid.UUID:
    """get_verified_org_id의 SSE 전용 변형 — get_db 미점유.

    멤버십/프로젝트 검증이 필요한 경우에만 자체 단명 세션으로 검증 후 close.
    API key + claims org_id(헤더 없음) 경로는 DB 쿼리조차 없음.
    """
    if request is not None:
        _check_api_key_scope(auth, request.method, request.url.path)

    org_id = await resolve_request_org_id(auth, x_org_id, request)
    if org_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="org_id required (X-Org-Id header or JWT app_metadata)",
        )

    jwt_project_id = auth.claims.get("app_metadata", {}).get("project_id")
    if not jwt_project_id and x_project_id:
        try:
            project_id = uuid.UUID(x_project_id)
        except ValueError:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid X-Project-Id format")
        async with async_session_factory() as db:
            await _verify_project_in_org(project_id, org_id, db, request)

    return org_id


async def get_current_user_streaming_or_gateway(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    x_agent_api_key: str | None = Header(default=None, alias="x-agent-api-key"),
    request: Request = None,  # type: ignore[assignment]
) -> AuthContext:
    """story 5216 (S5): `get_current_user_streaming` that ALSO lets a gateway session in — the one stream route the gateway may open (`/events/stream`). A gateway token is read by its own branch (the headers
    of the upstream, the token, the CURRENT line — short sessions, none held across the stream); every other token goes the way it always went."""
    from app.core.security import looks_like_gateway_token

    if credentials is not None and not (x_agent_api_key and x_agent_api_key.startswith("sk_live_")) and looks_like_gateway_token(credentials.credentials):
        return await _resolve_gateway_session(credentials.credentials, request)
    return await get_current_user_streaming(credentials, x_agent_api_key, request)


async def get_verified_org_id_streaming_or_gateway(
    auth: AuthContext = Depends(get_current_user_streaming_or_gateway),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    x_project_id: str | None = Header(default=None, alias="X-Project-Id"),
    request: Request = None,
) -> uuid.UUID:
    """story 5216 (S5): `get_verified_org_id_streaming` for the stream route that took `get_current_user_streaming_or_gateway`. A gateway session's organization is the binding's (another `X-Org-Id` is refused, never
    followed); anyone else is resolved exactly as before."""
    from app.services.gateway_scope import organization_for

    bound = organization_for(auth, x_org_id)
    if bound is not None:
        return bound
    return await get_verified_org_id_streaming(auth, x_org_id, x_project_id, request)
