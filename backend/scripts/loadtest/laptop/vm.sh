#!/usr/bin/env bash
# usage: vm.sh up | status | stop
#   up     — start the test VM (colima profile $PERF_VM, 6 cores / 10 GB: the 4-core server + 2 cores for the agents' load generator).
#            Creates it on first use. Never touches another colima profile.
#   status — the VM's line from `colima list`, and the other colima VMs that are running (they share this Mac's cores: a run next to a
#            busy one is contended — see doctor.sh's core calibration)
#   stop   — stop the test VM (its containers and volumes stay)
source "$(dirname "$0")/lib.sh"
case "${1:-status}" in
  up)
    if colima list 2>/dev/null | awk 'NR>1{print $1, $2}' | grep -qx "$PERF_VM Running"; then echo "$PERF_VM already running"
    else colima start --profile "$PERF_VM" --cpu 6 --memory 10 --disk 40 --runtime docker; fi ;;
  status)
    colima list 2>/dev/null | awk -v vm="$PERF_VM" 'NR==1 || $1==vm'
    others=$(colima list 2>/dev/null | awk -v vm="$PERF_VM" 'NR>1 && $1!=vm && $2=="Running"{print $1" ("$4" cpus)"}')
    [[ -n "$others" ]] && echo "other VMs running on this Mac: $others" || echo "no other colima VM running" ;;
  stop) colima stop --profile "$PERF_VM" ;;
  *) echo "usage: vm.sh up|status|stop" >&2; exit 2 ;;
esac
