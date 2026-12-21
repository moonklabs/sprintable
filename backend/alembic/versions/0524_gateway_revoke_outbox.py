"""[SID:5216 · S7b] the revoke outbox of the session door: one row for every binding that ENDS, written by the database in the revoking statement's own transaction

The door's `revoke` push (contracts/session-door-v1.md §4) is told «after the revocation is COMMITTED, the server writes the outbox first and then sends». A row of this table is
that «written first»: an AFTER UPDATE trigger on `gateway_bindings` adds one row when a binding moves to `revoked` (whichever statement did it — an owner's release, a removed
member, a deleted account, organization or project: the one chokepoint is the row itself), so the row commits or rolls back WITH the revocation and no path can revoke without it.
The door's process reads the rows a host has not been told about (`delivered_at IS NULL`), pushes them and marks them. A push that never arrives is caught up by the supervisor's
`snapshot` within 5 s (design §4.4 ②), so the outbox is «at least once», never «exactly once».

`aborted` (a pending attempt given up) is not a revocation: no session ever came from it, so it writes nothing.

The line is a RECORD OF AN EVENT, so it has no foreign key to the binding: a binding row can go WITHOUT being revoked first, or right after (an organization delete ends its bindings and then
the cascade of the organization row removes the rows; a hard delete of an account row cascades the same way) — a line tied to the row by `ON DELETE CASCADE` would vanish with it. A second trigger
(AFTER DELETE, only a `confirmed` row — one a session could have come from) writes the line for a row that is deleted outright, with the generation a revocation would have written (the old one + 1;
nothing wrote it, and the host only needs to see the number move past the one it holds). A row that was revoked first already has its line (`ON CONFLICT DO NOTHING` keeps it one).
New table + two trigger functions + two triggers; nothing existing changes. Downgrade drops them.

Revision ID: 0524
Revises: 0523
Create Date: 2026-12-20
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0524"
down_revision = "0523"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        "gateway_revoke_outbox",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), primary_key=True),
        sa.Column("binding_id", postgresql.UUID(as_uuid=True), nullable=False),      # NO foreign key: the line outlives the row (see above)
        sa.Column("host_id", sa.Text(), nullable=False),
        sa.Column("pin_id", sa.Text(), nullable=False),
        sa.Column("generation", sa.BigInteger(), nullable=False),     # the generation the revocation WROTE (what the push carries and `revoke` answers)
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("clock_timestamp()"), nullable=False),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("binding_id", name="uq_gateway_revoke_outbox_binding"),     # a binding ends once
        sa.CheckConstraint("generation >= 0 AND char_length(host_id) BETWEEN 1 AND 128 AND char_length(pin_id) BETWEEN 1 AND 128", name="ck_gateway_revoke_outbox_shape"),
    )
    op.create_index("ix_gateway_revoke_outbox_host_open", "gateway_revoke_outbox", ["host_id", "id"], postgresql_where=sa.text("delivered_at IS NULL"))
    op.execute(
        """
        CREATE OR REPLACE FUNCTION gateway_revoke_outbox_write() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            INSERT INTO gateway_revoke_outbox (binding_id, host_id, pin_id, generation) VALUES (NEW.id, NEW.host_id, NEW.pin_id, NEW.generation);
            RETURN NULL;
        END
        $fn$
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION gateway_revoke_outbox_write_deleted() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            INSERT INTO gateway_revoke_outbox (binding_id, host_id, pin_id, generation) VALUES (OLD.id, OLD.host_id, OLD.pin_id, OLD.generation + 1) ON CONFLICT (binding_id) DO NOTHING;
            RETURN NULL;
        END
        $fn$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS gateway_bindings_revoke_outbox ON gateway_bindings")
    op.execute("DROP TRIGGER IF EXISTS gateway_bindings_revoke_outbox_deleted ON gateway_bindings")
    op.execute(
        "CREATE TRIGGER gateway_bindings_revoke_outbox AFTER UPDATE ON gateway_bindings FOR EACH ROW "
        "WHEN (NEW.state = 'revoked' AND OLD.state IS DISTINCT FROM 'revoked') EXECUTE FUNCTION gateway_revoke_outbox_write()"
    )
    op.execute(
        "CREATE TRIGGER gateway_bindings_revoke_outbox_deleted AFTER DELETE ON gateway_bindings FOR EACH ROW "
        "WHEN (OLD.state = 'confirmed') EXECUTE FUNCTION gateway_revoke_outbox_write_deleted()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS gateway_bindings_revoke_outbox_deleted ON gateway_bindings")
    op.execute("DROP TRIGGER IF EXISTS gateway_bindings_revoke_outbox ON gateway_bindings")
    op.execute("DROP FUNCTION IF EXISTS gateway_revoke_outbox_write_deleted()")
    op.execute("DROP FUNCTION IF EXISTS gateway_revoke_outbox_write()")
    op.drop_table("gateway_revoke_outbox")
