"""The agent inbox read (`_fetch_events`, connect backfill and every wake) names each event's sender from the team_members view.

Joined as a table, that view unfolded every organization's lines whenever the agent had a row to read (35,190 rows on the load database:
27–46 ms alone, ~300 ms under load, on each delivery). Red when: a sender's name is not the one the view gives · a person who is in two
projects (two lines in the view) makes their event come twice · a sender the view has no line for (retired) gets a name.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import text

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


async def test_each_event_comes_once_with_the_name_the_view_gives_its_sender():
    from app.models.member import Member
    from app.models.project_access import ProjectAccess
    from app.routers.agent_gateway import _fetch_events

    engine, Session, w = await _world()
    try:
        retired = uuid.uuid4()
        async with Session() as s:
            s.add(ProjectAccess(member_id=w.h_a, project_id=w.p2, permission="granted"))  # the person now has two lines in the view
            s.add(Member(id=retired, org_id=w.org, type="agent", name="retired-sender", is_active=False, deleted_at=datetime.now(timezone.utc)))
            await s.flush()
            for seq, sender in ((1, w.h_a), (2, w.g_p), (3, retired), (4, None)):
                await s.execute(text(
                    "INSERT INTO events (id, org_id, project_id, event_type, recipient_id, recipient_type, sender_id, payload, status, recipient_seq) "
                    "VALUES (:i, :o, :p, 'story_assigned', :r, 'agent', :snd, '{}', 'pending', :q)"
                ), {"i": uuid.uuid4(), "o": w.org, "p": w.p1, "r": w.g_2, "snd": sender, "q": seq})
            await s.commit()
        async with Session() as s:
            names = dict((await s.execute(text("SELECT DISTINCT id, name FROM team_members WHERE id IN (:a, :b)"), {"a": w.h_a, "b": w.g_p})).all())
            rows = await _fetch_events(s, w.g_2, 0, 10, w.org)
        assert [r.recipient_seq for r in rows] == [1, 2, 3, 4]  # each once, in order (the person's two lines do not repeat it)
        assert [r.sender_name for r in rows] == [names[w.h_a], names[w.g_p], None, None]
    finally:
        await engine.dispose()
