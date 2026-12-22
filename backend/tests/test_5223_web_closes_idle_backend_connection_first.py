"""[SID:5223] the web server must close an idle backend connection before uvicorn does.

A POST sent down a connection uvicorn is closing at that moment never reaches the backend, and the user sees a 503. The web server's number lives in
apps/web/src/lib/server-dispatcher.ts, uvicorn's is its own default unless a start command says otherwise. This test reads both, so either side moving past the
other turns it red. The desktop app's start command is in another repository and is not read here; it passes no keep-alive option, so the default applies to it too.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest
import uvicorn

_ROOT = Path(__file__).resolve().parents[2]
_DISPATCHER = _ROOT / "apps/web/src/lib/server-dispatcher.ts"
START_COMMANDS = ("backend/Dockerfile", "docker-compose.yml", "backend/scripts/deploy_realtime_gce.sh", "package.json", ".github/workflows/ci.yml")
MARGIN_S = 1.5  # the web server's close timer can fire late when it is busy


def _web_idle_close_s() -> float:
    m = re.findall(r"(?m)^export const BFF_DIRECT_KEEPALIVE_MS = ([\d_]+);$", _DISPATCHER.read_text())
    assert len(m) == 1, f"BFF_DIRECT_KEEPALIVE_MS not found once in {_DISPATCHER.name}: {m}"
    return int(m[0].replace("_", "")) / 1000


def _backend_idle_close_s(text: str) -> float:
    """the smallest idle close this start command can give: its option, its environment variable, or uvicorn's default"""
    given = re.findall(r"(?:--timeout-keep-alive|UVICORN_TIMEOUT_KEEP_ALIVE)[\"'\s,=:]+(\d+)", text)
    named = len(re.findall(r"--timeout-keep-alive|UVICORN_TIMEOUT_KEEP_ALIVE", text))
    assert named == len(given), "a keep-alive setting whose value this test cannot read"
    return min((float(g) for g in given), default=float(uvicorn.Config("x:y").timeout_keep_alive))


@pytest.mark.parametrize("path", START_COMMANDS)
def test_the_web_server_closes_first(path: str) -> None:
    text = (_ROOT / path).read_text()
    assert "uvicorn" in text, f"{path} no longer starts uvicorn - update START_COMMANDS"
    assert _web_idle_close_s() + MARGIN_S <= _backend_idle_close_s(text), f"{path}: the backend may close an idle connection before the web server does"


def test_the_web_server_still_reuses_a_warm_connection() -> None:
    assert _web_idle_close_s() >= 1.0


@pytest.mark.parametrize(("text", "want"), [
    ('CMD ["uvicorn", "a:b", "--timeout-keep-alive", "2"]', 2.0),
    ("uvicorn a:b --timeout-keep-alive=3", 3.0),
    ("UVICORN_TIMEOUT_KEEP_ALIVE: \"4\"", 4.0),
    ("uvicorn a:b", 5.0),
])
def test_the_reader_sees_every_way_of_setting_it(text: str, want: float) -> None:
    assert _backend_idle_close_s(text) == want
