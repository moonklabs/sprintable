"""E-EVENT-1CONFIG Part A: 메시지 경로 SSE 게이팅 가드 (이중수신 박멸).

_dispatch_conversation_event / _dispatch_mention_events 가 **넘어온** webhook_covered_ids 의
agent recipient SSE Event 를 스킵하되 human·비-covered agent 는 유지함을 가드한다.

covered 집합 산출(authorized=mentioned우선·sender제외·member-bound·project독립·broadcast제외)은
resolve_conversation_webhook_targets 의 책임 → test_event1config_webhook_targets 에서 검증.
여기선 "covered 받으면 정확히 그 agent 만 스킵" 결정만 격리 가드(TOCTOU: skip↔deliver 동일 snapshot).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

import app.routers.conversations as conv



# story #4500 — the delivery reads participants through member_resolver's org-scoped helpers (one query each, then the org-member
# filter — another query). This mocked session answers queries in order, and its participants stand for members of the org:
# the helpers answer as the participant query did before — one query, every participant.
async def _participants_as_one_query(session, conversation_id, *_a, **_k):
    r = await session.execute(None)
    try:
        vals = r.scalars().all()
        if isinstance(vals, list):
            return set(vals)
    except Exception:  # noqa: BLE001 — a mock answering rows only
        pass
    return {row[0] for row in r.all()}


@pytest.fixture(autouse=True)
def _participants_are_org_members(monkeypatch):
    monkeypatch.setattr("app.services.member_resolver.conversation_member_ids_in_org", _participants_as_one_query)
    monkeypatch.setattr("app.services.member_resolver.conversation_member_ids_of_its_org", _participants_as_one_query)

    # story #4846 (AC14): the cut of agents that have not the room's project is its own helper with its own real-database tests (test_4846_ac14_*) — it asks the database more
    # questions than this in-order mock answers, and these tests are about the webhook-covered skip.
    async def _everyone(_session, _conversation_id, _org_id, member_ids):
        return member_ids

    monkeypatch.setattr("app.services.member_resolver.without_agents_lacking_the_rooms_project", _everyone)

@pytest.fixture
def anyio_backend():
    return "asyncio"


def _result_all(rows: list):
    r = SimpleNamespace()
    r.all = lambda: rows
    return r


def _msg(mentioned=None):
    return SimpleNamespace(
        id=uuid.uuid4(),
        conversation_id=uuid.uuid4(),
        thread_id=None,
        reply_count=0,
        last_reply_at=None,
        content="hi",
        mentioned_ids=list(mentioned or []),
        attachments=[],
        created_at=datetime.now(timezone.utc),
        deleted_at=None,  # story #2319 — _msg_payload가 이제 이 필드를 읽는다.
    )


def _sender():
    # story #2901 — _msg_payload가 sender.avatar_url을 읽는다(ResolvedMember/TeamMember
    # 실 타입 둘 다 이 속성을 갖는다).
    return SimpleNamespace(id=uuid.uuid4(), name="송신자", type="human", avatar_url=None)


async def _assign_seq(_db, event):
    event.recipient_seq = 1


class _DB:
    """participant→member_type execute + add 캡처."""

    def __init__(self, exec_rows: list):
        self._exec_rows = list(exec_rows)
        self.added: list = []
        self.add = lambda ev: self.added.append(ev)
        self.flush = AsyncMock()

    async def execute(self, *_a, **_k):
        return self._exec_rows.pop(0)


def _patches():
    return [
        patch.object(conv, "assign_recipient_seq", _assign_seq),
        patch("app.services.activity_stream.extract_activities_best_effort", AsyncMock()),
        patch("app.services.presence_events.emit_conversation_working", new=AsyncMock(return_value=None)),
        # story #2139(2026-07-23): emit_presence가 push_to_org_members(await 필요)를 호출하도록
        # async로 전환됐다 — 호출부(conversations.py)도 `await emit_presence(...)`로 바뀌었으므로
        # mock도 awaitable이어야 한다(평범한 lambda는 None을 반환해 TypeError: can't await None).
        patch("app.services.presence_events.emit_presence", new=AsyncMock(return_value=None)),
    ]


# ─── AC1: covered agent 는 스킵, uncovered agent·human 은 유지 ──────────────────

@pytest.mark.anyio
async def test_covered_agent_skipped_others_kept():
    import contextlib

    org_id = uuid.uuid4()
    sender = _sender()
    agent_cov = uuid.uuid4()
    agent_unc = uuid.uuid4()
    human = uuid.uuid4()
    conversation = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4())
    msg = _msg()

    db = _DB([
        _result_all([(agent_cov,), (agent_unc,), (human,), (sender.id,)]),  # participants
        _result_all([(agent_cov, "agent", None), (agent_unc, "agent", None), (human, "human", None)]),  # types
    ])

    with contextlib.ExitStack() as stack:
        for p in _patches():
            stack.enter_context(p)
        out = await conv._dispatch_conversation_event(
            db, conversation, msg, org_id, sender, webhook_covered_ids={agent_cov},
        )

    recipients = {ev.recipient_id for ev in db.added}
    assert recipients == {agent_unc, human}, "covered agent 만 SSE 스킵"
    assert {uuid.UUID(pid) for pid, _ in out} == {agent_unc, human}


# ─── FORK2: human 은 covered 에 들어 있어도 Event 무변경(agent 만 스킵) ──────────

@pytest.mark.anyio
async def test_human_never_skipped_even_if_in_covered():
    import contextlib

    org_id = uuid.uuid4()
    sender = _sender()
    human = uuid.uuid4()
    conversation = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4())
    msg = _msg()

    db = _DB([
        _result_all([(human,)]),
        _result_all([(human, "human", None)]),
    ])

    with contextlib.ExitStack() as stack:
        for p in _patches():
            stack.enter_context(p)
        # human id 를 covered 에 일부러 넣어도 human Event 는 생성돼야(is_agent 가드)
        await conv._dispatch_conversation_event(
            db, conversation, msg, org_id, sender, webhook_covered_ids={human},
        )

    assert {ev.recipient_id for ev in db.added} == {human}


# ─── covered 없으면(빈/None) 전원 SSE 유지 ─────────────────────────────────────

@pytest.mark.anyio
async def test_no_covered_keeps_all_agents():
    import contextlib

    org_id = uuid.uuid4()
    sender = _sender()
    agent_a = uuid.uuid4()
    conversation = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4())
    msg = _msg()

    db = _DB([
        _result_all([(agent_a,)]),
        _result_all([(agent_a, "agent", None)]),
    ])

    with contextlib.ExitStack() as stack:
        for p in _patches():
            stack.enter_context(p)
        await conv._dispatch_conversation_event(
            db, conversation, msg, org_id, sender, webhook_covered_ids=None,
        )

    assert {ev.recipient_id for ev in db.added} == {agent_a}


# ─── mention 경로: covered mentioned agent 스킵, uncovered 유지 ────────────────

@pytest.mark.anyio
async def test_mention_path_gates_covered_agent():
    import contextlib

    org_id = uuid.uuid4()
    sender = _sender()
    agent_cov = uuid.uuid4()
    agent_unc = uuid.uuid4()
    conversation = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4())
    msg = _msg(mentioned=[agent_cov, agent_unc])
    targets = {agent_cov, agent_unc}

    db = _DB([
        _result_all([(agent_cov, "agent", None), (agent_unc, "agent", None)]),  # member_type
    ])

    with contextlib.ExitStack() as stack:
        for p in _patches():
            stack.enter_context(p)
        await conv._dispatch_mention_events(
            db, conversation, msg, org_id, sender, targets,
            webhook_covered_ids={agent_cov},
        )

    assert {ev.recipient_id for ev in db.added} == {agent_unc}
