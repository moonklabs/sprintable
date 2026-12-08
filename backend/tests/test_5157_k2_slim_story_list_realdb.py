"""story 5157 (K2) — real PG. `GET /stories?slim=true` leaves the long text columns out of a LIST.

Why: on the restored copy the four long text columns were ~65% of a list body (100 rows 537 KB · 61 in-progress rows 417 KB), and the web shell asks for the
in-progress list on EVERY screen while the work list asks for the project's list on top (the two calls the stories screen makes). A list row draws title · status ·
assignees — the detail read (`GET /stories/{id}`) is the one that carries the text, and it is unchanged.

Red on revert: remove `slim` (or `_story_rows`) from `routers/stories.py` and `test_slim_true_*` fail (the text comes back); drop the `slim` default and the
no-`slim` test fails the other way.
"""
from __future__ import annotations

import os
import uuid

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]

_TEXT_FIELDS = ("description", "acceptance_criteria", "previous_description", "previous_acceptance_criteria")
_LONG = "가나다 long text " * 200


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


def _async_url() -> str:
    url = _REAL_DB_URL
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix):]
    return url


async def _session_factory():
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
    engine = create_async_engine(_async_url())
    return engine, async_sessionmaker(engine, expire_on_commit=False)


def _auth(agent_id: uuid.UUID):
    from app.dependencies.auth import AuthContext
    return AuthContext(user_id=str(agent_id), email=None, claims={"app_metadata": {}})


async def _seed(session):
    from app.models.member import Member
    from app.models.organization import Organization
    from app.models.pm import Story
    from app.models.project import Project
    from app.models.project_access import ProjectAccess

    org = Organization(id=uuid.uuid4(), name="Org", slug=f"org-{uuid.uuid4().hex[:8]}")
    session.add(org)
    await session.commit()
    project = Project(id=uuid.uuid4(), org_id=org.id, name="P")
    session.add(project)
    await session.commit()
    agent = Member(id=uuid.uuid4(), org_id=org.id, type="agent", name="Agent")
    session.add(agent)
    await session.commit()
    session.add(ProjectAccess(id=uuid.uuid4(), project_id=project.id, member_id=agent.id, permission="granted"))
    await session.commit()

    a = Story(id=uuid.uuid4(), org_id=org.id, project_id=project.id, title="A in progress", status="in-progress",
              description=_LONG, acceptance_criteria=_LONG, previous_description=_LONG, previous_acceptance_criteria=_LONG)
    b = Story(id=uuid.uuid4(), org_id=org.id, project_id=project.id, title="B backlog", status="backlog",
              description=_LONG, acceptance_criteria=_LONG, previous_description=_LONG, previous_acceptance_criteria=_LONG)
    session.add_all([a, b])
    await session.commit()
    return {"org_id": org.id, "project_id": project.id, "agent_id": agent.id, "a": a.id, "b": b.id}


async def _call(session, seeded, **kwargs):
    """Direct call: every Query(...) default is spelled out (an omitted one stays a truthy Query object — see the router's sentinel guards)."""
    from app.repositories.story import StoryRepository
    from app.routers.stories import list_stories

    repo = StoryRepository(session, seeded["org_id"])
    params = dict(
        project_id=seeded["project_id"], epic_id=None, sprint_id=None, assignee_id=None,
        status_filter=None, no_sprint=False, ids=None, story_number=None, q=None, limit=1000,
        cursor=None, response=None,
    )
    params.update(kwargs)
    return await list_stories(repo=repo, auth=_auth(seeded["agent_id"]), **params)


async def _run(**kwargs):
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            seeded = await _seed(s)
        async with Session() as s:
            if kwargs.pop("by_ids", False):
                kwargs["ids"] = f"{seeded['a']},{seeded['b']}"
                kwargs["project_id"] = None
            return seeded, await _call(s, seeded, **kwargs)
    finally:
        await engine.dispose()


async def test_slim_true_project_list_leaves_the_text_out_and_keeps_the_row():
    """The work list's call (`project_id` + `limit`)."""
    seeded, rows = await _run(slim=True)
    by_id = {r.id: r for r in rows}
    assert set(by_id) == {seeded["a"], seeded["b"]}
    for r in rows:
        assert all(getattr(r, f) is None for f in _TEXT_FIELDS), "the long text must not travel in a slim list"
    assert by_id[seeded["a"]].title == "A in progress" and by_id[seeded["a"]].status == "in-progress"


async def test_slim_true_in_progress_list_leaves_the_text_out():
    """The web shell's call on every screen (`status=in-progress`)."""
    seeded, rows = await _run(slim=True, status_filter="in-progress")
    assert [r.id for r in rows] == [seeded["a"]]
    assert all(getattr(rows[0], f) is None for f in _TEXT_FIELDS)


async def test_slim_true_ids_lookup_leaves_the_text_out():
    seeded, rows = await _run(slim=True, by_ids=True)
    assert {r.id for r in rows} == {seeded["a"], seeded["b"]}
    assert all(getattr(r, f) is None for r in rows for f in _TEXT_FIELDS)


async def test_slim_false_or_left_out_keeps_the_text_exactly_as_before():
    """Every other caller (the detail-bearing lists, MCP, agents) keeps the full row: `slim=False` AND the old direct-call shape that leaves it out."""
    _, rows = await _run(slim=False)
    assert all(getattr(r, f) == _LONG for r in rows for f in _TEXT_FIELDS)
    _, rows_default = await _run()  # `slim` left out → the router's sentinel guard reads it as False
    assert all(getattr(r, f) == _LONG for r in rows_default for f in _TEXT_FIELDS)


async def test_slim_list_is_much_smaller_on_the_wire():
    """The point of it: the same rows, serialized."""
    _, full = await _run(slim=False)
    _, slim = await _run(slim=True)
    full_bytes = sum(len(r.model_dump_json()) for r in full)
    slim_bytes = sum(len(r.model_dump_json()) for r in slim)
    assert slim_bytes * 5 < full_bytes, (slim_bytes, full_bytes)
