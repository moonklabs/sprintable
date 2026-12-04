"""E-MCP S4: 독립 패키지용 vendored toolset 규칙.

⚠️ 이 모듈은 backend `app/services/mcp_toolset.py`의 **vendored 복제본**이다.
   독립 PyPI 패키지(sprintable-mcp)는 backend(app/*)를 import할 수 없으므로 규칙을 자체 보유한다.
   규칙(그룹 키워드·destructive·is_tool_allowed)은 백엔드와 **동일하게 유지**할 것(드리프트 금지).
   백엔드는 권한 SSOT(ApiKey.scope·매니페스트)이고, 이 사본은 로컬 list 필터/call-time 적용에만 쓴다.

tool_name(`sprintable_<verb>_<domain>`) → group은 명시 키워드 매핑으로 결정(파일 의존 X).
"""
from __future__ import annotations

_GROUP_KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ("rewards", ("reward", "wallet", "leaderboard")),
    # story 205e6831: "standup_missing" 키워드를 여기서 제거 — 백엔드 SSOT(app/services/
    # mcp_toolset.py)와 동기화(standup_missing이 이제 core 편입돼 그룹 분류 자체는 무관해졌지만,
    # tool_group() 피커 라벨 정합을 위해 analytics 오분류를 남겨두지 않는다).
    ("analytics", ("velocity", "health", "dashboard", "overview", "stats",
                   "sprint_summary", "recent_activity", "agent_stats", "blocked_stories",
                   "unassigned_stories", "member_workload", "overdue", "epic_progress",
                   "goal_progress")),
    ("agent_runs", ("agent_run", "run_status", "update_run")),
    ("audit", ("audit",)),
    ("webhooks", ("webhook",)),
    ("notifications", ("notification",)),
    ("meetings", ("meeting",)),
    ("retro", ("retro",)),
    ("standup", ("standup",)),
    # story #2668: sprintable_submit_for_approval — "doc" substring 없음, 명시 추가 필요
    # (원본 app/services/mcp_toolset.py와 동기화 — 이 vendored 사본이 갈리면 story #2311
    # 회귀가드가 잡는다).
    ("docs", ("doc", "search_docs", "submit_for_approval")),
    # story #4430: "user_block" — mirror of app/services/mcp_toolset.py (an agent's own block list belongs with chat).
    # story 5100 (다): "progress_report" — sprintable_send_progress_report posts a chat message (through the same send route) but its name has none of the words above: it would be «core» = always allowed, a way around the chat scope
    ("chat", ("chat", "message", "conversation", "user_block", "progress_report")),
    ("sprints", ("sprint",)),
    ("hypotheses", ("hypothes",)),
    # 계층 리네이밍 B1(story 1925): "goal" 추가 — 백엔드 SSOT(app/services/mcp_toolset.py)와
    # 동기화(sprintable_add_goal 등 신 이름도 이 그룹).
    ("epics", ("epic", "goal")),
    ("tasks", ("task",)),
    ("stories", ("story", "stories", "backlog", "claim", "checkin")),
    # story b4027b2e(SEC): 백엔드 SSOT와 동기화 — E-CANVAS visual_artifacts가 전용 그룹으로 승격
    # (app/services/mcp_toolset.py 참고. "canonical_version"은 propose_canonical_version에
    # "artifact" substring이 없어 별도 키워드 필요, "spec_pin"은 핀 4종).
    ("canvas", ("artifact", "canonical_version", "spec_pin")),
    # story #2311(2026-07-29): "delete_sprint" 제거 — E-SECURITY SEC-S8 확장으로 그 이름의
    # 도구 자체가 이미 없다(원본 app/services/mcp_toolset.py에는 "제거했다"는 주석만 남아
    # 있었는데 vendored 사본에만 실제 키워드로 잔존해 있었다 — 원본과 동기화).
    ("admin", ("give_reward", "emit_event", "trigger_ai", "activate_sprint",
               "close_sprint", "create_sprint", "upsert_webhook", "delete_webhook",
               # story #2636: 백엔드 SSOT와 동기화 — 이벤트 등록(admin 그룹, 등록=org 관리).
               "register_event_definition", "update_event_definition")),
    # story #2634: 백엔드 SSOT(app/services/mcp_toolset.py)와 동기화 — publish_event/
    # list_event_definitions. admin 뒤에 두는 이유는 순서 의존(emit_event가 substring "event"를
    # 포함 — admin보다 앞에 두면 기존 sprintable_emit_event 분류가 깨진다).
    ("events", ("event",)),
    # story #3614 CHANGES가 "channel_post" 키워드로 최소 신설, story #3631이 백엔드
    # SSOT(app/services/mcp_toolset.py)와 동기화해 나머지 콘텐츠 도구 키워드로 완성.
    # "withdraw"는 의도적으로 제외(원본 주석 참고 — 미래 무관 도구 오분류 위험).
    # story #3769(2026-09-10): 백엔드 SSOT와 동기화 — sprintable_get_content_rules 신설.
    ("content", ("channel_post", "site_post", "channel_connection", "post_comment", "insight",
                 "content_rule")),
]

_CORE = "core"

_ALWAYS_ALLOWED: frozenset[str] = frozenset({
    # story #2304(2026-07-29): "sprintable_ping"은 실재하지 않는 유령 이름이라 걷는다 —
    # app/services/mcp_toolset.py와 짝맞춤(SEC-S8류 재드리프트 방지).
    "ping", "sprintable_my_dashboard", "sprintable_check_notifications",
    # P1-S12: 백엔드 SSOT(app/services/mcp_toolset.py)와 대조해 기존 드리프트 발견 후 동기화
    # (get_workflow_guide/list_team_members/poll_events가 vendored 사본에 빠져있었음 — 발견 즉시
    # 수정, read 유틸은 비파괴라 always-allow 안전). sprintable_get_loop_context(P1-S12, 이 스토리
    # 신규)도 read-only·get_workflow_guide 동형으로 여기 추가.
    "sprintable_get_workflow_guide", "sprintable_list_team_members", "sprintable_poll_events",
    "sprintable_get_loop_context",
    # S17: lock/unlock — 백엔드 SSOT와 동일 사유(org/project-scoped advisory 조율 도구, 파괴 아님)
    # 로 core 취급. 드리프트 금지 원칙에 따라 백엔드와 동기화(app/services/mcp_toolset.py 참고).
    "sprintable_lock_files", "sprintable_unlock_files",
    # E-A2A-완성 S-A3(story 6d0454c3): link_gate_to_task — lock/unlock_files와 동형 cross-cutting
    # 선언 유틸(자기 소유 task에만 작용하는 self-scope 게이트가 서버측에 있어 데이터 파괴 아님).
    # 특정 도메인 그룹(stories/tasks 등)에 안 묶는 이유도 lock/unlock과 동일 — A2A 위임을 받은
    # 어떤 역할의 에이전트든 default_tool_groups와 무관하게 써야 하는 협업 도구.
    "sprintable_link_gate_to_task",
    # E-VERIFY V0-S1(story 5a5ba27b): add_evidence — story/task 어느 쪽에나 붙는 자기증명 첨부
    # 유틸이라 단일 도메인 그룹에 못 묶음. link_gate_to_task와 동일 논리로 core 취급(백엔드
    # SSOT와 동기화, app/services/mcp_toolset.py 참고).
    "sprintable_add_evidence",
    # story #2709(AskUserQuestion 블로킹 대체): request_decision — 어떤 역할의 에이전트든
    # 판단이 필요한 순간 도메인 무관하게 써야 하는 협업 도구(link_gate_to_task/add_evidence와
    # 동일 논리). 백엔드 SSOT와 동기화 필수(app/services/mcp_toolset.py).
    "sprintable_request_decision",
    # story #2268(D단계, E-CONNECT — "판단 칸"): add_judgment/list_judgments — 판단/철회는
    # work_item_ids(다건 또는 0건 general)에 걸치는 cross-cutting 기록이라 add_evidence와
    # 동일 논리로 core 취급(백엔드 SSOT와 동기화, app/services/mcp_toolset.py 참고).
    "sprintable_add_judgment", "sprintable_list_judgments",
    # story #2268(C-10, E-CONNECT — "세션 시작 컨텍스트"): get_session_context — my_dashboard/
    # get_loop_context와 동형 core 취급(백엔드 SSOT와 동기화, app/services/mcp_toolset.py 참고).
    "sprintable_get_session_context",
    # E-MCP-OPT(story ff6cb90d): list_projects/set_default_project — 키 자기 신원/스코프 조회·전환
    # 유틸(sprintable_my_dashboard·sprintable_ping과 동형: 특정 비즈니스 도메인 아닌 self-scope
    # 도구). set_default_project는 write지만 caller 자신의 기본 프로젝트 설정만 바꾸는 self-scope
    # 조작이라 파괴적이지 않음(has_project_access로 대상 검증). 백엔드 SSOT와 동기화 필수
    # (app/services/mcp_toolset.py).
    "sprintable_list_projects", "sprintable_set_default_project",
    # story b4027b2e(SEC): story 7fe16274가 여기 심었던 visual_artifacts 11종 always-allow는
    # 이 스토리에서 "canvas" 전용 그룹(_GROUP_KEYWORDS)으로 대체(상위 mcp_toolset.py 커밋 참고) —
    # always-allow에 남기면 REST 쪽 canvas 그룹 신설과 불일치(도구는 보이는데 REST는 403).
    # story 205e6831(FR·대표요청): 스탠드업 5종을 core 편입(백엔드 SSOT와 동기화, 사유는
    # app/services/mcp_toolset.py 참고 — role_template 특정 대신 범용 업무로 core 승격).
    "sprintable_get_standup", "sprintable_save_standup", "sprintable_list_standup_entries",
    "sprintable_standup_history", "sprintable_standup_missing",
    # story #2597(E-AGENT-ONBOARD·A2A발견 P0-1): list_agent_cards — sprintable_list_team_members와
    # 동형(read-only·org-scope 로스터 조회) core 취급. 특정 역할의 default_tool_groups 유무와
    # 무관하게 "누구에게 청할지" 발견은 어떤 role이든 필요한 cross-cutting 협업 유틸이라 여기
    # 안 두면 스코프 키(대부분의 role_template)에서 403으로 안 보인다. 백엔드 SSOT와 동기화
    # (app/services/mcp_toolset.py).
    "sprintable_list_agent_cards",
    # story 5141 — which app version each desktop computer of the organization runs: read-only, org-scope, no secret (name · version · times) — the same kind as list_team_members / list_agent_cards, so a scoped key never
    # finds it hidden (the product sets no separate right for agents: PO 12-04). The vendored copy (sprintable_mcp/toolset.py) must stay the same (tests/test_s2311_vendor_const_sync.py).
    "sprintable_list_computer_versions",
    # story #4536 — an agent's own watches (set · clear · list its own, never another's): a self-scope coordination
    # utility like lock_files, needed by any role (waiting on a merge · a check · a deploy instead of polling GitHub).
    # vendored 사본과 동기화 필수(sprintable_mcp/toolset.py).
    "sprintable_watch", "sprintable_unwatch", "sprintable_list_watches",
})

_LEGACY_SCOPES: frozenset[str] = frozenset({"read", "write"})
_DESTRUCTIVE_SCOPES: frozenset[str] = frozenset({"admin", "destructive"})

ALL_GROUPS: tuple[str, ...] = tuple(g for g, _ in _GROUP_KEYWORDS if g != "admin") + (_CORE,)


def tool_group(tool_name: str) -> str:
    """tool 이름 → 그룹. ⚠️ 'sprintable_' 접두사가 'sprint'를 포함하므로 제거 후 매칭."""
    n = tool_name.lower()
    if n.startswith("sprintable_"):
        n = n[len("sprintable_"):]
    for group, keywords in _GROUP_KEYWORDS:
        if any(k in n for k in keywords):
            return group
    return _CORE


# story 5041 (C0b) — tools the SERVER answers at call time instead of the key's scope: an agent never finds them hidden. For the first nine the server keeps the ask and a person presses
# a card (app/services/agent_action.py: the call then runs under THEIR name and rights — an agent alone still has no road to a hard delete). `sprintable_delete_artifact` is a soft delete
# of the caller's OWN artifact and `sprintable_delete_webhook_config` removes the caller's OWN webhook config — neither is a person's to decide. Vendored copy: app/services/mcp_toolset.py
# and sprintable_mcp/toolset.py must stay the same (tests/test_s2311_vendor_const_sync.py).
_SERVER_DECIDES_TOOLS: frozenset[str] = frozenset({
    "sprintable_close_sprint", "sprintable_give_reward", "sprintable_delete_meeting", "sprintable_delete_spec_pin",
    "sprintable_delete_story", "sprintable_delete_task", "sprintable_delete_goal", "sprintable_delete_doc", "sprintable_delete_sprint",
    "sprintable_delete_artifact", "sprintable_delete_webhook_config",
})


def is_destructive(tool_name: str) -> bool:
    """S17: lock_files/unlock_files 제외 — 백엔드 SSOT와 동기화(app/services/mcp_toolset.py)."""
    if tool_name.lower() in _SERVER_DECIDES_TOOLS:
        return False
    n = tool_name.lower()
    return (
        "delete" in n
        or "give_reward" in n
        or "_delete_" in n
        or n.startswith("sprintable_delete")
        or "close_sprint" in n
    )


def is_tool_allowed(tool_name: str, scope: list[str] | None) -> bool:
    """key scope로 tool 허용 판정. 백엔드 app/services/mcp_toolset.is_tool_allowed와 동일 규칙."""
    if tool_name in _ALWAYS_ALLOWED:
        return True
    tokens = {s.strip().lower() for s in (scope or []) if s and s.strip()}
    group = tool_group(tool_name)
    destructive = is_destructive(tool_name)
    explicit_groups = tokens & set(ALL_GROUPS) | (tokens & {"admin"})
    has_destructive_grant = bool(tokens & _DESTRUCTIVE_SCOPES)
    if not explicit_groups:
        group_ok = True
    else:
        group_ok = group in tokens or (group == "admin" and "admin" in tokens)
    if not group_ok:
        return False
    if destructive and not has_destructive_grant:
        return False
    return True
