"""story 5216 (piece C2) — the DOC write lines for a gateway session, judged by the SERVER (real PG): create · patch · comment.

A gateway session bound to project P writes P's docs only: a create names its project and organization (both REQUIRED — the server never fills «the caller's default»), a project binding may
create in its own project only, a whole-organization binding runs the person's own project access; a body carries only the fields the allow table lists (any other KEY is refused with 403
`scope_forbidden`, never dropped — `is_folder`, `doc_type`, `created_by`, `slug` on a patch, `force_overwrite`, `allow_shrink`, an unknown key …); a doc of another project / another organization / a
deleted one is «no doc» (404). Every write is committed only while its line is still there (S5); the neighbours (delete · share · transition · reorder · assets) stay refused."""
from __future__ import annotations

import uuid

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_doc_reads_realdb import _docs_scene, _person
from tests.test_5216_gateway_me_story_realdb import _call
from tests.test_5216_gateway_story_writes_realdb import _say

pytestmark = pytestmark


async def _count(w, project_id) -> int:
    return (await w.sql("SELECT count(*) FROM docs WHERE project_id = :p AND deleted_at IS NULL", p=project_id)).scalar_one()


async def _row(w, doc_id):
    return (await w.sql("SELECT title, content, icon, tags, content_format, sort_order, parent_id, slug, slug_locked, doc_type FROM docs WHERE id = :i", i=doc_id)).one()


def _body(s, **extra):
    return {"project_id": str(s["p"]), "org_id": str(s["org"]), "title": "made on the second computer", "slug": f"c2-{uuid.uuid4().hex[:8]}", **extra}


# ── create ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_create_makes_a_page_of_the_bound_project_with_the_listed_fields():
    s = await _docs_scene(); w = s["w"]
    try:
        before = await _count(w, s["p"])
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json=_body(s, content="hello", content_format="html", icon="📄", tags=["a", "b"], parent_id=str(s["dp"])))
        assert r.status_code == 201, r.text[:300]
        made = r.json()
        assert made["project_id"] == str(s["p"]) and made["title"] == "made on the second computer" and made["doc_type"] == "page", made
        assert await _count(w, s["p"]) == before + 1
        row = await _row(w, made["id"])
        assert (row.content, row.content_format, row.icon, list(row.tags), row.parent_id, row.doc_type) == ("hello", "html", "📄", ["a", "b"], s["dp"], "page")
        created_by = (await w.sql("SELECT created_by FROM docs WHERE id = :i", i=made["id"])).scalar_one()
        assert created_by is not None                                  # the person's own seat is the author: the body never names one
    finally:
        await _close(s["engine"], w)


async def test_02_create_without_a_project_or_an_organization_is_refused_never_filled_in():
    s = await _docs_scene(); w = s["w"]
    try:
        before = await _count(w, s["p"])
        for drop in ("project_id", "org_id"):
            body = _body(s); del body[drop]
            r = await _call(w, s["tok"], "POST", "/api/v2/docs", json=body)
            assert r.status_code == 422, (drop, r.status_code, r.text[:200])
        assert await _count(w, s["p"]) == before
        s2 = await _docs_scene(bound_project=False)                        # the same for a whole-organization binding: no «default project» is made up
        try:
            body = _body(s2); del body["project_id"]
            r = await _call(s2["w"], s2["tok"], "POST", "/api/v2/docs", json=body)
            assert r.status_code == 422, r.text[:200]
        finally:
            await _close(s2["engine"], s2["w"])
    finally:
        await _close(s["engine"], w)


async def test_03_create_in_another_project_or_organization_is_refused_for_a_project_binding():
    s = await _docs_scene(); w = s["w"]
    try:
        before = (await _count(w, s["p"]), await _count(w, s["q"]), await _count(w, s["r"]))
        for project, org in ((s["q"], s["org"]), (s["r"], s["org"]), (s["fp"], s["other_org"]), (s["p"], s["other_org"])):
            r = await _call(w, s["tok"], "POST", "/api/v2/docs", json={**_body(s), "project_id": str(project), "org_id": str(org)})
            assert r.status_code in (403, 404) and r.status_code != 201, (project, org, r.status_code, r.text[:160])
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json=_body(s), headers={"X-Org-Id": str(s["other_org"])})
        assert r.status_code == 403, r.text[:160]
        assert (await _count(w, s["p"]), await _count(w, s["q"]), await _count(w, s["r"])) == before
    finally:
        await _close(s["engine"], w)


async def test_04_create_refuses_every_field_the_allow_table_does_not_list_and_makes_nothing():
    s = await _docs_scene(); w = s["w"]
    try:
        before = await _count(w, s["p"])
        for extra in ({"is_folder": True}, {"is_folder": False}, {"doc_type": "folder"}, {"sort_order": 3}, {"created_by": str(s["my_seat"])}, {"a_key_nobody_knows": 1}):
            r = await _call(w, s["tok"], "POST", "/api/v2/docs", json=_body(s, **extra))
            assert _say(r) == (403, "scope_forbidden"), (extra, _say(r))                # refused, not dropped
        for raw in ("[]", '"x"', "null"):
            r = await w.client.request("POST", "/api/v2/docs", headers={"Authorization": f"Bearer {s['tok']}", **GOOD, "content-type": "application/json"}, content=raw)
            assert r.status_code in (403, 422), (raw, r.status_code)
        assert await _count(w, s["p"]) == before
    finally:
        await _close(s["engine"], w)


async def test_05_create_under_a_parent_of_another_project_is_refused():
    s = await _docs_scene(); w = s["w"]
    try:
        before = await _count(w, s["p"])
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json=_body(s, parent_id=str(s["dq"])))
        assert r.status_code in (400, 403, 404, 422), (r.status_code, r.text[:200])
        assert await _count(w, s["p"]) == before
    finally:
        await _close(s["engine"], w)


async def test_06_a_whole_organization_binding_creates_where_the_person_may_and_not_where_they_may_not():
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json={**_body(s), "project_id": str(s["q"])})
        assert r.status_code == 201 and r.json()["project_id"] == str(s["q"]), r.text[:200]
        before = await _count(w, s["r"])
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json={**_body(s), "project_id": str(s["r"])})        # the person has no grant in R
        assert r.status_code in (403, 404), (r.status_code, r.text[:200])
        assert await _count(w, s["r"]) == before
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json={**_body(s), "project_id": str(s["fp"]), "org_id": str(s["other_org"])})            # another organization
        assert r.status_code in (403, 404), (r.status_code, r.text[:200])
    finally:
        await _close(s["engine"], w)


async def test_07_the_persons_own_session_creates_as_before_every_field_included():
    s = await _docs_scene(); w = s["w"]
    try:
        human = await _person(w, s)
        r = await w.client.post("/api/v2/docs", headers={"Authorization": f"Bearer {human}"}, json=_body(s, is_folder=True, sort_order=2, doc_type="page"))
        assert r.status_code == 201 and r.json()["doc_type"] == "folder", r.text[:300]
    finally:
        await _close(s["engine"], w)


# ── patch ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_08_patch_changes_the_listed_fields_of_a_live_doc_of_the_binding():
    s = await _docs_scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "new title", "content": "body two", "icon": "✅", "tags": ["x"], "sort_order": 4,
                                                                            "content_format": "html", "parent_id": str(s["dp2"])})
        assert r.status_code == 200, r.text[:300]
        row = await _row(w, s["dp"])
        assert (row.title, row.content, row.icon, list(row.tags), row.sort_order, row.content_format, row.parent_id) == ("new title", "body two", "✅", ["x"], 4, "html", s["dp2"])
        # a stale `expected_updated_at` is the server's own 409, nothing written
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "late", "expected_updated_at": "2020-01-01T00:00:00+00:00"})
        assert r.status_code == 409, r.text[:200]
        assert (await _row(w, s["dp"])).title == "new title"
    finally:
        await _close(s["engine"], w)


async def test_09_patch_refuses_every_field_the_allow_table_does_not_list_and_changes_nothing():
    s = await _docs_scene(); w = s["w"]
    try:
        before = tuple(await _row(w, s["dp"]))
        for extra in ({"slug": "taken-over"}, {"slug_locked": True}, {"doc_type": "folder"}, {"assignee_id": str(s["my_seat"])}, {"force_overwrite": True}, {"allow_shrink": True}, {"a_key_nobody_knows": 1}):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "x", **extra})
            assert _say(r) == (403, "scope_forbidden"), (extra, _say(r))
        assert tuple(await _row(w, s["dp"])) == before
    finally:
        await _close(s["engine"], w)


async def test_10_patch_of_another_projects_doc_or_a_deleted_one_is_no_doc_and_headers_do_not_widen():
    s = await _docs_scene(); w = s["w"]
    try:
        for doc in (s["dq"], s["dr"], s["dforeign"], s["ddel"], uuid.uuid4()):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{doc}", json={"title": "x"})
            assert r.status_code == 404, (doc, r.status_code, r.text[:160])
        assert (await _row(w, s["dq"])).title == "doc Q"
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}?project_id={s['q']}", json={"title": "x"})
        assert r.status_code == 403, r.text[:160]
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "x"}, headers={"X-Org-Id": str(s["other_org"])})
        assert r.status_code == 403, r.text[:160]
        assert (await _row(w, s["dp"])).title == "doc P"
    finally:
        await _close(s["engine"], w)


# ── comment ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_11_a_comment_on_a_live_doc_of_the_binding_is_written_by_the_person():
    s = await _docs_scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "POST", f"/api/v2/docs/{s['dp']}/comments", json={"content": "seen"})
        assert r.status_code == 201, r.text[:300]
        assert (await w.sql("SELECT count(*) FROM doc_comments WHERE doc_id = :d", d=s["dp"])).scalar_one() == 1
        for doc in (s["dq"], s["dr"], s["dforeign"], s["ddel"], uuid.uuid4()):
            r = await _call(w, s["tok"], "POST", f"/api/v2/docs/{doc}/comments", json={"content": "x"})
            assert r.status_code == 404, (doc, r.status_code, r.text[:160])
        r = await _call(w, s["tok"], "POST", f"/api/v2/docs/{s['dp']}/comments", json={"content": "x", "description_append": "no"})      # a key outside `content`: refused
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        r = await _call(w, s["tok"], "POST", f"/api/v2/docs/{uuid.uuid4()}/comments", json={"content": "x", "a_key": 1})                    # … before anything is looked up
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        assert (await w.sql("SELECT count(*) FROM doc_comments WHERE org_id = :o", o=s["org"])).scalar_one() == 1
    finally:
        await _close(s["engine"], w)


# ── what the text points at · a key sent twice ──────────────────────────────────────────────────────────────────────────────────────────────────

async def test_15_a_link_in_the_text_to_a_thing_outside_the_binding_is_refused_not_stored():
    """codex round 1: the content becomes references (`reconcile_doc_mentions`) — a doc of P pointing at a doc of Q would write a reference row into Q's backlinks, outside the binding"""
    s = await _docs_scene(); w = s["w"]
    try:
        link_q, link_p = f"[Q](entity:doc:{s['dq']})", f"[P](entity:doc:{s['dp2']})"
        before = await _count(w, s["p"])
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json=_body(s, content=f"see {link_q}"))
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        assert await _count(w, s["p"]) == before
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": f"see {link_q}"})
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        assert (await _row(w, s["dp"])).content == ""
        assert (await w.sql("SELECT count(*) FROM entity_references WHERE target_id = :t", t=s["dq"])).scalar_one() == 0
        r = await _call(w, s["tok"], "POST", "/api/v2/docs", json=_body(s, content=f"see {link_p}"))            # a link inside the binding is an ordinary link
        assert r.status_code == 201, r.text[:200]
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": f"see {link_p}"})
        assert r.status_code == 200, r.text[:200]
        # the other forms the store reads from a doc's content (HTML wiki link · page embed · HTML entity link): the same refusal, whatever `content_format` says
        for html in (f'<span data-type="wikiLink" data-doc-id="{s["dq"]}">Q</span>', f'<div data-page-embed data-doc-id="{s["dq"]}"></div>', f'<a href="entity:doc:{s["dq"]}">Q</a>',
                     f'<a href="entity:story:{s["sq"]}">Q</a>'):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": html, "content_format": "html"})
            assert _say(r) == (403, "scope_forbidden"), (html, _say(r))
        assert (await w.sql("SELECT count(*) FROM entity_references WHERE target_id IN (:d, :s)", d=s["dq"], s=s["sq"])).scalar_one() == 0
        human = await _person(w, s)                                                                              # the person's own session may link across projects: unchanged
        r = await w.client.post("/api/v2/docs", headers={"Authorization": f"Bearer {human}"}, json=_body(s, content=f"see {link_q}"))
        assert r.status_code == 201, r.text[:200]
    finally:
        await _close(s["engine"], w)


async def test_16_a_key_sent_twice_is_refused_what_was_checked_is_what_is_applied():
    s = await _docs_scene(); w = s["w"]
    try:
        hdr = {"Authorization": f"Bearer {s['tok']}", **GOOD, "content-type": "application/json"}
        r = await w.client.request("PATCH", f"/api/v2/docs/{s['dp']}", headers=hdr, content='{"title": "safe", "title": "overwritten"}')
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        assert (await _row(w, s["dp"])).title == "doc P"
        r = await w.client.request("PATCH", f"/api/v2/docs/{s['dp']}", headers=hdr, content='{"title": "one"}')
        assert r.status_code == 200 and (await _row(w, s["dp"])).title == "one", r.text[:200]
    finally:
        await _close(s["engine"], w)


# ── the line ends · the neighbours · the field lists ───────────────────────────────────────────────────────────────────────────────────────────

async def test_12_after_the_line_ends_no_doc_write_goes_through():
    s = await _docs_scene(); w = s["w"]
    try:
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=s["b"][0])
        before = (await _count(w, s["p"]), (await _row(w, s["dp"])).title)
        for method, path, body in (("POST", "/api/v2/docs", _body(s)), ("PATCH", f"/api/v2/docs/{s['dp']}", {"title": "x"}), ("POST", f"/api/v2/docs/{s['dp']}/comments", {"content": "x"})):
            r = await _call(w, s["tok"], method, path, json=body)
            assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), (method, path, r.status_code)
        assert (await _count(w, s["p"]), (await _row(w, s["dp"])).title) == before
        assert (await w.sql("SELECT count(*) FROM doc_comments WHERE doc_id = :d", d=s["dp"])).scalar_one() == 0
    finally:
        await _close(s["engine"], w)


async def test_13_the_neighbours_of_these_lines_still_refuse_a_gateway_session():
    s = await _docs_scene(); w = s["w"]
    try:
        d = s["dp"]
        for method, path, body in (("DELETE", f"/api/v2/docs/{d}", None), ("POST", f"/api/v2/docs/{d}/share", None), ("POST", f"/api/v2/docs/{d}/share/regenerate", None),
                                   ("POST", f"/api/v2/docs/{d}/transition", {"status": "pending"}), ("POST", "/api/v2/docs/reorder", {}), ("POST", f"/api/v2/docs/{d}/assets", {}),
                                   ("POST", f"/api/v2/docs/{d}/concept-approval", {})):
            r = await _call(w, s["tok"], method, path, json=body)
            assert r.status_code == 403 and _word(r) == "gateway_route_not_allowed", (method, path, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


async def test_14_the_servers_field_lists_are_the_allow_tables():
    """a field added to (or taken from) a doc line in the allow table without the same change in the server's list is RED — the two cannot drift apart"""
    import json
    import pathlib

    from app.services.gateway_scope import DOC_COMMENT_FIELDS, DOC_CREATE_FIELDS, DOC_PATCH_FIELDS

    table = json.loads((pathlib.Path(__file__).resolve().parents[2] / "contracts" / "wp-gateway-allow-v1.json").read_text())
    rows = {(r["method"], r["path"]): r for r in table["allow"]}

    def fields(method, path):
        b = rows[(method, path)]["body"]
        return frozenset(b["allowed"]) | frozenset(b["scope_bound"])

    assert DOC_CREATE_FIELDS == fields("POST", "/api/docs")
    assert DOC_PATCH_FIELDS == fields("PATCH", "/api/docs/{id}")
    assert DOC_COMMENT_FIELDS == fields("POST", "/api/docs/{id}/comments")


# ── story 5228 (AC7 «다른 기기에 바로 보인다»): two connected windows on one doc, and a connected write seen by the person's own session ─────────────────────

async def _second_window(w, s):
    """a SECOND gateway session of the same person and project (another computer / the phone): its own binding, its own token"""
    b2 = await _binding(w, org_id=s["org"], user_id=s["me"], project_id=s["p"])
    return _token(s["me"], b2)


async def test_17_two_windows_with_the_same_base_one_is_saved_and_the_other_gets_the_servers_409_nothing_of_it_written(monkeypatch):
    import asyncio

    from app.repositories.base import BaseRepository

    s = await _docs_scene(); w = s["w"]
    try:
        tok2 = await _second_window(w, s)
        base = (await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}")).json()["updated_at"]
        assert base
        # one after the other: the first is saved, the second (the same base) is the 409 — the server's own code, carrying its own current stamp, which is the stored one
        first = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "window one", "expected_updated_at": base})
        assert first.status_code == 200, first.text[:300]
        second = await _call(w, tok2, "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "window two", "expected_updated_at": base})
        assert second.status_code == 409, second.text[:300]
        assert (await _row(w, s["dp"])).content == "window one"
        stored = (await w.sql("SELECT updated_at FROM docs WHERE id = :i", i=s["dp"])).scalar_one()
        err = second.json()["error"]["message"] if isinstance(second.json().get("error", {}).get("message"), dict) else second.json()["error"]
        assert (err.get("code"), err.get("current_updated_at")) == ("DOC_CONFLICT", stored.isoformat()), second.text[:300]

        # both at the SAME moment from a fresh base. A barrier right before the atomic write holds each request until BOTH have passed the quick pre-check (so neither could have been
        # refused by it): what lets exactly one through is the server's atomic compare-and-set alone
        base2 = (await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}")).json()["updated_at"]
        arrived, gate = [], asyncio.Event()
        original = BaseRepository.update_with_cas

        async def meet(self, *args, **kwargs):
            arrived.append(1)
            if len(arrived) >= 2:
                gate.set()
            await asyncio.wait_for(gate.wait(), timeout=20)
            return await original(self, *args, **kwargs)

        monkeypatch.setattr(BaseRepository, "update_with_cas", meet)
        a, b = await asyncio.gather(
            _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "together one", "expected_updated_at": base2}),
            _call(w, tok2, "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "together two", "expected_updated_at": base2}),
        )
        assert len(arrived) == 2                                   # both reached the atomic write: the race was real, not two requests that happened to queue
        assert sorted((a.status_code, b.status_code)) == [200, 409], (a.status_code, a.text[:200], b.status_code, b.text[:200])
        winner, loser = (("together one", b) if a.status_code == 200 else ("together two", a))
        assert (await _row(w, s["dp"])).content == winner
        assert "DOC_CONFLICT" in loser.text
    finally:
        await _close(s["engine"], w)


async def test_18_what_a_connected_window_writes_is_what_the_persons_own_session_reads_next_with_a_new_stamp():
    s = await _docs_scene(); w = s["w"]
    try:
        human = await _person(w, s)

        async def read(doc):
            r = await w.client.get(f"/api/v2/docs/{doc}", headers={"Authorization": f"Bearer {human}"})
            assert r.status_code == 200, r.text[:200]
            return r.json()

        before = await read(s["dp"])
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "from the second computer", "content": "hello from the window", "expected_updated_at": before["updated_at"]})
        assert r.status_code == 200, r.text[:300]
        after = await read(s["dp"])
        assert (after["title"], after["content"]) == ("from the second computer", "hello from the window")
        from datetime import datetime
        assert datetime.fromisoformat(after["updated_at"]) > datetime.fromisoformat(before["updated_at"])       # the next write of the person's own window starts from THIS (later) stamp
        # a doc CREATED in the window is readable by the person's own session, and shows in the project's list
        made = await _call(w, s["tok"], "POST", "/api/v2/docs", json=_body(s, content="new from the window"))
        assert made.status_code == 201, made.text[:300]
        got = await read(made.json()["id"])
        assert got["content"] == "new from the window" and got["project_id"] == str(s["p"])
        listed = await w.client.get(f"/api/v2/docs?project_id={s['p']}", headers={"Authorization": f"Bearer {human}"})
        assert made.json()["id"] in {x["id"] for x in listed.json()["data"]}
    finally:
        await _close(s["engine"], w)
