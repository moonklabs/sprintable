"""story 5064 (K4) — an organisation's own chat forms, on a real database and the real HTTP routes: an ORG ADMIN saves a form, an agent calls it as `org.<name>` + values, a card lands in the room.

Red when: anyone but an organisation admin / owner (a plain member · an agent) can create / change / delete a form or open the builder's preview · a form saved by another organisation can be listed, called, changed or deleted · a
form the K1 vocabulary refuses (or a bad name · an unused slot · the 31st form) is saved — and a refused save writes NOTHING · a call of a form does not spread as the saved recipe says (a blank leaves an empty line · a value that does
not fit is not refused naming `values.<slot>`) · a `ref` in a form (a value OR a block the admin wrote into the recipe) is not checked against the SENDING agent's own rights at the call · a form the vocabulary has moved under is not named
`broken` in the listing and does not still send (as words, telling the sender why) · deleting a form changes a card already sent · two saves of one name at once both win.
"""
from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import text

from tests.test_1994_backlink_api_realdb import _client_for, _make_org, _make_org_owner, _setup_app_human
from tests.test_4846_ac14_room_reads_realdb import _as
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)
from tests.test_5059_agent_refs_unfurl_realdb import _story
from tests.test_5066_chat_update_realdb import _counts, _data

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


SLOTS = [
    {"name": "title", "kind": "text", "required": True},
    {"name": "state", "kind": "enum", "options": ["working", "done"]},
    {"name": "why", "kind": "text"},
    {"name": "items", "kind": "list", "max_entries": 5, "item": [{"name": "label", "kind": "text", "required": True}, {"name": "status", "kind": "enum", "options": ["pending", "active", "done", "blocked"], "required": True}]},
    {"name": "story", "kind": "ref"},
]
RECIPE = [
    {"type": "header", "text": "{{title}}"},
    {"type": "status", "state": "{{state}}"},
    {"type": "text", "text": "Reason: {{why}}"},
    {"type": "progress", "items": "{{items}}"},
    {"type": "ref", "kind": "{{story.kind}}", "ref": "{{story.ref}}"},
]


def _body(name="release_note", **over):
    return {"name": name, "title": "Release note", "about": "A release, what shipped and why", "slots": SLOTS, "blocks": RECIPE, **over}


async def _save(Session, w, body=None, caller="org_owner"):
    return await _as(Session, w, caller, "POST", "/api/v2/chat-presets", body or _body())


async def _call(Session, w, name, values, caller="agent_participant", room=None):
    return await _as(Session, w, caller, "POST", f"/api/v2/conversations/{room or w.r_human}/messages", {"content": "", "mentioned_ids": [], "preset": name, "values": values})


async def _rows(Session, org=None) -> int:
    async with Session() as s:
        return (await s.execute(text("SELECT count(*) FROM org_chat_presets" + (" WHERE org_id = :o" if org else "")), {"o": org} if org else {})).scalar_one()


async def _second_org(Session):
    """another organisation with its own admin (and nothing else)"""
    async with Session() as s:
        org = await _make_org(s, "Other org")
        owner, user = await _make_org_owner(s, org.id)
    return org.id, user


async def _as_other(Session, org_id, user, method, path, body=None):
    from app.main import app

    await _setup_app_human(app, Session, user, org_id)
    try:
        async with _client_for(app) as c:
            return await c.request(method, path, json=body)
    finally:
        app.dependency_overrides.clear()


async def test_an_org_admin_saves_a_form_everyone_in_the_organisation_lists_it_and_an_agent_calls_it_by_its_name():
    engine, Session, w = await _world()
    try:
        r = await _save(Session, w)
        assert r.status_code == 201, r.text
        saved = _data(r)
        assert saved["name"] == "org.release_note" and saved["source"] == "org" and saved["broken"] is False and saved["version"] == 1
        # the list: the product's own forms first, then the organisation's — to a person AND to an agent
        for caller in ("participant", "agent_participant", "org_owner"):
            lst = _data(await _as(Session, w, caller, "GET", "/api/v2/chat-presets"))
            assert [p["source"] for p in lst][:1] == ["builtin"] and "org.release_note" in [p["name"] for p in lst], caller
            mine = next(p for p in lst if p["name"] == "org.release_note")
            assert mine["slots"][0]["name"] == "title" and mine["about"].startswith("A release") and mine["source"] == "org"
        # an agent calls it: the card is the recipe filled with the values (the blank leaves no empty line)
        call = await _call(Session, w, "org.release_note", {"title": "v1.2 shipped", "why": "customers asked", "items": [{"label": "api", "status": "done"}]})
        assert call.status_code == 201, call.text
        d = _data(call)
        assert [b["type"] for b in d["blocks"]] == ["header", "text", "progress"], d["blocks"]  # (no state → no status row; no story → no ref row)
        assert d["blocks"][1]["text"] == "Reason: customers asked" and d["preset"] == "org.release_note"
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        row = next(m for m in listed if m["id"] == d["id"])
        assert row["preset"] == "org.release_note" and row["blocks"] == d["blocks"]  # (served with its name — the dot is part of it)
        # the card can be updated through the same road (PATCH)
        up = await _as(Session, w, "agent_participant", "PATCH", f"/api/v2/conversations/{w.r_human}/messages/{d['id']}", {"preset": "org.release_note", "values": {"title": "v1.2 shipped (done)", "state": "done"}})
        assert up.status_code == 200 and [b["type"] for b in _data(up)["blocks"]] == ["header", "status"], up.text
    finally:
        await engine.dispose()


async def test_only_an_organisation_admin_writes_a_plain_member_and_every_agent_get_403_and_nothing_is_written():
    engine, Session, w = await _world()
    try:
        assert (await _save(Session, w)).status_code == 201
        before = await _counts(Session)
        for caller in ("participant", "lost_project", "member_outside", "agent_participant", "agent_project_admin", "agent_plain"):
            assert (await _save(Session, w, _body("another"), caller=caller)).status_code == 403, caller
            assert (await _as(Session, w, caller, "PUT", "/api/v2/chat-presets/release_note", {k: v for k, v in _body().items() if k != "name"})).status_code == 403, caller
            assert (await _as(Session, w, caller, "DELETE", "/api/v2/chat-presets/release_note")).status_code == 403, caller
            assert (await _as(Session, w, caller, "POST", "/api/v2/chat-presets/preview", {"slots": SLOTS, "blocks": RECIPE})).status_code == 403, caller
        assert await _counts(Session) == before and await _rows(Session, w.org) == 1
    finally:
        await engine.dispose()


async def test_a_form_the_vocabulary_refuses_or_that_is_badly_named_is_not_saved_and_a_refused_save_writes_nothing():
    engine, Session, w = await _world()
    try:
        before = await _counts(Session)
        bad = [
            (_body(blocks=[{"type": "html", "text": "{{title}}"}]), "blocks[0]"),
            (_body(blocks=[{"type": "header", "text": "{{title}}"}]), "is not used by any block"),
            (_body(blocks=[*RECIPE, {"type": "header", "text": "{{nope}}"}]), "names no slot"),
            (_body("Bad Name"), "lowercase word"),
            (_body("x"), "lowercase word"),
            (_body(slots=[{"name": "title", "kind": "markdown"}]), "kind must be one of"),
            (_body(title=""), "title"),
            (_body(extra_key=1), "extra_key"),
        ]
        for body, needle in bad:
            r = await _save(Session, w, body)
            assert r.status_code == 422 and needle in r.text, (needle, r.status_code, r.text[:200])
        assert await _counts(Session) == before and await _rows(Session, w.org) == 0
        # the same name twice: the second is a 409 · the 31st form is refused
        assert (await _save(Session, w, _body("same"))).status_code == 201
        assert (await _save(Session, w, _body("same"))).status_code == 409
        for i in range(29):
            assert (await _save(Session, w, _body(f"form_{i:02d}"))).status_code == 201, i
        over = await _save(Session, w, _body("one_too_many"))
        assert over.status_code == 422 and "at most 30" in over.text and await _rows(Session, w.org) == 30
    finally:
        await engine.dispose()


async def test_a_value_that_does_not_fit_is_refused_naming_the_slot_and_a_person_cannot_call_a_form():
    engine, Session, w = await _world()
    try:
        assert (await _save(Session, w)).status_code == 201
        before = await _counts(Session)
        for values, needle in (({"state": "done"}, "values.title"), ({"title": "t", "state": "finished"}, "values.state"), ({"title": "t", "bogus": 1}, "no slot"), ({"title": "x" * 200}, "values.title")):
            r = await _call(Session, w, "org.release_note", values)
            assert r.status_code == 422 and needle in r.text, (values, r.status_code, r.text[:200])
        assert (await _call(Session, w, "org.no_such_form", {"title": "t"})).status_code == 422
        assert (await _call(Session, w, "org.release_note", {"title": "t"}, caller="participant")).status_code == 403
        assert await _counts(Session) == before, "a refused send wrote something"
    finally:
        await engine.dispose()


async def test_another_organisations_form_cannot_be_listed_called_changed_or_deleted():
    engine, Session, w = await _world()
    try:
        assert (await _save(Session, w)).status_code == 201  # (this organisation: «release_note»)
        other_org, other_user = await _second_org(Session)
        # the other organisation's admin sees no form of ours and cannot touch it by its name
        lst = _data(await _as_other(Session, other_org, other_user, "GET", "/api/v2/chat-presets"))
        assert "org.release_note" not in [p["name"] for p in lst] and {p["source"] for p in lst} == {"builtin"}
        edit = {k: v for k, v in _body().items() if k != "name"}
        assert (await _as_other(Session, other_org, other_user, "PUT", "/api/v2/chat-presets/release_note", edit)).status_code == 404
        assert (await _as_other(Session, other_org, other_user, "DELETE", "/api/v2/chat-presets/release_note")).status_code == 404
        # the other organisation's own form of the SAME name is its own — ours is not touched, and our agent is served OURS
        mine = await _as_other(Session, other_org, other_user, "POST", "/api/v2/chat-presets", _body(title="Theirs", blocks=[{"type": "header", "text": "THEIRS {{title}}"}, *RECIPE[1:]]))
        assert mine.status_code == 201, mine.text
        call = await _call(Session, w, "org.release_note", {"title": "ours"})
        assert call.status_code == 201 and _data(call)["blocks"][0]["text"] == "ours", call.text
        async with Session() as s:
            titles = {r[0]: r[1] for r in (await s.execute(text("SELECT org_id::text, title FROM org_chat_presets"))).all()}
        assert titles[str(w.org)] == "Release note" and titles[str(other_org)] == "Theirs"
        # a name that exists only in the OTHER organisation is not found by our agent
        assert (await _as_other(Session, other_org, other_user, "POST", "/api/v2/chat-presets", _body("only_theirs"))).status_code == 201
        assert (await _call(Session, w, "org.only_theirs", {"title": "t"})).status_code == 422
    finally:
        await engine.dispose()


async def test_a_ref_in_a_form_is_checked_against_the_sending_agents_own_rights_a_value_or_a_block_the_admin_wrote_in():
    engine, Session, w = await _world()
    try:
        mine = await _story(Session, w, w.p1)
        hidden = await _story(Session, w, w.p2)  # (the agent has no access to P2)
        assert (await _save(Session, w)).status_code == 201
        ok = await _call(Session, w, "org.release_note", {"title": "t", "story": {"kind": "story", "ref": str(mine)}})
        assert ok.status_code == 201 and _data(ok)["blocks"][-1] == {"type": "ref", "kind": "story", "ref": str(mine)}, ok.text
        # a VALUE the agent may not see → 422 naming the value
        before = await _counts(Session)
        no = await _call(Session, w, "org.release_note", {"title": "t", "story": {"kind": "story", "ref": str(hidden)}})
        assert no.status_code == 422 and "values.story" in no.text, no.text
        assert await _counts(Session) == before
        # a block the ADMIN wrote into the recipe (a fixed object): the admin may save it (its shape is fine), the AGENT's call is checked with the agent's rights
        fixed = _body("fixed_ref", slots=[{"name": "title", "kind": "text", "required": True}], blocks=[{"type": "header", "text": "{{title}}"}, {"type": "ref", "kind": "story", "ref": str(hidden)}])
        assert (await _save(Session, w, fixed)).status_code == 201
        before = await _counts(Session)  # (after the save: only the refused CALL is measured)
        denied = await _call(Session, w, "org.fixed_ref", {"title": "t"})
        assert denied.status_code == 422, denied.text
        assert await _counts(Session) == before, "a refused call wrote something"
    finally:
        await engine.dispose()


async def test_a_form_the_vocabulary_moved_under_is_marked_broken_still_sends_as_words_and_mends_when_its_admin_fixes_it():
    engine, Session, w = await _world()
    try:
        from app.models.org_chat_preset import OrgChatPreset

        async with Session() as s:  # (a saved form whose block kind is gone from the vocabulary: made by the database, as an older release would have saved it)
            s.add(OrgChatPreset(id=uuid.uuid4(), org_id=w.org, name="old_form", title="Old form", about="from before", slots=[{"name": "title", "kind": "text", "required": True}, {"name": "why", "kind": "text"}],
                                blocks=[{"type": "removed_kind", "text": "{{title}}"}, {"type": "text", "text": "{{why}}"}]))
            await s.commit()
        lst = _data(await _as(Session, w, "org_owner", "GET", "/api/v2/chat-presets"))
        form = next(p for p in lst if p["name"] == "org.old_form")
        assert form["broken"] is True and "blocks[0]" in form["broken_reason"], form
        before = await _counts(Session)
        # it still SENDS — as words — and the sender is told why
        call = await _call(Session, w, "org.old_form", {"title": "Release 7", "why": "fixes"})
        assert call.status_code == 201, call.text
        body = call.json()
        d = _data(call)
        assert [b["type"] for b in d["blocks"]] == ["header", "text"] and d["blocks"][0]["text"] == "Old form" and "title: Release 7" in d["blocks"][1]["text"]
        assert "blocks[0]" in body["preset_degraded"]["reason"]
        # a value that does not fit is STILL refused (the form being broken does not make every value welcome)
        assert (await _call(Session, w, "org.old_form", {"title": "t", "bogus": 1})).status_code == 422
        # the admin mends it → not broken any more → a card, not words
        fix = await _as(Session, w, "org_owner", "PUT", "/api/v2/chat-presets/old_form", {"title": "Old form", "about": "mended", "slots": [{"name": "title", "kind": "text", "required": True}, {"name": "why", "kind": "text"}],
                                                                                          "blocks": [{"type": "header", "text": "{{title}}"}, {"type": "text", "text": "{{why}}"}]})
        assert fix.status_code == 200 and _data(fix)["broken"] is False and _data(fix)["version"] == 1 + 1, fix.text
        again = await _call(Session, w, "org.old_form", {"title": "Release 8", "why": "fixed"})
        assert again.status_code == 201 and "preset_degraded" not in again.json() and _data(again)["blocks"][0]["text"] == "Release 8"
        assert before  # (counts taken for the degraded send are not compared: it wrote its message)
    finally:
        await engine.dispose()


async def test_deleting_a_form_changes_no_card_already_sent_and_the_name_is_then_not_found():
    engine, Session, w = await _world()
    try:
        assert (await _save(Session, w)).status_code == 201
        sent = _data(await _call(Session, w, "org.release_note", {"title": "kept", "why": "as sent"}))
        assert (await _as(Session, w, "org_owner", "DELETE", "/api/v2/chat-presets/release_note")).status_code == 200
        assert await _rows(Session, w.org) == 0
        listed = _data(await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages"))
        row = next(m for m in listed if m["id"] == sent["id"])
        assert row["blocks"] == sent["blocks"] and row["preset"] == "org.release_note"  # (the card stored its blocks)
        assert (await _call(Session, w, "org.release_note", {"title": "t"})).status_code == 422
        assert (await _as(Session, w, "org_owner", "DELETE", "/api/v2/chat-presets/release_note")).status_code == 404
    finally:
        await engine.dispose()


async def test_two_saves_of_the_same_name_at_once_end_with_exactly_one_form():
    engine, Session, w = await _world()
    try:
        a, b = await asyncio.gather(_save(Session, w, _body("race")), _save(Session, w, _body("race", title="Second")))
        assert sorted([a.status_code, b.status_code]) == [201, 409], (a.status_code, b.status_code, a.text[:120], b.text[:120])
        assert await _rows(Session, w.org) == 1
    finally:
        await engine.dispose()


async def test_the_builders_preview_spreads_a_recipe_without_writing_a_row_and_refuses_a_bad_one():
    engine, Session, w = await _world()
    try:
        r = await _as(Session, w, "org_owner", "POST", "/api/v2/chat-presets/preview", {"slots": SLOTS, "blocks": RECIPE})
        assert r.status_code == 200 and [b["type"] for b in _data(r)["blocks"]] == ["header", "status", "text", "progress", "ref"], r.text  # (every slot filled with a sample)
        mine = await _as(Session, w, "org_owner", "POST", "/api/v2/chat-presets/preview", {"slots": SLOTS, "blocks": RECIPE, "values": {"title": "My title"}})
        assert [b["type"] for b in _data(mine)["blocks"]] == ["header"] and _data(mine)["blocks"][0]["text"] == "My title"
        bad = await _as(Session, w, "org_owner", "POST", "/api/v2/chat-presets/preview", {"slots": SLOTS, "blocks": [{"type": "html", "text": "x"}]})
        assert bad.status_code == 422
        assert await _rows(Session, w.org) == 0
    finally:
        await engine.dispose()


async def test_the_30_form_cap_holds_when_saves_come_at_once_and_a_deeply_nested_recipe_is_a_422_not_a_500():
    engine, Session, w = await _world()
    try:
        for i in range(28):
            assert (await _save(Session, w, _body(f"form_{i:02d}"))).status_code == 201, i
        # 28 saved: three saves at once — exactly TWO more fit (the cap is 30), never more
        r = await asyncio.gather(*[_save(Session, w, _body(f"racer_{i}")) for i in range(4)])
        assert sorted(x.status_code for x in r) == [201, 201, 422, 422], [x.status_code for x in r]
        assert await _rows(Session, w.org) == 30
        # a recipe nested far deeper than any block is refused at the save (422 naming where), never a server error
        deep: dict = {"type": "text", "text": "{{title}}"}
        node: object = []
        for _ in range(200):
            node = [node]
        deep["extra"] = node
        before = await _rows(Session, w.org)
        r2 = await _as(Session, w, "org_owner", "POST", "/api/v2/chat-presets/preview", {"slots": [{"name": "title", "kind": "text", "required": True}], "blocks": [deep]})
        assert r2.status_code == 422 and "nested" in r2.text, (r2.status_code, r2.text[:200])
        assert await _rows(Session, w.org) == before
    finally:
        await engine.dispose()
