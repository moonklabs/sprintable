"""story 5115 — the «time basis» block on the answers an agent reads before it says «today / yesterday», against a real PG.

Session context · recent activity · dashboard carry `time` (UTC now · the organization's zone · its «today» · the basis); an
organization with no zone says `utc_fallback` and is NOT guessed; a NEW organization may take the zone of the browser that made
it (the default for a new one only) and a name the server cannot load is ignored — never a failure."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

import pytest

from tests.test_1994_backlink_api_realdb import (
    _client_for,
    _make_human_member,
    _make_org,
    _make_project,
    _session_factory,
    _setup_app_human,
)

pytestmark = [pytest.mark.anyio]


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


async def _setup(app, Session, user_id, org_id):
    """the human-caller overrides + the read-replica session the dashboard / analytics routes use"""
    from app.dependencies.database import get_read_db

    await _setup_app_human(app, Session, user_id, org_id)

    async def _read_db():
        async with Session() as s:
            yield s

    app.dependency_overrides[get_read_db] = _read_db


async def _org_with_zone(Session, zone):
    async with Session() as s:
        org = await _make_org(s)
        if zone is not None:
            org.timezone = zone
            s.add(org)
            await s.commit()
        project = await _make_project(s, org.id, "P")
        member_id, user_id = await _make_human_member(s, org.id, project.id)
        await s.commit()
        return org, project, member_id, user_id


def _assert_block(tb, *, zone, basis):
    assert set(tb) == {"now_utc", "org_timezone", "org_today", "org_now", "basis", "note"}
    assert tb["org_timezone"] == zone and tb["basis"] == basis
    now = datetime.fromisoformat(tb["now_utc"].replace("Z", "+00:00"))
    assert abs((datetime.now(timezone.utc) - now).total_seconds()) < 60
    org_now = datetime.fromisoformat(tb["org_now"])
    assert org_now == now  # the same instant
    assert tb["org_today"] == org_now.date().isoformat()
    assert (tb["note"] is None) == (basis == "org_setting")


@pytest.mark.anyio
async def test_session_context_carries_the_time_block_for_an_org_with_a_zone():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        org, project, member_id, user_id = await _org_with_zone(Session, "Asia/Seoul")
        await _setup(app, Session, user_id, org.id)
        client = _client_for(app)
        try:
            resp = await client.get("/api/v2/session-context", params={"member_id": str(member_id)})
            assert resp.status_code == 200, resp.text
            tb = resp.json()["time"]
            _assert_block(tb, zone="Asia/Seoul", basis="org_setting")
            assert tb["org_now"].endswith("+09:00")
            assert tb["now_utc"].endswith("Z")
        finally:
            await client.aclose()
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
async def test_session_context_org_without_a_zone_is_utc_fallback_not_guessed():
    from app.main import app
    from app.services.org_time import TIME_FALLBACK_NOTE

    engine, Session = await _session_factory()
    try:
        org, project, member_id, user_id = await _org_with_zone(Session, None)
        await _setup(app, Session, user_id, org.id)
        client = _client_for(app)
        try:
            tb = (await client.get("/api/v2/session-context", params={"member_id": str(member_id)})).json()["time"]
            _assert_block(tb, zone=None, basis="utc_fallback")
            assert tb["note"] == TIME_FALLBACK_NOTE and tb["org_now"].endswith("Z")  # UTC draws as Z (offset zero)
        finally:
            await client.aclose()
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
async def test_recent_activity_and_dashboard_carry_the_same_block():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        org, project, member_id, user_id = await _org_with_zone(Session, "Asia/Seoul")
        await _setup(app, Session, user_id, org.id)
        client = _client_for(app)
        try:
            act = await client.get("/api/v2/analytics/activity", params={"project_id": str(project.id), "limit": 2})
            assert act.status_code == 200, act.text
            _assert_block(act.json()["time"], zone="Asia/Seoul", basis="org_setting")
            dash = await client.get("/api/v2/dashboard", params={"member_id": str(member_id), "project_id": str(project.id)})
            assert dash.status_code == 200, dash.text
            _assert_block(dash.json()["time"], zone="Asia/Seoul", basis="org_setting")
        finally:
            await client.aclose()
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
@pytest.mark.parametrize(
    "sent,stored",
    [("Asia/Seoul", "Asia/Seoul"), ("Mars/Olympus", None), (None, None)],
    ids=["valid-zone-is-kept", "unloadable-name-is-ignored", "none-sent-stays-empty"],
)
async def test_a_new_organization_takes_the_browser_zone_only_when_it_is_valid(sent, stored):
    """the default for a NEW organization (it starts empty): a valid name is stored, an unloadable one is ignored (creation
    never fails because of a default), nothing sent leaves it empty — an existing organization is never touched here."""
    from app.services.org_project_create import create_org_with_owner

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org = await create_org_with_owner(
                s, name=f"tz-{uuid.uuid4().hex[:6]}", slug=None, user_id=None, owner_member_id=None, timezone=sent,
            )
            await s.commit()
            await s.refresh(org)
            assert org.timezone == stored
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_create_route_hands_the_browser_zone_to_the_new_organization():
    """POST /api/v2/organizations with `timezone` — the route passes it on (a valid zone is stored, an unloadable one is ignored)."""
    from sqlalchemy import select

    from app.main import app
    from app.models.organization import Organization

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org = await _make_org(s)
            project = await _make_project(s, org.id, "P")
            _member_id, user_id = await _make_human_member(s, org.id, project.id)
            from app.models.user import User

            (await s.get(User, user_id)).email_verified = True  # the route's first check (a verified person may make an organization)
            await s.commit()
        await _setup(app, Session, user_id, org.id)
        client = _client_for(app)
        try:
            for sent, stored in (("Asia/Seoul", "Asia/Seoul"), ("Mars/Olympus", None)):
                name = f"route-tz-{uuid.uuid4().hex[:6]}"
                resp = await client.post("/api/v2/organizations", json={"name": name, "timezone": sent})
                assert resp.status_code == 201, resp.text
                assert resp.json()["timezone"] == stored
                async with Session() as s:
                    row = (await s.execute(select(Organization).where(Organization.id == uuid.UUID(resp.json()["id"])))).scalar_one()
                    assert row.timezone == stored
        finally:
            await client.aclose()
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


def test_the_create_schema_accepts_an_optional_zone_with_a_length_cap():
    from pydantic import ValidationError

    from app.schemas.organization import CreateOrganization

    assert CreateOrganization(name="x").timezone is None
    assert CreateOrganization(name="x", timezone="Asia/Seoul").timezone == "Asia/Seoul"
    with pytest.raises(ValidationError):
        CreateOrganization(name="x", timezone="a" * 65)
