"""story 5228 (AC2) — «which agents are there, and are they connected» for a gateway session, judged by the SERVER (real PG).

A second computer's window shows the agents of the person's organization (a list, one agent, and whether it is connected). The server is the one that decides what such a window is told, so these are the lines this file judges:
  list     — the ACTIVE AGENTS of the binding and nothing else: whatever `type` is named (none · `human` · garbage) a person's row never comes out; a binding of one project lists the agents that hold a seat in THAT
             project, a binding of the whole organization the organization's agents (the one with no project among them); never another organization's, never a deleted or a switched-off one
  one      — an agent of the binding opens; a person, an agent without a seat in the bound project, another organization's agent, a deleted and a missing one are the same 404
  cells    — the ten cells of `GATEWAY_AGENT_FIELDS` and no other: no setting (`agent_config`), no webhook, no maker, no computer, no story, no mail of a person — while the person's OWN session still gets the full row (control)
  status   — `verification-status` answers for the same agents under the same binding rule
  the rest — every other line of the `team-members` and `agents` groups (writes · keys · settings · access matrix · connection bundle) still refuses a gateway session (S4a default)."""
from __future__ import annotations

import json
import uuid

import pytest
from sqlalchemy import text

from tests.test_5216_gateway_session_realdb import (  # noqa: F401  (fixtures + helpers of the session test)
    GOOD, _binding, _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _project, _token, _word, _world, anyio_backend, pytestmark,
)
from tests.test_5216_gateway_me_story_realdb import _call, _join
from tests.test_5216_gateway_conversation_lines_realdb import _seat

pytestmark = pytestmark

SECRET_HOOK = "https://hooks.example.test/secret-hook-path"
SECRET_CONFIG = "sk-secret-config-value-0001"


async def _agent(w, org_id, *, project=None, name="Agent", active=True, connected=False, secret=True):
    """an agent of the organization; with `project` a seat in it (an `agent_project_profiles` row — the team_members view line), without one an agent that holds no project; `secret` gives it a config (with a webhook and a key in it) the
    answer must never carry"""
    from app.models.member import AgentProjectProfile, Member

    aid = uuid.uuid4()
    async with w.Session() as s:
        s.add(Member(id=aid, org_id=org_id, type="agent", name=name, is_active=active))
        await s.commit()
        if project is not None:
            s.add(AgentProjectProfile(id=uuid.uuid4(), member_id=aid, project_id=project, agent_role="developer"))
            await s.commit()
    if project is not None and secret:
        await w.sql("UPDATE agent_project_profiles SET agent_config = CAST(:c AS jsonb) WHERE member_id = :m", c=json.dumps({"webhook": SECRET_HOOK, "api_key": SECRET_CONFIG}), m=aid)
    if project is not None and connected:
        await w.sql("UPDATE agent_project_profiles SET first_connected_at = now() WHERE member_id = :m", m=aid)
    return aid


async def _scene(*, bound_project=False, role="member"):
    """a person (granted on P and Q) · a colleague (a person, with a mail) · agents: A1 (seat in P · connected · has secrets) · A2 (seat in Q) · A3 (no project) · A4 (seat in P, switched off) · A5 (seat in P, deleted)
    · and a second organization the person also belongs to, with an agent X of its own"""
    engine, w = await _world()
    owner, _owner_email, org_id = await w.person(org=True)
    me = await w.add_member(org_id, role=role, name="Me")
    colleague = await w.add_member(org_id, role="member", name="Colleague Person")
    colleague_mail = (await w.sql("SELECT email FROM users WHERE id = :u", u=colleague)).scalar_one()
    p, q = await _project(w, org_id, member_user=me), await _project(w, org_id, member_user=me)
    # the two people hold a seat on P (and the person on Q too) the way a team does — a `team_members` view line each — so that the list of a project has PEOPLE in it to leave out
    from app.models.project_access import ProjectAccess

    async with w.Session() as s:
        await s.execute(text("UPDATE project_access SET member_id = org_member_id WHERE project_id IN (:p, :q)"), {"p": p, "q": q})
        s.add(ProjectAccess(project_id=p, org_member_id=await _seat(w, org_id, colleague), member_id=await _seat(w, org_id, colleague), permission="granted", role="member"))
        await s.commit()
    a1 = await _agent(w, org_id, project=p, name="Agent One", connected=True)
    a2 = await _agent(w, org_id, project=q, name="Agent Two")
    a3 = await _agent(w, org_id, project=None, name="Agent Three", secret=False)
    a4 = await _agent(w, org_id, project=p, name="Agent Four", active=False)
    a5 = await _agent(w, org_id, project=p, name="Agent Five")
    await w.sql("UPDATE members SET deleted_at = now() WHERE id = :m", m=a5)
    other_owner, _other_email, other_org = await w.person(org=True)
    await _join(w, other_org, me)
    other_project = await _project(w, other_org, member_user=me)
    x = await _agent(w, other_org, project=other_project, name="Agent Elsewhere")
    b = await _binding(w, org_id=org_id, user_id=me, project_id=(p if bound_project else None))
    return dict(engine=engine, w=w, org=org_id, other_org=other_org, me=me, colleague=colleague, colleague_mail=colleague_mail, p=p, q=q,
                a1=a1, a2=a2, a3=a3, a4=a4, a5=a5, x=x, b=b, tok=_token(me, b), my_seat=await _seat(w, org_id, me), colleague_seat=await _seat(w, org_id, colleague))


def _ids(r) -> list[str]:
    return [x["id"] for x in r.json()]


def _fields():
    from app.routers.team_members import GATEWAY_AGENT_FIELDS

    return set(GATEWAY_AGENT_FIELDS)


async def test_01_a_whole_organization_binding_lists_the_active_agents_of_the_organization_and_no_person_whatever_type_is_named():
    sc = await _scene(); w = sc["w"]
    try:
        want = sorted([str(sc["a1"]), str(sc["a2"]), str(sc["a3"])])          # A4 is switched off, A5 is deleted, X is another organization's
        for query in ("", "?type=agent", "?type=human", "?type=garbage"):
            r = await _call(w, sc["tok"], "GET", "/api/v2/team-members" + query)
            assert r.status_code == 200, (query, r.text[:300])
            assert sorted(_ids(r)) == want, (query, r.text[:500])
            assert {x["type"] for x in r.json()} == {"agent"}, query
            for hidden in (sc["my_seat"], sc["colleague_seat"], sc["a4"], sc["a5"], sc["x"], sc["other_org"]):
                assert str(hidden) not in r.text, (query, hidden)
            assert sc["colleague_mail"] not in r.text and "Colleague Person" not in r.text
    finally:
        await _close(sc["engine"], w)


async def test_02_a_project_binding_lists_the_agents_that_hold_a_seat_in_that_project_and_no_other():
    sc = await _scene(bound_project=True); w = sc["w"]
    try:
        r = await _call(w, sc["tok"], "GET", "/api/v2/team-members?type=agent")
        assert r.status_code == 200, r.text[:300]
        assert _ids(r) == [str(sc["a1"])], r.text[:400]             # A2 has a seat in Q (the person's own project, not the bound one) · A3 holds no project · A4 is off · A5 is deleted
        for hidden in (sc["a2"], sc["a3"], sc["a4"], sc["a5"], sc["x"]):
            assert str(hidden) not in r.text, hidden
    finally:
        await _close(sc["engine"], w)


async def test_03_each_entry_is_the_ten_cells_and_nothing_else_no_setting_no_webhook_no_maker_no_mail_while_the_persons_own_session_gets_the_full_row():
    for bound in (False, True):
        sc = await _scene(bound_project=bound); w = sc["w"]
        try:
            r = await _call(w, sc["tok"], "GET", "/api/v2/team-members")
            assert r.status_code == 200 and r.json(), r.text[:300]
            for x in r.json():
                assert set(x) == _fields(), x
            one = next(x for x in r.json() if x["id"] == str(sc["a1"]))
            assert (one["name"], one["type"], one["agent_role"], one["is_active"], one["verified"]) == ("Agent One", "agent", "developer", True, True), one
            assert one["presence_status"] in ("online", "idle", "offline")
            others = [x for x in r.json() if x["id"] != str(sc["a1"])]
            assert all(x["verified"] is False for x in others), others                       # only the agent that has connected says so
            for secret in (SECRET_HOOK, SECRET_CONFIG, "agent_config", "webhook", "created_by", "device_name", "active_story", "user_id", sc["colleague_mail"]):
                assert secret not in r.text, secret
            d = await _call(w, sc["tok"], "GET", f"/api/v2/team-members/{sc['a1']}")
            assert d.status_code == 200 and set(d.json()) == _fields() and d.json() == one, d.text[:300]
            # control: the person's OWN session still reads the whole row of the same agent (this is what the gateway branch leaves out)
            email = (await w.sql("SELECT email FROM users WHERE id = :u", u=sc["me"])).scalar_one()
            human = (await w.tokens(email))["access_token"]
            mine = await w.client.get("/api/v2/team-members?type=agent&include_inactive=true", headers={"Authorization": f"Bearer {human}", "X-Org-Id": str(sc["org"])})
            assert mine.status_code == 200, mine.text[:300]
            full = next(x for x in mine.json() if x["id"] == str(sc["a1"]))
            assert "agent_config" in full and set(full) > _fields() and SECRET_CONFIG in json.dumps(full), full
        finally:
            await _close(sc["engine"], w)


async def test_04_one_agent_opens_only_if_it_is_an_agent_of_the_binding_everything_else_is_the_same_404():
    sc = await _scene(); w = sc["w"]
    try:
        for ok in (sc["a1"], sc["a2"], sc["a3"]):                   # a whole-organization binding: the organization's agents (A3 holds no project)
            r = await _call(w, sc["tok"], "GET", f"/api/v2/team-members/{ok}")
            assert r.status_code == 200 and set(r.json()) == _fields() and r.json()["id"] == str(ok), (ok, r.text[:300])
        for no in (sc["my_seat"], sc["colleague_seat"], sc["x"], sc["a5"], uuid.uuid4()):     # a person · a person · another organization's agent · a deleted agent · nobody
            r = await _call(w, sc["tok"], "GET", f"/api/v2/team-members/{no}")
            assert r.status_code == 404, (no, r.status_code, r.text[:200])
        off = await _call(w, sc["tok"], "GET", f"/api/v2/team-members/{sc['a4']}")
        assert off.status_code == 200 and off.json()["is_active"] is False, off.text[:300]     # a switched-off agent still opens (a room of it can be read) — and says so
        pw = _token(sc["me"], await _binding(w, org_id=sc["org"], user_id=sc["me"], project_id=sc["p"]))
        for ok in (sc["a1"],):
            r = await _call(w, pw, "GET", f"/api/v2/team-members/{ok}")
            assert r.status_code == 200 and set(r.json()) == _fields(), r.text[:300]
        for no in (sc["a2"], sc["a3"], sc["my_seat"], sc["colleague_seat"], sc["x"]):         # a project binding: no seat in P · no project at all · a person · another organization's
            r = await _call(w, pw, "GET", f"/api/v2/team-members/{no}")
            assert r.status_code == 404, (no, r.status_code, r.text[:200])
    finally:
        await _close(sc["engine"], w)


async def test_05_verification_status_answers_for_the_same_agents_under_the_same_rule_and_carries_no_key_no_setting_no_address():
    sc = await _scene(); w = sc["w"]
    try:
        r = await _call(w, sc["tok"], "GET", f"/api/v2/agents/{sc['a1']}/verification-status")
        assert r.status_code == 200, r.text[:300]
        body = r.json()
        assert set(body) == {"agent_id", "verification_seq", "verified", "rail", "first_call_at"} and body["agent_id"] == str(sc["a1"]) and isinstance(body["verified"], bool), body
        assert isinstance(body["rail"], list) and body["rail"] and all(set(step) == {"state", "status"} for step in body["rail"]), body        # the steps of the connection: a state and a status each, nothing else
        r2 = await _call(w, sc["tok"], "GET", f"/api/v2/agents/{sc['a2']}/verification-status?transport=http")
        assert r2.status_code == 200 and r2.json()["verified"] is False and r2.json()["agent_id"] == str(sc["a2"]), r2.text[:300]
        for secret in (SECRET_HOOK, SECRET_CONFIG, "agent_config", "webhook", "api_key"):
            assert secret not in r.text and secret not in r2.text, secret
        for no in (sc["my_seat"], sc["colleague_seat"], sc["x"], uuid.uuid4()):                  # a person · another organization's agent · nobody: the 404 of no agent
            r3 = await _call(w, sc["tok"], "GET", f"/api/v2/agents/{no}/verification-status")
            assert r3.status_code == 404, (no, r3.status_code, r3.text[:200])
        pw = _token(sc["me"], await _binding(w, org_id=sc["org"], user_id=sc["me"], project_id=sc["p"]))
        assert (await _call(w, pw, "GET", f"/api/v2/agents/{sc['a1']}/verification-status")).status_code == 200
        for no in (sc["a2"], sc["a3"]):                                                           # a project binding: no seat in P · no project
            r4 = await _call(w, pw, "GET", f"/api/v2/agents/{no}/verification-status")
            assert r4.status_code == 404, (no, r4.status_code)
    finally:
        await _close(sc["engine"], w)


async def test_06_every_other_line_of_the_agents_and_team_members_groups_still_refuses_a_gateway_session():
    sc = await _scene(); w = sc["w"]
    try:
        a = sc["a1"]
        lines = [
            ("POST", "/api/v2/team-members", {"type": "agent", "name": "x"}),
            ("PATCH", f"/api/v2/team-members/{a}", {"name": "renamed"}),
            ("DELETE", f"/api/v2/team-members/{a}", None),
            ("PATCH", f"/api/v2/team-members/{a}/heartbeat", {}),
            ("POST", f"/api/v2/team-members/{a}/claim", {}),
            ("GET", "/api/v2/agents/access-matrix", None),
            ("GET", f"/api/v2/agents/{a}/connection-artifact", None),
            ("POST", f"/api/v2/agents/{a}/verify-connection", {}),
            ("POST", f"/api/v2/agents/{a}/recruit", {}),
            ("POST", "/api/v2/agents", {"name": "x"}),
            ("GET", f"/api/v2/agents/{a}/api-keys", None),
            ("POST", f"/api/v2/agents/{a}/api-keys", {}),
        ]
        for method, path, body in lines:
            r = await _call(w, sc["tok"], method, path, json=body)
            assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed"), (method, path, r.status_code, r.text[:200])
            assert SECRET_CONFIG not in r.text and "sk-" not in r.text
    finally:
        await _close(sc["engine"], w)


async def test_07_another_organization_and_another_project_are_never_asked_for():
    sc = await _scene(bound_project=True); w = sc["w"]
    try:
        for path in ("/api/v2/team-members", f"/api/v2/team-members/{sc['a1']}", f"/api/v2/agents/{sc['a1']}/verification-status"):
            r = await _call(w, sc["tok"], "GET", path, headers={"X-Org-Id": str(sc["other_org"])})
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), (path, r.status_code, r.text[:300])
            ok = await _call(w, sc["tok"], "GET", path, headers={"X-Org-Id": str(sc["org"])})
            assert ok.status_code == 200, (path, ok.text[:300])
        r = await _call(w, sc["tok"], "GET", f"/api/v2/team-members?project_id={sc['q']}")                 # the person's other project is not the bound one
        assert (r.status_code, _word(r)) == (403, "scope_forbidden"), r.text[:300]
        r = await _call(w, sc["tok"], "GET", f"/api/v2/team-members?project_id={sc['p']}")                 # the bound one is no more than the binding already says
        assert r.status_code == 200 and _ids(r) == [str(sc["a1"])], r.text[:300]
    finally:
        await _close(sc["engine"], w)
