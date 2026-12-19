"""story #4565 (Qadir lens ① · PO 02:31Z) — one recheck for every long-lived connection an agent key opens.

A key is checked when a connection opens. A key revoked afterwards — a desktop setup disconnected (#4434), or an existing agent
moved to another computer by a setup exchange (#4565: its old keys are revoked in that exchange) — must also end connections
that are already open, or the old launcher keeps talking and listening as that agent. `/agent/stream` had this since #4434;
this module is that same check for `/events/stream`, the A2A streaming reply and the `/ws/chat` socket.

None = still allowed; otherwise the reason (`key_revoked` · `agent_inactive` / `member_inactive`). Fails closed on a key id that is not a UUID
(a future auth path that carries no id must not slip through quietly). A DB error or timeout skips one check (a log line) —
the recheck must not become a new way to drop connections while the DB is unwell; any other error propagates."""
from __future__ import annotations

import logging
import time
import uuid
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.core.database import async_session_factory

logger = logging.getLogger(__name__)

# how old the last check may be before a connection hands out more content (the same 5 s as /agent/stream's batches)
RECHECK_BEFORE_SEND_SEC: float = 5.0


async def key_access_revoked_db(key_uuid: uuid.UUID, member_id: uuid.UUID | None, *, agent_only: bool = True) -> str | None:
    """`member_id` None: the key alone (a caller whose member is not at hand — the key's own revocation is what moves)."""
    from app.models.api_key import ApiKey
    from app.models.team import TeamMember

    async with async_session_factory() as db:
        key = (await db.execute(select(ApiKey.revoked_at, ApiKey.expires_at).where(ApiKey.id == key_uuid))).first()
        if key is None or key.revoked_at is not None or (key.expires_at is not None and key.expires_at <= datetime.now(timezone.utc)):
            return "key_revoked"
        if member_id is None:
            return None
        q = select(TeamMember.id).where(TeamMember.id == member_id, TeamMember.is_active.is_(True))
        if agent_only:
            q = q.where(TeamMember.type == "agent")
        if (await db.execute(q.limit(1))).scalar_one_or_none() is None:
            return "agent_inactive" if agent_only else "member_inactive"
    return None


async def key_access_revoked(api_key_id: object, member_id: uuid.UUID | None, *, agent_only: bool = True, db_check=None) -> str | None:
    try:
        key_uuid = uuid.UUID(str(api_key_id))
    except (TypeError, ValueError):
        return "key_revoked"
    try:
        return await (db_check or key_access_revoked_db)(key_uuid, member_id, agent_only=agent_only)
    except (SQLAlchemyError, TimeoutError):
        logger.warning("stream access recheck failed member_id=%s — skipped this time", member_id, exc_info=True)
        return None


class AccessRecheck:
    """The recheck of one connection: `due(age)` checks when the last check is at least `age` seconds old (None = allowed
    or not due). The connect check counts as the first one."""

    def __init__(self, api_key_id: object, member_id: uuid.UUID | None, *, agent_only: bool = True) -> None:
        self.api_key_id = api_key_id
        self.member_id = member_id
        self.agent_only = agent_only
        self.last = time.monotonic()

    async def due(self, age: float) -> str | None:
        if time.monotonic() - self.last < age:
            return None
        self.last = time.monotonic()
        return await key_access_revoked(self.api_key_id, self.member_id, agent_only=self.agent_only)


async def person_seat_revoked_db(user_id: uuid.UUID, org_id: uuid.UUID) -> str | None:
    """story #4774 — the recheck of a PERSON's open connection: the same judgement the request authentication makes (4772, `_verify_org_membership`: a live `org_members` seat,
    or the old active-`TeamMember` shape) asked again for a connection that was opened while the person had the seat. None = still seated; `seat_ended` otherwise (a removal, an
    organization delete and an account deletion all end the seat)."""
    from fastapi import HTTPException

    from app.dependencies.auth import _verify_org_membership

    async with async_session_factory() as db:
        try:
            await _verify_org_membership(str(user_id), org_id, db, None)
        except HTTPException as e:
            if e.status_code == 403:
                return "seat_ended"
            raise
    return None


async def person_seat_revoked(user_id: object, org_id: object, *, db_check=None) -> str | None:
    try:
        user_uuid, org_uuid = uuid.UUID(str(user_id)), uuid.UUID(str(org_id))
    except (TypeError, ValueError):
        return "seat_ended"   # fails closed on an id that is not a UUID (as a key id does)
    try:
        return await (db_check or person_seat_revoked_db)(user_uuid, org_uuid)
    except (SQLAlchemyError, TimeoutError):
        logger.warning("stream seat recheck failed user_id=%s — skipped this time", user_id, exc_info=True)
        return None


class SeatRecheck:
    """`AccessRecheck`'s counterpart for a connection a PERSON opened (a JWT session, no key to revoke): the same `due(age)` interface, so the three places that hold a long-lived
    connection ask both kinds the same way. Unlike a key's recheck it does not wait for `age` to pass: a connection that sends content to a person asks before EVERY send (a removal
    must not be followed by one more event), and on every heartbeat / timer tick; one indexed `org_members` read each — cost is in the story's table. The connect check counts as
    the first one (the request authentication of the route just made it)."""

    def __init__(self, user_id: object, org_id: object, *, db_check=None) -> None:
        self.user_id = user_id
        self.org_id = org_id
        self._db_check = db_check

    async def due(self, age: float) -> str | None:   # `age` is ignored: a person's seat is asked every time
        return await person_seat_revoked(self.user_id, self.org_id, db_check=self._db_check)


async def gateway_line_ended_db(auth: object) -> str | None:
    """story 5216 (S5) — the recheck of a GATEWAY session's open stream: the line the stream began with, read again from the database (`gateway_session.recheck` — the binding still confirmed at the same generation, the seat, the
    account, the project, the organization; the same current-row reads as any request). None = still the same line; otherwise the word of the refusal (`gateway_session_ended` · `scope_forbidden`)."""
    from app.services import gateway_session as gs

    async with async_session_factory() as db:
        try:
            await gs.recheck(db, auth)
        except gs.GatewaySessionRefused as r:
            return r.word
    return None


# what a gateway stream's recheck answers when it could NOT read the line (database error / timeout): not a word of the line, but «close». «Ended within 5 s of a revoke» is this
# stream's promise, and a check that keeps failing would keep a revoked line open; a person's seat / key recheck skips one failed check (`SeatRecheck`) — a gateway stream does not.
GATEWAY_RECHECK_FAILED = "gateway_recheck_failed"


async def gateway_line_ended(auth: object, *, db_check=None) -> str | None:
    try:
        return await (db_check or gateway_line_ended_db)(auth)
    except (SQLAlchemyError, TimeoutError):
        logger.warning("stream gateway recheck failed binding_id=%s — closing the stream", getattr(auth, "binding_id", None), exc_info=True)
        return GATEWAY_RECHECK_FAILED


# how long a gateway stream may go without reading its line again (design §4.4④ · AC5: «at most 5 seconds»); the stream waits at most this long for its next event, so a quiet stream asks too
GATEWAY_RECHECK_MAX_SEC: float = 5.0


class GatewayRecheck:
    """`SeatRecheck`'s counterpart for a stream a GATEWAY session opened: the same `due(age)` interface. It asks the database EVERY time the stream asks — before each batch of events and before every single live send
    (a person's seat is asked the same way), and on each timer tick of a quiet stream (`GATEWAY_RECHECK_MAX_SEC`). The open of the stream (the request authentication) counts as the first read."""

    def __init__(self, auth: object, *, db_check=None) -> None:
        self.auth = auth
        self._db_check = db_check

    async def due(self, age: float) -> str | None:   # `age` is ignored, as a person's seat's is: the line is asked every time
        return await gateway_line_ended(self.auth, db_check=self._db_check)
