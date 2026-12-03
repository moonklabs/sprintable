"""story 5066 (K5c-2) — an AGENT updates a card it already sent, IN PLACE (`PATCH /api/v2/conversations/{id}/messages/{message_id}`): real database, real HTTP routes.

Red when: someone other than the sending agent can update (a person · another agent · a member outside the room) · a deleted message or one without blocks can be updated · the new blocks skip the send path's checks (vocabulary · limits · an
object the sender may not see · a form's values) · a block that already has a person's answer (`msg_metadata.block_answers`, keyed by block NUMBER — story 5062 K2) can be moved or changed (an answer would land on another block) — or a
malformed answers value is not read as «cannot be sure» · the update wakes anyone or leaves a trace anywhere else (EVERY other table keeps its row count — no event · bell · notification · delivery · activity row) · the counter is not
atomic / does not go up by one · the server's own summary is not rewritten with the new blocks (or an agent's own words ARE overwritten) · the room's people are not told (ids and moments only — never the blocks) or an agent is · `updated` is
served beside blocks that no longer fit · anything but blocks / a form + values can be changed through it.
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
from tests.test_5059_agent_refs_unfurl_realdb import _pr_link, _story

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
    """the row count of EVERY table of the database — what an update must leave exactly as it was (but the one row it changes)"""
    async with Session() as s:
        names = [r[0] for r in (await s.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"))).all()]
        return {n: (await s.execute(text(f'SELECT count(*) FROM "{n}"'))).scalar_one() for n in names}


A = {"type": "text", "text": "one"}
B = {"type": "text", "text": "two"}
C = {"type": "text", "text": "three"}
FORM = {"title": "오늘의 진행", "state": "working", "items": [{"label": "화면 정리", "status": "done"}, {"label": "검증", "status": "active", "percent": 60}]}


async def test_the_sending_agent_replaces_its_cards_blocks_and_the_counter_goes_up_by_one():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, "agent_participant", {"preset": "progress_report", "values": FORM})
        mid = _data(r)["id"]
        first = _data(r)["blocks"]
        # 1st update: a form with other values
        up = await _patch(Session, w, "agent_participant", mid, {"preset": "progress_report", "values": {**FORM, "state": "done", "items": [{"label": "화면 정리", "status": "done"}, {"label": "검증", "status": "done"}]}})
        assert up.status_code == 200, up.text
        body = _data(up)
        assert body["blocks"] != first and body["blocks"][1] == {"type": "status", "state": "done"} and body["preset"] == "progress_report" and body["updated"]["n"] == 1
        content, meta, _ = await _stored(Session, mid)
        assert meta["blocks"] == body["blocks"] and meta["preset"] == "progress_report" and meta["updated"]["n"] == 1 and meta["updated"]["at"] == body["updated"]["at"]
        # 2nd update: hand-sent blocks — no longer a form (preset gone), n = 2
        up2 = await _patch(Session, w, "agent_participant", mid, {"blocks": [A, B]})
        assert up2.status_code == 200 and _data(up2)["updated"]["n"] == 2 and _data(up2)["preset"] is None
        _, meta2, _ = await _stored(Session, mid)
        assert meta2["blocks"] == [A, B] and meta2.get("preset") is None and meta2["updated"]["n"] == 2
        # every read serves the new blocks and the update's number — to a person and to an agent
        for caller in ("participant", "agent_participant"):
            listed = await _as(Session, w, caller, "GET", f"/api/v2/conversations/{w.r_human}/messages")
            row = [m for m in (listed.json().get("data") or listed.json()) if m["id"] == mid][0]
            assert row["blocks"] == [A, B] and row["updated"]["n"] == 2 and row["preset"] is None, (caller, row)
    finally:
        await engine.dispose()


async def test_the_servers_own_summary_is_rewritten_with_the_new_blocks_an_agents_own_words_are_kept():
    engine, Session, w = await _world()
    try:
        # (1) words left empty: the server's summary — rewritten
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}))["id"]
        words, meta, _ = await _stored(Session, mid)
        assert meta.get("summary_filled") is True and words.splitlines()[-1] in ("2 blocks", "카드 블록 2개")
        up = await _patch(Session, w, "agent_participant", mid, {"blocks": [A, B, C]})
        assert up.status_code == 200 and _data(up)["content"].splitlines()[-1] in ("3 blocks", "카드 블록 3개")
        words, meta, _ = await _stored(Session, mid)
        assert words == _data(up)["content"] and meta.get("summary_filled") is True
        # (2) an OLDER message of the server's summary (sent before the marker existed): recognised by its exact words
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = metadata - 'summary_filled' WHERE id = :m"), {"m": mid})
            await s.commit()
        up = await _patch(Session, w, "agent_participant", mid, {"blocks": [A]})
        assert up.status_code == 200 and _data(up)["content"].splitlines()[-1] in ("1 blocks", "카드 블록 1개")
        # (3) the agent's OWN words: kept, never overwritten
        own = _data(await _send(Session, w, "agent_participant", {"blocks": [A]}, content="내가 쓴 글이에요"))["id"]
        up = await _patch(Session, w, "agent_participant", own, {"blocks": [A, B, C]})
        words, meta, _ = await _stored(Session, own)
        assert up.status_code == 200 and words == "내가 쓴 글이에요" and meta["summary_filled"] is False
    finally:
        await engine.dispose()


async def test_only_the_sending_agent_may_update_and_only_a_live_message_with_blocks():
    engine, Session, w = await _world()
    try:
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}))["id"]
        before = await _stored(Session, mid)
        for caller in ("participant", "member_outside", "lost_project", "agent_plain", "agent_project_admin", "org_owner"):
            r = await _patch(Session, w, caller, mid, {"blocks": [C]})
            assert r.status_code == 403, (caller, r.status_code, r.text)
        assert await _stored(Session, mid) == before  # nothing changed
        # a message that does not exist · one of another room
        assert (await _patch(Session, w, "agent_participant", uuid.uuid4(), {"blocks": [C]})).status_code == 404
        # a message without blocks
        plain = _data(await _send(Session, w, "agent_participant", {}, content="plain"))["id"]
        r = await _patch(Session, w, "agent_participant", plain, {"blocks": [C]})
        assert r.status_code == 422 and "no blocks" in r.text, r.text
        # a deleted message
        gone = _data(await _send(Session, w, "agent_participant", {"blocks": [A]}))["id"]
        d = await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{gone}")
        assert d.status_code == 200
        r = await _patch(Session, w, "agent_participant", gone, {"blocks": [B]})
        assert r.status_code == 404, r.text
        _, meta, deleted_at = await _stored(Session, gone)
        assert deleted_at is not None and meta["blocks"] == [A] and "updated" not in meta  # (a tombstone is not revived)
    finally:
        await engine.dispose()


async def test_the_new_blocks_pass_every_check_of_a_send_and_a_refusal_changes_nothing():
    engine, Session, w = await _world()
    try:
        mine = await _story(Session, w, w.p1)
        hidden = await _story(Session, w, w.p2)  # the agent has no access to P2
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}))["id"]
        before = await _stored(Session, mid)
        bad = [
            ({"blocks": [A, {"type": "html", "text": "<b>x</b>"}]}, "blocks[1]"),
            ({"blocks": [{"type": "divider"}] * 21}, "more than 20"),
            ({"blocks": [A, {"type": "ref", "kind": "story", "ref": str(hidden)}]}, "blocks[1]"),
            ({"blocks": [{"type": "ref", "kind": "story", "ref": str(uuid.uuid4())}]}, "blocks[0]"),
            ({"preset": "progress_report", "values": {"title": "t"}}, "values.items: is required"),
            ({"preset": "progress_report", "values": {"title": "t", "items": [{"label": "a", "status": "done", "ref": {"kind": "story", "ref": str(hidden)}}]}}, "values.items"),
            ({"preset": "progress_report", "values": FORM, "blocks": [A]}, "not both"),
            ({"values": {"title": "t"}}, "needs a preset"),
            ({}, "required"),
            ({"blocks": [A], "content": "other words"}, "content"),  # (nothing but the blocks can be changed through it)
            ({"blocks": [A], "metadata": {"k": "v"}}, "metadata"),
        ]
        for body, needle in bad:
            r = await _patch(Session, w, "agent_participant", mid, body)
            assert r.status_code == 422 and needle in r.text, (body, r.status_code, r.text)
        assert await _stored(Session, mid) == before
        ok = await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "ref", "kind": "story", "ref": str(mine)}]})
        assert ok.status_code == 200, ok.text
    finally:
        await engine.dispose()


async def test_a_block_that_has_a_persons_answer_must_stay_where_it_is_exactly_as_it_is():
    """K2 keeps a person's answer by the NUMBER of the block (`msg_metadata.block_answers`): moving or changing an answered block would put the answer on another block / on an option nobody saw"""
    engine, Session, w = await _world()
    try:
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B, C]}))["id"]
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{block_answers}', CAST(:a AS jsonb)) WHERE id = :m"), {"a": '{"1": {"by": "someone", "value": "x"}}', "m": mid})
            await s.commit()
        before = await _stored(Session, mid)
        refused = [
            ("a block put in front shifts the answered one", {"blocks": [{"type": "divider"}, A, B, C]}),
            ("the answered block changed", {"blocks": [A, {"type": "text", "text": "two (changed)"}, C]}),
            ("the answered block removed", {"blocks": [A]}),
            ("the answered block replaced by another type", {"blocks": [A, {"type": "divider"}, C]}),
            ("a form takes the place (the blocks come out different)", {"preset": "progress_report", "values": FORM}),
        ]
        for label, body in refused:
            r = await _patch(Session, w, "agent_participant", mid, body)
            assert r.status_code == 409, (label, r.status_code, r.text)
        assert await _stored(Session, mid) == before  # (a refusal changes nothing)
        # the answered block stays, the others may change and grow
        ok = await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "text", "text": "one (changed)"}, B, C, {"type": "divider"}]})
        assert ok.status_code == 200, ok.text
        _, meta, _ = await _stored(Session, mid)
        assert meta["block_answers"] == {"1": {"by": "someone", "value": "x"}} and meta["blocks"][1] == B  # (the answer is untouched)
        # a stored answers value that is not a shape we understand = «cannot be sure»: refused, never guessed
        for odd in ('"not an object"', '{"first": 1}', '{"-1": 1}', '{"99": 1}'):
            async with Session() as s:
                await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{block_answers}', CAST(:a AS jsonb)) WHERE id = :m"), {"a": odd, "m": mid})
                await s.commit()
            r = await _patch(Session, w, "agent_participant", mid, {"blocks": [A, B, C, {"type": "divider"}]})
            assert r.status_code == 409, (odd, r.status_code, r.text)
        # no answers at all (the key absent · empty): free
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{block_answers}', '{}'::jsonb) WHERE id = :m"), {"m": mid})
            await s.commit()
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [C]})).status_code == 200
    finally:
        await engine.dispose()


async def test_an_update_wakes_no_one_and_leaves_no_trace_in_any_other_table():
    """a progress card updated dozens of times a day must not become a storm of wake-ups, bells and notifications: EVERY table keeps its row count, the only change is the one message row"""
    engine, Session, w = await _world()
    try:
        mid = _data(await _send(Session, w, "agent_participant", {"preset": "progress_report", "values": FORM}))["id"]
        before = await _counts(Session)
        for i in range(5):
            r = await _patch(Session, w, "agent_participant", mid, {"preset": "progress_report", "values": {**FORM, "state_text": f"{i}/5"}})
            assert r.status_code == 200, r.text
        after = await _counts(Session)
        assert after == before, {t: (before[t], after[t]) for t in before if before[t] != after[t]}
        _, meta, _ = await _stored(Session, mid)
        assert meta["updated"]["n"] == 5
    finally:
        await engine.dispose()


async def test_the_rooms_people_are_told_with_ids_only_and_no_agent_is(monkeypatch):
    import app.routers.conversations as conv

    sent: list[tuple[str, dict]] = []
    monkeypatch.setattr(conv, "_push_to_agent", lambda to, frame: sent.append((to, frame)))
    engine, Session, w = await _world()
    try:
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}))["id"]
        sent.clear()
        r = await _patch(Session, w, "agent_participant", mid, {"blocks": [A, B, C]})
        assert r.status_code == 200
        assert sent, "the room's people were not told"
        for to, frame in sent:
            assert frame["event_type"] == "conversation.message_updated" and frame["id"] == mid and frame["conversation_id"] == str(w.r_human)
            assert set(frame) == {"event_type", "conversation_id", "id", "thread_id", "created_at", "updated_at", "recipient_id"}, set(frame)  # (ids and moments — never the blocks or the words)
            assert "three" not in str(frame) and "blocks" not in frame
            assert to not in {str(w.g_p), str(w.g_2), str(w.g_admin), str(w.g_plain)}, "an agent was told"
        # a refused update tells no one
        sent.clear()
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "html"}]})).status_code == 422
        assert (await _patch(Session, w, "participant", mid, {"blocks": [A]})).status_code == 403
        assert sent == []
    finally:
        await engine.dispose()


async def test_updated_is_served_only_beside_blocks_that_still_fit_and_only_in_the_shape_the_update_writes():
    engine, Session, w = await _world()
    try:
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A]}))["id"]
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [B]})).status_code == 200

        async def served(caller="participant"):
            listed = await _as(Session, w, caller, "GET", f"/api/v2/conversations/{w.r_human}/messages")
            return [m for m in (listed.json().get("data") or listed.json()) if m["id"] == mid][0]

        assert (await served())["updated"]["n"] == 1
        for odd in ('{"n": 1, "at": "2026-11-30T24:00+00:00"}', '{"n": 1, "at": "2026-02-30T00:00:00+00:00"}', '{"n": 1, "at": "2026-11-30T23:60:00Z"}', '{"n": 1, "at": "2026-11-30T02:00:00+24:00"}', '{"n": 1, "at": "2026-11-30"}', '{"n": 1, "at": "2026-11-30T00:00:00"}', '{"n": true, "at": "2026-11-30T00:00:00+00:00"}', '{"n": 0, "at": "2026-11-30T00:00:00+00:00"}', '{"n": 1, "at": "not a moment"}', '{"n": 1, "at": 5}', '"x"', '{"n": 1000000, "at": "2026-11-30T00:00:00+00:00"}'):
            async with Session() as s:
                await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{updated}', CAST(:u AS jsonb)) WHERE id = :m"), {"u": odd, "m": mid})
                await s.commit()
            assert (await served())["updated"] is None, odd
        async with Session() as s:  # blocks that no longer fit: the update number is not served either
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(jsonb_set(metadata, '{updated}', '{\"n\": 2, \"at\": \"2026-11-30T00:00:00+00:00\"}'::jsonb), '{blocks}', '[{\"type\": \"html\"}]'::jsonb) WHERE id = :m"), {"m": mid})
            await s.commit()
        row = await served()
        assert row["blocks"] is None and row["updated"] is None
    finally:
        await engine.dispose()


async def test_another_agent_of_the_room_and_a_persons_own_message_are_each_refused_by_their_own_check(monkeypatch):
    """the two checks that stand AFTER the read gate must each hold on their own: (1) the owner check — another agent that is in the room (the read gate lets it in) is still not the sender; (2) the agents-only check — a person who owns a
    message (a person cannot write blocks, but suppose one is stored on their message) is still not an agent that may write them"""
    import tests.test_4846_ac14_room_reads_realdb as ac14

    original = ac14._callers
    monkeypatch.setattr(ac14, "_callers", lambda w: {**original(w), "agent_2": ("agent", w.g_2, w.g_2)})
    engine, Session, w = await _world()
    try:
        # (1) the agents-only room: g_p and g_2 are both in it
        r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_agents}/messages", {"content": "", "mentioned_ids": [], "blocks": [A, B]})
        assert r.status_code == 201, r.text
        mid = _data(r)["id"]
        before = await _stored(Session, mid)
        other = await _as(Session, w, "agent_2", "PATCH", f"/api/v2/conversations/{w.r_agents}/messages/{mid}", {"blocks": [C]})
        assert other.status_code == 403 and "owner" in other.text, (other.status_code, other.text)
        assert await _stored(Session, mid) == before
        mine = await _as(Session, w, "agent_participant", "PATCH", f"/api/v2/conversations/{w.r_agents}/messages/{mid}", {"blocks": [C]})
        assert mine.status_code == 200, mine.text  # (the sender itself, in the same room, may)
        # (2) a person's own message that has blocks stored on it
        h = await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "my own words", "mentioned_ids": []})
        hid = _data(h)["id"]
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{blocks}', CAST(:b AS jsonb)) WHERE id = :m"), {"b": '[{"type": "text", "text": "x"}]', "m": hid})
            await s.commit()
        before = await _stored(Session, hid)
        r = await _as(Session, w, "participant", "PATCH", f"/api/v2/conversations/{w.r_human}/messages/{hid}", {"blocks": [C]})
        assert r.status_code == 403 and "agents only" in r.text, (r.status_code, r.text)
        assert await _stored(Session, hid) == before
    finally:
        await engine.dispose()


async def test_an_agents_own_words_that_read_like_a_summary_are_not_taken_for_one_and_the_counter_never_wraps():
    engine, Session, w = await _world()
    try:
        # the agent's OWN words happen to be exactly the server's summary of its blocks (ko and en): they carry `summary_filled: false` and are kept
        for words in ("카드 블록 2개", "2 blocks"):
            mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}, content=words))["id"]
            _, meta, _ = await _stored(Session, mid)
            assert meta["summary_filled"] is False
            up = await _patch(Session, w, "agent_participant", mid, {"blocks": [A, B, C]})
            assert up.status_code == 200 and (await _stored(Session, mid))[0] == words, words
        # a stored JSON null is NOT «no marker» either: words that read like the summary are still not rewritten
        mid_null = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}))["id"]
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{summary_filled}', 'null'::jsonb) WHERE id = :m"), {"m": mid_null})
            await s.commit()
        before_words = (await _stored(Session, mid_null))[0]
        assert (await _patch(Session, w, "agent_participant", mid_null, {"blocks": [A, B, C]})).status_code == 200
        assert (await _stored(Session, mid_null))[0] == before_words
        # a row from BEFORE the marker existed (no key): the words are compared with the summary, as before
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}))["id"]
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = metadata - 'summary_filled' WHERE id = :m"), {"m": mid})
            await s.commit()
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [A]})).status_code == 200
        assert (await _stored(Session, mid))[0].splitlines()[-1] in ("1 blocks", "카드 블록 1개")
        # the counter stops at the largest number the read serves — it does not pass it and does not start again at 1
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(metadata, '{updated}', '{\"n\": 999999, \"at\": \"2026-11-30T00:00:00+00:00\"}'::jsonb) WHERE id = :m"), {"m": mid})
            await s.commit()
        for _ in range(2):
            assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [B]})).status_code == 200
            assert (await _stored(Session, mid))[1]["updated"]["n"] == 999999
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        row = [m for m in (listed.json().get("data") or listed.json()) if m["id"] == mid][0]
        assert row["updated"]["n"] == 999999  # (still served)
    finally:
        await engine.dispose()


_K2_CHOICES = {
    "type": "choices", "question": "Which way?", "context": "the build is red",
    "options": [{"value": "a", "label": "Roll back"}, {"value": "b", "label": "Fix forward", "recommended": True}, {"value": "c", "label": "Wait"}],
}
_K2_ACTIONS = {"type": "actions", "actions": [{"value": "go", "label": "Deploy", "style": "primary"}, {"value": "stop", "label": "Cancel", "style": "danger"}]}


async def test_after_a_person_really_presses_a_button_an_update_cannot_change_that_block_but_can_change_the_rest():
    """the REAL road (story 5062 K2's answer endpoint, not a hand-planted `block_answers`): a person presses → the card is updated by its agent: the answered block must stay (409), the others may change (200),
    and a press on the UPDATED card is checked against the NEW stored block."""
    engine, Session, w = await _world()
    try:
        card = [{"type": "header", "text": "Decision"}, _K2_CHOICES, _K2_ACTIONS]
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": card}))["id"]
        press = await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.r_human}/messages/{mid}/blocks/1/answer", {"value": "b"})
        assert press.status_code == 200, press.text
        standing = _data(press)["answer"]
        before = (await _stored(Session, mid))[1]
        assert list(before["block_answers"]) == ["1"]  # (the key the guard reads: the block NUMBER)

        # the answered block changed (its options) → 409 · the same block moved by a block put before it → 409 · nothing is stored
        changed = [card[0], {**_K2_CHOICES, "options": [*_K2_CHOICES["options"][:2], {"value": "d", "label": "Give up"}]}, _K2_ACTIONS]
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": changed})).status_code == 409
        pushed = [{"type": "text", "text": "new first line"}, *card]
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": pushed})).status_code == 409
        assert (await _stored(Session, mid))[1] == before

        # the answered block kept exactly, the OTHER blocks changed (the header and the buttons) → 200 · the person's answer still stands where it stood
        new_actions = {"type": "actions", "actions": [{"value": "ship", "label": "Ship it", "style": "primary"}, {"value": "stop", "label": "Cancel", "style": "danger"}]}
        ok = await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "header", "text": "Decision (updated)"}, _K2_CHOICES, new_actions]})
        assert ok.status_code == 200, ok.text
        meta = (await _stored(Session, mid))[1]
        assert meta["block_answers"] == before["block_answers"] and meta["updated"]["n"] == 1
        rows = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        served = next(m for m in rows if m["id"] == mid)
        assert served["block_answers"] == {"1": standing} and served["updated"]["n"] == 1 and served["blocks"][0]["text"] == "Decision (updated)"

        # a press on the UPDATED card is read against the NEW stored block: the new value is taken, the removed one is not
        assert (await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.r_human}/messages/{mid}/blocks/2/answer", {"value": "go"})).status_code == 422
        assert (await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.r_human}/messages/{mid}/blocks/2/answer", {"value": "ship"})).status_code == 200
        # and now that block is answered too: the very same update (its buttons changed back) is refused
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [card[0], _K2_CHOICES, _K2_ACTIONS]})).status_code == 409
    finally:
        await engine.dispose()


async def _refs(Session, mid):
    async with Session() as s:
        rows = (await s.execute(text("SELECT target_type, target_id::text, origin FROM entity_references WHERE source_type = 'chat_message' AND source_field = 'body' AND source_id = :m ORDER BY target_id::text"), {"m": mid})).all()
    return [(r[0], r[1], r[2]) for r in rows]


async def test_an_update_reconciles_the_messages_references_fully_what_the_new_words_no_longer_carry_is_deleted():
    """a message's references are read off its WORDS (`entity:` tokens). The server's summary of a card is its words: when an update rewrites the summary, the references (and the object shown under the words) follow —
    a reference the new words do not carry is DELETED (the chat send is insert-only because a message was never edited; an edit road is not)."""
    engine, Session, w = await _world()
    try:
        first = await _story(Session, w, w.p1, title="first")
        second = await _story(Session, w, w.p1, title="second")

        def head(title, sid):
            return {"type": "header", "text": f"Look at [{title}](entity:story:{sid})"}

        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [head("first", first), A]}))["id"]
        assert [(t, i) for t, i, _ in await _refs(Session, mid)] == [("story", str(first))]
        assert (await _stored(Session, mid))[1]["unfurl"] == {"kind": "story", "ref": str(first)}  # (the object shown under the words — chosen from the reference)

        # the new head points at ANOTHER story: the old reference is gone, the new one stands, the object under the words follows
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [head("second", second), A]})).status_code == 200
        assert [(t, i) for t, i, _ in await _refs(Session, mid)] == [("story", str(second))]
        assert (await _stored(Session, mid))[1]["unfurl"] == {"kind": "story", "ref": str(second)}

        # the new blocks carry no reference at all: every reference of the message is deleted · no object is shown under the words
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "header", "text": "no pointer any more"}, A]})).status_code == 200
        assert await _refs(Session, mid) == []
        assert (await _stored(Session, mid))[1].get("unfurl") is None
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        assert [m for m in listed if m["id"] == mid][0]["unfurl"] is None

        # the agent's OWN words are not rewritten: their references stay (the reconcile only confirms what is there)
        own = f"see [first](entity:story:{first})"
        mid2 = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}, content=own))["id"]
        before = await _refs(Session, mid2)
        assert [(t, i) for t, i, _ in before] == [("story", str(first))]
        assert (await _patch(Session, w, "agent_participant", mid2, {"blocks": [A, B, C]})).status_code == 200
        assert (await _stored(Session, mid2))[0] == own and await _refs(Session, mid2) == before  # (origin included)
    finally:
        await engine.dispose()


async def test_the_sending_agent_that_lost_its_project_can_no_longer_update_its_old_card():
    """a card is sent while the agent holds the room's project; later the agent loses its grant on that project: its old card can no longer be changed through the update road — and the refusal is the SAME one a send gets at that
    moment (the update road is never looser than a send). The question «has this agent the room's project NOW» (`agent_project_valid_for_room`, story 4846 AC12) is asked in TWO places on the road — inside the read gate and in `_resolve_room_member` — so either one alone still answers 403
    (a mutant that opens only one of them stays green — checked); a mutant that makes `agent_project_valid_for_room` always true opens both and this test goes red (the send passes too). Nothing is stored;
    the grant given back, the same update goes through. (Taking only the agent's placement away while the grant stays changes nothing for a send, nor for an update — the access is the grant.)"""
    engine, Session, w = await _world()
    try:
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}))["id"]
        async with Session() as s:  # the agent leaves the project: its grant and its placement are gone
            await s.execute(text("DELETE FROM project_access WHERE member_id = :m AND project_id = :p"), {"m": w.g_p, "p": w.p1})
            await s.execute(text("DELETE FROM agent_project_profiles WHERE member_id = :m"), {"m": w.g_p})
            await s.commit()
        before = await _stored(Session, mid)
        counts = await _counts(Session)
        sent = await _send(Session, w, "agent_participant", {"blocks": [A]})
        r = await _patch(Session, w, "agent_participant", mid, {"blocks": [A, B, C]})
        assert sent.status_code == 403 and r.status_code == sent.status_code and r.json()["error"]["code"] == sent.json()["error"]["code"], (sent.text, r.text)  # (the same refusal)
        assert await _stored(Session, mid) == before and await _counts(Session) == counts  # (nothing changed anywhere — a refused send wrote nothing either)
        async with Session() as s:  # the access is given back
            from app.models.member import AgentProjectProfile
            from app.models.project_access import ProjectAccess

            s.add(AgentProjectProfile(id=uuid.uuid4(), member_id=w.g_p, project_id=w.p1))
            await s.commit()
            s.add(ProjectAccess(id=uuid.uuid4(), project_id=w.p1, org_member_id=None, member_id=w.g_p, permission="granted", role="member"))
            await s.commit()
        again = await _patch(Session, w, "agent_participant", mid, {"blocks": [A, B, C]})
        assert again.status_code == 200, again.text
        assert (await _stored(Session, mid))[1]["updated"]["n"] == 1
    finally:
        await engine.dispose()


async def test_an_update_keeps_the_story_of_a_pr_address_as_a_reference_and_the_card_story_5068():
    """the address in the words stays as written; the story its pull request is linked to is a reference of the message — an update (the full reconcile) hands it in again, so it neither disappears nor is the address rewritten"""
    engine, Session, w = await _world()
    try:
        sid = await _story(Session, w, w.p1, title="linked")
        number = 6000 + int(uuid.uuid4().int % 900)
        await _pr_link(Session, w, sid, number=number)
        url = f"https://github.com/moonklabs/sprintable/pull/{number}#issuecomment-1"
        # the server's summary carries the address (its words come from the head)
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [{"type": "header", "text": f"see {url}"}, A]}))["id"]
        assert [(t, i) for t, i, _ in await _refs(Session, mid)] == [("story", str(sid))]
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "header", "text": f"now see {url}"}, A, B]})).status_code == 200
        assert [(t, i) for t, i, _ in await _refs(Session, mid)] == [("story", str(sid))]  # kept through the update
        assert url in (await _stored(Session, mid))[0] and (await _stored(Session, mid))[1]["unfurl"] == {"kind": "story", "ref": str(sid)}
        # the agent's OWN words (kept by the update) carry the address too
        mid2 = _data(await _send(Session, w, "agent_participant", {"blocks": [A, B]}, content=f"see {url}"))["id"]
        assert (await _patch(Session, w, "agent_participant", mid2, {"blocks": [A, B, C]})).status_code == 200
        assert (await _stored(Session, mid2))[0] == f"see {url}"
        assert [(t, i) for t, i, _ in await _refs(Session, mid2)] == [("story", str(sid))]
    finally:
        await engine.dispose()


async def test_an_update_never_adds_the_reference_of_a_pr_address_to_a_story_the_agent_cannot_see_story_5068():
    engine, Session, w = await _world()
    try:
        hidden = await _story(Session, w, w.p2, title="hidden")  # the agent has no access to P2
        number = 6000 + int(uuid.uuid4().int % 900)
        await _pr_link(Session, w, hidden, number=number)
        url = f"https://github.com/moonklabs/sprintable/pull/{number}#issuecomment-1"
        mid = _data(await _send(Session, w, "agent_participant", {"blocks": [{"type": "header", "text": f"see {url}"}, A]}))["id"]
        assert await _refs(Session, mid) == []
        assert (await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "header", "text": f"again {url}"}, A, B]})).status_code == 200
        assert await _refs(Session, mid) == []  # (the update road asks the same sight question)
        assert url in (await _stored(Session, mid))[0] and (await _stored(Session, mid))[1].get("unfurl") is None
    finally:
        await engine.dispose()
