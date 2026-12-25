"""story 5228 (AC1) — the chats' unread total for a connected window (a gateway session), judged by the SERVER (real PG).

`GET /api/v2/conversations/unread-count` is the one line this story adds to the allow table (it used to be an excluded route: «an organization-wide sum with no project filter»). The server now
counts, for a gateway session, over the rooms of the binding's organization and — when a project is bound — of that project ONLY; the person's own session is unchanged (every room of the organization).
What is counted is the person's own unread (a room counts only for a participant, never the person's own lines); the answer is `{count}` and nothing else.
Rooms: R1 (the bound project, the person is in it) · R2 (another project) · R3 (no project) · R4 (the bound project, the person is NOT in it)."""
from __future__ import annotations

import uuid

from tests.test_5216_gateway_conversation_lines_realdb import _call, _line, _room, _scene, _seat  # noqa: F401  (helpers + the scene of the conversation lines)
from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures of the session test)
    _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _token, _word, anyio_backend, pytestmark,
)

pytestmark = pytestmark

URL = "/api/v2/conversations/unread-count"


def _count(r) -> int:
    assert r.status_code == 200, r.text[:300]
    body = r.json()
    body = body.get("data", body) if isinstance(body, dict) else body
    assert set(body) == {"count"}, body          # the number and nothing else (no room, no sender, no text)
    return body["count"]


async def _human_count(s) -> int:
    w = s["w"]
    email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
    human = (await w.tokens(email))["access_token"]
    r = await w.client.get(URL, headers={"Authorization": f"Bearer {human}"})
    return _count(r)


async def test_01_a_bound_project_counts_its_own_rooms_only_and_the_persons_own_session_counts_every_room():
    s = await _scene(); w = s["w"]
    try:
        # the scene holds one line from the mate in R1 and one in R2; add one in R3 (no project), one in R4 (the person is not in it), and a line of the person's own in R1
        await _line(w, s["r3"], s["mate_seat"], "in r3")
        await _line(w, s["r4"], s["mate_seat"], "in r4, the person is not there")
        await _line(w, s["r1"], s["my_seat"], "my own line")
        assert _count(await _call(w, s["tok"], "GET", URL)) == 1          # R1 only: R2 · R3 add 0 (outside the bound project) · R4 adds 0 (not the person's room) · the own line adds 0
        assert await _human_count(s) == 3                                  # control: the person's own session is the organization-wide total (R1 · R2 · R3), as before
    finally:
        await _close(s["engine"], w)


async def test_02_a_room_of_another_project_adds_nothing_however_many_lines_it_holds_and_reading_the_bound_room_brings_the_number_down():
    s = await _scene(); w = s["w"]
    try:
        for i in range(5):
            await _line(w, s["r2"], s["mate_seat"], f"r2 line {i}")
            await _line(w, s["r3"], s["mate_seat"], f"r3 line {i}")
        assert _count(await _call(w, s["tok"], "GET", URL)) == 1
        r = await _call(w, s["tok"], "POST", f"/api/v2/conversations/{s['r1']}/read", json={})
        assert r.status_code == 200, r.text[:200]
        assert _count(await _call(w, s["tok"], "GET", URL)) == 0          # the one allowed read mark brings the bound project's number to 0; the other projects' lines still do not show
        await _line(w, s["r1"], s["mate_seat"], "a new line")
        assert _count(await _call(w, s["tok"], "GET", URL)) == 1
    finally:
        await _close(s["engine"], w)


async def test_03_a_whole_organization_binding_counts_the_persons_own_rooms_of_the_organization_and_never_another_organizations():
    s = await _scene(); w = s["w"]
    try:
        whole = _token(s["me"], await _binding(w, org_id=s["org"], user_id=s["me"], project_id=None))
        await _line(w, s["r3"], s["mate_seat"], "in r3")
        await _line(w, s["r4"], s["mate_seat"], "in r4, the person is not there")
        assert _count(await _call(w, whole, "GET", URL)) == 3              # R1 · R2 · R3 (the person's own rooms of the bound organization); R4 is not the person's
        # ANOTHER organization the same person is a member of (a seat of their own there, a room with a line waiting): not counted — a seat belongs to ONE organization, so the other's room is not the person's room here (the `scope_org_id` filter says it a second time; no test can tell the two apart, so it is named as defence in depth)
        from app.models.member import Member
        from app.models.project import OrgMember

        other_owner, _email, other_org = await w.person(org=True)
        mate2 = await w.add_member(other_org, role="member", name="Mate2")
        mate2_seat = await _seat(w, other_org, mate2)
        my_other_seat = uuid.uuid4()
        async with w.Session() as sess:
            sess.add(OrgMember(id=my_other_seat, org_id=other_org, user_id=s["me"], role="member"))
            sess.add(Member(id=my_other_seat, org_id=other_org, type="human", user_id=s["me"], name="Me elsewhere"))
            await sess.commit()
        r5 = await _room(w, other_org, None, [my_other_seat, mate2_seat], title="R5")
        await _line(w, r5, mate2_seat, "waiting in another organization")
        assert _count(await _call(w, whole, "GET", URL)) == 3
    finally:
        await _close(s["engine"], w)


async def test_04_another_organization_or_project_in_a_header_is_refused_and_the_answer_is_the_same_with_the_bound_ones():
    s = await _scene(); w = s["w"]
    try:
        for hdr in ({"X-Org-Id": str(uuid.uuid4())}, {"X-Org-Id": "not-a-uuid"}, {"X-Project-Id": str(s["q"])}):
            r = await _call(w, s["tok"], "GET", URL, headers=hdr)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), hdr
        r = await _call(w, s["tok"], "GET", URL, headers={"X-Org-Id": str(s["org"]), "X-Project-Id": str(s["p"])})
        assert _count(r) == 1
        # no token, no number
        r = await w.client.get(URL)
        assert r.status_code in (401, 403)
    finally:
        await _close(s["engine"], w)
