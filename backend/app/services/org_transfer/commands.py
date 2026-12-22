"""story 5154 piece 4b — the two commands a person runs to carry an organization: EXPORT it into a bundle file, IMPORT a bundle file into this server.

One layer for every way of running them (the command line `python -m app.services.org_transfer`, and — piece 4c — the in-app command): a command takes plain arguments and returns a
`CommandResult` — a verdict, a few tables of counts, notes — that renders as text for a terminal and as JSON for a program. Nothing here prints and nothing here exits.
"""
from __future__ import annotations

import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.database import Base
from app.services import moved_org as moved
from app.services.org_transfer.access import NotOrgOwnerError
from app.services.org_transfer.blob_files import BlobReadError, FileWriteError
from app.services.org_transfer.bundle import BundleError, BundleReader
from app.services.org_transfer.exporter import DestinationExistsError, NoMigrationRecordError, OrgNotFoundError, export_org
from app.services.org_transfer.importer import ImportRefused, import_bundle
from app.services.org_transfer.storage_roles import StorageRoles
from app.services.storage.base import StorageProvider

OK, REFUSED, FAILED = 0, 2, 1  # exit codes: done · the bundle / request is not taken (nothing written) · something went wrong


@dataclass
class Table:
    title: str
    columns: list[str]
    rows: list[list[Any]]


@dataclass
class CommandResult:
    command: str  # "export" | "import" | "moved on" | "moved off" | "moved status"
    ok: bool
    summary: str
    dry_run: bool = False
    tables: list[Table] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    _code: int = FAILED  # the exit code of a command that did not succeed

    @property
    def exit_code(self) -> int:
        return OK if self.ok else self._code

    def as_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d.pop("_code", None)
        d["exit_code"] = self.exit_code
        return d

    def text(self) -> str:
        """a terminal's rendering: the verdict, then each table of counts with aligned columns, then the notes"""
        out = [("[dry run — nothing was written] " if self.dry_run else "") + self.summary]
        for t in self.tables:
            if not t.rows:
                continue
            cells = [[str(c) for c in t.columns]] + [[str(c) for c in r] for r in t.rows]
            widths = [max(len(r[i]) for r in cells) for i in range(len(t.columns))]
            out.append("")
            out.append(t.title)
            for n, r in enumerate(cells):
                out.append("  " + "  ".join(c.ljust(widths[i]) if i == 0 else c.rjust(widths[i]) for i, c in enumerate(r)).rstrip())
                if n == 0:
                    out.append("  " + "  ".join("-" * w for w in widths))
        if self.notes:
            out.append("")
            out.extend(f"- {n}" for n in self.notes)
        return "\n".join(out) + "\n"


def _refused(command: str, summary: str, notes: list[str] | None = None, *, dry_run: bool = False) -> CommandResult:
    r = CommandResult(command, False, summary, dry_run=dry_run, notes=list(notes or []))
    r._code = REFUSED
    return r


def _failed(command: str, summary: str, notes: list[str] | None = None) -> CommandResult:
    r = CommandResult(command, False, summary, notes=list(notes or []))
    r._code = FAILED
    return r


async def resolve_organization(engine: AsyncEngine, ref: str) -> uuid.UUID | None:
    """an organization named by its id or by its slug, or None"""
    orgs = Base.metadata.tables["organizations"]
    try:
        as_id = uuid.UUID(ref)
    except ValueError:
        as_id = None
    async with engine.connect() as conn:
        # an id first; a slug that merely LOOKS like an id still answers (an id and a slug cannot both be the same text of two organizations in practice, but an id wins if they were)
        if as_id is not None:
            row = (await conn.execute(select(orgs.c.id).where(orgs.c.id == as_id))).first()
            if row:
                return row[0]
        row = (await conn.execute(select(orgs.c.id).where(orgs.c.slug == ref))).first()
    return row[0] if row else None


def _bytes(n: int) -> str:
    return f"{n:,}"


async def export_command(
    engine: AsyncEngine, *, org: str, out: Path, as_user: uuid.UUID | None = None, force: bool = False, storage: StorageProvider | None = None, roles: StorageRoles | None = None,
    check_something_was_found: bool = True, now: datetime | None = None,
) -> CommandResult:
    """Write the bundle of the organization `org` (id or slug) to `out`. `as_user`: only an owner of the organization may export — name who is asking (the command line of a server's own
    operator leaves it out: the machine's operator is the authority there). `force`: replace an existing file."""
    if out.exists() and not force:
        return _refused("export", f"{out} already exists — nothing was written (use --force to replace it)")
    org_id = await resolve_organization(engine, org)
    if org_id is None:
        return _refused("export", f"no organization {org!r} on this server — nothing was written")
    try:
        res = await export_org(engine, org_id, out, exported_at=now or datetime.now(timezone.utc), requested_by=as_user, storage=storage, roles=roles, check_something_was_found=check_something_was_found, replace=force)
    except NotOrgOwnerError:
        return _refused("export", "only an owner of the organization can export it — nothing was written")
    except OrgNotFoundError:
        return _refused("export", f"no organization {org!r} on this server — nothing was written")
    except NoMigrationRecordError:
        return _refused("export", "this server's database records no migration head (alembic_version), so a bundle from it could not be taken in anywhere — nothing was written")
    except DestinationExistsError:
        return _refused("export", f"{out} appeared while the export ran — nothing was written (use --force to replace it)")
    except BlobReadError as e:
        return _failed("export", f"the files could not be read from this server's storage — nothing was written: {e}")
    except OSError as e:
        return _failed("export", f"the bundle file could not be written to {out} — nothing was left there: {type(e).__name__}: {e}")
    m = res.manifest
    r = CommandResult("export", True, f"exported {m['organization']['name']!r} ({m['organization']['slug']}) to {res.path}")
    r.tables.append(Table("tables", ["table", "kind", "rows", "left out"], [[n, t["kind"], t["rows"], m["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"].get(n, 0)] for n, t in m["tables"].items() if t["rows"]]))
    b = m["blobs"]
    r.tables.append(Table("files", ["kind of file", "files", "bytes"], [[role, v["files"], _bytes(v["bytes"])] for role, v in b["by_role"].items()] + [["total", b["files"], _bytes(b["bytes"])]]))
    nc = {k: v for k, v in b["not_carried"].items() if v}
    if nc:
        r.tables.append(Table("files the rows name that the bundle does not hold", ["why", "files"], [[k.replace("_", " "), v] for k, v in nc.items()]))
        if nc.get("missing_old_bucket_address"):
            r.notes.append(f"{nc['missing_old_bucket_address']} file(s) are named only by an address of the old attachments bucket and this server does not hold them: not carried, the addresses stay as written")
    r.tables.append(Table("addresses of stored files", ["column", "this server's own", "something else (left as written)"], [[c, a["ours"], a["not_ours"]] for c, a in m["storage"]["addresses"].items()]))
    if m["secret_shaped_strings"]:
        r.notes.append(f"{sum(m['secret_shaped_strings'].values())} secret-shaped string(s) sit inside people's own words (counted per column in the manifest, never shown)")
    cut = sum(m["references_cut"]["optional_references_written_as_null"].values())
    if cut:
        r.notes.append(f"{cut} optional reference(s) to something outside the organization were written as empty")
    return r


async def import_command(
    engine: AsyncEngine, *, bundle: Path, dry_run: bool = False, dangling: str = "refuse", storage: StorageProvider | None = None, roles: StorageRoles | None = None,
    user_map: dict[str, str] | None = None,
) -> CommandResult:
    """Take the bundle file into this server's database and storage. `user_map`: bundle person id → the account of this server that person IS (chosen by whoever imports, never guessed). `dry_run`: do everything but write — the files are checked and planned, the rows are put in inside a transaction that
    is then rolled back — and say what would happen."""
    if not bundle.is_file():
        return _refused("import", f"{bundle} is not a file — nothing was written", dry_run=dry_run)
    try:
        with BundleReader(bundle) as reader:
            rep = await import_bundle(engine, reader, user_map=user_map, dry_run=dry_run, dangling=dangling, storage=storage, roles=roles)
    except BundleError as e:
        return _refused("import", f"not a bundle this server can take in — nothing was written: {e}", dry_run=dry_run)
    except ImportRefused as e:
        left = list(getattr(e, "__notes__", []))
        # «nothing was written» is said only when it is true: a file this import put that could not be taken away again is named
        head = "the bundle is not taken in — no row was written, but " + left[0] if left else f"the bundle is not taken in — nothing was written: {e.summary}"
        return _refused("import", head, ([e.summary] if left else []) + e.problems + left[1:], dry_run=dry_run)
    except FileWriteError as e:
        return _failed("import", f"a file could not be put into this server's storage — no row was written: {e}", list(getattr(e, "__notes__", [])))
    except OSError as e:
        return _failed("import", f"the bundle could not be read or its files written: {type(e).__name__}: {e}", list(getattr(e, "__notes__", [])))
    org = rep.organization
    verb = "would be taken in" if dry_run else "was taken in"
    r = CommandResult("import", True, f"{org['name']!r} ({org['slug']}) {verb}: {rep.inserted_total} row(s) {'would be ' if dry_run else ''}added", dry_run=dry_run)
    rows = [[n, t.bundle_rows, t.inserted, t.already_there, t.mapped_away, t.emptied_refs] for n, t in rep.tables.items() if t.bundle_rows]
    r.tables.append(Table("tables", ["table", "in the bundle", "added", "already there", "mapped away", "emptied"], rows))
    f = rep.files
    planned = sum(v["files"] for v in f.by_role.values())  # every file of the bundle this server is to hold: the ones already there plus the ones to put
    r.tables.append(Table("files", ["", "files"], [["would be put" if dry_run else "put", planned - f.already_there if dry_run else f.put], ["already there (same bytes)", f.already_there]] + [[f"not in the bundle: {k.replace('_', ' ')}", v] for k, v in f.not_carried_by_the_bundle.items()]))
    cols = sorted(set(rep.addresses_rewritten) | set(rep.addresses_left_as_written))
    r.tables.append(Table("addresses of stored files", ["column", "written for this server", "left as written"], [[c, rep.addresses_rewritten.get(c, 0), rep.addresses_left_as_written.get(c, 0)] for c in cols]))
    if rep.user_map:
        r.tables.append(Table("people mapped onto this server's accounts", ["column", "ids rewritten"], [[c, n] for c, n in sorted(rep.people_rewritten.items())]))
        r.notes.append(f"{len(rep.user_map)} person(s) of the bundle are this server's own account(s): their row is not written, and every id of theirs in the bundle now names this server's account")
    if rep.role_templates:
        pointed = rep.role_templates.get("personas_pointed_at_the_row_here", 0)
        r.tables.append(Table("role templates the agents' roles name", ["", "templates"], [[k.replace("_", " "), v] for k, v in rep.role_templates.items() if k != "personas_pointed_at_the_row_here"]))
        if pointed:
            r.notes.append(f"{pointed} agent persona(s) were pointed at the role template this server already holds (same name, another id)")
    r.tables.append(Table("references kept that name a table this bundle does not carry", ["column", "rows"], [[c, n] for c, n in sorted(rep.kept_refs_to_tables_not_carried.items())]))
    if rep.dangling:
        r.notes.append(f"{sum(d.count for d in rep.dangling)} row(s) pointed outside the bundle and were emptied (--dangling empty)")
    if rep.sequences_moved:
        r.notes.append(f"{len(rep.sequences_moved)} sequence(s) moved past the imported numbers")
    if rep.l2_cursor:
        act = rep.l2_cursor["action"]
        if act == "left":
            r.notes.append("this server's activity worker has never run here and the server has activity of its own: turning it on (L2_TRIGGER_ENABLED) reads ALL of the activity from the start, imported or not — the same as before this import")
        elif act in ("moved", "created"):
            r.notes.append(f"the activity worker's position was put past the imported activities ({rep.l2_cursor['from']} → {rep.l2_cursor['to']}) so it does not read them as new")
    if dry_run:
        r.notes.append("a dry run: no row and no file was written; run again without --dry-run to take it in")
    return r


async def moved_on_command(engine: AsyncEngine, *, org: str, moved_to: str, app_is_stopped: bool = False, billing_continues: bool = False) -> CommandResult:
    """story 5225: the organization lives at `moved_to` now — refuse every write to it here. On already: made anew with this address (and on the tables that came since)."""
    org_id = await resolve_organization(engine, org)
    if org_id is None:
        return _refused("moved on", f"no organization {org!r} on this server — nothing was changed")
    try:
        state, tables = await moved.switch_on(engine, org_id, moved_to, app_is_stopped=app_is_stopped, billing_continues=billing_continues)
    except moved.MovedOrgError as e:
        return (_failed if e.problem in ("locked", "sending") else _refused)("moved on", str(e))
    r = CommandResult("moved on", True, f"{org!r} ({org_id}) is read-only on this server now: it lives at {state.moved_to}")
    r.notes.append(f"{tables} tables refuse a write to its rows; reading, signing in and every other organization go on as before")
    if billing_continues:
        r.notes.append("billing was not looked at (--billing-continues): a subscription or payment it has here goes on being charged")
    r.notes.append("take it away with: python -m app.services.org_transfer moved off " + org)
    return r


async def moved_off_command(engine: AsyncEngine, *, org: str) -> CommandResult:
    org_id = await resolve_organization(engine, org)
    if org_id is None:
        return _refused("moved off", f"no organization {org!r} on this server — nothing was changed")
    try:
        n = await moved.switch_off(engine, org_id)
    except moved.MovedOrgError as e:
        return (_failed if e.problem == "locked" else _refused)("moved off", str(e))
    return CommandResult("moved off", True, f"{org!r} ({org_id}) takes writes on this server again ({n} triggers removed)")


async def moved_status_command(engine: AsyncEngine) -> CommandResult:
    async with engine.connect() as conn:
        state = await moved.moved_orgs(conn)
        orgs = Base.metadata.tables["organizations"]
        slugs = dict((await conn.execute(select(orgs.c.id, orgs.c.slug).where(orgs.c.id.in_(list(state))))).all()) if state else {}
        open_ = {i: await moved.uncovered_tables(conn, i) for i in state}
    if not state:
        return CommandResult("moved status", True, "no organization of this server is marked as moved")
    r = CommandResult("moved status", True, f"{len(state)} organization(s) of this server are read-only: they live elsewhere now")
    r.tables.append(Table("moved organizations", ["organization", "id", "lives at", "since", "tables not covered"], [[slugs.get(i, "?"), str(i), m.moved_to or "?", m.since or "?", len(open_[i])] for i, m in state.items()]))
    for i, names in open_.items():
        if names:
            r.notes.append(f"{slugs.get(i, i)}: a write to {', '.join(names)} is NOT refused (the table came after the switch) — run «moved on» again")
    return r
