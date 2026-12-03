"""[SID:5120] `conversation_messages (conversation_id, created_at DESC)` — the send path's «last N senders of the room» read touches N rows, not the whole room.

`app/services/chain_depth.py` (`compute_agent_chain_depth`, called by `send_message_core` for every agent / system-publisher send) asks
`SELECT sender_id FROM conversation_messages WHERE conversation_id = :room ORDER BY created_at DESC LIMIT 51`. The only index that answers `conversation_id` was
`ix_conversation_messages_conversation_id`, so on a server where rooms are interleaved in time the planner read EVERY message of the room (a bitmap heap scan) and sorted
them to keep 51: dev's biggest room (21 815 messages) — 11 461 heap blocks · 159 ms per read, measured with EXPLAIN (ANALYZE, BUFFERS). The server's own event rooms get one message per
status change, so the read grows with every change (prod 12-03: an agent changing story statuses many times a minute; the read is ~9 s in the log's slowest cases). With this
index the read is an ordered index scan that stops at 51 rows whatever the room's size.

Not `CREATE INDEX CONCURRENTLY`: this repository's migrations cannot use it (env.py runs without transaction_per_migration and `autocommit_block()` is refused by the CI guard — see 0509).
A plain `create_index(..., if_not_exists=True)` (`CREATE INDEX IF NOT EXISTS`) builds under a SHARE lock (writes to `conversation_messages` wait for the build: seconds, on a table of hundreds of thousands of rows). An
operator who wants no wait at all runs this ONE statement by hand before the deploy — the migration then finds the index and does nothing:

    CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_conversation_messages_conv_created ON conversation_messages (conversation_id, created_at DESC);

Downgrade drops the index (no data touched).

Revision ID: 0511
Revises: 0510
Create Date: 2026-12-03
"""
import sqlalchemy as sa
from alembic import op

revision = "0511"
down_revision = "0510"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_conversation_messages_conv_created", "conversation_messages", ["conversation_id", sa.text("created_at DESC")], if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_index("ix_conversation_messages_conv_created", table_name="conversation_messages", if_exists=True)
