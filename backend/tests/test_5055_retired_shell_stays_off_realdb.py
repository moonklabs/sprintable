"""story 5055 ③ — a retired agent's name shell is never turned on: the turn-on is a conditional UPDATE that looks at `deleted_at` itself, so a re-activation that passed the road's «retired?» check just BEFORE a retirement committed
cannot leave a shell that reads «on» (the road's own 409 is tested in test_5055_retire_inactive_agents_realdb). Real database; the repository call the road makes."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from tests.test_5041_agent_action_realdb import (  # noqa: F401  (the same seed as the other 5055 tests; autouse fixture)
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _seed,
    _session_factory,
    anyio_backend,
)
from tests.test_5055_retire_inactive_agents_realdb import _agent, _count

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


@pytest.mark.anyio
async def test_a_retired_agent_shell_is_not_turned_on_by_the_repository_turn_on_while_a_plain_switched_off_agent_is():
    from sqlalchemy import text

    from app.repositories.team_member import TeamMemberRepository

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        plain, _ = await _agent(Session, d, "Switched Off", days_off=30)
        shell, _ = await _agent(Session, d, "Retired Shell", days_off=30)
        async with Session() as s:   # what a retirement leaves: the member row with `deleted_at` filled and `is_active` false
            await s.execute(text("UPDATE members SET deleted_at = now(), handle = NULL, avatar_url = NULL WHERE id = :m"), {"m": shell})
            await s.commit()

        async def turn_on(mid):
            async with Session() as s:
                # the road passes the row it read a moment ago; the turn-on only needs its id and type (and the project of the access row, which this call does not touch)
                stand_in = SimpleNamespace(id=mid, type="agent", project_id=d["project_id"])
                await TeamMemberRepository(s, d["org_id"]).apply_anchor_update(stand_in, {"is_active": True})
                await s.commit()

        await turn_on(plain)
        await turn_on(shell)
        assert await _count(Session, "SELECT is_active FROM members WHERE id = :m", m=plain) is True, "a switched-off agent is turned on as before"
        assert await _count(Session, "SELECT is_active FROM members WHERE id = :m", m=shell) is False, "a retired shell stays off — `deleted_at` is asked by the UPDATE itself"
    finally:
        await engine.dispose()
