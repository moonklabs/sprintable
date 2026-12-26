"""story 5245 (AC3) — an AGENT moves ONE line of a progress card it already sent, without sending the card again (`PATCH /api/v2/conversations/{id}/messages/{message_id}` with `patch`): real database, real HTTP routes.

Red when: the patch changes anything but the named item's `status` · `percent` · `detail` (another item · the title · a label · a ref · the block's order) · the patched card skips a check a whole new
card passes (the vocabulary · the limits) · someone other than the sending agent can patch (a person · another agent · a member outside the room) · a block that already has a person's answer
(`msg_metadata.block_answers`) can be reached through a patch · a number that is not there (a block · an item) or a block that is not a progress block is skipped or guessed instead of refused (422, and
NOTHING stored changes) · `patch` is accepted together with `blocks` / a form · an empty or silent patch is taken · the update wakes anyone or leaves a trace in another table · the counter does not go up
by one per patch · the server's own summary is not rewritten from the patched card (or an agent's own words ARE overwritten).
"""
from __future__ import annotations

import copy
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


def _data(r):
    body = r.json()
    return body.get("data") or body


async def _send(Session, w, caller, extra, content=""):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": content, "mentioned_ids": [], **extra})


async def _patch(Session, w, caller, mid, body):
    return await _as(Session, w, caller, "PATCH", f"/api/v2/conversations/{w.r_human}/messages/{mid}", body)


async def _stored(Session, mid):
    async with Session() as s:
        row = (await s.execute(text("SELECT content, metadata, deleted_at FROM conversation_messages WHERE id = :m"), {"m": mid})).one()
    return row[0], (row[1] or {}), row[2]


async def _counts(Session) -> dict[str, int]:
    async with Session() as s:
        names = [r[0] for r in (await s.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"))).all()]
        return {n: (await s.execute(text(f'SELECT count(*) FROM "{n}"'))).scalar_one() for n in names}


CARD = [
    {"type": "header", "text": "오늘의 진행"},
    {"type": "progress", "title": "작업", "items": [
        {"label": "화면 정리", "status": "done"},
        {"label": "검증", "status": "active", "percent": 60, "detail": "시험 도는 중"},
        {"label": "병합", "status": "pending"},
    ]},
    {"type": "progress", "title": "둘째", "items": [{"label": "문서", "status": "pending"}]},
]


async def _card(Session, w, content=""):
    r = await _send(Session, w, "agent_participant", {"blocks": CARD}, content=content)
    assert r.status_code == 201, r.text
    return _data(r)["id"]


def _with(blocks, b, i, **changes):
    out = copy.deepcopy(blocks)
    out[b]["items"][i].update(changes)
    return out


async def test_01_one_patch_changes_only_the_named_line_and_the_counter_goes_up_by_one():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 1, "status": "done", "percent": 100}]})
        assert r.status_code == 200, r.text
        _, meta, _ = await _stored(Session, mid)
        want = _with(CARD, 1, 1, status="done", percent=100)
        assert meta["blocks"] == want  # (only that line moved: the other lines · the title · the header · the second block are as they were — and the detail of the line stays)
        assert meta["updated"]["n"] == 1 and _data(r)["updated"]["n"] == 1 and _data(r)["blocks"] == want
        assert meta["preset"] is None  # (as every update of blocks: the form's name is not kept once the blocks are what they are)
        # a second patch goes on from the first, the counter says 2
        r2 = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 2, "status": "active"}, {"block": 2, "item": 0, "percent": 10}]})
        assert r2.status_code == 200, r2.text
        _, meta2, _ = await _stored(Session, mid)
        assert meta2["blocks"] == _with(_with(want, 1, 2, status="active"), 2, 0, percent=10)
        assert meta2["updated"]["n"] == 2
    finally:
        await engine.dispose()


async def test_02_detail_is_set_and_an_empty_detail_clears_it_two_patches_of_one_line_the_last_wins():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 0, "detail": "done at noon"}, {"block": 1, "item": 1, "detail": ""}]})
        assert r.status_code == 200, r.text
        _, meta, _ = await _stored(Session, mid)
        items = meta["blocks"][1]["items"]
        assert items[0]["detail"] == "done at noon"
        assert "detail" not in items[1] and items[1]["percent"] == 60  # (cleared · the rest of that line stays)
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 2, "percent": 5}, {"block": 1, "item": 2, "percent": 7}]})
        assert r.status_code == 200 and (await _stored(Session, mid))[1]["blocks"][1]["items"][2]["percent"] == 7
        # zero is a value (not «nothing to say»): a line that went back to 0 says 0
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 1, "percent": 0}]})
        assert r.status_code == 200 and (await _stored(Session, mid))[1]["blocks"][1]["items"][1]["percent"] == 0, r.text
    finally:
        await engine.dispose()


async def test_03_the_server_summary_follows_the_patched_card_an_agents_own_words_are_kept():
    engine, Session, w = await _world()
    try:
        own = await _card(Session, w, content="my own words for this card")
        bare = await _card(Session, w)
        before_bare = (await _stored(Session, bare))[0]
        for mid in (own, bare):
            r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 2, "status": "done", "percent": 100}]})
            assert r.status_code == 200, r.text
        assert (await _stored(Session, own))[0] == "my own words for this card"
        after_bare, meta_bare, _ = await _stored(Session, bare)
        assert meta_bare["summary_filled"] is True and after_bare  # (the server's own summary is read again from the patched card)
        assert _data(await _patch(Session, w, "agent_participant", bare, {"patch": [{"block": 1, "item": 2, "status": "pending"}]}))["words_are_summary"] is True
        del before_bare
    finally:
        await engine.dispose()


@pytest.mark.parametrize(
    "body",
    [
        {"patch": [{"block": 1, "item": 0, "percent": 101}],},
        {"patch": [{"block": 1, "item": 0, "percent": -1}]},
        {"patch": [{"block": 1, "item": 0, "percent": True}]},
        {"patch": [{"block": 1, "item": 0, "percent": 5.5}]},
        {"patch": [{"block": 1, "item": 0, "status": "finished"}]},
        {"patch": [{"block": 1, "item": 0, "detail": "x" * 161}]},
        {"patch": [{"block": 1, "item": 0, "status": "done", "label": "a new label"}]},  # (a good word beside a key that is not the contract: the key is refused, not dropped)
        {"patch": [{"block": 1, "item": 0, "status": "done", "ref": {"kind": "story", "ref": "00000000-0000-4000-8000-000000000000"}}]},
        {"patch": [{"block": 1, "item": 0, "status": "done", "type": "text"}]},
        {"patch": [{"block": 1, "item": 0}]},
        {"patch": [{"block": -1, "item": 0, "status": "done"}]},
        {"patch": [{"block": 1, "item": -1, "status": "done"}]},
        {"patch": []},
        {"patch": [{"block": 1, "item": 0, "status": "done"}] * 21},
        {"patch": [{"block": 1, "item": 0, "status": "done"}], "blocks": [{"type": "divider"}]},
        {"patch": [{"block": 1, "item": 0, "status": "done"}], "preset": "progress_report", "values": {"title": "t", "items": [{"label": "a", "status": "done"}]}},
        {"patch": [{"block": 1, "item": 0, "status": "done"}], "values": {}},
        {"patch": [{"block": 1, "item": 0, "status": "done"}], "preset": ""},
        {"patch": [{"block": 1, "item": 0, "status": "done"}], "blocks": []},
        {"patch": [{"block": 1, "item": 0, "status": "done"}], "tool_input": "x"},
        {"patch": "block 1 item 0 done"},
        {"patch": [["block", 1]]},
        {},
    ],
)
async def test_04_a_shape_that_is_not_the_contract_is_refused_and_nothing_is_stored(body):
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        before = await _stored(Session, mid)
        r = await _patch(Session, w, "agent_participant", mid, body)
        assert r.status_code == 422, (body, r.status_code, r.text)
        assert await _stored(Session, mid) == before
    finally:
        await engine.dispose()


async def test_05_a_number_that_is_not_there_or_a_block_that_is_not_progress_is_refused_by_name_nothing_changes():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        before = await _stored(Session, mid)
        cases = [
            ({"block": 3, "item": 0, "status": "done"}, "no block 3"),
            ({"block": 0, "item": 0, "status": "done"}, "header block"),
            ({"block": 1, "item": 3, "status": "done"}, "no item 3"),
            ({"block": 2, "item": 1, "status": "done"}, "no item 1"),
        ]
        for one, want in cases:
            r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 0, "status": "done"}, one]})  # (a good entry first: the whole patch is refused, not half of it)
            assert r.status_code == 422 and want.split()[-1] in r.text and "patch[1]" in r.text, (one, r.status_code, r.text)
            assert await _stored(Session, mid) == before
    finally:
        await engine.dispose()


async def test_06_only_the_sending_agent_may_patch_and_only_a_live_message_with_blocks():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        before = await _stored(Session, mid)
        for caller in ("participant", "member_outside", "lost_project", "agent_plain", "agent_project_admin", "org_owner"):
            r = await _patch(Session, w, caller, mid, {"patch": [{"block": 1, "item": 0, "status": "blocked"}]})
            assert r.status_code == 403, (caller, r.status_code, r.text)
        assert await _stored(Session, mid) == before
        assert (await _patch(Session, w, "agent_participant", uuid.uuid4(), {"patch": [{"block": 1, "item": 0, "status": "done"}]})).status_code == 404
        plain = _data(await _send(Session, w, "agent_participant", {}, content="plain"))["id"]
        r = await _patch(Session, w, "agent_participant", plain, {"patch": [{"block": 1, "item": 0, "status": "done"}]})
        assert r.status_code == 422 and "no blocks" in r.text, r.text
        gone = await _card(Session, w)
        assert (await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{gone}")).status_code == 200
        r = await _patch(Session, w, "agent_participant", gone, {"patch": [{"block": 1, "item": 0, "status": "done"}]})
        assert r.status_code == 404, r.text
    finally:
        await engine.dispose()


async def test_07_an_answered_block_is_never_reached_through_a_patch():
    """a person's answer is kept by the NUMBER of the block: a patch that names an answered block, or one where the stored answers cannot be read, is a 409 — the same check as a whole new card; a patch
    of ANOTHER (progress) block while a choices block is answered goes through and leaves the answered one as it was"""
    engine, Session, w = await _world()
    try:
        choices = {"type": "choices", "question": "which?", "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}]}
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [CARD[1], choices]}))["id"]
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{block_answers}', CAST(:a AS jsonb)) WHERE id = :m"), {"a": '{"1": {"by": "someone", "value": "a"}}', "m": mid})
            await s.commit()
        ok = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 0, "item": 2, "status": "active"}]})
        assert ok.status_code == 200, ok.text
        _, meta, _ = await _stored(Session, mid)
        assert meta["blocks"][1] == choices and meta["block_answers"] == {"1": {"by": "someone", "value": "a"}}
        assert meta["blocks"][0]["items"][2]["status"] == "active"
        # the choices block is not a progress block: refused by name (422) — and an answered number on a PROGRESS block (a stored state the room cannot make, but the check must not care) is a 409
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 0, "status": "done"}]})
        assert r.status_code == 422, r.text
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{block_answers}', CAST(:a AS jsonb)) WHERE id = :m"), {"a": '{"0": {"by": "someone", "value": "x"}}', "m": mid})
            await s.commit()
        before = await _stored(Session, mid)
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 0, "item": 2, "status": "done"}]})
        assert r.status_code == 409, r.text
        for odd in ('"not a map"', "[1]"):
            async with Session() as s:
                await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{block_answers}', CAST(:a AS jsonb)) WHERE id = :m"), {"a": odd, "m": mid})
                await s.commit()
            before = await _stored(Session, mid)
            r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 0, "item": 2, "status": "done"}]})
            assert r.status_code == 409, (odd, r.status_code, r.text)
            assert await _stored(Session, mid) == before
    finally:
        await engine.dispose()


async def test_08_a_patch_wakes_no_one_and_leaves_no_trace_in_any_other_table():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        before = await _counts(Session)
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 1, "status": "done", "percent": 100}]})
        assert r.status_code == 200, r.text
        assert await _counts(Session) == before
    finally:
        await engine.dispose()


async def test_09_the_rooms_people_are_told_with_ids_only_a_refused_patch_tells_no_one(monkeypatch):
    import app.routers.conversations as conv

    sent: list[tuple[str, dict]] = []
    monkeypatch.setattr(conv, "_push_to_agent", lambda to, frame: sent.append((to, frame)))
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        sent.clear()
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 1, "item": 1, "detail": "SECRET-LOOKING-DETAIL"}]})
        assert r.status_code == 200, r.text
        assert sent, "the room's people were not told"
        for to, frame in sent:
            assert frame["event_type"] == "conversation.message_updated" and frame["id"] == mid
            assert set(frame) == {"event_type", "conversation_id", "id", "thread_id", "created_at", "updated_at", "recipient_id"}, set(frame)  # (ids and moments only)
            assert "SECRET-LOOKING-DETAIL" not in str(frame)
            assert to not in {str(w.g_p), str(w.g_2), str(w.g_admin), str(w.g_plain)}, "an agent was told"
        sent.clear()
        assert (await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 9, "item": 0, "status": "done"}]})).status_code == 422
        assert (await _patch(Session, w, "participant", mid, {"patch": [{"block": 1, "item": 0, "status": "done"}]})).status_code == 403
        assert sent == []
    finally:
        await engine.dispose()


async def test_10_a_card_sent_as_a_form_is_patched_the_same_way_and_the_forms_name_is_not_kept():
    engine, Session, w = await _world()
    try:
        form = {"title": "오늘의 진행", "state": "working", "items": [{"label": "화면 정리", "status": "done"}, {"label": "검증", "status": "active", "percent": 60}]}
        mid = _data(await _send(Session, w, "agent_participant", {"preset": "progress_report", "values": form}))["id"]
        _, before, _ = await _stored(Session, mid)
        assert before["preset"] == "progress_report"
        at = next(i for i, b in enumerate(before["blocks"]) if b["type"] == "progress")
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": at, "item": 1, "status": "done", "percent": 100}]})
        assert r.status_code == 200, r.text
        _, after, _ = await _stored(Session, mid)
        assert after["blocks"] == _with(before["blocks"], at, 1, status="done", percent=100)
        assert after["preset"] is None and _data(r)["preset"] is None  # (the card is no longer exactly the form that spread it)
    finally:
        await engine.dispose()


async def test_11_the_patched_card_passes_every_check_of_a_whole_new_card_an_object_the_sender_can_no_longer_see_refuses_it():
    """the item's `ref` is kept by a patch, and the card is checked as a whole new card is: the sender's own rights on every object the card points at. A story that moved to a project the agent has no access to
    makes the next patch a 422 naming the block — nothing changes (the agent sends the card whole, without that line, when it wants to go on)"""
    engine, Session, w = await _world()
    try:
        mine = await _story(Session, w, w.p1)
        card = [{"type": "progress", "items": [{"label": "the story", "status": "active", "ref": {"kind": "story", "ref": str(mine)}}, {"label": "other", "status": "pending"}]}]
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": card}))["id"]
        ok = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 0, "item": 0, "status": "done"}]})
        assert ok.status_code == 200, ok.text
        assert (await _stored(Session, mid))[1]["blocks"][0]["items"][0]["ref"] == {"kind": "story", "ref": str(mine)}  # (kept)
        async with Session() as s:
            await s.execute(text("UPDATE stories SET project_id = :p WHERE id = :s"), {"p": w.p2, "s": mine})
            await s.commit()
        before = await _stored(Session, mid)
        r = await _patch(Session, w, "agent_participant", mid, {"patch": [{"block": 0, "item": 1, "status": "active"}]})
        assert r.status_code == 422 and "blocks[0]" in r.text, (r.status_code, r.text)
        assert await _stored(Session, mid) == before
    finally:
        await engine.dispose()

