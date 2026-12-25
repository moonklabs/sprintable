#!/usr/bin/env python3
"""Advisory SID-link check for story-backed pull requests.

The same pattern as ``app.services.verdict_capture._SID_RE``: a full story UUID in the
head branch (``sid-<uuid>`` / ``sid/<uuid>`` / ``sid_<uuid>``) or a ``[SID:<uuid>]`` tag
in the PR body. Missing both is a warning, not a merge block — human PRs stay advisory,
and this script exits 2 so CI can mark the step non-blocking.

Exit codes: 0 linked, 2 not linked, 1 bad usage.
"""
from __future__ import annotations

import argparse
import re
import sys

# Keep in lockstep with app.services.verdict_capture._SID_RE (test_harness_p1_rules).
SID_RE = re.compile(r"\[SID:([0-9a-f\-]{36})\]|sid[-_/]([0-9a-f\-]{36})", re.IGNORECASE)


def has_sid_link(branch: str | None, body: str | None) -> bool:
    """True when the branch or the PR body carries a full story UUID."""
    if branch and SID_RE.search(branch):
        return True
    if body and SID_RE.search(body):
        return True
    return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Warn when a PR has no story SID link.")
    parser.add_argument("--branch", default="", help="PR head branch name")
    parser.add_argument("--body", default="", help="PR body text")
    parser.add_argument("--body-file", default="", help="Read the PR body from this file")
    args = parser.parse_args(argv)
    body = args.body
    if args.body_file:
        with open(args.body_file, encoding="utf-8") as fh:
            body = fh.read()
    if has_sid_link(args.branch, body):
        print("sid-link: linked")
        return 0
    print(
        "::warning::This PR has no story link. Add a sid-<full-uuid> segment to the "
        "branch or a [SID:<full-uuid>] tag in the body so the gate can record real CI evidence. "
        "This check does not block merge."
    )
    print("sid-link: missing (advisory)")
    return 2


if __name__ == "__main__":
    sys.exit(main())
