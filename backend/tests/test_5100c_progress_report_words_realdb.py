"""story 5100 (다) — the card `sprintable_send_progress_report` sends is drawn ONCE: real database, real HTTP route.

PO 12-02 (6178 review): the tool sent `content=headline` AND a first block `header(headline)`. Words an agent gives are its OWN — the send route marks them `summary_filled: False`, the read payload says `words_are_summary: false`, and the room draws them
beside the card: a person saw the same head twice (a line + the card's title). With NO words of its own the server writes the message's words (the card's summary) and marks them `summary_filled: True` — the room draws the card alone and the list preview is the
card's summary. So the tool sends `content=""`.

Red when: the tool puts the headline (or any words) in `content` again · the route stops filling the words for a card with no words · the stored marker or the payload flag disagree with it. The tool is run for real (its own function) and its payload goes through the real send route
(`POST /api/v2/conversations/{id}/messages`), so a change on EITHER side shows up here."""
from __future__ import annotations

import json
from unittest.mock import patch

import pytest
from sqlalchemy import text

from app.services.chat_blocks import summary_text
from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.progress_report import SendProgressReportInput, build_report_blocks, send_progress_report
from tests.test_4846_ac14_room_reads_realdb import _as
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


def _data(r):
    body = r.json()
    return body.get("data") or body


HEAD = "오늘 스토리 현황"
ITEMS = [{"label": "backlog", "status": "pending", "percent": 0, "detail": "대기 1건"}, {"label": "in-progress", "status": "active", "percent": 40}, {"label": "done", "status": "done"}]
STATS = [{"label": "전체", "value": 12}, {"label": "완료율", "value": "95%"}]


async def _stored(Session, mid):
    async with Session() as s:
        row = (await s.execute(text("SELECT content, metadata FROM conversation_messages WHERE id = :m"), {"m": mid})).one()
    return row[0], (row[1] or {})


async def test_the_tool_sends_no_words_of_its_own_and_the_server_writes_them_so_the_card_is_drawn_alone():
    engine, Session, w = await _world()
    try:
        sent: dict = {}

        async def through_the_real_route(path, *, json=None, **_kw):  # (the MCP client's `post_full`, answered by the real send route as the agent in the room)
            sent["json"] = json
            r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"mentioned_ids": [], **json})
            sent["status"] = r.status_code
            return r.json()

        with patch.object(chat_mod.client, "post_full", new=through_the_real_route):
            out = await send_progress_report(SendProgressReportInput(conversation_id=str(w.r_human), headline=HEAD, items=ITEMS, stats=STATS))
        assert sent["status"] in (200, 201), out[0].text
        assert sent["json"]["content"] == ""  # (the tool's side)
        answer = json.loads(out[0].text)
        mid = answer["id"]
        assert answer["words_are_summary"] is True, answer  # (the route's side — what the room reads to decide whether to draw words beside the card)
        content, meta = await _stored(Session, mid)
        blocks = build_report_blocks(SendProgressReportInput(conversation_id=str(w.r_human), headline=HEAD, items=ITEMS, stats=STATS))
        assert meta["summary_filled"] is True and content in (summary_text(meta["blocks"], "ko"), summary_text(meta["blocks"], "en"))  # (the words the SERVER wrote, in the room's language)
        assert [b["type"] for b in meta["blocks"]] == [b["type"] for b in blocks] == ["header", "stat", "progress"]
        assert HEAD in content  # the list preview is the card's summary, and it starts from the one headline
        # a person reading the room sees the same flag
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        row = [m for m in (listed.json().get("data") or listed.json()) if m["id"] == mid][0]
        assert row["words_are_summary"] is True and row["blocks"][0] == {"type": "header", "text": HEAD}, row
    finally:
        await engine.dispose()


async def test_the_same_card_with_the_headline_as_content_is_the_agents_own_words_drawn_beside_it_the_old_shape():
    """what the tool did before this fix, sent through the same route: the flag is false — the room draws the headline once as the message's words and once as the card's title"""
    engine, Session, w = await _world()
    try:
        blocks = build_report_blocks(SendProgressReportInput(conversation_id=str(w.r_human), headline=HEAD, items=ITEMS, stats=STATS))
        r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": HEAD, "mentioned_ids": [], "blocks": blocks})
        assert r.status_code in (200, 201), r.text
        assert _data(r)["words_are_summary"] is False
        content, meta = await _stored(Session, _data(r)["id"])
        assert content == HEAD and meta["summary_filled"] is False
    finally:
        await engine.dispose()
