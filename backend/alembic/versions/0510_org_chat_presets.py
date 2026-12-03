"""[SID:5064 K4] `org_chat_presets` — the organisation's own chat forms (a name · slots · the K1 blocks they spread into).

A TABLE OF ITS OWN, born empty: nothing is scanned or locked (the one foreign key is added to an empty table — a brief lock on `organizations`, no scan). One row per (organisation, name); the organisation deleted takes
its forms with it (ON DELETE CASCADE). The cards already sent store their spread blocks, so deleting a form changes none of them. No data is moved; the downgrade drops the table (the forms are the only thing lost).

Revision ID: 0510
Revises: 0509
Create Date: 2026-11-30
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0510"
down_revision = "0509"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "org_chat_presets",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("org_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("about", sa.Text(), server_default="", nullable=False),
        sa.Column("slots", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("blocks", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["org_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("org_id", "name", name="uq_org_chat_presets_org_name"),
    )
    op.create_index("ix_org_chat_presets_org_id", "org_chat_presets", ["org_id"])


def downgrade() -> None:
    op.drop_index("ix_org_chat_presets_org_id", table_name="org_chat_presets")
    op.drop_table("org_chat_presets")
