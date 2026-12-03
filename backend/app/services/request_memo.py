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
