"""story 5216 — the three doc lines the allow table keeps OFF (GET /api/docs/{id}/comments · GET /api/docs/{id}/backlinks · POST /api/docs/{id}/comments), measured on the SERVER (real PG).

The table's rows for these three are `active: false` (a blank scope cell · «the PO keeps it off — no second-computer screen calls it», test_5153_wp_gateway_allow_contract): the door of the
main computer does not carry them. This file measures the layer BEHIND the door, for the day a screen calls them or a request reaches the server another way: can a second computer's
session read or write the comments or the backlinks of a doc OUTSIDE what it is bound to? The project binding is measured in test_5216_gateway_doc_reads_realdb (06 · 07) and
test_5216_gateway_doc_writes_realdb (11) for the other project / the other organization / a deleted doc; this file adds what they do not hold: a project the person has NO grant in
(R) on the backlinks, and the WHOLE-ORGANIZATION binding on all three lines (it runs the person's own rules, in the one organization, never the other)."""
from __future__ import annotations

import uuid

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_conversation_lines_realdb import _line, _room
from tests.test_5216_gateway_doc_reads_realdb import _docs_scene, _person
from tests.test_5216_gateway_me_story_realdb import _call
from tests.test_5216_gateway_story_relations_realdb import _doc, _ref

pytestmark = pytestmark


async def _comments_in_org(w, org_id) -> int:
    return (await w.sql("SELECT count(*) FROM doc_comments WHERE org_id = :o", o=org_id)).scalar_one()


async def _asked(w, s, method, tail, doc, **kw):
    """(what the whole-organization binding got, what the person's OWN session got) for the same request"""
    human = await _person(w, s)
    mine = await _call(w, s["tok"], method, f"/api/v2/docs/{doc}/{tail}", **kw)
    own = await w.client.request(method, f"/api/v2/docs/{doc}/{tail}", headers={"Authorization": f"Bearer {human}"}, **kw)
    return mine.status_code, own.status_code


async def _outside(w, s) -> list:
    """docs a whole-organization binding of the person must not reach: no grant (R) · the other organization · deleted · not there"""
    return [s["dr"], s["dforeign"], s["ddel"], uuid.uuid4()]


async def test_01_the_backlinks_of_a_doc_of_a_project_without_a_grant_are_no_doc_for_a_project_binding():
    s = await _docs_scene(); w = s["w"]
    try:
        for doc in (s["dr"], s["dq"], uuid.uuid4()):
            r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc}/backlinks")
            assert r.status_code == 404, (doc, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


async def test_02_the_comments_of_a_whole_organization_binding_are_those_of_a_doc_the_person_may_read_in_that_organization():
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        for doc in (s["dp"], s["dq"]):
            assert (await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc}/comments")).status_code == 200, doc
        for doc in await _outside(w, s):
            mine, own = await _asked(w, s, "GET", "comments", doc)
            assert mine in (403, 404) and mine == own, (doc, mine, own)        # refused, and with the person's own answer: a whole-organization binding is the person's rules, nothing wider
    finally:
        await _close(s["engine"], w)


async def test_03_a_comment_of_a_whole_organization_binding_is_written_where_the_person_may_and_nowhere_else():
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        for doc in (s["dp"], s["dq"]):
            r = await _call(w, s["tok"], "POST", f"/api/v2/docs/{doc}/comments", json={"content": "seen"})
            assert r.status_code == 201, (doc, r.status_code, r.text[:200])
        assert await _comments_in_org(w, s["org"]) == 2
        for doc in await _outside(w, s):
            r = await _call(w, s["tok"], "POST", f"/api/v2/docs/{doc}/comments", json={"content": "x"})
            assert r.status_code in (403, 404), (doc, r.status_code, r.text[:160])
            assert await _comments_in_org(w, s["org"]) == 2, ("a refused comment wrote nothing", doc)
        assert (await w.sql("SELECT count(*) FROM doc_comments WHERE org_id = :o", o=s["other_org"])).scalar_one() == 0, "nothing reached the other organization"
    finally:
        await _close(s["engine"], w)


async def test_04_the_backlinks_of_a_whole_organization_binding_are_what_the_person_may_read_and_a_project_without_a_grant_never_shows():
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        me_seat = s["my_seat"]
        room_p, room_q = await _room(w, s["org"], s["p"], [me_seat]), await _room(w, s["org"], s["q"], [me_seat])
        line_p, line_q = await _line(w, room_p, me_seat, "see the doc"), await _line(w, room_q, me_seat, "see the doc")
        for kind, src in (("doc", s["dp2"]), ("doc", s["dq"]), ("doc", s["dr"]), ("story", s["sp"]), ("story", s["sq"]), ("chat_message", line_p), ("chat_message", line_q)):
            await _ref(w, s["org"], kind, src, "doc", s["dp"])
        r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}/backlinks")
        assert r.status_code == 200, r.text[:300]
        got = {x["source_id"] for x in r.json()["data"]}
        human = await _person(w, s)
        control = await w.client.get(f"/api/v2/docs/{s['dp']}/backlinks", headers={"Authorization": f"Bearer {human}"})
        assert control.status_code == 200, control.text[:300]
        assert got == {x["source_id"] for x in control.json()["data"]}, "a whole-organization binding sees what the person's own session sees, no more and no less"
        assert str(s["dr"]) not in got, "a doc of a project the person has no grant in is never a source"
        assert {str(s["dp2"]), str(s["dq"]), str(line_p), str(line_q)} <= got, got        # the person's projects are theirs, whichever of them the doc is in
        for doc in await _outside(w, s):
            mine, own = await _asked(w, s, "GET", "backlinks", doc)
            assert mine in (403, 404) and mine == own, (doc, mine, own)
    finally:
        await _close(s["engine"], w)
