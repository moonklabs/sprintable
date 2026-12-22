"""story 5225 — an organization that was moved is read-only on the old server, and the DATABASE refuses it: every carried table (AC7), every way a row can change (AC1), nobody else's rows (AC3), and nothing
left after the switch is off (AC6)."""
from __future__ import annotations

import os
import pathlib
import re
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.services import moved_org as M
from tests.moved_org_database import moved_database, moved_database_without_payment_attempts, own_database  # noqa: F401 (fixtures)
from tests.test_5154_org_export_realdb import _seed_org

pytestmark = [pytest.mark.skipif(not (os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")), reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"),
              pytest.mark.timeout(180)]  # (the file makes a database of its own first: every table of the app)
NEW = "https://team.example.com"


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _refused(eng, sql: str, **params) -> bool:
    """is this statement refused with the switch's own code? (always rolled back)"""
    async with eng.connect() as c:
        tx = await c.begin()
        try:
            await c.execute(text(sql), params)
            return False
        except DBAPIError as e:
            said = M.refusal_of(e)
            assert said is not None, f"another error: {e.orig}"
            assert said["code"] == "ORG_MOVED" and said["moved_to"] == NEW
            return True
        finally:
            await tx.rollback()


@pytest.mark.anyio
async def test_the_ways_a_row_changes_without_naming_it_and_the_ones_that_change_nothing(moved_database):
    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
        await M.switch_on(eng, a["org"], NEW)
        no = lambda sql, **p: _refused(eng, sql, **p)  # noqa: E731
        # AC1 — refused
        assert await no("DELETE FROM users WHERE id = :u", u=a["user"])  # the database itself empties members.user_id (ON DELETE SET NULL)
        assert await no("UPDATE stories SET title = 'x'")  # one statement over everybody's rows
        assert await no("WITH n AS (INSERT INTO conversation_messages (id, conversation_id, content, mentioned_ids, reply_count) VALUES (gen_random_uuid(), CAST(:c AS uuid), 'x', '{}', 0) RETURNING id) SELECT * FROM n", c=a["conv"])
        assert await no("UPDATE conversation_messages SET conversation_id = :c WHERE id = :m", c=a["conv"], m=b["msg1"])  # another organization's row carried in
        assert await no("UPDATE conversation_messages SET conversation_id = :c WHERE id = :m", c=b["conv"], m=a["msg1"])  # and ours carried out
        assert await no("UPDATE stories SET org_id = :o WHERE id = :s", o=b["org"], s=a["story"])
        assert await no("DELETE FROM conversations WHERE id = :c", c=a["conv"])
        # AC2 · AC3 — not refused
        assert not await no("SELECT * FROM stories WHERE org_id = :o", o=a["org"])
        assert not await no("UPDATE users SET last_org_id = :o WHERE id = :u", o=a["org"], u=a["user"])  # signing in
        assert not await no("DELETE FROM agent_api_keys WHERE id = :k", k=a["key"])  # a table that did not travel
        assert not await no("UPDATE stories SET title = 'x' WHERE id = :s", s=uuid.uuid4())  # no row matches
        assert not await no("INSERT INTO stories SELECT * FROM stories WHERE id = :s ON CONFLICT DO NOTHING", s=a["story"])
        assert not await no("UPDATE stories SET title = 'x' WHERE id = :s", s=b["story"])
        assert not await no("DELETE FROM users WHERE id = :u", u=b["user"])


def test_a_row_that_names_only_its_parent_looks_up_that_one_parent():
    """asked of every row anybody writes: «is the parent among all of the organization's» read 10 000 conversations for each message (0.5 ms at our size)"""
    from app.services.org_transfer.registry import CHILD, TABLES

    children = [t for t in M.refused_tables() if TABLES[t].kind == CHILD]
    assert "conversation_messages" in children and "retro_votes" in children
    for t in children:
        asked = M._row_is_the_organizations(t, uuid.UUID(int=1), "new")
        col, parent = TABLES[t].via
        assert f'public.{parent}.id = "new"."{col}"' in asked and " IN (" not in asked, asked


@pytest.mark.anyio
@pytest.mark.parametrize("database", ["moved_database", "moved_database_without_payment_attempts"])
async def test_it_is_not_turned_on_while_the_organization_is_charged_here(database, request):
    """the billing jobs go on for an organization that left: the command says what there is and changes nothing, unless the caller says that the charges go on. Nothing to charge = turned on as ever.
    The same on a server without payment attempts (`main`): its subscriptions, checkouts and orders are asked about, and nothing fails for the table and the column it does not have"""
    from datetime import datetime, timedelta, timezone

    from app.core.database import Base
    from app.services.org_transfer.commands import moved_on_command

    T, now = Base.metadata.tables, datetime.now(timezone.utc)
    url = request.getfixturevalue(database)
    attempts = database == "moved_database" and "billing_payment_attempts" in T  # (`main` has not even the model)
    attempt = {"kind": "renewal", "tier": "team", "stage": "received"}
    order = {"amount_minor": 1000, "currency": "krw"}
    charged = [
        ("a subscription (team, active", "org_subscriptions", {"tier": "team", "status": "active", "current_period_end": now + timedelta(days=9)}),
        ("a subscription (team, past_due", "org_subscriptions", {"tier": "team", "status": "past_due"}),
        ("checkout(s)", "org_subscriptions", {"tier": "free", "status": "pending", "checkout_claimed_at": now}),
        ("payment(s)", "billing_payment_attempts", {**attempt, "status": "processing"}),
        ("payment(s)", "billing_payment_attempts", {**attempt, "status": "failed", "next_check_at": now}),
        ("refund(s)", "billing_payment_attempts", {**attempt, "status": "voided", "refund_status": "pending"}),
        ("order(s)", "billing_orders", {**order, "status": "failed"}),
        ("order(s)", "billing_orders", {**order, "status": "pending"}),
    ]
    nothing = [
        ("org_subscriptions", {"tier": "free", "status": "active"}),
        ("org_subscriptions", {"tier": "team", "status": "canceled"}),
        ("org_subscriptions", {"tier": "free", "status": "pending", "checkout_claimed_at": now - timedelta(hours=1)}),
        ("billing_payment_attempts", {**attempt, "status": "succeeded"}),
        ("billing_orders", {**order, "status": "confirmed"}),
    ]
    if attempts:  # an order of a payment attempt is the attempt's: it is not charged again by itself
        nothing[3][1]["id"] = its = uuid.uuid4()
        nothing.append(("billing_orders", {**order, "status": "failed", "payment_attempt_id": its}))
    else:
        charged, nothing = ([row for row in rows if "billing_payment_attempts" not in row] for rows in (charged, nothing))
    tables = ["org_subscriptions", "billing_orders", *(["billing_payment_attempts"] if attempts else [])]
    async with own_database(url) as eng:
        async with eng.connect() as c:
            assert (await c.execute(text("SELECT to_regclass('public.billing_payment_attempts') IS NOT NULL"))).scalar_one() is attempts
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")

        async def turn_on(rows, **more):
            """with these rows of billing: the answer, and whether it is on"""
            async with eng.begin() as c:
                for table, values, whose in rows:
                    await c.execute(T[table].insert().values(org_id=whose["org"], **{"id": uuid.uuid4(), **values}, **({} if table == "org_subscriptions" else {"order_id": uuid.uuid4().hex})))
            said = await moved_on_command(eng, org=str(a["org"]), moved_to=NEW, **more)
            async with eng.begin() as c:
                on = bool(await M.moved_orgs(c))
                for table in tables:
                    await c.execute(T[table].delete())
            if on:
                await M.switch_off(eng, a["org"])
            assert said.ok is on
            return said

        for says, table, values in charged:
            said = await turn_on([(table, values, a)])
            assert not said.ok and says in said.summary and "--billing-continues" in said.summary, (says, said.summary)
        said = await turn_on([(charged[0][1], charged[0][2], a)], billing_continues=True)
        assert said.ok and any("goes on being charged" in n for n in said.notes)
        # nothing of its own that is charged: its own ended rows, and everything another organization has under way
        others = {t: v for _, t, v in reversed(charged)}
        for values in (v for t, v in nothing if t == "org_subscriptions"):
            said = await turn_on([("org_subscriptions", values, a), *((t, v, a) for t, v in nothing if t != "org_subscriptions"), *((t, v, b) for t, v in others.items())])
            assert said.ok and not any("billing" in n for n in said.notes), said.summary


@pytest.mark.anyio
async def test_off_leaves_nothing_on_again_moves_the_address_and_a_table_that_lost_the_switch_is_named(moved_database, tmp_path):
    import io
    import json

    from app.services.org_transfer.__main__ import run

    async def cli(eng, *argv: str) -> tuple[int, dict]:
        out = io.StringIO()
        code = await run([*argv, "--json"], eng, out)
        return code, json.loads(out.getvalue())

    left = "SELECT (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal) + (SELECT count(*) FROM pg_proc WHERE proname LIKE 'moved\\_org%')"
    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a = await _seed_org(c, "moved")
            before = (await c.execute(text(left))).scalar_one()
            slug = (await c.execute(text("SELECT slug FROM organizations WHERE id = :i"), {"i": a["org"]})).scalar_one()
        assert (await cli(eng, "moved", "on", "nobody", "--to", NEW))[0] == 2
        assert (await cli(eng, "moved", "on", slug, "--to", "ftp://x"))[0] == 2
        assert (await cli(eng, "moved", "off", slug))[0] == 2
        async with eng.connect() as c:
            assert (await c.execute(text(left))).scalar_one() == before  # a refused command changed nothing
        assert (await cli(eng, "moved", "on", slug, "--to", "https://old.example.com"))[0] == 0
        assert (await cli(eng, "moved", "on", slug, "--to", NEW + "/"))[0] == 0  # again, with the right address
        async with eng.connect() as c:
            state = await M.moved_orgs(c)
            assert {i: m.moved_to for i, m in state.items()} == {a["org"]: NEW}
            assert (await M.moved_org(c, a["org"])).moved_to == NEW and await M.moved_org(c, uuid.uuid4()) is None
        async with eng.begin() as c:
            await c.exec_driver_sql(f"DROP TRIGGER moved_org_{a['org'].hex}_insert ON stories")
            await c.exec_driver_sql(f"DROP TRIGGER moved_org_{a['org'].hex}_update ON stories")
            await c.exec_driver_sql(f"DROP TRIGGER moved_org_{a['org'].hex}_delete ON stories")
        code, said = await cli(eng, "moved", "status")
        assert code == 0 and any("stories" in n and "NOT refused" in n for n in said["notes"])
        assert (await cli(eng, "moved", "off", slug))[0] == 0
        async with eng.connect() as c:
            assert (await c.execute(text(left))).scalar_one() == before


@pytest.mark.anyio
async def test_a_table_in_use_turns_nothing_and_says_to_try_again(moved_database, monkeypatch):
    monkeypatch.setattr(M, "LOCK_TIMEOUT", "300ms")
    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a = await _seed_org(c, "moved")
        async with eng.connect() as busy:
            tx = await busy.begin()
            await busy.execute(text("SELECT 1 FROM tasks LIMIT 1"))
            with pytest.raises(M.MovedOrgError, match="run the command again") as e:
                await M.switch_on(eng, a["org"], NEW)
            assert e.value.problem == "locked"
            await tx.rollback()
        async with eng.connect() as c:
            assert a["org"] not in await M.moved_orgs(c)
            assert (await c.execute(text("SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal"))).scalar_one() == 0


_VALUE = {"uuid": "gen_random_uuid()", "int8": "1", "int4": "1", "int2": "1", "text": "'x'", "varchar": "'x'", "bpchar": "'x'", "date": "current_date", "timestamptz": "now()", "bool": "false", "bytea": "''::bytea"}


@pytest.mark.anyio
async def test_a_migration_passes_through_the_real_env_and_nothing_else_does(moved_database, tmp_path, monkeypatch):
    """a deploy of the old server while the switch is on: the repository's own alembic/env.py runs a migration that fills every row; the same statement from anybody else is refused, before and after"""
    import asyncio
    import shutil

    from alembic import command
    from alembic.config import Config

    here = pathlib.Path(__file__).resolve().parents[1]
    (tmp_path / "versions").mkdir()
    shutil.copy(here / "alembic" / "env.py", tmp_path / "env.py")
    (tmp_path / "versions" / "m1.py").write_text(
        "from alembic import op\nrevision = 'm1'\ndown_revision = None\n"
        "def upgrade():\n    op.execute(\"UPDATE stories SET title = 'filled'\")\n    op.execute(\"UPDATE conversation_messages SET content = 'filled'\")\n", encoding="utf-8")
    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a = await _seed_org(c, "moved")
        await M.switch_on(eng, a["org"], NEW)
        every_row = ("UPDATE stories SET title = 'x'", "UPDATE conversation_messages SET content = 'x'")  # (one table that says its organization, one that says only its parent)

        async def refused() -> list[bool]:
            out = []
            for sql in every_row:
                async with eng.connect() as c:
                    try:
                        await c.exec_driver_sql(sql)
                        out.append(False)
                    except DBAPIError as e:
                        out.append(M.refusal_of(e) is not None)
            return out

        assert await refused() == [True, True]
        cfg = Config()
        cfg.set_main_option("script_location", str(tmp_path))
        monkeypatch.setenv("ALEMBIC_DATABASE_URL", moved_database.set(drivername="postgresql+psycopg2").render_as_string(hide_password=False))
        await asyncio.to_thread(command.upgrade, cfg, "head")
        async with eng.connect() as c:
            assert (await c.execute(text("SELECT title FROM stories WHERE id = :s"), {"s": a["story"]})).scalar_one() == "filled"
        assert await refused() == [True, True]
        async with eng.begin() as c:
            await c.exec_driver_sql("DROP TABLE alembic_version")


def test_a_migration_written_out_as_sql_says_it_is_one_too():
    """`alembic upgrade --sql`: the script is run by hand later, and must pass where the migration itself would"""
    import subprocess
    import sys

    root = pathlib.Path(__file__).resolve().parents[1]
    env = {**os.environ, "DATABASE_URL": "postgresql+asyncpg://nobody@localhost/none", "ALEMBIC_DATABASE_URL": "postgresql+psycopg2://nobody@localhost/none"}
    out = subprocess.run([sys.executable, "-m", "alembic", "upgrade", "0523:0524", "--sql"], cwd=root, env=env, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr[-600:]
    assert f"SET {M.MIGRATION_SETTING} = 'on'" in out.stdout.split("-- Running upgrade")[0]


@pytest.mark.parametrize("address", ["https://例え.example", "https://team.example.com/\n", "https://a:b@team.example.com", "team.example.com", "https://team.example.com?x=1", "https://team.example.com/$moved$"])
def test_an_address_nobody_could_open_is_refused_with_words(address):
    with pytest.raises(M.MovedOrgError) as e:
        M.check_address(address + ("x" if address.endswith("\n") else ""))
    assert e.value.problem == "bad_address"


def test_only_the_migrations_say_they_are_one():
    """whoever sets it writes through the block: only alembic/env.py may (moved_org.py defines the name and reads it). Every kind of file that can reach the database is read"""
    root = pathlib.Path(__file__).resolve().parents[2]
    kinds = {".py", ".sql", ".sh", ".yml", ".yaml", ".toml", ".ini"}
    files = [p for d in ("backend/app", "backend/alembic", "backend/ee", "backend/sprintable_mcp", "backend/scripts", "deploy", "scripts", ".github") for p in (root / d).rglob("*") if p.suffix in kinds and p.is_file()]
    files += [p for p in (root / "backend").glob("*") if p.suffix in kinds]
    says = {str(p.relative_to(root)) for p in files if re.search(r"MIGRATION_SETTING|sprintable\.migration\b", p.read_text(encoding="utf-8", errors="replace"))}
    assert len(files) > 1000 and says == {"backend/app/services/moved_org.py", "backend/alembic/env.py"}
    reads = (root / "backend/app/services/moved_org.py").read_text(encoding="utf-8")
    assert "set_config" not in reads and not re.search(r"SET (LOCAL |SESSION )?\{?(MIGRATION_SETTING|sprintable)", reads)


@pytest.mark.anyio
async def test_every_table_that_travels_refuses_an_insert_an_update_and_a_delete_of_the_moved_organizations_rows(moved_database):
    """AC7: driven by the transfer tool's own list — a carried table that is new tomorrow is written to here without anybody adding it"""
    from app.core.database import Base
    from app.services.org_transfer.registry import CHILD, ROOT, TABLES

    # (last in the file: it takes the constraints of the file's database away)
    tables = M.refused_tables()
    assert len(tables) >= 120
    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            # only the switch is under test: nothing else of the schema may refuse (or need) anything
            for t, n in (await c.execute(text("SELECT conrelid::regclass::text, quote_ident(conname) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype = 'f'"))).all():
                await c.exec_driver_sql(f"ALTER TABLE {t} DROP CONSTRAINT {n}")
            for t, n in (await c.execute(text("SELECT conrelid::regclass::text, quote_ident(conname) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype = 'c' AND conrelid <> 0"))).all():
                await c.exec_driver_sql(f"ALTER TABLE {t} DROP CONSTRAINT {n}")
            for t, n in (await c.execute(text("SELECT conrelid::regclass::text, quote_ident(conname) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('u','x')"))).all():
                await c.exec_driver_sql(f"ALTER TABLE {t} DROP CONSTRAINT {n}")
            for n in (await c.execute(text("SELECT i.indexrelid::regclass::text FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid WHERE c.relnamespace = 'public'::regnamespace AND i.indisunique AND NOT i.indisprimary"))).scalars().all():
                await c.exec_driver_sql(f"DROP INDEX {n}")
            pk = {t: {k.name for k in Base.metadata.tables[t].primary_key} for t in tables}
            types: dict[str, dict[str, str]] = {}
            for t, col, typ, nn in (await c.execute(text(
                "SELECT c.relname, a.attname, y.typname, a.attnotnull AND a.attidentity = '' FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_type y ON y.oid = a.atttypid "
                "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND a.attnum > 0 AND NOT a.attisdropped"))).all():
                types.setdefault(t, {})[col] = typ
                if nn and t in pk and col not in pk[t]:
                    await c.exec_driver_sql(f'ALTER TABLE "{t}" ALTER COLUMN "{col}" DROP NOT NULL')
        org, other = uuid.uuid4(), uuid.uuid4()
        rows: dict[tuple[str, uuid.UUID], str] = {}

        async def put(conn, t: str, o: uuid.UUID, row_id: str) -> None:
            """one row of `t` that belongs to `o` (a child under the row of its parent that belongs to `o`)"""
            spec = TABLES[t]
            vals = {k: _VALUE[types[t][k]] for k in pk[t]}
            if "id" in vals and types[t]["id"] == "uuid":
                vals["id"] = f"'{row_id}'"
            if spec.kind == ROOT:
                vals["id"] = f"'{o}'"
            elif spec.kind == CHILD:
                vals[spec.via[0]] = f"'{rows[(spec.via[1], o)]}'"
            else:
                vals["org_id"] = f"'{o}'"
            await conn.exec_driver_sql(f'INSERT INTO "{t}" (' + ", ".join(f'"{k}"' for k in vals) + ") VALUES (" + ", ".join(vals.values()) + ")")

        depth = lambda t: 0 if TABLES[t].kind != CHILD else 1 + depth(TABLES[t].via[1])  # noqa: E731
        order = sorted(tables, key=depth)
        async with eng.begin() as c:
            for o in (org, other):
                for t in order:
                    rows[(t, o)] = str(uuid.uuid4())
                    await put(c, t, o, rows[(t, o)])
        _, n = await M.switch_on(eng, org, NEW)
        assert n == len(tables)

        from app.services.org_transfer.exporter import table_where

        leaks: list[str] = []
        blocked_others: list[str] = []
        for t in order:
            some = sorted(types[t])[0]
            for o, out in ((org, leaks), (other, blocked_others)):
                where = str(table_where(t, o).compile(dialect=eng.dialect, compile_kwargs={"literal_binds": True}))
                for what in ("insert", "update", "delete"):
                    async with eng.connect() as c:
                        tx = await c.begin()
                        try:
                            if what == "insert":
                                # a new row beside the old one (`organizations`: the organization itself made again)
                                if TABLES[t].kind == ROOT or not (pk[t] == {"id"} and types[t]["id"] == "uuid"):
                                    await c.exec_driver_sql(f'ALTER TABLE "{t}" DISABLE TRIGGER USER')
                                    await c.exec_driver_sql(f'DELETE FROM "{t}" WHERE {where}')
                                    await c.exec_driver_sql(f'ALTER TABLE "{t}" ENABLE TRIGGER USER')
                                await put(c, t, o, str(uuid.uuid4()))
                            elif what == "update":
                                assert (await c.exec_driver_sql(f'UPDATE "{t}" SET "{some}" = "{some}" WHERE {where}')).rowcount == 1
                            else:
                                assert (await c.exec_driver_sql(f'DELETE FROM "{t}" WHERE {where}')).rowcount == 1
                            refused = False
                        except DBAPIError as e:
                            refused = M.refusal_of(e) is not None
                            assert refused, f"{what} {t}: {e.orig}"
                        finally:
                            await tx.rollback()
                    if refused != (o == org):
                        out.append(f"{what} {t}")
        assert leaks == [], "a write to the moved organization went through"
        assert blocked_others == [], "another organization's write was refused"
