"""[SID:5153 · session exchange 10c-1] the work-space session (design v3 §4.5 · ac0 v2.1 R6): what the exchange issues when an x_id is spent.

One row per session: who it is for (organization · person · phone key · computer · pairing row, all taken from the x_id record — never from the request), the pairing's and the key's generations at the moment
of issue, the pipe it came from, 30 minutes to live. Only the SHA-256 of the 32-byte token is kept — a reader of this table cannot present a session.

`proof` says what the exchange had in hand when it issued: «none» = the computer's device token and the x_id only. The signatures of the two ends (design R6 · sigH · sigA) come with the connect step; that PR
changes the check below, makes the signature field required, and VOIDS every row whose `proof` is «none» (PO condition, 12-09). Nothing reads this table yet: no gateway takes a session.

Revision ID: 0517
Revises: 0516
Create Date: 2026-12-09
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0517"
down_revision = "0516"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "wp_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("pipe_id", sa.LargeBinary(), nullable=False),
        sa.Column("org_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("member_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("members.id", ondelete="CASCADE"), nullable=False),
        sa.Column("phone_key_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("remote_devices.id", ondelete="CASCADE"), nullable=False),
        sa.Column("setup_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("desktop_setups.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pairing_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("remote_device_pairings.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pairing_generation", sa.BigInteger(), nullable=False),
        sa.Column("device_generation", sa.BigInteger(), nullable=False),
        sa.Column("proof", sa.Text(), nullable=False, server_default="none"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("octet_length(token_hash) = 32", name="ck_wp_sessions_hash_size"),
        sa.CheckConstraint("octet_length(pipe_id) = 16", name="ck_wp_sessions_pipe_size"),
        sa.CheckConstraint("pairing_generation >= 0 AND device_generation >= 0", name="ck_wp_sessions_generation"),
        sa.CheckConstraint("expires_at > created_at", name="ck_wp_sessions_window"),
        sa.CheckConstraint("proof IN ('none')", name="ck_wp_sessions_proof"),  # the signature PR widens this on purpose
        sa.UniqueConstraint("token_hash", name="uq_wp_sessions_hash"),
        sa.UniqueConstraint("pipe_id", name="uq_wp_sessions_pipe"),  # one pipe, one session: an x_id that is spent twice cannot leave two
    )
    op.create_index("ix_wp_sessions_expires_at", "wp_sessions", ["expires_at"])
    op.create_index("ix_wp_sessions_org_id", "wp_sessions", ["org_id"])
    op.create_index("ix_wp_sessions_member_id", "wp_sessions", ["member_id"])
    op.create_index("ix_wp_sessions_phone_key_id", "wp_sessions", ["phone_key_id"])
    op.create_index("ix_wp_sessions_setup_id", "wp_sessions", ["setup_id"])
    op.create_index("ix_wp_sessions_pairing_id", "wp_sessions", ["pairing_id"])


def downgrade() -> None:
    op.drop_table("wp_sessions")
