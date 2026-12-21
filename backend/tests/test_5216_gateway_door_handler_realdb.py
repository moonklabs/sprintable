"""story 5216 (S7c-1) — the session door's request handler, judged by the SERVER (real PG): one request in, one answer out (contracts/session-door-v1.md §3 · §6).

The handler is driven the way the door's process drives it: JSON bytes in, an `Answer` out (the response dict, or «close the door»). A person's evidence is a `password` one made from a nonce the door itself issued
(`presence_challenge`), so the whole way of a second computer goes through the handler alone: invitation → consume → the owner's phone says yes → confirm → session → reads → release.
"""
from __future__ import annotations

import json
import uuid

import pytest

from app.services import gateway_door_handler as gdh
from app.services import gateway_invitation as gi
from app.services import gateway_presence as gp
from tests.gateway_approval_support import PHONE_A, approve_values, evidence, pin_row
from tests.test_4752_account_delete_realdb import _close, _world
from tests.test_5216_gateway_approval_realdb import _REAL_DB_URL, _dispose_global_engine_after_test, anyio_backend  # noqa: F401  (fixtures)

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real PG (PARITY/ALEMBIC_DATABASE_URL) needed"),
    pytest.mark.anyio,
]


class Door:
    """the door's side of the handler: one connection, ids counted up, a clock the test moves"""

    def __init__(self, w, *, ready: bool = True):
        self.w = w
        self.now = 1000.0
        self.h = gdh.DoorHandler(w.Session, clock=lambda: self.now)
        self.conn = gdh.Connection(ready=ready)
        self.n = 0

    async def send(self, op: str, args, **top) -> gdh.Answer:
        self.n += 1
        return await self.h.handle(self.conn, json.dumps({"v": 1, "id": self.n, "op": op, "args": args, **top}).encode())

    async def raw(self, payload: bytes) -> gdh.Answer:
        return await self.h.handle(self.conn, payload)

    async def ok(self, op: str, args, **top) -> dict:
        a = await self.send(op, args, **top)
        assert a.response is not None and a.response["ok"] is True, a.response
        return a.response["result"]

    async def word(self, op: str, args, **top) -> str:
        a = await self.send(op, args, **top)
        assert a.response is not None and a.response["ok"] is False, a.response
        return a.response["err"]

    async def pw(self, host: str) -> dict:
        r = await self.ok("presence_challenge", {"host_id": host})
        return {"nonce": r["nonce"], "kind": "password"}


async def _scene():
    """an owner with an organization, a computer (host + pin + key), and a door"""
    engine, w = await _world()
    owner, _, org_id = await w.person(org=True)
    host = f"host-{uuid.uuid4().hex[:8]}"
    pin = {"pin_id": f"pin-{uuid.uuid4().hex[:8]}", "app_key_hash": uuid.uuid4().hex + uuid.uuid4().hex, "host_instance_nonce": uuid.uuid4().hex}
    return {"engine": engine, "w": w, "owner": owner, "org": org_id, "host": host, "pin": pin, "door": Door(w)}


async def _self_invite(s) -> dict:
    d, host = s["door"], s["host"]
    return await d.ok("create_invitation", {
        "host_id": host, "kind": "self", "account": {"mode": "member", "user_id": str(s["owner"])}, "max_role": "owner", "org_id": str(s["org"]), "project_ids": [], "ttl_s": 300,
        "presence": await d.pw(host)})


def _new_pin() -> dict:
    return {"pin_id": f"pin-{uuid.uuid4().hex[:8]}", "app_key_hash": uuid.uuid4().hex + uuid.uuid4().hex, "host_instance_nonce": uuid.uuid4().hex}


def _consume_args(s, inv: dict, pin: dict | None = None, **over) -> dict:
    pin = pin or s["pin"]
    return {
        "host_id": s["host"], "invitation_id": inv["invitation_id"], "binding_id": inv["binding_id"], "pin_type": "workspace", "pin_id": pin["pin_id"], "app_key_hash": pin["app_key_hash"],
        "account_id": inv["account"]["user_id"], "role": inv["role"], "scope_hash": inv["scope_hash"], "host_instance_nonce": pin["host_instance_nonce"], **over}


def _confirm_args(s, inv: dict, got: dict, pin: dict | None = None, **over) -> dict:
    a = _consume_args(s, inv, pin)
    a.update({"generation": got["generation"], "attempt_handle": got["attempt_handle"]})
    a.update(over)
    return a


async def _consumed(s, pin: dict | None = None) -> tuple[dict, dict]:
    d = s["door"]
    inv = await _self_invite(s)
    got = await d.ok("consume", {**_consume_args(s, inv, pin), "presence": await d.pw(s["host"])})
    return inv, got


async def _approve(s, inv: dict, got: dict, pin: dict | None = None, **over) -> dict:
    """the supervisor relays the owner's phone: its list on the host, then the signed «yes» for the binding at its generation"""
    d, host = s["door"], s["host"]
    assert await d.ok("set_approver_pins", {"host_id": host, "pins": [pin_row("phone-1", PHONE_A)]}) == {"count": 1}
    vals = approve_values(_C(s, inv, got, pin))
    ev = await evidence(s["w"], "approve_binding", host, vals, PHONE_A)
    return await d.ok("approve_binding", {**vals, "approval": ev, **over})


class _C:
    """what `approve_values` reads of a consumed binding"""

    def __init__(self, s, inv, got, pin=None):
        pin = pin or s["pin"]
        self.pin = {"host_id": s["host"], "pin_id": pin["pin_id"], "app_key_hash": pin["app_key_hash"], "host_instance_nonce": pin["host_instance_nonce"], "pin_type": "workspace"}
        self.binding_id, self.account_user_id, self.max_role = uuid.UUID(inv["binding_id"]), uuid.UUID(inv["account"]["user_id"]), inv["role"]
        self.org_id, self.project_id, self.generation = s["org"], None, int(got["generation"])


# ── the way of a second computer, through the handler alone ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_01_the_whole_way_goes_through_the_handler_and_answers_the_pages_shapes():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        inv = await _self_invite(s)
        assert set(inv) == {"invitation_id", "binding_id", "expires_at_ms", "account", "role", "scope_hash"} and set(inv["account"]) == {"user_id", "display_name"}
        assert len(inv["invitation_id"]) == 32 and inv["role"] == "owner" and inv["account"]["user_id"] == str(s["owner"]) and isinstance(inv["expires_at_ms"], int)
        got = await d.ok("consume", {**_consume_args(s, inv), "presence": await d.pw(s["host"])})
        assert set(got) == {"attempt_handle", "generation", "lease_expires_in_s", "requires_approver"} and got["requires_approver"] is True and isinstance(got["generation"], str)
        # a password evidence needs the owner's phone: the confirm refuses until the approval is there (the attempt stays pending: abort false)
        a = await d.send("confirm", {**_confirm_args(s, inv, got), "generation": got["generation"], "presence": await d.pw(s["host"])})
        assert a.response["err"] == "approver_required" and a.response["abort"] is False
        res = await _approve(s, inv, got)
        assert res == {"binding_id": inv["binding_id"], "generation": got["generation"], "state": "approved"}
        done = await d.ok("confirm", {**_confirm_args(s, inv, got), "presence": await d.pw(s["host"])})
        assert set(done) == {"generation", "state"} and done["state"] == "confirmed" and int(done["generation"]) > int(got["generation"])
        key = {"host_id": s["host"], "pin_id": s["pin"]["pin_id"], "app_key_hash": s["pin"]["app_key_hash"]}
        sess = await d.ok("issue_session", key)
        assert set(sess) == {"session_token", "expires_in_s", "binding_id", "generation"} and sess["binding_id"] == inv["binding_id"] and sess["generation"] == done["generation"]
        again = await d.ok("refresh_session", {**key, "generation": done["generation"]})
        assert again["generation"] == done["generation"]
        listed = (await d.ok("list_bindings", {"host_id": s["host"]}))["bindings"]
        mine = [b for b in listed if b["binding_id"] == inv["binding_id"]]
        assert len(mine) == 1 and mine[0]["state"] == "confirmed" and mine[0]["role"] == "owner" and mine[0]["org_id"] == str(s["org"]) and mine[0]["project_ids"] == []
        snap = (await d.ok("snapshot", {"host_id": s["host"]}))["bindings"]
        assert [b["app_key_hash"] for b in snap if b["binding_id"] == inv["binding_id"]] == [s["pin"]["app_key_hash"]]
        gone = await d.ok("revoke", {"host_id": s["host"], "binding_id": inv["binding_id"], "reason": "owner_release"})
        assert int(gone["generation"]) > int(done["generation"])
        assert await d.word("issue_session", key) == "binding_revoked"
    finally:
        await _close(s["engine"], w)


async def test_02_an_invited_invitation_needs_one_confirmed_self_binding_of_this_host_to_name_its_maker():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        host = s["host"]

        def invite(name="Kim", **over):
            return {"host_id": host, "kind": "invited", "account": {"mode": "device_only", "display_name": name}, "max_role": "member", "org_id": str(s["org"]), "project_ids": [], "ttl_s": 300, **over}

        assert await d.word("create_invitation", {**invite(), "presence": await d.pw(host)}) == "role_forbidden"      # no self binding on this host yet
        inv, got = await _consumed(s)
        await _approve(s, inv, got)
        await d.ok("confirm", {**_confirm_args(s, inv, got), "presence": await d.pw(host)})
        made = await d.ok("create_invitation", {**invite("  Kim  "), "presence": await d.pw(host)})
        assert made["account"]["display_name"] == "Kim" and made["role"] == "member"        # the name that is stored is the name that was signed (stripped)
        assert await d.word("create_invitation", {**invite(max_role="admin"), "presence": await d.pw(host)}) == "role_forbidden"
        # a second confirmed self binding of ANOTHER account on the same host: nobody is named the maker by a guess
        # (the other account is a real second owner of the SAME organization, so only the «exactly one» rule can refuse it)
        other = (await w.sql("SELECT user_id FROM org_members WHERE org_id = :o AND role = 'owner' AND user_id <> :u", o=s["org"], u=s["owner"])).scalar_one()
        async with w.Session() as db:
            from app.services.gateway_binding import create_binding
            row = await create_binding(db, host_id=host, pin_id="pin-second", app_key_hash=uuid.uuid4().hex + uuid.uuid4().hex, pin_type="workspace", kind="self", org_id=s["org"], account_user_id=other, max_role="owner")
            await db.commit()
        await w.sql("UPDATE gateway_bindings SET state = 'confirmed', confirmed_at = now(), generation = generation + 1 WHERE id = :i", i=row.id)
        assert await d.word("create_invitation", {**invite("Lee"), "presence": await d.pw(host)}) == "role_forbidden"
    finally:
        await _close(s["engine"], w)


# ── shape: what the handler refuses before any service is called ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_03_the_shape_rules_answer_a_word_or_close_the_door():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        before = Door(w, ready=False)
        assert (await before.word("list_bindings", {"host_id": "h"})) == "not_ready"        # nothing before `ready`
        # unreadable · no usable id · an id used before: the door is closed and nothing is answered (R7)
        for bad in (b"not json", b"[]", b'{"v":1,"op":"snapshot","args":{}}', b'{"v":1,"id":-1,"op":"snapshot","args":{}}', b'{"v":1,"id":4294967296,"op":"snapshot","args":{}}',
                    b'{"v":1,"id":true,"op":"snapshot","args":{}}', b'{"v":1,"id":"1","op":"snapshot","args":{}}', b'{"v":1,"id":1.0,"op":"snapshot","args":{}}', b'{"v":1,"id":1e0,"op":"snapshot","args":{}}',
                    b'{"v":1,"id":01,"op":"snapshot","args":{}}', b'{"v":1,"id":3,"id":4,"op":"snapshot","args":{}}', b"\xff\xfe"):
            a = await d.raw(bad)
            assert a.close is True and a.response is None, bad
        ok = await d.send("list_bindings", {"host_id": s["host"]})
        assert ok.response["ok"] is True
        again = await d.raw(json.dumps({"v": 1, "id": d.n, "op": "list_bindings", "args": {"host_id": s["host"]}}).encode())
        assert again.close is True and again.response is None                               # the same id twice
        # answered refusals
        assert await d.word("no_such_op", {}) == "unknown_op"
        assert await d.word("snapshot", {}) == "bad_request"                                # a missing field
        assert await d.word("snapshot", {"host_id": s["host"], "x": 1}) == "bad_request"    # an unknown field
        assert await d.word("snapshot", ["host_id"]) == "bad_request"                       # args not an object
        assert await d.word("snapshot", {"host_id": ""}) == "bad_request" and await d.word("snapshot", {"host_id": "h" * 129}) == "bad_request"
        assert await d.word("snapshot", {"host_id": s["host"]}, extra=1) == "bad_request"   # an unknown top-level field
        a = await d.raw(json.dumps({"v": True, "id": 900, "op": "snapshot", "args": {"host_id": s["host"]}}).encode())
        assert a.response["err"] == "bad_request"                                           # `true` is not the number 1
        a = await d.raw(json.dumps({"v": 2, "id": 901, "op": "snapshot", "args": {"host_id": s["host"]}}).encode())
        assert a.response["err"] == "bad_request"
        key = {"host_id": s["host"], "pin_id": "p", "app_key_hash": "a" * 64}
        assert await d.word("refresh_session", {**key, "generation": 1}) == "bad_request"     # a 64-bit counter is a decimal STRING (R6)
        for g in ("01", "-1", "1e3", " 1", "", "18446744073709551616"):
            assert await d.word("refresh_session", {**key, "generation": g}) == "bad_request", g
        assert await d.word("refresh_session", {**key, "generation": "18446744073709551615"}) == "generation_mismatch"   # the largest counter is well-formed (and matches nothing)
        assert await d.word("issue_session", {**key, "app_key_hash": "A" * 64}) == "bad_request"
        inv = {"host_id": s["host"], "kind": "self", "account": {"mode": "member", "user_id": str(s["owner"])}, "max_role": "owner", "org_id": str(s["org"]), "project_ids": [], "ttl_s": 300, "presence": {}}
        for name, over in (("ttl float", {"ttl_s": 300.0}), ("ttl bool", {"ttl_s": True}), ("ttl string", {"ttl_s": "300"}), ("ttl low", {"ttl_s": 59}), ("ttl high", {"ttl_s": 901}),
                           ("two projects", {"project_ids": [str(uuid.uuid4()), str(uuid.uuid4())]}), ("project upper case", {"project_ids": [str(uuid.uuid4()).upper()]}),
                           ("self names a device-only account", {"account": {"mode": "device_only", "display_name": "x"}}), ("account unknown mode", {"account": {"mode": "x"}}),
                           ("account extra key", {"account": {"mode": "member", "user_id": str(s["owner"]), "n": 1}}), ("bad kind", {"kind": "other"}), ("bad role", {"max_role": "boss"})):
            assert await d.word("create_invitation", {**inv, **over}) == "bad_request", name
        # (a float read as text is refused by the parser itself: «ttl_s: 300.0» above is a float, `1e0` an exponent — R6)
        a = await d.raw(b'{"v":1,"id":950,"op":"create_invitation","args":{"ttl_s":3e2}}')
        assert a.response["err"] == "bad_request"
    finally:
        await _close(s["engine"], w)


async def test_04_one_connection_speaks_for_one_host():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        assert (await d.send("snapshot", {"host_id": s["host"]})).response["ok"] is True
        a = await d.send("snapshot", {"host_id": "another-host"})
        assert a.response["err"] == "bad_request" and "one host" in a.response["detail"]
        assert (await d.send("list_bindings", {"host_id": s["host"]})).response["ok"] is True       # the first host still goes
        rv = await d.send("revoke", {"host_id": "another-host", "binding_id": str(uuid.uuid4()), "reason": "owner_release"})
        assert rv.response["err"] == "bad_request"
        # another host's door cannot release this host's line (the host id is a field of the op: binding_unknown)
        inv, got = await _consumed(s)
        await _approve(s, inv, got)
        await d.ok("confirm", {**_confirm_args(s, inv, got), "presence": await d.pw(s["host"])})
        d2 = Door(w)
        assert await d2.word("revoke", {"host_id": "host-of-someone-else", "binding_id": inv["binding_id"], "reason": "owner_release"}) == "binding_unknown"
        assert await d.word("revoke", {"host_id": s["host"], "binding_id": inv["binding_id"], "reason": "anything"}) == "bad_request"
        assert (await d.ok("revoke", {"host_id": s["host"], "binding_id": inv["binding_id"], "reason": "owner_release"}))["generation"]
    finally:
        await _close(s["engine"], w)


# ── approve_binding: the page's eleven checks, in the page's order ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def _sign(s, vals: dict, priv, nonce_hex: str) -> dict:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec

    from app.services import gateway_approval as ga
    from tests.gateway_approval_support import kid

    m = ga.approval_message("approve_binding", vals, kid(priv), bytes.fromhex(nonce_hex))
    return {"nonce": nonce_hex, "key_id": kid(priv), "sig": priv.sign(m, ec.ECDSA(hashes.SHA256())).hex()}


async def test_05_approve_binding_answers_the_first_failing_check_of_the_page_and_spends_the_nonce_at_step_six():
    from tests.gateway_approval_support import PHONE_B, STRANGER, kid

    s = await _scene(); d, w = s["door"], s["w"]
    try:
        host = s["host"]
        inv, got = await _consumed(s)
        assert await d.ok("set_approver_pins", {"host_id": host, "pins": [pin_row("phone-1", PHONE_A)]}) == {"count": 1}
        vals = approve_values(_C(s, inv, got))
        nonce = lambda: d.ok("presence_challenge", {"host_id": host})                       # noqa: E731
        good = lambda n: _sign(s, vals, PHONE_A, n)                                         # noqa: E731
        call = lambda args: d.word("approve_binding", args)                                 # noqa: E731
        n = (await nonce())["nonce"]
        ev = await good(n)
        # 1 — shape (before any service): an unknown field · a missing field · a misspelled field · an unknown key or a non-string in `approval`
        assert await call({**vals, "approval": ev, "x": 1}) == "bad_request"
        assert await call({k: v for k, v in vals.items() if k != "role"} | {"approval": ev}) == "bad_request"
        assert await call({**vals, "role": "boss", "approval": ev}) == "bad_request"
        assert await call({**vals, "approval": {**ev, "extra": "x"}}) == "bad_request"
        assert await call({**vals, "approval": {**ev, "sig": 5}}) == "bad_request"
        # 2 — no approval · not an object
        assert await call(dict(vals)) == "approver_missing"
        assert await call({**vals, "approval": "yes"}) == "approver_missing"
        # 3 — the nonce is not 32 hex
        assert await call({**vals, "approval": {**ev, "nonce": "zz"}}) == "presence_stale"
        # 4 — key id or signature empty (the nonce is NOT spent by a failure at steps 1–5)
        assert await call({**vals, "approval": {**ev, "key_id": ""}}) == "approver_missing"
        assert await call({**vals, "approval": {**ev, "sig": ""}}) == "approver_missing"
        # 5 — a key id or signature that is not spelled as one
        assert await call({**vals, "approval": {**ev, "key_id": "abc"}}) == "approval_bad_signature"
        assert await call({**vals, "approval": {**ev, "sig": "xyz"}}) == "approval_bad_signature"
        # 6 — a nonce the server never issued for this host
        assert await call({**vals, "approval": {**ev, "nonce": "ab" * 16}}) == "presence_stale"
        # 7 — a key that is not on the host's list: THIS spends the nonce; 8 — a key on the list with a signature that is not for this message
        stranger = await _sign(s, vals, STRANGER, n)
        assert await call({**vals, "approval": stranger}) == "approver_unknown"
        assert await call({**vals, "approval": ev}) == "presence_stale", "the nonce a step-7 failure read is spent"
        n2 = (await nonce())["nonce"]
        other = await _sign(s, {**vals, "role": "member"}, PHONE_A, n2)
        assert await call({**vals, "approval": other}) == "approval_bad_signature"
        # 9 — a binding that is not there (signed right, for another id); 11 — a signed tuple that is not the binding's
        n3 = (await nonce())["nonce"]
        ghost = {**vals, "binding_id": str(uuid.uuid4())}
        assert await call({**ghost, "approval": await _sign(s, ghost, PHONE_A, n3)}) == "binding_unknown"
        n4 = (await nonce())["nonce"]
        wrong = {**vals, "role": "member"}
        assert await call({**wrong, "approval": await _sign(s, wrong, PHONE_A, n4)}) == "tuple_mismatch"
        # steps 1–5 gave nothing away: a fresh nonce that failed only before step 6 still approves
        n5 = (await nonce())["nonce"]
        assert await call({**vals, "approval": {**(await _sign(s, vals, PHONE_A, n5)), "key_id": ""}}) == "approver_missing"
        res = await d.ok("approve_binding", {**vals, "approval": await _sign(s, vals, PHONE_A, n5)})
        assert res["state"] == "approved" and res["generation"] == got["generation"]
        # the same generation again is a success (the first stays) · a binding that is not pending is `not_pending` (10)
        n6 = (await nonce())["nonce"]
        assert (await d.ok("approve_binding", {**vals, "approval": await _sign(s, vals, PHONE_A, n6)}))["state"] == "approved"
        await d.ok("confirm", {**_confirm_args(s, inv, got), "presence": await d.pw(host)})
        n7 = (await nonce())["nonce"]
        assert await call({**vals, "approval": await _sign(s, vals, PHONE_A, n7)}) == "not_pending"
        assert PHONE_B and kid(PHONE_B)                                                     # (a second phone exists only to be absent from the list)
    finally:
        await _close(s["engine"], w)


# ── confirm / abort: every refusal of `confirm` says whether the attempt is over ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_06_confirm_refusals_carry_abort_and_abort_answers_a_boolean():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        host = s["host"]
        inv, got = await _consumed(s)
        await _approve(s, inv, got)

        async def confirm(**over):
            a = await d.send("confirm", {**_confirm_args(s, inv, got), **over, "presence": await d.pw(host)})
            assert a.response["ok"] is False, a.response
            return a.response["err"], a.response["abort"]

        nxt = str(int(got["generation"]) + 1)
        assert await confirm(generation=nxt) == ("generation_mismatch", True)
        assert await confirm(generation=str(2**63)) == ("generation_mismatch", True), "a counter no row can hold matches nothing"
        assert await confirm(attempt_handle="0" * 32) == ("handle_mismatch", False)
        assert await confirm(pin_type="elsewhere") == ("pin_type_forbidden", False)
        other = await d.word("consume", {**_consume_args(s, inv, pin_type="elsewhere"), "presence": await d.pw(host)})
        assert other == "pin_type_forbidden", "consume refuses a pin type that is not a workspace before it spends anything"
        assert await confirm(role="member") == ("tuple_mismatch", True)
        shaped = await d.send("confirm", {**_confirm_args(s, inv, got), "role": "boss", "presence": {}})
        assert shaped.response["err"] == "bad_request" and shaped.response["abort"] is False, "even a shape refusal says the attempt is not over"
        assert await d.ok("abort", {"binding_id": inv["binding_id"], "generation": got["generation"], "attempt_handle": "0" * 32}) == {"aborted": False}, "a wrong handle is a no-op, not an error"
        assert await d.ok("abort", {"binding_id": inv["binding_id"], "generation": str(2**64 - 1), "attempt_handle": got["attempt_handle"]}) == {"aborted": False}
        # the attempt survived every refusal above: it still confirms
        done = await d.ok("confirm", {**_confirm_args(s, inv, got), "presence": await d.pw(host)})
        assert done["state"] == "confirmed"
        # …and a second attempt that is aborted by its host is over
        inv2, got2 = await _consumed(s, _new_pin())
        assert await d.ok("abort", {"binding_id": inv2["binding_id"], "generation": got2["generation"], "attempt_handle": got2["attempt_handle"]}) == {"aborted": True}
        a = await d.send("confirm", {**_confirm_args(s, inv2, got2, _new_pin()), "presence": await d.pw(host)})
        assert a.response["ok"] is False and a.response["err"] in gdh.CONFIRM_ABORTING and a.response["abort"] is True
    finally:
        await _close(s["engine"], w)


# ── a refusal keeps what a step spent; an error nobody expected keeps nothing and leaks nothing ──────────────────────────────────────────────────────────────────────────────────────────────────────────
async def _rows(w, org) -> tuple:
    """what a refusal must leave alone: the organization's invitations (with their states) and bindings (with their states and generations)"""
    inv = (await w.sql("SELECT id, state FROM gateway_invitations WHERE org_id = :o ORDER BY id", o=org)).all()
    bnd = (await w.sql("SELECT id, state, generation FROM gateway_bindings WHERE org_id = :o ORDER BY id", o=org)).all()
    return [tuple(r) for r in inv], [tuple(r) for r in bnd]


async def test_07_a_refused_request_is_committed_so_its_spent_nonce_stays_spent_and_nothing_else_is_written():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        host, org = s["host"], s["org"]
        before = await _rows(w, org)
        ev = await d.pw(host)
        asked = {"host_id": host, "kind": "self", "account": {"mode": "member", "user_id": str(s["owner"])}, "max_role": "owner", "org_id": str(org), "project_ids": [str(uuid.uuid4())], "ttl_s": 300, "presence": ev}
        assert await d.word("create_invitation", asked) == "scope_forbidden"           # the service refuses AFTER the nonce was spent
        assert await d.word("create_invitation", asked) == "presence_stale", "the refusal was committed: the nonce is not given back"
        assert await _rows(w, org) == before, "a refused create_invitation writes nothing but the nonce"
        inv = await d.ok("create_invitation", {**asked, "project_ids": [], "presence": await d.pw(host)})
        assert inv["role"] == "owner"
        mid = await _rows(w, org)
        assert len(mid[0]) == len(before[0]) + 1
        # a refused consume (the signed tuple is not the invitation's): the nonce is spent, the invitation stays open, no binding line is written
        bad = {**_consume_args(s, inv), "role": "member", "presence": await d.pw(host)}
        assert await d.word("consume", bad) == "tuple_mismatch"
        assert await d.word("consume", bad) == "presence_stale"
        assert await _rows(w, org) == mid, "a refused consume writes nothing but the nonce"
        assert (await d.ok("consume", {**_consume_args(s, inv), "presence": await d.pw(host)}))["generation"], "…and the invitation is still open"
    finally:
        await _close(s["engine"], w)


async def test_08_an_unexpected_error_answers_internal_with_no_text_and_rolls_back(monkeypatch, caplog):
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        async def boom(*a, **k):
            raise RuntimeError("SECRET-TEXT-OF-THE-ERROR")

        monkeypatch.setattr(gdh.door_ops, "snapshot", boom)
        with caplog.at_level("ERROR"):
            a = await d.send("snapshot", {"host_id": s["host"]})
        assert a.response == {"v": 1, "id": d.n, "ok": False, "err": "internal"}, "no detail, no text of the error"
        assert "SECRET-TEXT-OF-THE-ERROR" not in caplog.text and "RuntimeError" in caplog.text, "the log keeps the class of the error, not its text"
        monkeypatch.undo()
        assert (await d.send("snapshot", {"host_id": s["host"]})).response["ok"] is True, "the door goes on"
    finally:
        await _close(s["engine"], w)


# ── rate limits (provisional numbers, one place, a clock the test moves) ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_09_rate_limits_count_per_pin_and_per_host_in_a_moving_minute():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        host = s["host"]

        async def refresh(pin: str) -> str:
            a = await d.send("refresh_session", {"host_id": host, "pin_id": pin, "app_key_hash": "a" * 64, "generation": "1"})
            return "ok" if a.response["ok"] else a.response["err"]

        words = [await refresh("pin-a") for _ in range(gdh.RATE_PER_PIN_PER_MIN)]
        assert "rate_limited" not in words
        assert await refresh("pin-a") == "rate_limited", "one more than the pin's number in a minute"
        assert await refresh("pin-b") != "rate_limited", "another pin of the same host is not held by pin-a's window"
        bad = await d.send("refresh_session", {"host_id": host, "pin_id": "pin-a", "app_key_hash": "A" * 64, "generation": "1"})
        assert bad.response["err"] == "bad_request", "a request that is refused for its shape is not counted, and not rate-limited"
        d.now += gdh.RATE_WINDOW_S / 2
        for _ in range(gdh.RATE_PER_PIN_PER_MIN * 2):
            assert await refresh("pin-a") == "rate_limited"     # a refused request is not a hit: it does not push the window on
        d.now += gdh.RATE_WINDOW_S / 2 - 1
        assert await refresh("pin-a") == "rate_limited", "inside the window"
        d.now += 1.0
        assert await refresh("pin-a") != "rate_limited", "after the window the pin goes again"
        # the host's number: many pins, each under its own number
        d.now += gdh.RATE_WINDOW_S
        sent = 0
        i = 0
        while sent < gdh.RATE_PER_HOST_PER_MIN:
            for _ in range(gdh.RATE_PER_PIN_PER_MIN):
                if sent == gdh.RATE_PER_HOST_PER_MIN:
                    break
                assert await refresh(f"p{i}") != "rate_limited"
                sent += 1
            i += 1
        assert await refresh(f"p{i}") == "rate_limited", "the host's number holds across pins"
        assert await d.word("presence_challenge", {"host_id": host}) == "rate_limited", "a challenge writes a nonce row each time: it is held by the host's number too"
        # operations that are not on the list are never counted
        for _ in range(3):
            assert (await d.send("snapshot", {"host_id": host})).response["ok"] is True
    finally:
        await _close(s["engine"], w)


async def test_10_the_one_qr_and_a_session_refresh_fit_inside_the_numbers():
    """the normal flow of a second computer (one QR: invitation, consume, the phone's yes, confirm, a session and its refresh, every presence challenge counted) leaves room under the provisional numbers"""
    assert set(gdh.RATE_LIMITED_OPS) == {"presence_challenge", "create_invitation", "consume", "confirm", "refresh_session"}
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        inv, got = await _consumed(s)
        await _approve(s, inv, got)
        done = await d.ok("confirm", {**_confirm_args(s, inv, got), "presence": await d.pw(s["host"])})
        key = {"host_id": s["host"], "pin_id": s["pin"]["pin_id"], "app_key_hash": s["pin"]["app_key_hash"]}
        await d.ok("issue_session", key)
        await d.ok("refresh_session", {**key, "generation": done["generation"]})
        host_hits = len(d.conn.hits[f"host:{s['host']}"])
        pin_hits = len(d.conn.hits[f"pin:{s['host']}:{s['pin']['pin_id']}"])
        # challenges: invitation · consume · confirm (3) + ops: invitation · consume · confirm · refresh (4); the phone's challenge is made straight from the service here, through the door it is one more
        assert host_hits == 3 + 4 and pin_hits == 3, (host_hits, pin_hits)
        assert (host_hits + 1) * 3 <= gdh.RATE_PER_HOST_PER_MIN, "a whole flow (the phone's challenge counted) uses at most a third of the host's number"
        assert pin_hits * 3 <= gdh.RATE_PER_PIN_PER_MIN, "…and at most a third of the pin's"
    finally:
        await _close(s["engine"], w)


async def test_11_the_words_the_handler_can_answer_are_exactly_the_pages_closed_list():
    import pathlib

    vectors = json.loads((pathlib.Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json").read_text())
    assert sorted(gdh.WORDS) == sorted(vectors["error_words"])
    for table in (gdh._INVITATION_WORDS, gdh._CONSUME_WORDS, gdh._CONFIRM_WORDS):
        assert set(table.values()) <= gdh.WORDS
    assert gdh.CONFIRM_ABORTING < gdh.WORDS
    # a word that is not on the page is never sent: it is `internal`, with no detail
    assert gdh._err(1, "not_a_word_of_the_page", "x").response == {"v": 1, "id": 1, "ok": False, "err": "internal"}
    assert gdh._err(1, "bad_request", "y" * 500).response["detail"] == "y" * gdh.DETAIL_MAX


# ── what the first codex round found: a shape the page names must be refused BEFORE a nonce is spent; every confirm refusal carries abort; a connection's memory is bounded ───────────────────────
async def test_12_a_device_only_name_outside_1_to_80_code_points_is_refused_before_the_nonce_is_spent():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        host = s["host"]
        ev = await d.pw(host)

        def invited(name):
            return {"host_id": host, "kind": "invited", "account": {"mode": "device_only", "display_name": name}, "max_role": "member", "org_id": str(s["org"]), "project_ids": [], "ttl_s": 300, "presence": ev}

        for name in ("\U0001F600" * 81, "   ", "", " " * 5 + "x" * 81 + " "):
            assert await d.word("create_invitation", invited(name)) == "bad_request", repr(name[:3])
        # the nonce was never read: the same evidence still opens a good request (a code point is one: 80 emoji pass the shape; this host has no self binding yet, so the maker rule answers)
        assert await d.word("create_invitation", invited("\U0001F600" * 80)) == "role_forbidden"
        good = {"host_id": host, "kind": "self", "account": {"mode": "member", "user_id": str(s["owner"])}, "max_role": "owner", "org_id": str(s["org"]), "project_ids": [], "ttl_s": 300, "presence": ev}
        assert (await d.ok("create_invitation", good))["role"] == "owner"
    finally:
        await _close(s["engine"], w)


async def test_13_every_confirm_refusal_carries_abort_even_before_ready_or_a_bad_envelope():
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        inv, got = await _consumed(s)
        args = {**_confirm_args(s, inv, got), "presence": {}}
        early = Door(w, ready=False)
        a = await early.send("confirm", args)
        assert a.response["err"] == "not_ready" and a.response["abort"] is False
        a = await d.raw(json.dumps({"v": 2, "id": 700, "op": "confirm", "args": args}).encode())
        assert a.response["err"] == "bad_request" and a.response["abort"] is False
        a = await d.raw(json.dumps({"v": 1, "id": 701, "op": "confirm", "args": args, "extra": 1}).encode())
        assert a.response["err"] == "bad_request" and a.response["abort"] is False
        a = await d.send("snapshot", {"host_id": s["host"]})
        assert "abort" not in a.response, "only a confirm answer carries it"
    finally:
        await _close(s["engine"], w)


async def test_14_what_a_connection_remembers_is_bounded(monkeypatch):
    s = await _scene(); d, w = s["door"], s["w"]
    try:
        monkeypatch.setattr(gdh, "MAX_IDS_PER_CONNECTION", 5)
        for _ in range(5):
            assert (await d.send("snapshot", {"host_id": s["host"]})).response["ok"] is True
        sixth = await d.send("snapshot", {"host_id": s["host"]})
        assert sixth.close is True and sixth.response is None, "a connection that asked this many times is opened anew"
        monkeypatch.setattr(gdh, "MAX_IDS_PER_CONNECTION", 100_000)
        monkeypatch.setattr(gdh, "MAX_RATE_KEYS", 3)
        host = s["host"]

        async def refresh(pin):
            a = await d.send("refresh_session", {"host_id": host, "pin_id": pin, "app_key_hash": "a" * 64, "generation": "1"})
            return "ok" if a.response["ok"] else a.response["err"]

        assert await refresh("pin-a") != "rate_limited" and await refresh("pin-b") != "rate_limited"      # keys: host · pin-a · pin-b
        assert await refresh("pin-c") == "rate_limited", "a fourth key does not fit while the others are inside their window"
        assert len(d.conn.hits) <= 3
        d.now += gdh.RATE_WINDOW_S
        assert await refresh("pin-c") != "rate_limited", "keys whose window is over are dropped and the new one fits"
        assert len(d.conn.hits) <= 3
    finally:
        await _close(s["engine"], w)


async def test_15_the_handlers_shape_rules_and_the_services_are_one_function_not_two_copies():
    """a handler with its own copy of a number would refuse AFTER the nonce is spent whenever the copies disagree: the handler calls the service's own functions and constants"""
    assert gdh.clean_person_name is gi.clean_person_name and gdh.ttl_in_range is gi.ttl_in_range and gdh.KINDS is gi.KINDS and gdh.ROLES is gi.ROLES
    assert (gdh.TTL_MIN_S, gdh.TTL_MAX_S) == (gi.TTL_MIN_S, gi.TTL_MAX_S) == (60, 900)
    for ttl in (59, 60, 61, 899, 900, 901):
        try:
            shaped = gdh._ttl(ttl) == ttl
        except gdh._Bad:
            shaped = False
        assert shaped == gi.ttl_in_range(ttl), ttl
    for n in (0, 1, 79, 80, 81):
        name = "\U0001F600" * n
        try:
            gdh.DoorHandler._check_account("invited", {"mode": "device_only", "display_name": name})
            shaped = True
        except gdh._Bad:
            shaped = False
        assert shaped == (gi.clean_person_name(name) is not None) == (1 <= n <= 80), n

