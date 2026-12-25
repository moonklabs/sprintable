"""[SID:5227] ⑥ — a paired phone ASKS its computer to add the chat key to the pairing it already has: the command word `chat_add`.

- desktop_commands.kind takes one more word: `chat_add` (payload exactly {envelope}: a sealed, phone-signed ask — the phone's public keys, its signature and the one-use value are inside; the server reads none of them. The CHECK is dropped and made
  again with ONE word more (the code side is app/models/desktop_relay.COMMAND_KINDS — a test holds them together). The template is 0500.
- No new table: the ask's row and the computer's SEALED answer live in `desktop_direct_asks` (0495), the same road a direct door's ask uses — the table holds envelopes the server cannot open, deleted the moment their person reads them, at
  `expires_at` (a chat ask's answer waits up to two minutes), and when the computer disconnects / the account closes / remote control is turned off.

Additive only: no backfill, no row rewritten. Why a running old revision lives with it: it never names `chat_add` (it writes only the words it knew, and every one of them still passes the new CHECK — the old one PLUS one word); a command row an
old revision reads is never of the new kind (the server that creates `chat_add` rows is this revision). Downgrade deletes the `chat_add` rows (and the ask rows that hang from them), puts the old CHECK back.

Revision ID: 0525
Revises: 0524
Create Date: 2026-12-25
"""
from alembic import op

revision = "0525"
down_revision = "0524"
branch_labels = None
depends_on = None

_OLD = ("start_session", "send_prompt", "answer_approval", "stop_session", "end_session", "clock", "read_changes", "file_list", "file_read", "file_download", "direct_open", "capability_set")
_NEW = _OLD + ("chat_add",)


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def upgrade() -> None:
    op.drop_constraint("ck_desktop_commands_kind", "desktop_commands", type_="check")
    op.create_check_constraint("ck_desktop_commands_kind", "desktop_commands", _in("kind", _NEW))


def downgrade() -> None:
    op.execute("DELETE FROM desktop_commands WHERE kind = 'chat_add'")  # (the ask rows hang from the commands with ON DELETE CASCADE)
    op.drop_constraint("ck_desktop_commands_kind", "desktop_commands", type_="check")
    op.create_check_constraint("ck_desktop_commands_kind", "desktop_commands", _in("kind", _OLD))
