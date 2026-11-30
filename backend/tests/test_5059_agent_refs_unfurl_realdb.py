"""story 5059 (A) — an AGENT's words that point at an object are shown WITH that object (`msg_metadata['unfurl']`), on a real database and the real HTTP routes.

Red when: an agent's sentence with a reference carries no unfurl (the whole story: nobody has to ask for a card) · a person's sentence carries one · the words are dropped · more than one object is chosen (the FIRST that the agent
itself may see, the rest stay chips) · an object the agent cannot see is shown (or a «refused» one is posted — nothing is said at all) · a paragraph that is already ONE reference gets a second card · a number after the words of a
pull request (a story reference the server lifted by itself) makes a card · a number the server lifted from «#123» of a plain sentence makes none · a client can write the key · a deleted message still serves it.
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

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _story(Session, w, project, *, number=None, title="a story"):
    from app.models.pm import Story

    async with Session() as s:
        row = Story(id=uuid.uuid4(), org_id=w.org, project_id=project, title=title, status="backlog", story_number=number)
        s.add(row)
        await s.commit()
        return row.id


async def _doc(Session, w, project):
    from app.models.doc import Doc

    async with Session() as s:
        row = Doc(id=uuid.uuid4(), org_id=w.org, project_id=project, title="a doc", slug=f"s-{uuid.uuid4().hex[:8]}", content="")
        s.add(row)
        await s.commit()
        return row.id


def _tok(kind, ref, label="x"):
    return f"[{label}](entity:{kind}:{ref})"


async def _send(Session, w, caller, content, extra=None):
    r = await _as(Session, w, caller, "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": content, "mentioned_ids": [], **(extra or {})})
    return r


async def _stored(Session, room, message_id):
    async with Session() as s:
        row = (await s.execute(text("SELECT content, metadata FROM conversation_messages WHERE id = :m"), {"m": message_id})).one()
    return row[0], (row[1] or {})


async def test_an_agents_words_with_a_reference_are_kept_and_shown_with_the_object():
    engine, Session, w = await _world()
    try:
        sid = await _story(Session, w, w.p1)
        words = f"here it is {_tok('story', sid)} — please look"
        r = await _send(Session, w, "agent_participant", words)
        assert r.status_code == 201, r.text
        body = r.json().get("data") or r.json()
        assert body["unfurl"] == {"kind": "story", "ref": str(sid)}, body  # the answer of the send itself carries it
        content, meta = await _stored(Session, w.r_human, body["id"])
        assert content == words and meta.get("unfurl") == {"kind": "story", "ref": str(sid)}, (content, meta)  # the words stay · two words only
        assert "card" not in meta  # NOT a card (a card is drawn INSTEAD of the words)
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        rows = listed.json().get("data") or listed.json()
        assert [m["unfurl"] for m in rows if m["unfurl"]] == [{"kind": "story", "ref": str(sid)}]
    finally:
        await engine.dispose()


async def test_a_doc_is_shown_too_and_with_several_references_only_the_first_is_the_card():
    engine, Session, w = await _world()
    try:
        did = await _doc(Session, w, w.p1)
        s1 = await _story(Session, w, w.p1)
        s2 = await _story(Session, w, w.p1)
        r = await _send(Session, w, "agent_participant", f"the plan {_tok('doc', did)} and then {_tok('story', s1)} and {_tok('story', s2)}")
        assert r.status_code == 201, r.text
        body = r.json().get("data") or r.json()
        assert body["unfurl"] == {"kind": "doc", "ref": str(did)}, body  # the FIRST in the words · the others stay chips (their references are stored)
        assert len(body["references"]) == 3
    finally:
        await engine.dispose()


async def test_a_persons_words_with_the_same_reference_carry_no_unfurl():
    engine, Session, w = await _world()
    try:
        sid = await _story(Session, w, w.p1)
        r = await _send(Session, w, "participant", f"look {_tok('story', sid)}")
        assert r.status_code == 201, r.text
        body = r.json().get("data") or r.json()
        assert body["unfurl"] is None
        assert "unfurl" not in (await _stored(Session, w.r_human, body["id"]))[1]
    finally:
        await engine.dispose()


async def test_an_object_the_agent_cannot_see_is_not_shown_and_the_next_one_it_can_see_is():
    engine, Session, w = await _world()
    try:
        hidden = await _story(Session, w, w.p2)  # the agent has no access to P2
        mine = await _story(Session, w, w.p1)
        r = await _send(Session, w, "agent_participant", f"only {_tok('story', hidden)}")
        assert r.status_code == 201, r.text
        body = r.json().get("data") or r.json()
        assert body["unfurl"] is None and body["card"] is None  # nothing is said at all (no refused card either)
        r = await _send(Session, w, "agent_participant", f"{_tok('story', hidden)} then {_tok('story', mine)}")
        assert (r.json().get("data") or r.json())["unfurl"] == {"kind": "story", "ref": str(mine)}
    finally:
        await engine.dispose()


async def test_a_paragraph_that_is_already_one_reference_gets_no_second_card():
    engine, Session, w = await _world()
    try:
        sid = await _story(Session, w, w.p1)
        other = await _story(Session, w, w.p1)
        r = await _send(Session, w, "agent_participant", f"{_tok('story', sid)}")
        assert (r.json().get("data") or r.json())["unfurl"] is None  # the web already draws that line as a card
        r = await _send(Session, w, "agent_participant", f"intro {_tok('story', other)}\n\n{_tok('story', sid)}")
        assert (r.json().get("data") or r.json())["unfurl"] is None  # one of its paragraphs is already a card
    finally:
        await engine.dispose()


async def test_a_number_the_server_lifts_from_a_plain_sentence_is_shown_but_not_after_the_words_of_a_pull_request():
    engine, Session, w = await _world()
    try:
        number = 7000 + int(uuid.uuid4().int % 900)
        sid = await _story(Session, w, w.p1, number=number)
        r = await _send(Session, w, "agent_participant", f"done with #{number} today")
        body = r.json().get("data") or r.json()
        assert body["unfurl"] == {"kind": "story", "ref": str(sid)}, body  # a first-time agent writes «#123», not a token
        for words in (f"merged 풀 리퀘스트 #{number}", f"merged pull request #{number}", f"merge request #{number}", f"pull-request #{number}", f"merge-request #{number}", f"pull_request #{number}", f"머지 요청 #{number}", f"풀리퀘 #{number}"):
            r = await _send(Session, w, "agent_participant", words)
            body = r.json().get("data") or r.json()
            assert not body.get("references"), (words, body)  # story 5063 (AC6): the number of a pull request is no story's — the promotion leaves it alone (it used to lift it to a chip)
            assert body["unfurl"] is None, (words, body)  # … and so no card of a story
    finally:
        await engine.dispose()


async def test_a_client_cannot_write_the_key_and_a_deleted_message_serves_none():
    engine, Session, w = await _world()
    try:
        sid = await _story(Session, w, w.p1)
        forged = {"kind": "story", "ref": str(sid)}
        r = await _send(Session, w, "agent_participant", "plain words", extra={"unfurl": forged})
        if r.status_code == 201:
            body = r.json().get("data") or r.json()
            assert body["unfurl"] is None
            assert "unfurl" not in (await _stored(Session, w.r_human, body["id"]))[1]
        else:
            assert r.status_code == 422, r.text
        r = await _send(Session, w, "agent_participant", f"look {_tok('story', sid)}")
        mid = (r.json().get("data") or r.json())["id"]
        gone = await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{mid}")
        assert gone.status_code == 200, gone.text
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        rows = listed.json().get("data") or listed.json()
        assert [m["unfurl"] for m in rows if m["id"] == mid] == [None]
    finally:
        await engine.dispose()
