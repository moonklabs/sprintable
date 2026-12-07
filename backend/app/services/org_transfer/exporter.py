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
import re
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Table, and_, or_, select, text
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.sql.elements import ColumnElement

from app.core.database import Base
from app.services.org_transfer.encode import encode_value
from app.services.org_transfer.registry import (
    CHILD,
    EXCLUDE,
    NULLED_COLUMNS,
    ORG,
    ROOT,
    TABLES,
    USER_REDACTIONS,
    USERS,
    exportable_columns,
)

FORMAT = "sprintable-org-bundle"
FORMAT_VERSION = 1
_FETCH = 2000

# shapes of secrets a person may have pasted into a message or a doc. Only COUNTED per column (never the value) so the owner knows what the bundle holds; a person's own words are
# carried as they wrote them.
_SECRET_SHAPES = re.compile(
    r"(-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_\-]{20,}|\bghp_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bxox[abprs]-[A-Za-z0-9\-]{10,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,})"
)


@dataclass
class TableResult:
    kind: str
    rows: int = 0
    sha256: str = ""
    columns: list[str] = field(default_factory=list)


@dataclass
class ExportResult:
    path: Path
    manifest: dict[str, Any]


class OrgNotFoundError(LookupError):
    pass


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
    if spec.kind == USERS:
        om, mem = Base.metadata.tables["org_members"], Base.metadata.tables["members"]
        return or_(
            tbl.c.id.in_(select(om.c.user_id).where(om.c.org_id == org_id)),
            tbl.c.id.in_(select(mem.c.user_id).where(and_(mem.c.org_id == org_id, mem.c.user_id.is_not(None)))),
        )
    raise ValueError(f"{table_name} is not carried")


def carried_tables() -> list[str]:
    return sorted(n for n, s in TABLES.items() if s.kind != EXCLUDE)


def _row_values(table_name: str, cols: list[str], row: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    nulled = NULLED_COLUMNS.get(table_name, ())
    for name in cols:
        v = row._mapping[name]
        if table_name == "users" and name in USER_REDACTIONS:
            v = USER_REDACTIONS[name]
        elif name in nulled:
            v = None
        out[name] = encode_value(v)
    return out


def _count_secret_shapes(value: Any) -> int:
    if isinstance(value, str):
        return len(_SECRET_SHAPES.findall(value))
    if isinstance(value, list):
        return sum(_count_secret_shapes(v) for v in value)
    if isinstance(value, dict):
        return sum(_count_secret_shapes(v) for v in value.values())
    return 0


async def export_org(engine: AsyncEngine, org_id: uuid.UUID, dest: Path, *, exported_at: datetime) -> ExportResult:
    """Write the bundle of `org_id` to `dest` (a file path). `exported_at` is passed in (the manifest says when). The caller has already checked who may do this
    (`access.ensure_org_owner`)."""
    dest = Path(dest)
    if not dest.parent.exists():
        dest.parent.mkdir(parents=True, mode=0o700)
    tmp = dest.with_name(f".{dest.name}.{uuid.uuid4().hex[:8]}.part")
    results: dict[str, TableResult] = {}
    findings: dict[str, int] = {}
    org_info: dict[str, Any] = {}
    head: str | None = None
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as raw:
            async with engine.connect() as conn:
                conn = await conn.execution_options(isolation_level="REPEATABLE READ")
                await conn.execute(text("SET TRANSACTION READ ONLY"))
                org_tbl = Base.metadata.tables["organizations"]
                org_row = (await conn.execute(select(org_tbl.c.id, org_tbl.c.name, org_tbl.c.slug).where(org_tbl.c.id == org_id))).first()
                if org_row is None:
                    raise OrgNotFoundError(str(org_id))
                org_info = {"id": str(org_row.id), "name": org_row.name, "slug": org_row.slug}
                head = (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar_one_or_none()
                with zipfile.ZipFile(raw, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
                    for name in carried_tables():
                        spec, tbl = TABLES[name], Base.metadata.tables[name]
                        order = [tbl.c[c.name] for c in tbl.primary_key]
                        cols = exportable_columns(name)
                        q = select(*[tbl.c[c] for c in cols]).where(table_where(name, org_id)).order_by(*order)
                        h = hashlib.sha256()
                        res = TableResult(kind=spec.kind, columns=cols)
                        with zf.open(f"data/{name}.jsonl", "w") as out:
                            stream = await conn.stream(q.execution_options(yield_per=_FETCH))
                            async for row in stream:
                                values = _row_values(name, cols, row)
                                line = (json.dumps(values, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
                                out.write(line)
                                h.update(line)
                                res.rows += 1
                                n = sum(_count_secret_shapes(v) for v in values.values())
                                if n:
                                    for k, v in values.items():
                                        m = _count_secret_shapes(v)
                                        if m:
                                            findings[f"{name}.{k}"] = findings.get(f"{name}.{k}", 0) + m
                        res.sha256 = h.hexdigest()
                        results[name] = res
                    manifest = _manifest(org_info, head, exported_at, results, findings)
                    zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True))
            raw.flush()
            os.fsync(raw.fileno())
        os.replace(tmp, dest)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise
    return ExportResult(path=dest, manifest=manifest)


def _manifest(org: dict[str, Any], head: str | None, exported_at: datetime, results: dict[str, TableResult], findings: dict[str, int]) -> dict[str, Any]:
    return {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "exported_at": exported_at.isoformat(),
        "organization": org,
        "schema_head": head,
        "tables": {n: {"kind": r.kind, "rows": r.rows, "sha256": r.sha256, "columns": r.columns} for n, r in sorted(results.items())},
        "excluded": {n: {"category": s.category, "reason": s.reason} for n, s in sorted(TABLES.items()) if s.kind == EXCLUDE},
        "redactions": {"users": sorted(USER_REDACTIONS), "nulled_columns": {t: list(c) for t, c in NULLED_COLUMNS.items()}},
        # how many secret-SHAPED strings are inside the people's own words (counted per column, never shown) — a bundle of a team that pasted a key into a chat carries that chat
        "secret_shaped_strings": dict(sorted(findings.items())),
        "blobs": {"carried": False, "note": "files are carried by a later piece of story 5154"},
    }
