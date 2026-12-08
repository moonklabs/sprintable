"""story #3159(retention·최소층) — activation 체크리스트 + 미완주 리마인드 메일.

단계 정의는 #3157(디디 activation 깔때기 측정)과 1:1 대조 확定(2026-08-27, 페드루 중계):
①가입=users.created_at ②이메일인증=users.email_verified ③org생성=org_members role='owner'
최초 행 ④에이전트연결=그 org에 실연결(stdio verify 왕복 완주 또는 첫 왕복 완주로 함의)된
에이전트 존재(owner 필터 없음 — org 단위 사실, 초대 멤버가 연결해도 그 org는 완주. story
#3193 근본수정 — 원래는 team_members(type='agent') **존재**만 봐서 "생성"을 "연결"로
오판정했다, is_org_agent_connected 참고) ⑤첫왕복=그 org conversation에서 휴먼 발신 메시지
"이후"에 온 최초 agent 발신 메시지(존재만으론 불충분 — 순서조건, #3157과 동형 판정).

③만 owner 축 유지 — "이 유저에게 org를 귀속"하는 목적(리마인드 대상 선별)이라 초대 멤버는
자기 org를 "만든" 게 아니므로 대상에서 빠진다. ④⑤는 org_id 직스코프(누가 연결/왕복했든
그 org는 완주).
"""
from __future__ import annotations

import asyncio
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import settings
from app.models.conversation import Conversation, ConversationMessage, ConversationParticipant
from app.models.project import OrgMember
from app.models.team import TeamMember
from app.models.user import User
# story #3629 — org_member SSOT 인정 판정자가 conversations.py·channel_router.py 등
# 여러 모듈에서 재사용돼 member_resolver.py(그 규칙의 원 자리)로 옮겼다(_is_human_member
# 사설 사본 폐기, 새 판정자 발명 0 원칙을 이 모듈 간 이관에도 그대로 적용).
from app.services.member_resolver import is_human_member_condition as _is_human_member

logger = logging.getLogger(__name__)


async def get_owner_org_id(db: AsyncSession, user_id: uuid.UUID) -> uuid.UUID | None:
    """가입 유저가 owner인 org(=본인이 만든 org) 최초 행. 초대 멤버는 None."""
    return (await db.execute(
        select(OrgMember.org_id)
        .where(OrgMember.user_id == user_id, OrgMember.role == "owner")
        .order_by(OrgMember.created_at.asc(), OrgMember.id)
        .limit(1)
    )).scalar_one_or_none()


async def resolve_activation_org_id(
    db: AsyncSession, user_id: uuid.UUID, requested_org_id: uuid.UUID | None,
) -> uuid.UUID | None:
    """story #3607(prod 결함, 선생님 실측 2026-09-07, 페드루 PO 確定) — 체크리스트/딥링크
    판정 스코프. `get_owner_org_id`(가장 이른 owner org)는 "현재 화면이 보고 있는 org"와
    무관해, owner org가 둘 이상인 유저는 배너가 뜬 org와 다른 org 기준으로 판정됐다
    (dev 실측: sellerking이 moonklabs 화면에서 PO Test Org 기준 판정을 받음).

    `requested_org_id`가 있고 그 org에서 이 유저가 owner이면 그 org를 그대로 쓴다(요청
    컨텍스트 우선). 없거나(호출자가 컨텍스트를 안 준 리마인드 스윕 cron) 그 org의 owner가
    아니면(예: 초대받아 참여 중인 org 화면을 보는 중) 기존 `get_owner_org_id`로 폴백 —
    두 벌 판정자 발명이 아니라 같은 함수의 선택적 우선순위."""
    if requested_org_id is not None:
        is_owner_here = (await db.execute(
            select(OrgMember.org_id).where(
                OrgMember.user_id == user_id, OrgMember.org_id == requested_org_id, OrgMember.role == "owner",
            )
        )).scalar_one_or_none()
        if is_owner_here is not None:
            return is_owner_here
    return await get_owner_org_id(db, user_id)


async def is_org_agent_connected(db: AsyncSession, org_id: uuid.UUID, *, roundtrip_done: bool | None = None) -> bool:
    """org 단위 사실 — 실연결(stdio verify 왕복 완주) 에이전트가 하나라도 있거나, 이미
    첫 왕복(휴먼→에이전트 응답)까지 완주했으면 True.

    story #3193 근본수정 — 예전엔 `TeamMember(type='agent')` **존재**만 봤다("레코드 생성"을
    "연결"로 오판정: 연결 스텝을 건너뛰어도 에이전트 레코드는 남아 체크리스트가 거짓
    완료를 표시했다). `get_verified_map()`(워크포스 목록 "연결 안 됨" CTA와 완전히 동일한
    판별자 — story #2751②, `acked_seq >= verify_seq`)을 그대로 재사용한다 — 두 벌 판별자
    금지(PO 지시).

    ⛔PO 스티어(2026-08-28, PR#3595 리뷰) — get_verified_map만으로 끝내면 반쪽이었다.
    http-transport(온보딩 권장 탭·주 경로)는 이 durable 신호가 애초에 없어(agent_verify.py
    상단 docstring), get_verified_map만 쓰면 **실제로 첫 왕복까지 완주한 org조차 "연결"
    항목이 영구 미체크**로 뒤집힌다(CTA에선 무해한 위음성이 체크리스트에선 결함 방향이
    반전). `is_org_first_roundtrip_done()`을 OR로 더한다 — 왕복 완주는 "에이전트가
    연결됐다"의 논리적 함의(에이전트가 응답하려면 연결돼 있어야 한다)를 이미 갖고 있는
    **기존 사실의 재사용**이지, 새 판별자 발명이 아니다. 왕복 前·http 위음성 잔여는
    story #3197(durable http verified 신호 신설)로 분리 — 이 함수 범위 밖."""
    agent_ids = [
        row[0] for row in (await db.execute(
            select(TeamMember.id).where(TeamMember.org_id == org_id, TeamMember.type == "agent")
        )).all()
    ]
    if agent_ids:
        from app.services.agent_verify import get_verified_map
        verified_map = await get_verified_map(db, agent_ids, org_id=org_id)
        if any(verified_map.values()):
            return True
    # `roundtrip_done`: the caller already asked (a request asks the first round trip ONCE — see `get_activation_state`)
    return roundtrip_done if roundtrip_done is not None else await is_org_first_roundtrip_done(db, org_id)


async def _org_senders(db: AsyncSession, org_id: uuid.UUID) -> tuple[list[uuid.UUID], list[uuid.UUID]]:
    """`(person ids, agent ids)` of the organization: who may be the sender of a line in one of its rooms. A few dozen of each, read once (two small statements) so the line queries can say
    `sender_id IN (…)` instead of asking every line «is its sender a person / an agent?».

    A person = the rule of `member_resolver.is_human_member_condition` (a live `org_members` seat, or a legacy `team_members` row of type human); an agent = a `team_members` row of type agent (the
    view: an agent with no project profile is not in it — as before). Both limited to this organization: a room's lines are written by its organization's members."""
    people = set((await db.execute(select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.deleted_at.is_(None)))).scalars().all())
    people |= set((await db.execute(select(TeamMember.id).where(TeamMember.org_id == org_id, TeamMember.type == "human"))).scalars().all())
    agents = set((await db.execute(select(TeamMember.id).where(TeamMember.org_id == org_id, TeamMember.type == "agent"))).scalars().all())
    return sorted(people), sorted(agents)


def _org_first_person_lines(org_id: uuid.UUID, person_ids: list[uuid.UUID], *only_rooms):
    """the organization's rooms that hold a person's line, each with its FIRST person line's time: `(conversation_id, at)`, from a CTE computed ONCE per statement.

    «an agent line with an EARLIER person line in the room» is the same fact as «an agent line AFTER the room's FIRST person line» — so each room is asked once for its first person line, and
    its agent lines are compared with that one time (asking line by line pairs every agent line with every earlier person line — story 5120).

    How the first person line is found is the point (story 5167). It is asked of the room-and-sender index (`ix_conversation_messages_conv_sender`, 0514) with the organization's person ids, so a room
    where no person ever wrote costs a handful of index probes — never a read of its lines. Asked as «the earliest line whose sender is a person» in time order, the planner reads the room line by line
    testing each sender (two subqueries per line) and an agent-only room is read to its end: dev 12-08, 3 326 rooms and 157 913 lines, the checklist read took 1.8 s (and the version before this one
    more than 60 s). The `OFFSET 0` fence keeps the planner from turning the `min` back into that ordered read.

    MATERIALIZED keeps the CTE computed once whatever plan surrounds it; the consumer's `LIMIT` still stops it early (a materialized CTE is read lazily).

    `only_rooms` (conditions on `Conversation`) narrow the rooms BEFORE any is asked for its first person line — a room left out is never read."""
    HumanMsg = aliased(ConversationMessage)
    person_lines = (
        select(HumanMsg.created_at)
        .where(HumanMsg.conversation_id == Conversation.id, HumanMsg.sender_id.in_(person_ids))
        .correlate(Conversation)
        .offset(0)
        .subquery("person_lines")
    )
    first_at = select(func.min(person_lines.c.created_at)).correlate(Conversation).scalar_subquery()
    rooms = (
        select(Conversation.id.label("conversation_id"), first_at.label("at"))
        .where(Conversation.org_id == org_id, *only_rooms)
        .cte("org_room_first_person_line")
        .prefix_with("MATERIALIZED")
    )
    return select(rooms.c.conversation_id, rooms.c.at).where(rooms.c.at.is_not(None)).subquery("first_person_line")


def _roundtrip_agent_lines(first_person_line, agent_ids: list[uuid.UUID]):
    """the agent lines of a room of `first_person_line` (one row of the CTE above) written AFTER its first person line: `(AgentMsg, select of AgentMsg)` — read with the room-and-time index
    (`ix_conversation_messages_conv_created`): the cost follows the room's lines after that time, never the server's table. «Agent» is the organization's agent ids (`_org_senders`)."""
    AgentMsg = aliased(ConversationMessage)
    return AgentMsg, (
        select(AgentMsg).where(
            AgentMsg.conversation_id == first_person_line.c.conversation_id,
            AgentMsg.created_at > first_person_line.c.at,
            AgentMsg.sender_id.in_(agent_ids),
        )
    )


async def is_org_first_roundtrip_done(db: AsyncSession, org_id: uuid.UUID, *, senders: tuple[list[uuid.UUID], list[uuid.UUID]] | None = None) -> bool:
    """휴먼 발신 메시지 "이후"에 온 최초 agent 발신 메시지 존재(같은 conversation 안 순서조건).
    존재만 보면 #3157과 어긋난다(디디 지적) — 반드시 human_msg.created_at < agent_msg.created_at.
    story 5120 — 조직의 방에서 출발한다: 비용이 그 조직 크기에 비례(`_org_first_person_lines`). story 5167 — 사람 · 에이전트는 id 목록으로(`_org_senders`)."""
    person_ids, agent_ids = senders if senders is not None else await _org_senders(db, org_id)
    if not person_ids or not agent_ids:
        return False   # no person, or no agent, can have written: no round trip (and no statement on the lines at all)
    first_person_line = _org_first_person_lines(org_id, person_ids)
    _, agent_lines = _roundtrip_agent_lines(first_person_line, agent_ids)
    stmt = select(first_person_line.c.conversation_id).where(agent_lines.exists()).limit(1)
    row = (await db.execute(stmt)).first()
    return row is not None


async def get_first_instruction_conversation_id(
    db: AsyncSession, org_id: uuid.UUID, requester_user_id: uuid.UUID,
    *, roundtrip_done: bool | None = None, senders: tuple[list[uuid.UUID], list[uuid.UUID]] | None = None,
) -> uuid.UUID | None:
    """story #3201 — 체크리스트 "첫 지시 보내고 회신 받기" 클릭의 딥링크 타겟.

    DM 생성(`POST /api/conversations`)이 의도적으로 always-new라서(EF-S2/db75ecd0,
    uq_conversations_dm_pair도 과거에 일부러 drop됨) "그 에이전트와의 대화"가 BE에 원래
    자명하지 않다. PO 확定(2026-08-29) 우선순위 3단:
      ①왕복(휴먼→에이전트 응답) 성사된 그 대화(가장 이른 것) — is_org_first_roundtrip_done과
        동일 조인, SELECT 대상만 conversation id로 바꾼 것(두 벌 판정 로직 아님).
      ②없으면 org 최초(created_at 가장 이른) agent 참여 DM.
      ③그것도 없으면 None — FE는 None이면 신규 DM 생성 CTA(story #3201 A안)를 그대로
        재사용한다(제3의 경로 발명 금지, PO 지시).

    story #3607(prod 결함, 선생님 실측 2026-09-07) — ①②는 org 단위로만 골라 «요청 휴먼이
    실제로 그 대화의 참여자인가»를 안 봤다. agent↔agent DM(요청 휴먼 비참여)도 ②에 걸려
    골라지면 랜딩 뒤 발신이 403(conversations.py의 (conversation_id, member_id) 비참여자
    거부와 동형 — 그 403 자체는 옳다, 애초에 링크가 거기로 가면 안 된다). `requester_user_id`
    의 human TeamMember가 참여자인 대화만 후보로 좁힌다."""
    RequesterParticipant = aliased(ConversationParticipant)

    requester_is_participant = (
        select(RequesterParticipant.id)
        .where(
            RequesterParticipant.conversation_id == Conversation.id,
            _is_human_member(RequesterParticipant.member_id, user_id=requester_user_id),
        )
        .exists()
    )

    # story 5120 — from the organization's rooms that hold a person's line (`_org_first_person_lines`); the room that holds the EARLIEST such agent line comes first, as before.
    # perf: only the requester's rooms are asked at all (an organization's agent-only rooms are most of its lines)
    # story 5167 — `roundtrip_done` False (the caller asked the whole organization already): no room of the requester can hold a round trip, so none is looked for
    roundtrip_conv_id = None
    if roundtrip_done is not False:
        person_ids, agent_ids = senders if senders is not None else await _org_senders(db, org_id)
        if person_ids and agent_ids:
            first_person_line = _org_first_person_lines(org_id, person_ids, requester_is_participant)
            agent_msg, agent_lines = _roundtrip_agent_lines(first_person_line, agent_ids)
            roundtrip_conv_id = (await db.execute(
                select(first_person_line.c.conversation_id)
                .where(agent_lines.exists())
                .order_by(agent_lines.with_only_columns(func.min(agent_msg.created_at)).scalar_subquery().asc())
                .limit(1)
            )).scalar_one_or_none()
    if roundtrip_conv_id is not None:
        return roundtrip_conv_id

    return (await db.execute(
        select(Conversation.id)
        .join(ConversationParticipant, ConversationParticipant.conversation_id == Conversation.id)
        .join(TeamMember, TeamMember.id == ConversationParticipant.member_id)
        .where(
            Conversation.org_id == org_id,
            Conversation.type == "dm",
            TeamMember.type == "agent",
            requester_is_participant,
        )
        .order_by(Conversation.created_at.asc(), Conversation.id)
        .limit(1)
    )).scalar_one_or_none()


# story 4832 — the checklist steps that are the person's own in a local (embedded) install (see `get_activation_state`)
LOCAL_APPLICABLE_STEPS: tuple[str, ...] = ("agent_connected", "first_roundtrip")


async def get_activation_state(
    db: AsyncSession, user: User, *, requested_org_id: uuid.UUID | None = None,
) -> dict:
    """체크리스트/리마인드 공용 — 5단계 완료 여부 + 요약.

    story #3607(prod 결함, 페드루 PO 確定 2026-09-07) — `requested_org_id`는 HTTP 조회
    (라우터가 요청의 X-Org-Id/JWT org_id를 검증해 넘긴다)에만 있고, 리마인드 스윕 cron
    호출(`find_reminder_candidates`)은 안 준다 — 그쪽은 "대상 선별"이 목적이라 기존
    `get_owner_org_id` 그대로(불변, resolve_activation_org_id의 폴백 분기와 동일값)."""
    org_id = await resolve_activation_org_id(db, user.id, requested_org_id)
    # story 5167 — the first round trip is asked ONCE per request and handed to the two questions that need it (it used to be asked up to three times: for «agent connected», for itself, and for the room)
    senders = await _org_senders(db, org_id) if org_id else None
    roundtrip_done = await is_org_first_roundtrip_done(db, org_id, senders=senders) if org_id else False
    agent_connected = await is_org_agent_connected(db, org_id, roundtrip_done=roundtrip_done) if org_id else False
    # story #3201 — 체크리스트 "첫 지시…" 항목 클릭 딥링크. org_id 없으면(온보딩 미완주)
    # 애초에 org 스코프 쿼리 자체가 무의미 — None(FE 신규 DM CTA 폴백).
    first_instruction_conv_id = (
        await get_first_instruction_conversation_id(db, org_id, user.id, roundtrip_done=roundtrip_done, senders=senders) if org_id else None
    )
    # story #4231 — 그 대화는 조직 전체에서 고르므로(위 ①②) FE 현재 프로젝트와 다를 수 있다. 딥링크가
    # 대상 대화의 프로젝트(`?p=`)를 싣도록 그 대화의 project_id를 같이 낸다(nullable=False 컬럼).
    first_instruction_conv_project_id = (
        await db.scalar(select(Conversation.project_id).where(Conversation.id == first_instruction_conv_id))
        if first_instruction_conv_id else None
    )
    steps = {
        "signed_up": True,
        "email_verified": user.email_verified,
        "org_created": org_id is not None,
        "agent_connected": agent_connected,
        "first_roundtrip": roundtrip_done,
    }
    # story 4832 — a local (embedded) install has no sign-up: the app makes the account, its verified address and its organization on the first start, so three of the
    # five steps are done before the person has done anything and say nothing about them. The steps that COUNT there are the two that are theirs. `steps` keeps all five
    # keys (the web's type is unchanged); `applicable_steps` names the ones `completed` / `total` / `all_complete` are over. Hosted: all five, exactly as before.
    applicable = list(LOCAL_APPLICABLE_STEPS) if settings.is_embedded else list(steps)
    completed = sum(1 for k in applicable if steps[k])
    return {
        "steps": steps,
        "applicable_steps": applicable,
        "completed": completed,
        "total": len(applicable),
        "all_complete": completed == len(applicable),
        "first_instruction_conversation_id": (
            str(first_instruction_conv_id) if first_instruction_conv_id else None
        ),
        "first_instruction_conversation_project_id": (
            str(first_instruction_conv_project_id) if first_instruction_conv_project_id else None
        ),
        # story #3610(3607 잔여) 최초판은 scope_org_id(판정에 쓰인 org 값 자체)를
        # 냈는데, 유나 CHANGES-2(2026-09-07, PR#3966 리뷰·PO 채택) — FE가 그 값을
        # `orgId`(useDashboardContext, 실제로는 me.org_id=계정 기본 org, layout.tsx:140)
        # 와 비교했다. 이 둘은 다른 프레임이다 — scope_org_id는 "요청 X-Org-Id(탭
        # effective org)로 판정된 값"인데 orgId는 "계정 기본 org"라, 멀티-org 계정이
        # URL로 다른 org에 들어와 DashboardShell 자동 switch-org가 끝나기 前 창
        # (project-context-client.ts:40~52, me.org_id=A·X-Org-Id=B가 갈리는 그 자리)
        # 에서 비-owner면 폴백 scope=A=orgId가 돼 가드가 안 걸린다(B 화면에 A 진행률이
        # 새는, 이 스토리가 원래 닫으려던 바로 그 경우가 재발).
        #
        # BE는 "요청됐던 org"(requested_org_id)와 "판정에 실제로 쓰인 org"(org_id)
        # 둘 다 안다 — 그 비교를 FE에 값 2개로 떠넘기지 않고 여기서 불리언 하나로
        # 확定해 낸다. FE는 이제 orgId(다른 프레임)와 비교하지 않고 이 불리언만 본다.
        "scope_is_requested_org": org_id is not None and org_id == requested_org_id,
    }


# ─── 리마인드 스윕(BE SoT·cron) ────────────────────────────────────────────────

REMINDER_WINDOW_START_HOURS = 24  # 이 시점 이후에야 대상
REMINDER_WINDOW_END_HOURS = 48    # cron 주기 갭으로 인한 누락 방지용 상한(이 시점 넘으면 skip)


def _reminder_window_users_stmt(now: datetime):
    """The people the reminder may reach: signed up in [now-48h, now-24h), not sent yet, not opted out, still active — ONE statement for the sweep and for the in-app timer's check."""
    window_start = now - timedelta(hours=REMINDER_WINDOW_END_HOURS)
    window_end = now - timedelta(hours=REMINDER_WINDOW_START_HOURS)
    return select(User).where(
        User.created_at >= window_start,
        User.created_at < window_end,
        User.onboarding_reminder_sent_at.is_(None),
        User.marketing_email_opt_out.is_(False),
        # story #4752: a person who deleted the account gets no mail (this is the one candidate query that picks people by their sign-up time, not through an organization
        # membership — the membership-based ones (owner/admin notices) already skip a closed membership)
        User.is_active.is_(True),
        User.deleted_at.is_(None),
    )


async def has_reminder_window_users(db: AsyncSession, *, now: datetime | None = None) -> bool:
    """Whether anyone is in the reminder's window (before the per-person «all steps done» look the sweep adds). The in-app timer (story 5156) asks it before a lap."""
    stmt = _reminder_window_users_stmt(now or datetime.now(timezone.utc)).with_only_columns(User.id).limit(1)
    return (await db.execute(stmt)).first() is not None


async def find_reminder_candidates(db: AsyncSession, *, now: datetime | None = None) -> list[User]:
    """[now-48h, now-24h) 구간 가입자 중 미발송·미수신거부·미완주(all_complete=False)."""
    now = now or datetime.now(timezone.utc)
    rows = (await db.execute(_reminder_window_users_stmt(now))).scalars().all()

    candidates: list[User] = []
    for u in rows:
        state = await get_activation_state(db, u)
        if not state["all_complete"]:
            candidates.append(u)
    return candidates


def _reminder_email_body(*, app_url: str, unsub_link: str, locale: str) -> str:
    from app.services.email import render_email_shell
    from app.services.email_copy import REMINDER_COPY
    copy = REMINDER_COPY[locale]
    # story #3206 — 트랜잭셔널 3종과 동형 버튼(bg+테두리, Gmail 다크 bg 소실에도 상자로 식별).
    content = (
        f"<p style='margin:0 0 10px'>{copy['intro']}</p>"
        f"<p style='margin:20px 0'>"
        f"<a href='{app_url}' style='display:inline-block;padding:12px 24px;background:#3157FF;"
        f"border:2px solid #3157FF;color:#ffffff;text-decoration:none;border-radius:6px;"
        f"font-weight:700;font-size:14px'>{copy['cta_label']}</a></p>"
        # 유나 design:pass 권장(2026-08-27) — #888은 흰 배경 대비 3.5:1로 AA(4.5) 미달.
        # #595959로 7:1(AAA) 확保.
        "<p style='font-size:12px;color:#595959;margin:0'>"
        f"<a href='{unsub_link}' style='color:#595959'>{copy['unsub_label']}</a></p>"
    )
    return render_email_shell(content, locale=locale)


async def send_activation_reminder(db: AsyncSession, user: User) -> bool:
    """이력 스탬프는 발송 시도 여부와 무관하게 항상 기록(재시도 폭주 방지 — email.py의
    False 반환도 "재시도 가능한 일시 실패"가 아니라 "provider 미설정"이라 재시도해도 무의미)."""
    from app.core.security import create_email_unsubscribe_token
    from app.services.agent_onboarding_config import resolve_locale
    from app.services.email import send_email
    from app.services.email_copy import REMINDER_COPY

    app_url = os.getenv("NEXT_PUBLIC_APP_URL", "https://app.sprintable.ai")
    unsub_token = create_email_unsubscribe_token(str(user.id))
    unsub_link = f"{app_url}/unsubscribe?token={unsub_token}"
    # story #3205 — locale=ko 유저 → ko 메일·locale=en 유저 → en 메일(AC1).
    locale = resolve_locale(user.locale)
    delivered = await asyncio.to_thread(  # story #4403 — 동기 send_email(SMTP 10s · Resend 30s)이 이벤트 루프를 막지 않게
        send_email,
        to=user.email,
        # 유나 design:pass 권장(2026-08-27) — 해요체("완료예요") → 합니다체 정합.
        subject=REMINDER_COPY[locale]["subject"],
        html_body=_reminder_email_body(app_url=app_url, unsub_link=unsub_link, locale=locale),
    )
    user.onboarding_reminder_sent_at = datetime.now(timezone.utc)
    db.add(user)
    return delivered


async def run_reminder_sweep(db: AsyncSession) -> dict:
    """cron 진입점. 호출자가 verify_cron 등 인가를 이미 마쳤다고 가정."""
    candidates = await find_reminder_candidates(db)
    sent = 0
    for user in candidates:
        try:
            if await send_activation_reminder(db, user):
                sent += 1
        except Exception:
            logger.exception("onboarding reminder send failed user_id=%s", user.id)
    await db.commit()
    return {"candidates": len(candidates), "sent": sent}


async def unsubscribe_user(db: AsyncSession, user_id: uuid.UUID) -> bool:
    result = await db.execute(
        update(User).where(User.id == user_id).values(marketing_email_opt_out=True)
    )
    await db.commit()
    return result.rowcount > 0
