"""Per-run time and token caps on agent_run_profiles.

NULL means no cap (every existing row and a new customer). A run that reaches a cap is
moved to cancel_requested by app.services.run_caps — the same stop the human cancel
action already uses — and a decision request is filed when an owner or admin exists.
"""
import sqlalchemy as sa

from alembic import op

revision = "0514"
down_revision = "0513"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("agent_run_profiles", sa.Column("max_runtime_seconds", sa.Integer(), nullable=True))
    op.add_column("agent_run_profiles", sa.Column("max_tokens", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("agent_run_profiles", "max_tokens")
    op.drop_column("agent_run_profiles", "max_runtime_seconds")
