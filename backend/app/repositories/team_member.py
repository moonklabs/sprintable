from __future__ import annotations

import uuid
from collections.abc import Collection
from typing import Any

from sqlalchemy import func, or_, select, text
from sqlalchemy import update as sa_update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.member import AgentProjectProfile, Member
from app.models.project_access import ProjectAccess
from app.models.team import TeamMember
from app.repositories.base import BaseRepository

# AC3-4 2-2: team_members가 projection 뷰로 강등됨 → write를 앵커 테이블로 라우팅(anchor-only).
# PATCH 필드 → 앵커 매핑(0088 뷰 정의와 정합):
#   name/avatar_url/is_active/runtime_type → members,  role/color/can_manage_members → project_access(per-project),
#   agent_config/agent_role → agent_project_profiles.
# E-CHAT-CMD S1b: runtime_type 은 에이전트 단위 식별 → canonical members 에 기록(0106 뷰가 투영).
_MEMBERS_FIELDS = {"name", "avatar_url", "is_active", "runtime_type"}
_ACCESS_FIELDS = {"role", "color", "can_manage_members"}
_PROFILE_FIELDS = {"agent_config", "agent_role"}


class TeamMemberRepository(BaseRepository[TeamMember]):
    def __init__(self, session: AsyncSession, org_id: uuid.UUID) -> None:
        super().__init__(TeamMember, session, org_id)

    async def get(self, id: uuid.UUID) -> TeamMember | None:  # type: ignore[override]
        # AC3-4 2-2: team_members가 뷰 — 휴먼은 members.id=org_member.id가 project_access 다행이라 동일
        # id로 여러 행 가능(프로젝트별). scalar_one_or_none RAISE 회피 위해 first()(에이전트는 1:1 단일행).
        # ⚠️ order_by(project_id)로 **결정적** row 선택(휴먼 multi-project 비결정성 제거 — QA 소크 안정).
        # 휴먼 project-specific(role/color)은 team-members 단일조회/PATCH 비-플로우(=project_access 그랜트
        # 경로로 관리); first()는 is_active/name(members 공통) 안전망 + RAISE 회피가 목적.
        result = await self.session.execute(
            select(TeamMember)
            .where(self._org_filter(), TeamMember.id == id)
            .order_by(TeamMember.project_id)
            .limit(1)
        )
        return result.scalars().first()

    async def list(self, limit: int = 1000, *, ids: Collection[uuid.UUID] | None = None, **filters: Any) -> list[TeamMember]:  # type: ignore[override]
        q = select(TeamMember).where(self._org_filter())
        if ids is not None:  # only these members (a room's participants), not the whole roster
            q = q.where(TeamMember.id.in_(list(ids)))
        for attr, val in filters.items():
            q = q.where(getattr(TeamMember, attr) == val)
        # standup-dup 근본 fix: team_members 는 0088 projection 뷰(members ⋈ project_access /
        # ⋈ agent_project_profiles)라 멀티프로젝트 멤버가 per-project N행이 된다. org-level
        # (project_id 미필터) 조회는 멤버 중복 → member(id) 기준 DISTINCT ON 으로 1행만 반환
        # (org-level 계약 = unique 멤버). project_id 필터 시엔 project당 1행이라 dedup 불요(무회귀).
        if "project_id" not in filters:
            q = q.distinct(TeamMember.id).order_by(TeamMember.id)
        result = await self.session.execute(q.limit(limit))
        return list(result.scalars().all())

    # ── story 5057 — an agent that holds NO project ────────────────────────────────────────────────────────────────────────────────────────
    # `team_members` is a view of (agent × project) lines, so an agent with no project (its setup never finished · its last project was deleted) has no line there: it was missing from the
    # org list and could not be switched off (404) while its `members` row stayed active and kept its NAME. These two read `members` directly — ONLY for an agent of THIS organization, not
    # deleted, that the view has NO line for (an agent that has a project is read through the view exactly as before, not one letter changed). The row comes back shaped as a `TeamMember`
    # (transient · never added to the session) with `project_id` None, so the list answer and the ownership guard take it like any other.
    # «No line in the view» is asked of the agent's own rows: the view gives a live agent a line for each profile and for each GRANTED access (its
    # third branch). Asked through the view, the anti-join cannot reach the agent's id inside the UNION and unfolds every organization's lines on
    # each call (0.8–1.9 s on a 30,000-agent database; test_projectless_means_exactly_no_line_in_the_team_members_view keeps the two equal).
    def _projectless_agent_query(self):
        from sqlalchemy.orm import aliased

        owner = aliased(Member)
        return (
            select(Member, owner.user_id.label("owner_user_id"))
            .outerjoin(owner, owner.id == Member.owner_member_id)
            .where(
                Member.org_id == self.org_id,
                Member.type == "agent",
                Member.deleted_at.is_(None),
                ~select(AgentProjectProfile.id).where(AgentProjectProfile.member_id == Member.id).exists(),
                ~select(ProjectAccess.id).where(ProjectAccess.member_id == Member.id, ProjectAccess.permission == "granted").exists(),
            )
        )

    @staticmethod
    def _as_projectless_team_member(member: Member, owner_user_id: uuid.UUID | None) -> TeamMember:
        return TeamMember(
            id=member.id, project_id=None, org_id=member.org_id, user_id=member.user_id, type="agent", name=member.name, role="member",
            avatar_url=member.avatar_url, agent_config=None, is_active=member.is_active, color="#3385f8", agent_role=None,
            message_policy_mode=member.message_policy_mode, runtime_type=member.runtime_type, fakechat_port=None, created_by=owner_user_id,
            last_seen_at=None, active_story_id=None, agent_status=None, can_manage_members=False, created_at=member.created_at, updated_at=member.updated_at,
        )

    async def count_active_agents(self) -> int:
        """The switched-on agents the org list (`?type=agent`, view + projectless) would return, counted in the database, without the
        server's own publisher («시스템 발행» is no one's hire). The chat list's «에이전트 N» button reads this instead of the whole list."""
        not_publisher_view = or_(TeamMember.runtime_type.is_(None), TeamMember.runtime_type != "system-publisher")
        in_view = select(func.count(func.distinct(TeamMember.id))).where(
            self._org_filter(), TeamMember.type == "agent", TeamMember.is_active == True, not_publisher_view  # noqa: E712
        )
        not_publisher = or_(Member.runtime_type.is_(None), Member.runtime_type != "system-publisher")
        projectless = select(func.count()).select_from(
            self._projectless_agent_query().where(Member.is_active.is_(True), not_publisher).subquery()
        )
        return int((await self.session.execute(in_view)).scalar_one()) + int((await self.session.execute(projectless)).scalar_one())

    async def get_projectless_agent(self, id: uuid.UUID) -> TeamMember | None:
        row = (await self.session.execute(self._projectless_agent_query().where(Member.id == id).limit(1))).first()
        return None if row is None else self._as_projectless_team_member(row[0], row[1])

    async def list_projectless_agents(
        self, *, is_active: bool | None = None, user_id: uuid.UUID | None = None, ids: Collection[uuid.UUID] | None = None, limit: int = 1000
    ) -> list[TeamMember]:
        q = self._projectless_agent_query()
        if ids is not None:
            q = q.where(Member.id.in_(list(ids)))
        if is_active is not None:
            q = q.where(Member.is_active.is_(is_active))
        if user_id is not None:
            q = q.where(Member.user_id == user_id)
        rows = (await self.session.execute(q.order_by(Member.id).limit(limit))).all()
        return [self._as_projectless_team_member(r[0], r[1]) for r in rows]

    async def list_org_human_members(
        self, user_id: uuid.UUID | None = None, *, include_departed: bool = False
    ) -> list[dict[str, Any]]:
        """org-level 휴먼 로스터 = **org_members SSOT 직접 해소** (S:166051f0).

        team_members 뷰(0088 = members ⋈ project_access)는 휴먼을 project_access.member_id 로
        join 하는데, 실 grant 플로우(create_project_access)는 member_id 를 NULL 로 두므로
        grant-only/owner 휴먼이 뷰에서 탈락한다 → org-level 스탠드업 로스터서 휴먼 0(상용 버그).
        여기서는 **project_access/team_members 를 일절 경유하지 않고** org_members 를 권위 소스로
        직접 열거한다. 곱연산(휴먼×프로젝트=N행) 없음 — org_member 1행/휴먼. member_id 백필 불요.

        id = org_member.id = canonical 휴먼 신원(/api/me·standup author_id·_MISSING_SQL 과 동일
        기준 → 자기 카드 편집/제출 매칭 정합). name/avatar 는 canonical members 우선, users 폴백
        (백필 갭 안전망). 반환은 TeamMemberResponse 와 호환되는 dict.

        story #3758 — email 폴백 제거(name 슬롯에 email/빈문자 지어내지 않음, 둘 다 없으면
        None 정직). `test_standup_org_roster_166051f0.py`의 noacc@ pin이 이 자리의 예전(email
        폴백) 동작을 pin하던 것이라 이 fix로 함께 뒤집힘(PO 決 2026-09-09).
        """
        # story #4303 — include_departed면 조직을 떠난 사람(org_members soft delete)도 싣는다. 옛 기록의 작성 · 담당 · 승인
        # 칸이 이름을 풀 수 있게(감사 흔적 · PO 개인정보 판단: 이름만). 떠난 행은 `departed`로 표시해 응답에서 이름 외를 비운다.
        sql = (
            "SELECT om.id AS id, om.user_id AS user_id, om.role AS role, om.created_at AS created_at, "
            "       COALESCE(NULLIF(m.name, ''), NULLIF(u.display_name, '')) AS name, m.avatar_url AS avatar_url, "
            "       (om.deleted_at IS NOT NULL) AS departed "
            "FROM org_members om "
            "JOIN users u ON u.id = om.user_id "
            "LEFT JOIN members m ON m.org_id = om.org_id AND m.user_id = om.user_id "
            "                   AND m.type = 'human' AND m.deleted_at IS NULL "
            "WHERE om.org_id = :org"
        )
        if not include_departed:
            sql += " AND om.deleted_at IS NULL"
        params: dict[str, Any] = {"org": self.org_id}
        # asyncpg 함정 회피: ':uid IS NULL' 분기 대신 Python 조건부로 필터를 붙인다
        # (feedback_asyncpg_text_traps — IS NULL 바인딩 AmbiguousParameterError).
        if user_id is not None:
            sql += " AND om.user_id = :uid"
            params["uid"] = user_id
        elif include_departed:
            # story #4303(C안) — 0075가 빠뜨린 떠난 사람의 이름 행(마이그 0414: user_id NULL · deleted_at 있음 · id = 옛 legacy id).
            # 옛 기록이 그 id를 담고 있어 여기서 같은 id로 이름을 싣는다. org_members 행이 없거나 떠난 뒤라 위 갈래엔 안 잡힌다.
            # 까디르 codex · PO 04:03Z — 모양만 보면 계정 삭제 뒤 users가 지워진 행(name에 이메일 · uuid 가능)도 잡힌다 → **옛 사람 id**인
            # 행만(0414 업 · 다운 술어와 같은 출처 · resolver의 legacy_human_member_ids와 같은 기준). 옛 테이블이 없는 DB(create_all)는 이 갈래 없음.
            from app.services.member_resolver import LEGACY_HUMAN_TABLE, legacy_table_exists

            if await legacy_table_exists(self.session):
                sql += (
                    " UNION ALL "
                    "SELECT m.id AS id, NULL::uuid AS user_id, 'member' AS role, m.created_at AS created_at, "
                    "       NULLIF(m.name, '') AS name, NULL AS avatar_url, true AS departed "
                    "FROM members m "
                    "WHERE m.org_id = :org AND m.type = 'human' AND m.user_id IS NULL AND m.deleted_at IS NOT NULL "
                    f"  AND EXISTS (SELECT 1 FROM {LEGACY_HUMAN_TABLE} tl WHERE tl.id = m.id AND tl.type = 'human')"
                )
        sql += " ORDER BY name"
        rows = await self.session.execute(text(sql), params)
        return [dict(row._mapping) for row in rows]

    async def apply_anchor_update(self, member: TeamMember, data: dict[str, Any]) -> None:
        """AC3-4 2-2: PATCH 필드를 앵커 테이블로 라우팅(anchor-only write, 레거시 team_members UPDATE 없음).

        뷰가 읽는 소스에 직접 write: members(신원·is_active) / project_access(per-project role·color·권한) /
        agent_project_profiles(에이전트 설정). JSONB(agent_config)는 ORM 컬럼 타입으로 안전 직렬화.
        """
        if "runtime_type" in data:
            # story 4717: every write that sets runtime_type comes through here (PATCH · recruit · desktop setup) — the publisher's
            # value is the server's alone (system_publisher_guard.assert_runtime_type_not_reserved)
            from app.services.system_publisher_guard import assert_runtime_type_not_reserved

            assert_runtime_type_not_reserved(data["runtime_type"])
        m_set = {k: v for k, v in data.items() if k in _MEMBERS_FIELDS}
        a_set = {k: v for k, v in data.items() if k in _ACCESS_FIELDS}
        p_set = {k: v for k, v in data.items() if k in _PROFILE_FIELDS}
        # E-MEMBER-POLICY S1: project_access.role 은 enum(owner/admin/member)만 — PATCH 로 비-enum
        # (예: 레거시 'manager')이 들어오면 0122 CHECK 위반(500) → clamp 로 정규화.
        if "role" in a_set:
            from app.services.project_auth import clamp_project_role
            # story #4340 — clamp는 레거시 **비-enum 문자열**(예 'manager') 방어용이다. None이 여기 오면 예전엔 'member'로 조용한 강등이었다 —
            # 스키마가 명시 null을 422로 막고(TeamMemberUpdate.NOT_NULL_FIELDS), 내부 호출이 None을 넘기면 강등 대신 멈춘다(fail-closed).
            if a_set["role"] is None:
                raise ValueError("team member role cannot be None — omit it to leave the role unchanged")
            a_set["role"] = clamp_project_role(a_set["role"])
        # story 4739: the ONE place a member's is_active goes false → true (PATCH · …; `deactivate` and the account delete only write false). The turn on is
        # a conditional UPDATE of its own — «WHERE is_active = false … RETURNING» is the database's own word that the row really changed, so a PATCH of an
        # agent that is already on (a name · an avatar) writes its other fields as before and signals nothing, and two requests at once signal once. A computer
        # that is waiting out an agent's refusal is told after the commit (services.desktop_relay.schedule_agent_reactivated_after_commit).
        turned_on = False
        if m_set.get("is_active") is True:
            m_set.pop("is_active")
            turned_on = (await self.session.execute(
                sa_update(Member)
                # story 5055 ③: a RETIRED agent (`deleted_at` filled — services/agent_retire.py) is never turned on: a retired name shell that read «on» would be data that lies (the road's own 409 asks first; this is the same
                # question put to the database, so a retirement that commits between that check and this UPDATE cannot be overtaken). Agents only: a person's row is not touched by this rule.
                .where(Member.id == member.id, Member.is_active.is_(False), or_(Member.type != "agent", Member.deleted_at.is_(None)))
                .values(is_active=True, updated_at=func.now())
                .returning(Member.id)
            )).first() is not None
        if m_set:
            await self.session.execute(
                sa_update(Member)
                .where(Member.id == member.id)
                .values(**m_set, updated_at=func.now())
            )
        if turned_on and member.type == "agent":
            from app.services.desktop_relay import schedule_agent_reactivated_after_commit

            await schedule_agent_reactivated_after_commit(self.session, self.org_id, member.id)
        if a_set:
            await self.session.execute(
                sa_update(ProjectAccess)
                .where(
                    ProjectAccess.member_id == member.id,
                    ProjectAccess.project_id == member.project_id,
                )
                .values(**a_set)
            )
        if p_set:
            await self.session.execute(
                sa_update(AgentProjectProfile)
                .where(AgentProjectProfile.member_id == member.id)
                .values(**p_set, updated_at=func.now())
            )
        await self.session.flush()

    async def deactivate(self, id: uuid.UUID) -> bool:
        """DELETE 대신 is_active=False soft deactivate.

        AC3-4 2-2: team_members 뷰 전환 — anchor-only. members.is_active=false로 반영(에이전트
        members.id=tm.id 1:1). 휴먼은 members.id=org_member.id라 미매치=0건(무해; 휴먼 비활성은
        org_members 경로에서 처리). 레거시 team_members UPDATE 제거(뷰는 write 불가).
        """
        member = await self.get(id)
        if member is None:
            member = await self.get_projectless_agent(id)  # story 5057 — an agent with no project: no line in the view, but a live `members` row
        if member is None:
            return False
        await self.session.execute(
            sa_update(Member).where(Member.id == id).values(is_active=False, updated_at=func.now())
        )
        return True
