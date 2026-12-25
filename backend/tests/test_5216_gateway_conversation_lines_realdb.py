"""story 5216 (S4b) — the nine conversation lines of the gateway allow table, judged by the SERVER (real PG).

A gateway session (a person on a second computer, bound to one organization and one project) reaches the conversation routes only through `get_current_user_or_gateway`, and each of the
nine answers within the bound project:
  GET  /conversations · /conversations/{id} · …/messages · …/messages/{id} · …/messages/search · …/working        POST …/messages · …/read · …/blocks/{i}/answer
Rooms of the person: R1 (the bound project) · R2 (another project of the organization) · R3 (no project) · R4 (the bound project, the person is NOT in it).
With a bound project the list is that project's rooms whatever the query says, `none` and another project are refused, and a room of another project is «no room» (404); a binding of the whole organization keeps its own filter.
The agents' view is refused either way; a message carries
a `client_nonce`; its work item is a story or doc of the bound project; the rest of the routers refuse a gateway session by default (S4a)."""
from __future__ import annotations

import uuid

import pytest

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)

pytestmark = pytestmark


async def _seat(w, org_id, user_id):
    return (await w.sql("SELECT id FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL", o=org_id, u=user_id)).scalar_one()


async def _room(w, org_id, project_id, seats, *, title="room"):
    from app.models.conversation import Conversation, ConversationParticipant

    cid = uuid.uuid4()
    async with w.Session() as s:
        s.add(Conversation(id=cid, org_id=org_id, project_id=project_id, type="group", title=title))
        await s.commit()
        for seat in seats:
            s.add(ConversationParticipant(conversation_id=cid, member_id=seat))
        await s.commit()
    return cid


async def _line(w, cid, sender_seat, content, *, blocks=None):
    from app.models.conversation import ConversationMessage

    mid = uuid.uuid4()
    async with w.Session() as s:
        s.add(ConversationMessage(id=mid, conversation_id=cid, sender_id=sender_seat, content=content, mentioned_ids=[], msg_metadata=({"blocks": blocks} if blocks else None)))
        await s.commit()
    return mid


async def _story(w, org_id, project_id):
    from app.models.pm import Story

    sid = uuid.uuid4()
    async with w.Session() as s:
        s.add(Story(id=sid, org_id=org_id, project_id=project_id, title="a story", status="backlog"))
        await s.commit()
    return sid


async def _call(w, tok, method, path, *, json=None, headers=None):
    h = {"Authorization": f"Bearer {tok}", **GOOD, **(headers or {})}
    return await w.client.request(method, path, headers=h, json=json)


async def _scene():
    engine, w = await _world()
    owner, owner_email, org_id = await w.person(org=True)
    me = await w.add_member(org_id, role="member", name="Me")
    mate = await w.add_member(org_id, role="member", name="Mate")
    p, q = await _project(w, org_id, member_user=me), await _project(w, org_id, member_user=me)
    my_seat, mate_seat = await _seat(w, org_id, me), await _seat(w, org_id, mate)
    r1 = await _room(w, org_id, p, [my_seat, mate_seat], title="R1")
    r2 = await _room(w, org_id, q, [my_seat, mate_seat], title="R2")
    r3 = await _room(w, org_id, None, [my_seat, mate_seat], title="R3")
    r4 = await _room(w, org_id, p, [mate_seat], title="R4")
    m1 = await _line(w, r1, mate_seat, "hello from r1 needle")
    m2 = await _line(w, r2, mate_seat, "hello from r2 needle")
    b = await _binding(w, org_id=org_id, user_id=me, project_id=p)
    s = dict(engine=engine, w=w, org=org_id, me=me, owner_email=owner_email, p=p, q=q, my_seat=my_seat, mate_seat=mate_seat, r1=r1, r2=r2, r3=r3, r4=r4, m1=m1, m2=m2, b=b, tok=_token(me, b))
    return s


async def test_01_the_room_list_is_the_bound_projects_whatever_the_query_says():
    s = await _scene(); w = s["w"]
    try:
        def ids(r):
            body = r.json()
            rows = body["data"] if isinstance(body, dict) and "data" in body else body
            return sorted(x["id"] for x in rows)
        want = [str(s["r1"])]
        for q in ("", f"?project_id={s['p']}", f"?project_id={str(s['p']).upper()}"):
            r = await _call(w, s["tok"], "GET", "/api/v2/conversations" + q)
            assert r.status_code == 200, (q, r.text[:200])
            assert ids(r) == want, q                    # absent = filled in; R2 · R3 never; R4 (not in it) never
        for q in (f"?project_id={s['q']}", "?project_id=none", "?project_id=garbage", f"?project_id={s['p']}&include_agent_conversations=true", "?include_agent_conversations=true"):
            r = await _call(w, s["tok"], "GET", "/api/v2/conversations" + q)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), q
        # the person's OWN session is unchanged: every room of theirs (the filter is only a filter)
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.get("/api/v2/conversations", headers={"Authorization": f"Bearer {human}"})
        assert r.status_code == 200 and ids(r) == sorted(str(s[k]) for k in ("r1", "r2", "r3"))
    finally:
        await _close(s["engine"], w)


async def test_02_a_room_of_another_project_is_no_room_and_the_bound_ones_answer():
    s = await _scene(); w = s["w"]
    try:
        tok, r1 = s["tok"], s["r1"]
        paths_ok = [f"/api/v2/conversations/{r1}", f"/api/v2/conversations/{r1}/messages", f"/api/v2/conversations/{r1}/messages/{s['m1']}",
                    f"/api/v2/conversations/{r1}/messages/search?q=needle", f"/api/v2/conversations/{r1}/working"]
        for path in paths_ok:
            r = await _call(w, tok, "GET", path)
            assert r.status_code == 200, (path, r.text[:200])
        for room, msg in ((s["r2"], s["m2"]), (s["r3"], s["m2"]), (uuid.uuid4(), s["m2"])):
            for path in (f"/api/v2/conversations/{room}", f"/api/v2/conversations/{room}/messages", f"/api/v2/conversations/{room}/messages/{msg}",
                         f"/api/v2/conversations/{room}/messages/search?q=needle", f"/api/v2/conversations/{room}/working"):
                r = await _call(w, tok, "GET", path)
                assert r.status_code == 404, (path, r.status_code)
        # a room of the bound project the person is not in: the room's own answer (not a participant), as for a person
        r = await _call(w, tok, "GET", f"/api/v2/conversations/{s['r4']}/messages")
        assert r.status_code in (403, 404), r.status_code
    finally:
        await _close(s["engine"], w)


async def test_03_the_organization_is_the_bindings_and_an_other_organization_header_is_refused():
    s = await _scene(); w = s["w"]
    try:
        other = uuid.uuid4()
        r = await _call(w, s["tok"], "GET", f"/api/v2/conversations/{s['r1']}", headers={"X-Org-Id": str(other)})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        r = await _call(w, s["tok"], "GET", f"/api/v2/conversations/{s['r1']}", headers={"X-Org-Id": "not-a-uuid"})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        r = await _call(w, s["tok"], "GET", f"/api/v2/conversations/{s['r1']}", headers={"X-Org-Id": str(s["org"])})
        assert r.status_code == 200
    finally:
        await _close(s["engine"], w)


async def test_04_a_message_is_written_in_the_bound_project_with_a_nonce_and_a_work_item_of_that_project():
    s = await _scene(); w = s["w"]
    try:
        tok, r1 = s["tok"], s["r1"]
        url = f"/api/v2/conversations/{r1}/messages"
        r = await _call(w, tok, "POST", url, json={"content": "x", "mentioned_ids": []})
        assert (r.status_code, _word(r)) == (422, "client_nonce_required"), r.text[:200]
        first = await _call(w, tok, "POST", url, json={"content": "hi", "mentioned_ids": [], "client_nonce": "n-1"})
        assert first.status_code == 201, first.text[:300]
        again = await _call(w, tok, "POST", url, json={"content": "hi", "mentioned_ids": [], "client_nonce": "n-1"})
        assert again.status_code == 200 and (again.json().get("data") or again.json())["id"] == (first.json().get("data") or first.json())["id"]
        # another room's project: no room
        for room in (s["r2"], s["r3"]):
            r = await _call(w, tok, "POST", f"/api/v2/conversations/{room}/messages", json={"content": "x", "mentioned_ids": [], "client_nonce": "n-2"})
            assert r.status_code == 404, room
        # the work item: a story of the bound project is carried, one of another project / a kind that is not story|doc / a missing one is refused
        mine, theirs = await _story(w, s["org"], s["p"]), await _story(w, s["org"], s["q"])
        ok = await _call(w, tok, "POST", url, json={"content": "w", "mentioned_ids": [], "client_nonce": "n-3", "work_item": {"type": "story", "id": str(mine)}})
        assert ok.status_code == 201, ok.text[:300]
        for i, wi in enumerate(({"type": "story", "id": str(theirs)}, {"type": "task", "id": str(mine)}, {"type": "story", "id": str(uuid.uuid4())}), start=4):
            r = await _call(w, tok, "POST", url, json={"content": "w", "mentioned_ids": [], "client_nonce": f"n-{i}", "work_item": wi})
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), wi
    finally:
        await _close(s["engine"], w)


async def test_05_read_mark_and_block_answer_stay_in_the_bound_project_and_are_safe_to_repeat():
    s = await _scene(); w = s["w"]
    try:
        tok, r1 = s["tok"], s["r1"]
        for _ in range(2):                                        # the ratchet: a repeat is harmless
            r = await _call(w, tok, "POST", f"/api/v2/conversations/{r1}/read", json={})
            assert r.status_code == 200, r.text[:200]
        r = await _call(w, tok, "POST", f"/api/v2/conversations/{s['r2']}/read", json={})
        assert r.status_code == 404
        card = await _line(w, r1, s["mate_seat"], "", blocks=[{"type": "choices", "question": "q", "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}]}])
        card2 = await _line(w, s["r2"], s["mate_seat"], "", blocks=[{"type": "choices", "question": "q", "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}]}])
        r = await _call(w, tok, "POST", f"/api/v2/conversations/{s['r2']}/messages/{card2}/blocks/0/answer", json={"value": "a"})
        assert r.status_code == 404
        r = await _call(w, tok, "POST", f"/api/v2/conversations/{r1}/messages/{card}/blocks/0/answer", json={"value": "a"})
        assert r.status_code == 200, r.text[:300]
        r = await _call(w, tok, "POST", f"/api/v2/conversations/{r1}/messages/{card}/blocks/0/answer", json={"value": "a"})
        assert r.status_code == 409                               # taken once; the answer that stands comes with it
    finally:
        await _close(s["engine"], w)


async def test_06_every_other_conversation_route_still_refuses_a_gateway_session():
    s = await _scene(); w = s["w"]
    try:
        for method, path in (("GET", "/api/v2/conversations/recent-outside-project"), ("POST", "/api/v2/conversations"),
                             ("PATCH", f"/api/v2/conversations/{s['r1']}/mute"), ("DELETE", f"/api/v2/conversations/{s['r1']}/messages/{s['m1']}"),
                             ("GET", f"/api/v2/conversations/{s['r1']}/messages/{s['m1']}/replies"), ("POST", f"/api/v2/conversations/{s['r1']}/participants")):
            r = await _call(w, s["tok"], method, path, json={})
            assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed"), (method, path)
    finally:
        await _close(s["engine"], w)


def _routes_that_take_the_gateway_dependencies():
    """(method, path) of every route of the app whose dependency tree holds `get_current_user_or_gateway` or `get_gateway_auth`"""
    from fastapi.routing import APIRoute

    from app.dependencies.auth import get_current_user_or_gateway, get_current_user_streaming_or_gateway, get_gateway_auth
    from app.main import app

    chosen = {get_current_user_or_gateway, get_gateway_auth, get_current_user_streaming_or_gateway}  # the last is the one stream route (`/events/stream`, story 5153 ① B4)

    def walk(dep):
        yield dep.call
        for sub in dep.dependencies:
            yield from walk(sub)

    found = set()
    for route in app.routes:
        if isinstance(route, APIRoute) and chosen & set(walk(route.dependant)):
            found |= {(m, route.path) for m in route.methods if m != "HEAD"}
    return found


# story 5216 (piece A): the hops the WEB makes with the second computer's token for a web line that is not a plain proxy — each is a backend route the web calls INSIDE one web line, never a row of the table.
# `GET /api/stories/{id}` (the web route) asks `/me` (who · which project), the story, and the story's tasks. A new hop is a decision made here, with the web line that needs it.
WEB_HOPS = {
    ("GET", "/api/v2/me"): "the identity of every web route that reads `getOrgProjectAuthContext` / `getAuthContext` (the binding's organization and project only)",
    ("GET", "/api/v2/stories/{id}"): "web `GET /api/stories/{id}`: the story itself",
    ("GET", "/api/v2/tasks"): "web `GET /api/stories/{id}`: the tasks of that story (`story_id` required, nothing wider)",
    ("GET", "/api/v2/stories"): "web `GET /api/stories` and `GET /api/stories/backlog`: the list of the bound project (an `ids` batch refused)",
    ("GET", "/api/v2/stories/{id}/comments"): "web `GET /api/stories/{id}/comments`: the comments of a story of the binding",
    ("GET", "/api/v2/stories/{id}/activities"): "web `GET /api/stories/{id}/activities`: the activities of a story of the binding",
    ("GET", "/api/v2/stories/{id}/backlinks"): "web `GET /api/stories/{id}/backlinks`: the sources that point at a story of the binding (the bound project's only)",
    ("GET", "/api/v2/stories/{id}/references"): "web `GET /api/stories/{id}/references`: what a story of the binding points to (the bound project's only)",
    ("POST", "/api/v2/stories"): "web `POST /api/stories`: create a story in the bound project (`project_id` required, the allow table's fields only)",
    ("PATCH", "/api/v2/stories/{id}"): "web `PATCH /api/stories/{id}`: edit a live story of the binding (the allow table's fields only)",
    ("PATCH", "/api/v2/stories/{id}/status"): "web `PATCH /api/stories/{id}/status`: move a live story of the binding",
    ("POST", "/api/v2/stories/{id}/comments"): "web `POST /api/stories/{id}/comments`: comment on a live story of the binding (mentions of its project's people only)",
    ("GET", "/api/v2/docs"): "web `GET /api/docs`: the docs of the bound project (an `ids` batch refused)",
    ("GET", "/api/v2/docs/{id}"): "web `GET /api/docs/{id}`, `/summary`, `/updated-at` (and the single-doc hop of a slug read): a live doc of the binding",
    ("GET", "/api/v2/docs/{id}/comments"): "web `GET /api/docs/{id}/comments`: the comments of a live doc of the binding",
    ("GET", "/api/v2/docs/{id}/revisions"): "web `GET /api/docs/{id}/revisions`: the revisions of a live doc of the binding",
    ("GET", "/api/v2/docs/{id}/backlinks"): "web `GET /api/docs/{id}/backlinks`: the sources that point at a doc of the binding (the bound project's only)",
    ("GET", "/api/v2/docs/preview"): "web `GET /api/docs/preview`: the preview of a live doc of the binding",
    ("POST", "/api/v2/docs"): "web `POST /api/docs`: create a doc in the bound project (`project_id` + `org_id` required, the allow table's fields only)",
    ("PATCH", "/api/v2/docs/{id}"): "web `PATCH /api/docs/{id}`: edit a live doc of the binding (the allow table's fields only)",
    ("POST", "/api/v2/docs/{id}/comments"): "web `POST /api/docs/{id}/comments`: comment on a live doc of the binding",
    ("GET", "/api/v2/events/stream"): "web `GET /api/event-stream`: the person's OWN seat's event stream, the bound project's events only (a route that is also a row's path, like `GET /api/v2/stories/{id}`)",
}


# story 5215: a route no row of `allow` names: the main computer's app asks for it itself, once, when it holds the whole picture (`app_rows[].hands_on_to`)
def _asked_by_the_app(table: dict) -> set[tuple[str, str]]:
    return {(r["hands_on_to"]["method"], r["hands_on_to"]["path"].replace("/api/", "/api/v2/", 1)) for r in table["app_rows"]}


async def test_07_the_routes_that_let_a_gateway_session_in_are_exactly_the_active_lines_of_the_allow_table():
    """PO 12-18: a gateway session is refused by default, so the set of routes that CHOSE it is the whole of what it can reach — and it must be the active rows of the allow table (plus the named
    hops the web makes inside one web line, `WEB_HOPS`), no more (a route that took the dependency without its row), no fewer (a row switched on whose route does not answer a gateway session)"""
    import json
    import pathlib

    table = json.loads((pathlib.Path(__file__).resolve().parents[2] / "contracts" / "wp-gateway-allow-v1.json").read_text())
    active = {(r["method"], r["backend_path"]) for r in table["allow"] if r["active"]}
    # 9 conversation lines + the story reads of story 5153 ① piece 1 (6 distinct server routes: the list and the backlog share `GET /api/v2/stories`) + the 4 story writes of piece 2 + the doc reads of piece 3 (4 distinct server routes: one doc, its summary and its updated-at share `GET /api/v2/docs/{id}`) + the event stream of B4 (`GET /api/v2/events/stream`, the one stream route: it takes `get_current_user_streaming_or_gateway`)
    # … + `GET /api/v2/me` (story 5215: a row of its own now, and still a hop of the others)
    # … + the doc writes of story 5228 AC7 (2: `POST /api/v2/docs` · `PATCH /api/v2/docs/{id}`; the reads of the same path stay one route each)
    # … + the two agent reads of story 5228 AC2 (2 distinct server routes: `GET /api/v2/team-members` · `GET /api/v2/team-members/{id}` · test_5228_gateway_agents_read_realdb.py)
    # … + `GET /api/v2/projects` (story 5228: the list of the projects a whole-organization pairing may read; one more distinct server route · the count is of distinct server routes, not of table rows · test_5228_gateway_projects_list_realdb.py)
    # … + `GET /api/v2/conversations/unread-count` (story 5228 AC1: the chats' unread total, counted over the rooms of the binding only · test_5228_gateway_unread_count_realdb.py)
    # … + the three agent-key lines of story 5236 P2 (`GET` · `POST` · `DELETE` of `/api/v2/agents/{agent_id}/api-keys[/{key_id}]` · test_5236_gateway_agent_keys_realdb.py)
    assert len(active) == 9 + 6 + 4 + 4 + 1 + 1 + 1 + 1 + 2 + 2 + 1 + 3 and _routes_that_take_the_gateway_dependencies() == active | set(WEB_HOPS) | _asked_by_the_app(table)  # (the last 1: a picture of a message)
    assert _asked_by_the_app(table) == {("POST", "/api/v2/conversations/{conversation_id}/attachments")}


async def test_08_a_work_item_is_a_live_thing_of_the_organization_even_without_a_bound_project():
    s = await _scene(); w = s["w"]
    try:
        url = f"/api/v2/conversations/{s['r1']}/messages"
        mine = await _story(w, s["org"], s["p"])
        await w.sql("UPDATE stories SET deleted_at = now() WHERE id = :i", i=mine)
        r = await _call(w, s["tok"], "POST", url, json={"content": "w", "mentioned_ids": [], "client_nonce": "d-1", "work_item": {"type": "story", "id": str(mine)}})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")                         # a deleted story is no work item
        # a binding of the whole organization (no project): its work item is still a thing of THIS organization
        wide = _token(s["me"], await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None))
        _, _, other_org = await w.person(org=True)
        foreign = await _story(w, other_org, await _project(w, other_org))
        r = await _call(w, wide, "POST", url, json={"content": "w", "mentioned_ids": [], "client_nonce": "d-2", "work_item": {"type": "story", "id": str(foreign)}})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        live = await _story(w, s["org"], s["q"])                                              # any project of the organization is fine for an organization-wide binding
        r = await _call(w, wide, "POST", url, json={"content": "w", "mentioned_ids": [], "client_nonce": "d-3", "work_item": {"type": "story", "id": str(live)}})
        assert r.status_code == 201, r.text[:200]
    finally:
        await _close(s["engine"], w)


async def test_09_a_server_command_in_a_message_is_refused_for_a_gateway_session():
    """codex round 1: `/priority [x](entity:story:<other project's story>) high` would change a story outside the bound project as the sender — a gateway session writes no story"""
    s = await _scene(); w = s["w"]
    try:
        url = f"/api/v2/conversations/{s['r1']}/messages"
        theirs = await _story(w, s["org"], s["q"])
        before = (await w.sql("SELECT count(*) FROM chat_command_audit_logs")).scalar_one()
        n = 0
        for text in (f"/priority [Q](entity:story:{theirs}) high", "/done 1", f"/assign [Q](entity:story:{theirs}) Mate", "/priority 1 high", "/done"):
            n += 1
            r = await _call(w, s["tok"], "POST", url, json={"content": text, "mentioned_ids": [], "client_nonce": f"c-{n}"})
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), text
        assert (await w.sql("SELECT count(*) FROM chat_command_audit_logs")).scalar_one() == before      # nothing was run
        # the person's OWN session is not touched by the refusal: their command is carried (a story that is not there is answered by the command's own card, the message is made)
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.post(url, headers={"Authorization": f"Bearer {human}"}, json={"content": "/done 999999", "mentioned_ids": []})
        assert r.status_code == 201, r.text[:200]
        for text in ("hello", "/unknown-word x", "use /done later"):
            n += 1
            r = await _call(w, s["tok"], "POST", url, json={"content": text, "mentioned_ids": [], "client_nonce": f"c-{n}"})
            assert r.status_code == 201, (text, r.text[:200])
    finally:
        await _close(s["engine"], w)


async def test_10_the_words_of_a_gateway_message_link_only_things_of_the_bound_project_and_carry_no_upload():
    """codex round 2: an `entity:` token / a PR address in the text becomes a reference (a backlink on the thing); an attachment is read before it is judged — a gateway session does neither outside its project"""
    s = await _scene(); w = s["w"]
    try:
        url = f"/api/v2/conversations/{s['r1']}/messages"
        mine, theirs = await _story(w, s["org"], s["p"]), await _story(w, s["org"], s["q"])
        n = 0

        async def send(text, **extra):
            nonlocal n
            n += 1
            return await _call(w, s["tok"], "POST", url, json={"content": text, "mentioned_ids": [], "client_nonce": f"l-{n}", **extra})

        refs_before = (await w.sql("SELECT count(*) FROM entity_references")).scalar_one()
        for text in (f"see [Q](entity:story:{theirs})", f"see [Q](entity:story:{mine}) and [Q](entity:story:{theirs})", f"see [x](entity:story:{uuid.uuid4()})",
                     f"see [x](entity:task:{uuid.uuid4()})", f"see [x](entity:doc:{uuid.uuid4()})"):
            r = await send(text)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), text
        assert (await w.sql("SELECT count(*) FROM entity_references")).scalar_one() == refs_before      # nothing was written
        r = await send(f"see [mine](entity:story:{mine})")
        assert r.status_code == 201, r.text[:200]
        # a PR address that leads to the other project's story
        await w.sql("INSERT INTO pull_request_story_link (id, org_id, repo_full_name, pr_number, story_id, link_source, confidence) VALUES (gen_random_uuid(), :o, 'acme/app', 77, :s, 'explicit', 'high')", o=s["org"], s=theirs)
        r = await send("review https://github.com/acme/app/pull/77 please")
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        # the person's OWN session links any story of the organization (the rule is the gateway's)
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.post(url, headers={"Authorization": f"Bearer {human}"}, json={"content": f"see [Q](entity:story:{theirs})", "mentioned_ids": []})
        assert r.status_code == 201, r.text[:200]
        # a file that did not come in through the room's own upload (story 5215: test_5215_paired_pictures_realdb)
        r = await send("pic", attachments=[{"url": "org/x/project/y/chat/z/file.png", "name": "file.png", "content_type": "image/png", "size": 10}])
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
    finally:
        await _close(s["engine"], w)


async def test_11_shorthand_references_mentions_and_replies_stay_inside_the_room_of_the_bound_project():
    """codex round 3: `owner/repo#N` is promoted through the pull-request ledger to a story of ANY project · `mentioned_ids` seat a mentioned member into the room · a reply to a deleted root keeps its delivery metadata"""
    s = await _scene(); w = s["w"]
    try:
        url = f"/api/v2/conversations/{s['r1']}/messages"
        theirs = await _story(w, s["org"], s["q"])
        await w.sql("INSERT INTO pull_request_story_link (id, org_id, repo_full_name, pr_number, story_id, link_source, confidence) VALUES (gen_random_uuid(), :o, 'acme/app', 78, :s, 'explicit', 'high')", o=s["org"], s=theirs)
        n = 0

        async def send(text, **extra):
            nonlocal n
            n += 1
            return await _call(w, s["tok"], "POST", url, json={"content": text, "mentioned_ids": [], "client_nonce": f"m-{n}", **extra})

        refs_before = (await w.sql("SELECT count(*) FROM entity_references")).scalar_one()
        r = await send("see acme/app#78 and #1")
        assert r.status_code == 201, r.text[:200]
        assert (await w.sql("SELECT count(*) FROM entity_references")).scalar_one() == refs_before          # the shorthand wrote nothing
        assert "acme/app#78" in (r.json().get("data") or r.json())["content"]                                # …and the words stay as written
        # mentions: the person already in the room is fine; an organization member who is not in it would be SEATED — refused
        outsider = await w.add_member(s["org"], role="member", name="Outsider")
        outsider_seat = await _seat(w, s["org"], outsider)
        r = await send("hi", mentioned_ids=[str(outsider_seat)])
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        assert (await w.sql("SELECT count(*) FROM conversation_participants WHERE conversation_id = :c AND member_id = :m", c=s["r1"], m=outsider_seat)).scalar_one() == 0
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.post(url, headers={"Authorization": f"Bearer {human}"}, json={"content": "hi outsider", "mentioned_ids": [str(outsider_seat)]})
        assert r.status_code == 201, r.text[:200]                          # the person's OWN session may mention anyone of the organization
        r = await send("hi mate", mentioned_ids=[str(s["mate_seat"])])
        assert r.status_code == 201, r.text[:200]
        # a reply: to a live message of the room, yes; to a deleted one or one of another room, no
        r = await send("reply", thread_id=str(s["m1"]))
        assert r.status_code == 201, r.text[:200]
        gone = await _line(w, s["r1"], s["mate_seat"], "to be deleted")
        await w.sql("UPDATE conversation_messages SET deleted_at = now() WHERE id = :i", i=gone)
        for root in (gone, s["m2"], uuid.uuid4()):
            r = await send("reply", thread_id=str(root))
            assert r.status_code == 404, (str(root), r.status_code)
    finally:
        await _close(s["engine"], w)


async def test_12_no_declared_answerer_an_old_alias_id_is_the_living_member_and_a_reply_root_is_held():
    """codex round 4: `audience` / `message_kind` / `expects_response` · a mention by an old alias id of a member who IS in the room · the live root is LOCKED against a delete until the send ends"""
    import asyncio

    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.dependencies.auth import GatewayAuth
    from app.models.member import MemberIdentityAlias
    from app.services import gateway_scope

    s = await _scene(); w = s["w"]
    try:
        url = f"/api/v2/conversations/{s['r1']}/messages"
        n = 0

        async def send(text_, **extra):
            nonlocal n
            n += 1
            return await _call(w, s["tok"], "POST", url, json={"content": text_, "mentioned_ids": [], "client_nonce": f"a-{n}", **extra})

        agent_elsewhere = uuid.uuid4()
        for extra in ({"audience": [str(agent_elsewhere)]}, {"message_kind": "request"}, {"expects_response": True}, {"expects_response": False}):
            r = await send("who answers", **extra)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), extra
        r = await send("plain")
        assert r.status_code == 201, r.text[:200]
        # the person's OWN session may declare them
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.post(url, headers={"Authorization": f"Bearer {human}"}, json={"content": "ask", "mentioned_ids": [], "message_kind": "request", "expects_response": True})
        assert r.status_code == 201, r.text[:200]
        # an old alias id of the member who is in the room is that member
        old = uuid.uuid4()
        async with AsyncSession(s["engine"]) as db:
            db.add(MemberIdentityAlias(alias_id=old, member_id=s["mate_seat"], org_id=s["org"], alias_source="human_team_member"))
            await db.commit()
        r = await send("hi by the old id", mentioned_ids=[str(old)])
        assert r.status_code == 201, r.text[:200]
        # the root of a reply is held: another transaction cannot delete it while this one lives
        auth = GatewayAuth(user_id=str(s["me"]), email=None, claims={}, org_id=str(s["org"]), binding_id=uuid.uuid4(), generation=1, project_id=s["p"], role="member")
        async with AsyncSession(s["engine"]) as one, AsyncSession(s["engine"]) as two:
            await gateway_scope.thread_in_room(one, auth, s["r1"], s["m1"])
            await two.execute(text("SET LOCAL lock_timeout = '700ms'"))
            with pytest.raises(Exception) as held:
                await two.execute(text("UPDATE conversation_messages SET deleted_at = now() WHERE id = :i"), {"i": s["m1"]})
            assert "lock" in str(held.value).lower()
            await one.rollback()
            await two.rollback()
            await two.execute(text("SET LOCAL lock_timeout = '700ms'"))
            await two.execute(text("UPDATE conversation_messages SET deleted_at = NULL WHERE id = :i"), {"i": s["m1"]})   # free again once the first one ended
            await two.commit()
    finally:
        await _close(s["engine"], w)


async def test_13_the_persons_room_with_an_agent_is_listed_and_only_the_agents_own_rooms_are_not():
    """PO's question (⑦): refusing `include_agent_conversations` takes away only the admin's view of rooms the person is NOT in (rooms of agents alone). A room the person shares with an agent is «a room they are in» and is listed like any other."""
    from app.models.member import Member

    s = await _scene(); w = s["w"]
    try:
        agent_a, agent_b = uuid.uuid4(), uuid.uuid4()
        async with w.Session() as db:
            for aid, name in ((agent_a, "Agent A"), (agent_b, "Agent B")):
                db.add(Member(id=aid, org_id=s["org"], type="agent", name=name))
            await db.commit()
        dm = await _room(w, s["org"], s["p"], [s["my_seat"], agent_a], title="DM with an agent")
        alone = await _room(w, s["org"], s["p"], [agent_a, agent_b], title="agents alone")
        r = await _call(w, s["tok"], "GET", "/api/v2/conversations")
        assert r.status_code == 200, r.text[:200]
        body = r.json()
        got = {x["id"] for x in (body["data"] if isinstance(body, dict) and "data" in body else body)}
        assert str(dm) in got and str(s["r1"]) in got and str(alone) not in got
        r = await _call(w, s["tok"], "GET", f"/api/v2/conversations/{dm}")
        assert r.status_code == 200, r.text[:200]                       # …and it opens
        r = await _call(w, s["tok"], "GET", f"/api/v2/conversations/{alone}")
        assert r.status_code in (403, 404), r.status_code               # the agents' own room is not theirs to open
    finally:
        await _close(s["engine"], w)


async def test_14_a_message_id_of_another_room_is_no_signal_in_the_list_cursors():
    """까디르군's question ⓐ: `thread_id` / `around` of a message of ANOTHER room (another project) answers exactly what an id that exists nowhere answers — the list is always cut to THIS room, and `before` / `after` are (time, id) cursors, not message ids."""
    s = await _scene(); w = s["w"]
    try:
        base = f"/api/v2/conversations/{s['r1']}/messages"

        async def shape(q):
            r = await _call(w, s["tok"], "GET", base + q)
            body = r.json()
            data = body.get("data") if isinstance(body, dict) else body
            return r.status_code, (len(data) if isinstance(data, list) else None), _word(r) if r.status_code >= 400 else None

        nowhere = uuid.uuid4()
        assert await shape(f"?thread_id={s['m2']}") == await shape(f"?thread_id={nowhere}")          # another room's message as a thread root: an empty list, like any unknown id
        assert (await shape(f"?thread_id={nowhere}"))[:2] == (200, 0)
        assert await shape(f"?around={s['m2']}") == await shape(f"?around={nowhere}")                # another room's message as the centre: the same 404
        assert (await shape(f"?around={nowhere}"))[0] == 404
        assert (await shape(f"?around={s['m1']}"))[0] == 200                                           # this room's own message works
    finally:
        await _close(s["engine"], w)


async def test_15_a_whole_organization_binding_lists_every_room_of_the_person_in_that_organization_and_no_other():
    """story 5215: a pairing with the whole organization has no project to name, so its list comes WITHOUT `project_id` — it is the person's own rooms of the bound organization (a room with no project among them),
    never a room they are not in and never a room of another organization they also belong to. A project that is named, or `none`, only narrows it."""
    s = await _scene(); w = s["w"]
    try:
        wide = _token(s["me"], await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None))
        _, _, other_org = await w.person(org=True)
        await w.sql("INSERT INTO org_members (id, org_id, user_id, role) VALUES (gen_random_uuid(), :o, :u, 'member')", o=other_org, u=s["me"])
        away = await _room(w, other_org, await _project(w, other_org, member_user=s["me"]), [await _seat(w, other_org, s["me"])], title="AWAY")

        async def listed(q=""):
            r = await _call(w, wide, "GET", "/api/v2/conversations" + q)
            assert r.status_code == 200, (q, r.text[:200])
            body = r.json()
            return sorted(x["id"] for x in (body["data"] if isinstance(body, dict) and "data" in body else body))
        assert await listed() == sorted(str(s[k]) for k in ("r1", "r2", "r3"))              # R4 (not in it) and AWAY (another organization) never
        assert str(away) not in await listed("?limit=50&offset=0")
        assert await listed(f"?project_id={s['q']}") == [str(s["r2"])]
        assert await listed("?project_id=none") == [str(s["r3"])]                           # the server only narrows (their own rooms with no project); the gateway's judge refuses `none` before it is sent
        r = await _call(w, wide, "GET", "/api/v2/conversations?include_agent_conversations=true")
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
    finally:
        await _close(s["engine"], w)
