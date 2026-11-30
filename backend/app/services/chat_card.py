"""story 5034 (C4) — the chat card's CLOSED vocabulary: an agent names «a kind + a reference» and the SERVER writes `msg_metadata['card'] = {kind, ref}`; the web draws it with a part it registered
itself (apps/web/src/components/chat/cards/card-kinds.ts keeps the same list — `tests/test_5034_chat_card_field.py` holds the two equal). There is no HTML, no title and no URL in that shape: only two words.

A refused card carries a THIRD word, `refused_for` (the agent's member id — a UUID): the server posts the card of an object an agent asked to show but may not see (or that does not exist — the two look
the same on purpose), and the web draws it for each viewer by THEIR rights (a viewer who can see the object is told which agents can; one who cannot sees «not found»). Only the server writes it.

A client can never write it (the public message route refuses a `card` with 422 — the same rule as `event_context`, story 4894); the server's own in-process callers set it. Whatever is stored is read
back through `normalize_card` too, so a value that does not fit the shape (an older write · a hand-edited row) is served as «no card», never as a card.
"""
from __future__ import annotations

import re
import uuid
from typing import Any

# Order and spelling are the web's `CARD_KINDS`. A kind this list does not have is refused at write; an older web meeting a newer kind draws its «this app version cannot show it» card.
CARD_KINDS: tuple[str, ...] = ("story", "epic", "task", "sprint", "doc", "artifact", "hypothesis", "evidence", "gate", "kanban", "deploy", "agent_action")


# What an agent may ask to be shown with the `show card` tool: the kinds with a project we can check an agent's access against (`kanban` is the board of a sprint — its reference is the sprint's id), and `deploy`
# (the «project membership» card of ONE agent — its reference is that agent's member id; the project is the ROOM's, see `deploy_card_visible`).
TOOL_KINDS: tuple[str, ...] = ("story", "epic", "task", "sprint", "doc", "artifact", "hypothesis", "evidence", "kanban", "deploy")


# The line of text a card message carries (the web draws the CARD, not this line — it is what an agent that reads the room through MCP, or a notification, sees). In words a first-time reader understands, never the
# bare kind word; the words live in the server's message catalogue (`app/services/i18n_catalog.py`, `chat_card.*`). The refused line is the SAME for «does not exist» and «not yours» (it names the kind only — never
# the object, never who can see it).
def card_text(kind: str, *, refused: bool, locale: str) -> str:
    from app.services.i18n_catalog import t

    word = t(f"chat_card.kind.{kind}", locale)
    return t("chat_card.text_refused" if refused else "chat_card.text_shown", locale, kind=word)


async def deploy_card_visible(db: Any, org_id: uuid.UUID, agent_id: uuid.UUID, conversation_id: uuid.UUID, target_member_id: uuid.UUID) -> bool:
    """May THIS agent put the project-membership card of `target_member_id` in THIS room? Yes only when (1) the room belongs to a project, (2) the asking agent can see that project, and (3) the target is a live
    AGENT member of the same organization. Anything else — no project on the room, no access, the target is a person / does not exist / is of another organization — is the same `False`: the caller answers all of them
    with the one 404 and the same refused card, so «who is in which project» is told to no one by this road (the card itself is drawn by each viewer's own rights, and its buttons need the viewer's own permission)."""
    from sqlalchemy import select

    from app.models.conversation import Conversation
    from app.models.member import Member
    from app.services.project_auth import has_project_access

    project_id = (await db.execute(select(Conversation.project_id).where(Conversation.id == conversation_id, Conversation.org_id == org_id))).scalar_one_or_none()
    if project_id is None:
        return False
    target = (await db.execute(select(Member.id).where(Member.id == target_member_id, Member.org_id == org_id, Member.type == "agent", Member.deleted_at.is_(None)))).scalar_one_or_none()
    if target is None:
        return False
    return bool(await has_project_access(db, agent_id, project_id, org_id))


# story 5059 — what an AGENT's own words may be shown with, under them, without the agent asking for it: the kinds of TOOL_KINDS that stand for ONE object of ONE project (a board is its sprint's — and a person's placement in a
# project is no object an agent's sentence points to). Written next to the words as `msg_metadata['unfurl'] = {kind, ref}` (never `card`: a message with a `card` is drawn AS the card, its words are not — the agent's words stay).
UNFURL_KINDS: tuple[str, ...] = tuple(k for k in TOOL_KINDS if k not in ("kanban", "deploy"))
_UNFURL_MAX_TRIES = 5  # (a sentence that points at more objects than this is a list — the first few are tried, the rest stay chips)


def normalize_unfurl(raw: Any) -> dict[str, str] | None:
    """`{kind, ref}` of the unfurl as stored/served, or None. The same two words as a card's — a kind of UNFURL_KINDS and a plain UUID; `refused_for` is not part of it (a refused unfurl is never written: nothing is said at all)."""
    card = normalize_card(raw)
    if card is None or card["kind"] not in UNFURL_KINDS or "refused_for" in card:
        return None
    return card


def has_sole_link_paragraph(content: str) -> bool:
    """Does the text already carry a paragraph that is ONE reference and nothing else? The web draws exactly that as a card in place (components/chat/embed-renderer.ts) — the agent already chose the card shape, so nothing is added under it."""
    from app.services.mention_parser import _CHAT_TOKEN_RE

    return any(_CHAT_TOKEN_RE.fullmatch(part.strip()) for part in re.split(r"\n\s*\n", content or "") if part.strip())


# story 5059 (A): a number the server lifted out of «#123» is a story reference — but the promoter (story_ref_promoter) already leaves «PR #123» / «pull #123» alone, while it DOES lift «pull request #123» · «merge request #123» ·
# «풀 리퀘스트 #123» · «풀리퀘 #123» · «머지 요청 #123» (measured 11-30; the Korean words are written as \u escapes below — the BE Korean-strings guard reads a Hangul literal as a user sentence): those words name a PULL REQUEST, whose number shares the «#» space with stories. A card for story 123 under «PR 123» would be wrong in front of everyone, so an
# auto-lifted token right after such words is no choice of an object — it stays a chip (as it does today). A token the agent wrote itself (explicit) is never held back by this.
_PR_WORDS_BEFORE_RE = re.compile(r"(?<![A-Za-z0-9_])(?:pr|pull(?:[\s_-]*request)?|merge[\s_-]*request|mr|\ud480\s*\ub9ac\ud018(?:\uc2a4\ud2b8)?|\uba38\uc9c0\s*\uc694\uccad)\s*$", re.IGNORECASE)


def _after_pr_words(content: str, kind: str, ref: uuid.UUID) -> bool:
    """is the (auto-lifted) token of this object preceded — in the text — by the words of a pull request?"""
    from app.services.mention_parser import _CHAT_TOKEN_RE

    return any(
        m.group("type") == kind and m.group("id").lower() == str(ref) and _PR_WORDS_BEFORE_RE.search(content[: m.start()]) is not None
        for m in _CHAT_TOKEN_RE.finditer(content)
    )


async def choose_unfurl(
    db: Any, *, org_id: uuid.UUID, sender: Any, content: str, resolved_refs: list[dict[str, Any]], auto_story_ids: frozenset[uuid.UUID] = frozenset(), extra_story_ids: tuple[uuid.UUID, ...] = (),
) -> dict[str, str] | None:
    """story 5059 (A): the ONE object an agent's message is shown with — the FIRST reference of its words that the server resolved (`resolved_refs` = the rows `insert_chat_mentions` kept), of a kind of UNFURL_KINDS, that the
    SENDING agent may itself see (the same question `show_card` asks: the object's project, the agent's access to it). None when: the sender is not an agent (a person who wants a card asks for one — story 5059 B) · the words
    already carry a card of their own (a paragraph that is one reference) · nothing in them qualifies. An object the agent cannot see makes NO unfurl (not a refused one): the chip is all there is, as before. A story the SERVER lifted
    out of a bare «#123» (`auto_story_ids`) counts like one the agent wrote — a first-time agent writes «#123», not a token — except right after the words of a pull request (`_PR_WORDS_BEFORE_RE`). The viewer's own rights are
    decided later, by the part that draws it (per viewer). story 5063 AC7: `extra_story_ids` = the stories the GitHub PR addresses of the words are linked to — the address stays as written, so its story comes here (tried AFTER the words' own
    references, with the same sight rule)."""
    from app.services.mention_parser import extract_chat_entity_mentions
    from app.services.project_auth import has_project_access
    from app.services.reference_registry import PROJECT_ID_RESOLVERS

    if getattr(sender, "type", None) != "agent" or not content or has_sole_link_paragraph(content):
        return None
    resolved = {(str(r.get("target_type", "")).lower(), str(r.get("target_id", "")).lower()) for r in resolved_refs}
    tries = 0
    for kind, ref in extract_chat_entity_mentions(content):
        if kind not in UNFURL_KINDS or (kind, str(ref)) not in resolved:
            continue
        if kind == "story" and ref in auto_story_ids and _after_pr_words(content, kind, ref):
            continue
        tries += 1
        if tries > _UNFURL_MAX_TRIES:
            break
        pid = await PROJECT_ID_RESOLVERS[resolver_kind(kind)](db, org_id, ref)
        if pid is not None and await has_project_access(db, sender.id, pid, org_id):
            return {"kind": kind, "ref": str(ref)}
    for story_id in extra_story_ids:
        tries += 1
        if tries > _UNFURL_MAX_TRIES:
            break
        pid = await PROJECT_ID_RESOLVERS["story"](db, org_id, story_id)
        if pid is not None and await has_project_access(db, sender.id, pid, org_id):
            return {"kind": "story", "ref": str(story_id)}
    return None


def resolver_kind(kind: str) -> str:
    """the entity registry's kind whose project decides who may see the card's object (a board is its sprint's)"""
    return "sprint" if kind == "kanban" else kind


def _plain_uuid(v: Any) -> str | None:
    if not isinstance(v, str):
        return None
    try:
        parsed = uuid.UUID(v)
    except ValueError:
        return None
    return str(parsed) if str(parsed) == v.lower() else None  # `uuid.UUID` also takes braces / urn: / no-dash forms — the stored form is the plain dashed one only


def normalize_card(raw: Any) -> dict[str, str] | None:
    """`{kind, ref[, refused_for]}` → the stored/served form (UUIDs lower-case), or None when it is not a card. Only these words survive: any other key is dropped, never carried.
    A `refused_for` that is present but is not a plain UUID makes the whole thing not a card (fail closed)."""
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    ref = _plain_uuid(raw.get("ref"))
    if not isinstance(kind, str) or kind not in CARD_KINDS or ref is None:
        return None
    out = {"kind": kind, "ref": ref}
    if "refused_for" in raw and raw["refused_for"] is not None:
        who = _plain_uuid(raw["refused_for"])
        if who is None:
            return None
        out["refused_for"] = who
    return out
