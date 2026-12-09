"""[SID:5153 · connect step C2] a work-space session is made with the two ends' signatures, and every session made without them is void.

10c-1's exchange door made sessions from the computer's device token and the x_id alone (`proof = 'none'`); nothing read them (the reader accepted no proof). From now on the door checks `sigH` and `sigA` over the
transcript the server recomputes (`app/services/wp_exchange_spend.py`) and the session's proof is `sig_v1`:
  1. every session that is still live and has `proof = 'none'` is REVOKED (PO 12-09: a session made without a signature is never an authority, before or after);
  2. the CHECK on `proof` now allows 'sig_v1' (and 'none', for the voided rows that stay as the record);
  3. a second CHECK makes the void structural: a row with `proof = 'none'` must be revoked — no code, present or future, can leave a live session that was made without a signature.

Revision ID: 0519
Revises: 0518
Create Date: 2026-12-09
"""
from alembic import op

revision = "0519"
down_revision = "0518"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("UPDATE wp_sessions SET revoked_at = now() WHERE proof = 'none' AND revoked_at IS NULL")
    op.drop_constraint("ck_wp_sessions_proof", "wp_sessions", type_="check")
    op.create_check_constraint("ck_wp_sessions_proof", "wp_sessions", "proof IN ('none', 'sig_v1')")
    op.create_check_constraint("ck_wp_sessions_none_is_void", "wp_sessions", "proof <> 'none' OR revoked_at IS NOT NULL")


def downgrade() -> None:
    op.drop_constraint("ck_wp_sessions_none_is_void", "wp_sessions", type_="check")
    op.drop_constraint("ck_wp_sessions_proof", "wp_sessions", type_="check")
    op.execute("UPDATE wp_sessions SET proof = 'none', revoked_at = COALESCE(revoked_at, now()) WHERE proof <> 'none'")  # sessions are ephemeral: the signed ones end with the step that made them
    op.create_check_constraint("ck_wp_sessions_proof", "wp_sessions", "proof IN ('none')")
