"""E-DECISION-GATE S8: handoff watchdog + ACK reconciliation (P0-3 마무리).

S7 가 agent-handoff relay 의 delivery_status 를 기록(queued)했으니, S8 watchdog 가 주기적으로:
- agent ACK cursor(``AgentEventCursor.acked_seq``)와 대사 → ACK 됐으면 ``delivery_status='acked'``.
- 10분 초과 미ACK → ``delivery_status='timed_out'``(board badge) + fallback human notification.
silent handoff stall 을 observable incident 로 전환한다.

설계(산티아고 ACK/connector SME 사인오프):
- recipient 는 ``step_run.event_id → Event.recipient_id`` 로 해소(Event = source of truth·resolved_member_id
  백필 안 함).
- ⭐wake 성공 ≠ delivered: S7 의 queued 를 그대로 두고 ACK cursor 로만 acked 판정.
- 신규 EventType 0(``dispatch_notification`` 의 notification 카테고리만 사용).
- idempotent: queued/delivered 만 픽 → acked/timed_out 전환 즉시 재처리·재notify 제외.
- 방어: event 없음→missing_dispatch_event·recipient_type≠agent→ACK skip·recipient_seq null→missing_recipient_seq.
- dispatch_notification 실패는 watchdog 전체 실패로 올리지 않고 해당 run best-effort 후 계속.
- workflow_step_run_events phase 행은 모델 부재로 S8 범위 밖(관측성 S9+)·delivery_status/error 로 충분.
"""
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.agent_gateway import AgentEventCursor
from app.models.event import Event
from app.models.workflow_line import WorkflowLineStepRun
from app.services.moved_org import stays_here

_OPEN_DELIVERY = ("queued", "delivered")
DEFAULT_STUCK_MINUTES = 10
# §6 봉합③(story #2461, finding #5) — 이전엔 이 FOR UPDATE SKIP LOCKED 조회에 상한이 없었다
# ("무제한 배치"). L2TriggerWorker.batch_limit(200)과 동급으로 tick당 상한을 명시한다.
_WATCHDOG_BATCH_SIZE = 200


async def _fallback_notify(session: AsyncSession, sr: WorkflowLineStepRun,
                           recipient_id: uuid.UUID | None) -> None:
    """stuck handoff 의 fallback human notification(best-effort·실패는 삼킴).

    §6 봉합③(story #2461, finding #5) — 이 호출은 `reconcile_handoffs()`의 FOR UPDATE SKIP
    LOCKED 락이 걸린 트랜잭션 안에서 일어난다. `via_outbox=True`(story #2460 인프라 재사용)로
    실배달을 `delivery_dispatcher.py` 워커에 위임 — 락이 외부 I/O(webhook POST/Expo 발송)
    동안 열려 있지 않게 된다."""
    if recipient_id is None:
        return
    try:
        from app.services.notification_dispatch import dispatch_notification

        # story #1953(P1a-S3): entity_type="hypothesis"면 sprint_id를 타겟 보강 식별자로 추가
        # (딥링크 매니페스트 Layer 2 계약 — dispatched:hypothesis와 동형). 나머지 4종
        # 엔티티(story/epic/doc/sprint)는 sprint 링크 개념이 없어 None.
        _sprint_id: uuid.UUID | None = None
        if sr.entity_type == "hypothesis":
            from app.repositories.hypothesis import HypothesisRepository
            try:
                _sprint_id = await HypothesisRepository(session, sr.org_id).get_sprint_id(sr.entity_id)
            except Exception:  # noqa: BLE001 — best-effort 보강, watchdog 비중단.
                _sprint_id = None

        await dispatch_notification(
            session, org_id=sr.org_id, event_type="handoff_stuck",
            target_member_ids=[recipient_id],
            title="Handoff stalled — no ACK within SLA",
            body=f"{sr.entity_type} {sr.entity_id} {sr.from_status}→{sr.to_status} handoff unacked",
            reference_type=sr.entity_type, reference_id=sr.entity_id,
            # story #1953: sr.project_id는 함수 파라미터로 이미 갖고 있음(신규 조회 0).
            source_project_id=sr.project_id,
            sprint_id=_sprint_id,
            via_outbox=True,
        )
    except Exception:  # noqa: BLE001 — notification 실패는 watchdog 비중단(best-effort).
        sr.delivery_error = (sr.delivery_error or "") + "; notify_failed"


async def reconcile_handoffs(
    session: AsyncSession, now: datetime | None = None, stuck_after_minutes: int = DEFAULT_STUCK_MINUTES,
) -> dict[str, int]:
    """미해소 handoff step_run 을 ACK 대사·stuck 판정한다. 반환: 카운트."""
    now = now or datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=stuck_after_minutes)
    # ⭐동시성(SME blocking): cron invocation 이 겹치면 두 watchdog 이 같은 stale row 를 동시에 읽고
    # 둘 다 timed_out + dispatch_notification 하여 재notify 0/idempotent 가 깨진다. FOR UPDATE
    # SKIP LOCKED 로 각 invocation 이 disjoint row 집합만 claim → 한 쪽이 잠근 row 는 다른 쪽이 건너뛰고,
    # 잠긴 row 는 이 트랜잭션 commit(terminal 전환) 까지 보호되어 정확히 1회만 처리·notify 된다.
    rows = (await session.execute(
        select(WorkflowLineStepRun).where(
            WorkflowLineStepRun.delivery_status.in_(_OPEN_DELIVERY),
            WorkflowLineStepRun.created_at < cutoff,
            stays_here(WorkflowLineStepRun.org_id),  # story 5225
        ).limit(_WATCHDOG_BATCH_SIZE).with_for_update(skip_locked=True)
    )).scalars().all()

    acked = stuck = missing = 0
    for sr in rows:
        try:
            # 방어: dispatch event 없음 → ACK 대사 불가. 진단 남기고 stuck 처리(idempotent 전환).
            if sr.event_id is None:
                sr.delivery_status = "timed_out"
                sr.delivery_error = "missing_dispatch_event"
                sr.failure_class = "schema_gap"
                missing += 1
                continue
            event = (await session.execute(
                select(Event).where(Event.id == sr.event_id)
            )).scalar_one_or_none()
            if event is None:
                sr.delivery_status = "timed_out"
                sr.delivery_error = "missing_dispatch_event"
                sr.failure_class = "schema_gap"
                missing += 1
                continue

            recipient_id = event.recipient_id
            # recipient_type != agent → ACK cursor 대상 아님 → 미ACK 인 채 SLA 초과면 stuck(human fallback).
            if event.recipient_type == "agent" and sr.recipient_seq is not None:
                cursor = (await session.execute(
                    select(AgentEventCursor).where(AgentEventCursor.agent_id == recipient_id)
                )).scalar_one_or_none()
                if cursor is not None and cursor.acked_seq >= sr.recipient_seq:
                    sr.delivery_status = "acked"  # ⭐ACK 대사 성공(notification 불요)
                    acked += 1
                    continue
            elif event.recipient_type == "agent" and sr.recipient_seq is None:
                sr.delivery_error = "missing_recipient_seq"  # ACK 비교 불가·가시화

            # 미ACK·SLA 초과 → stuck(board badge) + fallback notification.
            sr.delivery_status = "timed_out"
            await _fallback_notify(session, sr, recipient_id)
            stuck += 1
        except Exception as exc:  # noqa: BLE001 — run 단위 실패는 watchdog 비중단(다음 run 계속).
            sr.delivery_error = f"watchdog: {str(exc)[:200]}"

    await session.commit()
    return {"acked": acked, "stuck": stuck, "missing_event": missing, "scanned": len(rows)}
