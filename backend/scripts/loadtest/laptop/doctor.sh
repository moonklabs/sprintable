#!/usr/bin/env bash
# usage: doctor.sh [--calib] — READ-ONLY: is the test rig worth measuring on right now? Changes nothing (no build, no restart, no reset).
# Prints one line per check, OK / WARN / FAIL, and exits 1 if any FAIL. --calib adds a 60 s core calibration (calib.sh) — run it with the
# stack idle; it costs a minute of the server's cores.
#   FAIL  the VM is down, the stack's containers are missing or unhealthy, the load generator image is missing
#   WARN  the backend image is not this checkout's HEAD (say which commit you measure), another colima VM is running, the Mac is busy,
#         a run is in progress (a fleet container is up — do not start a second run next to it), leftover creds files
source "$(dirname "$0")/lib.sh"
fail=0
ok() { echo "OK    $*"; }
warn() { echo "WARN  $*"; }
bad() { echo "FAIL  $*"; fail=1; }

if colima list 2>/dev/null | awk 'NR>1{print $1, $2}' | grep -qx "$PERF_VM Running"; then ok "VM $PERF_VM running ($(colima list 2>/dev/null | awk -v vm="$PERF_VM" '$1==vm{print $4" cpus, "$5}'))"
else bad "VM $PERF_VM not running — vm.sh up"; echo "(the rest needs the VM)"; exit 1; fi
others=$(colima list 2>/dev/null | awk -v vm="$PERF_VM" 'NR>1 && $1!=vm && $2=="Running"{print $1}' | tr '\n' ' ')
[[ -n "$others" ]] && warn "other colima VMs running: $others— they share this Mac's cores; leave them alone (not ours), but compare only runs that had the same neighbours" || ok "no other colima VM running"
load=$(sysctl -n vm.loadavg | tr -d '{}'); ncpu=$(sysctl -n hw.ncpu)
awk -v l="$load" -v n="$ncpu" 'BEGIN{split(l,a," "); exit !(a[1] > n*0.5)}' && warn "Mac load average $load on $ncpu cores — busy; the top processes: $(ps -Ao pcpu,comm -r | sed -n '2,4p' | awk '{printf "%s%% %s; ", $1, $NF}' | sed 's#/[^ ]*/##g')" || ok "Mac load average $load on $ncpu cores"

for c in db backend frontend; do
  s=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$PERF_PROJECT-$c-1" 2>/dev/null || echo missing)
  [[ "$s" == "running healthy" || ( "$c" == frontend && "$s" == running* ) ]] && ok "$c: $s" || bad "$c: $s — reset_db.sh (or run.sh, which resets) brings the stack up"
done
rt=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$PERF_PROJECT-realtime-1" 2>/dev/null || echo "not there")
ok "realtime (streams' own process, SPLIT=1): $rt"
for c in backend realtime db; do
  cs=$(docker inspect -f '{{.HostConfig.CpusetCpus}}' "$PERF_PROJECT-$c-1" 2>/dev/null || true)
  [[ -z "$cs" ]] && continue
  [[ "$cs" == 0-3 ]] && ok "$c pinned to cores $cs" || warn "$c on cores '$cs', not 0-3 — the 4-core laptop scene needs compose.laptop.yml"
done
workers=$(docker exec "$PERF_PROJECT-backend-1" sh -c 'ls /proc/[0-9]*/comm | xargs grep -lxE "uvicorn|python[0-9.]*" 2>/dev/null | wc -l' 2>/dev/null || echo "?")
ok "backend python processes: $workers (WORKERS2=1 gives a master + 2 workers)"

head=$(git -C "$PERF_REPO" rev-parse HEAD)
rev=$(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' "$PERF_PROJECT-backend-1" 2>/dev/null || true)
latest=$(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' sprintable-load-backend:latest 2>/dev/null || true)
if [[ -z "$rev" ]]; then warn "the running backend has no sprintable.rev label — built outside build.sh; what it runs is unknown"
elif [[ "$rev" == "$head" ]]; then ok "backend runs this checkout's HEAD ${head:0:9}"
else warn "backend runs ${rev:0:9} ($(git -C "$PERF_REPO" log -1 --format=%s "$rev" 2>/dev/null | cut -c1-60 || echo 'not in this checkout')), HEAD is ${head:0:9} — build.sh backend && build.sh use <tag> to measure HEAD"; fi
[[ -n "$latest" && "$latest" != "$rev" ]] && warn "the next run (run.sh recreates the stack) uses :latest = ${latest:0:9}, not the running ${rev:0:9}"
docker image inspect sprintable-fleet >/dev/null 2>&1 && ok "load generator image sprintable-fleet present" || bad "no sprintable-fleet image — build.sh fleet"

fleet=$(docker ps --filter ancestor=sprintable-fleet -q | wc -l | tr -d ' ')
if [[ -d "$PERF_RUNS/.run.lock" ]] && kill -0 "$(cat "$PERF_RUNS/.run.lock/pid" 2>/dev/null || echo 0)" 2>/dev/null; then
  fleet=$((fleet + 1)); warn "run.sh holds the run lock: $(cat "$PERF_RUNS/.run.lock/label" 2>/dev/null) (reset/seed/warm or measuring)"
fi
[[ "$fleet" != 0 ]] && warn "$fleet load generator container(s) running — a run is in progress; do not start another or reset the stack" || ok "no run in progress"
creds=$(find "$PERF_RUNS" -maxdepth 1 -name "*.creds.json" | wc -l | tr -d ' ')
[[ "$creds" != 0 ]] && warn "$creds creds files in $PERF_RUNS (API keys, tokens) — cleanup.sh deletes them" || ok "no creds files left"
[[ -f "$PERF_ENV" ]] && ok "env file $PERF_ENV (secrets — never into evidence)" || warn "no $PERF_ENV yet — the first run.sh makes it from the repo .env"

if [[ "${1:-}" == --calib ]]; then
  [[ "$fleet" != 0 ]] && warn "skipping calibration: a run is in progress" || echo "INFO  $("$PERF_HERE/calib.sh" 60) — idle reference 23-26 ms; higher = the rig gives less per CPU-second"
fi
exit $fail
