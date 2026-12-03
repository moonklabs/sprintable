"""story 5100 (today-mine) — the answers that list a member's work say WHOSE it is: `for_member` {id · name · type} on GET /api/v2/dashboard and GET /api/v2/session-context. Real DB, through the app.
The dev probe (12-03): 6 of 10 bare Claude runs asked «what did I do today?» by a PERSON read `my_stories: []` (the agent's own dashboard) as «nothing assigned to you». The field is a fact beside the old keys (nothing removed)."""
from __future__ import annotations

import uuid
from contextlib import asynccontextmanager

import pytest

from tests.test_1994_backlink_api_realdb import _make_agent_member
from tests.test_2288_command_center_gate_type_waiting_realdb import _make_member
from tests.test_e_security_sec_s8_g_cross_project_access_realdb import _session_factory


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


async def _seed(s) -> dict:
    from app.models.organization import Organization
    from app.models.pm import Story
    from app.models.project import Project

    org = Organization(id=uuid.uuid4(), name="Org", slug=f"org-{uuid.uuid4().hex[:8]}")
    s.add(org)
    await s.commit()
    pa = Project(id=uuid.uuid4(), org_id=org.id, name="A")
    s.add(pa)
    await s.commit()
    human, user = await _make_member(s, org.id, pa.id)
    agent = await _make_agent_member(s, org.id, pa.id)
    s.add_all([
        Story(id=uuid.uuid4(), org_id=org.id, project_id=pa.id, title="HUMAN-HOLDS", assignee_id=human),
        Story(id=uuid.uuid4(), org_id=org.id, project_id=pa.id, title="AGENT-HOLDS", assignee_id=agent),
    ])
    await s.commit()
    return {"org": org.id, "pa": pa.id, "user": user, "human": human, "agent": agent}


@asynccontextmanager
async def _world():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            seeded = await _seed(s)
        yield Session, seeded
    finally:
        await engine.dispose()


async def _call(Session, seeded, path):
    from httpx import ASGITransport, AsyncClient

    from app.dependencies.auth import AuthContext, get_current_user
    from app.main import app
    from tests.conftest import override_db_and_read

    async def _db():
        async with Session() as s:
            yield s

    async def _auth():
        return AuthContext(
            user_id=str(seeded["user"]), email="h@test",
            claims={"app_metadata": {"org_id": str(seeded["org"]), "project_id": str(seeded["pa"])}},
        )

    override_db_and_read(app, _db)
    app.dependency_overrides[get_current_user] = _auth
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            return await c.get(path)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("route", ["/api/v2/dashboard", "/api/v2/session-context"])
async def test_a_humans_work_says_it_is_a_humans(route):
    async with _world() as (Session, seeded):
        resp = await _call(Session, seeded, f"{route}?member_id={seeded['human']}")
        assert resp.status_code == 200, resp.text[:400]
        body = resp.json()
        assert body["for_member"] == {"id": str(seeded["human"]), "name": "Human", "type": "human"}
        assert [x["title"] for x in body["my_stories"]] == ["HUMAN-HOLDS"]  # the old keys are as they were


@pytest.mark.parametrize("route", ["/api/v2/dashboard", "/api/v2/session-context"])
async def test_an_agents_work_says_it_is_an_agents(route):
    async with _world() as (Session, seeded):
        resp = await _call(Session, seeded, f"{route}?member_id={seeded['agent']}")
        assert resp.status_code == 200, resp.text[:400]
        body = resp.json()
        assert body["for_member"]["id"] == str(seeded["agent"])
        assert body["for_member"]["type"] == "agent"
        assert body["for_member"]["name"].startswith("agent-")
        assert [x["title"] for x in body["my_stories"]] == ["AGENT-HOLDS"]


async def test_the_identity_lookup_has_its_own_org_and_active_rule():
    """`get_my_work` rejects these first on the routes, so the routes alone would pass even if the lookup's own predicate were loosened — call it directly"""
    from sqlalchemy import update

    from app.models.member import Member
    from app.models.organization import Organization
    from app.models.project import Project
    from app.services.dashboard_core import MemberNotFoundError, get_member_identity

    async with _world() as (Session, seeded):
        async with Session() as s:
            other_org = Organization(id=uuid.uuid4(), name="Other", slug=f"org-{uuid.uuid4().hex[:8]}")
            s.add(other_org)
            await s.commit()
            other_proj = Project(id=uuid.uuid4(), org_id=other_org.id, name="B")
            s.add(other_proj)
            await s.commit()
            foreign, _u = await _make_member(s, other_org.id, other_proj.id)
            inactive = await _make_agent_member(s, seeded["org"], seeded["pa"])
            await s.execute(update(Member).where(Member.id == inactive).values(is_active=False))
            await s.commit()
        async with Session() as s:
            ok = await get_member_identity(s, org_id=seeded["org"], member_id=seeded["human"])
            assert (ok.id, ok.name, ok.type) == (seeded["human"], "Human", "human")
            for who, why in ((foreign, "a member of another organization"), (inactive, "an inactive member")):
                with pytest.raises(MemberNotFoundError):
                    await get_member_identity(s, org_id=seeded["org"], member_id=who)


@pytest.mark.parametrize("route", ["/api/v2/dashboard", "/api/v2/session-context"])
async def test_a_member_that_is_not_in_the_org_is_still_a_404_not_a_made_up_name(route):
    async with _world() as (Session, seeded):
        resp = await _call(Session, seeded, f"{route}?member_id={uuid.uuid4()}")
        assert resp.status_code == 404, resp.text[:300]
        assert "for_member" not in resp.text
