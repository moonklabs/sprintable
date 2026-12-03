"""story 5120 — the activation checklist's «first round trip» question (`is_org_first_roundtrip_done`) and the deeplink's room (`get_first_instruction_conversation_id`) cost the ORGANIZATION'S size, not the server's.

dev 12-03: 15 copies of the first one ran for up to 1 100 s (the pool was held, every signed-in screen hung): the statement started at `conversation_messages` — every organization's lines, 163 448 on dev — and met the
organization last; when the matching line was late or absent it read the table, probing once per line. Now it starts at the organization's rooms. Real PG: (1) the answers are the same as before — a person's line then an
agent's line in ONE room (the order matters) · another organization's round trip is not this one's · the deeplink room is the one holding the EARLIEST such agent line among the requester's rooms; (2) the real statement,
asked for an organization that has NO round trip while other organizations hold thousands of interleaved lines, reads a handful of rows — judged by EXPLAIN (ANALYZE, BUFFERS) of the statement the function sends, with its own
parameters (not a copy); (3) the discriminating half: the OLD statement (kept here as text) reads the table for the same question, so (2) would fail without the fix.
"""
from __future__ import annotations

import json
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

OTHER_ORGS = 4
ROOMS_PER_OTHER = 20
LINES_PER_OTHER = 3000


async def _room(s, d, title="room"):
    from sqlalchemy import text

    cid = uuid.uuid4()
    await s.execute(text("INSERT INTO conversations (id, org_id, project_id, type, title) VALUES (:i, :o, :p, 'group', :t)"), {"i": cid, "o": d["org_id"], "p": d["project_id"], "t": title})
    return cid


async def _line(s, room, sender, minutes_ago):
    from sqlalchemy import text

    await s.execute(text("INSERT INTO conversation_messages (id, conversation_id, sender_id, content, created_at) VALUES (gen_random_uuid(), :c, :s, 'x', now() - make_interval(mins => :m))"),
                    {"c": room, "s": sender, "m": minutes_ago})


async def _participant(s, room, member):
    from sqlalchemy import text

    await s.execute(text("INSERT INTO conversation_participants (id, conversation_id, member_id) VALUES (gen_random_uuid(), :c, :m)"), {"c": room, "m": member})


def _walk(plan: dict, out: list) -> None:
    out.append(plan)
    for child in plan.get("Plans", []) or []:
        _walk(child, out)


@pytest.mark.anyio
async def test_the_answers_are_the_same_the_person_first_then_the_agent_in_one_room():
    from app.services.onboarding_activation import get_first_instruction_conversation_id, is_org_first_roundtrip_done

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
            other = await _seed(s)
            human, agent = d["admin_om"], d["agent_id"]
            agent_only = await _room(s, d, "agent only")
            await _line(s, agent_only, agent, 50)
            agent_first = await _room(s, d, "agent before the person")
            await _line(s, agent_first, agent, 40)
            await _line(s, agent_first, human, 30)
            human_only = await _room(s, d, "person only")
            await _line(s, human_only, human, 20)
            two_people = await _room(s, d, "two people talking")  # a person's line followed by ANOTHER PERSON's line is no round trip
            await _line(s, two_people, human, 25)
            await _line(s, two_people, d["member_om"], 24)
            await s.commit()
            assert await is_org_first_roundtrip_done(s, d["org_id"]) is False, "no room has a person's line followed by an agent's line"
            # another organization's round trip is not this one's
            theirs = await _room(s, other, "theirs")
            await _line(s, theirs, other["admin_om"], 20)
            await _line(s, theirs, other["agent_id"], 10)
            await s.commit()
            assert await is_org_first_roundtrip_done(s, d["org_id"]) is False
            assert await is_org_first_roundtrip_done(s, other["org_id"]) is True
            # the round trip in a room of this organization: the person writes, then the agent answers
            late = await _room(s, d, "round trip late")
            await _participant(s, late, human)
            await _line(s, late, human, 15)
            await _line(s, late, agent, 5)
            early = await _room(s, d, "round trip early")
            await _participant(s, early, human)
            await _line(s, early, human, 100)
            await _line(s, early, agent, 90)
            not_mine = await _room(s, d, "round trip the requester is not in")
            await _line(s, not_mine, human, 200)
            await _line(s, not_mine, agent, 190)
            await s.commit()
            assert await is_org_first_roundtrip_done(s, d["org_id"]) is True
            # the deeplink: of the rooms the requester is in, the one holding the EARLIEST agent line after a person's line
            assert await get_first_instruction_conversation_id(s, d["org_id"], d["admin_user"]) == early
            # a requester who is in none of them → falls through to the next rule (a DM with an agent), which this world has none of
            assert await get_first_instruction_conversation_id(s, d["org_id"], d["member_user"]) is None
    finally:
        await engine.dispose()


async def _big_world(Session):
    """the organization asked about (3 rooms of agent-only lines → NO round trip) and several others whose lines are interleaved in time (the way a server's rooms are)"""
    from sqlalchemy import text

    async with Session() as s:
        focus = await _seed(s)
        for i in range(3):
            room = await _room(s, focus, f"focus {i}")
            for m in range(20):
                await _line(s, room, focus["agent_id"], m + 1)
        await s.commit()
        for _ in range(OTHER_ORGS):
            o = await _seed(s)
            rooms = [await _room(s, o, "big") for _ in range(ROOMS_PER_OTHER)]
            await s.commit()
            await s.execute(text(
                "INSERT INTO conversation_messages (id, conversation_id, sender_id, content, created_at) "
                "SELECT gen_random_uuid(), (CAST(:cs AS uuid[]))[1 + g % :n], CASE WHEN g % 7 = 0 THEN CAST(:h AS uuid) ELSE CAST(:a AS uuid) END, 'x', now() - (g || ' seconds')::interval FROM generate_series(1, :tot) g"),
                {"cs": [str(r) for r in rooms], "n": ROOMS_PER_OTHER, "h": str(o["admin_om"]), "a": str(o["agent_id"]), "tot": LINES_PER_OTHER})
            await s.commit()
        await s.execute(text("ANALYZE conversation_messages"))
        await s.execute(text("ANALYZE conversations"))
        await s.commit()
    return focus


async def _explain_the_statement_a_call_sends(engine, Session, call):
    """run `call(session)`, catch the statement it sends on `conversation_messages`, EXPLAIN (ANALYZE, BUFFERS) it with its own parameters → (rows read from conversation_messages, buffers, plan)"""
    from sqlalchemy import event

    caught: list = []

    def _grab(conn, cursor, statement, parameters, context, executemany):
        if "conversation_messages" in statement and statement.lstrip().upper().startswith("SELECT"):
            caught.append((statement, parameters))

    event.listen(engine.sync_engine, "before_cursor_execute", _grab)
    try:
        async with Session() as s:
            await call(s)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _grab)
    assert caught, "the call sent no statement on conversation_messages"
    statement, parameters = caught[-1]
    return await _explain(engine, statement, parameters)


async def _explain(engine, statement, parameters):
    async with engine.connect() as conn:
        raw = (await conn.exec_driver_sql(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {statement}", parameters)).scalar_one()
    plan = (json.loads(raw) if isinstance(raw, str) else raw)[0]["Plan"]
    nodes: list = []
    _walk(plan, nodes)
    read = sum(n.get("Actual Rows", 0) * n.get("Actual Loops", 1) for n in nodes if n["Node Type"] in ("Seq Scan", "Index Scan", "Index Only Scan", "Bitmap Heap Scan") and n.get("Relation Name") == "conversation_messages")
    seq = [n for n in nodes if n["Node Type"] == "Seq Scan" and n.get("Relation Name") == "conversation_messages"]
    buffers = plan.get("Shared Hit Blocks", 0) + plan.get("Shared Read Blocks", 0)
    return read, seq, buffers, plan


@pytest.mark.anyio
async def test_an_organization_without_a_round_trip_reads_a_handful_of_lines_not_the_servers_table():
    from app.services.onboarding_activation import is_org_first_roundtrip_done

    engine, Session = await _session_factory()
    try:
        focus = await _big_world(Session)
        read, seq, buffers, plan = await _explain_the_statement_a_call_sends(engine, Session, lambda s: is_org_first_roundtrip_done(s, focus["org_id"]))
        total = OTHER_ORGS * LINES_PER_OTHER
        assert not seq, f"the statement reads conversation_messages with a sequential scan ({plan['Node Type']}) — the whole table of {total}+ lines"
        assert read <= 400, f"the statement read {read} lines of conversation_messages for an organization of 60 lines (the other organizations hold {total})"
        assert buffers < 600, f"{buffers} buffers touched"
    finally:
        await engine.dispose()


async def _old_is_org_first_roundtrip_done(db, org_id):
    """the function as it was before this story (kept as written: `conversation_messages` first, the organization last)"""
    from sqlalchemy import select
    from sqlalchemy.orm import aliased

    from app.models.conversation import Conversation, ConversationMessage
    from app.models.team import TeamMember
    from app.services.onboarding_activation import _is_human_member

    HumanMsg = aliased(ConversationMessage)
    AgentSender = aliased(TeamMember)
    human_before = (
        select(HumanMsg.id)
        .where(HumanMsg.conversation_id == ConversationMessage.conversation_id, _is_human_member(HumanMsg.sender_id), HumanMsg.created_at < ConversationMessage.created_at)
        .exists()
    )
    stmt = (
        select(ConversationMessage.id)
        .join(AgentSender, AgentSender.id == ConversationMessage.sender_id)
        .join(Conversation, Conversation.id == ConversationMessage.conversation_id)
        .where(Conversation.org_id == org_id, AgentSender.type == "agent", human_before)
        .limit(1)
    )
    return (await db.execute(stmt)).first() is not None


@pytest.mark.anyio
async def test_the_old_statement_reads_the_table_for_the_same_question():
    """the discriminating half: the statement as it was before this story, asked for the same organization in the same world, reads the other organizations' lines (so the test above fails without the fix)"""
    engine, Session = await _session_factory()
    try:
        focus = await _big_world(Session)
        read, seq, buffers, plan = await _explain_the_statement_a_call_sends(engine, Session, lambda s: _old_is_org_first_roundtrip_done(s, focus["org_id"]))
        assert read >= 2000 or seq, f"the old statement read only {read} lines — this world does not show the defect (the planner started at the organization)"
    finally:
        await engine.dispose()
