"""story 5154 piece 4a — the files inside a bundle: written by the exporter, checked by the reader, put into the receiving server's storage by the importer.

Layout: `files/index.jsonl` (one line per file: role · the source's container · path · bytes · sha256 · status …) and `files/<key>` (the bytes; the key comes from `blobs.blob_key`, so the
index cannot name a file the bundle does not hold under another name). The manifest carries the index's checksum and the totals; a file that could not be carried (missing in the source
storage, too large) is a line of the index with its status, counted in the manifest — never silently absent.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import zipfile
from dataclasses import dataclass, field
from typing import Any

from app.services.org_transfer.blobs import MAX_BLOB_BYTES, BlobRef, Collector, blob_key, valid_container_name, valid_object_path
from app.services.org_transfer.storage_roles import AVATARS, CHANNEL_MEDIA, MEMO, OTHER, ROLES, StorageRoles
from app.services.storage.base import StorageProvider

INDEX = "files/index.jsonl"
_CONCURRENCY = 8
OK, MISSING, TOO_LARGE = "ok", "missing", "too_large"


class BlobReadError(RuntimeError):
    """a file could not be read from the source storage for a reason that is not «it is not there» (credentials, network): the export stops — a missing file is counted, an unreadable one is not guessed to be missing"""


def _is_not_found(exc: BaseException) -> bool:
    if isinstance(exc, FileNotFoundError):
        return True
    name = type(exc).__name__
    if name in ("NotFound", "NoSuchKey"):
        return True
    resp = getattr(exc, "response", None)
    if isinstance(resp, dict):
        return str((resp.get("Error") or {}).get("Code")) in ("NoSuchKey", "404", "NotFound")
    return False


async def _read(provider: StorageProvider, ref: BlobRef, size: int | None = None) -> tuple[str, bytes | None]:
    if size is not None and size > MAX_BLOB_BYTES:
        return TOO_LARGE, None  # the storage says how big it is: a file over the cap is never downloaded
    try:
        data = await provider.download_object(ref.container, ref.path)
    except Exception as exc:  # noqa: BLE001 — classified right here
        if _is_not_found(exc):
            return MISSING, None
        raise BlobReadError(f"cannot read {ref.role} file from the source storage: {type(exc).__name__}") from exc
    if len(data) > MAX_BLOB_BYTES:
        return TOO_LARGE, None
    return OK, data


_UNKNOWN_SIZE_WEIGHT = MAX_BLOB_BYTES  # a file whose size the storage did not tell (absent, or could not be looked at) is read alone: it may be as large as the cap


def _batches(refs: list[tuple[str, BlobRef]], sizes: dict[str, int | None]) -> list[list[tuple[str, BlobRef]]]:
    """groups of at most `_CONCURRENCY` files whose sizes (as the STORAGE reports them, not as a row declared them) together stay within one file's cap — what is held in memory at once
    is bounded by it, not by 8 × the cap. A file whose size the storage did not tell is read alone."""
    out: list[list[tuple[str, BlobRef]]] = []
    cur: list[tuple[str, BlobRef]] = []
    weight = 0
    for item in refs:
        known = sizes.get(item[0])
        w = min(known if known is not None else _UNKNOWN_SIZE_WEIGHT, MAX_BLOB_BYTES)
        if cur and (len(cur) >= _CONCURRENCY or weight + w > MAX_BLOB_BYTES):
            out.append(cur)
            cur, weight = [], 0
        cur.append(item)
        weight += w
    if cur:
        out.append(cur)
    return out


_CANARY_MIN_FILES = 5


async def write_files(zf: zipfile.ZipFile, collector: Collector, provider: StorageProvider, *, check_something_was_found: bool = True) -> dict[str, Any]:
    """read every collected file from the source storage and write it into the bundle; returns the manifest's `blobs` section"""
    refs = sorted(collector.refs.items())
    lines: list[bytes] = []
    totals = {"files": 0, "bytes": 0}
    by_role: dict[str, dict[str, int]] = {}
    problems = {"missing": 0, "missing_all_rows_deleted": 0, "missing_old_bucket_address": 0, "too_large": 0, "size_differs_from_row": 0, "sha256_differs_from_row": 0}
    sizes: dict[str, int | None] = {}
    for i in range(0, len(refs), _CONCURRENCY):
        chunk = refs[i:i + _CONCURRENCY]
        for (key, _), size in zip(chunk, await asyncio.gather(*[provider.head_object(ref.container, ref.path) for _, ref in chunk])):
            sizes[key] = size
    for batch in _batches(refs, sizes):
        got = await asyncio.gather(*[_read(provider, ref, sizes.get(key)) for key, ref in batch])
        for (key, ref), (status, data) in zip(batch, got):
            entry: dict[str, Any] = {"key": key, "role": ref.role, "container": ref.container, "path": ref.path, "status": status, "content_type": ref.content_type, "sources": sorted(ref.sources), "live": ref.live}
            if ref.legacy_only:
                entry["old_bucket_address_only"] = True
            if status == OK and data is not None:
                sha = hashlib.sha256(data).hexdigest()
                entry.update(bytes=len(data), sha256=sha)
                with zf.open(f"files/{key}", "w", force_zip64=True) as out:
                    out.write(data)
                totals["files"] += 1
                totals["bytes"] += len(data)
                slot = by_role.setdefault(ref.role, {"files": 0, "bytes": 0})
                slot["files"] += 1
                slot["bytes"] += len(data)
                if ref.declared_bytes is not None and ref.declared_bytes != len(data):
                    problems["size_differs_from_row"] += 1
                if ref.declared_sha256 and ref.declared_sha256 != sha:
                    problems["sha256_differs_from_row"] += 1
            elif status == MISSING:
                problems["missing_old_bucket_address" if ref.legacy_only else "missing" if ref.live else "missing_all_rows_deleted"] += 1
            else:
                problems["too_large"] += 1
            lines.append((json.dumps(entry, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8"))
    if check_something_was_found and len(refs) >= _CANARY_MIN_FILES and totals["files"] == 0 and problems["missing"] > 0:
        # a misspelled bucket or a wrong storage root looks exactly like «every file is gone» — an export of an organization with several files that finds not one of them is stopped, not written
        # (`check_something_was_found=False` says «I know»; a handful of files all gone is plausible, so the check starts at `_CANARY_MIN_FILES`)
        raise BlobReadError(f"none of the {len(refs)} files the rows name was found in the source storage — check the storage settings (provider, bucket / root) of this server")
    index = b"".join(lines)
    zf.writestr(INDEX, index)
    return {
        "carried": True,
        "listed": len(refs),
        "files": totals["files"],
        "bytes": totals["bytes"],
        "by_role": dict(sorted(by_role.items())),
        # a file the rows name that the bundle does NOT hold, and why (counts; the line of the index says which)
        "not_carried": problems,
        "index_sha256": hashlib.sha256(index).hexdigest(),
        "max_file_bytes": MAX_BLOB_BYTES,
    }


def read_index(zf: zipfile.ZipFile) -> list[dict[str, Any]]:
    try:
        raw = zf.read(INDEX)
    except KeyError:
        return []
    return [json.loads(line) for line in raw.decode("utf-8").splitlines() if line]


def check_files(zf: zipfile.ZipFile, manifest: dict[str, Any]) -> list[str]:
    """what is wrong with the files of a bundle (empty: nothing). Everything is verified before anything is written: the index against the manifest, every entry against its own key, every file
    against its checksum and size, and no file the index does not name."""
    blobs = manifest.get("blobs") or {}
    names = set(zf.namelist())
    if not blobs.get("carried"):
        return [f"unexpected {n}" for n in sorted(names) if n.startswith("files/")]
    problems: list[str] = []
    if INDEX not in names:
        return ["the manifest says files are carried but files/index.jsonl is missing"]
    index_bytes = zf.read(INDEX)
    if hashlib.sha256(index_bytes).hexdigest() != blobs.get("index_sha256"):
        return ["files/index.jsonl does not match the manifest's checksum — the bundle is damaged or was changed"]
    entries = read_index(zf)
    if len(entries) != blobs.get("listed"):
        problems.append(f"the manifest lists {blobs.get('listed')} files, the index {len(entries)}")
    named: set[str] = set()
    total_bytes = 0
    carried = 0
    counted = {"missing": 0, "missing_all_rows_deleted": 0, "missing_old_bucket_address": 0, "too_large": 0}
    per_role: dict[str, dict[str, int]] = {}
    for e in entries:
        role, container, path, status = e.get("role"), e.get("container"), e.get("path"), e.get("status")
        if role not in ROLES or not isinstance(container, str) or not isinstance(path, str) or status not in (OK, MISSING, TOO_LARGE):
            problems.append("an index line is not well formed")
            continue
        if not valid_object_path(path) or not valid_container_name(container):
            problems.append(f"an index line names a path or container that is not allowed (role {role})")
            continue
        if e.get("key") != blob_key(role, container, path):
            problems.append(f"an index line's key does not belong to its path (role {role})")
            continue
        if role != OTHER and container != (manifest.get("storage", {}).get("containers") or {}).get(role):
            problems.append(f"an index line's container is not the manifest's container for its role (role {role})")
            continue
        if status == MISSING:
            counted["missing_old_bucket_address" if e.get("old_bucket_address_only") else "missing" if e.get("live") else "missing_all_rows_deleted"] += 1
        elif status == TOO_LARGE:
            counted["too_large"] += 1
        if status != OK:
            continue
        if not isinstance(e.get("bytes"), int) or e["bytes"] > MAX_BLOB_BYTES:
            problems.append(f"a file is larger than the {MAX_BLOB_BYTES} bytes a bundle may carry (role {role})")
            continue
        member = f"files/{e['key']}"
        named.add(member)
        if member not in names:
            problems.append(f"the index names a file the bundle does not hold (role {role})")
            continue
        h = hashlib.sha256()
        size = 0
        with zf.open(member) as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
                size += len(chunk)
        if h.hexdigest() != e.get("sha256") or size != e.get("bytes"):
            problems.append(f"a file's bytes do not match the index (role {role}) — the bundle is damaged or was changed")
            continue
        carried += 1
        total_bytes += size
        slot = per_role.setdefault(role, {"files": 0, "bytes": 0})
        slot["files"] += 1
        slot["bytes"] += size
    extra = sorted(n for n in names if n.startswith("files/") and n != INDEX and n not in named)
    if extra:
        problems.append(f"{len(extra)} file(s) in the bundle are not in the index")
    if carried != blobs.get("files") or total_bytes != blobs.get("bytes"):
        problems.append(f"the manifest says {blobs.get('files')} files / {blobs.get('bytes')} bytes, the bundle holds {carried} / {total_bytes}")
    said = blobs.get("not_carried") or {}
    if any(said.get(k, 0) != v for k, v in counted.items()) or dict(sorted(per_role.items())) != (blobs.get("by_role") or {}):
        problems.append("the manifest's counts of files by kind / not carried do not match the index")
    return problems


@dataclass
class FilesReport:
    put: int = 0  # files this import put (a dry run: would put)
    already_there: int = 0  # the same bytes were already in the receiving container
    not_carried_by_the_bundle: dict[str, int] = field(default_factory=dict)  # copied from the manifest: missing in the source, too large
    by_role: dict[str, dict[str, int]] = field(default_factory=dict)


@dataclass
class PlannedFile:
    entry: dict[str, Any]
    container: str  # THIS server's container
    present: bool = False


def target_container(role: str, entry: dict[str, Any], target: StorageRoles) -> str | None:
    return entry["container"] if role == OTHER else target.container(role)


async def plan_files(zf: zipfile.ZipFile, manifest: dict[str, Any], provider: StorageProvider, target: StorageRoles) -> tuple[list[PlannedFile], FilesReport, list[str]]:
    """what this server would do with the bundle's files — nothing is written. Problems (refusals): a role this server has no container for, a file already here with other bytes."""
    report = FilesReport()
    blobs = manifest.get("blobs") or {}
    problems: list[str] = []
    planned: list[PlannedFile] = []
    if not blobs.get("carried"):
        return planned, report, problems
    report.not_carried_by_the_bundle = {k: v for k, v in (blobs.get("not_carried") or {}).items() if v}
    no_container: dict[str, int] = {}
    for e in read_index(zf):
        if e["status"] != OK:
            continue
        container = target_container(e["role"], e, target)
        if container is None:
            no_container[e["role"]] = no_container.get(e["role"], 0) + 1
            continue
        planned.append(PlannedFile(entry=e, container=container))
    # (a container of the source's own role containers is not a clash: a re-import onto a server with the same names puts a file back where it was)
    # (only the SAME role under the same name: a source avatars container named like this server's attachments container is a clash)
    src_c = (manifest.get("storage") or {}).get("containers") or {}
    # a container name is a clash when ANY of this server's role containers has it while the source's container of that role had another name
    ours = {c for r in (MEMO, AVATARS, CHANNEL_MEDIA) if (c := target.container(r)) and src_c.get(r) != c}
    clash = sum(1 for e in read_index(zf) if e["status"] == OK and e["role"] == OTHER and e["container"] in ours)
    if clash:
        # a file the bundle says is in some OTHER container moves under that name; if the name is one of this server's own containers for avatars / attachments / channel media it would be
        # added into a container the app reads as such (never over a file with other bytes — that is refused — but a file the source never had there)
        problems.append(f"{clash} file(s) of the bundle are in a container named like one of this server's own containers for attachments / avatars / channel media — taken in as such they would be added to it")
    for role, n in sorted(no_container.items()):
        problems.append(f"{n} {role} file(s) in the bundle, and this server has no container for that kind of file (set it, or take the bundle in on a server that has one)")
    conflicts: list[str] = []
    for i in range(0, len(planned), _CONCURRENCY):
        batch = planned[i:i + _CONCURRENCY]
        sizes = await asyncio.gather(*[provider.head_object(p.container, p.entry["path"]) for p in batch])
        for p, size in zip(batch, sizes):
            if size is None:
                continue
            if size == p.entry["bytes"] and hashlib.sha256(await provider.download_object(p.container, p.entry["path"])).hexdigest() == p.entry["sha256"]:
                p.present = True
                report.already_there += 1
            else:
                conflicts.append(f"{p.entry['role']}: a file is already in this server's container with other bytes (e.g. {p.entry['path'][:80]})")
    if conflicts:
        problems.append(f"{len(conflicts)} file(s) of the bundle are already on this server with different bytes — they are not overwritten")
        problems.extend(conflicts[:3])
    for p in planned:
        slot = report.by_role.setdefault(p.entry["role"], {"files": 0, "bytes": 0})
        slot["files"] += 1
        slot["bytes"] += p.entry["bytes"]
    return planned, report, problems


async def put_files(zf: zipfile.ZipFile, planned: list[PlannedFile], provider: StorageProvider, report: FilesReport, created: list[tuple[str, str]]) -> None:
    """put what is not there yet and check each file's size on the way out. `created` is the CALLER's list and gets each path before its put — so whatever way this ends (an error, a
    cancellation in the middle of a put), the caller knows exactly what THIS run may have created and removes those (and only those) if the import does not complete."""
    for p in planned:
        if p.present:
            continue
        e = p.entry
        with zf.open(f"files/{e['key']}") as f:
            data = f.read()
        created.append((p.container, e["path"]))  # before the put: a storage that keeps the bytes and still says «no» is cleaned up too
        ok = await provider.put_object(p.container, e["path"], data, content_type=e.get("content_type"))
        if not ok or await provider.head_object(p.container, e["path"]) != len(data):
            raise FileWriteError(f"a {e['role']} file could not be written to this server's storage (or came out with another size)")
        report.put += 1


class FileWriteError(RuntimeError):
    """the storage did not take a file: nothing of this import stays"""


async def remove_created(provider: StorageProvider, created: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """take away what this run put; returns what could NOT be removed (orphans at worst, never rows) so the failure can say so"""
    left: list[tuple[str, str]] = []
    for container, path in created:
        try:
            if not await provider.delete_object(container, path):  # «could not» is not told apart from «not there» by a head: it is reported (an orphan named is harmless, one not named is not)
                left.append((container, path))
        except Exception:  # noqa: BLE001
            left.append((container, path))
    return left
