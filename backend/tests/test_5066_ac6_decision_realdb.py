"""story 5066 AC6 — a `decision_request` sent as a FORM carries pressable options and buttons, and the whole road runs on a real database: the agent sends the form → the card is stored with a `choices` and an `actions`
block → a PERSON presses (story 5062 K2's answer road) → the answer is stored once, served on the card, and said to the AGENT as one line in the room.

Red when: the form's options / buttons are not stored as K2's blocks · a refusal of K2's rules (fewer than 2 options · a value used twice · a style outside the two) is not a 422 naming `values.options` / `values.actions`
— and a refused send writes nothing · the press of a value of the card is not taken (a value it does not have is 422) · the answer does not reach the agent.
"""
from __future__ import annotations

import pytest
from sqlalchemy import text

from tests.test_4846_ac14_room_reads_realdb import _as
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)
from tests.test_5066_chat_update_realdb import _counts, _data

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


OPTS = [{"value": "a", "label": "Roll back"}, {"value": "b", "label": "Fix forward", "hint": "two hours", "recommended": True}, {"value": "c", "label": "Wait"}]
ACTS = [{"value": "go", "label": "Deploy", "style": "primary"}, {"value": "stop", "label": "Cancel", "style": "danger", "confirm": "Really?"}]
VALUES = {"question": "Which way?", "options": OPTS, "actions": ACTS, "reason": "the build is red", "meanwhile": "nothing ships"}


async def _send(Session, w, values, caller="agent_participant"):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "preset": "decision_request", "values": values})


async def _press(Session, w, mid, index, value):
    return await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.r_human}/messages/{mid}/blocks/{index}/answer", {"value": value})


async def test_the_decision_form_is_stored_as_k2s_blocks_a_person_presses_and_the_answer_reaches_the_agent():
    engine, Session, w = await _world()
    try:
        r = await _send(Session, w, VALUES)
        assert r.status_code == 201, r.text
        body = _data(r)
        types = [b["type"] for b in body["blocks"]]
        assert types == ["header", "text", "choices", "actions", "fields"] and body["preset"] == "decision_request", types
        ci, ai = types.index("choices"), types.index("actions")
        assert body["blocks"][ci]["question"] == "Which way?" and [o["value"] for o in body["blocks"][ci]["options"]] == ["a", "b", "c"]
        mid = body["id"]
        # a person presses an option of the card (K2's road): a value the STORED block does not have is refused, a value it has is taken once
        assert (await _press(Session, w, mid, ci, "zzz")).status_code == 422
        ok = await _press(Session, w, mid, ci, "b")
        assert ok.status_code == 200, ok.text
        answer = _data(ok)["answer"]
        assert answer["value"] == "b" and answer["label"] == "Fix forward"
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        card = next(m for m in listed if m["id"] == mid)
        assert card["block_answers"] == {str(ci): answer} and card["preset"] == "decision_request"
        # …and the AGENT that asked is told: one line in the room, in the presser's name, addressed to the agent, with an Event row for it
        line = next(m for m in listed if m.get("block_answer") and m["block_answer"].get("message_id") == mid)
        assert line["block_answer"]["value"] == "b" and line["audience"] == [str(w.g_p)], line
        async with Session() as s:
            n = (await s.execute(text("SELECT count(*) FROM events WHERE recipient_id = :g AND payload::text LIKE :w"), {"g": w.g_p, "w": "%Fix forward%"})).scalar_one()
        assert n >= 1, "the agent has no event for the answer"
        # the buttons block is its own question: pressed separately
        btn = await _press(Session, w, mid, ai, "go")
        assert btn.status_code == 200 and _data(btn)["answer"]["label"] == "Deploy", btn.text
    finally:
        await engine.dispose()


async def test_options_that_break_k2s_rules_are_a_422_naming_the_slot_and_nothing_is_written():
    engine, Session, w = await _world()
    try:
        before = await _counts(Session)
        one = await _send(Session, w, {**VALUES, "options": OPTS[:1]})
        assert one.status_code == 422 and "values.options" in one.text, (one.status_code, one.text)
        twice = await _send(Session, w, {**VALUES, "options": [OPTS[0], {**OPTS[1], "value": "a"}]})
        assert twice.status_code == 422 and "values.options" in twice.text, twice.text
        loud = await _send(Session, w, {**VALUES, "actions": [{"value": "x", "label": "X", "style": "loud"}]})
        assert loud.status_code == 422 and "values.actions" in loud.text, loud.text
        assert await _counts(Session) == before, "a refused send wrote something"
        # a person cannot send the form (as for every form)
        assert (await _send(Session, w, VALUES, caller="participant")).status_code == 403
    finally:
        await engine.dispose()
