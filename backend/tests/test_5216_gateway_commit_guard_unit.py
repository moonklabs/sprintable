"""story 5216 (S5) — the commit-time check and the stream timer, pinned where no database is needed.

  01 every WRITE route a gateway session may call carries `gateway_commit_guard` (a new write route that takes `get_current_user_or_gateway` without it is RED);
  02 a commit that REFUSES (HTTPException from the session's commit) is answered as that refusal by the middleware that commits before the response — not as a failed commit (500);
  03 `install_commit_guard` is for a gateway session only, once per session, and asks the line only when the session has written;
  04 the stream's timer is at most 5 seconds (design §4.4④ · AC5)."""
from __future__ import annotations

import asyncio
import uuid
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _dependency_calls(dependant):
    out = set()
    for d in dependant.dependencies:
        out.add(d.call)
        out |= _dependency_calls(d)
    return out


def test_01_every_write_route_of_a_gateway_session_carries_the_commit_guard():
    from app.dependencies.auth import gateway_commit_guard, get_current_user_or_gateway, get_gateway_auth
    from app.main import app

    seen_write_routes = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        calls = _dependency_calls(route.dependant)
        if not ({get_current_user_or_gateway, get_gateway_auth} & calls):
            continue
        if set(route.methods) - {"GET", "HEAD", "OPTIONS"}:
            seen_write_routes.append((sorted(route.methods), route.path))
            assert gateway_commit_guard in calls, f"a write route a gateway session may call without the commit guard: {route.methods} {route.path}"
    # the write lines of the allow table that exist today: three of the conversation lines (S4b), the four story lines (B2) and the three doc lines (C2)
    assert sorted(p for _m, p in seen_write_routes) == sorted([
        "/api/v2/conversations/{conversation_id}/attachments",      # story 5215: a second computer's picture
        "/api/v2/conversations/{conversation_id}/messages",
        "/api/v2/conversations/{conversation_id}/messages/{message_id}/blocks/{block_index}/answer",
        "/api/v2/conversations/{conversation_id}/read",
        "/api/v2/stories",
        "/api/v2/stories/{id}",
        "/api/v2/stories/{id}/status",
        "/api/v2/stories/{id}/comments",
        "/api/v2/docs",
        "/api/v2/docs/{id}",
        "/api/v2/docs/{id}/comments",
        "/api/v2/agents/{agent_id}/api-keys",                      # story 5236 P2: make = replace (round 1 asks, round 2 acts)
        "/api/v2/agents/{agent_id}/api-keys/{key_id}",             # story 5236 P2: end one key
    ]), seen_write_routes


def test_04_the_gateway_stream_timer_is_at_most_five_seconds():
    from app.routers import events
    from app.services.stream_access import GATEWAY_RECHECK_MAX_SEC

    assert GATEWAY_RECHECK_MAX_SEC <= 5.0
    assert events._GATEWAY_RECHECK_SEC <= 5.0


class _FakeSession:
    """what the commit-before-response middleware reads of a session: `info` · `new` · `dirty` · `deleted` · `commit` · `rollback`"""

    def __init__(self, refuse: HTTPException | None) -> None:
        self.info = {"commit_before_response_wrote": True}
        self.new, self.dirty, self.deleted = [], [], []
        self.refuse, self.rolled_back, self.committed = refuse, 0, 0

    async def commit(self):
        if self.refuse is not None:
            raise self.refuse
        self.committed += 1

    async def rollback(self):
        self.rolled_back += 1


def _mini_app(session: _FakeSession) -> FastAPI:
    from app.core.commit_before_response import CommitBeforeResponseMiddleware, register_request_session

    app = FastAPI()

    @app.exception_handler(HTTPException)
    async def _http(request, exc):                       # (the app's own handler wraps the word the way main.py does — here: just the word)
        return JSONResponse({"error": {"message": exc.detail}}, status_code=exc.status_code)

    async def _unhandled(request, exc):
        return JSONResponse({"error": {"message": "unhandled"}}, status_code=500)

    @app.post("/w")
    async def w():
        register_request_session(session)
        return {"ok": True}

    app.add_middleware(CommitBeforeResponseMiddleware, error_handler=_unhandled)
    return app


async def test_02_a_refused_commit_is_answered_as_the_refusal_not_as_a_failed_commit():
    s = _FakeSession(HTTPException(status_code=403, detail="scope_forbidden"))
    async with AsyncClient(transport=ASGITransport(app=_mini_app(s)), base_url="http://t") as c:
        r = await c.post("/w")
    assert (r.status_code, r.json()["error"]["message"]) == (403, "scope_forbidden")
    assert s.rolled_back >= 1 and s.committed == 0
    # a plain failure of the commit stays what it was: the unhandled-error answer
    s2 = _FakeSession(None)
    s2.refuse = RuntimeError("disk")
    async with AsyncClient(transport=ASGITransport(app=_mini_app(s2)), base_url="http://t") as c:
        r = await c.post("/w")
    assert (r.status_code, r.json()["error"]["message"]) == (500, "unhandled")


async def test_03_the_guard_is_for_a_gateway_session_once_and_asks_only_when_something_was_written(monkeypatch):
    from app.dependencies.auth import AuthContext, GatewayAuth
    from app.services import gateway_scope, gateway_session

    asked = []

    async def fake_recheck(db, auth, *, at_commit=False):
        asked.append(at_commit)

    monkeypatch.setattr(gateway_session, "recheck", fake_recheck)

    def sess(wrote: bool):
        s = SimpleNamespace(info={"commit_before_response_wrote": wrote}, new=[], dirty=[], deleted=[], commits=0)

        async def commit():
            s.commits += 1

        async def rollback():
            pass

        s.commit, s.rollback = commit, rollback
        return s

    gw = GatewayAuth(user_id=str(uuid.uuid4()), email=None, claims={}, org_id=str(uuid.uuid4()), binding_id=uuid.uuid4(), generation=2, project_id=None, role="member", token_claims={"sub": "x", "gw": {}})
    person = AuthContext(user_id=str(uuid.uuid4()), email=None, claims={}, org_id=str(uuid.uuid4()))

    # a person's session (or a key): untouched — the method is the session's own
    p = sess(True)
    original = p.commit
    gateway_scope.install_commit_guard(p, person)
    assert p.commit is original and gateway_scope.GUARD_KEY not in p.info

    # a gateway session that wrote: the line is asked, AT COMMIT, before the session's own commit
    g = sess(True)
    gateway_scope.install_commit_guard(g, gw)
    gateway_scope.install_commit_guard(g, gw)           # once per session
    await g.commit()
    assert asked == [True] and g.commits == 1

    # a gateway session that wrote nothing: nothing to protect, nothing asked
    asked.clear()
    r = sess(False)
    gateway_scope.install_commit_guard(r, gw)
    await r.commit()
    assert asked == [] and r.commits == 1

    # a refusal: the word of the refusal, the session rolled back, NOT committed
    async def refusing(db, auth, *, at_commit=False):
        raise gateway_session.GatewaySessionRefused("scope_forbidden", 403)

    monkeypatch.setattr(gateway_session, "recheck", refusing)
    rolled = []
    x = sess(True)

    async def rb():
        rolled.append(1)

    x.rollback = rb
    gateway_scope.install_commit_guard(x, gw)
    with pytest.raises(HTTPException) as e:
        await x.commit()
    assert (e.value.status_code, e.value.detail) == (403, "scope_forbidden") and rolled == [1] and x.commits == 0


async def test_05_a_session_that_cannot_say_what_it_is_has_nothing_to_be_read_against():
    """`recheck` of a gateway auth without the token's own claims is a refusal (`gateway_session_ended`), never a pass — and it does not touch the database"""
    from app.dependencies.auth import GatewayAuth
    from app.services import gateway_session as gs

    gw = GatewayAuth(user_id=str(uuid.uuid4()), email=None, claims={}, org_id=str(uuid.uuid4()), binding_id=uuid.uuid4(), generation=2, project_id=None, role="member", token_claims=None)
    for at_commit in (False, True):
        with pytest.raises(gs.GatewaySessionRefused) as e:
            await gs.recheck(None, gw, at_commit=at_commit)
        assert (e.value.word, e.value.status_code) == (gs.ENDED, 401)


async def test_06_a_gateway_recheck_that_cannot_read_the_line_closes_the_stream_a_person_seat_skips_one_check():
    """PO 12-19: «ended within 5 s of a revoke» is the gateway stream's promise — a check that fails (database error / timeout) answers «close», not «same line»; the closing is a plain end (no
    access_revoked word); a PERSON's seat recheck is untouched (it skips one failed check, test_4774)."""
    from unittest.mock import AsyncMock

    from sqlalchemy.exc import OperationalError

    from app.routers import events
    from app.services import stream_access as sa

    auth = type("A", (), {"binding_id": uuid.uuid4()})()
    for error in (OperationalError("select", {}, Exception("db down")), TimeoutError()):
        assert await sa.gateway_line_ended(auth, db_check=AsyncMock(side_effect=error)) == sa.GATEWAY_RECHECK_FAILED
        assert await sa.GatewayRecheck(auth, db_check=AsyncMock(side_effect=error)).due(0) == sa.GATEWAY_RECHECK_FAILED
    assert await sa.gateway_line_ended(auth, db_check=AsyncMock(return_value=None)) is None
    with pytest.raises(ValueError):                                  # a bug is a bug: not turned into a close
        await sa.gateway_line_ended(auth, db_check=AsyncMock(side_effect=ValueError("a bug in the check")))
    assert events._access_revoked_frame(sa.GATEWAY_RECHECK_FAILED) == ""
    assert events._access_revoked_frame("gateway_session_ended").startswith("event: access_revoked")
    assert await sa.person_seat_revoked(str(uuid.uuid4()), str(uuid.uuid4()), db_check=AsyncMock(side_effect=TimeoutError())) is None

