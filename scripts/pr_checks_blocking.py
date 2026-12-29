#!/usr/bin/env python3
"""Blocking PR checks, the rule from AGENTS.md (story #2285).

``gh pr checks --json name,bucket,link`` rows whose ``bucket`` is neither ``pass`` nor
``skipping`` are blocking. Filtering on ``conclusion == FAILURE`` alone misses
CANCELLED / TIMED_OUT / ACTION_REQUIRED (PR #2570, 2026-07-28: a Backend pytest run hit
its ceiling and was cancelled; a FAILURE-only filter reported zero failures). ``skipping``
is a conditionally skipped job, not a blocked one.

Reads a JSON array on stdin. Prints each blocking check as ``name\\tbucket\\tlink`` and
exits 1 when any remain, else 0.
"""
from __future__ import annotations

import json
import sys

_CLEAR = frozenset({"pass", "skipping"})


def blocking_checks(checks: list[dict]) -> list[dict]:
    """Checks that are not a pass and not a conditional skip."""
    out = []
    for row in checks:
        bucket = row.get("bucket")
        if bucket in _CLEAR:
            continue
        out.append(row)
    return out


def main() -> int:
    raw = sys.stdin.read()
    try:
        checks = json.loads(raw) if raw.strip() else []
    except json.JSONDecodeError as exc:
        print(f"pr-checks: invalid JSON ({exc})", file=sys.stderr)
        return 1
    if not isinstance(checks, list):
        print("pr-checks: expected a JSON array", file=sys.stderr)
        return 1
    blocked = blocking_checks(checks)
    for row in blocked:
        print(f"{row.get('name', '')}\t{row.get('bucket', '')}\t{row.get('link', '')}")
    if blocked:
        print(f"pr-checks: {len(blocked)} blocking", file=sys.stderr)
        return 1
    print("pr-checks: clear")
    return 0


if __name__ == "__main__":
    sys.exit(main())
