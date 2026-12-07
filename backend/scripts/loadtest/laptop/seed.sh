#!/usr/bin/env bash
# usage: seed.sh <people> <agents per person> <one-org|org-each> <label>  → $PERF_RUNS/<label>.creds.json
# one-org = layout A (everyone in one organization), org-each = layout B (one organization per person). The creds file holds every
# agent's API key and every person's access token (valid 4 h): it is a secret — cleanup.sh deletes it, never copy it into evidence.
# Then ANALYZE: a freshly seeded org has no planner statistics, and the team_members view joins go nested-loop over the whole org
# (730 ms a call instead of 9 — log 12-07). A real server's org grows agent by agent and autoanalyze keeps up.
source "$(dirname "$0")/lib.sh"
perf_require_env
people=${1:?people}; per=${2:?agents per person}; layout=${3:?one-org|org-each}; label=${4:?label}
# the seeder from THIS checkout, copied in: an image built from an older commit (an A/B baseline) may not have it
docker cp "$PERF_REPO/backend/scripts/jobs/seed_loadtest_people_agents.py" "$PERF_PROJECT-backend-1:/app/scripts/jobs/" >/dev/null
perf_dc exec -T -w /app backend python -m scripts.jobs.seed_loadtest_people_agents "$people" "$per" "$layout" 2>"$PERF_RUNS/$label.seed.err" \
  | sed -n '/LOADTEST_CREDS_JSON_START/,/LOADTEST_CREDS_JSON_END/p' | sed '1d;$d' > "$PERF_RUNS/$label.creds.json"
chmod 600 "$PERF_RUNS/$label.creds.json"
[[ -s "$PERF_RUNS/$label.creds.json" ]] || { echo "seed failed:" >&2; tail -5 "$PERF_RUNS/$label.seed.err" >&2; exit 1; }
docker exec "$PERF_PROJECT-db-1" psql -U sprintable -d sprintable -qAtc "analyze"
echo "seeded $people people × $per agents ($layout), analyzed"
