"""GET /api/v2/team-members/agent-count — the number on the chat list's «에이전트 N» button (real DB).

The chat list used to read the whole organization's agent list on every open only to show that number (1,000 agents: 21–26 ms of backend);
the list is now read when the window opens. The number and the list must never disagree (story 5161), so this pins the count against the
list the window reads (`?type=agent&include_inactive=true`) under the window's own rule: switched-on agents, not the server's own
publisher. Covered: an agent in two projects (two view lines) counts once, an agent with no project counts, switched-off agents do not,
the publisher does not, another organization's agents do not.

DB env (PARITY_TEST_DATABASE_URL or ALEMBIC_DATABASE_URL) missing → skip."""
from __future__ import annotations

import uuid

import pytest

from tests.test_e_2406_team_members_include_inactive_realdb import (  # same fixtures as the include_inactive real-DB test
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401 — autouse fixture
    _session_factory,
    anyio_backend,  # noqa: F401 — fixture
)
from tests.test_team_members_id_filter_realdb import _get

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요")]


async def _org_with_agents(session, *, with_user: bool) -> dict:
    from app.models.member import Member
    from app.models.organization import Organization
    from app.models.project import OrgMember, Project
    from app.models.project_access import ProjectAccess
    from app.models.user import User

    org = Organization(id=uuid.uuid4(), name="Org", slug=f"org-{uuid.uuid4().hex[:8]}")
    session.add(org)
    await session.commit()
    p1, p2 = Project(id=uuid.uuid4(), org_id=org.id, name="P1"), Project(id=uuid.uuid4(), org_id=org.id, name="P2")
    session.add_all([p1, p2])
    await session.commit()

    def agent(name: str, active: bool = True, runtime: str | None = None) -> Member:
        return Member(id=uuid.uuid4(), org_id=org.id, type="agent", name=name, is_active=active, runtime_type=runtime)

    on1, on2, two_projects = agent("on 1"), agent("on 2"), agent("in two projects")
    off_in_project = agent("off", active=False)
    projectless_on, projectless_off = agent("no project, on"), agent("no project, off", active=False)
    publisher = agent("system publisher", runtime="system-publisher")
    session.add_all([on1, on2, two_projects, off_in_project, projectless_on, projectless_off, publisher])
    await session.commit()
    grants = [(p1, on1), (p1, on2), (p1, two_projects), (p2, two_projects), (p1, off_in_project), (p1, publisher)]
    session.add_all([ProjectAccess(id=uuid.uuid4(), project_id=p.id, member_id=m.id, permission="granted", role="member") for p, m in grants])
    await session.commit()
    out = {"org_id": org.id, "expected_active": 4}  # on1, on2, two_projects (once), projectless_on
    if with_user:
        user_id = uuid.uuid4()
        session.add(User(id=user_id, email=f"human-{user_id.hex[:8]}@test.com", hashed_password="x"))
        await session.commit()
        session.add(OrgMember(id=uuid.uuid4(), org_id=org.id, user_id=user_id, role="owner"))
        await session.commit()
        out["user_id"] = user_id
    return out


@pytest.mark.anyio
async def test_the_count_is_the_windows_own_number_realdb():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            seeded = await _org_with_agents(s, with_user=True)
            await _org_with_agents(s, with_user=False)  # another organization: none of its agents count

        count = await _get("/api/v2/team-members/agent-count", seeded, Session)
        assert count.status_code == 200, count.text
        assert count.json() == {"active": seeded["expected_active"]}

        # the same number the window reaches from the list it reads (agents-window-rules.ts: is_active, not the system publisher)
        listed = await _get("/api/v2/team-members?type=agent&include_inactive=true", seeded, Session)
        assert listed.status_code == 200, listed.text
        from_list = [m for m in listed.json() if m["is_active"] and m.get("runtime_type") != "system-publisher"]
        assert len(from_list) == count.json()["active"]
    finally:
        await engine.dispose()
