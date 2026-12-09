"""story #2384 — backend/scripts/ 루트에 새 .py가 조용히 추가되는 것을 막는 lint.

배경: backend/Dockerfile은 scripts/jobs/·scripts/migrate.sh만 배포 이미지에 COPY한다(#1666
의도적 축소 — deploy/setup/provision .sh·RUNBOOK 등 비-런타임 전용, recon-surface 최소화).
그런데 이 경계가 코드 어디에도 강제되지 않아 "운영 DB에 실제로 접속하는 스크립트"가 이
scripts/ 루트에 놓이는 사고가 이미 두 번 났다:
  1. backfill_reference_semantic_candidates.py — 오르테가 2026-07-31(#2727 후속)
     scripts/jobs/로 이동, 이유를 자기 docstring에 남김.
  2. backfill_activity_events.py·expire_undeliverable_pending_dispatched_events.py —
     이 스토리(#2384)에서 같은 이유로 같은 이동.
두 번 다 "그때그때 옮긴다"였지 재발을 막는 자리가 없었다 — 이 lint가 그 자리다.

메커니즘: scripts/ 루트의 .py 파일을 전수로 훑어 아래 allowlist와 대조한다. allowlist에
없는 새 .py가 추가되면 이 테스트가 빨개진다 — 작성자가 "이건 CI 전용(로컬/CI에서만 돌고
배포 이미지 진입 불필요)"이라고 판단했으면 allowlist에 그 근거와 함께 추가하고, "운영 DB에
접속해야 한다"고 판단했으면 scripts/jobs/로 옮긴다. ⛔이 lint는 새 파일이 어느 쪽인지
대신 판단해 주지 않는다 — 판단을 강제로 만들 뿐이다(안 만들면 조용히 scripts/ 루트에
얹히던 지금까지의 실패 모드를 막는다).
"""
from __future__ import annotations

from pathlib import Path

_SCRIPTS_ROOT = Path(__file__).resolve().parent.parent / "scripts"

# CI/로컬 전용으로 확인된 .py — 전부 CI 워크플로가 리포 체크아웃에서 직접 부르거나(lint 게이트),
# 엔지니어가 로컬에서 1회성으로 돌리는 분석 도구. 운영 DB에 상시 접속해 데이터를 변경하지
# 않는다(model_db_drift_audit.py는 읽기 전용 감사 — ALEMBIC_DATABASE_URL로 로컬에서 돌리는
# 것을 전제로 문서화돼 있다, story #2181).
_CI_OR_LOCAL_ONLY_ALLOWLIST = frozenset({
    "ci_alembic_sibling_pr_collision_check.py",   # story #2401 — CI 전용, git+gh api만 사용(운영 DB 무접속)
    "ci_alembic_single_step_promotion_check.py",  # story #2330 — CI 전용 fresh-DB 재현
    "dump_web_route_shapes.py",                    # story #4445 — 앱 라우트 모양 스냅숏 생성(로컬 · 테스트 전용, DB 무접속)
    "gen_ads_boost_states_ts.py",                  # story #4447 — 부스트 상태 값 묶음 → 웹 TS 생성(로컬 · 테스트 전용, DB 무접속)
    "lint_business_info_email_footer_drift.py",   # story #3216 — CI lint 게이트(정적 텍스트 대조, 운영 DB 무접속)
    "lint_channel_insight_metrics_drift.py",      # story #3697 — CI lint 게이트(channel_adapters.py↔
                                                   # channel-declared-metrics.ts 정적 텍스트 대조,
                                                   # 운영 DB 무접속 — lint_business_info_email_footer_
                                                   # drift.py와 동형 관례).
    "lint_candidate_source_ownership.py",         # story #2363 AC6 — CI lint 게이트
    "lint_commit_before_validate.py",             # story #2459 — CI lint 게이트(AST 정적분석, 운영 DB 무접속)
    "lint_dependency_override_get_read_db.py",    # story #2451 — CI lint 게이트(tests/ override 스캔, 운영 DB 무접속)
    "lint_destructive_test_sql.py",               # story #2786 — CI lint 게이트(tests/ 재귀 AST 스캔, 운영 DB 무접속)
    "lint_destructive_publish_path_dispose_fixture.py",  # story a05da51b — CI lint 게이트(tests/ 재귀 AST 스캔, 운영 DB 무접속)
    "lint_legacy_subscriptions_reuse.py",         # story #2476 — CI lint 게이트(app/ 재귀 정적 스캔, 운영 DB 무접속)
    "lint_model_registration_completeness.py",    # story #2255 — CI lint 게이트(app/models AST 정적 스캔, 운영 DB 무접속)
    "lint_project_access_403.py",                 # story #2342 AC7 — CI lint 게이트
    "lint_query_sentinel_direct_calls.py",        # story #2335 — CI lint 게이트
    "lint_raw_auth_id_into_member_field.py",      # story #3370 — CI lint 게이트(app/routers·
                                                   # app/services·ee AST 정적 스캔, 운영 DB 무접속 —
                                                   # lint_project_access_403.py와 동형 관례).
    "lint_no_script_output_artifacts.py",         # story #3008 — CI lint 게이트(scripts/ 파일명·내용 정적 스캔, 운영 DB 무접속)
    "lint_no_bind_param_cast.py",                 # story #4407 AC5 — CI lint 게이트(app/ee/alembic 문자열 SQL의 `:name::type` 정적 AST 스캔, DB 접속 0)
    "lint_org_today_direct_call.py",              # story #3674 — CI lint 게이트(app/**/*.py 정적
                                                   # 정규식 스캔, 운영 DB 무접속).
    "lint_destructive_fe_deps_listed.py",          # story 4566 — CI lint 게이트(destructive 시험이 읽는 FE 경로 ↔ infra 목록 대조, 운영 DB 무접속)
    "lint_destructive_schema_weights_registered.py",  # story 23bf1913 — CI lint 게이트(pytest
                                                   # --collect-only + infra/destructive-schema-shard-
                                                   # weights.json 정적 대조, Postgres·운영 DB 무접속 —
                                                   # 그 자신의 docstring에 실측 확認 명시).
    "model_db_drift_audit.py",                    # story #2181 — 로컬 1회성 감사(읽기 전용)
    "wp_pipe_measure.py",                          # story 5153 — 로컬 1회성 자원 측정(작업공간 파이프: 별도 uvicorn 프로세스 + 실소켓 클라이언트를 띄워 메모리·파일·태스크를
                                                   # 잼). DB 무접속(서버는 이 스크립트 자신의 작은 앱) · 배포 이미지에 안 들어감(Dockerfile은 scripts/jobs/ · migrate.sh만 COPY).
    "wp_load_measure.py",                          # story 5153 · 3c — 로컬 1회성 부하 측정(자리 상한: wp_pipe_measure의 서버 + 실소켓 클라이언트로 메모리 · 이벤트 루프 지연 · 바이트 대조). DB 무접속 · 배포 이미지에 안 들어감.
    "wp_box_measure.py",                           # story 5153 · 3c — 로컬 1회성 측정(호스트 스트림 상자 한도: 한 프로세스 안, 가짜 시계 · DB 무접속 · 배포 이미지에 안 들어감).
    "wp_guard_cost_measure.py",                    # story 5153 · 3c — 로컬 1회성 측정(지킴이 질의 비용): 일회용 Postgres(disposable_pg.sh)에 가짜 행을 넣고 잼 — 호스트가 이 맥이 아니면 시작 前 거절.
                                                   # 운영 DB 접속 아님 · 배포 이미지에 안 들어감(Dockerfile은 scripts/jobs/ · migrate.sh만 COPY).
    "wp_ws_limits_measure.py",                     # story 5153 — 로컬 1회성 측정(웹소켓 크기 한도 · 압축: 채팅 대역 라우트 + 파이프 라우트를 별도 uvicorn 프로세스로 띄워 후보 값별로 잼).
                                                   # DB 무접속 · 배포 이미지에 안 들어감(Dockerfile은 scripts/jobs/ · migrate.sh만 COPY).
    "shard_destructive_tests.py",                 # story #2293 — CI 매트릭스 샤딩 유틸
    "shard_nondestructive_tests.py",              # story #4731 — CI 매트릭스 샤딩 유틸(비파괴 pytest 분할표 + shard 선택, DB 접속 없음)
    "build_destructive_schema_template.py",       # story #3383 — CI 전용, backend-test-destructive
                                                   # 잡이 샤드마다 부르는 스텝(ci.yml). 접속 대상은
                                                   # CI/로컬 Postgres 서비스 컨테이너의 throwaway
                                                   # DB(sprintable_test_tpl)뿐 — 운영 DB 무접속.
    "measure_destructive_durations_local.py",     # story #3383 — 로컬 1회성 재측정 도구
                                                   # (model_db_drift_audit.py와 동일 범주). 운영
                                                   # DB 무접속, throwaway 로컬 DB만 왕복.
    "collect_ci_shard_durations.py",              # story #4159 — CI/로컬 1회성 재측정 도구
                                                   # (measure_destructive_durations_local.py의
                                                   # CI측 대응물, 동일 범주). gh CLI로 GitHub
                                                   # Actions 아티팩트만 왕복 — 운영 DB 무접속.
    "verify_no_new_korean_user_strings.py",       # story #3779(1층) — CI lint 게이트(app/ 재귀
                                                   # AST 정적 스캔, 운영 DB 무접속).
    "verify_user_facing_tone.py",                 # story #3931(2층) — CI lint 게이트(app/ 재귀
                                                   # AST/정규식 정적 스캔 + FE api-error-message.ts
                                                   # 읽기 전용 파싱, 운영 DB 무접속 —
                                                   # verify_no_new_korean_user_strings.py와 동형
                                                   # 관례. ci.yml의 「BE 한글 사용자 문장 재발
                                                   # 가드」 잡이 직접 호출).
    "measure_korean_user_string_reachability.py", # story #3779(2층) — 로컬/카드용 1회성 목록
                                                   # 산출 도구(model_db_drift_audit.py와 동일
                                                   # 범주, CI 미등재). 운영 DB 무접속, app/ 정적
                                                   # AST 스캔만.
    "lint_no_hardcoded_iso_timestamp.py",         # story #3528(재발 가드) — CI lint 게이트
                                                   # (backend/app/** AST 정적 스캔, 운영 DB
                                                   # 무접속 — lint_business_info_email_footer_
                                                   # drift.py와 동형 관례).
    "lint_insight_snapshot_status_drift.py",      # story #3808(Phase3·3-3 PR4) — CI lint
                                                   # 게이트(insight_snapshots.py↔types.ts
                                                   # AST/정규식 정적 대조, 운영 DB 무접속 —
                                                   # lint_channel_insight_metrics_drift.py와
                                                   # 동형 관례).
    "extract_fe_paths_referenced_by_backend_tests.py",  # story #3897 — ci.yml
                                                   # detect-changed-scope 판정 전용(backend/
                                                   # tests/**/*.py를 AST 아닌 정규식+괄호매칭
                                                   # 정적 스캔, 운영 DB 무접속 — lint_*.py류와
                                                   # 동형 관례). check_backend_relevant_diff.sh가
                                                   # 이 스크립트를 호출(같은 카드, .sh라 이
                                                   # allowlist 대상 밖).
})


def test_scripts_root_python_files_are_all_allowlisted():
    root_py_files = {p.name for p in _SCRIPTS_ROOT.glob("*.py")}
    unlisted = root_py_files - _CI_OR_LOCAL_ONLY_ALLOWLIST
    assert not unlisted, (
        f"backend/scripts/ 루트에 allowlist 밖 .py가 있다: {sorted(unlisted)}. "
        "이 파일이 운영 DB에 접속하는 스크립트라면 scripts/jobs/로 옮겨라(그래야 배포 이미지에 "
        "실린다 — Dockerfile은 scripts/jobs/만 COPY한다, story #1666/#2727/#2384 참조). "
        "CI/로컬 전용이 맞다면 이 파일의 _CI_OR_LOCAL_ONLY_ALLOWLIST에 근거와 함께 추가하라."
    )


def test_allowlist_entries_still_exist_in_scripts_root():
    """allowlist가 옛 파일명을 들고 죽지 않게 — 옮기거나 지웠으면 여기서도 빼야 한다."""
    root_py_files = {p.name for p in _SCRIPTS_ROOT.glob("*.py")}
    stale = _CI_OR_LOCAL_ONLY_ALLOWLIST - root_py_files
    assert not stale, f"allowlist에 있지만 scripts/ 루트에 더 이상 없는 파일: {sorted(stale)}"
