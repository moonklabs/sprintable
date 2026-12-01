"""story 5089 — `sprintable_send_chat_message(mentions=…)` does not put a story in the message TWICE.

The tool appends the mentions' tokens at the END of the words; the server then lifts a bare «#N» of the words into the story's link. A mention whose story is already in the words — its `entity:` token (exact), or its
bare number (a heuristic of the words: not inside code spans, not «PR #N») — is skipped (no token appended, no lookup when the id token is there). The words come out exactly as the agent wrote them when nothing is left to append."""
from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.chat import SendChatInput, _mention_already_in_content, send_chat_message

SID = "11111111-1111-4111-8111-111111111111"
SID2 = "22222222-2222-4222-8222-222222222222"
TOKEN = f"[제목 하나](entity:story:{SID})"
TOKEN2 = f"[제목 둘](entity:story:{SID2})"


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _fetched(sid: str, number: int, token: str) -> dict:
    return {"id": sid, "story_number": number, "title": "x", "reference_token": token}


async def _send(content: str, mentions: list[dict], fetch: dict | None = None):
    args = SendChatInput(thread_id="conv-1", content=content, mentions=mentions)
    with patch.object(chat_mod.client, "get", new=AsyncMock(side_effect=lambda url: (fetch or {})[url])) as g, \
         patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m1"}})) as m:
        await send_chat_message(args)
        _, kwargs = m.call_args
        return kwargs["json"]["content"], g


def test_the_reading_of_the_words():
    f = _mention_already_in_content
    assert f(f"see {TOKEN}", "story", SID) is True and f(f"see {TOKEN.upper()}", "story", SID) is True  # (the id token, any case)
    assert f("see #46 here", "story", SID, 46) is True and f("#46는 좋다", "story", SID, 46) is True  # (a bare number — a Korean particle may follow)
    assert f("PR #46 here", "story", SID, 46) is False and f("pull request #46", "story", SID, 46) is False  # (a pull request's number is no story: the server leaves it, so the mention must stay)
    assert f("code `#46` here", "story", SID, 46) is False and f("```\n#46\n```", "story", SID, 46) is False
    assert f("a/#46 and #460 and x#46", "story", SID, 46) is False  # (a path · a longer number · a word glued before)
    assert f("the colour #46abc", "story", SID, 46) is False and f("#46a", "story", SID, 46) is False  # (a Latin letter right after the digits: the server reads a hex colour, not a story — the mention must stay)
    assert f("see #４６ here", "story", SID, 46) is True  # (a fullwidth number: the server reads its digits as 46)
    assert f("see #46", "doc", SID, 46) is False and f("see #46", "story", SID, None) is False  # (a doc has no number · an unknown number is not guessed)
    assert f("", "story", SID, 46) is False


@pytest.mark.anyio
async def test_the_id_token_already_in_the_words_skips_the_mention_with_no_lookup():
    content, g = await _send(f"보세요 {TOKEN}", [{"type": "story", "id": SID}])
    assert content == f"보세요 {TOKEN}"  # (exactly the words: nothing appended)
    g.assert_not_awaited()
    content2, g2 = await _send(f"보세요 {TOKEN}", [{"type": "story", "id": SID, "title": "다른 이름"}])
    assert content2 == f"보세요 {TOKEN}"
    g2.assert_not_awaited()


@pytest.mark.anyio
async def test_the_bare_number_of_the_story_in_the_words_skips_the_mention():
    content, g = await _send("#46 확인 바랍니다", [{"type": "story", "id": SID}], {f"/api/v2/stories/{SID}": _fetched(SID, 46, TOKEN)})
    assert content == "#46 확인 바랍니다"  # (the server lifts that number into the link: appending the token too would be the second)
    g.assert_awaited_once()


@pytest.mark.anyio
async def test_a_mention_that_is_not_in_the_words_is_appended_as_before_and_a_pull_request_number_does_not_skip_it():
    fetch = {f"/api/v2/stories/{SID}": _fetched(SID, 46, TOKEN)}
    content, _ = await _send("이것 보세요", [{"type": "story", "id": SID}], fetch)
    assert content == f"이것 보세요 {TOKEN} "
    content2, _ = await _send("PR #46 머지됐어요", [{"type": "story", "id": SID}], fetch)
    assert content2 == f"PR #46 머지됐어요 {TOKEN} "


@pytest.mark.anyio
async def test_of_two_mentions_only_the_missing_one_is_appended_and_the_same_one_named_twice_is_one_token():
    fetch = {f"/api/v2/stories/{SID}": _fetched(SID, 46, TOKEN), f"/api/v2/stories/{SID2}": _fetched(SID2, 47, TOKEN2)}
    content, _ = await _send("#46 와 함께", [{"type": "story", "id": SID}, {"type": "story", "id": SID2}], fetch)
    assert content == f"#46 와 함께 {TOKEN2} "
    content2, _ = await _send("보세요", [{"type": "story", "id": SID2}, {"type": "story", "id": SID2}], fetch)
    assert content2 == f"보세요 {TOKEN2} "
