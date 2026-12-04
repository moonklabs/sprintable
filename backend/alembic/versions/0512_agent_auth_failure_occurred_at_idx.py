"""[SID:5139] `agent_auth_failure (occurred_at)` — the retention sweep asks «the oldest rows past the cut» and stops after a batch, whatever the table's size.

The ledger (`agent_auth_failure`: one row per agent API-key 401 — 30 000 a day on prod, 1.14 million rows, 375 MB with indexes) had no deletion at all. Its only readers look at the last
5 minutes (`agent_auth_failure.py` · `command_center.py`), so story 5139 deletes rows past a retention of days, a batch a minute, inside the existing `/internal/cron/changes-purge`.
Every index of the table leads with `org_id` (or is the primary key): none answers «oldest rows first». Without this one the minute sweep reads the table every minute — most of it, once
the backlog is gone and it only looks for a day's worth. With it the sweep is an ordered index scan that stops at the batch (or at once when nothing is old).

Not `CREATE INDEX CONCURRENTLY`: this repository's migrations cannot use it (see 0509 · 0511). A plain `create_index(..., if_not_exists=True)` builds under a SHARE lock — writes to the ledger (one
per 401, a swallowed best-effort insert) wait for the build, seconds on 1.1 million rows. An operator who wants no wait at all runs this ONE statement by hand before the deploy — the migration then finds the index and does nothing:

    CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_agent_auth_failure_occurred_at ON agent_auth_failure (occurred_at);

The same migration makes autovacuum look at this table EARLIER (`autovacuum_vacuum_scale_factor = 0.02`, `autovacuum_vacuum_threshold = 1000`; storage parameters — metadata only, no table rewrite, a
SHARE UPDATE EXCLUSIVE lock that blocks neither reads nor writes). Why: a deleted row leaves its index entries until VACUUM cleans them, and the sweep reads the index from its oldest end, so it walks
every dead entry the last purges left. Under the default (vacuum when dead rows > 50 + 20% of the table: ~42 000 here) that is up to ~170 index pages per sweep; at 2% it is a few. The space the purge frees is
also reused only after a VACUUM. (Prod's last_autovacuum was empty: a table nothing ever deleted from.)

Downgrade drops the index and resets the two parameters (no data touched).

Revision ID: 0512
Revises: 0511
Create Date: 2026-12-04
"""
from alembic import op

revision = "0512"
down_revision = "0511"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # a SHARE-lock request that has to WAIT (behind a running insert) holds back every insert that arrives after it — so the migration waits at most 10 s for the lock and then fails (the deploy is run again),
    # rather than queueing the ledger's writers (one per 401, awaited on the 401 path). The statement itself, once it has the lock, is seconds.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_index("ix_agent_auth_failure_occurred_at", "agent_auth_failure", ["occurred_at"], if_not_exists=True)
    op.execute("ALTER TABLE agent_auth_failure SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_vacuum_threshold = 1000)")


def downgrade() -> None:
    op.execute("ALTER TABLE agent_auth_failure RESET (autovacuum_vacuum_scale_factor, autovacuum_vacuum_threshold)")
    op.drop_index("ix_agent_auth_failure_occurred_at", table_name="agent_auth_failure", if_exists=True)
