"""story 5080 / 5083 — the per-(organisation, event key) advisory lock that serialises «using» an event with «taking it away».

A publish of the key holds it SHARED (before it reads the definition — and it may create a repeat schedule); a RESUME of a repeat schedule of the key holds it SHARED; a delete of the definition (5080) and an
unapply of its application (5083) take it EXCLUSIVE before they count what hangs on it. Shared holders do not wait for each other. It is a transaction-scoped advisory lock: let go on commit / rollback, and it
locks no row (so it cannot form a cycle with a caller that holds rows — the repeat scheduler holds a batch of due schedule rows and publishes in the same transaction).
"""
from __future__ import annotations

import uuid

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def event_definition_use_lock(db: AsyncSession, org_id: uuid.UUID, definition_key: str, *, exclusive: bool) -> None:
    """story 5080 — «never used» has to be true at the moment of the delete, not only when it was counted: a publish landing between the count and the
    delete would leave a card of a deleted definition (a bare text, no buttons). So every publish of a key takes this lock SHARED — before it reads the
    definition, held to the end of its transaction (the publishers do not wait for each other) — and a delete takes it EXCLUSIVE before it counts (it waits
    for the publishes in flight, sees their cards, and a publish that comes after finds the definition gone). Transaction-scoped: it is let go on commit/rollback."""
    fn = "pg_advisory_xact_lock" if exclusive else "pg_advisory_xact_lock_shared"
    await db.execute(text(f"SELECT {fn}(hashtextextended(:k, 0))"), {"k": f"event_definition_use:{org_id}:{definition_key}"})
