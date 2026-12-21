"""[SID:5153 · session exchange 10b-3a] `GET /api/v2/desktop/relay/wp/stream` — the line the main computer opens (device token) to hear «a phone wants a pipe». See `services/wp_host_streams`.

Registered only while the pipe line is on (`WP_PIPE_ENABLED` AND one worker certain): otherwise the route does not exist and the answer is the same as for any path the server does not have. When it is on, every
refusal of an UNauthenticated or no-longer-valid caller is that same answer (404 `{"detail":"Not Found"}`) — a caller with no live device token cannot tell «on» from «off». Only a caller whose token IS live is
told the truth about a limit (429 · 503, no body). The response is `text/event-stream`, `Cache-Control: no-store`, written by a small ASGI response of our own so that a reader that takes no bytes for 10 s is closed.
Nothing here reads or writes a relay command row (the legacy `/relay/stream` is not touched).
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Request
from sqlalchemy import select
from starlette.responses import JSONResponse, Response

from app.core.database import async_session_factory
from app.models.desktop_relay import DesktopDeviceToken
from app.services import desktop_relay as relay
from app.services import remote_control, wp_pipe_wiring
from app.services.wp_host_streams import BEAT_LINE, HEARTBEAT_S, OPEN_LINE, TICK_S, WRITE_STALL_S, HostStreams, Stream, StreamLimit, StreamUnavailable

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v2/desktop", tags=["wp-pipe"])

LOOKUP_BUDGET_S = 3.0  # the token lookup (a database read) — a slow database is a refusal like any other, never a 500
_BEARER = "bearer "
_HEADERS = {"cache-control": "no-store", "x-accel-buffering": "no"}


def _not_found() -> Response:
    """byte for byte what the server answers for a path it does not have"""
    return JSONResponse({"detail": "Not Found"}, status_code=404)


async def _host(token_header: str | None) -> tuple[str, str] | None:
    """(setup id, token-row id) of a live device token of a computer whose organization has the switch on — None for anything else"""
    if not token_header or token_header[: len(_BEARER)].lower() != _BEARER:
        return None
    token = token_header[len(_BEARER):].strip()
    async with async_session_factory() as db:
        setup = await relay.device_for_token(db, token)
        if setup is None or setup.org_id is None:
            return None
        token_id = (await db.execute(select(DesktopDeviceToken.id).where(DesktopDeviceToken.token_hash == relay._hash(token), DesktopDeviceToken.revoked_at.is_(None)))).scalar_one_or_none()
        if token_id is None or not await remote_control.is_enabled(db, setup.org_id):
            return None
        return str(setup.id), str(token_id)


class HostStreamResponse(Response):
    """the SSE line: a first byte at once, the box's frames as they come, a comment when quiet, the final frame when the stream ends; a send that takes longer than `WRITE_STALL_S` ends the line"""

    media_type = "text/event-stream"

    def __init__(self, service: HostStreams, stream: Stream) -> None:
        # (no `content`: a base `Response` made with `content=b""` declares `Content-Length: 0`, and the server then refuses every byte that follows — the headers are written by hand)
        self.status_code = 200
        self.background = None
        self.body = b""
        self.raw_headers = [(b"content-type", b"text/event-stream; charset=utf-8"), (b"cache-control", b"no-store"), (b"x-accel-buffering", b"no")]
        self._svc = service
        self._st = stream

    async def __call__(self, scope, receive, send) -> None:
        svc, st = self._svc, self._st
        watcher = asyncio.get_running_loop().create_task(self._watch(receive))

        async def bounded(message: dict) -> bool:
            """EVERY send — the head, each frame, the last empty chunk — goes through here: a reader that takes nothing for `WRITE_STALL_S` ends the line (and its place and memory are given back)"""
            try:
                await asyncio.wait_for(send(message), WRITE_STALL_S)
                return True
            except asyncio.TimeoutError:
                svc.drop(st, "write_stalled")
                return False
            except Exception:
                svc.drop(st, "write_failed")
                return False

        async def put(data: bytes) -> bool:
            return await bounded({"type": "http.response.body", "body": data, "more_body": True})

        try:
            if not await bounded({"type": "http.response.start", "status": 200, "headers": self.raw_headers}):
                return
            if not await put(OPEN_LINE):
                return
            last_write = asyncio.get_running_loop().time()
            while True:
                frames = svc.drain(st)
                for f in frames:
                    if not await put(f):
                        return
                    last_write = asyncio.get_running_loop().time()
                if st.closed and not st.control:
                    break
                if frames:
                    continue
                st.wake.clear()
                if st.closed or svc.drain_pending(st):
                    continue
                try:
                    await asyncio.wait_for(st.wake.wait(), TICK_S)
                except asyncio.TimeoutError:
                    now = asyncio.get_running_loop().time()
                    if now - last_write >= HEARTBEAT_S:
                        if not await put(BEAT_LINE):
                            return
                        last_write = now
                    svc.tick(st)  # the guard's clock: a service whose guard stopped closes its streams
            await bounded({"type": "http.response.body", "body": b"", "more_body": False})
        finally:
            watcher.cancel()
            await asyncio.gather(watcher, return_exceptions=True)
            svc.release(st)

    async def _watch(self, receive) -> None:
        try:
            while True:
                msg = await receive()
                if msg.get("type") == "http.disconnect":
                    self._svc.drop(self._st, "disconnected")
                    return
        except asyncio.CancelledError:
            raise
        except Exception:
            self._svc.drop(self._st, "disconnected")


@router.get("/relay/wp/stream", include_in_schema=False)
async def wp_host_stream(request: Request) -> Response:
    svc = wp_pipe_wiring.host_streams()
    if svc is None:  # (the route is registered only with the line on; a request that comes between startup and the wiring is the same not-found)
        return _not_found()
    try:
        who = await asyncio.wait_for(_host(request.headers.get("authorization")), LOOKUP_BUDGET_S)
    except Exception:  # a database error or a slow lookup is a refusal like any other — never a 500
        who = None
    if who is None:
        return _not_found()
    try:
        stream = svc.open(*who)
    except StreamLimit:
        return Response(status_code=429, headers=dict(_HEADERS))
    except StreamUnavailable:
        return Response(status_code=503, headers={**_HEADERS, "retry-after": "5"})
    return HostStreamResponse(svc, stream)
