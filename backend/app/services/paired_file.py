"""story 5232 — the files of a SECOND COMPUTER (a gateway session), by the SAME rule as the files of the main computer.

A second computer is a computer the owner approved: the person who sits at it may do in a room what that person does in a browser on the main computer — so the rule is the main computer's, not a narrower one:

  · SIZE      one file up to `HUMAN_ATTACHMENT_MAX_BYTES` (100 MB), at most `FILES_PER_MESSAGE` (10) to a message — the numbers of the browser's own upload route (`apps/web/.../conversations/[id]/attachments/route.ts`) and of `send_message`;
  · KIND      any kind. The bytes are stored AS THEY CAME (no picture is opened and drawn again): what the person sent is what the room has;
  · NAME      the person's own name is kept as a name to read; the stored object's name is made from it the way the browser route makes it (`<uuid>-<name with only letters, digits, _ . - kept>`);
  · PLACE     the room's own attachment folder (`chat_attachment_path_prefix`), as for a person — not a mark of its own.

What the story 5215 rule (pictures only, 750 KB, drawn again as a JPEG) gave, and this gives up on purpose, by the product owner's rule «a connected computer is neither narrower nor wider than the main one» (12-23):
  ⓐ the place a photo carries is no longer taken out on the way in (the main computer does not take it out either — one rule for both is a later story);
  ⓑ a file that only pretends to be a picture is no longer refused at the door. What keeps it harmless is on the READING side: nothing a room holds is run or drawn as a page (a file is handed over as a download, never as HTML · SVG in the chat);
  ⓒ the size ceiling stays — it is the main computer's own.

What stays of 5215: who may upload (a participant of a room of the binding, checked by the route), the count of uploads per person (a person cannot fill the storage), and that a message of a second computer carries only files that are in THIS room's folder and are really there.
"""
from __future__ import annotations

import re
import uuid

from app.services.attachment_limits import HUMAN_ATTACHMENT_MAX_BYTES
from app.services.mcp_attachment_upload import MAX_ATTACHMENT_NAME_LEN, chat_attachment_path_prefix

FILE_MAX_BYTES = HUMAN_ATTACHMENT_MAX_BYTES       # one file (the main computer's own number — defined in one place)
FILES_PER_MESSAGE = 10                            # `conversations._MAX_ATTACHMENTS`
UPLOADS_PER_PERSON = ("30/minute", "500/day")     # what is uploaded and then not sent stays in the storage: a person cannot fill it (as in 5215)

_NAME_PART = re.compile(r"[A-Za-z0-9_.\-]{1,128}")
_UUID_DASH = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-")
_CONTENT_TYPE = re.compile(r"[A-Za-z0-9][A-Za-z0-9!#$&^_.+\-]{0,126}/[A-Za-z0-9][A-Za-z0-9!#$&^_.+\-]{0,126}")
GENERIC_TYPE = "application/octet-stream"


def decoded_size(b64: str) -> int:
    """the size in bytes the letters decode to, worked out from their length and padding alone (the file is not opened): `ceil(n / 3) * 4` letters hold n, n + 1 or n + 2 bytes alike, so a guard by length would let a file one byte over the ceiling in"""
    pad = 2 if b64.endswith("==") else 1 if b64.endswith("=") else 0
    return len(b64) // 4 * 3 - pad if len(b64) % 4 == 0 else len(b64) * 3 // 4


def stored_name(name: str) -> str:
    """the part of the object's name that comes from the person's: what the browser route makes of it (`(file.name || 'file').replace(/[^\\w.\\-]+/g, '_').slice(-128) || 'file'`)"""
    return re.sub(r"[^A-Za-z0-9_.\-]+", "_", name or "file")[-128:] or "file"


def new_object_path(org_id: uuid.UUID, project_id: uuid.UUID | None, conversation_id: uuid.UUID, name: str) -> str:
    return f"{chat_attachment_path_prefix(org_id, project_id, conversation_id)}{uuid.uuid4()}-{stored_name(name)}"


def is_room_file_path(url: str, org_id: uuid.UUID, project_id: uuid.UUID | None, conversation_id: uuid.UUID) -> bool:
    """is this EXACTLY a path `new_object_path` (or the browser route) makes for this room — not a web address, not another room's, no folder step before or behind it"""
    prefix = chat_attachment_path_prefix(org_id, project_id, conversation_id)
    if not url.startswith(prefix):
        return False
    rest = url[len(prefix):]
    head = _UUID_DASH.match(rest)
    return head is not None and _NAME_PART.fullmatch(rest[head.end():]) is not None


def shown_name(name: str) -> str:
    """the name people read under the file: the person's own, with nothing that is not a letter (no control character, no folder step), at most the main computer's name length"""
    flat = "".join(" " if ord(ch) < 32 or ord(ch) == 127 else ch for ch in name or "").replace("/", " ").replace("\\", " ").strip()
    return flat[:MAX_ATTACHMENT_NAME_LEN] or "file"


def shown_type(declared: str | None) -> str:
    """the kind the message says: the declared one when it is the shape of a media type, else the generic one (what the reader does with it never depends on this word — a file is handed over, not run)"""
    return declared if isinstance(declared, str) and _CONTENT_TYPE.fullmatch(declared) else GENERIC_TYPE
