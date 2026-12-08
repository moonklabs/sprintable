#!/usr/bin/env bash
# usage: build.sh backend [<git ref>] [<tag>]   — the backend image from a COMMIT of this repo (default HEAD), built inside the test VM:
#                                                sprintable-load-backend:<tag> (default: the ref's short sha). Uncommitted changes are
#                                                NOT in it — commit first (a WIP commit is fine). Every image carries the label
#                                                sprintable.rev=<full sha> so doctor.sh / run.sh can say what is running.
#        build.sh use <tag>                    — make sprintable-load-backend:<tag> the one the stack runs next (:latest). run.sh recreates
#                                                the containers, so the next run uses it.
#        build.sh fleet                        — the agents' load generator image (sprintable-fleet, fleet.Dockerfile)
#        build.sh frontend [<git ref> <tag>]   — the web app image (sprintable-load-frontend); slow (several minutes). No ref: the working
#                                                tree through compose. With a ref: from that commit, tagged <tag>, and `use <tag>` then
#                                                switches it together with the backend of the same tag.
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
    echo "next run uses sprintable-load-backend:$tag ($(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' sprintable-load-backend:latest))"
    # a web image built from a commit under the same tag (build.sh frontend <ref> <tag>) goes with it; without one the web image stays
    if docker image inspect "sprintable-load-frontend:$tag" >/dev/null 2>&1; then
      docker tag "sprintable-load-frontend:$tag" sprintable-load-frontend:latest
      echo "            and sprintable-load-frontend:$tag ($(docker inspect -f '{{with .Config.Labels}}{{index . "sprintable.rev"}}{{end}}' sprintable-load-frontend:latest))"
    fi ;;
  fleet)
    docker build -q -t sprintable-fleet -f "$PERF_LT/fleet.Dockerfile" "$PERF_LT" >/dev/null && echo "sprintable-fleet built" ;;
  frontend)
    perf_require_env
    if [[ -z "${2:-}" ]]; then perf_dc build frontend; exit; fi  # no ref: the working tree, through compose (as before)
    # from a COMMIT, like the backend: the whole repo at that commit (the web build needs the workspace packages), built in the VM with the
    # build args docker-compose.yml gives it, labelled sprintable.rev. The page's URLs are baked in at build time.
    ref=$2
    sha=$(git -C "$PERF_REPO" rev-parse --verify "$ref^{commit}")
    tag=${3:-$(git -C "$PERF_REPO" rev-parse --short=9 "$sha")}
    app_url=$(grep -m1 '^APP_BASE_URL=' "$PERF_ENV" | cut -d= -f2-); app_url=${app_url:-http://localhost:3108}
    ctx=/tmp/perf-frontend-$sha
    git -C "$PERF_REPO" archive --format=tar "$sha" | colima ssh -p "$PERF_VM" -- sh -c "rm -rf $ctx && mkdir -p $ctx && tar -xf - -C $ctx"
    colima ssh -p "$PERF_VM" -- docker build -q --label "sprintable.rev=$sha" --build-arg NEXT_PUBLIC_FASTAPI_URL=http://backend:8000 \
      --build-arg "NEXT_PUBLIC_APP_URL=$app_url" -t "sprintable-load-frontend:$tag" "$ctx" >/dev/null
    colima ssh -p "$PERF_VM" -- rm -rf "$ctx"
    echo "sprintable-load-frontend:$tag ← $sha ($(git -C "$PERF_REPO" log -1 --format=%s "$sha" | cut -c1-70))" ;;
  *) echo "unknown: $what" >&2; exit 2 ;;
esac
