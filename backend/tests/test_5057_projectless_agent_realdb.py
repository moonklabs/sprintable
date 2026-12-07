"""story 5057 — an agent that holds NO project (its setup never finished · its last project was deleted) is still a live `members` row that keeps its name, so it must be SEEN and SWITCHED OFF by the people who manage agents.

The list and the switch-off read the `team_members` view (agent × project rows): an agent with no project has no row there, so it was missing from the list and its DELETE was a 404 — while its name stayed taken
(«이미 있는 이름이에요»). Red when: the org-level agent list leaves such an agent out · it appears but not as «no project» (project_id null) · the owner / an admin cannot switch it off · switching it off leaves it active ·
a person with no right over agents can switch it off or sees it · an agent of ANOTHER organization shows or can be switched off · a project-less agent that is already off still shows as active.
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from tests.test_1994_backlink_api_realdb import _client_for, _setup_app_agent
from tests.test_4846_ac14_room_reads_realdb import _as
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _projectless_agent(Session, org_id, *, name=None, active=True):
    """a live agent row with NO profile · NO project access (no row in the team_members view)"""
    from app.models.member import Member

    mid = uuid.uuid4()
    async with Session() as s:
        s.add(Member(id=mid, org_id=org_id, type="agent", user_id=None, name=name or f"orphan-{mid.hex[:6]}", is_active=active))
        await s.commit()
    return mid


async def _active(Session, mid):
    async with Session() as s:
        return (await s.execute(text("SELECT is_active FROM members WHERE id = :m"), {"m": mid})).scalar_one()


def _rows(r):
    body = r.json()
    return body.get("data") if isinstance(body, dict) and "data" in body else body


async def test_the_org_level_agent_list_shows_a_projectless_agent_as_no_project():
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        r = await _as(Session, w, "org_owner", "GET", "/api/v2/team-members?type=agent")
        assert r.status_code == 200, r.text
        mine = [m for m in _rows(r) if m["id"] == str(orphan)]
        assert len(mine) == 1, [m["id"] for m in _rows(r)]  # shown ONCE (not per project — it has none)
        assert mine[0]["project_id"] is None and mine[0]["is_active"] is True and mine[0]["type"] == "agent", mine[0]
    finally:
        await engine.dispose()


async def test_the_owner_can_switch_a_projectless_agent_off_and_it_then_shows_as_off():
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        r = await _as(Session, w, "org_owner", "DELETE", f"/api/v2/team-members/{orphan}")
        assert r.status_code == 200, r.text  # (it was a 404)
        assert await _active(Session, orphan) is False
        r = await _as(Session, w, "org_owner", "GET", "/api/v2/team-members?type=agent&include_inactive=true")
        mine = [m for m in _rows(r) if m["id"] == str(orphan)]
        assert len(mine) == 1 and mine[0]["is_active"] is False and mine[0]["project_id"] is None, mine
        r = await _as(Session, w, "org_owner", "GET", "/api/v2/team-members?type=agent")
        assert all(m["id"] != str(orphan) for m in _rows(r))  # the ordinary list is the ACTIVE ones
    finally:
        await engine.dispose()


async def test_a_person_with_no_right_over_agents_neither_sees_it_switches_it_off_nor_changes_it():
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        r = await _as(Session, w, "participant", "DELETE", f"/api/v2/team-members/{orphan}")
        assert r.status_code in (403, 404), r.text
        assert await _active(Session, orphan) is True
        r = await _as(Session, w, "member_outside", "DELETE", f"/api/v2/team-members/{orphan}")
        assert r.status_code in (403, 404), r.text
        assert await _active(Session, orphan) is True
    finally:
        await engine.dispose()


async def test_an_agent_of_another_organization_is_neither_listed_nor_reachable():
    engine, Session, w = await _world()
    try:
        other_org = uuid.uuid4()
        async with Session() as s:
            await s.execute(text("INSERT INTO organizations (id, name, slug) VALUES (:i, 'other', :s)"), {"i": other_org, "s": f"o-{other_org.hex[:8]}"})
            await s.commit()
        foreign = await _projectless_agent(Session, other_org)
        r = await _as(Session, w, "org_owner", "GET", "/api/v2/team-members?type=agent&include_inactive=true")
        assert all(m["id"] != str(foreign) for m in _rows(r))
        r = await _as(Session, w, "org_owner", "DELETE", f"/api/v2/team-members/{foreign}")
        assert r.status_code == 404, r.text
        assert await _active(Session, foreign) is True
    finally:
        await engine.dispose()


async def _as_agent(Session, w, agent_id, method, path, json_body=None):
    """the request an AGENT'S KEY makes (the key's identity: this member of this organization)"""
    from app.main import app

    await _setup_app_agent(app, Session, agent_id, w.org)
    try:
        async with _client_for(app) as c:
            return await c.request(method, path, json=json_body)
    finally:
        app.dependency_overrides.clear()


async def test_an_agent_that_has_a_project_is_listed_exactly_as_before():
    engine, Session, w = await _world()
    try:
        r = await _as(Session, w, "org_owner", "GET", "/api/v2/team-members?type=agent")
        mine = [m for m in _rows(r) if m["id"] == str(w.g_p)]
        assert len(mine) == 1 and mine[0]["project_id"] is not None, mine  # one row · its project — the view's road is not touched
    finally:
        await engine.dispose()


async def test_its_creator_who_is_not_an_org_admin_cannot_touch_it_only_an_org_owner_or_admin_can():
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        async with Session() as s:  # made by the person `participant` (a plain member of P1 — not an org admin)
            await s.execute(text("UPDATE members SET owner_member_id = :o WHERE id = :m"), {"o": w.h_a, "m": orphan})
            await s.commit()
        r = await _as(Session, w, "participant", "DELETE", f"/api/v2/team-members/{orphan}")
        assert r.status_code == 403, r.text  # the creator passes only while they hold a seat in one of its projects — it has none
        assert await _active(Session, orphan) is True
        r = await _as(Session, w, "org_owner", "DELETE", f"/api/v2/team-members/{orphan}")
        assert r.status_code == 200, r.text
        assert await _active(Session, orphan) is False
    finally:
        await engine.dispose()


async def test_the_reserved_system_publisher_agent_is_still_refused():
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        async with Session() as s:
            await s.execute(text("UPDATE members SET runtime_type = 'system-publisher' WHERE id = :m"), {"m": orphan})
            await s.commit()
        r = await _as(Session, w, "org_owner", "DELETE", f"/api/v2/team-members/{orphan}")
        assert r.status_code == 409, r.text
        assert await _active(Session, orphan) is True
    finally:
        await engine.dispose()


async def test_switching_it_off_frees_its_name():
    from app.models.member import Member
    from app.services.desktop_setup import _unique_name

    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org, name="Claude Code 5057")
        conds = (Member.org_id == w.org, Member.type == "agent", Member.is_active.is_(True), Member.deleted_at.is_(None))
        async with Session() as s:
            assert await _unique_name(s, Member, *conds, base="Claude Code 5057", limit=60) == "Claude Code 5057 2"  # taken while it is on («이미 있는 이름이에요»)
        r = await _as(Session, w, "org_owner", "DELETE", f"/api/v2/team-members/{orphan}")
        assert r.status_code == 200, r.text
        async with Session() as s:
            assert await _unique_name(s, Member, *conds, base="Claude Code 5057", limit=60) == "Claude Code 5057"  # free again
    finally:
        await engine.dispose()


async def test_what_a_projectless_agents_key_reaches():
    """the door is open to key issue too (an org owner / admin may now issue and revoke its keys) — so what does such a key touch? A project's things: nothing. The organization's own lists: as any agent."""
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        r = await _as(Session, w, "org_owner", "POST", f"/api/v2/agents/{orphan}/api-keys", {"expires_at": None})
        assert r.status_code == 201, r.text  # an org owner issues it (it was a 404)
        story = await _story(Session, w.org, w.p1)
        for path in (f"/api/v2/stories/{story}", f"/api/v2/stories?project_id={w.p1}", f"/api/v2/projects/{w.p1}"):
            r = await _as_agent(Session, w, orphan, "GET", path)
            body = r.text
            assert r.status_code in (403, 404) or (r.status_code == 200 and str(story) not in body and "a story" not in body), (path, r.status_code, body[:160])
    finally:
        await engine.dispose()


async def _story(Session, org_id, project_id):
    from app.models.pm import Story

    async with Session() as s:
        row = Story(id=uuid.uuid4(), org_id=org_id, project_id=project_id, title="a story", status="backlog")
        s.add(row)
        await s.commit()
        return row.id


async def test_the_lists_own_switch_PATCH_is_active_works_for_a_projectless_agent_both_ways():
    """the web list turns an agent off / on with `PATCH /api/v2/team-members/{id} {is_active}` (not DELETE) — it must reach this agent too"""
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        r = await _as(Session, w, "participant", "PATCH", f"/api/v2/team-members/{orphan}", {"is_active": False})
        assert r.status_code in (403, 404), r.text  # no right over agents → no
        assert await _active(Session, orphan) is True
        r = await _as(Session, w, "org_owner", "PATCH", f"/api/v2/team-members/{orphan}", {"is_active": False})
        assert r.status_code == 200, r.text
        body = r.json().get("data") or r.json()
        assert body["id"] == str(orphan) and body["is_active"] is False and body["project_id"] is None, body
        assert await _active(Session, orphan) is False
        r = await _as(Session, w, "org_owner", "PATCH", f"/api/v2/team-members/{orphan}", {"is_active": True})
        assert r.status_code == 200 and (r.json().get("data") or r.json())["is_active"] is True, r.text
        assert await _active(Session, orphan) is True
    finally:
        await engine.dispose()


async def test_its_own_row_opens_for_an_org_owner_and_not_for_another_organization():
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        r = await _as(Session, w, "org_owner", "GET", f"/api/v2/team-members/{orphan}")
        assert r.status_code == 200, r.text
        body = r.json().get("data") or r.json()
        assert body["id"] == str(orphan) and body["project_id"] is None, body
        other_org = uuid.uuid4()
        async with Session() as s:
            await s.execute(text("INSERT INTO organizations (id, name, slug) VALUES (:i, 'other2', :s)"), {"i": other_org, "s": f"o-{other_org.hex[:8]}"})
            await s.commit()
        foreign = await _projectless_agent(Session, other_org)
        r = await _as(Session, w, "org_owner", "GET", f"/api/v2/team-members/{foreign}")
        assert r.status_code == 404, r.text
    finally:
        await engine.dispose()


async def test_a_retired_name_shell_and_a_person_without_a_project_are_never_listed_as_a_projectless_agent():
    """5055 leaves a retired agent as a bare name shell (`deleted_at` set · no project rows) — it must not come back as «an agent with no project»; a PERSON row with no project line is no agent at all"""
    from app.models.member import Member
    from datetime import datetime, timezone

    engine, Session, w = await _world()
    try:
        shell = uuid.uuid4(); person = uuid.uuid4()
        async with Session() as s:
            s.add(Member(id=shell, org_id=w.org, type="agent", name=f"shell-{shell.hex[:6]}", is_active=False, deleted_at=datetime.now(timezone.utc)))
            s.add(Member(id=person, org_id=w.org, type="human", name=f"person-{person.hex[:6]}", is_active=True))
            await s.commit()
        r = await _as(Session, w, "org_owner", "GET", "/api/v2/team-members?type=agent&include_inactive=true")
        ids = {m["id"] for m in _rows(r)}
        assert str(shell) not in ids and str(person) not in ids, ids
        r = await _as(Session, w, "org_owner", "DELETE", f"/api/v2/team-members/{shell}")
        assert r.status_code == 404, r.text  # a retired shell is not switched off again (it is already gone)
        r = await _as(Session, w, "org_owner", "PATCH", f"/api/v2/team-members/{shell}", {"is_active": True})
        assert r.status_code == 409, r.text  # (5055: a retired agent is never turned back on — unchanged)
    finally:
        await engine.dispose()


async def test_a_field_that_belongs_to_a_project_cannot_be_written_on_a_projectless_agent():
    """role · colour · manage-members · agent config / role live on the project's lines — this agent has none: refused (422), not dropped and never written against a NULL project"""
    engine, Session, w = await _world()
    try:
        orphan = await _projectless_agent(Session, w.org)
        for body in ({"role": "admin"}, {"color": "#ff0000"}, {"can_manage_members": True}, {"agent_role": "reviewer"}, {"agent_config": {"x": 1}}, {"name": "ok", "role": "admin"}):
            r = await _as(Session, w, "org_owner", "PATCH", f"/api/v2/team-members/{orphan}", body)
            assert r.status_code == 422, (body, r.status_code, r.text)
        async with Session() as s:
            assert (await s.execute(text("SELECT name FROM members WHERE id = :m"), {"m": orphan})).scalar_one().startswith("orphan-")  # nothing of the refused bodies was applied
        r = await _as(Session, w, "org_owner", "PATCH", f"/api/v2/team-members/{orphan}", {"name": "renamed"})
        assert r.status_code == 200, r.text  # its own member fields are fine
        assert (r.json().get("data") or r.json())["name"] == "renamed"
    finally:
        await engine.dispose()


async def test_projectless_means_exactly_no_line_in_the_team_members_view():
    """The projectless reads ask the agent's own profile / access rows, not the view (asked through the view, every organization's lines unfold on
    each call: 0.8–1.9 s on a 30,000-agent database). Red when the two answers part: for each shape of agent of this organization — a profile only ·
    a GRANTED access only (the view's third branch) · an access that is not granted only · nothing · both · off · retired — the projectless list (and
    the one-agent read) is exactly the agents the view has no line for."""
    from datetime import datetime, timezone

    from app.models.member import AgentProjectProfile, Member
    from app.models.project_access import ProjectAccess
    from app.repositories.team_member import TeamMemberRepository

    engine, Session, w = await _world()
    try:
        shape = {k: uuid.uuid4() for k in ("profile", "granted", "not_granted", "nothing", "both", "off_nothing", "retired")}
        async with Session() as s:
            for k, mid in shape.items():
                s.add(Member(id=mid, org_id=w.org, type="agent", name=f"{k}-{mid.hex[:6]}", is_active=k != "off_nothing",
                             deleted_at=datetime.now(timezone.utc) if k == "retired" else None))
            await s.flush()
            s.add(AgentProjectProfile(member_id=shape["profile"], project_id=w.p1))
            s.add(ProjectAccess(member_id=shape["granted"], project_id=w.p1, permission="granted"))
            s.add(ProjectAccess(member_id=shape["not_granted"], project_id=w.p1, permission="denied"))
            s.add(AgentProjectProfile(member_id=shape["both"], project_id=w.p1))
            s.add(ProjectAccess(member_id=shape["both"], project_id=w.p2, permission="granted"))
            await s.commit()
        async with Session() as s:
            oracle = set((await s.execute(text(
                "SELECT m.id FROM members m WHERE m.org_id = :o AND m.type = 'agent' AND m.deleted_at IS NULL"
                " AND NOT EXISTS (SELECT 1 FROM team_members tm WHERE tm.id = m.id)"), {"o": w.org})).scalars())
            repo = TeamMemberRepository(s, w.org)
            listed = {m.id for m in await repo.list_projectless_agents()}
            one_by_one = {mid for mid in shape.values() if await repo.get_projectless_agent(mid) is not None}
        assert {shape["not_granted"], shape["nothing"], shape["off_nothing"]} <= oracle  # (the shapes mean what they say)
        assert not {shape["profile"], shape["granted"], shape["both"], shape["retired"]} & oracle
        assert listed == oracle, listed ^ oracle
        assert one_by_one == oracle & set(shape.values())
    finally:
        await engine.dispose()
