"""story 5228 (AC7) — the doc WRITE rows of the allow table are switched on (`POST /api/docs` · `PATCH /api/docs/{id}`): what a second computer's editor depends on, judged by the SERVER (real PG).

The route-level judgments (the binding's project only · the allow table's fields only · another project's doc is «no doc» · a link out of the binding is refused · after the line ends nothing is written) are
pinned by test_5216_gateway_doc_writes_realdb.py. This file adds the three things the editor screen is built on:
 · two edits from the same base: the first wins, the second is the server's own 409 `DOC_CONFLICT` with the current `updated_at`, nothing of it is written — and the editor's way out (read the latest, edit again
   from ITS `updated_at`) works through the same line;
 · what a gateway session writes is what the person's own session reads next (the same row — there is no second copy);
 · the two safety switches the editor cannot throw (`force_overwrite` · `allow_shrink`) stay off: a save that would cut a long doc by more than half is the server's 400, and the text stays as it was.
"""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_doc_reads_realdb import _docs_scene, _person
from tests.test_5216_gateway_me_story_realdb import _call
from tests.test_5216_gateway_story_writes_realdb import _say

pytestmark = pytestmark


async def _row(w, doc_id):
    return (await w.sql("SELECT title, content, updated_at FROM docs WHERE id = :i", i=doc_id)).one()


def _instant(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


async def _updated_at(w, s, doc_id) -> str:
    r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{doc_id}")
    assert r.status_code == 200, r.text[:200]
    return r.json()["updated_at"]


def _conflict_of(r) -> dict:
    """the server's 409 body as the screen reads it: `{error:{code, current_updated_at}}` (the handler passes the detail dict through under `error`)"""
    assert r.status_code == 409, (r.status_code, r.text[:300])
    body = r.json()
    return body["error"] if "error" in body else body["detail"]


async def test_01_two_edits_from_the_same_base_the_first_wins_and_the_second_is_a_409_that_writes_nothing():
    s = await _docs_scene(); w = s["w"]
    try:
        base = await _updated_at(w, s, s["dp"])
        first = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "first writer", "expected_updated_at": base})
        assert first.status_code == 200, first.text[:300]
        second = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "second writer", "expected_updated_at": base})
        said = _conflict_of(second)
        assert said["code"] == "DOC_CONFLICT" and said["current_updated_at"], said
        row = await _row(w, s["dp"])
        assert row.content == "first writer"                                         # nothing of the second was written
        assert said["current_updated_at"] == row.updated_at.isoformat()              # the screen adopts exactly this as its next base
    finally:
        await _close(s["engine"], w)


async def test_02_the_way_out_of_a_conflict_works_through_the_line_read_the_latest_then_edit_from_its_updated_at():
    s = await _docs_scene(); w = s["w"]
    try:
        base = await _updated_at(w, s, s["dp"])
        won = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "elsewhere", "expected_updated_at": base})
        assert won.status_code == 200, won.text[:300]
        late = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "mine", "expected_updated_at": base})
        current = _conflict_of(late)["current_updated_at"]
        assert _instant(current) == _instant(won.json()["updated_at"])                 # the 409 names the winner's `updated_at` — the value to edit from
        again = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "mine", "expected_updated_at": current})     # from the value the 409 gave
        assert again.status_code == 200, again.text[:300]
        assert (await _row(w, s["dp"])).title == "mine"
        # the latest the screen would read to show «the newest text» is the same row
        r = await _call(w, s["tok"], "GET", f"/api/v2/docs/{s['dp']}")
        # (the same instant, spelled `…Z` by the read and `…+00:00` by the 409 — the screen compares instants, never the two spellings as text)
        assert _instant(r.json()["updated_at"]) == (await _row(w, s["dp"])).updated_at
    finally:
        await _close(s["engine"], w)


async def test_03_what_a_gateway_session_writes_is_what_the_persons_own_session_reads_next():
    s = await _docs_scene(); w = s["w"]
    try:
        human = await _person(w, s)
        base = await _updated_at(w, s, s["dp"])
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"title": "from the second computer", "content": "line one\nline two", "expected_updated_at": base})
        assert r.status_code == 200, r.text[:300]
        seen = await w.client.get(f"/api/v2/docs/{s['dp']}", headers={"Authorization": f"Bearer {human}"})
        assert seen.status_code == 200, seen.text[:200]
        got = seen.json()
        assert (got["title"], got["content"]) == ("from the second computer", "line one\nline two")
        assert got["updated_at"] != base                                              # the main screen's «changed elsewhere» poll sees a new value
        # a doc made from there is in the person's own list of the project
        made = await _call(w, s["tok"], "POST", "/api/v2/docs", json={"project_id": str(s["p"]), "org_id": str(s["org"]), "title": "made there", "slug": f"c7-{uuid.uuid4().hex[:8]}", "content": "x"})
        assert made.status_code == 201, made.text[:300]
        listed = await w.client.get(f"/api/v2/docs?project_id={s['p']}", headers={"Authorization": f"Bearer {human}"})
        assert made.json()["id"] in {x["id"] for x in listed.json()["data"]}
    finally:
        await _close(s["engine"], w)


async def test_04_a_save_that_cuts_a_long_doc_by_more_than_half_is_the_servers_400_and_the_text_stays():
    s = await _docs_scene(); w = s["w"]
    try:
        long_text = "a long paragraph. " * 40                                          # ~720 chars
        base = await _updated_at(w, s, s["dp"])
        assert (await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": long_text, "expected_updated_at": base})).status_code == 200
        base = await _updated_at(w, s, s["dp"])
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "short", "expected_updated_at": base})
        assert r.status_code == 400, (r.status_code, r.text[:300])
        assert (await _row(w, s["dp"])).content == long_text                          # nothing was written
        # the switch that would allow it is not the second computer's (the allow table refuses the key)
        r = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "short", "allow_shrink": True, "expected_updated_at": base})
        assert _say(r) == (403, "scope_forbidden") and (await _row(w, s["dp"])).content == long_text
    finally:
        await _close(s["engine"], w)


async def test_05_a_whole_organization_binding_edits_where_the_person_may_and_a_project_without_a_grant_is_refused_untouched():
    s = await _docs_scene(bound_project=False); w = s["w"]
    try:
        ok = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dq']}", json={"title": "edited in Q"})
        assert ok.status_code == 200, ok.text[:300]
        before = await _row(w, s["dr"])
        no = await _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dr']}", json={"title": "edited in R"})                 # the person has no grant in R
        assert no.status_code in (403, 404), (no.status_code, no.text[:200])
        after = await _row(w, s["dr"])
        assert (after.title, after.content, after.updated_at) == (before.title, before.content, before.updated_at)
    finally:
        await _close(s["engine"], w)


async def test_06_two_edits_sent_at_the_same_moment_from_the_same_base_exactly_one_is_kept():
    s = await _docs_scene(); w = s["w"]
    try:
        base = await _updated_at(w, s, s["dp"])
        a, b = await asyncio.gather(
            _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "writer A", "expected_updated_at": base}),
            _call(w, s["tok"], "PATCH", f"/api/v2/docs/{s['dp']}", json={"content": "writer B", "expected_updated_at": base}))
        assert sorted((a.status_code, b.status_code)) == [200, 409], (a.status_code, a.text[:200], b.status_code, b.text[:200])
        winner, loser = (a, b) if a.status_code == 200 else (b, a)
        said = _conflict_of(loser)
        assert said["code"] == "DOC_CONFLICT"
        row = await _row(w, s["dp"])
        assert row.content in ("writer A", "writer B")                                # the winner's text, whole — never a mix, never the loser's
        assert _instant(said["current_updated_at"]) == row.updated_at == _instant(winner.json()["updated_at"])
    finally:
        await _close(s["engine"], w)
