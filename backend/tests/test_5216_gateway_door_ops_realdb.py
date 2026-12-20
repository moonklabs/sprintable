"""story 5216 (S7b) — the door operations behind the session door, judged by the SERVER (real PG): the session (`issue_session` · `refresh_session`), the reads (`list_bindings` · `snapshot`),
the owner's release (`revoke`) and the revoke outbox (alembic 0524) the door pushes from. The shapes are the contract vectors'.
"""
from __future__ import annotations

import json
import uuid
from pathlib import Path

import pytest

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _generation, _no_rate_limit, _origin, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_me_story_realdb import _call, _scene

from app.services import gateway_door_ops as ops
from app.services import gateway_binding as bindings

pytestmark = pytestmark

VECTORS = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json").read_text(encoding="utf-8"))


async def _refused(coro, err):
    with pytest.raises(ops.DoorOpError) as e:
        await coro
    assert e.value.err == err, (e.value.err, e.value.detail)


async def _ops(s, fn, **kw):
    async with s["w"].Session() as db:
        out = await fn(db, **kw)
        await db.commit()
        return out


async def _binding_on(w, host, *, org_id, user_id, project_id=None, confirmed=True):
    """a binding like `_binding` but on a chosen host (the identity columns of a row never change, so another host's line is made there)"""
    from app.services.gateway_binding import create_binding

    pin, key = f"pin-{uuid.uuid4().hex[:10]}", uuid.uuid4().hex + uuid.uuid4().hex
    async with w.Session() as db:
        row = await create_binding(db, host_id=host, pin_id=pin, app_key_hash=key, pin_type="workspace", kind="invited", org_id=org_id, account_user_id=user_id, max_role="member", project_id=project_id)
        await db.commit()
        bid = row.id
    if confirmed:
        await w.sql("UPDATE gateway_bindings SET state = 'confirmed', confirmed_at = now(), generation = generation + 1 WHERE id = :i", i=bid)
    return bid, host, pin, key, await _generation(w, bid)


def _pin(s):
    bid, host, pin, key, gen = s["b"]
    return dict(host_id=host, pin_id=pin, app_key_hash=key)


async def test_01_a_confirmed_binding_gets_a_session_that_the_gateway_reads():
    s = await _scene(); w = s["w"]
    try:
        out = await _ops(s, ops.issue_session, **_pin(s))
        assert set(out) == {"session_token", "expires_in_s", "binding_id", "generation"}
        assert out["expires_in_s"] == 1800 and out["binding_id"] == str(s["b"][0]) and out["generation"] == str(s["b"][4]) and isinstance(out["generation"], str)
        assert len(out["session_token"]) >= 43
        r = await _call(w, out["session_token"], "GET", "/api/v2/conversations")           # the token is read by the gateway's own door: an allowed line answers
        assert r.status_code == 200, r.text[:200]
    finally:
        await _close(s["engine"], w)


async def test_02_no_session_for_what_is_not_a_live_confirmed_line():
    s = await _scene(); w = s["w"]
    try:
        pin = _pin(s)
        await _refused(_ops(s, ops.issue_session, **{**pin, "host_id": "host-other"}), "binding_unknown")           # another host's pin
        await _refused(_ops(s, ops.issue_session, **{**pin, "pin_id": "pin-none"}), "binding_unknown")
        await _refused(_ops(s, ops.issue_session, **{**pin, "app_key_hash": "0" * 64}), "binding_unknown")          # the pin with a key that is not its own
        pending = await _binding(w, org_id=s["org"], user_id=s["me"], project_id=s["p"], confirmed=False)
        await _refused(_ops(s, ops.issue_session, host_id=pending[1], pin_id=pending[2], app_key_hash=pending[3]), "binding_unknown")    # a pending attempt is not a session
        # the seat is gone / the account is off / the project is gone
        await w.sql("UPDATE org_members SET deleted_at = now() WHERE org_id = :o AND user_id = :u", o=s["org"], u=s["me"])
        await _refused(_ops(s, ops.issue_session, **pin), "membership_gone")
        await w.sql("UPDATE org_members SET deleted_at = NULL WHERE org_id = :o AND user_id = :u", o=s["org"], u=s["me"])
        await w.sql("UPDATE users SET is_active = false WHERE id = :u", u=s["me"])
        await _refused(_ops(s, ops.issue_session, **pin), "membership_gone")
        await w.sql("UPDATE users SET is_active = true WHERE id = :u", u=s["me"])
        await w.sql("UPDATE projects SET deleted_at = now() WHERE id = :p", p=s["p"])
        await _refused(_ops(s, ops.issue_session, **pin), "scope_forbidden")
        await w.sql("UPDATE projects SET deleted_at = NULL WHERE id = :p", p=s["p"])
        assert (await _ops(s, ops.issue_session, **pin))["binding_id"] == str(s["b"][0])        # the same pin, the line whole again: a session (the refusals above were the line's, not the pin's)
        await _ops(s, ops.revoke, host_id=pin["host_id"], binding_id=s["b"][0], reason="owner_release")
        await _refused(_ops(s, ops.issue_session, **pin), "binding_revoked")
    finally:
        await _close(s["engine"], w)


async def test_03_refresh_is_for_the_generation_the_caller_holds():
    s = await _scene(); w = s["w"]
    try:
        pin, gen = _pin(s), s["b"][4]
        out = await _ops(s, ops.refresh_session, **pin, generation=gen)
        assert out["generation"] == str(gen)
        await _refused(_ops(s, ops.refresh_session, **pin, generation=gen + 1), "generation_mismatch")
        await _refused(_ops(s, ops.refresh_session, **pin, generation=gen - 1), "generation_mismatch")
        await w.sql("UPDATE gateway_bindings SET generation = generation + 1 WHERE id = :i", i=s["b"][0])     # the line moved on (a bump)
        await _refused(_ops(s, ops.refresh_session, **pin, generation=gen), "generation_mismatch")
        assert (await _ops(s, ops.refresh_session, **pin, generation=gen + 1))["generation"] == str(gen + 1)
        await _ops(s, ops.revoke, host_id=pin["host_id"], binding_id=s["b"][0], reason="owner_release")
        await _refused(_ops(s, ops.refresh_session, **pin, generation=gen + 2), "binding_revoked")
        await _refused(_ops(s, ops.refresh_session, **pin, generation=gen), "binding_revoked")          # an ended line is `binding_revoked` whatever generation the caller holds (not `generation_mismatch`)
    finally:
        await _close(s["engine"], w)


async def test_04_list_and_snapshot_have_the_vectors_shapes_and_only_the_hosts_own_lines():
    s = await _scene(); w = s["w"]
    try:
        whole_org = await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None)
        await _binding(w, org_id=s["org"], user_id=s["me"], project_id=s["p"], confirmed=False)
        other = await _binding_on(w, "host-other", org_id=s["org"], user_id=s["me"], project_id=s["p"])
        host = s["b"][1]
        lst = await _ops(s, ops.list_bindings, host_id=host)
        lst = {"bindings": [b for b in lst["bindings"] if b["org_id"] == str(s["org"])]}              # (the host's name is shared by the scenes of this run: this scene's lines only)
        want_keys = set(VECTORS["response_shapes"]["list_bindings_ok"]["result"]["bindings"][0])
        assert len(lst["bindings"]) == 3 and all(set(b) == want_keys for b in lst["bindings"])
        by_id = {b["binding_id"]: b for b in lst["bindings"]}
        assert str(other[0]) not in by_id                                                         # another host's line is not listed
        mine = by_id[str(s["b"][0])]
        assert mine["project_ids"] == [str(s["p"])] and by_id[str(whole_org[0])]["project_ids"] == []        # [] is the whole organization
        assert mine["state"] == "confirmed" and mine["generation"] == str(s["b"][4]) and mine["role"] == "member" and mine["org_id"] == str(s["org"])
        assert mine["account"]["user_id"] == str(s["me"]) and mine["account"]["device_only"] is False and isinstance(mine["account"]["display_name"], str)
        assert isinstance(mine["created_at_ms"], int) and isinstance(mine["requires_approver"], bool)
        assert sorted(b["state"] for b in lst["bindings"]) == ["confirmed", "confirmed", "pending"]
        assert s["b"][3] not in json.dumps(lst)                                                   # no key hash in the owner's list
        snap = await _ops(s, ops.snapshot, host_id=host)
        snap = {**snap, "bindings": [b for b in snap["bindings"] if b["org_id"] == str(s["org"])]}
        want_snap = set(VECTORS["response_shapes"]["snapshot_ok"]["result"]["bindings"][0])
        assert set(snap) == {"taken_at_ms", "bindings"} and isinstance(snap["taken_at_ms"], int) and len(snap["bindings"]) == 3
        assert all(set(b) == want_snap for b in snap["bindings"])
        sb = {b["binding_id"]: b for b in snap["bindings"]}
        assert sb[str(s["b"][0])]["app_key_hash"] == s["b"][3] and sb[str(s["b"][0])]["project_ids"] == [str(s["p"])] and str(other[0]) not in sb
        empty = await _ops(s, ops.snapshot, host_id="host-nobody")
        assert empty["bindings"] == []
    finally:
        await _close(s["engine"], w)


async def test_05_the_owners_release_ends_the_line_and_is_the_same_the_second_time():
    s = await _scene(); w = s["w"]
    try:
        host, bid = s["b"][1], s["b"][0]
        r0 = await _call(w, s["tok"], "GET", "/api/v2/conversations")
        assert r0.status_code == 200
        out = await _ops(s, ops.revoke, host_id=host, binding_id=bid, reason="owner_release")
        assert out == {"generation": str(s["b"][4] + 1)}
        assert (await _call(w, s["tok"], "GET", "/api/v2/conversations")).status_code == 401           # the live session ends with the very next request
        assert await _ops(s, ops.revoke, host_id=host, binding_id=bid, reason="owner_release") == out        # again: nothing changes, the same answer
        assert await _generation(w, bid) == s["b"][4] + 1
        await _refused(_ops(s, ops.revoke, host_id=host, binding_id=uuid.uuid4(), reason="owner_release"), "binding_unknown")
        await _refused(_ops(s, ops.revoke, host_id="host-other", binding_id=bid, reason="owner_release"), "binding_unknown")      # another host's door cannot release it
        await _refused(_ops(s, ops.revoke, host_id=host, binding_id=bid, reason="anything"), "bad_request")
    finally:
        await _close(s["engine"], w)


async def _outbox(w, org):
    return [tuple(r) for r in (await w.sql(
        "SELECT o.binding_id, o.host_id, o.pin_id, o.generation, o.delivered_at IS NOT NULL FROM gateway_revoke_outbox o JOIN gateway_bindings b ON b.id = o.binding_id WHERE b.org_id = :o ORDER BY o.id", o=org
    )).all()]


async def test_06_every_way_a_binding_ends_leaves_exactly_one_outbox_line_with_the_revoking_generation():
    s = await _scene(); w = s["w"]
    try:
        assert await _outbox(w, s["org"]) == []
        bid, host, pin, key, gen = s["b"]
        await _ops(s, ops.revoke, host_id=host, binding_id=bid, reason="owner_release")                  # the owner's release
        await _ops(s, ops.revoke, host_id=host, binding_id=bid, reason="owner_release")                  # …again: still one line
        assert await _outbox(w, s["org"]) == [(bid, host, pin, gen + 1, False)]
        # a removed member, a deleted account, a deleted project — through the service functions the real paths call
        b2 = await _binding(w, org_id=s["org"], user_id=s["me"], project_id=s["p"])
        async with w.Session() as db:
            assert await bindings.revoke_bindings_of_project(db, org_id=s["org"], project_id=s["p"]) == [b2[0]]
            await db.commit()
        b3 = await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None)
        async with w.Session() as db:
            assert await bindings.revoke_bindings_of_member(db, user_id=s["me"], org_id=s["org"]) == [b3[0]]
            await db.commit()
        rows = await _outbox(w, s["org"])
        assert [r[0] for r in rows] == [bid, b2[0], b3[0]] and [r[3] for r in rows] == [gen + 1, b2[4] + 1, b3[4] + 1]
        # a pending attempt that is GIVEN UP is not a revocation: no session ever came from it
        pend = await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None, confirmed=False)
        await w.sql("UPDATE gateway_bindings SET state = 'aborted', revoked_at = now(), revoked_reason = 'x', generation = generation + 1 WHERE id = :i", i=pend[0])
        assert len(await _outbox(w, s["org"])) == 3
    finally:
        await _close(s["engine"], w)


async def test_07_a_revocation_that_rolls_back_leaves_no_outbox_line():
    s = await _scene(); w = s["w"]
    try:
        async with w.Session() as db:
            assert await bindings.revoke_binding(db, s["b"][0], "owner_release") is True
            await db.rollback()
        assert await _outbox(w, s["org"]) == [] and await _generation(w, s["b"][0]) == s["b"][4]
    finally:
        await _close(s["engine"], w)


async def test_08_the_door_reads_a_hosts_open_lines_oldest_first_and_marks_them_told():
    s = await _scene(); w = s["w"]
    try:
        host = s["b"][1]
        await w.sql("UPDATE gateway_revoke_outbox SET delivered_at = now() WHERE delivered_at IS NULL AND host_id IN (:h, 'host-other')", h=host)       # the shared database's older open lines are told already
        extra = await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None)
        foreign = await _binding_on(w, "host-other", org_id=s["org"], user_id=s["me"], project_id=None)
        for b, h in ((s["b"], host), (extra, host), (foreign, "host-other")):
            await _ops(s, ops.revoke, host_id=h, binding_id=b[0], reason="owner_release")
        open_ = await _ops(s, ops.open_revokes, host_id=host)
        assert [o["binding_id"] for o in open_] == [str(s["b"][0]), str(extra[0])]                 # this host's two, oldest first; the other host's is not here
        assert set(open_[0]) == {"outbox_id", "binding_id", "pin_id", "generation"} and isinstance(open_[0]["generation"], str)
        assert (await _ops(s, ops.mark_revokes_delivered, host_id=host, outbox_ids=[open_[0]["outbox_id"]])) == 1
        assert (await _ops(s, ops.mark_revokes_delivered, host_id=host, outbox_ids=[open_[0]["outbox_id"]])) == 0       # told once
        assert [o["binding_id"] for o in await _ops(s, ops.open_revokes, host_id=host)] == [str(extra[0])]
        assert [o["binding_id"] for o in await _ops(s, ops.open_revokes, host_id="host-other")] == [str(foreign[0])]
        assert await _ops(s, ops.mark_revokes_delivered, host_id=host, outbox_ids=[]) == 0
    finally:
        await _close(s["engine"], w)


async def _outbox_of_host(w, host):
    return [tuple(r) for r in (await w.sql("SELECT binding_id, pin_id, generation FROM gateway_revoke_outbox WHERE host_id = :h ORDER BY id", h=host)).all()]


async def test_09_the_outbox_line_outlives_the_binding_the_organization_delete_takes_with_it():
    """the real organization delete ends the bindings first (a line is written) and then the organization row goes, which cascades the binding rows away: the line must stay (it is the record the door pushes from)"""
    s = await _scene(); w = s["w"]
    try:
        host = f"host-{uuid.uuid4().hex[:10]}"
        b = await _binding_on(w, host, org_id=s["org"], user_id=s["me"], project_id=None)
        async with w.Session() as db:
            assert b[0] in await bindings.revoke_bindings_of_organization(db, org_id=s["org"])        # (the scene's own line goes with it)
            await db.commit()
        revoked_gen = await _generation(w, b[0])
        await w.sql("DELETE FROM organizations WHERE id = :o", o=s["org"])
        assert (await w.sql("SELECT count(*) FROM gateway_bindings WHERE id = :i", i=b[0])).scalar_one() == 0, "the binding row went with the organization"
        assert await _outbox_of_host(w, host) == [(b[0], b[2], revoked_gen)]
    finally:
        await _close(s["engine"], w)


async def test_10_a_confirmed_binding_deleted_outright_leaves_one_line_and_nothing_else_does():
    """a row that goes WITHOUT a revoking update (a hard delete of the account row) still tells the host: one line, the generation a revocation would have written; a pending or already-told binding adds nothing"""
    s = await _scene(); w = s["w"]
    try:
        host = f"host-{uuid.uuid4().hex[:10]}"
        confirmed = await _binding_on(w, host, org_id=s["org"], user_id=s["me"], project_id=None)
        pending = await _binding_on(w, host, org_id=s["org"], user_id=s["me"], project_id=None, confirmed=False)
        ended = await _binding_on(w, host, org_id=s["org"], user_id=s["me"], project_id=None)
        async with w.Session() as db:
            assert await bindings.revoke_binding(db, ended[0], "owner_release") is True
            await db.commit()
        ended_gen = await _generation(w, ended[0])
        await w.sql("DELETE FROM gateway_bindings WHERE id IN (:a, :b, :c)", a=confirmed[0], b=pending[0], c=ended[0])
        assert await _outbox_of_host(w, host) == [(ended[0], ended[2], ended_gen), (confirmed[0], confirmed[2], confirmed[4] + 1)]
    finally:
        await _close(s["engine"], w)


async def test_11_the_door_marks_only_its_own_hosts_lines_told():
    s = await _scene(); w = s["w"]
    try:
        host = s["b"][1]
        mine = await _binding_on(w, host, org_id=s["org"], user_id=s["me"], project_id=None)
        other = await _binding_on(w, "host-other", org_id=s["org"], user_id=s["me"], project_id=None)
        for b, h in ((mine, host), (other, "host-other")):
            await _ops(s, ops.revoke, host_id=h, binding_id=b[0], reason="owner_release")
        ids = {r.binding_id: r.id for r in (await w.sql("SELECT id, binding_id FROM gateway_revoke_outbox WHERE binding_id IN (:a, :b)", a=mine[0], b=other[0])).all()}
        assert await _ops(s, ops.mark_revokes_delivered, host_id=host, outbox_ids=[ids[mine[0]], ids[other[0]]]) == 1       # the other host's line is not this door's to mark
        assert (await w.sql("SELECT delivered_at IS NOT NULL FROM gateway_revoke_outbox WHERE id = :i", i=ids[other[0]])).scalar_one() is False
    finally:
        await _close(s["engine"], w)

