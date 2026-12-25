"""story 5216 (S3b) — the owner's phone says yes: the approver pins of a host, the approval of a pending binding, the notice of a new device.

Real PG; the services are called straight (no web route reaches them — pinned below). Pins, each RED when the thing it pins is taken away:
  · the host's list is replaced whole, the last one wins; a bad list changes nothing;
  · `confirm` of a binding that needs an approver opens only with an approval of THAT binding at ITS generation by a key that is STILL on the host's list (a phone taken off the list takes its approvals with it);
  · a signature is trusted only from a key of THIS host's list, over the binding's OWN values, with a nonce that is spent once (T28);
  · a notice is made by the binding's creation from its own values; only a pin's signature acknowledges or revokes it, once; an acknowledgement approves nothing (T31 · T32).
"""
from __future__ import annotations

import os
import uuid
from pathlib import Path

import pytest
from sqlalchemy import text

from app.services import gateway_approval as ga
from tests.gateway_approval_support import PHONE_A, PHONE_B, STRANGER, approve_values, evidence, kid, notice_values, pin_row, spki
from tests.gateway_presence_support import challenge
from tests.test_4752_account_delete_realdb import _close, _world
from tests.test_5216_gateway_invitation_realdb import _abort, _binding, _confirm, _consume, _invite, _pin, _run, _wait_blocked

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as global_engine
    await global_engine.dispose()


async def _try(w, fn, **kw):
    """One service call in its own transaction; a refusal is COMMITTED (what the door does with a refused evidence: the spent nonce stays spent) and answered as its word."""
    async with w.Session() as s:
        try:
            r = await fn(s, **kw)
        except ga.ApprovalError as e:
            await s.commit()
            return e.word
        await s.commit()
        return r


async def _pins(w, host, *rows):
    return await _try(w, ga.set_approver_pins, host_id=host, pins=list(rows))


async def _weak(w):
    """A pending binding that needs an approver (a weak consume), and its owner."""
    owner, _, org_id = await w.person(org=True)
    plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
    c = await _consume(w, plain, weak=True)
    assert c.ok and c.requires_approver is True
    c.owner = owner
    return org_id, c


async def _approve(w, c, priv=PHONE_A, *, values=None, host=None, **over):
    host = host or c.pin["host_id"]
    v = values or approve_values(c)
    ev = await evidence(w, "approve_binding", host, v, priv, **over)
    return await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence=ev)


async def _count(w, table, **where) -> int:
    cond = " AND ".join(f"{k} = :{k}" for k in where) or "true"
    return (await w.sql(f"SELECT count(*) FROM {table} WHERE {cond}", **where)).scalar_one()


async def test_01_the_hosts_list_is_replaced_whole_and_a_bad_list_changes_nothing():
    engine, w = await _world()
    try:
        h = f"host-{uuid.uuid4().hex[:8]}"
        other = f"host-{uuid.uuid4().hex[:8]}"
        assert await _pins(w, h, pin_row("p1", PHONE_A), pin_row("p2", PHONE_B)) == 2
        assert await _pins(w, other, pin_row("q1", PHONE_A)) == 1
        assert await _count(w, "gateway_approver_pins", host_id=h) == 2
        assert await _pins(w, h, pin_row("p3", PHONE_B)) == 1, "the last list wins"
        rows = (await w.sql("SELECT approver_pin_id AS pin_id, key_id FROM gateway_approver_pins WHERE host_id = :h", h=h)).all()
        assert [(r.pin_id, r.key_id) for r in rows] == [("p3", kid(PHONE_B))]
        assert await _count(w, "gateway_approver_pins", host_id=other) == 1, "another host's list is not touched"
        good = pin_row("p9", PHONE_A)
        bad_lists = {
            "duplicate pin_id": [good, pin_row("p9", PHONE_B)],
            "more than 16": [pin_row(f"x{i}", PHONE_A) for i in range(17)],
            "extra field": [{**good, "note": "x"}],
            "the old name of the field": [{"pin_id": "p9", "phone_spki": spki(PHONE_A).hex()}],
            "missing field": [{"approver_pin_id": "p9"}],
            "not hex": [{"approver_pin_id": "p9", "phone_spki": "zz" * 91}],
            "upper case hex": [{"approver_pin_id": "p9", "phone_spki": spki(PHONE_A).hex().upper()}],
            "short": [{"approver_pin_id": "p9", "phone_spki": spki(PHONE_A).hex()[:-2]}],
            "wrong header": [{"approver_pin_id": "p9", "phone_spki": ("00" + spki(PHONE_A).hex()[2:])}],
            "off the curve": [{"approver_pin_id": "p9", "phone_spki": spki(PHONE_A).hex()[:-2] + format((spki(PHONE_A)[-1] + 1) % 256, "02x")}],
            "empty pin_id": [{"approver_pin_id": "", "phone_spki": spki(PHONE_A).hex()}],
            "pin_id too long": [{"approver_pin_id": "p" * 129, "phone_spki": spki(PHONE_A).hex()}],
            "a good one and a bad one": [good, {"approver_pin_id": "p8", "phone_spki": "00"}],
        }
        for name, lst in bad_lists.items():
            assert await _try(w, ga.set_approver_pins, host_id=h, pins=lst) == "bad_request", name
        assert await _try(w, ga.set_approver_pins, host_id=h, pins="nope") == "bad_request"
        assert await _try(w, ga.set_approver_pins, host_id="", pins=[]) == "bad_request"
        rows = (await w.sql("SELECT approver_pin_id AS pin_id FROM gateway_approver_pins WHERE host_id = :h", h=h)).all()
        assert [r.pin_id for r in rows] == ["p3"], "nothing a bad list said was kept"
        assert await _pins(w, h) == 0 and await _count(w, "gateway_approver_pins", host_id=h) == 0, "an empty list takes every phone off"
        sixteen = [pin_row(f"y{i}", PHONE_A) for i in range(16)]
        assert await _pins(w, h, *sixteen) == 16
    finally:
        await _close(engine, w)


async def test_02_a_confirm_that_needs_an_approver_opens_with_the_approval_of_this_binding_and_no_other():
    engine, w = await _world()
    try:
        org_id, c = await _weak(w)
        host = c.pin["host_id"]
        assert (await _confirm(w, c)).reason == "approval_required"
        assert await _pins(w, host, pin_row("ph", PHONE_A)) == 1
        assert (await _confirm(w, c)).reason == "approval_required", "a list alone approves nothing"
        # an approval of ANOTHER binding of the same host does not open this one
        plain2, _ = await _invite(w, org_id, c.owner, kind="invited", new_person_name="Lee")
        c2 = await _consume(w, plain2, _pin(host_id=host), weak=True)
        assert c2.ok
        assert await _approve(w, c2) is True
        assert (await _confirm(w, c)).reason == "approval_required"
        assert await _approve(w, c) is True
        r = await _confirm(w, c)
        assert r.ok, r.reason
        assert (await _binding(w, c.binding_id))["state"] == "confirmed"
        assert await _count(w, "gateway_binding_approvals", binding_id=c.binding_id) == 1
        # a second approval of the same generation changes nothing
        assert await _approve(w, c) == "not_pending"
        assert await _count(w, "gateway_binding_approvals", binding_id=c.binding_id) == 1
    finally:
        await _close(engine, w)


async def test_03_a_phone_taken_off_the_hosts_list_takes_its_approvals_with_it():
    engine, w = await _world()
    try:
        _, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))
        assert await _approve(w, c) is True
        await _pins(w, host, pin_row("other", PHONE_B))      # the list now has another phone, not this one
        assert (await _confirm(w, c)).reason == "approval_required", "the key that approved is no longer the host's"
        await _pins(w, host)
        assert (await _confirm(w, c)).reason == "approval_required"
        await _pins(w, host, pin_row("back", PHONE_A))       # put back: the approval it gave is good again
        assert (await _confirm(w, c)).ok
    finally:
        await _close(engine, w)


async def test_04_a_signature_counts_only_from_a_key_of_this_hosts_list_over_the_bindings_own_values():
    engine, w = await _world()
    try:
        _, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))
        await _pins(w, "another-host", pin_row("qh", PHONE_B))
        assert await _approve(w, c, STRANGER) == "approver_unknown", "a key nobody listed"
        assert await _approve(w, c, PHONE_B) == "approver_unknown", "a key of ANOTHER host's list"
        # the right key, one signed value at a time not the binding's own
        for field, other in (("pin_id", "pin-x"), ("pin_type", "approver"), ("account_id", str(uuid.uuid4())), ("role", "admin"), ("scope_hash", "00" * 32), ("app_key_hash", "ab" * 32),
                             ("host_instance_nonce", "inst-x"), ("generation", "7")):
            assert await _approve(w, c, values=approve_values(c, **{field: other})) == "tuple_mismatch", field
        ghost = uuid.uuid4()
        gv = approve_values(c, binding_id=str(ghost))
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=ghost, values=gv, evidence=await evidence(w, "approve_binding", host, gv)) == "binding_unknown"
        # a binding of ANOTHER host: its host's key list is the only one that counts, and this host is not it
        await _pins(w, "host-two", pin_row("ph2", PHONE_B))
        v2 = approve_values(c, host_id="host-two")
        assert await _try(w, ga.approve_binding, host_id="host-two", binding_id=c.binding_id, values=v2, evidence=await evidence(w, "approve_binding", "host-two", v2, PHONE_B)) == "binding_unknown"
        # a signature made over other values than the ones the call names
        v = approve_values(c)
        ev = await evidence(w, "approve_binding", host, approve_values(c, role="admin"), PHONE_A)
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence=ev) == "approval_bad_signature"
        # a signature of ANOTHER operation (same values' worth) is not an approval
        ev = await evidence(w, "acknowledge_notice", host, {k: v[k] for k in ("host_id", "binding_id", "pin_id", "account_id", "role", "scope_hash")}, PHONE_A)
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence=ev) == "approval_bad_signature"
        # evidence shapes
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence=None) == "approver_missing"
        ev = await evidence(w, "approve_binding", host, v)
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence={**ev, "sig": ""}) == "approver_missing"
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence={**ev, "nonce": "zz"}) == "presence_stale"
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence={**ev, "key_id": "nothex"}) == "approval_bad_signature"
        assert await _count(w, "gateway_binding_approvals", binding_id=c.binding_id) == 0, "none of those approved anything"
        assert (await _confirm(w, c)).reason == "approval_required"
        # the host's own nonce: one issued to ANOTHER host does not do, and a used one does not do twice
        ev_other_host = await evidence(w, "approve_binding", "another-host", v)
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence=ev_other_host) == "presence_stale"
        ev = await evidence(w, "approve_binding", host, v)
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence=ev) is True
        assert await _try(w, ga.approve_binding, host_id=host, binding_id=c.binding_id, values=v, evidence=ev) == "presence_stale", "a nonce is spent once"
    finally:
        await _close(engine, w)


async def test_05_an_approval_is_for_a_pending_binding_of_this_host_and_a_late_one_changes_nothing():
    engine, w = await _world()
    try:
        _, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))
        assert (await _abort(w, c)).ok
        assert await _approve(w, c) == "not_pending"
        assert await _count(w, "gateway_binding_approvals", binding_id=c.binding_id) == 0
        assert await _approve(w, c, host="no-such-host", values=approve_values(c, host_id="no-such-host")) == "approver_unknown", "a host with no list approves nothing"
    finally:
        await _close(engine, w)


async def test_06_the_notice_is_made_with_the_binding_from_its_own_values_and_only_a_pin_acknowledges_it():
    engine, w = await _world()
    try:
        org_id, c = await _weak(w)
        host = c.pin["host_id"]
        n = (await w.sql("SELECT * FROM gateway_binding_notices WHERE binding_id = :b", b=c.binding_id)).one()
        assert (n.org_id, n.host_id, n.pin_id, n.account_user_id, n.kind, n.max_role, n.acknowledged_at) == (org_id, host, c.pin["pin_id"], c.account_user_id, "invited", "member", None)
        open_ = await _run(w, ga.open_notices, org_id=org_id)
        assert [x["binding_id"] for x in open_] == [c.binding_id]
        await _pins(w, host, pin_row("ph", PHONE_A))
        v = notice_values(c)
        assert await _try(w, ga.acknowledge_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=await evidence(w, "acknowledge_notice", host, v, STRANGER)) == "approver_unknown"
        assert await _try(w, ga.acknowledge_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=None) == "approver_missing"
        bad = notice_values(c, role="admin")
        assert await _try(w, ga.acknowledge_notice, host_id=host, binding_id=c.binding_id, values=bad, evidence=await evidence(w, "acknowledge_notice", host, bad)) == "tuple_mismatch"
        # a signature for the approval is not an acknowledgement
        va = approve_values(c)
        assert await _try(w, ga.acknowledge_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=await evidence(w, "approve_binding", host, va)) == "approval_bad_signature"
        assert (await w.sql("SELECT acknowledged_at FROM gateway_binding_notices WHERE binding_id = :b", b=c.binding_id)).scalar_one() is None
        assert await _try(w, ga.acknowledge_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=await evidence(w, "acknowledge_notice", host, v)) is True
        row = (await w.sql("SELECT acknowledged_at, acknowledged_key_id FROM gateway_binding_notices WHERE binding_id = :b", b=c.binding_id)).one()
        assert row.acknowledged_at is not None and row.acknowledged_key_id == kid(PHONE_A)
        assert await _try(w, ga.acknowledge_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=await evidence(w, "acknowledge_notice", host, v)) == "already_acknowledged"
        assert await _run(w, ga.open_notices, org_id=org_id) == []
        # T31: acknowledging is not approving
        assert (await _confirm(w, c)).reason == "approval_required"
        assert await _count(w, "gateway_binding_approvals", binding_id=c.binding_id) == 0
        # a notice of a binding that is not there
        ghost = notice_values(c, binding_id=str(uuid.uuid4()))
        assert await _try(w, ga.acknowledge_notice, host_id=host, binding_id=uuid.UUID(ghost["binding_id"]), values=ghost, evidence=await evidence(w, "acknowledge_notice", host, ghost)) == "notice_unknown"
    finally:
        await _close(engine, w)


async def test_07_a_pin_can_answer_the_notice_with_a_revocation_and_nobody_else_can():
    engine, w = await _world()
    try:
        org_id, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))
        v = notice_values(c)
        assert await _try(w, ga.revoke_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=await evidence(w, "revoke_notice", host, v, STRANGER)) == "approver_unknown"
        assert await _try(w, ga.revoke_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=await evidence(w, "acknowledge_notice", host, v)) == "approval_bad_signature", "an acknowledgement does not revoke"
        assert (await _binding(w, c.binding_id))["state"] == "pending"
        assert await _try(w, ga.revoke_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=await evidence(w, "revoke_notice", host, v)) is True
        b = await _binding(w, c.binding_id)
        assert (b["state"], b["revoked_reason"]) == ("revoked", "owner_phone"), b
        assert (await w.sql("SELECT acknowledged_at IS NOT NULL FROM gateway_binding_notices WHERE binding_id = :b", b=c.binding_id)).scalar_one() is True
        assert (await _confirm(w, c)).ok is False, "a binding the owner's phone revoked does not confirm"
    finally:
        await _close(engine, w)


async def test_08_the_tables_guard_themselves():
    engine, w = await _world()
    try:
        org_id, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))
        await _approve(w, c)

        async def refused(sql, **kw):
            async with w.Session() as s:
                with pytest.raises(Exception):
                    await s.execute(text(sql), kw)
                    await s.commit()

        await refused("UPDATE gateway_binding_approvals SET key_id = :k", k="00" * 32)
        await refused("UPDATE gateway_approver_pins SET approver_pin_id = 'z' WHERE host_id = :h", h=host)
        await refused("UPDATE gateway_binding_notices SET max_role = 'owner' WHERE binding_id = :b", b=c.binding_id)
        await refused("UPDATE gateway_binding_notices SET acknowledged_at = now() WHERE binding_id = :b", b=c.binding_id)   # a time without a key
        # a notice of an invited person is never owner or admin (as the binding's own rule): the unique row is made room for first, so only that rule can refuse it
        await w.sql("DELETE FROM gateway_binding_notices WHERE binding_id = :b", b=c.binding_id)
        ins = "INSERT INTO gateway_binding_notices (binding_id, org_id, host_id, pin_id, account_user_id, kind, max_role) SELECT id, org_id, host_id, pin_id, account_user_id, 'invited', '{r}' FROM gateway_bindings WHERE id = :b"
        await refused(ins.format(r="admin"), b=c.binding_id)
        await refused(ins.format(r="owner"), b=c.binding_id)
        await w.sql(ins.format(r="member"), b=c.binding_id)      # (the control: the same row with the member role is fine)
        # the same length rules as the binding's own columns, and the shape of a key id
        await w.sql("DELETE FROM gateway_binding_notices WHERE binding_id = :b", b=c.binding_id)
        await refused("INSERT INTO gateway_binding_notices (binding_id, org_id, host_id, pin_id, account_user_id, kind, max_role) SELECT id, org_id, '', pin_id, account_user_id, 'self', 'owner' FROM gateway_bindings WHERE id = :b", b=c.binding_id)
        await refused("INSERT INTO gateway_binding_notices (binding_id, org_id, host_id, pin_id, account_user_id, kind, max_role) SELECT id, org_id, host_id, repeat('p', 129), account_user_id, 'self', 'owner' FROM gateway_bindings WHERE id = :b", b=c.binding_id)
        await w.sql("INSERT INTO gateway_binding_notices (binding_id, org_id, host_id, pin_id, account_user_id, kind, max_role) SELECT id, org_id, host_id, pin_id, account_user_id, 'self', 'owner' FROM gateway_bindings WHERE id = :b", b=c.binding_id)
        await refused("UPDATE gateway_binding_notices SET acknowledged_at = clock_timestamp(), acknowledged_key_id = 'x' WHERE binding_id = :b", b=c.binding_id)
        for bad_host in ("''", "repeat('h', 129)"):
            await refused(f"INSERT INTO gateway_binding_approvals (binding_id, host_id, generation, tuple_hash, key_id, nonce, signature) VALUES (:b, {bad_host}, 77, decode(:t, 'hex'), :k, :n, decode('3000000000000000', 'hex'))",
                          b=c.binding_id, t="00" * 32, k=kid(PHONE_A), n=uuid.uuid4().bytes)
        await refused("INSERT INTO gateway_approver_pins (host_id, pin_id, phone_spki, key_id) VALUES ('h', 'p', decode('00', 'hex'), 'x')")
        await refused("INSERT INTO gateway_binding_approvals (binding_id, host_id, generation, tuple_hash, key_id, nonce, signature) VALUES (:b, 'h', 5, decode('00', 'hex'), 'x', decode('00','hex'), decode('00','hex'))", b=c.binding_id)
    finally:
        await _close(engine, w)


async def test_09_nothing_but_the_steps_names_the_approval_code_and_no_route_answers_it():
    app_dir = Path(__file__).resolve().parents[1] / "app"
    importers = sorted(str(p.relative_to(app_dir)) for p in app_dir.rglob("*.py") if "gateway_approval" in p.read_text() and p.name != "gateway_approval.py")
    # (the session door's handler — no web route — is the one caller that is not a step: it takes the phone's list and its approvals off the door)
    # (story 5236: the secret-operation service takes the phone's signature check — `_verified` — for its own op `authorize_secret_op`; reached from the door handler only, pinned in test_5236 test_13)
    assert importers == ["models/__init__.py", "services/gateway_binding.py", "services/gateway_door_handler.py", "services/gateway_invitation.py", "services/gateway_secret_op.py"], importers
    from app.main import app
    paths = [getattr(r, "path", "").lower() for r in app.routes]
    assert not [p for p in paths if "gateway" in p or "approver-pin" in p or "approver_pin" in p or "binding-notice" in p or "binding_notice" in p or "door" in p]
    tables = ("gateway_approver_pins", "gateway_binding_approvals", "gateway_binding_notices")
    named = sorted(str(p.relative_to(app_dir)) for p in app_dir.rglob("*.py") if any(t in p.read_text() for t in tables))
    # (story 5236: the spend of a secret-operation approval asks `gateway_approver_pins` — READ ONLY — whether the phone that said yes is still on the host's list, in the one statement that spends it)
    assert named == ["models/gateway_approval.py", "services/gateway_approval.py", "services/gateway_secret_op.py", "services/org_transfer/registry.py", "services/project_purge.py"], named


async def test_10_the_statement_that_confirms_asks_for_the_approval_itself_whatever_the_callers_read_said():
    """`confirm` reads `approval_exists` only to give the word `approval_required`; the one statement that moves pending → confirmed asks again, for THIS binding, THIS generation, THIS host, a key STILL on the list.
    Pinned by calling that statement straight, and by rows the services never write (another generation, another host): none of them opens it."""
    from app.services import gateway_binding as gb
    from app.services.gateway_invitation import _sha

    engine, w = await _world()
    try:
        org_id, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))

        async def confirm_now(needs=True):
            async with w.Session() as s:
                ok = await gb.confirm_binding(s, binding_id=c.binding_id, generation=c.generation, attempt_handle_hash=_sha(bytes.fromhex(c.attempt_handle)), host_id=host, pin_id=c.pin["pin_id"],
                                              app_key_hash=c.pin["app_key_hash"], host_instance_nonce=c.pin["host_instance_nonce"], needs_approval=needs)
                await s.commit()
                return ok

        async def put(generation, host_id, key_id):
            await w.sql("INSERT INTO gateway_binding_approvals (binding_id, host_id, generation, tuple_hash, key_id, nonce, signature) VALUES (:b, :h, :g, decode(:t, 'hex'), :k, :n, decode('3000000000000000', 'hex'))",
                        b=c.binding_id, h=host_id, g=generation, t="00" * 32, k=key_id, n=uuid.uuid4().bytes)

        async def clear():
            await w.sql("DELETE FROM gateway_binding_approvals WHERE binding_id = :b", b=c.binding_id)

        assert await confirm_now() is False, "no approval: the statement itself refuses (not only the read before it)"
        await _pins(w, "another-host", pin_row("elsewhere", PHONE_A))     # (the other host lists the key too: only the row's own host is what keeps it out)
        for label, gen, h, key in (("another generation", c.generation + 1, host, kid(PHONE_A)), ("an approval row of another host", c.generation, "another-host", kid(PHONE_A)),
                                   ("a key the host does not list", c.generation, host, kid(PHONE_B))):
            await put(gen, h, key)
            assert await confirm_now() is False, label
            await clear()
        # an approval of ANOTHER binding of this host, at the same generation, by a listed key
        plain2, _ = await _invite(w, org_id, c.owner, kind="invited", new_person_name="Lee")
        c2 = await _consume(w, plain2, _pin(host_id=host), weak=True)
        assert c2.ok
        await w.sql("INSERT INTO gateway_binding_approvals (binding_id, host_id, generation, tuple_hash, key_id, nonce, signature) VALUES (:b, :h, :g, decode(:t, 'hex'), :k, :n, decode('3000000000000000', 'hex'))",
                    b=c2.binding_id, h=host, g=c.generation, t="00" * 32, k=kid(PHONE_A), n=uuid.uuid4().bytes)
        assert await confirm_now() is False, "an approval of another binding"
        await clear()
        await w.sql("DELETE FROM gateway_binding_approvals WHERE binding_id = :b", b=c2.binding_id)
        assert (await _binding(w, c.binding_id))["state"] == "pending"
        await put(c.generation, host, kid(PHONE_A))
        assert await confirm_now() is True, "the true approval opens it"
        # a binding that is NOT marked `requires_approver` but whose confirmation proved less (`needs_approval=True`): the statement wants the approval all the same
        plain3, _ = await _invite(w, org_id, c.owner, kind="invited", new_person_name="Park")
        c3 = await _consume(w, plain3, _pin(host_id=host))
        assert c3.ok and c3.requires_approver is False
        async with w.Session() as s:
            assert await gb.confirm_binding(s, binding_id=c3.binding_id, generation=c3.generation, attempt_handle_hash=_sha(bytes.fromhex(c3.attempt_handle)), host_id=host, pin_id=c3.pin["pin_id"],
                                            app_key_hash=c3.pin["app_key_hash"], host_instance_nonce=c3.pin["host_instance_nonce"], needs_approval=True) is False
    finally:
        await _close(engine, w)


async def test_11_a_revocation_by_the_phone_locks_the_binding_before_the_notice():
    """The one lock order of the gateway (seat → invitation → binding; the notice hangs on the binding): while another transaction holds the binding, the revoking call has NOT yet taken the notice's row."""
    import asyncio

    engine, w = await _world()
    try:
        _, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))
        v = notice_values(c)
        ev = await evidence(w, "revoke_notice", host, v)
        async with w.Session() as holder:
            await holder.execute(text("SELECT 1 FROM gateway_bindings WHERE id = :b FOR UPDATE"), {"b": c.binding_id})
            task = asyncio.create_task(_try(w, ga.revoke_notice, host_id=host, binding_id=c.binding_id, values=v, evidence=ev))
            await _wait_blocked(w, "gateway_bindings")
            async with w.Session() as probe:
                got = (await probe.execute(text("SELECT 1 FROM gateway_binding_notices WHERE binding_id = :b FOR UPDATE NOWAIT"), {"b": c.binding_id})).first()
                assert got is not None, "the notice's row is free while the revocation waits for the binding"
                await probe.rollback()
            await holder.rollback()
        assert await asyncio.wait_for(task, 30) is True
        assert (await _binding(w, c.binding_id))["state"] == "revoked"
    finally:
        await _close(engine, w)


async def test_12_a_replacement_of_the_hosts_list_cannot_slip_between_the_confirm_and_its_approval():
    """The confirming statement's snapshot is taken when it starts: the approving key's row on the list is held FOR SHARE before that, so a replacement of the list waits for the confirmation (and one that already
    committed is seen). While the confirmation waits for the binding's row, the replacement is blocked on the pin row; when the confirmation is done, the replacement goes through and the binding stays confirmed."""
    import asyncio

    from app.services import gateway_binding as gb
    from app.services.gateway_invitation import _sha

    engine, w = await _world()
    try:
        _, c = await _weak(w)
        host = c.pin["host_id"]
        await _pins(w, host, pin_row("ph", PHONE_A))
        assert await _approve(w, c) is True

        async def confirm_now():
            async with w.Session() as s:
                ok = await gb.confirm_binding(s, binding_id=c.binding_id, generation=c.generation, attempt_handle_hash=_sha(bytes.fromhex(c.attempt_handle)), host_id=host, pin_id=c.pin["pin_id"],
                                              app_key_hash=c.pin["app_key_hash"], host_instance_nonce=c.pin["host_instance_nonce"], needs_approval=True)
                await s.commit()
                return ok

        async with w.Session() as holder:
            await holder.execute(text("SELECT 1 FROM gateway_bindings WHERE id = :b FOR UPDATE"), {"b": c.binding_id})
            confirming = asyncio.create_task(confirm_now())
            await _wait_blocked(w, "gateway_bindings")           # the confirmation holds the pin row and waits for the binding
            removing = asyncio.create_task(_try(w, ga.set_approver_pins, host_id=host, pins=[]))
            await _wait_blocked(w, "DELETE FROM gateway_approver_pins")      # the replacement (its DELETE) waits for the confirmation
            await holder.rollback()
        assert await asyncio.wait_for(confirming, 30) is True
        assert await asyncio.wait_for(removing, 30) == 0
        assert (await _binding(w, c.binding_id))["state"] == "confirmed"
    finally:
        await _close(engine, w)
