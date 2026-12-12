#!/usr/bin/env python3
"""Substitute for a live Claude/Codex sandbox.

This does not call Claude or Codex and does not create a GitHub repository.
It builds a temporary git repo, claims a story into a SID worktree, checks the
cross-runtime rule, the run-cap rule, and the SID-link regex. A real end-to-end
run would need a Sprintable project, a git remote the agent can push, and
credentials for both `claude` and `codex`.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.services.cross_runtime_review import review_pair_problem  # noqa: E402
from app.services.run_caps import breach_kind  # noqa: E402
from sprintable_mcp.worktree import branch_name, materialize_worktree  # noqa: E402

SID_RE_IMPORT = ROOT / "scripts" / "check_sid_link.py"


def _load_sid():
    import importlib.util
    spec = importlib.util.spec_from_file_location("check_sid_link", SID_RE_IMPORT)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


def _git(repo: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(repo), "-c", "user.email=sandbox@example.com", "-c", "user.name=sandbox", *args],
        check=True, capture_output=True, text=True,
    )


def main() -> int:
    sid = _load_sid()
    story = uuid.uuid4()
    report: dict = {"label": "SUBSTITUTE", "live_claude": False, "live_codex": False, "checks": []}

    def check(name: str, ok: bool, detail: str = "") -> None:
        report["checks"].append({"name": name, "ok": ok, "detail": detail})
        if not ok:
            report["failed"] = True

    with tempfile.TemporaryDirectory() as tmp:
        repo = Path(tmp) / "sandbox-repo"
        repo.mkdir()
        _git(repo, "init", "-b", "develop")
        (repo / "README.md").write_text("sandbox\n", encoding="utf-8")
        _git(repo, "add", "README.md")
        _git(repo, "commit", "-m", "init")

        created = materialize_worktree(str(story), "claude-code", repo=repo)
        branch = branch_name(str(story), "claude-code")
        check("worktree_created", created["materialized"] == "created" and created["branch"] == branch, created.get("reason") or "")
        check("sid_branch_matches_verdict_regex", bool(sid.has_sid_link(branch, "")))
        path = Path(created["path"]) if created.get("path") else None
        head = ""
        if path and path.exists():
            head = subprocess.run(
                ["git", "-C", str(path), "rev-parse", "--abbrev-ref", "HEAD"],
                check=True, capture_output=True, text=True,
            ).stdout.strip()
        check("worktree_on_sid_branch", head == branch, head)
        again = materialize_worktree(str(story), "claude-code", repo=repo)
        check("worktree_idempotent", again["materialized"] == "exists")

        # the API server must not create a worktree from its own cwd
        os.environ.pop("HARNESS_REPO_ROOT", None)
        os.environ.pop("HARNESS_AUTO_WORKTREE", None)
        skipped = materialize_worktree(str(story), "codex", allow_cwd=False)
        check("server_skips_without_repo_root", skipped["materialized"] == "skipped" and skipped["reason"] == "no_repo")

    check("claude_reviewed_by_codex", review_pair_problem("claude-code", "codex") is None)
    check("claude_cannot_review_claude", review_pair_problem("claude-code", "claude-code") == "cross_runtime_required")
    check("codex_reviewed_by_claude", review_pair_problem("codex", "claude-code") is None)
    now = datetime(2026, 12, 8, tzinfo=timezone.utc)
    check(
        "time_cap",
        breach_kind(
            started_at=now - timedelta(minutes=50), now=now, input_tokens=None, output_tokens=None,
            max_runtime_seconds=45 * 60, max_tokens=300_000,
        ) == "time",
    )
    check(
        "token_cap",
        breach_kind(
            started_at=now, now=now, input_tokens=200_000, output_tokens=100_000,
            max_runtime_seconds=45 * 60, max_tokens=300_000,
        ) == "tokens",
    )
    report["ok"] = not report.get("failed", False)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
