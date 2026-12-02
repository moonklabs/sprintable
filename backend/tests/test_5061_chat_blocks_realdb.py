"""story 5061 (K1) — an AGENT sends a list of blocks in one message: validated · stored as `msg_metadata['blocks']` · served on every read · the words filled with a summary — on a real database and the real HTTP routes.

Red when: an agent's blocks are not kept / not served (the send's answer · the list read) · a PERSON can write blocks (403) · a list outside the closed vocabulary is stored (422 naming the block) · a block pointing at an object the
agent may not see (another project's story · a story that does not exist) is stored (422 naming the block — never a card of it) · the same pointer inside a progress item is not checked · the agent's own words are replaced by
the summary (only an EMPTY content is filled) · a message without blocks changes · a stored value that no longer fits is served as blocks (it must be none) · a deleted message still serves them · blocks are plain-text-safe
(no key outside the vocabulary is stored).
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from tests.test_4846_ac14_room_reads_realdb import _as
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)
from tests.test_5059_agent_refs_unfurl_realdb import _story

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _send(Session, w, caller, extra, content=""):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": content, "mentioned_ids": [], **extra})


def _data(r):
    body = r.json()
    return body.get("data") or body


async def _stored(Session, message_id):
    async with Session() as s:
        row = (await s.execute(text("SELECT content, metadata FROM conversation_messages WHERE id = :m"), {"m": message_id})).one()
    return row[0], (row[1] or {})


_BLOCKS = [
    {"type": "header", "text": "Today"},
    {"type": "text", "text": "Two of three done."},
    {"type": "progress", "items": [{"label": "a", "status": "done"}, {"label": "b", "status": "active", "percent": 40}]},
    {"type": "table", "columns": ["x", "y"], "rows": [["1", "2"]]},
]


async def test_an_agents_blocks_are_stored_and_served_and_the_empty_words_get_a_summary():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, "agent_participant", {"blocks": _BLOCKS})
        assert r.status_code == 201, r.text
        body = _data(r)
        assert body["blocks"] == _BLOCKS, body  # the answer of the send itself carries them
        assert body["content"].startswith("Today\nTwo of three done.\n"), body["content"]  # head · first text · the item count
        assert body["content"].splitlines()[-1] in ("4 blocks", "카드 블록 4개"), body["content"]
        content, meta = await _stored(Session, body["id"])
        assert meta.get("blocks") == _BLOCKS and content == body["content"], meta
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        rows = listed.json().get("data") or listed.json()
        assert [m["blocks"] for m in rows if m["blocks"]] == [_BLOCKS]  # every later read carries them
    finally:
        await engine.dispose()


async def test_the_agents_own_words_are_kept_and_a_message_without_blocks_is_unchanged():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, "agent_participant", {"blocks": _BLOCKS}, content="my own words")
        body = _data(r)
        assert r.status_code == 201 and body["content"] == "my own words" and body["blocks"] == _BLOCKS
        r = await _send(Session, w, "agent_participant", {}, content="plain")
        body = _data(r)
        assert r.status_code == 201 and body["blocks"] is None and body["content"] == "plain"
        assert "blocks" not in (await _stored(Session, body["id"]))[1]
    finally:
        await engine.dispose()


async def test_every_read_road_tells_whose_words_a_card_carries_story_5101():
    """story 5101 — `words_are_summary`: False = the agent's own words (the room shows them beside the card) · True = the server's summary · an old row without the marker is told apart by the same rule the edit road uses"""
    engine, Session, w = await _world()
    try:
        own = _data(await _send(Session, w, "agent_participant", {"blocks": _BLOCKS}, content="my own words"))
        summary = _data(await _send(Session, w, "agent_participant", {"blocks": _BLOCKS}))
        assert own["words_are_summary"] is False and summary["words_are_summary"] is True, (own, summary)  # the answer of the send itself
        # an old row: the marker key is not on it at all (a message from before the marker existed)
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = metadata - 'summary_filled' WHERE id IN (:a, :b)"), {"a": own["id"], "b": summary["id"]})
            await s.commit()

        async def told():
            listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
            rows = listed.json().get("data") or listed.json()
            return {m["id"]: m["words_are_summary"] for m in rows if m["blocks"]}

        assert await told() == {own["id"]: False, summary["id"]: True}  # an old row: the words that equal the summary are the server's · other words are the agent's
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{summary_filled}', 'false') WHERE id = :a"), {"a": summary["id"]})
            await s.commit()
        assert (await told())[summary["id"]] is False  # a stored False says «the agent's own» — even when the words happen to read like the summary
        # the answer of an in-place update carries the flag too (an update keeps whose words they are)
        new = [{"type": "header", "text": "Updated"}]
        mine = _data(await _as(Session, w, "agent_participant", "PATCH", f"/api/v2/conversations/{w.r_human}/messages/{own['id']}", {"blocks": new}))
        assert mine["words_are_summary"] is False, mine
        theirs = _data(await _send(Session, w, "agent_participant", {"blocks": _BLOCKS}))
        assert theirs["words_are_summary"] is True
        upd = _data(await _as(Session, w, "agent_participant", "PATCH", f"/api/v2/conversations/{w.r_human}/messages/{theirs['id']}", {"blocks": new}))
        assert upd["words_are_summary"] is True and upd["content"].startswith("Updated"), upd
    finally:
        await engine.dispose()


async def test_a_person_cannot_write_blocks():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, "participant", {"blocks": _BLOCKS}, content="hi")
        assert r.status_code == 403, r.text
        async with Session() as s:
            n = (await s.execute(text("SELECT count(*) FROM conversation_messages WHERE conversation_id = :c AND content = 'hi'"), {"c": w.r_human})).scalar_one()
        assert n == 0  # nothing was stored
    finally:
        await engine.dispose()


async def test_a_list_outside_the_vocabulary_is_refused_with_the_block_named():
    engine, Session, w = await _world()
    try:
        bad = [{"type": "text", "text": "ok"}, {"type": "html", "text": "<b>x</b>"}]
        r = await _send(Session, w, "agent_participant", {"blocks": bad})
        assert r.status_code == 422, r.text
        assert "blocks[1]" in r.text and "vocabulary" in r.text, r.text
        r = await _send(Session, w, "agent_participant", {"blocks": [{"type": "divider"}] * 21})
        assert r.status_code == 422, r.text
        r = await _send(Session, w, "agent_participant", {"blocks": []})
        assert r.status_code == 422, r.text
    finally:
        await engine.dispose()


async def test_a_block_that_points_at_an_object_the_agent_cannot_see_refuses_the_whole_message():
    engine, Session, w = await _world()
    try:
        mine = await _story(Session, w, w.p1)
        hidden = await _story(Session, w, w.p2)  # the agent has no access to P2
        ok = await _send(Session, w, "agent_participant", {"blocks": [{"type": "ref", "kind": "story", "ref": str(mine)}]})
        assert ok.status_code == 201, ok.text
        r = await _send(Session, w, "agent_participant", {"blocks": [{"type": "text", "text": "x"}, {"type": "ref", "kind": "story", "ref": str(hidden)}]})
        assert r.status_code == 422 and "blocks[1]" in r.text, r.text
        r = await _send(Session, w, "agent_participant", {"blocks": [{"type": "ref", "kind": "story", "ref": str(uuid.uuid4())}]})  # (does not exist: the same answer)
        assert r.status_code == 422 and "blocks[0]" in r.text, r.text
        # the pointer inside a progress item is checked the same way
        r = await _send(Session, w, "agent_participant", {"blocks": [{"type": "progress", "items": [{"label": "a", "status": "done", "ref": {"kind": "story", "ref": str(hidden)}}]}]})
        assert r.status_code == 422 and "blocks[0]" in r.text, r.text
        async with Session() as s:
            n = (await s.execute(text("SELECT count(*) FROM conversation_messages WHERE conversation_id = :c AND metadata ? 'blocks'"), {"c": w.r_human})).scalar_one()
        assert n == 1  # only the one that passed
    finally:
        await engine.dispose()


async def test_a_stored_value_that_no_longer_fits_is_served_as_none_and_a_deleted_message_serves_none():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, "agent_participant", {"blocks": _BLOCKS})
        mid = _data(r)["id"]
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{blocks}', '[{\"type\": \"html\"}]'::jsonb) WHERE id = :m"), {"m": mid})
            await s.commit()
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        rows = listed.json().get("data") or listed.json()
        mine = [m for m in rows if m["id"] == mid]
        assert len(mine) == 1 and mine[0]["blocks"] is None and mine[0]["content"], mine  # its own words are what is left
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{blocks}', CAST(:b AS jsonb)), deleted_at = now(), content = '' WHERE id = :m"), {"b": '[{"type": "divider"}]', "m": mid})
            await s.commit()
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        rows = listed.json().get("data") or listed.json()
        assert all(m["blocks"] is None for m in rows if m["id"] == mid)  # a tombstone serves none
    finally:
        await engine.dispose()
