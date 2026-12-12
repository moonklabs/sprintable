"""SID branch and git worktree for a claimed story.

Branch ``sid-<uuid>-<runtime>`` matches verdict_capture's story-id pattern, so CI events
that only carry the head branch still link the gate. The worktree lives next to the
repo at ``../wt/<branch>``.

The API server materializes a worktree only when ``HARNESS_REPO_ROOT`` is set. It does
not use its own cwd — a production checkout must not gain a worktree on every claim.
A local MCP process materializes when ``HARNESS_AUTO_WORKTREE=1`` or ``HARNESS_REPO_ROOT``
points at the project repo.
"""
from __future__ import annotations

import os
import re
import subprocess
import uuid
from pathlib import Path

_SLUG = {
    "claude-code": "claude",
    "claude_code": "claude",
    "claude": "claude",
    "codex": "codex",
}


def runtime_slug(runtime: str | None) -> str:
    if not runtime:
        return "agent"
    key = runtime.strip().lower()
    if key in _SLUG:
        return _SLUG[key]
    slug = re.sub(r"[^a-z0-9]", "", key)[:20]
    return slug or "agent"


def branch_name(story_id: str, runtime: str | None) -> str:
    """``sid-<canonical-uuid>-<slug>``. Raises ValueError when story_id is not a UUID."""
    sid = str(uuid.UUID(str(story_id)))
    return f"sid-{sid}-{runtime_slug(runtime)}"


def relative_worktree(story_id: str, runtime: str | None) -> str:
    return f"../wt/{branch_name(story_id, runtime)}"


def plan_worktree(story_id: str, runtime: str | None) -> dict:
    try:
        branch = branch_name(story_id, runtime)
        relative = f"../wt/{branch}"
    except (ValueError, TypeError):
        return {
            "branch": None,
            "relative_path": None,
            "runtime": runtime,
            "materialized": "skipped",
            "reason": "invalid_story_id",
            "path": None,
        }
    return {
        "branch": branch,
        "relative_path": relative,
        "runtime": runtime,
        "materialized": "skipped",
        "reason": "no_repo",
        "path": None,
    }


def _git(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True, text=True, check=False,
    )


def _is_git_repo(path: Path) -> bool:
    if not path.is_dir():
        return False
    try:
        return _git(path, "rev-parse", "--is-inside-work-tree").stdout.strip() == "true"
    except FileNotFoundError:
        return False


def resolve_repo(*, allow_cwd: bool) -> Path | None:
    """The repo to add a worktree to. Cwd is used only when the caller opts in and the env flag is on."""
    env = os.environ.get("HARNESS_REPO_ROOT", "").strip()
    if env:
        path = Path(env).expanduser().resolve()
        return path if _is_git_repo(path) else None
    if not allow_cwd or os.environ.get("HARNESS_AUTO_WORKTREE") != "1":
        return None
    try:
        probe = _git(Path.cwd(), "rev-parse", "--show-toplevel")
    except FileNotFoundError:
        return None
    if probe.returncode != 0:
        return None
    path = Path(probe.stdout.strip())
    return path if _is_git_repo(path) else None


def _base_ref(repo: Path) -> str:
    for candidate in ("origin/develop", "develop", "HEAD"):
        if _git(repo, "rev-parse", "--verify", "--quiet", candidate).returncode == 0:
            return candidate
    return "HEAD"


def _ensure(repo: Path, planned: dict) -> dict:
    branch = planned["branch"]
    if not branch:
        return planned
    path = (repo.parent / "wt" / branch).resolve()
    expected_parent = (repo.parent / "wt").resolve()
    if path.parent != expected_parent:
        return {**planned, "materialized": "skipped", "reason": "unsafe_path", "path": None}
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        listed = _git(repo, "worktree", "list", "--porcelain")
    except FileNotFoundError:
        return {**planned, "materialized": "skipped", "reason": "git_missing", "path": None}
    if listed.returncode == 0 and f"worktree {path}" in listed.stdout.splitlines():
        return {**planned, "materialized": "exists", "reason": None, "path": str(path)}
    if path.exists():
        return {**planned, "materialized": "skipped", "reason": "path_exists", "path": str(path)}
    branch_exists = _git(repo, "show-ref", "--verify", "--quiet", f"refs/heads/{branch}").returncode == 0
    if branch_exists:
        proc = _git(repo, "worktree", "add", str(path), branch)
    else:
        proc = _git(repo, "worktree", "add", "-b", branch, str(path), _base_ref(repo))
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip().replace("\n", " ")[-300:]
        return {**planned, "materialized": "skipped", "reason": "git_failed", "path": None, "detail": detail}
    return {**planned, "materialized": "created", "reason": None, "path": str(path)}


def materialize_worktree(
    story_id: str,
    runtime: str | None,
    *,
    repo: Path | None = None,
    allow_cwd: bool = False,
) -> dict:
    """Return the branch plan, and create the worktree when a repo is available."""
    planned = plan_worktree(story_id, runtime)
    if planned["branch"] is None:
        return planned
    root = repo if repo is not None else resolve_repo(allow_cwd=allow_cwd)
    if root is None:
        return planned
    if not _is_git_repo(root):
        return planned
    return _ensure(root, planned)
