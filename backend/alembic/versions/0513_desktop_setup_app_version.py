"""story 5141 — the app version a computer last said it runs: `desktop_setups.app_version` · `app_version_seen_at`.

Nobody could read which app version a Mac runs (the web card knew only for the app it is shown in; the server knew nothing). The computer now says it on its own presence (`x-desktop-app-version`, bounded text);
the server keeps the last value and when it saw it, on the setup row (a computer = its setups, services/desktop_computers.py). Two nullable columns without a default: a catalog-only change. NULL = the computer
never said (an app from before this line) — the read says «모름 (오래된 앱)», never 0 or blank. Nothing is backfilled. Downgrade drops them.
"""
import sqlalchemy as sa
from alembic import op

revision = "0513"
down_revision = "0512"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("desktop_setups", sa.Column("app_version", sa.Text(), nullable=True))
    op.add_column("desktop_setups", sa.Column("app_version_seen_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("desktop_setups", "app_version_seen_at")
    op.drop_column("desktop_setups", "app_version")
