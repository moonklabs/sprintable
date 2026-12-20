"""story 5216 (piece B2) — the story WRITE lines for a gateway session, judged by the SERVER (real PG): create · patch · status · comment.

A gateway session bound to project P writes P's stories only: a create names its project (`project_id` is REQUIRED — the server never fills «the caller's default»), that project is the bound one; the body carries only the
fields the allow table lists (the others are refused, not dropped); a story of another project / organization / a deleted one is «no story»; a comment mentions only people of the story's project. A whole-organization
binding writes where the person may (their own project access runs). Every write is committed only while its line is still there (S5), and the neighbours (delete · bulk · references · …) still refuse."""
from __future__ import annotations

import uuid

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_conversation_lines_realdb import _seat, _story
from tests.test_5216_gateway_me_story_realdb import _call, _scene

pytestmark = pytestmark


def _say(r):
    """(status, the app's error word or the raw detail head) — never raises on a framework 422"""
    try:
        return r.status_code, _word(r)
    except Exception:  # noqa: BLE001
        return r.status_code, r.text[:120]


async def _count(w, project_id) -> int:
    return (await w.sql("SELECT count(*) FROM stories WHERE project_id = :p AND deleted_at IS NULL", p=project_id)).scalar_one()


async def _row(w, story_id):
    return (await w.sql("SELECT title, description, acceptance_criteria, priority, story_points, status, sprint_id, assignee_id, epic_id FROM stories WHERE id = :i", i=story_id)).one()


def _body(s, **extra):
    return {"project_id": str(s["p"]), "org_id": str(s["org"]), "title": "made on the second computer", **extra}


# ── create ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_create_makes_a_story_of_the_bound_project_in_the_backlog():
    s = await _scene(); w = s["w"]
    try:
        before = await _count(w, s["p"])
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, description="d", acceptance_criteria="ac", priority="high", story_points=3))
        assert r.status_code == 201, r.text[:300]
        made = r.json()
        assert made["project_id"] == str(s["p"]) and made["status"] == "backlog" and made["title"] == "made on the second computer", made
        assert await _count(w, s["p"]) == before + 1
        row = await _row(w, made["id"])
        assert (row.description, row.acceptance_criteria, row.priority, row.story_points, row.sprint_id, row.assignee_id) == ("d", "ac", "high", 3, None, None)
    finally:
        await _close(s["engine"], w)


async def test_02_create_without_a_project_is_refused_never_filled_in_with_the_bound_or_a_default_one():
    s = await _scene(); w = s["w"]
    try:
        before = await _count(w, s["p"])
        body = _body(s); del body["project_id"]
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=body)
        assert r.status_code == 422, (r.status_code, r.text[:200])
        body = _body(s); del body["org_id"]
        assert (await _call(w, s["tok"], "POST", "/api/v2/stories", json=body)).status_code == 422
        assert await _count(w, s["p"]) == before
        # a whole-organization binding has no project to fill either
        wide = _token(s["me"], await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None))
        body = _body(s); del body["project_id"]
        assert (await _call(w, wide, "POST", "/api/v2/stories", json=body)).status_code == 422
    finally:
        await _close(s["engine"], w)


async def test_03_create_in_another_project_or_organization_is_refused_for_a_project_binding():
    s = await _scene(); w = s["w"]
    try:
        before = (await _count(w, s["p"]), await _count(w, s["q"]))
        for project, org in ((s["q"], s["org"]), (s["r"], s["org"]), (s["p"], s["other_org"])):
            r = await _call(w, s["tok"], "POST", "/api/v2/stories", json={"project_id": str(project), "org_id": str(org), "title": "x"})
            assert (r.status_code, _word(r)) == (403, "scope_forbidden") or r.status_code == 403, (project, org, r.status_code, r.text[:200])
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s), headers={"X-Org-Id": str(s["other_org"])})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        assert (await _count(w, s["p"]), await _count(w, s["q"])) == before
    finally:
        await _close(s["engine"], w)


async def test_04_create_refuses_every_field_the_allow_table_does_not_list_and_makes_nothing():
    s = await _scene(); w = s["w"]
    try:
        before = await _count(w, s["p"])
        for field, value in (("sprint_id", str(uuid.uuid4())), ("assignee_id", str(s["my_seat"])), ("assignee_ids", [str(s["my_seat"])]), ("status", "in-progress"), ("meeting_id", str(uuid.uuid4())),
                             ("success_hypothesis", "h"), ("metric_definition", {"metric": "m", "source": "manual", "target": 1, "direction": "up"}), ("measure_after", "2030-01-01T00:00:00Z"), ("human_owner_member_id", str(s["my_seat"])),
                             ("declared_scope_paths", ["a/**"]), ("position", 1), ("attachments", []), ("origin_type", "doc"), ("origin_id", str(uuid.uuid4())), ("a_key_nobody_knows", 1)):
            r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, **{field: value}))
            assert _say(r) == (403, "scope_forbidden"), (field, _say(r))
        assert await _count(w, s["p"]) == before
    finally:
        await _close(s["engine"], w)


async def test_05_create_by_a_whole_organization_binding_runs_the_persons_own_project_access():
    s = await _scene(bound_project=False); w = s["w"]
    try:
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s))
        assert r.status_code == 201 and r.json()["project_id"] == str(s["p"]), r.text[:300]
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json={"project_id": str(s["r"]), "org_id": str(s["org"]), "title": "x"})    # a project the person has no grant on
        assert r.status_code == 403, (r.status_code, r.text[:200])
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json={"project_id": str(s["p"]), "org_id": str(s["other_org"]), "title": "x"})
        assert r.status_code == 403
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, status="done"))
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")                                 # the field list is the same for a whole-organization binding
    finally:
        await _close(s["engine"], w)


async def test_06_the_persons_own_session_creates_as_before_with_the_fields_the_gateway_refuses():
    s = await _scene(); w = s["w"]
    try:
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        human = (await w.tokens(email))["access_token"]
        r = await w.client.post("/api/v2/stories", headers={"Authorization": f"Bearer {human}"}, json=_body(s, status="in-progress", position=1))
        assert r.status_code == 201 and r.json()["status"] == "in-progress", r.text[:300]
    finally:
        await _close(s["engine"], w)


# ── patch ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_07_patch_changes_the_listed_fields_of_a_story_of_the_binding():
    s = await _scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "new title", "description": "dd", "acceptance_criteria": "aa", "priority": "low", "story_points": 5})
        assert r.status_code == 200, r.text[:300]
        row = await _row(w, s["sp"])
        assert (row.title, row.description, row.acceptance_criteria, row.priority, row.story_points) == ("new title", "dd", "aa", "low", 5)
        stale = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "again", "expected_updated_at": "2000-01-01T00:00:00Z"})
        assert stale.status_code == 409, stale.text[:200]                     # the optimistic-concurrency field is allowed and works as for a person
        assert (await _row(w, s["sp"])).title == "new title"                   # and the refused edit changed nothing
    finally:
        await _close(s["engine"], w)


async def test_08_patch_refuses_every_field_the_allow_table_does_not_list_and_changes_nothing():
    s = await _scene(); w = s["w"]
    try:
        before = tuple(await _row(w, s["sp"]))
        for field, value in (("status", "done"), ("attachments", []), ("epic_id", str(uuid.uuid4())), ("sprint_id", str(uuid.uuid4())), ("assignee_id", str(s["my_seat"])), ("assignee_ids", []),
                             ("success_hypothesis", "h"), ("metric_definition", {"metric": "m", "source": "manual", "target": 1, "direction": "up"}), ("measure_after", "2030-01-01T00:00:00Z"), ("force_overwrite", True),
                             ("description_append", "x"), ("acceptance_criteria_append", "x"), ("restore_description", True), ("is_excluded", True), ("allow_shrink", True),
                             ("human_owner_member_id", str(s["my_seat"])), ("declared_scope_paths", ["a/**"]), ("meeting_id", str(uuid.uuid4())), ("a_key_nobody_knows", 1)):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "changed", field: value})
            assert _say(r) == (403, "scope_forbidden"), (field, _say(r))
        assert tuple(await _row(w, s["sp"])) == before
    finally:
        await _close(s["engine"], w)


async def test_09_patch_of_another_projects_story_or_a_deleted_one_is_no_story_and_headers_do_not_widen():
    s = await _scene(); w = s["w"]
    try:
        gone = await _story(w, s["org"], s["p"])
        await w.sql("UPDATE stories SET deleted_at = now() WHERE id = :i", i=gone)
        before_q = tuple(await _row(w, s["sq"]))
        for sid in (s["sq"], s["sr"], s["foreign"], gone, uuid.uuid4()):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{sid}", json={"title": "x"})
            assert r.status_code == 404, (sid, r.status_code, r.text[:160])
        assert tuple(await _row(w, s["sq"])) == before_q
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "x"}, headers={"X-Org-Id": str(s["other_org"])})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}?project_id={s['q']}", json={"title": "x"})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
    finally:
        await _close(s["engine"], w)


# ── position (the board's «move inside the same column»: the 5153 request) ───────────────────────────────────────────────────────────────────

async def _position(w, story_id):
    return (await w.sql("SELECT position FROM stories WHERE id = :i", i=story_id)).scalar_one()


async def test_09b_position_moves_one_story_of_the_binding_and_nothing_next_to_it():
    s = await _scene(); w = s["w"]
    try:
        neighbour = await _story(w, s["org"], s["p"])
        await w.sql("UPDATE stories SET position = 10 WHERE id = :i", i=s["sp"])
        await w.sql("UPDATE stories SET position = 20 WHERE id = :i", i=neighbour)
        before_row, before_neighbour = tuple(await _row(w, s["sp"])), tuple(await _row(w, neighbour))
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"position": 25})
        assert r.status_code == 200, r.text[:300]
        assert await _position(w, s["sp"]) == 25
        assert await _position(w, neighbour) == 20                                              # the neighbour's line is untouched
        assert tuple(await _row(w, s["sp"])) == before_row and tuple(await _row(w, neighbour)) == before_neighbour
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"position": 5, "title": "moved"})   # with a listed field in the same body
        assert r.status_code == 200 and await _position(w, s["sp"]) == 5, r.text[:300]
    finally:
        await _close(s["engine"], w)


async def test_09c_position_of_another_projects_deleted_or_missing_story_is_no_story_and_changes_nothing():
    s = await _scene(); w = s["w"]
    try:
        gone = await _story(w, s["org"], s["p"])
        await w.sql("UPDATE stories SET deleted_at = now() WHERE id = :i", i=gone)
        for sid in (s["sq"], s["sr"], s["foreign"], gone):
            await w.sql("UPDATE stories SET position = 10 WHERE id = :i", i=sid)
        for sid in (s["sq"], s["sr"], s["foreign"], gone, uuid.uuid4()):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{sid}", json={"position": 99})
            assert r.status_code == 404, (sid, r.status_code, r.text[:160])
        for sid in (s["sq"], s["sr"], s["foreign"], gone):
            assert await _position(w, sid) == 10, sid
    finally:
        await _close(s["engine"], w)


# ── status ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_10_status_moves_a_story_of_the_binding_and_only_that():
    s = await _scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}/status", json={"status": "in-progress"})
        assert r.status_code == 200 and (await _row(w, s["sp"])).status == "in-progress", r.text[:300]
        before = (await _row(w, s["sq"])).status
        for sid in (s["sq"], s["sr"], s["foreign"], uuid.uuid4()):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{sid}/status", json={"status": "in-progress"})
            assert r.status_code == 404, (sid, r.status_code, r.text[:160])
        assert (await _row(w, s["sq"])).status == before
        for extra in ({"assignee_id": str(s["my_seat"])}, {"a_key_nobody_knows": 1}):
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}/status", json={"status": "in-review", **extra})
            assert _say(r) == (403, "scope_forbidden"), (extra, _say(r))                 # a stray key is refused, never dropped
        assert (await _row(w, s["sp"])).status == "in-progress" and (await _row(w, s["sp"])).assignee_id is None
        for raw in ("[]", '"x"', "null"):
            r = await w.client.request("PATCH", f"/api/v2/stories/{s['sp']}/status", headers={"Authorization": f"Bearer {s['tok']}", **GOOD, "content-type": "application/json"}, content=raw)
            assert r.status_code in (403, 422), (raw, r.status_code)
    finally:
        await _close(s["engine"], w)


# ── comment ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_11_a_comment_on_a_story_of_the_binding_is_written_by_the_person_and_mentions_stay_in_the_project():
    s = await _scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{s['sp']}/comments", json={"content": "from the second computer", "mentioned_ids": [str(s["my_seat"])]})
        assert r.status_code == 201, r.text[:300]
        assert r.json()["created_by"] == str(s["my_seat"]) and r.json()["story_id"] == str(s["sp"]), r.json()
        got = await _call(w, s["tok"], "GET", f"/api/v2/stories/{s['sp']}/comments")
        assert [x["content"] for x in got.json()["data"]] == ["from the second computer"]
        outsider = await _seat(w, s["org"], await w.add_member(s["org"], role="member", name="Outsider"))       # an organization member with no seat in P
        r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{s['sp']}/comments", json={"content": "hello", "mentioned_ids": [str(outsider)]})
        assert (r.status_code, _word(r)) == (403, "scope_forbidden"), r.text[:200]
        n = (await w.sql("SELECT count(*) FROM story_comments WHERE story_id = :s", s=s["sp"])).scalar_one()
        assert n == 1
        # an organization owner holds every project of it without a grant row: they may be mentioned (the project-access rule, not one table)
        owner_seat = (await w.sql("SELECT id FROM org_members WHERE org_id = :o AND role = 'owner' AND deleted_at IS NULL ORDER BY created_at LIMIT 1", o=s["org"])).scalar_one()
        r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{s['sp']}/comments", json={"content": "to the owner", "mentioned_ids": [str(owner_seat)]})
        assert r.status_code == 201, r.text[:200]
        # a key outside the two the allow table lists is refused, and nothing is written
        before = (await w.sql("SELECT count(*) FROM story_comments WHERE story_id = :s", s=s["sp"])).scalar_one()
        r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{s['sp']}/comments", json={"content": "x", "description_append": "no"})
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        assert (await w.sql("SELECT count(*) FROM story_comments WHERE story_id = :s", s=s["sp"])).scalar_one() == before
        # the key check comes first: a stray key is the same 403 whatever the story id names
        r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{uuid.uuid4()}/comments", json={"content": "x", "description_append": "no"})
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        for sid in (s["sq"], s["sr"], s["foreign"], uuid.uuid4()):
            r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{sid}/comments", json={"content": "x"})
            assert r.status_code == 404, (sid, r.status_code)
    finally:
        await _close(s["engine"], w)


# ── the line, the neighbours, the person ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_12_after_the_line_ends_no_write_goes_through():
    s = await _scene(); w = s["w"]
    try:
        before, row = await _count(w, s["p"]), tuple(await _row(w, s["sp"]))
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), generation = generation + 1 WHERE id = :i", i=s["b"][0])
        for method, path, body in (("POST", "/api/v2/stories", _body(s)), ("PATCH", f"/api/v2/stories/{s['sp']}", {"title": "x"}),
                                   ("PATCH", f"/api/v2/stories/{s['sp']}/status", {"status": "done"}), ("POST", f"/api/v2/stories/{s['sp']}/comments", {"content": "x"})):
            r = await _call(w, s["tok"], method, path, json=body)
            assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), (method, path, r.status_code)
        assert await _count(w, s["p"]) == before and tuple(await _row(w, s["sp"])) == row
        assert (await w.sql("SELECT count(*) FROM story_comments WHERE story_id = :s", s=s["sp"])).scalar_one() == 0
    finally:
        await _close(s["engine"], w)


async def test_13_the_neighbours_of_these_lines_still_refuse_a_gateway_session():
    s = await _scene(); w = s["w"]
    try:
        for method, path, body in (("DELETE", f"/api/v2/stories/{s['sp']}", None), ("PATCH", "/api/v2/stories/bulk", []), ("POST", f"/api/v2/stories/{s['sp']}/references", {"target_type": "chat_message", "target_id": str(uuid.uuid4()), "form": "proof", "proof_payload": {}}),
                                   ("POST", f"/api/v2/stories/{s['sp']}/request-verification", {}), ("POST", f"/api/v2/stories/{s['sp']}/reference-candidates", {})):
            r = await _call(w, s["tok"], method, path, json=body)
            assert r.status_code == 403 and _word(r) == "gateway_route_not_allowed", (method, path, r.status_code, r.text[:160])
    finally:
        await _close(s["engine"], w)


def test_14_the_servers_field_lists_are_the_allow_tables_lists():
    """the daemon refuses by the allow table, the server by `STORY_*_FIELDS`: one list in two places must not drift (a field added to a row without the server, or the other way round, is RED)"""
    import json
    import pathlib

    from app.services.gateway_scope import STORY_CREATE_FIELDS, STORY_PATCH_FIELDS

    rows = {(r["method"], r["path"]): r for r in json.loads((pathlib.Path(__file__).resolve().parents[2] / "contracts" / "wp-gateway-allow-v1.json").read_text())["allow"]}
    create, patch, status, comment = rows[("POST", "/api/stories")], rows[("PATCH", "/api/stories/{id}")], rows[("PATCH", "/api/stories/{id}/status")], rows[("POST", "/api/stories/{id}/comments")]
    assert STORY_CREATE_FIELDS == set(create["body"]["allowed"]) | set(create["body"]["scope_bound"])
    assert STORY_PATCH_FIELDS == set(patch["body"]["allowed"]) | set(patch["body"]["scope_bound"])
    assert set(status["body"]["allowed"]) == {"status"} and set(comment["body"]["allowed"]) == {"content", "mentioned_ids"}


# ── what the text points at (codex round on piece C2 found it here too) ──────────────────────────────────────────────────────────────────────

async def test_15_a_link_in_the_text_to_a_thing_outside_the_binding_is_refused_not_stored():
    """the description / acceptance criteria become references (`_reconcile_story_references_and_candidates`): a story of P pointing at a story of Q would write a reference row outside the binding"""
    s = await _scene(); w = s["w"]
    try:
        link_q, link_p = f"[Q](entity:story:{s['sq']})", f"[P](entity:story:{s['sp']})"
        before = await _count(w, s["p"])
        for field in ("description", "acceptance_criteria"):
            r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, **{field: f"see {link_q}"}))
            assert _say(r) == (403, "scope_forbidden"), (field, _say(r))
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={field: f"see {link_q}"})
            assert _say(r) == (403, "scope_forbidden"), (field, _say(r))
        assert await _count(w, s["p"]) == before
        assert (await w.sql("SELECT count(*) FROM entity_references WHERE target_id = :t", t=s["sq"])).scalar_one() == 0
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, description=f"see {link_p}"))          # a link inside the binding is an ordinary link
        assert r.status_code == 201, r.text[:200]
    finally:
        await _close(s["engine"], w)


async def test_15b_a_bare_number_never_reaches_another_projects_story():
    """codex round 3 asked for the bare `#number` to be scope-checked: it is resolved inside the WRITTEN story's own project (`resolve_bare_number_story_refs(project_id=story.project_id)`), so another project's story can not be reached by number — pinned here. (A deleted story of the SAME project is the person's path too: card 5219.)"""
    from tests.test_5216_gateway_me_story_realdb import _story

    s = await _scene(); w = s["w"]
    try:
        sq2 = await _story(w, s["org"], s["q"])
        await w.sql("UPDATE stories SET story_number = 5 WHERE id = :i", i=s["sp"])                 # the scene's stories carry no number: give them one
        await w.sql("UPDATE stories SET story_number = 777 WHERE id = :i", i=sq2)                   # a number the bound project does not have
        assert (await w.sql("SELECT count(*) FROM stories WHERE project_id = :p AND story_number = 777", p=s["p"])).scalar_one() == 0
        for field in ("description", "acceptance_criteria"):
            r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, **{field: "see #777 here"}))
            assert r.status_code == 201, (field, r.text[:200])
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={field: "see #777 again"})
            assert r.status_code == 200, (field, r.text[:200])
        assert (await w.sql("SELECT count(*) FROM entity_references WHERE target_id = :t", t=sq2)).scalar_one() == 0
        # the path itself runs: a number of the bound project's own story IS stored
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, description="see #5 here"))
        assert r.status_code == 201, r.text[:200]
        assert (await w.sql("SELECT count(*) FROM entity_references WHERE target_id = :t", t=s["sp"])).scalar_one() >= 1
    finally:
        await _close(s["engine"], w)


async def test_16_a_key_sent_twice_is_refused_what_was_checked_is_what_is_applied():
    s = await _scene(); w = s["w"]
    try:
        hdr = {"Authorization": f"Bearer {s['tok']}", **GOOD, "content-type": "application/json"}
        r = await w.client.request("PATCH", f"/api/v2/stories/{s['sp']}", headers=hdr, content='{"title": "safe", "title": "overwritten"}')
        assert _say(r) == (403, "scope_forbidden"), _say(r)
        assert (await _row(w, s["sp"])).title == "a story"
    finally:
        await _close(s["engine"], w)


async def test_17_create_with_an_epic_of_another_project_is_no_epic_and_makes_nothing():
    """`epic_id` is a field of the create line: the server's own link check (`_assert_story_link_targets_in_project`) holds it to the story's project for a gateway session as for anyone — an epic of another project of the
    organization, or one that does not exist, is a 404 and nothing is made; the bound project's own epic is linked"""
    from app.models.pm import Goal

    s = await _scene(); w = s["w"]
    try:
        mine, theirs = uuid.uuid4(), uuid.uuid4()
        async with w.Session() as db:
            db.add(Goal(id=mine, org_id=s["org"], project_id=s["p"], title="an epic of P"))
            db.add(Goal(id=theirs, org_id=s["org"], project_id=s["q"], title="an epic of Q"))
            await db.commit()
        before = await _count(w, s["p"])
        for epic in (theirs, uuid.uuid4()):
            r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, epic_id=str(epic)))
            assert r.status_code == 404, (epic, r.status_code, r.text[:160])
        assert await _count(w, s["p"]) == before
        r = await _call(w, s["tok"], "POST", "/api/v2/stories", json=_body(s, epic_id=str(mine)))
        assert r.status_code == 201, r.text[:200]
        assert (await _row(w, r.json()["id"])).epic_id == mine
    finally:
        await _close(s["engine"], w)


async def test_18_status_and_comment_on_a_deleted_story_are_no_story_and_change_nothing():
    """the «live story» of the status and the comment line: a story that was deleted answers the 404 of no story (the patch line has this in test_09) and nothing is written"""
    s = await _scene(); w = s["w"]
    try:
        gone = await _story(w, s["org"], s["p"])
        await w.sql("UPDATE stories SET deleted_at = now() WHERE id = :i", i=gone)
        before = tuple(await _row(w, gone))
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{gone}/status", json={"status": "in-progress"})
        assert r.status_code == 404, (r.status_code, r.text[:160])
        r = await _call(w, s["tok"], "POST", f"/api/v2/stories/{gone}/comments", json={"content": "x"})
        assert r.status_code == 404, (r.status_code, r.text[:160])
        assert tuple(await _row(w, gone)) == before
        assert (await w.sql("SELECT count(*) FROM story_comments WHERE story_id = :s", s=gone)).scalar_one() == 0
    finally:
        await _close(s["engine"], w)
