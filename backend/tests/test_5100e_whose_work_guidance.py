"""story 5100 (today-mine) — the MCP tool words say WHOSE the answer is. Dev probe 12-03: all 6 prose answers of Claude (0 of the 4 card answers) called get_session_context («내 stories/tasks» = the AGENT's) and 4 of 6 called my_dashboard with no member_id
(= the agent's own dashboard) — «nothing assigned to you». The words below are read where the agent reads them first (the tool list + the argument descriptions); the answer's own `for_member` is pinned in test_5100e_for_member_realdb.py."""
from __future__ import annotations

import pytest

from app.routers.session_context import SessionContextResponse
from app.schemas.dashboard import DashboardResponse, ForMember
from sprintable_mcp import server
from sprintable_mcp.tools.core import DashboardInput
from sprintable_mcp.tools.session_context import SessionContextInput
from sprintable_mcp.tools.stories import ListStoriesInput

@pytest.fixture
def anyio_backend():
    return "asyncio"


SENDER_ROAD = "받은 글을 보낸 사람 = get_chat_message의 sender.id"


def _doc(name: str) -> str:
    return next(d for n, d, _c, _f in server._TOOL_DEFS if n == name)


def test_my_dashboard_says_whose_it_is_and_how_to_ask_for_a_persons():
    doc = _doc("sprintable_my_dashboard")
    assert "member_id를 안 주면 이 에이전트 자신의 것이다" in doc
    assert "사람이 «내 일 · 내가 한 일»을 물으면 그 사람의 member id를 member_id로 줘야 그 사람 것이 나온다" in doc
    assert SENDER_ROAD in doc
    assert "응답 for_member가 누구 것인지 말해 준다" in doc
    assert "끝난 것은 안 실림" in doc  # a fact of get_my_work (status != done): «what I finished today» is not in it


def test_the_member_id_argument_of_my_dashboard_and_session_context_says_the_default_is_the_agent():
    for model in (DashboardInput, SessionContextInput):
        d = model.model_fields["member_id"].description or ""
        assert "**안 주면 이 에이전트 자신**의 것이다" in d, model.__name__
        assert SENDER_ROAD in d, model.__name__
        assert "for_member" in d, model.__name__


def test_get_session_context_says_my_means_the_agent_not_the_person_who_asked():
    doc = _doc("sprintable_get_session_context")
    assert "member_id를 안 주면 이 에이전트 자신의 것 — 사람이 물은 «내 일»이 아니다" in doc
    assert "사람의 일은 그 사람의 member id로" in doc
    assert "내 stories/tasks" not in doc  # the old unqualified «mine»


def test_get_recent_activity_says_it_is_the_whole_project_and_gives_no_owner():
    doc = _doc("sprintable_get_recent_activity")
    assert "프로젝트 **전체**의 움직임이다(최근 바뀐 스토리 · 메모에는 담당 · 만든 이 칸이 없어 누구 일인지 못 가른다 — agent_id가 있는 건 에이전트 실행뿐)" in doc
    assert "my_dashboard(member_id) · list_stories(assignee_id)" in doc


def test_list_stories_assignee_id_says_a_persons_stories_are_found_by_that_persons_member_id():
    d = ListStoriesInput.model_fields["assignee_id"].description or ""
    assert "사람의 «내 장»은 그 사람의 member id로 거른다" in d
    assert SENDER_ROAD in d


def test_the_answers_carry_for_member_beside_the_old_keys():
    assert "for_member" in DashboardResponse.model_fields and "for_member" in SessionContextResponse.model_fields
    assert {"my_stories", "my_tasks", "open_memos"} <= set(DashboardResponse.model_fields)  # nothing removed
    assert {"my_stories", "my_tasks", "judgments_by_work_item", "recent_activity_since", "recent_activity_by_work_item"} <= set(SessionContextResponse.model_fields)
    assert set(ForMember.model_fields) == {"id", "name", "type"}
    assert ForMember.model_fields["for_member" if False else "type"].annotation is str


@pytest.mark.anyio
async def test_the_schema_a_client_reads_carries_the_argument_descriptions():
    """the PUBLISHED list (`mcp.list_tools()` — what the agent reads; `_flat` once dropped every Field description), not the model: codex 5100e LOW"""
    tools = {t.name: t for t in await server.mcp.list_tools()}
    assert "안 주면 이 에이전트 자신" in (tools["sprintable_my_dashboard"].input_schema["properties"]["member_id"].get("description") or "")
    assert "안 주면 이 에이전트 자신" in (tools["sprintable_get_session_context"].input_schema["properties"]["member_id"].get("description") or "")
    assert "사람의 «내 장»" in (tools["sprintable_list_stories"].input_schema["properties"]["assignee_id"].get("description") or "")
    assert "agent_id가 있는 건 에이전트 실행뿐" in (tools["sprintable_get_recent_activity"].description or "")
