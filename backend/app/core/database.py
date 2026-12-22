import logging
import os
import re
from collections.abc import AsyncGenerator

from fastapi import BackgroundTasks, Request

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool

from app.core import pool_holders
from app.core.config import settings
from app.core.pool_log_filter import install_closed_terminate_log_filter
from app.core.request_db_timing import engine_pool_kwargs, instrument_if_enabled


def db_application_name(suffix: str = "") -> str:
    """SID f2fe1c5e/#2040 AC2: `K_SERVICE:K_REVISION[:suffix]` — pg_stat_activity를 서비스·
    리비전·연결종류(pooled session vs pg_pubsub raw LISTEN)별로 분해하기 위한 태그.

    Cloud Run이 K_SERVICE/K_REVISION을 자동 주입한다(설정 불필요) — 로컬/테스트는 fallback.
    Postgres application_name은 NAMEDATALEN=64(63자 초과 시 silent truncate)라 63자로 자른다.
    ⚠️ 오르테가군 적발: 꼬리부터 자르면 판별자(`:listen`)가 긴 리비전에 먹혀 pooled와 raw
    LISTEN이 구분 불가해진다(AC2의 목적 자체가 무효화) — suffix를 먼저 확보하고 `K_SERVICE:
    K_REVISION` 쪽만 줄인다.
    """
    # story 5137: the VM runs neither Cloud Run's K_SERVICE nor K_REVISION (K_SERVICE is even forbidden there — deploy/vm/bin/render_env.py), so every connection of the
    # VM backend was named «local:dev» and pg_stat_activity could not tell a build from another. The image carries its commit (Dockerfile ENV APP_COMMIT_SHA, story 4513):
    # without Cloud Run's names the commit's first 12 characters name the build. No variable at all (a laptop · tests) keeps «local:dev».
    commit = os.environ.get("APP_COMMIT_SHA", "").strip()
    commit = commit[:12] if re.fullmatch(r"[0-9a-f]{7,40}", commit) else ""
    service = os.environ.get("K_SERVICE") or ("backend" if commit else "local")
    revision = os.environ.get("K_REVISION") or commit or "dev"
    base = f"{service}:{revision}"
    if not suffix:
        return base[:63]
    tail = f":{suffix}"
    return base[: 63 - len(tail)] + tail

# S20/E-INFRA S2 + ee7794eb: DB 풀 **rollout-safe** right-size — SSE는 대기 구간 커넥션 미점유(개별 세션).
# ⚠️ 인스턴스당 실 커넥션 = (pool_size+max_overflow) + **pool 밖 raw 연결**(pg_pubsub.listen_loop 상시 1·
#   l2_worker 는 pool 내). rollout(old+new 2×) 반영: 2×maxScale×((pool+overflow)+RAW)+headroom ≤ max_connections.
#   per_instance = 4(pool 3/1) + RAW 1 = **5**. (pool 4 는 앱최소·밑으로 불가.)
#   dev(~25·maxScale 10→PO 1): 2×1×5+5=15 ≤ 25(여유 10). prod(100·maxScale 실측필수): 2×10×5+20=120>100 →
#   maxScale≤8(2×8×5+20=100·여유0) + ③ 승격 前 PgBouncer/tier↑ 필수. 향후 raw 추가 시 RAW++ (config.py 산식).
# env DB_POOL_SIZE / DB_MAX_OVERFLOW로 조정하되 상향은 rollout 여유(tier↑/maxScale↓/PgBouncer) 동반.
def _build_engine_kwargs() -> dict:
    """create_async_engine 인자를 DB_PGBOUNCER flag로 분기.

    헬퍼로 추출한 이유: engine은 import-time 단일 생성이라 테스트에서 flag별 재생성이
    어렵다. 분기 로직만 함수로 떼어내 settings 토글 → 인자 검증을 단위 테스트로 커버한다.

    off(기본·직접 Cloud SQL): pool_size=5/overflow=3 + prepared statement 캐시 on(#1330·
      re-prepare 오버헤드 회피·429 포화 기여 revert). connect_args 비움.
    on(DB_PGBOUNCER=true·PgBouncer transaction-mode 경유): app-side pool 최소(2/1·PgBouncer
      default_pool_size가 실 풀) + statement_cache_size=0(pooled conn 간 prepared statement
      reuse 깨짐 방지·#1314 재적용). host는 DATABASE_URL — 사이드카 배포 時 시크릿이
      localhost:6432(③ cloudbuild 리비전과 atomic).
    """
    pgb = settings.db_pgbouncer
    connect_args: dict = {"statement_cache_size": 0} if pgb else {}
    connect_args["server_settings"] = {"application_name": db_application_name()}
    # story #4864 — the database itself ends a session that sits inside an open transaction longer than this (ms). Prod 11-09: nine sessions «idle in transaction» for 2–15 hours, each
    # holding a place of the request pool until nothing was left. A request's transaction is never meant to wait minutes: a connection that does is a bug, and 15 minutes of it
    # is the most it may cost. Not for PgBouncer (it refuses a startup parameter it does not know) and not for the worker pool (its advisory-lock connections are built to stay).
    if not pgb and settings.db_idle_in_txn_timeout_ms > 0:
        connect_args["server_settings"]["idle_in_transaction_session_timeout"] = str(int(settings.db_idle_in_txn_timeout_ms))
    return {
        "pool_size": settings.db_pgbouncer_pool_size if pgb else settings.db_pool_size,
        "max_overflow": settings.db_pgbouncer_max_overflow if pgb else settings.db_max_overflow,
        "pool_pre_ping": True,
        "echo": settings.debug,
        # story #4741 — a database error's text and SQL echo carry no bound values (a person's text, a handover draft, a secret-bearing column): SQLAlchemy prints
        # `[SQL parameters hidden due to hide_parameters=True]` instead of `[parameters: (…)]`. The driver's own message is redacted at the log record
        # (app/core/db_error_redaction.py).
        "hide_parameters": True,
        "connect_args": connect_args,
        # story #4332 — 풀 체크아웃 대기를 요청 범위로 잰다(동작은 기본 AsyncAdaptedQueuePool과 같다). 까디르 4697 ①: 플래그가
        # 켜진 경우에만(꺼져 있으면 기본 풀 · 비용 0).
        **engine_pool_kwargs(),
    }


def abort_connection_on_invalidate(target_engine) -> None:
    """story 5138 (prod 12-04: sessions «idle in transaction» for 15 minutes, last statement «;» — the pool's own ping) — close an invalidated asyncpg connection AT ONCE, with no `await`.

    A request that is cancelled while the pool pings the connection it just took (the events SSE stream rechecks a person's seat with a session of its own at every tick, and the stream ends by
    cancellation when the client leaves) makes SQLAlchemy invalidate that connection. Its termination is an `await` — SQLAlchemy first asks asyncpg for a graceful close and only
    after the awaiting is cancelled does it call the synchronous `terminate()`; under an anyio cancel scope (Starlette's StreamingResponse / BaseHTTPMiddleware) EVERY await is cancelled again, and the
    graceful close that was started leaves asyncpg's protocol «closing», so that later `terminate()` returns at once — the socket stays open on the database side, inside the transaction the ping began,
    until the server's 15-minute idle-in-transaction limit ends it. `terminate()` of asyncpg is synchronous: called first, from the pool's `invalidate` event, nothing can cancel it, and the
    graceful attempt that follows finds a closed connection. A connection that is already dead is closed again without harm. Hard invalidation only (a soft one lets the current use finish)."""

    @event.listens_for(target_engine.sync_engine, "invalidate")
    def _abort_now(dbapi_connection, connection_record, exception) -> None:  # noqa: ARG001
        try:
            raw = getattr(dbapi_connection, "_connection", None)  # the asyncpg connection under SQLAlchemy's adapter
            if raw is not None:
                raw.terminate()
        except Exception:  # never let the clean-up of a broken connection break the request that found it broken
            logging.getLogger(__name__).debug("abort_connection_on_invalidate: terminate failed", exc_info=True)

    install_closed_terminate_log_filter(target_engine)  # story 5138 follow-up: SQLAlchemy's later «Exception terminating connection» on a connection this hook already closed is one warning, not an error


engine = create_async_engine(settings.database_url, **_build_engine_kwargs())
abort_connection_on_invalidate(engine)  # story 5138
# story #4332 — 요청마다 SQL 수 · 합계 ms(app/core/request_db_timing.py) · 플래그가 켜진 경우에만(까디르 4697 ①).
instrument_if_enabled(engine.sync_engine)
pool_holders.install(engine, "request")  # story #4864 — who holds the pool's connections, and since when (app/core/pool_holders.py)

async_session_factory = async_sessionmaker(
    engine,
    expire_on_commit=False,
    class_=AsyncSession,
)

# Phase3(§6): 읽기 전용 엔진/세션. DATABASE_URL_READ(선택) 설정 時 그 DSN(읽기 복제본)으로, 미설정 時 primary engine 재사용(폴백 — 별도 커넥션 안 늘림·«무해»).
# 2026-10-26 prod 복제본 삭제 뒤 prod는 미설정이라 읽기 엔진은 primary를 쓴다.
# ⚠️ get_read_db 는 lag-tolerant 읽기에만 (아래 docstring).
read_engine = (
    create_async_engine(settings.database_url_read, **_build_engine_kwargs())
    if settings.database_url_read
    else engine
)
instrument_if_enabled(read_engine.sync_engine)
if read_engine is not engine:
    pool_holders.install(read_engine, "read")
    abort_connection_on_invalidate(read_engine)  # story 5138
read_session_factory = async_sessionmaker(
    read_engine,
    expire_on_commit=False,
    class_=AsyncSession,
)

# story #2461(§6 봉합③ part2, PO 승인 2026-08-05): 요청 경로(engine/async_session_factory)와
# 완전 분리된 전용 「워커풀」 — L2TriggerWorker의 advisory-lock 영구연결(finding #6) +
# embedding_backlog/workflow_sla_processor/workflow_handoff_watchdog/event_broker outbox의
# claim/finalize 세션(finding #5)이 여기로 옮겨간다. `pg_pubsub.listen_loop()`가 이미 쓰는
# "요청 풀 밖 전용 연결" 원칙과 같은 결 — 단 listen_loop은 raw 커넥션 1개, 이건 여러 워커가
# 나눠 쓰는 작은 풀(pool_size+max_overflow, 기본 2+1=3)이라는 차이만 있다.
# ⛔이 풀도 db_application_name()에 별도 suffix("worker")를 달아 pg_stat_activity에서
# 요청 세션(suffix 없음)·raw LISTEN(":listen")과 분리 집계되게 한다(SID f2fe1c5e/#2040 AC2
# 관례 재사용 — 이 풀의 실제 커넥션 점유를 "요청과 무관"함을 관측으로 증명하는 축).
worker_engine = create_async_engine(
    settings.database_url,
    pool_size=settings.worker_db_pool_size,
    max_overflow=settings.worker_db_max_overflow,
    pool_pre_ping=True,
    echo=settings.debug,
    hide_parameters=True,  # story #4741 — see _build_engine_kwargs
    connect_args={
        **({"statement_cache_size": 0} if settings.db_pgbouncer else {}),
        "server_settings": {"application_name": db_application_name("worker")},
    },
)
pool_holders.install(worker_engine, "worker")
abort_connection_on_invalidate(worker_engine)  # story 5138
worker_session_factory = async_sessionmaker(
    worker_engine,
    expire_on_commit=False,
    class_=AsyncSession,
)


def engine_outside_the_pools(like: AsyncEngine) -> AsyncEngine:
    """story 5226 — an engine to the same database as `like` that keeps no connection: each use opens one and closes it (`NullPool`).

    Only for the rare, short transaction that must be committed APART while its caller already holds a connection of a pool: taking a second place of that pool would let as many callers as the
    pool has places wait for each other. It costs a connect, and one connection of the database's own limit while it runs — never for something done at every request.
    A connection is opened by the very function the pool of `like` opens its own with, so whatever that pool was given (time limits · TLS · search path · name · PgBouncer) holds here too and
    cannot drift apart from it. What is hung on the pool itself is not part of that function: closing a broken connection at once (story 5138) is put on here."""
    apart = create_async_engine(like.url, poolclass=NullPool, creator=like.sync_engine.pool._creator, hide_parameters=like.sync_engine.hide_parameters)
    abort_connection_on_invalidate(apart)
    return apart


class Base(DeclarativeBase):
    pass


def _end_read_transaction_before_background(session: AsyncSession, background_tasks: BackgroundTasks | None) -> None:
    """story #4402 — a request's read transaction must not stay open while its background tasks run.

    FastAPI 0.136 runs this dependency's teardown (commit / close) only after the BackgroundTasks, and the commit before the
    response (commit_before_response) only touches sessions that wrote. A handler that commits and then reads
    (`db.refresh(...)`) left that read transaction idle in transaction — holding a pooled connection — for the whole
    background work (routers/events.py: a webhook dispatch waits up to ~33 s).

    This queues a task **first** in the request's BackgroundTasks (the dependency runs before the handler adds its own). When
    the background work starts — after the response has been sent, streaming bodies included — it ends the session's open
    transaction if the session did not write. Only when the handler added background work: a request without any is left
    exactly as before (no extra COMMIT anywhere near its headers — the #4389 read-request pin).

    COMMIT, not ROLLBACK: a rollback expires every loaded ORM object regardless of expire_on_commit, and a background task
    touching one would need an async refresh from a sync attribute access (MissingGreenlet). A read-only transaction has
    nothing to commit, and every session factory here uses expire_on_commit=False. A session that wrote (after the response
    started) is left to the teardown, as before.

    Not covered: a handler that returns a Response carrying its own separate BackgroundTask (FastAPI then does not attach the
    request's BackgroundTasks, so this task does not run) — the transaction ends at teardown, as before.
    """
    if background_tasks is None:  # called directly (scripts, tests), not as a FastAPI dependency
        return

    async def _end() -> None:
        from app.core.commit_before_response import COMMIT_FAILED_KEY, session_wrote

        if len(background_tasks.tasks) <= 1:  # only this task: no background work to wait out
            return
        if session.info.get(COMMIT_FAILED_KEY) or session_wrote(session) or not session.in_transaction():
            return
        try:
            await session.commit()
        except Exception:  # noqa: BLE001 — the response is already sent; the teardown still closes the session
            logging.getLogger(__name__).warning("ending the read transaction before background tasks failed", exc_info=True)

    background_tasks.add_task(_end)


# story 5120 — the routes whose work is MEANT to run long (scheduled cleanups · internal auth hooks): no statement time limit
STATEMENT_TIMEOUT_EXEMPT_PATH_PREFIXES: tuple[str, ...] = ("/api/v2/internal/",)


def apply_request_statement_timeout(session: AsyncSession, request: Request | None = None) -> bool:
    """story 5120 — give every transaction of this (person's request) session a statement time limit: `SET LOCAL statement_timeout` at the beginning of EACH transaction (the `after_begin` event — a commit in the
    middle of a request starts a new transaction, and `SET LOCAL` would be gone with the old one). Returns whether it was applied. Not applied when the setting is 0 or the request is an exempt (internal) route."""
    from sqlalchemy import event

    ms = int(settings.db_request_statement_timeout_ms)
    if ms <= 0:
        return False
    path = request.url.path if request is not None else ""
    if path.startswith(STATEMENT_TIMEOUT_EXEMPT_PATH_PREFIXES):
        return False
    if session.info.get(STATEMENT_TIMEOUT_APPLIED_KEY):
        return True  # already on this session: a second listener would send the same statement twice per transaction
    session.info[STATEMENT_TIMEOUT_APPLIED_KEY] = True

    @event.listens_for(session.sync_session, "after_begin")
    def _set_statement_timeout(_session, _transaction, connection) -> None:  # noqa: ANN001
        if _transaction.nested:
            return  # a SAVEPOINT lives inside the outer transaction, whose `SET LOCAL` already covers it (and a rolled-back savepoint does not undo the outer one): 13 of the 17 sends of a status change were this (story 5120 round-trip count)
        if session.info.get(STATEMENT_TIMEOUT_LIFTED_KEY):
            return  # a handler that asked for no limit (`lift_statement_timeout`): the next transaction begins with the database's own default
        connection.exec_driver_sql(f"SET LOCAL statement_timeout = {ms}")

    return True


STATEMENT_TIMEOUT_LIFTED_KEY = "_5120_statement_timeout_lifted"
STATEMENT_TIMEOUT_APPLIED_KEY = "_5120_statement_timeout_applied"


async def lift_statement_timeout(session: AsyncSession) -> None:
    """story 5120 — for the few person-started operations whose ONE statement may legitimately run longer than the request limit (deleting a whole organisation: a single `DELETE FROM organizations` cascades to
    every message and row of it): no limit for this transaction (`SET LOCAL statement_timeout = 0`) and for the transactions the session begins after it. Call it first, before the long statement."""
    from sqlalchemy import text

    session.info[STATEMENT_TIMEOUT_LIFTED_KEY] = True
    await session.execute(text("SET LOCAL statement_timeout = 0"))


async def get_db(background_tasks: BackgroundTasks = None, request: Request = None) -> AsyncGenerator[AsyncSession, None]:  # type: ignore[assignment]
    # story #4389 — the session is registered so CommitBeforeResponseMiddleware commits it (if it wrote) **before** the response
    # headers go out. This teardown still commits whatever is written after the response (BackgroundTasks · streaming bodies); if the
    # early commit failed (500 already sent), it rolls back instead of committing again.
    from app.core.commit_before_response import (
        COMMIT_FAILED_KEY,
        register_request_session,
    )

    async with async_session_factory() as session:
        register_request_session(session)
        apply_request_statement_timeout(session, request)  # story 5120
        _end_read_transaction_before_background(session, background_tasks)  # story #4402
        try:
            yield session
            if session.info.get(COMMIT_FAILED_KEY):
                await session.rollback()
            else:
                await session.commit()
        except Exception:
            await session.rollback()
            raise


async def get_worker_db(background_tasks: BackgroundTasks = None) -> AsyncGenerator[AsyncSession, None]:  # type: ignore[assignment]
    """story #2461(§6 봉합③ part2) — 배치워커 cron 엔드포인트(embed-backlog·workflow-sla·
    workflow-handoff-watchdog) 전용. 요청 primary 풀이 아니라 `worker_engine`에서 세션을
    뜬다 — FOR UPDATE SKIP LOCKED 락을 쥔 채 외부 서비스(Vertex AI 등)를 기다리는 구간이
    요청풀이 아닌 이 전용 풀에서만 소모되게 한다(embedding_backlog.py의 잔여 pool-hold를
    이 풀로 옮겨 해소 — PO 판단 2026-08-05, lease 마이그 불요·SKIP LOCKED dedup 보존)."""
    from app.core.commit_before_response import (
        COMMIT_FAILED_KEY,
        register_request_session,
    )

    async with worker_session_factory() as session:
        register_request_session(session)  # story #4389 — same as get_db
        _end_read_transaction_before_background(session, background_tasks)  # story #4402
        try:
            yield session
            if session.info.get(COMMIT_FAILED_KEY):
                await session.rollback()
            else:
                await session.commit()
        except Exception:
            await session.rollback()
            raise


async def get_read_db(background_tasks: BackgroundTasks = None, request: Request = None) -> AsyncGenerator[AsyncSession, None]:  # type: ignore[assignment]
    """Phase3(§6): 읽기 전용 세션 — DATABASE_URL_READ(읽기 복제본, 설정 時) 또는 primary(폴백 — 지금 prod).

    ⚠️ «read-your-writes lag 허용» 읽기(목록·대시보드·타인 데이터·집계)에만 쓴다 — 방금 쓴 걸
    즉시 조회하는 경로(POST 直後 GET 등)는 get_db(primary)를 유지해야 replica lag 로 «내 write 가
    안 보이는» 버그를 막는다. 라우터별 라우팅은 careful 판정(#2450).

    커밋하지 않는다(읽기 전용) — 예외 時 rollback, 정상 時 세션 정리만.
    """
    async with read_session_factory() as session:
        apply_request_statement_timeout(session, request)  # story 5120
        _end_read_transaction_before_background(session, background_tasks)  # story #4402
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
