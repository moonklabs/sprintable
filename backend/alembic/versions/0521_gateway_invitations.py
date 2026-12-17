"""[SID:5216 · S2] the invitation of a second computer's person, the device-only account, and what a pending binding carries.

  1. `users.device_only` (NOT NULL, constant default false: no table rewrite, the lock is short and `SET LOCAL lock_timeout` bounds it) — the one mark of the account an invitation makes for a person who has none on this server;
  2. `gateway_invitations` (single use; the id is shown once, only its SHA-256 is kept) and `gateway_used_nonces` (a call's proof of presence is spent once);
  3. `gateway_bindings` gets the columns a consume writes — scope project, the invitation, the host instance, the attempt handle (hash), the lease, the confirmation time — and their CHECKs;
  4. the trigger of 0520 is replaced: the new columns are part of who a binding is (fixed at the insert), and `confirmed_at` is written only by the pending → confirmed step.
Nothing existing is rewritten, dropped or backfilled; the new table is empty. Downgrade puts the 0520 trigger back and drops what this adds.

Revision ID: 0521
Revises: 0520
Create Date: 2026-12-17
"""
import re

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0521"
down_revision = "0520"
branch_labels = None
depends_on = None

_IDENTITY_0520 = """NEW.id IS DISTINCT FROM OLD.id OR NEW.host_id IS DISTINCT FROM OLD.host_id OR NEW.pin_id IS DISTINCT FROM OLD.pin_id
               OR NEW.app_key_hash IS DISTINCT FROM OLD.app_key_hash OR NEW.pin_type IS DISTINCT FROM OLD.pin_type OR NEW.kind IS DISTINCT FROM OLD.kind
               OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.account_user_id IS DISTINCT FROM OLD.account_user_id OR NEW.max_role IS DISTINCT FROM OLD.max_role
               OR NEW.requires_approver IS DISTINCT FROM OLD.requires_approver"""
_IDENTITY_0521 = _IDENTITY_0520 + """
               OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.invitation_id IS DISTINCT FROM OLD.invitation_id
               OR NEW.host_instance_nonce IS DISTINCT FROM OLD.host_instance_nonce OR NEW.attempt_handle_hash IS DISTINCT FROM OLD.attempt_handle_hash
               OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at"""


def _function(identity: str, with_confirmed_rule: bool) -> str:
    # (the whole body sits between the `$fn$` marks inside ONE string: the one-transaction guard reads SQL statement by statement and must see it as one)
    text = f"""
        CREATE OR REPLACE FUNCTION gateway_bindings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            IF NEW.generation IS DISTINCT FROM OLD.generation + 1 THEN
                RAISE EXCEPTION 'gateway_bindings: every write raises the generation by exactly one' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF {identity} THEN
                RAISE EXCEPTION 'gateway_bindings: the identity of a binding never changes' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF NOT ((OLD.state = 'pending' AND NEW.state IN ('pending', 'confirmed', 'revoked', 'aborted')) OR (OLD.state = 'confirmed' AND NEW.state IN ('confirmed', 'revoked'))) THEN
                RAISE EXCEPTION 'gateway_bindings: a binding state only moves forward' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at AND NOT (OLD.state = 'pending' AND NEW.state = 'confirmed') THEN
                RAISE EXCEPTION 'gateway_bindings: the confirmation time is written only by the confirmation' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
        """
    if with_confirmed_rule:
        return text
    # the downgrade puts the function of 0520 back: the same text without the block about the confirmation time
    return re.sub(r"            IF NEW\.confirmed_at IS DISTINCT FROM.*?END IF;\n", "", text, flags=re.S)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.add_column("users", sa.Column("device_only", sa.Boolean(), server_default=sa.text("false"), nullable=False))
    op.create_table(
        "gateway_invitations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("id_hash", sa.LargeBinary(), nullable=False),
        sa.Column("org_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), nullable=True),   # no foreign key: the deletion of a project ends the bindings of it, it does not delete them
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("account_user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("max_role", sa.Text(), nullable=False),
        sa.Column("state", sa.Text(), server_default="open", nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("seat_on_confirm", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("binding_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint("octet_length(id_hash) = 32", name="ck_gateway_invitations_hash_size"),
        sa.CheckConstraint("kind IN ('self', 'invited')", name="ck_gateway_invitations_kind"),
        sa.CheckConstraint("max_role IN ('owner', 'admin', 'member')", name="ck_gateway_invitations_max_role"),
        sa.CheckConstraint("kind = 'self' OR max_role = 'member'", name="ck_gateway_invitations_invited_not_admin"),
        sa.CheckConstraint("kind <> 'self' OR account_user_id = created_by", name="ck_gateway_invitations_self_is_own_account"),
        sa.CheckConstraint("state IN ('open', 'locked', 'consumed', 'revoked', 'expired')", name="ck_gateway_invitations_state"),
        sa.CheckConstraint("expires_at > created_at", name="ck_gateway_invitations_window"),
        sa.CheckConstraint("state NOT IN ('locked', 'consumed') OR binding_id IS NOT NULL", name="ck_gateway_invitations_locked_has_binding"),
        sa.UniqueConstraint("id_hash", name="uq_gateway_invitations_hash"),
    )
    op.create_index("ix_gateway_invitations_org_state", "gateway_invitations", ["org_id", "state"])
    op.create_index("ix_gateway_invitations_account", "gateway_invitations", ["account_user_id"])
    op.create_table(
        "gateway_used_nonces",
        sa.Column("nonce_hash", sa.LargeBinary(), primary_key=True),
        sa.Column("used_for", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("octet_length(nonce_hash) = 32", name="ck_gateway_used_nonces_hash_size"),
    )
    op.add_column("gateway_bindings", sa.Column("project_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("gateway_bindings", sa.Column("invitation_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("gateway_invitations.id", ondelete="CASCADE"), nullable=True))
    op.add_column("gateway_bindings", sa.Column("host_instance_nonce", sa.Text(), nullable=True))
    op.add_column("gateway_bindings", sa.Column("attempt_handle_hash", sa.LargeBinary(), nullable=True))
    op.add_column("gateway_bindings", sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("gateway_bindings", sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint("ck_gateway_bindings_handle_size", "gateway_bindings", "attempt_handle_hash IS NULL OR octet_length(attempt_handle_hash) = 32")
    op.create_check_constraint("ck_gateway_bindings_confirmed_time_only_when_confirmed", "gateway_bindings", "confirmed_at IS NULL OR state IN ('confirmed', 'revoked')")
    op.create_check_constraint("ck_gateway_bindings_confirmed_has_time", "gateway_bindings", "state <> 'confirmed' OR confirmed_at IS NOT NULL")
    op.create_check_constraint(
        "ck_gateway_bindings_pending_attempt", "gateway_bindings",
        "state <> 'pending' OR invitation_id IS NULL OR (lease_expires_at IS NOT NULL AND host_instance_nonce IS NOT NULL AND attempt_handle_hash IS NOT NULL)",
    )
    op.create_index("ix_gateway_bindings_invitation", "gateway_bindings", ["invitation_id"])
    op.execute(_function(_IDENTITY_0521, True))


def downgrade() -> None:
    op.execute(_function(_IDENTITY_0520, False))
    op.drop_index("ix_gateway_bindings_invitation", table_name="gateway_bindings")
    for name in ("ck_gateway_bindings_pending_attempt", "ck_gateway_bindings_confirmed_has_time", "ck_gateway_bindings_confirmed_time_only_when_confirmed", "ck_gateway_bindings_handle_size"):
        op.drop_constraint(name, "gateway_bindings", type_="check")
    for col in ("confirmed_at", "lease_expires_at", "attempt_handle_hash", "host_instance_nonce", "invitation_id", "project_id"):
        op.drop_column("gateway_bindings", col)
    op.drop_table("gateway_used_nonces")
    op.drop_table("gateway_invitations")
    op.drop_column("users", "device_only")
