"""story 5216 (S4a) — a request of a GATEWAY session is read from the database every time it comes (real PG).

  · a gateway session token is its own type: the person's access-token paths refuse it, the gateway's path refuses an access token (a forged header gains nothing);
  · the token names the account, the binding and the generation — never a role, an organization or a project;
  · each request reads the CURRENT line: a binding that is not `confirmed` · the wrong generation · a seat that ended · an inactive account end the session (401 `gateway_session_ended`);
  · a project the person lost is `scope_forbidden` (403); a role that went down — in the organization or in the project — is the next request's role, and the generation stays;
  · the role is the lowest of organization · project · the binding's max_role;
  · the headers of the gateway's upstream are an exact set (design §4.3): the one `Origin`, same-origin, the short lists of mode and destination; none configured = nothing let in."""
from __future__ import annotations

import os
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import text

from tests.test_4752_account_delete_realdb import _close, _world

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]

ORIGIN = "http://127.0.0.1:53108"
GOOD = {"origin": ORIGIN, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


@pytest.fixture(autouse=True)
def _no_rate_limit(monkeypatch):
    from app.core.rate_limit import limiter
    monkeypatch.setattr(limiter, "enabled", False)


@pytest.fixture(autouse=True)
def _origin(monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "gateway_upstream_origin", ORIGIN)


def _probe(w):
    """three routes that exist in the test only: an ordinary route (`get_current_user`), a route that chose to let a gateway session in (`get_current_user_or_gateway`), and one for the gateway alone (`get_gateway_auth`)"""
    from fastapi import Depends

    from app.dependencies.auth import AuthContext, get_current_user, get_current_user_or_gateway, get_gateway_auth

    if getattr(w.app.state, "_gw_probe", False):
        return

    async def plain(auth: AuthContext = Depends(get_current_user)):
        return {"user": auth.user_id}

    async def seen(auth: AuthContext = Depends(get_current_user_or_gateway)):
        meta = auth.claims.get("app_metadata", {})
        return {"role": meta.get("role"), "org": meta.get("org_id"), "project": meta.get("project_id"), "gateway": bool(meta.get("gateway"))}

    async def only_gateway(auth=Depends(get_gateway_auth)):
        return {"generation": auth.generation}

    w.app.add_api_route("/__gw_probe/plain", plain, methods=["GET", "POST"])
    w.app.add_api_route("/__gw_probe/seen", seen, methods=["GET", "POST"])
    w.app.add_api_route("/__gw_probe/only", only_gateway, methods=["GET"])
    w.app.state._gw_probe = True


async def _project(w, org_id, *, member_user=None, role="member"):
    """a project of the organization; with `member_user` a grant of `role` on it (the project_access row of that person's seat)"""
    from app.models.project import Project
    from app.models.project_access import ProjectAccess

    pid = uuid.uuid4()
    async with w.Session() as s:
        s.add(Project(id=pid, org_id=org_id, name=f"P-{pid.hex[:6]}"))
        await s.commit()
        if member_user is not None:
            seat = (await s.execute(text("SELECT id FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL"), {"o": org_id, "u": member_user})).scalar_one()
            s.add(ProjectAccess(project_id=pid, org_member_id=seat, permission="granted", role=role))
            await s.commit()
    return pid


async def _binding(w, *, org_id, user_id, project_id=None, max_role="member", kind="invited", confirmed=True):
    """a binding made the way the service makes it, then `confirmed` the one way the table allows (generation + 1); returns (id, host, pin, key, generation)"""
    from app.services.gateway_binding import create_binding

    host, pin, key = "host-a", f"pin-{uuid.uuid4().hex[:10]}", uuid.uuid4().hex + uuid.uuid4().hex
    async with w.Session() as s:
        row = await create_binding(s, host_id=host, pin_id=pin, app_key_hash=key, pin_type="workspace", kind=kind, org_id=org_id, account_user_id=user_id, max_role=max_role, project_id=project_id)
        await s.commit()
        bid = row.id
    if confirmed:
        await w.sql("UPDATE gateway_bindings SET state = 'confirmed', confirmed_at = now(), generation = generation + 1 WHERE id = :i", i=bid)
    return bid, host, pin, key, (await _generation(w, bid))


async def _generation(w, bid) -> int:
    return (await w.sql("SELECT generation FROM gateway_bindings WHERE id = :i", i=bid)).scalar_one()


def _token(user_id, b, **over):
    from app.core.security import create_gateway_session_token

    bid, host, pin, key, gen = b
    kw = dict(account_user_id=str(user_id), binding_id=str(bid), generation=gen, host_id=host, pin_id=pin, app_key_hash=key)
    kw.update(over)
    return create_gateway_session_token(**kw)


def _word(r) -> str:
    """the word of a refusal: the app wraps every HTTPException as {data, error: {code, message}}"""
    return r.json()["error"]["message"]


async def _get(w, token, path="/__gw_probe/seen", headers=None, method="GET", extra=None):
    h = {"Authorization": f"Bearer {token}", **(GOOD if headers is None else headers)}
    if extra:
        h = [*h.items(), *extra]                    # a header sent twice (a dict cannot say that)
    return await w.client.request(method, path, headers=h)


# ── the token ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_a_gateway_token_is_its_own_type_in_both_directions():
    from fastapi import HTTPException

    from app.core.security import JWTError, create_access_token, decode_gateway_session_token
    from app.dependencies.auth import verify_access_token

    engine, w = await _world()
    try:
        _probe(w)
        owner, owner_email, org_id = await w.person(org=True)
        b = await _binding(w, org_id=org_id, user_id=owner, kind="self", max_role="owner")
        tok = _token(owner, b)
        r = await _get(w, tok)
        assert r.status_code == 200 and r.json()["gateway"] is True, r.text
        # the person's access-token path refuses it (type), so does every route that reads an access token by hand
        async with w.Session() as s:
            with pytest.raises(HTTPException) as e:
                await verify_access_token(tok, s)
            assert e.value.status_code == 401
        # a person's own access token: the gateway-only dependency refuses it, and it never takes the gateway branch (it is not read as one)
        human = (await w.tokens(owner_email))["access_token"]
        r = await w.client.get("/__gw_probe/only", headers={"Authorization": f"Bearer {human}", **GOOD})
        assert (r.status_code, _word(r)) == (403, "gateway_session_required")
        r = await w.client.get("/__gw_probe/only", headers={"Authorization": f"Bearer {tok}", **GOOD})
        assert r.status_code == 200 and r.json() == {"generation": b[4]}
        # an access token cannot be passed off as a gateway one, and a forged header on one gains nothing
        with pytest.raises(JWTError):
            decode_gateway_session_token(human)
        import base64
        import json as _json

        head, body, sig = human.split(".")
        forged_head = base64.urlsafe_b64encode(_json.dumps({**_json.loads(base64.urlsafe_b64decode(head + "==")), "kid": "gateway"}).encode()).rstrip(b"=").decode()
        r = await _get(w, f"{forged_head}.{body}.{sig}")
        assert r.status_code == 401 and _word(r) == "gateway_session_ended", "a forged header breaks the signature"
        assert create_access_token(str(owner)) != tok
    finally:
        await _close(engine, w)


async def test_02_the_token_names_no_role_no_organization_no_project():
    from jose import jwt

    from app.core.security import _get_secret, decode_gateway_session_token

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        pid = await _project(w, org_id, member_user=owner, role="owner")
        b = await _binding(w, org_id=org_id, user_id=owner, project_id=pid, kind="self", max_role="owner")
        claims = decode_gateway_session_token(_token(owner, b))
        assert set(claims) == {"sub", "iat", "exp", "type", "gw"}
        assert set(claims["gw"]) == {"binding_id", "generation", "host_id", "pin_id", "app_key_hash"}
        assert not any(word in str(claims).lower() for word in ("role", "org", "project", "app_metadata")), "no role · organization · project in the token"
        # a token with a claim shape that is not exactly this is refused
        from app.core.security import JWTError

        def forge(**over):
            body = {**claims, **over}
            return jwt.encode(body, _get_secret(), algorithm="HS256", headers={"kid": "gateway"})
        for over in ({"gw": {**claims["gw"], "role": "owner"}}, {"gw": {k: v for k, v in claims["gw"].items() if k != "generation"}}, {"gw": {**claims["gw"], "generation": True}},
                     {"gw": {**claims["gw"], "generation": "1"}}, {"type": "access"}, {"gw": "x"}):
            with pytest.raises(JWTError):
                decode_gateway_session_token(forge(**over))
        # the top-level claims are exactly these: no `exp` (it would never expire), an extra claim, an `iat` / `exp` that is `true` or a string
        no_exp = {k: v for k, v in claims.items() if k != "exp"}
        for bad in (no_exp, {**claims, "role": "owner"}, {**claims, "iat": True}, {**claims, "exp": True}, {**claims, "exp": str(claims["exp"])}, {**claims, "sub": 7}, {k: v for k, v in claims.items() if k != "iat"}):
            tok = jwt.encode(bad, _get_secret(), algorithm="HS256", headers={"kid": "gateway"})
            with pytest.raises(JWTError):
                decode_gateway_session_token(tok)
            _probe(w)
            r = await w.client.get("/__gw_probe/seen", headers={"Authorization": f"Bearer {tok}", **GOOD})
            assert r.status_code == 401, bad
        expired = _token(owner, b, expires_delta=timedelta(seconds=-5))
        r = await w.client.get("/__gw_probe/seen", headers={"Authorization": f"Bearer {expired}", **GOOD})
        assert r.status_code == 401
    finally:
        await _close(engine, w)


# ── every request reads the current line ────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_03_a_binding_that_is_not_confirmed_or_not_the_tokens_ends_the_session():
    engine, w = await _world()
    try:
        _probe(w)
        owner, _, org_id = await w.person(org=True)
        other = await w.add_member(org_id, role="member", name="Other")
        pending = await _binding(w, org_id=org_id, user_id=owner, confirmed=False, kind="self", max_role="owner")
        r = await _get(w, _token(owner, pending))
        assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), "a pending binding is no session"
        b = await _binding(w, org_id=org_id, user_id=owner, kind="self", max_role="owner")
        assert (await _get(w, _token(owner, b))).status_code == 200
        bid, host, pin, key, gen = b
        for name, tok in {
            "generation moved": _token(owner, b, generation=gen + 1),
            "generation lower": _token(owner, b, generation=gen - 1),
            "another host": _token(owner, b, host_id="host-b"),
            "another pin": _token(owner, b, pin_id="pin-x"),
            "another key": _token(owner, b, app_key_hash="cd" * 32),
            "another account": _token(other, b),
            "another binding": _token(owner, b, binding_id=str(uuid.uuid4())),
            "not a uuid": _token(owner, b, binding_id="nope"),
        }.items():
            r = await _get(w, tok)
            assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), name
        # the generation moves (the binding's own life) → the token made before it is over, the one made after is not
        await w.sql("UPDATE gateway_bindings SET generation = generation + 1 WHERE id = :i", i=bid)
        assert (await _get(w, _token(owner, b))).status_code == 401
        assert (await _get(w, _token(owner, (bid, host, pin, key, gen + 1)))).status_code == 200
        # revoked
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), revoked_reason = 'owner_phone', generation = generation + 1 WHERE id = :i", i=bid)
        assert (await _get(w, _token(owner, (bid, host, pin, key, gen + 2)))).status_code == 401
    finally:
        await _close(engine, w)


async def test_04_the_seat_and_the_account_are_read_every_time():
    engine, w = await _world()
    try:
        _probe(w)
        _, _, org_id = await w.person(org=True)
        a = await w.add_member(org_id, role="member", name="A")
        c = await w.add_member(org_id, role="member", name="C")
        ba, bc = await _binding(w, org_id=org_id, user_id=a), await _binding(w, org_id=org_id, user_id=c)
        assert (await _get(w, _token(a, ba))).status_code == 200 and (await _get(w, _token(c, bc))).status_code == 200
        await w.sql("UPDATE org_members SET deleted_at = now() WHERE org_id = :o AND user_id = :u", o=org_id, u=a)
        r = await _get(w, _token(a, ba))
        assert (r.status_code, _word(r)) == (401, "gateway_session_ended"), "a seat that ended ends the session even while the binding row still says confirmed"
        await w.sql("UPDATE users SET is_active = false WHERE id = :u", u=c)
        assert (await _get(w, _token(c, bc))).status_code == 401
    finally:
        await _close(engine, w)


async def test_05_a_demotion_is_the_next_requests_role_and_the_generation_does_not_move():
    engine, w = await _world()
    try:
        _probe(w)
        owner, owner_email, org_id = await w.person(org=True)
        tokens = await w.tokens(owner_email)
        # (5) the organization role goes down through the real route: the SAME token's next request has the new role
        a = await w.add_member(org_id, role="admin", name="A")
        pa = await _project(w, org_id, member_user=a, role="admin")
        ba = await _binding(w, org_id=org_id, user_id=a, project_id=pa, kind="self", max_role="owner")
        ta, gen = _token(a, ba), await _generation(w, ba[0])
        r = await _get(w, ta)
        assert (r.status_code, r.json()["role"], r.json()["project"], r.json()["org"]) == (200, "admin", str(pa), str(org_id)), r.text
        seat = (await w.sql("SELECT id FROM org_members WHERE org_id = :o AND user_id = :u", o=org_id, u=a)).scalar_one()
        r = await w.client.patch(f"/api/v2/org-members/{seat}", headers={"Authorization": f"Bearer {tokens['access_token']}"}, json={"role": "member"})
        assert r.status_code == 200, r.text
        r = await _get(w, ta)
        assert (r.status_code, r.json()["role"]) == (200, "member")
        assert await _generation(w, ba[0]) == gen, "(3) an organization demotion leaves the generation where it was"
        # and back up: the next request reads that too
        r = await w.client.patch(f"/api/v2/org-members/{seat}", headers={"Authorization": f"Bearer {tokens['access_token']}"}, json={"role": "admin"})
        assert r.status_code == 200, r.text
        assert (await _get(w, ta)).json()["role"] == "admin"
        # the project's grant is read each time as well: its own role never raises a plain member above the organization's
        m = await w.add_member(org_id, role="member", name="M")
        pm = await _project(w, org_id, member_user=m, role="admin")
        bm = await _binding(w, org_id=org_id, user_id=m, project_id=pm, kind="self", max_role="owner")
        tm, gen_m = _token(m, bm), await _generation(w, bm[0])
        assert (await _get(w, tm)).json()["role"] == "member"
        await w.sql("UPDATE project_access SET role = 'owner' WHERE project_id = :p", p=pm)
        assert (await _get(w, tm)).json()["role"] == "member"
        assert await _generation(w, bm[0]) == gen_m
    finally:
        await _close(engine, w)


async def test_06_a_project_the_person_lost_is_scope_forbidden_and_the_generation_stays():
    engine, w = await _world()
    try:
        _probe(w)
        _, _, org_id = await w.person(org=True)
        m = await w.add_member(org_id, role="member", name="M")
        pid = await _project(w, org_id, member_user=m, role="member")
        b = await _binding(w, org_id=org_id, user_id=m, project_id=pid)
        tok = _token(m, b)
        assert (await _get(w, tok)).status_code == 200
        gen = await _generation(w, b[0])
        await w.sql("DELETE FROM project_access WHERE project_id = :p", p=pid)
        r = await _get(w, tok)
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        assert await _generation(w, b[0]) == gen
        # the person is still in the organization and the binding lives: another project of theirs is another binding's business, not this one's
        # an org admin has the organization's floor on any project of it, so the project line alone does not end an admin's session
        adm = await w.add_member(org_id, role="admin", name="Adm")
        ba = await _binding(w, org_id=org_id, user_id=adm, project_id=pid, kind="self", max_role="owner")
        r = await _get(w, _token(adm, ba))
        assert (r.status_code, r.json()["role"]) == (200, "admin")
    finally:
        await _close(engine, w)


async def test_07_the_role_is_the_lowest_of_organization_project_and_the_bindings_max():
    engine, w = await _world()
    try:
        _probe(w)
        _, _, org_id = await w.person(org=True)
        seen = {}
        for name, (org_role, proj_role, max_role, want) in {
            "max_role caps": ("owner", "owner", "member", "member"),
            "project caps": ("owner", "member", "owner", "owner"),     # an org owner has the floor of the organization on the project: the project's `member` does not lower it
            "org caps": ("member", "admin", "owner", "member"),
            "all high": ("owner", "owner", "owner", "owner"),
            "admin max admin": ("admin", "owner", "admin", "admin"),
        }.items():
            u = await w.add_member(org_id, role=org_role, name=name)
            pid = await _project(w, org_id, member_user=u, role=proj_role)
            b = await _binding(w, org_id=org_id, user_id=u, project_id=pid, kind="self", max_role=max_role)
            r = await _get(w, _token(u, b))
            seen[name] = (r.status_code, r.json().get("role"))
            assert seen[name] == (200, want), (name, seen[name])
        # a binding without a project is the organization's: org role and max_role only
        u = await w.add_member(org_id, role="admin", name="no project")
        b = await _binding(w, org_id=org_id, user_id=u, kind="self", max_role="member")
        r = await _get(w, _token(u, b))
        assert (r.status_code, r.json()["role"], r.json()["project"]) == (200, "member", None)
    finally:
        await _close(engine, w)


# ── the upstream's headers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_08_the_headers_are_an_exact_set_and_a_missing_one_is_a_refusal():
    engine, w = await _world()
    try:
        _probe(w)
        owner, _, org_id = await w.person(org=True)
        b = await _binding(w, org_id=org_id, user_id=owner, kind="self", max_role="owner")
        tok = _token(owner, b)
        ok = {
            "the usual": GOOD,
            "same-origin mode": {**GOOD, "sec-fetch-mode": "same-origin"},
            **{f"dest {d}": {**GOOD, "sec-fetch-dest": d} for d in ("document", "script", "style", "image", "font")},
            "a document navigation (GET)": {**GOOD, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document"},
        }
        for name, h in ok.items():
            r = await _get(w, tok, headers=h)
            assert r.status_code == 200, (name, r.text)
        bad = {
            "no origin": {k: v for k, v in GOOD.items() if k != "origin"},
            "another origin": {**GOOD, "origin": "http://evil.example"},
            "origin with a path": {**GOOD, "origin": ORIGIN + "/"},
            "origin of another port": {**GOOD, "origin": "http://127.0.0.1:1"},
            "origin null": {**GOOD, "origin": "null"},
            "no site": {k: v for k, v in GOOD.items() if k != "sec-fetch-site"},
            "same-site": {**GOOD, "sec-fetch-site": "same-site"},
            "cross-site": {**GOOD, "sec-fetch-site": "cross-site"},
            "none": {**GOOD, "sec-fetch-site": "none"},
            "no mode": {k: v for k, v in GOOD.items() if k != "sec-fetch-mode"},
            "no-cors": {**GOOD, "sec-fetch-mode": "no-cors"},
            "websocket": {**GOOD, "sec-fetch-mode": "websocket"},
            "no dest": {k: v for k, v in GOOD.items() if k != "sec-fetch-dest"},
            "iframe": {**GOOD, "sec-fetch-dest": "iframe"},
            "worker": {**GOOD, "sec-fetch-dest": "worker"},
            "upper-case site": {**GOOD, "sec-fetch-site": "Same-Origin"},
        }
        for name, h in bad.items():
            r = await _get(w, tok, headers=h)
            assert (r.status_code, _word(r)) == (403, "bad_upstream_headers"), (name, r.status_code, r.text)
        # a header sent twice is a refusal, whichever comes first (`Headers.get` would answer with the first)
        for name, dup in (("origin", "http://evil.example"), ("origin", ORIGIN), ("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "no-cors"), ("sec-fetch-dest", "iframe")):
            r = await _get(w, tok, extra=[(name, dup)])
            assert (r.status_code, _word(r)) == (403, "bad_upstream_headers"), (name, dup)
            first = {k: v for k, v in GOOD.items() if k != name}
            r = await _get(w, tok, headers=first, extra=[(name, dup), (name, GOOD[name])])
            assert (r.status_code, _word(r)) == (403, "bad_upstream_headers"), ("evil first", name)
        # a navigation is a screen read: a change that claims to be one is refused
        r = await _get(w, tok, headers={**GOOD, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document"}, method="POST")
        assert (r.status_code, _word(r)) == (403, "bad_upstream_headers")
        # a refusal of the headers comes before the token is even read (a token of the gateway's kind whose signature is broken is still a 403 of the headers, not a 401)
        r = await _get(w, tok[:-3] + ("AAA" if not tok.endswith("AAA") else "BBB"), headers=bad["another origin"])
        assert (r.status_code, _word(r)) == (403, "bad_upstream_headers")
    finally:
        await _close(engine, w)


async def test_09_no_origin_configured_lets_no_gateway_session_in(monkeypatch):
    from app.core.config import settings

    engine, w = await _world()
    try:
        _probe(w)
        owner, _, org_id = await w.person(org=True)
        b = await _binding(w, org_id=org_id, user_id=owner, kind="self", max_role="owner")
        monkeypatch.setattr(settings, "gateway_upstream_origin", "")
        for h in (GOOD, {**GOOD, "origin": ""}):
            r = await _get(w, _token(owner, b), headers=h)
            assert (r.status_code, _word(r)) == (403, "bad_upstream_headers")
    finally:
        await _close(engine, w)


# ── the headers rule is for the gateway session only ────────────────────────────────────────────────────────────────────────────────────────────

async def test_10_a_persons_own_session_is_judged_as_before_whatever_the_headers_say():
    engine, w = await _world()
    try:
        _probe(w)
        _, owner_email, _ = await w.person(org=True)
        human = (await w.tokens(owner_email))["access_token"]
        for h in ({}, {"origin": "http://evil.example", "sec-fetch-site": "cross-site"}):
            r = await w.client.get("/__gw_probe/seen", headers={"Authorization": f"Bearer {human}", **h})
            assert r.status_code == 200 and r.json()["gateway"] is False
    finally:
        await _close(engine, w)


async def test_11_the_persons_cut_off_ends_a_gateway_session_too():
    """the per-user cut-off every access token is judged by (`auth_valid_after`, a forced reset) is judged here as well: a session made before it is over"""
    engine, w = await _world()
    try:
        _probe(w)
        _, _, org_id = await w.person(org=True)
        a = await w.add_member(org_id, role="member", name="A")
        c = await w.add_member(org_id, role="member", name="C")
        ba, bc = await _binding(w, org_id=org_id, user_id=a), await _binding(w, org_id=org_id, user_id=c)
        ta, tc = _token(a, ba), _token(c, bc)
        assert (await _get(w, ta)).status_code == 200 and (await _get(w, tc)).status_code == 200
        await w.sql("INSERT INTO auth_migrations (user_id, state, auth_valid_after) VALUES (:u, 'legacy', now() + interval '1 hour')", u=a)
        r = await _get(w, ta)
        assert r.status_code == 401
        await w.sql("INSERT INTO auth_migrations (user_id, state) VALUES (:u, 'reset_required')", u=c)
        assert (await _get(w, tc)).status_code == 401
    finally:
        await _close(engine, w)


async def test_12_a_project_that_is_deleted_or_not_of_the_bindings_organization_is_not_a_scope():
    engine, w = await _world()
    try:
        _probe(w)
        owner, _, org_id = await w.person(org=True)
        m = await w.add_member(org_id, role="member", name="M")
        pid = await _project(w, org_id, member_user=m, role="member")
        b = await _binding(w, org_id=org_id, user_id=m, project_id=pid)
        tok = _token(m, b)
        assert (await _get(w, tok)).status_code == 200
        # the project is soft-deleted and its grant row is still there (`get_project_role` reads grants, not the project)
        await w.sql("UPDATE projects SET deleted_at = now() WHERE id = :p", p=pid)
        assert (await w.sql("SELECT count(*) FROM project_access WHERE project_id = :p", p=pid)).scalar_one() == 1
        r = await _get(w, tok)
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
        await w.sql("UPDATE projects SET deleted_at = NULL WHERE id = :p", p=pid)
        assert (await _get(w, tok)).status_code == 200
        # a project of ANOTHER organization is no scope of this binding, whatever grants say
        _, _, other_org = await w.person(org=True)
        foreign = await _project(w, other_org)
        # …even when the person is an admin of that other organization (then `get_project_role` itself says «admin»; only the organization check refuses)
        from app.models.project import OrgMember
        async with w.Session() as sess:
            sess.add(OrgMember(id=uuid.uuid4(), org_id=other_org, user_id=m, role="admin"))
            await sess.commit()
        bf = await _binding(w, org_id=org_id, user_id=m, project_id=foreign)
        r = await _get(w, _token(m, bf))
        assert (r.status_code, _word(r)) == (403, "scope_forbidden")
    finally:
        await _close(engine, w)


async def test_13_a_gateway_session_is_refused_by_default_and_let_in_only_where_a_route_chose_it():
    """PO 12-18: a new kind of session must not be «allowed everywhere» by being an AuthContext — `get_current_user` (and every dependency built on it) refuses it with ONE word, before anything is read"""
    engine, w = await _world()
    try:
        _probe(w)
        owner, owner_email, org_id = await w.person(org=True)
        m = await w.add_member(org_id, role="member", name="M")
        b = await _binding(w, org_id=org_id, user_id=m)
        tok = _token(m, b)
        # the same valid session: an ordinary route says no, the routes that chose it say yes
        for method in ("GET", "POST"):
            r = await _get(w, tok, path="/__gw_probe/plain", method=method)
            assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed"), method
        assert (await _get(w, tok, path="/__gw_probe/seen")).status_code == 200
        assert (await _get(w, tok, path="/__gw_probe/only")).status_code == 200
        # refused before anything is read: a broken binding or a missing header on an ordinary route is the same one word
        await w.sql("UPDATE gateway_bindings SET state = 'revoked', revoked_at = now(), revoked_reason = 'owner_phone', generation = generation + 1 WHERE id = :b", b=b[0])
        r = await _get(w, tok, path="/__gw_probe/plain")
        assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed")
        r = await _get(w, tok, path="/__gw_probe/plain", headers={})
        assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed")
        # a person's own session is unaffected on every route
        human = (await w.tokens(owner_email))["access_token"]
        for path in ("/__gw_probe/plain", "/__gw_probe/seen"):
            r = await w.client.get(path, headers={"Authorization": f"Bearer {human}"})
            assert r.status_code == 200, path
        # the existing product routes: a gateway session is no way in (an allow-table route is chosen by S4b, none is yet)
        for path in ("/api/v2/org-members", "/api/v2/auth/me"):
            r = await _get(w, tok, path=path)
            assert (r.status_code, _word(r)) == (403, "gateway_route_not_allowed"), path
    finally:
        await _close(engine, w)


async def test_14_the_refusal_stands_on_two_layers_and_a_new_caller_gets_the_refusing_default(monkeypatch):
    """the resolver refuses a gateway token before it reads anything (and by DEFAULT: a caller that says nothing gets the refusal); `get_current_user` refuses a gateway result once more, so a resolver that answered with one is still refused"""
    from unittest.mock import AsyncMock

    from fastapi import HTTPException
    from fastapi.security import HTTPAuthorizationCredentials

    import app.dependencies.auth as auth_mod

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        b = await _binding(w, org_id=org_id, user_id=owner)
        tok = _token(owner, b)
        creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=tok)
        # layer 1, by default: no `allow_gateway` given
        with pytest.raises(HTTPException) as e:
            await auth_mod._resolve_current_user_auth_context(credentials=creds, x_agent_api_key=None, x_mcp_transport=None, request=None)
        assert (e.value.status_code, e.value.detail) == (403, "gateway_route_not_allowed")
        # layer 2: a resolver that returns a gateway context to a caller that did not choose it
        ctx = auth_mod.GatewayAuth(user_id=str(owner), email=None, claims={"app_metadata": {}}, org_id=str(org_id))
        monkeypatch.setattr(auth_mod, "_resolve_current_user_auth_context", AsyncMock(return_value=ctx))
        with pytest.raises(HTTPException) as e:
            await auth_mod.get_current_user(credentials=creds, x_agent_api_key=None, x_mcp_transport=None, request=None)
        assert (e.value.status_code, e.value.detail) == (403, "gateway_route_not_allowed")
        assert (await auth_mod.get_current_user_or_gateway(credentials=creds, x_agent_api_key=None, x_mcp_transport=None, request=None)) is ctx
    finally:
        await _close(engine, w)
