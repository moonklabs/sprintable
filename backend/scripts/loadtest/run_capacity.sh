#!/usr/bin/env bash
# The capacity scenario: one organization on one server with AGENTS agents and HUMANS people, all at once.
#   run_capacity.sh <label>
# - agents (agent_swarm.py): every agent holds its stream and makes its REST calls; together they post MSG_RATE messages/s into one room;
# - people (human_tabs.py): HUMANS-2 tabs through the web app — each holds its stream, asks presence again on presence frames, reads after a reconnect what the app reads
#   (ROOM_HUMANS-1 of them as tabs sitting in the room), changes screens every NAV s;
# - two real browsers (browser_probe.py) are the last two people: one changes screens (menu navigation time · main thread), one sits in the agents' room
#   (main-thread busy % every 15 s while the room grows). ROOM_HUMANS people (the room browser among them) are in the agents' room.
# Writes <OUT>/<label>.{swarm,tabs,menu,room}.json and <label>.samples (container CPU · pg connections, with SAMPLER).
# Env: CREDS (seed_loadtest_org_agents.py <agents+1> <humans>), OUT, AGENTS (20), HUMANS (100), MSG_RATE (0.7), ROOM_HUMANS (10), NAV (30), WINDOW (120), SAMPLER, CONV_ID,
#      TABS_ARGS (extra human_tabs.py flags, e.g. --no-presence-refetch).
set -euo pipefail
label=$1
here=$(cd "$(dirname "$0")" && pwd)
AGENTS=${AGENTS:-20} HUMANS=${HUMANS:-100} MSG_RATE=${MSG_RATE:-0.7} ROOM_HUMANS=${ROOM_HUMANS:-10} NAV=${NAV:-30} WINDOW=${WINDOW:-120}
mkdir -p "$OUT"
read -r menu_token room_token room_ids < <(python3 - "$CREDS" "$ROOM_HUMANS" <<'EOF'
import json, sys
c = json.load(open(sys.argv[1])); h = c["humans"]; n = int(sys.argv[2])
# the agents' creator (the org owner) must be in a room that has people in it (AGENT_MESSAGE_POLICY_DENIED otherwise)
print(h[0]["access_token"], h[1]["access_token"], ",".join([c["owner_member_id"]] + [x["member_id"] for x in h[1 : 1 + n]]))
EOF
)
sp=""
[[ -n "${SAMPLER:-}" ]] && { "$SAMPLER" > "$OUT/$label.samples" & sp=$!; }
swarm_args=(--creds "$CREDS" --agents "$AGENTS" --duration $((WINDOW + 60)) --ramp 10 --rest-interval 10 --msg-rate "$MSG_RATE" --room-size "$AGENTS" --human-member-id "$room_ids" --room-file "$OUT/$label.room-id")
[[ -n "${CONV_ID:-}" ]] && swarm_args+=(--conv-id "$CONV_ID")
uv run -q "$here/agent_swarm.py" "${swarm_args[@]}" > "$OUT/$label.swarm.json" & swp=$!
uv run -q "$here/human_tabs.py" --creds "$CREDS" --skip 2 --humans $((HUMANS - 2)) --duration $((WINDOW + 45)) --ramp 20 --nav-interval "$NAV" --room-file "$OUT/$label.room-id" --in-room $((ROOM_HUMANS - 1)) ${TABS_ARGS:-} > "$OUT/$label.tabs.json" & tp=$!
sleep 30  # agents and tabs connected, the room busy, before the browsers' window opens
conv=$(cat "$OUT/$label.room-id")
uv run -q "$here/browser_probe.py" --token "$menu_token" --seconds "$WINDOW" --mode menu > "$OUT/$label.menu.json" & mp=$!
uv run -q "$here/browser_probe.py" --token "$room_token" --seconds "$WINDOW" --mode sit --stay-url "/chats/$conv" --report-every 15 > "$OUT/$label.room.json" & rp=$!
wait "$mp" "$rp" "$tp" "$swp"
[[ -n "$sp" ]] && { kill "$sp"; wait "$sp" 2>/dev/null || true; }
echo "$label done (room $conv)"
