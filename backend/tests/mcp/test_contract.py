"""S3-6: 시스템 콜 계약 검증 — 98개 도구 등록 + 스키마 무결성 (Phase 3 완료).

E-SECURITY SEC-S1(확장): delete_story/task/epic/doc 4종 제거(에이전트 hard-delete 차단) —
98개 → story만 제거해 97 → task/epic/doc 3종 추가 제거해 94. E-CANVAS C1-S3: create_artifact/
get_artifact 2종 추가 — 94 → 96. E-SECURITY SEC-S8(확장): delete_sprint 제거 — 96 → 95.
E-CANVAS C2-S6: list_artifact_comments/add_artifact_comment 2종 추가 — 95 → 97.
E-CANVAS C3-S7: edit_artifact 1종 추가 — 97 → 98."""
from __future__ import annotations

import os

import pytest

os.environ.setdefault("SPRINTABLE_API_URL", "http://test")
os.environ.setdefault("AGENT_API_KEY", "sk_test")

from sprintable_mcp.server import mcp  # noqa: E402

_TOOLS: dict = mcp._tool_manager._tools

EXPECTED_TOOLS = {
    # stories (8) — E-SECURITY SEC-S1: delete_story 의도적 제거(에이전트 hard-delete 차단) · story 4615: get_story
    "sprintable_list_stories", "sprintable_get_story", "sprintable_list_backlog", "sprintable_add_story",
    "sprintable_update_story",
    "sprintable_assign_story_to_sprint", "sprintable_unassign_story_from_sprint",
    "sprintable_update_story_status",
    # story 5041: the five deletes are back as ASKS (the server keeps the ask, a person presses a card, the delete runs under THEIR name — an agent alone still has no road to a hard delete)
    "sprintable_delete_story", "sprintable_delete_task", "sprintable_delete_goal", "sprintable_delete_doc", "sprintable_delete_sprint",
    # tasks (6) — E-SECURITY SEC-S1(확장): delete_task 의도적 제거(에이전트 hard-delete 차단)
    "sprintable_list_tasks", "sprintable_list_my_tasks", "sprintable_get_task",
    "sprintable_add_task", "sprintable_update_task", "sprintable_update_task_status",
    # epics/goals (7) — E-SECURITY SEC-S1(확장): delete_epic 의도적 제거(에이전트 hard-delete
    # 차단). 계층 리네이밍 B1(story 1925): sprintable_*_goal이 신(primary)·sprintable_*_epic은
    # 같은 핸들러를 가리키는 deprecated 별칭(hierarchy-rename-alias-mechanism-design §1).
    # story #2010: sprintable_transition_goal 신설(목표 lifecycle 전이 전용, rename 이후 신설이라
    # 구 _epic 별칭 없음).
    "sprintable_list_epics", "sprintable_add_epic", "sprintable_update_epic",
    "sprintable_list_goals", "sprintable_add_goal", "sprintable_update_goal",
    "sprintable_transition_goal",
    # hypotheses (6) — E1-S5
    "sprintable_list_hypotheses", "sprintable_get_hypothesis", "sprintable_create_hypothesis",
    "sprintable_update_hypothesis", "sprintable_link_hypothesis", "sprintable_confirm_hypothesis",
    # sprints (8) — E-SECURITY SEC-S8(확장): delete_sprint 의도적 제거(에이전트 hard-delete 차단)
    "sprintable_list_sprints", "sprintable_sprint_summary", "sprintable_activate_sprint",
    "sprintable_close_sprint", "sprintable_get_velocity", "sprintable_create_sprint",
    "sprintable_update_sprint",
    # story 5040: 시작 안 한(planning) 스프린트 접기 — 비파괴 신규 길(close_sprint 는 destructive 유지)
    "sprintable_cancel_planning_sprint",
    # docs (6) — E-SECURITY SEC-S1(확장): delete_doc 의도적 제거(에이전트 삭제 차단). story #2668:
    # submit_for_approval 추가(결재 상신 발견 축).
    "sprintable_list_docs", "sprintable_get_doc", "sprintable_search_docs",
    "sprintable_create_doc", "sprintable_update_doc", "sprintable_submit_for_approval",
    # analytics (11)
    "sprintable_get_project_overview", "sprintable_get_member_workload",
    "sprintable_get_sprint_velocity_history", "sprintable_search_stories",
    "sprintable_get_blocked_stories", "sprintable_get_unassigned_stories",
    "sprintable_get_overdue_tasks", "sprintable_get_recent_activity",
    "sprintable_get_epic_progress", "sprintable_get_goal_progress", "sprintable_get_agent_stats",
    "sprintable_get_project_health",
    # core (4) — E-MCP-OPT(story ff6cb90d): list_projects/set_default_project 2종 추가.
    "sprintable_list_team_members", "sprintable_my_dashboard",
    "sprintable_list_projects", "sprintable_set_default_project",
    # chat (5) — story 3cf50d90: get_chat_message(단건 원문 조회) 추가. story #3331:
    # list_conversations(내 참여 방 목록 — 알림 미도달 백스톱) 추가.
    "sprintable_list_conversations",
    "sprintable_list_chat_presets",  # story 5066 (K5)
    "sprintable_update_chat_message",  # story 5066 (K5c)
    "sprintable_send_chat_message", "sprintable_send_progress_report", "sprintable_create_conversation", "sprintable_list_chat_messages",
    "sprintable_get_chat_message",
    "sprintable_get_chat_attachment",  # story 4646 — 채팅 첨부 읽기
    "sprintable_show_in_chat",  # story 5034 — 대화방에 카드 꽂기
    # story #4430: an agent's own block list (list · remove)
    "sprintable_list_user_blocks", "sprintable_remove_user_block",
    # meetings (6)
    "sprintable_list_meetings", "sprintable_get_meeting", "sprintable_create_meeting",
    "sprintable_update_meeting", "sprintable_delete_meeting", "sprintable_trigger_ai_summary",
    # standup (8)
    "sprintable_standup_missing", "sprintable_standup_history", "sprintable_get_standup",
    "sprintable_save_standup", "sprintable_list_standup_entries",
    "sprintable_get_retro_session_by_sprint", "sprintable_update_retro_action_status",
    "sprintable_checkin_sprint",
    # retro (7)
    "sprintable_list_retro_sessions", "sprintable_create_retro_session",
    "sprintable_vote_retro_item", "sprintable_add_retro_action",
    "sprintable_change_retro_phase", "sprintable_add_retro_item", "sprintable_export_retro",
    # rewards (3)
    "sprintable_get_wallet", "sprintable_give_reward", "sprintable_get_leaderboard_v2",
    # watches (3) — story #4536
    "sprintable_watch", "sprintable_unwatch", "sprintable_list_watches",
    # notifications (3)
    "sprintable_check_notifications", "sprintable_mark_notification_read",
    "sprintable_mark_all_notifications_read",
    # audit (1)
    "sprintable_list_audit_logs",
    # agent_runs (3)
    "sprintable_emit_event", "sprintable_update_run_status", "sprintable_poll_events",
    # stories extended (2)
    "sprintable_claim_story", "sprintable_unclaim_story",
    # webhooks (3)
    "sprintable_list_webhook_configs", "sprintable_upsert_webhook_config", "sprintable_delete_webhook_config",
    # workflow (1)
    "sprintable_get_workflow_guide",
    # loops (1) — E-LOOP-LEDGER P1-S12
    "sprintable_get_loop_context",
    # file locks (2)
    "sprintable_lock_files", "sprintable_unlock_files",
    # a2a HITL writer (1) — E-A2A-완성 S-A3
    "sprintable_link_gate_to_task",
    # a2a 발견 (1) — E-AGENT-ONBOARD·A2A발견 P0-1(story #2597)
    "sprintable_list_agent_cards",
    # 데스크톱 컴퓨터의 앱 버전 (1) — story 5141
    "sprintable_list_computer_versions",
    # 비동기 결정 요청 (1) — story #2709(AskUserQuestion 블로킹 대체)
    "sprintable_request_decision",
    # evidence (1) — E-VERIFY V0-S1
    "sprintable_add_evidence",
    # 판단 칸 (2) — story #2268(D단계, E-CONNECT)
    "sprintable_add_judgment", "sprintable_list_judgments",
    # 세션 시작 컨텍스트 (1) — story #2268(C-10, E-CONNECT)
    "sprintable_get_session_context",
    # visual artifacts (12) — E-CANVAS C1-S3 + C2-S6(코멘트) + C3-S7(편집) + C4-S8(정본 제안) +
    # 핀 저작(story 7fe16274) + story #1922(delete_artifact, soft delete·생성자 전용)
    "sprintable_create_artifact", "sprintable_get_artifact", "sprintable_list_artifacts",
    "sprintable_list_artifact_comments", "sprintable_add_artifact_comment",
    "sprintable_edit_artifact", "sprintable_propose_canonical_version",
    "sprintable_import_image_artifact",
    "sprintable_list_spec_pins", "sprintable_create_spec_pin", "sprintable_update_spec_pin",
    "sprintable_delete_spec_pin", "sprintable_delete_artifact",
    # events (2) — story #2634: 이벤트 레지스트리 발행/카탈로그 조회.
    "sprintable_publish_event", "sprintable_list_event_definitions",
    # events registry 등록(2) — story #2636: org 커스텀 이벤트 정의 등록/수정(admin 그룹).
    "sprintable_register_event_definition", "sprintable_update_event_definition",
    # channel post drafts (1) — story #3614: 이 도메인의 첫 MCP 도구(withdraw). org-scoped URL을
    # client.org_id로 수동 구성하는 첫 사례(server.py 참고).
    "sprintable_withdraw_channel_post_draft",
    # 발행물 인사이트 (1) — story #3651: 1일·7일 스냅샷 조회 + 델타. 이 도메인 둘째 도구.
    "sprintable_get_publication_insights",
    # 콘텐츠 규칙 읽기 (1) — story #3769: content_rules.py docstring이 약속한 「에이전트가
    # GET으로 읽는」 길의 MCP 표면(BE 신설 0, 기존 GET 둘 병합).
    "sprintable_get_content_rules",
    # 채널 · 사이트 글 (11) — story #4581: 런처 플러그인에만 있던 초안 · 상신 · 결과 · 연결 · 첨부 도구를 호스티드로.
    "sprintable_create_channel_post_draft",
    "sprintable_submit_channel_post_draft",
    "sprintable_get_channel_post_publication",
    "sprintable_list_channel_connections",
    "sprintable_get_my_channel_connection_status",
    "sprintable_attach_channel_post_image",
    "sprintable_get_channel_post_video_upload_url",
    "sprintable_confirm_channel_post_video",
    "sprintable_create_site_post_draft",
    "sprintable_submit_site_post_draft",
    "sprintable_get_site_post_publication",
    # smoke
    "ping",
}


def test_total_tool_count():
    # C1-S3(e50563b4): sprintable_list_artifacts 추가로 98→99... +1=100.
    # E-MCP-OPT(story ff6cb90d): list_projects/set_default_project 2종 추가 — 100→102.
    # 편집 캔버스 핀 저작(story 7fe16274): spec pin 4종 추가 — 102→106.
    # story 3cf50d90: get_chat_message(단건 원문 조회) 추가 — 106→107.
    # 계층 리네이밍 B1(story 1925): sprintable_*_goal 4종 신설(add/list/update/get_progress) —
    # 구 sprintable_*_epic 4종은 deprecated 별칭으로 유지(제거 아님) — 107→111.
    # story #2010: sprintable_transition_goal 1종 신설(목표 lifecycle 전이, 구 _epic 별칭 없음) —
    # 111→112. story #1922: sprintable_delete_artifact 1종 신설(artifact soft delete, 생성자
    # 전용) — 112→113. story #2268(D단계): sprintable_add_judgment/list_judgments 2종 신설
    # (판단 칸 pull 진입점 MCP 노출) — 113→115. story #2268(C-10): sprintable_get_session_context
    # 1종 신설(세션 시작 컨텍스트 REST를 MCP로 노출 — PO 판정: REST뿐이면 못 쓴다) — 115→116.
    # story #2597(E-AGENT-ONBOARD·A2A발견 P0-1): sprintable_list_agent_cards 1종 신설
    # (A2A AgentCard 발견 — 「누구에게 청할지」를 스스로 찾는 MCP 도구) — 116→117.
    # story #2634: sprintable_publish_event/sprintable_list_event_definitions 2종 신설
    # (이벤트 레지스트리 발행/카탈로그 조회) — 117→119. story #2636: sprintable_register_
    # event_definition/sprintable_update_event_definition 2종 신설(org 커스텀 등록/수정) —
    # 119→121. story #2668(B3): sprintable_submit_for_approval 1종 신설(문서 결재 상신
    # REST를 MCP로 노출 — 도구 목록에 없어 에이전트가 발견 못 하던 것) — 121→122.
    # story #2709: sprintable_request_decision 1종 신설(AskUserQuestion 블로킹 대체) — 122→123.
    # story #3331: sprintable_list_conversations 1종 신설(내 참여 방 목록 — 알림 미도달 백스톱) — 124→125.
    # story #3614: sprintable_withdraw_channel_post_draft 1종 신설(채널 글 초안 폐기 — 이 도메인
    # 첫 MCP 도구) — 125→126. story #3651: sprintable_get_publication_insights 1종 신설(발행물
    # 1일·7일 인사이트 스냅샷+델타 — 이 도메인 둘째 도구) — 126→127. story #3769:
    # sprintable_get_content_rules 1종 신설(조직 콘텐츠 규칙 읽기) — 127→128. story #4430:
    # sprintable_list_user_blocks · sprintable_remove_user_block 2종 신설(에이전트 자기 차단 목록) — 128→130.
    assert len(_TOOLS) == 157  # story 5141: sprintable_list_computer_versions 156→157 · story 5100 (다): sprintable_send_progress_report 155→156 · story 5066 (K5c): sprintable_update_chat_message 154→155 · sprintable_list_chat_presets 153→154 (the forms an agent can send as «name + values») · story 5041: delete_story · task · goal · doc · sprint back as asks 148→153 · story 5034: sprintable_show_in_chat 147→148 · story 5040: sprintable_cancel_planning_sprint 146→147 · story 4646: sprintable_get_chat_attachment 144→145→146 (이전 주석 체인 그대로) · story 4615: sprintable_get_story 144→145 · story #4581: 채널 · 사이트 글 11종 133→144 · story #4536: sprintable_watch · unwatch · list_watches 신설 130→133 · story b6b9c52d(#2707 부수): sprintable_import_image_artifact 신설 123→124


def test_all_expected_tools_registered():
    registered = set(_TOOLS.keys())
    missing = EXPECTED_TOOLS - registered
    assert not missing, f"미등록 도구: {missing}"
    # ⭐양방향 봉인(까심 QA #2106): EXPECTED-registered 한 방향만 검사하면 신규 등록 툴이
    # EXPECTED_TOOLS에 빠져도 공허통과한다(#2093/#2096 advisory 공허통과와 동형). 역방향으로
    # "등록됐는데 EXPECTED에 없는 툴"을 잡아 신규 툴이 계약 목록 누락 시 즉시 RED로 봉인.
    extra = registered - EXPECTED_TOOLS
    assert not extra, f"EXPECTED_TOOLS에 없는 등록 툴(계약 목록 갱신 필요): {extra}"


@pytest.mark.parametrize("tool_name", [
    "sprintable_list_stories",
    "sprintable_list_tasks",
    "sprintable_list_epics",
    "sprintable_list_sprints",
    "sprintable_list_docs",
    "sprintable_list_meetings",
    "sprintable_list_retro_sessions",
])
def test_org_id_not_in_schema_project_id_optional(tool_name: str):
    """org_id는 context 자동 주입 — 스키마 비노출. project_id는 85429ee0 후 **선택적 per-call override**
    로 스키마에 노출(org-agent 멀티프로젝트 grant 타겟팅·미지정 시 키 default·무회귀)."""
    schema = _TOOLS[tool_name].parameters
    schema_str = str(schema)
    assert "org_id" not in schema_str           # org 는 여전히 context 주입
    assert "project_id" in schema_str           # 85429ee0: per-call override 로 노출
    # required 아님(optional·미지정 시 default project)
    required = schema.get("required", []) if isinstance(schema, dict) else []
    assert "project_id" not in required


@pytest.mark.parametrize("tool_name,optional_field", [
    ("sprintable_list_stories", "sprint_id"),
    ("sprintable_list_stories", "epic_id"),
    ("sprintable_list_stories", "status"),
    ("sprintable_list_sprints", "status"),
    ("sprintable_add_story", "description"),
    ("sprintable_create_sprint", "start_date"),
    ("sprintable_create_doc", "content"),
    ("sprintable_list_meetings", "meeting_type"),
    ("sprintable_create_meeting", "date"),
    ("sprintable_check_notifications", "unread"),
    ("sprintable_emit_event", "model"),
    ("sprintable_emit_event", "story_id"),
    ("sprintable_get_leaderboard_v2", "period"),
])
def test_optional_fields_have_null_default(tool_name: str, optional_field: str):
    """Optional 필드는 required에 포함되지 않고 default=null을 가져야 한다.

    flat schema(top-level properties)와 $defs 래핑 스키마 양쪽 지원.
    """
    schema = _TOOLS[tool_name].parameters
    # flat schema: properties at top level
    flat_props = schema.get("properties", {})
    if optional_field in flat_props:
        field_schema = flat_props[optional_field]
        assert field_schema.get("default") is None, \
            f"{tool_name}.{optional_field} default should be None"
        required = schema.get("required", [])
        assert optional_field not in required, \
            f"{tool_name}.{optional_field} should not be in required"
        return
    # $defs-wrapped schema (legacy fallback)
    defs = schema.get("$defs", {})
    for model_schema in defs.values():
        props = model_schema.get("properties", {})
        if optional_field in props:
            field_schema = props[optional_field]
            assert field_schema.get("default") is None, \
                f"{tool_name}.{optional_field} default should be None"
            required = model_schema.get("required", [])
            assert optional_field not in required, \
                f"{tool_name}.{optional_field} should not be in required"
            return
    pytest.fail(f"{optional_field} not found in {tool_name} schema")


def test_ping_tool_exists():
    assert "ping" in _TOOLS


@pytest.mark.parametrize("tool_name", [
    "sprintable_list_stories",
    "sprintable_list_tasks",
    "sprintable_list_sprints",
    "sprintable_check_notifications",
])
def test_flat_schema_no_args_wrapper(tool_name: str):
    """S4-2: 도구 스키마가 args 래핑 없이 top-level properties를 가져야 한다."""
    schema = _TOOLS[tool_name].parameters
    assert "args" not in schema.get("properties", {}), \
        f"{tool_name}: 'args' wrapper detected in schema — flat params required"
    assert schema.get("properties") is not None, \
        f"{tool_name}: schema has no top-level properties"
