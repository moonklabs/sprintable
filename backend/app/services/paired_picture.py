"""story 5215 — the pictures of a SECOND COMPUTER (a gateway session): the one place that says what may be stored, where it is stored, and how a picture is made small enough to be read there.

A second computer reaches this server only through the main computer's app, one small request at a time.

story 5232: SENDING and ATTACHING below are SUPERSEDED — a second computer now sends any file by the main computer's rule (`services/paired_file.py`, no picture is drawn again), and `gateway_scope.files_in_room` judges the
message. What is still used from here is SEEING (`for_view`). `redraw` / `is_paired_path` / `new_object_path` stay only for the pictures of the 5215 time (their messages are in rooms) and for their tests.

  · SENDING — `redraw`: the bytes are opened and DRAWN AGAIN before anything is stored. What cannot be opened as a JPEG, PNG or WebP is not stored; what is stored is a new JPEG that carries nothing of the old file but its
    pixels (no place, no camera, no comment, no second file behind the picture). It is stored under the room's own prefix with a mark of its own (`paired/<uuid>.jpg`), which only this server writes.
  · ATTACHING — `is_paired_path`: a gateway session's message may carry such a path of the SAME room and nothing else (`gateway_scope.files_in_room` judges it by `paired_file` now).
  · SEEING — `for_view`: the picture a second computer reads is smaller than what an agent reads: it goes through the same narrow connection as the words, inside one JSON answer (base64), and the words
    behind it wait for it.
"""
from __future__ import annotations

import io
import re
import uuid
from dataclasses import dataclass

from PIL import Image, ImageOps

from app.services.chat_attachment_read import PreparedImage, prepare_image
from app.services.mcp_attachment_upload import chat_attachment_path_prefix

PICTURE_MAX_BYTES = 750 * 1024      # what one picture may weigh when it arrives (the second computer makes it smaller first): 12 pieces of 65,432 bytes
PICTURES_PER_MESSAGE = 4
UPLOADS_PER_PERSON = ("30/minute", "500/day")   # what is uploaded and then not sent stays in the storage: a person cannot fill it (four pictures to a message: seven messages a minute)
PICTURE_MAX_PIXELS = 4096 * 4096    # judged from the header, before the pixels are read: a small file can hold a very large picture (this size takes 100–200 MB while it is drawn)
PICTURE_FORMATS = ("JPEG", "PNG", "WEBP")
PICTURE_CONTENT_TYPE = "image/jpeg"
# (longest edge, JPEG qualities), the first that fits is sent. A screen capture 2880 px wide fits at 2048 px, where its 12 px words are still sharp; a photo goes down in size before it goes down in quality.
VIEW_STEPS = ((2048, (85, 75)), (1600, (85, 75)), (1280, (85, 75, 65, 50)), (960, (65, 50)), (640, (65, 50)))
VIEW_MAX_BYTES = 300 * 1024

_MARK = "paired/"
_NAME = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg")
_QUALITIES = (88, 80, 70, 60)
_EDGES = (4096, 2048, 1024)         # a picture still too heavy at the last quality is made smaller: what is stored never weighs more than what may arrive


@dataclass(frozen=True)
class Redrawn:
    data: bytes
    width: int
    height: int


def redraw(raw: bytes) -> Redrawn | None:
    """the picture drawn again as a JPEG that holds its pixels only, or None when these bytes are not a picture this takes. Blocking (a few tens of ms): call it in a thread."""
    try:
        with Image.open(io.BytesIO(raw), formats=PICTURE_FORMATS) as im:
            if im.width * im.height > PICTURE_MAX_PIXELS:
                return None
            im.load()
            upright = ImageOps.exif_transpose(im).convert("RGBA")   # (the turn a phone wrote beside the picture is put into the pixels: the note itself is not kept)
        # a NEW picture: `save` writes a comment (and, in some versions, more) that it finds on the picture it was opened from
        clean = Image.new("RGB", upright.size, (255, 255, 255))     # (what is see-through becomes white: a JPEG has no see-through)
        clean.paste(upright, mask=upright.getchannel("A"))
        for edge in _EDGES:
            clean.thumbnail((edge, edge))
            for quality in _QUALITIES:
                buf = io.BytesIO()
                clean.save(buf, format="JPEG", quality=quality, optimize=True)
                if buf.tell() <= PICTURE_MAX_BYTES:
                    return Redrawn(buf.getvalue(), clean.width, clean.height)
        return None
    except Exception:  # noqa: BLE001 — bytes of somebody else's making: whatever way they fail to be a picture, they are not one
        return None


def for_view(raw: bytes) -> PreparedImage | None:
    """the picture as a second computer reads it. Blocking: call it in a thread."""
    return prepare_image(raw, steps=VIEW_STEPS, max_bytes=VIEW_MAX_BYTES)


def new_object_path(org_id: uuid.UUID, project_id: uuid.UUID | None, conversation_id: uuid.UUID) -> str:
    return f"{chat_attachment_path_prefix(org_id, project_id, conversation_id)}{_MARK}{uuid.uuid4()}.jpg"


def is_paired_path(url: str, org_id: uuid.UUID, project_id: uuid.UUID | None, conversation_id: uuid.UUID) -> bool:
    """is this EXACTLY a path `new_object_path` makes for this room — not a web address, not another room's, nothing before or behind it"""
    prefix = chat_attachment_path_prefix(org_id, project_id, conversation_id) + _MARK
    return url.startswith(prefix) and _NAME.fullmatch(url[len(prefix):]) is not None


def shown_name(name: str) -> str:
    """the name people see under the picture: the person's own, with the ending of what is really stored (a name cannot say «.exe», or «.heic» for a JPEG)"""
    flat = "".join(" " if ord(ch) < 32 or ord(ch) == 127 else ch for ch in name).replace("/", " ").replace("\\", " ").strip()
    stem = flat.rsplit(".", 1)[0].strip() if "." in flat else flat
    return f"{stem[:120] or 'picture'}.jpg"
