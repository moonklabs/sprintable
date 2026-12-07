# Sourced by every script in this folder — the one place that says which Docker, which checkout, where runs are kept.
# The scene (docs/scale-test-100-people-2000-agents-design.md): one 4-core / 8 GB laptop server, emulated by a colima VM of 6 cores / 10 GB
# whose cores 0-3 hold the server (compose.laptop.yml) and 4-5 the agents' load generator; people's tabs and the browsers run on this Mac.
#
#   PERF_VM    colima profile of the test VM (default sprintable-perf). Only this VM is ever started, built on or reset.
#   PERF_KEEP  where runs, the stack's env file and the docker config live (default <main checkout>/.claude/worktree-keep/perf —
#              under the home folder, which colima mounts into the VM: the fleet container writes its results there).
#   PERF_ENV   the env file every compose call uses (default $PERF_KEEP/perf.env). One file for every checkout, so the database
#              password and the JWT secret the stack was created with never change under it.
set -euo pipefail
PERF_HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PERF_LT=$(cd "$PERF_HERE/.." && pwd)                       # backend/scripts/loadtest
PERF_REPO=$(cd "$PERF_LT/../../.." && pwd)                  # this checkout's root
PERF_MAIN=$(cd "$(git -C "$PERF_REPO" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
PERF_VM=${PERF_VM:-sprintable-perf}
PERF_KEEP=${PERF_KEEP:-$PERF_MAIN/.claude/worktree-keep/perf}
PERF_RUNS=$PERF_KEEP/runs
PERF_ENV=${PERF_ENV:-$PERF_KEEP/perf.env}
PERF_PROJECT=sprintable-load
mkdir -p "$PERF_RUNS" "$PERF_KEEP/.dockercfg/cli-plugins"
# a docker config of our own: the user's may point at Docker Desktop's credential helper or another context; compose comes from wherever it is installed
[[ -f "$PERF_KEEP/.dockercfg/config.json" ]] || echo '{"auths": {}}' > "$PERF_KEEP/.dockercfg/config.json"
for p in /opt/homebrew/lib/docker/cli-plugins/docker-compose "$HOME/.docker/cli-plugins/docker-compose" /usr/local/lib/docker/cli-plugins/docker-compose; do
  [[ -e "$PERF_KEEP/.dockercfg/cli-plugins/docker-compose" ]] && break
  [[ -x "$p" ]] && ln -s "$p" "$PERF_KEEP/.dockercfg/cli-plugins/docker-compose"
done
export DOCKER_CONFIG=$PERF_KEEP/.dockercfg DOCKER_HOST=unix://$HOME/.colima/$PERF_VM/docker.sock
# the agents' load generator: inside the VM on the cores the server does not have (the VM's port forwarding stops near 1,000 connections)
PERF_FLEET="docker run --rm --network ${PERF_PROJECT}_default --cpuset-cpus 4,5 -v $PERF_LT:$PERF_LT -v $PERF_RUNS:$PERF_RUNS sprintable-fleet python"

perf_dc() {  # docker compose for the test stack; overlays from env: SPLIT=1 (streams in their own process), WORKERS2=1 (two API workers), PGSS=1 (pg_stat_statements)
  local f=(-f "$PERF_REPO/docker-compose.yml" -f "$PERF_LT/compose.prodlike.yml" -f "$PERF_LT/compose.laptop.yml")
  [[ -n "${PGSS:-}" ]] && f+=(-f "$PERF_HERE/compose.pgss.yml")
  [[ -n "${SPLIT:-}" ]] && f+=(-f "$PERF_LT/compose.laptop-split.yml")
  [[ -n "${WORKERS2:-}" ]] && f+=(-f "$PERF_LT/compose.laptop-split-2w.yml")
  [[ -n "${EXTRA_OVERLAY:-}" ]] && f+=(-f "$EXTRA_OVERLAY")
  docker compose -p "$PERF_PROJECT" --project-directory "$PERF_REPO" --env-file "$PERF_ENV" "${f[@]}" "$@"
}

perf_wait_healthy() {  # <container>... — until docker says healthy
  local c
  for c in "$@"; do
    until [[ "$(docker inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null)" == healthy ]]; do sleep 2; done
  done
}

perf_require_env() {
  [[ -f "$PERF_ENV" ]] && return
  if [[ -f "$PERF_REPO/.env" ]]; then cp "$PERF_REPO/.env" "$PERF_ENV"; else (cd "$PERF_REPO" && python3 scripts/init-env.py >/dev/null) && cp "$PERF_REPO/.env" "$PERF_ENV"; fi
  chmod 600 "$PERF_ENV"
  echo "made $PERF_ENV (holds secrets: never copy it into evidence)" >&2
}
