import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select, text
from sqlalchemy import update as sa_update
from sqlalchemy.orm import joinedload
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user, get_current_user_or_gateway
from app.dependencies.database import get_db
from app.routers.auth import _OAUTH_CONFIGS
from app.models.member import Member
from app.models.project import OrgMember, Project
from app.models.team import TeamMember
from app.models.user import User
from app.repositories.human_api_key import HumanApiKeyRepository
from app.schemas.human_api_key import (
    CreateHumanApiKeyRequest,
    HumanApiKeyCreatedResponse,
    HumanApiKeyResponse,
)
from app.schemas.me import MeResponse, UpdateMe
from app.services.moved_org import MOVED_STATUS, moved_org, refusal_answer

# story 4714 AC6: `GET /api/v2/me` 404 «Member not found» says WHY in a machine-readable `reason` (the web proxy reads only that):
#   no_membership         — this person has no live organization membership ANYWHERE (a brand-new account): the onboarding is where they go;
#   membership_elsewhere  — they belong to another organization, but not to the one the token points at (not a member of X yet / removed from X but still in Y):
#                           NOT «no organization» — sending them to «create an organization» would be wrong (Kadir 5155 lens), so the proxy leaves them as before.
NO_MEMBERSHIP_REASON = "no_membership"
MEMBERSHIP_ELSEWHERE_REASON = "membership_elsewhere"

router = APIRouter(prefix="/api/v2/me", tags=["me", "Organization"])


async def _has_live_membership_anywhere(session: AsyncSession, uid: uuid.UUID) -> bool:
    """story 4714 AC6 — does this person belong to ANY organization (a live org membership row, or a team member row)? Used only to tell «no organization at
    all» from «not a member of the organization the token points at»."""
    org = await session.execute(select(OrgMember.id).where(OrgMember.user_id == uid, OrgMember.deleted_at.is_(None)).limit(1))
    if org.scalar_one_or_none() is not None:
        return True
    team = await session.execute(select(TeamMember.id).where(TeamMember.user_id == uid).limit(1))
    return team.scalar_one_or_none() is not None




def _linked_providers(user: User) -> list[str]:
    """story #3122 — user에 붙은 provider_id 컬럼들을 _OAUTH_CONFIGS 등록 순서대로 나열.
    새 provider가 auth.py에 등록되면 여기 손 안 대도 자동으로 잡힌다(단일 SSOT)."""
    return [p for p in _OAUTH_CONFIGS if getattr(user, f"{p}_id", None) is not None]


async def _resolve_current_human_member(
    auth: AuthContext, session: AsyncSession,
) -> Member:
    """story #1940 — 「나 자신」의 canonical Member 행 해소. resolve_member()의 ``.id``는
    레거시 경로에서 OrgMember.id를 반환해(shadow 플래그 꺼짐이 기본) member_ssot 캐노니컬
    ``members.id``와 항상 같은 값이라는 보장에 기대지 않는다 — 여기서 직접
    ``Member.user_id == auth.user_id``로 해소(agent API key 경로는 애초에 사용 불가:
    is_api_key=True면 이 함수를 부르는 라우트 자체가 human_api_key_id 발급 대상이 아님).

    story #3634(BE·결함, 페드루 PO 確定 2026-09-07) — member SSOT Phase 0 이후 만들어진
    org의 휴먼은 org_members 행만 있고 members 앵커 행이 없을 수 있다(migration 0075의
    ``members.id == org_members.id`` 백필 불변식은 그 마이그 시점 한정 — 이후 신규
    org_member는 아무도 앵커를 안 만든다, #3627/#3629와 같은 SSOT dual-table 결함
    클래스). `human_api_keys.member_id`는 `members.id` FK(CASCADE)라 org_members.id로
    그냥 갈음할 수 없다(conversation_participants류와 달리 FK가 실물로 걸려 있음) —
    앵커 자체를 멱등 생성해야 한다. `ensure_human_member`(agent_anchor_sync.py, AC3-2c
    grant write-sync가 이미 쓰는 같은 함수 — 새 판정자 발명 0)로 org_member.id 축에서
    앵커를 만들고 다시 조회한다."""
    org_id_str = auth.claims.get("app_metadata", {}).get("org_id")
    if not org_id_str:
        raise HTTPException(status_code=400, detail="org_id not resolvable from auth context")
    org_id = uuid.UUID(org_id_str)
    user_id = uuid.UUID(auth.user_id)
    member = (await session.execute(
        select(Member).where(
            Member.user_id == user_id,
            Member.org_id == org_id,
            Member.type == "human",
            Member.deleted_at.is_(None),
        )
    )).scalar_one_or_none()
    if member is None:
        from app.services.agent_anchor_sync import ensure_human_member

        org_member = (await session.execute(
            select(OrgMember).where(
                OrgMember.user_id == user_id, OrgMember.org_id == org_id, OrgMember.deleted_at.is_(None),
            )
        )).scalar_one_or_none()
        moved = await moved_org(session, org_id) if org_member is not None else None
        if moved is not None:  # story 5225: read-only here — the anchor is not made (and without it the person has no key: an anchor is what a key hangs on)
            raise HTTPException(status_code=MOVED_STATUS, detail=refusal_answer(moved))
        if org_member is not None and await ensure_human_member(session, org_member.id):
            member = await session.get(Member, org_member.id)
    if member is None:
        raise HTTPException(status_code=404, detail="Member not found")
    return member


@router.get("/api-keys", response_model=list[HumanApiKeyResponse])
async def list_my_api_keys(
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> list[HumanApiKeyResponse]:
    """story #1940 — 셀프서브: 내 개인 API 키 목록. 다른 사람 키는 애초에 조회 대상에 없다
    (member_id=본인으로 고정 — path에 임의 id를 안 받으므로 IDOR 표면 자체가 없음)."""
    try:
        member = await _resolve_current_human_member(auth, session)
    except HTTPException as e:
        if e.status_code == MOVED_STATUS:
            return []  # reading goes on in a moved organization
        raise
    repo = HumanApiKeyRepository(session)
    keys = await repo.list_by_member(member.id)
    return [HumanApiKeyResponse.model_validate(k) for k in keys]


@router.post("/api-keys", response_model=HumanApiKeyCreatedResponse, status_code=201)
async def create_my_api_key(
    body: CreateHumanApiKeyRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> HumanApiKeyCreatedResponse:
    member = await _resolve_current_human_member(auth, session)
    repo = HumanApiKeyRepository(session)
    key, plaintext = await repo.create(
        member_id=member.id, name=body.name, expires_at=body.expires_at,
    )
    await session.commit()
    await session.refresh(key)
    data = HumanApiKeyResponse.model_validate(key)
    return HumanApiKeyCreatedResponse(**data.model_dump(), api_key=plaintext)


@router.delete("/api-keys/{key_id}", status_code=200)
async def revoke_my_api_key(
    key_id: uuid.UUID,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    member = await _resolve_current_human_member(auth, session)
    repo = HumanApiKeyRepository(session)
    key = await repo.get(key_id)
    if key is None or key.member_id != member.id:
        # 존재 여부 누설 없이 404 — 본인 소유가 아니면 "없음"과 구분 안 함(다른 라우터 관례 정합).
        raise HTTPException(status_code=404, detail="API key not found")
    result = await repo.revoke(key_id)
    if result is None:
        raise HTTPException(status_code=404, detail="API key not found")
    await session.commit()
    return {"ok": True}


async def _with_moved(session: AsyncSession, me: MeResponse) -> MeResponse:
    """story 5225 (AC4): says on the answer that its organization was moved to another server (`moved_to`) — the one state that also refuses the writes. A paired window draws its line from it."""
    moved = await moved_org(session, me.org_id)
    return me if moved is None else me.model_copy(update={"moved_to": moved.moved_to})


async def _gateway_me(session: AsyncSession, gw, member_id: uuid.UUID | None) -> MeResponse:
    """story 5216 (piece A): who a gateway session is, for the web routes that read `me` (story / doc create, the lists …). ONLY what the binding says: its organization, its project (null = the whole
    organization — never another project, never a default one), the person's seat id in that organization, and the line's role (org role · project role · the binding's cap, already the lowest). Nothing
    of the account's settings (e-mail, password, providers, 2-step) — a second computer is not a settings screen. A `member_id` other than the person's own seat is refused like any other person's."""
    org_id = uuid.UUID(str(gw.org_id))
    account = uuid.UUID(str(gw.user_id))
    seat = (await session.execute(
        select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.user_id == account, OrgMember.deleted_at.is_(None))
    )).scalar_one_or_none()
    if seat is None or (member_id is not None and member_id != seat):
        raise HTTPException(status_code=403, detail="scope_forbidden")
    name = (await session.execute(
        select(Member.name).where(Member.user_id == account, Member.org_id == org_id, Member.type == "human", Member.deleted_at.is_(None))
    )).scalar_one_or_none()
    if name is None:
        name = (await session.execute(select(User.display_name).where(User.id == account))).scalar_one_or_none()
    project_id = uuid.UUID(str(gw.project_id)) if gw.project_id is not None else None
    project_name = None
    if project_id is not None:
        project_name = (await session.execute(
            select(Project.name).where(Project.id == project_id, Project.org_id == org_id, Project.deleted_at.is_(None))
        )).scalar_one_or_none()
    return await _with_moved(session, MeResponse(
        id=seat, org_id=org_id, project_id=project_id, project_name=project_name, user_id=account, name=name, type="human", role=gw.role, is_active=True,
    ))


@router.get("", response_model=MeResponse)
async def get_me(
    member_id: uuid.UUID | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),
) -> MeResponse:
    from app.services.gateway_scope import gateway_of

    gw = gateway_of(auth)
    if gw is not None:
        return await _gateway_me(session, gw, member_id)
    uid = uuid.UUID(auth.user_id)
    is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))

    if member_id:
        # S20(authz-coverage 스캐너 발견 — update_me엔 있는 self-check가 이 GET엔 없었다):
        # 명시 member_id가 caller 본인일 때만 매칭 — 아니면 임의 member의 email 등 PII를
        # 그대로 반환하던 갭(MeResponse.email 노출).
        if is_api_key:
            where_clause = (TeamMember.id == member_id) & (TeamMember.id == uid)
        else:
            where_clause = (TeamMember.id == member_id) & (TeamMember.user_id == uid)
    elif is_api_key:
        # API key 인증: auth.user_id = TeamMember.id
        where_clause = TeamMember.id == uid
    else:
        # JWT 인증: auth.user_id = user.id = TeamMember.user_id
        # app_metadata.project_id로 멀티프로젝트 유저 분기 필수
        project_id_str = auth.claims.get("app_metadata", {}).get("project_id")
        if project_id_str:
            try:
                project_id = uuid.UUID(project_id_str)
                where_clause = (TeamMember.user_id == uid) & (TeamMember.project_id == project_id)
            except (ValueError, AttributeError):
                where_clause = TeamMember.user_id == uid
        else:
            # story #2873(미르코 실측): project_id_str가 ""(0-프로젝트 org, 정상 클레임)일 때
            # falsy로 삼켜 user_id 단독 조회로 떨어지면 TeamMember가 org 무관(멀티-org 유저는
            # 임의 org 행 매치 — 뭉클랩처럼 최초 가입 org 행이 먼저 잡히는 식). org_id 클레임을
            # 반드시 함께 걸어 그 org 소속 TeamMember가 없으면 아래 org_members 폴백(139줄~)으로
            # 정확히 떨어지게 한다(0-프로젝트 org는 애초에 TeamMember 행이 없는 게 정상 형태).
            org_id_str = auth.claims.get("app_metadata", {}).get("org_id")
            if org_id_str:
                try:
                    where_clause = (TeamMember.user_id == uid) & (TeamMember.org_id == uuid.UUID(org_id_str))
                except (ValueError, AttributeError):
                    where_clause = TeamMember.user_id == uid
            else:
                where_clause = TeamMember.user_id == uid

    result = await session.execute(
        select(TeamMember)
        .options(joinedload(TeamMember.project))
        .where(where_clause)
    )
    member = result.scalars().first()

    if member is None and not is_api_key and not member_id:
        # fallback: org_members 기반 응답 — human TM 없는 org-members-only 환경 (E-ENTITY-CLEANUP S5 이후)
        org_id_str = auth.claims.get("app_metadata", {}).get("org_id")
        project_id_str = auth.claims.get("app_metadata", {}).get("project_id")
        if org_id_str:
            om_result = await session.execute(
                select(OrgMember).where(
                    OrgMember.org_id == uuid.UUID(org_id_str),
                    OrgMember.user_id == uid,
                    OrgMember.deleted_at.is_(None),
                )
            )
            org_member = om_result.scalar_one_or_none()
            if org_member:
                user_result = await session.execute(select(User).where(User.id == uid))
                user = user_result.scalar_one_or_none()
                # SID bb93ada4/#2056: canonical members 앵커의 name이 정본(update_me PATCH가
                # 여기 쓴다 — line ~247). 이 GET 폴백은 그동안 users.display_name만 읽어
                # /team-members(정본 이름 "송윤재")와 조직 브리핑 인사말(계정 핸들
                # "sellerking")이 다른 값을 보여주는 "이름 출처 두 곳" 결함이었다. members
                # 앵커 우선 조회, 없거나 비어있을 때만 display_name/email로 떨어진다.
                member_anchor = (await session.execute(
                    select(Member.name).where(
                        Member.user_id == uid,
                        Member.org_id == uuid.UUID(org_id_str),
                        Member.type == "human",
                        Member.deleted_at.is_(None),
                    )
                )).scalar_one_or_none()
                # E-ONBOARDING S2: display_name 우선. story #3758 — email/uuid 폴백 제거,
                # canonical member 앵커도 display_name도 없으면 None을 정직하게 돌린다
                # (member_resolver.py 5자리·#3755와 같은 email/id 폴백 클래스의 독립 자리).
                name = member_anchor or (user.display_name if user else None)
                # story 5041 (④ lap): «no project» is said as no project — never the organisation's id in a project's place (the hotfix that added this answer, PR 881, put it there only because the field could not say «none»; the answer
                # itself — 200, not a 404 that bounced the person to /login — stays)
                try:
                    proj_id = uuid.UUID(project_id_str) if project_id_str else None
                except (ValueError, AttributeError):
                    proj_id = None
                # story #3553(페드루 PO 라이브 재현, PO Test Org db474a4e·772609ea, 2026-09-06) —
                # 이 폴백(team_member 행 0인 owner/admin — org 소유만으로 접근)은 project_id는
                # 채우면서 project_name을 통째로 빼먹어 항상 null로 나갔다(일반 경로 211행의
                # `member.project.name`은 이 분기를 안 타 무사했다). project_id_str이 실제
                # project를 가리킬 때만 조회한다(0-project org 폴백=org_member.org_id는 project가
                # 아니라 조회할 이유가 없다 — project_name=None 그대로가 맞다).
                project_name: str | None = None
                if proj_id is not None:
                    project_name = (await session.execute(
                        select(Project.name).where(Project.id == proj_id, Project.deleted_at.is_(None))
                    )).scalar_one_or_none()
                return await _with_moved(session, MeResponse(
                    id=org_member.id,
                    org_id=org_member.org_id,
                    project_id=proj_id,
                    project_name=project_name,
                    user_id=uid,
                    name=name,
                    email=user.email if user else None,
                    type="human",
                    role=org_member.role,
                    is_active=True,
                    has_password=bool(user.hashed_password) if user else None,
                    linked_providers=_linked_providers(user) if user else [],
                    totp_enabled=bool(user.totp_enabled) if user else None,
                ))

    if member is None:
        # story 4714 AC6 — the web's proxy sends a person with NO organization at all to the onboarding and must not read it off the message's words:
        # `reason` is the machine-readable field (code stays NOT_FOUND — every other reader of the envelope is unchanged). A person who belongs to another
        # organization is a different case (the token points at one they are not in): `membership_elsewhere`, never «no organization».
        reason = NO_MEMBERSHIP_REASON
        if not is_api_key and await _has_live_membership_anywhere(session, uid):
            reason = MEMBERSHIP_ELSEWHERE_REASON
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "Member not found", "reason": reason})

    data = MeResponse.model_validate(member)
    data.project_name = member.project.name if member.project else None
    data.user_id = member.user_id

    if not is_api_key and member.user_id:
        user_result = await session.execute(select(User).where(User.id == member.user_id))
        user = user_result.scalar_one_or_none()
        if user:
            data.has_password = bool(user.hashed_password)
            data.linked_providers = _linked_providers(user)
            data.email = user.email  # E-ONBOARDING S2: User.email 노출
            data.totp_enabled = bool(user.totp_enabled)  # story #3768

    # S-MBR-03: org owner/admin → effective role 상속. /me role이 JWT role과 일치하도록.
    if not is_api_key and member.user_id:
        _ROLE_RANK: dict[str, int] = {"owner": 4, "admin": 3, "manager": 2, "member": 1}
        org_role_result = await session.execute(
            select(OrgMember.role).where(
                OrgMember.org_id == member.org_id,
                OrgMember.user_id == member.user_id,
                OrgMember.deleted_at.is_(None),
            )
        )
        org_role = org_role_result.scalar_one_or_none()
        if org_role and _ROLE_RANK.get(org_role, 0) > _ROLE_RANK.get(data.role, 0):
            data = data.model_copy(update={"role": org_role})

    return await _with_moved(session, data)


@router.get("/memberships")
async def get_my_memberships(
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> list[dict]:
    """현재 사용자가 접근할 수 있는 프로젝트 목록 (스위처 소스).

    S-MBR-FIX: TeamMember 기반 ∪ ProjectAccess grant 기반 ∪ owner/admin org 전체.
    members.py list_members grant 패턴(S-MBR-10) 정합.
    """
    current_org_id: str | None = auth.claims.get("app_metadata", {}).get("org_id")
    # uuid.UUID 객체로 바인딩 — asyncpg text() + ::uuid 캐스트가 syntax error를 유발하므로
    # CAST() 또는 파라미터 타입 지정 대신 Python uuid.UUID 객체로 직접 바인딩함 (S-MBR-FIX)
    user_id_param = uuid.UUID(auth.user_id)
    org_id_param: uuid.UUID | None = uuid.UUID(current_org_id) if current_org_id else None

    rows = await session.execute(
        text(
            """
            SELECT DISTINCT p.id::text AS project_id, p.name AS project_name, p.slug AS project_slug, p.org_id::text AS org_id
            FROM projects p
            WHERE p.deleted_at IS NULL
              AND (CAST(:org_id AS uuid) IS NULL OR p.org_id = :org_id)
              AND (
                -- 1. TeamMember 직접 등록 (기존)
                EXISTS (
                    SELECT 1 FROM team_members tm
                    WHERE tm.project_id = p.id
                      AND (tm.id = :user_id OR tm.user_id = :user_id)
                      AND tm.is_active = true
                      AND tm.type = 'human'
                )
                -- 2. ProjectAccess grant (S-MBR-10, members.py 패턴 정합)
                OR EXISTS (
                    SELECT 1 FROM project_access pa
                    JOIN org_members om ON pa.org_member_id = om.id
                    WHERE pa.project_id = p.id
                      AND om.user_id = :user_id
                      AND om.deleted_at IS NULL
                      AND pa.permission = 'granted'
                      AND (CAST(:org_id AS uuid) IS NULL OR om.org_id = :org_id)
                )
                -- 3. owner/admin은 grant 없이도 org 전체 (AC2, S-MBR-03 정합)
                OR EXISTS (
                    SELECT 1 FROM org_members om
                    WHERE om.user_id = :user_id
                      AND om.deleted_at IS NULL
                      AND om.role IN ('owner', 'admin')
                      AND (CAST(:org_id AS uuid) IS NULL OR om.org_id = :org_id)
                      AND p.org_id = om.org_id
                )
              )
            ORDER BY project_name
            """
        ),
        {"user_id": user_id_param, "org_id": org_id_param},
    )
    # story #4217 — projectSlug·orgId(가산 필드): 셸이 클라이언트 이동 뒤 현재 URL `/{ws}/{proj}`의 프로젝트를 이 목록에서
    # (org + slug)→id로 풀어 현재 프로젝트로 쓴다(공유 레이아웃은 클라이언트 이동에서 다시 렌더되지 않아 서버 prop이 옛 값).
    # slug는 org 안에서만 유일하므로 orgId를 같이 준다.
    return [
        {"projectId": row.project_id, "projectName": row.project_name, "projectSlug": row.project_slug, "orgId": row.org_id}
        for row in rows
    ]


@router.patch("", response_model=MeResponse)
async def update_me(
    body: UpdateMe,
    member_id: uuid.UUID | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> MeResponse:
    # E-ONBOARDING S1: 타겟 member를 auth에서 파생 — client Query 강제 제거(누락 시 422 해소).
    #   member_id를 명시해도 **본인 소유 member만** 매칭(ownership 강제 — 남의 프로필 변경 차단).
    uid = uuid.UUID(auth.user_id)
    is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))

    if member_id is not None:
        # 명시 member_id는 호출자 본인 것일 때만 (api_key=TeamMember.id 본인, JWT=user_id 본인)
        if is_api_key:
            where_clause = (TeamMember.id == member_id) & (TeamMember.id == uid)
        else:
            where_clause = (TeamMember.id == member_id) & (TeamMember.user_id == uid)
    elif is_api_key:
        where_clause = TeamMember.id == uid
    else:
        project_id_str = auth.claims.get("app_metadata", {}).get("project_id")
        if project_id_str:
            try:
                where_clause = (TeamMember.user_id == uid) & (TeamMember.project_id == uuid.UUID(project_id_str))
            except (ValueError, AttributeError):
                where_clause = TeamMember.user_id == uid
        else:
            # story #2873: get_me와 동일 결함 클래스 — org_id 클레임으로 스코프해 org-blind
            # 오매칭(멀티-org 유저가 다른 org의 TeamMember를 PATCH)을 차단.
            org_id_str = auth.claims.get("app_metadata", {}).get("org_id")
            if org_id_str:
                try:
                    where_clause = (TeamMember.user_id == uid) & (TeamMember.org_id == uuid.UUID(org_id_str))
                except (ValueError, AttributeError):
                    where_clause = TeamMember.user_id == uid
            else:
                where_clause = TeamMember.user_id == uid

    # AC3-5 ②: team_members가 뷰(0088) — multi-row 안전(휴먼 multi-project) .limit(1).first().
    result = await session.execute(
        select(TeamMember).where(where_clause).order_by(TeamMember.project_id, TeamMember.id).limit(1)
    )
    member = result.scalars().first()

    if member is None and not is_api_key and member_id is None:
        # a1580005: team_member 행이 없는 org-member(휴먼)도 프로필 이름을 갱신할 수 있게
        # GET /me 와 동일한 org_members 폴백을 적용. 기존엔 GET 만 폴백이 있고 PATCH 는 없어
        # "프로필 Name 변경 시 /api/me 404" 비대칭 버그가 있었다. canonical members.name 과
        # GET 폴백 표시 소스(users.display_name)를 함께 갱신해 모든 표면 정합.
        org_id_str = auth.claims.get("app_metadata", {}).get("org_id")
        project_id_str = auth.claims.get("app_metadata", {}).get("project_id")
        if org_id_str:
            org_member = (await session.execute(
                select(OrgMember).where(
                    OrgMember.org_id == uuid.UUID(org_id_str),
                    OrgMember.user_id == uid,
                    OrgMember.deleted_at.is_(None),
                )
            )).scalar_one_or_none()
            if org_member is not None:
                # GET 폴백이 읽는 표시 소스
                await session.execute(
                    sa_update(User).where(User.id == uid).values(display_name=body.name)
                )
                # canonical members 앵커(있으면) — chat/list_members 등 정합 (best-effort, 0 rows ok)
                await session.execute(
                    sa_update(Member).where(
                        Member.user_id == uid,
                        Member.org_id == uuid.UUID(org_id_str),
                        Member.type == "human",
                        Member.deleted_at.is_(None),
                    ).values(name=body.name, updated_at=func.now())
                )
                user = (await session.execute(
                    select(User).where(User.id == uid)
                )).scalar_one_or_none()
                # story 5041 (④ lap): «no project» is said as no project — never the organisation's id in a project's place (the hotfix that added this answer, PR 881, put it there only because the field could not say «none»; the answer
                # itself — 200, not a 404 that bounced the person to /login — stays)
                try:
                    proj_id = uuid.UUID(project_id_str) if project_id_str else None
                except (ValueError, AttributeError):
                    proj_id = None
                return MeResponse(
                    id=org_member.id,
                    org_id=org_member.org_id,
                    project_id=proj_id,
                    user_id=uid,
                    name=body.name,
                    email=user.email if user else None,
                    type="human",
                    role=org_member.role,
                    is_active=True,
                    has_password=bool(user.hashed_password) if user else None,
                    linked_providers=_linked_providers(user) if user else [],
                )

    if member is None:
        # 본인 소유가 아니거나 미존재 — 존재 여부 누설 없이 404
        raise HTTPException(status_code=404, detail="Member not found")
    target_id = member.id
    # AC3-5 ②: 뷰는 write 불가 — ORM mutation+flush 대신 name을 members 앵커에 UPDATE. expire 후 뷰 재조회.
    await session.execute(
        sa_update(Member).where(Member.id == target_id).values(name=body.name, updated_at=func.now())
    )
    session.expire(member)
    refreshed = (await session.execute(
        select(TeamMember).where(TeamMember.id == target_id).limit(1)
    )).scalars().first()
    return MeResponse.model_validate(refreshed or member)
