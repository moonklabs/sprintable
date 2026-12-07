#!/usr/bin/env bash
# One fleet run (docs/scale-test-100-people-2000-agents-design.md): every person's agents (agent_fleet.py, in --shards processes),
# every person's tab sitting in their own room (human_tabs.py), and two real browsers: one moving between menus, one sitting in
# person 1's room timing their agents' messages. Then judge with fleet_report.py.
#
#   CREDS=c.json OUT=dir PEOPLE=100 WORKING=0.25 TOOL=20 MSG=60 WINDOW=600 ./run_fleet.sh <label>
#
# CREDS: from seed_loadtest_people_agents.py. PEOPLE: use the first N people (the step test). SAMPLER: a command that prints server
# samples (sample_server.sh) — run for the whole window. Agents connect over RAMP seconds; the browsers' window opens after it.
#
# FLEET / FLEET_BASE: how to start agent_fleet.py and where it finds the backend. On a Mac with the server in a colima VM, the VM's port
# forwarding stops at about a thousand connections, so the agents must run inside the VM, on cores the server does not have
# (compose.laptop.yml pins the server to 0-3; fleet.Dockerfile builds the image):
#   FLEET="docker run --rm --network sprintable-load_default --cpuset-cpus 4,5 -v $here:$here -v $OUT:$OUT sprintable-fleet python"
#   FLEET_BASE=http://backend:8000
# FLEET_STREAM_BASE: where the agents' streams go when the install runs them in their own process (compose.laptop-split.yml:
#   http://realtime:8000). Unset: FLEET_BASE.
# OUT and CREDS must then be under a folder the VM mounts (colima: the home folder).
set -euo pipefail
label=$1
here=$(cd "$(dirname "$0")" && pwd)
FLEET=${FLEET:-uv run -q} FLEET_BASE=${FLEET_BASE:-http://localhost:8000}
SB=(); [[ -n "${FLEET_STREAM_BASE:-}" ]] && SB=(--stream-base "$FLEET_STREAM_BASE")
PEOPLE=${PEOPLE:-100} WORKING=${WORKING:-0.25} TOOL=${TOOL:-20} MSG=${MSG:-60} WINDOW=${WINDOW:-600} RAMP=${RAMP:-120} SHARDS=${SHARDS:-4} NAV=${NAV:-30}
mkdir -p "$OUT"
rooms="$OUT/$label.rooms.json"
[[ -s "$rooms" ]] || $FLEET "$here/agent_fleet.py" --base "$FLEET_BASE" --creds "$CREDS" --people "$PEOPLE" --make-rooms "$rooms" > /dev/null  # rooms made by an earlier step of the same run are kept
# every agent connected once before, as on any working day (WARM=0: measure day one, every agent's first connect)
[[ "${WARM:-1}" == 1 ]] && $FLEET "$here/agent_fleet.py" --base "$FLEET_BASE" --creds "$CREDS" --people "$PEOPLE" ${SB[@]+"${SB[@]}"} --warm > "$OUT/$label.warm.json"
per_person=$(python3 -c "import json,sys; c=json.load(open(sys.argv[1])); print(len(c['groups'][0]['agents']))" "$CREDS")
python3 - "$CREDS" "$OUT/$label.meta.json" <<EOF
import json, sys
json.dump({"people": $PEOPLE, "per_person": $per_person, "working": $WORKING, "tool_interval": $TOOL, "msg_interval": $MSG, "window": $WINDOW,
           "ramp": $RAMP, "shards": $SHARDS, "layout": json.load(open(sys.argv[1]))["layout"],
           "room_msg_rate": round($per_person * $WORKING) / $MSG if $MSG > 0 else 0}, open(sys.argv[2], "w"))
EOF
read -r menu_token room_token room_member < <(python3 - "$CREDS" <<'EOF'
import json, sys
h = json.load(open(sys.argv[1]))["humans"]
print(h[0]["access_token"], h[1]["access_token"], h[1]["member_id"])
EOF
)
room=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$rooms" "$room_member")
total=$((RAMP + 30 + WINDOW + 20))
sp=""
[[ -n "${SAMPLER:-}" ]] && { $SAMPLER > "$OUT/$label.samples" & sp=$!; }
pids=()
for s in $(seq 0 $((SHARDS - 1))); do
  $FLEET "$here/agent_fleet.py" --base "$FLEET_BASE" --creds "$CREDS" --rooms "$rooms" --people "$PEOPLE" --shard "$s" --shards "$SHARDS" ${SB[@]+"${SB[@]}"} --duration "$total" --ramp "$RAMP" \
    --working "$WORKING" --tool-interval "$TOOL" --msg-interval "$MSG" > "$OUT/$label.fleet-$s.json" & pids+=($!)
done
uv run -q "$here/human_tabs.py" --creds "$CREDS" --skip 2 --humans $((PEOPLE - 2)) --duration $((total - 10)) --ramp 20 --nav-interval "$NAV" --rooms "$rooms" \
  ${TABS_ARGS:-} > "$OUT/$label.tabs.json" & pids+=($!)
sleep $((RAMP + 30))  # every agent connected and the rooms busy before the browsers' window opens
uv run -q "$here/browser_probe.py" --token "$menu_token" --seconds "$WINDOW" --mode menu > "$OUT/$label.menu.json" & pids+=($!)
uv run -q "$here/browser_probe.py" --token "$room_token" --seconds "$WINDOW" --mode sit --stay-url "/chats/$room" --report-every 30 > "$OUT/$label.room.json" & pids+=($!)
wait "${pids[@]}"
[[ -n "$sp" ]] && { kill "$sp"; wait "$sp" 2>/dev/null || true; }
echo "$label done"
