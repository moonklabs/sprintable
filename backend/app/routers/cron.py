"""
Internal cron endpoints — called by Cloud Scheduler directly (definitions: infra/cloud-scheduler/jobs.json, story #4234).
All endpoints require CRON_SECRET via Authorization: Bearer header.
"""
from __future__ import annotations

import asyncio
import time
import logging
import os
import random
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.dependencies.database import get_db, get_worker_db
from app.models.agent_session import AgentSession
from app.models.asset import Asset
from app.models.hitl import HitlRequest
from app.models.org_subscription import OrgSubscription
from app.models.project import OrgMember
from app.models.user import User
from app.services.agent_onboarding_config import resolve_locale
from app.services.email import render_email_shell, send_email
from app.services.email_copy import AU_WARN_COPY, STORAGE_WARN_COPY
from app.services.storage import get_storage_provider
from app.services.moved_org import refusal_behind, stays_here

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v2/internal/cron", tags=["cron"])

CRON_SECRET = os.environ.get("CRON_SECRET")


def _ok(data: object) -> JSONResponse:
    return JSONResponse({"data": data, "error": None, "meta": None})


def _err(code: str, message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"data": None, "error": {"code": code, "message": message}, "meta": None}, status_code=status)


def verify_cron(request: Request) -> None:
    """story #2072(high, 2026-07-21) 근본수정 — 기존엔 `if not CRON_SECRET: return`(환경
    무관 무조건 허용)이라 `_require_internal_secret`(#2071)보다도 더 넓게 열려 있었다(둘 다
    "시크릿 없으면 연다"는 같은 안티패턴 — agent_inbox.py `_verify_signature`가 유일한 정답
    형태: "secret 미설정 시 open ingestion 차단"). 지금은 dev/prod 둘 다 `CRON_SECRET`이
    secretRef로 배선돼 있어 무인증은 아니지만(오르테가군 실측), 배선이 한 번이라도 비면
    (배포 실수·로테이션·env 누락) 전 cron이 열리는 구조적 위험이었다.

    `_require_internal_secret`(#2071)과 동일 기준으로 좁힌다 — story #2152 이후로는
    `settings.is_internal_secret_gate_exempt`(`app/core/config.py` SSOT) 단일 프로퍼티만
    본다 — app_env 체크를 이 파일에서 직접 반복하지 않는다(#2152 AC4: is_really_local을
    app_env와 따로 떼어 쓸 여지 자체를 구조로 없앤다)."""
    if not CRON_SECRET:
        if settings.is_internal_secret_gate_exempt:
            return  # 진짜 로컬 개발 전용 예외(Cloud Run/GCE 위가 아님)
        logger.warning(
            "cron.secret_missing_in_non_local_env app_env=%s on_cloud_run=%s",
            settings.app_env, not settings.is_really_local,
        )
        raise HTTPException(status_code=503, detail="Service misconfigured")
    auth = request.headers.get("authorization", "")
    if auth != f"Bearer {CRON_SECRET}":
        raise HTTPException(status_code=401, detail="Unauthorized")


def check_cron_secret_config(s=None) -> None:
    """fail-closed startup 가드(story #2072) — `check_internal_secret_config`(#2071)와
    동형(check_listen_config()와 동일 패턴, main lifespan이 호출 대상). non-local(진짜
    로컬이 아닌)인데 `CRON_SECRET` 미설정이면 배포 자체를 막는다 — 런타임 503보다 먼저,
    더 시끄럽게 잡는 쪽이 안전하다."""
    if s is None:
        from app.core.config import settings as s
    _not_local = not s.is_internal_secret_gate_exempt
    if _not_local and not CRON_SECRET:
        raise RuntimeError(
            f"APP_ENV={s.app_env}인데 CRON_SECRET 미설정 — 내부 cron 엔드포인트가 인증 없이 "
            "공개된다(fail-closed·story #2072)."
        )


# ─── GET /api/v2/internal/cron/agent-session-recovery ─────────────────────────

@router.get("/agent-session-recovery")
async def agent_session_recovery(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        now = datetime.now(timezone.utc)
        stale_cutoff = now - timedelta(minutes=30)

        # 30분 이상 running 상태인 세션을 stale로 전환
        result = await session.execute(
            select(AgentSession).where(
                AgentSession.status == "active",
                AgentSession.last_activity_at < stale_cutoff,
                AgentSession.ended_at.is_(None),
                AgentSession.terminated_at.is_(None),
            )
        )
        stale_sessions = list(result.scalars().all())

        recovered_count = 0
        for s in stale_sessions:
            s.status = "idle"
            s.idle_at = now
            recovered_count += 1

        await session.commit()

        return _ok({
            "recovered_count": recovered_count,
            "retry_scheduled_count": 0,
            "terminated_count": 0,
            "resumed_count": 0,
        })
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/hitl-timeouts ──────────────────────────────────

@router.get("/hitl-timeouts")
async def hitl_timeouts(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        now = datetime.now(timezone.utc)

        # 만료된 pending HITL 요청을 expired 상태로 전환
        result = await session.execute(
            select(HitlRequest).where(
                HitlRequest.status == "pending",
                HitlRequest.expires_at.is_not(None),
                HitlRequest.expires_at < now,
                stays_here(HitlRequest.org_id),  # story 5225
                HitlRequest.request_type != "agent_action",  # story 5041: its own pass below — a declined ask says so to the agent, the same as a press that finds it expired
            )
        )
        expired = list(result.scalars().all())

        expired_count = 0
        for req in expired:
            req.status = "expired"
            expired_count += 1

        # story 5041: an agent's ask a person presses — expired ones are declined and the agent is told; a press that never finished is given back (see services/agent_action.sweep)
        from app.services import agent_action

        swept = await agent_action.sweep(session)
        await session.commit()

        return _ok({"expired_count": expired_count + swept["expired"], "notified_count": 0, "agent_action": swept})
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/expire-stale-events ────────────────────────────
# E-EVENT-1CONFIG: backfill landmine 박멸의 cleanup 짝. ACK retire 가 agent SSE 이벤트를
# delivered 로 마킹해도, 이 cron 이 호출돼야 실제로 회수(삭제)된다. 기존 /events/expire-stale 은
# org-scoped(헤더 의존)·호출자 0 이었다 → 전 org 일괄 cleanup 으로 cron 연결.
@router.get("/expire-stale-events")
async def expire_stale_events_cron(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.routers.events import expire_stale_events_core

        result = await expire_stale_events_core(session, org_id=None)  # 전 org
        return _ok(result)
    except Exception as exc:
        logger.exception("cron error (expire-stale-events): %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/onboarding-abandoned-sweep ────────────────────
# OB-4b: funnel abandoned 파생(BE SoT). config_generated 후 30분 미verified·미abandoned →
# abandoned 1건(furthest 단계로 failure_reason). FE abandoned_explicit 과 이중계상 금지(terminal dedup).

@router.post("/onboarding-abandoned-sweep")
async def onboarding_abandoned_sweep(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.onboarding_funnel import sweep_abandoned_onboarding

        emitted = await sweep_abandoned_onboarding(session)
        return _ok({"abandoned_emitted": emitted})
    except Exception as exc:
        logger.exception("cron error (onboarding-abandoned-sweep): %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/onboarding-reminder-sweep ─────────────────────
# story #3159(retention·최소층) — [now-48h,24h) 가입자 중 미완주(email 미인증 or agent 미연결
# or 첫왕복 미완)에게 1회 리마인드 메일. users.onboarding_reminder_sent_at으로 중복 발송 차단.

@router.post("/onboarding-reminder-sweep")
async def onboarding_reminder_sweep(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.onboarding_activation import run_reminder_sweep

        result = await run_reminder_sweep(session)
        return _ok(result)
    except Exception as exc:
        logger.exception("cron error (onboarding-reminder-sweep): %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/workflow-handoff-watchdog ──────────────────────
# E-DG S8: handoff watchdog + ACK reconciliation(P0-3). silent handoff stall 을 observable
# incident 로 전환 — ACK 대사 → acked / 10분 미ACK → timed_out(board badge) + fallback notification.

@router.get("/workflow-handoff-watchdog")
async def workflow_handoff_watchdog(
    request: Request,
    # story #2461(§6 봉합③ part2, PO 승인 2026-08-05): get_db(요청 primary 풀) 대신
    # get_worker_db(전용 워커풀) — reconcile_handoffs()의 FOR UPDATE SKIP LOCKED 트랜잭션이
    # 요청 경로 풀 예산을 소모하지 않는다.
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.workflow_handoff_watchdog import reconcile_handoffs
        counts = await reconcile_handoffs(session)
        return _ok(counts)
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/workflow-sla ───────────────────────────────────
# E-DG S13(P1-3): human-gate SLA processor — pending gate 가 방치되지 않게 reminder→escalation→
# timeout(keep_pending 기본·auto_approve 금지조건) 으로 제품이 독촉. hitl-timeouts 와 별도 endpoint.

@router.get("/workflow-sla")
async def workflow_sla(
    request: Request,
    # story #2461(§6 봉합③ part2): 위 workflow_handoff_watchdog와 동일 근거 — 전용 워커풀.
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.workflow_sla_processor import process_sla
        counts = await process_sla(session)
        return _ok(counts)
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/recipe-repeat-tick ─────────────────────────────
# story #3337(선생님 4바퀴 실사고, 페드루 PO 설계 확定 2026-09-02) — 사이클형 레시피 정의의
# 반복(payload.repeat)을 제품이 직접 발행. GCP Cloud Scheduler가 직접 침(레포 밖 SSOT,
# workflow-sla와 동형 — Next.js /api/cron 프록시 불요). 잡 이름·주기는 PR 본문 참조(PO 등록).

@router.get("/recipe-repeat-tick")
async def recipe_repeat_tick(
    request: Request,
    # workflow_sla/workflow_handoff_watchdog와 동일 근거 — FOR UPDATE SKIP LOCKED 배치가
    # 요청 primary 풀 예산을 소모하지 않게 전용 워커풀.
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.recipe_repeat_scheduler import process_recipe_repeat_ticks
        counts = await process_recipe_repeat_ticks(session)
        return _ok(counts)
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/workflow-grandfather-backfill ──────────────────
# E-DG S19(P0-5): line enable 시점 in-flight story grandfather backfill(read-only·Gate 0·
# idempotent). allowlist(=명시 enable) org 만 대상. board freeze 0.

@router.get("/workflow-grandfather-backfill")
async def workflow_grandfather_backfill(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.workflow_grandfather import backfill_grandfather, resolve_backfill_orgs
        # B1: allowlist org + global-enable(allowlist 빈+enabled) 시 in-flight org 전체 커버.
        orgs = await resolve_backfill_orgs(session)
        results = {str(oid): await backfill_grandfather(session, oid) for oid in orgs}
        return _ok({"orgs": len(orgs), "results": results})
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/seed-default-story-line ────────────────────────
# E-DG S16: 뭉클랩(기본) org 의 default story line 을 published(shadow)로 시드(idempotent). PO 트리거.
# ?org_id= 로 다른 org 시드. default-off·shadow 라 라이브 무영향.

@router.get("/seed-default-story-line")
async def seed_default_story_line_cron(
    request: Request,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID | None = Query(default=None),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.workflow_line_seed import seed_default_story_line
        result = await seed_default_story_line(session, org_id)
        return _ok(result)
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/entity-references-orphan-check ─────────────────
# story #2274(C-1c) AC4: count_orphan_types(#2259가 만든 함수)에 「도는 자리」를 준다 —
# 안 그러면 그 함수 자체가 「만들어졌는데 도는 자리가 없는」 것이 된다. 정상은 0(registry
# 밖 타입이 entity_references에 하나도 안 쌓였다는 뜻) — 0이 아니면 write 경로 어딘가
# (registry 검증을 우회한 직접 INSERT 등)가 오타/미등록 타입을 조용히 통과시킨 것이다.
# ⛔이 엔드포인트는 데이터를 바꾸지 않는다(read-only 점검) — 결과는 응답 JSON + 로그에
# 남는다(logger.warning으로 0이 아닌 경우 특히 눈에 띄게).
# ⛔#2273에서 이 엔드포인트를 처음 붙였을 때 CI가 전역 401로 깨졌다 — 원인은 이 엔드포인트
# 자체가 아니라, 그때 짠 테스트가 CRON_SECRET을 monkeypatch 없이 직접 대입해 복원을 안 한
# 것이었다(#2274 AC1, 재현까지 완료). 이 엔드포인트 코드 자체는 다른 cron 엔드포인트와
# 동일한 verify_cron() 패턴 그대로다(AC7 — 인증을 새로 발명하지 않는다).

@router.get("/entity-references-orphan-check")
async def entity_references_orphan_check(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.reference_registry import count_orphan_types
        orphans = await count_orphan_types(session)  # org_id=None → 전체 org
        total = sum(orphans.values())
        if total:
            logger.warning("entity_references orphan types found: %s (total=%d)", orphans, total)
        return _ok({"orphans": orphans, "total": total})
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/zero-referenced-entities-check ─────────────────
# story #2277(E-CONNECT) AC1/AC2/AC3 — "이것을 가리키는 참조가 0건"인 doc·story 수를 센다.
# #2274와 동일 패턴(verify_cron·read-only·다른 인증 발명 없음, AC7 동형 근거).
#
# ⛔AC5(권한)는 이 cron에 안 붙는다(PO 판정 2026-07-29) — cron엔 「보는 사람」이 없어 권한
# 축이 서지 않는다. AC5는 이 수를 사용자에게 노출하는 층이 생길 때 그 층에 붙는다.
#
# ⛔AC2 최종판정(PO, dev 실측 후 정정, 2026-07-29): 표·노출층은 «짓지 않는다». dev 실측
# (`sprintable-verify-oneoff` job 재사용, CRON_SECRET 불필요 — job이 private-IP로 dev DB에
# 직접 접속): doc 871/883·story 2497/2512가 zero_referenced였으나 `entity_references` 총
# 행수가 62뿐이었다 — 이 수는 「고아」가 아니라 「참조추적 자체가 아직 안 돈 것」(분모미채움)
# 이었다. 지금 표를 지으면 2497건이 「고아」로 보여 없는 문제를 만드는 거짓 지표가 된다.
# AC2는 여기서 "지금은 없다"로 명시하고 닫는다 — ⭐만료 조건: `entity_references_total`이
# 일감 수(story 총량) 대비 유의미해질 때(예: 1/10 초과) 이 수가 비로소 「고아」를 뜻하기
# 시작하고, 그때 표·노출층을 짓는다. 그 전까지 이 cron의 응답+로그가 이 스토리의 「도는
# 자리」 전부다.
#
# ⛔AC3 — 응답은 zero_referenced/total 절대값과 entity_references_total(분모)을 **항상 같이**
# 싣는다(분모 없이 절대값만 보면 다음 사람이 "2497건 고아"로 오독한다 — 오늘 실제로 PO
# 자신이 먼저 그 오독을 할 뻔했다가 스스로 잡았다). caveat 문안은 디디가 세운 것 그대로
# (bare "출처 없음"/"참조 없음" 금지 — 미수집을 "없음"으로 표시하면 거짓이라는 게 핵심).
_AC3_CAVEAT = (
    "관찰된 참조 0건(수집범위: mention/embed, source=chat_message·doc만 — "
    "PR/커밋/증거자유텍스트는 미수집이라 이 수에 없음)"
)


@router.get("/zero-referenced-entities-check")
async def zero_referenced_entities_check(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.backlinks import count_entity_references_total, count_zero_referenced_entities

        zero_referenced = await count_zero_referenced_entities(session)  # org_id=None → 전체 org
        entity_references_total = await count_entity_references_total(session)
        total = sum(zero_referenced.values())
        logger.info(
            "zero-referenced entities: %s (total=%d, entity_references_total=%d)",
            zero_referenced, total, entity_references_total,
        )
        return _ok({
            "zero_referenced": zero_referenced,
            "total": total,
            "entity_references_total": entity_references_total,
            "caveat": _AC3_CAVEAT,
        })
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# story #3781(PO 判 2026-09-10 09:47Z) — 이 자리에 있던 GET /retry-agent-runs 엔드포인트는
# 은퇴됐다. 그라운딩(미르코): `next_retry_at`을 non-null로 채우는 코드가 backend 전체에
# 0건이라(모델 필드 자체는 남아있음 — `deployment_lifecycle.py::build_cards`가 읽어 실
# API 응답(`DeploymentCardResponse.latest_failed_run`)에 싣는 살아있는 소비처가 있어 컬럼은
# 보존) 이 엔드포인트의 WHERE(`next_retry_at IS NOT NULL AND <= now`)는 대상 실행 존재
# 여부와 무관하게 원리적으로 영원히 0행을 골랐다 — "돌지만 절대 못 고른다". PO 실측:
# Cloud Scheduler엔 `retry-agent-runs-dev`가 10분 주기로 등록돼 있었으나(그 잡 자체는
# PO가 배포 뒤 별도로 삭제) dev DB `agent_runs.status='queued'` 행은 0건(이 엔드포인트가
# 만드는 그 전이가 실제로 한 번도 성공한 적이 없었다는 뜻 — 데이터 마이그레이션 불요).
# `status="queued"`는 이 엔드포인트 전용 개념이 아니라
# `deployment_lifecycle.py`의 배포 suspend/activate/fail/terminate 생명주기가 쓰는 정식
# 상태이기도 하다(_hold_queued_runs/_resume_held_runs/_fail_queued_runs) — 그 메커니즘은
# 이 은퇴 범위 밖, 손대지 않았다.


# ─── POST /api/v2/internal/cron/score-ga4-outcomes ────────────────────────────

# story #4405(AC2) — 한 판 상한. 넘은 대상은 pending 그대로 다음 판(매시). 시간 상한은 Cloud Scheduler 기본
# attempt deadline(180초, infra/cloud-scheduler/jobs.json에 따로 안 둠)보다 짧게.
_GA4_SCORE_MAX_CALLS = 50
_GA4_SCORE_TIME_BUDGET_S = 150.0

@router.post("/score-ga4-outcomes")
async def score_ga4_outcomes(
    request: Request,
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    """E-OUTCOME-LOOP S5: GA4 지연 채점 잡.

    measure_after <= now AND outcome_status = 'pending' AND source = 'ga4'인
    story·sprint를 GA4 Data API로 채점.

    story #2041(그라운딩 doc 67b44d1e, PR-C) 근본수정 — ①`get_db`(요청 primary pool) 대신
    `get_worker_db`(story #2461과 동일 전용 소형 풀)로 이관 — GA4 Data API 왕복이 아무리
    길어져도 요청 커넥션 예산을 소모하지 않는다. ②`score_ga4_outcome`의 실 구현(`ga4_client.
    fetch_ga4_metric`)이 동기 blocking gRPC 호출이라 `asyncio.to_thread`로 감싸 이벤트루프도
    블록하지 않게 한다(같은 프로세스의 다른 요청이 이 크론 동안 멈추던 문제 해소).

    ⚠️겹침 방지 미비(그라운딩 시 확認, 이 PR이 새로 만든 결함 아님) — 이 엔드포인트는
    `outcome_status == 'pending'` WHERE 필터 하나뿐, `FOR UPDATE`/advisory lock 등 행 단위
    claim이 없다. 크론 스케줄러가 중첩 호출을 안 만든다는 전제(verify_cron은 인증만, 겹침
    방지 아님)로 원래부터 동작해 왔다 — 이 PR은 그 전제를 바꾸지 않는다(worker pool 이관+
    to_thread 포장 모두 SELECT/커밋 시점 자체는 안 건드림). 겹침 시 최악은 같은 GA4 채점
    호출 중복(비용·quota 낭비)이지 데이터 훼손은 아니다(마지막 write가 이김, 멱등). 실 겹침
    위험이 실측되면 별도 스토리로 SKIP LOCKED/advisory lock 도입 검토.

    story #4405 — **GA4 호출 동안 트랜잭션 · 행 잠금을 쥐지 않는다.** 예전엔 한 트랜잭션 안에서 대상마다 GA4
    (기본 deadline 60초)를 부르고 ORM 필드를 set(autoflush = UPDATE)해, 채점한 sprint · story · goal 행의 UPDATE
    잠금이 끝 커밋까지 쌓였다(그 행을 사용자가 고치면 대기). 이제: ①대상의 값(id · org · metric_definition)만
    읽고 트랜잭션을 끝냄 → ②GA4는 트랜잭션 없이 → ③대상마다 짧은 트랜잭션으로 `outcome_status='pending'`일 때만
    기록(그 사이 사람이 판정했으면 덮지 않는다 — 위 겹침도 이 조건으로 마지막 write가 판정을 덮는 일은 없어짐).
    상한(AC2): 한 판 GA4 호출 `_GA4_SCORE_MAX_CALLS`개 · 전체 `_GA4_SCORE_TIME_BUDGET_S`초 — 넘은 대상은
    pending 그대로 다음 판(`deferred`). 실패한 GA4 대상은 pending으로 남아 매 판 다시 오므로, 앞줄이 늘 같은
    실패 대상으로 차지 않게 대상 순서를 섞는다(updated_at을 건드려 순번을 돌리지 않음 — Story는 updated_at이
    CAS 토큰)."""
    verify_cron(request)

    from app.models.pm import Goal, Sprint, Story
    from app.services.org_time import get_org_timezone
    from app.services.outcome_scorer import score_epic_outcome, score_ga4_outcome

    now = datetime.now(timezone.utc)
    scored: list[dict] = []
    failed: list[dict] = []
    deferred: list[dict] = []
    moved: list[dict] = []

    try:
        # ① 읽기 — 값만 들고 트랜잭션을 끝낸다(행 객체를 들고 외부 호출로 가지 않음).
        targets: list[tuple[str, type, uuid.UUID, uuid.UUID, dict]] = []
        org_timezones: dict[uuid.UUID, str | None] = {}
        for kind, model, extra in (
            ("sprint", Sprint, ()),
            ("story", Story, (Story.deleted_at.is_(None),)),
            ("epic", Goal, ()),
        ):
            rows = (await session.execute(
                select(model.id, model.org_id, model.metric_definition, model.outcome_result).where(
                    model.outcome_status == "pending",
                    model.measure_after.isnot(None),
                    model.measure_after <= now,
                    stays_here(model.org_id),  # story 5225
                    *extra,
                )
            )).all()
            for row_id, org_id, md, outcome_result in rows:
                if not md:
                    continue
                if kind != "epic" and md.get("source") != "ga4":
                    continue
                # story #2843(PO collision 규칙①) — 사람이 done 전이로 먼저 수동 판정했으면 cron이 덮지 않는다.
                # 기록 단계에서 한 번 더 본다(읽은 뒤 사람이 판정한 경우).
                if kind == "epic" and isinstance(outcome_result, dict) and outcome_result.get("source") == "manual":
                    continue
                targets.append((kind, model, row_id, org_id, md))
                if md.get("source") == "ga4" and org_id not in org_timezones:
                    # story #3674(BE 確定 2026-09-07) — GA4 "어제" 계산을 org 시간대로.
                    org_timezones[org_id] = await get_org_timezone(session, org_id)
        await session.commit()
        random.shuffle(targets)

        deadline = time.monotonic() + _GA4_SCORE_TIME_BUDGET_S
        ga4_calls = 0
        for kind, model, row_id, org_id, md in targets:
            source = md.get("source")
            try:
                ga4_scoring: dict | None = None
                if source == "ga4":
                    if ga4_calls >= _GA4_SCORE_MAX_CALLS or time.monotonic() >= deadline:
                        deferred.append({"type": kind, "id": str(row_id)})
                        continue
                    ga4_calls += 1
                    # ② 트랜잭션 없이 — 동기 blocking gRPC라 스레드로(story #2041).
                    ga4_scoring = await asyncio.to_thread(score_ga4_outcome, md, org_timezones.get(org_id))

                # ③ 대상마다 짧은 트랜잭션 — 아직 pending일 때만 기록.
                target = (await session.execute(
                    select(model).where(model.id == row_id, model.outcome_status == "pending").with_for_update()
                )).scalar_one_or_none()
                if target is None or (
                    kind == "epic" and isinstance(target.outcome_result, dict)
                    and target.outcome_result.get("source") == "manual"
                ):
                    await session.commit()
                    continue

                if ga4_scoring is not None:
                    scoring = ga4_scoring
                elif source == "internal_ops":
                    # 하위 스토리 진행률 계산
                    story_rows = await session.execute(
                        select(Story.status).where(
                            Story.epic_id == row_id,
                            Story.deleted_at.is_(None),
                        )
                    )
                    statuses = story_rows.scalars().all()
                    total = len(statuses)
                    done = sum(1 for st in statuses if st == "done")
                    pct = round((done / total * 100) if total > 0 else 0.0, 2)
                    result = score_epic_outcome(md, pct)
                    if result is None:
                        await session.commit()
                        continue
                    scoring = result
                else:
                    scoring = {"outcome_status": "pending", "outcome_result": None}
                # status는 건드리지 않음 — outcome_status/outcome_result만 기록
                target.outcome_status = scoring["outcome_status"]
                target.outcome_result = scoring["outcome_result"]

                # story #2791(P0, event-workflow-unification-design-2790) — preset.goal.measured
                # 서버 자동발행. "pending"(아직 실측 안 됨)은 발행 대상 아님 — hit/miss처럼
                # 실제 값이 확정됐을 때만("목표 측정"이라는 사건 자체가 성립한 시점).
                # best-effort 격리는 호출자(여기) 몫 — cron 잡 자체를 안 깬다.
                if kind == "epic" and scoring["outcome_status"] in ("hit", "miss") and scoring.get("outcome_result"):
                    try:
                        from app.routers.events import publish_preset_event

                        outcome_result = scoring["outcome_result"]
                        await publish_preset_event(
                            session, org_id, "preset.goal.measured",
                            {
                                "goal_id": str(row_id),
                                "metric_value": outcome_result.get("actual"),
                                "metric_unit": outcome_result.get("metric"),
                                "source": source,
                                "measured_at": outcome_result.get("scored_at"),
                            },
                        )
                    except Exception:
                        logger.warning(
                            "preset.goal.measured 자동발행 실패(goal=%s org=%s)",
                            row_id, org_id, exc_info=True,
                        )
                await session.commit()
                scored.append({"type": kind, "id": str(row_id), "outcome_status": scoring["outcome_status"]})
            except Exception as exc:
                await session.rollback()
                if refusal_behind(exc) is not None:  # story 5225: moved while this run was measuring — skipped, not failed (the next run does not pick it at all)
                    moved.append({"type": kind, "id": str(row_id)})
                    continue
                logger.warning("%s scoring failed id=%s: %s", kind, row_id, exc)
                failed.append({"type": kind, "id": str(row_id), "error": str(exc)})

        return _ok({
            "scored": scored, "failed": failed, "deferred": deferred, "moved": moved,
            "total": len(scored) + len(failed),
        })
    except Exception as exc:
        logger.exception("cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/score-hypotheses ──────────────────────────────

@router.post("/score-hypotheses")
async def score_hypotheses_cron(
    request: Request,
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    """E1-S4: Hypothesis 지연 채점 잡(블루프린트 §8.3).

    measure_after <= now 인 active/measuring 가설을 채점 — active→measuring 전이 후
    ga4/internal_ops 지표로 verified|falsified 판정(실패·미지원은 measuring 유지). legacy
    /score-ga4-outcomes와 분리(hypotheses 테이블만). 스케줄 배선은 별도 운영 story.

    story #2041(그라운딩 doc 67b44d1e, PR-C) — `score-ga4-outcomes`와 동일 근거로
    `get_db`(요청 primary pool) 대신 `get_worker_db`로 이관. GA4 채점 자체(동기 blocking
    호출 to_thread 포장)는 `hypothesis_scorer.score_hypotheses` 내부에서 처리(단일 소유
    지점 유지 — 이 함수는 세션 소스만 바꾼다)."""
    verify_cron(request)

    from app.services.hypothesis_scorer import score_hypotheses

    try:
        summary = await score_hypotheses(session)
        await session.commit()
        # story #3180 후속(카디르 QA REQUEST_CHANGES, PR#3593) — commit-then-publish. 배치가
        # 여러 org에 걸칠 수 있어(measure_after 도래 가설 전역 쿼리) org별 1회 push(과다발화
        # 방지 — score_hypotheses가 이미 dedup된 집합을 반환).
        for _org_id in summary.get("attention_org_ids", []):
            from app.services.attention_events import notify_attention_changed

            await notify_attention_changed(_org_id)
        return _ok(summary)
    except Exception as exc:
        logger.exception("score-hypotheses cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/detect-unclosed-loops ──────────────────────────

@router.post("/detect-unclosed-loops")
async def detect_unclosed_loops_cron(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """story #2829(loop-closure P0) — 「닫히지 않은 루프」 감지 + preset.loop.measure_due
    발행. 판정 축·set-once 발행 근거는 app.services.loop_measure_due 모듈독스트링 참조.
    """
    verify_cron(request)

    from app.services.loop_measure_due import detect_unclosed_loops

    try:
        summary = await detect_unclosed_loops(session)
        await session.commit()
        return _ok(summary)
    except Exception as exc:
        logger.exception("detect-unclosed-loops cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/embed-backlog ──────────────────────────────────

@router.post("/embed-backlog")
async def embed_backlog_cron(
    request: Request,
    # story #2461(§6 봉합③ part2, PO 승인 2026-08-05): get_db 대신 get_worker_db — 이 함수
    # 안에서 FOR UPDATE SKIP LOCKED 락을 쥔 채 동기 Vertex AI 호출(asyncio.to_thread로
    # 이벤트루프는 안 막지만 세션/락 자체는 그 구간 내내 열려 있음, 유료 API 중복호출 방지
    # 위해 의도적으로 유지 — embedding_backlog.py docstring 참조)이 요청 primary 풀이 아닌
    # 전용 워커풀에서만 그 시간을 소모하게 한다.
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    """E-LOOP-LEDGER P1-S3: embeddings 백로그(status pending/failed) 배치 임베딩(블루프린트 §P1).

    embed_client(P1-S2, gemini-embedding-001@768) 호출 — 성공 시 ready(벡터 저장), 실패(인증불가/
    API오류/응답이상)는 원인 구분 불가라 pending 유지(false-hit 0 설계 계승, 다음 tick 재시도).
    FOR UPDATE SKIP LOCKED로 중첩 invocation 간 disjoint 배치 보장(workflow_handoff_watchdog 동형).
    tick당 상한 있음(폭주 방지). 신규 write-path(P1-S4)가 쌓은 pending row를 이 cron이 drain.
    """
    verify_cron(request)

    from app.services.embedding_backlog import process_embedding_backlog

    try:
        summary = await process_embedding_backlog(session)
        await session.commit()
        return _ok(summary)
    except Exception as exc:
        logger.exception("embed-backlog cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/embed-backfill ─────────────────────────────────

@router.post("/embed-backfill")
async def embed_backfill_cron(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """E-LOOP-LEDGER P1-S5: 기존 hypothesis/loop/loop_artifact 전체를 embeddings status='pending'으로
    1회 backfill(블루프린트 §P1). 네트워크 I/O 0(enqueue_embedding=INSERT/UPSERT만) — 실제 임베딩은
    P1-S3(embed-backlog) cron이 후속 처리. content_hash 멱등이라 재실행해도 안전(순수 1회성 아님,
    안전하게 재트리거 가능). 신규 마이그 0 — 순수 스크립트로 gcloud/migrate 잡과 무관.
    """
    verify_cron(request)

    from app.services.embedding_backfill import backfill_embeddings

    try:
        counts = await backfill_embeddings(session)
        await session.commit()
        return _ok(counts)
    except Exception as exc:
        logger.exception("embed-backfill cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/unattached-snapshot ────────────────────────────

@router.post("/unattached-snapshot")
async def unattached_snapshot_cron(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """story #2536(E-FLOW-V4 S4): 프로젝트별 unattached_count 일별 스냅샷 append.

    v4 강제(S2, #2532)가 신규 story의 가설/목표 부착을 요구하므로 기존 미매달림 총량이
    시간에 걸쳐 줄어야 하고, 그 추세(스파크라인)를 그리려면 시계열이 필요 — 이 cron이
    매일 실행되며 그 시계열을 쌓는다. append-only(재실행해도 새 행만 추가, upsert 없음).
    """
    verify_cron(request)

    from app.services.unattached_snapshot import compute_and_record_unattached_snapshots

    try:
        results = await compute_and_record_unattached_snapshots(session)
        await session.commit()
        return _ok({"projects": len(results), "results": results})
    except Exception as exc:
        logger.exception("unattached-snapshot cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── S8: storage capacity lifecycle crons ─────────────────────────────────────

_ASSET_GRACE_DAYS = 7
_STORAGE_WARN_THRESHOLD = 0.8
_STORAGE_WARN_COOLDOWN = timedelta(days=7)


@router.get("/assets-grace-hard-delete")
async def assets_grace_hard_delete(
    request: Request,
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    """S8: soft-delete(deleted_at) 7일 경과 asset hard-delete — blob(provider)+row(asset_links FK CASCADE).

    best-effort: blob delete 성공(또는 이미 없음=멱등) 시에만 row 삭제. blob delete 실패 시 row 보존
    →다음 tick 재시도(orphan 0). tick당 최대 500건(폭주 방지).

    story #2041(그라운딩 doc 67b44d1e, PR-D) 근본수정 — 최대 500건 순차 GCS 왕복(provider.
    delete_object, 내부적으로 이미 to_thread 포장돼 이벤트루프는 안 막음) 동안 세션을 붙들고
    있었다. `get_db`(요청 primary pool) 대신 `get_worker_db`(#2461과 동일 전용 소형 풀)로
    이관 — 이 배치가 아무리 오래 걸려도 요청 커넥션 예산과 무관해진다.

    story #4405 — 풀을 옮겨도 그 연결 하나는 GCS 왕복 내내 idle in transaction이었다(대상 SELECT로 연 트랜잭션을
    끝 커밋까지 들고 있음 · 삭제 표시는 커밋 때 한꺼번에 flush). 이제 대상 값(id · container · object_path)만
    읽고 트랜잭션을 끝냄 → GCS 삭제는 트랜잭션 없이 → 성공한 것만 행마다 짧은 트랜잭션으로 row 삭제. row 삭제는
    `deleted_at IS NOT NULL`일 때만 — GCS 삭제 도중 복원(deleted_at 비움)됐으면 row는 남기고 경고(blob은 이미 없음)."""
    verify_cron(request)
    try:
        cutoff = datetime.now(timezone.utc) - timedelta(days=_ASSET_GRACE_DAYS)
        targets = (await session.execute(
            select(Asset.id, Asset.container, Asset.object_path)
            .where(Asset.deleted_at.is_not(None), Asset.deleted_at < cutoff, stays_here(Asset.org_id))  # story 5225: the row could not go, so its file stays too
            .limit(500)
        )).all()
        await session.commit()
        provider = get_storage_provider()
        deleted = 0
        failed = 0
        for asset_id, container, object_path in targets:
            if not await provider.delete_object(container, object_path):
                failed += 1  # blob delete 실패 → row 보존(다음 tick 재시도)
                continue
            # asset_links 는 FK ondelete=CASCADE 로 자동 삭제
            result = await session.execute(
                delete(Asset).where(Asset.id == asset_id, Asset.deleted_at.is_not(None))
            )
            await session.commit()
            if result.rowcount:
                deleted += 1
            else:
                logger.warning("assets-grace-hard-delete: asset %s restored during blob delete — row kept, blob gone", asset_id)
        return _ok({"hard_deleted": deleted, "blob_delete_failed": failed})
    except Exception as exc:
        logger.exception("assets-grace-hard-delete cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/a2a-task-deadline-sweep ────────────────────────
# E-A2A-완성 S-A1(story 2a57dc0f): WORKING 영구정체 방지 — 기존 GetTask 인라인 판정(반응형,
# 캐ller 폴링 의존)과 별개로 폴링과 무관하게 기한 초과 task를 능동적으로 FAILED 전이한다.

@router.get("/a2a-task-deadline-sweep")
async def a2a_task_deadline_sweep(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.a2a_task_lifecycle import sweep_expired_a2a_tasks
        result = await sweep_expired_a2a_tasks(session)
        return _ok(result)
    except Exception as exc:
        logger.exception("cron error (a2a-task-deadline-sweep): %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/agent-run-timeout-sweep ────────────────────────
# story #2161(2026-07-24, 오르테가군 판정): agent_runs 'running' 영구정체 방지 —
# a2a-task-deadline-sweep(위)과 동일 근본·동일 처방(폴링 무관 능동 CAS 전이). deadline_at
# 폴백(NULL이면 started_at + AGENT_RUN_TIMEOUT_HOURS)이 기존 stuck row도 사정권에 넣는다.

@router.get("/agent-run-timeout-sweep")
async def agent_run_timeout_sweep(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.agent_run_lifecycle import sweep_expired_agent_runs
        result = await sweep_expired_agent_runs(session)
        return _ok(result)
    except Exception as exc:
        logger.exception("cron error (agent-run-timeout-sweep): %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/clock-edit-scrub ───────────────────────────────
# story #4733 (S5 · P2 · Kadir's pin on 5182): the words a person typed into a clock-out edit are kept for the length of the flow and never past EDIT_TEXT_TTL — also when the
# computer never answers and nobody presses it again (the scrub on a press / a result only runs when one comes).

@router.post("/clock-edit-scrub")
async def clock_edit_scrub(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.desktop_clock import scrub_all_clock_edits
        scrubbed = await scrub_all_clock_edits(session)  # (the session commits at the end of the request, as the other sweeps rely on)
        return _ok({"scrubbed": scrubbed})
    except Exception as exc:
        logger.exception("cron error (clock-edit-scrub): %s", type(exc).__name__)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


@router.post("/changes-purge")
async def changes_purge(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """story #4951 (Kadir lens A): a changed-file list a person never came back to read is deleted when its 120 seconds are over — the sweep that does not wait for anyone's next read."""
    verify_cron(request)
    try:
        # story 4976 (Kadir lens 5850 · middle 2): the instruction-copy sweep goes FIRST, in its own savepoint and try, and is COMMITTED before the other steps run — «an open instruction's words do not
        # stay on the server past about eleven minutes» must not depend on the three older steps below succeeding (one that keeps failing used to take the whole job — and this sweep — with it)
        prompts: int | None = None
        try:
            async with session.begin_nested():
                from app.services.desktop_relay import purge_stale_prompts

                prompts = await purge_stale_prompts(session)
            await session.commit()
        except Exception as exc:
            logger.exception("cron error (changes-purge · stale prompts): %s", type(exc).__name__)
            await session.rollback()
        from app.services.desktop_changes import purge_audit, purge_expired
        purged = await purge_expired(session)  # (the session commits at the end of the request, as the other sweeps rely on)
        from app.services.desktop_files import purge_expired as purge_expired_files

        files_purged = await purge_expired_files(session)  # story 4983 — a sealed files answer nobody came back to read goes at its end too
        from app.services.desktop_direct import purge_expired as purge_expired_direct

        direct_purged = await purge_expired_direct(session)  # story 4993 — and a sealed answer to an ask for a direct door nobody read
        from app.services.desktop_direct import purge_counts as purge_direct_counts

        direct_counts_purged = await purge_direct_counts(session)  # story 4993 (P3b) — and the counts of a run of the host not reported for 30 days
        from app.services.desktop_record_handoff import purge_expired as purge_expired_handoffs

        handoffs_purged = await purge_expired_handoffs(session)  # story 4978 — and a record-key handoff nobody took
        audit = await purge_audit(session)  # the audit lines past their 90 days
        # story 4972 (카디르 lens M1): the same minute job also lets go of the words of a permission request whose window passed (no new scheduler job: one more cron is one more
        # thing to set up by hand on dev and prod)
        from app.services.agent_permissions import end_orphan_cards, purge_open_cards
        cards = await purge_open_cards(session)
        # a card nobody can open any more (whichever way it went). On its OWN savepoint and try: a failure here (a lock order that meets a report's, a bad statement) rolls back to the savepoint only — the purges above are
        # one transaction with it, and one failed statement would otherwise take them all (lens 5833 L5)
        orphans: int | None = None
        try:
            async with session.begin_nested():
                orphans = await end_orphan_cards(session)
        except Exception as exc:
            logger.exception("cron error (changes-purge · orphan cards): %s", type(exc).__name__)
        # story 4977 B2: a tombstone (a deleted record's ids and counters — no sealed content) past its 7 days; a LIVE record is never aged out. Its own savepoint and try, like the sweep above
        tombstones: int | None = None
        try:
            async with session.begin_nested():
                from app.services.session_records import purge_tombstones

                tombstones = await purge_tombstones(session)
        except Exception as exc:
            logger.exception("cron error (changes-purge · record tombstones): %s", type(exc).__name__)
        # story 5139: the agent API-key failure ledger keeps AUTH_FAILURE_PURGE_DAYS days (0 = off — the default; a deploy alone deletes nothing). Its own savepoint and try, like the sweeps above: one failure here must not take the others
        auth_failures: int | None = None
        try:
            async with session.begin_nested():
                from app.core.config import settings as _settings
                from app.services.agent_auth_failure import purge_old_failures

                auth_failures = await purge_old_failures(session, days=_settings.auth_failure_purge_days, batch=_settings.auth_failure_purge_batch)
        except Exception as exc:
            logger.exception("cron error (changes-purge · auth failure ledger): %s", type(exc).__name__)
        return _ok({"auth_failures_purged": auth_failures, "purged": purged, "files_purged": files_purged, "direct_purged": direct_purged, "direct_counts_purged": direct_counts_purged, "handoffs_purged": handoffs_purged, "audit_purged": audit, "cards_ended": cards, "orphan_cards_ended": orphans, "stale_prompts_ended": prompts, "record_tombstones_purged": tombstones})
    except Exception as exc:
        logger.exception("cron error (changes-purge): %s", type(exc).__name__)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/account-purge ─────────────────────────────────
# story #4752: the personal data of an account deleted at least ACCOUNT_PURGE_GRACE_DAYS ago is anonymized (what the deletion copy promises). Bounded per run, idempotent.

@router.post("/account-purge")
async def account_purge(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.account_purge import purge_deleted_accounts
        purged = await purge_deleted_accounts(session)  # (the session commits at the end of the request)
        return _ok({"purged": purged})
    except Exception as exc:
        logger.exception("cron error (account-purge): %s", type(exc).__name__)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


@router.get("/storage-usage-warn")
async def storage_usage_warn(
    request: Request,
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    """S8: SaaS org storage 사용량이 캡의 80%+ 면 owner/admin 경고 메일(dedup·cooldown 7일).

    org_subscription(active) 대상. 캡 미정의 tier=무제한(skip). 80% 미만 복귀 시 마커 re-arm(재크로싱 시
    즉시 재경고). 메일 실패는 best-effort(개별 흡수). cooldown 내 재발송 금지(storage_warn_notified_at).

    story #2041(그라운딩 doc 67b44d1e, PR-D) 근본수정 — ①`get_db`→`get_worker_db`(#2461과
    동일 전용 소형 풀). ②`send_email`이 완전 동기(blocking resend/smtplib)라 세션 점유+
    이벤트루프 블록이 동시에 났다(그라운딩 판정 "storage 2크론 중 더 나쁨") — `asyncio.
    to_thread`로 포장."""
    verify_cron(request)
    try:
        now = datetime.now(timezone.utc)
        subs = list((await session.execute(
            select(OrgSubscription).where(OrgSubscription.status == "active", stays_here(OrgSubscription.org_id))  # story 5225: no mail about a server it left
        )).scalars().all())
        # story #2906(선생님 확定 2026-08-21) — SSOT를 offering_versions로 이관(check_storage_capacity와
        # 동일 소스, 구 twin(plan_tier_limits) 결별). 이관 전엔 「경고 임계(이 cron)≠거부 임계(#2906
        # 이전 check_storage_capacity)」split-brain 위험이 실재했다 — DISTINCT ON으로 tier당 대표 1행
        # (currency 무관·ASC 결정적 — `_get_org_storage_limits`와 동일 규율).
        caps = {
            t: mb for t, mb in (await session.execute(
                text(
                    "SELECT DISTINCT ON (tier) tier, storage_mb_limit FROM offering_versions "
                    "WHERE effective_to IS NULL ORDER BY tier, currency ASC"
                )
            )).all()
        }
        notified = 0
        for sub in subs:
            cap_mb = caps.get(sub.tier)
            if not cap_mb:
                continue  # 캡 미정의 tier = 무제한
            cap_bytes = int(cap_mb) * 1024 * 1024
            used = int((await session.execute(
                select(func.coalesce(func.sum(Asset.size_bytes), 0)).where(
                    Asset.org_id == sub.org_id, Asset.deleted_at.is_(None)
                )
            )).scalar_one())
            if used < cap_bytes * _STORAGE_WARN_THRESHOLD:
                if sub.storage_warn_notified_at is not None:  # 80% 미만 복귀 → re-arm
                    await session.execute(
                        update(OrgSubscription)
                        .where(OrgSubscription.id == sub.id)
                        .values(storage_warn_notified_at=None)
                    )
                continue
            if (
                sub.storage_warn_notified_at is not None
                and (now - sub.storage_warn_notified_at) < _STORAGE_WARN_COOLDOWN
            ):
                continue  # cooldown 내 — 재발송 금지(dedup)
            recipients = [
                r for r in (await session.execute(
                    select(User.email, User.locale)
                    .join(OrgMember, User.id == OrgMember.user_id)
                    .where(
                        OrgMember.org_id == sub.org_id,
                        OrgMember.role.in_(["owner", "admin"]),
                        OrgMember.deleted_at.is_(None),
                    )
                )).all()
            ]
            pct = round(used / cap_bytes * 100, 1)
            # story #3205(AC3) — 어드민 locale 기준 분기(수신자별 개별). 기존엔 en 고정이었다.
            for em, locale_value in recipients:
                recipient_locale = resolve_locale(locale_value)
                copy = STORAGE_WARN_COPY[recipient_locale]
                subject = copy["subject"].format(pct=pct)
                content = copy["body"].format(pct=pct, used_mb=used // (1024 * 1024), cap_mb=cap_mb)
                html = render_email_shell(content, locale=recipient_locale)
                try:
                    await asyncio.to_thread(send_email, em, subject, html)
                except Exception:
                    logger.warning("storage-usage-warn email 실패 org=%s", sub.org_id, exc_info=True)
            await session.execute(
                update(OrgSubscription)
                .where(OrgSubscription.id == sub.id)
                .values(storage_warn_notified_at=now)
            )
            notified += 1
        await session.commit()
        return _ok({"notified_orgs": notified})
    except Exception as exc:
        logger.exception("storage-usage-warn cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── story #3176(결제②-C): AU 80%/90%/유예 경고 + paused 캐시 크론 ──────────────

_AU_WARN_80_THRESHOLD = 0.8
_AU_WARN_90_THRESHOLD = 0.9
_AU_WARN_90_COOLDOWN = timedelta(days=7)  # storage_usage_warn과 동형(90%만 이메일 대상).
_AU_GRACE_WINDOW = timedelta(days=7)
_AU_GRACE_OVERAGE_RATIO = 1.10  # 110%


@router.get("/au-usage-warn")
async def au_usage_warn(
    request: Request,
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    """story #3176 — doc `au-limit-enforcement-grounding-3176` §1.3 구현. AU는 storage와
    달리 80%(마커만·이메일 없음, §11.1 "제품내경고"는 FE 별도 스토리 — 페드루 PO 조건②)·
    90%(관리자 메일, storage_usage_warn과 동형 cooldown/re-arm)·100%+유예(110% 또는 7일 중
    먼저, Free는 유예 없이 즉시)의 3단계를 이 크론 한 번의 순회로 전부 계산해 캐시한다.

    ⛔`au_paused_at`은 요청마다 재계산하지 않는다(§1.3 (b)안, PO 승인) — 미들웨어/auth
    dependency(`ee/plan_limits.py::check_au_not_paused`)는 이 크론이 써둔 캐시만 읽는다.
    `au_eval_at`은 **처리된 모든 org에 대해 무조건** now()로 갱신한다 — 크론이 죽거나 이
    org까지 못 왔으면(예외로 중간에 멈추면) 그 org의 au_eval_at이 그대로 stale해지고,
    check_au_not_paused()가 stale 캐시를 fail-open으로 처리한다(페드루 PO 조건, 2026-08-28).
    """
    verify_cron(request)
    try:
        from ee.plan_limits import KNOWN_TIERS  # type: ignore[import]

        now = datetime.now(timezone.utc)
        period_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        subs = list((await session.execute(
            select(OrgSubscription).where(OrgSubscription.status == "active", stays_here(OrgSubscription.org_id))  # story 5225: no mail about a server it left
        )).scalars().all())
        # storage_usage_warn과 동일 규율 — tier당 대표 1행(currency 무관·ASC 결정적).
        au_limits = {
            t: lim for t, lim in (await session.execute(
                text(
                    "SELECT DISTINCT ON (tier) tier, au_limit FROM offering_versions "
                    "WHERE effective_to IS NULL ORDER BY tier, currency ASC"
                )
            )).all()
        }
        evaluated = 0
        notified_90 = 0
        newly_paused = 0
        for sub in subs:
            if sub.tier not in KNOWN_TIERS:
                logger.error("au-usage-warn: unknown tier %r org_id=%s — skipping(fail-open)", sub.tier, sub.org_id)
                continue  # au_eval_at도 갱신 안 함 — 다음 요청은 stale 캐시로 자연히 fail-open.
            au_limit = au_limits.get(sub.tier)
            if not au_limit or au_limit <= 0:
                logger.error("au-usage-warn: no/invalid au_limit for tier=%r org_id=%s — skipping(fail-open)", sub.tier, sub.org_id)
                continue
            current = int((await session.execute(
                text(
                    "SELECT current_value FROM usage_meters WHERE org_id = :oid "
                    "AND meter_type = 'automation_units' AND period_start = :ps"
                ),
                {"oid": str(sub.org_id), "ps": period_start},
            )).scalar() or 0)
            pct = current / au_limit

            values: dict = {"au_eval_at": now}

            # 80% — 마커만(이메일 없음, FE 노출은 별도 스토리).
            if pct >= _AU_WARN_80_THRESHOLD:
                if sub.au_warn_80_notified_at is None:
                    values["au_warn_80_notified_at"] = now
            elif sub.au_warn_80_notified_at is not None:
                values["au_warn_80_notified_at"] = None  # re-arm

            # 90% — 관리자 메일(storage_usage_warn과 동형 cooldown).
            if pct >= _AU_WARN_90_THRESHOLD:
                if (
                    sub.au_warn_90_notified_at is None
                    or (now - sub.au_warn_90_notified_at) >= _AU_WARN_90_COOLDOWN
                ):
                    recipients = [
                        r for r in (await session.execute(
                            select(User.email, User.locale)
                            .join(OrgMember, User.id == OrgMember.user_id)
                            .where(
                                OrgMember.org_id == sub.org_id,
                                OrgMember.role.in_(["owner", "admin"]),
                                OrgMember.deleted_at.is_(None),
                            )
                        )).all()
                    ]
                    pct_display = round(pct * 100, 1)
                    # story #3205(AC3) — 어드민 locale 기준 분기(수신자별 개별). 기존엔 en 고정.
                    for em, locale_value in recipients:
                        recipient_locale = resolve_locale(locale_value)
                        copy = AU_WARN_COPY[recipient_locale]
                        subject = copy["subject"].format(pct=pct_display)
                        content = copy["body"].format(pct=pct_display, current=current, au_limit=au_limit)
                        html = render_email_shell(content, locale=recipient_locale)
                        try:
                            await asyncio.to_thread(send_email, em, subject, html)
                        except Exception:
                            logger.warning("au-usage-warn email 실패 org=%s", sub.org_id, exc_info=True)
                    values["au_warn_90_notified_at"] = now
                    notified_90 += 1
            elif sub.au_warn_90_notified_at is not None:
                values["au_warn_90_notified_at"] = None  # re-arm

            # 100%+유예 — Free는 유예 없이 즉시 paused(§11.2 "Free AU: 즉시 경고→쓰기 중지").
            if pct >= 1.0:
                if sub.tier == "free":
                    paused = True
                else:
                    grace_started = sub.au_grace_started_at
                    if grace_started is None:
                        grace_started = now
                        values["au_grace_started_at"] = grace_started
                    grace_expired = (now - grace_started) >= _AU_GRACE_WINDOW
                    overage_expired = pct >= _AU_GRACE_OVERAGE_RATIO
                    paused = grace_expired or overage_expired
            else:
                paused = False
                if sub.au_grace_started_at is not None:
                    values["au_grace_started_at"] = None  # 100% 아래로 복귀 — 유예 해제.

            if paused and sub.au_paused_at is None:
                values["au_paused_at"] = now
                newly_paused += 1
            elif not paused and sub.au_paused_at is not None:
                values["au_paused_at"] = None

            await session.execute(
                update(OrgSubscription).where(OrgSubscription.id == sub.id).values(**values)
            )
            evaluated += 1
        await session.commit()
        return _ok({"evaluated_orgs": evaluated, "notified_90pct": notified_90, "newly_paused": newly_paused})
    except Exception as exc:
        logger.exception("au-usage-warn cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/db-connection-stats ─────────────────────────

@router.get("/db-connection-stats")
async def db_connection_stats(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """SID f2fe1c5e/#2040 AC2: pg_stat_activity를 application_name(서비스:리비전[:연결종류])·
    state별로 집계 — "어느 서비스가 커넥션을 몇 개 쓰는지 분해할 수 없다"는 계측 부재를 없앤다.

    backend가 아닌 application_name(internal-api·migration job·운영 psql 등)은 db_application_name()
    태그가 없으므로 그대로 노출돼 "예산에 안 잡힌 소비자"를 이 표에서 바로 식별할 수 있다.

    2026-07-20 오르테가군 실측(dev 100 중 78이 무태그)으로 application_name·state만으로는
    무태그 소비자를 더 쪼갤 수 없다는 게 드러나 usename·최대 idle 시간(초)을 추가했다 —
    다른 저장소(internal-api)를 건드리지 않고도 DB 역할(usename)로 후보를 좁히고, 오래
    idle인지(누수 후보) 짧게 회전하는지(정상 소비)를 구분한다.

    2026-07-20 후속 실측 2건 반영:
    - `client_addr`는 Cloud SQL이 Unix socket으로 연결돼 항상 빈 값으로만 나와 폐기했다
      (오르테가군 실측 — 발신 IP 후보 좁히기 축으로는 쓸모없음. 실패한 축을 기록해 다음
      사람이 같은 시도를 반복하지 않게 한다).
    - 그룹별 "최대" idle 하나만으로는 "이상치 1개+정상 68개"와 "69개 전부 방치"를 구분할 수
      없다(오르테가군 지적 — 오늘 이 형태의 함정을 이미 다섯 번 밟았다) → idle 구간별
      **개수 분포**(`>1h`/`10m-1h`/`1m-10m`/`<1m`)로 바꿔 실제 분포를 본다.
    """
    verify_cron(request)
    try:
        result = await session.execute(
            text(
                """
                SELECT
                    COALESCE(application_name, '') AS application_name,
                    COALESCE(state, '') AS state,
                    COALESCE(usename, '') AS usename,
                    CASE
                        WHEN state_change IS NULL THEN 'unknown'
                        WHEN now() - state_change >= interval '1 hour' THEN '>1h'
                        WHEN now() - state_change >= interval '10 minutes' THEN '10m-1h'
                        WHEN now() - state_change >= interval '1 minute' THEN '1m-10m'
                        ELSE '<1m'
                    END AS idle_bucket,
                    count(*) AS count,
                    MAX(EXTRACT(EPOCH FROM (now() - state_change)))::int AS max_idle_seconds
                FROM pg_stat_activity
                WHERE datname = current_database()
                GROUP BY application_name, state, usename, idle_bucket
                ORDER BY count DESC
                """
            )
        )
        rows = [
            {
                "application_name": r.application_name,
                "state": r.state,
                "usename": r.usename,
                "idle_bucket": r.idle_bucket,
                "count": r.count,
                "max_idle_seconds": r.max_idle_seconds,
            }
            for r in result
        ]
        return _ok({"rows": rows, "total": sum(r["count"] for r in rows)})
    except Exception as exc:
        logger.exception("db-connection-stats cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/toss-billing-maintenance ───────────────────────
# 결제②-C3(story #2494): dunning 재시도(story #2907 daily cadence) + pending 대사
# (reconciliation). "신규 결제 주기 도래" 트리거(trigger_due_charges)는 story #2502
# (완료, 2026-08-21 이전)가 전제를 채운 뒤 #2907이 실제로 채웠다 — dunning의 진입점
# (여기서 실패해야 sweep_dunning_retries가 이어받는다)이라 dunning보다 먼저 돈다.
@router.get("/toss-billing-maintenance")
async def toss_billing_maintenance(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.billing_scheduler import (
            sweep_dunning_retries,
            sweep_expired_grants,
            sweep_stale_pending_orders,
            trigger_due_charges,
        )
        from app.services.org_subscription_downgrade import sweep_pending_tier_downgrades

        # story #4335 — 결제 시도(checkout · change-tier) 쓸기는 하루 한 번인 이 잡이 아니라 5분 잡(`billing-payment-attempts`)이 한다.
        renewal_result = await trigger_due_charges(session)
        dunning_result = await sweep_dunning_retries(session)
        reconciliation_result = await sweep_stale_pending_orders(session)
        # story #2777 PR2 — 어드민 credit_grant의 자가회수. 신규 cron 잡 발명 대신 이
        # 기존 billing-maintenance 표면에 동거(PO 지시 2026-08-18).
        grant_sweep_result = await sweep_expired_grants(session)
        # story #2881 — 하향 예약 갱신일 적용도 동일 원칙(신규 cron 잡 발명 대신 동거).
        # ⛔이 엔드포인트 자체를 부르는 Cloud Scheduler 잡이 아직 전 리전 0건(story #2896
        # 대기) — 코드는 완결이지만 라이브 집행은 그 잡 착지 後(PR 본문 참고).
        downgrade_sweep_result = await sweep_pending_tier_downgrades(session)
        return _ok({
            "renewal": renewal_result, "dunning": dunning_result,
            "reconciliation": reconciliation_result, "grant_sweep": grant_sweep_result,
            "downgrade_sweep": downgrade_sweep_result,
        })
    except Exception as exc:
        logger.exception("toss-billing-maintenance cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/billing-payment-attempts ──────────────────────
# story #4335(PO 04:08Z «Toss 결과 모름 = 비종결») — 결제 시도 쓸기 5분 잡: 진행 중 시도 대사 · 청구 시작 흔적이 있는 종결 시도
# 재조회(24시간) · 환불 대기. 시도마다 `next_check_at`으로 간격을 늘려 가며 부르고, 한 틱은 예산(240초) 안에서 끝난다.
@router.post("/billing-payment-attempts")
async def billing_payment_attempts(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.billing_payment_attempt import sweep_processing_attempts

        return _ok(await sweep_processing_attempts(session))
    except Exception as exc:
        logger.exception("billing-payment-attempts cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/toss-daily-reconciliation ──────────────────────
# 결제②-C4(story #2495): confirmed billing_orders가 실제로 Toss와 금액이 맞는지 재확認
# (§2 step8) — C3의 sweep_stale_pending_orders(pending 축)와 짝인 별개 축이라 별도 잡.
@router.get("/toss-daily-reconciliation")
async def toss_daily_reconciliation(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        from app.services.billing_reconciliation import daily_reconcile_confirmed_orders

        result = await daily_reconcile_confirmed_orders(session)
        return _ok(result)
    except Exception as exc:
        logger.exception("toss-daily-reconciliation cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── GET /api/v2/internal/cron/refresh-channel-tokens ──────────────────────────
# story #3373(Phase1·마케팅운영) — channel_connections 만료 임박 토큰 자동 갱신(AC4). 만료
# 실패는 status='expired'로 전이(owner 알림은 후속 FE 스토리 몫 — 이 잡은 상태 전이까지만).
@router.get("/refresh-channel-tokens")
async def refresh_channel_tokens(
    request: Request,
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    verify_cron(request)
    try:
        import httpx as _httpx
        from app.services.channel_connection import (
            apply_refresh_failure, apply_refresh_result, decrypt_for_use, decrypt_refresh_token_for_use,
            list_connections_due_for_refresh,
        )
        from app.services.threads_oauth import ThreadsOAuthError, refresh_long_lived_token as refresh_threads_token
        from app.services.instagram_oauth import (
            InstagramOAuthError, refresh_long_lived_token as refresh_instagram_token,
        )
        from app.services.x_oauth import XOAuthError, refresh_access_token as refresh_x_token
        from app.services.x_sandbox_oauth import refresh_access_token as refresh_x_sandbox_token
        from app.services.youtube_oauth import YouTubeOAuthError, refresh_access_token as refresh_youtube_token
        from app.services.youtube_sandbox_oauth import refresh_access_token as refresh_youtube_sandbox_token
        from app.services.channel_app_credentials import resolve_app_credentials

        # story #3320 — Phase1은 threads만 구현했던 skip-guard(`continue`)를 채널→
        # 갱신함수 명시 dict로 확장(get_publish_client_module의 dispatch dict 근본
        # 처방과 같은 사상 — "모르는 채널은 조용히 스킵"까지는 fail-closed로서
        # 안전하지만, instagram은 이제 "아는 채널"이니 여기도 등록해야 실제로
        # 갱신된다. 등록 안 된 채널은 여전히 스킵되고 다음 refresh tick도 못
        # 건드리므로 만료 방치 위험 — 새 채널 추가 시 이 dict도 같이 늘릴 것).
        #
        # story #3598(BE·중형, PO 確定 2026-09-06) — facebook은 «의도적 부재»(조용히
        # 빠진 게 아니다). Meta 문서: 장기 사용자 토큰으로 얻은 페이지 액세스 토큰은
        # 만료되지 않는다(channel_adapters.py::"facebook".refresh_mode 주석에 인용문
        # 전문) — 시간 경과로 갱신이 필요한 경로 자체가 없다. facebook 연결은 이제
        # refresh_mode="manual"이라 list_connections_due_for_refresh()가 애초에 이
        # 루프로 올리지도 않는다(can_auto_refresh("manual")==False) — 이 dict에 없는
        # 건 "몰라서"가 아니라 "필요 없어서"다. facebook에 필요한 건 갱신이 아니라
        # «무효화 감지»(classify_graph_oauth_error·샌드박스 마커 3종이 담당, 발행/댓글
        # 수집 시점에 401/403으로 드러난다 — cron 사전 갱신과는 다른 자리).
        _REFRESH_FN_BY_CHANNEL = {"threads": refresh_threads_token, "instagram": refresh_instagram_token}
        # story #3808(Phase3·3-3 PR1) — X류(refresh_mode="refresh_token", **1회용
        # 회전**)는 access_token이 아니라 refresh_token을 provider에 보내고 client_id/
        # secret confidential-client 인증이 필요해(threads/instagram의 reissue_from_
        # access_token 그랜트와 다른 그랜트 — 그쪽은 secret 불요) 위 dict와 나란히
        # 병렬 등재한다(기존 채널 dispatch·시그니처 무변경, 회귀 0). 반환 3튜플
        # (new_access_token, new_refresh_token, expires_in)의 두 번째 값이 바로 이
        # PR이 짝으로 얹은 `apply_refresh_result(new_refresh_token=...)` 슬롯으로 간다
        # — 여기서 안 갈아 끼우면 다음 tick이 이미 provider가 무효화한 옛 refresh_
        # token으로 또 시도해 항상 실패한다(1회용 회전의 핵심 위험).
        _ROTATING_REFRESH_FN_BY_CHANNEL = {
            "x": refresh_x_token, "x_sandbox": refresh_x_sandbox_token,
            # story #3815(Phase3·3-5 PR1) — youtube_oauth.py 상단 딱지: Google은
            # 회전하지 않지만 이 dispatch 계약(3튜플 반환)을 그대로 재사용한다.
            "youtube": refresh_youtube_token, "youtube_sandbox": refresh_youtube_sandbox_token,
        }
        _OAUTH_ERROR_TYPES = (ThreadsOAuthError, InstagramOAuthError, XOAuthError, YouTubeOAuthError)

        from app.services.external_call_tx import end_transaction_before_external_call

        rows = await list_connections_due_for_refresh(session, now=datetime.now(timezone.utc))
        refreshed, failed = 0, 0
        async with _httpx.AsyncClient(timeout=15) as client:
            for row in rows:
                rotating_refresh_fn = _ROTATING_REFRESH_FN_BY_CHANNEL.get(row.channel)
                if rotating_refresh_fn is not None:
                    current_refresh_token = decrypt_refresh_token_for_use(row)
                    if current_refresh_token is None:
                        await apply_refresh_failure(session, connection=row, error_message="no stored refresh token")
                        failed += 1
                        continue
                    app_credentials = await resolve_app_credentials(session, org_id=row.org_id, channel=row.channel)
                    if app_credentials is None:
                        await apply_refresh_failure(session, connection=row, error_message="no app credentials registered")
                        failed += 1
                        continue
                    app_id, app_secret = app_credentials
                    await end_transaction_before_external_call(session)  # story #4404 — reads only before the call
                    try:
                        new_access_token, new_refresh_token, expires_in = await rotating_refresh_fn(
                            client, refresh_token=current_refresh_token, app_id=app_id, app_secret=app_secret,
                        )
                    except _OAUTH_ERROR_TYPES as exc:
                        await apply_refresh_failure(session, connection=row, error_message=exc.message)
                        failed += 1
                        continue
                    finally:
                        del current_refresh_token, app_secret
                    await apply_refresh_result(
                        session, connection=row, new_access_token=new_access_token, expires_in_seconds=expires_in,
                        new_refresh_token=new_refresh_token,
                    )
                    refreshed += 1
                    continue

                refresh_fn = _REFRESH_FN_BY_CHANNEL.get(row.channel)
                if refresh_fn is None:
                    continue  # 미등록 채널(sandbox류 등)은 갱신 대상 아님(토큰 자체가 더미이거나 없음)
                current_token = decrypt_for_use(row)
                if current_token is None:
                    await apply_refresh_failure(session, connection=row, error_message="no stored access token")
                    failed += 1
                    continue
                await end_transaction_before_external_call(session)  # story #4404 — reads only before the call
                try:
                    new_token, expires_in = await refresh_fn(client, current_token=current_token)
                except _OAUTH_ERROR_TYPES as exc:
                    await apply_refresh_failure(session, connection=row, error_message=exc.message)
                    failed += 1
                    continue
                finally:
                    del current_token
                await apply_refresh_result(session, connection=row, new_access_token=new_token, expires_in_seconds=expires_in)
                refreshed += 1
        return _ok({"checked": len(rows), "refreshed": refreshed, "failed": failed})
    except Exception as exc:
        logger.exception("refresh-channel-tokens cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)


# ─── POST /api/v2/internal/cron/publication-commands ──────────────────────────
# story #3414(Phase1·마케팅운영, 페드루 PO 確定 2026-09-04) — 발행 명령 워커. 예약(scheduled_
# at)이 도래했거나 재시도 대기(next_attempt_at)가 도래한 pending publication_commands를
# SKIP LOCKED 배치로 집어 처리한다. 즉시 발행(scheduled_at 없음)은 보통 그 요청 안에서
# 동기로 이미 끝나 있어야 하고, 이 워커가 그런 행을 집는다면 그 동기 경로가 중간에
# 죽은 경우의 자가치유다. workflow_sla_processor.py::process_sla와 동형(상한 있는 배치·
# cron 겹침 시 중복 처리 방지).

@router.post("/publication-commands")
async def publication_commands_tick(
    request: Request,
    session: AsyncSession = Depends(get_worker_db),
) -> JSONResponse:
    verify_cron(request)
    # story #4336 PR2 — 공용 작업 줄이 이 틱의 남은 예산을 쓰도록 틱 시작 시각을 잡아 둔다.
    tick_started = time.monotonic()
    try:
        from app.services.publication_command import process_due_publication_commands
        counts = await process_due_publication_commands(session)
        # story #3497(그라운딩④, 페드루 決定 — 새 Cloud Scheduler 잡 0) — 같은 tick
        # 안에서 due 인사이트 스냅샷도 이어 처리한다. 독립 try — 이 축의 미분류 버그가
        # 이미 성공한 publication_commands 결과 응답까지 500으로 덮으면 안 된다(그
        # 처리 자체는 이미 커밋됐다 — 응답 표시만의 문제).
        try:
            from app.services.insight_snapshots import process_due_insight_snapshots
            counts["insight_snapshots"] = await process_due_insight_snapshots(session)
        except Exception as exc:
            logger.exception("insight-snapshots tick error: %s", exc)
            counts["insight_snapshots"] = {"error": "unhandled"}
        # story #3527(BE 결함, 2026-09-06) — 3516 배선 누락 처방: process_due_comment_
        # collections가 만들어진 뒤 어디서도 호출되지 않아 due 3창(+1h·+1d·+7d) 자동
        # 수집이 dev/라이브에서 한 번도 실행된 적이 없었다(수동 refresh만 실제 동작).
        # insight_snapshots와 같은 자리·같은 피기백 사상(새 Cloud Scheduler 잡 0) —
        # 독립 try로 이 축의 미분류 버그가 이미 커밋된 다른 두 축 결과를 500으로
        # 덮지 않게 한다.
        try:
            from app.services.channel_post_comments import process_due_comment_collections
            counts["comment_collections"] = await process_due_comment_collections(session)
        except Exception as exc:
            logger.exception("comment-collections tick error: %s", exc)
            counts["comment_collections"] = {"error": "unhandled"}
        # story #3547(2026-09-06) — Facebook Page 페이지 선택 중간 상태(TTL 15분) 만료분
        # 스윕. 위 두 축과 같은 피기백 사상(새 Cloud Scheduler 잡 0) — 독립 try.
        try:
            from app.services.channel_oauth_pending_selection import sweep_expired_pending_selections
            counts["oauth_pending_selections_swept"] = await sweep_expired_pending_selections(session)
        except Exception as exc:
            logger.exception("oauth-pending-selections sweep tick error: %s", exc)
            counts["oauth_pending_selections_swept"] = {"error": "unhandled"}
        # story #3672(2026-09-07) — unhandled_error_events 30일 보존 정리. 위 세 축과
        # 같은 피기백 사상(새 Cloud Scheduler 잡 0) — 독립 try.
        try:
            from app.services.unhandled_error_events import sweep_old_unhandled_error_events
            counts["unhandled_error_events_swept"] = await sweep_old_unhandled_error_events(session)
        except Exception as exc:
            logger.exception("unhandled-error-events sweep tick error: %s", exc)
            counts["unhandled_error_events_swept"] = {"error": "unhandled"}
        # story #3722(2026-09-09) — agent_run_tool_calls 30일 보존 정리. 위 축들과 같은
        # 피기백 사상(새 Cloud Scheduler 잡 0) — 독립 try.
        try:
            from app.services.tool_call_recording import sweep_old_tool_calls
            counts["agent_run_tool_calls_swept"] = await sweep_old_tool_calls(session)
        except Exception as exc:
            logger.exception("agent-run-tool-calls sweep tick error: %s", exc)
            counts["agent_run_tool_calls_swept"] = {"error": "unhandled"}
        # story #3806(Phase3·3-2 PR 6, 페드루 PO 確定 2026-09-11 13:27Z) — 봉인
        # sealed_ads_starts_at 도래 게이트 자동 실행. 위 축들과 같은 피기백 사상
        # (새 Cloud Scheduler 잡 0) — 독립 try.
        try:
            from app.services.ads_boost_execution import process_due_ads_boost_starts
            counts["ads_boost_starts"] = await process_due_ads_boost_starts(session)
        except Exception as exc:
            logger.exception("ads-boost-starts tick error: %s", exc)
            counts["ads_boost_starts"] = {"error": "unhandled"}
        # story #3806(Phase3·3-2 PR 11, 페드루 PO 確定 2026-09-11 16:20Z) — 「만들어졌는데
        # 도는 자리 없음」 처방: `process_due_ads_spend_snapshots`가 PR4에서 만들어진
        # 뒤 어떤 cron 축에도 피기백되지 않아(3-7 그라운딩 도중 자체발견) paid 지출이
        # 실제로는 한 번도 자동 수집되지 않고 있었다 — 위 축들과 같은 피기백 사상
        # (새 Cloud Scheduler 잡 0)·독립 try.
        try:
            from app.services.ads_spend_snapshots import process_due_ads_spend_snapshots
            counts["ads_spend_snapshots"] = await process_due_ads_spend_snapshots(session)
        except Exception as exc:
            logger.exception("ads-spend-snapshots tick error: %s", exc)
            counts["ads_spend_snapshots"] = {"error": "unhandled"}
        # story #3813(Phase3·3-4 PR2, 페드루 PO 確定 2026-09-12) — 봉인
        # sealed_newsletter_scheduled_at 도래 게이트 자동 실행(ads_boost_starts와
        # 동형 피기백, 새 Cloud Scheduler 잡 0)·독립 try.
        try:
            from app.services.newsletter_send_execution import process_due_newsletter_sends
            counts["newsletter_sends"] = await process_due_newsletter_sends(session)
        except Exception as exc:
            logger.exception("newsletter-sends tick error: %s", exc)
            counts["newsletter_sends"] = {"error": "unhandled"}
        # story #4141(PO 지적, 2026-09-22 04:50Z) — evidence/artifact entity_references
        # 백필(신설 write-path 前 생성분)을 독립 scripts/jobs CLI 대신 이 tick에 피기백
        # (위 축들과 같은 "새 Cloud Scheduler 잡 0" 사상 — CLI는 gcloud로 돌릴 사람이
        # 있어야 실행되는데 dev 실행 주체가 0이라 탈락). bounded·idempotent(evidence_
        # artifact_reference_backfill.py 모듈 docstring 참조) — 독립 try로 이 축의
        # 미분류 버그가 이미 커밋된 다른 축 결과를 500으로 덮지 않는다.
        try:
            from app.services.evidence_artifact_reference_backfill import (
                sweep_artifact_references,
                sweep_evidence_references,
            )
            evidence_result = await sweep_evidence_references(session)
            artifact_result = await sweep_artifact_references(session)
            counts["entity_references_backfill"] = {
                "evidence": evidence_result.as_dict(),
                "artifact": artifact_result.as_dict(),
            }
        except Exception as exc:
            logger.exception("entity-references-backfill sweep tick error: %s", exc)
            counts["entity_references_backfill"] = {"error": "unhandled"}
        # story #4341 — 운영 알림 재시도(전달 실패 · 받는 곳 미설정으로 pending인 것). 위 축들과 같은 피기백 사상(새 Cloud Scheduler
        # 잡 0) — 독립 try. 자기 세션으로 돌고 한 틱 몫(건수 · 초, operator_alerts.RETRY_TICK_*) 안에서만 — 발행 처리 예산을 먹지 않게.
        try:
            from app.services.operator_alerts import process_due_operator_alerts
            counts["operator_alerts"] = await process_due_operator_alerts()
        except Exception as exc:
            logger.exception("operator-alerts retry tick error: %s", exc)
            counts["operator_alerts"] = {"error": "unhandled"}
        # story #4336 PR2(PO 04:32Z) — 요청 한도를 넘을 수 있는 일(영상 확인 등)의 공용 작업 줄. 같은 피기백 사상(새 Cloud Scheduler 잡 0) ·
        # 독립 try. 발행 명령이 먼저 쓰고 **남은 틱 예산**(틱 예산 = worker_tick_budget_seconds() · 4716과 같은 식) 안에서만 — 종류마다 최악
        # 소요가 남은 예산보다 크면 그 틱엔 시작하지 않고 다음 틱으로.
        try:
            from app.services.background_jobs import process_due_background_jobs
            from app.services.publication_command import worker_tick_budget_seconds
            counts["background_jobs"] = await process_due_background_jobs(
                session, deadline_monotonic=tick_started + worker_tick_budget_seconds(),
            )
        except Exception as exc:
            logger.exception("background-jobs tick error: %s", exc)
            counts["background_jobs"] = {"error": "unhandled"}
        return _ok(counts)
    except Exception as exc:
        logger.exception("publication-commands cron error: %s", exc)
        return _err("INTERNAL_ERROR", "Internal server error", 500)
