"""E-SECURITY SEC-S8(story 83ea3d6a) 회귀가드 — CI 강제 consumer test.

S20(`5736c1a5`) authz_coverage_lib.py의 project-scope axis(PROJECT_PARAM_RE/
PROJECT_GUARD_FUNCTIONS)를 실제로 CI에 물리는 첫 consumer(S20 자체는 스캐너만 만들고
"새 라우트가 가드 없으면 CI가 막는" 강제 테스트를 커밋하지 않은 게 오늘 R~EE 스윕이
반복적으로 재발한 진짜 근본 — supply(스캐너) 있는데 demand(CI 강제)가 없었다).

ratchet 패턴: 오늘 스윕(2026-07-11) 시점 기준 project-scope 파라미터(project_id/story_id/
sprint_id/epic_id/doc_id/meeting_id/parent_id)를 가졌는데 가드가 감지되지 않는 라우트
62건을 파일-단위로 직접 실사해 분류했다 — CRITICAL 3건(standups.upsert_standup/add_feedback·
oss.oss_seed)은 EE(#2048)로 즉시 봉인했고, 나머지는 두 그룹으로 baseline에 동결한다:

- ``_FALSE_POSITIVE_ALLOWLIST``: 실제로는 안전(다른 이름의 가드를 1-hop 아래서 호출하거나,
  admin-gate·server-derived param 등으로 스캐너의 단일-바디-스캔이 못 본 것) — 영구 유지,
  이유 주석 필수.
- ``_KNOWN_DEBT_ALLOWLIST``: 실 GAP이지만 CRITICAL이 아니라 오늘 즉시 fix 대상은 아님
  (HIGH/MEDIUM/LOW) — 점진적으로 fix하며 이 dict에서 하나씩 빼는 게 상환 진행의 증거.

⚠️알려진 스캐너 한계(EE #2048 까심 QA가 재확認): 이 스캐너는 "가드 함수가 body 안에서
호출됐는가"만 보고 "그 가드에 넘긴 project_id가 **실제 리소스의 project**인지 **caller가
body에서 주장한 값**인지"는 구분 못한다 — add_feedback이 처음엔 `resolve_member(project_id=
body.project_id)`를 호출해 스캐너 통과였지만, body.project_id(호출자 주장값)만 검증하고
path의 entry가 실제 그 project 소속인지 대조하지 않아 우회 가능했다("body-claimed vs
resource-actual" 클래스). 이건 정적 AST로는 못 잡는 축이라 — 새 project-scope 가드를 추가할
때는 반드시 realdb 테스트로 "리소스가 실제로 caller 무권한 project 소속인데 body가 다른
project를 주장하는" 시나리오까지 실증해야 한다(단순 "가드 호출 여부"로 안심 금지).

이 테스트가 강제하는 것은 ONE 방향뿐이다: **baseline에 없는 새 미가드 라우트가 생기면
CI가 즉시 RED**. baseline 안의 기존 62건(현재는 fix로 줄어든 상태)은 조용히 pass —
그것들을 fix하는 게 이 테스트의 책임이 아니라 각자의 SEC-S8 개별 PR(R~EE류)의 책임이다."""
from __future__ import annotations


# story 4459: imported through the `tests` package — putting tests/ at the front of sys.path made `import mcp` find tests/mcp/
# for every later file in the same run (test_2188 then failed with «No module named 'mcp.types'»)
from tests.authz_coverage_lib import (  # noqa: E402
    PROJECT_GUARD_FUNCTIONS,
    PROJECT_PARAM_RE,
    enumerate_id_mutation_routes,
    enumerate_routes_matching,
    has_guard,
    has_id_mutation_guard,
)

# ── false positive: 실제로는 안전 — 영구 allowlist(이유 주석 필수) ────────────────────
#
# story #2340 AC2(2026-08-02, 디디) — has_guard()가 1-hop 바디 헬퍼 + 1-hop Depends 바디까지
# 인식하도록 넓히면서(authz_coverage_lib._body_helper_calls_guard/_depends_bodies_call_guard)
# 여기 있던 41건 중 **33건**이 스캐너로 "실제로는 이미 guarded"로 확認돼 제거됐다(더는 사람이
# 눈으로만 확인해 allowlist에 박아 두지 않아도 스캐너 자신이 진실을 낸다) — 32건은 정확히
# hop=1 wrapper 패턴, 1건(team_members:claim_story)은 hop-recognition과 무관하게 원래도
# has_project_access를 **직접** 호출하고 있던 stale 엔트리(set_current_project와 동일 클래스 —
# 코드는 고쳐졌는데 allowlist만 안 지워졌던 것). 남은 8건(41−33)은 hop-recognition으로도 못 닫히는
# «진짜 다른 이유»(admin-gate·self-scope·server-derived param·2-hop·②인라인 비교식) — 개별
# 사유 유지. (참고: 「41」은 오늘 아침 원 보고 「31」이 스크롤하며 눈으로 세다 놓친 오카운트였음이
# 이후 소거법으로 확認됐다 — PO 판정 2026-08-02.)
_FALSE_POSITIVE_ALLOWLIST: dict[str, str] = {
    "app.routers.dispatch:dispatch_entity":
        "body.project_id는 사용되지 않는 dead field — entity_project_id는 서버가 엔티티 조회로 도출",
    "app.routers.gate_metrics:get_hitl_gate_metrics":
        "is_org_owner_or_admin 가드 — 거버넌스/오버사이트 데이터는 의도적으로 org 전체 admin 시야",
    "app.routers.rewards:get_balance":
        "_assert_self_or_org_admin(member_id,...) — 본인 잔액 또는 org admin만 조회 가능해 project_id 자체는 blast-radius가 self-data로 제한",
    "app.routers.workflow_executions:list_executions":
        "설계상 안전(SEC-S8 BB 정리) — non-admin은 target_agent_id==member_id로 self-scope, admin은 org 전체 권한으로 통과",
    "app.routers.visual_artifacts:list_artifacts":
        "이전 SEC-S8 finding(G/N)으로 이미 봉인 — project_id가 클라 파라미터가 아니라 auth 컨텍스트에서 서버파생(_get_org_project)",
    "app.routers.open_api_keys:list_project_api_keys":
        "동일 require_admin + JWT-derived project_id",
    "app.routers.open_api_keys:revoke_project_api_key":
        "동일 require_admin + JWT-derived project_id, 추가로 key.project_id==project_id 소유권 검증(② 인라인 비교식 — 이름이 없어 hop-recognition 밖. 별도 축)",
}


def test_false_positive_allowlist_count_is_pinned():
    """판정(41→8→7)을 눈이 아니라 이 assert로 고정한다(#2340, 2026-08-02) — 오늘 오전 「31건」
    카운트가 스크롤하며 눈으로 세다 실측(41건)과 어긋난 바로 그 실패모드를 다시 반복하지 않기
    위함. 엔트리를 추가/제거하면 이 숫자도 반드시 같이 고쳐야 한다 — 그게 이 테스트의 목적:
    "다음 사람이 두 수를 보고 갈리지 않게"(PO).

    8→7(#2262, 2026-08-07, 카디르 QA 발견): `app.routers.docs:list_docs`가 새 `?ids=`
    배치조회 경로에서 `accessible_project_ids_in_org`(PROJECT_GUARD_FUNCTIONS)를 라우트
    자기 바디에서 직접 호출하게 되면서, 2-hop이라 hop=1 스캐너에 안 잡히던 그 known-gap이
    실제로 닫혔다(스캐너도 이제 guarded로 인식) — allowlist 엔트리 제거. 아래
    test_list_docs_ids_branch_closed_the_two_hop_known_gap이 이 닫힘을 회귀가드로 고정한다."""
    assert len(_FALSE_POSITIVE_ALLOWLIST) == 7, (
        f"_FALSE_POSITIVE_ALLOWLIST 엔트리 수가 7이 아니라 {len(_FALSE_POSITIVE_ALLOWLIST)}건 — "
        "의도적 변경이면 이 숫자를 갱신하고 PR 본문에 왜 바뀌었는지 적을 것"
    )


# ── known debt: 실 GAP(HIGH/MEDIUM/LOW) — CRITICAL 3건(EE #2048)은 이미 fix, 나머지는
# ratchet(PO 결 2026-07-11: baseline 동결 + 점진 상환). fix되면 이 dict에서 제거할 것.
_KNOWN_DEBT_ALLOWLIST: dict[str, str] = {
    # ratchet round9(#2050): app.routers.members:list_members 상환 완료 — HIGH baseline 0 도달.
    # has_project_access 사전검증(404)으로 same-org cross-project 로스터 열거 봉인
    # (test_e_security_sec_s8_ratchet_round9_members_realdb.py). 잔여는 MEDIUM/LOW.
    "app.routers.hypotheses:link_hypothesis":
        "MEDIUM — service._assert_targets_same_project가 sprint/epic/story 주입은 막지만 caller의 hyp.project_id 접근권 자체는 미검증",
    # participation add/list 2건 상환(story-bound·_assert_story_project_access resource-actual 가드).
    "app.routers.exclusion:exclusion_dry_run":
        "MEDIUM — org-scope만·optional project_id에 접근권 검증 없음",
    "app.routers.standups:get_missing_standups":
        "MEDIUM — required project_id를 repo.get_missing에 직행(미제출자 roster 노출)",
    "app.routers.standups:list_feedback":
        "MEDIUM — required project_id로 EXISTS join 필터, 접근권 검증 없음(피드백 텍스트 노출)",
    "app.routers.rewards:get_leaderboard":
        "MEDIUM — S20 fast-follow가 cross-org만 막았고 same-org cross-project는 오늘 계열과 동형 미검증",
    "app.routers.dashboard:get_dashboard":
        "MEDIUM — member_id는 org-scope 검증하나 explicit project_id에 접근권 검증 없음(assignee 필터로 blast-radius는 좁음)",
    "app.routers.session_context:get_session_context_endpoint":
        "MEDIUM — dashboard.get_dashboard와 동일 갭(story #2268이 dashboard_core.get_my_work를 그대로 재사용해 상속, 신규 결함 아님)",
    "app.routers.agent_runs:create_agent_run":
        "MEDIUM — body.agent_id의 org 소속만 검증하고 body.story_id는 caller org/project 접근권 미검증",
    "app.routers.merge_gate:get_merge_gate_metrics":
        "LOW — org-scope만·optional project_id 필터 미검증이나 응답이 집계 비율/카운트뿐(원본 콘텐츠 노출 없음)",
}


def _baseline_key_valid_targets(app) -> set[str]:
    """baseline이 가리키는 실제 module:qualname 집합 — 존재하지 않는(rot된) 엔트리 검출용."""
    routes = enumerate_routes_matching(app, PROJECT_PARAM_RE)
    return {r.key for r in routes}


def test_no_new_unguarded_project_scope_routes():
    """ratchet: baseline(false-positive+known-debt)에 없는 미가드 project-scope 라우트가
    생기면 CI가 즉시 실패 — 신규 라우터가 project_id/story_id/sprint_id/epic_id/doc_id/
    meeting_id/parent_id를 받으면서 has_project_access류 가드를 호출하지 않을 때 발동."""
    from app.main import app

    routes = enumerate_routes_matching(app, PROJECT_PARAM_RE)
    baseline = set(_FALSE_POSITIVE_ALLOWLIST) | set(_KNOWN_DEBT_ALLOWLIST)

    unguarded_not_baselined = [
        r for r in routes
        if not has_guard(r, PROJECT_GUARD_FUNCTIONS) and r.key not in baseline
    ]
    assert unguarded_not_baselined == [], (
        "새 project-scope 미가드 라우트 발견 — has_project_access/resolve_member/"
        "accessible_project_ids_in_org류 가드를 추가하거나(권장), 검토 후 baseline에 "
        "이유와 함께 등록하세요(tests/test_authz_project_scope_coverage.py):\n" +
        "\n".join(f"  {r.key} params={r.identity_params}" for r in unguarded_not_baselined)
    )


def test_baseline_entries_are_not_stale():
    """baseline이 가리키는 module:qualname이 실제 라우트로 여전히 존재하는지(리네임/삭제로
    인한 rot 검출) — 존재하지 않으면 baseline 정리 필요."""
    from app.main import app

    valid = _baseline_key_valid_targets(app)
    stale = (set(_FALSE_POSITIVE_ALLOWLIST) | set(_KNOWN_DEBT_ALLOWLIST)) - valid
    assert stale == set(), (
        f"baseline에 더 이상 존재하지 않는 라우트가 있습니다(rename/삭제로 rot) — 정리하세요: {stale}"
    )


def test_known_debt_allowlist_shrinks_are_welcome_no_assertion():
    """placeholder — known-debt 항목이 fix되면 baseline dict에서 제거하는 게 상환 진행의
    증거(별도 assertion 없음, 다음 fix PR이 이 dict를 줄이면 그걸로 충분)."""
    assert True


# ══════════════════════════════════════════════════════════════════════════════
# story #2340 AC2/AC3(2026-08-02, 디디) — 1-hop 인식(hop=1로 고정)이 실제로 «잡는다»는
# 증거(양성, has_teeth) + hop=1을 넘어서면 «못 잡는다»는 증거(음성, known-gap 선언).
# 실측 근거: 이 파일의 _FALSE_POSITIVE_ALLOWLIST 40건 중 32건이 정확히 hop=1(바디에서 직접
# 부른 로컬 헬퍼, 또는 Depends 콜러블 자신)의 몸통에서 실 가드를 부르는 패턴이었고, 2단
# 이상으로 내려가는 실례는 0건이었다 — 그래서 재귀 없이 hop=1로 고정한다.
# ══════════════════════════════════════════════════════════════════════════════


async def _synthetic_scope_helper_2340(project_id) -> None:
    # analytics._assert_project_access·assets._scope_filter 등과 동일 모양 — 헬퍼 자신의
    # 바디에서 실 가드를 호출(라우트 바디에서는 헬퍼 «이름»만 보인다). `_body_helper_calls_guard`가
    # `getattr(module, name)`로 이름을 해소하므로 **모듈 레벨**에 정의해야 한다(테스트 함수 안의
    # 클로저는 모듈 attribute가 아니라 해소 안 됨 — 실 코드의 헬퍼들도 전부 모듈 레벨이라 이게
    # 맞는 제약이다).
    from app.services.project_auth import has_project_access
    await has_project_access(None, None, project_id, None)  # noqa — 존재만 검증(AST 대상)


async def _synthetic_inner_guard_2340(project_id) -> None:
    await _synthetic_scope_helper_2340(project_id)


async def _synthetic_outer_wrapper_2340(project_id) -> None:
    # docs.py의 _get_repo→get_project_scoped_org_id와 동일 모양 — 래퍼 자신은 가드를 안
    # 부르고, «자신이 부르는 다른 헬퍼»가 가드를 부른다(2단).
    await _synthetic_inner_guard_2340(project_id)


def test_hop_recognition_catches_one_hop_body_helper_synthetic():
    """양성(has_teeth): 라우트 바디가 직접 부른 로컬 헬퍼 1단 아래서 실 가드를 부르면
    has_guard가 잡아야 한다 — 못 잡으면 AC2의 1-hop 인식 로직 자체가 죽은 것(회귀)."""
    import uuid

    from fastapi import FastAPI

    from tests.authz_coverage_lib import PROJECT_GUARD_FUNCTIONS, enumerate_routes_matching, has_guard

    app = FastAPI()

    @app.get("/synthetic/one-hop")
    async def _synthetic_one_hop(project_id: uuid.UUID):  # noqa: ANN202
        await _synthetic_scope_helper_2340(project_id)
        return {"ok": True}

    routes = {r.qualname.split(".")[-1]: r for r in enumerate_routes_matching(app, PROJECT_PARAM_RE)}
    assert "_synthetic_one_hop" in routes, "project_id 파라미터를 가진 라우트가 열거 안 됨(축 사각)"
    assert has_guard(routes["_synthetic_one_hop"], PROJECT_GUARD_FUNCTIONS), (
        "1-hop 바디 헬퍼 아래 실 가드 호출을 미탐지 — AC2 회귀(_body_helper_calls_guard 무력화)"
    )


def test_hop_recognition_misses_two_hop_wrapper_known_gap():
    """⚠️알려진 미탐(known gap, not caught) — hop=1 인식은 «헬퍼의 헬퍼»(2단)까지는 못 잡는다.
    합성 픽스처로 실제로 넣어 확認한다(#1933과 동일 철학 — 넓히라는 신호가 아니라 가드의 자를
    재는 것). 재귀를 넣으면 이 테스트가 빨개지며 "hop=2까지 넓혔다"를 알려준다."""
    import uuid

    from fastapi import FastAPI

    from tests.authz_coverage_lib import PROJECT_GUARD_FUNCTIONS, enumerate_routes_matching, has_guard

    app = FastAPI()

    @app.get("/synthetic/two-hop")
    async def _synthetic_two_hop(project_id: uuid.UUID):  # noqa: ANN202
        await _synthetic_outer_wrapper_2340(project_id)
        return {"ok": True}

    routes = {r.qualname.split(".")[-1]: r for r in enumerate_routes_matching(app, PROJECT_PARAM_RE)}
    assert "_synthetic_two_hop" in routes
    assert not has_guard(routes["_synthetic_two_hop"], PROJECT_GUARD_FUNCTIONS), (
        "2-hop 래퍼를 guarded로 판정 — hop=1 고정이 깨졌다(재귀가 들어간 것이라면 이 테스트를 "
        "의도적으로 갱신하고 그 근거를 새로 남길 것)"
    )


def test_list_docs_ids_branch_closed_the_two_hop_known_gap():
    """⭐known-gap 닫힘 회귀가드(#2262, 2026-08-07, 카디르 QA 발견). 원래(story #2340 AC3,
    2026-08-02) `docs:list_docs`는 `Depends(_get_repo)`를 쓰고 `_get_repo`가 다시
    `Depends(get_project_scoped_org_id)`를 선언해(`_get_repo` 자신은 가드를 안 부름) 실 가드
    (`has_project_access`)까지 2-hop이라 hop=1 스캐너 인식 밖이었다 — 그래서
    `_FALSE_POSITIVE_ALLOWLIST`에 실 가드 있음을 수동 문서화한 채 남아 있었다.

    #2262가 `?ids=` 배치조회를 추가하며 `accessible_project_ids_in_org`(PROJECT_GUARD_
    FUNCTIONS 소속)를 **list_docs 자기 바디에서 직접** 호출하게 됐다 — 2-hop DI 뒤에 숨은
    게 아니라 스캐너가 보는 AST 바디에 그대로 있으므로, 스캐너도 이제 guarded로 정확히
    인식한다(진짜 가드가 새로 생긴 게 아니라 **기존에 있던 가드가 스캐너 가시권 안으로
    들어온 것** — has_project_access류는 여전히 2-hop 그대로다). 이 테스트는 그 닫힘을
    고정한다 — list_docs가 다시 unguarded로 판정되면(예: ids= 분기를 리팩터링하며 이 직접
    호출이 사라지면) 여기서 즉시 RED.

    ⚠️이 2-hop 인식 사각 자체(hop=1 스캐너가 원리적으로 2-hop 체인을 못 본다는 사실)는 여전히
    유효한 스캐너 한계다 — 지금 이 population(get_project_scoped_org_id 사용 5개 라우터
    16개 라우트, 2026-08-07 전수 실측)엔 다른 실사례가 없어 별도 known-gap 앵커는 안 둔다.
    새 2-hop 전용 래퍼가 생기고 그 라우트가 body에서 가드를 직접 안 부르면 이 사각이 다시
    실사례를 갖는다 — 그때 새 known-gap 테스트를 추가할 것."""
    from app.main import app
    from tests.authz_coverage_lib import PROJECT_GUARD_FUNCTIONS, enumerate_routes_matching, has_guard

    routes = {r.key: r for r in enumerate_routes_matching(app, PROJECT_PARAM_RE)}
    target = routes.get("app.routers.docs:list_docs")
    assert target is not None, "app.routers.docs:list_docs 라우트를 못 찾음(리네임/삭제 — 이 테스트 정정 필요)"
    assert has_guard(target, PROJECT_GUARD_FUNCTIONS), (
        "list_docs가 다시 unguarded로 판정됨 — #2262의 accessible_project_ids_in_org 직접호출이 "
        "사라졌거나 구조가 바뀐 것. 의도적 회귀라면 known-gap을 allowlist에 다시 등록할 것"
    )


# ══════════════════════════════════════════════════════════════════════════════
# PATH_ID 뮤테이션 축 (story 5285888c) — `DELETE|PATCH|PUT /resource/{id}` 처럼 리소스 자기
# PK(path `id`/`*_id`)로 잡는 뮤테이션이 대상 리소스의 project 접근권을 검증하는가.
# PROJECT_PARAM_RE(project_id/story_id...)에 param 이름 `id`가 안 걸려 원천 비가시였던 계열 사각.
# has_id_mutation_guard: project 가드(has_project_access류·resolve_member(project_id=)) OR
# org/ownership/self 가드(GUARD_FUNCTIONS) OR resource-특정 Depends(_get_repo류) 바디 가드.
# ══════════════════════════════════════════════════════════════════════════════

# ── false positive: 실제로는 안전 — org/user-level(project 축 없음)·self-derived·
#    JWT-project 스코프·인라인/1-hop 가드(v1 정적스캔 미인식). 영구 allowlist(이유 필수). ──
_ID_MUTATION_FALSE_POSITIVE_ALLOWLIST: dict[str, str] = {
    # story #4536 — an agent's watch is the agent's own (agent_watches.agent_member_id = the caller's agent key): the clear
    # selects by (id, the caller's member id) — another agent's watch is «not found», in the same org and project too.
    "app.routers.watches:clear_watch": "agent-owned row, selected by the caller's own member id (services.agent_watches.cancel_watch)",
    # story #4535 — the org's «원격 제어» switch: an org-level setting (organizations row), changed only by that org's owner
    # (resolve_member of the path org · role owner · a person's session)
    # story #4951 — the device's «changed files» list: a row of THIS device (command id AND the device token's own setup id), written once; another computer's command id is «not found» — no project entity
    # story 4977 B2 — a person's phone writes one SEALED record of their own history on THEIR computer: the setup id is judged by `may_read` (the one person who paired it), the phone by `paired_phone` (paired now, share-locked) and the
    # room by the chat's own `_can_read_conversation` (participant · project access) — services.session_records / routers.desktop_records._gate; the record is the person's own (owner_id), never another person's
    "app.routers.desktop_records:put_record": "the person's own computer (may_read) + their phone paired now (paired_phone) + the room judged by _can_read_conversation (participant · project access); the record is theirs alone (owner_id)",
    "app.routers.desktop_relay:put_files": "the device token's own files row (command id + the token's setup id, written once; another computer's id is not found) — services.desktop_files.write_answer; the project access is judged on the person's routes (ask and read)",
    # story 4988 — a DOWNLOAD's chunks: the device token's own files row again (command id + the token's setup id; in order, once each, a few ahead of the phone at most) — services.desktop_files.write_chunk; and the person's own [done / give up] of
    # their own request (the row is selected by command id AND the asker's own id AND the computer's id — another person's or another computer's id deletes nothing) — services.desktop_files.finish_download
    # story 4978 (C2) — a person's phone puts a SEALED record-key handoff for a computer of the same organization: the phone is the caller's own key (the row is selected by the key id AND the caller's own member id AND the organization; another person's or another organization's key is 404), the computer must be of the same organization and not revoked; no project entity — services.desktop_record_handoff.phone_put
    "app.routers.desktop_relay:put_record_handoff_to_host": "the caller's own phone key (key id + the caller's member id + the organization; any other is not found) and a computer of the same organization — services.desktop_record_handoff.phone_put; the envelope is sealed (the server judges its shape and its one fixed size only); no project entity",
    "app.routers.desktop_relay:put_files_chunk": "the device token's own files row (command id + the token's setup id, one chunk at a time, in order; another computer's id is not found) — services.desktop_files.write_chunk; the project access is judged on the person's routes",
    "app.routers.desktop_files:delete_desktop_files": "the asker's own request row (command id + the caller's own user id + the computer's id; any other id deletes nothing) — services.desktop_files.finish_download; the project is judged when the request is asked and every time a chunk is read",
    # story 4993 (P3) — the same-network direct road: the device token's own direct row (command id + the token's setup id, written once; another computer's id is not found) — services.desktop_direct.write_answer; and the person's own
    # [give up] of their own ask (selected by command id AND the asker's own user id AND the computer's id — another person's or another computer's id deletes nothing) — services.desktop_direct.finish_ask; no project entity at all
    "app.routers.desktop_relay:put_direct": "the device token's own direct row (command id + the token's setup id, written once; another computer's id is not found) — services.desktop_direct.write_answer; no project entity",
    # story 5227 (⑥) — the chat key's ask road is the direct road with another kind (the same table, the same rules): the device token's own row · the asker's own row; no project entity at all
    # story 5227 (④) — the attach road is the same road again (the owner phone's ask to attach a second computer): the device token's own row · the asker's own row; no project entity at all
    "app.routers.desktop_relay:put_pair_attach": "the device token's own ask row (command id + the token's setup id, written once; another computer's id is not found) — services.desktop_direct.write_answer(road=PAIR_ATTACH); no project entity",
    "app.routers.desktop_pair_attach:delete_desktop_pair_attach": "the asker's own ask row (command id + the caller's own user id + the computer's id; any other id deletes nothing) — services.desktop_direct.finish_ask; no project entity",
    "app.routers.desktop_relay:put_chat_add": "the device token's own ask row (command id + the token's setup id, written once; another computer's id is not found) — services.desktop_direct.write_answer(road=CHAT_ADD); no project entity",
    "app.routers.desktop_chat_add:delete_desktop_chat_add": "the asker's own ask row (command id + the caller's own user id + the computer's id; any other id deletes nothing) — services.desktop_direct.finish_ask; no project entity",
    "app.routers.desktop_direct:delete_desktop_direct": "the asker's own ask row (command id + the caller's own user id + the computer's id; any other id deletes nothing) — services.desktop_direct.finish_ask; no project entity",
    "app.routers.desktop_relay:put_changes": "the device token's own read row (command id + the token's setup id, written once; another computer's id is not found) — services.desktop_changes.write_result",
    "app.routers.remote_control:put_remote_control": "org-level setting, owner of the path org only (routers.remote_control._person_of + role check)",
    # story #4533 — [빼기] one phone ↔ computer pair: the phone is selected in the caller's org (remote_devices.org_id) and must be
    # the caller's own phone unless the caller is that org's owner/admin; the pair is that phone's — no project axis
    "app.routers.agent_permissions:delete_remote_device_pair": "person-owned phone in the caller's org, owner or org owner/admin only (services.agent_permissions.remove_pair)",
    "app.routers.agent_permissions:delete_remote_device_computer": "person-owned phone in the caller's org, owner or org owner/admin only; the computer's setups are read inside the same org (services.agent_permissions.remove_computer_pairs · story 4734)",
    "app.routers.agent_permissions:delete_remote_device": "person-owned phone key in the caller's org, its owner or org owner/admin only — anyone else the same 404 as a missing key (services.agent_permissions.remove_phone · story #4624)",
    "app.routers.agent_run_profiles:put_agent_profile": "org-level agent in the caller's org, the runtime PATCH's rule (creator · org owner/admin · never the system agent) via assert_agent_owner_mutable (story #4540)",
    "app.routers.agent_run_profiles:remove_allowed_host": "org-level agent in the caller's org — [빼기] on its «허용 주소» takes the run profile's own rule (creator · org owner/admin · never the system agent) via assert_agent_owner_mutable, before the agent is read (story #4580 AC2)",
    # story #3786 — dependencies.py의 update/delete는 까심 QA CI FAILURE 원칙(2026-07-08,
    # agents.py::get_agent_connection_artifact/_connection_artifact 선례)에 따라 Header() DI
    # 마커를 라우트 진입점(update_dependency/delete_dependency)에서만 받고, 실 로직(가드 호출
    # `_assert_item_project_access` 포함)은 `_update_dependency`/`_delete_dependency`로
    # 위임했다 — 스캐너의 `_called_names(target.endpoint)`는 진입점 자기 body만 보고
    # 위임 호출은 재귀 안 함(v1 제약, 이 파일 docstring에 이미 명시된 한계와 동종). 실 가드는
    # 살아 있다 — test_e_sec_dependencies_subsystem_project_scope_realdb.py::
    # test_update_dependency_cross_project_blocked_404_not_changed/
    # test_delete_dependency_cross_project_blocked_404_not_deleted가 실 404를 증명한다. 그
    # 테스트를 지우거나 약화시키면 이 면제의 근거도 함께 사라진다.
    "app.routers.dependencies:update_dependency": "1-hop 위임(_update_dependency)의 _assert_item_project_access — v1 스캔 미인식, realdb로 실증",
    "app.routers.dependencies:delete_dependency": "동일 위임 패턴 — realdb로 실증(위 항목과 동일 근거)",
    # JWT project_id로 리소스 fetch 스코프(비-스푸퍼블) — SELF_DERIVED
    "app.routers.agent_deployments:delete_deployment": "JWT project_id 스코프로 deployment fetch(비-스푸퍼블)",
    "app.routers.agent_deployments:patch_deployment": "동일 JWT project_id 스코프",
    "app.routers.agent_personas:delete_persona": "JWT project_id 스코프로 persona fetch(비-스푸퍼블)",
    "app.routers.agent_personas:update_persona": "동일 JWT project_id 스코프",
    "app.routers.agent_sessions:transition_session": "JWT project_id 스코프로 session fetch(비-스푸퍼블)",
    "app.routers.hitl:resolve_hitl_request": "JWT project_id 스코프로 HITL request fetch",
    # story #2394: mockups.py 라우터 자체가 삭제됐다(FE 은퇴 #2378/#2770 후속) — 아래 4개
    # 엔트리는 test_id_mutation_baseline_entries_are_not_stale가 "rot된 라우트"로 잡는다.
    "app.routers.visual_artifacts:delete_artifact": "JWT project_id 스코프+creator gate",
    "app.routers.visual_artifacts:update_spec_pin": (
        "JWT project_id 스코프로 artifact(_get_artifact_or_404) 선조회 후 pin_id를 그 artifact.id로"
        " 재스코프(_get_latest_spec_pin_or_404) — delete_artifact와 동일 non-spoofable 패턴"
    ),
    "app.routers.visual_artifacts:delete_spec_pin": "동일 JWT project_id 스코프+artifact-scoped pin_id 재스코프",
    # caller-self / participant / recipient / creator — SELF_DERIVED
    "app.routers.conversations:set_conversation_mute": "participant-membership gate(caller 참가 대화만)",
    "app.routers.conversations:update_conversation": "participant-membership gate",
    "app.routers.conversations:update_conversation_status": "participant-membership gate",
    "app.routers.conversations:delete_message": (
        "story #2319 — _authorize_message_read(canonical, get_message과 동일)로 participant-"
        "membership gate 후 sender_id 소유권 추가(1-hop 아래서 has_project_access류 호출 — "
        "위 set_conversation_mute/update_conversation과 동일 패턴, v1 스캔 미인식). 이 면제를 "
        "받치는 것은 test_delete_message_after_removed_from_participants_403"
        "(test_1994_backlink_api_realdb.py) — participant 제거 시 403이 되는지 실증한다. "
        "그 테스트를 지우거나 약화시키면 이 면제의 근거도 함께 사라진다."
    ),
    "app.routers.conversations:update_message": (
        "story 5066 (K5c-2) — delete_message와 같은 문: `_authorize_message_read`(canonical · participant-membership gate · «프로젝트 방이면 에이전트는 지금 그 프로젝트를 가져야 한다»(AC12 · "
        "agent_project_valid_for_room → has_project_access) — 1-hop 아래라 v1 스캔 미인식)를 먼저 지난 뒤 `_resolve_room_member` + sender_id 소유권 + 에이전트만(사람 · 다른 에이전트 403). "
        "그 질문(agent_project_valid_for_room)은 두 곳이 각자 부른다 — 읽기 문 안과 `_resolve_room_member`(AC12) — 그래서 **두 층 중 하나만 남아도 403**이고, 한 층만 연 변이로는 시험이 안 죽는다(중복 방어 · 확인함); "
        "두 곳을 같이 연 변이(agent_project_valid_for_room 항상 참)에서만 아래 시험이 RED(보낸 에이전트가 부여를 잃어도 보내기가 통과)이고 셋째 층은 없다. "
        "새 블록의 ref는 보낸 에이전트 자신의 권한으로 한 번 더 검사(`_resolve_agent_blocks` · 못 보는 대상 422). 이 면제를 받치는 것은 "
        "test_5066_chat_update_realdb.py::test_the_sending_agent_that_lost_its_project_can_no_longer_update_its_old_card(보낸 에이전트가 프로젝트 부여를 잃은 뒤 PATCH → 같은 순간의 보내기와 같은 403 · 부여를 되돌리면 200) "
        "와 test_only_the_sending_agent_may_update_and_only_a_live_message_with_blocks(방 밖 멤버 · 일반 에이전트 · 프로젝트 관리자 에이전트 · 조직 소유자 모두 403) — "
        "지우거나 약화시키면 이 면제의 근거도 함께 사라진다."
    ),
    "app.routers.user_blocks:delete_user_block": (
        "story #2349 — path의 member_id는 「지울 행의 소유자」가 아니라 「차단 대상(blocked)」이다. "
        "WHERE절이 항상 blocker_member_id=caller로 스코프되므로 cross-user 삭제가 구조적으로 "
        "불가능(project 접근권 검증이 필요 없는 이유 — 대상 리소스가 project-소속이 아니라 "
        "caller 자신 소유 관계행). 받치는 것은 "
        "test_delete_user_block_cannot_delete_other_callers_block"
        "(test_2349_user_blocks_realdb.py) — 타인의 차단행을 member_id로 지정해도 안 지워지는지 "
        "실증한다. 그 테스트를 지우거나 약화시키면 이 면제의 근거도 함께 사라진다."
    ),
    "app.routers.event_notifications:mark_read": "recipient-scoped(event.recipient_id==caller member)",
    "app.routers.notifications:mark_read": "owner user_id 스코프(caller 소유 알림만)",
    "app.routers.evidence:delete_evidence": "creator-only(created_by!=caller → 403)",
    "app.routers.me:revoke_my_api_key": (
        "story #1940 — path의 key_id는 human_api_keys 행을 가리키고, 대상 리소스가 "
        "project-소속이 아니라 caller 자신 소유(member_id) — user_blocks:delete_user_block과 "
        "동일 결의 SELF_DERIVED(project 접근권 검증 자체가 무의미한 축). 라우터가 "
        "key.member_id != caller.member_id면 404(존재 여부 누설 없이)로 스코프. 받치는 것은 "
        "test_router_cannot_revoke_other_humans_key(test_1940_human_api_keys.py) — 타인의 "
        "키를 key_id로 지정해도 404인지 실증한다. 그 테스트를 지우거나 약화시키면 이 면제의 "
        "근거도 함께 사라진다."
    ),
    # org/user-level 리소스 — project 축 없음 — ORG_ONLY
    "app.routers.labels:delete_label": "org taxonomy(project_id 컬럼 없음)·org-scope",
    "app.routers.labels:detach_label": "org taxonomy·org-scope",
    "app.routers.labels:update_label": "org taxonomy·org-scope",
    "app.routers.organizations:delete_organization": "org owner/admin 게이트·project 축 없음",
    "app.routers.organizations:update_organization": "org owner/admin 게이트·project 축 없음",
    "app.routers.org_members:delete_org_member": "org owner/admin 게이트·project 축 없음",
    "app.routers.org_members:update_org_member": "org owner/admin 게이트·project 축 없음",
    "app.routers.org_invites:revoke_org_invite": "org owner/admin 게이트·project 축 없음",
    # story #4166 — path의 {connector_id}는 org_generation_connectors 행(org_id+label
    # UNIQUE·project_id 컬럼 자체가 없음, channel_connections류와 동형 org-level 리소스).
    # _require_org_admin(→_require_human)이 org 멤버십+role(owner|admin)을 검증하고
    # update_org_generation_connector_location(get_org_generation_connector(org_id=,
    # connector_id=))이 org_id로 스코프된 조회라 타 org 커넥터는 404 — project 스코프
    # 검증이 애초에 무의미(ORG_ONLY 결, replace_channel_connection_credentials와 동일 근거).
    "app.routers.org_generation_connectors:patch_generation_connector_location_endpoint": (
        "org-level 리소스(project_id 컬럼 없음)·_require_org_admin org-scope 게이트·"
        "get_org_generation_connector가 org_id로 스코프 조회(타 org 404)"
    ),
    "app.routers.workflow_trigger_types:delete_trigger_type": "_is_org_admin/require_admin·project 축 없음",
    "app.routers.workflow_trigger_types:update_trigger_type": "동일 org-admin 게이트·project 축 없음",
    "app.routers.channel_connections:set_channel_app_credentials": (
        "story #3373 — path의 {channel}은 project 축이 없는 org-level 리소스(channel_app_"
        "credentials, org_id+channel UNIQUE·project_id 컬럼 자체가 없음). _require_owner"
        "(→_require_human)가 org 멤버십+role(owner)을 검증한다 — project 스코프 검증이 "
        "애초에 무의미(labels/organizations/org_members류와 동일 ORG_ONLY 결)."
    ),
    "app.routers.channel_connections:replace_channel_connection_credentials": (
        "story #3492 — 바로 위 set_channel_app_credentials와 자구 동형. path의 "
        "{connection_id}는 channel_connections 행(org_id+channel+account_id UNIQUE·"
        "project_id 컬럼 자체가 없음, org-level 리소스). _require_owner_or_admin이 org "
        "멤버십+role(owner|admin)을 검증하고 get_channel_connection(org_id, connection_id) "
        "선조회로 org 스코프를 이미 강제한다 — project 스코프 검증이 애초에 무의미."
    ),
    # 실 가드가 있으나 v1 정적스캔이 인라인/1-hop 헬퍼를 미인식(guarded 확認)
    "app.routers.open_api_keys:revoke_project_api_key": "resolves ProjectApiKey→key.project_id!=path project_id 인라인 체크(v1 스캔 miss)",
    "app.routers.project_access:delete_project_access": "_require_owner_or_admin→has_project_role(admin) on path project_id(1-hop miss)",
    "app.routers.workflow_line_config:update_draft_version": "_require_draft_author가 admin-level project_auth 접근권 강제(in-code 문서화)",
    # story #2887 — path의 {id}는 team_members(member) 행이지 project가 아니다(member는
    # project 축이 구조적으로 없음, reference_registry.py의 동형 판단 참고). 대상 리소스가
    # project-소속이 아니라 member 자신이라 has_project_access류가 애초에 무의미한
    # SELF_DERIVED류 — _assert_can_edit_avatar(team_members.py)가 실 가드(에이전트=
    # assert_agent_owner, 휴먼=self/admin — avatar_url PATCH와 동일 게이트 재사용, v1
    # 스캔이 이 커스텀 헬퍼명을 인식 못함). POST 발급/confirm 두 곳도 같은 헬퍼를 쓰지만
    # 이 스캐너는 DELETE/PATCH/PUT만 대상이라 여기 한 건만 잡힌다.
    "app.routers.team_members:delete_avatar_endpoint": "_assert_can_edit_avatar(에이전트 owner/admin·휴먼 self/admin — avatar_url PATCH와 동일 게이트 재사용, v1 스캔 미인식 커스텀 헬퍼)",
    # story #3583-BE — GA4 «고객 소유» 측정 연결. path의 {org_id}는 ga4_connections
    # 행(org_id UNIQUE·project_id 컬럼 자체가 없음, channel_connections/channel_app_
    # credentials와 동형 ORG_ONLY 리소스 — 그라운딩 §9). _require_owner(channel_
    # connections.py에서 그대로 재사용, 새 헬퍼 0)가 org 멤버십+role(owner)을 검증한다
    # — project 스코프 검증이 애초에 무의미. authorize/select는 POST라 이 스캐너(DELETE/
    # PATCH/PUT만 대상)의 후보 자체가 아니다 — DELETE인 disconnect만 여기 등재.
    "app.routers.measurement_connections:ga4_disconnect_endpoint": (
        "_require_owner(→org owner) — ga4_connections는 project 축이 없는 org-level "
        "리소스(channel_connections:set_channel_app_credentials와 동형 ORG_ONLY 결)."
    ),
    # story #3953 — path의 {org_id}는 organizations 행 자신(external_publish_paused_at/
    # _by/_reason 컬럼, project_id 축 자체가 없음, channel_connections:set_channel_app_
    # credentials와 동형 ORG_ONLY 리소스). _require_owner(→_require_human)가 org
    # 멤버십+role(owner)을 검증한다 — project 스코프 검증이 애초에 무의미.
    "app.routers.channel_connections:put_external_publish_pause": (
        "_require_owner(→org owner) — organizations 행 자신(project_id 축 없음, "
        "channel_connections:set_channel_app_credentials와 동형 ORG_ONLY 결)."
    ),
}

# ── known-debt: 실 project-scoped IDOR — 후속 라운드 상환(6후보·story 5285888c 감사). ──
_ID_MUTATION_KNOWN_DEBT_ALLOWLIST: dict[str, str] = {
    # 라운드1 상환(#1·epics:update_epic): resolved-resource has_project_access(current.project_id)
    # 사전검증으로 same-org cross-project epic 덮어쓰기 봉인 — 이제 스캐너가 guarded로 인식·감시.
    # 라운드2 상환(#2~4·hypotheses update/unlink/archive): _assert_hypothesis_project_access(hyp
    # 조회→hyp.project_id has_project_access·404) 라우터 가드로 봉인 — 스캐너 감시 전환.
    # 라운드3 상환(#5·agent_runs:update_agent_run): resolved-resource(existing.project_id) has_project_access
    # 사전검증으로 same-org cross-project run 덮어쓰기 봉인 — 스캐너 감시 전환.
    # 라운드4 상환(#6·dependencies 서브시스템·story aa365768): create+delete+list+graph 전부 양쪽
    # -아이템/조회-아이템 project 게이트(_assert_item_project_access)로 봉인·graph 응답 필터. 반쪽
    # 금지(delete만 아닌 서브시스템 전체). 6후보 상환 완결 → id-뮤테이션 IDOR 계열 known-debt 0.
}


def _id_mutation_baseline_valid_targets(app) -> set[str]:
    return {r.key for r in enumerate_id_mutation_routes(app)}


def test_no_new_unguarded_id_mutation_routes():
    """ratchet(PATH_ID 축): baseline에 없는 미가드 {id}-뮤테이션 라우트가 생기면 CI 즉시 실패.
    신규 DELETE/PATCH/PUT /resource/{id}가 대상 리소스의 project 접근권을 검증하지 않으면 발동 —
    add_feedback/participation에 이은 {id} 계열 IDOR 사각을 자동 봉인(하나씩 손으로 찾기 종료)."""
    from app.main import app

    routes = enumerate_id_mutation_routes(app)
    baseline = set(_ID_MUTATION_FALSE_POSITIVE_ALLOWLIST) | set(_ID_MUTATION_KNOWN_DEBT_ALLOWLIST)

    unguarded_not_baselined = [
        r for r in routes if not has_id_mutation_guard(r) and r.key not in baseline
    ]
    assert unguarded_not_baselined == [], (
        "새 미가드 {id}-뮤테이션 라우트 발견 — 대상 리소스가 project-소속이면 그 리소스를 선조회해 "
        "has_project_access류로 검증하거나(권장·participation.remove_participation 선례), org/user-level "
        "리소스면 검토 후 _ID_MUTATION_FALSE_POSITIVE_ALLOWLIST에 이유와 함께 등록하세요:\n" +
        "\n".join(f"  {r.key} path_ids={r.identity_params}" for r in unguarded_not_baselined)
    )


def test_id_mutation_baseline_entries_are_not_stale():
    """PATH_ID baseline이 가리키는 라우트가 실제로 존재하는지(rename/삭제 rot 검출)."""
    from app.main import app

    valid = _id_mutation_baseline_valid_targets(app)
    stale = (set(_ID_MUTATION_FALSE_POSITIVE_ALLOWLIST) | set(_ID_MUTATION_KNOWN_DEBT_ALLOWLIST)) - valid
    assert stale == set(), f"PATH_ID baseline에 rot된 라우트: {stale}"


def test_id_mutation_calibration_candidates_flagged_and_safe_recognized():
    """캘리브레이션(AC): 감사가 확定한 6 IDOR 후보는 반드시 flagged(미가드)로 인식되고,
    이미 봉인된 라우트(participation.remove·standups.add_feedback류)와 SAFE 라우트(tasks/stories
    delete/update)는 guarded로 인식돼야 한다. 스캐너의 정밀도 회귀 방지."""
    from app.main import app

    routes = {r.key: r for r in enumerate_id_mutation_routes(app)}

    must_be_flagged = set(_ID_MUTATION_KNOWN_DEBT_ALLOWLIST)
    for key in must_be_flagged:
        assert key in routes, f"후보 라우트 {key}가 열거 안 됨(rename?)"
        assert not has_id_mutation_guard(routes[key]), f"후보 {key}가 guarded로 오인식(false-negative)"

    must_be_safe = [
        "app.routers.participation:remove_participation",  # #2089 봉인
        "app.routers.tasks:delete_task",
        "app.routers.tasks:update_task",
        "app.routers.stories:update_story",
        "app.routers.stories:delete_story",
        "app.routers.docs:delete_doc",
        "app.routers.meetings:update_meeting",
        "app.routers.sprints:delete_sprint",
    ]
    for key in must_be_safe:
        if key in routes:  # 존재할 때만(리네임 내성)
            assert has_id_mutation_guard(routes[key]), f"SAFE 라우트 {key}가 flagged로 오인식(false-positive)"


def test_id_mutation_axis_has_teeth_on_synthetic_routes():
    """스캐너 이빨(sabotage-proof): 합성 앱에 미가드 DELETE /{id}와 가드 DELETE /{id}를 심어
    enumerate가 둘 다 잡고 has_id_mutation_guard가 정확히 구분하는지 실증. 이 축이 실제로 신규
    미가드 {id}-뮤테이션을 RED로 만든다는 증거(가드 탐지 로직이 상수 True로 썩으면 즉시 실패)."""
    import uuid

    from fastapi import Depends, FastAPI

    from app.services.project_auth import has_project_access

    app = FastAPI()

    @app.delete("/synthetic/unguarded/{id}")
    async def _synthetic_unguarded(id: uuid.UUID):  # noqa: ANN202 — 가드 호출 전무
        return {"ok": True}

    async def _guard_dep() -> uuid.UUID:
        # resource-특정 의존성이 project 가드를 호출(meetings _get_repo 패턴 모사)
        await has_project_access(None, None, None, None)  # noqa — 존재만 검증(AST 스캔 대상)
        return uuid.uuid4()

    @app.delete("/synthetic/guarded/{id}")
    async def _synthetic_guarded(id: uuid.UUID, _g: uuid.UUID = Depends(_guard_dep)):  # noqa: ANN202
        return {"ok": True}

    routes = {r.qualname.split(".")[-1]: r for r in enumerate_id_mutation_routes(app)}
    assert "_synthetic_unguarded" in routes, "미가드 {id}-뮤테이션이 열거 안 됨(축 사각)"
    assert "_synthetic_guarded" in routes
    assert not has_id_mutation_guard(routes["_synthetic_unguarded"]), (
        "미가드 라우트를 guarded로 오판 — 축의 이빨 상실(가드 탐지 로직 회귀)"
    )
    assert has_id_mutation_guard(routes["_synthetic_guarded"]), (
        "Depends-바디 project 가드를 미탐지 — 오탐 회귀(_get_repo 패턴 무력화)"
    )


def test_sibling_asymmetry_advisory_surfaces_high_confidence_candidates():
    """형제-비대칭 advisory(비-강제): read/create 형제가 project 가드를 부르는 모듈의 미가드
    {id}-뮤테이션을 surface. epics(list_epics 가드)·agent_runs(list/create 가드)가 반드시 잡혀야
    한다 — project-scoped 판정 없이 고신뢰 후보를 좁히는 휴리스틱의 회귀 방지. advisory라 CI를
    RED로 만들진 않음(신규 항목 허용)."""
    from app.main import app

    from tests.authz_coverage_lib import sibling_asymmetry_advisory

    surfaced = sibling_asymmetry_advisory(app)
    # 계약(paydown-무관 안정 기준): advisory가 surface하는 모든 엔트리는 반드시 (a) id-뮤테이션
    # 라우트이고 (b) has_id_mutation_guard 미충족이며 (c) 형제가 project 가드를 부르는 모듈에 속한다.
    # (특정 라우트 이름은 상환마다 바뀌므로 assert 안 함 — 후보가 상환되면 advisory서 빠지는 게 정상.)
    id_route_keys = {r.key for r in enumerate_id_mutation_routes(app)}
    for r in surfaced:
        assert r.key in id_route_keys, f"advisory가 id-뮤테이션 아닌 라우트 surface: {r.key}"
        assert not has_id_mutation_guard(r), f"advisory가 guarded 라우트 surface(오탐): {r.key}"


def test_sibling_asymmetry_advisory_has_teeth_on_synthetic_app():
    """공허-통과 봉인(까심 #2093 QA·27e339bc fast-follow): 위 계약 테스트는 surfaced==[]면 for-루프가
    **공허참**으로 통과 → advisory가 return []로 죽어도(휴리스틱 침묵) 못 잡는다. 합성 앱에 [guarded
    project 형제(project_id param+has_project_access) + 미가드 {id}-뮤테이션]을 같은 모듈에 심어
    advisory가 **최소 1건 surface**함을 실증(positive 하한 단언). 휴리스틱이 조용히 죽으면 RED."""
    import uuid

    from fastapi import FastAPI

    from app.services.project_auth import has_project_access
    from tests.authz_coverage_lib import sibling_asymmetry_advisory

    app = FastAPI()

    @app.get("/synthadv/{project_id}/items")  # guarded project 형제 — 이 모듈을 guarded module로 만듦
    async def _synthadv_list(project_id: uuid.UUID):  # noqa: ANN202
        await has_project_access(None, None, project_id, None)  # noqa — 존재만 검증(AST 스캔 대상)
        return []

    @app.delete("/synthadv/{id}")  # 미가드 {id}-뮤테이션(같은 모듈) — advisory가 집어야 함
    async def _synthadv_delete(id: uuid.UUID):  # noqa: ANN202
        return {"ok": True}

    surfaced = sibling_asymmetry_advisory(app)
    assert len(surfaced) >= 1, (
        "advisory가 [guarded 형제 + 미가드 {id}-뮤테이션] 모듈에서 아무것도 surface 안 함 — "
        "휴리스틱이 조용히 죽었다(sibling_asymmetry_advisory return [] 회귀)."
    )
    assert any(r.qualname.endswith("_synthadv_delete") for r in surfaced), (
        "advisory가 미가드 {id}-뮤테이션(_synthadv_delete)을 못 집음"
    )
