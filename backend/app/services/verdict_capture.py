"""E-CAGE-REFEREE P1: PR·CI verdict 자동 포착 서비스.

[SID:story_uuid] 태그 파싱 → story → implementation participation → record_verdict.
SID/participation 없으면 skip(거짓기록 금지). garbage-in 차단.
멱등: record_verdict uq upsert가 보장.
"""
from __future__ import annotations

import fnmatch
import logging
import os
import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.participation import Participation, ParticipationRole
from app.models.pm import Story
from app.services.verdict_recorder import record_verdict

logger = logging.getLogger(__name__)

# [SID:uuid](PR 제목/본문·콜론) 또는 sid-uuid/sid_uuid/sid/uuid(브랜치-안전·콜론 불가). CI 이벤트
# (workflow_run/check_suite/status)는 PR title/body가 없고 head_branch만 와서, 콜론을 못 쓰는
# git 브랜치명에 SID를 실으려면 sid-<uuid> 마커가 필요하다(H1-S6 링킹 견고성).
_SID_RE = re.compile(r"\[SID:([0-9a-f\-]{36})\]|sid[-_/]([0-9a-f\-]{36})", re.IGNORECASE)
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")


def parse_story_id(text: str) -> uuid.UUID | None:
    """텍스트(PR 제목/본문 또는 브랜치명)에서 SID 태그 파싱.

    `[SID:uuid]`(PR 제목/본문) 또는 `sid-<uuid>`/`sid/<uuid>`(브랜치) 모두 인식. 없으면 None(skip).
    """
    m = _SID_RE.search(text)
    if not m:
        return None
    try:
        return uuid.UUID(m.group(1) or m.group(2))
    except (ValueError, TypeError):
        return None


# story #2327 후속(2026-07-30, 디디 실측 — PR 웹훅 2466건 ignored의 rl.reason 축 근본원인):
# 팀이 실제로 쓰는 두 PR 제목 관례(`[SID:2288]`·`fix(#2288):`)는 위 `_SID_RE`가 요구하는
# UUID(36자)와 애초에 다른 값(story_number, 사람이 읽는 프로젝트 내 순번)이라 「한 형식만
# 인식」이 아니라 «둘 다 인식 안 됨»이었다 — 오늘 실제 PR 제목 3건으로 직접 실행해 확認.
# ⛔story_number는 (project_id, story_number)만 유일(org 전체 유일 아님, uq_stories_project_id_
# story_number) — org 안에 project가 여럿이면 같은 번호가 여러 project에 동시에 존재할 수 있다
# (dev DB 실측: 저번호(1~10)는 실제로 최대 24-project 충돌, 1000+ 는 이 org에서 충돌 0건이지만
# 구조적으로 안전하다고 «가정»할 수 없다). 그래서 이 파서는 숫자만 뽑고, **org-scope 조회 +
# 정확히 1건일 때만 확定**은 호출자(pr_story_link.py, org_id를 가진 웹훅 경로)의 책임으로
# 남긴다 — 여기(CRON 수동 캡처 `capture_pr_verdict`)처럼 org_id가 아직 없는 경로는 이 값을
# 안전하게 못 푼다(그 경로는 이 함수를 그대로 안 쓴다 — 아래 parse_story_number 참고).
_SID_NUMBER_RE = re.compile(r"\[SID:\s*(\d{1,6})\]|fix\(#(\d{1,6})\):", re.IGNORECASE)


def parse_story_number(text: str) -> int | None:
    """텍스트에서 story_number 태그 파싱 — `[SID:2288]` 또는 `fix(#2288):` 형식.

    ⛔UUID로 확定 짓지 않는다(story_number는 org 전체 유일이 아니다) — 그냥 파싱된 정수만
    반환한다. org-scope 조회 + 유일성 검증은 호출자 몫(_scoped_story_by_number 참조).
    음성 대조: `fix: bump to 2288ms` 처럼 숫자만 있고 마커(`[SID:`·`fix(#`)가 없으면 None —
    "숫자처럼 생겼다"와 "SID 태그다"를 구분한다(부분매치 아니라 마커 필수).
    """
    m = _SID_NUMBER_RE.search(text)
    if not m:
        return None
    try:
        return int(m.group(1) or m.group(2))
    except (ValueError, TypeError):
        return None


async def resolve_implementation_participation(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
) -> Participation | None:
    """스토리의 implementation(default) 역할 participation 탐색.

    없으면 None → 호출자가 skip 처리.
    """
    role_r = await session.execute(
        select(ParticipationRole).where(
            ParticipationRole.org_id == org_id,
            ParticipationRole.is_default.is_(True),
        ).order_by(ParticipationRole.created_at, ParticipationRole.id).limit(1)
    )
    default_role = role_r.scalar_one_or_none()
    if default_role is None:
        return None

    p_r = await session.execute(
        select(Participation).where(
            Participation.org_id == org_id,
            Participation.story_id == story_id,
            Participation.role_id == default_role.id,
        ).order_by(Participation.created_at, Participation.id).limit(1)
    )
    return p_r.scalar_one_or_none()


async def fetch_pr_review_rounds(repo: str, pr_number: int) -> int:
    """GitHub API에서 changes-requested 라운드 수 조회.

    GITHUB_TOKEN 없거나 실패 시 0 반환(거짓 rounds 대신 null 처리).
    rate limit·네트워크 오류는 조용히 0 처리.
    """
    if not GITHUB_TOKEN:
        return 0
    try:
        import httpx
        url = f"https://api.github.com/repos/{repo}/pulls/{pr_number}/reviews"
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                url,
                headers={
                    "Authorization": f"Bearer {GITHUB_TOKEN}",
                    "Accept": "application/vnd.github+json",
                },
            )
        if resp.status_code != 200:
            return 0
        reviews: list[dict[str, Any]] = resp.json()
        return sum(1 for r in reviews if r.get("state") == "CHANGES_REQUESTED")
    except Exception as exc:
        logger.warning("GitHub review fetch failed repo=%s pr=%d: %s", repo, pr_number, exc)
        return 0


_GATE_CHECK_NAME = "sprintable/gate"
_FAILURE_CONCLUSIONS = {"failure", "timed_out", "cancelled", "action_required", "stale"}


async def fetch_status_check_rollup(repo: str, head_sha: str, token: str) -> tuple[str | None, str]:
    """E-GHAPP Bot-M.1: PR head commit의 집계 CI 상태를 REST check-runs 목록에서 직접 계산.

    반환 **(ci, reason)** — ci ∈ 'success'|'failure'|None, reason은 unknown(ci=None) 사유 진단용:
      ('success', 'resolved') · ('failure', 'resolved') · (None, 'pending') · (None, 'api_error') ·
      (None, 'not_found') · (None, 'no_token'/'bad_input').
    **token(installation access token)**으로 호출. ⚠️**PAT fallback 없음**(Bot-M.1 게이트). reason은 라이브
    App/권한 진단 + 'unknown 0' 검증용(success 승격 절대 금지). 토큰은 호출자가 org→installation 해소해 전달.

    story #3253(2026-08-30/31 진단, 2026-09-01 재확認 후 처방) — GitHub GraphQL의 집계
    `statusCheckRollup{state}`(구현, 아래 기록만 남김)은 커밋에 달린 **모든** 체크런을 합산하는데,
    그 안에 `sprintable/gate`(이 함수의 호출자 자신이 발행한 체크런)까지 포함돼 있었다. 즉
    sprintable/gate가 아직 자기 판정을 못 끝내 `in_progress`인 동안은 롤업 자체가 SUCCESS가
    될 수 없는 **자기참조 순환**이었다 — reevaluate가 `ci_result`를 pass→null로 후퇴시키던
    진짜 원인(다른 모든 하위 게이트가 success여도 gate 자신의 in_progress가 계속 rollup을
    오염). 처방: REST `GET /repos/{repo}/commits/{sha}/check-runs`(list_check_runs_for_ref와
    동일 API축, github_app.py)로 개별 체크런 목록을 직접 받아 `sprintable/gate` 자기 자신을
    제외하고 이 함수가 직접 집계한다 — 집계 규칙은 원래 GraphQL rollup 의미론과 최대한
    동형(미완료 체크 존재=pending, 실패류 conclusion 존재=failure, 그 외 전부=success)."""
    if not token:
        return None, "no_token"
    if not repo or "/" not in repo or not head_sha:
        return None, "bad_input"
    try:
        import httpx
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"https://api.github.com/repos/{repo}/commits/{head_sha}/check-runs",
                headers={
                    "Authorization": f"Bearer {token}",
                    "Accept": "application/vnd.github+json",
                },
                params={"per_page": 100},
            )
        if resp.status_code != 200:
            return None, "api_error"
        data = resp.json()
        runs = data.get("check_runs") if isinstance(data, dict) else None
        if not isinstance(runs, list):
            return None, "not_found"
        # 자기 자신(sprintable/gate) 제외 — 자기참조 순환의 근인 처방.
        relevant = [r for r in runs if isinstance(r, dict) and r.get("name") != _GATE_CHECK_NAME]
        if not relevant:
            return None, "not_found"
        if any(r.get("status") != "completed" for r in relevant):
            return None, "pending"          # 미완료 — 채우지 않음(success 승격 금지).
        conclusions = {r.get("conclusion") for r in relevant}
        if conclusions & _FAILURE_CONCLUSIONS:
            return "failure", "resolved"
        return "success", "resolved"        # success/neutral/skipped 전부 통과(원 rollup 의미론과 동형).
    except Exception as exc:  # noqa: BLE001
        logger.warning("check-runs fetch failed repo=%s sha=%s: %s", repo, head_sha, exc)
        return None, "api_error"


_PR_FILES_PAGE_SIZE = 100
_PR_FILES_MAX_PAGES = 3  # 상한 300개 변경파일 — 그 이상은 판정 포기(무신호, 비용 상한).


async def fetch_pr_changed_files(repo: str, pr_number: int, token: str) -> list[str] | None:
    """E-UI-DAEGBYEON P0-05 후속(doc scope-violation-signal-design §2·§3) — PR 변경 파일 목록 조회.

    GitHub REST `GET /repos/{repo}/pulls/{pr_number}/files`(**신규 GitHub API 호출 — fetch_status_
    check_rollup과 같은 installation-token+httpx 패턴 재사용이나 새 능력**). 실패/토큰없음/입력오류는
    **None**(빈 리스트 아님 — "변경 파일 0건"과 "조회 실패"를 구분해야 §2의 3중 침묵 조건①이 성립).
    페이지 상한(300개)을 넘는 PR은 판정 포기(None) — 완벽한 커버리지보다 정직한 미가용이 우선.
    """
    if not token:
        return None
    if not repo or "/" not in repo or not pr_number:
        return None
    files: list[str] = []
    try:
        import httpx
        async with httpx.AsyncClient(timeout=10.0) as client:
            for page in range(1, _PR_FILES_MAX_PAGES + 1):
                resp = await client.get(
                    f"https://api.github.com/repos/{repo}/pulls/{pr_number}/files",
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Accept": "application/vnd.github+json",
                    },
                    params={"per_page": _PR_FILES_PAGE_SIZE, "page": page},
                )
                if resp.status_code != 200:
                    return None
                batch = resp.json()
                if not isinstance(batch, list):
                    return None
                files.extend(f.get("filename") for f in batch if isinstance(f, dict) and f.get("filename"))
                if len(batch) < _PR_FILES_PAGE_SIZE:
                    return files  # 마지막 페이지 도달.
        # 상한 페이지까지 꽉 찼다 — 완전한 목록이 아님(부분 목록으로 오탐 방지 위해 포기).
        logger.warning("PR changed-files 상한 초과(> %d) repo=%s pr=%d — 판정 포기", _PR_FILES_MAX_PAGES * _PR_FILES_PAGE_SIZE, repo, pr_number)
        return None
    except Exception as exc:  # noqa: BLE001
        logger.warning("PR changed-files fetch failed repo=%s pr=%d: %s", repo, pr_number, exc)
        return None


def check_scope_violation(declared_paths: list[str], changed_files: list[str]) -> tuple[bool, list[str]]:
    """E-UI-DAEGBYEON P0-05 후속(doc scope-violation-signal-design §2·§3) — 순수 함수 글롭 판정.

    ⭐`dir/**` 계약: 하위 디렉토리 전체(임의 depth)를 커버하는 것이 이 함수의 **명시 계약**이다
    (fnmatch 원생 동작에 우연히 의존하지 않음 — `*`가 `/`를 매칭하는 현재 fnmatch 동작이 바뀌어도
    이 계약은 테스트로 고정돼 회귀를 잡는다). 매칭 안 되는 파일 = out-of-scope.

    반환 (violated, out_of_scope_files) — declared_paths/changed_files 둘 중 하나라도 비면
    (False, [])(호출자가 §2 3중 침묵 조건을 먼저 걸러야 하나, 순수함수 자체도 안전하게 무신호).
    """
    if not declared_paths or not changed_files:
        return False, []
    out_of_scope = [
        f for f in changed_files
        if not any(fnmatch.fnmatch(f, pattern) for pattern in declared_paths)
    ]
    return bool(out_of_scope), out_of_scope


async def capture_pr_ci_verdict(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    pr_number: int,
    repo: str,
    merged: bool,
    ci_result: str | None,
) -> dict[str, Any]:
    """PR/CI verdict 포착 진입점.

    Returns:
        {"recorded": [...], "skipped_reason": str | None}
    """
    participation = await resolve_implementation_participation(session, org_id, story_id)
    if participation is None:
        return {"recorded": [], "skipped_reason": "no_implementation_participation"}

    recorded: list[str] = []

    from app.services.gate_service import resolve_gate_from_verdict

    # source=pr: 머지 여부 + rounds
    if merged:
        rounds = await fetch_pr_review_rounds(repo, pr_number)
        await record_verdict(
            session, org_id, participation.id,
            source="pr",
            result="pass",
            rounds=rounds if rounds > 0 else None,
        )
        # verdict → 대응 게이트 해소 (게이트 없거나 오류면 graceful skip)
        try:
            await resolve_gate_from_verdict(
                session, org_id, story_id, "story", "pr", "pass"
            )
        except Exception:
            pass
        recorded.append("pr")

    # source=ci: CI 결과
    # story #3115(2026-08-26, 승격 리드타임 — «재오픈 연쇄의 취소 오염») — ci_result="cancelled"
    # (router._normalize_ci, ci.yml의 cancel-in-progress:true가 만드는 정상 흐름: 재오픈/재push로
    # 새 workflow_run이 뜨면 concurrency 그룹의 옛 run이 취소된다)는 「실패」가 아니라 「이
    # 실행에서 판정 안 남」이다. 예전엔 `"pass" if ... else "fail"`이 cancelled까지 fail로
    # 밀어넣어 CI 게이트를 rejected로 그르치고(resolve_gate_from_verdict — verdict_result≠pass는
    # 즉시 rejected, gate_service.py) story trust 이력에도 거짓 실패가 남았다(「직렬 재실행
    # 정화」가 필요했던 그 오염). cancelled는 완전히 skip — 다른 곳의 "모름을 위조하지 않는다"
    # 원칙(merge_verdict_gate.py의 pr_result=None 등)과 동일 축.
    if ci_result is not None and ci_result.lower() == "cancelled":
        pass
    elif ci_result is not None:
        normalized = "pass" if ci_result.lower() in ("pass", "success") else "fail"
        await record_verdict(
            session, org_id, participation.id,
            source="ci",
            result=normalized,
            rounds=None,
        )
        try:
            await resolve_gate_from_verdict(
                session, org_id, story_id, "story", "ci", normalized
            )
        except Exception:
            pass
        recorded.append("ci")

    return {"recorded": recorded, "skipped_reason": None}


# ── QA·디자인 게이트 verdict 포착 ───────────────────────────────────────────────

async def ensure_review_participation(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    member_id: uuid.UUID,
    role_key: str,
) -> Participation | None:
    """QA·디자인 역할 participation ensure — 없으면 생성, 있으면 반환.

    implementation(default) 역할 upsert와 달리, QA/디자인은 assignee가 아닌
    게이트키퍼가 별도로 생성되므로 ensure(없으면 create).
    role_key가 org에 없으면 None → skip.
    """
    from app.repositories.participation import ParticipationRepository

    role_r = await session.execute(
        select(ParticipationRole).where(
            ParticipationRole.org_id == org_id,
            ParticipationRole.key == role_key,
        ).limit(1)
    )
    role = role_r.scalar_one_or_none()
    if role is None:
        return None

    p_repo = ParticipationRepository(session, org_id)
    if not await p_repo.exists(story_id, member_id, role.id):
        return await p_repo.create(story_id=story_id, member_id=member_id, role_id=role.id)

    existing_r = await session.execute(
        select(Participation).where(
            Participation.org_id == org_id,
            Participation.story_id == story_id,
            Participation.member_id == member_id,
            Participation.role_id == role.id,
        ).limit(1)
    )
    return existing_r.scalar_one_or_none()


async def capture_review_verdict(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    role_key: str,
    member_id: uuid.UUID,
    result: str | None,
    rounds: int | None = None,
    source: str | None = None,
) -> dict[str, Any]:
    """QA/디자인/PO 게이트 결과를 verdict로 기록.

    role_key: 'qa' | 'design' | 'po'(org participation_role.key) — "누가 이 역할을 맡았는지".
    result: 'pass' | 'fail' | None
    source(story #3963, PO 확定 2026-09-16 16:34Z): Verdict.source 값 — 생략 시 기존 관례
    그대로 role_key를 그대로 씀(무회귀). GitHub 코멘트 기반 자동 캡처처럼 "어느 경로로
    들어왔는지"를 role과 별도로 남기고 싶을 때만 명시 override(예: "github_comment") —
    Verdict.source는 원래 자유 확장 어휘(모델 docstring, enum 아님)라 새 값 추가에 마이그
    불요. uq(participation_id, source) upsert 멱등은 role_key든 override든 그 값 기준.
    role 없거나 story 없으면 skip(거짓기록 금지).
    """
    participation = await ensure_review_participation(session, org_id, story_id, member_id, role_key)
    if participation is None:
        return {"recorded": False, "skipped_reason": f"no_{role_key}_role"}

    from app.services.gate_service import resolve_gate_from_verdict

    await record_verdict(
        session, org_id, participation.id,
        source=source or role_key,
        result=result,
        rounds=rounds,
    )
    # verdict → 대응 게이트 해소 (게이트 없거나 오류면 graceful skip)
    try:
        await resolve_gate_from_verdict(
            session, org_id, story_id, "story", role_key, result
        )
    except Exception:
        pass
    return {"recorded": True, "source": source or role_key, "result": result, "skipped_reason": None}


async def capture_cross_review_verdict(
    session: AsyncSession,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    reviewer_member_id: uuid.UUID,
    outcome: str,
) -> dict[str, Any]:
    """Record a cross-runtime review as a verdict without resolving the QA gate.

    The merge gate's evidence (``merge_verdict_gate.record_cross_review_evidence``) is
    the place this result is shown. ``role_key`` for ``capture_review_verdict`` would
    also call ``resolve_gate_from_verdict`` and could approve or reject a pending QA
    gate, which this review is not.
    """
    participation = await ensure_review_participation(session, org_id, story_id, reviewer_member_id, "qa")
    if participation is None:
        return {"recorded": False, "skipped_reason": "no_qa_role"}
    result = "pass" if outcome == "PASS" else "fail"
    await record_verdict(
        session, org_id, participation.id,
        source="cross_review",
        result=result,
        rounds=None,
    )
    return {"recorded": True, "source": "cross_review", "result": result, "skipped_reason": None}
