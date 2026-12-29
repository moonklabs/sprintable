import logging
import os
import uuid
from collections.abc import Collection
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.dependencies.auth import AuthContext, get_current_user, get_current_user_or_gateway, get_verified_org_id, get_verified_org_id_or_gateway
from app.dependencies.database import get_db, get_read_db
from app.dependencies.ownership import _is_org_admin, assert_agent_owner_mutable
from app.models.member import AgentProjectProfile
from app.models.pm import Story
from app.models.project import OrgMember
from app.models.team import TeamMember
from app.repositories.team_member import TeamMemberRepository
from app.schemas.team_member import (
    ActiveStorySummary, TeamMemberCreate, TeamMemberResponse, TeamMemberUpdate,
)
from app.services.agent_onboarding_config import build_agent_mcp_config_bundle
from app.services.avatar_upload import AvatarUploadError, confirm_upload, create_upload_url, delete_avatar
from app.services.live_names import agent_joined_title
from app.services.gateway_scope import bound_project_of, gateway_of, project_query_in_scope
from app.services.member_resolver import UNNAMED_MEMBER_LABEL, assert_caller_is_member, is_caller_member
from app.services.project_auth import has_project_access

logger = logging.getLogger(__name__)


class ClaimBody(BaseModel):
    story_id: uuid.UUID
    # story #2068: MCP SprintableClient가 멀티프로젝트 override 시 이 필드로 project_id를 자동
    # 주입한다(api_client.py request()). 지금까지 이 필드가 없어 body에 실려 와도 FastAPI가
    # 조용히 버렸고, 아래 로직은 member.project_id(anchor) 하나로만 story를 찾아 org-agent가
    # 멀티프로젝트 grant로 다른 프로젝트 스토리를 claim하면 "Story not found in this project"가
    # 났다(스토리는 실재했다 — 찾은 project가 틀렸을 뿐).
    project_id: uuid.UUID | None = None


def _override_online(resp: TeamMemberResponse, ts: "str | None") -> TeamMemberResponse:
    """#2120 AC2: Redis online 키 ts 있으면 last_seen_at 을 그 값으로 override → computed_field
    presence_status 가 online 을 도출(status 를 직접 주입하지 않아 3상태·AC7 로직 무변경). ts 없음/
    파싱실패 → 원본(DB last_seen_at 폴백·flag off/Redis 다운 시 자연 폴백)."""
    if not ts:
        return resp
    try:
        return resp.model_copy(update={"last_seen_at": datetime.fromisoformat(ts)})
    except (ValueError, TypeError):
        return resp


async def _inject_online_single(resp: TeamMemberResponse, member_id) -> TeamMemberResponse:
    """단건 응답용 #2120 AC2 online 주입(목록/단건 presence 불일치 방지)."""
    from app.services import presence_online

    om = await presence_online.get_online_map([member_id])
    return _override_online(resp, om.get(str(member_id)))


def _plugin_version_sort_key(version: str) -> tuple[int, ...]:
    """story #4129 — "0.1.4" 류 점버전 비교. 비-숫자 세그먼트는 0 취급(정렬 크래시 방지, 배지는
    형식이 이상해도 "판단 불가"보다 "낮게" 취급되는 쪽이 안전 — 과다 배지보다 과소 배지가 덜 시끄럽다)."""
    parts = []
    for seg in version.split("."):
        try:
            parts.append(int(seg))
        except ValueError:
            parts.append(0)
    return tuple(parts)


async def _org_max_plugin_version(org_id: uuid.UUID, session: AsyncSession) -> str | None:
    """story #4129 AC — «재기동 필요» 배지의 조직 내 최신 기준. 이 함수를 호출한 리스트 응답의
    부분집합(프로젝트 스코프 등)이 아니라 **조직 전체** agent들의 plugin_version 중 최댓값 —
    "조직 내 최신"이 리스트 스코프에 따라 흔들리면 같은 에이전트가 호출 경로별로 다른 배지를
    받는 모순이 생긴다."""
    from app.models.member import Member

    rows = (
        await session.execute(
            select(AgentProjectProfile.agent_config)
            .join(Member, Member.id == AgentProjectProfile.member_id)
            .where(Member.org_id == org_id, Member.type == "agent")
        )
    ).scalars().all()
    versions: list[str] = []
    for cfg in rows:
        if not cfg:
            continue
        runtime_identity = cfg.get("runtime_identity")
        if not isinstance(runtime_identity, dict):
            continue
        v = runtime_identity.get("plugin_version")
        if isinstance(v, str) and v:
            versions.append(v)
    if not versions:
        return None
    return max(versions, key=_plugin_version_sort_key)


async def _inject_active_stories(
    members: list, session: AsyncSession, *, accessible_project_ids: Collection[uuid.UUID], org_id: uuid.UUID,
) -> list[TeamMemberResponse]:
    """AC6: active_story_id → stories batch 조회 후 inject.

    #2120 AC2: online 키 배치조회(MGET 1회) → 있으면 last_seen_at override → computed_field online.

    story #2751(설계②) — 이 함수는 오직 에이전트 리스트에만 호출된다(call site 확認, 아래
    `list_team_members` 참고) — `verified` 배치 주입을 여기 같이 얹어도 human 응답에 새
    분기를 안 만든다.
    """
    ids = {m.active_story_id for m in members if m.active_story_id}
    stories: dict[uuid.UUID, Story] = {}
    if ids:
        q = select(Story).where(Story.id.in_(ids))
        # story #4350 — caller가 접근 가능한 프로젝트의 스토리만 싣는다(SEC-S8). 에이전트 행 자체는 그대로 나오고
        # 접근 불가 프로젝트의 «지금 하는 스토리» 제목만 빠진다. 인자는 필수(기본값 없음) — 호출부 셋(team_members 두 자리 ·
        # team_presence)이 모두 넘긴다 · 새 호출부가 빠뜨리면 TypeError로 드러난다.
        q = q.where(Story.project_id.in_(list(accessible_project_ids)))
        result = await session.execute(q)
        for s in result.scalars().all():
            stories[s.id] = s

    from app.services import presence_online
    online_map = await presence_online.get_online_map([m.id for m in members])

    from app.services.agent_verify import get_verified_map
    verified_map = await get_verified_map(session, [m.id for m in members], org_id=org_id)

    # story #4129 — 조직 전체 기준 max(전달된 members 부분집합이 아니라, 같은 org_id면
    # 매 호출 동일값 → 호출 경로별 배지 불일치 방지, 위 _org_max_plugin_version 참고).
    org_max_plugin_version = (
        await _org_max_plugin_version(members[0].org_id, session) if members else None
    )

    # story 4675 (F2) — which computer each agent is bound to (one query for the list · this org's setups only); the same
    # injection serves /team-members and /team-presence, so every list names the computer the same way.
    from app.services.desktop_commands import bound_devices
    devices = await bound_devices(session, org_id=org_id, member_ids=[m.id for m in members])

    # story 4686 (AC3): which desktop agents name no model in their run profile (one query for the list) — the org list's «모델 · 런타임
    # 기본값» badge. NULL / no row = the runtime's own default runs (the profile never makes a value up).
    from app.models.agent_run_profile import AgentRunProfile
    from app.services.agent_run_profile import DESKTOP_RUNTIMES
    desktop_agent_ids = {m.id for m in members if m.type == "agent" and m.runtime_type in DESKTOP_RUNTIMES}
    profile_models: dict[uuid.UUID, str | None] = {}
    if desktop_agent_ids:
        rows = (await session.execute(
            select(AgentRunProfile.member_id, AgentRunProfile.model).where(AgentRunProfile.member_id.in_(desktop_agent_ids))
        )).all()
        profile_models = {r.member_id: r.model for r in rows}

    out = []
    for m in members:
        resp = TeamMemberResponse.model_validate(m)
        resp = _override_online(resp, online_map.get(str(m.id)))
        if m.id in desktop_agent_ids:
            resp = resp.model_copy(update={"run_model_unset": not profile_models.get(m.id)})
        if (bound := devices.get(m.id)) is not None:
            resp = resp.model_copy(update={"device_name": bound["device_name"], "desktop_setup_id": bound["setup_id"]})
        if m.active_story_id and m.active_story_id in stories:
            s = stories[m.active_story_id]
            resp = resp.model_copy(update={
                "active_story": ActiveStorySummary(id=s.id, title=s.title, status=s.status)
            })
        resp = resp.model_copy(update={"verified": verified_map.get(m.id)})
        # AC — 이 에이전트도 plugin_version이 있고 org_max도 있을 때만 비교("플러그인 버전이
        # 있는 에이전트끼리"만, PO 확定). 둘 중 하나라도 없으면 None(판단 불가, False 아님).
        needs_restart = None
        if resp.plugin_version and org_max_plugin_version:
            needs_restart = (
                _plugin_version_sort_key(resp.plugin_version)
                < _plugin_version_sort_key(org_max_plugin_version)
            )
        resp = resp.model_copy(update={"needs_restart": needs_restart})
        out.append(resp)
    return out

_FAKECHAT_BASE_PORT = 8787


router = APIRouter(prefix="/api/v2/team-members", tags=["team-members", "Organization"])


def _get_repo(
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TeamMemberRepository:
    return TeamMemberRepository(session, org_id)


# story #2451 (§6 Phase3 A1): the roster list reads the replica (no create→self-read flow, changes slowly). story 5228 (AC2): the two READS of an agent (the list and one agent) also take a GATEWAY session (a second
# computer) — their own repo factories, so every other route of this file keeps `get_verified_org_id` (a gateway session is refused there by default). A person / a key resolves its organization exactly as before.
def _get_repo_read(
    session: AsyncSession = Depends(get_read_db),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
) -> TeamMemberRepository:
    return TeamMemberRepository(session, org_id)


def _get_repo_or_gateway(
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
) -> TeamMemberRepository:
    return TeamMemberRepository(session, org_id)


# story 5228 (AC2): what a gateway session is told about an AGENT — these ten cells and no other. The whole row of a person's own read carries the agent's config (webhook · MCP · hosts), who made it, the
# computer it runs on, its run profile and the story it is on; a second computer has no use for those, and the settings and keys of an agent are not a thing it may read (allow table: the only `agents` line carried is the connection state).
GATEWAY_AGENT_FIELDS = ("id", "name", "type", "avatar_url", "is_active", "color", "agent_role", "runtime_type", "verified", "presence_status")


async def gateway_agent_rows(members: list, session: AsyncSession, org_id: uuid.UUID) -> list[dict]:
    """the agents of `members` as a gateway session may read them: `GATEWAY_AGENT_FIELDS` only, built cell by cell (never a copy of the full row with cells taken away, so a cell that is added to the model later is not told)"""
    from app.services import presence_online
    from app.services.agent_verify import get_verified_map

    online_map = await presence_online.get_online_map([m.id for m in members])
    verified_map = await get_verified_map(session, [m.id for m in members], org_id=org_id)
    rows: list[dict] = []
    for m in members:
        resp = _override_online(TeamMemberResponse.model_validate(m), online_map.get(str(m.id)))
        rows.append({
            "id": str(m.id), "name": resp.name, "type": "agent", "avatar_url": resp.avatar_url, "is_active": resp.is_active, "color": resp.color,
            "agent_role": resp.agent_role, "runtime_type": resp.runtime_type, "verified": verified_map.get(m.id), "presence_status": resp.presence_status,
        })
    return rows


# org-level 휴먼은 특정 프로젝트에 귀속되지 않는다(org_members SSOT 직접 해소). TeamMemberResponse.
# project_id 가 required 라 nil sentinel 을 둔다 — FE 스탠드업 로스터는 id/name/type 만 읽고
# 휴먼은 project 컬럼을 사용하지 않는다(S:166051f0). 응답 스키마(계약) 변경 0.
_ORG_LEVEL_HUMAN_PROJECT_ID = uuid.UUID(int=0)


def _build_org_human_response(row: dict, org_id: uuid.UUID) -> TeamMemberResponse:
    """org_members 직접 해소 휴먼 행 → TeamMemberResponse (S:166051f0).

    id = org_member.id(canonical 휴먼 신원). presence/active_story/색상 등은 휴먼 무의미 → 기본값.
    """
    now = row.get("created_at") or datetime.now(timezone.utc)
    # story #4303 — 조직을 떠난 사람 행은 옛 기록의 이름 풀이용: 이름 · 종류만(사용자 id · 아바타 · 옛 역할 0 · 비활성).
    departed = bool(row.get("departed"))
    return TeamMemberResponse(
        id=row["id"],
        project_id=_ORG_LEVEL_HUMAN_PROJECT_ID,
        org_id=org_id,
        user_id=None if departed else row.get("user_id"),
        type="human",
        name=row["name"],
        role="member" if departed else row["role"],
        avatar_url=None if departed else row.get("avatar_url"),
        is_active=not departed,
        color="#3385f8",
        created_at=now,
        updated_at=now,
    )


@router.get("", response_model=list[TeamMemberResponse])
async def list_team_members(
    project_id: uuid.UUID | None = Query(default=None),
    type_filter: str | None = Query(default=None, alias="type"),
    is_active: bool | None = Query(default=True),
    include_inactive: bool = Query(default=False),
    user_id: uuid.UUID | None = Query(default=None),
    repo: TeamMemberRepository = Depends(_get_repo_read),
    session: AsyncSession = Depends(get_read_db),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
    auth: AuthContext = Depends(get_current_user_or_gateway),
) -> list[TeamMemberResponse]:
    """story 5228 (AC2): a GATEWAY session (a second computer) is told the ACTIVE AGENTS of its binding and nothing else — whatever `type` it names (none · `human` · garbage), a person's row never comes out (the
    server forces `agent`, it does not refuse: the answer is the same list). A binding of one project lists the agents that hold a seat in THAT project; a binding of the whole organization lists the
    organization's agents as the person's own list does. Each entry is `GATEWAY_AGENT_FIELDS` only. A person's own session and a key take the unchanged path below."""
    if gateway_of(auth) is not None:
        project_query_in_scope(auth, project_id)
        bound = bound_project_of(auth)
        if bound is not None:
            agents = await repo.list(project_id=bound, type="agent", is_active=True)
        else:
            agents = await repo.list(type="agent", is_active=True) + await repo.list_projectless_agents(is_active=True)
        return JSONResponse(await gateway_agent_rows(agents, session, org_id))
    # S:166051f0 — org-level(project_id 없음): 휴먼 = org_members SSOT **직접** 해소
    # (team_members 뷰=members⋈project_access 비의존 → project_access.member_id NULL 인
    # grant-only/owner 휴먼도 포함, 곱연산 0). 에이전트는 기존 뷰(type=agent) 그대로.
    # project-scoped(project_id 지정)는 기존 뷰 경로 무변경 → 다른 consumer 무회귀(AC3).
    #
    # story #2406 AC2(critical, 미르코 라이브 실측 2026-08-07) — FE는 AC1 커밋 이전부터
    # `?type=agent&include_inactive=true`를 이미 보내고 있었는데, 이 함수는 그 파라미터
    # 자체를 몰랐다(FastAPI는 선언 안 된 쿼리파라미터를 조용히 무시 — 200은 나오되 아무
    # 효과가 없다). 결과: is_active가 Query(default=True)라 include_inactive 값과 무관하게
    # 항상 활성만 반환(16→15건 실측) — 비활성화한 에이전트가 목록에서 완전히 사라져
    # "재활성화" 토글 자체를 누를 행이 없는, 원래 사고("한 번 잘못 누르면 영영 못
    # 되돌림")가 그대로 살아있는 상태였다. include_inactive=True면 is_active 필터 자체를
    # 안 건다(기존 is_active 파라미터 값과 무관 — FE가 실제로 보내는 값 그대로 존중).
    # include_inactive 생략/False(기본)면 기존 동작 완전 동일(회귀 0).
    effective_is_active = None if include_inactive else is_active

    if project_id is None:
        result: list[TeamMemberResponse] = []
        if type_filter in (None, "human"):
            # story #4303 — include_inactive면 조직을 떠난 사람도(이름만 · is_active=false). 기본 로스터는 그대로.
            human_rows = await repo.list_org_human_members(user_id=user_id, include_departed=include_inactive)
            result.extend(_build_org_human_response(r, org_id) for r in human_rows)
        if type_filter in (None, "agent"):
            agent_filters: dict = {"type": "agent"}
            if effective_is_active is not None:
                agent_filters["is_active"] = effective_is_active
            if user_id:
                agent_filters["user_id"] = user_id
            agents = await repo.list(**agent_filters)
            # story 5057 — agents that hold NO project are not in the view: add them (shown as «프로젝트 없음» · project_id null). The filters that apply to them are the same two.
            agents += await repo.list_projectless_agents(is_active=effective_is_active, user_id=user_id)
            from app.services.project_auth import accessible_project_ids_in_org

            accessible = await accessible_project_ids_in_org(session, uuid.UUID(auth.user_id), org_id)
            result.extend(await _inject_active_stories(agents, session, accessible_project_ids=accessible, org_id=org_id))
        return result

    # ratchet round2(story 8aec83b3): project_id 지정 분기가 접근권 검증 없이 repo.list로
    # 직행해 same-org cross-project roster(이름/역할)가 노출됐다 — resource-actual project_id
    # (쿼리파라미터 자체가 조회대상) 직접 검증.
    if not await has_project_access(session, uuid.UUID(auth.user_id), project_id, org_id):
        raise HTTPException(status_code=404, detail="Project not found")

    filters: dict = {"project_id": project_id}
    if type_filter:
        filters["type"] = type_filter
    if effective_is_active is not None:
        filters["is_active"] = effective_is_active
    if user_id:
        filters["user_id"] = user_id
    members = await repo.list(**filters)
    from app.services.project_auth import accessible_project_ids_in_org

    # 이 프로젝트 구성원이라도 «지금 하는 스토리»는 다른 프로젝트일 수 있다 — 같은 규칙으로 거른다.
    accessible = await accessible_project_ids_in_org(session, uuid.UUID(auth.user_id), org_id)
    return await _inject_active_stories(members, session, accessible_project_ids=accessible, org_id=org_id)


_ROLE_RANK: dict[str, int] = {"owner": 4, "admin": 3, "manager": 2, "member": 1}


async def _resolve_actor(auth: AuthContext, session: AsyncSession, org_id: uuid.UUID) -> TeamMember | None:
    """auth context → TeamMember 조회. API Key: user_id = member.id, JWT: user_id = supabase user_id."""
    is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
    if is_api_key:
        result = await session.execute(
            select(TeamMember).where(TeamMember.id == uuid.UUID(auth.user_id))
        )
    else:
        result = await session.execute(
            select(TeamMember).where(
                TeamMember.user_id == uuid.UUID(auth.user_id),
                TeamMember.org_id == org_id,
            )
        )
    return result.scalars().first()


@router.post("", status_code=201)
async def create_team_member(
    body: TeamMemberCreate,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> dict:
    # AC1/AC2: 멤버 관리 권한 체크.
    # E-MEMBER-POLICY S4: can_manage_members 플래그 직접 읽기 → effective 프로젝트 역할(has_project_role)
    # 단일 경로로 전환(블루프린트 §6). can_manage_members 는 role 에서 derived(0122 백필 can_manage=
    # true→role admin). owner/admin 이 멤버 관리. 기존 통과자(can_manage=true→admin) 무회귀 +
    # owner/admin 추가 통과(additive).
    #
    # E-SECURITY SEC-S8(story 83ea3d6a) L — 까심 전수스윕 CRITICAL(누구나·라이브 확定): 이 게이트가
    # `if actor is not None and actor.type == "agent":`에 갇혀 있어 **휴먼 caller(또는 actor 미해소)
    # 면 인가가 통째로 스킵**됐다 — 아무 권한 없는 멤버가 role=admin 에이전트 + 작동 sk_live_
    # API키(전체 스코프)를 임의 project_id(타 org 포함)로 찍어낼 수 있었음(201 실측). 게이트를
    # actor 종류와 무관하게 무조건 실행하도록 승격 + target(body.project_id)의 실 org를 caller
    # org와 대조(SEC-S6/S7 헬퍼 재사용) — 기존 agent 분기가 `actor.project_id`(actor 자신의
    # project)로 역할을 검사하던 것도 `body.project_id`(실제 target)로 정정(잠재적 자기-분기
    # target 불일치도 함께 봉합). auth.user_id는 API키(에이전트)=member.id·JWT(휴먼)=users.id라
    # has_project_role이 이미 양쪽을 다 매칭하는 단일 호출로 충분(신규 분기 불요).
    from app.services.project_auth import assert_target_in_caller_org, get_project_role, has_project_role, holds_agent_seat

    target_project_org_id = (await session.execute(
        text("SELECT org_id FROM projects WHERE id = :pid"), {"pid": str(body.project_id)},
    )).scalar_one_or_none()
    assert_target_in_caller_org(org_id, target_project_org_id, not_found_detail="Project not found")

    actor = await _resolve_actor(auth, session, org_id)
    if not await holds_agent_seat(session, uuid.UUID(auth.user_id), [body.project_id]):  # story #4730 — the same rule assert_agent_owner asks of a creator
        raise HTTPException(status_code=403, detail="project admin/owner role required to manage members")

    if actor is not None and actor.type == "agent":
        # E-SECURITY SEC-S8(story 83ea3d6a) P — 까심 전수스윕: `_resolve_actor`가 team_members
        # 뷰(멀티프로젝트 grant 시 member당 N행)에서 `.first()`로 임의 1행을 뽑아, actor.role이
        # body.project_id와 무관한 다른 project의 role일 수 있었다(비결정). mixed-role 에이전트가
        # role 낮은 target project에서도 다른 project의 높은 role을 빌려와 AC3를 우회 격상.
        # fix=target project(body.project_id) 전용 effective role을 조회(위 has_project_role
        # 게이트와 동일 project·SSOT)해 actor.role 대신 사용.
        target_rank = _ROLE_RANK.get(body.role, 1)
        actor_project_role = await get_project_role(session, uuid.UUID(auth.user_id), body.project_id)
        actor_rank = _ROLE_RANK.get(actor_project_role, 1)
        if target_rank > actor_rank:
            raise HTTPException(status_code=403, detail="Cannot assign role higher than your own")
        # AC4: target.alias(name) == actor.name → 400 (self-replication 차단)
        if body.name == actor.name:
            raise HTTPException(status_code=400, detail="Agent cannot create a member with the same name as itself")

    # S-MBR-02: user_id 있으면 org_members 선행 검증
    if body.user_id is not None:
        # OrgMember는 이제 모듈 상단에서 import(#2216 admin_ids 보강용) — 로컬 재-import 제거
        # (로컬 import가 있으면 그 이름이 함수 전체에서 local로 취급돼 이 if 밖 다른 자리의
        # 참조가 UnboundLocalError를 낸다 — 이 fix를 넣다가 실측으로 발견).
        _org_check = await session.execute(
            select(OrgMember).where(
                OrgMember.org_id == org_id,
                OrgMember.user_id == body.user_id,
                OrgMember.deleted_at.is_(None),
            )
        )
        if _org_check.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=400,
                detail={"code": "USER_NOT_IN_ORG", "message": "먼저 조직에 초대해야 합니다"},
            )

    # Human member 생성은 org invite 플로우로 이전 (E-ENTITY-CLEANUP S4)
    if body.type == "human":
        raise HTTPException(
            status_code=410,
            detail="Human member creation via team-members is deprecated. Use org invites (/api/v2/organizations/{id}/invites) instead.",
        )

    created_by = uuid.UUID(auth.user_id) if body.type == "agent" else None

    # AC1/AC2: agent 생성 시 fakechat_port 자동 할당 (project 내 중복 방지)
    fakechat_port: int | None = None
    if body.type == "agent":
        existing_ports = {
            r[0] for r in (await session.execute(
                select(TeamMember.fakechat_port).where(
                    TeamMember.project_id == body.project_id,
                    TeamMember.type == "agent",
                    TeamMember.fakechat_port.isnot(None),
                )
            )).all()
        }
        port = _FAKECHAT_BASE_PORT
        while port in existing_ports:
            port += 1
        fakechat_port = port

    # AC3-4 2-2: team_members가 projection 뷰로 강등됨 → INSERT 불가. transient TeamMember(미persist)로
    # 신원/응답을 표현하고, 실제 영속은 앵커(members + agent_project_profiles + project_access)로만 한다.
    now = datetime.now(timezone.utc)
    member = TeamMember(
        id=uuid.uuid4(),
        project_id=body.project_id,
        org_id=org_id,
        type=body.type,
        name=body.name,
        role=body.role,
        user_id=body.user_id,
        avatar_url=body.avatar_url,
        agent_config=body.agent_config,
        color=body.color,
        agent_role=body.agent_role,
        created_by=created_by,
        fakechat_port=fakechat_port,
        is_active=True,
        can_manage_members=False,
        last_seen_at=None,
        active_story_id=None,
        agent_status=None,
        created_at=now,
        updated_at=now,
    )  # NOT session.add — 앵커 write-sync가 유일 영속 경로(아래)

    # E-MEMBER-SSOT AC3-1b/AC3-4 2-2: 신규 agent 앵커 write-sync(members + agent_project_profiles +
    # project_access placement) = 유일 영속 경로. ⚠️ api_key 자동생성(아래)보다 선행 — agent_api_keys.
    # member_id→members FK(0080) 충족 + cut-on 무중단.
    if body.type == "agent":
        # EE: story #2776 — max_agents 축 집행(offering_versions 정본). OSS에서는 로드되지 않음.
        # anchor sync(실제 영속)보다 선행 — 캡 초과 요청이 members 앵커에 새겨지기 전에 막는다.
        if settings.is_ee_enabled:
            from ee.plan_limits import check_agent_add_limit  # type: ignore[import]
            await check_agent_add_limit(session, org_id)

        from app.services.agent_anchor_sync import sync_agent_anchor_on_create
        await sync_agent_anchor_on_create(session, member, created_by)

    from app.services.notification_preference_defaults import insert_default_preferences
    await insert_default_preferences(session, member.id, body.type)

    # AC5: audit_log에 creator_id, creator_type 기록
    if actor is not None:
        from app.models.audit import AuditLog
        audit = AuditLog(
            org_id=org_id,
            actor_id=actor.id,
            action="member_added",  # CHECK (action IN ('member_added','member_removed','role_changed'))
            target_user_id=member.id,
            audit_metadata={
                "creator_id": str(actor.id),
                "creator_type": actor.type,
                "target_type": member.type,
                "target_role": member.role,
            },
        )
        session.add(audit)

    # AP-S2: agent가 agent를 생성한 경우 owner/admin human에게 알림 발송
    if actor is not None and actor.type == "agent" and member.type == "agent":
        from app.services.notification_dispatch import dispatch_notification
        admin_result = await session.execute(
            select(TeamMember.id).where(
                TeamMember.org_id == org_id,
                TeamMember.type == "human",
                TeamMember.role.in_(["owner", "admin"]),
                TeamMember.is_active.is_(True),
            )
        )
        admin_ids = {row[0] for row in admin_result.all()}
        # #2216(전달누락 계열): team_members뷰(members ⋈ project_access INNER JOIN)는
        # owner-floor admin/owner(명시 project_access grant 없이 has_project_access의
        # admin_branch로만 접근)를 이 뷰에 행이 없다는 이유로 못 담는다 — 위 쿼리만 쓰면
        # 그 admin/owner는 "새 에이전트 합류" 알림을 조용히 못 받는다(403 같은 눈에 보이는
        # 실패가 아니라 그냥 아무 일도 안 일어남). org_members SSOT로 보강 — set 합집합이라
        # 이미 team_members에 잡힌 사람과 겹쳐도 중복 알림 없음(0075 ID 보존으로 동일 id).
        # dispatch_notification 자신이 이미 org_member.id 축 grant-only 휴먼 해소를
        # 지원한다(E-MEMBER-SSOT AC2-2 주석 참조) — 여기 admin_ids에 org_member.id를
        # 실어 보내는 것 자체는 새 규칙이 아니라 이미 있는 하위 지원을 실제로 쓰는 것.
        om_admin_result = await session.execute(
            select(OrgMember.id).where(
                OrgMember.org_id == org_id,
                OrgMember.role.in_(["owner", "admin"]),
                OrgMember.deleted_at.is_(None),
            )
        )
        admin_ids |= {row[0] for row in om_admin_result.all()}
        admin_ids = list(admin_ids)
        if admin_ids:
            await dispatch_notification(
                session,
                org_id=org_id,
                event_type="agent_joined",
                target_member_ids=admin_ids,
                # story #3758 — actor는 휴먼일 수도 있고(team_members 뷰 휴먼 분기), 그
                # name이 이제 nullable(members.name 완화)이라 그대로 f-string에 꽂으면
                # "None(에이전트)이..."로 샌다. member(신규 에이전트)는 생성 필수 필드라
                # None 걱정 없음.
                title=agent_joined_title(member.name),
                body=f"{actor.name or UNNAMED_MEMBER_LABEL}(에이전트)이 {member.name}을 생성했어요.",
                reference_type="team_member",
                reference_id=member.id,
                # story #1953: 신규 에이전트(member) 자신의 project_id — TeamMember.project_id
                # NOT NULL, 신규 조회 없이 그대로 실음.
                source_project_id=member.project_id,
                # story #2696: outbox 이관(동일 결함 클래스 예방).
                via_outbox=True,
            )

    # AC3: agent 생성 시 API key 자동 생성 + response에 포함
    api_key_plaintext: str | None = None
    if body.type == "agent":
        from app.repositories.api_key import ApiKeyRepository
        from app.services.mcp_toolset import ALL_GROUPS
        api_key_repo = ApiKeyRepository(session)
        # 8d02d5e8: 온보딩 에이전트 키도 명시적 툴그룹 scope(전 비파괴 그룹) 부여 — 고급 Tool-permissions
        # UI와 동일 모델로 통일. scope=None(레거시 read/write fallback) 대신 list(ALL_GROUPS) 명시.
        # 동작 동일(resolve_policy None=전체)이나 모델 일관·레거시 표기 제거.
        # story #2838(PO AC 정정) — 에이전트 온보딩 발급은 명시적으로 무만료(선생님 원문:
        # 발급 정책은 항상 무만료 — 유효기간이 임의로 붙는 게 병).
        _api_key_obj, api_key_plaintext = await api_key_repo.create(
            team_member_id=member.id, scope=list(ALL_GROUPS), expires_at=None
        )
        # E-MSG-POLICY S2: creator를 agent allow_list에 자동 등록(같은 트랜잭션·멱등).
        from app.services.agent_message_policy import ensure_creator_allowlisted
        await ensure_creator_allowlisted(session, member.id)

    # AC3: agent 응답에 fakechat_port + mcp_config 포함
    response = TeamMemberResponse.model_validate(member).model_dump()
    if body.type == "agent":
        response["member_id"] = str(member.id)
        # AC6: FAKECHAT_PORT 환경변수 호환 — DB 포트 우선, 없으면 환경변수 fallback
        effective_port = fakechat_port or int(os.environ.get("FAKECHAT_PORT", _FAKECHAT_BASE_PORT))
        response["fakechat_port"] = effective_port
        response["api_key_created"] = bool(api_key_plaintext)
        # E-MCP-OPT S3: 단일 SSOT generator 소비 — edition 기본 + 두 transport 변형 동봉(FE round-trip 0).
        config_bundle = build_agent_mcp_config_bundle(api_key_plaintext=api_key_plaintext)
        response["mcp_config"] = config_bundle["mcp_config"]
        response["default_transport"] = config_bundle["default_transport"]
        response["mcp_config_alternatives"] = config_bundle["mcp_config_alternatives"]
        if api_key_plaintext:
            response["api_key"] = api_key_plaintext

    return response


@router.get("/{id}", response_model=TeamMemberResponse)
async def get_team_member(
    id: uuid.UUID,
    repo: TeamMemberRepository = Depends(_get_repo_or_gateway),
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
    auth: AuthContext = Depends(get_current_user_or_gateway),
) -> TeamMemberResponse:
    """story 5228 (AC2): for a GATEWAY session only an AGENT of its binding opens (a person's row and an agent that holds no seat in the bound project are the same 404 as no one), and what comes out is
    `GATEWAY_AGENT_FIELDS` only. A person's own session and a key take the unchanged path below."""
    if gateway_of(auth) is not None:
        bound = bound_project_of(auth)
        if bound is not None:
            # (the same read the list makes — the active agents that hold a seat in THE bound project — so the one agent can never be one the list would not tell)
            seat = next((m for m in await repo.list(project_id=bound, type="agent", is_active=True) if m.id == id), None)
        else:
            seat = await repo.get(id) or await repo.get_projectless_agent(id)
        if seat is None or seat.type != "agent" or not seat.is_active:  # (the list tells the ACTIVE agents only: a switched-off one is the same 404 as no one)
            raise HTTPException(status_code=404, detail="Team member not found")
        return JSONResponse((await gateway_agent_rows([seat], session, org_id))[0])
    member = await repo.get(id) or await repo.get_projectless_agent(id)  # story 5057: the row of an agent that holds no project opens like any other
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    resp = await _inject_online_single(TeamMemberResponse.model_validate(member), member.id)
    if member.type == "agent":
        # story 5212 — the agent's detail page (inside the Mac app) offers «이 컴퓨터에서 켜기» only to an agent that has NEVER connected (or whose computer is this one): it needs
        # `verified` — the list already carries it (the same `get_verified_map`, no second definition); the single read left it None, so the page read the whole list again to find one agent.
        from app.services.agent_verify import get_verified_map
        verified_map = await get_verified_map(session, [member.id], org_id=org_id)
        resp = resp.model_copy(update={"verified": verified_map.get(member.id)})
    return resp


_SELF_EDITABLE_HUMAN_FIELDS: frozenset[str] = frozenset({"name", "avatar_url", "color"})


async def _assert_can_manage_human(
    member: TeamMember, session: AsyncSession, org_id: uuid.UUID, auth: AuthContext,
    data: dict | None = None,
) -> None:
    """S19(#2/#3 MUST + 산티아고 Phase A SME (c) MUST): human 대상 mutation(update/deactivate)이
    caller-ownership 확인 없이 통과되던 갭 — self(본인) 또는 org-admin만 허용한다.

    산티아고 (c): self 경로가 ``TeamMemberUpdate`` 전 필드를 허용해 self가 자기 ``role``/
    ``can_manage_members``/``is_active``/``agent_config`` 등을 스스로 바꿔 권한상승할 수
    있었다(update 한정 — deactivate는 ``data=None``으로 호출돼 필드 제약이 없다. 이진 동작이라
    승격 벡터가 없기 때문). self가 프로필 3종(name/avatar_url/color) 외 필드를 건드리면
    org-admin도 함께 요구한다 — allowlist 방식이라 스키마에 필드가 추가돼도 기본이 admin-only.

    ``auth.user_id``는 JWT 휴먼이면 users.id(=TeamMember.user_id와 직접 비교 가능), API키
    에이전트면 그 에이전트 자신의 team_member.id다 — 후자는 어떤 human의 user_id/org_members
    행과도 절대 일치하지 않으므로 별도 is_api_key 분기 없이 이 비교만으로 "에이전트가 human을
    관리할 수 없다"는 의도된 거부까지 자연히 성립한다.
    """
    caller_id = uuid.UUID(auth.user_id)
    is_self = member.user_id == caller_id
    if is_self:
        if data is None or not (set(data.keys()) - _SELF_EDITABLE_HUMAN_FIELDS):
            return
    if await _is_org_admin(session, org_id, caller_id):
        return
    if is_self:
        raise HTTPException(
            status_code=403,
            detail="Self cannot modify authority fields (role/is_active/can_manage_members/agent_config/etc.)",
        )
    raise HTTPException(status_code=403, detail="Not authorized to manage this member")


@router.patch("/{id}", response_model=TeamMemberResponse)
async def update_team_member(
    request: Request,
    id: uuid.UUID,
    body: TeamMemberUpdate,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TeamMemberResponse:
    """S19(#2 MUST): human 경로에 caller-ownership 확인이 아예 없어 org 내 임의 멤버가 타 human의
    role/color/name 등을 수정할 수 있었다. self-or-org-admin 게이트 추가 — self는 프로필 필드만."""
    repo = TeamMemberRepository(session, org_id)
    if body.model_dump(exclude_unset=True).get("is_active") is True:
        # story 5055 ③ (PO 11-28 Q2): a RETIRED agent (its keys · access · profiles · devices are gone — services/agent_retire.py; it is no longer in the `team_members` view, so the lookup below would answer a bare 404) is
        # not turned back on: it would be an agent with nothing in it. Asked BEFORE the lookup; only for a retired agent of THIS organisation. The words are for a person who sees them for the first time (the app's
        # own catalog, in the reader's language).
        from app.models.member import Member
        from app.services.agent_onboarding_config import resolve_locale_from_request
        from app.services.i18n_catalog import t

        retired = (await session.execute(select(Member.id).where(Member.id == id, Member.org_id == org_id, Member.type == "agent", Member.deleted_at.is_not(None)))).scalar_one_or_none()
        if retired is not None:
            raise HTTPException(status_code=409, detail={"code": "AGENT_RETIRED", "message": t("agent_retire.reactivate_refused", resolve_locale_from_request(None, request.headers.get("accept-language")))})
    member = await repo.get(id)
    projectless = False
    if member is None:
        # story 5057 — an agent that holds NO project (no line in the view): switched off / on · renamed like any other (the owner rules below are the same — in effect an org owner / admin)
        member = await repo.get_projectless_agent(id)
        projectless = member is not None
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    data = body.model_dump(exclude_unset=True)
    if projectless:
        # story 5057 — an agent with no project has no project access line and no project profile to write: only its own member fields (name · avatar · on/off · runtime) can change. A role · colour ·
        # manage-members · agent config / role has no place to go — refused, not silently dropped (and never written against a NULL project)
        from app.repositories.team_member import _ACCESS_FIELDS, _PROFILE_FIELDS

        if set(data) & (_ACCESS_FIELDS | _PROFILE_FIELDS):
            raise HTTPException(status_code=422, detail="This agent holds no project — only its name, avatar, runtime and on/off can be changed")
    if member.type == "agent":
        await assert_agent_owner_mutable(id, session, org_id, uuid.UUID(auth.user_id))
    else:
        await _assert_can_manage_human(member, session, org_id, auth, data=data)
    if "runtime_type" in data:
        # story 4717 (Kadir · PO ①): refused before anything moves (the run-profile reset below) — apply_anchor_update checks it too
        from app.services.system_publisher_guard import assert_runtime_type_not_reserved

        assert_runtime_type_not_reserved(data["runtime_type"])
    if member.type == "agent" and "runtime_type" in data and data["runtime_type"] != member.runtime_type:
        # story #4540 — the run profile's model · effort are the old runtime's names: back to defaults, version moves on
        from app.services.agent_run_profile import on_runtime_changed

        await on_runtime_changed(session, member_id=id, updated_by=None)
    # AC3-4 2-2: team_members 뷰 — 필드를 앵커 테이블로 라우팅(anchor-only). expire 후 뷰 재조회로 갱신값 반영.
    await repo.apply_anchor_update(member, data)
    if not projectless:  # (a projectless agent's row is a transient copy, not an object of this session)
        session.expire(member)
    updated = await repo.get(id) or (await repo.get_projectless_agent(id) if projectless else None)
    _m = updated or member
    return await _inject_online_single(TeamMemberResponse.model_validate(_m), _m.id)


async def _assert_can_edit_avatar(
    id: uuid.UUID, member: TeamMember, session: AsyncSession, org_id: uuid.UUID, auth: AuthContext,
) -> None:
    """story #2887 — avatar_url PATCH와 정확히 동일한 권한 질문("이 caller가 이 member의
    avatar_url을 바꿀 수 있는가")이라 기존 게이트를 그대로 재사용한다. 에이전트=owner/admin
    (story #3999부터 assert_agent_owner_mutable — owner/admin + 예약 멤버 변이 거부 조합),
    휴먼=self(프로필 필드 한정)/admin(_assert_can_manage_human) — 새 권한 개념을 만들지
    않는다(페드루 AC 확定)."""
    if member.type == "agent":
        await assert_agent_owner_mutable(id, session, org_id, uuid.UUID(auth.user_id))
    else:
        await _assert_can_manage_human(member, session, org_id, auth, data={"avatar_url": None})


class AvatarUploadUrlRequest(BaseModel):
    content_type: str


@router.post("/{id}/avatar/upload-url")
async def create_avatar_upload_url(
    id: uuid.UUID,
    body: AvatarUploadUrlRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> dict:
    repo = TeamMemberRepository(session, org_id)
    member = await repo.get(id)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    await _assert_can_edit_avatar(id, member, session, org_id, auth)
    try:
        return await create_upload_url(org_id=org_id, member_id=id, content_type=body.content_type)
    except AvatarUploadError as e:
        raise HTTPException(status_code=e.status_code, detail={"code": e.code, "message": e.message}) from e


class AvatarConfirmRequest(BaseModel):
    object_path: str


@router.post("/{id}/avatar/confirm", response_model=TeamMemberResponse)
async def confirm_avatar_upload(
    id: uuid.UUID,
    body: AvatarConfirmRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TeamMemberResponse:
    repo = TeamMemberRepository(session, org_id)
    member = await repo.get(id)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    await _assert_can_edit_avatar(id, member, session, org_id, auth)
    try:
        new_url = await confirm_upload(
            org_id=org_id, member_id=id, object_path=body.object_path,
            previous_avatar_url=member.avatar_url,
        )
    except AvatarUploadError as e:
        raise HTTPException(status_code=e.status_code, detail={"code": e.code, "message": e.message}) from e
    await repo.apply_anchor_update(member, {"avatar_url": new_url})
    session.expire(member)
    updated = await repo.get(id)
    _m = updated or member
    return await _inject_online_single(TeamMemberResponse.model_validate(_m), _m.id)


@router.delete("/{id}/avatar", response_model=TeamMemberResponse)
async def delete_avatar_endpoint(
    id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> TeamMemberResponse:
    repo = TeamMemberRepository(session, org_id)
    member = await repo.get(id)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    await _assert_can_edit_avatar(id, member, session, org_id, auth)
    # story #2890 — delete_avatar가 이제 버킷 미설정 시 AvatarUploadError(503)를 던진다
    # (예전엔 조용히 no-op했다). 위 upload-url/confirm 엔드포인트와 동일 패턴으로 잡아
    # HTTP 503으로 변환 — 안 잡으면 avatar_url을 null化해버려 fail-closed 계약이
    # 라우터 층에서 다시 새는 걸 막는다.
    try:
        await delete_avatar(current_avatar_url=member.avatar_url)
    except AvatarUploadError as e:
        raise HTTPException(status_code=e.status_code, detail={"code": e.code, "message": e.message}) from e
    await repo.apply_anchor_update(member, {"avatar_url": None})
    session.expire(member)
    updated = await repo.get(id)
    _m = updated or member
    return await _inject_online_single(TeamMemberResponse.model_validate(_m), _m.id)


class HeartbeatRuntimeIdentity(BaseModel):
    """story #4129 AC2 — MCP clientInfo·(있으면) plugin 버전. 전부 optional(무값=null).

    session_started_at은 이 모델에 없다(CHANGES-1, PO 리뷰 PR#4507) — 호출자가 실어 보내는
    값이 아니라 BE(sync_agent_profile_presence)가 이전 저장값과 신원·idle 공백을 비교해
    직접 계산하는 출력 필드. 호출자가 자기 세션 시작 시각을 주장하게 두면 호스팅 MCP
    재배포 등 서버측 사정이 그 값을 오염시킨 실사고(WeakKeyDictionary 세션-객체 계산)가
    그대로 재현된다."""
    client_name: str | None = None
    client_version: str | None = None
    plugin_version: str | None = None


@router.patch("/{id}/heartbeat")
async def heartbeat(
    id: uuid.UUID,
    body: HeartbeatRuntimeIdentity | None = None,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    """AC1/2: last_seen_at = NOW(), agent_status = online 갱신.

    S19(#1 MUST): auth 파라미터 자체가 없어 caller 확인이 전혀 없었다 — 누구나 임의 member의
    presence(last_seen_at/agent_status)를 스푸핑할 수 있었다. claim/unclaim과 동일한
    axis-safe self-scope(assert_caller_is_member)로 닫는다(대리 heartbeat 흐름 없음).

    S19(발견·회귀수정): resolve_member()/.id 직접비교는 휴먼 JWT caller에서 OrgMember.id를
    반환해 이 path의 team_members뷰 id와 축이 달라 본인 heartbeat도 403났다 —
    assert_caller_is_member(agent=id 직접비교·human=user_id 비교)로 axis-safe하게 교체.

    story #4129: body(런타임 신원)는 optional·순수 additive — 미전송(None)이면 기존
    presence-only 동작과 완전 동일(agent_config 무변경). 전송되면 client_name/client_version/
    plugin_version을 agent_config.runtime_identity에 반영(이 호출이 안 실은 필드는 null —
    "이전 값 보존"이 아니라 "이 순간의 실측"을 정직하게 반영, AC2 계약). session_started_at은
    여기서 안 보낸다 — sync_agent_profile_presence가 이 신원·idle 공백 비교로 직접 계산한다
    (CHANGES-1).
    """
    repo = TeamMemberRepository(session, org_id)
    member = await repo.get(id)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")

    await assert_caller_is_member(id, auth, session, org_id, detail="Cannot heartbeat as another member")

    now = datetime.now(timezone.utc)
    # AC3-4 2-2: team_members 뷰 — presence는 agent_project_profiles가 유일 소스(anchor-only).
    from app.services.agent_anchor_sync import sync_agent_profile_presence
    extra: dict = {}
    if body is not None:
        extra = {
            "client_name": body.client_name,
            "client_version": body.client_version,
            "plugin_version": body.plugin_version,
        }
    await sync_agent_profile_presence(session, id, last_seen_at=now, agent_status="online", **extra)
    return {"ok": True, "last_seen_at": now.isoformat()}


@router.post("/{id}/claim")
async def claim_story(
    id: uuid.UUID,
    body: ClaimBody,
    request: Request,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    """AC1/3: active_story_id 갱신 + story 존재 검증.

    S17(까심 델타 RC HIGH — file_locks.py와 같은 취약 클래스): auth 파라미터가 아예 없어
    caller가 이 member 본인인지 확인 0이었다 — 다른 멤버 명의로 claim(active_story/participation
    오염) 가능했음(관리자 대리 claim 흐름 없음 확인 후 순수 self-scope로 닫음).

    S19(발견·회귀수정): resolve_member()/.id 직접비교는 휴먼 JWT caller의 axis(OrgMember.id)가
    이 path의 team_members뷰 id와 달라 본인 claim도 403났다 — assert_caller_is_member로 교체.

    story #2068(발견·회귀수정): story 존재 검증이 `member.project_id`(claim 대상 team_members
    행의 anchor project) 하나로만 스코프됐다 — org-agent 멀티프로젝트 grant(85429ee0)로 다른
    프로젝트 story를 claim하려 하면 project_id override(body/X-Project-Id)가 통째로 무시되고
    항상 "Story not found in this project"가 났다. 명시(body) > 헤더(has_project_access 검증)
    > `member.project_id`(이 claim 대상 행 자체의 anchor) 순으로 해소한다.

    ⚠️ `app.dependencies.project_scope.resolve_required_project_id`(SSOT)를 쓰지 않는다 — 그건
    "기본값 없으면 **caller**의 default project"로 폴백하는데, 여기서는 `id`(claim 대상
    team_members 행)가 이미 자기 project로 결정론적으로 고정돼 있다. caller 기본 프로젝트로
    폴백하면 override 없는 통상 케이스(caller==member, 프로젝트 1개)에서도 값이 갈릴 수 있는
    축을 새로 여는 것이라, override가 없을 때는 기존 그대로 `member.project_id`를 쓴다(무회귀 —
    override 있을 때만 새 분기를 탄다).
    """
    repo = TeamMemberRepository(session, org_id)
    member = await repo.get(id)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")

    await assert_caller_is_member(id, auth, session, org_id, detail="Cannot claim as another member")

    override_project_id = body.project_id
    if override_project_id is None:
        header = request.headers.get("X-Project-Id")
        if header:
            try:
                override_project_id = uuid.UUID(header)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid X-Project-Id format")
    if override_project_id is not None:
        if not await has_project_access(session, uuid.UUID(str(auth.user_id)), override_project_id, org_id):
            raise HTTPException(status_code=403, detail="No access to the specified project")
        effective_project_id = override_project_id
    else:
        effective_project_id = member.project_id

    # AC3: story가 해당 project에 존재하는지 검증
    story_result = await session.execute(
        select(Story).where(Story.id == body.story_id, Story.project_id == effective_project_id)
    )
    story = story_result.scalar_one_or_none()
    if story is None:
        # story #2068 AC3: 존재하지 않는 것과 "다른 project에 있는 것"을 구분해서 알려준다 —
        # 전자는 오타/삭제, 후자는 project_id 지정 문제(둘 다 "not found"로만 뭉치면 사람이
        # 원인을 못 좁힌다). org 필터는 유지(타 org story 존재 여부는 노출하지 않는다).
        elsewhere = await session.execute(
            select(Story.project_id).where(Story.id == body.story_id, Story.org_id == org_id)
        )
        actual_project_id = elsewhere.scalar_one_or_none()
        if actual_project_id is not None:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Story {body.story_id} exists in project {actual_project_id}, not in "
                    f"project {effective_project_id} (resolved from "
                    f"{'the specified project_id' if override_project_id is not None else 'this team member\'s assigned project'}"
                    "). Pass the correct project_id explicitly if you have access to it."
                ),
            )
        raise HTTPException(status_code=404, detail="Story not found")

    now = datetime.now(timezone.utc)
    # AC3-4 2-2: anchor-only — agent_project_profiles가 presence 유일 소스.
    from app.services.agent_anchor_sync import sync_agent_profile_presence
    await sync_agent_profile_presence(session, id, active_story_id=body.story_id, agent_status="online", last_seen_at=now)
    # 3414b6d7: claim=일 시작=실작업자 → implementation participation 멱등 생성(게이트/verdict
    # attribution). assignee(board)는 안 건드림 — participation만(claim만 하고 done해도 평가 가능).
    from app.services.participation_helpers import ensure_implementation_participation
    participation_ensured = await ensure_implementation_participation(session, org_id, body.story_id, id)

    # story #3685(Trust·customer-zero, 페드루 PO 確定 2026-09-07) — run을 "지침"이 아니라
    # "메커니즘"으로 기록한다. claim=착수(사람은 agent_run 개념 밖 — member.type=="agent"만).
    if member.type == "agent":
        from app.services.agent_run_tracking import ensure_agent_run_started
        await ensure_agent_run_started(
            session, org_id=org_id, project_id=effective_project_id,
            agent_id=id, story_id=body.story_id,
        )

    # story 8b7e52d6(PO 재정의, 2026-09-04) — "신호 보정": claim_story의 실제 동작(위)은
    # story 3414b6d7 결정 그대로 assignee/board를 절대 안 건드린다 — 그런데 기존 응답
    # `{"claimed": True}` 한 줄만으로는 호출자가 "claim=내 것이 됨(assignee·board 반영)"
    # 으로 합리적으로 오독한다(디디 그라운딩 실사례 — 0845cb03에서 본인이 그렇게 오독했다).
    # 행동은 그대로 두고 응답에 실제 스코프(participation만 바뀌었고 assignee는 무변경)를
    # 명시해 그 오독을 원천 차단한다.
    from app.routers.stories import _attach_assignee_ids
    await _attach_assignee_ids(session, org_id, [story])
    assignee_ids = [str(a) for a in story.assignee_ids]

    result: dict = {
        "claimed": True,
        "story_id": str(body.story_id),
        # 페드루 리뷰 N1 재정정(2026-09-04) — "created"는 거짓 이름이었다(디디 지적
        # 반영, 원래 이름이 맞았다) — ensure_implementation_participation은 이미 있던
        # 행이든 방금 만든 행이든 똑같이 True를 반환하는 멱등 함수라 "새로 만들었다"는
        # 뜻이 아니다. "ensured"로 되돌리고, False일 때만(=이 org에 default
        # participation role 자체가 없어 참여 보장이 스킵된 진짜 이상 상태 — 정상
        # org에선 안 뜨는 필드) 아래 warning으로 명시.
        "participation": {"ensured": participation_ensured},
        "assignee_changed": False,
        "assignee_ids": assignee_ids,
    }
    if not assignee_ids:
        result["hint"] = (
            "assignee는 별도입니다(update_story의 assignee_id/assignee_ids) — "
            "보드 배정 표시·통지 수신자는 claim이 아니라 assignee 기준입니다."
        )
    if not participation_ensured:
        result["warning"] = (
            "participation 미보장 — 이 org에 기본 participation role이 없어 "
            "게이트/verdict attribution이 안 잡힘(관리자 확인 필요)"
        )
    # harness P1 — plan the SID branch always. Create the worktree only when HARNESS_REPO_ROOT
    # is set (never this process's cwd: a production checkout must not grow a worktree per claim).
    try:
        from sprintable_mcp.worktree import materialize_worktree
        result["worktree"] = materialize_worktree(
            str(body.story_id), getattr(member, "runtime_type", None), allow_cwd=False,
        )
    except Exception:
        logger.warning("claim worktree plan failed story=%s", body.story_id, exc_info=True)
        result["worktree"] = {"materialized": "skipped", "reason": "error", "branch": None, "path": None}
    return result


@router.post("/{id}/unclaim")
async def unclaim_story(
    id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    """AC2: active_story_id = NULL. AC7: file lock 자동 해제.

    S17(까심 델타 RC HIGH — 파일락 경계의 마지막 구멍): auth 파라미터가 아예 없어 caller가
    본인인지 확인 0 — Bob이 Alice 명의로 unclaim 호출 시 release_all_file_locks(session, id)가
    org 필터도 없이 Alice의 모든 file lock을 해제할 수 있었다. claim과 동일 self-scope 패턴 적용.

    S19(발견·회귀수정): assert_caller_is_member로 axis-safe 교체(claim과 동일 사유).
    """
    repo = TeamMemberRepository(session, org_id)
    member = await repo.get(id)
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")

    await assert_caller_is_member(id, auth, session, org_id, detail="Cannot unclaim as another member")

    # story #3685 — active_story_id를 null로 지우기 前에 캡처(그 값이 사라지면 어느 run을
    # 닫을지 알 방법이 없다).
    prior_active_story_id = member.active_story_id

    # AC3-4 2-2: anchor-only — agent_project_profiles가 presence 유일 소스.
    from app.services.agent_anchor_sync import sync_agent_profile_presence
    await sync_agent_profile_presence(session, id, active_story_id=None)
    # AC7: unclaim 시 해당 멤버의 모든 file lock 해제
    from app.routers.file_locks import release_all_file_locks
    await release_all_file_locks(session, id)

    # story #3685(Trust·customer-zero, 페드루 PO 確定 2026-09-07) — unclaim=포기. claim과
    # 대칭(사람은 agent_run 개념 밖).
    if member.type == "agent" and prior_active_story_id is not None:
        from app.services.agent_run_tracking import close_agent_runs_for_story
        await close_agent_runs_for_story(session, story_id=prior_active_story_id, status="abandoned", agent_id=id)

    return {"unclaimed": True}


@router.delete("/{id}", status_code=200)
async def deactivate_team_member(
    id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> dict:
    """S19(#3 MUST): human 경로에 caller-ownership 확인이 없어 org 내 임의 멤버가 타 human을
    deactivate할 수 있었다. self-or-org-admin 게이트 추가(update_team_member와 동일 패턴)."""
    repo = TeamMemberRepository(session, org_id)
    member = await repo.get(id) or await repo.get_projectless_agent(id)  # story 5057: an agent with no project is switched off like any other
    if member is None:
        raise HTTPException(status_code=404, detail="Team member not found")
    if member.type == "agent":
        await assert_agent_owner_mutable(id, session, org_id, uuid.UUID(auth.user_id))
    else:
        await _assert_can_manage_human(member, session, org_id, auth)
    ok = await repo.deactivate(id)
    if not ok:
        raise HTTPException(status_code=404, detail="Team member not found")
    return {"ok": True, "deactivated": True}
