"""story 5216 (piece B1a) — the story LIST (and the backlog form of it), the comments and the activities of ONE story, for a gateway session, judged by the SERVER (real PG).

A gateway session bound to project P reads only P's stories: the list is P's whatever the query says (another project, an `ids` batch → 403), the comments and activities of a story of
another project / organization are «no story» (404). A whole-organization binding reads what the person may read (their own project access still runs; a project they cannot read is «no project»).
The same person's `/me` id is the id they have when they log in (the seat id): a story the second computer makes later is the person's, not someone else's."""
from __future__ import annotations

import uuid

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_conversation_lines_realdb import _seat, _story
from tests.test_5216_gateway_me_story_realdb import _call, _join, _scene

pytestmark = pytestmark


def _ids(r):
    body = r.json()
    rows = body["data"] if isinstance(body, dict) and "data" in body else body
    return sorted(x["id"] for x in rows)


async def _owned(w, story_id):
    return (await w.sql("SELECT org_id, project_id FROM stories WHERE id = :i", i=story_id)).one()


async def _comment(w, story_id, author_seat, text="a comment"):
    from app.models.pm import StoryComment

    cid, (org_id, project_id) = uuid.uuid4(), await _owned(w, story_id)
    async with w.Session() as s:
        s.add(StoryComment(id=cid, story_id=story_id, org_id=org_id, project_id=project_id, created_by=author_seat, content=text))
        await s.commit()
    return cid


async def _activity(w, story_id, actor_seat):
    from app.models.pm import StoryActivity

    aid, (org_id, project_id) = uuid.uuid4(), await _owned(w, story_id)
    async with w.Session() as s:
        s.add(StoryActivity(id=aid, story_id=story_id, org_id=org_id, project_id=project_id, activity_type="comment", new_value="x", created_by=actor_seat))
        await s.commit()
    return aid


async def test_01_the_list_of_a_project_binding_is_that_projects_whatever_the_query_says():
    s = await _scene(); w = s["w"]
    try:
        extra = await _story(w, s["org"], s["p"])
        want = sorted([str(s["sp"]), str(extra)])
        for q in ("", f"?project_id={s['p']}", f"?project_id={str(s['p']).upper()}", "?limit=5&slim=true"):
            r = await _call(w, s["tok"], "GET", "/api/v2/stories" + q)
            assert r.status_code == 200 and _ids(r) == want, (q, r.status_code, _ids(r) if r.status_code == 200 else r.text[:200])
        for q in (f"?project_id={s['p']}&no_sprint=true&exclude_status=done", f"?project_id={s['p']}&status=backlog"):
            r = await _call(w, s["tok"], "GET", "/api/v2/stories" + q)
            assert r.status_code == 200 and set(_ids(r)) <= set(want), (q, r.status_code, r.text[:200])      # the backlog and board forms: still P's only
        assert _ids(await _call(w, s["tok"], "GET", "/api/v2/stories")) == want          # absent project = the bound one, filled in by the server
        for q in (f"?project_id={s['q']}", f"?project_id={s['r']}", f"?ids={s['sp']},{s['sq']}", f"?project_id={s['p']}&ids={s['sp']}"):
            r = await _call(w, s["tok"], "GET", "/api/v2/stories" + q)
            assert (r.status_code, _word(r) if r.status_code == 403 else "") == (403, "scope_forbidden"), (q, r.status_code, r.text[:160])
        assert (await _call(w, s["tok"], "GET", "/api/v2/stories?project_id=none")).status_code == 422      # not a project id at all (the route's own type check)
        r = await _call(w, s["tok"], "GET", "/api/v2/stories", headers={"X-Org-Id": str(s["other_org"])})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        # the person's OWN session is unchanged: every project they may read
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.get("/api/v2/stories", headers={"Authorization": f"Bearer {human}"})
        assert r.status_code == 200 and {str(s["sp"]), str(s["sq"])} <= set(_ids(r))
    finally:
        await _close(s["engine"], w)


async def test_02_a_semantic_boost_names_a_story_of_the_binding_or_is_no_story():
    s = await _scene(); w = s["w"]
    try:
        assert (await _call(w, s["tok"], "GET", f"/api/v2/stories?boost_candidates_from={s['sp']}")).status_code == 200
        for sid in (s["sq"], s["foreign"], uuid.uuid4()):
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories?boost_candidates_from={sid}")
            assert r.status_code == 404, (sid, r.status_code)
    finally:
        await _close(s["engine"], w)


async def test_03_the_list_of_a_whole_organization_binding_is_what_the_person_may_read():
    s = await _scene(bound_project=False); w = s["w"]
    try:
        got = _ids(await _call(w, s["tok"], "GET", "/api/v2/stories"))
        assert str(s["sp"]) in got and str(s["sq"]) in got and str(s["sr"]) not in got and str(s["foreign"]) not in got, got      # R: no grant · foreign: another organization
        assert _ids(await _call(w, s["tok"], "GET", f"/api/v2/stories?project_id={s['q']}")) == [str(s["sq"])]
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories?project_id={s['r']}")        # a project the person cannot read: «no project», the person's own rule
        assert r.status_code == 404, (r.status_code, r.text[:200])
        assert (await _call(w, s["tok"], "GET", f"/api/v2/stories?ids={s['sp']}")).status_code == 403   # no batch by ids for a gateway session
    finally:
        await _close(s["engine"], w)


async def test_04_the_comments_and_activities_of_a_story_of_the_binding_answer_the_others_are_no_story():
    s = await _scene(); w = s["w"]
    try:
        c1, c2 = await _comment(w, s["sp"], s["my_seat"], "mine"), await _comment(w, s["sq"], s["my_seat"], "other project")
        a1, a2 = await _activity(w, s["sp"], s["my_seat"]), await _activity(w, s["sq"], s["my_seat"])
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/comments")
        assert r.status_code == 200 and [x["id"] for x in r.json()["data"]] == [str(c1)], r.text[:300]
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/activities")
        assert r.status_code == 200 and [x["id"] for x in r.json()["data"]] == [str(a1)], r.text[:300]
        for line in ("comments", "activities"):
            for sid in (s["sq"], s["sr"], s["foreign"], uuid.uuid4()):
                r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{sid}/{line}")
                assert r.status_code == 404, (line, sid, r.status_code)
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/{line}", headers={"X-Org-Id": str(s["other_org"])})
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), line
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/{line}?project_id={s['q']}")
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), line
        assert c2 and a2
        # a DELETED story of the bound project is no story either (its retained comments and activities are not read)
        gone = await _story(w, s["org"], s["p"])
        await _comment(w, gone, s["my_seat"], "kept"); await _activity(w, gone, s["my_seat"])
        await w.sql("UPDATE stories SET deleted_at = now() WHERE id = :i", i=gone)
        for line in ("comments", "activities"):
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{gone}/{line}")
            assert r.status_code == 404, (line, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


async def test_05_a_whole_organization_binding_reads_the_comments_of_the_stories_the_person_may_read():
    s = await _scene(bound_project=False); w = s["w"]
    try:
        await _comment(w, s["sq"], s["my_seat"], "in q")
        await _comment(w, s["sr"], s["my_seat"], "in r")
        assert (await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sq']}/comments")).status_code == 200
        for sid in (s["sr"], s["foreign"]):
            assert (await _call(w, s["tok"], "GET", f"/api/v2/stories/{sid}/comments")).status_code == 404
    finally:
        await _close(s["engine"], w)


async def test_06_the_lines_after_the_line_ends_are_the_same_401():
    s = await _scene(); w = s["w"]
    try:
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=s["b"][0])
        for path in ("/api/v2/stories", f"/api/v2/stories/{s['sp']}/comments", f"/api/v2/stories/{s['sp']}/activities"):
            r = await _call(w, s["tok"], "GET", path)
            assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), path
    finally:
        await _close(s["engine"], w)


async def test_07_the_neighbours_of_these_lines_still_refuse_a_gateway_session():
    s = await _scene(); w = s["w"]
    try:
        for method, path, body in (("GET", f"/api/v2/stories/{s['sp']}/attachment-suggestions", None), ("GET", "/api/v2/stories/workflow-line/status", None),
                                   ("GET", f"/api/v2/stories/{s['sp']}/reference-candidates", None), ("GET", f"/api/v2/stories/{s['sp']}/rejected-relations", None),
                                   ("POST", f"/api/v2/stories/{s['sp']}/comments", {"content": "x"}), ("PATCH", "/api/v2/stories/bulk", [])):
            r = await _call(w, s["tok"], method, path, json=body)
            assert r.status_code == 403 and _word(r) == "gateway_route_not_allowed", (method, path, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


async def test_08_the_gateway_me_id_is_the_id_the_person_has_when_they_log_in():
    """story 5216 piece B: a story the second computer makes later is the person's by `me.id`. The person's own `/me` reads the seat through the team-members view (members ⋈ project_access, the seat's id),
    or the organization seat when there is no such row — the gateway's `/me` must give the same id in BOTH shapes, for a project binding and for a whole-organization one."""
    s = await _scene(); w = s["w"]
    try:
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        mine = await w.client.get("/api/v2/me", headers={"Authorization": f"Bearer {human}"})
        assert mine.status_code == 200, mine.text[:200]
        gw = await _call(w, s["tok"], "GET", "/api/v2/me")
        assert gw.status_code == 200 and gw.json()["id"] == mine.json()["id"] == str(s["my_seat"]), (gw.json()["id"], mine.json()["id"], str(s["my_seat"]))
        wide = _token(s["me"], await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None))
        assert (await _call(w, wide, "GET", "/api/v2/me")).json()["id"] == mine.json()["id"]
    finally:
        await _close(s["engine"], w)
