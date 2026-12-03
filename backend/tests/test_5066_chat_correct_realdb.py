"""story 5066 (K5c-3) — a message that CORRECTS an earlier message of the same agent (`corrects: <id>` on a send): real database, real HTTP routes.

Red when: the earlier message is not marked `corrected_by` (or the mark is not served) · the correcting message does not name the earlier one · anyone but an AGENT can correct (a person → 403) · a message that is not the
sender's own · in another room · deleted · not there is taken (all one answer, 422 — and a refused send writes NOTHING: every table keeps its rows) · a message is corrected twice (409 — the second does not overwrite the
mark) · two corrections of the same message at once both win · the room's people are not told the EARLIER message changed (ids and moments only, never to an agent) · deleting the correction leaves «corrected» on the
earlier message (the mark must go, and the earlier message may be corrected again) · a stray value in the stored metadata is served as it is (only a UUID / an ISO moment with its zone is).
"""
from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import text

from tests.test_4846_ac14_room_reads_realdb import _as
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)
from tests.test_5066_chat_update_realdb import A, B, _counts, _data, _stored

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _say(Session, w, caller, room, extra, content="x"):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{room}/messages", {"content": content, "mentioned_ids": [], **extra})


async def _listed(Session, w, caller="participant", room=None):
    return _data(await _as(Session, w, caller, "GET", f"/api/v2/conversations/{room or w.r_human}/messages"))


async def test_a_correction_marks_the_earlier_message_and_names_it_a_text_and_a_card():
    engine, Session, w = await _world()
    try:
        for kind, extra, words in (("text", {}, "the total is 3"), ("card", {"blocks": [A, B]}, "")):
            earlier = _data(await _say(Session, w, "agent_participant", w.r_human, extra, content=words))["id"]
            before = await _stored(Session, earlier)
            r = await _say(Session, w, "agent_participant", w.r_human, {"corrects": earlier}, content="the total is 4")
            assert r.status_code == 201, (kind, r.text)
            later = _data(r)["id"]
            assert _data(r)["corrects"] == earlier  # the answer of the send itself names it
            # the earlier message: the mark (who corrected it · when) and nothing else changed
            c, meta, deleted = await _stored(Session, earlier)
            assert meta["corrected_by"]["id"] == later and isinstance(meta["corrected_by"]["at"], str), meta
            assert (c, {k: v for k, v in meta.items() if k != "corrected_by"}, deleted) == (before[0], before[1], before[2]), "the earlier message changed in another way"
            # served: both ends
            rows = {m["id"]: m for m in await _listed(Session, w)}
            assert rows[earlier]["corrected_by"] == {"id": later, "at": meta["corrected_by"]["at"]} and rows[earlier]["corrects"] is None
            assert rows[later]["corrects"] == earlier and rows[later]["corrected_by"] is None
    finally:
        await engine.dispose()


async def test_a_refused_correction_is_one_answer_and_writes_nothing(monkeypatch):
    import tests.test_4846_ac14_room_reads_realdb as ac14

    original = ac14._callers
    monkeypatch.setattr(ac14, "_callers", lambda w: {**original(w), "agent_2": ("agent", w.g_2, w.g_2)})
    engine, Session, w = await _world()
    try:
        mine = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="mine"))["id"]
        other_agents = _data(await _say(Session, w, "agent_2", w.r_agents, {}, content="g2's own message"))["id"]
        in_agents_room = _data(await _say(Session, w, "agent_participant", w.r_agents, {}, content="mine, another room"))["id"]
        gone = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="to be deleted"))["id"]
        assert (await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{gone}")).status_code == 200
        human = _data(await _say(Session, w, "participant", w.r_human, {}, content="a person's words"))["id"]
        before_counts = await _counts(Session)
        before_mine = await _stored(Session, mine)

        answers = []
        for target in (other_agents, in_agents_room, gone, str(uuid.uuid4()), human):  # (not the sender's own · another room · deleted · not there · a person's message)
            r = await _say(Session, w, "agent_participant", w.r_human, {"corrects": target}, content="a correction that must not be taken")
            assert r.status_code == 422, (target, r.status_code, r.text)
            answers.append(r.json()["error"]["message"] if "error" in r.json() else r.text)
        assert len(set(answers)) == 1, answers  # (one answer: nothing tells the cases apart — an id of a message the sender may not touch cannot be probed)
        # a person cannot correct (not even their own message) · and another agent's message is just as untouchable from its own room
        assert (await _say(Session, w, "participant", w.r_human, {"corrects": human}, content="a person says sorry")).status_code in (403, 422)
        assert (await _say(Session, w, "agent_2", w.r_agents, {"corrects": mine}, content="g2 corrects someone else")).status_code == 422
        assert await _counts(Session) == before_counts, "a refused correction wrote something"
        assert await _stored(Session, mine) == before_mine and "corrected_by" not in (await _stored(Session, other_agents))[1]
    finally:
        await engine.dispose()


async def test_a_person_cannot_correct_and_nothing_is_written():
    engine, Session, w = await _world()
    try:
        human = _data(await _say(Session, w, "participant", w.r_human, {}, content="a person's words"))["id"]
        before = await _counts(Session)
        r = await _say(Session, w, "participant", w.r_human, {"corrects": human}, content="a person's correction")
        assert r.status_code == 403, r.text
        assert await _counts(Session) == before
    finally:
        await engine.dispose()


async def test_a_message_is_corrected_once_a_second_correction_does_not_overwrite_the_mark_and_a_correction_can_itself_be_corrected():
    engine, Session, w = await _world()
    try:
        e = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="the total is 3"))["id"]
        c1 = _data(await _say(Session, w, "agent_participant", w.r_human, {"corrects": e}, content="the total is 4"))["id"]
        counts = await _counts(Session)
        second = await _say(Session, w, "agent_participant", w.r_human, {"corrects": e}, content="the total is 5")
        assert second.status_code == 409, second.text
        assert (await _stored(Session, e))[1]["corrected_by"]["id"] == c1  # (the first mark stands)
        assert await _counts(Session) == counts
        # the correction itself is corrected: a chain
        c2 = await _say(Session, w, "agent_participant", w.r_human, {"corrects": c1}, content="the total is 5")
        assert c2.status_code == 201, c2.text
        assert (await _stored(Session, c1))[1]["corrected_by"]["id"] == _data(c2)["id"]
    finally:
        await engine.dispose()


async def test_two_corrections_of_the_same_message_at_once_end_with_exactly_one_winner():
    engine, Session, w = await _world()
    try:
        e = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="the total is 3"))["id"]
        a, b = await asyncio.gather(
            _say(Session, w, "agent_participant", w.r_human, {"corrects": e}, content="the total is 4"),
            _say(Session, w, "agent_participant", w.r_human, {"corrects": e}, content="the total is 5"),
        )
        assert sorted([a.status_code, b.status_code]) == [201, 409], (a.status_code, b.status_code, a.text, b.text)
        winner = a if a.status_code == 201 else b
        assert (await _stored(Session, e))[1]["corrected_by"]["id"] == _data(winner)["id"]
        async with Session() as s:  # (only the winner's correction is a message: no orphan of the loser)
            n = (await s.execute(text("SELECT count(*) FROM conversation_messages WHERE conversation_id = :c AND content IN ('the total is 4', 'the total is 5')"), {"c": w.r_human})).scalar_one()
        assert n == 1
    finally:
        await engine.dispose()


async def test_the_rooms_people_are_told_the_earlier_message_changed_ids_and_moments_only_never_an_agent(monkeypatch):
    import app.routers.conversations as conv

    sent: list[tuple[str, dict]] = []
    monkeypatch.setattr(conv, "_push_to_agent", lambda to, frame: sent.append((to, frame)))
    engine, Session, w = await _world()
    try:
        e = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="the total is 3"))["id"]
        sent.clear()
        later = _data(await _say(Session, w, "agent_participant", w.r_human, {"corrects": e}, content="the total is 4"))["id"]
        told = [(to, f) for to, f in sent if f.get("event_type") == "conversation.message_updated"]
        assert told, "the room's people were not told the earlier message changed"
        for to, frame in told:
            assert frame["id"] == e and frame["conversation_id"] == str(w.r_human)
            assert set(frame) == {"event_type", "conversation_id", "id", "thread_id", "created_at", "updated_at", "recipient_id"}, set(frame)  # (ids and moments only)
            assert "total" not in str(frame)
            assert to not in {str(w.g_p), str(w.g_2), str(w.g_admin), str(w.g_plain)}, "an agent was told"
        assert any(f.get("event_type") == "conversation.message_created" and f.get("id") == later for _to, f in sent)  # (the correction itself is announced as any message)
        # a refused correction tells no one
        sent.clear()
        assert (await _say(Session, w, "agent_participant", w.r_human, {"corrects": str(uuid.uuid4())}, content="x")).status_code == 422
        assert [f for _to, f in sent if f.get("event_type") == "conversation.message_updated"] == []
    finally:
        await engine.dispose()


async def test_deleting_the_correction_takes_the_mark_off_the_earlier_message_which_may_then_be_corrected_again(monkeypatch):
    import app.routers.conversations as conv

    sent: list[tuple[str, dict]] = []
    monkeypatch.setattr(conv, "_push_to_agent", lambda to, frame: sent.append((to, frame)))
    engine, Session, w = await _world()
    try:
        e = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="the total is 3"))["id"]
        c1 = _data(await _say(Session, w, "agent_participant", w.r_human, {"corrects": e}, content="the total is 4"))["id"]
        assert (await _stored(Session, e))[1]["corrected_by"]["id"] == c1
        sent.clear()
        assert (await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{c1}")).status_code == 200
        assert (await _stored(Session, e))[1].get("corrected_by") is None  # (the mark is gone: «corrected» would point at nothing)
        rows = {m["id"]: m for m in await _listed(Session, w)}
        assert rows[e]["corrected_by"] is None
        assert rows[c1]["corrects"] is None and rows[c1]["deleted_at"]  # (the tombstone names nothing)
        told = [f for _to, f in sent if f.get("event_type") == "conversation.message_updated" and f.get("id") == e]
        assert told, "the screens that show the earlier message were not told the mark is gone"
        # …and it can be corrected again
        again = await _say(Session, w, "agent_participant", w.r_human, {"corrects": e}, content="the total is 6")
        assert again.status_code == 201, again.text
        # a stamp that names ANOTHER message is not taken off by this delete (it only clears its own)
        c3 = _data(again)["id"]
        other = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="another message"))["id"]
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{corrects}', to_jsonb(CAST(:e AS text))) WHERE id = :o"), {"e": e, "o": other})
            await s.commit()
        assert (await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{other}")).status_code == 200
        assert (await _stored(Session, e))[1]["corrected_by"]["id"] == c3
    finally:
        await engine.dispose()


async def test_corrects_and_corrected_by_are_served_only_in_the_shape_the_server_writes():
    engine, Session, w = await _world()
    try:
        m = _data(await _say(Session, w, "agent_participant", w.r_human, {}, content="x"))["id"]
        good_id = str(uuid.uuid4())
        for meta_patch, want in (
            ({"corrects": "not-a-uuid", "corrected_by": {"id": "x", "at": "2026-11-30T00:00:00+00:00"}}, (None, None)),
            ({"corrects": 5, "corrected_by": {"id": good_id, "at": "2026-11-30"}}, (None, None)),
            ({"corrects": good_id, "corrected_by": {"id": good_id, "at": "2026-11-30T24:00+00:00"}}, (good_id, None)),
            ({"corrects": good_id, "corrected_by": "yes"}, (good_id, None)),
            ({"corrects": good_id, "corrected_by": {"id": good_id, "at": "2026-11-30T00:00:00+00:00"}}, (good_id, {"id": good_id, "at": "2026-11-30T00:00:00+00:00"})),
        ):
            async with Session() as s:
                await s.execute(text("UPDATE conversation_messages SET metadata = COALESCE(metadata, '{}'::jsonb) || CAST(:p AS jsonb) WHERE id = :m"), {"p": __import__("json").dumps(meta_patch), "m": m})
                await s.commit()
            row = next(r for r in await _listed(Session, w) if r["id"] == m)
            assert (row["corrects"], row["corrected_by"]) == want, (meta_patch, row["corrects"], row["corrected_by"])
    finally:
        await engine.dispose()
