"""E1-S4: Hypothesis scorer 최소형 (블루프린트 §8.3·§2.5).

measure_after가 도래한 가설을 채점한다. legacy outcome_scorer(sprint/story/epic)와
완전히 분리 — 본 서비스는 hypotheses 테이블만 건드린다.

상태 전이(§2.5):
    active → measuring   (measure_after <= now, 채점 대상 진입)
    measuring → verified (지표가 임계값 통과 = hit)
    measuring → falsified(통과 못 함 = miss)
    measuring 유지       (GA4 인증불가·데이터없음·회수실패·미지원 source = pending)

지표 채점은 legacy helper를 재사용한다(§8.3.2):
    source='ga4'          → score_ga4_outcome (GA4 Data API)
    source='internal_ops' (metric=completion_pct) → 링크된 스토리 완료율 → score_epic_outcome
    그 외(manual 등)       → 자동 채점 안 함(§10.4), measuring 유지.

🔴P1-S3g fix(2026-07-02, story 7ca1c953): internal_ops 브랜치의 _linked_story_completion_pct가
실 DB 쿼리(Story JOIN)를 한다 — 이 쿼리가 실 Postgres 에러(UndefinedTable/타임아웃 등)로
트랜잭션을 server-level aborted 시키면, 종전엔 except가 Python 예외만 잡고 같은 세션으로
루프를 continue해 이후 batch의 모든 쿼리(다른 hypothesis의 record_outcome_verdicts/
attribute_loop_outcome 포함)가 연쇄 실패하고 cron route의 session.commit()이 조용히
ROLLBACK되어 이미 처리된 다른 hypothesis들의 진행(active→measuring 등)까지 통째 유실될 수
있었다(P1-S7 까심 QA CRITICAL에서 발견된 것과 동일 클래스 — [[feedback_savepoint_failopen_
session_poison]] 참고). score_ga4_outcome/score_epic_outcome(+_linked_story_completion_pct)를
session.begin_nested()(SAVEPOINT)로 격리해, 한 hypothesis의 DB abort가 그 SAVEPOINT만
롤백시키고 batch 내 다른 hypothesis 진행과 outer commit은 오염시키지 않게 한다. GA4 브랜치는
순수 HTTP(fetch_ga4_metric)라 애초에 이 위험이 없음(무관).
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.hypothesis import Hypothesis, HypothesisStoryLink
from app.models.pm import Story
from app.services.org_time import get_org_timezone
from app.services.outcome_scorer import score_epic_outcome, score_ga4_outcome
from app.services.moved_org import stays_here

logger = logging.getLogger(__name__)

# outcome_scorer의 hit/miss → hypothesis lifecycle 상태.
_OUTCOME_TO_STATUS = {"hit": "verified", "miss": "falsified"}


async def _linked_story_completion_pct(session: AsyncSession, hypothesis_id) -> float:
    """internal_ops completion_pct — 가설에 링크된 스토리의 done 비율(%)."""
    rows = (await session.execute(
        select(Story.status)
        .join(HypothesisStoryLink, HypothesisStoryLink.story_id == Story.id)
        .where(
            HypothesisStoryLink.hypothesis_id == hypothesis_id,
            Story.deleted_at.is_(None),
        )
    )).scalars().all()
    total = len(rows)
    done = sum(1 for s in rows if s == "done")
    return round((done / total * 100) if total > 0 else 0.0, 2)


def _score_metric(scoring_source: str | None) -> bool:
    return scoring_source in ("ga4", "internal_ops")


async def score_hypotheses(session: AsyncSession) -> dict[str, Any]:
    """measure_after 도래 가설을 채점. 반환은 카운트/목록(관측 정직성).

    active는 먼저 measuring으로 전이한 뒤 같은 패스에서 채점한다(hit/miss면 verified/falsified,
    아니면 measuring 유지). 호출자(cron route)가 commit한다.
    """
    now = datetime.now(timezone.utc)
    to_measuring: list[str] = []
    verified: list[str] = []
    falsified: list[str] = []
    pending: list[str] = []
    failed: list[dict] = []
    # HO-S4: 해소(verified/falsified) 직후 outcome verdict 배선 결과(가설 적중 이력→trust).
    verdicts_recorded: list[dict] = []
    verdicts_skipped: list[dict] = []
    # E-LOOP-LEDGER S7: 해소 직후 loop outcome 귀속 배선 결과(복리 되먹임 고리).
    loops_attributed: list[dict] = []
    # story #3180(S3 후속) — 자동채점 verified/falsified도 hypothesis_falsified·
    # loop_overdue_hypothesis 파생의 입력이다(transition_hypothesis 수동경로와 동형). 배치
    # 전역 쿼리라 org별로 한 번만 push하도록 모은다(과다발화 방지 — 필수는 아니나 값싼 절약).
    _attention_org_ids: set[str] = set()
    from app.services.hypothesis_outcome_verdict import record_outcome_verdicts
    from app.services.loop_outcome_attribution import attribute_loop_outcome

    hyps = (await session.execute(
        select(Hypothesis).where(
            Hypothesis.measure_after <= now,
            Hypothesis.status.in_(["active", "measuring"]),
            stays_here(Hypothesis.org_id),  # story 5225
        )
    )).scalars().all()

    for hyp in hyps:
        # active → measuring (measure_after 도래)
        if hyp.status == "active":
            hyp.status = "measuring"
            to_measuring.append(str(hyp.id))

        md = hyp.metric_definition or {}
        source = md.get("source")
        try:
            async with session.begin_nested():  # SAVEPOINT — internal_ops의 실 DB 쿼리가 실
                # Postgres 에러를 내도 이 hypothesis 처리만 롤백되고 batch 나머지(이미 flush된
                # active→measuring 등)는 오염되지 않는다. except는 이 async with 밖에서 잡는다.
                if source == "ga4":
                    # story #2041(그라운딩 doc 67b44d1e, PR-C) — 동기 blocking gRPC 호출
                    # (ga4_client.fetch_ga4_metric)이 이벤트루프를 막지 않도록 to_thread로
                    # 포장. md는 순수 dict라 SAVEPOINT/session과 무관하게 안전(session을
                    # 참조하지 않는 스레드 실행).
                    # story #3674(BE 確定 2026-09-07) — GA4 "어제" 계산을 org 시간대로.
                    org_timezone = await get_org_timezone(session, hyp.org_id)
                    scoring = await asyncio.to_thread(score_ga4_outcome, md, org_timezone)
                elif source == "internal_ops":
                    pct = await _linked_story_completion_pct(session, hyp.id)
                    result = score_epic_outcome(md, pct)
                    scoring = result if result is not None else {"outcome_status": "pending", "outcome_result": None}
                else:
                    # manual·미지원 source → 자동 채점 금지(거짓 신호 차단). measuring 유지.
                    scoring = {"outcome_status": "pending", "outcome_result": None}
        except Exception as exc:  # GA4 회수 등 실패 → measuring 유지(위장 금지)
            logger.warning("hypothesis scoring failed id=%s: %s", hyp.id, exc)
            failed.append({"id": str(hyp.id), "error": str(exc)})
            continue

        new_status = _OUTCOME_TO_STATUS.get(scoring["outcome_status"])
        if new_status is not None:
            hyp.status = new_status
            hyp.outcome_result = scoring["outcome_result"]
            (verified if new_status == "verified" else falsified).append(str(hyp.id))
            _hyp_org_id = getattr(hyp, "org_id", None)  # getattr — 일부 단위테스트가 org_id
            # 없는 duck-type fixture(SimpleNamespace)로 hyp를 흉내낸다(실 ORM 행은 항상 있음).
            if _hyp_org_id:
                _attention_org_ids.add(str(_hyp_org_id))
            # HO-S4(AC①): 해소 직후 outcome→verdict 배선(체인: scorer→verdict→trust 닫힘).
            # manual/pending은 여기 도달 안 함(new_status None)이라 verdict 0(AC④).
            vres = await record_outcome_verdicts(session, hyp)
            if vres.get("skipped_reason"):
                verdicts_skipped.append({"hypothesis_id": str(hyp.id), "reason": vres["skipped_reason"]})
            else:
                verdicts_recorded.append({
                    "hypothesis_id": str(hyp.id),
                    "bet": vres.get("bet", []),
                    "execution": vres.get("execution", []),
                })
            # E-LOOP-LEDGER S7: 이 가설에 연결된 measuring 상태 loop 귀속(있으면). loop이 아직
            # measuring에 도달하지 못했으면(전이 배선 갭·별도 스토리) no_measuring_loop로 skip.
            lres = await attribute_loop_outcome(session, hyp)
            if lres.get("attributed"):
                loops_attributed.append({"hypothesis_id": str(hyp.id), "loop_ids": lres["attributed"]})
        else:
            pending.append(str(hyp.id))  # measuring 유지

    # story #3180 후속(카디르 QA REQUEST_CHANGES, PR#3593) — 여기서 직접 push하지 않는다. 이
    # 함수 자신의 docstring 계약대로 "호출자(cron route)가 commit한다" — 커밋 前에 push하면
    # FE 재조회가 아직 안 보이는 배치 결과를 읽는다. org_id 집합만 반환해 호출자
    # (routers/cron.py::score_hypotheses_cron)가 자기 commit 後에 push하게 한다.

    return {
        "to_measuring": to_measuring,
        "verified": verified,
        "falsified": falsified,
        "pending": pending,
        "failed": failed,
        "total": len(hyps),
        "attention_org_ids": sorted(_attention_org_ids),
        # HO-S4(AC②): outcome verdict 배선 결과를 cron response에 노출.
        "verdicts_recorded": verdicts_recorded,
        # S7: loop outcome 귀속 결과를 cron response에 노출(관측 정직성).
        "loops_attributed": loops_attributed,
        "verdicts_skipped": verdicts_skipped,
    }
