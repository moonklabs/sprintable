"""story 5216 (piece B1b) — the BACKLINKS and the outgoing REFERENCES of one story, for a gateway session, judged by the SERVER (real PG).

Both lines list OTHER things (docs · stories · chat lines · …) that can sit in other projects than the story. A gateway session bound to project P sees only those of P
(a chat line = a room of P, a room with no project is not «of P»); a whole-organization binding sees what the person may read (their own rules, unchanged); the story
itself must be a live story of the binding (another project's, a deleted one = 404)."""
from __future__ import annotations

import uuid

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_conversation_lines_realdb import _line, _room, _seat, _story
from tests.test_5216_gateway_me_story_realdb import _call, _scene

pytestmark = pytestmark


async def _doc(w, org_id, project_id, title="doc"):
    from app.models.doc import Doc

    did = uuid.uuid4()
    async with w.Session() as s:
        s.add(Doc(id=did, org_id=org_id, project_id=project_id, title=title, slug=f"doc-{uuid.uuid4().hex[:8]}", content=""))
        await s.commit()
    return did


async def _ref(w, org_id, source_type, source_id, target_type, target_id, *, source_field="body", form="mention", proof_payload=None):
    from app.models.reference import Reference

    async with w.Session() as s:
        s.add(Reference(id=uuid.uuid4(), org_id=org_id, source_type=source_type, source_field=source_field, source_id=source_id, target_type=target_type, target_id=target_id,
                        form=form, proof_payload=proof_payload))
        await s.commit()


async def _world_of_links(s):
    """things that point AT the story `sp` (project P): a doc of P · a doc of Q · a doc of R (the person has no grant) · a story of Q · a line in a room of P · in a room of Q · in a room with no project"""
    w, org, me_seat = s["w"], s["org"], s["my_seat"]
    d = dict(doc_p=await _doc(w, org, s["p"]), doc_q=await _doc(w, org, s["q"]), doc_r=await _doc(w, org, s["r"]))
    room_p, room_q, room_n = await _room(w, org, s["p"], [me_seat]), await _room(w, org, s["q"], [me_seat]), await _room(w, org, None, [me_seat])
    d.update(line_p=await _line(w, room_p, me_seat, "see the story"), line_q=await _line(w, room_q, me_seat, "see the story"), line_n=await _line(w, room_n, me_seat, "see the story"),
             room_p=room_p, room_q=room_q, room_n=room_n)
    for k in ("doc_p", "doc_q", "doc_r"):
        await _ref(w, org, "doc", d[k], "story", s["sp"])
    await _ref(w, org, "story", s["sq"], "story", s["sp"], source_field="body")
    for k in ("line_p", "line_q", "line_n"):
        await _ref(w, org, "chat_message", d[k], "story", s["sp"])
    return d


async def _world_of_links_targets(s):
    w, org, me_seat = s["w"], s["org"], s["my_seat"]
    d = dict(doc_p=await _doc(w, org, s["p"]), doc_q=await _doc(w, org, s["q"]), doc_r=await _doc(w, org, s["r"]))
    room_p, room_q, room_n = await _room(w, org, s["p"], [me_seat]), await _room(w, org, s["q"], [me_seat]), await _room(w, org, None, [me_seat])
    d.update(line_p=await _line(w, room_p, me_seat, "evidence"), line_q=await _line(w, room_q, me_seat, "evidence"), line_n=await _line(w, room_n, me_seat, "evidence"))
    rooms = dict(line_p=room_p, line_q=room_q, line_n=room_n)
    rooms_p_room = room_p
    for k in ("doc_p", "doc_q", "doc_r"):
        await _ref(w, org, "story", s["sp"], "doc", d[k])
    await _ref(w, org, "story", s["sp"], "story", s["sq"])
    for k, room in rooms.items():
        await _ref(w, org, "story", s["sp"], "chat_message", d[k], form="proof", proof_payload={"conversation_id": str(room)})
    # a line of a room of Q that the reference CLAIMS (in its own payload) to be in a room of P: the payload is the writer's word, the message's real room is what counts
    d["line_x"] = await _line(w, room_q, me_seat, "evidence in Q, claimed in P")
    await _ref(w, org, "story", s["sp"], "chat_message", d["line_x"], form="proof", proof_payload={"conversation_id": str(rooms_p_room)})
    d["story_q"] = s["sq"]
    return d


def _sources(r):
    assert r.status_code == 200, (r.status_code, r.text[:300])
    return {x["source_id"] for x in r.json()["data"]}


def _targets(r):
    assert r.status_code == 200, (r.status_code, r.text[:300])
    return {x["target_id"] for x in r.json()["data"]}


async def test_01_backlinks_of_a_project_binding_are_the_sources_of_that_project_only():
    s = await _scene(); w = s["w"]
    try:
        d = await _world_of_links(s)
        got = _sources(await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/backlinks"))
        assert got == {str(d["doc_p"]), str(d["line_p"])}, got           # docs of Q / R, the story of Q, the lines of a room of Q and of a room with no project: not here
        assert _sources(await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/backlinks?source_type=doc")) == {str(d["doc_p"])}
        assert _sources(await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/backlinks?limit=1")) <= {str(d["doc_p"]), str(d["line_p"])}
        # the person's OWN session still sees all they may read
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.get(f"/api/v2/stories/{s['sp']}/backlinks", headers={"Authorization": f"Bearer {human}"})
        assert {str(d["doc_p"]), str(d["doc_q"]), str(d["line_p"]), str(d["line_q"]), str(s["sq"])} <= _sources(r) and str(d["doc_r"]) not in _sources(r)
    finally:
        await _close(s["engine"], w)


async def test_02_backlinks_of_a_whole_organization_binding_are_what_the_person_may_read():
    s = await _scene(bound_project=False); w = s["w"]
    try:
        d = await _world_of_links(s)
        got = _sources(await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/backlinks"))
        assert {str(d["doc_p"]), str(d["doc_q"]), str(d["line_p"]), str(d["line_q"]), str(s["sq"])} <= got and str(d["doc_r"]) not in got, got
    finally:
        await _close(s["engine"], w)


async def test_03_references_of_a_project_binding_are_the_targets_of_that_project_only():
    s = await _scene(); w = s["w"]
    try:
        d = await _world_of_links_targets(s)
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/references")
        assert _targets(r) == {str(d["doc_p"]), str(d["line_p"])}, _targets(r)        # docs of Q / R, the story of Q, lines of a room of Q or of no project, a line of Q claimed to be in P: not here
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.get(f"/api/v2/stories/{s['sp']}/references", headers={"Authorization": f"Bearer {human}"})
        assert {str(d["doc_p"]), str(d["doc_q"]), str(d["line_p"]), str(d["line_q"]), str(s["sq"])} <= _targets(r) and str(d["doc_r"]) not in _targets(r)
    finally:
        await _close(s["engine"], w)


async def test_04_references_of_a_whole_organization_binding_are_what_the_person_may_read():
    s = await _scene(bound_project=False); w = s["w"]
    try:
        d = await _world_of_links_targets(s)
        got = _targets(await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/references"))
        assert {str(d["doc_p"]), str(d["doc_q"]), str(d["line_p"]), str(d["line_q"]), str(s["sq"])} <= got and str(d["doc_r"]) not in got, got
    finally:
        await _close(s["engine"], w)


async def test_05_the_story_itself_must_be_a_live_story_of_the_binding_and_the_headers_are_the_bindings():
    s = await _scene(); w = s["w"]
    try:
        gone = await _story(w, s["org"], s["p"])
        await w.sql("UPDATE stories SET deleted_at = now() WHERE id = :i", i=gone)
        for line in ("backlinks", "references"):
            for sid in (s["sq"], s["sr"], s["foreign"], gone, uuid.uuid4()):
                r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{sid}/{line}")
                assert r.status_code == 404, (line, sid, r.status_code, r.text[:160])
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/{line}", headers={"X-Org-Id": str(s["other_org"])})
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), line
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/{line}", headers={"X-Project-Id": str(s["q"])})
            assert r.status_code == 200, (line, r.status_code)        # a header does not widen it: still P's things
        r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/references?direction=incoming")
        assert r.status_code == 400
    finally:
        await _close(s["engine"], w)


async def test_06_after_the_line_ends_the_same_401_and_the_neighbours_still_refuse():
    s = await _scene(); w = s["w"]
    try:
        for path in (f"/api/v2/stories/{s['sp']}/reference-candidates", f"/api/v2/stories/{s['sp']}/rejected-relations"):
            r = await _call(w, s["tok"], "GET", path)
            assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed"), path
        r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{s['sp']}/references", json={"target_type": "chat_message", "target_id": str(uuid.uuid4()), "form": "proof", "proof_payload": {}})
        assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed")
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=s["b"][0])
        for line in ("backlinks", "references"):
            r = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/{line}")
            assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), line
    finally:
        await _close(s["engine"], w)
