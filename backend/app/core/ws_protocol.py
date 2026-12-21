"""uvicorn's WebSocket protocol, with one difference: the work-space pipe's route never negotiates compression (story 5153, PO ruling 2026-12-09).

Why: a pipe carries only bytes the two ends encrypted for each other — there is nothing to compress, and every connection that negotiates permessage-deflate holds
deflate state and spends CPU on the shared server. Android's OkHttp (what React Native uses there) offers the extension on every upgrade and the app cannot switch that
off, so the refusal has to be the server's: the 101 answer carries no `Sec-WebSocket-Extensions` and the connection runs uncompressed. Every OTHER WebSocket route
(the chat hub) negotiates exactly as before — uvicorn's `--ws-per-message-deflate` default (on) is left alone.

How: uvicorn's websockets protocol reads the request's path in `process_request` and the library settles the extensions afterwards, in `process_extensions`, on the same
protocol object; so this class remembers whether the path is the pipe's and answers «no extension» for it. It is chosen by `--ws app.core.ws_protocol:PipeAwareWebSocketProtocol`
in backend/Dockerfile's CMD (tests/test_5153_ws_limits_start_command.py runs that line). Ways of starting the app that do not carry that flag (docker-compose.yml for
local development, the E2E job in .github/workflows/ci.yml) keep uvicorn's own protocol and so still negotiate on the pipe's route.
"""

from urllib.parse import unquote

from uvicorn.protocols.websockets.websockets_impl import WebSocketProtocol

PIPE_PATH_PREFIX = "/wp/v1/pipe/"  # the pipe route's path (app/routers/wp_pipe.py); a test holds the two together


def is_pipe_target(target: str) -> bool:
    """is this request target the pipe route? Judged the way uvicorn builds the routing path: the query cut off, percent-escapes decoded once (`/%77p/v1/pipe/…` reaches the pipe route too).
    The target is route-local — uvicorn ADDS its root path afterwards, it is not in the target — and the pipe route is registered at the application's top level (a test reads the real
    app's routes), so no prefix is added here."""
    return unquote(target.partition("?")[0]).startswith(PIPE_PATH_PREFIX)


class PipeAwareWebSocketProtocol(WebSocketProtocol):
    _pipe_path = False

    async def process_request(self, path, request_headers):
        self._pipe_path = is_pipe_target(path)
        return await super().process_request(path, request_headers)

    def process_extensions(self, headers, available_extensions):
        if self._pipe_path:
            return None, []  # an offer is simply not taken: no response header, no extension
        return super().process_extensions(headers, available_extensions)
