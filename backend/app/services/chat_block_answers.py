"""story 5062 (K2) — a PERSON presses a button of a card an agent sent (`choices` / `actions` blocks, services/chat_blocks.py): the server takes the press, keeps it ONCE, and tells the agent.

One press, in this order, in one transaction:
  1. who: the caller reads the room (`_authorize_message_read` runs first, in the route) and is a PERSON (an agent answers with words, never with a press) — 403;
  2. which: the message is in this room and not deleted (404 — a tombstone has no card), the block index is a `choices` / `actions` block of what is STORED (404 — never what the screen says),
     and the `value` is one of the stored options' values (422 — the label is read from the stored block too; the screen's own words are never trusted);
  3. once: the message row is locked (`FOR UPDATE`) and `metadata['block_answers'][<index>]` must be empty — a second press (the same person · another person · two at once) is a 409 that
     carries the answer that stands; there is no way to change it (out of scope);
  4. the line: the person's press is ALSO one new line in the room, said in their name — «○○님의 선택: B (선택지: A · B · C)» — addressed to the agent that sent the card
     (`activation.audience`, kind `result`, `expects_response: false` — the shape of an approval result line, so SSE · poll_events · the desktop host all deliver it as they deliver that one) and carrying
     `metadata['block_answer']` (message · block · value · label · options) for whoever reads structure. The words are in the line itself: a host that passes only words still hands the agent the value.

No migration: the answer lives in the message row's JSONB (`block_answers`), served on the payload as `block_answers`.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.conversation import Conversation, ConversationMessage
from app.services.chat_blocks import ANSWER_BLOCK_TYPES


class BlockAnswerError(Exception):
    """A refusal with its HTTP status; `answer` is the answer that already stands (409) so the screen can show it at once."""

    def __init__(self, status: int, detail: str, *, answer: dict[str, Any] | None = None) -> None:
        self.status = status
        self.detail = detail
        self.answer = answer
        super().__init__(detail)


FORM_SUBMITTED = "submitted"   # (the `value` a sent form's answer carries: the answer itself is `values`)
MAX_LINE_VALUE = 80            # (one field's words in the room's line)
MAX_LINE_TOTAL = 400           # (the whole line's summary)


def form_summary(block: dict[str, Any], values: dict[str, Any], locale: str) -> str:
    """the words a sent form leaves in the room: «label: value · label: value», each value cut to MAX_LINE_VALUE and the whole to MAX_LINE_TOTAL — the whole values live in `metadata.block_answer.values` only."""
    from app.services.i18n_catalog import t

    def cut(s: str, n: int) -> str:
        s = " ".join(s.split())
        return s if len(s) <= n else s[: n - 1] + "…"

    parts: list[str] = []
    for f in block["fields"]:
        if f["id"] not in values:
            continue
        v = values[f["id"]]
        if f["kind"] == "check":
            shown = t("chat_blocks.form_yes" if v else "chat_blocks.form_no", locale)
        elif f["kind"] == "multi":
            labels = {o["value"]: o["label"] for o in f["options"]}
            shown = ", ".join(labels.get(x, x) for x in v)
        else:
            shown = str(v)
        # (a typed «[x](entity:…)» must not become a card, nor «@name» a mention link, in the room line — the whole text stays in `values`)
        shown = shown.replace("[", "(").replace("]", ")").replace("@", "@\u200b")
        parts.append(f"{cut(f['label'], 30)}: {cut(shown, MAX_LINE_VALUE)}")
    return cut(" · ".join(parts), MAX_LINE_TOTAL) if parts else "—"


def served_answers(meta: Any) -> dict[str, dict[str, Any]] | None:
    """what the payload serves as `block_answers`: `{ "<block index>": {value, label, by: {id, name}, at} }` — only well-formed entries, None when there is none."""
    raw = meta.get("block_answers") if isinstance(meta, dict) else None
    if not isinstance(raw, dict):
        return None
    out: dict[str, dict[str, Any]] = {}
    for k, v in raw.items():
        if (
            isinstance(k, str) and k.isdigit() and isinstance(v, dict)
            and isinstance(v.get("value"), str) and isinstance(v.get("label"), str)
            and isinstance(v.get("by"), dict) and isinstance(v["by"].get("id"), str) and isinstance(v.get("at"), str)
        ):
            out[k] = {"value": v["value"], "label": v["label"], "by": {"id": v["by"]["id"], "name": v["by"].get("name")}, "at": v["at"]}
            if isinstance(v.get("values"), dict):   # (story 5242: a sent `form` carries what was sent)
                out[k]["values"] = v["values"]
    return out or None


async def answer_block(
    db: AsyncSession, *, org_id: uuid.UUID, conversation_id: uuid.UUID, message_id: uuid.UUID, block_index: int, value: str | None = None, values: dict[str, Any] | None = None, member: Any,
) -> tuple[dict[str, Any], ConversationMessage, Conversation, ConversationMessage]:
    """Take the press. Returns `(answer, the card message, the room, the new line)`; the caller commits and announces. Raises `BlockAnswerError`.
    The route has already run `_authorize_message_read` (404 no room · 403 not a participant) — this function never runs before it."""
    from app.services.chat_blocks import FormValuesError, answer_options, read_blocks, validate_form_values
    from app.services.i18n_catalog import t
    from app.services.org_locale import resolve_org_locale

    if getattr(member, "type", None) == "agent":
        raise BlockAnswerError(403, "Only a person can press a card's button")
    msg = (await db.execute(
        select(ConversationMessage)
        .where(ConversationMessage.id == message_id, ConversationMessage.conversation_id == conversation_id)
        .with_for_update()
    )).scalar_one_or_none()
    if msg is None or msg.deleted_at is not None:
        raise BlockAnswerError(404, "Message not found")
    # (keyed reads only — the metadata column is never read whole: the ratchet in test_5032 `test_20_…` holds that)
    stored_blocks = (msg.msg_metadata or {}).get("blocks")
    blocks = read_blocks(stored_blocks) if stored_blocks is not None else None
    if not blocks or not 0 <= block_index < len(blocks) or blocks[block_index]["type"] not in ANSWER_BLOCK_TYPES:
        raise BlockAnswerError(404, "No such button block")
    block = blocks[block_index]
    standing = (served_answers({"block_answers": (msg.msg_metadata or {}).get("block_answers")}) or {}).get(str(block_index))
    if standing is not None:
        raise BlockAnswerError(409, "This card has been answered", answer=standing)
    is_form = block["type"] == "form"
    kept: dict[str, Any] | None = None
    entry: dict[str, Any] | None = None
    if is_form:
        # (story 5242: a form takes `values` only, a button block `value` only — the screen's shape is never trusted)
        if values is None or value is not None:
            raise BlockAnswerError(422, "a form block takes `values` only")
        try:
            kept = validate_form_values(block, values)
        except FormValuesError as e:
            raise BlockAnswerError(422, str(e)) from None
    else:
        if value is None or values is not None:
            raise BlockAnswerError(422, "a button block takes `value` only")
        entry = next((o for o in answer_options(block) if o["value"] == value), None)
        if entry is None:
            raise BlockAnswerError(422, "value is not one of the block's options")

    conv = (await db.execute(select(Conversation).where(Conversation.id == conversation_id, Conversation.org_id == org_id))).scalar_one_or_none()
    if conv is None:
        raise BlockAnswerError(404, "Conversation not found")
    now = datetime.now(timezone.utc)
    locale = await resolve_org_locale(db, org_id)
    name = member.name or t("chat_blocks.someone", locale)
    if is_form:
        assert kept is not None
        summary = form_summary(block, kept, locale)
        answer = {"value": FORM_SUBMITTED, "label": summary, "values": kept, "by": {"id": str(member.id), "name": member.name}, "at": now.isoformat()}
    else:
        assert entry is not None
        answer = {"value": entry["value"], "label": entry["label"], "by": {"id": str(member.id), "name": member.name}, "at": now.isoformat()}
    # (a NEW dict is assigned: the JSONB column does not track an in-place change)
    answers = dict((msg.msg_metadata or {}).get("block_answers") or {})
    answers[str(block_index)] = answer
    msg.msg_metadata = {**(msg.msg_metadata or {}), "block_answers": answers}  # (merged onto the SAME row — a named exception of that ratchet)

    if is_form:
        content = t("chat_blocks.answered_form", locale, name=name, summary=answer["label"])
        if block.get("title"):
            content += "\n" + t("chat_blocks.answered_question", locale, question=block["title"])
        block_answer: dict[str, Any] = {
            "message_id": str(msg.id), "block_index": block_index, "block_type": "form", "value": FORM_SUBMITTED, "label": answer["label"], "values": kept,
            "fields": [{"id": f["id"], "label": f["label"], "kind": f["kind"]} for f in block["fields"]],
        }
    else:
        options = " · ".join(o["label"] for o in answer_options(block))
        key = "chat_blocks.answered_choice" if block["type"] == "choices" else "chat_blocks.answered_action"
        content = t(key, locale, name=name, label=entry["label"], options=options)
        if block["type"] == "choices":
            content += "\n" + t("chat_blocks.answered_question", locale, question=block["question"])
        block_answer = {
            "message_id": str(msg.id), "block_index": block_index, "block_type": block["type"], "value": entry["value"], "label": entry["label"],
            "options": [{"value": o["value"], "label": o["label"]} for o in answer_options(block)],
        }
    sender_is_agent = msg.sender_id != member.id
    activation = {"activation": {"audience": [str(msg.sender_id)], "kind": "result", "expects_response": False}} if sender_is_agent else {}
    line = ConversationMessage(
        conversation_id=conversation_id, sender_id=member.id, content=content,
        mentioned_ids=[msg.sender_id] if sender_is_agent else [],
        # (a literal built here, never another row's metadata — that ratchet holds it)
        msg_metadata={"block_answer": block_answer, **activation},
    )
    db.add(line)
    await db.flush()
    return answer, msg, conv, line
