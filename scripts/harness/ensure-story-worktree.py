#!/usr/bin/env python3
"""Create the SID branch and git worktree for one story.

Usage: ensure-story-worktree.py STORY_ID [RUNTIME] [--repo PATH]

RUNTIME is a member runtime such as claude-code or codex. The repo is --repo,
else HARNESS_REPO_ROOT, else the cwd when HARNESS_AUTO_WORKTREE=1.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from sprintable_mcp.worktree import materialize_worktree  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Create a story SID branch and worktree.")
    parser.add_argument("story_id")
    parser.add_argument("runtime", nargs="?", default=None)
    parser.add_argument("--repo", default=None)
    args = parser.parse_args()
    repo = Path(args.repo).resolve() if args.repo else None
    result = materialize_worktree(args.story_id, args.runtime, repo=repo, allow_cwd=repo is None)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("materialized") in ("created", "exists") else 2


if __name__ == "__main__":
    sys.exit(main())
