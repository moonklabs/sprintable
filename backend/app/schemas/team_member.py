import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from pydantic import BaseModel, ConfigDict, computed_field, field_validator
from app.schemas.not_null_fields import RejectsExplicitNull

_ONLINE_THRESHOLD = timedelta(minutes=5)
_IDLE_THRESHOLD = timedelta(minutes=30)


class ActiveStorySummary(BaseModel):
    id: uuid.UUID
    title: str
    status: str


class TeamMemberCreate(BaseModel):
    project_id: uuid.UUID
    org_id: uuid.UUID
    type: str  # 'human' | 'agent'
    name: str
    role: str = "member"
    user_id: uuid.UUID | None = None
    avatar_url: str | None = None
    agent_config: dict[str, Any] | None = None
    color: str = "#3385f8"
    agent_role: str | None = None


class OrgAgentCreate(BaseModel):
    """org-level 에이전트 생성 요청. 단일 project 종속이 아니라 scope_mode 로 프로젝트 집합 지정.

    scope_mode='org'   → org 의 현재 모든 프로젝트에 grant (v1; 미래 프로젝트 자동 grant 는 follow-up).
    scope_mode='projects' → project_ids 에 명시한 프로젝트에만 grant (≥1 필수, 모두 org 소속).
    role 은 grant 별 부여(기본 member) — project_access.role 로 per-project 적용.
    """
    name: str
    role: str = "member"
    agent_config: dict[str, Any] | None = None
    agent_role: str | None = None
    color: str = "#3385f8"
    avatar_url: str | None = None
    scope_mode: str = "projects"  # 'org' | 'projects'
    project_ids: list[uuid.UUID] = []
    # story #2667(2026-08-15, 선생님 실환 제보) — recruit 위저드가 create→recruit를 한 흐름으로
    # 이어 부를 때(agentMode='new'), create가 즉시 발급한 키의 평문은 FE가 화면에 노출도 안 하고
    # 바로 뒤이은 recruit()의 _rotate_or_create_key가 그 키를 무고지로 rotate했다 — 사용자가 이미
    # 그 create 응답의 키를 복사해 배선했으면(예: create만 먼저 실행한 API 소비자) 무단 무효화.
    # True면 이 호출은 키를 발급하지 않는다(호출부가 뒤이어 recruit을 부를 것을 안다는 신호) —
    # recruit의 create 분기가 role-scope 바인딩된 키를 1회만 발급해 rotate 자체가 발생하지 않는다.
    # equip-skip(역할 없이 키만) 흐름은 이 플래그를 안 보내 현행(즉시 발급) 그대로.
    defer_key_issuance: bool = False


class TeamMemberUpdate(RejectsExplicitNull):
    # story #4337 — DB 칸이 NOT NULL인 필드: 생략 = 그대로 · 명시 null은 422(예전엔 저장에서 무결성 오류 500).
    # story #4340 — role: null은 예전엔 clamp_project_role(None) → member로 조용한 강등(200). 이제 422 · 생략은 그대로.
    NOT_NULL_FIELDS = frozenset({"is_active", "color", "can_manage_members", "role"})

    name: str | None = None
    role: str | None = None
    avatar_url: str | None = None
    agent_config: dict[str, Any] | None = None
    color: str | None = None
    agent_role: str | None = None
    is_active: bool | None = None
    can_manage_members: bool | None = None
    runtime_type: str | None = None  # E-CHAT-CMD S1b: 에이전트 런타임 PATCH(anchor=members)


def presence_status_of(member_type: str | None, last_seen_at: datetime | None, active_story_id: uuid.UUID | None) -> str | None:
    """S2-3 — an agent's online / idle / offline from when it was last seen (a person: None). `TeamMemberResponse.presence_status` and
    `/team-presence` (which reads the few columns it needs, not whole members) both answer with this."""
    if member_type == "human":
        return None
    if last_seen_at is None:
        return "offline"
    last = last_seen_at if last_seen_at.tzinfo is not None else last_seen_at.replace(tzinfo=timezone.utc)
    delta = datetime.now(timezone.utc) - last
    if delta <= _ONLINE_THRESHOLD:
        return "online"
    if delta <= _IDLE_THRESHOLD:
        return "idle"
    # AC7: claim 중이면 offline 강등 방지 → idle 유지
    if active_story_id is not None:
        return "idle"
    return "offline"


class TeamMemberResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    project_id: uuid.UUID | None  # story 5057 — None for an agent that holds no project (shown as «프로젝트 없음»); every other row has one
    org_id: uuid.UUID
    user_id: uuid.UUID | None = None
    type: str
    name: str | None  # story #3758 — 휴먼 org roster 분기(list_org_human_members)가 display_name 없으면 None을 정직하게 돌림(email/id 폴백 0)
    role: str
    avatar_url: str | None = None
    agent_config: dict[str, Any] | None = None
    is_active: bool
    color: str
    agent_role: str | None = None
    runtime_type: str | None = None  # E-CHAT-CMD S1b: members.runtime_type 투영(0106 뷰)
    created_by: uuid.UUID | None = None
    can_manage_members: bool = False
    created_at: datetime
    updated_at: datetime
    # S2-1: Presence 필드
    last_seen_at: datetime | None = None
    active_story_id: uuid.UUID | None = None
    agent_status: str | None = None
    # S2-4: active_story 요약 — router에서 inject
    active_story: ActiveStorySummary | None = None
    # story #2751(설계②) — 워크포스 목록 "연결 안 됨" CTA용. type='agent'에서만 의미 있다
    # (router `_inject_active_stories()`가 배치 주입 — human 행에도 False가 실릴 수 있으나
    # FE는 type='agent'에서만 이 필드를 읽는다, 소비 규약). agent_ids 목록에 없거나(빈
    # 목록 등) 함수가 아직 안 도는 단건 경로에서만 None.
    verified: bool | None = None
    # story #4129 — router `_inject_active_stories()`가 조직 내 plugin_version MAX 대비
    # 배치 주입(computed_field로는 다른 멤버 데이터에 못 닿아 이 방식). plugin_version이
    # 없는(None) 에이전트나 단건 조회 경로(주입 미실행)는 None — "낮음"이 아니라 "판단
    # 불가"로 정직하게 구분(휴리스틱 배지 금지, PO 확定).
    needs_restart: bool | None = None
    # story 4675 (F2) — the computer this agent is bound to now (the desktop setup whose live key it holds · services.
    # desktop_commands.bound_devices), batch-injected by `_inject_active_stories()`; None = no live desktop key, or a path the
    # injection does not run on (humans · single reads).
    device_name: str | None = None
    desktop_setup_id: uuid.UUID | None = None
    # story 4686 (AC3 · Yuna run-info-1014 (4)): the run profile of a DESKTOP agent (claude-code · codex) names no model — the runtime's own
    # default runs («모델 · 런타임 기본값» in the org list). True = no profile row, or a row whose model is empty · False = a model is named ·
    # None = not a desktop agent (a person · another runtime) or a path the injection does not run on. Set by the injection only.
    run_model_unset: bool | None = None

    @field_validator("run_model_unset", mode="before")
    @classmethod
    def _run_model_unset_only_from_the_injection(cls, v: object) -> object:
        """story 4686: like the two above — set by `model_copy(update=…)`, never read off the member (a test double that answers every
        attribute would hand back a mock): anything that is not a real bool reads as «not told» (None)."""
        return v if isinstance(v, bool) else None

    @field_validator("device_name", "desktop_setup_id", mode="before")
    @classmethod
    def _desktop_fields_only_from_the_injection(cls, v: object) -> object:
        """story 4675 (Kadir 5068): these two are set by `model_copy(update=…)` after validation, never read off the member.
        `from_attributes` still asks the object for them — a real ORM Member has neither (→ default), but a test double that
        answers every attribute (MagicMock) would hand back a mock and fail validation. Anything that is not a str/UUID reads
        as «not bound» (None), so every caller that validates a member object is safe, mocked or real."""
        return v if v is None or isinstance(v, (str, uuid.UUID)) else None

    # S2-3: computed presence_status — 조회 시점 실시간 계산
    @computed_field
    @property
    def presence_status(self) -> str | None:
        return presence_status_of(self.type, self.last_seen_at, self.active_story_id)

    # story #4129 — agent_config.runtime_identity(app/services/agent_anchor_sync.py
    # sync_agent_profile_presence가 씀)에서 뽑는 순수 파생값. 새 컬럼 없음(마이그레이션 0).
    def _runtime_identity_field(self, key: str) -> str | None:
        cfg = self.agent_config or {}
        runtime_identity = cfg.get("runtime_identity")
        if not isinstance(runtime_identity, dict):
            return None
        value = runtime_identity.get(key)
        return value if isinstance(value, str) else None

    @computed_field
    @property
    def client_name(self) -> str | None:
        return self._runtime_identity_field("client_name")

    @computed_field
    @property
    def client_version(self) -> str | None:
        return self._runtime_identity_field("client_version")

    @computed_field
    @property
    def plugin_version(self) -> str | None:
        return self._runtime_identity_field("plugin_version")

    @computed_field
    @property
    def session_started_at(self) -> str | None:
        return self._runtime_identity_field("session_started_at")
