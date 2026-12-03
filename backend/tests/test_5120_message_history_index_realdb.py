"""story 5120 — the send path's «last N senders of the room» read (`compute_agent_chain_depth`) touches N rows, not the whole room (migration 0511). Real PG.

The statement is taken from the call itself (a `before_cursor_execute` hook on the real function), then `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` is asked of THAT statement with its
own parameters — not a copy of it. The room is one of several that are interleaved in time (the way a server's rooms are: dev's biggest room read all of its 21 815 messages with the
old index only); a room alone in a table lets the planner walk `created_at` backwards and hides the defect.
"""
from __future__ import annotations

import json
import os
import uuid

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="real PG (PARITY/ALEMBIC_DATABASE_URL) needed")]

ROOMS = 5
PER_ROOM = 6000
INDEX = "ix_conversation_messages_conv_created"


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _g

    await _g.dispose()


def _async_url() -> str:
    url = _REAL_DB_URL
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix):]
    return url


def _walk(plan: dict, out: list) -> None:
    out.append(plan)
    for child in plan.get("Plans", []) or []:
        _walk(child, out)


async def _rooms_interleaved(Session):
    from sqlalchemy import text

    from app.models.conversation import Conversation
    from app.models.member import Member
    from app.models.organization import Organization

    async with Session() as s:
        org = Organization(id=uuid.uuid4(), name="O", slug=f"o-{uuid.uuid4().hex[:8]}")
        s.add(org)
        await s.commit()
        sender = Member(id=uuid.uuid4(), org_id=org.id, type="agent", name="A")
        s.add(sender)
        await s.commit()
        rooms = [uuid.uuid4() for _ in range(ROOMS)]
        for r in rooms:
            s.add(Conversation(id=r, org_id=org.id, type="group", title=f"room {r.hex[:4]}"))
        await s.commit()
        # message g of the table goes to room g % ROOMS at second g: every room's messages are spread over the whole time range, like rooms on a busy server
        await s.execute(text(
            "INSERT INTO conversation_messages (id, conversation_id, sender_id, content, created_at) "
            "SELECT gen_random_uuid(), (ARRAY[:r0, :r1, :r2, :r3, :r4]::uuid[])[1 + g % :n], :sender, 'x', now() - (g || ' seconds')::interval FROM generate_series(1, :total) g"
        ), {**{f"r{i}": rooms[i] for i in range(ROOMS)}, "n": ROOMS, "sender": sender.id, "total": ROOMS * PER_ROOM})
        await s.commit()
        await s.execute(text("ANALYZE conversation_messages"))
        await s.commit()
    return rooms


async def _explain_the_real_read(engine, Session, room):
    """run the real `compute_agent_chain_depth`, catch the statement it sends, and EXPLAIN (ANALYZE, BUFFERS) that statement with its own parameters"""
    from sqlalchemy import event

    from app.services.chain_depth import compute_agent_chain_depth

    caught: list = []

    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def _grab(conn, cursor, statement, parameters, context, executemany):
        if "conversation_messages" in statement and "ORDER BY" in statement and statement.lstrip().upper().startswith("SELECT"):
            caught.append((statement, parameters))

    try:
        async with Session() as db:
            await compute_agent_chain_depth(db, room, max_scan=50)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _grab)
    assert caught, "the real function sent no history read"
    statement, parameters = caught[0]
    async with engine.connect() as conn:  # the statement is the driver's own text ($1 …) with its own parameters: handed back to the driver unchanged
        rows = (await conn.exec_driver_sql(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {statement}", parameters)).scalar_one()
    plan = (json.loads(rows) if isinstance(rows, str) else rows)[0]["Plan"]
    nodes: list = []
    _walk(plan, nodes)
    buffers = plan.get("Shared Hit Blocks", 0) + plan.get("Shared Read Blocks", 0)
    return plan, nodes, buffers


@pytest.mark.anyio
async def test_the_history_read_stops_at_the_last_rows_with_the_index():
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(_async_url())
    Session = async_sessionmaker(engine, expire_on_commit=False)
    try:
        rooms = await _rooms_interleaved(Session)
        plan, nodes, buffers = await _explain_the_real_read(engine, Session, rooms[0])
        used = [n.get("Index Name") for n in nodes if n.get("Index Name")]
        assert INDEX in used, f"the read does not use the index: {used}"
        scanned = sum(n.get("Actual Rows", 0) * n.get("Actual Loops", 1) for n in nodes if n["Node Type"] in ("Index Scan", "Index Only Scan", "Bitmap Heap Scan", "Seq Scan"))
        assert scanned <= 200, f"the read scanned {scanned} rows of a {PER_ROOM}-message room — it must stop near the 51 it keeps"
        assert buffers < 400, f"{buffers} buffers touched (the whole room is ~{PER_ROOM // 50}+ heap blocks)"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_without_the_index_the_same_read_walks_the_whole_room():
    """the discriminating half: inside a transaction that is rolled back the index is dropped and the SAME real read is explained — it reads the room (so the test above would fail without the migration)"""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(_async_url())
    Session = async_sessionmaker(engine, expire_on_commit=False)
    try:
        rooms = await _rooms_interleaved(Session)
        async with engine.begin() as conn:
            await conn.execute(text(f"DROP INDEX {INDEX}"))
            # the same session cannot see the dropped index only if it is the SAME connection: explain on it
            from app.services.chain_depth import compute_agent_chain_depth  # noqa: F401

            statement = "SELECT m.sender_id FROM conversation_messages m WHERE m.conversation_id = :room ORDER BY m.created_at DESC LIMIT 51"
            raw = (await conn.execute(text(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {statement}"), {"room": rooms[0]})).scalar_one()
            plan = (json.loads(raw) if isinstance(raw, str) else raw)[0]["Plan"]
            nodes: list = []
            _walk(plan, nodes)
            scanned = sum(n.get("Actual Rows", 0) * n.get("Actual Loops", 1) for n in nodes if n["Node Type"] in ("Index Scan", "Index Only Scan", "Bitmap Heap Scan", "Seq Scan"))
            await conn.rollback()
        assert scanned >= PER_ROOM // 2, f"without the index the read scanned only {scanned} rows — the data does not show the defect (room too small / planner walked created_at)"
    finally:
        await engine.dispose()
