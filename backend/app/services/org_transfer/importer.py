"""story 5154 — take an organization bundle into this server.

One transaction: either the whole organization is in afterwards, or nothing is (a dry run ends in a rollback on purpose). Ids are kept, so taking the same bundle in twice
adds nothing the second time. Before a row is written the bundle is checked (format · checksums · columns against THIS server's tables · every reference lands on something
the bundle holds · the people do not collide with people already here); a refusal names the table, the column and the count, and writes nothing.

PEOPLE. A bundle's person that this server already has under the same id is the same person. One that has the same e-mail under ANOTHER id is a collision — refused,
unless the operator said who they are here (`user_map`: bundle user id → this server's user id): then every reference to the bundle's id is rewritten to this server's, and the
bundle's row is not written. That is how a first owner who was set up on the new server before the import (a local owner · a setup-code sign-up) becomes the same person as the
owner inside the bundle.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any

import anyio
from sqlalchemy import bindparam, func, null, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from sqlalchemy.types import JSON

from app.core.database import Base
from app.services.org_transfer.blob_files import OK, FilesReport, plan_files, put_files, read_index, remove_created
from app.services.org_transfer.blobs import Rewriter
from app.services.org_transfer.bundle import BundleError, BundleReader
from app.services.org_transfer.decode import decode_value
from app.services.org_transfer.exporter import row_of_another_organization, table_where
from app.services.org_transfer.plan import build_plan
from app.services.org_transfer.ref_rules import ENTITY_TABLE, EnforcedKeys, enforced_foreign_keys, ref_rules
from app.services.org_transfer.refs import Dangling, RefIndex, audit, unchecked_soft_columns
from app.services.org_transfer.registry import EXCLUDE, TABLES
from app.services.org_transfer.storage_roles import MEMO, StorageRoles, current_roles
from app.services.storage.base import StorageProvider

#: columns that hold a USER id (the person, not the member row) and are certain to — the floor of the columns rewritten when a bundle user is mapped onto a user of this server
USER_REF_COLUMNS: dict[str, tuple[str, ...]] = {
    "members": ("user_id",),
    "notifications": ("user_id",),
    "org_members": ("user_id",),
    "permission_audit_logs": ("target_user_id",),
}


def user_reference_columns() -> tuple[dict[str, frozenset[str]], list[tuple[str, str, str]]]:
    """every column that may hold a USER id, and so is rewritten when a person is mapped (story 5154 piece 5): the floor above, plus every reference rule that can land on `users` (a person column
    is a member row or a user row — an id is one or the other, never both, so a value equal to a mapped user id is that user), plus the typed ones — `(table, column, type column)` where the type
    column says `user`. A value that is not a mapped id stays as it is."""
    from app.services.org_transfer.ref_rules import ENTITY_TABLE, ref_rules

    plain: dict[str, set[str]] = {t: set(c) for t, c in USER_REF_COLUMNS.items()}
    typed: list[tuple[str, str, str]] = []
    for r in ref_rules():
        if r.type_column is not None:
            if any(t == "users" for t in ENTITY_TABLE.values()):
                typed.append((r.table, r.column, r.type_column))
        elif "users" in r.targets:
            plain.setdefault(r.table, set()).add(r.column)
    return {t: frozenset(c) for t, c in plain.items()}, typed


class ImportRefused(RuntimeError):
    """the bundle is not taken in; `problems` says why in table · column · count terms, and nothing was written"""

    def __init__(self, summary: str, problems: list[str] | None = None):
        super().__init__(summary + ("\n  - " + "\n  - ".join(problems) if problems else ""))
        self.summary = summary
        self.problems = problems or []


@dataclass
class TableReport:
    bundle_rows: int = 0
    inserted: int = 0
    already_there: int = 0
    mapped_away: int = 0
    emptied_refs: int = 0


@dataclass
class ImportReport:
    organization: dict[str, Any]
    dry_run: bool
    tables: dict[str, TableReport] = field(default_factory=dict)
    user_map: dict[str, str] = field(default_factory=dict)
    people_rewritten: dict[str, int] = field(default_factory=dict)  # «table.column» → how many ids of a mapped person were rewritten to this server's account
    dangling: list[Dangling] = field(default_factory=list)
    unchecked_soft_columns: list[str] = field(default_factory=list)
    kept_refs_to_tables_not_carried: dict[str, int] = field(default_factory=dict)  # "table.column" → rows whose value points at a table the bundle does not carry (kept as it is, by design)
    sequences_moved: list[str] = field(default_factory=list)  # "table.column" whose sequence was moved past the imported numbers
    # the activity worker's position on this server (l2_trigger_state) after the import: "moved" (raised past the imported activities) · "created" (a server that never ran the worker and had no
    # activity of its own: the position is set so that turning the worker on later does not read the imported past) · "left" (a server that never ran the worker and has activity of its own: its
    # position is still «the start», as before the import) · None (the bundle carries no activity, or this server has no worker table)
    l2_cursor: dict[str, Any] | None = None
    # the platform role templates the bundle's personas name: how each was met on this server (same id here · same slug under another id · put in as it came), how many differ in version,
    # and how many personas were pointed at this server's own row
    role_templates: dict[str, int] = field(default_factory=dict)
    files: FilesReport = field(default_factory=FilesReport)  # the files of the bundle: put / already here / not carried by the bundle (a dry run: what would be put)
    addresses_rewritten: dict[str, int] = field(default_factory=dict)  # "table.column" → addresses written for THIS server's containers
    addresses_left_as_written: dict[str, int] = field(default_factory=dict)  # "table.column" → addresses of something that is not the source's own container (another bucket, a web page)

    @property
    def inserted_total(self) -> int:
        return sum(t.inserted for t in self.tables.values())


_BATCH_PARAM_BUDGET = 20000


def _required_missing(table: str, bundle_columns: list[str]) -> list[str]:
    """the columns this server's table cannot do without (NOT NULL, no default of any kind, not computed) that the bundle does not carry"""
    have = set(bundle_columns)
    out = []
    for c in Base.metadata.tables[table].c:
        if c.name in have or c.nullable or c.computed is not None:
            continue
        if c.default is not None or c.server_default is not None or c.autoincrement is True:
            continue
        out.append(c.name)
    return out


def check_columns(reader: BundleReader) -> list[str]:
    problems: list[str] = []
    for t in reader.tables:
        tbl = Base.metadata.tables[t]
        cols = reader.manifest["tables"][t]["columns"]
        unknown = [c for c in cols if c not in tbl.c]
        if unknown:
            problems.append(f"{t}: the bundle has columns this server's table does not: {unknown} (the bundle comes from a newer version)")
        elif (m := _required_missing(t, cols)):
            problems.append(f"{t}: this server's table needs columns the bundle does not carry: {m} (the bundle comes from an older version)")
    return problems


async def live_foreign_keys(conn: AsyncConnection, names: list[str]) -> tuple[tuple[str, str, str, bool], ...]:
    """The foreign keys the TARGET database enforces between the named tables, as (child, parent, column, nullable). The models do not declare every one (a migration may add a key the model
    lacks: project_access.member_id → members), and an insert in an order that ignores such a key fails on the database — so the order is planned from the database's own keys too."""
    rows = (await conn.execute(text(
        "SELECT cl.relname, pl.relname, a.attname, NOT a.attnotnull "
        "FROM pg_constraint c "
        "JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_class pl ON pl.oid = c.confrelid "
        "JOIN LATERAL unnest(c.conkey) AS k(attnum) ON true "
        "JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum "
        "WHERE c.contype = 'f' AND c.conrelid = ANY (SELECT to_regclass(quote_ident(n)) FROM unnest(CAST(:names AS text[])) AS n) "
        "ORDER BY 1, 2, 3"), {"names": list(names)})).all()
    return tuple((r[0], r[1], r[2], bool(r[3])) for r in rows)


def kept_refs_to_tables_not_carried(reader: BundleReader, enforced: EnforcedKeys | None = None) -> dict[str, int]:
    """A few columns point at a row of a table the bundle never carries (session_records.setup_id → a desktop setup, a channel connection …). The value is kept — the new server makes that row
    again, and the database has no key on such a column — so nothing refuses; this counts them so the person reads how many rows hold a reference nobody on this server answers yet."""
    out: dict[str, int] = {}
    for rule in ref_rules(enforced):
        if rule.table not in reader.tables or rule.type_column is not None or not rule.targets or rule.carried:
            continue
        n = sum(1 for row in reader.rows(rule.table) if row.get(rule.column) is not None)
        if n:
            out[f"{rule.table}.{rule.column}"] = n
    return out


#: how long the import waits for the table locks of the last check (a writer holding a table this long is a reason to try again, not to hang)
LOCK_TIMEOUT = "15s"
_LOCK_REFUSED = frozenset({"55P03", "40P01"})  # lock_not_available · deadlock_detected


def _sqlstate(exc: BaseException) -> str | None:
    orig = getattr(exc, "orig", None)
    for e in (orig, getattr(orig, "__cause__", None)):
        for attr in ("sqlstate", "pgcode"):
            code = getattr(e, attr, None)
            if isinstance(code, str):
                return code
    return None


def _canonical_id(value: Any) -> str:
    """the id as the database writes it (lower case, hyphenated) — a value that is no UUID never gets here: reading it into the column (`decode_value`) already refused it"""
    return str(uuid.UUID(value))


async def refresh_statistics(conn: AsyncConnection, tables: list[str]) -> None:
    """Tell the planner how many rows this import has just put into `tables`, inside the import's own transaction. The last check reads them right after the inserts, when nothing else has:
    after a dry run (every row put in, then rolled back) the server's autovacuum may write «0 rows» down for them, and the check then walks a table of 164,259 messages instead of looking up
    5,000 ids (measured on a real organization: 148 s, with this 5 s + 3 s for the ANALYZE). Only the tables this import wrote to: the other tables of the server are not ours to read.
    A database role that may not analyze a table gets a warning from PostgreSQL, not an error: the check is then as slow as it was, its answer the same."""
    if not tables:
        return
    quote = conn.dialect.identifier_preparer.quote
    previous = (await conn.execute(text("SHOW lock_timeout"))).scalar_one()
    await conn.execute(text("SELECT set_config('lock_timeout', :t, true)"), {"t": LOCK_TIMEOUT})
    try:
        await conn.execute(text(f"ANALYZE {', '.join(quote(t) for t in tables)}"))  # noqa: S608 — table names of the models, quoted
    except DBAPIError as exc:
        if _sqlstate(exc) in _LOCK_REFUSED:
            raise ImportRefused("a table of the import is held by maintenance on this server", [f"no lock within {LOCK_TIMEOUT} (or a deadlock) — nothing was written; try again"]) from exc
        raise
    await conn.execute(text("SELECT set_config('lock_timeout', :t, true)"), {"t": previous})


async def refs_into_other_organizations(conn: AsyncConnection, reader: BundleReader, enforced: EnforcedKeys | None = None) -> list[str]:
    """A column the exporter lets name a row that is NOT there (`absent_ok`: a computer setup, a connection, a deleted story a log names, the story a published post came from) is taken
    without a word when the id names nothing on THIS server. When it names a row of ANOTHER organization here, it is refused — a bundle is a file, nothing says the exporter that wrote it
    ran the same check, and an id of someone else's row would otherwise ride in. An id that names nothing, or a row of this same organization, is taken (whatever its spelling: upper
    case, no hyphens). Problems in table · column · count terms.

    Runs after the rows are in (the bundle's own rows then count as this organization's) and just before the commit, under a SHARE lock on every table it reads — so no one can add a row of
    another organization under such an id between the question and the commit."""
    mine = uuid.UUID(str(reader.manifest["organization"]["id"]))
    rules = [r for r in ref_rules(enforced) if r.absent_ok and r.table in reader.tables]
    wanted_tables = sorted({t for r in rules for t in (r.targets or tuple(ENTITY_TABLE.values()))})
    present = {t for t in wanted_tables if (await conn.execute(text("SELECT to_regclass(quote_ident(:n)) IS NOT NULL"), {"n": t})).scalar_one()}
    quote = conn.dialect.identifier_preparer.quote
    previous = (await conn.execute(text("SHOW lock_timeout"))).scalar_one()
    await conn.execute(text("SELECT set_config('lock_timeout', :t, true)"), {"t": LOCK_TIMEOUT})
    try:
        for t in sorted(present):
            await conn.execute(text(f"LOCK TABLE {quote(t)} IN SHARE MODE"))  # noqa: S608 — a table name of the models, quoted
    except DBAPIError as exc:
        if _sqlstate(exc) in _LOCK_REFUSED:
            raise ImportRefused("a table the last check reads is held by a writer on this server", [f"no lock within {LOCK_TIMEOUT} (or a deadlock with another writer) — nothing was written; try again"]) from exc
        raise
    await conn.execute(text("SELECT set_config('lock_timeout', :t, true)"), {"t": previous})
    by_table: dict[str, list[Any]] = {}
    for rule in rules:
        by_table.setdefault(rule.table, []).append(rule)

    def target_of(rule: Any, row: dict[str, Any]) -> tuple[str, ...] | None:
        """the tables an id of this row may name (None: a type word the reference list does not know)"""
        if rule.type_column is not None:
            t = ENTITY_TABLE.get(row.get(rule.type_column) or "")
            return None if t is None else (t,)
        return tuple(rule.targets)

    # pass 1: the ids each target table is asked about — once per table, not once per column
    wanted: dict[str, set[str]] = {}
    unknown: dict[str, int] = {}
    for table, trules in by_table.items():
        for row in reader.rows(table):
            for rule in trules:
                v = row.get(rule.column)
                if v is None:
                    continue
                targets = target_of(rule, row)
                if targets is None:
                    key = f"{rule.table}.{rule.column}"
                    unknown[key] = unknown.get(key, 0) + 1  # a type word the list does not know cannot be told apart: refused, as the exporter would have cut it
                    continue
                canon = _canonical_id(v)
                for t in targets:
                    wanted.setdefault(t, set()).add(canon)
    foreign: dict[str, set[str]] = {}
    for target, ids in wanted.items():
        if target not in present:
            continue  # a table this database does not have names no row
        tbl = Base.metadata.tables[target]
        ordered = sorted(ids)
        found: set[str] = set()
        for i in range(0, len(ordered), 5000):
            chunk = [uuid.UUID(x) for x in ordered[i:i + 5000]]
            found.update(str(x) for x in (await conn.execute(select(tbl.c.id).where(tbl.c.id.in_(chunk), row_of_another_organization(target, mine)))).scalars())
        if found:
            foreign[target] = found
    problems = [f"{k}: {n} row(s) of a type the reference list does not know" for k, n in sorted(unknown.items())]
    if not foreign:
        return problems
    # pass 2 (only when something is foreign): which rows, per column
    hits: dict[str, int] = {}
    examples: dict[str, set[str]] = {}
    for table, trules in by_table.items():
        for row in reader.rows(table):
            for rule in trules:
                v = row.get(rule.column)
                targets = target_of(rule, row) if v is not None else None
                if not targets:
                    continue
                canon = _canonical_id(v)
                if any(canon in foreign.get(t, ()) for t in targets):
                    key = f"{rule.table}.{rule.column}"
                    hits[key] = hits.get(key, 0) + 1
                    examples.setdefault(key, set()).add(canon)
    for key in sorted(hits):
        problems.append(f"{key}: {hits[key]} row(s) name a row that belongs to another organization on this server (e.g. {', '.join(sorted(examples[key])[:3])})")
    return problems


async def advance_sequences(conn: AsyncConnection, names: list[str]) -> list[str]:
    """Rows come in with their own numbers (an identity or serial column is written explicitly, to keep the bundle's order), so the sequence behind such a column is moved past the
    largest number in the table — otherwise the server's next ordinary insert takes a number a taken row already has. Never moves a sequence back. Returns what it moved, as "table.column"."""
    cols = (await conn.execute(text(
        "SELECT cl.relname, a.attname, pg_get_serial_sequence(quote_ident(cl.relname), a.attname) "
        "FROM pg_attribute a JOIN pg_class cl ON cl.oid = a.attrelid "
        "WHERE a.attrelid = ANY (SELECT to_regclass(quote_ident(n)) FROM unnest(CAST(:names AS text[])) AS n) AND a.attnum > 0 AND NOT a.attisdropped "
        "AND pg_get_serial_sequence(quote_ident(cl.relname), a.attname) IS NOT NULL ORDER BY 1, 2"), {"names": list(names)})).all()
    quote = conn.dialect.identifier_preparer.quote
    moved: list[str] = []
    # two imports of different organizations hold different organization locks; this one lock makes them take turns here, so neither reads a counter the other is about to move
    await conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('org-import:sequences'))"))
    for table, column, seq in cols:
        # EXCLUSIVE conflicts with every writer and with SELECT … FOR UPDATE (plain reads go on), so no one can draw a number from the table's counter between the read below and the setval
        await conn.execute(text(f"LOCK TABLE {quote(table)} IN EXCLUSIVE MODE"))  # noqa: S608 — name from the catalog, quoted
        top = (await conn.execute(text(f"SELECT max({quote(column)}) FROM {quote(table)}"))).scalar_one()  # noqa: S608 — names come from the catalog, quoted
        if top is None:
            continue
        last, called = (await conn.execute(text(f"SELECT last_value, is_called FROM {seq}"))).one()  # noqa: S608 — `seq` is the catalog's own quoted name
        # the next number the sequence hands out is last+step when it has been called, and `last` itself when it has not (a sequence restarted at 100): the numbers taken are below it
        if (top > last) if called else (top >= last):
            await conn.execute(text("SELECT setval(CAST(:seq AS regclass), :top, true)"), {"seq": seq, "top": top})
            moved.append(f"{table}.{column}")
    return moved


async def check_schema_head(conn: AsyncConnection, reader: BundleReader) -> list[str]:
    """A bundle is taken only by a database at the migration head the exporting database was at (the manifest's `schema_head`): a database a few migrations behind can fit every column of
    the bundle and still differ in a constraint, a trigger or a default the rows rely on, and a database ahead may hold rules the bundle's rows were never written under. The column fit
    (`check_live_columns`) is not a stand-in for this; an operator moving an organization brings the receiving server to the exporter's head first. No bypass flag on purpose."""
    said = reader.manifest.get("schema_head")
    if not isinstance(said, str) or not said:
        return ["the bundle does not say which migration head it was exported at (manifest schema_head) — export it again with this tool"]
    if (await conn.execute(text("SELECT to_regclass('alembic_version')"))).scalar_one() is None:
        return ["this database has no migration record (alembic_version), so its migration head cannot be told"]
    heads = sorted(str(v) for v in (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalars())  # any other failure is the database's own and surfaces as it is
    if heads != [said]:
        return [f"bundle exported at migration head {said}; this database is at {', '.join(heads) or 'no recorded head'} — bring this server to {said} first (same server version), then import"]
    return []


L2_STATE = "l2_trigger_state"


async def l2_position(conn: AsyncConnection) -> tuple[bool, int, int] | None:
    """where the activity worker stands on this server: (has a position row, the position, how many activities lie beyond it); None when this database has no worker table.

    The worker reads every activity beyond its position, with no age limit, and wakes the person an activity's story or doc is assigned to for each status change it finds — so
    activities that arrive from a bundle BEYOND the position would be read as new."""
    from app.services.l2_trigger_worker import L2TriggerWorker

    if (await conn.execute(text("SELECT to_regclass(:t)"), {"t": L2_STATE})).scalar_one() is None:
        return None
    row = (await conn.execute(text(f"SELECT last_activity_seq FROM {L2_STATE} WHERE worker_name = :w AND org_id IS NULL"), {"w": L2TriggerWorker.WORKER_NAME})).first()
    position = int(row[0]) if row is not None else 0
    beyond = (await conn.execute(text("SELECT count(*) FROM activity_events WHERE activity_seq > :p"), {"p": position})).scalar_one()
    return row is not None, position, int(beyond)


def bundle_activity_ids(reader: BundleReader) -> list[str]:
    """the ids of the activities the bundle brings. The bundle's rows are told from the server's own by id, not by activity_seq: the number is not unique (an identity column only), so a
    native activity of the server could carry the same number as an imported one."""
    return [str(r["activity_id"]) for r in reader.rows("activity_events") if r.get("activity_id")]


async def settle_l2_position(conn: AsyncConnection, before: tuple[bool, int, int], brought: list[str]) -> dict[str, Any]:
    """after the bundle's activities are in: put the worker's position past them so that it does not read them as new. `before` is what `l2_position` said BEFORE they came; `brought` is
    the ids of the activities the bundle brought.

    The position is one number, so it can only be put past the imported activities when no activity of the server's own is left behind it. One may have been written after `before` was
    read (the import runs for minutes). `advance_sequences`, which runs just before this, holds `activity_events` in EXCLUSIVE mode (the table has an identity column) until the commit — so no
    new activity can arrive from here on — and the position and the activities beyond it are read again under that lock: when an activity that is not the bundle's lies beyond the position
    the import is refused as a whole (the transaction is rolled back, the files this run put are taken away again) — moving the position past it would skip it for good."""
    from app.services.l2_trigger_worker import L2TriggerWorker

    row = (await conn.execute(text(f"SELECT last_activity_seq FROM {L2_STATE} WHERE worker_name = :w AND org_id IS NULL"), {"w": L2TriggerWorker.WORKER_NAME})).first()
    has_row, position = row is not None, (int(row[0]) if row is not None else 0)
    own = (await conn.execute(text("SELECT count(*) FROM activity_events WHERE activity_seq > :p AND NOT (activity_id = ANY(CAST(:b AS uuid[])))"), {"p": position, "b": brought})).scalar_one()
    if has_row and own:
        raise ImportRefused("this server's activity worker has not looked at its newest activity yet", [
            f"{own} activit(ies) of the server's own lie beyond the worker's position ({position}) — they arrived while the bundle was being taken in · let the worker catch up and import again"])
    top = (await conn.execute(text("SELECT COALESCE(max(activity_seq), 0) FROM activity_events"))).scalar_one()
    args = {"w": L2TriggerWorker.WORKER_NAME, "top": int(top)}
    if has_row:
        # never backwards: the worker's own write is GREATEST too (l2_trigger_worker._write_cursor)
        await conn.execute(text(f"UPDATE {L2_STATE} SET last_activity_seq = GREATEST(last_activity_seq, :top), updated_at = now() WHERE worker_name = :w AND org_id IS NULL"), args)
        return {"action": "moved" if top > position else "unchanged", "from": position, "to": max(position, int(top))}
    if own == 0:
        await conn.execute(text(f"INSERT INTO {L2_STATE} (worker_name, org_id, last_activity_seq, updated_at) VALUES (:w, NULL, :top, now())"), args)
        return {"action": "created", "from": None, "to": int(top)}
    # a worker that never ran here, on a server that has activity of its own: its position is still «the start» — as it was before this import. Turning the worker on reads all of it.
    return {"action": "left", "from": None, "to": None}


async def check_live_columns(conn: AsyncConnection, reader: BundleReader) -> list[str]:
    """The same fit as `check_columns`, but against the tables THIS DATABASE really has (the way an unqualified INSERT finds them), not against the models of the code that
    runs the import. A server whose database is older (or newer) than the code — the app's own server at its pinned version, a database whose migrations are not all applied — must
    be refused here, in table · column terms, and not fail halfway with a SQL error. Nothing is dropped silently: a column of the bundle the table lacks is a refusal."""
    names = sorted(reader.tables)
    rows = (await conn.execute(text(
        "SELECT t.name, a.attname, a.attnotnull, (a.atthasdef OR a.attidentity <> '' OR a.attgenerated <> '') AS filled "
        "FROM unnest(CAST(:names AS text[])) AS t(name) "
        "LEFT JOIN pg_attribute a ON a.attrelid = to_regclass(quote_ident(t.name)) AND a.attnum > 0 AND NOT a.attisdropped "
        "ORDER BY t.name, a.attnum"
    ), {"names": names})).all()
    live: dict[str, dict[str, tuple[bool, bool]]] = {n: {} for n in names}
    for name, col, notnull, filled in rows:
        if col is not None:
            live[name][col] = (bool(notnull), bool(filled))
    problems: list[str] = []
    for t in names:
        have = live[t]
        if not have:
            problems.append(f"{t}: this database has no such table (its migrations may not all be applied)")
            continue
        cols = reader.manifest["tables"][t]["columns"]
        extra = [c for c in cols if c not in have]
        if extra:
            problems.append(f"{t}: the bundle has columns this database's table does not: {extra} (the bundle comes from a newer version)")
            continue
        need = [c for c, (notnull, filled) in have.items() if notnull and not filled and c not in cols]
        if need:
            problems.append(f"{t}: this database's table needs columns the bundle does not carry: {need} (the bundle comes from an older version)")
    return problems


async def _target_users(conn: AsyncConnection, ids: list[uuid.UUID], emails: list[str]) -> tuple[set[str], dict[str, str]]:
    users = Base.metadata.tables["users"]
    by_id = {str(r[0]) for r in (await conn.execute(select(users.c.id).where(users.c.id.in_(ids)))).all()} if ids else set()
    by_email = {str(r[1]).lower(): str(r[0]) for r in (await conn.execute(select(users.c.id, users.c.email).where(func.lower(users.c.email).in_(emails)))).all()} if emails else {}
    return by_id, by_email


async def import_bundle(
    engine: AsyncEngine, reader: BundleReader, *, user_map: dict[str, str] | None = None, dry_run: bool = False, dangling: str = "refuse",
    storage: StorageProvider | None = None, roles: StorageRoles | None = None,
) -> ImportReport:
    """Take `reader`'s organization into the database of `engine`. `dangling`: "refuse" (default) stops at the first row that points outside the bundle; "empty" empties such a
    column when it may be NULL (and still refuses when it may not). `storage` / `roles`: where this server keeps its files and which container each kind of file is in (default: this server's own
    setup) — the bundle's files are put there and the address columns are written to match."""
    if storage is None:
        from app.services.storage import get_storage_provider

        storage = get_storage_provider()
    target_roles = roles or current_roles()
    source_roles = StorageRoles.from_manifest(reader.manifest["storage"]) if isinstance(reader.manifest.get("storage"), dict) else target_roles
    if dangling not in ("refuse", "empty"):
        raise ValueError("dangling must be 'refuse' or 'empty'")
    user_map = {_id_text(k): _id_text(v) for k, v in (user_map or {}).items()}  # the operator's choice, never a guess; an id in either case is the same id
    if len(set(user_map.values())) != len(user_map):
        raise ImportRefused("two people of the bundle are mapped onto the same person of this server", [f"user_map names {len(user_map)} bundle person(s) and {len(set(user_map.values()))} target(s)"])
    org = reader.manifest["organization"]
    report = ImportReport(organization=org, dry_run=dry_run, user_map=dict(user_map), unchecked_soft_columns=unchecked_soft_columns())

    # 0. the migration head first: before the bundle's rows are read for the integrity check, before a file is planned, a bundle from another head is refused
    async with engine.connect() as head_conn:
        head_problems = await check_schema_head(head_conn, reader)
    if head_problems:
        raise ImportRefused("the bundle was exported at another migration head than this database's", head_problems)
    # 1. what the bundle says about itself — before the database is touched
    reader.verify_integrity()
    problems = check_columns(reader)
    if problems:
        raise ImportRefused("the bundle's tables do not fit this server's", problems)
    # the files: what this server would do with each — refusals (no container for a kind of file here · a file already here with other bytes) come before anything is written
    planned, report.files, file_problems = await plan_files(reader.zip, reader.manifest, storage, target_roles)
    if file_problems:
        raise ImportRefused("the files of the bundle do not fit this server's storage", file_problems)
    carried_memo = frozenset(e["path"] for e in read_index(reader.zip) if e.get("status") == OK and e.get("role") == MEMO)
    rewriter = Rewriter(source_roles, target_roles, storage.public_url, carried_memo)
    async with engine.connect() as probe:
        enforced = await enforced_foreign_keys(probe)  # the keys THIS database holds decide which references may name nothing here
    index = RefIndex(reader, enforced)
    report.kept_refs_to_tables_not_carried = kept_refs_to_tables_not_carried(reader, enforced)
    found = audit(reader, index)
    report.dangling = found
    hard = [d for d in found if dangling == "refuse" or not d.nullable]
    if hard:
        raise ImportRefused(
            "rows of the bundle point at something the bundle does not hold",
            [f"{d.table}.{d.column}: {d.count} row(s) → none of {list(d.targets)} (e.g. {', '.join(d.examples)})" + ("" if d.nullable else " · the column cannot be emptied") for d in hard],
        )
    created: list[tuple[str, str]] = []
    commit_asked = False
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            # the transaction waits idle while files are put (minutes, for a large bundle): this server's default idle-in-transaction timeout must not end it
            await conn.execute(text("SET LOCAL idle_in_transaction_session_timeout = 0"))
            # one import at a time per database, taken FIRST (before this import has written a row): two imports that each held row locks and then asked for this lock would wait on each other
            await conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('org-import:sequences'))"))
            await conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"org-import:{org['id']}"})
            # the files, under that lock: two imports of the same organization cannot both see «not there» and then put, and the one that fails takes away only what IT put. What THIS run created is
            # removed again if the import does not complete. (Planned once more here: the plan above was made before the lock.)
            planned, report.files, file_problems = await plan_files(reader.zip, reader.manifest, storage, target_roles)
            if file_problems:
                raise ImportRefused("the files of the bundle do not fit this server's storage", file_problems)
            # the activity worker: an organization's activity comes in with its own numbers, and the worker reads everything beyond its position as new. A server whose worker has activity of its
            # own still to look at is refused now, before anything is written — the imported past would be handed to the worker together with it and wake people for status changes long done
            l2_before = await l2_position(conn) if reader.manifest["tables"].get("activity_events", {}).get("rows") else None
            if l2_before is not None and l2_before[0] and l2_before[2]:
                raise ImportRefused(
                    "this server's activity worker has not looked at its newest activity yet",
                    [f"{l2_before[2]} activit(ies) lie beyond the worker's position ({l2_before[1]}) · let it catch up (or move its position, {L2_STATE}.last_activity_seq) and import again — "
                     "taken in now, the bundle's old activities would be read as new together with them"],
                )
            if not dry_run:
                await put_files(reader.zip, planned, storage, report.files, created)
            live_problems = await check_live_columns(conn, reader)
            if live_problems:
                raise ImportRefused("the bundle's tables do not fit this database's", live_problems)
            plan = build_plan(await live_foreign_keys(conn, [t for t in reader.tables]))
            await _check_organization(conn, org)
            skip_users = await _check_people(conn, reader, user_map)
            template_map, skip_templates = await _meet_role_templates(conn, reader, report)
            deferred_work: list[tuple[str, list[dict[str, Any]]]] = []
            for table in plan.order:
                if table not in reader.tables:
                    continue
                skip = skip_users if table == "users" else skip_templates if table == "role_templates" else set()
                report.tables[table], later = await _insert_table(conn, reader, table, plan.deferred.get(table, ()), index, user_map, skip, dangling, rewriter, template_map, report)
                if later:
                    deferred_work.append((table, later))
            # the links that circle back are put in place only now, when every table they can point into is in
            for table, later in deferred_work:
                await _apply_deferred(conn, table, later)
            await refresh_statistics(conn, [t for t, rep in report.tables.items() if rep.inserted])
            other = await refs_into_other_organizations(conn, reader, enforced)
            if other:
                raise ImportRefused("rows of the bundle name rows of another organization on this server", other)
            if dry_run:
                await trans.rollback()
            else:
                # setval is not undone by a rollback, so a dry run never calls it
                report.sequences_moved = await advance_sequences(conn, list(reader.tables))
                if l2_before is not None:
                    report.l2_cursor = await settle_l2_position(conn, l2_before, bundle_activity_ids(reader))
                commit_asked = True
                await trans.commit()
        except BaseException as exc:
            with anyio.CancelScope(shield=True):  # a cancelled import still takes its files away, and only THEN lets go of the locks (a rollback first would let another import adopt files about to be removed)
                try:
                    if commit_asked and not _server_refused(exc):
                        # the commit was asked for and the answer never came (a connection lost on the way back): the rows MAY be in. A file left is an orphan at worst; a file taken away under
                        # committed rows is data loss — so nothing is removed, and the failure says so.
                        exc.add_note(f"the commit's outcome is unknown; the {len(created)} file(s) this import put were left in place")
                        left = []
                    else:
                        left = await remove_created(storage, created)
                finally:
                    if trans.is_active:
                        await trans.rollback()
            if left:
                exc.add_note(f"{len(left)} file(s) this import put could not be removed again: {left[:5]}")
            raise
    report.addresses_rewritten = dict(sorted(rewriter.counts.rewritten.items()))
    report.addresses_left_as_written = dict(sorted(rewriter.counts.left_as_written.items()))
    return report


def _server_refused(exc: BaseException) -> bool:
    """True when the database ANSWERED the commit with an error (a deferred constraint, a serialization failure …): the transaction is certainly rolled back. A lost connection, a timeout, a
    cancellation carry no such answer — then the commit's outcome is unknown. (Class 08 / 57P are connection and shutdown states: no answer.)"""
    for e in (getattr(exc, "orig", None), getattr(getattr(exc, "orig", None), "__cause__", None), exc):
        code = getattr(e, "sqlstate", None) or getattr(e, "pgcode", None)
        if isinstance(code, str) and code:
            return not code.startswith(("08", "57P", "53"))
    return False


async def _check_organization(conn: AsyncConnection, org: dict[str, Any]) -> None:
    orgs = Base.metadata.tables["organizations"]
    clash = (await conn.execute(select(orgs.c.id).where(orgs.c.slug == org["slug"], orgs.c.id != uuid.UUID(org["id"])))).first()
    if clash:
        raise ImportRefused("another organization on this server already has this organization's slug", [f"organizations.slug {org['slug']!r} is taken by a different id"])


async def _check_people(conn: AsyncConnection, reader: BundleReader, user_map: dict[str, str]) -> set[str]:
    """returns the bundle user ids whose rows are NOT written (mapped onto a user of this server); refuses an e-mail that belongs to somebody else here"""
    if "users" not in reader.tables:
        if user_map:
            raise ImportRefused("the person mapping names a user the bundle does not hold", [f"users.id {i}" for i in user_map])
        return set()
    people = [(r["id"], (r["email"] or "").lower()) for r in reader.rows("users")]
    by_id, by_email = await _target_users(conn, [uuid.UUID(i) for i, _ in people], [e for _, e in people if e])
    users = Base.metadata.tables["users"]
    for bundle_id, target_id in user_map.items():
        if bundle_id not in {i for i, _ in people}:
            raise ImportRefused("the person mapping names a user the bundle does not hold", [f"users.id {bundle_id}"])
        found = (await conn.execute(select(users.c.is_active, users.c.deleted_at).where(users.c.id == uuid.UUID(target_id)))).first()
        if found is None:
            raise ImportRefused("the person mapping names a user this server does not have", [f"users.id {target_id}"])
        if not found[0] or found[1] is not None:
            raise ImportRefused("the person mapping names a user of this server who cannot sign in (deactivated or removed)", [f"users.id {target_id}"])
        if target_id in by_id:
            raise ImportRefused("the person mapping names a user the bundle also holds under that id", [f"users.id {target_id}"])
    collisions = []
    for bundle_id, email in people:
        if bundle_id in user_map or bundle_id in by_id:
            continue
        other = by_email.get(email)
        if other is not None and other != bundle_id:
            collisions.append(f"users.email {email!r}: this server has that e-mail under another user id ({other}) — if that is the same person, say so: --map-user {bundle_id}={other}")
    if collisions:
        raise ImportRefused("people of the bundle collide with people already on this server", collisions)
    here_and_able = (
        {str(r[0]) for r in (await conn.execute(select(users.c.id).where(users.c.id.in_([uuid.UUID(i) for i in by_id]), users.c.is_active.is_(True), users.c.deleted_at.is_(None)))).all()}
        if by_id and not user_map else set()
    )  # a bundle person who is here but cannot sign in is nobody who can open the organization
    if not user_map and not here_and_able:
        # nobody of the bundle is here yet, no map was given, and this server has ONE person (its owner): the organization would arrive with nobody who can open it. Refused BEFORE anything is
        # written. (A second import of a bundle already taken in finds its people here; a server with several people is a server somebody can invite from.)
        here = (await conn.execute(select(func.count()).select_from(users).where(users.c.is_active.is_(True), users.c.deleted_at.is_(None)))).scalar_one()
        if here == 1:
            mine = (await conn.execute(select(users.c.id, users.c.email).where(users.c.is_active.is_(True), users.c.deleted_at.is_(None)))).first()
            email_of = {i: e for i, e in people}
            owners = [r["user_id"] for r in reader.rows("org_members") if r.get("role") == "owner" and r.get("user_id") and not r.get("deleted_at")] if "org_members" in reader.tables else []
            raise ImportRefused(
                "this server has one person (its owner) and nobody of the bundle is that person: the organization would arrive with nobody who can open it — say who of the bundle is this server's owner",
                [f"the bundle's owners: users.id {i} · {email_of.get(i) or '(no e-mail)'}" for i in dict.fromkeys(owners)]
                + [f"this server's person: users.id {mine[0]} · {mine[1]}", "import again with  --map-user <the bundle person's id>=<this server's person's id>"],
            )
    return set(user_map)


async def _insert_table(
    conn: AsyncConnection, reader: BundleReader, table: str, deferred_cols: tuple[str, ...], index: RefIndex, user_map: dict[str, str], skip_ids: set[str], dangling: str, rewriter: Rewriter | None = None,
    template_map: dict[str, str] | None = None, report: ImportReport | None = None,
) -> tuple[TableReport, list[dict[str, Any]]]:
    tbl = Base.metadata.tables[table]
    cols = reader.manifest["tables"][table]["columns"]
    pk = [c.name for c in tbl.primary_key]
    rules = {r.column: r for r in index.by_table.get(table, [])}
    plain_user_cols, typed_user_cols = user_reference_columns() if user_map else ({}, [])
    user_cols = plain_user_cols.get(table, frozenset())
    typed_user = {c: tc for t, c, tc in typed_user_cols if t == table}
    from app.services.org_transfer.ref_rules import ENTITY_TABLE
    user_kinds = {k for k, v in ENTITY_TABLE.items() if v == "users"}
    rep = TableReport(bundle_rows=reader.manifest["tables"][table]["rows"])
    batch_size = max(1, min(500, _BATCH_PARAM_BUDGET // max(1, len(cols))))
    later: list[dict[str, Any]] = []  # deferred columns of the rows that were really inserted
    pending: list[dict[str, Any]] = []
    pending_raw: list[dict[str, Any]] = []

    async def flush() -> None:
        if not pending:
            return
        stmt = pg_insert(tbl).values(pending).on_conflict_do_nothing().returning(*[tbl.c[c] for c in pk])
        got = (await conn.execute(stmt)).all()
        inserted_keys = {tuple(str(v) for v in r) for r in got}
        rep.inserted += len(inserted_keys)
        missing_pks = []
        for raw in pending_raw:
            key = tuple(str(raw[c]) for c in pk)
            if key in inserted_keys:
                d = {c: raw[c] for c in deferred_cols if raw.get(c) is not None}
                if d:
                    later.append({"pk": key, **d})
            else:
                missing_pks.append(key)
        if missing_pks:
            there = await _present(conn, tbl, pk, missing_pks)
            rep.already_there += len(there)
            if deferred_cols and there:
                # a row that was already here keeps what it has — but a link the bundle fills in LATER (parent_id, thread_id …) is only ever written for rows this run inserted, so a row
                # that is here with another value for it would stay wrong without a word. Said out loud instead.
                differs = await _deferred_differs(conn, tbl, pk, deferred_cols, [raw for raw in pending_raw if tuple(str(raw[c]) for c in pk) in there])
                if differs:
                    raise ImportRefused(f"rows of {table} already on this server differ from the bundle in a link that is put in place after all tables are in", differs)
            lost = [k for k in missing_pks if k not in there]
            if lost:
                raise ImportRefused(
                    f"{len(lost)} row(s) of {table} were not written and are not on this server either — a unique key (not the id) is already taken by another row",
                    [f"{table}: id {', '.join('/'.join(k) for k in lost[:3])}"],
                )
        pending.clear()
        pending_raw.clear()

    for raw in reader.rows(table):
        if table in ("users", "role_templates") and raw["id"] in skip_ids:
            rep.mapped_away += 1
            continue
        if rewriter is not None:
            rewriter.row(table, raw)
        named = _uuid_text(raw["config"].get("role_template_id")) if table == "agent_personas" and isinstance(raw.get("config"), dict) else None  # (only text that IS an id: a list or a number under the key is left alone)
        if template_map and named in template_map:
            raw["config"]["role_template_id"] = template_map[named]  # the persona points at the row THIS server holds for that role
            if report is not None:
                report.role_templates["personas_pointed_at_the_row_here"] = report.role_templates.get("personas_pointed_at_the_row_here", 0) + 1
        row: dict[str, Any] = {}
        for c in cols:
            v = raw[c]
            said = v  # what the bundle says: «does it point outside the bundle» is asked of this, not of the account this server holds in its place
            if v is not None and isinstance(v, str) and (c in user_cols or (c in typed_user and raw.get(typed_user[c]) in user_kinds)) and v in user_map:
                v = user_map[v]
                if report is not None:
                    report.people_rewritten[f"{table}.{c}"] = report.people_rewritten.get(f"{table}.{c}", 0) + 1
            if c in rules and index.dangles(rules[c], said, raw) and dangling == "empty":
                v = None
                rep.emptied_refs += 1
            raw[c] = v
            if c in deferred_cols:
                row[c] = None
            else:
                dv = decode_value(tbl.c[c].type, v)
                row[c] = null() if dv is None and isinstance(tbl.c[c].type, JSON) else dv
        pending.append(row)
        pending_raw.append(raw)
        if len(pending) >= batch_size:
            await flush()
    await flush()

    return rep, later


def _id_text(value: Any) -> str:
    """an id the operator typed, in its one canonical (lower-case) form; text that is not an id is refused with its own words"""
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise ImportRefused("a person mapping names something that is not an id", [f"{str(value)[:60]!r}"]) from None


def _uuid_text(value: Any) -> str | None:
    """the canonical (lower-case) text of an id written as text, else None — `role_template_id` may be written in either case, and anything that is not an id text names nothing"""
    if not isinstance(value, str):
        return None
    try:
        return str(uuid.UUID(value))
    except ValueError:
        return None


async def _meet_role_templates(conn: AsyncConnection, reader: BundleReader, report: ImportReport) -> tuple[dict[str, str], set[str]]:
    """The platform's role templates the bundle's personas name. This server's own row wins — never overwritten: the same id here is used as it is; the same slug under ANOTHER id here
    is the row the persona is pointed at (`{bundle id: this server's id}`; those bundle ids are therefore not written); a template this server lacks entirely is put in as it came. The
    counts go in the report, with how many of the rows met here differ in `version`."""
    if "role_templates" not in reader.tables:
        return {}, set()
    tbl = Base.metadata.tables["role_templates"]
    rows = list(reader.rows("role_templates"))
    ids = [decode_value(tbl.c.id.type, r["id"]) for r in rows]
    here_by_id = {str(i): v for i, v in (await conn.execute(select(tbl.c.id, tbl.c.version).where(tbl.c.id.in_(ids)))).all()} if ids else {}
    slugs = [r["slug"] for r in rows]
    here_by_slug = {s: (str(i), v) for i, s, v in (await conn.execute(select(tbl.c.id, tbl.c.slug, tbl.c.version).where(tbl.c.slug.in_(slugs)))).all()} if slugs else {}
    mapping: dict[str, str] = {}
    counts = {"same_id_here": 0, "same_slug_under_another_id": 0, "put_in_as_it_came": 0, "version_differs": 0}
    for r in rows:
        if r["id"] in here_by_id:
            counts["same_id_here"] += 1
            counts["version_differs"] += int(here_by_id[r["id"]] != r.get("version"))
        elif r["slug"] in here_by_slug:
            other_id, other_version = here_by_slug[r["slug"]]
            mapping[r["id"]] = other_id
            counts["same_slug_under_another_id"] += 1
            counts["version_differs"] += int(other_version != r.get("version"))
        else:
            counts["put_in_as_it_came"] += 1
    report.role_templates = counts
    return mapping, set(mapping)


async def _apply_deferred(conn: AsyncConnection, table: str, later: list[dict[str, Any]]) -> None:
    tbl = Base.metadata.tables[table]
    pk = [c.name for c in tbl.primary_key]
    for c in sorted({c for d in later for c in d if c != "pk"}):
        rows_c = [{"k" + str(i): decode_value(tbl.c[p].type, d["pk"][i]) for i, p in enumerate(pk)} | {"v": decode_value(tbl.c[c].type, d[c])} for d in later if c in d]
        # a column the models refresh on every UPDATE (updated_at) is set to ITSELF: putting a link in place is not an edit of the row, and the row must stay as the bundle had it
        keep = {k.name: tbl.c[k.name] for k in tbl.c if k.onupdate is not None and k.name != c}
        stmt = update(tbl).where(*[tbl.c[p] == bindparam("k" + str(i)) for i, p in enumerate(pk)]).values({c: bindparam("v"), **keep})
        await conn.execute(stmt, rows_c)


async def _deferred_differs(conn: AsyncConnection, tbl: Any, pk: list[str], cols: tuple[str, ...], raws: list[dict[str, Any]]) -> list[str]:
    """`table.column: N row(s) here hold another value than the bundle (e.g. id …)` for every deferred link column where rows that are already on this server differ from the bundle"""
    bad: dict[str, list[str]] = {}
    for raw in raws:
        cond = [tbl.c[p] == decode_value(tbl.c[p].type, raw[p]) for p in pk]
        have = (await conn.execute(select(*[tbl.c[c] for c in cols]).where(*cond))).first()
        if have is None:
            continue
        for c, v in zip(cols, have):
            if c not in raw:
                continue  # an older bundle that does not carry this column says nothing about it
            want = raw[c]
            want = None if want is None else decode_value(tbl.c[c].type, want)  # typed, so another spelling of the same uuid is the same value
            if v != want:
                bad.setdefault(c, []).append("/".join(str(raw[p]) for p in pk))
    return [f"{tbl.name}.{c}: {len(ids)} row(s) here hold another value than the bundle (e.g. id {ids[0]})" for c, ids in sorted(bad.items())]


async def _present(conn: AsyncConnection, tbl: Any, pk: list[str], keys: list[tuple[str, ...]]) -> set[tuple[str, ...]]:
    if len(pk) == 1:
        c = tbl.c[pk[0]]
        vals = [decode_value(c.type, k[0]) for k in keys]
        got = (await conn.execute(select(c).where(c.in_(vals)))).all()
        return {(str(r[0]),) for r in got}
    out: set[tuple[str, ...]] = set()
    for k in keys:
        cond = [tbl.c[p] == decode_value(tbl.c[p].type, k[i]) for i, p in enumerate(pk)]
        if (await conn.execute(select(tbl.c[pk[0]]).where(*cond))).first() is not None:
            out.add(k)
    return out


async def count_for_org(conn: AsyncConnection, table: str, org_id: uuid.UUID) -> int:
    t = Base.metadata.tables[table]
    return (await conn.execute(select(func.count()).select_from(t).where(table_where(table, org_id)))).scalar_one()


__all__ = ["ImportRefused", "ImportReport", "TableReport", "USER_REF_COLUMNS", "import_bundle", "count_for_org", "BundleError", "EXCLUDE", "TABLES"]
