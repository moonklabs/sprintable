"""story 5242 — a PERSON sends a `form` card an agent made: stored ONCE · served on the card · told to the agent as one line + `block_answer.values` — on a real database and the real HTTP path.

Red when: a sent form is not kept / not served with its `values` · the agent does not receive the whole values (`metadata.block_answer.values`) · the line in the room is not cut short · `value` and `values` mix (either way,
either block kind) · a value is checked against anything but the STORED fields (unknown id · missing required · a moment without its offset · out of range) and something is still stored · a second send (same person ·
another person · two at once) changes the answer · an agent can send · a person outside the room can send.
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


_FORM = {
    "type": "form", "title": "Trip",
    "fields": [
        {"id": "when", "kind": "date", "label": "Day", "required": True},
        {"id": "at", "kind": "date", "mode": "datetime", "label": "Time"},
        {"id": "note", "kind": "text", "label": "Note", "multiline": True, "max_length": 2000},
        {"id": "ok", "kind": "check", "label": "Agree"},
        {"id": "tags", "kind": "multi", "label": "Tags", "options": [{"value": "a", "label": "Alpha"}, {"value": "b", "label": "Beta"}]},
        {"id": "level", "kind": "slider", "label": "Level", "min": 0, "max": 10, "step": 2},
    ],
}
_CHOICES = {"type": "choices", "question": "Which way?", "options": [{"value": "a", "label": "Roll back"}, {"value": "b", "label": "Fix forward"}]}
_BLOCKS = [{"type": "header", "text": "Plan"}, _FORM, _CHOICES]
_GOOD = {"when": "2026-12-31", "at": "2026-12-31T09:30:00+09:00", "note": "bring the keys", "ok": True, "tags": ["b"], "level": 4}


def _data(r):
    body = r.json()
    return body.get("data") or body


async def _card(Session, w, blocks=None):
    r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": blocks or _BLOCKS})
    assert r.status_code == 201, r.text
    return _data(r)["id"]


async def _send(Session, w, caller, mid, idx, body, room=None):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{room or w.r_human}/messages/{mid}/blocks/{idx}/answer", body)


async def _lines(Session, w):
    async with Session() as s:
        return (await s.execute(text("SELECT id, sender_id, content, mentioned_ids, metadata FROM conversation_messages WHERE conversation_id = :c AND metadata ? 'block_answer'"), {"c": w.r_human})).all()


async def _stored(Session, mid):
    async with Session() as s:
        return (await s.execute(text("SELECT metadata -> 'block_answers' FROM conversation_messages WHERE id = :m"), {"m": mid})).scalar_one()


async def test_a_sent_form_is_stored_served_and_told_to_the_agent_with_all_its_values():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        r = await _send(Session, w, "participant", mid, 1, {"values": _GOOD})
        assert r.status_code == 200, r.text
        answer = _data(r)["answer"]
        assert answer["value"] == "submitted" and answer["values"] == _GOOD and answer["by"]["id"] == str(w.h_a), answer
        assert "Day: 2026-12-31" in answer["label"] and "Tags: Beta" in answer["label"] and "Agree: " in answer["label"], answer["label"]  # (the org's own language says yes/no)
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        card = next(m for m in listed if m["id"] == mid)
        assert card["block_answers"] == {"1": answer}, card["block_answers"]
        assert card["blocks"][1]["type"] == "form" and [f["id"] for f in card["blocks"][1]["fields"]] == ["when", "at", "note", "ok", "tags", "level"]
        (line,) = await _lines(Session, w)
        assert line.sender_id == w.h_a and answer["label"] in line.content and "bring the keys" in line.content and "Trip" in line.content, line.content
        assert [str(x) for x in line.mentioned_ids] == [str(w.g_p)]
        assert line.metadata["activation"] == {"audience": [str(w.g_p)], "kind": "result", "expects_response": False}
        ba = line.metadata["block_answer"]
        assert ba["block_type"] == "form" and ba["values"] == _GOOD and ba["value"] == "submitted" and ba["block_index"] == 1 and ba["message_id"] == mid, ba
        assert ba["fields"] == [{"id": f["id"], "label": f["label"], "kind": f["kind"]} for f in _FORM["fields"]], ba["fields"]
        served = next(m for m in listed if m["id"] == str(line.id))
        assert served["block_answer"]["values"] == _GOOD, served
        # the choices block of the same card is still open — a form takes only its own `values`
        assert (await _send(Session, w, "participant", mid, 2, {"value": "a"})).status_code == 200
    finally:
        await engine.dispose()


async def test_the_line_in_the_room_is_cut_short_but_the_agent_gets_the_whole_note():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        note = ("long words " * 200)[:2000]
        r = await _send(Session, w, "participant", mid, 1, {"values": {**_GOOD, "note": note}})
        assert r.status_code == 200, r.text
        (line,) = await _lines(Session, w)
        assert len(line.content) < 700 and note not in line.content, len(line.content)
        assert line.metadata["block_answer"]["values"]["note"] == note  # the whole value is where an agent reads structure
        assert _data(r)["answer"]["values"]["note"] == note
    finally:
        await engine.dispose()


async def test_value_and_values_never_mix_and_each_block_kind_takes_only_its_own():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        for idx, body in (
            (1, {"value": "x"}),                       # a form with a button's value
            (1, {"value": "x", "values": _GOOD}),      # both
            (1, {}),                                   # neither
            (1, {"values": _GOOD, "label": "Pwned"}),  # an extra key
            (2, {"values": {"a": 1}}),                 # a button block with values
            (2, {"value": "a", "values": _GOOD}),
            (1, {"values": {f"f{k}": 1 for k in range(11)}}),
        ):
            r = await _send(Session, w, "participant", mid, idx, body)
            assert r.status_code == 422, (idx, body, r.text)
        assert await _stored(Session, mid) is None and await _lines(Session, w) == []
    finally:
        await engine.dispose()


async def test_values_are_checked_against_the_stored_fields_and_nothing_is_stored_on_a_miss():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        for patch, field in (
            ({"nope": 1}, "nope"),
            ({"when": None}, "when"),
            ({"at": "2026-12-31T09:30:00"}, "at"),   # (a clock time with no offset)
            ({"level": 5}, "level"),
            ({"tags": ["z"]}, "tags"),
            ({"note": "x" * 2001}, "note"),
            ({"ok": "yes"}, "ok"),
        ):
            r = await _send(Session, w, "participant", mid, 1, {"values": {**_GOOD, **patch}})
            assert r.status_code == 422, (patch, r.text)
            assert f"values.{field}:" in r.text, (patch, r.text)
        assert await _stored(Session, mid) is None and await _lines(Session, w) == []
        # a form with only what is required passes, and the empty optional ones are not kept
        ok = await _send(Session, w, "participant", mid, 1, {"values": {"when": "2026-01-02", "note": "", "tags": []}})
        assert ok.status_code == 200 and _data(ok)["answer"]["values"] == {"when": "2026-01-02"}, ok.text
    finally:
        await engine.dispose()


async def test_a_second_send_changes_nothing_and_says_what_stands():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        assert (await _send(Session, w, "participant", mid, 1, {"values": _GOOD})).status_code == 200
        again = await _send(Session, w, "participant", mid, 1, {"values": {"when": "2027-01-01"}})
        assert again.status_code == 409, again.text
        err = again.json()["error"]
        assert err["code"] == "BLOCK_ALREADY_ANSWERED" and err["answer"]["values"] == _GOOD, err
        from app.main import app
        from tests.test_4846_ac14_room_reads_realdb import _client_for, _setup_app_human

        await _setup_app_human(app, Session, w.u_b, w.org)
        try:
            async with _client_for(app) as c:
                other = await c.post(f"/api/v2/conversations/{w.r_human}/messages/{mid}/blocks/1/answer", json={"values": {"when": "2027-02-02"}})
        finally:
            app.dependency_overrides.clear()
        assert other.status_code == 409 and other.json()["error"]["answer"]["values"] == _GOOD, other.text
        assert len(await _lines(Session, w)) == 1
    finally:
        await engine.dispose()


async def test_two_sends_at_once_one_wins():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        from app.services.chat_block_answers import BlockAnswerError, answer_block

        async def send(member_id, day):
            async with Session() as s:
                name = (await s.execute(text("SELECT name FROM members WHERE id = :m"), {"m": member_id})).scalar_one()
                member = SimpleNamespace(type="human", id=member_id, name=name)
                try:
                    await answer_block(s, org_id=w.org, conversation_id=uuid.UUID(str(w.r_human)), message_id=uuid.UUID(mid), block_index=1, values={"when": day}, member=member)
                    await s.commit()
                    return "won"
                except BlockAnswerError as e:
                    await s.rollback()
                    return e.status

        from app.services import org_locale

        arrived = {"n": 0}
        both = asyncio.Event()
        real = org_locale.resolve_org_locale

        async def held(db, org_id):  # (both sends are held between «read the card» and «write the answer»: the row lock is what keeps one of them out)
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
            results = await asyncio.gather(send(w.h_a, "2026-01-01"), send(w.h_b, "2026-02-02"))
        finally:
            org_locale.resolve_org_locale = real
        assert sorted(map(str, results)) == ["409", "won"], results
        assert len(await _lines(Session, w)) == 1
    finally:
        await engine.dispose()


async def test_an_agent_and_a_person_outside_the_room_cannot_send():
    engine, Session, w = await _world()
    try:
        mid = await _card(Session, w)
        assert (await _send(Session, w, "agent_participant", mid, 1, {"values": _GOOD})).status_code == 403
        for caller in ("member_outside", "org_owner"):
            assert (await _send(Session, w, caller, mid, 1, {"values": _GOOD})).status_code == 403, caller
        assert await _stored(Session, mid) is None and await _lines(Session, w) == []
    finally:
        await engine.dispose()


async def test_a_form_the_server_does_not_fit_is_refused_naming_its_place_on_send():
    engine, Session, w = await _world()
    try:
        bad = {"type": "form", "fields": [{"id": "a", "kind": "check", "label": "ok"}, {"id": "b", "kind": "slider", "label": "s", "min": 0, "max": 5, "step": 0}]}
        r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": [{"type": "header", "text": "x"}, bad]})
        assert r.status_code == 422 and "blocks[1].fields[1]: step must be more than 0" in r.text, r.text
        r = await _as(Session, w, "participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": [_FORM]})
        assert r.status_code in (403, 422), r.text   # (a person never writes blocks — as before)
    finally:
        await engine.dispose()
