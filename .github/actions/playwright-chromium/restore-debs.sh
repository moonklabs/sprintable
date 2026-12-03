#!/usr/bin/env bash
# story 5127 (PO 12-03) — put the cached Playwright OS-deps bundle in place, or say «this bundle cannot be restored here» and let the caller take the apt road.
#
# Why this is a script and not a `dpkg -i` line: on 12-03 Ubuntu published libasound2-data …1.3 (Breaks: libasound2t64 (<< …1.3)) together with libasound2t64 …1.3. A bundle captured after
# that holds BOTH debs, but `dpkg -i ~/pw-os-debs/*.deb` unpacks them in glob order — «libasound2-data» sorts before «libasound2t64» — and refuses the first one while the runner still has
# libasound2t64 …1.2 (`dpkg: regarding … libasound2-data … breaks libasound2t64`). The restore step failed, three jobs of one run went red, and the job that missed the cache saved the same bundle again.
# A cache is only a faster road; a bundle that cannot be restored must cost a few minutes of apt, never a red job.
#
# Contract (read by action.yml): always exits 0 and writes `restored=true|false` to $GITHUB_OUTPUT. `false` comes with ONE `::warning title=Playwright OS-deps cache restore failed → apt` line
# naming the reason, and leaves dpkg in a state the apt road can repair (`dpkg --configure -a`).
#   1. `--force-breaks` for the one unpack that would be refused only because of ORDER: the bundle is installed as a whole, and what matters is the state after the last unpack.
#   2. that state is checked, not assumed: every name=version of the manifest (pkgs.txt) is what dpkg has · `dpkg --audit` is empty · `apt-get check` finds no broken dependency or Breaks left
#      (the last one catches a bundle that lacks the upgrade a Breaks asks for — the apt road then upgrades it).
#   3. nothing here talks to a mirror: dpkg and `apt-get check` read the local database only (the caller's apt-history self-check stays as it was).
#
# Test seams (scripts/test-playwright-os-deps-restore.sh): PW_DEBS_DIR · PW_DPKG (the dpkg command line incl. its admin-dir flags) · PW_DPKG_QUERY · PW_SKIP_APT_CHECK=1.
set -uo pipefail

DEBS_DIR="${PW_DEBS_DIR:-$HOME/pw-os-debs}"
read -r -a DPKG <<< "${PW_DPKG:-sudo dpkg}"
read -r -a DPKG_QUERY <<< "${PW_DPKG_QUERY:-dpkg-query}"
OUT="${GITHUB_OUTPUT:-/dev/null}"
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT

giveup() {
  echo "::warning title=Playwright OS-deps cache restore failed → apt (story #5127)::$1 — installing from the apt mirror instead (the job continues)"
  echo "restored=false" >> "$OUT"
  exit 0
}

shopt -s nullglob
debs=("$DEBS_DIR"/*.deb)
[ "${#debs[@]}" -gt 0 ] || giveup "the cached bundle holds no .deb files"
[ -s "$DEBS_DIR/pkgs.txt" ] || giveup "the cached bundle has no package manifest (pkgs.txt)"

if ! "${DPKG[@]}" --force-breaks -i "${debs[@]}" > "$LOG" 2>&1; then
  reason="$(grep -m1 -iE 'breaks|dependency problems|error' "$LOG" | cut -c1-240)"
  "${DPKG[@]}" --configure -a > /dev/null 2>&1 || true
  giveup "dpkg -i of the bundle failed (${reason:-see the dpkg output})"
fi
cat "$LOG"

# the same package set the miss run installed: every name=version of the manifest is now what dpkg has
checked=0
while IFS='=' read -r name want; do
  [ -n "$name" ] || continue
  checked=$((checked + 1))
  have="$("${DPKG_QUERY[@]}" -W -f='${db:Status-Abbrev}${Version}\n' "$name" 2>/dev/null || true)"
  if ! grep -qxF -- "ii $want" <<< "$have"; then
    giveup "$name: the manifest wants ii $want, dpkg has ${have:-none}"
  fi
done < "$DEBS_DIR/pkgs.txt"
[ "$checked" -gt 0 ] || giveup "the package manifest (pkgs.txt) names no package"

audit_rc=0
audit="$("${DPKG[@]}" --audit 2>&1)" || audit_rc=$?
[ "$audit_rc" -eq 0 ] || giveup "dpkg --audit itself failed (rc=$audit_rc)"
[ -z "$audit" ] || giveup "dpkg --audit reports packages not fully installed: $(head -n1 <<< "$audit" | cut -c1-160)"

if [ "${PW_SKIP_APT_CHECK:-0}" != "1" ]; then
  if ! sudo apt-get check > "$LOG" 2>&1; then
    giveup "apt-get check finds a broken dependency after the restore: $(grep -m1 -iE 'break|depends|unmet' "$LOG" | cut -c1-160)"
  fi
fi

echo "cached OS deps in place: $(wc -l < "$DEBS_DIR/pkgs.txt" | tr -d ' ') packages"
echo "restored=true" >> "$OUT"
