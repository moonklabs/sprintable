"""[SID:5216 · S3a] the proof a person was at the computer: the presence keys and the nonces the server issues for them (door contract `session-door-v1`, §2.2).

  1. `gateway_presence_keys` — a computer's Secure Enclave public key as the owner registered it. `key_id` is the SHA-256 of the public key's X9.62 bytes AND the table says so (CHECK), so one `key_id` is one public key for
     ever (R3); the state is `unattested` at the registration and `attested` only when the owner's phone approved it (written by a later piece) — the trigger lets nothing but that one step forward change a row;
     The point is checked to be ON the P-256 curve by the table itself (`gateway_presence_point_ok`), and a row can only be BORN `unattested` (the trigger also runs on INSERT);
  2. `gateway_presence_nonces` — what `presence_challenge` issues: 16 random bytes for ONE host, valid once and for 60 seconds by the server's own clock (R10). A used or old nonce is the same answer: not known.
  3. `gateway_invitations.planned_binding_id` — the id of the invitation's one binding, picked by the server (the door's evidence signs it; `consume` compares it). One column, NOT NULL with a
     random default: a row that exists already gets one of its own.
Two new, empty tables and one new column; nothing else is touched. Downgrade drops them.

Revision ID: 0522
Revises: 0521
Create Date: 2026-12-18
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0522"
down_revision = "0521"
branch_labels = None
depends_on = None

_P = 2**256 - 2**224 + 2**192 + 2**96 - 1   # the P-256 field prime
_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B   # the P-256 curve constant b (a = -3)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    # the id of an invitation's one binding: the server picks it (a row that exists already gets one of its own), the person signs it, `consume` compares it
    op.add_column("gateway_invitations", sa.Column("planned_binding_id", postgresql.UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False))
    op.execute(
        f"""
        CREATE OR REPLACE FUNCTION gateway_presence_point_ok(pt bytea) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $fn$
        DECLARE
            p numeric := {_P};
            b numeric := {_B};
            x numeric := 0;
            y numeric := 0;
            i int;
        BEGIN
            IF pt IS NULL OR octet_length(pt) <> 65 OR get_byte(pt, 0) <> 4 THEN
                RETURN false;
            END IF;
            FOR i IN 1..32 LOOP
                x := x * 256 + get_byte(pt, i);
                y := y * 256 + get_byte(pt, i + 32);
            END LOOP;
            IF x >= p OR y >= p THEN
                RETURN false;
            END IF;
            RETURN mod(y * y - (x * x * x - 3 * x + b), p) = 0;   -- P-256: y^2 = x^3 - 3x + b (mod p)
        END
        $fn$
        """
    )
    op.create_table(
        "gateway_presence_keys",
        sa.Column("key_id", sa.Text(), primary_key=True),
        sa.Column("public_key", sa.LargeBinary(), nullable=False),
        sa.Column("state", sa.Text(), server_default="unattested", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("attested_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("gateway_presence_point_ok(public_key)", name="ck_gateway_presence_keys_point"),
        sa.CheckConstraint("key_id = encode(sha256(public_key), 'hex')", name="ck_gateway_presence_keys_id_is_hash"),
        sa.CheckConstraint("state IN ('unattested', 'attested')", name="ck_gateway_presence_keys_state"),
        sa.CheckConstraint("(state = 'attested') = (attested_at IS NOT NULL)", name="ck_gateway_presence_keys_attested_time"),
    )
    op.create_table(
        "gateway_presence_nonces",
        sa.Column("nonce", sa.LargeBinary(), primary_key=True),
        sa.Column("host_id", sa.Text(), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), server_default=sa.text("clock_timestamp()"), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("used_for", sa.Text(), nullable=True),
        sa.CheckConstraint("octet_length(nonce) = 16", name="ck_gateway_presence_nonces_size"),
        sa.CheckConstraint("(used_at IS NULL) = (used_for IS NULL)", name="ck_gateway_presence_nonces_used"),
    )
    op.create_index("ix_gateway_presence_nonces_issued", "gateway_presence_nonces", ["issued_at"])
    op.execute(
        """
        CREATE OR REPLACE FUNCTION gateway_presence_keys_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
        BEGIN
            IF TG_OP = 'INSERT' THEN
                IF NEW.state IS NOT DISTINCT FROM 'attested' THEN   -- (a time on an unattested row is the CHECK's)
                    RAISE EXCEPTION 'gateway_presence_keys: a key is born unattested' USING ERRCODE = 'integrity_constraint_violation';
                END IF;
                RETURN NEW;
            END IF;
            IF NEW.key_id IS DISTINCT FROM OLD.key_id OR NEW.public_key IS DISTINCT FROM OLD.public_key OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
                RAISE EXCEPTION 'gateway_presence_keys: a key is never another key' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF NOT (OLD.state = NEW.state OR (OLD.state = 'unattested' AND NEW.state = 'attested')) THEN
                RAISE EXCEPTION 'gateway_presence_keys: a key state only moves forward' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            IF OLD.state = 'attested' AND NEW.attested_at IS DISTINCT FROM OLD.attested_at THEN
                RAISE EXCEPTION 'gateway_presence_keys: the attestation time is written once' USING ERRCODE = 'integrity_constraint_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS gateway_presence_keys_guard ON gateway_presence_keys")
    op.execute("CREATE TRIGGER gateway_presence_keys_guard BEFORE INSERT OR UPDATE ON gateway_presence_keys FOR EACH ROW EXECUTE FUNCTION gateway_presence_keys_guard()")


def downgrade() -> None:
    op.drop_column("gateway_invitations", "planned_binding_id")
    op.execute("DROP TRIGGER IF EXISTS gateway_presence_keys_guard ON gateway_presence_keys")
    op.execute("DROP FUNCTION IF EXISTS gateway_presence_keys_guard()")
    op.drop_table("gateway_presence_nonces")
    op.drop_table("gateway_presence_keys")
    op.execute("DROP FUNCTION IF EXISTS gateway_presence_point_ok(bytea)")
