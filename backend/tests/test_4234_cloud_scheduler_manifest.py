"""story #4234 — cron 라우트 ↔ Cloud Scheduler 정의(`infra/cloud-scheduler/jobs.json`) 대조 가드 + 적용 스크립트 단위 테스트.

결함: dev 스케줄러 작업은 손으로 만든 것이라 레포에 정의가 없었고, `workflow-sla`·`workflow-handoff-watchdog` 라우트가
생긴 뒤에도 작업이 없다는 걸 아무도 몰랐다(4228·4190 SLA 경로가 dev에서 한 번도 안 돎). 이제:
- 모든 cron 라우트(백엔드 `/api/v2/internal/cron/*` + FE `/api/cron/*`)는 정의의 `jobs`(주기) 아니면 `unscheduled`
  (일회성·수동)에 **정확히 한 번** 분류돼야 한다 — 새 라우트가 분류 없이 생기면 RED.
- 정의의 작업·분류가 가리키는 라우트는 실제로 있어야 하고, 작업의 method는 라우트와 같아야 한다.
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
MANIFEST = REPO_ROOT / "infra" / "cloud-scheduler" / "jobs.json"
FE_CRON_DIR = REPO_ROOT / "apps" / "web" / "src" / "app" / "api" / "cron"


def _load_apply_module():
    spec = importlib.util.spec_from_file_location("apply_cloud_scheduler", REPO_ROOT / "infra" / "apply_cloud_scheduler.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod  # dataclass(+postponed annotations)가 모듈을 sys.modules에서 찾는다
    spec.loader.exec_module(mod)
    return mod


BACKEND_PREFIX = "/api/v2/internal/cron/"
FE_PREFIX = "/api/cron/"


def _backend_cron_routes() -> dict[str, set[str]]:
    """백엔드 cron 라우트 **전체 경로** → HTTP method 집합(라우터를 실제로 import해 읽음)."""
    from app.routers.cron import router

    out: dict[str, set[str]] = {}
    for route in router.routes:
        path = getattr(route, "path", "")
        assert path.startswith(BACKEND_PREFIX), path
        out.setdefault(path, set()).update(route.methods or set())
    return out


def _fe_cron_routes() -> set[str]:
    """FE cron 라우트 **전체 경로**(`/api/cron/<x>`)."""
    if not FE_CRON_DIR.exists():
        return set()
    return {FE_PREFIX + p.parent.relative_to(FE_CRON_DIR).as_posix() for p in FE_CRON_DIR.rglob("route.ts")}


def guard_violations(manifest: dict, backend: dict[str, set[str]], fe: set[str]) -> list[str]:
    """가드 본체 — 위반 문장 목록(비면 통과). 테스트가 사본 정의·가짜 라우트로 뮤테이션을 고정하려고 함수로 뺐다.

    분류 키는 **전체 경로**다(까디르 4590 P3) — 이름(접미사)만 대조하면 FE `/api/cron/workflow-sla`를 새로 만들어도
    백엔드 `workflow-sla`가 이미 분류돼 있어 통과해 버렸다."""
    problems: list[str] = []
    prefix = manifest["route_prefix"]
    job_paths = {prefix + j["route"]: j for j in manifest["jobs"]}
    classified: list[str] = [prefix + j["route"] for j in manifest["jobs"]] + [u["path"] for u in manifest["unscheduled"]]
    for path in sorted({p for p in classified if classified.count(p) > 1}):
        problems.append(f"두 번 분류됨: {path}")
    names = [j["name"] for j in manifest["jobs"]]
    for name in sorted({n for n in names if names.count(n) > 1}):
        problems.append(f"작업 이름 중복: {name}")
    for path in sorted((set(backend) | fe) - set(classified)):
        problems.append(f"분류 없는 cron 라우트: {path} — jobs.json의 jobs(주기) 또는 unscheduled(일회성·수동)에 넣을 것")
    for path, job in job_paths.items():
        methods = backend.get(path)
        if methods is None:
            problems.append(f"없는 라우트를 가리키는 작업: {job['name']} → {path}")
        elif job["method"] not in methods:
            problems.append(f"method 불일치: {job['name']} {job['method']} vs 라우트 {sorted(methods)}")
        if not job.get("basis"):
            problems.append(f"근거 없는 작업: {job['name']}")
    # story 5124 — prod is NOT applied by the deploy (a person runs the apply script): a job that is neither on prod's list nor said to be dev-only (with a reason) silently never reaches prod
    # (12-03: the notification cleanup had been missing from prod for six months). Every job is on `environments.prod.jobs` or in `dev_only` with a reason — exactly once.
    prod_jobs = list(manifest.get("environments", {}).get("prod", {}).get("jobs") or [])
    dev_only = manifest.get("dev_only") or {}
    known = set(names)
    for name in sorted(known - set(prod_jobs) - set(dev_only)):
        problems.append(f"prod에 둘지 dev 전용인지 안 정한 작업: {name} — environments.prod.jobs 또는 dev_only(사유)에 넣을 것")
    for name in sorted({n for n in prod_jobs if prod_jobs.count(n) > 1}):
        problems.append(f"prod 목록에 두 번 있음: {name}")
    for name in sorted(set(prod_jobs) & set(dev_only)):
        problems.append(f"prod 목록과 dev_only에 둘 다 있음: {name}")
    for name in sorted(set(prod_jobs) - known):
        problems.append(f"prod 목록이 없는 작업을 가리킴: {name}")
    for name in sorted(set(dev_only) - known):
        problems.append(f"dev_only가 없는 작업을 가리킴: {name}")
    for name, reason in dev_only.items():
        if not isinstance(reason, str) or len(reason.strip()) < 10:
            problems.append(f"dev_only에 사유가 없음(10자 이상): {name}")
    for item in manifest["unscheduled"]:
        if item["path"] not in backend and item["path"] not in fe:
            problems.append(f"없는 라우트를 분류함: {item['path']}")
        if item.get("kind") not in ("one_off", "manual"):
            problems.append(f"알 수 없는 kind: {item['path']} {item.get('kind')!r}")
        if not item.get("basis"):
            problems.append(f"근거 없는 분류: {item['path']}")
    return problems


@pytest.fixture(scope="module")
def manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def test_every_cron_route_is_classified_exactly_once_and_jobs_match_real_routes(manifest):
    assert guard_violations(manifest, _backend_cron_routes(), _fe_cron_routes()) == []


def test_route_inventory_is_real():
    """라우트 수집이 조용히 비지 않았다 — 이 카드의 두 라우트가 실제로 잡힌다."""
    backend = _backend_cron_routes()
    assert len(backend) >= 25
    assert backend[BACKEND_PREFIX + "workflow-sla"] == {"GET"}
    assert backend[BACKEND_PREFIX + "workflow-handoff-watchdog"] == {"GET"}


def test_sla_and_handoff_watchdog_are_scheduled(manifest):
    """이 카드의 결함 자체 — 두 작업이 주기 정의에 있다."""
    scheduled = {j["route"] for j in manifest["jobs"]}
    assert {"workflow-sla", "workflow-handoff-watchdog"} <= scheduled


def test_guard_goes_red_when_a_job_is_dropped(manifest):
    """뮤테이션 — 정의에서 작업 하나를 빼면 그 라우트가 «분류 없음»으로 RED."""
    mutated = {**manifest, "jobs": [j for j in manifest["jobs"] if j["route"] != "workflow-sla"], "dev_only": {k: v for k, v in manifest["dev_only"].items() if k != "workflow-sla"}}
    assert guard_violations(mutated, _backend_cron_routes(), _fe_cron_routes()) == [
        "분류 없는 cron 라우트: /api/v2/internal/cron/workflow-sla — jobs.json의 jobs(주기) 또는 unscheduled(일회성·수동)에 넣을 것",
    ]


def test_guard_goes_red_when_a_new_route_appears_unclassified(manifest):
    """뮤테이션 — 새 cron 라우트(백엔드·FE 각각)가 분류 없이 생기면 RED."""
    backend = {**_backend_cron_routes(), BACKEND_PREFIX + "brand-new-sweep": {"GET"}}
    problems = guard_violations(manifest, backend, _fe_cron_routes() | {FE_PREFIX + "brand-new-proxy"})
    assert f"분류 없는 cron 라우트: {BACKEND_PREFIX}brand-new-sweep — jobs.json의 jobs(주기) 또는 unscheduled(일회성·수동)에 넣을 것" in problems
    assert f"분류 없는 cron 라우트: {FE_PREFIX}brand-new-proxy — jobs.json의 jobs(주기) 또는 unscheduled(일회성·수동)에 넣을 것" in problems


def test_guard_goes_red_for_a_fe_route_sharing_a_scheduled_backend_name(manifest):
    """까디르 4590 P3 뮤테이션 — 백엔드 `workflow-sla`가 주기로 분류돼 있어도, 같은 이름의 FE `/api/cron/workflow-sla`는
    별개 경로라 분류 없음으로 RED(예전 접미사 대조는 통과시켰다)."""
    problems = guard_violations(manifest, _backend_cron_routes(), _fe_cron_routes() | {FE_PREFIX + "workflow-sla"})
    assert problems == [
        f"분류 없는 cron 라우트: {FE_PREFIX}workflow-sla — jobs.json의 jobs(주기) 또는 unscheduled(일회성·수동)에 넣을 것",
    ]


def test_guard_goes_red_on_wrong_method_or_missing_route(manifest):
    jobs = [dict(j) for j in manifest["jobs"]]
    jobs[0]["method"] = "DELETE"
    jobs.append({**jobs[1], "name": "ghost", "route": "no-such-route"})
    problems = guard_violations({**manifest, "jobs": jobs}, _backend_cron_routes(), _fe_cron_routes())
    assert any(p.startswith(f"method 불일치: {jobs[0]['name']}") for p in problems), problems
    assert f"없는 라우트를 가리키는 작업: ghost → {BACKEND_PREFIX}no-such-route" in problems


# ─── 적용 스크립트(infra/apply_cloud_scheduler.py) ─────────────────────────────

_SECRET = "s3cr3t-value-4234"
_URL = "https://sprintable-backend-dev-57iommnikq-du.a.run.app"


def _live_from_desired(job) -> dict:
    r = job.retry
    return {
        "name": f"projects/p/locations/asia-northeast3/jobs/{job.name}",
        "schedule": job.schedule, "timeZone": job.time_zone, "attemptDeadline": job.attempt_deadline,
        "httpTarget": {"uri": job.uri, "httpMethod": job.http_method, "headers": dict(job.headers)},
        "retryConfig": {
            "retryCount": r["max_retry_attempts"], "minBackoffDuration": r["min_backoff"],
            "maxBackoffDuration": r["max_backoff"], "maxDoublings": r["max_doublings"],
            "maxRetryDuration": r["max_retry_duration"],
        },
    }


class _FakeGcloud:
    def __init__(self, live: list[dict], *, cron_env: dict | None = None):
        self.live = live
        self.calls: list[list[str]] = []
        self.cron_env = cron_env if cron_env is not None else {
            "name": "CRON_SECRET", "valueFrom": {"secretKeyRef": {"name": "cron-secret", "key": "latest"}},
        }

    def __call__(self, args: list[str]) -> str:
        self.calls.append(args)
        if args[:3] == ["run", "services", "describe"]:
            env = [self.cron_env] if self.cron_env else []
            return json.dumps({"spec": {"template": {"spec": {"containers": [{"env": env}]}}}, "status": {"url": _URL}})
        if args[:3] == ["secrets", "versions", "access"]:
            return _SECRET + "\n"
        if args[:3] == ["scheduler", "jobs", "list"]:
            return json.dumps(self.live)
        if args[:3] == ["scheduler", "jobs", "create"] or args[:3] == ["scheduler", "jobs", "update"]:
            return ""
        raise AssertionError(f"예상 밖 gcloud 호출: {args}")


def test_plan_is_empty_when_live_equals_the_definition(manifest):
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    plan = mod.make_plan(desired, [_live_from_desired(j) for j in desired], "dev")
    assert (plan.create, plan.update, plan.unmanaged) == ([], [], [])
    assert len(plan.unchanged) == len(manifest["jobs"])


def test_plan_creates_missing_updates_changed_and_only_reports_unmanaged(manifest):
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    live = [_live_from_desired(j) for j in desired if j.name != "workflow-sla-dev"]
    live[0]["schedule"] = "0 0 * * *"
    live.append({**_live_from_desired(desired[1]), "name": "projects/p/locations/l/jobs/hand-made-dev"})
    live.append({**_live_from_desired(desired[1]), "name": "projects/p/locations/l/jobs/storage-usage-warn"})  # 다른 env
    plan = mod.make_plan(desired, live, "dev")
    assert [j.name for j in plan.create] == ["workflow-sla-dev"]
    assert [(j.name, changed) for j, changed in plan.update] == [(desired[0].name, ["schedule"])]
    assert plan.unmanaged == ["hand-made-dev"]


def test_bearer_comes_only_from_the_backend_secret_key_ref():
    mod = _load_apply_module()
    def _resolve(fake):
        return mod.resolve_bearer(fake, mod.describe_backend(fake, service="s", region="r"), service="s")

    assert _resolve(_FakeGcloud([])) == (_SECRET, "secretKeyRef cron-secret:latest")
    with pytest.raises(SystemExit, match="secretKeyRef가 아님"):
        _resolve(_FakeGcloud([], cron_env={"name": "CRON_SECRET", "value": "plain"}))
    with pytest.raises(SystemExit, match="CRON_SECRET이 없음"):
        _resolve(_FakeGcloud([], cron_env={}))


def test_job_uri_host_comes_from_the_backend_status_url(manifest):
    """호스트는 정의 파일에 없다 — 실물 서비스 `status.url` + route_prefix + route."""
    mod = _load_apply_module()
    assert "backend_base_url" not in manifest["environments"]["dev"]
    job = next(j for j in mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL + "/") if j.name == "workflow-sla-dev")
    assert job.uri == f"{_URL}/api/v2/internal/cron/workflow-sla"


def test_no_path_builds_a_job_without_authorization(manifest):
    mod = _load_apply_module()
    with pytest.raises(ValueError):
        mod.desired_jobs(manifest, "dev", "", base_url=_URL)
    assert all(j.headers["Authorization"] == f"Bearer {_SECRET}" for j in mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL))


def test_dry_run_changes_nothing_and_never_prints_the_secret(manifest, capsys):
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    fake = _FakeGcloud([_live_from_desired(j) for j in desired if j.name != "workflow-sla-dev"])
    assert mod.main(["--env", "dev"], run=fake) == 0
    out = capsys.readouterr().out
    assert "CREATE workflow-sla-dev" in out and "dry-run" in out
    assert _SECRET not in out
    assert not [c for c in fake.calls if c[:3] in (["scheduler", "jobs", "create"], ["scheduler", "jobs", "update"])]


def test_apply_fails_when_live_still_differs_afterwards(manifest, capsys):
    """적용 뒤 다시 읽어 정의와 다르면 0이 아닌 코드(빌드 실패) — 가짜 gcloud가 create를 받아도 실물에 반영하지 않는 경우."""
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    fake = _FakeGcloud([_live_from_desired(j) for j in desired if j.name != "workflow-sla-dev"])
    assert mod.main(["--env", "dev", "--apply"], run=fake) == 1
    creates = [c for c in fake.calls if c[:3] == ["scheduler", "jobs", "create"]]
    assert [c[4] for c in creates] == ["workflow-sla-dev"]
    assert _SECRET not in capsys.readouterr().out


def _failing_subprocess_run(fake: _FakeGcloud):
    """`subprocess.run` 대역 — create에서 실패하고, 그 stderr에도 시크릿이 섞여 나오는 최악의 경우."""
    import subprocess as _sp

    def _run(cmd, check=False, capture_output=False, text=False, **_kw):
        args = list(cmd[1:])
        if args[:3] == ["scheduler", "jobs", "create"]:
            raise _sp.CalledProcessError(1, cmd, output="", stderr=f"ERROR: bad header Authorization=Bearer {_SECRET}")
        return _sp.CompletedProcess(cmd, 0, stdout=fake(args), stderr="")

    return _run


def _run_apply_through_real_gcloud_wrapper(mod, manifest, monkeypatch):
    import traceback

    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    fake = _FakeGcloud([_live_from_desired(j) for j in desired if j.name != "workflow-sla-dev"])
    monkeypatch.setattr(mod.subprocess, "run", _failing_subprocess_run(fake))
    with pytest.raises(mod.GcloudError) as info:
        mod.main(["--env", "dev", "--apply"], run=mod._gcloud)
    return "".join(traceback.format_exception(info.value)), str(info.value)


def test_a_failed_apply_never_leaks_the_secret(manifest, monkeypatch, capsys):
    """PO 4590 CHANGES① — `--apply` 중 gcloud가 실패해도 예외 문자열·트레이스백·stdout·stderr 어디에도 시크릿 0.
    (`CalledProcessError`를 그대로 올리면 argv 전체 `--headers=Authorization=Bearer <값>`이 빌드 로그에 찍힌다.)"""
    mod = _load_apply_module()
    trace, message = _run_apply_through_real_gcloud_wrapper(mod, manifest, monkeypatch)
    out = capsys.readouterr()
    assert "gcloud 실패" in message and "workflow-sla-dev" in message and "Bearer ***" in message
    for text in (trace, message, out.out, out.err):
        assert _SECRET not in text


def test_leak_guard_goes_red_without_masking(manifest, monkeypatch, capsys):
    """뮤테이션 — 가리기(`_mask`)를 빼면 시크릿이 예외에 그대로 실린다(위 테스트가 실제로 가르는지)."""
    mod = _load_apply_module()
    monkeypatch.setattr(mod, "_mask", lambda text: text)
    trace, message = _run_apply_through_real_gcloud_wrapper(mod, manifest, monkeypatch)
    capsys.readouterr()
    assert _SECRET in message and _SECRET in trace


class _StatefulGcloud(_FakeGcloud):
    """create/update 플래그를 실물 목록에 실제로 반영하는 가짜 — 적용 뒤 재조회 차이 0까지 잴 수 있게."""

    def __call__(self, args: list[str]) -> str:
        if args[:3] in (["scheduler", "jobs", "create"], ["scheduler", "jobs", "update"]):
            self.calls.append(args)
            self._write(args[3 + 1], args[5:], create=args[2] == "create")
            return ""
        return super().__call__(args)

    def _write(self, name: str, flags: list[str], *, create: bool) -> None:
        opts = dict(f[2:].split("=", 1) for f in flags)
        job = next((j for j in self.live if j["name"].rsplit("/", 1)[-1] == name), None)
        if job is None or create:
            job = {"name": f"projects/p/locations/asia-northeast3/jobs/{name}", "httpTarget": {"headers": {}}, "retryConfig": {}}
            self.live.append(job)
        target, retry = job["httpTarget"], job["retryConfig"]
        headers = target.setdefault("headers", {})
        if create:
            headers.clear()
        for key in ("headers", "update-headers"):
            if key in opts:
                headers.update(dict(kv.split("=", 1) for kv in opts[key].split(",")))
        for name_ in opts.get("remove-headers", "").split(",") if opts.get("remove-headers") else []:
            headers.pop(name_, None)
        job.update(schedule=opts["schedule"], timeZone=opts["time-zone"], attemptDeadline=opts["attempt-deadline"])
        target.update(uri=opts["uri"], httpMethod=opts["http-method"])
        retry.update(retryCount=int(opts["max-retry-attempts"]), minBackoffDuration=opts["min-backoff"],
                     maxBackoffDuration=opts["max-backoff"], maxDoublings=int(opts["max-doublings"]),
                     maxRetryDuration=opts["max-retry-duration"])


def test_empty_or_missing_authorization_on_a_live_job_is_a_difference(manifest):
    """까디르 4590 P2 — 실물 Authorization이 빈 값이거나 없으면 «같음»이 아니라 차이(인증 없는 작업을 UNCHANGED로 두지 않는다)."""
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    live = [_live_from_desired(j) for j in desired]
    live[0]["httpTarget"]["headers"]["Authorization"] = ""
    del live[1]["httpTarget"]["headers"]["Authorization"]
    plan = mod.make_plan(desired, live, "dev")
    assert [(j.name, changed) for j, changed in plan.update] == [
        (desired[0].name, ["headers.Authorization"]), (desired[1].name, ["headers.Authorization"]),
    ]


def test_apply_removes_live_only_headers_and_converges(manifest, capsys):
    """까디르 4590 P2 — 실물에만 있는 헤더는 `--remove-headers`로 지운다(안 지우면 적용 뒤 재조회에서 또 차이 → 매 배포
    exit 1). 적용 뒤 재조회 차이 0 · exit 0 — 빈 Authorization·누락 작업도 한 번에 수렴."""
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    live = [_live_from_desired(j) for j in desired if j.name != "workflow-sla-dev"]
    live[0]["httpTarget"]["headers"]["X-Legacy"] = "1"
    live[1]["httpTarget"]["headers"]["Authorization"] = ""
    fake = _StatefulGcloud(live)
    assert mod.main(["--env", "dev", "--apply"], run=fake) == 0
    updates = {c[4]: c for c in fake.calls if c[:3] == ["scheduler", "jobs", "update"]}
    assert "--remove-headers=X-Legacy" in updates[desired[0].name]
    assert not any(a.startswith("--remove-headers") for a in updates[desired[1].name])
    residual = mod.make_plan(desired, fake.live, "dev")
    assert (residual.create, residual.update) == ([], [])
    assert _SECRET not in capsys.readouterr().out



def test_base_url_override_points_every_job_at_the_given_address_and_default_is_unchanged(manifest, capsys):
    """story 4796: while the backend moves to the VM the jobs must call the new address, not the Cloud Run status.url"""
    mod = _load_apply_module()
    new = "https://dev-api.sprintable.ai"
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=new)
    fake = _FakeGcloud([_live_from_desired(j) for j in mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)])
    assert mod.main(["--env", "dev", "--base-url", new], run=fake) == 0
    out = capsys.readouterr().out
    assert f"--base-url = {new}" in out and all(j.uri.startswith(new + "/") for j in desired)
    assert "UPDATE" in out, "live jobs still point at the old address, so the plan changes every one of them"
    assert _SECRET not in out
    fake2 = _FakeGcloud([_live_from_desired(j) for j in mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)])
    assert mod.main(["--env", "dev"], run=fake2) == 0
    assert "UPDATE" not in capsys.readouterr().out, "without the flag nothing changed"


@pytest.mark.parametrize("bad", ["http://dev-api.sprintable.ai", "https://dev-api.sprintable.ai/", "https://dev-api.sprintable.ai/api", "https://dev-api.sprintable.ai:8443",
                                 "https://u:p@dev-api.sprintable.ai", "dev-api.sprintable.ai", "https://", "https://-x.example", "https://dev-api.sprintable.ai\nrespond",
                                 "https://api.sprintable.ai", "https://evil.example", "https://dev-api.sprintable.ai.evil.example", "https://sprintable-backend-dev-1.asia-northeast3.run.app"])
def test_base_url_override_refuses_anything_but_an_https_host(manifest, bad):
    mod = _load_apply_module()
    fake = _FakeGcloud([])
    with pytest.raises(SystemExit):
        mod.main(["--env", "dev", "--base-url", bad], run=fake)
    assert not fake.calls, "refused before any gcloud call"


def test_base_url_is_bound_to_the_environment_and_equals_the_declared_api_name(manifest):
    """the job header carries CRON_SECRET: only the environment's own API name, the one deploy/vm/env/<env>.yaml declares"""
    import yaml
    mod = _load_apply_module()
    root = Path(__file__).resolve().parents[2]
    for env_name in ("dev", "prod"):
        declared = yaml.safe_load((root / f"deploy/vm/env/{env_name}.yaml").read_text())["hosts"]["api"]
        assert mod._API_BASE_URLS[env_name] == f"https://{declared}"
    fake = _FakeGcloud([])
    with pytest.raises(SystemExit):
        mod.main(["--env", "dev", "--base-url", mod._API_BASE_URLS["prod"]], run=fake)
    assert not fake.calls


# ── story 4796: the Cloud Run backend is gone, the Authorization value comes from the VM's declaration ────────────────────────────────────────

def test_vm_bearer_mode_reads_no_cloud_run_service_and_uses_the_secret_the_vm_declaration_names(manifest, capsys):
    mod = _load_apply_module()
    new = "https://dev-api.sprintable.ai"
    fake = _FakeGcloud([_live_from_desired(j) for j in mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)])
    mod.main(["--env", "dev", "--base-url", new, "--bearer-from-vm-env", "--apply"], run=fake)  # the fake never changes its live list, so the closing re-read reports a difference: only the calls are asserted
    out = capsys.readouterr().out
    assert not [c for c in fake.calls if c[:2] == ["run", "services"]], "no Cloud Run service is described"
    assert ["secrets", "versions", "access", "latest", "--secret=cron-secret"] in fake.calls
    assert "Cloud Run 서비스는 읽지 않음" in out and "services.backend.secrets.CRON_SECRET -> cron-secret:latest" in out and _SECRET not in out
    assert [c for c in fake.calls if c[:3] == ["scheduler", "jobs", "update"]], "live jobs still point at the old address, so they are updated to the VM's name"
    for call in fake.calls:
        if call[:3] == ["scheduler", "jobs", "update"]:
            assert any(a.startswith("--uri=" + new + "/") for a in call)


def test_vm_bearer_mode_needs_the_vm_address_and_the_default_mode_still_describes_the_cloud_run_service(manifest):
    mod = _load_apply_module()
    fake = _FakeGcloud([])
    with pytest.raises(SystemExit):
        mod.main(["--env", "dev", "--bearer-from-vm-env"], run=fake)
    assert not fake.calls, "refused before any call: without the VM's name the jobs would have no host"
    default = _FakeGcloud([])
    mod.main(["--env", "dev"], run=default)
    assert ["run", "services", "describe", "sprintable-backend-dev", "--region=asia-northeast3", "--format=json"] in default.calls


def test_vm_bearer_mode_fails_without_a_declared_secret_or_with_an_empty_one(tmp_path):
    mod = _load_apply_module()
    (tmp_path / "dev.yaml").write_text("services:\n  backend:\n    secrets:\n      OTHER: x\n  frontend:\n    secrets:\n      CRON_SECRET: wrong-section\n")
    with pytest.raises(SystemExit, match="declares no secret for CRON_SECRET"):
        mod.resolve_bearer_from_vm_env(lambda a: _SECRET, "dev", env_dir=tmp_path)
    (tmp_path / "dev.yaml").write_text("services:\n  backend:\n    secrets:\n      CRON_SECRET: cron-secret\n")
    with pytest.raises(SystemExit, match="is empty"):
        mod.resolve_bearer_from_vm_env(lambda a: "  \n", "dev", env_dir=tmp_path)
    value, source = mod.resolve_bearer_from_vm_env(lambda a: _SECRET + "\n", "dev", env_dir=tmp_path)
    assert value == _SECRET and "cron-secret:latest" in source and _SECRET not in source


def test_the_dependency_free_reader_agrees_with_a_yaml_parser_on_the_real_declarations_and_on_awkward_text():
    import yaml
    mod = _load_apply_module()
    root = Path(__file__).resolve().parents[2]
    for env_name in ("dev", "prod"):
        text = (root / f"deploy/vm/env/{env_name}.yaml").read_text()
        assert mod._declared_backend_secret(text, "CRON_SECRET") == yaml.safe_load(text)["services"]["backend"]["secrets"]["CRON_SECRET"] != ""
    awkward = ("# top\nother:\n  backend:\n    secrets:\n      CRON_SECRET: another-section\nservices:\n  # c\n  frontend:\n    secrets:\n      CRON_SECRET: fe\n  backend:\n    live_plain: {}\n    secrets:  # env -> id\n"
               "      A: a\n\n      CRON_SECRET: \"quoted-id\"  # why\n    computed:\n      CRON_SECRET: not-here\n")
    assert mod._declared_backend_secret(awkward, "CRON_SECRET") == "quoted-id"
    assert mod._declared_backend_secret("services:\n  backend:\n    computed:\n      CRON_SECRET: x\n", "CRON_SECRET") == ""


# ─────────────────────────────────────────────────────────────────────────────
# story 5124 — prod's job list: every job is on prod or dev-only (with a reason) · prod's apply asks the build first
# ─────────────────────────────────────────────────────────────────────────────

def test_every_job_is_on_prod_or_dev_only_with_a_reason(manifest):
    problems = [p for p in guard_violations(manifest, _backend_cron_routes(), _fe_cron_routes()) if "dev_only" in p or "prod" in p]
    assert problems == []
    names = {j["name"] for j in manifest["jobs"]}
    prod = set(manifest["environments"]["prod"]["jobs"])
    assert prod | set(manifest["dev_only"]) == names and not (prod & set(manifest["dev_only"]))


def test_the_notification_cleanup_and_the_promises_are_on_prod(manifest):
    """5124: the six-month miss (expire-stale-events) and the two that keep a promise to people (account-purge · clock-edit-scrub) must not drift off prod's list"""
    prod = set(manifest["environments"]["prod"]["jobs"])
    assert {"expire-stale-events", "account-purge", "clock-edit-scrub", "agent-run-timeout-sweep", "changes-purge"} <= prod


def test_guard_goes_red_for_a_job_that_is_neither_on_prod_nor_dev_only(manifest):
    mutated = {**manifest, "dev_only": {k: v for k, v in manifest["dev_only"].items() if k != "unattached-snapshot"}}
    problems = guard_violations(mutated, _backend_cron_routes(), _fe_cron_routes())
    assert problems == ["prod에 둘지 dev 전용인지 안 정한 작업: unattached-snapshot — environments.prod.jobs 또는 dev_only(사유)에 넣을 것"]


def test_guard_goes_red_for_both_lists_unknown_names_and_a_missing_reason(manifest):
    both = {**manifest, "environments": {**manifest["environments"], "prod": {**manifest["environments"]["prod"], "jobs": [*manifest["environments"]["prod"]["jobs"], "unattached-snapshot"]}}}
    assert "prod 목록과 dev_only에 둘 다 있음: unattached-snapshot" in guard_violations(both, _backend_cron_routes(), _fe_cron_routes())
    ghost = {**manifest, "dev_only": {**manifest["dev_only"], "no-such-job": "그런 작업은 없음(시험용 사유)"}}
    assert "dev_only가 없는 작업을 가리킴: no-such-job" in guard_violations(ghost, _backend_cron_routes(), _fe_cron_routes())
    unknown_prod = {**manifest, "environments": {**manifest["environments"], "prod": {**manifest["environments"]["prod"], "jobs": [*manifest["environments"]["prod"]["jobs"], "no-such-job"]}}}
    assert "prod 목록이 없는 작업을 가리킴: no-such-job" in guard_violations(unknown_prod, _backend_cron_routes(), _fe_cron_routes())
    twice = {**manifest, "environments": {**manifest["environments"], "prod": {**manifest["environments"]["prod"], "jobs": [*manifest["environments"]["prod"]["jobs"], manifest["environments"]["prod"]["jobs"][0]]}}}
    assert f"prod 목록에 두 번 있음: {manifest['environments']['prod']['jobs'][0]}" in guard_violations(twice, _backend_cron_routes(), _fe_cron_routes())
    no_reason = {**manifest, "dev_only": {**manifest["dev_only"], "unattached-snapshot": " "}}
    assert "dev_only에 사유가 없음(10자 이상): unattached-snapshot" in guard_violations(no_reason, _backend_cron_routes(), _fe_cron_routes())


def _statements_before_verify(source: str) -> list[str] | None:
    """the statements of a handler's body that come BEFORE the one that calls `verify_cron(request)` (the docstring aside); None when it never calls it at the top level of the body"""
    import ast
    import textwrap

    fn = ast.parse(textwrap.dedent(source)).body[0]
    body = list(fn.body)
    if body and isinstance(body[0], ast.Expr) and isinstance(getattr(body[0], "value", None), ast.Constant) and isinstance(body[0].value.value, str):
        body = body[1:]
    before: list[str] = []
    for stmt in body:
        calls_verify = any(isinstance(n, ast.Call) and getattr(n.func, "id", None) == "verify_cron" for n in ast.walk(stmt))
        if calls_verify:
            return before
        before.append(ast.unparse(stmt))
    return None


def test_every_cron_handler_checks_the_secret_before_it_does_anything_else():
    """prod's apply asks each job's route WITHOUT a credential (a 401 means «exists»): that is only safe while no handler does ANY work before `verify_cron` — no await, no call, no assignment
    (codex 6205: an `await`-only check let a synchronous write before the check pass) — the first statement of every handler's body is the check. Pinned for every route."""
    import inspect

    from app.routers.cron import router

    bad = {}
    for route in router.routes:
        before = _statements_before_verify(inspect.getsource(route.endpoint))
        if before != []:
            bad[route.path] = before
    assert bad == {}, f"handlers that do something before checking the cron secret (or never check it): {bad}"


def test_the_handler_check_sees_a_write_before_the_check_and_a_missing_check():
    ok = "async def h(request):\n    \"\"\"doc\"\"\"\n    verify_cron(request)\n    await work()\n"
    sync_write = "async def h(request, db):\n    db.execute('DELETE FROM t')\n    verify_cron(request)\n"
    awaited = "async def h(request):\n    await work()\n    verify_cron(request)\n"
    never = "async def h(request):\n    await work()\n"
    assert _statements_before_verify(ok) == []
    assert _statements_before_verify(sync_write) == ["db.execute('DELETE FROM t')"]
    assert _statements_before_verify(awaited) == ["await work()"]
    assert _statements_before_verify(never) is None


def test_the_route_probe_never_follows_a_redirect():
    """a 307/308 on a prod route would replay the POST at another address: the probe returns the 3xx itself (and the check then stops on it — only 401/403 passes)"""
    import http.server
    import threading

    mod = _load_apply_module()
    hits: list[str] = []

    class _H(http.server.BaseHTTPRequestHandler):
        def _do(self):
            hits.append(f"{self.command} {self.path}")
            if self.path == "/start":
                self.send_response(307)
                self.send_header("Location", "/after")
                self.end_headers()
            else:
                self.send_response(200)
                self.end_headers()

        do_GET = do_POST = _do

        def log_message(self, *a):  # noqa: ANN002
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), _H)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        assert mod._http_probe(f"http://127.0.0.1:{port}/start", "POST") == 307
        assert hits == ["POST /start"], hits
    finally:
        server.shutdown()
        server.server_close()


def _prod_run(manifest, mod, probe, *extra, live=None):
    desired = mod.desired_jobs(manifest, "prod", _SECRET, base_url=_URL)
    fake = _FakeGcloud(live if live is not None else [_live_from_desired(j) for j in desired if j.name != "account-purge-prod"])
    seen: list[tuple[str, str]] = []

    def _probe(uri, method):
        seen.append((uri, method))
        return probe(uri, method)

    return fake, seen, _probe


def test_prod_dry_run_asks_the_build_for_each_job_to_create_and_goes_on_when_it_answers_401(manifest, capsys):
    mod = _load_apply_module()
    fake, seen, probe = _prod_run(manifest, mod, lambda uri, method: 401)
    code = mod.main(["--env", "prod"], run=fake, probe=probe)  # the dry run asks too: the person reads the same answer before pressing --apply
    out = capsys.readouterr().out
    assert code == 0 and "ROUTES ok: 1개" in out and "CREATE account-purge-prod" in out
    assert [u for u, _ in seen] == [f"{_URL}/api/v2/internal/cron/account-purge"] and seen[0][1] == "POST", "only the job to create is asked — not the 14 that are there"
    assert not [c for c in fake.calls if c[:3] in (["scheduler", "jobs", "create"], ["scheduler", "jobs", "update"])]


def test_prod_apply_stops_before_creating_anything_when_the_build_lacks_a_route(manifest, capsys):
    mod = _load_apply_module()
    fake, seen, probe = _prod_run(manifest, mod, lambda uri, method: 404)
    code = mod.main(["--env", "prod", "--apply"], run=fake, probe=probe)
    captured = capsys.readouterr()
    assert code == 1 and "account-purge-prod" in captured.err and "빌드에 그 라우트가 없음(HTTP 404)" in captured.err
    assert not [c for c in fake.calls if c[:3] in (["scheduler", "jobs", "create"], ["scheduler", "jobs", "update"])], "nothing was created"


def test_prod_apply_refuses_a_route_that_answers_without_the_secret_or_cannot_be_asked(manifest, capsys):
    mod = _load_apply_module()
    fake, _, probe = _prod_run(manifest, mod, lambda uri, method: 200)
    assert mod.main(["--env", "prod"], run=fake, probe=probe) == 1
    assert "401/403이 아님(HTTP 200)" in capsys.readouterr().err

    def _boom(uri, method):
        raise OSError("network down")

    fake2, _, probe2 = _prod_run(manifest, mod, _boom)
    assert mod.main(["--env", "prod"], run=fake2, probe=probe2) == 1
    assert "라우트를 확인할 수 없음(OSError)" in capsys.readouterr().err


def test_the_route_check_is_for_prod_only_and_has_no_way_around_it(manifest, capsys):
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "dev", _SECRET, base_url=_URL)
    fake_dev = _FakeGcloud([_live_from_desired(j) for j in desired if j.name != "workflow-sla-dev"])
    calls: list = []
    assert mod.main(["--env", "dev"], run=fake_dev, probe=lambda u, m: calls.append(u) or 404) == 0
    assert calls == [], "dev (every deploy) never asks"
    fake, _, probe = _prod_run(manifest, mod, lambda uri, method: 404)
    with pytest.raises(SystemExit):  # no `--skip-route-check`: a missing route is never created (codex 6205)
        mod.main(["--env", "prod", "--skip-route-check", "--apply"], run=fake, probe=probe)
    assert not [c for c in fake.calls if c[:3] == ["scheduler", "jobs", "create"]]


def test_prod_apply_asks_for_a_job_to_UPDATE_too_not_only_for_a_new_one(manifest, capsys):
    mod = _load_apply_module()
    desired = mod.desired_jobs(manifest, "prod", _SECRET, base_url=_URL)
    live = [_live_from_desired(j) for j in desired]
    next(x for x in live if x["name"].endswith("/hitl-timeouts-prod"))["schedule"] = "0 0 * * *"  # the job is there, its schedule differs → an UPDATE
    fake = _FakeGcloud(live)
    asked: list[str] = []
    code = mod.main(["--env", "prod"], run=fake, probe=lambda uri, method: asked.append(uri) or 404)
    err = capsys.readouterr().err
    assert code == 1 and "hitl-timeouts-prod" in err and asked == [f"{_URL}/api/v2/internal/cron/hitl-timeouts"]
