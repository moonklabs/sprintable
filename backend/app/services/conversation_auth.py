"""story #1994(E-KNOWLEDGE-LINK S2) 4회차 pass — 산티아고 Blocker 2 근본수정.

3회차까지 `app/services/backlinks.py`의 `_resolve_readable_conversation_ids`는
"conversation을 이 caller가 읽을 수 있는가"를 `app/routers/conversations.py`
`_can_read_conversation`과는 **별개로** 처음부터 다시 짠 Python/SQL 조합이었다. 두 구현이
"같은 판정을 낸다"는 걸 코드 리뷰로만 신뢰했는데, 실제로는 드리프트가 있었다 — 벌크
재구현판은 후보 conversation → project_id 매핑 쿼리에 `Conversation.org_id == org_id` 필터가
없었다(Blocker 1, 4회차). "재구현 자체가 드리프트의 원인"이라는 산티아고의 근본 진단에 따라
이 모듈은 그 판정 논리를 **정확히 한 곳**에 SQLAlchemy Core 불리언 표현식으로 박아, 두
소비자가 그대로 재사용하게 한다:

  1. `conversations.py::_can_read_conversation` — 단건(list_messages/get_message/replies 등
     실 메시지 엔드포인트가 쓰는 hot path). `select(predicate)`로 단건 스칼라 조회.
  2. `backlinks.py::list_doc_backlinks` — 벌크. 이 표현식을 메인 SQL 문의 WHERE 절에 **직접
     correlate**해 심는다 — "먼저 readable conversation id 집합을 SELECT해 Python set으로
     들고 있다가 다음 SELECT의 IN 절에 넣는" 2-phase가 전혀 아니다. 후보 mention 행 하나하나가
     이 표현식으로 평가되며, doc-source join·keyset pagination과 **같은 문·같은 스냅샷**
     안에서 일어난다(TOCTOU-by-construction — 두 SELECT 사이의 revoke 윈도우 자체가 구조적으로
     존재하지 않는다. READ COMMITTED에서도 한 statement는 그 statement 실행 시작 시점의 단일
     스냅샷을 본다).

## 판정 논리(캐노니컬)

  readable(conv) ⟺ participant(conv)
                  ∨ (¬has_human_participant(conv) ∧ admin_bypass_eligible(conv))

story #4846 (E-ORG-CHAT): a room belongs to the organization and its project is a label (possibly none), so the participant branch no longer asks a
PERSON «may you reach the room's project NOW» — being in the room is what reads it. (Before: `participant ∧ project_access_valid`.) The one
intended difference for rooms that have a project: a PERSON who lost access to the project still reads the room.
An AGENT is different (owner decision, AC12): revoking an agent's access to a project is the user stopping that agent there, so in a room WITH a
project an agent participant needs its project access (`agent_project_valid`); the participant row is kept, so granting it again brings the room back.
A room without a project asks nothing more of an agent than being in it. The admin bypass is
unchanged for a room with a project (its project's admin for an agent; an org owner/admin for a person), and for a room WITHOUT a project it is
the organization's owner/admin for a person and nobody for an agent (an agent holds no organization-wide role).

- `participant`: `conversation_participants`에 caller_member_id 행이 있는가(원시 참가 행 —
  참가 당시 스냅샷).
- `has_human_participant`: 참가자 중 agent로 확정되지 않은 멤버가 하나라도 있으면 True(보수적
  — `_conversation_has_human_participant`와 동형). True면 admin-bypass 자체가 아예 적용 안
  된다(휴먼 참가 = private, 사적 DM/그룹 프라이버시 carve-out).
- `admin_bypass_eligible`: **호출부가 이미 O(1)로 해소해 넘기는 값**(bool 리터럴 또는
  correlated 표현식) — 휴먼은 org owner/admin 여부(요청당 1회), 에이전트는 그 conversation의
  project에 대한 owner/admin grant 여부(요청당 1회 bulk 집합, 후보 개수 무관). "누가 admin인가"
  는 caller-level 사실이라 O(1) 사전 계산이 가능하다 — 산티아고 Blocker 2가 근절한 건
  "conversation마다 admin 여부를 재확인/재조회하는 루프"이지, "요청 시작 시 caller의
  org-admin 여부·admin-project 집합을 정확히 1회 해소하는 것" 자체가 아니다(이건 이미
  `accessible_project_ids_in_org` 1회 호출과 동일 원칙 — doc-source 인가에도 그대로 쓰인다).

`admin_bypass_eligible`을 이 함수 내부에서 계산하지 않고 파라미터로 받는 이유: 두 소비자(단건·벌크)가 이 값을 얻는 방식이 다르다 — "판정 로직의 불리언
구조"(participant ∨ ¬human∧admin)만 SSOT면 되고, 그 안의 원자 조건을 어떻게 싸게/정확하게 구하느냐는 호출 컨텍스트의 재량이다.
"""
from __future__ import annotations

import uuid

from sqlalchemy import and_, false, or_, select, true
from sqlalchemy.sql.elements import ColumnElement

from app.models.conversation import ConversationParticipant
from app.models.member import Member
from app.models.team import TeamMember

BoolExpr = ColumnElement  # bool 스칼라를 내는 SQLAlchemy Core 표현식(가독용 별칭)


def _as_bool_expr(value: "BoolExpr | bool") -> BoolExpr:
    if isinstance(value, ColumnElement):
        return value
    return true() if value else false()


def participant_is_agent(member_id_col, org_id: uuid.UUID) -> BoolExpr:
    """story #4846 (AC11) — THE one definition of «this participant is an agent»: a `members` row of THIS organization with type `agent`. It is the identity anchor
    (`team_members` is only a view over it that also needs a project profile / grant): an agent whose only project was deleted loses those rows and with them its place
    in the view, and a room of agents would then read as a room with a person in it (hidden from an admin's agents-only view, closed to the owner's bypass). Anything
    that is not confirmed here — an orphan id, a row of another organization, a person — counts as a PERSON (the conservative rule of «who is in the room»).
    The readable predicate, the single-room check (`_conversation_has_human_participant`) and the bulk one (`_conversations_with_human_participant`) all use this."""
    return (
        select(1)
        .where(Member.id == member_id_col, Member.org_id == org_id, Member.type == "agent")
        .exists()
    )


def conversation_readable_predicate(
    conv_id_col: ColumnElement,
    *,
    caller_member_id: uuid.UUID,
    org_id: uuid.UUID,
    admin_bypass_eligible: "BoolExpr | bool",
    agent_project_valid: "BoolExpr | bool" = True,
) -> BoolExpr:
    """canonical read predicate — 모듈 docstring 참조. 이 함수가 SSOT, 나머지는 전부 소비자.

    `conv_id_col`: 이미 **호출부가 org로 스코프한** conversation id 컬럼/리터럴(예: 단건 호출은
    `literal(conversation_id)`, 벌크 호출은 `Conversation.id` — 단 후자는 반드시 caller의
    JOIN이 `Conversation.org_id == org_id`를 ON절에 명시한 뒤여야 한다). 이 함수 자체는 org
    경계를 검증하지 않는다 — 그건 산티아고 Blocker 1의 fix이자 호출부의 책임이고, 현재 두
    소비자 모두 이미 그렇게 한다.

    `caller_member_id`: `conversation_participants.member_id`/`project_access.member_id`가
    실제로 참조하는 값(휴먼=team_member 뷰 투영 id=members.id, 에이전트=members.id 직접).

    `admin_bypass_eligible`: bool 리터럴 또는 correlated `ColumnElement[bool]` 둘 다 허용(단건은 보통 전자, 벌크는 후자).
    """
    is_participant = (
        select(1)
        .where(
            ConversationParticipant.conversation_id == conv_id_col,
            ConversationParticipant.member_id == caller_member_id,
        )
        .exists()
    )
    # 보수적: agent로 확정되지 않은 참가자는 human 취급(`_conversation_has_human_participant`/
    # `_conversations_with_human_participant`와 동형 — grant-only/미앵커 휴먼도 human으로 간주).
    has_human_participant = (
        select(1)
        .where(
            ConversationParticipant.conversation_id == conv_id_col,
            ~participant_is_agent(ConversationParticipant.member_id, org_id),
        )
        .exists()
    )

    abe = _as_bool_expr(admin_bypass_eligible)

    return or_(
        and_(is_participant, _as_bool_expr(agent_project_valid), channel_project_valid(conv_id_col, caller_member_id=caller_member_id, org_id=org_id)),
        and_(~has_human_participant, abe),
    )


def channel_project_valid(conv_id_col, *, caller_member_id: uuid.UUID, org_id: uuid.UUID) -> BoolExpr:
    """story #5032 (C2) — the «project channel» atom of the predicate: a room that is NOT a project's channel asks nothing (true — every other room keeps the 4846 rule); a project's CHANNEL
    is read only by someone who holds its project NOW — a person or an agent alike — and a channel whose project is gone (`project_id` NULL: the project was deleted, the FK is SET NULL) is
    read by nobody through a participant row. The seat in the channel is kept in step with the access (grant → seat · revoke → unseat), but the read does not trust the seat alone: a seat that
    outlived its access (a failed unseat · an old row · the project deleted · a person removed from the organization and then seated again) reads nothing. The same `_project_access_predicate`
    as `has_project_access`; the caller's user id is the member's `user_id` (an agent has none: its member id is the id access is asked with)."""
    from sqlalchemy import func, literal
    from sqlalchemy.orm import aliased

    from app.models.conversation import Conversation
    from app.services.project_auth import _project_access_predicate

    ch = aliased(Conversation)
    cm = aliased(Member)
    # the id access is asked with: the member's user (a person's `members` anchor), else — a grant-only person has only the org seat, whose id IS their member id — the seat's user, else the id itself (an agent)
    from app.models.project import OrgMember

    om = aliased(OrgMember)
    access_id = func.coalesce(
        select(cm.user_id).where(cm.id == caller_member_id).scalar_subquery(),
        select(om.user_id).where(om.id == caller_member_id, om.deleted_at.is_(None)).scalar_subquery(),
        literal(caller_member_id, type_=cm.id.type),
    )
    is_channel = select(1).where(ch.id == conv_id_col, ch.is_project_channel.is_(True)).exists()
    holds_project = (
        select(1)
        .where(
            ch.id == conv_id_col,
            ch.is_project_channel.is_(True),
            ch.project_id.is_not(None),
            _project_access_predicate(ch.project_id, user_id=access_id, org_id=org_id),
        )
        .exists()
    )
    return or_(~is_channel, holds_project)


async def members_holding_channel_project(db, *, is_project_channel: bool, project_id: uuid.UUID | None, org_id: uuid.UUID, member_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    """story #5032 (C2) — of these members (`members.id`), those that may be in / sent the words of THIS room: all of them for a room that is not a project's channel; for a channel, the ones that
    hold its project now (a channel with no project: none). The delivery, the mention's admission, «add a participant» and the send ask this ONE question — the same one the read predicate's
    `channel_project_valid` asks in SQL."""
    if not member_ids:
        return set()
    if not is_project_channel:
        return set(member_ids)
    if project_id is None:
        return set()
    from sqlalchemy import and_, case, column, func, or_, values
    from sqlalchemy.dialects.postgresql import UUID as PG_UUID
    from sqlalchemy.orm import aliased

    from app.models.project import OrgMember
    from app.services.project_auth import chunks_of_access_ids, project_access_holders

    # TWO statements for a channel (up to `ACCESS_CHUNK_SIZE` members; one more pair per further chunk — story 5049; it was one per member): (1) who each member is for the access question, (2) which of those ids hold the project — the same predicate as `has_project_access`,
    # set-based (`project_access_holders`). (1): the id access is asked with is the member's USER (a person's `members` anchor), else the member's own id (an agent); a grant-only person has the org seat and no
    # `members` anchor — the seat's id IS their member id and access is asked with the seat's user. The anchor wins when both exist; a seat that was deleted is nobody.
    anchor, seat = aliased(Member), aliased(OrgMember)
    ids: dict[uuid.UUID, uuid.UUID] = {}
    for chunk in chunks_of_access_ids(member_ids):  # one statement per chunk (a channel is one chunk: see `ACCESS_CHUNK_SIZE`)
        cand = values(column("mid", PG_UUID(as_uuid=True)), name="cand").data([(m,) for m in chunk])
        rows = (await db.execute(
            select(cand.c.mid, case((anchor.id.is_not(None), func.coalesce(anchor.user_id, anchor.id)), else_=seat.user_id))
            .select_from(cand)
            .outerjoin(anchor, and_(anchor.id == cand.c.mid, anchor.org_id == org_id))
            .outerjoin(seat, and_(seat.id == cand.c.mid, seat.org_id == org_id, seat.deleted_at.is_(None)))
            .where(or_(anchor.id.is_not(None), seat.id.is_not(None)))
        )).all()
        ids.update({mid: access_id for mid, access_id in rows})
    holders = await project_access_holders(db, project_id, org_id, set(ids.values()))
    return {mid for mid, access_id in ids.items() if access_id in holders}


async def members_holding_rooms_channel_project(db, conversation_id: uuid.UUID, org_id: uuid.UUID, member_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    """`members_holding_channel_project` for a room known by its id (one read of the room's two columns)."""
    from app.models.conversation import Conversation

    if not member_ids:
        return set()

    async def _compute() -> set[uuid.UUID]:
        row = (await db.execute(
            select(Conversation.is_project_channel, Conversation.project_id).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
        )).first()
        if row is None:
            return set()
        return await members_holding_channel_project(db, is_project_channel=bool(row[0]), project_id=row[1], org_id=org_id, member_ids=member_ids)

    # story 5120: the same room asked about the same recipients by three callers of one send — kept for the length of the send (callers get a copy)
    from app.services.request_memo import remember

    return set(await remember(db, ("rooms_channel_project_holders", conversation_id, org_id, frozenset(member_ids)), _compute))


async def conversation_project(db, conversation_id: uuid.UUID, org_id: uuid.UUID) -> tuple[bool, uuid.UUID | None]:
    """story #4846 — `(exists, project_id)` of an organization's conversation. A room may have no project, so «project_id is None» no longer
    means «no such room»: callers that used `scalar_one_or_none()` of the project id as an existence test must ask here."""
    from app.models.conversation import Conversation

    row = (await db.execute(
        select(Conversation.id, Conversation.project_id).where(Conversation.id == conversation_id, Conversation.org_id == org_id)
    )).first()
    return (False, None) if row is None else (True, row[1])


async def agent_project_valid_for_room(db, *, caller_is_agent: bool, caller_id: uuid.UUID, conv_project_id: uuid.UUID | None, org_id: uuid.UUID) -> bool:
    """AC12 — the `agent_project_valid` atom of the predicate for ONE caller: true for a person and for a room without a project; for an agent in a room
    with a project, whether the agent has that project NOW (the one `has_project_access`)."""
    if not caller_is_agent or conv_project_id is None:
        return True
    from app.services.project_auth import has_project_access

    return bool(await has_project_access(db, caller_id, conv_project_id, org_id))


def agent_room_admin_bypass(conv_project_id: uuid.UUID | None, *, caller_id, org_id: uuid.UUID) -> BoolExpr:
    """The agent branch of `admin_bypass_eligible`: an owner/admin grant on the room's project; a room without a project has none (an agent holds
    no organization-wide role)."""
    from sqlalchemy import literal

    from app.services.project_auth import project_admin_valid_correlated

    if conv_project_id is None:
        return false()
    return project_admin_valid_correlated(literal(conv_project_id), caller_id=caller_id, org_id=org_id)


async def socket_owner_is_in_org(db, *, org_id: uuid.UUID, member_id: uuid.UUID, access_user_id: uuid.UUID, via_agent_key: bool) -> bool:
    """story #4846 — the same fact REST's `_resolve_member` establishes before it asks the predicate: the caller is someone of THIS organization (an
    agent: its team_members row; a person: a team_members row of the organization or a live org_members row). The participant row alone is not
    enough — a person who left the organization may still have one — and before this story the project-access atom answered it for the socket."""
    from app.models.project import OrgMember

    if via_agent_key:
        return (await db.execute(
            select(1).where(TeamMember.id == member_id, TeamMember.org_id == org_id).limit(1)
        )).first() is not None
    in_team = (await db.execute(
        select(1).where(TeamMember.user_id == access_user_id, TeamMember.org_id == org_id).limit(1)
    )).first() is not None
    if in_team:
        return True
    return (await db.execute(
        select(1).where(OrgMember.org_id == org_id, OrgMember.user_id == access_user_id, OrgMember.deleted_at.is_(None)).limit(1)
    )).first() is not None


async def socket_can_read_conversation(
    db,
    conversation_id: uuid.UUID,
    org_id: uuid.UUID,
    *,
    member_id: uuid.UUID,
    access_user_id: uuid.UUID,
    via_agent_key: bool,
) -> bool:
    """story #4775 — may THIS socket's person/agent be sent a line of this conversation?  The same question REST answers for
    `GET /conversations/{id}/messages` (`routers/conversations.py::_can_read_conversation`), asked with what a socket knows about its owner
    instead of an `AuthContext`: the boolean structure is the one SSOT above (`conversation_readable_predicate`), the admin-bypass atom the one
    correlated pair (`org_admin_valid_correlated` for a person, `agent_room_admin_bypass` for an agent key) — nothing is re-derived here.

    `member_id` is what `conversation_participants.member_id` holds for the socket's owner; `access_user_id` is the person's user id (the
    agent's member id for a key socket). A total predicate: any failure answers False (a line is only ever
    sent to a socket that was positively found allowed).
    """
    from sqlalchemy import literal

    from app.services.project_auth import org_admin_valid_correlated

    try:
        found, conv_project_id = await conversation_project(db, conversation_id, org_id)
        if not found:
            return False
        if not await socket_owner_is_in_org(
            db, org_id=org_id, member_id=member_id, access_user_id=access_user_id, via_agent_key=via_agent_key,
        ):
            return False
        admin_bypass_eligible = (
            agent_room_admin_bypass(conv_project_id, caller_id=member_id, org_id=org_id)
            if via_agent_key
            else org_admin_valid_correlated(caller_id=access_user_id, org_id=org_id)
        )
        predicate = conversation_readable_predicate(
            literal(conversation_id),
            caller_member_id=member_id,
            org_id=org_id,
            admin_bypass_eligible=admin_bypass_eligible,
            agent_project_valid=await agent_project_valid_for_room(
                db, caller_is_agent=via_agent_key, caller_id=access_user_id, conv_project_id=conv_project_id, org_id=org_id,
            ),
        )
        return bool((await db.execute(select(predicate))).scalar_one())
    except Exception:  # noqa: BLE001 — total predicate: «cannot tell» is «no»
        import logging

        logging.getLogger(__name__).warning("socket_can_read_conversation failed conversation=%s", conversation_id, exc_info=True)
        return False


async def readable_room_clause(db, org_id: uuid.UUID, auth) -> BoolExpr:
    """story #4846 (AC14) — «this caller may read this room» as a clause over the `Conversation` columns: the SAME predicate as every read (`conversation_readable_predicate`),
    in the correlated bulk form `backlinks.py` uses, for the roads that carry a room's WORDS outside the room's own routes — the activity stream and the activity log copy a message
    (its text, its preview) into a row that is filtered by PROJECT access, so a member of the room's project who is not in the room read what it says there. Use it inside an
    EXISTS / IN that selects from `Conversation` (join the row's room to it first). A caller who cannot be resolved reads no room (`false()`), as the backlinks do."""
    from app.services.backlinks import _chat_predicate_inputs  # lazy: backlinks imports this module
    from app.models.conversation import Conversation
    from app.services.project_auth import org_admin_valid_correlated, project_access_valid_correlated, project_admin_valid_correlated

    caller_member_id, is_api_key = await _chat_predicate_inputs(db, org_id, auth)
    if caller_member_id is None:
        return false()
    uid = uuid.UUID(str(auth.user_id))
    admin_bypass_eligible = (
        project_admin_valid_correlated(Conversation.project_id, caller_id=caller_member_id, org_id=org_id)
        if is_api_key
        else org_admin_valid_correlated(caller_id=uid, org_id=org_id)
    )
    return conversation_readable_predicate(
        Conversation.id,
        caller_member_id=caller_member_id,
        org_id=org_id,
        admin_bypass_eligible=admin_bypass_eligible,
        agent_project_valid=(
            or_(Conversation.project_id.is_(None), project_access_valid_correlated(Conversation.project_id, caller_id=uid, org_id=org_id))
            if is_api_key else True
        ),
    )


def member_reads_room_clause(room_id_col, *, org_id: uuid.UUID, member_id, is_agent: bool) -> BoolExpr:
    """story #5032 (C2) — «may THIS member (not a request's caller: the agent whose seat a server road reads for) still read this room?», as ONE clause: the single definition both forms come from —
    `member_reads_room_now` (a statement on one room id) and the A2A list (a condition on `A2ATask.context_id`) — so the two cannot disagree. For the roads that hand a room's words back from a stored seat
    (the A2A task's reply). Asked the way the A2A road itself knows the agent:
      · the member has a participant row in the room;
      · an AGENT is active (no `team_members` / `members` row of it says otherwise — whether or not the room has a project) and, when the room has a project, that project is one of ITS active `team_members` rows
        (a grant or a profile — not the `members`-only `has_project_access`: a task room is made with the project of such a row, and an agent placed by profile alone must keep reading its own task);
      · a project's channel: its project is held NOW (`channel_project_valid`, the read predicate's own atom).
    Revoking the agent's project removes both its rows (a grant and its profile), so a task of a project the agent lost reads nothing."""
    from sqlalchemy import exists
    from sqlalchemy.orm import aliased

    from app.models.conversation import Conversation

    c = aliased(Conversation)
    conditions = [
        c.id == room_id_col,
        c.org_id == org_id,
        exists().where(ConversationParticipant.conversation_id == c.id, ConversationParticipant.member_id == member_id),
        channel_project_valid(c.id, caller_member_id=member_id, org_id=org_id),
    ]
    if is_agent:
        am = aliased(Member)
        conditions += [
            ~exists().where(TeamMember.id == member_id, TeamMember.is_active.is_(False)),
            ~exists().where(am.id == member_id, am.is_active.is_(False)),
            or_(
                c.project_id.is_(None),
                exists().where(
                    TeamMember.id == member_id, TeamMember.org_id == org_id, TeamMember.project_id == c.project_id, TeamMember.is_active.is_(True),
                ),
            ),
        ]
    return select(c.id).where(*conditions).exists()


async def member_reads_room_now(db, *, conversation_id: uuid.UUID, org_id: uuid.UUID, member_id: uuid.UUID, is_agent: bool) -> bool:
    """`member_reads_room_clause` asked of one room id (a room of another organization, or none, reads nothing)."""
    from sqlalchemy import literal

    clause = member_reads_room_clause(literal(conversation_id, type_=ConversationParticipant.conversation_id.type), org_id=org_id, member_id=member_id, is_agent=is_agent)
    return bool((await db.execute(select(clause))).scalar_one())
