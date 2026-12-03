"""story 5120 (b') — a send asks about the room's participants ONCE: same recipients as before, fewer statements.

Inside one send the same room was asked about by the router · the pre-check · the dispatch · the notification (four reads of its participant rows), by the dispatch again for «which agents lack the room's project»
(the router asked for the same members one step earlier), and by the router for the member types the chain depth had just read. The rows cannot change in a send (the sender's own join is the one write —
it drops what was kept), so they are read once and handed to each. The rules are NOT touched: each consumer still takes away what it always took away (the sender · the people who blocked them · the agents that
lack the project · a deleted agent · a muted seat); this file is the proof that the RECIPIENTS are the same, run with the memo on and with it off.
"""
from __future__ import annotations

import contextlib
import uuid

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _act_as,
    _client_for,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _seed,
    _session_factory,
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]


async def _room(Session, d) -> dict:
    """a room WITH a project; participants: the sender (admin) · a person · a person who BLOCKED the sender · an agent with the project · an agent WITHOUT it · a DELETED agent · a person who MUTED the room"""
    from datetime import datetime, timezone

    from app.models.conversation import Conversation, ConversationParticipant
    from app.models.member import Member
    from app.models.project import OrgMember
    from app.models.project_access import ProjectAccess
    from app.models.user import User
    from app.models.user_block import UserBlock
    from app.services.agent_anchor_sync import ensure_human_member

    async with Session() as s:
        people = {}
        for who in ("blocker", "muted"):
            uid = uuid.uuid4()
            s.add(User(id=uid, email=f"{who}-{uid.hex[:8]}@test.com", hashed_password="x"))
            await s.commit()
            om = OrgMember(id=uuid.uuid4(), org_id=d["org_id"], user_id=uid, role="member")
            s.add(om)
            await s.commit()
            await ensure_human_member(s, om.id)
            s.add(ProjectAccess(id=uuid.uuid4(), project_id=d["project_id"], org_member_id=om.id, member_id=om.id, permission="granted"))
            await s.commit()
            people[who] = om.id
        s.add(UserBlock(blocker_member_id=people["blocker"], blocked_member_id=d["admin_om"]))
        lacking = Member(id=uuid.uuid4(), org_id=d["org_id"], type="agent", name="Agent without the project", is_active=True, owner_member_id=d["admin_om"])
        deleted = Member(id=uuid.uuid4(), org_id=d["org_id"], type="agent", name="Deleted agent", is_active=True, owner_member_id=d["admin_om"], deleted_at=datetime.now(timezone.utc))
        s.add_all([lacking, deleted])
        await s.commit()
        s.add(ProjectAccess(id=uuid.uuid4(), project_id=d["project_id"], member_id=deleted.id, permission="granted", role="member"))
        room = Conversation(id=uuid.uuid4(), org_id=d["org_id"], project_id=d["project_id"], type="group", title="b' room")
        s.add(room)
        await s.commit()
        for mid in (d["admin_om"], d["member_om"], people["blocker"], people["muted"], d["agent_id"], lacking.id, deleted.id):
            s.add(ConversationParticipant(
                conversation_id=room.id, member_id=mid, muted_at=datetime.now(timezone.utc) if mid == people["muted"] else None,
            ))
        await s.commit()
    return {"room_id": room.id, "blocker": people["blocker"], "muted": people["muted"], "lacking": lacking.id, "deleted": deleted.id}


@contextlib.contextmanager
def _no_memo():
    """the send without its memo (the code as it was before this story's reads were shared)"""
    @contextlib.contextmanager
    def _off(_session):
        yield

    import app.services.request_memo as rm

    original = rm.scope
    rm.scope = _off
    try:
        yield
    finally:
        rm.scope = original


async def _send_and_observe(app, engine, Session, d, r, text_: str, *, memo: bool):
    from sqlalchemy import event, select

    from app.models.conversation import ConversationMessage
    from app.models.event import Event
    from app.routers.conversations import DELIVERY_DECISION_KEY

    seen: list[str] = []

    def _grab(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
        seen.append(" ".join(statement.split()))

    event.listen(engine.sync_engine, "before_cursor_execute", _grab)
    try:
        await _act_as(app, Session, d["admin_user"], d["org_id"], project_id=d["project_id"])
        ctx = contextlib.nullcontext() if memo else _no_memo()
        with ctx:
            async with _client_for(app) as c:
                resp = await c.post(f"/api/v2/conversations/{r['room_id']}/messages", json={"content": text_, "mentioned_ids": [str(d["agent_id"])]})
        assert resp.status_code == 201, resp.text
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _grab)
    message_id = uuid.UUID(resp.json()["data"]["id"])
    async with Session() as s:
        recipients = sorted(str(x) for x in (await s.execute(select(Event.recipient_id).where(Event.source_entity_id == message_id))).scalars().all())
        meta = (await s.execute(select(ConversationMessage.msg_metadata).where(ConversationMessage.id == message_id))).scalar_one()
    decision = (meta or {}).get(DELIVERY_DECISION_KEY)
    return recipients, decision, seen


async def test_the_recipients_are_the_same_with_the_memo_and_without_it_and_the_statements_fewer():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        r = await _room(Session, d)
        await _send_and_observe(app, engine, Session, d, r, "warm up", memo=True)  # a room's first send carries one-off work
        without = await _send_and_observe(app, engine, Session, d, r, "the same words", memo=False)
        with_memo = await _send_and_observe(app, engine, Session, d, r, "the same words", memo=True)
        assert with_memo[0] == without[0], "the people who get the message must not change"
        assert with_memo[1] == without[1], "the sender's own line (the delivery decision) must not change"
        # and the rules are really in play in this room (so the equality above means something)
        names = {str(d["member_om"]), str(d["agent_id"])}
        got = set(with_memo[0])
        assert names & got, f"somebody must receive it: {got}"
        for left_out in (r["blocker"], r["lacking"], r["deleted"]):
            assert str(left_out) not in got, f"{left_out} must not receive it (blocked sender · agent without the project · deleted agent)"
        assert len(with_memo[2]) < len(without[2]), (len(with_memo[2]), len(without[2]))
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


async def test_the_room_participants_are_read_once_in_a_send_and_the_joining_sender_drops_them():
    from sqlalchemy import select

    from app.models.conversation import ConversationParticipant
    from app.services import request_memo

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        r = await _room(Session, d)
        async with Session() as db:
            with request_memo.scope(db):
                first = await request_memo.room_participants(db, r["room_id"])
                again = await request_memo.room_participants(db, r["room_id"])
                assert first == again and len(first) == 7
                from app.models.member import Member  # noqa: F401  (a new participant)

                db.add(ConversationParticipant(conversation_id=r["room_id"], member_id=uuid.uuid4()))
                await db.flush()
                stale = await request_memo.room_participants(db, r["room_id"])
                assert len(stale) == 7, "what was kept is still what it was (the send says when it changes the room)"
                request_memo.forget_room_participants(db, r["room_id"])
                fresh = await request_memo.room_participants(db, r["room_id"])
                assert len(fresh) == 8, "after the send says so, the room is read again"
            # outside a scope nothing is kept
            a = await request_memo.room_participants(db, r["room_id"])
            n = (await db.execute(select(ConversationParticipant.id).where(ConversationParticipant.conversation_id == r["room_id"]))).all()
            assert len(a) == len(n) == 8
    finally:
        await engine.dispose()


async def test_whether_an_agent_lacks_the_rooms_project_is_the_same_for_any_set_it_comes_in():
    from app.services import request_memo
    from app.services.member_resolver import without_agents_lacking_the_rooms_project

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        r = await _room(Session, d)
        everyone = {d["admin_om"], d["member_om"], r["blocker"], r["muted"], d["agent_id"], r["lacking"], r["deleted"]}
        subset = everyone - {d["admin_om"]}
        async with Session() as db:
            baseline_all = await without_agents_lacking_the_rooms_project(db, r["room_id"], d["org_id"], set(everyone))
            baseline_sub = await without_agents_lacking_the_rooms_project(db, r["room_id"], d["org_id"], set(subset))
            with request_memo.scope(db):
                memo_all = await without_agents_lacking_the_rooms_project(db, r["room_id"], d["org_id"], set(everyone))
                memo_sub = await without_agents_lacking_the_rooms_project(db, r["room_id"], d["org_id"], set(subset))
                memo_none = await without_agents_lacking_the_rooms_project(db, r["room_id"], d["org_id"], set())
        assert memo_all == baseline_all and memo_sub == baseline_sub and memo_none == set()
        assert r["lacking"] not in memo_all, "the agent without the project is cut"
        assert d["agent_id"] in memo_all, "the agent with it is not"
    finally:
        await engine.dispose()


async def test_a_room_of_another_organisation_has_no_recipients_for_this_one_and_the_recipients_are_the_same_in_and_out_of_a_scope():
    from app.services import request_memo
    from app.services.member_resolver import conversation_member_ids_in_org, conversation_member_ids_of_its_org

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        r = await _room(Session, d)
        other_org = uuid.uuid4()
        async with Session() as db:
            outside_own = await conversation_member_ids_of_its_org(db, r["room_id"])
            outside_in = await conversation_member_ids_in_org(db, r["room_id"], d["org_id"])
            with request_memo.scope(db):
                inside_own = await conversation_member_ids_of_its_org(db, r["room_id"])
                inside_in = await conversation_member_ids_in_org(db, r["room_id"], d["org_id"])
                wrong_org = await conversation_member_ids_in_org(db, r["room_id"], other_org)
        assert inside_own == outside_own and inside_in == outside_in and len(inside_in) >= 5
        assert wrong_org == set(), "a room belongs to ONE organisation: asked as another, it has nobody (the join on the room's org the old query made)"
    finally:
        await engine.dispose()
