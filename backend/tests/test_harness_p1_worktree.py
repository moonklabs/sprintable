"""Harness P1 — claiming a story plans a SID branch and can create its worktree."""
from __future__ import annotations

import os
import subprocess
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from sprintable_mcp.worktree import branch_name, materialize_worktree, plan_worktree


def _git(repo, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(repo), "-c", "user.email=t@example.com", "-c", "user.name=t", *args],
        check=True, capture_output=True, text=True,
    )


def test_plan_uses_sid_branch_and_does_not_touch_cwd(tmp_path, monkeypatch):
    monkeypatch.delenv("HARNESS_REPO_ROOT", raising=False)
    monkeypatch.delenv("HARNESS_AUTO_WORKTREE", raising=False)
    story = uuid.uuid4()
    planned = plan_worktree(str(story), "claude-code")
    assert planned["branch"] == f"sid-{story}-claude"
    assert planned["relative_path"] == f"../wt/{planned['branch']}"
    skipped = materialize_worktree(str(story), "codex", allow_cwd=False)
    assert skipped["materialized"] == "skipped"
    assert skipped["reason"] == "no_repo"
    assert not (tmp_path / "wt").exists()


def test_materialize_creates_and_reuses_worktree(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "develop")
    (repo / "README.md").write_text("hi\n", encoding="utf-8")
    _git(repo, "add", "README.md")
    _git(repo, "commit", "-m", "init")
    story = uuid.uuid4()
    created = materialize_worktree(str(story), "codex", repo=repo)
    assert created["materialized"] == "created", created
    assert created["branch"] == branch_name(str(story), "codex")
    path = created["path"]
    assert path and os.path.isdir(path)
    head = subprocess.run(
        ["git", "-C", path, "rev-parse", "--abbrev-ref", "HEAD"],
        check=True, capture_output=True, text=True,
    ).stdout.strip()
    assert head == created["branch"]
    again = materialize_worktree(str(story), "codex", repo=repo)
    assert again["materialized"] == "exists"
    assert again["path"] == path


def test_harness_repo_root_is_the_only_implicit_server_repo(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "develop")
    (repo / "README.md").write_text("hi\n", encoding="utf-8")
    _git(repo, "add", "README.md")
    _git(repo, "commit", "-m", "init")
    monkeypatch.setenv("HARNESS_REPO_ROOT", str(repo))
    story = uuid.uuid4()
    created = materialize_worktree(str(story), "claude-code", allow_cwd=False)
    assert created["materialized"] == "created"


@pytest.mark.asyncio
async def test_file_lock_conflict_names_holder_branch():
    from app.routers.file_locks import _find_conflicts

    story = uuid.uuid4()
    holder = uuid.uuid4()
    lock = SimpleNamespace(
        file_path="src/a.py", member_id=holder, story_id=story,
        locked_at=datetime(2026, 12, 8, tzinfo=timezone.utc),
    )

    class _Locks:
        def scalars(self):
            return self

        def all(self):
            return [lock]

    class _Runtimes:
        def all(self):
            return [SimpleNamespace(id=holder, runtime_type="codex")]

    calls = {"n": 0}

    async def execute(_stmt, *_args, **_kwargs):
        calls["n"] += 1
        return _Locks() if calls["n"] == 1 else _Runtimes()

    found = await _find_conflicts(SimpleNamespace(execute=execute), uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), ["src/a.py"])
    assert found[0].holder_branch == branch_name(str(story), "codex")
