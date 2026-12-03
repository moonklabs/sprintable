"""story 5120 — answers a chat send asks for more than once, kept for the length of ONE send.

`send_message_core` asked the same questions several times (who the room's recipients are · which of them hold the room's project · which of the members are agents): every question is a statement, and
every statement is a round trip to the database (dev: ~1 ms each; a status change runs ~130). Inside `scope(session)` the answers are kept on the session; outside it nothing is kept — a caller that
does not open a scope (a test, a script, another route) asks the database every time, as before. Only answers that cannot change inside one send are kept (a member's type; the recipients of an id set;
which of them hold a project): the key carries every input of the question, so a different question is a different key.
"""
from __future__ import annotations

import uuid
from contextlib import contextmanager
from typing import Any, Awaitable, Callable, Iterator

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

_KEY = "_5120_send_memo"


def _info(session: AsyncSession) -> dict | None:
    """the session's own `info` dict — a stand-in session that has none (a test double) simply keeps nothing"""
    info = getattr(session, "info", None)
    return info if isinstance(info, dict) else None


@contextmanager
def scope(session: AsyncSession) -> Iterator[None]:
    """open a memo on this session for the length of the `with` (re-entrant: an inner scope shares the outer one and does not close it)"""
    info = _info(session)
    if info is None or info.get(_KEY) is not None:
        yield
        return
    info[_KEY] = {}
    try:
        yield
    finally:
        info.pop(_KEY, None)


def active(session: AsyncSession) -> bool:
    info = _info(session)
    return info is not None and info.get(_KEY) is not None


async def remember(session: AsyncSession, key: tuple, compute: Callable[[], Awaitable[Any]]) -> Any:
    """the answer kept under `key` in the open scope, else `compute()` (kept if a scope is open)"""
    info = _info(session)
    memo = info.get(_KEY) if info is not None else None
    if memo is None:
        return await compute()
    if key in memo:
        return memo[key]
    value = await compute()
    memo[key] = value
    return value


def bucket(session: AsyncSession, key: tuple) -> dict | None:
    """a dict kept under `key` in the open scope (made on first ask) — for answers that grow per member (which of these ids were already asked about). None outside a scope: the caller asks the database as before."""
    info = _info(session)
    memo = info.get(_KEY) if info is not None else None
    if memo is None:
        return None
    return memo.setdefault(key, {})


def forget(session: AsyncSession, key: tuple) -> None:
    """drop one kept answer — a send that CHANGES what it kept (a person joining the room it writes to) says so"""
    info = _info(session)
    memo = info.get(_KEY) if info is not None else None
    if memo is not None:
        memo.pop(key, None)


async def room_participants(session: AsyncSession, conversation_id: uuid.UUID) -> list[tuple[uuid.UUID, Any, uuid.UUID]]:
    """`[(member id, muted_at, the room's org id)]` — EVERY participant row of the room, read once for the length of a send. A send asked for the same rows four times (the router · the pre-check · the dispatch · the
    notification), each in its own shape; the rows are the same and nothing in a send changes them after the sender has joined (`forget_room_participants` is called right there)."""
    from app.models.conversation import Conversation, ConversationParticipant

    async def _compute() -> list[tuple[uuid.UUID, Any, uuid.UUID]]:
        rows = (await session.execute(
            select(ConversationParticipant.member_id, ConversationParticipant.muted_at, Conversation.org_id)
            .join(Conversation, Conversation.id == ConversationParticipant.conversation_id)
            .where(ConversationParticipant.conversation_id == conversation_id)
        )).all()
        return [(r[0], r[1], r[2]) for r in rows]

    return list(await remember(session, ("room_participants", conversation_id), _compute))


def forget_room_participants(session: AsyncSession, conversation_id: uuid.UUID) -> None:
    forget(session, ("room_participants", conversation_id))


async def member_kinds(session: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, tuple[str, str | None]]:
    """`{member id: (type, runtime_type)}` for the ids that exist (the `team_members` projection, one row's worth per id) — inside a scope only the ids not yet asked about are read; one statement serves both questions
    («is it an agent?» · «is it the server's publisher?»)"""
    from app.models.team import TeamMember

    ids = set(ids)
    if not ids:
        return {}
    info = _info(session)
    memo = info.get(_KEY) if info is not None else None
    if memo is None:
        rows = (await session.execute(select(TeamMember.id, TeamMember.type, TeamMember.runtime_type).where(TeamMember.id.in_(ids)))).all()
        return {r[0]: (r[1], r[2]) for r in rows}
    known: dict[uuid.UUID, tuple[str, str | None] | None] = memo.setdefault(("member_kinds",), {})
    missing = ids - known.keys()
    if missing:
        rows = (await session.execute(select(TeamMember.id, TeamMember.type, TeamMember.runtime_type).where(TeamMember.id.in_(missing)))).all()
        found = {r[0]: (r[1], r[2]) for r in rows}
        for mid in missing:
            known[mid] = found.get(mid)  # an id that is no member is remembered as «none» — asked once
    return {mid: k for mid in ids if (k := known.get(mid)) is not None}


async def member_types(session: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    """`{member id: type}` — the types of `member_kinds`"""
    return {mid: kind[0] for mid, kind in (await member_kinds(session, ids)).items()}
