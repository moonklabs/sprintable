#!/usr/bin/env bash
# One-time (and re-runnable) preparation of a Sprintable VM — Debian 12 on GCE. Run as root from an unpacked deploy/vm bundle:
#   sudo ./bootstrap.sh <environment> <project> <deploy-bucket> <backups-bucket> <acme-email>
# Installs Docker + compose, mounts the data disk, adds swap, installs the deployer / backup tooling and their systemd units, and the Ops Agent.
# It does NOT start deploying: restore the database first (RUNBOOK), put the private plain file in place, then `systemctl enable --now sprintable-deploy.timer sprintable-backup.timer sprintable-restore-check.timer`.
set -euo pipefail

if [ "$#" -ne 5 ]; then
  echo "usage: $0 <environment> <project> <deploy-bucket> <backups-bucket> <acme-email>" >&2
  exit 2
fi
env_name="$1"; project="$2"; deploy_bucket="$3"; backups_bucket="$4"; acme_email="$5"
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
data=/srv/sprintable
disk=/dev/disk/by-id/google-sprintable-data

echo "== packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg python3 python3-yaml
if ! docker compose version > /dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi
if ! command -v gcloud > /dev/null; then
  # backups upload with `gcloud storage`; Google's Debian images normally carry the CLI, but do not rely on it
  curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg | gpg --dearmor -o /usr/share/keyrings/cloud.google.gpg
  echo "deb [signed-by=/usr/share/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" > /etc/apt/sources.list.d/google-cloud-sdk.list
  apt-get update -qq
  apt-get install -y -qq google-cloud-cli
fi
command -v gcloud > /dev/null || { echo "gcloud could not be installed — backups upload with it" >&2; exit 1; }

echo "== data disk → $data"
[ -b "$disk" ] || { echo "data disk $disk not attached (attach it with --device-name=sprintable-data)" >&2; exit 1; }
if ! blkid "$disk" > /dev/null 2>&1; then
  mkfs.ext4 -q -m 0 -L sprintable-data "$disk"
fi
mkdir -p "$data"
uuid="$(blkid -s UUID -o value "$disk")"
grep -q "$uuid" /etc/fstab || echo "UUID=$uuid $data ext4 discard,defaults 0 2" >> /etc/fstab
mountpoint -q "$data" || mount "$data"
mountpoint -q "$data" || { echo "$data is not a mount point" >&2; exit 1; }
# containers must never start on the boot disk while the data disk is missing: docker waits for the mount
mkdir -p /etc/systemd/system/docker.service.d
printf '[Unit]\nRequiresMountsFor=%s\n' "$data" > /etc/systemd/system/docker.service.d/data-disk.conf

echo "== swap (2 GB)"
if ! swapon --show=NAME --noheadings | grep -q /swapfile; then
  [ -f /swapfile ] || { fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile > /dev/null; }
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== Ops Agent"
if ! systemctl list-unit-files | grep -q google-cloud-ops-agent; then
  curl -fsSL https://dl.google.com/cloudagents/add-google-cloud-ops-agent-repo.sh -o /tmp/add-ops-agent.sh
  bash /tmp/add-ops-agent.sh --also-install
  rm -f /tmp/add-ops-agent.sh
fi

echo "== tooling → /opt/sprintable"
install -d -m 0755 /opt/sprintable/bin /opt/sprintable/releases /opt/sprintable/runtime /etc/sprintable
for f in deployer.py render_env.py lib.sh backup.sh restore.sh restore-check.sh rowcounts.sh rowcounts.sql dump-source.sh front-door.sh door-mode.sh check-signing.sh install-ops-agent-config.sh gateway-db-firewall.sh; do
  install -m 0755 "$src/bin/$f" "/opt/sprintable/bin/$f"
done
# releases already on this VM were checked against the compose copy that is installed NOW (before this run replaces it): remember that per release (deployer.py, COMPOSE_STAMP), so that a compose change
# does not make the release that is running impossible to prepare as the way back
if [ -f /opt/sprintable/bin/compose.yml ]; then
  for d in /opt/sprintable/releases/*/; do
    if [ -f "${d}compose.yml" ] && cmp -s "${d}compose.yml" /opt/sprintable/bin/compose.yml; then
      sha256sum "${d}compose.yml" | cut -d' ' -f1 | tr -d '\n' > "${d}.compose-sha256"
    fi
  done
fi
# the compose file the deployer holds bundles to: a bundle whose compose.yml differs from this copy is refused (changing compose = re-run this script)
install -m 0644 "$src/compose.yml" /opt/sprintable/bin/compose.yml
# story 5171 — door mode: the Caddyfile bin/door-mode.sh puts in place on request, and the config of the second sshd (its unit is installed below with the others and is NOT enabled here)
install -m 0644 "$src/Caddyfile.door" /opt/sprintable/bin/Caddyfile.door
install -m 0644 "$src/door-sshd_config" /etc/ssh/sshd_door_config
for f in "$src"/systemd/*; do install -m 0644 "$f" "/etc/systemd/system/$(basename "$f")"; done
python3 - "$env_name" "$project" "$deploy_bucket" "$backups_bucket" "$acme_email" <<'PY'
import json, sys
keys = ("environment", "project", "deploy_bucket", "backups_bucket", "acme_email")
doc = dict(zip(keys, sys.argv[1:]))
open("/etc/sprintable/deployer.json", "w").write(json.dumps(doc, indent=2) + "\n")
PY
chmod 0644 /etc/sprintable/deployer.json
if [ ! -f /etc/sprintable/private-plain.json ]; then
  echo "NOTE: /etc/sprintable/private-plain.json is not there yet (RUNBOOK step «private plain file»); the deployer refuses to run without it" >&2
fi

systemctl daemon-reload
systemctl enable --now docker
# the metadata server stays out of reach of the support gateway's database container (only a rule on its own bridge; harmless where that container does not exist)
systemctl enable --now sprintable-gateway-db-firewall.service
# the backup and restore-check timers are NOT enabled here: their first run would find no database (the unit fails and says so every night until the restore). RUNBOOK §7 step 6 enables them with the deploy timer.
# story 4869 (AC5): the container logs of backend / frontend go to Cloud Logging (not caddy: its access log keeps the client address) (the Ops Agent's default configuration reads syslog only). The installer puts the configuration in place, restarts the agent
# and puts the old file back if the agent's log component does not come up with it.
echo "== Ops Agent configuration (container logs → Cloud Logging)"
if ! /opt/sprintable/bin/install-ops-agent-config.sh "$src/ops-agent/config.yaml"; then
  echo "bootstrap stopped: the Ops Agent did not accept deploy/vm/ops-agent/config.yaml (the old configuration is back) — see the message above" >&2
  exit 1
fi
# story 4869: the VM account must be able to sign as ITSELF (RUNBOOK §2) or every attachment preview / file opening is refused (400 «signBlob denied») — nothing else would show it at setup time, so ask once, loudly
echo "== signing check (this VM's account signs as itself — attachment previews)"
if ! /opt/sprintable/bin/check-signing.sh; then
  echo "bootstrap stopped: the VM account cannot sign as itself — grant it (RUNBOOK §2, last line of the account step) and re-run this script; everything above is already in place" >&2
  exit 1
fi
echo "bootstrap done for $env_name — deploy timer NOT enabled yet (restore the database first, see RUNBOOK)"
