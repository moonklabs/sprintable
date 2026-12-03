#!/usr/bin/env bash
# story 5127 — .github/actions/playwright-chromium/restore-debs.sh: the cached Playwright OS-deps bundle is restored or the road goes back to apt; a bundle that cannot be restored is never a red job.
#
# Part A (everywhere, also on a Mac): the script's own control flow against a stand-in dpkg that records what it was asked and answers as told — every way the restore can fail ends in
#   `restored=false` + ONE «cache restore failed → apt» warning + exit 0, the one way it works ends in `restored=true`, and the dpkg call carries `--force-breaks`.
# Part B (only where dpkg-deb exists = the ubuntu CI runner, named in the output otherwise): the failure of 12-03 with REAL dpkg and synthetic debs in a private admin dir —
#   libfoo-data 1.3 (Breaks: libfoo (<< 1.3)) + libfoo 1.3, runner has libfoo 1.2, debs given in glob order (data first):
#   control: the old `dpkg -i` refuses the first deb · the script restores both. If the control does NOT fail here, the synthetic case no longer reproduces the failure and this test says so (red).
# Pure bash · no network · no root · nothing outside a temp dir. Run: bash scripts/test-playwright-os-deps-restore.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${PW_RESTORE_SCRIPT:-$HERE/../.github/actions/playwright-chromium/restore-debs.sh}"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
FAILS=0
pass() { echo "ok   $1"; }
fail() { echo "FAIL $1"; FAILS=$((FAILS + 1)); }
expect() { # expect <name> <condition-exit> — 0 = holds
  if [ "$2" -eq 0 ]; then pass "$1"; else fail "$1"; fi
}

# ── Part A: stand-in dpkg ─────────────────────────────────────────────────────────────────────────
mkdir -p "$T/bin"
cat > "$T/bin/fake-dpkg" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *--audit*) [ "${FAKE_AUDIT_FAIL:-0}" = 1 ] && exit 2
             if [ "${FAKE_AUDIT_DIRTY:-0}" = 1 ]; then echo "The following packages are only half configured, probably due to problems configuring them the first time:"; echo " libfoo"; fi; exit 0 ;;
  *--configure*) exit 0 ;;
  *-i*)
    if [ "${FAKE_INSTALL_FAIL:-0}" = 1 ]; then echo "dpkg: regarding libfoo-data_1.3_all.deb containing libfoo-data, breaks libfoo" >&2; exit 1; fi
    cp -R "$FAKE_AFTER/." "$FAKE_STATE/" 2>/dev/null; exit 0 ;;
esac
exit 0
EOF
cat > "$T/bin/fake-dpkg-query" <<'EOF'
#!/usr/bin/env bash
name="${@: -1}"
if [ -f "$FAKE_STATE/$name" ]; then printf 'ii %s\n' "$(cat "$FAKE_STATE/$name")"; else exit 1; fi
EOF
chmod +x "$T/bin/fake-dpkg" "$T/bin/fake-dpkg-query"

# a case = a bundle dir + what dpkg will leave behind; returns the script's stdout in $T/stdout and its GITHUB_OUTPUT in $T/out
new_case() {
  rm -rf "$T/c"; mkdir -p "$T/c/bundle" "$T/c/state" "$T/c/after"
  : > "$T/c/log"; : > "$T/c/out"
  echo "x" > "$T/c/bundle/libfoo-data_1.3_all.deb"; echo "x" > "$T/c/bundle/libfoo_1.3_amd64.deb"
  printf 'libfoo=1.3\nlibfoo-data=1.3\n' > "$T/c/bundle/pkgs.txt"
  printf '1.3' > "$T/c/after/libfoo"; printf '1.3' > "$T/c/after/libfoo-data"
  printf '1.2' > "$T/c/state/libfoo"
}
run_restore() { # env passed through; always the same wiring
  PW_DEBS_DIR="$T/c/bundle" PW_DPKG="$T/bin/fake-dpkg" PW_DPKG_QUERY="$T/bin/fake-dpkg-query" PW_SKIP_APT_CHECK=1 \
    FAKE_LOG="$T/c/log" FAKE_STATE="$T/c/state" FAKE_AFTER="$T/c/after" GITHUB_OUTPUT="$T/c/out" \
    bash "$SCRIPT" > "$T/stdout" 2>&1
  echo $? > "$T/rc"
}
out_is() { grep -qx "restored=$1" "$T/c/out"; }
one_warning() { [ "$(grep -c '::warning title=Playwright OS-deps cache restore failed → apt' "$T/stdout")" -eq 1 ]; }

new_case; run_restore
expect "A1 a restorable bundle: restored=true · exit 0" "$([ "$(cat "$T/rc")" = 0 ] && out_is true && ! grep -q '::warning' "$T/stdout"; echo $?)"
expect "A2 the dpkg call carries --force-breaks (the unpack order of the debs must not decide)" "$(grep -q -- '--force-breaks' "$T/c/log"; echo $?)"
expect "A3 the dpkg call names every deb of the bundle" "$(grep -q 'libfoo-data_1.3_all.deb' "$T/c/log" && grep -q 'libfoo_1.3_amd64.deb' "$T/c/log"; echo $?)"

new_case; rm -f "$T/c/bundle/"*.deb; run_restore
expect "A4 no .deb in the bundle: restored=false · ONE warning · exit 0" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning; echo $?)"

new_case; rm -f "$T/c/bundle/pkgs.txt"; run_restore
expect "A5 no manifest: restored=false · ONE warning · exit 0 · dpkg never called" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning && [ ! -s "$T/c/log" ]; echo $?)"

new_case; FAKE_INSTALL_FAIL=1 run_restore
expect "A6 dpkg -i fails: restored=false · ONE warning naming the reason · exit 0" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning && grep -q 'breaks libfoo' "$T/stdout"; echo $?)"
expect "A7 after a failed dpkg -i the half-done state is repaired (dpkg --configure -a) before the apt road" "$(grep -q -- '--configure -a' "$T/c/log"; echo $?)"

new_case; printf '1.2' > "$T/c/after/libfoo"; run_restore
expect "A8 manifest says libfoo=1.3 but dpkg has 1.2: restored=false · ONE warning" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning && grep -q 'libfoo' "$T/stdout"; echo $?)"

new_case; rm -f "$T/c/after/libfoo-data"; run_restore
expect "A9 a manifest package dpkg does not have at all: restored=false" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning; echo $?)"

new_case; FAKE_AUDIT_DIRTY=1 run_restore
expect "A10 dpkg --audit reports a half-installed package: restored=false · ONE warning" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning; echo $?)"

new_case; FAKE_AUDIT_FAIL=1 run_restore
expect "A12 dpkg --audit itself fails (rc != 0): restored=false — an unreadable database is not a clean one" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning; echo $?)"

new_case; printf '\n\n' > "$T/c/bundle/pkgs.txt"; run_restore
expect "A13 a manifest of blank lines only names no package: restored=false" "$([ "$(cat "$T/rc")" = 0 ] && out_is false && one_warning; echo $?)"

new_case; printf '\nlibfoo=1.3\n' > "$T/c/bundle/pkgs.txt"; printf '1.3' > "$T/c/after/libfoo"; run_restore
expect "A11 a blank line in the manifest is skipped (restored=true)" "$([ "$(cat "$T/rc")" = 0 ] && out_is true; echo $?)"

# ── Part B: real dpkg, synthetic debs ─────────────────────────────────────────────────────────────
if command -v dpkg-deb > /dev/null 2>&1 && command -v dpkg > /dev/null 2>&1; then
  B="$T/b"; mkdir -p "$B/pkg1/DEBIAN" "$B/pkg2/DEBIAN" "$B/admin/info" "$B/admin/updates" "$B/root" "$B/bundle"
  cat > "$B/pkg1/DEBIAN/control" <<'EOF'
Package: libfoo-data
Version: 1.3
Architecture: all
Maintainer: test <t@example.invalid>
Description: synthetic data package
Breaks: libfoo (<< 1.3)
EOF
  cat > "$B/pkg2/DEBIAN/control" <<'EOF'
Package: libfoo
Version: 1.3
Architecture: all
Maintainer: test <t@example.invalid>
Description: synthetic library
Depends: libfoo-data (>= 1.3)
EOF
  dpkg-deb --root-owner-group --build "$B/pkg1" "$B/bundle/libfoo-data_1.3_all.deb" > /dev/null 2>&1
  dpkg-deb --root-owner-group --build "$B/pkg2" "$B/bundle/libfoo_1.3_all.deb" > /dev/null 2>&1
  printf 'libfoo=1.3\nlibfoo-data=1.3\n' > "$B/bundle/pkgs.txt"
  reset_admin() {
    rm -rf "$B/admin" "$B/root"; mkdir -p "$B/admin/info" "$B/admin/updates" "$B/root"
    : > "$B/admin/available"
    cat > "$B/admin/status" <<'EOF'
Package: libfoo
Status: install ok installed
Version: 1.2
Architecture: all
Maintainer: test <t@example.invalid>
Description: the runner's copy
EOF
  }
  DPKG_FLAGS="--admindir=$B/admin --instdir=$B/root --force-not-root --force-script-chrootless --no-triggers"
  reset_admin
  # the debs in glob order, data first — what `dpkg -i ~/pw-os-debs/*.deb` gave on 12-03
  # shellcheck disable=SC2086
  old_out="$(LC_ALL=C dpkg $DPKG_FLAGS -i "$B"/bundle/libfoo-data_1.3_all.deb "$B"/bundle/libfoo_1.3_all.deb 2>&1)"; old_rc=$?
  expect "B1 control — the OLD restore (plain dpkg -i, data first) is refused by dpkg on the Breaks (rc != 0 and says breaks)" "$([ "$old_rc" -ne 0 ] && grep -qi 'breaks' <<< "$old_out"; echo $?)"
  [ "$old_rc" -ne 0 ] || echo "     (the control did not fail: the synthetic case does not reproduce the 12-03 failure on this dpkg — output: $(head -c 300 <<< "$old_out"))"
  reset_admin
  : > "$T/gh_out"
  # shellcheck disable=SC2086
  PW_DEBS_DIR="$B/bundle" PW_DPKG="dpkg $DPKG_FLAGS" PW_DPKG_QUERY="dpkg-query --admindir=$B/admin" PW_SKIP_APT_CHECK=1 GITHUB_OUTPUT="$T/gh_out" LC_ALL=C bash "$SCRIPT" > "$T/b_stdout" 2>&1
  expect "B2 the restore script: restored=true with the SAME debs in the SAME order" "$(grep -qx 'restored=true' "$T/gh_out"; echo $?)"
  have="$(dpkg-query --admindir="$B/admin" -W -f='${Version}' libfoo 2>/dev/null)"; have_data="$(dpkg-query --admindir="$B/admin" -W -f='${Version}' libfoo-data 2>/dev/null)"
  expect "B3 afterwards dpkg has libfoo 1.3 and libfoo-data 1.3 (the runner's 1.2 was upgraded)" "$([ "$have" = "1.3" ] && [ "$have_data" = "1.3" ]; echo $?)"
  reset_admin; : > "$T/gh_out"; rm -f "$B/bundle/libfoo_1.3_all.deb"
  # shellcheck disable=SC2086
  PW_DEBS_DIR="$B/bundle" PW_DPKG="dpkg $DPKG_FLAGS" PW_DPKG_QUERY="dpkg-query --admindir=$B/admin" PW_SKIP_APT_CHECK=1 GITHUB_OUTPUT="$T/gh_out" LC_ALL=C bash "$SCRIPT" > "$T/b_stdout2" 2>&1
  expect "B4 a bundle that lacks the upgrade the Breaks asks for (libfoo 1.3 missing) is NOT called restored" "$(grep -qx 'restored=false' "$T/gh_out"; echo $?)"

  # ── Part C (INFORMATION, not an assertion · story 5127, PO's question): would `apt-get install --no-download ./*.deb` (local debs only · no mirror) put the same bundle in place WITHOUT --force-breaks,
  # ordering the unpacks itself? Private apt + dpkg state, a root-owned apt run, every line below prints as a ::notice annotation so the answer can be read off the check run.
  if [ "${GITHUB_ACTIONS:-}" = "true" ] && command -v apt-get > /dev/null 2>&1 && command -v sudo > /dev/null 2>&1; then
    reset_admin
    rm -f "$B/bundle/"*.deb
    dpkg-deb --root-owner-group --build "$B/pkg1" "$B/bundle/libfoo-data_1.3_all.deb" > /dev/null 2>&1
    dpkg-deb --root-owner-group --build "$B/pkg2" "$B/bundle/libfoo_1.3_all.deb" > /dev/null 2>&1
    mkdir -p "$B/apt/state/lists/partial" "$B/apt/cache/archives/partial"
    cat > "$B/apt/apt.conf" <<EOF
Dir::State "$B/apt/state";
Dir::State::status "$B/admin/status";
Dir::Cache "$B/apt/cache";
Dir::Etc::sourcelist "/dev/null";
Dir::Etc::sourceparts "/dev/null";
DPkg::Options { "--admindir=$B/admin"; "--instdir=$B/root"; "--force-not-root"; "--force-script-chrootless"; "--no-triggers"; };
APT::Get::AllowUnauthenticated "true";
Debug::NoLocking "true";
EOF
    c_out="$(APT_CONFIG="$B/apt/apt.conf" LC_ALL=C timeout 120 sudo -E apt-get install -y --no-download --no-install-recommends "$B"/bundle/libfoo-data_1.3_all.deb "$B"/bundle/libfoo_1.3_all.deb 2>&1)"; c_rc=$?
    c_have="$(dpkg-query --admindir="$B/admin" -W -f='${Version}' libfoo 2>/dev/null)/$(dpkg-query --admindir="$B/admin" -W -f='${Version}' libfoo-data 2>/dev/null)"
    echo "::notice title=5127 Part C apt-get --no-download::rc=${c_rc} libfoo/libfoo-data after=${c_have} · $(printf '%s' "$c_out" | tr '\n' '|' | cut -c1-600)"
    echo "info C1 apt-get --no-download of the bundle without --force-breaks: rc=${c_rc} versions(libfoo/data)=${c_have}"
    sudo rm -rf "$B/apt" "$B/admin" "$B/root" 2> /dev/null || true
  fi
elif [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  fail "B0 Part B needs dpkg-deb and dpkg and this CI machine has none — a skipped real-dpkg part would let the check pass without checking"
else
  echo "SKIP named — Part B (real dpkg · synthetic debs): dpkg-deb / dpkg not found on this machine; it runs in CI (Guards job · ubuntu-latest)"
fi

if [ "$FAILS" -ne 0 ]; then echo "$FAILS check(s) failed"; exit 1; fi
echo "all checks passed"
