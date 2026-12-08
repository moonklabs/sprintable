#!/usr/bin/env bash
# usage: [settings] run.sh <label> — ONE measured run of the laptop scene, judged. Everything lands in $PERF_RUNS/<label>.*:
#   .report      the verdict (fleet_report.py: the people's criteria from capacity_report.py + agents, generator, server CPU, memory)
#   .run.json    what ran: backend image rev, settings, host load at start/end, other VMs running, core calibration, report exit code
#   .samples     server samples every 5 s (sample_server.sh) · .probe.txt same read via web / backend / health · .calib · fleet/tabs/browser json
#   .creds.json  SECRET (keys, tokens) — deleted by cleanup.sh
#
# Steps: empty database (RESET_DB=1, default) → seed + ANALYZE → rooms → warm (every agent connects once, as on any working day) →
#        healthy + 20 s → the measured run (run_fleet.sh, WARM=0) with the probe and the calibration in its steady part → report.
#
# Settings (env), defaults in brackets:
#   PEOPLE [100]  PER_PERSON [20]  LAYOUT [one-org | org-each]  WORKING [0.25]  TOOL [20] s between tool calls  MSG [60] s between messages
#   RAMP [180] s for the agents to connect  WINDOW [180] s measured after it (the browsers' window)  SHARDS [4]
#   SPLIT [1] streams in their own process  WORKERS2 [1] two API workers  RESET_DB [1]  DO_WARM [1]
#   RESTART_AFTER  s into the window: restart the server (backend, + realtime with SPLIT) and judge the agents' recovery (recovery.py)
#   PYSPY=1        record a 60 s py-spy profile of the API process in the steady part (→ .pyspy.raw, summarized in the report)
#   STAGE          a name written into .run.json (stage.sh sets it)
source "$(dirname "$0")/lib.sh"
perf_require_env
label=${1:?label}
export PEOPLE=${PEOPLE:-100} WORKING=${WORKING:-0.25} TOOL=${TOOL:-20} MSG=${MSG:-60} RAMP=${RAMP:-180} WINDOW=${WINDOW:-180} SHARDS=${SHARDS:-4}
export SPLIT=${SPLIT-1} WORKERS2=${WORKERS2-1}
[[ -z "$SPLIT" ]] && WORKERS2=""   # the two-worker overlay is written for the split install
PER_PERSON=${PER_PERSON:-20} LAYOUT=${LAYOUT:-one-org}
R=$PERF_RUNS/$label
[[ -e "$R.report" ]] && { echo "$R.report exists — pick a new label" >&2; exit 2; }
perf_lock "$label"
others=$(colima list 2>/dev/null | awk -v vm="$PERF_VM" 'NR>1 && $1!=vm && $2=="Running"{print $1}' | tr '\n' ' ')
load0=$(sysctl -n vm.loadavg 2>/dev/null || uptime)

[[ "${RESET_DB:-1}" == 1 ]] && "$PERF_HERE/reset_db.sh" | tail -1
perf_wait_healthy "$PERF_PROJECT-backend-1"
"$PERF_HERE/seed.sh" "$PEOPLE" "$PER_PERSON" "$LAYOUT" "$label"
rev=$(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' "$PERF_PROJECT-backend-1")
web_rev=$(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' "$PERF_PROJECT-frontend-1" 2>/dev/null || true)
web_rev=${web_rev:-working-tree-build}
# an image not built by build.sh has no rev: record its id so the run still says what ran
[[ -n "$rev" ]] || rev="unlabelled-image-$(docker inspect -f '{{.Image}}' "$PERF_PROJECT-backend-1" | cut -c8-19)"
rc0=$(docker inspect -f '{{.RestartCount}}' "$PERF_PROJECT-backend-1")
SB=(); [[ -n "$SPLIT" ]] && SB=(--stream-base http://realtime:8000)
$PERF_FLEET "$PERF_LT/agent_fleet.py" --base http://backend:8000 --creds "$R.creds.json" --people "$PEOPLE" --make-rooms "$R.rooms.json" > /dev/null
if [[ "${DO_WARM:-1}" == 1 ]]; then
  t0=$(date +%s)
  $PERF_FLEET "$PERF_LT/agent_fleet.py" --base http://backend:8000 --creds "$R.creds.json" --people "$PEOPLE" ${SB[@]+"${SB[@]}"} --warm > "$R.warm.json"
  echo "warm $(( $(date +%s) - t0 ))s, backend restarts during warm: $(( $(docker inspect -f '{{.RestartCount}}' "$PERF_PROJECT-backend-1") - rc0 ))"
fi
perf_wait_healthy "$PERF_PROJECT-backend-1"
[[ -n "$SPLIT" ]] && perf_wait_healthy "$PERF_PROJECT-realtime-1"
sleep 20
rc1=$(docker inspect -f '{{.RestartCount}}' "$PERF_PROJECT-backend-1")

bg=()
# the core calibration and the three-way probe, in the steady part (after the ramp)
(sleep $((RAMP + 40)); "$PERF_HERE/calib.sh" "$(( WINDOW < 150 ? WINDOW - 30 : 120 ))" "$R.calib" > "$R.calibsum") & bg+=($!)
(sleep $((RAMP + 20)); uv run -q --with httpx python "$PERF_HERE/probe_split.py" "$R.creds.json" "$(( WINDOW < 180 ? WINDOW : 180 ))" "$R.probe.json" 1 > "$R.probe.txt" 2>&1) & bg+=($!)
restart_t=""
if [[ -n "${RESTART_AFTER:-}" ]]; then
  restart_t=$((RAMP + 30 + RESTART_AFTER))   # seconds after the fleet starts (run_fleet.sh opens the window at RAMP + 30)
  (sleep "$restart_t"; date +%s > "$R.restart_at"; perf_dc restart backend ${SPLIT:+realtime} > /dev/null 2>&1) & bg+=($!)
fi
if [[ -n "${PYSPY:-}" ]]; then
  (docker run --rm --pid=container:$PERF_PROJECT-backend-1 --cpuset-cpus 4,5 --cap-add SYS_PTRACE --user root --entrypoint sh sprintable-load-backend -c \
    "pip install -q py-spy >/dev/null 2>&1; PS=\$(command -v py-spy || find / -name py-spy -type f 2>/dev/null | head -1); sleep $((RAMP + 70)); \
     P=\$(grep -lxE 'uvicorn|python[0-9.]*' /proc/[0-9]*/comm | head -1 | cut -d/ -f3); \$PS record -p \$P -d 60 -r 100 -f raw -o /tmp/p.txt --nonblocking >/dev/null 2>&1; cat /tmp/p.txt" \
    > "$R.pyspy.raw") & bg+=($!)
fi
# PYSPY_AT="<off>:<dur> ..." — py-spy of EVERY API process (the uvicorn parent and its workers, --subprocesses) for <dur> s starting <off> s
# after the browsers open their pages (run_fleet.sh opens them at RAMP + 30): e.g. "-2:15 80:15" = the page-open burst vs a quiet stretch.
# → .pyspy-at<off>.raw, summarized in .pyspy-at<off>.txt
for w in ${PYSPY_AT:-}; do
  off=${w%%:*}; dur=${w##*:}
  at=$(( $(date +%s) + RAMP + 30 + off ))  # the fleet starts right after this loop; install first, then wait for this epoch inside
  (docker run --rm --pid=container:$PERF_PROJECT-backend-1 --cpuset-cpus 4,5 --cap-add SYS_PTRACE --user root --entrypoint sh sprintable-load-backend -c \
    "pip install -q py-spy >/dev/null 2>&1; PS=\$(command -v py-spy || find / -name py-spy -type f 2>/dev/null | head -1); \
     P=\$(grep -lxE 'uvicorn|python[0-9.]*' /proc/[0-9]*/comm | cut -d/ -f3 | sort -n | head -1); \
     W=\$(( $at - \$(date +%s) )); [ \$W -gt 0 ] && sleep \$W; \
     \$PS record -p \$P --subprocesses -d $dur -r 100 -f raw -o /tmp/p.txt --nonblocking >/dev/null 2>&1; cat /tmp/p.txt" > "$R.pyspy-at$off.raw") & bg+=($!)
done
(cd "$PERF_LT" && FLEET="$PERF_FLEET" FLEET_BASE=http://backend:8000 FLEET_STREAM_BASE=${SPLIT:+http://realtime:8000} WARM=0 CREDS="$R.creds.json" OUT="$PERF_RUNS" \
  SAMPLER="env PROJECT=$PERF_PROJECT $PERF_LT/sample_server.sh 5" PEOPLE=$PEOPLE ./run_fleet.sh "$label" > "$R.log" 2>&1) || echo "run_fleet exit $?"
wait "${bg[@]}" 2>/dev/null || true
load1=$(sysctl -n vm.loadavg 2>/dev/null || uptime)

set +e
(cd "$PERF_LT" && python3 fleet_report.py "$R" --cores 4) > "$R.report" 2>&1; verdict=$?
if [[ "$WORKING" == 0 || "$WORKING" == 0.0 ]] && grep -q '^FAIL  agent message on screen.*due→painted n=0 ' "$R.report"; then
  # idle agents write nothing, so «agent message on screen» has no sample: NOT JUDGEABLE here (not a pass — stage 3 judges it). The
  # verdict is every other line.
  others=$(grep '^FAIL' "$R.report" | grep -v -c '^FAIL  agent message on screen' || true)
  echo "INFO  idle run: «agent message on screen» has no sample (no messages) — not judgeable here, not counted as a pass; the verdict is every other line" >> "$R.report"
  verdict=$(( others != 0 ))
fi
if [[ -n "$restart_t" ]]; then
  # a restart run: the asked-for restart drops every stream, so «every agent connected» (open the whole window) cannot hold by design —
  # the design's criterion for this stage is «back within 60 s», which recovery.py judges. Only that one line is replaced; every other
  # line (the people's included) still decides the verdict.
  python3 "$PERF_HERE/recovery.py" "$R" "$restart_t" >> "$R.report"; rec=$?
  others=$(grep '^FAIL' "$R.report" | grep -v -c -e '^FAIL  every agent connected' -e '^FAIL  every agent back within' || true)
  echo "INFO  restart run: «every agent connected» is replaced by the recovery line above (the verdict ignores that one line only)" >> "$R.report"
  verdict=$(( rec != 0 || others != 0 ))
fi
set -e
# RestartCount counts docker's own restarts (a crash, an OOM kill), not the asked-for `compose restart` of RESTART_AFTER
echo "INFO  backend crashes/OOM restarts during the measured run: $(( $(docker inspect -f '{{.RestartCount}}' "$PERF_PROJECT-backend-1") - rc1 ))" >> "$R.report"
calib=$(cat "$R.calibsum" 2>/dev/null || echo "calib missing")
python3 - "$R.run.json" <<EOF
import json, os
json.dump({"label": "$label", "stage": os.environ.get("STAGE", ""), "backend_rev": "$rev", "web_rev": "$web_rev", "tooling_rev": "$(git -C "$PERF_REPO" rev-parse HEAD)",
           "settings": {k: os.environ.get(k, "") for k in ("PEOPLE", "WORKING", "TOOL", "MSG", "RAMP", "WINDOW", "SHARDS", "SPLIT", "WORKERS2")}
                       | {"PER_PERSON": "$PER_PERSON", "LAYOUT": "$LAYOUT", "RESTART_AFTER": "${RESTART_AFTER:-}"},
           "host_load_start": "$load0", "host_load_end": "$load1", "other_vms_running": "$others".split(), "calibration": "$calib",
           "verdict_exit": $verdict}, open("$R.run.json", "w"), indent=1)
EOF
[[ -n "${PYSPY:-}" && -s "$R.pyspy.raw" ]] && python3 "$PERF_HERE/pyspy_route.py" "$R.pyspy.raw" | head -40 > "$R.pyspy.txt"
for w in ${PYSPY_AT:-}; do off=${w%%:*}; [[ -s "$R.pyspy-at$off.raw" ]] && python3 "$PERF_HERE/pyspy_route.py" "$R.pyspy-at$off.raw" | head -60 > "$R.pyspy-at$off.txt"; done
echo "== $label  backend $(echo "$rev" | cut -c1-9)  host load $load0 → $load1  ${others:+OTHER VMs: $others}"
echo "   $calib"
cat "$R.report"
grep -E "^be health" "$R.probe.txt" 2>/dev/null || true
exit $verdict
