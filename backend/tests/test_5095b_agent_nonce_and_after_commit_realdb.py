"""story 5095 (B) — real PostgreSQL, the route function itself (as test_2630 calls it):

① an AGENT's send may carry `client_nonce`; the same token again answers with the message already made (never a second copy), the replay stands at the same gates as a new message — the seat and the circuit breaker (an open breaker
   refuses the replay too: 423) — and before any side effect.
③ the same token twice = one message · another room / another sender with the same token = its own message · other words with the token = 409 · a person's replay is as it was.
⑤ from the commit on the message exists: a failure of any step after it (the refresh · the answer's payload · the sender's echo · a live push · the «corrected» announcement) answers «made» (the answer, not an error) with ONE message
   in the room — for a person and for an agent.
"""
from __future__ import annotations

import os
import uuid
from unittest.mock import patch

import pytest
from fastapi import BackgroundTasks, HTTPException

from tests.test_1994_backlink_api_realdb import (
    _make_agent_member,
    _make_conversation,
    _make_human_member,
    _make_org,
    _make_project,
    _session_factory,
)

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine

    await _global_engine.dispose()


def _agent_auth(agent_id, org_id):
    from app.dependencies.auth import AuthContext

    return AuthContext(user_id=str(agent_id), email="agent@test", claims={"app_metadata": {"org_id": str(org_id), "api_key_id": str(uuid.uuid4())}}, org_id=str(org_id))


def _human_auth(user_id, org_id):
    from app.dependencies.auth import AuthContext

    return AuthContext(user_id=str(user_id), email="human@test", claims={"app_metadata": {"org_id": str(org_id)}}, org_id=str(org_id))


async def _realdb_session():
    return await _session_factory()


async def _send(s, conv_id, org_id, auth, content, **kw):
    from app.routers.conversations import SendMessageRequest, send_message

    return await send_message(conv_id, SendMessageRequest(content=content, **kw), BackgroundTasks(), db=s, auth=auth, org_id=org_id)


async def _count(s, conv_id, content=None):
    from sqlalchemy import func, select

    from app.models.conversation import ConversationMessage

    q = select(func.count()).select_from(ConversationMessage).where(ConversationMessage.conversation_id == conv_id)
    if content is not None:
        q = q.where(ConversationMessage.content == content)
    return (await s.execute(q)).scalar_one()


async def _room(s, *, agents=1, person=False):
    org = await _make_org(s)
    project = await _make_project(s, org.id)
    agent_ids = [await _make_agent_member(s, org.id, project.id) for _ in range(agents)]
    member_ids = list(agent_ids)
    user = None
    if person:
        human_member_id, user = await _make_human_member(s, org.id, project.id)
        member_ids.append(human_member_id)
    conv_id = await _make_conversation(s, org.id, project.id, member_ids, member_ids[0], "group")
    return org.id, project.id, conv_id, agent_ids, user


async def _another_room(s, org_id, project_id, member_ids):
    return await _make_conversation(s, org_id, project_id, member_ids, member_ids[0], "group")


# ── ① ③ the agent's replay ───────────────────────────────────────────────────────────────────

async def test_an_agents_same_token_sent_again_is_the_same_message_not_a_second_copy():
    from app.routers.conversations import SendReplay

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            first = await _send(s, conv_id, org_id, auth, "report once", client_nonce="agent-nonce-1")
            again = await _send(s, conv_id, org_id, auth, "report once", client_nonce="agent-nonce-1")
            assert not isinstance(first, SendReplay) and isinstance(again, SendReplay)
            assert again["data"]["id"] == first["data"]["id"]
            assert await _count(s, conv_id, "report once") == 1
    finally:
        await engine.dispose()


async def test_an_open_circuit_breaker_refuses_the_replay_too_423():
    from app.services.chain_escalation import _open_circuit_breaker

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, project_id, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            await _send(s, conv_id, org_id, auth, "made before the breaker", client_nonce="agent-nonce-2")
            await _open_circuit_breaker(s, org_id=org_id, conversation_id=conv_id, project_id=project_id)
            await s.commit()
            with pytest.raises(HTTPException) as ei:
                await _send(s, conv_id, org_id, auth, "made before the breaker", client_nonce="agent-nonce-2")
            assert ei.value.status_code == 423 and ei.value.detail["code"] == "CIRCUIT_BREAKER_OPEN"
            assert await _count(s, conv_id, "made before the breaker") == 1
    finally:
        await engine.dispose()


async def test_the_same_token_in_another_room_or_from_another_sender_is_its_own_message():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, project_id, conv_id, (a, b), _u = await _room(s, agents=2)
            other_room = await _another_room(s, org_id, project_id, [a])
            ra = await _send(s, conv_id, org_id, _agent_auth(a, org_id), "same token", client_nonce="shared-token")
            rb = await _send(s, conv_id, org_id, _agent_auth(b, org_id), "same token", client_nonce="shared-token")  # another sender, same room
            rc = await _send(s, other_room, org_id, _agent_auth(a, org_id), "same token", client_nonce="shared-token")  # same sender, another room
            assert len({ra["data"]["id"], rb["data"]["id"], rc["data"]["id"]}) == 3
            assert await _count(s, conv_id, "same token") == 2 and await _count(s, other_room, "same token") == 1
    finally:
        await engine.dispose()


async def test_the_same_token_for_other_words_is_refused_409_not_answered_with_the_first_words():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            await _send(s, conv_id, org_id, auth, "first words", client_nonce="agent-nonce-3")
            with pytest.raises(HTTPException) as ei:
                await _send(s, conv_id, org_id, auth, "other words", client_nonce="agent-nonce-3")
            assert ei.value.status_code == 409
            assert await _count(s, conv_id) == 1
    finally:
        await engine.dispose()


async def test_a_replay_is_answered_before_the_gates_a_new_message_would_meet_again():
    """an agent's correcting send, sent again after it was made: a NEW one would be refused at «already corrected» (409) — the replay is answered before that (the insert's own conflict road is never reached)"""
    from app.routers.conversations import SendReplay

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            first_line = await _send(s, conv_id, org_id, auth, "the earlier line")
            made = await _send(s, conv_id, org_id, auth, "the correction", corrects=uuid.UUID(first_line["data"]["id"]), client_nonce="agent-nonce-5")
            again = await _send(s, conv_id, org_id, auth, "the correction", corrects=uuid.UUID(first_line["data"]["id"]), client_nonce="agent-nonce-5")
            assert isinstance(again, SendReplay) and again["data"]["id"] == made["data"]["id"]
            assert await _count(s, conv_id, "the correction") == 1
    finally:
        await engine.dispose()


async def test_an_agent_that_lost_its_seat_is_refused_not_handed_its_old_message():
    from sqlalchemy import delete

    from app.models.conversation import ConversationParticipant

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            await _send(s, conv_id, org_id, auth, "while seated", client_nonce="agent-nonce-4")
            await s.execute(delete(ConversationParticipant).where(ConversationParticipant.conversation_id == conv_id, ConversationParticipant.member_id == a))
            await s.commit()
            with pytest.raises(HTTPException) as ei:
                await _send(s, conv_id, org_id, auth, "while seated", client_nonce="agent-nonce-4")
            assert ei.value.status_code == 403
    finally:
        await engine.dispose()


async def test_a_sends_without_a_token_are_two_messages_for_an_agent_as_before():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            await _send(s, conv_id, org_id, auth, "no token")
            await _send(s, conv_id, org_id, auth, "no token")
            assert await _count(s, conv_id, "no token") == 2
    finally:
        await engine.dispose()


async def test_a_persons_replay_is_as_it_was_before_the_agent_change():
    from app.routers.conversations import SendReplay

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, _agents, user = await _room(s, agents=0, person=True)
            auth = _human_auth(user, org_id)
            first = await _send(s, conv_id, org_id, auth, "a person's line", client_nonce="person-nonce-1")
            again = await _send(s, conv_id, org_id, auth, "a person's line", client_nonce="person-nonce-1")
            assert isinstance(again, SendReplay) and again["data"]["id"] == first["data"]["id"]
            assert await _count(s, conv_id, "a person's line") == 1
    finally:
        await engine.dispose()


# ── ⑤ after the commit the message exists ────────────────────────────────────────────────────

PROBE = "after-commit-probe"


def _patch_refresh_failing():
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.models.conversation import ConversationMessage

    original = AsyncSession.refresh

    async def _refresh(self, instance, *a, **k):
        if isinstance(instance, ConversationMessage) and instance.content == PROBE:
            raise RuntimeError("connection lost after the commit")
        return await original(self, instance, *a, **k)

    return patch.object(AsyncSession, "refresh", _refresh)


def _patch_payload_failing():
    """the payload builder fails ONLY after the send's own commit (before it the same builder runs inside the event dispatch — a failure there is a refused send, as it always was)"""
    import contextlib

    from sqlalchemy.ext.asyncio import AsyncSession

    from app.routers import conversations as c

    original = c._msg_payload
    from app.models.conversation import ConversationMessage

    original_refresh = AsyncSession.refresh
    state = {"committed": False}

    async def _refresh(self, instance, *a, **k):  # the send refreshes its message right after its own commit: from here on is «after the commit»
        if isinstance(instance, ConversationMessage) and instance.content == PROBE:
            state["committed"] = True
        return await original_refresh(self, instance, *a, **k)

    def _payload(msg, *a, **k):
        if state["committed"] and msg.content == PROBE:
            raise RuntimeError("the payload could not be built")
        return original(msg, *a, **k)

    @contextlib.contextmanager
    def _both():
        with patch.object(AsyncSession, "refresh", _refresh), patch.object(c, "_msg_payload", _payload):
            yield

    return _both()


PUSHES: list = []


def _patch_push_failing():
    from app.routers import conversations as c

    PUSHES.clear()

    def _push(*a, **k):
        PUSHES.append(a)
        raise RuntimeError("live push failed")

    return patch.object(c, "_push_to_agent", _push)


@pytest.mark.parametrize("who", ["person", "agent"])
@pytest.mark.parametrize("failing", ["refresh", "payload", "push"])
async def test_a_step_that_fails_after_the_commit_still_answers_made_with_one_message(who, failing):
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, agents, user = await _room(s, agents=1 if who == "person" else 2, person=(who == "person"))  # the sender is never its own recipient: an agent sends to ANOTHER member
            auth = _human_auth(user, org_id) if who == "person" else _agent_auth(agents[0], org_id)
            ctx = {"refresh": _patch_refresh_failing, "payload": _patch_payload_failing, "push": _patch_push_failing}[failing]()
            extra = {"mentioned_ids": [agents[1]]} if who == "agent" else {}  # an agent in a group room is told only the words that mention it — the push the test breaks must exist
            with ctx:
                out = await _send(s, conv_id, org_id, auth, PROBE, **extra)
            assert out["data"]["id"] and out["data"]["conversation_id"] == str(conv_id)
            assert await _count(s, conv_id, PROBE) == 1
            if failing == "push":
                assert PUSHES, "the injected push failure was never reached — the test would prove nothing"
    finally:
        await engine.dispose()


async def test_a_failed_corrected_announcement_after_the_commit_still_answers_made_with_one_message():
    from app.routers import conversations as c

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            first = await _send(s, conv_id, org_id, auth, "the earlier line")

            async def _boom(*args, **kwargs):
                raise RuntimeError("announcement failed")

            with patch.object(c, "_announce_message_updated", _boom):
                out = await _send(s, conv_id, org_id, auth, PROBE, corrects=uuid.UUID(first["data"]["id"]))
            assert out["data"]["id"]
            assert await _count(s, conv_id, PROBE) == 1
    finally:
        await engine.dispose()


async def test_a_refresh_that_fails_after_the_commit_logs_the_message_id_and_answers_with_the_certain_fields(caplog):
    import logging

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            with _patch_refresh_failing(), caplog.at_level(logging.WARNING, logger="app.routers.conversations"):
                out = await _send(s, conv_id, org_id, _agent_auth(a, org_id), PROBE)
            assert set(out["data"]) >= {"id", "conversation_id", "content"}
            assert any(out["data"]["id"] in r.getMessage() for r in caplog.records)
    finally:
        await engine.dispose()


async def test_a_failure_of_the_activity_record_after_the_commit_still_answers_made_with_one_message_for_an_agent():
    """the log line's preview is built after the commit (agents only) — it is never a reason to answer «failed»"""
    import contextlib

    from sqlalchemy.ext.asyncio import AsyncSession

    from app.models.conversation import ConversationMessage
    from app.routers import conversations as c

    original_preview = c._preview_content
    original_refresh = AsyncSession.refresh
    state = {"committed": False}

    async def _refresh(self, instance, *a, **k):
        if isinstance(instance, ConversationMessage) and instance.content == PROBE:
            state["committed"] = True
        return await original_refresh(self, instance, *a, **k)

    def _preview(msg, *a, **k):
        if state["committed"] and msg.content == PROBE:
            raise RuntimeError("preview could not be built")
        return original_preview(msg, *a, **k)

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            with patch.object(AsyncSession, "refresh", _refresh), patch.object(c, "_preview_content", _preview):
                out = await _send(s, conv_id, org_id, _agent_auth(a, org_id), PROBE)
            assert out["data"]["id"] and await _count(s, conv_id, PROBE) == 1
    finally:
        await engine.dispose()


async def test_a_refresh_that_fails_once_is_tried_again_and_the_send_goes_on_with_its_deliveries():
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.models.conversation import ConversationMessage

    original = AsyncSession.refresh
    calls = {"n": 0}

    async def _once(self, instance, *a, **k):
        if isinstance(instance, ConversationMessage) and instance.content == PROBE:
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("connection went away once")
        return await original(self, instance, *a, **k)

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            with patch.object(AsyncSession, "refresh", _once):
                out = await _send(s, conv_id, org_id, _agent_auth(a, org_id), PROBE)
            assert calls["n"] == 2 and out["data"]["created_at"] and out["data"]["sender"]["id"] == str(a)  # the full answer, not the minimal one
            assert await _count(s, conv_id, PROBE) == 1
    finally:
        await engine.dispose()


async def test_the_same_token_for_another_card_is_refused_not_answered_with_the_first_card():
    from app.routers.conversations import SendReplay

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            auth = _agent_auth(a, org_id)
            first = await _send(s, conv_id, org_id, auth, "", blocks=[{"type": "divider"}], client_nonce="card-nonce-1")
            same = await _send(s, conv_id, org_id, auth, "", blocks=[{"type": "divider"}], client_nonce="card-nonce-1")
            assert isinstance(same, SendReplay) and same["data"]["id"] == first["data"]["id"]
            with pytest.raises(HTTPException) as ei:
                await _send(s, conv_id, org_id, auth, "", blocks=[{"type": "header", "text": "another card"}], client_nonce="card-nonce-1")
            assert ei.value.status_code == 409
    finally:
        await engine.dispose()


async def test_two_sends_of_the_same_agent_token_at_the_same_moment_make_one_message():
    import asyncio

    engine, Session = await _realdb_session()
    try:
        async with Session() as s0:
            org_id, _p, conv_id, (a,), _u = await _room(s0)
        auth = _agent_auth(a, org_id)

        async def _one():
            async with Session() as s:
                return await _send(s, conv_id, org_id, auth, "at the same moment", client_nonce="agent-race-1")

        r1, r2 = await asyncio.gather(_one(), _one())
        assert r1["data"]["id"] == r2["data"]["id"]
        async with Session() as s:
            assert await _count(s, conv_id, "at the same moment") == 1
    finally:
        await engine.dispose()


async def test_a_server_issued_send_that_holds_the_transaction_still_hears_of_a_late_failure():
    """`after_commit` — nothing is committed by this call: a late failure (here: queueing the activity record) is the caller's to hear of; the guards that answer «made» apply where this call committed"""
    from fastapi import BackgroundTasks as _BT

    class _FailingTasks(_BT):
        def add_task(self, func, *a, **k):
            if getattr(func, "__name__", "") == "record_activity_bg":
                raise RuntimeError("the activity record could not be queued")
            return super().add_task(func, *a, **k)

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, _p, conv_id, (a,), _u = await _room(s)
            from app.routers.conversations import SendMessageRequest, send_message_core

            with pytest.raises(RuntimeError):
                await send_message_core(conv_id, SendMessageRequest(content=PROBE), _FailingTasks(), db=s, auth=_agent_auth(a, org_id), org_id=org_id, after_commit=[])
            # …and the same failure in an ordinary send (this call committed) is only logged: the answer is «made», one message
            out = await _send_with(s, conv_id, org_id, _agent_auth(a, org_id), PROBE + "-2", _FailingTasks())
            assert out["data"]["id"] and await _count(s, conv_id, PROBE + "-2") == 1
    finally:
        await engine.dispose()


async def _send_with(s, conv_id, org_id, auth, content, tasks):
    from app.routers.conversations import SendMessageRequest, send_message

    return await send_message(conv_id, SendMessageRequest(content=content), tasks, db=s, auth=auth, org_id=org_id)
