"""story 5216 (S7d) — THE WALK: a second computer's person, from the QR to the release, through the REAL server process and the REAL door.

What is real here: the server is started as a CHILD PROCESS with the same kind of command the supervisor uses (`python -m uvicorn app.main:app`, one worker, no shell between — the child's parent is this
process), the door is its inherited socket + key pipe (`WP_DOOR_FD` / `WP_KEY_FD`), the database is a real PG, the web calls are real HTTP to the child's port. What is a stand-in: the supervisor (this test: the
contract test's reference functions speak its end of the channel) and the owner's phone (a fixed test key).

What the walk does NOT measure — said here and in the PR: **the kernel-identity part**. The server believes «my parent is the supervisor» because `getppid()` says so; the walk shows the handshake only opens
when the identities are the real pids of this launch (no shell or wrapper between), it does not show what the Mac app's own launch looks like (a wrapper in between makes `getppid()` another pid and the door closes
and starts over in a loop). The child must also be ONE worker: a second worker would have no inherited door and fail to start.

Output = status codes, counts, booleans only (a few keys per `WALK {...}` line): no token, no invitation id, no key, no name.
"""
from __future__ import annotations

import asyncio
import json
import os
import shlex
import socket
import subprocess
import sys
import time
import uuid
from pathlib import Path

import httpx
import pytest

from app.services import gateway_approval as ga
from app.services import gateway_door_handler as gdh
from app.services.stream_access import GATEWAY_RECHECK_MAX_SEC
from tests import test_5153_session_door_contract as ref
from tests.gateway_approval_support import PHONE_A, approve_values, kid, pin_row
from tests.test_5216_gateway_door_handler_realdb import Door, _approve, _confirm_args, _consumed, _scene as _handler_scene
from tests.test_5216_gateway_door_process_realdb import KEY, Supervisor
from tests.test_5216_gateway_session_realdb import GOOD, ORIGIN, _project, _word, _world  # noqa: F401
from tests.test_4752_account_delete_realdb import _close
from tests.test_5216_gateway_conversation_lines_realdb import _seat, _story
from tests.test_5216_gateway_approval_realdb import _REAL_DB_URL, _dispose_global_engine_after_test, anyio_backend  # noqa: F401  (fixtures)

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real PG (PARITY/ALEMBIC_DATABASE_URL) needed"),
    pytest.mark.anyio,
]

BACKEND = Path(__file__).resolve().parents[1]


class WalkSupervisor(Supervisor):
    """the supervisor's end with the identities of THIS launch: its own pid, and the child's pid (the child is its direct child)"""

    async def open_as(self, *, child_pid: int, key: bytes = KEY) -> None:
        id_srv, id_sup = ref.ident(child_pid), ref.ident(os.getpid())
        n_sup = os.urandom(32)
        self.writer.write(ref.frame(ref.hello(n_sup)))
        srv_hello = await self._frame(60.0)
        n_srv = srv_hello[2:]
        assert await self._frame() == ref.proof(key, "server", n_sup, n_srv, id_srv, id_sup), "the server proves with the identities of this launch"
        self.writer.write(ref.frame(ref.proof(key, "supervisor", n_srv, n_sup, id_srv, id_sup)))
        self.k_send = ref.direction_key(key, "sup2srv", n_srv, n_sup, id_srv, id_sup)
        self.k_recv = ref.direction_key(key, "srv2sup", n_srv, n_sup, id_srv, id_sup)
        await self.writer.drain()

    async def call(self, rid: int, op: str, args: dict) -> dict:
        await self.send({"v": 1, "id": rid, "op": op, "args": args})
        while True:
            m = await self.read()
            if m.get("id") == rid:
                return m
            self.pushes.append(m)

    pushes: list


def _listener() -> socket.socket:
    """the web port, bound here and handed to the child (`--fd`): no gap between «a free port» and «the server binds it» for another process to take"""
    ls = socket.socket()
    ls.bind(("127.0.0.1", 0))
    ls.listen(128)
    return ls


async def _start_child(a: socket.socket, key_fd: int, listener: socket.socket, *, wrapper: bool = False) -> subprocess.Popen:
    """the server the way the supervisor launches it: ONE worker, no shell between (`wrapper=True` puts a shell between, to measure what that does)"""
    env = dict(os.environ)
    env.update({"WP_DOOR_FD": str(a.fileno()), "WP_KEY_FD": str(key_fd), "GATEWAY_UPSTREAM_ORIGIN": ORIGIN, "EMBEDDED_TIMERS_ENABLED": "false", "PYTHONUNBUFFERED": "1"})
    cmd = [sys.executable, "-m", "uvicorn", "app.main:app", "--fd", str(listener.fileno()), "--workers", "1", "--log-level", "warning"]
    if wrapper:
        cmd = ["/bin/sh", "-c", shlex.join(cmd) + "; exit $?"]          # (a command after it: the shell stays the parent instead of becoming the server)
    return subprocess.Popen(cmd, cwd=str(BACKEND), env=env, pass_fds=(a.fileno(), key_fd, listener.fileno()), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=wrapper)


async def _wrapper_probe() -> bool:
    """a shell between the supervisor and the server: the server's own parent is the shell, so the proof it makes is the one for (its pid, the SHELL's pid) — not the one a supervisor that takes the child for the server expects:
    the door would close and start over in a loop. True only when the proof is the shell-parent proof exactly AND differs from the expected one."""
    a, b = socket.socketpair()
    rfd, wfd = os.pipe()
    os.write(wfd, KEY)
    os.close(wfd)
    listener = _listener()
    proc = await _start_child(a, rfd, listener, wrapper=True)
    a.close()
    os.close(rfd)
    b.setblocking(False)
    sup = WalkSupervisor(b)
    try:
        await sup.connect()
        n_sup = os.urandom(32)
        sup.writer.write(ref.frame(ref.hello(n_sup)))
        srv_hello = await sup._frame(60.0)
        srv_proof = await sup._frame()
        server_pid = None
        for _ in range(50):                                              # the shell's one child is the server
            out = subprocess.run(["pgrep", "-P", str(proc.pid)], capture_output=True, text=True).stdout.split()
            if out:
                server_pid = int(out[0])
                break
            await asyncio.sleep(0.1)
        if server_pid is None:
            return False
        n_srv = srv_hello[2:]
        naive = ref.proof(KEY, "server", n_sup, n_srv, ref.ident(proc.pid), ref.ident(os.getpid()))          # what a supervisor that thinks «the child is the server» expects
        real = ref.proof(KEY, "server", n_sup, n_srv, ref.ident(server_pid), ref.ident(proc.pid))            # what the server really proves: its own pid, the shell as its parent
        return srv_proof == real and srv_proof != naive
    finally:
        sup.writer.close()
        listener.close()
        try:
            os.killpg(proc.pid, 15)
        except OSError:
            pass
        try:
            proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, 9)
            except OSError:
                pass
            proc.wait(timeout=30)


class Walker:
    """one door request after another (the page allows one in flight), counting what the rate limiter counts"""

    def __init__(self, sup: WalkSupervisor):
        self.sup = sup
        self.n = 0
        self.counts: dict[str, int] = {}
        self.refusals: list[str] = []

    async def op(self, name: str, args: dict) -> dict:
        self.n += 1
        self.counts[name] = self.counts.get(name, 0) + 1
        r = await self.sup.call(self.n, name, args)
        if r.get("ok") is False:
            self.refusals.append(r["err"])
        return r

    async def ok(self, name: str, args: dict) -> dict:
        r = await self.op(name, args)
        assert r["ok"] is True, (name, r.get("err"))
        return r["result"]

    async def pw(self, host: str) -> dict:
        return {"nonce": (await self.ok("presence_challenge", {"host_id": host}))["nonce"], "kind": "password"}

    def hits(self) -> tuple[int, int]:
        """(host-window hits, pin-window hits of the busiest pin) the way the handler counts them: a challenge and the four limited ops count against the host"""
        host = sum(self.counts.get(k, 0) for k in gdh.RATE_LIMITED_OPS)
        return host, max(self.counts.get(k, 0) for k in ("consume", "confirm", "refresh_session"))


async def _approve_via_door(wk: Walker, host: str, inv: dict, got: dict, pin: dict, org, project) -> None:
    """the supervisor relays the owner's phone: its list on the host once, then the signed «yes» for this binding at its generation"""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec

    assert await wk.ok("set_approver_pins", {"host_id": host, "pins": [pin_row("phone-1", PHONE_A)]}) == {"count": 1}

    class C:
        pass

    c = C()
    c.pin = {"host_id": host, "pin_id": pin["pin_id"], "app_key_hash": pin["app_key_hash"], "host_instance_nonce": pin["host_instance_nonce"], "pin_type": "workspace"}
    c.binding_id, c.account_user_id, c.max_role = uuid.UUID(inv["binding_id"]), uuid.UUID(inv["account"]["user_id"]), inv["role"]
    c.org_id, c.project_id, c.generation = org, project, int(got["generation"])
    vals = approve_values(c)
    nonce = (await wk.ok("presence_challenge", {"host_id": host}))["nonce"]
    m = ga.approval_message("approve_binding", vals, kid(PHONE_A), bytes.fromhex(nonce))
    ev = {"nonce": nonce, "key_id": kid(PHONE_A), "sig": PHONE_A.sign(m, ec.ECDSA(hashes.SHA256())).hex()}
    assert (await wk.ok("approve_binding", {**vals, "approval": ev}))["state"] == "approved"


async def _bind(wk: Walker, host: str, org, R: dict, tag: str, *, kind: str, account: dict, role: str, project=None, session: bool = True, grant=None) -> tuple[dict, dict, str]:
    """the whole way of one computer through the door: invitation → consume → (the phone's yes when the server asks for it) → confirm → a session"""
    pin = {"pin_id": f"pin-{uuid.uuid4().hex[:8]}", "app_key_hash": uuid.uuid4().hex + uuid.uuid4().hex, "host_instance_nonce": uuid.uuid4().hex}
    inv = await wk.ok("create_invitation", {
        "host_id": host, "kind": kind, "account": account, "max_role": role, "org_id": str(org), "project_ids": [str(project)] if project else [], "ttl_s": 300, "presence": await wk.pw(host)})
    cargs = {"host_id": host, "invitation_id": inv["invitation_id"], "binding_id": inv["binding_id"], "pin_type": "workspace", "pin_id": pin["pin_id"], "app_key_hash": pin["app_key_hash"],
             "account_id": inv["account"]["user_id"], "role": inv["role"], "scope_hash": inv["scope_hash"], "host_instance_nonce": pin["host_instance_nonce"]}
    got = await wk.ok("consume", {**cargs, "presence": await wk.pw(host)})
    R[f"{tag}_requires_approver"] = got["requires_approver"]
    if got["requires_approver"]:
        early = await wk.op("confirm", {**cargs, "generation": got["generation"], "attempt_handle": got["attempt_handle"], "presence": await wk.pw(host)})
        R[f"{tag}_confirm_before_the_phone"] = (early["err"], early["abort"])
        await _approve_via_door(wk, host, inv, got, pin, org, project)
    done = await wk.ok("confirm", {**cargs, "generation": got["generation"], "attempt_handle": got["attempt_handle"], "presence": await wk.pw(host)})
    assert done["state"] == "confirmed"
    key = {"host_id": host, "pin_id": pin["pin_id"], "app_key_hash": pin["app_key_hash"]}
    if not session:                                                      # the owner's own computer: a whole-organization binding, it asks for no web session here
        return inv, {**done, **key}, ""
    if grant is not None:                                                # the invitation made the seat, not a project grant: without one the session is refused (S4a: the grant line decides «in at all»)
        R[f"{tag}_session_without_a_project_grant"] = (await wk.op("issue_session", key))["err"]
        await grant(uuid.UUID(inv["account"]["user_id"]))
    sess = await wk.ok("issue_session", key)
    return inv, {**done, **key}, sess["session_token"]


async def test_the_walk_from_the_qr_to_the_release_through_the_real_server_process():
    engine, w = await _world()
    R: dict = {}
    proc = sup = listener = stream_task = None
    try:
        owner, _email, org = await w.person(org=True)
        P, Rp = await _project(w, org), await _project(w, org)          # P: the invited person's project; Rp: another project of the organization (no grant)
        sp, sr = await _story(w, org, P), await _story(w, org, Rp)
        host = f"walk-host-{uuid.uuid4().hex[:8]}"

        async def grant(person):
            """what the owner does in the product to put a person on a project: a project_access line for their seat"""
            from app.models.project_access import ProjectAccess

            seat = await _seat(w, org, person)
            async with w.Session() as db:
                db.add(ProjectAccess(project_id=P, org_member_id=seat, permission="granted", role="member"))
                await db.commit()

        # ── the server process, started the way the supervisor starts it ────────────────────────────────────────────────────────────────────────────────────────────────────────
        a, b = socket.socketpair()
        rfd, wfd = os.pipe()
        os.write(wfd, KEY)
        os.close(wfd)
        listener = _listener()
        port = listener.getsockname()[1]
        proc = await _start_child(a, rfd, listener)
        a.close()
        os.close(rfd)
        b.setblocking(False)
        sup = WalkSupervisor(b)
        sup.pushes = []
        await sup.connect()
        await sup.open_as(child_pid=proc.pid)
        ready = await sup.read(60.0)
        R["handshake_with_the_real_launch_identities"] = True
        gen = ready.get("server_gen_id", "")
        R["ready_once_with_a_32_hex_gen_id"] = ready.get("push") == "ready" and len(gen) == 32 and all(c in "0123456789abcdef" for c in gen)
        wk = Walker(sup)
        base = f"http://127.0.0.1:{port}"
        async with httpx.AsyncClient(base_url=base, timeout=30) as web:

            async def get(token, path):
                return await web.get(path, headers={"Authorization": f"Bearer {token}", **GOOD})

            # ── 1. the way: invitation → consume → the phone → confirm → session ─────────────────────────────────────────────────────────────────────────────────────────────────────
            # the owner's own computer first (the invited person's maker is the ONE account of this host's confirmed `self` bindings), then the invited person of the second computer
            await _bind(wk, host, org, R, "owner", kind="self", account={"mode": "member", "user_id": str(owner)}, role="owner", session=False)
            before = dict(wk.counts)
            inv, bound, token = await _bind(wk, host, org, R, "a", kind="invited", account={"mode": "device_only", "display_name": "Second Computer"}, role="member", project=P, grant=grant)
            one_flow = {k: wk.counts.get(k, 0) - before.get(k, 0) for k in wk.counts}
            host_hits_one_flow = sum(one_flow.get(k, 0) for k in gdh.RATE_LIMITED_OPS)
            pin_hits_one_flow = max(one_flow.get(k, 0) for k in ("consume", "confirm", "refresh_session"))
            # ── 2. the session reads what the binding allows, and nothing else ────────────────────────────────────────────────────────────────────────────────────────────────────
            R["a_me"] = (await get(token, "/api/v2/me")).status_code
            R["a_story_of_the_bound_project"] = (await get(token, f"/api/v2/stories/{sp}")).status_code
            R["a_story_of_a_project_without_a_grant"] = (await get(token, f"/api/v2/stories/{sr}")).status_code
            R["a_no_token"] = (await web.get("/api/v2/me", headers=GOOD)).status_code
            again = await wk.ok("refresh_session", {"host_id": host, "pin_id": bound["pin_id"], "app_key_hash": bound["app_key_hash"], "generation": bound["generation"]})
            R["a_refresh_same_binding"] = again["binding_id"] == inv["binding_id"] and again["generation"] == bound["generation"]
            R["a_listed_once_confirmed"] = [b_["state"] for b_ in (await wk.ok("list_bindings", {"host_id": host}))["bindings"] if b_["binding_id"] == inv["binding_id"]] == ["confirmed"]
            # ── 3. the release: the owner's `revoke` → the push reaches the supervisor within 5 s → the session is refused ──────────────────────────────────────────────────────────
            t0 = time.monotonic()
            rv = await wk.ok("revoke", {"host_id": host, "binding_id": inv["binding_id"], "reason": "owner_release"})
            push = None
            deadline = t0 + 5.0
            while push is None and time.monotonic() < deadline:
                for m in list(sup.pushes):
                    if m.get("push") == "revoke" and m.get("binding_id") == inv["binding_id"]:
                        push = m
                if push is None:
                    try:
                        sup.pushes.append(await sup.read(0.5))
                    except asyncio.TimeoutError:
                        pass
            R["a_revoke_push_within_5s"] = push is not None and int(push["generation"]) == int(rv["generation"]) and time.monotonic() - t0 <= 5.0
            R["a_session_after_release"] = (await get(token, "/api/v2/me")).status_code
            R["a_issue_after_release"] = (await wk.op("issue_session", {k: bound[k] for k in ("host_id", "pin_id", "app_key_hash")}))["err"]
            # ── 4. a second person-binding; the member is removed from the organization → the same session is refused ─────────────────────────────────────────────────────────────
            inv_b, bound_b, token_b = await _bind(wk, host, org, R, "b", kind="invited", account={"mode": "device_only", "display_name": "Second Computer"}, role="member", project=P, grant=grant)
            person = uuid.UUID(inv_b["account"]["user_id"])
            R["b_me_before"] = (await get(token_b, "/api/v2/me")).status_code
            # a stream the session holds open; the removal must end it within the server's own recheck time
            seat_b = await _seat(w, org, person)
            opened = asyncio.Event()
            status: list[int] = []

            async def hold_stream():
                async with web.stream("GET", f"/api/v2/events/stream?member_id={seat_b}", headers={"Authorization": f"Bearer {token_b}", **GOOD}, timeout=None) as resp:
                    status.append(resp.status_code)
                    opened.set()
                    async for _line in resp.aiter_lines():
                        pass

            stream_task = asyncio.create_task(hold_stream())
            await asyncio.wait_for(opened.wait(), 30)
            R["b_stream_open"] = status == [200]
            await asyncio.sleep(1.0)
            R["b_stream_still_open_before_the_removal"] = not stream_task.done()          # so that it is the removal that ends it, not the stream ending by itself
            t_cut = time.monotonic()
            await w.sql("UPDATE org_members SET deleted_at = now() WHERE org_id = :o AND user_id = :u", o=org, u=person)
            try:
                await asyncio.wait_for(stream_task, 30)
            except (httpx.ReadError, httpx.RemoteProtocolError):                    # a stream the server cut mid-body may surface as a read error: the connection ended; any OTHER failure is the test's failure
                pass
            except asyncio.TimeoutError:
                pass
            ended_in = time.monotonic() - t_cut
            R["b_stream_ended_within_the_recheck_time"] = stream_task.done() and ended_in <= GATEWAY_RECHECK_MAX_SEC + 2.0
            R["b_session_after_member_removed"] = (await get(token_b, "/api/v2/me")).status_code
            R["b_story_after_member_removed"] = (await get(token_b, f"/api/v2/stories/{sp}")).status_code
            R["b_refresh_after_member_removed"] = (await wk.op("refresh_session", {"host_id": host, "pin_id": bound_b["pin_id"], "app_key_hash": bound_b["app_key_hash"], "generation": bound_b["generation"]}))["err"]

        # ── 5. the rate numbers: one QR and a session refresh did not come near the provisional numbers ──────────────────────────────────────────────────────────────────────────────
        R["one_flow_host_hits"], R["one_flow_pin_hits"] = host_hits_one_flow, pin_hits_one_flow
        R["one_flow_within_a_third_of_the_numbers"] = host_hits_one_flow * 3 <= gdh.RATE_PER_HOST_PER_MIN and pin_hits_one_flow * 3 <= gdh.RATE_PER_PIN_PER_MIN
        R["no_rate_limited_answer_in_the_walk"] = "rate_limited" not in wk.refusals
        R["refusal_words_seen"] = sorted(set(wk.refusals))
        R["a_shell_between_changes_the_servers_identity"] = await _wrapper_probe()
        sup.writer.close()
        R["server_exit_after_the_supervisor_went"] = None
        try:
            R["server_exit_after_the_supervisor_went"] = await asyncio.get_running_loop().run_in_executor(None, lambda: proc.wait(timeout=30))
        except subprocess.TimeoutExpired:
            R["server_exit_after_the_supervisor_went"] = "still-running"
    finally:
        if stream_task is not None and not stream_task.done():
            stream_task.cancel()
            try:
                await stream_task
            except BaseException:                                                # noqa: BLE001 (cleanup: whatever the held stream ends with)
                pass
        if sup is not None and sup.writer is not None:
            sup.writer.close()
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=20)
        if listener is not None:
            listener.close()
        await _close(engine, w)

    # ── 6. two doors release the same binding at once (the same service code, two connections) ────────────────────────────────────────────────────────────────────────────────────
    s = await _handler_scene()
    try:
        d1, w2 = s["door"], s["w"]
        d2 = Door(w2)
        inv2, got2 = await _consumed(s)
        await _approve(s, inv2, got2)
        await d1.ok("confirm", {**_confirm_args(s, inv2, got2), "presence": await d1.pw(s["host"])})
        args = {"host_id": s["host"], "binding_id": inv2["binding_id"], "reason": "owner_release"}
        r1, r2 = await asyncio.gather(d1.send("revoke", args), d2.send("revoke", args))
        words = sorted(("ok" if r.response["ok"] else r.response["err"]) for r in (r1, r2))
        R["concurrent_revoke_answers"] = words
        R["concurrent_revoke_outbox_lines"] = (await w2.sql("SELECT count(*) FROM gateway_revoke_outbox WHERE binding_id = :b", b=uuid.UUID(inv2["binding_id"]))).scalar_one()
    finally:
        await _close(s["engine"], s["w"])

    items = sorted(R.items())
    for i in range(0, len(items), 5):                                      # (a few keys a line: a long line is cut by the log readers)
        print("WALK " + json.dumps(dict(items[i:i + 5]), sort_keys=True, separators=(",", ":")))
    assert R["handshake_with_the_real_launch_identities"] and R["ready_once_with_a_32_hex_gen_id"]
    assert R["owner_requires_approver"] is True and R["owner_confirm_before_the_phone"] == ("approver_required", False)
    assert R["a_requires_approver"] is True and R["a_confirm_before_the_phone"] == ("approver_required", False)
    assert R["b_requires_approver"] is True and R["b_confirm_before_the_phone"] == ("approver_required", False)
    assert R["a_session_without_a_project_grant"] == "scope_forbidden" and R["b_session_without_a_project_grant"] == "scope_forbidden"
    assert R["b_stream_open"] and R["b_stream_still_open_before_the_removal"] and R["b_stream_ended_within_the_recheck_time"]
    assert R["no_rate_limited_answer_in_the_walk"] and R["a_shell_between_changes_the_servers_identity"]
    assert (R["a_me"], R["a_story_of_the_bound_project"], R["a_story_of_a_project_without_a_grant"], R["a_no_token"]) == (200, 200, 404, 401)
    assert R["a_refresh_same_binding"] and R["a_listed_once_confirmed"] and R["a_revoke_push_within_5s"]
    # a session whose binding ended or whose seat is gone is `gateway_session_ended` = 401, always; 403 (`scope_forbidden`) is another state (the project line), so no band is allowed here
    assert R["a_session_after_release"] == 401 and R["a_issue_after_release"] == "binding_revoked"
    assert R["b_me_before"] == 200 and R["b_session_after_member_removed"] == 401 and R["b_story_after_member_removed"] == 401
    assert R["b_refresh_after_member_removed"] == "membership_gone"
    assert R["one_flow_within_a_third_of_the_numbers"]
    assert R["server_exit_after_the_supervisor_went"] != "still-running", "the door closes whole and the server asks to stop (SIGTERM)"
    assert R["concurrent_revoke_outbox_lines"] == 1 and set(R["concurrent_revoke_answers"]) <= {"ok", "binding_revoked"} and "ok" in R["concurrent_revoke_answers"]
