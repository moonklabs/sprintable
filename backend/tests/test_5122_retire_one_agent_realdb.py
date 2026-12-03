"""story 5122 — a person deletes ONE agent they switched off (`POST /api/v2/agent-retire/{agent_id}`): the same name shell and the same stripped rows as the batch of 5055 ③, no N-day window,
gone from every agent list, the records still read. Real database, the real road."""
from __future__ import annotations

import uuid

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _act_as,
    _client_for,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _seed,
    _session_factory,
    anyio_backend,  # noqa: F401
)
from tests.test_5055_retire_inactive_agents_realdb import _agent, _count

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


async def _retire(app, Session, d, who, agent_id, body=None, **act):
    await _act_as(app, Session, who, d["org_id"], **act)
    async with _client_for(app) as c:
        return await c.post(f"/api/v2/agent-retire/{agent_id}", json=body if body is not None else {})


async def _agent_ids_in_list(app, Session, d, who):
    await _act_as(app, Session, who, d["org_id"])
    async with _client_for(app) as c:
        r = await c.get("/api/v2/team-members", params={"type": "agent", "include_inactive": "true"})
    assert r.status_code == 200, r.text
    return {x["id"] for x in r.json()}


async def _open_story(Session, d, agent_id, *, status="in-progress", via_join=False, title="a story"):
    from app.models.pm import Story
    from app.models.story_assignee import StoryAssignee

    sid = uuid.uuid4()
    async with Session() as s:
        s.add(Story(id=sid, org_id=d["org_id"], project_id=d["project_id"], title=title, status=status, assignee_id=None if via_join else agent_id))
        await s.commit()
        if via_join:
            s.add(StoryAssignee(story_id=sid, member_id=agent_id, org_id=d["org_id"]))
            await s.commit()
    return sid


@pytest.mark.anyio
async def test_a_person_deletes_one_switched_off_agent_now_the_plan_first_then_the_run():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        # switched off JUST NOW (days_off=0 — the batch would not touch it for 14 days) with a LIVE key, a run, a profile, a room and a message
        gone, room = await _agent(Session, d, "Agent To Delete", days_off=0, live_key=True)
        other, _ = await _agent(Session, d, "Another Switched-Off Agent", days_off=0)
        s_open = await _open_story(Session, d, gone)                       # open, assigned the plain way
        s_join = await _open_story(Session, d, gone, via_join=True, status="in-review")   # open, assigned through the join table
        s_done = await _open_story(Session, d, gone, status="done")        # done: not counted
        s_other = await _open_story(Session, d, other)                     # somebody else's: not counted
        assert gone in await _all_ids(app, Session, d), "setup: the switched-off agent is listed (include_inactive)"

        plan = await _retire(app, Session, d, d["admin_user"], gone, {"dry_run": True})
        assert plan.status_code == 200, plan.text
        p = plan.json()
        assert p["dry_run"] is True and p["agents"] == 1 and p["refused"] is None and p["agent_id"] == str(gone), p
        assert p["open_stories"] == 2, "the open stories the dialog tells: the plain assignment + the join-table one (not the done one, not another agent's)"
        assert p["rows"]["agent_api_keys"] == 1 and p["rows"]["project_access"] == 1 and p["rows"]["agent_project_profiles"] == 1, p["rows"]
        assert await _count(Session, "SELECT count(*) FROM members WHERE id = :m AND deleted_at IS NULL", m=gone) == 1, "a plan changes nothing"
        assert await _count(Session, "SELECT count(*) FROM agent_api_keys WHERE team_member_id = :m", m=gone) == 1
        assert await _count(Session, "SELECT count(*) FROM deletion_audit_logs WHERE org_id = :o AND entity_type = 'agent_retire'", o=d["org_id"]) == 0

        run = await _retire(app, Session, d, d["admin_user"], gone, {})
        assert run.status_code == 200 and run.json()["dry_run"] is False and run.json()["agents"] == 1, run.text
        # the name shell: the live surface is gone — the live key too — the row and its records stay
        assert await _count(Session, "SELECT count(*) FROM members WHERE id = :m AND deleted_at IS NOT NULL AND handle IS NULL AND avatar_url IS NULL AND is_active = false", m=gone) == 1
        for table, col in (("project_access", "member_id"), ("agent_project_profiles", "member_id"), ("agent_api_keys", "team_member_id")):
            assert await _count(Session, f"SELECT count(*) FROM {table} WHERE {col} = :m", m=gone) == 0, table  # noqa: S608
        assert await _count(Session, "SELECT count(*) FROM agent_api_keys WHERE team_member_id = :m OR member_id = :m", m=gone) == 0, "no key left — the live one included"
        assert await _count(Session, "SELECT count(*) FROM agent_runs WHERE agent_id = :m", m=gone) == 1, "the run record stays"
        # the records are not touched: the open stories are still HIS (the dialog said so) and the message still names him
        assert await _count(Session, "SELECT count(*) FROM stories WHERE id = :s AND assignee_id = :m", s=s_open, m=gone) == 1
        assert await _count(Session, "SELECT count(*) FROM story_assignees WHERE story_id = :s AND member_id = :m", s=s_join, m=gone) == 1
        assert await _count(Session, "SELECT count(*) FROM stories WHERE id = :s AND status = 'done'", s=s_done) == 1
        assert await _count(Session, "SELECT count(*) FROM stories WHERE id = :s AND assignee_id = :m", s=s_other, m=other) == 1
        await _act_as(app, Session, d["admin_user"], d["org_id"])
        async with _client_for(app) as c:
            msgs = await c.get(f"/api/v2/conversations/{room}/messages")
        assert msgs.status_code == 200 and "hello from Agent To Delete" in msgs.text, msgs.text[:300]
        # one audit line, saying it was one agent
        assert await _count(Session, "SELECT count(*) FROM deletion_audit_logs WHERE org_id = :o AND entity_type = 'agent_retire' AND entity_id = :a AND note LIKE '%\"single\": true%'", o=d["org_id"], a=gone) == 1
        # gone from the list — even asked with include_inactive — while the other switched-off agent is still there (it can be turned on again or deleted)
        ids = await _agent_ids_in_list(app, Session, d, d["admin_user"])
        assert str(gone) not in ids and str(other) in ids, ids
        # …and it is not turned on again (the batch's rule, 409), nor deleted twice
        await _act_as(app, Session, d["admin_user"], d["org_id"])
        async with _client_for(app) as c:
            back = await c.patch(f"/api/v2/team-members/{gone}", json={"is_active": True})
        assert back.status_code in (404, 409), back.text
        again = await _retire(app, Session, d, d["admin_user"], gone)
        assert again.status_code in (404, 409), again.text
        assert await _count(Session, "SELECT count(*) FROM deletion_audit_logs WHERE org_id = :o AND entity_type = 'agent_retire'", o=d["org_id"]) == 1, "a refused second call writes nothing"
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


async def _all_ids(app, Session, d):
    return {uuid.UUID(i) for i in await _agent_ids_in_list(app, Session, d, d["admin_user"])}


@pytest.mark.anyio
async def test_an_active_agent_is_not_deleted_a_stranger_cannot_a_key_cannot_and_nothing_changes():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
            other_org = await _seed(s)
        off, _ = await _agent(Session, d, "Switched Off", days_off=0)
        foreign, _ = await _agent(Session, other_org, "Foreign Agent", days_off=0)
        # an agent that is ON (the seed's own agent): «switch it off first»
        active = d["agent_id"]
        r = await _retire(app, Session, d, d["admin_user"], active)
        assert r.status_code == 409 and r.json()["error"]["code"] == "AGENT_RETIRE_STILL_ACTIVE", r.text
        dry = await _retire(app, Session, d, d["admin_user"], active, {"dry_run": True})
        assert dry.status_code == 409 and dry.json()["error"]["code"] == "AGENT_RETIRE_STILL_ACTIVE", dry.text
        # a plain member (neither its creator nor an admin) — the rule of switching it off
        plain = await _retire(app, Session, d, d["member_user"], off)
        assert plain.status_code == 403, plain.text
        # a key — an agent's own or a person's — is refused: a person's session is required
        agent_key = await _retire(app, Session, d, d["agent_id"], off, api_key=True)
        assert agent_key.status_code == 403 and agent_key.json()["error"]["code"] == "AGENT_RETIRE_PERSON_SESSION_REQUIRED", agent_key.text
        personal = await _retire(app, Session, d, d["admin_user"], off, human_key=True)
        assert personal.status_code == 403 and personal.json()["error"]["code"] == "AGENT_RETIRE_PERSON_SESSION_REQUIRED", personal.text
        # another organisation's agent is not found for this one
        stranger = await _retire(app, Session, d, d["admin_user"], foreign)
        assert stranger.status_code == 404, stranger.text
        # nobody was retired by any refused call, and the audit is empty
        assert await _count(Session, "SELECT count(*) FROM members WHERE deleted_at IS NOT NULL AND org_id = ANY(CAST(:o AS uuid[]))", o=[str(d["org_id"]), str(other_org["org_id"])]) == 0
        assert await _count(Session, "SELECT count(*) FROM agent_api_keys WHERE team_member_id = :m", m=off) == 1
        assert await _count(Session, "SELECT count(*) FROM deletion_audit_logs WHERE entity_type = 'agent_retire' AND org_id = ANY(CAST(:o AS uuid[]))", o=[str(d["org_id"]), str(other_org["org_id"])]) == 0
        # and the person who may, may: the same admin, the switched-off one
        ok = await _retire(app, Session, d, d["admin_user"], off)
        assert ok.status_code == 200 and ok.json()["agents"] == 1, ok.text
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
async def test_the_servers_own_publisher_is_not_deleted_by_this_road():
    from sqlalchemy import text

    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        pub, _ = await _agent(Session, d, "System Publisher", days_off=0)
        async with Session() as s:
            await s.execute(text("UPDATE members SET runtime_type = 'system-publisher' WHERE id = :m"), {"m": pub})
            await s.commit()
        r = await _retire(app, Session, d, d["admin_user"], pub)
        assert r.status_code == 409, r.text
        assert await _count(Session, "SELECT count(*) FROM members WHERE id = :m AND deleted_at IS NULL", m=pub) == 1
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()
