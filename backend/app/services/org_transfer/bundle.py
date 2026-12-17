"""story 5154 — read a bundle back, and trust nothing in it until it has been checked: the file names, the format, every table's checksum and row count."""
from __future__ import annotations

import hashlib
import json
import re
import zipfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from app.services.org_transfer.blob_files import check_files
from app.services.org_transfer.exporter import FORMAT, FORMAT_VERSION
from app.services.org_transfer.registry import EXCLUDE, TABLES

_NAME = re.compile(r"^data/([a-z0-9_]+)\.jsonl$")


class BundleError(ValueError):
    """the file is not a bundle this server can take in — nothing has been written"""


class BundleReader:
    def __init__(self, path: Path):
        try:
            self._zf = zipfile.ZipFile(path)
        except (zipfile.BadZipFile, OSError) as e:
            raise BundleError(f"not a readable bundle: {e}") from e
        try:
            self._check_members()
        except BaseException:
            self._zf.close()  # a refused bundle leaves no open file behind
            raise

    def _check_members(self) -> None:
        names = self._zf.namelist()
        if "manifest.json" not in names:
            raise BundleError("no manifest.json in the bundle")
        try:
            self.manifest: dict[str, Any] = json.loads(self._zf.read("manifest.json"))
        except (ValueError, KeyError) as e:
            raise BundleError(f"manifest.json is not JSON: {e}") from e
        if not isinstance(self.manifest, dict):
            raise BundleError("manifest.json is not an object")
        if self.manifest.get("format") != FORMAT:
            raise BundleError(f"not a {FORMAT} (format = {self.manifest.get('format')!r})")
        if self.manifest.get("format_version") != FORMAT_VERSION:
            raise BundleError(f"bundle format version {self.manifest.get('format_version')!r}; this server reads {FORMAT_VERSION}")
        org = self.manifest.get("organization")
        if not isinstance(org, dict) or not all(isinstance(org.get(k), str) and org.get(k) for k in ("id", "name", "slug")):
            raise BundleError("manifest.json names no organization (id · name · slug)")
        listed = self.manifest.get("tables")
        if not isinstance(listed, dict) or not all(isinstance(v, dict) for v in listed.values()):
            raise BundleError("manifest.json lists its tables wrongly")
        seen: set[str] = set()
        for n in names:
            if n == "manifest.json" or n.startswith("files/"):
                continue  # the files are checked as a whole by `verify_integrity` (`blob_files.check_files`)
            m = _NAME.match(n)
            if not m:
                raise BundleError(f"unexpected file in the bundle: {n!r}")
            t = m.group(1)
            if t not in TABLES or TABLES[t].kind == EXCLUDE:
                raise BundleError(f"the bundle carries table {t!r}, which a bundle never holds on this server")
            seen.add(t)
        if seen != set(listed):
            raise BundleError(f"manifest and data disagree: only in data {sorted(seen - set(listed))}, only in manifest {sorted(set(listed) - seen)}")
        for t in seen:
            if not isinstance(listed[t].get("columns"), list):
                raise BundleError(f"manifest has no column list for {t}")

    @property
    def zip(self) -> zipfile.ZipFile:
        return self._zf

    @property
    def tables(self) -> list[str]:
        return sorted(self.manifest["tables"])

    @property
    def org_id(self) -> str:
        return self.manifest["organization"]["id"]

    def verify_integrity(self) -> None:
        """every table's bytes match the checksum and row count the manifest states (a cut-off or edited bundle is refused before anything is written)"""
        for t in self.tables:
            h = hashlib.sha256()
            rows = 0
            with self._zf.open(f"data/{t}.jsonl") as f:
                for line in f:
                    h.update(line)
                    rows += 1
            m = self.manifest["tables"][t]
            if h.hexdigest() != m["sha256"] or rows != m["rows"]:
                raise BundleError(f"table {t}: the bytes do not match the manifest (rows {rows} vs {m['rows']}) — the bundle is damaged or was changed")
        if not isinstance(self.manifest.get("storage"), dict) or not isinstance(self.manifest.get("blobs"), dict):
            raise BundleError("the manifest has no storage / blobs section")
        problems = check_files(self._zf, self.manifest)
        if problems:
            raise BundleError("the files of the bundle do not match its manifest: " + "; ".join(problems[:5]))

    def rows(self, table: str) -> Iterator[dict[str, Any]]:
        with self._zf.open(f"data/{table}.jsonl") as f:
            for line in f:
                yield json.loads(line)

    def close(self) -> None:
        self._zf.close()

    def __enter__(self) -> BundleReader:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()
