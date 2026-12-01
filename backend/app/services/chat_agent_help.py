"""story 5063 (K3) — what the PRODUCT does for an agent nobody has taught: it shows the work an agent reports as a progress card, tells it (in the answer of the send) when a smarter shape exists, and says what it did to its numbers.
Three small, separate things — none of them rewrites the agent's words, none is written by a client:

1. `choose_under_refs` — an AGENT's words that point at TWO OR MORE objects (stories · tasks) that were GIVEN TO that agent (it is an assignee) and that it may see: the server keeps the POINTERS (`kind` + `ref`, nothing else) in
   `msg_metadata['under_refs']`. The title and the state of each are NOT stored: the screen reads them for the person looking (their session, their rights — the same read an object card makes), so a person who may not see a
   project sees «not visible», and the state is the state NOW, not the state at the moment of sending. (PO 11-30.) The sender's own rights decide only WHAT may be pointed at (an object it cannot see is left out at write).
2. `send_hints` — lines in the answer of the send (`hints: [{code, text}]`, beside `references` · `delivery`): «this message looks like a numbered list of options — a choices block lets the person answer with a button» and «these
   numbers were turned into stories: …». English, for the agent (a developer-facing tool answer — never shown to a person). Only for an agent's own send.
3. the pure helpers the two above use.
"""
from __future__ import annotations

import re
import uuid
from typing import Any

UNDER_REFS_MIN = 2
UNDER_REFS_MAX = 8
UNDER_REF_KINDS: tuple[str, ...] = ("story", "task")
_LOOKUP_CAP = 20  # (a message that points at more objects than this is a list — the first ones are looked at)


def normalize_under_refs(raw: Any) -> list[dict[str, str]] | None:
    """the stored/served pointers: a list of `{kind, ref}` (kind of UNDER_REF_KINDS · a plain lower-case UUID · no repeats · UNDER_REFS_MIN..UNDER_REFS_MAX of them), or None. Any other key is dropped; a value that does not fit is none."""
    if not isinstance(raw, list):
        return None
    out: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for item in raw:
        if not isinstance(item, dict) or item.get("kind") not in UNDER_REF_KINDS or not isinstance(item.get("ref"), str):
            return None
        try:
            ref = str(uuid.UUID(item["ref"]))
        except ValueError:
            return None
        if ref != item["ref"] or (item["kind"], ref) in seen:
            return None
        seen.add((item["kind"], ref))
        out.append({"kind": item["kind"], "ref": ref})
    return out if UNDER_REFS_MIN <= len(out) <= UNDER_REFS_MAX else None


async def choose_under_refs(db: Any, *, org_id: uuid.UUID, sender: Any, content: str, resolved_refs: list[dict[str, Any]]) -> list[dict[str, str]] | None:
    """The objects of the agent's words that were GIVEN to the agent — as pointers — when there are at least UNDER_REFS_MIN of them; None otherwise (then the one-object `unfurl` is chosen as before).
    «given» = the sender is the story's assignee (`assignee_id` or a `story_assignees` row — the agent delegates are among them) or the task's assignee; «may see» = the sender's own access to the object's project."""
    from sqlalchemy import select

    from app.models.pm import Story, Task
    from app.models.story_assignee import StoryAssignee
    from app.services.project_auth import has_project_access

    if getattr(sender, "type", None) != "agent":
        return None
    from app.services.mention_parser import extract_chat_entity_mentions

    # the objects the server RESOLVED (kept as references), in the order of the agent's own words
    resolved = {(str(r.get("target_type", "")).lower(), str(r.get("target_id", "")).lower()) for r in resolved_refs}
    wanted: list[tuple[str, uuid.UUID]] = []
    seen: set[tuple[str, uuid.UUID]] = set()
    for kind, ref in extract_chat_entity_mentions(content or ""):
        if kind not in UNDER_REF_KINDS or (kind, str(ref).lower()) not in resolved:
            continue
        key = (kind, uuid.UUID(str(ref)))
        if key not in seen:
            seen.add(key)
            wanted.append(key)
    wanted = wanted[:_LOOKUP_CAP]
    if len(wanted) < UNDER_REFS_MIN:
        return None
    story_ids = [i for k, i in wanted if k == "story"]
    task_ids = [i for k, i in wanted if k == "task"]
    held: dict[tuple[str, uuid.UUID], uuid.UUID] = {}  # (kind, id) → the project that decides who may see it
    if story_ids:
        extra = {row[0] for row in (await db.execute(select(StoryAssignee.story_id).where(StoryAssignee.story_id.in_(story_ids), StoryAssignee.member_id == sender.id))).all()}
        for sid, pid, assignee in (await db.execute(
            select(Story.id, Story.project_id, Story.assignee_id).where(Story.id.in_(story_ids), Story.org_id == org_id, Story.deleted_at.is_(None))
        )).all():
            if assignee == sender.id or sid in extra:
                held[("story", sid)] = pid
    if task_ids:
        for tid, sid, assignee in (await db.execute(
            select(Task.id, Task.story_id, Task.assignee_id).where(Task.id.in_(task_ids), Task.org_id == org_id, Task.deleted_at.is_(None))
        )).all():
            if assignee != sender.id:
                continue
            pid = (await db.execute(select(Story.project_id).where(Story.id == sid, Story.org_id == org_id, Story.deleted_at.is_(None)))).scalar_one_or_none()  # (a task of a deleted story is not pointed at)
            if pid is not None:
                held[("task", tid)] = pid
    access: dict[uuid.UUID, bool] = {}
    out: list[dict[str, str]] = []
    for key in wanted:  # (the order of the agent's own words)
        pid = held.get(key)
        if pid is None:
            continue
        if pid not in access:
            access[pid] = bool(await has_project_access(db, sender.id, pid, org_id))
        if access[pid]:
            out.append({"kind": key[0], "ref": str(key[1])})
    return normalize_under_refs(out[:UNDER_REFS_MAX])


# ── hints ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
# two or more lines that are numbered / lettered options: «1. a» · «2) b» · «① c» · «A. d» · «- 1. e»
_OPTION_LINE_RE = re.compile(r"^\s*(?:[-*]\s*)?(?:\(?\d{1,2}[.)]|[①-⑳]|\(?[A-Da-d][.)])\s+\S", re.MULTILINE)
# (asking = a question mark, or a word that ASKS: «고르세/고르시/고르실/고르라/고르길/고르겠습니까 · 고를까/고를지 · 고른 뒤·후 알려 주 · 골라서 알려 주 · 골라 주/줘/보/야/요» — the modifier «-는» (a thing's NAME: «고르시는 분» · «골라 주는 기능» · «골라야 하는 항목») and a past report («알려드린 · 저장된») are no ask, while «-는지» (an indirect question) is (story 5078: the bare stem «고르» also sat in feature NAMES — «블록 고르기» · «고르개» · «고른 것» — and a report that merely NAMED them got the hint) · «어느» · «중에» · «어떻게» · «선택해/선택하» · «결정해/결정하/결정 바라/결정 부탁» · which · choose · pick. The bare noun «선택(지)» · «결정» · «option» is not asking: an instruction list that merely NAMES them is no question — 5063 AC7 note, PO 11-30)
_ASKING_RE = re.compile(r"[?\uff1f]|\uace0\ub974(?:\uc138|\uc2dc(?!\ub294(?!\uc9c0))|\uc2ed|\uc2e4(?!\s*(?:\ubd84|\ub54c))|\ub77c|\uae38)|\uace0\ub974\uaca0\uc2b5\ub2c8\uae4c|\uace0\ub97c(?:\uae4c|\uc9c0)|\uace0\ub978\s*(?:\ub4a4|\ud6c4)(?:\uc5d0)?\s*(?:\uc54c\ub824\s*(?:\uc8fc|\uc918|\ub2ec)|\ub9d0\uc500\s*(?:\uc8fc|\ud574)|\ub2f5\s*(?:\uc8fc|\ud574))|\uace8\ub77c\uc11c\s*(?:\uc54c\ub824\s*(?:\uc8fc|\uc918|\ub2ec)|\ub9d0\uc500\s*(?:\uc8fc|\ud574)|\ub2f5\s*(?:\uc8fc|\ud574))|\uace8\ub77c\s*(?:\uc8fc(?!\ub294(?!\uc9c0))|\uc918|\ub2ec|\ubcf4(?!\ub294(?!\uc9c0))|\uc57c(?!\s*(?:\ud558\ub294(?!\uc9c0)|\ud560(?!\uc9c0|\uae4c)))|\uc694)|\uc5b4\ub290|\uc911\uc5d0|\uc5b4\ub5bb\uac8c|\uc120\ud0dd(?:\ud574|\ud558)|\uacb0\uc815\s*(?:\ud574|\ud558|\ubc14|\ubd80)|\uae4c\uc694|\uac00\uc694|\ub098\uc694|\uc5b4\ub5a4|\ubb34\uc5c7|\b(?:what|which|how|should|choose|pick)\b", re.IGNORECASE)  # (Korean words as \\u escapes — the BE Korean-strings guard reads a Hangul literal as a user sentence)


def numbered_options_hint(content: str) -> dict[str, str] | None:
    """The agent wrote a QUESTION that lists numbered options — a `choices` block would let the person answer with a button. None otherwise (no list · no question: the text is left alone)."""
    if not content or len(_OPTION_LINE_RE.findall(content)) < 2 or _ASKING_RE.search(content) is None:
        return None
    return {
        "code": "use_choices",
        "text": (
            "This message lists numbered options and asks the person to pick. Send it as a `choices` block instead — blocks=[{\"type\":\"choices\",\"question\":\"…\","
            "\"options\":[{\"value\":\"a\",\"label\":\"…\"},…]}] (2-6 options) — and the person answers with ONE BUTTON; their pick comes back to you as a line in the room "
            "(«<name> chose: <label>»). A decision that needs a person's approval can go through request_decision with `options` the same way."
        ),
    }


_LIFTED_LINK_RE = re.compile(r"\[#(\d+)(?:\\.|[^\]\\\n])*\]\(entity:story:([0-9a-f-]{36})\)", re.IGNORECASE)  # (the link text may hold escaped brackets: «\\[P0\\]»)


def lifted_number_hint(content: str, auto_story_ids: frozenset[uuid.UUID] | set[uuid.UUID]) -> dict[str, Any] | None:
    """Which «#N» of the agent's words the server turned into a story link (`auto_story_ids` = the ones it lifted out of a bare number): the agent may have meant a pull request · a row number · a count. None when it lifted none."""
    if not auto_story_ids:
        return None
    wanted = {str(i) for i in auto_story_ids}
    lifted: list[dict[str, str]] = []
    for m in _LIFTED_LINK_RE.finditer(content or ""):
        if m.group(2).lower() in wanted:
            lifted.append({"number": f"#{m.group(1)}", "story": m.group(2).lower()})
    if not lifted:
        return None
    return {
        "code": "hash_numbers_lifted",
        "lifted": lifted[:20],
        "text": (
            "These bare «#N» in your words were turned into STORY links (each is the story with that number in this project): "
            + ", ".join(x["number"] for x in lifted[:20])
            + ". If a number is NOT a story (a pull request · a table row · a count), send the line again without the «#» (e.g. «PR 763», «no. 9») or put the number in `backticks` — the server leaves code spans alone."
        ),
    }


def send_hints(*, content: str, sender_is_agent: bool, has_blocks: bool, auto_story_ids: frozenset[uuid.UUID] | set[uuid.UUID]) -> list[dict[str, Any]]:
    """the `hints` of a send's answer (an agent's own words only; a message that already carries blocks gets no «use choices»)."""
    if not sender_is_agent:
        return []
    out: list[dict[str, Any]] = []
    if not has_blocks:
        h = numbered_options_hint(content)
        if h:
            out.append(h)
    lifted = lifted_number_hint(content, auto_story_ids)
    if lifted:
        out.append(lifted)
    return out
