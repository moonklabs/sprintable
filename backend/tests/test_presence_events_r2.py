"""R2(da9d1781): presence/working SSE 발행 헬퍼 — shape + best-effort(실패 swallow).

story #2139/#2132(2026-07-23) 근본수정 반영: 구 `events.publish_event()`(org-level
`_subscribers` fanout — 아무도 구독 안 하는 영구 죽은 코드)를 삭제하고
`events.push_to_org_members()`(`_push_to_agent()` 개별 push로 귀결 — 실제 배달 경로)로
교체됐다. 수신자 스코프가 이벤트별로 다르다(presence=org 전체, conversation.working=참가자만)
— 그 스코프 차이가 이 테스트의 핵심 축이다."""
from __future__ import annotations

import contextlib
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest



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

def _patch_session_factory(participant_ids: list[str]):
    """async_session_factory()를 mock async context manager로 대체 — ConversationParticipant
    조회 결과로 participant_ids를 반환하게 한다(test_agent_gateway.py의 헬퍼와 동형)."""
    db = MagicMock()
    result = MagicMock()
    result.all.return_value = [(uuid.UUID(pid) if _looks_like_uuid(pid) else pid,) for pid in participant_ids]
    db.execute = AsyncMock(return_value=result)

    def _factory():
        @contextlib.asynccontextmanager
        async def _cm():
            yield db
        return _cm()

    return _factory, db


def _looks_like_uuid(s: str) -> bool:
    try:
        uuid.UUID(s)
        return True
    except ValueError:
        return False


@pytest.mark.anyio
async def test_emit_conversation_working_publishes_shape():
    """conversation.working은 **참가자만**에게 간다(org 전체 아님) — #2139 §3 확定."""
    from app.services import presence_events

    org = uuid.uuid4()
    conv = uuid.uuid4()
    participant_id = str(uuid.uuid4())
    factory, _db = _patch_session_factory([participant_id])

    with patch("app.core.database.async_session_factory", factory), \
         patch("app.services.chat_presence.list_working", new=AsyncMock(return_value=[{"member_id": "m1"}])), \
         patch("app.routers.events.push_to_org_members", new=AsyncMock()) as pub:
        await presence_events.emit_conversation_working(org, conv)

    pub.assert_awaited_once()
    args, kwargs = pub.await_args
    assert args[0] == str(org)
    assert args[1] == "conversation.working"
    assert args[2]["conversation_id"] == str(conv)
    assert args[2]["working"] == [{"member_id": "m1", "host_run": False}]  # story 5046 (C13): every item also says whether a host runs the agent (here: no stream row → no)
    # ⭐핵심 회귀가드 — member_ids가 명시(참가자만)이지 None(org 전체)이 아니어야 한다.
    assert kwargs["member_ids"] == {participant_id}


def _presence_here():
    """what this process hands its own people (`events.push_to_org_people_here`, local queues) and the notices it tells the other processes (`event_broker.publish`)"""
    sent: list[tuple[str, str, dict]] = []
    told = AsyncMock()
    return sent, told, (
        patch("app.routers.events.push_to_org_people_here", new=lambda org_id, event_type, data: sent.append((org_id, event_type, data))),
        patch("app.services.event_broker.event_broker.publish", new=told),
    )


async def _settle():
    import asyncio
    for _ in range(3):   # the notice is a fire-and-forget task
        await asyncio.sleep(0)


@pytest.mark.anyio
async def test_emit_presence_publishes_trigger():
    """presence는 **org 전체**(그 조직의 사람)에게 간다 — 이 프로세스의 사람에게는 바로, 다른 프로세스에는 조직 단위 알림 한 건으로(#2139 §3 확定)."""
    from app.services import presence_events

    org = uuid.uuid4()
    sent, told, (p_here, p_told) = _presence_here()
    with p_here, p_told:
        await presence_events.emit_presence(org)
        await _settle()

    assert sent == [(str(org), "presence", {})]
    told.assert_awaited_once_with("org", str(org), "presence", {})   # ONE notice for the organization — not one per person


@pytest.mark.anyio
async def test_emit_presence_carries_what_changed_to_the_whole_org():
    """the frame names what changed, so a tab patches its snapshot instead of asking /team-presence again (one ask per frame per tab was most of the
    people's load: docs/agent-activity-ui-slowdown-2026-12.md) — still the whole organization, and only org-wide facts (no `active_story`, #4350)"""
    from app.services import presence_events

    org, agent = uuid.uuid4(), str(uuid.uuid4())
    sent, told, (p_here, p_told) = _presence_here()
    with p_here, p_told:
        await presence_events.emit_presence(org, [{"member_id": agent, "working": True}])
        await _settle()

    assert sent == [(str(org), "presence", {"changes": [{"member_id": agent, "working": True}]})]
    told.assert_awaited_once_with("org", str(org), "presence", {"changes": [{"member_id": agent, "working": True}]})


@pytest.mark.anyio
async def test_emit_best_effort_swallows_publish_failure():
    """발행 실패가 caller 흐름을 깨면 안 됨(메시지 dispatch/reply 보호) — 예외 swallow."""
    from app.services import presence_events

    with patch("app.routers.events.push_to_org_people_here", side_effect=RuntimeError("queues broken")), \
         patch("app.services.event_broker.event_broker.publish", new=AsyncMock(side_effect=RuntimeError("bus down"))):
        await presence_events.emit_presence(uuid.uuid4())  # no raise
        await _settle()

    factory, _db = _patch_session_factory([])
    with patch("app.core.database.async_session_factory", factory), \
         patch("app.routers.events.push_to_org_members", new=AsyncMock(side_effect=RuntimeError("bus down"))):
        await presence_events.emit_conversation_working(uuid.uuid4(), uuid.uuid4())  # no raise


@pytest.mark.anyio
async def test_emit_working_swallows_list_working_failure():
    from app.services import presence_events

    factory, _db = _patch_session_factory([])
    with patch("app.core.database.async_session_factory", factory), \
         patch("app.routers.events.push_to_org_members", new=AsyncMock()), \
         patch("app.services.chat_presence.list_working", new=AsyncMock(side_effect=RuntimeError("boom"))):
        await presence_events.emit_conversation_working(uuid.uuid4(), uuid.uuid4())  # no raise


@pytest.mark.anyio
async def test_clear_member_returns_affected_conversations():
    """QA HIGH(#1570): disconnect 시 working 비운 대화 목록 반환 → caller 가 conversation.working 발행."""
    from app.services import chat_presence

    conv_a, conv_b, conv_c = "conv-a", "conv-b", "conv-c"
    mid = "agent-x"
    other = "agent-y"
    await chat_presence.set_working(conv_a, mid)
    await chat_presence.set_working(conv_b, mid)
    await chat_presence.set_working(conv_b, other)  # conv_b 엔 다른 agent 도 working
    await chat_presence.set_working(conv_c, other)  # mid 와 무관

    affected = await chat_presence.clear_member(mid)
    assert set(affected) == {conv_a, conv_b}  # mid 가 working 이던 대화만(conv_c 제외)
    # conv_b 는 other 가 남아 비지 않음·conv_a 는 비워짐 — 둘 다 affected(working 변경됨)
    await chat_presence.clear_member(other)  # cleanup


# ── at most one frame per organization / room per window, the last state always out (docs/agent-activity-ui-slowdown-2026-12.md) ──

WINDOW = 0.1


@pytest.fixture
def short_window(monkeypatch):
    from app.services import presence_events
    monkeypatch.setattr(presence_events, "SCENT_WINDOW_SEC", WINDOW)
    return WINDOW


@pytest.mark.anyio
async def test_a_burst_of_presence_changes_reaches_the_org_as_two_frames_with_the_last_state(short_window):
    import asyncio
    import time

    from app.services import presence_events

    org, a, b = uuid.uuid4(), str(uuid.uuid4()), str(uuid.uuid4())
    sent: list[tuple[float, dict]] = []
    told = AsyncMock()

    with patch("app.routers.events.push_to_org_people_here", new=lambda org_id, event_type, data: sent.append((time.monotonic(), data))), \
         patch("app.services.event_broker.event_broker.publish", new=told):
        t0 = time.monotonic()
        await presence_events.emit_presence(org, [{"member_id": a, "working": True}])
        for i in range(20):   # 20 more changes inside the window: a toggles, b goes online then working
            await presence_events.emit_presence(org, [{"member_id": a, "working": i % 2 == 0}])
        await presence_events.emit_presence(org, [{"member_id": b, "presence_status": "online"}])
        await presence_events.emit_presence(org, [{"member_id": b, "working": True}])
        await asyncio.sleep(WINDOW * 3)

    assert len(sent) == 2, sent                                   # the first at once, the rest as ONE frame
    assert sent[0][0] - t0 < WINDOW / 2
    assert sent[1][0] - t0 <= WINDOW * 1.5                         # no change waited longer than the window (+ scheduling slack)
    assert sent[1][0] - sent[0][0] >= WINDOW * 0.95               # frames at least a window apart
    last = {c["member_id"]: c for c in sent[1][1]["changes"]}
    assert last[a] == {"member_id": a, "working": False}          # i=19 → the last value wins
    assert last[b] == {"member_id": b, "presence_status": "online", "working": True}   # both of b's facts, merged
    assert told.await_count == 23                                 # each change told once to the other processes — one notice each, not one per person


@pytest.mark.anyio
async def test_a_bare_trigger_inside_the_window_makes_the_merged_frame_a_bare_trigger(short_window):
    import asyncio

    from app.services import presence_events

    org = uuid.uuid4()
    sent, _told, (p_here, p_told) = _presence_here()
    with p_here, p_told:
        await presence_events.emit_presence(org, [{"member_id": "m", "working": True}])
        await presence_events.emit_presence(org, [{"member_id": "m", "working": False}])
        await presence_events.emit_presence(org)                  # a caller that cannot say what changed: tabs must refetch
        await asyncio.sleep(WINDOW * 3)
    assert [data for _o, _e, data in sent] == [{"changes": [{"member_id": "m", "working": True}]}, {}]


@pytest.mark.anyio
async def test_organizations_do_not_wait_on_each_other(short_window):
    from app.services import presence_events

    sent, _told, (p_here, p_told) = _presence_here()
    with p_here, p_told:
        for _ in range(3):
            await presence_events.emit_presence(uuid.uuid4(), [{"member_id": "m", "working": True}])
    assert len(sent) == 3                                         # each org's first change goes out at once


# ── several processes (API workers + the stream process): ONE window per process where the frames go out, fed by its own changes and the others' notices ──

def _notice(org: str, changes: list[dict] | None, instance: str | None = None) -> str:
    import json

    data = {"_broker_event_id": str(uuid.uuid4()), **({"changes": changes} if changes else {})}
    return json.dumps({"instance_id": instance or str(uuid.uuid4()), "target": "org", "target_id": org, "event_type": "presence", "data": data})


@pytest.mark.anyio
async def test_changes_from_other_processes_and_this_one_reach_a_person_as_one_frame_per_window_with_the_last_state(short_window):
    """the approved bound, across processes: at most one presence frame per organization per window on a person's stream, none later than
    the window, and the last state arrives — whichever process the change came from (two other workers' notices + one change made here)"""
    import asyncio
    import time

    from app.routers import events as ev
    from app.services import presence_events
    from app.services.pg_pubsub import _dispatch_received

    org, person, agent = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    q_person, q_agent = asyncio.Queue(), asyncio.Queue()
    ev._agent_connections[person].add(q_person)
    ev._agent_connections[agent].add(q_agent)          # an agent's stream: not one of the organization's people
    ev._org_people_here[org].add(person)
    arrived: list[tuple[float, dict]] = []
    try:
        with patch("app.services.event_broker.event_broker.publish", new=AsyncMock()):
            t0 = time.monotonic()
            await _dispatch_received(_notice(org, [{"member_id": "a1", "working": True}]))            # worker 1
            await _dispatch_received(_notice(org, [{"member_id": "a2", "working": True}]))            # worker 2, same window
            await presence_events.emit_presence(org, [{"member_id": "a1", "working": False}])        # this process, same window
            await _dispatch_received(_notice(org, [{"member_id": "a2", "presence_status": "online"}]))
            deadline = time.monotonic() + WINDOW * 4
            while (left := deadline - time.monotonic()) > 0:
                try:
                    arrived.append((time.monotonic(), await asyncio.wait_for(q_person.get(), left)))
                except TimeoutError:
                    break
    finally:
        ev._agent_connections.pop(person, None)
        ev._agent_connections.pop(agent, None)
        ev._org_people_here.pop(org, None)

    assert len(arrived) == 2, arrived                                       # the first at once, everything after it in the window as ONE frame
    assert arrived[0][0] - t0 < WINDOW / 2
    assert arrived[1][0] - t0 <= WINDOW * 1.5                                # the bound holds end to end, not once per process
    assert all(f["event_type"] == "presence" for _t, f in arrived)
    last = {c["member_id"]: c for c in arrived[1][1]["changes"]}
    assert last == {"a1": {"member_id": "a1", "working": False},              # the last state of each member arrives
                    "a2": {"member_id": "a2", "working": True, "presence_status": "online"}}
    assert q_agent.empty()                                                   # presence is a screen signal: people only


@pytest.mark.anyio
async def test_a_process_skips_its_own_notice_it_already_took_the_change_in(short_window):
    from app.services.pg_pubsub import INSTANCE_ID, _dispatch_received

    org = str(uuid.uuid4())
    sent, _told, (p_here, p_told) = _presence_here()
    with p_here, p_told:
        await _dispatch_received(_notice(org, [{"member_id": "m", "working": True}], instance=INSTANCE_ID))
    assert sent == []


@pytest.mark.anyio
async def test_a_bare_notice_from_another_process_stays_a_bare_trigger(short_window):
    from app.services.pg_pubsub import _dispatch_received

    org = str(uuid.uuid4())
    sent, _told, (p_here, p_told) = _presence_here()
    with p_here, p_told:
        await _dispatch_received(_notice(org, None))
    assert sent == [(org, "presence", {})]


@pytest.mark.anyio
async def test_the_redis_notice_keeps_what_changed(monkeypatch):
    """with the Redis backplane the notice must still say what changed — the org channel's slimming (entity/version only) would turn every frame into a full refetch on every tab"""
    import json

    from app.core.config import settings
    from app.services import event_broker as eb

    published: list[str] = []

    class _Client:
        async def publish(self, channel, payload):
            published.append(payload)

    monkeypatch.setattr(settings, "redis_url", "redis://x")
    monkeypatch.setattr(eb, "_get_redis_client", lambda: _Client())
    await eb._redis_publish("org", "o1", "presence", {"changes": [{"member_id": "m", "working": True}]}, "e1")
    assert json.loads(published[0])["data"] == {"changes": [{"member_id": "m", "working": True}]}


@pytest.mark.anyio
async def test_people_here_reaches_only_this_orgs_people_with_an_open_stream():
    import asyncio

    from app.routers import events as ev

    org, other_org, person, other_person = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    q1, q2 = asyncio.Queue(), asyncio.Queue()
    ev._agent_connections[person].add(q1)
    ev._agent_connections[other_person].add(q2)
    ev._org_people_here[org].add(person)
    ev._org_people_here[other_org].add(other_person)
    try:
        ev.push_to_org_people_here(org, "presence", {})
        ev.push_to_org_people_here(str(uuid.uuid4()), "presence", {})      # an organization with nobody here: nothing
    finally:
        for m in (person, other_person):
            ev._agent_connections.pop(m, None)
        ev._org_people_here.pop(org, None)
        ev._org_people_here.pop(other_org, None)
    assert q1.qsize() == 1 and q1.get_nowait()["event_type"] == "presence"
    assert q2.empty()


@pytest.mark.anyio
async def test_a_rooms_working_frames_merge_and_the_last_one_reads_the_list_when_it_goes_out(short_window):
    import asyncio

    from app.services import presence_events

    org, conv, participant = uuid.uuid4(), uuid.uuid4(), str(uuid.uuid4())
    factory, _db = _patch_session_factory([participant])
    working = [[{"member_id": "agent-1"}]]
    with patch("app.core.database.async_session_factory", factory), \
         patch("app.services.chat_presence.list_working", new=AsyncMock(side_effect=lambda _c: working[0])), \
         patch("app.routers.events.push_to_org_members", new=AsyncMock()) as pub:
        await presence_events.emit_conversation_working(org, conv)   # agent-1 starts: out at once
        for _ in range(10):
            await presence_events.emit_conversation_working(org, conv)
        working[0] = []                                              # ...and has finished by the time the window ends
        await asyncio.sleep(WINDOW * 3)
    lists = [[w["member_id"] for w in c.args[2]["working"]] for c in pub.await_args_list]
    assert lists == [["agent-1"], []]                               # two frames; the last state («nobody») arrives
