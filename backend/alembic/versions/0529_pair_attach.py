"""[SID:5227] ④ — the OWNER's phone ASKS the main computer to attach a second one (the phone read that computer's QR): the command word `pair_attach`.

- desktop_commands.kind takes one more word: `pair_attach` (payload exactly {envelope}: a sealed, phone-signed ask — the second computer's public keys, the phone's signature and the one-use value are inside; the server reads none of them). The CHECK is made
  again with ONE word more (the code side is app/models/desktop_relay.COMMAND_KINDS — a test holds them together). The template is 0525.
- No new table: the ask's row and the computer's SEALED answer live in `desktop_direct_asks` (0495), the same road a direct door's and a chat key's ask use — the table holds envelopes the server cannot open, deleted the moment their person reads them, at
  `expires_at` (an attach's answer waits up to two minutes), and when the computer disconnects / the account closes / remote control is turned off.

Additive only: no backfill, no row rewritten. Why a running old revision lives with it: it never names `pair_attach` (it writes only the words it knew, and every one of them still passes the new CHECK — the old ones PLUS one). One thing an old
revision can do while both run side by side: its device stream reads every queued command of the computer, so a `pair_attach` row made by a new pod can reach a connected computer through an old pod. A computer that does not know the word refuses it as
`schema_rejected` (an unknown kind is never run), the row ends `rejected`, and the phone shows its own «could not» line — nothing is opened, kept or paid for, and the next ask goes through once the roll-out is complete. The ask is made by a person's own
tap, never by a background job. Downgrade deletes the `pair_attach` rows (and the ask rows that hang from them), puts the old CHECK back.

Revision ID: 0529
Revises: 0528
Create Date: 2026-12-26
"""
from alembic import op

revision = "0529"
down_revision = "0528"
branch_labels = None
depends_on = None

_OLD = ("start_session", "send_prompt", "answer_approval", "stop_session", "end_session", "clock", "read_changes", "file_list", "file_read", "file_download", "direct_open", "capability_set", "chat_add")
_NEW = _OLD + ("pair_attach",)


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def upgrade() -> None:
    op.drop_constraint("ck_desktop_commands_kind", "desktop_commands", type_="check")
    op.create_check_constraint("ck_desktop_commands_kind", "desktop_commands", _in("kind", _NEW))


def downgrade() -> None:
    op.execute("DELETE FROM desktop_commands WHERE kind = 'pair_attach'")  # (the ask rows hang from the commands with ON DELETE CASCADE)
    op.drop_constraint("ck_desktop_commands_kind", "desktop_commands", type_="check")
    op.create_check_constraint("ck_desktop_commands_kind", "desktop_commands", _in("kind", _OLD))
