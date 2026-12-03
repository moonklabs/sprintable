#!/usr/bin/env python3
"""story #4234 — Cloud Scheduler 작업을 레포 정의(`infra/cloud-scheduler/jobs.json`)와 맞춘다.

배경: dev 스케줄러 작업은 손으로 만든 것이라 레포에 정의가 없었고, 그래서 cron 라우트(`workflow-sla` ·
`workflow-handoff-watchdog`)가 생겨도 작업이 안 만들어진 것을 아무도 몰랐다. 이제 정의는 레포가 원천이고,
배포(cloudbuild.yaml `apply-cloud-scheduler`, dev만)가 이 스크립트로 실물을 정의에 맞춘다.

동작:
- 정의의 작업마다 실물(`gcloud scheduler jobs list`)과 비교 → 없으면 create, 다르면 update, 같으면 그대로.
- 정의에 없는데 같은 env 접미사(`-dev`)를 단 실물 작업은 **보고만 하고 지우지 않는다**.
- `Authorization: Bearer …` 값은 레포에 두지 않는다. 실물 백엔드 서비스(`sprintable-backend-<env>`)의
  `CRON_SECRET` secretKeyRef를 describe로 읽어 그 시크릿 버전으로 만든다 — 백엔드 `verify_cron`이 비교하는 바로
  그 값. secretKeyRef가 아니거나 없으면 실패로 끝낸다(평문 값·무인증 작업 경로 없음). 값은 어떤 출력에도 찍지 않는다.
- 기본은 dry-run(바꿀 목록만 출력). `--apply`일 때만 바꾸고, 바꾼 뒤 다시 읽어 차이 0인지 확인한다.
- 어떤 단계든 실패하면 0이 아닌 코드로 끝난다(빌드를 실패시킨다 — 삼키지 않는다).

표준 라이브러리만 쓴다(Cloud Build의 cloud-sdk 이미지에서 그대로 돈다).

    python3 infra/apply_cloud_scheduler.py --env dev            # dry-run
    python3 infra/apply_cloud_scheduler.py --env dev --apply    # 적용
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

MANIFEST_PATH = Path(__file__).resolve().parent / "cloud-scheduler" / "jobs.json"
AUTH_HEADER = "Authorization"

Runner = Callable[[list[str]], str]


# 가려야 할 값(적용 중 읽은 시크릿). `resolve_bearer`가 등록한다.
_SECRETS: set[str] = set()


def _mask(text: str) -> str:
    """시크릿 값과 `Authorization=Bearer …` 헤더 인자의 값을 가린다(값을 모르는 경로도 헤더 모양으로 잡는다)."""
    for secret in _SECRETS:
        text = text.replace(secret, "***")
    return re.sub(r"(Authorization=Bearer )[^,\s]+", r"\1***", text)


class GcloudError(RuntimeError):
    """gcloud 실패 — 메시지는 가린 명령·stderr만 담는다."""


def _gcloud(args: list[str]) -> str:
    """gcloud 한 번 실행 · stdout 반환.

    실패하면 `CalledProcessError`를 그대로 올리지 않는다 — 그 메시지는 argv 전체(`--headers=Authorization=Bearer <값>`)를
    담아 빌드 로그에 시크릿을 찍는다(PO 4590 CHANGES①). 가린 명령과 가린 stderr로 `GcloudError`를 올리고, 원래 예외
    연쇄도 끊는다(`from None` — 트레이스백에 원래 argv가 다시 나오지 않게). stderr도 여기서 받아 가린 뒤에만 내보낸다."""
    try:
        result = subprocess.run(["gcloud", *args], check=True, capture_output=True, text=True)
    except subprocess.CalledProcessError as exc:
        command = _mask(" ".join(["gcloud", *args]))
        stderr = _mask(exc.stderr or "").strip()
        raise GcloudError(f"gcloud 실패(exit {exc.returncode}): {command}\n{stderr}") from None
    if result.stderr:
        print(_mask(result.stderr), end="", file=sys.stderr)
    return result.stdout


def load_manifest(path: Path = MANIFEST_PATH) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


@dataclass(frozen=True)
class DesiredJob:
    name: str
    schedule: str
    time_zone: str
    uri: str
    http_method: str
    headers: dict[str, str]
    attempt_deadline: str
    retry: dict[str, str | int]


_OVERRIDABLE = {"schedule", "time_zone", "attempt_deadline", "method", "headers", "retry"}


def desired_jobs(manifest: dict, env: str, bearer: str, *, base_url: str) -> list[DesiredJob]:
    """정의 → 원하는 작업 목록. `bearer`는 필수 — Authorization 없는 작업을 만드는 경로는 없다. `base_url`은 실물 백엔드
    서비스의 `status.url`(정의 파일에 호스트를 박지 않는다 — 서비스 URL이 바뀌어도 어긋나지 않게)."""
    if not bearer:
        raise ValueError("bearer 필수 — 인증 없는 스케줄러 작업은 만들지 않는다")
    defaults = manifest["defaults"]
    # story 4796 (the prod cutover): an environment may name the jobs it has (`environments.<env>.jobs`; absent = every job of the manifest, as dev) and a job may carry the values prod really runs with
    # (`env_overrides.<env>`), so that applying prod never creates dev's other jobs and never changes a schedule that prod has
    env_cfg = manifest.get("environments", {}).get(env, {})
    only = env_cfg.get("jobs")
    if only is not None:
        unknown = sorted(set(only) - {job["name"] for job in manifest["jobs"]})
        if unknown:
            raise ValueError(f"environments.{env}.jobs names jobs the manifest does not define: {', '.join(unknown)}")
    out = []
    for job in manifest["jobs"]:
        if only is not None and job["name"] not in only:
            continue
        override = job.get("env_overrides", {}).get(env, {})
        bad = sorted(set(override) - _OVERRIDABLE)
        if bad:
            raise ValueError(f"env_overrides.{env} of {job['name']} may not set: {', '.join(bad)}")
        job = {**job, **override}
        headers = dict(defaults["headers"])
        headers.update(job.get("headers", {}))
        headers[AUTH_HEADER] = f"Bearer {bearer}"
        out.append(DesiredJob(
            name=f"{job['name']}-{env}",
            schedule=job["schedule"],
            time_zone=job["time_zone"],
            uri=f"{base_url.rstrip('/')}{manifest['route_prefix']}{job['route']}",
            http_method=job["method"],
            headers=headers,
            attempt_deadline=job.get("attempt_deadline", defaults["attempt_deadline"]),
            retry={**defaults["retry"], **job.get("retry", {})},
        ))
    return out


def _short_name(full: str) -> str:
    return full.rsplit("/", 1)[-1]


def _live_view(live: dict) -> dict:
    """실물 작업에서 비교할 필드만. API 표기(camelCase)를 정의 표기로."""
    target = live.get("httpTarget", {})
    retry = live.get("retryConfig", {})
    return {
        "schedule": live.get("schedule"),
        "time_zone": live.get("timeZone"),
        "uri": target.get("uri"),
        "http_method": target.get("httpMethod"),
        "headers": dict(target.get("headers", {})),
        "attempt_deadline": live.get("attemptDeadline"),
        "retry": {
            "max_retry_attempts": int(retry.get("retryCount", 0) or 0),
            "min_backoff": retry.get("minBackoffDuration"),
            "max_backoff": retry.get("maxBackoffDuration"),
            "max_doublings": int(retry.get("maxDoublings", 0) or 0),
            "max_retry_duration": retry.get("maxRetryDuration"),
        },
    }


def extra_headers(desired: DesiredJob, live: dict) -> list[str]:
    """실물에만 있는 헤더 이름(정의에 없음) — update 때 `--remove-headers`로 지운다."""
    return sorted(name for name in _live_view(live)["headers"] if name not in desired.headers)


def diff_job(desired: DesiredJob, live: dict) -> list[str]:
    """다른 필드 이름 목록. 헤더는 값까지 비교한다 — 목록 API는 헤더 값을 돌려준다(PO 실측 · 18개 모두 값 있음). 실물의
    Authorization이 비었거나 없으면 **차이**다(인증 없는 작업을 «같음»으로 두지 않는다 — 까디르 4590 P2)."""
    view = _live_view(live)
    changed = []
    for key in ("schedule", "time_zone", "uri", "http_method", "attempt_deadline"):
        if view[key] != getattr(desired, key):
            changed.append(key)
    live_headers = view["headers"]
    for name, value in desired.headers.items():
        if live_headers.get(name) != value:
            changed.append(f"headers.{name}")
    changed.extend(f"headers.{name}" for name in extra_headers(desired, live))
    for key, value in desired.retry.items():
        if view["retry"].get(key) != value:
            changed.append(f"retry.{key}")
    return changed


@dataclass
class Plan:
    create: list[DesiredJob] = field(default_factory=list)
    update: list[tuple[DesiredJob, list[str]]] = field(default_factory=list)
    # update 대상별로 실물에만 있는 헤더(지울 것) — 이름 → 목록
    remove_headers: dict[str, list[str]] = field(default_factory=dict)
    unchanged: list[str] = field(default_factory=list)
    unmanaged: list[str] = field(default_factory=list)


def make_plan(desired: list[DesiredJob], live_jobs: list[dict], env: str) -> Plan:
    by_name = {_short_name(j["name"]): j for j in live_jobs}
    plan = Plan()
    wanted = set()
    for job in desired:
        wanted.add(job.name)
        live = by_name.get(job.name)
        if live is None:
            plan.create.append(job)
            continue
        changed = diff_job(job, live)
        if changed:
            plan.update.append((job, changed))
            extras = extra_headers(job, live)
            if extras:
                plan.remove_headers[job.name] = extras
        else:
            plan.unchanged.append(job.name)
    suffix = f"-{env}"
    plan.unmanaged = sorted(n for n in by_name if n.endswith(suffix) and n not in wanted)
    return plan


def _job_flags(job: DesiredJob, *, header_flag: str, remove_headers: list[str] | None = None) -> list[str]:
    headers = ",".join(f"{k}={v}" for k, v in sorted(job.headers.items()))
    r = job.retry
    flags = [
        f"--schedule={job.schedule}", f"--time-zone={job.time_zone}", f"--uri={job.uri}",
        f"--http-method={job.http_method}", f"{header_flag}={headers}",
        f"--attempt-deadline={job.attempt_deadline}",
        f"--max-retry-attempts={r['max_retry_attempts']}", f"--min-backoff={r['min_backoff']}",
        f"--max-backoff={r['max_backoff']}", f"--max-doublings={r['max_doublings']}",
        f"--max-retry-duration={r['max_retry_duration']}",
    ]
    if remove_headers:
        # 까디르 4590 P2 — 실물에만 있는 헤더를 안 지우면 적용 뒤 재조회에서 또 차이 → 매 배포 exit 1.
        flags.append(f"--remove-headers={','.join(remove_headers)}")
    return flags


def describe_backend(run: Runner, *, service: str, region: str) -> dict:
    return json.loads(run(["run", "services", "describe", service, f"--region={region}", "--format=json"]))


def backend_url(spec: dict, *, service: str) -> str:
    url = (spec.get("status") or {}).get("url")
    if not url:
        raise SystemExit(f"FAIL: {service} describe에 status.url이 없음 — 작업 uri를 만들 수 없다")
    return url


def resolve_bearer(run: Runner, spec: dict, *, service: str) -> tuple[str, str]:
    """실물 백엔드 서비스의 CRON_SECRET 값과 원천 설명(값 없이)을 돌려준다.

    **secretKeyRef만 지원한다**(PO 2026-09-24). 평문 env거나 원천이 없으면 실패로 끝낸다 — 평문 값을 describe로
    꺼내 다루는 경로도, 인증 없는 작업을 만드는 경로도 두지 않는다."""
    for container in spec["spec"]["template"]["spec"]["containers"]:
        for env in container.get("env", []):
            if env.get("name") != "CRON_SECRET":
                continue
            ref = (env.get("valueFrom") or {}).get("secretKeyRef")
            if not ref:
                raise SystemExit(
                    f"FAIL: {service}의 CRON_SECRET이 secretKeyRef가 아님 — 평문 값은 다루지 않는다(Secret Manager로 옮길 것)"
                )
            version = ref.get("key") or "latest"
            value = run(["secrets", "versions", "access", version, f"--secret={ref['name']}"]).strip()
            if not value:
                raise SystemExit(f"FAIL: 시크릿 {ref['name']}:{version} 값이 비어 있음")
            _SECRETS.add(value)
            return value, f"secretKeyRef {ref['name']}:{version}"
    raise SystemExit(f"FAIL: {service}에 CRON_SECRET이 없음 — 스케줄러 인증 헤더를 만들 수 없다")


VM_ENV_DIR = Path(__file__).resolve().parent.parent / "deploy" / "vm" / "env"


def _declared_backend_secret(text: str, name: str) -> str:
    """The secret id the env declaration gives `name` under `services: backend: secrets:` — read by indentation, without a YAML library: this runs in the Cloud Build cloud-sdk image, which is not
    promised to carry one. The file's shape is pinned by its own tests (deploy/vm/env/*.yaml, test_4796_vm_env.py)."""
    state = 0  # 0 outside, 1 inside services:, 2 inside backend:, 3 inside secrets:
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        key = line.strip().split(":", 1)[0]
        if indent == 0:
            state = 1 if key == "services" else 0
        elif state >= 1 and indent == 2:
            state = 2 if key == "backend" else 1
        elif state >= 2 and indent == 4:
            state = 3 if key == "secrets" else 2
        elif state == 3 and indent == 6 and key == name:
            value = line.strip().split(":", 1)[1].split("#", 1)[0].strip().strip('"').strip("'")
            return value
    return ""


def resolve_bearer_from_vm_env(run: Runner, env: str, *, env_dir: Path = VM_ENV_DIR) -> tuple[str, str]:
    """story 4796 — the Authorization value from the secret the VM's own env declaration names for `CRON_SECRET` (`services.backend.secrets`), read at its latest version, the same way the VM's
    deploy reads it. Used once the Cloud Run backend is gone (nothing to describe); same rules as above: a secret in Secret Manager only, never an empty value, never printed."""
    secret = _declared_backend_secret((env_dir / f"{env}.yaml").read_text(), "CRON_SECRET")
    if not secret:
        raise SystemExit(f"FAIL: {env}.yaml declares no secret for CRON_SECRET on the backend — the scheduler's Authorization header has no source")
    value = run(["secrets", "versions", "access", "latest", f"--secret={secret}"]).strip()
    if not value:
        raise SystemExit(f"FAIL: secret {secret}:latest is empty")
    _SECRETS.add(value)
    return value, f"{env}.yaml services.backend.secrets.CRON_SECRET -> {secret}:latest"


def _http_probe(uri: str, method: str) -> int:
    """the status of an UNAUTHENTICATED call to a job's address — 401/403 = the route exists and asks for the secret · 404/405 = this build has no such route. Nothing is sent but the request line."""
    import urllib.error
    import urllib.request

    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003 — a redirect is never followed: a 307/308 would replay the POST at another address (codex 6205); its 3xx is the answer, and the check stops on it
            return None

    request = urllib.request.Request(uri, method=method, data=b"" if method == "POST" else None)
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=10) as response:  # noqa: S310 — https address of the environment's own API (checked in main)
            return int(response.status)
    except urllib.error.HTTPError as exc:
        return int(exc.code)


Probe = Callable[[str, str], int]


def route_problems(jobs: list[DesiredJob], probe: Probe) -> list[str]:
    """story 5124 — the build an environment RUNS may be older than the repo (prod 12-03: 155161b90): a job pointed at a route that build lacks would call 404 every time (and a route that answers
    WITHOUT the secret would be an open door). Asks each job's address without any credential: only 401/403 is «exists and guarded»."""
    problems: list[str] = []
    for job in jobs:
        try:
            status = probe(job.uri, job.http_method)
        except Exception as exc:  # noqa: BLE001 — a network error is «cannot tell»: it stops the apply like any other doubt
            problems.append(f"{job.name}: 라우트를 확인할 수 없음({type(exc).__name__}) — {job.uri}")
            continue
        if status in (404, 405):
            problems.append(f"{job.name}: 지금 이 환경의 빌드에 그 라우트가 없음(HTTP {status}) — {job.http_method} {job.uri}")
        elif status not in (401, 403):
            problems.append(f"{job.name}: 인증 없이 부른 답이 401/403이 아님(HTTP {status}) — {job.http_method} {job.uri}")
    return problems


def _describe(job: DesiredJob) -> str:
    return f"{job.name} [{job.http_method} {job.uri} · {job.schedule} {job.time_zone}]"


# story 4796: the address a job may be pointed at instead of the Cloud Run status.url - the environment's own API name on the VM (env/<env>.yaml `hosts.api`)
_API_BASE_URLS = {"dev": "https://dev-api.sprintable.ai", "prod": "https://api.sprintable.ai"}


def main(argv: list[str] | None = None, *, run: Runner = _gcloud, probe: Probe = _http_probe) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--env", required=True)
    parser.add_argument("--apply", action="store_true", help="실제로 바꾼다(기본은 dry-run)")
    parser.add_argument(
        "--base-url", default="",
        help="작업 uri의 호스트를 Cloud Run status.url 대신 이 https 주소로(경로 없이) — 백엔드가 VM으로 옮겨 가는 동안(story 4796) 잡이 새 주소를 부르게. "
             "비우면 지금까지와 같다. 인증 헤더의 원천은 그대로 실물 백엔드 서비스의 CRON_SECRET.",
    )
    parser.add_argument(
        "--bearer-from-vm-env", action="store_true",
        help="story 4796: take the Authorization value from the secret the VM's env declaration names for CRON_SECRET and do not read any Cloud Run service — for the time after the Cloud Run backend is "
             "removed. Needs --base-url (the jobs must call the VM's API name).",
    )
    args = parser.parse_args(argv)
    if args.bearer_from_vm_env and not args.base_url:
        raise SystemExit("FAIL: --bearer-from-vm-env needs --base-url — without the VM's API name the jobs would have no host (the Cloud Run status.url is not read in this mode)")
    if args.base_url and args.base_url != _API_BASE_URLS.get(args.env):
        raise SystemExit(
            f"FAIL: --base-url은 이 환경({args.env})의 API 주소 {_API_BASE_URLS.get(args.env)} 하나만 받는다 — 작업 헤더에 CRON_SECRET이 실린다"
        )

    manifest = load_manifest()
    target = manifest["environments"][args.env]
    location = target["location"]
    service = target["backend_service"]
    if args.bearer_from_vm_env:
        base_url = args.base_url
        bearer, source = resolve_bearer_from_vm_env(run, args.env)
        print(f"백엔드: VM --base-url = {base_url} (Cloud Run 서비스는 읽지 않음)")
        print(f"Authorization 원천: {source}")
    else:
        spec = describe_backend(run, service=service, region=location)
        base_url = args.base_url or backend_url(spec, service=service)
        bearer, source = resolve_bearer(run, spec, service=service)
        print(f"백엔드: {service} " + (f"--base-url = {base_url} (status.url 대신)" if args.base_url else f"status.url = {base_url}"))
        print(f"Authorization 원천: {service} CRON_SECRET ({source})")

    desired = desired_jobs(manifest, args.env, bearer, base_url=base_url)
    live = json.loads(run(["scheduler", "jobs", "list", f"--location={location}", "--format=json"]))
    plan = make_plan(desired, live, args.env)

    for job in plan.create:
        print(f"CREATE {_describe(job)}")
    for job, changed in plan.update:
        print(f"UPDATE {_describe(job)} — {', '.join(changed)}")
    print(f"UNCHANGED {len(plan.unchanged)}")
    for name in plan.unmanaged:
        print(f"UNMANAGED {name} (정의에 없음 — 지우지 않고 보고만)")

    if args.env == "prod":  # no way around it (codex 6205: a skip switch let a missing route be created)
        # the dry run shows it too: the person reads the same answer before pressing --apply
        wanted = [*plan.create, *(job for job, _ in plan.update)]
        problems = route_problems(wanted, probe)
        for problem in problems:
            print(f"ROUTE {problem}", file=sys.stderr)
        if problems:
            print(f"FAIL: prod 빌드에 없거나 확인 못 한 라우트 {len(problems)}개 — 아무것도 만들지 않음(prod 목록에서 빼거나, 그 라우트가 prod에 실린 뒤 다시)", file=sys.stderr)
            return 1
        print(f"ROUTES ok: {len(wanted)}개 작업의 라우트가 이 빌드에 있고 인증을 요구함")

    if not args.apply:
        print("dry-run — 바꾼 것 없음(--apply로 적용)")
        return 0

    for job in plan.create:
        run(["scheduler", "jobs", "create", "http", job.name, f"--location={location}",
             *_job_flags(job, header_flag="--headers")])
    for job, _changed in plan.update:
        run(["scheduler", "jobs", "update", "http", job.name, f"--location={location}",
             *_job_flags(job, header_flag="--update-headers", remove_headers=plan.remove_headers.get(job.name))])

    after = json.loads(run(["scheduler", "jobs", "list", f"--location={location}", "--format=json"]))
    residual = make_plan(desired, after, args.env)
    if residual.create or residual.update:
        left = [j.name for j in residual.create] + [j.name for j, _ in residual.update]
        print(f"FAIL: 적용 뒤에도 정의와 다른 작업: {left}", file=sys.stderr)
        return 1
    print(f"OK: 정의 {len(desired)}개 = 실물 (생성 {len(plan.create)} · 수정 {len(plan.update)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
