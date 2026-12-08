"""story 5167 — the activation checklist read costs the organization's PEOPLE and AGENTS, never its lines.

dev 12-08 (3 326 rooms · 157 913 lines of the organization · 167 237 in the table): the deeplink room's statement took 1 778 ms (the version before it did not finish in 60 s — prod's 57014 on
GET /api/v2/activation/checklist). Two causes, both in how a line's SENDER was judged: (1) «is the sender a person?» was two subqueries run for every line the planner looked at, so a room where no
person ever wrote was read to its end; (2) «is the sender an agent?» joined the `team_members` VIEW (members ⋈ project_access ∪ agent profiles) to the lines, which the planner answered by reading
the organization's lines and hashing them. Now the organization's person ids and agent ids are read once (a few dozen each) and the line queries say `sender_id IN (…)`: a room without a person's
line is a few probes of `ix_conversation_messages_conv_sender`. And a request asks the first round trip ONCE (it asked up to three times).

Real PG, judged by EXPLAIN (ANALYZE) of the statement the function sends (not a copy) and by the statements a request sends."""
from __future__ import annotations

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _session_factory,
    anyio_backend,  # noqa: F401
)
from tests.test_5120_roundtrip_org_first_realdb import (
    BIG_ROOM_LINES,
    _big_world,
    _explain_the_statement_a_call_sends,
    _line,
    _participant,
    _room,
    _tree,
    _walk,
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]


def _examined(plan: dict) -> int:
    """lines of conversation_messages looked at (returned or filtered away) by the plan"""
    nodes: list = []
    _walk(plan, nodes)
    return sum((n.get("Actual Rows", 0) + (n.get("Rows Removed by Filter", 0) or 0)) * n.get("Actual Loops", 1) for n in nodes if n.get("Relation Name") == "conversation_messages")


@pytest.mark.anyio
async def test_a_room_where_no_person_wrote_is_not_read_to_find_that_out():
    """the organization's big agent-only room (5 000 lines): asking «is there a round trip?» must not read its lines. The old way (the earliest line whose sender is a person, tested line by line) reads all of them."""
    from app.services.onboarding_activation import is_org_first_roundtrip_done

    engine, Session = await _session_factory()
    try:
        focus = await _big_world(Session, big_room_lines=BIG_ROOM_LINES)
        _read, seq, _buffers, plan = await _explain_the_statement_a_call_sends(engine, Session, lambda s: is_org_first_roundtrip_done(s, focus["org_id"]))
        examined = _examined(plan)
        assert examined <= 100, f"{examined} lines of conversation_messages examined — the agent-only room of {BIG_ROOM_LINES} lines was read\n{_tree(plan)}"
        assert not seq, f"a sequential scan of conversation_messages\n{_tree(plan)}"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_deeplink_room_does_not_read_the_agent_only_room_nor_the_organizations_lines_through_the_view():
    """the dev statement of 1 778 ms: the requester's rooms are few, but the «sender is an agent» join through the `team_members` view made the planner hash EVERY line of the organization."""
    from app.services.onboarding_activation import get_first_instruction_conversation_id

    engine, Session = await _session_factory()
    try:
        focus = await _big_world(Session, big_room_lines=BIG_ROOM_LINES)
        async with Session() as s:
            mine = await _room(s, focus, "mine")
            await _participant(s, mine, focus["admin_om"])
            await _line(s, mine, focus["admin_om"], 15)
            await _line(s, mine, focus["agent_id"], 5)
            await s.commit()
            assert await get_first_instruction_conversation_id(s, focus["org_id"], focus["admin_user"]) == mine
        _read, seq, _buffers, plan = await _explain_the_statement_a_call_sends(engine, Session, lambda s: get_first_instruction_conversation_id(s, focus["org_id"], focus["admin_user"]))
        examined = _examined(plan)
        assert examined <= 100, f"{examined} lines of conversation_messages examined to choose among the requester's one room of 2 lines (the organization holds {BIG_ROOM_LINES}+)\n{_tree(plan)}"
        assert not seq, f"a sequential scan of conversation_messages\n{_tree(plan)}"
    finally:
        await engine.dispose()


async def _count_line_statements(engine, Session, call) -> int:
    """how many statements `call(session)` sends that read `conversation_messages`"""
    from sqlalchemy import event

    seen: list[str] = []

    def _grab(conn, cursor, statement, parameters, context, executemany):
        if "conversation_messages" in statement:
            seen.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", _grab)
    try:
        async with Session() as s:
            await call(s)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _grab)
    return len(seen)


@pytest.mark.anyio
async def test_a_checklist_read_asks_the_first_round_trip_once():
    """it asked up to three times (for «agent connected», for «first round trip», for the deeplink's room). With a round trip: once for the whole organization + once to pick the requester's room.
    Without one: once — no room of the requester can hold a round trip, so none is looked for."""
    from app.models.user import User
    from app.services.onboarding_activation import get_activation_state

    engine, Session = await _session_factory()
    try:
        focus = await _big_world(Session)
        async with Session() as s:   # the checklist is judged for the organization the requester OWNS
            from sqlalchemy import text

            await s.execute(text("UPDATE org_members SET role = 'owner' WHERE id = :i"), {"i": focus["admin_om"]})
            await s.commit()

        async def ask(s):
            user = await s.get(User, focus["admin_user"])
            return await get_activation_state(s, user, requested_org_id=focus["org_id"])

        async with Session() as s:
            first = await ask(s)
        assert first["steps"]["first_roundtrip"] is False
        assert await _count_line_statements(engine, Session, ask) == 1, "no round trip in the organization: ONE statement on the lines"

        async with Session() as s:
            mine = await _room(s, focus, "mine")
            await _participant(s, mine, focus["admin_om"])
            await _line(s, mine, focus["admin_om"], 15)
            await _line(s, mine, focus["agent_id"], 5)
            await s.commit()
        async with Session() as s:
            again = await ask(s)
        assert again["steps"]["first_roundtrip"] is True
        assert again["first_instruction_conversation_id"] == str(mine)
        assert await _count_line_statements(engine, Session, ask) == 2, "a round trip: one statement for the organization, one to pick the requester's room"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_organizations_person_ids_and_the_one_id_person_rule_say_the_same():
    """«a person» is judged in ONE place (`member_resolver._human_row_filters`): `is_human_member_condition` asks it of one id, `org_human_member_ids` lists the organization's people from the same filters.
    Change the rule in one and not the other and this goes red — a soft-deleted org_member is no person in either."""
    import uuid

    from sqlalchemy import literal, select
    from sqlalchemy.dialects.postgresql import UUID

    from app.models.member import Member
    from app.models.project import OrgMember
    from app.models.project_access import ProjectAccess
    from app.models.user import User
    from app.services.member_resolver import is_human_member_condition, org_human_member_ids
    from tests.test_5041_agent_action_realdb import _seed

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
            live_only, deleted = uuid.uuid4(), uuid.uuid4()
            for om_id, soft_deleted in ((live_only, False), (deleted, True)):   # org_members rows with no members / team_members row at all
                uid = uuid.uuid4()
                s.add(User(id=uid, email=f"u-{uid.hex[:8]}@test.com", hashed_password="x"))
                await s.commit()
                om = OrgMember(id=om_id, org_id=d["org_id"], user_id=uid, role="member")
                if soft_deleted:
                    from datetime import datetime, timezone

                    om.deleted_at = datetime.now(timezone.utc)
                s.add(om)
                await s.commit()
            # a person who exists ONLY as a legacy `team_members` human (a `members` row of type human with project access, no org_members row)
            legacy_only = uuid.uuid4()
            s.add(Member(id=legacy_only, org_id=d["org_id"], type="human", name="Legacy Person", is_active=True))
            await s.commit()
            s.add(ProjectAccess(id=uuid.uuid4(), project_id=d["project_id"], member_id=legacy_only, permission="granted", role="member"))
            await s.commit()
            other = await _seed(s)   # another organization's people are not this organization's
            listed = await org_human_member_ids(s, d["org_id"])
            expected = {d["admin_om"]: True, d["member_om"]: True, live_only: True, legacy_only: True, deleted: False, d["agent_id"]: False}
            for member_id, is_person in expected.items():
                asked = (await s.execute(select(literal(1)).where(is_human_member_condition(literal(member_id, UUID(as_uuid=True)))))).first() is not None
                assert asked is is_person, f"is_human_member_condition({member_id}) = {asked}, expected {is_person}"
            # the list is exactly this organization's people — each legacy source needed (`legacy_only`), no soft-deleted one, nobody of another organization
            assert set(listed) == {m for m, is_person in expected.items() if is_person}, f"org_human_member_ids = {sorted(map(str, listed))}"
            assert other["admin_om"] not in listed and other["member_om"] not in listed
    finally:
        await engine.dispose()
