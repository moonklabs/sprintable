"""story 5216 (piece A) — «who am I» and ONE story read for a gateway session, judged by the SERVER (real PG).

A second computer reaches the web with `Authorization: Bearer <gateway session token>`; the web asks the backend `GET /api/v2/me` (to learn the organization and the project) and then reads a story
(`GET /api/v2/stories/{id}` + `GET /api/v2/tasks?story_id=`). The backend is the one that verifies, so these are the lines this file judges:
  /me     — the binding's organization · the bound project (null for a whole-organization binding) · the person's seat · the line's role; NEVER a value outside the binding, nothing of the account's settings
  story   — a story of the bound project answers; a story of another project / organization / a deleted one is «no story» (404); the tasks of a story answer for ONE story of the bound project only
  the rest of `/me` (PATCH · memberships · api-keys) and every other route still refuse a gateway session (S4a default)."""
from __future__ import annotations

import uuid

import httpx
import pytest

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_4774_open_connections_recheck_realdb import _Server
from tests.test_5216_gateway_conversation_lines_realdb import WEB_HOPS, _seat, _story

pytestmark = pytestmark


async def _call(w, tok, method, path, *, json=None, headers=None):
    h = {"Authorization": f"Bearer {tok}", **GOOD, **(headers or {})}
    return await w.client.request(method, path, headers=h, json=json)


async def _task(w, org_id, story_id, title="a task"):
    from app.models.pm import Task

    tid = uuid.uuid4()
    async with w.Session() as s:
        s.add(Task(id=tid, org_id=org_id, story_id=story_id, title=title, status="todo"))
        await s.commit()
    return tid


async def _join(w, org_id, user_id):
    """the same person is also a member of another organization (a second seat)"""
    from app.models.member import Member
    from app.models.project import OrgMember

    seat = uuid.uuid4()
    async with w.Session() as s:
        s.add(OrgMember(id=seat, org_id=org_id, user_id=user_id, role="member"))
        s.add(Member(id=seat, org_id=org_id, type="human", user_id=user_id, name="Me elsewhere"))
        await s.commit()


async def _scene(*, bound_project=True, role="member"):
    """a person (member of the organization, granted on P and Q), a mate of another project R they are NOT in, and a second organization the person also belongs to"""
    engine, w = await _world()
    owner, owner_email, org_id = await w.person(org=True)
    me = await w.add_member(org_id, role=role, name="Me")
    p, q, r = await _project(w, org_id, member_user=me), await _project(w, org_id, member_user=me), await _project(w, org_id)   # R: the person has no grant
    other_owner, _other_email, other_org = await w.person(org=True)
    await _join(w, other_org, me)
    sp, sq, sr = await _story(w, org_id, p), await _story(w, org_id, q), await _story(w, org_id, r)
    foreign = await _story(w, other_org, await _project(w, other_org))
    b = await _binding(w, org_id=org_id, user_id=me, project_id=(p if bound_project else None))
    return dict(engine=engine, w=w, org=org_id, other_org=other_org, me=me, p=p, q=q, r=r, sp=sp, sq=sq, sr=sr, foreign=foreign, b=b, tok=_token(me, b),
                my_seat=await _seat(w, org_id, me))


# ── /me ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_me_of_a_project_binding_is_the_bindings_organization_and_project_only():
    s = await _scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "GET", "/api/v2/me")
        assert r.status_code == 200, r.text[:300]
        body = r.json()
        assert body["org_id"] == str(s["org"]) and body["project_id"] == str(s["p"]), body
        assert body["id"] == str(s["my_seat"]) and body["user_id"] == str(s["me"]) and body["type"] == "human" and body["role"] == "member", body
        assert body["project_name"], body
        # nothing of the account's settings: a second computer is not a settings screen
        assert body["email"] is None and body["has_password"] is None and body["totp_enabled"] is None and body["linked_providers"] == [], body
        # and the whole list of what it says: a field added to `me` later is empty here until someone decides that a second computer may read it (story 5215)
        assert {k for k, v in body.items() if v not in (None, [])} == {"id", "org_id", "project_id", "project_name", "user_id", "name", "type", "role", "is_active"}, body
        # (`moved_to`, story 5225 AC4: said by a paired window so it can tell its person that the organization was moved — null here: this one stays; decided with the story, not drifted in)
        assert set(body) == {"id", "org_id", "project_id", "project_name", "user_id", "name", "type", "role", "is_active", "email", "has_password", "totp_enabled", "linked_providers", "moved_to"}, body
        # a header may name only the bound organization elsewhere; /me itself reads nothing else
        again = await _call(w, s["tok"], "GET", "/api/v2/me", headers={"X-Org-Id": str(s["other_org"]), "X-Project-Id": str(s["q"])})
        assert again.status_code == 200 and again.json()["org_id"] == str(s["org"]) and again.json()["project_id"] == str(s["p"]), again.text[:300]
    finally:
        await _close(s["engine"], w)


async def test_02_me_of_a_whole_organization_binding_has_no_project_never_a_default_one():
    s = await _scene(bound_project=False); w = s["w"]
    try:
        r = await _call(w, s["tok"], "GET", "/api/v2/me")
        assert r.status_code == 200, r.text[:300]
        body = r.json()
        assert body["org_id"] == str(s["org"]) and body["project_id"] is None and body["project_name"] is None, body
        assert body["id"] == str(s["my_seat"]), body
    finally:
        await _close(s["engine"], w)


async def test_03_me_never_gives_a_value_outside_the_binding_whatever_the_person_belongs_to():
    s = await _scene(); w = s["w"]
    try:
        # the person ALSO has other projects (Q) and another organization, and their own session says whatever it says: the gateway's /me is the binding's, nothing else
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        assert (await w.client.get("/api/v2/me", headers={"Authorization": f"Bearer {human}"})).status_code == 200      # control: the person's own session works as before
        for hdr in ({}, {"X-Org-Id": str(s["org"])}, {"X-Org-Id": str(s["other_org"])}, {"X-Project-Id": str(s["q"])}):
            r = await _call(w, s["tok"], "GET", "/api/v2/me", headers=hdr)
            body = r.json()
            assert r.status_code == 200 and body["org_id"] == str(s["org"]) and body["project_id"] == str(s["p"]), (hdr, body)
            assert str(s["other_org"]) not in r.text and str(s["q"]) not in r.text and str(s["r"]) not in r.text, hdr
        # a `member_id` that is not the person's own seat is refused like any other person's
        other_seat = (await w.sql("SELECT id FROM org_members WHERE org_id = :o AND user_id <> :u AND deleted_at IS NULL LIMIT 1", o=s["org"], u=s["me"])).scalar_one()
        r = await _call(w, s["tok"], "GET", f"/api/v2/me?member_id={other_seat}")
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        assert (await _call(w, s["tok"], "GET", f"/api/v2/me?member_id={s['my_seat']}")).status_code == 200
    finally:
        await _close(s["engine"], w)


async def test_04_me_role_is_the_lines_role_and_follows_a_lowered_cap():
    s = await _scene(role="admin"); w = s["w"]
    try:
        # an invited binding is capped at member whatever the person's role is in the organization
        r = await _call(w, s["tok"], "GET", "/api/v2/me")
        assert r.status_code == 200 and r.json()["role"] == "member", r.text[:300]
    finally:
        await _close(s["engine"], w)


async def test_05_only_the_read_of_me_is_open_the_rest_of_me_still_refuses_a_gateway_session():
    s = await _scene(); w = s["w"]
    try:
        for method, path, body in (("PATCH", "/api/v2/me", {"name": "x"}), ("GET", "/api/v2/me/memberships", None), ("GET", "/api/v2/me/api-keys", None), ("POST", "/api/v2/me/api-keys", {"name": "k"})):
            r = await _call(w, s["tok"], method, path, json=body)
            assert r.status_code == 403 and _word(r) == "gateway_route_not_allowed", (method, path, r.status_code, r.text[:200])
    finally:
        await _close(s["engine"], w)


async def test_06_me_after_the_line_ends_is_the_same_401_as_every_route():
    s = await _scene(); w = s["w"]
    try:
        assert (await _call(w, s["tok"], "GET", "/api/v2/me")).status_code == 200
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=s["b"][0])
        r = await _call(w, s["tok"], "GET", "/api/v2/me")
        assert (r.status_code, _word(r)) == (401, "gateway_session_ended")
    finally:
        await _close(s["engine"], w)


# ── the story read ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_07_a_story_of_the_bound_project_answers_the_others_are_no_story():
    s = await _scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}")
        assert r.status_code == 200 and r.json()["id"] == str(s["sp"]) and r.json()["project_id"] == str(s["p"]), r.text[:300]
        # Q (the person has access, not the bound one) · R (no access) · another organization's · nothing · a deleted one: the same 404 of «no story»
        gone = await _story(w, s["org"], s["p"])
        await w.sql("UPDATE stories SET deleted_at = now() WHERE id = :i", i=gone)
        for sid in (s["sq"], s["sr"], s["foreign"], uuid.uuid4(), gone):
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{sid}")
            assert r.status_code == 404, (sid, r.status_code, r.text[:200])
        # an `X-Org-Id` / `project_id` that is not the binding's is refused, never followed
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}", headers={"X-Org-Id": str(s["other_org"])})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}?project_id={s['q']}")
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        assert (await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}?project_id={s['p']}")).status_code == 200
    finally:
        await _close(s["engine"], w)


async def test_08_a_whole_organization_binding_reads_the_stories_the_person_may_read_and_no_more():
    s = await _scene(bound_project=False); w = s["w"]
    try:
        for sid in (s["sp"], s["sq"]):
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{sid}")
            assert r.status_code == 200, (sid, r.text[:200])
        # R: the person has no grant there — the story's own access rule still stands (no story); another organization's story is none
        for sid in (s["sr"], s["foreign"]):
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{sid}")
            assert r.status_code == 404, (sid, r.status_code)
    finally:
        await _close(s["engine"], w)


async def test_09_the_tasks_of_one_story_of_the_bound_project_answer_nothing_wider_does():
    s = await _scene(); w = s["w"]
    try:
        t1, t2 = await _task(w, s["org"], s["sp"], "mine"), await _task(w, s["org"], s["sq"], "other project")
        r = await _call(w, s["tok"], "GET", f"/api/v2/tasks?story_id={s['sp']}")
        assert r.status_code == 200 and [x["id"] for x in r.json()] == [str(t1)], r.text[:300]
        # another project's story · another organization's · nothing: «no story»
        for sid in (s["sq"], s["foreign"], uuid.uuid4()):
            r = await _call(w, s["tok"], "GET", f"/api/v2/tasks?story_id={sid}")
            assert r.status_code == 404, (sid, r.status_code, r.text[:200])
        # the lists that would be organization-wide are refused: no story, an `ids` batch, someone else's `project_id`
        for q in ("", f"?ids={t1},{t2}", f"?story_id={s['sp']}&ids={t1}", f"?story_id={s['sp']}&project_id={s['q']}", f"?assignee_id={s['my_seat']}"):
            r = await _call(w, s["tok"], "GET", "/api/v2/tasks" + q)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), (q, r.status_code)
        # an organization or a project header that is not the binding's is refused, never followed
        for hdr in ({"X-Org-Id": str(s["other_org"])}, {"X-Project-Id": str(s["q"])}, {"X-Project-Id": "garbage"}):
            r = await _call(w, s["tok"], "GET", f"/api/v2/tasks?story_id={s['sp']}", headers=hdr)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), hdr
        assert (await _call(w, s["tok"], "GET", f"/api/v2/tasks?story_id={s['sp']}", headers={"X-Org-Id": str(s["org"]), "X-Project-Id": str(s["p"])})).status_code == 200
        # the person's own session is unchanged: the whole-organization list is still theirs
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.get("/api/v2/tasks", headers={"Authorization": f"Bearer {human}"})
        assert r.status_code == 200 and {x["id"] for x in r.json()} == {str(t1), str(t2)}
    finally:
        await _close(s["engine"], w)


async def test_10_the_story_lines_after_the_line_ends_are_the_same_401():
    s = await _scene(); w = s["w"]
    try:
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=s["b"][0])
        for path in (f"/api/v2/stories/{s['sp']}", f"/api/v2/tasks?story_id={s['sp']}"):
            r = await _call(w, s["tok"], "GET", path)
            assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), path
    finally:
        await _close(s["engine"], w)


async def test_11_the_other_story_routes_still_refuse_a_gateway_session():
    s = await _scene(); w = s["w"]
    try:
        for method, path, body in (("DELETE", f"/api/v2/stories/{s['sp']}", None), ("GET", f"/api/v2/tasks/{uuid.uuid4()}", None),
                                   ("POST", "/api/v2/tasks", {"story_id": str(s["sp"]), "title": "x"})):
            r = await _call(w, s["tok"], method, path, json=body)
            assert r.status_code == 403 and _word(r) == "gateway_route_not_allowed", (method, path, r.status_code, r.text[:200])
    finally:
        await _close(s["engine"], w)


async def test_13_every_hop_the_web_makes_for_a_story_line_answers_a_real_gateway_token_and_the_list_is_the_one_the_web_tests_hold():
    """the BACKEND half of the end-to-end lines (the web half: apps/web/src/app/api/stories/[id]/gateway-read.5216.test.ts and gateway-lines.5216.test.ts run the real web handlers and hold their outgoing
    calls to the same file, contracts/wp-gateway-web-hops-v1.json): each hop is answered here with a real gateway token, and the hops of all the lines are exactly the routes this server lets a gateway
    session in for (besides the table's own rows)."""
    import json
    import pathlib

    contract = json.loads((pathlib.Path(__file__).resolve().parents[2] / "contracts" / "wp-gateway-web-hops-v1.json").read_text())
    every = {(h["method"], h["path"]) for hops in contract["lines"].values() for h in hops}
    assert every == set(WEB_HOPS)
    # story 5215: the headers every hop below is answered with are the contract's own — the web half holds each of its calls to the same four
    assert {k: v for k, v in contract["headers"].items() if k not in ("about", "origin")} == {k: v for k, v in GOOD.items() if k != "origin"} and set(contract["headers"]) == {"about", *GOOD}
    stream_hop = ("GET", "/api/v2/events/stream")   # the one hop that is a stream: opened (200 + `text/event-stream`, the head only) and closed, never read to its end
    s = await _scene(); w = s["w"]
    from tests.test_5216_gateway_story_relations_realdb import _doc   # (a doc of the bound project: the doc lines' hops are answered with it)

    doc = await _doc(w, s["org"], s["p"])
    opened = 0
    try:
        for line, hops in contract["lines"].items():
            for hop in hops:
                if (hop["method"], hop["path"]) == stream_hop:
                    assert hop["query"] == ["member_id", "last_event_id"], hop
                    opened += 1
                    async with _Server(w.app) as srv, httpx.AsyncClient(timeout=10) as c:   # (the in-process client reads a whole answer: a stream is opened over a real socket, as recheck test_08 does)
                        async with c.stream("GET", f"http://127.0.0.1:{srv.port}{hop['path']}?member_id={s['my_seat']}", headers={"Authorization": f"Bearer {s['tok']}", **GOOD}) as resp:
                            assert resp.status_code == 200 and resp.headers["content-type"].startswith("text/event-stream"), (line, resp.status_code, resp.headers.get("content-type"))
                    continue
                path = hop["path"].replace("{id}", str(doc if "/docs" in hop["path"] else s["sp"]))
                if hop["path"] == "/api/v2/docs/preview":
                    path += f"?q={doc}"
                if hop["query"]:
                    assert hop["query"] == ["story_id"]
                    path += f"?story_id={s['sp']}"
                body = {("POST", "/api/v2/stories"): {"project_id": str(s["p"]), "org_id": str(s["org"]), "title": "a hop"}, ("PATCH", "/api/v2/stories/{id}"): {"title": "a hop"},
                        ("PATCH", "/api/v2/stories/{id}/status"): {"status": "in-progress"}, ("POST", "/api/v2/stories/{id}/comments"): {"content": "a hop"},
                        ("POST", "/api/v2/docs"): {"project_id": str(s["p"]), "org_id": str(s["org"]), "title": "a hop", "slug": f"hop-{uuid.uuid4().hex[:8]}"}, ("PATCH", "/api/v2/docs/{id}"): {"title": "a hop"},
                        ("POST", "/api/v2/docs/{id}/comments"): {"content": "a hop"}}.get((hop["method"], hop["path"]))
                r = await _call(w, s["tok"], hop["method"], path, json=body)
                assert r.status_code in ((201,) if hop["method"] == "POST" else (200,)), (line, hop, r.status_code, r.text[:200])
        assert opened == 1, "the stream hop is opened exactly once (one line of the contract carries it)"
    finally:
        await _close(s["engine"], w)


# ── the create bodies keep their project ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_12_a_create_body_without_its_project_is_refused_by_the_models_nothing_fills_in_a_default():
    """PO rule for the pieces after this one: a second computer's `POST /api/stories` · `POST /api/docs` must carry `project_id` (docs also `org_id`) — the server never fills the caller's default project.
    Pinned at the models the routes validate with: made optional (or given a default) this goes RED."""
    from pydantic import ValidationError

    from app.schemas.doc import DocCreate
    from app.schemas.story import StoryCreate

    assert StoryCreate.model_fields["project_id"].is_required()
    assert DocCreate.model_fields["project_id"].is_required() and DocCreate.model_fields["org_id"].is_required()
    with pytest.raises(ValidationError) as e:
        StoryCreate(title="x")
    assert any(err["loc"] == ("project_id",) for err in e.value.errors())
    with pytest.raises(ValidationError) as e:
        DocCreate(title="x", slug="x", content="x")
    assert {err["loc"][0] for err in e.value.errors()} >= {"project_id", "org_id"}
