import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, computed_field, field_validator

from app.core.datetime_query import OffsetDatetime
from app.schemas.attachment import validate_attachment_url
from app.schemas.not_null_fields import RejectsExplicitNull

_METRIC_SOURCES = frozenset({"internal_ops", "ga4", "manual"})
_METRIC_DIRECTIONS = frozenset({"up", "down"})
# GA4 지원 지표명 (모르는 지표 → pending 가드)
_GA4_SUPPORTED_METRICS = frozenset({
    "activeUsers", "newUsers", "sessions", "conversions", "eventCount", "screenPageViews",
})


def _validate_metric_definition(v: dict | None) -> dict | None:
    """metric_definition 구조 검증.

    공통 필수: {metric, source, target, direction}
    GA4 추가 필수: {property_id, ga4_metric, date_range_days}
    """
    if v is None:
        return v
    missing = {"metric", "source", "target", "direction"} - v.keys()
    if missing:
        raise ValueError(f"metric_definition에 필수 키 누락: {missing}")
    # story 4911 — 값이 리스트/객체면 `in frozenset`이 TypeError(unhashable)로 터져 pydantic이 안 감싸고 500이 됐다. 문자열인지 먼저 본다.
    if not isinstance(v["source"], str) or v["source"] not in _METRIC_SOURCES:
        raise ValueError(f"metric_definition.source must be one of {_METRIC_SOURCES}")
    if not isinstance(v["direction"], str) or v["direction"] not in _METRIC_DIRECTIONS:
        raise ValueError(f"metric_definition.direction must be one of {_METRIC_DIRECTIONS}")
    # GA4 전용 필드 검증 (E-OUTCOME-LOOP S5)
    if v["source"] == "ga4":
        ga4_missing = {"property_id", "ga4_metric", "date_range_days"} - v.keys()
        if ga4_missing:
            raise ValueError(f"GA4 metric_definition에 필수 키 누락: {ga4_missing}")
        if not isinstance(v["ga4_metric"], str) or v["ga4_metric"] not in _GA4_SUPPORTED_METRICS:
            raise ValueError(f"ga4_metric must be one of {_GA4_SUPPORTED_METRICS}")
        if not isinstance(v["date_range_days"], int) or v["date_range_days"] <= 0:
            raise ValueError("date_range_days must be a positive integer")
    return v

STORY_STATUSES = ("backlog", "ready-for-dev", "in-progress", "in-review", "done")
STATUS_TRANSITIONS: dict[str, str] = {
    "backlog": "ready-for-dev",
    "ready-for-dev": "in-progress",
    "in-progress": "in-review",
    "in-review": "done",
}


# E-FILE S4: 보드 스토리 첨부. GCS 기록은 FE-proxy(uploadToGcs), BE는 URL+메타만 저장(chat 동형).
_MAX_STORY_ATTACHMENTS = 10
_MAX_ATTACHMENT_SIZE = 100 * 1024 * 1024  # 100MB


class StoryAttachment(BaseModel):
    url: str           # FE-proxy 업로드 객체 url(https GCS 또는 canonical bare path·provider 추상)
    name: str          # 원본 파일명
    content_type: str  # MIME
    size: int          # 바이트
    # E-STORAGE-SSOT S7: asset registry row id(denorm·catch#4). asset_links=SSOT·이 필드=denorm.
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
            # story #2044 AC4: "몇 개/몇 바이트가 넘었는지" 실측값을 메시지에 싣는다 — 상한만
            # 적으면 호출자가 자기 요청의 어느 첨부가 얼마나 초과했는지 재계산해야 한다.
            raise ValueError(f"attachment too large: {v} bytes (max {_MAX_ATTACHMENT_SIZE} bytes)")
        return v


def _limit_story_attachments(v: list) -> list:
    if v is not None and len(v) > _MAX_STORY_ATTACHMENTS:
        raise ValueError(f"too many attachments: {len(v)} (max {_MAX_STORY_ATTACHMENTS})")
    return v


class StoryCreate(BaseModel):
    project_id: uuid.UUID
    org_id: uuid.UUID
    title: str
    epic_id: uuid.UUID | None = None
    sprint_id: uuid.UUID | None = None
    assignee_id: uuid.UUID | None = None
    # E-BOARD S5: 복수 assignee. 미지정(None)이면 assignee_id 단독 동작(back-compat).
    assignee_ids: list[uuid.UUID] | None = None
    # P0-03(doc trust-pipeline-be-design §5): Human owner(assignee와 별도 책임 필드). 라우터가
    # write-time에 human 강제(비-human 지정 시 400).
    human_owner_member_id: uuid.UUID | None = None
    # P0-05 후속(doc scope-violation-signal-design §3): 착수 시점 자발적 선언 파일-경로 글롭.
    # 미지정(None) = 판정 무신호(scope_violation 항상 False).
    declared_scope_paths: list[str] | None = None
    # E-FILE S4: 보드 스토리 첨부 (기본 [], 최대 10).
    attachments: list[StoryAttachment] = []
    meeting_id: uuid.UUID | None = None
    # story #2267(C-9): 이 스토리가 «무엇에서» 만들어졌는지(출처) — 선택. epic_id/sprint_id/
    # meeting_id(컨테이너·재배정 가능)와 다른 축이다. 제공되면 entity_references에
    # relation='created_from' 한 줄이 생성 시점에 자동으로 남는다(불변 — 이후 컨테이너가
    # 바뀌어도 이 사실은 안 흔들린다). ⛔둘 다 지정해야 유효(하나만 있으면 무시).
    origin_type: str | None = None
    origin_id: uuid.UUID | None = None
    status: str = "backlog"
    priority: str = "medium"
    story_points: int | None = None
    description: str | None = None
    acceptance_criteria: str | None = None
    position: int | None = None
    # harness P1 — [TEMP-QA] titles are rejected unless this is true (app.services.temp_qa).
    is_excluded: bool = False
    # E-OUTCOME-LOOP: 의도 필드
    success_hypothesis: str | None = None
    metric_definition: dict[str, Any] | None = None
    measure_after: OffsetDatetime | None = None

    @field_validator("metric_definition")
    @classmethod
    def validate_metric_definition(cls, v: dict | None) -> dict | None:
        return _validate_metric_definition(v)

    @field_validator("attachments")
    @classmethod
    def _check_attachments(cls, v):
        return _limit_story_attachments(v)


class StoryUpdate(RejectsExplicitNull):
    # story #4337 — DB 칸이 NOT NULL인 필드: 생략 = 그대로 · 명시 null은 422(예전엔 저장에서 무결성 오류 500).
    NOT_NULL_FIELDS = frozenset({"title", "priority", "is_excluded"})

    title: str | None = None
    epic_id: uuid.UUID | None = None
    sprint_id: uuid.UUID | None = None
    assignee_id: uuid.UUID | None = None
    # E-BOARD S5: 복수 assignee. 미지정(None)이면 join 미변경(back-compat).
    assignee_ids: list[uuid.UUID] | None = None
    # P0-03(doc trust-pipeline-be-design §5): Human owner. 미지정(exclude_unset)이면 변경 안 함.
    human_owner_member_id: uuid.UUID | None = None
    # P0-05 후속(doc scope-violation-signal-design §3): exclude_unset이면 변경 안 함. 명시 []/null로
    # 해제 가능(story.declared_scope_changed 감사 이벤트가 라우터에서 old/new 기록).
    declared_scope_paths: list[str] | None = None
    # E-FILE S4: 보드 스토리 첨부. 미지정(None)이면 변경 안 함(back-compat).
    attachments: list[StoryAttachment] | None = None
    meeting_id: uuid.UUID | None = None
    priority: str | None = None
    story_points: int | None = None
    description: str | None = None
    acceptance_criteria: str | None = None
    # story #2254(그라운딩 doc e5bc0789, 2026-08-25) — 서버측 원자적 이어붙이기(클라
    # read-modify-write 경합 자체를 제거, #2254 사고의 근본원인). plain description/
    # acceptance_criteria와 동시 지정은 422(모호성 거부 — stories.py::update_story).
    description_append: str | None = None
    acceptance_criteria_append: str | None = None
    # story #2254 — 직전 값(previous_description/previous_acceptance_criteria)과 현재값을
    # swap. True면 되돌리기 자체도 되돌릴 수 있게(1-depth). plain/append와 동시 지정 시 422.
    restore_description: bool = False
    restore_acceptance_criteria: bool = False
    position: int | None = None
    # E-OUTCOME-LOOP: 의도 필드 (Update 허용)
    success_hypothesis: str | None = None
    metric_definition: dict[str, Any] | None = None
    measure_after: OffsetDatetime | None = None
    # outcome_status/outcome_result는 Update 제외 — 채점잡 전용
    # E-CAGE-REFEREE P1: 오염 마킹 (PO 직접 플래그, 자동 대량 마킹 금지)
    is_excluded: bool | None = None
    # ⛔story #2346 AC7(2026-07-30, PO 판정 — 「사람 세기」에서 「기계 게이트」로 격상): 긴
    # 텍스트 필드(description·acceptance_criteria)가 절반 이상 줄면 기본 거부한다(오늘 3건
    # 모두 -80%대 급감 — 정당한 축약이면 이 플래그로 명시 승인한다).
    allow_shrink: bool = False
    # story #2868(P0, 실사고 — 2752 본문 유실): docs.py가 이미 가진 낙관적 동시성(151e05f1)을
    # stories에도 동형 이식한다("쌍둥이 체계 약한 쪽이 실제 수준" — docs가 강한 쪽, stories가
    # 약한 쪽이었다). expected_updated_at 제공 시 BE가 현재 updated_at과 exact match 검사 →
    # 불일치면 409(opt-in·미제공=무체크 하위호환). force_overwrite=True면 검사 우회(last-write-
    # wins 의도적). ⚠️ 이 2필드는 strip 금지(BE 수용, docs.py와 동일 주의).
    expected_updated_at: OffsetDatetime | None = None
    force_overwrite: bool | None = None

    @field_validator("metric_definition")
    @classmethod
    def validate_metric_definition(cls, v: dict | None) -> dict | None:
        return _validate_metric_definition(v)

    @field_validator("attachments")
    @classmethod
    def _check_attachments(cls, v):
        return _limit_story_attachments(v)


class StoryStatusUpdate(BaseModel):
    status: str


class StoryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    # story 9ac9b80f(FR·대표요청): 프로젝트 스코프 사람-읽는 #N — id(UUID)는 canonical 유지,
    # 이건 additive 참조 편의 필드(project_id 내에서만 유일, 서버 채번·client-settable 아님).
    # int | None: 실 생성 경로(REST API·oss_seed)는 항상 채번하지만, 레포지토리를 우회해 직접
    # ORM construct하는 기존 테스트 fixture(이 스토리와 무관한 다른 에픽들) 행은 null일 수 있다.
    story_number: int | None = None
    project_id: uuid.UUID
    org_id: uuid.UUID
    epic_id: uuid.UUID | None = None
    sprint_id: uuid.UUID | None = None
    assignee_id: uuid.UUID | None = None
    # E-BOARD S5: 복수 assignee. join 테이블 멤버. 레거시 행은 [assignee_id] 폴백.
    assignee_ids: list[uuid.UUID] = []
    # P0-03(doc trust-pipeline-be-design §5): Human owner — 실 컬럼(ORM 그대로 노출).
    human_owner_member_id: uuid.UUID | None = None
    # P0-05 후속(doc scope-violation-signal-design §3): 실 컬럼(ORM 그대로 노출).
    declared_scope_paths: list[str] | None = None

    @field_validator("declared_scope_paths", mode="before")
    @classmethod
    def _coerce_declared_scope_paths(cls, v):
        return v if isinstance(v, list) else None
    # agent_delegate_ids: assignee_ids를 Member.type=="agent"로 필터한 파생 뷰(신규 저장 0) —
    # ORM 컬럼 아님·라우터가 model_validate 前 transient attr로 세팅(assignee_ids 패턴 동형).
    agent_delegate_ids: list[uuid.UUID] = []

    @field_validator("agent_delegate_ids", mode="before")
    @classmethod
    def _coerce_agent_delegate_ids(cls, v):
        return v if isinstance(v, list) else []
    # story #2315 AC1: 채팅 write 응답의 `references{stored, dropped[]}` 사이드밴드(#2294)와
    # 같은 모양 — story PATCH도 description·acceptance_criteria에서 reconcile_entity_
    # references를 돌리는데(#2599) 그 결과를 응답이 말 안 하던 형제 비대칭을 닫는다.
    # ORM 컬럼 아님·update_story가 model_validate 前 transient attr로 세팅(agent_delegate_ids
    # 패턴 동형) — GET/list 등 다른 경로는 세팅하지 않으므로 기본값 None으로 빠진다.
    # ⛔읽기 경로의 참조 노출은 별건이다(#2262 AC9③) — 여기의 null은 "그 스토리에 참조가
    # 없다"가 아니라 "이 응답이 그것을 안 싣는다"는 뜻이다(오르테가 판정 2026-07-29 아침 —
    # 채팅 GET도 같은 침묵이라 새로고침한 메시지가 어느 참조가 걸렸는지 원리적으로 말 못
    # 하는 것과 동일 갭). 이 필드 하나로 "참조가 걸렸었는지"를 되살릴 수 없다.
    references: dict | None = None
    # story #2328(C-11 ㉡층, 유나 규격 2026-07-29) — GET /api/stories?boost_candidates_from=
    # 가 붙었을 때만 채워진다(다른 모든 경로는 기본값 False/None으로 빠진다 — agent_delegate_
    # ids 패턴 동형, ORM 컬럼 아님, 라우터가 model_validate 前 transient attr로 세팅).
    # ⛔후보가 아닌 항목엔 반드시 False/None으로 남는다(유나 규격 ①, FE가 섞지 않게).
    # ⛔matched_snippet은 본문의 그 자리를 그대로 낸다 — 지어내지 않는다(유나 규격 ②).
    is_reference_candidate: bool = False
    matched_snippet: str | None = None
    # E-FILE S4: 보드 스토리 첨부 (column 값). list 아니면 [](레거시 None/mock 안전).
    attachments: list[dict] = []
    meeting_id: uuid.UUID | None = None
    title: str

    @field_validator("attachments", mode="before")
    @classmethod
    def _coerce_attachments(cls, v):
        return v if isinstance(v, list) else []
    status: str
    priority: str
    story_points: int | None = None
    description: str | None = None
    acceptance_criteria: str | None = None
    # story #2254 — 실 컬럼(ORM 그대로 노출). 값이 있으면 restore_description=true로 되돌릴
    # 직전 값이 있다는 뜻(클라가 "되돌리기 가능" UI를 이 필드 존재로 판단할 수 있게).
    previous_description: str | None = None
    previous_acceptance_criteria: str | None = None
    position: int | None = None
    # E-OUTCOME-LOOP: 의도 필드
    success_hypothesis: str | None = None
    metric_definition: dict[str, Any] | None = None
    measure_after: datetime | None = None
    # E-OUTCOME-LOOP: 채점 필드
    outcome_status: str = "n_a"
    outcome_result: dict[str, Any] | None = None
    # E-CAGE-REFEREE P1: 오염 마킹
    is_excluded: bool = False
    created_at: datetime
    updated_at: datetime
    # 칸반 정공법(c1cd484b): 비순차 전진 점프 시 응답에 위반 flag(차단 X·FE 가시화). 정상/역방향=None.
    # shape: {level:"warn", from, to, skipped}. /status·/bulk 동일. 라우터가 model_validate 後 직접 세팅.
    violation: dict[str, Any] | None = None

    @field_validator("violation", mode="before")
    @classmethod
    def _coerce_violation(cls, v):
        # violation 은 ORM 컬럼이 아님 — from_attributes 시 비-dict(MagicMock auto-attr 등)는 None 처리
        # (_coerce_attachments 와 동형). 실제 flag 는 라우터가 model_validate 後 dict 로 할당한다.
        return v if isinstance(v, dict) else None

    # story #2532(E-FLOW-V4 S2): 「가설 OR 목표 매달림」 신호(positive 단방향 — has_evidence와
    # 동형 규율). epic_id 존재 OR hypothesis_story_links 존재 시에만 True, 그 외엔 미설정
    # (기본값 None 유지 — False 절대 안 씀). ORM 컬럼 아님·라우터가 model_validate 前 transient
    # attr로 세팅(_attach_has_hypothesis_or_goal, has_evidence 패턴 동형). v4 조직원리(doc
    # flow-board-v4-hypothesis-scale §4-1)의 「미매달림」 판정 SSOT — FE가 이 필드로 지도·추천·
    # 서사에서 뺄지 판단한다(block 아님, 자연 유도).
    has_hypothesis_or_goal: bool | None = None

    @field_validator("has_hypothesis_or_goal", mode="before")
    @classmethod
    def _coerce_has_hypothesis_or_goal(cls, v):
        return v if isinstance(v, bool) else None

    # E-VERIFY V0-S2(story 3fbd048d): evidence-backed 신호(positive 단방향) — True(있음) 또는
    # None(신호 부재, violation과 동형 — 부정값 False 절대 안 씀). ORM 컬럼 아님·라우터가
    # model_validate 前 transient attr로 세팅(assignee_ids 패턴 동형).
    has_evidence: bool | None = None

    @field_validator("has_evidence", mode="before")
    @classmethod
    def _coerce_has_evidence(cls, v):
        return v if isinstance(v, bool) else None

    # Claimed vs Verified(doc claimed-vs-verified-spec-handoff §3): has_evidence(1 boolean) →
    # 2신호 분리. self_reported=agent가 증거 첨부(has_evidence와 동일 신호원, 하위호환 유지용
    # 별칭 관계). human_verified=책임자가 gate 승인(=gate_approval evidence)+who/when(검토자
    # 서명). 셋 다 positive 단방향(True 또는 None, False 없음) — has_evidence와 동형 규율.
    self_reported: bool | None = None
    human_verified: bool | None = None
    human_verified_by: uuid.UUID | None = None
    human_verified_at: datetime | None = None

    @field_validator("self_reported", "human_verified", mode="before")
    @classmethod
    def _coerce_evidence_bool_signal(cls, v):
        return v if isinstance(v, bool) else None

    @field_validator("human_verified_by", mode="before")
    @classmethod
    def _coerce_human_verified_by(cls, v):
        return v if isinstance(v, uuid.UUID) else None

    @field_validator("human_verified_at", mode="before")
    @classmethod
    def _coerce_human_verified_at(cls, v):
        return v if isinstance(v, datetime) else None

    # story #2933 H1(P0-H) — Trust Pipeline 6단계 판정값(trust_pipeline.derive_trust_stage) 노출.
    # ORM 컬럼 아님(신규 status 컬럼 0 원칙, doc trust-pipeline-be-design §1 그대로 계승) —
    # 라우터가 model_validate 前 transient attr로 세팅(has_evidence 패턴 동형). PO 조건②(2933) —
    # 이 필드가 안 실린 응답(bulk_update/update_story 등 이번 스코프 밖 경로)에서 FE는 재파생
    # 폴백을 두지 않는다(None="정직한 미상", 기존 표시값 유지가 FE 몫). None이면 done/미지
    # status(파이프라인 스코프 밖, §7 확定④)이거나 이번 응답 경로가 이 필드를 아예 안 채운
    # 것 — 두 경우를 이 필드 하나로는 구분 못 한다(정직한 한계, FE는 "기존값 유지"로 대응).
    trust_stage: str | None = None

    @field_validator("trust_stage", mode="before")
    @classmethod
    def _coerce_trust_stage(cls, v):
        from app.services.trust_pipeline import TRUST_STAGES
        return v if v in TRUST_STAGES else None

    # story #2642(웹·칩 공통, 2026-08-14) — 엔티티 «전체 보기» 착지가 뷰어의 현재 프로젝트로
    # 새는 버그 fix: FE가 뷰어 컨텍스트 대신 이 스토리 자신의 org/project로 직행 URL을 짓게
    # additive로 싣는다(#2168 DocPreviewResponse와 동일 패턴). org_slug는 항상 있음(Organization.
    # slug NOT NULL)·project_slug는 nullable(Project.slug 미백필 행 존재, #2039). ORM 컬럼
    # 아님 — 라우터가 model_validate 前 transient attr로 세팅(has_evidence 패턴 동형).
    org_slug: str | None = None
    project_slug: str | None = None

    @field_validator("org_slug", "project_slug", mode="before")
    @classmethod
    def _coerce_slug_fields(cls, v):
        return v if isinstance(v, str) else None

    # story #2282(E-CONNECT) AC1/AC2: 이 story를 가리키는 참조 토큰 — DocResponse와 동일
    # 단일 builder 재사용(app.services.reference_token.build_reference_token).
    @computed_field  # type: ignore[prop-decorator]
    @property
    def reference_token(self) -> str | None:
        from app.services.reference_token import build_reference_token
        return build_reference_token("story", self.id, self.title)

    # story #2262(C-4) AC9: 참조 카드의 「다음 행동」 재료 — SSOT는 app.services.next_action
    # (조건식만, 문구는 유나 lane). None="디딜 것 없음"(positive 단방향, has_evidence와 동형).
    # ⛔doc(e-connect-c4-trigger-condition-table)이 승인한 축은 outcome-measurement 하나뿐 —
    # self_reported/human_verified(task와 동일 필드)도 story에 있다는 것을 구현 중 발견했지만,
    # 그걸 story의 다음 행동으로도 쓸지는 리뷰 안 된 별건 판단이라 여기서 임의로 안 얹는다
    # (지어내지 않는다 원칙 — PO 승인 없이 새 축 추가 금지).
    @computed_field  # type: ignore[prop-decorator]
    @property
    def next_action_code(self) -> str | None:
        from app.services.next_action import outcome_measurement_next_action
        return outcome_measurement_next_action(
            outcome_status=self.outcome_status, measure_after=self.measure_after,
            metric_definition=self.metric_definition, system_owned_sources=frozenset({"ga4"}),
        )

    # story #2262(C-4, PO 판정 2026-07-29): ㉠actionable/㉡waiting 분류 — SSOT는
    # app.services.next_action.NEXT_ACTION_CATEGORIES(FE가 코드별로 각자 안 판단하게).
    @computed_field  # type: ignore[prop-decorator]
    @property
    def next_action_category(self) -> str | None:
        from app.services.next_action import next_action_category
        return next_action_category(self.next_action_code)


# story #2532(E-FLOW-V4 S2): GET /{id}/attachment-suggestions 응답 모형.


class AttachmentCandidate(BaseModel):
    id: uuid.UUID
    # goal이면 title, hypothesis면 statement — 후보 카드에 바로 보여줄 텍스트.
    text: str
    score: int


class AttachmentSuggestionResponse(BaseModel):
    # fix/infra→goal · 실험/검증→hypothesis · 매치 없거나 둘 다 매치→ambiguous(양성대조: 둘 다 채움).
    suggested_type: str
    goal_candidates: list[AttachmentCandidate] = []
    hypothesis_candidates: list[AttachmentCandidate] = []
