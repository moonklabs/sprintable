#!/usr/bin/env bash
# usage: [ROUNDS=2] [WEB=1] [NOBUILD=1] [settings] ab.sh <ref A> <ref B> <label prefix> — is commit B better than commit A on the same rig, same hour?
# Builds both backends (build.sh, tags ab-a / ab-b), then runs A, B, A, B, ... (ROUNDS pairs), each a full run.sh with the same settings
# (default: the normal-activity short run). Interleaving matters: the Mac's other load drifts over an hour, and two A runs followed by two
# B runs would credit B with the drift. Prints one line per run (server CPU, people's p95s, calibration) and a mean per side.
# Decide BEFORE reading the numbers what "better" means (e.g. server CPU lower in every pair, people's p95 not worse), and revert a change
# that is not better: docs/scale-test-100-people-2000-agents-log.md keeps the decisions.
# At the end :latest goes back to what it was before.
source "$(dirname "$0")/lib.sh"
refA=${1:?ref A}; refB=${2:?ref B}; prefix=${3:?label prefix}
ROUNDS=${ROUNDS:-2}
before=$(docker inspect -f '{{.Id}}' sprintable-load-backend:latest 2>/dev/null || true)
before_web=$(docker inspect -f '{{.Id}}' sprintable-load-frontend:latest 2>/dev/null || true)
if [[ "${NOBUILD:-0}" == 1 ]]; then
  # reuse the ab-a / ab-b images already built — only if each was built from the commit it stands for
  for side in a b; do
    want=$(git -C "$PERF_REPO" rev-parse --verify "$([[ $side == a ]] && echo "$refA" || echo "$refB")^{commit}")
    imgs=(backend); [[ "${WEB:-0}" == 1 ]] && imgs+=(frontend)
    for img in "${imgs[@]}"; do
      got=$(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' "sprintable-load-$img:ab-$side" 2>/dev/null || true)
      [[ "$got" == "$want" ]] || { echo "NOBUILD: sprintable-load-$img:ab-$side is ${got:-missing}, not $want — build it first" >&2; exit 2; }
    done
  done
else
  "$PERF_HERE/build.sh" backend "$refA" ab-a
  "$PERF_HERE/build.sh" backend "$refB" ab-b
  # WEB=1: the web app too, from the same two commits (a change that touches apps/web) — otherwise both sides run today's web image
  docker rmi sprintable-load-frontend:ab-a sprintable-load-frontend:ab-b >/dev/null 2>&1 || true
  if [[ "${WEB:-0}" == 1 ]]; then
    "$PERF_HERE/build.sh" frontend "$refA" ab-a
    "$PERF_HERE/build.sh" frontend "$refB" ab-b
  fi
fi
labels=()
for r in $(seq "$ROUNDS"); do
  for side in a b; do
    l=$prefix-$side-$r
    "$PERF_HERE/build.sh" use "ab-$side" >/dev/null
    echo "---- $l"
    STAGE="ab:$refA-vs-$refB" "$PERF_HERE/run.sh" "$l" > "$PERF_RUNS/$l.out" 2>&1 || true
    labels+=("$l")
    head -2 "$PERF_RUNS/$l.out"
  done
done
[[ -n "$before" ]] && docker tag "$before" sprintable-load-backend:latest
[[ -n "$before_web" ]] && docker tag "$before_web" sprintable-load-frontend:latest
echo "==== A = $refA ($(git -C "$PERF_REPO" rev-parse --short=9 "$refA"))   B = $refB ($(git -C "$PERF_REPO" rev-parse --short=9 "$refB"))"
python3 - "$PERF_RUNS" "${labels[@]}" <<'EOF'
import json, os, re, sys
runs, labels = sys.argv[1], sys.argv[2:]
def grab(text, pat):
    m = re.search(pat, text)
    return float(m.group(1)) if m else None
rows = {"a": [], "b": []}
for l in labels:
    rep = open(f"{runs}/{l}.report").read() if os.path.exists(f"{runs}/{l}.report") else ""
    meta = json.load(open(f"{runs}/{l}.run.json")) if os.path.exists(f"{runs}/{l}.run.json") else {}
    row = {  # the lines of fleet_report.py's verdict
        "cpu_all_%": grab(rep, r"all containers ([0-9.]+)% of 4 cores"),
        "backend_%": grab(rep, r"backend ([0-9.]+)% of one core"),
        "realtime_%": grab(rep, r"realtime ([0-9.]+)% of one core"),
        "people_p95": grab(rep, r"people's API p95[^\n]*?p95=([0-9.]+)"),
        "menu_p95": grab(rep, r"menu navigation p95[^\n]*?p95=([0-9.]+)"),
        "paint_p95": grab(rep, r"agent message on screen[^\n]*?p95=([0-9.]+)"),
        "type_p95": grab(rep, r"key → next paint[^\n]*?p95=([0-9.]+)"),
        "send_p95": grab(rep, r"Enter→on screen[^\n]*?p95=([0-9.]+)"),
        "calib": grab(meta.get("calibration", ""), r"process ms avg ([0-9.]+)"),
        "verdict": meta.get("verdict_exit"),
    }
    rows[l.rsplit("-", 2)[1]].append(row)
    print(f"{l:28s} " + "  ".join(f"{k} {v}" for k, v in row.items()))
for side, rs in rows.items():
    def mean(k):
        v = [r[k] for r in rs if r[k] is not None]
        return round(sum(v) / len(v), 1) if v else None
    print(f"mean {side.upper()}: " + "  ".join(f"{k} {mean(k)}" for k in rs[0] if k != "verdict") if rs else f"mean {side.upper()}: no runs")
print("Each run's full verdict: <runs>/<label>.report. The parsed numbers above are a summary; read the reports before deciding.")
EOF
