"""[SID:5153 · connect step C2] alembic 0519 — the data step and the CHECKs it leaves — on a real database that is built revision by revision (the pattern of test_4888).

A fresh database is built to 0518 (where 10c-1's sessions, made without a signature, could still be live), rows are laid down the way 10c-1's exchange left them, then `alembic upgrade 0519` / `downgrade 0518` / `upgrade 0519`:
  · a live session whose proof is `none` is REVOKED by the upgrade; a `none` session that was already revoked keeps its first revocation time; nothing is deleted;
  · after the upgrade the database itself refuses a live `none` row (also by omission: the column default is `none`), an unknown proof, and turning a signed session back into an unsigned live one;
  · the downgrade keeps the rows (the signed one becomes a revoked `none` record) and the next upgrade works.
Reverted (no UPDATE in 0519, or a CHECK without `proof <> 'none' OR revoked_at IS NOT NULL`) this test fails on the row or the refusal it names.
The foreign keys are not what is tested here: the rows are laid down with `session_replication_role = replica` (the parents are not built).
"""
from __future__ import annotations

import uuid

import pytest

from tests.test_4873_migration_lock_timeout import _REAL_DB_URL, _admin_and_dsn, _alembic, _may_create_databases, _revision

_COLS = "id, token_hash, pipe_id, org_id, member_id, phone_key_id, setup_id, pairing_id, pairing_generation, device_generation, created_at, expires_at"


def _row(n: int, proof: str | None, revoked: str) -> str:
    ids = ", ".join(f"'{uuid.uuid4()}'" for _ in range(5))
    proof_col, proof_val = (", proof", f", '{proof}'") if proof is not None else ("", "")
    return (f"INSERT INTO wp_sessions ({_COLS}, revoked_at{proof_col}) VALUES (gen_random_uuid(), decode(repeat('{n:02x}', 32), 'hex'), decode(repeat('{n:02x}', 16), 'hex'), {ids}, 0, 0, now(), now() + interval '30 minutes', {revoked}{proof_val})")


@pytest.mark.timeout(900)
@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
def test_the_migration_revokes_every_live_session_made_without_a_signature_and_the_database_keeps_it_that_way():
    import psycopg2

    if not _may_create_databases():
        pytest.skip("the test role may not create databases")

    name = f"t5153w_{uuid.uuid4().hex[:9]}"
    admin_url, fresh_url = _admin_and_dsn(name)
    admin = psycopg2.connect(admin_url.render_as_string(hide_password=False), connect_timeout=15)
    admin.autocommit = True
    fresh_dsn = fresh_url.set(drivername="postgresql").render_as_string(hide_password=False)
    sqlalchemy_url = fresh_url.render_as_string(hide_password=False)
    try:
        with admin.cursor() as cur:
            cur.execute(f'CREATE DATABASE "{name}"')
        built = _alembic(sqlalchemy_url, "upgrade", "0518", timeout=600)
        assert built.returncode == 0, (built.stdout + built.stderr)[-1500:]
        assert _revision(fresh_dsn) == "0518"

        def run(sql: str, *, fetch: bool = False):
            c = psycopg2.connect(fresh_dsn, connect_timeout=15)
            try:
                with c, c.cursor() as cur:
                    cur.execute("SET session_replication_role = replica")  # (no parent rows are built here)
                    cur.execute(sql)
                    return cur.fetchall() if fetch else None
            finally:
                c.close()

        def state():
            return {bytes(r[0]).hex()[:2]: (r[1], r[2], r[3]) for r in run("SELECT token_hash, proof, revoked_at IS NOT NULL, revoked_at FROM wp_sessions", fetch=True)}

        run(_row(1, "none", "NULL"))  # live, made without a signature: what 10c-1 could make
        run(_row(2, "none", "now() - interval '1 day'"))  # already revoked, a day ago
        run(_row(3, "none", "NULL"))
        before = state()
        assert before["01"][1] is False and before["02"][1] is True and before["03"][1] is False
        up = _alembic(sqlalchemy_url, "upgrade", "0519", timeout=300)
        assert up.returncode == 0, (up.stdout + up.stderr)[-1500:]
        assert _revision(fresh_dsn) == "0519"
        after = state()
        assert len(after) == 3, "nothing is deleted"
        assert all(proof == "none" and revoked for proof, revoked, _at in after.values()), "every `none` session is revoked now"
        assert after["02"][2] == before["02"][2], "a session that was revoked already keeps its first revocation time"

        # the CHECKs: no live `none` row (by value or by omission), no unknown proof, no way back from signed to unsigned-and-live; a signed session and a revoked `none` record are fine
        for sql, word in ((_row(4, "none", "NULL"), "none_is_void"), (_row(5, None, "NULL"), "none_is_void"), (_row(6, "signed", "NULL"), "ck_wp_sessions_proof")):
            with pytest.raises(psycopg2.errors.CheckViolation, match=word):
                run(sql)
        run(_row(7, "sig_v1", "NULL"))
        run(_row(8, "none", "now()"))
        with pytest.raises(psycopg2.errors.CheckViolation, match="none_is_void"):
            run("UPDATE wp_sessions SET proof = 'none' WHERE proof = 'sig_v1'")
        with pytest.raises(psycopg2.errors.CheckViolation, match="none_is_void"):
            run("UPDATE wp_sessions SET revoked_at = NULL WHERE proof = 'none'")  # un-revoking an unsigned session

        down = _alembic(sqlalchemy_url, "downgrade", "0518", timeout=300)
        assert down.returncode == 0, (down.stdout + down.stderr)[-1500:]
        assert _revision(fresh_dsn) == "0518"
        back = state()
        assert len(back) == 5 and back["07"] == ("none", True, back["07"][2]), "the signed session ends as a revoked record when the step that made it is gone"
        again = _alembic(sqlalchemy_url, "upgrade", "0519", timeout=300)
        assert again.returncode == 0, (again.stdout + again.stderr)[-1500:]
        assert _revision(fresh_dsn) == "0519" and len(state()) == 5
    finally:
        with admin.cursor() as cur:
            cur.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
            cur.execute(f'DROP DATABASE IF EXISTS "{name}"')
        admin.close()
