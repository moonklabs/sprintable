"""perf: the bell's «hidden line» rule (`_is_hidden_notification`) does a point lookup per bell line, never a search that grows with the room's messages or the organization's events (migration 0514).

Measured (a person watching a busy agent room, 850 unread lines, 1.3 GB database): `GET /event-notifications/unread-count` took 0.55-0.69 s for an answer of 0 — per line, «is there a mention row for
this message» re-read all the person's and the organization's events (89 % of 1.47 million buffer reads), and «did I ever write in this room» re-read the whole room.

Red when: a line's check reads more than a point lookup (the plan has a node run once per line that examines more than 2 rows — either index of 0514 missing does that) · the rule hides or shows a
different line: a room never written in (hidden) · a room written in (shown) · a room written in and since left (shown) · the message_created twin of a mention (hidden for a person, shown for an
agent) · a muted room (hidden).
"""
from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]

LINES = 60  # lines of the watched room: far more than the 2 rows a point lookup may examine


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _async_url() -> str:
    url = _REAL_DB_URL
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix):]
    return url


async def _seed(session, *, recipient_type: str = "human"):
    from app.models.conversation import Conversation, ConversationMessage, ConversationParticipant
    from app.models.event import Event
    from app.models.organization import Organization

    org = Organization(id=uuid.uuid4(), name="Org", slug=f"org-{uuid.uuid4().hex[:8]}")
    session.add(org)
    await session.commit()
    me, other = uuid.uuid4(), uuid.uuid4()
    start = datetime.now(timezone.utc) - timedelta(hours=1)
    rooms = {name: uuid.uuid4() for name in ("watched", "spoke", "left", "muted")}
    for name, room in rooms.items():
        session.add(Conversation(id=room, org_id=org.id, type="group", title=name))
    await session.flush()
    for name, room in rooms.items():
        if name != "left":
            session.add(ConversationParticipant(conversation_id=room, member_id=me, muted_at=start if name == "muted" else None))
    await session.commit()

    lines: dict[str, uuid.UUID] = {}
    tick = 0

    def message(room: str, sender: uuid.UUID) -> uuid.UUID:
        nonlocal tick
        tick += 1
        mid = uuid.uuid4()
        session.add(ConversationMessage(id=mid, conversation_id=rooms[room], sender_id=sender, content="x", created_at=start + timedelta(seconds=tick)))
        return mid

    def line(label: str, event_type: str, mid: uuid.UUID) -> None:
        eid = uuid.uuid4()
        session.add(Event(id=eid, org_id=org.id, event_type=event_type, source_entity_type="conversation_message", source_entity_id=mid,
                          sender_id=other, recipient_id=me, recipient_type=recipient_type, payload={}))
        lines[label] = eid

    for i in range(LINES):
        line(f"watched{i}", "conversation.message_created", message("watched", other))
    for room in ("spoke", "left", "muted"):
        message(room, me)
        line(room, "conversation.message_created", message(room, other))
    mentioned = message("spoke", other)
    line("twin", "conversation.message_created", mentioned)
    line("mention", "conversation:mention", mentioned)
    await session.commit()
    return org.id, me, lines


def _shown_stmt(org_id, me):
    from sqlalchemy import select

    from app.models.event import Event
    from app.routers.event_notifications import _is_hidden_notification

    return select(Event.id).where(Event.org_id == org_id, Event.recipient_id == me, Event.read_at.is_(None), ~_is_hidden_notification(me))


async def _run(recipient_type: str):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(_async_url())
    Session = async_sessionmaker(engine, expire_on_commit=False)
    async with Session() as s:
        org_id, me, lines = await _seed(s, recipient_type=recipient_type)
        # the planner's statistics come from the tables as they are NOW, not from whenever autovacuum last looked: on a database the other tests of the shard have filled and emptied, a stale or half-fresh state
        # flips the choice between the room-and-sender index and a plain read of the room (CI run 48084288293: the same code was green in 8 runs and red in one). Counted here, the statistics are the data's own.
        from sqlalchemy import text

        await s.execute(text("ANALYZE conversation_messages, events, conversation_participants, conversations"))
        await s.commit()
    return engine, Session, org_id, me, lines


@pytest.mark.parametrize(
    "recipient_type,expected",
    [("human", {"spoke", "left", "mention"}), ("agent", {"spoke", "left", "mention", "twin"})],
)
async def test_the_rule_shows_the_same_lines(recipient_type, expected):
    engine, Session, org_id, me, lines = await _run(recipient_type)
    try:
        async with Session() as s:
            shown = set((await s.execute(_shown_stmt(org_id, me))).scalars())
        assert {label for label, eid in lines.items() if eid in shown} == expected
    finally:
        await engine.dispose()


def _walk(node: dict, out: list) -> None:
    out.append(node)
    for child in node.get("Plans", []):
        _walk(child, out)


async def test_each_line_costs_a_point_lookup():
    from sqlalchemy import event, text

    engine, Session, org_id, me, _ = await _run("human")
    caught: list = []

    def _grab(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("SELECT") and "FROM events" in statement:
            caught.append((statement, parameters))

    event.listen(engine.sync_engine, "before_cursor_execute", _grab)
    try:
        async with Session() as s:
            await s.execute(_shown_stmt(org_id, me))
        event.remove(engine.sync_engine, "before_cursor_execute", _grab)
        statement, parameters = caught[0]
        async with engine.connect() as conn:
            await conn.execute(text("SET enable_seqscan = off"))  # a test-sized table is read whole whatever the query asks; a server's table is not
            rows = (await conn.exec_driver_sql(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {statement}", parameters)).scalar_one()
        nodes: list = []
        _walk((json.loads(rows) if isinstance(rows, str) else rows)[0]["Plan"], nodes)
        heavy = [
            (n["Node Type"], n.get("Relation Name") or n.get("Index Name"), n["Actual Loops"], examined)
            for n in nodes
            if n["Actual Loops"] > 3  # run once per bell line, not once per read
            and (examined := n.get("Actual Rows", 0) + n.get("Rows Removed by Filter", 0) + n.get("Rows Removed by Index Recheck", 0)) > 2
        ]
        assert not heavy, f"(node, on, times run, rows examined each time): {heavy}"
    finally:
        await engine.dispose()
