"""story #4825 — the embedded-only switch must never reach a hosted deployment, pinned three ways (no DB needed):
① NO file in the repository outside a short allow-list (the code that reads the two variables, the VM renderer that forbids them, these tests) names
  `SPRINTABLE_EMBEDDED` or `LOCAL_BOOTSTRAP_SECRET` — every deployment file is covered without a list of them to maintain (Cloud Run build, VM build,
  `backend/scripts/deploy_*.sh`, Dockerfiles, workflows, compose, env yaml …); ② `settings.is_embedded` is True only for switch on + a 32+ char secret
  + not Cloud Run; ③ the startup guard refuses a half-configured or Cloud Run process, and passes a clean hosted one.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
NAMES = ("SPRINTABLE_EMBEDDED", "LOCAL_BOOTSTRAP_SECRET")


#: the ONLY files that may name either variable: the code that reads them, the VM renderer that forbids them, and these tests. A deployment
#: file anywhere in the repository (Cloud Run build, VM build, `backend/scripts/deploy_*.sh`, Dockerfiles, workflows, compose, env yaml …) that
#: names one fails here — no list of "hosted deploy files" to keep up to date, so a new deploy path cannot slip past the scan.
ALLOWED = {
    "backend/app/core/config.py",
    "backend/app/main.py",
    "backend/app/routers/local_auth.py",
    "backend/tests/test_4796_vm_env.py",
    "backend/tests/test_4825_local_bootstrap_not_hosted.py",
    "backend/tests/test_4825_local_bootstrap_realdb.py",
    "backend/tests/test_5023a_first_owner_realdb.py",  # story 5023: a test that switches the embedded install on to try the server's first-owner rule
    "backend/tests/test_5023d_owner_reset_realdb.py",  # story 5023 (d): a test that switches the embedded install on (the same way) to try the owner's password-reset link, which exists only on a server host
    "deploy/vm/bin/render_env.py",
    # story 5171: the test of the web build's worker count — it sets/clears the embedded build switch to show the count is added beside the embedded setting and that nothing is added when it is empty
    "apps/web/next.config.build-cpus.test.ts",
    # story 4824's web side: SOURCE code (and its test) that reads the switch the app sets for its own server — not a deployment file; a hosted
    # web deployment never sets it and keeps the build-time rewrite
    "apps/web/src/lib/embedded-api-origin.ts",
    "apps/web/src/lib/embedded-api-origin.test.ts",
    "apps/web/src/proxy.test.ts",
    # story 4824's web entrance (the app's own web server): the plain-CommonJS guard that is installed only when the switch is set (it is not a deployment file — the
    # switch is set by the desktop app for its own server), the two build-time readers of `SPRINTABLE_EMBEDDED_BUILD` (the embedded flavour of the web build; a hosted
    # build never sets it) and `turbo.json`, which only DECLARES that build variable to turbo's strict env mode (declaring is not setting) — and their tests
    "apps/web/embedded-host-guard.cjs",
    "apps/web/embedded-host-guard.test.ts",
    # story 4844: the relay of `/api/v2/*` at the same door (installed only when the switch is set, inside the guard), and its test
    "apps/web/embedded-api-relay.cjs",
    "apps/web/embedded-api-relay.test.ts",
    # story 5152 (W2): the ownership-proof responder at the same door (installed only when the switch is set, first of the three) and its test
    "apps/web/embedded-owner-proof.cjs",
    "apps/web/embedded-owner-proof.test.ts",
    # story 5172: the storage route (left out of the proxy, so it runs the same Host refusal itself) — a test that must SET the switch to show a foreign Host refused on an embedded server and let through on a hosted one (the route names nothing: it calls `embeddedHostRefusal`)
    "apps/web/src/app/api/storage/local/[...path]/route.embedded-host.5172.test.ts",
    # story 5171: the pin test of the web image's door files (the Dockerfile itself names nothing) — it sets the switch to show the guard and the relay install nothing without it
    "apps/web/dockerfile-door-files.5171.test.ts",
    "apps/web/next.config.ts",
    "apps/web/next.config.embedded.test.ts",
    "turbo.json",
    # story 4829: tests that must SET the switch to show a page in local mode and in hosted mode (the pages themselves ask `isEmbeddedServer()` and name nothing)
    "apps/web/src/app/(authenticated)/desktop/page.4829.test.tsx",
    "apps/web/src/app/(authenticated)/desktop/page.4889.test.tsx",  # story 4889: the «이 컴퓨터» page shape in local and in hosted mode (same reason)
    "apps/web/src/app/(authenticated)/desktop/pair/page.4829.test.tsx",
    # story 5185: the layout spec that draws the REAL /desktop and /desktop/remote-on pages as the app's own server draws them — it must SET the switch in the browser bundle's process.env (the pages ask `isEmbeddedServer()` and name nothing); a test file, never a deployment file
    "apps/web/e2e/own-server-remote-switch.5185.layout.spec.ts",
    # story 5024 (F1): tests that must SET the switch to show how a page and `serverHostMode` tell a server host from the desktop app's own server and from a hosted deployment (the code itself asks `isEmbeddedServer()` and names nothing)
    "apps/web/src/lib/server-host-mode.test.ts",
    "apps/web/src/app/onboarding/page.5024.f1.test.tsx",
}
_SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", ".next", "dist", "build", ".pytest_cache", ".mypy_cache"}


def _repo_files() -> list[Path]:
    import subprocess

    try:
        out = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z"], capture_output=True, check=True).stdout
        names = [n for n in out.decode("utf-8", errors="replace").split("\0") if n]
        files = [ROOT / n for n in names]
    except Exception:  # no git (a source export): walk the tree
        files = []
        for dirpath, dirnames, filenames in os.walk(ROOT):
            dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
            files += [Path(dirpath) / f for f in filenames]
    return [f for f in files if f.is_file()]


def _code(text: str) -> str:
    return re.sub(r"(?m)#.*$", "", text)


def _namers(files: list[Path]) -> set[str]:
    found: set[str] = set()
    for p in files:
        try:
            if p.stat().st_size > 2_000_000:
                continue
            raw = p.read_bytes()
        except OSError:
            continue
        if b"\0" in raw[:4096]:  # binary
            continue
        if any(n.encode() in raw for n in NAMES):
            found.add(str(p.relative_to(ROOT)))
    return found


def test_no_file_outside_the_allowed_ones_names_either_variable() -> None:
    files = _repo_files()
    assert len(files) > 500, len(files)  # the scan really covers the repository
    for must in ("cloudbuild.yaml", "cloudbuild-vm.yaml", "backend/scripts/deploy_realtime_gce.sh"):  # the deploy truths are in the scan
        assert (ROOT / must) in set(files), must
    assert _namers(files) - ALLOWED == set()


def test_the_allowed_files_are_the_ones_that_really_name_them() -> None:
    """keeps the allow-list honest: a name in it that nothing uses any more is dropped from it"""
    assert _namers(_repo_files()) == ALLOWED


def test_the_walk_would_catch_a_planted_name(tmp_path: Path) -> None:
    """positive control: the scan used above does find the names when they are there"""
    planted = tmp_path / "x.yaml"
    planted.write_text("env:\n  SPRINTABLE_EMBEDDED: '1'\n")
    assert any(n in _code(planted.read_text()) for n in NAMES)
    commented = tmp_path / "y.yaml"
    commented.write_text("# SPRINTABLE_EMBEDDED is never set here\nenv: {}\n")
    assert not any(n in _code(commented.read_text()) for n in NAMES)


def test_the_vm_renderer_refuses_both_names() -> None:
    import importlib.util

    spec = importlib.util.spec_from_file_location("render_env_4825", ROOT / "deploy" / "vm" / "bin" / "render_env.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    assert set(NAMES) <= set(mod.FORBIDDEN_NAMES)


@pytest.mark.parametrize(
    "env, secret, expected",
    [
        ({}, "", False),
        ({}, "s" * 40, False),  # a secret without the switch
        ({"SPRINTABLE_EMBEDDED": "1"}, "", False),
        ({"SPRINTABLE_EMBEDDED": "1"}, "s" * 31, False),  # too short
        ({"SPRINTABLE_EMBEDDED": "0"}, "s" * 40, False),
        ({"SPRINTABLE_EMBEDDED": "1"}, "s" * 32, True),
        ({"SPRINTABLE_EMBEDDED": "true"}, "s" * 40, False),  # only "1": the web server reads exactly that, so no looser spelling may switch the backend on
        ({"SPRINTABLE_EMBEDDED": "yes"}, "s" * 40, False),
        ({"SPRINTABLE_EMBEDDED": " 1 "}, "s" * 40, True),  # surrounding blanks are trimmed on both sides
        ({"SPRINTABLE_EMBEDDED": "1", "K_SERVICE": "backend-prod"}, "s" * 40, False),  # Cloud Run always wins
    ],
)
def test_is_embedded_truth_table(monkeypatch, env, secret, expected) -> None:
    from app.core.config import settings

    for k in ("SPRINTABLE_EMBEDDED", "K_SERVICE"):
        monkeypatch.delenv(k, raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(settings, "local_bootstrap_secret", secret)
    assert settings.is_embedded is expected


@pytest.mark.parametrize(
    "env, secret, refuses",
    [
        ({}, "", False),  # a clean hosted process starts
        ({}, "s" * 40, True),  # a leftover secret without the switch
        ({"SPRINTABLE_EMBEDDED": "1"}, "", True),
        ({"SPRINTABLE_EMBEDDED": "1"}, "s" * 31, True),
        ({"SPRINTABLE_EMBEDDED": "1", "K_SERVICE": "backend-prod"}, "s" * 40, True),
        ({"SPRINTABLE_EMBEDDED": "true"}, "s" * 40, True),  # a looser spelling with a secret set is a half-configured install: refuse to start
        ({"SPRINTABLE_EMBEDDED": "1"}, "s" * 32, False),  # a proper embedded install starts
    ],
)
def test_startup_guard(monkeypatch, env, secret, refuses) -> None:
    from app.core.config import settings
    from app.routers.local_auth import assert_local_bootstrap_config

    for k in ("SPRINTABLE_EMBEDDED", "K_SERVICE"):
        monkeypatch.delenv(k, raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(settings, "local_bootstrap_secret", secret)
    if refuses:
        with pytest.raises(RuntimeError) as e:
            assert_local_bootstrap_config()
        assert secret not in str(e.value) or secret == ""  # the message never carries the value
    else:
        assert_local_bootstrap_config()


def test_main_wires_both_the_route_registration_and_the_host_guard() -> None:
    """the real app calls both (each is a no-op unless the install is embedded); a removed call would silently drop the guard"""
    src = (ROOT / "backend" / "app" / "main.py").read_text(encoding="utf-8")
    assert "_local_auth.register_local_auth_routes(app)" in src
    assert "_local_auth.apply_embedded_host_guard(app)" in src
