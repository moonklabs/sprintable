"""story 5154 piece 4a — which container a server keeps each KIND of file in.

A file is not at «an address» on a server: it is in the container of its ROLE (attachments · avatars · channel media), and the container's name belongs to THAT server's setup
(a cloud server names buckets by environment; the app server on a computer keeps avatars in `avatars` and attachments in `sprintable-memo-attachments`). A bundle therefore says which
container each role had on the server it came from, and the server taking it in puts every file in ITS container of the same role and writes the address columns to match. An address
that points at none of the source's containers (another bucket, a web page) is not ours to move and is left as written.

Read from the environment at call time — exactly what the app reads (`attachments.py`, `avatar_upload.py`, `channel_post_images.py`); `test_5154_org_transfer_blobs` pins the defaults to those files.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any

MEMO = "memo_attachments"  # chat / story / doc attachments, canvas images — what `assets` registers
AVATARS = "avatars"
CHANNEL_MEDIA = "channel_media"
OTHER = "other"  # an `assets` row in a container that is none of the three: moved to the same container name, address columns not touched
ROLES = (MEMO, AVATARS, CHANNEL_MEDIA, OTHER)

DEFAULT_MEMO_CONTAINER = "sprintable-memo-attachments"
LOCAL_AVATARS_CONTAINER = "avatars"
LOCAL_CHANNEL_MEDIA_CONTAINER = "channel-media"  # a local disk has no bucket: the name is only a folder (the app itself keeps channel media off there until it is configured — the files must still arrive)


@dataclass(frozen=True)
class StorageRoles:
    provider: str  # gcs | local | s3 | minio
    memo: str
    avatars: str | None  # None: this server has no avatar container configured
    channel_media: str | None  # None: not configured (a server that is not local)

    def container(self, role: str) -> str | None:
        return {MEMO: self.memo, AVATARS: self.avatars, CHANNEL_MEDIA: self.channel_media}.get(role)

    def as_manifest(self) -> dict[str, Any]:
        return {"provider": self.provider, "containers": {MEMO: self.memo, AVATARS: self.avatars, CHANNEL_MEDIA: self.channel_media}}

    @classmethod
    def from_manifest(cls, storage: dict[str, Any]) -> StorageRoles:
        c = storage["containers"]
        return cls(provider=str(storage["provider"]), memo=str(c[MEMO]), avatars=c.get(AVATARS), channel_media=c.get(CHANNEL_MEDIA))


def current_roles() -> StorageRoles:
    provider = (os.environ.get("STORAGE_PROVIDER", "").strip().lower()) or "local"
    return StorageRoles(
        provider=provider,
        memo=os.environ.get("GCS_MEMO_ATTACHMENTS_BUCKET", DEFAULT_MEMO_CONTAINER),
        avatars=(os.environ.get("GCS_AVATARS_BUCKET") or None) or (LOCAL_AVATARS_CONTAINER if provider == "local" else None),
        channel_media=(os.environ.get("GCS_CHANNEL_MEDIA_BUCKET") or None) or (LOCAL_CHANNEL_MEDIA_CONTAINER if provider == "local" else None),
    )
