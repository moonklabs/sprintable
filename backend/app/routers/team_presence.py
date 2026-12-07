"""eb1a8f95: 팀 presence 집계 API — FE presence 패널이 소비할 단일 계약.

2축을 에이전트별로 합쳐 org-level 단일 응답 제공(채팅 밖 at-a-glance 가용성 표시):
- presence_status: online/idle/offline = 연결 축(P1 `team_members`·last_seen_at 도출 재사용)
- working: 작업 축(P2 `chat_presence` 를 **전 conversation 횡단 집계** — 어디든 working 이면 true)

선생님 B 결정: working 은 **여부만**(boolean) — for-whom(어느 conversation·누구와) 미포함.
⚠️ working 집계는 멀티인스턴스 per-instance best-effort(`chat_presence` in-memory 한계 동일).
마이그 불요(읽기 집계).

응답 계약(FE 정합):
  GET /api/v2/team-presence → [
    {member_id, name, avatar_url, agent_role, runtime_type,
     presence_status: "online"|"idle"|"offline", working: bool,
     active_story: {id,title,status}|null}
  ]
"""
from __future__ import annotations

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id
from app.dependencies.database import get_db
from app.schemas.team_member import ActiveStorySummary, presence_status_of
from app.services import chat_presence

router = APIRouter(prefix="/api/v2/team-presence", tags=["team-presence", "Organization"])


class TeamPresenceItem(BaseModel):
    member_id: uuid.UUID
    name: str
    avatar_url: str | None = None
    agent_role: str | None = None
    runtime_type: str | None = None
    presence_status: str | None = None  # "online" | "idle" | "offline"
    working: bool = False  # B: 여부만 — 어느 conversation 이든 working 이면 true
    active_story: ActiveStorySummary | None = None
    # story 4675 (F2) — the computer the agent is bound to now (null = no live desktop key) · from the same injection as /team-members
    device_name: str | None = None
    desktop_setup_id: uuid.UUID | None = None


@router.get("", response_model=list[TeamPresenceItem])
async def get_team_presence(
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> list[TeamPresenceItem]:
    """org 전 에이전트의 presence_status(연결) + global working(작업) 집계.

    Reads only the columns the answer carries (100 people x 20 agents in one org: every tab asks this on mount and on each stream
    reconnect, and building whole members — their JSONB config, the «verified» / plugin-version / run-profile checks of the org list —
    cost ~50 ms of backend CPU for 1,000 agents, most of it for fields this answer never had). The same rules as `/team-members`:
    presence from `presence_status_of` with the Redis online override, «지금 하는 스토리» only from the caller's projects (#4350),
    the bound computer from `bound_devices` (4675)."""
    from sqlalchemy import select

    from app.models.pm import Story
    from app.models.team import TeamMember
    from app.services import presence_online
    from app.services.desktop_commands import bound_devices
    from app.services.project_auth import accessible_project_ids_in_org

    # the view has one line per (agent, project): one per agent, the same 1,000 cap and order as TeamMemberRepository.list
    agents = (await session.execute(
        select(TeamMember.id, TeamMember.type, TeamMember.name, TeamMember.avatar_url, TeamMember.agent_role, TeamMember.runtime_type,
               TeamMember.last_seen_at, TeamMember.active_story_id)
        .where(TeamMember.org_id == org_id, TeamMember.type == "agent", TeamMember.is_active.is_(True))
        .distinct(TeamMember.id).order_by(TeamMember.id).limit(1000)
    )).all()
    ids = [a.id for a in agents]

    stories: dict[uuid.UUID, Story] = {}
    story_ids = {a.active_story_id for a in agents if a.active_story_id}
    if story_ids:
        accessible = await accessible_project_ids_in_org(session, uuid.UUID(auth.user_id), org_id)
        rows = await session.execute(
            select(Story.id, Story.title, Story.status).where(Story.id.in_(story_ids), Story.project_id.in_(list(accessible)))
        )
        stories = {r.id: r for r in rows.all()}
    online_map = await presence_online.get_online_map(ids)
    devices = await bound_devices(session, org_id=org_id, member_ids=ids)
    working_ids = await chat_presence.working_member_ids()

    out = []
    for a in agents:
        last_seen = a.last_seen_at
        if (ts := online_map.get(str(a.id))):
            try:
                last_seen = datetime.fromisoformat(ts)
            except (ValueError, TypeError):
                pass
        s = stories.get(a.active_story_id) if a.active_story_id else None
        bound = devices.get(a.id)
        out.append(TeamPresenceItem(
            member_id=a.id,
            name=a.name,
            avatar_url=a.avatar_url,
            agent_role=a.agent_role,
            runtime_type=a.runtime_type,
            presence_status=presence_status_of(a.type, last_seen, a.active_story_id),
            working=str(a.id) in working_ids,
            active_story=ActiveStorySummary(id=s.id, title=s.title, status=s.status) if s else None,
            device_name=bound["device_name"] if bound else None,
            desktop_setup_id=bound["setup_id"] if bound else None,
        ))
    return out
