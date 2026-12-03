"""story 5122 — an agent a person DELETED (the name shell of 5055 ③) is read as «{name} (지운 에이전트)» in EVERY place a name is read — the bell (title · sender_name) · the activity stream · the room's
sender line and its participants · the chat list — through the one function (`member_resolver.retired_display_name`), so no place says it differently. Two deleted agents in one room stay two (the name is kept).
The database keeps `members.name` as it was (the label is made when it is read); a switched-off but NOT deleted agent keeps its plain name. Real database; the deletion is the product's own (`retire_inactive`)."""
from __future__ import annotations

import re as _re

import pytest

from tests.test_5121_rename_reads_live_name_realdb import (  # noqa: F401  (fixtures)
    NEW,
    OLD,
    _bell_rows,
    _dispose_global_engine_after_test,
    _run,
    anyio_backend,
)
from tests.test_3106_message_sender_runtime_type_realdb import _REAL_DB_URL

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="a real PG is needed"),
    pytest.mark.anyio,
]

LABEL = "지운 에이전트"
TAGGED = f"{OLD} ({LABEL})"


def _no_bare_old(text: str) -> bool:
    """every «Zorblax» in the text is followed by « (지운 에이전트)» — the plain old name is nowhere"""
    return not _re.search(rf"{OLD}(?! \({LABEL}\))", text)


async def _talk(app, w, c):
    """the person mentions the agent · the agent mentions the person and writes a plain line"""
    base = f"/api/v2/conversations/{w.conv.id}"
    w.as_(app, "human")
    assert (await c.post(f"{base}/messages", json={"content": "a line from the person", "mentioned_ids": [str(w.agent.id)]})).status_code == 201
    w.as_(app, "agent")
    assert (await c.post(f"{base}/messages", json={"content": "hello person", "mentioned_ids": [str(w.human.id)]})).status_code == 201
    assert (await c.post(f"{base}/messages", json={"content": "a plain line from the agent"})).status_code == 201


async def _switch_off(w, *, days_ago: int = 30):
    from sqlalchemy import text

    async with w.Session() as s:
        await s.execute(text("UPDATE members SET is_active = false, updated_at = now() - make_interval(days => :n) WHERE id = :m"), {"n": days_ago, "m": w.agent.id})
        await s.commit()


async def _delete(w):
    from app.services.agent_retire import retire_inactive

    async with w.Session() as s:
        out = await retire_inactive(s, w.org.id, older_than_days=14, dry_run=False)
        await s.commit()
    assert out["agents"] == 1, out


async def _after_deleting(app, w, c):
    await _talk(app, w, c)
    await _switch_off(w)
    await _delete(w)
    w.as_(app, "human")


async def test_the_bell_names_a_deleted_agent_with_the_label_and_a_switched_off_one_by_its_plain_name():
    async def body(app, w, c):
        await _talk(app, w, c)
        await _switch_off(w)
        w.as_(app, "human")
        before = {r["type"]: r for r in _bell_rows(await c.get("/api/v2/notifications"))}
        assert before["conversation.mention"]["title"] == f"{OLD}님이 나를 멘션했어요", "switched off is not deleted: the plain name"
        await _delete(w)
        w.as_(app, "human")
        rows = _bell_rows(await c.get("/api/v2/notifications"))
        kinds = {r["type"]: r for r in rows}
        assert kinds["conversation.mention"]["title"] == f"{TAGGED}님이 나를 멘션했어요"
        assert kinds["conversation.message"]["title"] == f"{TAGGED}님의 새 메시지"
        for r in rows:
            assert _no_bare_old(str(r)), r
            if r["type"] in ("conversation.mention", "conversation.message"):
                assert r["event"]["sender_name"] == TAGGED
    await _run(body)


async def test_the_activity_stream_and_the_event_bell_read_the_label_too():
    async def body(app, w, c):
        await _after_deleting(app, w, c)
        r = await c.get("/api/v2/activity-stream")
        assert r.status_code == 200 and _no_bare_old(r.text), r.text[:300]
        mine = [i for i in r.json()["items"] if isinstance(i["payload"].get("sender"), dict) and i["payload"]["sender"]["id"] == str(w.agent.id)]
        assert mine and all(i["payload"]["sender"]["name"] == TAGGED and i["payload"]["summary"].startswith(f"{TAGGED}: ") for i in mine), mine[:1]
        ev = await c.get("/api/v2/event-notifications")
        assert ev.status_code == 200 and _no_bare_old(ev.text) and TAGGED in ev.text, ev.text[:300]
    await _run(body)


async def test_the_room_names_the_sender_and_the_participants_with_the_label_not_the_old_name():
    """the line's CONTENT is the line (the past stays); its author's name is read like everywhere else"""
    async def body(app, w, c):
        await _after_deleting(app, w, c)
        msgs = await c.get(f"/api/v2/conversations/{w.conv.id}/messages")
        assert msgs.status_code == 200, msgs.text[:300]
        assert "a plain line from the agent" in msgs.text, "the line is still read"
        assert _no_bare_old(msgs.text) and TAGGED in msgs.text, [m for m in _re.findall(r".{60}Zorblax.{60}", msgs.text)][:2]
        detail = await c.get(f"/api/v2/conversations/{w.conv.id}")
        assert detail.status_code == 200 and _no_bare_old(detail.text), detail.text[:300]
    await _run(body)


async def test_the_chat_list_names_a_deleted_agents_room_with_the_label():
    async def body(app, w, c):
        await _after_deleting(app, w, c)
        lst = await c.get("/api/v2/conversations")
        assert lst.status_code == 200 and _no_bare_old(lst.text), lst.text[:400]
    await _run(body)


async def test_the_label_is_one_function_with_the_name_kept_and_both_languages():
    from app.services.member_resolver import retired_display_name

    assert retired_display_name("Ann") == "Ann (지운 에이전트)" and retired_display_name("Ben") == "Ben (지운 에이전트)"
    assert retired_display_name("Ann", "en") == "Ann (deleted agent)"
    assert retired_display_name(None) is None and retired_display_name("") is None, "a deleted agent with no name stays unnamed (the caller's own wording)"


async def test_the_anchor_resolver_reads_the_label_too(monkeypatch):
    """`member_ssot_resolver_shadow` (off by default) switches `lookup_members_by_ids` to the anchor lookup — the same name is read there"""
    from app.core.config import settings
    from app.services.member_resolver import lookup_members_by_ids

    async def body(app, w, c):
        await _talk(app, w, c)
        await _switch_off(w)
        monkeypatch.setattr(settings, "member_ssot_resolver_shadow", True)
        async with w.Session() as s:
            plain = (await lookup_members_by_ids({w.agent.id}, s))[w.agent.id]
        assert plain.name == OLD and plain.retired is False, "switched off is not deleted"
        await _delete(w)
        async with w.Session() as s:
            got = (await lookup_members_by_ids({w.agent.id}, s))[w.agent.id]
        assert got.name == TAGGED and got.retired is True, got
    await _run(body)
