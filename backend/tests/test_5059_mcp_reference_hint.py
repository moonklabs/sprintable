"""story 5059 (D) — the side help that goes with the server's own unfurl (A): said where EVERY agent meets it, not only ours.

Red when: the MCP server's connect-time instructions lose the «put reference_token in your message» line (a server that cannot push a changed tool list can only say it at connect) · get_story / get_doc answer a token with no
line beside it · the line shows where there is no token (a list, an error) · `show_in_chat` is no longer marked to be loaded from the start · its description no longer says WHEN to use it (usually: not needed).
"""
from __future__ import annotations

import json
import sys

import pytest

sys.path.insert(0, ".")

pytestmark = pytest.mark.anyio

TOKEN = "[a story](entity:story:0d6e953f-6d43-42c1-a87c-b023544497db)"


def _json(blocks):
    return json.loads(blocks[0].text)


async def test_the_connect_time_instructions_say_to_put_the_reference_token_in_the_message():
    from sprintable_mcp.server import mcp

    text = mcp.instructions or ""
    assert "reference_token" in text and "chat room" in text and "card" in text, text
    assert len(text) < 4096  # the limit clients keep of a server's instructions


async def test_get_story_and_get_doc_put_the_line_beside_the_token(monkeypatch):
    from sprintable_mcp.tools import docs, stories
    from sprintable_mcp.tools.chat_card import REFERENCE_HINT

    async def read(path, **_kw):
        return {"id": "x", "title": "t", "reference_token": TOKEN}

    monkeypatch.setattr(stories.client, "get", read)
    monkeypatch.setattr(docs.client, "get", read)
    got = _json(await stories.get_story(stories.GetStoryInput(story_id="0d6e953f-6d43-42c1-a87c-b023544497db")))
    assert got["reference_token"] == TOKEN and got["reference_hint"] == REFERENCE_HINT
    got = _json(await docs.get_doc(docs.GetDocInput(doc_id="d1")))
    assert got["reference_token"] == TOKEN and got["reference_hint"] == REFERENCE_HINT
    assert "reference_token" in REFERENCE_HINT and "card" in REFERENCE_HINT


async def test_no_line_where_there_is_no_token(monkeypatch):
    from sprintable_mcp.tools.chat_card import with_reference_hint

    assert with_reference_hint({"id": "x"}) == {"id": "x"}
    assert with_reference_hint({"id": "x", "reference_token": ""}) == {"id": "x", "reference_token": ""}
    assert with_reference_hint([{"reference_token": TOKEN}]) == [{"reference_token": TOKEN}]  # a list is not one object's answer
    assert with_reference_hint(None) is None


async def test_show_in_chat_is_loaded_from_the_start_and_says_when_it_is_needed():
    from sprintable_mcp.server import _TOOL_DEFS, mcp

    tools = {t.name: t for t in await mcp.list_tools()}
    assert tools["sprintable_show_in_chat"].meta == {"anthropic/alwaysLoad": True}
    # story 5063 (K3): the send tool and the list of forms are loaded from the start too (a bare agent that must SEARCH for «how do I send a card» never does) — four tools since story 5100, not all
    always = {"sprintable_show_in_chat", "sprintable_send_chat_message", "sprintable_list_chat_presets", "sprintable_send_progress_report"}  # story 5100 (다): the dedicated report tool is loaded from the start too — a bare agent must not have to SEARCH for it
    assert all(t.meta == {"anthropic/alwaysLoad": True} for n, t in tools.items() if n in always)
    assert all(t.meta is None or "anthropic/alwaysLoad" not in t.meta for n, t in tools.items() if n not in always)
    doc = {n: d for n, d, _c, _f in _TOOL_DEFS}["sprintable_show_in_chat"]
    assert "reference_token" in doc and "kanban" in doc and "deploy" in doc, doc
