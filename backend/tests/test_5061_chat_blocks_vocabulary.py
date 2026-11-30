"""story 5061 (K1) — the chat block vocabulary v1 (services/chat_blocks.py), no database.

Red when: a type outside the closed list passes · a limit (20 blocks · 16KB · header 120 · text 2000 · fields 10 · item 20 · table 6 x 20 · cell 120) is not held · a block keeps a key of its own vocabulary's outside
(only its words survive) · a status outside the four passes · a table row of the wrong width passes · a ref that is not a UUID / a kind outside the catalogue passes · the stored value that no longer fits is served as blocks
(it must be served as none) · the web's list of types differs from the server's · the summary is not head + first text + item count.
"""
from __future__ import annotations

import re
import uuid
from pathlib import Path

import pytest

from app.services import chat_blocks as cb

_ID = str(uuid.uuid4())


def _bad(raw, needle: str, index: int | None = None):
    with pytest.raises(cb.InvalidBlocksError) as e:
        cb.normalize_blocks(raw)
    assert needle in str(e.value), str(e.value)
    if index is not None:
        assert e.value.index == index


def test_the_closed_list_and_every_type_round_trips():
    blocks = [
        {"type": "header", "text": "H"}, {"type": "text", "text": "T"}, {"type": "fields", "fields": [{"label": "a", "value": "b"}]},
        {"type": "divider"}, {"type": "context", "text": "c"}, {"type": "ref", "kind": "story", "ref": _ID},
        {"type": "progress", "title": "P", "items": [{"label": "i", "status": "done", "detail": "d", "percent": 100, "ref": {"kind": "doc", "ref": _ID}}]},
        {"type": "table", "columns": ["a", "b"], "rows": [["1", "2"]]},
    ]
    assert cb.normalize_blocks(blocks) == blocks
    assert tuple(b["type"] for b in blocks) == cb.BLOCK_TYPES


def test_an_unknown_type_and_the_shape_of_the_list_are_refused_naming_the_block():
    _bad([{"type": "text", "text": "ok"}, {"type": "html", "text": "<b>x</b>"}], "not in the vocabulary", 1)
    _bad("nope", "non-empty list")
    _bad([], "non-empty list")
    _bad([1], "must be an object", 0)
    _bad([{"type": "divider"}] * 21, "more than 20")


def test_only_the_words_of_a_type_survive():
    out = cb.normalize_blocks([{"type": "text", "text": "x", "style": "color:red", "url": "http://e", "html": "<i>"}, {"type": "divider", "text": "x"}])
    assert out == [{"type": "text", "text": "x"}, {"type": "divider"}]


@pytest.mark.parametrize("raw,needle", [
    ({"type": "header", "text": "h" * 121}, "longer than 120"),
    ({"type": "text", "text": "t" * 2001}, "longer than 2000"),
    ({"type": "context", "text": "c" * 201}, "longer than 200"),
    ({"type": "text", "text": "   "}, "non-empty"),
    ({"type": "fields", "fields": [{"label": "a" * 41, "value": "v"}]}, "longer than 40"),
    ({"type": "fields", "fields": [{"label": "a", "value": "v" * 201}]}, "longer than 200"),
    ({"type": "fields", "fields": [{"label": "a", "value": "v"}] * 11}, "more than 10"),
    ({"type": "progress", "items": [{"label": "i", "status": "done"}] * 21}, "more than 20"),
    ({"type": "progress", "items": [{"label": "i" * 121, "status": "done"}]}, "longer than 120"),
    ({"type": "progress", "items": [{"label": "i", "status": "done", "detail": "d" * 161}]}, "longer than 160"),
    ({"type": "progress", "title": "t" * 81, "items": [{"label": "i", "status": "done"}]}, "longer than 80"),
    ({"type": "progress", "items": [{"label": "i", "status": "finished"}]}, "status"),
    ({"type": "progress", "items": [{"label": "i", "status": "done", "percent": 101}]}, "0..100"),
    ({"type": "progress", "items": [{"label": "i", "status": "done", "percent": True}]}, "0..100"),
    ({"type": "table", "columns": ["a"] * 7, "rows": []}, "more than 6"),
    ({"type": "table", "columns": ["a"], "rows": [["x"]] * 21}, "more than 20"),
    ({"type": "table", "columns": ["a", "b"], "rows": [["only one"]]}, "exactly 2 cells"),
    ({"type": "table", "columns": ["a"], "rows": [["x" * 121]]}, "longer than 120"),
    ({"type": "table", "columns": ["a" * 41], "rows": []}, "longer than 40"),
    ({"type": "ref", "kind": "story", "ref": "not-a-uuid"}, "UUID"),
    ({"type": "ref", "kind": "kanban", "ref": _ID}, "kind"),  # (a board is no object of one project's sentence — the unfurl kinds only)
    ({"type": "ref", "kind": "story", "ref": "{" + _ID + "}"}, "UUID"),
])
def test_every_limit_is_held_and_names_the_block(raw, needle):
    _bad([{"type": "divider"}, raw], needle, 1)


def test_the_whole_list_is_at_most_16kb():
    texts = [{"type": "text", "text": "é" * 1900}] * 8  # 8 blocks of 1900 two-byte letters ≈ 30KB
    _bad(texts, "larger than 16384")
    cb.normalize_blocks(texts[:3])  # ≈ 11KB is fine


def test_a_stored_value_that_does_not_fit_is_served_as_none():
    assert cb.read_blocks([{"type": "text", "text": "ok"}]) == [{"type": "text", "text": "ok"}]
    for bad in (None, "x", [], [{"type": "html"}], [{"type": "text", "text": ""}], {"type": "text"}):
        assert cb.read_blocks(bad) is None


def test_object_refs_lists_every_pointer_with_its_block():
    other = str(uuid.uuid4())
    blocks = cb.normalize_blocks([
        {"type": "text", "text": "x"}, {"type": "ref", "kind": "story", "ref": _ID},
        {"type": "progress", "items": [{"label": "a", "status": "done", "ref": {"kind": "doc", "ref": other}}, {"label": "b", "status": "pending"}]},
    ])
    assert cb.object_refs(blocks) == [(1, "story", uuid.UUID(_ID)), (2, "doc", uuid.UUID(other))]


def test_the_summary_is_the_head_the_first_text_and_the_item_count():
    blocks = cb.normalize_blocks([{"type": "context", "text": "c"}, {"type": "header", "text": "Head"}, {"type": "text", "text": "Body one"}, {"type": "text", "text": "Body two"}, {"type": "divider"}])
    assert cb.summary_text(blocks, "en") == "Head\nBody one\n5 items"
    assert cb.summary_text(blocks, "ko") == "Head\nBody one\n항목 5개"
    assert cb.summary_text(cb.normalize_blocks([{"type": "divider"}]), "en") == "1 items"
    assert len(cb.summary_text(cb.normalize_blocks([{"type": "header", "text": "h" * 120}, {"type": "text", "text": "b" * 2000}]), "en")) <= cb.MAX_SUMMARY


def test_the_web_keeps_the_same_closed_lists():
    ts = (Path(__file__).resolve().parents[2] / "apps/web/src/components/chat/blocks/block-types.ts").read_text(encoding="utf-8")
    types = tuple(re.search(r"BLOCK_TYPES = \[(.*?)\] as const", ts, re.S).group(1).replace("'", "").replace(" ", "").split(","))
    statuses = tuple(re.search(r"PROGRESS_STATUSES: readonly ProgressStatus\[\] = \[(.*?)\]", ts, re.S).group(1).replace("'", "").replace(" ", "").split(","))
    assert types == cb.BLOCK_TYPES and statuses == cb.PROGRESS_STATUSES
