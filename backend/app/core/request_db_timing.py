"""story #4332 — 요청 한 번의 DB 몫을 가른다: **풀 체크아웃 대기 ms · SQL 수 · SQL 합계 ms**.

왜: `/api/v2/gates`가 서버 로그 중앙 483ms인데, 같은 핸들러를 dev 데이터로 직접 돌리면 따뜻할 때 55~59ms(SQL 19개 · 40ms)였다.
남는 몫이 «연결을 기다림»(인스턴스당 풀 4 · 폴링이 계속 드나듦)인지 «풀 경로 왕복이 느림»인지 «조립»인지를 요청마다 로그로 가른다.

- SQL 수 · 합계: 엔진 cursor 이벤트(before/after_cursor_execute) — 요청 범위 contextvar에 더한다. SQLAlchemy async의 greenlet은
  드라이버 context를 그대로 쓴다(`gr_context = driver.gr_context`) — 요청 task의 contextvar가 보인다.
- 풀 대기: 풀 클래스 `_do_get`(연결 하나를 내줄 때까지 · 새 물리 연결이면 연결 시간 포함)을 잰다.
- 노출: 요청마다 로그 한 줄(`db_timing ...` · 키=값 · `DB_TIMING_LOG_ENABLED`일 때만 — 폴링 경로 때문에 양이 크다).
- 꺼져 있으면 비용 0(까디르 4697 ①): 풀 클래스 · cursor 리스너 · 미들웨어는 **엔진 · 앱을 만들 때 플래그가 켜진 경우에만** 단다
  (`timing_enabled()` · database.py · main.py). 꺼져 있으면 쿼리마다 perf_counter · conn.info · ContextVar 조회가 아예 없다.
- 요청 범위는 **응답 시작에서 닫는다**(②): 그 뒤 BackgroundTasks · 요청 중 떼어 낸 태스크의 SQL은 요청 수에 섞이지 않는다
  (닫힌 통계는 더하지 않고 · 남은 요청 task의 ContextVar는 비운다). 합계 시간도 응답 시작까지.
- 매칭 라우트가 없으면(404) 경로 원문 대신 고정 라벨(③ — URL 속 id가 로그에 남지 않게).
  **응답 헤더에는 싣지 않는다**(Server-Timing 0): SQL 수 · 처리 시간이 응답에 실리면 «남의 자원 vs 없는 자원»이 헤더로
  갈려 존재 여부가 샌다(test_2261_c3 참조 누출 0 절차가 잡음 · PR 4697 CI).

계측 실패는 요청에 영향 0(fail-open) — 모든 기록은 try 안에서만.
"""
from __future__ import annotations

import logging
import time
import weakref
from contextvars import ContextVar
from typing import Any

from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.pool import AsyncAdaptedQueuePool

logger = logging.getLogger("app.db_timing")


UNMATCHED_ROUTE_LABEL = "<unmatched>"


def timing_enabled() -> bool:
    """엔진 · 미들웨어를 만들 때 읽는다(꺼져 있으면 계측 장치를 아예 안 단다)."""
    from app.core.config import settings
    return bool(settings.db_timing_log_enabled)


class _Stats:
    __slots__ = ("sql_n", "tx_n", "sql_ms", "wait_ms", "checkouts", "closed")

    def __init__(self) -> None:
        self.sql_n = 0
        self.tx_n = 0
        self.sql_ms = 0.0
        self.wait_ms = 0.0
        self.checkouts = 0
        self.closed = False


def _open_stats() -> _Stats | None:
    stats = _current.get()
    return stats if stats is not None and not stats.closed else None


_current: ContextVar[_Stats | None] = ContextVar("request_db_timing", default=None)
_instrumented: "weakref.WeakSet[Engine]" = weakref.WeakSet()


def current_stats() -> _Stats | None:
    return _current.get()


def begin() -> tuple[_Stats, Any]:
    """요청 범위를 연다(테스트 · 미들웨어). 돌려받은 토큰으로 `end`."""
    stats = _Stats()
    return stats, _current.set(stats)


def end(token: Any) -> None:
    _current.reset(token)


class TimedAsyncAdaptedQueuePool(AsyncAdaptedQueuePool):
    """연결을 내줄 때까지(대기 + 필요하면 새 연결)를 요청 범위에 더한다. 동작은 부모와 같다."""

    def _do_get(self):  # noqa: ANN202 — SQLAlchemy 내부 서명 그대로
        start = time.perf_counter()
        try:
            return super()._do_get()
        finally:
            stats = _open_stats()
            if stats is not None:
                stats.wait_ms += (time.perf_counter() - start) * 1000
                stats.checkouts += 1


def instrument_engine(sync_engine: Engine) -> None:
    """엔진 하나에 SQL 수 · 시간 이벤트를 단다(같은 엔진에 두 번 달지 않는다)."""
    if sync_engine in _instrumented:
        return
    _instrumented.add(sync_engine)

    @event.listens_for(sync_engine, "before_cursor_execute")
    def _before(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
        conn.info["db_timing_t0"] = time.perf_counter()

    @event.listens_for(sync_engine, "after_cursor_execute")
    def _after(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
        stats = _open_stats()
        t0 = conn.info.pop("db_timing_t0", None)
        if stats is not None and t0 is not None:
            stats.sql_n += 1
            stats.sql_ms += (time.perf_counter() - t0) * 1000

    # story 5120 — `sql_n` does not count the round trips of BEGIN · COMMIT · ROLLBACK (the driver sends them outside cursor execution), yet each is one trip to the
    # database. `tx_n` counts them (one per begin · commit · rollback of a connection), so «statements» and «trips» can be told apart on the same log line.
    def _count_tx(conn) -> None:  # noqa: ANN001
        stats = _open_stats()
        if stats is not None:
            stats.tx_n += 1

    for _name in ("begin", "commit", "rollback"):
        event.listen(sync_engine, _name, _count_tx)

    @event.listens_for(sync_engine, "handle_error")
    def _error(ctx):  # noqa: ANN001 — 실패한 문장도 센다(시간은 실패까지)
        conn = ctx.connection
        stats = _open_stats()
        t0 = conn.info.pop("db_timing_t0", None) if conn is not None else None
        if stats is not None and t0 is not None:
            stats.sql_n += 1
            stats.sql_ms += (time.perf_counter() - t0) * 1000


def instrument_if_enabled(sync_engine: Engine) -> bool:
    """플래그가 켜진 경우에만 리스너를 단다(까디르 4697 ① · 꺼져 있으면 비용 0). 달았으면 True."""
    if not timing_enabled():
        return False
    instrument_engine(sync_engine)
    return True


def engine_pool_kwargs() -> dict[str, Any]:
    """엔진 kwargs의 풀 클래스 몫 — 플래그가 켜진 경우에만 계측 풀."""
    return {"poolclass": TimedAsyncAdaptedQueuePool} if timing_enabled() else {}


class _SkipLog(Exception):
    pass


class RequestDbTimingMiddleware:
    """순수 ASGI — BaseHTTPMiddleware는 핸들러를 다른 task에서 돌려 contextvar가 끊길 수 있다."""

    def __init__(self, app) -> None:  # noqa: ANN001
        self.app = app

    async def __call__(self, scope, receive, send):  # noqa: ANN001
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        stats, token = begin()
        start = time.perf_counter()
        status = 500
        total_ms: float | None = None
        try:
            # 응답은 손대지 않고 그대로 보낸다(헤더 0) — 상태 코드만 로그용으로 읽는다.
            async def send_and_capture(message):  # noqa: ANN001
                nonlocal status, total_ms
                if message.get("type") == "http.response.start":
                    status = message.get("status", status)
                    # ② 응답 시작 = 요청 몫의 끝. 이 뒤(BackgroundTasks · 떼어 낸 태스크)의 SQL은 세지 않는다.
                    total_ms = (time.perf_counter() - start) * 1000
                    stats.closed = True
                    _current.set(None)
                await send(message)

            await self.app(scope, receive, send_and_capture)
        finally:
            try:
                from app.core.config import settings  # 읽는 때에 본다(테스트가 값을 바꿀 수 있게)

                if not settings.db_timing_log_enabled:
                    raise _SkipLog
                stats.closed = True
                if total_ms is None:  # 응답을 시작하지 못하고 끝남(예외)
                    total_ms = (time.perf_counter() - start) * 1000
                route = scope.get("route")
                # ③ 매칭 라우트가 없으면 원문 경로(속 id)를 남기지 않는다.
                path = getattr(route, "path", None) or UNMATCHED_ROUTE_LABEL
                logger.info(
                    "db_timing method=%s path=%s status=%s total_ms=%.1f wait_ms=%.1f checkouts=%d sql_n=%d tx_n=%d sql_ms=%.1f app_ms=%.1f",
                    scope.get("method"), path, status, total_ms, stats.wait_ms, stats.checkouts, stats.sql_n, stats.tx_n,
                    stats.sql_ms, max(total_ms - stats.sql_ms - stats.wait_ms, 0.0),
                )
            except _SkipLog:
                pass
            except Exception:  # noqa: BLE001
                pass
            end(token)
