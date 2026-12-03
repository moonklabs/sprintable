"""Trust Pipeline 파생 오버레이 (P0-04 impl·design SSOT: doc `trust-pipeline-be-design`).

핵심 판정(doc §1): 신규 상태 컬럼 0. story.status(보조 뷰·완전 무변경) + Gate + Evidence +
ItemDependency에서 매 요청/훅 지점마다 파생한다 — E-VERIFY(has_evidence/human_verified)·
glance/attention·glance/hero와 동일한 기존 파생 패턴의 확장(이중 SSOT 금지).

오픈 질문 4건 확定(오르테가·선생님 GO 2026-07-13):
①needs_input = 기존 Gate(requires_human=True, status=pending) — 신규 gate_type 없이 시작.
②scope_violation = 이번 스코프 미구현·항상 빈 신호(정직한 미가용·후속 스토리 174be6bc 분리) —
  **174be6bc(doc scope-violation-signal-design)에서 실체화 완료. 아래 batch_scope_violation 참조.**
③신규 이벤트 = dot 표기(story.trust_stage_changed) — 기존 dot/underscore 혼재 정리는 별건(ab9de360).
④done = 파이프라인 뷰 스코프 밖(None).
"""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timezone

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.dependency import ItemDependency
from app.models.evidence import Evidence
from app.models.gate import Gate
from app.models.pm import Story
from app.models.pull_request_story_link import PullRequestStoryLink
from app.services.evidence_service import batch_human_verified

logger = logging.getLogger(__name__)

TRUST_STAGES = ("queued", "running", "needs_input", "claimed_done", "verified", "merge_ready")

_QUEUED_STATUSES = frozenset({"backlog", "ready-for-dev"})


@dataclass(frozen=True)
class TrustFacts:
    status: str
    project_id: uuid.UUID
    human_verified: bool
    has_pending_human_gate: bool  # needs_input 신호원(§7 확定①)
    has_verify_fail: bool  # verify_fail 신호원
    has_unresolved_blocker: bool  # blocked 신호원
    has_scope_violation: bool  # scope_violation 신호원(174be6bc 실체화)


def derive_trust_stage(facts: TrustFacts) -> str | None:
    """doc §2 표 그대로 — 6단계 파생. done/미지 status는 파이프라인 스코프 밖(None·§7 확定④)."""
    if facts.status in _QUEUED_STATUSES:
        return "queued"
    if facts.status == "in-progress":
        return "needs_input" if facts.has_pending_human_gate else "running"
    if facts.status == "in-review":
        if not facts.human_verified:
            return "claimed_done"
        if facts.has_unresolved_blocker or facts.has_verify_fail:
            return "verified"
        return "merge_ready"
    return None


def derive_exception_signals(facts: TrustFacts) -> dict[str, bool]:
    """doc §3·§6 — AQ 5신호(attention-queue-fe-spec-handoff §6 계약). scope_violation은 174be6bc
    (doc scope-violation-signal-design)에서 실체화 — declared_scope_paths 미선언 story는 항상
    has_scope_violation=False(무신호 원칙 계승, §7 확定②와 동형)."""
    return {
        "blocked": facts.has_unresolved_blocker,
        "verify_fail": facts.has_verify_fail,
        "needs_input": facts.has_pending_human_gate,
        "scope_violation": facts.has_scope_violation,
        "merge_ready": derive_trust_stage(facts) == "merge_ready",
    }


# story #4299 — 신호별 조건(story id 매칭 제외)을 한 곳에: 아래 batch_*(id IN 목록)와 목록 한 문장(`story_list_facts`, id = 행마다)이
# 같은 조건을 쓴다. 조건을 두 군데 적으면 두 판정이 갈린다(#3336 드리프트와 같은 부류).
def pending_human_gate_filter(org_id: uuid.UUID) -> tuple:
    return (
        Gate.org_id == org_id,
        Gate.work_item_type == "story",
        Gate.status == "pending",
        Gate.requires_human.is_(True),
    )


def verify_fail_filter(org_id: uuid.UUID) -> tuple:
    return (
        Gate.org_id == org_id,
        Gate.work_item_type == "story",
        Gate.gate_type == "merge",
        Gate.evidence_status == "blocked",
    )


def unresolved_blocker_select(org_id: uuid.UUID):
    """막힌 story(to_id)를 내는 SELECT — 호출부가 `ItemDependency.to_id` 매칭을 더한다."""
    blocker = aliased(Story)
    return (
        select(ItemDependency.to_id)
        .select_from(ItemDependency)
        .join(blocker, blocker.id == ItemDependency.from_id)
        .where(
            ItemDependency.org_id == org_id,
            ItemDependency.dep_type == "blocks",
            ItemDependency.item_type == "story",
            blocker.status != "done",
            blocker.deleted_at.is_(None),
        )
    )


def confident_pr_link_filter(org_id: uuid.UUID) -> tuple:
    """scope_violation을 볼 PR 링크 — confident(should_auto_close와 같은 신뢰 등급) · 살아 있는 것."""
    return (
        PullRequestStoryLink.org_id == org_id,
        PullRequestStoryLink.deleted_at.is_(None),
        or_(
            PullRequestStoryLink.link_source == "explicit",
            and_(
                PullRequestStoryLink.link_source.in_(("auto_match", "sid")),
                PullRequestStoryLink.confidence == "high",
            ),
        ),
    )


async def batch_pending_human_gate(
    session: AsyncSession, org_id: uuid.UUID, story_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    """needs_input 신호원(§7 확定①) — Gate(requires_human, pending) 존재 story_id 집합(배치)."""
    if not story_ids:
        return set()
    result = await session.execute(
        select(Gate.work_item_id).where(*pending_human_gate_filter(org_id), Gate.work_item_id.in_(story_ids))
    )
    return set(result.scalars().all())


async def batch_verify_fail(
    session: AsyncSession, org_id: uuid.UUID, story_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    """verify_fail 신호원 — merge gate evidence_status=="blocked"(glance/hero의 기존
    auto_verify=="failed" 계약과 동일 소스 재사용 — FE derive-attention-queue.ts의
    neutral_facts.ci_result 클라이언트 휴리스틱보다 BE 기존 필드가 근본)."""
    if not story_ids:
        return set()
    result = await session.execute(
        select(Gate.work_item_id).where(*verify_fail_filter(org_id), Gate.work_item_id.in_(story_ids))
    )
    return set(result.scalars().all())


async def batch_unresolved_blocker(
    session: AsyncSession, org_id: uuid.UUID, story_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    """blocked 신호원 — glance.py 기존 blocked 판정과 동형(막는 쪽도 미완인 미해소 blocks-dep)."""
    if not story_ids:
        return set()
    result = await session.execute(unresolved_blocker_select(org_id).where(ItemDependency.to_id.in_(story_ids)))
    return set(result.scalars().all())


async def batch_scope_violation(
    session: AsyncSession, org_id: uuid.UUID, story_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    """scope_violation 신호원(174be6bc 실체화) — story별 **최신** confident PullRequestStoryLink의
    evidence->scope_check->violated=true story_id 집합(배치). confident = should_auto_close와 동일
    신뢰 등급(explicit 또는 auto_match/sid+confidence=high) — 오매치 링크 기준 오탐 방지."""
    if not story_ids:
        return set()
    latest = (
        select(PullRequestStoryLink.story_id, PullRequestStoryLink.evidence)
        .distinct(PullRequestStoryLink.story_id)
        .where(*confident_pr_link_filter(org_id), PullRequestStoryLink.story_id.in_(story_ids))
        .order_by(PullRequestStoryLink.story_id, PullRequestStoryLink.updated_at.desc(), PullRequestStoryLink.id.desc())
        .subquery()
    )
    result = await session.execute(
        select(latest.c.story_id).where(
            latest.c.evidence["scope_check"]["violated"].astext == "true"
        )
    )
    return set(result.scalars().all())


async def batch_trust_facts(
    session: AsyncSession, org_id: uuid.UUID, story_ids: list[uuid.UUID],
    *, loaded: list[Story] | None = None, verified_map: dict[uuid.UUID, Evidence] | None = None,
) -> dict[uuid.UUID, TrustFacts]:
    """N개 story의 현재 trust facts를 실시간 파생(신규 쓰기 0 — 순수 조회, 고정 6쿼리 — story
    수와 무관). story #2933 H1 — `GET /stories`(보드 주경로, 최대 limit=2000)에 story별 루프로
    `compute_trust_facts`를 태우면 N×6 쿼리가 되는 것을 막는다. 존재하지 않거나(soft-delete
    포함) org가 다른 story_id는 반환 dict에서 조용히 빠진다(그 자리는 呼출부가 None 취급)."""
    if not story_ids:
        return {}
    if loaded is not None:
        # story #4299: 호출부가 이미 읽은 Story 행을 넘기면 같은 조건(org · 삭제 안 됨)을 여기서 걸러 쓴다 — stories 재조회 0.
        wanted = set(story_ids)
        rows = [
            (s.id, s.status, s.project_id) for s in loaded
            if s.id in wanted and s.org_id == org_id and s.deleted_at is None
        ]
    else:
        rows = (
            await session.execute(
                select(Story.id, Story.status, Story.project_id).where(
                    Story.id.in_(story_ids), Story.org_id == org_id, Story.deleted_at.is_(None)
                )
            )
        ).all()
    if not rows:
        return {}
    found_ids = [row[0] for row in rows]
    if verified_map is None:
        # story #4299: 같은 story 집합의 gate_approval evidence를 이미 읽었으면(`_attach_has_evidence`) 그 맵을 받아 쓴다.
        verified_map = await batch_human_verified(session, found_ids, "story")
    pending_gate_ids = await batch_pending_human_gate(session, org_id, found_ids)
    verify_fail_ids = await batch_verify_fail(session, org_id, found_ids)
    blocker_ids = await batch_unresolved_blocker(session, org_id, found_ids)
    scope_violation_ids = await batch_scope_violation(session, org_id, found_ids)
    return {
        story_id: TrustFacts(
            status=status,
            project_id=project_id,
            human_verified=story_id in verified_map,
            has_pending_human_gate=story_id in pending_gate_ids,
            has_verify_fail=story_id in verify_fail_ids,
            has_unresolved_blocker=story_id in blocker_ids,
            has_scope_violation=story_id in scope_violation_ids,
        )
        for story_id, status, project_id in rows
    }


async def compute_trust_facts(
    session: AsyncSession, org_id: uuid.UUID, story_id: uuid.UUID
) -> TrustFacts | None:
    """1개 story의 현재 trust facts. story #2933 H1(PO 조건①) — 판정(derive_trust_stage)뿐 아니라
    수집(facts) 경로도 단일/배치 갈리지 않게 batch_trust_facts(1건 리스트) 위 얇은 래퍼로 접는다
    — 두 구현이 갈리면 FE에서 죽인 결함 클래스(#3336 드리프트)를 BE에 다시 심는 꼴이라서."""
    facts_map = await batch_trust_facts(session, org_id, [story_id])
    return facts_map.get(story_id)


async def _maybe_emit(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    before: TrustFacts,
    after: TrustFacts,
    *,
    actor_id: uuid.UUID | None = None,
) -> None:
    old_stage = derive_trust_stage(before)
    new_stage = derive_trust_stage(after)
    old_signals = derive_exception_signals(before)
    new_signals = derive_exception_signals(after)
    if old_stage == new_stage and old_signals == new_signals:
        return  # 변경 없음 — 이벤트 폭주 방지(doc §4).

    event_data = {
        "story_id": str(story_id),
        "project_id": str(after.project_id),
        "org_id": str(org_id),
        "old_stage": old_stage,
        "new_stage": new_stage,
        "exception_signals": new_signals,
        "actor_id": str(actor_id) if actor_id else None,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }

    # E-UI-DAEGBYEON P0-04 후속(story 9ef0f914) + #2132(2026-07-23 근본수정): org publish(구
    # `publish_event`)는 `_subscribers[org_id]`(구독 엔드포인트 없음 — 실측 확인)로만 가고 FE가
    # 실제로 붙는 `_agent_connections[member_id]`에는 안 닿았다 — 그 함수 자체를 삭제하고,
    # project 인가 필터를 낀 포워딩만 남긴다(이게 원래도 유일한 실 배달 경로였다).
    # 순수 transient push(Event row 생성 0 — 오프라인 백필 불필요·PO 가드레일)·연결 안 된 멤버는
    # _push_to_agent 자체가 조용히 no-op.
    try:
        from app.routers.events import _push_to_agent
        from app.services.project_auth import project_accessible_member_ids

        member_ids = await project_accessible_member_ids(session, org_id, after.project_id)
        sse_payload = {"event_type": "story.trust_stage_changed", **event_data}
        from app.routers.events import push_batch
        with push_batch():  # story 5120: one NOTIFY statement for all members, not one session each
            for member_id in member_ids:
                _push_to_agent(str(member_id), dict(sse_payload))
    except Exception:
        logger.warning(
            "trust_stage_changed SSE 포워딩 실패(story=%s project=%s)",
            story_id, after.project_id, exc_info=True,
        )


async def maybe_emit_trust_stage_changed(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    before: TrustFacts,
    *,
    actor_id: uuid.UUID | None = None,
) -> None:
    """§4 훅①·② 공용 — gate 전이·dependency create/delete 후 호출. `before`는 호출자가 mutation **전**
    compute_trust_facts()로 떠 둔 스냅샷(호출자는 스냅샷이 None이면 애초에 이 함수를 안 부른다).

    story.status 자체가 같은 트랜잭션 중 바뀐 경우(예: merge-approve gate가 _advance_story_on_merge_
    approve로 story를 done까지 자동전진)는 skip — 그 경로는 emit_story_status_changed 내부의 훅③
    (emit_on_story_status_change)이 old_status 파라미터로 이미 정확히 처리했으므로, 여기서 또 잡으면
    같은 전이가 두 번 emit된다(이벤트 폭주 방지 — doc §4)."""
    after = await compute_trust_facts(session, org_id, story_id)
    if after is None or before.status != after.status:
        return
    await _maybe_emit(session, org_id, story_id, before, after, actor_id=actor_id)


async def emit_on_story_status_change(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    old_status: str | None,
    *,
    actor_id: uuid.UUID | None = None,
) -> None:
    """§4 훅③ — story.status 변경 전용. old_status만 다르고 나머지 facts(gate/evidence/blocker)는
    이 호출 시점 현재값을 '이전' 값으로도 재사용해 근사(같은 트랜잭션 내 그 facts들의 변화는 훅①·②가
    별도로 커버하므로 이 훅 단독으론 status만 유효하게 다르다)."""
    if old_status is None:
        return
    after = await compute_trust_facts(session, org_id, story_id)
    if after is None:
        return
    before = replace(after, status=old_status)
    await _maybe_emit(session, org_id, story_id, before, after, actor_id=actor_id)
