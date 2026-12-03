"""story 5125 — a refused sign-in / OAuth answer leaves ONE closed log line (`auth.outcome code=… status=…`).

Why: on the VM there is no request log (Cloud Run's was the only place a refused sign-in could be counted; Caddy's access log keeps no address and no URI, uvicorn's access lines are not shipped on purpose) and a wrong
password is written to the audit TABLE only. The prod login-error probe (infra/probe_prod_auth_errors.py) reads this line from the VM's container log. The line is CLOSED: a code constant and a number — never a value of the request.
"""
from __future__ import annotations

import importlib.util
import json
import logging
import re
from pathlib import Path

import pytest

from app.core.logging_config import JsonFormatter
from app.routers import auth as auth_router

REPO = Path(__file__).resolve().parents[2]
AUTH_PY = (REPO / "backend" / "app" / "routers" / "auth.py").read_text(encoding="utf-8")
SIGNUP_PY = (REPO / "backend" / "app" / "services" / "server_owner_setup.py").read_text(encoding="utf-8")
# the code constants the source answers with: `_err("CODE"` and `OAuthExchangeError("CODE"` — the same two places the probe builds its own closed list from
SITE = re.compile(r"(?:\b_err|\bOAuthExchangeError)\(\s*\"([A-Z][A-Z0-9_]{1,60})\"")


@pytest.fixture(autouse=True)
def _fresh_window():
    auth_router._outcome_window.clear()
    yield
    auth_router._outcome_window.clear()


class _Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def monotonic(self) -> float:
        return self.t


def _lines(caplog) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == "app.routers.auth" and r.getMessage().startswith("auth.outcome code=")]


@pytest.fixture
def probe():
    spec = importlib.util.spec_from_file_location("probe_prod_auth_errors_5125", REPO / "infra" / "probe_prod_auth_errors.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def test_a_refused_sign_in_answer_leaves_one_closed_warning_line(caplog):
    with caplog.at_level(logging.INFO, logger="app.routers.auth"):
        response = auth_router._err("INVALID_CREDENTIALS", "Invalid email or password", 401)
    assert response.status_code == 401
    lines = _lines(caplog)
    assert [r.getMessage() for r in lines] == ["auth.outcome code=INVALID_CREDENTIALS status=401"]
    assert lines[0].levelno == logging.WARNING
    assert lines[0].structured == {"event": "auth_outcome", "code": "INVALID_CREDENTIALS", "status": 401}


def test_the_json_line_the_agent_ships_carries_exactly_these_keys_and_nothing_of_the_request(caplog):
    with caplog.at_level(logging.INFO, logger="app.routers.auth"):
        auth_router._err("ACCOUNT_LOCKED", "Account locked. Try again in 42 seconds", 429)
    shipped = json.loads(JsonFormatter().format(_lines(caplog)[0]))
    assert shipped == {
        "severity": "WARNING", "message": "auth.outcome code=ACCOUNT_LOCKED status=429", "logger": "app.routers.auth",
        "event": "auth_outcome", "code": "ACCOUNT_LOCKED", "status": 429,
    }


def test_the_answers_text_is_never_logged_only_the_code_and_the_number(caplog):
    with caplog.at_level(logging.DEBUG):
        auth_router._err("INVALID_STATE", "someone@example.com used state=abc123 from 203.0.113.9", 400)
    text = " ".join(f"{r.getMessage()} {getattr(r, 'structured', '')}" for r in caplog.records)
    assert "someone@example.com" not in text and "abc123" not in text and "203.0.113.9" not in text
    assert [r.getMessage() for r in _lines(caplog)] == ["auth.outcome code=INVALID_STATE status=400"]


@pytest.mark.parametrize("code", ["USER_NOT_FOUND", "INVALID_TOKEN", "UNAUTHORIZED", "WRONG_PASSWORD", "TOKEN_REVOKED", "SOMETHING_NEW"])
def test_an_answer_outside_the_closed_list_leaves_no_line(caplog, code):
    with caplog.at_level(logging.DEBUG):
        response = auth_router._err(code, "x", 401)
    assert response.status_code == 401
    assert _lines(caplog) == []


def test_every_code_of_the_closed_list_is_one_the_source_really_answers_with():
    answered = set(SITE.findall(AUTH_PY)) | set(re.findall(r"\breturn\s+\"([A-Z][A-Z0-9_]{1,60})\"\s*,", SIGNUP_PY))  # + the sign-up refusals, whose code reaches `_err(refusal[0], …)` at run time
    stray = sorted(auth_router.AUTH_OUTCOME_CODES - answered)
    assert not stray, f"a code that no `_err(\"…\"` / `OAuthExchangeError(\"…\"` site answers with (a typo, or a removed answer): {stray}"


def test_the_probes_closed_list_contains_every_logged_code_so_none_is_folded_to_other(probe):
    assert auth_router.AUTH_OUTCOME_CODES <= probe.extract_be_codes(AUTH_PY) | probe.extract_signup_codes(SIGNUP_PY)


def test_the_list_is_the_sign_in_and_oauth_family_only():
    # not every answer of the router: a poll that answers 401 every page load (a logged-out visitor) must not become a log line per page
    assert {"INVALID_CREDENTIALS", "ACCOUNT_LOCKED", "INVALID_STATE", "OAUTH_NO_TOKEN"} <= auth_router.AUTH_OUTCOME_CODES
    assert not ({"UNAUTHORIZED", "INVALID_TOKEN", "TOKEN_REVOKED", "TOKEN_SUPERSEDED", "USER_NOT_FOUND"} & auth_router.AUTH_OUTCOME_CODES)


def test_the_helper_takes_no_request_and_no_message_so_it_cannot_log_one():
    import inspect

    assert list(inspect.signature(auth_router._note_auth_outcome).parameters) == ["code", "status_code"]


# ── the flood limit ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _suppressed(caplog) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.getMessage().startswith("auth.outcome suppressed ")]


def test_a_flood_of_one_code_writes_at_most_the_limit_a_minute_says_so_at_once_and_counts_the_rest(caplog, monkeypatch):
    monkeypatch.setattr(auth_router, "time", _Clock())
    limit = auth_router._OUTCOME_LINES_PER_MINUTE
    with caplog.at_level(logging.INFO, logger="app.routers.auth"):
        for _ in range(limit + 25):
            auth_router._err("INVALID_STATE", "x", 400)
    assert len(_lines(caplog)) == limit
    # the first answer past the limit wrote ONE line right then (count=1) — a flood that stops dead is still visible; the other 24 are counted, written when the minute turns
    assert [r.getMessage() for r in _suppressed(caplog)] == ["auth.outcome suppressed code=INVALID_STATE count=1"]
    assert auth_router._outcome_window["INVALID_STATE"][2] == 24


def test_the_next_minutes_first_answer_writes_the_counted_rest_then_its_own_line(caplog, monkeypatch):
    clock = _Clock()
    monkeypatch.setattr(auth_router, "time", clock)
    limit = auth_router._OUTCOME_LINES_PER_MINUTE
    with caplog.at_level(logging.INFO, logger="app.routers.auth"):
        for _ in range(limit + 7):
            auth_router._err("INVALID_STATE", "x", 400)
        clock.t += 61
        auth_router._err("INVALID_STATE", "x", 400)
    summary = _suppressed(caplog)
    assert [r.getMessage() for r in summary] == ["auth.outcome suppressed code=INVALID_STATE count=1", "auth.outcome suppressed code=INVALID_STATE count=6"]  # 1 + 6 = the 7 past the limit, none twice
    assert all(r.levelno == logging.WARNING for r in summary)
    assert json.loads(JsonFormatter().format(summary[1])) == {
        "severity": "WARNING", "message": "auth.outcome suppressed code=INVALID_STATE count=6", "logger": "app.routers.auth",
        "event": "auth_outcome_suppressed", "code": "INVALID_STATE", "count": 6,
    }
    assert len(_lines(caplog)) == limit + 1  # the kept lines of the first minute + this minute's own first line
    assert auth_router._outcome_window["INVALID_STATE"] == [int(clock.t // 60), 1, 0, 0]


def test_exactly_the_limit_is_not_a_flood(caplog, monkeypatch):
    monkeypatch.setattr(auth_router, "time", _Clock())
    with caplog.at_level(logging.INFO, logger="app.routers.auth"):
        for _ in range(auth_router._OUTCOME_LINES_PER_MINUTE):
            auth_router._err("INVALID_STATE", "x", 400)
    assert len(_lines(caplog)) == auth_router._OUTCOME_LINES_PER_MINUTE
    assert _suppressed(caplog) == []


def test_the_limit_is_per_code_one_flooded_code_does_not_hide_another(caplog, monkeypatch):
    monkeypatch.setattr(auth_router, "time", _Clock())
    with caplog.at_level(logging.INFO, logger="app.routers.auth"):
        for _ in range(auth_router._OUTCOME_LINES_PER_MINUTE + 10):
            auth_router._err("INVALID_STATE", "x", 400)
        auth_router._err("INVALID_CREDENTIALS", "x", 401)
    assert [r.getMessage() for r in _lines(caplog)][-1] == "auth.outcome code=INVALID_CREDENTIALS status=401"


def test_a_quiet_minute_writes_no_summary(caplog, monkeypatch):
    clock = _Clock()
    monkeypatch.setattr(auth_router, "time", clock)
    with caplog.at_level(logging.INFO, logger="app.routers.auth"):
        auth_router._err("INVALID_STATE", "x", 400)
        clock.t += 61
        auth_router._err("INVALID_STATE", "x", 400)
    assert _suppressed(caplog) == []
    assert len(_lines(caplog)) == 2


def test_the_limit_is_a_small_number_and_the_state_holds_only_codes_and_counts():
    assert 1 <= auth_router._OUTCOME_LINES_PER_MINUTE <= 600
    auth_router._err("INVALID_STATE", "someone@example.com", 400)
    assert set(auth_router._outcome_window) == {"INVALID_STATE"}
    assert all(isinstance(n, int) for n in auth_router._outcome_window["INVALID_STATE"])


# ── the list is complete for the handlers it is about ────────────────────────────────────────────────────────────────────────

# answers of the sign-in handlers that are NOT failures (a step being asked for) — named here so that leaving a code out of the list is always a choice, never an oversight
NOT_FAILURES = frozenset({"TOTP_REQUIRED"})
HANDLERS = ("login", "oauth_callback", "oauth_link_callback")


def _constant_codes(node) -> set[str]:
    import ast

    out: set[str] = set()
    for call in ast.walk(node):
        if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id in ("_err", "OAuthExchangeError") and call.args:
            first = call.args[0]
            if isinstance(first, ast.Constant) and isinstance(first.value, str):
                out.add(first.value)
    return out


def test_every_constant_code_the_sign_in_and_oauth_handlers_answer_with_is_listed_or_named_as_not_a_failure():
    """the other half of the list test: the list must not MISS a refusal (a valid OAuth identity with an unverified e-mail answered OAUTH_EMAIL_NOT_VERIFIED and left no line — found by codex)"""
    import ast

    tree = ast.parse(AUTH_PY)
    seen: dict[str, set[str]] = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in HANDLERS:
            seen[node.name] = _constant_codes(node)
    assert set(seen) == set(HANDLERS), "a handler this test reads was renamed or removed"
    for name, codes in seen.items():
        missing = sorted(codes - auth_router.AUTH_OUTCOME_CODES - NOT_FAILURES)
        assert not missing, f"{name} answers with {missing}: add each to AUTH_OUTCOME_CODES (a sign-in / OAuth refusal) or to NOT_FAILURES here (with the reason)"


def test_the_code_exchange_errors_are_all_listed():
    import ast

    exchange = _constant_codes(ast.parse(AUTH_PY))  # every `_err("…")` / `OAuthExchangeError("…")` of the module
    for code in ("OAUTH_TOKEN_EXCHANGE_FAILED", "OAUTH_NO_TOKEN", "OAUTH_USERINFO_FAILED"):
        assert code in exchange and code in auth_router.AUTH_OUTCOME_CODES


def test_the_dynamic_signup_refusal_codes_are_listed_too():
    """`_err(refusal[0], …)` passes the code of `server_owner_setup.signup_refusal` at run time — the AST test above cannot see a non-literal, so the helper's own codes are read here"""
    import ast

    path = REPO / "backend" / "app" / "services" / "server_owner_setup.py"
    tree = ast.parse(path.read_text(encoding="utf-8"))
    codes: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == "signup_refusal":
            for ret in ast.walk(node):
                if isinstance(ret, ast.Return) and isinstance(ret.value, ast.Tuple) and ret.value.elts and isinstance(ret.value.elts[0], ast.Constant):
                    codes.add(ret.value.elts[0].value)
    assert codes, "signup_refusal returns no (code, message) pair any more — this test reads the wrong thing"
    assert codes <= auth_router.AUTH_OUTCOME_CODES, sorted(codes - auth_router.AUTH_OUTCOME_CODES)


def test_a_logging_failure_never_turns_the_answer_into_an_error(monkeypatch):
    """the line is best effort (codex 5125): a handler or filter that raises must leave the 4xx answer as it was"""
    def boom(*args, **kwargs):
        raise RuntimeError("a handler failed")

    monkeypatch.setattr(auth_router.logger, "warning", boom)
    response = auth_router._err("INVALID_STATE", "x", 400)
    assert response.status_code == 400
    assert json.loads(response.body)["error"]["code"] == "INVALID_STATE"


def test_a_step_that_is_asked_for_is_not_logged_as_a_refusal(caplog):
    assert not (NOT_FAILURES & auth_router.AUTH_OUTCOME_CODES)
    with caplog.at_level(logging.DEBUG):
        auth_router._err("TOTP_REQUIRED", "TOTP code required", 403)
    assert _lines(caplog) == []
