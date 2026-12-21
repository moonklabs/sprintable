"""story 5216 (S7c-2) — the session door's PROCESS, judged from the supervisor's side (real PG, a real socketpair).

The supervisor here is a stand-in built from the contract test's own reference functions (hello · proof · direction key · record · frame), so the server's channel code is judged by code it did not write.
It speaks to `DoorServer` over a `socketpair`; the database is the real one (the handler's requests and the revoke outbox). The kernel's view of the other end (the pid the supervisor really has) is not
measured here: the identities are given by the test, as the contract's vectors give them.
"""
from __future__ import annotations

import asyncio
import json
import os
import socket
import struct
import uuid

import pytest

from app.services import gateway_door_main as gdm
from app.services import gateway_door_ops as door_ops
from tests import test_5153_session_door_contract as ref
from tests.test_4752_account_delete_realdb import _close, _world
from tests.test_5216_gateway_approval_realdb import _REAL_DB_URL, _dispose_global_engine_after_test, anyio_backend  # noqa: F401  (fixtures)

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real PG (PARITY/ALEMBIC_DATABASE_URL) needed"),
    pytest.mark.anyio,
]

KEY = bytes(range(32))
PID_SRV, PID_SUP = 4242, 4141
ID_SRV, ID_SUP = ref.ident(PID_SRV), ref.ident(PID_SUP)


class Supervisor:
    """the other end: it opens the channel the way the page says and then sends and reads records"""

    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.reader: asyncio.StreamReader | None = None
        self.writer: asyncio.StreamWriter | None = None
        self.k_send = self.k_recv = b""
        self.seq_out = self.seq_in = 0

    async def connect(self):
        self.reader, self.writer = await asyncio.open_connection(sock=self.sock)

    async def _frame(self, timeout: float = 10.0) -> bytes:
        (n,) = struct.unpack(">I", await asyncio.wait_for(self.reader.readexactly(4), timeout))
        return await asyncio.wait_for(self.reader.readexactly(n), timeout)

    async def open(self, *, key: bytes = KEY):
        n_sup = os.urandom(32)
        self.writer.write(ref.frame(ref.hello(n_sup)))
        srv_hello = await self._frame()
        assert srv_hello[0] == ref.T_HELLO
        n_srv = srv_hello[2:]
        srv_proof = await self._frame()
        assert srv_proof == ref.proof(key, "server", n_sup, n_srv, ID_SRV, ID_SUP)
        self.writer.write(ref.frame(ref.proof(key, "supervisor", n_srv, n_sup, ID_SRV, ID_SUP)))
        self.k_send = ref.direction_key(key, "sup2srv", n_srv, n_sup, ID_SRV, ID_SUP)
        self.k_recv = ref.direction_key(key, "srv2sup", n_srv, n_sup, ID_SRV, ID_SUP)
        await self.writer.drain()

    def record_bytes(self, payload: bytes) -> bytes:
        rec = ref.record(self.k_send, self.seq_out, payload)
        self.seq_out += 1
        return ref.frame(rec)

    async def send(self, message: dict):
        self.writer.write(self.record_bytes(json.dumps(message, separators=(",", ":")).encode()))
        await self.writer.drain()

    async def read(self, timeout: float = 10.0) -> dict:
        rec = await self._frame(timeout)
        assert rec[0] == ref.T_RECORD
        seq, n = struct.unpack(">QI", rec[1:13])
        payload, tag = rec[13:13 + n], rec[13 + n:]
        assert seq == self.seq_in and tag == ref.mac(self.k_recv, rec[:13], payload), "the server's record is numbered and MACed as the page says"
        self.seq_in += 1
        return json.loads(payload)

    async def closed(self, timeout: float = 10.0) -> bool:
        """True when the server's end is closed (EOF) within the time; reads and drops anything it still sends"""
        try:
            while True:
                data = await asyncio.wait_for(self.reader.read(65536), timeout)
                if not data:
                    return True
        except (asyncio.TimeoutError, ConnectionError):
            return False


async def _door(w, *, pump_interval: float = 0.05, key: bytes = KEY, session_factory=None):
    a, b = socket.socketpair()
    a.setblocking(False)
    b.setblocking(False)
    server = gdm.DoorServer(a, key, session_factory=session_factory or w.Session, pid=PID_SRV, ppid=PID_SUP, pump_interval=pump_interval)
    task = asyncio.create_task(server.run())
    sup = Supervisor(b)
    await sup.connect()
    return server, task, sup


async def _open(w, **kw):
    server, task, sup = await _door(w, **kw)
    await sup.open()
    ready = await sup.read()
    return server, task, sup, ready


async def test_01_the_door_opens_says_ready_once_and_answers_a_request_with_the_requests_id():
    engine, w = await _world()
    try:
        server, task, sup, ready = await _open(w)
        assert set(ready) == {"v", "push", "server_gen_id"} and ready["push"] == "ready" and len(ready["server_gen_id"]) == 32 and ready["server_gen_id"] == server.server_gen_id
        int(ready["server_gen_id"], 16)
        await sup.send({"v": 1, "id": 7, "op": "snapshot", "args": {"host_id": "h-door-1"}})
        ans = await sup.read()
        assert ans["id"] == 7 and ans["ok"] is True and ans["result"]["bindings"] == []
        await sup.send({"v": 1, "id": 8, "op": "nope", "args": {}})
        assert (await sup.read()) == {"v": 1, "id": 8, "ok": False, "err": "unknown_op"}
        # nothing else was pushed: `ready` is said ONCE (no second one arrives in the time the pump has run many turns)
        with pytest.raises(asyncio.TimeoutError):
            await sup.read(timeout=0.4)
        sup.writer.close()
        assert await task == "eof"
        assert server._pump_task.done() and server._answer_task.done(), "nothing the door started is left running when it closes"
    finally:
        await _close(engine, w)


async def test_02_a_new_start_has_a_new_gen_id_and_a_wrong_key_closes_before_ready():
    engine, w = await _world()
    try:
        s1, t1, sup1, r1 = await _open(w)
        s2, t2, sup2, r2 = await _open(w)
        assert r1["server_gen_id"] != r2["server_gen_id"]
        for sup, t in ((sup1, t1), (sup2, t2)):
            sup.writer.close()
            await t
        # a supervisor that proves with ANOTHER key: the server refuses its PROOF and never says ready
        server, task, sup = await _door(w)
        n_sup = os.urandom(32)
        sup.writer.write(ref.frame(ref.hello(n_sup)))
        n_srv = (await sup._frame())[2:]
        await sup._frame()                                         # the server's PROOF
        sup.writer.write(ref.frame(ref.proof(bytes(32), "supervisor", n_srv, n_sup, ID_SRV, ID_SUP)))
        assert await task == "bad_proof"
        assert await sup.closed()
        assert server.server_gen_id is None, "no ready was said"
        assert server._ch._key is None, "the key was erased"
    finally:
        await _close(engine, w)


async def test_03_a_second_request_before_the_answer_closes_the_door_with_no_more_answers():
    engine, w = await _world()
    try:
        server, task, sup, _ = await _open(w)
        sup.writer.write(sup.record_bytes(json.dumps({"v": 1, "id": 1, "op": "snapshot", "args": {"host_id": "h-door-3"}}).encode()) +
                         sup.record_bytes(json.dumps({"v": 1, "id": 2, "op": "snapshot", "args": {"host_id": "h-door-3"}}).encode()))
        await sup.writer.drain()
        assert await task == "concurrent_request"
        assert await sup.closed()
        assert server._ch.closed and server._ch._key is None, "the key is erased"
    finally:
        await _close(engine, w)


async def test_04_a_bad_record_a_repeated_id_and_an_unreadable_request_close_the_door_whole():
    engine, w = await _world()
    try:
        # a record with a wrong MAC
        server, task, sup, _ = await _open(w)
        bad = bytearray(sup.record_bytes(b'{"v":1,"id":1,"op":"snapshot","args":{"host_id":"h4"}}'))
        bad[-1] ^= 1
        sup.writer.write(bytes(bad))
        assert await task == "bad_mac" and await sup.closed()
        # an id used twice (R7): the first is answered, the second closes the door with no answer
        server, task, sup, _ = await _open(w)
        await sup.send({"v": 1, "id": 5, "op": "snapshot", "args": {"host_id": "h4"}})
        assert (await sup.read())["ok"] is True
        await sup.send({"v": 1, "id": 5, "op": "snapshot", "args": {"host_id": "h4"}})
        assert await task == "request_refused" and await sup.closed()
        # not JSON
        server, task, sup, _ = await _open(w)
        sup.writer.write(sup.record_bytes(b"not json"))
        assert await task == "request_refused" and await sup.closed()
        # the supervisor goes away
        server, task, sup, _ = await _open(w)
        sup.writer.close()
        assert await task == "eof"
        assert server._ch.closed
    finally:
        await _close(engine, w)


async def _outbox(w, host, n=1, pin="pin-x") -> list[uuid.UUID]:
    ids = []
    for i in range(n):
        b = uuid.uuid4()
        await w.sql("INSERT INTO gateway_revoke_outbox (binding_id, host_id, pin_id, generation) VALUES (:b, :h, :p, :g)", b=b, h=host, p=pin, g=2 + i)
        ids.append(b)
    return ids


async def _delivered(w, b) -> bool:
    return (await w.sql("SELECT delivered_at IS NOT NULL FROM gateway_revoke_outbox WHERE binding_id = :b", b=b)).scalar_one()


async def test_05_the_pump_pushes_this_hosts_open_lines_and_marks_them_only_after_the_write():
    engine, w = await _world()
    try:
        host = f"host-pump-{uuid.uuid4().hex[:8]}"
        mine = await _outbox(w, host, 2)
        other = await _outbox(w, f"other-{uuid.uuid4().hex[:8]}", 1)
        opened = {"n": 0}

        def counting():
            opened["n"] += 1
            return w.Session()

        server, task, sup, _ = await _open(w, session_factory=counting)
        # no host has spoken: nothing is pushed and the database is not even asked (the lines are not read for nobody)
        with pytest.raises(asyncio.TimeoutError):
            await sup.read(timeout=0.3)
        assert opened["n"] == 0
        assert not await _delivered(w, mine[0])
        await sup.send({"v": 1, "id": 1, "op": "snapshot", "args": {"host_id": host}})
        got = [await sup.read(), await sup.read(), await sup.read()]
        pushes = [m for m in got if "push" in m]
        assert [m["push"] for m in pushes] == ["revoke", "revoke"] and {m["binding_id"] for m in pushes} == {str(b) for b in mine}
        assert all(set(m) == {"v", "push", "binding_id", "pin_id", "generation"} and isinstance(m["generation"], str) for m in pushes)
        assert [m for m in got if "push" not in m][0]["id"] == 1
        assert opened["n"] > 0
        await asyncio.sleep(0.3)
        assert all([await _delivered(w, b) for b in mine]), "marked after the write"
        assert not await _delivered(w, other[0]), "another host's line is not touched"
        with pytest.raises(asyncio.TimeoutError):
            await sup.read(timeout=0.3)                           # delivered once: not pushed again
        sup.writer.close()
        await task
    finally:
        await _close(engine, w)


async def test_06_a_mark_that_failed_pushes_the_line_again_and_a_write_that_failed_marks_nothing(monkeypatch):
    engine, w = await _world()
    try:
        host = f"host-pump-{uuid.uuid4().hex[:8]}"
        (line,) = await _outbox(w, host, 1)
        real = door_ops.mark_revokes_delivered
        calls = {"n": 0}

        async def flaky(db, **kw):
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("SECRET-DB-TEXT")
            return await real(db, **kw)

        monkeypatch.setattr(gdm.door_ops, "mark_revokes_delivered", flaky)
        server, task, sup, _ = await _open(w)
        await sup.send({"v": 1, "id": 1, "op": "snapshot", "args": {"host_id": host}})
        seen = []
        while len([m for m in seen if m.get("push") == "revoke"]) < 2:
            seen.append(await sup.read())
        assert calls["n"] >= 2 and not task.done(), "the door goes on; the second turn pushed the same line again"
        await asyncio.sleep(0.3)
        assert await _delivered(w, line)
        sup.writer.close()
        await task
        # a write that fails: nothing is marked and the door closes
        monkeypatch.undo()
        server2, task2, sup2, _ = await _open(w)
        await sup2.send({"v": 1, "id": 1, "op": "snapshot", "args": {"host_id": host}})
        await sup2.read()

        async def boom(*a, **k):
            raise OSError("peer gone")

        monkeypatch.setattr(server2, "_send", boom)
        (line2,) = await _outbox(w, host, 1)
        assert await asyncio.wait_for(task2, 10) == "io_OSError"
        assert not await _delivered(w, line2), "a line is marked only after its push was written"
    finally:
        await _close(engine, w)


def test_07_the_hook_is_off_without_the_env_var_and_a_half_wired_pair_is_an_error():
    assert gdm.start_from_env({}) is None
    assert gdm.fds_from_env({}) is None and gdm.fds_from_env({gdm.ENV_DOOR_FD: ""}) is None
    for env in ({gdm.ENV_DOOR_FD: "4"}, {gdm.ENV_DOOR_FD: "x", gdm.ENV_KEY_FD: "5"}, {gdm.ENV_DOOR_FD: "4", gdm.ENV_KEY_FD: "4"}, {gdm.ENV_DOOR_FD: "1", gdm.ENV_KEY_FD: "5"}):
        with pytest.raises(gdm.DoorChannelError):
            gdm.fds_from_env(env)
    assert gdm.fds_from_env({gdm.ENV_DOOR_FD: "4", gdm.ENV_KEY_FD: "5"}) == (4, 5)


async def test_08_the_key_is_read_once_from_its_pipe_and_a_short_key_is_refused():
    r, wfd = os.pipe()
    os.write(wfd, KEY)
    os.close(wfd)
    assert gdm.read_key(r) == KEY
    with pytest.raises(OSError):
        os.fstat(r)                                              # the pipe is closed
    r, wfd = os.pipe()
    os.write(wfd, KEY[:31])
    os.close(wfd)
    with pytest.raises(gdm.DoorChannelError):
        gdm.read_key(r)


async def test_09_the_hook_started_from_env_runs_the_door_and_says_why_it_ended():
    engine, w = await _world()
    try:
        a, b = socket.socketpair()
        a_fd, b_fd = os.dup(a.fileno()), b.fileno()
        a.close()
        r, wfd = os.pipe()
        os.write(wfd, KEY)
        os.close(wfd)
        ended: list[str] = []
        task = gdm.start_from_env({gdm.ENV_DOOR_FD: str(a_fd), gdm.ENV_KEY_FD: str(r)}, session_factory=w.Session, on_end=ended.append)
        assert task is not None
        b.setblocking(False)
        sup = Supervisor(b)
        await sup.connect()
        # the identities of the real process are its own pid and its parent's: the stand-in uses them here
        n_sup = os.urandom(32)
        sup.writer.write(ref.frame(ref.hello(n_sup)))
        srv_hello = await sup._frame()
        n_srv = srv_hello[2:]
        id_srv, id_sup = ref.ident(os.getpid()), ref.ident(os.getppid())
        assert await sup._frame() == ref.proof(KEY, "server", n_sup, n_srv, id_srv, id_sup)
        sup.writer.write(ref.frame(ref.proof(KEY, "supervisor", n_srv, n_sup, id_srv, id_sup)))
        sup.k_recv = ref.direction_key(KEY, "srv2sup", n_srv, n_sup, id_srv, id_sup)
        assert (await sup.read())["push"] == "ready"
        sup.writer.close()
        await asyncio.wait_for(task, 10)
        assert ended == ["eof"]
    finally:
        await _close(engine, w)


def test_10_the_app_starts_the_door_only_behind_the_env_var_and_closes_it_before_the_process_goes():
    from pathlib import Path

    main = (Path(__file__).resolve().parents[1] / "app" / "main.py").read_text()
    assert main.count("gateway_door_main") == 1 and main.count("WP_DOOR_FD") == 1, "one import, behind one switch"
    at = main.index("gateway_door_main")
    assert 'if os.environ.get("WP_DOOR_FD"):' in main[max(0, at - 400):at], "the import sits inside the switch: another deployment imports and opens nothing"
    assert "door_task.cancel()" in main and "await door_task" in main, "the lifespan's end cancels AND awaits the door"
    assert gdm.start_from_env({"PATH": "/usr/bin"}) is None


async def test_11_an_answer_the_door_cannot_carry_is_answered_internal_not_sent_and_not_a_closed_door():
    from app.services.gateway_door_handler import Answer

    class Big:
        async def handle(self, conn, payload):
            req = json.loads(payload)
            return Answer({"v": 1, "id": req["id"], "ok": True, "result": {"x": "a" * 300_000}})

    engine, w = await _world()
    try:
        a, b = socket.socketpair()
        a.setblocking(False)
        b.setblocking(False)
        server = gdm.DoorServer(a, KEY, session_factory=w.Session, pid=PID_SRV, ppid=PID_SUP, handler=Big())
        task = asyncio.create_task(server.run())
        sup = Supervisor(b)
        await sup.connect()
        await sup.open()
        await sup.read()
        await sup.send({"v": 1, "id": 9, "op": "snapshot", "args": {"host_id": "h"}})
        assert await sup.read() == {"v": 1, "id": 9, "ok": False, "err": "internal"}
        assert not task.done(), "the door goes on"
        sup.writer.close()
        await task
    finally:
        await _close(engine, w)


async def test_12_a_supervisor_that_waits_for_the_answer_is_never_taken_for_a_concurrent_one():
    """the next request can arrive while the answer's write is still draining (the socket buffer already holds the answer): the request is over at the WRITE, so this is not R7"""
    engine, w = await _world()
    try:
        server, task, sup, _ = await _open(w)
        real_drain = server._writer.drain

        async def slow_drain():
            await asyncio.sleep(0.15)
            await real_drain()

        server._writer.drain = slow_drain
        for i in range(1, 6):
            await sup.send({"v": 1, "id": i, "op": "snapshot", "args": {"host_id": "h-door-12"}})
            assert (await sup.read())["id"] == i                       # the answer was read, and the next request goes out at once
        assert not task.done()
        sup.writer.close()
        assert await task == "eof"
    finally:
        await _close(engine, w)


async def test_13_a_door_task_cancelled_before_it_ever_ran_still_erases_the_key_and_closes_the_socket():
    engine, w = await _world()
    try:
        a, b = socket.socketpair()
        a_fd = os.dup(a.fileno())
        a.close()
        r, wfd = os.pipe()
        os.write(wfd, KEY)
        os.close(wfd)
        ended: list[str] = []
        built: list = []
        task = gdm.start_from_env({gdm.ENV_DOOR_FD: str(a_fd), gdm.ENV_KEY_FD: str(r)}, session_factory=w.Session, on_end=ended.append, on_built=built.append)
        task.cancel()                                             # before its first step
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.sleep(0.05)
        (server,) = built
        assert server._ch.closed and server._ch._key is None, "the key was erased by the task's end"
        assert server._sock.fileno() == -1, "the door socket was closed by the task's end, not left to the garbage collector"
        assert ended == [], "nothing ran: the end callback does not either"
        b.close()
    finally:
        await _close(engine, w)

