"""[SID:5153 · session exchange 10b-3a] The pipe line's start and stop in ONE place — what runs in this process while the pipe line is on, and nothing at all while it is off.

`start()` is called by the server's startup only when the line is on (`WP_PIPE_ENABLED` AND exactly one worker certain — `main._wp_pipe_line_on`); `stop()` by its shutdown. With the line off neither runs: there is no guard task, no stream
service, no registry (the registry object is made on first use only), and the host-stream route is not registered. The pieces:
  · the process registry (`wp_pipe_registry.registry()`, guard required),
  · the host-stream service (`wp_host_streams.HostStreams`),
  · the guard (`wp_pipe_guard.PipeGuard`) with the real query (`wp_pipe_db.guard_query`) — ONE supervised task, the only one this line starts.
The guard asks the database NOTHING while there is no open pipe and no open stream (a quiet server costs the database no statement), yet it stamps the registry's clock, so an offer is taken from the first period on.
"""

from __future__ import annotations

import asyncio

from app.services import wp_pipe_db
from app.services.wp_host_streams import HostStreams
from app.services.wp_pipe_guard import PipeGuard
from app.services.wp_pipe_registry import registry

_streams: HostStreams | None = None
_guard: PipeGuard | None = None


def host_streams() -> HostStreams | None:
    return _streams


def guard() -> PipeGuard | None:
    return _guard


def guard_task() -> asyncio.Task | None:
    return None if _guard is None else _guard._task  # noqa: SLF001 (a read for the tests and the diagnostics)


async def start(*, query=None) -> PipeGuard:
    """make the pieces and start the guard. Idempotent: a second call returns the guard that runs."""
    global _streams, _guard
    if _guard is not None:
        return _guard
    reg = registry()
    streams = HostStreams(reg)
    guard = PipeGuard(reg, query if query is not None else wp_pipe_db.guard_query, streams=streams)
    try:
        guard.start()
    except BaseException:  # nothing half-made is left behind: no globals, no task (the route then finds no service and answers like a missing path; an offer finds a registry that has no guard and is refused)
        await guard.aclose()
        await streams.aclose()
        raise
    _streams, _guard = streams, guard  # published only once the guard runs
    return guard


async def stop() -> None:
    """the process is going down: the guard's task is cancelled and awaited, every stream and every pipe is closed"""
    global _streams, _guard
    g, s = _guard, _streams
    _guard = None
    _streams = None
    if g is not None:
        await g.aclose()
    if s is not None:
        await s.aclose()
    await registry().aclose()
