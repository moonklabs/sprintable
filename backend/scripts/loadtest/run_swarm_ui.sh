#!/usr/bin/env bash
# Paired server + browser measurement while agents are active. One scenario per call:
#   run_swarm_ui.sh <label> <agents> <msg_rate> [stay_url] [mode]   (mode: menu|sit|type|navout, see browser_probe.py)
# agents=0 → no swarm (idle baseline). The swarm starts first; the browser probe runs inside its window, so both see the
# same load. Writes <OUT>/<label>.swarm.json, <label>.browser.json and <label>.samples (backend/db CPU, pg connections).
# Env: CREDS (seed_loadtest_org_agents.py JSON), HUMAN_EMAIL, HUMAN_PWFILE, HUMAN_MEMBER_ID, OUT, CONV_ID (optional, reuse a room),
#      ROOM_SIZE (default 20), WINDOW (browser seconds, default 45), SAMPLER (optional script that samples until killed),
#      REPORT_EVERY (sit mode: busy % series every N s), CPU_PROFILE (set to write <label>.cpuprofile), INIT_SCRIPT (JS injected before the app; what-if fixes).
set -euo pipefail
label=$1 agents=$2 rate=$3 stay=${4:-} mode=${5:-menu}
here=$(cd "$(dirname "$0")" && pwd)
WINDOW=${WINDOW:-45} ROOM_SIZE=${ROOM_SIZE:-20}
mkdir -p "$OUT"
sp=""
[[ -n "${SAMPLER:-}" ]] && { "$SAMPLER" > "$OUT/$label.samples" & sp=$!; }
swp=""
if (( agents > 0 )); then
  args=(--creds "$CREDS" --agents "$agents" --duration $((WINDOW + 25)) --ramp 5 --rest-interval 10)
  if [[ "$rate" != "0" ]]; then
    args+=(--msg-rate "$rate" --room-size "$ROOM_SIZE" --human-member-id "$HUMAN_MEMBER_ID")
    [[ -n "${CONV_ID:-}" ]] && args+=(--conv-id "$CONV_ID")
  fi
  uv run -q "$here/agent_swarm.py" "${args[@]}" > "$OUT/$label.swarm.json" & swp=$!
  sleep 12  # agents connected and the room busy before the browser window opens
fi
bargs=(--email "$HUMAN_EMAIL" --password-file "$HUMAN_PWFILE" --seconds "$WINDOW")
[[ -n "$stay" ]] && bargs+=(--stay-url "$stay")
bargs+=(--mode "$mode")
[[ -n "${REPORT_EVERY:-}" ]] && bargs+=(--report-every "$REPORT_EVERY")
[[ -n "${INIT_SCRIPT:-}" ]] && bargs+=(--init-script "$INIT_SCRIPT")
[[ -n "${CPU_PROFILE:-}" ]] && bargs+=(--cpu-profile "$OUT/$label.cpuprofile")
uv run -q "$here/browser_probe.py" "${bargs[@]}" > "$OUT/$label.browser.json"
[[ -n "$swp" ]] && wait "$swp"
[[ -n "$sp" ]] && { kill "$sp"; wait "$sp" 2>/dev/null || true; }
echo "$label done"
