#!/usr/bin/env bash
# door-mode.sh on | off | status        (RUNBOOK «door mode», story 5171)
# Door mode: this VM keeps only its Caddy; the web app and the database run on the Mac, which holds one outbound ssh connection to this VM (the second sshd, port 2222) that opens
# 172.17.0.1:18053 (the Mac's door) and :18058 (the Mac's backend). `on` puts Caddyfile.door in place of the release's Caddyfile and reloads the running Caddy; `off` puts the release's back.
#   • the candidate is validated by the running Caddy container itself (`caddy validate`) BEFORE it replaces anything; a reload that fails puts the old file back and reloads again;
#   • the replacement is atomic (write next to the file, rename): a crash leaves the old or the new file, never half of one;
#   • the release's own file is kept as Caddyfile.release for `off`; a second `on` never overwrites it with the door file;
#   • the VM's deploy timer is stopped while door mode is on (a deploy would put the release's Caddyfile back and send people to this VM's stale app) and started again by `off` — only if `on` stopped it;
#   • one door-mode run at a time (its own lock), and `on` / `off` wait for a deploy that is running right now (the deployer's own lock) before they change anything — a deploy that is half way
#     would otherwise install the release's Caddyfile after the swap. Never run deployer.py by hand while door mode is on (RUNBOOK §14).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$here/lib.sh"

cfg_opt() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], sys.argv[3]))' "$SPRINTABLE_CONFIG" "$1" "$2"; }
install_dir="$(cfg_opt install_dir /opt/sprintable)"
dir="$install_dir/runtime/caddy"            # the folder the stack's Caddy mounts as /etc/caddy (read-only inside); the host side writes it
door_src="${DOOR_CADDYFILE:-$install_dir/bin/Caddyfile.door}"
stopped_marker="$install_dir/runtime/door-mode.timer-stopped"
state_dir="$(cfg_opt state_dir /var/lib/sprintable-deploy)"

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

# locks: held by file descriptors 8 (this script) and 9 (the deployer's lock file) until the script ends. A lock taken by the python child stays: it belongs to the open file, which this shell keeps open.
lock_wait() { # lock_wait <fd> <seconds> — wait up to <seconds> for an exclusive lock on the file open as <fd>
  python3 -c '
import fcntl, sys, time
fd, limit = int(sys.argv[1]), float(sys.argv[2])
end = time.monotonic() + limit
while True:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except BlockingIOError:
        if time.monotonic() >= end:
            sys.exit(1)
        time.sleep(0.5)
' "$1" "$2"
}
timer_stopped_by_me=no; committed=no; release_saved_by_me=no; prev_made_by_me=no
prev="$dir/.Caddyfile.prev"
cleanup() { # an `on` that stops half way puts everything back in this order: the live file, the saved release file, then the timer (and its marker only after the timer is really started)
  local rc=$?
  set +e   # every step below is best-effort: a failing `rm` must not stop the timer from being started again
  if [ "$committed" != yes ]; then
    if [ "$prev_made_by_me" = yes ]; then place "$prev" || rc=1; rm -f "$prev"; fi   # only a copy THIS run made: a left-over one of a killed run is never put over the live file
    if [ "$release_saved_by_me" = yes ]; then rm -f "$dir/Caddyfile.release"; fi
    if [ "$timer_stopped_by_me" = yes ]; then
      if systemctl start sprintable-deploy.timer; then rm -f "$stopped_marker"
      else echo "COULD NOT START sprintable-deploy.timer again — the marker stays, so door-mode.sh off starts it" >&2; rc=1; fi
    fi
  fi
  exit "$rc"
}
if [ "$1" = on ] || [ "$1" = off ]; then
  trap cleanup EXIT
  mkdir -p "$install_dir/runtime" "$state_dir"
  exec 8> "$install_dir/runtime/door-mode.lock"
  lock_wait 8 0 || { echo "another door-mode.sh is running" >&2; exit 1; }
  exec 9> "$state_dir/lock"
  lock_wait 9 "${DOOR_DEPLOY_WAIT:-900}" || { echo "a deploy is still running after ${DOOR_DEPLOY_WAIT:-900} s — nothing changed" >&2; exit 1; }
fi

case "$1" in
  on)
    [ -f "$door_src" ] || { echo "$door_src is missing (re-run bootstrap.sh)" >&2; exit 1; }
    cid="$(caddy_id)"
    cand="$dir/.Caddyfile.door-candidate"
    cp "$door_src" "$cand"
    docker exec "$cid" caddy validate --config /etc/caddy/.Caddyfile.door-candidate --adapter caddyfile > /dev/null || { rm -f "$cand"; echo "the door Caddyfile does not validate — nothing changed" >&2; exit 1; }
    rm -f "$cand"
    was_on=no; ! in_door_mode || was_on=yes
    if [ "$was_on" = no ]; then cp "$dir/Caddyfile" "$dir/Caddyfile.release"; release_saved_by_me=yes; fi
    cp "$dir/Caddyfile" "$prev"; prev_made_by_me=yes
    # the timer's state must be KNOWN before anything changes: «active» is stopped (marker first), «inactive» / «failed» is not running; anything else (systemd not answering) aborts
    timer_state="$(systemctl is-active sprintable-deploy.timer || true)"
    case "$timer_state" in active | inactive | failed) ;; *) echo "cannot tell whether sprintable-deploy.timer is running (systemctl said: «${timer_state:-nothing}») — nothing changed" >&2; exit 1 ;; esac
    if [ "$timer_state" = active ]; then
      : > "$stopped_marker"; timer_stopped_by_me=yes   # the record first, the stop after it
      systemctl stop sprintable-deploy.timer
    fi
    place "$door_src"
    if ! reload "$cid"; then
      echo "reload failed — putting the previous Caddyfile back" >&2
      place "$prev"; reload "$cid" > /dev/null || true
      exit 1   # the exit trap removes the previous-file copy and the saved release file (this run's) and gives the timer back
    fi
    committed=yes   # Caddy took the door file: from here nothing is rolled back; the copy below is housekeeping
    rm -f "$prev" || echo "warning: could not remove $prev (harmless: a later run ignores a copy it did not make)" >&2
    echo "door mode ON — the app name, the API name and the realtime name now go to 172.17.0.1:18053 / :18058 (the Mac). The VM deploy timer is stopped." ;;
  off)
    if ! in_door_mode; then
      # a timer that an earlier `off` could not start again is started here (the marker says that `on` stopped it)
      if [ -f "$stopped_marker" ]; then
        systemctl start sprintable-deploy.timer && rm -f "$stopped_marker" && { echo "door mode is not on; the deploy timer is started again"; exit 0; }
        echo "COULD NOT START sprintable-deploy.timer — the marker stays; try again" >&2; exit 1
      fi
      echo "door mode is not on (no Caddyfile.release) — nothing to do"; exit 0
    fi
    cid="$(caddy_id)"
    place "$dir/Caddyfile.release"
    reload "$cid" || { echo "reload failed — the release's Caddyfile IS in place but Caddy did not take it; run: docker exec $cid caddy reload --config /etc/caddy/Caddyfile" >&2; exit 1; }
    committed=yes   # Caddy took the release's file: the mode IS off now, whatever the housekeeping below does
    rm -f "$dir/Caddyfile.release" || echo "warning: could not remove $dir/Caddyfile.release — the live file IS the release's; remove that file by hand (status says «ON» until then)" >&2
    if [ -f "$stopped_marker" ]; then
      if systemctl start sprintable-deploy.timer; then rm -f "$stopped_marker" || echo "warning: could not remove $stopped_marker (harmless: the timer is running; a later off only starts it again)" >&2
      else echo "door mode is OFF (the release's Caddyfile is back) but sprintable-deploy.timer COULD NOT be started — the marker stays; run door-mode.sh off again" >&2; exit 1; fi
    fi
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
