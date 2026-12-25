"""story 5236 (P1) — the server's side of «a connected computer makes or ends an agent's API key, with the owner's PHONE saying yes to THAT request» (design `5236-design-agent-keys-from-connected-computer.md` §4 C0–C2 · C4 · §8). Real PG.

The services are called straight (the routes are P2); the door goes through the real handler. What each group pins, each RED when the thing it pins is taken away:

  C0  test_03a   an agent is inside the binding or it is «no such agent» (404): the bound project's seat · the whole organization (the projectless one too) · never another project's · another organization's · a switched-off one
  C1  test_03·03b  the issuer: `self` + stored owner/admin + the CURRENT role owner/admin + `confirmed` + this organization — all of it, before any request is written
  C2  test_04–09  the request (rate limit · supersede · scope and expiry required · range) · the phone's yes at the door (every value is the request's own · the nonce is spent · the host's list) · the spend (ONE statement,
                  exactly this binding at this generation · operation · agent · hash — and only once)
  C4  test_10·10a a revoked binding spends nothing · a rolled-back transaction gives the approval back
  the door  test_11·12  the op's shape is refused BEFORE a nonce is spent · the list of waiting requests is what the phone must read and nothing else"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import text

from app.dependencies.auth import GatewayAuth
from app.services import gateway_approval as ga
from app.services import gateway_secret_op as gso
from app.services.gateway_session import read_line
from tests.gateway_approval_support import PHONE_A, PHONE_B, evidence, pin_row
from tests.test_5216_gateway_door_handler_realdb import Door
from tests.test_5216_gateway_session_realdb import _close, _dispose_global_engine_after_test, _project, _world, anyio_backend, pytestmark  # noqa: F401
from tests.test_5228_gateway_agents_read_realdb import _agent

pytestmark = pytestmark

SCOPE = ["docs", "stories"]


def _in(days: float = 30) -> datetime:
    return datetime.now(timezone.utc) + timedelta(days=days)


async def _binding(w, *, org_id, user_id, project_id=None, kind="self", max_role="owner", confirmed=True):
    """a binding made the way the service makes it (its OWN host, so the host's phone list is this test's), then `confirmed`; returns (id, host, pin, key, generation)"""
    from app.services.gateway_binding import create_binding

    host, pin, key = f"host-{uuid.uuid4().hex[:8]}", f"pin-{uuid.uuid4().hex[:10]}", uuid.uuid4().hex + uuid.uuid4().hex
    async with w.Session() as s:
        row = await create_binding(s, host_id=host, pin_id=pin, app_key_hash=key, pin_type="workspace", kind=kind, org_id=org_id, account_user_id=user_id, max_role=max_role, project_id=project_id)
        await s.commit()
        bid = row.id
    if confirmed:
        await w.sql("UPDATE gateway_bindings SET state = 'confirmed', confirmed_at = now(), generation = generation + 1 WHERE id = :i", i=bid)
    gen = (await w.sql("SELECT generation FROM gateway_bindings WHERE id = :i", i=bid)).scalar_one()
    return bid, host, pin, key, gen


async def _auth(w, me, org, b) -> GatewayAuth:
    """the auth of a request of this session, built from the line as the database reads it NOW (the role is the least of the organization's · the project's · the binding's)"""
    bid, host, pin, key, gen = b
    claims = {"sub": str(me), "gw": {"binding_id": str(bid), "generation": gen, "host_id": host, "pin_id": pin, "app_key_hash": key}}
    async with w.Session() as s:
        line = await read_line(s, claims)
    return GatewayAuth(user_id=str(me), email=None, claims={}, org_id=str(org), binding_id=line.binding_id, generation=line.generation, project_id=line.project_id, role=line.role, token_claims=claims)


async def _scene(*, kind="self", max_role="owner", org_role="owner", bound=False, set_phones=True):
    engine, w = await _world()
    _owner, _mail, org = await w.person(org=True)
    me = await w.add_member(org, role=org_role, name="Me")
    p, q = await _project(w, org, member_user=me), await _project(w, org, member_user=me)
    a_p = await _agent(w, org, project=p, name="Agent P", secret=False)
    a_q = await _agent(w, org, project=q, name="Agent Q", secret=False)
    a_none = await _agent(w, org, project=None, name="Agent None", secret=False)
    a_off = await _agent(w, org, project=p, name="Agent Off", active=False, secret=False)
    _o2, _m2, other_org = await w.person(org=True)
    other_project = await _project(w, other_org)
    a_x = await _agent(w, other_org, project=other_project, name="Agent Elsewhere", secret=False)
    b = await _binding(w, org_id=org, user_id=me, project_id=(p if bound else None), kind=kind, max_role=max_role)
    sc = dict(engine=engine, w=w, org=org, me=me, p=p, q=q, a_p=a_p, a_q=a_q, a_none=a_none, a_off=a_off, a_x=a_x, b=b, host=b[1], door=Door(w))
    if set_phones:
        async with w.Session() as s:
            await ga.set_approver_pins(s, host_id=b[1], pins=[pin_row("phone-1", PHONE_A)])
            await s.commit()
    sc["auth"] = await _auth(w, me, org, b)
    return sc


async def _request(sc, *, agent=None, op=gso.OP_ISSUE, scope=SCOPE, expires=None, key_id=None, auth=None) -> gso.Requested:
    async with sc["w"].Session() as s:
        r = await gso.create_request(s, auth or sc["auth"], op=op, agent_id=agent or sc["a_p"], tool_scope=scope if op == gso.OP_ISSUE else None,
                                     expires_at=(expires or _in()) if op == gso.OP_ISSUE else None, key_id=key_id)
        await s.commit()
        return r


async def _row(sc, handle):
    return (await sc["w"].sql("SELECT * FROM gateway_secret_op_requests WHERE request_handle = :h", h=handle)).one()


def _values(sc, row, **over) -> dict:
    return {"host_id": row.host_id, "binding_id": str(row.binding_id), "generation": str(row.generation), "request_handle": row.request_handle, "op": row.op, "agent_id": str(row.agent_id),
            "args_hash": bytes(row.args_hash).hex(), **over}


async def _approve(sc, row, priv=PHONE_A, *, values=None, host=None, **ev_over):
    """the phone's yes through the SERVICE (a refusal is committed: the spent nonce stays spent, as the door does); returns True or the word"""
    host = host or row.host_id
    v = values or _values(sc, row)
    ev = await evidence(sc["w"], "authorize_secret_op", host, v, priv, **ev_over)
    async with sc["w"].Session() as s:
        try:
            r = await gso.authorize(s, host_id=host, values=v, evidence=ev)
        except ga.ApprovalError as e:
            await s.commit()
            return e.word
        await s.commit()
        return r


async def _spend(sc, handle, *, op=gso.OP_ISSUE, agent=None, scope=SCOPE, expires=None, key_id=None, auth=None, commit=True):
    """one spend in its own transaction → None when it went through, else the word"""
    async with sc["w"].Session() as s:
        try:
            await gso.spend_approval(s, auth or sc["auth"], org_id=sc["org"], request_handle=handle, op=op, agent_id=agent or sc["a_p"], tool_scope=scope if op == gso.OP_ISSUE else None, expires_at=expires if op == gso.OP_ISSUE else None, key_id=key_id)
        except gso.SecretOpError as e:
            await s.rollback()
            return e.word
        if commit:
            await s.commit()
        else:
            await s.rollback()
        return None


async def _ready(sc, **kw):
    """a request, its row and the phone's yes; returns (requested, row, expires)"""
    exp = kw.pop("expires", None) or _in()
    req = await _request(sc, expires=exp, **kw)
    row = await _row(sc, req.request_handle)
    assert await _approve(sc, row) is True
    return req, await _row(sc, req.request_handle), gso.normalise_expiry(exp)


# ── C0 · C1 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_03a_an_agent_of_another_project_is_no_agent():
    for bound in (True, False):
        sc = await _scene(bound=bound); w = sc["w"]
        try:
            async def seen(agent) -> int | None:
                async with w.Session() as s:
                    try:
                        await gso.agent_in_scope(s, sc["auth"], agent, sc["org"])
                        return None
                    except HTTPException as e:
                        return e.status_code

            assert await seen(sc["a_p"]) is None, "the bound project's own seat is inside"
            assert await seen(sc["a_q"]) == (404 if bound else None), "another project's agent: outside a project binding, inside a whole-organization one"
            assert await seen(sc["a_none"]) == (404 if bound else None), "an agent that holds no project belongs to the whole organization only"
            for gone in (sc["a_off"], sc["a_x"], uuid.uuid4(), sc["me"]):
                assert await seen(gone) == 404, ("a switched-off · another organization's · missing · a PERSON is no agent", gone)
        finally:
            await _close(sc["engine"], w)


async def test_03_invited_and_member_bindings_are_refused():
    cases = {
        "self + owner": (dict(kind="self", max_role="owner", org_role="owner"), True),
        "self + admin": (dict(kind="self", max_role="admin", org_role="admin"), True),
        "self + member": (dict(kind="self", max_role="member", org_role="owner"), False),
        "invited (always member)": (dict(kind="invited", max_role="member", org_role="owner"), False),
        "self + owner binding of a person who is only a member of the organization": (dict(kind="self", max_role="owner", org_role="member"), False),
    }
    for name, (kw, ok) in cases.items():
        sc = await _scene(**kw); w = sc["w"]
        try:
            async with w.Session() as s:
                try:
                    await gso.assert_secret_issuer(s, sc["auth"], sc["org"])
                    got = True
                except HTTPException as e:
                    got = False
                    assert (e.status_code, e.detail) == (403, gso.FORBIDDEN), name
            assert got is ok, name
        finally:
            await _close(sc["engine"], w)


async def test_03b_a_demoted_account_is_refused_before_any_key_is_touched():
    sc = await _scene(); w = sc["w"]
    try:
        async with w.Session() as s:
            await gso.assert_secret_issuer(s, sc["auth"], sc["org"])                       # (control: the same session was fine a moment ago)
        await w.sql("UPDATE org_members SET role = 'member' WHERE org_id = :o AND user_id = :u", o=sc["org"], u=sc["me"])
        fresh = await _auth(w, sc["me"], sc["org"], sc["b"])                              # the line as the next request reads it: role = least of organization · project · binding
        assert fresh.role == "member"
        async with w.Session() as s:
            with pytest.raises(HTTPException) as e:
                await gso.assert_secret_issuer(s, fresh, sc["org"])
            assert (e.value.status_code, e.value.detail) == (403, gso.FORBIDDEN)
        # another organization's id, a binding that is not confirmed any more, another account's auth
        async with w.Session() as s:
            for bad in (dict(org=uuid.uuid4()), ):
                with pytest.raises(HTTPException):
                    await gso.assert_secret_issuer(s, sc["auth"], bad["org"])
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), revoked_reason = 'owner_release', generation = generation + 1 WHERE id = :i", i=sc["b"][0])
        async with w.Session() as s:
            with pytest.raises(HTTPException):
                await gso.assert_secret_issuer(s, sc["auth"], sc["org"])
        assert (await w.sql("SELECT count(*) FROM gateway_secret_op_requests WHERE binding_id = :b", b=sc["b"][0])).scalar_one() == 0, "a refused issuer wrote no request"
    finally:
        await _close(sc["engine"], w)


# ── C2: the request ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_04_the_request_keeps_the_exact_arguments_and_one_open_request_per_binding_one_per_ten_seconds():
    sc = await _scene(); w = sc["w"]
    try:
        exp = _in(30).replace(microsecond=987654)
        req = await _request(sc, expires=exp, scope=["stories", "docs", "docs"])
        row = await _row(sc, req.request_handle)
        assert (row.op, row.agent_id, row.binding_id, row.generation, row.host_id) == (gso.OP_ISSUE, sc["a_p"], sc["b"][0], sc["b"][4], sc["host"])
        assert row.tool_scope == ["docs", "stories"] and row.expires_at == gso.normalise_expiry(exp) and row.expires_at.microsecond == 0
        assert row.confirm_code == req.confirm_code and len(req.confirm_code) == 4 and req.confirm_code.isdigit() and len(req.request_handle) == 32
        assert bytes(row.args_hash) == gso.hash_of_row(await _orm(w, req.request_handle))
        assert row.approved_at is None and row.consumed_at is None and row.cancelled_at is None
        with pytest.raises(gso.SecretOpError) as e:                                        # a second one within 10 s
            await _request(sc)
        assert (e.value.word, e.value.status_code) == (gso.RATE_LIMITED, 429)
        # 10 s later (the clock is the database's: age the first request) the new one ENDS the old one — one open request per binding
        await w.sql("UPDATE gateway_secret_op_requests SET created_at = created_at - interval '11 seconds' WHERE binding_id = :b", b=sc["b"][0])
        second = await _request(sc)
        assert (await _row(sc, req.request_handle)).cancelled_at is not None and (await _row(sc, second.request_handle)).cancelled_at is None
        assert (await w.sql("SELECT count(*) FROM gateway_secret_op_requests WHERE consumed_at IS NULL AND cancelled_at IS NULL AND binding_id = :b", b=sc["b"][0])).scalar_one() == 1
    finally:
        await _close(sc["engine"], w)


async def _orm(w, handle):
    from sqlalchemy import select

    from app.models.gateway_secret_op import GatewaySecretOpRequest

    async with w.Session() as s:
        return (await s.execute(select(GatewaySecretOpRequest).where(GatewaySecretOpRequest.request_handle == handle))).scalar_one()


async def test_05_a_connected_computer_names_its_tools_and_an_expiry_that_ends():
    sc = await _scene(); w = sc["w"]
    try:
        bad = {
            "no scope (that would mean every tool)": dict(scope=None, expires=_in()),
            "an empty scope": dict(scope=[], expires=_in()),
            "no expiry (a key that never ends)": dict(scope=SCOPE, expires=None),
            "an expiry in the past": dict(scope=SCOPE, expires=_in(-1)),
            "an expiry beyond 365 days": dict(scope=SCOPE, expires=_in(366)),
            "a naive time": dict(scope=SCOPE, expires=datetime.now() + timedelta(days=3)),
            "a non-ascii tool": dict(scope=["도구"], expires=_in()),
        }
        for name, kw in bad.items():
            async with w.Session() as s:
                with pytest.raises(gso.SecretOpError) as e:
                    await gso.create_request(s, sc["auth"], op=gso.OP_ISSUE, agent_id=sc["a_p"], tool_scope=kw["scope"], expires_at=kw["expires"])
                assert e.value.status_code in (422,) and e.value.word in ("scope_required", "expiry_required", "expiry_out_of_range"), (name, e.value.word)
        assert (await w.sql("SELECT count(*) FROM gateway_secret_op_requests WHERE binding_id = :b", b=sc["b"][0])).scalar_one() == 0, "a refused request wrote nothing"
        ok = await _request(sc, expires=_in(365) - timedelta(minutes=1))
        assert ok.request_handle
    finally:
        await _close(sc["engine"], w)


# ── C2: the phone's yes (the service, then the door) ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_06_the_phone_says_yes_to_exactly_the_request_it_saw_and_to_nothing_else():
    sc = await _scene(); w = sc["w"]
    try:
        req = await _request(sc)
        row = await _row(sc, req.request_handle)
        wrong = {
            "another hash": _values(sc, row, args_hash=gso.args_hash(op=gso.OP_REVOKE, binding_id=row.binding_id, generation=row.generation, agent_id=row.agent_id, tool_scope=None, expires_at=None, key_id=uuid.uuid4()).hex()),
            "another agent": _values(sc, row, agent_id=str(uuid.uuid4())),
            "another generation": _values(sc, row, generation=str(row.generation + 1)),
            "another operation": _values(sc, row, op=gso.OP_REVOKE),
            "another binding": _values(sc, row, binding_id=str(uuid.uuid4())),
        }
        for name, v in wrong.items():
            word = await _approve(sc, row, values=v)
            assert word in ("tuple_mismatch", "secret_request_unknown", "binding_revoked", "generation_mismatch"), (name, word)
            assert (await _row(sc, req.request_handle)).approved_at is None, f"{name}: nothing was approved"
        assert await _approve(sc, row, values=_values(sc, row, request_handle="f" * 32)) == "secret_request_unknown"
        assert await _approve(sc, row, STRANGER_KEY()) == "approver_unknown", "a key that is not on the host's list"
        async with w.Session() as s2:                                                      # (the other host has the same phone on ITS list: the signature is fine, the request is not its own)
            await ga.set_approver_pins(s2, host_id="host-someone-else", pins=[pin_row("phone-9", PHONE_A)])
            await s2.commit()
        assert await _approve(sc, row, host="host-someone-else", values=_values(sc, row, host_id="host-someone-else")) == "secret_request_unknown", "another host's door cannot approve this host's request"
        assert (await _row(sc, req.request_handle)).approved_at is None
        assert await _approve(sc, row) is True
        done = await _row(sc, req.request_handle)
        assert done.approved_at is not None and done.approver_key_id and len(bytes(done.approval_signature)) > 8
        assert await _approve(sc, row) == "secret_request_not_open", "a second yes for the same request"
    finally:
        await _close(sc["engine"], w)


def STRANGER_KEY():
    from tests.gateway_approval_support import STRANGER

    return STRANGER


async def test_07_a_request_older_than_60_seconds_an_ended_one_and_a_revoked_binding_cannot_be_approved():
    sc = await _scene(); w = sc["w"]
    try:
        req = await _request(sc)
        row = await _row(sc, req.request_handle)
        await w.sql("UPDATE gateway_secret_op_requests SET created_at = created_at - interval '61 seconds' WHERE request_handle = :h", h=req.request_handle)
        assert await _approve(sc, row) == "secret_request_not_open", "the phone had 60 s"
        await w.sql("UPDATE gateway_secret_op_requests SET created_at = clock_timestamp() WHERE request_handle = :h", h=req.request_handle)
        await w.sql("UPDATE gateway_secret_op_requests SET cancelled_at = clock_timestamp() WHERE request_handle = :h", h=req.request_handle)
        assert await _approve(sc, row) == "secret_request_not_open", "an ended request"
        await w.sql("UPDATE gateway_secret_op_requests SET cancelled_at = NULL WHERE request_handle = :h", h=req.request_handle)
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), revoked_reason = 'owner_release', generation = generation + 1 WHERE id = :i", i=sc["b"][0])
        assert await _approve(sc, row) == "binding_revoked"
        assert (await _row(sc, req.request_handle)).approved_at is None
    finally:
        await _close(sc["engine"], w)


async def test_08_the_nonce_is_spent_once_a_bad_signature_is_refused_and_a_phone_off_the_list_is_nobody():
    sc = await _scene(); w = sc["w"]
    try:
        req = await _request(sc)
        row = await _row(sc, req.request_handle)
        v = _values(sc, row)
        ev = await evidence(w, "authorize_secret_op", row.host_id, v, PHONE_A)
        async with w.Session() as s:
            assert await gso.authorize(s, host_id=row.host_id, values=v, evidence=ev) is True
            await s.commit()
        await w.sql("UPDATE gateway_secret_op_requests SET approved_at = NULL, approver_key_id = NULL, approval_nonce = NULL, approval_signature = NULL WHERE request_handle = :h", h=req.request_handle)
        async with w.Session() as s:                                                      # the SAME evidence again: its nonce is spent
            with pytest.raises(ga.ApprovalError) as e:
                await gso.authorize(s, host_id=row.host_id, values=v, evidence=ev)
            assert e.value.word == "presence_stale"
        assert await _approve(sc, row, sig="00" * 70) == "approval_bad_signature"
        assert await _approve(sc, row, PHONE_B) == "approver_unknown"
        async with w.Session() as s:                                                      # the list is the host's: the phone off it, its yes is not a yes
            await ga.set_approver_pins(s, host_id=row.host_id, pins=[])
            await s.commit()
        assert await _approve(sc, row) == "approver_unknown"
        assert (await _row(sc, req.request_handle)).approved_at is None
    finally:
        await _close(sc["engine"], w)


async def test_09_an_approval_is_spent_once_for_exactly_this_binding_operation_agent_and_arguments():
    sc = await _scene(); w = sc["w"]
    try:
        req, row, exp = await _ready(sc)
        h = req.request_handle
        # not this one: another agent · scope · expiry (even by a second) · operation · a key · another handle · another binding's session
        other_binding = await _binding(w, org_id=sc["org"], user_id=sc["me"])
        other_auth = await _auth(w, sc["me"], sc["org"], other_binding)
        refused = {
            "another agent": dict(agent=sc["a_q"], expires=exp),
            "another scope": dict(scope=["docs"], expires=exp),
            "one more tool": dict(scope=SCOPE + ["agents"], expires=exp),
            "another second": dict(expires=exp + timedelta(seconds=1)),
            "the revoke operation": dict(op=gso.OP_REVOKE, key_id=uuid.uuid4()),
            "another binding's session": dict(auth=other_auth, expires=exp),
        }
        for name, kw in refused.items():
            assert await _spend(sc, h, **kw) == gso.NOT_AUTHORIZED, name
        assert await _spend(sc, "e" * 32, expires=exp) == gso.NOT_AUTHORIZED, "another handle"
        assert (await _row(sc, h)).consumed_at is None, "no refusal spent the approval"
        assert await _spend(sc, h, expires=exp) is None, "the very arguments spend it"
        assert (await _row(sc, h)).consumed_at is not None
        assert await _spend(sc, h, expires=exp) == gso.NOT_AUTHORIZED, "once"
        # the same arguments spelled differently (scope order · repeats · the time's zone and fraction) are the SAME request
        req2, row2, exp2 = await _ready_after_gap(sc)
        assert await _spend(sc, req2.request_handle, scope=["stories", "docs", "docs"], expires=exp2.astimezone(timezone(timedelta(hours=9))).replace(microsecond=999)) is None
    finally:
        await _close(sc["engine"], w)


async def _ready_after_gap(sc):
    await sc["w"].sql("UPDATE gateway_secret_op_requests SET created_at = created_at - interval '11 seconds' WHERE binding_id = :b", b=sc["b"][0])
    return await _ready(sc)


async def test_09a_an_approval_is_good_for_60_seconds_and_only_while_its_phone_is_on_the_list():
    sc = await _scene(); w = sc["w"]
    try:
        req, row, exp = await _ready(sc)
        await w.sql("UPDATE gateway_secret_op_requests SET approved_at = approved_at - interval '61 seconds' WHERE request_handle = :h", h=req.request_handle)
        assert await _spend(sc, req.request_handle, expires=exp) == gso.NOT_AUTHORIZED, "60 s from the yes"
        await w.sql("UPDATE gateway_secret_op_requests SET approved_at = clock_timestamp() WHERE request_handle = :h", h=req.request_handle)
        async with w.Session() as s:
            await ga.set_approver_pins(s, host_id=row.host_id, pins=[pin_row("phone-2", PHONE_B)])
            await s.commit()
        assert await _spend(sc, req.request_handle, expires=exp) == gso.NOT_AUTHORIZED, "the phone left the host's list: its yes goes with it"
        async with w.Session() as s:
            await ga.set_approver_pins(s, host_id=row.host_id, pins=[pin_row("phone-1", PHONE_A)])
            await s.commit()
        assert await _spend(sc, req.request_handle, expires=exp) is None, "back on the list: valid again (the approvals of the invitation work the same)"
    finally:
        await _close(sc["engine"], w)


async def test_09c_an_agent_that_left_the_scope_or_was_switched_off_after_the_yes_gets_no_key():
    """C0 again at the spend (codex round 1, HIGH): the yes was for an agent inside the binding when asked — the agent is read once more where the approval is spent."""
    for how in ("off", "other_project_binding"):
        sc = await _scene(bound=True); w = sc["w"]
        try:
            req, row, exp = await _ready(sc)
            if how == "off":
                await w.sql("UPDATE members SET is_active = false WHERE id = :a", a=sc["a_p"])
                bad = None
            else:
                bad = sc["a_q"]                                  # (an agent of ANOTHER project: the same approval for it is not this request's anyway — the hash says so; the scope question is asked first)
            async with w.Session() as s:
                try:
                    await gso.spend_approval(s, sc["auth"], org_id=sc["org"], request_handle=req.request_handle, op=gso.OP_ISSUE, agent_id=bad or sc["a_p"], tool_scope=SCOPE, expires_at=exp)
                    got = None
                except HTTPException as e:
                    got = e.status_code
                except gso.SecretOpError as e:
                    got = e.word
                await s.rollback()
            assert got == 404, (how, got)
            assert (await _row(sc, req.request_handle)).consumed_at is None, "a refused spend leaves the yes unspent"
            if how == "off":
                await w.sql("UPDATE members SET is_active = true WHERE id = :a", a=sc["a_p"])
                assert await _spend(sc, req.request_handle, expires=exp) is None, "back inside: the same yes still works (it was never spent)"
        finally:
            await _close(sc["engine"], w)


async def test_09d_the_organization_of_the_spend_is_the_sessions_own():
    sc = await _scene(bound=True); w = sc["w"]
    try:
        req, row, exp = await _ready(sc)
        async with w.Session() as s:
            with pytest.raises(gso.SecretOpError):
                await gso.spend_approval(s, sc["auth"], org_id=uuid.uuid4(), request_handle=req.request_handle, op=gso.OP_ISSUE, agent_id=sc["a_p"], tool_scope=SCOPE, expires_at=exp)
            await s.rollback()
        assert (await _row(sc, req.request_handle)).consumed_at is None
        assert await _spend(sc, req.request_handle, expires=exp) is None, "the session's own organization: it goes through"
    finally:
        await _close(sc["engine"], w)


async def test_09e_retiring_an_agent_keeps_the_record_of_the_secret_operations_asked_for_it():
    """the agent-retirement decision list (`AGENT_TABLE_POLICY`, story 5055) says `keep` for this table: the request rows are an audit record — and the real retirement statements run on a schema that has the table."""
    from app.services import agent_retire as ar

    assert ar.AGENT_TABLE_POLICY["gateway_secret_op_requests"] == "keep"
    sc = await _scene(); w = sc["w"]
    try:
        req, row, exp = await _ready(sc)
        await w.sql("UPDATE members SET is_active = false WHERE id = :a", a=sc["a_p"])
        async with w.Session() as s:
            out = await ar.retire_one(s, sc["org"], sc["a_p"])
            await s.commit()
        assert out["refused"] is None and out["agents"] == 1, out
        assert "gateway_secret_op_requests" not in out["rows"], "the table is not one of the surfaces the retirement deletes from"
        kept = await _row(sc, req.request_handle)
        assert kept.agent_id == sc["a_p"] and kept.approved_at is not None, "the request and the phone's yes stay as the record"
        async with w.Session() as s:
            with pytest.raises(HTTPException) as e:
                await gso.spend_approval(s, sc["auth"], org_id=sc["org"], request_handle=req.request_handle, op=gso.OP_ISSUE, agent_id=sc["a_p"], tool_scope=SCOPE, expires_at=exp)
            assert e.value.status_code == 404, "an open yes for a retired agent spends nothing"
            await s.rollback()
    finally:
        await _close(sc["engine"], w)


async def test_06a_a_request_that_turns_60_seconds_old_between_the_read_and_the_write_gets_no_yes():
    """codex round 1, MEDIUM: the age and the open state are on the UPDATE that writes the yes, and exactly one row must change."""
    sc = await _scene(); w = sc["w"]
    try:
        req = await _request(sc, expires=_in())
        row = await _row(sc, req.request_handle)
        v = _values(sc, row)
        ev = await evidence(w, "authorize_secret_op", row.host_id, v, PHONE_A)
        async with w.Session() as s:
            real = s.execute

            async def late(stmt, *a, **k):
                out = await real(stmt, *a, **k)
                if "AND created_at >= clock_timestamp()" in str(stmt) and str(stmt).lstrip().startswith("SELECT 1 FROM gateway_secret_op_requests"):
                    await real(text("UPDATE gateway_secret_op_requests SET created_at = created_at - interval '61 seconds' WHERE id = :i"), {"i": row.id})     # (the clock ran on after the read said «open»)
                return out

            s.execute = late
            word = None
            try:
                await gso.authorize(s, host_id=row.host_id, values=v, evidence=ev)
            except ga.ApprovalError as e:
                word = e.word
            await s.commit()
        assert word == "secret_request_not_open", word
        assert (await _row(sc, req.request_handle)).approved_at is None, "no yes was written for an expired request"
    finally:
        await _close(sc["engine"], w)


async def test_09b_the_revoke_of_a_key_is_one_more_secret_operation_with_its_own_arguments():
    sc = await _scene(); w = sc["w"]
    try:
        key = uuid.uuid4()
        req = await _request(sc, op=gso.OP_REVOKE, key_id=key)
        row = await _row(sc, req.request_handle)
        assert row.op == gso.OP_REVOKE and row.key_id == key and row.tool_scope is None and row.expires_at is None
        assert await _approve(sc, row) is True
        assert await _spend(sc, req.request_handle, op=gso.OP_REVOKE, key_id=uuid.uuid4()) == gso.NOT_AUTHORIZED, "another key"
        assert await _spend(sc, req.request_handle, op=gso.OP_ISSUE, expires=_in()) == gso.NOT_AUTHORIZED, "the issue operation"
        assert await _spend(sc, req.request_handle, op=gso.OP_REVOKE, key_id=key) is None
    finally:
        await _close(sc["engine"], w)


# ── C4 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def test_10_a_revoked_binding_spends_nothing():
    sc = await _scene(); w = sc["w"]
    try:
        req, row, exp = await _ready(sc)
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), revoked_reason = 'owner_release', generation = generation + 1 WHERE id = :i", i=sc["b"][0])
        assert await _spend(sc, req.request_handle, expires=exp) == gso.NOT_AUTHORIZED
        assert (await _row(sc, req.request_handle)).consumed_at is None
    finally:
        await _close(sc["engine"], w)


async def test_10a_a_rolled_back_transaction_gives_the_approval_back():
    sc = await _scene(); w = sc["w"]
    try:
        req, row, exp = await _ready(sc)
        assert await _spend(sc, req.request_handle, expires=exp, commit=False) is None          # spent inside a transaction that is then rolled back (the work failed after it)
        assert (await _row(sc, req.request_handle)).consumed_at is None
        assert await _spend(sc, req.request_handle, expires=exp) is None, "the approval is still good (inside its 60 s)"
    finally:
        await _close(sc["engine"], w)


# ── the door ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def _sign(sc, host, vals, priv=PHONE_A):
    d = sc["door"]
    n = (await d.ok("presence_challenge", {"host_id": host}))["nonce"]
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec

    from tests.gateway_approval_support import kid

    m = ga.approval_message("authorize_secret_op", vals, kid(priv), bytes.fromhex(n))
    return {"nonce": n, "key_id": kid(priv), "sig": priv.sign(m, ec.ECDSA(hashes.SHA256())).hex()}


async def test_11_the_door_lists_what_waits_and_takes_the_phones_yes_and_refuses_a_bad_shape_before_a_nonce_is_spent():
    sc = await _scene(); w = sc["w"]
    try:
        d, host = sc["door"], sc["host"]
        assert (await d.ok("open_secret_op_requests", {"host_id": host})) == {"requests": []}
        req = await _request(sc)
        row = await _row(sc, req.request_handle)
        listed = (await d.ok("open_secret_op_requests", {"host_id": host}))["requests"]
        assert len(listed) == 1
        r = listed[0]
        assert (r["request_handle"], r["op"], r["agent_id"], r["agent_name"], r["tool_scope"], r["confirm_code"], r["args_hash"], r["pin_id"]) == (
            req.request_handle, gso.OP_ISSUE, str(sc["a_p"]), "Agent P", ["docs", "stories"], req.confirm_code, bytes(row.args_hash).hex(), sc["b"][2])
        assert r["expires_at"].endswith("Z") and r["active_keys"] == 0 and r["key_id"] is None
        assert set(r) == {"request_handle", "binding_id", "generation", "op", "agent_id", "agent_name", "key_id", "tool_scope", "expires_at", "active_keys", "pin_id", "confirm_code", "args_hash", "created_at_ms"}
        assert (await Door(w).ok("open_secret_op_requests", {"host_id": "host-someone-else"})) == {"requests": []}, "another host sees nothing of this one"
        v = _values(sc, row)
        args = {**{k: v[k] for k in v}, "generation": str(row.generation)}
        # a shape the page does not have is refused BEFORE a nonce is spent: an operation word that is not one of the two · a field the op does not have · a hash that is not 64 hex
        n_before = (await w.sql("SELECT count(*) FROM gateway_presence_nonces WHERE used_at IS NOT NULL")).scalar_one()
        ev = await _sign(sc, host, v)
        assert await d.word("authorize_secret_op", {**args, "op": "agent_key_delete", "approval": ev}) == "bad_request"
        assert await d.word("authorize_secret_op", {**args, "approval": ev, "extra": 1}) == "bad_request"
        assert await d.word("authorize_secret_op", {**args, "args_hash": "AB" * 32, "approval": ev}) == "bad_request"
        assert (await w.sql("SELECT count(*) FROM gateway_presence_nonces WHERE used_at IS NOT NULL")).scalar_one() == n_before, "none of those spent the nonce"
        # no approval at all, then a yes for another hash, then the yes
        assert await d.word("authorize_secret_op", {**args, "approval": None}) in ("approver_missing", "bad_request")
        assert await d.word("authorize_secret_op", {**args, "args_hash": "00" * 32, "approval": await _sign(sc, host, {**v, "args_hash": "00" * 32})}) == "tuple_mismatch"
        ok = await d.ok("authorize_secret_op", {**args, "approval": await _sign(sc, host, v)})
        assert ok == {"request_handle": req.request_handle, "state": "approved"}
        assert (await d.ok("open_secret_op_requests", {"host_id": host})) == {"requests": []}, "an approved request waits for no one"
        assert await d.word("authorize_secret_op", {**args, "approval": await _sign(sc, host, v)}) == "secret_request_not_open"
    finally:
        await _close(sc["engine"], w)


async def test_12_the_door_words_and_ops_are_the_contracts_and_the_server_hash_is_the_vectors_hash():
    import pathlib

    from app.services import gateway_door_handler as gdh

    vec = json.loads((pathlib.Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json").read_text())
    assert sorted(gdh.WORDS) == sorted(vec["error_words"]) and {"secret_request_unknown", "secret_request_not_open"} <= gdh.WORDS
    assert set(gdh._OPS) == set(vec["ops"]) and {"authorize_secret_op", "open_secret_op_requests"} <= set(gdh._OPS)
    assert gso.SIGNED_FIELDS == vec["approval"]["authorize_secret_op"]["fields"]
    so = vec["secret_op"]
    i, r = so["issue"], so["revoke"]
    h = lambda **kw: gso.args_hash(**kw).hex()                                                             # noqa: E731
    assert h(op=i["op"], binding_id=i["binding_id"], generation=int(i["generation"]), agent_id=i["agent_id"], tool_scope=i["scope"], expires_at=datetime.fromisoformat(i["expires_at"].replace("Z", "+00:00")), key_id=None) == i["args_hash_hex"]
    assert h(op=r["op"], binding_id=r["binding_id"], generation=int(r["generation"]), agent_id=r["agent_id"], tool_scope=None, expires_at=None, key_id=r["key_id"]) == r["args_hash_hex"]
    exp = datetime.fromisoformat(i["expires_at"].replace("Z", "+00:00"))
    for same in so["same_hash"]:
        assert h(op=i["op"], binding_id=i["binding_id"], generation=1, agent_id=i["agent_id"], tool_scope=same["scope"], expires_at=exp.astimezone(timezone(timedelta(hours=9))).replace(microsecond=5), key_id=None) == same["args_hash_hex"]
    assert len({o["args_hash_hex"] for o in so["other_hash"]} | {i["args_hash_hex"]}) == len(so["other_hash"]) + 1, "every other spelling of the arguments is another hash"
    assert so["limits"] == {"request_open_s": gso.REQUEST_OPEN_S, "approval_valid_s": gso.APPROVAL_VALID_S, "request_gap_s": gso.REQUEST_GAP_S, "expiry_max_days": gso.MAX_EXPIRY_DAYS}
    with pytest.raises(ValueError):
        gso.args_hash(op=gso.OP_ISSUE, binding_id=i["binding_id"], generation=1, agent_id=i["agent_id"], tool_scope=SCOPE, expires_at=exp, key_id=uuid.uuid4())     # an issue names no key
    with pytest.raises(ValueError):
        gso.args_hash(op=gso.OP_REVOKE, binding_id=i["binding_id"], generation=1, agent_id=i["agent_id"], tool_scope=SCOPE, expires_at=None, key_id=uuid.uuid4())   # a revoke names no scope


async def test_13_no_web_route_reaches_the_approval_or_the_list():
    from pathlib import Path

    from app.main import app

    paths = {getattr(r, "path", "") for r in app.routes}
    assert not any("secret_op" in p or "secret-op" in p for p in paths), "nothing in a web route's path"
    root = Path(__file__).resolve().parents[1] / "app"
    import re

    users = [str(p.relative_to(root)) for p in root.rglob("*.py") if re.search(r"import gateway_secret_op|gateway_secret_op import|GatewaySecretOpRequest", p.read_text()) and p.name != "gateway_secret_op.py"]
    assert sorted(users) == ["models/__init__.py", "services/gateway_agent_keys.py", "services/gateway_door_handler.py"], users   # P2: the key routes' service is the third reader (it spends the approval; it never lists or signs one)
