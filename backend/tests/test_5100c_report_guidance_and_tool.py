"""story 5100 (가)(다) — the guidance that stands BEFORE the send, and the dedicated tool for a report of numbers · states · progress.

Why (measured on dev, 12-01/12-02, probes v4/v5 — ~/.sprintable-shared/mirko/5100/): bare Claude and bare Codex agents send ONE `send_chat_message` with the whole report as plain text and stop; hints that come back
AFTER the send (6171 merged · 6174 closed) did not change that. The PO's ruling (12-02): put the words where the agent fills the form — the `content` argument's FIRST line and the send tool's FIRST sentence — and
give the report its own tool whose arguments ARE the card.

What would make each of these RED: the words leave the first line (a client may show only the start) · the tool is not registered / not loaded from the start (a bare agent never finds it) · the card it builds is not one
the server accepts (the closed block list) · it posts through another road than `send_chat_message` (nonce · retry · hints would be lost) · a value outside the server's limits is let through to a 422 round trip."""
from __future__ import annotations

import pytest
from pydantic import ValidationError
from unittest.mock import AsyncMock, patch

from sprintable_mcp import server
from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.chat import SendChatInput
from sprintable_mcp.tools.progress_report import (
    ProgressItemInput, SendProgressReportInput, build_report_blocks, send_progress_report,
)

WORDS = "여러 항목의 상태 · 진행 · 수치(목록 · 표 · 여러 숫자)를 사람에게 보고하면 content는 머리말 한 줄 · 내용은 blocks(또는 preset). 값이 둘 이상이면(예: 상태별 개수) 한 줄에 들어가도 카드. 하나를 묻는 짧은 물음(몇 개 · 누구 · 언제)의 답이 값 하나이면 카드 없이 글 한 줄로 답하되 그 글도 이 대화방에 보낸다(터미널에만 쓰지 않는다)."
TOOL = "sprintable_send_progress_report"


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _doc(name: str) -> str:
    return next(d for n, d, _c, _f in server._TOOL_DEFS if n == name)


# ── (가) the words, where they are read first ──────────────────────────────────────────────────────────────────────
def test_the_content_argument_opens_with_the_words():
    desc = SendChatInput.model_fields["content"].description or ""
    assert desc.startswith(WORDS), desc[:120]


def test_the_send_tool_description_opens_with_the_same_words():
    doc = _doc("sprintable_send_chat_message")
    # (story 5242 AC4: the one sentence about asking a person for values with a form card now comes first, right after the tag — the report words follow it)
    assert "[조직] " + WORDS not in doc[:20] and WORDS in doc[:400], doc[:120]


def test_the_older_words_after_them_are_kept():
    """the 5063 / 5086 / 5093 readings (reply in the room · the cards named in the second part · the own question tool) stay — only a first sentence was added"""
    doc = _doc("sprintable_send_chat_message")
    assert "터미널에만 쓴 답은 사람에게 닿지 않는다" in doc and "AskUserQuestion" in doc
    assert "진행 보고" in doc.split("—", 2)[1][:80]
    assert "「#24」" in (SendChatInput.model_fields["content"].description or "")


def test_the_connect_time_instructions_name_the_tool_and_keep_their_limits():
    ins = server.mcp.instructions or ""
    assert TOOL in ins
    assert len(ins) < 2048  # what Claude Code keeps of a server's instructions
    head = ins[:512]
    for word in ("CARD", "progress", "choices", "button", "preset", "send_chat_message"):  # story 5063's first-512 reading is untouched
        assert word in head, word


# ── (다) the tool ──────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_tool_is_registered_loaded_from_the_start_and_says_what_it_is_for_in_its_first_words():
    assert server._TOOL_META[TOOL] == {"anthropic/alwaysLoad": True}  # a bare client does not have to search for it
    doc = _doc(TOOL)
    assert doc.startswith("[조직] 여러 항목의 상태 · 진행 · 수치(목록 · 표 · 여러 숫자)를 사람에게 보고할 때"), doc[:80]
    for word in ("headline", "items", "stats", "pending|active|done|blocked"):
        assert word in doc, word
    cls = next(c for n, _d, c, _f in server._TOOL_DEFS if n == TOOL)
    assert cls is SendProgressReportInput


def _args(**over) -> SendProgressReportInput:
    base = dict(
        conversation_id="conv-1", headline="오늘 스토리 현황",
        items=[{"label": "backlog", "status": "pending", "percent": 0, "detail": "대기 1건"}, {"label": "in-progress", "status": "active", "percent": 40}, {"label": "done", "status": "done"}],
        stats=[{"label": "전체", "value": 12}, {"label": "완료율", "value": "95%"}],
    )
    base.update(over)
    return SendProgressReportInput(**base)


def test_the_card_is_header_stat_progress_in_that_order_and_omits_what_was_not_given():
    blocks = build_report_blocks(_args())
    assert [b["type"] for b in blocks] == ["header", "stat", "progress"]
    assert blocks[0] == {"type": "header", "text": "오늘 스토리 현황"}
    assert blocks[1]["items"] == [{"label": "전체", "value": "12"}, {"label": "완료율", "value": "95%"}]  # a number goes as its text
    assert blocks[2]["items"] == [
        {"label": "backlog", "status": "pending", "percent": 0, "detail": "대기 1건"},  # percent 0 is a value, not «none»
        {"label": "in-progress", "status": "active", "percent": 40},
        {"label": "done", "status": "done"},
    ]
    bare = build_report_blocks(_args(stats=None))
    assert [b["type"] for b in bare] == ["header", "progress"]


def test_the_card_it_builds_is_one_the_server_accepts():
    """the server's own closed block list (services/chat_blocks.py): the same check the send route runs"""
    from app.services.chat_blocks import normalize_blocks

    out = normalize_blocks(build_report_blocks(_args()))
    assert [b["type"] for b in out] == ["header", "stat", "progress"]
    biggest = _args(
        headline="h" * 120,
        items=[{"label": "l" * 120, "status": "blocked", "percent": 100, "detail": "d" * 160}] * 20,
        stats=[{"label": "s" * 40, "value": "v" * 24}] * 6,
    )
    assert len(normalize_blocks(build_report_blocks(biggest))) == 3  # every limit exactly at its edge


@pytest.mark.anyio
async def test_it_posts_through_send_chat_message_with_no_words_of_its_own_the_headline_is_the_header_block():
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m1", "blocks": [{}, {}, {}]}})) as m:
        result = await send_progress_report(_args())
        args, kwargs = m.call_args
        payload = kwargs["json"]
        assert payload["content"] == ""  # no words of its own: the SERVER writes them (the card alone is drawn · no second headline) — see test_5100c_progress_report_words_realdb.py
        assert [b["type"] for b in payload["blocks"]] == ["header", "stat", "progress"]
        assert "preset" not in payload and "values" not in payload
        assert "conv-1" in str(args) + str(kwargs.get("path", ""))  # the room it was meant for
        assert "Error" not in result[0].text
        assert '"blocks_drawn": 3' in result[0].text  # the send path's own answer (not a copy of it)


@pytest.mark.anyio
async def test_it_carries_the_per_call_project_override_like_every_tool():
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m1"}})):
        with patch.object(chat_mod, "send_chat_message", wraps=chat_mod.send_chat_message) as spy:
            from sprintable_mcp.tools import progress_report as pr

            with patch.object(pr, "send_chat_message", new=spy):
                await send_progress_report(_args(project_id="proj-9"))
            assert spy.call_args.args[0].project_id == "proj-9"


# ── what is refused before any round trip (the server's limits, said at the door) ─────────────────────────────────
@pytest.mark.parametrize("over, why", [
    (dict(headline=""), "empty headline"),
    (dict(headline="h" * 121), "headline > 120"),
    (dict(items=[]), "no items"),
    (dict(items=[{"label": "a", "status": "pending"}] * 21), "21 items"),
    (dict(items=[{"label": "a", "status": "finished"}]), "a status outside the four"),
    (dict(items=[{"label": "a", "status": "done", "percent": 101}]), "percent > 100"),
    (dict(items=[{"label": "a", "status": "done", "percent": -1}]), "percent < 0"),
    (dict(items=[{"label": "a" * 121, "status": "done"}]), "label > 120"),
    (dict(items=[{"label": "a", "status": "done", "detail": "d" * 161}]), "detail > 160"),
    (dict(items=[{"label": "a", "status": "done", "color": "red"}]), "a field the row does not have"),
    (dict(stats=[{"label": "a", "value": "v" * 25}]), "value > 24 characters"),
    (dict(stats=[{"label": "a" * 41, "value": 1}]), "stat label > 40"),
    (dict(stats=[{"label": "a", "value": 1}] * 7), "7 stats"),
    (dict(stats=[{"label": "a", "value": "  "}]), "a blank value"),
    (dict(extra_field="x"), "an argument the tool does not have"),
])
def test_what_the_server_would_refuse_is_refused_at_the_door(over, why):
    with pytest.raises(ValidationError):
        _args(**over)


def test_a_row_cannot_carry_a_project_override():
    assert "project_id" not in ProgressItemInput.model_fields


def test_the_tool_is_in_the_chat_group_not_core():
    """«core» is always allowed: a tool that posts a chat message must sit under the chat scope like send_chat_message (and be in the name registry both toolset copies share)"""
    from app.services import mcp_toolset as app_side
    from sprintable_mcp import toolset as mcp_side

    for mod in (app_side, mcp_side):
        assert mod.tool_group(TOOL) == "chat", mod.__name__
        assert mod.tool_group("sprintable_send_chat_message") == "chat"
    assert TOOL in app_side.ALL_TOOL_NAMES
    assert TOOL not in app_side._ALWAYS_ALLOWED


# ── codex review (5100c, round 1): what the server refuses that the first limits missed ────────────────────────────
@pytest.mark.parametrize("over", [
    dict(headline="   "), dict(headline="\t\n"),
    dict(items=[{"label": "  ", "status": "done"}]),
    dict(stats=[{"label": " \t", "value": 1}]),
])
def test_a_text_that_is_blank_after_strip_is_refused_at_the_door(over):
    """the server's `_text` refuses `not v.strip()` — a 422 round trip for a «   » otherwise"""
    with pytest.raises(ValidationError):
        _args(**over)


def test_the_text_is_stripped_and_counted_stripped_and_a_blank_detail_is_left_out():
    a = _args(headline="  머리  ", items=[{"label": " a ", "status": "done", "detail": "   "}, {"label": "b" * 120 + "  ", "status": "done", "detail": " ok "}])
    blocks = build_report_blocks(a)
    assert blocks[0]["text"] == "머리"
    rows = blocks[-1]["items"]
    assert rows[0] == {"label": "a", "status": "done"}  # a blank detail is «none»
    assert rows[1]["label"] == "b" * 120 and rows[1]["detail"] == "ok"  # the limit is on the stripped text


def test_the_whole_card_is_held_to_the_servers_byte_limit_not_only_each_field():
    """twenty full-length Korean rows: every field is inside its limit (120 · 160 characters) and the card is far over 16 KiB as UTF-8 (a Korean character = 3 bytes)"""
    import json
    from app.services import chat_blocks as server_side
    from sprintable_mcp.tools import progress_report as tool

    assert tool.BLOCKS_MAX_BYTES == server_side.MAX_BYTES  # the mirrored constant
    ko_row = {"label": "한" * 120, "status": "blocked", "percent": 100, "detail": "글" * 160}
    with pytest.raises(ValidationError) as e:
        _args(items=[ko_row] * 20)
    assert "바이트" in str(e.value)
    # the same card the server would refuse — pinning that the door is not stricter than the server
    with pytest.raises(server_side.InvalidBlocksError):
        server_side.normalize_blocks([{"type": "header", "text": "h"}, {"type": "progress", "items": [{**ko_row}] * 20}])


def test_the_door_measures_the_card_the_way_the_server_does_and_lets_a_card_that_just_fits_through():
    import json
    from app.services import chat_blocks as server_side
    from sprintable_mcp.tools import progress_report as tool

    def size(items):
        a = _args(items=items)
        mine = len(json.dumps(build_report_blocks(a), ensure_ascii=False).encode("utf-8"))
        theirs = len(json.dumps(server_side.normalize_blocks(build_report_blocks(a)), ensure_ascii=False).encode("utf-8"))
        return mine, theirs

    row = {"label": "한" * 120, "status": "done", "percent": 50, "detail": "글" * 160}
    n = 1
    while n < 20:  # the most rows of this kind that still fit — it must be BELOW the 20-item cap, or this test would pass without the byte check
        try:
            _args(items=[row] * (n + 1))
        except ValidationError:
            break
        n += 1
    assert n < 20, "the rows are too small: the 20-item cap is reached before the byte limit"
    mine, theirs = size([row] * n)
    assert mine == theirs <= tool.BLOCKS_MAX_BYTES  # the door's count is the server's count — and this one passes both
    assert len(server_side.normalize_blocks(build_report_blocks(_args(items=[row] * n)))) == 3
    with pytest.raises(ValidationError):
        _args(items=[row] * (n + 1))


# ── codex review (5100c, round 2) + the schema a client really reads ────────────────────────────────────────────────
@pytest.mark.anyio
async def test_the_schema_a_client_reads_carries_the_argument_descriptions():
    """measured 12-02 on `mcp.list_tools()`: `content` came out as {"default": "", "title": "Content", "type": "string"} — `_flat()` kept only the type and the default, so NO `Field(description=…)` of any tool reached a client
    (the `blocks` vocabulary · the `preset` forms · this story's first line). Only the description is kept (constraints stay in our own model)."""
    tools = {t.name: t for t in await server.mcp.list_tools()}
    send = tools["sprintable_send_chat_message"].input_schema["properties"]
    assert (send["content"].get("description") or "").startswith(WORDS)  # (가): the first line of the argument, AS THE CLIENT SEES IT
    assert "description" in send["blocks"] and "description" in send["preset"] and "description" in send["values"]
    rep = tools[TOOL].input_schema
    assert set(rep["required"]) == {"headline", "items"}
    for name in ("headline", "items", "stats"):
        assert rep["properties"][name].get("description"), name
    item = rep["$defs"]["ProgressItemInput"]["properties"]
    assert item["status"]["enum"] == ["pending", "active", "done", "blocked"]
    assert all(item[k].get("description") for k in ("label", "status", "percent", "detail"))


@pytest.mark.anyio
async def test_a_description_changes_nothing_about_what_is_validated():
    """constraints are NOT copied into the client's schema (a client check would answer first, in another error shape): a value past a limit is still refused by our model, in the model's own words"""
    tools = {t.name: t for t in await server.mcp.list_tools()}
    assert all("minimum" not in v and "maxLength" not in v for v in tools[TOOL].input_schema["properties"].values())
    with pytest.raises(ValidationError):  # …and a value past a limit is still refused by our own model
        _args(headline="h" * 121)


@pytest.mark.parametrize("blank", ["\x1c", "\x1f", "\x85", "\u00a0", "\u3000", " \x1c \t"])
def test_a_text_that_python_strips_to_nothing_is_refused_whatever_the_character(blank):
    """the server's `_text` uses `str.strip()` (U+001C..U+001F · U+0085 · no-break and ideographic spaces count); pydantic's own strip is the Rust one and leaves some of them — a 422 round trip"""
    for over in (dict(headline=blank), dict(items=[{"label": blank, "status": "done"}]), dict(stats=[{"label": blank, "value": 1}])):
        with pytest.raises(ValidationError):
            _args(**over)
    from app.services.chat_blocks import InvalidBlocksError, normalize_blocks

    with pytest.raises(InvalidBlocksError):  # (and the server really does refuse it)
        normalize_blocks([{"type": "header", "text": blank}])
    a = _args(items=[{"label": "a", "status": "done", "detail": blank}])
    assert "detail" not in build_report_blocks(a)[-1]["items"][0]  # a blank detail is simply none


@pytest.mark.parametrize("pct", [True, False, 50.0, 49.5, "50", None.__class__])
def test_percent_is_an_integer_not_a_bool_or_a_float_like_the_servers_rule(pct):
    with pytest.raises(ValidationError):
        _args(items=[{"label": "a", "status": "done", "percent": pct}])


def test_percent_zero_and_a_hundred_are_integers_and_pass():
    for p in (0, 1, 99, 100):
        assert build_report_blocks(_args(items=[{"label": "a", "status": "done", "percent": p}]))[-1]["items"][0]["percent"] == p


# ── 5100 measurement (12-02 · PO): the question «how many stories does this project have?» got a card 5/5 (Claude and Codex) — the words hung on the word «numbers»; the four
#    texts now say: SEVERAL items' states · progress · figures → a card; TWO OR MORE values (even the count per status, even on one line) → a card; a short question whose answer is ONE value (how many · who · when) → one line of text, still sent to the room ──
ONE_QUESTION = "하나를 묻는 짧은 물음(몇 개 · 누구 · 언제)"


def test_all_four_texts_send_a_one_line_question_to_text_not_a_card():
    assert ONE_QUESTION in (SendChatInput.model_fields["content"].description or "")
    assert ONE_QUESTION in _doc("sprintable_send_chat_message")
    assert ONE_QUESTION in _doc(TOOL)
    assert ONE_QUESTION in (SendProgressReportInput.__doc__ or "") or ONE_QUESTION in (send_progress_report.__doc__ or "")
    ins = server.mcp.instructions or ""
    assert "Two or more values (e.g. the count per status) are a card even when they fit on one line" in ins
    assert "ONE value (how many · who · when) is one line of text, no card, still sent to the room with send_chat_message" in ins
    assert len(ins) < 2048


def test_no_text_sends_every_number_to_a_card_any_more():
    """the old first words — «숫자 · 상태 · 진행 · 목록» for any report — are gone from all four (the word «숫자» alone pulled a one-number answer into a card)"""
    old = "사람에게 숫자 · 상태 · 진행 · 목록을"
    assert old not in (SendChatInput.model_fields["content"].description or "")
    assert old not in _doc("sprintable_send_chat_message") and old not in _doc(TOOL)
    assert "report numbers, states or progress to a person" not in (server.mcp.instructions or "")


def test_the_first_card_sentence_of_the_connect_text_is_qualified_and_sits_in_the_first_512_characters():
    """codex HIGH (12-02): the connect text's FIRST card sentence said «to report progress … send a CARD» for any progress — a client that keeps only the first 512 characters never saw the exception"""
    ins = server.mcp.instructions or ""
    first = "to report several items' progress"
    assert first in ins[:512], ins[:300]
    assert "to report progress, ask a person" not in ins
    assert "SEVERAL items" in ins and "Two or more values (e.g. the count per status) are a card" in ins


def test_the_one_line_exception_is_for_an_answer_of_ONE_value():
    """codex MEDIUM: «how many stories in EACH project?» is one short question with several values — a card; only a one-value answer is a line of text"""
    assert "답이 값 하나이면" in (SendChatInput.model_fields["content"].description or "")
    assert "답이 값 하나이면" in _doc("sprintable_send_chat_message") and "답이 값 하나이면" in _doc(TOOL)
    assert "답이 값 하나이면" in (send_progress_report.__doc__ or "")


# ── 5100 dev probe (12-03 · PO): numbers on dev Claude 8/10 — two runs answered «전체 4개 — in-progress 1 · in-review 1 · done 1 · backlog 1» as ONE LINE of text (list_stories called once, sent at once).
#    The one-line exception read «a short question → a line»; the count PER STATUS is several values → a card even when it fits on one line. And the one line must still go to the ROOM (a probe run once answered only in the terminal) ──────
MANY_VALUES = "값이 둘 이상이면(예: 상태별 개수) 한 줄에 들어가도 카드"  # the COMPLETE rule incl. its verb (codex MEDIUM: a prefix alone would pass a text that says «…fit on one line → plain text»)
MANY_VALUES_TOOL = "값이 둘 이상이면(예: 상태별 개수) 한 줄에 들어가도 이 도구로 카드"


def test_several_values_are_a_card_even_when_they_fit_on_one_line_in_every_text():
    assert MANY_VALUES in (SendChatInput.model_fields["content"].description or "")
    assert MANY_VALUES in _doc("sprintable_send_chat_message")
    assert MANY_VALUES_TOOL in _doc(TOOL)
    assert MANY_VALUES_TOOL in (send_progress_report.__doc__ or "")


def test_the_one_line_answer_is_still_sent_to_the_room_not_only_written_in_the_terminal():
    """the second fix must not slide «answer in one line» into «do not send» (dev probe: a question run answered in the terminal only)"""
    room = "그 글도 이 대화방에 보낸다"
    assert room in (SendChatInput.model_fields["content"].description or "")
    assert room in _doc("sprintable_send_chat_message") and room in _doc(TOOL) and room in (send_progress_report.__doc__ or "")
    assert "still sent to the room with send_chat_message" in (server.mcp.instructions or "")


def test_the_progress_report_tool_says_in_its_first_200_characters_that_a_sent_card_is_fixed_with_the_one_line_patch_not_sent_again():
    """story 5245 (AC5): a bare agent picks THIS tool for a progress card (12-26 probe: all 40 turns of Claude Code and Codex) — and its description said nothing about keeping the card current; the road for that
    (`sprintable_update_chat_message` + `patch`) was described only on the other tool. Measured on a temporary develop server, a person's «keep the card current after every finished job» (no tool named): bare Claude Code sent a new
    card instead of fixing in 7 of 10 turns, bare Codex used patch in 7 of 10 (3 sent the whole blocks again); with one sentence added to the person's line both went to 10 of 10. The DEPTH matters (the 5242 probe: a sentence deep in
    a description is not met by Codex) — so the sentence is pinned in the first 200 characters.
    Red when: the sentence leaves the description or moves past character 200 · it names a tool that is not registered · it names a `patch` the update tool does not take (the words would point at nothing) · the opening the 5100 tests pin changes."""
    from sprintable_mcp.tools.chat import UpdateChatMessageInput

    sentence = "이미 보낸 진행 카드의 진행이 바뀌면 새로 보내지 말고 sprintable_update_chat_message의 patch로 그 줄만 고친다"
    doc = _doc(TOOL)
    assert doc.startswith("[조직] 여러 항목의 상태 · 진행 · 수치(목록 · 표 · 여러 숫자)를 사람에게 보고할 때 이 도구를 쓴다."), doc[:80]  # (the 5100 opening is unchanged — the sentence follows it)
    at = doc.find(sentence)
    assert at >= 0, "the sentence is not in the description"
    assert at + len(sentence) <= 200, f"the sentence ends at character {at + len(sentence)} — past the first 200"
    assert any(n == "sprintable_update_chat_message" for n, _d, _c, _f in server._TOOL_DEFS)  # the tool the sentence names exists …
    assert "patch" in UpdateChatMessageInput.model_fields  # … and takes the `patch` it names
    assert "patch" in _doc("sprintable_update_chat_message")  # … and says so itself (the entry shape is spelled out THERE)
