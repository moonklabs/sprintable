"""[SID:5216 · S1] the binding line of a second computer's person: `gateway_bindings`, with a generation only the database lets move one step at a time.

Goal 5 (gateway design v3 §4.2 / §4.4): the server keeps, per pin of a host, who it is bound to (account · organization · highest role), and a `generation` every reader compares. Nothing
reads or writes the table yet but `app/services/gateway_binding.py`; the door, the invitation and the per-request check come in the next pieces.

The table's rules are the database's (not a habit of the code):
  · `app_key_hash` is 64 lower-case hex; `pin_type` is `workspace` or the row is refused; an invited binding cannot carry owner or admin;
  · `(host_id, pin_id)` and `(host_id, app_key_hash)` are unique and rows are not deleted by code, so a pin or a key that was ever bound is never bound again;
  · ONE trigger: every UPDATE must raise `generation` by exactly one (so it cannot fall or repeat), the identity columns cannot change, and a state only moves forward (so a closed row — `revoked` / `aborted` — is never written again: no state follows it).
Downgrade drops the trigger, the function and the table.

Revision ID: 0520
Revises: 0519
Create Date: 2026-12-17
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0520"
down_revision = "0519"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        "gateway_bindings",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("host_id", sa.Text(), nullable=False),
        sa.Column("pin_id", sa.Text(), nullable=False),
        sa.Column("app_key_hash", sa.Text(), nullable=False),
        sa.Column("pin_type", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("org_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("account_user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("max_role", sa.Text(), nullable=False),
        sa.Column("requires_approver", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("state", sa.Text(), server_default="pending", nullable=False),
        sa.Column("generation", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_reason", sa.Text(), nullable=True),
        sa.CheckConstraint("app_key_hash ~ '^[0-9a-f]{64}$'", name="ck_gateway_bindings_app_key_hash"),
        sa.CheckConstraint("pin_type IN ('workspace')", name="ck_gateway_bindings_pin_type"),
        sa.CheckConstraint("kind IN ('self', 'invited')", name="ck_gateway_bindings_kind"),
        sa.CheckConstraint("max_role IN ('owner', 'admin', 'member')", name="ck_gateway_bindings_max_role"),
        sa.CheckConstraint("kind = 'self' OR max_role = 'member'", name="ck_gateway_bindings_invited_not_admin"),
        sa.CheckConstraint("state IN ('pending', 'confirmed', 'revoked', 'aborted')", name="ck_gateway_bindings_state"),
        sa.CheckConstraint("generation >= 0", name="ck_gateway_bindings_generation"),
        sa.CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND char_length(pin_id) BETWEEN 1 AND 128", name="ck_gateway_bindings_ids"),
        sa.CheckConstraint("(state IN ('revoked', 'aborted')) = (revoked_at IS NOT NULL)", name="ck_gateway_bindings_closed_has_time"),
        sa.CheckConstraint("revoked_reason IS NULL OR revoked_at IS NOT NULL", name="ck_gateway_bindings_reason_only_when_closed"),
        sa.UniqueConstraint("host_id", "pin_id", name="uq_gateway_bindings_host_pin"),
        sa.UniqueConstraint("host_id", "app_key_hash", name="uq_gateway_bindings_host_key"),
    )
    op.create_index("ix_gateway_bindings_org_account", "gateway_bindings", ["org_id", "account_user_id"])
    op.create_index("ix_gateway_bindings_account", "gateway_bindings", ["account_user_id"])
    op.execute(
        """
        CREATE OR REPLACE FUNCTION gateway_bindings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            IF NEW.generation IS DISTINCT FROM OLD.generation + 1 THEN
                RAISE EXCEPTION 'gateway_bindings: every write raises the generation by exactly one' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF NEW.id IS DISTINCT FROM OLD.id OR NEW.host_id IS DISTINCT FROM OLD.host_id OR NEW.pin_id IS DISTINCT FROM OLD.pin_id
               OR NEW.app_key_hash IS DISTINCT FROM OLD.app_key_hash OR NEW.pin_type IS DISTINCT FROM OLD.pin_type OR NEW.kind IS DISTINCT FROM OLD.kind
               OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.account_user_id IS DISTINCT FROM OLD.account_user_id OR NEW.max_role IS DISTINCT FROM OLD.max_role
               OR NEW.requires_approver IS DISTINCT FROM OLD.requires_approver THEN
                RAISE EXCEPTION 'gateway_bindings: the identity of a binding never changes' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF NOT ((OLD.state = 'pending' AND NEW.state IN ('pending', 'confirmed', 'revoked', 'aborted')) OR (OLD.state = 'confirmed' AND NEW.state IN ('confirmed', 'revoked'))) THEN
                RAISE EXCEPTION 'gateway_bindings: a binding state only moves forward' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_gateway_bindings_guard ON gateway_bindings")
    op.execute("CREATE TRIGGER trg_gateway_bindings_guard BEFORE UPDATE ON gateway_bindings FOR EACH ROW EXECUTE FUNCTION gateway_bindings_guard()")


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_gateway_bindings_guard ON gateway_bindings")
    op.execute("DROP FUNCTION IF EXISTS gateway_bindings_guard()")
    op.drop_table("gateway_bindings")
