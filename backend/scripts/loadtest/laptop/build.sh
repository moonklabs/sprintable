#!/usr/bin/env bash
# usage: build.sh backend [<git ref>] [<tag>]   — the backend image from a COMMIT of this repo (default HEAD), built inside the test VM:
#                                                sprintable-load-backend:<tag> (default: the ref's short sha). Uncommitted changes are
#                                                NOT in it — commit first (a WIP commit is fine). Every image carries the label
#                                                sprintable.rev=<full sha> so doctor.sh / run.sh can say what is running.
#        build.sh use <tag>                    — make sprintable-load-backend:<tag> the one the stack runs next (:latest). run.sh recreates
#                                                the containers, so the next run uses it.
#        build.sh fleet                        — the agents' load generator image (sprintable-fleet, fleet.Dockerfile)
#        build.sh frontend                     — the web app image (sprintable-load-frontend) through compose; slow (several minutes)
source "$(dirname "$0")/lib.sh"
what=${1:?usage: build.sh backend [ref] [tag] | use <tag> | fleet | frontend}
case "$what" in
  backend)
    ref=${2:-HEAD}
    sha=$(git -C "$PERF_REPO" rev-parse --verify "$ref^{commit}")
    tag=${3:-$(git -C "$PERF_REPO" rev-parse --short=9 "$sha")}
    ctx=/tmp/perf-backend-$sha
    # the backend folder at that commit, unpacked inside the VM (the VM sees only the home folder; a git archive needs no checkout of the ref)
    (cd "$PERF_REPO/backend" && git archive --format=tar "$sha" .) | colima ssh -p "$PERF_VM" -- sh -c "rm -rf $ctx && mkdir -p $ctx && tar -xf - -C $ctx"
    colima ssh -p "$PERF_VM" -- docker build -q --label "sprintable.rev=$sha" -t "sprintable-load-backend:$tag" "$ctx" >/dev/null
    colima ssh -p "$PERF_VM" -- rm -rf "$ctx"
    echo "sprintable-load-backend:$tag ← $sha ($(git -C "$PERF_REPO" log -1 --format=%s "$sha" | cut -c1-70))" ;;
  use)
    tag=${2:?usage: build.sh use <tag>}
    docker tag "sprintable-load-backend:$tag" sprintable-load-backend:latest
    echo "next run uses sprintable-load-backend:$tag ($(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' sprintable-load-backend:latest))" ;;
  fleet)
    docker build -q -t sprintable-fleet -f "$PERF_LT/fleet.Dockerfile" "$PERF_LT" >/dev/null && echo "sprintable-fleet built" ;;
  frontend)
    perf_require_env
    perf_dc build frontend ;;
  *) echo "unknown: $what" >&2; exit 2 ;;
esac
