"""E-EVENTBUS P7-A S37: conversations 테이블 + Chat API."""
from __future__ import annotations

import json
import logging
import hashlib
import uuid
from collections import defaultdict
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator, model_validator
from sqlalchemy import and_, func, or_, select, text, tuple_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.datetime_query import OffsetDatetime
from app.core.config import settings
from app.core.log_safe import url_host
from app.core.pagination import assemble_page, decode_cursor, encode_cursor
from app.dependencies.auth import (
    AuthContext,
    RecipeBoundAuth,
    ServerIssuedAuth,
    get_current_user,
    get_current_user_or_gateway,
    get_verified_org_id,
    get_verified_org_id_or_gateway,
    get_verified_org_id_no_project_gate,
    gateway_commit_guard,
    get_verified_org_id_no_project_gate_or_gateway,
)
from app.dependencies.database import get_db, get_read_db
from app.models.conversation import Conversation, ConversationMessage, ConversationMessageNonce, ConversationParticipant
from app.models.doc import Doc
from app.models.event import Event
from app.models.gate import Gate
from app.models.project import OrgMember, Project
from app.models.team import AgentMessageAllowlist, TeamMember
from app.models.agent_deployment import AgentAuditLog
from app.models.webhook_config import WebhookConfig
from app.models.user_block import UserBlock
from app.routers.events import _push_to_agent
from app.schemas.attachment import validate_attachment_url
from app.services import chat_presence
from app.services import gateway_scope as _gateway_scope
from app.services.agent_runtime import supports_deterministic_command
from app.services.conversation_auth import channel_project_valid  # story #5032 (C2)
from app.services.text_preview import NOTIFICATION_BODY_PREVIEW_MAX, plain_text_preview
from app.services import mcp_attachment_upload
from app.services.live_names import mention_title, new_message_title
from app.services.asset_registry import DEFAULT_CONTAINER, sync_attachment_assets
from app.services.command_classifier import classify_command
from app.services.event_seq import assign_recipient_seq
from app.services.member_resolver import (
    UNNAMED_MEMBER_LABEL,
    ResolvedMember,
    filter_human_member_ids,
    filter_org_member_ids,
    is_human_member_condition,
    lookup_members_by_ids,
    resolve_member,
    resolve_member_identity,
)
from app.services.project_auth import is_org_owner_or_admin, project_access_valid_correlated
from app.services.storage import get_storage_provider

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v2/conversations", tags=["conversations", "Organization"])


# ─── Helpers ──────────────────────────────────────────────────────────────────

async def _enforce_agent_creator_policy(
    sender: "ResolvedMember | TeamMember",
    participant_ids: list[uuid.UUID],
    db: AsyncSession,
) -> None:
    """⭐ 불변식: 휴먼↔에이전트 대화 — 각 에이전트의 creator가 참가자(sender ∪ participant_ids)에 있어야.

    전제: 에이전트 없거나 휴먼 없으면(에이전트↔에이전트) skip.

    story #2613(PR #2824 승계 — 원 스토리 소실, fix 자체는 유효) — 403 detail을 구조화
    ({code, message, details})해 FE가 generic 실패 대신 원인(allowlist_miss·created_by_none·
    creator_not_participant)을 actionable하게 보여줄 수 있게 한다. 보안 정책 자체는 불변
    (우회·완화 없음) — 거부 사유를 «누구에게» 보이는지만 바뀐다.
    """
    if not participant_ids:
        return

    all_ids = set(participant_ids) | {sender.id}

    # 에이전트 participant 조회 — story #4868 (AC4): the `members` anchor, not the `team_members` view (an agent that lost all its projects is not in the view and its policy was skipped)
    from app.services.agent_message_policy import agent_policy_subjects, reserved_publisher_ids

    all_ids -= await reserved_publisher_ids(db, all_ids)   # the server's own voice («시스템 발행») meets no policy and is not a «person» of the room
    agent_tms = await agent_policy_subjects(db, all_ids)
    if not agent_tms:
        return  # 에이전트 없음 → skip

    agent_ids = {a.id for a in agent_tms}
    non_agent_ids = all_ids - agent_ids
    if not non_agent_ids:
        return  # ⭐ 에이전트↔에이전트 → 게이팅 skip (팀 comms 불변·핵심 안전조건, E-MSG-POLICY S1 불변)

    # 휴먼 참가자 (member_id, user_id) 수집 — mode별 인가에 둘 다 필요
    humans: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    sender_user_id = getattr(sender, "user_id", None)
    if sender.id in non_agent_ids:
        humans.append((sender.id, sender_user_id))

    remaining_ids = non_agent_ids - {sender.id}
    if remaining_ids:
        # TeamMember 조회
        tm_humans = (await db.execute(
            select(TeamMember).where(TeamMember.id.in_(remaining_ids))
        )).scalars().all()
        humans.extend((tm.id, tm.user_id) for tm in tm_humans)

        # OrgMember 조회 (grant-only 휴먼)
        tm_found_ids = {tm.id for tm in tm_humans}
        om_ids = remaining_ids - tm_found_ids
        if om_ids:
            oms = (await db.execute(
                select(OrgMember).where(OrgMember.id.in_(om_ids))
            )).scalars().all()
            humans.extend((om.id, om.user_id) for om in oms)

    human_user_ids: set[uuid.UUID] = {u for _, u in humans if u}

    # E-MSG-POLICY S1: 각 에이전트의 message_policy_mode 별 인가 — story 4714: the decision is `agent_message_policy.policy_denial`, ONE function
    # the phone's start list asks too (a person who cannot open this agent's conversation is not offered the agent)
    from app.services.agent_message_policy import policy_denial

    for agent_tm in agent_tms:
        denial = await policy_denial(db, agent_tm, humans)
        if denial is not None:
            logger.warning(
                "agent creator policy 403: agent_id=%s sender_id=%s reason=%s created_by=%s member_id=%s",
                agent_tm.id, sender.id, denial["details"]["reason"], agent_tm.created_by, denial["details"].get("member_id"),
            )
            raise HTTPException(
                status_code=403,
                detail={"code": "AGENT_MESSAGE_POLICY_DENIED", "message": denial["message"], "details": denial["details"]},
            )


async def _resolve_member(
    auth: AuthContext,
    org_id: uuid.UUID,
    db: AsyncSession,
    project_id: uuid.UUID | None = None,
) -> "ResolvedMember | TeamMember":
    """TeamMember 우선; grant-only 휴먼이면 ResolvedMember(org_member.id) 반환."""
    is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
    if is_api_key:
        # story #4846 (AC11): an agent is resolved as a MEMBER OF THE ORGANIZATION (the `members` anchor), not through the `team_members` view — the view also needs a project
        # profile / grant, which an agent loses when its only project is deleted, and it would then be «not found» in the rooms it is still a participant of. An agent of
        # ANOTHER organization is not a member here (the socket judge asks the same of its owner).
        from app.models.member import Member
        from app.services.member_resolver import ResolvedMember

        anchor = (await db.execute(
            select(Member).where(Member.id == uuid.UUID(auth.user_id), Member.org_id == org_id, Member.deleted_at.is_(None))
        )).scalars().first()
        if anchor is None:
            raise HTTPException(status_code=400, detail="Team member not found")
        # the key names a member of THIS organization; its `type` is what the anchor says (before this story the lookup did not filter by type either — a key held
        # for a person's member id still resolved), so the filter is not narrowed here. A member that was deleted is not found (the `team_members` view this lookup
        # used to go through left deleted members out: `deleted_at IS NULL` is the part of the view's filter that still applies to the anchor)
        return ResolvedMember(
            id=anchor.id, user_id=anchor.user_id, name=anchor.name, type=anchor.type, role="member", org_id=anchor.org_id,
            project_id=None, avatar_url=anchor.avatar_url, runtime_type=anchor.runtime_type,
        )

    # JWT 휴먼: team_member 먼저 시도
    filters = [TeamMember.user_id == uuid.UUID(auth.user_id), TeamMember.org_id == org_id]
    if project_id is not None:
        filters.append(TeamMember.project_id == project_id)
    tm = (await db.execute(select(TeamMember).where(*filters))).scalars().first()
    if tm is not None:
        return tm

    # team_member 없음 (grant-only 휴먼) → org_member 경로
    return await resolve_member(auth, org_id, db, project_id=project_id)


async def _resolve_room_member(
    auth: AuthContext, org_id: uuid.UUID, db: AsyncSession, conversation_id: uuid.UUID | None = None,
) -> "ResolvedMember | TeamMember":
    """story #4846 — the caller as a member of an existing ROOM. A room belongs to the organization (its project is a label, maybe none), and
    being in it is what reads and writes it (`conversation_auth`), so the member is resolved for the organization, not for the room's project:
    a participant who lost access to the room's project is still the member of the room. Who may act in WHICH room is still decided by the
    participant check / `_can_read_conversation` that every caller runs next.

    Someone who is not a member of the organization at all is not in any of its rooms: that answers 403 «Not a participant» (it was 403 «No access
    to this project» while the lookup was project-bound; the organization-level lookup says 400 «Organization member not found», and an agent key of
    another organization «Team member not found»).

    An AGENT acts in a room that has a project only while it has that project (AC12 — the user stopping an agent there is not undone by the room):
    pass `conversation_id` and the agent without the project gets 403 here, for every read and write route that resolves its caller this way."""
    try:
        member = await _resolve_member(auth, org_id, db, project_id=None)
    except HTTPException as e:
        if e.status_code == 400 and e.detail in ("Organization member not found", "Team member not found"):
            raise HTTPException(status_code=403, detail="Not a participant") from e
        raise
    if (
        conversation_id is not None and bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
        and not isinstance(auth, ServerIssuedAuth)           # the server's own notices (the system publisher is placed in ONE project) are not an agent's project act
    ):
        from app.services.conversation_auth import agent_project_valid_for_room, conversation_project

        found, conv_project_id = await conversation_project(db, conversation_id, org_id)
        # a recipe notice the publish has checked against the agent's binding passes, for the room of the project it was checked for and no other
        bound_notice = isinstance(auth, RecipeBoundAuth) and conv_project_id == auth.bound_project_id
        if found and not bound_notice and not await agent_project_valid_for_room(
            db, caller_is_agent=True, caller_id=member.id, conv_project_id=conv_project_id, org_id=org_id,
        ):
            raise HTTPException(status_code=403, detail="Not a participant")
    return member


async def _effective_org_role(
    auth: AuthContext, org_id: uuid.UUID, db: AsyncSession, sender: "ResolvedMember | TeamMember",
    project_id: uuid.UUID | None = None,
) -> str:
    """sender.role에 org owner/admin 상속(S-MBR-03). team_members 뷰는 **project role만** 주므로
    org owner/admin이 project-member로 나오는 갭(#1223 agent-view 게이트 ↔ 멤버-SSOT 뷰)을 보정 —
    /me effective-role과 일관(버그: org owner/admin이 agent-view 403).

    E-SECURITY SEC-S8(story 83ea3d6a) V(까심 전수스윕, 실HTTP 확定): 에이전트는 org-wide role
    개념이 없음(project_access.role만 존재)인데 `_resolve_member`의 agent 분기가 project_id
    무관하게 `.first()`로 임의 1행을 뽑아(P와 동형 비결정 row-pick) sender.role을 그대로
    신뢰했다 — mixed-role 에이전트(예: X=admin·Y=grant 0)가 project_x의 admin 지위를 빌려와
    project_y의 agent-only 대화를 admin-bypass로 열람할 수 있었다(참가자 아님에도 200). fix=
    project_id가 주어지면 **그 project 전용** effective role을 get_project_role(P가 쓴 SSOT)로
    재평가 — 휴먼은 원래대로 org-wide OrgMember.role(진짜 org 전체 권한이라 무관)."""
    if bool(auth.claims.get("app_metadata", {}).get("api_key_id")):
        if project_id is None:
            # story #4846: an agent holds no organization-wide role, so asked about no project (a room or a view WITHOUT one) it is no admin — it used to fall
            # back to the role of «some» team_members row, which made an agent that is admin in any project an admin of the rooms that belong to none
            return "member"
        from app.services.project_auth import get_project_role
        role = await get_project_role(db, sender.id, project_id)
        return role or "member"
    if sender.role in ("owner", "admin"):
        return sender.role
    om_role = (await db.execute(
        select(OrgMember.role).where(
            OrgMember.org_id == org_id,
            OrgMember.user_id == uuid.UUID(auth.user_id),
            OrgMember.deleted_at.is_(None),
        ).limit(1)
    )).scalar_one_or_none()
    return om_role if om_role in ("owner", "admin") else sender.role


async def _is_org_owner_or_admin(auth: AuthContext, org_id: uuid.UUID, db: AsyncSession) -> bool:
    """story #4846: owner/admin of the ORGANIZATION (the `org_members` role, not a project role); an agent key is never one."""
    if bool(auth.claims.get("app_metadata", {}).get("api_key_id")):
        return False
    role = (await db.execute(
        select(OrgMember.role).where(
            OrgMember.org_id == org_id, OrgMember.user_id == uuid.UUID(auth.user_id), OrgMember.deleted_at.is_(None),
        ).limit(1)
    )).scalar_one_or_none()
    return role in ("owner", "admin")


async def _refuse_stale_channel_seat(db: AsyncSession, conv: Conversation, member_id: uuid.UUID) -> None:
    """story #5032 (C2): the participant-only changes of a room (mute · mark read · add a participant · upload a file · status · title) are refused for a seat in a project's CHANNEL that outlived its
    project access (or whose project is gone) — the same judge as the read. Any other room: nothing asked."""
    if conv.is_project_channel is not True:
        return
    from app.services.conversation_auth import members_holding_channel_project

    if member_id not in await members_holding_channel_project(
        db, is_project_channel=True, project_id=conv.project_id, org_id=conv.org_id, member_ids={member_id},
    ):
        raise HTTPException(status_code=403, detail="Not a participant")


async def _conversation_has_human_participant(conversation_id: uuid.UUID, db: AsyncSession, org_id: uuid.UUID) -> bool:
    """True when the room has a participant who is not a confirmed agent of this organization (private: no admin bypass). One definition — `participant_is_agent`
    (conversation_auth), the same expression the readable predicate uses — so the single-room check, the bulk check and the predicate cannot disagree (story #4846 AC11).
    The attachment authorize route calls this for its admin-bypass decision."""
    from app.services.conversation_auth import participant_is_agent

    return (await db.execute(
        select(
            select(1)
            .where(ConversationParticipant.conversation_id == conversation_id, ~participant_is_agent(ConversationParticipant.member_id, org_id))
            .exists()
        )
    )).scalar_one()


async def _conversations_with_human_participant(
    conv_ids: list[uuid.UUID], db: AsyncSession, org_id: uuid.UUID,
) -> set[uuid.UUID]:
    """The subset of `conv_ids` that has a participant who is not a confirmed agent of this organization — the same definition as the readable predicate and the
    single-room check (`participant_is_agent`, story #4846 AC11): an agent of another organization, an orphan id and a person all count as a person."""
    from app.services.conversation_auth import participant_is_agent

    if not conv_ids:
        return set()
    rows = (await db.execute(
        select(ConversationParticipant.conversation_id)
        .where(ConversationParticipant.conversation_id.in_(conv_ids), ~participant_is_agent(ConversationParticipant.member_id, org_id))
        .distinct()
    )).scalars().all()
    return set(rows)


# ─── story #1976 (E-CHAT-REALTIME 트랙A): read state 서버 truth ──────────────────
# doc: chat-realtime-track-a-read-state-design §3/§4. 순수 SQLAlchemy 쿼리/stmt 조립
# 함수(DB 실행 없음) — 단위 테스트 가능(TDD RED→GREEN, DB 미기동 시에도 compile() 검증 가능).

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)  # last_read_at NULL(한 번도 안 읽음) 기준선


def _mark_read_update_stmt(conversation_id: uuid.UUID, member_id: uuid.UUID, up_to: datetime):
    """GREATEST 래칫 UPDATE — last_read_at을 단조증가만 허용(멱등·역행 방지, §4-3).

    GREATEST(COALESCE(last_read_at, epoch), up_to): 이미 더 최신 read 상태면 과거 up_to로
    덮어쓰지 않는다. WHERE가 (conversation_id, member_id) 매치 0행이면 비참여자 — 호출부가
    RETURNING 결과 None으로 403 판단.
    """
    return (
        update(ConversationParticipant)
        .where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == member_id,
        )
        .values(
            last_read_at=func.greatest(
                func.coalesce(ConversationParticipant.last_read_at, text("'epoch'::timestamptz")),
                up_to,
            )
        )
        .returning(ConversationParticipant.last_read_at)
    )


def _unread_count_stmt(conversation_id: uuid.UUID, member_id: uuid.UUID, since: datetime | None):
    """단건 unread_count — last_read_at(since) 이후 & sender IS DISTINCT FROM 나(§4-1).

    IS DISTINCT FROM(NOT !=) 필수: sender_id nullable(발신자 탈퇴 시 SET NULL) 이라 `!=`는
    SQL 3-값 논리상 NULL != x → NULL(제외) 이 돼 발신자소실 메시지가 unread에서 누락된다.
    since=None(한 번도 안 읽음)이면 _EPOCH 기준선 사용.
    """
    baseline = since if since is not None else _EPOCH
    return select(func.count(ConversationMessage.id)).where(
        ConversationMessage.conversation_id == conversation_id,
        ConversationMessage.created_at > baseline,
        ConversationMessage.sender_id.is_distinct_from(member_id),
    )


def _list_unread_counts_stmt(member_id: uuid.UUID, conv_id_list: list[uuid.UUID] | None = None, *, scope_org_id: uuid.UUID | None = None, scope_project_id: uuid.UUID | None = None):
    """list_conversations 배치 unread_count — 단일 JOIN+GROUP BY(N+1 방지, §4-2).

    대화마다 기준 시각(last_read_at)이 다른 상관 카운트라 순수 IN 배치로는 불가 — JOIN
    조건에 기준 시각 비교를 박아 넣어 페이지 대화 수(N)와 무관하게 쿼리 1회로 해결.
    INNER JOIN이라 unread=0인 대화는 결과행 자체가 없음(호출부가 dict.get(id, 0)으로 처리).

    conv_id_list=None이면 caller가 참여 중인 **모든** 대화를 대상(전량, 페이지네이션 무관) —
    story #1992(GNB unread 총합)가 `_total_unread_count_stmt`로 이 "전량 모드"를 서브쿼리로
    감싸 SUM 재사용(동일 JOIN+`IS DISTINCT FROM` 조건 SSOT, 중복 없음).
    """
    stmt = (
        select(
            ConversationParticipant.conversation_id,
            func.count(ConversationMessage.id).label("unread_count"),
        )
        .join(
            ConversationMessage,
            and_(
                ConversationMessage.conversation_id == ConversationParticipant.conversation_id,
                ConversationMessage.created_at > func.coalesce(
                    ConversationParticipant.last_read_at, text("'epoch'::timestamptz")
                ),
                ConversationMessage.sender_id.is_distinct_from(member_id),
            ),
        )
        # story #5032 (C2): a project's channel counts only for who holds its project NOW (a stale seat counts nothing)
        .where(
            ConversationParticipant.member_id == member_id,
            channel_project_valid(ConversationParticipant.conversation_id, caller_member_id=member_id, org_id=None),
        )
        .group_by(ConversationParticipant.conversation_id)
    )
    if conv_id_list is not None:
        stmt = stmt.where(ConversationParticipant.conversation_id.in_(conv_id_list))
    # story 5228: a gateway session counts the rooms of its bound organization (and, when one is bound, its project) only
    if scope_org_id is not None or scope_project_id is not None:
        stmt = stmt.join(Conversation, Conversation.id == ConversationParticipant.conversation_id)
        if scope_org_id is not None:
            stmt = stmt.where(Conversation.org_id == scope_org_id)
        if scope_project_id is not None:
            stmt = stmt.where(Conversation.project_id == scope_project_id)
    return stmt


def _total_unread_count_stmt(member_id: uuid.UUID, *, scope_org_id: uuid.UUID | None = None, scope_project_id: uuid.UUID | None = None):
    """story #1992: GNB 채팅 unread 총합(count-only) — caller의 전 참여 대화(페이지네이션 무관)
    unread_count SUM.

    `_list_unread_counts_stmt(member_id)`(conv_id_list=None → 전량 모드)를 서브쿼리로 감싸
    SUM 래퍼만 추가한다 — JOIN+`IS DISTINCT FROM` 계산 로직 재구현 없음(단일 SSOT, list_conversations
    의 per-conversation unread_count와 동일 정의). INNER JOIN 특성상 대화별 최소 1건이라도 unread가
    있어야 그룹행이 생기므로, 참여 대화가 전무하거나 전부 unread 0이면 서브쿼리 결과가 0행 —
    COALESCE(SUM(...), 0)으로 NULL을 0으로 정규화한다.
    """
    per_conv = _list_unread_counts_stmt(member_id, scope_org_id=scope_org_id, scope_project_id=scope_project_id).subquery()
    return select(func.coalesce(func.sum(per_conv.c.unread_count), 0))


async def _fetch_conversation_participants(
    conv_ids: list[uuid.UUID],
    db: AsyncSession,
    *,
    device_org_id: uuid.UUID | None = None,
) -> dict[uuid.UUID, list[dict]]:
    """story #2009: conversation(들)의 participants 배치 조회 — list_conversations의 기존
    N+1 방지 배치 로직을 단건(`get_conversation`)에서도 재사용하도록 추출(로직 복제 금지, AC).

    반환 dict shape는 두 엔드포인트가 항상 동일 JSON을 내려주도록 고정:
    `{"member_id", "name", "avatar_url", "type", "runtime_type"}` (list_conversations의
    participants 항목과 byte-identical — FE 파싱 일관성).

    story 4675 (F2) — `device_name`: the computer an agent participant is bound to now, read only when the caller passes its
    org (`device_org_id`) and only for that org's setups — a participant from another organization gets null, as does a
    human or an agent with no live desktop key.
    """
    if not conv_ids:
        return {}

    p_rows = (await db.execute(
        select(ConversationParticipant.conversation_id, ConversationParticipant.member_id)
        .where(ConversationParticipant.conversation_id.in_(conv_ids))
    )).all()

    all_member_ids = {r.member_id for r in p_rows}
    resolved_map = await lookup_members_by_ids(all_member_ids, db, org_id=device_org_id) if all_member_ids else {}   # story #4868: the room's org narrows the reserved-publisher fallback

    # E-CHAT-CMD S8b: participant 의 runtime_type 노출(에이전트만 값, 휴먼 NULL). story #4846: read from the `members` anchor, not the `team_members` view — the view
    # also needs a project profile / grant, which an agent (the server's system publisher, placed in ONE project) loses when that project is deleted, while the room
    # and its participant row stay: the participant would show no runtime.
    from app.models.member import Member

    runtime_type_map: dict[uuid.UUID, str | None] = {}
    if all_member_ids:
        rt_rows = (await db.execute(
            select(Member.id, Member.runtime_type).where(Member.id.in_(all_member_ids), Member.deleted_at.is_(None))   # story #4868 (AC5): the view left a deleted member out too
        )).all()
        runtime_type_map = {r.id: r.runtime_type for r in rt_rows}

    devices: dict[uuid.UUID, dict] = {}
    if all_member_ids and device_org_id is not None:
        from app.services.desktop_commands import bound_devices

        devices = await bound_devices(db, org_id=device_org_id, member_ids=all_member_ids)

    conv_participants: dict[uuid.UUID, list[dict]] = defaultdict(list)
    for r in p_rows:
        resolved = resolved_map.get(r.member_id)
        # story #3203 — `lookup_members_by_ids`는 요청한 모든 id에 값을 채운다(orphan도
        # 자체 placeholder ResolvedMember 반환)이라 이 `resolved`가 실제로 None인 경우는
        # 없다(all_member_ids가 비어 resolved_map={}일 때뿐인데 그럼 p_rows 자체가 없다) —
        # 이 삼항은 방어적 죽은 분기. 예전엔 여기서도 uuid 앞 8자를 지어냈으나(FE로 그대로
        # 새는 표시결함 원인지 중 하나), 이제 resolved.name 자체가 orphan이면 None이라
        # (member_resolver.py 참고) FE Participant.name(`string | null`) 계약과 맞는다.
        # story #3758(9번째, PO 決) — name=None만으로는 「실존·이름 없음」과 「orphan」을
        # 못 가른다 — ResolvedMember.resolved 비트를 그대로 payload에 실어 FE가 두 갈래를
        # (activity-log-view.tsx의 actor_id 유무 분기와 동형으로) 가르게 한다. orphan
        # placeholder도 방어적으로 없는 경우(위 주석)엔 resolved=False로 맞춘다(정직 —
        # 이 참여자가 실제로 무엇인지 하나도 모른다는 사실 그대로).
        conv_participants[r.conversation_id].append({
            "member_id": str(r.member_id),
            "name": resolved.name if resolved else None,
            "avatar_url": getattr(resolved, "avatar_url", None) if resolved else None,
            "type": resolved.type if resolved else "human",
            "runtime_type": runtime_type_map.get(r.member_id),
            "resolved": resolved.resolved if resolved else False,
            "departed": bool(getattr(resolved, "departed", False)) if resolved else False,
            "device_name": (devices.get(r.member_id) or {}).get("device_name"),
        })
    return conv_participants


async def _lookup_sender_runtime_types(
    sender_ids: set[uuid.UUID], db: AsyncSession,
) -> dict[uuid.UUID, str | None]:
    """story #3106 — 메시지 읽기 경로(list_messages 등)가 `lookup_members_by_ids`로 얻는
    ResolvedMember엔 runtime_type 컬럼이 없다(_fetch_conversation_participants가 이미
    같은 이유로 참가자 목록용 별도 배치쿼리를 쓰는 것과 동형 — 그 함수의 runtime_type_map
    블록 재사용, 로직 이중선언 아님·쿼리 셰이프만 sender_id 스코프로 좁힘). 페이지 전체를
    쿼리 1회로 해소(N+1 방지, list_messages의 member_map 배치조회와 동일 관례)."""
    if not sender_ids:
        return {}
    from app.models.member import Member      # story #4846: the anchor, not the view (see `_fetch_conversation_participants`)

    rows = (await db.execute(
        select(Member.id, Member.runtime_type).where(Member.id.in_(sender_ids), Member.deleted_at.is_(None))   # story #4868 (AC5)
    )).all()
    return {r.id: r.runtime_type for r in rows}


# story #2925(2921-S2 선행, 유나 확定 스펙) — L1 대화 행을 ProofCapsule card로 승격시킬지
# 판별하는 신호. 「참조(게이트/작업) 있는 대화만 승격·색은 참조 대상의 실제 상태가 몬다·
# 참조 없으면 plain(fail-safe·거짓 색 금지)」(2921-S2 서면 확定). 오늘 코드베이스에서 대화가
# 게이트를 "임베드"하는 유일한 실 메커니즘은 `dispatch_approval_request_cards`(approval_
# delivery.py)가 심는 `msg_metadata['approval_target']['gate_id']`뿐이다 — entity_references
# (source_type='chat_message', target_type='gate')는 이 delivery 경로가 안 거쳐(mentions
# 추출은 insert_chat_mentions·conversations.py의 일반 send_message 경로에서만 발화) 실제로
# 채워지지 않는다. 「작업(task) 상태」 폴백은 이 그라운딩에서 대화-임베드 메커니즘을 찾지
# 못해(지어내지 않는다) 이번 판에는 뺐다 — gate 참조가 없으면 null(스토리 fail-safe 원칙
# 그대로), task 전용 대화-임베드 축은 별도 결정 필요(PO/유나 확認 대상으로 완료 보고에 명시).
#
# 상태 매핑(PO 전달 유나 확定): rejected→violation(red) · approved/auto_passed→verified
# (green) · pending+requires_human→pending_human(blue) · pending(아직 human 단계 아님)·
# held→waiting(amber). voided는 4상태 어디에도 안 맞는(관리자 회수·실 판정 아님) 상태라
# 후보에서 제외한다(거짓 색 금지 원칙 — 차라리 null이 낫다).
def _derive_gate_proof_state(gate: "Gate") -> str | None:
    if gate.status == "rejected":
        return "violation"
    if gate.status in ("approved", "auto_passed"):
        return "verified"
    if gate.status == "pending":
        return "pending_human" if gate.requires_human else "waiting"
    if gate.status == "held":
        return "waiting"
    return None  # voided(또는 알려지지 않은 값) — 지어내지 않는다.


_OPEN_GATE_STATUSES = ("pending", "held")


async def _batch_resolve_linked_proof(
    conv_ids: list[uuid.UUID],
    org_id: uuid.UUID,
    db: AsyncSession,
) -> dict[uuid.UUID, dict | None]:
    """대화(들)의 「행 승격 신호」 배치 조회 — N+1 방지(리스트 크기 무관 쿼리 2개 고정,
    `_fetch_conversation_participants`/unread_map과 동일 배치 패턴). 대화당 여러 approval
    카드가 있으면(재상신 등) 열린(pending/held) 게이트를 우선하고, 없으면 가장 최근에
    해소된 게이트를 반환한다(승인 완료도 "증명"으로서 보여줄 가치가 있다는 2916-B 원칙).
    voided뿐이거나 참조가 아예 없으면 None(스토리의 fail-safe 원칙)."""
    if not conv_ids:
        return {}

    approval_rows = (await db.execute(
        select(
            ConversationMessage.conversation_id,
            ConversationMessage.msg_metadata["approval_target"]["gate_id"].astext.label("gate_id"),
            ConversationMessage.created_at,
        ).where(
            ConversationMessage.conversation_id.in_(conv_ids),
            ConversationMessage.msg_metadata["approval_target"]["gate_id"].astext.isnot(None),
        )
    )).all()
    if not approval_rows:
        return {}

    conv_candidates: dict[uuid.UUID, list[tuple[uuid.UUID, object]]] = defaultdict(list)
    all_gate_ids: set[uuid.UUID] = set()
    for row in approval_rows:
        try:
            gate_id = uuid.UUID(row.gate_id)
        except (ValueError, TypeError, AttributeError):
            continue  # 손상된/구형 payload — 지어내지 않고 건너뜀.
        conv_candidates[row.conversation_id].append((gate_id, row.created_at))
        all_gate_ids.add(gate_id)

    gates = (await db.execute(
        select(Gate).where(Gate.id.in_(all_gate_ids), Gate.org_id == org_id)
    )).scalars().all()
    gate_map: dict[uuid.UUID, Gate] = {g.id: g for g in gates}

    result: dict[uuid.UUID, dict | None] = {}
    for conv_id, candidates in conv_candidates.items():
        # 최신 배달 우선(같은 게이트가 재상신돼도 최신 참조가 "그 대화가 지금 가리키는 것").
        candidates.sort(key=lambda c: c[1], reverse=True)
        open_pick: Gate | None = None
        fallback_pick: Gate | None = None
        for gate_id, _created_at in candidates:
            gate = gate_map.get(gate_id)
            if gate is None or gate.status == "voided":
                continue
            if gate.status in _OPEN_GATE_STATUSES and open_pick is None:
                open_pick = gate
            elif fallback_pick is None:
                fallback_pick = gate
        chosen = open_pick or fallback_pick
        if chosen is None:
            continue
        state = _derive_gate_proof_state(chosen)
        if state is None:
            continue
        result[conv_id] = {"kind": "gate", "state": state, "gate_id": str(chosen.id)}
    return result


_SUMMARY_PREVIEW_MAX = 80


def _build_message_summary(content: str | None, sender_name: str | None, has_attachment: bool) -> str:
    """알림 카피용 사람-친화 summary (e2608901). 형식: "{발신자}: {내용 미리보기 80자}".

    notification-bell이 `payload.summary ?? event_type`로 렌더하므로, summary 미생성 시 raw
    이벤트명(`conversation.message_created`)이 노출됐다. 발신자+미리보기로 "무슨 일인지" 1초 노출.
    """
    name = sender_name or "Someone"
    preview = plain_text_preview(content, _SUMMARY_PREVIEW_MAX)
    if not preview:
        preview = "📎" if has_attachment else ""
    return f"{name}: {preview}" if preview else name


def sender_org_id_of(sender: "ResolvedMember | TeamMember | None") -> str | None:
    """story 4649 — 보낸 이가 속한 조직(사람·에이전트 모두). 없거나 주인 없는 sentinel(uuid 0)이면 None.
    발신 때 서버가 이 행에서 만든 값만 쓴다 — 이벤트 payload에 실린 같은 이름의 값은 읽지 않는다."""
    org = getattr(sender, "org_id", None)
    if not isinstance(org, uuid.UUID) or org == uuid.UUID(int=0):
        return None
    return str(org)


def _made_answer_data_minimal(made: dict, msg: ConversationMessage | None = None) -> dict:
    """story 5095 (B ⑤): the part of a stored message's answer that is certain without a read — `id` · `conversation_id` · the words (plain values taken before the commit); `created_at` only when it is loaded on `msg` (a server-set value
    that a failed refresh leaves unread — never made up)."""
    data: dict = dict(made)
    if msg is not None:
        try:
            created = msg.created_at
            if created is not None:
                data["created_at"] = created.isoformat()
        except Exception:  # noqa: BLE001 — an unloaded attribute (a failed refresh): left out
            pass
    return data


async def _made_answer_without_refresh(made: dict) -> dict:
    """story 5095 (B ⑤): the commit succeeded and the refresh after it did not — the message is in the room, and the answer says «made» with `id` · `conversation_id` · the words · `created_at` (read in a session of its own; left out
    when that read fails too). No deliveries are made from here (they need the values the refresh was to read); the log line carries the id."""
    data = _made_answer_data_minimal(made)
    try:
        from app.core.database import async_session_factory

        async with async_session_factory() as _s:
            created = (await _s.execute(select(ConversationMessage.created_at).where(ConversationMessage.id == uuid.UUID(made["id"])))).scalar_one_or_none()
        if created is not None:
            data["created_at"] = created.isoformat()
    except Exception:  # noqa: BLE001
        logger.warning("send_message: created_at could not be read after the commit message_id=%s", made["id"], exc_info=True)
    return {"data": data}


def _msg_payload(
    msg: ConversationMessage, sender: "ResolvedMember | TeamMember | None",
    *, references: list[dict[str, str]] | None = None,
    blocked_sender_ids: set[uuid.UUID] | None = None,
    sender_runtime_type: str | None = None,
    viewer_member_id: uuid.UUID | None = None,
) -> dict:
    # story #2319 미완(미르코 dev 라이브 실측 2026-08-02) — tombstone인데 attachments가 응답에
    # 그대로 남아 첨부(영상 등)가 계속 재생됐다. AC③(오발송 스크럽) 근거가 이걸로 무너진다 —
    # 여기서 빈 배열로 덮는다(실제 근본은 attachments.py authorize의 belongs 쿼리에 deleted_at
    # 필터를 추가한 것 — 이 payload 필터는 FE가 애초에 못 보게 하는 2차 방어).
    attachments = (msg.attachments if isinstance(msg.attachments, list) else []) if msg.deleted_at is None else []
    # story 4646 — 읽는 길을 응답에 안내(저장 데이터는 안 바꿈): 각 첨부 항목에 index와 읽는 도구 이름
    attachments = [
        {**a, "index": i, "read_with": "sprintable_get_chat_attachment"} if isinstance(a, dict) else a
        for i, a in enumerate(attachments)
    ]
    payload = {
        "id": str(msg.id),
        "conversation_id": str(msg.conversation_id),
        "thread_id": str(msg.thread_id) if msg.thread_id else None,
        "reply_count": msg.reply_count,
        "last_reply_at": msg.last_reply_at.isoformat() if msg.last_reply_at else None,
        # story #2319 — tombstone. content는 삭제 시 이미 ""로 덮여 있다(스크럽); FE는 이
        # 필드로 placeholder("삭제된 메시지입니다")를 렌더한다(i18n — 여기 문구를 안 심는다).
        "deleted_at": msg.deleted_at.isoformat() if msg.deleted_at else None,
        "content": msg.content,
        "mentioned_ids": [str(m) for m in (msg.mentioned_ids or [])],
        # E-FILE S1: 첨부 직렬화 (SSE + GET messages 공통). list 아니면 [](레거시/None/mock 안전).
        "attachments": attachments,
        # story 4649 — 데몬이 자기 조직과 대조하는 칸. 프레임 최상위로 올라온다(라이브 푸시 · 백필 둘 다).
        "sender_org_id": sender_org_id_of(sender),
        "sender": {
            "id": str(sender.id),
            "name": sender.name,
            "type": sender.type,
            "avatar_url": sender.avatar_url,
            # story #3106(#3092 후속) — 챗 아바타 뱃지가 "Agent" 폴백에 머무는 갭(sender에
            # runtime_type 미배선) 해소. write/dispatch 경로(_resolve_member가 API키 agent에
            # 돌려주는 실 TeamMember 행)는 getattr로 그냥 읽힌다(추가 쿼리 0) — read 경로
            # (list_messages 등, lookup_members_by_ids가 돌려주는 ResolvedMember엔 이 컬럼이
            # 없다)는 호출부가 배치조회해 sender_runtime_type으로 명시 주입한다(그 값이 있으면
            # 우선). human sender는 두 경로 다 자연히 None(additive, 기존 shape 비파괴).
            "runtime_type": (
                sender_runtime_type if sender_runtime_type is not None
                else getattr(sender, "runtime_type", None)
            ),
        } if sender else None,
        # e2608901: 알림 카피 — raw event_type 대신 사람-친화 summary를 payload에 동봉.
        "summary": _build_message_summary(_preview_content(msg), sender.name if sender else None, bool(attachments)),  # story 4921 — an event message's summary is the human line, not the machine text
        "created_at": msg.created_at.isoformat(),
    }
    # story #2263 AC6(오르테가 판정 2026-07-29, 스레드 7256d5cc): 읽기 경로(list_messages·
    # get_message·list_message_replies)만 이 키를 싣는다 — 그 셋만 호출부에서 `references=`
    # 를 넘긴다(항상 list, 빈 배열도 명시). 다른 호출부(SSE 디스패치·POST 전송 응답)는 넘기지
    # 않아 키 자체가 없다(기존 동작 무변경) — 그 표면들은 이미 별개의 write-time 사이드밴드
    # (`response["references"] = {stored, dropped}`, #2294/#2315)를 갖고 있어 의미가 다르다.
    # ⛔`references is None`(파라미터 미전달)과 `references=[]`(읽기 경로·저장된 참조 0건)를
    # 여기서 구분한다 — 빈 배열도 없는 배열처럼 다뤄 키를 빼면, FE가 "옛 서버라 필드가 없다"와
    # "이 메시지엔 참조가 없다"를 못 가른다(오늘 아침 유령 칩 사고의 뿌리와 같은 모양).
    if references is not None:
        payload["references"] = references
    # story #2349 AC3 — 마스킹은 tombstone(#2319)과 다르다: 서버가 안 내주는 게 아니라
    # «내려주되 클라가 가린다»(펼쳐볼 수 있어야 하는 UX). references와 동형으로 읽기 경로
    # (list_messages·get_message·list_message_replies)만 이 키를 싣는다 — viewer가 누구인지
    # 모르는 SSE/write-response 경로는 넘기지 않아 키 자체가 없다(기존 references 규율 재사용).
    if blocked_sender_ids is not None:
        payload["is_blocked_sender"] = bool(sender and sender.id in blocked_sender_ids)
    # story #4430 — how many participants a block kept this message from, shown to its sender only (never to the blocker
    # or anyone else — a count, never who: PO 16:20Z). Read paths pass the viewer; the send answer carries its own
    # `delivery` block instead.
    # read like _activation_payload: loaded values only (__dict__), never a lazy load inside this sync builder
    _meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    withheld = _meta.get(DELIVERY_WITHHELD_KEY) if isinstance(_meta, dict) else None
    if withheld and viewer_member_id is not None and msg.sender_id == viewer_member_id:
        payload["delivery_withheld"] = withheld
    # story 5032 (C2) — what the server DECIDED about who receives this line (agents by id · people as a count), shown under the sender's bubble. The sender's reads only (list · single · replies · the
    # send answer's own echo); no recipient and no observer gets the key at all. Machine fields only — the screen words it. A tombstone serves none.
    decision = _meta.get(DELIVERY_DECISION_KEY) if isinstance(_meta, dict) else None
    if isinstance(decision, dict) and viewer_member_id is not None and msg.sender_id == viewer_member_id and msg.deleted_at is None:
        payload[DELIVERY_DECISION_KEY] = decision
    # E-ACTIVATION S1: typed activation 필드 top-level 노출(없으면 None). connector 헤더 주입용.
    payload.update(_activation_payload(msg))
    # story #4903 — a tombstone serves NO card: the approval / event / server-command cards live in `msg_metadata` and carry words of their own
    # (an approval's resolution note, an event's payload…) that the tombstone (`content = ""`) did not clear. The keys stay, empty (the shape is the same).
    if msg.deleted_at is None:
        payload.update(_delivery_timing_payload(msg, viewer_member_id))
    _cards = (_approval_payload, _event_payload, _server_command_payload, _card_payload, _unfurl_payload, _under_refs_payload, _blocks_payload, _block_answers_payload, _updated_payload, _correction_payload)
    for _card in _cards:
        _fields = _card(msg)
        payload.update({k: None for k in _fields} if msg.deleted_at is not None else _fields)
    return payload


_ACTIVATION_KINDS = frozenset({"request", "handoff", "result", "ack"})

# story #4430 — a message a block kept from some participants: the metadata key on the sent line, and the closed reason.
DELIVERY_WITHHELD_KEY = "delivery_withheld"
DELIVERY_WITHHELD_REASON_BLOCKED = "recipient_blocked_sender"
# story 5032 (C2) — the delivery the router actually decided, kept on the sent line for the sender's later reads (metadata key = the payload key = the send answer's key).
DELIVERY_DECISION_KEY = "delivery_decision"


async def _delivery_decision_of(
    db: AsyncSession, org_id: uuid.UUID, sender_id: uuid.UUID,
    participant_ids: set[uuid.UUID], routed_ids: set[uuid.UUID], held_back_ids: set[uuid.UUID],
) -> dict:
    """story 5032 (C2) — {"agents_delivered": [id…], "agents_not_delivered": [id…], "humans_delivered": n} for one sent line, built on what the ROUTER saw, not on a fresh read of the room:

      · `routed_ids` = the member ids of the router's decisions — already canonical (an old human alias resolved), in this org, living and (in a project's channel) holding the project; `held_back_ids` = who the
        send then holds back (agents its runtime cannot take a command · a server command already run · people who blocked the sender). delivered = routed − held back − the sender.
      · people are COUNTED from those delivered ids, never matched against the raw participant rows (a participant stored under an old alias id would otherwise never equal the router's canonical id and the
        count would fall short) — and never named. Whoever is delivered and is not an agent is a person.
      · agents are the only ones that need the participant rows (an agent the router left out is in no decision): `participant_ids` is the rows the pre-check read right after routing (the same savepoint — a
        participant added or removed in the instant between the two reads can be missing from «not delivered» for that one line; the delivered side always comes from the router itself). The ids of those rows are
        raw, so they are narrowed to AGENTS OF THIS ORGANIZATION THAT ARE NOT DELETED (`members.org_id` · `deleted_at IS NULL` — the same rows the `team_members` view hands the router): a row left by another
        organization or by a deleted agent is never reported (its id would otherwise be shown to the sender for the first time and kept on the line). An agent that is inactive or lost the room's project is
        kept: the router leaves it out of its decisions (an agent without the project is cut from a room that has one), so it lands in «not delivered» with no further rule — it IS in the room.
      · no reason and no name is carried (muted · «only when called» · chain cap · a block · no project — the screen finds the name from the participant list by id).
    The sender (under its alias id too) is in none of the lists."""
    from app.models.member import Member
    from app.services.member_resolver import canonicalize_member_ids

    sender_ids = {sender_id} | set((await canonicalize_member_ids({sender_id}, db)).values())
    delivered = routed_ids - held_back_ids - sender_ids
    candidates = (participant_ids | routed_ids) - sender_ids
    agent_ids: set[uuid.UUID] = set()
    if candidates:
        agent_ids = set((await db.execute(
            select(Member.id).where(
                Member.id.in_(candidates), Member.org_id == org_id, Member.type == "agent", Member.deleted_at.is_(None),
            )
        )).scalars().all())
    return {
        "agents_delivered": sorted(str(i) for i in agent_ids & delivered),
        "agents_not_delivered": sorted(str(i) for i in agent_ids - delivered),
        "humans_delivered": len(delivered - agent_ids),
    }

# story 5046 (C13) — the server's record of how a message went into a working agent's turn: the metadata key (server-written only, by the agent's own host report) and the closed «via» words.
# `turn` = steered into the turn that was running · `next_turn` = held and sent as the next turn (after the running one ended).
DELIVERY_LOG_KEY = "delivery_log"
DELIVERY_VIA = frozenset({"turn", "next_turn"})


def _activation_meta(req: "SendMessageRequest") -> dict | None:
    """E-ACTIVATION S1: typed-activation 필드 → msg_metadata['activation']. 없으면 None(완전 additive).
    audience는 빈/None이면 저장 안 함(=all·현행) — 서버가 org 필터한 값을 받는다(호출부).
    message_kind는 4개 enum만 수용(개행/자유텍스트 헤더 오염 차단 — 까디르 QA)."""
    act: dict = {}
    if req.audience:
        act["audience"] = [str(a) for a in req.audience]
    if req.message_kind in _ACTIVATION_KINDS:
        act["kind"] = req.message_kind
    if req.expects_response is not None:
        act["expects_response"] = bool(req.expects_response)
    return {"activation": act} if act else None


def _event_meta(req: "SendMessageRequest") -> dict | None:
    """story #2637 AC 0-a: req.event_context({"event_key","payload"}) → msg_metadata['event'].
    story #3332 — "refs"(발행 시점에 서버가 계산한 참조 토큰, block_template의 {{ref.X}}용)도
    같은 dict에 additive로 실린다. 없으면 None(완전 additive) — publish_registry_event만
    이 필드를 채운다."""
    return {"event": req.event_context} if isinstance(req.event_context, dict) else None


def _card_meta(req: "SendMessageRequest") -> dict | None:
    """story 5034 (C4): req.card({kind, ref}) → msg_metadata['card']. Re-normalised on the way in (the request model already did; this is the one place that writes it). None when absent."""
    from app.services.chat_card import normalize_card

    card = normalize_card(req.card)
    return {"card": card} if card else None


def _delivery_meta(req: "SendMessageRequest") -> dict | None:
    """story 5030 — req.delivery_member_ids → msg_metadata['delivery']['member_ids'] (strings). Read by channel_router only; no client payload carries it."""
    ids = getattr(req, "delivery_member_ids", None)
    out: dict = {}
    if ids:
        out["member_ids"] = [str(i) for i in ids]
    if getattr(req, "delivery_mode", None) == "after_turn":  # story 5046: `now` is the default — never stored
        out["mode"] = "after_turn"
    return {"delivery": out} if out else None


def _work_item_meta(req: "SendMessageRequest") -> dict | None:
    """story #3828(UX-v3·대화·BE 1) — req.work_item({type, id}) → msg_metadata['work_item'].
    approval_target(approval_delivery.py)과 같은 namespace 패턴이지만 그쪽은 send_message()를
    우회해 ConversationMessage를 직접 구성하는 별도 경로(#2604 승인 카드 전용)라 이 함수와
    실제로 만날 일이 없다 — 여긴 event_context와 동형으로 이 함수의 기존 확장 메커니즘을
    그대로 따른다. GET /conversations?work_item_type=&work_item_id= 조회(story #3828)가
    이 키를 읽는다. 없으면 None(완전 additive)."""
    return (
        {"work_item": {"type": req.work_item.type, "id": str(req.work_item.id)}}
        if req.work_item is not None else None
    )


def _combined_msg_metadata(req: "SendMessageRequest") -> dict | None:
    """_activation_meta/_event_meta/_work_item_meta 전부 독립 namespace라 병합 — 한쪽만
    있어도, 전부 없어도(None), 이론상 여럿 있어도 안전하게 합친다(각 필드가 optional이라
    자연히 배타적이 되는 경우가 대부분이나 강제하지 않음)."""
    merged: dict = {}
    act = _activation_meta(req)
    if act:
        merged.update(act)
    ev = _event_meta(req)
    if ev:
        merged.update(ev)
    wi = _work_item_meta(req)
    if wi:
        merged.update(wi)
    cd = _card_meta(req)
    if cd:
        merged.update(cd)
    dl = _delivery_meta(req)
    if dl:
        merged.update(dl)
    if getattr(req, "blocks", None):  # story 5061 (K1): already normalized by the request model
        merged["blocks"] = req.blocks
        if getattr(req, "preset", None):  # story 5066 (K5): which form the blocks were spread from (blocks sent by hand carry none)
            merged["preset"] = req.preset
        # story 5066 (K5c): whose words are they? `True` = the server's summary of the blocks (an update rewrites them with the new blocks) · `False` = the agent's OWN words (never rewritten — not even when they happen to read like a summary).
        # A row without the key is from before this marker existed: only THEN does an update compare the words with the summary.
        merged["summary_filled"] = bool(getattr(req, "_summary_filled", False))
    if getattr(req, "corrects", None):  # story 5066 (K5c-3): which earlier message this one corrects (checked in `send_message_core` before anything is written)
        merged["corrects"] = str(req.corrects)
    return merged or None


def _activation_payload(msg: "ConversationMessage") -> dict:
    """msg_metadata['activation'] → payload top-level(audience/message_kind/expects_response).
    ⚠️ __dict__ 로 «이미 로드된 값만» 읽는다 — `getattr(msg, 'msg_metadata')`는 미로드 컬럼에
    async lazy-load(refresh)를 유발해 sync _msg_payload 안에서 greenlet_spawn 크래시(realdb GET/list).
    __dict__.get = 로드 안 됐으면 None·SimpleNamespace fake 안전·dispatch 경로는 방금 set해 값 있음."""
    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    act = meta.get("activation") if isinstance(meta, dict) else None
    act = act or {}
    return {
        "audience": act.get("audience"),
        "message_kind": act.get("kind"),
        "expects_response": act.get("expects_response"),
    }


def _approval_payload(msg: "ConversationMessage") -> dict:
    """story #2604 P2(delivery-contract-blueprint-v0-1): msg_metadata['approval_target'] →
    payload top-level(없으면 None). _activation_payload와 동형(additive·__dict__ 전용 read —
    동일 greenlet_spawn 회피 이유). 카드 *렌더*는 FE 몫 — 여기는 스키마만 실어 나른다."""
    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    target = meta.get("approval_target") if isinstance(meta, dict) else None
    return {"approval_target": target if isinstance(target, dict) else None}


def _operator_reply_target_gate_id(root_msg: "ConversationMessage | None") -> uuid.UUID | None:
    """story #3279(지원v1·후속) — root_msg(스레드 답장의 부모, 이미 explicit SELECT로 로드된
    값)가 support 에스컬레이션 카드(approval_delivery.py가 만드는 approval_target.work_item_type
    =="support_escalation")면 그 gate_id를 돌려준다. 카드가 아니거나 gate_id가 없거나
    malformed면 None(=배달 대상 아님) — send_message()가 이 값이 있을 때만 background task를
    큐잉한다. _approval_payload와 달리 root_msg는 이 요청 안에서 방금 로드한 값이라
    msg_metadata가 이미 채워져 있음이 보장된다(__dict__ 우회 불필요, 직접 속성 접근 안전)."""
    if root_msg is None or not root_msg.msg_metadata:
        return None
    approval_target = root_msg.msg_metadata.get("approval_target")
    if not isinstance(approval_target, dict) or approval_target.get("work_item_type") != "support_escalation":
        return None
    gate_id_raw = approval_target.get("gate_id")
    if not gate_id_raw:
        return None
    try:
        return uuid.UUID(str(gate_id_raw))
    except ValueError:
        logger.warning("operator reply skip — malformed gate_id in approval_target=%r", gate_id_raw)
        return None


def _preview_content(msg: "ConversationMessage") -> str:
    """story 4921 — the text a person sees for this message in a preview (the bell's summary · a notification body · the activity log): for an event message whose `content` is the machine text an
    agent reads («[이벤트] preset.x», «- key: value» lines) it is the human line built from the event card; every other content is returned as it is."""
    from app.services.event_message_text import human_event_text

    content = msg.content or ""
    return human_event_text(content, _event_payload(msg).get("event")) or content


def _event_payload(msg: "ConversationMessage") -> dict:
    """story #2637 AC 0-a: msg_metadata['event'] → payload top-level(없으면 None).
    _approval_payload와 동형(additive·__dict__ 전용 read — 동일 greenlet_spawn 회피 이유).
    FE가 이 필드로 "이벤트 발행 메시지"임을 알고 event_key로 block_template을 찾는다
    (#2637 렌더러 축, FE 레인) — 여기는 스키마만 실어 나른다."""
    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    event = meta.get("event") if isinstance(meta, dict) else None
    return {"event": event if isinstance(event, dict) else None}


def _notification_event(msg: "ConversationMessage", sender_name: str) -> dict:
    """story #4883 — the `event` of a notification row: the message's own card (`event_key`, `payload`, `refs` — whatever the sender put in `event_context`) with the sender's name the SERVER worked
    out. The name is written LAST: it was written first and the card spread after it, so a sender that put `sender_name` in its `event_context` replaced it (and 4875's withheld copy, which keeps only
    the name, kept the forged one). Every other key is as the sender sent it."""
    card = _event_payload(msg).get("event") or {}
    # story #4903 — the message's id rides on the card (an id, never words): a delete finds ITS notification rows by it (the row has no other link to the message). Written last, like the name.
    return {**card, "sender_name": sender_name, "message_id": str(msg.id)}


def _delivery_timing_payload(msg: "ConversationMessage", viewer_member_id: uuid.UUID | None = None) -> dict:
    """story 5046 (C13): the sender's choice of WHEN a working agent gets this message, and the server's record of when it did. Additive and sparse — a message sent the old way (`now`, nothing reported) carries NO new key:
    `delivery_mode: "after_turn"` only when the sender chose it (every reader — the agent's host needs it) · `delivery_log: {agent_member_id: {via, at}}` once an agent's host has reported how the message went into its turn
    (`report_message_delivery`) — the SENDER's reads only, like story 5032's `delivery_decision` (the line under the sender's bubble): no recipient and no observer gets the key.
    `__dict__`-only read like the other metadata payloads (no lazy load inside the sync serializer)."""
    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    if not isinstance(meta, dict):
        return {}
    out: dict = {}
    delivery = meta.get("delivery")
    if isinstance(delivery, dict) and delivery.get("mode") == "after_turn":
        out["delivery_mode"] = "after_turn"
    log = meta.get(DELIVERY_LOG_KEY)
    if isinstance(log, dict) and viewer_member_id is not None and msg.sender_id == viewer_member_id:
        clean = {
            str(k): {"via": v["via"], "at": v["at"]}
            for k, v in log.items()
            if isinstance(v, dict) and v.get("via") in DELIVERY_VIA and isinstance(v.get("at"), str)
        }
        if clean:
            out["delivery_log"] = clean
    return out


def _card_payload(msg: "ConversationMessage") -> dict:
    """story 5034 (C4): msg_metadata['card'] → payload top-level `card` ({kind, ref} or None). Read back through the same `normalize_card` as the write (a stored value that does not fit is served as no card);
    additive · `__dict__`-only read like the other card payloads (no lazy load inside the sync serializer)."""
    from app.services.chat_card import normalize_card

    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    return {"card": normalize_card(meta.get("card")) if isinstance(meta, dict) else None}


def _updated_payload(msg: "ConversationMessage") -> dict:
    """story 5066 (K5c-2): `msg_metadata.updated = {n, at}` → payload `updated` (the card's «updated · when · n-th»), only beside blocks that still fit and only in the shape the update writes (a small positive integer and an ISO moment) — anything else is none."""
    from app.services.chat_blocks import read_blocks

    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    raw = meta.get("updated") if isinstance(meta, dict) and read_blocks(meta.get("blocks")) is not None else None
    if not isinstance(raw, dict):
        return {"updated": None}
    n, at = raw.get("n"), raw.get("at")
    import re

    if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n < 1_000_000 or not isinstance(at, str) or len(at) > 40 or not re.fullmatch(_ISO_MOMENT, at):
        return {"updated": None}
    try:
        datetime.fromisoformat(at.replace("Z", "+00:00"))
    except ValueError:
        return {"updated": None}
    return {"updated": {"n": n, "at": at}}


def _blocks_payload(msg: "ConversationMessage") -> dict:
    """story 5061 (K1): msg_metadata['blocks'] → payload top-level `blocks` (the normalized list or None). Read back through `read_blocks` (a stored value that does not fit is served as none — the message then shows its
    own words); additive · `__dict__`-only read like the card payloads."""
    from app.services.chat_blocks import read_blocks

    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    blocks = read_blocks(meta.get("blocks")) if isinstance(meta, dict) and meta.get("blocks") is not None else None
    import re

    raw_preset = meta.get("preset") if blocks is not None and isinstance(meta, dict) else None
    # (story 5066 K5: the form name — only beside blocks that still fit, and only a NAME: a short lowercase word with underscores, never a stored string of another shape served raw)
    preset = raw_preset if isinstance(raw_preset, str) and re.fullmatch(r"(?:org\.)?[a-z][a-z0-9_]{0,63}", raw_preset) else None
    # story 5101: whose words are on this message — `False` = the agent's own (the room shows them beside the card) · `True` = the server's summary (the card alone) · None = no blocks. The same rule the edit road uses.
    words_are_summary = words_are_server_summary(getattr(msg, "content", None) or "", meta.get("summary_filled", _NO_MARKER), blocks) if blocks is not None else None
    return {"blocks": blocks, "preset": preset, "words_are_summary": words_are_summary}


def _block_answers_payload(msg: "ConversationMessage") -> dict:
    """story 5062 (K2): `block_answers` — the press that stands for each answered `choices` / `actions` block of a card (None when none) — and `block_answer` on the LINE a press leaves in the room (what it answers: message ·
    block · value · label · the options; the screen draws it as a small line, not a bubble). A SEPARATE payload piece from `_blocks_payload` (that one's shape is pinned by the K5 tests); additive · `__dict__`-only read."""
    from app.services.chat_block_answers import served_answers

    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    return {
        "block_answers": served_answers(meta),
        "block_answer": meta.get("block_answer") if isinstance(meta, dict) and isinstance(meta.get("block_answer"), dict) else None,
    }


def _correction_payload(msg: "ConversationMessage") -> dict:
    """story 5066 (K5c-3): msg_metadata['corrects'] / ['corrected_by'] → payload top-level `corrects` (the id of the earlier message this one corrects) and `corrected_by` ({id, at}: the later message that corrected this one).
    Each is served only in the shape the server writes (a UUID · an ISO moment with its zone) — anything else is none. A keyed read (`__dict__`-only like the other card payloads)."""
    import re

    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    if not isinstance(meta, dict):
        return {"corrects": None, "corrected_by": None}
    by = meta.get("corrected_by")
    by_id = _uuid_text(by.get("id")) if isinstance(by, dict) else None
    by_at = by.get("at") if isinstance(by, dict) else None
    ok_at = isinstance(by_at, str) and len(by_at) <= 40 and re.fullmatch(_ISO_MOMENT, by_at) is not None
    return {"corrects": _uuid_text(meta.get("corrects")), "corrected_by": {"id": by_id, "at": by_at} if by_id and ok_at else None}


def _uuid_text(v: object) -> str | None:
    if not isinstance(v, str) or len(v) > 40:
        return None
    try:
        return str(uuid.UUID(v))
    except ValueError:
        return None


def _under_refs_payload(msg: "ConversationMessage") -> dict:
    """story 5063 (K3): msg_metadata['under_refs'] → payload top-level `under_refs` (a list of `{kind, ref}` POINTERS or None). Nothing else about the objects is stored or served here — their title and state are read, for each viewer,
    by the part that draws the progress card under the words. Read back through `normalize_under_refs` (a stored value that does not fit is none); additive · `__dict__`-only read."""
    from app.services.chat_agent_help import normalize_under_refs

    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    return {"under_refs": normalize_under_refs(meta.get("under_refs")) if isinstance(meta, dict) else None}


def _unfurl_payload(msg: "ConversationMessage") -> dict:
    """story 5059 (A): msg_metadata['unfurl'] → payload top-level `unfurl` ({kind, ref} or None) — the object an AGENT's words are shown with, under them (the words stay; `card` is the other way: the card instead of the words).
    Read back through `normalize_unfurl` (a stored value that does not fit is served as none); additive · `__dict__`-only read like the card payloads."""
    from app.services.chat_card import normalize_unfurl

    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    return {"unfurl": normalize_unfurl(meta.get("unfurl")) if isinstance(meta, dict) else None}


def _server_command_payload(msg: "ConversationMessage") -> dict:
    """story #3143(9a5abc24) PO 리뷰 델타 — msg_metadata['server_command'] → payload
    top-level(없으면 None). _approval_payload/_event_payload와 동형(additive·__dict__
    전용 read — 동일 greenlet_spawn 회피 이유). FE(#92f00dc4, 유나 규격 ⚡배지+4상태)가
    이 필드 하나로 "서버가 직접 집행한 카드"임을 텍스트 휴리스틱 없이 판별한다 — 카드
    렌더는 FE 몫, 여기는 스키마(command/outcome)만 실어 나른다."""
    meta = (getattr(msg, "__dict__", None) or {}).get("msg_metadata")
    server_command = meta.get("server_command") if isinstance(meta, dict) else None
    return {"server_command": server_command if isinstance(server_command, dict) else None}


async def _viewer_blocked_sender_ids(
    auth: AuthContext, org_id: uuid.UUID, db: AsyncSession,
) -> tuple[set[uuid.UUID], uuid.UUID | None]:
    """story #2349 — 읽기 경로 전용. viewer(현재 caller)가 차단한 member_id 집합 + viewer 자신의 member id(story #4430 —
    보낸 사람에게만 보이는 `delivery_withheld`용 · 못 풀면 None).

    story #4444 — a grant-only person (no team-member row) can block now too, so their blocks mask as well: the key is
    their member id either way.
    """
    resolved = await _resolve_member(auth, org_id, db)
    viewer_id = getattr(resolved, "id", None)
    if viewer_id is None:
        return set(), None
    rows = (await db.execute(
        select(UserBlock.blocked_member_id).where(UserBlock.blocker_member_id == viewer_id)
    )).scalars().all()
    return set(rows), viewer_id


async def _bump_thread_counters(db: AsyncSession, root_id: uuid.UUID) -> None:
    """a reply into a thread: the root message's reply_count / last_reply_at move atomically. One place for the ordinary send and for the result card of a server command (story 4847)."""
    await db.execute(
        update(ConversationMessage)
        .where(ConversationMessage.id == root_id)
        .values(reply_count=ConversationMessage.reply_count + 1, last_reply_at=datetime.now(timezone.utc))
    )


async def _dispatch_conversation_event(
    db: AsyncSession,
    conversation: Conversation,
    msg: ConversationMessage,
    org_id: uuid.UUID,
    sender: "ResolvedMember | TeamMember",
    exclude_ids: set[uuid.UUID] | None = None,
    webhook_covered_ids: set[uuid.UUID] | None = None,
    references: list[dict[str, str]] | None = None,
    wake_required: set[uuid.UUID] | None = None,
) -> list[tuple[str, dict]]:
    """conversation:message → Event INSERT + flush. push 페이로드 반환 (commit 후 호출).

    exclude_ids: SSE 발송에서 제외할 member_id 집합 (Discord 수신자 등).
    webhook_covered_ids: E-EVENT-1CONFIG — webhook 으로 전달되는(=SSE enqueue 스킵할) agent
        member 집합. send_message 요청 트랜잭션서 webhook 전달 대상과 **같은 snapshot** 으로
        산출돼 넘어온다(resolve_conversation_webhook_targets) → skip↔deliver 동일 결정·TOCTOU 차단.
    references: story #2889(S2h, #2263 AC6이 남긴 "SSE/POST 응답은 이 키가 없다" 갭을 닫는다) —
        send_message가 insert_chat_mentions 직후 같은 트랜잭션에서 fetch_stored_references로
        해소해 넘긴다. None이면 기존 동작(키 자체 없음) 무변경 — 이 함수의 다른 잠재 호출부를
        회귀시키지 않는다.
    wake_required: story #4761 — 넘기면 «이 메시지가 스스로는 닿지 않는» 에이전트(웹훅 대상도 아니고 살아 있는 게이트웨이
        스트림도 없음 = 맨 호스팅 MCP)의 member id가 여기에 담긴다. 그런 에이전트에겐 «입력 중»(set_working)을 켜지 않는다.
    반환값: [(pid_str, payload)] — db.commit() 완료 후 _push_to_agent() 호출용.
    """
    # story #4846: a room without a project is a room like any other — its events carry no project (events.project_id is nullable).
    payload = _msg_payload(msg, sender, references=references)

    # story #2650: SSE/webhook 패리티 — conversation_webhook.py가 이미 하는 첨부 컨텍스트 주입
    # (attachment_context.py, IDOR-safe·conversation 스코프 게이트 포함)을 SSE 수신자에게도
    # 재사용한다. webhook-covered 수신자는 아래 참여자 루프에서 스킵돼(webhook이 대신 전달)
    # 이 주입은 순수 SSE-only 수신자 payload에만 실린다 — 중복 주입 없음. 이 함수 로컬
    # `payload` dict만 변경하므로 _msg_payload()의 다른 호출부(list_messages 등 읽기 경로)엔
    # 무영향(호출마다 새 dict). 실패는 best-effort(전달 자체는 막지 않음, webhook 경로와 동형) —
    # 로그는 개수만(서명 URL 문자열은 어떤 로그에도 안 찍는다, PO 지적).
    if msg.attachments:
        try:
            from app.services.attachment_context import build_attachment_context
            _ctx, attachment_images = await build_attachment_context(
                msg.attachments, project_id=conversation.project_id,
                conversation_id=conversation.id, org_id=org_id,
            )
            if _ctx:
                _base = payload.get("content") or ""
                payload["content"] = (_base + _ctx) if _base else _ctx.lstrip()
            payload["images"] = attachment_images
            if _ctx or attachment_images:
                logger.info(
                    "attachment_context SSE 주입 message_id=%s attachment_count=%d images=%d",
                    msg.id, len(msg.attachments), len(attachment_images),
                )
        except Exception:
            logger.warning(
                "attachment_context SSE 주입 실패 message_id=%s", msg.id, exc_info=True,
            )

    # 참여자 조회 — story #4500: this org's conversation · this org's members only
    from app.services.member_resolver import conversation_member_ids_in_org, without_agents_lacking_the_rooms_project

    participant_ids = (
        await conversation_member_ids_in_org(db, conversation.id, org_id)
    ) - {sender.id} - (exclude_ids or set())
    # story #4846 (AC14): an agent that has not the room's project cannot read the room (AC12) — and is not sent its words either (the webhook / channel decisions in
    # `route_message` take the same cut, in `conversation_member_ids_of_its_org`)
    participant_ids = await without_agents_lacking_the_rooms_project(db, conversation.id, org_id, participant_ids)

    if not participant_ids:
        return []

    from app.services.request_memo import member_types

    member_type_map = await member_types(db, set(participant_ids))

    # E-EVENT-1CONFIG(이중수신 박멸): webhook-covered agent recipient 는 SSE enqueue 스킵 —
    # webhook 경로(deliver_conversation_message_webhook)가 동일 메시지를 전달하므로(대칭). covered
    # 집합은 webhook 실 전달 대상과 같은 snapshot 으로 산출돼(authorized=mentioned 우선·sender 제외 /
    # member-bound / project 독립 / member_id=null 브로드캐스트 제외) 넘어온다 → 비-mentioned
    # participant·human·broadcast 는 covered 밖 → SSE 유지(silent loss 0). human Event 는 무변경(FORK2).
    webhook_covered = webhook_covered_ids or set()

    events_to_push: list[tuple[str, Event]] = []
    _set_working_any = False
    # story #4761 (D3): «입력 중» only for an agent the message really reaches (webhook · live gateway stream). The bare hosted
    # MCP reads Sprintable only while calling a tool — nothing starts it, so «typing» for it was false for the whole TTL.
    _agent_pids = {pid for pid in participant_ids if member_type_map.get(pid, "human") == "agent"}
    from app.services.agent_push_reach import push_reachable_agent_ids

    try:
        if _agent_pids:  # no agent recipient → nothing to ask (and no savepoint to open)
            async with db.begin_nested():
                _reached = await push_reachable_agent_ids(db, _agent_pids, webhook_covered=webhook_covered)
        else:
            _reached = set()
    except Exception:
        # a failed reachability read must never cost a message (P0 message-loss class): behave as before — «typing», no wake claim
        logger.warning("push reachability read failed conversation_id=%s — fail-open", conversation.id, exc_info=True)
        _reached = set(_agent_pids)
    if wake_required is not None:
        wake_required |= _agent_pids - _reached
    for pid in sorted(participant_ids):  # deadlock 방지: 일관 락 순서
        m_type = member_type_map.get(pid, "human")
        is_agent = m_type == "agent"
        # 1aeecdde P2: agent recipient 에게 메시지가 dispatch = 답장 생성 시작 → working emit.
        # 그 agent 가 reply 를 보내면 send_message 에서 clear, 안 보내면 TTL 자동 소멸(ephemeral).
        # webhook-covered agent 도 webhook 으로 받아 답장하므로 working 표시는 유지한다.
        if is_agent and pid in _reached:
            await chat_presence.set_working(str(conversation.id), str(pid))
            _set_working_any = True
        # webhook-covered agent → SSE Event/seq/push 스킵(이중수신 박멸). human Event 는 무변경
        # (웹 UI SSE = events.py status 별경로·FORK2).
        if is_agent and pid in webhook_covered:
            continue
        event = Event(
            project_id=conversation.project_id,
            org_id=org_id,
            event_type="conversation.message_created",  # canonical (S-COMM-12)
            source_entity_type="conversation_message",
            source_entity_id=msg.id,
            sender_id=sender.id,
            recipient_id=pid,
            recipient_type=m_type,
            payload=payload,
            status="pending",
        )
        db.add(event)
        events_to_push.append((str(pid), event))

    # flush로 event.id 확보
    await db.flush()
    # R2(da9d1781): working 변경 → conversation.working + presence SSE 발행(폴링 대체·best-effort).
    if _set_working_any:
        # story 5226: told after the commit — told here, it took a second connection of the request pool while this transaction holds one
        from app.services.presence_events import announce_working_after_commit
        announce_working_after_commit(db, org_id, conversation.id)
    # per-recipient dense seq 발급 (agent recipient만)
    for pid_str, event in events_to_push:
        if member_type_map.get(event.recipient_id, "human") == "agent":
            await assign_recipient_seq(db, event)
    # L1 BE-3: message fan-out N행 → activity_events 1행 수렴(best-effort·delivery 무영향).
    from app.services.activity_stream import extract_activities_best_effort
    await extract_activities_best_effort(db, [event.id for _, event in events_to_push])
    return [(pid_str, {"event_id": str(event.id), "event_type": "conversation.message_created", **payload,
                       "recipient_seq": event.recipient_seq, "recipient_id": pid_str})
            for pid_str, event in events_to_push]


# story #4846 (AC9) — what a mention carries to someone who is NOT in the room and could not be put in it: that somebody mentioned them, where, and who — never the words.
# A closed list of what stays (anything not named here is dropped, so a field added to the message payload later does not start to travel to a person who cannot read it).
# story #4870: the list and the shape live in ONE place now (`services/event_room_gate.py`) — the roads that read a stored copy back withhold the words in exactly this shape.
from app.services.event_room_gate import MENTION_WITHOUT_TEXT_KEYS as _MENTION_WITHOUT_TEXT_KEYS  # noqa: E402
from app.services.event_room_gate import payload_without_room_words as _payload_without_room_words  # noqa: E402


async def dispatch_conversation_event_live(
    db: AsyncSession,
    conversation: Conversation,
    msg: ConversationMessage,
    org_id: uuid.UUID,
    sender: "ResolvedMember | TeamMember",
    **kwargs,
) -> None:
    """a word put into a room by any road OTHER than `send_message` (the approval card · its result line · a command's reply card · the gate lines): the Event rows AND — after the
    commit that keeps the message — the live frames, as `send_message` pushes them (story 5053 · PO 11-27: on dev a card used to arrive in the database and on the next refresh, but
    an OPEN list never heard of it, because `_dispatch_conversation_event` RETURNS the frames and these roads dropped them). The push is scheduled with the commit
    (`schedule_after_commit`): a rolled-back savepoint (a best-effort delivery that failed) pushes nothing."""
    import functools

    from app.routers.events import _push_to_agent
    from app.services.after_commit import schedule_after_commit

    pushes = await _dispatch_conversation_event(db, conversation, msg, org_id, sender, **kwargs)
    if not pushes:
        return
    # PEOPLE only (PO 11-27 · C0 5030 «an agent is delivered only a word that calls it»): these roads kept the agent's Event row as before (it is read on the agent's own schedule); the
    # live frame is for the open web lists of the people in the room — an agent's wake is not widened by this function.
    # The agents are named from the ANCHOR table (`members`), never the `team_members` VIEW: the view lists a person only once they hold a project grant, and an organisation's owner often
    # has none — a filter «type == human» over the view dropped exactly that person (dev 11-27: the owner's open list never heard of the card). `_dispatch_conversation_event` itself
    # treats a recipient the view does not know as a person (`member_type_map.get(pid, "human")`); so does this.
    from app.models.member import Member

    agents = {r[0] for r in (await db.execute(
        select(Member.id).where(Member.id.in_([uuid.UUID(pid) for pid, _ in pushes]), Member.type == "agent")
    )).all()}
    live = [(pid, payload) for pid, payload in pushes if uuid.UUID(pid) not in agents]
    if live:
        schedule_after_commit(db, [functools.partial(_push_to_agent, pid, payload) for pid, payload in live])


def _mention_payload_without_text(payload: dict, target_id: uuid.UUID) -> dict:
    return _payload_without_room_words(payload, recipient_id=target_id, mention=True)


def _people_first(ids, agent_ids) -> list:
    """story #4868 — the order in which the named are put in a room: people before agents (stable inside each kind). An agent's creator policy asks WHO IS IN THE ROOM, so a creator named in the same
    message must be seated before the agent is asked — the mention's order (or the id order of a set) must not decide who gets in. ONE order for the group room's mention and the 1:1 fork."""
    return sorted(ids, key=lambda m: m in agent_ids)


async def _may_seat_mentioned(
    db: AsyncSession, conversation: Conversation, sender: "ResolvedMember | TeamMember", current: set[uuid.UUID], mid: uuid.UUID, *, is_agent: bool,
) -> bool:
    """story #4846 (AC9) / #4868 (AC6) — whether the sender could put `mid` (named in a message, not in the room) in the room: the SAME gate as «add a participant» — an agent in a room
    with a project reads it only while it has that project (AC12), and the agents' creator / allowlist policy over the room's people plus this one. ONE decision for the group room's
    mention and for the 1:1 «mention forks a group» (CB-S2): before 4868 the fork seated whoever was named, past the policy."""
    from app.services.conversation_auth import agent_project_valid_for_room

    if is_agent and not await agent_project_valid_for_room(
        db, caller_is_agent=True, caller_id=mid, conv_project_id=conversation.project_id, org_id=conversation.org_id,
    ):
        return False
    try:
        await _enforce_agent_creator_policy(sender, list(current | {mid}), db)
    except HTTPException as e:
        if e.status_code != 403:
            raise
        return False
    return True


async def _admit_mentioned_non_participants(
    db: AsyncSession, conversation: Conversation, sender: "ResolvedMember | TeamMember", mentioned_ids: list[uuid.UUID],
) -> set[uuid.UUID]:
    """story #4846 (AC9) — a mention of someone who is not in the room: if the sender could add them (the same gate as «add a participant»: the agents' creator /
    allowlist policy over the room's people plus this one), they are put in the room — the message and everything after it reach them as it reaches any participant (the
    1:1 «mention forks a group» of CB-S2 does the same). If the sender could not, they keep the mention (the bell) and nothing of the words: the ids returned here.
    Before this a group room sent the mention WITH the text to a person who could not read the room (story #2127 meant «a mention reaches whoever it names»; the words were the hole)."""
    if not mentioned_ids:
        return set()
    current = set((await db.execute(
        select(ConversationParticipant.member_id).where(ConversationParticipant.conversation_id == conversation.id)
    )).scalars().all())
    outside = [m for m in dict.fromkeys(mentioned_ids) if m not in current and m != sender.id]
    withheld: set[uuid.UUID] = set()
    added = False
    # an AGENT in a room with a project reads it only while it has that project (AC12): putting one that does not in the room would send it the whole message to a seat it
    # cannot read — so it is «could not add» too (the participants route lacks this check; the mention must not open the same hole automatically)
    from app.models.member import Member
    from app.services.conversation_auth import agent_project_valid_for_room

    # …and the same for an agent that IS a participant but has lost the room's project (AC14): the delivery cut above leaves it out of the message and the webhook, so the
    # mention event would be the one road still carrying the words — it keeps the mention (the bell) and nothing of the words, as an outsider the sender could not add does.
    named = [m for m in dict.fromkeys(mentioned_ids) if m != sender.id]
    named_agents = set((await db.execute(
        select(Member.id).where(Member.id.in_(named), Member.org_id == conversation.org_id, Member.type == "agent")
    )).scalars().all()) if named else set()
    outside_agents = named_agents & set(outside)
    # story #5032 (C2): a project's CHANNEL is for whoever holds its project now — a person or an agent. Someone named there who does not keeps the mention (the bell) and nothing of the
    # words, whether their seat is old (they are in `current`) or they are outside: and an outsider who does not hold the project is never seated (H1: the mention must not open the channel).
    from app.services.conversation_auth import members_holding_channel_project

    channel_holders: set[uuid.UUID] | None = None
    if conversation.is_project_channel is True:
        channel_holders = await members_holding_channel_project(
            db, is_project_channel=True, project_id=conversation.project_id, org_id=conversation.org_id, member_ids=set(named),
        )
    for mid in named:
        if mid in current and mid in named_agents and not await agent_project_valid_for_room(
            db, caller_is_agent=True, caller_id=mid, conv_project_id=conversation.project_id, org_id=conversation.org_id,
        ):
            withheld.add(mid)
        elif channel_holders is not None and mid in current and mid not in channel_holders:
            withheld.add(mid)
    for mid in _people_first(outside, outside_agents):
        if channel_holders is not None and mid not in channel_holders:
            withheld.add(mid)
            continue
        if not await _may_seat_mentioned(db, conversation, sender, current, mid, is_agent=mid in outside_agents):
            withheld.add(mid)
            continue
        db.add(ConversationParticipant(conversation_id=conversation.id, member_id=mid))
        current.add(mid)
        added = True
    if added:
        await db.flush()
    return withheld


async def _dispatch_mention_events(
    db: AsyncSession,
    conversation: Conversation,
    msg: ConversationMessage,
    org_id: uuid.UUID,
    sender: TeamMember,
    mention_targets: set[uuid.UUID],
    webhook_covered_ids: set[uuid.UUID] | None = None,
    references: list[dict[str, str]] | None = None,
    content_withheld_ids: set[uuid.UUID] | None = None,
) -> list[tuple[str, dict]]:
    """AC1: 멘션 대상에게 conversation:mention Event INSERT + flush. push 페이로드 반환 (commit 후 호출).

    webhook_covered_ids: E-EVENT-1CONFIG — webhook 전달 대상과 같은 snapshot 으로 산출된
        SSE-skip agent 집합(_dispatch_conversation_event 와 공유). 멘션 대상 ⊆ authorized 라
        그대로 적용 가능.
    references: story #2889 — _dispatch_conversation_event와 동일 원칙(위 docstring 참고).
    반환값: [(pid_str, payload)] — db.commit() 완료 후 _push_to_agent() 호출용.
    """
    if not mention_targets:
        return []

    payload = _msg_payload(msg, sender, references=references)
    member_rows = (await db.execute(
        select(TeamMember.id, TeamMember.type).where(TeamMember.id.in_(mention_targets))
    )).all()
    member_type_map = {r[0]: r[1] for r in member_rows}

    # E-EVENT-1CONFIG(이중수신 박멸): webhook-covered agent 는 SSE(conversation:mention) 스킵 —
    # webhook 이 동일 메시지를 전달. covered 집합은 webhook 실 전달과 같은 snapshot(TOCTOU 차단).
    webhook_covered = webhook_covered_ids or set()
    withheld = content_withheld_ids or set()   # story #4846 (AC9): named but not in the room (and not addable) — the bell, not the words

    events_to_push: list[tuple[str, Event]] = []
    for pid in sorted(mention_targets):  # deadlock 방지: 일관 락 순서
        m_type = member_type_map.get(pid, "human")
        # webhook-covered agent → SSE 스킵. human 은 무변경(FORK2).
        if m_type == "agent" and pid in webhook_covered:
            continue
        event = Event(
            project_id=conversation.project_id,
            org_id=org_id,
            event_type="conversation:mention",
            source_entity_type="conversation_message",
            source_entity_id=msg.id,
            sender_id=sender.id,
            recipient_id=pid,
            recipient_type=m_type,
            payload=_mention_payload_without_text(payload, pid) if pid in withheld else payload,
            status="pending",
        )
        db.add(event)
        events_to_push.append((str(pid), event))

    # flush로 event.id 확보
    await db.flush()
    for _, event in events_to_push:
        if member_type_map.get(event.recipient_id, "human") == "agent":
            await assign_recipient_seq(db, event)
    # L1 BE-3: mention fan-out N행 → activity_events 1행 수렴(best-effort·delivery 무영향).
    from app.services.activity_stream import extract_activities_best_effort
    await extract_activities_best_effort(db, [event.id for _, event in events_to_push])
    # E-ACTIVATION S1(까디르 QA blocker): 멘션 반환도 recipient_seq/recipient_id를 실어야
    # direct-push↔wake-rescan 활성화 판정이 동형이 된다(안 실으면 대상 본인한테도 addressed_to_you=no로 새고
    # 리플레이 시 뒤집힘 — 이 기능이 막으려던 과소/과잉참여를 오히려 만든다).
    return [(pid_str, {"event_id": str(event.id), "event_type": "conversation:mention", **event.payload,
                       "recipient_seq": event.recipient_seq, "recipient_id": pid_str})
            for pid_str, event in events_to_push]


async def _dispatch_human_intervention_event(
    db: AsyncSession,
    conversation: Conversation,
    msg: ConversationMessage,
    org_id: uuid.UUID,
    sender: TeamMember,
    blocked_agent_recipient_ids: set[uuid.UUID],
    chain_depth_cap: int,
    references: list[dict[str, str]] | None = None,
) -> list[tuple[str, dict]]:
    """story #2608 P1 AC1: 연쇄 cap 초과로 agent recipient가 막힌 메시지를, 그 대화의 human
    참가자 전원에게 `conversation.human_intervention_requested` Event로 알린다 — "왜 조용한가"
    가 항상 답 가능해야 한다(블루프린트 §3, 침묵이 아니라 이벤트로 전환).

    `_dispatch_mention_events`와 동형 구조(Event INSERT + flush, commit 후 push) — 대상만
    human 참가자로 다르다. human은 recipient_seq 개념이 없어(agent 전용 gap-free 커서)
    assign_recipient_seq를 안 부른다(_dispatch_conversation_event의 기존 관례와 동일).

    references: story #2889 — _dispatch_conversation_event와 동일 원칙.
    """
    # story #3629(3627 클래스, 페드루 PO 確定 2026-09-07) — team_members INNER JOIN
    # 단독으론 org_member-only 휴먼(SSOT 전환 이후 org 다수)이 조용히 human_targets에서
    # 빠졌다(chain-expired 개입 알림이 그 휴먼에게 영원히 안 감). is_human_member_condition
    # (member_resolver.py, #3627과 같은 판정자)으로 통일.
    # story #4500: this org's conversation · this org's members only
    from app.services.member_resolver import conversation_member_ids_in_org

    human_targets = await conversation_member_ids_in_org(db, conversation.id, org_id, humans_only=True)
    if not human_targets:
        return []

    payload = {
        **_msg_payload(msg, sender, references=references),
        "blocked_recipient_ids": [str(rid) for rid in sorted(blocked_agent_recipient_ids)],
        "chain_depth_cap": chain_depth_cap,
        "reason": "chain-expired",
    }

    events_to_push: list[tuple[str, Event]] = []
    for pid in sorted(human_targets):  # deadlock 방지: 일관 락 순서
        event = Event(
            project_id=conversation.project_id,
            org_id=org_id,
            event_type="conversation.human_intervention_requested",
            source_entity_type="conversation_message",
            source_entity_id=msg.id,
            sender_id=sender.id,
            recipient_id=pid,
            recipient_type="human",
            payload=payload,
            status="pending",
        )
        db.add(event)
        events_to_push.append((str(pid), event))

    await db.flush()
    from app.services.activity_stream import extract_activities_best_effort
    await extract_activities_best_effort(db, [event.id for _, event in events_to_push])
    return [
        (pid_str, {"event_id": str(event.id), "event_type": "conversation.human_intervention_requested",
                   **payload, "recipient_id": pid_str})
        for pid_str, event in events_to_push
    ]


async def _command_capability_gate(
    db: AsyncSession,
    conv: Conversation,
    msg: ConversationMessage,
    sender: "ResolvedMember | TeamMember",
    org_id: uuid.UUID,
) -> tuple[set[uuid.UUID], list[dict]]:
    """E-CHAT-CMD S4: capability gate — 슬래시 커맨드를 미지원 런타임 에이전트에 주입하지 않는다.

    메시지가 command candidate(S3 classifier)면, conversation 의 에이전트 수신자 각각의
    runtime_type 을 capability registry(S1)로 조회한다. 결정적 커맨드 미지원(또는 runtime_type
    없음/unknown) 에이전트는 **주입 차단**(반환된 id 를 dispatch exclude 로 사용) + audit log
    `command_blocked_unsupported_runtime` 기록 + hint 생성. 지원 에이전트는 그대로 pass-through.

    비-command 메시지는 빈 결과 → 기존 경로 무영향(AC4 회귀). story #4846: project_id 없는 방도 에이전트 dispatch 가 있으므로 게이트는 똑같이 막는다 —
    다만 audit log 행(agent_audit_logs.project_id NOT NULL)은 프로젝트가 있는 방에서만 쓰고, 없는 방은 같은 내용을 서버 로그 한 줄로 남긴다.

    반환: (blocked_agent_ids, hints) — hints 는 발신자에게 돌려줄 구조화 안내.
    """
    candidate = classify_command(msg.content)
    if candidate is None:
        return set(), []

    rows = (await db.execute(
        select(TeamMember.id, TeamMember.name, TeamMember.runtime_type)
        .join(ConversationParticipant, ConversationParticipant.member_id == TeamMember.id)
        .where(
            ConversationParticipant.conversation_id == conv.id,
            TeamMember.type == "agent",
            TeamMember.id != sender.id,
        )
    )).all()

    blocked: set[uuid.UUID] = set()
    hints: list[dict] = []
    for agent_id, agent_name, runtime_type in rows:
        if supports_deterministic_command(runtime_type):
            continue  # AC2: 지원 런타임 → pass-through(기존 dispatch)
        # AC3/AC4: 미지원(또는 runtime_type 없음/unknown) → 차단 + audit + hint
        blocked.add(agent_id)
        if conv.project_id is None:
            logger.info(
                "command_blocked_unsupported_runtime (room without a project) conversation_id=%s message_id=%s agent_id=%s command=%s runtime_type=%s",
                conv.id, msg.id, agent_id, candidate.name, runtime_type,
            )
        else:
            db.add(AgentAuditLog(
                org_id=org_id,
                project_id=conv.project_id,
                agent_id=agent_id,
                event_type="command_blocked_unsupported_runtime",
                severity="info",
                summary=f"'/{candidate.name}' blocked — runtime '{runtime_type or 'unset'}' lacks deterministic command support",
                payload={
                    "command": candidate.name,
                    "raw": candidate.raw,
                    "runtime_type": runtime_type,
                    "conversation_id": str(conv.id),
                    "message_id": str(msg.id),
                    "sender_id": str(sender.id),
                },
            ))
        hints.append({
            "agent_id": str(agent_id),
            "agent_name": agent_name,
            "runtime_type": runtime_type,
            "command": candidate.name,
            "reason": "unsupported_runtime",
        })

    if blocked:
        await db.flush()
    return blocked, hints


async def _dispatch_discord_outbound(
    message_id: uuid.UUID,
    org_id: uuid.UUID,
) -> None:
    """Discord 아웃바운드 (AC9~11).

    ChannelRouter가 discord 선택한 수신자 → webhook_configs Discord endpoint 발송.
    Discord 선택 시 SSE 동시 발송 금지 (AC10).
    Discord endpoint 미설정 시 sse fallback (AC11).

    story #2041(그라운딩 doc 67b44d1e, PR-B) 근본수정 — 예전엔 DB 세션을 연 채로 discord
    멤버 수만큼 `httpx.AsyncClient().post()`를 순차 호출했다(웹훅 URL 조회↔외부 POST가
    루프 안에서 번갈아 일어남) — Discord가 느리거나 멤버가 많으면 그 시간만큼 커넥션
    풀을 통째로 붙들었다. 처방: DB 세션 구간에서 웹훅 URL을 **평면값(dict)으로 전부
    미리 뽑아둔** 뒤 세션을 닫고, 그 다음에야 외부 HTTP 호출 루프를 돈다 — 쿼리 자체
    (조건·`.first()` 픽 규칙)는 원본과 동일, 실행 시점만 앞으로 당겼다(결과 기록 DB
    write는 원래도 없었으므로 — 실패는 로그만 — "짧은 별도 트랜잭션"이 별도로 필요
    없다)."""
    from app.core.database import async_session_factory
    from app.services.channel_router import ChannelRouterError, route_message
    from sqlalchemy import select

    async with async_session_factory() as db:
        try:
            decisions = await route_message(message_id, db)
        except ChannelRouterError:
            logger.exception("ChannelRouter failed message_id=%s — skipping discord outbound", message_id)
            return

        discord_members = [d for d in decisions if d.channel == "discord"]
        if not discord_members:
            return

        # 세션이 열린 동안 웹훅 URL만 평면값(dict)으로 전부 뽑아둔다 — 쿼리·픽 규칙은
        # 원본 그대로(member_id별 channel="discord"·is_active 필터·`.first()`), 실행
        # 시점만 세션이 열린 이 구간 안으로 모았다(외부 I/O는 세션 밖에서 돈다).
        webhook_url_by_member: dict[uuid.UUID, str] = {}
        for decision in discord_members:
            wh = (await db.execute(
                select(WebhookConfig).where(
                    WebhookConfig.member_id == decision.member_id,
                    WebhookConfig.channel == "discord",
                    WebhookConfig.is_active.is_(True),
                )
            )).scalars().first()
            if wh is not None:
                webhook_url_by_member[decision.member_id] = wh.url

    # 세션 닫힘 — 여기부터는 순수 외부 HTTP 호출뿐, DB 커넥션을 전혀 점유하지 않는다.
    import httpx
    for decision in discord_members:
        wh_url = webhook_url_by_member.get(decision.member_id)
        if wh_url is None:
            # AC11: Discord endpoint 미설정 → sse fallback (SSE는 이미 _dispatch_conversation_event에서 처리)
            logger.info(
                "Discord endpoint not configured for member %s — SSE fallback already dispatched",
                decision.member_id,
            )
            continue

        # Discord URL이면 content/embeds 포맷, 아니면 generic JSON
        is_discord_url = (
            "discord.com/api/webhooks" in wh_url
            or "discordapp.com/api/webhooks" in wh_url
        )
        content_text = f"[conversation:message] message_id: {message_id}"
        if is_discord_url:
            discord_payload: dict = {"content": content_text}
        else:
            discord_payload = {"event_type": "conversation.message_created", "message_id": str(message_id)}

        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                await client.post(wh_url, json=discord_payload)
        except Exception:
            logger.warning(
                "Discord outbound failed member_id=%s url=%s", decision.member_id, url_host(wh_url), exc_info=True  # story 4869: the host only (the path of a Discord webhook is its secret)
            )


async def _create_conversation_record(
    db: AsyncSession,
    *,
    org_id: uuid.UUID,
    project_id: uuid.UUID | None,
    member_ids: set[uuid.UUID],
    conv_type: str,
    title: str | None,
    created_by: uuid.UUID,
) -> Conversation:
    """story #2604 P2(delivery-contract-blueprint-v0-1) 추출: create_conversation 엔드포인트의
    INSERT 로직(원본 그대로, 추출만 — 동작 불변) — 인가(_enforce_agent_creator_policy)·dedup
    정책(EF-S2 항상-신규)은 호출부 책임. approval-request DM(get-or-create 배달 경로,
    app/services/approval_delivery.py)이 이 프리미티브를 재사용한다."""
    all_members = sorted(member_ids)
    dm_pair_key = "|".join(str(m) for m in all_members) if conv_type == "dm" else None
    conv = Conversation(
        project_id=project_id,
        org_id=org_id,
        type=conv_type,
        title=title,
        created_by=created_by,
        dm_pair_key=dm_pair_key,
    )
    db.add(conv)
    await db.flush()
    for mid in all_members:
        db.add(ConversationParticipant(conversation_id=conv.id, member_id=mid))
    return conv


# ─── Schemas ──────────────────────────────────────────────────────────────────

class CreateConversationRequest(BaseModel):
    type: str = "group"  # dm | group
    title: str | None = None
    participant_ids: list[uuid.UUID]
    project_id: uuid.UUID | None = None   # story #4846: a room may have no project (the label is optional)


class ConversationResponse(BaseModel):
    """단독 conversation 메타. 03fe1663: 첨부 업로드 라우트가 path projectId를
    클라이언트 쿠키 대신 conversation.project_id로 server-side 도출하는 데 사용."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    project_id: uuid.UUID | None = None  # story #4846: a room may have no project
    # story #4846 (AC6): where a file attached in THIS room is stored — the server builds it (a room with a project keeps `org/<org>/project/<project>/chat/<room>/`,
    # one without is `org/<org>/chat/<room>/`) so no client assembles a path from a project that may not exist. Ends with `/`; the file name follows.
    attachment_path_prefix: str | None = None
    org_id: uuid.UUID
    type: str
    title: str | None = None
    status: str
    created_by: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime
    # 270c87e6: caller의 알림 mute 상태(participant muted_at 기반) — FE mute 토글 초기 상태용(#1426).
    muted: bool = False
    # story #1976 (E-CHAT-REALTIME 트랙A): caller의 read state(participant.last_read_at) +
    # 파생 unread_count. 비참여자(admin-bypass agent-only 대화)는 last_read_at=None·unread_count=0.
    last_read_at: datetime | None = None
    unread_count: int = 0
    # story #2009: list_conversations와 동일 shape의 participants(재사용, 로직 복제 금지 — AC).
    # dict 그대로 노출(별도 Pydantic 서브모델 미도입) — list 엔드포인트와 byte-identical JSON 보장.
    participants: list[dict] = Field(default_factory=list)
    # story #4179 — free_response(#2603 멘션 전용 라우팅의 방 단위 예외)가 PATCH 응답에만 있어
    # 웹 토글이 새로 열 때마다 off로 읽혔다(그 상태로 다시 저장하면 꺼짐 — 데이터 훼손). additive.
    free_response: bool = False
    # story #5032 — true for the room a project owns as its channel (one per project); every other room false
    is_project_channel: bool = False
    # story #4631 C — the flood block of this conversation, while one is open (else absent): when it opened, how it is released
    # (the org's release_mode) and whether the caller may release it (a human org owner/admin — the release API's own rule).
    circuit_breaker: "CircuitBreakerState | None" = None


class CircuitBreakerState(BaseModel):
    opened_at: datetime
    release_mode: str
    can_release: bool
    # auto only: after how many quiet minutes agents may send again (window × 2 · the server's value)
    auto_release_after_minutes: int | None = None
    # story #4657: nobody in the org may release it (no active owner/admin) — the band says so instead of «ask an admin»
    no_release_admin: bool = False


ConversationResponse.model_rebuild()


# E-FILE S1: 채팅 첨부. GCS 기록은 FE-proxy(uploadToGcs)가 처리하고 BE는 URL+메타만 저장.
_MAX_ATTACHMENTS = 10
from app.services.attachment_limits import HUMAN_ATTACHMENT_MAX_BYTES as _MAX_ATTACHMENT_SIZE  # 100MB · 한 곳 정의(story 4646)

# E-MCP-OPT S2(bbfd24ba)/S6: MCP(비-브라우저) 클라이언트용 JSON/base64 업로드 공용 프리미티브
# (S6 부터 story/doc 도 공유 — `app/services/mcp_attachment_upload.py` 참조).
_MAX_JSON_ATTACHMENT_UPLOAD_SIZE = mcp_attachment_upload.MAX_JSON_ATTACHMENT_UPLOAD_SIZE
_MAX_ATTACHMENT_NAME_LEN = mcp_attachment_upload.MAX_ATTACHMENT_NAME_LEN
_MCP_MAX_ATTACHMENTS = mcp_attachment_upload.MCP_MAX_ATTACHMENTS
_MCP_MAX_TOTAL_ATTACHMENT_BYTES = mcp_attachment_upload.MCP_MAX_TOTAL_ATTACHMENT_BYTES


def _is_mcp_upload_object_path(url: str) -> bool:
    return mcp_attachment_upload.is_mcp_upload_object_path(url, kind="chat")


class MessageWorkItemTag(BaseModel):
    """story #3828(UX-v3·대화·BE 1) — SendMessageRequest.work_item 형식. type은 자유
    문자열(gate.work_item_type/GateResponse.work_item_type과 동형 관례 — story/doc/
    task 등, 새 값 추가에 스키마 변경 불요)."""
    type: str
    id: uuid.UUID


class MessageAttachment(BaseModel):
    url: str           # FE-proxy 업로드 객체 url(https GCS 또는 canonical bare path·provider 추상)
    name: str          # 원본 파일명
    content_type: str  # MIME
    size: int          # 바이트
    # E-STORAGE-SSOT S7: asset registry row id(denorm·catch#4). asset_links=SSOT·이 필드=denorm.
    # optional(legacy 첨부·미등록 호환). save 시 이 값으로 asset_link 파생(drift 0).
    asset_id: uuid.UUID | None = None
    # story #2055 AC1/AC2/AC4: 이미지 첨부의 픽셀 크기 — 서버가 업로드 시점에 측정해 채운다
    # (client 제공값은 위조 가능해 신뢰 안 함, image_dimensions.measure_image_dimensions).
    # 비이미지 첨부(문서/오디오/비디오)·측정 실패·기존(이 필드 도입 전) 첨부는 None이 정상
    # (AC4·AC3 — additive·nullable, 백필 안 함. FE는 None이면 기존 고정 프레임으로 폴백).
    width: int | None = None
    height: int | None = None

    @field_validator("url")
    @classmethod
    def _validate_url(cls, v: str) -> str:
        # https URL(legacy/GCS) 또는 canonical bare object path(local/s3) 허용·외부 스킴 거부.
        return validate_attachment_url(v)

    @field_validator("name", "content_type")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("must not be empty")
        return v

    @field_validator("size")
    @classmethod
    def _validate_size(cls, v: int) -> int:
        if v < 0:
            raise ValueError("size must be >= 0")
        if v > _MAX_ATTACHMENT_SIZE:
            raise ValueError(f"attachment too large (max {_MAX_ATTACHMENT_SIZE} bytes)")
        return v


class SendMessageRequest(BaseModel):
    content: str
    mentioned_ids: list[uuid.UUID] = []
    # story #4440 (PO 19:37Z) — a token the sending tab makes before sending; returned only on the sender's own echo, so that
    # tab knows its own message even when the echo arrives before the send answer. Never stored.
    client_nonce: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    thread_id: uuid.UUID | None = None
    attachments: list[MessageAttachment] = []
    # E-ACTIVATION S1 (typed activation · additive): 발신자가 «응답 의무»를 구조로 선언.
    # audience=응답 대상 member_ids(빈/None=all·현행 유지·서버가 org 필터) · message_kind=의미유형
    # (라우팅 event_type과 별개인 새 의미 필드·4개 enum만 저장) · expects_response. connector가 헤더로 주입(Y).
    audience: list[uuid.UUID] | None = None
    message_kind: str | None = None  # request | handoff | result | ack
    expects_response: bool | None = None
    # story #2637 AC 0-a: publish_registry_event(#2633) 전용 additive 필드 — {"event_key":
    # str, "payload": dict}. approval_target(approval_delivery.py)과 동형 namespace 패턴이지만
    # 그쪽은 send_message()를 우회해 ConversationMessage를 직접 구성하는 반면(#2604의 승인
    # 카드 전용 별도 경로, 그 자체가 명시적 예외), 이건 send_message()의 기존 확장 메커니즘
    # (E-ACTIVATION S1의 typed-field→msg_metadata 패턴)을 그대로 따른다 — #2633 AC2(신규
    # 전달 계통 금지)를 지키면서 publish_registry_event가 이 필드로 "이 메시지가 이벤트
    # 발행분임"을 msg_metadata에 실을 수 있게 한다. 공개 REST 문서에는 안 실을 내부 필드.
    event_context: dict | None = None
    # story 5034 (C4): the card of a message the SERVER chose to draw as a part of the web's catalogue — `{kind, ref}` only (services/chat_card.py). Server-only like `event_context`: the public route's body
    # model (HttpSendMessageRequest) refuses any value with 422; the server's own in-process callers (the «show it» tool, step 4) set it. An unknown kind or a reference that is not a UUID is refused at once.
    card: dict | None = None
    # story 5030 — the members a SERVER-published notice is FOR (the routing of `publish_registry_event` chose them). An agent in a group room receives only the words that call it
    # (channel_router); a notice is not a call — calling its agents by `mentioned_ids` would add a second event (the mention) and a bell line for each, so the publisher names its
    # addressees here instead: stored in `msg_metadata['delivery']` (never sent to a client) and read by the router as «addressed». Server only — see HttpSendMessageRequest.
    delivery_member_ids: list[uuid.UUID] | None = None
    # story 5046 (C13) — WHEN the sender wants a working agent to get this: `now` (the meaning today and the default — an absent value is `now`: the host steers a working agent at once where its runtime can) or `after_turn`
    # (hold it until the agent's current turn ends). A person's / an agent's own choice, so the public route takes it; only `after_turn` is stored (`msg_metadata['delivery']['mode']`) and travels in the message payload.
    delivery_mode: Literal["now", "after_turn"] | None = None
    # story #3828(UX-v3·대화·BE 1) — 이 메시지가 어느 work_item(story·doc 등) 얘기인지
    # 선택 태그. Pydantic 하위모델 자체가 형식 검증(type 누락·id가 UUID 아님 → 422) —
    # 없으면 완전 무변(approval_target과는 별도 namespace, _work_item_meta 참고).
    work_item: MessageWorkItemTag | None = None
    # story 5061 (K1) — a LIST of blocks the room draws as one card (services/chat_blocks.py: the closed vocabulary · ≤20 blocks · ≤16KB). An AGENT's field: a person sending it is refused in `send_message_core`; a list that does
    # not fit the vocabulary is a 422 naming the block. With blocks, `content` may be empty — the server fills it with a summary (head · first text · item count).
    blocks: list[dict] | None = None

    @field_validator("blocks", mode="before")
    @classmethod
    def _blocks_fit_the_vocabulary(cls, v: object) -> list[dict] | None:
        if v is None:
            return None
        from app.services.chat_blocks import InvalidBlocksError, normalize_blocks

        try:
            return normalize_blocks(v)
        except InvalidBlocksError as e:
            raise ValueError(str(e)) from e

    # story 5066 (K5) — a PRESET: «a form name + values», spread by the SERVER into `blocks` (services/chat_presets.py). An agent says «progress_report» and gives the title and the items instead of building twenty blocks;
    # the stored message carries the spread blocks AND `preset` (which form it is). A person is refused like for blocks (the spread IS blocks — `send_message_core`). A preset together with blocks, values without a preset,
    # an unknown name · a slot the form does not have · a wrong kind · a required slot missing → 422 naming the slot.
    preset: str | None = None
    values: dict | None = None
    # story 5066 (K5c-3) — «this message corrects THAT earlier message of mine»: the id of an earlier message of the SAME sender in the SAME room (not deleted, not corrected yet). An AGENT's field (a person is refused in
    # `send_message_core`); a message that is not the sender's own, is in another room, is deleted or does not exist is ONE answer (422 — no way to tell them apart). The server stamps `corrected_by` on the earlier message.
    corrects: uuid.UUID | None = None
    _summary_filled: bool = PrivateAttr(default=False)  # (story 5066 K5c: set by the send path when the SERVER wrote the words of a card of blocks — stored as `summary_filled`, so an update knows the words are the server's to rewrite)
    _preset_degraded: str | None = PrivateAttr(default=None)  # (story 5064 K4: set when an organisation's form could no longer be spread and the card went out as words — the reason, told to the sender in the answer)
    _preset_origin: list[str] | None = PrivateAttr(default=None)  # (set by the send path when it spreads the form: for each block, the slot that made it — so a later refusal at a block position can name the slot instead)

    @model_validator(mode="after")
    def _spread_the_preset(self) -> "SendMessageRequest":
        if self.preset is None:
            if self.values is not None:
                raise ValueError("values needs a preset (the form name)")
            return self
        if self.blocks:
            raise ValueError("send either blocks or a preset with values — not both")
        from app.services.chat_presets import InvalidPresetError, validate

        try:
            validate(self.preset, self.values)  # (an early 422 naming the slot; the blocks are spread in `send_message_core`, where the organisation's language is known)
        except InvalidPresetError as e:
            raise ValueError(str(e)) from e
        return self

    @field_validator("attachments")
    @classmethod
    def _limit_attachments(cls, v: list[MessageAttachment]) -> list[MessageAttachment]:
        if len(v) > _MAX_ATTACHMENTS:
            raise ValueError(f"too many attachments (max {_MAX_ATTACHMENTS})")
        return v

    @field_validator("card", mode="before")
    @classmethod
    def _card_is_a_known_kind_and_a_uuid(cls, v: object) -> dict | None:
        if v is None:
            return None
        from app.services.chat_card import normalize_card

        card = normalize_card(v)
        if card is None:
            raise ValueError("card must be {kind, ref}: a kind of the closed list and a UUID reference")
        return card


class HttpSendMessageRequest(SendMessageRequest):
    """story 4894 — the body of the PUBLIC `POST /conversations/{id}/messages`.

    `event_context` is the card of a message the SERVER published (`publish_registry_event` builds a `SendMessageRequest` and hands it to `send_message_core` in-process — no HTTP). On the
    public route it used to be accepted from anyone in the room, so a participant (a person or an agent) could stamp a message with the card of an event the server never published (a gate
    verdict, an assignment — `event_key` · `payload` · `refs` with names and links of their choosing) and that card was stored, delivered to the readers of the room and copied into the other
    participants' notification rows. A caller of the public route may not set it: any value is a 422. The in-process callers keep `SendMessageRequest` (this subclass only narrows the HTTP
    input), so nothing the server publishes changes."""

    event_context: None = Field(default=None, description="Set by the server only (the card of an event the server published). Sending a value is refused with 422.")
    card: None = Field(default=None, description="Set by the server only (the chat card a message is drawn as). Sending a value is refused with 422.")

    @field_validator("card", mode="before")
    @classmethod
    def _card_is_server_only(cls, v: object) -> None:
        if v is not None:
            raise ValueError("card is set by the server only (it is the chat card the server drew this message as); it cannot be sent to this endpoint")
        return None

    # story 5030 — likewise server only: a caller of the public route could otherwise name itself «addressed» and be delivered every word of a room it is only in.
    delivery_member_ids: None = Field(default=None, description="Set by the server only (the members a published notice is for). Sending a value is refused with 422.")

    @field_validator("delivery_member_ids", mode="before")
    @classmethod
    def _delivery_member_ids_is_server_only(cls, v: object) -> None:
        if v is not None:
            raise ValueError("delivery_member_ids is set by the server only (the addressees of a notice the server published); it cannot be sent to this endpoint")
        return None

    @field_validator("event_context", mode="before")
    @classmethod
    def _event_context_is_server_only(cls, v: object) -> None:
        if v is not None:
            raise ValueError("event_context is set by the server only (it is the card of an event the server published); it cannot be sent to this endpoint")
        return None


class UploadConversationAttachmentRequest(BaseModel):
    """E-MCP-OPT S2: MCP(비-브라우저)용 JSON/base64 첨부 업로드 요청."""

    content_base64: str
    name: str
    content_type: str

    @field_validator("content_base64", "name", "content_type")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("must not be empty")
        return v

    @field_validator("content_type")
    @classmethod
    def _content_type_sane(cls, v: str) -> str:
        if len(v) > _MAX_ATTACHMENT_NAME_LEN or any(ord(ch) < 32 for ch in v):
            raise ValueError("invalid content_type")
        return v


class UpdateStatusRequest(BaseModel):
    status: str  # open | resolved


class UpdateConversationRequest(BaseModel):
    # EF-S2 (db75ecd0) AC3: 방 title 사용자 편집. title 제공 시만 갱신(기본 생성 title 보존).
    title: str | None = None
    # story #2603 P0 AC2: free_response 대화 스코프 옵트아웃(channel_router.py 참조).
    # 제공 시만 갱신 — 미제공은 기존값 보존(title과 동일 partial-update 규약).
    free_response: bool | None = None


class AddParticipantRequest(BaseModel):
    member_id: uuid.UUID


class MuteRequest(BaseModel):
    muted: bool


class MarkReadRequest(BaseModel):
    """story #1976: up_to 지정 시 그 시각으로 SET(FE 실 렌더 마지막 메시지 timestamp — 권장 경로).
    up_to 생략 시 서버 now() 사용 — 이는 "전체 읽음"(mark-all-read) 명시 액션 전용 의도(§3-2)."""

    up_to: OffsetDatetime | None = None


class CircuitBreakerReleaseRequest(BaseModel):
    """story #2630: 서킷브레이커 수동 해제 — reason은 감사 표시용(선택)."""

    reason: str | None = None


# ─── Endpoints ────────────────────────────────────────────────────────────────

@router.post("", status_code=201)
async def create_conversation(
    body: CreateConversationRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> dict:
    """POST /api/v2/conversations — dm/group 생성 (dm 중복 방지).

    story #4846 (AC5): `project_id` is optional — without it the room belongs to the organization and has no project; with it, the caller needs that
    project (as before) and it must be a project of this organization."""
    sender = await _resolve_member(auth, org_id, db, project_id=body.project_id)
    if body.project_id is not None and (await db.execute(
        select(Project.id).where(Project.id == body.project_id, Project.org_id == org_id)
    )).first() is None:
        raise HTTPException(status_code=404, detail="Project not found")

    # E-SECURITY SEC-S3(story 90cd7e57): participant_ids가 org 멤버십 필터 없이 그대로 insert
    # 됐음(add_participant/멘션발송과 비대칭 — 그 두 경로는 이미 org-scope 검증). cross-org UUID를
    # 참가자로 넣을 수 있던 갭 봉쇄 — 조용히 제거(에러 아님, 존재하는 유효 참가자만 방에 남음).
    valid_participant_ids = await filter_org_member_ids(set(body.participant_ids), org_id, db)

    # ⭐ 인가 불변식: 휴먼↔에이전트 대화 — 에이전트 creator 동석 필수
    await _enforce_agent_creator_policy(sender, list(valid_participant_ids), db)

    # EF-S2 (db75ecd0): "기존방 다이렉트" 제거 — 동일 2인 pair여도 매 호출 신규 conversation 생성
    # (여러 conversation 공존·각 1주제·hermes 세션별 1방=1주제). 179db213 의 1-DM-per-pair
    # dedup + uq_conversations_dm_pair 정책 회귀(마이그 0111 에서 unique index drop).
    # 불변 보존: creator 동석/allow_list(_enforce_agent_creator_policy 위), 메시지 dedup(send_message·별개),
    # thread=스토리. dm_pair_key 컬럼은 2인 룸 태깅용으로 유지(non-unique·dedup 아님).
    all_members = sorted({sender.id, *valid_participant_ids})
    is_dm = len(all_members) == 2

    try:
        conv = await _create_conversation_record(
            db,
            org_id=org_id,
            project_id=body.project_id,
            member_ids=set(all_members),
            conv_type=("dm" if is_dm else body.type),
            title=body.title,
            created_by=sender.id,
        )
        await db.commit()
    except IntegrityError:
        # dedup unique 제거 후엔 DM pair 레이스 충돌 없음 — 잔여 무결성 오류는 reuse 없이 전파.
        await db.rollback()
        raise
    await db.refresh(conv)
    return {"id": str(conv.id), "type": conv.type, "title": conv.title, "existing": False}


@router.get("")
async def list_conversations(
    project_id: str | None = Query(default=None, description="a project id to filter by, or `none` for the rooms without a project; absent = all my rooms in the organization"),
    include_agent_conversations: bool = Query(default=False),
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),  # story #4846: the project is a filter here — a stale or lost X-Project-Id must not 403 the list; the admin's project view checks the project itself
) -> dict:
    """GET /api/v2/conversations — 최근 메시지 미리보기 + 참여 대화 목록.

    story #4846 (AC4): the list is the ORGANIZATION's — the rooms I am in, whatever their project. `project_id` is only a filter (a project id, or `none` for
    the rooms that have no project); each row says its own `project_id` / `project_name` (both null for a room without a project). Being in the room is what
    lists it, as it is what reads it: the rooms are gathered and then kept through the SAME readable predicate as every read (so a room I cannot read is not
    listed with its last line — an agent without the room's project, for one). `include_agent_conversations` (an admin's view of the agents' rooms of ONE
    project, or `none`: the agents' rooms that have no project) needs a project id or `none`."""
    project_id, include_agent_conversations = _gateway_scope.list_filter(auth, project_id, include_agent_conversations)   # story 5216 S4b: a gateway session sees its bound project's rooms only
    project_none = project_id is not None and project_id.strip().lower() == "none"
    project_uuid: uuid.UUID | None = None
    if project_id is not None and not project_none:
        try:
            project_uuid = uuid.UUID(project_id)
        except ValueError:
            raise HTTPException(status_code=422, detail="project_id must be a project id or `none`") from None

    if include_agent_conversations:
        if project_uuid is None and not project_none:
            raise HTTPException(status_code=400, detail="include_agent_conversations needs a project id or `none`")
        sender = await _resolve_member(auth, org_id, db, project_id=project_uuid)
        # AC5: include_agent_conversations는 owner/admin만 허용 (org-effective role — project team_member
        # role이 낮아도 org owner/admin이면 상속·#1223↔SSOT뷰 갭 보정)
        # story #4846: the view follows what READS allow — a PERSON looks at an agents-only room as an owner/admin of the ORGANIZATION (the `org_members` role; a
        # person who is admin of a project but an ordinary organization member could list the room and its last line, yet reading it by id was refused — the list
        # showed what a read does not), an AGENT as an admin of that room's project; a room WITHOUT a project has no project admin, so for `none` only a person
        if bool(auth.claims.get("app_metadata", {}).get("api_key_id")):
            allowed = not project_none and await _effective_org_role(auth, org_id, db, sender, project_id=project_uuid) in ("owner", "admin")
        else:
            allowed = await _is_org_owner_or_admin(auth, org_id, db)
        if not allowed:
            raise HTTPException(status_code=403, detail="Only owner/admin can view agent conversations.")
    else:
        sender = await _resolve_room_member(auth, org_id, db)

    conv_ids_result = await db.execute(
        select(
            ConversationParticipant.conversation_id,
            ConversationParticipant.muted_at,
            ConversationParticipant.last_read_at,
        ).where(
            ConversationParticipant.member_id == sender.id
        )
    )
    _caller_rows = conv_ids_result.all()
    conv_ids = set(r.conversation_id for r in _caller_rows)
    # 270c87e6: caller의 대화별 mute 상태(FE 토글 초기 상태·#1426). admin-bypass로 추가되는
    # agent-only 대화는 caller가 참여자 아니라 자연히 False.
    caller_muted = {r.conversation_id: r.muted_at is not None for r in _caller_rows}
    # story #1976: caller의 대화별 read state(participant.last_read_at) — 같은 배치 쿼리에 편승
    # (신규 쿼리 추가 아님·N+1 무영향). admin-bypass agent-only 대화는 caller 미참여라 자연히 None.
    caller_last_read_at = {r.conversation_id: r.last_read_at for r in _caller_rows}

    # AC1/2 + #1262: admin-bypass는 **agent-only 대화로 한정**(사적 DM 프라이버시).
    # project 내 agent type member가 participant인 conversation 후보를 모으되,
    # 휴먼 참가 대화(=private)는 보수적 판별로 제외 — admin에게 추가 노출 금지.
    # (본인 참여 대화는 base conv_ids로 이미 포함되니 무관.)
    if include_agent_conversations and project_none:
        # the agents' rooms that have no project (they are in no project's view): every room of the organization without a project and without a person in it
        no_project_convs = {r[0] for r in (await db.execute(
            select(Conversation.id).where(Conversation.org_id == org_id, Conversation.project_id.is_(None))
        )).all()}
        if no_project_convs:
            conv_ids.update(no_project_convs - await _conversations_with_human_participant(list(no_project_convs), db, org_id))
    elif include_agent_conversations:
        agent_ids_result = await db.execute(
            select(TeamMember.id).where(
                TeamMember.project_id == project_uuid,
                TeamMember.org_id == org_id,
                TeamMember.type == "agent",
                TeamMember.is_active.is_(True),
            )
        )
        agent_ids = [r[0] for r in agent_ids_result.all()]
        if agent_ids:
            agent_conv_result = await db.execute(
                select(ConversationParticipant.conversation_id).where(
                    ConversationParticipant.member_id.in_(agent_ids)
                )
            )
            candidate_conv_ids = {r[0] for r in agent_conv_result.all()}
            human_convs = await _conversations_with_human_participant(list(candidate_conv_ids), db, org_id)
            conv_ids.update(candidate_conv_ids - human_convs)  # agent-only만 admin에게 추가

    if not conv_ids:
        return {"data": [], "total": 0, "limit": limit, "offset": offset}

    # the SAME predicate as every read (bulk form): a room is listed only if it can be read. The admin's agent view has already established the admin; an
    # agent caller needs its project in a room that has one (AC12); a person asks nothing more of a room they are in.
    from app.services.conversation_auth import conversation_readable_predicate
    from app.services.project_auth import project_access_valid_correlated

    caller_is_agent = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
    readable = conversation_readable_predicate(
        Conversation.id,
        caller_member_id=sender.id,
        org_id=org_id,
        admin_bypass_eligible=include_agent_conversations,
        agent_project_valid=(
            or_(
                Conversation.project_id.is_(None),
                project_access_valid_correlated(Conversation.project_id, caller_id=uuid.UUID(auth.user_id), org_id=org_id),
            )
            if caller_is_agent else True
        ),
    )
    conv_filter: tuple = (Conversation.id.in_(conv_ids), Conversation.org_id == org_id, readable)
    if project_none:
        conv_filter += (Conversation.project_id.is_(None),)
    elif project_uuid is not None:
        conv_filter += (Conversation.project_id == project_uuid,)
    total = (await db.execute(
        select(func.count()).select_from(Conversation).where(*conv_filter)
    )).scalar_one()

    convs = (await db.execute(
        select(Conversation)
        .where(*conv_filter)
        .order_by(Conversation.updated_at.desc(), Conversation.id.desc())
        .limit(limit).offset(offset)
    )).scalars().all()

    # participants 배치 조회 (N+1 방지) — story #2009: get_conversation과 공유하는 헬퍼로 추출.
    conv_id_list = [c.id for c in convs]
    conv_participants = await _fetch_conversation_participants(conv_id_list, db, device_org_id=org_id)

    # story #1976: unread_count 배치 — 단일 JOIN+GROUP BY(N+1 방지, §4-2). INNER JOIN이라
    # unread=0 대화는 결과행 없음 → dict.get(id, 0)으로 자연 0 처리.
    unread_rows = (await db.execute(
        _list_unread_counts_stmt(sender.id, conv_id_list)
    )).all() if conv_id_list else []
    unread_map: dict[uuid.UUID, int] = {r[0]: r[1] for r in unread_rows}

    # story #2925: 행 승격 신호 배치 조회(N+1 방지 — 쿼리 2개 고정, 리스트 크기 무관).
    linked_proof_map = await _batch_resolve_linked_proof(conv_id_list, org_id, db)

    # story #4846: each room's project label — one batch read (a room without a project has none)
    from app.models.project import Project

    listed_project_ids = {c.project_id for c in convs if c.project_id is not None}
    project_names: dict[uuid.UUID, str] = {}
    if listed_project_ids:
        project_names = {
            pid: name for pid, name in (await db.execute(
                select(Project.id, Project.name).where(Project.id.in_(listed_project_ids), Project.org_id == org_id)
            )).all()
        }

    result = []
    for conv in convs:
        # PO 11-13 (4912 follow-up, decided): a THREAD REPLY counts. The room's preview is the newest message that is still there, replies included — the same rule that moves the row's time, its place in the
        # list (`updated_at`) and its unread count (every message counts): they all read «a thread reply is new activity in the room». Taking replies out of the preview alone would make a room jump to the top
        # with «1 unread» over an older text; changing all four is a product decision about how thread activity shows in the list, not a defect fix. Pinned by test_4912_list_latest_includes_thread_realdb.py.
        # story #4903 — the room's latest message is the newest one that is NOT deleted (a tombstone is not «the latest message»: it used to be chosen, so a room whose last message was deleted
        # showed «no message» while older messages were still there). All deleted → None («no message», as for an empty room).
        latest_msg = (await db.execute(
            select(ConversationMessage)
            .where(ConversationMessage.conversation_id == conv.id, ConversationMessage.deleted_at.is_(None))
            .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc())  # same tie-break as the room's own message list: two messages of one microsecond never pick «any»
            .limit(1)
        )).scalar_one_or_none()

        result.append({
            "id": str(conv.id),
            "project_id": str(conv.project_id) if conv.project_id is not None else None,   # story #4846: the room's label (null = no project)
            "project_name": project_names.get(conv.project_id) if conv.project_id is not None else None,
            "type": conv.type,
            "title": conv.title,
            "status": conv.status,
            "resolved_by": str(conv.resolved_by) if conv.resolved_by else None,
            "resolved_at": conv.resolved_at.isoformat() if conv.resolved_at else None,
            "participants": conv_participants.get(conv.id, []),
            "muted": caller_muted.get(conv.id, False),  # 270c87e6: FE mute 토글 초기 상태
            # story #1976: caller read state + 파생 unread_count(단일 JOIN+GROUP BY, N+1 없음).
            "last_read_at": (
                caller_last_read_at.get(conv.id).isoformat()
                if caller_last_read_at.get(conv.id) else None
            ),
            "unread_count": unread_map.get(conv.id, 0),
            # story #2925(2921-S2 선행) — 참조 없으면 null(fail-safe, 거짓 색 금지).
            "linked_proof": linked_proof_map.get(conv.id),
            "latest_message": {
                "id": str(latest_msg.id),  # story #4903 — which message it is (two messages of one microsecond are told apart; a delete names its message by id)
                "content": latest_msg.content,
                "created_at": latest_msg.created_at.isoformat(),
                # story #3973(E-UX-OVERHAUL·「대화」 3/N) — 목록 행 클립 아이콘용. tombstone
                # (deleted_at 있음)이면 story #2319 스크럽 관례(위 _serialize_message의
                # 동일 근거) 그대로 false — 삭제된 메시지의 첨부 존재를 새지 않는다.
                "has_attachments": (
                    isinstance(latest_msg.attachments, list) and len(latest_msg.attachments) > 0
                ) if latest_msg.deleted_at is None else False,
                # story #3888(§⑤·Chat, PO 확定 2026-09-14 18:19Z) — FE가 이벤트 메시지를
                # raw content(발행 시점 slug) 대신 렌더 시점 「헤더 · 요약」으로 조립하려면
                # event_key/payload가 필요하다. _event_payload()(기존 함수, 전체 메시지
                # 목록이 이미 씀·additive)를 그대로 재사용 — 새 스키마·새 조회 0.
                **({"event": None} if latest_msg.deleted_at is not None else _event_payload(latest_msg)),  # story #4903: a deleted message's card is not served
            } if latest_msg else None,
            "updated_at": conv.updated_at.isoformat(),
            "free_response": conv.free_response,  # story #4179 — 단건 GET과 같은 값(additive).
            "is_project_channel": bool(conv.is_project_channel),  # story #5032 — same value as the single GET
        })

    return {"data": result, "total": total, "limit": limit, "offset": offset}


class ConversationByWorkItemItem(BaseModel):
    """story #3828(UX-v3·대화·BE 1) — list_conversations_by_work_item 응답 1행. 목록
    화면(list_conversations)의 무거운 참여자/읽음/미리보기 계산은 스코프 밖 — 「이 일
    얘기하는 대화가 있나·있으면 어디」만 답한다."""
    id: uuid.UUID
    type: str
    title: str | None
    last_tagged_at: datetime


@router.get("/by-work-item", response_model=list[ConversationByWorkItemItem])
async def list_conversations_by_work_item(
    work_item_type: str = Query(...),
    work_item_id: uuid.UUID = Query(...),
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> list[ConversationByWorkItemItem]:
    """story #3828(UX-v3·대화·BE 1, 페드루 PO 確定 2026-09-13) — 「이 work_item(story·
    doc 등)을 얘기하는 conversation」 조회. `send_message()`의 `work_item` 태그
    (msg_metadata['work_item'], approval_target과 동형 JSONB 패턴 — story #3821의
    (work_item_type, work_item_id) 축 재사용)를 단 메시지가 있는 conversation을
    최근순(그 work_item을 가리킨 가장 최근 메시지 시각)으로 반환한다. 태그된
    메시지가 0건이면 빈 배열(지어내지 않는다).

    페드루 PO 리뷰 CHANGES(PR #4253) — 최초 구현은 org 경계까지만 보고 캐폴러의
    참여 여부를 안 봤다. 이 route의 소비처(「오늘」 행의 "관련 대화" 링크)는
    «클릭하면 여는 대화»라 참여 안 한 대화(특히 DM)가 새면 403 죽은 링크이자
    "이 DM이 존재한다"는 사실 자체의 노출이다 — `list_conversations`와 같은
    참여 술어(`ConversationParticipant.member_id == 캐폴러`)로 좁힌다. org
    전체 태그 존재 조회(참여 무관)는 다른 질문이라 이 route의 축이 아니다(필요해
    지면 별도 이름의 route로, 이 자리에서 슬쩍 겸하지 않는다)."""
    from app.services.conversation_auth import conversation_readable_predicate
    from app.services.project_auth import project_access_valid_correlated

    caller = await _resolve_member(auth, org_id, db)
    caller_is_agent = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
    readable = conversation_readable_predicate(
        Conversation.id, caller_member_id=caller.id, org_id=org_id, admin_bypass_eligible=False,
        agent_project_valid=(
            or_(Conversation.project_id.is_(None), project_access_valid_correlated(Conversation.project_id, caller_id=uuid.UUID(auth.user_id), org_id=org_id))
            if caller_is_agent else True
        ),
    )
    subq = (
        select(
            ConversationMessage.conversation_id,
            func.max(ConversationMessage.created_at).label("last_tagged_at"),
        )
        .join(Conversation, Conversation.id == ConversationMessage.conversation_id)
        .where(
            Conversation.org_id == org_id,
            # (the caller being in the room is the predicate's own first branch — its participant test cannot sit beside a join of the same table in this statement)
            readable,   # story #5032 (C2): the whole read predicate (the agent's project atom too), not the channel atom alone
            ConversationMessage.msg_metadata["work_item"]["type"].astext == work_item_type,
            ConversationMessage.msg_metadata["work_item"]["id"].astext == str(work_item_id),
        )
        .group_by(ConversationMessage.conversation_id)
        .order_by(func.max(ConversationMessage.created_at).desc())
        .limit(limit)
    )
    tagged = (await db.execute(subq)).all()
    if not tagged:
        return []

    last_tagged_by_conv = {row.conversation_id: row.last_tagged_at for row in tagged}
    conv_rows = (await db.execute(
        select(Conversation).where(Conversation.id.in_(last_tagged_by_conv.keys()))
    )).scalars().all()
    conv_by_id = {c.id: c for c in conv_rows}

    return [
        ConversationByWorkItemItem(
            id=conv_id, type=conv_by_id[conv_id].type, title=conv_by_id[conv_id].title,
            last_tagged_at=last_tagged_by_conv[conv_id],
        )
        for conv_id, _ in sorted(last_tagged_by_conv.items(), key=lambda kv: kv[1], reverse=True)
        if conv_id in conv_by_id
    ]


@router.get("/unread-count")
async def get_unread_count_total(
    # story #2451(§6 Phase3 A1): 고빈도 카운터·create→self-read 흐름 없음 → read replica.
    db: AsyncSession = Depends(get_read_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5228: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_or_gateway),
) -> dict:
    """GET /api/v2/conversations/unread-count — story #1992: GNB 채팅 unread 총합(count-only).

    caller(인증된 member)가 참여 중인 **전 대화**(페이지네이션 무관)의 unread_count를 SUM한
    `{"count": int}`만 반환 — 대화 메타데이터(제목/참가자 등) 미포함. list_conversations의
    per-conversation unread_count(story #1976, §4-2 `_list_unread_counts_stmt`)와 동일
    SSOT 쿼리를 확장(`_total_unread_count_stmt`)해 재사용 — 계산 로직 재구현 없음.

    project_id 미지정: GNB는 프로젝트 무관 org-wide 집계(다른 count-only 엔드포인트인
    event-notifications/unread-count·notifications/count와 동일 관례로 `{"count": int}`
    shape 통일 — PO 정정, 2026-07-18: 초안은 `{"total"}`이었으나 API 일관성 우선).

    주의(기존 아키텍처 갭 · 본 story 스코프 밖): `_resolve_member`가 project_id 없이 호출되면
    복수 project의 team_member 행을 가진 human은 `.first()`로 임의 1개 project만 해소된다
    (event_notifications.py `_resolve_member_id`도 동일 관례). grant-only 휴먼은 canonical
    org_member.id로 해소되어 이 갭이 없다.
    """
    sender = await _resolve_member(auth, org_id, db)
    # story 5228: a GATEWAY session (a second computer / a phone) counts only what the list shows it: the rooms of its bound organization and — when a project is bound — of that project
    # (the other rooms of the person are not counted, so the number cannot say anything about a project the session is not bound to). Anyone else: the organization-wide total, as before.
    if _gateway_scope.gateway_of(auth) is not None:
        stmt = _total_unread_count_stmt(sender.id, scope_org_id=org_id, scope_project_id=_gateway_scope.bound_project_of(auth))
    else:
        stmt = _total_unread_count_stmt(sender.id)
    total = (await db.execute(stmt)).scalar_one()
    return {"count": int(total)}


@router.get("/recent-outside-project")
async def list_recent_conversations_outside_project(
    project_id: uuid.UUID = Query(..., description="현재 보고 있는 프로젝트(제외 대상)"),
    limit: int = Query(default=5, ge=1, le=5),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> dict:
    """GET /api/v2/conversations/recent-outside-project — story #2168 PR-② BE.

    현재 프로젝트 **밖**에서 caller가 참여 중인 대화 최근 5개. 정렬 축은 유나·오르테가군
    승인 스펙(2026-07-27) 그대로 caller 자신의 `ConversationParticipant.last_read_at`
    (내가 마지막으로 들어간 시각) DESC — ⛔ 대화의 마지막 메시지 시각이 아니다(크로스-프로젝트
    목록에서 그 축은 "남이 더 떠든 방이 위로 온다"는 소음이 된다, 스펙 문구 그대로).
    NULL(한 번도 안 들어간 참여)은 가장 오래 전 취급으로 정렬 뒤로 밀린다(`nulls_last()`).

    인가(스펙 실패-자리 "수동 사라짐=조용히 빠짐, 무알림"의 BE 축): FE가 나중에 403/404로
    거르는 게 아니라 **이 쿼리 자체가** 지금 시점 접근 불가 대화를 담지 않는다 —
    `project_access_valid_correlated`(project_auth.py, `has_project_access`와 동일
    SSOT `_project_access_predicate` 재사용, story #1994 5회차가 확립한 "참가 행은 남아도
    project_access 회수 시 못 읽는다" 불변식)를 메인 statement의 WHERE절에 직접 correlate —
    별도 SELECT로 "접근 가능 project 집합"을 먼저 만들어 `.in_()`으로 거르는 2-phase가 아니라
    같은 스냅샷 안에서 평가되는 correlated EXISTS(TOCTOU-by-construction, backlinks.py와 동형).

    admin-bypass(`conversation_readable_predicate`의 우변, agent-only 대화를 관리자에게
    추가 노출하는 축)는 여기서 의도적으로 미적용 — 이 엔드포인트는 애초에
    `ConversationParticipant`(caller 자신의 참가 행)를 INNER JOIN해 "내가 참여한 대화"로만
    후보를 좁힌다(비참여 admin-bypass 대화는 `last_read_at`이라는 정렬 축 자체가 없어
    "오래 안 들어간 것부터" 캡의 의미론에 애초에 안 낀다 — list_conversations의
    `include_agent_conversations`처럼 별도 admin 전용 노출 축이 필요하면 그건 이 스토리
    스코프 밖의 별개 결정).

    story #2972 — participants는 unread_count/latest_message와 달리 "미리보기용 부가정보"가
    아니라 DM 행의 **유일한 이름 소스**다(Conversation.title은 DM에서 항상 NULL — 표시명은
    참가자 이름으로 클라 조립하는 게 list_conversations 관례). 애초 스펙(#2168)이 이걸
    "미리보기"로 묶어 함께 뺐던 게 원인 — limit≤5라 배치조회 비용은 무시 가능해 여기만
    되살린다(unread_count/latest_message는 스펙 그대로 계속 뺀다).
    """
    sender = await _resolve_member(auth, org_id, db, project_id=None)
    uid = uuid.UUID(str(auth.user_id))

    # 응답용 project 조인은 별도 alias로 둔다 — `project_access_valid_correlated`가 내부에서
    # 다루는 `Project`와 identity가 겹치면 SQLAlchemy가 이 outer join의 Project를 correlated
    # EXISTS 안쪽으로 잘못 끌어들여(auto-correlation) "FROM 절 0개"로 즉시 InvalidRequestError —
    # 실측으로 발견(realdb 테스트 최초 실행 시 100% 재현).
    ProjectAlias = aliased(Project)

    stmt = (
        select(Conversation, ProjectAlias.name, ProjectAlias.slug, ConversationParticipant.last_read_at)
        .join(
            ConversationParticipant,
            and_(
                ConversationParticipant.conversation_id == Conversation.id,
                ConversationParticipant.member_id == sender.id,
            ),
        )
        .join(ProjectAlias, ProjectAlias.id == Conversation.project_id)
        .where(
            Conversation.org_id == org_id,
            Conversation.project_id != project_id,
            project_access_valid_correlated(Conversation.project_id, caller_id=uid, org_id=org_id),
        )
        .order_by(ConversationParticipant.last_read_at.desc().nulls_last())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).all()

    # story #2972 — DM 행은 title이 항상 NULL(대화명은 참가자 이름으로 클라 조립, list_conversations
    # 관례 그대로)인데 이 엔드포인트가 participants를 안 내려줘 FE가 조립할 재료 자체가 없었다
    # ("님과의 대화"라는 접미 조각만 그대로 노출되던 원인). limit≤5라 배치조회 비용 무시 가능
    # — list_conversations/get_conversation과 동일 헬퍼(_fetch_conversation_participants) 재사용.
    conv_participants = await _fetch_conversation_participants([conv.id for conv, *_ in rows], db, device_org_id=org_id)

    return {
        "data": [
            {
                "id": str(conv.id),
                "type": conv.type,
                "title": conv.title,
                "project_id": str(conv.project_id),
                "project_name": project_name,
                "project_slug": project_slug,
                "last_read_at": last_read_at.isoformat() if last_read_at else None,
                "participants": conv_participants.get(conv.id, []),
            }
            for conv, project_name, project_slug, last_read_at in rows
        ]
    }


@router.get("/{conversation_id}", response_model=ConversationResponse)
async def get_conversation(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),  # story #4846: room-bound — being in the room is the access, the X-Project-Id tab project is not asked
) -> ConversationResponse:
    """GET /api/v2/conversations/{id} — 단독 메타 조회(project_id 포함).

    03fe1663: 첨부 업로드 라우트가 attachment path의 projectId를 클라이언트 쿠키
    대신 conversation.project_id로 server-side 도출하도록 메타를 제공한다.
    인가(#1262 갱신): admin-bypass=agent-only 대화 한정 — 휴먼 참가 대화(=private)는
    owner/admin도 participant only(사적 DM 프라이버시). 본인 참여 대화는 항상 정상.
    """
    await _gateway_scope.room_in_scope(db, auth, conversation_id, org_id)   # story 5216 S4b: a room of another project is no room to a gateway session
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    # story #2697: get_conversation이 conversation_readable_predicate SSOT(§6회차 — backlinks.py·
    # list_conversations·_can_read_conversation이 이미 쓰는 canonical judge)로 안 옮겨간 마지막
    # 소비자였다(reviewer round-5 verdict가 이 자리를 스코프 밖으로 남겼던 것 — 여기서 마저
    # 닫는다). _effective_org_role의 사전 해소(TOCTOU류·project_scope.py 문서와 동일 클래스) +
    # 별도 participant SELECT 대신 이미 검증된 SSOT를 그대로 재사용한다(재구현 0) — 판정 자체
    # (participant∧project-access-valid ∨ ¬human-participant∧admin-bypass)는 불변, 소싱만
    # 통일. 404로 존재-비노출(구 403 "Not a participant"는 참가여부를 노출했다 — 다른 리소스
    # (goals·stories·sprints·retros·gates) 다수 관례에 맞춰 통일, story #2697 AC②).
    if not await _can_read_conversation(
        conversation_id, db, auth, org_id, _conv_scope=(True, conv.project_id),
    ):
        raise HTTPException(status_code=404, detail="Conversation not found")

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)

    # 270c87e6: caller의 mute 상태 노출(FE 토글 초기 상태·#1426). 비참여자(admin-bypass agent-only)는 False.
    # story #1976: 같은 단건 조회에 last_read_at도 편승(신규 쿼리 아님) — unread_count는 참여자일 때만 계산.
    caller_row = (await db.execute(
        select(ConversationParticipant.muted_at, ConversationParticipant.last_read_at).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == sender.id,
        )
    )).one_or_none()
    # story #2009: `ConversationResponse.model_validate(conv)`(from_attributes) 대신 필드별
    # 명시 구성 — `Conversation.participants`는 SQLAlchemy 관계(lazy="select")라 동명의
    # Pydantic 필드를 자동추출 시도하면 sync getattr가 비동기 세션 lazy-load를 트리거해
    # `MissingGreenlet`으로 500(신규 필드 도입 시 실측 발견). 배치 헬퍼 결과로 아래서 명시 대입.
    resp = ConversationResponse(
        id=conv.id,
        project_id=conv.project_id,
        attachment_path_prefix=mcp_attachment_upload.chat_attachment_path_prefix(conv.org_id, conv.project_id, conv.id),
        org_id=conv.org_id,
        type=conv.type,
        title=conv.title,
        status=conv.status,
        created_by=conv.created_by,
        created_at=conv.created_at,
        updated_at=conv.updated_at,
        free_response=conv.free_response,
        is_project_channel=bool(conv.is_project_channel),
    )
    resp.muted = caller_row is not None and caller_row.muted_at is not None
    if caller_row is not None:
        resp.last_read_at = caller_row.last_read_at
        resp.unread_count = (await db.execute(
            _unread_count_stmt(conversation_id, sender.id, caller_row.last_read_at)
        )).scalar_one()
    # story #2009: 단건 조회도 list_conversations와 동일 participants shape을 자체 포함 —
    # FE가 30건 캡 있는 list 엔드포인트에 기대던 workaround(.find() miss 버그) 제거.
    participants_map = await _fetch_conversation_participants([conversation_id], db, device_org_id=org_id)
    resp.participants = participants_map.get(conversation_id, [])
    # story #4631 C: the open flood block, for the conversation's banner and its [차단 해제]
    from app.services.chain_escalation import open_circuit_breaker_state

    breaker = await open_circuit_breaker_state(
        db, conversation_id=conversation_id, org_id=org_id,
        caller_user_id=uuid.UUID(auth.user_id) if sender.type == "human" else None,
    )
    resp.circuit_breaker = CircuitBreakerState(**breaker) if breaker else None
    return resp


async def _can_read_conversation(
    conversation_id: uuid.UUID,
    db: AsyncSession,
    auth: AuthContext,
    org_id: uuid.UUID,
    *,
    _conv_scope: tuple[bool, uuid.UUID | None] | None = None,
) -> bool:
    """story #1994(E-KNOWLEDGE-LINK S2) 4~6회차 pass §8②: 메시지 조회 인가의 canonical bool 술어.

    실제 판정 로직(participant∧project-access-valid ∨ ¬human-participant∧admin-bypass)은
    `app.services.conversation_auth.conversation_readable_predicate`(SSOT — 문서화된 캐노니컬
    predicate, `app/services/backlinks.py`의 벌크 쿼리도 **같은 함수**를 호출해 SAME WHERE절에
    correlate한다)에 있다. §6회차부터 `admin_bypass_eligible` atom도 `backlinks.py`와 **같은**
    correlated SSOT(`org_admin_valid_correlated`/`project_admin_valid_correlated`,
    project_auth.py)를 재사용한다(재구현 0) — 예전엔 `_effective_org_role`의 사전 해소 결과를
    bool 리터럴로 넘겼다(별개 pre-resolve TOCTOU 클래스, 아래 본문 참조). `project_access_valid`
    atom은 여전히 `has_project_access` 단건 호출(§6회차 스코프 밖 — reviewer round-5 verdict가
    `admin_bypass_eligible`만 잔여로 지목). 이 함수는 그 앞뒤로 project_id 조회·caller 신원
    해소(이 hot path의 기존 pre-fetch 관례 유지 — 성능/행동 불변)를 감싸고, 존재하지
    않는 대화/비참여자 판정 모두 raise 대신 False를 반환하는 total-boolean 계약을 지킨다.
    백링크 API처럼 404/403 semantics(존재 비노출 오라클 회피)가 필요 없는 호출부가 "읽을 수
    있는가"만 물을 때 쓴다. 404/403이 필요한 기존 호출부는 여전히 `_authorize_message_read`를
    쓴다(zero duplication — 그쪽이 이 함수를 얇게 감싼다).

    **계약: 이 함수는 절대 raise하지 않는다(total boolean predicate)** — story #1994 B1
    하드닝(산티아고 sabotage-probe): `_resolve_member`가 project-scoped 해소에서 grant-loss
    시 HTTPException(403)을 raise할 수 있었는데, 과거엔 이게 여기서 안 잡혀 백링크 API처럼
    행 단위 판정을 기대하는 호출부까지 통째로 poison했다. 아래 본문은 try/except HTTPException
    로 감싸 False로 정규화한다.

    `_conv_scope`: `_authorize_message_read`가 이미 조회해둔 `(exists, project_id)`(`conversation_auth.conversation_project`)를 넘기면 동일 PK
    SELECT를 중복 실행하지 않는다(메시지 목록/단건/리플 등 hot path 성능 보존). 직접 호출부
    (백링크)는 생략 — 이 함수가 자체적으로 조회한다. story #4846: 방은 프로젝트 없이도 있어서 «project_id가 None» ≠ «방 없음».
    """
    from app.services.conversation_auth import conversation_project

    found, conv_project_id = _conv_scope if _conv_scope is not None else await conversation_project(db, conversation_id, org_id)
    if not found:
        return False

    # story #1994 B1 하드닝(산티아고 sabotage-probe 발견): 아래(org-level 1차 해소부터
    # project-access 재확인까지)는 `_resolve_member` → `member_resolver.resolve_member`가
    # project_id 스코프에서 HTTPException(403 "No access to this project")을 raise할 수 있다
    # (caller가 SOURCE project 접근을 잃은 grant-loss 케이스). 이 함수는 "raise 없는 total
    # boolean predicate" 계약이다(백링크 API처럼 존재-비노출 오라클이 필요한 호출부가 mention
    # 행 단위 판정에 쓴다) — raise가 새면 mention 한 행의 미인가가 전체 backlinks 응답을
    # poison한다(B1: 한 행 제외가 아니라 엔드포인트 전체 실패). try/except로 전 구간을 봉합 —
    # `_authorize_message_read`(아래·기존 raise-based wrapper)는 이 함수가 False를 반환하면
    # 자신의 403을 별도로 raise하므로, 실제 메시지 엔드포인트(list/get)가 외부에 노출하는
    # "grant-loss ⇒ 403" 동작 자체는 그대로 유지된다(상태코드 불변, 회귀 아님).
    try:
        # owner/admin: org-level 조회(project 소속 무관 접근), member: project-level 유지
        sender = await _resolve_member(auth, org_id, db, project_id=None)

        # §6회차(마지막 atom, 산티아고 명시 요구 — "_can_read_conversation 단건도 같은 atom"):
        # `admin_bypass_eligible`을 더 이상 `_effective_org_role`의 사전 해소 결과(bool 리터럴)로
        # 소싱하지 않는다. 예전엔 `_effective_org_role(...)`이 별도 SELECT(휴먼=OrgMember.role
        # 조회, 에이전트=`get_project_role`)로 admin 여부를 **먼저** 확정한 뒤, 그 결과를 bool
        # 리터럴로 아래 `select(predicate)` 메인 조회에 바인딩했다 — `backlinks.py`가 5회차
        # 이전까지 갖고 있던 것과 동형인 "pre-resolve → 메인 statement 리터럴 바인딩" TOCTOU
        # 클래스(그 SELECT와 이 메인 조회 사이에 org role/project grant가 revoke되면 메인
        # 조회는 그 revoke를 못 본다). `backlinks.py`가 6회차에서 이 atom을
        # `org_admin_valid_correlated`/`project_admin_valid_correlated`(project_auth.py)로
        # 전환한 것과 정확히 같은 SSOT 함수를, 이 단건 소비자도 그대로 재사용한다(재구현 0) —
        # human/agent 판별(`is_api_key`)만 여기서 하고, 어느 correlated 표현식을 쓸지 결정한
        # 뒤 그 표현식 자체는 아래 `select(predicate)` 실행 시점까지 평가를 미룬다(pre-resolve
        # 없음). `_effective_org_role`은 이 함수 밖의 다른 소비자(`list_conversations`의
        # `include_agent_conversations` 게이트, `get_conversation`의 participant-bypass 여부
        # 판단)에서 여전히 쓰이므로 그대로 유지 — 이 함수만 소싱 방식을 바꾼다.
        from sqlalchemy import literal

        from app.services.conversation_auth import agent_room_admin_bypass, conversation_readable_predicate
        from app.services.project_auth import org_admin_valid_correlated

        is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))

        admin_bypass_eligible = (
            agent_room_admin_bypass(conv_project_id, caller_id=sender.id, org_id=org_id)
            if is_api_key
            else org_admin_valid_correlated(caller_id=uuid.UUID(auth.user_id), org_id=org_id)
        )

        # story #4846: a PERSON needs no project access to read their room (conversation_auth docstring); an AGENT needs its project in a room that has one (AC12).
        from app.services.conversation_auth import agent_project_valid_for_room

        predicate = conversation_readable_predicate(
            literal(conversation_id),
            caller_member_id=sender.id,
            org_id=org_id,
            admin_bypass_eligible=admin_bypass_eligible,
            agent_project_valid=await agent_project_valid_for_room(
                db, caller_is_agent=is_api_key, caller_id=uuid.UUID(auth.user_id), conv_project_id=conv_project_id, org_id=org_id,
            ),
        )
        result = (await db.execute(select(predicate))).scalar_one()
        return bool(result)
    except HTTPException:
        return False


async def _authorize_message_read(
    conversation_id: uuid.UUID,
    db: AsyncSession,
    auth: AuthContext,
    org_id: uuid.UUID,
) -> uuid.UUID:
    """메시지 조회(목록/단건/리플) 공용 인가. #1262: admin-bypass=agent-only 대화 한정 —
    휴먼 참가 대화(=private)는 participant only. 반환: conversation.project_id.

    story #1994 리팩터: 실제 판정 로직은 `_can_read_conversation`(canonical bool 술어)에 있다 —
    이 함수는 그 위에 404(대화 없음)/403(비참여자) raise semantics만 얹는 얇은 wrapper.
    """
    from app.services.conversation_auth import conversation_project

    await _gateway_scope.room_in_scope(db, auth, conversation_id, org_id)   # story 5216 S4b: a gateway session reads the bound project's rooms only (a room of another project = no room)
    scope = await conversation_project(db, conversation_id, org_id)
    if not scope[0]:
        raise HTTPException(status_code=404, detail="Conversation not found")
    conv_project_id = scope[1]
    if not await _can_read_conversation(conversation_id, db, auth, org_id, _conv_scope=scope):
        raise HTTPException(status_code=403, detail="Not a participant")
    return conv_project_id


async def _messages_page_payload(
    msgs: list[ConversationMessage], db: AsyncSession, auth: AuthContext, org_id: uuid.UUID,
) -> list[dict]:
    """The read-road body of one page of top-level (or reply) messages, oldest → newest: sender · runtime type · stored references
    in one batch each (no per-message round trip), the viewer's blocks (story #2349). ONE builder for the latest page · a page
    older than a cursor · a page newer than a cursor · the window around one message (story 5060) — so no road can serve a
    message in a shape another does not."""
    sender_ids = {m.sender_id for m in msgs if m.sender_id}
    member_map = await lookup_members_by_ids(sender_ids, db, org_id=org_id)   # story #4868: org_id narrows the reserved-publisher fallback
    # story #3106 — runtime_type_map도 페이지 전체 1회 배치(위 member_map과 동일 관례).
    runtime_type_map = await _lookup_sender_runtime_types(sender_ids, db)
    # story #2263 AC6(오르테가 판정 2026-07-29): 페이지 전체를 쿼리 1회로 해소(N+1 방지) —
    # 메시지별 왕복 없음.
    from app.services.mention_parser import fetch_stored_references
    refs_by_msg = await fetch_stored_references(
        db, org_id=org_id, source_type="chat_message", source_ids=[m.id for m in msgs],
    )
    blocked_sender_ids, viewer_member_id = await _viewer_blocked_sender_ids(auth, org_id, db)

    return [
        _msg_payload(
            m, member_map.get(m.sender_id), references=refs_by_msg.get(m.id, []),
            blocked_sender_ids=blocked_sender_ids,
            sender_runtime_type=runtime_type_map.get(m.sender_id) if m.sender_id else None,
            viewer_member_id=viewer_member_id,
        )
        for m in msgs
    ]


@router.get("/{conversation_id}/messages")
async def list_messages(
    conversation_id: uuid.UUID,
    limit: int = Query(default=30, le=200),
    before: str | None = Query(default=None),
    after: str | None = Query(default=None),
    around: uuid.UUID | None = Query(default=None),
    thread_id: uuid.UUID | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
    response: Response = None,  # type: ignore[assignment]
) -> dict:
    """GET /api/v2/conversations/{id}/messages — cursor 기반 페이지네이션.

    thread_id 미지정: top-level 메시지만 반환 (thread_id IS NULL).
    thread_id 지정: 해당 thread의 reply 목록 반환.

    story #2428: cursor가 `created_at` 단독이라 동률 시 페이지 경계에서 메시지가 누락/중복될
    수 있었다(docs.py·backlinks.py가 각자 발견해 고친 것과 동형 결함 — #2231이 이 함수를
    "참조 구현"으로 지목했는데 정작 이 결함을 안고 있었다). (created_at, id) 복합 cursor로
    이관 — 순수 리팩터 아님, 기존 cursor 무효화.

    story 5060 — two more ways to read the SAME list (the plain call, `before` and `thread_id` are unchanged):
    - `after=<cursor>` — the page NEWER than a cursor (oldest → newest; the cursor is a `newer_cursor` this road gave, or any
      `next_cursor`): `meta` = `{has_newer, newer_cursor}` (it says nothing about the older side — the reader keeps its own).
    - `around=<message id>` — the window AROUND one message of this room (`limit` rows: about half older · the message ·
      the rest newer): however old the message is, it is reached in ONE call (the deep link no longer climbs page after page).
      A reply (a message with a parent) is centred as its PARENT — the main list holds top-level messages only; `meta.anchor_id`
      is the id that was centred (the one the screen scrolls to). `meta` = the older side as always (`has_more` · `next_cursor`)
      + the newer side (`has_newer` · `newer_cursor`) + `anchor_id`. A message that is not in this room → 404 (the same as one
      that does not exist: the room is checked first, the message is looked up only inside it). The two never mix with `before`.
    """
    await _authorize_message_read(conversation_id, db, auth, org_id)

    if (after is not None or around is not None) and before is not None:
        raise HTTPException(status_code=400, detail="`before` cannot be combined with `after` or `around`")
    if after is not None and around is not None:
        raise HTTPException(status_code=400, detail="`after` cannot be combined with `around`")
    if around is not None and thread_id is not None:
        raise HTTPException(status_code=400, detail="`around` reads the main list; it cannot be combined with `thread_id`")
    # a window needs room for the line and one line on each side — a smaller one would say «more» without a cursor to go on with (the plain list keeps its own limits as they were)
    if around is not None and limit < 3:
        raise HTTPException(status_code=400, detail="`limit` must be at least 3 with `around`")
    if after is not None and limit < 1:
        raise HTTPException(status_code=400, detail="`limit` must be at least 1 with `after`")

    if thread_id is None:
        thread_filter = ConversationMessage.thread_id.is_(None)
    else:
        thread_filter = ConversationMessage.thread_id == thread_id
    in_room = (ConversationMessage.conversation_id == conversation_id, thread_filter)
    key = tuple_(ConversationMessage.created_at, ConversationMessage.id)

    if after is not None:
        after_dt, after_id = decode_cursor(after)
        newer_rows = (await db.execute(
            select(ConversationMessage).where(*in_room, key > tuple_(after_dt, after_id))
            .order_by(ConversationMessage.created_at.asc(), ConversationMessage.id.asc()).limit(limit + 1)
        )).scalars().all()
        has_newer = len(newer_rows) > limit
        msgs = list(newer_rows[:limit])
        data = await _messages_page_payload(msgs, db, auth, org_id)
        if response is not None:
            response.headers["X-Result-Count"] = str(len(data))
        return {"data": data, "meta": {"has_newer": has_newer, "newer_cursor": encode_cursor(msgs[-1].created_at, msgs[-1].id) if has_newer and msgs else None}}

    if around is not None:
        anchor = (await db.execute(
            select(ConversationMessage).where(ConversationMessage.id == around, ConversationMessage.conversation_id == conversation_id)
        )).scalar_one_or_none()
        if anchor is None:
            raise HTTPException(status_code=404, detail="Message not found")
        if anchor.thread_id is not None:
            anchor = (await db.execute(
                select(ConversationMessage).where(ConversationMessage.id == anchor.thread_id, ConversationMessage.conversation_id == conversation_id)
            )).scalar_one_or_none()
            if anchor is None:
                raise HTTPException(status_code=404, detail="Message not found")
        older_n = max(limit // 2, 0)
        newer_n = max(limit - 1 - older_n, 0)
        akey = tuple_(anchor.created_at, anchor.id)
        older_rows = (await db.execute(
            select(ConversationMessage).where(*in_room, key < akey)
            .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc()).limit(older_n + 1)
        )).scalars().all()
        newer_rows = (await db.execute(
            select(ConversationMessage).where(*in_room, key > akey)
            .order_by(ConversationMessage.created_at.asc(), ConversationMessage.id.asc()).limit(newer_n + 1)
        )).scalars().all()
        older_page, has_more, next_cursor = assemble_page(older_rows, older_n, lambda m: (m.created_at, m.id))
        has_newer = len(newer_rows) > newer_n
        newer_page = list(newer_rows[:newer_n])
        msgs = list(reversed(older_page)) + [anchor] + newer_page
        data = await _messages_page_payload(msgs, db, auth, org_id)
        if response is not None:
            response.headers["X-Result-Count"] = str(len(data))
        return {"data": data, "meta": {
            "next_cursor": next_cursor, "has_more": has_more,
            "newer_cursor": encode_cursor(newer_page[-1].created_at, newer_page[-1].id) if has_newer and newer_page else None, "has_newer": has_newer,
            "anchor_id": str(anchor.id),
        }}

    stmt = (
        select(ConversationMessage)
        .where(*in_room)
        .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc())
        .limit(limit + 1)
    )
    if before:
        before_dt, before_id = decode_cursor(before)
        stmt = stmt.where(key < tuple_(before_dt, before_id))

    rows = (await db.execute(stmt)).scalars().all()
    page, has_more, next_cursor = assemble_page(rows, limit, lambda m: (m.created_at, m.id))
    # 화면 표시는 오래된→최신 순(자연스러운 대화 순서) — cursor 경계 계산은 desc 원본
    # `page`(assemble_page가 그 순서로 계산)에서 이미 끝났으니 여기서 reverse해도 안전.
    msgs = list(reversed(page))
    data = await _messages_page_payload(msgs, db, auth, org_id)

    # story #3176 선행조건②(읽기 100개 초과 AU 계측): X-Result-Count = 실제 반환 건수.
    if response is not None:
        response.headers["X-Result-Count"] = str(len(data))
    return {"data": data, "meta": {"next_cursor": next_cursor, "has_more": has_more}}


@router.get("/{conversation_id}/messages/search")
async def search_messages(
    conversation_id: uuid.UUID,
    q: str = Query(..., min_length=1),
    limit: int = Query(default=20, ge=1, le=50),
    cursor: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
    response: Response = None,  # type: ignore[assignment]
) -> dict:
    """GET /api/v2/conversations/{id}/messages/search?q= — story 5060: find a word inside ONE room, newest first.

    - **who**: the same question `list_messages` asks (`_authorize_message_read`: 404 no such room · 403 not a participant) — read BEFORE the word is looked at,
      so a room the caller cannot read answers the same whatever the word is. Only THIS room's lines are ever searched (`conversation_id = {id}`).
    - **which lines**: lines that are not deleted (a deleted line's words were scrubbed, and it stays a tombstone in the list — it is never a hit) and not sent by
      someone the caller has blocked (the list masks those; the search must not be a way round the mask). Replies count (they carry `thread_id` = the parent).
    - **how**: a partial, case-insensitive match anywhere in the line (`ILIKE '%word%'`, the word escaped so `%` and `_` mean themselves) — the room is one `conversation_id`
      range, so no extra index (story 5060 measured the largest dev room first). One character is allowed; a word longer than the bound is refused (422), not cut.
    - **what comes back**: per hit the line's id · its parent id (`thread_id`) · time · sender (id · name · type) · a short piece around the first match (`snippet`
      · `cut_before` · `cut_after`) — never the whole long line; `meta` = `{next_cursor, has_more}` with the same composite (created_at, id) cursor as the list
      (a page cut cannot drop or repeat a line that shares a second with another).
    """
    await _authorize_message_read(conversation_id, db, auth, org_id)

    from app.services.chat_room_search import SEARCH_WORD_MAX, LIKE_ESCAPE, like_pattern, make_snippet

    word = q.strip()
    if not word:
        raise HTTPException(status_code=422, detail="The word to look for is empty")
    if len(word) > SEARCH_WORD_MAX:
        raise HTTPException(status_code=422, detail=f"The word to look for is longer than {SEARCH_WORD_MAX} characters")

    blocked_sender_ids, _viewer = await _viewer_blocked_sender_ids(auth, org_id, db)

    stmt = (
        select(ConversationMessage.id, ConversationMessage.thread_id, ConversationMessage.created_at, ConversationMessage.sender_id, ConversationMessage.content)
        .where(
            ConversationMessage.conversation_id == conversation_id,
            ConversationMessage.deleted_at.is_(None),
            ConversationMessage.content.ilike(like_pattern(word), escape=LIKE_ESCAPE),
        )
        .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc())
        .limit(limit + 1)
    )
    if blocked_sender_ids:
        stmt = stmt.where(or_(ConversationMessage.sender_id.is_(None), ConversationMessage.sender_id.not_in(blocked_sender_ids)))
    if cursor:
        c_dt, c_id = decode_cursor(cursor)
        stmt = stmt.where(tuple_(ConversationMessage.created_at, ConversationMessage.id) < tuple_(c_dt, c_id))

    rows = (await db.execute(stmt)).all()
    page, has_more, next_cursor = assemble_page(rows, limit, lambda r: (r.created_at, r.id))

    sender_ids = {r.sender_id for r in page if r.sender_id}
    member_map = await lookup_members_by_ids(sender_ids, db, org_id=org_id)
    data = []
    for r in page:
        sender = member_map.get(r.sender_id) if r.sender_id else None
        data.append({
            "id": str(r.id),
            "thread_id": str(r.thread_id) if r.thread_id else None,
            "created_at": r.created_at.isoformat(),
            "sender": {"id": str(sender.id), "name": sender.name, "type": sender.type} if sender else None,
            **make_snippet(r.content, word),
        })
    if response is not None:
        response.headers["X-Result-Count"] = str(len(data))
    return {"data": data, "meta": {"next_cursor": next_cursor, "has_more": has_more}}


@router.get("/{conversation_id}/messages/{message_id}")
async def get_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
) -> dict:
    """GET /api/v2/conversations/{id}/messages/{message_id} — 단건 원문 조회(최상위+리플 공용).

    story 3cf50d90: 게이트/QA 리플이 웹훅 payload 잘림으로 도달하면 원문 재조회 경로가 없어
    "잘렸다·재발신" 왕복이 반복됐다. 인가는 list_messages와 동형(참여자 전용·admin-bypass는
    agent-only 대화 한정).
    """
    await _authorize_message_read(conversation_id, db, auth, org_id)

    msg = (await db.execute(
        select(ConversationMessage).where(
            ConversationMessage.id == message_id,
            ConversationMessage.conversation_id == conversation_id,
        )
    )).scalar_one_or_none()
    if msg is None:
        raise HTTPException(status_code=404, detail="Message not found")

    sender_map = await lookup_members_by_ids({msg.sender_id} if msg.sender_id else set(), db, org_id=org_id)   # story #4868
    # story #3106 — list_messages와 동형(단건이라 배치도 최대 1행).
    runtime_type_map = await _lookup_sender_runtime_types(
        {msg.sender_id} if msg.sender_id else set(), db,
    )
    from app.services.mention_parser import fetch_stored_references
    refs_by_msg = await fetch_stored_references(
        db, org_id=org_id, source_type="chat_message", source_ids=[msg.id],
    )
    blocked_sender_ids, viewer_member_id = await _viewer_blocked_sender_ids(auth, org_id, db)
    return _msg_payload(
        msg, sender_map.get(msg.sender_id), references=refs_by_msg.get(msg.id, []),
        blocked_sender_ids=blocked_sender_ids,
        sender_runtime_type=runtime_type_map.get(msg.sender_id) if msg.sender_id else None,
        viewer_member_id=viewer_member_id,
    )


MESSAGE_DELETED_EVENT = "conversation.message_deleted"
MESSAGE_UPDATED_EVENT = "conversation.message_updated"  # story 5066 (K5c): a card of blocks was updated in place — ids and moments only; each screen reads the message again with its own rights


async def _people_to_tell(db: AsyncSession, *, org_id: uuid.UUID, conversation_id: uuid.UUID, sender_id: uuid.UUID) -> set:
    """the people (not agents) in the room NOW, by the SAME resolver a new message uses, minus anyone who BLOCKED the sender (a blocked sender's message never reached them, and a frame about it would tell them one existed). Shared by the delete and the update announcements."""
    from app.services.member_resolver import conversation_member_ids_in_org

    # the reads run inside a savepoint: a failure rolls back only the savepoint, so the session (and the route's own objects) stay usable after the commit
    async with db.begin_nested():
        people = await conversation_member_ids_in_org(db, conversation_id, org_id, humans_only=True)
        blockers = set((await db.execute(select(UserBlock.blocker_member_id).where(UserBlock.blocked_member_id == sender_id))).scalars().all())
    return people - blockers


async def _announce_message_updated(
    db: AsyncSession, *, org_id: uuid.UUID, conversation_id: uuid.UUID, message_id: uuid.UUID, sender_id: uuid.UUID, thread_id: uuid.UUID | None, created_at: datetime, updated_at: str,
) -> None:
    """story 5066 (K5c-2) — tell the room's people that a card was updated, so a screen that stays open reads it again. **ids and moments only** — never the blocks or the words (each screen asks for the message itself and gets what ITS viewer may see);
    the same people as a delete (`_people_to_tell`); after the commit; a failure here never fails the update (the new blocks are saved, a reload shows them). The agents in the room are NOT woken: an update is not a message to them."""
    try:
        people = await _people_to_tell(db, org_id=org_id, conversation_id=conversation_id, sender_id=sender_id)
        frame = {
            "event_type": MESSAGE_UPDATED_EVENT,
            "conversation_id": str(conversation_id),
            "id": str(message_id),
            "thread_id": str(thread_id) if thread_id else None,
            "created_at": created_at.isoformat() if created_at else None,
            "updated_at": updated_at,
        }
        for pid in sorted(people, key=str):
            _push_to_agent(str(pid), {**frame, "recipient_id": str(pid)})
    except Exception:
        logger.warning("conversation.message_updated announce failed conversation_id=%s message_id=%s", conversation_id, message_id, exc_info=True)


async def _announce_message_deleted(
    db: AsyncSession, *, org_id: uuid.UUID, conversation_id: uuid.UUID, message_id: uuid.UUID, sender_id: uuid.UUID, thread_id: uuid.UUID | None, created_at: datetime,
    deleted_at: datetime | None,
) -> None:
    """story #4903 AC2 — tell the room's people that a message was deleted, so a screen that stays open turns it into a tombstone without a reload.

    - **who**: the people (not agents) in the room NOW, by the SAME resolver a new message uses (`conversation_member_ids_in_org(…, humans_only=True)`: only when the
      conversation is this org's, only this org's members, an old aliased id resolved to the live one — stories #4500 / #4505) — each through their open streams
      (`_push_to_agent`: every tab and device). An agent reads the tombstone when it reads the room; a person who left the room, or whose participant row belongs to
      another org, hears nothing. A person who BLOCKED the sender is left out too (as a new message leaves them out: a blocked sender's message never reached them,
      and a frame about it would tell them one existed).
    - **what**: ids and moments only — `id` · `conversation_id` · `thread_id` · `created_at` (the message's own moment: a list row says which message is its latest by it) ·
      `deleted_at`. Never the words, a summary or an attachment (the frame is also kept in the stream's replay buffer, and a person who reconnects gets it).
    - **when**: after the commit (the message is a tombstone before anyone hears of it), once — the first delete only.
    - a failure here never fails the delete: the tombstone is committed, a reload still shows it."""
    try:
        people = await _people_to_tell(db, org_id=org_id, conversation_id=conversation_id, sender_id=sender_id)
        frame = {
            "event_type": MESSAGE_DELETED_EVENT,
            "conversation_id": str(conversation_id),
            "id": str(message_id),
            "thread_id": str(thread_id) if thread_id else None,
            "created_at": created_at.isoformat() if created_at else None,
            "deleted_at": deleted_at.isoformat() if deleted_at else None,
        }
        for pid in sorted(people, key=str):
            _push_to_agent(str(pid), {**frame, "recipient_id": str(pid)})
    except Exception:
        logger.warning("conversation.message_deleted announce failed conversation_id=%s message_id=%s", conversation_id, message_id, exc_info=True)


@router.delete("/{conversation_id}/messages/{message_id}", status_code=200)
async def delete_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """DELETE /api/v2/conversations/{id}/messages/{message_id} — story #2319.

    PO 결정(2026-07-29 04:41Z): tombstone, hard delete 아님. 행은 남고 content만 실제로
    지운다(ConversationMessage.deleted_at — SoftDeleteMixin, 모델 docstring 참조: Doc/Story와
    달리 목록에서 안 걸러낸다).

    ⛔카디르 QA(2026-08-02, PR #2806 CI): 최초 구현은 인가를 이 함수 안에서 손으로
    짰다(`_resolve_member` + sender_id 대조) — 지금 당장 「제3자가 남의 메시지를 못 지우는가」
    답이 예여도, 이 저장소가 이 정확한 도메인(메시지 인가)에서 과거에 실제 결함(story #1994
    B1, 산티아고 sabotage-probe)을 겪고 세운 canonical 경로(`_authorize_message_read`)를
    우회했다는 사실 자체가 문제다 — "지금 안전한가"와 "세운 규율을 지켰는가"는 다른 질문이고,
    이걸 그냥 두면 다음 사람이 또 우회한다. read-canonical을 재사용하고 그 위에 sender
    소유권만 얹는다("읽을 수 있는 사람 중 자기 것만"이 삭제 인가의 자연스러운 형태) — 삭제가
    읽기보다 더 좁아야 할 이유가 없다(삭제 대상은 이미 sender_id로 추가 제한된다).

    ⭐부수효과(카디르가 짚은 미답 질문 해소): participant에서 제거된 뒤에는 예전에 보낸
    메시지도 못 지운다 — `_authorize_message_read`가 먼저 403을 raise한다(read-gate와
    동일 fail-closed). 의도적 결정이다: 못 읽는 대화의 메시지를 지울 수 있으면 그게 더
    이상하다.
    """
    conv_project_id = await _authorize_message_read(conversation_id, db, auth, org_id)
    member = await _resolve_room_member(auth, org_id, db, conversation_id)

    msg = (await db.execute(
        select(ConversationMessage).where(
            ConversationMessage.id == message_id,
            ConversationMessage.conversation_id == conversation_id,
        )
    )).scalar_one_or_none()
    if msg is None:
        raise HTTPException(status_code=404, detail="Message not found")

    if msg.sender_id != member.id:
        raise HTTPException(status_code=403, detail="Not the message owner")

    # story #4903 AC2 — this delete used to reach no other open screen (the old «AC7 blind spot»: reload showed it, a screen that stayed open did not). It is announced now:
    # after the commit, the room's people (their open streams) are told which message was deleted — ids and moments only, never words (see `_announce_message_deleted`).
    first_delete = msg.deleted_at is None
    # story #4903 AC1 — the words were also copied when the message was sent (event rows · bell rows · notification rows · delivery jobs · activity rows):
    # they go too, in this same transaction; the rows stay, only the words are removed. A REPEAT delete runs the id-based part again (it repairs a tombstone
    # that was made before this scrub existed); the old-form match needs the words, which only the first delete still has.
    old_content = msg.content if msg.deleted_at is None else None
    if msg.deleted_at is None:
        msg.deleted_at = datetime.now(timezone.utc)
        msg.content = ""  # ③ 오발송 스크럽 — 플레이스홀더 문구는 FE가 deleted_at 보고 렌더(i18n).
        await db.flush()
    from app.services.deleted_message_scrub import scrub_stored_copies_of_deleted_message
    await scrub_stored_copies_of_deleted_message(
        db, org_id=org_id, message_id=msg.id, conversation_id=conversation_id, created_at=msg.created_at, old_content=old_content,
        summary_without_words=_build_message_summary("", member.name, False),
    )
    # story 5066 (K5c-3): a deleted correction takes its mark off the earlier message («corrected» would point at nothing) — the stamp is cleared only where it names THIS message; announced like any change of that message
    unstamped: tuple[uuid.UUID, uuid.UUID, uuid.UUID | None, datetime] | None = None
    unstamp_at = datetime.now(timezone.utc).isoformat()
    corrected_id = _uuid_text((msg.msg_metadata or {}).get("corrects")) if first_delete else None
    if corrected_id:
        earlier = (await db.execute(
            select(ConversationMessage).where(ConversationMessage.id == uuid.UUID(corrected_id), ConversationMessage.conversation_id == conversation_id).with_for_update()
        )).scalar_one_or_none()
        by = (earlier.msg_metadata or {}).get("corrected_by") if earlier is not None else None
        if earlier is not None and isinstance(by, dict) and by.get("id") == str(msg.id):
            earlier.msg_metadata = {**(earlier.msg_metadata or {}), "corrected_by": None}
            unstamped = (earlier.id, earlier.sender_id, earlier.thread_id, earlier.created_at)
    await db.commit()
    if unstamped is not None:
        await _announce_message_updated(db, org_id=org_id, conversation_id=conversation_id, message_id=unstamped[0], sender_id=unstamped[1], thread_id=unstamped[2], created_at=unstamped[3], updated_at=unstamp_at)
    if first_delete:
        await _announce_message_deleted(db, org_id=org_id, conversation_id=conversation_id, message_id=msg.id, sender_id=msg.sender_id, thread_id=msg.thread_id, created_at=msg.created_at, deleted_at=msg.deleted_at)

    return {"id": str(msg.id), "deleted_at": msg.deleted_at.isoformat() if msg.deleted_at else None}


BLOCK_ANSWERED_EVENT = "conversation.block_answered"


class BlockAnswerBody(BaseModel):
    """story 5062 (K2) — the press: the stored option's `value` (the label is read from the STORED block, never from here)."""

    model_config = ConfigDict(extra="forbid")
    value: str | None = Field(default=None, min_length=1, max_length=64)
    # story 5242 — a `form` block is answered with `values` ({field id: value}), a choices / actions block with `value`: exactly ONE of the two (what each block takes is checked against the STORED block in `answer_block`)
    values: dict[str, Any] | None = None

    @model_validator(mode="after")
    def _one_of_value_or_values(self) -> "BlockAnswerBody":
        sent = [k for k in ("value", "values") if k in self.model_fields_set]
        if len(sent) != 1 or getattr(self, sent[0]) is None:
            raise ValueError("send exactly one of `value` (a button block) or `values` (a form block)")
        if self.values is not None and len(self.values) > 10:
            raise ValueError("`values` has more than 10 entries")
        return self


async def _announce_block_answered(
    db: AsyncSession, *, org_id: uuid.UUID, conversation_id: uuid.UUID, message_id: uuid.UUID, block_index: int, answer: dict, presser_id: uuid.UUID,
) -> None:
    """story 5062 (K2) — tell the room's people that a card was answered, so another open screen (another tab · another person) turns the card into «○○님이 B를 골랐어요» without a reload.
    Who: the people in the room NOW, as `_announce_message_deleted` finds them (the org's own members · humans only) — except those who blocked the presser (the line the press leaves is said in
    their name, which a blocker never receives). What: the card's id · the block's index · the answer that stands (value · label · who · when) — the words the card already showed. After the commit;
    a failure here never fails the press (the answer is stored: a reload shows it)."""
    try:
        from app.services.member_resolver import conversation_member_ids_in_org

        async with db.begin_nested():
            people = await conversation_member_ids_in_org(db, conversation_id, org_id, humans_only=True)
            blockers = set((await db.execute(select(UserBlock.blocker_member_id).where(UserBlock.blocked_member_id == presser_id))).scalars().all())
        frame = {
            "event_type": BLOCK_ANSWERED_EVENT, "conversation_id": str(conversation_id), "id": str(message_id),
            "block_index": block_index, "answer": answer,
        }
        for pid in sorted(people - blockers, key=str):
            _push_to_agent(str(pid), {**frame, "recipient_id": str(pid)})
    except Exception:
        logger.warning("conversation.block_answered announce failed conversation_id=%s message_id=%s", conversation_id, message_id, exc_info=True)


@router.post("/{conversation_id}/messages/{message_id}/blocks/{block_index}/answer", status_code=200, dependencies=[Depends(gateway_commit_guard)])   # story 5216 S5
async def answer_message_block(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    block_index: int,
    body: BlockAnswerBody,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
) -> dict:
    """POST /api/v2/conversations/{id}/messages/{message_id}/blocks/{index}/answer — story 5062 (K2): a person presses a button of a card (a `choices` / `actions` block).

    The room is read FIRST (`_authorize_message_read`: 404 no room · 403 not a participant — before the message or the value is looked at), then `services/chat_block_answers.answer_block`
    takes the press ONCE (403 an agent · 404 a deleted message / not a button block · 422 a value the stored block does not have · 409 already answered, with the answer that stands). The press
    also leaves one line in the room in the presser's name, addressed to the agent that sent the card (what the agent receives); the open screens of the room hear `conversation.block_answered`."""
    from app.services.chat_block_answers import BlockAnswerError, answer_block

    await _authorize_message_read(conversation_id, db, auth, org_id)
    member = await _resolve_room_member(auth, org_id, db, conversation_id)
    try:
        answer, msg, conv, line = await answer_block(
            db, org_id=org_id, conversation_id=conversation_id, message_id=message_id, block_index=block_index, value=body.value, values=body.values, member=member,
        )
    except BlockAnswerError as e:
        await db.rollback()
        if e.status == 409:
            raise HTTPException(status_code=409, detail={"code": "BLOCK_ALREADY_ANSWERED", "message": e.detail, "answer": e.answer}) from e
        raise HTTPException(status_code=e.status, detail=e.detail) from e
    # the line reaches the agent by the road an approval's result line takes (the Event rows now · the live frames to the room's people after the commit)
    # whoever BLOCKED the presser does not receive the line said in their name (as a blocked sender's message never reaches the blocker — and the `block_answered` frame leaves them out too)
    blockers = set((await db.execute(select(UserBlock.blocker_member_id).where(UserBlock.blocked_member_id == member.id))).scalars().all())
    await dispatch_conversation_event_live(db, conv, line, org_id, member, exclude_ids=blockers)
    await db.commit()
    await _announce_block_answered(db, org_id=org_id, conversation_id=conversation_id, message_id=msg.id, block_index=block_index, answer=answer, presser_id=member.id)
    return {"id": str(msg.id), "block_index": block_index, "answer": answer, "line_id": str(line.id)}


from app.services.chat_blocks import MAX_ITEM_DETAIL, MAX_PROGRESS_ITEMS  # noqa: E402 — the patch model's limits ARE the card's limits (one number, not a copy)


class ProgressItemPatch(BaseModel):
    """story 5245 (AC3) — ONE change to ONE item of a progress card the agent already sent: where (`block` = the block's number, `item` = the item's number in it) and what (`status` · `percent` · `detail` — at least one).
    Nothing else of the card can be reached from here (not a label · not a ref · not another block type): the rest of the card is read from the stored message, so a long card is not sent again to move one line."""

    model_config = ConfigDict(extra="forbid")
    block: int = Field(ge=0)
    item: int = Field(ge=0)
    status: Literal["pending", "active", "done", "blocked"] | None = None
    percent: int | None = Field(default=None, ge=0, le=100, strict=True)
    detail: str | None = Field(default=None, max_length=MAX_ITEM_DETAIL)

    @model_validator(mode="after")
    def _says_something(self) -> "ProgressItemPatch":
        if self.status is None and self.percent is None and self.detail is None:
            raise ValueError("a patch names at least one of status · percent · detail")
        return self


class UpdateMessageRequest(BaseModel):
    """story 5066 (K5c-2) — the body of an UPDATE of a card an agent already sent: the new blocks, as `blocks` OR as a form + values (`preset` + `values`) — exactly one of the two. Nothing else can be changed through it (not the words, not the room)."""

    model_config = ConfigDict(extra="forbid")
    blocks: list[dict] | None = None
    preset: str | None = None
    values: dict | None = None
    # story 5245 (AC3): move ONE line of a progress card without sending the card again — `patch` is read against the blocks stored on the message and the result goes through the SAME checks as a whole new card
    patch: list[ProgressItemPatch] | None = Field(default=None, min_length=1, max_length=MAX_PROGRESS_ITEMS)
    # story 5241 — the MCP client puts its own key's context on EVERY PATCH body (api_client: project_id · org_id · created_by), so `sprintable_update_chat_message` answered 422 «Extra inputs are not permitted» on EVERY call
    # (the same hole story 5034 closed on `ShowCardRequest`). Accepted here only so that call is not a 422 — never read, never stored: who the agent is and which org / room it works in come from its key and the route,
    # not from the body. Any OTHER extra word is still refused.
    project_id: str | None = Field(default=None, exclude=True)
    org_id: str | None = Field(default=None, exclude=True)
    created_by: str | None = Field(default=None, exclude=True)

    @field_validator("blocks", mode="before")
    @classmethod
    def _blocks_fit_the_vocabulary(cls, v: object) -> list[dict] | None:
        if v is None:
            return None
        from app.services.chat_blocks import InvalidBlocksError, normalize_blocks

        try:
            return normalize_blocks(v)
        except InvalidBlocksError as e:
            raise ValueError(str(e)) from e

    @model_validator(mode="after")
    def _exactly_one_way(self) -> "UpdateMessageRequest":
        if self.patch is not None:
            if self.blocks is not None or self.preset is not None or self.values is not None:
                raise ValueError("send `patch` alone — not with blocks, a preset or values")
            return self
        if self.preset is None:
            if self.values is not None:
                raise ValueError("values needs a preset (the form name)")
            if not self.blocks:
                raise ValueError("blocks, a preset with values, or a patch is required")
            return self
        if self.blocks:
            raise ValueError("send either blocks or a preset with values — not both")
        from app.services.chat_presets import InvalidPresetError, validate

        try:
            validate(self.preset, self.values)
        except InvalidPresetError as e:
            raise ValueError(str(e)) from e
        return self


_NO_MARKER = object()  # (the key `summary_filled` is not on the row at all — a message from before the marker existed)


def words_are_server_summary(words: str, marker: object, blocks: list) -> bool:
    """story 5101 — whose words stand on a message that carries blocks? `True` = the SERVER's summary of the blocks (the card says it all) · `False` = the agent's OWN words (they must be shown beside the card).
    ONE rule for the edit road (`update_message_blocks`) and the read payload (`_blocks_payload`) so they can never tell two different stories: the stored marker `summary_filled` when the row has one (`True` only for a real
    `True`; `False` or a stored null = the agent's words); a row from before the marker existed (the key is NOT there) is the server's words only when they equal the summary of its blocks, in either locale.
    `marker` = the KEYED read of the stored column by the caller — `meta.get("summary_filled", _NO_MARKER)` — never the whole column (the story 5032 ratchet: no road hands the whole `msg_metadata` on)."""
    from app.services.chat_blocks import summary_text

    return marker is True or (marker is _NO_MARKER and words in (summary_text(blocks, "ko"), summary_text(blocks, "en")))
_UPDATED_N_MAX = 999_999  # (the read serves `updated` only below 1_000_000 — the counter stops here)
_ISO_MOMENT = r"\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,6})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)"  # (a moment with a time AND a zone, every part in its range — never a bare date, never `T24:00`; `fromisoformat` then judges the calendar day)


def _answered_block_indexes(answers: object) -> list[int] | None:
    """the block numbers a person has already answered (`msg_metadata.block_answers`, story 5062 K2: keyed by block NUMBER), or None when the stored value is not a shape we understand — which is read as «cannot be sure»: the caller then refuses to change the message."""
    if answers is None:
        return []
    if not isinstance(answers, dict):
        return None
    out: list[int] = []
    for key in answers:
        try:
            out.append(int(key))
        except (TypeError, ValueError):
            return None
    return out


def _apply_progress_patch(old_blocks: list[dict], patch: list[ProgressItemPatch]) -> list[dict]:
    """story 5245 (AC3) — the stored blocks with the patched items changed, ready to go through the SAME checks as a whole new card (`_resolve_agent_blocks`). A copy: the stored blocks are never touched here.
    Only a `progress` block's item can be named; a number that is not there is a 422 naming it (nothing is guessed, nothing is skipped). `detail` empty clears the item's detail line. Applied in order, so two patches of one item: the last wins."""
    import copy

    out = copy.deepcopy(old_blocks)
    for n, one in enumerate(patch):
        if one.block >= len(out):
            raise HTTPException(status_code=422, detail=f"patch[{n}]: this card has {len(out)} block(s), there is no block {one.block}")
        block = out[one.block]
        if block.get("type") != "progress":
            raise HTTPException(status_code=422, detail=f"patch[{n}]: block {one.block} is a {block.get('type')} block — only a progress block has items to patch")
        items = block["items"]
        if one.item >= len(items):
            raise HTTPException(status_code=422, detail=f"patch[{n}]: block {one.block} has {len(items)} item(s), there is no item {one.item}")
        item = items[one.item]
        if one.status is not None:
            item["status"] = one.status
        if one.percent is not None:
            item["percent"] = one.percent
        if one.detail is not None:
            if one.detail.strip():
                item["detail"] = one.detail
            else:
                item.pop("detail", None)
    return out


@router.patch("/{conversation_id}/messages/{message_id}", status_code=200)
async def update_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    body: UpdateMessageRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """PATCH /api/v2/conversations/{id}/messages/{message_id} — story 5066 (K5c-2): update a card of blocks IN PLACE (a progress report that goes on · a PR that moves from CI to merge).

    - **who**: only the AGENT that sent the message (the read gate first — a person who left the room gets the same 403 as for a delete — then the owner check). A person, another agent: 403. The new blocks are an agent's words, checked by the
      SAME rules as a send (`_resolve_agent_blocks`: the closed vocabulary · the limits · every object checked against the sender's own rights · a form spread in the organisation's language, a refusal naming the value).
    - **one line only (story 5245 AC3)**: `patch` = [{block, item, status · percent · detail}] moves single lines of a PROGRESS card without sending it again — the stored card is read, only the named items change, and the result goes through the checks below exactly as a whole new card does (`blocks` · a form · `patch`: exactly one).
    - **what**: a message that carries blocks and is not deleted (404 for a deleted one · 422 for a message without blocks). The blocks are replaced WHOLE (and `preset`: the form's name when sent as a form, else none); the words are rewritten with the
      new blocks' summary only when they were the SERVER's summary (`summary_filled`, or the old summary's exact words) — an agent's own words are kept.
    - **answers stay true**: a person's answer is kept by the NUMBER of the block (`msg_metadata.block_answers`, story 5062). A block that has an answer must stay exactly where it is and exactly as it is — else 409 — so an answer can never land on another block or
      on an option nobody saw.
    - **counted atomically**: the row is locked, `msg_metadata.updated = {n, at}` goes up by one (the card says «updated · when · n-th»).
    - **no wake, no bell**: nothing but this row changes — no event, no notification, no delivery, no activity row; the room's PEOPLE hear `conversation.message_updated` (ids and moments only) and read the message again; agents are not woken.
    """
    room_project_id = await _authorize_message_read(conversation_id, db, auth, org_id)  # (the room's project — the scope a bare «#N» of the new words is read in, as in a send)
    member = await _resolve_room_member(auth, org_id, db, conversation_id)

    msg = (await db.execute(
        select(ConversationMessage).where(ConversationMessage.id == message_id, ConversationMessage.conversation_id == conversation_id).with_for_update()
    )).scalar_one_or_none()
    if msg is None:
        raise HTTPException(status_code=404, detail="Message not found")
    if msg.sender_id != member.id:
        raise HTTPException(status_code=403, detail="Not the message owner")
    if member.type != "agent":
        raise HTTPException(status_code=403, detail="Blocks are written by agents only")
    if msg.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Message not found")

    from app.services.chat_blocks import read_blocks, summary_text
    from app.services.org_locale import resolve_org_locale

    old_blocks = read_blocks((msg.msg_metadata or {}).get("blocks"))
    if old_blocks is None:
        raise HTTPException(status_code=422, detail="This message carries no blocks to update")
    locale = await resolve_org_locale(db, org_id)
    _degraded: list[str] = []
    if body.patch is not None:  # story 5245 (AC3): the new card = the stored one with the named items changed — then exactly the checks of a whole new card (vocabulary · limits · refs the SENDER may see)
        new_blocks, _origin = await _resolve_agent_blocks(db, org_id=org_id, sender=member, blocks=_apply_progress_patch(old_blocks, body.patch), preset=None, values=None, locale=locale, degraded=_degraded)
    else:
        new_blocks, _origin = await _resolve_agent_blocks(db, org_id=org_id, sender=member, blocks=body.blocks, preset=body.preset, values=body.values, locale=locale, degraded=_degraded)

    answered = _answered_block_indexes((msg.msg_metadata or {}).get("block_answers"))
    if answered is None or any(i < 0 or i >= len(old_blocks) or i >= len(new_blocks) or new_blocks[i] != old_blocks[i] for i in answered):
        raise HTTPException(status_code=409, detail="A block that has been answered must stay where it is, exactly as it is")

    old_words = msg.content or ""
    server_words = words_are_server_summary(old_words, (msg.msg_metadata or {}).get("summary_filled", _NO_MARKER), old_blocks)  # (an agent's own words carry `False` · a stored null is no marker either: neither is ever mistaken for the summary)
    prev = (msg.msg_metadata or {}).get("updated")
    prev_n = prev.get("n") if isinstance(prev, dict) else None
    n = min((prev_n if isinstance(prev_n, int) and not isinstance(prev_n, bool) and 0 <= prev_n < 1_000_000 else 0) + 1, _UPDATED_N_MAX)  # (stops at the largest number the read serves — it never wraps back to 1)
    updated_at = datetime.now(timezone.utc).isoformat()

    # the words (when they are the server's summary) are rewritten from the new blocks — and a message's REFERENCES are read off its words (`entity:` tokens: a head or a first text block may carry one), so what the words point
    # at is settled again in the same transaction: the same bare «#N» promotion a send does, then a FULL reconcile (`known_new` is off on a road that edits: a reference the new words no longer carry is deleted, never left
    # behind), then the object shown under the words (5059) is chosen again from what now stands. The agent's own words are not touched — the reconcile still runs (it only confirms what is there; `origin` is kept).
    from app.services.mention_parser import auto_story_ids_of_chat_message, extract_chat_entity_mentions, fetch_stored_references, reconcile_chat_mentions
    from app.services.reference_registry import WRITE_TARGET_TYPES_WITH_TARGET_ONLY

    new_words = summary_text(new_blocks, locale) if server_words else old_words
    auto_ids: set[uuid.UUID] = set()
    if server_words:
        explicit_before = {eid for etype, eid in extract_chat_entity_mentions(new_words) if etype == "story"}
        if room_project_id is not None:  # (a room without a project has no number space: nothing is promoted — as in a send)
            from app.services.story_ref_promoter import promote_bare_story_refs

            new_words, auto_ids = await promote_bare_story_refs(db, org_id=org_id, project_id=room_project_id, content=new_words)
        auto_ids -= explicit_before
    else:  # (the words stay: a story the SEND promoted from a bare number stays 'auto', not turned 'explicit' by this update)
        auto_ids = await auto_story_ids_of_chat_message(db, org_id=org_id, message_id=msg.id)
    from app.services.story_ref_promoter import linked_pr_url_story_ids

    try:
        async with db.begin_nested():  # (reads only — a savepoint, so a failed read cannot poison the update's own transaction)
            pr_story_ids = tuple(await linked_pr_url_story_ids(db, org_id=org_id, content=new_words, sender_id=msg.sender_id))
    except Exception:  # noqa: BLE001 — best effort, as in a send
        logger.warning("pr address story read failed on update (non-blocking) message=%s", msg.id, exc_info=True)
        pr_story_ids = ()
    # story 5068: the stories of the GitHub PR addresses stay references of the message (the address itself is never rewritten)
    await reconcile_chat_mentions(
        db, org_id=org_id, message_id=msg.id, content=new_words, created_by=msg.sender_id,
        auto_story_ids=frozenset(auto_ids), target_types=WRITE_TARGET_TYPES_WITH_TARGET_ONLY, extra_story_ids=pr_story_ids,
    )
    unfurl_write: dict = {}
    if server_words:
        stored_refs = (await fetch_stored_references(db, org_id=org_id, source_type="chat_message", source_ids=[msg.id])).get(msg.id, [])
        unfurl = None
        if stored_refs:
            try:
                from app.services.chat_card import choose_unfurl

                async with db.begin_nested():  # (reads only — a failed choice leaves the card without an object, never fails the update)
                    unfurl = await choose_unfurl(db, org_id=org_id, sender=member, content=new_words, resolved_refs=stored_refs, auto_story_ids=frozenset(auto_ids), extra_story_ids=pr_story_ids)
            except Exception:  # noqa: BLE001 — best effort, as in a send
                logger.warning("unfurl choice failed on update (non-blocking) message=%s", msg.id, exc_info=True)
        unfurl_write = {"unfurl": unfurl}
    msg.msg_metadata = {**(msg.msg_metadata or {}), "blocks": new_blocks, "preset": body.preset, "updated": {"n": n, "at": updated_at}, **({"summary_filled": True, **unfurl_write} if server_words else {})}
    if server_words:
        msg.content = new_words
    await db.commit()
    await _announce_message_updated(db, org_id=org_id, conversation_id=conversation_id, message_id=msg.id, sender_id=msg.sender_id, thread_id=msg.thread_id, created_at=msg.created_at, updated_at=updated_at)
    out: dict = {"id": str(msg.id), "blocks": new_blocks, "preset": body.preset, "content": msg.content, "updated": {"n": n, "at": updated_at}, "words_are_summary": server_words}  # (story 5101: the same flag every other read of the card carries — a consumer that takes this answer as the message must not lose the agent's own words)
    if _degraded:  # story 5064 K4: the organisation's form could not be spread — the card is now words; the sender hears why
        out["preset_degraded"] = {"reason": _degraded[0]}
    return out


@router.get("/{conversation_id}/messages/{message_id}/replies")
async def list_message_replies(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    limit: int = Query(default=30, le=200),
    before: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """GET /api/v2/conversations/{id}/messages/{message_id}/replies — 이 메시지의 리플 목록.

    story 3cf50d90: list_messages의 `?thread_id=` 파라미터와 동형 필터(discoverability용 전용
    서브리소스 — 호출자가 thread_id 쿼리파라미터의 존재를 몰라도 원문 리플 왕복이 가능하도록).

    story #2428: list_messages와 동형 결함(단독 created_at cursor, 동률 시 페이지 경계
    누락/중복) — (created_at, id) 복합 cursor로 이관. 순수 리팩터 아님, 기존 cursor 무효화.
    """
    await _authorize_message_read(conversation_id, db, auth, org_id)

    stmt = (
        select(ConversationMessage)
        .where(
            ConversationMessage.conversation_id == conversation_id,
            ConversationMessage.thread_id == message_id,
        )
        .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc())
        .limit(limit + 1)
    )
    if before:
        before_dt, before_id = decode_cursor(before)
        stmt = stmt.where(tuple_(ConversationMessage.created_at, ConversationMessage.id) < tuple_(before_dt, before_id))

    rows = (await db.execute(stmt)).scalars().all()
    page, has_more, next_cursor = assemble_page(rows, limit, lambda m: (m.created_at, m.id))
    msgs = list(reversed(page))

    sender_ids = {m.sender_id for m in msgs if m.sender_id}
    member_map = await lookup_members_by_ids(sender_ids, db, org_id=org_id)   # story #4868: org_id narrows the reserved-publisher fallback
    # story #3106 — list_messages와 동형(위 참고).
    runtime_type_map = await _lookup_sender_runtime_types(sender_ids, db)
    # story #2263 AC6: list_messages와 동형 — 페이지 전체 쿼리 1회(N+1 방지).
    from app.services.mention_parser import fetch_stored_references
    refs_by_msg = await fetch_stored_references(
        db, org_id=org_id, source_type="chat_message", source_ids=[m.id for m in msgs],
    )
    blocked_sender_ids, viewer_member_id = await _viewer_blocked_sender_ids(auth, org_id, db)

    data = [
        _msg_payload(
            m, member_map.get(m.sender_id), references=refs_by_msg.get(m.id, []),
            blocked_sender_ids=blocked_sender_ids,
            sender_runtime_type=runtime_type_map.get(m.sender_id) if m.sender_id else None,
            viewer_member_id=viewer_member_id,
        )
        for m in msgs
    ]

    return {"data": data, "meta": {"next_cursor": next_cursor, "has_more": has_more}}


@router.get("/{conversation_id}/working")
async def list_working_members(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
) -> dict:
    """1aeecdde P2: GET /api/v2/conversations/{id}/working — 지금 답장 생성 중인 member 목록.

    presence(online) 와 **별도 축**(working/typing). FE 는 이 결과로 "...is typing"/working dot 을
    online dot 과 분리 표시(AC2). ephemeral·TTL 기반(미reply 시 자동 소멸). participant 만 조회 가능.
    응답: {"data": [{"member_id", "state", "updated_at"}]}.
    """
    await _gateway_scope.room_in_scope(db, auth, conversation_id, org_id)   # story 5216 S4b: a room of another project is no room to a gateway session
    from app.services.conversation_auth import conversation_project

    if not (await conversation_project(db, conversation_id, org_id))[0]:
        raise HTTPException(status_code=404, detail="Conversation not found")

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)
    participant = (await db.execute(
        select(ConversationParticipant.id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == sender.id,
        )
    )).scalar_one_or_none()
    if participant is None:
        raise HTTPException(status_code=403, detail="Not a participant")
    from app.services.conversation_auth import members_holding_rooms_channel_project   # story #5032 (C2): a seat that outlived its project access sees nothing of a channel

    if sender.id not in await members_holding_rooms_channel_project(db, conversation_id, org_id, {sender.id}):
        raise HTTPException(status_code=403, detail="Not a participant")

    # 본인은 제외 — 내가 typing 중인 건 내 UI에 안 띄움(memo presence.py 동형).
    items = [
        e for e in await chat_presence.list_working(str(conversation_id))
        if e["member_id"] != str(sender.id)
    ]
    # story 5046 (C13): per working agent — does a HOST run it? (the web draws the «지금 끼어들기 / 끝나고 이어서» choice only for those). One helper, the same answer the SSE event carries.
    from app.services.agent_push_reach import with_host_run

    return {"data": await with_host_run(db, items, conversation_id)}


@router.patch("/{conversation_id}/mute")
async def set_conversation_mute(
    conversation_id: uuid.UUID,
    body: MuteRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """PATCH /api/v2/conversations/{id}/mute — per-대화 알림 mute/unmute (270c87e6).

    caller의 participant 행에 muted_at set(mute)/null(unmute). 참여자 지위·가시성·메시지 수신은
    불변 — 알림 노출만 억제(mute가 발화 carve-out보다 우선). 비참여자는 403.
    """
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)
    participant = (await db.execute(
        select(ConversationParticipant).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == sender.id,
        )
    )).scalar_one_or_none()
    if participant is None:
        raise HTTPException(status_code=403, detail="Not a participant")
    await _refuse_stale_channel_seat(db, conv, sender.id)

    participant.muted_at = datetime.now(timezone.utc) if body.muted else None
    await db.commit()
    return {"conversation_id": str(conversation_id), "muted": body.muted}


@router.post("/{conversation_id}/read", dependencies=[Depends(gateway_commit_guard)])   # story 5216 S5
async def mark_conversation_read(
    conversation_id: uuid.UUID,
    body: MarkReadRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
) -> dict:
    """POST /api/v2/conversations/{id}/read — read state 서버 truth 갱신(멱등·GREATEST 래칫).

    story #1976(E-CHAT-REALTIME 트랙A, doc chat-realtime-track-a-read-state-design §3):
    up_to 지정 시 그 시각으로 SET(FE가 실 렌더된 마지막 메시지 timestamp 전달 — 권장 경로,
    §4-3 레이스 방지). up_to 생략 시 서버 now() 사용 — "전체 읽음"(mark-all-read) 명시 액션
    전용 의도(§3-2/§3-4). GREATEST(last_read_at, up_to) 원자 UPDATE로 역행 방지(여러 번
    호출해도 안전 — 오래된 up_to가 늦게 도착해도 무해). 비참여자는 403(읽음 상태는 본인 것만
    의미 있음 — admin-bypass 없음).
    """
    await _gateway_scope.room_in_scope(db, auth, conversation_id, org_id)   # story 5216 S4b: a room of another project is no room to a gateway session
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)
    await _refuse_stale_channel_seat(db, conv, sender.id)
    up_to = body.up_to or datetime.now(timezone.utc)

    result = await db.execute(_mark_read_update_stmt(conversation_id, sender.id, up_to))
    new_last_read_at = result.scalar_one_or_none()
    if new_last_read_at is None:
        raise HTTPException(status_code=403, detail="Not a participant")

    # story #2686(축D): 채팅 read → 그 대화 소속 event-notification(벨/인박스) read_at 동기.
    # SAVEPOINT 격리(feedback_savepoint_failopen_session_poison 동형) — 이 동기 실패가
    # read-state 갱신(위 UPDATE) 자체를 막으면 안 된다. up_to=new_last_read_at(GREATEST
    # 래칫 후 값)로 넘겨 미래 메시지 알림까지 앞당겨 읽는 과잉살상을 막는다.
    try:
        async with db.begin_nested():
            from app.routers.event_notifications import sync_notification_read_on_chat_read
            await sync_notification_read_on_chat_read(
                db, org_id, conversation_id, sender.id, new_last_read_at,
            )
    except Exception:
        logger.warning(
            "채팅 read → notification read_at 동기 실패 conversation=%s member=%s",
            conversation_id, sender.id, exc_info=True,
        )

    await db.commit()

    # 재계산(가정 아님 — up_to가 최신 메시지보다 과거인 엣지케이스에서 0이 아닐 수 있음, §3-3).
    unread_count = (await db.execute(
        _unread_count_stmt(conversation_id, sender.id, new_last_read_at)
    )).scalar_one()

    sse_payload = {
        "event_type": "conversation.read",
        "conversation_id": str(conversation_id),
        "member_id": str(sender.id),
        "last_read_at": new_last_read_at.isoformat(),
        "unread_count": unread_count,
    }
    # 본인의 타 커넥션에만 전파(read-receipt=상대방 노출은 스코프 아웃, §5-1 PO 확定).
    # _push_to_agent가 member_id의 모든 열린 탭/기기 큐에 자동 팬아웃(trust_pipeline.py 선례
    # 동형 패턴, §1-3/§5-2) — Event DB row 미생성(순수 transient push, org 브로드캐스트 아님).
    _push_to_agent(str(sender.id), sse_payload)

    return {
        "conversation_id": str(conversation_id),
        "member_id": str(sender.id),
        "last_read_at": new_last_read_at.isoformat(),
        "unread_count": unread_count,
    }


@router.post("/{conversation_id}/circuit-breaker/release")
async def release_circuit_breaker_endpoint(
    conversation_id: uuid.UUID,
    body: CircuitBreakerReleaseRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """POST /api/v2/conversations/{id}/circuit-breaker/release — story #2630 수동 해제.

    무감독 연쇄 알림(conversation.circuit_breaker_opened)의 «차단 해제» 액션이 이 엔드포인트를
    친다. **human org owner/admin 전용**(gates.py transition_gate_endpoint의 93fc7aeb 선례와
    동형 이유 — 서킷 open 대화는 정의상 human-less라 참가자 기반 authz가 성립 안 하고, 무엇보다
    "agent가 자기 서킷을 스스로 풀 수 있으면 안전망 자체가 무의미"하다). `is_org_owner_or_admin`
    은 human 전용을 명시 강제(agent auth는 애초에 매치 불가 — 함수 자체 불변식).

    멱등: 이미 닫혀 있으면(중복 클릭·레이스) 200 + released=false로 응답, 에러 아님.
    """
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    # story #4631 (Kadir 5016): an active owner/admin only — a deactivated one releases nothing (the #4624 rule); the conversation
    # read's can_release asks the same question, so the band's button and this route never disagree
    from app.services.chain_escalation import may_release_circuit_breaker

    if not await may_release_circuit_breaker(db, user_id=uuid.UUID(auth.user_id), org_id=org_id):
        raise HTTPException(
            status_code=403,
            detail="서킷브레이커 해제는 org owner/admin만 가능합니다.",
        )

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)

    from app.services.chain_escalation import release_circuit_breaker

    released = await release_circuit_breaker(
        db, conversation_id=conversation_id, released_by=sender.id, reason=body.reason,
    )
    await db.commit()
    return {"conversation_id": str(conversation_id), "released": released}


@router.post("/{conversation_id}/participants", status_code=201)
async def add_participant(
    conversation_id: uuid.UUID,
    body: AddParticipantRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """POST /api/v2/conversations/{id}/participants — 참여자 추가."""
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)

    # 요청자 참여 여부 확인
    is_participant = (await db.execute(
        select(ConversationParticipant.id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == sender.id,
        )
    )).scalar_one_or_none()
    if is_participant is None:
        raise HTTPException(status_code=403, detail="Not a participant")
    await _refuse_stale_channel_seat(db, conv, sender.id)

    # 추가 대상 멤버가 같은 org인지 확인
    # E-MEMBER-SSOT Phase 0: grant-only 휴먼(org_member)도 참가자로 추가 허용
    target = await resolve_member_identity(body.member_id, org_id, db)
    if target is None:
        raise HTTPException(status_code=404, detail="Member not found")

    # story #4846 (AC14): an agent reads a room WITH a project only while it has that project (AC12) — seating one that has not would hand it every message of a room it cannot
    # read (the delivery cuts it off too, for a seat taken before this rule or a project taken away later; the mention's admission asks the same question).
    from app.services.conversation_auth import agent_project_valid_for_room

    if not await agent_project_valid_for_room(
        db, caller_is_agent=getattr(target, "type", None) == "agent", caller_id=body.member_id, conv_project_id=conv.project_id, org_id=org_id,
    ):
        raise HTTPException(status_code=403, detail="Agent has no access to this room's project")
    # story #5032 (C2): a project's channel is for whoever holds the project — a person with no access to it is not put in it by a participant (an agent is asked above as in any room; here both are)
    if conv.is_project_channel is True:
        from app.services.conversation_auth import members_holding_channel_project

        if body.member_id not in await members_holding_channel_project(
            db, is_project_channel=True, project_id=conv.project_id, org_id=org_id, member_ids={body.member_id},
        ):
            raise HTTPException(status_code=403, detail="No access to this channel's project")

    # E-MSG-POLICY S1: 참가자 추가도 동일 정책 게이트 (back-door 차단).
    # 기존 참가자 ∪ 신규 대상으로 각 에이전트 정책 재검증 (list 모드 비허용 휴먼 추가 시 403 등).
    _existing_ids = (await db.execute(
        select(ConversationParticipant.member_id)
        .where(ConversationParticipant.conversation_id == conversation_id)
    )).scalars().all()
    await _enforce_agent_creator_policy(sender, list(set(_existing_ids) | {body.member_id}), db)

    # DM → 기존 DM 유지, 기존 참여자 + 신규 참여자로 그룹 conversation fork
    if conv.type == "dm":
        existing_member_ids = (await db.execute(
            select(ConversationParticipant.member_id)
            .where(ConversationParticipant.conversation_id == conversation_id)
        )).scalars().all()

        new_conv = Conversation(
            project_id=conv.project_id,
            org_id=org_id,
            type="group",
            created_by=sender.id,
        )
        db.add(new_conv)
        await db.flush()

        all_member_ids = set(existing_member_ids) | {body.member_id}
        for mid in all_member_ids:
            db.add(ConversationParticipant(conversation_id=new_conv.id, member_id=mid))

        await db.commit()
        await db.refresh(new_conv)
        return {
            "conversation_id": str(new_conv.id),
            "member_id": str(body.member_id),
            "name": target.name,
            "avatar_url": target.avatar_url,
            "forked": True,
        }

    # group → 기존 conversation에 직접 추가
    try:
        db.add(ConversationParticipant(conversation_id=conversation_id, member_id=body.member_id))
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="Already a participant")

    return {
        "conversation_id": str(conversation_id),
        "member_id": str(body.member_id),
        "name": target.name,
        "avatar_url": target.avatar_url,
        "forked": False,
    }


@router.post("/{conversation_id}/messages", status_code=201, dependencies=[Depends(gateway_commit_guard)])   # story 5216 S5: a gateway session's commit asks its line again
async def send_message(
    conversation_id: uuid.UUID,
    body: HttpSendMessageRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5216 S4b: a route a gateway session may call says so
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
    response: Response = None,  # type: ignore[assignment]  # injected by FastAPI; LAST and optional so a direct call of this function (tests) is unchanged
) -> dict:
    """POST /api/v2/conversations/{id}/messages — 전송 + SSE dispatch."""
    # story 5216 S4b: a gateway session writes into the bound project's rooms only, tags only that project's story / doc, and always says its `client_nonce` (a retry makes no second message)
    await _gateway_scope.room_in_scope(db, auth, conversation_id, org_id)
    _gateway_scope.require_client_nonce(auth, body.client_nonce)
    _gateway_scope.refuse_server_command(auth, body.content)
    await _gateway_scope.files_in_room(db, auth, conversation_id, org_id, body.attachments)
    await _gateway_scope.links_in_scope(db, auth, org_id, body.content)
    await _gateway_scope.mentions_in_room(db, auth, conversation_id, org_id, body.mentioned_ids)
    _gateway_scope.refuse_activation_fields(auth, audience=body.audience, message_kind=body.message_kind, expects_response=body.expects_response)
    await _gateway_scope.thread_in_room(db, auth, conversation_id, body.thread_id)
    await _gateway_scope.work_item_in_scope(db, auth, org_id, body.work_item)
    out = await send_message_core(conversation_id, body, background_tasks, db=db, auth=auth, org_id=org_id)
    if isinstance(out, SendReplay) and response is not None:
        response.status_code = 200  # story 5043: the SAME message answered again (nothing new was made) — not a «created»
    return out


class ShowCardRequest(BaseModel):
    """story 5034 (C4 step 4): the body of «show a card in chat» — an agent names a kind and a reference, nothing else of the card (its looks, its title, the viewer's words are the web's and the viewer's own)."""

    model_config = ConfigDict(extra="forbid")

    kind: str
    ref: str
    note: str | None = Field(default=None, max_length=200, description="One short sentence to go with the card (optional).")
    # The MCP client puts its own key's context on EVERY POST body (api_client: project_id · org_id · created_by). They are accepted here only so that call is not a 422 — they are never read: who the
    # agent is, which org and which project it may look at come from its key, not from the body. Any OTHER extra word is still refused.
    project_id: str | None = Field(default=None, exclude=True)
    org_id: str | None = Field(default=None, exclude=True)
    created_by: str | None = Field(default=None, exclude=True)


_SHOW_CARD_NOT_FOUND = "Target not found"


async def _run_background_tasks_quietly(background_tasks: BackgroundTasks) -> None:
    """Run what the message road queued for after the response (live delivery · «agent replied» marks) NOW — an exception answer drops them. A task that fails is logged and the next one still runs: the agent's
    answer must stay the one 404 (never a 500 that tells it something went wrong around its refused card), and the tasks are run once (the list is emptied)."""
    tasks = list(background_tasks.tasks)
    background_tasks.tasks.clear()
    for task in tasks:
        try:
            await task()
        except Exception:  # noqa: BLE001 — logged below; the refusal answer does not depend on it
            logger.warning("show_card: a background task of the refused card failed", exc_info=True)


@router.post("/{conversation_id}/card", status_code=201)
async def show_card(
    conversation_id: uuid.UUID,
    body: ShowCardRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """POST /api/v2/conversations/{id}/card — an AGENT asks to show an object (kind + reference) in this room as a card (story 5034, C4 step 4).

    The server — not the agent — decides what the card is: it writes `{kind, ref}` through the in-process message road (the public message route refuses a `card`). If the agent can see the object's project the card
    is posted as the agent's message (201). If it cannot — or the object does not exist, which is NOT told apart — a REFUSED card (`refused_for` = this agent) is posted instead, so each person in the room sees
    it by THEIR rights (the web: a viewer who can see the object is told which agents can; one who cannot sees «not found»), and the agent itself gets the same 404 «Target not found» either way (no list, no hint).
    Only an agent key may call this (a person shows a thing by writing its link)."""
    from app.services.chat_card import TOOL_KINDS, card_text, deploy_card_visible, normalize_card, resolver_kind
    from app.services.org_locale import resolve_org_locale
    from app.services.project_auth import has_project_access
    from app.services.reference_registry import PROJECT_ID_RESOLVERS

    if not (auth.claims.get("app_metadata") or {}).get("api_key_id"):
        raise HTTPException(status_code=403, detail="agents only")
    card = normalize_card({"kind": body.kind, "ref": body.ref})
    if card is None or card["kind"] not in TOOL_KINDS:
        raise HTTPException(status_code=422, detail="kind must be one of " + ", ".join(TOOL_KINDS) + " and ref a UUID")
    agent_id = uuid.UUID(auth.user_id)
    if card["kind"] == "deploy":
        # a person's placement in a project is not an object of ONE project: the card is allowed by the ROOM's project and the target being an agent of this organization (see deploy_card_visible)
        visible = await deploy_card_visible(db, org_id, agent_id, conversation_id, uuid.UUID(card["ref"]))
    else:
        pid = await PROJECT_ID_RESOLVERS[resolver_kind(card["kind"])](db, org_id, uuid.UUID(card["ref"]))
        visible = pid is not None and await has_project_access(db, agent_id, pid, org_id)
    posted = {**card} if visible else {**card, "refused_for": str(agent_id)}
    out = await send_message_core(
        conversation_id,
        SendMessageRequest(content=(body.note or "").strip() or card_text(card["kind"], refused=not visible, locale=await resolve_org_locale(db, org_id)), mentioned_ids=[], card=posted),
        background_tasks, db=db, auth=auth, org_id=org_id,
    )
    if not visible:
        # the refused card is posted (and committed by the message road) — its live delivery (an exception answer drops the response's background work) is run here; the agent's own answer is the one 404,
        # the same for «missing» and «not yours»
        await _run_background_tasks_quietly(background_tasks)
        raise HTTPException(status_code=404, detail=_SHOW_CARD_NOT_FOUND)
    return out


class DeliveryReportRequest(BaseModel):
    """story 5046 (C13): what an agent's host tells the server about HOW a chat message went into the agent — only the closed word; the TIME is the server's own clock (a host cannot back- or forward-date it)."""

    model_config = ConfigDict(extra="forbid")

    via: Literal["turn", "next_turn"]


@router.post("/{conversation_id}/messages/{message_id}/delivery", status_code=200)
async def report_message_delivery(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    body: DeliveryReportRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """POST /api/v2/conversations/{id}/messages/{mid}/delivery — an AGENT's host records how a chat message went into the agent's turn (story 5046, C13).

    Only the recipient itself may write its own line: the caller must be an agent key, and that agent must be a recipient of THIS message (it has the `conversation.message_created` event for it) — anything else
    (a person, another agent, a message of another room or organization, a missing message) is the same 404. The time is the server's clock; the first report of an agent for a message wins (a repeat answers with the
    stored line and changes nothing), so a host retry is safe and a later report cannot rewrite history. Stored at `msg_metadata['delivery_log'][agent_member_id]`; served on the message as `delivery_log`."""
    if not (auth.claims.get("app_metadata") or {}).get("api_key_id"):
        raise HTTPException(status_code=403, detail="agents only")
    agent_id = uuid.UUID(auth.user_id)
    from sqlalchemy import and_, text as _sql

    from app.services.project_auth import has_project_access

    # ONE read decides it all: the message, its room's project, and whether THIS agent has the event for it. A message that exists but is not this agent's costs the same single query as a missing one — nothing
    # further is looked at for a caller that is not a recipient, so the two cannot be told apart by timing either.
    found = (await db.execute(
        select(Conversation.project_id)
        .select_from(ConversationMessage)
        .join(Conversation, Conversation.id == ConversationMessage.conversation_id)
        .join(Event, and_(
            Event.source_entity_id == ConversationMessage.id, Event.recipient_id == agent_id, Event.org_id == org_id,
            Event.event_type == "conversation.message_created", Event.source_entity_type == "conversation_message",
        ))
        .where(ConversationMessage.id == message_id, ConversationMessage.conversation_id == conversation_id, Conversation.org_id == org_id, ConversationMessage.deleted_at.is_(None))
        .limit(1)
    )).first()
    # an agent that has lost the room's project is no longer a reader of the room (story 4846 AC12): it does not write on its messages either (defence in depth — it is not sent them in the first place)
    if found is None or (found[0] is not None and not await has_project_access(db, agent_id, found[0], org_id)):
        raise HTTPException(status_code=404, detail="Message not found")
    # ONE atomic statement: the agent's line is added only if it has none yet (the first report stays — two reports at once: the second waits for the row, re-checks, and changes nothing), and nothing else in the
    # message's metadata is rewritten (an approval or a card written at the same moment is not lost — no whole-document read-modify-write)
    now_iso = datetime.now(timezone.utc).isoformat()
    params = {"mid": message_id, "aid": str(agent_id), "via": body.via, "at": now_iso}
    # (a message sent without any metadata holds a JSON `null`, not an SQL NULL — `jsonb_set` cannot set a path in a scalar, so anything that is not an object is read as an empty one)
    doc = "(CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END)"
    log = "(CASE WHEN jsonb_typeof(metadata->'delivery_log') = 'object' THEN metadata->'delivery_log' ELSE '{}'::jsonb END)"
    await db.execute(_sql(
        f"UPDATE conversation_messages SET metadata = jsonb_set({doc}, '{{delivery_log}}', "
        f"{log} || jsonb_build_object(CAST(:aid AS text), jsonb_build_object('via', CAST(:via AS text), 'at', CAST(:at AS text))), true) "
        f"WHERE id = :mid AND deleted_at IS NULL AND NOT jsonb_exists({log}, CAST(:aid AS text))"  # (a message deleted since the decision query is a tombstone: nothing is written on it)
    ), params)
    stored = (await db.execute(_sql("SELECT metadata->'delivery_log'->CAST(:aid AS text) FROM conversation_messages WHERE id = :mid AND deleted_at IS NULL"), {"mid": message_id, "aid": str(agent_id)})).scalar_one_or_none()
    await db.commit()
    line = json.loads(stored) if isinstance(stored, str) else stored
    if not (isinstance(line, dict) and line.get("via") in DELIVERY_VIA and isinstance(line.get("at"), str)):
        raise HTTPException(status_code=404, detail="Message not found")  # (cannot happen after the statement above; never serve a line that does not fit the shape)
    return {"via": line["via"], "at": line["at"]}


class SendReplay(dict):
    """story 5043: the answer of a send whose (room · sender · `client_nonce`) already has its message — that message again (same id), nothing new made, no event sent a second time."""


_NONCE_PK = "pk_conversation_message_nonces"


def _is_nonce_conflict(exc: IntegrityError) -> bool:
    """story 5043: THIS primary key and nothing else — by the database's own structured answer (SQLSTATE 23505 and the constraint's exact name), never by a word in the message text."""
    orig = exc.orig
    cause = getattr(orig, "__cause__", None) or orig
    state = getattr(cause, "sqlstate", None) or getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    name = getattr(cause, "constraint_name", None) or getattr(orig, "constraint_name", None)
    return state == "23505" and name == _NONCE_PK


def _content_sha(content: str) -> str:
    return hashlib.sha256((content or "").encode("utf-8")).hexdigest()


def _request_sha(body: "SendMessageRequest") -> str:
    """story 5095 (B): the digest of a send AS IT CAME. For words alone it is `_content_sha` — the digest 5043 stored, unchanged. An agent's card (`blocks` · `preset` · `values`) is part of what the token stands for: the same token for another
    card (even with the same or empty words) is another message, refused — not answered with the first card."""
    card = {"blocks": body.blocks, "preset": body.preset, "values": body.values}
    if not any(card.values()):
        return _content_sha(body.content)
    return hashlib.sha256((_content_sha(body.content) + "\x00" + json.dumps(card, sort_keys=True, ensure_ascii=False, default=str)).encode("utf-8")).hexdigest()


async def _replay_of_nonce(db: AsyncSession, conversation_id: uuid.UUID, org_id: uuid.UUID, sender, nonce: str, request_sha: str | None = None) -> SendReplay | None:
    """story 5043: the message this sender already made in this room with this token, answered as the send's own answer (`data` as the first answer had it) — or None. The first call's side effects (events · notes · wake)
    happened once, with the first call; the second one only reads."""
    found = (await db.execute(
        select(ConversationMessage, ConversationMessageNonce.content_sha256)
        .join(ConversationMessageNonce, ConversationMessageNonce.message_id == ConversationMessage.id)
        .join(Conversation, Conversation.id == ConversationMessageNonce.conversation_id)
        .where(
            Conversation.org_id == org_id,
            ConversationMessageNonce.conversation_id == conversation_id,
            ConversationMessageNonce.sender_id == sender.id,
            ConversationMessageNonce.client_nonce == nonce,
        )
    )).first()
    if found is None:
        return None
    existing, first_sha = found
    if request_sha is not None and first_sha != request_sha:
        # the token of ONE send used for other words: not an answer to this call (a client that reuses a token for new words is wrong) — said, not answered with the first words as if they were these. By the digest of the words as they
        # CAME (the server may have rewritten them in the stored message), and also after the message was deleted
        raise HTTPException(status_code=409, detail="client_nonce was already used for another message")
    if existing.conversation_id != conversation_id:
        # the send was asked of a DM and forked a group: the message lives in the fork — the room's own seat rule applies to it (a person taken out of the fork is not handed its words through the DM)
        in_fork = (await db.execute(
            select(ConversationParticipant.id).where(ConversationParticipant.conversation_id == existing.conversation_id, ConversationParticipant.member_id == sender.id)
        )).scalar_one_or_none()
        if in_fork is None:
            raise HTTPException(status_code=403, detail="Not a participant")
    from app.services.mention_parser import fetch_stored_references

    refs = (await fetch_stored_references(db, org_id=org_id, source_type="chat_message", source_ids=[existing.id])).get(existing.id, [])
    out = SendReplay({"data": _msg_payload(existing, sender, references=refs)})
    if existing.conversation_id != conversation_id:
        # the send was asked of a DM and forked a group: the message lives in the fork, as the first answer said
        out["forked"] = True
        out["forked_conversation_id"] = str(existing.conversation_id)
    return out


async def _resolve_agent_blocks(
    db: AsyncSession, *, org_id: uuid.UUID, sender: Any, blocks: list[dict] | None, preset: str | None, values: dict | None, locale: str, degraded: list[str] | None = None,
) -> tuple[list[dict], list[str] | None]:
    """story 5061 (K1) · 5066 (K5/K5c) — the ONE place an AGENT's words «blocks» or «a form + values» become the blocks that are stored: the form is spread in the organisation's language (a refusal names the VALUE), and every object a block points at
    is checked against the SENDER's own rights (a refusal at a block position is reported as the value that made it when a form was sent). Used by the send path AND by an update (PATCH) — one rule, so the two can never drift apart.
    The caller has already refused a person (403): this is for agents only. HTTPException 422 on anything that does not fit."""
    from app.services.chat_blocks import InvalidBlocksError, assert_refs_visible

    origin: list[str] | None = None
    if preset:
        from app.services.chat_presets import InvalidPresetError, expand_with_origin

        # story 5064 (K4): `org.<name>` is the CALLER's organisation's own form — read from the database (this organisation's rows only: another organisation's name is simply not found), then spread by the SAME road as a built-in
        org_form = None
        org_presets = None
        if preset.startswith("org."):
            from app.services import org_chat_presets as ocp

            org_form = await ocp.get_form(db, org_id=org_id, called=preset)
            if org_form is not None:
                org_presets = {preset: ocp.row_to_preset(org_form)}
        try:
            blocks, origin = expand_with_origin(preset, values, locale, org_presets)
        except InvalidPresetError as e:
            reason = ocp.broken_reason(org_form.slots, org_form.blocks) if org_form is not None else None
            if reason is None:  # (the values do not fit — or the name is unknown: the sender is told, naming the value)
                raise HTTPException(status_code=422, detail=str(e)) from e
            # the FORM itself no longer spreads (the vocabulary moved under it): the card is still sent — as words — and the sender is told; the admin sees the form marked broken in the listing
            try:
                blocks = ocp.degraded_form_blocks(org_form, values)
            except InvalidPresetError as e2:
                raise HTTPException(status_code=422, detail=str(e2)) from e2
            origin = None
            if degraded is not None:
                degraded.append(reason)
    if not blocks:
        raise HTTPException(status_code=422, detail="blocks or a preset with values is required")
    try:
        await assert_refs_visible(db, org_id=org_id, sender=sender, blocks=blocks)
    except InvalidBlocksError as e:
        if origin and e.index is not None and e.index < len(origin):  # (the agent sent a form's values, not blocks — name the value)
            raise HTTPException(status_code=422, detail=f"values.{origin[e.index]}: {e.reason}") from e
        raise HTTPException(status_code=422, detail=str(e)) from e
    return blocks, origin


async def _lock_message_to_correct(
    db: AsyncSession, *, conversation_id: uuid.UUID, sender: object, message_id: uuid.UUID,
) -> ConversationMessage:
    """story 5066 (K5c-3) — the earlier message a new one says it CORRECTS, locked for the stamp. Only an AGENT corrects (403 for a person — as for blocks); the message must be the sender's OWN, in THIS room, not deleted: anything
    else (another sender's · another room's · deleted · never there) is ONE answer, 422 — nothing tells them apart, so the id of a message the sender may not touch cannot be probed. A message already corrected is 409 (correct the
    correction instead): one earlier message has one later version. The row lock makes two corrections of the same message at once end with exactly one winner."""
    if getattr(sender, "type", None) != "agent":
        raise HTTPException(status_code=403, detail="Corrections are made by agents only")
    row = (await db.execute(
        select(ConversationMessage).where(
            ConversationMessage.id == message_id,
            ConversationMessage.conversation_id == conversation_id,
            ConversationMessage.sender_id == sender.id,
            ConversationMessage.deleted_at.is_(None),
        ).with_for_update()
    )).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=422, detail="corrects: there is no message of yours in this room to correct")
    if (row.msg_metadata or {}).get("corrected_by") is not None:
        raise HTTPException(status_code=409, detail="That message has already been corrected — correct its correction instead")
    return row


def _with_send_memo(fn):
    """story 5120 — run the send with the answers it asks for twice kept for its length (`app.services.request_memo`); `functools.wraps` keeps the function's name · signature · source for readers (`inspect` follows `__wrapped__`)"""
    import functools

    @functools.wraps(fn)
    async def _wrapped(conversation_id, body, background_tasks, *, db, **kw):
        from app.services.request_memo import scope

        with scope(db):
            return await fn(conversation_id, body, background_tasks, db=db, **kw)

    return _wrapped


@_with_send_memo
async def send_message_core(
    conversation_id: uuid.UUID,
    body: SendMessageRequest,
    background_tasks: BackgroundTasks,
    *,
    db: AsyncSession,
    auth: AuthContext,
    org_id: uuid.UUID,
    after_commit: list[Callable[[], Any]] | None = None,
    as_system_publisher: bool = False,
) -> dict:
    """`send_message`(HTTP 엔드포인트)의 본체.

    story #4230 — `after_commit`을 넘기면 **호출자 트랜잭션에 참여**한다: 스스로 커밋하지 않고(flush만) 커밋 뒤에만 해야
    하는 일(SSE push · ws 브로드캐스트)을 그 목록에 넣어 돌려준다 — 호출자가 자기 커밋 뒤에 실행한다
    (`app.services.after_commit.schedule_after_commit`). 서버 훅(`publish_preset_event`)이 게이트 전이 한가운데서 이 함수를
    불러 전이 트랜잭션을 중간 커밋하던 결함의 뿌리 처방. 엔드포인트 경로(`after_commit=None`)는 예전과 같다(여기서 커밋 ·
    커밋 뒤 작업 즉시). background task 등록은 두 경로 모두 같다(실행 시점은 호출자 몫 — HTTP는 응답 뒤, 훅은 커밋 뒤).
    참여형은 서버 발신(에이전트) 메시지 전용이다 — 사람 발신은 커밋 뒤 `process_event` 훅이 세션을 쓰므로 받지 않는다."""
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)
    if after_commit is not None and sender.type != "agent":
        raise ValueError("send_message_core(after_commit=...) is for server-issued (agent) messages only")

    # story 5043 (C10): a send that comes again with the token of a message this sender already made in this room is that message — answered, not made twice (the first answer may have been lost on its way back). Only AFTER the room's
    # seat checks below — a person who has since lost the seat (left · removed · the project channel's access gone) is refused as before, not handed their old message.
    # story 5095 (B): an AGENT's send may carry the token too (the MCP makes one per call). The agent's replay stands at the SAME gates as a new message — the seat checks AND the circuit-breaker gate below (a replay placed before it
    # would walk around an open breaker): a person's replay is answered where it always was (the breaker is not a person's), an agent's right after the breaker gate, before anything is written or any side effect runs.
    replayable = bool(body.client_nonce) and after_commit is None
    replays_before_breaker = replayable and sender.type != "agent"
    request_sha = _request_sha(body)  # the words (and an agent's card) as the send CAME — the server rewrites a bare story number in `body.content` below
    requested_conversation_id = conversation_id  # (a DM send that forks a group changes `conversation_id` below; the token stays with the room it was asked of)

    # 참여자 검증
    participant = (await db.execute(
        select(ConversationParticipant.id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == sender.id,
        )
    )).scalar_one_or_none()
    # story #5032 (C2): a seat in a project's channel that outlived its project access (or whose project is gone) says nothing in it — the same rule the read asks
    if participant is not None and conv.is_project_channel is True and not as_system_publisher:
        from app.services.conversation_auth import members_holding_channel_project

        if sender.id not in await members_holding_channel_project(
            db, is_project_channel=True, project_id=conv.project_id, org_id=org_id, member_ids={sender.id},
        ):
            raise HTTPException(status_code=403, detail="Not a participant")
    if participant is not None and replays_before_breaker:
        replay = await _replay_of_nonce(db, requested_conversation_id, org_id, sender, body.client_nonce, request_sha)
        if replay is not None:
            return replay
    if participant is None and as_system_publisher:
        # story #4764 — the server's own event publisher posting into the assigner <-> assignee DM without joining it (the DM stays the
        # two of them). Only the server path can ask: `after_commit` is never set by an HTTP endpoint, and the sender must be the org's
        # system publisher member. Anything else asking for it is refused like any other non-participant.
        if after_commit is None or getattr(sender, "runtime_type", None) != "system-publisher":
            raise HTTPException(status_code=403, detail="Not a participant")
    elif participant is None:
        # 발화 403 해소(270c87e6): 프로젝트 접근권 휴먼이 그룹/스레드 대화에 발화하면 auto-join.
        # 접근권 = 그 방 프로젝트의 접근. story #4846: 방 안 호출자 해소가 조직 단위로 바뀌어(`_resolve_room_member`) 이 자리가 더는 project 접근을
        # 검증해 주지 않으므로 여기서 직접 묻는다 — 프로젝트가 없는 방은 «스스로 들어오는» 길이 없다(참가자만). 단 타인 간 1:1 DM은
        # 예외(비공개 보호·여전히 403)이고, 에이전트 인가(allowlist·creator 동석)는 불변(403 유지).
        from app.services.project_auth import has_project_access

        # (the 403 below says «you are not a participant» — the room is known to this organization member either way; it is not a project-access
        # denial, so the question is asked on its own line, not in the `if` that the 403-lint reads as one)
        may_join = (
            sender.type == "human" and conv.type != "dm" and conv.project_id is not None
            and await has_project_access(db, uuid.UUID(auth.user_id), conv.project_id, org_id)
        )
        if may_join:
            if replays_before_breaker:  # a person who may still join (project access) and sent this token before: that message, before anything is written
                replay = await _replay_of_nonce(db, requested_conversation_id, org_id, sender, body.client_nonce, request_sha)
                if replay is not None:
                    return replay
            db.add(ConversationParticipant(conversation_id=conversation_id, member_id=sender.id))
            await db.flush()
            from app.services.request_memo import forget_room_participants

            forget_room_participants(db, conversation_id)  # story 5120: the room just gained a participant — nothing kept about its rows stands
        else:
            raise HTTPException(status_code=403, detail="Not a participant")

    # story #2630: 서킷브레이커 발신 차단 — human-less 대화에서 폭주 에피소드가 열려 있으면
    # agent 발신을 여기서 막는다. 참가자 검증 다음(비참여자는 그 이유로 이미 403 — 참여자
    # 여부와 무관한 사실인 서킷 상태를 그보다 먼저 노출할 이유가 없다), 그 뒤의 실 side-effect
    # (working clear 등) 이전 — 막힌 시도가 부수 상태를 안 남기게. human 발신은 이 체크
    # 대상이 아니다(페드루 필수수정 2026-08-13): 서킷이 연 방에 사람이 들어와 개입하려는
    # 발화까지 막으면 안 된다 — 사람의 개입이 사태 수습의 정공 경로고, human 늦참여
    # 자동해제를 v1 밖으로 미룬 것과도 정합(사람이 말은 할 수 있으니 해제 버튼 누를 판단도
    # 대화 안에서 가능). breaker 행은 human-less 대화에서만 열리므로(open 호출부 조건) 이
    # 조회 결과가 있다는 것 자체가 "이 대화는 human-less"를 함의 — 별도 human 유무 쿼리 불요.
    if sender.type == "agent":
        from app.services.chain_escalation import get_open_circuit_breaker_id, release_if_quiet

        open_breaker_id = await get_open_circuit_breaker_id(db, conversation_id)
        # story #4631 (PO 고름 A): release_mode='auto'의 자동 해제는 여기서 — 차단 중엔 저장 뒤 평가가 돌지 않아 전엔 영영
        # 안 풀렸다. 조용해진 auto org의 차단이면 닫고 이 발신은 통과(manual · 조건 미달은 그대로 423).
        if open_breaker_id is not None and await release_if_quiet(db, org_id=org_id, conversation_id=conversation_id):
            open_breaker_id = None
        if open_breaker_id is not None:
            # story #3933 AC3 — 이 자리는 사람이 아니라 «차단된 에이전트 자신»이 읽는다
            # (MCP send_chat_message 호출자). `error` 키를 `code`로 바꿔 api_client.py::
            # _extract_error_message의 dict-detail 케이스({code,message})가 그대로
            # code+message로 뽑게 한다(새 파싱 분기 발명 0). 기존 문장은 이미 저자가
            # 「무슨 일」(message)과 「다음 행동」(hint)을 em-dash로 나눠 뒀던 것 그대로
            # 자른다 — 새 낱말 0.
            # code는 이 코드베이스의 지배적 관례(대문자+밑줄, `grep '"code": "[A-Z_]+"'`
            # 실측 — ADOPTION_REQUIRES_HUMAN류 수백 건)로 대문자화한다. 소문자
            # "circuit_breaker_open"이면 api_client.py::_split_code_message의 코드
            # 인식 정규식(`^[A-Z][A-Z0-9_]*: `)이 못 잡아 code가 안 뽑힌다 — 값 자체를
            # 새로 발명하는 게 아니라 이 레포 전체가 이미 쓰는 대소문자 관례로 맞추는 것.
            # story #4631 (Yuna «4631» §5): the words from the shared catalog in the org's language, and true to how this org's
            # block is released — the old hint promised a «자동 해소» a manual org never gives, and said nothing of sending again
            # (each retry is another refused turn). manual → wait for an organization admin · auto → about {n} quiet minutes.
            from app.services.chain_escalation import _get_org_config, auto_release_after_minutes
            from app.services.i18n_catalog import t
            from app.services.org_locale import resolve_org_locale

            _locale = await resolve_org_locale(db, org_id)
            _enabled, _window, _threshold, _mode, _release_mode = await _get_org_config(db, org_id)
            _quiet_minutes = auto_release_after_minutes(_window)
            _cb_hint = (
                t("conversation.agents_paused_hint_auto_one" if _quiet_minutes == 1 else "conversation.agents_paused_hint_auto",
                  _locale, n=_quiet_minutes)
                if _release_mode == "auto" else t("conversation.agents_paused_hint_manual", _locale)
            )
            raise HTTPException(
                status_code=423,
                detail={
                    "code": "CIRCUIT_BREAKER_OPEN",
                    "message": t("conversation.agents_paused_message", _locale),
                    "hint": _cb_hint,
                    "conversation_id": str(conversation_id),
                    "circuit_breaker_id": str(open_breaker_id),
                },
            )

    # story 5095 (B): an agent's send that comes again with the token of a message it already made here — answered with that message, AFTER the seat checks and the breaker gate above (an open breaker still refuses it: 423),
    # BEFORE the working-clear and every other side effect below (a replay only reads — the first call made the events, notes and wake once).
    if replayable and sender.type == "agent":
        replay = await _replay_of_nonce(db, requested_conversation_id, org_id, sender, body.client_nonce, request_sha)
        if replay is not None:
            return replay

    # 1aeecdde P2: sender 가 이 conversation 에 메시지를 보냄 = 답장 생성 종료 → working clear.
    # fork 분기(아래) 전 **원본 conversation_id** 기준 — working 은 그 conversation 에 set 됐다.
    # 휴먼 sender 면 set 된 적 없어 no-op(무해). agent reply 면 즉시 "...typing" 해제.
    #
    # story #2791(P0) 정정(2026-08-19, 페드루 판정) — system publisher(서버 자동발행 전용
    # 합성 발신자, runtime_type='system-publisher')는 이 블록을 건너뛴다. 우회가 아니라
    # 의미 정정: presence·working은 "이 구성원이 지금 활동 중"이라는 신호인데, system
    # 발신자는 애초에 presence 개념이 성립하지 않는 존재라 그걸 org 전체에 쏘는 것 자체가
    # 원래 틀렸다. 사람이 실제로 타이핑할 때만 타던 이 경로의 암묵 전제가, 도메인 전이마다
    # 대량으로 트리거되는 자동발행에서 처음 드러났다(재QA 중 story #2791의
    # test_e_ui_daegbyeon_9ef0f914_sse_bridge_realdb.py cross-project 하드게이트가 이
    # org-wide presence 방출과 우연히 충돌해 발각).
    if getattr(sender, "runtime_type", None) != "system-publisher":
        await chat_presence.clear_working(str(conversation_id), str(sender.id))
        # R2(da9d1781): working clear → conversation.working + presence SSE 발행(폴링 대체·best-effort).
        # story 5226: told after the commit — told here, it took a second connection of the request pool while this transaction holds one (4 posts at once stopped a pool of 4 for 30 s)
        from app.services.presence_events import announce_working_after_commit
        announce_working_after_commit(db, org_id, conversation_id)

    # cross-org 차단: mentioned_ids를 현재 org 소속 member로 일괄 필터링 (QA B1).
    # E-MEMBER-SSOT Phase 0: 저장·DM포크·group 멘션 발송 모든 경로에 org 필터를 한 번 적용.
    #   grant-only 휴먼(org_member) 멘션은 포함하고, cross-org UUID는 저장/발송 전에 제거.
    #   group conversation은 fork 분기가 없어 별도 필터가 누락돼 있던 것을 여기서 함께 막는.
    # story #4505: an old alias id resolves to the living member first (4500's recipient rule), then the org check — the
    # mention is stored and sent under the canonical id (원본 순서 보존 + 중복 제거)
    from app.services.member_resolver import org_mention_ids

    valid_mentioned_ids: list[uuid.UUID] = await org_mention_ids(body.mentioned_ids or [], org_id, db)

    # story #2646(2026-08-14, 은퇴): 본문 `@handle` 텍스트 파싱(story #2603 P0,
    # handle_mention_parser.py)을 여기서 mentioned_ids와 합집합하던 블록을 제거했다 —
    # dev 실측 0/1139(최근 @포함 메시지 3000건 스캔, 실 handle 매치 0건) vs 구조화
    # mentioned_ids 153건 실사용. 파서를 만든 원 사유(#2603: "MCP/API 발신엔 mentioned_ids
    # 필드가 없다")는 story #2618/#3043(같은 날 선착 랜드)이 MCP SendChatInput에
    # mentioned_ids를 배선하며 해소됐다 — 남는 존치 근거("handle을 노출하면 자유형식 LLM
    # 런타임이 자연 발화할 것")는 실측 뒷받침 0인 가정뿐이었다(PO 판정). 멘션 경로는 이제
    # 구조화 mentioned_ids 하나로 수렴한다. 재도입 필요 시 이 커밋을 되살리지 말고 독립
    # 조각으로 새로 설계할 것(PO 지시) — handle_mention_parser.py 전체·members.handle 채번
    # 호출부(agent_anchor_sync.py)도 같은 커밋에서 함께 제거됨.

    # story 5061 (K1): blocks are an AGENT's words (a person never writes them — 403); every object a block points at is checked against the SENDER's own rights (422 naming the block — never a card made of an object the
    # agent may not see); with no words of their own the message carries a summary of the blocks (head · first text · item count) — what an agent reading the room through MCP, a notification and an older web see.
    if body.blocks or body.preset:
        from app.services.chat_blocks import summary_text
        from app.services.org_locale import resolve_org_locale

        if sender.type != "agent":
            raise HTTPException(status_code=403, detail="Blocks are written by agents only")
        _blocks_locale = await resolve_org_locale(db, org_id)
        _degraded: list[str] = []
        body.blocks, body._preset_origin = await _resolve_agent_blocks(db, org_id=org_id, sender=sender, blocks=body.blocks, preset=body.preset, values=body.values, locale=_blocks_locale, degraded=_degraded)
        body._preset_degraded = _degraded[0] if _degraded else None
        if not (body.content or "").strip():
            body.content = summary_text(body.blocks, _blocks_locale)
            body._summary_filled = True

    # story #2629(P0의 @handle 파서와 동형 철학, 2026-08-14): 본문의 맨 스토리 번호(`#24`류)를
    # entity 임베드 토큰으로 서버가 저장 시점에 승격 — 에이전트가 임베드 문법을 배우든 말든
    # 흡수한다. @handle(`@word`)과 어휘상 안 겹쳐 위 블록과의 순서는 무관. body.content
    # 재대입 지점은 이 함수 전체에서 여기 하나뿐이라(아래 ConversationMessage 생성이 유일한
    # 소비처) 다른 호출부 변경 없이 자동 전파된다.
    # story #2679: 반환이 (content, auto_story_ids)로 바뀌었다 — 아래 insert_chat_mentions
    # 호출에 auto_story_ids를 그대로 넘겨 entity_references.origin(explicit vs auto)을
    # 가른다(promoter가 여기서 심은 토큰과 caller가 직접 타이핑한 브라켓 토큰은 파싱만으론
    # 구분이 안 되므로 별도 채널로 전달).
    from app.services.mention_parser import extract_chat_entity_mentions
    from app.services.story_ref_promoter import promote_bare_story_refs

    # story #2702 — 같은 메시지에 같은 story의 bare #N 과 명시 브라켓 멘션이 둘 다 있으면,
    # 승격(promote) 후엔 파싱만으로 "그 story_id가 애초에 명시로도 타이핑돼 있었다"는 걸 더는
    # 못 가른다(브라켓 토큰 모양이 같아져서). 그래서 승격 *전* 원문에서 명시 멘션을 먼저 뽑아
    # 두고, 그 id들을 auto_story_ids에서 빼 둔다 — insert_chat_mentions의 origin 판정
    # (`"auto" if eid in auto_story_ids else "explicit"`)이 자연히 explicit을 고르게 된다.
    _explicit_story_ids_before_promotion = {
        eid for etype, eid in extract_chat_entity_mentions(body.content or "") if etype == "story"
    }
    # story #4846: a bare story number («#123») is a number inside ONE project — a room without a project has none to read it in, so nothing is promoted.
    # story 5216 S4b: a gateway session's words are not promoted — a `repo#N` / `owner/repo#N` leads to a story of ANY project through the pull-request ledger
    if conv.project_id is not None and _gateway_scope.gateway_of(auth) is None:
        body.content, _auto_story_ids = await promote_bare_story_refs(
            db, org_id=org_id, project_id=conv.project_id, content=body.content or "",
        )
    else:
        _auto_story_ids = set()
    _auto_story_ids -= _explicit_story_ids_before_promotion

    # E-ACTIVATION S1(까디르 QA): audience 도 cross-org/삭제 id 차단 — mentioned_ids 와 동형 org 필터.
    # 안 하면 삭제·타조직 member_id 를 audience 에 넣어 «실 수신자 전원이 addressed=no» 메시지를 만들 수 있다.
    # 전량 필터돼 []가 되면 어댑터에서 `not audience`=True → all-addressed(현행)로 안전 degrade.
    if body.audience:
        _aud_ok = await filter_org_member_ids(set(body.audience), org_id, db)
        body.audience = [a for a in body.audience if a in _aud_ok]

    # CB-S2: DM + 비참여자 멘션 → 자동 그룹 conversation fork (AC1, AC2)
    fork_info: dict | None = None
    if conv.type == "dm" and valid_mentioned_ids:
        valid_member_ids = set(valid_mentioned_ids)

        current_participant_ids = set((await db.execute(
            select(ConversationParticipant.member_id)
            .where(ConversationParticipant.conversation_id == conversation_id)
        )).scalars().all())

        non_participants = [mid for mid in valid_member_ids if mid not in current_participant_ids]
        # story #4868 (AC6): only those the sender could add (the same gate as «add a participant» and as a group room's mention — `_may_seat_mentioned`) go into the new group. The others
        # stay outside the DM: if nobody goes in, there is no fork and the message stays in the DM; the mention below then gives them the bell without the words, as everywhere.
        if non_participants:
            from app.models.member import Member

            _agent_ids = set((await db.execute(
                select(Member.id).where(Member.id.in_(non_participants), Member.org_id == org_id, Member.type == "agent")
            )).scalars().all())
            _acc = set(current_participant_ids)
            _seat: list[uuid.UUID] = []
            for mid in _people_first(sorted(non_participants), _agent_ids):   # people first (the ids come from a set: sorted only to be repeatable)
                if await _may_seat_mentioned(db, conv, sender, _acc, mid, is_agent=mid in _agent_ids):
                    _acc.add(mid)
                    _seat.append(mid)
            non_participants = _seat
            valid_member_ids = set(_seat)
        if non_participants:
            fork_conv_id = uuid.uuid4()
            fork_conv = Conversation(
                id=fork_conv_id,
                project_id=conv.project_id,
                org_id=org_id,
                type="group",
                created_by=sender.id,
            )
            db.add(fork_conv)
            await db.flush()

            all_participant_ids = current_participant_ids | valid_member_ids
            for mid in all_participant_ids:
                db.add(ConversationParticipant(conversation_id=fork_conv_id, member_id=mid))

            fork_info = {"forked_conversation_id": str(fork_conv_id)}
            # 메시지를 fork된 group conversation에 저장
            conversation_id = fork_conv_id
            conv = fork_conv

    # story #4846 (AC9): a group room's mention of someone who is not in it — put them in if the sender could add them (the same gate as «add a participant»), else they keep
    # the mention and not the words (`withheld_mentions`: the delivery below sends them the bell only). A DM never reaches here with an outsider: the fork above made them one.
    withheld_mentions: set[uuid.UUID] = set()
    if valid_mentioned_ids and sender.id is not None:
        withheld_mentions = await _admit_mentioned_non_participants(db, conv, sender, valid_mentioned_ids)

    # thread_id 유효성 검증 — 같은 conversation의 top-level message만 허용
    root_msg: ConversationMessage | None = None
    if body.thread_id is not None:
        root_msg = (await db.execute(
            select(ConversationMessage).where(
                ConversationMessage.id == body.thread_id,
                ConversationMessage.conversation_id == conversation_id,
            )
        )).scalar_one_or_none()
        if root_msg is None:
            raise HTTPException(status_code=400, detail="Thread root not found in this conversation")
        if root_msg.thread_id is not None:
            raise HTTPException(status_code=400, detail="Cannot reply to a reply (single-level thread only)")

    # S8: 서버사이드 capacity 게이트(ee seam·SaaS only·OSS no-op) — asset commit 前 per-file+총량 enforce.
    # 직접 API 우회 불가(commit-time gate). 초과 시 402 PLAN_LIMIT_EXCEEDED.
    if settings.is_ee_enabled and body.attachments:
        from ee.plan_limits import check_storage_capacity  # type: ignore[import]
        await check_storage_capacity(db, org_id, [a.model_dump() for a in body.attachments])

    # E-MCP-OPT S5(#2): MCP JSON 업로드 엔드포인트가 개별 업로드마다 파일당 2MiB만 검사하고
    # 선언 한도(5개/6MiB 합계)를 강제 안 해 다회 호출로 우회 가능했다 — 이 메시지가 실제로
    # 참조하는 mcp-origin 첨부 부분집합에 한해 여기서 재검증(전체 attachments 가 아님 — FE 업로드
    # 첨부는 기존 100MB/10개 한도만 적용받는다·회귀0).
    if body.attachments:
        mcp_origin = [a for a in body.attachments if _is_mcp_upload_object_path(a.url)]
        mcp_total_bytes = sum(a.size for a in mcp_origin)
        if len(mcp_origin) > _MCP_MAX_ATTACHMENTS or mcp_total_bytes > _MCP_MAX_TOTAL_ATTACHMENT_BYTES:
            raise HTTPException(
                status_code=400,
                detail=mcp_attachment_upload.mcp_limit_exceeded_detail(
                    f"mcp attachments exceed declared limit "
                    f"(max {_MCP_MAX_ATTACHMENTS} files / {_MCP_MAX_TOTAL_ATTACHMENT_BYTES} bytes total)",
                    files=len(mcp_origin), total_bytes=mcp_total_bytes,
                ),
            )

    # story #2055 AC1: 이미지 첨부 픽셀 크기를 서버가 측정해 채운다 — client 제공 width/height는
    # asset_id와 동일하게 위조 가능하므로 신뢰하지 않고 항상 서버 측정값으로 덮어쓴다(server
    # authority). 저장 전 in-place로 채워서 이후 model_dump() 호출(메시지 저장·asset registry
    # 동기화 둘 다)이 자동으로 값을 반영하게 한다. best-effort(측정 실패해도 전송을 막지 않음).
    if body.attachments:
        from app.services.image_dimensions import measure_image_dimensions
        for a in body.attachments:
            a.width, a.height = await measure_image_dimensions(a.content_type, a.url) or (None, None)

    # story 5066 (K5c-3): a correction names an earlier message of the sender's own — checked and locked BEFORE anything of this send is written (a refusal leaves the room as it was); the few values the announce needs are
    # taken now (the row is expired by the commit)
    corrected_seen: tuple[uuid.UUID, uuid.UUID, uuid.UUID | None, datetime] | None = None
    corrected_row: ConversationMessage | None = None
    if body.corrects is not None:
        corrected_row = await _lock_message_to_correct(db, conversation_id=conversation_id, sender=sender, message_id=body.corrects)
        corrected_seen = (corrected_row.id, corrected_row.sender_id, corrected_row.thread_id, corrected_row.created_at)

    msg = ConversationMessage(
        conversation_id=conversation_id,
        sender_id=sender.id,
        content=body.content,
        mentioned_ids=valid_mentioned_ids,
        thread_id=body.thread_id,
        # E-FILE S1: 첨부 메타(URL+name+content_type+size)를 0093 attachments JSONB에 저장.
        # S7: client 제공 asset_id 는 strip(서버 권위·drift 방지·까심)·아래 sync url_map 으로만 역기입.
        attachments=[{**a.model_dump(), "asset_id": None} for a in body.attachments],
        # E-ACTIVATION S1: typed-activation(audience/kind/expects_response) → metadata(additive·마이그레이션 불요).
        # story #2637 AC 0-a: event_context → metadata['event'](additive, 둘 다 독립 namespace).
        msg_metadata=_combined_msg_metadata(body),
    )
    db.add(msg)

    # story 5043: the message is written FIRST (the guarded flush), the thread count after it — the count's UPDATE would flush the pending insert itself (autoflush) outside the guard
    try:
        await db.flush()
        if replayable:
            # the token's row names the message (and the room the send was ASKED of — a fork stores the message elsewhere): the primary key stands for ONE
            db.add(ConversationMessageNonce(conversation_id=requested_conversation_id, sender_id=sender.id, client_nonce=body.client_nonce, message_id=msg.id, content_sha256=request_sha))
            await db.flush()
    except IntegrityError as exc:
        # two sends of the SAME token at the same moment — the other one made the row first (the partial unique index stands for ONE). This call made nothing: its whole transaction is undone (a fork · a seat) and the answer is the
        # row that is there. Any other integrity error is not this one's to take.
        if not replayable or not _is_nonce_conflict(exc):
            raise
        # (this call passed every seat check above before it wrote anything; the rollback only takes ITS writes away)
        await db.rollback()
        sender = await _resolve_room_member(auth, org_id, db, conversation_id)
        again = await _replay_of_nonce(db, requested_conversation_id, org_id, sender, body.client_nonce, request_sha)
        if again is None:
            raise
        return again

    # reply인 경우 root message의 reply_count / last_reply_at 원자 업데이트
    if root_msg is not None:
        await _bump_thread_counters(db, body.thread_id)

    # story 5066 (K5c-3): the earlier message learns which message corrected it — in THIS transaction (the correction and the stamp stand together or not at all), merged onto the same row (the shape the metadata ratchet allows)
    corrected_stamp_at = datetime.now(timezone.utc).isoformat()
    if corrected_row is not None:
        corrected_row.msg_metadata = {**(corrected_row.msg_metadata or {}), "corrected_by": {"id": str(msg.id), "at": corrected_stamp_at}}

    # story #1993(E-KNOWLEDGE-LINK S1): org 지식 연결 레이어 — mentions 정규화 테이블 write-path.
    # insert-only(메시지 불변 전제 — 재조정 불필요). 기존 mentioned_ids(멤버 알림) 파이프라인과
    # 완전 별개 병행 경로(비접촉). **같은 트랜잭션**(try/except 로 삼키지 않음) — 파싱/insert 실패 시
    # 예외가 그대로 propagate 되어 메시지 전송 전체가 롤백된다(AC4 원자성 — 아래 best-effort 블록들과
    # 의도적으로 다른 격리 수준).
    from app.services.mention_parser import insert_chat_mentions
    # story #2889(S2h③, 페드루 확定 2026-08-21): gate/pull_request/member는 TARGET_ONLY_TYPES
    # (완전지원 ENTITY_RESOLVERS 아님)라 insert_chat_mentions의 기본 target_types(=ENTITY_
    # RESOLVERS만)엔 안 잡힌다 — "존재판정+멘션 자동감지"까지가 이 세 타입의 계약(reference_
    # registry.py 참고)이라 여기서 명시로 넓힌다. chat_message는 이 합집합에도 포함되지만
    # 여기선 실질적으로 안 쓰인다(자기 자신을 @멘션하는 토큰은 의미가 없음 — proof form의
    # 별도 경로로만 채팅 메시지를 인용한다). story #4141 — evidence.py write-path(게이트 핀)도
    # 같은 조합이 필요해져 `WRITE_TARGET_TYPES_WITH_TARGET_ONLY`로 합쳤다(literal 재타이핑 0).
    from app.services.reference_registry import WRITE_TARGET_TYPES_WITH_TARGET_ONLY
    # story 5068: a GitHub PR address in the words stays EXACTLY as written (the promoter no longer swaps it for the story's link) — the story its pull request is linked to (story 3652) is stored as a reference of the
    # message (origin 'auto') and, for an agent's words, shown as the card under them. No address → no read.
    from app.services.story_ref_promoter import linked_pr_url_story_ids

    try:
        async with db.begin_nested():  # (reads only — a savepoint, so a failed read cannot poison the send's own transaction)
            _pr_story_ids = tuple(await linked_pr_url_story_ids(db, org_id=org_id, content=msg.content or "", sender_id=sender.id))
    except Exception:  # noqa: BLE001 — best effort: the words are sent without the address's story
        logger.warning("pr address story read failed (non-blocking) message=%s", msg.id, exc_info=True)
        _pr_story_ids = ()
    mention_result = await insert_chat_mentions(
        db, org_id=org_id, message_id=msg.id, content=msg.content, created_by=sender.id,
        auto_story_ids=frozenset(_auto_story_ids),
        target_types=WRITE_TARGET_TYPES_WITH_TARGET_ONLY,
        extra_story_ids=_pr_story_ids,
    )

    # story #2889(S2h): #2263 AC6이 남긴 갭(SSE/POST 응답엔 읽기 경로의 references[] 키가
    # 없다 — 방금 보낸 메시지의 임베드가 즉시 리치로 안 뜬다)을 닫는다. 같은 트랜잭션·같은
    # 세션이라 위 insert_chat_mentions가 방금 쓴 행을 이 SELECT가 그대로 본다(SQLAlchemy
    # autoflush가 미flush 변경분도 이 쿼리 前에 flush한다 — 별도 flush 불요). 읽기 경로
    # (list_messages 등)와 정확히 같은 함수·같은 반환 shape 재사용(재구현 0).
    from app.services.mention_parser import fetch_stored_references
    msg_references = (
        await fetch_stored_references(db, org_id=org_id, source_type="chat_message", source_ids=[msg.id])
    ).get(msg.id, [])

    # story 5059 (A): an AGENT's words that point at an object are shown WITH it — the server chooses the object (the first reference it resolved that the agent itself may see), nobody has to ask for a card. Written next to
    # the words in the same transaction (the message is not yet serialized: the answer · the live frames · every later read carry it). Any failure of the CHOICE leaves the message as it was (no unfurl), never fails the send.
    # story 5082 (PO 12-01): the threshold of a «report» — two different objects in a room that has a PERSON in it, three in a room of agents only (read once; the hints below use the same)
    _report_min_objects = 3
    # story 5110 (PO 12-02): the same read also says whether the room has a PERSON — the three card hints (use choices · progress card · report card) are for rooms that have one; an unknown stays «yes» (a hint is advisory — a failed read must not take it from a person's room)
    _room_has_person = True
    if getattr(sender, "type", None) == "agent":
        try:
            async with db.begin_nested():  # (a read in a savepoint: a database error here must not leave the send's own transaction aborted)
                _room_has_person = await _conversation_has_human_participant(msg.conversation_id, db, org_id)
                if _room_has_person:
                    _report_min_objects = 2
        except Exception:  # noqa: BLE001 — the stricter threshold stays · the room stays «has a person»
            _room_has_person = True
            logger.warning("report threshold read failed message=%s", msg.id, exc_info=True)
    if body.event_context is None and msg_references and getattr(sender, "type", None) == "agent":
        try:
            from app.services.chat_agent_help import choose_under_refs
            from app.services.chat_card import choose_unfurl

            async with db.begin_nested():  # (reads only — a savepoint so that a failed read cannot poison the send's own transaction)
                # story 5063 (K3): words that point at TWO OR MORE objects GIVEN to this agent are shown as a progress card under them — the POINTERS only (kind · id): the title and the state are read for each viewer
                # when the screen draws it. Then no single `unfurl` (the card holds those objects).
                _under = await choose_under_refs(db, org_id=org_id, sender=sender, content=msg.content or "", resolved_refs=msg_references, min_objects=_report_min_objects) if not body.blocks and not getattr(body, "preset", None) else None
                _unfurl = None if _under is not None else await choose_unfurl(
                    db, org_id=org_id, sender=sender, content=msg.content or "", resolved_refs=msg_references, auto_story_ids=frozenset(_auto_story_ids), extra_story_ids=_pr_story_ids,
                )
            if _under is not None:
                msg.msg_metadata = {**(msg.msg_metadata or {}), "under_refs": _under}
            if _unfurl is not None:
                msg.msg_metadata = {**(msg.msg_metadata or {}), "unfurl": _unfurl}  # (the merge onto the SAME line — the shape the metadata ratchet of story 5032 allows)
        except Exception:  # noqa: BLE001 — best effort: the words are sent without the object
            logger.warning("unfurl choice failed (non-blocking) message=%s", msg.id, exc_info=True)

    # story #2747(2026-08-25, PO 판정) — 이 메시지가 draft 상태 doc을 mention했으면 작성자에게
    # 1회성 넛지(결재 상신 여부를 묻는다). msg_references가 이미 이 메시지의 stored doc
    # 참조를 갖고 있어(위) 재파싱 불요 — target_type=="doc"인 것만 실 Doc 행 조회.
    #
    # story d1f4afcb(2026-09-02, 담롱 그라운딩·PO 판정) — ①이 넛지는 **사람의 대화 맥락**
    # 전용이다. `body.event_context is not None`이면 이 메시지는 publish_registry_event가
    # 만든 시스템 판정 카드(예: preset.gate.verdict 반려 통지)다 — 그런 메시지가 우연히
    # draft doc을 참조해도(예: neutral_facts의 draft_doc_reference_token이 텍스트에 실려
    # auto-mention됨) 사람이 "논의"한 게 아니므로 넛지를 내지 않는다. 반려 통지와 같은 초에
    # 「결재 상신하시겠습니까?」가 나란히 도착해 실행자를 엉뚱한 경로(submit_for_approval)로
    # 유인하던 실사고(3바퀴 4바퀴 측정, conv 0b0e61eb)의 처방.
    _mentioned_doc_ids = (
        {uuid.UUID(r["target_id"]) for r in msg_references if r.get("target_type") == "doc"}
        if body.event_context is None
        else set()
    )
    if _mentioned_doc_ids and conv.project_id:
        try:
            from app.services.approval_delivery import maybe_nudge_draft_doc_shared_in_chat

            # story #3379 — 「기본 침묵」 판정(최근 편집·superseded)에 doc_updated_at·
            # superseded_by가 필요해 SELECT에 같이 얹는다(추가 쿼리 0, 기존 1회 SELECT 그대로).
            _docs = (await db.execute(
                select(
                    Doc.id, Doc.title, Doc.status, Doc.created_by, Doc.updated_at, Doc.superseded_by,
                ).where(
                    Doc.id.in_(_mentioned_doc_ids), Doc.org_id == org_id, Doc.deleted_at.is_(None),
                )
            )).all()
            for _doc_id, _doc_title, _doc_status, _doc_author_id, _doc_updated_at, _doc_superseded_by in _docs:
                await maybe_nudge_draft_doc_shared_in_chat(
                    db, org_id=org_id, project_id=conv.project_id,
                    doc_id=_doc_id, doc_title=_doc_title, doc_status=_doc_status,
                    doc_author_id=_doc_author_id, doc_updated_at=_doc_updated_at,
                    doc_superseded_by=_doc_superseded_by, sender_id=sender.id,
                    trigger_message_content=msg.content,
                )
        except Exception:  # noqa: BLE001 — 넛지 실패가 메시지 전송을 막지 않는다(best-effort).
            logger.warning("draft doc 넛지 배선 실패(비차단) message=%s", msg.id, exc_info=True)

    # E-STORAGE-SSOT S2: 첨부를 asset registry로 동기화(SAVE-time·같은 트랜잭션·orphan 0).
    # S7: 반환 url→asset_id 로 JSONB asset_id 역기입(denorm·catch#4: asset_links=SSOT·JSONB=denorm).
    if body.attachments:
        url_map = await sync_attachment_assets(
            db,
            org_id=org_id,
            project_id=conv.project_id,
            source_type="conversation_message",
            source_id=msg.id,
            attachments=[a.model_dump() for a in body.attachments],
            created_by=sender.id,
            # S7 AC1: 업로드 path 는 conversation_id 로 스코프(`.../chat/{conv_id}/`)·asset_link.source_id 는
            # msg.id 유지. path 검증만 conv_id 로(축 분리·영구 mismatch 해소). IDOR: conv 의 project/org 는
            # 이 핸들러가 이미 검증(conv.project_id·get_verified_org_id) + exact-prefix 그대로.
            path_scope_id=conversation_id,
        )
        if url_map:
            msg.attachments = [
                {**a, "asset_id": str(url_map[a["url"]])} if a.get("url") in url_map else a
                for a in (msg.attachments or [])
            ]
            await db.flush()

    # AC10: Discord 수신자 파악 → SSE dispatch에서 제외 (동일 db 세션, flush 완료 상태)
    # ⛔P0(message-loss, 2026-08-08 diagnosed): 이 블록이 SAVEPOINT 없이 bare except였을 때는
    # 실패 시 Postgres 트랜잭션이 ABORTED로 남고, 그 뒤 최종 commit()이 예외 없이 조용히
    # ROLLBACK 처리되어(asyncpg 실측 확認) msg insert까지 통째로 사라졌다 — "성공 id 반환하는데
    # 저장 안 됨" 증상의 근본. `_dispatch_conversation_event` 호출부와 동형으로 begin_nested()
    # SAVEPOINT 격리 — 여기서 실패해도 이 nested만 롤백되고 바깥 트랜잭션(msg insert)은 안전.
    # story #2603 P0(delivery-contract-blueprint-v0-1) ①: SSE 코어가 ChannelRouter의
    # DeliveryDecision을 소비한다 — 예전엔 이 decisions가 discord 채널 판정에만 쓰이고
    # `_dispatch_conversation_event`(실제 turn 트리거) 자체는 mute/mentions를 전혀 안 봤다
    # (지도 ②③). preference_excluded_ids = 참가자였지만 route_message가 mute/mentions로
    # 걸러 decisions에 없는 대상 — 이제 이들은 discord 판정과 같은 자리에서 SSE Event
    # 생성 자체가 제외된다(막는 쪽과 하는 쪽이 같은 판정을 본다).
    # story #2620: decisions는 discord_exclude_ids·preference_excluded_ids뿐 아니라 아래
    # webhook_authorized_ids(resolve_conversation_webhook_targets)까지 먹이는 단일 snapshot이라
    # try 실패 시에도(디폴트 []) 참조 가능하게 try 밖에서 미리 초기화한다.
    decisions: list = []
    discord_exclude_ids: set[uuid.UUID] = set()
    preference_excluded_ids: set[uuid.UUID] = set()
    router_participants: set[uuid.UUID] = set()  # story 5032: the participant rows the pre-check read right after routing — the decision report reuses them (no second read)
    router_decided = False  # story 5032: True only when the whole pre-check ran — a failed one leaves `decisions` empty, and an unknown decision is never reported as «nobody gets it»
    try:
        async with db.begin_nested():
            from app.services.channel_router import ChannelRouterError, route_message as _route
            decisions = await _route(msg.id, db)
            discord_exclude_ids = {d.member_id for d in decisions if d.channel == "discord"}
            decided_ids = {d.member_id for d in decisions}
            from app.services.request_memo import room_participants

            _participant_rows = [r[0] for r in await room_participants(db, conversation_id)]  # story 5120: the router just read these rows — once per send
            preference_excluded_ids = {
                pid for pid in _participant_rows if pid != sender.id and pid not in decided_ids
            }
            router_participants = set(_participant_rows)
            router_decided = True
    except Exception:
        logger.warning("ChannelRouter pre-check failed message_id=%s — no SSE exclusion", msg.id)

    # story #3143(9a5abc24, Chat ②층 P1 BE) — 서버 집행 커맨드(카탈로그 3종) 우선 판정.
    # 명중하면 서버가 즉시 집행+결과 카드까지 이 자리에서 심는다(doc §"서버 카탈로그
    # 우선(결정적) → 나머지 기존 게이트 흐름"). 미명중(카탈로그 밖 커맨드·비-커맨드)은
    # 아무 부작용 없이 False — 아래 capability gate·에이전트 dispatch가 그대로 진행된다.
    from app.services.chat_command_catalog import try_execute_server_command
    server_command_cards: list[ConversationMessage] = []  # story 4847: the result card(s) — delivered below with the recipients of an ordinary message
    server_command_executed = await try_execute_server_command(db, org_id=org_id, conv=conv, msg=msg, sender=sender, cards=server_command_cards)

    # E-CHAT-CMD S4: capability gate — 슬래시 커맨드를 미지원 런타임 에이전트에 주입 차단(+audit+hint).
    # 비-command 면 빈 결과 → 무영향. 차단 대상은 dispatch exclude 로 합쳐 주입 0.
    blocked_agent_ids, command_hints = await _command_capability_gate(db, conv, msg, sender, org_id)
    if server_command_executed:
        # 서버가 이미 결정적으로 집행했다 — 이 원본 메시지가 에이전트에게 또 dispatch되면
        # 자연어로 같은 조작을 중복 시도할 위험이 있다(예: 에이전트가 "/done 3110"을 스스로
        # 해석해 MCP로 한 번 더 done 전이 시도). capability gate와 동일한 exclude 축(SSE·
        # 멘션·알림 전부 이 한 집합으로 걸러진다)에 이 conversation의 에이전트 참가자
        # 전원을 합쳐 이중 집행을 막는다 — 새 exclude 축 발명 0.
        _agent_participant_ids = set((await db.execute(
            select(TeamMember.id)
            .join(ConversationParticipant, ConversationParticipant.member_id == TeamMember.id)
            .where(
                ConversationParticipant.conversation_id == conv.id,
                TeamMember.type == "agent", TeamMember.id != sender.id,
            )
        )).scalars().all())
        blocked_agent_ids = blocked_agent_ids | _agent_participant_ids

    # story #2349 AC3 — 「이 발신자를 차단한 수신자」는 대화 메시지 SSE/멘션/알림에서 감산한다.
    # PO 경계(2026-08-02): 이건 conversations.py::send_message(대화)만이다 — 스토리 멘션(업무)은
    # 별도 경로라 안 건드린다. blocked_agent_ids(위, capability gate)와는 개념이 달라 이름을
    # 안 겹친다(이름이 겹쳐 합칠 뻔한 논의가 있었다 — 결론: 못 합침, PO 판정 참조).
    # 이 조회 하나가 실패했다고 메시지 전송 자체가 막히면 안 된다 — 아래 채널라우터 pre-check·
    # 웹훅 타겟·멘션/알림 dispatch가 전부 같은 철학(best-effort, try/except+warning)이라 이
    # 조회도 그 옆에 맞춘다(실패 시 fail-open=차단 미반영, 메시지 전송은 계속).
    # P0 message-loss savepoint 격리(위 discord_exclude_ids 블록과 동일 근거) — 이 SELECT 자체는
    # 저위험이나 실패 시 트랜잭션을 poison하지 않도록 통일.
    user_blocker_ids: set[uuid.UUID] = set()
    try:
        async with db.begin_nested():
            user_blocker_ids = set((await db.execute(
                select(UserBlock.blocker_member_id).where(UserBlock.blocked_member_id == sender.id)
            )).scalars().all())
    except Exception:
        logger.warning("user_blocker_ids lookup failed message_id=%s — fail-open(no exclusion)", msg.id, exc_info=True)

    # story #4430 — the participants this message will not reach because they blocked the sender: never a quiet success.
    # A count and a closed reason code, never who (PO 16:20Z — blocking is a people's feature too; «who blocked me» would
    # break the blocker's quiet). Kept on the sent line (metadata) for the sender's later reads, and in the send answer.
    withheld_delivery: dict | None = None
    if user_blocker_ids:
        _others = set((await db.execute(
            select(ConversationParticipant.member_id).where(
                ConversationParticipant.conversation_id == conv.id,
                ConversationParticipant.member_id != sender.id,
            )
        )).scalars().all())
        _withheld_n = len(_others & user_blocker_ids)
        if _withheld_n:
            # the room's kind lets the sender's tools word it right (a 1:1 «the recipient» vs a group count) — the sender
            # already knows it, so it tells nothing about who blocked (PO 16:49Z). Counted from the participants, not the
            # room's `type` column: a room typed "dm" can hold three or more people, and «the recipient» would be untrue
            # there (PO 17:18Z).
            withheld_delivery = {
                "withheld_count": _withheld_n, "reason": DELIVERY_WITHHELD_REASON_BLOCKED,
                "conversation_type": "dm" if len(_others) == 1 else "group",
            }
            msg.msg_metadata = {**(msg.msg_metadata or {}), DELIVERY_WITHHELD_KEY: withheld_delivery}

    # story 5032 (C2) — what this line is delivered to, as the server decided it: the router's decisions less the agents the send then holds back (`blocked_agent_ids`: a command the runtime cannot take · a server
    # command already run) and the people who blocked the sender. Reported to the sender only (the send answer · the sender's later reads — kept in metadata beside `delivery_withheld`, merged, never over it).
    # A report only: nothing above or below reads it. Not reported at all when the router did not decide (pre-check failed) or the read here fails.
    delivery_decision: dict | None = None
    if router_decided:
        try:
            async with db.begin_nested():
                delivery_decision = await _delivery_decision_of(
                    db, org_id, sender.id, router_participants,
                    {d.member_id for d in decisions}, blocked_agent_ids | user_blocker_ids,
                )
            msg.msg_metadata = {**(msg.msg_metadata or {}), DELIVERY_DECISION_KEY: delivery_decision}
        except Exception:
            delivery_decision = None
            logger.warning("delivery_decision compute failed message_id=%s — not reported", msg.id, exc_info=True)

    # E-EVENT-1CONFIG + story #2620(P3, DeliveryDecision 단일화): webhook 전달 대상을 요청
    # 트랜잭션서 1회 산출(SSOT) — SSE-skip 결정과 실제 webhook delivery 가 **같은 snapshot**을
    # 쓰게 해 TOCTOU silent loss 를 차단한다(산티아고 Finding 1). 산출된 target 을 그대로
    # delivery task 로 넘기고(post-commit requery 0), 그로부터 도출한 covered member 집합을
    # SSE-skip 에 쓴다. #2620부터는 authorized_member_ids 자체가 route_message()의 decisions
    # (위, discord_exclude_ids/preference_excluded_ids와 같은 호출)에서 유도돼, webhook이 더
    # 이상 자체 mentioned_ids 판정을 하지 않는다 — SSE·discord·webhook 셋 다 같은 판정 원천.
    from app.services.conversation_webhook import resolve_conversation_webhook_targets
    webhook_targets: list = []
    webhook_authorized_ids = {d.member_id for d in decisions} - {sender.id}
    if webhook_authorized_ids:
        try:
            # P0 message-loss savepoint 격리 — 위 blocks와 동일 근거.
            async with db.begin_nested():
                webhook_targets = await resolve_conversation_webhook_targets(
                    db,
                    org_id=org_id,
                    project_id=conv.project_id,
                    sender_id=sender.id,
                    authorized_member_ids=webhook_authorized_ids,
                )
        except Exception:
            logger.warning(
                "webhook target resolve failed conversation_id=%s — SSE 유지(skip 0·fail-open)",
                conversation_id, exc_info=True,
            )
    webhook_covered_ids = {t.member_id for t in webhook_targets if t.member_id is not None}

    pending_sse_pushes: list[tuple[str, dict]] = []
    agents_to_wake: set[uuid.UUID] = set()  # story #4761 (D3): agent recipients no push reaches — the sender is told
    try:
        async with db.begin_nested():
            pending_sse_pushes += await _dispatch_conversation_event(
                db, conv, msg, org_id, sender,
                exclude_ids=discord_exclude_ids | blocked_agent_ids | user_blocker_ids | preference_excluded_ids,
                webhook_covered_ids=webhook_covered_ids,
                references=msg_references,
                wake_required=agents_to_wake,
            )
    except Exception as _dispatch_err:
        # dispatch 실패를 삼키지 않고 surface — 게이트웨이 이벤트 미생성 무음 방지
        logger.error("conversation event dispatch failed conversation_id=%s", conversation_id, exc_info=True)
        raise HTTPException(status_code=500, detail="event dispatch failed") from _dispatch_err

    # story 4847: a server command's result card is a message of the room like any other — it goes to the recipients of the line that asked for it, live, after the commit, except those who must not
    # get it (agents the sender blocked, people who blocked the sender, people whose preferences turn it off). NOT excluded: the people the typed line reaches by Discord and the agents it reaches by
    # webhook — only the typed line is sent that way, the card is not, so they would get it nowhere. Best effort, as the card always was: a delivery failure never fails the send.
    for _card in server_command_cards:
        try:
            async with db.begin_nested():
                pending_sse_pushes += await _dispatch_conversation_event(
                    db, conv, _card, org_id, sender,
                    exclude_ids=blocked_agent_ids | user_blocker_ids | preference_excluded_ids,
                )
        except Exception:  # noqa: BLE001
            logger.warning("server command result card delivery failed conversation_id=%s message=%s", conversation_id, _card.id, exc_info=True)

    # story #2608 P1 AC1 + #2617: agent가 보낸 메시지면 연쇄 깊이를 잰다(chain_depth.py 판정
    # 로직 SSOT — route_message() 안의 게이트와 같은 함수 재사용, 중복 구현 없음). 호출
    # 위치만 recipient-필터(route_message)·이벤트-발생(여기, 메시지당 1회)으로 갈린다.
    if sender.type == "agent":
        from app.services.chain_depth import compute_agent_chain_depth
        from app.services.channel_router import _AGENT_CHAIN_DEPTH_CAP

        chain_depth = await compute_agent_chain_depth(
            db, conversation_id, max_scan=_AGENT_CHAIN_DEPTH_CAP, memo_scope=(msg.id, len(server_command_cards)),
        )
        if chain_depth > _AGENT_CHAIN_DEPTH_CAP:
            # story #2608 P1 AC1: A↔B 상호멘션류(멘션 자체는 항상 유효해 route_message의
            # mentions 체크로는 절대 안 끊김)를 잡는다 — agent를 명시 멘션했는데(=turn이
            # 시도됐을 대상이 실재) 연쇄가 cap을 넘었으면, "침묵"이 아니라 human 참가자에게
            # human_intervention_requested 이벤트로 알린다(블루프린트 §3). 「멘션됐는데
            # agent가 없다」(전부 human 멘션)면 turn 자체가 애초에 대상 없어 no-op.
            if msg.mentioned_ids:
                _mentioned_agent_rows = (await db.execute(
                    select(TeamMember.id).where(
                        TeamMember.id.in_(msg.mentioned_ids), TeamMember.type == "agent",
                    )
                )).scalars().all()
                chain_expired_agent_targets = set(_mentioned_agent_rows)
                if chain_expired_agent_targets:
                    try:
                        async with db.begin_nested():
                            pending_sse_pushes += await _dispatch_human_intervention_event(
                                db, conv, msg, org_id, sender,
                                chain_expired_agent_targets, _AGENT_CHAIN_DEPTH_CAP,
                                references=msg_references,
                            )
                    except Exception:
                        logger.warning(
                            "human_intervention_requested dispatch failed conversation_id=%s",
                            conversation_id, exc_info=True,
                        )

        # story #2626(재설계, 2026-08-13 PO 승인): 무감독 연쇄 «알림»은 depth-cap(#2608,
        # 위 블록·상시 상태)과 완전히 분리된 별도 트리거 — 속도 기반 이상 에피소드 감지로
        # 교체했다(원 게이트 조건 depth > cap이 human-less 대화에서 영구 참이라 dedup만으론
        # 소음을 못 없앴다, #3016 진단). 그래서 이 블록은 depth-cap 조건 밖으로 뺐다 — human-
        # less 대화의 매 agent 메시지마다 속도를 평가한다(chain_escalation.py 내부에서 org
        # 설정·임계·에피소드 마커·플래핑 쿨다운까지 전부 판단, 여기는 호출만).
        from app.services.channel_router import _conversation_has_human
        if not await _conversation_has_human(db, conversation_id):
            try:
                async with db.begin_nested():
                    from app.services.chain_escalation import evaluate_unsupervised_chain_episode
                    await evaluate_unsupervised_chain_episode(
                        db, org_id=org_id, conversation_id=conversation_id,
                        project_id=conv.project_id,
                    )
            except Exception:
                logger.warning(
                    "unsupervised chain escalation dispatch failed conversation_id=%s",
                    conversation_id, exc_info=True,
                )

    # AC1: 멘션 대상에게 conversation:mention SSE 발송 (participant 여부 무관)
    #
    # story #2127(2026-07-22, 까심군 #2090 QA 후속): "participant 여부 무관"은 group
    # conversation 기준이다 — DM은 위 CB-S2 fork 분기(conversation_id/conv가 이미 재대입돼
    # 있음)가 비참여자 멘션을 그룹으로 자동승격 + 참가자 편입시키므로, 이 지점에 도달할 때는
    # DM에서 온 멘션 대상도 이미 참가자다(git log -S "CB-S2: DM" 확認, [CB-S2] PR#747, 의도된
    # 기능·버그 아님). 즉 "진짜 비참가자에게 message_created 없이 mention만 감"이 실제로
    # 일어나는 건 group conversation에서 기존 비참가자를 멘션하는 경우뿐이다.
    if msg.mentioned_ids:
        mention_targets = set(msg.mentioned_ids) - {sender.id} - discord_exclude_ids - blocked_agent_ids - user_blocker_ids
        # story #4519 — who got their conversation:mention Event (it is their bell item): the notification below then writes
        # none for them, or one mention showed twice on the bell (and the copy ignored a muted conversation). Set only after
        # the savepoint held — a rolled-back Event is no bell item.
        mention_evented: frozenset[uuid.UUID] = frozenset()
        if mention_targets:
            try:
                async with db.begin_nested():
                    mention_pushes = await _dispatch_mention_events(
                        db, conv, msg, org_id, sender, mention_targets,
                        webhook_covered_ids=webhook_covered_ids,
                        references=msg_references,
                        content_withheld_ids=withheld_mentions,
                    )
                pending_sse_pushes += mention_pushes
                mention_evented = frozenset(uuid.UUID(pid) for pid, _ in mention_pushes)
            except Exception:
                logger.warning("mention event dispatch failed conversation_id=%s", conversation_id, exc_info=True)

        # story #4761 (D3): an agent mentioned from outside the conversation never went through the participant dispatch above — the
        # same question for it: does this message reach it by itself? (best-effort: the answer only decides what the sender is told)
        if mention_targets and sender.type != "agent":
            try:
                async with db.begin_nested():
                    _agent_mentions = set((await db.execute(
                        select(TeamMember.id).where(TeamMember.id.in_(mention_targets), TeamMember.type == "agent")
                    )).scalars().all()) - agents_to_wake
                    if _agent_mentions:
                        from app.services.agent_push_reach import push_reachable_agent_ids

                        agents_to_wake |= _agent_mentions - await push_reachable_agent_ids(
                            db, _agent_mentions, webhook_covered=webhook_covered_ids,
                        )
            except Exception:
                logger.warning("mention wake check failed conversation_id=%s", conversation_id, exc_info=True)

        # story 1934(선생님 앱 done-gate — 대상은 human만): 멘션 대상 human에게 in-app
        # Notification + Expo push. **agent는 명시 제외** — agent는 이미 _dispatch_mention_events
        # (위)로 SSE/Event 전달을 별도 경로로 받고 있어, 여기서 또 dispatch_notification을 태우면
        # 같은 메시지에 대해 Event가 이중 INSERT된다(event_type 다른 두 행 — 폴링 중복 수신).
        # best-effort.
        if mention_targets:
            try:
                # P0 message-loss savepoint 격리 — dispatch_notification 이 실제 write(outbox)를
                # 하는 유력 용의자 지점(위 blocks와 동일 근거).
                async with db.begin_nested():
                    # story #3629(3627 클래스) — TeamMember.id.in_() 단독 INCLUSION 필터는
                    # org_member-only 휴먼을 조용히 뺀다(_dispatch_mention_events의 "찾지
                    # 못하면 human으로 간주" 기본값과 반대 — 여기는 못 찾으면 제외돼 알림
                    # 자체가 안 감). filter_human_member_ids(member_resolver.py, org_members·
                    # team_members(human) 둘 다 보는 배치 조회)로 통일.
                    human_mention_targets = list(await filter_human_member_ids(mention_targets, db))
                    # story #4846 (AC9): a person named from outside the room whom the sender could not put in it gets the bell and a push — with no words (no preview, no
                    # event card: an event card carries the message's own payload).
                    bare_mention_targets = [t for t in human_mention_targets if t in withheld_mentions]
                    human_mention_targets = [t for t in human_mention_targets if t not in withheld_mentions]
                    if bare_mention_targets:
                        from app.services.notification_dispatch import dispatch_notification as _dispatch_bare
                        await _dispatch_bare(
                            db, org_id=org_id, event_type="conversation.mention",
                            target_member_ids=bare_mention_targets,
                            title=mention_title(sender.name),
                            body=None,
                            reference_type="conversation", reference_id=conversation_id,
                            source_project_id=conv.project_id,
                            event={"sender_name": sender.name or UNNAMED_MEMBER_LABEL, "sender_id": str(sender.id)},  # story 5121 — the id lets the bell give the sender's NAME NOW (this row names no message)
                            via_outbox=True,
                            human_event_recorded_for=mention_evented,
                        )
                    if human_mention_targets:
                        from app.services.notification_dispatch import dispatch_notification
                        await dispatch_notification(
                            db, org_id=org_id, event_type="conversation.mention",
                            target_member_ids=human_mention_targets,
                            # story #3758 — sender.name이 None일 수 있다(ResolvedMember/
                            # TeamMember 둘 다 name nullable 완화 뒤) — 그대로 f-string에
                            # 꽂으면 "None님이..."로 샌다.
                            # story #3903 AC1 — 합니다체("멘션했습니다")→해요체. 옛 행(event
                            # 컬럼 도입 前) 전용 폴백 문구로만 남는다(아래 event 있으면 FE가
                            # 렌더 시점에 이 title 대신 event.sender_name으로 직접 조합).
                            # story #3903 PO PASS 후속 — 「회원님을」→「나를」(inbox.mentionTitle과
                            # 동일 문구·PO 2인칭 통일 지시 그대로 적용, f0083e15dc).
                            title=mention_title(sender.name),
                            body=plain_text_preview(_preview_content(msg), NOTIFICATION_BODY_PREVIEW_MAX),
                            reference_type="conversation", reference_id=conversation_id,
                            source_project_id=conv.project_id,
                            # story #3903(migration 0378) — sender_name(제목 렌더시 조합용)
                            # + 이 메시지가 이벤트 발행 메시지면 event_key/payload/refs(#2637
                            # 구조 그대로, _event_payload 재사용)까지 같이 싣는다. FE가 event
                            # 있으면 eventCard 조합(신규 낱말 0)으로 제목·요약을 짓고, 없으면
                            # 위 title/body로 폴백.
                            event=_notification_event(msg, sender.name or UNNAMED_MEMBER_LABEL),
                            # story #2460(§6 봉합②): 개인 webhook·Expo push 실배달을 요청 트랜잭션 밖으로.
                            via_outbox=True,
                            human_event_recorded_for=mention_evented,  # story #4519 — their bell item is the conversation:mention above
                        )
            except Exception:
                logger.warning(
                    "conversation.mention notification failed conversation_id=%s", conversation_id, exc_info=True,
                )

    # story 1934(선생님 명시 스코프 확장 — human만): 멘션 여부 무관 스레드 참여 human 전원에게
    # 새 메시지 in-app Notification + Expo push. agent는 제외(위와 동일 이유 — agent는
    # _dispatch_conversation_event로 이미 Event 전달받는 중, 여기서 또 태우면 이중 INSERT).
    # 이미 conversation.mention으로 알림 받은 대상은 제외(중복 push 방지 — 멘션이 더 구체적).
    # best-effort.
    try:
        # P0 message-loss savepoint 격리 — dispatch_notification 이 실제 write(outbox)를
        # 하는 유력 용의자 지점(위 blocks와 동일 근거). 이 블록이 4곳 중 처음엔 빠져 있었다 —
        # PR 셀프게이트 뮤테이션 체크(테스트 파일 참조) 중 발견해 즉시 보강.
        async with db.begin_nested():
            from app.services.request_memo import room_participants

            participant_rows = [(r[0], r[1]) for r in await room_participants(db, conversation_id)]  # story 5120: read once per send
            # story 4890 — whoever asked not to be told about this message is not pushed, noted or given a bell copy either: the people the channel router left out of this message's decisions
            # (they muted the room by preference, or are on «mentions» and were not mentioned — `preference_excluded_ids`) and the people who muted the room with the toggle (participant `muted_at`,
            # the one the bell's mute rule reads). Before, only the message's own Event honoured that; this notification (inbox row · bell copy · push / personal-webhook jobs) went to them per message.
            room_muted_ids = {r[0] for r in participant_rows if r[1] is not None}
            candidate_targets = (
                {r[0] for r in participant_rows}
                - {sender.id} - discord_exclude_ids - blocked_agent_ids - user_blocker_ids - set(msg.mentioned_ids or [])
                - preference_excluded_ids - room_muted_ids
            )
            if candidate_targets:
                # story #5032 (C2): a project's channel notes · pushes · personal webhooks only who holds its project NOW — the seat rows above are not the judge (a stale seat · a deleted project)
                from app.services.conversation_auth import members_holding_rooms_channel_project

                candidate_targets = await members_holding_rooms_channel_project(db, conversation_id, org_id, candidate_targets)
            if candidate_targets:
                # story #3629(3627 클래스) — 위 mention 블록과 동형(filter_human_member_ids).
                message_targets = list(await filter_human_member_ids(candidate_targets, db))
                if message_targets:
                    from app.services.notification_dispatch import dispatch_notification
                    await dispatch_notification(
                        db, org_id=org_id, event_type="conversation.message",
                        target_member_ids=message_targets,
                        # story #3758 — 위 mention 블록과 동형(sender.name None-safe).
                        # 「새 메시지」는 명사구라 합니다체/해요체 어미 자체가 없음(AC1 대상
                        # 아님, 3903 실측 확認) — 그대로.
                        title=new_message_title(sender.name),
                        body=plain_text_preview(_preview_content(msg), NOTIFICATION_BODY_PREVIEW_MAX),
                        reference_type="conversation", reference_id=conversation_id,
                        source_project_id=conv.project_id,
                        # story #3903(migration 0378) — 위 mention 블록과 동형.
                        event=_notification_event(msg, sender.name or UNNAMED_MEMBER_LABEL),
                        # story #2460(§6 봉합②): 개인 webhook·Expo push 실배달을 요청 트랜잭션 밖으로.
                        via_outbox=True,
                    )
    except Exception:
        logger.warning("conversation.message notification failed conversation_id=%s", conversation_id, exc_info=True)

    # conversation updated_at 갱신
    conv.updated_at = datetime.now(timezone.utc)

    # story 5095 (B ⑤): what is certain of the message before the commit — plain values, not attributes (a refresh that fails can leave the instance's attributes unreadable)
    _made = {"id": str(msg.id), "conversation_id": str(msg.conversation_id), "content": msg.content}
    if after_commit is None:
        await db.commit()
    else:
        # story #4230 — 호출자 트랜잭션 참여: 커밋은 전이를 연 쪽이 한 번.
        await db.flush()
    # story 5095 (B ⑤): from the commit above on, THE MESSAGE EXISTS. Nothing after it may answer «failed» — the sender (a person's screen · an agent's tool) would offer / make a second send of words that are already in the room. A step
    # that fails here is logged by its name and the message id (no words) and the send goes on; the answer is «made». (A caller that holds the transaction — `after_commit` — has committed nothing: its failure is still its own.)
    for _attempt in (1, 2):  # a refresh that fails once is usually a connection that went away — the second one gets a fresh connection; the deliveries below need what it reads
        try:
            await db.refresh(msg)
            break
        except Exception:  # noqa: BLE001
            if after_commit is not None:
                raise
            logger.warning("send_message: refresh after the commit failed (try %d of 2) message_id=%s", _attempt, _made["id"], exc_info=True)
            if _attempt == 2:
                # the message is stored and cannot be read back: the answer says «made»; the deliveries (live pushes · webhooks · …) need the values the refresh was to read and are NOT made — said in the log, with the id
                logger.error("send_message: refresh after the commit failed twice — answering «made» WITHOUT deliveries message_id=%s", _made["id"])
                try:  # story 5226: the message is committed — give this session's connection back before the answer's own short read takes one (never two at once)
                    await db.rollback()
                except Exception:  # noqa: BLE001
                    logger.warning("send_message: rollback after the failed refresh failed message_id=%s", _made["id"], exc_info=True)
                return await _made_answer_without_refresh(_made)

    # Phase 6-1: human 발신 메시지 → process_event 훅
    # agent sender는 제외 — agent 응답이 다시 트리거해 무한 루프 생기는 것 방지
    if sender.type != "agent" and conv.project_id:
        try:
            from app.services.workflow_pipeline import process_event
            from app.services.rule_evaluator import EventContext as WorkflowEventContext
            await process_event(db, org_id, conv.project_id, WorkflowEventContext(
                event_type="message.created",
                trigger_type_slug="kickoff",
                actor_id=str(sender.id),
                metadata={
                    "conversation_id": str(conversation_id),
                    "message_id": str(msg.id),
                    "content_preview": (msg.content or "")[:200],
                    "project_id": str(conv.project_id),
                    "org_id": str(org_id),
                    "sender_type": sender.type,
                },
            ))
        except Exception:
            logger.warning("process_event failed for message.created message_id=%s", msg.id, exc_info=True)

    # story #4440 — the person who sent it gets it on their other tabs and devices too: one transient push to all their
    # connections (no Event row — nothing unread, no notification), with what only the sender sees (`delivery_withheld`) and
    # the sending tab's nonce. An agent sender is still left out (its own message must not wake it). The sending tab drops
    # its own echo by the nonce or the id.
    if sender.type != "agent":
        try:  # story 5095 (B ⑤): after the commit — the echo to the person's other tabs is best effort; a failure to build it never turns «made» into «failed»
            _echo = {
                "event_type": "conversation.message_created",
                **_msg_payload(msg, sender, references=msg_references, viewer_member_id=sender.id),
                "recipient_id": str(sender.id),
            }
            if body.client_nonce:
                _echo["client_nonce"] = body.client_nonce
            pending_sse_pushes.append((str(sender.id), _echo))
            for _card in server_command_cards:  # after the echo of their own line: the card answers it — to the person who typed it too (the recipients above leave the sender out)
                pending_sse_pushes.append((str(sender.id), {
                    "event_type": "conversation.message_created",
                    **_msg_payload(_card, sender, viewer_member_id=sender.id),
                    "recipient_id": str(sender.id),
                }))
        except Exception:  # noqa: BLE001
            logger.warning("send_message: the sender's echo could not be built after the commit message_id=%s", msg.id, exc_info=True)

    # commit 완료 후 SSE push — Event가 DB에 커밋된 상태에서 push해야 race condition 없음
    def _push_pending_sse() -> None:
        for pid_str, sse_payload in pending_sse_pushes:
            try:  # story 5095 (B ⑤): one push that fails does not stop the others, and none of them turns a stored message into «failed»
                _push_to_agent(pid_str, sse_payload)
            except Exception:  # noqa: BLE001
                logger.warning("send_message: a live push failed after the commit message_id=%s", msg.id, exc_info=True)

    if after_commit is None:
        _push_pending_sse()
    else:
        after_commit.append(_push_pending_sse)

    # story 5066 (K5c-3): the room's people are told the EARLIER message changed (it now says «corrected») — ids and moments only, as for an update; the agents are not woken by it
    if corrected_seen is not None:
        async def _announce_corrected(seen: tuple[uuid.UUID, uuid.UUID, uuid.UUID | None, datetime] = corrected_seen, at: str = corrected_stamp_at) -> None:
            await _announce_message_updated(db, org_id=org_id, conversation_id=conversation_id, message_id=seen[0], sender_id=seen[1], thread_id=seen[2], created_at=seen[3], updated_at=at)

        if after_commit is None:
            try:  # story 5095 (B ⑤): the earlier message is already stamped and committed — a failed announcement is a log line, not a failed send
                await _announce_corrected()
            except Exception:  # noqa: BLE001
                logger.warning("send_message: the «corrected» announcement failed after the commit message_id=%s", msg.id, exc_info=True)
        else:
            after_commit.append(_announce_corrected)
    # story #2090 정정(2026-07-22, 까심 발견 — 2026-07-21 PR #2375의 착오 정정) + #2132(2026-07-23
    # 근본수정): publish_event()의 org _subscribers fanout은 영구 죽은 레지스트리(story #2059/
    # #2067과 동일 근본)라 실제 SSE 전달 경로가 아니었다 — 그 함수 자체를 삭제했다. L1
    # activity_events 캡처는 이 함수 호출과 무관하게 위쪽 `Event(...)` DB row 생성(:474/:477,
    # event_type="conversation.message_created")으로 이미 이뤄지므로 무영향. 실 전달은 위
    # pending_sse_pushes push 루프(commit 후)가 담당한다: `_dispatch_conversation_event`가
    # conversation participant 전원에게, `_dispatch_mention_events`가 멘션 대상(참가자 여부
    # 무관) 전원에게 각각 event_type을 정확히 나눠(message_created vs conversation:mention)
    # push하므로 별도 함수로 다시 push할 필요가 없다 — PR #2375가 이 사실을 놓치고
    # `_push_conversation_message_created()`로 동일 pid에 conversation.message_created를
    # 중복 발송했고(참가자 기준 순수 중복), 게다가 pending_sse_pushes 전체를 pid 기준 dedup하면서
    # 멘션-only 비참가자에게도 message_created를 함께 보내 use-chat-unread-total.ts의 "SSE는 실
    # 참여자에게만 전달되므로 +1 정확" 전제를 깨는 phantom unread 증분 부작용까지 냈다(비참가자는
    # /api/conversations/unread-count 서버 truth엔 안 잡히므로 배지만 어긋남). 그 함수 자체를 삭제.

    # ws_chat WebSocket 브로드캐스트 — agent 참가자 room에 실시간 전달 (conv.type/title 무관)
    try:
        from app.routers.ws_chat import _broadcast, _rooms

        if _rooms:  # 활성 WS 연결 없으면 쿼리 스킵
            # ConversationParticipant 중 agent type 멤버 수집
            agent_result = await db.execute(
                select(TeamMember.id)
                .join(ConversationParticipant, ConversationParticipant.member_id == TeamMember.id)
                .where(
                    ConversationParticipant.conversation_id == conversation_id,
                    TeamMember.type == "agent",
                )
            )
            agent_ids: set[str] = {str(row[0]) for row in agent_result.all()}

            # ws-chat 전용 conv 호환 — created_by 포함 (participant 테이블에 없는 경우 대비)
            if conv.created_by:
                agent_ids.add(str(conv.created_by))

            # story #2349 AC3 — 카디르 QA 재발견(2026-08-03): 이 WS 브로드캐스트가 msg.content
            # 원문을 필터 없이 agent 참가자 room 전원에게 보내고 있었다 — user_blocker_ids
            # (위 L2049~2053, send_message 요청 트랜잭션서 이미 계산된 값) 미적용. #2814/#2817과
            # 같은 결로 여기서도 뺀다(새 쿼리 없음, caller의 값 재사용).
            agent_ids -= {str(bid) for bid in user_blocker_ids}

            # story 5030 — this broadcast sent the raw words to EVERY agent participant's room, whatever the router decided: with «an agent in a group room receives only the words that call
            # it» the SSE event was withheld but an agent holding a websocket room still got every word (and an explicit `mute` did not hold either). The room is the agent's but its sockets are
            # the agent's own AND the people who may read the conversation (test_4775) — so the participants the router left out of this message's decisions (`preference_excluded_ids`,
            # computed above) get their room broadcast with the AGENT'S OWN sockets skipped; the people in it still read the line. Router failed → the set is empty → nothing is withheld
            # (as for the SSE events: fail open).
            withheld_agent_ids = {str(pid) for pid in preference_excluded_ids}

            if agent_ids:
                ws_payload = json.dumps({
                    "id": str(msg.id),
                    "conversation_id": str(conversation_id),
                    "sender_id": str(sender.id),
                    "sender_name": sender.name,
                    "content": msg.content,
                    "ts": msg.created_at.isoformat(),
                })
                async def _ws_send(ids: set[str] = agent_ids, payload: str = ws_payload, withheld: set[str] = withheld_agent_ids) -> None:
                    for aid in ids:
                        if aid in _rooms:
                            if aid in withheld:
                                await _broadcast(aid, payload, conversation_id=conversation_id, skip_own_sockets=True)
                            else:  # unchanged call for everyone the router delivered to
                                await _broadcast(aid, payload, conversation_id=conversation_id)

                if after_commit is None:
                    await _ws_send()
                else:
                    after_commit.append(_ws_send)
    except Exception:
        logger.warning("ws_chat broadcast failed message_id=%s", msg.id, exc_info=True)

    # webhook delivery BackgroundTask (AC1~8) — E-EVENT-1CONFIG: targets 를 요청 트랜잭션서 산출한
    # webhook_targets 로 고정 전달(post-commit requery 0·SSE-skip 과 동일 snapshot·TOCTOU 차단).
    from app.services.conversation_webhook import deliver_conversation_message_webhook
    background_tasks.add_task(
        deliver_conversation_message_webhook,
        message_id=msg.id,
        conversation_id=conversation_id,
        org_id=org_id,
        project_id=conv.project_id,
        sender_id=sender.id,
        thread_id=msg.thread_id,
        created_at=msg.created_at,
        mentioned_ids=list(msg.mentioned_ids) if msg.mentioned_ids else None,
        content=msg.content,
        targets=webhook_targets,
    )

    # Discord 아웃바운드 (AC9~11)
    background_tasks.add_task(
        _dispatch_discord_outbound,
        message_id=msg.id,
        org_id=org_id,
    )

    # story #3279(지원v1·후속) — 운영자 회신 배달 훅. 이 메시지가 support 에스컬레이션 카드에
    # 대한 **스레드 답장**이면, 그 내용을 support-gateway의 해당 대화로 배달한다(background
    # task — 배달 실패가 이 챗 전송 자체를 절대 안 깨뜨린다). ⛔카드 최상위(스레드 아닌)
    # 텍스트 답은 이 분기를 안 탄다 — approval_delivery.py의 기존 정책("챗 텍스트는 게이트를
    # 해소하지 않는다 — 카드 액션만 유효")과 별개 트리거라 그 정책을 안 건드린다.
    # ⚠️카디르 QA ⑥축(2026-09-01) — sender_id를 반드시 넘긴다. deliver_operator_reply_for_gate가
    # Gate.designated_approver_id와 대조해 비승인자 답장을 소리내며 거부한다(조용한 드롭 금지
    # — "카드가 audience 한정이라 비승인자는 애초에 답장을 못 쓴다"는 가정이 배달 층에선
    # 틀렸었다, 프로젝트 접근권 있는 아무 휴먼이 이 DM에 스레드 답장을 쓸 수 있었다).
    operator_reply_gate_id = _operator_reply_target_gate_id(root_msg)
    if operator_reply_gate_id is not None:
        from app.services.operator_reply_delivery import deliver_operator_reply_for_gate
        background_tasks.add_task(
            deliver_operator_reply_for_gate,
            gate_id=operator_reply_gate_id,
            content=body.content,
            sender_id=sender.id,
        )

    # S-COMM-12 AC1: agent 답신 시 해당 conversation의 최근 gateway_accepted delivery → agent_replied
    if sender.type == "agent":
        from app.services.conversation_webhook import mark_agent_replied
        background_tasks.add_task(mark_agent_replied, conversation_id)

    # S-C2: agent sender인 경우에만 message_sent 기록 (AC2, AC4, AC5, AC6)
    if sender.type == "agent":
        try:  # story 5095 (B ⑤): building the log line's preview happens after the commit — it never fails the send
            from app.services.activity_log import record_activity_bg
            background_tasks.add_task(
                record_activity_bg,
                org_id=org_id,
                action="message_sent",
                actor_id=sender.id,
                actor_type="agent",
                project_id=conv.project_id,
                entity_type="conversation",
                entity_id=conversation_id,
                context={
                    "message_id": str(msg.id),
                    "content_preview": plain_text_preview(_preview_content(msg), _SUMMARY_PREVIEW_MAX),
                },
            )
        except Exception:  # noqa: BLE001
            if after_commit is not None:  # nothing was committed here — the caller that holds the transaction hears of it
                raise
            logger.warning("send_message: the activity record could not be queued after the commit message_id=%s", msg.id, exc_info=True)

    try:
        _answer_data = _msg_payload(msg, sender, references=msg_references)
    except Exception:  # noqa: BLE001 — story 5095 (B ⑤): the message is stored; the answer says so with what is certain of it
        if after_commit is not None:  # nothing was committed here — the caller that holds the transaction hears of it
            raise
        logger.warning("send_message: the answer could not be built after the commit — answering with the message's own fields message_id=%s", msg.id, exc_info=True)
        _answer_data = _made_answer_data_minimal(_made, msg)
    response: dict = {"data": _answer_data}
    if body._preset_degraded:  # story 5064 K4: the organisation's form could not be spread — the card went out as words; the sender hears why
        response["preset_degraded"] = {"reason": body._preset_degraded}
    if fork_info:
        response["forked"] = True
        response["forked_conversation_id"] = fork_info["forked_conversation_id"]
    # story #4430 — the participants a block kept this message from (a count · a closed reason); absent when none.
    if withheld_delivery:
        response["delivery"] = withheld_delivery
    # story 5032 (C2): the delivery the server decided (a separate key from `delivery`, which is only the blocked count); absent when it did not decide.
    if delivery_decision is not None:
        response[DELIVERY_DECISION_KEY] = delivery_decision
    # story #4761 (D3): the agents this message reaches only when someone makes them look (no webhook · no live stream) — machine
    # fields only (the screen words it); to the sender only, it is the answer to the send and nothing a reader gets.
    if agents_to_wake and sender.type != "agent":
        # this runs AFTER the commit — the message is stored and delivered. A failed read of the names must not turn the sender's
        # answer into a 500 (the client would offer a retry and the same message would go out twice): answer without `agent_wake`.
        try:
            _wake_rows = (await db.execute(
                select(TeamMember.id, TeamMember.name).where(TeamMember.id.in_(agents_to_wake)).order_by(TeamMember.name, TeamMember.id)
            )).all()
            response["agent_wake"] = {"required": [{"member_id": str(r[0]), "name": r[1]} for r in _wake_rows]}
        except Exception:
            logger.warning("agent_wake names read failed conversation_id=%s — answered without it", conversation_id, exc_info=True)
    # E-CHAT-CMD S4: 미지원 런타임으로 차단된 커맨드의 hint 를 발신자에게 반환(AC3 hint response).
    if command_hints:
        response["command_gate"] = {"blocked": command_hints}
    # story #2294 ③(PO 판정, 미르코 실측): `command_gate.blocked[]`와 동일 원칙 — 화면이
    # 링크를 그린 뒤 "저장 결과"를 실제로 볼 창구가 구조적으로 없었다(epic/task는 backlinks
    # read 엔드포인트 자체가 없다). mention 토큰이 하나라도 있었을 때만 싣는다(대부분의
    # 평문 메시지는 무변경 — 회귀 0). 정상 경로(#2294 ①이 서면 화면이 애초에 못 고르는
    # 종류를 못 보낸다)에선 dropped가 항상 빈 배열이다 — 그래도 필드를 남기는 이유는
    # mention_parser.ChatMentionResult 참조(사람이 손으로 토큰을 치거나 에이전트가 API로
    # 직접 쓰는 경로는 여전히 존재).
    if mention_result.stored or mention_result.dropped:
        response["references"] = {"stored": mention_result.stored, "dropped": mention_result.dropped}
    # story 5063 (K3): what the PRODUCT tells an agent nobody taught — a numbered list of options could be buttons · which «#N» it turned into stories (an agent's own words only; the answer carries it, the message is not touched)
    try:
        from app.services.chat_agent_help import send_hints

        _hints = send_hints(
            content=msg.content or "", sender_is_agent=getattr(sender, "type", None) == "agent", has_blocks=bool(body.blocks) or bool(getattr(body, "preset", None)),
            auto_story_ids=frozenset(_auto_story_ids), has_under_refs=bool((msg.msg_metadata or {}).get("under_refs")), min_objects=_report_min_objects, room_has_person=_room_has_person,
        )
        if _hints:
            response["hints"] = _hints
    except Exception:  # noqa: BLE001 — a hint never fails a send
        logger.warning("send hints failed message=%s", msg.id, exc_info=True)
    return response


async def _store_paired_file(auth: AuthContext, conv: Conversation, body: UploadConversationAttachmentRequest) -> MessageAttachment:
    """story 5232: a second computer's file, by the main computer's rule (`services/paired_file.py`): any kind, up to the main computer's size, stored as it came under the room's own folder, with the person's name kept.
    The count of uploads per person stays (a person cannot fill the storage)."""
    from app.core.rate_limit import hit_person_limits_strict
    from app.services import paired_file
    from app.services.image_dimensions import measure_image_dimensions_from_bytes

    # one count for all the servers (Redis where there is one); when it cannot be counted nothing is stored: 503
    wait_s = hit_person_limits_strict("paired_file", str(auth.user_id), *paired_file.UPLOADS_PER_PERSON)
    if wait_s is not None:
        # the seconds are in the BODY: a second computer is handed the body only, and they are all that tells the minute's count (waited out) from the day's (said at once)
        raise HTTPException(
            status_code=429, detail={"code": "too_many_pictures", "message": "too many files", "retry_after_seconds": wait_s}, headers={"Retry-After": str(wait_s)},
        )
    if paired_file.decoded_size(body.content_base64) > paired_file.FILE_MAX_BYTES:  # (told from the letters, before they are turned into bytes — to the byte)
        raise HTTPException(status_code=413, detail=f"attachment too large (max {paired_file.FILE_MAX_BYTES} bytes)")
    raw = mcp_attachment_upload.decode_json_attachment(body.content_base64, max_size=paired_file.FILE_MAX_BYTES)
    # the kind is the one the person's own device said (as the main computer's browser route keeps `file.type`): nothing is judged by what the bytes look like
    content_type = paired_file.shown_type(body.content_type)
    path = paired_file.new_object_path(conv.org_id, conv.project_id, conv.id, body.name)
    if not await get_storage_provider().put_object(DEFAULT_CONTAINER, path, raw, content_type=content_type):
        raise HTTPException(status_code=502, detail="upload failed")
    dims = measure_image_dimensions_from_bytes(content_type, raw)
    width, height = dims if dims is not None else (None, None)
    return MessageAttachment(url=path, name=paired_file.shown_name(body.name), content_type=content_type, size=len(raw), width=width, height=height)


@router.post(
    "/{conversation_id}/attachments",
    status_code=201,
    response_model=MessageAttachment,
    response_model_exclude_none=True,
    dependencies=[Depends(gateway_commit_guard)],
)
async def upload_conversation_attachment(
    conversation_id: uuid.UUID,
    body: UploadConversationAttachmentRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5215: a second computer's picture comes in here too (its own branch below)
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
) -> MessageAttachment:
    """E-MCP-OPT S2(bbfd24ba): 비-브라우저 클라이언트(MCP)용 JSON/base64 첨부 업로드.

    인가는 `send_message`의 실제 발신 요건과 **동일**(참가자 필수) — 읽기 전용 엔드포인트의
    admin-agent-only-conversation 우회는 여기 적용하지 않는다: 그 우회는 GET(list/get_conversation)
    전용이고, 업로드는 결국 이 conversation 에 메시지를 보내는 것과 같은 쓰기 동작이라
    `send_message`(에이전트 sender 는 참가자 아니면 무조건 403·우회/auto-join 없음)와 정합해야
    한다 — 그렇지 않으면 비참가자 admin 에이전트가 업로드는 성공하고 뒤이은 send_chat_message 는
    403 나는 모순이 생긴다.

    story 5232: a gateway session (a second computer) may upload a FILE for a room of its binding — by the main computer's rule (`services/paired_file.py`): any kind, up to 100 MB, stored as it came.
    """
    await _gateway_scope.room_in_scope(db, auth, conversation_id, org_id)
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    sender = await _resolve_room_member(auth, org_id, db, conversation_id)
    participant = (await db.execute(
        select(ConversationParticipant.id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == sender.id,
        )
    )).scalar_one_or_none()
    if participant is None:
        raise HTTPException(status_code=403, detail="Not a participant")
    await _refuse_stale_channel_seat(db, conv, sender.id)

    if _gateway_scope.gateway_of(auth) is not None:
        return await _store_paired_file(auth, conv, body)

    data = mcp_attachment_upload.decode_json_attachment(body.content_base64)

    safe_name = mcp_attachment_upload.safe_attachment_filename(body.name)
    # S7 namespace — FE 업로드 라우트(apps/web .../conversations/[id]/attachments/route.ts)와 동일
    # 접두(org/<org>/project/<project>/chat/<conv>/...). path_in_source_scope 는 이 접두까지만
    # segment-match 하므로(그 뒤 세그먼트 수는 안 봄) 추가된 `mcp/` 세그먼트는 IDOR 가드/read-authorize
    # 통과에 영향 없다 — E-MCP-OPT S5(#2): 이 엔드포인트로 실제 생성된 객체만 식별하는 마커
    # (`_is_mcp_upload_object_path`)로 send_message 의 선언 한도 재검증이 소비한다.
    object_path = mcp_attachment_upload.build_mcp_object_path(
        org_id=org_id, project_id=conv.project_id, kind="chat", resource_id=conversation_id,
        safe_name=safe_name,
    )

    # story 4856 — the bytes decide what a picture is (the caller may have declared a generic or wrong type): store, measure and report the resolved type.
    content_type = mcp_attachment_upload.resolve_attachment_content_type(body.content_type, data)
    uploaded = await get_storage_provider().put_object(
        DEFAULT_CONTAINER, object_path, data, content_type=content_type,
    )
    if not uploaded:
        raise HTTPException(status_code=502, detail="upload failed")

    # story #2055 AC1: 바이트가 이미 메모리에 있으므로 재다운로드 없이 직접 측정.
    from app.services.image_dimensions import measure_image_dimensions_from_bytes
    dims = measure_image_dimensions_from_bytes(content_type, data)
    width, height = dims if dims is not None else (None, None)

    return MessageAttachment(
        url=object_path,
        name=body.name,
        content_type=content_type,
        size=len(data),
        width=width,
        height=height,
    )


@router.patch("/{conversation_id}/status", status_code=200)
async def update_conversation_status(
    conversation_id: uuid.UUID,
    body: UpdateStatusRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """PATCH /api/v2/conversations/{id}/status — open/resolved 전환."""
    if body.status not in ("open", "resolved"):
        raise HTTPException(status_code=400, detail="Invalid status. Must be 'open' or 'resolved'")

    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    requester = await _resolve_room_member(auth, org_id, db, conversation_id)

    # 참여자 검증
    participant = (await db.execute(
        select(ConversationParticipant.id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == requester.id,
        )
    )).scalar_one_or_none()
    if participant is None:
        raise HTTPException(status_code=403, detail="Not a participant")
    await _refuse_stale_channel_seat(db, conv, requester.id)

    now = datetime.now(timezone.utc)
    if body.status == "resolved":
        conv.status = "resolved"
        conv.resolved_by = requester.id
        conv.resolved_at = now
    else:
        conv.status = "open"
        conv.resolved_by = None
        conv.resolved_at = None

    conv.updated_at = now
    await db.commit()
    await db.refresh(conv)

    return {
        "id": str(conv.id),
        "status": conv.status,
        "resolved_by": str(conv.resolved_by) if conv.resolved_by else None,
        "resolved_at": conv.resolved_at.isoformat() if conv.resolved_at else None,
    }


@router.patch("/{conversation_id}", status_code=200)
async def update_conversation(
    conversation_id: uuid.UUID,
    body: UpdateConversationRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
) -> dict:
    """PATCH /api/v2/conversations/{id} — 방 title·free_response 사용자 편집(EF-S2 AC3·
    story #2603 P0 AC2·참여자 권한).

    각 필드는 제공 시만 갱신(기본값 보존). status PATCH 와 동일 참여자 게이트.
    """
    conv = (await db.execute(
        select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).scalar_one_or_none()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    requester = await _resolve_room_member(auth, org_id, db, conversation_id)
    participant = (await db.execute(
        select(ConversationParticipant.id).where(
            ConversationParticipant.conversation_id == conversation_id,
            ConversationParticipant.member_id == requester.id,
        )
    )).scalar_one_or_none()
    if participant is None:
        raise HTTPException(status_code=403, detail="Not a participant")
    await _refuse_stale_channel_seat(db, conv, requester.id)

    if body.title is not None:
        conv.title = body.title
        conv.updated_at = datetime.now(timezone.utc)
    if body.free_response is not None:
        conv.free_response = body.free_response
        conv.updated_at = datetime.now(timezone.utc)
    if body.title is not None or body.free_response is not None:
        await db.commit()
        await db.refresh(conv)

    return {"id": str(conv.id), "title": conv.title, "free_response": conv.free_response}
