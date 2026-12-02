"""story 5115 — the tool list an agent really sees (the registered description strings) carries the «time basis» rule:
the dict answers that now hold a `time` block say how to use it, and the list answers (no room for a block) point at the
tool that has it. Parameter-free of the DB; reads `_TOOL_DEFS`."""
from __future__ import annotations

import sys

sys.path.insert(0, ".")

from sprintable_mcp.datetime_params import TIME_BASIS_LIST_NOTE, TIME_BASIS_NOTE  # noqa: E402
from sprintable_mcp.server import _TOOL_DEFS  # noqa: E402

DESC = {name: doc for name, doc, _cls, _fn in _TOOL_DEFS}
DICT_TOOLS = ("sprintable_get_session_context", "sprintable_get_recent_activity", "sprintable_my_dashboard")
LIST_TOOLS = ("sprintable_standup_history", "sprintable_list_standup_entries")


def test_dict_answer_tools_tell_the_agent_to_use_the_time_block():
    for name in DICT_TOOLS:
        assert TIME_BASIS_NOTE in DESC[name], name
    assert "time.org_today" in TIME_BASIS_NOTE and "UTC" in TIME_BASIS_NOTE


def test_list_answer_tools_point_at_the_tool_that_has_the_block():
    for name in LIST_TOOLS:
        assert TIME_BASIS_LIST_NOTE in DESC[name], name
    assert "sprintable_get_session_context" in TIME_BASIS_LIST_NOTE
    assert TIME_BASIS_NOTE not in DESC["sprintable_standup_history"]  # they have no `time` field to point at


def test_the_note_is_one_shared_constant_not_hand_copied_words():
    texts = {DESC[n].split(" ⏱ ", 1)[1] for n in DICT_TOOLS if " ⏱ " in DESC[n]}
    assert len(texts) == 1


def test_session_context_still_carries_the_offset_rule():
    assert "timezone offset" in DESC["sprintable_get_session_context"]
