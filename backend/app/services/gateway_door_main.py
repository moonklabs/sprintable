"""story 5216 (S7c-2) — the session door's PROCESS: the descriptors, the channel, the request loop, the revoke pump (contracts/session-door-v1.md §1 · §4 · §7).

Nothing starts unless `WP_DOOR_FD` is set (the supervisor gives the server one socket of a `socketpair` and, on `WP_KEY_FD`, a pipe with the 32 key bytes; every other deployment is byte-identical).
What this module does:
  · reads the key from its pipe ONCE and closes the pipe; the identities of the two ends are the pids (the server's own and its parent's — no kernel call, §2.3);
  · `ServerChannel` + `FrameReader` do the bytes; the first push after the channel is open is `ready` with a fresh `server_gen_id`; a request before it is `not_ready` (the handler);
  · ONE request in flight: a record that arrives while an answer is still being made closes the door (R7) — it is read while the answer is made, so «concurrent» is seen, not guessed;
  · the revoke pump: every `PUMP_INTERVAL_S` it reads this host's open outbox lines (written in the same transaction as the revocation, so already committed), pushes each as `revoke`, and marks them
    delivered only AFTER the write to the door went through (a push that is lost is caught up by `snapshot`; a line whose mark failed is pushed again — the supervisor's live revoke is idempotent);
  · ANY channel error, an end of the socket, an unexpected failure = the door closes whole (§7): the key is erased, the socket closed, the process asked to end so the supervisor starts a fresh one.
No token, key or request text reaches a log: a log line carries the class of an error or a short reason word.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import signal
import socket
from typing import Any, Callable, Mapping

from sqlalchemy.ext.asyncio import AsyncSession

from app.services import gateway_door_ops as door_ops
from app.services.pg_pubsub import fire_and_forget
from app.services.gateway_door_channel import RECORD_PAYLOAD_MAX, DoorChannelError, FrameReader, ServerChannel, encode_frame, identity
from app.services.gateway_door_handler import Answer, Connection, DoorHandler

log = logging.getLogger(__name__)

ENV_DOOR_FD, ENV_KEY_FD = "WP_DOOR_FD", "WP_KEY_FD"
KEY_LEN = 32
READ_PIECE = 65_536                 # the page: the door is read in pieces of at most 64 KiB
PUMP_INTERVAL_S = 1.0               # provisional: the page asks the supervisor to catch up by `snapshot` within 5 s, so a push every second is well inside it
PUMP_BATCH = 100


def _json(message: Mapping[str, Any]) -> bytes:
    return json.dumps(message, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def fds_from_env(env: Mapping[str, str]) -> tuple[int, int] | None:
    """`(door_fd, key_fd)` when the process was started as the door, else None. A set but unreadable pair is an error, not «off» (a half-wired door must not look like a plain server)"""
    raw = env.get(ENV_DOOR_FD)
    if not raw:
        return None
    try:
        door, key = int(raw), int(env[ENV_KEY_FD])
    except (KeyError, ValueError):
        raise DoorChannelError("bad_fds") from None
    if door < 3 or key < 3 or door == key:
        raise DoorChannelError("bad_fds")
    return door, key


def read_key(fd: int) -> bytes:
    """the 32 key bytes the supervisor wrote, then the pipe is closed (the parent's copy of the key was dropped by the parent)"""
    with os.fdopen(fd, "rb", closefd=True) as pipe:
        key = pipe.read(KEY_LEN)
    if len(key) != KEY_LEN:
        raise DoorChannelError("bad_key")
    return key


class DoorServer:
    def __init__(self, sock: socket.socket, key: bytes, *, session_factory: Callable[[], AsyncSession], pid: int | None = None, ppid: int | None = None,
                 pump_interval: float = PUMP_INTERVAL_S, handler: DoorHandler | None = None) -> None:
        self._sock = sock
        self._ch = ServerChannel(key, id_server=identity(os.getpid() if pid is None else pid), id_supervisor=identity(os.getppid() if ppid is None else ppid))
        self._frames = FrameReader()
        self._sf = session_factory
        self._handler = handler or DoorHandler(session_factory)
        self._conn = Connection()
        self._interval = pump_interval
        self._writer: asyncio.StreamWriter | None = None
        self._send_lock = asyncio.Lock()
        self._answer_task: asyncio.Task | None = None
        self._busy = False                 # a request is in flight from the moment it is read until its answer is WRITTEN (cleared at the write, before anything can wait)
        self._pump_task: asyncio.Task | None = None
        self._ready_sent = False
        self._reason: str | None = None
        self.server_gen_id: str | None = None

    # ── the way a door ends: once, whole ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    def _end(self, reason: str) -> None:
        if self._reason is None:
            self._reason = reason
        self._ch.close(reason)                                        # the key is erased with the channel
        if self._writer is not None:
            self._writer.close()                                      # a read that waits ends with it

    async def _send(self, payload: bytes | None = None, *, raw: bytes | None = None, answered: bool = False) -> None:
        """one record (sealed under the lock so the numbers and the writes are in the same order) or one raw handshake message. `answered`: this record is the answer of the request in flight —
        the request is over at the WRITE (the supervisor can only read the answer after it), before anything here can wait, so the next request is never taken for a concurrent one"""
        assert self._writer is not None
        async with self._send_lock:
            message = raw if raw is not None else self._ch.seal(payload or b"")
            self._writer.write(encode_frame(message))
            if answered:
                self._busy = False
            await self._writer.drain()

    # ── the loop ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    async def run(self) -> str:
        """runs until the door closes; returns the short reason word. Never raises."""
        try:
            reader, self._writer = await asyncio.open_connection(sock=self._sock)
            await self._send(raw=self._ch.start())
            while True:
                data = await reader.read(READ_PIECE)
                if not data:
                    raise DoorChannelError("eof")
                for message in self._frames.feed(data):
                    got = self._ch.receive(message)
                    for out in got.to_send:
                        await self._send(raw=out)
                    if self._ch.open and not self._ready_sent:
                        await self._push_ready()
                    for payload in got.payloads:
                        if self._busy:
                            raise DoorChannelError("concurrent_request")       # R7: a second request before the answer
                        self._busy = True
                        self._answer_task = fire_and_forget(self._answer(payload))
        except DoorChannelError as e:
            self._end(e.reason)
        except (OSError, asyncio.IncompleteReadError, ConnectionError) as e:
            self._end(f"io_{type(e).__name__}")
        except asyncio.CancelledError:
            self._end("cancelled")
            raise
        except Exception as e:                                          # noqa: BLE001 — the door never goes on after something nobody expected
            log.error("door failed: %s", type(e).__name__)
            self._end("internal")
        finally:
            await self._stop_tasks()
            self._end("closed")
            if self._writer is not None:
                try:
                    await self._writer.wait_closed()
                except Exception:                                       # noqa: BLE001
                    pass
        return self._reason or "closed"

    def shutdown(self) -> None:
        """the synchronous end: the key erased and the socket closed, whether or not `run` ever began (a task cancelled before its first step never reaches `run`'s own cleanup). Safe to call twice."""
        self._end("closed")
        try:
            self._sock.close()
        except OSError:
            pass

    async def _stop_tasks(self) -> None:
        for t in (self._pump_task, self._answer_task):
            if t is not None and not t.done() and t is not asyncio.current_task():
                t.cancel()
                try:
                    await t
                except (asyncio.CancelledError, Exception):             # noqa: BLE001 — they are gone either way
                    pass

    async def _push_ready(self) -> None:
        self.server_gen_id = secrets.token_hex(16)
        await self._send(_json({"v": 1, "push": "ready", "server_gen_id": self.server_gen_id}))
        self._ready_sent = True
        self._conn.ready = True
        self._pump_task = fire_and_forget(self._pump())

    async def _answer(self, payload: bytes) -> None:
        try:
            answer: Answer = await self._handler.handle(self._conn, payload)
            if answer.close:
                self._end("request_refused")
                return
            if answer.response is not None:
                body = _json(answer.response)
                if len(body) > RECORD_PAYLOAD_MAX:                      # an answer the door cannot carry: the page's closed words have none for it but `internal`
                    body = _json({"v": 1, "id": answer.response.get("id"), "ok": False, "err": "internal"})
                await self._send(body, answered=True)
        except DoorChannelError as e:
            self._end(e.reason)
        except OSError as e:
            self._end(f"io_{type(e).__name__}")
        except asyncio.CancelledError:
            raise
        except Exception as e:                                          # noqa: BLE001
            log.error("door answer failed: %s", type(e).__name__)
            self._end("internal")
        finally:
            self._busy = False

    # ── the revoke pump ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    async def _pump(self) -> None:
        try:
            while True:
                await asyncio.sleep(self._interval)
                host = self._conn.host_id
                if host is None:
                    continue                                              # no host has spoken yet: there is no line to push for
                await self.pump_once(host)
        except DoorChannelError as e:
            self._end(e.reason)
        except OSError as e:
            self._end(f"io_{type(e).__name__}")
        except asyncio.CancelledError:
            raise
        except Exception as e:                                          # noqa: BLE001
            log.error("door pump failed: %s", type(e).__name__)
            self._end("internal")

    async def pump_once(self, host_id: str) -> int:
        """push this host's open lines, then mark the ones that were written. A database failure is logged and tried again on the next turn; a failure to WRITE closes the door."""
        try:
            async with self._sf() as db:
                lines = await door_ops.open_revokes(db, host_id=host_id, limit=PUMP_BATCH)
        except Exception as e:                                          # noqa: BLE001
            log.error("door pump read failed: %s", type(e).__name__)
            return 0
        sent: list[int] = []
        for line in lines:
            await self._send(_json({"v": 1, "push": "revoke", "binding_id": line["binding_id"], "pin_id": line["pin_id"], "generation": line["generation"]}))
            sent.append(line["outbox_id"])
        if sent:
            try:
                async with self._sf() as db:
                    await door_ops.mark_revokes_delivered(db, host_id=host_id, outbox_ids=sent)
                    await db.commit()
            except Exception as e:                                      # noqa: BLE001 — the lines stay open and go out once more: the supervisor's live revoke is idempotent
                log.error("door pump mark failed: %s", type(e).__name__)
        return len(sent)


def start_from_env(env: Mapping[str, str] | None = None, *, session_factory: Callable[[], AsyncSession] | None = None, on_end: Callable[[str], None] | None = None,
                   on_built: Callable[[DoorServer], None] | None = None) -> asyncio.Task | None:
    """the lifespan hook: None when `WP_DOOR_FD` is not set (nothing is read, opened or imported beyond this module); else the task of the running door. When the door ends, `on_end(reason)` runs —
    by default the process is asked to stop (SIGTERM), so the supervisor starts a new one with a new key (§7)."""
    fds = fds_from_env(os.environ if env is None else env)
    if fds is None:
        return None
    door_fd, key_fd = fds
    key = read_key(key_fd)
    sock = socket.socket(fileno=door_fd)
    sock.setblocking(False)
    if session_factory is None:
        from app.core.database import async_session_factory as session_factory     # noqa: PLC0415 — only a door process opens the database for this

    server = DoorServer(sock, key, session_factory=session_factory)
    if on_built is not None:
        on_built(server)                                                 # (a test's way to look at what was built)

    async def _run() -> None:
        reason = await server.run()
        log.warning("session door closed: %s", reason)
        (on_end or _stop_process)(reason)

    task = fire_and_forget(_run())
    assert task is not None                                              # (a running loop is a precondition of this function)
    task.add_done_callback(lambda _t: server.shutdown())                 # also when the task is cancelled before it ever ran
    return task


def _stop_process(_reason: str) -> None:
    os.kill(os.getpid(), signal.SIGTERM)
