"""[SID:5236 · P1] the requests of a SECRET operation made from a connected computer (agent API key issue / revoke): one row per attempt, approved by the owner's phone, used once

A connected computer (a gateway session) may — only for a `self` binding of an owner / admin, only for an agent inside its binding, and only with the owner's PHONE saying yes to THIS request — make or end an agent's
API key (design `5236-design-agent-keys-from-connected-computer.md` §4 C0–C8). This table is the record of one such attempt:

  · the server writes a row when the connected computer asks (`created_at` · the exact arguments · their hash · a 4-digit confirm code the phone shows and the computer shows);
  · the host's supervisor lists the open rows to the phone and sends the phone's signed «yes» through the door (`authorize_secret_op`) — the row then carries the approval (`approved_at` · the phone's key · the nonce · the signature);
  · the request that does the work spends the approval in its OWN transaction (`consumed_at`) — the statement that spends it names the binding, its generation, the operation, the agent and the full argument hash;
  · after it, the row stays as the record the owner's phone is told about (`acknowledged_at`, once, by a phone's signature).

Nothing here holds a secret: the key's plaintext is never written anywhere. New table + three indexes; nothing existing changes. The one-open-row-per-binding rule is a partial unique index.

Revision ID: 0526
Revises: 0525
Create Date: 2026-12-25
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0526"
down_revision = "0525"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        "gateway_secret_op_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), primary_key=True),
        sa.Column("request_handle", sa.Text(), nullable=False),
        sa.Column("binding_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("gateway_bindings.id", ondelete="CASCADE"), nullable=False),
        sa.Column("host_id", sa.Text(), nullable=False),
        sa.Column("generation", sa.BigInteger(), nullable=False),
        sa.Column("op", sa.Text(), nullable=False),
        sa.Column("agent_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("key_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("tool_scope", postgresql.ARRAY(sa.Text()), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("args_hash", sa.LargeBinary(), nullable=False),
        sa.Column("confirm_code", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("clock_timestamp()"), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approver_key_id", sa.Text(), nullable=True),
        sa.Column("approval_nonce", sa.LargeBinary(), nullable=True),
        sa.Column("approval_signature", sa.LargeBinary(), nullable=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acknowledged_key_id", sa.Text(), nullable=True),
        sa.UniqueConstraint("request_handle", name="uq_gateway_secret_op_requests_handle"),
        sa.UniqueConstraint("approval_nonce", name="uq_gateway_secret_op_requests_nonce"),
        sa.CheckConstraint("request_handle ~ '^[0-9a-f]{32}$' AND confirm_code ~ '^[0-9]{4}$'", name="ck_gateway_secret_op_requests_words"),
        sa.CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND generation >= 0 AND octet_length(args_hash) = 32", name="ck_gateway_secret_op_requests_shape"),
        sa.CheckConstraint(
            "(op = 'agent_key_issue' AND tool_scope IS NOT NULL AND expires_at IS NOT NULL AND key_id IS NULL) "
            "OR (op = 'agent_key_revoke' AND key_id IS NOT NULL AND tool_scope IS NULL AND expires_at IS NULL)",
            name="ck_gateway_secret_op_requests_op_args",
        ),
        sa.CheckConstraint(
            "(approved_at IS NULL) = (approver_key_id IS NULL) AND (approved_at IS NULL) = (approval_nonce IS NULL) AND (approved_at IS NULL) = (approval_signature IS NULL)",
            name="ck_gateway_secret_op_requests_approval_whole",
        ),
        sa.CheckConstraint("approver_key_id IS NULL OR approver_key_id ~ '^[0-9a-f]{64}$'", name="ck_gateway_secret_op_requests_approver_key"),
        sa.CheckConstraint("consumed_at IS NULL OR approved_at IS NOT NULL", name="ck_gateway_secret_op_requests_consumed_was_approved"),
        sa.CheckConstraint("consumed_at IS NULL OR cancelled_at IS NULL", name="ck_gateway_secret_op_requests_consumed_or_cancelled"),
        sa.CheckConstraint("(acknowledged_at IS NULL) = (acknowledged_key_id IS NULL) AND (acknowledged_at IS NULL OR consumed_at IS NOT NULL)", name="ck_gateway_secret_op_requests_ack"),
    )
    op.create_index("uq_gateway_secret_op_requests_one_open", "gateway_secret_op_requests", ["binding_id"], unique=True, postgresql_where=sa.text("consumed_at IS NULL AND cancelled_at IS NULL"))
    op.create_index("ix_gateway_secret_op_requests_host_open", "gateway_secret_op_requests", ["host_id", "created_at"], postgresql_where=sa.text("consumed_at IS NULL AND cancelled_at IS NULL"))
    op.create_index("ix_gateway_secret_op_requests_host_unacknowledged", "gateway_secret_op_requests", ["host_id", "consumed_at"], postgresql_where=sa.text("consumed_at IS NOT NULL AND acknowledged_at IS NULL"))


def downgrade() -> None:
    op.drop_index("ix_gateway_secret_op_requests_host_unacknowledged", table_name="gateway_secret_op_requests")
    op.drop_index("ix_gateway_secret_op_requests_host_open", table_name="gateway_secret_op_requests")
    op.drop_index("uq_gateway_secret_op_requests_one_open", table_name="gateway_secret_op_requests")
    op.drop_table("gateway_secret_op_requests")
