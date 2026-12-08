#!/usr/bin/env bash
# usage: lan_pair.sh up <tag A> <tag B> [people] [agents per person] [hours] | load | down | status
# Two stacks side by side in the test VM for a person to try by hand from another device on the same Wi-Fi, under the same agent load:
#   side 1 — images sprintable-load-{backend,frontend}:<tag A>, project sprintable-load, cores 0-2, web on <mac ip>:3108
#   side 2 — images sprintable-load-{backend,frontend}:<tag B>, project sprintable-lan2, cores 3-5, web on <mac ip>:3109
# Each side: fresh db, <people> × <agents per person> in one org (default 25 × 20 = 500 agents), streams in their own process, two API
# workers (the measured S1 shape), one room per person. Person 0 of each side gets a password so a human can sign in through the form;
# the email and password are written to $PERF_KEEP/lan-login.txt (mode 600) — never printed. `load` starts each side's agents and the
# other people's tabs for <hours> (default 3; people's tokens last 4 h). `down` stops both stacks and the load and deletes the creds.
# colima forwards the web ports on every Mac address, so the Wi-Fi reaches them; db and backend are bound to the VM's 127.0.0.1 (not on the Wi-Fi).
source "$(dirname "$0")/lib.sh"
perf_require_env
export SPLIT=1 WORKERS2=1
ip=$(ipconfig getifaddr en0 || ipconfig getifaddr en1)
sides=(1 2)
proj() { [[ $1 == 1 ]] && echo sprintable-load || echo sprintable-lan2; }
cores() { [[ $1 == 1 ]] && echo 0-2 || echo 3-5; }
webport() { echo $((3107 + $1)); }
overlay() { echo "$PERF_KEEP/lan-$1.yml"; }
state=$PERF_KEEP/lan-pair.state   # tags, people, per person, hours

write_overlay() {  # <side> <tag>
  local s=$1 tag=$2 c; c=$(cores "$s")
  cat > "$(overlay "$s")" <<EOF
services:
  db:
    cpuset: "$c"
    mem_limit: 2g
    memswap_limit: 2g
    ports: !override ["127.0.0.1:$((5431 + s)):5432"]
  backend:
    image: sprintable-load-backend:$tag
    pull_policy: never
    cpuset: "$c"
    mem_limit: 1536m
    memswap_limit: 1536m
    ports: !override ["127.0.0.1:$((7999 + s)):8000"]
    environment:
      APP_BASE_URL: http://$ip:$(webport "$s")
  realtime:
    image: sprintable-load-backend:$tag
    pull_policy: never
    cpuset: "$c"
    mem_limit: 1g
    memswap_limit: 1g
  frontend:
    image: sprintable-load-frontend:$tag
    pull_policy: never
    cpuset: "$c"
    mem_limit: 768m
    memswap_limit: 768m
    ports: !override ["$(webport "$s"):3108"]
    environment:
      APP_BASE_URL: http://$ip:$(webport "$s")
EOF
}

side_env() { echo "PERF_PROJECT=$(proj "$1") EXTRA_OVERLAY=$(overlay "$1") PERF_FLEET_CPUS=$(cores "$1")"; }

stop_load() {
  pkill -f "human_tabs.py.*lan-pair-" 2>/dev/null || true
  docker ps -q --filter ancestor=sprintable-fleet | xargs -r docker rm -f >/dev/null 2>&1 || true
}

case "${1:-}" in
  up)
    tagA=${2:?tag A}; tagB=${3:?tag B}; people=${4:-25}; per=${5:-20}; hours=${6:-3}
    for t in "$tagA" "$tagB"; do
      docker image inspect "sprintable-load-backend:$t" "sprintable-load-frontend:$t" >/dev/null || { echo "no images for tag $t (build.sh backend/frontend <ref> $t)" >&2; exit 1; }
    done
    echo "$tagA $tagB $people $per $hours" > "$state"
    pw=$(python3 -c "import secrets; print(secrets.token_urlsafe(12))")
    : > "$PERF_KEEP/lan-login.txt"; chmod 600 "$PERF_KEEP/lan-login.txt"
    stop_load
    for s in "${sides[@]}"; do
      t=$tagA; [[ $s == 2 ]] && t=$tagB
      write_overlay "$s" "$t"
      env $(side_env "$s") "$PERF_HERE/reset_db.sh" | tail -1
      env $(side_env "$s") "$PERF_HERE/seed.sh" "$people" "$per" one-org "lan-pair-$s"
      R=$PERF_RUNS/lan-pair-$s
      env $(side_env "$s") bash -c "source '$PERF_HERE/lib.sh'; \$PERF_FLEET '$PERF_LT/agent_fleet.py' --base http://backend:8000 --creds '$R.creds.json' --people $people --make-rooms '$R.rooms.json'" >/dev/null
      email=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['humans'][0]['email'])" "$R.creds.json")
      # the password goes in through stdin, so it is on no command line
      printf '%s' "$pw" | docker exec -i "$(proj "$s")-backend-1" python -c "
import sys, asyncio
from sqlalchemy import update
from app.core.security import hash_password
from app.core.database import async_session_factory
from app.models.user import User
pw = sys.stdin.read()
async def main():
    async with async_session_factory() as db:
        r = await db.execute(update(User).where(User.email == '$email').values(hashed_password=hash_password(pw)))
        await db.commit(); print('password set for', r.rowcount, 'user')
asyncio.run(main())"
      rev=$(docker inspect -f '{{index .Config.Labels "sprintable.rev"}}' "$(proj "$s")-backend-1" | cut -c1-9)
      printf 'side %s (%s, tag %s): http://%s:%s\n  email: %s\n  password: %s\n\n' "$s" "$rev" "$t" "$ip" "$(webport "$s")" "$email" "$pw" >> "$PERF_KEEP/lan-login.txt"
    done
    echo "both sides up and seeded; sign-in details in $PERF_KEEP/lan-login.txt — next: lan_pair.sh load" ;;
  load)
    read -r tagA tagB people per hours < "$state"
    secs=$(python3 -c "print(int($hours * 3600))")
    stop_load
    for s in "${sides[@]}"; do
      R=$PERF_RUNS/lan-pair-$s
      for sh in 0 1; do
        nohup env $(side_env "$s") bash -c "source '$PERF_HERE/lib.sh'; \$PERF_FLEET '$PERF_LT/agent_fleet.py' --base http://backend:8000 --stream-base http://realtime:8000 \
          --creds '$R.creds.json' --rooms '$R.rooms.json' --people $people --shard $sh --shards 2 --duration $secs --ramp 120 \
          --working 0.25 --tool-interval 20 --msg-interval 60" > "$R.fleet-$sh.json" 2>&1 &
      done
      # person 0 is the human at the other device; the rest sit in their rooms and move between menus every ~30 s
      (cd "$PERF_LT" && nohup uv run -q human_tabs.py --base "http://localhost:$(webport "$s")" --creds "$R.creds.json" --skip 1 \
        --humans $((people - 1)) --duration "$secs" --ramp 20 --nav-interval 30 --rooms "$R.rooms.json" > "$R.tabs.json" 2>&1 &)
    done
    echo "load running for $hours h on both sides; open http://$ip:3108 and http://$ip:3109" ;;
  status)
    for s in "${sides[@]}"; do
      echo "side $s: $(docker ps --filter "name=$(proj "$s")-" --format '{{.Names}} {{.Status}}' | tr '\n' ';')"
    done
    echo "fleet containers: $(docker ps -q --filter ancestor=sprintable-fleet | wc -l | tr -d ' ')  tabs: $(pgrep -f "human_tabs.py.*lan-pair-" | wc -l | tr -d ' ')"
    docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' | grep -E "sprintable-(load|lan2)-" ;;
  down)
    stop_load
    for s in "${sides[@]}"; do env $(side_env "$s") bash -c "source '$PERF_HERE/lib.sh'; perf_dc down --remove-orphans 2>&1 | tail -1"; done
    rm -f "$PERF_RUNS"/lan-pair-*.creds.json "$PERF_KEEP/lan-login.txt" "$state"
    echo "both stacks down, creds and sign-in file deleted" ;;
  *) echo "usage: lan_pair.sh up <tag A> <tag B> [people] [agents per person] [hours] | load | status | down" >&2; exit 2 ;;
esac
