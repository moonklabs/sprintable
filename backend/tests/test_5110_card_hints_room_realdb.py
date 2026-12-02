"""story 5110 — the three card hints ride a send's answer only when the room has a person: real database, real HTTP routes.

Red when: an agent writing in a room of AGENTS ONLY (P1 · g_p and g_2 of the shared world — PO ↔ lane DMs are this) is still told «send it as a card» (`use_choices` · `progress_card` · `report_card`) · the room that has a PERSON stops getting them · a failed read
of the room's people takes the hint from a person's room (unknown stays «has a person»)."""
from __future__ import annotations

import pytest

from app.routers import conversations as conv
from tests.test_4846_ac14_room_reads_realdb import _as
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)
from tests.test_5063_under_refs_realdb import _hints, _story, _tok
from tests.test_5100_report_card_hints import PO_REPORT

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]

CHOICES = "어느 쪽으로 갈까요?\n1. 한 번에\n2. 나눠서"


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _send_to(Session, w, room, content):
    return await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{room}/messages", {"content": content, "mentioned_ids": []})


def _codes(r):
    return sorted(h["code"] for h in (_hints(r) or []))


async def _three_texts(Session, w):
    """the three words, one per card hint — the progress one points at THREE stories of a project the agent may not see (no card is attached, so the hint is what is asked — and three is the old threshold of a room of agents only)"""
    hidden = [await _story(Session, w, w.p2, assignee=w.h_b) for _ in range(3)]
    progress = f"{_tok('story', hidden[0])} 는 끝났고 {_tok('story', hidden[1])} 는 리뷰 중이며 {_tok('story', hidden[2])} 는 시작 전인."
    return {"use_choices": CHOICES, "report_card": PO_REPORT, "progress_card": progress}


async def test_a_room_with_a_person_keeps_all_three_and_a_room_of_agents_only_gets_none():
    engine, Session, w = await _world()
    try:
        words = await _three_texts(Session, w)
        for code, text in words.items():
            person = await _send_to(Session, w, w.r_human, text)
            assert code in _codes(person), (code, _codes(person))
            agents = await _send_to(Session, w, w.r_agents, text)
            assert not (_hints(agents) or []), (code, _hints(agents))  # (the old rule told lanes to trade cards)
    finally:
        await engine.dispose()


@pytest.mark.parametrize("how", ["python_error", "real_database_error"])
async def test_a_failed_read_of_the_rooms_people_keeps_the_hint_for_a_person_room_and_does_not_hurt_the_send(monkeypatch, how):
    """an unknown room stays «has a person»: a hint is advisory, a failed read must not take it from a person. `real_database_error` is a REAL error of the database inside the read (a division by zero in SQL): the read runs in a savepoint, so the send's own
    transaction is not left aborted — the message is stored and the answer still comes (codex 5110: a mocked Python error before any query proves neither)."""
    from sqlalchemy import text

    engine, Session, w = await _world()
    try:
        async def boom(conversation_id, db, org_id):
            if how == "real_database_error":
                await db.execute(text("SELECT 1/0"))
            raise RuntimeError("the people read failed")

        monkeypatch.setattr(conv, "_conversation_has_human_participant", boom)
        r = await _send_to(Session, w, w.r_human, PO_REPORT)
        assert r.status_code in (200, 201), r.text  # (the send itself is not hurt)
        assert "report_card" in _codes(r), _codes(r)
        mid = (r.json().get("data") or r.json())["id"]
        listed = await _as(Session, w, "agent_participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        assert mid in [m["id"] for m in (listed.json().get("data") or listed.json())], "the message was not stored"  # (a failed read left no aborted transaction behind)
    finally:
        await engine.dispose()
