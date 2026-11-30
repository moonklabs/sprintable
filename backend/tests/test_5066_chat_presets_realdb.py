"""story 5066 (K5) — an AGENT sends «a preset name + values»: the server spreads it into blocks, stores them with the form's name, serves both on every read — on a real database and the real HTTP routes.

Red when: a preset is not spread · the stored message does not name the form · the read does not serve `preset` beside the blocks · a PERSON can send a preset (403) · a value that does not fit is stored (422 naming the VALUE slot) ·
a ref in a preset's items that the agent may not see is stored or is reported as a block position · a preset together with blocks is accepted · hand-sent blocks name a form · the form list route is closed to a caller or lists other forms than
the send path spreads.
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


def _values(story: str | None = None):
    items = [{"label": "화면 정리", "status": "done", "percent": 100}, {"label": "검증", "status": "active", "percent": 60}]
    if story:
        items[0]["ref"] = {"kind": "story", "ref": story}
    return {"title": "오늘의 진행", "state": "working", "items": items, "next": "PR을 올려요", "next_who": "디캄포"}


async def test_an_agents_preset_is_spread_stored_with_the_forms_name_and_served():
    engine, Session, w = await _world()
    try:
        mine = await _story(Session, w, w.p1)
        r = await _send(Session, w, "agent_participant", {"preset": "progress_report", "values": _values(str(mine))})
        assert r.status_code == 201, r.text
        body = _data(r)
        assert [b["type"] for b in body["blocks"]] == ["header", "status", "progress", "next"] and body["preset"] == "progress_report", body
        assert body["blocks"][2]["items"][0]["ref"] == {"kind": "story", "ref": str(mine)}
        assert body["content"].startswith("오늘의 진행\n") and body["content"].splitlines()[-1] in ("4 blocks", "카드 블록 4개"), body["content"]
        content, meta = await _stored(Session, body["id"])
        assert meta.get("preset") == "progress_report" and meta.get("blocks") == body["blocks"] and content == body["content"], meta
        assert "values" not in meta  # (the values themselves are not kept — the spread blocks are the card)
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        rows = listed.json().get("data") or listed.json()
        mine_row = [m for m in rows if m["id"] == body["id"]]
        assert len(mine_row) == 1 and mine_row[0]["preset"] == "progress_report" and mine_row[0]["blocks"] == body["blocks"]
    finally:
        await engine.dispose()


async def test_hand_sent_blocks_and_plain_words_name_no_form():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, "agent_participant", {"blocks": [{"type": "text", "text": "x"}]})
        assert r.status_code == 201 and _data(r)["preset"] is None
        assert "preset" not in (await _stored(Session, _data(r)["id"]))[1]
        r = await _send(Session, w, "agent_participant", {}, content="plain")
        assert r.status_code == 201 and _data(r)["preset"] is None and _data(r)["blocks"] is None
    finally:
        await engine.dispose()


async def test_a_person_cannot_send_a_preset():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, "participant", {"preset": "progress_report", "values": _values()}, content="hi")
        assert r.status_code == 403, r.text
        async with Session() as s:
            n = (await s.execute(text("SELECT count(*) FROM conversation_messages WHERE conversation_id = :c AND content = 'hi'"), {"c": w.r_human})).scalar_one()
        assert n == 0
    finally:
        await engine.dispose()


async def test_values_that_do_not_fit_are_refused_naming_the_value_and_nothing_is_stored():
    engine, Session, w = await _world()
    try:
        for extra, needle in (
            ({"preset": "progress_report", "values": {"title": "t"}}, "values.items: is required"),
            ({"preset": "progress_report", "values": {"title": "t", "items": [{"label": "a", "status": "finished"}]}}, "values.items[0].status"),
            ({"preset": "progress_report", "values": {"title": "t" * 200, "items": [{"label": "a", "status": "done"}]}}, "values.title"),
            ({"preset": "nope", "values": {}}, "is not one of"),
            ({"values": {"title": "t"}}, "needs a preset"),
            ({"preset": "progress_report", "values": _values(), "blocks": [{"type": "text", "text": "x"}]}, "not both"),
        ):
            r = await _send(Session, w, "agent_participant", extra)
            assert r.status_code == 422 and needle in r.text, (extra, r.status_code, r.text)
        async with Session() as s:
            n = (await s.execute(text("SELECT count(*) FROM conversation_messages WHERE conversation_id = :c AND metadata ? 'preset'"), {"c": w.r_human})).scalar_one()
        assert n == 0
    finally:
        await engine.dispose()


async def test_a_ref_the_agent_cannot_see_is_refused_naming_the_value_not_a_block_position():
    engine, Session, w = await _world()
    try:
        hidden = await _story(Session, w, w.p2)  # the agent has no access to P2
        r = await _send(Session, w, "agent_participant", {"preset": "progress_report", "values": _values(str(hidden))})
        assert r.status_code == 422, r.text
        assert "values.items" in r.text and "blocks[" not in r.text, r.text
        r = await _send(Session, w, "agent_participant", {"preset": "progress_report", "values": _values(str(uuid.uuid4()))})  # (does not exist: the same answer)
        assert r.status_code == 422 and "values.items" in r.text, r.text
    finally:
        await engine.dispose()


async def test_the_form_list_route_serves_what_the_send_path_spreads_to_any_caller():
    from app.services.chat_presets import list_presets

    engine, Session, w = await _world()
    try:
        for caller in ("participant", "agent_participant"):
            r = await _as(Session, w, caller, "GET", "/api/v2/chat-presets")
            assert r.status_code == 200, (caller, r.text)
            assert _data(r) == list_presets(), caller
            assert {"progress_report", "pull_request", "decision_request"} <= {p["name"] for p in _data(r)}
    finally:
        await engine.dispose()


async def test_a_refusal_raised_while_a_form_is_built_is_a_422_naming_the_slot_never_a_500():
    """the builders check what the slot check cannot (a half-given change · a table row of another width · a chart series of another count): over real HTTP those are 422 with the slot named, and nothing is stored"""
    engine, Session, w = await _world()
    try:
        for extra, needle in (
            ({"preset": "metrics", "values": {"title": "t", "stats": [{"label": "a", "value": "1", "delta_dir": "up"}]}}, "values.stats: delta_dir and delta_text go together"),
            ({"preset": "metrics", "values": {"title": "t", "stats": [{"label": "a", "value": "1", "delta_text": "+1"}]}}, "values.stats: delta_dir and delta_text go together"),
            ({"preset": "comparison_table", "values": {"title": "t", "columns": ["a", "b"], "rows": [["1", "2"], ["only"]]}}, "values.rows: [1] must have exactly 2 cells"),
            ({"preset": "chart", "values": {"title": "t", "kind": "bar", "labels": ["a", "b"], "series": [{"name": "n", "points": [1]}]}}, "values.series: [0].points must have exactly 2 numbers"),
            ({"preset": "standup", "values": {"title": "t", "rows": [{"today": "x"}]}}, "values.rows: [0].person is required"),
            ({"preset": "progress_report", "values": {"title": "t", "state": "working", "state_text": "s" * 81, "items": [{"label": "a", "status": "done"}]}}, "values.state_text"),
        ):
            r = await _send(Session, w, "agent_participant", extra)
            assert r.status_code == 422 and needle in r.text, (extra["preset"], r.status_code, r.text)
        ok = await _send(Session, w, "agent_participant", {"preset": "metrics", "values": {"title": "t", "stats": [{"label": "a", "value": "1", "delta_dir": "up", "delta_text": "+1", "delta_good": True}]}})
        assert ok.status_code == 201 and _data(ok)["blocks"][1]["items"][0]["delta"] == {"dir": "up", "text": "+1", "good": True}, ok.text
        async with Session() as s:
            n = (await s.execute(text("SELECT count(*) FROM conversation_messages WHERE conversation_id = :c AND metadata ? 'preset'"), {"c": w.r_human})).scalar_one()
        assert n == 1  # only the one that fit
    finally:
        await engine.dispose()
