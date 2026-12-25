"""story 5228 (AC2 · AC6) — «which projects are mine» for a gateway session, judged by the SERVER (real PG).

A second computer or a phone that is paired to a WHOLE ORGANIZATION has no project to put into `GET /api/docs` (it needs a `project_id`), and the only answer of the server to «which projects does this person have»
is `GET /api/v2/projects`. This file judges the one gateway branch that route now has:
  whole organization — what the person may see in the bound organization (their seats and grants; an owner / admin sees all of the organization); never another organization's, never a deleted one
  one project       — that ONE project, and only while the person still has access to it
  each entry        — `{id, name, slug, description}` and nothing else (no folder hint, no dates; story 5237 added the description — the words of THAT project only, never another one's)
  the rest          — the other routes of the group (create · one project · access · gate-config …) still refuse a gateway session (S4a default); a person's own session sees the list as before (control)."""
from __future__ import annotations

import uuid

import pytest

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_me_story_realdb import _call, _join

pytestmark = pytestmark

SECRET_FOLDER = "/Users/someone/private-folder"


def _words(slug: str) -> str:
    """the description each project of the scene carries — a different one each, so an entry that carries another project's words is caught"""
    return f"the words of {slug}"


async def _scene(*, bound_project=False, role="member"):
    """a person (granted on P and Q), a project R of the same organization they have NO grant on, a project S of ANOTHER organization they also belong to (granted there), a deleted project D they are granted on"""
    engine, w = await _world()
    owner, _owner_email, org_id = await w.person(org=True)
    me = await w.add_member(org_id, role=role, name="Me")
    p, q, r, d = (await _project(w, org_id, member_user=me), await _project(w, org_id, member_user=me), await _project(w, org_id), await _project(w, org_id, member_user=me))
    other_owner, _other_email, other_org = await w.person(org=True)
    await _join(w, other_org, me)
    s = await _project(w, other_org, member_user=me)
    for pid, slug in ((p, "slug-p"), (q, "slug-q"), (r, "slug-r"), (s, "slug-s"), (d, "slug-d")):
        await w.sql("UPDATE projects SET slug = :s, workdir_hint = :h, description = :d WHERE id = :i", s=slug, h=SECRET_FOLDER, d=_words(slug), i=pid)
    await w.sql("UPDATE projects SET deleted_at = now() WHERE id = :i", i=d)
    b = await _binding(w, org_id=org_id, user_id=me, project_id=(p if bound_project else None))
    return dict(engine=engine, w=w, org=org_id, other_org=other_org, me=me, p=p, q=q, r=r, s=s, d=d, b=b, tok=_token(me, b))


def _ids(r) -> list[str]:
    return [x["id"] for x in r.json()]


async def test_01_a_whole_organization_binding_lists_what_the_person_may_see_in_the_bound_organization_only():
    sc = await _scene(); w = sc["w"]
    try:
        r = await _call(w, sc["tok"], "GET", "/api/v2/projects")
        assert r.status_code == 200, r.text[:300]
        # P and Q (granted) — not R (no grant), not S (another organization), not D (deleted)
        assert sorted(_ids(r)) == sorted([str(sc["p"]), str(sc["q"])]), r.text[:400]
        assert {x["id"]: x["slug"] for x in r.json()} == {str(sc["p"]): "slug-p", str(sc["q"]): "slug-q"}
        # (story 5237) each entry carries ITS OWN project's description; the words of R (no grant) · S (another organization) · D (deleted) are nowhere in the answer
        assert {x["id"]: x["description"] for x in r.json()} == {str(sc["p"]): _words("slug-p"), str(sc["q"]): _words("slug-q")}, r.text[:400]
        for hidden in (sc["r"], sc["s"], sc["d"], sc["other_org"]):
            assert str(hidden) not in r.text, hidden
        for hidden_words in (_words("slug-r"), _words("slug-s"), _words("slug-d")):
            assert hidden_words not in r.text, hidden_words
        # control: the person's OWN session lists the same two, as before, with the whole of each project
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=sc["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        mine = await w.client.get("/api/v2/projects", headers={"Authorization": f"Bearer {human}", "X-Org-Id": str(sc["org"])})
        assert mine.status_code == 200 and sorted(_ids(mine)) == sorted(_ids(r)), mine.text[:300]
        assert all("created_at" in x and "workdir_hint" in x and "description" in x for x in mine.json()), mine.text[:300]
    finally:
        await _close(sc["engine"], w)


async def test_02_a_project_binding_lists_that_one_project_and_no_other_the_person_has():
    sc = await _scene(bound_project=True); w = sc["w"]
    try:
        r = await _call(w, sc["tok"], "GET", "/api/v2/projects")
        assert r.status_code == 200, r.text[:300]
        assert _ids(r) == [str(sc["p"])], r.text[:400]          # Q is the person's too, and is not listed: the binding is P
        assert str(sc["q"]) not in r.text
        assert [x["description"] for x in r.json()] == [_words("slug-p")] and _words("slug-q") not in r.text, r.text[:400]   # (story 5237) P's words only
    finally:
        await _close(sc["engine"], w)


async def test_03_each_entry_is_id_name_slug_and_description_and_nothing_else_no_folder_hint_no_dates():
    for bound in (False, True):
        sc = await _scene(bound_project=bound); w = sc["w"]
        try:
            r = await _call(w, sc["tok"], "GET", "/api/v2/projects")
            assert r.status_code == 200 and r.json(), r.text[:300]
            for x in r.json():
                assert set(x) == {"id", "name", "slug", "description"}, x
                assert x["name"] and x["slug"] and x["description"] == _words(x["slug"]), x
            assert SECRET_FOLDER not in r.text and "workdir_hint" not in r.text and "created_at" not in r.text and "updated_at" not in r.text
        finally:
            await _close(sc["engine"], w)


async def test_04_another_organization_is_never_listed_and_never_asked_for():
    sc = await _scene(); w = sc["w"]
    try:
        # the person also belongs to the other organization and is granted there; a header naming it is refused, never followed
        r = await _call(w, sc["tok"], "GET", "/api/v2/projects", headers={"X-Org-Id": str(sc["other_org"])})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden"), (r.status_code, r.text[:300])
        ok = await _call(w, sc["tok"], "GET", "/api/v2/projects", headers={"X-Org-Id": str(sc["org"])})
        assert ok.status_code == 200 and str(sc["s"]) not in ok.text, ok.text[:300]
        # a project header is refused or ignored (a whole-organization binding takes it as no more than a name): R, the project the person has no grant on, never comes out either way
        ph = await _call(w, sc["tok"], "GET", "/api/v2/projects", headers={"X-Project-Id": str(sc["r"])})
        assert ph.status_code in (200, 403) and (ph.status_code == 403 or str(sc["r"]) not in ph.text), ph.text[:300]
    finally:
        await _close(sc["engine"], w)


async def test_05_a_project_the_person_loses_or_that_is_deleted_leaves_the_list_at_once():
    sc = await _scene(); w = sc["w"]
    try:
        assert sorted(_ids(await _call(w, sc["tok"], "GET", "/api/v2/projects"))) == sorted([str(sc["p"]), str(sc["q"])])
        await w.sql("UPDATE projects SET deleted_at = now() WHERE id = :i", i=sc["q"])
        assert _ids(await _call(w, sc["tok"], "GET", "/api/v2/projects")) == [str(sc["p"])]
        await w.sql("DELETE FROM project_access WHERE project_id = :i", i=sc["p"])
        r = await _call(w, sc["tok"], "GET", "/api/v2/projects")
        assert r.status_code == 200 and r.json() == [], r.text[:300]
    finally:
        await _close(sc["engine"], w)


async def test_06_an_organization_admin_sees_the_whole_organization_the_persons_own_access_is_what_decides():
    sc = await _scene(role="admin"); w = sc["w"]
    try:
        r = await _call(w, sc["tok"], "GET", "/api/v2/projects")
        assert r.status_code == 200, r.text[:300]
        whole = sorted(str(x) for (x,) in (await w.sql("SELECT id FROM projects WHERE org_id = :o AND deleted_at IS NULL", o=sc["org"])).all())
        assert sorted(_ids(r)) == whole and str(sc["r"]) in whole, r.text[:400]   # every live project of the organization, R too (an admin reads every project) — never S (another organization) or D (deleted)
        assert str(sc["s"]) not in r.text and str(sc["d"]) not in r.text
        assert all(set(x) == {"id", "name", "slug", "description"} for x in r.json())
    finally:
        await _close(sc["engine"], w)


async def test_07_every_other_route_of_the_group_still_refuses_a_gateway_session():
    """walked from the server's own route table, not from a list written here: a route added to /api/v2/projects later is judged too"""
    import re

    from app.main import app

    sc = await _scene(); w = sc["w"]
    try:
        walked = []
        for route in app.routes:
            path = getattr(route, "path", "")
            if not (path == "/api/v2/projects" or path.startswith("/api/v2/projects/")):
                continue
            for method in sorted((getattr(route, "methods", None) or set()) - {"HEAD", "OPTIONS"}):
                if (method, path) == ("GET", "/api/v2/projects"):
                    continue                       # the one row (test_01 … test_06)
                url = re.sub(r"\{[^}]+\}", lambda _m: str(uuid.uuid4()), path)
                r = await _call(w, sc["tok"], method, url, json=None if method in ("GET", "DELETE") else {})
                assert r.status_code == 403 and _word(r) == "gateway_route_not_allowed", (method, path, r.status_code, r.text[:200])
                walked.append((method, path))
        # the walk is not empty: create, one project (read · change · delete) and the access lines are among what was walked
        assert ("POST", "/api/v2/projects") in walked and {m for m, _p in walked} >= {"GET", "POST", "PATCH", "DELETE"}, walked
        assert any(p.endswith("/access") for _m, p in walked), walked
        # control: the project of the person is still there afterwards
        assert str(sc["p"]) in (await _call(w, sc["tok"], "GET", "/api/v2/projects")).text
    finally:
        await _close(sc["engine"], w)
