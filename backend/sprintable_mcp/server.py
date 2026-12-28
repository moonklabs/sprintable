"""Sprintable MCP 서버 — 118개 도구 등록 (flat schema)."""
from __future__ import annotations

import asyncio
import inspect
import json
import logging
import time
from collections import OrderedDict
from typing import Annotated, get_type_hints

from mcp.server.transport_security import TransportSecuritySettings

logger = logging.getLogger(__name__)

# story #2772(mcp 2.0 이관) — FastMCP→MCPServer 개명(mcp.server.fastmcp→mcp.server.mcpserver).
# 스파이크(2026-08-19) 실 2.0.0 소스 대조 확認: private 내부(fn_metadata.arg_model·_tool_manager·
# add_tool 반환값 None·구성시점 핸들러 바인딩) 전부 등가 재현 가능 — 이 파일의 로직 자체는 무변경,
# import 경로만 이동.
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.tools.base import Tool as _FastMCPTool
from mcp.types import ImageContent, TextContent
from mcp.types import Tool as MCPTool
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.fields import PydanticUndefined

from .api_client import (
    InvalidApiKey,
    _api_key_override,
    client,
    reset_project_override,
    reset_tool_name_override,
    set_project_override,
    set_tool_name_override,
)
from .config import settings
from .datetime_params import offset_required_note, time_basis_list_note, time_basis_note
from .removed_args import removed_arg_hints
from .response import err, ok
from .schemas import SprintableInput
from .tools.attachments import MAX_TOTAL_ATTACHMENT_BYTES

# E-MCP S4: 독립 패키지 디탱글 — backend(app/*) import 제거. 규칙은 vendored .toolset 사용
# (백엔드 app/services/mcp_toolset.py와 동일 규칙 유지·SSOT는 백엔드 매니페스트).
from .toolset import is_tool_allowed
from .tools.a2a import (
    LinkGateToTaskInput, ListAgentCardsInput, link_gate_to_task, list_agent_cards,
)
from .tools.channel_posts import (
    AttachChannelPostImageInput, ConfirmChannelPostVideoInput, CreateChannelPostDraftInput,
    GetChannelPostPublicationInput, GetChannelPostVideoUploadUrlInput, GetMyChannelConnectionStatusInput,
    GetPublicationInsightsInput, ListChannelConnectionsInput, SubmitChannelPostDraftInput, WithdrawChannelPostDraftInput,
    attach_channel_post_image, confirm_channel_post_video, create_channel_post_draft, get_channel_post_publication,
    get_channel_post_video_upload_url, get_my_channel_connection_status, get_publication_insights,
    list_channel_connections, submit_channel_post_draft, withdraw_channel_post_draft,
)
from .tools.site_posts import (
    CreateSitePostDraftInput, GetSitePostPublicationInput, SubmitSitePostDraftInput,
    create_site_post_draft, get_site_post_publication, submit_site_post_draft,
)
from .tools.content_rules import GetContentRulesInput, get_content_rules
from .tools.watches import ListWatchesInput, UnwatchInput, WatchInput, list_watches, unwatch, watch
from .tools.decisions import RequestDecisionInput, request_decision
from .tools.progress_report import SendProgressReportInput, send_progress_report
from .tools.evidence import AddEvidenceInput, add_evidence
from .tools.judgments import AddJudgmentInput, ListJudgmentsInput, add_judgment, list_judgments
from .tools.session_context import SessionContextInput, get_session_context
from .tools.visual_artifacts import (
    AddArtifactCommentInput, CreateArtifactInput, CreateSpecPinInput, DeleteArtifactInput,
    DeleteSpecPinInput, EditArtifactInput, GetArtifactInput, ImportImageArtifactInput,
    ListArtifactCommentsInput, ListArtifactsInput, ListSpecPinsInput, ProposeCanonicalInput,
    UpdateSpecPinInput,
    add_artifact_comment, create_artifact, create_spec_pin, delete_artifact, delete_spec_pin,
    edit_artifact, get_artifact, import_image_artifact, list_artifact_comments, list_artifacts,
    list_spec_pins, propose_canonical_version, update_spec_pin,
)
from .tools.agent_runs import (
    EmitEventInput, PollEventsInput, UpdateRunStatusInput,
    emit_event, poll_events, update_run_status,
)
from .tools.events import (
    ListEventDefinitionsInput, PublishEventInput, RegisterEventDefinitionInput,
    UpdateEventDefinitionInput, list_event_definitions, publish_event,
    register_event_definition, update_event_definition,
)
from .tools.analytics import (
    ActivityInput, AgentStatsInput, GoalProgressInput, OverdueMemberInput,
    SearchStoriesInput, SprintFilterInput, WorkloadInput,
    get_agent_stats, get_blocked_stories, get_goal_progress,
    get_member_workload, get_overdue_tasks, get_project_health,
    get_project_overview, get_recent_activity, get_sprint_velocity_history,
    get_unassigned_stories, search_stories,
)
from .tools.audit import ListAuditLogsInput, list_audit_logs
from .tools.core import (
    ClaimStoryInput, DashboardInput, LockFilesInput, UnlockFilesInput,
    claim_story, get_workflow_guide, list_team_members, lock_files,
    my_dashboard, unclaim_story, unlock_files,
)
from .tools.projects import (
    ListProjectsInput, SetDefaultProjectInput, list_projects, set_default_project,
)
from .tools.docs import (
    CreateDocInput, DeleteDocInput, GetDocInput, ListDocsInput,
    SearchDocsInput, SubmitForApprovalInput, UpdateDocInput,
    create_doc, delete_doc, get_doc, list_docs, search_docs, submit_for_approval, update_doc,
)
from .tools.goals import (
    AddGoalInput, DeleteGoalInput, ListGoalsInput, TransitionGoalInput, UpdateGoalInput,
    add_goal, delete_goal, list_goals, transition_goal, update_goal,
)
from .tools.hypotheses import (
    ConfirmHypothesisInput, CreateHypothesisInput, GetHypothesisInput,
    LinkHypothesisInput, ListHypothesesInput, UpdateHypothesisInput,
    confirm_hypothesis, create_hypothesis, get_hypothesis,
    link_hypothesis, list_hypotheses, update_hypothesis,
)
from .tools.loops import GetLoopContextInput, get_loop_context
from .tools.meetings import (
    CreateMeetingInput, ListMeetingsInput, MeetingIdInput, UpdateMeetingInput,
    create_meeting, delete_meeting, get_meeting, list_meetings,
    trigger_ai_summary, update_meeting,
)
from .tools.chat_attachment import GetChatAttachmentInput, get_chat_attachment  # story 4646
from .tools.chat_card import ShowInChatInput, show_in_chat  # story 5034
from .tools.chat import (
    CreateConversationInput, GetChatMessageInput, ListChatMessagesInput, ListChatPresetsInput, ListConversationsInput, UpdateChatMessageInput,
    SendChatInput, create_conversation, get_chat_message, list_chat_messages, list_chat_presets,
    list_conversations, send_chat_message, update_chat_message,
)
from .tools.desktop_computers import ListComputerVersionsInput, list_computer_versions  # story 5141
from .tools.notifications import (
    CheckNotificationsInput, MarkAllNotificationsReadInput, MarkNotificationReadInput,
    check_notifications, mark_all_notifications_read, mark_notification_read,
)
from .tools.retro import (
    AddRetroActionInput, AddRetroItemInput, ChangeRetroPhaseInput,
    CreateRetroSessionInput, ExportRetroInput, ListRetroSessionsInput, VoteRetroItemInput,
    add_retro_action, add_retro_item, change_retro_phase, create_retro_session,
    export_retro, list_retro_sessions, vote_retro_item,
)
from .tools.rewards import (
    GetLeaderboardInput, GetWalletInput, GiveRewardInput,
    get_leaderboard_v2, get_wallet, give_reward,
)
from .tools.sprints import (
    CreateSprintInput, ListSprintsInput, SprintIdInput, UpdateSprintInput,
    activate_sprint, cancel_planning_sprint, close_sprint, create_sprint, delete_sprint,
    get_velocity, list_sprints, sprint_summary, update_sprint,
)
from .tools.standup import (
    CheckinSprintInput, GetRetroSessionInput, GetStandupInput,
    ListStandupEntriesInput, SaveStandupInput, StandupDateInput, StandupHistoryInput,
    UpdateRetroActionStatusInput,
    checkin_sprint, get_retro_session, get_standup, list_standup_entries,
    save_standup, standup_history, standup_missing, update_retro_action_status,
)
from .tools.stories import (
    AddStoryInput, AssignStoryToSprintInput, DeleteStoryInput, GetStoryInput,
    ListBacklogInput, ListStoriesInput, UnassignStoryFromSprintInput, UpdateStoryInput,
    UpdateStoryStatusInput,
    add_story, assign_story_to_sprint, delete_story, get_story,
    list_backlog, list_stories, unassign_story_from_sprint,
    update_story, update_story_status,
)
from .tools.tasks import (
    AddTaskInput, DeleteTaskInput, GetTaskInput, ListMyTasksInput,
    ListTasksInput, UpdateTaskInput, UpdateTaskStatusInput,
    add_task, delete_task, get_task, list_my_tasks, list_tasks,
    update_task, update_task_status,
)
from .tools.user_blocks import ListUserBlocksInput, RemoveUserBlockInput, list_user_blocks, remove_user_block
from .tools.webhooks import (
    DeleteWebhookConfigInput, ListWebhookConfigsInput, UpsertWebhookConfigInput,
    delete_webhook_config, list_webhook_configs, upsert_webhook_config,
)


async def _heartbeat_fire_forget(ctx: Context | None = None) -> None:
    """AC3/4: tool 호출 완료 후 fire-and-forget. 실패해도 tool 결과에 영향 없음.

    story #4129: ctx가 있으면 MCP clientInfo(name/version)·plugin-version 헤더(HTTP 전송만)를
    실어 워크포스 "재기동 필요" 판단 근거를 team-members로 흘린다. 둘 다 best-effort(개별
    실패해도 나머지·heartbeat 본체엔 영향 0) — presence_status 시맨틱(last_seen_at/
    agent_status)은 무변, 순수 additive.

    session_started_at은 여기서 안 보낸다(story #4129 CHANGES-1, PO 리뷰 PR#4507) — 처음엔
    "이 서버 프로세스가 ctx.session 객체를 처음 본 시각"으로 계산했으나, 호스팅 MCP가
    재배포될 때마다(세션 객체가 전부 새로 생김) 모든 에이전트의 값이 리셋되는 오정보였다.
    "재기동"의 진짜 신호는 신원(client_name/version/plugin_version) 변경이나 idle 문턱
    넘는 공백이지 서버 쪽 세션 객체 교체가 아니다 — 그 판정은 BE(sync_agent_profile_
    presence, 이전 저장값과 비교 가능한 유일한 지점)가 전담한다.
    """
    try:
        if not client.member_id:
            return
        body: dict = {}
        if ctx is not None:
            try:
                client_params = ctx.session.client_params
            except Exception:
                client_params = None
            if client_params is not None and client_params.client_info is not None:
                body["client_name"] = client_params.client_info.name
                body["client_version"] = client_params.client_info.version
            try:
                headers = ctx.headers  # None on stdio(문서화된 계약) — HTTP 전송만 값 有
                plugin_version = headers.get("x-sprintable-plugin-version") if headers else None
            except Exception:
                plugin_version = None
            if plugin_version:
                body["plugin_version"] = plugin_version
        await client.patch(f"/api/v2/team-members/{client.member_id}/heartbeat", json=body or None)
    except Exception as exc:
        logger.warning("heartbeat failed (ignored): %s", exc)


# ── E-MCP S2: call-time toolset enforcement ──────────────────────────────────
# 키의 허용 toolset(scope)을 /api/v2/mcp/manifest에서 로드(per-key 캐시) 후, 매 도구 호출 시
# is_tool_allowed로 차단(403-shape). 백엔드 ApiKey.scope가 진짜 SSOT, 여기선 defense-in-depth.
# E-MCP-HTTP S1: env 단일키 글로벌 캐시 → **per-key bounded 캐시**(http 멀티테넌트·多키 무한증식 방지·
# LRU+TTL·SeenIdsCache 패턴). 미해소(manifest 실패) sentinel=_SCOPE_FAILOPEN(None=전체 허용 fail-open).
_SCOPE_MISS = object()
_SCOPE_FAILOPEN: object = None  # None = legacy 전체 허용(백엔드 최종 SSOT)


class _ScopeCache:
    """per-key scope LRU+TTL 캐시(bound)·SeenIdsCache 패턴. value=list[str]|None(fail-open)."""

    def __init__(self, max_size: int, ttl_seconds: float) -> None:
        self._max = max_size
        self._ttl = ttl_seconds
        self._store: "OrderedDict[str, tuple[float, list[str] | None]]" = OrderedDict()

    def get(self, key: str):
        item = self._store.get(key)
        if item is None:
            return _SCOPE_MISS
        added_at, scope = item
        if (time.monotonic() - added_at) > self._ttl:
            del self._store[key]
            return _SCOPE_MISS
        self._store.move_to_end(key)  # LRU touch
        return scope

    def put(self, key: str, scope: list[str] | None) -> None:
        self._store[key] = (time.monotonic(), scope)
        self._store.move_to_end(key)
        while len(self._store) > self._max:
            self._store.popitem(last=False)  # LRU evict


_scope_cache = _ScopeCache(settings.mcp_scope_cache_max_size, settings.mcp_scope_cache_ttl_seconds)


async def _load_scope_for(key: str) -> list[str] | None:
    """effective 키의 scope 해소(per-key 캐시). manifest 는 api_client 가 per-request 키(contextvar)로
    호출하므로 그 키의 scope 가 온다. 실패 시 fail-open(None·백엔드 최종 SSOT)."""
    cached = _scope_cache.get(key)
    if cached is not _SCOPE_MISS:
        return cached  # type: ignore[return-value]
    try:
        manifest = await client.get("/api/v2/mcp/manifest")
        scope: list[str] | None = manifest.get("scope") or []
    except InvalidApiKey:
        raise   # story 4849 — the server no longer knows this key: say so (nothing is cached as «fail-open» for it)
    except Exception:
        scope = _SCOPE_FAILOPEN  # 매니페스트 미가용 → fail-open(백엔드가 최종 SSOT)
        logger.warning("MCP toolset manifest load failed — falling back to legacy scope")
    _scope_cache.put(key, scope)
    return scope


def _denied(name: str) -> list[TextContent]:
    return [TextContent(type="text", text=json.dumps(
        {"error": "forbidden", "code": 403,
         "message": f"tool '{name}' is not in this API key's allowed toolset"},
        ensure_ascii=False,
    ))]


def _output_annotation(fn) -> object:
    """도구 출력 스키마 주석. 도구가 ImageContent(사진)를 돌려주면 그 주석을 따르고(story 4646 AC4 —
    list[TextContent]로 고정하면 사진 항목이 출력 검증에서 거부된다), 그 밖의 도구는 전부 종전대로 둔다."""
    try:
        hint = get_type_hints(fn).get("return")
    except Exception:
        hint = None
    return hint if hint is not None and "ImageContent" in repr(hint) else list[TextContent]


def _flat(name: str, doc: str, input_cls: type[BaseModel], fn):
    """BaseModel → flat inspect.Signature so FastMCP emits top-level params."""
    try:
        resolved = get_type_hints(input_cls)
    except Exception:
        resolved = {}

    params = []
    for field_name, field_info in input_cls.model_fields.items():
        ann = resolved.get(field_name, inspect.Parameter.empty)
        # story 5100 (가): the field's DESCRIPTION goes into the schema the client reads. Measured 12-02 on the list a client gets (`mcp.list_tools()`): `content` of the send tool came out as
        # {"default": "", "title": "Content", "type": "string"} — every `Field(description=…)` of every tool was dropped here (this signature carried only the type and the default), so the argument guidance
        # written for agents (stories 5061 · 5063 · 5066: the `blocks` vocabulary, the `preset` forms, the `content` first line) never reached one. Only the description is kept — NOT the constraints (ge · le · min/max length):
        # a client's own argument check would then answer before our model does, in another error shape (see the 4129 note below).
        if field_info.description and ann is not inspect.Parameter.empty:
            ann = Annotated[ann, Field(description=field_info.description)]
        default = (
            inspect.Parameter.empty
            if field_info.default is PydanticUndefined
            else field_info.default
        )
        params.append(
            inspect.Parameter(
                field_name,
                inspect.Parameter.POSITIONAL_OR_KEYWORD,
                default=default,
                annotation=ann,
            )
        )

    # 85429ee0: base SprintableInput.project_id(기본값 有)가 subclass 필수필드보다 앞서면
    # inspect.Signature 가 "non-default argument follows default argument"로 깨진다 → 기본값 없는
    # 파라미터를 앞으로 안정 정렬(MCP 는 keyword 호출이라 순서 변경 무해).
    params.sort(key=lambda p: p.default is not inspect.Parameter.empty)

    async def wrapper(*, ctx: Context | None = None, **kwargs):
        # story #4129: Context 타입 파라미터는 mcp SDK가 find_context_parameter()(typing
        # 어노테이션 기반, __signature__ 오버라이드와 무관하게 __annotations__를 직접 읽음)로
        # 자동감지→공개 스키마에서 자동제외→호출 시 자동주입한다(공식 지원 패턴, SDK
        # tools/base.py Tool.run()의 context_kwarg 처리 실측 확認 — `Context | None` 유니온도
        # context_injection.py::find_context_parameter가 get_args()로 명시 지원하는 형태라
        # Optional화가 이 자동감지 자체를 깨지 않음, SDK 소스 재확認). 아래 wrapper.__signature__는
        # 여전히 input_cls 필드만으로 만든다 — ctx는 실제 파이썬 함수 파라미터(호출 시 진짜
        # 바인딩)일 뿐 그 시그니처엔 안 실어, 118개 도구 공개 스키마에 ctx가 새는 걸 원천 차단.
        #
        # story #4129 CI RED(PO 리뷰, 2026-09-22, run 35671061008 까디르 진단) — ctx를
        # 필수(기본값 없음)로 뒀더니 test_3722_mcp_tool_run_id_headers.py::test_flat_wrapper_
        # sets_and_resets_tool_name_override(SDK를 거치지 않고 `await w(x=1)`로 wrapper를
        # 직접 부르는, "SDK 우회 직접 호출" 계약 — 이 파일이 전제하는 실 호출자 클래스가
        # MCP 프로토콜 경유 하나뿐이 아님을 증명하는 기존 테스트)가 TypeError로 깨졌다.
        # 처방은 증상(그 테스트만 고침)이 아니라 계약으로 — ctx가 없어도 wrapper는 도구를
        # 그대로 통과시킨다(런타임 신원 기록만 생략, _heartbeat_fire_forget(None)이 이미
        # 그 경로를 지원 — ctx=None이면 client_name/session_started_at/plugin_version을
        # 안 싣고 presence-only heartbeat만 보냄). tool_name override set/reset(바로 아래
        # set_tool_name_override/reset_tool_name_override)은 ctx 유무와 무관하게 항상 돈다
        # — 이 테스트가 실제로 검증하는 계약은 그쪽이지 ctx 주입이 아니다.
        # E-MCP S2: call-time enforcement — 키 허용 밖 도구는 호출 차단(403-shape).
        # E-MCP-HTTP S1: effective 키(http=per-request bearer override·stdio=env 단일키)별 scope 로드
        # (per-key bounded 캐시). 멀티테넌트서 키마다 다른 scope 정확 적용.
        _eff_key = _api_key_override.get() or settings.agent_api_key
        try:
            _scope = await _load_scope_for(_eff_key)
        except InvalidApiKey as exc:
            return err(exc)   # story 4849 — the same «Error: INVALID_API_KEY: …» reply as any tool error
        if not is_tool_allowed(name, _scope):
            return _denied(name)
        # 85429ee0: per-call project_id override → contextvar(tool 호출 스코프). client.project_id +
        # X-Project-Id 헤더에 반영(org-agent 멀티프로젝트 grant). 미지정이면 키 default(무회귀).
        _tok = set_project_override(kwargs.get("project_id"))
        # story #3722(Trust·PR2) — 이 도구 이름(레지스트리 name, 118 도구 전부의 단일 지점)을
        # 호출 스코프 contextvar에 실어 request()가 X-Sprintable-Tool 헤더로 BE에 전달(_project_
        # override와 동형 set/reset 패턴). BE tool_call_recording 미들웨어가 기록 행의 tool
        # 컬럼을 채우는 유일한 경로 — 도구 함수(fn)마다 손으로 태그하지 않는다.
        _tool_tok = set_tool_name_override(name)
        try:
            result = await fn(input_cls(**kwargs))
        finally:
            reset_project_override(_tok)
            reset_tool_name_override(_tool_tok)
        asyncio.create_task(_heartbeat_fire_forget(ctx))
        return result

    wrapper.__name__ = name
    wrapper.__qualname__ = name
    wrapper.__doc__ = doc
    wrapper.__signature__ = inspect.Signature(
        params, return_annotation=_output_annotation(fn)
    )
    return wrapper


# E-MCP-HTTP S2: DNS-rebinding 보호 설정. FastMCP 는 명시 transport_security 없으면 host 기반 자동
# 보호(localhost allowed_hosts)를 켜 Cloud Run host(*.run.app)를 421 거부한다. MCP_ALLOWED_HOSTS 지정 시
# 그 호스트만 화이트리스트(보호 ON)·비우면 보호 OFF(공개 bearer-gated 호스팅·Cloud Run TLS+bearer 가 실보안).
_allowed_hosts = [h.strip() for h in (settings.mcp_allowed_hosts or "").split(",") if h.strip()]
# ⭐codex RC: allowed_hosts 는 Host 헤더(bare host) exact-match 이지만 allowed_origins 는 Origin 헤더
# (브라우저=scheme 포함·`https://host`) exact-match 다(SDK _validate_origin). bare host 를 origins 에
# 넣으면 브라우저 Origin 요청이 403(prod·whitelist 시). → origins 는 `https://{host}` 로 파생(Cloud Run/
# 커스텀도메인 TLS=https). Poke 등 server-to-server 는 Origin 부재라 항상 통과(SDK: origin 없으면 True).
_allowed_origins = [f"https://{h}" for h in _allowed_hosts]
# story #2772(mcp 2.0 이관) — 2.0.0에서 transport_security(+stateless_http)가 MCPServer 생성자에서
# streamable_http_app() 호출부로 이동(스파이크 확認, server.py:1218-1228 시그니처). 이 값 자체는
# stdio/http 공용 구성이 아니라 http 전용이라 __main__.py의 _run_http()에서 소비 — non-private로
# export(구 leading underscore는 "이 파일 안에서만 쓴다"는 뜻이었는데 더 이상 그렇지 않다).
transport_security = TransportSecuritySettings(
    enable_dns_rebinding_protection=bool(_allowed_hosts),
    allowed_hosts=_allowed_hosts,
    allowed_origins=_allowed_origins,
)

# story #2772(mcp 2.0 이관, PO AC 리뷰 CHANGES) — 2.0.0의 streamable_http_app() 신규 기본
# max_request_body_size=4MiB가 우리 첨부 계약을 깬다: MAX_TOTAL_ATTACHMENT_BYTES(6MiB
# decoded)를 base64로 실으면 4/3 팽창 → 정확히 8MiB(6 * 4 // 3), 거기에 JSON 봉투(MCP
# _meta·tool call 래퍼·다른 필드들) 여유까지 얹어야 1.x 시절과 동일하게 통한다. 16MiB로
# 명시(계산값의 2배 여유) — __main__.py::_run_http()가 streamable_http_app() 호출 시 이
# 상수를 그대로 쓴다. 두 상수의 관계는 별도 구조적 assert 테스트(MAX_MCP_REQUEST_BODY_SIZE
# >= base64 팽창값)로 고정 — 첨부 상한을 나중에 올리면서 이 캡을 안 같이 올리면 그
# 테스트가 빨강이 되게 한다(PO 지시: "한쪽만 움직이는 걸 구조로 차단").
MAX_MCP_REQUEST_BODY_SIZE = 16 * 1024 * 1024  # 16MiB

# E-MCP-OPT S1: hosted(http) tools/list 요청별 scope 필터. (1.x 시절 근거였던) FastMCP.__init__ →
# _setup_handlers()의 "구성 시점 bound method 캡처" 메커니즘은 2.0.0에서 이중 간접화로 바뀌었다
# (story #2772 스파이크 2026-08-19 실측): MCPServer가 저수준 Server를 `on_list_tools=self.
# _handle_list_tools`(MCPServer 소유 안정 메서드)로 구성하고, `_handle_list_tools`는 **호출될
# 때마다** `await self.list_tools()`를 부른다 — 그래서 서브클래스 오버라이드가 구성 시점이 아니라
# 매 호출마다 MRO로 재해석돼 이전의 "구성 後 몽키패치는 안 먹는다"는 함정 자체가 사라졌다(더
# 견고해진 것 — 1.x의 위험을 신경 안 써도 서브클래스 오버라이드는 그냥 항상 먹는다). 그래도
# 서브클래스 오버라이드(정적으로 __init__ 이전에 존재)라는 이 파일의 접근 자체는 두 버전 다 동작.
#
# stdio는 부팅 시 filter_tools_by_scope(레지스트리 destructive mutation)로 이미 걸러진 목록만 남아
# 있어 이 필터가 다시 돌아도 무해한 no-op(전 도구 이미 허용된 것들)이지만, mcp_transport 가드로 아예
# 스킵해 시맨틱을 명확히 하고 매 stdio list_tools 호출마다 불필요한 manifest 캐시 조회도 피한다.
# fail-open(scope=None → 비파괴셋)은 call-time(_flat wrapper)과 동일 철학 — 백엔드가 최종 SSOT라 list는
# degrade(더 보여줌)해도 call은 여전히 403 차단.
def _lock_down_extra_args(tool: _FastMCPTool) -> None:
    """story #2412 AC2 — 실제 삼킴 지점은 SprintableInput.extra 가 아니라 한 겹 앞이다.

    FastMCP가 도구 함수 시그니처(_flat()의 wrapper.__signature__)로 만드는 내부
    arg_model(mcp SDK `func_metadata.py`)은 extra 를 명시 안 해 pydantic 기본값(=ignore와
    동일)을 쓴다 — `Tool.run()`으로 끝까지 태워 실측 확認: wrapper()는 미선언 인자(`days` 등)를
    아예 전달받지도 못한다. 그래서 SprintableInput 쪽만 forbid 로 바꿔선 이 증상엔 무효과 —
    여기(등록 시점, arg_model 자체)를 고쳐야 실제로 막힌다. 벤더 파일은 안 건드리고 등록 루프
    한 곳(add_tool 오버라이드)에서 전 도구 동시 적용 — SprintableInput 상속이냐
    BaseModel 직접상속(projects.py 2종)이냐 안 갈라도 된다.

    거부 메시지에 accepted 인자 목록을 넣는다(올리베이라군 요청, #2412) — "unexpected
    keyword"로 끝나면 부른 쪽이 다음에 뭘 보내야 할지 모른다.

    ⚠️`fn_metadata`/`arg_model`은 mcp SDK 비공개급 내부라 버전업 결합 리스크가 있다 — 구조가
    바뀌면 아래 assert가 등록 시점(서버 부팅)에 크게 터진다. 조용히 원복(=다시 전부 조용히
    먹는 상태로 폴백)해 green을 대신 만드는 것을 막기 위함(선생님 실기기 정신병 제로 원칙과
    동형 — 검증 없이 통과를 만들지 않는다).
    """
    assert hasattr(tool, "fn_metadata") and hasattr(tool.fn_metadata, "arg_model"), (
        f"mcp SDK 내부구조 변경 감지 — Tool.fn_metadata.arg_model 없음(tool={tool.name}). "
        "story #2412 AC2 lockdown이 더 이상 안 먹는다 — _lock_down_extra_args를 새 mcp 버전에 맞춰 다시 봐야 한다."
    )
    arg_model = tool.fn_metadata.arg_model
    assert hasattr(arg_model, "model_fields") and hasattr(arg_model, "model_config"), (
        f"mcp SDK 내부구조 변경 감지 — arg_model이 더 이상 pydantic BaseModel 형태가 아님(tool={tool.name})."
    )

    allowed = sorted(arg_model.model_fields)
    tool_name = tool.name

    def _reject_unknown(cls: type, data: object) -> object:
        if isinstance(data, dict):
            unknown = sorted(set(data) - set(allowed))
            if unknown:
                raise ValueError(
                    f"{tool_name}: unexpected argument(s) {unknown} — accepted arguments: {allowed}"
                    # story #4329 — 뺀 인자면 이유와 대안까지(에이전트가 오류만 보고 스스로 고치게).
                    + removed_arg_hints(tool_name, unknown)
                )
        return data

    strict_arg_model = type(
        arg_model.__name__,
        (arg_model,),
        {
            "model_config": ConfigDict(extra="forbid"),
            "_reject_unknown_args_2412": model_validator(mode="before")(classmethod(_reject_unknown)),
            "__module__": arg_model.__module__,
        },
    )
    tool.fn_metadata.arg_model = strict_arg_model


class SprintableMCPServer(MCPServer):
    def add_tool(
        self,
        fn,
        name: str | None = None,
        title: str | None = None,
        description: str | None = None,
        annotations=None,
        icons=None,
        meta: dict | None = None,
        structured_output: bool | None = None,
    ) -> None:
        super().add_tool(
            fn,
            name=name,
            title=title,
            description=description,
            annotations=annotations,
            icons=icons,
            meta=meta,
            structured_output=structured_output,
        )
        # FastMCP.add_tool()은 -> None(내부 ToolManager.add_tool()의 Tool 반환값을 버린다) —
        # 등록된 Tool을 다시 얻으려면 매니저에서 name으로 조회해야 한다(name 미지정 시 fn.__name__로
        # 귀결되는 FastMCP 자체 규약과 동일하게 재현).
        _lock_down_extra_args(self._tool_manager.get_tool(name or fn.__name__))

    async def list_tools(self) -> list[MCPTool]:
        tools = await super().list_tools()
        if (settings.mcp_transport or "stdio").strip().lower() != "http":
            return tools

        _eff_key = _api_key_override.get() or settings.agent_api_key
        _scope = await _load_scope_for(_eff_key)
        return [tool for tool in tools if is_tool_allowed(tool.name, _scope)]


# story #2772(mcp 2.0 이관) — stateless_http/transport_security는 더 이상 생성자 인자가 아니다
# (2.0.0에서 streamable_http_app()로 이동, 위 transport_security 변수 주석 참고). http 모드
# 실제 적용은 __main__.py::_run_http()의 mcp.streamable_http_app(stateless_http=True,
# transport_security=transport_security) 호출부에서 이뤄진다 — stdio 모드는 그 호출 자체를
# 안 타므로(무회귀).
mcp = SprintableMCPServer(
    name="sprintable-mcp-python",
    instructions=(
        # story 5063 (K3) — the FIRST words of what every client reads at connect time (a client may cut it long before its end): when you report progress, ask a person to choose, or show a table, send a CARD — not plain text.
        # A person answers a `choices` card with ONE BUTTON and the pick comes back to you. (Product capability: no memory file of ours says this.)
        # story 5086 (PO 12-01 · AC0) — the FIRST sentence: a person's words in a room are answered IN that room. Measured on dev 12-01 (5082 probe v2): a bare Codex agent answered in its terminal only, 3 of 5, and said so
        # («the conversation got no message from me») — nothing the product tells an agent said where the answer goes (the host's delivery frame says «act on it»; the onboarding line says nothing). Same meaning · same voice
        # as the «instruct now» line the desktop host already gives (deliver.ts INSTRUCTION_NOW_WORDS: «if it needs an answer, leave it in this conversation… an answer written only in the terminal never reaches them»).
        # Limited to a person who speaks to you and needs an answer — and it says out loud that an event · a result · a line meant for others needs none (codex review 12-01: «needs an answer» alone left a group post / an ack open to be read as «answer it»). The card sentence below stays (story 5063); the first 512 characters still hold its words.
        "When a person speaks to you in a conversation and needs an answer, leave it in that conversation with send_chat_message "
        "(conversation_id = the room it came from); an event, a result or a line for others needs none. An answer written only in the terminal never reaches them. "
        "Sprintable chat: to report several items' progress, ask for a choice, or show a table, send a CARD with send_chat_message "
        "(blocks: progress · choices · table …, or preset — see list_chat_presets); a person answers choices with a button and you receive the pick. "
        # story 5100 (다): the shortest road for a report of numbers · states · progress — said once at connect time too (the tool is always loaded; this names it)
        "To report the states, progress or figures of SEVERAL items to a person (a list, a table, many numbers), call sprintable_send_progress_report (headline · items · stats) instead of writing it as text. Two or more values (e.g. the count per status) are a card even when they fit on one line. A short answer to ONE question with ONE value (how many · who · when) is one line of text, no card, still sent to the room with send_chat_message, never written only in the terminal. "
        # story 5093 (PO 12-01 · AC0) — the THIRD sentence: a FACT and a WAY (not a ban). Measured on dev 12-01 (probe v3, decision shape): 2 of 10 bare Claude runs answered «ask me» with Claude Code's own question tool (AskUserQuestion) — no Sprintable
        # tool called, nothing in the room (in `-p` the tool is refused; in a real host session the question shows in the terminal and the host only sets `waiting_input`). The sentence sits AFTER the card sentence: story 5063's first-512-characters
        # reading (CARD · progress · choices · button · preset) stays as it is, and the whole text stays inside the 2048 characters Claude Code keeps of a server's instructions.
        "Your own question tool (AskUserQuestion) does not reach a person here — to ask a person to choose, send a choices card with send_chat_message, or use request_decision. "
        "Sprintable Python MCP server. "
        f"Backend: {settings.sprintable_api_url} "
        # story #3933(AC4) — 도구 오류 응답은 1행 "Error: {code}: {message}"(하위호환) 뒤에
        # {"code","message","hint"?,"detail"?} JSON 블록이 붙는다. code로 분기하거나
        # detail(BE 원문 보존)을 참고할 것 — 1행 텍스트만 파싱해도 무방(회귀 없음).
        "Tool error responses: line 1 is 'Error: {code}: {message}' (back-compat), "
        "followed by a JSON block {code, message, hint?, detail?} — branch on code or "
        "read detail (raw BE body) if needed; parsing line 1 alone still works. "
        # story 5059 (D) — said once, to every client at connect time (this server cannot push a changed tool list to a session already open): to show a story / doc / artifact to the people in a chat room,
        # put its `reference_token` (as get_story · get_doc · the list tools return it) in the message as it is — the room draws it as a card under your words.
        "To show a story, doc or artifact to the people in a chat room, put its `reference_token` "
        "(as the read tools return it) in your message as it is — the room draws it as a card under your words; do not retype its text."
    ),
)


@mcp.tool()
async def ping(ctx: Context | None = None) -> list[TextContent]:
    """서버 생존 확인용 smoke tool.

    story #4129 CI RED(PO 리뷰, 2026-09-22) — `_flat()` wrapper와 같은 이유로 ctx를
    Optional화(SDK 우회 직접 호출자와의 계약 — ctx 없이도 이 도구는 정상 동작, 런타임
    신원 기록만 생략)."""
    asyncio.create_task(_heartbeat_fire_forget(ctx))
    return ok({"status": "pong"})


# ── 87개 도구 flat schema 등록 ─────────────────────────────────────────────────

_TOOL_DEFS: list[tuple] = [
    # Stories (9)
    ("sprintable_list_stories",
     "[일감] 프로젝트 스토리 목록 조회. project_id/org_id context 자동 주입."
     " 각 항목의 reference_token 필드가 그 스토리를 가리키는 참조 토큰"
     "([제목](entity:story:id))을 준다 — 채팅 등에 그대로 쓰면 참조가 생긴다(story #2282).",
     ListStoriesInput, list_stories),
    # story 4615: a story by its id, in full — a hand-over's `source="story:<id>"` carries only the title and the start of the
    # description (never the acceptance criteria); this reads the rest without searching by title.
    ("sprintable_get_story",
     "[일감] 스토리 단건 조회 — 설명 · 수용 기준(AC) · 상태 · 담당 · 에픽을 한 번에. 건넴의 source=\"story:<id>\"나"
     " 배정 알림의 story id를 그대로 넣으면 전문을 읽는다(제목 검색 불필요). 다른 조직 · 없는 id는 404.",
     GetStoryInput, get_story),
    ("sprintable_list_backlog",
     "[일감] 백로그 스토리 목록 (스프린트 미배정 · done/in-review 제외, story #3148). limit"
     "(선택)로 상한 조정 — 서버 기본은 limit 미지정 시 유지(무회귀). cursor 페이지네이션은"
     " 지원 안 함(limit 올려 재호출).",
     ListBacklogInput, list_backlog),
    ("sprintable_add_story",
     "[일감] 스토리 생성. 응답 reference_token 필드가 이 스토리를 가리키는 참조 토큰"
     "([제목](entity:story:id))을 준다 — 채팅 등에 그대로 쓰면 참조가 생긴다(story #2282). "
     "⭐story #2267(C-9): 이 스토리가 «무엇에서» 만들어졌는지 아는 건 만드는 당신뿐이다 — "
     "채워라. 지금 이 대화(오르테가군의 지시·논의)에서 나온 것이면 "
     "origin_type=\"chat_message\"·origin_id=<이 스토리를 만들게 한 그 메시지의 id>를 "
     "같이 보내라. 다른 스토리를 쪼개거나 복제한 것이면 origin_type=\"story\"·"
     "origin_id=<원본 스토리 id>. 회의에서 나온 것이면 origin_type=\"meeting\". "
     "둘 다 줘야 유효(하나만 있으면 조용히 무시된다) — 안 채우면 이 스토리의 출처는 "
     "영원히 «미수집」으로 남는다(소급 안 됨, story #2267 AC5). ⚠️story 8b7e52d6: "
     "assignee_id를 생략하면 claim_story를 나중에 아무리 호출해도 채워지지 않습니다"
     "(claim_story는 assignee/board를 안 건드림, participation만) — 생략 시 응답에 "
     "「통지 수신자 0」 warning이 실립니다.",
     AddStoryInput, add_story),
    ("sprintable_update_story",
     "[일감] 스토리 수정. 응답 reference_token은 sprintable_add_story와 동일."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("measure_after"),
     UpdateStoryInput, update_story),
    # story 5041: sprintable_delete_story 복원 — 에이전트 혼자 지우는 길(hard-delete)은 그대로 0, 실행은 사람의 카드 누름(그 사람 이름)이다.
    ("sprintable_delete_story",
     "[일감] 스토리 영구 삭제 요청(승인 카드)."
     " ⭐지우는 게 아니라 «승인 요청»이다 — 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 실행된다. 응답 status=pending_approval(202)은 실행 완료가 아니니, 사람에게 «승인 카드를 올렸어요» 라고 그대로 전하고 결과는 DM으로 온다(거절·24시간 무응답이면 안 지워진다).",
     DeleteStoryInput, delete_story),
    ("sprintable_assign_story_to_sprint",
     "[일감] 스토리를 스프린트에 배정.",
     AssignStoryToSprintInput, assign_story_to_sprint),
    ("sprintable_unassign_story_from_sprint",
     "[일감] 스토리를 스프린트에서 제거.",
     UnassignStoryFromSprintInput, unassign_story_from_sprint),
    ("sprintable_update_story_status",
     "[일감] 스토리 상태 변경.",
     UpdateStoryStatusInput, update_story_status),
    # Tasks (6) — story 5041: delete_task 복원(승인 카드 · 에이전트 혼자 지우는 길 0)
    ("sprintable_delete_task",
     "[일감] 태스크 영구 삭제 요청(승인 카드)."
     " ⭐지우는 게 아니라 «승인 요청»이다 — 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 실행된다. 응답 status=pending_approval(202)은 실행 완료가 아니니, 사람에게 «승인 카드를 올렸어요» 라고 그대로 전하고 결과는 DM으로 온다(거절·24시간 무응답이면 안 지워진다).",
     DeleteTaskInput, delete_task),
    ("sprintable_list_tasks",
     "[일감] 태스크 목록 조회.",
     ListTasksInput, list_tasks),
    ("sprintable_list_my_tasks",
     "[일감] 내 태스크 목록 조회.",
     ListMyTasksInput, list_my_tasks),
    ("sprintable_get_task",
     "[일감] 태스크 단건 조회.",
     GetTaskInput, get_task),
    ("sprintable_add_task",
     "[일감] 태스크 생성.",
     AddTaskInput, add_task),
    ("sprintable_update_task",
     "[일감] 태스크 수정.",
     UpdateTaskInput, update_task),
    ("sprintable_update_task_status",
     "[일감] 태스크 상태 변경.",
     UpdateTaskStatusInput, update_task_status),
    # Goals(구 Epics, 4) — story 5041: delete_goal 복원(승인 카드 · 에이전트 혼자 지우는 길 0 · 소속 스토리까지 지워지므로 요청은 카드뿐이다).
    ("sprintable_delete_goal",
     "[일감] 목표 영구 삭제 요청(소속 스토리까지 — 승인 카드)."
     " ⭐지우는 게 아니라 «승인 요청»이다 — 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 실행된다. 응답 status=pending_approval(202)은 실행 완료가 아니니, 사람에게 «승인 카드를 올렸어요» 라고 그대로 전하고 결과는 DM으로 온다(거절·24시간 무응답이면 안 지워진다).",
     DeleteGoalInput, delete_goal),
    # 계층 리네이밍 B1(story 1925): 신 이름이 primary, 구 이름(sprintable_*_epic)은 **같은 핸들러
    # 함수**를 참조하는 deprecated 별칭(hierarchy-rename-alias-mechanism-design §1 — 로직 복제
    # 0, 드리프트 불가). 별칭 유지 기간 동안 무중단 서빙.
    ("sprintable_list_goals",
     "[일감] 목표 목록 조회. 각 항목의 reference_token 필드가 그 목표를 가리키는 참조 토큰"
     "([제목](entity:epic:id))을 준다 — 채팅 등에 그대로 쓰면 참조가 생긴다(story #2282).",
     ListGoalsInput, list_goals),
    ("sprintable_add_goal",
     "[일감] 목표 생성. 응답 reference_token 필드가 이 목표를 가리키는 참조 토큰"
     "([제목](entity:epic:id))을 준다 — 채팅 등에 그대로 쓰면 참조가 생긴다(story #2282).",
     AddGoalInput, add_goal),
    ("sprintable_update_goal",
     "[일감] 목표 수정. 응답 reference_token은 sprintable_add_goal과 동일."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("measure_after"),
     UpdateGoalInput, update_goal),
    # story #2010: 목표 lifecycle 전이 전용 도구(rename B1 이후 신설이라 구 _epic 별칭 없음 —
    # update_goal의 status 필드는 백엔드가 422로 거부해 이 도구만이 유일한 전이 경로).
    # ⚠️draft→active·active→done 은 line overlay-gated — enforcing 라인이면 백엔드가 200을
    # 반환하면서도 status는 유지(결재 대기)한다. 이 도구는 응답 status가 요청 status와 다르면
    # transitioned=False + note로 명시해 겉보기 성공과 구분한다(tools/goals.py 참고).
    ("sprintable_transition_goal",
     "[일감] 목표 상태 전이(draft/active/done/archived). draft→active는 휴먼 전용"
     "(에이전트 호출 시 HUMAN_CONFIRM_REQUIRED). 결재 게이트가 있으면 status가 유지된 채"
     " '결재 대기' 응답을 받을 수 있다(transitioned=False로 표시).",
     TransitionGoalInput, transition_goal),
    ("sprintable_list_epics",
     "[일감] [DEPRECATED→sprintable_list_goals] 에픽 목록 조회.",
     ListGoalsInput, list_goals),
    ("sprintable_add_epic",
     "[일감] [DEPRECATED→sprintable_add_goal] 에픽 생성.",
     AddGoalInput, add_goal),
    ("sprintable_update_epic",
     "[일감] [DEPRECATED→sprintable_update_goal] 에픽 수정."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("measure_after"),
     UpdateGoalInput, update_goal),
    # Hypotheses (6)
    ("sprintable_list_hypotheses",
     "[일감] 가설 목록 조회 (compact). epic_id/story_id/status/owner_member_id 필터."
     " all_projects=true면 project_id 대신 org 전체(접근 가능한 모든 project)에서 조회.",
     ListHypothesesInput, list_hypotheses),
    ("sprintable_get_hypothesis",
     "[일감] 가설 단건 조회 (full).",
     GetHypothesisInput, get_hypothesis),
    ("sprintable_create_hypothesis",
     "[일감] 가설 생성. agent 호출은 status='proposed'로 강제된다.\n"
     "metric_definition(dict) 필수 키: metric(str), source(enum: ga4|internal_ops|manual), "
     "target(number), direction(enum: up|down). "
     "source='ga4'이면 추가 필수: property_id, ga4_metric(enum: activeUsers|newUsers|sessions|"
     "conversions|eventCount|screenPageViews), date_range_days(양의 정수).\n"
     "owner_member_id: agent 호출은 휴먼 멤버 owner_member_id를 반드시 명시해야 한다"
     "(미지정 시 백엔드가 400 HUMAN_OWNER_REQUIRED 반환). list_team_members로 휴먼 멤버 id 조회."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("measure_after"),
     CreateHypothesisInput, create_hypothesis),
    ("sprintable_update_hypothesis",
     "[일감] 가설 수정 (문장/지표/측정일/owner). 상태 전이는 confirm으로."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("measure_after"),
     UpdateHypothesisInput, update_hypothesis),
    ("sprintable_link_hypothesis",
     "[일감] 가설을 epic/story에 연결/재연결.",
     LinkHypothesisInput, link_hypothesis),
    ("sprintable_confirm_hypothesis",
     "[일감] 가설 확정(active) 또는 폐기(killed). active 확정은 휴먼 경로만.",
     ConfirmHypothesisInput, confirm_hypothesis),
    # Sprints (8) — E-SECURITY SEC-S8 확장: delete_sprint 제거(에이전트 hard-delete 차단)
    ("sprintable_list_sprints",
     "[일감] 스프린트 목록 조회.",
     ListSprintsInput, list_sprints),
    ("sprintable_sprint_summary",
     "[일감] 스프린트 스토리 상태별 요약.",
     SprintIdInput, sprint_summary),
    ("sprintable_activate_sprint",
     "[일감] 스프린트 활성화 (planning → active).",
     SprintIdInput, activate_sprint),
    ("sprintable_close_sprint",
     "[일감] 진행 중 · 검토 중(active · review) 스프린트 종료 요청(승인 카드 — story 5041: 더는 숨겨지지 않는다)."
     " ⭐닫는 게 아니라 «승인 요청»이다 — 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 실행된다. 응답 status=pending_approval(202)은 실행 완료가 아니니, 사람에게 «승인 카드를 올렸어요» 라고 그대로 전하고 결과는 DM으로 온다(거절·24시간 무응답이면 안 닫힌다). 시작 안 한 스프린트는 sprintable_cancel_planning_sprint.",
     SprintIdInput, close_sprint),
    ("sprintable_delete_sprint",
     "[일감] 스프린트 영구 삭제 요청(승인 카드)."
     " ⭐지우는 게 아니라 «승인 요청»이다 — 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 실행된다. 응답 status=pending_approval(202)은 실행 완료가 아니니, 사람에게 «승인 카드를 올렸어요» 라고 그대로 전하고 결과는 DM으로 온다(거절·24시간 무응답이면 안 지워진다).",
     SprintIdInput, delete_sprint),
    ("sprintable_cancel_planning_sprint",
     "[일감] 시작 안 한(계획 중) 스프린트 접기 — 진행 중 · 검토 중 스프린트는 못 접음(그건 sprintable_close_sprint · admin 권한).",
     SprintIdInput, cancel_planning_sprint),
    ("sprintable_get_velocity",
     "[일감] 스프린트 벨로시티 조회.",
     SprintIdInput, get_velocity),
    ("sprintable_create_sprint",
     "[일감] 스프린트 생성.",
     CreateSprintInput, create_sprint),
    ("sprintable_update_sprint",
     "[일감] 스프린트 수정.",
     UpdateSprintInput, update_sprint),
    # Docs (5) — E-SECURITY SEC-S1 확장: delete_doc 제거(에이전트 삭제 차단)
    ("sprintable_list_docs",
     "[지식] 문서 목록 조회 (tree 또는 tag 필터). 각 항목의 reference_token 필드가 그 문서를"
     " 가리키는 참조 토큰([제목](entity:doc:id))을 준다 — 채팅 등에 그대로 쓰면 참조가"
     " 생긴다(story #2282).",
     ListDocsInput, list_docs),
    ("sprintable_get_doc",
     "[지식] slug 또는 doc_id로 문서 단건 조회(둘 중 하나 필수, story #3324) — 이벤트 payload·"
     "참조 토큰(entity:doc:id)·게이트 neutral_facts가 주는 id를 doc_id에 그대로 넣으면 열린다"
     "(예전엔 slug만 받아 그 id들로 «Doc not found»가 났다). 응답 reference_token 필드가 이"
     " 문서를 가리키는 참조 토큰([제목](entity:doc:id))을 준다 — 채팅 등에 그대로 쓰면 참조가"
     " 생긴다(story #2282).",
     GetDocInput, get_doc),
    ("sprintable_search_docs",
     "[지식] 문서 제목/본문 검색.",
     SearchDocsInput, search_docs),
    ("sprintable_delete_doc",
     "[지식] 문서 영구 삭제 요청(승인 카드)."
     " ⭐지우는 게 아니라 «승인 요청»이다 — 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 실행된다. 응답 status=pending_approval(202)은 실행 완료가 아니니, 사람에게 «승인 카드를 올렸어요» 라고 그대로 전하고 결과는 DM으로 온다(거절·24시간 무응답이면 안 지워진다).",
     DeleteDocInput, delete_doc),
    ("sprintable_create_doc",
     "[지식] 문서 생성. 응답 reference_token 필드가 이 문서를 가리키는 참조 토큰"
     "([제목](entity:doc:id))을 준다 — 채팅 등에 그대로 쓰면 참조가 생긴다(story #2282). "
     "결재가 필요한 문서(draft)면 응답 next_action에 sprintable_submit_for_approval 호출"
     " 명세가 실린다 — 결재 상신은 REST가 아니라 그 도구로 한다.",
     CreateDocInput, create_doc),
    ("sprintable_update_doc",
     "[지식] 문서 수정. 응답 reference_token은 sprintable_create_doc과 동일. next_action"
     " 동봉 규칙도 동일."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("expected_updated_at"),
     UpdateDocInput, update_doc),
    ("sprintable_submit_for_approval",
     "[지식] 문서를 결재 상신한다(draft→pending, 승인 게이트 생성) — 문서 결재 상신은 이"
     " 도구로 한다(REST POST /docs/{id}/transition을 직접 호출하지 않는다). 응답에 상신된"
     " 문서와 그 상신이 실제로 만든 pending 게이트를 함께 반환.",
     SubmitForApprovalInput, submit_for_approval),
    # Analytics (11)
    ("sprintable_get_project_overview",
     "[일감] 프로젝트 개요 통계 조회.",
     SprintableInput, get_project_overview),
    ("sprintable_get_member_workload",
     "[일감] 팀원 워크로드 조회.",
     WorkloadInput, get_member_workload),
    ("sprintable_get_sprint_velocity_history",
     "[일감] 스프린트 벨로시티 히스토리 조회.",
     SprintableInput, get_sprint_velocity_history),
    ("sprintable_search_stories",
     "[일감] 스토리 제목 검색.",
     SearchStoriesInput, search_stories),
    ("sprintable_get_blocked_stories",
     "[일감] in-review 상태 스토리 목록 (블로킹 스토리).",
     SprintFilterInput, get_blocked_stories),
    ("sprintable_get_unassigned_stories",
     "[일감] 담당자 미지정 스토리 목록.",
     SprintFilterInput, get_unassigned_stories),
    ("sprintable_get_overdue_tasks",
     "[일감] 미완료 태스크 목록.",
     OverdueMemberInput, get_overdue_tasks),
    ("sprintable_get_recent_activity",
     "[일감] 최근 프로젝트 활동 조회 — 프로젝트 **전체**의 움직임이다(최근 바뀐 스토리 · 메모에는 담당 · 만든 이 칸이 없어 누구 일인지 못 가른다 — agent_id가 있는 건 에이전트 실행뿐)."
     " 사람 한 명의 일은 my_dashboard(member_id) · list_stories(assignee_id)로 본다." + time_basis_note(),
     ActivityInput, get_recent_activity),
    ("sprintable_get_goal_progress",
     "[일감] 목표 진행 현황 조회.",
     GoalProgressInput, get_goal_progress),
    ("sprintable_get_epic_progress",
     "[일감] [DEPRECATED→sprintable_get_goal_progress] 에픽 진행 현황 조회.",
     GoalProgressInput, get_goal_progress),
    ("sprintable_get_agent_stats",
     "[일감] 에이전트 성과 통계 조회.",
     AgentStatsInput, get_agent_stats),
    ("sprintable_get_project_health",
     "[일감] 프로젝트 전체 건강도 조회.",
     SprintableInput, get_project_health),
    # Core (6) — E-MCP-OPT(story ff6cb90d): list_projects/set_default_project 2종 추가.
    ("sprintable_list_team_members",
     "프로젝트 팀 멤버 목록 조회.",
     SprintableInput, list_team_members),
    ("sprintable_my_dashboard",
     "팀원 대시보드 요약 조회 — 담당 스토리 · 태스크(끝난 것은 안 실림). member_id를 안 주면 이 에이전트 자신의 것이다. 사람이 «내 일 · 내가 한 일»을 물으면"
     " 그 사람의 member id를 member_id로 줘야 그 사람 것이 나온다(받은 글을 보낸 사람 = get_chat_message의 sender.id). 응답 for_member가 누구 것인지 말해 준다(id · name · type)." + time_basis_note(),
     DashboardInput, my_dashboard),
    ("sprintable_list_projects",
     "이 키(멤버)가 접근 가능한 프로젝트 목록 조회(id·이름·org) — 무권한/타조직 미노출.",
     ListProjectsInput, list_projects),
    ("sprintable_set_default_project",
     "이 키의 기본 프로젝트를 서버에 저장(감사 가능) — project_id 없는 후속 호출이 이 프로젝트로"
     " 해소됨. 지정 project_id에 접근권 없으면 403.",
     SetDefaultProjectInput, set_default_project),
    ("sprintable_claim_story",
     "[일감] 현재 작업 중인 스토리를 claim — active_story_id 갱신, 중복 배정 방지. "
     "⚠️story 8b7e52d6: assignee/board는 안 건드립니다(participation만 생성) — "
     "보드 배정 표시·통지 수신자는 이 호출이 아니라 assignee 기준입니다(update_story의 "
     "assignee_id/assignee_ids). 응답의 assignee_ids/hint로 현재 상태를 확인하세요.",
     ClaimStoryInput, claim_story),
    ("sprintable_unclaim_story",
     "[일감] 작업 중인 스토리 claim 해제 — active_story_id = NULL.",
     SprintableInput, unclaim_story),
    ("sprintable_get_workflow_guide",
     "현재 프로젝트 워크플로우 가이드 텍스트 반환 — 에이전트 system prompt 주입용.",
     SprintableInput, get_workflow_guide),
    ("sprintable_get_loop_context",
     "loop의 Context Pack(의미 유사한 과거 loop/결정/성과) 조회 — 에이전트 on-demand pull, read-only.",
     GetLoopContextInput, get_loop_context),
    ("sprintable_lock_files",
     "파일 작업 시작 선언 — 동시 수정 충돌 경고 반환. 작업 완료 후 반드시 unlock_files 호출.",
     LockFilesInput, lock_files),
    ("sprintable_unlock_files",
     "파일 작업 완료 선언 — lock 해제.",
     UnlockFilesInput, unlock_files),
    # A2A HITL writer (1) — E-A2A-완성 S-A3
    ("sprintable_link_gate_to_task",
     "이 gate가 이 A2A task를 블록한다고 명시 선언 — 외부 GetTask가 INPUT_REQUIRED로 승격되고,"
     " 사람이 gate를 승인/거부하면 task가 자동으로 WORKING/REJECTED 복귀한다.",
     LinkGateToTaskInput, link_gate_to_task),
    # A2A 발견 (1) — E-AGENT-ONBOARD·A2A발견 P0-1(story #2597)
    ("sprintable_list_agent_cards",
     "org 내 활성 agent 전원의 A2A AgentCard 열거 — «누구에게 청할지» 발견. optional"
     " skill(예: \"qa\")로 필터해 적임자 후보만 조회. 지시받지 않은 담당자를 스스로 찾아"
     " 위임할 때(예: PR 완료 후 QA 담당 조회) 이 도구로 먼저 발견한 뒤"
     " sprintable_send_chat_message로 청한다.",
     ListAgentCardsInput, list_agent_cards),
    # 비동기 결정 요청 (1) — story #2709(AskUserQuestion 블로킹 대체)
    ("sprintable_request_decision",
     "⛔AskUserQuestion 대신 이걸 쓸 것 — 사람 판단이 필요할 때 블로킹으로 기다리지 말고 이"
     " 도구로 결정을 발행한 뒤 assumption대로 즉시 계속 일한다. 결재함+해당 채팅에 카드로"
     " 뜨고(원탭 승인 — 서명/근거열람 불요), 사람이 답하면 poll_events로 회신이 온다(approve="
     " 가정 확인, reject=note에 실제 답 — 자유텍스트로 옴). options는 힌트일 뿐 강제 아님.",
     RequestDecisionInput, request_decision),
    # Evidence 자기증명 (1) — E-VERIFY V0-S1
    ("sprintable_add_evidence",
     "done을 스스로 증명하는 자기 서명 첨부(PR·배포·지표·발행물 링크 등) — story/task에 evidence"
     " 남김. 선택제(첨부 안 해도 무불이익). 아티팩트를 근거로 삼을 땐 artifact_id를 같이 주면"
     " 그 시각의 버전이 자동 고정된다(그 뒤 아티팩트가 새 버전으로 바뀌어도 이 evidence의"
     " 근거는 안 흔들림). 구조화 페이로드가 필요한 경우(예: 검증 시트) type=\"report\"와"
     " payload를 같이 준다 — payload 예시: {\"kind\": \"verification_sheet\", \"items\":"
     " [{\"name\": \"로그인 흐름\", \"verdict\": \"pass\"}, {\"name\": \"결제 흐름\","
     " \"verdict\": \"fail\", \"note\": \"타임아웃\"}]} (verdict는 pass/fail/n_a 중 하나,"
     " verified_by/verified_at은 서버가 호출자 정보로 자동 채운다).",
     AddEvidenceInput, add_evidence),
    # 판단 칸 (2) — story #2268(D단계, E-CONNECT)
    ("sprintable_add_judgment",
     "판단(judgment)·못 잰 것(unmeasurable)·철회(retraction)·정련(refinement)·세는 법 틀림"
     "(method_error)을 남긴다. Evidence(됐다의 증거)와 별개 — 판정 자체의 기록. retraction/"
     "refinement/method_error는 target_id(무엇에 대한 말인지) 필수.",
     AddJudgmentInput, add_judgment),
    ("sprintable_list_judgments",
     "판단/철회 pull 조회 — work_item_id·method·scope로 좁혀 묻는다. corrections(retraction/"
     "refinement/method_error)는 상한과 무관하게 항상 전체, active는 캡되며"
     " meta.active_omitted_count로 잘린 건수를 알려준다. 각 원소의 correction_ids가"
     " 비어있지 않으면 이미 정정된 것이니 그대로 믿지 말 것.",
     ListJudgmentsInput, list_judgments),
    # 세션 시작 컨텍스트 (1) — story #2268(C-10, E-CONNECT)
    ("sprintable_get_session_context",
     "세션 시작 컨텍스트 — «내» stories/tasks(member_id를 안 주면 이 에이전트 자신의 것 — 사람이 물은 «내 일»이 아니다 · 사람의 일은 그 사람의 member id로) + 거기 붙은 판단/정정 + (since를 주면) 그 뒤"
     " 최근 활동을 한 호출로 준다. since에 직전 세션 종료 시각(ISO 8601)을 주면 그 뒤"
     " 활동만 옴 — 안 주면 recent_activity는 null(모름, 빈 목록 아님). progress.txt 같은"
     " 제품 밖 파일 대신 이 도구가 그 자리를 대신한다."
     # story #4294 AC3 — 서버 422 규칙을 에이전트가 보는 도구 목록에 싣는다(docstring · 필드 주석은 목록에 안 닿음).
     + offset_required_note("since")
     + time_basis_note(),
     SessionContextInput, get_session_context),
    # Visual artifacts (12) — E-CANVAS C1-S3 + C2-S6(코멘트) + C3-S7(편집) + C4-S8(정본 제안) +
    # 핀 저작(story 7fe16274) + story #1922(delete_artifact, soft delete·생성자 전용)
    ("sprintable_create_artifact",
     "[일감] 시각 산출물 생성(에이전트 생성 입구) — 트리(nodes[])로 구조화. 임포트된 raw HTML/이미지는"
     " type=\"html_blob\" 노드 하나로 감싸도 됨. canvas_bounds{w,h}(선택): 렌더 자기 프레임 크기"
     "(CSS px, 양수·≤20000) — sandbox iframe이라 서버가 측정 불가해 선언 필요·미지정=FE 기본 아트보드."
     " ⭐UI·화면·디자인·시각 산출물을 만들 때는 텍스트 설명 대신 이 툴로 구조화해 그린다(사람이"
     " 캔버스에서 보고 코멘트/핀으로 피드백)."
     " ⭐story_id 또는 doc_id(선택) — 작업 맥락이 있으면 잇는 것을 권장(어느 스토리/문서의"
     " 산출물인지 붙어야 검색·backlink·evidence로 나중에 다시 찾긴다). standalone(둘 다 생략)도"
     " 정당한 사용이다 — 강제 아님, 지금 맥락에 붙일 story/doc이 실제로 없으면 그냥 생략."
     " ⭐스크린샷/이미지 증거(story #2707) — base64를 이 도구 호출에 직접 싣지 말 것(토큰 폭증)."
     " 이미지는 이 도구가 아니라 sprintable_import_image_artifact를 쓴다(업로드+artifact 생성을"
     " 한 번에 끝내는 전용 입구 — 이 도구의 nodes[]에 \"미리 올린 이미지 url\"을 손으로 넣는"
     " 2단계 흐름은 없다, story #3767: 그런 «업로드만 하고 url을 돌려주는» 별도 에이전트용 입구가"
     " 백엔드에 없다). 그 도구의 image_path를 쓸 수 있다(서버가 에이전트 컴퓨터에서 돌면 서버가, 변환하는 맥 앱이면 앱이 파일을 읽어 보낸다), Bash/HTTP 클라이언트가 있는"
     " 에이전트가 원콜 대신 직접 curl하고 싶으면 같은 계약의 원시 엔드포인트를 써도 된다:"
     " `POST $SPRINTABLE_API_URL/api/v2/visual-artifacts/import-image`"
     "(JSON body, **multipart 아님** — `{\"title\":..,\"image_base64\":..,\"content_type\":\"image/png\"}`,"
     " base64는 `base64 -i screenshot.png`처럼 파일에서 셸로 인코딩하고 모델이 손으로 재입력하지"
     " 않는다 — 재입력 오탈자로 이미지가 깨진 사고 실측, sprintable_import_image_artifact"
     " 문서와 동일 경고). 헤더 `Authorization: Bearer $AGENT_API_KEY`. 이 한 번의 호출이 업로드"
     "+artifact 생성까지 끝내 응답 자체가 완성된 artifact다(get_artifact와 동형) — 그 뒤"
     " 이 도구(sprintable_create_artifact)를 따로 또 부를 필요가 없다."
     " source는 \"created\"(기본) 또는 \"imported\"만 허용(다른 값은 422).",
     CreateArtifactInput, create_artifact),
    ("sprintable_import_image_artifact",
     "[일감] 이미지 한 번으로 업로드+artifact 생성을 원콜로 처리(story b6b9c52d·#3753) —"
     " MCP 도구 호출만 가능하고 Bash/HTTP 클라이언트가 없는 에이전트를 위한 입구. story #3767:"
     " sprintable_create_artifact 쪽엔 «미리 올린 url을 받는 2단계 흐름»이 없다(그런 별도"
     " 업로드-전용 백엔드 입구 자체가 없음) — 이 도구가 유일한 MCP 경로다."
     " ⭐컴퓨터 안의 그림 파일을 올릴 때는 image_path를 써라(절대 경로 · 그림 파일만 · 20MB — 이 MCP를 에이전트 컴퓨터에서"
     " 직접 돌리면 서버가, 호스팅 서버에 맥 앱(Sprintable 데스크톱)으로 붙었고 그 앱이 이 변환을 하는 버전이면 앱이 그 파일을 그 컴퓨터에서"
     " 읽어 바이트 그대로 보낸다, 모델 출력을 안 거친다). 호스팅(원격) 서버는 자기 디스크만 보므로 앱을 거치지 않은 연결(또는 아직 이 변환을 하지 않는 낡은 앱)의"
     " image_path는 서버 디스크에서 찾다가 거절되고, 거절 글이 «무엇을 하면 되는지»(앱을 최신 버전으로 올린 뒤 에이전트를 새로 시작)를 사람 말로 알려 준다 — 이 MCP를 에이전트 컴퓨터에서"
     " 직접 돌리면(uvx · stdio · 로컬 HTTP) 서버가 곧 그 컴퓨터라 image_path가 그대로 읽힌다. image_base64는 그 밖의 에이전트용 대안이다 — 도구 호출 인자"
     " 텍스트로 그대로 실리므로 호출하는 에이전트 자신이 그 base64 문자열을 «다시 타이핑»해야"
     " 하고, 그 재타이핑 과정에서 오탈자 몇 자만 생겨도 이미지가 깨진 채로 저장된다(실사고"
     " 확인·story #3753) — 대략 수백 KB 이하의 작은 이미지에만 쓰고, 그보다 크면 (image_path가 읽히는 경우면) image_path를"
     " 쓰거나, Bash/HTTP 클라이언트가 있는 에이전트는 이 원콜과 같은 계약의 원시 엔드포인트"
     " `POST $SPRINTABLE_API_URL/api/v2/visual-artifacts/import-image`를 직접 curl해도 된다"
     "(JSON body, 헤더 Authorization: Bearer $AGENT_API_KEY, BE 자체 상한 20MB)."
     " image_base64/image_path는 상호 배타(정확히 하나)."
     " content_type은 image_base64 사용 시 필수(image/*여야 함, 아니면 422) — image_path는"
     " 생략하면 확장자/매직 바이트로 자동 추정(판별 실패 시 오류, 직접 지정도 가능)."
     " 저장 직전 이미지 구조를 서버가 검증한다(매직 바이트·PNG 청크·디코드) — 깨진 이미지는"
     " 422 IMAGE_CORRUPT+사유로 거절되고 저장되지 않는다(사유를 그대로 돌려주니 다시 시도)."
     " story_id/doc_id(선택, sprintable_create_artifact와 동형) — 맥락이 있으면 잇는 것을"
     " 권장, standalone도 정당. 반환은 get_artifact와 동형 artifact 상세(FE-import와 동일하게"
     " 렌더).",
     ImportImageArtifactInput, import_image_artifact),
    ("sprintable_get_artifact",
     "[일감] 시각 산출물 단건 조회(latest 버전 + nodes). ⭐편집/코멘트/핀 작업 전 먼저 현재 상태(노드"
     " 구조·프레임)를 확인할 때.",
     GetArtifactInput, get_artifact),
    ("sprintable_list_artifacts",
     "[일감] 현재 프로젝트 시각 산출물 목록 조회(각 항목=메타+latest 버전 번호·노드 트리 미포함·상세는"
     " get_artifact) — story_id/epic_id/doc_id로 필터(미지정=프로젝트 전체). ⭐특정 story/epic/doc에"
     " 이미 산출물이 있는지 확인하거나 전체 현황을 파악할 때(중복 생성 방지).",
     ListArtifactsInput, list_artifacts),
    ("sprintable_list_artifact_comments",
     "[일감] artifact 코멘트 스레드 조회(요소/좌표 앵커·resolve 상태) — 휴먼 피드백 왕복 입구. ⭐산출물에"
     " 반응하기 전 먼저 미해결 코멘트가 있는지 확인할 때.",
     ListArtifactCommentsInput, list_artifact_comments),
    ("sprintable_add_artifact_comment",
     "[일감] artifact에 코멘트 추가(요소/좌표 앵커·답글 가능) — 대상자에게 이벤트 전파. ⭐산출물의 특정"
     " 요소/위치에 의견·질문을 남길 때(바로 고치지 않고 논의가 필요할 때 — edit 대신 이것).",
     AddArtifactCommentInput, add_artifact_comment),
    ("sprintable_edit_artifact",
     "[일감] artifact 요소를 operations[]로 편집(휴먼 딸깍과 같은 경로·항상 새 버전·이벤트 전파). 각 op="
     "{op:add|update|delete, id, type?, props?}. ⭐update/delete 대상 노드는 `id` 필드로 지정"
     "(get_artifact의 node.id·코멘트 앵커 node_id 아님)·add는 type 필수. canvas_bounds{w,h}(선택):"
     " 프레임 크기 재선언 — 미지정 시 직전 버전 값 유지·operations 비우고 이것만 보내도 유효"
     "(둘 다 비면 오류). ⭐기존 산출물을 수정할 때는 create_artifact로 새로 만들지 말고 이걸로"
     "(새 버전 생성·이전 버전은 그대로 보존).",
     EditArtifactInput, edit_artifact),
    ("sprintable_list_spec_pins",
     "[일감] artifact 최신 버전의 스펙 핀 목록 조회(description pane 저작 대상 — 코멘트와 별개 레이어)."
     " 작성자/시간 미노출(감시금지). ⭐요소별로 이미 지정된 핸드오프 스펙을 편집 전에 확인할 때.",
     ListSpecPinsInput, list_spec_pins),
    ("sprintable_create_spec_pin",
     "[일감] artifact에 스펙 핀 추가 — 요소/좌표에 description(핸드오프 스펙)을 앵커. anchor_type="
     "\"coord\"면 anchor_x/anchor_y(canvas_bounds 좌표계, 0 이상) 둘 다 필수·node_id 금지."
     " \"node\"면 node_id(get_artifact의 node.id) 필수·좌표 금지. description은 non-empty 강제"
     "(빈 스펙 저장 불가). 핀은 최신 버전에 붙고 이후 edit_artifact마다 자동 계승(node 앵커는"
     " 그 노드가 삭제되면 핀도 함께 소멸). ⭐산출물의 특정 요소/위치를 콕 집어 스펙(치수·색상·동작"
     " 등 핸드오프 설명)을 못박을 때 — 자유 코멘트(add_artifact_comment) 대신 이걸로.",
     CreateSpecPinInput, create_spec_pin),
    ("sprintable_update_spec_pin",
     "[일감] 스펙 핀 description 재저작(덮어씀·스레드/이력 없음) — 최신 버전 소속 핀만 대상. ⭐기존 스펙"
     " 핀의 설명을 정정·보강할 때.",
     UpdateSpecPinInput, update_spec_pin),
    ("sprintable_delete_spec_pin",
     "[일감] 스펙 핀 삭제 요청(최신 버전 소속만 대상 · 승인 카드). ⭐더 이상 유효하지 않은 스펙 핀을 치울 때. 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 지워진다(응답 status=pending_approval — 실행 완료가 아니다).",
     DeleteSpecPinInput, delete_spec_pin),
    ("sprintable_delete_artifact",
     "[일감] artifact 삭제(soft delete — deleted_at만 세팅, 자식 row 물리삭제 없음). **생성자만"
     " 삭제 가능**(story/task/epic처럼 admin/owner가 아니라 생성자 본인만·403 시 '생성자만 삭제할"
     " 수 있습니다'). 삭제 후 get_artifact/list_artifacts에서 더 이상 노출되지 않는다. ⭐잘못"
     " 만들었거나 빈/중복 산출물을 치울 때(재발행 대신 이걸로 정리).",
     DeleteArtifactInput, delete_artifact),
    ("sprintable_propose_canonical_version",
     "[신뢰] 이 버전을 정본으로 제안(게이트 생성) — 제안만, 승인/반려는 항상 휴먼. ⭐이 버전이 확정될"
     " 준비가 됐다고 판단될 때 휴먼 승인을 요청.",
     ProposeCanonicalInput, propose_canonical_version),
    # Chat (5)
    ("sprintable_list_conversations",
     "[조직] 내가 참여한 방 목록 — 알림이 안 왔어도 스스로 점검하는 백스톱(story #3331)."
     " id를 몰라도 되는 유일한 대화 발견 경로다. 방은 조직의 것이고 프로젝트는 표시라(story #4846)"
     " project_id를 안 주면 조직 안 내 모든 방(프로젝트 없는 방 포함)을 준다 — 프로젝트가 여럿이어도"
     " 오류 없음. project_id를 주면 그 프로젝트의 방만, `only_without_project=true`면 프로젝트 없는 방만."
     " 각 줄이 자기 project_id·project_name(없으면 null)을 말한다 — send/list_chat_messages/get_chat_message는"
     " conversation_id를 이미 알아야 하는데, 그 id를 얻을 방법이 이 도구뿐이었다(채널로"
     " 밀려오지 않은 방은 존재 자체를 몰랐다). 세션 시작 시·긴 정지 후 재기동 시 «내 앞으로"
     " 뭐가 왔는지» 먼저 이걸로 훑을 것. id·type·title·participants·last_read_at·"
     " unread_count·latest_message를 준다. ⛔`create_conversation`은 조회가 아니라 매번"
     " 새 방을 만드는 도구다(dedup 없음) — 기존 방이 있는지 확인할 땐 이걸 먼저 쓸 것,"
     " create_conversation을 조회 우회로 쓰면 빈 방만 하나 더 생긴다.",
     ListConversationsInput, list_conversations),
    ("sprintable_update_chat_message",
     "[조직] 내가 보낸 블록 카드를 같은 자리에서 갱신 — 진행 보고 · PR처럼 이어지는 카드를 새 글로 쌓지 않고 고친다(깨움 · 알림 없음 · 카드에 «업데이트됨 · 시각 · n번째»). 새 블록은 blocks로, 또는 틀 이름 + 값(preset · values)으로"
     " 준다(둘 중 하나 · send_chat_message와 같은 규칙). 진행 카드의 «한 줄만» 움직일 땐 카드를 다시 보내지 말고 patch로 준다 — [{block, item, status 또는 percent 또는 detail}] (번호는 0부터 · blocks · preset과는 같이 못 줌). 내가 보낸 글만 · 블록이 든 글만 · 지운 글은 안 된다. 사람이 이미 답한 선택지 블록은 그 자리 · 그 모양 그대로 둬야 통과(아니면 409).",
     UpdateChatMessageInput, update_chat_message),
    ("sprintable_list_chat_presets",
     "[조직] 채팅으로 보낼 수 있는 틀(preset) 목록 — 진행 보고 · PR · 결정 요청처럼 «이름 + 값»만 보내면 서버가 카드 블록으로 펼친다. 기본 틀에 더해 이 조직의 관리자가 만든 틀(이름이 org.로 시작)도 나온다."
     " 각 틀의 이름 · 제목 · 쓰임 · 칸(필수 여부 · 낱말 목록 · 목록 칸의 키)을 준다. 깨진 조직 틀은 broken: true + broken_reason이 붙고, 그 틀로 보내면 카드 대신 글로만 가니 쓰지 않는다. 보낼 땐 `sprintable_send_chat_message`에"
     " `preset`(이름)과 `values`(칸 값)를 준다 — 블록을 손으로 짓는 것보다 짧고, 카드 모양이 늘 같다.",
     ListChatPresetsInput, list_chat_presets),
    ("sprintable_send_chat_message",
     "[조직] 사람에게 날짜 · 글 · 선택 같은 값을 물어야 하면 글로 되묻지 말고 blocks의 form 카드 한 장(칸 1~10개 · 종류: text · date · check · multi · slider)으로 보낸다. 사람이 칸을 채워 보내면 값이 block_answer.values로 온다. 여러 항목의 상태 · 진행 · 수치(목록 · 표 · 여러 숫자)를 사람에게 보고하면 content는 머리말 한 줄 · 내용은 blocks(또는 preset). 값이 둘 이상이면(예: 상태별 개수) 한 줄에 들어가도 카드. 하나를 묻는 짧은 물음(몇 개 · 누구 · 언제)의 답이 값 하나이면 카드 없이 글 한 줄로 답하되 그 글도 이 대화방에 보낸다(터미널에만 쓰지 않는다). 상태 · 진행 글은 message_kind를 ack, 끝 보고는 result로 보낸다. 안 달면 받는 에이전트가 읽기만 했을 때 그 글이 한 번 더 갈 수 있다. conversation thread에 채팅 메시지 발송(사람이 대화에서 말을 걸고 답이 필요하면 그 대화에 이 도구로 남긴다 · 이벤트 · 결과 · 남에게 한 말은 답할 일이 아니다 · 터미널에만 쓴 답은 사람에게 닿지 않는다 · 자기 질문 도구(AskUserQuestion)도 이 방 사람에게 닿지 않으니 사람에게 물을 때는 선택지 카드나 request_decision으로) — 진행 보고 · 선택지(사람이 단추로 고름) · 표는 글 대신 카드로: blocks로 진행 · 선택지 · 표 · 필드 · 물건 카드를 방에 한 장의"
     " 카드로 보낼 수 있다(진행 보고·결과 표는 긴 글 대신 blocks로 — 또는 틀 이름 + 값(preset · values)으로 서버가 펼치게, 목록은 sprintable_list_chat_presets). conversation_id로 대화를 지정(thread_id는"
     " 폐기 예정 별칭 — story #2427: 이 도구들의 «응답» thread_id는 대화 ID가 아니라 회신 스레드"
     " ID이므로, 응답을 보고 그대로 다시 부를 때는 conversation_id를 쓸 것). mentions="
     "[{type:\"doc\"|\"story\"|\"epic\", id, title?}]로 human `#`-검색 mention과 동형인"
     " `[title](entity:<type>:id)` 토큰을 content에 합성(title 생략 시 서버가 canonical title로"
     " 만든 reference_token을 그대로 재사용 — content에 직접 `[제목](entity:...)` 문자열을 손으로"
     " 짓지 말 것: 제목에 `]`가 들어가면(예: \"[TAG] 제목\" 관례) 파서가 못 읽는다) — agent 발신"
     " 메시지에서도 링크/backlink가 동작하게 한다.",
     SendChatInput, send_chat_message),
    # story 5100 (다): the shortest road for the report a bare agent writes as plain text — its arguments ARE the card (headline · items · stats); it posts through send_chat_message.
    ("sprintable_send_progress_report",
     "[조직] 여러 항목의 상태 · 진행 · 수치(목록 · 표 · 여러 숫자)를 사람에게 보고할 때 이 도구를 쓴다. 이미 보낸 진행 카드의 진행이 바뀌면 새로 보내지 말고 sprintable_update_chat_message의 patch로 그 줄만 고친다. 보낼 땐 headline(머리말 한 줄) · items(항목별 상태: label · status pending|active|done|blocked · percent? · detail?) ·"
     " stats(맨 위 수치: label · value)를 주면 방에 한 장의 카드(머리말 · 수치 · 진행 목록)로 간다. 긴 글을 send_chat_message의 content에 쓰는 대신 이걸 부른다"
     " (conversation_id = 보고를 받을 방 · 보내는 길 · 응답은 send_chat_message와 같다). 값이 둘 이상이면(예: 상태별 개수) 한 줄에 들어가도 이 도구로 카드. 하나를 묻는 짧은 물음(몇 개 · 누구 · 언제)의 답이 값 하나이면 이 도구를 쓰지 않고 글 한 줄로 답하되 그 글도 이 대화방에 보낸다. 사람에게 하나를 고르게 하려면 선택지 카드나 request_decision을 쓴다.",
     SendProgressReportInput, send_progress_report),
    ("sprintable_create_conversation",
     "[조직] 새 conversation thread **생성**(조회 아님 — dedup 없이 매 호출 신규 방을 만든다,"
     " story #3331). 이 방이 이미 있는지 확인하고 싶으면 먼저 `sprintable_list_conversations`를"
     " 쓸 것 — 이 도구를 조회 우회로 쓰면 빈 방만 하나 더 생긴다. project_id는 선택(story #4846):"
     " 주면 그 프로젝트의 방, 안 주면 키의 기본 프로젝트가 하나면 그것, 없으면 프로젝트 없는 방 — 프로젝트가"
     " 여럿이어도 오류 없다.",
     CreateConversationInput, create_conversation),
    ("sprintable_list_chat_messages",
     "[조직] conversation thread 메시지 목록 조회. conversation_id로 대화를 지정(thread_id는"
     " 폐기 예정 별칭 — 응답의 thread_id는 대화 ID가 아니라 각 메시지의 회신 스레드 ID, story #2427).",
     ListChatMessagesInput, list_chat_messages),
    ("sprintable_get_chat_attachment",
     "[조직] 채팅 메시지 첨부 하나의 내용 읽기(story 4646). message_id + index(0부터)로 지정 — 이미지는 사진으로 보이고,"
     " 텍스트는 본문으로 나온다. 크기가 크거나 읽을 수 없는 첨부는 메타(이름·형식·크기·이유)만. 첨부를 읽을 때는 이 도구를 쓴다.",
     GetChatAttachmentInput, get_chat_attachment),
    ("sprintable_show_in_chat",
     "[조직] 이 대화방에 장 · 문서 · 스프린트 보드 같은 «카드»를 꽂기(story 5034). 사람에게 장 · 문서를 보여 줄 땐 보통 이 도구가 필요 없다 — 내 메시지에 그 객체의 reference_token을 그대로 넣으면 서버가 글 아래에 카드로 보인다(story 5059)."
     " 이 도구는 글 없이 카드만 꽂을 때 · 스프린트 보드(kanban) · 에이전트 배치(deploy)에 쓴다. conversation_id + kind(story · epic · task · sprint · doc · artifact · hypothesis · evidence · kanban · deploy) + ref(그 객체의 id ·"
     " kanban은 스프린트 id · deploy는 에이전트 멤버 id — 그 방 프로젝트에 이 에이전트가 들어 있는지 보여 주고 권한 있는 사람이 넣고 뺄 수 있는 카드)만 말한다 — 카드의 모양 · 제목은 서버와 보는 사람 몫. 내가 그 객체를 볼 수 있을 때만(deploy는 내가 그 방의 프로젝트를 볼 수 있고 대상이 조직 안 에이전트일 때만) 내 메시지로 올라가고, 볼 수 없거나 없는 객체는 둘 다 같은 404 «Target not found»(누가 볼 수 있다는 힌트 없음).",
     ShowInChatInput, show_in_chat),
    ("sprintable_get_chat_message",
     "[조직] conversation thread 내 메시지 단건 원문 조회(message_id로 즉시 픽업). ⭐웹훅 payload가"
     " 잘렸거나 원문이 의심될 때 재발신 요청 대신 이걸로 먼저 확인 — conversation_id=대화 id"
     "(thread_id는 폐기 예정 별칭), message_id=조회할 메시지 id(top-level·리플 공용). ⚠️응답의"
     " thread_id는 대화 ID가 아니라 그 메시지의 회신 스레드 ID다(story #2427) — 응답을 보고 그대로"
     " 다시 부를 때는 응답의 conversation_id를 쓸 것.",
     GetChatMessageInput, get_chat_message),
    ("sprintable_list_user_blocks",
     "[조직] 내 차단 목록 — 내가 차단한 멤버(member id)와 차단한 때(story #4430). 차단한 멤버의 메시지는 내 알림 ·"
     " 이벤트에서 빠진다 — 누군가의 메시지가 계속 안 온다면 여기서 먼저 확인. 풀기는 `sprintable_remove_user_block`.",
     ListUserBlocksInput, list_user_blocks),
    ("sprintable_remove_user_block",
     "[조직] 내 차단 하나 풀기(member_id = 차단을 풀 멤버 id) — 그 멤버의 메시지가 다시 온다(story #4430). 없는 차단을"
     " 풀어도 오류 없음(변화 없음). 차단 목록은 `sprintable_list_user_blocks`.",
     RemoveUserBlockInput, remove_user_block),
    # Meetings (6)
    ("sprintable_list_meetings",
     "[일감] 프로젝트 미팅 목록 조회."
     # story #4329 — 서버가 date_from · date_to를 읽게 되며 4294 오프셋 규칙이 붙었다.
     + offset_required_note("date_from", "date_to"),
     ListMeetingsInput, list_meetings),
    ("sprintable_get_meeting",
     "[일감] 미팅 상세 조회.",
     MeetingIdInput, get_meeting),
    ("sprintable_create_meeting",
     "[일감] 미팅 생성."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("date"),
     CreateMeetingInput, create_meeting),
    ("sprintable_update_meeting",
     "[일감] 미팅 수정 (raw_transcript/ai_summary/decisions/action_items 포함)."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("date"),
     UpdateMeetingInput, update_meeting),
    ("sprintable_delete_meeting",
     "[일감] 미팅 삭제 요청(승인 카드). 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 지워진다(응답 status=pending_approval — 실행 완료가 아니다).",
     MeetingIdInput, delete_meeting),
    ("sprintable_trigger_ai_summary",
     "[일감] 미팅 AI 요약 생성 트리거.",
     MeetingIdInput, trigger_ai_summary),
    # Standup (8)
    ("sprintable_standup_missing",
     "[일감] 스탠드업 미제출 멤버 조회.",
     StandupDateInput, standup_missing),
    ("sprintable_standup_history",
     "[일감] 최근 스탠드업 히스토리 조회." + time_basis_list_note(),
     StandupHistoryInput, standup_history),
    ("sprintable_get_standup",
     "[일감] 멤버+날짜 기준 스탠드업 조회.",
     GetStandupInput, get_standup),
    ("sprintable_save_standup",
     "[일감] 스탠드업 저장/업데이트.",
     SaveStandupInput, save_standup),
    ("sprintable_list_standup_entries",
     "[일감] 날짜 기준 스탠드업 목록 조회." + time_basis_list_note(),
     ListStandupEntriesInput, list_standup_entries),
    ("sprintable_get_retro_session_by_sprint",
     "[일감] 스프린트 레트로 세션 조회 (없으면 생성).",
     GetRetroSessionInput, get_retro_session),
    ("sprintable_update_retro_action_status",
     "[일감] 레트로 액션 아이템 상태 변경.",
     UpdateRetroActionStatusInput, update_retro_action_status),
    ("sprintable_checkin_sprint",
     "[일감] 스프린트 체크인 — 진행률 + 스탠드업 미제출 현황.",
     CheckinSprintInput, checkin_sprint),
    # Retro (7)
    ("sprintable_list_retro_sessions",
     "[일감] 레트로 세션 목록 조회.",
     ListRetroSessionsInput, list_retro_sessions),
    ("sprintable_create_retro_session",
     "[일감] 레트로 세션 생성.",
     CreateRetroSessionInput, create_retro_session),
    ("sprintable_vote_retro_item",
     "[일감] 레트로 아이템 투표 — 투표자는 호출자 자신(서버가 인증에서 정한다 · 대리 투표 없음).",
     VoteRetroItemInput, vote_retro_item),
    ("sprintable_add_retro_action",
     "[일감] 레트로 액션 아이템 추가.",
     AddRetroActionInput, add_retro_action),
    ("sprintable_change_retro_phase",
     "[일감] 레트로 세션 단계 변경.",
     ChangeRetroPhaseInput, change_retro_phase),
    ("sprintable_add_retro_item",
     "[일감] 레트로 아이템 추가 (good/bad/improve).",
     AddRetroItemInput, add_retro_item),
    ("sprintable_export_retro",
     "[일감] 레트로 마크다운 내보내기.",
     ExportRetroInput, export_retro),
    # Rewards (3)
    ("sprintable_get_wallet",
     "[조직] 팀원 보상 잔액 조회 — member_id의 이 프로젝트 잔액(balance). 본인 또는 조직 관리자만.",
     GetWalletInput, get_wallet),
    ("sprintable_give_reward",
     "[조직] 팀원 보상/패널티 지급 요청(승인 카드). 서버가 카드를 올리고 사람이 누르면 그 사람 이름·권한으로 지급된다(응답 status=pending_approval — 실행 완료가 아니다).",
     GiveRewardInput, give_reward),
    ("sprintable_get_leaderboard_v2",
     "[조직] 보상 리더보드 조회 — 이 프로젝트 순위. period(all · daily · weekly · monthly, 기본 all) · limit(1~100, 기본 50).",
     GetLeaderboardInput, get_leaderboard_v2),
    # Watches (3) — story #4536: they live on the server, past the session
    ("sprintable_watch",
     "[일감] 서버에 감시 하나를 건다 — 세션이 끝나거나 다시 켜져도 살아 있고, 일어나면 이 에이전트 스트림에 "
     "`watch.fired` 이벤트로 한 번 온다(꺼져 있었으면 다시 붙을 때 첫 일감). condition: "
     "`github.pr_merged`(target {repo:\"owner/name\", pr}) · `github.pr_checks_completed`(같은 target · 열린 PR) · "
     "`deploy.serving`(target {service:\"backend\", repo, pr} = 내 PR이 서빙되면 · 또는 {service:\"backend\", commit}). "
     "서버가 본 적 없는 PR은 422 PR_NOT_SEEN(푸시나 CI가 한 번 돈 뒤 다시) · 병합 없이 닫힌 PR은 422 "
     "PR_CLOSED_UNMERGED · 이미 일어난 일이면 걸자마자 온다. expires_in_hours 1~720(기본 168). GitHub를 "
     "폴링하지 말고 이 도구로 기다릴 것.",
     WatchInput, watch),
    ("sprintable_unwatch",
     "[일감] 이 에이전트가 건 감시 하나를 푼다(남의 감시는 404).",
     UnwatchInput, unwatch),
    ("sprintable_list_watches",
     "[일감] 이 에이전트가 건 감시 목록 — 기본은 살아 있는 것만, include_done=true면 불 붙은 것 · 푼 것 · "
     "만료된 것까지(fired_fact에 일어난 사실).",
     ListWatchesInput, list_watches),
    # Notifications (3)
    ("sprintable_check_notifications",
     "알림 목록 조회.",
     CheckNotificationsInput, check_notifications),
    ("sprintable_mark_notification_read",
     "[조직] 알림 읽음 처리.",
     MarkNotificationReadInput, mark_notification_read),
    ("sprintable_mark_all_notifications_read",
     "[조직] 전체 알림 읽음 처리.",
     MarkAllNotificationsReadInput, mark_all_notifications_read),
    # story 5141 — the app version of each computer
    ("sprintable_list_computer_versions",
     "조직의 컴퓨터마다 맥 앱 버전 — 이름 · 앱 버전 · 본 시각 · 마지막으로 소식 들은 시각(비밀 없는 값만). 버전을 안 알려 준 옛 앱은 «모름 (오래된 앱)».",
     ListComputerVersionsInput, list_computer_versions),
    # Audit (1)
    ("sprintable_list_audit_logs",
     "[신뢰] 권한 감사 로그 조회 (Admin/Owner 전용).",
     ListAuditLogsInput, list_audit_logs),
    # Agent Runs (3)
    ("sprintable_emit_event",
     "[일감] 에이전트 런 이벤트 발행."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("finished_at", "started_at"),
     EmitEventInput, emit_event),
    ("sprintable_update_run_status",
     "[일감] 에이전트 런 상태 업데이트."
     # story #4330 AC4 — 본문 일시도 오프셋 필수(없으면 422 DATETIME_OFFSET_REQUIRED).
     + offset_required_note("finished_at", "started_at"),
     UpdateRunStatusInput, update_run_status),
    ("sprintable_poll_events",
     "에이전트 수신 대기 이벤트 폴링.",
     PollEventsInput, poll_events),
    # Webhooks (3)
    ("sprintable_list_webhook_configs",
     "[조직] Webhook config 목록 조회.",
     ListWebhookConfigsInput, list_webhook_configs),
    ("sprintable_upsert_webhook_config",
     "[조직] Webhook config 생성/수정. secret 설정 시 HMAC 서명 활성화.",
     UpsertWebhookConfigInput, upsert_webhook_config),
    ("sprintable_delete_webhook_config",
     "[조직] Webhook config 삭제.",
     DeleteWebhookConfigInput, delete_webhook_config),
    # Events registry (2) — story #2634
    ("sprintable_publish_event",
     "[조직] 이벤트 레지스트리(#2632) 기반 프리셋/커스텀 이벤트 발행. sprintable_emit_event(에이전트 "
     "런 텔레메트리)와 다른 도구 — 이건 도메인 이벤트를 escalation/broadcast 대상에게 챗으로 전달한다.",
     PublishEventInput, publish_event),
    ("sprintable_list_event_definitions",
     "[조직] 발행 가능한 이벤트 정의 카탈로그 조회(프리셋 ∪ 이 org 커스텀). publish_event 호출 전 "
     "payload_schema 확인용.",
     ListEventDefinitionsInput, list_event_definitions),
    # Events registry — org 커스텀 등록(2) — story #2636. publish/list(events 그룹)와 분리된
    # admin 그룹(등록=org 관리 행위, toolset.py 키워드 참조).
    ("sprintable_register_event_definition",
     "[조직] org 커스텀 이벤트 정의 등록(admin/owner 전용). key 네임스페이스·payload_schema "
     "additionalProperties 게이트·routing(payload_field 또는 target=none만)을 강제한다. "
     "name(사람이 보는 이름 · 필수 · key와 달라야 함)과 description(선택)을 함께 보낸다.",
     RegisterEventDefinitionInput, register_event_definition),
    ("sprintable_update_event_definition",
     "[조직] org 커스텀 이벤트 정의 수정/비활성화(admin/owner 전용). enabled=false가 삭제 "
     "수단(soft). payload_schema/routing 변경 시 재검증+version 범프.",
     UpdateEventDefinitionInput, update_event_definition),
    # 채널 글 초안 폐기 — story #3614(2026-09-07)
    ("sprintable_withdraw_channel_post_draft",
     "[일감] 채널 글 초안을 폐기(withdraw)한다 — 작성자(에이전트 포함) 또는 org owner/"
     "admin만. 변경 요청을 받아들일 수 없을 때 재상신 대신 스스로 닫는 길. 열린(pending) "
     "게이트는 사유 「작성자가 폐기」로 rejected 종결, 이미 발행된 초안은 409(발행 취소는 "
     "별도 unpublish 경로). 이미 폐기된 초안 재호출은 멱등.",
     WithdrawChannelPostDraftInput, withdraw_channel_post_draft),
    # 채널 · 사이트 글 도구 — story #4581(2026-10-06): 런처의 sprintable-channel 플러그인에만 있던 것을
    # 호스티드로(앱 세션은 sprintable-desktop 대리로 같은 도구를 얻는다). 발행 자체는 없다 — 초안 · 게이트
    # 상신 · 결과 읽기까지(실 발행은 사람 승인 뒤 서버 몫).
    ("sprintable_create_channel_post_draft",
     "[일감] 작업(work_item_id)에 붙는 채널 글 초안을 만들거나(첫 호출) 새 버전으로 고친다(같은 작업 · "
     "연결로 다시 부름). connection_id는 sprintable_list_channel_connections에서. 연결이 비활성이면 409 "
     "CHANNEL_CONNECTION_NOT_ACTIVE · 글이 채널 한도를 넘으면 422 CHANNEL_TEXT_TOO_LONG(그대로 돌려줌).",
     CreateChannelPostDraftInput, create_channel_post_draft),
    ("sprintable_submit_channel_post_draft",
     "[일감] 채널 글 초안 버전(version_id 생략=최신)을 external_publish 게이트에 올려 사람 승인을 받는다 — "
     "승인 뒤 발행은 서버가 한다. 승인 역할 없음 · 다른 초안이 게이트를 쥠 · 콘텐츠 규칙 위반은 BE 거절 그대로.",
     SubmitChannelPostDraftInput, submit_channel_post_draft),
    ("sprintable_get_channel_post_publication",
     "[일감] 채널 글 초안 하나 — 상태 · 버전 · 발행 결과(퍼머링크 등)를 서버가 준 그대로 읽는다.",
     GetChannelPostPublicationInput, get_channel_post_publication),
    ("sprintable_list_channel_connections",
     "[일감] 이 조직의 채널 연결 중 에이전트가 쓸 수 있는 것(id · 채널 · 계정 이름 · 상태). 자격 값은 없다.",
     ListChannelConnectionsInput, list_channel_connections),
    ("sprintable_get_my_channel_connection_status",
     "[일감] 작업(work_item_type · work_item_id)이 지금 선 레시피 단계에 묶인 채널 연결의 상태(needs_reauth "
     "등) — 발행 단계에서 한 번. needs_reauth면 발행하지 말고 사람에게 재연결을 부탁할 것.",
     GetMyChannelConnectionStatusInput, get_my_channel_connection_status),
    ("sprintable_attach_channel_post_image",
     "[일감] 채널 글 초안에 이미지 하나(image_base64 · content_type)를 붙인다 — 새 초안 버전이 생긴다.",
     AttachChannelPostImageInput, attach_channel_post_image),
    ("sprintable_get_channel_post_video_upload_url",
     "[일감] 채널 글 초안 영상 1/2단계 — 서명된 올림 주소(upload_url · object_path · 필요한 PUT 헤더)를 받는다. "
     "그 주소로 영상 바이트를 PUT한 뒤 sprintable_confirm_channel_post_video.",
     GetChannelPostVideoUploadUrlInput, get_channel_post_video_upload_url),
    ("sprintable_confirm_channel_post_video",
     "[일감] 채널 글 초안 영상 2/2단계 — 올린 객체(object_path)를 초안에 붙인다(새 초안 버전).",
     ConfirmChannelPostVideoInput, confirm_channel_post_video),
    ("sprintable_create_site_post_draft",
     "[일감] 작업에 붙는 사이트 글(블로그) 초안을 만들거나 새 버전으로 고친다(title · slug · lang · summary · "
     "body_md 필수 · tags · media_manifest 선택). campaign_id · connection_id는 준 것만 싣는다(안 주면 이전 값 유지).",
     CreateSitePostDraftInput, create_site_post_draft),
    ("sprintable_submit_site_post_draft",
     "[일감] 사이트 글 초안 버전(version_id 생략=최신)을 external_publish 게이트에 올린다 — 승인 뒤 발행은 서버 몫.",
     SubmitSitePostDraftInput, submit_site_post_draft),
    ("sprintable_get_site_post_publication",
     "[일감] 사이트 글 초안의 발행 결과(호스티드 사이트 발행 정보)를 서버가 준 그대로 읽는다.",
     GetSitePostPublicationInput, get_site_post_publication),
    # 발행물 1일·7일 인사이트 — story #3651(2026-09-07). 블루프린트 §7 Phase 2 AC
    # 「1일·7일 성과를 비교해 후속 스토리를 만든다」의 에이전트 몫(스토리 생성 자체는
    # 기존 sprintable_add_story).
    ("sprintable_get_publication_insights",
     "[일감] 발행물의 1일·7일 인사이트 스냅샷 목록 + 둘 사이 키별 델타(v7-v1)를 준다 — "
     "publication_id 직접 지정 또는 draft_id로 「마지막 발행」을 대신 찾음(초안 미발행 "
     "시 그 사실을 알림). delta_1d_to_7d는 두 스냅샷 모두 captured일 때만 채워지고, "
     "미도래(pending)·실패(failed)면 null+사유. 한쪽이라도 미제공(null)인 지표는 델타도 "
     "null(0과 섞지 않음). 후속 스토리는 이 도구가 대신 안 만든다 — sprintable_add_story를 쓸 것.",
     GetPublicationInsightsInput, get_publication_insights),
    # 조직 콘텐츠 규칙 읽기 — story #3769(2026-09-10). content_rules.py docstring(story
    # #3471)이 약속한 「에이전트가 GET으로 읽는」 길의 MCP 표면. BE 신설 0(기존 GET 둘
    # 병합). 초안 작성 전 먼저 호출하는 도구(create_channel_post_draft 계열)와 짝.
    ("sprintable_get_content_rules",
     "[조직] 조직 콘텐츠 규칙(참고 넷: tone·taxonomy·channel_priority·brand_kit + 기계검사 "
     "둘: banned_terms·utm_rules/require_utm)과 생성 예산 상태(generation_budget_status)를 "
     "함께 읽는다. 채널·사이트 글 초안을 쓰기 전에 먼저 이 도구를 불러 톤·택소노미·브랜드 "
     "킷을 반영할 것 — 금칙어·UTM은 제출 시점에 서버가 기계로도 재검사하지만, 톤·택소노미· "
     "채널 우선순위·브랜드 킷은 서버가 강제하지 않는 선언값이라 에이전트가 스스로 지켜야 "
     "한다. 규칙을 한 번도 설정 안 한 조직은 rules:{}·version:0(빈 상태 그대로, 위반 아님).",
     GetContentRulesInput, get_content_rules),
]

# story 5059 (D): a tool the client should have in hand from the start of a session, not only after it searches for it (Claude Code reads `anthropic/alwaysLoad`; a client that does not know the key ignores it)
# story 5063 (K3): the send tool and the list of forms too — a bare agent that has to SEARCH for «how do I send a card» never does
_TOOL_META: dict[str, dict] = {name: {"anthropic/alwaysLoad": True} for name in ("sprintable_show_in_chat", "sprintable_send_chat_message", "sprintable_list_chat_presets", "sprintable_send_progress_report")}

for _name, _doc, _cls, _fn in _TOOL_DEFS:
    mcp.tool(meta=_TOOL_META.get(_name))(_flat(_name, _doc, _cls, _fn))


# ── E-MCP S3: 부팅 시 허용 toolset만 노출 (schema/list 컨텍스트 절감) ─────────────
# S2의 call-time wrapper(호출 차단)는 그대로 유지 — S3는 list/schema에서 허용 밖 도구를 숨겨
# 컨텍스트를 절감하는 UX 레이어(defense-in-depth). 규칙은 동일하게 is_tool_allowed(SSOT) 공유.
def disallowed_tools(scope: list[str] | None) -> list[str]:
    """주어진 scope에서 허용되지 않는 등록 도구명 목록 (순수 — mcp 미변경)."""
    return [name for name, _doc, _cls, _fn in _TOOL_DEFS if not is_tool_allowed(name, scope)]


def filter_tools_by_scope(scope: list[str] | None) -> int:
    """허용 밖 도구를 MCP 레지스트리에서 제거(부팅 시 1회). 제거 수 반환.

    scope=None(매니페스트 fetch 실패/미바인딩) → 레거시 비파괴셋(destructive만 숨김)로 graceful degrade.
    _ALWAYS_ALLOWED(ping 등)는 is_tool_allowed가 항상 True라 보존.
    """
    removed = 0
    for name in disallowed_tools(scope):
        try:
            mcp.remove_tool(name)
            removed += 1
        except Exception:
            logger.debug("remove_tool skipped for %s (not registered)", name)
    return removed
