"""story 5066 (K5) — the chat PRESETS (services/chat_presets.py): «a form name + values» is spread by the server into blocks. No database.

Red when: a form spreads to other blocks than the catalogue's · a blank value leaves an empty line / hole · a REQUIRED slot that is missing is accepted · an unknown form / slot / enum word / wrong kind / out-of-range number is accepted ·
a block limit broken by a value is reported at a BLOCK position instead of the slot the agent sent · a preset together with blocks (or values without a preset) is accepted · the stored metadata does not name the form (or names one beside
blocks that no longer fit) · the listing does not show a form's slots · the MCP send forwards `preset`/`values` wrongly or lets both preset and blocks through · the list tool does not read the route.
"""
from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.services import chat_blocks as cb
from app.services import chat_presets as cp


def _bad(name, values, needle: str, slot: str | None = None):
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand(name, values)
    assert needle in str(e.value), str(e.value)
    if slot is not None:
        assert e.value.slot == slot, (e.value.slot, str(e.value))


PROGRESS = {
    "title": "결제 화면 정리 — 오늘의 진행", "state": "working", "state_text": "3/5",
    "items": [
        {"label": "결제 수단 목록 화면 정리", "status": "done", "detail": "PR 병합", "percent": 100},
        {"label": "카드 입력 폼 검증", "status": "active", "percent": 60, "ref": {"kind": "story", "ref": "0d6e953f-6d43-42c1-a87c-b023544497db"}},
        {"label": "환불 안내 화면", "status": "pending"},
    ],
    "next": "검증을 끝내고 PR을 올려요", "next_who": "디캄포", "details": "긴 내용", "details_title": "자세히", "footnote": "11-30",
}


def test_the_forms_spread_to_the_catalogues_blocks():
    out = cp.expand("progress_report", PROGRESS)
    assert [b["type"] for b in out] == ["header", "status", "progress", "details", "next", "context"]
    assert out[0] == {"type": "header", "text": "결제 화면 정리 — 오늘의 진행"}
    assert out[1] == {"type": "status", "state": "working", "text": "3/5"}
    assert out[2]["items"][1] == {"label": "카드 입력 폼 검증", "status": "active", "percent": 60, "ref": {"kind": "story", "ref": "0d6e953f-6d43-42c1-a87c-b023544497db"}}
    assert out[3] == {"type": "details", "text": "긴 내용", "summary": "자세히"} and out[4] == {"type": "next", "text": "검증을 끝내고 PR을 올려요", "who": "디캄포"} and out[5] == {"type": "context", "text": "11-30"}

    pr = cp.expand("pull_request", {"title": "PR 6108", "steps": [{"label": "CI", "state": "done", "time": "14:02"}, {"label": "배포", "state": "active"}], "stats": [{"label": "변경", "value": "+420", "unit": "−58"}, {"label": "파일", "value": "12"}]})
    assert pr == [{"type": "header", "text": "PR 6108"}, {"type": "steps", "items": [{"label": "CI", "state": "done", "time": "14:02"}, {"label": "배포", "state": "active"}]},
                  {"type": "stat", "items": [{"label": "변경", "value": "+420", "unit": "−58"}, {"label": "파일", "value": "12"}]}]

    dec = cp.expand("decision_request", {"question": "어디로 모을까요?", "state": "waiting", "state_text": "기다려요", "reason": "고칠 곳이 하나", "meanwhile": "폼 검증"})
    assert dec == [{"type": "header", "text": "어디로 모을까요?"}, {"type": "status", "state": "waiting", "text": "기다려요"}, {"type": "text", "text": "이유: 고칠 곳이 하나"},
                   {"type": "fields", "fields": [{"label": "그동안 진행하는 작업", "value": "폼 검증"}]}]
    assert not any(b["type"] in ("choices", "actions") for b in dec)  # (K2's blocks — their place is left empty here)


def test_what_comes_out_is_what_hand_sent_blocks_would_be():
    for name, values in (("progress_report", PROGRESS), ("pull_request", {"title": "t", "steps": [{"label": "a", "state": "done"}]})):
        out = cp.expand(name, values)
        assert cb.normalize_blocks(out) == out  # (already normalized — the send path stores exactly this)


def test_a_blank_value_makes_its_line_go_away_never_a_line_with_a_hole():
    out = cp.expand("progress_report", {"title": "t", "state": "working", "state_text": "   ", "items": [{"label": "a", "status": "done", "detail": "", "percent": None}], "next": "", "footnote": None, "details": "   "})
    assert out == [{"type": "header", "text": "t"}, {"type": "status", "state": "working"}, {"type": "progress", "items": [{"label": "a", "status": "done"}]}]
    pr = cp.expand("pull_request", {"title": "t", "steps": [{"label": "a", "state": "done", "time": ""}], "stats": []})
    assert [b["type"] for b in pr] == ["header", "steps"] and "time" not in pr[1]["items"][0]
    dec = cp.expand("decision_request", {"question": "q", "meanwhile": ""})
    assert dec == [{"type": "header", "text": "q"}]  # (no empty «그동안» pair, no empty fields block)


def test_a_required_slot_that_is_missing_refuses_naming_the_slot():
    _bad("progress_report", {"items": [{"label": "a", "status": "done"}]}, "is required", "title")
    _bad("progress_report", {"title": "t"}, "is required", "items")
    _bad("progress_report", {"title": "  ", "items": [{"label": "a", "status": "done"}]}, "is required", "title")
    _bad("progress_report", {"title": "t", "items": [{"status": "done"}]}, "label is required", "items")
    _bad("pull_request", {"title": "t"}, "is required", "steps")
    _bad("progress_report", None, "is required", "title")


def test_an_unknown_form_slot_word_or_kind_is_refused():
    _bad("nope", {}, "is not one of")
    _bad(None, {}, "is not one of")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done"}], "zzz": 1}, "no slot ['zzz']")
    _bad("progress_report", "nope", "values must be an object")
    _bad("progress_report", {"title": 5, "items": [{"label": "a", "status": "done"}]}, "must be a string", "title")
    _bad("progress_report", {"title": "t", "state": "finished", "items": [{"label": "a", "status": "done"}]}, "must be one of", "state")
    _bad("progress_report", {"title": "t", "items": "nope"}, "must be a list", "items")
    _bad("progress_report", {"title": "t", "items": ["x"]}, "must be an object", "items")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "finished"}]}, "must be one of", "items[0].status")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done", "color": "red"}]}, "has no key", "items")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done", "percent": 101}]}, "integer 0..100", "items[0].percent")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done", "percent": "60"}]}, "integer 0..100", "items[0].percent")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done", "percent": True}]}, "integer 0..100", "items[0].percent")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done", "ref": "story:1"}]}, "must be {kind, ref}", "items[0].ref")


def test_a_block_limit_broken_by_a_value_names_the_slot_not_a_block_position():
    _bad("progress_report", {"title": "t" * 121, "items": [{"label": "a", "status": "done"}]}, "longer than 120", "title")
    _bad("progress_report", {"title": "t", "items": [{"label": "a" * 121, "status": "done"}]}, "longer than 120", "items")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done"}] * 21}, "more than 20", "items")
    # (a list over its limit is refused BEFORE its entries are walked — an entry that would itself be wrong is never looked at)
    _bad("progress_report", {"title": "t", "items": [{"nonsense": 1}] * 500}, "more than 20 entries", "items")
    _bad("pull_request", {"title": "t", "steps": [{"label": "a", "state": "done"}] * 13}, "more than 12 entries", "steps")
    _bad("pull_request", {"title": "t", "steps": [{"label": "a", "state": "done"}], "stats": [{"label": "a", "value": "1"}] * 7}, "more than 6 entries", "stats")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done"}], "next": "n" * 161}, "longer than 160", "next")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done"}], "footnote": "f" * 201}, "longer than 200", "footnote")
    # (a text longer than ANY block takes is refused at the slot, before anything is built from it)
    _bad("progress_report", {"title": "t" * 100_000, "items": [{"label": "a", "status": "done"}]}, "longer than 2000 characters", "title")
    _bad("pull_request", {"title": "t", "steps": [{"label": "a", "state": "done"}], "stats": [{"label": "a", "value": "9" * 5000}]}, "longer than 2000 characters", "stats[0].value")
    _bad("progress_report", {"title": "t", "items": [{"label": "a", "status": "done", "ref": {"kind": "kanban", "ref": "0d6e953f-6d43-42c1-a87c-b023544497db"}}]}, "kind", "items")
    for bad in (cp.InvalidPresetError("x", "title"),):
        assert str(bad) == "values.title: x"  # (the agent reads «values.<slot>», never «blocks[2]»)


def test_the_words_a_form_adds_itself_are_written_in_the_organisations_language():
    values = {"question": "q?", "reason": "r", "meanwhile": "m"}
    ko = cp.expand("decision_request", values)  # (ko is the default)
    en = cp.expand("decision_request", values, "en")
    assert ko[1] == {"type": "text", "text": "이유: r"} and ko[2]["fields"][0]["label"] == "그동안 진행하는 작업"
    assert en[1] == {"type": "text", "text": "Reason: r"} and en[2]["fields"][0]["label"] == "Meanwhile"
    assert [p["title"] for p in cp.list_presets() if p["name"] == "pull_request"] == [{"ko": "PR", "en": "Pull request"}]  # (the card names people see are the locale table's)


def test_no_korean_is_written_in_the_code_of_the_forms():
    """the words people read live in the locale table (app/services/i18n_catalog.py, the one place the «no new Korean in app/» guard allows) — the forms' own file keeps only English for the agent that reads the listing."""
    import re
    from pathlib import Path

    src = (Path(cp.__file__)).read_text(encoding="utf-8")
    code = re.sub(r'"""[\s\S]*?"""', "", src)  # (docstrings are exempt in the guard too)
    code = "\n".join(re.sub(r"#.*", "", ln) for ln in code.splitlines())
    assert not re.search(r"[가-힣]", code), re.findall(r".*[가-힣].*", code)[:3]


def test_each_spread_block_remembers_the_slot_that_made_it():
    blocks, origin = cp.expand_with_origin("progress_report", PROGRESS)
    assert blocks == cp.expand("progress_report", PROGRESS)
    assert origin == ["title", "state", "items", "details", "next", "footnote"]  # (the send path turns «blocks[2]» into «values.items»)


def test_every_form_is_listed_with_its_slots_and_the_common_parts():
    listing = cp.list_presets()
    assert [p["name"] for p in listing] == list(cp.PRESETS) and {"progress_report", "pull_request", "decision_request"} <= set(cp.PRESETS)
    prog = next(p for p in listing if p["name"] == "progress_report")
    assert prog["title"] == {"ko": "진행 보고", "en": "Progress report"} and prog["about"]
    slots = {s["name"]: s for s in prog["slots"]}
    assert slots["title"]["required"] is True and slots["items"]["required"] is True and slots["state"]["options"] == list(cb.STATE_WORDS)
    assert {i["name"] for i in slots["items"]["item"]} == {"label", "status", "detail", "percent", "ref"} and slots["items"]["item"][1]["options"] == list(cb.PROGRESS_STATUSES)
    assert slots["items"]["item"][3]["range"] == [0, 100] and slots["items"]["max_entries"] == 20
    assert {"next", "next_who", "details", "details_title", "footnote"} <= set(slots)  # (the common parts every form carries)
    json.dumps(listing)  # (it is served as JSON)


# ── the request model (the ONE place the send path takes a preset from) ───────────────────────────────────────────────────────────────
def _req(**kw):
    from app.routers.conversations import SendMessageRequest

    return SendMessageRequest(content="", mentioned_ids=[], **kw)


def test_a_request_with_a_preset_is_checked_early_and_spread_later_the_stored_message_names_the_form():
    from app.routers.conversations import _blocks_payload, _combined_msg_metadata

    r = _req(preset="progress_report", values=PROGRESS)
    assert r.preset == "progress_report" and r.blocks is None  # (the request model only CHECKS — the spread is `send_message_core`'s, where the organisation's language is known)
    assert _combined_msg_metadata(r) is None  # (nothing to store until the blocks exist)
    r.blocks = cp.expand("progress_report", PROGRESS)  # (what `send_message_core` does after the 403 check)
    meta = _combined_msg_metadata(r)
    assert meta["blocks"] == r.blocks and meta["preset"] == "progress_report"
    # (hand-sent blocks name no form · and carry `summary_filled: False` — the words are the AGENT's own: an update never takes them for the server's summary, whatever they read like)
    assert _combined_msg_metadata(_req(blocks=[{"type": "text", "text": "x"}])) == {"blocks": [{"type": "text", "text": "x"}], "summary_filled": False}
    served = _blocks_payload(SimpleNamespace(msg_metadata=meta))
    assert served["preset"] == "progress_report" and served["blocks"] == r.blocks
    assert _blocks_payload(SimpleNamespace(msg_metadata={"blocks": [{"type": "html"}], "preset": "progress_report"})) == {"blocks": None, "preset": None, "words_are_summary": None}  # (a form is named only beside blocks that still fit)
    assert _blocks_payload(SimpleNamespace(msg_metadata=None)) == {"blocks": None, "preset": None, "words_are_summary": None}
    assert _blocks_payload(SimpleNamespace(msg_metadata={"blocks": r.blocks, "preset": 5}))["preset"] is None
    for forged in ("x" * 1000, "Bad Name!", "<script>", "", "a" * 65, "9lives", "progress report"):
        assert _blocks_payload(SimpleNamespace(msg_metadata={"blocks": r.blocks, "preset": forged}))["preset"] is None, forged  # (a stored string of another shape is not served)
    assert _blocks_payload(SimpleNamespace(msg_metadata={"blocks": r.blocks, "preset": "org_form_2"}))["preset"] == "org_form_2"  # (a name of a form this build does not know is still a name — the web falls back to the default tile)


def test_a_preset_with_blocks_or_values_without_a_preset_or_a_bad_value_is_refused_naming_the_cause():
    with pytest.raises(ValidationError) as e:
        _req(preset="progress_report", values=PROGRESS, blocks=[{"type": "text", "text": "x"}])
    assert "not both" in str(e.value)
    with pytest.raises(ValidationError) as e:
        _req(values={"title": "t"})
    assert "needs a preset" in str(e.value)
    with pytest.raises(ValidationError) as e:
        _req(preset="progress_report", values={"title": "t"})
    assert "values.items: is required" in str(e.value)
    with pytest.raises(ValidationError) as e:
        _req(preset="nope")
    assert "is not one of" in str(e.value)
    plain = _req()
    assert plain.preset is None and plain.blocks is None


def test_the_public_route_takes_a_preset_like_any_agent_field():
    from app.routers.conversations import HttpSendMessageRequest

    r = HttpSendMessageRequest(content="", mentioned_ids=[], preset="pull_request", values={"title": "t", "steps": [{"label": "a", "state": "done"}]})
    assert r.preset == "pull_request" and r.values  # (a PERSON sending it is refused later, where blocks are: send_message_core → 403)


# ── the MCP side ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_the_mcp_send_forwards_the_preset_and_refuses_both_at_once():
    from sprintable_mcp.tools import chat as chat_mod
    from sprintable_mcp.tools.chat import SendChatInput, send_chat_message

    reply = {"data": {"id": "m1", "content": "t", "blocks": [{"type": "header", "text": "t"}, {"type": "divider"}], "preset": "progress_report"}}
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value=reply)) as m:
        result = await send_chat_message(SendChatInput(conversation_id="c1", preset="progress_report", values={"title": "t"}))
        _, kw = m.call_args
        assert kw["json"]["preset"] == "progress_report" and kw["json"]["values"] == {"title": "t"} and "blocks" not in kw["json"] and kw["json"]["content"] == ""
        body = json.loads(result[0].text)
        assert body["blocks_drawn"] == 2 and body["preset"] == "progress_report"
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value=reply)) as m:
        result = await send_chat_message(SendChatInput(conversation_id="c1", preset="progress_report", blocks=[{"type": "divider"}]))
        assert not m.called and "Error" in result[0].text
        result = await send_chat_message(SendChatInput(conversation_id="c1"))
        assert not m.called and "Error" in result[0].text


@pytest.mark.anyio
async def test_the_list_tool_reads_the_route_and_is_registered_with_the_send_toolset():
    from sprintable_mcp.server import _TOOL_DEFS
    from sprintable_mcp.tools import chat as chat_mod
    from sprintable_mcp.tools.chat import ListChatPresetsInput, list_chat_presets
    from app.services.mcp_toolset import is_tool_allowed  # noqa: F401 — (the allow-list module must know the tool: see below)

    with patch.object(chat_mod.client, "get", new=AsyncMock(return_value={"data": cp.list_presets()})) as m:
        result = await list_chat_presets(ListChatPresetsInput())
        assert m.call_args.args[0] == "/api/v2/chat-presets"
        assert "progress_report" in result[0].text
    names = [d[0] for d in _TOOL_DEFS]
    assert "sprintable_list_chat_presets" in names
    send_desc = next(d for d in _TOOL_DEFS if d[0] == "sprintable_send_chat_message")[1]
    assert "preset" in send_desc and "sprintable_list_chat_presets" in send_desc  # (the send tool says where the forms are listed)
    field = chat_mod.SendChatInput.model_fields["preset"].description or ""
    assert "sprintable_list_chat_presets" in field
    src = open(__import__("app.services.mcp_toolset", fromlist=["x"]).__file__, encoding="utf-8").read()
    assert '"sprintable_list_chat_presets"' in src  # (scoped keys may call it, like the other chat reads)
