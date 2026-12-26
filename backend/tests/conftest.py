"""Shared pytest fixtures for backend tests.

⚠️로컬에서 realdb 테스트를 폭넓게(예: `-k realdb`) 돌릴 땐 반드시 `-m "not destructive_schema"`도
같이 붙여라 — destructive_schema 테스트는 실행 직전 공유 스키마를 DROP SCHEMA로 지우고 재
마이그레이션 없이 두므로, 마커 없이 섞어 돌리면 나머지 전부가 연쇄로 깨진다(story #3186 실사고).
아래 `pytest_collection_modifyitems`가 이 혼합을 collection 시점에 즉시 거부한다(README 대용
— 이 파일이 모든 테스트 실행의 첫 관문이라 여기 적어야 실제로 읽힌다).

⛔⛔라우터 함수를 직접 호출할 때: `Query(...)`/`Depends(...)` 기본값은 실값이 아니라
«센티널 객체»다 — 명시로 안 넘기면 그 객체 자체가 그대로 들어간다(story #2191이 2026-07-XX
`test_2193_doc_summary_created_at_realdb.py`에서 처음 겪었고, #2659(2026-07-30)가 CI 21건
실패로 같은 병을 두 번째로 냈다).

`x: T | None = Query(default=None)`의 실제 기본값은 `fastapi.params.Query` 인스턴스다 —
FastAPI가 **실제 HTTP 요청 경로**를 탈 때만 이 센티널을 실값(쿼리 파라미터 또는 None)으로
해소한다. 이 코드베이스는 라우터 함수를 `client.get(...)`(HTTP 경유) 대신 `await
list_stories(...)`처럼 **직접 호출**하는 테스트가 흔한데(HTTP 왕복 없이 빠르게 wiring만
보려는 것), 그 경로에서는 FastAPI의 해소가 안 일어난다 — 파라미터를 안 넘기면 센티널
객체가 그대로 함수 안으로 들어가고, `if x is not None:` 같은 가드는 그 객체를 "값이 있다"고
착각해 통과시킨다(크래시하거나, 더 나쁘면 조용히 틀린 분기를 탄다).

⇒ ⭐**규율: 라우터 함수를 직접 호출하는 테스트는 그 함수가 선언한 `Query(...)`/`Depends(...)`
파라미터를 «전부» 명시로 넘겨라** — 하나라도 빠뜨리면 안 된다.

⛔이 규율이 지켜지는지는 CI의 `scripts/lint_query_sentinel_direct_calls.py`(story #2335,
"Query(None) sentinel direct-call lint" 잡)가 AST로 자동 대조한다 — 새로 빠뜨리면 그 잡이
빨개진다. 다만 그 lint를 처음 켠 시점(2026-07-30) develop에 이미 있던 위반은
`scripts/query_sentinel_baseline.txt`에 grandfather로 남아 있다(전부 실행 시 크래시로
드러나는 것이 실측 확認됐고 — 조용히 틀리는 사례는 0건이었다 — 그래서 개별 수리는 안 하기로
판정됐다, story #2335 AC6). 새 테스트를 쓸 때 이 주석을 «봤어야» 그 병을 세 번째로 안 낸다
— 지금까지는 이 주석이 `test_2193_*.py` 파일 안에만 있어서 그 파일을 여는 사람만 읽었다
(story #2335가 잡은 세 번째 재발의 근본 원인). 이 conftest.py는 모든 테스트 파일이 로드
시점에 거치는 자리라, 여기 적어야 «다음 사람도» 읽는다.
"""
import ast
import contextlib
import functools
import inspect
import json
import os
import re
import sys
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

# story #4009(critical, 페드루 PO 確定 2026-09-17) — channel_adapters.py의 8개
# 테스트용 채널(sandbox·instagram_sandbox·facebook_sandbox·ads_sandbox·x_sandbox·
# youtube_sandbox·stibee_sandbox·ghost_sandbox)이 전부 `SANDBOX_CHANNEL_ENABLED`
# 플래그 뒤에 등록되게 통일됐다(이전엔 뒤 4개가 무조건 등록·prod 노출 사고의 뿌리,
# AC2). pytest 스위트는 "dev" 취급(AC6 "dev 무회귀") — conftest.py는 모든 테스트
# 모듈이 import되기 前에 로드되므로, 여기서 조기에(모듈 최상위 실행 시점) env를
# 세팅해야 channel_adapters.py의 모듈 최상위 `if` 블록이 이 값을 보고 8개 채널을
# 전부 등록한다(그래야 이 채널을 직접 참조하는 기존 테스트 파일들이 파일별
# monkeypatch 없이도 그대로 통과한다). subprocess로 env를 명시 제어하는 개별
# 테스트(예: test_sandbox_env_flag_gates_registration_via_subprocess)는 자기
# 환경을 따로 넘기므로 이 기본값의 영향을 안 받는다.
os.environ.setdefault("SANDBOX_CHANNEL_ENABLED", "true")

# story 4826 — the app's own server starts its in-app timers with the lifespan when `is_embedded`; no test wants a loop of 28 jobs running behind it (and a loop that
# crosses the tests' event loops would mix their futures into the shared pool). The test configuration turns the setting off; the lifespan test turns it on by patching.
os.environ.setdefault("EMBEDDED_TIMERS_ENABLED", "false")

# PO 2026-10-07 22:51Z (Minh's catch_test_host · «사람 손 없이»): no test looks for cloud credentials on a metadata server — google-auth
# (google.auth.default() — embedding · firebase · admin auth) and boto (the S3 storage provider) each asked 169.254.169.254, a sandbox
# network question every run. Set before anything imports them: google-auth reads NO_GCE_CHECK once, when its metadata module loads.
os.environ.setdefault("NO_GCE_CHECK", "true")
os.environ.setdefault("AWS_EC2_METADATA_DISABLED", "true")
# …and a request to a made-up host or a metadata address is refused before a socket opens (tests/_no_real_network.py); the test that
# made it fails, naming it (the autouse fixture `_no_real_network_requests` below)
try:
    from tests import _no_real_network  # noqa: E402
except ImportError:
    # a copy of this conftest run outside the tests package — the pytester-based guards (test_3186 · test_2643 · test_4152 ·
    # test_a05da51b) copy it into a temp dir and run an inner session there: no guard module beside it, so no guard (not a real run)
    _no_real_network = None
else:
    _no_real_network.install()


# story #4319(AC5) — CI 정지 감지기(scripts/run-with-stall-detection.sh)가 죽이기 전에 보내는 신호로 스택을 남긴다.
# STALL_EVIDENCE_DIR이 있을 때만(CI destructive 샤드). 모듈 최상위에서 등록해 수집(collection) 중 멈춤도 잡힌다.
# 파일로 쓴다 — pytest의 출력 가로채기(fd 수준)가 stderr를 삼키고, 정지 판은 곧 죽어 그 버퍼가 사라진다.
#   SIGUSR1 → faulthandler: 모든 스레드 스택(C 수준이라 파이썬이 한 호출에 묶여 있어도 찍힌다)
#   SIGUSR2 → 지금 테스트 · 단계(PYTEST_CURRENT_TEST)와 실행 중인 asyncio 루프의 모든 태스크 스택
_STALL_EVIDENCE_FILES: list = []


def _register_stall_evidence_dumps() -> None:
    evidence_dir = os.environ.get("STALL_EVIDENCE_DIR")
    if not evidence_dir:
        return
    import asyncio
    import faulthandler
    import signal
    import time

    os.makedirs(evidence_dir, exist_ok=True)
    threads_file = open(os.path.join(evidence_dir, f"pytest-{os.getpid()}-threads.txt"), "a", buffering=1)  # noqa: SIM115 — 프로세스 끝까지 연다
    _STALL_EVIDENCE_FILES.append(threads_file)
    faulthandler.register(signal.SIGUSR1, file=threads_file, all_threads=True)
    tasks_path = os.path.join(evidence_dir, f"pytest-{os.getpid()}-asyncio.txt")

    def _dump_asyncio_tasks(_signum, _frame) -> None:
        with open(tasks_path, "a") as out:
            out.write(f"== {time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} · PYTEST_CURRENT_TEST={os.environ.get('PYTEST_CURRENT_TEST')!r}\n")
            # 신호 처리기는 주 스레드에서 돈다 — 루프가 주 스레드에서 돌고 있으면 그 루프가 보인다(공개 API는 코루틴 안에서만 쓸 수 있다).
            loop = asyncio.events._get_running_loop()
            if loop is None:
                out.write("(주 스레드에 실행 중인 asyncio 루프 없음)\n")
                return
            tasks = asyncio.all_tasks(loop)
            out.write(f"({len(tasks)} tasks)\n")
            for task in tasks:
                out.write(f"-- {task!r}\n")
                task.print_stack(file=out)

    signal.signal(signal.SIGUSR2, _dump_asyncio_tasks)


_register_stall_evidence_dumps()

# story 5216 (S4b): a route that lets a gateway session in takes `get_current_user_or_gateway` / `get_verified_org_id_no_project_gate_or_gateway` — the TWINS of
# `get_current_user` / `get_verified_org_id_no_project_gate` (the same work, one door more). ~400 test files say «this request is this person» by overriding the
# original; for a route that took the twin that sentence would no longer reach it (a 401 from the real dependency). So an override of an original also sets its twin,
# in every FastAPI app a test builds: the tests mean the same thing they always meant, and the twins are still overridable on their own. (A gateway test sends a
# real gateway token and overrides neither.)
_DEPENDENCY_TWINS = {
    "get_current_user": "get_current_user_or_gateway",
    "get_verified_org_id_no_project_gate": "get_verified_org_id_no_project_gate_or_gateway",
    "get_project_scoped_org_id": "get_project_scoped_org_id_or_gateway",   # story 5216 piece A: the story read
    "get_verified_org_id": "get_verified_org_id_or_gateway",   # story 5216 piece A: the tasks of a story
    "get_current_user_streaming": "get_current_user_streaming_or_gateway",   # story 5216 S5: the event stream's twins
    "get_verified_org_id_streaming": "get_verified_org_id_streaming_or_gateway",
}


class _OverridesWithTwins(dict):
    @staticmethod
    def _twin_of(key):
        name = _DEPENDENCY_TWINS.get(getattr(key, "__name__", None))
        if name is None or getattr(key, "__module__", None) != "app.dependencies.auth":
            return None
        return getattr(sys.modules["app.dependencies.auth"], name, None)

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        twin = self._twin_of(key)
        if twin is not None:
            super().__setitem__(twin, value)

    def __delitem__(self, key):
        super().__delitem__(key)
        twin = self._twin_of(key)
        if twin is not None:
            super().pop(twin, None)

    def pop(self, key, *default):
        twin = self._twin_of(key)
        if twin is not None:
            super().pop(twin, None)
        return super().pop(key, *default)

    def update(self, *args, **kwargs):
        for key, value in dict(*args, **kwargs).items():
            self[key] = value

    def setdefault(self, key, default=None):
        if key not in self:
            self[key] = default
        return self[key]


def _apps_keep_overrides_with_twins():
    from fastapi import FastAPI

    original = FastAPI.__init__

    @functools.wraps(original)
    def init(self, *args, **kwargs):
        original(self, *args, **kwargs)
        self.dependency_overrides = _OverridesWithTwins(self.dependency_overrides)

    FastAPI.__init__ = init


_apps_keep_overrides_with_twins()

import pytest
from httpx import ASGITransport, AsyncClient

# story #2662 AC2 양성대조(test_2662_missing_model_import_guard.py)가 `pytester` 픽스처로
# 이 파일의 훅을 실 서브프로세스에서 검증한다 — pytest 내장 플러그인이지만 기본 비활성
# (opt-in)이라 여기서 명시로 켠다. 세션당 1회 로드 비용만 있고(플러그인 자체) 매 테스트
# 오버헤드는 0.
pytest_plugins = ["pytester"]
from sqlalchemy import create_engine, text

# 테스트 환경 기본 환경변수
os.environ.setdefault("JWT_SECRET", "test-secret-key-for-pytest-only")


# ─────────────────────────────────────────────────────────────────────────────
# story 9108cb4f: create_all/drop_all 테스트 스키마 자기청소 (migrated-DB teardown 드리프트 봉인).
#
# 근본(디디 조사 2026-07-12·실측): create_all 테스트를 alembic-migrated DB에 실행하면 teardown
# drop_all이 Base.metadata에 없는 migrated-only 오브젝트(team_members VIEW·마이그 전용 FK 등)를
# 못 지워 DependentObjectsStillExistError로 false-fail한다(fresh empty DB엔 clean). 매 realdb QA에
# "pre-existing 아티팩트" 노이즈로 반복 등장했다. fix: destructive_schema 테스트 실행 **전에** 대상
# 스키마를 풀리셋(DROP SCHEMA public CASCADE)해 migrated/잔류 스키마 무관 clean-slate로 만든다 —
# 이러면 create_all은 항상 빈 스키마 위에 모델 테이블만 짓고(VIEW 없음), teardown drop_all도 clean.
# ─────────────────────────────────────────────────────────────────────────────

# ⛔ 안전가드(비협상): DROP SCHEMA는 파괴적이라 오배치 시 실 DB 전소. dev/prod 마커는 명시 flag가
# 있어도 하드-거부(deny-list)하고, 그 외엔 테스트 신호(이름 패턴) 또는 명시 opt-in env가 있을 때만
# 허용(allow-list). 둘 다 통과해야 리셋 — 아니면 즉시 fail-fast(실 DB는 절대 건드리지 않는다).
_FORBIDDEN_DB_RE = re.compile(r"prod|production|sprintable-dev|sprintable-prod", re.IGNORECASE)
# ⚠️ 까심 QA(#2095 RC): 테스트 신호는 반드시 **토큰 경계**로 매치한다 — substring 매치는 fail-open이라
# "test"가 다른 단어 안에 우연히 든 실 DB 이름(customer_data_latest·contest_entries·protest_data·
# orders_latest_snapshot)이 opt-in 없이 통과해 파괴적 DROP SCHEMA가 발동했다. `_`/`-` 또는 문자열
# 경계로 구분된 **온전한 토큰**일 때만 인정(latest 안의 test·contest 안의 test는 불인정).
_TEST_DB_SIGNAL_RE = re.compile(
    r"(?:^|[_-])(?:test\d*|parity|ci|ca\d+|ephemeral|scratch|tmp)(?=$|[_-])",
    re.IGNORECASE,
)

# story ebfd8252(2026-08-14, 카디르 자수 3연발 — #2998/#3000/#3003 QA에서 각각) — 위
# `_TEST_DB_SIGNAL_RE`는 "이게 실 dev/prod가 아니라 테스트류 DB인가"만 본다. `sprintable_test`는
# 그 축은 통과하지만(토큰 경계 "test" 포함) **동시에 이 조직의 로컬 realdb 관례 기본값**이라 —
# 사람/에이전트 여럿이 같은 로컬 postgres 서버의 같은 DB명을 동시에 가리키는 일이 흔하다. CI에서는
# 안전하다(job마다 완전히 새로운 격리 postgres 서비스 컨테이너를 매번 띄우고 그 안에서만
# `sprintable_test`라는 이름을 쓰므로 "공유"가 구조적으로 불가능 — GitHub Actions가 항상
# `CI=true`를 심어주는 것을 신호로 구분한다, 이 conftest 밖에서도 이미 쓰는 관례(story
# #3657로 은퇴한 test_s6_4_dod.py·test_s7_2_epic_dod.py가 원 선례였다 — `os.environ.get
# ("CI")` 자체는 이 파일 아래에서 여전히 유효한 패턴). CI 밖에서 이 이름을 향한 파괴적 리셋은 —
# 격리를 사람이 «기억」해야 하는 바로 그 자리라 opt-in을 강제한다.
_SHARED_CONVENTION_DB_NAMES = frozenset({"sprintable_test"})


def _db_name(url: str) -> str:
    return url.rsplit("/", 1)[-1].split("?")[0] if "/" in url else url


def assert_disposable_test_db(url: str) -> None:
    """DROP SCHEMA 대상이 disposable 테스트 DB임을 강제. dev/prod 마커면 무조건 거부, 테스트 신호도
    opt-in flag도 없으면 거부. 통과 못 하면 RuntimeError로 즉시 fail-fast(파괴 DDL 미실행)."""
    name = _db_name(url)
    if _FORBIDDEN_DB_RE.search(url):
        raise RuntimeError(
            f"안전가드: DROP SCHEMA 대상 URL에 dev/prod 마커 — 파괴 DDL 거부(DB='{name}'). "
            "테스트 스키마 리셋은 실 DB에서 절대 실행되지 않습니다."
        )
    allow_flag = os.environ.get("ALLOW_DESTRUCTIVE_SCHEMA_RESET") == "1"
    if not (_TEST_DB_SIGNAL_RE.search(name) or allow_flag):
        raise RuntimeError(
            f"안전가드: DROP SCHEMA는 테스트 DB(이름에 test/parity/ci 등) 또는 "
            f"ALLOW_DESTRUCTIVE_SCHEMA_RESET=1 일 때만 허용 — 거부(DB='{name}')."
        )
    is_ci = bool(os.environ.get("CI"))
    allow_shared_flag = os.environ.get("ALLOW_DESTRUCTIVE_ON_SHARED") == "1"
    if name in _SHARED_CONVENTION_DB_NAMES and not is_ci and not allow_shared_flag:
        raise RuntimeError(
            f"안전가드: '{name}'은 이 조직의 공유 로컬 DB 관례명 — 여러 사람/에이전트가 같은 "
            "postgres 서버의 이 DB를 동시에 realdb 테스트로 쓰고 있을 수 있어 DROP SCHEMA로 "
            "리셋하면 다른 세션의 진행 중인 realdb 스위트가 연쇄로 깨집니다. 전용 throwaway "
            "DB를 새로 만들어 가리키세요(예: `createdb sprintable_test_$(whoami)_$$` 후 그 URL로 "
            f"ALEMBIC_DATABASE_URL/PARITY_TEST_DATABASE_URL을 설정) — 정말 이 공유 DB를 갈아엎어도 "
            f"된다는 걸 알고 있다면 ALLOW_DESTRUCTIVE_ON_SHARED=1로 우회하세요(DB='{name}')."
        )


def _sync_url(url: str) -> str:
    for prefix in ("postgresql+asyncpg://", "postgresql+psycopg2://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg2://" + url[len(prefix):]
    return url


# story #4395 — 리셋의 잠금 대기 상한(관측 · 빠른 실패, 고침 아님). 앞 테스트가 남긴 세션이 잠금을 쥐고 있으면 DROP SCHEMA가
# 끝없이 기다리다 CI 정지 감지(8분)에야 잘렸다 — 이름 없는 STALL. lock_timeout은 **잠금을 기다린 시간만** 센다(경합이 없으면 0).
# 근거: 로컬 create_all 전체 스키마 리셋 20회 median 0.095s · max 0.456s(2026-09-28) → 30s는 그 60배 넘고 8분 STALL보다 한참 짧다.
_RESET_LOCK_TIMEOUT_MS = 30_000


def _describe_reset_blockers(engine, own_pid: int) -> str:
    """리셋이 잠금을 못 받았을 때 이 DB에서 트랜잭션을 연 채 있는 다른 세션 — 앱 이름(전역 엔진이면 테스트 · 태스크까지,
    아래 `_tag_global_engine_checkouts`) · 상태 · 트랜잭션 나이 · 쿼리 앞 200자."""
    with engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT pid, COALESCE(application_name, ''), state, now() - xact_start, left(regexp_replace(query, '\\s+', ' ', 'g'), 200) "
            "FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND pid <> :own "
            "AND xact_start IS NOT NULL ORDER BY xact_start"
        ), {"own": own_pid}).all()
    if not rows:
        return "  (잠금을 쥔 세션을 못 찾음 — 조회 사이에 끝났을 수 있음)"
    lines = []
    for pid, app, state, age, query in rows:
        nodeid = _resolve_global_engine_test_tag(app)
        who = f" test={nodeid}" if nodeid else ""
        lines.append(f"  pid={pid} app={app!r}{who} state={state} xact_age={age} query={query!r}")
    return "\n".join(lines)


def _reset_public_schema(url: str) -> None:
    """대상 스키마 풀리셋 — DROP SCHEMA public CASCADE; CREATE SCHEMA public; + 필요한 extension
    재생성(vector 등, baseline/모델이 요구). 안전가드 통과 후에만 호출.
    잠금을 `_RESET_LOCK_TIMEOUT_MS` 안에 못 받으면 막는 세션을 이름 붙여 즉시 실패한다(조용히 끊지도, 다시 하지도 않음)."""
    from sqlalchemy.exc import OperationalError

    assert_disposable_test_db(url)
    engine = create_engine(_sync_url(url))
    try:
        with engine.connect() as conn:
            own_pid = conn.execute(text("SELECT pg_backend_pid()")).scalar_one()
            conn.commit()  # 위 조회의 autobegin을 닫고 리셋은 자기 트랜잭션에서
            try:
                with conn.begin():
                    conn.execute(text(f"SET LOCAL lock_timeout = '{_RESET_LOCK_TIMEOUT_MS}ms'"))
                    # destructive-sql-allow: 위 assert_disposable_test_db() 이중가드 통과 후에만 도달(story #2786 정당 예외).
                    conn.execute(text("DROP SCHEMA IF EXISTS public CASCADE"))
                    conn.execute(text("CREATE SCHEMA public"))
                    conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            except OperationalError as exc:
                if getattr(exc.orig, "pgcode", None) != "55P03":  # lock_not_available 말고는 그대로 올린다
                    raise
                raise RuntimeError(
                    f"story #4395 — destructive 리셋(DROP SCHEMA)이 잠금을 {_RESET_LOCK_TIMEOUT_MS // 1000}s 안에 못 받음: "
                    f"앞 테스트가 트랜잭션을 연 세션을 남김.\n{_describe_reset_blockers(engine, own_pid)}"
                ) from exc
    finally:
        engine.dispose()


# story #4395 — 전역 엔진(`app.core.database`) 커넥션을 checkout할 때마다 application_name에 지금 destructive 테스트 · 태스크를
# 싣는다(**테스트에서만** — 제품의 `db_application_name()` 규칙은 그대로). 리셋이 막혀 위 실패 메시지에 막는 세션이 찍히면
# 그 app 이름이 곧 «어느 테스트의 어느 태스크가 연 커넥션인가»가 된다. 서버 쪽 set_config 한 번(트랜잭션 밖 · 세션 수준).
# 형식: `ge|<nodeid 해시 6자>|<태스크>|<함수 이름>` — 가르는 것부터(접두는 짧게). Postgres는 63바이트에서 자르므로
# (NAMEDATALEN) 긴 함수 이름은 여기서 잘릴 수 있다 → 실패 메시지가 같은 프로세스의 해시 → 전체 nodeid 표로 되살린다.
GLOBAL_ENGINE_TEST_TAG_PREFIX = "ge|"
_APP_NAME_MAX_BYTES = 63
_DESTRUCTIVE_TAG: dict = {"node": None, "hash": None, "installed": False, "nodeids": {}}


def _clip_utf8(value: str, max_bytes: int) -> str:
    """바이트 기준으로 자르되 글자 중간에서 끊지 않는다."""
    return value.encode("utf-8")[:max_bytes].decode("utf-8", errors="ignore")


def _global_engine_test_tag(node_hash: str, function_name: str, task_name: str) -> str:
    # 태스크가 함수 이름보다 앞 — 함수는 해시로 되살아나지만 태스크는 여기서만 보인다(story #4395 첫 표본에서 긴 함수 이름에 잘려 안 보였음).
    return _clip_utf8(f"{GLOBAL_ENGINE_TEST_TAG_PREFIX}{node_hash}|{task_name}|{function_name}", _APP_NAME_MAX_BYTES)


def _install_global_engine_checkout_tag() -> None:
    if _DESTRUCTIVE_TAG["installed"]:
        return
    import asyncio

    from sqlalchemy import event
    from sqlalchemy.util import await_only

    from app.core.database import engine as global_engine

    def _tag(dbapi_connection, _record, _proxy):
        if _DESTRUCTIVE_TAG["node"] is None:
            return
        try:
            task = asyncio.current_task()
            task_name = task.get_coro().__qualname__ if task is not None else "-"
        except RuntimeError:
            task_name = "-"
        name = _global_engine_test_tag(_DESTRUCTIVE_TAG["hash"], _DESTRUCTIVE_TAG["node"], task_name)
        await_only(dbapi_connection.driver_connection.execute("SELECT set_config('application_name', $1, false)", name))

    event.listen(global_engine.sync_engine, "checkout", _tag)
    _DESTRUCTIVE_TAG["installed"] = True


def _resolve_global_engine_test_tag(app_name: str) -> str | None:
    """`ge|<해시>|…` app 이름 → 이 프로세스에서 그 해시를 단 테스트의 전체 nodeid(잘린 함수 이름을 되살린다)."""
    if not app_name.startswith(GLOBAL_ENGINE_TEST_TAG_PREFIX):
        return None
    node_hash = app_name[len(GLOBAL_ENGINE_TEST_TAG_PREFIX):].split("|", 1)[0]
    return _DESTRUCTIVE_TAG["nodeids"].get(node_hash)


@pytest.fixture(autouse=True)
def _no_real_network_requests():
    """PO 2026-10-07 22:51Z: a test that sent a request to a made-up host or a metadata address (refused by tests/_no_real_network.py)
    fails here, naming it — mock the call (MockTransport · respx · patch the client), never let it go out. A request a background task
    of an earlier test makes shows under the test running then: still a leak to fix."""
    if _no_real_network is None:  # a copied conftest outside the tests package (see its import)
        yield
        return
    _no_real_network.CAUGHT.clear()
    yield
    if _no_real_network.CAUGHT:
        caught = "; ".join(f"{what} (at {where})" for where, what in _no_real_network.CAUGHT)
        _no_real_network.CAUGHT.clear()
        pytest.fail(f"a real request left the test — mock it (tests/_no_real_network.py): {caught}", pytrace=False)


try:
    from tests import _no_real_credentials  # noqa: E402
except ImportError:
    _no_real_credentials = None  # a copied conftest outside the tests package (see the network guard's import above)


@pytest.fixture(autouse=True)
def _no_real_google_credentials(monkeypatch):
    """story 5118: a test never reads the REAL Google credentials of the machine (the user's application-default-credentials file · the
    environment file) — `google.auth.default` says «no credentials», as on CI, and GOOGLE_APPLICATION_CREDENTIALS is taken away. A test of
    credentials patches them itself inside the test (tests/_no_real_credentials.py says why and how far this reaches)."""
    if _no_real_credentials is not None:
        _no_real_credentials.apply(monkeypatch)
    yield


@pytest.fixture(autouse=True)
def _ai_is_connected_by_default():
    """story 5164: a test of an AI path mocks the Vertex client itself (`embed_text` / `generate_text`), so its world is «an AI is connected» — the one question
    `ai_availability.ai_connected()` is answered YES for every test, without reading any credential. The tests of the NO-AI answer (tests/test_5164_*) call
    `reset_cache()` and say «not connected» themselves, inside the test. The remembered answer is cleared again when the test ends."""
    from app.services import ai_availability

    ai_availability.remember_answer_for_tests(True)
    yield
    ai_availability.reset_cache()


_APP_MODULES_WITH_OVERRIDES = ("app.main", "app.realtime_main")


@pytest.fixture(autouse=True)
def _restore_app_dependency_overrides():
    """story #4742 — a test hands the app a fake user / a session of its own with `app.dependency_overrides[...] = ...`; the dict is process-wide, so the one that does
    not take it away again (588 test files use it, 7 never clear it, the rest clear by hand — outside a `finally`, one key, or not when the run is cut) makes the next
    test in the same shard ask as that stranger. #5174's `test_4299` got a 403 as another organization's owner that `test_3997` had left — deterministic once the
    shard split put the two side by side.

    The root, once: copy the dict when a test starts, put the copy back when it ends (passed, failed or raised). What a module-scoped fixture set before the test stays;
    what the test set is gone. A plain sync fixture on purpose (story #3330 below: an async autouse fixture on a sync test is refused). Looks only at apps already
    imported — a test that never imports the app pays nothing."""
    before = {}
    for name in _APP_MODULES_WITH_OVERRIDES:
        module = sys.modules.get(name)
        if module is not None and hasattr(module, "app"):
            before[name] = dict(module.app.dependency_overrides)
    yield
    for name in _APP_MODULES_WITH_OVERRIDES:
        module = sys.modules.get(name)
        if module is None or not hasattr(module, "app"):
            continue
        overrides = module.app.dependency_overrides
        overrides.clear()
        overrides.update(before.get(name, {}))


@pytest.fixture(autouse=True)
def _forget_limit_notice_windows():
    """story 4685 AC8 — the limit notice's 5-minute window and its outstanding «working again» promise are kept per PERSON of an organization (not per
    setup), in this process when there is no Redis. Tests share one person (and one org) and run one after another inside those five minutes, so the
    first test's window would silence every later test's notice. Forgotten before and after each test (the service module is only looked at when it
    was already imported — a test that never reaches it pays nothing)."""
    mod = sys.modules.get("app.services.desktop_limit_notice")
    if mod is not None:
        mod._local.clear()
    yield
    mod = sys.modules.get("app.services.desktop_limit_notice")
    if mod is not None:
        mod._local.clear()


@pytest.fixture(autouse=True)
def _tag_global_engine_connections_for_destructive_tests(request):
    """destructive 테스트마다 이름을 바꿔 단다. 테스트가 끝나도 지우지 않는다 — 테스트 뒤에 뜬 태스크가 연 커넥션도 «마지막
    destructive 테스트» 이름을 달아야 범인을 가리킬 수 있다."""
    if request.node.get_closest_marker(_MARKER_NAME) is not None:
        import hashlib

        _install_global_engine_checkout_tag()
        node_hash = hashlib.sha1(request.node.nodeid.encode("utf-8")).hexdigest()[:6]
        _DESTRUCTIVE_TAG["nodeids"][node_hash] = request.node.nodeid
        _DESTRUCTIVE_TAG["node"], _DESTRUCTIVE_TAG["hash"] = request.node.name, node_hash
    yield


@pytest.fixture(autouse=True)
def _reset_schema_for_destructive_tests(request):
    """destructive_schema 마커 테스트는 실행 **전** 대상 스키마를 풀리셋해 clean-slate 보장(9108cb4f).
    마커 없는 테스트엔 no-op. realdb URL(PARITY/ALEMBIC) 미설정 시(=테스트 skip 대상) 리셋 생략."""
    if request.node.get_closest_marker(_MARKER_NAME) is None:
        yield
        return
    url = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
    if url:
        _reset_public_schema(url)
    yield


# story #3896(customer-zero·BE·테스트 위생, 카디르 재QA 2026-09-14) — non-destructive
# 스윕을 단일 프로세스로 돌리면 도중에 `users.marketing_email_opt_out`의 server_default가
# 벗겨져(information_schema.columns 직접 대조로 실측) 그 컬럼에 의존하는 raw INSERT 패턴
# 테스트 73파일이 968건 연쇄 FAIL한다 — 같은 파일 단독 격리·CI 샤딩 실행은 항상 clean(즉
# "그 파일이 문제"가 아니라 "그 파일보다 먼저 실행된 어떤 파일이 스키마를 건드렸다"는
# 신호). 원인 파일을 수동으로 찾는 대신(968건이 다 터진 뒤에야 보이는 소음), 모듈(파일)
# 단위로 스키마 스냅샷을 앞뒤 대조해 **드리프트가 실제로 일어난 바로 그 모듈**에서 즉시
# RED로 표면화한다 — 968건 대신 1건, 그것도 원인 파일 이름이 찍힌 채로.
#
# `users` 1개 테이블만 본다(카디르 실측 재현 대상이 정확히 이 테이블 — "전 테이블"로
# 넓히면 쿼리 비용이 테이블 수만큼 늘고, 이 사고 클래스 자체가 "어떤 모델이든 ORM
# server_default가 비면 같은 방식으로 터질 수 있다"는 일반론이라 users 하나로도 충분히
# 회귀를 잡는다 — 다른 테이블에서 같은 클래스가 재발하면 이 감시 대상을 넓히면 된다,
# story #3175 usage_meter 선례와 같은 "발견되면 넓힌다" 원칙).
#
# destructive_schema로 등록된 모듈은 스코프 밖(no-op) — 그 파일들은 파일별 프로세스
# 격리 + 자체 스키마 리셋(위 `_reset_schema_for_destructive_tests`)을 전제로 스스로
# 스키마를 바꾸는 게 정상 동작이지 버그가 아니다. PO PR#4304 리뷰(2026-09-15)로 실사고
# 발견: `request.module.pytestmark` 기반 판정은 **모듈 레벨** 마커만 보여
# `test_f6d1bbaa_stamp_integrity_guard.py`처럼 destructive_schema를 **함수별**
# `@pytest.mark.destructive_schema`로만 붙이는 파일을 놓쳐 destructive 샤드에서도
# 오탐 FAIL을 냈다 — `_is_registered_destructive_file()`로 교체, 마커 도출이 아니라
# `infra/destructive-schema-shard-weights/`(story 23bf1913 가드가 보는 단일 정본 등록
# 집합)에 파일 상대경로가 등재돼 있는지로 판정한다(마커 부여 방식과 무관).
_SCHEMA_DRIFT_WATCH_TABLES = ("users",)


def _snapshot_columns(url: str, table: str) -> tuple[tuple[str, str | None, str, str], ...] | None:
    """(column_name, column_default, is_nullable, data_type) 정렬 튜플 — 순서 무관 비교용.
    테이블 자체가 없으면 None(존재 여부는 이 자의 관심사 밖, 다른 가드 몫)."""
    engine = create_engine(_sync_url(url))
    try:
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT column_name, column_default, is_nullable, data_type "
                    "FROM information_schema.columns WHERE table_schema='public' AND table_name=:t"
                ),
                {"t": table},
            ).all()
    finally:
        engine.dispose()
    if not rows:
        return None
    return tuple(sorted((r[0], r[1], r[2], r[3]) for r in rows))


def _is_registered_destructive_file(module) -> bool:
    """story #3896 CHANGES(PO PR#4304 리뷰 2026-09-15) — 실사고로 발견: module-scope
    fixture 시점의 `request.module.pytestmark`(또는 `request.node.get_closest_marker`)는
    **모듈 레벨** 마커만 본다. `test_f6d1bbaa_stamp_integrity_guard.py`처럼 destructive_
    schema를 **함수별** `@pytest.mark.destructive_schema` 데코레이터로만 붙이는 파일(이
    저장소의 두 번째 관례, `pytestmark = pytest.mark.skipif(...)`가 모듈 레벨을 이미 차지한
    경우 흔함)은 그 방식으로 못 걸러져 destructive 샤드(파일별 격리 fresh DB·스키마 변이가
    정상 동작)에서도 이 감시 fixture가 돌아 오탐 FAIL을 냈다.

    처방: 마커 재도출을 그만두고, `infra/destructive-schema-shard-weights/`(story
    23bf1913 가드가 보는 그 SSOT — destructive_schema 파일은 전부 여기 등재돼야 한다)를
    직접 읽어 "이 모듈이 destructive로 등록된 파일인가"를 판정한다 — 마커 부여 방식(모듈
    전체 vs 함수별)과 완전히 무관해진다.

    ⛔fix(2026-09-15, PO PR#4304 CI RED 재발견) — 처음엔 `sys.path.insert` 뒤
    `scripts.shard_destructive_tests`를 import해 `load_weights()`를 재사용했는데,
    `test_2662_missing_model_import_guard.py`가 서브프로세스로 pytest를 다시 띄우는
    맥락(rootdir/cwd가 다름)에서 그 sys.path 조작이 안 서서
    `ModuleNotFoundError: No module named 'shard_destructive_tests'`로 fixture 자체가
    죽어 2662의 진단 단언이 깨졌다 — import 의존을 완전히 걷어내고 JSON을 직접
    glob+파싱한다(sys.path 무변경)."""
    module_file = getattr(module, "__file__", None)
    if not module_file:
        return False
    try:
        rel_path = Path(module_file).resolve().relative_to(_BACKEND_DIR_FOR_WEIGHTS).as_posix()
    except ValueError:
        return False
    return rel_path in _registered_destructive_files()


@functools.lru_cache(maxsize=1)
def _registered_destructive_files() -> frozenset[str]:
    """`infra/destructive-schema-shard-weights/*.json`의 `file` 필드 전수(story 23bf1913
    SSOT) — 세션당 1회만 디스크 읽기(다수 모듈이 매번 재계산할 필요 없음, 파일 목록은
    같은 pytest 프로세스 안에서 안 바뀐다). `scripts/shard_destructive_tests.py`를
    import하지 않는다(서브프로세스 pytest 맥락에서 sys.path 조작이 깨진 실사고, 위
    docstring 참고) — 같은 디렉터리(파일마다 정확히 하나의 `<test_file>.json`, 항상
    `{"file": ..., "sec": ..., "source": ...}` 평평한 객체 하나) 계약을 JSON으로 직접
    읽는다. 디렉터리 레벨 메타는 형제 파일(`<dirname>.meta.json`, 이 디렉터리 밖)이라
    이 glob엔 안 걸린다."""
    weights_dir = _BACKEND_DIR_FOR_WEIGHTS.parent / "infra" / "destructive-schema-shard-weights"
    files = set()
    for path in weights_dir.glob("*.json"):
        with path.open(encoding="utf-8") as f:
            entry = json.load(f)
        files.add(entry["file"])
    return frozenset(files)


_BACKEND_DIR_FOR_WEIGHTS = Path(__file__).resolve().parent.parent


@pytest.fixture(autouse=True, scope="module")
def _detect_schema_drift_in_non_destructive_module(request):
    """모듈(파일) 단위 전/후 스냅샷 대조 — 로우 데이터가 아니라 컬럼 메타데이터만 보므로
    (create_all/drop_all/ALTER 등으로만 바뀌는 것) 정상적인 매 테스트 데이터 변경엔
    false-positive 0. realdb URL(PARITY/ALEMBIC) 미설정 시(=순수 mock 세션) no-op."""
    if _is_registered_destructive_file(request.module):
        yield
        return

    url = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
    if not url:
        yield
        return

    before = {t: _snapshot_columns(url, t) for t in _SCHEMA_DRIFT_WATCH_TABLES}
    yield
    after = {t: _snapshot_columns(url, t) for t in _SCHEMA_DRIFT_WATCH_TABLES}

    drifted = {t: (before[t], after[t]) for t in _SCHEMA_DRIFT_WATCH_TABLES if before[t] != after[t]}
    if drifted:
        details = []
        for table, (b, a) in drifted.items():
            b_set = set(b or ())
            a_set = set(a or ())
            changed = sorted(map(str, (b_set - a_set) | (a_set - b_set)))
            details.append(f"{table}: {changed}")
        pytest.fail(
            f"story #3896 스키마 드리프트 자 — 모듈 {request.module.__name__} 실행 前後로 "
            "공유 alembic-migrated DB의 스키마(information_schema.columns)가 바뀌었습니다"
            "(로우 데이터가 아니라 컬럼 메타데이터 — create_all/drop_all/ALTER 등 이 파일이나 "
            "이 파일이 부르는 헬퍼가 스키마를 건드렸다는 뜻). 변경분: " + "; ".join(details)
        )


# story #3330(PR#3711) CI 재현 — `_MARKER_NAME`(destructive_schema) 미부여 테스트 전체(=
# non-destructive realdb 스위트, "Backend pytest" job) 대상 conftest autouse 승격. 근본원인
# (실측 확認, CI와 동일 스택트레이스로 로컬 재현): `app.core.database.engine`(전역·프로세스
# 수명)을 거치는 어떤 경로든(예: send_message의 background task `mark_agent_replied`, GET
# /auth/me 등 실 HTTP 경유 라우터) 그 커넥션 풀에 "이전 pytest-anyio 이벤트 루프에 묶인"
# 커넥션이 dispose 없이 남을 수 있다. pytest-anyio가 테스트마다 새 이벤트 루프를 만들기
# 때문에, 다음 테스트가 pool_pre_ping으로 그 죽은 루프의 커넥션을 검사하려는 순간
# `RuntimeError: ... got Future ... attached to a different loop`(asyncpg 취소 경로가
# 이미 닫힌 루프에 task를 만들려다 남)로 죽는다.
#
# ⛔어느 특정 테스트 파일이 "범인"인지는 구조적으로 예측 불가능하다 — 전역 엔진 경로를
# 타는지 여부는 그 테스트가 호출하는 프로덕션 코드의 내부 구현(예: transition_gate가
# 어떤 gate_type에서 알림을 발행하는지)에 달려 있고, 그 프로덕션 코드는 테스트 작성자가
# 매번 추적할 수 있는 게 아니다 — 파일 단위 opt-in fixture(`_dispose_global_engine_
# after_test`, 246개 파일이 개별로 붙여 옴)는 "그 파일 작성자가 이 위험을 알고 있었는가"에
# 의존하는 구조적 구멍이다(story #3330 PR#3711 CI flake가 정확히 이 구멍으로 재현 — 무관한
# 다른 non-destructive 테스트가 새 프로덕션 코드 경로를 처음 타면서 dispose 없이 커넥션을
# 남기고, 알파벳 순 다음 테스트가 그 죽은 커넥션을 집어 죽었다). 파일 단위 fixture를 계속
# 개별 추가하는 대신, **모든** non-destructive 테스트 뒤에 무조건 dispose하는 쪽이 근본
# 처방이다 — "이 테스트가 전역 엔진을 쓰는지"를 작성자가 몰라도 안전하다.
#
# destructive_schema 마커 테스트(별도 job, 파일별 완전 격리 프로세스)는 스코프 밖 — 이미
# 프로세스 경계로 격리돼 있어 이 문제 자체가 발생하지 않는다(no-op으로 남겨 그 job의 기존
# 동작을 그대로 유지).
#
# 246개 파일에 이미 있는 개별 `_dispose_global_engine_after_test`는 지금 걷어내지 않는다
# (중복 dispose는 완전히 무해 — 이미 빈 풀을 한 번 더 비우는 것뿐) — 대량 편집은 별도
# 스토리(a05da51b, 카디르 QA 지적)에서 그 fixture 자체를 걷어내는 정리와 함께.
@pytest.fixture
async def _dispose_global_engine_for_non_destructive_tests():
    """story #3330(PR#3711) — 이 fixture 자체는 **autouse가 아니다**(의도적). 아래
    `pytest_collection_modifyitems`가 non-destructive **async** 테스트에만 collection
    시점에 `item.fixturenames`로 주입한다.

    ⛔`autouse=True`를 직접 걸었던 초판은 story #2662의 서브프로세스 메타테스트
    (`test_setup_phase_failure_also_gets_diagnosed`)를 깼다 — pytest-asyncio strict
    모드가 "async fixture가 autouse로 걸려 있는데 그 테스트가 async 참여를 선언 안
    했다"를 **fixture 본문 진입 전에**(dispatch 시점) 감지해 `PytestRemovedIn9Warning`을
    던진다. 본문 안에서 `inspect.iscoroutinefunction` 등으로 걸러도 이미 늦다(본문
    자체가 실행되기 전에 경고가 남) — sync 테스트엔 이 fixture가 **애초에 요청되지
    않아야** 한다. autouse를 버리고 collection 시점에 "async 테스트에만" 조건부로
    끼워 넣는 것으로 근본 해결."""
    yield
    await _dispose_global_engine()  # story 5246: settles this loop's background work first, then disposes (see `_dispose_global_engine`)


# story #4395 — destructive async 테스트의 **배경 작업 drain → 전역 엔진 dispose**를 conftest 한 곳에서. 발행 경로(send_message ·
# 이벤트 dispatch 등)는 커밋 뒤 배달을 `pg_pubsub.fire_and_forget`으로 테스트 루프에 띄우고, 그 작업은 전역 엔진을 쓴다. 테스트가 먼저
# 끝나면 작업이 SELECT 뒤 트랜잭션을 연 채 얼어붙어 다음 테스트 리셋(DROP SCHEMA)을 막았다(test_4228 · test_4258 — 파일마다 기억에
# 기대던 fixture를 걷고 여기로). 상한 안에 안 끝나면 **삼키지 않고** 남은 작업 이름을 박아 실패한다(삼키면 경합 창만 넓어진다).
DESTRUCTIVE_DRAIN_TIMEOUT_S = 10.0
_DRAIN_ROUNDS = 5  # 배달이 또 배달을 띄울 수 있어(after_commit 사슬) 빌 때까지 몇 번


async def drain_global_background_work(timeout: float = DESTRUCTIVE_DRAIN_TIMEOUT_S) -> None:
    """이 루프에 뜬 `fire_and_forget` 작업을 끝까지 기다린 뒤 전역 엔진 풀을 닫는다. 상한을 넘기면 남은 작업을 취소하고 이름과 함께 실패."""
    import asyncio

    from app.core.database import engine as _global_engine
    from app.services import pg_pubsub

    loop = asyncio.get_running_loop()
    leftover: list[str] = []
    for _ in range(_DRAIN_ROUNDS):
        pending = [t for t in pg_pubsub._background_tasks if not t.done() and t.get_loop() is loop]
        if not pending:
            break
        _done, still = await asyncio.wait(pending, timeout=timeout)
        if still:
            leftover = sorted(t.get_coro().__qualname__ for t in still)
            for t in still:
                t.cancel()
            await asyncio.gather(*still, return_exceptions=True)
            break
    await _global_engine.dispose()
    if leftover:
        pytest.fail(
            f"story #4395 — 테스트가 끝났는데 배경 작업이 {timeout:g}s 안에 안 끝남(취소함): {', '.join(leftover)} — "
            "트랜잭션을 연 채 멈춘 작업은 다음 테스트 리셋을 막는다",
            pytrace=False,
        )


# story 5246 — a NON-destructive async test used to end with `engine.dispose()` only. dispose closes the pool's IDLE connections; one that a `fire_and_forget` task
# of the test (the presence push of `push_to_org_members` · the after-commit deliveries — all on the global engine) has checked out stays open, and when the test's
# loop then closes the task is dropped in the middle of its work: the server keeps the session «idle in transaction» for as long as the run lasts (CI run 51769204327:
# pid 3191 · `SELECT id FROM members …` of events.py `push_to_org_members` · 15 s old at the VACUUM of test_5139, which then could not clear its dead rows). The
# destructive tests were given the drain in story 4395; the same wait is taken here: the loop's own background work is awaited (bounded, and what is still running
# after the bound is cancelled — which closes its connection), THEN the pool is disposed. A leftover does not fail the test here (it did not before); a session that
# still stays open is named AND failed by the guard below.
NON_DESTRUCTIVE_DRAIN_TIMEOUT_S = 5.0  # ONE bound for the whole settle step (not per round) — the test timeout is 30 s
_SETTLE_CANCEL_GRACE_S = 2.0  # a task that swallows its cancellation is not waited for longer than this


async def settle_global_background_work(timeout: float | None = None) -> None:
    """end of a NON-destructive async test (story 5246): await this loop's `fire_and_forget` work for at most `timeout` seconds IN TOTAL, cancel what is still running (a cancelled
    task gives its connection back), wait for the cancellations at most `_SETTLE_CANCEL_GRACE_S`, then dispose the pool. Never fails the test."""
    import asyncio

    from app.core.database import engine as _global_engine
    from app.core.database import read_engine as _read_engine
    from app.core.database import worker_engine as _worker_engine
    from app.services import pg_pubsub

    bound = NON_DESTRUCTIVE_DRAIN_TIMEOUT_S if timeout is None else timeout
    loop = asyncio.get_running_loop()
    deadline = loop.time() + bound
    try:
        while True:
            pending = [t for t in pg_pubsub._background_tasks if not t.done() and t.get_loop() is loop]  # a delivery may start another one: look again
            if not pending:
                break
            remaining = deadline - loop.time()
            if remaining <= 0:
                for t in pending:
                    t.cancel()
                await asyncio.wait(pending, timeout=_SETTLE_CANCEL_GRACE_S)
                break
            await asyncio.wait(pending, timeout=remaining)
    finally:
        # story 5256 — EVERY pool of the app is emptied, not the first one only: a pooled asyncpg connection is bound to the loop that opened it, and one left in `worker_engine`
        # (test_5120 uses it) broke the first later test that connected through it (test_5226 · «got Future attached to a different loop») whenever a shard put the two together.
        # `read_engine` is the same object as the global engine unless a read replica is configured — then it is a pool of its own and is emptied too.
        # Each pool is emptied on its own: one that raises does not leave the ones after it full; the first error is raised once all of them have been tried.
        pools = [_global_engine, _worker_engine]
        if _read_engine is not _global_engine:
            pools.append(_read_engine)
        errors: list[Exception] = []
        for pool in pools:
            try:
                await pool.dispose()
            except Exception as exc:
                errors.append(exc)
        if errors:
            raise errors[0]


async def _dispose_global_engine() -> None:
    await settle_global_background_work()


def _in_test_loop(test_fn, after, mark: str):
    """story #4395 — anyio 테스트: `after`(drain → dispose · 또는 dispose)를 테스트 코루틴의 마지막 단계로(같은 루프). 테스트가 이미
    실패했으면 그 실패가 먼저다(정리의 실패가 원래 단언을 덮지 않게 — 정리는 그래도 돈다)."""

    @functools.wraps(test_fn)
    async def run(*args, **kwargs):
        try:
            result = await test_fn(*args, **kwargs)
        except BaseException as original:
            try:
                await after()
            except (pytest.fail.Exception, Exception) as cleanup:
                # story 5256 — a cleanup that raises (a pool whose dispose fails) neither replaces the test's own failure nor vanishes: it is attached to it as a note
                with contextlib.suppress(Exception):  # an exception whose `__notes__` is not a list refuses a note; that must not replace the failure either
                    original.add_note(f"cleanup after the failure also raised: {cleanup!r}")
            raise
        await after()
        return result

    setattr(run, mark, True)
    return run


TEST_LOOP_DRAIN_MARK = "__story_4395_drain_in_test_loop__"
TEST_LOOP_DISPOSE_MARK = "__story_4395_dispose_in_test_loop__"


@pytest.fixture
async def _drain_and_dispose_global_engine_for_destructive_tests():
    """story #4395 — autouse가 아니다: 아래 `pytest_collection_modifyitems`가 destructive **async** 테스트에만 주입한다(비파괴 쪽
    `_dispose_global_engine_for_non_destructive_tests`와 같은 까닭 — sync 테스트는 async fixture를 몰라야 한다)."""
    yield
    await drain_global_background_work()


# story #4395 (PO 09-30 결정 · 같은 부류 둘째 표본 test_4258) — 파일마다 고치지 않고 가드 한 곳: destructive 테스트가 끝났을 때 이
# DB에 트랜잭션을 연 채 쉬는 세션(idle in transaction)이 남아 있으면 **그 테스트가** 실패한다. 남겨 두면 다음 테스트 리셋(DROP
# SCHEMA)이 lock_timeout으로 실패해 엉뚱한 테스트를 가리킨다. CI destructive 샤드는 파일마다 새 DB라 이 DB의 세션은 이 파일의 것이다.
# 실패하기 전에 그 세션들을 끊는다(다음 테스트로 번지지 않게). 위 drain fixture보다 뒤에 돈다: autouse가 먼저 서니 나중에 걷힌다.
IDLE_IN_TX_GRACE_S = 2.0  # 커밋이 막 오가는 중인 세션을 범인으로 잡지 않게 — 이만큼 다시 본 뒤에도 남은 것만


def _idle_in_transaction_sessions(engine) -> list[tuple]:
    with engine.connect() as conn:
        return conn.execute(text(
            "SELECT pid, COALESCE(application_name, ''), state, now() - state_change, left(regexp_replace(query, '\\s+', ' ', 'g'), 200) "
            "FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() "
            "AND state LIKE 'idle in transaction%' ORDER BY pid"
        )).all()


def check_no_idle_in_transaction(url: str, nodeid: str, grace: float = IDLE_IN_TX_GRACE_S) -> None:
    """이 DB에 idle in transaction 세션이 `grace` 뒤에도 남아 있으면 끊고, 앱 이름 · 상태 · 쉰 시간 · 마지막 쿼리를 싣고 실패한다."""
    import time

    from sqlalchemy.pool import NullPool

    engine = create_engine(_sync_url(url), poolclass=NullPool)
    try:
        deadline = time.monotonic() + grace
        rows = _idle_in_transaction_sessions(engine)
        while rows and time.monotonic() < deadline:
            time.sleep(0.1)
            rows = _idle_in_transaction_sessions(engine)
        if not rows:
            return
        with engine.connect() as conn:
            for pid, *_ in rows:
                conn.execute(text("SELECT pg_terminate_backend(:pid)"), {"pid": pid})
        lines = []
        for pid, app, state, idle_for, query in rows:
            owner = _resolve_global_engine_test_tag(app)
            who = f" test={owner}" if owner else ""
            lines.append(f"  pid={pid} app={app!r}{who} state={state} idle_for={idle_for} query={query!r}")
    finally:
        engine.dispose()
    pytest.fail(
        f"story #4395 — {nodeid}: 테스트가 끝났는데 트랜잭션을 연 채 쉬는 세션 {len(rows)}개(끊음) — 다음 테스트 리셋을 막는다. "
        "세션을 닫거나(async with) 커밋/롤백해 주세요:\n" + "\n".join(lines),
        pytrace=False,
    )


@pytest.fixture(autouse=True)
def _no_idle_in_transaction_after_destructive_test(request):
    if request.node.get_closest_marker(_MARKER_NAME) is None:
        yield
        return
    yield
    url = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
    if url:
        check_no_idle_in_transaction(url, request.node.nodeid)


# story 5153 (PR 6293: test_5139 red on CI run 48176430712 — an «idle in transaction» session 18 s old, last statement `SELECT conversation_webhook_deliveries…`,
# left by a test that ran BEFORE it; nothing on the failing test said which). This is the NAMING step, not a fix: after every NON-destructive test that has
# a real database, ONE statement looks for sessions still «idle in transaction» on it; if some remain (after a 0.3 s second look, so a commit that is
# just crossing the wire is not named) ONE line is recorded — the test, each holder's statement and age, and the names of the `fire_and_forget` tasks
# still alive — and printed in the terminal summary of the run (it never fails a test, never ends a session). Tests that hold a transaction on purpose
# are named below and left out. Cost: one statement per test on one kept connection (measured in the PR text).
_IDLE_TX_NAMED_HOLDERS = (
    "tests/test_4752_account_delete_realdb.py",  # two owners deleting at once: the second waits on the first's row lock on purpose
    "tests/test_4791_sse_lease_postgres_realdb.py",  # an acquire that waits on the advisory lock on purpose
)
_IDLE_TX_SEEN: list[str] = []
_IDLE_TX_BASELINE: dict = {"sessions": set(), "ok": False}  # story 5246: {(pid, backend_start)} of every session the database had when the run began; ok = the look succeeded
_IDLE_TX_LAST_PIDS: list[int] = []  # the sessions the LAST `note_idle_in_transaction_after_test` named (story 5246: the guard ends them and fails the test)
_IDLE_TX_NAMED: set = set()  # (pid, transaction start) of every holder already named: a session that stays open is named ONCE, by the first test after which it was seen
_IDLE_TX_PROBE: dict = {"engine": None, "url": None}
_IDLE_TX_BOUND_S = 3  # connect and statement bound: a database that does not answer must not hold a test's teardown


def _idle_tx_probe_engine(url: str):
    from sqlalchemy.pool import StaticPool

    if _IDLE_TX_PROBE["engine"] is None or _IDLE_TX_PROBE["url"] != url:
        if _IDLE_TX_PROBE["engine"] is not None:
            _IDLE_TX_PROBE["engine"].dispose()
        from sqlalchemy.engine import make_url

        parsed = make_url(_sync_url(url))
        existing = parsed.query.get("options")  # a URL's own `options=` is kept and ours is added after it, not instead of it
        existing = " ".join(existing) if isinstance(existing, tuple) else (existing or "")
        _IDLE_TX_PROBE["engine"] = create_engine(
            parsed.difference_update_query(["options"]), poolclass=StaticPool, isolation_level="AUTOCOMMIT",
            connect_args={"connect_timeout": _IDLE_TX_BOUND_S, "options": f"{existing} -c statement_timeout={_IDLE_TX_BOUND_S * 1000}".strip()},
        )
        _IDLE_TX_PROBE["url"] = url
    return _IDLE_TX_PROBE["engine"]


def _idle_tx_rows(engine) -> list[tuple]:
    with engine.connect() as conn:
        return conn.execute(text(
            "SELECT pid, COALESCE(application_name, ''), state, xact_start::text, now() - state_change, left(regexp_replace(query, '\\s+', ' ', 'g'), 200) "
            "FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend' AND state LIKE 'idle in transaction%' ORDER BY pid"
        )).all()


def _session_identities(engine, pids: "list[int] | None" = None) -> set:
    """{(pid, backend_start)} — a connection's identity for the whole of its life (a pid alone can be reused, a transaction start changes with every transaction)"""
    with engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT pid, backend_start::text FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'"
        )).all()
    return {(r[0], r[1]) for r in rows if pids is None or r[0] in pids}


def _leftover_background_task_names() -> list[str]:
    try:
        from app.services import pg_pubsub

        return sorted({t.get_coro().__qualname__ for t in pg_pubsub._background_tasks if not t.done()})
    except Exception:  # noqa: BLE001 — naming must never be the thing that fails
        return []


def note_idle_in_transaction_after_test(url: str, nodeid: str, second_look_s: float = 0.3) -> str | None:
    """the line for one test (also recorded in `_IDLE_TX_SEEN`), or None when nothing is left open or the test is one that holds a transaction on purpose"""
    import time

    if any(nodeid.startswith(name) for name in _IDLE_TX_NAMED_HOLDERS):
        return None
    try:
        engine = _idle_tx_probe_engine(url)
        rows = [r for r in _idle_tx_rows(engine) if (r[0], r[3]) not in _IDLE_TX_NAMED]  # a holder named after an earlier test is not looked at (or waited for) again
        if rows:
            time.sleep(second_look_s)
            rows = [r for r in _idle_tx_rows(engine) if (r[0], r[3]) not in _IDLE_TX_NAMED]
    except Exception:  # noqa: BLE001 — a probe that cannot look says nothing and fails nothing
        return None
    if not rows:
        return None
    try:  # a session the database already had when the run began is not a test's (story 5246) — looked at by identity (pid + connection start)
        older = {pid for pid, started in _session_identities(engine, [r[0] for r in rows]) if (pid, started) in _IDLE_TX_BASELINE["sessions"]}
    except Exception:  # noqa: BLE001 — cannot tell whose the session is: say nothing, fail nothing, end nothing (it is looked at again after the next test)
        return None
    rows = [r for r in rows if r[0] not in older]
    if not rows:
        return None
    _IDLE_TX_NAMED.update((r[0], r[3]) for r in rows)
    _IDLE_TX_LAST_PIDS[:] = [r[0] for r in rows]
    holders = "; ".join(f"pid={pid} app={app!r} state={state} idle_for={idle_for} query={query[:120]!r}" for pid, app, state, _started, idle_for, query in rows)
    line = f"{nodeid} left {len(rows)} session(s) idle in transaction: {holders} | fire_and_forget tasks alive: {_leftover_background_task_names() or 'none'}"
    _IDLE_TX_SEEN.append(line)
    return line


_IDLE_TX_FAIL_SECOND_LOOK_S = 1.0  # the failing guard looks twice a second apart: a commit or a teardown that is still crossing the wire is not a leak


@pytest.fixture(scope="session", autouse=True)
def _idle_in_transaction_sessions_already_open_at_the_start_are_not_this_runs():
    """story 5246 — the guard below fails the test that LEFT a session. Every session the database already has when the run begins (an earlier run's leftover on a shared database, another
    process) is not this run's to blame or to end — recorded by identity (pid + connection start). If the look cannot be taken the guard goes back to naming only (it fails nothing and ends nothing)."""
    url = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
    _IDLE_TX_BASELINE["sessions"] = set()
    _IDLE_TX_BASELINE["ok"] = False
    if url:
        try:
            _IDLE_TX_BASELINE["sessions"] = _session_identities(_idle_tx_probe_engine(url))
            _IDLE_TX_BASELINE["ok"] = True
        except Exception:  # noqa: BLE001 — a probe that cannot look says nothing
            pass
    yield


@pytest.fixture(autouse=True)
def _name_an_idle_in_transaction_session_left_by_a_non_destructive_test(request):
    yield
    if request.node.get_closest_marker(_MARKER_NAME) is not None:
        return  # the destructive tests have their own guard above (and fail on it)
    url = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
    if url:
        line = note_idle_in_transaction_after_test(url, request.node.nodeid, second_look_s=_IDLE_TX_FAIL_SECOND_LOOK_S)
        if line is not None and _IDLE_TX_BASELINE["ok"]:  # without the run-start look the guard only names (above), it does not fail or end anything
            fail_on_idle_in_transaction(url, request.node.nodeid, line)


def fail_on_idle_in_transaction(url: str, nodeid: str, line: str) -> None:
    """story 5246 — the naming step (5153) became a failure: a session a test left idle in a transaction holds the vacuum horizon of the database for every test after it
    (test_5139's «≤ 12 buffers» was red twice, develop 12-21 and 12-25 — the holder was named in its failure text but the test that left it passed). The test that left it fails,
    by its own name, with the holder's last statement; the sessions named by THIS look are ended first so the next test is not held back (the destructive guard does the same).
    A session that could not be ended is said so in the failure."""
    pids = list(_IDLE_TX_LAST_PIDS)
    ended: list[int] = []
    try:
        engine = _idle_tx_probe_engine(url)
        with engine.connect() as conn:
            for pid in pids:
                if conn.execute(text("SELECT pg_terminate_backend(:pid)"), {"pid": pid}).scalar():
                    ended.append(pid)
    except Exception:  # noqa: BLE001 — ending them is best effort; the failure below is the point
        pass
    not_ended = [pid for pid in pids if pid not in ended]
    pytest.fail(
        f"story 5246 — {line} — ended: {ended or 'none'}" + (f" · COULD NOT END: {not_ended} (they stay open for the rest of the run)" if not_ended else "") +
        ". Close the session (`async with`) or commit/roll back; the conftest already awaits the test's background tasks (settle step), so what is left here is a connection still held after that",
        pytrace=False,
    )


def pytest_terminal_summary(terminalreporter):
    if _IDLE_TX_SEEN:
        terminalreporter.section("story 5153: tests that left a session idle in transaction")
        for line in _IDLE_TX_SEEN:
            terminalreporter.write_line(line)
    engine = _IDLE_TX_PROBE["engine"]
    if engine is not None:
        engine.dispose()
        _IDLE_TX_PROBE["engine"] = None


# story 8236bbc3: destructive_schema 마커 drift 자기표면화 가드(PO crux 게이트②, 2026-07-03).
# 마커 부여 자체는 수동이라(하드코딩 파일리스트와 동일 클래스의 drift 위험) 이 가드가 없으면
# "새 create_all/drop_all 테스트가 마커 없이 들어오면?" 질문에 "alembic-fresh-db job에서 공유
# DB를 오염시켜 무관한 다른 테스트가 연쇄 실패하는 간접 신호"로만 답할 수 있었다(실측: 파일 1개의
# 누락이 116건 연쇄 실패로 나타남 — loud하지만 원인 파일을 바로 못 짚는 혼란스러운 실패). 이
# 가드는 collection 시점에 AST로 create_all/drop_all 호출(`X.metadata.create_all` 형태 —
# `conn.run_sync(Base.metadata.create_all)`처럼 콜백으로 전달되는 경우도 Attribute 노드로 잡힘)을
# 정적 스캔해 마커 누락을 즉시·정확한 파일명으로 표면화한다(로컬 개발 시점에도 동일하게 발동 —
# CI까지 갈 필요도 없음).
#
# story #2643(2026-08-14, #3031 CI 사고 규명 중 디디 발견): 위 스캔은 SQLAlchemy ORM API
# 호출(`.create_all`/`.drop_all`)만 본다 — `sa.text("DROP TABLE ...")`처럼 raw SQL DDL을
# 문자열로 직접 실행하는 테스트는 같은 파괴력(alembic-migrated 공유 DB의 실 테이블을 DROP)을
# 가지면서도 이 정적 스캔을 완전히 피해간다. 그래서 아래 `_calls_raw_ddl_literal`을 추가해
# **함수 호출의 인자로 쓰인 문자열 리터럴**만 정밀 스캔한다(모든 문자열 상수를 스캔하면
# docstring/주석 프로즈가 "DROP TABLE"을 설명 목적으로 언급만 해도 오탐이 난다 — 실제로
# **실행되는** 문자열인지가 판별축). 동적 조립 문자열(f-string·`+`·`.format()`)은 여전히
# 못 본다 — AST 리터럴이 아니라서 값이 파싱 시점에 없다. 이 클래스는 의도적 잔여 사각으로
# 남긴다(값을 실행 없이 정적으로 복원하려면 별도 데이터-흐름 분석이 필요해 이 가드의 비용
# 대비 이득을 넘어선다) — 다음에 이 사각을 밟는 사람이 있다면 그게 그 판단이 틀렸다는
# 신호이니 그때 확장한다.
_DESTRUCTIVE_ATTRS = {"create_all", "drop_all"}
_MARKER_NAME = "destructive_schema"
_DDL_LITERAL_PATTERN = re.compile(r"\b(DROP|CREATE|TRUNCATE|ALTER)\s+TABLE\b", re.IGNORECASE)


_SQL_EXEC_CALL_NAMES = {"text", "execute"}


def _call_func_name(node: ast.Call) -> str | None:
    func = node.func
    if isinstance(func, ast.Attribute):
        return func.attr
    if isinstance(func, ast.Name):
        return func.id
    return None


def _calls_raw_ddl_literal(tree: ast.AST) -> bool:
    """`sa.text(...)`/`conn.execute(...)`(함수명이 정확히 "text" 또는 "execute"인 호출)의
    인자로 전달된 **문자열 리터럴**에 DDL 키워드가 있으면 True.

    ⚠️ 처음 버전은 "모든 함수 호출의 문자열 인자"를 봤다가 오탐을 냈다 — `@pytest.mark.xfail(
    reason="...CREATE TABLE 원문 인용...")`처럼 SQL을 실행하지 않고 **설명하는** 프로즈도
    어떤 호출의 키워드 인자이긴 하다(#2643 그라운딩 중 실측 발견, test_event1config_
    webhook_targets.py). 실제로 DB에 위험한 것은 "이 문자열이 SQL 실행 함수로 전달됐는가"
    뿐이므로 함수명을 text/execute로 좁혀 그 오탐을 없앤다 — docstring/주석은 애초에 호출의
    인자가 아니라서 안 걸리고, 이제 "호출은 됐지만 SQL 실행이 아닌" 경우도 안 걸린다."""
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or _call_func_name(node) not in _SQL_EXEC_CALL_NAMES:
            continue
        for arg in list(node.args) + [kw.value for kw in node.keywords]:
            if (
                isinstance(arg, ast.Constant)
                and isinstance(arg.value, str)
                and _DDL_LITERAL_PATTERN.search(arg.value)
            ):
                return True
    return False


def _calls_destructive_schema_api(filepath: Path) -> bool:
    try:
        tree = ast.parse(filepath.read_text(encoding="utf-8"))
    except (SyntaxError, OSError, UnicodeDecodeError):
        return False
    if any(
        isinstance(node, ast.Attribute) and node.attr in _DESTRUCTIVE_ATTRS
        for node in ast.walk(tree)
    ):
        return True
    return _calls_raw_ddl_literal(tree)


# story #3186 — trylast=True 필수(실측으로 발견한 함정): 이 훅이 기본 순서로 등록되면
# pytest 내장 -k/-m 디셀렉션 훅보다 **먼저** 불려 `items`가 아직 필터링 전 전체 8289건
# 그대로다. 그 상태로 아래 「혼합 수집 차단」을 재면 -m "not destructive_schema"를 명시해도
# (필터 적용 前 스냅샷을 보므로) 매번 오탐 차단된다 — CI 두 job(Backend pytest·backend-
# test-destructive) 자체가 못 돌 뻔한 실사고. trylast=True로 내장 디셀렉션 다음에 돌게
# 고정해 `items`가 최종 선택 결과를 반영하게 한다.
# story 4459 (Didi · Kadir 2026-10-01) — two ways one test file changed every later file in the same run. Alone each file was
# green; in a 115-file batch three tests failed, on develop too. Both guards make the file that does it RED, by name, instead
# of a far-away test failing for no reason.
#
# ① A test module that puts this tests/ directory on sys.path while it is imported (`sys.path.insert(0, Path(__file__).parent)`)
#   leaves it there for the whole run — and tests/mcp/ then shadows the installed `mcp` package (test_2188 failed with
#   «No module named 'mcp.types'» once test_deeplink_manifest_contract was collected). tests/ is a package: import through it
#   (`from tests.x import …`). Checked per collected module, so every such module is named, not only the first.
_TESTS_DIR = Path(__file__).resolve().parent
_SYS_PATH_LEAKERS: list[str] = []


@functools.lru_cache(maxsize=512)
def _resolved_path(p: str) -> Path | None:
    """sys.path entries resolved once each (the hook asks for every collected module — ~1500 a run)."""
    try:
        return Path(p).resolve()
    except (OSError, RuntimeError):
        return None


def _tests_dir_entries(path_list: list, tests_dir: Path) -> list:
    """The sys.path entries that are `tests_dir` (any spelling of it) — empty when it is not on the path."""
    return [p for p in path_list if p and _resolved_path(p) == tests_dir]


@pytest.hookimpl(hookwrapper=True)
def pytest_make_collect_report(collector):
    had = bool(_tests_dir_entries(sys.path, _TESTS_DIR))
    yield
    added = _tests_dir_entries(sys.path, _TESTS_DIR)
    if added and not had and isinstance(collector, pytest.Module):
        _SYS_PATH_LEAKERS.append(collector.nodeid)
        for p in added:  # take it off again, so the next module is judged on its own (the run stops below anyway)
            while p in sys.path:
                sys.path.remove(p)


def _sys_path_leak_error(leakers: list) -> str | None:
    if not leakers:
        return None
    return (
        "these test modules put the tests/ directory on sys.path while being imported (story 4459) — it stays for the whole "
        "run, and tests/mcp/ then shadows the installed `mcp` package (and any other name under tests/ shadows its "
        "namesake) for every later file. tests/ is a package: import through it (`from tests.<module> import …`) and drop "
        "the sys.path line:\n" + "\n".join(sorted(set(leakers)))
    )


# ② A test that replaces app.core.config's settings object (`importlib.reload(app.core.config)`, or assigning a new Settings to
#   the module) and does not put the old one back: every module imported before keeps reading the old object, while later tests
#   patch the new one (test_3815_youtube_publish failed only after test_3744 reloaded the config each test). Patch fields on the
#   one object with monkeypatch.setattr(settings, …) instead. The swap is undone here so it cannot spread, and that test errors.
def _settings_swap_error(module_before, settings_before, module_now, settings_now, nodeid: str) -> str | None:
    if module_now is module_before and settings_now is settings_before:
        return None
    return (
        f"{nodeid} replaced app.core.config's settings object and did not put it back (story 4459) — modules imported before "
        "keep the old one, so later files read stale values. Patch the existing object: monkeypatch.setattr(settings, "
        "\"field\", value) (undone after the test). The old object was put back here."
    )


@pytest.fixture(autouse=True)
def _settings_object_stays(request):
    # only watched when already loaded — never imported from here: a guard that loads app.core.config before every test would
    # blind the env-drift check that proves its script runs without the backend's packages (Kadir 4879 — a planted
    # `import app.core.config` went green)
    module_before = sys.modules.get("app.core.config")
    if module_before is None:
        yield
        return
    settings_before = getattr(module_before, "settings", None)
    yield
    error = _settings_restore_if_swapped(module_before, settings_before, request.node.nodeid)
    if error:
        pytest.fail(error, pytrace=False)


def _settings_restore_if_swapped(module_before, settings_before, nodeid: str, modules: dict | None = None) -> str | None:
    """After a test: if app.core.config (or its settings object) is not the one from before, put the old one back and say so."""
    modules = sys.modules if modules is None else modules
    module_now = modules.get("app.core.config")
    error = _settings_swap_error(module_before, settings_before, module_now, getattr(module_now, "settings", None), nodeid)
    if error:
        modules["app.core.config"] = module_before
        module_before.settings = settings_before
    return error


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(items: list) -> None:
    leak = _sys_path_leak_error(_SYS_PATH_LEAKERS)  # story 4459 ① — before anything runs
    if leak:
        raise pytest.UsageError(leak)
    checked: dict[Path, bool] = {}
    violations: set[str] = set()
    for item in items:
        filepath = Path(str(item.fspath))
        if filepath not in checked:
            checked[filepath] = _calls_destructive_schema_api(filepath)
        if checked[filepath] and _MARKER_NAME not in {m.name for m in item.iter_markers()}:
            violations.add(str(filepath))
    if violations:
        raise pytest.UsageError(
            "다음 테스트 파일이 Base.metadata.create_all/drop_all 또는 raw SQL DDL 리터럴"
            "(DROP/CREATE/TRUNCATE/ALTER TABLE, story #2643)을 호출하지만 "
            f"@pytest.mark.{_MARKER_NAME} 마커가 없습니다(alembic-migrated 공유 DB를 오염시켜 "
            "무관한 테스트를 연쇄 실패시킬 수 있음 — story 8236bbc3/#2643). 파일 최상단에 "
            f"`pytestmark = pytest.mark.{_MARKER_NAME}` 를 추가하세요:\n"
            + "\n".join(sorted(violations))
        )

    # story #3186(2026-08-28, 카디르 QA·PO 처방) — «혼합 수집 차단» 게이트. 실사고 그라운딩:
    # destructive_schema 테스트는 실행 직전 _reset_schema_for_destructive_tests(위)가
    # `DROP SCHEMA public CASCADE`로 전체 스키마를 지우고 **재마이그레이션 없이** 둔다(그
    # 테스트 자신이 파일 안에서 스스로 create_all/drop_all 하는 걸 전제) — 이게 non-destructive
    # 테스트와 **같은 세션**에 섞여 수집되면, destructive 항목 하나가 실행된 뒤로 나머지 전부가
    # "relation ... does not exist"로 연쇄 FAIL한다(실측: `-k realdb`만으로 광범위 수집 시
    # 1058건 연쇄실패, `-m "not destructive_schema"`로 정확히 배제하면 0건 — 원인은 seed
    # 헬퍼가 아니라 이 혼합 수집이었다, 스토리 본문 정정 기록 참조).
    #
    # 처방(PO 확定 2026-08-28) — README 경고문(안 읽은 사람을 못 막는다)도, 리셋 후 자동
    # 재마이그레이션(«지원할 이유 없는 실행 모드»를 비싸게 지원하는 과투자)도 아니라, 지원
    # 안 하는 모드 자체를 **수집 시점에 즉시 거부**한다 — 조용한 대량 오염을 시끄러운 즉시
    # 실패로 바꾼다. CI의 두 job(Backend pytest=`-m "not destructive_schema"`·
    # backend-test-destructive=파일별 격리)은 태생적으로 이 조건에 걸리지 않는다(항상 한쪽만
    # 선택) — 이 가드가 실제로 막는 것은 로컬에서 마커 없이 광범위하게(`-k` 등) 실행하는
    # 바로 그 위험한 패턴이다.
    destructive_items = [i for i in items if i.get_closest_marker(_MARKER_NAME) is not None]
    non_destructive_items = [i for i in items if i.get_closest_marker(_MARKER_NAME) is None]

    # story #4153/#4152 후속(CI·소형, 페드루 PO 確定 2026-09-22) — pytest-timeout 전역
    # 상한(pyproject.toml [tool.pytest.ini_options] timeout=30)이 destructive_schema
    # 파일마다 붙는 파일별 완전 격리(fresh DB·마이그레이션 replay 등)를 전제하지 않는다 —
    # 정상적으로 30초를 넘는 파일(예: test_3804_prod_promotion_bridge_0354a.py의 60-
    # 마이그레이션 replay+pg_dump 스키마 대조, 등재 weight 85.0s)이 러너 부하 없이도
    # 매번 하드킬됐다(PR#4381 shard6 run, 10:31:44Z 실측 — "Failed: Timeout (>30.0s)
    # from pytest-timeout", 그 파일에 자기 timeout 마커도 backend/tests 전체에 per-test
    # 오버라이드 선례도 0). 처방은 지목 파일 하나가 아니라 destructive_schema 클래스
    # 전체로 — 자기 자신의 `@pytest.mark.timeout(...)`이 없는 항목에만 상한을 210초로
    # 올린다(관측 최댓값 83s × 2.5 — #4152 ABSOLUTE_SLOW_MULTIPLIER와 같은 배수, 새
    # 매직넘버 발명 0). 파일이 자기 자신의 timeout 마커를 이미 명시하면(더 좁게든
    # 넓게든) 그 값을 그대로 존중한다(덮어쓰지 않는다).
    _DESTRUCTIVE_SCHEMA_DEFAULT_TIMEOUT_SEC = 210
    for item in destructive_items:
        if item.get_closest_marker("timeout") is None:
            item.add_marker(pytest.mark.timeout(_DESTRUCTIVE_SCHEMA_DEFAULT_TIMEOUT_SEC))

    if destructive_items and non_destructive_items:
        destructive_files = sorted({str(Path(str(i.fspath))) for i in destructive_items})
        preview = destructive_files[:5]
        more = f" 외 {len(destructive_files) - 5}개 파일" if len(destructive_files) > 5 else ""
        raise pytest.UsageError(
            f"destructive_schema 마커 테스트 {len(destructive_items)}건과 non-destructive 테스트 "
            f"{len(non_destructive_items)}건이 같은 세션에 함께 수집됐습니다 — 지원하지 않는 실행 "
            "모드입니다(story #3186 실사고: destructive 테스트가 DROP SCHEMA로 공유 스키마를 "
            "지운 뒤 재마이그레이션 없이 두어, 이후 모든 non-destructive 테스트가 "
            "'relation ... does not exist'로 연쇄 실패합니다).\n"
            "올바른 실행법 — 둘 중 하나만 선택하세요:\n"
            '  · non-destructive만: uv run pytest -m "not destructive_schema" ...\n'
            "  · destructive만(파일별 독립 신선 DB 권장): uv run pytest -m destructive_schema ...\n"
            f"이번 수집에 섞인 destructive 파일{more}:\n" + "\n".join(preview)
        )

    # story #3330(PR#3711) — `_dispose_global_engine_for_non_destructive_tests`(위)를
    # non-destructive **async** 테스트에만 collection 시점에 주입한다. `autouse=True`로
    # 직접 걸면 sync 테스트도 이 async fixture를 "요청"한 것으로 잡혀 pytest-asyncio
    # strict 모드가 fixture 본문 진입 前에 `PytestRemovedIn9Warning`을 던진다(story
    # #2662의 서브프로세스 메타테스트가 이 경고로 진단 출력 형태가 깨져 실측 발견) —
    # sync 테스트는 이 fixture를 아예 몰라야 한다. `inspect.iscoroutinefunction`으로
    # "실행 시점에 걸러도" 이미 늦으므로(경고는 dispatch 시점에 남), collection
    # 시점의 `item.fixturenames` 주입만이 sync 테스트를 완전히 비켜간다.
    # story #4395 — 아래 destructive 쪽과 같은 까닭으로 anyio 테스트는 dispose도 테스트 루프 안에서(fixture는 pytest-asyncio 루프라
    # anyio 루프의 연결을 다른 루프에서 닫다 «Future attached to a different loop»로 못 닫고 남겼다).
    for item in non_destructive_items:
        test_func = getattr(item, "function", None)
        if not inspect.iscoroutinefunction(test_func):
            continue
        if item.get_closest_marker("anyio") is not None:
            item.obj = _in_test_loop(item.obj, _dispose_global_engine, TEST_LOOP_DISPOSE_MARK)
        else:
            item.fixturenames.append("_dispose_global_engine_for_non_destructive_tests")
    # story #4395 — destructive async 테스트엔 drain → dispose. 파일별 `_dispose_global_engine_after_test`에 기대지 않는다.
    # drain은 **테스트와 같은 루프**에서 돌아야 한다: `asyncio_mode = "auto"`라 async fixture는 pytest-asyncio 루프에서 도는데
    # `@pytest.mark.anyio` 테스트는 anyio 루프에서 돈다 — fixture로 걸면 다른 루프를 보고(남은 작업 0), anyio가 자기 루프를 닫으며
    # 연결 초기화 중이던 배경 작업을 취소해 서버에 idle in transaction을 남겼다(test_2985 · CI run 36947226511 shard 8 · 로컬 10판 중
    # 5판). anyio 테스트는 테스트 함수를 감싸 그 코루틴의 마지막 단계로 drain한다.
    for item in destructive_items:
        test_func = getattr(item, "function", None)
        if not inspect.iscoroutinefunction(test_func):
            continue
        if item.get_closest_marker("anyio") is not None:
            item.obj = _in_test_loop(item.obj, drain_global_background_work, TEST_LOOP_DRAIN_MARK)
        else:
            item.fixturenames.append("_drain_and_dispose_global_engine_for_destructive_tests")


# ─────────────────────────────────────────────────────────────────────────────
# story #2662 — create_all() 격리 테스트의 "model 미등재" 실패는 원인을 안 가리킨다
# (`relation "X" does not exist`만 뜨고 "app.models.Y 임포트 누락"이라곤 안 나온다). PR
# #3067(#2631) 실측: 이 클래스가 «한 PR 안에서» 세 라운드 재발했다 — ①카디르 QA 8파일
# ②디디 grep 스윕 +4(HTTP/override 간접 경로) ③CI 재실패 +9(workflow_line_config·
# workflow_sla_processor·workflow_parallel_approval 경유 — grep이 간접 호출을 구조적으로
# 못 본다) = 총 21파일 수기 임포트. 처방은 "실행 시점 검출"이 정합(디디 방법 교훈 — 128파일
# 전수 실행이 grep을 이겼다).
#
# ⛔ⓐ(conftest가 app.models 전체를 벌크 임포트) 기각 — story #2201(2026-07-28) 실측: 그
# 시도가 기준선 16~17분짜리 job을 25분 타임아웃(25m15s CANCELLED)으로 밀어냈다(그때
# 101개 destructive_schema 파일 × 파일당 create_all/drop_all 오버헤드가 모델 1개 추가당
# 누적). 지금은 그 파일 수가 128개로 더 늘었다 — 같은 시도를 다시 하면 그 비용은 줄어들
# 이유가 없고 오히려 더 클 것이다(파일당 오버헤드 × 더 많은 파일). 재측정 없이도 그 판정은
# 그대로 유효하다.
#
# ⓑ(이 가드) 채택 — 실행 시점에 "relation X does not exist" 실패를 가로채, app/models/*.py
# 정적 스캔(AST, import 없음 — 스캔 자체가 아무 모델도 안 불러온다)으로 만든 "테이블명→
# 모듈 경로" 레지스트리에서 X를 찾아 "app.models.Y 임포트 누락"으로 진단을 리포트 section에
# 붙인다. 정상 경로(테스트 통과)엔 오버헤드 0 — 실패했을 때만 사후에 도는 진단이라 CI 시간
# 예산에 영향이 없다(ⓐ가 겪은 바로 그 트레이드오프를 구조적으로 피한다).
# ─────────────────────────────────────────────────────────────────────────────
_MISSING_RELATION_RE = re.compile(r'relation "([a-zA-Z_][a-zA-Z0-9_]*)" does not exist')
_TABLENAME_REGISTRY_CACHE: dict[str, str] | None = None


def _build_tablename_to_module_registry() -> dict[str, str]:
    """app/models/*.py를 AST로 정적 스캔해 `__tablename__ = "..."` 리터럴을 전부 모아
    테이블명→dotted 모듈 경로 맵을 만든다. import를 하나도 안 하므로(파일을 읽어 파싱만
    한다) 이 스캔 자체는 Base.metadata에 아무것도 등록하지 않는다 — 등재 여부를 재는 잣대와
    스캔 행위가 서로 안 섞인다.

    ⚠️models_dir을 `Path(__file__).parent.parent`(이 conftest.py 자신의 파일 위치 기준
    상대경로)로 잡으면 안 된다 — story #2662 AC2 pytester 양성대조가 이 conftest.py를
    격리 실행 디렉터리로 «복사»해서 돌리는데, 그러면 `__file__`이 복사된 위치를 가리켜
    `parent.parent`가 엉뚱한 디렉터리가 된다(실측: 레지스트리가 통째로 빈 채로 조용히
    무동작했다 — 파일 위치에 의존하는 설계 자체가 함정이었다). `importlib.util.find_spec`
    로 `app.models` 패키지의 실제 위치만 해소한다(import 실행 없음 — spec 탐색만, 그래서
    "스캔이 아무것도 등록 안 한다"는 위 전제가 그대로 유지된다) — conftest.py가 어디
    있든(원본이든 복사본이든) sys.path/PYTHONPATH가 가리키는 실제 `app` 패키지 위치로
    정확히 해소된다."""
    import importlib.util

    try:
        spec = importlib.util.find_spec("app.models")
    except ModuleNotFoundError:
        # find_spec("app.models")는 부모 패키지 "app" 자체가 sys.path 어디에도 없으면
        # None이 아니라 ModuleNotFoundError를 던진다(문서화된 동작) — 이 함수는 실패 경로
        # 진단용 보조 도구일 뿐이라, 여기서 죽으면 진단 하나 놓치는 정도가 아니라 pytest
        # 실행 자체가 INTERNALERROR로 죽는다(실측: 이 case를 놓쳐 setup-phase 양성대조가
        # 크래시). 진단을 못 붙이는 것과 테스트 러너를 죽이는 것은 전혀 다른 심각도다.
        return {}
    if spec is None or not spec.submodule_search_locations:
        return {}
    models_dir = Path(next(iter(spec.submodule_search_locations)))
    registry: dict[str, str] = {}
    for filepath in sorted(models_dir.glob("*.py")):
        if filepath.name == "__init__.py":
            continue
        try:
            tree = ast.parse(filepath.read_text(encoding="utf-8"))
        except (SyntaxError, OSError, UnicodeDecodeError):
            continue
        module_name = f"app.models.{filepath.stem}"
        for node in ast.walk(tree):
            if not isinstance(node, ast.Assign):
                continue
            if not any(isinstance(t, ast.Name) and t.id == "__tablename__" for t in node.targets):
                continue
            if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                registry[node.value.value] = module_name
    return registry


def _diagnose_missing_relation_error(exc: BaseException) -> str | None:
    """실패 원인이 "미등재 모델의 테이블 참조"로 보이면 진단 문구를, 아니면(레지스트리에
    없는 테이블명 — 오타·다른 원인 등) None을 반환한다. 예외 체인(__cause__/__context__)
    전체를 훑는다 — asyncpg의 실제 UndefinedTableError는 SQLAlchemy 래퍼 예외의 __cause__로
    들어 있는 경우가 흔하다."""
    chain: list[str] = []
    cur: BaseException | None = exc
    seen: set[int] = set()
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        chain.append(str(cur))
        cur = cur.__cause__ or cur.__context__
    m = _MISSING_RELATION_RE.search("\n".join(chain))
    if not m:
        return None
    table_name = m.group(1)
    global _TABLENAME_REGISTRY_CACHE
    if _TABLENAME_REGISTRY_CACHE is None:
        _TABLENAME_REGISTRY_CACHE = _build_tablename_to_module_registry()
    module_name = _TABLENAME_REGISTRY_CACHE.get(table_name)
    if module_name is None:
        return None
    return (
        f'[story #2662 진단] relation "{table_name}" does not exist — 원인 추정:\n'
        f"  {module_name} 이 이 테스트의 create_all() 이전에 임포트되지 않았다\n"
        f"  (모델 클래스는 실재하지만 Base.metadata에 등록 안 됨 — #2201 후속 미등재 모듈일\n"
        f"   가능성이 높다. app.models 벌크 import에도 이 모듈이 없을 수 있다).\n"
        f"  해소: 이 파일의 _session()/create_all 헬퍼에 다음 줄을 추가할 것:\n"
        f"      import {module_name}  # noqa: F401"
    )


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    """story #2662 — destructive_schema 테스트가 "relation X does not exist"로 실패하면
    report.sections에 진단을 덧붙인다(longrepr 자체는 안 건드림 — 원 트레이스백 그대로 보존,
    섹션은 pytest 표준 확장점이라 `-rA`/터미널 요약에 자동으로 실린다). 이 마커가 없는
    테스트나 이 패턴에 안 걸리는 실패는 완전히 무영향(early return).

    PO AC 리뷰(2026-08-15) 실측: 21파일 사례의 지배 패턴은 `@pytest.fixture`가 아닌 평
    async 헬퍼(`_wfc_session`류)를 테스트 본문에서 직접 await하는 것 — create_all 실패가
    setup이 아니라 "call" 단계로 떨어진다(fixture 장식 케이스는 21건 중 1건뿐). 그래도
    fixture-데코레이트된 create_all 헬퍼를 쓰는 미래 테스트를 위해 setup 단계도 커버한다
    (call만으로는 놓치는 축이 실재 — 가드가 못 잡는 것을 방치하지 않는다)."""
    outcome = yield
    report = outcome.get_result()
    if report.when not in ("call", "setup") or not report.failed or call.excinfo is None:
        return
    if item.get_closest_marker(_MARKER_NAME) is None:
        return
    diagnosis = _diagnose_missing_relation_error(call.excinfo.value)
    if diagnosis:
        report.sections.append(("story #2662: missing model import 진단", diagnosis))


@pytest.fixture(autouse=True)
def _guard_global_shutdown_event_leak(request):
    """story #3580(페드루 PO 確定 2026-09-06, #3942 CI 실사고 근본원인) —
    `app.core.shutdown.shutdown_event`는 프로세스 전역 asyncio.Event다. SSE 스트림
    테스트가 이걸 set()해 즉시-종료를 실측한 뒤 자기 정리(reset_shutdown_event())를
    모든 경로(예외·타임아웃 포함)에서 못 돌리고 끝나면, 같은 pytest 프로세스에서
    이어 도는 «무관한» 다음 SSE 스트림 테스트가 시작하자마자 shutdown_reconnect로
    오판된다 — 실제 CI 원본 실측(run 34037169656): 피해자 테스트의 타임라인이
    `heartbeat@+0.006s, sync_status@+0.006s, shutdown_reconnect@+0.006s`(시작하자마자
    셧다운) — 원인은 그 앞에 돈 테스트가 남긴 오염이지 피해자 자신의 결함이 아니었다.

    처방 — 설정(이 테스트 시작 前) 한 시점만 지킨다: 이미 set돼 있으면(이전 테스트의
    오염 상속) 조용히 reset해 이 테스트를 깨끗한 상태에서 시작시킨다(피해자를 만들지
    않는다). 상속받은 오염이었다는 사실은 경고 로그로만 남긴다.

    ⛔종료 시점(teardown) 검사 — "테스트가 끝났는데 여전히 set이면 그 테스트가
    범인" — 은 **처음엔 넣었다가 실측으로 되돌렸다**: `app/main.py:61,163`(lifespan
    startup=reset·shutdown=set) 그대로, `with TestClient(app) as c:` 블록을 정상
    종료하는 **모든** 테스트가 그 자체로 실 lifespan shutdown을 타 이 이벤트를
    "정상적으로" set한 채 끝난다(다음 lifespan startup의 reset을 기다리는 게 설계
    그대로 — 실 프로덕션 그래스풀 셧다운과 동일 신호). 이건 버그가 전혀 아닌데,
    teardown 검사를 넣었더니 그런 완전히 무고한 테스트(`test_heartbeat_disconnect_
    check_clears_connection` 등)가 새로 FAIL/ERROR 나는 걸 로컬에서 직접 재현했다
    (이 fixture를 no-op으로 바꾸면 사라짐 — 원인 이 fixture로 특정 확認). "여전히
    set"이라는 신호 하나로는 «이 테스트가 수동 set()을 잊고 안 지웠다»와 «이 테스트의
    TestClient(app) lifespan이 정상적으로 셧다운을 신호했다»를 구조적으로 구분할
    수 없다 — 그래서 teardown-시점 자동 「범인 지목」은 안전하게 구현이 안 된다고
    판단, 설정-시점 방어(피해자 보호)만 남긴다. 수동 set() 4자리(test_c4c72eb1_sse_
    shutdown_aware.py·test_eventbus_s2.py·test_eventbus_s3.py·test_s20.py)는 각
    파일에서 개별로 finally 순서를 하드닝했다(그 reset이 다른 cleanup 코드보다
    먼저/독립적으로 돌게)."""
    import logging

    from app.core import shutdown as shutdown_module

    if shutdown_module.shutdown_event.is_set():
        logging.getLogger(__name__).warning(
            "%s 시작 前 app.core.shutdown.shutdown_event가 이미 set — 이전 테스트가 "
            "남긴 오염으로 판단해 reset 후 진행(이 테스트는 피해자로 취급, 실패 처리 안 함)",
            request.node.nodeid,
        )
    # story 4687(까디르 2선 실측) — «set 오염»만이 아니라 «루프 묶임» 오염도 막는다: asyncio.Event는 `.wait()`가 처음 Future를
    # 만든 순간 그 시점의 실행 루프에 영구히 묶인다(shutdown.py 주석). 전역 단일 인스턴스를 SSE 스트림 시험이 자기 anyio 루프에서
    # `.wait()`하고(events.py/agent_gateway.py의 shutdown_wait_task) 끝나면, 그 닫힌 루프에 묶인 채 남아 — 다음 시험(다른 루프)의
    # 스트림이 같은 Event를 기다리다 `RuntimeError: ... is bound to a different event loop`(«Task exception was never retrieved»)로
    # 죽는다. 순서 의존(2143 → 4565[revoked] · 단독은 초록 · CI 셔플에서 언제든). set 여부와 무관하게 «매 시험을 새 · 묶이지 않은
    # Event로 시작»시킨다 — 피해자 보호(설정 시점 방어, 위 처방과 같은 결). 앱 코드·시험 단언은 그대로.
    shutdown_module.reset_shutdown_event()
    yield


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def org_id() -> uuid.UUID:
    return uuid.uuid4()


@pytest.fixture
def dns_stub(monkeypatch):
    """story e4fc29fa(조각④·⑤ 발견·즉시수정) — `destination_url_safety.py::
    assert_destination_url_safe`가 실 DNS를 해석한다(SSRF 방지 "해석 시점" 검사) —
    그래서 이 헬퍼를 쓰는 wordpress/webhook 어댑터·connection-creation 단위 테스트는
    가짜 도메인(예: customer-blog.example.com)을 실 네트워크 없이 결정적으로 다뤄야
    한다.

    `socket.getaddrinfo` 자체가 아니라 `destination_url_safety.py::_resolve_host`
    (그 모듈만의 얇은 간접 참조)를 patch한다 — 처음엔 `socket.getaddrinfo`를 바로
    patch했었는데, 그건 **프로세스 전역**이라 같은 테스트가 real Postgres도 함께
    쓰면(connection-creation 테스트가 그렇다) asyncpg의 내부 호스트 해석까지 오작동해
    DB 커넥션 타임아웃으로 죽었다(실측 확認, 조각⑤에서 발견).

    기본은 모든 호스트를 안전한 공인 IP(8.8.8.8 — private/reserved/loopback/link-local
    전부 아님, Google DNS)로 매핑한다. `dns_stub.map("host", "10.0.0.1")`로 특정
    호스트만 사설/loopback 등 위험 IP로 오버라이드해 차단 경로를 테스트할 수 있다."""
    import socket as socket_mod

    from app.services import destination_url_safety as _url_safety_mod

    mapping: dict[str, str] = {}

    def _fake_resolve_host(host, port):
        ip = mapping.get(host, "8.8.8.8")
        return [(socket_mod.AF_INET, socket_mod.SOCK_STREAM, 6, "", (ip, port or 0))]

    monkeypatch.setattr(_url_safety_mod, "_resolve_host", _fake_resolve_host)

    class _DNSStubController:
        def map(self, host: str, ip: str) -> None:
            mapping[host] = ip

    return _DNSStubController()


def override_db_and_read(app, provider) -> None:
    """story #2451(§6 Phase3): DB 세션 오버라이드 «root fix» — get_db 하나만 걸고
    get_read_db 는 잊는 클래스의 회귀가 A1(사후 12건)·A2(사전 스윕에도 legacy alias
    `/api/v2/epics`=goals.router 재마운트를 놓쳐 test_epics.py CI 7건 red, 카디르 QA
    2026-08-04) 두 번 났다 — path-string grep 스윕은 «신규 경로만 잡고 dual-mount
    legacy alias 는 구조적으로 못 본다»는 게 근본 원인.

    처방: get_db 오버라이드를 다는 자리는 이 헬퍼 하나만 거치게 해 get_read_db 를
    «구조적으로» 못 빠뜨리게 한다 — 어떤 path/alias 로 들어오든(라우터가 여러 prefix로
    재마운트되든) 이 두 dependency key 가 항상 같은 provider 를 가리키므로 «놓칠 수
    없다」. 세션 생성 로직(커밋/롤백 유무 등)은 파일마다 달라 통일하지 않는다 — provider
    콜러블 자체를 받아 두 key 에 동일하게 건다."""
    from app.dependencies.database import get_db, get_read_db

    app.dependency_overrides[get_db] = provider
    app.dependency_overrides[get_read_db] = provider


@pytest.fixture
def project_id() -> uuid.UUID:
    return uuid.uuid4()


class FakeAsyncSessionCtx:
    """story #2459(§6 봉합①): get_current_user/get_verified_org_id/get_project_scoped_org_id가
    이제 요청-수명 Depends(get_db) 대신 함수 내부 `async with async_session_factory()` 단명
    세션을 쓴다 — FastAPI dependency_overrides로는 이걸 가로챌 수 없다(Depends 그래프를 안
    타므로). 이 함수들을 직접 호출하는 테스트는 대신 이 패턴으로 패치한다:

        with patch.object(auth, "async_session_factory", return_value=FakeAsyncSessionCtx(mock_db)):
            result = await get_verified_org_id(auth=..., x_org_id=..., x_project_id=..., request=...)

    (test_sse_conn_leak.py의 _FakeSession과 동형 — 여러 파일이 필요로 해 conftest로 공용화.)
    """

    def __init__(self, session):
        self._session = session

    async def __aenter__(self):
        return self._session

    async def __aexit__(self, *exc):
        return False


@pytest.fixture
def mock_session() -> AsyncMock:
    session = AsyncMock()
    session.add = MagicMock()
    session.flush = AsyncMock()
    session.refresh = AsyncMock()
    session.delete = AsyncMock()
    session.execute = AsyncMock()
    return session


@pytest.fixture
def auth_ctx(org_id: uuid.UUID) -> MagicMock:
    ctx = MagicMock()
    ctx.user_id = str(uuid.uuid4())
    ctx.email = "test@example.com"
    ctx.claims = {"app_metadata": {"org_id": str(org_id), "role": "admin"}}
    return ctx


@pytest.fixture(autouse=True)
def _seat_recheck_for_made_up_principals(monkeypatch):
    """story #4774 — a PERSON's open connection (the SSE stream, the WebSocket, the A2A streaming reply) now asks for the person's seat again (`stream_access.SeatRecheck`). A test that
    hands the app a made-up user with `app.dependency_overrides[get_current_user]` (or its streaming variant) has no `org_members` row for it, and it is about the connection's
    behaviour, not about who may stay — so for exactly that case the seat question is answered «still seated». A test that does not override the principal keeps the real judgement;
    it is pinned on a real PG in tests/test_4774_open_connections_recheck_realdb.py."""
    from app.dependencies import auth as auth_module
    from app.services import stream_access

    original = stream_access.person_seat_revoked_db

    async def _check(user_id, org_id):
        from app.main import app

        if auth_module.get_current_user in app.dependency_overrides or auth_module.get_current_user_streaming in app.dependency_overrides:
            return None
        return await original(user_id, org_id)

    monkeypatch.setattr(stream_access, "person_seat_revoked_db", _check)


@pytest.fixture
async def test_client(mock_session: AsyncMock, auth_ctx: MagicMock):
    """AsyncClient with mocked DB session + auth. Clears dependency_overrides on teardown."""
    from app.dependencies.auth import get_current_user
    from app.dependencies.database import get_db, get_read_db
    from app.main import app

    async def _override_db():
        yield mock_session

    async def _override_auth():
        return auth_ctx

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_read_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_auth

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client

    app.dependency_overrides.clear()


async def _team_members_is_view(session) -> bool:
    """story #4070 — `team_members`가 실 스키마의 VIEW(마이그 0088)인지 disposable
    schema(`Base.metadata.create_all()`)의 평문 테이블인지는 스키마마다 갈린다.
    `pg_class.relkind`('v'=view, 'r'=ordinary table)로 실측해 분기 — 파일마다 손으로
    다르게 심어온 것(story #4083이 반대편 증상, #4070이 이쪽 증상을 겪음)이 이 클래스의
    근본원인이라 «재는 코드 하나»로 합친다."""
    from sqlalchemy import text

    # relkind은 postgres "char" 유사타입 — asyncpg가 str이 아니라 bytes(b'v')로 돌려줘
    # 드라이버에 따라 비교가 조용히 항상 False가 나는 함정이 있다(실측 확認, #4070).
    # ::text 캐스트로 드라이버 무관하게 str을 강제.
    relkind = (await session.execute(
        text("SELECT relkind::text FROM pg_class WHERE relname = 'team_members'")
    )).scalar_one_or_none()
    return relkind == "v"


async def seed_org_with_human_owner(session, *, slug: str, org_name: str = "Org"):
    """story #4070 — org+project+human owner(OrgMember) 시드 + `team_members` 투영 보장을
    스키마 형상 무관하게 한 자리에서 처리한다. `_seed_org_with_owner` 복붙 사본이 파일마다
    schema shape(view vs table)을 다르게 가정해 산발적으로 깨진 것(test_4044 FK위반·#4083의
    반대편 VIEW insert 실패)이 근본원인 — 이 헬퍼가 SSOT.

    - disposable schema(`create_all()`, `team_members`=평문 테이블): test_4050 선례대로
      `TeamMember(id=owner_member.id, type="human", ...)` 미러 행을 직접 심는다.
    - 실 마이그 스키마(`team_members`=VIEW, human 분기는 `members ⋈ project_access`):
      `Member(type="human", id=owner_member.id)` + `ProjectAccess(member_id=owner_member.id,
      permission="granted", role="owner")`를 심어 뷰 투영 조건을 재현한다(#4083의 agent용
      3-write 앵커와 동형 원리, human 축).

    반환 = (org_id, project_id, owner_member_id) — 기존 `_seed_org_with_owner` 시그니처와
    동일해 drop-in 교체 가능."""
    from app.models.organization import Organization
    from app.models.project import OrgMember, Project

    org = Organization(id=uuid.uuid4(), name=org_name, slug=slug)
    session.add(org)
    await session.commit()
    project = Project(id=uuid.uuid4(), org_id=org.id, name="P")
    session.add(project)
    owner_member = OrgMember(id=uuid.uuid4(), org_id=org.id, user_id=uuid.uuid4(), role="owner")
    session.add(owner_member)
    await session.commit()

    if await _team_members_is_view(session):
        from app.models.member import Member
        from app.models.project_access import ProjectAccess

        # user_id=None — 기존 `_seed_org_with_owner` 관례(OrgMember.user_id=uuid.uuid4(),
        # 매칭 User 행 없음)를 그대로 잇는다. OrgMember.user_id는 FK가 없어 무방하지만
        # Member.user_id는 users.id FK라 그 임의값을 그대로 넣으면 위반 — 뷰의 human
        # 분기는 JOIN/WHERE에 user_id를 쓰지 않으므로 None이어도 투영에 영향 없다.
        session.add(Member(
            id=owner_member.id, org_id=org.id, type="human", user_id=None,
            name="org owner",
        ))
        await session.commit()
        # org_member_id=owner_member.id — 0075 마이그 코멘트("project_access.member_id=
        # org_member_id")가 서술하는 실 프로덕션 형상 그대로(휴먼은 두 id가 같다, agent는
        # org_member 행이 아예 없어 NULL).
        session.add(ProjectAccess(
            id=uuid.uuid4(), project_id=project.id, org_member_id=owner_member.id,
            member_id=owner_member.id, permission="granted", role="owner",
        ))
        await session.commit()
    else:
        from app.models.team import TeamMember

        session.add(TeamMember(
            id=owner_member.id, org_id=org.id, project_id=project.id, type="human",
            name="org owner", is_active=True,
        ))
        await session.commit()

    return org.id, project.id, owner_member.id


async def grant_org_projects(session, org_id, *, user_id=None, agent_member_id=None) -> None:
    """story #4351 — 테스트 호출자에게 그 org의 **지금 있는** 프로젝트 전부 접근 grant(`accessible_project_ids_in_org`가 보는 축 그대로).

    project 필터 없는 목록 · 단건이 caller 접근 가능 프로젝트로 좁혀지면서(SEC-S8), org 전체 공개를 전제로 grant 없이 쓰인 기존 테스트의
    시드에 이 한 줄을 더한다 — 단언은 그대로. 사람(user_id) = org_member 경유 grant. 에이전트(agent_member_id) = members 행(없으면 만듦 ·
    옛 team_members 시드 호환) + member_id 경유 grant. 이미 있는 grant는 건너뛴다."""
    from sqlalchemy import select

    from app.models.member import Member
    from app.models.project import OrgMember, Project
    from app.models.project_access import ProjectAccess

    await session.flush()  # 같은 세션에 아직 flush 안 된 grant도 아래 «이미 있음» 조회에 보이게(uq_project_access_project_member 중복 방지)
    project_ids = list((await session.execute(
        select(Project.id).where(Project.org_id == org_id, Project.deleted_at.is_(None))
    )).scalars())
    if user_id is not None:
        om_id = (await session.execute(
            select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.user_id == user_id)
        )).scalar_one()
        have = set((await session.execute(
            select(ProjectAccess.project_id).where(ProjectAccess.org_member_id == om_id)
        )).scalars())
        for pid in project_ids:
            if pid not in have:
                session.add(ProjectAccess(id=uuid.uuid4(), project_id=pid, org_member_id=om_id, permission="granted", role="member"))
    if agent_member_id is not None:
        if await session.get(Member, agent_member_id) is None:
            session.add(Member(id=agent_member_id, org_id=org_id, type="agent", name="agent", is_active=True))
            await session.flush()
        have = set((await session.execute(
            select(ProjectAccess.project_id).where(ProjectAccess.member_id == agent_member_id)
        )).scalars())
        for pid in project_ids:
            if pid not in have:
                session.add(ProjectAccess(id=uuid.uuid4(), project_id=pid, member_id=agent_member_id, permission="granted", role="member"))
    await session.commit()


# ─── story #4846 (PR B) — the `members` anchor behind a `team_members` row, on the create_all schema too ────────────────────────────────────────────────────
# In production and on a migrated database `team_members` is a VIEW over `members` (⋈ project_access), so every `team_members` row has its `members` anchor. A
# `destructive_schema` test builds its own schema with `create_all()`, where `team_members` is a plain table and `members` stays empty — and the room code now resolves an
# api-key caller through the anchor (an agent that lost its last project is gone from the view, not from the room). This hook restores the invariant for the plain-table
# schema: a `TeamMember` inserted there gets its anchor in the same flush. On a migrated schema the view's own insert path has already made the row, so it does nothing.
#
# OPT-IN, not for every test: a test that counts the `members` of an organization (notification recipients, owner floors, the SSE backfill …) must not see rows it did not seed.
# A module that sends a room message as a `TeamMember` it seeded on the create_all schema asks for it: `pytestmark = pytest.mark.usefixtures("team_member_has_members_anchor")`.
@pytest.fixture
def team_member_has_members_anchor():
    import sqlalchemy as sa
    from sqlalchemy import event

    from app.models.member import Member
    from app.models.team import TeamMember

    def _mirror_into_members(mapper, connection, target):
        if not sa.inspect(connection).has_table("members"):
            return
        t = Member.__table__
        if connection.execute(sa.select(t.c.id).where(t.c.id == target.id)).first() is not None:
            return
        connection.execute(t.insert().values(
            id=target.id, org_id=target.org_id, type=target.type, user_id=None, name=target.name,
            is_active=True if getattr(target, "is_active", None) is None else target.is_active,
        ))

    event.listen(TeamMember, "after_insert", _mirror_into_members)
    try:
        yield
    finally:
        event.remove(TeamMember, "after_insert", _mirror_into_members)


@pytest.fixture
def free_caps_on(monkeypatch):
    """story 5000 — the free tier's organization · project · agent caps are lifted in production (`FREE_LIMITS` None). A test of the cap
    mechanism itself (the 402 · its numbers · the room before start) puts the old numbers back for its own duration. Opt in with
    `pytestmark = pytest.mark.usefixtures("free_caps_on")` or the fixture argument."""
    import ee.plan_limits as plan_limits

    monkeypatch.setitem(plan_limits.FREE_LIMITS, "max_orgs_owned", 1)
    monkeypatch.setitem(plan_limits.FREE_LIMITS, "max_projects", 1)
    monkeypatch.setitem(plan_limits.FREE_LIMITS, "max_agents", 3)
