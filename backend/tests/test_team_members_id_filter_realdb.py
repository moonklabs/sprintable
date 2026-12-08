"""GET /api/v2/team-members?id=<uuid>&id=<uuid> — only those members (real DB).

A chat room shows its participants' presence dots. It used to ask for the whole organization's agents (`?type=agent`): ~32 ms of backend
a call with 1,000 agents, on open and every 15 s per open room. With `id` it asks for its own participants only. Pinned here: the answer
is exactly the asked members (agents with a project, an agent with none, a person), `type` still applies, an unknown id is just absent,
and more than 200 ids is refused.

DB env (PARITY_TEST_DATABASE_URL or ALEMBIC_DATABASE_URL) missing → skip."""
from __future__ import annotations

import uuid

import pytest

from tests.test_e_2406_team_members_include_inactive_realdb import (  # same fixtures as the include_inactive real-DB test
    _REAL_DB_URL,
    _client_for,
    _dispose_global_engine_after_test,  # noqa: F401 — autouse fixture
    _session_factory,
    _setup_app,
    anyio_backend,  # noqa: F401 — fixture
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요")]


async def _seed(session) -> dict:
    from app.models.member import Member
    from app.models.organization import Organization
    from app.models.project import OrgMember, Project
    from app.models.project_access import ProjectAccess
    from app.models.user import User

    org = Organization(id=uuid.uuid4(), name="Org", slug=f"org-{uuid.uuid4().hex[:8]}")
    session.add(org)
    await session.commit()
    project = Project(id=uuid.uuid4(), org_id=org.id, name="Project")
    session.add(project)
    await session.commit()
    agents = [Member(id=uuid.uuid4(), org_id=org.id, type="agent", name=f"Agent {i}", is_active=True) for i in range(3)]
    projectless = Member(id=uuid.uuid4(), org_id=org.id, type="agent", name="No project", is_active=True)
    session.add_all([*agents, projectless])
    await session.commit()
    session.add_all([ProjectAccess(id=uuid.uuid4(), project_id=project.id, member_id=a.id, permission="granted", role="member") for a in agents])
    await session.commit()
    user_id = uuid.uuid4()
    session.add(User(id=user_id, email=f"human-{user_id.hex[:8]}@test.com", hashed_password="x"))
    await session.commit()
    om = OrgMember(id=uuid.uuid4(), org_id=org.id, user_id=user_id, role="owner")
    session.add(om)
    await session.commit()
    return {"org_id": org.id, "user_id": user_id, "human_id": om.id, "agents": [a.id for a in agents], "projectless": projectless.id}


async def _get(path: str, seeded: dict, Session):
    from app.main import app

    await _setup_app(app, Session, seeded["user_id"], seeded["org_id"])
    client = _client_for(app)
    try:
        return await client.get(path)
    finally:
        await client.aclose()
        app.dependency_overrides.clear()


def _q(*ids) -> str:
    return "&".join(f"id={i}" for i in ids)


@pytest.mark.anyio
async def test_only_the_asked_members_come_back_realdb():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            seeded = await _seed(s)
        a0, a1, a2 = seeded["agents"]

        whole = await _get("/api/v2/team-members?type=agent", seeded, Session)
        assert whole.status_code == 200, whole.text
        assert {m["id"] for m in whole.json()} == {str(a0), str(a1), str(a2), str(seeded["projectless"])}  # without id: as before

        two = await _get(f"/api/v2/team-members?type=agent&{_q(a0, seeded['projectless'])}", seeded, Session)
        assert two.status_code == 200, two.text
        assert {m["id"] for m in two.json()} == {str(a0), str(seeded["projectless"])}  # an agent with a project and one with none

        # a room has people too: without type, an asked person comes back with the asked agent, and nobody else
        mixed = await _get(f"/api/v2/team-members?{_q(a1, seeded['human_id'])}", seeded, Session)
        assert {m["id"] for m in mixed.json()} == {str(a1), str(seeded["human_id"])}

        # type still applies: an asked person is not an agent
        typed = await _get(f"/api/v2/team-members?type=agent&{_q(a2, seeded['human_id'])}", seeded, Session)
        assert {m["id"] for m in typed.json()} == {str(a2)}

        # an id that is not a member of this organization is simply absent
        unknown = await _get(f"/api/v2/team-members?type=agent&{_q(uuid.uuid4())}", seeded, Session)
        assert unknown.status_code == 200 and unknown.json() == []
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_more_than_200_ids_is_refused_realdb():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            seeded = await _seed(s)
        r = await _get(f"/api/v2/team-members?type=agent&{_q(*(uuid.uuid4() for _ in range(201)))}", seeded, Session)
        assert r.status_code == 422, r.text
    finally:
        await engine.dispose()
