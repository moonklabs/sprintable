"""story 5101 — a message that carries blocks tells the reader WHOSE words it holds: `words_are_summary` (False = the agent's own words, shown beside the card · True = the server's summary, the card alone ·
None = no blocks). One rule (`words_are_server_summary`) serves both this payload and the edit road, so the two can never disagree about an old row."""
from __future__ import annotations

import datetime as dt
import inspect
import uuid

import pytest

from app.models.conversation import ConversationMessage
from app.routers import conversations as conv
from app.routers.conversations import _NO_MARKER, _msg_payload, words_are_server_summary
from app.services.chat_blocks import normalize_blocks, summary_text

BLOCKS = normalize_blocks([{"type": "header", "text": "결제 정리"}, {"type": "steps", "items": [{"label": "CI", "state": "done"}, {"label": "QA", "state": "active"}]}])
SRV_KO = summary_text(BLOCKS, "ko")
SRV_EN = summary_text(BLOCKS, "en")


def _msg(content: str, meta: dict | None, *, deleted: bool = False) -> ConversationMessage:
    m = ConversationMessage(id=uuid.uuid4(), conversation_id=uuid.uuid4(), sender_id=uuid.uuid4(), content=content, msg_metadata=meta)
    m.created_at = dt.datetime.now(dt.timezone.utc)
    m.deleted_at = dt.datetime.now(dt.timezone.utc) if deleted else None
    return m


@pytest.mark.parametrize(
    "content,meta,expected",
    [
        ("제가 직접 쓴 글", {"blocks": BLOCKS, "summary_filled": False}, False),  # an agent's words with a card (the case of the bug)
        (SRV_KO, {"blocks": BLOCKS, "summary_filled": True}, True),  # the server wrote the words
        (SRV_KO, {"blocks": BLOCKS, "summary_filled": False}, False),  # an agent whose words happen to read like the summary: its marker says own
        (SRV_KO, {"blocks": BLOCKS}, True),  # an old row without the marker, words = the summary (ko)
        (SRV_EN, {"blocks": BLOCKS}, True),  # ... (en)
        ("옛 에이전트 글", {"blocks": BLOCKS}, False),  # an old row without the marker, other words = the agent's
        (SRV_KO, {"blocks": BLOCKS, "summary_filled": None}, False),  # a stored null is no marker and not the old rule either
        ("", {"blocks": BLOCKS, "summary_filled": False}, False),
    ],
)
def test_payload_tells_whose_words(content, meta, expected):
    assert _msg_payload(_msg(content, meta), None)["words_are_summary"] is expected


def test_no_blocks_means_none_and_a_tombstone_serves_none():
    assert _msg_payload(_msg("hi", {}), None)["words_are_summary"] is None
    assert _msg_payload(_msg("hi", None), None)["words_are_summary"] is None
    assert _msg_payload(_msg("", {"blocks": BLOCKS, "summary_filled": False}, deleted=True), None)["words_are_summary"] is None


def test_blocks_that_do_not_fit_serve_none_like_no_blocks():
    assert _msg_payload(_msg("글", {"blocks": [{"type": "no-such-block"}], "summary_filled": False}), None)["words_are_summary"] is None


def test_edit_road_uses_the_same_rule_function():
    """the edit road and the read payload must not each carry their own copy of the rule (they would drift)"""
    src = inspect.getsource(conv.update_message) if hasattr(conv, "update_message") else ""
    assert src, "the edit road function was renamed — point this test at it"
    assert "words_are_server_summary(" in src
    assert "marker is True" not in src and "summary_text(" not in src.split("server_words =")[1].split("\n")[0]  # (no inline copy of the decision)
    assert "words_are_server_summary(" in inspect.getsource(conv._blocks_payload)


def test_rule_function_direct():
    assert words_are_server_summary("x", True, BLOCKS) is True
    assert words_are_server_summary(SRV_KO, _NO_MARKER, BLOCKS) is True
    assert words_are_server_summary(SRV_EN, _NO_MARKER, BLOCKS) is True
    assert words_are_server_summary("x", _NO_MARKER, BLOCKS) is False
    assert words_are_server_summary(SRV_KO, False, BLOCKS) is False
    assert words_are_server_summary(SRV_KO, None, BLOCKS) is False  # a stored null is no marker and not the old rule either
