#!/bin/bash
# usage: sample_server.sh [EVERY_SECONDS]  — one line every few seconds until killed, for fleet_report.py:
#   <epoch> | <container> <cpu%> <mem used> / <limit> ... | <pg state>=<n> ... | lockwait=<n> | be_fds=<n> | be_estab=<n>
# cpu% is docker's: 100 = one core. Uses whatever docker the caller's DOCKER_HOST points at; containers of the compose project
# ${PROJECT:-sprintable-load}.
P=${PROJECT:-sprintable-load}
every=${1:-5}
while true; do
  ts=$(date +%s)
  # the streams' own process too when the install runs one (compose.laptop-split.yml)
  names=$(docker ps --format '{{.Names}}' | grep -xE "$P-(backend|realtime|db|frontend)-1" | tr '\n' ' ')
  st=$(docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' $names | tr '\n' ' ')
  pg=$(docker exec $P-db-1 psql -U sprintable -tAc "select coalesce(state,'-')||'='||count(*) from pg_stat_activity where datname='sprintable' group by state order by state" | tr '\n' ' ')
  wt=$(docker exec $P-db-1 psql -U sprintable -tAc "select count(*) from pg_stat_activity where wait_event_type='Lock'")
  be=$(docker exec $P-backend-1 sh -c "pid=\$(grep -lxE 'uvicorn|python[0-9.]*' /proc/[0-9]*/comm 2>/dev/null | head -1 | cut -d/ -f3); ls /proc/\$pid/fd | wc -l; awk '\$2 ~ /:1F40\$/ && \$4 == \"01\"' /proc/net/tcp /proc/net/tcp6 | wc -l" | tr '\n' ' ')
  set -- $be
  echo "$ts | $st| $pg| lockwait=$wt | be_fds=$1 | be_estab=$2"
  sleep "$every"
done
