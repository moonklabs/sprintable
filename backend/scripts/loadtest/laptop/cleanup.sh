#!/usr/bin/env bash
# usage: cleanup.sh [--down] [--vm] — after a session of runs. Always: delete every $PERF_RUNS/*.creds.json (agents' API keys, people's
# tokens — secrets) and the seeder's stderr files; keep every report, run.json, samples, probe, calib (the evidence) and say where.
#   --down  also stop and remove the stack's containers (project sprintable-load; volumes stay — run.sh resets the db anyway)
#   --vm    also stop the test VM ($PERF_VM)
# Never touches another compose project, another colima VM, or anything outside $PERF_RUNS.
source "$(dirname "$0")/lib.sh"
if [[ "$(docker ps --filter ancestor=sprintable-fleet -q 2>/dev/null | wc -l | tr -d ' ')" != 0 ]] || \
   { [[ -d "$PERF_RUNS/.run.lock" ]] && kill -0 "$(cat "$PERF_RUNS/.run.lock/pid" 2>/dev/null || echo 0)" 2>/dev/null; }; then
  echo "a run is in progress (load generator container up) — not cleaning up under it" >&2; exit 1
fi
n=$(find "$PERF_RUNS" -maxdepth 1 -name '*.creds.json' | wc -l | tr -d ' ')
find "$PERF_RUNS" -maxdepth 1 -name '*.creds.json' -delete
find "$PERF_RUNS" -maxdepth 1 -name '*.seed.err' -empty -delete
echo "deleted $n creds files"
for a in "$@"; do
  case "$a" in
    --down) perf_require_env; SPLIT=1 PGSS=1 perf_dc down --remove-orphans 2>&1 | tail -1 ;;
    --vm) colima stop --profile "$PERF_VM" ;;
    *) echo "unknown option $a" >&2; exit 2 ;;
  esac
done
echo "evidence kept in $PERF_RUNS: $(find "$PERF_RUNS" -maxdepth 1 -name "*.report" | wc -l | tr -d ' ') reports, ledger $( [[ -f "$PERF_RUNS/stages.log" ]] && echo stages.log || echo 'none yet')"
