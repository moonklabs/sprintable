"""E-EVENTBUS P3 S8/S27: 이벤트→알림 설정 필터 엔진.

notification_settings 조회 후 enabled인 member에게만 Notification INSERT.
설정 없으면 기본 enabled (opt-out 방식).

S27: agent type 멤버는 Notification 대신 events 테이블 INSERT (dispatched, pending).
"""
from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.event import Event
from app.models.notification import Notification, NotificationSetting
from app.models.team import TeamMember
from app.models.webhook_config import WebhookConfig
from app.services.webhook_targeting import active_webhook_member_ids

logger = logging.getLogger(__name__)


async def _query_muted_member_ids(
    db: AsyncSession, member_ids: list[uuid.UUID],
) -> set[uuid.UUID]:
    """story 75570ab8: global mute(채널 막론) 멤버 집합 — 단일 조회로 SSOT화(이전엔
    `_deliver_personal_webhooks`만 알고 있어서, mute+webhook 동시보유 에이전트가 Event-skip
    판정(webhook이 커버한다고 가정)과 webhook mute-skip 둘 다에 걸려 **총 무전달**이었다).
    호출자가 이 결과를 Event-skip 판정에도 반영해야 무음 조합이 사라진다."""
    if not member_ids:
        return set()
    from app.models.notification_preference import NotificationPreference

    rows = await db.execute(
        select(NotificationPreference.member_id).where(
            NotificationPreference.member_id.in_(member_ids),
            NotificationPreference.scope_type == "global",
            NotificationPreference.scope_id.is_(None),
            NotificationPreference.level == "mute",
        )
    )
    return {m for m in rows.scalars().all()}


async def _deliver_personal_webhooks(
    db: AsyncSession,
    org_id: uuid.UUID,
    member_ids: list[uuid.UUID],
    *,
    title: str,
    body: str | None,
    event_type: str,
    reference_type: str | None = None,
    reference_id: uuid.UUID | None = None,
    context: dict | None = None,
    muted_member_ids: set[uuid.UUID] | None = None,
    via_outbox: bool = True,
    message_id: str | None = None,
) -> None:
    """story #2696([클래스 마감]) — 기본값을 outbox(``via_outbox=True``)로 뒤집었다.
    #2687→#2688→#373cfaa1→#2694로 「호출부 트랜잭션 안에서 동기 개인 webhook POST(최대 3회
    재시도·1s/2s backoff)를 문다」 결함이 4번 반복됐다 — 원인은 인스턴스가 아니라 「기본값이
    동기」인 것 자체였다(#2696 AC1 그라운딩: 동기 완료를 전제하는 호출부·테스트 0건 확認 후
    flip). 이제 새 호출부는 아무것도 안 넘겨도 자동으로 안전하다 — 동기가 필요하면
    ``via_outbox=False``를 **명시**(사유 주석 필수 — 현재 그런 자리 0곳, count-lock 가드로
    고정: test_2696_via_outbox_default_flip_guard.py 참고).

    ``via_outbox=True``(기본값)면 개인 webhook·Expo push 실배달을 이 호출 안에서 하지 않고
    outbox(`delivery_jobs`)에 적재만 한다 — in-app Notification/Event INSERT(아래 본문)는
    원래도 순수 DB write라 이 플래그와 무관하게 그대로 caller의 트랜잭션에 실린다(바꿀 이유
    없음). 실 배달은 `delivery_dispatcher.py` 워커가 자기 세션으로 별도 수행한다(요청
    트랜잭션 밖에서 외부 I/O)."""
    if not member_ids:
        return
    if via_outbox:
        from app.models.delivery_job import DeliveryJob

        db.add(
            DeliveryJob(
                org_id=org_id,
                kind="personal_webhook",
                payload={
                    "member_ids": [str(m) for m in member_ids],
                    "title": title,
                    "body": body,
                    "event_type": event_type,
                    "reference_type": reference_type,
                    "reference_id": str(reference_id) if reference_id else None,
                    "context": context,
                    "muted_member_ids": (
                        [str(m) for m in muted_member_ids] if muted_member_ids is not None else None
                    ),
                    # story #4903 — a chat message's notification names its message (an id): a delete finds the job that still carries the words
                    **({"message_id": message_id} if message_id else {}),
                },
            )
        )
        return
    await _deliver_personal_webhooks_now(
        db, org_id, member_ids, title=title, body=body, event_type=event_type,
        reference_type=reference_type, reference_id=reference_id, context=context,
        muted_member_ids=muted_member_ids,
    )


async def _deliver_personal_webhooks_now(
    db: AsyncSession,
    org_id: uuid.UUID,
    member_ids: list[uuid.UUID],
    *,
    title: str,
    body: str | None,
    event_type: str,
    reference_type: str | None = None,
    reference_id: uuid.UUID | None = None,
    context: dict | None = None,
    muted_member_ids: set[uuid.UUID] | None = None,
) -> None:
    """96af343e: 활성 개인(member-scoped) WebhookConfig 보유 휴먼에게 알림 webhook 실POST.

    `delivery_dispatcher.py` 워커 전용(자기 세션으로 호출). SSRF 검증·HMAC 서명·Discord URL
    포맷·retry 는 dispatch_router._post_with_retry / app.core.ssrf 재사용. agent SSE 경로
    (route_dispatch_event)는 미변경(무회귀). 개별 POST 실패는 swallow → in-app 무영향.

    muted_member_ids: story 75570ab8 — 호출자가 이미 계산한 mute 집합을 넘기면 재조회 생략
    (Event-skip 판정과 동일 SSOT 재사용, 드리프트 방지). None이면 이 함수가 자체 조회.

    story #2460 PO 리뷰(2026-08-05, F1) — 예전엔 이 함수가 조회 直後 같은 함수 안에서 POST
    루프를 돌아, 호출자(`_deliver_one`)의 세션이 POST 내내 idle-in-transaction으로 열려
    있었다(webhook_dispatch.py `_fire_webhooks_now`와 동형 결함). `_fetch_personal_webhook_targets`
    (세션 필요)/`_send_personal_webhook_targets`(세션 불요)로 쪼개 이 함수는 얇은 래퍼로
    남긴다 — 기존 호출부(via_outbox=False) 시그니처·거동 무변경."""
    targets = await _fetch_personal_webhook_targets(db, org_id, member_ids, muted_member_ids=muted_member_ids)
    await _send_personal_webhook_targets(
        targets, title=title, body=body, event_type=event_type,
        reference_type=reference_type, reference_id=reference_id, context=context,
        org_id=org_id,
    )


async def _fetch_personal_webhook_targets(
    db: AsyncSession,
    org_id: uuid.UUID,
    member_ids: list[uuid.UUID],
    *,
    muted_member_ids: set[uuid.UUID] | None = None,
) -> list[dict]:
    """활성 개인 WebhookConfig를 조회해 mute 필터까지 마친 순수 dict 리스트로 반환한다.
    세션 I/O는 이 함수에서 끝(story #2460 PO 리뷰 F1)."""
    if not member_ids:
        return []
    wh_rows = await db.execute(
        select(WebhookConfig).where(
            WebhookConfig.org_id == org_id,
            WebhookConfig.member_id.in_(member_ids),
            WebhookConfig.is_active.is_(True),
            WebhookConfig.member_id.isnot(None),
        )
    )
    configs = list(wh_rows.scalars().all())
    if not configs:
        return []

    # global mute 멤버 skip (CP②: 채널 막론 mute 우선)
    if muted_member_ids is None:
        muted = await _query_muted_member_ids(db, [c.member_id for c in configs])
    else:
        muted = muted_member_ids

    return [
        {"url": cfg.url, "secret": cfg.secret, "member_id": cfg.member_id}
        for cfg in configs if cfg.member_id not in muted
    ]


async def _send_personal_webhook_targets(
    targets: list[dict],
    *,
    title: str,
    body: str | None,
    event_type: str,
    reference_type: str | None = None,
    reference_id: uuid.UUID | None = None,
    context: dict | None = None,
    org_id: uuid.UUID | None = None,
) -> None:
    """세션 없이 순수 HTTP POST만(story #2460 PO 리뷰 F1).

    story #3173(결제②-B) — doc `pricing-policy-proposal-v1` §4.5 "성공한 외부 웹훅 전달 =
    전달 1건당 1 AU". `_post_with_retry`가 True를 반환한 경우만 계측(webhook_dispatch.py의
    org webhook 경로와 동형 — org_id 없으면 계측 생략, 실패는 fail-open)."""
    if not targets:
        return
    from app.core.ssrf import validate_webhook_url_async
    from app.services.dispatch_router import _post_with_retry

    for t in targets:
        url, secret, member_id = t["url"], t["secret"], t["member_id"]
        # SSRF 재검증 (저장 후 DNS rebinding 방지)
        try:
            await validate_webhook_url_async(url)
        except Exception:
            logger.warning("personal webhook SSRF reject member=%s", member_id)
            continue
        is_discord = "discord.com/api/webhooks" in url or "discordapp.com/api/webhooks" in url
        if is_discord:
            text = f"[{event_type}] {title}" + (f"\n{body}" if body else "")
            payload = {"content": text}
            secret = None  # Discord 자체 인증 방식
        else:
            # C0-S2: 에이전트가 payload만 보고 반응(답글)할 수 있도록 반응 맥락을 실는다 —
            # reference(story 등) + context(comment_id·content·author). Discord(휴먼)는 content
            # 텍스트 제약이라 위 분기 유지·structured 맥락은 generic(에이전트 런타임 endpoint) payload.
            payload = {
                "event": event_type,
                "title": title,
                "body": body,
                "reference_type": reference_type,
                "reference_id": str(reference_id) if reference_id else None,
                "context": context or {},
            }
        try:
            delivered = await _post_with_retry(url, payload, secret, str(member_id))
        except Exception:
            logger.warning("personal webhook POST failed (swallowed) member=%s", member_id)
            continue
        if delivered and org_id is not None:
            try:
                from app.services.au_metering import record_au_usage

                await record_au_usage(org_id, 1)
            except Exception:
                logger.error("AU metering(personal webhook) failed org_id=%s", org_id, exc_info=True)



async def _write_isolated(db: AsyncSession, rows: list[tuple[object, Callable[[], object]]], what: str, event_type: str) -> list[tuple[object, object]]:
    """write the rows of every person in ONE savepoint (one INSERT for all); when that fails, each row again in a savepoint of its own — a row that fails is left out
    alone, logged, the others stay (the rule each person's own savepoint kept before: per person it was 3 statements, for a room of 11 people 33 instead of 3).
    `rows`: (member, a function that makes the row — a row rolled back with a savepoint is not added twice, a fresh one is made). Returns (member, row) of the rows written."""
    if not rows:
        return []
    made = [(m, make()) for m, make in rows]
    try:
        async with db.begin_nested():
            for _, r in made:
                db.add(r)   # flushed together when the savepoint closes: one INSERT for the rows of one table
        return made
    except Exception:
        logger.warning("%s INSERT of %d rows failed together — retried one by one event_type=%s", what, len(rows), event_type, exc_info=True)
    written: list[tuple[object, object]] = []
    for m, make in rows:
        try:
            async with db.begin_nested():
                row = make()
                db.add(row)
            written.append((m, row))
        except Exception:
            logger.warning("%s INSERT failed member_id=%s event_type=%s", what, getattr(m, "id", None), event_type)
    return written


def _bell_extras(event: dict | None) -> dict:
    """What the bell line reads from a person's dispatched Event besides title/body/event_type: the gate's name (story #4520),
    the waiting agent's name (story #4533 «권한 대기 · {에이전트}»)."""
    payload = (event or {}).get("payload") or {}
    extras = {k: payload[k] for k in ("gate_name", "agent_name") if isinstance(payload.get(k), str) and payload[k]}
    # story #4903 — a chat message's card carries the message's id (an id, never words): the bell row names its message, so deleting the message finds it
    message_id = (event or {}).get("message_id")
    if isinstance(message_id, str) and message_id:
        extras["message_id"] = message_id
    return extras


async def dispatch_notification(
    db: AsyncSession,
    *,
    org_id: uuid.UUID,
    event_type: str,
    target_member_ids: list[uuid.UUID],
    title: str,
    body: str | None = None,
    reference_type: str | None = None,
    reference_id: uuid.UUID | None = None,
    source_project_id: uuid.UUID | None = None,
    context: dict | None = None,
    event: dict | None = None,
    story_id: uuid.UUID | None = None,
    sprint_id: uuid.UUID | None = None,
    via_outbox: bool = True,
    human_event_recorded_for: frozenset[uuid.UUID] = frozenset(),
    created_rows: list | None = None,
) -> int:
    """notification_settings 필터 후 enabled member에게 알림 발송.

    ``human_event_recorded_for``: story #4281 — 호출부(`agent_dispatch._finalize_dispatch`)가 이미 사람 몫 Event(dispatched)를
    만든 **멤버 id들**. 이 함수가 그 사람의 Event를 또 만들면 종(`/api/v2/event-notifications` — 수신자 Event를 그대로 셈)에 한
    번 맡김이 둘로 떴다(실 DB 테스트로 재현). 여기 든 멤버만 Notification만 넣고 Event를 건너뛴다 — 불리언이 아니라 집합인
    이유(PO 리뷰): 대상이 여럿인 호출부가 넘기면 기록 안 된 다른 사람의 종 항목까지 조용히 사라진다.

    ``created_rows``: story 4781 (AC7) — optional, additive: when a list is passed, the Notification / Event rows this call added are appended to it (the objects, ids assigned by the flush
    below) so the caller can name exactly the rows it made instead of looking for them afterwards. Default None — the ~40 callers that do not pass it are unchanged.

    ``event``: story #3903(migration 0378, additive·nullable) — human Notification 행에
    그대로 실린다(옵셔널, 기본 None — 이 파라미터를 안 넘기는 기존 ~40개 호출부는 무회귀).
    `context`(개인 webhook 전용, 행에 영속 안 됨)와 다른 파라미터다: `event`는 FE가 렌더
    시점에 3888 eventCard 조합(「{헤더} · {요약}」)·제목 조합을 짓는 재료로 쓴다 — 지금은
    conversation.mention/conversation.message(conversations.py) 2곳만 채운다.

    ``via_outbox``: 기본값 True(story #2696 — 자세한 배경은 `_deliver_personal_webhooks`
    docstring 참고). True면 개인 webhook·Expo push 실배달을 이 호출 안에서 하지 않고
    outbox(`delivery_jobs`)에 적재만 한다 — in-app Notification/Event INSERT(아래 본문)는
    원래도 순수 DB write라 이 플래그와 무관하게 그대로 caller의 트랜잭션에 실린다(바꿀 이유
    없음). 동기 즉시-POST가 필요한 자리만 ``via_outbox=False``를 명시(사유 주석 필수 — 현재
    그런 자리 0곳).

    human 멤버: Notification 테이블 INSERT (in-app 알림)
    agent 멤버: events 테이블 INSERT (event_type=dispatched, status=pending)
               → poll_events / SSE 브릿지로 에이전트 수신

    설정이 없는 member는 기본 enabled (opt-out).
    channel 기준: 'in_app'.

    source_project_id: 알림을 촉발한 프로젝트(org-level 멀티프로젝트 에이전트 대응). team_members
    뷰가 멀티프로젝트 멤버를 N행(동일 id)으로 내는데, 주어지면 dedup에서 그 프로젝트 행을 우선
    선택하고 에이전트 Event를 그 프로젝트로 스코프한다 — 임의 first-project로 떨구는 오라우팅 방지.
    미지정 시 기존 거동(첫 행) 유지 → 휴먼 1-알림 dedup 무회귀(additive·하위호환).

    story #1953(P1a-S3): source_project_id는 Expo push data payload의 project_id로도 그대로
    재사용된다(딥링크 매니페스트 Layer 2 계약 — org_id/project_id 전 타입 포함). 호출부가
    안 넘기면, 아래에서 이미 조회한 대상 member들의 project_id가 전부 동일할 때만(모호성 없을
    때만) 그 값으로 폴백한다 — 새 쿼리 없이 기존 조회 결과를 재사용(신규 DB 왕복 0).
    story_id(task_completed)·sprint_id(가설 관련 dispatched/handoff_stuck)는 호출부가 이미
    알고 있는 값을 그대로 실어 보내는 통과 파라미터(신규 조회는 호출부 책임, 여기선 없음).
    """
    if not target_member_ids:
        return 0

    try:
        # P0(message-loss class fix, 2026-08-08): 이 함수 전체를 SAVEPOINT로 감싼다 — 이전엔
        # 이 try 가 caller의 ambient 트랜잭션에서 그대로 도는데, agent Event insert(db.add) 등
        # 일부 write가 개별 begin_nested 없이 실행되다 실패하면 Postgres 트랜잭션이 ABORTED로
        # 남고, 그 뒤 caller의 최종 commit()이 예외 없이 조용히 ROLLBACK 처리되어(asyncpg 실측
        # 확認) caller가 방금 flush한 write(예: conversations.py send_message의 메시지 insert)
        # 까지 통째로 사라졌다 — "성공 응답인데 저장 안 됨" 클래스의 근본. 14+ 콜사이트 전체를
        # 한 번에 보호하는 게 개별 콜사이트를 매번 감싸는 것보다 근본적이다(클래스를 닫는다).
        async with db.begin_nested():
            # notification_settings 조회 (해당 member + event_type + in_app)
            settings_result = await db.execute(
                select(NotificationSetting.member_id, NotificationSetting.enabled).where(
                    NotificationSetting.org_id == org_id,
                    NotificationSetting.member_id.in_(target_member_ids),
                    NotificationSetting.event_type == event_type,
                    NotificationSetting.channel == "in_app",
                )
            )
            settings = {row.member_id: row.enabled for row in settings_result.all()}

            # 설정 없으면 기본 enabled → enabled인 member만 필터
            enabled_member_ids = [
                mid for mid in target_member_ids
                if settings.get(mid, True)
            ]

            if not enabled_member_ids:
                return 0

            # 활성 webhook_configs가 있는 멤버 집합 — 웹훅 채널로 전달되므로 내장 알림 스킵.
            # E-EVENT-1CONFIG: 메시지 경로 SSE-skip과 공용 SSOT(active_webhook_member_ids) —
            # member-bound(project-독립) 활성 webhook 보유 멤버. fail-open(조회 실패=빈 집합).
            webhook_member_ids = await active_webhook_member_ids(
                db, org_id, enabled_member_ids
            )
            # story 75570ab8: mute+webhook 동시보유 재판정 — active_webhook_member_ids는 mute를
            # 모른다. 그래서 muted 에이전트가 "webhook이 커버한다"고 오판돼 Event insert도 스킵되고,
            # 뒤이어 _deliver_personal_webhooks 자체 mute 체크로 webhook도 스킵돼 **총 무전달**이었다
            # (그라운딩 0f428e1e 때 확인한 dispatch_notification 경로 지식 재사용). mute의 옳은
            # 의미론 = "능동 push(webhook)만 끔" — 수동 backlog(Event/poll_events로 나중에 발견 가능)
            # 까지 지우면 안 됨(webhook_targeting.py 자체가 명시한 "silent loss 방지" 설계 철학과
            # 정합). 따라서 muted 멤버는 webhook-covered 취급에서 제외해 Event insert 경로로 폴백.
            muted_member_ids = await _query_muted_member_ids(db, list(webhook_member_ids))
            event_skip_member_ids = webhook_member_ids - muted_member_ids

            # BUG-2 수정: user_id.isnot(None) 필터 제거 — agent는 user_id=NULL이므로 제외됐던 문제
            # type 및 project_id도 함께 조회
            members_result = await db.execute(
                select(TeamMember.id, TeamMember.user_id, TeamMember.type, TeamMember.project_id).where(
                    TeamMember.id.in_(enabled_member_ids),
                    TeamMember.org_id == org_id,
                )
            )
            members = list(members_result.all())

            # E-MEMBER-SSOT AC2-2: grant-only 휴먼(team_member 없음)은 org_member로 해소해
            # in-app Notification 누락(silent drop) 방지. org_member는 project 스코프가 없으므로
            # human Notification만 생성(Event는 project_id 필요 → skip). Notification은 user_id
            # 기반이고 FK가 없어 org_member.id 사용에 제약 없음.
            matched_ids = {m.id for m in members}
            missing_ids = [mid for mid in enabled_member_ids if mid not in matched_ids]
            if missing_ids:
                from types import SimpleNamespace

                from app.models.project import OrgMember
                om_result = await db.execute(
                    select(OrgMember.id, OrgMember.user_id).where(
                        OrgMember.id.in_(missing_ids),
                        OrgMember.org_id == org_id,
                        OrgMember.deleted_at.is_(None),
                    )
                )
                for om in om_result.all():
                    members.append(
                        SimpleNamespace(id=om.id, user_id=om.user_id, type="human", project_id=None)
                    )

            # 회귀 버그 fix: team_members는 0088 이후 projection VIEW라 멤버당 **프로젝트별 1행**(동일 id)을
            # 반환한다. dedup 없이 루프하면 멀티프로젝트 멤버에게 알림이 **프로젝트 수만큼 중복 생성**됨
            # (Story Assign 시 Inbox 알림 3개 증상 = 담당자가 3개 프로젝트 소속). member id로 dedup해
            # 멤버당 1 알림/이벤트만 생성. (view-cutover multi-row 트랩)
            # source_project_id 주어지면 그 프로젝트 행을 우선(멀티프로젝트 에이전트 = 트리거 프로젝트로
            # 정확 라우팅). 미지정 시 첫 행(기존 거동). 어느 경우든 member당 정확히 1행 → 휴먼 N-알림 무회귀.
            _picked: dict[uuid.UUID, object] = {}
            for _m in members:
                cur = _picked.get(_m.id)
                if cur is None:
                    _picked[_m.id] = _m
                elif source_project_id is not None and getattr(_m, "project_id", None) == source_project_id:
                    _picked[_m.id] = _m  # 트리거 프로젝트 행으로 교체
            members = list(_picked.values())

            # story #1953: Expo push data payload용 project_id 해소. source_project_id가 명시되면
            # 그대로 우선 사용(신뢰 가능한 트리거 프로젝트). 없으면 위에서 이미 조회한 members의
            # project_id가 전부 동일할 때만(모호성 0) 그 값으로 폴백 — 신규 쿼리 없이 기존 조회
            # 결과만 재사용. 여러 프로젝트가 섞여 있으면(org-wide 브로드캐스트 등) None으로 둬
            # 오라우팅(잘못된 프로젝트로 딥링크) 방지.
            _push_project_id = source_project_id
            if _push_project_id is None:
                _member_project_ids = {
                    getattr(_m, "project_id", None) for _m in members
                } - {None}
                if len(_member_project_ids) == 1:
                    _push_project_id = next(iter(_member_project_ids))

            # story #4507: the project a person's bell Event goes under when they have no roster project — the triggering
            # project, else the project of what this notification is about (its reference: a gate → its work item's
            # project, a story, a conversation …, the same resolver the bell list uses). Resolved once, only if needed.
            _ref_project_cache: dict[str, uuid.UUID | None] = {}

            async def _reference_project() -> uuid.UUID | None:
                if "v" not in _ref_project_cache:
                    _ref_project_cache["v"] = None
                    if reference_type and reference_id:
                        try:
                            from app.services.notification_targets import resolve_reference_targets

                            _t = (await resolve_reference_targets(db, org_id, [(reference_type, reference_id)])).get(
                                (reference_type, reference_id),
                            )
                            _ref_project_cache["v"] = _t.project_id if _t is not None else None
                        except Exception:
                            logger.warning("dispatch_notification: reference project unresolved %s/%s", reference_type,
                                           reference_id, exc_info=True)
                return _ref_project_cache["v"]

            inserted = False
            created_events: list[Event] = []  # L1 BE-3: fan-out 수렴용 event 수집
            created_for: set[uuid.UUID] = set()  # story #4417 — recipients a notice was actually created for
            human_notifications: list[tuple[object, Callable[[], object]]] = []
            human_events: list[tuple[object, Callable[[], object]]] = []
            _holders: dict[uuid.UUID, set[uuid.UUID]] = {}

            async def _project_holders(project_id: uuid.UUID) -> set[uuid.UUID]:
                """the people of this dispatch who hold `project_id` — ONE statement for all of them (story 5049's set form of `has_project_access`), asked once per project"""
                if project_id not in _holders:
                    from app.services.project_auth import project_access_holders

                    _uids = {m.user_id for m in members if m.type != "agent" and getattr(m, "user_id", None)}
                    _holders[project_id] = await project_access_holders(db, project_id, org_id, _uids) if _uids else set()
                return _holders[project_id]

            for member_row in members:
                if member_row.type == "agent":
                    # 활성 웹훅 있는 에이전트 → 외부 채널로 전달되므로 내장 Event 스킵(단, muted면
                    # webhook도 안 나가므로 Event insert로 폴백 — 위 event_skip_member_ids 참고).
                    if member_row.id in event_skip_member_ids:
                        logger.debug(
                            "dispatch_notification: skip agent %s — has active webhook", member_row.id
                        )
                        continue
                    # BUG-3 수정: agent → Notification 대신 events 테이블 INSERT.
                    # 트리거 프로젝트(source_project_id) 우선 — 멀티프로젝트 에이전트가 임의 프로젝트로
                    # 이벤트 받는 오라우팅 방지. 미지정 시 뷰 행의 project_id(기존 거동).
                    _agent_proj = source_project_id or member_row.project_id
                    if _agent_proj:
                        # story #3903 — 이 로컬 변수를 `event`로 두면 위 함수 파라미터 `event:
                        # dict | None`(같은 함수 스코프)을 덮어써, 뒤 human 분기(line ~447)의
                        # `Notification(event=event)`가 이 Event ORM 인스턴스를 그대로 받아
                        # JSON 직렬화 TypeError → 그 member의 Notification INSERT가 통째로
                        # 조용히 실패한다(실사고, test_2216_* realdb 재현). `dispatch_event`로
                        # 분리해 파라미터 `event`를 절대 안 가리게 한다.
                        dispatch_event = Event(
                            project_id=_agent_proj,
                            org_id=org_id,
                            event_type="dispatched",
                            source_entity_type=reference_type,
                            source_entity_id=reference_id,
                            sender_id=None,
                            recipient_id=member_row.id,
                            recipient_type="agent",
                            # #2375: content 키 없으면 SSE 어댑터(fakechat/server.ts·hermes adapter.py)가
                            # 둘 다 ack 前에 조용히 드롭해 영구 pending — E-EVENT-INJECT S1이 만든
                            # "content를 SSE top-level로 노출"(agent_gateway.py _row_to_payload) 방지장치가
                            # 여기(생성부)에서 그 키를 안 채워 안 맞물려 있었다. body 없으면 title로
                            # 폴백(title은 필수 파라미터라 항상 non-empty) — 절대 빈 content로 두지 않는다.
                            payload={
                                "title": title, "body": body, "event_type": event_type,
                                "content": body or title,
                            },
                            status="pending",
                        )
                        db.add(dispatch_event)
                        created_events.append(dispatch_event)
                        inserted = True
                        created_for.add(member_row.id)
                elif member_row.user_id:
                    # human: a Notification and a bell Event, each written below in ONE insert for every person (`_write_isolated`) — a row that fails is
                    # still left out alone (its own savepoint on the retry), the others are not rolled back with it
                    human_notifications.append((member_row, lambda m=member_row: Notification(
                        org_id=org_id,
                        user_id=m.user_id,
                        type=event_type,
                        title=title,
                        body=body,
                        is_read=False,
                        reference_type=reference_type,
                        reference_id=reference_id,
                        event=event,
                    )))
                    # story #4507 (PO 14:27Z · dev 7 days: 474 of 1,937 notifications, 26 people): the bell reads Event rows
                    # only. An org_members-only person (an org owner with no project team row — 33 of 34 desktop-setup owners)
                    # resolves with project_id None above, so no Event was written and their bell stayed empty. The rule: the
                    # person's roster project, else the project that triggered this notification, else the project of its
                    # reference (several gate kinds are created with no project — ads boost · channel / site posts · newsletter
                    # · recipe gates). With none, there is no project for the Event (project_id NOT NULL) — the Notification
                    # alone, logged.
                    _human_proj = member_row.project_id or source_project_id
                    if _human_proj is None and member_row.id not in human_event_recorded_for:
                        _human_proj = await _reference_project()
                    # Qadir 4919: a project that is not the person's own roster row (triggering · reference) is used only if they
                    # can access it — opening the bell item reads it under its project (event_notifications · 403 otherwise),
                    # so an inaccessible one would sit in the bell unreadable. Then the inbox Notification only, as with none.
                    if (
                        _human_proj is not None and _human_proj != member_row.project_id
                        and member_row.id not in human_event_recorded_for
                    ):
                        _uid = getattr(member_row, "user_id", None)
                        if _uid is None or _uid not in await _project_holders(_human_proj):
                            logger.info(
                                "dispatch_notification: no access to project %s for the bell Event member_id=%s — Notification only",
                                _human_proj, member_row.id,
                            )
                            _human_proj = None
                    if _human_proj is None and member_row.id not in human_event_recorded_for:
                        logger.info(
                            "dispatch_notification: no project for the bell Event member_id=%s event_type=%s — Notification only",
                            member_row.id, event_type,
                        )
                    if _human_proj and member_row.id not in human_event_recorded_for:
                        def _bell_event(m=member_row, proj=_human_proj) -> Event:
                            return Event(
                                project_id=proj,
                                org_id=org_id,
                                event_type="dispatched",
                                source_entity_type=reference_type,
                                source_entity_id=reference_id,
                                sender_id=None,
                                recipient_id=m.id,
                                recipient_type="human",
                                # story #4520 — the bell names an approval request («결재 요청 · {name}»).
                                payload={"title": title, "body": body, "event_type": event_type, **_bell_extras(event)},
                                status="delivered",
                                # ⛔이 순간이 "배달 시도 순간"과 같다고 볼 수 있는 건 이 분기가
                                # 지금 동기라서다 — 바로 다음 줄들이 실제 배달 행위(Notification
                                # INSERT·개인 webhook 시도)를 같은 호출 안에서 한다. 이 경로가
                                # 나중에 진짜 비동기(예: webhook 배달확認 콜백)가 되면 이 값도
                                # 그 확認 시점으로 옮겨야 한다 — 여기 그대로 둔 채 비동기화하면
                                # #2380이 고친 문제(delivered_at이 실제 배달 시점을 안 가리킴)가
                                # 값이 없는 대신 "틀린 값"으로 재발한다.
                                delivered_at=datetime.now(timezone.utc),
                            )

                        human_events.append((member_row, _bell_event))

            for written in await _write_isolated(db, human_notifications, "Notification", event_type):
                if created_rows is not None:
                    created_rows.append(written[1])
                inserted = True
                created_for.add(written[0].id)
            for written in await _write_isolated(db, human_events, "Event", event_type):
                created_events.append(written[1])
                if created_rows is not None:
                    created_rows.append(written[1])
                inserted = True
                created_for.add(written[0].id)

            if inserted:
                await db.flush()
                # #2375 후속 — agent 수신 Event가 recipient_seq를 한 번도 배정받지 못했다(이 함수
                # 어디에도 assign_recipient_seq() 호출이 없었다). agent_gateway.py의 /stream 쿼리는
                # `recipient_seq > :after_seq`로 커서 필터링하는데 NULL은 그 비교를 절대 통과 못 해
                # 라이브 스트림에도 backfill 재연결에도 안 잡힌다 — content 키를 채운 뒤에도(#2375
                # 본 fix) agent 쪽 delivered=0건이 이어진 진짜 근본원인. agent_dispatch.py의
                # _finalize_dispatch()가 이미 쓰는 패턴(Event INSERT+flush 後·commit 前)을 그대로
                # 재사용한다 — 여기도 "flush 후" 시점이라 그 불변식을 만족한다.
                from app.services.event_seq import assign_recipient_seq
                for _ev in created_events:
                    if _ev.recipient_type == "agent":
                        await assign_recipient_seq(db, _ev)
                # L1 BE-3: multi-recipient dispatch fan-out N행 → activity_events 1행 수렴
                # (best-effort·savepoint 격리라 추출 실패해도 delivery·Notification 무영향).
                from app.services.activity_stream import extract_activities_best_effort
                await extract_activities_best_effort(db, [e.id for e in created_events])

            # 96af343e(옵션 C) + C0-S2(8bace49e 부활): 개인 webhook 발송 — 휴먼 + agent(활성 webhook).
            # ⭐agent(활성 webhook)는 위에서 Event INSERT를 스킵했다("외부 채널로 전달" 전제). 그런데 그
            # webhook을 여기서 실제로 쏘지 않으면 Event도 스킵·webhook도 미발송 = comment.created가
            # webhook-agent에 미도달(죽은 경로). 이 경로를 부활시켜 에이전트 반응 왕복을 잇는다 —
            # member-bound WebhookConfig·mute(NotificationPreference)·SSRF 재검증 기존 SSOT 재사용·
            # Event-skip 유지라 이중배달 0(webhook 단일 채널).
            webhook_deliver_ids = [
                m.id for m in members
                if (m.type != "agent" and getattr(m, "user_id", None))
                or (m.type == "agent" and m.id in webhook_member_ids)
            ]
            await _deliver_personal_webhooks(
                db, org_id, webhook_deliver_ids, title=title, body=body, event_type=event_type,
                reference_type=reference_type, reference_id=reference_id, context=context,
                muted_member_ids=muted_member_ids, via_outbox=via_outbox,
                message_id=(event or {}).get("message_id") if isinstance((event or {}).get("message_id"), str) else None,
            )

            # E-MOBILE M0·S3: EE 푸시 채널(웹훅과 나란한 별개 채널) — 등록 push_devices 로 Expo 발송.
            # 대상 = enabled(설정 통과) − mute 멤버(deliver_expo_push 내부 필터). 웹훅 유무와 독립.
            # EE 게이트(비-EE 무동작·core 무영향)·best-effort(발송 실패가 파이프라인 안 되돌림).
            from app.core.config import settings as _settings
            if _settings.is_ee_enabled:
                from ee.services.expo_push import deliver_expo_push
                await deliver_expo_push(
                    db, org_id, enabled_member_ids, title=title, body=body, event_type=event_type,
                    reference_type=reference_type, reference_id=reference_id, context=context,
                    muted_member_ids=muted_member_ids,
                    project_id=_push_project_id, story_id=story_id, sprint_id=sprint_id,
                    via_outbox=via_outbox,
                )

                # story #3064: macOS 네이티브 APNs 채널 — push_devices(platform='macos')로
                # 자연 분리(fetch가 platform 필터), Expo 채널과 나란히 호출. 인증키 미도착
                # 구간엔 deliver_apns_push 내부(settings.apns_configured)가 fail-closed.
                from ee.services.apns_push import deliver_apns_push
                await deliver_apns_push(
                    db, org_id, enabled_member_ids, title=title, body=body, event_type=event_type,
                    reference_type=reference_type, reference_id=reference_id, context=context,
                    muted_member_ids=muted_member_ids,
                    project_id=_push_project_id, story_id=story_id, sprint_id=sprint_id,
                    via_outbox=via_outbox,
                )

        # story #4417 (Qadir 01a0eba4 ③) — how many recipients got a notice: a caller that must know it went out (a
        # «notified» mark) checks this instead of trusting a return that also happens when nobody got anything
        return len(created_for)
    except Exception:
        # BUG-1 수정: 에러 삼킴 제거 → 스택 트레이스 로깅
        logger.exception("dispatch_notification failed org_id=%s event_type=%s", org_id, event_type)
        return 0
