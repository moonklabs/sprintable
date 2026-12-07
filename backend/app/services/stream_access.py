"""story #4565 (Qadir lens ① · PO 02:31Z) — one recheck for every long-lived connection an agent key opens.

A key is checked when a connection opens. A key revoked afterwards — a desktop setup disconnected (#4434), or an existing agent
moved to another computer by a setup exchange (#4565: its old keys are revoked in that exchange) — must also end connections
that are already open, or the old launcher keeps talking and listening as that agent. `/agent/stream` had this since #4434;
this module is that same check for `/events/stream`, the A2A streaming reply and the `/ws/chat` socket.

None = still allowed; otherwise the reason (`key_revoked` · `agent_inactive` / `member_inactive`). Fails closed on a key id that is not a UUID
(a future auth path that carries no id must not slip through quietly). A DB error or timeout skips one check (a log line) —
the recheck must not become a new way to drop connections while the DB is unwell; any other error propagates."""
from __future__ import annotations

import asyncio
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
    organization delete and an account deletion all end the seat). Asked through `_SEAT_READS`: the asks of the same few milliseconds share one read."""
    return await _SEAT_READS.ask(user_id, org_id)


async def _read_seats_db(pairs: set[tuple[uuid.UUID, uuid.UUID]]) -> dict[tuple[uuid.UUID, uuid.UUID], str | None]:
    """the seats of many (person, organization) pairs on ONE connection: one `org_members` read per organization for all its people; a person not found there is asked the whole
    `_verify_org_membership` (its other shapes) on its own — the judgement stays that one function's."""
    from collections import defaultdict

    from fastapi import HTTPException

    from app.dependencies.auth import _verify_org_membership
    from app.models.project import OrgMember

    by_org: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    for user_uuid, org_uuid in pairs:
        by_org[org_uuid].add(user_uuid)
    out: dict[tuple[uuid.UUID, uuid.UUID], str | None] = {}
    async with async_session_factory() as db:
        for org_uuid, users in by_org.items():
            seated = set((await db.execute(
                select(OrgMember.user_id).where(OrgMember.org_id == org_uuid, OrgMember.user_id.in_(users), OrgMember.deleted_at.is_(None))
            )).scalars().all())
            for user_uuid in users:
                if user_uuid in seated:
                    out[(user_uuid, org_uuid)] = None
                    continue
                try:
                    await _verify_org_membership(str(user_uuid), org_uuid, db, None)
                    out[(user_uuid, org_uuid)] = None
                except HTTPException as e:
                    if e.status_code != 403:
                        raise
                    out[(user_uuid, org_uuid)] = "seat_ended"
    return out


class _SeatReads:
    """The seat asks of every open connection of this process, read together: an ask waits `WINDOW` for others, then ONE read answers them all. A message reaches every tab of the
    organization at once, and each tab's stream asks before it sends — with 100 tabs that was 100 sessions at the same moment, more than the request pool (30), so every request of
    the server queued behind them (docs/agent-activity-ui-slowdown-2026-12.md). Each ask is still answered by a read made AFTER it was asked. The read runs in a task of its own, so a
    connection that ends while waiting cancels only its own wait, never the read the others wait on."""

    WINDOW = 0.005

    def __init__(self) -> None:
        self._waiting: dict[tuple[uuid.UUID, uuid.UUID], list[asyncio.Future]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._flushing: asyncio.Task | None = None

    async def ask(self, user_id: uuid.UUID, org_id: uuid.UUID) -> str | None:
        loop = asyncio.get_running_loop()
        if loop is not self._loop:   # a new event loop (a test's): nothing of the old one carries over
            self._waiting, self._loop, self._flushing = {}, loop, None
        fut = loop.create_future()
        self._waiting.setdefault((user_id, org_id), []).append(fut)
        if self._flushing is None:
            self._flushing = loop.create_task(self._flush())
        return await fut

    async def _flush(self) -> None:
        await asyncio.sleep(self.WINDOW)
        batch, self._waiting, self._flushing = self._waiting, {}, None
        try:
            verdicts = await _read_seats_db(set(batch))
        except asyncio.CancelledError:
            for futs in batch.values():
                for f in futs:
                    f.cancel()
            raise
        except Exception as e:  # every waiter gets the read's own error (person_seat_revoked skips a DB error or timeout, lets any other propagate)
            for futs in batch.values():
                for f in futs:
                    if not f.done():
                        f.set_exception(e)
            return
        for key, futs in batch.items():
            for f in futs:
                if not f.done():
                    f.set_result(verdicts[key])


_SEAT_READS = _SeatReads()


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


# how long one connection keeps a «still seated» answer before it asks again: a removal reaches an open connection within this (one indexed read per second per connection at most)
SEAT_REUSE_SEC: float = 1.0


class SeatRecheck:
    """`AccessRecheck`'s counterpart for a connection a PERSON opened (a JWT session, no key to revoke): the same `due(age)` interface, so the three places that hold a long-lived
    connection ask both kinds the same way. Unlike a key's recheck it does not wait for `age` to pass: a connection that sends content to a person asks before every send and on
    every heartbeat / timer tick — but a «still seated» answer is kept for `reuse_sec` (SEAT_REUSE_SEC, 1 s): a removal is followed by at most one second of events, not by none.
    Why: one message reaches every tab of the organization as several frames within milliseconds, each asking — with 100 people's tabs open that was a burst of ~400 seat reads
    per message, contending with the send itself for the pool and the event loop (docs/agent-activity-ui-slowdown-2026-12.md). One indexed `org_members` read per ask."""

    def __init__(self, user_id: object, org_id: object, *, db_check=None, reuse_sec: float = SEAT_REUSE_SEC, clock=time.monotonic) -> None:
        self.user_id = user_id
        self.org_id = org_id
        self._db_check = db_check
        self._reuse_sec = reuse_sec
        self._clock = clock
        self._seated_at: float | None = None

    async def due(self, age: float) -> str | None:   # `age` is ignored: a person's seat is asked every time a kept answer is older than `reuse_sec`
        now = self._clock()
        if self._seated_at is not None and now - self._seated_at < self._reuse_sec:
            return None
        verdict = await person_seat_revoked(self.user_id, self.org_id, db_check=self._db_check)
        self._seated_at = now if verdict is None else None
        return verdict

