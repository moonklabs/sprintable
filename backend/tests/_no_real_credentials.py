"""story 5118 — a test never reads the REAL Google credentials of the machine it runs on.

Why: `google.auth.default()` looks for credentials in the order environment file → the user's application-default-credentials file (`gcloud auth
application-default login`) → the gcloud project → the metadata server. On the CI runner none of them exists, so the app code that asks (`embedding_client`
→ `embed_text` on the loop-briefing and hypothesis-draft paths; also `llm_client`, `ga4_client`, `play_integrity`) gets «no credentials» and answers `None` at once.
On a developer's computer that has the file but whose human login has run out, google-auth "finds" credentials, asks `gcloud config get project` (a process of
the real gcloud) and Vertex answers «Reauthentication is needed»: five tests (`test_e_loop_ledger_s22_status_transition` ×2 · `test_hypotheses_router` ×2 ·
`test_hypothesis_service` ×1 — measured over the whole non-destructive suite, 17 340 tests, by recording every real `google.auth.default()` call) failed there and
passed on CI, and which way a run went depended on whether somebody's login was alive. The app code is right (in production the metadata server answers) — the test
must not depend on the machine.

What: for every test (the autouse fixture `_no_real_google_credentials` in conftest.py) `google.auth.default` is replaced by a function that raises the same
`DefaultCredentialsError` CI sees — with the name of this story in its text, so the next person finds the rule by the message — and the environment variable
`GOOGLE_APPLICATION_CREDENTIALS` is taken away (`embedding_client.has_credentials` believes that variable alone and goes on to a real Vertex client).
A test that WANTS credentials patches `google.auth.default` (or sets the variable) itself, inside the test: its patch is laid over this one and is undone first.

Reach (said plainly): this replaces `google.auth.default` — the one call the recording found — and nothing else. A path that opens a service-account file by itself
(`service_account.Credentials.from_service_account_file`) or a Google client that holds its own reference to the function is outside what the recording measured; the
recording found none among the 17 340 tests, and a new one is caught by `_no_real_network` (a real request or a real `gcloud` process fails its test, naming it).
"""
from __future__ import annotations

MESSAGE = (
    "story 5118 · 시험은 진짜 자격을 읽지 않는다 · 자격을 시험하려면 그 시험 안에서 patch "
    "(google.auth.default · GOOGLE_APPLICATION_CREDENTIALS) — tests never read the machine's real Google credentials; "
    "to test credentials, patch them inside that test"
)


def refuse(*args, **kwargs):
    """what `google.auth.default` is during a test: «no credentials» — exactly the answer of a CI runner"""
    from google.auth.exceptions import DefaultCredentialsError

    raise DefaultCredentialsError(MESSAGE)


def apply(monkeypatch) -> None:
    """take the real credentials away from ONE test (undone by `monkeypatch` when the test ends)"""
    import google.auth

    monkeypatch.setattr(google.auth, "default", refuse)
    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS", raising=False)
