"""Two indexes for the bell's «hidden line» rule — each line asks one lookup, whatever the room's or the organization's size.

`app/routers/event_notifications.py` (`_is_hidden_notification`, read by the bell's list and by its unread count, which every open tab polls) asks two things PER LINE:
«have I written in this line's room» and «do I also have a mention line for this message». No index answered either: the first read every message of the room (a room never written in
has no row to stop at), the second re-read the member's and the organization's events. Measured on a 1.3 GB load-test database, a person watching a busy agent room with 850 unread lines:
`GET /event-notifications/unread-count` 0.55-0.69 s for an answer of 0.

- `conversation_messages (conversation_id, sender_id)` — «have I written here» is one index probe.
- `events (recipient_id, source_entity_id) WHERE event_type = 'conversation:mention'` — «is there a mention line for this message» is one probe of an index that holds only mention lines.

Not `CREATE INDEX CONCURRENTLY`: this repository's migrations cannot use it (see 0509 · 0511). Each build holds a SHARE lock — writes to the table (every message · every notification line)
wait for it: seconds, on tables of hundreds of thousands of rows (the second reads all of `events` to keep the mention rows). An operator who wants no wait at all runs these TWO statements by hand
before the deploy — the migration then finds the indexes and does nothing:

    CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_conversation_messages_conv_sender ON conversation_messages (conversation_id, sender_id);
    CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_events_mention_recipient_source ON events (recipient_id, source_entity_id) WHERE event_type = 'conversation:mention';

Downgrade drops the two indexes (no data touched).

Revision ID: 0514
Revises: 0513
Create Date: 2026-12-07
"""
import sqlalchemy as sa
from alembic import op

revision = "0514"
down_revision = "0513"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # a SHARE-lock request that has to WAIT holds back every write that arrives after it — so the migration waits at most 10 s for a lock and then fails (the deploy is run again)
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_index("ix_conversation_messages_conv_sender", "conversation_messages", ["conversation_id", "sender_id"], if_not_exists=True)
    op.create_index(
        "ix_events_mention_recipient_source", "events", ["recipient_id", "source_entity_id"],
        postgresql_where=sa.text("event_type = 'conversation:mention'"), if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_index("ix_events_mention_recipient_source", table_name="events", if_exists=True)
    op.drop_index("ix_conversation_messages_conv_sender", table_name="conversation_messages", if_exists=True)
