#!/usr/bin/env python3
"""story 5128 — every image `cloudbuild.yaml` runs or deploys comes from a registry WE hold or Google holds, never from Docker Hub through `mirror.gcr.io`.

Why (PO 12-03, develop ea12296c3 dev deploy): `gcloud run deploy office-converter-dev --image=gotenberg/gotenberg:8.36` made Cloud Run pull `mirror.gcr.io/gotenberg/gotenberg:8.36`. That mirror
is a cache of popular Docker Hub images, not a registry we control: at 17:40Z it did not have the tag («Image … not found») and the whole Cloud Build run failed — the dev VM bundle and
promote-dev never ran. Pinning the digest does not help (the mirror can lose a digest too); the image has to live in OUR Artifact Registry, copied there once by a step of this very file
(`copy-office-converter-image`, digest-verified), and the deploy reads it from there.

What this guard checks (static, no network): in `cloudbuild.yaml`
  · every step's `name:` (the builder image) and
  · every `--image=…` / `--image …` value found in a step's args or script text (also the YAML list form `- --image` + next item) and every entry of the top-level `images:` list
must start with one of: `gcr.io/` · `us|eu|asia.gcr.io/` · `<region>-docker.pkg.dev/` (also written `${_AR_REGION}-docker.pkg.dev/`). A Docker Hub short name (`gotenberg/gotenberg:8.36`, `redis`),
`docker.io/…`, `mirror.gcr.io/…` or an image given only by an unknown substitution (`${_X}`) is a violation. A digest on a Hub image does not make it ours, so it is not an exemption either.

What it does NOT catch (named, not hidden): an image pulled by a script command (`docker pull`, `docker run`) — the copy step does exactly that on purpose, from the mirror and from Docker Hub, BY DIGEST,
into our registry; Dockerfile `FROM` lines (build bases, scanned by nothing here); images named by a substitution whose VALUE is set outside this file (the trigger).
Run: `python3 scripts/verify-cloudbuild-images-owned.py` (scan) · `--self-test` (the rule against its own positive and negative controls).
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parent.parent
CLOUDBUILD_PATH = REPO_ROOT / "cloudbuild.yaml"

# `--image=VALUE` or `--image VALUE` (script text may continue the line with a backslash, a quote may follow)
_IMAGE_FLAG = re.compile(r"--image(?:=|\s+)\s*([^\s\\\"']+)")
_OWNED = re.compile(
    r"^(?:"
    r"(?:us\.|eu\.|asia\.)?gcr\.io/"                 # Google's own registries (builders: cloud-sdk · cloud-builders/docker)
    r"|[a-z0-9-]+-docker\.pkg\.dev/"                 # Artifact Registry
    r"|\$\{_AR_REGION\}-docker\.pkg\.dev/"           # the same, written with this file's substitution
    r")"
)


def classify(value: str) -> str | None:
    """None = fine; otherwise the reason this image reference is not ours."""
    v = value.strip()
    if not v:
        return "empty image reference"
    if _OWNED.match(v):
        return None
    if v.startswith("mirror.gcr.io/"):
        return "mirror.gcr.io (a cache of Docker Hub we do not control)"
    if v.startswith("docker.io/") or v.startswith("index.docker.io/") or v.startswith("registry-1.docker.io/"):
        return "Docker Hub (docker.io)"
    if v.startswith("${") or v.startswith("$"):
        return "image given only by a substitution — cannot be shown to be ours from this file"
    first = v.split("/")[0]
    if "." not in first and ":" not in first and first != "localhost":
        return "Docker Hub short name (no registry host) — pulled through mirror.gcr.io"
    return "a registry that is neither ours nor Google's (%s)" % first


def image_refs(doc: dict) -> list[tuple[str, str, str]]:
    """(step id, where, value) for every builder image and every --image value in the file"""
    out: list[tuple[str, str, str]] = []
    for i, step in enumerate(doc.get("steps") or []):
        sid = str(step.get("id") or "step-%d" % i)
        if step.get("name"):
            out.append((sid, "name", str(step["name"])))
        chunks = [str(a) for a in (step.get("args") or [])]
        for j, chunk in enumerate(chunks):
            for m in _IMAGE_FLAG.finditer(chunk):
                out.append((sid, "--image", m.group(1)))
            if chunk.strip() == "--image" and j + 1 < len(chunks):  # the YAML list form: `- --image` then the value as the next item
                out.append((sid, "--image", chunks[j + 1]))
    for value in doc.get("images") or []:  # the top-level list of images Cloud Build pushes at the end
        out.append(("images:", "images", str(value)))
    return out


def violations(doc: dict) -> list[str]:
    bad = []
    for sid, where, value in image_refs(doc):
        why = classify(value)
        if why:
            bad.append("step %s · %s = %s — %s" % (sid, where, value, why))
    return bad


def _self_test() -> int:
    fails = 0

    def case(label: str, doc: dict, want_bad: int) -> None:
        nonlocal fails
        got = len(violations(doc))
        ok = got == want_bad
        print(("ok   " if ok else "FAIL ") + label + ("" if ok else " — want %d violation(s), got %d" % (want_bad, got)))
        if not ok:
            fails += 1

    def step(**kw):
        return {"steps": [kw]}

    case("builder from gcr.io", step(id="a", name="gcr.io/google.com/cloudsdktool/cloud-sdk:591.0.0"), 0)
    case("builder from gcr.io/cloud-builders", step(id="a", name="gcr.io/cloud-builders/docker"), 0)
    case("deploy from our Artifact Registry (substitution form)", step(id="a", name="gcr.io/cloud-builders/docker", args=["--image=${_AR_REGION}-docker.pkg.dev/${PROJECT_ID}/${_AR_REPO}/backend:${COMMIT_SHA}"]), 0)
    case("deploy from our Artifact Registry by digest", step(id="a", name="gcr.io/cloud-builders/docker", args=["gcloud run deploy x \\\n  --image=${_AR_REGION}-docker.pkg.dev/${PROJECT_ID}/${_AR_REPO}/gotenberg@sha256:" + "a" * 64 + " \\\n  --quiet"]), 0)
    case("Artifact Registry with a literal region", step(id="a", name="gcr.io/cloud-builders/docker", args=["--image=europe-west1-docker.pkg.dev/p/r/x:1"]), 0)
    case("REGRESSION 12-03: Docker Hub short name with a tag (--image=)", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["gcloud run deploy x \\\n  --image=gotenberg/gotenberg:8.36 \\\n  --port=3000"]), 1)
    case("Docker Hub short name, two-word form (--image NAME)", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["gcloud run deploy x --image gotenberg/gotenberg:8.36"]), 1)
    case("Docker Hub short name with a digest is NOT an exemption", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["--image=gotenberg/gotenberg@sha256:" + "b" * 64]), 1)
    case("official-image short name (no slash)", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["--image=redis:7"]), 1)
    case("docker.io host", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["--image=docker.io/gotenberg/gotenberg:8.36"]), 1)
    case("mirror.gcr.io host", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["--image=mirror.gcr.io/gotenberg/gotenberg:8.36"]), 1)
    case("builder from Docker Hub (short name)", step(id="b", name="alpine:3.20"), 1)
    case("image given only by a substitution", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["--image=${_SOME_IMAGE}"]), 1)
    case("a third-party registry", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["--image=ghcr.io/org/app:1"]), 1)
    case("two bad references in one step are two violations", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["--image=a/b:1", "--image=c/d:2"]), 2)
    case("YAML list form: `- --image` then the value as the next item (bad)", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["gcloud", "--image", "gotenberg/gotenberg:8.36"]), 1)
    case("YAML list form: `- --image` then an Artifact Registry value (fine)", step(id="deploy", name="gcr.io/cloud-builders/docker", args=["gcloud", "--image", "${_AR_REGION}-docker.pkg.dev/${PROJECT_ID}/${_AR_REPO}/x:1"]), 0)
    case("top-level images: list with a Hub short name (bad)", {"steps": [], "images": ["gotenberg/gotenberg:8.36"]}, 1)
    case("top-level images: list with our registry (fine)", {"steps": [], "images": ["${_AR_REGION}-docker.pkg.dev/${PROJECT_ID}/${_AR_REPO}/x:1"]}, 0)
    case("no steps at all is nothing to check", {}, 0)
    return fails


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        fails = _self_test()
        print("self-test: %s" % ("PASS" if fails == 0 else "%d FAILED" % fails))
        return 1 if fails else 0
    doc = yaml.safe_load(CLOUDBUILD_PATH.read_text(encoding="utf-8"))
    refs = image_refs(doc)
    bad = violations(doc)
    if bad:
        print("cloudbuild.yaml: %d image reference(s) not from a registry we or Google hold (story 5128):" % len(bad))
        for b in bad:
            print("  ✗ " + b)
        print("Copy the image into our Artifact Registry (see the copy-office-converter-image step) and deploy from there.")
        return 1
    print("cloudbuild.yaml: %d image reference(s) checked — all from gcr.io or our Artifact Registry." % len(refs))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
