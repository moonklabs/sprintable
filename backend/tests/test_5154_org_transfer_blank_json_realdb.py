"""story 5154 list item 8 — what the code does with a configuration column after the move has made its strings null.

The tool keeps a string only under a key the code reads; every other string comes out as JSON null (scrub.py). Two columns of the 30 read in `docs` were judged to work with it, and this file
shows the behaviour on a real database rather than by reading: a stored notification whose `event.message_id` is null is still found, and scrubbed, when its message is deleted."""
from __future__ import annotations

import datetime as dt
import os
import uuid

import pytest

from tests.test_5154_org_export_realdb import _async_url, _seed_org

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def test_a_notification_moved_with_a_null_message_id_is_still_scrubbed_when_its_message_is_deleted():
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.core.database import Base
    from app.models.notification import Notification
    from app.services.deleted_message_scrub import scrub_stored_copies_of_deleted_message
    from app.services.text_preview import NOTIFICATION_BODY_PREVIEW_MAX, plain_text_preview

    T = Base.metadata.tables
    engine = create_async_engine(_async_url())
    try:
        words = f"the words of a message that gets deleted {uuid.uuid4().hex[:8]}"
        preview = plain_text_preview(words, NOTIFICATION_BODY_PREVIEW_MAX)
        sent_at = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
        msg, other_msg = uuid.uuid4(), uuid.uuid4()
        async with engine.begin() as conn:
            seeded = await _seed_org(conn, "scrub")
            org, conv, user = seeded["org"], seeded["conv"], seeded["user"]
            ids = {k: uuid.uuid4() for k in ("by_id", "moved", "other_message", "unrelated_words")}

            async def note(key: str, *, body: str, event: dict | None) -> None:
                await conn.execute(T["notifications"].insert().values(
                    id=ids[key], org_id=org, user_id=user, type="conversation.message", title="a title", body=body,
                    reference_type="conversation", reference_id=conv, event=event, created_at=sent_at,
                ))

            # (1) a row made on the server where the message was sent: it names its message
            await note("by_id", body=preview, event={"sender_name": "Ann", "message_id": str(msg)})
            # (2) the same row after a move: the key is still there, its string is null (the card of a message keeps no other string)
            await note("moved", body=preview, event={"sender_name": None, "message_id": None})
            # (3) a row that names ANOTHER message: never touched, even though it sits in the same room and window
            await note("other_message", body="something else entirely", event={"sender_name": "Ann", "message_id": str(other_msg)})
            # (4) a moved row whose words are not the deleted message's: not touched
            await note("unrelated_words", body="a different line", event={"sender_name": None, "message_id": None})

        async with AsyncSession(engine) as session:
            async with session.begin():
                counts = await scrub_stored_copies_of_deleted_message(
                    session, org_id=org, message_id=msg, conversation_id=conv, created_at=sent_at, old_content=words, summary_without_words="Ann",
                )
        assert counts["notifications"] == 2, counts

        async with AsyncSession(engine) as session:
            rows = {r.id: r for r in (await session.execute(select(Notification).where(Notification.id.in_(list(ids.values()))))).scalars()}
        assert rows[ids["by_id"]].body is None
        assert rows[ids["moved"]].body is None, "a moved notification (event.message_id null) kept the words of a deleted message"
        assert rows[ids["other_message"]].body == "something else entirely"
        assert rows[ids["unrelated_words"]].body == "a different line"
    finally:
        await engine.dispose()
