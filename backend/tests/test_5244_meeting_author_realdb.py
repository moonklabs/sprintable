"""story 5244 — who wrote a meeting is decided by the server, never by the body (real PG · router surface).

Found by the body-trust audit of story 5241 (12-25): `POST /api/v2/meetings` stored the body's `created_by` as it came (only canonicalised, never compared with the caller), so anyone who reaches a project could write a meeting
in another member's name.

Red when: a body `created_by` (another member · a made-up id) becomes the stored author · the author of a create without the word is not the caller · the word is refused (422 — the MCP client puts it on EVERY body, so a refusal
would take every create down) · an agent's meeting is not written in the agent's own name · a meeting can be made for a project the caller has no access to (the access gate stays) · a PATCH / PUT can change the author or an
extra `created_by` on them changes anything (the update body does not carry it).
"""
from __future__ import annotations

import os
import uuid

import pytest

_RAW = os.environ.get("ALEMBIC_DATABASE_URL") or os.environ.get("PARITY_TEST_DATABASE_URL") or ""
_ASYNC = _RAW.replace("postgresql+psycopg2://", "postgresql+asyncpg://").replace("postgresql://", "postgresql+asyncpg://")

pytestmark = pytest.mark.skipif(not _RAW, reason="real-DB URL 미설정 — skip")


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


async def _seed(session):
    """one org · one project · a person (org owner) and ANOTHER person (the victim) · an agent of the project"""
    from sqlalchemy import text

    org, project, user, om, victim_user, victim_om, agent, other_org, other_project = (uuid.uuid4() for _ in range(9))
    tag = uuid.uuid4().hex[:8]
    for sql, params in [
        ("INSERT INTO organizations (id,name,slug,plan) VALUES (:id,'O5244',:slug,'free')", {"id": org, "slug": f"o5244-{tag}"}),
        ("INSERT INTO users (id,email,hashed_password,display_name,is_active,email_verified,login_fail_count,totp_enabled,totp_fail_count)"
         " VALUES (:id,:email,'x','U',true,true,0,false,0)", {"id": user, "email": f"u-{tag}@t5244.test"}),
        ("INSERT INTO users (id,email,hashed_password,display_name,is_active,email_verified,login_fail_count,totp_enabled,totp_fail_count)"
         " VALUES (:id,:email,'x','V',true,true,0,false,0)", {"id": victim_user, "email": f"v-{tag}@t5244.test"}),
        ("INSERT INTO org_members (id,org_id,user_id,role) VALUES (:id,:org,:user,'owner')", {"id": om, "org": org, "user": user}),
        ("INSERT INTO org_members (id,org_id,user_id,role) VALUES (:id,:org,:user,'member')", {"id": victim_om, "org": org, "user": victim_user}),
        ("INSERT INTO projects (id,org_id,name,violation_level) VALUES (:id,:org,'P5244','none')", {"id": project, "org": org}),
        ("INSERT INTO organizations (id,name,slug,plan) VALUES (:id,'O5244-other',:slug,'free')", {"id": other_org, "slug": f"o5244x-{tag}"}),
        ("INSERT INTO projects (id,org_id,name,violation_level) VALUES (:id,:org,'P5244-other','none')", {"id": other_project, "org": other_org}),
        ("INSERT INTO members (id,org_id,user_id,type,name,is_active) VALUES (:id,:org,:user,'human','U',true)", {"id": om, "org": org, "user": user}),
        ("INSERT INTO members (id,org_id,user_id,type,name,is_active) VALUES (:id,:org,:user,'human','V',true)", {"id": victim_om, "org": org, "user": victim_user}),
        ("INSERT INTO members (id,org_id,type,name,is_active) VALUES (:id,:org,'agent','A5244',true)", {"id": agent, "org": org}),
        ("INSERT INTO project_access (project_id,member_id,permission,role) VALUES (:project,:id,'granted','member')", {"id": agent, "project": project}),
    ]:
        await session.execute(text(sql), params)
    await session.commit()
    return {"org": org, "project": project, "user": user, "om": om, "victim": victim_om, "agent": agent, "other_project": other_project}


def _client(app):
    from httpx import ASGITransport, AsyncClient
    return AsyncClient(transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test")


async def _app_for(seeded, Session, *, as_agent: bool):
    from app.dependencies.auth import AuthContext, get_current_user
    from app.main import app
    from tests.conftest import override_db_and_read

    async def _db():
        async with Session() as s:
            try:
                yield s
                await s.commit()
            except Exception:
                await s.rollback()
                raise

    async def _auth():
        meta = {"org_id": str(seeded["org"]), "project_id": str(seeded["project"])}
        if as_agent:
            meta["api_key_id"] = str(uuid.uuid4())
            return AuthContext(user_id=str(seeded["agent"]), email=None, claims={"app_metadata": meta})
        return AuthContext(user_id=str(seeded["user"]), email="u@t5244.test", claims={"app_metadata": meta})

    override_db_and_read(app, _db)
    app.dependency_overrides[get_current_user] = _auth
    return app


async def _engine():
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
    eng = create_async_engine(_ASYNC)
    return eng, async_sessionmaker(eng, expire_on_commit=False)


async def _run(check, *, as_agent: bool = False):
    eng, Session = await _engine()
    try:
        async with Session() as s:
            seeded = await _seed(s)
        app = await _app_for(seeded, Session, as_agent=as_agent)
        async with _client(app) as c:
            await check(c, seeded, Session)
    finally:
        from app.main import app as _app
        _app.dependency_overrides.clear()
        await eng.dispose()


async def _author(Session, mid):
    from sqlalchemy import text
    async with Session() as s:
        return (await s.execute(text("SELECT created_by FROM meetings WHERE id = :id"), {"id": mid})).scalar_one()


@pytest.mark.anyio
async def test_a_person_cannot_write_a_meeting_in_another_members_name():
    async def check(c, seeded, Session):
        r = await c.post("/api/v2/meetings", json={"project_id": str(seeded["project"]), "title": "forged", "created_by": str(seeded["victim"])})
        assert r.status_code == 201, r.text
        assert r.json()["created_by"] == str(seeded["om"]) != str(seeded["victim"])
        assert await _author(Session, r.json()["id"]) == seeded["om"]
        # a made-up id is not kept either
        made_up = str(uuid.uuid4())
        r2 = await c.post("/api/v2/meetings", json={"project_id": str(seeded["project"]), "title": "made up", "created_by": made_up})
        assert r2.status_code == 201 and r2.json()["created_by"] == str(seeded["om"]), r2.text
    await _run(check)


@pytest.mark.anyio
async def test_without_the_word_the_author_is_the_caller_and_the_clients_three_words_are_taken():
    async def check(c, seeded, Session):
        r = await c.post("/api/v2/meetings", json={"project_id": str(seeded["project"]), "title": "plain"})
        assert r.status_code == 201 and r.json()["created_by"] == str(seeded["om"]), r.text
        # the body the MCP client sends (project_id · org_id · created_by on every body): taken, and the author is still the caller
        r2 = await c.post("/api/v2/meetings", json={"project_id": str(seeded["project"]), "org_id": str(seeded["org"]), "created_by": str(seeded["om"]), "title": "mcp shaped"})
        assert r2.status_code == 201 and r2.json()["created_by"] == str(seeded["om"]), r2.text
    await _run(check)


@pytest.mark.anyio
async def test_an_agents_meeting_is_written_in_the_agents_own_name_even_with_another_name_on_the_body():
    async def check(c, seeded, Session):
        r = await c.post("/api/v2/meetings", json={"project_id": str(seeded["project"]), "title": "by agent", "created_by": str(seeded["victim"])})
        assert r.status_code == 201, r.text
        assert r.json()["created_by"] == str(seeded["agent"]) != str(seeded["victim"])
        assert await _author(Session, r.json()["id"]) == seeded["agent"]
    await _run(check, as_agent=True)


@pytest.mark.anyio
async def test_the_project_gate_stays_and_no_update_road_can_change_the_author():
    """a GUARD of roads that are already closed (not red when the create fix is reverted): the project gate answers a real foreign project, and PATCH / PUT carry no author — pinned below by the update body itself having no `created_by` field."""
    from app.schemas.meeting import MeetingUpdate

    assert "created_by" not in MeetingUpdate.model_fields  # (red the day someone adds an author to the update body — then this test must be widened to the new rule)

    async def check(c, seeded, Session):
        # (a) a REAL project of another organisation (the caller has no access to it): refused, nothing stored
        r = await c.post("/api/v2/meetings", json={"project_id": str(seeded["other_project"]), "title": "elsewhere", "created_by": str(seeded["victim"])})
        assert r.status_code in (403, 404), (r.status_code, r.text)
        async with Session() as s:
            from sqlalchemy import text
            assert (await s.execute(text("SELECT count(*) FROM meetings WHERE project_id = :p"), {"p": seeded["other_project"]})).scalar_one() == 0
        # (b) PATCH and PUT carry no author: an extra `created_by` changes nothing
        mid = (await c.post("/api/v2/meetings", json={"project_id": str(seeded["project"]), "title": "mine"})).json()["id"]
        for verb in ("patch", "put"):
            u = await getattr(c, verb)(f"/api/v2/meetings/{mid}", json={"title": f"edited by {verb}", "created_by": str(seeded["victim"])})
            assert u.status_code == 200, (verb, u.status_code, u.text)
            assert u.json()["created_by"] == str(seeded["om"]) and u.json()["title"] == f"edited by {verb}", u.text
            assert await _author(Session, mid) == seeded["om"]
    await _run(check)


def test_the_mcp_create_tool_no_longer_offers_an_author_and_says_why():
    """the server decides the author, so the tool does not advertise a `created_by` it would ignore: the old call is refused WITH the reason and what to do instead (story 4329's removed-argument hints)."""
    from sprintable_mcp.removed_args import removed_arg_hints
    from sprintable_mcp.tools.meetings import CreateMeetingInput

    assert "created_by" not in CreateMeetingInput.model_fields
    with pytest.raises(Exception):
        CreateMeetingInput(title="t", created_by=str(uuid.uuid4()))
    assert "created_by" in removed_arg_hints("sprintable_create_meeting", ["created_by"])
