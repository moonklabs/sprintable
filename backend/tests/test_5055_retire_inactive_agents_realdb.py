"""story 5055 ③ — retiring the agents that were switched off long ago: the live surface goes, the name shell stays and the records still read its name. Real database, the real road."""
from __future__ import annotations

import uuid

import pytest

from tests.test_5041_agent_action_realdb import (  # the same seed and «who makes the next call» as the approval-flow tests
    _REAL_DB_URL,
    _act_as,
    _client_for,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _seed,
    _session_factory,
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


async def _count(Session, sql, **params):
    from sqlalchemy import text

    async with Session() as s:
        return (await s.execute(text(sql), params)).scalar_one()


async def _agent(Session, d, name, *, days_off, live_key=False, key_age_days=None):
    """an agent switched off `days_off` days ago (0 = just now) with the rows a live agent holds: access · profile · a key (revoked, or live; made `key_age_days` days ago — by default well before it was switched off, as a
    real key is) · a run · a message"""
    from sqlalchemy import text

    from app.models.agent_run import AgentRun
    from app.models.api_key import ApiKey
    from app.models.conversation import Conversation, ConversationMessage
    from app.models.member import AgentProjectProfile, Member
    from app.models.project_access import ProjectAccess

    mid = uuid.uuid4()
    async with Session() as s:
        s.add(Member(id=mid, org_id=d["org_id"], type="agent", name=name, is_active=False, owner_member_id=d["admin_om"], handle=f"h-{mid.hex[:8]}", avatar_url="https://example.test/a.png"))
        await s.commit()
        s.add_all([
            ProjectAccess(id=uuid.uuid4(), project_id=d["project_id"], member_id=mid, permission="granted", role="member"),
            AgentProjectProfile(member_id=mid, project_id=d["project_id"]),
            ApiKey(id=uuid.uuid4(), team_member_id=mid, member_id=mid, key_prefix="sk_test_", key_hash=uuid.uuid4().hex, revoked_at=None if live_key else __import__("datetime").datetime.now(__import__("datetime").timezone.utc)),
            AgentRun(id=uuid.uuid4(), org_id=d["org_id"], project_id=d["project_id"], agent_id=mid),
        ])
        conv = Conversation(id=uuid.uuid4(), org_id=d["org_id"], project_id=d["project_id"], type="group", title=f"room of {name}")
        s.add(conv)
        await s.commit()
        s.add(ConversationMessage(id=uuid.uuid4(), conversation_id=conv.id, sender_id=mid, content=f"hello from {name}"))
        await s.commit()
        # when it was switched off (`updated_at` is what a re-activation renews)
        await s.execute(text("UPDATE members SET updated_at = now() - make_interval(days => :n) WHERE id = :m"), {"n": days_off, "m": mid})
        await s.execute(text("UPDATE agent_api_keys SET created_at = now() - make_interval(days => :n) WHERE team_member_id = :m"), {"n": days_off + 60 if key_age_days is None else key_age_days, "m": mid})
        await s.commit()
    return mid, conv.id


async def _post(app, Session, d, who, body, **act):
    await _act_as(app, Session, who, d["org_id"], **act)
    async with _client_for(app) as c:
        return await c.post("/api/v2/agent-retire", json=body)


@pytest.mark.anyio
async def test_a_dry_run_changes_nothing_and_a_run_retires_only_the_old_switched_off_agents_keeping_the_name_and_the_records():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
            other = await _seed(s)   # another organisation, with an old switched-off agent of its own
        old1, room1 = await _agent(Session, d, "Old Agent One", days_off=30)
        old2, _ = await _agent(Session, d, "Old Agent Two", days_off=40)
        recent, _ = await _agent(Session, d, "Recent Agent", days_off=1)
        # switched off 30 days ago and its key still LIVE (what «delete» leaves: the key stays — story 4739): it is reached, and its key goes with it
        live_key, _ = await _agent(Session, d, "Switched-off long ago with a live key", days_off=30, live_key=True)
        # a key MADE two days ago stops the retirement even though the agent has been off for 30 days: someone is working on it
        fresh_key, _ = await _agent(Session, d, "Off long ago but with a new key", days_off=30, live_key=True, key_age_days=2)
        # a key that is neither revoked nor used up but PAST its expiry is not live: that agent qualifies too, and the key row goes with it
        expired, _ = await _agent(Session, d, "Old Agent With An Expired Key", days_off=35, live_key=True)
        from sqlalchemy import text as _text

        async with Session() as s:
            await s.execute(_text("UPDATE agent_api_keys SET expires_at = now() - interval '1 day' WHERE team_member_id = :m"), {"m": expired})
            await s.commit()
        foreign, _ = await _agent(Session, other, "Other Org Old Agent", days_off=30)
        members_before = await _count(Session, "SELECT count(*) FROM members WHERE org_id = :o", o=d["org_id"])

        # the plan: asked by default, changes nothing
        plan = await _post(app, Session, d, d["admin_user"], {})
        assert plan.status_code == 200, plan.text
        p = plan.json()
        assert p["dry_run"] is True and p["agents"] == 4 and p["remaining"] == 0, p
        assert p["rows"]["project_access"] == 4 and p["rows"]["agent_project_profiles"] == 4 and p["rows"]["agent_api_keys"] == 4, p["rows"]
        # why the rest is not reached: 6 switched off in this organisation (the other organisation's is not counted) = 1 changed inside the window + 1 older with a key MADE inside it + the 4 the run reaches, 1 of which holds a live key
        # (the expired key is not live; before 11-30 a live key stopped the retirement, so «reached − reached_with_live_key» = 3 is what the old rule reached)
        assert p["inactive"] == {"total": 6, "too_recent": 1, "recent_key": 1, "reached": 4, "reached_with_live_key": 1}, p["inactive"]
        assert await _count(Session, "SELECT count(*) FROM members WHERE org_id = :o AND deleted_at IS NOT NULL", o=d["org_id"]) == 0
        assert await _count(Session, "SELECT count(*) FROM agent_project_profiles WHERE member_id = ANY(CAST(:i AS uuid[]))", i=[str(old1), str(old2), str(expired), str(live_key)]) == 4

        # a batch of one: the rest is `remaining`
        first = await _post(app, Session, d, d["admin_user"], {"dry_run": False, "limit": 1})
        assert first.status_code == 200 and first.json()["agents"] == 1 and first.json()["remaining"] == 3, first.text
        second = await _post(app, Session, d, d["admin_user"], {"dry_run": False})
        s2 = second.json()
        assert second.status_code == 200 and s2["agents"] == 3 and s2["remaining"] == 0 and s2["dry_run"] is False, second.text

        # the old agents: a name shell — the live surface is gone, the row and its records stay
        for mid in (old1, old2, expired, live_key):
            assert await _count(Session, "SELECT count(*) FROM members WHERE id = :m AND deleted_at IS NOT NULL AND handle IS NULL AND avatar_url IS NULL AND is_active = false", m=mid) == 1
            for table, col in (("project_access", "member_id"), ("agent_project_profiles", "member_id"), ("agent_api_keys", "team_member_id")):
                assert await _count(Session, f"SELECT count(*) FROM {table} WHERE {col} = :m", m=mid) == 0, (table, mid)  # noqa: S608
            assert await _count(Session, "SELECT count(*) FROM agent_runs WHERE agent_id = :m", m=mid) == 1, "the run record stays"
            # condition 1 (PO 11-30): no key of a retired agent is left — live ones included (a retired agent cannot be turned on again; a live key left behind would be a useless one)
            assert await _count(Session, "SELECT count(*) FROM agent_api_keys WHERE team_member_id = :m OR member_id = :m", m=mid) == 0, ("a key is left", mid)
        assert await _count(Session, "SELECT count(*) FROM members WHERE org_id = :o", o=d["org_id"]) == members_before, "the member rows stay (name shells)"
        # everyone else is untouched: the recent one, the one with a key made inside the window, the other organisation's, the people
        for mid in (recent, fresh_key, foreign):
            assert await _count(Session, "SELECT count(*) FROM members WHERE id = :m AND deleted_at IS NULL AND handle IS NOT NULL", m=mid) == 1, mid
            assert await _count(Session, "SELECT count(*) FROM agent_project_profiles WHERE member_id = :m", m=mid) == 1, mid
        assert await _count(Session, "SELECT count(*) FROM agent_api_keys WHERE team_member_id = :m AND revoked_at IS NULL", m=fresh_key) == 1, "a key made inside the window stops the retirement"

        # one audit line per run that did something
        assert await _count(Session, "SELECT count(*) FROM deletion_audit_logs WHERE org_id = :o AND entity_type = 'agent_retire'", o=d["org_id"]) == 2

        # the records still READ the name: the id → member lookup and a room's messages
        from app.services.member_resolver import lookup_members_by_ids

        async with Session() as s:
            got = await lookup_members_by_ids({old1}, s, org_id=d["org_id"])
        assert got[old1].name == "Old Agent One (지운 에이전트)" and got[old1].retired is True and got[old1].type == "agent" and got[old1].resolved is not False, got[old1]   # story 5122: a deleted agent is read as «name (지운 에이전트)» wherever a name is read
        # …but only for the organisation it belongs to: another organisation asking with its own id gets no name (the old lookup never answered for a retired agent at all)
        async with Session() as s:
            foreign_read = await lookup_members_by_ids({old1}, s, org_id=other["org_id"])
        assert foreign_read[old1].resolved is False and foreign_read[old1].name is None, foreign_read[old1]
        await _act_as(app, Session, d["admin_user"], d["org_id"])
        async with _client_for(app) as c:
            msgs = await c.get(f"/api/v2/conversations/{room1}/messages")
        assert msgs.status_code == 200 and "Old Agent One" in msgs.text and "hello from Old Agent One" in msgs.text, msgs.text[:400]
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
async def test_only_an_owner_or_admin_person_may_retire_and_a_retired_agent_is_not_turned_back_on():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        old, _ = await _agent(Session, d, "Old Agent", days_off=30)
        recent, _ = await _agent(Session, d, "Recent Agent", days_off=1)
        agent_key = await _post(app, Session, d, d["agent_id"], {"dry_run": False}, api_key=True)
        assert agent_key.status_code == 403 and agent_key.json()["error"]["code"] == "AGENT_RETIRE_PERSON_SESSION_REQUIRED", agent_key.text
        personal = await _post(app, Session, d, d["admin_user"], {"dry_run": False}, human_key=True)
        assert personal.status_code == 403 and personal.json()["error"]["code"] == "AGENT_RETIRE_PERSON_SESSION_REQUIRED", personal.text
        plain = await _post(app, Session, d, d["member_user"], {"dry_run": False})
        assert plain.status_code == 403 and plain.json()["error"]["code"] == "AGENT_RETIRE_ADMIN_REQUIRED", plain.text
        assert await _count(Session, "SELECT count(*) FROM members WHERE org_id = :o AND deleted_at IS NOT NULL", o=d["org_id"]) == 0, "nobody was retired by a refused call"
        assert (await _post(app, Session, d, d["admin_user"], {"dry_run": False, "limit": 5})).json()["agents"] == 1

        await _act_as(app, Session, d["admin_user"], d["org_id"])
        async with _client_for(app) as c:
            turn_on = await c.patch(f"/api/v2/team-members/{old}", json={"is_active": True})
            control = await c.patch(f"/api/v2/team-members/{recent}", json={"is_active": True})
        assert turn_on.status_code == 409 and turn_on.json()["error"]["code"] == "AGENT_RETIRED", turn_on.text
        assert "정리돼서" in turn_on.text or "retired" in turn_on.text, "the words are the catalog's, for someone seeing them the first time"
        assert control.status_code == 200, control.text   # an agent that is only switched off can still be turned back on
        assert await _count(Session, "SELECT count(*) FROM members WHERE id = :m AND is_active = false", m=old) == 1
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
async def test_the_story_4739_boundary_an_agent_switched_off_inside_the_window_comes_back_with_its_key_one_off_for_long_is_retired_and_cannot(monkeypatch):
    """PO 11-30 (B): «switch off» leaves the keys live on purpose (story 4739: it comes back with the SAME key). The N-day window is the time to come back: inside it the agent is not a candidate and a re-activation brings
    the same key back; past it the agent is retired with all its keys and a re-activation is refused (409). The key is read by the real `_resolve_api_key` on the real database (HTTP side of the same contract: test_4739_auth_reason_realdb)."""
    from unittest.mock import AsyncMock

    from fastapi import HTTPException
    from sqlalchemy import text

    from app.core.security import hash_token
    from app.dependencies import auth as auth_mod
    from app.main import app

    for name in ("_persist_first_auth_seen", "_touch_api_key_last_used"):   # side effects that are not what this test watches
        monkeypatch.setattr(auth_mod, name, AsyncMock())
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)

        async def key_for(mid, plain):
            async with Session() as s:
                await s.execute(text("UPDATE agent_api_keys SET key_hash = :h WHERE team_member_id = :m"), {"h": hash_token(plain), "m": mid})
                await s.commit()

        async def call(plain):
            async with Session() as s:
                try:
                    ctx = await auth_mod._resolve_api_key(plain, s)
                    return 200, ctx
                except HTTPException as e:
                    return e.status_code, e.headers.get(auth_mod.AUTH_REASON_HEADER)

        fresh, _ = await _agent(Session, d, "Just Switched Off", days_off=1, live_key=True)      # inside the window, key live
        stale, _ = await _agent(Session, d, "Off For Long", days_off=30, live_key=True)          # past the window, key live
        await key_for(fresh, "sk_live_boundary_fresh_0001")
        await key_for(stale, "sk_live_boundary_stale_0001")

        # both are off, and a live key does not open the door of an agent that is off: 401 agent_inactive
        assert await call("sk_live_boundary_fresh_0001") == (401, "agent_inactive")
        assert await call("sk_live_boundary_stale_0001") == (401, "agent_inactive")

        # the plan: the one switched off inside the window is not a candidate, the one off for long is (with its live key)
        plan = (await _post(app, Session, d, d["admin_user"], {})).json()
        assert plan["agents"] == 1 and plan["inactive"]["too_recent"] == 1 and plan["inactive"]["reached"] == 1 and plan["inactive"]["reached_with_live_key"] == 1, plan
        assert (await _post(app, Session, d, d["admin_user"], {"dry_run": False})).json()["agents"] == 1

        # inside the window: turned on again → the SAME key opens the door again
        await _act_as(app, Session, d["admin_user"], d["org_id"])
        async with _client_for(app) as c:
            assert (await c.patch(f"/api/v2/team-members/{fresh}", json={"is_active": True})).status_code == 200
            # past the window: retired — turning it on is refused, and its keys are gone (no live key of a retired agent is left)
            refused = await c.patch(f"/api/v2/team-members/{stale}", json={"is_active": True})
        assert refused.status_code == 409 and refused.json()["error"]["code"] == "AGENT_RETIRED", refused.text
        code, ctx = await call("sk_live_boundary_fresh_0001")
        assert code == 200 and str(ctx.user_id) == str(fresh), (code, ctx)
        assert await call("sk_live_boundary_stale_0001") == (401, "key_revoked")
        assert await _count(Session, "SELECT count(*) FROM agent_api_keys WHERE team_member_id = :m", m=stale) == 0
        assert await _count(Session, "SELECT count(*) FROM agent_api_keys WHERE team_member_id = :m AND revoked_at IS NULL", m=fresh) == 1
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
async def test_every_table_that_points_at_an_agent_in_the_migrated_schema_has_a_decision_and_every_statement_runs():
    from sqlalchemy import text

    from app.services import agent_retire as ar

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            cols = {(r[0], r[1]) for r in (await s.execute(text("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'"))).all()}
            views = {r[0] for r in (await s.execute(text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type <> 'BASE TABLE'"))).all()}
            fk_tables = {r[0] for r in (await s.execute(text(
                """SELECT tc.table_name FROM information_schema.table_constraints tc
                   JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema
                   JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.unique_constraint_name
                   WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public' AND ccu.table_name = 'members'"""))).all()}
        agent_cols = {"agent_id", "agent_member_id", "team_member_id"}
        domain = ({t for t, c in cols if c in agent_cols} | fk_tables) - views
        assert domain - set(ar.AGENT_TABLE_POLICY) == set(), f"no retirement decision for: {sorted(domain - set(ar.AGENT_TABLE_POLICY))}"
        assert set(ar.AGENT_TABLE_POLICY) - domain == set(), f"a decision for a table that no longer points at an agent: {sorted(set(ar.AGENT_TABLE_POLICY) - domain)}"
        for table, columns in ar._STRIP_COLUMNS.items():   # every strip statement names real columns
            for c in columns:
                assert (table, c) in cols, f"{table}.{c} does not exist"
    finally:
        await engine.dispose()
