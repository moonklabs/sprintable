"""까심 QA 후속(#1970 RC, 2026-07-08): fire_and_forget 근본fix가 pg_notify 4곳만 잡고
`conversation_webhook.py`/`dispatch_router.py`의 동일 취약 패턴(`asyncio.ensure_future`,
참조 미보관)을 놓쳤다 — 이 회귀 가드가 있었으면 자동으로 걸렸을 것.

정적 grep 가드: `backend/app` 전체에서 참조 미보관 fire-and-forget 패턴(`.create_task(`·
`ensure_future(`)이 허용 목록(main.py의 lifespan-tracked task·pg_pubsub.py의 fire_and_forget
구현 자체) 밖에 하나도 없어야 한다.
"""
from __future__ import annotations

import re
from pathlib import Path

_APP_DIR = Path(__file__).parent.parent / "app"

# main.py: task/l2_task 변수에 참조 보관 + lifespan finally에서 cancel()+await로 명시 추적(안전).
# pg_pubsub.py: fire_and_forget() 자체의 정석 구현(강한 참조 set 보관) + 그걸 설명하는 docstring.
# l2_trigger_worker.py: 실 호출 없음 — docstring이 "asyncio.create_task(...)" 문자열을 언급할 뿐.
# events.py/agent_gateway.py: story c4c72eb1 PR-A — get_task/shutdown_wait_task 모두 지역 변수에
# 참조 보관 후 asyncio.wait()로 즉시 경합·완료 대기하고 각 finally에서 cancel() — fire-and-forget
# 아닌 표준 "동시 대기" 패턴(#1970류 GC 조기수거 리스크 없음).
# realtime_main.py: story #2089(2026-07-25) — main.py lifespan의 부분집합. listen_task/
# redis_shadow_task/outbox_dispatcher_task 전부 지역변수 보관 + lifespan finally에서
# cancel()+await로 명시 추적 — main.py가 허용된 바로 그 패턴과 코드 대조로 동일함을 확認
# (fire_and_forget()으로 전환하면 Task를 안 돌려줘 명시적 cancel을 잃는다 — lifespan이
# engine.dispose() 前에 백그라운드 루프를 반드시 먼저 멈춰야 하는 순서를 못 지키게 되는
# 퇴행이라 전환하지 않았다). 이 안전성이 유지되는지는
# test_realtime_main_lifespan_shutdown_order.py가 실행으로 계속 지킨다.
# embedded_timers.py: story 4826 — the app's own server's job loops. run_embedded_timers keeps every task in a local list and `gather`s it, cancelling and awaiting each in its
# finally; start_embedded_timers returns the one task to the lifespan in main.py, which keeps it in embedded_timers_task and cancels + awaits it in ITS finally — not fire-and-forget;
# test_4826_embedded_timers.py runs the real lifespan: 28 loops up on start, all cancelled on stop.
# core/pool_holders.py: story #4864 — start_watch() returns the Task and main.py's lifespan keeps it in `pool_holders_task` and cancel()s it in the finally (the same tracked pattern as main.py's other
# loops); the file itself holds no unreferenced task.
# services/wp_pipe_registry.py: story 5153 — every task the registry makes is kept and cancelled: the sweeper in `self._sweeper` (stopped in aclose()), a side's reader/writer in `pipe.tasks`
# (cancelled by the pipe's one close step), the socket-closing helpers in `self._bg` (a strong-reference set that drops each on completion — the same shape as fire_and_forget). fire_and_forget()
# is not used here because it hands back no Task, and the pipe's close step has to cancel its own reader and writer.
# services/wp_pipe_guard.py: story 5153 (session exchange 10b-1) — the guard's one loop task is kept in `self._task`, cancelled and awaited in `aclose()` (which the lifespan calls), and its done-callback
# restarts it at most once; the file makes no other task. test_5153_wp_guard_core.py runs start / die / restart / aclose.
# routers/wp_host_stream.py: story 5153 (session exchange 10b-3a) — the one task of a host-stream response (the reader's «left» watcher) is held in a local, cancelled and awaited in the `finally` of the same
# response call before it returns; test_5153_wp_host_streams.py runs the reader leaving, the stall and the superseded end. The file makes no other task.
_ALLOWED_FILES = {
    _APP_DIR / "routers" / "wp_host_stream.py",
    _APP_DIR / "services" / "wp_pipe_registry.py",
    _APP_DIR / "services" / "wp_pipe_guard.py",
    _APP_DIR / "core" / "pool_holders.py",
    _APP_DIR / "services" / "embedded_timers.py",
    _APP_DIR / "main.py",
    _APP_DIR / "services" / "pg_pubsub.py",
    _APP_DIR / "services" / "l2_trigger_worker.py",
    _APP_DIR / "routers" / "events.py",
    _APP_DIR / "routers" / "agent_gateway.py",
    _APP_DIR / "realtime_main.py",
}
_PATTERN = re.compile(r"\.create_task\(|\bensure_future\(")


def test_no_unreferenced_create_task_or_ensure_future_outside_allowlist():
    violations = []
    for path in _APP_DIR.rglob("*.py"):
        if path in _ALLOWED_FILES:
            continue
        for lineno, line in enumerate(path.read_text().splitlines(), 1):
            if _PATTERN.search(line):
                violations.append(f"{path.relative_to(_APP_DIR)}:{lineno}: {line.strip()}")
    assert not violations, (
        "참조 미보관 fire-and-forget task 발견 — app.services.pg_pubsub.fire_and_forget()으로 "
        "전환 필요(GC 조기수거→커넥션 누수 재발, #1970 근본fix 취지):\n" + "\n".join(violations)
    )
