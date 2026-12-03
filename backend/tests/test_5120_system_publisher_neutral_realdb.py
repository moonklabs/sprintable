"""story 5120 (a) — the server's own publisher («시스템 발행» · `runtime_type='system-publisher'`) is NEUTRAL in the agent chain depth: its lines are neither counted nor do they break the chain.

The depth (story 2608, 08-13) counts «the newest consecutive lines whose sender is an agent». The publisher (story 2791, 08-19) is a `type='agent'` member with an id, so each status-changed card it sends was counted as an agent line:
a room that holds only the server's cards looked like an agent chain, and the router's gate («chain over the cap → the agent recipients get nothing», channel_router.py) then held back the card from the AGENT it was written for
once the room held a person. NEUTRAL, not «breaks»: were a card to end the chain, agent → card → agent would start again at 0 after every card and slip past the protection. Real PG.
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

CAP = 10


async def _world(Session):
    """an organisation with a person, two agents (A · B) and the server's publisher (P); rooms are made per test"""
    from app.models.member import Member
    from app.models.project_access import ProjectAccess
    from app.routers.events import _get_or_create_system_publisher

    async with Session() as s:
        d = await _seed(s)
        b = Member(id=uuid.uuid4(), org_id=d["org_id"], type="agent", name="Agent B", is_active=True, owner_member_id=d["admin_om"])
        s.add(b)
        await s.commit()
        s.add(ProjectAccess(id=uuid.uuid4(), project_id=d["project_id"], member_id=b.id, permission="granted", role="member"))
        await s.commit()
        pub = await _get_or_create_system_publisher(s, d["org_id"])
        await s.commit()
    return {**d, "agent_b": b.id, "publisher": pub.id}


async def _room(s, d, *, kind="group", participants=()):
    from sqlalchemy import text

    cid = uuid.uuid4()
    await s.execute(text("INSERT INTO conversations (id, org_id, project_id, type, title) VALUES (:i, :o, :p, :k, 'room')"), {"i": cid, "o": d["org_id"], "p": d["project_id"], "k": kind})
    for m in participants:
        await s.execute(text("INSERT INTO conversation_participants (id, conversation_id, member_id) VALUES (gen_random_uuid(), :c, :m)"), {"c": cid, "m": m})
    return cid


async def _lines(s, room, senders):
    """`senders` oldest → newest: one line each, a second apart; returns the ids in the same order"""
    from sqlalchemy import text

    ids = []
    n = len(senders)
    for i, sender in enumerate(senders):
        mid = uuid.uuid4()
        ids.append(mid)
        await s.execute(text("INSERT INTO conversation_messages (id, conversation_id, sender_id, content, created_at) VALUES (:i, :c, :s, 'x', now() - make_interval(secs => :ago))"),
                        {"i": mid, "c": room, "s": sender, "ago": float(n - i)})
    return ids


async def _depth(Session, room, **kw):
    from app.services.chain_depth import compute_agent_chain_depth

    async with Session() as s:
        return await compute_agent_chain_depth(s, room, max_scan=CAP, **kw)


@pytest.mark.anyio
async def test_a_room_of_only_the_servers_cards_is_no_agent_chain():
    engine, Session = await _session_factory()
    try:
        d = await _world(Session)
        async with Session() as s:
            room = await _room(s, d)
            await _lines(s, room, [d["publisher"]] * 60)
            await s.commit()
        assert await _depth(Session, room) == 0, "60 status cards are not 60 agent hops"
        # the protection itself is as it was: a real agent chain still counts (A · B · A … over the cap)
        async with Session() as s:
            chain = await _room(s, d)
            await _lines(s, chain, [d["agent_id"], d["agent_b"]] * 6)
            await s.commit()
        assert await _depth(Session, chain) == CAP + 1, "12 agent lines: the window is cap + 1 lines, all agents"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_cards_between_agents_neither_count_nor_break_the_chain_and_a_person_still_breaks_it():
    engine, Session = await _session_factory()
    try:
        d = await _world(Session)
        P, A, B, H = d["publisher"], d["agent_id"], d["agent_b"], d["admin_om"]
        async with Session() as s:
            neutral = await _room(s, d)
            await _lines(s, neutral, [A, P, B, P, A])               # oldest → newest: agent · card · agent · card · agent
            person = await _room(s, d)
            await _lines(s, person, [B, H, P, A])                   # a person's line ends the chain; the card in between is skipped
            await s.commit()
        assert await _depth(Session, neutral) == 3, "three agent lines — the cards between them are skipped, not a break (else agent → card → agent would reset at every card)"
        assert await _depth(Session, person) == 1, "the person's line stops the count; the card is skipped; only the newest agent line counts"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_depth_is_asked_once_per_send_under_a_scope_and_every_time_without_one():
    from app.services import request_memo
    from sqlalchemy import event

    engine, Session = await _session_factory()
    try:
        d = await _world(Session)
        async with Session() as s:
            room = await _room(s, d)
            await _lines(s, room, [d["agent_id"], d["agent_b"], d["agent_id"]])
            await s.commit()
        from app.services.chain_depth import compute_agent_chain_depth

        sent: list[str] = []

        def _grab(conn, cursor, statement, parameters, context, executemany):
            sent.append(statement)

        event.listen(engine.sync_engine, "before_cursor_execute", _grab)
        try:
            async with Session() as s:
                with request_memo.scope(s):
                    first = await compute_agent_chain_depth(s, room, max_scan=CAP, memo_scope=("msg", 0))
                    after_first = len(sent)
                    second = await compute_agent_chain_depth(s, room, max_scan=CAP, memo_scope=("msg", 0))
                    after_second = len(sent)
                    third = await compute_agent_chain_depth(s, room, max_scan=CAP, memo_scope=("msg", 1))  # a card was added in between: a different question
                    after_third = len(sent)
            assert first == second == third == 3
            assert after_second == after_first, "the second ask of the same send read the database again"
            assert after_third > after_second, "a different scope must ask again"
            sent.clear()
            async with Session() as s:  # no scope open (a caller outside a send): nothing is kept
                await compute_agent_chain_depth(s, room, max_scan=CAP, memo_scope=("msg", 0))
                n1 = len(sent)
                await compute_agent_chain_depth(s, room, max_scan=CAP, memo_scope=("msg", 0))
                assert len(sent) == 2 * n1, "outside a send each ask reads the database"
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", _grab)
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_agent_a_card_is_written_for_gets_it_in_a_room_that_holds_a_person_and_many_cards():
    """the second defect (a suspicion until this test): `route_message` holds back an AGENT recipient when the chain is over the cap and a person is in the room — and the servers cards counted as that chain.
    A direct room of a person and the agent, 60 earlier cards, a new card: the agent is a recipient."""
    from app.services.channel_router import route_message

    engine, Session = await _session_factory()
    try:
        d = await _world(Session)
        async with Session() as s:
            room = await _room(s, d, kind="dm", participants=[d["admin_om"], d["agent_id"]])
            ids = await _lines(s, room, [d["publisher"]] * 61)
            await s.commit()
        async with Session() as s:
            decisions = await route_message(ids[-1], s)
        got = {x.member_id for x in decisions}
        assert d["agent_id"] in got, f"the agent did not get the card: {decisions}"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_flood_block_still_counts_the_servers_cards_story_2791_guard_two(monkeypatch):
    """story 2791 P0 guard ② kept ON PURPOSE: the publisher is an agent so the flood block also stops an AUTOMATIC publish loop (cards piling up). Only the DEPTH is neutral — the velocity and the episode evaluation are
    as they were: more cards than the organisation's threshold inside its window, in a room without a person, open the block."""
    from app.models.chain_escalation_org_config import ChainEscalationOrgConfig
    from app.services import chain_escalation

    engine, Session = await _session_factory()
    try:
        d = await _world(Session)
        async with Session() as s:
            s.add(ChainEscalationOrgConfig(org_id=d["org_id"], enabled=True, window_seconds=3600, threshold=5, circuit_breaker_mode="block", circuit_breaker_release_mode="manual"))
            room = await _room(s, d, participants=[d["agent_id"]])
            await _lines(s, room, [d["publisher"]] * 8)
            await s.commit()

        async def _marker(conversation_id, *, above_threshold, ttl_seconds):  # the Redis episode marker is not under test here
            return "started" if above_threshold else "idle"

        monkeypatch.setattr(chain_escalation, "_evaluate_episode_marker", _marker)
        async with Session() as s:
            await chain_escalation.evaluate_unsupervised_chain_episode(s, org_id=d["org_id"], conversation_id=room, project_id=d["project_id"])
            await s.commit()
        async with Session() as s:
            assert await chain_escalation.get_open_circuit_breaker_id(s, room) is not None, "8 cards over a threshold of 5 did not open the block — guard ② is gone"
        # …and a quiet room of the same size does not (the threshold is what decides)
        async with Session() as s:
            quiet = await _room(s, d, participants=[d["agent_id"]])
            await _lines(s, quiet, [d["publisher"]] * 3)
            await s.commit()
        async with Session() as s:
            await chain_escalation.evaluate_unsupervised_chain_episode(s, org_id=d["org_id"], conversation_id=quiet, project_id=d["project_id"])
            await s.commit()
        async with Session() as s:
            assert await chain_escalation.get_open_circuit_breaker_id(s, quiet) is None
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_a_publisher_the_view_no_longer_shows_is_still_neutral_and_another_unknown_sender_still_breaks():
    """`team_members` shows the publisher only while it holds a project grant; when that grant is gone the view does not know it — it is then asked of the `members` anchor for that one marker.
    A sender the view does not know that is NOT the publisher keeps the old meaning: the chain breaks there."""
    from sqlalchemy import text

    from app.models.member import Member
    from app.models.project_access import ProjectAccess

    engine, Session = await _session_factory()
    try:
        d = await _world(Session)
        async with Session() as s:
            ghost = Member(id=uuid.uuid4(), org_id=d["org_id"], type="agent", name="Agent with no grant", is_active=True, owner_member_id=d["admin_om"])
            s.add(ghost)
            await s.commit()  # no project_access row: the view does not show it
            await s.execute(text("DELETE FROM project_access WHERE member_id = :m"), {"m": d["publisher"]})
            only_cards = await _room(s, d)
            await _lines(s, only_cards, [d["publisher"]] * 30)
            mixed = await _room(s, d)
            await _lines(s, mixed, [d["agent_b"], ghost.id, d["agent_id"]])   # oldest → newest: agent · unknown agent · agent
            between = await _room(s, d)
            await _lines(s, between, [d["agent_b"], d["publisher"], d["agent_id"]])   # agent · the (unseen) publisher · agent
            await s.commit()
        async with Session() as s:
            shown = (await s.execute(text("SELECT count(*) FROM team_members WHERE id IN (:p, :g)"), {"p": d["publisher"], "g": ghost.id})).scalar_one()
        assert shown == 0, "setup: the view knows neither the publisher (grant removed) nor the ghost agent"
        assert await _depth(Session, only_cards) == 0, "a publisher the view does not show is still the publisher"
        assert await _depth(Session, between) == 2, "the publisher the view does not show is neutral BETWEEN agents too (it is not an unknown sender that breaks the chain)"
        assert await _depth(Session, mixed) == 1, "the newest agent line counts, the unknown sender BREAKS the chain (as before) — the agent behind it is not reached"
    finally:
        await engine.dispose()
