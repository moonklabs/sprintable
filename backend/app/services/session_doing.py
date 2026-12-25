"""story 5245 (PO 12-25) — the room's «who is working» list, read against the computer's own session.

Two things, both for an agent a desktop host runs (`host_run`), both display only:

1. FOLLOW: the line of such an agent follows what its computer says, not the delivery. The server turns «working» on when a message is handed to the agent (`chat_presence.set_working`) and
   off when the agent answers or after the time limit — so an agent that finished its turn without a reply, or never started, stood «typing» for minutes. Here a line stays while the agent's
   live session of a computer that is heard says a turn is going (`TURN_ACTIVE_STATES`), or while the line was set AFTER that session's last report (a message the app has not picked up yet — the
   line a delivery just made); a line set before the session said «idle» · «error» · … is the turn that ended and goes. No live session of a heard computer (a bare agent that reads over MCP
   · a computer gone silent · an older row without the server's stamp) → the line stays exactly as before.
2. DOING: while the session works (or asks for an answer), the line carries `doing` — the closed word the app chose — ONLY in the rooms whose message started the turn (`doing_rooms`, kept by
   the server only for rooms the agent takes part in). Another room's line of the same agent carries none. Nothing but one word of the closed list leaves this function.

A failed read answers with the list as it was (the lines are never lost to it).
"""
from __future__ import annotations

import logging
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.desktop_relay import SESSION_DOING_WORDS, DesktopSession

logger = logging.getLogger(__name__)

# the states in which the agent is at work or asks for an answer — only there the word is shown (mirrors `desktop_relay.DOING_STATES` / `TURN_ACTIVE_STATES`; kept here by value so this read module
# does not import the write path — a test holds the two together)
_DOING_STATES = ("working", "waiting_input")
_TURN_ACTIVE_STATES = ("starting", "working", "waiting_permission", "waiting_input", "waiting_system")


def _turn_going(s: DesktopSession) -> bool:
    return s.state in _TURN_ACTIVE_STATES


def _set_after_report(line: dict, s: DesktopSession) -> bool:
    """The line was (re)set at or after this session's last report: a message handed over since — the app has not picked it up yet. Unknown on either side → True (the line stays)."""
    set_at = line.get("updated_at")
    if s.state_received_at is None or not isinstance(set_at, (int, float)):
        return True
    return float(set_at) >= s.state_received_at.timestamp()


async def apply(db: AsyncSession, items: list[dict], conversation_id: Any, host_agents: set[str]) -> list[dict]:
    """`items`: the room's working lines (`member_id`, `state`, `updated_at` …) already carrying `host_run`; `host_agents`: the member ids among them a desktop host runs."""
    if not items or not host_agents:
        return items
    from app.services.agent_permissions import _reachable  # the one «is this computer heard» rule

    try:
        agent_ids = [uuid.UUID(a) for a in sorted(host_agents)]
        rows = (await db.execute(
            select(DesktopSession).where(
                DesktopSession.agent_member_id.in_(agent_ids), DesktopSession.state != "stopped", DesktopSession.ended_at.is_(None),
            )
        )).scalars().all()
        if not rows:
            return items
        heard = await _reachable(db, {r.setup_id for r in rows}, datetime.now(timezone.utc))
        sessions: dict[str, list[DesktopSession]] = defaultdict(list)
        for r in rows:
            if r.setup_id in heard:
                sessions[str(r.agent_member_id)].append(r)
        room = str(conversation_id) if conversation_id is not None else None
        out: list[dict] = []
        for line in items:
            mine = sessions.get(str(line.get("member_id")))
            if not mine:
                out.append(line)  # no live session of a heard computer: the delivery basis, as before
                continue
            if not any(_turn_going(s) or _set_after_report(line, s) for s in mine):
                continue  # the turn that made this line has ended (the session said so after the line was set)
            word = next(
                (s.doing_word for s in sorted(mine, key=lambda x: x.state_at, reverse=True)
                 if s.state in _DOING_STATES and s.doing_word in SESSION_DOING_WORDS and room is not None and room in (s.doing_rooms or [])),
                None,
            )
            out.append({**line, "doing": word} if word is not None else line)
        return out
    except Exception:
        logger.warning("working lines read against the session failed — answered as they were", exc_info=True)
        return items
