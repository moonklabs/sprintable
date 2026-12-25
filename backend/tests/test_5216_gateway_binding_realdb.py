"""story 5216 (S1) — the binding line of a second computer's person: `gateway_bindings`, its generation, and the paths that end it.

Real PG, the real routes where a route ends a binding. Pins (each is RED when the thing it pins is taken away):
  · the table refuses a pin type it does not know (or none), a key that is not 64 lower-case hex, an invited binding above `member` — in the database, not only in the helper;
  · a pin or a key that was ever bound is never bound again (the row stays after it ends);
  · the generation rises by exactly one in every write — the trigger refuses a write that leaves it, lowers it, skips it, changes who the binding is, moves a state backward or writes a closed row;
    two writers at once end with both counted;
  · a person removed from an organization / an account deleted / an organization deleted ends the bindings in the same transaction (reason named, generation raised once), and only the ones it should;
  · a role that moved (or did not) never touches the generation — it is read afresh by every request (S4, PO 12-18);
  · nothing but the service names the table."""
from __future__ import annotations

import asyncio
import os
import uuid
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from tests.test_4752_account_delete_realdb import _close, _world

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]

_KEY = "ab" * 32


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


@pytest.fixture(autouse=True)
def _no_rate_limit(monkeypatch):
    from app.core.rate_limit import limiter
    monkeypatch.setattr(limiter, "enabled", False)


def _bearer(tokens: dict) -> dict:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def _k(n: int) -> str:
    return f"{n:02x}" * 32


async def _bind(w, *, org_id, user_id, host="host-a", pin=None, key=None, kind="invited", role="member", pin_type="workspace", n=None):
    """A `pending` binding through the service (committed). `n` makes a distinct pin and key."""
    from app.services.gateway_binding import create_binding

    n = n if n is not None else int(uuid.uuid4().int % 200) + 1
    async with w.Session() as s:
        row = await create_binding(s, host_id=host, pin_id=pin or f"pin-{uuid.uuid4().hex[:10]}", app_key_hash=key or f"{uuid.uuid4().hex}{uuid.uuid4().hex}",
                                   pin_type=pin_type, kind=kind, org_id=org_id, account_user_id=user_id, max_role=role)
        await s.commit()
        return row.id


async def _confirm(w, bid) -> None:
    """The confirmation is the next piece; here a confirmed row is made the one way the table allows: a write that raises the generation by one."""
    await w.sql("UPDATE gateway_bindings SET state = 'confirmed', confirmed_at = now(), generation = generation + 1 WHERE id = :i", i=bid)


async def _row(w, bid) -> dict:
    async with w.Session() as s:
        r = (await s.execute(text("SELECT state, generation, revoked_reason, revoked_at IS NOT NULL AS closed FROM gateway_bindings WHERE id = :i"), {"i": bid})).one_or_none()
    return dict(r._mapping) if r else {}


async def _seat(w, org_id, user_id):
    async with w.Session() as s:
        return (await s.execute(text("SELECT id FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL"), {"o": org_id, "u": user_id})).scalar_one()


# ── the table's own rules ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_a_binding_is_refused_for_a_pin_type_a_key_or_a_role_the_server_does_not_take():
    from app.services.gateway_binding import GatewayBindingError, create_binding

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        base = dict(host_id="h", pin_id="p", app_key_hash=_KEY, pin_type="workspace", kind="invited", org_id=org_id, account_user_id=owner, max_role="member")
        bad = {
            "bad_pin_type": [dict(pin_type=None), dict(pin_type=""), dict(pin_type="device"), dict(pin_type="Workspace"), dict(pin_type="workspace ")],
            "bad_app_key_hash": [dict(app_key_hash=_KEY.upper()), dict(app_key_hash=_KEY[:-1]), dict(app_key_hash=_KEY + "a"), dict(app_key_hash="sha256:" + _KEY),
                                 dict(app_key_hash=_KEY + "\n"), dict(app_key_hash="g" * 64), dict(app_key_hash=""), dict(app_key_hash=None)],
            "bad_kind": [dict(kind="owner"), dict(kind=None)],
            "bad_max_role": [dict(max_role="superuser"), dict(max_role=None)],
            "invited_role_too_high": [dict(max_role="owner"), dict(max_role="admin")],
            "bad_host_id": [dict(host_id=""), dict(host_id="x" * 129)],
            "bad_pin_id": [dict(pin_id=""), dict(pin_id="x" * 129)],
        }
        for code, variants in bad.items():
            for v in variants:
                async with w.Session() as s:
                    with pytest.raises(GatewayBindingError) as e:
                        await create_binding(s, **{**base, **v})
                    assert e.value.code == code, (code, v, e.value.code)
        # a `self` binding may carry a higher role; an invited one may not
        async with w.Session() as s:
            row = await create_binding(s, **{**base, "kind": "self", "max_role": "owner"})
            assert row.state == "pending" and row.generation == 0
            await s.rollback()
        # the database refuses the same things when a writer skips the helper
        for col, val in (("pin_type", "device"), ("app_key_hash", _KEY.upper()), ("kind", "admin"), ("max_role", "root")):
            vals = {"pin_type": "workspace", "app_key_hash": _k(7), "kind": "self", "max_role": "owner", col: val}
            with pytest.raises(IntegrityError):
                await w.sql(
                    "INSERT INTO gateway_bindings (id, host_id, pin_id, app_key_hash, pin_type, kind, org_id, account_user_id, max_role) VALUES (:i, 'h', :p, :k, :t, :kd, :o, :u, :r)",
                    i=uuid.uuid4(), p=f"raw-{col}", k=vals["app_key_hash"], t=vals["pin_type"], kd=vals["kind"], o=org_id, u=owner, r=vals["max_role"],
                )
        with pytest.raises(IntegrityError):   # invited + admin in the table itself
            await w.sql("INSERT INTO gateway_bindings (id, host_id, pin_id, app_key_hash, pin_type, kind, org_id, account_user_id, max_role) VALUES (:i, 'h', 'raw-inv', :k, 'workspace', 'invited', :o, :u, 'admin')",
                        i=uuid.uuid4(), k=_k(8), o=org_id, u=owner)
        assert (await w.sql("SELECT count(*) FROM gateway_bindings WHERE account_user_id = :u", u=owner)).scalar_one() == 0
    finally:
        await _close(engine, w)


async def test_02_a_pin_or_a_key_that_was_ever_bound_is_never_bound_again_even_after_the_binding_ended():
    from app.services.gateway_binding import GatewayBindingError, create_binding, revoke_binding

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        h1, h2 = f"h1-{uuid.uuid4().hex[:10]}", f"h2-{uuid.uuid4().hex[:10]}"   # a fresh namespace per run: the rows of an earlier run stay (they are never deleted)
        first = await _bind(w, org_id=org_id, user_id=owner, host=h1, pin="pin-1", key=_k(1))

        async def again(**over):
            async with w.Session() as s:
                try:
                    await create_binding(s, **{**dict(host_id=h1, pin_id="pin-1", app_key_hash=_k(1), pin_type="workspace", kind="invited", org_id=org_id, account_user_id=owner, max_role="member"), **over})
                except GatewayBindingError as e:
                    return e.code
                await s.commit()
                return "made"

        assert await again(app_key_hash=_k(2)) == "pin_already_bound"          # same host + pin, another key
        assert await again(pin_id="pin-2") == "key_already_bound"              # same host + key, another pin
        async with w.Session() as s:
            assert await revoke_binding(s, first, "test")
            await s.commit()
        assert await again(app_key_hash=_k(2)) == "pin_already_bound"          # the row stays after it ended — that is the refusal
        assert await again(pin_id="pin-2") == "key_already_bound"
        assert await again(host_id=h2) == "made"                               # another host is another namespace
        # a refusal leaves the session usable: the failed insert is rolled back to a savepoint, so a valid binding made in the SAME session afterwards is kept
        async with w.Session() as s:
            with pytest.raises(GatewayBindingError):
                await create_binding(s, host_id=h1, pin_id="pin-1", app_key_hash=_k(3), pin_type="workspace", kind="invited", org_id=org_id, account_user_id=owner, max_role="member")
            await create_binding(s, host_id=h1, pin_id="pin-3", app_key_hash=_k(3), pin_type="workspace", kind="invited", org_id=org_id, account_user_id=owner, max_role="member")
            await s.commit()
        assert (await w.sql("SELECT count(*) FROM gateway_bindings WHERE host_id IN (:a, :b)", a=h1, b=h2)).scalar_one() == 3
    finally:
        await _close(engine, w)


# ── the generation ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_03_the_generation_rises_by_exactly_one_in_every_write_and_the_table_refuses_any_other_write():
    from app.services.gateway_binding import bump, revoke_binding

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        bid = await _bind(w, org_id=org_id, user_id=owner)
        assert (await _row(w, bid))["generation"] == 0

        async def refused(sql: str):
            with pytest.raises((IntegrityError, DBAPIError)):
                await w.sql(sql, i=bid)

        # a write that leaves it, repeats it, lowers it, skips ahead
        await refused("UPDATE gateway_bindings SET revoked_reason = 'x' WHERE id = :i")
        await refused("UPDATE gateway_bindings SET generation = generation WHERE id = :i")
        await refused("UPDATE gateway_bindings SET generation = generation + 2 WHERE id = :i")
        await refused("UPDATE gateway_bindings SET generation = 0, state = 'confirmed' WHERE id = :i")
        assert (await _row(w, bid))["generation"] == 0
        async with w.Session() as s:
            assert await bump(s, binding_ids=[bid]) == [bid]
            await s.commit()
        assert (await _row(w, bid))["generation"] == 1
        await refused("UPDATE gateway_bindings SET generation = 0 WHERE id = :i")          # it cannot fall back to a number it had
        # who the binding is never changes
        _, _, other_org = await w.person(org=True, name="Other Owner")
        someone = await w.add_member(org_id, role="member", name="Someone")
        for col, val in (("host_id", "'other'"), ("pin_id", "'other'"), ("app_key_hash", f"'{_k(9)}'"), ("kind", "'self'"), ("requires_approver", "true"),
                         ("org_id", f"'{other_org}'"), ("account_user_id", f"'{someone}'")):
            await refused(f"UPDATE gateway_bindings SET {col} = {val}, generation = generation + 1 WHERE id = :i")
        # the highest role never changes either (checked on a `self` binding, where the other rules of the table would allow the new value)
        selfb = await _bind(w, org_id=org_id, user_id=owner, kind="self", role="admin")
        with pytest.raises((IntegrityError, DBAPIError)):
            await w.sql("UPDATE gateway_bindings SET max_role = 'member', generation = generation + 1 WHERE id = :i", i=selfb)
        assert (await _row(w, selfb))["generation"] == 0
        await w.sql("UPDATE gateway_bindings SET org_id = org_id, generation = generation + 1 WHERE id = :i", i=bid)   # a no-op on the identity is a write like any other: allowed, raised by one
        assert (await _row(w, bid))["generation"] == 2
        # a binding that is not closed carries no revoke time or reason; a closed one always does (codex r1: an open row stamped «revoked» would later confirm as if nothing happened)
        await refused("UPDATE gateway_bindings SET revoked_at = now(), generation = generation + 1 WHERE id = :i")
        await refused("UPDATE gateway_bindings SET revoked_reason = 'x', generation = generation + 1 WHERE id = :i")
        await refused("UPDATE gateway_bindings SET id = gen_random_uuid(), generation = generation + 1 WHERE id = :i")
        # a state only moves forward
        await _confirm(w, bid)
        await w.sql("UPDATE gateway_bindings SET generation = generation + 1 WHERE id = :i", i=bid)   # a write that leaves the state where it is is a write like any other
        await refused("UPDATE gateway_bindings SET state = 'confirmed' WHERE id = :i")   # …and still has to raise the generation
        assert (await _row(w, bid))["generation"] == 4
        await refused("UPDATE gateway_bindings SET state = 'pending', generation = generation + 1 WHERE id = :i")
        await refused("UPDATE gateway_bindings SET state = 'aborted', revoked_at = now(), generation = generation + 1 WHERE id = :i")
        async with w.Session() as s:
            assert await revoke_binding(s, bid, "done")
            await s.commit()
        closed = await _row(w, bid)
        assert closed["state"] == "revoked" and closed["generation"] == 5 and closed["revoked_reason"] == "done" and closed["closed"] is True
        # a pending binding may be given up (aborted) — the one other way a binding ends
        ab = await _bind(w, org_id=org_id, user_id=owner)
        await w.sql("UPDATE gateway_bindings SET state = 'aborted', revoked_at = now(), revoked_reason = 'gave up', generation = generation + 1 WHERE id = :i", i=ab)
        assert (await _row(w, ab))["state"] == "aborted"
        cf = await _bind(w, org_id=org_id, user_id=owner)
        await _confirm(w, cf)
        with pytest.raises((IntegrityError, DBAPIError)):   # a confirmed binding is revoked, not «given up»
            await w.sql("UPDATE gateway_bindings SET state = 'aborted', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=cf)
        with pytest.raises((IntegrityError, DBAPIError)):   # a closed state needs its time
            await w.sql("UPDATE gateway_bindings SET state = 'revoked', generation = generation + 1 WHERE id = :i", i=cf)
        # a closed row is never written again — by SQL or by the service
        await refused("UPDATE gateway_bindings SET generation = generation + 1 WHERE id = :i")
        async with w.Session() as s:
            assert await revoke_binding(s, bid, "again") is False
            assert await bump(s, binding_ids=[bid]) == []
            await s.commit()
        assert await _row(w, bid) == closed
        with pytest.raises(ValueError):   # a bump that names nobody never reaches everyone
            async with w.Session() as s:
                await bump(s)
        with pytest.raises(ValueError):
            async with w.Session() as s:
                await bump(s, org_id=org_id)
    finally:
        await _close(engine, w)


async def test_04_two_writers_at_once_end_with_both_counted():
    from app.services.gateway_binding import bump

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        bid = await _bind(w, org_id=org_id, user_id=owner)

        async def one():
            async with w.Session() as s:
                got = await bump(s, binding_ids=[bid])
                await s.commit()
                return got

        results = await asyncio.gather(*[one() for _ in range(6)])
        assert all(r == [bid] for r in results)
        assert (await _row(w, bid))["generation"] == 6, "a bump that read the generation first and wrote it after would lose some"
    finally:
        await _close(engine, w)


# ── the paths that end a binding ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_05_removing_a_person_from_an_organization_ends_their_bindings_there_and_only_there():
    engine, w = await _world()
    try:
        owner, owner_email, org_id = await w.person(org=True, name="Owner")
        m = await w.add_member(org_id, role="admin", name="M")
        other_person = await w.add_member(org_id, role="member", name="Other person")
        _, _, other_org = await w.person(org=True, name="Other Owner")
        seat_elsewhere = uuid.uuid4()
        from app.models.member import Member
        from app.models.project import OrgMember
        async with w.Session() as s:
            s.add(OrgMember(id=seat_elsewhere, org_id=other_org, user_id=m, role="member"))
            s.add(Member(id=seat_elsewhere, org_id=other_org, type="human", user_id=m, name="M elsewhere"))
            await s.commit()
        here_pending = await _bind(w, org_id=org_id, user_id=m)
        here_confirmed = await _bind(w, org_id=org_id, user_id=m)
        await _confirm(w, here_confirmed)
        there = await _bind(w, org_id=other_org, user_id=m)
        someone_else = await _bind(w, org_id=org_id, user_id=other_person)

        tokens = await w.tokens(owner_email)
        r = await w.client.delete(f"/api/v2/org-members/{await _seat(w, org_id, m)}", headers=_bearer(tokens))
        assert r.status_code == 200, r.text

        a, b = await _row(w, here_pending), await _row(w, here_confirmed)
        assert (a["state"], a["generation"], a["revoked_reason"]) == ("revoked", 1, "member_removed")
        assert (b["state"], b["generation"], b["revoked_reason"]) == ("revoked", 2, "member_removed")
        assert (await _row(w, there))["state"] == "pending" and (await _row(w, there))["generation"] == 0, "the same person's binding in ANOTHER organization is not touched"
        assert (await _row(w, someone_else))["state"] == "pending" and (await _row(w, someone_else))["generation"] == 0
    finally:
        await _close(engine, w)


async def test_06_deleting_an_account_ends_every_binding_of_that_account_in_every_organization():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True, name="Owner")
        m = await w.add_member(org_id, role="member", name="M")
        _, _, other_org = await w.person(org=True, name="Other Owner")
        from app.models.member import Member
        from app.models.project import OrgMember
        seat = uuid.uuid4()
        async with w.Session() as s:
            s.add(OrgMember(id=seat, org_id=other_org, user_id=m, role="member"))
            s.add(Member(id=seat, org_id=other_org, type="human", user_id=m, name="M elsewhere"))
            await s.commit()
        here = await _bind(w, org_id=org_id, user_id=m)
        await _confirm(w, here)
        there = await _bind(w, org_id=other_org, user_id=m)
        kept = await _bind(w, org_id=org_id, user_id=owner)

        t = await w.tokens(f"story4752-m-{m.hex[:10]}@test.com")
        r = await w.delete(t)
        assert r.status_code == 200, r.text
        a, b = await _row(w, here), await _row(w, there)
        assert (a["state"], a["generation"], a["revoked_reason"]) == ("revoked", 2, "account_deleted")
        assert (b["state"], b["generation"], b["revoked_reason"]) == ("revoked", 1, "account_deleted")
        assert (await _row(w, kept))["state"] == "pending"
    finally:
        await _close(engine, w)


async def test_07_deleting_an_organization_ends_its_bindings_first(monkeypatch):
    import app.services.gateway_binding as gb

    engine, w = await _world()
    try:
        owner, owner_email, org_id = await w.person(org=True, name="Owner")
        m = await w.add_member(org_id, role="member", name="M")
        _, _, other_org = await w.person(org=True, name="Other Owner")
        mine = await _bind(w, org_id=org_id, user_id=m)
        await _confirm(w, mine)
        elsewhere = await _bind(w, org_id=other_org, user_id=owner)

        seen: dict = {}
        real = gb.revoke_bindings_of_organization

        async def spy(session, *, org_id):
            got = await real(session, org_id=org_id)
            state = (await session.execute(text("SELECT state, generation, revoked_reason FROM gateway_bindings WHERE id = :i"), {"i": mine})).one()
            seen["ids"], seen["state"] = got, tuple(state)
            return got

        monkeypatch.setattr(gb, "revoke_bindings_of_organization", spy)
        name = (await w.sql("SELECT name FROM organizations WHERE id = :o", o=org_id)).scalar_one()
        tokens = await w.tokens(owner_email)
        r = await w.client.request("DELETE", f"/api/v2/organizations/{org_id}", headers=_bearer(tokens), json={"confirmation": name})
        assert r.status_code == 200, r.text
        assert seen["ids"] == [mine] and seen["state"] == ("revoked", 2, "organization_deleted")
        assert (await _row(w, mine)) == {}, "the rows go with the organization (cascade) right after"
        assert (await _row(w, elsewhere))["state"] == "pending"
    finally:
        await _close(engine, w)


async def test_08_a_role_change_never_touches_the_generation():
    """PO 12-18 (S4): the generation is the binding's own life; a role that moved (down or up, or not at all) is read by the next request of the session, it does not end or change the binding."""
    engine, w = await _world()
    try:
        owner, owner_email, org_id = await w.person(org=True, name="Owner")
        m = await w.add_member(org_id, role="admin", name="M")
        n = await w.add_member(org_id, role="admin", name="N")
        bm = await _bind(w, org_id=org_id, user_id=m)
        await _confirm(w, bm)
        bn = await _bind(w, org_id=org_id, user_id=n)
        before = (await _row(w, bm))["generation"]
        tokens = await w.tokens(owner_email)
        seat = await _seat(w, org_id, m)
        for role in ("member", "member", "admin"):
            r = await w.client.patch(f"/api/v2/org-members/{seat}", headers=_bearer(tokens), json={"role": role})
            assert r.status_code == 200, r.text
            after = await _row(w, bm)
            assert (after["state"], after["generation"]) == ("confirmed", before), f"role -> {role}: the binding and its generation are as they were"
        assert (await w.sql("SELECT role FROM org_members WHERE id = :i", i=seat)).scalar_one() == "admin"
        assert (await _row(w, bn))["generation"] == 0
    finally:
        await _close(engine, w)


async def test_08b_a_role_change_that_races_another_leaves_the_generation_and_the_last_write_wins():
    """The seat row is no longer locked for the generation (nothing is compared any more): a second writer holds the seat and changes member → admin while the patch «member» waits; after the holder commits the patch wins (role member) and the generation is as it was."""
    engine, w = await _world()
    try:
        _, owner_email, org_id = await w.person(org=True, name="Owner")
        m = await w.add_member(org_id, role="member", name="M")
        bm = await _bind(w, org_id=org_id, user_id=m)
        await _confirm(w, bm)
        before = (await _row(w, bm))["generation"]
        seat = await _seat(w, org_id, m)
        tokens = await w.tokens(owner_email)
        holder = w.Session()
        try:
            await holder.execute(text("SELECT id FROM org_members WHERE id = :i FOR UPDATE"), {"i": seat})
            task = asyncio.create_task(w.client.patch(f"/api/v2/org-members/{seat}", headers=_bearer(tokens), json={"role": "member"}))
            for _ in range(400):   # until the patch is waiting on the lock the holder keeps (a database condition, not a wall-clock wait)
                waiting = (await w.sql(
                    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%org_members%' AND pid <> pg_backend_pid()")).scalar_one()
                if waiting:
                    break
                await asyncio.sleep(0.05)
            assert waiting, "the patch never reached the seat lock"
            await holder.execute(text("UPDATE org_members SET role = 'admin' WHERE id = :i"), {"i": seat})
            await holder.commit()
        finally:
            await holder.close()
        r = await task
        assert r.status_code == 200, r.text
        assert (await w.sql("SELECT role FROM org_members WHERE id = :i", i=seat)).scalar_one() == "member"
        assert (await _row(w, bm))["generation"] == before
    finally:
        await _close(engine, w)


# ── nothing else writes the table ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_09_only_the_service_names_the_table():
    """`generation` is written by one statement (`_raise`) and the table by one module: another module that names `gateway_bindings` or `GatewayBinding` is a second writer of the line."""
    app_dir = Path(__file__).resolve().parents[1] / "app"
    # (story 5236: the secret-operation request names the table in a foreign key (model) and READS it — `SELECT … FOR SHARE` in the approval, a plain `SELECT` for the issuer and the host — it never writes the line)
    # (the org-transfer registry names the table once, in its list of tables the bundle does not carry — a name, no statement)
    allowed = {"models/__init__.py", "models/gateway_binding.py", "models/gateway_approval.py", "models/gateway_invitation.py", "services/gateway_approval.py", "models/gateway_secret_op.py", "services/gateway_secret_op.py", "services/gateway_binding.py", "services/gateway_door_ops.py", "services/gateway_session.py", "services/org_transfer/registry.py", "services/project_purge.py"}
    # (the invitation service imports the service's error class, `GatewayBindingError` — a name for a refusal, not the table: that word is taken out before looking)
    def names_table(text: str) -> bool:
        text = text.replace("GatewayBindingError", "")
        return "gateway_bindings" in text or "GatewayBinding" in text

    named = {str(p.relative_to(app_dir)) for p in app_dir.rglob("*.py") if names_table(p.read_text())}
    assert named == allowed, sorted(named ^ allowed)
    service = (app_dir / "services" / "gateway_binding.py").read_text()
    assert service.count("GatewayBinding.generation + 1") == 1, "one statement writes the generation"
