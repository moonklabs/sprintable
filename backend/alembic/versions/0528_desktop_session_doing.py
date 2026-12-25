"""[SID:5245] what the agent does RIGHT NOW — one closed word + the rooms that may see it — on the desktop session row

A person in a room could not tell whether the agent was working or stuck. The app (the computer that runs the agent) already sees every tool step (Claude's hooks · Codex's items); it now
says ONE closed word of it in the state report — never a tool name, an argument, a file or a text — together with the rooms whose message started the turn. desktop_sessions gets three
nullable columns, each overwritten by the next report (never a history; a report without them clears them):

- doing_word         TEXT   — read · edit · run · search · web · think · write · ask · tool (held in the DB too). NULL = nothing said.
- doing_rooms        JSONB  — the conversation ids (UUID strings) that may SEE the word: the server kept only rooms this agent takes part in. NULL exactly when doing_word is NULL.
- state_received_at  TIMESTAMPTZ — the SERVER's clock at the report that set `state` (the device's own `at` can be minutes off). A «working» line of a room set after it is a message the app has not picked up yet;
                                   NULL = not known (an older row → the line stays as it was).

Additive only: no backfill, no index (read by agent + session, a handful of rows per device).

Revision ID: 0528
Revises: 0527
Create Date: 2026-12-25
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0528"
down_revision = "0527"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.add_column("desktop_sessions", sa.Column("doing_word", sa.Text(), nullable=True))
    op.add_column("desktop_sessions", sa.Column("doing_rooms", postgresql.JSONB(), nullable=True))
    op.add_column("desktop_sessions", sa.Column("state_received_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint(
        "ck_desktop_sessions_doing_word", "desktop_sessions",
        "doing_word IS NULL OR doing_word IN ('read','edit','run','search','web','think','write','ask','tool')",
    )
    op.create_check_constraint(
        "ck_desktop_sessions_doing_all_or_none", "desktop_sessions",
        "(doing_word IS NULL) = (doing_rooms IS NULL) AND (doing_rooms IS NULL OR (jsonb_typeof(doing_rooms) = 'array' AND jsonb_array_length(doing_rooms) BETWEEN 1 AND 8))",
    )


def downgrade() -> None:
    op.drop_constraint("ck_desktop_sessions_doing_all_or_none", "desktop_sessions", type_="check")
    op.drop_constraint("ck_desktop_sessions_doing_word", "desktop_sessions", type_="check")
    op.drop_column("desktop_sessions", "state_received_at")
    op.drop_column("desktop_sessions", "doing_rooms")
    op.drop_column("desktop_sessions", "doing_word")
