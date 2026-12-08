#!/usr/bin/env bash
# Blocking PR checks (story #2285). See scripts/pr_checks_blocking.py.
# Usage: scripts/pr-checks-blocking.sh <PR>
set -euo pipefail
if [[ $# -lt 1 ]]; then
  echo "usage: pr-checks-blocking.sh <PR>" >&2
  exit 2
fi
root="$(cd "$(dirname "$0")" && pwd)"
json="$(gh pr checks "$1" --json name,bucket,link)"
printf '%s' "$json" | python3 "$root/pr_checks_blocking.py"
