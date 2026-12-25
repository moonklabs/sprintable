"""story 5063 (K3) — what the PRODUCT does for an agent nobody has taught: it shows the work an agent reports as a progress card, tells it (in the answer of the send) when a smarter shape exists, and says what it did to its numbers.
Three small, separate things — none of them rewrites the agent's words, none is written by a client:

1. `choose_under_refs` — an AGENT's words that point at TWO OR MORE objects (stories · tasks) that were GIVEN TO that agent (it is an assignee) and that it may see — or (story 5082) a REPORT of two or more objects it may see whoever holds them (`progress_report_shape`): the server keeps the POINTERS (`kind` + `ref`, nothing else) in
   `msg_metadata['under_refs']`. The title and the state of each are NOT stored: the screen reads them for the person looking (their session, their rights — the same read an object card makes), so a person who may not see a
   project sees «not visible», and the state is the state NOW, not the state at the moment of sending. (PO 11-30.) The sender's own rights decide only WHAT may be pointed at (an object it cannot see is left out at write).
2. `send_hints` — lines in the answer of the send (`hints: [{code, text}]`, beside `references` · `delivery`): «this message looks like a numbered list of options — a choices block lets the person answer with a button» and «these
   numbers were turned into stories: …». English, for the agent (a developer-facing tool answer — never shown to a person). Only for an agent's own send.
3. the pure helpers the two above use.
"""
from __future__ import annotations

import json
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


# story 5082 (PO 12-01) — a REPORT of several objects: the words of an agent that tells a person how the team's work stands. Only the SHAPE of the words says it is a report (never a word like «done» or «progress» — that depends on the way somebody writes):
# (a) two or more LIST lines (a bullet · a number · a table row) that each point at exactly ONE object, the objects being different — one object per line; or (b) `min_objects` or more different objects anywhere in the words: THREE in a room of agents only (two objects named in passing
# inside a sentence — «look at A and B» — are not a report there), TWO in a room that has a PERSON in it (PO 12-01: the teacher's own report was two stories named inside the words — a person who reads a message about two objects is told by the card how they stand). The objects are the story / task links of the words, and — for the hint, when the server could not make a link of a «#N» — the bare «#N» too.
_ITEM_LINE_RE = re.compile(r"^\s*(?:[-*+\u2022]\s|\d{1,2}[.)]\s|[\u2460-\u2473]\s?|\(?[A-Da-d][.)]\s|\|)")
_BARE_NUMBER_RE = re.compile(r"(?<!#)#(\d{1,6})(?![A-Za-z0-9_])")  # (as the promoter reads a number: a Korean particle right after it is fine — «#5074를» — a Latin letter is not: a hex colour «#74747c»)
_CODE_RE = re.compile(r"```.*?```|`[^`\n]*`", re.DOTALL)
_ENTITY_TAIL_RE = re.compile(r"\]\(entity:[a-z]+:[0-9a-fA-F-]+\)")
_LINE_CAP = 4000  # (a line longer than this is read up to here: the walk back over a label is bounded)


def _blank_entity_links(line: str) -> str:
    """the same line with every entity link (`[label](entity:type:id)`) turned into spaces, positions kept — the label may hold brackets of its own (`[[Feature #1] A](entity:…)`), so the start of a label is found by walking back over the brackets, not by a pattern."""
    line = line[:_LINE_CAP]
    chars = list(line)
    for m in _ENTITY_TAIL_RE.finditer(line):
        depth = 1
        start = None
        for i in range(m.start() - 1, -1, -1):
            c = line[i]
            if i > 0 and line[i - 1] == "\\":
                continue  # (an escaped bracket belongs to the label's text)
            if c == "]":
                depth += 1
            elif c == "[":
                depth -= 1
                if depth == 0:
                    start = i
                    break
        if start is not None:
            for k in range(start, m.end()):
                chars[k] = " "
    return "".join(chars)


def _objects_of(line: str, only: "set[tuple[str, str]] | None") -> set[tuple[str, str]]:
    from app.services.mention_parser import extract_chat_entity_mentions

    found = {(k, str(r).lower()) for k, r in extract_chat_entity_mentions(line) if k in UNDER_REF_KINDS}
    if only is not None:
        return {o for o in found if o in only}
    from app.services.story_ref_promoter import _not_a_story_prefix  # (the promoter's own reading of «the words of a pull request / a row before the number» — one place, not a copy)

    bare: set[tuple[str, str]] = set()
    if not line.lstrip().startswith("|"):  # (the numbers of a table's rows are rows, not stories)
        plain = _blank_entity_links(line)  # (the number inside a link's label is the link's own; positions kept)
        bare = {("number", m.group(1)) for m in _BARE_NUMBER_RE.finditer(plain) if not _not_a_story_prefix(plain, m.start())}
    return found | bare


def progress_report_shape(content: str, *, only: "set[tuple[str, str]] | None" = None, min_objects: int = 3) -> bool:
    """do the words have the shape of a REPORT of several objects (see above)? `only` = judge only the objects the server could point at; None = every story / task link and bare «#N» of the words (the hint's reading)."""
    if not content:
        return False
    content = _CODE_RE.sub(" ", content)  # (a fenced block or a `code span` that lists «#1 · #2» is no report)
    every: set[tuple[str, str]] = set()
    item_objects: set[tuple[str, str]] = set()
    for line in content.split("\n")[:400]:
        objs = _objects_of(line, only)
        every |= objs
        if len(objs) == 1 and _ITEM_LINE_RE.match(line):
            item_objects |= objs
    return len(item_objects) >= 2 or len(every) >= min_objects


async def choose_under_refs(db: Any, *, org_id: uuid.UUID, sender: Any, content: str, resolved_refs: list[dict[str, Any]], min_objects: int = 3) -> list[dict[str, str]] | None:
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
    seen_at: dict[tuple[str, uuid.UUID], tuple[uuid.UUID, bool]] = {}  # (kind, id) → (the project that decides who may see it, is it GIVEN to the sender)
    if story_ids:
        extra = {row[0] for row in (await db.execute(select(StoryAssignee.story_id).where(StoryAssignee.story_id.in_(story_ids), StoryAssignee.member_id == sender.id))).all()}
        for sid, pid, assignee in (await db.execute(
            select(Story.id, Story.project_id, Story.assignee_id).where(Story.id.in_(story_ids), Story.org_id == org_id, Story.deleted_at.is_(None))
        )).all():
            seen_at[("story", sid)] = (pid, assignee == sender.id or sid in extra)
    if task_ids:
        for tid, sid, assignee in (await db.execute(
            select(Task.id, Task.story_id, Task.assignee_id).where(Task.id.in_(task_ids), Task.org_id == org_id, Task.deleted_at.is_(None))
        )).all():
            pid = (await db.execute(select(Story.project_id).where(Story.id == sid, Story.org_id == org_id, Story.deleted_at.is_(None)))).scalar_one_or_none()  # (a task of a deleted story is not pointed at)
            if pid is not None:
                seen_at[("task", tid)] = (pid, assignee == sender.id)
    access: dict[uuid.UUID, bool] = {}
    visible: list[tuple[tuple[str, uuid.UUID], bool]] = []  # (the order of the agent's own words) the objects the sender may SEE, and whether each was given to it
    for key in wanted:
        found = seen_at.get(key)
        if found is None:
            continue
        pid, given = found
        if pid not in access:
            access[pid] = bool(await has_project_access(db, sender.id, pid, org_id))
        if access[pid]:
            visible.append((key, given))
    mine = [{"kind": k[0], "ref": str(k[1])} for k, given in visible if given]
    if len(mine) >= UNDER_REFS_MIN:  # (story 5063: the objects GIVEN to the agent — as before, whatever the shape of the words)
        return normalize_under_refs(mine[:UNDER_REFS_MAX])
    # story 5082: an agent that tells a person how the TEAM's work stands names objects other members hold. They are pointed at too — when the words are a REPORT (not two objects named in passing) and the sender may see them.
    if len(visible) >= UNDER_REFS_MIN and progress_report_shape(content, only={(k[0], str(k[1]).lower()) for k, _ in visible}, min_objects=min_objects):
        return normalize_under_refs([{"kind": k[0], "ref": str(k[1])} for k, _ in visible][:UNDER_REFS_MAX])
    return None


# ── hints ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
# two or more lines that are numbered / lettered options: «1. a» · «2) b» · «① c» · «A. d» · «- 1. e»
_OPTION_LINE_RE = re.compile(r"^[ \t]*(?:[-*]\s*)?(?:\(?\d{1,2}[.)]|[①-⑳]|\(?[A-Da-d][.)])\s+\S", re.MULTILINE)
# story 5084 — asking = a REAL question mark (not one that opens a query string «?id=1», and not one inside a code span) or a form that ASKS: «고르세/고르시/고르실/고르라/고르길/고르겠습니까 · 고를까/고를지 · 고른 뒤·후 알려 주 · 골라서 알려 주 · 골라 주/줘/보/야/요 · 까요 · -ㄹ지 + 알려 주/말씀 주 · 선택해 주/선택하세요 · choose|pick as an order». The bare words (어느 · 중에 · 어떻게 · 어떤 · 무엇 · 가요 · 나요 · what|which|how|should) and the bare endings «가요 · 나요» are NOT asking by themselves — a report says «따라가요» · «중에서 하나는 끝났어요» · «어떻게 하는지 설명 드려요» · «how it works» (they count only inside a sentence that ends with «?», and that «?» already counts). The modifier «-는» (a thing's NAME) and a past report stay no ask (story 5078).
# (Korean words as \u escapes — the BE Korean-strings guard reads a Hangul literal as a user sentence)
_ASKING_RE = re.compile(r"\uace0\ub974(?:\uc138|\uc2dc(?!\ub294(?!\uc9c0))|\uc2ed|\uc2e4(?!\s*(?:\ubd84|\ub54c))|\ub77c|\uae38)|\uace0\ub974\uaca0\uc2b5\ub2c8\uae4c|\uace0\ub97c(?:\uae4c|\uc9c0)|\uace0\ub978\s*(?:\ub4a4|\ud6c4)(?:\uc5d0)?\s*(?:\uc54c\ub824\s*(?:\uc8fc|\uc918|\ub2ec)|\ub9d0\uc500\s*(?:\uc8fc|\ud574)|\ub2f5\s*(?:\uc8fc|\ud574))|\uace8\ub77c\uc11c\s*(?:\uc54c\ub824\s*(?:\uc8fc|\uc918|\ub2ec)|\ub9d0\uc500\s*(?:\uc8fc|\ud574)|\ub2f5\s*(?:\uc8fc|\ud574))|\uace8\ub77c\s*(?:\uc8fc(?!\ub294(?!\uc9c0))|\uc918|\ub2ec|\ubcf4(?!\ub294(?!\uc9c0))|\uc57c(?!\s*(?:\ud558\ub294(?!\uc9c0)|\ud560(?!\uc9c0|\uae4c)))|\uc694)|\uae4c\uc694|\uc2dc\uaca0(?:\uc5b4\uc694|\uc2b5\ub2c8\uae4c|\ub098\uc694)|\uc815\ud574\s*(?:\uc8fc(?:\uc138\uc694|\uc2ed\uc2dc|\uc2dc|\uc2e4|\ub77c|\uaca0)|\uc918|\ub2ec\ub77c|\uc904\ub798)|(?:\uc120\ud0dd|\uacb0\uc815)\s*(?:\ud574\s*(?:\uc8fc(?:\uc138\uc694|\uc2ed\uc2dc|\uc2dc|\uc2e4|\ub77c|\uaca0)|\uc918|\ub2ec\ub77c|\uc904\ub798|\ubcf4\uc138)|\ud558(?:\uc138\uc694|\uc2ed\uc2dc|\uc2dc\uaca0)|\ubd80\ud0c1|\ubc14\ub78d|\ubc14\ub77c)|(?:^|[.!:\n])[ \t]*(?:please\s+)?(?:choose|pick)(?:\s+(?:one|between|from|either|which|two|three|\d)\b|\s+\S+\s+or\s+\S+|[ \t]*(?:[:：]|$))|(?:^|[.!:\n])[ \t]*(?:(?:what|which|who|when|where|why|how)\s+(?:are|is|do|does|did|should|can|could|would|will)|(?:which|what)\s+\w+\s+(?:do|does|did|would|should|will|can)\s+you|(?:should|shall)\s+(?:we|i|you)|(?:will|can|could|would|do|did)\s+you)\b", re.IGNORECASE | re.MULTILINE)
_QUERY_STRING_MARK_RE = re.compile(r"[?\uff1f](?=[A-Za-z0-9_.%\-\[\]]+=)")  # («?project_id=…» · «?scope=org» — the mark that opens «name=value»; «A or B?Pick one» keeps its mark)
_QUESTION_MARK_RE = re.compile(r"[?\uff1f]")
_QUOTED_RE = re.compile(r"\u201c[^\u201d\n]{1,120}\u201d|\"[^\"\n]{1,120}\"|\u300c[^\u300d\n]{1,120}\u300d|\u00ab[^\u00bb\n]{1,120}\u00bb|\u2018[^\u2019\n]{1,120}\u2019")  # (a quoted span — the words of a button or a message a report only NAMES — asks nobody)
_ENDING_GA_YO_RE = re.compile(r"(.)\uac00\uc694")  # («-ㄴ가요»: the syllable before «가요» ends in ㄴ — 필요한가요 · 인가요 · 좋은가요 · 있는가요 ask; «따라가요 · 올라가요» do not)
_INDIRECT_ASK_RE = re.compile(r"(.)\uc9c0[ \t]*(?:\uc54c\ub824|\ub9d0\uc500(?:\s*\ud574)?|\ub9d0\ud574)[ \t]*(?:\uc8fc(?:\uc138\uc694|\uc2ed\uc2dc|\uc2dc|\uc2e4|\ub77c|\uaca0)|\uc918|\ub2ec\ub77c|\uc904\ub798)")  # («-ㄹ지/-는지 + 알려 주세요 · 말씀해 주세요 · 말해 줘»: the syllable before «지» ends in ㄹ or ㄴ — 할지 · 갈지 · 하는지 ask; the noun «페이지 알려 주세요» does not; a past «알려 준 결과 · 말씀해 주었던» is not a request)
_ENDING_KKA_RE = re.compile(r"(.)\uae4c[ \t]*$", re.MULTILINE)  # («-ㄹ까» at the end of a line: 할까 · 갈까 ask; a sentence that goes on «할까 해요» does not)


def _final_consonant(ch: str) -> int | None:
    """the final consonant index (0 = none · 4 = ㄴ · 8 = ㄹ) of a Hangul syllable; None for anything else."""
    return (ord(ch) - 0xAC00) % 28 if 0xAC00 <= ord(ch) <= 0xD7A3 else None


def _asks(content: str) -> bool:
    """the words ASK the person something: a real question mark (code spans and query strings do not count) or a form that asks."""
    text = _QUOTED_RE.sub(" ", _QUERY_STRING_MARK_RE.sub(" ", _CODE_RE.sub(" ", content)))
    if _QUESTION_MARK_RE.search(text) is not None or _ASKING_RE.search(text) is not None:
        return True
    return (
        any(_final_consonant(m.group(1)) == 4 for m in _ENDING_GA_YO_RE.finditer(text))
        or any(_final_consonant(m.group(1)) in (4, 8) for m in _INDIRECT_ASK_RE.finditer(text))
        or any(_final_consonant(m.group(1)) == 8 for m in _ENDING_KKA_RE.finditer(text))
    )


def numbered_options_hint(content: str) -> dict[str, str] | None:
    """The agent wrote a QUESTION that lists numbered options — a `choices` block would let the person answer with a button. None otherwise (no list · no question: the text is left alone)."""
    if not content or len(_OPTION_LINE_RE.findall(content)) < 2 or not _asks(content):
        return None
    return {
        "code": "use_choices",
        "text": (
            "This message lists numbered options and asks the person to pick. Send it as a `choices` block instead — blocks=[{\"type\":\"choices\",\"question\":\"…\","
            "\"options\":[{\"value\":\"a\",\"label\":\"…\"},…]}] (2-6 options) — and the person answers with ONE BUTTON; their pick comes back to you as a line in the room "
            "(«<name> chose: <label>»). A decision that needs a person's approval can go through request_decision with `options` the same way."
        ),
    }


# story 5242 — the `form` card: the words ASK a person for two or more VALUES (a date · a time · a note · a name · a reason · an amount …) one by one. A `form` block is those fields in ONE card, sent back once as `{field: value}`.
# (Korean words as \u escapes — the BE Korean-strings guard reads a Hangul literal as a user sentence)
_FORM_VALUE_WORDS_RE = re.compile(r"(?:\ub0a0\uc9dc|\uc2dc\uac04|\uc77c\uc2dc|\uae30\ud55c|\ub9c8\uac10|\uba54\ubaa8|\uc0ac\uc720|\uc774\uc720|\uae08\uc561|\uc774\ub984|\uae30\uac04|\ube44\uace0)|\b(?:date|time|deadline|note|memo|reason|amount|name|period)\b", re.IGNORECASE)
_FORM_GIVE_RE = re.compile(r"(?:\uc54c\ub824|\uc801\uc5b4|\uc785\ub825\ud574|\ubcf4\ub0b4|\ub9d0\uc500\ud574?)[ \t]*(?:\uc8fc|\uc918|\ub2ec)|\b(?:tell me|send me|let me know|please provide|please give|what(?:'s| is| are) the)\b", re.IGNORECASE)


def form_hint(content: str) -> dict[str, str] | None:
    """The agent wrote words that ASK a person for two or more values — a `form` block would let the person fill them in ONE card and send them once. None otherwise (a report that only MENTIONS a date and a name asks nobody)."""
    if not content:
        return None
    text = _QUOTED_RE.sub(" ", _CODE_RE.sub(" ", content))
    if not (_asks(content) or _FORM_GIVE_RE.search(text)):
        return None
    if len({m.group(0).lower() for m in _FORM_VALUE_WORDS_RE.finditer(text)}) < 2:
        return None
    return {
        "code": "use_form",
        "text": (
            "This message asks the person for several values (a date · a note · …). Send it as a `form` block instead — blocks=[{\"type\":\"form\",\"title\":\"…\",\"fields\":[{\"id\":\"when\",\"kind\":\"date\",\"label\":\"…\",\"required\":true},"
            "{\"id\":\"note\",\"kind\":\"text\",\"label\":\"…\",\"multiline\":true}]}] (kinds: text · date · check · multi · slider; 1-10 fields) — the person fills ONE card and sends it once; "
            "the values come back to you as a line in the room and as `{field id: value}` in the line's `block_answer.values`. A `datetime` value always carries its time zone offset."
        ),
    }


_LIFTED_LINK_RE = re.compile(r"\[#(\d+)(?:\\.|[^\]\\\n])*\]\(entity:story:([0-9a-f-]{36})\)", re.IGNORECASE)  # (the link text may hold escaped brackets: «\\[P0\\]»)


def lifted_number_hint(content: str, auto_story_ids: frozenset[uuid.UUID] | set[uuid.UUID]) -> dict[str, Any] | None:
    """Which «#N» of the agent's words the server turned into a story link (`auto_story_ids` = the ones it lifted out of a bare number): the agent may have meant a pull request · a row number · a count. None when it lifted none."""
    if not auto_story_ids:
        return None
    wanted = {str(i) for i in auto_story_ids}
    lifted: list[dict[str, str]] = []
    listed: set[str] = set()  # story 5089 — one line per STORY (the same story linked twice in the words is one lifted number)
    for m in _LIFTED_LINK_RE.finditer(content or ""):
        sid = m.group(2).lower()
        if sid in wanted and sid not in listed:
            listed.add(sid)
            lifted.append({"number": f"#{m.group(1)}", "story": sid})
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


def progress_card_hint(content: str, *, min_objects: int = 3) -> dict[str, str] | None:
    """story 5082 — the words are the shape of a REPORT of several objects (see `progress_report_shape`) but the server attached no progress card (the numbers did not become links, or the objects are not ones the sender may see): say what makes the card come. None otherwise."""
    if not progress_report_shape(content, min_objects=min_objects):
        return None
    return {
        "code": "progress_card",
        "text": (
            "This reads like a progress report of several objects, but no progress card was attached under it. The server attaches the card when the words point at two or more stories / tasks that YOU may see (a «#N» of this project becomes a link by itself — unless words like «PR» stand before it, which say it is a pull request's number). Write each object as a story link or send the report as a `progress` block (blocks=[{\"type\":\"progress\",…}]) and the person sees the state of each at a glance. Example: " + CARD_EXAMPLE
        ),
    }


# ── story 5100 — a report that is NOT about stories ──────────────────────────────────────────────────────────────────────────────────────
# Measured 12-02 (the PO agent's report to a person, 02:27Z): a goal · «45 of 50» · a percentage · four dash lines with no story number was sent as plain words and the send answer had no hint — `progress_report_shape` above
# counts OBJECTS (story / task links · «#N»), and a report of numbers has none. Two more shapes of a report that is words where a card would read better: ① ≥ 2 list lines that each carry a number with a unit (a %, «N» + a counting word);
# ② a LONG list — the screen's own «long report» measure (the web folds a message of ≥ 8 lines or ≥ 400 characters: apps/web/src/lib/chat-report-density.ts REPORT_DENSITY_MIN_LINES · REPORT_DENSITY_MIN_CHARS) with ≥ 3 list lines.
# Never for words that ASK (a question · a request to choose — `_asks`) and never over code (a fenced block / span is blanked first). Korean words as \u escapes (the BE Korean-strings guard reads a Hangul literal as a user sentence).
REPORT_DENSITY_MIN_LINES = 8  # (the web's constant — chat-report-density.ts)
REPORT_DENSITY_MIN_CHARS = 400  # (the web's constant — chat-report-density.ts)
# a number with a unit: «90%» · «45» + «\uac74/\uac1c/\uc7a5/\uba85/\uace1/\ubc88» (case · piece · sheet · person · place · time), «50\uc7a5 \uc911 45\uc7a5» has two
_NUMERIC_FACT_RE = re.compile(
    r"\d+(?:\.\d+)?[ \t]*%"
    r"|\d+[ \t]*(?:\uac74|\uac1c|\uc7a5|\uba85|\uace1|\ubc88|\ubd84|\uc2dc\uac04|\ub2ec\ub7ec|\uc6d0|\uc904)"
    r"(?![\ubc1c\uc6d4\ubb3c\uc124\uac15\ub839\ub2e8\ud655\uba74\uc18c\uc560\uc810\uc5ed\ud638])"  # (a word that only STARTS like a unit: «3개발» · «5개월» · «건물» · «건설» · «건강» · «명령» · «명단» · «명확» · «장면» · «장소» · «장애» · «장점» · «번역» · «번호» — not a count)
)
_LIST_ITEM_RE = re.compile(r"^\s*(?:[-*+\u2022\u2023\u25aa\u25ab\u25e6\u2013\u00b7]\s|\d{1,2}[.)]\s|[\u2460-\u2473]\s?|\(?[A-Da-d][.)]\s)")  # (a list line; a table row «| a | b |» is not one — a table has its own card)


def _list_lines(content: str) -> list[str]:
    return [ln for ln in _CODE_RE.sub(" ", content or "").split("\n") if _LIST_ITEM_RE.match(ln)]


def numeric_report_shape(content: str) -> bool:
    """two or more LIST lines that each carry a number with a unit (a % · «N» + a counting word) — a status report in numbers, whatever it is about (no story or task needed)."""
    return sum(1 for ln in _list_lines(content) if _NUMERIC_FACT_RE.search(ln)) >= 2


def _js_length(text: str) -> int:
    """the length the web measures (JavaScript `content.length` counts UTF-16 code units — an emoji is 2): the screen and the hint fold at the same message."""
    return len(text.encode("utf-16-le")) // 2


def long_report_shape(content: str) -> bool:
    """a LONG list: the words are as long as the screen folds as a report (≥ 8 non-empty lines or ≥ 400 characters) and have ≥ 3 list lines."""
    text = _CODE_RE.sub(" ", content or "")
    dense = sum(1 for ln in text.split("\n") if ln.strip()) >= REPORT_DENSITY_MIN_LINES or _js_length(text) >= REPORT_DENSITY_MIN_CHARS
    return dense and len(_list_lines(content)) >= 3


# F4 — the example the hint carries: the words (`content`) are ONE headline line, the matter is in `blocks` (the screen shows an agent's own words above a card only while they are short; a card answers the report)
CARD_EXAMPLE_BLOCKS: list[dict[str, Any]] = [
    {"type": "stat", "items": [{"label": "done", "value": "45", "unit": "of 50"}]},
    {"type": "progress", "title": "<what>", "items": [{"label": "<item>", "status": "done", "percent": 90, "detail": "<one line>"}]},
]  # (the server's own block shapes — tests/test_5100 runs them through `normalize_blocks`: the example an agent copies must be accepted)
CARD_EXAMPLE = (
    'send_chat_message(content="<one headline line>", blocks=' + json.dumps(CARD_EXAMPLE_BLOCKS, ensure_ascii=False, separators=(",", ":")) + ') '
    '(an item\'s status is one of: pending | active | done | blocked) — or preset="progress_report" with `values` (the forms: sprintable_list_chat_presets).'
)


def report_card_hint(content: str) -> dict[str, str] | None:
    """story 5100 — the words are a status report in numbers or a long list (see above) sent as plain text: say a CARD reads better and show how. None for words that ask · for anything else."""
    if not content or _asks(content):
        return None
    if not (numeric_report_shape(content) or long_report_shape(content)):
        return None
    return {
        "code": "report_card",
        "text": (
            "This reads like a status report (a list of items with numbers, or a long list) sent as plain text. A person reads a report best as ONE CARD — send it as blocks: the words (`content`) are one short headline line, "
            "the details are in `blocks`. Example: " + CARD_EXAMPLE + " The room draws it as one card, and your headline line shows above it. If this was not a report, ignore this."
        ),
    }


def send_hints(*, content: str, sender_is_agent: bool, has_blocks: bool, auto_story_ids: frozenset[uuid.UUID] | set[uuid.UUID], has_under_refs: bool = False, min_objects: int = 3, room_has_person: bool = True) -> list[dict[str, Any]]:
    """the `hints` of a send's answer (an agent's own words only; a message that already carries blocks gets no «use choices»).
    story 5110 (PO 12-02): the three CARD hints — «use choices» · the objects' progress card · the numbers' / long list's report card — tell an agent to send what a PERSON reads as a card. In a room with no person in it (agents only) nobody reads a card:
    measured on dev 12-02 (24 h · 817 agent messages with digits): 41 of 65 `report_card` hints (63%) went to PO ↔ lane DMs — decisions · instructions · status lines between agents — and followed they would have lanes trade cards. So they are for
    `room_has_person` only. (`lifted_number_hint` is no card hint — it says what a «#N» became — and stays.) The caller reads `room_has_person` once (the room's participants); unknown stays True: a hint is advisory, a failed read must not take it from a person's room."""
    if not sender_is_agent:
        return []
    out: list[dict[str, Any]] = []
    if not has_blocks and room_has_person:
        h = numbered_options_hint(content) or form_hint(content)   # (story 5242: one input hint at most — a numbered list of options is `choices`, values asked one by one are a `form`)
        if h:
            out.append(h)
    lifted = lifted_number_hint(content, auto_story_ids)
    if lifted:
        out.append(lifted)
    if not has_blocks and not has_under_refs and room_has_person:
        out_card = progress_card_hint(content, min_objects=min_objects) or report_card_hint(content)  # (one card hint at most: the objects' own first, then the numbers' / the long list's — story 5100)
        if out_card:
            out.append(out_card)
    return out
