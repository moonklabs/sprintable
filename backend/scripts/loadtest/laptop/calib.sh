#!/usr/bin/env bash
# usage: calib.sh <seconds> [<out>] — the same fixed CPU work on the server's cores (cpuset 0-3) every 5 s; prints the mean process ms and wall ms.
# Reading: with the stack idle and the Mac quiet the process ms is about 23-26. During a normal-activity run it was 29-30 ms. Well above that
# (e.g. 38 or 67 ms) means the cores themselves give less per CPU-second — another VM or the Mac is busy — and the run's server numbers are
# inflated by the rig, not the app. Compare runs only at similar calibration (or interleave them: ab.sh).
source "$(dirname "$0")/lib.sh"
secs=${1:?seconds}; out=${2:-/dev/null}
docker run --rm --cpuset-cpus 0-3 --entrypoint python sprintable-load-backend -c "
import time
end = time.time() + $secs
while time.time() < end:
    w0, p0 = time.perf_counter(), time.process_time()
    s = 0
    for i in range(400000):
        s += i * i
    print(round((time.process_time() - p0) * 1000, 1), round((time.perf_counter() - w0) * 1000, 1), flush=True)
    time.sleep(5)
" | tee "$out" | awk '{p+=$1; w+=$2; n++} END {printf "calib n=%d process ms avg %.1f  wall ms avg %.1f\n", n, p/n, w/n}'
