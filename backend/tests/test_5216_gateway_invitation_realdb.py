"""story 5216 (S2) — the invitation of a second computer's person, the device-only account, and consume → confirm / abort.

Real PG. The three steps are called straight (no web route reaches them — pinned below). Pins, each RED when the thing it pins is taken away:
  · `self`: nothing new — the owner's own account, no new user, no new seat; `invited` + a new person: a device-only account (the COLUMN), a seat only at the confirmation and counted as one seat;
    `invited` + an account on this server: bound to THAT account (an unverified one is refused — anyone can register any address);
  · the confirmation is ONE conditional statement: a stale generation / handle / pin / key / host instance, a lapsed lease, a revoked binding → nothing kept (no seat, the invitation as it was);
  · a nonce is spent once; a stale attempt cannot give up a live one; a revoke that races a confirmation wins;
  · a device-only account cannot sign in, register, reset a password or be handed a reset link — judged by the column.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException
from sqlalchemy import text

from tests.gateway_presence_support import confirm_values, consume_values, decide_for, values_for
from tests.test_4752_account_delete_realdb import _close, _world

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
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


@pytest.fixture(autouse=True)
def _no_rate_limit(monkeypatch):
    from app.core.rate_limit import limiter
    monkeypatch.setattr(limiter, "enabled", False)


def _bearer(tokens: dict) -> dict:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def _pin(**over) -> dict:
    p = dict(host_id=f"host-{uuid.uuid4().hex[:8]}", pin_id=f"pin-{uuid.uuid4().hex[:8]}", app_key_hash=uuid.uuid4().hex + uuid.uuid4().hex, pin_type="workspace",
             host_instance_nonce=f"inst-{uuid.uuid4().hex[:8]}")
    p.update(over)
    return p


async def _run(w, fn, *a, **kw):
    """One service call in its own transaction (committed)."""
    async with w.Session() as s:
        r = await fn(s, *a, **kw)
        await s.commit()
        return r


def _invite_values(host, org_id, by, kw) -> dict:
    """What a door signs for an invitation: the contract's six values, spelled out from the call's arguments (the contract's `account_ref`, ascending `project_ids`, decimal `ttl_s`)."""
    kind = kw.get("kind")
    if kind == "self":
        ref = f"member:{by}"
    elif kw.get("existing_account_id") is not None:
        ref = f"member:{kw['existing_account_id']}"
    elif kw.get("new_person_name") is not None:
        ref = f"device_only:{kw['new_person_name'].strip()}"       # the name the server stores is the name that is signed
    else:
        ref = ""
    role = "member" if kind == "invited" else (kw.get("max_role") or "owner")
    return values_for("create_invitation", host, kind=kind, account_ref=ref, max_role=role, org_id=org_id, project_ids=kw.get("project_id") or "", ttl_s=kw.get("ttl_s", 300))


async def _invite(w, org_id, by, **kw):
    from app.services import gateway_invitation as gi
    host = kw.pop("host_id", "host-of-the-owner")
    presence = kw.pop("presence", None) or await decide_for(w, "create_invitation", host, values=_invite_values(host, org_id, by, kw))
    return await _run(w, lambda s, **k: gi.create_invitation(s, host_id=host, presence=presence, org_id=org_id, created_by=by, **k), **kw)


async def _planned(w, plain) -> uuid.UUID | None:
    """The binding id the server picked for the invitation (what the creation answers with)."""
    try:
        h = hashlib.sha256(bytes.fromhex(plain)).digest()
    except ValueError:
        return None   # not an invitation id at all: the step answers `invitation_not_found` before it looks at the binding id
    return (await w.sql("SELECT planned_binding_id FROM gateway_invitations WHERE id_hash = :h", h=h)).scalar_one_or_none()


async def _consume(w, plain, pin=None, **over):
    from app.services import gateway_invitation as gi
    pin = pin or _pin()
    weak = over.pop("weak", False)
    host = over.get("host_id", pin["host_id"])
    args = {**pin, **over}
    over.setdefault("binding_id", await _planned(w, plain))
    presence = over.pop("presence", None) or await decide_for(w, "consume", host, weak=weak, values=await consume_values(w, plain, args))
    r = await _run(w, lambda s, **k: gi.consume(s, invitation_id=plain, presence=presence, **{**pin, **k}), **over)
    r.pin, r.plain = pin, plain
    return r


async def _confirm(w, c, **over):
    from app.services import gateway_invitation as gi
    args = dict(binding_id=c.binding_id, invitation_id=c.plain, generation=c.generation, attempt_handle=c.attempt_handle, host_id=c.pin["host_id"], pin_id=c.pin["pin_id"],
                app_key_hash=c.pin["app_key_hash"], host_instance_nonce=c.pin["host_instance_nonce"])
    args.update(over)
    weak = args.pop("weak", False)
    if "presence" not in args:
        args["presence"] = await decide_for(w, "confirm", args["host_id"], weak=weak, values=confirm_values(c, **{k: args[k] for k in (
            "host_id", "binding_id", "invitation_id", "generation", "attempt_handle", "pin_id", "app_key_hash", "host_instance_nonce")}))
    return await _run(w, lambda s, **k: gi.confirm(s, **k), **args)


async def _abort(w, c, **over):
    from app.services import gateway_invitation as gi
    args = dict(binding_id=c.binding_id, generation=c.generation, attempt_handle=c.attempt_handle)
    args.update(over)
    return await _run(w, lambda s, **k: gi.abort(s, **k), **args)


async def _binding(w, bid) -> dict:
    async with w.Session() as s:
        r = (await s.execute(text("SELECT state, generation, account_user_id, kind, max_role, revoked_reason, confirmed_at IS NOT NULL AS confirmed FROM gateway_bindings WHERE id = :i"), {"i": bid})).one_or_none()
    return dict(r._mapping) if r else {}


async def _inv_state(w, plain) -> str:
    import hashlib
    h = hashlib.sha256(bytes.fromhex(plain)).digest()
    async with w.Session() as s:
        return (await s.execute(text("SELECT state FROM gateway_invitations WHERE id_hash = :h"), {"h": h})).scalar_one()


async def _counts(w, org_id) -> tuple[int, int]:
    """(users in the whole server, live seats of this organization)"""
    n_users = (await w.sql("SELECT count(*) FROM users")).scalar_one()
    seats = (await w.sql("SELECT count(*) FROM org_members WHERE org_id = :o AND deleted_at IS NULL", o=org_id)).scalar_one()
    return n_users, seats


async def _wait_blocked(w, needle: str) -> None:
    for _ in range(400):   # until a statement is waiting on a lock another session keeps (a database condition, not a wall-clock wait)
        n = (await w.sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE :pat AND pid <> pg_backend_pid()", pat=f"%{needle}%")).scalar_one()
        if n:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"nothing waited on a lock ({needle})")


# ── making an invitation ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_self_makes_nothing_new_the_owners_own_account_and_seat():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        before = await _counts(w, org_id)
        plain, inv = await _invite(w, org_id, owner, kind="self")
        assert len(plain) == 32 and inv.kind == "self" and inv.max_role == "owner" and inv.account_user_id == owner and inv.seat_on_confirm is False
        c = await _consume(w, plain)
        assert c.ok and c.account_user_id == owner and c.kind == "self"
        r = await _confirm(w, c)
        assert r.ok, r.reason
        b = await _binding(w, c.binding_id)
        assert (b["state"], b["generation"], b["account_user_id"], b["kind"], b["max_role"], b["confirmed"]) == ("confirmed", 1, owner, "self", "owner", True)
        assert await _counts(w, org_id) == before, "binding the owner's own second computer makes no account and no seat"
        assert await _inv_state(w, plain) == "consumed"
    finally:
        await _close(engine, w)


async def test_02_a_new_person_gets_a_device_only_account_and_a_seat_only_at_the_confirmation():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        users0, seats0 = await _counts(w, org_id)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="  Kim of the second Mac ")
        users1, seats1 = await _counts(w, org_id)
        assert (users1, seats1) == (users0 + 1, seats0), "the account is made now; the seat is not"
        u = (await w.sql("SELECT email, hashed_password, is_active, email_verified, device_only, display_name FROM users WHERE id = :i", i=inv.account_user_id)).one()
        assert u.device_only is True and u.hashed_password == "" and u.is_active and not u.email_verified and u.display_name == "Kim of the second Mac"
        assert u.email.endswith("@gateway.invalid")
        assert inv.kind == "invited" and inv.max_role == "member" and inv.seat_on_confirm is True

        c = await _consume(w, plain)
        assert c.ok and c.account_user_id == inv.account_user_id and c.max_role == "member"
        assert (await _counts(w, org_id))[1] == seats0, "consume makes no seat"
        r = await _confirm(w, c)
        assert r.ok, r.reason
        assert (await _counts(w, org_id)) == (users0 + 1, seats0 + 1), "ONE seat for the person — counted like any member"
        seat = (await w.sql("SELECT role FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL", o=org_id, u=inv.account_user_id)).scalar_one()
        assert seat == "member"
        assert (await w.sql("SELECT count(*) FROM members WHERE org_id = :o AND user_id = :u AND type = 'human'", o=org_id, u=inv.account_user_id)).scalar_one() == 1, "the human anchor row is made like an accepted invitation's"
    finally:
        await _close(engine, w)


async def test_02b_a_new_persons_name_comes_back_as_sent_less_its_outer_whitespace_and_its_length_is_in_code_points():
    """Contract §3 (display name): the owner screen compares the answer with what it sent — no normalization, no inner change, no cutting; the length 1..80 counts code points (not UTF-16 units)."""
    from app.services.gateway_invitation import GatewayInvitationError

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        for sent, back in (
            ("\U0001F600" * 80, "\U0001F600" * 80),                 # 80 code points, 160 UTF-16 units: passes
            ("  Kim  of   the Mac\t", "Kim  of   the Mac"),           # inner whitespace is kept
            ("e\u0301", "e\u0301"),                                  # decomposed stays decomposed (no NFC)
            ("\u00e9", "\u00e9"),
            ("x", "x"),
        ):
            _, inv = await _invite(w, org_id, owner, kind="invited", new_person_name=sent)
            got = (await w.sql("SELECT display_name FROM users WHERE id = :i", i=inv.account_user_id)).scalar_one()
            assert got == back and got.encode() == back.encode(), repr(sent[:6])
        for bad in ("\U0001F600" * 81, "", "   ", "\t\n"):
            with pytest.raises(GatewayInvitationError) as e:
                await _invite(w, org_id, owner, kind="invited", new_person_name=bad)
            assert e.value.code == "bad_name", repr(bad[:6])
    finally:
        await _close(engine, w)


async def test_03_an_account_on_this_server_is_bound_as_it_is_and_an_unverified_one_is_refused():
    from app.services.gateway_invitation import GatewayInvitationError

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        member = await w.add_member(org_id, role="member", name="M")   # a member already: no check of the address is needed
        users0, seats0 = await _counts(w, org_id)
        plain, inv = await _invite(w, org_id, owner, kind="invited", existing_account_id=member)
        assert inv.account_user_id == member and inv.seat_on_confirm is False
        c = await _consume(w, plain)
        assert (await _confirm(w, c)).ok
        assert await _counts(w, org_id) == (users0, seats0), "an account that is already here gets no second account and no second seat"
        # an account with no seat: only a VERIFIED one (anyone can register any address — an unverified account proves nothing)
        _, _, other_org = await w.person(org=True, name="Other owner")
        stranger = await w.add_member(other_org, role="member", name="Stranger")   # verified (the helper makes verified accounts), no seat HERE
        plain2, inv2 = await _invite(w, org_id, owner, kind="invited", existing_account_id=stranger)
        assert inv2.seat_on_confirm is True
        await w.sql("UPDATE users SET email_verified = false WHERE id = :i", i=stranger)
        with pytest.raises(GatewayInvitationError) as e:
            await _invite(w, org_id, owner, kind="invited", existing_account_id=stranger)
        assert e.value.code == "account_not_verified"
    finally:
        await _close(engine, w)


async def test_04_who_may_make_which_invitation():
    from app.services.gateway_invitation import GatewayInvitationError

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        nm = f"Nm {uuid.uuid4().hex[:8]}"   # the name of every refused invitation of this test: none of them may leave an account behind
        admin = await w.add_member(org_id, role="admin", name="Admin")
        plain_member = await w.add_member(org_id, role="member", name="Plain member")
        _, _, foreign_org = await w.person(org=True, name="Foreign")
        foreign_project = (await w.sql("SELECT id FROM projects WHERE org_id = :o LIMIT 1", o=foreign_org)).scalar_one()

        async def refused(code, by=owner, **kw):
            with pytest.raises(GatewayInvitationError) as e:
                await _invite(w, org_id, by, **kw)
            assert e.value.code == code, (code, kw, e.value.code)

        await refused("invited_role_too_high", kind="invited", max_role="admin", new_person_name=nm)
        await refused("invited_role_too_high", kind="invited", max_role="owner", new_person_name=nm)
        await refused("bad_target", kind="invited")
        await refused("bad_target", kind="invited", new_person_name=nm, existing_account_id=plain_member)
        await refused("bad_target", kind="self", new_person_name=nm)
        await refused("bad_kind", kind="owner")
        await refused("bad_max_role", kind="self", max_role="superuser")
        await refused("bad_name", kind="invited", new_person_name="   ")
        await refused("bad_name", kind="invited", new_person_name="x" * 81)
        await refused("use_self_kind", kind="invited", existing_account_id=owner)
        await refused("creator_not_allowed", by=plain_member, kind="invited", new_person_name=nm)
        await refused("creator_not_allowed", by=admin, kind="self")          # `self` is an owner's
        await refused("creator_not_allowed", by=uuid.uuid4(), kind="invited", new_person_name=nm)
        await refused("bad_project", kind="invited", new_person_name=nm, project_id=foreign_project)   # a project of ANOTHER organization
        await refused("account_unavailable", kind="invited", existing_account_id=uuid.uuid4())
        closed = await w.add_member(org_id, role="member", name="Closed")
        await w.sql("UPDATE users SET is_active = false WHERE id = :i", i=closed)
        await refused("account_unavailable", kind="invited", existing_account_id=closed)
        assert (await _invite(w, org_id, admin, kind="invited", new_person_name="By an admin"))[1].created_by == admin
        assert (await w.sql("SELECT count(*) FROM users WHERE display_name = :n AND device_only", n=nm)).scalar_one() == 0, "a refused invitation leaves no account behind"
    finally:
        await _close(engine, w)


async def test_05_a_person_who_registers_with_anyones_address_is_nobody_to_an_invitation_t16():
    """T16: the invitation names its account when it is made; consume takes no account — so whoever registers the same address later (an unconfirmed account) is bound to nothing."""
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        placeholder = (await w.sql("SELECT email FROM users WHERE id = :i", i=inv.account_user_id)).scalar_one()
        # somebody registers a look-alike (an unverified account with the e-mail a person would be expected to have) and even knows the invitation id
        squatter = await w.add_member(org_id, role="member", name="Squatter")
        await w.sql("UPDATE users SET email_verified = false WHERE id = :i", i=squatter)
        c = await _consume(w, plain)
        assert c.ok and c.account_user_id == inv.account_user_id != squatter
        r = await w.client.post("/api/v2/auth/register", json={"email": placeholder, "password": "Passw0rd!long", "display_name": "Taker", "tos_accepted": True})
        assert r.status_code == 409 and r.json()["error"]["code"] == "EMAIL_TAKEN", "the placeholder address is taken like any other — by the column"
    finally:
        await _close(engine, w)


# ── the device-only account ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_06_a_device_only_account_cannot_sign_in_reset_or_be_handed_a_link_and_the_roster_says_so():
    engine, w = await _world()
    try:
        owner, owner_email, org_id = await w.person(org=True)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        assert (await _confirm(w, c)).ok
        email = (await w.sql("SELECT email FROM users WHERE id = :i", i=inv.account_user_id)).scalar_one()
        for pw in ("", "anything-at-all-1", "Passw0rd!long"):
            r = await w.client.post("/api/v2/auth/token", json={"email": email, "password": pw})
            assert r.status_code in (401, 422), (pw, r.status_code)
        wrong = await w.client.post("/api/v2/auth/token", json={"email": f"nobody-{uuid.uuid4().hex[:8]}@test.com", "password": "Passw0rd!long"})
        right_address = await w.client.post("/api/v2/auth/token", json={"email": email, "password": "Passw0rd!long"})
        assert right_address.status_code == wrong.status_code and right_address.json() == wrong.json(), "it answers like an address nobody has"
        # the column is what refuses: the lookups the auth routes use do not find the account
        from app.routers.auth import _get_user_by_email, _get_user_by_id
        async with w.Session() as s:
            assert await _get_user_by_email(s, email) is None and await _get_user_by_id(s, inv.account_user_id) is None
        # no password-reset link for it either (the owner's link path judges the column first — even for an account that (wrongly) holds a password hash)
        from app.services import owner_password_reset
        await w.sql("UPDATE users SET hashed_password = 'not-empty' WHERE id = :i", i=inv.account_user_id)
        async with w.Session() as s:
            from app.models.project import OrgMember
            from sqlalchemy import select
            seat = (await s.execute(select(OrgMember).where(OrgMember.user_id == inv.account_user_id, OrgMember.org_id == org_id))).scalar_one()
            caller = (await s.execute(select(OrgMember).where(OrgMember.user_id == owner, OrgMember.org_id == org_id))).scalar_one()
            with patch.object(owner_password_reset, "available_here", lambda: True):
                with pytest.raises(owner_password_reset.ResetLinkRefused) as e:
                    await owner_password_reset.issue(s, org_id=org_id, caller=caller, target=seat)
            assert e.value.code == "org_member_not_found"
        # the route answers 404 for it (a refusal, not a 500) — for the account with a stray hash and for the ordinary device-only one, before the owner's hourly limit is used
        tokens = await w.tokens(owner_email)
        with patch.object(owner_password_reset, "available_here", lambda: True):
            for hashed in ("not-empty", ""):
                await w.sql("UPDATE users SET hashed_password = :h WHERE id = :i", h=hashed, i=inv.account_user_id)
                r = await w.client.post(f"/api/v2/org-members/{seat.id}/password-reset-link", headers={**_bearer(tokens), "X-Org-Id": str(org_id)})
                assert r.status_code == 404 and r.json()["error"]["code"] == "org_member_not_found", (hashed, r.status_code, r.text)
            # an ordinary member whose account has no password (the issue step refuses it after the check passed): an answer, not a 500
            plain_member = await w.add_member(org_id, role="member", name="No password")
            await w.sql("UPDATE users SET hashed_password = '' WHERE id = :i", i=plain_member)
            seat2 = (await w.sql("SELECT id FROM org_members WHERE org_id = :o AND user_id = :u", o=org_id, u=plain_member)).scalar_one()
            r = await w.client.post(f"/api/v2/org-members/{seat2}/password-reset-link", headers={**_bearer(tokens), "X-Org-Id": str(org_id)})
            assert r.status_code == 404 and r.json()["error"]["code"] == "org_member_not_found", (r.status_code, r.text)
        # the roster of an owner shows the mark
        tokens = await w.tokens(owner_email)
        with patch.object(owner_password_reset, "available_here", lambda: True):   # a server host: the owner is offered a reset link for a person who can have one
            rows = (await w.client.get("/api/v2/org-members", headers={**_bearer(tokens), "X-Org-Id": str(org_id)})).json()
        rows = rows["data"] if isinstance(rows, dict) else rows
        by_user = {str(r["user_id"]): r for r in rows}
        assert by_user[str(inv.account_user_id)]["device_only"] is True and by_user[str(inv.account_user_id)]["password_reset_link_available"] is False
        assert by_user[str(owner)]["device_only"] is False
        peer = await w.add_member(org_id, role="member", name="Peer")
        with patch.object(owner_password_reset, "available_here", lambda: True):
            rows2 = (await w.client.get("/api/v2/org-members", headers={**_bearer(tokens), "X-Org-Id": str(org_id)})).json()
        rows2 = rows2["data"] if isinstance(rows2, dict) else rows2
        assert {str(r["user_id"]): r for r in rows2}[str(peer)]["password_reset_link_available"] is True, "(positive control: the button is offered for an ordinary member in the same call)"
    finally:
        await _close(engine, w)


# ── consume ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_07_an_invitation_is_taken_once_and_every_refusal_has_a_word():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        pin = _pin()
        assert (await _consume(w, "not-an-id")).reason == "invitation_not_found"
        assert (await _consume(w, "00" * 16)).reason == "invitation_not_found"
        assert (await _consume(w, plain, _pin(pin_type="device"))).reason == "bad_pin_type"
        assert (await _consume(w, plain, _pin(pin_type=None))).reason == "bad_pin_type"
        assert (await _consume(w, plain, _pin(app_key_hash="AB" * 32))).reason == "bad_app_key_hash"
        assert (await _consume(w, plain, _pin(host_instance_nonce=""))).reason == "bad_host_instance"
        assert await _inv_state(w, plain) == "open", "a refused consume leaves the invitation open"
        c = await _consume(w, plain, pin)
        assert c.ok and c.generation == 0 and len(c.attempt_handle) == 32
        assert (await _consume(w, plain)).reason == "invitation_locked"
        assert (await _confirm(w, c)).ok
        assert (await _consume(w, plain)).reason == "invitation_not_open", "a consumed invitation is not taken again"
    finally:
        await _close(engine, w)


async def test_08_a_pin_or_a_key_that_was_bound_cannot_take_another_invitation():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        p1, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="A")
        p2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="B")
        pin = _pin()
        assert (await _consume(w, p1, pin)).ok
        assert (await _consume(w, p2, _pin(host_id=pin["host_id"], pin_id=pin["pin_id"]))).reason == "pin_already_bound"
        assert (await _consume(w, p2, _pin(host_id=pin["host_id"], app_key_hash=pin["app_key_hash"]))).reason == "key_already_bound"
        assert await _inv_state(w, p2) == "open"
    finally:
        await _close(engine, w)


async def test_09_an_expired_invitation_is_not_taken():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        await w.sql("UPDATE gateway_invitations SET created_at = created_at - interval '1 hour', expires_at = expires_at - interval '1 hour' WHERE id = :i", i=inv.id)
        assert (await _consume(w, plain)).reason == "invitation_not_open"
    finally:
        await _close(engine, w)


# ── confirm (T26) ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_10_a_confirmation_that_changes_nothing_keeps_nothing_t26(monkeypatch):
    """Every way a confirmation can be stale is refused as `refused`, and the new person's SEAT (made inside the same savepoint) is not kept, the invitation stays locked, the binding is as it was."""
    import app.services.gateway_invitation as gi

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        users0, seats0 = await _counts(w, org_id)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        before = await _binding(w, c.binding_id)
        stale = {
            "generation": dict(generation=c.generation + 1),
            "handle": dict(attempt_handle="ab" * 16),
            "handle-garbage": dict(attempt_handle="zz"),
            "pin": dict(pin_id="another-pin"),
            "host": dict(host_id="another-host"),
            "key": dict(app_key_hash="cd" * 32),
            "host-restarted": dict(host_instance_nonce="a-later-instance"),
        }
        for name, over in stale.items():
            r = await _confirm(w, c, **over)
            assert (r.ok, r.reason) == (False, "refused"), (name, r)
        assert await _binding(w, c.binding_id) == before
        assert (await _counts(w, org_id)) == (users0 + 1, seats0), "no seat was kept by a refused confirmation"
        assert await _inv_state(w, plain) == "locked"
        # a lapsed lease (the database's clock) — made by an attempt whose lease is already over
        monkeypatch.setattr(gi, "LEASE_SECONDS", -5)
        plain2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee")
        c2 = await _consume(w, plain2)
        assert c2.ok
        r = await _confirm(w, c2)
        assert (r.ok, r.reason) == (False, "refused")
        assert (await _counts(w, org_id)) == (users0 + 2, seats0)
        # …and the good one still goes through, once
        r = await _confirm(w, c)
        assert r.ok and (await _counts(w, org_id)) == (users0 + 2, seats0 + 1)
        assert (await _confirm(w, c)).reason == "not_pending"
    finally:
        await _close(engine, w)


async def test_11_an_attempt_whose_lease_ran_out_ends_its_invitation_and_keeps_its_pin_spent(monkeypatch):
    import app.services.gateway_invitation as gi

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        monkeypatch.setattr(gi, "LEASE_SECONDS", -5)
        first = await _consume(w, plain)
        assert first.ok
        monkeypatch.setattr(gi, "LEASE_SECONDS", 120)
        second = await _consume(w, plain)   # the first attempt's lease is over: the attempt ended, and the invitation with it
        assert (second.ok, second.reason) == (False, "invitation_not_open")
        assert await _inv_state(w, plain) == "expired", "the lapse is kept (the refusal does not roll it back)"
        old = await _binding(w, first.binding_id)
        assert (old["state"], old["revoked_reason"]) == ("aborted", "lease_expired")
        assert (await _confirm(w, first)).reason == "not_pending", "the lapsed attempt can no longer confirm"
        assert (await _consume(w, plain)).reason == "invitation_not_open", "and it stays ended"
        # the lapsed attempt's pin stays spent; a new try is a new invitation
        p3, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee")
        assert (await _consume(w, p3, first.pin)).reason == "pin_already_bound"
        fresh = await _consume(w, p3)
        assert fresh.ok and (await _confirm(w, fresh)).ok
    finally:
        await _close(engine, w)


async def test_11b_a_consume_whose_signed_tuple_is_not_the_rows_changes_nothing_not_even_a_lapse(monkeypatch):
    """The tuple is compared FIRST, before anything is written: evidence for another account cannot end an attempt that has lapsed (or do anything else to the invitation)."""
    import app.services.gateway_invitation as gi

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        monkeypatch.setattr(gi, "LEASE_SECONDS", -5)
        first = await _consume(w, plain)
        assert first.ok
        monkeypatch.setattr(gi, "LEASE_SECONDS", 120)
        pin = _pin()
        bad = await decide_for(w, "consume", pin["host_id"], values=await consume_values(w, plain, pin, account_id=str(uuid.uuid4())))
        r = await _consume(w, plain, pin, presence=bad)
        assert (r.ok, r.reason) == (False, "tuple_mismatch")
        assert await _inv_state(w, plain) == "locked" and (await _binding(w, first.binding_id))["state"] == "pending", "nothing was written by the refused call"
    finally:
        await _close(engine, w)


async def test_12_a_confirmation_does_not_seat_a_person_who_was_removed_and_needs_the_plans_room():
    engine, w = await _world()
    try:
        owner, owner_email, org_id = await w.person(org=True)
        member = await w.add_member(org_id, role="member", name="M")
        plain, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=member)
        c = await _consume(w, plain)
        # the member is removed between the invitation and the confirmation
        await w.sql("UPDATE org_members SET deleted_at = now() WHERE org_id = :o AND user_id = :u", o=org_id, u=member)
        r = await _confirm(w, c)
        assert (r.ok, r.reason) == (False, "no_seat")
        assert (await w.sql("SELECT count(*) FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL", o=org_id, u=member)).scalar_one() == 0, "a confirmation does not undo a removal"
        # the plan's accept limit is asked for a person who needs a seat, and a refusal keeps nothing
        plain2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c2 = await _consume(w, plain2)
        import app.services.gateway_invitation as gi
        ee_on = patch.object(type(gi.settings), "is_ee_enabled", property(lambda self: True))
        full = AsyncMock(side_effect=HTTPException(status_code=402, detail={"code": "PLAN_LIMIT"}))
        seats0 = (await _counts(w, org_id))[1]
        with ee_on, patch("ee.plan_limits.check_member_accept_limit", full):
            r = await _confirm(w, c2)
        assert (r.ok, r.reason) == (False, "plan_limit") and (await _counts(w, org_id))[1] == seats0
        assert await _inv_state(w, plain2) == "locked"
    finally:
        await _close(engine, w)


async def test_13_the_plans_member_limit_is_asked_at_the_invitation_for_a_person_without_a_seat_and_counts_it():
    from app.services.gateway_invitation import GatewayInvitationError
    from ee.plan_limits import _seat_usage

    import app.services.gateway_invitation as gi

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        member = await w.add_member(org_id, role="member", name="M")
        async with w.Session() as s:
            base = await _seat_usage(s, org_id, include_pending_invites=True)
        full = AsyncMock(side_effect=HTTPException(status_code=402, detail={"code": "PLAN_LIMIT"}))
        refused_name = f"Refused {uuid.uuid4().hex[:8]}"
        ee_on = patch.object(type(gi.settings), "is_ee_enabled", property(lambda self: True))
        with ee_on, patch("ee.plan_limits.check_member_invite_limit", full):
            with pytest.raises(GatewayInvitationError) as e:
                await _invite(w, org_id, owner, kind="invited", new_person_name=refused_name)
            assert e.value.code == "plan_limit"
            assert (await w.sql("SELECT count(*) FROM users WHERE device_only AND display_name = :n", n=refused_name)).scalar_one() == 0, "a refused invitation leaves no account"
            full.reset_mock()
            await _invite(w, org_id, owner, kind="invited", existing_account_id=member)   # already seated: no new seat, the limit is not asked
            await _invite(w, org_id, owner, kind="self")
            assert full.await_count == 0
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base, "an open invitation of an account that already has a seat adds nothing"
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee")
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base + 1, "an open invitation of a person without a seat counts, like a pending e-mail invitation"
        c = await _consume(w, plain)
        assert (await _confirm(w, c)).ok
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base + 1, "once confirmed the person is a seat and the invitation no longer counts twice"
    finally:
        await _close(engine, w)


# ── the nonce (T27) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_14_a_presence_is_spent_once_and_is_taken_only_for_its_own_step_t27():
    import app.services.gateway_invitation as gi
    from app.services.gateway_presence import Presence

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        pin = _pin()
        pin["binding_id"] = await _planned(w, plain)
        presence = await decide_for(w, "consume", pin["host_id"], values=await consume_values(w, plain, pin))
        first = await _run(w, lambda s: gi.consume(s, invitation_id=plain, presence=presence, **pin))
        assert first.ok
        again = await _run(w, lambda s: gi.consume(s, invitation_id=plain, presence=presence, **pin))
        assert (again.ok, again.reason) == (False, "nonce_invalid"), "the same proof of presence cannot be used for a second call"
        # what is not a `Presence` out of `decide` for THIS step and THIS host is refused before anything is read
        mine = await decide_for(w, "confirm", pin["host_id"])
        forged = Presence("consume", pin["host_id"], os.urandom(16), False, None)           # made by hand: no seal
        for name, bad in (("none", None), ("a flag", True), ("forged", forged), ("another step's", mine), ("an old-style nonce", os.urandom(16))):
            r = await _run(w, lambda s, p=bad: gi.consume(s, invitation_id=plain, presence=p, **_pin(host_id=pin["host_id"], binding_id=pin["binding_id"])))
            assert (r.ok, r.reason) == (False, "presence_invalid"), name
        other_host = await decide_for(w, "consume", "another-host")
        r = await _run(w, lambda s: gi.consume(s, invitation_id=plain, presence=other_host, **_pin(host_id=pin["host_id"], binding_id=pin["binding_id"])))
        assert (r.ok, r.reason) == (False, "presence_invalid"), "a presence made for another host"
        c = first
        c.pin, c.plain = pin, plain
        reuse = await _confirm(w, c, presence=presence)   # the consume's proof cannot be used by the confirmation
        assert (reuse.ok, reuse.reason) == (False, "presence_invalid")
        ok = await decide_for(w, "confirm", pin["host_id"], values=confirm_values(c))
        assert (await _confirm(w, c, presence=ok)).ok
        stale = await _confirm(w, c, presence=ok)
        assert (stale.ok, stale.reason) == (False, "nonce_invalid"), "and the confirmation's own proof is spent as well"
    finally:
        await _close(engine, w)
    # nothing reachable from the web port calls them: no router imports the module, and no route of the app mentions it (the door that holds it is a later piece)
    app_dir = Path(__file__).resolve().parents[1] / "app"
    importers = sorted(str(p.relative_to(app_dir)) for p in app_dir.rglob("*.py") if "gateway_invitation" in p.read_text() and p.name != "gateway_invitation.py")
    # (the model package, the binding model's foreign key and the org-transfer list of tables not carried NAME it; none of them calls a step. The session door's handler — no web route — is the door that holds the steps)
    assert importers == ["models/__init__.py", "models/gateway_binding.py", "services/gateway_binding.py", "services/gateway_door_handler.py", "services/org_transfer/registry.py", "services/project_purge.py"], importers
    from app.main import app
    paths = [getattr(r, "path", "") for r in app.routes]
    assert not [p for p in paths if "gateway" in p.lower()], "no route of the web port is a gateway invitation / consume / confirm"


# ── abort (T30) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_15_only_the_attempt_that_made_a_pending_binding_can_give_it_up_t30():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        before = await _binding(w, c.binding_id)
        for name, over in {"generation": dict(generation=c.generation + 1), "handle": dict(attempt_handle="ab" * 16), "garbage": dict(attempt_handle="zz"), "id": dict(binding_id=uuid.uuid4())}.items():
            r = await _abort(w, c, **over)
            assert (r.ok, r.reason) == (False, "refused"), name
        assert await _binding(w, c.binding_id) == before and await _inv_state(w, plain) == "locked"
        assert (await _abort(w, c)).ok
        b = await _binding(w, c.binding_id)
        assert (b["state"], b["revoked_reason"], b["generation"]) == ("aborted", "aborted", 1) and await _inv_state(w, plain) == "expired", "an ended attempt ends its invitation"
        # a late abort of the same attempt changes nothing, the same invitation cannot be taken again, and a NEW invitation's attempt is not touched by the old one
        assert (await _abort(w, c)).reason == "refused"
        assert (await _consume(w, plain)).reason == "invitation_not_open"
        assert (await _confirm(w, c)).reason == "not_pending"
        plain2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee")
        c2 = await _consume(w, plain2)
        assert c2.ok and c2.binding_id != c.binding_id
        live = await _binding(w, c2.binding_id)
        assert (await _abort(w, c)).reason == "refused"
        assert await _binding(w, c2.binding_id) == live and await _inv_state(w, plain2) == "locked"
        assert (await _confirm(w, c2)).ok
        assert (await _abort(w, c2)).reason == "refused", "a confirmed binding is not given up by its old attempt"
    finally:
        await _close(engine, w)


# ── a revoke that races a confirmation wins (T33) ───────────────────────────────────────────────────────────────────────────────────────────────

async def test_16_revoking_the_invitation_while_a_confirmation_waits_wins_t33():
    from app.services.gateway_invitation import revoke_invitation

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        users0, seats0 = await _counts(w, org_id)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        holder = w.Session()
        try:
            assert await revoke_invitation(holder, inv.id)   # holds the invitation and binding rows, not committed
            task = asyncio.create_task(_confirm(w, c))
            await _wait_blocked(w, "gateway_invitations")
            await holder.commit()
        finally:
            await holder.close()
        r = await task
        assert (r.ok, r.reason) == (False, "invitation_not_locked")
        b = await _binding(w, c.binding_id)
        assert (b["state"], b["revoked_reason"], b["confirmed"]) == ("revoked", "invitation_revoked", False)
        assert (await _counts(w, org_id)) == (users0 + 1, seats0), "nothing of the confirmation was kept: no seat"
        assert await _inv_state(w, plain) == "revoked"
        assert (await _confirm(w, c)).reason == "not_pending"
    finally:
        await _close(engine, w)


async def test_17_a_binding_revoked_while_a_confirmation_waits_at_the_binding_wins_and_the_seat_is_rolled_back_t33():
    from app.services.gateway_binding import revoke_binding

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        users0, seats0 = await _counts(w, org_id)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        holder = w.Session()
        try:
            assert await revoke_binding(holder, c.binding_id, "removed")   # the binding row only (a removal's path), not committed
            task = asyncio.create_task(_confirm(w, c))
            await _wait_blocked(w, "gateway_bindings")
            await holder.commit()
        finally:
            await holder.close()
        r = await task
        assert (r.ok, r.reason) == (False, "refused")
        assert (await _binding(w, c.binding_id))["state"] == "revoked"
        assert (await _counts(w, org_id)) == (users0 + 1, seats0), "the seat the confirmation made on its way was rolled back with it"
        assert await _inv_state(w, plain) == "locked"
    finally:
        await _close(engine, w)


async def test_18_revoking_an_invitation_ends_its_binding_whatever_state_it_is_in():
    from app.services.gateway_invitation import revoke_invitation

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        p_open, i_open = await _invite(w, org_id, owner, kind="invited", new_person_name="A")
        assert await _run(w, revoke_invitation, i_open.id) and await _inv_state(w, p_open) == "revoked"
        assert (await _consume(w, p_open)).reason == "invitation_not_open"
        assert await _run(w, revoke_invitation, i_open.id) is False
        p_done, i_done = await _invite(w, org_id, owner, kind="invited", new_person_name="B")
        c = await _consume(w, p_done)
        assert (await _confirm(w, c)).ok
        assert await _run(w, revoke_invitation, i_done.id)
        b = await _binding(w, c.binding_id)
        assert (b["state"], b["generation"], b["revoked_reason"]) == ("revoked", 2, "invitation_revoked"), "a confirmed binding ends with its invitation: the generation rises"
        assert await _run(w, revoke_invitation, uuid.uuid4()) is False
    finally:
        await _close(engine, w)


# ── what S2 leaves to the next pieces, and a closed account ─────────────────────────────────────────────────────────────────────────────────────

async def test_19_a_binding_that_needs_an_approver_is_not_confirmed_until_the_approval_record_exists():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        users0, seats0 = await _counts(w, org_id)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain, weak=True)
        assert c.ok and c.requires_approver is True
        r = await _confirm(w, c)
        assert (r.ok, r.reason) == (False, "approval_required")
        assert (await _binding(w, c.binding_id))["state"] == "pending" and (await _counts(w, org_id)) == (users0 + 1, seats0)
        assert (await _abort(w, c)).ok, "the attempt can still give up"
    finally:
        await _close(engine, w)


async def test_20_an_account_that_was_closed_after_the_invitation_is_not_bound():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        await w.sql("UPDATE users SET is_active = false WHERE id = :i", i=inv.account_user_id)
        assert (await _consume(w, plain)).reason == "account_unavailable"
        assert await _inv_state(w, plain) == "open"
    finally:
        await _close(engine, w)


# ── the database's own rules for what an invitation / a pending binding carries ─────────────────────────────────────────────────────────────────

async def _refused(w, sql: str, **kw):
    from sqlalchemy.exc import DBAPIError, IntegrityError

    with pytest.raises((IntegrityError, DBAPIError)):
        await w.sql(sql, **kw)


async def test_21_what_an_attempt_carries_is_fixed_and_the_confirmation_time_is_written_only_by_the_confirmation():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        _, _, other_org = await w.person(org=True, name="Other")
        other_project = (await w.sql("SELECT id FROM projects WHERE org_id = :o LIMIT 1", o=other_org)).scalar_one()
        project = (await w.sql("SELECT id FROM projects WHERE org_id = :o LIMIT 1", o=org_id)).scalar_one()
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim", project_id=project)
        other_plain, other_inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee")
        c = await _consume(w, plain)
        assert c.ok and c.project_id == project
        bid = c.binding_id
        for col, val in (("project_id", f"'{other_project}'"), ("invitation_id", f"'{other_inv.id}'"), ("host_instance_nonce", "'another'"),
                         ("attempt_handle_hash", "decode(repeat('ab', 32), 'hex')"), ("lease_expires_at", "lease_expires_at + interval '1 hour'")):
            await _refused(w, f"UPDATE gateway_bindings SET {col} = {val}, generation = generation + 1 WHERE id = :i", i=bid)
        # the time of a confirmation is written by the pending → confirmed step and by nothing else
        await _refused(w, "UPDATE gateway_bindings SET confirmed_at = now(), generation = generation + 1 WHERE id = :i", i=bid)             # still pending
        await _refused(w, "UPDATE gateway_bindings SET state = 'confirmed', generation = generation + 1 WHERE id = :i", i=bid)             # confirmed without a time
        assert (await _confirm(w, c)).ok
        await _refused(w, "UPDATE gateway_bindings SET confirmed_at = now() + interval '1 day', generation = generation + 1 WHERE id = :i", i=bid)   # a later write cannot move it
        await _refused(w, "UPDATE gateway_bindings SET confirmed_at = NULL, generation = generation + 1 WHERE id = :i", i=bid)
        assert (await _binding(w, bid))["state"] == "confirmed"
    finally:
        await _close(engine, w)


async def test_22_the_checks_of_a_binding_that_came_from_an_invitation():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        bid = c.binding_id
        base = ("INSERT INTO gateway_bindings (id, host_id, pin_id, app_key_hash, pin_type, kind, org_id, account_user_id, max_role, requires_approver, state, generation, "
                "invitation_id, host_instance_nonce, attempt_handle_hash, lease_expires_at, confirmed_at) VALUES (gen_random_uuid(), :h, :p, :k, 'workspace', 'invited', :o, :u, 'member', false, "
                ":state, 0, :inv, :inst, {handle}, {lease}, {confirmed})")

        async def ins(state="pending", handle="decode(repeat('ab', 32), 'hex')", lease="now()", inst="'x'", confirmed="NULL"):
            sql = base.format(handle=handle, lease=lease, confirmed=confirmed).replace(":inst", inst)
            await w.sql(sql, h=f"h-{uuid.uuid4().hex[:6]}", p=f"p-{uuid.uuid4().hex[:6]}", k=uuid.uuid4().hex + uuid.uuid4().hex, o=org_id, u=inv.account_user_id, state=state, inv=inv.id)

        await ins()                                                    # the shape that is allowed
        await _refused(w, base.format(handle="decode('ab', 'hex')", lease="now()", confirmed="NULL").replace(":inst", "'x'"), h="h2", p="p2", k=uuid.uuid4().hex + uuid.uuid4().hex,
                       o=org_id, u=inv.account_user_id, state="pending", inv=inv.id)                    # a handle hash of the wrong size
        await _refused(w, "UPDATE gateway_bindings SET generation = generation + 1, attempt_handle_hash = NULL WHERE id = :i", i=bid)   # (identity: also refused by the trigger)
        await _refused_insert(w, ins, handle="NULL")                    # pending, from an invitation, with no handle
        await _refused_insert(w, ins, lease="NULL")                     # … no lease
        await _refused_insert(w, ins, inst="NULL")                      # … no host instance
        await _refused_insert(w, ins, confirmed="now()")                # a confirmation time on a pending binding
        await _refused_insert(w, ins, state="confirmed")                # confirmed with no time
    finally:
        await _close(engine, w)


async def _refused_insert(w, ins, **kw):
    from sqlalchemy.exc import DBAPIError, IntegrityError

    with pytest.raises((IntegrityError, DBAPIError)):
        await ins(**kw)


async def test_23_the_checks_of_an_invitation():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        other = await w.add_member(org_id, role="member", name="Other")
        cols = "(id, id_hash, org_id, created_by, account_user_id, kind, max_role, state, expires_at, created_at, binding_id)"

        def rnd() -> str:
            return f"decode('{os.urandom(32).hex()}', 'hex')"

        same = rnd()

        async def ins(*, h=None, kind="'invited'", role="'member'", state="'open'", account=":other", exp="now() + interval '5 minutes'", created="now()", binding="NULL"):
            await w.sql(f"INSERT INTO gateway_invitations {cols} VALUES (gen_random_uuid(), {h or rnd()}, :o, :u, {account}, {kind}, {role}, {state}, {exp}, {created}, {binding})",
                        o=org_id, u=owner, other=other)

        await ins(h=same)                                              # allowed
        await _refused_insert(w, ins, h=same)                          # the same hash again (one id, one invitation)
        for name, kw in {
            "hash size": dict(h="decode('cd', 'hex')"), "kind": dict(kind="'other'"), "role": dict(role="'root'"), "invited admin": dict(role="'admin'"),
            "invited owner": dict(role="'owner'"), "self with an unknown role": dict(kind="'self'", role="'root'", account=":u"), "self for another account": dict(kind="'self'", role="'owner'"), "state": dict(state="'weird'"),
            "window": dict(exp="now() - interval '1 minute'"), "locked without a binding": dict(state="'locked'"),
            "consumed without a binding": dict(state="'consumed'"),
        }.items():
            with pytest.raises(Exception):
                await ins(**kw)
        await w.sql("INSERT INTO gateway_invitations (id, id_hash, org_id, created_by, account_user_id, kind, max_role, state, expires_at) VALUES (gen_random_uuid(), decode(:hh, 'hex'), :o, :u, :u, 'self', 'owner', 'open', now() + interval '5 minutes')", o=org_id, u=owner, hh=os.urandom(32).hex())
        # the nonce table: a hash of a SHA-256's size only
        await _refused(w, "INSERT INTO gateway_used_nonces (nonce_hash, used_for) VALUES (decode('ab', 'hex'), 'consume')")
    finally:
        await _close(engine, w)


# ── conditions that two layers hold, each pinned where it is made ───────────────────────────────────────────────────────────────────────────────

async def test_14b_a_presence_is_for_the_values_the_person_signed_and_for_a_spend_that_stands_and_is_fresh():
    """codex round 2: a presence signed for one pin, key or handle does not carry a step that uses another; a presence whose spend rolled back, or is older than 60 s, carries nothing."""
    import app.services.gateway_invitation as gi
    import app.services.gateway_presence as gp
    from tests import gateway_presence_support as sup

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        pin = _pin()
        pin["binding_id"] = await _planned(w, plain)
        host = pin["host_id"]
        signed = await consume_values(w, plain, pin)
        presence = await decide_for(w, "consume", host, values=signed)
        for field, other in (("pin_id", "pin-of-someone-else"), ("app_key_hash", "f" * 64), ("host_instance_nonce", "inst-other"), ("pin_type", "approver")):
            r = await _run(w, lambda s, f=field, o=other: gi.consume(s, invitation_id=plain, presence=presence, **{**pin, f: o}))
            assert (r.ok, r.reason) == (False, "presence_invalid"), field
        r = await _run(w, lambda s: gi.consume(s, invitation_id=plain + "0", presence=presence, **pin))
        assert (r.ok, r.reason) == (False, "presence_invalid"), "another invitation"
        assert (await _run(w, lambda s: gi.consume(s, invitation_id=plain, presence=presence, **pin))).ok, "the refusals spent nothing: the same presence still carries the call it was signed for"

        # the confirmation: one field at a time, the presence was signed for another value than the call uses (each decision spends its own nonce)
        plain_c, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Han")
        c = await _consume(w, plain_c, _pin())
        assert c.ok
        real = dict(binding_id=c.binding_id, generation=c.generation, attempt_handle=c.attempt_handle, pin_id=c.pin["pin_id"], app_key_hash=c.pin["app_key_hash"], host_instance_nonce=c.pin["host_instance_nonce"])
        for field in real:
            other = {**real, field: "7" if field == "generation" else "another-" + field}
            p = await decide_for(w, "confirm", c.pin["host_id"], values=confirm_values(c, **other))
            r = await _confirm(w, c, presence=p)
            assert (r.ok, r.reason) == (False, "presence_invalid"), field
        # the invitation: signed for another kind / another organization
        base = dict(kind="invited", new_person_name="Park")
        call = dict(kind="invited", new_person_name="Park")
        friend = await w.add_member(org_id, role="member", name="F")
        for name, signed_for in (
            ("kind", {**base, "kind": "self"}), ("another person", {**base, "new_person_name": "Someone Else"}), ("a person of this server instead", {"kind": "invited", "existing_account_id": friend}),
            ("another project", {**base, "project_id": uuid.uuid4()}), ("another time", {**base, "ttl_s": 900}),
        ):
            p = await decide_for(w, "create_invitation", "host-of-the-owner", values=_invite_values("host-of-the-owner", org_id, owner, signed_for))
            with pytest.raises(gi.GatewayInvitationError) as e:
                await _run(w, lambda s: gi.create_invitation(s, host_id="host-of-the-owner", presence=p, org_id=org_id, created_by=owner, **call))
            assert e.value.code == "presence_invalid", name
        other_org = uuid.uuid4()
        p = await decide_for(w, "create_invitation", "host-of-the-owner", values=_invite_values("host-of-the-owner", other_org, owner, base))
        with pytest.raises(gi.GatewayInvitationError) as e:
            await _run(w, lambda s: gi.create_invitation(s, host_id="host-of-the-owner", presence=p, org_id=org_id, created_by=owner, **call))
        assert e.value.code == "presence_invalid", "another organization"
        # the role the invitation will really have: `self` with no role is an owner's — a presence signed for `member` does not carry it
        p = await decide_for(w, "create_invitation", "host-of-the-owner", values=_invite_values("host-of-the-owner", org_id, owner, dict(kind="self", max_role="member")))
        with pytest.raises(gi.GatewayInvitationError) as e:
            await _run(w, lambda s: gi.create_invitation(s, host_id="host-of-the-owner", presence=p, org_id=org_id, created_by=owner, kind="self"))
        assert e.value.code == "presence_invalid", "the default role is signed too"
        # the name that is signed is the name that is stored (outer whitespace trimmed): a presence signed for the untrimmed spelling carries nothing
        raw = "  Alice  "
        p = await decide_for(w, "create_invitation", "host-of-the-owner", values=values_for("create_invitation", "host-of-the-owner", kind="invited", account_ref=f"device_only:{raw}", max_role="member",
                                                                                              org_id=org_id, project_ids="", ttl_s=300))
        with pytest.raises(gi.GatewayInvitationError) as e:
            await _run(w, lambda s: gi.create_invitation(s, host_id="host-of-the-owner", presence=p, org_id=org_id, created_by=owner, kind="invited", new_person_name=raw))
        assert e.value.code == "presence_invalid"
        # only `None` is «no role given»: an empty or false role is not the default
        for odd in ("", False):
            p = await decide_for(w, "create_invitation", "host-of-the-owner", values=_invite_values("host-of-the-owner", org_id, owner, dict(kind="self")))   # signed for `owner`
            with pytest.raises(gi.GatewayInvitationError) as e:
                await _run(w, lambda s: gi.create_invitation(s, host_id="host-of-the-owner", presence=p, org_id=org_id, created_by=owner, kind="self", max_role=odd))
            assert e.value.code == "presence_invalid", repr(odd)
        # an empty role that WAS signed is still not the default: it is refused as a role, not made an owner's
        pe = await decide_for(w, "create_invitation", "host-of-the-owner", values=values_for("create_invitation", "host-of-the-owner", kind="self", account_ref=f"member:{owner}", max_role="", org_id=org_id, project_ids="", ttl_s=300))
        with pytest.raises(gi.GatewayInvitationError) as e:
            await _run(w, lambda s: gi.create_invitation(s, host_id="host-of-the-owner", presence=pe, org_id=org_id, created_by=owner, kind="self", max_role=""))
        assert e.value.code == "bad_max_role"
        # the time is the one signed, and in the contract's range
        for bad in (59, 901, True, 300.5):
            with pytest.raises(gi.GatewayInvitationError) as e:
                await _invite(w, org_id, owner, kind="invited", new_person_name="Range", ttl_s=bad)
            assert e.value.code == "bad_ttl", bad
        _, inv900 = await _invite(w, org_id, owner, kind="invited", new_person_name="Long", ttl_s=900)
        _, inv60 = await _invite(w, org_id, owner, kind="invited", new_person_name="Short", ttl_s=60)
        async with w.Session() as s:
            spans = {str(i): (await s.execute(text("SELECT extract(epoch FROM expires_at - created_at) FROM gateway_invitations WHERE id = :i"), {"i": i})).scalar_one() for i in (inv900.id, inv60.id)}
        assert 899 <= spans[str(inv900.id)] <= 901 and 59 <= spans[str(inv60.id)] <= 61, spans

        # a spend that rolled back: the nonce is unspent again, the object must not carry a step
        owner2, _, org2 = await w.person(org=True)
        plain2, _ = await _invite(w, org2, owner2, kind="invited", new_person_name="Lee")
        pin2 = _pin()
        pin2["binding_id"] = await _planned(w, plain2)
        v2 = await consume_values(w, plain2, pin2)
        await sup.put_key(w, sup.ATTESTED, "attested")
        ev = await sup.evidence(w, "consume", pin2["host_id"], v2)
        async with w.Session() as s:
            lost = await gp.decide(s, op="consume", host_id=pin2["host_id"], values=v2, evidence=ev)
            await s.rollback()
        r = await _run(w, lambda s: gi.consume(s, invitation_id=plain2, presence=lost, **pin2))
        assert (r.ok, r.reason) == (False, "nonce_invalid"), "its spend was rolled back"

        # the same for the other two steps: a spend that rolled back (the nonce is unspent again) carries neither a confirmation nor an invitation
        c3 = await _consume(w, plain2, _pin())
        assert c3.ok
        await sup.put_key(w, sup.ATTESTED, "attested")
        cv = sup.confirm_values(c3)
        ev = await sup.evidence(w, "confirm", c3.pin["host_id"], cv)
        async with w.Session() as s:
            lost_c = await gp.decide(s, op="confirm", host_id=c3.pin["host_id"], values=cv, evidence=ev)
            await s.rollback()
        r = await _confirm(w, c3, presence=lost_c)
        assert (r.ok, r.reason) == (False, "nonce_invalid"), "a confirmation whose proof's spend was rolled back"
        iv = _invite_values("host-of-the-owner", org2, owner2, dict(kind="invited", new_person_name="Choi"))
        ev = await sup.evidence(w, "create_invitation", "host-of-the-owner", iv)
        async with w.Session() as s:
            lost_i = await gp.decide(s, op="create_invitation", host_id="host-of-the-owner", values=iv, evidence=ev)
            await s.rollback()
        with pytest.raises(gi.GatewayInvitationError) as e:
            await _run(w, lambda s: gi.create_invitation(s, host_id="host-of-the-owner", presence=lost_i, org_id=org2, created_by=owner2, kind="invited", new_person_name="Choi"))
        assert e.value.code == "nonce_invalid"

        # a spend older than 60 s (the clock is the database's: move the row, not our wait)
        held = await decide_for(w, "consume", pin2["host_id"], values=v2)
        async with w.Session() as s:
            await s.execute(text("UPDATE gateway_presence_nonces SET used_at = used_at - interval '2 minutes', issued_at = issued_at - interval '2 minutes' WHERE nonce = :n"), {"n": held.nonce})
            await s.commit()
        r = await _run(w, lambda s: gi.consume(s, invitation_id=plain2, presence=held, **pin2))
        assert (r.ok, r.reason) == (False, "nonce_invalid"), "its spend is older than 60 s"
        # spent more than 60 s ago while issued just now (only the spend is old)
        old_spend = await decide_for(w, "consume", pin2["host_id"], values=v2)
        async with w.Session() as s:
            await s.execute(text("UPDATE gateway_presence_nonces SET used_at = used_at - interval '2 minutes' WHERE nonce = :n"), {"n": old_spend.nonce})
            await s.commit()
        r = await _run(w, lambda s: gi.consume(s, invitation_id=plain2, presence=old_spend, **pin2))
        assert (r.ok, r.reason) == (False, "nonce_invalid"), "its spend was more than 60 s ago"
        # issued 59 s before it was spent and used 2 minutes after the issue: the nonce itself is older than 60 s
        old_issue = await decide_for(w, "consume", pin2["host_id"], values=v2)
        async with w.Session() as s:
            await s.execute(text("UPDATE gateway_presence_nonces SET issued_at = issued_at - interval '2 minutes' WHERE nonce = :n"), {"n": old_issue.nonce})
            await s.commit()
        r = await _run(w, lambda s: gi.consume(s, invitation_id=plain2, presence=old_issue, **pin2))
        assert (r.ok, r.reason) == (False, "nonce_invalid"), "its nonce was issued more than 60 s ago"
    finally:
        await _close(engine, w)


async def test_14c_the_whole_tuple_the_person_signed_is_the_rows_own_or_the_step_says_tuple_mismatch():
    """Contract §3: `consume` compares binding id · account · role · scope with the invitation's row, `confirm` compares them with the binding's row (and the invitation it came from). The binding's id is
    the one the server picked when the invitation was made — never one the caller gives."""
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        pin = _pin()
        planned = await _planned(w, plain)
        assert planned is not None
        stranger = str(uuid.uuid4())
        for field, other in (("binding_id", str(uuid.uuid4())), ("account_id", stranger), ("role", "admin"), ("scope_hash", "00" * 32)):
            p = await decide_for(w, "consume", pin["host_id"], values=await consume_values(w, plain, pin, **{field: other}))
            r = await _consume(w, plain, pin, presence=p, **({"binding_id": uuid.UUID(other)} if field == "binding_id" else {}))
            assert (r.ok, r.reason) == (False, "tuple_mismatch"), field
        # the call and the evidence agree on a binding id that is not the invitation's: still refused
        other_id = uuid.uuid4()
        p = await decide_for(w, "consume", pin["host_id"], values=await consume_values(w, plain, pin, binding_id=str(other_id)))
        r = await _consume(w, plain, pin, presence=p, binding_id=other_id)
        assert (r.ok, r.reason) == (False, "tuple_mismatch")
        # a refusal keeps nothing: the invitation is still open and the same pin is free
        assert (await w.sql("SELECT count(*) FROM gateway_bindings WHERE host_id = :h", h=pin["host_id"])).scalar_one() == 0
        taken = await _consume(w, plain, pin)
        assert taken.ok and taken.binding_id == planned, "the binding has the id the server picked"
        c = taken
        # confirm: one signed value at a time is not the binding's
        for field, other in (("account_id", stranger), ("role", "admin"), ("scope_hash", "00" * 32), ("pin_type", "approver"), ("invitation_id", "ab" * 16)):
            p = await decide_for(w, "confirm", c.pin["host_id"], values=confirm_values(c, **{field: other}))
            r = await _confirm(w, c, presence=p, **({"invitation_id": "ab" * 16} if field == "invitation_id" else {}))
            assert (r.ok, r.reason) == (False, "tuple_mismatch"), field
        # the call names another invitation than the evidence did (both well-formed): the presence is not for this call
        r = await _confirm(w, c, presence=await decide_for(w, "confirm", c.pin["host_id"], values=confirm_values(c)), invitation_id="ab" * 16)
        assert (r.ok, r.reason) == (False, "presence_invalid")
        assert (await _binding(w, c.binding_id))["state"] == "pending"
        assert (await _confirm(w, c)).ok, "the true tuple confirms"
    finally:
        await _close(engine, w)


async def test_14d_an_ended_attempt_ends_the_invitation_and_its_binding_id_is_never_used_twice():
    """One invitation = one binding id = one signed tuple: after an `abort` the same invitation is refused, whatever id or evidence the caller brings."""
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        planned = await _planned(w, plain)
        c = await _consume(w, plain, _pin())
        assert c.ok and c.binding_id == planned
        assert (await _abort(w, c)).ok
        assert await _planned(w, plain) == planned, "the id is not changed: there is no second attempt"
        pin = _pin()
        presence = await decide_for(w, "consume", pin["host_id"], values=await consume_values(w, plain, pin))
        r = await _consume(w, plain, pin, presence=presence)
        assert (r.ok, r.reason) == (False, "invitation_not_open")
        assert (await w.sql("SELECT count(*) FROM gateway_bindings WHERE id = :i", i=planned)).scalar_one() == 1
    finally:
        await _close(engine, w)


async def test_24_the_lease_is_judged_at_the_moment_of_the_statement_not_at_the_start_of_the_transaction(monkeypatch):
    """A confirmation whose transaction began while the lease was alive but whose statement runs after it ran out is refused (the database sleeps; no wall-clock budget of ours)."""
    import app.services.gateway_invitation as gi

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        monkeypatch.setattr(gi, "LEASE_SECONDS", 2)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        held = await decide_for(w, "confirm", c.pin["host_id"], values=confirm_values(c))
        async with w.Session() as s:
            await s.execute(text("SELECT now()"))   # the transaction starts: now() is fixed from here
            alive = (await s.execute(text("SELECT lease_expires_at > now() FROM gateway_bindings WHERE id = :i"), {"i": c.binding_id})).scalar_one()
            assert alive, "(the lease was alive when the transaction began)"
            await s.execute(text("SELECT pg_sleep(2.5)"))
            r = await gi.confirm(s, binding_id=c.binding_id, invitation_id=c.plain, generation=c.generation, attempt_handle=c.attempt_handle, host_id=c.pin["host_id"], pin_id=c.pin["pin_id"],
                                 app_key_hash=c.pin["app_key_hash"], host_instance_nonce=c.pin["host_instance_nonce"], presence=held)
            await s.commit()
        assert (r.ok, r.reason) == (False, "refused")
        assert (await _binding(w, c.binding_id))["state"] == "pending"
    finally:
        await _close(engine, w)


async def test_25_the_one_statement_itself_refuses_what_the_steps_around_it_also_check():
    from app.services.gateway_binding import confirm_binding

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        p1, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, p1, weak=True)
        args = dict(binding_id=c.binding_id, generation=c.generation, attempt_handle_hash=__import__("hashlib").sha256(bytes.fromhex(c.attempt_handle)).digest(), host_id=c.pin["host_id"],
                    pin_id=c.pin["pin_id"], app_key_hash=c.pin["app_key_hash"], host_instance_nonce=c.pin["host_instance_nonce"])
        assert await _run(w, lambda s: confirm_binding(s, **args)) is False, "a binding that needs an approver is not confirmed by the statement, whoever calls it"
        p2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee")
        c2 = await _consume(w, p2)
        args2 = dict(binding_id=c2.binding_id, generation=c2.generation, attempt_handle_hash=__import__("hashlib").sha256(bytes.fromhex(c2.attempt_handle)).digest(), host_id=c2.pin["host_id"],
                     pin_id=c2.pin["pin_id"], app_key_hash=c2.pin["app_key_hash"], host_instance_nonce=c2.pin["host_instance_nonce"])
        assert await _run(w, lambda s: confirm_binding(s, **args2)) is True
        again = {**args2, "generation": (await _binding(w, c2.binding_id))["generation"]}
        assert await _run(w, lambda s: confirm_binding(s, **again)) is False, "a confirmed binding is not confirmed a second time (the generation would rise for nothing)"
        assert (await _binding(w, c2.binding_id))["generation"] == 1
    finally:
        await _close(engine, w)


async def test_26_a_confirmation_seats_only_the_person_the_invitation_was_made_for_and_only_as_it_was_made():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        # (a) a new person whose seat was made and ended by someone else in between: not seated again
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        await w.sql("INSERT INTO org_members (id, org_id, user_id, role, deleted_at) VALUES (gen_random_uuid(), :o, :u, 'member', now())", o=org_id, u=inv.account_user_id)
        assert (await _confirm(w, c)).reason == "no_seat"
        # (b) an invitation made for a seated member: the seat is not made by the confirmation when it is gone (not even as a row that never was)
        member = await w.add_member(org_id, role="member", name="M")
        plain2, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=member)
        c2 = await _consume(w, plain2)
        await w.sql("DELETE FROM org_members WHERE org_id = :o AND user_id = :u", o=org_id, u=member)
        assert (await _confirm(w, c2)).reason == "no_seat"
        assert (await w.sql("SELECT count(*) FROM org_members WHERE org_id = :o AND user_id = :u", o=org_id, u=member)).scalar_one() == 0
        # (c) `self`: the owner's seat must still be an owner's
        plain3, _ = await _invite(w, org_id, owner, kind="self")
        c3 = await _consume(w, plain3)
        await w.sql("UPDATE org_members SET role = 'member' WHERE org_id = :o AND user_id = :u", o=org_id, u=owner)
        assert (await _confirm(w, c3)).reason == "no_seat"
        await w.sql("UPDATE org_members SET role = 'owner' WHERE org_id = :o AND user_id = :u", o=org_id, u=owner)
    finally:
        await _close(engine, w)


async def test_27_taking_an_invitation_back_reads_it_after_whoever_holds_it_is_done():
    """A computer takes the invitation (not yet committed) while the owner takes it back: the owner's step waits, then sees the binding the computer made — and ends it too."""
    import app.services.gateway_invitation as gi
    from app.services.gateway_invitation import revoke_invitation

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        pin = _pin()
        pin["binding_id"] = await _planned(w, plain)
        holder = w.Session()
        try:
            taken = await gi.consume(holder, invitation_id=plain, presence=await decide_for(w, "consume", pin["host_id"], values=await consume_values(w, plain, pin)), **pin)   # holds the invitation row, not committed
            assert taken.ok
            task = asyncio.create_task(_run(w, revoke_invitation, inv.id))
            await _wait_blocked(w, "gateway_invitations")
            await holder.commit()
        finally:
            await holder.close()
        assert await task is True
        b = await _binding(w, taken.binding_id)
        assert (b["state"], b["revoked_reason"]) == ("revoked", "invitation_revoked"), "the binding made while the owner waited ends with its invitation"
        assert await _inv_state(w, plain) == "revoked"
    finally:
        await _close(engine, w)


async def test_28_a_device_only_account_is_not_signed_in_by_a_provider_identity(monkeypatch):
    """The provider lookups by identity and by e-mail skip a device-only account: even with a provider id on the row and the very address, the callback does not sign that account in."""
    import app.routers.auth as auth
    from jose import jwt

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        _plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        email = (await w.sql("SELECT email FROM users WHERE id = :i", i=inv.account_user_id)).scalar_one()
        gid = f"g-{uuid.uuid4().hex}"
        await w.sql("UPDATE users SET google_id = :g WHERE id = :i", g=gid, i=inv.account_user_id)
        monkeypatch.setattr(auth, "decode_oauth_state_token", lambda *a, **k: {})
        for who in ("by-id", "by-address"):
            ident = gid if who == "by-id" else f"other-{uuid.uuid4().hex}"
            if who == "by-address":
                await w.sql("UPDATE users SET google_id = NULL WHERE id = :i", i=inv.account_user_id)
            monkeypatch.setattr(auth, "_exchange_oauth_code_for_userinfo", AsyncMock(return_value=(ident, email, True)))
            r = await w.client.post("/api/v2/auth/oauth/callback", json={"provider": "google", "code": "c", "state": "s"})
            body = r.json()
            tokens = (body.get("data") or body) if isinstance(body, dict) else {}
            access = tokens.get("access_token") if isinstance(tokens, dict) else None
            if access:
                assert jwt.get_unverified_claims(access)["sub"] != str(inv.account_user_id), (who, "signed in as the device-only account")
        assert (await w.sql("SELECT count(*) FROM users WHERE id = :i AND device_only", i=inv.account_user_id)).scalar_one() == 1
    finally:
        await _close(engine, w)


async def test_29_a_project_that_is_deleted_ends_what_was_bound_to_it_and_its_invitations_are_refused():
    from app.repositories.project import ProjectRepository

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        project = (await w.sql("INSERT INTO projects (id, org_id, name) VALUES (gen_random_uuid(), :o, 'Doomed') RETURNING id", o=org_id)).scalar_one()
        # a binding already confirmed for the project, and an invitation not yet taken
        p1, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim", project_id=project)
        c1 = await _consume(w, p1)
        done = await _confirm(w, c1)
        assert done.ok and done.project_id == project, "the confirmation answers with the scope too"
        p2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee", project_id=project)
        p3, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Mia")   # an organization-wide invitation: untouched
        c3 = await _consume(w, p3)
        assert (await _confirm(w, c3)).ok
        async with w.Session() as s:
            assert await ProjectRepository(s, org_id).delete(project)
            await s.commit()
        b1 = await _binding(w, c1.binding_id)
        assert (b1["state"], b1["revoked_reason"], b1["generation"]) == ("revoked", "project_deleted", 2), "the binding of the project ends, and the record stays (no cascade)"
        assert (await _binding(w, c3.binding_id))["state"] == "confirmed", "a binding of no project is not touched"
        assert (await w.sql("SELECT project_id FROM gateway_bindings WHERE id = :i", i=c1.binding_id)).scalar_one() == project
        assert await _inv_state(w, p2) == "revoked", "the invitation of the project ends with it"
        assert (await _consume(w, p2)).reason == "invitation_not_open"
        # (a project row that is gone without the hook — a manual delete — still stops a consume)
        other = (await w.sql("INSERT INTO projects (id, org_id, name) VALUES (gen_random_uuid(), :o, 'Gone') RETURNING id", o=org_id)).scalar_one()
        p4, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Noa", project_id=other)
        await w.sql("DELETE FROM projects WHERE id = :i", i=other)
        assert (await _consume(w, p4)).reason == "project_gone" and await _inv_state(w, p4) == "open"
    finally:
        await _close(engine, w)


# ── races and endings that codex's read of this piece named ─────────────────────────────────────────────────────────────────────────────────────

async def test_30_a_consume_after_the_person_lost_the_seat_the_invitation_was_made_for_binds_nothing():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        member = await w.add_member(org_id, role="member", name="M")
        plain, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=member)
        await w.sql("UPDATE org_members SET deleted_at = now() WHERE org_id = :o AND user_id = :u", o=org_id, u=member)
        assert (await _consume(w, plain)).reason == "no_seat"
        assert await _inv_state(w, plain) == "open"
        plain2, _ = await _invite(w, org_id, owner, kind="self")
        await w.sql("UPDATE org_members SET role = 'admin' WHERE org_id = :o AND user_id = :u", o=org_id, u=owner)
        assert (await _consume(w, plain2)).reason == "creator_not_allowed"   # (the person of a `self` invitation is its maker: the maker check is its seat check)
        await w.sql("UPDATE org_members SET role = 'owner' WHERE org_id = :o AND user_id = :u", o=org_id, u=owner)
    finally:
        await _close(engine, w)


async def test_31_removing_a_person_ends_their_open_and_taken_invitations_and_they_stop_counting():
    from ee.plan_limits import _seat_usage

    engine, w = await _world()
    try:
        owner, owner_email, org_id = await w.person(org=True)
        member = await w.add_member(org_id, role="member", name="M")
        seat = (await w.sql("SELECT id FROM org_members WHERE org_id = :o AND user_id = :u", o=org_id, u=member)).scalar_one()
        p_open, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=member)
        p_taken, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=member)
        c = await _consume(w, p_taken)
        assert c.ok
        tokens = await w.tokens(owner_email)
        r = await w.client.delete(f"/api/v2/org-members/{seat}", headers={**_bearer(tokens), "X-Org-Id": str(org_id)})
        assert r.status_code in (200, 204), r.text
        assert await _inv_state(w, p_open) == "revoked" and await _inv_state(w, p_taken) == "revoked"
        b = await _binding(w, c.binding_id)
        assert (b["state"], b["revoked_reason"]) == ("revoked", "member_removed")
    finally:
        await _close(engine, w)


async def test_32_an_account_closed_between_the_taking_and_the_confirmation_is_not_seated():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        users0, seats0 = await _counts(w, org_id)
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        await w.sql("UPDATE users SET is_active = false WHERE id = :i", i=inv.account_user_id)
        r = await _confirm(w, c)
        assert (r.ok, r.reason) == (False, "account_unavailable")
        assert (await _counts(w, org_id)) == (users0 + 1, seats0)
        assert (await _binding(w, c.binding_id))["state"] == "pending"
    finally:
        await _close(engine, w)


async def test_33_two_confirmations_for_one_person_without_a_seat_make_one_seat_and_none_fails():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        _, _, other_org = await w.person(org=True, name="Other owner")
        stranger = await w.add_member(other_org, role="member", name="Stranger")
        p1, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=stranger)
        p2, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=stranger)
        c1, c2 = await _consume(w, p1), await _consume(w, p2)
        assert c1.ok and c2.ok
        r1, r2 = await asyncio.gather(_confirm(w, c1), _confirm(w, c2))
        assert r1.ok and r2.ok, (r1, r2)
        assert (await w.sql("SELECT count(*) FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL", o=org_id, u=stranger)).scalar_one() == 1
    finally:
        await _close(engine, w)


async def test_34_an_invitation_that_takes_a_place_waits_for_the_organizations_seat_lock():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        holder = w.Session()
        try:
            await holder.execute(text("SELECT pg_advisory_xact_lock(hashtext(:o))"), {"o": str(org_id)})
            task = asyncio.create_task(_invite(w, org_id, owner, kind="invited", new_person_name="Kim"))
            await _wait_blocked(w, "pg_advisory_xact_lock")
            await holder.commit()
        finally:
            await holder.close()
        plain, _ = await task
        assert len(plain) == 32
        # an invitation that takes no place (self · an account already seated) does not wait for it
        holder = w.Session()
        try:
            await holder.execute(text("SELECT pg_advisory_xact_lock(hashtext(:o))"), {"o": str(org_id)})
            assert (await _invite(w, org_id, owner, kind="self"))[1].kind == "self"
        finally:
            await holder.close()
    finally:
        await _close(engine, w)


async def test_35_a_taken_invitation_counts_only_while_its_attempt_is_alive():
    from app.services.gateway_binding import revoke_binding
    from ee.plan_limits import _seat_usage

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        async with w.Session() as s:
            base = await _seat_usage(s, org_id, include_pending_invites=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base + 1
        await _run(w, revoke_binding, c.binding_id, "removed")   # the attempt ended some other way: the invitation stays `locked`, and takes no place
        assert await _inv_state(w, plain) == "locked"
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base
    finally:
        await _close(engine, w)


async def test_36_an_account_that_is_deleted_and_an_organization_that_is_deleted_end_their_invitations_too():
    from app.services.gateway_binding import revoke_bindings_of_account, revoke_bindings_of_organization

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        member = await w.add_member(org_id, role="member", name="M")
        p_for, _ = await _invite(w, org_id, owner, kind="invited", existing_account_id=member)        # made FOR the account that is deleted
        p_by_admin_member = await w.add_member(org_id, role="admin", name="Admin")
        p_by, _ = await _invite(w, org_id, p_by_admin_member, kind="invited", new_person_name="By the account")   # made BY the account that is deleted
        p_keep, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kept")
        assert await _run(w, lambda s: revoke_bindings_of_account(s, user_id=member)) == []
        await _run(w, lambda s: revoke_bindings_of_account(s, user_id=p_by_admin_member))
        assert await _inv_state(w, p_for) == "revoked" and await _inv_state(w, p_by) == "revoked" and await _inv_state(w, p_keep) == "open"
        c = await _consume(w, p_keep)
        assert c.ok
        # an invitation MADE by an account that is deleted ends its binding too, whoever the binding is for
        extra_admin = await w.add_member(org_id, role="admin", name="Admin 2")
        p_made, _ = await _invite(w, org_id, extra_admin, kind="invited", new_person_name="Made by a leaver")
        c_made = await _consume(w, p_made)
        assert c_made.ok
        await _run(w, lambda s: revoke_bindings_of_account(s, user_id=extra_admin))
        mb = await _binding(w, c_made.binding_id)
        assert (mb["state"], mb["revoked_reason"]) == ("revoked", "account_deleted") and await _inv_state(w, p_made) == "revoked"
        await _run(w, lambda s: revoke_bindings_of_organization(s, org_id=org_id))
        assert await _inv_state(w, p_keep) == "revoked" and (await _binding(w, c.binding_id))["state"] == "revoked"
    finally:
        await _close(engine, w)


async def test_37_a_project_that_is_gone_before_the_confirmation_stops_it_and_keeps_no_seat():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        users0, seats0 = await _counts(w, org_id)
        project = (await w.sql("INSERT INTO projects (id, org_id, name) VALUES (gen_random_uuid(), :o, 'Gone soon') RETURNING id", o=org_id)).scalar_one()
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim", project_id=project)
        c = await _consume(w, plain)
        await w.sql("DELETE FROM projects WHERE id = :i", i=project)   # (without the hook: the confirmation does not rely on it)
        r = await _confirm(w, c)
        assert (r.ok, r.reason) == (False, "project_gone")
        assert (await _counts(w, org_id)) == (users0 + 1, seats0)
    finally:
        await _close(engine, w)


async def test_38_an_invitation_that_runs_out_while_the_consume_waits_for_a_pin_is_not_taken():
    from app.services.gateway_binding import create_binding

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        other_owner, _, other_org = await w.person(org=True, name="Other owner")
        plain, inv = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        await w.sql("UPDATE gateway_invitations SET created_at = created_at - interval '1 hour', expires_at = now() + interval '3 seconds' WHERE id = :i", i=inv.id)
        pin = _pin()
        holder = w.Session()
        try:
            await create_binding(holder, host_id=pin["host_id"], pin_id=pin["pin_id"], app_key_hash=pin["app_key_hash"], pin_type="workspace", kind="invited", org_id=other_org,
                                 account_user_id=other_owner, max_role="member")   # holds the pin, not committed
            task = asyncio.create_task(_consume(w, plain, pin))
            await _wait_blocked(w, "gateway_bindings")
            await asyncio.sleep(3.5)   # the invitation's time runs out while the insert waits (a lower bound, not a budget)
            await holder.rollback()
        finally:
            await holder.close()
        r = await task
        assert (r.ok, r.reason) == (False, "invitation_not_open")
        assert await _inv_state(w, plain) == "open"
        assert (await w.sql("SELECT count(*) FROM gateway_bindings WHERE host_id = :h", h=pin["host_id"])).scalar_one() == 0
    finally:
        await _close(engine, w)


async def test_39_making_an_invitation_waits_for_a_project_deletion_or_a_removal_in_flight():
    from app.repositories.project import ProjectRepository
    from app.services.gateway_invitation import GatewayInvitationError

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        project = (await w.sql("INSERT INTO projects (id, org_id, name) VALUES (gen_random_uuid(), :o, 'Going') RETURNING id", o=org_id)).scalar_one()
        holder = w.Session()
        try:
            assert await ProjectRepository(holder, org_id).delete(project)   # holds the project row, not committed
            task = asyncio.create_task(_invite(w, org_id, owner, kind="invited", new_person_name="Kim", project_id=project))
            await _wait_blocked(w, "projects")
            await holder.commit()
        finally:
            await holder.close()
        with pytest.raises(GatewayInvitationError) as e:
            await task
        assert e.value.code == "bad_project", "the invitation is made after the deletion or not at all — never in between"
        member = await w.add_member(org_id, role="member", name="M")
        holder = w.Session()
        try:
            await holder.execute(text("UPDATE org_members SET deleted_at = now() WHERE org_id = :o AND user_id = :u"), {"o": org_id, "u": member})   # a removal in flight
            task = asyncio.create_task(_invite(w, org_id, owner, kind="invited", existing_account_id=member))
            await _wait_blocked(w, "org_members")
            await holder.commit()
        finally:
            await holder.close()
        _plain, inv = await task
        assert inv.seat_on_confirm is True, "made after the removal, it is for a person without a seat (it asks the limit and makes the seat at the confirmation)"
    finally:
        await _close(engine, w)


# ── what the third read named ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_40_a_binding_that_was_confirmed_stays_when_the_person_who_made_the_invitation_leaves():
    """A decision, pinned: the confirmed binding belongs to the invited person's own account and seat — the inviter leaving ends what was not yet confirmed (the attempt and the invitation), not that."""
    from app.services.gateway_binding import revoke_bindings_of_account

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        inviter = await w.add_member(org_id, role="admin", name="Inviter")
        plain, _ = await _invite(w, org_id, inviter, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        assert (await _confirm(w, c)).ok
        assert await _run(w, lambda s: revoke_bindings_of_account(s, user_id=inviter)) == []
        assert (await _binding(w, c.binding_id))["state"] == "confirmed" and await _inv_state(w, plain) == "consumed"
    finally:
        await _close(engine, w)


async def test_41_a_project_that_is_marked_deleted_is_gone_for_every_step():
    from app.services.gateway_invitation import GatewayInvitationError

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        project = (await w.sql("INSERT INTO projects (id, org_id, name) VALUES (gen_random_uuid(), :o, 'Soft') RETURNING id", o=org_id)).scalar_one()
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim", project_id=project)
        plain2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee", project_id=project)
        c = await _consume(w, plain)
        await w.sql("UPDATE projects SET deleted_at = now() WHERE id = :i", i=project)
        assert (await _confirm(w, c)).reason == "project_gone"
        assert (await _consume(w, plain2)).reason == "project_gone"
        with pytest.raises(GatewayInvitationError) as e:
            await _invite(w, org_id, owner, kind="invited", new_person_name="Mia", project_id=project)
        assert e.value.code == "bad_project"
    finally:
        await _close(engine, w)


async def test_42_an_invitations_time_is_the_time_it_was_made_not_the_time_the_transaction_began():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        held = await decide_for(w, "create_invitation", "host-of-the-owner", values=_invite_values("host-of-the-owner", org_id, owner, dict(kind="invited", new_person_name="Kim")))
        async with w.Session() as s:
            from app.services import gateway_invitation as gi
            await s.execute(text("SELECT now()"))                 # the transaction begins: now() stands still from here
            await s.execute(text("SELECT pg_sleep(1.5)"))
            plain, inv = await gi.create_invitation(s, host_id="host-of-the-owner", presence=held, org_id=org_id, created_by=owner, kind="invited", new_person_name="Kim")
            await s.flush()
            gap = (await s.execute(text("SELECT expires_at - now() FROM gateway_invitations WHERE id = :i"), {"i": inv.id})).scalar_one()
            await s.commit()
        assert gap.total_seconds() > 300 + 1.0, "the five minutes count from the moment the row was made (the transaction had begun 1.5 s earlier)"
    finally:
        await _close(engine, w)


async def test_43_a_confirmation_that_makes_a_seat_waits_for_the_organizations_seat_lock():
    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        holder = w.Session()
        try:
            await holder.execute(text("SELECT pg_advisory_xact_lock(hashtext(:o))"), {"o": str(org_id)})
            task = asyncio.create_task(_confirm(w, c))
            await _wait_blocked(w, "pg_advisory_xact_lock")
            await holder.commit()
        finally:
            await holder.close()
        assert (await task).ok
    finally:
        await _close(engine, w)


async def test_44_an_invitation_carries_the_authority_of_the_one_who_made_it():
    from app.services.gateway_binding import revoke_bindings_of_member
    from ee.plan_limits import _seat_usage

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        admin_a = await w.add_member(org_id, role="admin", name="Admin A")
        admin_b = await w.add_member(org_id, role="admin", name="Admin B")
        # (a) the maker is removed: their open and taken invitations end, and so does the attempt that came from one
        p_open, _ = await _invite(w, org_id, admin_a, kind="invited", new_person_name="Kim")
        p_taken, _ = await _invite(w, org_id, admin_a, kind="invited", new_person_name="Lee")
        c = await _consume(w, p_taken)
        await _run(w, lambda s: revoke_bindings_of_member(s, user_id=admin_a, org_id=org_id))
        assert await _inv_state(w, p_open) == "revoked" and await _inv_state(w, p_taken) == "revoked"
        assert (await _binding(w, c.binding_id))["state"] == "revoked"
        # (b) the maker is demoted (no hook ends anything): the consume refuses
        p_demoted, _ = await _invite(w, org_id, admin_b, kind="invited", new_person_name="Mia")
        await w.sql("UPDATE org_members SET role = 'member' WHERE org_id = :o AND user_id = :u", o=org_id, u=admin_b)
        assert (await _consume(w, p_demoted)).reason == "creator_not_allowed"
        assert await _inv_state(w, p_demoted) == "open"
        # (c) a `self` invitation: the maker is the owner
        p_self, _ = await _invite(w, org_id, owner, kind="self")
        await w.sql("UPDATE org_members SET role = 'admin' WHERE org_id = :o AND user_id = :u", o=org_id, u=owner)
        assert (await _consume(w, p_self)).reason == "creator_not_allowed"
        await w.sql("UPDATE org_members SET role = 'owner' WHERE org_id = :o AND user_id = :u", o=org_id, u=owner)
    finally:
        await _close(engine, w)


async def test_45_an_invitation_of_a_project_that_is_marked_deleted_takes_no_place():
    from ee.plan_limits import _seat_usage

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        project = (await w.sql("INSERT INTO projects (id, org_id, name) VALUES (gen_random_uuid(), :o, 'Soft') RETURNING id", o=org_id)).scalar_one()
        async with w.Session() as s:
            base = await _seat_usage(s, org_id, include_pending_invites=True)
        await _invite(w, org_id, owner, kind="invited", new_person_name="Kim", project_id=project)
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base + 1
        await w.sql("UPDATE projects SET deleted_at = now() WHERE id = :i", i=project)
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base
    finally:
        await _close(engine, w)


# ── the fifth read ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_46_two_invitations_for_the_same_person_without_a_seat_take_one_place():
    from ee.plan_limits import _seat_usage

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        _o2, _, other_org = await w.person(org=True, name="Other owner")
        stranger = await w.add_member(other_org, role="member", name="Stranger")   # verified, no seat HERE
        async with w.Session() as s:
            base = await _seat_usage(s, org_id, include_pending_invites=True)
        await _invite(w, org_id, owner, kind="invited", existing_account_id=stranger)
        await _invite(w, org_id, owner, kind="invited", existing_account_id=stranger)
        async with w.Session() as s:
            assert await _seat_usage(s, org_id, include_pending_invites=True) == base + 1, "one person is one place however many invitations are open for them"
    finally:
        await _close(engine, w)


async def test_47_a_seat_given_while_the_invitation_waits_for_the_seat_lock_means_no_place_and_no_limit_question():
    import app.services.gateway_invitation as gi

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        _o2, _, other_org = await w.person(org=True, name="Other owner")
        stranger = await w.add_member(other_org, role="member", name="Stranger")
        full = AsyncMock(side_effect=HTTPException(status_code=402, detail={"code": "PLAN_LIMIT"}))
        ee_on = patch.object(type(gi.settings), "is_ee_enabled", property(lambda self: True))
        holder = w.Session()
        try:
            await holder.execute(text("SELECT pg_advisory_xact_lock(hashtext(:o))"), {"o": str(org_id)})
            with ee_on, patch("ee.plan_limits.check_member_invite_limit", full):
                task = asyncio.create_task(_invite(w, org_id, owner, kind="invited", existing_account_id=stranger))
                await _wait_blocked(w, "pg_advisory_xact_lock")
                await holder.execute(text("INSERT INTO org_members (id, org_id, user_id, role) VALUES (gen_random_uuid(), :o, :u, 'member')"), {"o": org_id, "u": stranger})
                await holder.commit()
                _plain, inv = await task
        finally:
            await holder.close()
        assert inv.seat_on_confirm is False and full.await_count == 0, "the person has a seat now: this invitation takes no place and the plan is not asked"
    finally:
        await _close(engine, w)
