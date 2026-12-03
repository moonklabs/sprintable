"""story 5120 — how many database statements the hot paths run: PINNED (the budget), so that making them cheaper lowers a number a test holds, and making them dearer fails.

dev 12-03: every statement is a round trip to the database (≈ 1 ms on dev, 0.15 ms locally) and a status change runs ~128 of them — measured by adding a per-statement latency to the same call:
0 ms → 51 ms handler · 1 ms → 280 · 2.3 ms → 537. Three paths, each counted by a `before_cursor_execute` hook on the real engine:
  1. ONE status change by an agent through the real route (`update_story_status`) — the handler AND the background tasks that run after it
  2. ONE status-changed card (`publish_preset_event`, no room blocked) — the server's own notice
  3. ONE chat message a person sends into a room with an agent in it (`POST /api/v2/conversations/{id}/messages`) — every send passes the same `send_message_core`
The numbers are the EXACT measured counts of the CURRENT code (a statement count is deterministic for the same code): a path that gets dearer by ONE statement fails, and each reduction of story 5120 is held by its ceiling — putting it back is RED
(a ceiling that is not lowered after a reduction is a number nobody holds).
"""
from __future__ import annotations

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

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]

# ── the budgets (statements): the EXACT measured count of the steady call — a count is deterministic for the same code (three runs gave [131, 126, 134] · [95] · [99]), so there is no margin: one statement more FAILS, and putting a reduction back is RED.
#    Before story 5120's first reductions: status change 134–142 · card 99 · person's send 102. After the first reductions: 134 (the third change of a sequence; the first two are 131 and 126) · 95 · 99. After the depth is read once per send (the server's publisher neutral, its marker in the same read): 133 (130 · 125) · 94 · 99 ──
STATUS_CHANGE_STATEMENTS_MAX = 126  # was 133: a send reads its room once (participants · who lacks the project · member types), see test_5120_room_snapshot_realdb
STATUS_CARD_STATEMENTS_MAX = 87  # was 94
HUMAN_SEND_STATEMENTS_MAX = 92  # was 99


class _Counter:
    def __init__(self, engine):
        from sqlalchemy import event

        self.engine = engine
        self.statements: list[str] = []
        self._fn = lambda conn, cursor, statement, parameters, context, executemany: self.statements.append(" ".join(statement.split())[:160])
        event.listen(engine.sync_engine, "before_cursor_execute", self._fn)

    def stop(self) -> list[str]:
        from sqlalchemy import event

        event.remove(self.engine.sync_engine, "before_cursor_execute", self._fn)
        return self.statements


async def _event_room_with_first_card(Session, d):
    """the room the status-changed card goes to is made by the first card (as in production: the first status change of a project)"""
    from app.routers.events import publish_preset_event

    async with Session() as db:
        await publish_preset_event(db, d["org_id"], "preset.work.status_changed", {
            "work_item_type": "story", "work_item_id": str(d["story_id"]), "from_status": "backlog", "to_status": "in-progress", "changed_by_member_id": str(d["agent_id"]),
        })
        await db.commit()


@pytest.mark.anyio
async def test_one_status_change_by_an_agent_runs_at_most_this_many_statements(capsys):
    from fastapi import BackgroundTasks

    from app.dependencies.auth import AuthContext
    from app.repositories.story import StoryRepository
    from app.routers.stories import update_story_status
    from app.schemas.story import StoryStatusUpdate

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        await _event_room_with_first_card(Session, d)
        auth = AuthContext(user_id=str(d["agent_id"]), email=None, claims={"app_metadata": {"api_key_id": str(uuid.uuid4())}}, org_id=str(d["org_id"]))
        counts = []
        for to in ("in-progress", "ready-for-dev", "in-review"):  # the first change of a story pays one-off set-up; the ceiling is for a steady one
            counter = _Counter(engine)
            bg = BackgroundTasks()
            async with Session() as db:
                await update_story_status(d["story_id"], StoryStatusUpdate(status=to), bg, repo=StoryRepository(db, d["org_id"]), db=db, auth=auth)
                await db.commit()
            await bg()
            counts.append(len(counter.stop()))
        with capsys.disabled():
            print(f"\n[5120 budget] status change by an agent: statements per call {counts}")
        assert counts[-1] <= STATUS_CHANGE_STATEMENTS_MAX, f"{counts[-1]} statements for one status change (budget {STATUS_CHANGE_STATEMENTS_MAX})"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_one_status_changed_card_runs_at_most_this_many_statements(capsys):
    from app.routers.events import publish_preset_event

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        await _event_room_with_first_card(Session, d)
        counts = []
        for to in ("ready-for-dev", "in-review", "in-progress"):
            counter = _Counter(engine)
            async with Session() as db:
                await publish_preset_event(db, d["org_id"], "preset.work.status_changed", {
                    "work_item_type": "story", "work_item_id": str(d["story_id"]), "from_status": "backlog", "to_status": to, "changed_by_member_id": str(d["agent_id"]),
                }, skip_if_room_blocked=True)
                await db.commit()
            counts.append(len(counter.stop()))
        with capsys.disabled():
            print(f"\n[5120 budget] one status-changed card: statements per call {counts}")
        assert counts[-1] <= STATUS_CARD_STATEMENTS_MAX, f"{counts[-1]} statements for one card (budget {STATUS_CARD_STATEMENTS_MAX})"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_one_chat_message_a_person_sends_runs_at_most_this_many_statements(capsys):
    from app.main import app
    from app.models.conversation import Conversation, ConversationParticipant

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
            room = Conversation(id=uuid.uuid4(), org_id=d["org_id"], project_id=d["project_id"], type="group", title="a room with an agent")
            s.add(room)
            await s.commit()
            for mid in (d["admin_om"], d["member_om"], d["agent_id"]):
                s.add(ConversationParticipant(conversation_id=room.id, member_id=mid))
            await s.commit()
        counts = []
        for i in range(3):
            await _act_as(app, Session, d["admin_user"], d["org_id"], project_id=d["project_id"])
            counter = _Counter(engine)
            async with _client_for(app) as c:
                r = await c.post(f"/api/v2/conversations/{room.id}/messages", json={"content": f"hello {i}", "mentioned_ids": [str(d["agent_id"])] if i else []})
            assert r.status_code == 201, r.text
            counts.append(len(counter.stop()))
        with capsys.disabled():
            print(f"\n[5120 budget] one chat message from a person (room: 2 people + 1 agent): statements per call {counts}")
        assert counts[-1] <= HUMAN_SEND_STATEMENTS_MAX, f"{counts[-1]} statements for one chat message (budget {HUMAN_SEND_STATEMENTS_MAX})"
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()
