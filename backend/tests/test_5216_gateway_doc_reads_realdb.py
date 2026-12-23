"""story 5216 (piece C1) — the DOC read lines for a gateway session, judged by the SERVER (real PG): list · one doc (also the web's summary and updated-at) · comments · revisions · backlinks · preview.

A gateway session bound to project P reads P's live docs only: the list is forced to P (a named other project is refused), an `ids` batch is refused, a doc of another project / another organization
(the single-doc route has a «find it in any organization the person belongs to» fallback — a gateway session never takes it) / a deleted one is «no doc» (404); the backlinks of a doc narrow to
sources of P. A whole-organization binding reads what the person may (their own rules), the one organization only. The neighbours (write · share · transition · reorder · assets) still refuse."""
from __future__ import annotations

import uuid

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_conversation_lines_realdb import _line, _room
from tests.test_5216_gateway_me_story_realdb import _call, _scene
from tests.test_5216_gateway_story_relations_realdb import _doc, _ref

pytestmark = pytestmark


async def _slug(w, doc_id) -> str:
    return (await w.sql("SELECT slug FROM docs WHERE id = :i", i=doc_id)).scalar_one()


async def _docs_scene(bound_project=True):
    """the scene of the story tests + docs: P (bound) · Q (the person is in it) · R (no grant) · a project of the other organization the person ALSO has access to · a deleted doc of P"""
    s = await _scene(bound_project=bound_project); w = s["w"]
    s["fp"] = await _project(w, s["other_org"], member_user=s["me"])
    s["dp"], s["dp2"], s["dq"], s["dr"] = (await _doc(w, s["org"], s["p"], "doc P"), await _doc(w, s["org"], s["p"], "doc P two"),
                                           await _doc(w, s["org"], s["q"], "doc Q"), await _doc(w, s["org"], s["r"], "doc R"))
    s["dforeign"] = await _doc(w, s["other_org"], s["fp"], "doc foreign")
    s["ddel"] = await _doc(w, s["org"], s["p"], "doc deleted")
    await w.sql("UPDATE docs SET deleted_at = now() WHERE id = :i", i=s["ddel"])
    return s


def _ids(r):
    assert r.status_code == 200, (r.status_code, r.text[:300])
    return {x["id"] for x in r.json()["data"]}


async def _person(w, s):
    email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
    return (await w.tokens(email))["access_token"]


# ── list ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_the_list_of_a_project_binding_is_the_bound_project_whatever_is_asked():
    s = await _docs_scene(); w = s["w"]
    try:
        want = {str(s["dp"]), str(s["dp2"])}
        assert _ids(await _call(w, s["tok"], "GET", "/api/v2/docs")) == want                                      # no project named: it IS the bound project, never the organization's docs
        assert _ids(await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['p']}")) == want
        assert _ids(await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['p']}&tree=true")) == want
        assert _ids(await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['p']}&q=two")) == {str(s["dp2"])}
        for other in (s["q"], s["r"], s["other_org"], uuid.uuid4()):
            r = await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={other}")
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), (other, r.status_code, r.text[:160])
        # the person's OWN session still lists the organization's docs it may read (Q too)
        human = await _person(w, s)
        r = await w.client.get("/api/v2/docs", headers={"Authorization": f"Bearer {human}"})
        assert {str(s["dp"]), str(s["dq"])} <= _ids(r) and str(s["dr"]) not in _ids(r)
    finally:
        await _close(s["engine"], w)


async def test_02_the_ids_batch_and_the_slug_of_another_project_are_not_a_way_around_the_binding():
    s = await _docs_scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "GET", f"/api/v2/docs?ids={s['dp']},{s['dq']}")
        assert (r.status_code, _word(r)) == (403, "scope_forbidden"), (r.status_code, r.text[:160])           # the batch asks across projects: not for a binding
        slug_q = await _slug(w, s["dq"])
        assert _ids(await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['p']}&slug={slug_q}")) == set()   # Q's slug in P's list: nothing
        assert _ids(await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['p']}&slug={await _slug(w, s['dp'])}")) == {str(s["dp"])}
    finally:
        await _close(s["engine"], w)


async def test_03_the_list_of_a_whole_organization_binding_is_what_the_person_may_read_in_that_organization():
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        got = _ids(await _call(w, s["tok"], "GET", "/api/v2/docs"))
        assert {str(s["dp"]), str(s["dp2"]), str(s["dq"])} <= got and not ({str(s["dr"]), str(s["dforeign"]), str(s["ddel"])} & got), got
        assert _ids(await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['q']}")) == {str(s["dq"])}
        r = await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['r']}")          # a project the person has no grant in: refused as for the person
        assert r.status_code in (403, 404), (r.status_code, r.text[:160])
        r = await _call(w, s["tok"], "GET", f"/api/v2/docs?project_id={s['fp']}")         # a project of ANOTHER organization the person belongs to: never
        assert r.status_code in (403, 404) or _ids(r) == set(), (r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


# ── one doc (+ the web's summary and updated-at, which read this same route) ─────────────────────────────────────────────────────────────────────

async def test_04_one_doc_is_a_live_doc_of_the_binding_else_no_doc_the_other_organizations_fallback_included():
    s = await _docs_scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}")
        assert r.status_code == 200 and r.json()["id"] == str(s["dp"]), r.text[:200]
        human = await _person(w, s)
        control = await w.client.get(f"/api/v2/docs/{s['dforeign']}", headers={"Authorization": f"Bearer {human}"})
        assert control.status_code == 200, control.text[:200]          # the person's own session reaches the other organization's doc through the route's fallback …
        for doc in (s["dq"], s["dr"], s["dforeign"], s["ddel"], uuid.uuid4()):
            r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc}")
            assert r.status_code == 404, (doc, r.status_code, r.text[:160])          # … a gateway session's is the 404 of no doc
        assert (await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}", headers={"X-Org-Id": str(s["other_org"])})).status_code == 403
    finally:
        await _close(s["engine"], w)


async def test_05_one_doc_of_a_whole_organization_binding_is_what_the_person_may_read_in_that_organization():
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        for doc in (s["dp"], s["dq"]):
            assert (await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc}")).status_code == 200
        for doc in (s["dr"], s["dforeign"], s["ddel"]):
            r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc}")
            assert r.status_code == 404, (doc, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


# ── comments · revisions · backlinks · preview ─────────────────────────────────────────────────────────────────────────────────────────────────

async def test_06_comments_and_revisions_are_those_of_a_live_doc_of_the_binding():
    s = await _docs_scene(); w = s["w"]
    try:
        for tail in ("comments", "revisions"):
            assert (await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}/{tail}")).status_code == 200, tail
            for doc in (s["dq"], s["dr"], s["dforeign"], s["ddel"], uuid.uuid4()):
                r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc}/{tail}")
                assert r.status_code == 404, (tail, doc, r.status_code, r.text[:160])        # a person's own «no access» is a 403 there; a binding never learns another project's doc exists
    finally:
        await _close(s["engine"], w)


async def test_07_the_backlinks_of_a_doc_are_the_sources_of_the_bound_project_only():
    s = await _docs_scene(); w = s["w"]
    try:
        me_seat = s["my_seat"]
        room_p, room_q = await _room(w, s["org"], s["p"], [me_seat]), await _room(w, s["org"], s["q"], [me_seat])
        line_p, line_q = await _line(w, room_p, me_seat, "see the doc"), await _line(w, room_q, me_seat, "see the doc")
        for kind, src in (("doc", s["dp2"]), ("doc", s["dq"]), ("story", s["sp"]), ("story", s["sq"]), ("chat_message", line_p), ("chat_message", line_q)):
            await _ref(w, s["org"], kind, src, "doc", s["dp"])
        r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}/backlinks")
        assert r.status_code == 200, r.text[:300]
        got = {x["source_id"] for x in r.json()["data"]}
        assert got == {str(s["dp2"]), str(s["sp"]), str(line_p)}, got
        for doc in (s["dq"], s["dforeign"], s["ddel"]):
            assert (await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc}/backlinks")).status_code == 404
        human = await _person(w, s)
        r = await w.client.get(f"/api/v2/docs/{s['dp']}/backlinks", headers={"Authorization": f"Bearer {human}"})
        assert {str(s["dq"]), str(s["sq"]), str(line_q)} <= {x["source_id"] for x in r.json()["data"]}      # the person's own session still sees the other projects' sources
    finally:
        await _close(s["engine"], w)


async def test_08_preview_is_a_live_doc_of_the_binding_by_slug_or_by_id():
    s = await _docs_scene(); w = s["w"]
    try:
        for q in (str(s["dp"]), await _slug(w, s["dp"])):
            r = await _call(w, s["tok"], "GET", f"/api/v2/docs/preview?q={q}")
            assert r.status_code == 200 and r.json()["id"] == str(s["dp"]), (q, r.status_code, r.text[:200])
        for doc in (s["dq"], s["dr"], s["dforeign"], s["ddel"]):
            for q in (str(doc), await _slug(w, doc)):
                r = await _call(w, s["tok"], "GET", f"/api/v2/docs/preview?q={q}")
                assert r.status_code == 404, (doc, q, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


# ── the line ends · the neighbours ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_09_after_the_line_ends_every_doc_read_is_the_same_401():
    s = await _docs_scene(); w = s["w"]
    try:
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=s["b"][0])
        d = s["dp"]
        for path in ("/api/v2/docs", f"/api/v2/docs/{d}", f"/api/v2/docs/{d}/comments", f"/api/v2/docs/{d}/revisions", f"/api/v2/docs/{d}/backlinks", f"/api/v2/docs/preview?q={d}"):
            r = await _call(w, s["tok"], "GET", path)
            assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), path
    finally:
        await _close(s["engine"], w)


async def test_10_the_neighbours_of_these_lines_still_refuse_a_gateway_session():
    s = await _docs_scene(); w = s["w"]
    try:
        d = s["dp"]
        for method, path, body in (("DELETE", f"/api/v2/docs/{d}", None), ("GET", f"/api/v2/docs/{d}/share", None), ("POST", f"/api/v2/docs/{d}/share", None),
                                   ("POST", f"/api/v2/docs/{d}/transition", {"status": "pending"}), ("POST", "/api/v2/docs/reorder", {}), ("POST", f"/api/v2/docs/{d}/assets", {}),
                                   ("POST", f"/api/v2/docs/{d}/concept-approval", {})):
            r = await _call(w, s["tok"], method, path, json=body)
            assert r.status_code == 403 and _word(r) == "gateway_route_not_allowed", (method, path, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


# ── story 5228 (AC 5): the preview a CARD asks for, under a whole-organization binding ────────────────────────────────────────────────────────────

async def test_11_preview_of_a_whole_organization_binding_is_what_the_person_may_read_in_that_organization():
    """the paired chat screen's document card asks `/docs/preview?q=<id>`: a whole-organization pairing may read a doc of a project the person is in (P · Q: 200, by id and by slug) and gets the 404 of «no doc»
    for a project the person has no grant in (R) · a deleted doc · a doc of another organization — the SERVER judges, so the screen may ask without knowing the person's projects."""
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        for doc in (s["dp"], s["dq"]):
            for q in (str(doc), await _slug(w, doc)):
                r = await _call(w, s["tok"], "GET", f"/api/v2/docs/preview?q={q}")
                assert r.status_code == 200 and r.json()["id"] == str(doc), (doc, q, r.status_code, r.text[:200])
        for doc in (s["dr"], s["dforeign"], s["ddel"]):
            for q in (str(doc), await _slug(w, doc)):
                r = await _call(w, s["tok"], "GET", f"/api/v2/docs/preview?q={q}")
                assert r.status_code == 404, (doc, q, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)

