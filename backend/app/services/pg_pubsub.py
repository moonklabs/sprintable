"""E-SSE-PUBSUB S1/S2: PostgreSQL LISTEN/NOTIFY 발행·수신 레이어.

S1: publish_event() / _push_to_agent() 내부에서 pg_notify() 호출.
S2: listen_loop() — 다른 인스턴스의 NOTIFY를 수신해 로컬 큐 디스패치.
실패 시 로컬 전파는 정상 유지 — graceful degradation.

prod 인시던트 근본fix(2026-07-08, ~2.5h마다 TooManyConnections 재발): `publish_event()`/
`_push_to_agent()`/`wake_agent()`가 전부 `asyncio.get_running_loop().create_task(pg_notify(...))`
로 **참조를 보관하지 않고** task를 발사했다 — Python 공식 문서 경고(asyncio.create_task:
"Save a reference to the result... a task that isn't referenced elsewhere may get garbage
collected at any time, even before it's done") 그대로, 이벤트 발행이 빈번한 prod에서 GC가
`pg_notify()`의 `async with async_session_factory()` **도중** 그 Task를 수거하면 세션이
close() 한 번 못 불리고 사라진다 — 정확히 prod 로그의 "garbage collector is trying to clean
up non-checked-in connection" 경고와 일치. main.py lifespan의 기존 zombie-cleanup(engine.
dispose)은 **shutdown 시점**만 다루지 이 **런타임 중 per-event 누수**는 못 잡는다.

`fire_and_forget()`이 강한 참조를 모듈 레벨 set에 보관 + `add_done_callback`으로 완료 시
제거(공식 문서가 제시하는 정석 패턴) — 모든 pg_notify 발사 지점이 이걸 통해야 한다.
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import Coroutine
from typing import Any

from app.services import realtime_readiness

logger = logging.getLogger(__name__)

INSTANCE_ID: str = str(uuid.uuid4())
"""앱 기동 시 1회 생성 — 자기 자신이 발행한 notify 재수신 방지용."""

_CHANNEL = "sse_events"
_MAX_PAYLOAD_BYTES = 7500  # 8KB PG 제한 대비 여유
_PG_NOTIFY_HARD_LIMIT_BYTES = 8000  # Postgres refuses a NOTIFY payload of 8000 bytes or more (story 5120: checked per payload before the shared statement)

# prod 커넥션 누수 근본fix — fire-and-forget 태스크의 강한 참조 보관(GC 조기수거 방지).
_background_tasks: set[asyncio.Task] = set()


def fire_and_forget(coro: "Coroutine[Any, Any, Any]") -> "asyncio.Task | None":
    """asyncio task를 발사하되 완료까지 강한 참조를 유지한다(GC 조기 수거 방지).

    이벤트 루프가 없으면(테스트 등) 조용히 no-op — 기존 호출부들의 `except RuntimeError: pass`
    관례와 동형(호출부가 개별 try/except를 반복할 필요 없음).

    story #4396 — returns the task (None without a loop) so a caller can tell whether its task is still running (e.g. «at most
    one at a time»). Existing callers ignore the return value.
    """
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        coro.close()  # 이벤트 루프 없음 — "coroutine was never awaited" 경고 방지
        return None
    task = loop.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    return task


async def drain_background_tasks(timeout: float = 5.0) -> None:
    """story #2041(그라운딩 doc 67b44d1e, PR-A) — shutdown 시 fire_and_forget() 미완료
    태스크를 커넥션 붙든 채 강제종료시키지 않는다. main.py lifespan이 named task 5개
    (listen_loop·l2_task·redis_shadow_task·outbox_dispatcher_task·delivery_dispatcher_task)를
    이미 cancel+await한 **뒤**, `engine.dispose()` **전**에 호출할 것 — 그 순서 자체가
    "새 작업 수락 중지"를 만족한다(위 5개가 fire_and_forget의 실질적 유일한 발사원이고,
    lifespan shutdown은 in-flight HTTP 요청 drain 이후 실행되므로 이 시점 이후 새
    pg_notify 발사가 구조적으로 없다 — 별도 accept-gate 플래그 불요). dispose가 먼저
    실행되면 여기 남은 태스크의 `async_session_factory()`가 이미 닫힌 풀을 참조하게 된다.

    페드루 PO 지시(2026-08-25, PR-A 착수 GO) 구현 주의 2건 반영:
    ①`list(_background_tasks)`로 **스냅샷**을 떠서 대기한다 — 드레인 도중(bounded wait
    구간) 이론상 새 task가 set에 더해져도 그 신규분까지 기다리며 무한정 늘어나지 않는다.
    ②timeout은 파라미터로 명시(기본 5s — Dockerfile의 `--timeout-graceful-shutdown 5`와
    동일 예산 공유, 그 안에서 끝나야 함).

    best-effort — webhook/activity 등은 durable outbox가 아니라 fire-and-forget(pg_notify
    자체가 로컬 SSE 전파용 사이드채널)이라, timeout 안에 못 끝나면 cancel한다. 이 함수의
    목적은 데이터 유실 0 보장이 아니라 «커넥션을 붙든 채 강제종료»를 막는 것 — 유실 허용
    범위는 pg_notify 자체가 이미 best-effort(실패해도 로컬 전파는 별도 유지)라는 이 모듈
    상단 docstring과 동일선."""
    # story #4248 — 이 루프의 task만. 같은 프로세스에서 루프가 여럿 돈 경우(테스트는 테스트마다 새 루프) 앞 루프가 남긴 task는
    # 끝날 수도(그 루프는 닫혔다) cancel될 수도 없어, 섞이면 timeout까지 기다린 뒤 닫힌 루프에 cancel을 걸다 RuntimeError가 난다.
    # 운영은 루프 하나라 동작 변화 없음.
    loop = asyncio.get_running_loop()
    pending = [t for t in _background_tasks if t.get_loop() is loop]
    if not pending:
        return
    _, still_pending = await asyncio.wait(pending, timeout=timeout)
    if not still_pending:
        return
    logger.warning(
        "pg_pubsub drain timeout(%ss) — 미완료 태스크 %d건 cancel", timeout, len(still_pending),
    )
    for t in still_pending:
        t.cancel()
    await asyncio.gather(*still_pending, return_exceptions=True)

# ── NOTIFY 발행 ────────────────────────────────────────────────────────────────

def _envelope_str(target: str, target_id: str, event_type: str, data: dict) -> str:
    """the one NOTIFY payload text of one event (instance id · target · event; content dropped when over the 8KB limit)"""
    payload: dict = {
        "instance_id": INSTANCE_ID,
        "target": target,
        "target_id": target_id,
        "event_type": event_type,
        "data": data,
    }

    payload_str = json.dumps(payload, default=str)
    if len(payload_str.encode()) > _MAX_PAYLOAD_BYTES:
        # 8KB 초과 시 content 제거 — id/event_type으로 구독측 재조회 유도
        data_slim = {k: v for k, v in data.items() if k != "content"}
        payload["data"] = data_slim
        payload_str = json.dumps(payload, default=str)
    return payload_str


async def pg_notify(
    target: str,
    target_id: str,
    event_type: str,
    data: dict,
) -> None:
    """PostgreSQL NOTIFY 단발 발행. SQLAlchemy 기존 풀 재활용.

    target: "org" | "agent"
    target_id: org_id | member_id (str)
    실패 시 경고 로그만 — 예외 전파 금지.
    """
    await pg_notify_many([(target, target_id, event_type, data)])


async def pg_notify_many(events: list[tuple[str, str, str, dict]]) -> None:
    """story 5120 — SEVERAL events in ONE statement and ONE transaction (one pool place, one commit): `SELECT pg_notify(ch, p) FROM unnest(payloads)`.

    Why: an organisation-wide broadcast (presence · attention) used to open one session per member — a status change in an organisation of N members paid 3 statements + 3 transactions
    × N, and those sessions are also what grew the 11-09 prod pool exhaustion (the story 4867 gate came after). Now one broadcast = one place of the gate.
    The channel is one; every payload carries its own target and target id, so the payloads of one transaction differ (Postgres folds only identical channel + payload within a
    transaction — each member's payload is its own) and each is delivered separately. Each payload is sized on its own (content dropped over the limit). Failure = one warning for the
    whole batch (event type · how many), never an exception.
    """
    if not events:
        return
    payloads: list[str] = []
    kept: list[tuple[str, str, str, dict]] = []
    for ev in events:
        payload_str = _envelope_str(*ev)
        if len(payload_str.encode()) >= _PG_NOTIFY_HARD_LIMIT_BYTES:
            # one payload that stays over Postgres's own limit even without its content must not take the whole batch down (it used to fail alone): left out, named in one warning
            logger.warning("pg_notify skipped an oversized payload channel=%s event_type=%s target=%s:%s bytes=%d", _CHANNEL, ev[2], ev[0], ev[1], len(payload_str.encode()))
            continue
        payloads.append(payload_str)
        kept.append(ev)
    events = kept
    if not events:
        return
    try:
        from sqlalchemy import text
        from app.core.database import async_session_factory
        async with _notify_gate.slot(), async_session_factory() as session:  # story #4867: only `pg_notify_max_concurrent` of these hold a request-pool place at once, the rest wait here (no database connection held while waiting)
            await session.execute(
                text("SELECT pg_notify(:ch, p.v) FROM unnest(CAST(:pls AS text[])) WITH ORDINALITY AS p(v, n) ORDER BY p.n"),
                {"ch": _CHANNEL, "pls": payloads},
            )
            await session.commit()
    except Exception as exc:
        logger.warning(
            "pg_notify failed channel=%s event_type=%s count=%d first_target=%s:%s: %s",
            _CHANNEL, events[0][2], len(events), events[0][0], events[0][1], exc,
        )


# ── LISTEN 수신기 ──────────────────────────────────────────────────────────────

# what every payload this process sent begins with (`_envelope_str` writes `instance_id` first): its own notifications come back through LISTEN and are dropped here, before a task is made or
# the JSON is read — one process gets back every push it made (hundreds a second with a busy room), and paid a task and a parse for each only to throw it away
_OWN_PAYLOAD_PREFIX = json.dumps({"instance_id": INSTANCE_ID})[:-1] + ","


def _on_notification(conn: object, pid: int, channel: str, payload_str: str) -> None:
    """asyncpg 알림 콜백 (sync). 수신 즉시 dispatch task 스케줄(fire_and_forget — 참조 보관)."""
    if payload_str.startswith(_OWN_PAYLOAD_PREFIX):
        return
    try:
        fire_and_forget(_dispatch_received(payload_str))
    except Exception as exc:
        logger.warning("pg_listen dispatch schedule failed: %s", exc)


async def _dispatch_received(payload_str: str) -> None:
    """LISTEN 수신 payload → 로컬 큐 디스패치. pg_notify 재발행 금지."""
    try:
        payload = json.loads(payload_str)
    except (json.JSONDecodeError, ValueError):
        return

    # 자기 자신이 발행한 이벤트 skip
    if payload.get("instance_id") == INSTANCE_ID:
        return

    target = payload.get("target")
    target_id = str(payload.get("target_id", ""))
    event_type = str(payload.get("event_type", ""))
    data = payload.get("data") or {}

    # E-ARCH S2(story #2078): shadow-consume 비교 기준점 — 이 인스턴스가 LISTEN으로 받은
    # 이벤트(=다른 인스턴스가 발행)의 도착 시각을 기록. ⚠️ 자기 자신이 발행한 이벤트는 위
    # instance_id 체크로 이 지점 전에 return돼 기록되지 않는다 — shadow 비교에서 항상
    # "redis-only"로 보일 수 있는 known 비대칭(관측용 근사치라 정합성 영향 없음, 의도적 축소범위).
    broker_event_id = data.get("_broker_event_id")
    if broker_event_id:
        try:
            from app.services.event_broker import record_pg_arrival
            record_pg_arrival(broker_event_id)
        except Exception:
            pass

    try:
        from app.routers.events import _push_to_agent
        if target == "org" and event_type == "presence":
            # an organization's presence change, told once for the whole organization (presence_events._announce_presence): this
            # process's own window merges it and hands it to the people whose stream is open here
            from app.services.presence_events import receive_presence
            await receive_presence(target_id, data.get("changes"))
        elif target == "org":
            # story #2139/#2132 근본수정: publish_event()/_subscribers 삭제 — presence 말고는 target="org"
            # 발행이 코드 어디에도 없다(발행 측이 전부 push_to_org_members()로
            # 개별 "agent" target push로 바뀜). 이 분기가 실제로 도달하면 어딘가 옛 발행
            # 경로가 남아있다는 신호라 조용히 넘기지 않고 경고로 남긴다.
            logger.warning(
                "pg_listen dispatch: unexpected target=org event_type=%s "
                "(publish_event was removed in #2139/#2132 — this should be unreachable)",
                event_type,
            )
        elif target == "agent":
            _push_to_agent(target_id, data, _from_listener=True)
    except Exception as exc:
        logger.warning("pg_listen dispatch failed target=%s: %s", target, exc)


def _resolve_listen_url(s=None) -> str:
    """LISTEN raw 연결 URL — ee7794eb ③: DB_PGBOUNCER on 時 transaction-mode PgBouncer 는 LISTEN/NOTIFY
    미지원이라 **direct Cloud SQL**(database_url_direct)로 우회. 미설정 폴백=database_url(non-PgBouncer)."""
    if s is None:
        from app.core.config import settings as s
    return (s.database_url_direct or s.database_url).replace("postgresql+asyncpg://", "postgresql://", 1)


def check_listen_config(s=None) -> None:
    """fail-closed: DB_PGBOUNCER on 인데 direct URL 없으면 raise — LISTEN 이 PgBouncer 경유로 깨지는
    misconfig 를 startup서 차단(silent 이벤트 유실 방지). main lifespan 이 create_task 前 호출."""
    if s is None:
        from app.core.config import settings as s
    if s.db_pgbouncer and not s.database_url_direct:
        raise RuntimeError(
            "DB_PGBOUNCER=on requires DATABASE_URL_DIRECT — pg_pubsub LISTEN 은 transaction-mode "
            "PgBouncer 비호환이라 direct Cloud SQL URL 필수 (fail-closed·ee7794eb ③)."
        )


async def listen_loop() -> None:
    """PG LISTEN 수신 루프. lifespan startup에서 background task로 실행.

    - raw asyncpg 전용 커넥션 1개 (SQLAlchemy pool 미점유·DB_PGBOUNCER 시 direct Cloud SQL 우회)
      — SID f2fe1c5e/#2040 AC2: application_name에 `:listen` suffix를 달아 pg_stat_activity에서
      pooled session과 분리 집계되게 한다.
    - 연결 실패 시 exponential backoff 1s→2s→4s→max 30s
    - CancelledError 수신 시 커넥션 정리 후 종료
    """
    import asyncpg

    raw_url = _resolve_listen_url()
    delay = 1.0

    logger.info("pg_listen starting on channel=%s instance=%s", _CHANNEL, INSTANCE_ID)

    while True:
        conn: asyncpg.Connection | None = None
        try:
            from app.core.database import db_application_name

            conn = await asyncpg.connect(
                raw_url, server_settings={"application_name": db_application_name("listen")}
            )
            await conn.add_listener(_CHANNEL, _on_notification)
            delay = 1.0  # 연결 성공 시 backoff 리셋
            logger.info("pg_listen connected")
            realtime_readiness.mark_connected()  # story #2295 — readiness 캐시 갱신(DB 왕복 0)
            # 커넥션 유지 — CancelledError까지 대기
            while True:
                await asyncio.sleep(30)
        except asyncio.CancelledError:
            logger.info("pg_listen cancelled — shutting down")
            break
        except Exception as exc:
            logger.warning("pg_listen error: %s — reconnecting in %.1fs", exc, delay)
            realtime_readiness.mark_disconnected(f"{type(exc).__name__}: {exc}")
        finally:
            if conn is not None:
                try:
                    await conn.remove_listener(_CHANNEL, _on_notification)
                    await conn.close()
                except Exception:
                    pass
        await asyncio.sleep(delay)
        delay = min(delay * 2, 30)


# story #4867 — defined at the END of the module on purpose: test_4796_vm_db_pool pins the line of the raw `asyncpg.connect` above, so nothing may be added before it
from app.core.bounded_gate import LoopGate  # noqa: E402
from app.core.config import settings as _gate_settings  # noqa: E402

_notify_gate = LoopGate(lambda: _gate_settings.pg_notify_max_concurrent, name="pg_notify")
