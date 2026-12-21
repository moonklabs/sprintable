"""story 5154 — write one organization out as a bundle (a zip: `manifest.json` + `data/<table>.jsonl`).

One read-only REPEATABLE READ transaction cuts the whole bundle, so it is one moment of the database (a story and its comments never come from two different seconds).
The table list and the cut of each table come from `registry.TABLES` — this file decides nothing about WHAT is carried.

The bundle file is written next to its final name with owner-only permission (0600; the folder 0700 when this call makes it), flushed to disk, then renamed: a bundle that
exists is a complete one, and no other user of the machine can read the organization's conversations from it.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Table, and_, case, cast, false, func, not_, null, or_, select, text
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.sql.elements import ColumnElement

from app.core.database import Base
from app.services.org_transfer.access import ensure_org_owner
from app.services.org_transfer.blob_files import write_files
from app.services.org_transfer.blobs import Collector
from app.services.org_transfer.encode import encode_value
from app.services.org_transfer.ref_rules import ENTITY_TABLE, EnforcedKeys, RefRule, enforced_foreign_keys, keys_not_enforced, ref_rules
from app.services.org_transfer.scrub import SECRET_SHAPES, clean_text_links, scrub_json
from app.services.org_transfer.storage_roles import StorageRoles, current_roles
from app.services.storage.base import StorageProvider
from app.services.org_transfer.registry import (
    CHILD,
    CONTENT,
    DROP,
    EXCLUDE,
    ID_NAMING_TABLES,
    JSON_ALLOWED_KEYS,
    JSON_POLICY,
    JSON_REVIEWED_EMPTY,
    NULLED_COLUMNS,
    ORG,
    REFERENCED,
    ROOT,
    SCRUB,
    SEALED,
    TABLES,
    USER_REDACTIONS,
    USERS,
    exportable_columns,
)

FORMAT = "sprintable-org-bundle"
FORMAT_VERSION = 2  # 2: files (attachments · avatars · channel media) travel inside the bundle and the manifest says which containers they were in (story 5154 piece 4a)
_FETCH = 2000

@dataclass
class TableResult:
    kind: str
    rows: int = 0
    sha256: str = ""
    columns: list[str] = field(default_factory=list)
    dropped: int = 0


@dataclass
class ExportResult:
    path: Path
    manifest: dict[str, Any]


class OrgNotFoundError(LookupError):
    pass


class NoMigrationRecordError(RuntimeError):
    """this database records no migration head (`alembic_version` is missing or empty): a bundle exported from it would say nothing about its schema, and the import refuses such a
    bundle — so the export refuses first, instead of writing a file nobody can take in"""


_UUID_TEXT = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"


def table_where(table_name: str, org_id: uuid.UUID) -> ColumnElement[bool]:
    """The rows of `table_name` that belong to the organization — as one SQL condition. CHILD tables nest their parent's condition."""
    spec = TABLES[table_name]
    tbl: Table = Base.metadata.tables[table_name]
    if spec.kind == ROOT:
        return tbl.c.id == org_id
    if spec.kind == ORG:
        return tbl.c.org_id == org_id
    if spec.kind == CHILD:
        assert spec.via is not None
        col, parent = spec.via
        ptbl: Table = Base.metadata.tables[parent]
        return tbl.c[col].in_(select(ptbl.c.id).where(table_where(parent, org_id)))
    if spec.kind == REFERENCED:
        # the platform rows this organization's personas name: the id is read as text and cast only when it LOOKS like an id (a stray value under the key must not fail the whole export)
        pers = Base.metadata.tables["agent_personas"]
        named = pers.c.config["role_template_id"].astext
        return tbl.c.id.in_(select(case((named.op("~", is_comparison=True)(_UUID_TEXT), cast(named, tbl.c.id.type)))).where(table_where("agent_personas", org_id)))
    if spec.kind == USERS:
        om, mem = Base.metadata.tables["org_members"], Base.metadata.tables["members"]
        return or_(
            tbl.c.id.in_(select(om.c.user_id).where(om.c.org_id == org_id)),
            tbl.c.id.in_(select(mem.c.user_id).where(and_(mem.c.org_id == org_id, mem.c.user_id.is_not(None)))),
        )
    raise ValueError(f"{table_name} is not carried")


async def organization_ids(conn: Any, org_id: uuid.UUID) -> frozenset[str]:
    """the ids a configuration value may name: the organization itself and the rows of `ID_NAMING_TABLES` (people, projects, docs, drafts and versions of posts …). A UUID under an
    allowed key that is none of them is another organization's — or nothing's — and is blanked."""
    ids: set[str] = {str(org_id)}
    for t in ID_NAMING_TABLES:
        tt = Base.metadata.tables[t]
        ids.update(str(i) for i in (await conn.execute(select(tt.c.id).where(table_where(t, org_id)))).scalars())
    # the global role-template catalog is no organization's: a persona may name one of its rows
    rt = Base.metadata.tables["role_templates"]
    ids.update(str(i) for i in (await conn.execute(select(rt.c.id))).scalars())
    return frozenset(ids)


def excluded_in_this_tree() -> dict[str, dict[str, Any]]:
    """the «not carried» lines for the tables THIS server's models declare — a line for a table only the other tree has (billing setup differs between main and develop) is not told to the reader"""
    return {n: {"category": s.category, "reason": s.reason} for n, s in sorted(TABLES.items()) if s.kind == EXCLUDE and n in Base.metadata.tables}


def carried_tables() -> list[str]:
    names = sorted(n for n, s in TABLES.items() if s.kind != EXCLUDE)
    gone = [n for n in names if n not in Base.metadata.tables]
    if gone:  # a line for a carried table this tree has no model for: refuse before cutting anything (registry.table_list_gaps pins it in the tests)
        raise RuntimeError(f"registry carries tables this server's models do not declare: {gone}")
    return names


PROOF_FOREIGN_ITEM = "snapshot item not quoting one of this organization's messages (its words, author and time are withheld too)"


def withhold_foreign_proof_items(value: Any, valid_ids: frozenset[str], blanked: dict[str, int]) -> Any:
    """a story's chat proof quotes messages in `snapshot`. A quoted message that is not PROVEN to be this organization's (no `message_id`, or one that is not among `valid_ids` (which holds only UUIDs)) is possibly someone else's words: the item's `content` ·
    `author_id` · `created_at` go with its `message_id` (the page would not draw the item anyway: it needs all four). Counted in `blanked` once per item (PO decision 12-17)."""
    if not isinstance(value, dict) or not isinstance(value.get("snapshot"), list):
        return value
    items = []
    for it in value["snapshot"]:
        mid = it.get("message_id") if isinstance(it, dict) else None
        # only an item PROVEN to quote one of this organization's messages keeps its words: no id, an id that is not an id, or an id of another organization all lose them (PO 12-17)
        if isinstance(it, dict) and not (isinstance(mid, str) and mid.lower() in valid_ids):
            it = {**it, "content": None, "author_id": None, "created_at": None}
            blanked[PROOF_FOREIGN_ITEM] = blanked.get(PROOF_FOREIGN_ITEM, 0) + 1
        items.append(it)
    return {**value, "snapshot": items}


def _row_values(table_name: str, cols: list[str], row: Any, scrubbed: dict[str, int], blanked_keys: dict[str, dict[str, int]], valid_ids: frozenset[str], links: dict[str, int]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    nulled = NULLED_COLUMNS.get(table_name, ())
    for name in cols:
        v = row._mapping[name]
        if table_name == "users" and name in USER_REDACTIONS:
            v = USER_REDACTIONS[name]
        elif name in nulled:
            v = None
        policy = JSON_POLICY.get((table_name, name))
        if policy in (SCRUB, CONTENT) and v is not None:
            blank_names: dict[str, int] = {}
            if (table_name, name) == ("entity_references", "proof_payload"):
                v = withhold_foreign_proof_items(v, valid_ids, blank_names)
            v, n = scrub_json(v, names=policy == SCRUB, allowed=JSON_ALLOWED_KEYS.get((table_name, name)) if policy == SCRUB else None, blanked=blank_names, valid_ids=valid_ids)
            if n:
                scrubbed[f"{table_name}.{name}"] = scrubbed.get(f"{table_name}.{name}", 0) + n
            for k, c in blank_names.items():
                slot = blanked_keys.setdefault(f"{table_name}.{name}", {})
                slot[k] = slot.get(k, 0) + c
        elif policy == DROP:
            v = None
        elif policy == SEALED:
            pass  # carried as it is: not opened, not scanned for secrets (a ciphertext can look like anything), not counted
        elif isinstance(v, str) and "://" in v and "?" in v:
            # a plain text column (an avatar address, a link someone saved): a signed link loses its signature, the same as inside JSON
            v, n = clean_text_links(v)
            if n:
                links[f"{table_name}.{name}"] = links.get(f"{table_name}.{name}", 0) + n
        out[name] = encode_value(v)
    return out


def _in_org(table: str, org_id: uuid.UUID) -> ColumnElement[bool]:
    """a row of `table` is this organization's: by the registry for a carried table, by its own `org_id` for a table that is not carried (a connection, a desktop setup)"""
    if TABLES[table].kind != EXCLUDE:
        return table_where(table, org_id)
    return Base.metadata.tables[table].c.org_id == org_id


def row_of_another_organization(table: str, org_id: uuid.UUID) -> ColumnElement[bool]:
    """a row of `table` that is POSITIVELY another organization's — not «not this one's». A row that belongs to nobody (an unconfirmed computer setup with no `org_id`, a user who is a member
    of no organization, a child whose parent is gone) is not another's: an id naming it names no organization's row. A user who is a member of this organization AND of another one is this
    one's (the registry says so: the person moves with the organization)."""
    spec = TABLES[table]
    tbl = Base.metadata.tables[table]
    if spec.kind == ROOT:
        return tbl.c.id != org_id
    if spec.kind == USERS:
        om, mem = Base.metadata.tables["org_members"], Base.metadata.tables["members"]
        elsewhere = or_(
            tbl.c.id.in_(select(om.c.user_id).where(om.c.org_id != org_id)),
            tbl.c.id.in_(select(mem.c.user_id).where(and_(mem.c.org_id != org_id, mem.c.user_id.is_not(None)))),
        )
        return and_(elsewhere, not_(func.coalesce(table_where(table, org_id), false())))
    if spec.kind == REFERENCED:
        return false()  # a platform row is nobody's organization
    if spec.kind == CHILD:
        assert spec.via is not None
        col, parent = spec.via
        ptbl = Base.metadata.tables[parent]
        return tbl.c[col].in_(select(ptbl.c.id).where(row_of_another_organization(parent, org_id)))
    return and_(tbl.c.org_id.is_not(None), tbl.c.org_id != org_id)  # ORG, and a table the bundle does not carry (told by its own org_id)


def _row_leaves(table: str, org_id: uuid.UUID, stack: tuple[str, ...] = (), enforced: EnforcedKeys | None = None) -> ColumnElement[bool]:
    """a row of `table` that will be IN the bundle: the organization's own AND every required reference of it lands on a row that is itself in the bundle (down the chain). A row whose
    parent is left out (a story whose project row is gone) is left out too — a row that stayed would name a row the bundle does not hold, and the receiving server could not take it in.
    `stack`: the tables being resolved above this one — a required reference that leads back to one of them is checked by organization only (no endless chain)."""
    base = _in_org(table, org_id)
    if table in stack or TABLES[table].kind == EXCLUDE or table == "users":
        return base
    required = [_reference_ok(r, org_id, stack + (table,), enforced) for r in _rules_of(table, enforced) if not r.nullable]
    return and_(base, *required) if required else base


def _names_a_row_of_organization(rule: RefRule, org_id: uuid.UUID, stack: tuple[str, ...] = (), enforced: EnforcedKeys | None = None) -> ColumnElement[bool]:
    """the value of this column is a row OF THIS ORGANIZATION that goes into the bundle (not another organization's, not nothing, not a row that is left out itself). A typed column
    (`entity_id` + `entity_type`) is checked against the table of ITS type; a type this list does not know cannot be told to be this organization's."""
    tbl = Base.metadata.tables[rule.table]
    col = tbl.c[rule.column]
    if rule.type_column is not None:
        tcol = tbl.c[rule.type_column]
        parts = []
        for kind, target in ENTITY_TABLE.items():
            tt = Base.metadata.tables[target]
            parts.append(and_(tcol == kind, col.in_(select(tt.c.id).where(_in_org(target, org_id)))))
        return func.coalesce(or_(*parts), false())
    conds = []
    for t in rule.targets:
        target = Base.metadata.tables[t]
        conds.append(col.in_(select(target.c[rule.target_column]).where(_row_leaves(t, org_id, stack, enforced))))
    return func.coalesce(or_(*conds), false())


def _reference_ok(rule: RefRule, org_id: uuid.UUID, stack: tuple[str, ...] = (), enforced: EnforcedKeys | None = None) -> ColumnElement[bool]:
    """the reference may leave. A declared foreign key must land on a row of THIS organization. Every other reference may also name NO row at all (a deleted story, an erased user, a
    computer setup that was removed): the source holds the row that way, so it moves that way — only an id that is positively a row of ANOTHER organization is refused. A typed column
    whose type word this list does not know cannot be told apart: it is cut (and counted as «unknown type»)."""
    tbl = Base.metadata.tables[rule.table]
    col = tbl.c[rule.column]
    if not rule.absent_ok:
        return _names_a_row_of_organization(rule, org_id, stack, enforced)
    if rule.type_column is not None:
        tcol = tbl.c[rule.type_column]
        outside = [and_(tcol == kind, col.in_(select(Base.metadata.tables[target].c.id).where(row_of_another_organization(target, org_id))))
                   for kind, target in ENTITY_TABLE.items()]
        return and_(tcol.in_(list(ENTITY_TABLE)), not_(or_(*outside)))
    return and_(*[not_(col.in_(select(Base.metadata.tables[t].c[rule.target_column]).where(row_of_another_organization(t, org_id)))) for t in rule.targets])


def _unmapped_filter(rule: RefRule) -> ColumnElement[bool]:
    tbl = Base.metadata.tables[rule.table]
    return and_(tbl.c[rule.column].is_not(None), or_(tbl.c[rule.type_column].is_(None), tbl.c[rule.type_column].not_in(list(ENTITY_TABLE))))


_RULES_BY_TABLE: dict[EnforcedKeys | None, dict[str, list[RefRule]]] = {}


def _rules_of(table: str, enforced: EnforcedKeys | None = None) -> list[RefRule]:
    """the reference rules of a table for a database that holds keys on `enforced` (None: as the models declare them)"""
    if enforced not in _RULES_BY_TABLE:
        by_table: dict[str, list[RefRule]] = {}
        for r in ref_rules(enforced):
            by_table.setdefault(r.table, []).append(r)
        _RULES_BY_TABLE[enforced] = by_table
    return _RULES_BY_TABLE[enforced].get(table, [])


def _count_secret_shapes(value: Any) -> int:
    if isinstance(value, str):
        return len(SECRET_SHAPES.findall(value))
    if isinstance(value, list):
        return sum(_count_secret_shapes(v) for v in value)
    if isinstance(value, dict):
        return sum(_count_secret_shapes(v) for v in value.values())
    return 0


async def export_org(
    engine: AsyncEngine, org_id: uuid.UUID, dest: Path, *, exported_at: datetime, requested_by: uuid.UUID | None = None, storage: StorageProvider | None = None, roles: StorageRoles | None = None,
    check_something_was_found: bool = True, replace: bool = True,
) -> ExportResult:
    """Write the bundle of `org_id` to `dest` (a file path). `exported_at` is passed in (the manifest says when). The caller has already checked who may do this
    (`access.ensure_org_owner`). `requested_by` makes the owner check part of the export's own snapshot: the same read-only transaction that cuts the data first confirms the
    person is a live owner — an owner switched off a moment after a separate check cannot still take the organization out.
    `storage` / `roles`: where the files are read from and which container each kind of file is in (default: this server's own setup)."""
    if storage is None:
        from app.services.storage import get_storage_provider

        storage = get_storage_provider()
    roles = roles or current_roles()
    collector = Collector(roles)
    blobs_section: dict[str, Any] = {}
    dest = Path(dest)
    if not dest.parent.exists():
        dest.parent.mkdir(parents=True, mode=0o700)
    tmp = dest.with_name(f".{dest.name}.{uuid.uuid4().hex[:8]}.part")
    results: dict[str, TableResult] = {}
    findings: dict[str, int] = {}
    scrubbed: dict[str, int] = {}
    blanked_keys: dict[str, dict[str, int]] = {}
    links: dict[str, int] = {}
    cut: dict[str, int] = {}
    names_nothing: dict[str, int] = {}
    unmapped: dict[str, int] = {}
    org_info: dict[str, Any] = {}
    head: str | None = None
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as raw:
            async with engine.connect() as conn:
                conn = await conn.execution_options(isolation_level="REPEATABLE READ")
                await conn.execute(text("SET TRANSACTION READ ONLY"))
                has_record = (await conn.execute(text("SELECT to_regclass('alembic_version')"))).scalar_one() is not None  # asked first: a failed query would end this transaction
                head = (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar_one_or_none() if has_record else None
                if not head:
                    raise NoMigrationRecordError("this database records no migration head (alembic_version)")
                if requested_by is not None:
                    await ensure_org_owner(conn, org_id, requested_by)  # type: ignore[arg-type]  # only `.execute` is used
                org_tbl = Base.metadata.tables["organizations"]
                org_row = (await conn.execute(select(org_tbl.c.id, org_tbl.c.name, org_tbl.c.slug).where(org_tbl.c.id == org_id))).first()
                if org_row is None:
                    raise OrgNotFoundError(str(org_id))
                org_info = {"id": str(org_row.id), "name": org_row.name, "slug": org_row.slug}
                valid_ids = await organization_ids(conn, org_id)
                enforced = await enforced_foreign_keys(conn)  # the keys THIS database holds: a reference only a model declares may name nothing here, and moves as it is
                with zipfile.ZipFile(raw, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
                    for name in carried_tables():
                        spec, tbl = TABLES[name], Base.metadata.tables[name]
                        order = [tbl.c[c.name] for c in tbl.primary_key]
                        cols = exportable_columns(name)
                        # A row is the organization's by its own `org_id` / its parent — but a row of ours can still NAME a row of another organization (a project access of our
                        # project for their member). A reference leaves only when it lands on a row of THIS organization: an optional one is written as NULL (counted), a required
                        # one takes the row out (counted).
                        rules = {r.column: r for r in _rules_of(name, enforced)} if name != "users" else {}
                        select_cols: list[Any] = []
                        cut_flags: list[str] = []
                        nothing_flags: list[str] = []
                        required_ok: list[ColumnElement[bool]] = []
                        for c in cols:
                            r = rules.get(c)
                            if r is not None and r.nullable:
                                ok = _reference_ok(r, org_id, (), enforced)
                                select_cols.append(case((ok, tbl.c[c]), else_=null()).label(c))
                                select_cols.append(and_(tbl.c[c].is_not(None), not_(ok)).label(f"__cut_{c}"))
                                cut_flags.append(c)
                            else:
                                select_cols.append(tbl.c[c])
                                if r is not None:
                                    required_ok.append(_reference_ok(r, org_id, (), enforced))
                            if r is not None and r.absent_ok:
                                # an id that leaves as written and names NO row at all (not this organization's, not another's): counted per column, so the number moved can be matched with the source
                                select_cols.append(and_(tbl.c[c].is_not(None), _reference_ok(r, org_id, (), enforced), not_(_names_a_row_of_organization(r, org_id, (), enforced))).label(f"__nothing_{c}"))
                                nothing_flags.append(c)
                        for r in rules.values():
                            if r.type_column is not None and r.column in cols:
                                n_un = (await conn.execute(select(func.count()).select_from(tbl).where(table_where(name, org_id), _unmapped_filter(r)))).scalar_one()
                                if n_un:
                                    unmapped[f"{name}.{r.column}"] = n_un
                        base = table_where(name, org_id)
                        q = select(*select_cols).where(base, *required_ok).order_by(*order)
                        if required_ok:
                            res_dropped = (await conn.execute(select(func.count()).select_from(tbl).where(base, not_(and_(*required_ok))))).scalar_one()
                        else:
                            res_dropped = 0
                        h = hashlib.sha256()
                        res = TableResult(kind=spec.kind, columns=cols, dropped=res_dropped)
                        with zf.open(f"data/{name}.jsonl", "w") as out:
                            stream = await conn.stream(q.execution_options(yield_per=_FETCH))
                            async for row in stream:
                                values = _row_values(name, cols, row, scrubbed, blanked_keys, valid_ids, links)
                                collector.row(name, values)
                                for c in cut_flags:
                                    if row._mapping[f"__cut_{c}"]:
                                        cut[f"{name}.{c}"] = cut.get(f"{name}.{c}", 0) + 1
                                for c in nothing_flags:
                                    if row._mapping[f"__nothing_{c}"]:
                                        names_nothing[f"{name}.{c}"] = names_nothing.get(f"{name}.{c}", 0) + 1
                                line = (json.dumps(values, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
                                out.write(line)
                                h.update(line)
                                res.rows += 1
                                # (a SEALED value is not read at all — not even counted)
                                counted = {k: v for k, v in values.items() if JSON_POLICY.get((name, k)) != SEALED}
                                n = sum(_count_secret_shapes(v) for v in counted.values())
                                if n:
                                    for k, v in counted.items():
                                        m = _count_secret_shapes(v)
                                        if m:
                                            findings[f"{name}.{k}"] = findings.get(f"{name}.{k}", 0) + m
                        res.sha256 = h.hexdigest()
                        results[name] = res
                    # the rows are all read: let the database snapshot go before the (slow, large) file downloads — the files are read as they are now, the rows as they were at the snapshot
                    await conn.rollback()
                    blobs_section = await write_files(zf, collector, storage, check_something_was_found=check_something_was_found)
                    manifest = _manifest(org_info, head, exported_at, results, findings, scrubbed, cut, unmapped, blanked_keys, links, names_nothing, roles, collector, blobs_section, keys_not_enforced(enforced))
                    zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True))
            raw.flush()
            os.fsync(raw.fileno())
        if replace:
            os.replace(tmp, dest)
        else:
            _place_without_replacing(tmp, dest)  # raises FileExistsError when `dest` is there (also when it appeared while this export ran)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise
    return ExportResult(path=dest, manifest=manifest)


class DestinationExistsError(FileExistsError):
    """the bundle file's path was taken by someone else while the export ran (and `replace` was not asked for)"""


def _place_without_replacing(tmp: str | Path, dest: Path) -> None:
    """put the finished temp file at `dest` only if nothing is there: a hard link fails with FileExistsError atomically, so two exports to the same new path cannot both win. On a file
    system without hard links the destination is created EXCLUSIVELY (`x`) and filled from the temp file — still never over a file that is there, but the file is visible while it is filled."""
    try:
        os.link(tmp, dest)
    except FileExistsError:
        raise DestinationExistsError(str(dest)) from None
    except OSError:
        try:
            with open(tmp, "rb") as src:  # (opened first: a temp file that cannot be read must not leave an empty `dest`)
                fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)  # owner only, like the temp file (a bundle holds an organization's whole content)
                made = os.fstat(fd)
                try:
                    try:
                        out = os.fdopen(fd, "wb")
                    except BaseException:
                        os.close(fd)
                        raise
                    with out:  # closing flushes: a failure there is a failed copy too
                        shutil.copyfileobj(src, out, 1 << 20)
                except BaseException:
                    try:  # only the file THIS call created: if the path was swapped meanwhile, what is there now is someone else's
                        now = os.stat(dest)
                        if (now.st_dev, now.st_ino) == (made.st_dev, made.st_ino):
                            os.unlink(dest)
                    except OSError:
                        pass
                    raise
        except FileExistsError:
            raise DestinationExistsError(str(dest)) from None
    try:
        os.unlink(tmp)
    except OSError:
        pass  # the bundle IS at `dest`; a leftover temp file is harmless and says nothing about the export


def _manifest(
    org: dict[str, Any], head: str | None, exported_at: datetime, results: dict[str, TableResult], findings: dict[str, int], scrubbed: dict[str, int], cut: dict[str, int], unmapped: dict[str, int], blanked_keys: dict[str, dict[str, int]], links: dict[str, int], names_nothing: dict[str, int],
    roles: StorageRoles, collector: Collector, blobs: dict[str, Any], keys_not_held: list[str],
) -> dict[str, Any]:
    return {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "exported_at": exported_at.isoformat(),
        "organization": org,
        "schema_head": head,
        "tables": {n: {"kind": r.kind, "rows": r.rows, "sha256": r.sha256, "columns": r.columns} for n, r in sorted(results.items())},
        "excluded": excluded_in_this_tree(),
        "redactions": {"users": sorted(USER_REDACTIONS), "nulled_columns": {t: list(c) for t, c in NULLED_COLUMNS.items()}},
        # how many secret-SHAPED strings are inside the people's own words (counted per column, never shown) — a bundle of a team that pasted a key into a chat carries that chat
        "secret_shaped_strings": dict(sorted(findings.items())),
        # what was NOT carried because it did not belong to this organization or could hold a secret — by table · column · count (never the value)
        "references_cut": {
            "optional_references_written_as_null": dict(sorted(cut.items())),
            "rows_left_out_for_a_required_reference_outside_the_organization": {n: r.dropped for n, r in sorted(results.items()) if r.dropped},
            # a typed reference (`entity_id` + `entity_type`) whose type word the reference list does not know cannot be told to be this organization's: it counts as outside
            # (among the two counts above too) — how many rows, by column
            "of_unknown_type": dict(sorted(unmapped.items())),
        },
        # ids that left AS WRITTEN and name no row at all — not this organization's, not another's (a deleted story, an erased user, a removed computer setup …): the source holds the row
        # that way and it moves that way. Per "table.column", rows counted — the number a transfer check sets beside the source's own
        "references_kept_naming_no_row": dict(sorted(names_nothing.items())),
        # keys the models declare and the SOURCE database does not hold: a row may name a row that is not there (a story whose project is gone) — such rows move as they are, counted above
        "keys_not_enforced_by_source": keys_not_held,
        "json_scrubbed": dict(sorted(scrubbed.items())),
        # signed links (a signature / token / key in the query string) whose signature was taken out of a plain text column, by column
        "signed_links_stripped": dict(sorted(links.items())),
        # configuration columns carry a string only under a key the code reads: the key NAMES whose strings were left out (never the values), per column and how many —
        # what the person taking the bundle in has to put back by hand
        "json_blanked_keys": {c: dict(sorted(k.items())) for c, k in sorted(blanked_keys.items())},
        "json_policy": {
            "scrub": sorted(f"{t}.{c}" for (t, c), p in JSON_POLICY.items() if p == SCRUB),
            "scrub_columns_with_no_allowed_key": sorted(f"{t}.{c}" for (t, c), k in JSON_ALLOWED_KEYS.items() if not k),
            # of those: the ones that were read in the code and need no string, each with the reason (an empty one that is NOT here was never read — a test fails on it)
            "scrub_columns_reviewed_empty": {f"{t}.{c}": why for (t, c), why in sorted(JSON_REVIEWED_EMPTY.items())},
            "drop": sorted(f"{t}.{c}" for (t, c), p in JSON_POLICY.items() if p == DROP),
            "sealed_carried_as_written": sorted(f"{t}.{c}" for (t, c), p in JSON_POLICY.items() if p == SEALED),
            "content": len([1 for p in JSON_POLICY.values() if p == CONTENT]),
        },
        # the server the bundle comes from: its storage kind and the container each kind of file was in — the server taking it in puts the files in ITS containers and writes the addresses to match
        "storage": {
            **roles.as_manifest(),
            # per column that holds an address of a stored file: how many are an address of this server's own container (they move) and how many are something else (left as written)
            "addresses": {c: {"ours": a.ours, "not_ours": a.not_ours} for c, a in sorted(collector.addresses.items())},
        },
        "blobs": blobs,
    }
