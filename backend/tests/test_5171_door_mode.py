"""story 5171 — door mode of the VM (deploy/vm): the app and the database run on the Mac, the VM keeps only its Caddy, the Mac holds one outbound ssh connection that opens two ports on
the docker bridge. These tests pin the static files (the door Caddyfile is the standard one with three upstreams changed; the second sshd allows exactly those two ports and nothing else)
and RUN bin/door-mode.sh for real against a fake docker / systemctl / ss — nothing here talks to a VM."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

_VM = Path(__file__).resolve().parents[2] / "deploy" / "vm"
_BRIDGE, _APP_PORT, _API_PORT = "172.17.0.1", "18053", "18058"


def _code(text: str) -> str:
    return re.sub(r"(?m)^\s*#.*$", "", text)


# ───────────────────────── the door Caddyfile is the standard one with three upstreams changed ─────────────────────────


def test_the_door_caddyfile_is_the_standard_one_with_only_the_upstreams_changed() -> None:
    std, door = (_VM / "Caddyfile").read_text(), (_VM / "Caddyfile.door").read_text()
    back = door
    back = re.sub(r"(?m)^\t+header_up Host 127\.0\.0\.1\n", "", back)
    back = back.replace(f"reverse_proxy {_BRIDGE}:{_API_PORT} {{", "reverse_proxy backend:8000 {")
    back = back.replace(f"reverse_proxy {_BRIDGE}:{_APP_PORT} {{", "reverse_proxy frontend:3000 {")
    back = re.sub(r"\A(?:# story 5171 [^\n]*\n|# [^\n]*\n)+?(?=# story 4796 — front door)", "", back)
    assert back == std, "Caddyfile.door must differ from Caddyfile only in the three upstreams, the two header_up lines and its own leading comment"


def test_the_standard_caddyfile_does_not_know_door_mode() -> None:
    """the default is unchanged: nothing of door mode leaks into the file every deploy installs"""
    std = (_VM / "Caddyfile").read_text()
    assert _BRIDGE not in std and "header_up" not in std and _APP_PORT not in std and _API_PORT not in std
    assert "reverse_proxy backend:8000" in std and "reverse_proxy frontend:3000" in std


def test_every_door_upstream_keeps_the_retry_and_stream_lines_of_the_standard_file() -> None:
    code = _code((_VM / "Caddyfile.door").read_text())
    blocks = re.findall(r"(?ms)^\s*reverse_proxy\b([^\n{]*)\{(.*?)^\s*\}", code)
    assert len(blocks) == 3
    for target, body in blocks:
        for line in ("flush_interval -1", "lb_try_duration 60s", "lb_try_interval 250ms", "request_buffers 1MiB"):
            assert line in body, f"{target.strip()} lacks {line}"
    assert sorted(t.strip() for t, _ in blocks) == sorted([f"{_BRIDGE}:{_API_PORT}", f"{_BRIDGE}:{_API_PORT}", f"{_BRIDGE}:{_APP_PORT}"])
    # the backend is told Host 127.0.0.1 (both backend upstreams); the app's Host is left as the browser sent it
    assert [("header_up Host 127.0.0.1" in body) for t, body in blocks if _API_PORT in t] == [True, True]
    assert all("header_up" not in body for t, body in blocks if _APP_PORT in t)
    assert "trusted_proxies" not in code, "Caddy must keep overwriting X-Forwarded-For (the door relay and the backend read the rightmost entry)"


# ───────────────────────── the second sshd allows exactly the two ports ─────────────────────────


def _sshd() -> dict[str, str]:
    out: dict[str, str] = {}
    for line in (_VM / "door-sshd_config").read_text().splitlines():
        if line.strip() and not line.lstrip().startswith("#"):
            k, _, v = line.strip().partition(" ")
            assert k not in out, f"{k} is set twice"
            out[k] = v
    return out


def test_the_second_sshd_allows_one_user_one_key_and_exactly_the_two_remote_ports() -> None:
    c = _sshd()
    assert c["Port"] == "2222" and c["AllowUsers"] == "tunnel"
    assert c["AllowTcpForwarding"] == "remote", "remote only: a local forward (-L) would let the key reach the VM's inside"
    assert c["GatewayPorts"] == "clientspecified", "without it the remote port binds to the loopback, not the bridge address Caddy's container dials"
    assert sorted(c["PermitListen"].split()) == [f"{_BRIDGE}:{_APP_PORT}", f"{_BRIDGE}:{_API_PORT}"]
    for k, v in {"PasswordAuthentication": "no", "KbdInteractiveAuthentication": "no", "PermitRootLogin": "no", "PermitTTY": "no", "PermitTunnel": "no", "X11Forwarding": "no",
                 "AllowAgentForwarding": "no", "AuthenticationMethods": "publickey", "UsePAM": "no", "MaxAuthTries": "2", "LoginGraceTime": "10"}.items():
        assert c[k] == v, k
    assert int(c["ClientAliveInterval"]) * int(c["ClientAliveCountMax"]) <= 30, "a dead Mac must free the two ports within 30 s"
    assert c["AuthorizedKeysFile"].startswith("/var/lib/door-tunnel/") and c["HostKey"] != "/etc/ssh/ssh_host_ed25519_key", "its own host key, its own key file"


def test_the_door_caddyfile_and_the_sshd_agree_on_the_two_ports_and_the_runbook_names_them() -> None:
    door = _code((_VM / "Caddyfile.door").read_text())
    upstreams = set(re.findall(r"reverse_proxy (\S+) \{", door))
    assert upstreams == set(_sshd()["PermitListen"].split())
    rb = (_VM / "RUNBOOK.md").read_text()
    section = rb[rb.index("## 14. Door mode"):]
    for needle in (f"{_BRIDGE}:{_APP_PORT}", f"{_BRIDGE}:{_API_PORT}", "GatewayPorts clientspecified", "AllowTcpForwarding remote", "permitlisten", "door-mode.sh on", "door-mode.sh off",
                   "502", "lb_try_duration", "do **not** add `permitopen=\"none\"`", "sprintable-door-sshd.service"):
        assert needle in section, needle


def test_bootstrap_installs_the_door_files_and_does_not_enable_the_second_sshd() -> None:
    boot = (_VM / "bin/bootstrap.sh").read_text()
    assert "door-mode.sh" in boot and '"$src/Caddyfile.door"' in boot and '"$src/door-sshd_config" /etc/ssh/sshd_door_config' in boot
    live = re.sub(r"(?m)^\s*#.*$|echo .*$", "", boot)
    assert "sprintable-door-sshd" not in live, "the second sshd is enabled by hand, after the tunnel user, its key and the host key exist"
    unit = (_VM / "systemd/sprintable-door-sshd.service").read_text()
    assert "ExecStart=/usr/sbin/sshd -D -e -f /etc/ssh/sshd_door_config" in unit and "ConditionPathExists=/etc/ssh/door_host_ed25519_key" in unit
    sys_path = str(_VM / "bin")
    import importlib.util

    spec = importlib.util.spec_from_file_location("make_bundle_5171", Path(sys_path) / "make_bundle.py")
    mod = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    assert {"Caddyfile.door", "door-sshd_config"} <= mod.TOP_FILES
    shipped = {p.name for p in mod.bundle_files(_VM)}
    assert {"Caddyfile.door", "door-sshd_config", "door-mode.sh", "sprintable-door-sshd.service"} <= shipped


# ───────────────────────── door-mode.sh, run for real against a fake docker / systemctl / ss ─────────────────────────

_FAKE_DOCKER = r"""#!/bin/sh
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  ps) echo cid1 ;;
  exec)
    case "$*" in
      *"caddy validate"*)
        echo "validate candidate=$(md5sum < "$FAKE_CADDY_DIR/.Caddyfile.door-candidate" | cut -c1-8) live=$(md5sum < "$FAKE_CADDY_DIR/Caddyfile" | cut -c1-8)" >> "$FAKE_LOG"
        [ -z "${FAKE_VALIDATE_FAIL:-}" ] || { echo "invalid" >&2; exit 1; } ;;
      *"caddy reload"*)
        echo "reload live=$(md5sum < "$FAKE_CADDY_DIR/Caddyfile" | cut -c1-8)" >> "$FAKE_LOG"
        if [ -n "${FAKE_RELOAD_FAIL_ON_DOOR:-}" ] && cmp -s "$FAKE_CADDY_DIR/Caddyfile" "$FAKE_DOOR_FILE"; then echo "reload refused" >&2; exit 1; fi ;;
    esac ;;
esac
"""
_FAKE_SYSTEMCTL = r"""#!/bin/sh
echo "systemctl $*" >> "$FAKE_LOG"
case "$1" in
  is-active) cat "$FAKE_TIMER" ;;
  stop) [ -z "${FAKE_STOP_FAIL:-}" ] || exit 1; echo inactive > "$FAKE_TIMER" ;;
  start) [ -z "${FAKE_START_FAIL:-}" ] || exit 1; echo active > "$FAKE_TIMER" ;;
esac
"""
_FAKE_RM = r"""#!/bin/sh
# a rm that refuses the one file named in FAKE_RM_FAIL (housekeeping deletes that fail), and is the real rm for everything else
for a in "$@"; do case "$a" in *"${FAKE_RM_FAIL:-@@none@@}") echo "rm: $a: Permission denied" >&2; exit 1 ;; esac; done
exec /bin/rm "$@"
"""
_FAKE_SS = r"""#!/bin/sh
for p in $FAKE_PORTS; do echo "LISTEN 0 128 172.17.0.1:$p 0.0.0.0:*"; done
"""


class _Door:
    def __init__(self, tmp: Path) -> None:
        self.tmp = tmp
        self.install = tmp / "opt"
        self.dir = self.install / "runtime" / "caddy"
        self.dir.mkdir(parents=True)
        (self.install / "bin").mkdir()
        shutil.copy(_VM / "Caddyfile.door", self.install / "bin" / "Caddyfile.door")
        self.door = self.install / "bin" / "Caddyfile.door"
        self.release_text = (_VM / "Caddyfile").read_text()
        (self.dir / "Caddyfile").write_text(self.release_text)
        shutil.copytree(_VM / "bin", tmp / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
        self.cfg = tmp / "deployer.json"
        self.state = tmp / "state"
        self.state.mkdir()
        self.cfg.write_text(json.dumps({"install_dir": str(self.install), "state_dir": str(self.state)}))
        self.fakes = tmp / "fakes"
        self.fakes.mkdir()
        for name, body in (("docker", _FAKE_DOCKER), ("systemctl", _FAKE_SYSTEMCTL), ("ss", _FAKE_SS), ("rm", _FAKE_RM)):
            f = self.fakes / name
            f.write_text(body)
            f.chmod(0o755)
        self.log = tmp / "fake.log"
        self.log.write_text("")
        self.timer = tmp / "timer"
        self.timer.write_text("active\n")

    def run(self, *args: str, **env: str) -> subprocess.CompletedProcess[str]:
        e = {**os.environ, "PATH": f"{self.fakes}:{os.environ['PATH']}", "SPRINTABLE_CONFIG": str(self.cfg), "FAKE_LOG": str(self.log), "FAKE_CADDY_DIR": str(self.dir),
             "FAKE_TIMER": str(self.timer), "FAKE_DOOR_FILE": str(self.door), "FAKE_PORTS": "", **env}
        return subprocess.run(["bash", str(self.tmp / "scripts" / "door-mode.sh"), *args], capture_output=True, text=True, env=e, timeout=60)

    def live(self) -> str:
        return (self.dir / "Caddyfile").read_text()

    def logged(self) -> str:
        return self.log.read_text()


@pytest.fixture()
def door(tmp_path: Path) -> _Door:
    if shutil.which("md5sum") is None:
        pytest.skip("md5sum is needed by the fake docker")
    return _Door(tmp_path)


def _md5(text: str) -> str:
    return hashlib.md5(text.encode()).hexdigest()[:8]


def test_on_validates_the_candidate_before_it_replaces_anything_then_swaps_and_reloads(door: _Door) -> None:
    p = door.run("on")
    assert p.returncode == 0, p.stderr
    door_text = (_VM / "Caddyfile.door").read_text()
    assert door.live() == door_text
    assert (door.dir / "Caddyfile.release").read_text() == door.release_text, "the release's own file is kept for `off`"
    log = door.logged()
    assert f"validate candidate={_md5(door_text)} live={_md5(door.release_text)}" in log, "validated while the live file was still the release's"
    assert log.index("validate candidate") < log.index("reload live=") and f"reload live={_md5(door_text)}" in log
    assert "systemctl stop sprintable-deploy.timer" in log and door.timer.read_text().strip() == "inactive"
    assert not list(door.dir.glob(".Caddyfile.*")), "no candidate / temp file is left in the folder Caddy mounts"


def test_off_puts_back_the_release_file_byte_for_byte_and_restarts_the_timer_it_stopped(door: _Door) -> None:
    assert door.run("on").returncode == 0
    p = door.run("off")
    assert p.returncode == 0, p.stderr
    assert door.live() == door.release_text and not (door.dir / "Caddyfile.release").exists()
    assert door.timer.read_text().strip() == "active" and "systemctl start sprintable-deploy.timer" in door.logged()
    reloads = [line for line in door.logged().splitlines() if line.startswith("reload live=")]
    assert reloads[-1] == f"reload live={_md5(door.release_text)}", "off reloads Caddy with the release's file"
    again = door.run("off")
    assert again.returncode == 0 and "not on" in again.stdout and door.live() == door.release_text


def test_a_timer_that_was_not_running_is_not_started_by_off(door: _Door) -> None:
    door.timer.write_text("inactive\n")
    assert door.run("on").returncode == 0 and door.run("off").returncode == 0
    assert "systemctl stop" not in door.logged() and "systemctl start" not in door.logged()


def test_a_second_on_never_overwrites_the_saved_release_file_with_the_door_file(door: _Door) -> None:
    assert door.run("on").returncode == 0 and door.run("on").returncode == 0
    assert (door.dir / "Caddyfile.release").read_text() == door.release_text
    assert door.run("off").returncode == 0 and door.live() == door.release_text


def test_a_candidate_that_does_not_validate_changes_nothing(door: _Door) -> None:
    p = door.run("on", FAKE_VALIDATE_FAIL="1")
    assert p.returncode == 1 and "does not validate" in p.stderr
    assert door.live() == door.release_text and not (door.dir / "Caddyfile.release").exists()
    assert "caddy reload" not in door.logged() and "systemctl stop" not in door.logged() and not list(door.dir.glob(".Caddyfile.*"))


def test_a_reload_that_fails_puts_the_previous_file_back_and_the_timer_again(door: _Door) -> None:
    p = door.run("on", FAKE_RELOAD_FAIL_ON_DOOR="1")
    assert p.returncode == 1 and "putting the previous Caddyfile back" in p.stderr
    assert door.live() == door.release_text and not (door.dir / "Caddyfile.release").exists()
    assert door.timer.read_text().strip() == "active"
    assert door.logged().count("caddy reload") == 2, "reloaded again after putting the old file back"


def test_a_failed_reload_of_a_second_on_keeps_door_mode_and_the_saved_release_file(door: _Door) -> None:
    assert door.run("on").returncode == 0
    p = door.run("on", FAKE_RELOAD_FAIL_ON_DOOR="1")
    assert p.returncode == 1
    assert door.live() == (_VM / "Caddyfile.door").read_text() and (door.dir / "Caddyfile.release").read_text() == door.release_text


def test_status_says_whether_the_mac_is_connected(door: _Door) -> None:
    off = door.run("status")
    assert "door mode: off" in off.stdout and "live Caddyfile: not the door file" in off.stdout and f"port {_APP_PORT}: nothing listening" in off.stdout
    assert door.run("on").returncode == 0
    on = door.run("status", FAKE_PORTS=f"{_APP_PORT} {_API_PORT}")
    assert "door mode: ON" in on.stdout and "live Caddyfile: the door file" in on.stdout and f"port {_APP_PORT}: listening" in on.stdout and f"port {_API_PORT}: listening" in on.stdout
    half = door.run("status", FAKE_PORTS=_API_PORT)
    assert f"port {_APP_PORT}: nothing listening" in half.stdout and f"port {_API_PORT}: listening" in half.stdout


def test_bad_arguments_and_a_missing_door_file_are_refused(door: _Door) -> None:
    assert door.run().returncode == 2 and door.run("sideways").returncode == 2 and door.run("on", "extra").returncode == 2
    door.door.unlink()
    p = door.run("on")
    assert p.returncode == 1 and "Caddyfile.door is missing" in p.stderr and door.live() == door.release_text


# ───────────────────────── locks and the timer marker (codex review of PR 6315) ─────────────────────────


def _hold(path: Path) -> subprocess.Popen[str]:
    """another process holding an exclusive lock on <path> until its stdin closes"""
    p = subprocess.Popen(["python3", "-c", "import fcntl,sys;f=open(sys.argv[1],'w');fcntl.flock(f,fcntl.LOCK_EX);print('held',flush=True);sys.stdin.read()", str(path)],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    assert p.stdout is not None and p.stdout.readline().strip() == "held"
    return p


def _release(p: subprocess.Popen[str]) -> None:
    assert p.stdin is not None
    p.stdin.close()
    p.wait(timeout=10)


def test_a_deploy_that_is_running_right_now_holds_door_mode_back_and_nothing_changes(door: _Door) -> None:
    deploy = _hold(door.state / "lock")
    try:
        p = door.run("on", DOOR_DEPLOY_WAIT="1")
    finally:
        _release(deploy)
    assert p.returncode == 1 and "a deploy is still running" in p.stderr
    assert door.live() == door.release_text and not (door.dir / "Caddyfile.release").exists() and door.timer.read_text().strip() == "active"
    assert "caddy reload" not in door.logged() and "systemctl stop" not in door.logged()
    assert door.run("on").returncode == 0, "with the deploy over it goes through"


def test_off_waits_for_a_running_deploy_too(door: _Door) -> None:
    assert door.run("on").returncode == 0
    deploy = _hold(door.state / "lock")
    try:
        p = door.run("off", DOOR_DEPLOY_WAIT="1")
    finally:
        _release(deploy)
    assert p.returncode == 1 and door.live() == (_VM / "Caddyfile.door").read_text()


def test_two_door_mode_runs_never_overlap(door: _Door) -> None:
    other = _hold(door.install / "runtime" / "door-mode.lock")
    try:
        p = door.run("on")
    finally:
        _release(other)
    assert p.returncode == 1 and "another door-mode.sh is running" in p.stderr
    assert door.live() == door.release_text and not (door.dir / "Caddyfile.release").exists() and "caddy" not in door.logged()


def test_a_stop_of_the_timer_that_fails_leaves_the_timer_running_and_no_marker(door: _Door) -> None:
    p = door.run("on", FAKE_STOP_FAIL="1")
    assert p.returncode != 0
    assert door.timer.read_text().strip() == "active" and "systemctl start sprintable-deploy.timer" in door.logged()
    assert not (door.install / "runtime" / "door-mode.timer-stopped").exists()
    assert door.live() == door.release_text


def test_a_timer_that_cannot_be_started_again_keeps_its_marker_so_off_starts_it(door: _Door) -> None:
    p = door.run("on", FAKE_RELOAD_FAIL_ON_DOOR="1", FAKE_START_FAIL="1")
    assert p.returncode == 1 and "COULD NOT START" in p.stderr
    assert (door.install / "runtime" / "door-mode.timer-stopped").exists() and door.live() == door.release_text
    assert door.timer.read_text().strip() == "inactive"


def test_an_on_that_dies_after_saving_the_release_file_leaves_no_door_mode_behind(door: _Door) -> None:
    """a failure between «release saved» and «committed» (here: the timer stop) must not leave Caddyfile.release behind: `status` would say ON while the live file is the release's"""
    p = door.run("on", FAKE_STOP_FAIL="1")
    assert p.returncode != 0
    assert not (door.dir / "Caddyfile.release").exists() and not (door.dir / ".Caddyfile.prev").exists() and door.live() == door.release_text
    assert "door mode: off" in door.run("status").stdout


def test_a_left_over_previous_file_of_a_killed_run_is_never_put_over_the_live_file(door: _Door) -> None:
    assert door.run("on").returncode == 0
    (door.dir / ".Caddyfile.prev").write_text("# stale copy of a run that was killed\n")
    p = door.run("off")
    assert p.returncode == 0 and door.live() == door.release_text


def test_an_off_whose_timer_start_fails_says_so_and_a_second_off_starts_it(door: _Door) -> None:
    assert door.run("on").returncode == 0
    p = door.run("off", FAKE_START_FAIL="1")
    marker = door.install / "runtime" / "door-mode.timer-stopped"
    assert p.returncode == 1 and "COULD NOT be started" in p.stderr
    assert door.live() == door.release_text and marker.exists() and door.timer.read_text().strip() == "inactive"
    again = door.run("off")
    assert again.returncode == 0 and "timer is started again" in again.stdout
    assert door.timer.read_text().strip() == "active" and not marker.exists()



def test_the_exit_trap_is_best_effort_so_a_failing_cleanup_step_cannot_stop_the_timer_from_coming_back() -> None:
    """`set -e` is on for the script and the trap runs under it: the trap turns it off first (pinned as text — a failing rm cannot be staged portably)"""
    body = re.search(r"(?ms)^cleanup\(\) \{.*?^\}", (_VM / "bin/door-mode.sh").read_text()).group(0)  # type: ignore[union-attr]
    assert re.search(r"(?m)^\s*set \+e\b", body) and body.index("set +e") < body.index("systemctl start")


def test_a_housekeeping_delete_that_fails_after_the_reload_does_not_undo_a_committed_on(door: _Door) -> None:
    p = door.run("on", FAKE_RM_FAIL=".Caddyfile.prev")
    assert p.returncode == 0, p.stderr
    assert door.live() == (_VM / "Caddyfile.door").read_text() and (door.dir / "Caddyfile.release").read_text() == door.release_text
    assert door.timer.read_text().strip() == "inactive", "Caddy serves the Mac: the deploy timer stays stopped"
    assert door.logged().count("caddy reload") == 1, "nothing was rolled back, so nothing was reloaded again"


def test_a_housekeeping_delete_that_fails_after_the_reload_does_not_undo_a_committed_off(door: _Door) -> None:
    assert door.run("on").returncode == 0
    p = door.run("off", FAKE_RM_FAIL="Caddyfile.release")
    assert p.returncode == 0 and "could not remove" in p.stderr, p.stderr
    assert door.live() == door.release_text and door.timer.read_text().strip() == "active", "the mode is off and the timer is back even though one file could not be removed"


@pytest.mark.parametrize("answer", ["unknown", "", "activating"])
def test_a_timer_state_that_cannot_be_told_aborts_before_anything_is_committed(door: _Door, answer: str) -> None:
    door.timer.write_text(answer + "\n")
    p = door.run("on")
    assert p.returncode == 1 and "cannot tell whether sprintable-deploy.timer is running" in p.stderr
    assert door.live() == door.release_text and not (door.dir / "Caddyfile.release").exists() and "caddy reload" not in door.logged()
    assert "door mode: off" in door.run("status").stdout


@pytest.mark.parametrize("state", ["inactive", "failed"])
def test_a_timer_that_is_not_running_is_left_alone(door: _Door, state: str) -> None:
    door.timer.write_text(state + "\n")
    assert door.run("on").returncode == 0 and "systemctl stop" not in door.logged()


def test_an_off_that_cannot_remove_the_timer_marker_after_starting_the_timer_still_succeeds(door: _Door) -> None:
    assert door.run("on").returncode == 0
    p = door.run("off", FAKE_RM_FAIL="door-mode.timer-stopped")
    assert p.returncode == 0 and "could not remove" in p.stderr, p.stderr
    assert door.live() == door.release_text and door.timer.read_text().strip() == "active"
