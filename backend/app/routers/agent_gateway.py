"""E-AGENT-GATEWAY Phase 0: per-recipient dense seq ê¸°ë° SSE ì¤í¸ë¦¼ + ACK.

ì´ì¤ì ë¬ fix: per-recipient dense commit-ordered seq (recipient_seq).
start_seq = max(acked_seq DB, Last-Event-ID í¤ë)
backfill = live-tail = ëì¼ ì¿¼ë¦¬ â ê²¹ì¹¨ 0.
"""
from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import random
import re
import time
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import bindparam, delete, select, text, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user, get_current_user_streaming
from app.core.database import async_session_factory
from app.core import shutdown as _shutdown_module
from app.core.sse_event_name import sse_event_name
from app.dependencies.database import get_db
from app.models.agent_gateway import AgentEventCursor, AgentGatewaySession
from app.models.api_key import ApiKey
from app.models.event import Event
from app.services.event_room_gate import StoredEvent, withheld_payloads
from app.models.organization import Organization
from app.models.team import TeamMember
from app.routers.events import _agent_connections, _event_to_payload, _uuid_text_or_none, _with_stream_org
from app.services.member_resolver import lookup_members_by_ids
from app.services.agent_onboarding_config import DEFAULT_RUNTIME

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v2/agent", tags=["agent-gateway", "Organization"])

_SSE_HEARTBEAT: float = float(os.getenv("SSE_HEARTBEAT_TIMEOUT", "30"))
_BACKFILL_LIMIT: int = int(os.getenv("AGENT_GATEWAY_BACKFILL_LIMIT", "100"))


class _SentUnacked(set):
    """story #4569 — one connection's sent-but-not-acked seqs (see `_send_batches`). `trim(acked)` drops what the client has acked: a
    wake never rescans below the ack, so those are only memory — its size stays the number not acked yet."""

    def trim(self, acked: int) -> None:
        self.difference_update([s for s in self if s <= acked])

# 49fed0a1 P1: presence를 실제 SSE 연결에 배선 — online/offline 진실화.
# SSE dial-out 에이전트(Hermes 등)는 MCP heartbeat를 호출하지 않으므로 연결 lifecycle에서
# presence(last_seen_at/agent_status)를 직접 갱신해야 "연결 중 online·끊으면 offline"이 진실해진다.
# - 연결 유지 중 최소 갱신 주기(초). wake 빈발로 timeout heartbeat가 안 떠도 last_seen이 stale되지 않게
#   매 loop iteration에서 경과 체크 후 throttle write(에이전트당 최대 1회/주기).
_PRESENCE_TICK_INTERVAL: float = _SSE_HEARTBEAT
# - AgentGatewaySession이 "활성"으로 간주되는 last_seen 무갱신 허용 시간(초). 주기 갱신(_PRESENCE_TICK_INTERVAL)
#   대비 여유(3×)를 둬 정상 연결이 잠깐 느려도 stale 오판하지 않게. 인스턴스 크래시로 finally 미실행된
#   좀비 세션은 이 TTL 밖이 되어 disconnect cleanup의 "잔여 활성 세션" 판정에서 제외된다(멀티인스턴스 정합).
_SESSION_FRESH_TTL: float = _SSE_HEARTBEAT * 3
# #2120 AC2: 틱이 last_seen_at freshness를 안 만드므로, disconnect의 "잔여 활성 세션" 판정은 freshness가
# 아니라 **세션-row 존재**로 한다. 다만 크래시로 finally 미실행된 leaked row를 "활성"으로 오판하면 안 되므로,
# 연결 최대수명(GLCB backend timeout 3600s = SSE 단일연결 상한)을 넘긴 row는 확실히 죽은 좀비로 보고 제외/GC.
_MAX_SSE_LIFETIME_SEC: float = 3900.0  # 3600s(GLCB) + 여유

# story #2128(2026-07-24, critical) — wall-clock 수명 상한(v2 설계 ①본체, events.py와 동형
# 원리). 위 _MAX_SSE_LIFETIME_SEC은 "이미 죽었다고 확信할 수 있는" 사후 GC 기준(3600s+여유)
# 일 뿐, 스트림 자체를 능동 종료하지 않는다 — Cloud Run 타임아웃이 결국 끊어줄 때까지
# 수동으로 기다리기만 했다(그게 이 병의 본질). 이 상수는 그 수동 대기를 능동 종료로 바꾼다.
#
# N=300s(5분) 근거 — 2026-07-25 정정(최초 1800s 판단은 폐기, 근거는 아래):
#
# 최초(1800s) 판단은 "idle-but-legit한 MCP 세션이 정당하게 길 수 있다"는 추정이었다. 그런데
# 실측(2026-07-25, backend-dev /agent/stream, 최근 3시간·n=48)이 그 추정을 무너뜨렸다:
#   min 1807s · p25 1832 · p50 1853 · p75 1864 · max 1875s — **1700s 미만 0건**.
# 즉 48/48 이 자연 종료 없이 캡에 의해서만 끊겼다 — 오늘 새벽 realtime 이 "3601s 전량"으로
# 죽어있던 것과 같은 서명이다. presence는 AgentGatewaySession row 존재로만 판정되므로(위
# #2120 AC2 주석), 이 캡이 곧 "에이전트가 죽었는데도 최대 N초간 online으로 보이는" 그 상한
# 이다 — 1800s에선 최대 31분, 실사용자가 체감하는 오검출 창이었다.
#
# 왜 더 내려도 안전한가(가속층 대신 캡을 내리는 쪽을 택한 이유):
#   ① 재연결이 저렴하다 — 에이전트 SDK는 무한루프 재연결(오늘 코드로 확認)이고, backfill은
#      Last-Event-ID 이후 seq만 조회하는 라이브테일 쿼리라 idle 상태에서는 사실상 빈 결과 —
#      재연결 자체가 작업을 유실시키지 않는다(browser의 #2101 백필과 동형 보장).
#   ② 신호 기반 가속(②, 원 설계가 미뤄둔 레이어)을 먼저 시도하지 않은 이유 — 오늘 신호 기반
#      감지가 이미 두 번 실패로 관측됐다(#2183의 request.signal 미전파 40%만 발동 · 까심군
#      AC6의 request.is_disconnected() 36초 폴링 미검출). 같은 스택에서 에이전트 경로만
#      신호가 신뢰될 것이라 가정할 근거가 없다 — "서버측 wall-clock은 안 새고 신호는 샌다"는
#      오늘 반복 확認된 원리를 그대로 적용한다.
#   ③ 재연결 부하 — 300s면 시간당 12회(1800s의 2회 대비 6배)지만, 오늘 관측된 동시 접속
#      규모(3~5개)에서는 절대량이 작다.
#
# 무너지는 조건(pinning 테스트 — tests/test_2128_sse_lifespan_cap.py 참조) — 관측 불가능한
# 형태("idle 세션이 30분 넘게 관측되면")였던 것을 관측 가능한 형태로 다시 쓴다: "동시 접속
# 에이전트 수가 오늘 규모(3~5개)에서 한 자릿수 이상 늘어나 재연결 트래픽/부하가 유의미해지면,
# 또는 재연결마다의 backfill 비용이 idle 상태에서도 실측으로 유의미하면" 이 값을 올려야 한다
# — 지금은 그런 관측 없음.
_AGENT_SSE_LIFESPAN_SEC: float = 300.0
_AGENT_SSE_LIFESPAN_JITTER_SEC: float = 30.0  # herd 방지(#2095 지터와 동일 목적) — base 축소에
# 비례해 60s → 30s(그대로 두면 300s 기준 최대 +20% 변동, browser #2128 정정과 동일 원칙).
# story #4834 (AC4): a stream that ends because its LIFESPAN ran out is not a disconnect — the client reconnects at once (observed on dev: «offline» for 1–9 s every
# ~5 min). Deleting the session row right then made every send in that gap read «this agent cannot be reached» (`agent_wake`: the sender saw «type this sentence in
# the terminal» for an agent that was receiving). So a lifespan end does not delete the row: it STAMPS it to expire in this many seconds — `last_seen_at` is set so that
# the freshness window the readers use (`_SESSION_FRESH_TTL`: agent_push_reach, agent_verify) runs out that many seconds from now. A connection that comes back inside
# it has a new row of its own; one that does not reads as gone to every reader after it, and the next cleanup of that agent sweeps the stamped row (no task, no timer).
# Redis presence OFF only (what dev and prod run); with it on a lifespan end is cleaned at once as before. Kept at most half of `_SESSION_FRESH_TTL`.
_STAMP_MAX_SEC: float = 60.0  # the longest expiry a stamp may have: a stamped row's `connected_at` is then always older than `_SIBLING_LIFETIME_SEC`, which no real connection reaches (its cap is 3600 s)
_SIBLING_LIFETIME_SEC: float = _MAX_SSE_LIFETIME_SEC - _STAMP_MAX_SEC  # a row older than this is a stamped (expiring) row, not a live connection: it never counts as «another live session»


def _lifespan_end_grace_from_env(raw: "str | None") -> float:
    """The expiry in seconds from `AGENT_SSE_LIFESPAN_END_GRACE_SEC`: unset/empty → 20; `0` = none (a lifespan end is cleaned at once, as before); a value that is not a
    finite number ≥ 0 (a typo · `nan` · `inf` · a negative) falls back to 20 instead of failing the import of the whole router; a larger value is cut to `_STAMP_MAX_SEC`."""
    if raw is None or not raw.strip():
        return 20.0
    try:
        v = float(raw)
    except ValueError:
        return 20.0
    return min(v, _STAMP_MAX_SEC) if math.isfinite(v) and v >= 0 else 20.0


_LIFESPAN_END_GRACE_SEC: float = _lifespan_end_grace_from_env(os.getenv("AGENT_SSE_LIFESPAN_END_GRACE_SEC"))


async def _mark_agent_online(agent_id: uuid.UUID, session_id: uuid.UUID) -> None:
    """49fed0a1 AC1/AC2: SSE 연결 중 presence online 갱신.

    AgentGatewaySession.last_seen_at(연결 추적·멀티인스턴스 queryable) + 프로필 presence
    (last_seen_at/agent_status — team_members 뷰가 agent_project_profiles서 읽음)를 함께 NOW로 갱신.
    long-lived 스트림은 get_db 커넥션을 idle-hold 하면 안 되므로 독립 세션 사용. best-effort
    (presence 갱신 실패가 스트림을 끊지 않도록 예외 삼킴·로깅).
    """
    now = datetime.now(timezone.utc)
    try:
        async with async_session_factory() as db:
            await db.execute(
                update(AgentGatewaySession)
                .where(AgentGatewaySession.id == session_id)
                .values(last_seen_at=now)
            )
            from app.services.agent_anchor_sync import sync_agent_profile_presence
            await sync_agent_profile_presence(
                db, agent_id, last_seen_at=now, agent_status="online"
            )
            await db.commit()
    except Exception:
        logger.warning("presence online tick failed agent=%s", agent_id, exc_info=True)


async def _mark_agent_disconnected(
    agent_id: uuid.UUID, session_id: uuid.UUID, org_id: str | None = None,
    *, heartbeat_baseline: "datetime | None" = None, expire_in: "float | None" = None,
) -> None:
    """49fed0a1 AC2/AC3: SSE 연결 종료 cleanup — 연결-도출 offline 강등.

    이 세션 행 삭제 후, 같은 에이전트의 **다른 활성(last_seen TTL 이내) 세션**이 없으면 presence를
    offline로 강등. 같은 API Key의 멀티세션(멀티인스턴스 Cloud Run)은 한 presence 그룹이므로
    **마지막 연결이 끊길 때만** offline (AC2). last_seen_at=None → presence_status 즉시 offline
    (schema 단락). MCP heartbeat·재연결 시 online 복귀(self-heal). finally 호출이라 예외 비전파.

    story #2602 Fix②(wipe-race 억제): `heartbeat_baseline`(호출부가 자기 connect 시점을 넘김,
    미지정 시 기존 동작 그대로·회귀 없음)보다 **새 heartbeat 신호**가 있으면 강등을 skip한다 —
    내 연결이 끊기는 그 순간, 내가 시작한 뒤에 이 agent에게 heartbeat(PATCH /heartbeat) 또는
    다른 연결의 connect-time write(둘 다 agent_project_profiles.last_seen_at을 건드림, AC2
    무관하게 connect 시점엔 항상 씀 — 아래 참조)가 있었다는 뜻이라, 내 cleanup이 그보다 늦게
    도착한 stale order다(row-존재 체크만으론 못 잡는 TOCTOU — B의 세션 row insert가 아직 이
    쿼리 시야에 안 들어온 좁은 창).

    story #4834: `expire_in` (seconds) = a lifespan end. The session row is NOT deleted: it is stamped to expire in that many seconds (see
    `_LIFESPAN_END_GRACE_SEC`) and left out of «another live session exists». Everything else — the sweep of dead rows, the presence demotion when no other session is
    live — is as for a disconnect. Only with Redis presence OFF (the configuration dev and prod run): with it on, a lifespan end is cleaned at once exactly as before
    (no deployment runs that way today; its readers judge by the online key, which this does not touch)."""
    now = datetime.now(timezone.utc)
    from app.core.config import settings as _settings
    _ac2 = bool(_settings.presence_online_redis_enabled) and bool(_settings.redis_url)
    if expire_in is not None:
        expire_in = min(expire_in, _SESSION_FRESH_TTL / 2)  # the freshness window is made shorter by the stamp: an expiry longer than half of it would be cut short (SSE_HEARTBEAT_TIMEOUT can lower it)
    try:
        async with async_session_factory() as db:
            if _ac2:
                # #2120 AC2: 30s틱이 last_seen_at freshness를 안 만드므로 "잔여 활성 세션" 판정은 freshness가
                # 아니라 **세션-row 존재**로 한다(세션 단위 질문 → 세션 단위 신호). ⚠️is_online(per-member 키)은
                # 판정 주체가 될 수 없다 — 마지막 연결이 끊길 때 그 연결 자신의 직전 틱이 키를 방금 SET(EX90)해
                # is_online=True로 남아 "형제 live"로 오판하기 때문(⑤ 즉시offline 버그의 근본). 순서: 이 row를
                # 먼저 DELETE → 그 다음 다른 row 존재 확認. remaining=0(마지막)일 때만 강등+DEL키(아래 공통 블록).
                life_cutoff = now - timedelta(seconds=_MAX_SSE_LIFETIME_SEC)
                # 이 세션 + 확실히 죽은 좀비(연결수명 GLCB 3600s 초과 = 살아있을 수 없음) 정리.
                await db.execute(
                    delete(AgentGatewaySession).where(
                        (AgentGatewaySession.id == session_id)
                        | (
                            (AgentGatewaySession.agent_id == agent_id)
                            & (AgentGatewaySession.connected_at < life_cutoff)
                        )
                    )
                )
                # 잔여 = 이 세션 外 **수명 내 connect된 세션 row 존재**(freshness 아님·Redis 무의존). 없으면 마지막.
                remaining = (await db.execute(
                    select(AgentGatewaySession.id).where(
                        AgentGatewaySession.agent_id == agent_id,
                        AgentGatewaySession.id != session_id,
                        AgentGatewaySession.connected_at >= life_cutoff,
                    ).limit(1)
                )).scalar_one_or_none()
                # 보강(가속 신호·**강등 방향으로만**): Redis 정상인데 online 키가 없음 = 틱 도는 연결이 0 =
                # 남은 row 전부 좀비 → row 존재와 무관하게 즉시 강등(크래시 수렴을 3900s→~90s로 회복).
                # Redis 다운(None)=가속 안 함(row 존재 규칙만·fail-open 유지). 살아있는 연결은 is_online=True라
                # 절대 이 경로로 안 죽음(monotonic: 더 강등만·오강등 없음). ⑤는 remaining=None이라 이 값과 무관히 강등.
                from app.services import presence_online
                if await presence_online.is_online(agent_id) is False:
                    remaining = None

                # story #2602 Fix②: heartbeat_baseline보다 새 last_seen_at이 있으면(내가 시작한
                # 뒤 heartbeat 또는 다른 세션의 connect write가 있었다는 뜻) 강등을 skip한다 —
                # remaining을 "존재하는 것으로" 취급(위 accel과 반대 방향, 억제 전용 — 이미 None이
                # 아니면 원래도 강등 안 하니 이 축은 "강등하려던 상황을 되돌리는" 경우만 의미 있다).
                if remaining is None and heartbeat_baseline is not None:
                    from app.services.heartbeat_freshness import (
                        get_agent_last_heartbeat, incr_wipe_suppressed_counter,
                    )
                    _latest_hb = await get_agent_last_heartbeat(db, agent_id)
                    if _latest_hb is not None and _latest_hb > heartbeat_baseline:
                        remaining = session_id  # sentinel — "잔여 있음" 재사용(실제 row id 아님)
                        await incr_wipe_suppressed_counter()
            else:
                # 기존 freshness 경로(30s틱 유지·flag off·무회귀).
                fresh_cutoff = now - timedelta(seconds=_SESSION_FRESH_TTL)
                # (a row of this very session whose ticks stopped more than the window ago is `_dead` too: it is deleted, not stamped — readers had already stopped reading it
                # as live, and a stamp would bring it back to life for the expiry)
                _dead = (AgentGatewaySession.agent_id == agent_id) & (AgentGatewaySession.last_seen_at < fresh_cutoff)
                await db.execute(
                    delete(AgentGatewaySession).where(_dead if expire_in is not None else ((AgentGatewaySession.id == session_id) | _dead))
                )
                remaining = (await db.execute(
                    select(AgentGatewaySession.id).where(
                        AgentGatewaySession.agent_id == agent_id,
                        AgentGatewaySession.id != session_id,  # (story #4834: a stamped row of this very session is not «another» one)
                        AgentGatewaySession.connected_at >= now - timedelta(seconds=_SIBLING_LIFETIME_SEC),  # (…nor is the stamped row of an earlier session: it only waits to expire)
                        AgentGatewaySession.last_seen_at >= fresh_cutoff,
                    ).limit(1)
                )).scalar_one_or_none()
                if expire_in is not None:
                    # story #4834: stamp this session's row so that the freshness readers (`last_seen_at` within `_SESSION_FRESH_TTL`: agent_push_reach, agent_verify) stop reading it
                    # `expire_in` seconds from now; `connected_at` is set so far back that the row is never counted as «another live session» (`_SIBLING_LIFETIME_SEC`)
                    await db.execute(
                        update(AgentGatewaySession)
                        .where(AgentGatewaySession.id == session_id)
                        .values(
                            last_seen_at=now - timedelta(seconds=max(_SESSION_FRESH_TTL - expire_in, 0.0)),
                            connected_at=now - timedelta(seconds=max(_MAX_SSE_LIFETIME_SEC - expire_in, 0.0)),
                        )
                    )
            if remaining is None:
                from app.services.agent_anchor_sync import sync_agent_profile_presence
                await sync_agent_profile_presence(
                    db, agent_id, last_seen_at=None, agent_status="offline"
                )
                if _ac2:
                    # AC2: online 키 DEL(90s 잔존 방지·즉시 offline 규약 유지). flag off면 no-op.
                    from app.services import presence_online
                    await presence_online.clear_online(agent_id)
                # d5de8e08 안전망: 연결 완전 종료 → 이 에이전트의 chat working 신호도 즉시 정리
                # (offline 인데 "...typing" 잔존 방지·TTL backstop 기다리지 않음).
                from app.services import chat_presence
                _cleared_convs = await chat_presence.clear_member(str(agent_id))
            await db.commit()
            # R2(da9d1781): 마지막 연결 종료=offline 강등 시 presence + 영향받은 대화의 conversation.working
            # SSE 발행(FE 폴링 대체·best-effort). working 비운 대화에 push 안 하면 "...typing" 영구 stale(QA HIGH).
            if remaining is None and org_id:
                from app.services.presence_events import emit_conversation_working, emit_presence
                # the last connection ended: offline, and `clear_member` above cleared its working in every room
                await emit_presence(org_id, [{"member_id": str(agent_id), "presence_status": "offline", "working": False}])
                for _conv in _cleared_convs:
                    await emit_conversation_working(org_id, _conv)
    except Exception:
        logger.warning("presence disconnect cleanup failed agent=%s", agent_id, exc_info=True)

# E-INFRA S4: /agent/stream 전역 연결 cap (legacy /events/stream S20 미러).
# 무제한 agent stream 연결이 인스턴스 메모리/큐(=connection당 Queue maxsize=200)를 고갈시키는 것 방지.
# ⚠️ legacy /events/stream(_MAX_SSE_CONNECTIONS)과 **별도 카운터** — 두 엔드포인트는 클라이언트
#   특성(agent API key·장수명 dial-out vs 휴먼 브라우저 SSE)과 수명이 달라 독립 튜닝이 적절하고,
#   legacy /events/stream은 폐기 수순이라 카운터 통합 시 잘못된 상호 제약이 생긴다. → 분리 유지.
_MAX_AGENT_SSE_CONNECTIONS: int = int(os.getenv("MAX_AGENT_SSE_CONNECTIONS", "100"))
_agent_sse_connection_count: int = 0

# story #4509 AC1b — a receiver's own id (one desktop install · contract with the daemon, Mirko 10:35Z): not a key, only a name
# for «the same place reconnecting». The streams this instance holds per (agent, receiver), so a reconnect can hand over.
RECEIVER_ID_HEADER = "x-sprintable-receiver-id"
# story #4676 (UX-1 F4): a person's [여기서 받기] on the install that was refused — this connection takes the agent over from the other
# receivers (the daemon sends it on that one reconnect only); never on the daemon's own reconnects
RECEIVER_TAKEOVER_HEADER = "x-sprintable-receiver-takeover"
_RECEIVER_ID_RE = re.compile(r"^rcv_[A-Za-z0-9_-]{22}$")
_receiver_streams: dict[tuple[str, str], asyncio.Queue] = {}


# story #4676 (Kadir 10-14): the `by` of a `superseded` frame when ANOTHER install took the agent over with its header — the only one the
# daemon reads (it shows the displaced Mac a line instead of just ending). A same-receiver hand-over (4509) says nothing: `data: {}`.
SUPERSEDED_BY_OTHER_RECEIVER = "other_receiver"


def _signal_superseded(queue: asyncio.Queue, by: str | None = None) -> None:
    """Tell a handed-over stream to end — the wake path's #2530 shape: a full queue (a dead old stream piling up wakes — the very
    moment a hand-over is needed) drops its oldest signal to make room; if a racer refills it, this signal is given up (Qadir
    01a101bf T1: an uncaught QueueFull here was a 500 that kept the lease and the old queue registered)."""
    signal: dict = {"__superseded__": True}
    if by is not None:
        signal["by"] = by
    try:
        queue.put_nowait(signal)
    except asyncio.QueueFull:
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        try:
            queue.put_nowait(signal)
        except asyncio.QueueFull:
            pass

# E-INFRA S5: per-API-key(=agent) 동시 스트림 제한 (tier-aware, abuse/fair-use).
# 한 키가 무제한 스트림을 열어 메모리/큐를 독점하는 것 방지. per-key 카운트 = _agent_connections[agent_id] size.
# ⚠️ tier 출처: agent 키는 sk_live_(ApiKey 모델)라 dependencies/rate_limit._resolve_tier
#   (pk_live_/ProjectApiKey 전용)에 안 맞는다. agent의 올바른 tier 출처는 **org.plan**(free/team/pro)
#   이므로 그것으로 tier 해소(TIER_LIMITS 패턴·429+Retry-After 응답 shape 재사용).
_AGENT_STREAM_TIER_LIMITS: dict[str, int] = {
    "free": int(os.getenv("AGENT_STREAM_LIMIT_FREE", "3")),
    "team": int(os.getenv("AGENT_STREAM_LIMIT_TEAM", "15")),
    "pro": int(os.getenv("AGENT_STREAM_LIMIT_PRO", "30")),
}
_AGENT_STREAM_DEFAULT_LIMIT: int = int(os.getenv("AGENT_STREAM_LIMIT_DEFAULT", "3"))
_AGENT_STREAM_RETRY_AFTER: int = int(os.getenv("AGENT_STREAM_RETRY_AFTER", "5"))

# âââ wake_agent: commit í í ìë¦¼ ââââââââââââââââââââââââââââââââââââââââââââ

def wake_agent(agent_id: str, seq: int, _from_listener: bool = False) -> None:
    """ì ê· ì´ë²¤í¸ ì»¤ë° í ìì´ì í¸ SSE íì wake ì í¸ ì ì¡.

    ìì´ì í¸ë ì í¸ ìì  í recipient_seq > cursor ì¡°í (payload ë¯¸í¬í¨).
    _from_listener=True: pg_notify ì¬ë°í ê¸ì§.
    """
    payload = {"__wake__": True, "seq": seq}
    queues = _agent_connections.get(agent_id)
    if queues:
        # story #2530(2026-08-24, PO 판정) — 예전엔 QueueFull을 그 큐(연결)를
        # `_agent_connections`에서 통째로 제거하는 신호로 썼다: 스트림 자체는 안 끊긴 채
        # ("연결은 살아 보이는" 상태) 이 agent_id로 오는 모든 이후 wake_agent() 호출이
        # 이 연결을 dict에서 영원히 못 찾아 조용히 no-op — "연결은 살았는데 신호만 죽는"
        # 반쪽 상태가 코드로 가능했다(#2530 그라운딩에서 발견, 「선생님→에이전트 왕왕
        # 미도달」과 정합하는 실 후보로 격상). 처방: 큐를 ring-buffer로 다뤄 **가장
        # 오래된 항목을 버리고 자리를 만들어 이번 신호를 넣는다** — 연결을 절대 dict에서
        # 지우지 않는다. wake 신호는 "그 seq 하나"가 아니라 "재조회하라"는 트리거일
        # 뿐이라(recipient_seq 기반 전체 rescan, 이 함수 상단 docstring 참조) 오래된
        # 신호를 버려도 살아남은 신호가 여전히 전체 catch-up을 끌어낸다 — 연결이
        # dict에 남아있는 한 "연결이 살아있으면 신호도 언젠가 닿는다"가 코드로 보증된다.
        # story #2530(2026-08-24, PO 판정) — 예전엔 QueueFull을 그 큐(연결)를
        # `_agent_connections`에서 통째로 제거하는 신호로 썼다: 스트림 자체는 안 끊긴 채
        # ("연결은 살아 보이는" 상태) 이 agent_id로 오는 모든 이후 wake_agent() 호출이
        # 이 연결을 dict에서 영원히 못 찾아 조용히 no-op — "연결은 살았는데 신호만 죽는"
        # 반쪽 상태가 코드로 가능했다(#2530 그라운딩에서 발견, 「선생님→에이전트 왕왕
        # 미도달」과 정합하는 실 후보로 격상). 처방: 큐를 ring-buffer로 다뤄 **가장
        # 오래된 항목을 버리고 자리를 만들어 이번 신호를 넣는다** — 연결을 절대 dict에서
        # 지우지 않는다. wake 신호는 "그 seq 하나"가 아니라 "재조회하라"는 트리거일
        # 뿐이라(recipient_seq 기반 전체 rescan, 이 함수 상단 docstring 참조) 오래된
        # 신호를 버려도 살아남은 신호가 여전히 전체 catch-up을 끌어낸다 — 연결이
        # dict에 남아있는 한 "연결이 살아있으면 신호도 언젠가 닿는다"가 코드로 보증된다.
        for q in list(queues):
            try:
                q.put_nowait(payload)
            except asyncio.QueueFull:
                logger.warning(
                    "wake_agent: queue full(maxsize=%d) for agent=%s — dropping oldest "
                    "pending signal to make room (connection kept registered, not discarded)",
                    q.maxsize, agent_id,
                )
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                try:
                    q.put_nowait(payload)
                except asyncio.QueueFull:
                    # 극단적 경합(드롭 직후 다른 태스크가 그 자리를 먼저 채움) — 이번
                    # put만 포기한다(무한 재시도 금지). 연결은 여전히 dict에 남아 다음
                    # wake_agent() 호출이 다시 시도할 것 — "연결 자체가 사라지지 않는다"는
                    # 불변식만 지키면 충분하다(개별 신호 1건의 일시 유실은 안전, 위 근거).
                    pass
    if not _from_listener:
        from app.services.pg_pubsub import fire_and_forget
        from app.core.config import settings as _settings
        if _settings.fanout_wake_redis_enabled:
            # #2122: wake 를 Redis 백플레인에(event_broker.publish → pg_notify + Redis dual-publish 동시).
            # ⭐__wake__ 마커를 **data 에** 실어야 타노드 브리지(_push_to_agent 는 data 만 큐잉·event_type 무시)가
            #   보존 → 타노드 consumer 가 signal.get("__wake__") 감지 → DB 재조회. (기존 {"seq":seq} 는 마커가
            #   event_type 에만 있어 크로스노드서 유실 → wake 아닌 "message"로 오인 = 크로스노드 wake 파손의 근본.)
            from app.services.event_broker import event_broker
            fire_and_forget(
                event_broker.publish("agent", agent_id, "__wake__", {"__wake__": True, "seq": seq})
            )
        else:
            # 기존 경로(flag off) — prod 커넥션 누수 근본fix(2026-07-08)와 동형(fire_and_forget 참조 보관).
            # story 4786: the marker goes in `data` here too. The receiving instance's listener (`pg_pubsub._dispatch_received`) hands only `data` to
            # `_push_to_agent` and ignores the event type, so a bare `{"seq": seq}` reached the other instance's stream as a plain event, not a wake: the
            # agent's catch-up rescan (`signal.get("__wake__")` in the stream loop) never ran and its desktop stream missed the event until it reconnected.
            from app.services.pg_pubsub import pg_notify
            fire_and_forget(pg_notify("agent", agent_id, "__wake__", {"__wake__": True, "seq": seq}))



async def _fetch_events(
    session: AsyncSession,
    agent_id: uuid.UUID,
    after_seq: int,
    limit: int,
    org_id: uuid.UUID,
    types: "frozenset[str] | None" = None,
) -> list:
    """recipient_seq > after_seqì¸ visible ì´ë²¤í¸ ë°í (raw rows).

    ì ë ¬: recipient_seq ASC. per-recipient dense â gap-free.
    gap-free ë³´ì¥ì acked_seq ì¬ì¤ìº(caller)ì´ ë´ë¹; ì´ í¨ìë ë¨ì ì¡°í.
    """
    # d0bca260: conversation_title — joined only when payload.conversation_id is uuid-shaped (non-conversation events get NULL;
    # the 36-char uuid pattern guard keeps the ::uuid cast from erroring). d0bca260 AC3: sender_name — events.sender_id is a
    # team_members FK. Asked per row, not joined: joined, the UNION view unfolded every organization's lines whenever there was a row
    # (27–46 ms alone, ~300 ms under load, on every delivery), and a person in two projects (two view lines) repeated the event.
    # story #4497 (Qadir 01a0fc4a · PO 11:29Z): the agent's own org only — an event another org made with this agent as its
    # recipient (a write path that let it through) never reaches it. No event kind legitimately crosses orgs (events.org_id NOT
    # NULL · agent grants same-org · A2A org-scoped · verify in the agent's org). The skipped rows leave gaps in recipient_seq:
    # readers resume from the highest seq they got (no wait for seq+1).
    # story 4788: a connection that acts on a few event types only (declared, or the legacy plugin) is sent those; the cursor is untouched, so another connection of the agent still gets the rest
    type_filter = "AND e.event_type IN :types" if types else ""
    stmt = text("""
            SELECT
                e.id::text            AS event_id,
                e.event_type,
                e.recipient_seq,
                e.source_entity_type,
                e.source_entity_id::text AS source_entity_id,
                e.sender_id::text     AS sender_id,
                e.recipient_id::text  AS recipient_id,
                e.payload,
                e.created_at,
                e.project_id::text    AS project_id,
                e.org_id::text        AS org_id,
                c.title               AS conversation_title,
                (SELECT tm.name FROM team_members tm WHERE tm.id = e.sender_id LIMIT 1) AS sender_name
            FROM events e
            LEFT JOIN conversations c
                ON e.payload->>'conversation_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
               AND c.id = (e.payload->>'conversation_id')::uuid
            WHERE e.recipient_id = CAST(:agent_id AS uuid)
              AND e.org_id = CAST(:org_id AS uuid)
              AND e.recipient_seq > :after_seq
              """ + type_filter + """
            ORDER BY e.recipient_seq ASC
            LIMIT :limit
        """)
    params: dict = {"agent_id": str(agent_id), "org_id": str(org_id), "after_seq": after_seq, "limit": limit}
    if types:
        stmt = stmt.bindparams(bindparam("types", expanding=True))
        params["types"] = sorted(types)
    rows = await session.execute(stmt, params)
    return rows.fetchall()


def _row_to_payload(row: object, payload: "dict | None" = None) -> dict:  # story #4870: `payload`, when given, replaces the stored one (a room's words withheld from an agent that may not read the room now)
    """_fetch_events row â SSE payload dict."""
    _payload = payload if payload is not None else (json.loads(row.payload)  # type: ignore[attr-defined]
               if isinstance(row.payload, str) else row.payload)
    return {
        "event_id": row.event_id,  # type: ignore[attr-defined]
        "event_type": row.event_type,  # type: ignore[attr-defined]
        "recipient_seq": row.recipient_seq,  # type: ignore[attr-defined]
        "source": {
            "type": row.source_entity_type,  # type: ignore[attr-defined]
            "id": row.source_entity_id,  # type: ignore[attr-defined]
        },
        "sender_id": row.sender_id,  # type: ignore[attr-defined]
        "payload": _payload,
        # E-EVENT-INJECT S1: content를 SSE top-level로 노출 → connector 드롭 방지.
        "content": (_payload or {}).get("content"),
        "created_at": row.created_at.isoformat(),  # type: ignore[attr-defined]
        # d0bca260: BYOA 어댑터 컨텍스트 — project_id·org_id·conversation_title top-level(additive).
        # Event는 project_id·org_id 보유(미직렬화였음)·title은 conversations join. BYOA 온보딩 매끄러움.
        "project_id": getattr(row, "project_id", None),
        "org_id": getattr(row, "org_id", None),
        "conversation_title": getattr(row, "conversation_title", None),
        "sender_name": getattr(row, "sender_name", None),
        # E-ACTIVATION S1: typed-activation top-level 노출(wake-rescan 경로도 direct-push와 동형).
        # audience/message_kind/expects_response 는 저장된 event payload(_msg_payload) 안에서 온다.
        "audience": (_payload or {}).get("audience"),
        "message_kind": (_payload or {}).get("message_kind"),
        "expects_response": (_payload or {}).get("expects_response"),
        "recipient_id": getattr(row, "recipient_id", None),
    }


def _stored_event_of_row(row: object) -> "StoredEvent":
    """story #4870 — a `_fetch_events` row as the room-read gate sees a stored copy (the key is the row's event id; the payload may come back as text)."""
    _p = json.loads(row.payload) if isinstance(row.payload, str) else row.payload  # type: ignore[attr-defined]
    return StoredEvent(
        key=row.event_id,  # type: ignore[attr-defined]
        event_type=row.event_type,  # type: ignore[attr-defined]
        source_entity_type=row.source_entity_type,  # type: ignore[attr-defined]
        source_entity_id=row.source_entity_id,  # type: ignore[attr-defined]
        payload=_p,
        recipient_id=row.recipient_id,  # type: ignore[attr-defined]
    )


async def _sender_orgs_for_rows(db: AsyncSession, rows: list) -> dict[str, str | None]:
    """story 4649 — the senders' orgs for one backfill batch of stream rows: ONE lookup for the whole batch (not per row).
    Keys are sender ids as text; the value is the sender's own org as a UUID text, or None (orphan · sentinel · not a UUID)."""
    ids = {uuid.UUID(str(r.sender_id)) for r in rows if r.sender_id is not None}
    if not ids:
        return {}
    members = await lookup_members_by_ids(ids, db)
    return {str(mid): _uuid_text_or_none(getattr(m, "org_id", None)) for mid, m in members.items()}


async def _sender_org_of(sender_id: object) -> str | None:
    """story 4649 — one sender's org for a frame of the direct push (its signal carries no org): the same lookup, that frame only."""
    try:
        sid = uuid.UUID(str(sender_id))
    except (ValueError, TypeError, AttributeError):
        return None
    async with async_session_factory() as db:
        members = await lookup_members_by_ids({sid}, db)
    return _uuid_text_or_none(getattr(members.get(sid), "org_id", None))


# âââ backward compat: êµ¬ _push_to_agent í¸í ëí¼ ââââââââââââââââââââââââââââ

def _push_to_agent_v2(member_id: str, payload: dict, _from_listener: bool = False) -> bool:
    """êµ¬ _push_to_agent í¸ì¶ë¶ í¸í â gateway_seq ìì¼ë©´ wake_agentë¡ ìì."""
    seq = payload.get("recipient_seq") or payload.get("gateway_seq")
    if seq is not None:
        wake_agent(member_id, int(seq), _from_listener=_from_listener)
        return True
    # gateway_seq ìë ê²½ì°(ë ê±°ì ê²½ë¡): ê¸°ì¡´ í ì§ì  push fallback
    from app.routers.events import _push_to_agent as _legacy_push
    return _legacy_push(member_id, payload, _from_listener=_from_listener)


# âââ GET /api/v2/agent/stream âââââââââââââââââââââââââââââââââââââââââââââââââ

# PO 14:35Z ② — before a batch goes out, recheck when the last check is at least this old: after a disconnect the tail is about
# this long and nothing queued in the meantime pours out (at most one DB read per stream per this many seconds)
_ACCESS_RECHECK_BEFORE_BATCH_SEC: float = 5.0


def _access_revoked_frame(reason: str) -> str:
    return f"event: access_revoked\ndata: {json.dumps({'reason': reason})}\n\n"


# story #4605 (PO 21:03Z (가)): one event frame's data is bounded here — the one place every row and push leaves through. The desktop
# daemon ends its connection on a frame past 1 MiB (story 4550 · its SSE_FRAME_MAX_CHARS) and skips that event; a chat message is
# capped on write (128 KiB) but a dispatch carries a whole doc · story description, an event payload or an `event_context` any
# caller sends has no bound of its own. Half the daemon's limit leaves room for the envelope. Written without \u-escapes (Hangul
# 3 bytes, not 6 · an emoji 4, not 12).
AGENT_FRAME_MAX_BYTES = 512 * 1024
# a string kept whole in a cut frame — longer ones are cut to this and marked
_FRAME_STR_KEEP_BYTES = 8 * 1024
FRAME_CUT_NOTE = " … [truncated — read the full text through the API]"


def _cut_strings(value: object) -> object:
    if isinstance(value, str):
        raw = value.encode("utf-8")
        if len(raw) <= _FRAME_STR_KEEP_BYTES:
            return value
        return raw[:_FRAME_STR_KEEP_BYTES].decode("utf-8", errors="ignore") + FRAME_CUT_NOTE
    if isinstance(value, dict):
        return {k: _cut_strings(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_cut_strings(v) for v in value]
    return value


def _dumps(o: object) -> tuple[str, int]:
    """JSON without \\u-escapes and its UTF-8 size — a lone surrogate (never storable, only in a pushed dict) keeps the escaped form"""
    s = json.dumps(o, ensure_ascii=False)
    try:
        return s, len(s.encode("utf-8"))
    except UnicodeEncodeError:
        s = json.dumps(o)
        return s, len(s)


def _frame_data(data: dict) -> str:
    """the frame's `data:` — whole when it fits; else every long string cut (`truncated: true` · the full text stays readable through
    the API by its ids); else, when even that does not fit (a huge list or dict of short strings), the frame's own short fields only."""
    whole, size = _dumps(data)
    if size <= AGENT_FRAME_MAX_BYTES:
        return whole
    cut, size = _dumps({**_cut_strings(data), "truncated": True})  # type: ignore[dict-item]
    if size <= AGENT_FRAME_MAX_BYTES:
        return cut
    short = {k: v for k, v in data.items() if v is None or isinstance(v, (bool, int, float)) or (isinstance(v, str) and len(v) <= 256)}
    return _dumps({**short, "truncated": True})[0]


async def _stream_access_revoked(api_key_id: object, agent_id: uuid.UUID) -> str | None:
    """story #4434 (Qadir 4847 ④ · PO) — is this open stream still allowed? The key and the agent are checked when the stream
    connects; a desktop setup disconnected afterwards (keys revoked · its agents stopped) must also end a stream that is already
    open, or the device keeps receiving task content the dialog says it no longer gets. Checked on the heartbeat tick, in a
    short session of its own (never the stream's). None = still allowed; otherwise the reason. Fails closed (PO 14:15Z): a
    missing or malformed key id is «key_revoked» — never «skip the key check» (a future auth path that carries no id must
    not slip through quietly). Real agent keys always carry a UUID (dependencies/auth.py)."""
    try:
        key_uuid = uuid.UUID(str(api_key_id))
    except (TypeError, ValueError):
        return "key_revoked"
    try:
        return await _stream_access_revoked_db(key_uuid, agent_id)
    except (SQLAlchemyError, TimeoutError):
        # PO 14:35Z ① — the recheck must not add a new way to drop streams: a DB error or a DB timeout skips this check (one log
        # line) and the next one runs as usual. While the DB errors, the stream's own reads (_fetch_events) fail the same way
        # anyway. Only those (PO 15:06Z): any other error is a bug in the check itself and must not leave every stream
        # quietly open — it propagates.
        logger.warning("agent stream access recheck failed agent_id=%s — skipped this time", agent_id, exc_info=True)
        return None


async def _stream_access_revoked_db(key_uuid: uuid.UUID, agent_id: uuid.UUID) -> str | None:
    # story #4565: the one check every long-lived connection uses (services/stream_access.py) — the key, then the active agent
    from app.services.stream_access import key_access_revoked_db

    return await key_access_revoked_db(key_uuid, agent_id, agent_only=True)


def client_kind_of(headers) -> str | None:
    """story 5046 (C13): the client's own word about what it is — `host` ONLY for exactly that word in `X-Sprintable-Client` (anything else, other case, padding, a list, empty, missing → None).
    Not a login: it only decides which working agents the web draws the «지금 / 끝나고 이어서» choice for (`host_run`)."""
    return "host" if headers.get("x-sprintable-client") == "host" else None


@router.get("/stream")
async def agent_stream(
    request: Request,
    # P0(#abaf6279 íì): SSE long-lived ìì²­ì´ get_db ì¸ìì ì ì íë©´ API key í´ì
    # team_members ì¿¼ë¦¬ ì»¤ë¥ìì´ idle-in-transaction ìì¡´ → ë¹ì ì  streaming ë³í ì¬ì©.
    auth: AuthContext = Depends(get_current_user_streaming),
) -> StreamingResponse:
    """gateway_seq ê¸°ë° SSE ì¤í¸ë¦¼ (APIí¤ ì ì©).

    Last-Event-ID í¤ë = ë§ì§ë§ ìì  gateway_seq.
    start_seq = max(DB acked_seq, Last-Event-ID).
    """
    is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
    if not is_api_key:
        raise HTTPException(status_code=403, detail="API key required for agent stream")

    agent_id = uuid.UUID(auth.user_id)
    _client_kind = client_kind_of(request.headers)  # story 5046 (C13)

    # agent_id ê²ì¦
    async with async_session_factory() as db:
        # team_members 는 projection VIEW — 멀티프로젝트 grant 면 같은 agent_id 가 N 행이라
        # 무필터 scalar_one_or_none 은 멀티프로젝트 agent 접속 시 MultipleResultsFound 로 stream 연결을
        # 막는다. 아래선 .org_id(동형)만 쓰므로 .limit(1) 로 안전(아무 projection 행 OK).
        tm = (await db.execute(
            select(TeamMember).where(
                TeamMember.id == agent_id, TeamMember.type == "agent",
                TeamMember.is_active.is_(True),  # deactivated agent 는 stream 연결 비도달(정합)
            ).limit(1)
        )).scalar_one_or_none()
        if tm is None:
            raise HTTPException(status_code=404, detail="Agent not found")

        # E-INFRA S5: tier(=org.plan) 해소 — per-key 동시 스트림 cap 산정용 (free<paid)
        org_plan = (await db.execute(
            select(Organization.plan).where(Organization.id == tm.org_id)
        )).scalar_one_or_none() or "free"
        org_id_str = str(tm.org_id)  # R2: presence SSE 발행용(generate 클로저 캡처).

        # story #4676 (UX-1 F4): a key a desktop setup made (`ApiKey.desktop_setup_id`) is received in ONE place — read here, decided
        # below with the receiver header. A hand-made key (no setup) keeps the plan's count. A key id that is not a UUID is not a
        # setup key (the recheck on the heartbeat fails it closed on its own — 4434).
        _key_id_claim = auth.claims.get("app_metadata", {}).get("api_key_id")
        try:
            _setup_key = (await db.execute(
                select(ApiKey.desktop_setup_id).where(ApiKey.id == uuid.UUID(str(_key_id_claim)))
            )).scalar_one_or_none() is not None
        except (TypeError, ValueError):
            _setup_key = False

        # acked_seq DB ì¡°í
        cursor = (await db.execute(
            select(AgentEventCursor).where(AgentEventCursor.agent_id == agent_id)
        )).scalar_one_or_none()
        acked_seq: int = cursor.acked_seq if cursor else 0

        # ì¸ì ë±ë¡
        # 49fed0a1: 세션 등록 + presence online은 cap 체크 통과 후 generate() 내부에서 수행
        # (거부된 429/503 연결이 세션 행/presence를 남기지 않도록 — setup/teardown을 스트림 lifecycle에 대칭).

    # Last-Event-ID í¤ë íì± (gateway_seq)
    last_event_id_hdr = request.headers.get("Last-Event-ID") or request.headers.get("last-event-id")
    header_seq: int = 0
    if last_event_id_hdr:
        try:
            header_seq = int(last_event_id_hdr)
        except (ValueError, TypeError):
            # story #2143(2026-07-23): used to be a silent `pass`. A malformed (non-integer)
            # Last-Event-ID means either a client bug or the id-fabrication bug this story
            # fixes elsewhere in this file — surfacing it makes future recurrences visible
            # instead of silently degrading every such reconnect to a full-history replay.
            logger.warning(
                "agent_stream: non-integer Last-Event-ID %r from agent=%s — falling back to "
                "header_seq=0 (start_seq will use DB acked_seq only)",
                last_event_id_hdr, agent_id,
            )

    start_seq = max(acked_seq, header_seq)
    agent_id_str = str(agent_id)
    # story 4788 (INFRA-DIET ③): what this connection is sent — the types it declares (or, for the legacy Claude Code plugin, the allow-list it has always acted on); everything else as before
    from app.services.agent_stream_accept import accepted_event_types
    _accept_types, _accept_mode = accepted_event_types(request.headers)
    # story 4788 (INFRA-DIET ③ · root): a client that never acks some events (the plugin drops what it does not act on before acking) was sent the whole tail again on every reconnect. An event that the last few
    # replays of this kind of connection (this agent · this key · the same declaration) all sent — each to a connection that was still there afterwards — is not replayed again; a newer event always is, and the
    # agent's cursor is never written. No Redis · no key · `AGENT_STREAM_REPLAY_ATTEMPTS=0`: nothing is skipped.
    from app.services import agent_stream_replay_floor as _replay_floor
    _replay_key_id = auth.claims.get("app_metadata", {}).get("api_key_id")
    _replay_skip = await _replay_floor.floor(agent_id, _replay_key_id, _accept_types)
    _start_before_floor = start_seq
    start_seq = max(start_seq, _replay_skip)

    # E-INFRA S5: per-key(agent) 동시 스트림 제한 (tier-aware) — 초과 시 429 + Retry-After.
    # per-key 카운트 = _agent_connections[agent_id] (현재 동시 스트림 수). 새 연결은 아직 미등록 상태이므로
    # >= limit 이면 이번 연결이 (limit+1)번째 → 거부. global cap(503)보다 먼저 검사(키 단위 quota가 우선 신호).
    _per_key_limit = _AGENT_STREAM_TIER_LIMITS.get(org_plan, _AGENT_STREAM_DEFAULT_LIMIT)
    # #2121: per-key lease(Redis 공유·TTL 자가회수) 주경로·Redis 불가 시 in-process(_agent_connections len) 폴백.
    from app.services import sse_lease
    _lease_conn_id = str(uuid.uuid4())
    # story #4509 AC1b — a receiver (one desktop install) names itself; its reconnect takes back its own slot instead of a 429
    # read as «another place is receiving» (the old connection's lease outlives a fast reconnect or a daemon restart by up to
    # the lease TTL). Without the header: a connection id, as before. The slot is the receiver's (`rcv:<id>`) for this agent.
    _receiver_id = request.headers.get(RECEIVER_ID_HEADER)
    if _receiver_id is not None and not _RECEIVER_ID_RE.match(_receiver_id):
        raise HTTPException(status_code=422, detail={"code": "invalid_receiver_id", "message": "X-Sprintable-Receiver-Id must be rcv_ and 22 base64url characters"})
    _pk_member = f"rcv:{_receiver_id}" if _receiver_id else _lease_conn_id
    _superseded_queue = _receiver_streams.get((agent_id_str, _receiver_id)) if _receiver_id else None
    # story #4676 (UX-1 F4): a setup key = one receiver. Any other live member of this agent's lease — another install (`rcv:…`) or a
    # connection without the header (an old app) — means another place receives: 409 `another_receiver` (not the plan's 429, which
    # is a count). The same receiver's reconnect hands over as before (4509). A connection without the header follows the same rule:
    # alone it receives (an old app on a lone Mac is not cut), beside another it is refused. A hand-made key: the plan limit, as before.
    # `X-Sprintable-Receiver-Takeover: 1` (a person's [여기서 받기] only) ends the others instead: on this instance now (superseded), on
    # another instance at its next heartbeat (sse_lease.taken_by); their lease members go, so this connection's acquire passes.
    _took_over = False
    _open_here = _agent_connections.get(agent_id_str, ())
    if _setup_key:
        _scope = f"perkey:{agent_id_str}"
        _redis_members = await sse_lease.members(_scope)
        _local_others = [q for q in _open_here if q is not _superseded_queue]
        _other_members = [m for m in _redis_members if m != _pk_member] if _redis_members is not None else [f"queue:{id(q)}" for q in _local_others]
        if _other_members:
            if request.headers.get(RECEIVER_TAKEOVER_HEADER) == "1":
                for q in list(_local_others):
                    _agent_connections.get(agent_id_str, set()).discard(q)
                    for k in [k for k, v in _receiver_streams.items() if v is q]:
                        _receiver_streams.pop(k, None)
                    _signal_superseded(q, SUPERSEDED_BY_OTHER_RECEIVER)
                if _redis_members is not None:
                    for m in _other_members:
                        await sse_lease.release(_scope, m)
                    await sse_lease.mark_taken(_scope, _pk_member)
                _took_over = True
                logger.info("agent_stream takeover agent=%s to=%s from=%d", agent_id_str, _pk_member, len(_other_members))
            else:
                _retry_after = _AGENT_STREAM_RETRY_AFTER
                _earliest = await sse_lease.earliest_expiry(_scope)
                if _earliest is not None:
                    _retry_after = max(1, round(_earliest - time.time()))
                logger.info("agent_stream another_receiver agent=%s mine=%s others=%d", agent_id_str, _pk_member, len(_other_members))
                raise HTTPException(
                    status_code=409,
                    detail={"code": "another_receiver", "message": "another install is receiving this agent's work", "retry_after": _retry_after},
                    headers={"Retry-After": str(_retry_after)},
                )
    # story 4791 (codex HIGH): the one-receiver check above READS the members and this acquire is a separate step — two instances can both read an empty scope and
    # both pass a plan-sized limit. A setup key is ONE receiver, so the atomic acquire itself takes limit 1 (its own member passes, any other loses); the loser is the
    # same 409 as above. A hand-made key keeps the plan's count.
    _acquire_limit = 1 if _setup_key else _per_key_limit
    _pk_lease = await sse_lease.acquire(f"perkey:{agent_id_str}", _acquire_limit, _pk_member)
    # story #2602: `_agent_connections`는 defaultdict(set) — `[...]` 서브스크립트는 키가 없으면
    # 빈 set을 **만들면서** 반환한다. 이 줄은 판정(길이 체크)일 뿐인데 거부(429)로 끝나는 요청도
    # 매번 agent_id 하나를 이 dict에 영구 등록해버렸다("거부가 자원을 만드는" 결함 — len에는
    # 무해(빈 set)지만 한 번이라도 한도초과 조회를 겪은 모든 agent_id가 dict key로 영구 잔류).
    # `.get(..., ())` 로 조회를 read-only로 고정 — 존재하는 키만 세션 등록 시 만들어진다(L471).
    _open_here = _agent_connections.get(agent_id_str, ())
    if _pk_lease is False or (
        # the same receiver's earlier stream on this instance is about to be handed over — it does not count against it
        _pk_lease is None and len(_open_here) - (1 if _superseded_queue in _open_here else 0) >= _per_key_limit
    ):
        # story #2582: flat _AGENT_STREAM_RETRY_AFTER(기본 5s)는 orphan lease(비정상 종료 —
        # kill -9 등으로 finally/release가 안 돈 연결)의 실제 자가회수 시한(sse_lease._TTL_SEC,
        # 기본 90s)과 무관하다 — 그 5s를 믿고 재시도하는 클라는 실제 해소보다 훨씬 일찍·
        # 반복적으로(최대 18회) 429를 다시 맞는다("같은 키 재접속 lockout"으로 체감되는 근본
        # 원인). Redis lease 경로에선 그 scope의 가장 이른 만료시각을 실측해 정확한 대기시간을
        # 알려준다 — in-process 폴백(Redis 불가)엔 만료시각 개념이 없어 flat default 유지.
        _retry_after = _AGENT_STREAM_RETRY_AFTER
        _earliest = await sse_lease.earliest_expiry(f"perkey:{agent_id_str}")
        if _earliest is not None:
            _retry_after = max(1, round(_earliest - time.time()))
        if _setup_key and _pk_lease is False:  # lost the race for the one place to another receiver that connected at the same moment
            logger.info("agent_stream another_receiver (acquire) agent=%s mine=%s", agent_id_str, _pk_member)
            raise HTTPException(
                status_code=409,
                detail={"code": "another_receiver", "message": "another install is receiving this agent's work", "retry_after": _retry_after},
                headers={"Retry-After": str(_retry_after)},
            )
        raise HTTPException(
            status_code=429,
            detail={
                "code": "AGENT_STREAM_LIMITED",
                "message": f"Concurrent agent stream limit ({_per_key_limit}) reached for this key",
                "retry_after": _retry_after,
            },
            headers={"Retry-After": str(_retry_after)},
        )

    # E-INFRA S4/#2121: 전역 agent stream 연결 cap — 503. Redis lease 주경로·Redis 불가 시 in-process 폴백.
    # 증가 직후 진입하는 generate()의 finally에서 반드시 decrement (disconnect/GeneratorExit 누수 방지).
    global _agent_sse_connection_count
    _gl_lease = await sse_lease.acquire("agent_global", _MAX_AGENT_SSE_CONNECTIONS, _lease_conn_id)
    if _gl_lease is False or (
        _gl_lease is None and _agent_sse_connection_count >= _MAX_AGENT_SSE_CONNECTIONS
    ):
        # 전역 초과로 거부 → 이미 획득한 per-key lease 롤백(누수 방지·미획득이면 no-op).
        if not _receiver_id:  # a receiver's slot may still be its earlier stream's (not handed over yet) — the TTL frees it
            await sse_lease.release(f"perkey:{agent_id_str}", _lease_conn_id)
        raise HTTPException(status_code=503, detail="Agent stream connection limit reached")
    _agent_sse_connection_count += 1  # in-process shadow(Redis 다운 시 폴백용 유지)

    queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=200)
    if _superseded_queue is not None:
        # handed over only now — both limits passed, so a refused reconnect never ends the stream it would replace
        _agent_connections.get(agent_id_str, set()).discard(_superseded_queue)
        _signal_superseded(_superseded_queue)
    _agent_connections[agent_id_str].add(queue)
    if _receiver_id:
        _receiver_streams[(agent_id_str, _receiver_id)] = queue

    # story #2128: 연결 시작 시점에 이미 종료 예정 시각을 갖고 태어난다(#2161과 동일 원리).
    # monotonic — 벽시계 조정에 영향 안 받음.
    def _owns_receiver_slot() -> bool:
        return not _receiver_id or _receiver_streams.get((agent_id_str, _receiver_id)) is queue

    _lifespan_deadline = time.monotonic() + _AGENT_SSE_LIFESPAN_SEC + random.uniform(0, _AGENT_SSE_LIFESPAN_JITTER_SEC)

    async def generate():
        """gap-free ordered-at-least-once SSE ì¤í¸ë¦¼.

        ì»¤ì ì ëµ: acked_seq(durable) ì¬ì¤ìº.
        - ë§¤ wakeë§ë¤ `gateway_seq > acked_seq` DB ì¬ì¤ìº â ë¦ê² ì»¤ë°ë ë®ì seqë ë°ëì ì¡í.
        - wake_floor: ì´ë² wake ë´ yieldí ìµë seq (ê°ì wake ì ì¤ë³µ ë°©ì§ì©).
        - acked_seqë í´ë¼ì´ì¸í¸ POST /ack ë¡ë§ ì ì§ â ìë²ê° ìë ì ì§ ì í¨.
        - í´ë¼ì´ì¸í¸ë seq ê¸°ë° dedup(ê°ì seq ë ë² ë°ìë í ë² ì²ë¦¬) íì.
        """
        session_id = uuid.uuid4()
        _presence_wired = False
        _lifespan_ended = False  # story #4834: the stream ends because its lifespan ran out (see _LIFESPAN_END_GRACE_SEC)
        _replay_done_at: float | None = None  # story 4788: when this connection's replay finished (None: it did not)
        try:
            # 49fed0a1 AC1: cap 통과 후 세션 등록 + presence online. SSE dial-out 에이전트는 MCP
            # heartbeat를 호출하지 않아 이 배선이 없으면 붙어 일해도 offline(거짓)이었다. 독립 세션 사용
            # (long-lived 스트림이 get_db 커넥션을 idle-hold 하지 않도록).
            async with async_session_factory() as _pdb:
                _pdb.add(AgentGatewaySession(
                    id=session_id,
                    agent_id=agent_id,
                    connected_at=datetime.now(timezone.utc),
                    last_seen_at=datetime.now(timezone.utc),
                    client_kind=_client_kind,  # story 5046 (C13): the client's own word — display only (host_run)
                ))
                from app.services.agent_anchor_sync import sync_agent_profile_presence
                await sync_agent_profile_presence(
                    _pdb, agent_id, last_seen_at=datetime.now(timezone.utc), agent_status="online"
                )
                # OB-4b seam(stream_connected): V2 /agent/stream 연결 establish 1회(presence online과 동일
                # tx). begin_nested 격리·non-blocking·fail-silent — savepoint라 emit 실패가 presence/세션
                # write를 poison 안 함(단일경로·presence 무회귀). funnel mcp_reachable 직전 reachability.
                # spec-2377 §3/§6 fix(2026-08-05, story #2466 별건): 이 리터럴 "claude-code"가
                # 실제 연결 런타임과 무관하게 항상 찍혀 퍼널 raw 이 그 에이전트의 진짜 runtime_type
                # 을 반영 못 했다 — tm(위에서 이미 로드된 TeamMember, 추가 쿼리 0)의 실제
                # runtime_type을 쓴다. 이 엔드포인트 자체는 stdio 전용(AGENT_GATEWAY_V2 브리지가
                # sse_bridge.py=stdio만 구동) — transport="stdio"는 하드코딩이 아니라 이 경로의
                # 실제 불변 사실(무회귀).
                from app.services.onboarding_funnel import emit_onboarding_event
                await emit_onboarding_event(
                    _pdb, "stream_connected", agent_id=agent_id,
                    org_id=uuid.UUID(org_id_str), session_id=session_id,
                    runtime=tm.runtime_type or DEFAULT_RUNTIME, transport="stdio",
                )
                # story #2467 respec — 연결 즉시 자동 verify 라운드트립 기동(사람의 "Run test"
                # 클릭 불요 — 커넥터의 "10초 내 살아있음 신호" 의무는 이 라운드트립의 ack로
                # 충족된다, sse_bridge.py 의 자동 ack 재사용·발명 0). 이미 verified 인 재연결은
                # 재트리거 안 함(매 재접속마다 이벤트 스팸 방지).
                from app.services.agent_verify import get_verification_state, lock_connection_test_decision, start_verification
                # story #4594 (Qadir · QA on 4975): the read just below and the write after it are ONE decision — a second
                # connect of the same agent at the same moment waits here until this one has committed, then reads what it
                # wrote (before: both read «none waiting», both started a test). Released with the commit below.
                await lock_connection_test_decision(_pdb, agent_id)
                _prior_verify = await get_verification_state(_pdb, agent_id, org_id=uuid.UUID(org_id_str), transport="stdio")
                # story #4582 (Damrong · 6,389 rows): at most ONE connection test waits — an agent whose last test is not acked yet
                # gets no new one on a reconnect. Before, every connect of a never-verified agent added one (the stream reconnects
                # every ~5 min · a receiver that drops this kind without an ack never moves its cursor past it), so an agent with no
                # other traffic piled up a test per reconnect for weeks. The person's [확인] button (POST verify-connection) is
                # unchanged — it still starts a fresh one on purpose.
                _test_waiting = _prior_verify["verify_seq"] is not None and not _prior_verify["verified"]
                _newly_started = not _prior_verify["verified"] and not _test_waiting
                if _newly_started:
                    await start_verification(
                        _pdb, agent_id=agent_id, org_id=tm.org_id, project_id=tm.project_id,
                    )
                await _pdb.commit()
            _presence_wired = True
            if _newly_started:
                # AC2: mcp_reachable 신호 — commit 성공 후에만(쓰기 실패 시 헛신호 방지).
                from app.services.agent_verify import push_verification_signal
                await push_verification_signal(
                    org_id=tm.org_id, agent_id=agent_id, state="mcp_reachable", transport="stdio",
                )
            # story #2602 Fix①/②의 기준점 — 이 시점 이후의 last_seen_at 전진만 "내 connect
            # write 이후에 일어난 일"로 인정한다(내 connect write 자체는 위에서 이미 커밋됨).
            # Fix①: 연결 단위 무장 상태(전진을 한 번이라도 봤는지) — arm 후 stale 전환 시만 skip.
            _heartbeat_baseline = datetime.now(timezone.utc)
            _heartbeat_last_observed: "datetime | None" = None
            _heartbeat_armed = False
            # #2120 AC2: 연결 즉시 online 키 SET(타노드 GET서 즉시 online 가시). flag off면 no-op.
            # connect DB write(위 세션 INSERT + profile online)는 내구/폴백용으로 유지.
            from app.services import presence_online
            await presence_online.mark_online(agent_id)
            # R2(da9d1781): 연결 online 진입 → presence SSE 발행(FE 3s 폴링 대체·best-effort).
            from app.services.presence_events import emit_presence
            await emit_presence(org_id_str, [{"member_id": str(agent_id), "presence_status": "online"}])

            # story #4434 — the connect check above is the first access check; the stream rechecks from here on
            _last_access_check = time.monotonic()
            _stream_key_id = auth.claims.get("app_metadata", {}).get("api_key_id")

            async def _recheck_if_older_than(age: float) -> str | None:
                """The access recheck when the last one is at least `age` old (None = still allowed or not due)."""
                nonlocal _last_access_check
                if time.monotonic() - _last_access_check < age:
                    return None
                _last_access_check = time.monotonic()
                return await _stream_access_revoked(_stream_key_id, agent_id)

            # story #4569 — set when a pass ended the stream (access gone, or its lifespan ran out mid-pass): its closing line
            # already went out, the stream ends
            _batches_ended = False
            # the presence tick's clock (49fed0a1 AC1) — starts before the connect backfill, which can be long now (#4569)
            last_presence_tick = datetime.now(timezone.utc)

            async def _presence_tick_if_due() -> None:
                """The connection's presence / lease tick when it is due (_PRESENCE_TICK_INTERVAL). The outer loop calls it each turn;
                story #4569 (PO 01:28Z · Qadir ④) — `_send_batches` calls it between batches too, so a long catch-up to a slow reader
                (a desktop daemon fsyncs + acks each frame: 2,400 × ~40 ms ≈ 96 s) never outlasts the presence / lease TTL (90 s)."""
                nonlocal last_presence_tick, _heartbeat_armed, _heartbeat_last_observed
                _now = datetime.now(timezone.utc)
                if (_now - last_presence_tick).total_seconds() >= _PRESENCE_TICK_INTERVAL:
                    from app.core.config import settings as _settings
                    _ac2_on = bool(_settings.presence_online_redis_enabled) and bool(_settings.redis_url)
                    if _ac2_on:
                        # #2120 AC2: online liveness를 Redis 키로 — hot-path DB write 0.
                        from app.services import presence_online
                        await presence_online.mark_online(agent_id)
                    else:
                        await _mark_agent_online(agent_id, session_id)  # 기존 DB 틱(flag off·무회귀)

                    # story #2602 Fix① — refresh를 무조건 걸지 않고 heartbeat 전진 여부로 게이트.
                    # AC2 off일 땐 위 else 분기가 이 루프 자신의 tick으로 last_seen_at을 쓰므로
                    # (heartbeat_freshness.py 모듈 docstring의 회로형 함정) 이 게이트를 적용하지
                    # 않는다 — AC2 on일 때만(그 분기는 last_seen_at을 안 건드리니 heartbeat
                    # 엔드포인트 전용 신호가 성립, 페드루 판정 2026-08-13).
                    _skip_refresh = False
                    if _ac2_on:
                        from app.services.heartbeat_freshness import (
                            evaluate_advance, get_agent_last_heartbeat,
                            incr_armed_counter, incr_refresh_skip_counter,
                        )
                        async with async_session_factory() as _hb_db:
                            _current_hb = await get_agent_last_heartbeat(_hb_db, agent_id)
                        _gate = evaluate_advance(
                            current=_current_hb, last_observed=_heartbeat_last_observed,
                            armed=_heartbeat_armed,
                        )
                        _heartbeat_armed = _gate.armed
                        _heartbeat_last_observed = _gate.last_observed
                        _skip_refresh = _gate.should_skip_refresh
                        if _gate.newly_armed:
                            await incr_armed_counter()
                        if _gate.should_skip_refresh:
                            await incr_refresh_skip_counter()

                    # #2121: lease score 재갱신(live 연결이 슬롯 유지·TTL 만료 방지). off/다운 no-op.
                    if not _skip_refresh:
                        await sse_lease.refresh("agent_global", _lease_conn_id)
                        if _owns_receiver_slot():
                            # story #4676: a person took this agent over on another install (another instance) — this stream ends
                            # superseded instead of keeping its slot alive. EVERY stream reads the mark — a connection without the header
                            # (an old app) too: its refresh is a ZADD, which would put the member the taker released back and leave two
                            # places receiving (PO 11:56Z). The taker reads it as well (Kadir 01a13a34): its own mark is its own member, so
                            # it goes on; but when the displaced owner takes the agent BACK from another instance the mark is theirs, and a
                            # taker that skipped it would refresh itself back into the lease (two receive, the take-back silently lost).
                            # A hand-made key never has a mark → refresh as before.
                            _taken = await sse_lease.taken_by(f"perkey:{agent_id_str}")
                            if _taken is not None and _taken != _pk_member:
                                _signal_superseded(queue, SUPERSEDED_BY_OTHER_RECEIVER)
                            else:
                                await sse_lease.refresh(f"perkey:{agent_id_str}", _pk_member)
                    last_presence_tick = _now

            # story #4569 (PO 01:14Z) — the seqs this connection has sent and the client has not acked yet. A wake still rescans
            # from acked_seq (late commits are caught that way), but a pass sends the whole tail now, so a wake that comes before
            # the ack catches up would send that tail again (measured: 2,400 rows + 3 quick wakes, no ack → 9,620 frames for 2,405
            # seqs). A seq in here is skipped; one not in here (a late commit) still goes out. Trimmed to > acked on every wake.
            _sent_unacked = _SentUnacked()
            _backfill_stats: dict = {"rows": 0, "bytes": 0, "types": {}, "settled_max": 0, "fresh": False}  # story 4788
            _settle_cutoff = datetime.now(timezone.utc) - timedelta(seconds=_replay_floor.SETTLE_SEC)

            async def _send_batches(after_seq: int, is_backfill: bool):
                """Every row after `after_seq`, batch after batch, until a batch comes back short — the newest row goes out on
                this one connect / wake. Before, one batch went out and the next waited for the next wake, so an agent with a
                long backlog (4543 r2: 2,399 rows) heard a new DM hours late. A batch is still at most `_BACKFILL_LIMIT` rows in
                seq order; each batch rechecks access first (PO 14:35Z ②); `floor` keeps a seq from going out twice in this
                pass. The cursor is still the client's ack only."""
                nonlocal _batches_ended, _lifespan_ended
                floor = after_seq
                while True:
                    async with async_session_factory() as db:
                        rows = await _fetch_events(db, agent_id, floor, _BACKFILL_LIMIT, uuid.UUID(org_id_str), _accept_types)
                        sender_orgs = await _sender_orgs_for_rows(db, rows) if rows else {}
                        # story #4870: the replay is a re-read of stored copies — a room's words go out only to an agent that may read the room NOW (one question for the batch);
                        # the words are taken out of the frame otherwise, the row and its seq stay (the cursor and the ack are unchanged)
                        _withheld = await withheld_payloads(db, uuid.UUID(org_id_str), auth, [_stored_event_of_row(r) for r in rows]) if rows else {}
                    if not rows:
                        return
                    _revoked = await _recheck_if_older_than(_ACCESS_RECHECK_BEFORE_BATCH_SEC)
                    if _revoked:
                        _batches_ended = True
                        yield _access_revoked_frame(_revoked)
                        return
                    for row in rows:
                        gseq = row.recipient_seq or 0
                        if gseq <= floor:
                            continue
                        floor = gseq
                        if gseq not in _sent_unacked:
                            _sent_unacked.add(gseq)
                            # story 4649: the stream's org and the sender's org lead every frame (the daemon compares them)
                            data = _with_stream_org(
                                {**_row_to_payload(row, _withheld.get(row.event_id)), "sender_org_id": sender_orgs.get(str(row.sender_id)) if row.sender_id is not None else None},
                                uuid.UUID(org_id_str),
                            )
                            _sse = _frame_data({**data, "is_backfill": is_backfill})
                            # AC2: ì¹´ë¼ ì´ë²¤í¸ëª only
                            _frame_text = f"event: {sse_event_name(row.event_type)}\nid: {gseq}\ndata: {_sse}\n\n"
                            if is_backfill:  # story 4788: what the connect replay cost, by event type (counts and sizes only — read from the log after the pass)
                                _backfill_stats["rows"] += 1
                                if not _backfill_stats["fresh"]:  # the highest seq of the unbroken run of events older than SETTLE_SEC (see agent_stream_replay_floor)
                                    try:
                                        if row.created_at <= _settle_cutoff:
                                            _backfill_stats["settled_max"] = gseq
                                        else:
                                            _backfill_stats["fresh"] = True
                                    except (AttributeError, TypeError):
                                        _backfill_stats["fresh"] = True
                                _backfill_stats["bytes"] += len(_frame_text.encode("utf-8"))
                                _kind = sse_event_name(row.event_type)  # (the closed form the frame name uses: an old row with a line break in its type cannot split the log line)
                                _backfill_stats["types"][_kind] = _backfill_stats["types"].get(_kind, 0) + 1
                            yield _frame_text
                    await _presence_tick_if_due()  # between batches too (PO 01:28Z) — a long catch-up keeps presence / lease fresh
                    if len(rows) < _BACKFILL_LIMIT:
                        return
                    # #2128 — the lifespan is measured between batches too (PO 01:49Z · Qadir ⑤): a long catch-up to a slow reader never keeps
                    # the stream past it; the client connects again and goes on from its ack
                    if time.monotonic() >= _lifespan_deadline:
                        _batches_ended = True
                        _lifespan_ended = True
                        yield "event: lifespan_reconnect\ndata: {}\n\n"
                        return

            yield "event: heartbeat\ndata: {}\n\n"

            # ì´ê¸° ë°±í â acked_seq(=start_seq)ë¶í° ì¬ì¤ìº
            # PO 14:35Z ② — the backfill is batches too (it runs once the first heartbeat is read, which can be later)
            async for _frame in _send_batches(start_seq, is_backfill=True):
                yield _frame
            # story 4788 (INFRA-DIET ③): one line per connect — what the replay cost and what it was made of (the prod stream that sent 25.9 MB per connect had no such number anywhere)
            _top = sorted(_backfill_stats["types"].items(), key=lambda kv: -kv[1])[:5]
            # which agent, which key (one key per machine, usually) and which client: the prod stream that sent 25.9 MB per connect came through a proxy and could not be told apart. Ids only — a member id, the
            # first 8 characters of the key's id (never the key), the client's name and version (letters, digits, `.` `/` `-` only, 40 characters at most)
            _ua = re.sub(r"[^A-Za-z0-9._/ -]", "_", (request.headers.get("user-agent") or "-"))[:40]
            logger.info(
                "agent_stream backfill agent=%s key=%s ua=%s mode=%s from_seq=%d skipped_to=%d rows=%d bytes=%d types=%s",
                agent_id_str, str(auth.claims.get("app_metadata", {}).get("api_key_id") or "-")[:8], _ua, _accept_mode, start_seq,
                _replay_skip if _replay_skip > _start_before_floor else 0,
                _backfill_stats["rows"], _backfill_stats["bytes"], ",".join(f"{t}:{n}" for t, n in _top) or "-",
            )
            if _batches_ended:
                return
            _replay_done_at = time.monotonic()

            # ì¤ìê° â wake ì í¸ â acked_seqë¶í° DB ì¬ì¤ìº
            # 49fed0a1 AC1: 연결 유지 중 presence를 주기적으로 online 갱신. wake가 잦으면 timeout
            # heartbeat가 안 떠도(매번 wait_for가 일찍 반환) last_seen이 stale → 거짓 offline 되므로,
            # 매 iteration 경과를 체크해 _PRESENCE_TICK_INTERVAL마다 throttle write(busy/idle 무관 갱신 보장).

            # story c4c72eb1(E-ARCH GCE 이전) PR-A: events.py와 동형 shutdown-aware 종료.
            while not await request.is_disconnected():
                # story #4434 (Qadir 4847 ④) — once per heartbeat period (time-based, so a busy stream is checked too, but not
                # per event): the key revoked or the agent stopped since connecting → one closing line, then the stream ends
                # (the finally below does the usual cleanup). A reconnect is refused at connect time as before.
                _revoked = await _recheck_if_older_than(_SSE_HEARTBEAT)
                if _revoked:
                    yield _access_revoked_frame(_revoked)
                    return
                # story #2128 ①본체: 좀비가 스스로 늘릴 수 없는 유일한 축 — disconnect 감지
                # 여부와 완전히 무관하게 발동. "완료로 위장" 안 함 — 특별취급 없이 기존
                # finally: 하나로 그대로 흘러간다(정상종료·이상종료·수명초과 전부 같은 정리
                # 경로 — presence offline 강등·세션row 삭제 포함, #2161 CAS 원칙의 적용).
                if time.monotonic() >= _lifespan_deadline:
                    _lifespan_ended = True
                    yield "event: lifespan_reconnect\ndata: {}\n\n"
                    return
                await _presence_tick_if_due()
                get_task = asyncio.create_task(queue.get())
                shutdown_task = asyncio.create_task(_shutdown_module.shutdown_event.wait())
                try:
                    done, pending = await asyncio.wait(
                        {get_task, shutdown_task},
                        timeout=_SSE_HEARTBEAT,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for p in pending:
                        p.cancel()
                    if shutdown_task in done:
                        yield "event: shutdown_reconnect\ndata: {}\n\n"
                        return
                    if get_task not in done:
                        yield "event: heartbeat\ndata: {}\n\n"
                        if await request.is_disconnected():
                            break
                        continue
                    signal = get_task.result()
                    if signal.get("__superseded__"):
                        # story #4509 AC1b — the same receiver reconnected: this stream hands its slot over and ends
                        _by = signal.get("by")
                        _data = json.dumps({"by": _by}, separators=(",", ":")) if _by == SUPERSEDED_BY_OTHER_RECEIVER else "{}"
                        yield f"event: superseded\ndata: {_data}\n\n"
                        return
                    if signal.get("__wake__"):
                        # ìµì  acked_seq ì¡°í (í´ë¼ì´ì¸í¸ê° ACK ë³´ëì ì ìì)
                        async with async_session_factory() as db:
                            cur = (await db.execute(
                                select(AgentEventCursor).where(AgentEventCursor.agent_id == agent_id)
                            )).scalar_one_or_none()
                            scan_from = max(start_seq, cur.acked_seq if cur else 0)
                        _sent_unacked.trim(scan_from)

                        # PO 14:35Z ② — batches go out only while access holds (rechecked if the last check is 5 s old)
                        async for _frame in _send_batches(scan_from, is_backfill=False):
                            yield _frame
                        if _batches_ended:
                            return
                    else:
                        # ë ê±°ì ì§ì  push (AGENT_GATEWAY_V2 ë¯¸ì ì© ê²½ë¡)
                        # story #2143(2026-07-23) root-fix: this branch used to fabricate
                        # `id: {uuid}` for events with no real gateway_seq. The client faithfully
                        # echoes that back as Last-Event-ID on reconnect, int() parsing fails,
                        # header_seq silently drops to 0, and combined with acked_seq also being
                        # 0 for this path (nothing here is ever ack'd — there's no gateway_seq to
                        # ack), every reconnect replayed full history. Fabricating a fake int
                        # instead would be worse (a false cursor position) — per SSE spec, omit
                        # `id:` entirely for non-durable events so the client's Last-Event-ID is
                        # simply left unchanged.
                        _revoked = await _recheck_if_older_than(_ACCESS_RECHECK_BEFORE_BATCH_SEC)
                        if _revoked:
                            yield _access_revoked_frame(_revoked)
                            return
                        event_type = signal.get("event_type", "message")
                        if _accept_types is not None and not (isinstance(event_type, str) and event_type in _accept_types):
                            continue  # (a type that is not even a string — a sender's JSON can say a list — is not one the client declared, and must not be looked up in the set)  # story 4788: a connection that declared the types it acts on is sent those only — a non-durable push too
                        # story 4649: the direct push's frame leads with the same two keys (one lookup for this sender)
                        _sse = _frame_data({**_with_stream_org({**signal, "sender_org_id": await _sender_org_of(signal.get("sender_id"))}, uuid.UUID(org_id_str)), "is_backfill": False})
                        yield f"event: {sse_event_name(event_type)}\ndata: {_sse}\n\n"
                finally:
                    for t in (get_task, shutdown_task):
                        if not t.done():
                            t.cancel()
        except (asyncio.CancelledError, GeneratorExit):
            pass
        finally:
            # E-INFRA S4: 연결 cap decrement (legacy events.py:380-381 미러) — 항상 실행.
            global _agent_sse_connection_count
            _agent_sse_connection_count -= 1
            # story 4788: a connection whose replay finished and that was still there `MIN_ALIVE_SEC` later counts as one more replay of its kind that the client had the chance to read. Scheduled as its
            # own task, first, before any await: when the client goes away Starlette cancels this stream's scope and every await below this point may be cut (see agent_stream_replay_floor.record_soon)
            if _replay_done_at is not None and time.monotonic() - _replay_done_at >= _replay_floor.MIN_ALIVE_SEC:
                _replay_floor.record_soon(agent_id, _replay_key_id, _accept_types, _backfill_stats["settled_max"])
            # story 4800: what is left of the connection's end is done by a task of its own and the stream waits for it SHIELDED. A real client that goes away makes Starlette cancel this stream's anyio scope, and that
            # cancellation is level-triggered — every real `await` left in this `finally` raised CancelledError again, so `_mark_agent_disconnected` was cut in the middle of its query and of the session's own
            # `close()`: the pooled connection was never given back (a pool that lent out one more connection per disconnect · «Exception terminating connection» once per disconnect) and the session row stayed.
            # The whole end runs in the task, in the SAME ORDER as before (leases first, the wake queue after them), so a reconnect meets the same state it always did — a same-receiver reconnect (story 4509
            # hand-over) finds the receiver slot looked at right before its lease is released, and the mapping is only removed if it is still this stream's (a reconnect that took the slot keeps it and its lease).
            async def _end_connection() -> None:
                try:
                    # #2121: lease 명시 해제(최적화만·TTL 이 주 회수 경로). off/다운 no-op.
                    await sse_lease.release("agent_global", _lease_conn_id)
                    if _owns_receiver_slot():  # a superseded stream leaves the slot to the one that took it over
                        await sse_lease.release(f"perkey:{agent_id_str}", _pk_member)
                        if _receiver_id and _receiver_streams.get((agent_id_str, _receiver_id)) is queue:
                            _receiver_streams.pop((agent_id_str, _receiver_id), None)
                    if _took_over:  # story #4676: the taker's mark goes with its stream (only its own)
                        await sse_lease.clear_taken(f"perkey:{agent_id_str}", _pk_member)
                    _agent_connections[agent_id_str].discard(queue)
                    if not _agent_connections[agent_id_str]:
                        _agent_connections.pop(agent_id_str, None)
                    # 49fed0a1 AC2/AC3: 연결 종료 → 세션 행 삭제 + 마지막 세션이면 presence offline 강등.
                    # (presence 배선 성공한 연결만 — 세션 미생성 시 타 세션 presence 오염 방지.)
                    if _presence_wired:
                        # story #4834: a lifespan end stamps its row to expire (no delete, no task); a real disconnect is cleaned at once, as before
                        await _mark_agent_disconnected(
                            agent_id, session_id, org_id_str, heartbeat_baseline=_heartbeat_baseline,
                            expire_in=_LIFESPAN_END_GRACE_SEC if (_lifespan_ended and _LIFESPAN_END_GRACE_SEC > 0) else None,
                        )
                except asyncio.CancelledError:
                    # the shutdown drain (`pg_pubsub.drain_background_tasks`, 5 s) cancelled an end that was still running: best effort — the engine is disposed right after (no connection is kept), and a session row
                    # left behind is swept by the next end of that agent's connection (`connected_at` older than the connection lifetime)
                    logger.warning("agent_stream connection end cancelled by shutdown agent=%s", agent_id_str)
                    raise
                except Exception:  # noqa: BLE001 — the end of a connection never raises (a task nobody awaits would only log «never retrieved»)
                    logger.warning("agent_stream connection end failed agent=%s", agent_id_str, exc_info=True)

            from app.services.pg_pubsub import fire_and_forget

            _ending = fire_and_forget(_end_connection())
            try:
                if _ending is not None:
                    await asyncio.shield(_ending)
            except asyncio.CancelledError:
                pass  # the client went away: the task goes on without this stream
    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


# ─── POST /api/v2/agent/events/ack ────────────────────────────────────────────

class AckRequest(BaseModel):
    seq: int


@router.post("/events/ack")
async def ack_event(
    body: AckRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    """에이전트가 처리 완료한 gateway_seq ACK — agent_event_cursors 갱신."""
    is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
    if not is_api_key:
        raise HTTPException(status_code=403, detail="API key required")

    agent_id = uuid.UUID(auth.user_id)
    _newly_verified_org_id: uuid.UUID | None = None
    # story #4500 (AC3 · PO 12:57Z): the ack acts on the key's own org's events only — the org the API key belongs to
    _key_org = getattr(auth, "org_id", None) or auth.claims.get("app_metadata", {}).get("org_id")
    if not _key_org:
        raise HTTPException(status_code=403, detail="API key has no organization")
    key_org_id = uuid.UUID(str(_key_org))

    # UPSERT acked_seq (ë ëì ê°ë§ ê°±ì )
    existing = (await db.execute(
        select(AgentEventCursor).where(AgentEventCursor.agent_id == agent_id)
    )).scalar_one_or_none()

    prior_acked = existing.acked_seq if existing else 0  # OB-4: verify 완료 감지 기준선

    if existing is None:
        db.add(AgentEventCursor(agent_id=agent_id, acked_seq=body.seq))
    elif body.seq > existing.acked_seq:
        existing.acked_seq = body.seq
        existing.updated_at = datetime.now(timezone.utc)

    # E-EVENT-1CONFIG(backfill landmine 박멸): ACK 가 acked_seq 만 전진시키고 Event.status 를
    # 안 건드리면 agent SSE 이벤트가 status='pending' 으로 영구 잔존한다 — cleanup(events.py
    # expire-stale)은 status='delivered' 만 삭제하므로 영영 회수 불가 + 미-ack 누적. ACK 한
    # 이벤트(recipient_seq <= seq)를 같은 트랜잭션서 delivered 마킹해 cleanup 회수 대상이 되게
    # 한다. recipient_seq IS NOT NULL = agent SSE 이벤트만(human 이벤트는 seq 없음). status=
    # 'pending' 만 전이 → 이미 delivered/expired 는 무변경(idempotent·재-ack no-op).
    await db.execute(
        update(Event)
        .where(
            Event.recipient_id == agent_id,
            Event.recipient_seq.isnot(None),
            Event.recipient_seq <= body.seq,
            Event.status == "pending",
            # story #4500 (AC3): the key's org's events only — its ack never changes another org's rows
            Event.org_id == key_org_id,
        )
        .values(status="delivered", delivered_at=datetime.now(timezone.utc))
    )

    # OB-4 seam: 새로 ack된 범위(prior_acked < seq <= body.seq)에 verify connection_test 가 있으면
    # ack_received + verified 발화(verify 라운드트립 완료·funnel·non-blocking·verify-ack에만 한정).
    if body.seq > prior_acked:
        from app.models.onboarding_event import OnboardingEvent
        from app.services.agent_verify import VERIFY_EVENT_TYPE
        from app.services.onboarding_funnel import emit_onboarding_event
        _verify_done = (await db.execute(
            select(Event.id, Event.org_id).where(
                Event.recipient_id == agent_id,
                Event.event_type == VERIFY_EVENT_TYPE,
                Event.recipient_seq.isnot(None),
                Event.recipient_seq > prior_acked,
                Event.recipient_seq <= body.seq,
                Event.org_id == key_org_id,
            ).limit(1)
        )).first()
        if _verify_done:
            # story #2430 — 이 ack 요청은 에이전트 런타임이 보내 브라우저의 session_id를 모른다.
            # FE `verify_started`가 이미 같은 agent_id 행에 session_id(sessionStorage 조인 키)와
            # meta.flow(onboarding|recruit)를 함께 실어 둔다(onboarding-telemetry.ts) — 그 「가장
            # 최근」행을 조회해 그대로 이식한다(새 요청 필드·FE 변경 0, 순수 BE 조회 1회 추가).
            # 여러 번 재시도(타임아웃 뒤 재검증)해도 ORDER BY server_ts DESC로 최신 시도가 이긴다.
            _seam_source = (await db.execute(
                select(OnboardingEvent.session_id, OnboardingEvent.meta).where(
                    OnboardingEvent.agent_id == agent_id,
                    OnboardingEvent.event == "verify_started",
                ).order_by(OnboardingEvent.server_ts.desc()).limit(1)
            )).first()
            _seam_session_id = _seam_source.session_id if _seam_source else None
            _seam_meta = _seam_source.meta if _seam_source else None
            await emit_onboarding_event(
                db, "ack_received", agent_id=agent_id,
                session_id=_seam_session_id, meta=_seam_meta,
            )
            await emit_onboarding_event(
                db, "verified", agent_id=agent_id,
                session_id=_seam_session_id, meta=_seam_meta,
            )
            _newly_verified_org_id = _verify_done.org_id

    await db.commit()

    if _newly_verified_org_id is not None:
        # story #2467 respec — verified 신호(commit 성공 후에만 push, 헛신호 방지).
        from app.services.agent_verify import push_verification_signal
        await push_verification_signal(
            org_id=_newly_verified_org_id, agent_id=agent_id, state="verified", transport="stdio",
        )

    return {"acked_seq": body.seq}
