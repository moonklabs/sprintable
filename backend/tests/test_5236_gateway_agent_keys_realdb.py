"""story 5236 (P2) — the three agent-key routes as a connected computer reaches them, judged by the SERVER (real PG).

A connected computer (gateway session) may list an agent's keys, make one (= replace) and end one — but each write only after the owner's PHONE said yes to THAT request. P1 (test_5236_gateway_secret_op_realdb) closes the
request · approval · spend; this file closes the ROUTES: who may ask (C1), which agents (C0), what happens in round 1 (a 403 with a handle, no secret), what happens in round 2 (one transaction), what a make does NOT do (C8),
the audit line (C6, audit half), no plaintext anywhere but the one answer (C5, server half), and that every other key route still refuses a gateway session.

  test_01  list: prefixes only · an agent outside the binding is no agent · an invited / member binding is refused
  test_02  make, round 1: 403 + handle + code, nothing made · rate limit · scope and expiry are required (no «never ends»)
  test_03  make, round 2 without a yes / with someone else's request: 403, nothing changed
  test_04  make, round 2 with the yes: ONE new key (the old ones end) with the shown scope and expiry · audit line 1 · no plaintext in the log or the audit · second use of the yes is refused
  test_05  a make leaves the message allow-list as it was (C8)
  test_06  a yes is for one agent · one scope · one expiry; the other values are refused and the yes stays unspent
  test_07  a failure inside the deal gives the yes back and leaves the keys as they were (C4)
  test_08  a binding taken away after the yes: nothing is made
  test_09  end a key: round 1 · yes · round 2 · audit · the key of another agent is no key
  test_10  every other key route (rotate · usage · logs · the person's routes) still refuses a gateway session
"""
from __future__ import annotations

import logging
import uuid

import pytest
from sqlalchemy import text

from app.repositories.api_key import ApiKeyRepository
from app.services import gateway_secret_op as gso
from tests.test_5216_gateway_me_story_realdb import _call
from tests.test_5216_gateway_session_realdb import (  # noqa: F401
    _close, _dispose_global_engine_after_test, _no_rate_limit, _origin, _token, _word, anyio_backend, pytestmark,
)
from tests.test_5236_gateway_secret_op_realdb import SCOPE, _approve, _in, _row, _scene

pytestmark = pytestmark


def _keys_url(agent) -> str:
    return f"/api/v2/agents/{agent}/api-keys"


async def _make_key(sc, agent, *, scope=None):
    async with sc["w"].Session() as s:
        key, _plain = await ApiKeyRepository(s).create(team_member_id=agent, scope=scope, expires_at=_in(60))
        await s.commit()
        return key


async def _live(sc, agent) -> list[str]:
    rows = (await sc["w"].sql("SELECT id FROM agent_api_keys WHERE team_member_id = :a AND revoked_at IS NULL ORDER BY created_at, id", a=agent)).all()
    return [str(r.id) for r in rows]


def _body(scope=SCOPE, days=30, handle=None, expires=None):
    out = {"scope": scope, "expires_at": (expires or _in(days)).isoformat()}
    if handle:
        out["request_handle"] = handle
    return out


async def _ask(sc, agent, body, tok=None):
    return await _call(sc["w"], tok or _token(sc["me"], sc["b"]), "POST", _keys_url(agent), json=body)


async def _gap(sc):
    await sc["w"].sql("UPDATE gateway_secret_op_requests SET created_at = created_at - interval '11 seconds' WHERE binding_id = :b", b=sc["b"][0])


async def _yes(sc, agent, expires):
    """round 1 + the phone's yes → (handle, the body of round 2)"""
    body = _body(expires=expires)
    r = await _ask(sc, agent, body)
    assert r.status_code == 403 and r.json()["error"]["code"] == gso.NEEDS_APPROVAL, r.text[:300]
    handle = r.json()["error"]["request_handle"]
    assert await _approve(sc, await _row(sc, handle)) is True
    return handle, body


async def test_01_the_list_has_prefixes_only_and_an_agent_outside_the_binding_is_no_agent():
    for bound in (True, False):
        sc = await _scene(bound=bound); w = sc["w"]
        try:
            tok = _token(sc["me"], sc["b"])
            key = await _make_key(sc, sc["a_p"])
            r = await _call(w, tok, "GET", _keys_url(sc["a_p"]))
            assert r.status_code == 200 and [k["id"] for k in r.json()] == [str(key.id)], r.text[:300]
            assert set(r.json()[0]) == {"id", "team_member_id", "key_prefix", "scope", "expires_at", "revoked_at", "last_used_at", "created_at"}, "prefix and dates; no hash, no secret"
            other = await _call(w, tok, "GET", _keys_url(sc["a_q"]))
            assert other.status_code == (404 if bound else 200), (bound, other.status_code)
            for gone in (sc["a_off"], sc["a_x"], uuid.uuid4()):
                assert (await _call(w, tok, "GET", _keys_url(gone))).status_code == 404, gone
        finally:
            await _close(sc["engine"], w)
    for kind, max_role, org_role in (("invited", "member", "owner"), ("self", "member", "owner"), ("self", "owner", "member")):
        sc = await _scene(kind=kind, max_role=max_role, org_role=org_role); w = sc["w"]
        try:
            r = await _call(w, _token(sc["me"], sc["b"]), "GET", _keys_url(sc["a_p"]))
            assert r.status_code == 403 and _word(r) == gso.FORBIDDEN, (kind, max_role, org_role, r.status_code, r.text[:200])
        finally:
            await _close(sc["engine"], w)


async def test_02_round_one_asks_makes_nothing_and_answers_with_a_handle_and_a_code_only():
    sc = await _scene(); w = sc["w"]
    try:
        old = await _make_key(sc, sc["a_p"])
        body = _body()
        r = await _ask(sc, sc["a_p"], body)
        err = r.json()["error"]
        assert r.status_code == 403 and err["code"] == gso.NEEDS_APPROVAL and len(err["request_handle"]) == 32 and len(err["confirm_code"]) == 4, r.text[:300]
        assert set(err) == {"code", "message", "request_handle", "confirm_code"}, "no argument echoed, no secret"
        assert await _live(sc, sc["a_p"]) == [str(old.id)], "nothing made, nothing ended"
        row = await _row(sc, err["request_handle"])
        assert row.agent_id == sc["a_p"] and row.approved_at is None and row.consumed_at is None, "the request row is COMMITTED although the answer is a 403"
        again = await _ask(sc, sc["a_p"], body)
        assert again.status_code == 429 and _word(again) == gso.RATE_LIMITED, "one request per 10 s"
        await _gap(sc)
        for bad, word in ((_body(scope=None), "scope_required"), ({"scope": SCOPE, "expires_at": None}, "expiry_required"), (_body(days=400), "expiry_out_of_range"), (_body(days=-1), "expiry_out_of_range")):
            r = await _ask(sc, sc["a_p"], bad)
            assert r.status_code == 422 and _word(r) == word, (bad, r.status_code, r.text[:200])
            await _gap(sc)
    finally:
        await _close(sc["engine"], w)


async def test_03_round_two_without_a_yes_or_with_someone_elses_request_changes_nothing():
    sc = await _scene(); w = sc["w"]
    try:
        old = await _make_key(sc, sc["a_p"])
        r = await _ask(sc, sc["a_p"], _body())
        handle = r.json()["error"]["request_handle"]
        for h in (handle, uuid.uuid4().hex):
            r2 = await _ask(sc, sc["a_p"], _body(handle=h))
            assert r2.status_code == 403 and _word(r2) == gso.NOT_AUTHORIZED, (h, r2.status_code, r2.text[:200])
        assert await _live(sc, sc["a_p"]) == [str(old.id)]
        assert (await _row(sc, handle)).consumed_at is None
    finally:
        await _close(sc["engine"], w)


async def test_04_the_yes_makes_one_key_ends_the_old_ones_leaves_one_audit_row_and_no_secret_anywhere_else(caplog):
    sc = await _scene(); w = sc["w"]
    try:
        old = [await _make_key(sc, sc["a_p"]), await _make_key(sc, sc["a_p"], scope=["stories"])]
        expires = _in(30)
        handle, body = await _yes(sc, sc["a_p"], expires)
        caplog.set_level(logging.DEBUG)
        r = await _ask(sc, sc["a_p"], {**body, "request_handle": handle})
        assert r.status_code == 201, r.text[:400]
        out = r.json()["data"] if "data" in r.json() else r.json()
        plain = out["api_key"]
        assert plain and plain.startswith(("sk_", "spk_", "sprintable")) or len(plain) > 20
        assert r.headers.get("cache-control") == "no-store", "the one answer that carries a secret is never cached"
        live = await _live(sc, sc["a_p"])
        assert len(live) == 1 and live[0] == out["id"] and str(old[0].id) not in live and str(old[1].id) not in live, "replace: the old keys ended, one new key"
        row = (await w.sql("SELECT scope, expires_at FROM agent_api_keys WHERE id = :i", i=out["id"])).one()
        assert sorted(row.scope) == sorted(SCOPE) and row.expires_at == gso.normalise_expiry(expires), "the key carries what the phone was shown, to the second"
        done = await _row(sc, handle)
        assert done.consumed_at is not None and str(done.result_key_id) == out["id"] and done.keys_ended == 2 and done.binding_id == sc["b"][0], "the request row IS the audit line: binding · spend · the key made · how many ended"
        assert done.result_key_prefix == out["key_prefix"] and plain not in str(tuple(done)) and plain not in caplog.text, "no plaintext in the audit row or in any log record of the request"
        assert (await w.sql("SELECT count(*) FROM gateway_secret_op_requests WHERE result_key_id IS NOT NULL AND binding_id = :b", b=sc["b"][0])).scalar_one() == 1, "one line per operation"
        again = await _ask(sc, sc["a_p"], {**body, "request_handle": handle})
        assert again.status_code == 403 and _word(again) == gso.NOT_AUTHORIZED, "the yes is spent once"
        assert await _live(sc, sc["a_p"]) == live
    finally:
        await _close(sc["engine"], w)


async def test_05_a_make_from_a_connected_computer_leaves_the_message_allow_list_as_it_was():
    sc = await _scene(); w = sc["w"]
    try:
        before = (await w.sql("SELECT count(*) FROM agent_message_allowlist")).scalar_one()
        handle, body = await _yes(sc, sc["a_p"], _in(30))
        r = await _ask(sc, sc["a_p"], {**body, "request_handle": handle})
        assert r.status_code == 201, r.text[:300]
        assert (await w.sql("SELECT count(*) FROM agent_message_allowlist")).scalar_one() == before, "the connected computer's reach never widens who may wake the agent (C8)"
    finally:
        await _close(sc["engine"], w)


async def test_06_a_yes_is_for_one_agent_one_scope_one_expiry():
    sc = await _scene(); w = sc["w"]
    try:
        expires = _in(30)
        handle, body = await _yes(sc, sc["a_p"], expires)
        for other_agent, other_body in (
            (sc["a_q"], body), (sc["a_p"], {**body, "scope": ["docs"]}), (sc["a_p"], {**body, "scope": [*SCOPE, "chat"]}),
            (sc["a_p"], {**body, "expires_at": _in(31).isoformat()}), (sc["a_p"], {**body, "expires_at": (expires.replace(microsecond=0) + __import__("datetime").timedelta(seconds=1)).isoformat()}),
        ):
            r = await _ask(sc, other_agent, {**other_body, "request_handle": handle})
            assert r.status_code in (403, 404) and (r.status_code == 404 or _word(r) == gso.NOT_AUTHORIZED), (other_agent, r.status_code, r.text[:200])
        assert (await _row(sc, handle)).consumed_at is None, "a wrong try leaves the yes unspent"
        assert await _live(sc, sc["a_p"]) == []
        spelled = {**body, "scope": list(reversed(SCOPE)) + [SCOPE[0]], "expires_at": expires.replace(microsecond=0).astimezone(__import__("datetime").timezone.utc).isoformat().replace("+00:00", "Z")}
        ok = await _ask(sc, sc["a_p"], {**spelled, "request_handle": handle})
        assert ok.status_code == 201, ok.text[:300]
    finally:
        await _close(sc["engine"], w)


async def test_07_a_failure_inside_the_deal_gives_the_yes_back_and_leaves_the_keys(monkeypatch):
    from app.services import gateway_agent_keys as gak

    sc = await _scene(); w = sc["w"]
    try:
        old = await _make_key(sc, sc["a_p"])
        handle, body = await _yes(sc, sc["a_p"], _in(30))
        real = gak._result

        async def boom(*a, **k):
            raise RuntimeError("the audit write failed")

        monkeypatch.setattr(gak, "_result", boom)
        with pytest.raises(RuntimeError, match="the audit write failed"):
            await _ask(sc, sc["a_p"], {**body, "request_handle": handle})
        assert await _live(sc, sc["a_p"]) == [str(old.id)], "the old key is still live"
        assert (await _row(sc, handle)).consumed_at is None, "the yes was not spent"
        monkeypatch.setattr(gak, "_result", real)
        ok = await _ask(sc, sc["a_p"], {**body, "request_handle": handle})
        assert ok.status_code == 201, "the same yes works once the failure is gone (inside its 60 s)"
    finally:
        await _close(sc["engine"], w)


async def test_08_a_binding_taken_away_after_the_yes_makes_nothing():
    sc = await _scene(); w = sc["w"]
    try:
        old = await _make_key(sc, sc["a_p"])
        handle, body = await _yes(sc, sc["a_p"], _in(30))
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), revoked_reason = 'owner_release', generation = generation + 1 WHERE id = :i", i=sc["b"][0])
        r = await _ask(sc, sc["a_p"], {**body, "request_handle": handle})
        assert r.status_code in (401, 403), r.status_code
        assert await _live(sc, sc["a_p"]) == [str(old.id)] and (await _row(sc, handle)).consumed_at is None
    finally:
        await _close(sc["engine"], w)


async def test_09_ending_a_key_takes_the_phones_yes_to_that_very_key_and_leaves_an_audit_row():
    sc = await _scene(); w = sc["w"]
    try:
        key = await _make_key(sc, sc["a_p"]); other_agent_key = await _make_key(sc, sc["a_q"])
        tok = _token(sc["me"], sc["b"])
        url = f"{_keys_url(sc['a_p'])}/{key.id}"
        assert (await _call(w, tok, "DELETE", f"{_keys_url(sc['a_p'])}/{other_agent_key.id}")).status_code == 404, "another agent's key is no key of this one"
        r = await _call(w, tok, "DELETE", url)
        assert r.status_code == 403 and r.json()["error"]["code"] == gso.NEEDS_APPROVAL, r.text[:300]
        handle = r.json()["error"]["request_handle"]
        assert await _live(sc, sc["a_p"]) == [str(key.id)], "round 1 ended nothing"
        assert (await _call(w, tok, "DELETE", f"{url}?request_handle={handle}")).status_code == 403, "no yes yet"
        assert await _approve(sc, await _row(sc, handle)) is True
        wrong = await _make_key(sc, sc["a_p"])
        assert (await _call(w, tok, "DELETE", f"{_keys_url(sc['a_p'])}/{wrong.id}?request_handle={handle}")).status_code == 403, "the yes is for THAT key"
        ok = await _call(w, tok, "DELETE", f"{url}?request_handle={handle}")
        assert ok.status_code == 200, ok.text[:300]
        assert str(key.id) not in await _live(sc, sc["a_p"])
        done = await _row(sc, handle)
        assert done.op == gso.OP_REVOKE and done.key_id == key.id and done.result_key_id == key.id and done.keys_ended == 1 and done.consumed_at is not None, "the request row is the audit line"
        assert (await _call(w, tok, "DELETE", f"{url}?request_handle={handle}")).status_code == 404, "the key is ended: no key to end (the yes is not even read)"
        before = (await w.sql("SELECT revoked_at FROM agent_api_keys WHERE id = :i", i=key.id)).scalar_one()
        again = await _call(w, tok, "DELETE", url)
        assert again.status_code == 404, "an ended key asks no phone for nothing"
        assert (await w.sql("SELECT count(*) FROM gateway_secret_op_requests WHERE binding_id = :b", b=sc["b"][0])).scalar_one() == 1, "no second request"
        assert (await w.sql("SELECT revoked_at FROM agent_api_keys WHERE id = :i", i=key.id)).scalar_one() == before, "the end time is not written over"
        other = await _make_key(sc, sc["a_p"])
        bad = await _call(w, tok, "DELETE", f"{_keys_url(sc['a_p'])}/{other.id}?request_handle=not-a-handle")
        assert (bad.status_code, _word(bad)) == (403, gso.NOT_AUTHORIZED), "a handle of a wrong form opens nothing (the spend finds no request: the same word as a handle nobody asked for)"
        posted = await _ask(sc, sc["a_p"], _body(handle="XYZ"), tok)
        assert (posted.status_code, _word(posted)) == (403, gso.NOT_AUTHORIZED)
        assert sorted(await _live(sc, sc["a_p"])) == sorted([str(wrong.id), str(other.id)]), "nothing was made or ended by the refused tries"
    finally:
        await _close(sc["engine"], w)


async def test_10_every_other_key_route_still_refuses_a_gateway_session():
    sc = await _scene(); w = sc["w"]
    try:
        tok = _token(sc["me"], sc["b"])
        key = await _make_key(sc, sc["a_p"])
        for method, path, body in (
            ("POST", "/api/v2/api-keys/rotate", {"api_key_id": str(key.id)}),
            ("GET", f"/api/v2/api-keys/{key.id}/logs", None),
            ("GET", f"/api/v2/api-keys/{key.id}/usage-summary", None),
        ):
            r = await _call(w, tok, method, path, json=body)
            assert r.status_code in (401, 403), (method, path, r.status_code, r.text[:200])
        assert await _live(sc, sc["a_p"]) == [str(key.id)]
    finally:
        await _close(sc["engine"], w)


async def test_11_the_key_routes_spend_an_approval_and_never_give_one_or_list_the_open_ones():
    """the phone's yes is given through the door only (`authorize_secret_op`); the routes of a connected computer read the table through `create_request` · `spend_approval` · `record_result` and the issuer checks — nothing that approves, lists or cancels"""
    import ast
    from pathlib import Path

    src = (Path(__file__).resolve().parents[1] / "app" / "services" / "gateway_agent_keys.py").read_text()
    used = {n.attr for n in ast.walk(ast.parse(src)) if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name) and n.value.id == "gso"}
    assert used <= {"create_request", "spend_approval", "record_result", "assert_secret_issuer", "agent_in_scope", "canonical_scope", "normalise_expiry", "SecretOpError",
                    "OP_ISSUE", "OP_REVOKE", "NEEDS_APPROVAL", "NOT_AUTHORIZED", "RATE_LIMITED", "FORBIDDEN"}, sorted(used)
    assert {"create_request", "spend_approval", "record_result", "assert_secret_issuer"} <= used
    tree = ast.parse(src)
    named = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)} | {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)} | {a.name for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names}
    assert not {"ensure_creator_allowlisted", "AgentMessageAllowlist", "agent_message_allowlist"} & named, "C8: a connected computer's make never touches the allow-list (in code, not in a note)"


async def test_12_the_system_publisher_is_no_agent_to_make_or_end_a_key_for_even_with_the_owners_say():
    """the person's own rule (`assert_agent_owner_mutable`, 409 `SYSTEM_PUBLISHER_RESERVED`) is the connected computer's too — and it answers BEFORE a request is made, so no phone is ever asked for it"""
    sc = await _scene(); w = sc["w"]
    try:
        key = await _make_key(sc, sc["a_p"])
        await w.sql("UPDATE members SET runtime_type = 'system-publisher' WHERE id = :a", a=sc["a_p"])
        tok = _token(sc["me"], sc["b"])
        r = await _ask(sc, sc["a_p"], _body(), tok)
        assert r.status_code == 409 and r.json()["error"]["code"] == "SYSTEM_PUBLISHER_RESERVED", r.text[:300]
        d = await _call(w, tok, "DELETE", f"{_keys_url(sc['a_p'])}/{key.id}")
        assert d.status_code == 409 and d.json()["error"]["code"] == "SYSTEM_PUBLISHER_RESERVED", d.text[:300]
        assert (await w.sql("SELECT count(*) FROM gateway_secret_op_requests WHERE binding_id = :b", b=sc["b"][0])).scalar_one() == 0, "no request, so no phone is asked"
        assert (await _call(w, tok, "GET", _keys_url(sc["a_p"]))).status_code == 200, "the list is a read and stays open"
    finally:
        await _close(sc["engine"], w)


def test_13_a_persons_call_never_reads_the_handle_and_a_wrong_form_there_is_no_new_refusal():
    """codex round 1 (LOW): the schema and the DELETE query take any text for `request_handle` (no pattern, no length) — a person's call that happens to carry the word is as it was; on the gateway branch a wrong form simply finds no request"""
    from app.main import app
    from app.schemas.api_key import CreateApiKeyRequest

    assert CreateApiKeyRequest(expires_at=None, request_handle="not-a-handle").request_handle == "not-a-handle"
    route = next(r for r in app.routes if getattr(r, "path", None) == "/api/v2/agents/{agent_id}/api-keys/{key_id}" and "DELETE" in r.methods)
    q = next(p for p in route.dependant.query_params if p.name == "request_handle")
    assert not q.field_info.metadata, "no pattern, no length: the person's route has no new 422"
    from pathlib import Path
    src = (Path(__file__).resolve().parents[1] / "app" / "routers" / "api_keys.py").read_text()
    lines = [ln.strip() for ln in src.splitlines() if "request_handle" in ln]
    assert len(lines) == 3 and all(("Query(default=None)" in ln) or ("gateway_agent_keys." in ln) or ("request_handle=body.request_handle" in ln) for ln in lines), lines   # the declaration and the two calls of the gateway branch — nothing a person's path reads
    after_branch = src.split("return await gateway_agent_keys.revoke_key(")[1].split("\n", 1)[1].split("@router")[0]   # (the lines after the call of the gateway branch)
    assert "request_handle" not in after_branch, "the person's own end of a key never reads the field"


async def test_14_a_key_another_request_ended_since_the_look_is_no_key_to_end_and_the_yes_comes_back(monkeypatch):
    """codex round 2: the end is a compare-and-set on «still live» — a concurrent end (here: the look is made to see a live key that is already ended) is a 404 that gives the approval back and leaves the end time alone"""
    from types import SimpleNamespace

    sc = await _scene(); w = sc["w"]
    try:
        key = await _make_key(sc, sc["a_p"])
        tok = _token(sc["me"], sc["b"])
        url = f"{_keys_url(sc['a_p'])}/{key.id}"
        r = await _call(w, tok, "DELETE", url)
        handle = r.json()["error"]["request_handle"]
        assert await _approve(sc, await _row(sc, handle)) is True
        await w.sql("UPDATE agent_api_keys SET revoked_at = now() - interval '1 hour' WHERE id = :i", i=key.id)
        before = (await w.sql("SELECT revoked_at FROM agent_api_keys WHERE id = :i", i=key.id)).scalar_one()
        stale = SimpleNamespace(id=key.id, team_member_id=sc["a_p"], revoked_at=None, key_prefix=key.key_prefix)

        async def _look(self, key_id):
            return stale

        monkeypatch.setattr(ApiKeyRepository, "get", _look)
        late = await _call(w, tok, "DELETE", f"{url}?request_handle={handle}")
        assert late.status_code == 404, late.text[:300]
        assert (await _row(sc, handle)).consumed_at is None, "the yes was given back"
        assert (await w.sql("SELECT revoked_at FROM agent_api_keys WHERE id = :i", i=key.id)).scalar_one() == before, "the end time is not written over"
    finally:
        await _close(sc["engine"], w)
