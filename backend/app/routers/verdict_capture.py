"""E-CAGE-REFEREE P1 / E-H1-S6: PR·CI verdict 캡처 엔드포인트.

CRON 수동 캡처(capture-pr/capture-review·CRON_SECRET) + H1-S6 GitHub webhook(github-webhook·HMAC).
GitHub webhook이 R5 갭(capture_pr_ci_verdict 프로덕션 호출자 0)을 해소하는 실 runtime 경로다.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.dependencies.database import get_db
from app.models.github_installation import GithubInstallation, GithubWebhookDelivery
from app.models.pm import Story
from app.routers.cron import CRON_SECRET, _err, _ok, verify_cron
from app.services.github_app import get_installation_token
from app.services.merge_verdict_gate import reconcile_merge_gate_with_real_evidence
from app.services.moved_org import refusal_behind
from app.services.pr_story_link import merge_link_evidence, resolve_story_for_pr, upsert_link
from app.services.pr_verdict_comment_parser import parse_verdict_comment
from app.services.verdict_capture import (
    capture_pr_ci_verdict,
    capture_review_verdict,
    check_scope_violation,
    fetch_pr_changed_files,
    fetch_status_check_rollup,
    parse_story_id,
    parse_story_number,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v2/internal/verdict", tags=["verdict-capture", "Trust"])


class CaptureBody(BaseModel):
    pr_title: str
    pr_number: int
    repo: str = "moonklabs/sprintable"
    merged: bool = True
    ci_result: str | None = None


@router.post("/capture-pr")
async def capture_pr_verdict(
    request: Request,
    body: CaptureBody,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """머지된 PR 기준 PR·CI verdict 포착.

    [SID:story_uuid] 태그가 없거나 participation이 없으면 skip(거짓기록 금지).
    """
    verify_cron(request)

    # SID 파싱
    story_id = parse_story_id(body.pr_title)
    if story_id is None:
        return _ok({"skipped_reason": "no_sid_tag", "recorded": []})

    # story 조회 → org_id 획득
    story_r = await session.execute(
        select(Story).where(Story.id == story_id, Story.deleted_at.is_(None))
    )
    story = story_r.scalar_one_or_none()
    if story is None:
        return _ok({"skipped_reason": "story_not_found", "recorded": []})

    try:
        result = await capture_pr_ci_verdict(
            session=session,
            org_id=story.org_id,
            story_id=story_id,
            pr_number=body.pr_number,
            repo=body.repo,
            merged=body.merged,
            ci_result=body.ci_result,
        )
        await session.commit()
        return _ok(result)
    except Exception as exc:
        if refusal_behind(exc) is not None:
            raise  # story 5225: the organization was moved — answered in one place (423), not as a fault of this server
        logger.exception("verdict capture failed: %s", exc)
        return _err("INTERNAL_ERROR", "verdict capture failed", 500)


# ── QA·디자인 게이트 verdict 캡처 ─────────────────────────────────────────────

# story #3963(PO 확定 2026-09-16 16:08Z) — "po" 추가: PO(페드루)의 PR review PASS/CHANGES
# 코멘트도 QA codex verdict와 별개 축으로 원장에 남긴다("누가 낸 CHANGES인지" 구분 가능하게).
# open_defects 정의(3959)는 qa∪po 둘 다 "마지막 판정"으로 센다 — role 자체는 구분해 두되
# 집계 쪽에서 합친다(3959 후속 PR의 몫, 이 파일은 role 어휘만 넓힌다).
_VALID_REVIEW_ROLES = frozenset({"qa", "design", "po"})


class CaptureReviewBody(BaseModel):
    # story #3963 — CRON_SECRET 호출자(GitHub Action)는 org 컨텍스트가 없어 story_id(UUID)를
    # 미리 못 구한다(우리 팀 실 PR 관례가 `[SID:정수]` story_number라 parse_story_id의 UUID
    # 파싱과 안 맞음, capture-pr과 동일 구조적 제약). story_id 직접 지정(기존 호출자 무회귀)
    # 또는 (org_id, story_number) 조합 중 하나만 필요 — 둘 다 없으면 422.
    story_id: uuid.UUID | None = None
    org_id: uuid.UUID | None = None
    story_number: int | None = None
    role: str                # 'qa' | 'design' | 'po'
    member_id: uuid.UUID
    result: str | None = None  # 'pass' | 'fail' | None
    rounds: int | None = None


@router.post("/capture-review")
async def capture_review(
    request: Request,
    body: CaptureReviewBody,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """QA·디자인 게이트 결과 → verdict 기록 (CRON_SECRET 인증).

    트리거 경위: send_chat_message review_type 자동 훅 불가(FastAPI 스키마 미노출·
    Conversation에 story_id 링크 없음)→ MVP 내부 엔드포인트 택일.
    role 없거나 story 없으면 skip(거짓기록 금지). uq(participation,source) 멱등.
    """
    verify_cron(request)

    if body.role not in _VALID_REVIEW_ROLES:
        return _err("INVALID_ROLE", f"role must be one of {sorted(_VALID_REVIEW_ROLES)}", 422)

    if body.story_id is not None:
        story_r = await session.execute(
            select(Story).where(Story.id == body.story_id, Story.deleted_at.is_(None))
        )
        story = story_r.scalar_one_or_none()
    elif body.org_id is not None and body.story_number is not None:
        # story #3963 — capture-pr류 UUID SID와 달리, GitHub Action 호출자는 story_number
        # (팀 실 관례)만 갖고 있다. resolve_story_for_pr과 동일 SSOT 헬퍼 재사용(0건/2건+
        # ambiguous는 None — 추측 없이 skip, 그 파일의 close-on-merge 규율과 동형).
        from app.services.pr_story_link import _scoped_story_by_number

        story = await _scoped_story_by_number(session, body.org_id, body.story_number)
    else:
        return _err(
            "INVALID_STORY_REF", "either story_id or (org_id and story_number) is required", 422,
        )
    if story is None:
        return _ok({"skipped_reason": "story_not_found", "recorded": False})

    try:
        result = await capture_review_verdict(
            session=session,
            org_id=story.org_id,
            story_id=story.id,
            role_key=body.role,
            member_id=body.member_id,
            result=body.result,
            rounds=body.rounds,
        )
        await session.commit()
        return _ok(result)
    except Exception as exc:
        if refusal_behind(exc) is not None:
            raise  # story 5225: the organization was moved — answered in one place (423), not as a fault of this server
        logger.exception("review verdict capture failed: %s", exc)
        return _err("INTERNAL_ERROR", "review verdict capture failed", 500)


# ── H1-S6: GitHub webhook (PR/CI runtime verdict 캡처·실 runtime 경로) ───────────
#
# capture_pr_ci_verdict의 R5 갭(프로덕션 호출자 0)을 해소한다 — GitHub PR/CI 이벤트가 도착하면
# PR title/body/branch서 [SID:uuid]를 파싱해 story→org를 잡고 verdict를 기록한다. HMAC(X-Hub-
# Signature-256) 검증. 시크릿 미설정이면 모든 webhook 거부(inert).

# CI 결론 정규화 — success|failure|cancelled로. capture_pr_ci_verdict가 다시 pass(=success)/fail로
# 환산하므로 success만 pass, 나머지(실패·취소)는 fail로 채점된다.
_CI_SUCCESS = frozenset({"success"})
_CI_FAILURE = frozenset({"failure", "timed_out", "action_required", "stale", "startup_failure", "error"})
_CI_CANCELLED = frozenset({"cancelled", "canceled", "skipped", "neutral"})


_SIG_RE = re.compile(r"^sha256=[0-9a-f]{64}$")  # X-Hub-Signature-256 = 'sha256=<hex64>' 형식만 허용.
_app_inert_warned = False  # equal-secret misconfig warning 1회만(로그 스팸 방지).


def _hmac_match(raw_body: bytes, signature_header: str | None, secret: str) -> bool:
    """X-Hub-Signature-256 HMAC-SHA256 full-string constant-time 비교. secret 빈값/header 없음/형식
    오류(bare hex·wrong prefix)면 False. ⚠️secret/signature 원문은 로그에 남기지 않는다."""
    if not secret or not signature_header or not _SIG_RE.match(signature_header):
        return False
    expected = "sha256=" + hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_header)


def _resolve_webhook_source(raw_body: bytes, signature_header: str | None) -> str | None:
    """source 를 **검증된 secret match 로만** 결정(untrusted payload 금지). 'app'|'legacy'|None.

    - app secret(`github_app_webhook_secret`) 미설정 → app inert(app 검증 skip)·legacy 만.
    - app secret == legacy secret(둘 다 non-empty·misconfig) → **app inert + startup warning**(legacy
      무회귀 보존·silent app-우선 금지).
    - 그 외 → app 먼저 검증(match=app)·아니면 legacy(match=legacy)·둘 다 실패=None.
    """
    global _app_inert_warned
    legacy_secret = settings.github_webhook_secret
    app_secret = settings.github_app_webhook_secret
    equal_misconfig = bool(app_secret) and bool(legacy_secret) and app_secret == legacy_secret
    if equal_misconfig and not _app_inert_warned:
        logger.warning(
            "github_app_webhook_secret 가 github_webhook_secret 와 동일(misconfig) → app webhook inert; "
            "legacy 경로만 동작. 별도 App webhook secret 설정 필요."  # ⚠️secret 값/길이/해시 미노출.
        )
        _app_inert_warned = True
    app_inert = (not app_secret) or equal_misconfig
    if not app_inert and _hmac_match(raw_body, signature_header, app_secret):
        return "app"
    if _hmac_match(raw_body, signature_header, legacy_secret):
        return "legacy"
    return None


def warn_if_webhook_secret_misconfigured() -> None:
    """Startup config 검증(P3): app webhook secret 이 legacy 와 동일(misconfig)이면 **트래픽 前** 경고.
    app inert 로 동작해 보안 위험은 없으나 운영자가 secret 을 분리하도록 알린다. ⚠️secret 정보 미노출.
    """
    legacy = settings.github_webhook_secret
    app_s = settings.github_app_webhook_secret
    if app_s and legacy and app_s == legacy:
        logger.warning(
            "[startup] github_app_webhook_secret 가 github_webhook_secret 와 동일(misconfig) → "
            "App webhook inert(legacy 만 동작). 별도 App webhook secret 설정 필요."
        )


def _normalize_ci(conclusion: str | None) -> str | None:
    """CI provider 결론 → success|failure|cancelled. 미완료(in_progress/queued 등)면 None(skip)."""
    if not conclusion:
        return None
    c = conclusion.strip().lower()
    if c in _CI_SUCCESS:
        return "success"
    if c in _CI_FAILURE:
        return "failure"
    if c in _CI_CANCELLED:
        return "cancelled"
    return None


def _candidate_texts(payload: dict) -> list[str]:
    """payload에서 [SID:] 태그가 있을 수 있는 텍스트들 — PR title/body/branch(이벤트 형태별)."""
    texts: list[str] = []
    pr = payload.get("pull_request") or {}
    texts += [pr.get("title") or "", pr.get("body") or "", (pr.get("head") or {}).get("ref") or ""]
    for node_key in ("workflow_run", "check_suite", "check_run"):
        node = payload.get(node_key) or {}
        texts.append(node.get("head_branch") or "")
        for p in node.get("pull_requests") or []:
            texts.append((p.get("head") or {}).get("ref") or "")
    texts.append(payload.get("ref") or "")  # push
    # status 이벤트는 ref 대신 branches[].name으로 브랜치를 싣는다.
    for b in payload.get("branches") or []:
        texts.append(b.get("name") or "")
    return [t for t in texts if t]


def _extract_pr_ci(event: str, payload: dict) -> tuple[int, bool, str | None, str | None]:
    """이벤트 형태에서 (pr_number, merged, ci_conclusion, head_sha) 추출.

    head_sha = native CI(statusCheckRollup) 조회용 PR head commit. 이벤트별 위치가 달라 함께 뽑는다.
    """
    pr_number = 0
    merged = False
    ci_conclusion: str | None = None
    head_sha: str | None = None
    if event == "pull_request":
        pr = payload.get("pull_request") or {}
        pr_number = int(pr.get("number") or 0)
        merged = bool(pr.get("merged")) and payload.get("action") == "closed"
        head_sha = (pr.get("head") or {}).get("sha") or None
    elif event in ("workflow_run", "check_suite", "check_run"):
        node = payload.get("workflow_run") or payload.get("check_suite") or payload.get("check_run") or {}
        ci_conclusion = _normalize_ci(node.get("conclusion"))
        prs = node.get("pull_requests") or []
        pr_number = int((prs[0].get("number") if prs else 0) or 0)
        head_sha = node.get("head_sha") or None
    elif event == "status":
        ci_conclusion = _normalize_ci(payload.get("state"))
        head_sha = payload.get("sha") or None
    return pr_number, merged, ci_conclusion, head_sha


def _repo_owner(repo: str) -> str | None:
    """`owner/repo` → `owner`. 형식 아니면 None(추측 금지)."""
    if not repo or "/" not in repo:
        return None
    owner = repo.split("/", 1)[0]
    return owner or None


async def _resolve_legacy_org_by_repo_owner(
    session: AsyncSession, repo: str
) -> tuple[uuid.UUID | None, str]:
    """legacy webhook(이미 legacy_secret HMAC 을 통과한 «검증된» 요청)에서 org_id 를 repo owner 로 해소.
    (org_id, reason) 반환 — reason ∈ {org_resolved_via_repo_owner, repo_owner_ambiguous, repo_owner_unknown}.

    ①왜 이 길을 열었나: story #2327 후속 실측(2026-07-30) — legacy 는 서명검증을 이미 통과했는데
    org_id 를 못 풀어 story_number/PR-link/auto_match 등 org-scope 필요 경로 전체가 막혀 있었다
    (`GITHUB_APP_WEBHOOK_SECRET` 미설정 확認 — app 경로 자체가 전무·2575건 legacy ignored 다수가
    이 갭). repository.full_name 의 owner 는 모든 webhook payload 에 항상 있고, PO 판정(2026-07-30):
    「검증된 요청인데 org 를 못 푼다」는 보안 경계가 아니라 결함이라 이 매치는 우회가 아니라 정공이다.
    ②무엇을 안 하는가: 서명검증을 건너뛰지 않는다(이 함수는 `_resolve_webhook_source`가 이미
    source='legacy'로 확정한 요청에만 불린다) · source 를 'app'으로 바꿔치지 않는다(그대로 legacy로
    기록) · **정확히 1건 매치일 때만** 해소한다(0건·2건+ 는 거부 — 「첫 것을 고른다」 금지).
    ③⭐만료 조건: `GITHUB_APP_WEBHOOK_SECRET` 이 설정돼 app 경로가 라이브로 도는 것이 확認되면,
    이 폴백은 다중 org 안전성(exactly-1-match 전제가 org 여러 개일 때도 유지되는지 — 지금은
    `github_installation` 이 1행이라 위험 없음)을 다시 재고 그때 유지 여부를 정한다."""
    owner = _repo_owner(repo)
    if owner is None:
        return None, "repo_owner_unknown"
    rows = (
        await session.execute(
            select(GithubInstallation.org_id).where(
                func.lower(GithubInstallation.account_login) == owner.lower(),
                GithubInstallation.suspended_at.is_(None),
            )
        )
    ).scalars().all()
    if len(rows) == 0:
        return None, "repo_owner_unknown"
    if len(rows) > 1:
        return None, "repo_owner_ambiguous"
    return rows[0], "org_resolved_via_repo_owner"


_TRUSTED_AUTHOR_ASSOCIATIONS = frozenset({"OWNER", "MEMBER", "COLLABORATOR"})


async def _handle_issue_comment_event(
    session: AsyncSession, source: str, payload: dict, installation_id: int | None,
) -> tuple[dict, str]:
    """story #3963(적어둠 — verdict 원장 배선, PO 확定 2026-09-16 16:34Z) — PR 코멘트
    3형(codex QA verdict·PO review/리뷰·명시적 비-verdict) → capture_review_verdict.

    독립 분기(그라운딩·PO 판정): `issue_comment`는 pull_request/status와 payload 모양이
    완전히 달라(`issue`+`comment`, `pull_request` 최상위 객체 없음) 기존 `resolve_story_for_pr`/
    `_candidate_texts`(PR 라이프사이클 전용, 수년째 실사고로 다듬어진 로직) 재사용을 시도하지
    않는다 — org 해소(app installation·legacy repo-owner)만 그 두 경로와 동형으로 재현하고,
    story 해소는 `_scoped_story_by_number`(팀 실 SID 관례, story #3963 그라운딩)로 독립 처리.

    member_id(PO 확定): 새 대리 멤버 신설 0 — `events.py::_get_or_create_system_publisher`
    (org당 1·이미 「시스템 발행」으로 존재하는 anchor)를 그대로 participation의 member로
    재사용한다. 「누가」는 role(qa/po)+source(github_comment)가 말하고, 실제 GitHub 계정
    (author_login)은 이번 스코프에서 원장에 안 싣는다(Verdict 모델에 meta/note 컬럼 0,
    신설 안 함 — PO 지시, 적기만).

    author_association ∉ {OWNER, MEMBER, COLLABORATOR}면 skip — PASS/approved 낱말을 흉내
    낸 임의 GitHub 계정의 코멘트가 verdict로 기록되는 스푸핑 방지(PO 지시)."""
    if payload.get("action") != "created":
        return {"skipped_reason": "not_created_action", "recorded": []}, "ignored"

    issue = payload.get("issue") or {}
    if not issue.get("pull_request"):
        return {"skipped_reason": "not_a_pull_request_comment", "recorded": []}, "ignored"

    comment = payload.get("comment") or {}
    author_association = comment.get("author_association")
    if author_association not in _TRUSTED_AUTHOR_ASSOCIATIONS:
        return {"skipped_reason": "untrusted_author_association", "recorded": []}, "ignored"

    body = comment.get("body") or ""
    verdict = parse_verdict_comment(body)
    if verdict is None:
        return {"skipped_reason": "not_a_verdict_comment", "recorded": []}, "ignored"

    story_number = parse_story_number(issue.get("title") or "") or parse_story_number(issue.get("body") or "")
    if story_number is None:
        return {"skipped_reason": "no_sid_tag", "recorded": []}, "ignored"

    repo = (payload.get("repository") or {}).get("full_name") or ""
    org_id: uuid.UUID | None = None
    if source == "app":
        if installation_id is None:
            return {"skipped_reason": "no_installation_id", "recorded": []}, "ignored"
        installation = (
            await session.execute(
                select(GithubInstallation).where(
                    GithubInstallation.installation_id == installation_id,
                    GithubInstallation.suspended_at.is_(None),
                )
            )
        ).scalar_one_or_none()
        if installation is None:
            return {"skipped_reason": "installation_not_registered_or_suspended", "recorded": []}, "ignored"
        org_id = installation.org_id
    else:  # source == "legacy"
        org_id, reason = await _resolve_legacy_org_by_repo_owner(session, repo)
        if org_id is None:
            return {"skipped_reason": reason, "recorded": []}, "ignored"

    from app.services.pr_story_link import _scoped_story_by_number

    story = await _scoped_story_by_number(session, org_id, story_number)
    if story is None:
        return {"skipped_reason": "story_not_found", "recorded": []}, "ignored"

    from app.routers.events import _get_or_create_system_publisher

    system_member = await _get_or_create_system_publisher(session, org_id)

    result = await capture_review_verdict(
        session=session,
        org_id=org_id,
        story_id=story.id,
        role_key=verdict["role"],
        member_id=system_member.id,
        result=verdict["result"],
        source="github_comment",
    )
    if not result.get("recorded"):
        return result, "ignored"
    return result, "processed"


def parse_pr_updated_at(raw: object) -> datetime | None:
    """`pull_request.updated_at` of a webhook → an aware datetime (None when absent or unparsable: that delivery then simply has no ordering key). GitHub's times are UTC: an offset-less one is
    read as UTC here, never in the database session's zone (the SQL casts it to timestamptz)."""
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


async def _process_webhook_event(
    session: AsyncSession, source: str, event: str, payload: dict, installation_id: int | None,
    delivery: GithubWebhookDelivery,
    *,
    gate_check_publish: list[dict] | None = None,
    ungated_check_publish: list[dict] | None = None,
    label_unlabel_publish: list[dict] | None = None,
) -> tuple[dict, str]:
    """검증·dedup 통과한 이벤트 처리(legacy/app 라우팅·Bot-L.1 resolver 체인). (result, status) 반환.

    org resolve: **app**=installation.id→github_installation(suspended 제외)→그 org_id만(anti-IDOR·payload
    추론 금지·resolve 先). **legacy**=repo owner→account_login exactly-1-match 시도(story #2327 후속) →
    실패시 resolver 가 SID 전역→story.org_id(무회귀). story 해소=resolver 체인(explicit>auto high>SID>text).
    **close-on-merge**=should_auto_close(confident)+merge → advance_story_to_done(단일 idempotent 헬퍼).
    native CI(Bot-M.1)=installation 토큰. caller 가 동일 트랜잭션으로 commit/rollback.

    P0-05 후속(doc scope-violation-signal-design §2): scope-violation 판정은 머지/CI 액션가능신호와
    **독립**(PR 자체 이벤트에서 판정) — resolver를 그 skip보다 먼저 실행해 두 판정이 서로를 막지 않게 한다.

    ``gate_check_publish``(story #2813, ccbcd9da A-1 `pending_deliveries`와 동형 outparam): 넘기면
    PR 라이프사이클 이벤트(opened/reopened/ready_for_review/synchronize/**edited-단 base가 실제로
    바뀐 경우만**, story #2912/**qa:pass+design:pass 라벨이 둘 다 갖춰진 labeled 이벤트**, story
    #2893 설계안 §4 C1)가 발행해야 할 GitHub check-run 정보를 append — 호출자(github_webhook)
    가 **commit 後** 배경 태스크로 발행(fail-closed: GitHub 외부 API 호출을 DB 트랜잭션 성공 확정
    前에 하지 않는다).

    ``label_unlabel_publish``(story #2893 설계안 §3 B2-a, 위와 동형 outparam): `reopen_gate_if_new_sha`
    가 실제로 SHA 재-pending을 발생시킨 경우에만(단순 재확인·SHA 일치는 대상 아님) qa:pass/
    design:pass 라벨 제거 요청을 append — 마찬가지로 commit 後 background_tasks로 발행.
    """
    if event == "issue_comment":
        return await _handle_issue_comment_event(session, source, payload, installation_id)

    texts = _candidate_texts(payload)
    repo = (payload.get("repository") or {}).get("full_name") or ""
    pr_number, merged, ci_conclusion, head_sha = _extract_pr_ci(event, payload)
    pr_action = payload.get("action") if event == "pull_request" else None
    # story #2912(2899 그라운딩 갈래D 처방③, BE 레이어) — pull_request.edited는 title/body
    # 편집에도 뜨고 base branch 변경에도 뜬다(GitHub 공식 문서). 이 두 아래 체크런
    # (재)발행 분기는 "새 커밋 없이 base만 바뀌어 synchronize가 안 뜬 재타겟"(#3317 실사고)을
    # 커버해야 하므로 edited를 추가하되, title/body만 바뀐 edited까지 매번 재발행하면 낭비다
    # — GHA 워크플로 required 잡(PR①/#3326)과 달리 여기는 "skipped 상태" 개념이 없는 순수
    # 백엔드 사이드이펙트(체크런 재발행 여부)라 changes.base 유무로 필터링해도 그 landmine이
    # 없다([[ci-stuck-c-d-remedy-design-20260822]] 참고) — payload.changes.base는 base가
    # 실제로 바뀐 edited 이벤트에만 GitHub이 채워 보낸다.
    is_base_retarget_edit = pr_action == "edited" and bool((payload.get("changes") or {}).get("base"))
    # story #2893(설계안 §4 C1) — 원 스토리(#2893) 증상 자체("QA·design·CI 전부 서고도 merge
    # 게이트 레코드가 없어 PR 작성자가 close→reopen으로 수동 생성") 최종 처방: qa:pass+
    # design:pass 라벨이 **둘 다** 갖춰지는 순간(pull_request.labeled, GitHub raw 웹훅 —
    # 폴링 0)을 게이트 생성 트리거로 더한다. `pull_request` 페이로드는 어떤 action이든 현재
    # 라벨 전체 집합(labels)을 동봉하므로 추가 조회 불요. RECHECK_LABELS(B2-a와 동일 SSOT) —
    # "이 두 라벨이 갖춰지면 게이트가 있어야 한다"는 명제가 "SHA 불일치 시 이 두 라벨을 뗀다"는
    # B2-a 명제와 정확히 대칭이라 같은 상수를 공유한다.
    is_label_alignment_trigger = False
    if pr_action == "labeled":
        from app.services.gate_github_check import RECHECK_LABELS

        _label_names = {
            (label.get("name") or "") for label in (payload.get("pull_request") or {}).get("labels") or []
        }
        is_label_alignment_trigger = all(name in _label_names for name in RECHECK_LABELS)

    # story #2932(완주조건 HIGH2, 0273) — stale/순서역전 웹훅이 최신 승인 SHA를 부당
    # 재-pending시키는 것을 막는 워터마크. GitHub는 pull_request 이벤트마다 현재
    # pull_request.updated_at(실 갱신 단조증가)을 동봉한다 — 파싱 실패/부재는 None(그
    # 이벤트는 이 방지축 없이 기존 SHA-diff-only 동작으로 fail-open, 크래시 아님).
    pr_updated_at: datetime | None = parse_pr_updated_at((payload.get("pull_request") or {}).get("updated_at"))

    installation: GithubInstallation | None = None
    org_id: uuid.UUID | None = None
    if source == "app":
        # ⭐app: installation→org resolve 先(미등록 installation 으로 story 존재 oracle 차단·payload 추론 금지).
        if installation_id is None:
            return {"skipped_reason": "no_installation_id", "recorded": []}, "ignored"
        installation = (
            await session.execute(
                select(GithubInstallation).where(
                    GithubInstallation.installation_id == installation_id,
                    GithubInstallation.suspended_at.is_(None),  # suspended → side-effect 금지.
                )
            )
        ).scalar_one_or_none()
        if installation is None:
            return {"skipped_reason": "installation_not_registered_or_suspended", "recorded": []}, "ignored"
        org_id = installation.org_id
        delivery.org_id = org_id
    elif source == "legacy":
        # ⭐story #2327 후속(PO 판정 2026-07-30): legacy 도 검증된 요청 — repo owner 로 org 해소
        # 시도(exactly-1-match 만). 실패해도 아래 resolver 는 org_id=None 무회귀 경로로 그대로 진행.
        repo_owner_org_id, repo_owner_reason = await _resolve_legacy_org_by_repo_owner(session, repo)
        logger.info(
            "legacy org resolve: repo=%s reason=%s org_id=%s", repo, repo_owner_reason, repo_owner_org_id,
        )
        if repo_owner_org_id is not None:
            org_id = repo_owner_org_id
            delivery.org_id = org_id

    # Bot-L.1 resolver 체인: explicit>auto high>SID>text. app/repo-owner-resolved legacy=org-scoped·
    # 그 외 legacy=SID 전역→story.org_id(무회귀).
    # ⚠️행동가능신호(merged/ci) skip **前**에 실행 — scope-check(§2)가 그 신호와 무관하게 판정돼야 함.
    rl = await resolve_story_for_pr(session, org_id, repo, pr_number, texts)
    if rl.story_id is None:
        skipped_reason = rl.reason
        # legacy 에서 org 해소 자체가 실패(ambiguous/unknown)했고 resolver 가 바로 그 이유(org 없어서
        # story_number 시도조차 못 함)로 skip했으면, 더 구체적인 새 이유로 대체 — 「조용히 안 붙는」
        # 것 방지(PO 지적, story #2327 후속): skipped_reason 이 세지는 이름이어야 나중에 판단 가능.
        if (
            source == "legacy"
            and org_id is None
            and repo_owner_reason in ("repo_owner_ambiguous", "repo_owner_unknown")
            and rl.reason == "story_number_requires_org_scope"
        ):
            skipped_reason = repo_owner_reason
        # story #2826(부 처방, PO 확定 2026-08-20) — 링크가 아예 안 풀린 PR 라이프사이클 이벤트라도
        # org 컨텍스트가 확실하고 이 repo가 sprintable/gate를 required로 걸어 뒀으면, 침묵 부재
        # 대신 action_required check로 "왜 막혔는지+다음 행동"을 안내한다. org_id가 여전히 None
        # (legacy에서 repo owner 해소도 실패)이면 대상 밖 — 어느 org 설정을 볼지 모른다.
        #
        # ⛔실사고 정정(2026-08-20, 라이브 시험 #3254) — 최초 버전은 `source=="app" and
        # installation is not None`만 받았는데, 페드루군이 그라운딩에서 이미 실측해 둔 사실
        # ("App 자체 웹훅은 이벤트 구독 0 — PR 이벤트는 repo-level 웹훅이 나른다")을 놓쳐, repo-level
        # 웹훅이 실제로 타는 secret(legacy)에서는 `installation`이 항상 None이라 이 분기가
        # **한 번도 발화하지 않았다**(라이브 실측으로 발견 — action_required check-run 부재
        # 확認). 위 legacy 분기가 이미 repo owner exactly-1-match로 org_id를 풀어 두므로, app/
        # legacy 둘 다 org_id 하나만 있으면 installation_id를 다시 조회하면 된다(installation
        # 객체 자체를 요구하지 않는다 — app 전용 가정 제거).
        if (
            org_id is not None
            and event == "pull_request"
            and (pr_action in ("opened", "reopened", "ready_for_review", "synchronize") or is_base_retarget_edit)
            and head_sha
            and ungated_check_publish is not None
        ):
            from app.models.github_installation import GithubInstallation as _GithubInstallation
            from app.services.gate_github_check import is_repo_check_enforced

            _installation_id = installation.installation_id if installation is not None else (
                await session.execute(
                    select(_GithubInstallation.installation_id).where(
                        _GithubInstallation.org_id == org_id,
                        _GithubInstallation.suspended_at.is_(None),
                    )
                )
            ).scalar_one_or_none()
            if _installation_id is not None and await is_repo_check_enforced(session, org_id, repo):
                ungated_check_publish.append({
                    "installation_id": _installation_id,
                    "repo_full_name": repo, "head_sha": head_sha, "pr_number": pr_number,
                })
        return {"skipped_reason": skipped_reason, "recorded": []}, "ignored"  # no_match/auto suggestion 등.
    story_id = rl.story_id
    org_id = rl.org_id  # app=입력 org·legacy=story.org_id(resolver 검증). 단일 진실원.
    delivery.org_id = org_id

    # story #3685(Trust·customer-zero, 페드루 PO 確定 2026-09-07) — PR 머지도 run을 닫는
    # 생애주기 이벤트. 이 함수의 기존 verdict/게이트 로직과 완전히 독립된 자리(별도
    # try/except, 실패해도 아래 어떤 처리도 안 건드린다) — close_agent_runs_for_story
    # 자체가 이미 best-effort지만, resolve_story_for_pr 이후 이 시점의 다른 side effect와
    # 절대 안 얽히도록 한 번 더 감싼다.
    if merged:
        try:
            from app.services.agent_run_tracking import close_agent_runs_for_story
            await close_agent_runs_for_story(session, story_id=story_id, status="completed")
        except Exception:  # noqa: BLE001
            logger.warning("PR 머지 agent_run 자동 종료 실패(비차단) story_id=%s", story_id, exc_info=True)

    # story #3039(2026-08-25, PO 판정) — resolve_story_for_pr()의 SID/auto_match/text 해소는
    # 매 호출 휘발성(반환만·미영속)이다. pull_request류 이벤트는 payload에 title/body가
    # 있어(_candidate_texts) 매번 SID 텍스트로 재해소되지만, check_suite/workflow_run/status
    # 이벤트는 그 텍스트 자체가 payload에 없어 이 경로로는 다시는 못 찾는다 — 최초
    # pull_request.opened 웹훅에서 SID로 딱 한 번 풀리고, 그 뒤 도착하는 CI-완료 웹훅은 전부
    # "story 못 찾음"으로 조용히 ignored 처리돼(위 skipped_reason 분기) 게이트 재평가
    # (reconcile_merge_gate_with_real_evidence)가 원천적으로 다시 안 태워지는 근본원인이었다
    # (실 사례: PR#3460 — 5개 워크플로 전부 green·check_suite completed 웹훅 200 배달 확認됐으나
    # 게이트 neutral_facts.ci_result 영구 null, evaluate_merge_gate 재호출 로그 0건). 비-stored
    # 경로(explicit/stored_link 가 아닌, 즉 이번에 텍스트/auto_match 로 새로 풀린 것)로 해소되면
    # 그 자리서 canonical link 로 영속화 — 다음부턴 이 함수의 1)단계(explicit/stored link, 텍스트
    # 불요)가 바로 찾는다. #2832 교훈대로 upsert_link 는 evidence 병합(전체교체 아님)이라 이후
    # 웹훅이 채우는 head_sha/scope_check 와 충돌 없다. 저장 실패는 이 요청의 처리 자체를 막지
    # 않는다(비차단 — 최악의 경우 이번에도 못 찾은 것과 동일하게 남을 뿐).
    if org_id is not None and repo and pr_number > 0 and rl.reason not in ("stored_explicit", "stored_link"):
        try:
            await upsert_link(
                session, org_id, story_id, repo, pr_number,
                link_source=rl.source or "auto_match", confidence=rl.confidence or "medium",
                evidence=rl.evidence,
            )
        except Exception:  # noqa: BLE001 — 링크 캐싱 실패가 이번 웹훅 처리 자체를 막으면 안 된다.
            logger.warning(
                "PR-story link 영속화 실패(비차단) repo=%s pr=%s story=%s",
                repo, pr_number, story_id, exc_info=True,
            )

    # story #2813 — PR 라이프사이클 자체(opened/reopened/ready_for_review/synchronize)는 CI/merge
    # 증거와 무관하게 merge 게이트를 GitHub check-run으로 반영한다. 설계 doc §2-1(PO 승인): 카드
    # 원안 "push 이벤트" 대신 `pull_request.synchronize`를 쓴다 — PR번호+head_sha가 payload에
    # 이미 있어 브랜치→PR 매칭 추가조회가 불요. synchronize는 SHA 재-pending(§2-2)도 겸한다.
    #
    # ⛔카디르 QA(PR#3243)③-b — 재-pending 가드를 synchronize 하나에만 걸면, PR이 **다른
    # head로 재오픈**(close→reopen 사이 강제 push 등)되거나 draft→ready_for_review로 전환되며
    # 그새 커밋이 바뀐 경우를 못 잡는다. 네 액션 전부에서 동일 가드를 돌린다(비교 비용은 동일).
    if (
        event == "pull_request"
        and (
            pr_action in ("opened", "reopened", "ready_for_review", "synchronize")
            or is_base_retarget_edit
            or is_label_alignment_trigger
        )
        and head_sha
        and gate_check_publish is not None
    ):
        from app.services.gate_github_check import reopen_gate_if_new_sha
        from app.services.gate_service import find_gate_slot_with_pr_fallback
        from app.services.merge_verdict_gate import MERGE_GATE_TYPE as _MERGE_GATE_TYPE

        # story #2893(설계안 §2 A1) — pr_number 없이 조회하면 같은 스토리의 다른 열린 PR
        # 게이트를 집어 그 게이트를 "이 PR"의 새 SHA로 재-pending 시켜버린다(실사고1/2
        # 그 자체). PR-scoped 게이트가 없으면(None) else 분기가 evaluate_merge_gate로
        # 정확히 이 PR용 게이트를 새로 만든다 — 기존 동작(#2826 auto-create)과 동형.
        #
        # 카디르 QA(PR#3349 CI 실패, 2026-08-22) — 정확매치 only는 line-engine/board-
        # preflight self-report shell(NULL 슬롯)이 이 PR로 처음 연결되는 순간을 "게이트
        # 없음"으로 오판해 evaluate_merge_gate가 별도 행을 또 만들 뻔했다(다른 3곳과 동일
        # 클래스 결함) — find_gate_slot_with_pr_fallback로 나머지 3곳과 동일하게 통일.
        merge_gate = await find_gate_slot_with_pr_fallback(
            session, org_id=org_id, work_item_id=story_id, work_item_type="story",
            gate_type=_MERGE_GATE_TYPE, pr_number=(pr_number if pr_number > 0 else None),
            repo_full_name=(repo or None),
        )
        if merge_gate is not None:
            _repended = await reopen_gate_if_new_sha(
                session, org_id, merge_gate, head_sha,
                repo_full_name=repo, pr_number=pr_number,
                pr_updated_at=pr_updated_at,
            )
            gate_check_publish.append({
                "org_id": org_id, "gate_id": merge_gate.id,
                "head_sha": head_sha, "repo_full_name": repo, "pr_number": pr_number,
            })
            # story #2893(설계안 §3 B2-a) — 「라벨=검증된 SHA에 대한 약속」. 실제 재-pending이
            # 일어난 경우(SHA 실불일치)에만 qa:pass/design:pass를 뗀다(재검토 강제) — SHA가
            # 그대로면(False) 아직 유효한 약속이므로 라벨은 안 건드린다. diff 분류 fast-path
            # (문서만 변경 등 자동 재라벨)는 PO 명시 스코프 밖 — 여기 조건분기 0.
            if _repended and label_unlabel_publish is not None:
                from app.services.gate_github_check import RECHECK_LABELS

                label_unlabel_publish.append({
                    "org_id": org_id, "repo_full_name": repo, "pr_number": pr_number,
                    "labels": list(RECHECK_LABELS),
                })
        else:
            # story #2826(주 처방, PO 확定 2026-08-20) — story 링크는 해소됐는데 gate가 아직
            # 없다(지금까지 유일한 생성 경로였던 board →done preflight를 아직 안 거쳤다는 뜻,
            # 그라운딩 참고: create_gate(merge) 실 호출부는 evaluate_merge_gate 하나뿐). PR
            # 자체가 연결된 실 신호이므로 이 자리에서 즉시 평가·생성한다 — **판정 로직은
            # evaluate_merge_gate 재사용**(board preflight와 동일 chokepoint, 새 규칙 발명 0).
            # pr_number>0을 넘겨 "no-substance"(§P0 no-gate) 숏컷을 건너뛴다 — 연결된 PR
            # 자체가 그 숏컷이 요구하는 "실 신호"다. create_gate의 uq(work_item,gate_type) 멱등이
            # 이 경로와 board-preflight 경로 사이 중복 생성을 이미 막는다(어느 쪽이 먼저 오든
            # 나중 쪽은 기존 gate를 그대로 반환) — 별도 dedup 로직 불필요.
            from app.services.merge_verdict_gate import evaluate_merge_gate as _evaluate_merge_gate

            # story #3035(2026-08-24, 카디르+codex QA #3456 부수발견, PO 판정) — 이 분기
            # 자체가 pull_request 라이프사이클 이벤트(opened/reopened/ready_for_review/
            # synchronize) 전용이다(위 바깥 if의 pr_action 조건) — merge closed 이벤트는
            # 함수 앞부분에서 이미 별도로 처리된다. 즉 이 시점에 PR은 **구조적으로 아직
            # 안 머지된 상태**인데, `pr_result`를 생략하면 `evaluate_merge_gate`의 기본값
            # "pass"가 그대로 게이트 생성 시점(neutral_facts)에 낙관적으로 확定돼 버렸다
            # — #3033(SHA 폴백)이 세운 규율과 동일: 모름/아직-아님을 "pass"로 위조하지
            # 않는다. 여기선 실제로 "미머지"를 안다(이벤트 종류 자체가 증거)면서도 기본값이
            # "머지됨"을 지어내던 landmine이라 #3033보다 더 명백한 오류 — 명시로 None을
            # 넘겨 `_decide()`가 AUTO_MERGE(pr=="pass" 요건)를 잘못 통과시키지 않게 한다.
            decision = await _evaluate_merge_gate(
                session, org_id, story_id,
                pr_number=pr_number, repo=repo, ci_result=None, pr_result=None, head_sha=head_sha,
            )
            if decision.gate_id is not None:
                # story 4955 — the gate was just created on this lifecycle webhook: it learns the PR's current head right here (same atomic statement as the watermark), so a CI
                # webhook of an older commit that arrives next is not mistaken for this gate's news.
                from app.services.gate_github_check import observe_pr_head as _observe_pr_head

                await _observe_pr_head(session, decision.gate_id, head_sha, pr_updated_at)
                gate_check_publish.append({
                    "org_id": org_id, "gate_id": decision.gate_id,
                    "head_sha": head_sha, "repo_full_name": repo, "pr_number": pr_number,
                })
            elif ungated_check_publish is not None:
                # story #2847(AC2) — 이 chokepoint(pr_number>0 고정)에서 gate_id=None은 오직
                # "no implementation participation" 조기반환 하나뿐(evaluate_merge_gate의
                # no-substance 숏컷은 pr_number<=0 전용이라 여기선 절대 안 탄다 — 그라운딩
                # 확認). #2826과 동형으로 침묵 대신 action_required check로 안내.
                from app.models.github_installation import GithubInstallation as _GithubInstallation2
                from app.services.gate_github_check import (
                    PARTICIPATION_REQUIRED_SUMMARY,
                    PARTICIPATION_REQUIRED_TITLE,
                    is_repo_check_enforced as _is_repo_check_enforced2,
                )

                _installation_id2 = installation.installation_id if installation is not None else (
                    await session.execute(
                        select(_GithubInstallation2.installation_id).where(
                            _GithubInstallation2.org_id == org_id,
                            _GithubInstallation2.suspended_at.is_(None),
                        )
                    )
                ).scalar_one_or_none()
                if _installation_id2 is not None and await _is_repo_check_enforced2(session, org_id, repo):
                    ungated_check_publish.append({
                        "installation_id": _installation_id2,
                        "repo_full_name": repo, "head_sha": head_sha, "pr_number": pr_number,
                        "title": PARTICIPATION_REQUIRED_TITLE, "summary": PARTICIPATION_REQUIRED_SUMMARY,
                    })

    # P0-05 후속(doc scope-violation-signal-design §2·§3): PR 자체 이벤트(opened/synchronize/reopened)
    # + confident link(should_auto_close 동일 신뢰 등급)일 때만 판정. 3중 침묵 조건은 헬퍼 내부.
    scope_result: dict | None = None
    if pr_action in ("opened", "synchronize", "reopened") and rl.should_auto_close:
        scope_result = await _maybe_check_scope_violation(
            session, org_id, story_id, repo, pr_number, installation, rl,
        )

    # 행동 가능한 신호(머지 또는 CI 완료)가 없으면 verdict capture는 skip — scope_result는 이미 반영됐다.
    if not merged and ci_conclusion is None:
        result: dict = {"skipped_reason": "no_actionable_signal", "recorded": []}
        if scope_result is not None:
            result["scope_check"] = scope_result
        return result, ("processed" if scope_result is not None else "ignored")

    # Bot-M.1: native CI 채움 — **installation 토큰**(org-scope)으로 statusCheckRollup pull(⚠️PAT fallback 없음).
    # app source 는 위서 resolve된 installation(suspended 제외) 직접 사용·legacy 는 org→installation resolve.
    # 토큰 없음/미설치/실패/미완료 → ci unknown 유지(graceful·success 승격 금지). unknown(reason) 계약.
    native_ci_state: str | None = None
    native_ci_reason: str | None = None
    if ci_conclusion is None and head_sha and repo:
        inst_for_ci = installation
        if inst_for_ci is None:  # legacy: org→installation resolve(suspended 제외).
            inst_for_ci = (
                await session.execute(
                    select(GithubInstallation).where(
                        GithubInstallation.org_id == org_id,
                        GithubInstallation.suspended_at.is_(None),
                    )
                )
            ).scalar_one_or_none()
        if inst_for_ci is None:
            native_ci_state, native_ci_reason = "unknown", "no_installation"
        else:
            inst_token = await get_installation_token(inst_for_ci.installation_id)
            if not inst_token:
                native_ci_state, native_ci_reason = "unknown", "no_installation_token"
            else:
                ci, reason = await fetch_status_check_rollup(repo, head_sha, inst_token)
                if ci is not None:
                    ci_conclusion = ci
                    native_ci_state, native_ci_reason = ci, None
                else:
                    native_ci_state, native_ci_reason = "unknown", reason
        logger.info(
            "native CI story=%s source=%s state=%s reason=%s",
            story_id, source, native_ci_state, native_ci_reason,
        )

    result = await capture_pr_ci_verdict(
        session=session,
        org_id=org_id,
        story_id=story_id,
        pr_number=pr_number,
        repo=repo,
        merged=merged,
        ci_result=ci_conclusion,  # AC④: failure→capture가 fail로 채점.
    )
    if native_ci_state is not None:
        result = {**result, "native_ci": {"state": native_ci_state, "reason": native_ci_reason}}

    # story #2156 AC2(2026-08-07) — 위 capture_pr_ci_verdict가 Verdict(신뢰축)엔 이미 실
    # 증거를 정확히 기록했는데, resolve_gate_from_verdict(capture_pr_ci_verdict 내부)의
    # _SOURCE_TO_GATE_TYPE엔 merge 매핑이 없어 그 증거가 merge-type 게이트엔 안 닿았다 —
    # pending/auto_passed merge 게이트가 있을 때만 evaluate_merge_gate를 실 증거로 재호출해
    # 반영한다. ⚠️capture_pr_ci_verdict 리턴 後 별도 호출(evaluate_merge_gate가 내부에서
    # capture_pr_ci_verdict를 다시 부르므로, 그 함수 안에서 이걸 부르면 무한 재귀가 된다).
    #
    # story #2520(2026-08-08) 근본수정 — 이전엔 이 호출을 `merge_gate_active(org_id)`(H1
    # 레거시 플래그+allowlist)로 게이팅했는데, merge-type Gate row는 H1 경로(board preflight·
    # report-done)뿐 아니라 workflow_line_engine._merge_gate_wrapper(라인엔진 merge-gate step,
    # `line_merge_gate_active()` — H1과 **완전히 별개**인 runtime_mode+published_config
    # 활성판정)에서도 만들어진다(evaluate_merge_gate→create_gate가 둘의 단일 chokepoint,
    # gate_type="merge" 공유). H1_MERGE_GATE_ENABLED=False인 org라도 라인 merge-gate step이
    # enforcing이면 실제 Gate row가 생기는데, 그 org는 merge_gate_active()가 항상 False라
    # 이 reconcile이 영원히 스킵됐다 — #2156이 고치려던 "증거 기록됐는데 게이트에 CI unknown"
    # 증상이 라인 경로서 그대로 재현(카디르 #2902 QA·codex 019fdc4f 적출). reconcile 자신의
    # 쿼리(아래 existing Gate row: org_id+story_id+gate_type="merge"+status pending/auto_passed)가
    # 이미 "이 story에 실제로 반영할 게이트가 있는가"를 정확히 판별하므로(없으면 즉시 None
    # 반환, 저렴한 단건 조회) 바깥에서 org-level 활성판정으로 다시 게이팅할 필요가 없다 —
    # H1도 라인도 「Gate row 존재」라는 같은 사실로 자연히 커버된다(두 활성판정 통합 = 애초에
    # 이 바깥 게이트가 불필요했다는 것).
    #
    # ⭐카디르 QA(PR#2902, 2026-08-07)③: try/except로 여기서 삼키면 일시적 DB 오류가 "이번
    # 배달은 영구 no-op(processed로 커밋)"이 돼 GitHub 재시도를 못 받는다(delivery 모델
    # 자체 계약 — "실패=rollback→retry 보존"). 이 함수 밖(github_webhook)이 이미 예외를
    # 전체 rollback+500으로 처리해 GitHub가 재시도하므로, 여기서 삼키지 않고 그대로 올린다.
    # story #2813(카디르 R2) — head_sha를 넘겨 auto_passed 판정 시 anchor(gate.approved_head_sha)
    # 즉시 확定(merge_verdict_gate.evaluate_merge_gate 참고).
    # story #3033(2026-08-24) — SHA 폴백(형제 PR 게이트 여럿 갱신 가능)의 publish 큐잉은
    # 이 함수 자신이 담당(각 형제가 자기 pr_number/repo로 append — 웹훅 자신의 pr_number/
    # repo는 그 형제 중 하나만 가리켜 잘못된 PR에 check-run을 publish할 위험이 있다).
    # 반환값은 그대로 원래 pr_number 경로가 찾은 "이 story의" 단일 decision(하위 호환).
    _reconcile_decision = await reconcile_merge_gate_with_real_evidence(
        session, org_id, story_id,
        pr_number=pr_number, repo=repo, ci_result=ci_conclusion, merged=merged,
        head_sha=head_sha, gate_check_publish=gate_check_publish,
    )
    # story #2853(AC①) — 예전엔 이 반환값을 그냥 버려, 재평가로 decision이 AUTO_MERGE에서
    # 이탈해도(CI 재실패·trust 재계산 등) 이미 GitHub에 선 success check-run이 안 고쳐졌다.
    # 위 gate auto-create 분기와 동일 패턴으로 무조건 큐잉 — publish_gate_check()는 이미
    # 스스로 안전하다(status/anchor 불일치 시 자연 skip, gate_github_check.py 참고).
    if (
        _reconcile_decision is not None and _reconcile_decision.gate_id is not None
        and gate_check_publish is not None
    ):
        gate_check_publish.append({
            "org_id": org_id, "gate_id": _reconcile_decision.gate_id,
            "head_sha": head_sha, "repo_full_name": repo, "pr_number": pr_number,
            **({"head_is_final": True} if merged else {}),  # story 4955 — a merge event announces the PR's final head: the publish never judges it stale
        })

    # ⭐story #2327 후속(PO 판정, 2026-07-30, PR#2685 실 웹훅 시험대가 드러낸 갭) — merge 시
    # PullRequestStoryLink 에도 쓴다. `Verdict`(record_verdict, 위 capture_pr_ci_verdict 안)에도
    # 쓰고 `PullRequestStoryLink`(여기)에도 쓴다 — 전자는 «신뢰/게이트 축» · 후자는 «UI 가 읽는
    # 링크 축»(GET /api/v2/integrations/github/links, github_integration.py). **둘이 갈리면 화면과
    # 판정이 다른 말을 한다** — 그래서 같은 이벤트에서 둘 다 쓴다(중복이 아니라 각자 다른 소비처).
    # ⛔여기서 도달한 story_id는 항상 confident 매치(explicit/auto-high/sid)뿐이라 rl.source가
    # 'sid'/'auto_match'/'explicit' 중 하나 — 사람이 명시한 게 아닌 이상 'explicit'로 «절대» 안
    # 찍힌다(오늘 소급 205건과 동일 라벨 규율). merge_link_evidence는 이미 있는 함수(scope-check
    # 용도로 open/synchronize에서 이미 쓰임)를 그대로 재사용 — 새 함수 0개, org+repo+pr_number
    # 존재 확인 후 upsert(멱등 — synchronize 뒤 merge가 와도 행 하나).
    # ⭐만료 조건: #2327의 「Verdict를 정본으로 삼고 PullRequestStoryLink를 은퇴」 판단이 실행되면,
    # 이 두 번째 쓰기(PullRequestStoryLink)는 그때 정리 대상이 된다.
    if merged:
        await merge_link_evidence(
            session, org_id, story_id, repo, pr_number,
            link_source=rl.source, confidence=rl.confidence,
            patch={"webhook_merge": {"recorded_at": datetime.now(timezone.utc).isoformat()}},
        )

    # ⛔story #2327 후속(PO 판정, 2026-07-30) — close-on-merge **정지**. 「머지 ≠ done, done은
    # 사람 확認 後」가 팀 규율인데 이 블록은 explicit/auto-high/sid confident link + merge만으로
    # 사람 확認 없이 즉시 done을 밀었다(advance_story_to_done 직접 호출) — 규율과 정면 충돌.
    # 지금까지는 SID 링크 해소 자체가 거의 항상 실패해(story #2202/#2327 실측) 이 분기에 실제로
    # 도달한 적이 드물어 드러나지 않았을 뿐, «게이트»가 아니라 **스위치 자체가 없는 무조건 실행**
    # 이었다(should_auto_close는 org/workflow 설정이 아니라 매 PR confidence로 즉석 계산되는 값).
    # SID 정규식 fix(story_number 인식, 이 PR)가 이 분기의 도달률을 정상적으로 되돌리면, 그 순간
    # «거짓 done 자동화»가 라이브에서 돌기 시작한다 — 그래서 fix와 같은 PR에서 정지시킨다.
    # ⛔advance_story_to_done() 자체는 손대지 않는다 — 이 호출부(webhook merge 분기) 하나만
    # 멈춘다. `would_close`로 "정지 안 했으면 벌어졌을 일"은 계속 보이게 남겨(관측 가능·소급
    # 판단 재료), 실제 mutation만 뺀다. (story #2965, 2026-08-23 — gate-approve 쪽의 공유
    # 호출부였던 `_advance_story_on_merge_approve`도 같은 이유로 이후 완전히 제거됐다: 트리거가
    # 뭐든 이벤트 하나만으로 done을 미는 것 자체가 이 조직의 규율 위반이다.)
    #
    # ⛔PO 지적(2026-07-30, em-dash PR#2668/2670 되돌림과 같은 교훈 — "지운 이유를 안 남기면
    # 다음 사람이 «자동 done이 빠졌네」로 되살린다"): 여기 다시 advance_story_to_done()을 넣기
    # 前에 반드시 확認할 것 —
    #   ①왜 뺐나: 「머지 ≠ done. done은 AC 전량 대조 실측 後」가 이 조직의 규율이고, 이 블록은
    #     explicit/auto-high/sid confident link + merge만으로 사람 확認 없이 즉시 done을 밀었다.
    #   ②무엇이 없어졌나: explicit SID + merged → 자동 done. 지금은 사람이 판단한다(auto_close.
    #     would_close로 "됐을 일"만 관측 가능하게 남김, 실제 전이는 0).
    #   ③⭐만료 조건(되살릴 문): 조직이 "자동 done을 켜고 끄는" 설정(org/workflow 단위)을 갖게
    #     되면, 그 설정을 읽어 조건부로 되살린다 — 그 설정 자체가 아직 없다(이 파일 존재 확認,
    #     별건으로 PO가 세운다). 설정 없이 이 줄만 되돌리면 오늘과 같은 사고(사람 확認 없는
    #     자동 done)가 재발한다.
    if merged and rl.should_auto_close:
        # PO 지적(2026-07-30): 웹훅 HTTP 응답은 아무도 안 읽는다(호출자가 GitHub) — would_close를
        # «셀 수 있게» 로그에도 남긴다. 이 로그 건수가 #2339(자동 done on/off 설정)의 크기를
        # 재는 자다(0이면 안 급함·많으면 급함).
        logger.info(
            "auto_close suppressed: story=%s source=%s confidence=%s",
            story_id, rl.source, rl.confidence,
        )
        result = {
            **result,
            "auto_close": {
                "closed": False, "would_close": True,
                "source": rl.source, "confidence": rl.confidence,
                "note": "story #2327 PO 판정 2026-07-30: close-on-merge 정지 — done은 사람 확認 後",
            },
        }
    if scope_result is not None:
        result = {**result, "scope_check": scope_result}
    return result, "processed"


async def _maybe_check_scope_violation(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    repo: str,
    pr_number: int,
    installation: GithubInstallation | None,
    rl,
) -> dict | None:
    """P0-05 후속(doc scope-violation-signal-design §2·§4) — 3중 침묵 조건 집행.

    ①declared_scope_paths 미설정 → None(fetch 자체 안 함). ②installation/토큰/changed-files fetch
    실패 → None(추측 금지 — "판정 불가"≠"위반 아님"). ③실제 판정(위반 여부 무관하게 결과를 evidence에
    기록 — violated=False도 유효한 판정 결과). merge_link_evidence로 dict-merge(기존 evidence 키 보존).
    """
    story = await session.get(Story, story_id)
    if story is None or story.org_id != org_id:
        return None
    declared = story.declared_scope_paths
    if not declared:
        return None  # 침묵①: 미선언.

    inst = installation
    if inst is None:  # legacy(app 미상): org→installation resolve(suspended 제외).
        inst = (
            await session.execute(
                select(GithubInstallation).where(
                    GithubInstallation.org_id == org_id,
                    GithubInstallation.suspended_at.is_(None),
                )
            )
        ).scalar_one_or_none()
    if inst is None:
        return None  # 침묵②: installation 없음.

    token = await get_installation_token(inst.installation_id)
    if not token:
        return None  # 침묵②: 토큰 발급 실패.

    changed_files = await fetch_pr_changed_files(repo, pr_number, token)
    if changed_files is None:
        return None  # 침묵②: fetch 실패/판정불가(추측 금지).

    violated, out_of_scope = check_scope_violation(declared, changed_files)
    await merge_link_evidence(
        session, org_id, story_id, repo, pr_number,
        link_source=rl.source or "auto_match", confidence=rl.confidence or "low",
        patch={"scope_check": {
            "violated": violated,
            "out_of_scope_files": out_of_scope,
            "checked_at": datetime.now(timezone.utc).isoformat(),
        }},
    )
    return {"violated": violated, "out_of_scope_files": out_of_scope}


@router.post("/github-webhook")
async def github_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    session: AsyncSession = Depends(get_db),
    x_github_event: str | None = Header(default=None),
    x_hub_signature_256: str | None = Header(default=None),
    x_github_delivery: str | None = Header(default=None),
) -> JSONResponse:
    """GitHub 웹훅 통합 ingress(Bot-M.2) → [SID:uuid]/installation 라우팅 → capture_pr_ci_verdict.

    보안(산티아고 lock): ⭐**HMAC-before-parse**(검증 前 parse/DB/dedup/capture 0)·source 는 **검증된
    secret 으로만**(payload 금지)·dedup `(source, delivery_id)` insert+side-effect+status **동일 트랜잭션**
    (실패=rollback→GitHub retry 보존·중복=2xx no-op)·app=installation resolve 後 org-scope(anti-IDOR).

    story #2813: PR 라이프사이클 이벤트가 만든 GitHub check-run 발행은 **commit 後**(fail-closed —
    외부 API 호출을 DB 트랜잭션 확정 前에 하지 않는다) `background_tasks`로.
    """
    raw = await request.body()

    # 1) source 결정 = 검증된 secret(app/legacy). 실패면 401 — parse/DB/dedup 전부 0.
    source = _resolve_webhook_source(raw, x_hub_signature_256)
    if source is None:
        return _err("INVALID_SIGNATURE", "GitHub webhook 서명 검증 실패", 401)

    # 2) no-delivery-id → reject(sig 검증 後·DB insert 前). 멱등 불가하므로 감사가능하게 거부.
    if not x_github_delivery:
        return _err("MISSING_DELIVERY_ID", "X-GitHub-Delivery 헤더 없음", 400)

    # 3) parse(검증 後에만).
    try:
        payload = json.loads(raw)
    except (json.JSONDecodeError, ValueError):
        return _err("INVALID_PAYLOAD", "JSON 파싱 실패", 400)
    if not isinstance(payload, dict):
        return _err("INVALID_PAYLOAD", "JSON object 아님", 400)

    event = x_github_event or ""
    inst_raw = (payload.get("installation") or {}).get("id")
    installation_id = inst_raw if isinstance(inst_raw, int) else None

    # 4) dedup insert — uq(source, delivery_id) 중복이면 2xx no-op(side-effect 0·세션 clean).
    delivery = GithubWebhookDelivery(
        source=source, delivery_id=x_github_delivery, event=event,
        installation_id=installation_id, status="received",
    )
    session.add(delivery)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()  # 중복 → 세션 clean + no-op(capture 0).
        return _ok({"skipped_reason": "duplicate_delivery", "recorded": []})

    # 5) 처리 + status 갱신 + commit 을 **동일 트랜잭션**으로. 실패=rollback(delivery row 도 함께 → retry 보존).
    _gate_check_publish: list[dict] = []
    _ungated_check_publish: list[dict] = []
    _label_unlabel_publish: list[dict] = []
    try:
        result, status_label = await _process_webhook_event(
            session, source, event, payload, installation_id, delivery,
            gate_check_publish=_gate_check_publish,
            ungated_check_publish=_ungated_check_publish,
            label_unlabel_publish=_label_unlabel_publish,
        )
        # story #4536 — the agents' watches (a merge · a check suite): same transaction, after the delivery-id dedup, so a
        # redelivery never fires twice. In its own savepoint — a watch that fails to fire is logged, never the webhook's undoing.
        try:
            async with session.begin_nested():
                from app.services.agent_watches import on_github_event

                await on_github_event(session, event, payload)  # its own org rule — never the SID-resolved delivery.org_id
        except Exception:  # noqa: BLE001
            logger.warning("agent watches: github event not matched delivery=%s event=%s", x_github_delivery, event, exc_info=True)
        delivery.status = status_label
        # story #2327(재정의): "ignored"의 실제 사유를 delivery 행에도 남긴다 — HTTP 응답
        # 본문에만 있으면 웹훅 호출자(GitHub)만 보고 아무도 회고 측정을 못 한다.
        delivery.skipped_reason = result.get("skipped_reason") if status_label == "ignored" else None
        delivery.processed_at = datetime.now(timezone.utc)
        await session.commit()
        # story #2813: commit 확정 後에만 GitHub check-run 발행(fail-closed).
        if _gate_check_publish:
            from app.services.gate_github_check import publish_gate_check

            for _payload in _gate_check_publish:
                background_tasks.add_task(publish_gate_check, **_payload)
        # story #2826(부 처방): gate-less action_required 안내도 동일하게 commit 後 발행.
        if _ungated_check_publish:
            from app.services.gate_github_check import publish_action_required_check

            for _payload in _ungated_check_publish:
                background_tasks.add_task(publish_action_required_check, **_payload)
        # story #2893(설계안 §3 B2-a): SHA 재-pending으로 인한 qa:pass/design:pass 라벨 제거도
        # 동일하게 commit 後 발행(fail-closed).
        if _label_unlabel_publish:
            from app.services.gate_github_check import publish_label_unlabel

            for _payload in _label_unlabel_publish:
                background_tasks.add_task(publish_label_unlabel, **_payload)
        return _ok(result)
    except Exception as exc:
        await session.rollback()  # delivery insert 포함 전부 rollback → GitHub retry 가 재처리(영구 no-op 금지).
        if refusal_behind(exc) is not None:
            raise  # story 5225: the organization was moved — answered in one place (423), not as a fault of this server
        logger.exception("github webhook 처리 실패 delivery=%s event=%s: %s", x_github_delivery, event, exc)
        return _err("WEBHOOK_PROCESSING_FAILED", "처리 중 오류(재시도 가능)", 500)
