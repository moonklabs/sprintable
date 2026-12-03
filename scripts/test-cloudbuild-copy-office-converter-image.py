#!/usr/bin/env python3
"""story 5128 — the `copy-office-converter-image` step of cloudbuild.yaml, run for real (its bash text, with Cloud Build's substitutions applied) against a stand-in `docker`.

The step is what keeps a dev deploy from depending on mirror.gcr.io / Docker Hub: it copies ONE pinned digest into our Artifact Registry once, and every deploy after that reads it from there. What this
checks, case by case (each case = one shell run of the step's own text):
  · already in our registry → no pull from the mirror or Docker Hub, no push, exit 0
  · not there, the mirror answers → copied by DIGEST (every pull names `@sha256:…`), pushed, the pushed digest is the pinned one, exit 0 — Docker Hub is not touched
  · the mirror does not have it → Docker Hub is the second source → exit 0
  · neither has it → exit 1 with a named FAIL, nothing pushed
  · the push reports another digest → exit 1 (a different image must never be deployed under the pinned name)
  · prod → exit 0 without touching docker (gate pending, story 2771) · a substitution that is not a sha256 digest → exit 1 before any docker call
and, in the yaml itself: the deploy step reads `…/gotenberg@${_OFFICE_CONVERTER_IMAGE_DIGEST}` from our registry, waits for the copy step, and the copy step waits for the prod guard like the deploy did.
`CLOUDBUILD_FILE` points the test at another copy of the file (the mutation runs use it). Pure python + bash · no network · no docker needed.
"""
from __future__ import annotations

import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
FILE = Path(os.environ.get("CLOUDBUILD_FILE") or ROOT / "cloudbuild.yaml")
STEP_ID = "copy-office-converter-image"
DEPLOY_ID = "deploy-office-converter"
FAILS = 0


def check(label: str, ok: bool, detail: str = "") -> None:
    global FAILS
    print(("ok   " if ok else "FAIL ") + label + ("" if ok else (" — " + detail if detail else "")))
    if not ok:
        FAILS += 1


doc = yaml.safe_load(FILE.read_text(encoding="utf-8"))
steps = {s.get("id"): s for s in doc["steps"]}
subs = dict(doc.get("substitutions") or {})
copy_step = steps.get(STEP_ID)
deploy_step = steps.get(DEPLOY_ID)
check("the copy step exists", copy_step is not None)
check("the deploy step exists", deploy_step is not None)
if copy_step is None or deploy_step is None:
    print("cannot go on without both steps")
    sys.exit(1)

DIGEST = str(subs.get("_OFFICE_CONVERTER_IMAGE_DIGEST", ""))
check("the pinned digest is a sha256 digest in the file's substitutions", re.fullmatch(r"sha256:[0-9a-f]{64}", DIGEST) is not None, DIGEST)

# ── the yaml wiring ─────────────────────────────────────────────────────────────────────────────
deploy_text = "\n".join(str(a) for a in deploy_step.get("args", []))
check("the deploy reads our registry at the pinned digest", "--image=${_AR_REGION}-docker.pkg.dev/${PROJECT_ID}/${_AR_REPO}/gotenberg@${_OFFICE_CONVERTER_IMAGE_DIGEST}" in deploy_text)
check("the deploy no longer names a Docker Hub image", "gotenberg/gotenberg:8.36" not in deploy_text and "--image=gotenberg/" not in deploy_text)
check("the deploy waits for the copy step", STEP_ID in (deploy_step.get("waitFor") or []), str(deploy_step.get("waitFor")))
check("the copy step waits for the prod guard like the deploy did (nothing starts before it)", "guard-prod-mins" in (copy_step.get("waitFor") or []), str(copy_step.get("waitFor")))
check("the copy step's text is a bash -c script (the test runs args[1] as it is)", copy_step.get("entrypoint") == "bash" and (copy_step.get("args") or [None])[0] == "-c" and len(copy_step["args"]) == 2, str(copy_step.get("entrypoint")) + " " + str((copy_step.get("args") or [])[:1]))
check("the copy step enables the docker manifest command (DOCKER_CLI_EXPERIMENTAL=enabled)", "DOCKER_CLI_EXPERIMENTAL=enabled" in (copy_step.get("env") or []), str(copy_step.get("env")))
check("the copy step runs in the docker builder", str(copy_step.get("name", "")).startswith("gcr.io/cloud-builders/docker"), str(copy_step.get("name")))


def build_script(deploy_env: str = "dev", digest: str | None = None) -> str:
    text = str(copy_step["args"][1])
    values = {
        "_DEPLOY_ENV": deploy_env,
        "_AR_REGION": "asia-northeast3",
        "_AR_REPO": "sprintable",
        "PROJECT_ID": "proj-x",
        "_OFFICE_CONVERTER_IMAGE_DIGEST": digest if digest is not None else DIGEST,
    }
    for k, v in values.items():
        text = text.replace("${%s}" % k, v)
    left = re.findall(r"\$\{_?[A-Z][A-Z0-9_]*\}", text.replace("$${", "§{"))
    if left:
        raise SystemExit("unsubstituted Cloud Build variable(s) in the copy step: %s — this test must be taught about them" % sorted(set(left)))
    return text.replace("$$", "$")


DOCKER_SHIM = r"""#!/usr/bin/env bash
echo "$*" >> "$SHIM_LOG"
case "$1" in
  manifest)
    # `docker manifest inspect REF` — reads the manifest only (rc 0 = there)
    [ "$2" = inspect ] && case "$3" in *-docker.pkg.dev/*) [ "${SHIM_AR_PRESENT:-0}" = 1 ]; exit $? ;; esac
    exit 1 ;;
  pull)
    ref="$2"
    case "$ref" in
      *-docker.pkg.dev/*) echo "a pull of OUR registry image downloads its layers" >> "$SHIM_LOG.layers"; [ "${SHIM_AR_PRESENT:-0}" = 1 ]; exit $? ;;
      mirror.gcr.io/*) [ "${SHIM_MIRROR_OK:-0}" = 1 ]; exit $? ;;
      docker.io/*) [ "${SHIM_HUB_OK:-0}" = 1 ]; exit $? ;;
    esac
    exit 1 ;;
  tag) exit 0 ;;
  push)
    echo "The push refers to repository [x]"
    echo "8.36: digest: ${SHIM_PUSH_DIGEST} size: 1234"
    exit "${SHIM_PUSH_RC:-0}" ;;
esac
exit 0
"""


def run(env_extra: dict, deploy_env: str = "dev", digest: str | None = None) -> tuple[int, str, list[str]]:
    with tempfile.TemporaryDirectory() as td:
        bindir = Path(td) / "bin"
        bindir.mkdir()
        shim = bindir / "docker"
        shim.write_text(DOCKER_SHIM, encoding="utf-8")
        shim.chmod(shim.stat().st_mode | stat.S_IXUSR)
        script = Path(td) / "step.sh"
        script.write_text(build_script(deploy_env, digest), encoding="utf-8")
        log = Path(td) / "docker.log"
        log.write_text("")
        env = {**os.environ, "PATH": "%s:%s" % (bindir, os.environ["PATH"]), "SHIM_LOG": str(log), "SHIM_PUSH_DIGEST": DIGEST, **env_extra}
        r = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout + r.stderr, [l for l in log.read_text().splitlines() if l]


rc, out, calls = run({"SHIM_AR_PRESENT": "1"})
check("A1 already in our registry: exit 0 · ONE manifest read of our image · no pull · no mirror / Docker Hub / push", rc == 0 and len(calls) == 1 and calls[0].startswith("manifest inspect ") and "pkg.dev" in calls[0] and "@" + DIGEST in calls[0], "%s %s" % (rc, calls))
check("A1b the existence check never pulls our image (a pull downloads every layer of this large image on every deploy)", "pull" not in " ".join(c.split()[0] for c in calls), str(calls))
check("A1c the step's text has no `docker pull` of the registry image", 'docker pull "$${AR_IMAGE}' not in str(copy_step["args"][1]), "")

rc, out, calls = run({"SHIM_MIRROR_OK": "1"})
pulls = [c for c in calls if c.startswith("pull")]
check("A2 copy from the mirror: exit 0 · tagged · pushed", rc == 0 and any(c.startswith("tag") for c in calls) and any(c.startswith("push") for c in calls), "%s %s" % (rc, calls))
check("A3 every pull names the digest (the bytes are checked by the registry)", pulls and all("@" + DIGEST in c for c in pulls), str(pulls))
AR_REF = "asia-northeast3-docker.pkg.dev/proj-x/sprintable/gotenberg:8.36"
check("A3b the image pulled by digest is the one tagged for, and pushed to, OUR registry", ("tag mirror.gcr.io/gotenberg/gotenberg@%s %s" % (DIGEST, AR_REF)) in calls and ("push %s" % AR_REF) in calls, str(calls))
check("A4 Docker Hub is not touched when the mirror answers", not any("docker.io" in c for c in pulls), str(pulls))

rc, out, calls = run({"SHIM_HUB_OK": "1"})
check("A5 the mirror does not have it → Docker Hub is the second source · exit 0 · pushed", rc == 0 and any("docker.io/gotenberg/gotenberg@" in c for c in calls) and any(c.startswith("push") for c in calls), "%s %s" % (rc, calls))

rc, out, calls = run({})
check("A6 neither source has it → exit 1 · a named FAIL · nothing pushed", rc == 1 and "FAIL" in out and not any(c.startswith("push") for c in calls), "%s %s" % (rc, out[-200:]))

rc, out, calls = run({"SHIM_MIRROR_OK": "1", "SHIM_PUSH_DIGEST": "sha256:" + "0" * 64})
check("A7 the push reports another digest → exit 1 (never deploy a different image)", rc == 1 and "FAIL" in out, "%s %s" % (rc, out[-200:]))

rc, out, calls = run({"SHIM_MIRROR_OK": "1"}, deploy_env="prod")
check("A8 prod: exit 0 and docker is never called (gate pending)", rc == 0 and not calls, "%s %s" % (rc, calls))

rc, out, calls = run({"SHIM_MIRROR_OK": "1"}, digest="latest")
check("A9 a substitution that is not a sha256 digest → exit 1 before any docker call", rc == 1 and not calls and "FAIL" in out, "%s %s %s" % (rc, calls, out[-120:]))

rc, out, calls = run({"SHIM_MIRROR_OK": "1", "SHIM_PUSH_RC": "1"})
check("A10 a failing push fails the step with a named FAIL", rc != 0 and "docker push" in out and "FAIL" in out, "%s %s" % (rc, out[-160:]))

rc, out, calls = run({"SHIM_MIRROR_OK": "1", "SHIM_PUSH_DIGEST": "no-digest-line"})
check("A11 a push whose output has no digest line ends in the named FAIL (not a silent pipefail exit)", rc == 1 and "FAIL" in out and "no digest" in out, "%s %s" % (rc, out[-200:]))

rc, out, calls = run({"SHIM_AR_PRESENT": "0", "SHIM_MIRROR_OK": "1"})
check("A12 the copy road (mirror answers) never pulls OUR registry image, and really ran: manifest read → mirror pull → tag → push", rc == 0 and calls[:1] == [c for c in calls if c.startswith("manifest inspect")][:1] and any(c.startswith("pull mirror.gcr.io/") for c in calls) and any(c.startswith("tag ") for c in calls) and any(c.startswith("push ") for c in calls) and not any(c.startswith("pull ") and "pkg.dev" in c for c in calls), "%s %s" % (rc, calls))

if FAILS:
    print("%d check(s) failed" % FAILS)
    sys.exit(1)
print("all checks passed")
