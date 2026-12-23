"""story 4646 — 메시지 첨부 하나를 에이전트가 읽을 형태로 돌려준다(엔드포인트 · MCP 도구가 함께 쓴다).

순서(까디르 렌즈 ①–④ · 정본 인가 = conversations._authorize_message_read):
1. 인가: _authorize_message_read(대화 참가 · agent-only 규칙 · 404/403) — get_message와 같은 함수.
2. 메시지: id = message_id AND conversation_id = conversation_id. 없음 · tombstone(deleted_at) → 404.
3. 첨부 항목: index 범위 밖 · 항목이 dict가 아님 → 404(같은 메시지).
4. 키 범위: 저장 url → canonical 객체 경로 → path_in_source_scope(이 대화 · 이 조직 접두어) 통과해야 읽는다. 아니면 404.
5. 크기 게이트(내려받기 前): head_object → should_download. 모르거나 상한 초과면 내려받지 않고 메타만.
6. 내려받기 → 이미지는 prepare_image(허용 형식 · EXIF · 축소), 텍스트는 text_body(확장자 · UTF-8 · 200KB).
   열지 못하면 메타만.

story 5215: 둘째 컴퓨터(gateway 세션)도 이 길로 사진을 본다. 사진만 주고(글 파일은 정보만), 더 작게 줄인다(paired_picture.for_view).
   1번 인가가 묶인 프로젝트의 방인지까지 본다(_authorize_message_read → room_in_scope).
"""
from __future__ import annotations

import base64
import os
import uuid
from dataclasses import dataclass

import hashlib

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext
from app.models.conversation import ConversationMessage
from app.routers.conversations import _authorize_message_read
from app.services.asset_registry import canonical_object_path, path_in_source_scope
from app.services.chat_attachment_read import (IMAGE_EXTS, TEXT_EXTS, MAX_TEXT_BYTES, draw, prepare_image, should_download, text_body)
from app.services.attachment_limits import HUMAN_ATTACHMENT_MAX_BYTES
from app.services.gateway_scope import gateway_of
from app.services.paired_picture import for_view
from app.services.storage import get_storage_provider

_BUCKET = os.environ.get("GCS_MEMO_ATTACHMENTS_BUCKET", "sprintable-memo-attachments")


@dataclass(frozen=True)
class AttachmentRead:
    kind: str           # "image" | "text" | "meta"
    name: str
    content_type: str
    size: int | None
    reason: str | None  # meta 일 때 이유(too_large · unknown_size · unreadable · unsupported · scope)
    data_base64: str | None = None   # image
    width: int | None = None
    height: int | None = None
    text: str | None = None          # text


# story 5232 C — a file of ANY kind in pieces of its ORIGINAL bytes (a second computer or a phone saves and opens it): the answer is JSON with the bytes in base64 and must stay under the relay's 1 MiB
# (contracts/wp-policy-table.json entries[web].response.bodyMax): 700 KiB of bytes are 955,736 letters, the name and the rest a few hundred more.
PIECE_BYTES = 700 * 1024
SUM_CHUNK = 8 * 1024 * 1024  # (the file's sha256 is made a chunk at a time: a file of 100 MB is never in memory whole)


@dataclass(frozen=True)
class AttachmentPiece:
    kind: str            # "piece" | "meta"
    name: str
    content_type: str
    size: int | None
    reason: str | None = None   # meta: too_large · unknown_size · scope
    n: int | None = None
    of: int | None = None
    sum: str | None = None       # the sha256 of the WHOLE file, hex — in the first piece only
    data_base64: str | None = None


def piece_count(size: int) -> int:
    return max(1, -(-size // PIECE_BYTES))


async def _sha256_of(storage, obj: str, size: int) -> str:
    h = hashlib.sha256()
    at = 0
    while at < size:
        part = await storage.download_range(_BUCKET, obj, at, min(SUM_CHUNK, size - at))
        if not part:
            raise HTTPException(status_code=502, detail="Attachment could not be read")  # the object is shorter than its own size: never answer a sum of a part
        h.update(part)
        at += len(part)
    return h.hexdigest()


def _ext(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


async def read_message_attachment_piece(
    db: AsyncSession, auth: AuthContext, org_id: uuid.UUID,
    conversation_id: uuid.UUID, message_id: uuid.UUID, index: int, piece: int,
) -> AttachmentPiece:
    """One piece (`piece`, from 0) of the original bytes of an attachment. The same four doors as `read_message_attachment` (the room's own rule · a live message of this room · an item of it · a key in this room's scope):
    `piece` is only a place INSIDE the file those doors let this reader see — a number never reaches another room's or another message's file."""
    project_id = await _authorize_message_read(conversation_id, db, auth, org_id)
    msg = (await db.execute(select(ConversationMessage).where(
        ConversationMessage.id == message_id, ConversationMessage.conversation_id == conversation_id,
    ))).scalar_one_or_none()
    if msg is None or msg.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Message not found")
    items = msg.attachments or []
    if index < 0 or index >= len(items) or not isinstance(items[index], dict):
        raise HTTPException(status_code=404, detail="Attachment not found")
    a = items[index]
    name = ((a.get("name") or "attachment").strip() or "attachment")[:200]
    ctype = (a.get("content_type") or "").strip().lower()[:100]
    obj = canonical_object_path(a.get("url") or "")
    if obj is None or not path_in_source_scope(obj, "conversation_message", project_id, conversation_id, org_id):
        raise HTTPException(status_code=404, detail="Attachment not found")
    storage = get_storage_provider()
    size = await storage.head_object(_BUCKET, obj)
    if size is None:
        return AttachmentPiece("meta", name, ctype, size, "unknown_size")
    if size > HUMAN_ATTACHMENT_MAX_BYTES:
        return AttachmentPiece("meta", name, ctype, size, "too_large")
    of = piece_count(size)
    if piece < 0 or piece >= of:
        raise HTTPException(status_code=404, detail="Piece not found")
    data = await storage.download_range(_BUCKET, obj, piece * PIECE_BYTES, PIECE_BYTES)
    if len(data) != min(PIECE_BYTES, size - piece * PIECE_BYTES):
        raise HTTPException(status_code=502, detail="Attachment could not be read")  # the store answered a piece of another length than the file's own size says
    total = await _sha256_of(storage, obj, size) if piece == 0 else None
    return AttachmentPiece("piece", name, ctype, size, None, piece, of, total, base64.b64encode(data).decode())


async def read_message_attachment(
    db: AsyncSession, auth: AuthContext, org_id: uuid.UUID,
    conversation_id: uuid.UUID, message_id: uuid.UUID, index: int,
) -> AttachmentRead:
    project_id = await _authorize_message_read(conversation_id, db, auth, org_id)  # 1 · 정본 인가
    msg = (await db.execute(select(ConversationMessage).where(
        ConversationMessage.id == message_id, ConversationMessage.conversation_id == conversation_id,
    ))).scalar_one_or_none()
    if msg is None or msg.deleted_at is not None:  # 2 · tombstone은 없는 것과 같다
        raise HTTPException(status_code=404, detail="Message not found")
    items = msg.attachments or []
    if index < 0 or index >= len(items) or not isinstance(items[index], dict):  # 3
        raise HTTPException(status_code=404, detail="Attachment not found")
    a = items[index]
    name = (a.get("name") or "attachment").strip() or "attachment"  # 빈 이름 표시 — 사람 문장이 아니라 중립값
    ctype = (a.get("content_type") or "").strip().lower()
    ext = _ext(name)
    obj = canonical_object_path(a.get("url") or "")
    if obj is None or not path_in_source_scope(obj, "conversation_message", project_id, conversation_id, org_id):  # 4
        raise HTTPException(status_code=404, detail="Attachment not found")

    storage = get_storage_provider()
    size = await storage.head_object(_BUCKET, obj)  # 5 · 내려받기 前
    is_image = ctype.startswith("image/") or ext in IMAGE_EXTS
    second_computer = gateway_of(auth) is not None
    if second_computer:  # an old message may carry a name of any length: this answer must stay small whatever it is (story 5215)
        name, ctype = name[:200], ctype[:100]
    is_text = (not is_image) and ext in TEXT_EXTS and not second_computer
    if not (is_image or is_text):
        return AttachmentRead("meta", name, ctype, size, "unsupported")
    if size is None:
        return AttachmentRead("meta", name, ctype, size, "unknown_size")
    if is_text and size > MAX_TEXT_BYTES:
        return AttachmentRead("meta", name, ctype, size, "too_large")
    if is_image and not should_download(size):
        return AttachmentRead("meta", name, ctype, size, "too_large")

    raw = await storage.download_object(_BUCKET, obj)  # 6
    if is_text:
        body = text_body(raw, ext)
        if body is None:
            return AttachmentRead("meta", name, ctype, size, "unreadable")
        return AttachmentRead("text", name, ctype, size, None, text=body)
    prepared = await draw(for_view if second_computer else prepare_image, raw)  # (그리기는 스레드에서 — 다른 요청을 막지 않는다)
    if prepared is None:
        return AttachmentRead("meta", name, ctype, size, "unreadable")
    return AttachmentRead(
        "image", name, prepared.mime_type, size, None,
        data_base64=base64.b64encode(prepared.data).decode(),
        width=prepared.width, height=prepared.height,
    )
