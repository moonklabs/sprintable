"""Harness P1 — mechanical rules that used to live only as AGENTS.md prose."""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sid = _load("check_sid_link", ROOT / "scripts" / "check_sid_link.py")
checks = _load("pr_checks_blocking", ROOT / "scripts" / "pr_checks_blocking.py")


def test_root_claude_md_imports_agents_md():
    text = (ROOT / "CLAUDE.md").read_text(encoding="utf-8")
    assert text.splitlines()[0] == "@AGENTS.md"


def test_sid_link_regex_matches_verdict_capture():
    from app.services.verdict_capture import _SID_RE

    assert sid.SID_RE.pattern == _SID_RE.pattern


def test_sid_link_accepts_branch_or_body():
    story = "14744174-35d3-452c-9594-386fc2c3b0ef"
    assert sid.has_sid_link(f"feat/sid-{story}-gate", "")
    assert sid.has_sid_link("feat/no-story", f"notes\n[SID:{story}]\n")
    assert sid.has_sid_link(f"sid/{story}", "")
    assert not sid.has_sid_link("feat/no-story", "no tag here")
    assert not sid.has_sid_link("feat/sid-14744174-only-short", "")


def test_sid_link_script_exits_advisory_when_missing():
    proc = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "check_sid_link.py"), "--branch", "feat/plain", "--body", "hello"],
        capture_output=True, text=True, check=False,
    )
    assert proc.returncode == 2
    assert "warning" in proc.stdout


def test_sid_link_workflow_is_advisory():
    text = (ROOT / ".github" / "workflows" / "sid-link-check.yml").read_text(encoding="utf-8")
    assert "continue-on-error: true" in text
    assert "scripts/check_sid_link.py" in text


def test_blocking_checks_ignore_pass_and_skipping():
    rows = [
        {"name": "lint", "bucket": "pass", "link": "https://example/lint"},
        {"name": "preflight", "bucket": "skipping", "link": ""},
        {"name": "Backend pytest", "bucket": "cancel", "link": "https://example/pytest"},
        {"name": "typecheck", "bucket": "fail", "link": "https://example/tc"},
    ]
    blocked = checks.blocking_checks(rows)
    assert [r["name"] for r in blocked] == ["Backend pytest", "typecheck"]


def test_blocking_checks_cli_exits_1():
    import io
    from contextlib import redirect_stderr, redirect_stdout

    payload = json.dumps([{"name": "pytest", "bucket": "cancel", "link": ""}])
    out, err = io.StringIO(), io.StringIO()
    real_stdin = sys.stdin
    sys.stdin = io.StringIO(payload)
    try:
        with redirect_stdout(out), redirect_stderr(err):
            rc = checks.main()
    finally:
        sys.stdin = real_stdin
    assert rc == 1
    assert "pytest\tcancel" in out.getvalue()


def test_temp_qa_title_must_be_excluded():
    from app.services.temp_qa import TempQaExcludedRequired, assert_temp_qa_excluded, is_temp_qa_title

    assert is_temp_qa_title("[TEMP-QA] click through")
    assert is_temp_qa_title("prefix [temp-qa] suffix")
    assert not is_temp_qa_title("real story")
    assert_temp_qa_excluded("[TEMP-QA] probe", True)
    assert_temp_qa_excluded("real story", False)
    with pytest.raises(TempQaExcludedRequired):
        assert_temp_qa_excluded("[TEMP-QA] probe", False)


def test_stories_router_enforces_temp_qa():
    source = (BACKEND / "app" / "routers" / "stories.py").read_text(encoding="utf-8")
    assert source.count("assert_temp_qa_excluded") >= 2
    assert "is_excluded=body.is_excluded" in source
