"""story 5216 (AC6 · S6) — design tests T23b and T23c, judged by the SERVER (real PG).

T23b — a card answer reaches NO gate: a gateway session answering a card whose message carries an `approval_target` leaves every gate row exactly as it was, before and after the
       work that follows the answer; and every write route under `/api/v2/gates` (read from the app itself, so a route added later is covered) refuses a gateway session. A person's own session answering the
       same kind of card leaves the gates alone too (the baseline is the same).
T23c — a story status change sent through a gateway session is judged by the same rules as the person's own: the «done needs approval» answer is the same code, the story
       ends in the same status, the same approval request is parked — and a done the rule lets through (level `auto`) moves in both, each through the rule.
"""
from __future__ import annotations

import asyncio
import re
import uuid

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_conversation_lines_realdb import _call, _room, _scene as _room_scene, _seat, _story
from tests.test_5216_gateway_me_story_realdb import _scene as _story_scene

pytestmark = pytestmark


async def _person_token(w, user_id):
    email = (await w.sql("SELECT email FROM users WHERE id = :u", u=user_id)).scalar_one()
    return (await w.tokens(email))["access_token"]


async def _gates(w, org_id):
    """every gate row OF THIS ORGANIZATION, whole (the approval authority state): who resolved it, when, with what words. (The database is shared with the other tests of the run, whose
    own gates come and go in other organizations — only this scene's organization is read.)"""
    rows = (await w.sql("SELECT id, org_id, work_item_id, work_item_type, gate_type, status, resolver_id, resolved_at, resolution_note FROM gate WHERE org_id = :o ORDER BY id", o=org_id)).all()
    return [tuple(r) for r in rows]


async def _gate(w, org_id, story_id):
    from app.models.gate import Gate

    gid = uuid.uuid4()
    async with w.Session() as s:
        s.add(Gate(id=gid, org_id=org_id, work_item_id=story_id, work_item_type="story", gate_type="merge", status="pending"))
        await s.commit()
    return gid


async def _approval_card(w, cid, sender_seat, gate_id, story_id):
    """a card of a room whose message carries an `approval_target` (as an approval request card does) and a two-choice block"""
    from app.models.conversation import ConversationMessage

    mid = uuid.uuid4()
    meta = {"blocks": [{"type": "choices", "question": "approve?", "options": [{"value": "approved", "label": "approve"}, {"value": "rejected", "label": "reject"}]}],
            "approval_target": {"gate_id": str(gate_id), "work_item_id": str(story_id), "work_item_type": "story", "decision": None}}
    async with w.Session() as s:
        s.add(ConversationMessage(id=mid, conversation_id=cid, sender_id=sender_seat, content="", mentioned_ids=[], msg_metadata=meta))
        await s.commit()
    return mid


# ── T23b ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_t23b_a_card_answer_leaves_every_gate_as_it_was_before_and_after_the_work_that_follows():
    s = await _room_scene(); w = s["w"]
    try:
        story = await _story(w, s["org"], s["p"])
        gate = await _gate(w, s["org"], story)
        card = await _approval_card(w, s["r1"], s["mate_seat"], gate, story)
        before = await _gates(w, s["org"])
        assert [(g[0], g[5]) for g in before] == [(gate, "pending")], before          # this scene's one gate, pending
        _, _, other_org = await w.person(org=True)
        await _gate(w, other_org, uuid.uuid4())                                 # another organization's gate appears meanwhile: it is not this scene's state
        r = await _call(w, s["tok"], "POST", f"/api/v2/conversations/{s['r1']}/messages/{card}/blocks/0/answer", json={"value": "approved"})
        assert r.status_code == 200, r.text[:300]                              # the answer is taken (it is an ordinary choice)…
        assert await _gates(w, s["org"]) == before                                       # …and the gate is exactly as it was
        await asyncio.sleep(1.5)                                               # the work that follows the answer (the line to the agent, the live frames) has run
        assert await _gates(w, s["org"]) == before
        # the same card answered by the PERSON's own session: the baseline is the same — no gate moves
        card2 = await _approval_card(w, s["r1"], s["mate_seat"], gate, story)
        human = await _person_token(w, s["me"])
        r = await w.client.post(f"/api/v2/conversations/{s['r1']}/messages/{card2}/blocks/0/answer", headers={"Authorization": f"Bearer {human}"}, json={"value": "approved"})
        assert r.status_code == 200, r.text[:300]
        await asyncio.sleep(1.0)
        assert await _gates(w, s["org"]) == before
    finally:
        await _close(s["engine"], w)


async def test_02_t23b_every_route_that_changes_a_gate_is_refused_to_a_gateway_session():
    s = await _room_scene(); w = s["w"]
    try:
        story = await _story(w, s["org"], s["p"])
        gate = await _gate(w, s["org"], story)
        before = await _gates(w, s["org"])
        # the routes are read from the app itself, so a gate route added later is covered without anyone remembering this test
        routes = sorted({(m, r.path) for r in w.app.routes if getattr(r, "path", "").startswith("/api/v2/gates") for m in (getattr(r, "methods", None) or ()) if m in {"POST", "PUT", "PATCH", "DELETE"}})
        assert len(routes) >= 15, routes                                       # the list is not empty by accident (decisions, transition, delegate, toss, withdraw, void, hold, override, undo, discuss …)
        assert any(p.endswith("/decision") for _, p in routes) and any(p.endswith("/override") for _, p in routes), routes
        for method, template in routes:
            path = template
            for name in set(re.findall(r"\{([^}:]+)(?::[^}]*)?\}", template)):
                path = re.sub(r"\{" + re.escape(name) + r"(?::[^}]*)?\}", str(gate) if name in ("gate_id", "id") else str(uuid.uuid4()), path)
            r = await _call(w, s["tok"], method, path, json={})
            assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed"), (method, template, r.status_code, r.text[:160])
        assert await _gates(w, s["org"]) == before
    finally:
        await _close(s["engine"], w)


# ── T23c ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def _answer(r):
    try:
        body = r.json()
    except Exception:  # noqa: BLE001
        body = {}
    detail = body.get("detail") if isinstance(body, dict) else None
    return (r.status_code, detail.get("code") if isinstance(detail, dict) else None, detail.get("decision") if isinstance(detail, dict) else None)


async def _status(w, story_id):
    return (await w.sql("SELECT status FROM stories WHERE id = :i", i=story_id)).scalar_one()


async def _hitl_rows_of(w, story_id):
    return (await w.sql("SELECT request_type, status FROM agent_hitl_requests WHERE metadata->>'work_item_id' = :i ORDER BY request_type, status", i=str(story_id))).all()


async def test_03_t23c_in_review_to_done_without_approval_is_the_same_answer_through_a_gateway_session_as_from_the_person(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "gate_config_enforce_enabled", True)       # the «done needs an approval» rule (the default level of a done is `ask`)
    monkeypatch.setattr(settings, "gate_config_enforce_org_allowlist", "")
    s = await _story_scene(); w = s["w"]
    try:
        direct_story, gateway_story = await _story(w, s["org"], s["p"]), await _story(w, s["org"], s["p"])
        for sid in (direct_story, gateway_story):
            await w.sql("UPDATE stories SET status = 'in-review' WHERE id = :i", i=sid)
        human = await _person_token(w, s["me"])
        d = await w.client.patch(f"/api/v2/stories/{direct_story}/status", headers={"Authorization": f"Bearer {human}", **GOOD}, json={"status": "done"})
        g = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{gateway_story}/status", json={"status": "done"})
        assert d.status_code == 409, (d.status_code, d.text[:300])             # the control: the person's own call IS held (so «the same» is not «both pass»)
        assert await _answer(g) == await _answer(d), (d.status_code, d.text[:300], g.status_code, g.text[:300])
        assert await _status(w, gateway_story) == await _status(w, direct_story) == "in-review"
        assert await _hitl_rows_of(w, gateway_story) == await _hitl_rows_of(w, direct_story) != []        # the same request is parked for an approval, none is approved
        assert all(x.status == "pending" for x in await _hitl_rows_of(w, gateway_story))
    finally:
        await _close(s["engine"], w)


async def test_04_t23c_a_done_the_rule_lets_through_moves_the_same_way_in_both_and_both_went_through_the_rule(monkeypatch):
    from app.core.config import settings
    from app.models.hitl import HitlGateConfig

    monkeypatch.setattr(settings, "gate_config_enforce_enabled", True)
    monkeypatch.setattr(settings, "gate_config_enforce_org_allowlist", "")
    s = await _story_scene(); w = s["w"]
    try:
        async with w.Session() as db:                                          # the org's rule for a person's done: auto (no approval needed)
            db.add(HitlGateConfig(org_id=s["org"], project_id=None, work_type="done", actor_type="human", level="auto"))
            await db.commit()
        direct_story, gateway_story = await _story(w, s["org"], s["p"]), await _story(w, s["org"], s["p"])
        for sid in (direct_story, gateway_story):
            await w.sql("UPDATE stories SET status = 'in-review' WHERE id = :i", i=sid)
        human = await _person_token(w, s["me"])
        d = await w.client.patch(f"/api/v2/stories/{direct_story}/status", headers={"Authorization": f"Bearer {human}", **GOOD}, json={"status": "done"})
        g = await _call(w, s["tok"], "PATCH", f"/api/v2/stories/{gateway_story}/status", json={"status": "done"})
        assert (d.status_code, g.status_code) == (200, 200), (d.text[:200], g.text[:200])
        assert await _status(w, gateway_story) == await _status(w, direct_story) == "done"
        assert await _hitl_rows_of(w, gateway_story) == await _hitl_rows_of(w, direct_story) == []
        for sid in (direct_story, gateway_story):                              # the rule WAS consulted for each (so «200» is not «the rule was off»)
            rows = (await w.sql("SELECT resolved_level, outcome FROM hitl_gate_audit WHERE work_item_id = :i", i=sid)).all()
            assert [tuple(r) for r in rows] == [("auto", "auto")], (sid, rows)
    finally:
        await _close(s["engine"], w)
