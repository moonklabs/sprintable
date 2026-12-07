#!/usr/bin/env bash
# usage: reset_db.sh — the test stack from an EMPTY database: stop the apps, drop the test db's volume (${PERF_PROJECT}_pgdata_prodlike —
# this stack's own), start the db with pg_stat_statements loaded, let the backend's bootstrap migrate, then the web app (and the streams'
# process with SPLIT=1). Ready = backend (and realtime) healthy and the schema answers. Takes about 40 s.
# Why every run: a database that keeps every earlier run's org makes costs that grow with the whole database look like the scene's
# (docs/scale-test-100-people-2000-agents-log.md, 12-07 «측정 오류 발견»).
source "$(dirname "$0")/lib.sh"
perf_require_env
[[ "$DOCKER_HOST" == *"/$PERF_VM/"* ]] || { echo "not the test VM" >&2; exit 1; }
# by container name: `compose rm realtime` fails as a whole when the realtime service is not in the overlay set (SPLIT=)
for c in backend realtime frontend db; do docker rm -f "$PERF_PROJECT-$c-1" >/dev/null 2>&1 || true; done
docker volume rm "${PERF_PROJECT}_pgdata_prodlike" >/dev/null 2>&1 || true
if docker volume inspect "${PERF_PROJECT}_pgdata_prodlike" >/dev/null 2>&1; then
  echo "the test db volume is still there (in use?) — not a fresh database; stopping" >&2; exit 1
fi
PGSS=1 perf_dc up -d --no-build --no-deps db 2>&1 | tail -1
perf_wait_healthy "$PERF_PROJECT-db-1"
docker exec "$PERF_PROJECT-db-1" psql -U sprintable -d sprintable -Atc "create extension if not exists pg_stat_statements" >/dev/null
PGSS=1 perf_dc up -d --no-build --no-deps backend 2>&1 | tail -1
perf_wait_healthy "$PERF_PROJECT-backend-1"
PGSS=1 perf_dc up -d --no-build --no-deps frontend ${SPLIT:+realtime} 2>&1 | tail -1
[[ -n "${SPLIT:-}" ]] && perf_wait_healthy "$PERF_PROJECT-realtime-1"
n=$(docker exec "$PERF_PROJECT-db-1" psql -U sprintable -d sprintable -Atc 'select count(*) from members')
[[ "$n" == 0 ]] || { echo "the db is not empty after the reset ($n members) — stopping" >&2; exit 1; }
echo "fresh db: $(docker exec "$PERF_PROJECT-db-1" psql -U sprintable -d sprintable -Atc 'select count(*) from members') members," \
  "$(docker exec "$PERF_PROJECT-db-1" psql -U sprintable -d sprintable -Atc "select pg_size_pretty(pg_database_size('sprintable'))")," \
  "backend image $(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' "$PERF_PROJECT-backend-1" 2>/dev/null | cut -c1-9)"
