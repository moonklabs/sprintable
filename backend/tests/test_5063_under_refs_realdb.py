"""story 5063 (K3) — what the PRODUCT does for an agent nobody has taught, on a real database and the real HTTP routes.

Red when: an agent that reports on TWO OR MORE of the stories / tasks GIVEN to it does not get a progress card under its words (`under_refs` — pointers only: kind + id, never a title or a state: those are read for each viewer when the
card is drawn) · the pointers carry anything else · an object the agent may not see (or was not given) is pointed at · one given object makes a card (it stays the one-object `unfurl`) · a person's words get one · a client can write the key
· more than the cap are kept · a message that already carries blocks gets one · a tombstone serves it · the answer of an agent's send does not tell it that a numbered question could be buttons (`use_choices`) / which «#N» became a story
(`hash_numbers_lifted`) · a person's send carries hints · the number of a pull request / a row of a table is turned into a story.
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


async def _story(Session, w, project, *, assignee=None, number=None, title="a story", status="in-progress"):
    from app.models.pm import Story

    async with Session() as s:
        row = Story(id=uuid.uuid4(), org_id=w.org, project_id=project, title=title, status=status, story_number=number, assignee_id=assignee)
        s.add(row)
        await s.commit()
        return row.id


async def _task(Session, w, story, *, assignee=None):
    from app.models.pm import Task

    async with Session() as s:
        row = Task(id=uuid.uuid4(), org_id=w.org, story_id=story, title="a task", assignee_id=assignee, status="todo")
        s.add(row)
        await s.commit()
        return row.id


def _tok(kind, ref, label="x"):
    return f"[{label}](entity:{kind}:{ref})"


async def _send_agents(Session, w, content):
    """the room of AGENTS ONLY of the shared world (P1 · g_p and g_2) — story 5082: the old reading of «a report» (three objects, or what is given to the agent) holds there; a room with a person in it asks two"""
    return await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_agents}/messages", {"content": content, "mentioned_ids": []})


async def _send(Session, w, caller, content, extra=None):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": content, "mentioned_ids": [], **(extra or {})})


def _data(r):
    return r.json().get("data") or r.json()


def _hints(r):
    """the hints ride BESIDE the message (`{data, references?, hints?}` — as `references` · `delivery` do)"""
    return r.json().get("hints")


async def _stored(Session, message_id):
    async with Session() as s:
        return (await s.execute(text("SELECT metadata FROM conversation_messages WHERE id = :m"), {"m": message_id})).scalar_one() or {}


async def test_words_that_point_at_two_given_stories_get_a_progress_card_of_pointers_only():
    engine, Session, w = await _world()
    try:
        a = await _story(Session, w, w.p1, assignee=w.g_p, title="SECRET-TITLE-A")
        b = await _story(Session, w, w.p1, assignee=w.g_p, title="SECRET-TITLE-B")
        r = await _send(Session, w, "agent_participant", f"working on {_tok('story', a)} and {_tok('story', b)}")
        assert r.status_code == 201, r.text
        body = _data(r)
        assert body["under_refs"] == [{"kind": "story", "ref": str(a)}, {"kind": "story", "ref": str(b)}], body  # the order of the agent's own words
        assert body["unfurl"] is None  # the card holds both: no single card besides
        meta = await _stored(Session, body["id"])
        assert meta["under_refs"] == body["under_refs"]
        assert "SECRET-TITLE" not in str(meta), meta  # pointers only: no title · no state is stored
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        assert next(m for m in listed if m["id"] == body["id"])["under_refs"] == body["under_refs"]
    finally:
        await engine.dispose()


async def test_one_given_story_stays_the_one_object_card_and_a_story_not_given_does_not_count():
    engine, Session, w = await _world()
    try:
        mine = await _story(Session, w, w.p1, assignee=w.g_p)
        other = await _story(Session, w, w.p1, assignee=None)  # nobody's
        r = await _send_agents(Session, w, f"{_tok('story', mine)} and {_tok('story', other)}")  # (a room of agents only: the story not given does not count — as in story 5063)
        body = _data(r)
        assert body["under_refs"] is None and body["unfurl"] == {"kind": "story", "ref": str(mine)}, body
        assert "under_refs" not in await _stored(Session, body["id"])
        # story 5082 (PO 12-01): in a room that has a PERSON in it two objects the agent may see are a report whoever holds them — the card tells the person how they stand
        human = _data(await _send(Session, w, "agent_participant", f"{_tok('story', mine)} and {_tok('story', other)}"))
        assert human["under_refs"] == [{"kind": "story", "ref": str(mine)}, {"kind": "story", "ref": str(other)}], human
    finally:
        await engine.dispose()


async def test_a_given_story_the_agent_cannot_see_is_left_out_and_a_second_assignee_row_counts():
    engine, Session, w = await _world()
    try:
        hidden = await _story(Session, w, w.p2, assignee=w.g_p)  # given to it, but the agent has no access to P2
        s1 = await _story(Session, w, w.p1, assignee=w.g_p)
        s2 = await _story(Session, w, w.p1, assignee=None)
        async with Session() as s:  # given through the many-assignees table
            await s.execute(text("INSERT INTO story_assignees (id, org_id, story_id, member_id) VALUES (:i, :o, :s, :m)"), {"i": uuid.uuid4(), "o": w.org, "s": s2, "m": w.g_p})
            await s.commit()
        r = await _send(Session, w, "agent_participant", f"{_tok('story', hidden)} {_tok('story', s1)} {_tok('story', s2)}")
        body = _data(r)
        assert body["under_refs"] == [{"kind": "story", "ref": str(s1)}, {"kind": "story", "ref": str(s2)}], body  # the hidden one is not pointed at
    finally:
        await engine.dispose()


async def test_given_tasks_make_the_card_too_and_the_cap_is_eight():
    engine, Session, w = await _world()
    try:
        parent = await _story(Session, w, w.p1, assignee=None)
        t1 = await _task(Session, w, parent, assignee=w.g_p)
        t2 = await _task(Session, w, parent, assignee=w.g_p)
        body = _data(await _send(Session, w, "agent_participant", f"{_tok('task', t1)} {_tok('task', t2)}"))
        assert body["under_refs"] == [{"kind": "task", "ref": str(t1)}, {"kind": "task", "ref": str(t2)}], body
        # a task whose parent story is deleted is not pointed at (the card would read a task of a story that is gone)
        dead_parent = await _story(Session, w, w.p1, assignee=None)
        t_dead = await _task(Session, w, dead_parent, assignee=w.g_p)
        async with Session() as s_:
            await s_.execute(text("UPDATE stories SET deleted_at = now() WHERE id = :i"), {"i": dead_parent})
            await s_.commit()
        assert _data(await _send(Session, w, "agent_participant", f"{_tok('task', t1)} {_tok('task', t_dead)}"))["under_refs"] is None
        t3 = await _task(Session, w, parent, assignee=None)  # a task nobody holds does not count: one held + one not = no card (a room of agents only — story 5082: with a person in the room two visible objects are a report)
        one = _data(await _send_agents(Session, w, f"{_tok('task', t1)} {_tok('task', t3)}"))
        assert one["under_refs"] is None, one
        stranger = await _task(Session, w, parent, assignee=w.g_2)  # held by ANOTHER agent
        assert _data(await _send_agents(Session, w, f"{_tok('task', t1)} {_tok('task', stranger)}"))["under_refs"] is None
        assert _data(await _send(Session, w, "agent_participant", f"{_tok('task', t1)} {_tok('task', stranger)}"))["under_refs"] == [{"kind": "task", "ref": str(t1)}, {"kind": "task", "ref": str(stranger)}]  # (the room with a person: two visible objects)
        many = [await _story(Session, w, w.p1, assignee=w.g_p) for _ in range(10)]
        body = _data(await _send(Session, w, "agent_participant", " ".join(_tok("story", i) for i in many)))
        assert body["under_refs"] == [{"kind": "story", "ref": str(i)} for i in many[:8]], body
    finally:
        await engine.dispose()


async def test_a_person_gets_none_a_client_cannot_write_it_blocks_get_none_and_a_tombstone_serves_none():
    engine, Session, w = await _world()
    try:
        a = await _story(Session, w, w.p1, assignee=w.g_p)
        b = await _story(Session, w, w.p1, assignee=w.g_p)
        words = f"{_tok('story', a)} {_tok('story', b)}"
        assert _data(await _send(Session, w, "participant", words))["under_refs"] is None  # a person's words
        forged = await _send(Session, w, "agent_participant", "plain", extra={"under_refs": [{"kind": "story", "ref": str(a)}, {"kind": "story", "ref": str(b)}]})
        if forged.status_code == 201:
            assert _data(forged)["under_refs"] is None and "under_refs" not in await _stored(Session, _data(forged)["id"])
        else:
            assert forged.status_code == 422, forged.text
        with_blocks = await _send(Session, w, "agent_participant", words, extra={"blocks": [{"type": "text", "text": "hi"}]})
        assert _data(with_blocks)["under_refs"] is None
        mid = _data(await _send(Session, w, "agent_participant", words))["id"]
        gone = await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{mid}")
        assert gone.status_code == 200
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        assert next(m for m in listed if m["id"] == mid)["under_refs"] is None
    finally:
        await engine.dispose()


async def test_the_answer_of_an_agents_send_says_when_a_numbered_question_could_be_buttons():
    engine, Session, w = await _world()
    try:
        q = "어느 쪽으로 갈까요?\n1. 한 번에 배포\n2. 나눠서 배포\n3. 다음 주로 미룸"
        r = await _send(Session, w, "agent_participant", q)
        assert [h["code"] for h in _hints(r)] == ["use_choices"], _hints(r)
        assert "choices" in _hints(r)[0]["text"] and _data(r)["content"] == q  # the words are untouched
        assert _hints(await _send(Session, w, "participant", q)) is None  # a person's send carries none
        assert _hints(await _send(Session, w, "agent_participant", "오늘은 배포 끝\n1. 완료\n2. 확인")) is None  # a list without a question
        ok = await _send(Session, w, "agent_participant", "", extra={"blocks": [{"type": "choices", "question": q[:20], "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}]}]})
        assert _hints(ok) is None  # it already sends the card
    finally:
        await engine.dispose()


async def test_the_answer_names_every_number_the_server_turned_into_a_story_and_a_pull_request_or_a_row_number_is_not_turned():
    engine, Session, w = await _world()
    try:
        n1 = 7000 + int(uuid.uuid4().int % 900)
        await _story(Session, w, w.p1, number=n1, title="the story")
        r = await _send(Session, w, "agent_participant", f"finished #{n1} today")
        hint = next(h for h in _hints(r) if h["code"] == "hash_numbers_lifted")
        assert [x["number"] for x in hint["lifted"]] == [f"#{n1}"] and "backticks" in hint["text"], hint
        # the pull request / the row words of the 11-30 evidence: not lifted, no chip, no hint
        for words in (f"PR 번호 «#{n1}» · 표 줄 «#{n1}»", f"pull request #{n1}", f"merge request #{n1}", f"표 줄 #{n1}"):
            r = await _send(Session, w, "agent_participant", words)
            assert not r.json().get("references") and _hints(r) is None, (words, r.json())
        table = f"| 번호 | 제목 |\n|---|---|\n| #{n1} | a |"
        r = await _send(Session, w, "agent_participant", table)
        assert not r.json().get("references"), r.json()  # a number column of a table is no story
        table2 = f"| 장 | 제목 |\n|---|---|\n| #{n1} | a |"
        r = await _send(Session, w, "agent_participant", table2)
        assert r.json().get("references"), r.json()  # a story column still lifts
    finally:
        await engine.dispose()
