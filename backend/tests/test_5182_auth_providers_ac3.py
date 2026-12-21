"""story 5182 AC3 — the sign-in / sign-up pages draw Google's button only when Google sign-in really works on THIS server.
This file pins the server's answer: `GET /api/v2/auth/providers` says true for a provider only when its settings are all there (read from the server's own settings), says nothing of the values,
and needs no sign-in (the pages ask before anyone is signed in)."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app


def _ask() -> dict:
    with TestClient(app) as c:
        resp = c.get("/api/v2/auth/providers")  # no cookie · no header: a public question
    assert resp.status_code == 200
    return resp.json()["data"]


@pytest.fixture
def blank(monkeypatch):
    for name in ("google_client_id", "google_client_secret", "apple_services_id", "apple_team_id", "apple_key_id", "apple_private_key"):
        monkeypatch.setattr(settings, name, "", raising=False)


def test_a_server_with_no_google_settings_says_false(blank):
    assert _ask() == {"google": False, "apple": False}


def test_google_needs_the_id_and_the_secret_both(blank, monkeypatch):
    monkeypatch.setattr(settings, "google_client_id", "id-only", raising=False)
    assert _ask()["google"] is False
    monkeypatch.setattr(settings, "google_client_secret", "   ", raising=False)  # blanks are not a secret
    assert _ask()["google"] is False
    monkeypatch.setattr(settings, "google_client_secret", "the-secret", raising=False)
    assert _ask()["google"] is True


def test_apple_needs_all_four_pieces(blank, monkeypatch):
    for name in ("apple_services_id", "apple_team_id", "apple_key_id"):
        monkeypatch.setattr(settings, name, "x", raising=False)
        assert _ask()["apple"] is False  # the private key is still missing
    monkeypatch.setattr(settings, "apple_private_key", "-----BEGIN PRIVATE KEY-----", raising=False)
    assert _ask()["apple"] is True


def test_the_answer_carries_no_setting_value(blank, monkeypatch):
    monkeypatch.setattr(settings, "google_client_id", "SECRET-LOOKING-ID-123", raising=False)
    monkeypatch.setattr(settings, "google_client_secret", "SECRET-LOOKING-SECRET-456", raising=False)
    with TestClient(app) as c:
        text = c.get("/api/v2/auth/providers").text
    assert "SECRET-LOOKING" not in text
    assert set(_ask()) == {"google", "apple"}
