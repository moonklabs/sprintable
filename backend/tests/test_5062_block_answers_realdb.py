"""story 5062 (K2) — a PERSON presses a button of an agent's card: stored ONCE · served on the card · told to the agent as one line in the room — on a real database and the real HTTP path.

Red when: a press is not kept / not served as `block_answers` · the line is not said in the presser's name · is not addressed to the agent that sent the card (`audience` · mention · an Event row for it) · a
second press (the same person · another person) changes the answer (it must be 409 with the answer that stands) · two presses at once both win · a person outside the room can press (403 — and nothing is stored) · an
agent can press (403) · a deleted card · a message of another room · an index that is not a button block still takes a press (404) · a value the STORED block does not have is taken (422 — the label is never read
from the request) · the vocabulary lets through a shape outside it (options 2..6 · actions 1..4 · unique values · one recommended / primary · only its own keys stored).
"""
from __future__ import annotations

import asyncio
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import text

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


_CHOICES = {
    "type": "choices", "question": "Which way?", "context": "the build is red",
    "options": [{"value": "a", "label": "Roll back"}, {"value": "b", "label": "Fix forward", "hint": "two hours", "recommended": True}, {"value": "c", "label": "Wait"}],
}
_ACTIONS = {"type": "actions", "actions": [{"value": "go", "label": "Deploy", "style": "primary"}, {"value": "stop", "label": "Cancel", "style": "danger", "confirm": "Really?"}]}
_BLOCKS = [{"type": "header", "text": "Decision"}, _CHOICES, _ACTIONS]


def _data(r):
    body = r.json()
    return body.get("data") or body


async def _card(Session, w, blocks=None):
    r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": blocks or _BLOCKS})
    assert r.status_code == 201, r.text
    return _data(r)["id"]


async def _press(Session, w, caller, mid, idx, value, room=None):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{room or w.r_human}/messages/{mid}/blocks/{idx}/answer", {"value": value})


async def _name_of(Session, member_id):
    async with Session() as s:
        return (await s.execute(text("SELECT name FROM members WHERE id = :m"), {"m": member_id})).scalar_one()


async def _lines(Session, w, room=None):
    async with Session() as s:
        return (await s.execute(text("SELECT id, sender_id, content, mentioned_ids, metadata FROM conversation_messages WHERE conversation_id = :c AND metadata ? 'block_answer'"), {"c": room or w.r_human})).all()


async def test_a_press_is_stored_served_and_said_to_the_agent_as_one_line():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        r = await _press(Session, w, "participant", mid, 1, "b")
        assert r.status_code == 200, r.text
        body = _data(r)
        name = await _name_of(Session, w.h_a)
        assert body["answer"]["value"] == "b" and body["answer"]["label"] == "Fix forward" and body["answer"]["by"] == {"id": str(w.h_a), "name": name}, body
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        rows = _data(listed)
        card = next(m for m in rows if m["id"] == mid)
        assert card["block_answers"] == {"1": body["answer"]}, card["block_answers"]  # the card says what stands
        assert [b["type"] for b in card["blocks"]] == ["header", "choices", "actions"]
        (line,) = await _lines(Session, w)
        assert line.sender_id == w.h_a  # said in the presser's name
        assert name in line.content and "Fix forward" in line.content and "Roll back" in line.content and "Wait" in line.content and "Which way?" in line.content, line.content  # who · which · among what · to what
        assert [str(x) for x in line.mentioned_ids] == [str(w.g_p)]
        assert line.metadata["activation"] == {"audience": [str(w.g_p)], "kind": "result", "expects_response": False}
        assert line.metadata["block_answer"] == {
            "message_id": mid, "block_index": 1, "block_type": "choices", "value": "b", "label": "Fix forward",
            "options": [{"value": "a", "label": "Roll back"}, {"value": "b", "label": "Fix forward"}, {"value": "c", "label": "Wait"}],
        }
        served = next(m for m in rows if m["id"] == str(line.id))
        assert served["block_answer"]["value"] == "b" and served["audience"] == [str(w.g_p)], served
        async with Session() as s:  # the agent has an Event row for it (the road its poll_events / stream read)
            n = (await s.execute(text("SELECT count(*) FROM events WHERE recipient_id = :g AND payload::text LIKE :w"), {"g": w.g_p, "w": "%Fix forward%"})).scalar_one()
        assert n >= 1
        # the other block of the same card is still open
        r2 = await _press(Session, w, "participant", mid, 2, "go")
        assert r2.status_code == 200 and _data(r2)["answer"]["label"] == "Deploy", r2.text
        assert len(await _lines(Session, w)) == 2
    finally:
        await engine.dispose()


async def test_someone_who_blocked_the_presser_does_not_receive_the_line():
    engine, Session, w = await _world()
    try:
        from app.models.user_block import UserBlock

        async with Session() as s:  # h_b blocked h_a (the presser)
            s.add(UserBlock(id=uuid.uuid4(), blocker_member_id=w.h_b, blocked_member_id=w.h_a))
            await s.commit()
        mid = await _card(Session, w)
        r = await _press(Session, w, "participant", mid, 1, "b")
        assert r.status_code == 200, r.text

        async def got(member_id):
            async with Session() as s:
                return (await s.execute(text("SELECT count(*) FROM events WHERE recipient_id = :r AND payload::text LIKE :w"), {"r": member_id, "w": "%: Fix forward (%"})).scalar_one()  # (the LINE says «…: Fix forward (…» — the card's own event only lists the labels)

        assert await got(w.g_p) >= 1  # the agent that sent the card has it
        assert await got(w.h_d) >= 1  # (control: a person of the room who did not block gets it as any line)
        assert await got(w.h_b) == 0  # the blocker gets nothing of it
    finally:
        await engine.dispose()


async def test_a_second_press_changes_nothing_and_says_what_stands():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        first = await _press(Session, w, "participant", mid, 1, "a")
        assert first.status_code == 200
        for caller, member in (("participant", w.h_a),):
            again = await _press(Session, w, caller, mid, 1, "c")
            assert again.status_code == 409, again.text
            err = again.json()["error"]
            assert err["code"] == "BLOCK_ALREADY_ANSWERED" and err["answer"]["value"] == "a", err
        # another person of the room: the same
        from app.main import app
        from tests.test_4846_ac14_room_reads_realdb import _client_for, _setup_app_human

        await _setup_app_human(app, Session, w.u_b, w.org)
        try:
            async with _client_for(app) as c:
                other = await c.post(f"/api/v2/conversations/{w.r_human}/messages/{mid}/blocks/1/answer", json={"value": "b"})
        finally:
            app.dependency_overrides.clear()
        assert other.status_code == 409 and other.json()["error"]["answer"]["value"] == "a", other.text
        assert len(await _lines(Session, w)) == 1  # one press · one line
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        assert next(m for m in listed if m["id"] == mid)["block_answers"]["1"]["value"] == "a"
    finally:
        await engine.dispose()


async def test_two_presses_at_once_one_wins():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        from app.services.chat_block_answers import BlockAnswerError, answer_block

        async def press(member_id, value):
            async with Session() as s:
                member = SimpleNamespace(type="human", id=member_id, name=await _name_of(Session, member_id))
                try:
                    await answer_block(s, org_id=w.org, conversation_id=uuid.UUID(str(w.r_human)), message_id=uuid.UUID(mid), block_index=1, value=value, member=member)
                    await s.commit()
                    return "won"
                except BlockAnswerError as e:
                    await s.rollback()
                    return e.status

        # the two presses are held between «read the card» and «write the answer» until BOTH have read it (or 1.5 s pass): with the row lock the second cannot even read until the first has committed
        # (it waits out the 1.5 s, then finds the answer and gets the 409); WITHOUT it both read an empty card, both write, both «win» — the race is made, not hoped for
        from app.services import org_locale

        arrived = {"n": 0}
        both = asyncio.Event()
        real = org_locale.resolve_org_locale

        async def held(db, org_id):
            arrived["n"] += 1
            if arrived["n"] >= 2:
                both.set()
            try:
                await asyncio.wait_for(both.wait(), 1.5)
            except asyncio.TimeoutError:
                pass
            return await real(db, org_id)

        org_locale.resolve_org_locale = held
        try:
            results = await asyncio.gather(press(w.h_a, "a"), press(w.h_b, "b"))
        finally:
            org_locale.resolve_org_locale = real
        assert sorted(map(str, results)) == ["409", "won"], results
        assert len(await _lines(Session, w)) == 1
    finally:
        await engine.dispose()


async def test_a_person_outside_the_room_cannot_press_and_nothing_is_stored():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        for caller in ("member_outside", "org_owner"):  # (a project member who is not in the room · an organization owner who is not)
            r = await _press(Session, w, caller, mid, 1, "a")
            assert r.status_code == 403, (caller, r.text)
        r = await _press(Session, w, "participant", mid, 1, "a", room=uuid.uuid4())
        assert r.status_code == 404, r.text  # no such room
        async with Session() as s:
            stored = (await s.execute(text("SELECT metadata ? 'block_answers' FROM conversation_messages WHERE id = :m"), {"m": mid})).scalar_one()
        assert stored is False and await _lines(Session, w) == []
    finally:
        await engine.dispose()


async def test_an_agent_cannot_press():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        r = await _press(Session, w, "agent_participant", mid, 1, "a")
        assert r.status_code == 403, r.text
        assert await _lines(Session, w) == []
    finally:
        await engine.dispose()


async def test_a_deleted_card_another_rooms_card_and_a_block_that_is_not_a_button_are_404():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        assert (await _press(Session, w, "participant", mid, 0, "x")).status_code == 404  # a header
        assert (await _press(Session, w, "participant", mid, 9, "a")).status_code == 404  # no such block
        assert (await _press(Session, w, "participant", mid, -1, "a")).status_code == 404
        assert (await _press(Session, w, "participant", str(uuid.uuid4()), 1, "a")).status_code == 404  # no such message
        # a message of ANOTHER room is not found through this room
        other = await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.n_human}/messages", {"content": "plain", "mentioned_ids": []})
        assert (await _press(Session, w, "participant", _data(other)["id"], 1, "a", room=w.n_human)).status_code == 404  # (no blocks)
        assert (await _press(Session, w, "participant", mid, 1, "a", room=w.n_human)).status_code == 404  # the card is in r_human
        async with Session() as s:
            await s.execute(text("UPDATE conversation_messages SET deleted_at = now(), content = '' WHERE id = :m"), {"m": mid})
            await s.commit()
        assert (await _press(Session, w, "participant", mid, 1, "a")).status_code == 404  # a tombstone has no card
        assert await _lines(Session, w) == []
    finally:
        await engine.dispose()


async def test_the_value_is_checked_against_the_stored_block_and_the_label_is_never_read_from_the_request():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        for bad in ("zzz", "Fix forward", "B", "go"):  # (a label · another case · another block's value)
            r = await _press(Session, w, "participant", mid, 1, bad)
            assert r.status_code == 422, (bad, r.text)
        r = await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.r_human}/messages/{mid}/blocks/1/answer", {"value": "a", "label": "Pwned"})
        assert r.status_code == 422, r.text  # (a request that carries more than the value is refused)
        r = await _press(Session, w, "participant", mid, 1, "")
        assert r.status_code == 422
        assert await _lines(Session, w) == []
        ok = await _press(Session, w, "participant", mid, 1, "a")
        assert _data(ok)["answer"]["label"] == "Roll back"
    finally:
        await engine.dispose()


async def test_the_vocabulary_refuses_what_is_outside_choices_and_actions_and_keeps_only_their_own_keys():
    engine, Session, w = await _world()
    try:
        def opts(n):
            return [{"value": f"v{i}", "label": f"L{i}"} for i in range(n)]

        bad = [
            {"type": "choices", "question": "q", "options": opts(1)},
            {"type": "choices", "question": "q", "options": opts(7)},
            {"type": "choices", "question": "q", "options": [{"value": "x", "label": "A"}, {"value": "x", "label": "B"}]},
            {"type": "choices", "question": "q", "options": [{"value": "x", "label": "A", "recommended": True}, {"value": "y", "label": "B", "recommended": True}]},
            {"type": "choices", "question": "", "options": opts(2)},
            {"type": "choices", "question": "q", "options": [{"value": " x", "label": "A"}, {"value": "y", "label": "B"}]},
            {"type": "actions", "actions": []},
            {"type": "actions", "actions": [{"value": f"v{i}", "label": "x"} for i in range(5)]},
            {"type": "actions", "actions": [{"value": "a", "label": "x", "style": "rainbow"}]},
            {"type": "actions", "actions": [{"value": "a", "label": "x", "style": "primary"}, {"value": "b", "label": "y", "style": "primary"}]},
        ]
        for b in bad:
            r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": [b]})
            assert r.status_code == 422 and "blocks[0]" in r.text, (b, r.text)
        mid = await _card(Session, w, [{"type": "choices", "question": "q", "options": [{"value": "a", "label": "A", "onclick": "alert(1)", "url": "https://x"}, {"value": "b", "label": "B"}], "color": "red"}])
        async with Session() as s:
            meta = (await s.execute(text("SELECT metadata FROM conversation_messages WHERE id = :m"), {"m": mid})).scalar_one()
        assert meta["blocks"] == [{"type": "choices", "question": "q", "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}]}], meta  # only its own keys
    finally:
        await engine.dispose()


async def test_a_card_that_asks_says_what_it_asks_in_its_words():
    engine, Session, w = await _world()
    try:
        r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": [_CHOICES]})
        content = _data(r)["content"]
        assert "Which way?" in content and "Roll back" in content and "Fix forward" in content and "Wait" in content, content  # (an older web · an agent reading through MCP)
    finally:
        await engine.dispose()


# ── story 5062 (K2) AC4: a decision request's OPTIONS are pressed as buttons — the agent reads «○○님의 선택», never «승인» ─────────────────────────────────────────────────────────────────────

async def _decision(Session, w, options=("A", "B", "C")):
    """a decision request made by a PERSON of the room (h_b) for the organization owner (the approver) — the requester is who receives the result line (an agent is addressed the same way: `activation.audience`)."""
    from app.main import app
    from tests.test_2709_agent_decision_request import _setup_app_jwt
    from tests.test_4846_ac14_room_reads_realdb import _client_for

    await _setup_app_jwt(app, Session, w.org, w.p1, w.u_b)
    try:
        async with _client_for(app) as c:
            r = await c.post("/api/v2/gates/decisions", json={"question": "Which?", "assumption": "A", "options": list(options), "approver_member_id": str(w.owner)})
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _gate_row(Session, gate_id):
    async with Session() as s:
        return (await s.execute(text("SELECT status, neutral_facts FROM gate WHERE id = :g"), {"g": gate_id})).one()


async def _result_line(Session, gate_id):
    async with Session() as s:
        rows = (await s.execute(text(
            "SELECT content, metadata, mentioned_ids, sender_id FROM conversation_messages WHERE metadata->'approval_target'->>'gate_id' = :g AND metadata->'approval_target' ? 'decision'"
        ), {"g": gate_id})).all()
    assert len(rows) == 1, rows
    return rows[0]


async def test_pressing_a_decision_option_resolves_it_and_the_agent_reads_the_choice_not_an_approval():
    engine, Session, w = await _world()
    try:
        gid = await _decision(Session, w)
        r = await _as(Session, w, "org_owner", "POST", f"/api/v2/gates/{gid}/transition", {"status": "approved", "chosen_option": "B"})
        assert r.status_code == 200, r.text
        status, facts = await _gate_row(Session, gid)
        assert status == "approved" and facts["chosen_option"] == "B", (status, facts)
        line = await _result_line(Session, gid)
        first = line.content.splitlines()[0]
        assert first.startswith("'Which?' — ") and first.endswith("B") and "선택" in first, line.content  # opens with the question and who chose — «승인» is not the first word
        assert "승인" not in line.content, line.content
        assert line.metadata["approval_target"]["chosen_option"] == "B" and line.metadata["activation"]["audience"] == [str(w.h_b)]  # (the requester receives it)
    finally:
        await engine.dispose()


async def test_an_option_the_request_does_not_have_is_refused_and_nothing_resolves():
    engine, Session, w = await _world()
    try:
        gid = await _decision(Session, w)
        for body in ({"status": "approved", "chosen_option": "Z"}, {"status": "approved", "chosen_option": "b"}, {"status": "rejected", "note": "no", "chosen_option": "A"}):
            r = await _as(Session, w, "org_owner", "POST", f"/api/v2/gates/{gid}/transition", body)
            assert r.status_code == 422, (body, r.text)
        status, facts = await _gate_row(Session, gid)
        assert status == "pending" and "chosen_option" not in facts, (status, facts)
    finally:
        await engine.dispose()


async def test_an_approval_without_an_option_is_unchanged():
    engine, Session, w = await _world()
    try:
        gid = await _decision(Session, w)
        r = await _as(Session, w, "org_owner", "POST", f"/api/v2/gates/{gid}/transition", {"status": "approved"})
        assert r.status_code == 200, r.text
        line = await _result_line(Session, gid)
        assert "승인" in line.content and "chosen_option" not in line.metadata["approval_target"], line.content
    finally:
        await engine.dispose()
