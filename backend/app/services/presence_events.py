"""R2(da9d1781): 실시간 presence/working SSE 이벤트 발행 — 폴링 대체.

기존 event-stream 위에 이벤트 타입만 추가:
- `conversation.working` — 채팅 typing 인디케이터(FE 1.5s 폴링 `/conversations/{id}/working` 대체)
- `presence` — 팀 presence 변경 트리거(FE 3s 폴링 `/team-presence` 대체)

story #2139/#2132(2026-07-23) 근본수정: 예전엔 `events.publish_event()`(org-level `_subscribers`
fanout)만 호출했는데, 그 레지스트리는 아무도 구독하지 않는 영구 죽은 코드였다(`_subscribers.add()`
호출처 저장소 전체 0곳 — 계측 건강 확認 후 양성대조(story.assignee_changed 14~30ms 도달)와
대조해 240초간 0건 확認, 관측 실패 아니라 진짜 죽은 경로). 지금은 `events.push_to_org_members()`
(`_push_to_agent()` 개별 push로 귀결 — 실제 배달 경로, cross-instance 포함)로 교체됐다.

best-effort: 발행 실패가 caller(메시지 dispatch·reply·SSE 연결 lifecycle)를 절대 깨지 않는다(try/except).
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger(__name__)

# at most one frame per key (an organization's presence · a room's working list) per this many seconds; a change waits at most this long
SCENT_WINDOW_SEC: float = 1.0


class _Coalesced:
    """One key's frames, at most one per `SCENT_WINDOW_SEC`: the first change after a quiet window goes out at once (inline — the caller
    waits on it, as before); later changes inside the window are merged and go out when the window ends — never later than the window,
    and the last state always goes out (nothing is dropped, only merged).
    Why: one agent message set and cleared «working», and each of those sent a presence frame to EVERY member of the organization and a
    working frame to every member of the room. With 20 agents + 100 people that was 76 % of all frames the tabs got, and the stream
    generators plus the event loop's own work on them were a third of the server's CPU (docs/agent-activity-ui-slowdown-2026-12.md)."""

    def __init__(self, publish: Callable[[str, Any], Awaitable[None]], merge: Callable[[Any, Any], Any], clock: Callable[[], float] = time.monotonic) -> None:
        self._publish, self._merge, self._clock = publish, merge, clock
        self._loop: asyncio.AbstractEventLoop | None = None
        self._last: dict[str, float] = {}
        self._pending: dict[str, Any] = {}
        self._timers: dict[str, asyncio.Task] = {}

    async def offer(self, key: str, item: Any) -> None:
        loop = asyncio.get_running_loop()
        if loop is not self._loop:   # a new event loop (a test's): nothing of the old one carries over
            self._loop, self._last, self._pending, self._timers = loop, {}, {}, {}
        now = self._clock()
        if key not in self._timers and now - self._last.get(key, -1e9) >= SCENT_WINDOW_SEC:
            self._last[key] = now
            await self._publish(key, self._merge(None, item))
            return
        self._pending[key] = self._merge(self._pending.get(key), item)
        if key not in self._timers:
            self._timers[key] = loop.create_task(self._flush_later(key, self._last.get(key, now) + SCENT_WINDOW_SEC - now))

    async def _flush_later(self, key: str, delay: float) -> None:
        try:
            await asyncio.sleep(max(0.0, delay))
        finally:
            self._timers.pop(key, None)
            item = self._pending.pop(key, None)
        self._last[key] = self._clock()
        await self._publish(key, item)


def _merge_working(_old: Any, item: Any) -> Any:
    return item   # the working list is read when the frame goes out — only «which room» needs keeping


def _merge_presence(old: dict | None, changes: list[dict] | None) -> dict:
    """member_id → that member's merged change (later fields win); `None` key = a bare trigger came (tabs refetch the whole list)."""
    out = dict(old or {})
    if not changes:
        out[None] = True
    for c in changes or []:
        mid = str(c.get("member_id"))
        out[mid] = {**out.get(mid, {}), **c}
    return out


async def emit_conversation_working(org_id, conversation_id) -> None:
    """해당 conversation의 working member 목록 push — 방마다 `SCENT_WINDOW_SEC`에 한 번(`_Coalesced`). 보낼 때의 목록을 읽어 보낸다."""
    await _WORKING.offer(f"{org_id}|{conversation_id}", (org_id, conversation_id))


async def _publish_conversation_working(_key: str, item: tuple) -> None:
    await _send_conversation_working(*item)


async def _send_conversation_working(org_id, conversation_id) -> None:
    """해당 conversation의 현재 working member 목록을 push(채팅 typing). FE가 폴링 없이 이벤트로 갱신.

    수신자 스코프(#2139 §3, 오르테가 확定): **참가자만** — payload가 conversation 단위라
    org 전체로 보내면 참가자가 아닌 사람에게도 새는 것이라 conversation.working과
    presence(org 전체)는 서로 다른 스코프를 각각 지켜야 한다.

    #2120: chat_presence.list_working이 async(Redis 공유)로 전환돼 이 함수도 async — 호출부는 await.
    """
    try:
        from app.routers.events import push_to_org_members
        from app.services import chat_presence

        from app.core.database import async_session_factory

        # story 5046 (codex): the list comes from Redis — read it BEFORE a database connection is taken (no connection held across presence I/O)
        working_now = await chat_presence.list_working(str(conversation_id))
        async with async_session_factory() as session:
            # story #4500: this org's conversation (its id can come from Redis) · this org's members only
            import uuid

            from app.services.agent_push_reach import with_host_run
            from app.services.member_resolver import conversation_member_ids_in_org

            participant_ids = {str(m) for m in await conversation_member_ids_in_org(
                session, uuid.UUID(str(conversation_id)), uuid.UUID(str(org_id)),
            )}
            # story 5046 (C13): the list carries `host_run` per agent (the same answer GET /working gives) — the web draws its choice from the value it is handed
            working = await with_host_run(session, working_now)

        await push_to_org_members(
            str(org_id),
            "conversation.working",
            {
                "conversation_id": str(conversation_id),
                "working": working,
            },
            member_ids=participant_ids,
        )
    except Exception:
        logger.warning("emit conversation.working failed conv=%s", conversation_id, exc_info=True)


async def emit_presence(org_id, changes: list[dict] | None = None) -> None:
    """A presence change: told ONCE to every other process (one org-wide notice, `_announce_presence`), and handed to this process's own
    window (`receive_presence`). Merging happens only where the frames go out — per process, per organization, at most one frame per
    `SCENT_WINDOW_SEC` to each of its people — so a change waits at most one window end to end, whichever process made it.
    Why not merge before telling the others: each process merged on its own, so with the API workers and the stream process apart an
    organization got up to one frame per window FROM EACH (three a second with two API workers), and each of those frames was one
    NOTIFY per person (100 people with 20 agents each in one organization: 97,607 frames in 6 minutes —
    docs/scale-test-100-people-2000-agents-log.md)."""
    org = str(org_id)
    _announce_presence(org, changes)
    await receive_presence(org, changes)


async def receive_presence(org_id: str, changes: list[dict] | None) -> None:
    """This process's window for the organization's presence — fed by a change made here (`emit_presence`) and by the notice another process
    sent (`pg_pubsub._dispatch_received` · `event_broker.redis_consume_loop`, target «org»)."""
    await _PRESENCE.offer(org_id, changes)


def _announce_presence(org_id: str, changes: list[dict] | None) -> None:
    """One notice for the whole organization (target «org»), not one per person: the processes that hear it hand it on to their own
    streams. The sender's own process skips it (`instance_id`) — it already took the change in. Best-effort, not awaited: the caller
    (a message, a stream opening) does not wait on the database for a screen signal."""
    try:
        from app.services.event_broker import event_broker
        from app.services.pg_pubsub import fire_and_forget

        fire_and_forget(event_broker.publish("org", org_id, "presence", {"changes": changes} if changes else {}))
    except Exception:
        logger.warning("announce presence failed org=%s", org_id, exc_info=True)


async def _publish_presence(org_id: str, merged: dict) -> None:
    bare = merged.pop(None, False)
    _send_presence(org_id, None if bare else list(merged.values()))


def _send_presence(org_id: str, changes: list[dict] | None = None) -> None:
    """팀 presence(online/idle/working) 변경 트리거 — 무엇이 바뀌었는지(`changes`)를 싣는다.

    수신자 스코프(#2139 §3, 오르테가 확定): **org 전체** — 호출부(agent_gateway.py 커넥트/
    디스커넥트, conversations.py working 변경) 전부 project_id를 애초에 안 들고 있다(에이전트는
    multi-project를 걸치고 DM 대화는 project 자체가 없음 — 데이터가 원래 org 단위). 좁히려면
    호출부의 project_id 조달이 선행돼야 하므로 이 스토리(버그수정) 스코프 밖 — 별도 스토리.

    `changes` — `[{"member_id", "presence_status"?, "working"?}]`: the org-wide facts the caller just changed, so a tab patches its snapshot in place
    instead of asking `/team-presence` for the whole list again. The frame was a bare trigger once; every tab of the organization answered it with a
    full refetch, so the cost was frames × tabs × the list (20 agents + 100 people on one server: 51 of the people's 63 requests/s, the backend's CPU
    gone to it — docs/agent-activity-ui-slowdown-2026-12.md). Only org-wide facts ride here: `active_story` is filtered by the caller's projects
    (#4350) and stays on `/team-presence`. Without `changes` (a caller that cannot say what changed) the frame is the old trigger and tabs refetch.

    Recipients: the organization's people whose stream is open in THIS process (`events.push_to_org_people_here`) — every process
    sends its own people the frame; none of them sends a NOTIFY per person any more (the notice went out once, `_announce_presence`).
    No replay record either: a tab asks `/team-presence` again whenever its stream reconnects (web `use-team-presence.ts`), so a
    presence frame missed in the gap is not lost (docs/scale-test-100-people-2000-agents-log.md).
    """
    try:
        from app.routers.events import push_to_org_people_here

        push_to_org_people_here(org_id, "presence", {"changes": changes} if changes else {})
    except Exception:
        logger.warning("emit presence failed org=%s", org_id, exc_info=True)


_WORKING = _Coalesced(_publish_conversation_working, _merge_working)
_PRESENCE = _Coalesced(_publish_presence, _merge_presence)
