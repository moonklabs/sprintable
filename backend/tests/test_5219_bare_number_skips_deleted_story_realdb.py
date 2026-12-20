"""story 5219 — a bare `#number` in a story's text must not resolve to a DELETED story of the same project.

`resolve_bare_number_story_targets` (and `resolve_bare_number_story_refs`, which reuses it) had no `deleted_at` filter, so a number whose story was deleted still linked
(an auto reference row on save, a card on the outgoing-references read). Pinned here on the three places that consume it: the resolver itself, the 4-tuple the save path
reconciles, and the outgoing-references endpoint's `bare_number_targets`.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from tests.test_2301_story_body_mentions_realdb import (
    _REAL_DB_URL,
    _client_for,
    _make_human_member,
    _make_org,
    _make_project,
    _make_story,
    _session_factory,
    _setup_app_human,
)

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"),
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


async def _scene(s):
    """one project, a LIVE story #6101 and a DELETED story #6102 (same project)"""
    org = await _make_org(s)
    project = await _make_project(s, org.id)
    live = await _make_story(s, org.id, project.id, title="live")
    live.story_number = 6101
    gone = await _make_story(s, org.id, project.id, title="deleted")
    gone.story_number = 6102
    gone.deleted_at = datetime.now(timezone.utc)
    await s.commit()
    return org, project, live, gone


async def test_01_the_resolver_skips_a_deleted_story_and_still_resolves_a_live_one():
    from app.services.mention_parser import resolve_bare_number_story_targets

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, live, gone = await _scene(s)
            got = await resolve_bare_number_story_targets(s, org_id=org.id, project_id=project.id, content="live #6101 and deleted #6102")
        assert got == {6101: live.id}          # the positive control (6101) is there, the deleted one (6102) is not
    finally:
        await engine.dispose()


async def test_02_the_save_path_tuples_have_no_row_for_a_deleted_story():
    from app.services.mention_parser import resolve_bare_number_story_refs

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, live, gone = await _scene(s)
            got = await resolve_bare_number_story_refs(s, org_id=org.id, project_id=project.id, content="#6101 #6102")
        assert got == [("story", live.id, "mention", "auto")]
    finally:
        await engine.dispose()


async def test_03_the_outgoing_references_read_draws_no_card_for_a_deleted_story():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, live, gone = await _scene(s)
            caller_id, caller_user_id = await _make_human_member(s, org.id, project.id)
            src = await _make_story(s, org.id, project.id, title="source", description="see #6101 and #6102")
        await _setup_app_human(app, Session, caller_user_id, org.id)
        client = _client_for(app)
        try:
            resp = await client.get(f"/api/v2/stories/{src.id}/references?direction=outgoing")
            assert resp.status_code == 200, resp.text
            assert resp.json()["bare_number_targets"] == {"6101": str(live.id)}
        finally:
            await client.aclose()
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()
