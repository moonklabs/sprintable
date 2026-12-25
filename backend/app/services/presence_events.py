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

import functools
import logging
from typing import Any

from app.core.bounded_gate import LoopGate

logger = logging.getLogger(__name__)

# story 5226: the announcements made after a message's commit, ONE at a time (each takes a place of the request pool for a moment; in order, so the last one out carries the latest state)
_announce_gate = LoopGate(lambda: 1, name="presence_announce")
# the rooms whose announcement is still waiting for its turn: one that has not read the state yet will carry everything that happened before it reads — a second one would say the same
_announce_waiting: set[tuple[str, str]] = set()


def announce_working_after_commit(db: Any, org_id: Any, conversation_id: Any) -> None:
    """story 5226 — «who is typing» of this room and the org's presence, told once the transaction `db` is in has been COMMITTED (rolled back → nothing is told).

    Never call `emit_conversation_working` / `emit_presence` inside a request's transaction: each opens its own session, a second connection of the same pool, while the request holds
    its first one. Four messages at the same moment on a pool of four waited for each other for 30 seconds and the whole server with them.
    Best effort like the announcement itself: failing to schedule it is a log line, never a failed message."""
    from app.services.after_commit import schedule_after_commit

    try:
        schedule_after_commit(db, [functools.partial(_announce_working, str(org_id), str(conversation_id))])
    except Exception:
        logger.warning("announcement after the commit could not be scheduled conv=%s", conversation_id, exc_info=True)


async def _announce_working(org_id: str, conversation_id: str) -> None:
    key = (org_id, conversation_id)
    if key in _announce_waiting:
        return
    _announce_waiting.add(key)
    try:
        async with _announce_gate.slot():
            _announce_waiting.discard(key)  # from here on the state is being read: a later change needs an announcement of its own
            await emit_conversation_working(org_id, conversation_id)
            await emit_presence(org_id)
    finally:
        _announce_waiting.discard(key)


async def emit_conversation_working(org_id, conversation_id) -> None:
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
            working = await with_host_run(session, working_now, conversation_id)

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


async def emit_presence(org_id) -> None:
    """팀 presence(online/idle/working) 변경 트리거. FE가 /team-presence를 1회 refetch(폴링 대체).

    수신자 스코프(#2139 §3, 오르테가 확定): **org 전체** — 호출부(agent_gateway.py 커넥트/
    디스커넥트, conversations.py working 변경) 전부 project_id를 애초에 안 들고 있다(에이전트는
    multi-project를 걸치고 DM 대화는 project 자체가 없음 — 데이터가 원래 org 단위). 좁히려면
    호출부의 project_id 조달이 선행돼야 하므로 이 스토리(버그수정) 스코프 밖 — 별도 스토리.

    경량 트리거(스냅샷 미포함) — presence 집계는 DB 조회라 sync 발행점에서 산출하지 않고 FE refetch에 위임.
    """
    try:
        from app.routers.events import push_to_org_members

        await push_to_org_members(str(org_id), "presence", {})
    except Exception:
        logger.warning("emit presence failed org=%s", org_id, exc_info=True)
