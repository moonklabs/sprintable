"""story 5061 (K1) — the chat BLOCK vocabulary v1: an agent sends a LIST of blocks in one message and the room draws a design-system card out of them. The list is CLOSED and says only MEANING (a status · a primary
choice · a table); the look is the design system's (apps/web/src/components/chat/blocks/ keeps the same list — `tests/test_5061_chat_blocks_vocabulary.py` holds the two equal). There is no HTML, no URL, no colour and no
style in any block: only words, numbers and `{kind, ref}` pairs of the card catalogue.

Written as `msg_metadata['blocks']` by `send_message_core` (and by the event publisher for an event card that carries blocks), served as the payload's top-level `blocks`. Only an AGENT writes it — a person never
does (the public route refuses it in `send_message_core`). Whatever is stored is read back through `normalize_blocks` again, so a value that does not fit (an older write · a hand-edited row) is served as «no blocks»
and the message's own words (`content`, which the server fills with a summary when the agent gave none) are what the room shows.

A block that points at an object (`ref` block · a progress item's `ref`) is checked against the SENDER's own rights at write: an object the agent may not see (or that does not exist — the two look the same on purpose)
refuses the whole message with 422 naming the block, never a card made of it.
"""
from __future__ import annotations

import json
import uuid
from typing import Any

BLOCK_TYPES: tuple[str, ...] = ("header", "text", "fields", "divider", "context", "ref", "progress", "table")
PROGRESS_STATUSES: tuple[str, ...] = ("pending", "active", "done", "blocked")

MAX_BLOCKS = 20
MAX_BYTES = 16 * 1024  # (the whole list, as the JSON that is stored)
MAX_HEADER = 120
MAX_TEXT = 2000
MAX_FIELDS = 10
MAX_FIELD_LABEL = 40
MAX_FIELD_VALUE = 200
MAX_CONTEXT = 200
MAX_PROGRESS_TITLE = 80
MAX_PROGRESS_ITEMS = 20
MAX_ITEM_LABEL = 120
MAX_ITEM_DETAIL = 160
MAX_TABLE_COLUMNS = 6
MAX_TABLE_ROWS = 20
MAX_COLUMN = 40
MAX_CELL = 120
MAX_SUMMARY = 500  # (the words that stand for the blocks in `content`)


class InvalidBlocksError(ValueError):
    """The list does not fit the vocabulary. `index` is the block (None for the list as a whole); the message is the reason, in English — it is for the agent that sent it (a developer-facing tool answer), never shown to a person."""

    def __init__(self, index: int | None, reason: str) -> None:
        self.index = index
        self.reason = reason
        super().__init__(reason if index is None else f"blocks[{index}]: {reason}")


def _text(v: Any, limit: int, what: str, *, index: int, required: bool = True) -> str | None:
    if v is None and not required:
        return None
    if not isinstance(v, str) or not v.strip():
        raise InvalidBlocksError(index, f"{what} must be a non-empty string")
    if len(v) > limit:
        raise InvalidBlocksError(index, f"{what} is longer than {limit} characters")
    return v


def _plain_uuid(v: Any) -> str | None:
    if not isinstance(v, str):
        return None
    try:
        parsed = uuid.UUID(v)
    except ValueError:
        return None
    return str(parsed) if str(parsed) == v.lower() else None


def _object_ref(raw: Any, *, index: int, what: str) -> dict[str, str]:
    from app.services.chat_card import UNFURL_KINDS

    if not isinstance(raw, dict):
        raise InvalidBlocksError(index, f"{what} must be {{kind, ref}}")
    kind = raw.get("kind")
    ref = _plain_uuid(raw.get("ref"))
    if not isinstance(kind, str) or kind not in UNFURL_KINDS:
        raise InvalidBlocksError(index, f"{what}.kind must be one of {list(UNFURL_KINDS)}")
    if ref is None:
        raise InvalidBlocksError(index, f"{what}.ref must be a UUID")
    return {"kind": kind, "ref": ref}


def _normalize_block(i: int, raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise InvalidBlocksError(i, "a block must be an object")
    t = raw.get("type")
    if t not in BLOCK_TYPES:
        raise InvalidBlocksError(i, f"type {t!r} is not in the vocabulary {list(BLOCK_TYPES)}")
    # (only the words of the type survive — any other key is dropped, never carried)
    if t == "header":
        return {"type": t, "text": _text(raw.get("text"), MAX_HEADER, "text", index=i)}
    if t == "text":
        return {"type": t, "text": _text(raw.get("text"), MAX_TEXT, "text", index=i)}
    if t == "context":
        return {"type": t, "text": _text(raw.get("text"), MAX_CONTEXT, "text", index=i)}
    if t == "divider":
        return {"type": t}
    if t == "fields":
        fields = raw.get("fields")
        if not isinstance(fields, list) or not fields:
            raise InvalidBlocksError(i, "fields must be a non-empty list")
        if len(fields) > MAX_FIELDS:
            raise InvalidBlocksError(i, f"fields has more than {MAX_FIELDS} pairs")
        out = []
        for j, f in enumerate(fields):
            if not isinstance(f, dict):
                raise InvalidBlocksError(i, f"fields[{j}] must be {{label, value}}")
            out.append({
                "label": _text(f.get("label"), MAX_FIELD_LABEL, f"fields[{j}].label", index=i),
                "value": _text(f.get("value"), MAX_FIELD_VALUE, f"fields[{j}].value", index=i),
            })
        return {"type": t, "fields": out}
    if t == "ref":
        return {"type": t, **_object_ref(raw, index=i, what="ref")}
    if t == "progress":
        items = raw.get("items")
        if not isinstance(items, list) or not items:
            raise InvalidBlocksError(i, "items must be a non-empty list")
        if len(items) > MAX_PROGRESS_ITEMS:
            raise InvalidBlocksError(i, f"items has more than {MAX_PROGRESS_ITEMS} entries")
        norm_items = []
        for j, it in enumerate(items):
            if not isinstance(it, dict):
                raise InvalidBlocksError(i, f"items[{j}] must be an object")
            status = it.get("status")
            if status not in PROGRESS_STATUSES:
                raise InvalidBlocksError(i, f"items[{j}].status must be one of {list(PROGRESS_STATUSES)}")
            item: dict[str, Any] = {"label": _text(it.get("label"), MAX_ITEM_LABEL, f"items[{j}].label", index=i), "status": status}
            detail = _text(it.get("detail"), MAX_ITEM_DETAIL, f"items[{j}].detail", index=i, required=False)
            if detail is not None:
                item["detail"] = detail
            if it.get("percent") is not None:
                pct = it["percent"]
                if isinstance(pct, bool) or not isinstance(pct, int) or not 0 <= pct <= 100:
                    raise InvalidBlocksError(i, f"items[{j}].percent must be an integer 0..100")
                item["percent"] = pct
            if it.get("ref") is not None:
                item["ref"] = _object_ref(it["ref"], index=i, what=f"items[{j}].ref")
            norm_items.append(item)
        out_p: dict[str, Any] = {"type": t, "items": norm_items}
        title = _text(raw.get("title"), MAX_PROGRESS_TITLE, "title", index=i, required=False)
        if title is not None:
            out_p["title"] = title
        return out_p
    # table
    columns = raw.get("columns")
    rows = raw.get("rows")
    if not isinstance(columns, list) or not columns:
        raise InvalidBlocksError(i, "columns must be a non-empty list")
    if len(columns) > MAX_TABLE_COLUMNS:
        raise InvalidBlocksError(i, f"columns has more than {MAX_TABLE_COLUMNS} entries")
    if not isinstance(rows, list):
        raise InvalidBlocksError(i, "rows must be a list")
    if len(rows) > MAX_TABLE_ROWS:
        raise InvalidBlocksError(i, f"rows has more than {MAX_TABLE_ROWS} entries")
    norm_cols = [_text(c, MAX_COLUMN, f"columns[{k}]", index=i) for k, c in enumerate(columns)]
    norm_rows = []
    for r, row in enumerate(rows):
        if not isinstance(row, list) or len(row) != len(norm_cols):
            raise InvalidBlocksError(i, f"rows[{r}] must be a list of exactly {len(norm_cols)} cells")
        cells = []
        for c, cell in enumerate(row):
            if not isinstance(cell, str):
                raise InvalidBlocksError(i, f"rows[{r}][{c}] must be a string")
            if len(cell) > MAX_CELL:
                raise InvalidBlocksError(i, f"rows[{r}][{c}] is longer than {MAX_CELL} characters")
            cells.append(cell)
        norm_rows.append(cells)
    return {"type": t, "columns": norm_cols, "rows": norm_rows}


def normalize_blocks(raw: Any) -> list[dict[str, Any]]:
    """The list as stored/served, or `InvalidBlocksError`. At most MAX_BLOCKS blocks, at most MAX_BYTES as JSON; every block of the closed vocabulary with only its own keys."""
    if not isinstance(raw, list) or not raw:
        raise InvalidBlocksError(None, "blocks must be a non-empty list")
    if len(raw) > MAX_BLOCKS:
        raise InvalidBlocksError(None, f"blocks has more than {MAX_BLOCKS} entries")
    out = [_normalize_block(i, b) for i, b in enumerate(raw)]
    if len(json.dumps(out, ensure_ascii=False).encode("utf-8")) > MAX_BYTES:
        raise InvalidBlocksError(None, f"blocks is larger than {MAX_BYTES} bytes")
    return out


def read_blocks(raw: Any) -> list[dict[str, Any]] | None:
    """What a stored value is served as: the normalized list, or None when it does not fit (the message then shows its own words)."""
    try:
        return normalize_blocks(raw)
    except InvalidBlocksError:
        return None


def object_refs(blocks: list[dict[str, Any]]) -> list[tuple[int, str, uuid.UUID]]:
    """Every object the blocks point at, with the block that does: `(block index, kind, ref)` — a `ref` block and each progress item that carries a `ref`."""
    out: list[tuple[int, str, uuid.UUID]] = []
    for i, b in enumerate(blocks):
        if b["type"] == "ref":
            out.append((i, b["kind"], uuid.UUID(b["ref"])))
        elif b["type"] == "progress":
            for it in b["items"]:
                if "ref" in it:
                    out.append((i, it["ref"]["kind"], uuid.UUID(it["ref"]["ref"])))
    return out


async def assert_refs_visible(db: Any, *, org_id: uuid.UUID, sender: Any, blocks: list[dict[str, Any]]) -> None:
    """An object the SENDER may not see (or that does not exist) refuses the whole message: `InvalidBlocksError(index, ...)`. The same question the card tool asks (the object's project · the sender's access to it)."""
    from app.services.chat_card import resolver_kind
    from app.services.project_auth import has_project_access
    from app.services.reference_registry import PROJECT_ID_RESOLVERS

    for index, kind, ref in object_refs(blocks):
        pid = await PROJECT_ID_RESOLVERS[resolver_kind(kind)](db, org_id, ref)
        if pid is None or not await has_project_access(db, sender.id, pid, org_id):
            raise InvalidBlocksError(index, f"the {kind} {ref} does not exist or you may not see it")


def summary_text(blocks: list[dict[str, Any]], locale: str) -> str:
    """The words that stand for the blocks when the agent gave none: the head (the first `header`), the first `text` block, and a count line («N blocks»). It is what an agent reading the room through MCP, a notification
    and an older web see; the web draws the BLOCKS, not this line."""
    from app.services.i18n_catalog import t

    head = next((b["text"] for b in blocks if b["type"] == "header"), "")
    body = next((b["text"] for b in blocks if b["type"] == "text"), "")
    lines = [s for s in (head, body) if s]
    lines.append(t("chat_blocks.summary_count", locale, n=len(blocks)))
    return "\n".join(lines)[:MAX_SUMMARY]
