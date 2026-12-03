"""story 5120 — the status-changed notice (`publish_preset_event(..., skip_if_room_blocked=True)`, asked for by `emit_story_status_changed`) does not build and send a card into a room whose flood block (circuit breaker) is OPEN.

Prod 12-03: an agent changing story statuses ~8 times a minute made every change build the status-changed card and enter `send_message_core` for a blocked room — 22 queries,
a 423, an exception with its traceback in the log — and tried again at the next change. Now, when asked to (`skip_if_room_blocked=True`), the preset entry asks the room's block FIRST (the same two
calls the send path makes: `get_open_circuit_breaker_id` · `release_if_quiet` — so an `auto` organisation's quiet block is still closed there) and goes no further. Every OTHER caller keeps what a
blocked room always did: the 423 (`loop_measure_due` marks a row notified when the call returns without an exception — a silent skip there would lose its notice). Real PG.
"""
from __future__ import annotations

import logging
import os
import uuid

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="real PG (PARITY/ALEMBIC_DATABASE_URL) needed")]

# the same call with the room blocked cost 62 queries before this story (15 to find the room, 7 inside send_message_core, the rest the caller's own) and
# 127 unblocked; the skip stops after the room is found and asked. The ceiling is the measured count with a margin — a regression that builds the card again is far above it.
QUERIES_PRESET_CALL_ON_A_BLOCKED_ROOM_MAX = 30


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


async def _world():
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.models.member import Member
    from app.models.organization import Organization
    from app.models.pm import Story
    from app.models.project import Project
    from app.models.project_access import ProjectAccess

    engine = create_async_engine(_async_url())
    Session = async_sessionmaker(engine, expire_on_commit=False)
    async with Session() as s:
        org = Organization(id=uuid.uuid4(), name="O", slug=f"o-{uuid.uuid4().hex[:8]}")
        s.add(org)
        await s.commit()
        project = Project(id=uuid.uuid4(), org_id=org.id, name="P")
        s.add(project)
        await s.commit()
        human = Member(id=uuid.uuid4(), org_id=org.id, type="human", name="Human")
        agent = Member(id=uuid.uuid4(), org_id=org.id, type="agent", name="Agent")
        s.add_all([human, agent])
        await s.commit()
        s.add_all([
            ProjectAccess(id=uuid.uuid4(), project_id=project.id, member_id=human.id, permission="granted"),
            ProjectAccess(id=uuid.uuid4(), project_id=project.id, member_id=agent.id, permission="granted"),
        ])
        await s.commit()
        story = Story(id=uuid.uuid4(), org_id=org.id, project_id=project.id, title="S", status="in-progress", assignee_id=human.id)
        s.add(story)
        await s.commit()
    return engine, Session, {"org": org.id, "project": project.id, "story": story.id, "agent": agent.id}


def _payload(w, to_status="in-review"):
    return {"work_item_type": "story", "work_item_id": str(w["story"]), "from_status": "in-progress", "to_status": to_status, "changed_by_member_id": str(w["agent"])}


async def _publish(Session, w, to_status="in-review", *, skip=False):
    from app.routers.events import publish_preset_event

    async with Session() as db:
        result = await publish_preset_event(db, w["org"], "preset.work.status_changed", _payload(w, to_status), skip_if_room_blocked=skip)
        await db.commit()
    return result


async def _messages(Session, w) -> int:
    from sqlalchemy import func, select

    from app.models.conversation import Conversation, ConversationMessage

    async with Session() as s:
        return (await s.execute(
            select(func.count()).select_from(ConversationMessage).join(Conversation, Conversation.id == ConversationMessage.conversation_id).where(Conversation.org_id == w["org"])
        )).scalar_one()


async def _rooms(Session, w) -> list:
    from sqlalchemy import select

    from app.models.conversation import Conversation

    async with Session() as s:
        return list((await s.execute(select(Conversation.id, Conversation.project_id).where(Conversation.org_id == w["org"]))).all())


async def _block_the_rooms(Session, w):
    from app.models.chain_circuit_breaker import ChainCircuitBreaker

    rooms = await _rooms(Session, w)
    assert rooms, "the first (unblocked) publish makes the room"
    async with Session() as s:
        for cid, pid in rooms:
            s.add(ChainCircuitBreaker(id=uuid.uuid4(), org_id=w["org"], conversation_id=cid, project_id=pid))
        await s.commit()
    return rooms


@pytest.mark.anyio
async def test_an_unblocked_room_still_gets_the_card():
    engine, Session, w = await _world()
    try:
        first = await _publish(Session, w)
        assert first is not None and not first.get("skipped"), "the card is made and sent as before"
        assert await _messages(Session, w) >= 1
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_a_blocked_room_is_skipped_before_anything_is_built_or_sent(caplog):
    from sqlalchemy import event

    engine, Session, w = await _world()
    try:
        await _publish(Session, w)  # the room (and the system publisher) are made by the first call
        await _block_the_rooms(Session, w)
        before = await _messages(Session, w)

        seen: list[str] = []

        @event.listens_for(engine.sync_engine, "before_cursor_execute")
        def _count(conn, cursor, statement, parameters, context, executemany):
            seen.append(statement)

        with caplog.at_level(logging.INFO):
            result = await _publish(Session, w, "done", skip=True)
        event.remove(engine.sync_engine, "before_cursor_execute", _count)

        assert result is None, "a skipped notice is «nothing to do», as for a definition that is off"
        assert await _messages(Session, w) == before, "no message was written"
        assert not any("conversation_messages" in s and s.lstrip().upper().startswith("INSERT") for s in seen)
        assert len(seen) <= QUERIES_PRESET_CALL_ON_A_BLOCKED_ROOM_MAX, f"{len(seen)} queries: the card was built / sent again"
        assert not [r for r in caplog.records if r.exc_info], "no exception with a traceback is logged (the 423 is never raised)"
        assert any("preset event skipped" in r.getMessage() for r in caplog.records), "the skip says so (one info line)"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_an_auto_release_organisation_whose_block_went_quiet_is_not_left_blocked(monkeypatch):
    """`release_if_quiet` is the one place an `auto` block is closed (the send path's 423): the skip asks it too, and when it closes the block the card goes out."""
    from app.services import chain_escalation

    engine, Session, w = await _world()
    try:
        await _publish(Session, w)
        await _block_the_rooms(Session, w)
        before = await _messages(Session, w)

        async def _quiet_now(db, *, org_id, conversation_id):
            await chain_escalation._auto_close_circuit_breaker(db, conversation_id, reason="test: quiet", breaker_id=await chain_escalation.get_open_circuit_breaker_id(db, conversation_id))
            return True

        monkeypatch.setattr(chain_escalation, "release_if_quiet", _quiet_now)
        result = await _publish(Session, w, "done", skip=True)
        assert result is not None and not result.get("skipped")
        assert await _messages(Session, w) == before + 1, "the block was closed by the quiet check and the card was sent"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_without_the_flag_a_blocked_room_still_answers_423_to_its_caller():
    """the default is the old behaviour: `loop_measure_due` (and the gate / assignment / recipe callers) treat «no exception» as «sent» — a blocked room must keep raising for them"""
    from fastapi import HTTPException

    engine, Session, w = await _world()
    try:
        await _publish(Session, w)
        await _block_the_rooms(Session, w)
        before = await _messages(Session, w)
        with pytest.raises(HTTPException) as caught:
            await _publish(Session, w, "done")  # skip=False — the default
        assert caught.value.status_code == 423 and caught.value.detail["code"] == "CIRCUIT_BREAKER_OPEN"
        assert await _messages(Session, w) == before
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_the_status_change_call_site_asks_for_the_skip(monkeypatch, caplog):
    """the REAL caller: `emit_story_status_changed` for a blocked room never reaches `send_message_core` and logs no «자동발행 실패» (the old path raised 423 into its except and logged a traceback)"""
    from sqlalchemy import select

    from app.models.pm import Story
    from app.routers import conversations as conv_mod
    from app.services.story_status_events import emit_story_status_changed

    engine, Session, w = await _world()
    try:
        await _publish(Session, w)
        await _block_the_rooms(Session, w)
        before = await _messages(Session, w)
        entered: list = []
        original = conv_mod.send_message_core

        async def _spy(*a, **k):
            entered.append(1)
            return await original(*a, **k)

        monkeypatch.setattr(conv_mod, "send_message_core", _spy)
        with caplog.at_level(logging.INFO):
            async with Session() as db:
                story = (await db.execute(select(Story).where(Story.id == w["story"]))).scalar_one()
                old = story.status
                story.status = "in-review"
                await emit_story_status_changed(db, w["org"], story, old, actor_id=w["agent"], actor_type="agent")
                await db.commit()
        assert not entered, "the status-changed notice entered the send path of a blocked room"
        assert await _messages(Session, w) == before
        assert not [r for r in caplog.records if "자동발행 실패" in r.getMessage()], "the preset publish did not fail — it was skipped"
        assert any("preset event skipped" in r.getMessage() for r in caplog.records)
    finally:
        await engine.dispose()


def test_the_skip_is_off_by_default_for_the_entry_and_for_the_core():
    import inspect

    from app.routers.events import _publish_registry_event_core, publish_preset_event

    assert inspect.signature(publish_preset_event).parameters["skip_if_room_blocked"].default is False
    assert inspect.signature(_publish_registry_event_core).parameters["skip_if_room_blocked"].default is False
