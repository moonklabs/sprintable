"""EE Plan Limit 정책 (E-ORG-MULTI S5.5, story #2776 후속 — seats/max_agents 축 통일).

story 5000(선생님 11-24, 오픈소스 · 혼자 무료): free tier의 조직 · 프로젝트 · 에이전트 상한은 `FREE_LIMITS`가 None(= 상한 없음)이라 풀려 있다 —
아래 «Org/Project 제한» · «max_agents free 유한 3» 서술은 그 前 값(검사 코드는 그대로이고 숫자를 되돌리면 다시 걸린다).

Org/Project 제한(#2776 스코프 밖 — `offering_versions`에 대응 필드가 없다, PO 確定
2026-08-18: "gating 통일 완료"가 전 축으로 오독되지 않게 이름 박아둠):
  - Org: 사용자당 owner org 1개(하드코딩 유지).
  - Project: org당 1개, free만(하드코딩 유지).

Member/Agent 제한(story #2776, 2026-08-18 — 가격표 정본 `offering_versions`로 통일):
  - seats(휴먼+대기중 초대) — **全 tier**에서 `offering_versions.included_seats`로
    집행(이전엔 free만 하드코딩 3, 나머지 tier는 완전 무제한이었다 — 카탈로그 실측:
    free=3·starter=3·team=5·business=15로 실제 집행 확장됨, PO 判定 안B).
  - `max_agents`(신규 축, 이전엔 코드 어디서도 read 0) — `offering_versions.max_agents`
    (None=무제한, free만 유한 3).
  - **미지 tier 방어**(PO 판정) — org_subscriptions.tier가 알려진 tier(free/starter/
    team/business) 밖의 값이면(예: 0228 마이그가 놓친 'pro' 잔존값) 조용히 free로
    취급하지 않는다(유료 org를 잘못 막을 위험) — fail loud 로그 + 그 요청은 무제한
    통과(안전측 — «막는 사고»보다 «캡 미검사 통과»가 안전).

AU 집행(story #3176, doc `au-limit-enforcement-grounding-3176` §1) — 위 5종과 달리
**요청마다 재계산하지 않는다.** 크론(`cron.py::au_usage_warn`)이 80%/90% 경고+100%+유예
(110%/7일)를 주기적으로 계산해 `org_subscriptions.au_paused_at`에 캐시하고,
`check_au_not_paused()`는 그 캐시만 읽는다 — `au_eval_at`(크론 최종 평가 시각)이 stale이면
(크론이 죽으면) 캐시를 신뢰하지 않고 fail-open한다(페드루 PO 조건, 2026-08-28).
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

# story 5000 (선생님 11-24 — 오픈소스 · 혼자 무료 방향): the free tier's organization · project · agent caps are lifted. None = no cap on that axis.
# The check code stays (a number here turns the cap back on); seats · storage · AU and every paid tier's own caps are untouched.
# Only the value moved — «free: 1 organization · 1 project per organization · 3 agents» had no way up on a deployment whose payment entry is closed.
FREE_LIMITS: dict[str, int | None] = {
    "max_orgs_owned": None,
    "max_projects": None,
    "max_agents": None,
}

# org_subscriptions.tier로 실제 나타날 수 있는, offering_versions가 정의하는 tier 집합.
# 'overage'는 구독 tier가 아니라 사용량과금 축이라 여기 포함 안 됨(구독 tier로 저장되는
# 값이 아님 — 그라운딩 확認).
KNOWN_TIERS = frozenset({"free", "starter", "team", "business"})

# API 초과 과금 정책 (per call, USD)
API_OVERAGE_RATES: dict[str, float] = {
    "team": 0.001,
    "pro": 0.0005,
}


def _plan_limit_error(resource: str, limit: int, current: int | None = None, tier: str = "free") -> HTTPException:
    upgrade = tier != "business"
    limit_repr = f"{current}/{limit}" if current is not None else str(limit)
    msg = (
        f"{tier} plan {resource} limit ({limit_repr}) reached. Upgrade for more capacity."
        if upgrade else f"{resource} limit ({limit_repr}) reached."
    )
    detail = {
        "code": "PLAN_LIMIT_EXCEEDED",
        "resource": resource,
        "limit": limit,
        "tier": tier,
        "upgrade_required": upgrade,
        "message": msg,
    }
    if current is not None:
        detail["current"] = current
    return HTTPException(status_code=402, detail=detail)


async def _get_org_tier(session: AsyncSession, org_id) -> str:
    """org_subscriptions에서 tier 조회. 레코드 없으면 free."""
    result = await session.execute(
        text("SELECT tier FROM org_subscriptions WHERE org_id = :oid"),
        {"oid": str(org_id)},
    )
    row = result.first()
    return (row[0] if row else None) or "free"


async def _get_offering_limits(session: AsyncSession, tier: str) -> tuple[int, int | None] | None:
    """(included_seats, max_agents) — 가격표 정본. `currency` 무관 조회(그라운딩:
    A1 스코프가 krw_v1만 시드했고 USD 카탈로그는 아직 별도 — seats/max_agents는 좌석 수
    개념이라 통화별로 값이 다를 이유가 없다·둘 다 세팅된 currency 행이면 충분, 결정적
    선택을 위해 currency ASC 1건). 매칭 행이 없으면 None(호출부가 §미지tier방어와 동일
    원칙 — 무제한 통과 + 로그)."""
    row = (await session.execute(
        text(
            "SELECT included_seats, max_agents FROM offering_versions "
            "WHERE tier = :t AND effective_to IS NULL ORDER BY currency ASC LIMIT 1"
        ),
        {"t": tier},
    )).first()
    if row is None:
        return None
    return int(row[0]), (int(row[1]) if row[1] is not None else None)


async def check_org_create_limit(session: AsyncSession, user_id) -> None:
    """Free: 사용자당 owner org 1개 제한. story 4726 — 있는 조직만 센다: org_members.org_id에는 FK가 없어 조직 행이 지워져도(삭제 길은 이제 멤버
    행도 끝내지만, 삭제와 겹친 멤버 쓰기 · 예전에 남은 행) 산 owner 행이 남을 수 있고, 그 행은 한도를 먹으면 안 된다.
    story 5000: `FREE_LIMITS["max_orgs_owned"]` None = no cap (nothing is counted)."""
    limit = FREE_LIMITS["max_orgs_owned"]
    if limit is None:
        return
    result = await session.execute(
        text(
            "SELECT COUNT(*) FROM org_members om"
            " JOIN organizations o ON o.id = om.org_id"
            " WHERE om.user_id = :uid AND om.role = 'owner' AND om.deleted_at IS NULL"
        ),
        {"uid": str(user_id)},
    )
    count = result.scalar() or 0
    if count >= limit:
        raise _plan_limit_error("org", limit)


async def check_project_create_limit(session: AsyncSession, org_id) -> None:
    """Free: org당 project 제한(`FREE_LIMITS["max_projects"]`, story 5000: None = no cap). Team/Pro는 스킵. (#2776 스코프 밖 — 하드코딩 유지)"""
    limit = FREE_LIMITS["max_projects"]
    if limit is None:
        return
    tier = await _get_org_tier(session, org_id)
    if tier != "free":
        return
    result = await session.execute(
        text("SELECT COUNT(*) FROM projects WHERE org_id = :oid AND deleted_at IS NULL"),
        {"oid": str(org_id)},
    )
    count = result.scalar() or 0
    if count >= limit:
        raise _plan_limit_error("project", limit)


def _format_mb(mb: int) -> str:
    return f"{mb / 1024:.1f}GB" if mb >= 1024 else f"{mb}MB"


def _storage_limit_error(resource: str, limit_mb: int, tier: str, *, used_mb: float | None = None) -> HTTPException:
    # story #2906(선생님 확定 2026-08-21, 페드루군 조건ⓐ) — 고객 대면 문구는 한국어로
    # 「현재 사용량/한도」+「무엇을 하면 되는지」를 명시한다(dunning 메일 문안과 같은 규율,
    # #2907 참고). resource="storage"=총량 초과(파일 정리 or 업그레이드 안내),
    # resource="file_size"=단일 파일이 한도 자체를 넘음(정리로는 해결 안 됨, 업그레이드만).
    #
    # 유나양 design 지적(2026-08-21) — business는 더 위 tier가 없어 "업그레이드해
    # 주세요"가 거짓 안내다(업그레이드 불가한데 업그레이드를 권함). upgrade_required
    # (=tier != "business")를 문구 자체에도 배선 — business면 정리/문의로 갈음.
    upgrade_required = tier != "business"
    if resource == "file_size":
        if upgrade_required:
            msg = f"파일 크기가 {tier} 플랜의 파일당 한도({_format_mb(limit_mb)})를 초과했습니다. 더 작은 파일로 업로드하시거나 플랜을 업그레이드해 주세요."
        else:
            msg = f"파일 크기가 {tier} 플랜의 파일당 한도({_format_mb(limit_mb)})를 초과했습니다. 더 작은 파일로 업로드해 주세요."
    else:
        usage_str = f"{used_mb:.0f}MB" if used_mb is not None else "한도"
        if upgrade_required:
            msg = f"저장 공간이 부족합니다({tier} 플랜 한도 {_format_mb(limit_mb)} 중 {usage_str} 사용 중). 기존 파일을 정리하시거나 플랜을 업그레이드해 주세요."
        else:
            msg = f"저장 공간이 부족합니다({tier} 플랜 한도 {_format_mb(limit_mb)} 중 {usage_str} 사용 중). 기존 파일을 정리해 주세요. 추가 용량이 필요하시면 문의해 주세요."
    return HTTPException(
        status_code=402,
        detail={
            "code": "PLAN_LIMIT_EXCEEDED",
            "resource": resource,
            "limit_mb": limit_mb,
            "tier": tier,
            "upgrade_required": upgrade_required,
            "message": msg,
        },
    )


async def _get_org_storage_limits(session: AsyncSession, tier: str) -> tuple[int, int] | None:
    """(storage_mb_limit, max_file_mb) — 가격표 정본(offering_versions). story #2906
    (선생님 확定 2026-08-21) — seats(#2776)와 동일 이관: 이전엔 `plan_tier_limits`(구
    twin)가 SSOT였으나, 카탈로그가 이미 `offering_versions`로 통일된 뒤였다(가격·좌석은
    거기 있는데 storage만 구 테이블에 남아 "경고 임계≠거부 임계" split-brain 위험이
    있었다 — 지금 이 자리서 닫는다). `_get_offering_limits`와 동일 조회 패턴(currency
    무관·ASC 1건, 통화별 값 차이 없음)."""
    row = (await session.execute(
        text(
            "SELECT storage_mb_limit, max_file_mb FROM offering_versions "
            "WHERE tier = :t AND effective_to IS NULL ORDER BY currency ASC LIMIT 1"
        ),
        {"t": tier},
    )).first()
    if row is None:
        return None
    return int(row[0]), int(row[1])


async def get_org_storage_limit_bytes(session: AsyncSession, org_id) -> int | None:
    """org tier 의 storage 캡(bytes). 캡 미정의 tier=None(무제한). storage-usage 표시 공용(server 권위 SSOT)."""
    tier = await _get_org_tier(session, org_id)
    limits = await _get_org_storage_limits(session, tier)
    return limits[0] * 1024 * 1024 if limits else None


async def check_storage_capacity(session: AsyncSession, org_id, attachments: list[dict] | None) -> None:
    """S8(story #2906 갱신, 2026-08-21): org storage 캡 enforce(서버 게이트·all tiers).
    per-file + 총량(committed+신규).

    tier(org_subscriptions)→offering_versions[tier]→캡. 캡 미정의 tier=무제한(no-op).
    **우리 버킷 객체만** 카운트(canonical_object_path not None·외부 URL 제외). **size 는
    head_object authoritative**(까심 ①: client-size:0 quota 우회·음수 size 오염 차단·sync
    와 동일 source). 객체 부재(head None)=미카운트(미등록될 것). OSS 는 호출 안 됨
    (is_ee_enabled 게이트·라우터). 초과 시 402 PLAN_LIMIT_EXCEEDED."""
    if not attachments:
        return
    tier = await _get_org_tier(session, org_id)
    if tier not in KNOWN_TIERS:
        logger.error("check_storage_capacity: unknown tier %r for org_id=%s — skipping cap(fail-open)", tier, org_id)
        return
    limits = await _get_org_storage_limits(session, tier)
    if limits is None:
        logger.error("check_storage_capacity: no offering_version for tier=%r org_id=%s — skipping cap(fail-open)", tier, org_id)
        return
    max_storage_mb, max_file_mb = limits
    max_file_bytes = max_file_mb * 1024 * 1024
    max_storage_bytes = max_storage_mb * 1024 * 1024

    from app.services.asset_registry import DEFAULT_CONTAINER, canonical_object_path
    from app.services.storage import get_storage_provider

    provider = get_storage_provider()
    new_bytes = 0
    for att in attachments:
        if not isinstance(att, dict):
            continue
        obj = canonical_object_path(att.get("url") or "", DEFAULT_CONTAINER)
        if obj is None:
            continue  # 우리 객체 아님(외부/타버킷) → 미카운트
        size = await provider.head_object(DEFAULT_CONTAINER, obj)  # authoritative(client size 무시·까심①)
        if size is None:
            continue  # 객체 부재 = 미카운트(미등록될 것)
        if size > max_file_bytes:
            raise _storage_limit_error("file_size", max_file_mb, tier)
        new_bytes += size
    if new_bytes == 0:
        return
    used = (await session.execute(
        text("SELECT COALESCE(SUM(size_bytes),0) FROM assets WHERE org_id = :oid AND deleted_at IS NULL"),
        {"oid": str(org_id)},
    )).scalar() or 0
    if int(used) + new_bytes > max_storage_bytes:
        raise _storage_limit_error("storage", max_storage_mb, tier, used_mb=int(used) / (1024 * 1024))


async def reject_if_org_over_storage_cap(session: AsyncSession, org_id) -> None:
    """story #3249 — 업로드 발급(presigned URL) 시점의 「선검사」. check_storage_capacity 는
    실 head_object 크기가 있어야(업로드 後) 호출 가능해 발급 단계에선 못 쓴다 — 신규 파일
    크기를 아직 몰라도 판정 가능한 부분만(현재 사용량이 이미 한도 이상인가) 같은 SSOT
    (tier→offering_versions)로 검사해 헛발급을 막는다. 파일별/정확한 총량 판정은 여전히
    confirm 단계의 check_storage_capacity(재검사) 몫."""
    tier = await _get_org_tier(session, org_id)
    if tier not in KNOWN_TIERS:
        return
    limits = await _get_org_storage_limits(session, tier)
    if limits is None:
        return
    max_storage_mb, _max_file_mb = limits
    max_storage_bytes = max_storage_mb * 1024 * 1024
    used = (await session.execute(
        text("SELECT COALESCE(SUM(size_bytes),0) FROM assets WHERE org_id = :oid AND deleted_at IS NULL"),
        {"oid": str(org_id)},
    )).scalar() or 0
    if int(used) >= max_storage_bytes:
        raise _storage_limit_error("storage", max_storage_mb, tier, used_mb=int(used) / (1024 * 1024))


async def _seat_usage(session: AsyncSession, org_id, *, include_pending_invites: bool) -> int:
    """휴먼 org_members(+옵션: 대기중 미만료 초대) 카운트 — seats 축의 "현재값"(에이전트
    미포함, PO 판정 안B: seats=휴먼 전용)."""
    if include_pending_invites:
        result = await session.execute(
            text(
                "SELECT "
                "(SELECT COUNT(*) FROM org_members WHERE org_id = :oid AND deleted_at IS NULL)"
                " + (SELECT COUNT(*) FROM org_invites"
                "     WHERE organization_id = :oid AND status = 'pending' AND expires_at > now())"
                # story 5216 (S2): an invitation of a second computer's person who has no seat here yet will take one when it is confirmed — it counts like a pending e-mail invitation
                " + (SELECT COUNT(DISTINCT gi.account_user_id) FROM gateway_invitations gi"
                "     WHERE gi.org_id = :oid AND ((gi.state = 'locked' AND EXISTS (SELECT 1 FROM gateway_bindings gb WHERE gb.id = gi.binding_id AND gb.state = 'pending' AND gb.lease_expires_at > clock_timestamp()))"
                "            OR (gi.state = 'open' AND gi.expires_at > clock_timestamp()))"
                "       AND (gi.project_id IS NULL OR EXISTS (SELECT 1 FROM projects gp WHERE gp.id = gi.project_id AND gp.deleted_at IS NULL))"
                "       AND NOT EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = gi.org_id AND om.user_id = gi.account_user_id AND om.deleted_at IS NULL))"
            ),
            {"oid": str(org_id)},
        )
    else:
        result = await session.execute(
            text("SELECT COUNT(*) FROM org_members WHERE org_id = :oid AND deleted_at IS NULL"),
            {"oid": str(org_id)},
        )
    return result.scalar() or 0


async def check_member_invite_limit(session: AsyncSession, org_id) -> None:
    """story #2776 — seats 축을 全 tier에서 카탈로그(`offering_versions.included_seats`)로
    집행(이전엔 free만 하드코딩 3, 나머지 tier 무제한이었음). 여전히 휴먼(org_members)+
    대기중 미만료 초대 합만 센다(에이전트 미포함 — PO 판정 안B, seats 의미 불변).

    story #2477 AC① — pending invite를 안 세면 cap을 우회할 수 있었다(2명이 초대 5개를
    만들어 전부 수락하면 3명 캡을 넘길 수 있음). 생성 단계에서 «멤버+대기중 초대» 합으로
    선차단해 애초에 캡을 넘길 만큼의 초대가 쌓이지 못하게 한다.
    """
    tier = await _get_org_tier(session, org_id)
    if tier not in KNOWN_TIERS:
        logger.error("check_member_invite_limit: unknown tier %r for org_id=%s — skipping cap(fail-open)", tier, org_id)
        return
    offering = await _get_offering_limits(session, tier)
    if offering is None:
        logger.error("check_member_invite_limit: no offering_version for tier=%r org_id=%s — skipping cap(fail-open)", tier, org_id)
        return
    seats_limit, _max_agents = offering
    count = await _seat_usage(session, org_id, include_pending_invites=True)
    if count >= seats_limit:
        raise _plan_limit_error("member", seats_limit, current=count, tier=tier)


async def check_member_accept_limit(session: AsyncSession, org_id) -> None:
    """story #2776 — §check_member_invite_limit과 동일 카탈로그 소스, 全 tier 집행.
    초대 «수락» 시점 재검증(story #2477 AC②) — 현재 멤버수만 비교(대기중 초대는 무관,
    이 호출이 성공하면 그 초대 하나가 바로 멤버로 전환되므로).

    ⚠️호출부(OrgInviteRepository.accept)가 org_id 스코프 advisory xact lock을 먼저 잡은
    뒤에 불러야 한다 — 락 없이 재면 동시에 수락하는 두 트랜잭션이 서로 상대의 INSERT를
    못 본 채 똑같이 "아직 cap 안 참"으로 읽어 둘 다 통과해버린다(AC③ 레이스 방어는 이
    함수가 아니라 호출부의 락이 담당).
    """
    tier = await _get_org_tier(session, org_id)
    if tier not in KNOWN_TIERS:
        logger.error("check_member_accept_limit: unknown tier %r for org_id=%s — skipping cap(fail-open)", tier, org_id)
        return
    offering = await _get_offering_limits(session, tier)
    if offering is None:
        logger.error("check_member_accept_limit: no offering_version for tier=%r org_id=%s — skipping cap(fail-open)", tier, org_id)
        return
    seats_limit, _max_agents = offering
    count = await _seat_usage(session, org_id, include_pending_invites=False)
    if count >= seats_limit:
        raise _plan_limit_error("member", seats_limit, current=count, tier=tier)


async def check_agent_add_limit(session: AsyncSession, org_id) -> None:
    """story #2776 신규 — `offering_versions.max_agents` 축 집행(이전엔 코드 어디서도
    read 0이던 그 값). None=무제한(free만 유한 3). 미지 tier/미시드 offering은 §미지tier
    방어와 동일 원칙(fail-open+로그) — 유료 org를 잘못 막지 않는다."""
    tier = await _get_org_tier(session, org_id)
    if tier not in KNOWN_TIERS:
        logger.error("check_agent_add_limit: unknown tier %r for org_id=%s — skipping cap(fail-open)", tier, org_id)
        return
    if tier == "free":
        max_agents = FREE_LIMITS["max_agents"]  # story 5000: the free tier's agent cap is this table's, not the catalog's (None = no cap)
    else:
        offering = await _get_offering_limits(session, tier)
        if offering is None:
            logger.error("check_agent_add_limit: no offering_version for tier=%r org_id=%s — skipping cap(fail-open)", tier, org_id)
            return
        _seats, max_agents = offering
    if max_agents is None:
        return  # 무제한 tier
    # story 4717 AC4: the one count (app/services/agent_count.py) — «시스템 발행» is not one of the customer's agents
    from app.services.agent_count import plan_agent_count

    count = await plan_agent_count(session, org_id)
    if count >= max_agents:
        raise _plan_limit_error("agent", max_agents, current=count, tier=tier)


async def _agent_limit_of_tier(session: AsyncSession, tier: str) -> int | None:
    """A tier's agent limit as `check_agent_add_limit` enforces it — None when nothing is enforced (an unlimited tier, an
    unknown tier or no offering row: the same fail-open as the check, so a read never shows a limit the check would not hold)."""
    if tier not in KNOWN_TIERS:
        return None
    if tier == "free":
        return FREE_LIMITS["max_agents"]  # story 5000: same source as the check (None = no cap)
    offering = await _get_offering_limits(session, tier)
    if offering is None:
        return None
    return offering[1]


async def agent_room(session: AsyncSession, org_id) -> tuple[int, int, str] | None:
    """story 4717 AC1 — (limit, current, tier) for the setup page's «지금 M개 더 만들 수 있어요» before [시작], read with the same
    tier rule and the same count as `check_agent_add_limit` (the tier: the web words the limit as the 402's `tier` does).
    None = no limit is enforced for this org (nothing to show)."""
    from app.services.agent_count import plan_agent_count

    tier = await _get_org_tier(session, org_id)
    limit = await _agent_limit_of_tier(session, tier)
    if limit is None:
        return None
    return limit, await plan_agent_count(session, org_id), tier


async def new_org_agent_limit(session: AsyncSession) -> int | None:
    """story 4717 AC1 — the agent limit a person with no organization yet will have: a new organization has no
    subscription row, which `_get_org_tier` reads as free. None = not enforced."""
    return await _agent_limit_of_tier(session, "free")


# story #3176 — 크론 주기(5분, cron.py::au_usage_warn) 대비 3배 여유. 이 창 안에서 크론이
# 재실행 못 했으면 캐시를 신뢰하지 않는다(페드루 PO 조건 — fail-open).
_AU_PAUSE_CACHE_STALENESS = timedelta(minutes=15)


def _au_paused_error(tier: str) -> HTTPException:
    """§2906 관례(선생님 확定 2026-08-21) 그대로 — 고객 대면 문구는 한국어로 「무슨 일이
    일어났는지 + 무엇을 하면 되는지」. business는 업그레이드할 상위 tier가 없어(유나양 지적,
    _storage_limit_error와 동형) 안내를 갈음한다."""
    upgrade_required = tier != "business"
    if upgrade_required:
        msg = (
            f"이번 달 자동화 사용량(AU) 한도를 초과해 MCP/API 쓰기와 자동화가 일시중지되었습니다"
            f"({tier} 플랜). 다음 달 초기화를 기다리시거나 플랜을 업그레이드해 주세요. "
            f"사람 웹 UI 사용과 기존 데이터 읽기는 계속 가능합니다."
        )
    else:
        msg = (
            "이번 달 자동화 사용량(AU) 한도를 초과해 MCP/API 쓰기와 자동화가 일시중지되었습니다. "
            "다음 달 초기화를 기다려 주세요. 사람 웹 UI 사용과 기존 데이터 읽기는 계속 가능합니다."
        )
    return HTTPException(
        status_code=402,
        detail={
            "code": "PLAN_LIMIT_EXCEEDED",
            "resource": "automation_units",
            "tier": tier,
            "upgrade_required": upgrade_required,
            "message": msg,
        },
    )


async def check_au_not_paused(session: AsyncSession, org_id) -> None:
    """story #3176(결제②-C) — AU 100%+유예(110%/7일) 초과로 크론이 paused 캐시해둔 org의
    MCP/API 쓰기·자동화를 402로 막는다. 호출부(`app/dependencies/auth.py::get_current_user`)
    가 이미 「agent+write+非스트리밍」만 걸러 부른다(doc §1.4) — 여기는 순수 캐시 조회.

    ⛔재계산 안 함 — paused 여부는 크론이 이미 계산해 `au_paused_at`에 박아둔 값을 그대로
    믿는다(요청 경로에 usage_meters 집계 쿼리를 얹지 않기 위한 PO 승인 (b)안, doc §1.3).
    `au_eval_at`이 stale(크론 정지 추정)이면 캐시를 신뢰하지 않고 통과시킨다 — 결제 차단은
    잘못 «켜지는» 쪽이 위험하다(다른 5종 미지-tier/미시드-offering fail-open과 동형 철학)."""
    row = (await session.execute(
        text("SELECT tier, au_paused_at, au_eval_at FROM org_subscriptions WHERE org_id = :oid"),
        {"oid": str(org_id)},
    )).first()
    if row is None:
        return  # 구독 행 자체가 없음(온보딩 갭 등) — fail-open
    tier, paused_at, eval_at = row
    if paused_at is None or eval_at is None:
        return  # 크론이 아직 이 org를 평가 안 했거나 지금은 paused 아님
    if datetime.now(timezone.utc) - eval_at > _AU_PAUSE_CACHE_STALENESS:
        logger.warning(
            "check_au_not_paused: stale au_eval_at(%s) for org_id=%s — skipping pause(fail-open)",
            eval_at, org_id,
        )
        return
    raise _au_paused_error(tier or "free")
