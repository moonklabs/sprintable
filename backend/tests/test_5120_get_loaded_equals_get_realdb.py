"""story 5120 — the reductions read what the old code read, never fresher or staler (codex asked: «stale under a concurrent update?»).

SQLAlchemy never overwrites the attributes of an object the session already holds when the same row is selected again — the old `get()` (a SELECT) and the new `get_loaded()` (the identity map) hand back the SAME object with the SAME
loaded values, and both see the database again once the object is expired (a rollback, `expire`). The tests pin that equivalence on a real database with a concurrent writer, so a future change of either side is noticed:
(1) after another transaction changed the status, both return the status the session loaded (the old SELECT did not refresh it either); (2) after the object is expired, both return the new status;
(3) the acting member memo (`_resolve_team_member_id` · `_resolve_actor_info`) forgets on rollback, and shows the same name the old second SELECT would have shown otherwise.
"""
from __future__ import annotations

import uuid

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _seed,
    _session_factory,
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]


@pytest.mark.anyio
async def test_get_loaded_and_get_see_the_same_story_before_and_after_a_concurrent_change():
    from sqlalchemy import text

    from app.repositories.story import StoryRepository

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        async with Session() as mine:
            repo = StoryRepository(mine, d["org_id"])
            first = await repo.get(d["story_id"])
            assert first is not None and first.status == "backlog"
            # another transaction moves the story on and commits
            async with Session() as other:
                await other.execute(text("UPDATE stories SET status = 'in-progress' WHERE id = :i"), {"i": d["story_id"]})
                await other.commit()
            via_get = await repo.get(d["story_id"])          # the old reads: a SELECT
            via_loaded = await repo.get_loaded(d["story_id"])  # the new read: the identity map
            assert via_get is via_loaded is first, "one object — the session's"
            assert via_get.status == via_loaded.status == "backlog", "neither refreshed the loaded value (the old SELECT did not either)"
            # once the object is expired (what a rollback does to every object) both read the database again
            mine.expire(first)
            via_get = await repo.get(d["story_id"])
            via_loaded = await repo.get_loaded(d["story_id"])
            assert via_get.status == via_loaded.status == "in-progress"
            # the other organisation's story is not this one's (same rule as `get`)
            assert await StoryRepository(mine, uuid.uuid4()).get_loaded(d["story_id"]) is None
            assert await StoryRepository(mine, uuid.uuid4()).get(d["story_id"]) is None
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_actor_memo_is_forgotten_by_a_rollback_and_reads_the_same_values_otherwise():
    from sqlalchemy import text

    from app.dependencies.auth import AuthContext
    from app.routers.stories import _resolve_actor_info, _resolve_team_member_id

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        auth = AuthContext(user_id=str(d["agent_id"]), email=None, claims={"app_metadata": {"api_key_id": str(uuid.uuid4())}}, org_id=str(d["org_id"]))
        async with Session() as s:
            actor = await _resolve_team_member_id(auth, d["org_id"], s)
            name0, role0, type0 = await _resolve_actor_info(s, actor)
            assert type0 == "agent" and name0
            async with Session() as other:  # a rename in another transaction
                await other.execute(text("UPDATE members SET name = 'Renamed Elsewhere' WHERE id = :i"), {"i": d["agent_id"]})
                await other.commit()
            # no rollback: the session's object (and so the old second SELECT) still carries the loaded name — the memo says the same
            assert (await _resolve_actor_info(s, actor))[0] == name0
            await s.rollback()  # every object expires; the memo is forgotten
            assert await _resolve_team_member_id(auth, d["org_id"], s) == actor
            assert (await _resolve_actor_info(s, actor))[0] == "Renamed Elsewhere", "after a rollback the name is read from the database again"
    finally:
        await engine.dispose()
