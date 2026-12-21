"""[SID:5153 · session exchange 10b-2] a pairing's «incarnation» (generation) and the exchange record (x_id).

The work-space pipe's guard has to tell «the same pair as when the pipe was offered» from «a pair that was removed and put back» or «a phone key that changed hands and came back»
between two of its looks (design v3 §4.1). `generation` does it: a number the DATABASE raises, by ONE trigger per table, when the row moves in a way that matters — so the 26 places that
write these tables are not counted again, an organization delete or a future road needs nothing, and A→B→A raises it twice.
  · `remote_device_pairings.generation` rises when `removed_at` or `paired_at` changes (remove · put back · the computer pinned the phone again with a new time) and when the row is moved to
    another key or computer (`remote_device_id` · `setup_id`);
  · `remote_devices.generation` rises when `member_id` or `org_id` changes (the key changed hands) or `revoked_at` changes (revoked · un-revoked) — every field the guard compares.
(`lock_timeout`: the migration's connection already carries it — alembic/env.py · story 4873 — so a DDL that cannot get its lock fails fast and the deploy stops with the old release serving.)
The condition is `IS DISTINCT FROM`: the computer's ordinary snapshot, which repeats the same list with the same `paired_at`, raises NOTHING (measured 12-08 on a throwaway Postgres 16 with the real
`replace_pairings`: five repeated snapshots and two same-value bulk updates left both numbers where they were) — a healthy pipe is never closed by its own bookkeeping.

`wp_exchange_ids`: one row per pipe a phone was offered (the «x_id» record, §3): who (org · person · phone key · computer · pairing) and the generations at that moment, 20 s to live, a
`consumed_at` the exchange (10c) sets once. Only the SHA-256 of the 32-byte x_id is kept. Nothing reads it yet: this PR is the database's side only; no route offers anything.

Two columns with a constant default (a catalog-only change on Postgres ≥ 11 — no rewrite), one function, two triggers, one new table. A running OLD revision lives with all of it: it never names
`generation` and a BEFORE UPDATE trigger changes nothing it reads. Downgrade drops the triggers, the function, the table and the columns.

Revision ID: 0515
Revises: 0514
Create Date: 2026-12-09
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0515"
down_revision = "0514"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # the statements are written HERE (not in a constant) so the cutover reading, which prints what upgrade() itself runs, lists every one of them
    op.add_column("remote_device_pairings", sa.Column("generation", sa.BigInteger(), server_default="0", nullable=False))
    op.add_column("remote_devices", sa.Column("generation", sa.BigInteger(), server_default="0", nullable=False))
    op.execute(
        """
        CREATE OR REPLACE FUNCTION wp_generation_bump() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            NEW.generation := OLD.generation + 1;
            RETURN NEW;
        END
        $fn$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_remote_device_pairings_generation ON remote_device_pairings")
    op.execute(
        "CREATE TRIGGER trg_remote_device_pairings_generation BEFORE UPDATE ON remote_device_pairings FOR EACH ROW "
        "WHEN (OLD.removed_at IS DISTINCT FROM NEW.removed_at OR OLD.paired_at IS DISTINCT FROM NEW.paired_at OR OLD.remote_device_id IS DISTINCT FROM NEW.remote_device_id "
        "OR OLD.setup_id IS DISTINCT FROM NEW.setup_id) EXECUTE FUNCTION wp_generation_bump()"
    )
    op.execute("DROP TRIGGER IF EXISTS trg_remote_devices_generation ON remote_devices")
    op.execute(
        "CREATE TRIGGER trg_remote_devices_generation BEFORE UPDATE ON remote_devices FOR EACH ROW "
        "WHEN (OLD.member_id IS DISTINCT FROM NEW.member_id OR OLD.org_id IS DISTINCT FROM NEW.org_id OR OLD.revoked_at IS DISTINCT FROM NEW.revoked_at) EXECUTE FUNCTION wp_generation_bump()"
    )
    op.create_table(
        "wp_exchange_ids",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("x_id_hash", sa.LargeBinary(), nullable=False),
        sa.Column("pipe_id", sa.LargeBinary(), nullable=False),
        sa.Column("org_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("member_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("members.id", ondelete="CASCADE"), nullable=False),
        sa.Column("phone_key_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("remote_devices.id", ondelete="CASCADE"), nullable=False),
        sa.Column("setup_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("desktop_setups.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pairing_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("remote_device_pairings.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pairing_generation", sa.BigInteger(), nullable=False),
        sa.Column("device_generation", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("octet_length(x_id_hash) = 32", name="ck_wp_exchange_ids_hash_size"),
        sa.CheckConstraint("octet_length(pipe_id) = 16", name="ck_wp_exchange_ids_pipe_size"),
        sa.CheckConstraint("pairing_generation >= 0 AND device_generation >= 0", name="ck_wp_exchange_ids_generation"),
        sa.CheckConstraint("expires_at > created_at", name="ck_wp_exchange_ids_window"),
        sa.UniqueConstraint("x_id_hash", name="uq_wp_exchange_ids_hash"),
        sa.UniqueConstraint("pipe_id", name="uq_wp_exchange_ids_pipe"),  # one pipe, one record: a retry cannot leave two live x_ids for the same pipe
    )
    op.create_index("ix_wp_exchange_ids_expires_at", "wp_exchange_ids", ["expires_at"])
    op.create_index("ix_wp_exchange_ids_org_id", "wp_exchange_ids", ["org_id"])
    op.create_index("ix_wp_exchange_ids_member_id", "wp_exchange_ids", ["member_id"])
    op.create_index("ix_wp_exchange_ids_phone_key_id", "wp_exchange_ids", ["phone_key_id"])
    op.create_index("ix_wp_exchange_ids_setup_id", "wp_exchange_ids", ["setup_id"])
    op.create_index("ix_wp_exchange_ids_pairing_id", "wp_exchange_ids", ["pairing_id"])


def downgrade() -> None:
    op.drop_table("wp_exchange_ids")
    op.execute("DROP TRIGGER IF EXISTS trg_remote_devices_generation ON remote_devices")
    op.execute("DROP TRIGGER IF EXISTS trg_remote_device_pairings_generation ON remote_device_pairings")
    op.execute("DROP FUNCTION IF EXISTS wp_generation_bump()")
    op.drop_column("remote_devices", "generation")
    op.drop_column("remote_device_pairings", "generation")
