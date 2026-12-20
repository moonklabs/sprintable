"""story 5220 — `PATCH /api/v2/stories/{id}` records an edit of the title · description · acceptance criteria · priority · story points in the story's own history (`story_activities`)
in the same transaction, for every caller (real PG).

The web used to write the title line with a separate call (`POST /api/v2/stories/{id}/activities`) that no backend route answers, so these edits were never recorded; the backend now writes
them where the edit is made, so a person and a second computer's session leave the same lines. Title · priority · points keep old → new; the two long texts keep only the lengths.
"""
from __future__ import annotations

from tests.test_5216_gateway_doc_reads_realdb import _person
from tests.test_5216_gateway_me_story_realdb import _call, _scene
from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _token, _word, _world, anyio_backend, pytestmark,
)

pytestmark = pytestmark

KINDS = ("title_changed", "description_changed", "acceptance_criteria_changed", "priority_changed", "story_points_changed")


async def _rows(w, story_id, kind=None):
    q = "SELECT activity_type, old_value, new_value, created_by, project_id FROM story_activities WHERE story_id = :i AND activity_type = ANY(:ks) ORDER BY created_at, id"
    rows = (await w.sql(q, i=story_id, ks=list(KINDS if kind is None else (kind,)))).all()
    return rows


async def _story_row(w, story_id):
    return (await w.sql("SELECT title, description, acceptance_criteria, priority, story_points FROM stories WHERE id = :i", i=story_id)).one()


def _by_kind(rows):
    out = {}
    for x in rows:
        out.setdefault(x.activity_type, []).append((x.old_value, x.new_value))
    return out


async def _patch(w, token, sid, body):
    return await w.client.patch(f"/api/v2/stories/{sid}", headers={"Authorization": f"Bearer {token}", **GOOD}, json=body)


async def test_01_a_second_computers_edit_leaves_one_line_per_changed_field():
    s = await _scene(); w = s["w"]
    try:
        old = await _story_row(w, s["sp"])
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "first", "description": "d1", "acceptance_criteria": "ac1", "priority": "high", "story_points": 5})
        assert r.status_code == 200, r.text[:300]
        rows = await _rows(w, s["sp"])
        assert _by_kind(rows) == {
            "title_changed": [(old.title, "first")],
            "description_changed": [(str(len(old.description or "")), "2")],                       # the long texts: lengths only, never the text
            "acceptance_criteria_changed": [(str(len(old.acceptance_criteria or "")), "3")],
            "priority_changed": [(None if old.priority is None else str(old.priority), "high")],
            "story_points_changed": [(None if old.story_points is None else str(old.story_points), "5")],
        }, rows
        assert {x.project_id for x in rows} == {s["p"]} and all(x.created_by is not None for x in rows)
    finally:
        await _close(s["engine"], w)


async def test_02_only_a_real_change_is_recorded():
    s = await _scene(); w = s["w"]
    try:
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "first", "description": "d1", "acceptance_criteria": "ac1", "priority": "high", "story_points": 5})
        assert r.status_code == 200, r.text[:300]
        n = len(await _rows(w, s["sp"]))
        for body in ({"title": "first"}, {"description": "d1"}, {"acceptance_criteria": "ac1"}, {"priority": "high"}, {"story_points": 5}):   # the same value again: no line
            r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json=body)
            assert r.status_code == 200, (body, r.text[:300])
        assert len(await _rows(w, s["sp"])) == n
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "second", "priority": "low"})   # two fields changed: two lines, the others left alone
        assert r.status_code == 200, r.text[:300]
        got = _by_kind(await _rows(w, s["sp"]))
        assert got["title_changed"][-1] == ("first", "second") and got["priority_changed"][-1] == ("high", "low")
        assert len(await _rows(w, s["sp"])) == n + 2
        assert len(got["description_changed"]) == 1 and len(got["story_points_changed"]) == 1
    finally:
        await _close(s["engine"], w)


async def test_03_the_two_long_texts_keep_the_lengths_before_and_after_not_the_text():
    s = await _scene(); w = s["w"]
    try:
        big = "x" * 4000
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"description": big})
        assert r.status_code == 200, r.text[:300]
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"description": big + "y" * 500, "acceptance_criteria": "z" * 300})
        assert r.status_code == 200, r.text[:300]
        got = _by_kind(await _rows(w, s["sp"]))
        assert got["description_changed"][-1] == ("4000", "4500") and got["acceptance_criteria_changed"][-1][1] == "300"
        stored = (await w.sql("SELECT coalesce(sum(length(coalesce(old_value, '')) + length(coalesce(new_value, ''))), 0) FROM story_activities WHERE story_id = :i", i=s["sp"])).scalar_one()
        assert stored < 200, stored                                                                              # nothing near the text itself
    finally:
        await _close(s["engine"], w)


async def test_04_an_edit_that_fails_leaves_no_line():
    """the lines are part of the edit's transaction: a stale `expected_updated_at` (409) writes neither the edit nor the records"""
    s = await _scene(); w = s["w"]
    try:
        before = tuple(await _story_row(w, s["sp"]))
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "never", "priority": "low", "expected_updated_at": "2001-01-01T00:00:00Z"})
        assert r.status_code == 409, r.text[:300]
        assert tuple(await _story_row(w, s["sp"])) == before
        assert await _rows(w, s["sp"]) == []
    finally:
        await _close(s["engine"], w)


async def test_05_a_persons_own_session_leaves_the_same_lines():
    s = await _scene(); w = s["w"]
    try:
        human = await _person(w, s)
        old = await _story_row(w, s["sp"])
        r = await w.client.patch(f"/api/v2/stories/{s['sp']}", headers={"Authorization": f"Bearer {human}"}, json={"title": "by a person", "description": "d", "priority": "low"})
        assert r.status_code == 200, r.text[:300]
        got = _by_kind(await _rows(w, s["sp"]))
        assert got["title_changed"] == [(old.title, "by a person")] and got["description_changed"] == [(str(len(old.description or "")), "1")]
        assert got["priority_changed"] == [(None if old.priority is None else str(old.priority), "low")]
        n = len(await _rows(w, s["sp"]))
        r = await w.client.patch(f"/api/v2/stories/{s['sp']}", headers={"Authorization": f"Bearer {human}"}, json={"title": "by a person", "description": "d", "priority": "low"})   # the same again
        assert r.status_code == 200 and len(await _rows(w, s["sp"])) == n
    finally:
        await _close(s["engine"], w)


async def test_06_a_history_write_that_fails_at_the_database_does_not_cost_the_edit(monkeypatch):
    """codex round: a failed statement aborts the whole transaction — the history write runs in a SAVEPOINT, so the edit still commits (without its line)"""
    from sqlalchemy import text

    import app.routers.stories as stories_router

    async def _broken(member_id, db):
        await db.execute(text("SELECT * FROM a_table_that_does_not_exist"))   # a real database error inside the request's transaction

    s = await _scene(); w = s["w"]
    try:
        monkeypatch.setattr(stories_router, "canonicalize_member_id", _broken)
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"title": "still saved", "priority": "low"})
        assert r.status_code == 200, r.text[:300]
        row = await _story_row(w, s["sp"])
        assert row.title == "still saved" and row.priority == "low"
        assert await _rows(w, s["sp"]) == []                                      # the lines are best effort: none was written
    finally:
        await _close(s["engine"], w)


async def test_07_an_empty_text_where_there_was_none_is_no_line():
    """PO nit on 6378: None -> "" is 0 -> 0 characters — the lengths-only fields compare as text-or-empty, so no «0자 → 0자» line"""
    s = await _scene(); w = s["w"]
    try:
        assert (await _story_row(w, s["sp"])).description in (None, "")
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"description": "", "acceptance_criteria": ""})
        assert r.status_code == 200, r.text[:300]
        assert await _rows(w, s["sp"]) == []
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{s['sp']}", json={"description": "now there is text"})   # a real change still records
        assert r.status_code == 200, r.text[:300]
        assert _by_kind(await _rows(w, s["sp"])) == {"description_changed": [("0", "17")]}
    finally:
        await _close(s["engine"], w)
