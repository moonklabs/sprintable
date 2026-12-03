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
        words = f"the plan {_tok('doc', did)} and then {_tok('story', s1)} and {_tok('story', s2)}"
        r = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_agents}/messages", {"content": words, "mentioned_ids": []})  # (a room of agents only)
        assert r.status_code == 201, r.text
        body = r.json().get("data") or r.json()
        assert body["unfurl"] == {"kind": "doc", "ref": str(did)}, body  # the FIRST in the words · the others stay chips (their references are stored)
        assert len(body["references"]) == 3
        # story 5082 (PO 12-01): in a room with a PERSON in it the two stories the agent may see are a report: the progress card holds them and there is no single card besides
        human = (await _send(Session, w, "agent_participant", words)).json()
        human = human.get("data") or human
        assert human["under_refs"] == [{"kind": "story", "ref": str(s1)}, {"kind": "story", "ref": str(s2)}] and human["unfurl"] is None, human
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


# ── story 5063 AC7 (PO 11-30): an ADDRESS in an agent's words is never rewritten; the story its pull request is linked to (story 3652) is the card under the words
async def _pr_link(Session, w, story_id, *, number, repo="moonklabs/sprintable"):
    from app.models.pull_request_story_link import PullRequestStoryLink

    async with Session() as s:
        s.add(PullRequestStoryLink(id=uuid.uuid4(), org_id=w.org, story_id=story_id, repo_full_name=repo, pr_number=number, link_source="explicit", confidence="high"))
        await s.commit()


async def test_a_pr_address_stays_as_written_and_its_story_is_the_card():
    engine, Session, w = await _world()
    try:
        sid = await _story(Session, w, w.p1, title="the linked story")
        number = 6000 + int(uuid.uuid4().int % 900)
        await _pr_link(Session, w, sid, number=number)
        for tail in ("", "#issuecomment-4821", "/files", "?w=1"):
            words = f"see https://github.com/moonklabs/sprintable/pull/{number}{tail} merged"
            r = await _send(Session, w, "agent_participant", words)
            assert r.status_code == 201, r.text
            body = r.json().get("data") or r.json()
            assert body["content"] == words, (tail, body["content"])  # not one character of the address changed
            assert body["unfurl"] == {"kind": "story", "ref": str(sid)}, (tail, body)  # the card under the words
            stored, meta = await _stored(Session, w, body["id"])
            assert stored == words and meta.get("unfurl") == {"kind": "story", "ref": str(sid)}
            async with Session() as s:  # … and the story is a stored REFERENCE of the message (origin auto) though no token in the words points at it
                refs = (await s.execute(text("SELECT target_id, origin FROM entity_references WHERE source_type = 'chat_message' AND source_id = :m AND target_type = 'story'"), {"m": body["id"]})).all()
            assert [(str(r_[0]), r_[1]) for r_ in refs] == [(str(sid), "auto")], (tail, refs)
        r = await _send(Session, w, "participant", f"see https://github.com/moonklabs/sprintable/pull/{number}#issuecomment-1")
        body = r.json().get("data") or r.json()
        assert body["content"].endswith("#issuecomment-1") and body["unfurl"] is None  # a person's words carry no card (a person who wants one asks)
        async with Session() as s:  # (the reference is kept for a person's words too — story 3652's value; only the card is the agent's)
            refs = (await s.execute(text("SELECT target_id FROM entity_references WHERE source_type = 'chat_message' AND source_id = :m AND target_type = 'story'"), {"m": body["id"]})).all()
        assert [str(r_[0]) for r_ in refs] == [str(sid)]
    finally:
        await engine.dispose()


async def test_the_card_of_a_pr_address_follows_the_same_sight_rule_deleted_and_hidden_stories_make_none():
    engine, Session, w = await _world()
    try:
        number = 6000 + int(uuid.uuid4().int % 900)
        hidden = await _story(Session, w, w.p2)  # the agent has no access to P2
        await _pr_link(Session, w, hidden, number=number)
        words = f"see https://github.com/moonklabs/sprintable/pull/{number}#issuecomment-1"
        r = await _send(Session, w, "agent_participant", words)
        body = r.json().get("data") or r.json()
        assert body["content"] == words and body["unfurl"] is None
        async with Session() as s:  # codex 11-30: the story of a project the SENDER has no access to is no reference of the message either (an address must not hand its id to the room's readers)
            refs = (await s.execute(text("SELECT count(*) FROM entity_references WHERE source_type = 'chat_message' AND source_id = :m AND target_type = 'story'"), {"m": body["id"]})).scalar()
        assert refs == 0, refs
        assert not (body.get("references") or [])
        gone = await _story(Session, w, w.p1)
        await _pr_link(Session, w, gone, number=number + 1)
        async with Session() as s:
            await s.execute(text("UPDATE stories SET deleted_at = now() WHERE id = :i"), {"i": gone})
            await s.commit()
        r = await _send(Session, w, "agent_participant", f"see https://github.com/moonklabs/sprintable/pull/{number + 1}")
        assert (r.json().get("data") or r.json())["unfurl"] is None
        mine = await _story(Session, w, w.p1)
        await _pr_link(Session, w, mine, number=number + 2)
        r = await _send(Session, w, "agent_participant", f"https://github.com/moonklabs/sprintable/pull/{number} then https://github.com/moonklabs/sprintable/pull/{number + 2}")
        assert (r.json().get("data") or r.json())["unfurl"] == {"kind": "story", "ref": str(mine)}  # the first the agent may see
    finally:
        await engine.dispose()


async def test_an_edit_keeps_the_reference_of_a_pr_address_the_words_do_not_carry_as_a_token():
    """the full reconcile of an edit deletes a reference the words no longer carry — the story of a PR address is carried by the ADDRESS (kept as written), so the edit road hands it in again (`extra_story_ids`)"""
    from app.services.mention_parser import reconcile_chat_mentions
    from app.services.reference_registry import WRITE_TARGET_TYPES_WITH_TARGET_ONLY

    engine, Session, w = await _world()
    try:
        sid = await _story(Session, w, w.p1)
        number = 6000 + int(uuid.uuid4().int % 900)
        await _pr_link(Session, w, sid, number=number)
        words = f"see https://github.com/moonklabs/sprintable/pull/{number}#issuecomment-1"
        r = await _send(Session, w, "agent_participant", words)
        body = r.json().get("data") or r.json()
        mid = uuid.UUID(body["id"])
        count = "SELECT count(*) FROM entity_references WHERE source_type = 'chat_message' AND source_id = :m AND target_type = 'story'"
        async with Session() as s:
            assert (await s.execute(text(count), {"m": mid})).scalar() == 1
            sender = (await s.execute(text("SELECT sender_id FROM conversation_messages WHERE id = :m"), {"m": mid})).scalar()
            await reconcile_chat_mentions(s, org_id=w.org, message_id=mid, content=words, created_by=sender, target_types=WRITE_TARGET_TYPES_WITH_TARGET_ONLY, extra_story_ids=(sid,))
            await s.commit()
            assert (await s.execute(text(count), {"m": mid})).scalar() == 1  # kept
            await reconcile_chat_mentions(s, org_id=w.org, message_id=mid, content=words, created_by=sender, target_types=WRITE_TARGET_TYPES_WITH_TARGET_ONLY)
            await s.commit()
            assert (await s.execute(text(count), {"m": mid})).scalar() == 0  # (what the words no longer carry goes — the reason the edit road hands the story in)
    finally:
        await engine.dispose()
