#!/usr/bin/env bash
# usage: [SHORT=1] [REPEAT=2] stage.sh <1|2|3|4|5> [<label prefix>] — one stage of docs/scale-test-100-people-2000-agents-design.md, each run
# REPEAT times (the design: twice, both must pass), at the design's length. A stage PASSES only when every repeat's report exits 0 at
# design length. SHORT=1 runs the ~7-minute version (ramp 180 s + window 180 s) for a quick look — its PASS is never a stage pass, and
# the ledger line says so.
#
#   1 idle     2,000 agents connect over 5 min and do nothing; 10 min measured
#   2 steps    normal activity (25 % working) at 500 / 1,000 / 1,500 / 2,000 / 2,500 agents (STEPS="25 50 75 100 125" people × 20);
#              10 min each; stops after the first step where every repeat fails (ALL_STEPS=1: go on). The answer is the first failing step.
#   3 normal   2,000 agents, normal activity, 30 min, layout A (one org) and B (org per person) — the pass/fail stage (LAYOUTS to choose)
#   4 burst    every agent working (a tool call every 10 s, a message every 60 s), 10 min
#   5 restart  normal activity, the server restarted 60 s into a 5-min window: agents back within 60 s, people's criteria held
#
# Not runnable here: 0 (the 20-agent baseline is the earlier capacity test — the verify-sprintable skill's features/capacity.md),
# 6 (needs an aged database of ~4.8 M messages; no filler exists yet), 7 (needs the real laptop).
# Every run's verdict also goes to $PERF_RUNS/stages.log (append-only ledger). Settings pass through to run.sh (SPLIT, WORKERS2, PYSPY, ...).
source "$(dirname "$0")/lib.sh"
stage=${1:?stage 1-5}; prefix=${2:-s$1-$(date +%m%d-%H%M)}
REPEAT=${REPEAT:-2}
short() { [[ -n "${SHORT:-}" ]]; }
len() { if short; then echo "RAMP=180 WINDOW=180"; else echo "$1"; fi; }
ledger=$PERF_RUNS/stages.log
results=()
one() {  # <label> <settings...>
  local l=$1; shift
  echo "---- $l  ($*)"
  if env "$@" STAGE="$stage${SHORT:+-short}" "$PERF_HERE/run.sh" "$l"; then results+=("PASS $l"); else results+=("FAIL $l"); fi
  echo "$(date '+%F %T') stage=$stage${SHORT:+ SHORT(not a stage pass)} ${results[-1]} backend=$(python3 -c "import json;print(json.load(open('$PERF_RUNS/$l.run.json'))['backend_rev'][:9])" 2>/dev/null) $* · $(cat "$PERF_RUNS/$l.calibsum" 2>/dev/null)" >> "$ledger"
}
case "$stage" in
  1) for r in $(seq "$REPEAT"); do one "$prefix-$r" WORKING=0 $(len "RAMP=300 WINDOW=600"); done ;;
  2) for p in ${STEPS:-25 50 75 100 125}; do
       before=${#results[@]}
       for r in $(seq "$REPEAT"); do one "$prefix-p$p-$r" PEOPLE=$p WORKING=0.25 $(len "RAMP=180 WINDOW=600"); done
       fails=$(printf '%s\n' "${results[@]:$before}" | grep -c '^FAIL' || true)
       if [[ "$fails" == "$REPEAT" && -z "${ALL_STEPS:-}" ]]; then echo "step $((p * 20)) agents failed every repeat — stopping (ALL_STEPS=1 to go on)"; break; fi
     done ;;
  3) for lay in ${LAYOUTS:-one-org org-each}; do
       for r in $(seq "$REPEAT"); do one "$prefix-$lay-$r" WORKING=0.25 LAYOUT=$lay $(len "RAMP=180 WINDOW=1800"); done
     done ;;
  4) for r in $(seq "$REPEAT"); do one "$prefix-$r" WORKING=1 TOOL=10 $(len "RAMP=180 WINDOW=600"); done ;;
  5) for r in $(seq "$REPEAT"); do one "$prefix-$r" WORKING=0.25 RESTART_AFTER=60 $(len "RAMP=180 WINDOW=300"); done ;;
  0) echo "stage 0 (20 agents, the 1.5x baseline) is the earlier capacity test: see the verify-sprintable skill, features/capacity.md" >&2; exit 3 ;;
  6) echo "stage 6 needs an aged database (~4.8 M messages, a month of 2,000 agents); no filler exists yet — build one first" >&2; exit 3 ;;
  7) echo "stage 7 is stage 3 on a real 4-core / 8 GB laptop; this VM cannot stand in for its heat and power limits" >&2; exit 3 ;;
  *) echo "unknown stage $stage" >&2; exit 2 ;;
esac
echo "==== stage $stage${SHORT:+ (SHORT — not a stage pass)}"
printf '  %s\n' "${results[@]}"
if printf '%s\n' "${results[@]}" | grep -q '^FAIL'; then echo "  stage $stage: FAIL"; exit 1; fi
if short; then echo "  every short run passed — run again without SHORT to count it"; exit 4; fi
echo "  stage $stage: PASS (every repeat at design length)"
