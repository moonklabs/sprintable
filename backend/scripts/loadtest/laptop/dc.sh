#!/usr/bin/env bash
# usage: dc.sh <compose args...> — docker compose on the test VM's stack (project sprintable-load), with the overlays from env:
#   SPLIT=1 streams in their own process (app.realtime_main) · WORKERS2=1 two API workers (needs SPLIT) · PGSS=1 pg_stat_statements · EXTRA_OVERLAY=<file>
source "$(dirname "$0")/lib.sh"
perf_require_env
perf_dc "$@"
