"""[SID:5236 · P2] what a spent secret operation DID, on its own request row: the key it made (id · prefix) and how many keys it ended

The request row of 0526 is already the record of one secret operation (who asked from which binding · the exact arguments · the owner phone's yes · the spend). P2 makes the three routes that spend it, and the record needs
the RESULT too — which key came out of an issue, how many live keys it ended — so the owner's phone can be told «a connected computer made key `abcd…` for agent A, 2 keys ended» and the owner can end it. Three nullable columns
on the new, nearly empty table of 0526; nothing else changes. No secret: the prefix is the 8-letter display prefix the key list already shows, never the key.

Revision ID: 0527
Revises: 0526
Create Date: 2026-12-25
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0527"
down_revision = "0526"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.add_column("gateway_secret_op_requests", sa.Column("result_key_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("gateway_secret_op_requests", sa.Column("result_key_prefix", sa.Text(), nullable=True))
    op.add_column("gateway_secret_op_requests", sa.Column("keys_ended", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_gateway_secret_op_requests_result",
        "gateway_secret_op_requests",
        "(result_key_id IS NULL) = (keys_ended IS NULL) AND (result_key_id IS NULL) = (result_key_prefix IS NULL) AND (result_key_id IS NULL OR consumed_at IS NOT NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_gateway_secret_op_requests_result", "gateway_secret_op_requests", type_="check")
    op.drop_column("gateway_secret_op_requests", "keys_ended")
    op.drop_column("gateway_secret_op_requests", "result_key_prefix")
    op.drop_column("gateway_secret_op_requests", "result_key_id")
