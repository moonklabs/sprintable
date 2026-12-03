"""story 5121 — a person's or agent's NAME is read from the member when it is shown, never taken from a copy made when the line was written.

The copies: a bell row's `title` («{name}님이 나를 멘션했어요») and its `event.sender_name`, and an activity-stream row's `payload` (the whole message payload of the moment it was sent:
`sender{id,name,type}` + `summary` «{name}: {words}»). Rename an agent and those kept the old name for good (the census: tests/test_5121_*). The rows stay as they are — no migration, no
backfill — and the answers are made new at read time: the sender's id is found (the bell: the message the row names, or the `sender_id` a new row carries; the stream: `payload.sender.id`)
and the CURRENT name replaces the kept one. A row of a shape this module does not know, or a sender it cannot find, is given back exactly as stored.

The title is not patched by swapping a piece of its text: for the known kinds (mention · new message · agent joined) it is BUILT again from the kind and the current name — by the
builders the writers themselves call (`mention_title` · `new_message_title` · `agent_joined_title` here, over the catalog), so a writer and this reader cannot drift apart.
"""
from __future__ import annotations

import uuid
from collections.abc import Iterable
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.i18n_catalog import t
from app.services.member_resolver import UNNAMED_MEMBER_LABEL, lookup_members_by_ids

NOTIF_MENTION = "conversation.mention"
NOTIF_MESSAGE = "conversation.message"
NOTIF_AGENT_JOINED = "agent_joined"


# The title builders: the text lives in the catalog (`i18n_catalog.py` — the one file the Korean-strings guard exempts); the WRITERS (conversations.py · team_members.py) and the read-time rebuild below
# call these same three, so a title is built one way. Korean (the language the titles were always stored in): the client composes the shown line from `event.sender_name` in the reader's own language,
# and this title is the stored line for the clients that do not.
def mention_title(name: str | None, locale: str = "ko") -> str:
    return t("notification.title.mention", locale).format(name=name or UNNAMED_MEMBER_LABEL)


def new_message_title(name: str | None, locale: str = "ko") -> str:
    return t("notification.title.new_message", locale).format(name=name or UNNAMED_MEMBER_LABEL)


def agent_joined_title(name: str | None, locale: str = "ko") -> str:
    return t("notification.title.agent_joined", locale).format(name=name)


def _uuid(value: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value)) if value else None
    except (ValueError, AttributeError, TypeError):
        return None


async def current_names(db: AsyncSession, org_id: uuid.UUID, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, str]:
    """id → the name the member has NOW (only members of this organization that have one; the rest are not in the answer)"""
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    found = await lookup_members_by_ids(wanted, db, org_id=org_id)
    # `org_id` only narrows the resolver's reserved-publisher fallback — a member of ANOTHER organization is dropped here, so a stored id can never lend us its name
    return {i: m.name for i, m in found.items() if m is not None and m.name and m.org_id == org_id}


async def _senders_of_messages(db: AsyncSession, msg_ids: set[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    """message id → the member who sent it (one statement)"""
    from app.models.conversation import ConversationMessage

    if not msg_ids:
        return {}
    rows = (await db.execute(
        select(ConversationMessage.id, ConversationMessage.sender_id).where(ConversationMessage.id.in_(msg_ids))
    )).all()
    return {mid: sid for mid, sid in rows if sid is not None}


async def refresh_notification_names(db: AsyncSession, org_id: uuid.UUID, items: list) -> None:
    """bell rows (`NotificationListItem`) — the sender's / the joined agent's current name in `title` and `event.sender_name`. Mutates the items it knows; leaves every other row alone.
    Called BEFORE the room gate hands a withheld row's name-only copy back, so that copy is made from the refreshed name (the gate keeps no id)."""
    msg_ids: set[uuid.UUID] = set()
    for it in items:
        if it.type in (NOTIF_MENTION, NOTIF_MESSAGE) and isinstance(it.event, dict) and _uuid(it.event.get("sender_id")) is None:
            mid = _uuid(it.event.get("message_id"))
            if mid is not None:
                msg_ids.add(mid)
    sender_of_msg = await _senders_of_messages(db, msg_ids)

    who: dict[int, uuid.UUID] = {}
    for idx, it in enumerate(items):
        sid: uuid.UUID | None = None
        if it.type in (NOTIF_MENTION, NOTIF_MESSAGE) and isinstance(it.event, dict):
            sid = _uuid(it.event.get("sender_id")) or sender_of_msg.get(_uuid(it.event.get("message_id")) or uuid.UUID(int=0))
        elif it.type == NOTIF_AGENT_JOINED and it.reference_type == "team_member":
            sid = it.reference_id
        if sid is not None:
            who[idx] = sid
    names = await current_names(db, org_id, who.values())
    for idx, sid in who.items():
        name = names.get(sid)
        if not name:
            continue
        it = items[idx]
        if it.type == NOTIF_MENTION:
            it.title = mention_title(name)
        elif it.type == NOTIF_MESSAGE:
            it.title = new_message_title(name)
        elif it.type == NOTIF_AGENT_JOINED:
            it.title = agent_joined_title(name)
        if it.type in (NOTIF_MENTION, NOTIF_MESSAGE) and isinstance(it.event, dict) and "sender_name" in it.event:
            it.event = {**it.event, "sender_name": name}


def _renamed_summary(summary: Any, old: str | None, new: str) -> Any:
    """«{old}: {words}» or «{old}» (a message with no words) → the same with the new name; anything else is not ours"""
    if not isinstance(summary, str) or not old or old == new:
        return summary
    if summary == old:
        return new
    if summary.startswith(old + ": "):
        return new + summary[len(old):]
    return summary


async def refresh_activity_names(db: AsyncSession, org_id: uuid.UUID, items: list) -> None:
    """activity-stream rows (`ActivityStreamItem`) whose payload carries `sender{id,name}` (a chat message's activity, a published event's) — the current name in `sender.name`, `sender_name` and the head of `summary`."""
    ids: dict[int, uuid.UUID] = {}
    via_message: dict[int, uuid.UUID] = {}  # a delivery row (title · event_type · message_id) names no sender: the message does
    for idx, it in enumerate(items):
        pl = it.payload if isinstance(it.payload, dict) else {}
        sender = pl.get("sender")
        sid = _uuid(sender.get("id")) if isinstance(sender, dict) else None
        if sid is not None:
            ids[idx] = sid
        elif pl.get("event_type") in (NOTIF_MENTION, NOTIF_MESSAGE) and isinstance(pl.get("title"), str):
            mid = _uuid(pl.get("message_id"))
            if mid is not None:
                via_message[idx] = mid
    sender_of_msg = await _senders_of_messages(db, set(via_message.values()))
    delivery: dict[int, uuid.UUID] = {i: sender_of_msg[m] for i, m in via_message.items() if m in sender_of_msg}
    names = await current_names(db, org_id, [*ids.values(), *delivery.values()])
    for idx, sid in delivery.items():
        name = names.get(sid)
        if name:
            payload = dict(items[idx].payload)
            payload["title"] = mention_title(name) if payload["event_type"] == NOTIF_MENTION else new_message_title(name)
            items[idx].payload = payload
    for idx, sid in ids.items():
        name = names.get(sid)
        if not name:
            continue
        payload = dict(items[idx].payload)
        sender = dict(payload["sender"])
        old = sender.get("name")
        sender["name"] = name
        payload["sender"] = sender
        if "summary" in payload:
            # a line written while its sender had no name says «Someone: …» (`_build_message_summary`) — that head is what is replaced then
            payload["summary"] = _renamed_summary(payload["summary"], old or "Someone", name)
        if "sender_name" in payload and (payload["sender_name"] == old or old is None):
            payload["sender_name"] = name
        items[idx].payload = payload
