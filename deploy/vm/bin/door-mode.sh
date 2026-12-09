#!/usr/bin/env bash
# door-mode.sh on | off | status        (RUNBOOK «door mode», story 5171)
# Door mode: this VM keeps only its Caddy; the web app and the database run on the Mac, which holds one outbound ssh connection to this VM (the second sshd, port 2222) that opens
# 172.17.0.1:18053 (the Mac's door) and :18058 (the Mac's backend). `on` puts Caddyfile.door in place of the release's Caddyfile and reloads the running Caddy; `off` puts the release's back.
#   • the candidate is validated by the running Caddy container itself (`caddy validate`) BEFORE it replaces anything; a reload that fails puts the old file back and reloads again;
#   • the replacement is atomic (write next to the file, rename): a crash leaves the old or the new file, never half of one;
#   • the release's own file is kept as Caddyfile.release for `off`; a second `on` never overwrites it with the door file;
#   • the VM's deploy timer is stopped while door mode is on (a deploy would put the release's Caddyfile back and send people to this VM's stale app) and started again by `off` — only if `on` stopped it.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$here/lib.sh"

cfg_opt() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], sys.argv[3]))' "$SPRINTABLE_CONFIG" "$1" "$2"; }
install_dir="$(cfg_opt install_dir /opt/sprintable)"
dir="$install_dir/runtime/caddy"            # the folder the stack's Caddy mounts as /etc/caddy (read-only inside); the host side writes it
door_src="${DOOR_CADDYFILE:-$install_dir/bin/Caddyfile.door}"
stopped_marker="$install_dir/runtime/door-mode.timer-stopped"

usage() { echo "usage: $0 on | off | status" >&2; exit 2; }
[ "$#" -eq 1 ] || usage

caddy_id() { # exactly one running Caddy container of the stack
  local ids
  ids="$(docker ps -q --filter label=com.docker.compose.project=sprintable --filter label=com.docker.compose.service=caddy)"
  [ -n "$ids" ] && [ "$(printf '%s\n' "$ids" | wc -l)" -eq 1 ] || { echo "the stack's Caddy container is not running (exactly one expected)" >&2; return 1; }
  printf %s "$ids"
}
in_door_mode() { [ -f "$dir/Caddyfile.release" ]; }
reload() { docker exec "$1" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; }
place() { # place <source file> — atomic replace of the live Caddyfile
  local tmp="$dir/.Caddyfile.new"
  cp "$1" "$tmp" && chmod 0644 "$tmp" && sync "$tmp" && mv -f "$tmp" "$dir/Caddyfile"
}

case "$1" in
  on)
    [ -f "$door_src" ] || { echo "$door_src is missing (re-run bootstrap.sh)" >&2; exit 1; }
    cid="$(caddy_id)"
    cand="$dir/.Caddyfile.door-candidate"
    cp "$door_src" "$cand"
    docker exec "$cid" caddy validate --config /etc/caddy/.Caddyfile.door-candidate --adapter caddyfile > /dev/null || { rm -f "$cand"; echo "the door Caddyfile does not validate — nothing changed" >&2; exit 1; }
    rm -f "$cand"
    was_on=no; ! in_door_mode || was_on=yes
    if [ "$was_on" = no ]; then cp "$dir/Caddyfile" "$dir/Caddyfile.release"; fi
    prev="$dir/.Caddyfile.prev"; cp "$dir/Caddyfile" "$prev"
    if [ "$(systemctl is-active sprintable-deploy.timer || true)" = active ]; then systemctl stop sprintable-deploy.timer && : > "$stopped_marker"; fi
    place "$door_src"
    if ! reload "$cid"; then
      echo "reload failed — putting the previous Caddyfile back" >&2
      place "$prev"; reload "$cid" > /dev/null || true
      rm -f "$prev"
      if [ "$was_on" = no ]; then rm -f "$dir/Caddyfile.release"; if [ -f "$stopped_marker" ]; then systemctl start sprintable-deploy.timer && rm -f "$stopped_marker"; fi; fi
      exit 1
    fi
    rm -f "$prev"
    echo "door mode ON — the app name, the API name and the realtime name now go to 172.17.0.1:18053 / :18058 (the Mac). The VM deploy timer is stopped." ;;
  off)
    in_door_mode || { echo "door mode is not on (no Caddyfile.release) — nothing to do"; exit 0; }
    cid="$(caddy_id)"
    place "$dir/Caddyfile.release"
    reload "$cid" || { echo "reload failed — the release's Caddyfile IS in place but Caddy did not take it; run: docker exec $cid caddy reload --config /etc/caddy/Caddyfile" >&2; exit 1; }
    rm -f "$dir/Caddyfile.release"
    if [ -f "$stopped_marker" ]; then systemctl start sprintable-deploy.timer && rm -f "$stopped_marker"; fi
    echo "door mode OFF — the release's Caddyfile is back (the stack's own backend and frontend answer again)." ;;
  status)
    if in_door_mode; then echo "door mode: ON"; else echo "door mode: off"; fi
    if cmp -s "$dir/Caddyfile" "$door_src" 2>/dev/null; then echo "live Caddyfile: the door file"; else echo "live Caddyfile: not the door file"; fi
    echo "deploy timer: $(systemctl is-active sprintable-deploy.timer || true)"
    for p in 18053 18058; do
      if ss -ltn 2>/dev/null | grep -q "172.17.0.1:$p "; then echo "port $p: listening (the Mac is connected)"; else echo "port $p: nothing listening (the Mac is NOT connected)"; fi
    done ;;
  *) usage ;;
esac
