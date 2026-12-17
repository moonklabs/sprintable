"""story 5154 piece 4a — the files an organization points at, and the addresses that point at them.

TWO things move together: the bytes (a file in a container) and the columns that name them. A server keeps each kind of file in the container of its role (`storage_roles`), so a bundle
says what each role was on the source, and the server taking it in puts the files in ITS containers and writes the address columns to match. Only an address that is OURS — it names the
source's own container of that role — is moved and rewritten; any other address (another bucket, a web page) is left exactly as written and only counted, per column.

What counts as an address of the source's container is decided by the app's own rule (`asset_registry.canonical_object_path`, the avatar form the storage provider writes) — never by a
second copy of it here.
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import unquote, urlsplit

from app.services.asset_registry import canonical_object_path
from app.services.org_transfer.storage_roles import AVATARS, CHANNEL_MEDIA, DEFAULT_MEMO_CONTAINER, MEMO, OTHER, StorageRoles

GCS_HOST = "storage.googleapis.com"
LOCAL_PUBLIC_PREFIX = "/api/storage/local/"  # what `LocalStorageProvider.public_url` writes (storage/local.py)

#: one file is read into memory whole (the provider interface has no stream): a bigger one is not carried, and says so in the manifest
MAX_BLOB_BYTES = 512 * 1024 * 1024

_CONTAINER_OK = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,221}$")

#: the columns that hold an address of a stored file, and how each is read. `table.column`; every other column of a carried table is NOT an address of a stored file — the ledger test
#: (`test_5154_org_transfer_blobs`) fails on a new column whose name looks like one until it is put here or in `NOT_A_STORED_FILE` with the reason.
ADDRESS_COLUMNS: dict[str, str] = {
    "assets.container": "the container of a registered file (the role is told from it)",
    "assets.object_path": "the file inside that container",
    "conversation_messages.attachments": "a list of {url, …}: an address of the attachments container (bare path or its legacy https form)",
    "stories.attachments": "same as conversation_messages.attachments",
    "artifact_nodes.props": "props.src of a canvas image: an address of the attachments container",
    "members.avatar_url": "the avatar: the provider's public address in the avatars container",
    "channel_post_images.original_object_path": "a path in the channel media container",
    "channel_post_images.derived_object_path": "a path in the channel media container",
    "channel_post_videos.original_object_path": "a path in the channel media container",
}
NOT_A_STORED_FILE: dict[str, str] = {
    "channel_post_comment_replies.external_reply_url": "a link to a comment on another service",
    "channel_post_versions.link_url": "a link the post carries — a web address, not a file of ours",
    "channel_post_versions.image_sha256": "a checksum of the sealed images (the files are channel_post_images)",
    "gate.sealed_media_sha256": "a checksum",
    "channel_publications.external_container_id": "an id on another service",
    "channel_publications.container_claimed_at": "a time",
}


def valid_container_name(name: str) -> bool:
    return bool(_CONTAINER_OK.match(name))


def valid_object_path(path: str) -> bool:
    """a path a bundle may name: no way out of its container, no scheme, nothing a file system or a URL reads specially"""
    if not path or len(path) > 1024 or path.startswith("/") or "\x00" in path or "\\" in path or "://" in path:
        return False
    if "?" in path or "#" in path:  # a URL would read the rest as a query / fragment: the stored file could not be addressed
        return False
    return not ({"..", ".", ""} & set(path.split("/")))


def avatar_object_path(url: str, avatars_container: str | None) -> str | None:
    """the object path of an avatar address of `avatars_container` — and only a path a bundle may carry (else the address is left as written)"""
    p = _avatar_object_path(url, avatars_container)
    return p if p is not None and valid_object_path(p) else None


def _avatar_object_path(url: str, avatars_container: str | None) -> str | None:
    """the object path of an avatar address that points into `avatars_container` (the public https form of a bucket, or the relative form a local disk writes) — else None"""
    if not url or not avatars_container:
        return None
    if url.startswith(f"{LOCAL_PUBLIC_PREFIX}{avatars_container}/"):
        p = unquote(url[len(f"{LOCAL_PUBLIC_PREFIX}{avatars_container}/"):])
        return p or None
    parts = urlsplit(url)
    if parts.scheme in ("http", "https") and parts.netloc == GCS_HOST and parts.path.startswith(f"/{avatars_container}/"):
        return unquote(parts.path[len(f"/{avatars_container}/"):]) or None
    return None


def memo_object_path(url: str, memo_container: str) -> str | None:
    """the object path of an address of the attachments container: a bare path, or the legacy https form of THAT container (the app's own rule). Another bucket / another host → None."""
    if not isinstance(url, str) or not url:
        return None
    p = canonical_object_path(url, memo_container)
    return p if p is not None and valid_object_path(p) else None


def memo_address(url: str, memo_container: str) -> tuple[str | None, bool]:
    """`(object path, legacy)` of an attachments address. `legacy` is True for the https form of the attachments container's COMPILED-IN name (`sprintable-memo-attachments`) on a server
    whose own container is named otherwise (a cloud server that split its buckets by environment): rows written before the split still carry that address. The server's own container is
    where its files are (the registry rows of such attachments already say so), so the file is looked for THERE by the same path — and the address is rewritten only if it was found; a file
    that is not there leaves the address as written (the old bucket is not ours to read)."""
    p = memo_object_path(url, memo_container)
    if p is not None:
        return p, False
    q = memo_object_path(url, DEFAULT_MEMO_CONTAINER)  # (on a server whose own container IS that name the first look found it already: nothing is «old» there)
    return (q, True) if q is not None and urlsplit(url).scheme in ("http", "https") else (None, False)  # (the https form the app wrote — not whatever scheme a string carries)


def blob_key(role: str, container: str, path: str) -> str:
    """the name of a file inside the bundle: stable, flat, nothing of the path in it"""
    ident = f"{role}\0{container if role == OTHER else ''}\0{path}"
    return hashlib.sha256(ident.encode("utf-8")).hexdigest()


@dataclass
class BlobRef:
    role: str
    container: str  # the SOURCE's container of the role (what the file was in)
    path: str
    content_type: str | None = None
    declared_bytes: int | None = None
    declared_sha256: str | None = None
    live: bool = True  # False: every row that names it is a deleted one
    legacy_only: bool = False  # every address that names it is the old-bucket form (`memo_address`): if the source does not hold the file, that is «the old bucket's file», not «ours and gone»
    sources: set[str] = field(default_factory=set)


@dataclass
class AddressCount:
    ours: int = 0  # an address of the source's own container of the role (it moves)
    not_ours: int = 0  # an address of something else (another bucket · a web page): left as written


class Collector:
    """Looks at every exported row and collects the files it names — the files are exactly those of the rows that LEFT, never of a row that was left out."""

    def __init__(self, roles: StorageRoles):
        self.roles = roles
        self.refs: dict[str, BlobRef] = {}
        self.addresses: dict[str, AddressCount] = {}

    def _count(self, column: str, ours: bool) -> None:
        c = self.addresses.setdefault(column, AddressCount())
        if ours:
            c.ours += 1
        else:
            c.not_ours += 1

    def _add(self, role: str, container: str, path: str, source: str, *, content_type: str | None = None, declared_bytes: int | None = None, declared_sha256: str | None = None, live: bool = True, legacy: bool = False) -> None:
        if not valid_object_path(path) or not valid_container_name(container):
            self._count(source, False)  # a path a bundle may not carry: the row keeps its address as written, and it is counted
            return
        key = blob_key(role, container, path)
        ref = self.refs.get(key)
        if ref is None:
            ref = self.refs[key] = BlobRef(role=role, container=container, path=path, content_type=content_type, declared_bytes=declared_bytes, declared_sha256=declared_sha256, live=live, legacy_only=legacy)
        else:
            ref.live = ref.live or live
            ref.legacy_only = ref.legacy_only and legacy
            ref.content_type = ref.content_type or content_type
            if ref.declared_bytes is None:
                ref.declared_bytes = declared_bytes
            ref.declared_sha256 = ref.declared_sha256 or declared_sha256
        ref.sources.add(source)

    def row(self, table: str, values: dict[str, Any]) -> None:
        r = self.roles
        if table == "assets":
            container, path = values.get("container"), values.get("object_path")
            if isinstance(container, str) and isinstance(path, str):
                role = MEMO if container == r.memo else OTHER
                self._count("assets.container", role == MEMO)
                self._add(role, container, path, "assets.object_path", content_type=values.get("content_type"), declared_bytes=values.get("size_bytes"), live=values.get("deleted_at") is None)
        elif table in ("conversation_messages", "stories"):
            for entry in values.get("attachments") or []:
                url = entry.get("url") if isinstance(entry, dict) else None
                if not isinstance(url, str):
                    continue
                p, legacy = memo_address(url, r.memo)
                self._count(f"{table}.attachments", p is not None)
                if p is not None:
                    self._add(MEMO, r.memo, p, f"{table}.attachments", legacy=legacy, content_type=entry.get("content_type"), declared_bytes=entry.get("size") if isinstance(entry.get("size"), int) else None, live=values.get("deleted_at") is None)
        elif table == "artifact_nodes":
            props = values.get("props")
            src = props.get("src") if isinstance(props, dict) else None
            if isinstance(src, str) and src:
                p, legacy = memo_address(src, r.memo) if urlsplit(src).scheme in ("", "http", "https") else (None, False)
                self._count("artifact_nodes.props", p is not None)
                if p is not None:
                    self._add(MEMO, r.memo, p, "artifact_nodes.props", legacy=legacy)
        elif table == "members":
            url = values.get("avatar_url")
            if isinstance(url, str) and url:
                p = avatar_object_path(url, r.avatars)
                self._count("members.avatar_url", p is not None)
                if p is not None and r.avatars:
                    self._add(AVATARS, r.avatars, p, "members.avatar_url", live=values.get("deleted_at") is None)
        elif table == "channel_post_images" and r.channel_media:
            for kind in ("original", "derived"):
                p = values.get(f"{kind}_object_path")
                if isinstance(p, str) and p:
                    self._add(CHANNEL_MEDIA, r.channel_media, p, f"channel_post_images.{kind}_object_path", content_type=values.get(f"{kind}_content_type"),
                              declared_bytes=values.get(f"{kind}_bytes"), declared_sha256=values.get(f"{kind}_sha256"))
        elif table == "channel_post_videos" and r.channel_media:
            p = values.get("original_object_path")
            if isinstance(p, str) and p:
                self._add(CHANNEL_MEDIA, r.channel_media, p, "channel_post_videos.original_object_path", content_type=values.get("original_content_type"),
                          declared_bytes=values.get("original_bytes"), declared_sha256=values.get("original_sha256"))


@dataclass
class Rewritten:
    """per column: how many addresses were rewritten for the receiving server's containers, and how many were left as written"""

    rewritten: dict[str, int] = field(default_factory=dict)
    left_as_written: dict[str, int] = field(default_factory=dict)

    def _bump(self, d: dict[str, int], column: str, n: int = 1) -> None:
        if n:
            d[column] = d.get(column, 0) + n


class Rewriter:
    """Puts the address columns of a row in terms of THIS server's containers. Only an address of the source's own container of a role is rewritten; everything else stays."""

    def __init__(self, source: StorageRoles, target: StorageRoles, public_url: Any, carried_memo_paths: frozenset[str]):
        self.source, self.target, self._public_url = source, target, public_url
        self.counts = Rewritten()
        # the attachment paths the bundle holds a file for: an old-bucket address (`memo_address`) is written for this server only when its file came along, else it stays as written.
        # REQUIRED on purpose (no default): a caller that forgets it must not silently choose «rewrite» or «keep» — an empty set says «nothing came along»
        self._carried = carried_memo_paths

    def _memo_path(self, url: str) -> str | None:
        p, legacy = memo_address(url, self.source.memo)
        if p is not None and legacy and p not in self._carried:
            return None
        return p

    def row(self, table: str, values: dict[str, Any]) -> None:
        s, t, c = self.source, self.target, self.counts
        if table == "assets":
            op = values.get("object_path")
            if values.get("container") == s.memo and s.memo != t.memo and isinstance(op, str) and valid_object_path(op):  # (a path the bundle did not carry keeps its container as written)
                values["container"] = t.memo
                c._bump(c.rewritten, "assets.container")
        elif table in ("conversation_messages", "stories"):
            col = f"{table}.attachments"
            entries = values.get("attachments")
            if isinstance(entries, list):
                for e in entries:
                    url = e.get("url") if isinstance(e, dict) else None
                    if not isinstance(url, str):
                        continue
                    p = self._memo_path(url)
                    if p is None:
                        c._bump(c.left_as_written, col)
                    elif p != url:
                        e["url"] = p  # the canonical form of an attachment address: the object path, nothing of a bucket in it
                        c._bump(c.rewritten, col)
        elif table == "artifact_nodes":
            props = values.get("props")
            src = props.get("src") if isinstance(props, dict) else None
            if isinstance(src, str) and src:
                p = self._memo_path(src) if urlsplit(src).scheme in ("", "http", "https") else None
                if p is None:
                    c._bump(c.left_as_written, "artifact_nodes.props")
                elif urlsplit(src).scheme:
                    new = f"https://{GCS_HOST}/{t.memo}/{p}"  # the form the app itself writes for a canvas image (artifact_image_url._canonicalize_props)
                    if new != src:
                        props["src"] = new
                        c._bump(c.rewritten, "artifact_nodes.props")
        elif table == "members":
            url = values.get("avatar_url")
            if isinstance(url, str) and url:
                p = avatar_object_path(url, s.avatars)
                if p is None:
                    c._bump(c.left_as_written, "members.avatar_url")
                elif t.avatars:
                    new = self._public_url(t.avatars, p)
                    if new != url:
                        values["avatar_url"] = new
                        c._bump(c.rewritten, "members.avatar_url")
