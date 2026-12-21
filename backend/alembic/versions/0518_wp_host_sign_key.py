"""[SID:5153 · connect step C1] the computer's signing key, on the server (design v2.1 R1 · R6: `sigH` is checked against a key the server holds).

`desktop_setups.wp_host_sign_pub` — the P-256 public key (uncompressed point, 65 bytes) the computer registered, with `wp_host_key_at`. WRITE-ONCE: a trigger refuses any change of either column once one of them is set (a key without its time, or a time without its key, is refused by a CHECK; a row is never INSERTED with a key — the only writer is the registration, `app/services/wp_host_key.py`) (PO 12-09:
«한 번만 · 못 바꿈»); a computer that lost its key is set up again (a new setup row), it never replaces the key of the old one. The registration route proves possession (the computer signs the setup, the key and the time).

`wp_exchange_ids.host_key_hash` — the SHA-256 of the key the computer had when the offer was made (NULL = none yet): the exchange compares it with the key now, as it compares the two generations, so a key
registered or changed between the offer and the spend refuses the spend.

Revision ID: 0518
Revises: 0517
Create Date: 2026-12-09
"""
import sqlalchemy as sa
from alembic import op

revision = "0518"
down_revision = "0517"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")  # the ALTERs below wait at most this long for `desktop_setups` (a deploy that cannot get the lock fails and is retried — it never queues every other statement behind itself)
    op.add_column("desktop_setups", sa.Column("wp_host_sign_pub", sa.LargeBinary(), nullable=True))
    op.add_column("desktop_setups", sa.Column("wp_host_key_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint(
        "ck_desktop_setups_wp_host_sign_pub", "desktop_setups",
        "(wp_host_sign_pub IS NULL AND wp_host_key_at IS NULL) OR (wp_host_sign_pub IS NOT NULL AND octet_length(wp_host_sign_pub) = 65 AND get_byte(wp_host_sign_pub, 0) = 4 AND wp_host_key_at IS NOT NULL)",
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION wp_host_sign_pub_once() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            IF (OLD.wp_host_sign_pub IS NOT NULL OR OLD.wp_host_key_at IS NOT NULL) AND (NEW.wp_host_sign_pub IS DISTINCT FROM OLD.wp_host_sign_pub OR NEW.wp_host_key_at IS DISTINCT FROM OLD.wp_host_key_at) THEN
                RAISE EXCEPTION 'the computer''s signing key is write-once' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_desktop_setups_wp_host_sign_pub_once ON desktop_setups")
    op.execute(
        "CREATE TRIGGER trg_desktop_setups_wp_host_sign_pub_once BEFORE UPDATE OF wp_host_sign_pub, wp_host_key_at ON desktop_setups FOR EACH ROW EXECUTE FUNCTION wp_host_sign_pub_once()"
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION wp_host_sign_pub_not_on_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            IF NEW.wp_host_sign_pub IS NOT NULL OR NEW.wp_host_key_at IS NOT NULL THEN
                RAISE EXCEPTION 'a computer''s signing key is registered with a proof, never inserted with the row' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_desktop_setups_wp_host_sign_pub_not_on_insert ON desktop_setups")
    op.execute(
        "CREATE TRIGGER trg_desktop_setups_wp_host_sign_pub_not_on_insert BEFORE INSERT ON desktop_setups FOR EACH ROW EXECUTE FUNCTION wp_host_sign_pub_not_on_insert()"
    )
    op.add_column("wp_exchange_ids", sa.Column("host_key_hash", sa.LargeBinary(), nullable=True))
    op.create_check_constraint("ck_wp_exchange_ids_host_key_hash", "wp_exchange_ids", "host_key_hash IS NULL OR octet_length(host_key_hash) = 32")


def downgrade() -> None:
    op.drop_constraint("ck_wp_exchange_ids_host_key_hash", "wp_exchange_ids", type_="check")
    op.drop_column("wp_exchange_ids", "host_key_hash")
    op.execute("DROP TRIGGER IF EXISTS trg_desktop_setups_wp_host_sign_pub_not_on_insert ON desktop_setups")
    op.execute("DROP FUNCTION IF EXISTS wp_host_sign_pub_not_on_insert()")
    op.execute("DROP TRIGGER IF EXISTS trg_desktop_setups_wp_host_sign_pub_once ON desktop_setups")
    op.execute("DROP FUNCTION IF EXISTS wp_host_sign_pub_once()")
    op.drop_constraint("ck_desktop_setups_wp_host_sign_pub", "desktop_setups", type_="check")
    op.drop_column("desktop_setups", "wp_host_key_at")
    op.drop_column("desktop_setups", "wp_host_sign_pub")
