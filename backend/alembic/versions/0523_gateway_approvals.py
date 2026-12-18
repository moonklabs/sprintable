"""[SID:5216 · S3b] the owner's phone says yes: the approver pins of a computer, the approvals of a pending binding, the notices of a new device

  1. `gateway_approver_pins` — the keys a host's supervisor says are its owner's phones (`phoneSpki` of the pins the owner confirmed on the host's screen), kept per host; a new list REPLACES the old one (the last one wins).
     A key is a P-256 SubjectPublicKeyInfo of exactly the 91 bytes the curve gives; the table checks the fixed header, that the point is ON the curve (the S3a function `gateway_presence_point_ok`) and that `key_id` is
     the SHA-256 of the bytes.
  2. `gateway_binding_approvals` — the signed «yes» of a pin for ONE binding at ONE generation (the signature, the nonce it spent, the hash of the tuple it covered). Written once, never changed. A `confirm` that needs
     an approver opens only while the key that signed it is still in the host's list.
  3. `gateway_binding_notices` — «a new device came in»: one row per binding, made by the server from the binding's own fixed values the moment it is made; stays until a pin acknowledges it (the acknowledgement is
     written once; nothing else on the row ever changes).
Three new, empty tables and their guard triggers; nothing existing is touched. Downgrade drops them.

Revision ID: 0523
Revises: 0522
Create Date: 2026-12-18
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0523"
down_revision = "0522"
branch_labels = None
depends_on = None

_SPKI_HEADER = "3059301306072a8648ce3d020106082a8648ce3d030107034200"   # SubjectPublicKeyInfo of a P-256 key, up to the 0x04 || X || Y point (26 bytes)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        "gateway_approver_pins",
        sa.Column("host_id", sa.Text(), nullable=False),
        sa.Column("approver_pin_id", sa.Text(), nullable=False),     # the name of the PHONE's pin on the host (not the workspace pin of a binding)
        sa.Column("phone_spki", sa.LargeBinary(), nullable=False),
        sa.Column("key_id", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("clock_timestamp()"), nullable=False),
        sa.PrimaryKeyConstraint("host_id", "approver_pin_id"),
        sa.CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND char_length(approver_pin_id) BETWEEN 1 AND 128", name="ck_gateway_approver_pins_ids"),
        sa.CheckConstraint(f"octet_length(phone_spki) = 91 AND substring(phone_spki from 1 for 26) = decode('{_SPKI_HEADER}', 'hex')", name="ck_gateway_approver_pins_spki_shape"),
        sa.CheckConstraint("gateway_presence_point_ok(substring(phone_spki from 27))", name="ck_gateway_approver_pins_point"),
        sa.CheckConstraint("key_id = encode(sha256(phone_spki), 'hex')", name="ck_gateway_approver_pins_id_is_hash"),
    )
    op.create_index("ix_gateway_approver_pins_host_key", "gateway_approver_pins", ["host_id", "key_id"])
    op.create_table(
        "gateway_binding_approvals",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), primary_key=True),
        sa.Column("binding_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("gateway_bindings.id", ondelete="CASCADE"), nullable=False),
        sa.Column("host_id", sa.Text(), nullable=False),
        sa.Column("generation", sa.BigInteger(), nullable=False),
        sa.Column("tuple_hash", sa.LargeBinary(), nullable=False),
        sa.Column("key_id", sa.Text(), nullable=False),
        sa.Column("nonce", sa.LargeBinary(), nullable=False),
        sa.Column("signature", sa.LargeBinary(), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True), server_default=sa.text("clock_timestamp()"), nullable=False),
        sa.UniqueConstraint("binding_id", "generation", name="uq_gateway_binding_approvals_binding_generation"),
        sa.UniqueConstraint("nonce", name="uq_gateway_binding_approvals_nonce"),
        sa.CheckConstraint("generation >= 0 AND octet_length(tuple_hash) = 32 AND octet_length(nonce) = 16 AND octet_length(signature) BETWEEN 8 AND 72", name="ck_gateway_binding_approvals_shape"),
        sa.CheckConstraint("char_length(host_id) BETWEEN 1 AND 128", name="ck_gateway_binding_approvals_host"),
        sa.CheckConstraint("key_id ~ '^[0-9a-f]{64}$'", name="ck_gateway_binding_approvals_key_id"),
    )
    op.create_table(
        "gateway_binding_notices",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), primary_key=True),
        sa.Column("binding_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("gateway_bindings.id", ondelete="CASCADE"), nullable=False),
        sa.Column("org_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("host_id", sa.Text(), nullable=False),
        sa.Column("pin_id", sa.Text(), nullable=False),
        sa.Column("account_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("max_role", sa.Text(), nullable=False),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("clock_timestamp()"), nullable=False),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acknowledged_key_id", sa.Text(), nullable=True),
        sa.UniqueConstraint("binding_id", name="uq_gateway_binding_notices_binding"),
        sa.CheckConstraint("(acknowledged_at IS NULL) = (acknowledged_key_id IS NULL)", name="ck_gateway_binding_notices_ack_both_or_none"),
        sa.CheckConstraint("acknowledged_key_id IS NULL OR acknowledged_key_id ~ '^[0-9a-f]{64}$'", name="ck_gateway_binding_notices_ack_key_id"),
        sa.CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND char_length(pin_id) BETWEEN 1 AND 128", name="ck_gateway_binding_notices_ids"),
        sa.CheckConstraint("kind IN ('self', 'invited') AND max_role IN ('owner', 'admin', 'member')", name="ck_gateway_binding_notices_words"),
        sa.CheckConstraint("kind = 'self' OR max_role = 'member'", name="ck_gateway_binding_notices_invited_not_admin"),     # as the binding's own rule: an invited person is never owner or admin
    )
    op.create_index("ix_gateway_binding_notices_org_open", "gateway_binding_notices", ["org_id"], postgresql_where=sa.text("acknowledged_at IS NULL"))
    op.execute(
        """
        CREATE OR REPLACE FUNCTION gateway_approvals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            IF TG_TABLE_NAME = 'gateway_binding_approvals' THEN
                RAISE EXCEPTION 'gateway_binding_approvals: an approval is never changed' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF TG_TABLE_NAME = 'gateway_approver_pins' THEN
                RAISE EXCEPTION 'gateway_approver_pins: a pin is replaced, never changed' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            -- gateway_binding_notices: only the acknowledgement, once
            IF NEW.id IS DISTINCT FROM OLD.id OR NEW.binding_id IS DISTINCT FROM OLD.binding_id OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.host_id IS DISTINCT FROM OLD.host_id
               OR NEW.pin_id IS DISTINCT FROM OLD.pin_id OR NEW.account_user_id IS DISTINCT FROM OLD.account_user_id OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.max_role IS DISTINCT FROM OLD.max_role
               OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
                RAISE EXCEPTION 'gateway_binding_notices: what the notice says never changes' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF OLD.acknowledged_at IS NOT NULL THEN
                RAISE EXCEPTION 'gateway_binding_notices: acknowledged once' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
        """
    )
    for table in ("gateway_binding_approvals", "gateway_approver_pins", "gateway_binding_notices"):
        op.execute(f"DROP TRIGGER IF EXISTS {table}_guard ON {table}")
        op.execute(f"CREATE TRIGGER {table}_guard BEFORE UPDATE ON {table} FOR EACH ROW EXECUTE FUNCTION gateway_approvals_guard()")


def downgrade() -> None:
    for table in ("gateway_binding_notices", "gateway_approver_pins", "gateway_binding_approvals"):
        op.execute(f"DROP TRIGGER IF EXISTS {table}_guard ON {table}")
    op.execute("DROP FUNCTION IF EXISTS gateway_approvals_guard()")
    op.drop_table("gateway_binding_notices")
    op.drop_table("gateway_binding_approvals")
    op.drop_table("gateway_approver_pins")
