"""story 5118 — a test never reads the REAL Google credentials of the machine it runs on (tests/_no_real_credentials.py · conftest `_no_real_google_credentials`).

The measured defect: five tests (s22 status transition ×2 · hypotheses router ×2 · hypothesis service ×1) reached a REAL `google.auth.default()` through `embed_text`
and failed on a computer whose application-default-credentials file is present but whose human login has run out (the real gcloud was started; Vertex said
«Reauthentication is needed») — and passed on CI, where nothing is found. These tests pin what makes them machine-independent.
"""
from __future__ import annotations

import os
from unittest.mock import MagicMock, patch

import google.auth
import pytest
from google.auth.exceptions import DefaultCredentialsError

from tests import _no_real_credentials


def test_google_auth_default_says_no_credentials_and_names_the_rule():
    with pytest.raises(DefaultCredentialsError, match="story 5118"):
        google.auth.default()


def test_apply_takes_a_variable_that_was_set_away_and_refuses_the_lookup(monkeypatch):
    # a developer's shell has the variable set BEFORE the test starts: `embedding_client.has_credentials` believes that variable alone and goes on to a real Vertex client
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", "/somebody/real/creds.json")
    monkeypatch.setattr(google.auth, "default", lambda *a, **k: (object(), "a-real-project"))
    _no_real_credentials.apply(monkeypatch)
    assert "GOOGLE_APPLICATION_CREDENTIALS" not in os.environ
    with pytest.raises(DefaultCredentialsError, match="story 5118"):
        google.auth.default()


def test_the_embedding_client_answers_none_without_any_vertex_client(monkeypatch):
    """the path of the five failing tests, in miniature, on ANY machine: first the developer's computer is made (a shell variable set · an ADC file that loads), then what the autouse fixture does
    for every test (`apply`) — `embed_text` is `None` at once and no Vertex client is ever built. Without `apply` (or with half of it) `has_credentials` is true here and the mocked client IS built."""
    from app.services import embedding_client

    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", "/somebody/real/creds.json")
    monkeypatch.setattr(google.auth, "default", lambda *a, **k: (object(), "a-real-project"))
    _no_real_credentials.apply(monkeypatch)
    with patch("google.genai.Client") as client_cls:
        assert embedding_client.has_credentials() is False
        assert embedding_client.embed_text("a statement to embed") is None
        client_cls.assert_not_called()


def test_a_test_of_credentials_can_still_patch_them_and_its_patch_is_undone_first():
    from app.services import embedding_client

    with patch("google.auth.default", return_value=(MagicMock(), "a-project")):
        assert embedding_client._has_adc() is True
    assert embedding_client._has_adc() is False
    with pytest.raises(DefaultCredentialsError, match="story 5118"):
        google.auth.default()
