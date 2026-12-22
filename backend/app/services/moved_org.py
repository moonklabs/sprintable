"""story 5225 — an organization that was MOVED to another server is read-only here: a write to a row that travelled is refused IN THE DATABASE, whoever makes it (a person, an agent, a job, a
webhook, hand-written SQL, a foreign key's own ON DELETE SET NULL).

What is refused = what was carried: the tables and the row conditions are the transfer tool's own (`org_transfer.registry.TABLES`, `exporter.table_where`) — never a second list. NOT refused: the tables a
bundle leaves behind (sessions, presence, queues, keys, billing — EXCLUDE) and the two carried kinds that are not one organization's: `users` (a person signs in, and may belong to others) and
`role_templates` (every organization's).

The switch is the triggers themselves, made and dropped by one command (`python -m app.services.org_transfer moved on|off|status`), in one transaction. No table, no column, no migration: the transfer
refuses two servers whose schema versions differ, so this must not make one. The function `moved_org_<org id>` that the triggers call carries, as its comment, where the organization went — everything
else that must know (the refusal's words, the notice on the screen, the jobs that skip) reads THAT (`moved_orgs`), so there is one state and it cannot disagree with itself. A database restored from a dump
taken while the switch was on brings it along, and the same command shows and drops it there.

A write that would change nothing (no row matches · ON CONFLICT DO NOTHING) is not refused: the triggers are AFTER … FOR EACH ROW. TRUNCATE by hand is not caught (nothing in the app truncates).

A MIGRATION passes, and nothing else does: a deploy of this server must be able to fill a new column of every row, and turning the switch off for it would let people's writes in meanwhile. `alembic/env.py`
says so on its own connection (`MIGRATION_SETTING`), and the triggers read it. (What a migration cannot do while it is on: change the TYPE of a column the triggers' conditions name — `org_id` and the
like; Postgres refuses that by itself. A table a migration ADDS holds no switch until `moved on` is run again: `moved status` names it.)
"""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import Table, Text, cast, column, event, func, literal, literal_column, select, table, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import Engine
from sqlalchemy.exc import DBAPIError, PendingRollbackError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession
from sqlalchemy.sql.util import ClauseAdapter

#: the SQLSTATE of the refusal — a class of our own (postgres and its extensions use none that starts with «S5»)
MOVED_SQLSTATE = "S5225"
MOVED_CODE = "ORG_MOVED"
MOVED_STATUS = 423  # Locked: the thing is there and may be read, it does not take a change. Not 401 / 403 (clients sign out or ask for rights on those), not 409 (clients retry it)
LOCK_TIMEOUT = "5s"
MIGRATION_SETTING = "sprintable.migration"  # set to «on» by alembic/env.py for its session, and by nothing else
_LOCK_REFUSED = frozenset({"55P03", "40P01", "57014"})  # lock_not_available · deadlock_detected · the statement's own time ran out
_NAME = re.compile(r"^moved_org_([0-9a-f]{32})$")
_NOT_ONE_ORGANIZATIONS = frozenset({"users", "referenced"})  # registry kinds


@dataclass(frozen=True)
class MovedOrg:
    org_id: uuid.UUID
    moved_to: str
    since: str


class MovedOrgError(RuntimeError):
    """the switch was not turned: nothing was changed (`problem`: a closed word — `no_org` · `no_table` · `bad_address` · `locked` · `sending` · `billing` · `not_on`)"""

    def __init__(self, problem: str, message: str):
        super().__init__(message)
        self.problem = problem


def check_address(moved_to: str) -> str:
    """the address of the new server, as people and agents will read it: an http(s) address with a host, no user name, no query"""
    s = moved_to.strip()
    try:
        u = urlsplit(s)
        good = u.scheme in ("http", "https") and bool(u.hostname) and u.username is None and u.password is None and not u.query and not u.fragment
    except ValueError:
        good = False
    if not good or len(s) > 300 or not s.isascii() or not s.isprintable() or any(c in s for c in " '\"\\<>$"):
        raise MovedOrgError("bad_address", "the new address must be an http(s) address without a user name, a query or a space, in plain letters (a name in other letters: its xn-- form), e.g. https://team.example.com")
    return s.rstrip("/")


# ── what is refused ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────


def refused_tables() -> list[str]:
    """the tables a moved organization's rows are held in: every carried table but the two kinds that are not one organization's"""
    from app.services.org_transfer.exporter import carried_tables
    from app.services.org_transfer.registry import TABLES

    return [t for t in carried_tables() if TABLES[t].kind not in _NOT_ONE_ORGANIZATIONS]


def _belongs(table_name: str, row: Any, org_id: uuid.UUID) -> Any:
    """`table_where` of the transfer tool, asked of ONE row. A row that names only its parent: that one parent is looked up by its id. (`table_where` itself says «the parent is among all of the organization's», which is
    right for reading a whole table; asked for every written row it would read all of the organization's conversations for each message of anybody)"""
    from app.core.database import Base
    from app.services.org_transfer.exporter import table_where
    from app.services.org_transfer.registry import CHILD, TABLES

    spec = TABLES[table_name]
    if spec.kind != CHILD:
        return ClauseAdapter(row).traverse(table_where(table_name, org_id))
    assert spec.via is not None
    col, parent_name = spec.via
    named = row.c[col] if isinstance(row, Table) else literal_column(f'"{row.name}"."{col}"')  # (the trigger's row is no table to select from)
    parent = Base.metadata.tables[parent_name]
    return select(literal(1)).select_from(parent).where(parent.c.id == named, _belongs(parent_name, parent, org_id)).correlate_except(parent).exists()


def _row_is_the_organizations(table: str, org_id: uuid.UUID, record: str) -> str:
    """… said of the row of a trigger (`new` / `old`) — SQL text"""
    from app.core.database import Base
    from app.services.org_transfer import exporter  # noqa: F401 (every model is known after this)

    cond = _belongs(table, Base.metadata.tables[table].alias(record), org_id)
    return str(cond.compile(dialect=postgresql.dialect(), schema_translate_map={None: "public"}, render_schema_translate=True, compile_kwargs={"literal_binds": True}))


def _marker(org_id: uuid.UUID) -> str:
    return f"moved_org_{org_id.hex}"


def _child_function(org_id: uuid.UUID, table: str) -> str:
    return f"{_marker(org_id)}_{hashlib.sha256(table.encode()).hexdigest()[:8]}"  # (a table's own name would pass the 63 bytes of an identifier)


def refusal_words(org: MovedOrg) -> str:
    """what an agent, a program or a log reads. Written to be enough on its own: what happened, that trying again does not help, and where to write instead"""
    return (f"This workspace was moved to {org.moved_to}. This server keeps it read-only: nothing was saved, and trying again here will not work. "
            f"Connect to {org.moved_to} (with a key issued there) and write there.")


def refusal_answer(org: MovedOrg) -> dict[str, str]:
    """the `error` object of a refused write"""
    return {"code": MOVED_CODE, "message": refusal_words(org), "moved_to": org.moved_to, "org_id": str(org.org_id)}


def _literal(value: str) -> str:
    if "\\" in value or "\x00" in value:
        raise ValueError("not a plain text")
    return "'" + value.replace("'", "''") + "'"


def switch_on_statements(org: MovedOrg) -> list[str]:
    """the DDL that turns it on, in order (the locks and the removal of an earlier one are the caller's)"""
    from app.services.org_transfer.registry import CHILD, TABLES

    fact = json.dumps({"org_id": str(org.org_id), "moved_to": org.moved_to, "since": org.since})
    migrating = f"IF current_setting('{MIGRATION_SETTING}', true) = 'on' THEN RETURN NULL; END IF;"
    refuse = f"RAISE EXCEPTION USING ERRCODE = '{MOVED_SQLSTATE}', MESSAGE = {_literal(refusal_words(org))}, DETAIL = {_literal(fact)};"
    marker = _marker(org.org_id)
    out = [
        f"CREATE FUNCTION public.{marker}() RETURNS trigger LANGUAGE plpgsql AS $moved$ BEGIN {migrating} {refuse} END $moved$",
        f"COMMENT ON FUNCTION public.{marker}() IS {_literal(fact)}",
    ]
    for table in refused_tables():
        new, old = (_row_is_the_organizations(table, org.org_id, r) for r in ("new", "old"))
        if TABLES[table].kind == CHILD:
            # the row says only its parent: the parent is looked up, which a trigger's WHEN cannot do
            fn = _child_function(org.org_id, table)
            out.append(
                f"CREATE FUNCTION public.{fn}() RETURNS trigger LANGUAGE plpgsql AS $moved$ BEGIN {migrating} "
                f"IF TG_OP <> 'DELETE' THEN IF {new} THEN {refuse} END IF; END IF; "
                f"IF TG_OP <> 'INSERT' THEN IF {old} THEN {refuse} END IF; END IF; RETURN NULL; END $moved$"
            )
            out.append(f'CREATE TRIGGER {marker} AFTER INSERT OR UPDATE OR DELETE ON public."{table}" FOR EACH ROW EXECUTE FUNCTION public.{fn}()')
            continue
        for op, when in (("insert", new), ("update", f"{new} OR {old}"), ("delete", old)):
            out.append(f'CREATE TRIGGER {marker}_{op} AFTER {op.upper()} ON public."{table}" FOR EACH ROW WHEN ({when}) EXECUTE FUNCTION public.{marker}()')
    return out


# ── the switch ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

_FUNCTIONS = r"p.pronamespace = 'public'::regnamespace AND left(p.proname, 42) = :marker"


def _sqlstate(exc: BaseException) -> str | None:
    from app.services.org_transfer.importer import _sqlstate as read

    return read(exc)


async def _present_tables(conn: AsyncConnection) -> list[str]:
    have = set((await conn.execute(text("SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')"))).scalars())
    return sorted(have)


async def _drop(conn: AsyncConnection, org_id: uuid.UUID) -> int:
    """everything of this organization's switch, found in the catalogs (not by a list: a table may have come or gone since). How many triggers there were"""
    marker = {"marker": _marker(org_id)}
    rows = (await conn.execute(text(
        "SELECT quote_ident(t.tgname), t.tgrelid::regclass::text FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE NOT t.tgisinternal AND " + _FUNCTIONS), marker)).all()
    for name, table in rows:
        await conn.exec_driver_sql(f"DROP TRIGGER {name} ON {table}")
    for fn in (await conn.execute(text("SELECT p.oid::regprocedure::text FROM pg_proc p WHERE " + _FUNCTIONS), marker)).scalars().all():
        await conn.exec_driver_sql(f"DROP FUNCTION {fn}")
    return len(rows)


async def _lock(conn: AsyncConnection, tables: list[str]) -> None:
    """all of them before anything is made, in one order, each waited for a short time: a switch that cannot be turned lets go of everything and says so — it never holds the server's writes while it waits on"""
    await conn.exec_driver_sql(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'")
    await conn.exec_driver_sql("SET LOCAL statement_timeout = '20s'")
    if tables:
        await conn.exec_driver_sql("LOCK TABLE " + ", ".join(f'public."{t}"' for t in tables) + " IN ACCESS EXCLUSIVE MODE")


def _not_now(exc: BaseException) -> MovedOrgError | None:
    if _sqlstate(exc) in _LOCK_REFUSED:
        return MovedOrgError("locked", "the tables are in use by something that did not finish in time — nothing was changed; run the command again")
    return None


def _sending() -> dict[str, tuple[str, float]]:
    """the tables whose rows say «a worker has this and may be sending it out right now» — the word, and for how many seconds after it was taken (the worker's own time: past it, the worker is dead by its own
    rule). A post, a newsletter and an ad are `publication_commands`. Not here: the few places that tell a webhook about something at once (an agent woken, a chat message). They save first and tell afterwards, so what
    they tell of was saved before the switch, and a save the switch refused is told to nobody; the same holds for a delivery that takes longer than its 45 seconds"""
    from app.services.background_jobs import LEASE_SECONDS
    from app.services.delivery_dispatcher import _CLAIM_TIMEOUT_SECONDS
    from app.services.publication_command import STUCK_IN_PROGRESS_THRESHOLD

    return {
        "publication_commands": ("in_progress", STUCK_IN_PROGRESS_THRESHOLD.total_seconds()),
        "background_jobs": ("in_progress", LEASE_SECONDS),
        "delivery_jobs": ("claimed", _CLAIM_TIMEOUT_SECONDS),
    }


async def _nothing_on_its_way_out(conn: AsyncConnection, org_id: uuid.UUID) -> None:
    """A worker takes its work, commits that, and only then sends. Turned on between the two, the switch would refuse the record of what still goes out: it is not turned on then. The tables are held against a
    new taking until this transaction ends, and a taking that waited on them sees the switch (`stays_here`)"""
    sending = _sending()
    await conn.exec_driver_sql("LOCK TABLE " + ", ".join(f'public."{t}"' for t in sorted(sending)) + " IN EXCLUSIVE MODE")
    for name, (word, seconds) in sending.items():
        left = (await conn.execute(text(
            f"SELECT ceil(extract(epoch FROM max(claimed_at) + make_interval(secs => :s) - clock_timestamp())) FROM public.{name} WHERE org_id = :i AND status = :w AND claimed_at > clock_timestamp() - make_interval(secs => :s)"),
            {"i": org_id, "w": word, "s": seconds})).scalar_one()
        if left is not None:
            raise MovedOrgError("sending", f"something of this organization is being sent out right now ({name}) — nothing was changed; run the command again in a minute. If this server's app is stopped, nothing is being sent any more: add --app-is-stopped (without it, a worker that died is given up after {int(left)} seconds)")


async def _nothing_is_charged(conn: AsyncConnection, org_id: uuid.UUID) -> None:
    """The billing jobs do not look at this switch and write only tables that are not carried: they go on charging an organization that left. Nobody may find that out from a card statement — so it is said here,
    in the terms of what those jobs pick (billing_scheduler: renewals, retries of a failed order, orders without an answer · billing_payment_attempt: attempts, refunds).

    A server may have no payment attempts at all: migration 0410 is empty on `main` (story 4391), so neither the table nor `billing_orders.payment_attempt_id` is there. Its jobs then pick every failed or unanswered
    order. The database is asked which of the two it has, and only what is there is counted."""
    from app.services.org_subscription_checkout import STALE_CLAIM_WINDOW

    at = {"i": org_id, "claimed": datetime.now(timezone.utc) - STALE_CLAIM_WINDOW}
    found = []
    # (a word this code does not know counts as alive; `pending` is a checkout, alive only as long as its claim)
    sub = (await conn.execute(text("SELECT tier, status, current_period_end FROM public.org_subscriptions WHERE org_id = :i AND tier <> 'free' AND status NOT IN ('canceled', 'cancelled', 'revoked', 'pending')"), at)).first()
    if sub is not None:
        found.append(f"a subscription ({sub.tier}, {sub.status}" + (f", its period ends {sub.current_period_end:%Y-%m-%d}" if sub.current_period_end else "") + ")")
    attempts, of_an_attempt = (await conn.execute(text(
        "SELECT to_regclass('public.billing_payment_attempts') IS NOT NULL, "
        "EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.billing_orders') AND attname = 'payment_attempt_id' AND NOT attisdropped)"))).one()
    for what, sql in (
        ("checkout(s) under way", "org_subscriptions WHERE org_id = :i AND checkout_claimed_at >= :claimed"),
        *((
            ("payment(s) in progress", "billing_payment_attempts WHERE org_id = :i AND (status = 'processing' OR (status IN ('failed', 'declined') AND next_check_at IS NOT NULL))"),
            ("refund(s) in progress", "billing_payment_attempts WHERE org_id = :i AND refund_status = 'pending'"),
        ) if attempts else ()),
        ("order(s) that are still charged again or looked up", "billing_orders WHERE org_id = :i AND status IN ('pending', 'failed')" + (" AND payment_attempt_id IS NULL" if of_an_attempt else "")),
    ):
        if n := (await conn.execute(text(f"SELECT count(*) FROM public.{sql}"), at)).scalar_one():
            found.append(f"{n} {what}")
    if found:
        raise MovedOrgError("billing", f"this organization still has billing on this server: {'; '.join(found)} — moving does not end it, it would go on being charged here. Nothing was changed. End it first; "
                                       "to turn this on all the same, knowing that the charges go on, add --billing-continues")


async def switch_on(engine: AsyncEngine, org_id: uuid.UUID, moved_to: str, *, now: datetime | None = None, app_is_stopped: bool = False, billing_continues: bool = False) -> tuple[MovedOrg, int]:
    """Make the organization read-only here. On already: made anew (a new address, or tables that came since). Returns the state and how many tables hold it.
    `app_is_stopped`: no worker of this server is alive, so what says it is being sent is not (a stop in the middle leaves such rows). `billing_continues`: the caller knows that its subscription and payments go on here."""
    org = MovedOrg(org_id, check_address(moved_to), (now or datetime.now(timezone.utc)).isoformat())
    try:
        async with engine.begin() as conn:
            have = await _present_tables(conn)
            tables = refused_tables()
            gone = sorted(set(tables) - set(have))
            if gone:
                raise MovedOrgError("no_table", f"this database has no table {', '.join(gone)} — run the app's migrations first; nothing was changed")
            await _lock(conn, sorted(tables))
            if (await conn.execute(text("SELECT 1 FROM public.organizations WHERE id = :i"), {"i": org_id})).first() is None:
                raise MovedOrgError("no_org", "no such organization on this server — nothing was changed")
            if not billing_continues:
                await _nothing_is_charged(conn, org_id)  # (after the lock on `organizations`: whoever makes a subscription holds that row first — org_billing_lock.py)
            if not app_is_stopped:
                await _nothing_on_its_way_out(conn, org_id)
            await _drop(conn, org_id)
            for sql in switch_on_statements(org):
                await conn.exec_driver_sql(sql)
    except MovedOrgError:
        raise
    except Exception as e:
        if (n := _not_now(e)) is not None:
            raise n from e
        raise
    return org, len(tables)


async def switch_off(engine: AsyncEngine, org_id: uuid.UUID) -> int:
    """Take it all away. How many triggers there were."""
    try:
        async with engine.begin() as conn:
            held = (await conn.execute(text(
                "SELECT DISTINCT c.relname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND " + _FUNCTIONS),
                {"marker": _marker(org_id)})).scalars().all()
            await _lock(conn, sorted(held))
            n = await _drop(conn, org_id)
            if n == 0 and not held:
                raise MovedOrgError("not_on", "this organization is not marked as moved on this server — nothing was changed")
            return n
    except MovedOrgError:
        raise
    except Exception as e:
        if (n := _not_now(e)) is not None:
            raise n from e
        raise


async def uncovered_tables(conn: AsyncConnection, org_id: uuid.UUID) -> list[str]:
    """carried tables of this server that do NOT hold the switch although it is on (a migration made them later): their rows could still be written"""
    held = set((await conn.execute(text(
        "SELECT DISTINCT c.relname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND " + _FUNCTIONS),
        {"marker": _marker(org_id)})).scalars())
    return sorted(set(refused_tables()) & set(await _present_tables(conn)) - held)


# ── who asks ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────


def _of_comment(name: str, comment: Any) -> MovedOrg | None:
    m = _NAME.match(name)
    if m is None:
        return None
    try:
        d = json.loads(comment)
        return MovedOrg(uuid.UUID(m.group(1)), str(d["moved_to"]), str(d["since"]))
    except (TypeError, ValueError, KeyError):  # the comment was lost or changed by hand: the rows are still refused, so it is still «moved» — where to is not known
        return MovedOrg(uuid.UUID(m.group(1)), "", "")


async def moved_orgs(db: AsyncSession | AsyncConnection) -> dict[uuid.UUID, MovedOrg]:
    """the organizations that are read-only on this server, now (the catalogs are read each time: there is no copy of this state to go stale)"""
    rows = (await db.execute(text(
        "SELECT p.proname, obj_description(p.oid, 'pg_proc') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname >= 'moved_org_' AND p.proname < 'moved_org`'"))).all()
    found = (_of_comment(n, c) for n, c in rows)
    return {m.org_id: m for m in found if m is not None}


async def moved_org(db: AsyncSession | AsyncConnection, org_id: uuid.UUID | str | None) -> MovedOrg | None:
    """is this organization read-only here? Asked BEFORE a write that would only be refused (a refused statement ends the whole transaction)"""
    if org_id is None:
        return None
    oid = org_id if isinstance(org_id, uuid.UUID) else uuid.UUID(str(org_id))
    row = (await db.execute(text(
        "SELECT p.proname, obj_description(p.oid, 'pg_proc') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = :marker"), {"marker": _marker(oid)})).first()
    return _of_comment(row[0], row[1]) if row else None


_PROC = table("pg_proc", column("proname"), column("pronamespace"), schema="pg_catalog")


def stays_here(org_id: Any) -> Any:
    """the condition «this row's organization was not moved», for the query a job picks its work with (`org_id`: the column that names the organization). A job must not start on a moved organization's row:
    what it sends would go out twice (the new server does it too), and the row it then writes is refused — in a statement over many organizations, together with everybody else's"""
    named = literal("moved_org_", Text) + func.replace(cast(org_id, Text), "-", "")
    return ~select(literal(1)).select_from(_PROC).where(_PROC.c.pronamespace == text("'public'::regnamespace"), cast(_PROC.c.proname, Text) == named).exists()


#: `stays_here` for a statement written by hand over a table that has `org_id`
STAYS_HERE_SQL = "NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'moved_org_' || replace(org_id::text, '-', ''))"


async def moved_org_of_member(db: AsyncSession | AsyncConnection, member_id: uuid.UUID) -> MovedOrg | None:
    """`moved_org` for a caller that holds only a member's id"""
    row = (await db.execute(text(
        "SELECT p.proname, obj_description(p.oid, 'pg_proc') FROM public.members m JOIN pg_proc p ON p.pronamespace = 'public'::regnamespace "
        "AND p.proname = 'moved_org_' || replace(m.org_id::text, '-', '') WHERE m.id = :m"), {"m": member_id})).first()
    return _of_comment(row[0], row[1]) if row else None


# A refused statement ends its transaction. Code that swallows the refusal (a best-effort write without a savepoint) fails on its NEXT statement, with an error that says only «the transaction is aborted»:
# the refusal is kept on the CONNECTION it happened on and put on that next error, so the answer still names the real reason — and no other session's error can be taken for it.
_REFUSED = "moved_org_refusal"
_refusals: ContextVar[tuple[tuple[str, dict[str, str]], ...]] = ContextVar("moved_org_refusals", default=())  # (what the database said — it names the organization —, the answer), the last few — see refusal_behind


@event.listens_for(Engine, "handle_error")
def _note_refusal(context: Any) -> None:
    error, conn = context.original_exception, context.connection
    if conn is None or context.is_disconnect:
        return
    state = getattr(error, "sqlstate", None)
    if state == "25P02":  # «the transaction is aborted»: by what came before it on this connection
        error.moved_org_refusal = conn.info.get(_REFUSED)
        return
    conn.info.pop(_REFUSED, None)  # (another error ended this transaction)
    if state == MOVED_SQLSTATE and (refusal := refusal_of(error)) is not None:
        conn.info[_REFUSED] = refusal
        _refusals.set((*_refusals.get(), (str(error), refusal))[-8:])


@event.listens_for(Engine, "begin")
def _new_transaction(conn: Any) -> None:
    conn.info.pop(_REFUSED, None)


def refusal_behind(exc: BaseException) -> dict[str, str] | None:
    """the refusal an error of a request comes from: the error itself, one it was raised from or while handling, or the refusal that ended the transaction it ran into"""
    seen: BaseException | None = exc
    for _ in range(8):
        if seen is None:
            return None
        if isinstance(seen, DBAPIError) or getattr(seen, "sqlstate", None) == MOVED_SQLSTATE:
            if (r := refusal_of(seen)) is not None:
                return r
        if getattr(getattr(seen, "orig", None), "sqlstate", None) == "25P02":
            inner = seen.orig  # (the driver's error is the cause of SQLAlchemy's own one)
            return getattr(inner, "moved_org_refusal", None) or getattr(inner.__cause__, "moved_org_refusal", None)
        if isinstance(seen, PendingRollbackError):
            # a session whose flush failed: its error has no link to the first one, only that one's text («Original exception was: …») — it is ours when it says what the database said
            return next((answer for said, answer in reversed(_refusals.get()) if said in str(seen)), None)
        seen = seen.__cause__ or seen.__context__
    return None


def refusal_of(exc: BaseException) -> dict[str, str] | None:
    """the refusal inside a database error, as the answer's `error` object — None when the error is something else"""
    seen: BaseException | None = getattr(exc, "orig", None) or exc
    ours = False
    for _ in range(4):  # (SQLAlchemy's own error first: it has the code; the driver's, which has the detail too, is its cause)
        if seen is None:
            break
        if (getattr(seen, "sqlstate", None) or getattr(seen, "pgcode", None)) == MOVED_SQLSTATE:
            ours = True
            detail = getattr(seen, "detail", None) or getattr(getattr(seen, "diag", None), "message_detail", None)
            try:
                d = json.loads(detail or "")
                org = MovedOrg(uuid.UUID(d["org_id"]), d["moved_to"], d["since"])
                return refusal_answer(org)
            except (ValueError, KeyError, TypeError):
                pass
        seen = seen.__cause__
    if ours:  # refused, and the driver did not hand the detail on: still said as what it is
        return {"code": MOVED_CODE, "message": "This workspace was moved to another server. This server keeps it read-only: nothing was saved.", "moved_to": "", "org_id": ""}
    return None
