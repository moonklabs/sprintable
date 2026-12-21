"""story 5205 AC1 — the sign-in START address (`GET /api/v2/auth/oauth/{provider}/authorize`) sends nobody to a provider this server does not use.
It used to build the provider's address with an EMPTY client id when the server's settings were blank, so a person who came by it directly (a typed address · an old bookmark) met the provider's error page.
Now it asks the SAME judgement the sign-in / sign-up pages ask (`GET /api/v2/auth/providers` → `_provider_configured`): no second list. This file pins both the answer and that the two agree."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app

GOOGLE = ("google_client_id", "google_client_secret")
APPLE = ("apple_services_id", "apple_team_id", "apple_key_id", "apple_private_key")


@pytest.fixture
def blank(monkeypatch):
    for name in GOOGLE + APPLE:
        monkeypatch.setattr(settings, name, "", raising=False)


def _start(provider: str):
    with TestClient(app) as c:
        return c.get(f"/api/v2/auth/oauth/{provider}/authorize")


def _providers() -> dict:
    with TestClient(app) as c:
        return c.get("/api/v2/auth/providers").json()["data"]


def _says_not_used(resp) -> None:
    assert resp.status_code == 404
    body = resp.json()
    assert body["error"]["code"] == "PROVIDER_NOT_CONFIGURED"
    assert "does not use" in body["error"]["message"]
    assert "accounts.google.com" not in resp.text and "client_id" not in resp.text  # nothing of the provider's address in the answer


# (settings set, the server really has Google sign-in) — the four cases of the story
GOOGLE_CASES = [
    ("none", {}, False),
    ("id only", {"google_client_id": "the-id"}, False),
    ("secret only", {"google_client_secret": "the-secret"}, False),
    ("blank secret is none", {"google_client_id": "the-id", "google_client_secret": "   "}, False),
    ("both", {"google_client_id": "the-id", "google_client_secret": "the-secret"}, True),
]


@pytest.mark.parametrize("label,given,works", GOOGLE_CASES, ids=[c[0] for c in GOOGLE_CASES])
def test_google_start_address_follows_the_one_judgement(blank, monkeypatch, label, given, works):
    for name, value in given.items():
        monkeypatch.setattr(settings, name, value, raising=False)
    resp = _start("google")
    if works:
        assert resp.status_code == 200
        url = resp.json()["data"]["url"]
        assert url.startswith("https://accounts.google.com/") and "client_id=the-id" in url
        assert "the-secret" not in url  # the secret is never part of the start address
    else:
        _says_not_used(resp)
    # the screens' question and the start address say the same thing (never two lists)
    assert _providers()["google"] is works
    assert (resp.status_code == 200) is _providers()["google"]


def test_apple_start_address_is_held_to_the_same_judgement(blank, monkeypatch):
    _says_not_used(_start("apple"))
    for name in APPLE[:-1]:
        monkeypatch.setattr(settings, name, "x", raising=False)
        _says_not_used(_start("apple"))  # the private key is still missing
    monkeypatch.setattr(settings, "apple_private_key", "-----BEGIN PRIVATE KEY-----", raising=False)
    resp = _start("apple")
    assert resp.status_code == 200 and "appleid.apple.com" in resp.json()["data"]["url"]
    assert _providers()["apple"] is True


def test_a_provider_the_server_does_not_know_is_still_the_old_answer(blank):
    resp = _start("github")
    assert resp.status_code == 400 and resp.json()["error"]["code"] == "INVALID_PROVIDER"  # unchanged (story 2155)


def test_the_start_address_reads_the_providers_judgement_not_its_own_copy():
    """read from the syntax tree, not the text: a comment that names the call must not count"""
    import ast
    import inspect
    import textwrap

    from app.routers import auth

    fn = ast.parse(textwrap.dedent(inspect.getsource(auth.oauth_authorize))).body[0]
    # a TOP-LEVEL statement of the route (not inside a nested function / branch), that answers with a return, and that stands before the provider's address is built
    top = fn.body
    guards = [
        i for i, n in enumerate(top)
        if isinstance(n, ast.If) and isinstance(n.test, ast.UnaryOp) and isinstance(n.test.op, ast.Not)
        and isinstance(n.test.operand, ast.Call) and getattr(n.test.operand.func, "id", "") == "_provider_configured"
        and isinstance(n.body[0], ast.Return)  # the guard answers at once (no raise / dead code ahead of the return)
    ]
    assert len(guards) == 1, "the route must keep ONE top-level `if not _provider_configured(...): return` guard"
    uses = [i for i, n in enumerate(top) if isinstance(n, ast.Assign) and any(getattr(t, "id", "") == "cfg" for t in n.targets)]
    assert uses, "the route no longer reads the provider's config in a top-level `cfg = ...` — update this check with the refactor"
    assert guards[0] < uses[0], "the guard must stand before the provider's config is read"
    assert not any(isinstance(n, (ast.Return, ast.Raise)) for n in top[: guards[0]]), "nothing may return or raise before the guard (it would be unreachable)"
    names = {n.attr for n in ast.walk(fn) if isinstance(n, ast.Attribute)}
    assert "google_client_id" not in names and "google_client_secret" not in names  # no second list inside the route
