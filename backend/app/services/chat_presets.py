"""story 5066 (K5) — the chat PRESETS: an agent sends «a preset name + values» and the SERVER spreads it into the blocks (services/chat_blocks.py's closed vocabulary) — the room then draws the same card as for hand-sent blocks.

Why a server-side list: an agent should not have to build twenty blocks by hand to say «progress report»; it names the form and gives the values. The card shapes are the catalogue's (doc «채팅 카드 목록 v1», the 30 finished cards) and the
words are the vocabulary table's (doc «채팅 카드 낱말 표 v1»).

The rules (each has a red test in tests/test_5066_chat_presets.py):
  · a value that is missing or empty makes ITS line go away (a field pair · a block) — never a line with an empty hole; a REQUIRED slot that is missing refuses the whole message (422, naming the slot).
  · a slot the preset does not have, a value of the wrong kind, a word outside an enum: 422 naming the slot — the error is about the VALUES the agent sent, never about a block position it never wrote.
  · what comes out of the spread is checked by `normalize_blocks` like any hand-sent list (limits · closed vocabulary · refs are checked for the SENDER's rights later, by the send path) — a spread that does not fit is
    refused naming the slot that made the block.
  · the stored message carries the spread blocks AND `preset` (which form it is); a person cannot send a preset (the spread is blocks — a person writing blocks is 403).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable

from app.services import chat_blocks as cb

MAX_VALUE_TEXT = 2000  # (the largest block text — a slot value longer than any block takes is refused by the block itself, naming the slot)


class InvalidPresetError(ValueError):
    """The preset name or its values do not fit. `slot` names the value at fault (None: the preset as a whole). English — it is for the agent that sent it, never shown to a person."""

    def __init__(self, reason: str, slot: str | None = None) -> None:
        self.slot = slot
        self.reason = reason
        super().__init__(reason if slot is None else f"values.{slot}: {reason}")


@dataclass(frozen=True)
class Slot:
    name: str
    kind: str  # "text" | "enum" | "list" | "ref" | "int" | "bool" | "strings" (a list of texts) | "grid" (rows of texts) | "numbers" (a list of numbers ≥ 0)
    required: bool = False
    hint: str = ""
    options: tuple[str, ...] = ()  # (enum)
    item: tuple["Slot", ...] = ()  # (list: the keys of one entry)
    lo: int | None = None  # (int: the range)
    hi: int | None = None
    limit: int | None = None  # (list: the most entries — checked BEFORE the entries are walked, so a huge list is refused at once, never worked through)


@dataclass(frozen=True)
class Preset:
    name: str
    about: str  # (for the agent that reads the listing — English; the title people see comes from the locale table: `chat_presets.title.<name>`)
    slots: tuple[Slot, ...]
    build: Callable[[dict[str, Any], Callable[[str], str]], list[tuple[dict[str, Any] | None, tuple[str, ...]]]] = field(repr=False)  # (values, words(key) → the organisation-language word)


# ── the slot constructors (one place for the words an agent reads in the listing) ─────────────────────────────────────────────────────
def text(name: str, *, required: bool = False, hint: str = "") -> Slot:
    return Slot(name, "text", required, hint)


def enum(name: str, options: tuple[str, ...], *, required: bool = False, hint: str = "") -> Slot:
    return Slot(name, "enum", required, hint, options=options)


def items(name: str, item: tuple[Slot, ...], *, limit: int, required: bool = False, hint: str = "") -> Slot:
    return Slot(name, "list", required, hint, item=item, limit=limit)


def ref(name: str, *, hint: str = "") -> Slot:
    return Slot(name, "ref", False, hint)


def integer(name: str, lo: int, hi: int, *, hint: str = "") -> Slot:
    return Slot(name, "int", False, hint, lo=lo, hi=hi)


def flag(name: str, *, hint: str = "") -> Slot:
    return Slot(name, "bool", False, hint)


def strings(name: str, *, limit: int, required: bool = False, hint: str = "") -> Slot:
    return Slot(name, "strings", required, hint, limit=limit)


def grid(name: str, *, limit: int, required: bool = False, hint: str = "") -> Slot:
    return Slot(name, "grid", required, hint, limit=limit)


def numbers(name: str, *, limit: int, required: bool = False, hint: str = "") -> Slot:
    return Slot(name, "numbers", required, hint, limit=limit)


# ── the common parts every preset may carry (story 5066 AC4): «next step» (who · what) and a fold for long content ─────────────────────
COMMON: tuple[Slot, ...] = (
    text("next", hint="The next step — one line of what happens next (≤160)"),
    text("next_who", hint="Who owns the next step (≤40)"),
    text("details", hint="Long content, folded behind a «Details» control (≤2000)"),
    text("details_title", hint="Title of the folded part (≤80)"),
    text("footnote", hint="A small line at the very bottom (≤200)"),
)


def _is_blank(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip()) or (isinstance(v, (list, dict)) and not v)  # (False and 0 are values)


def _check_slot(slot: Slot, v: Any, path: str) -> Any:
    """One value against its slot — the cleaned value (a text is stripped of nothing but kept as sent), or `InvalidPresetError`."""
    if slot.kind == "text":
        if not isinstance(v, str):
            raise InvalidPresetError("must be a string", path)
        if len(v) > MAX_VALUE_TEXT:  # (the largest text any block takes — refused here, before anything is built from it; the block's own, smaller limit still names the slot later)
            raise InvalidPresetError(f"is longer than {MAX_VALUE_TEXT} characters", path)
        return v
    if slot.kind == "enum":
        if v not in slot.options:
            raise InvalidPresetError(f"must be one of {list(slot.options)}", path)
        return v
    if slot.kind == "bool":
        if not isinstance(v, bool):
            raise InvalidPresetError("must be true or false", path)
        return v
    if slot.kind == "int":
        if isinstance(v, bool) or not isinstance(v, int) or not (slot.lo or 0) <= v <= (slot.hi if slot.hi is not None else v):
            raise InvalidPresetError(f"must be an integer {slot.lo}..{slot.hi}", path)
        return v
    if slot.kind == "ref":
        if not isinstance(v, dict) or set(v) - {"kind", "ref"}:
            raise InvalidPresetError("must be {kind, ref}", path)
        return {"kind": v.get("kind"), "ref": v.get("ref")}
    if slot.kind in ("strings", "grid", "numbers"):
        if not isinstance(v, list):
            raise InvalidPresetError("must be a list", path)
        if slot.limit is not None and len(v) > slot.limit:  # (before the entries are walked)
            raise InvalidPresetError(f"has more than {slot.limit} entries", path)
        if slot.kind == "strings":
            for j, e in enumerate(v):
                if not isinstance(e, str) or len(e) > MAX_VALUE_TEXT:
                    raise InvalidPresetError(f"[{j}] must be a string of at most {MAX_VALUE_TEXT} characters", path)
            return list(v)
        if slot.kind == "numbers":
            for j, e in enumerate(v):
                if isinstance(e, bool) or not isinstance(e, (int, float)) or e != e or e in (float("inf"), float("-inf")) or e < 0:
                    raise InvalidPresetError(f"[{j}] must be a finite number, 0 or more", path)
            return list(v)
        for j, row in enumerate(v):  # grid
            if not isinstance(row, list) or len(row) > cb.MAX_TABLE_COLUMNS:
                raise InvalidPresetError(f"[{j}] must be a list of at most {cb.MAX_TABLE_COLUMNS} cells", path)
            for k, cell in enumerate(row):
                if not isinstance(cell, str) or len(cell) > MAX_VALUE_TEXT:
                    raise InvalidPresetError(f"[{j}][{k}] must be a string of at most {MAX_VALUE_TEXT} characters", path)
        return [list(r) for r in v]
    if slot.kind == "list":
        if not isinstance(v, list):
            raise InvalidPresetError("must be a list", path)
        if slot.limit is not None and len(v) > slot.limit:
            raise InvalidPresetError(f"has more than {slot.limit} entries", path)
        out = []
        for j, entry in enumerate(v):
            if not isinstance(entry, dict):
                raise InvalidPresetError(f"[{j}] must be an object", path)
            unknown = set(entry) - {s.name for s in slot.item}
            if unknown:
                raise InvalidPresetError(f"[{j}] has no key {sorted(unknown)} (keys: {[s.name for s in slot.item]})", path)
            clean: dict[str, Any] = {}
            for s in slot.item:
                if _is_blank(entry.get(s.name)):
                    if s.required:
                        raise InvalidPresetError(f"[{j}].{s.name} is required", path)
                    continue
                clean[s.name] = _check_slot(s, entry[s.name], f"{path}[{j}].{s.name}")
            out.append(clean)
        return out
    raise InvalidPresetError(f"slot kind {slot.kind!r}", path)  # (a preset of ours declared a kind the checker does not know — a programming error, loud)


def check_values(preset: Preset, values: Any) -> dict[str, Any]:
    """The values the agent sent, checked against the preset's slots: unknown slot · wrong kind · a word outside an enum · a required slot missing → `InvalidPresetError` naming the slot. Blank values are dropped here (their line goes away)."""
    if values is None:
        values = {}
    if not isinstance(values, dict):
        raise InvalidPresetError("values must be an object")
    slots = {s.name: s for s in (*preset.slots, *COMMON)}
    unknown = sorted(set(values) - set(slots))
    if unknown:
        raise InvalidPresetError(f"the preset {preset.name!r} has no slot {unknown} (slots: {sorted(slots)})")
    clean: dict[str, Any] = {}
    for name, slot in slots.items():
        v = values.get(name)
        if _is_blank(v):
            if slot.required:
                raise InvalidPresetError("is required", name)
            continue
        clean[name] = _check_slot(slot, v, name)
    return clean


# ── building blocks out of values (a block that has nothing to say is None and falls out) ────────────────────────────────────────────────
Made = tuple[dict[str, Any] | None, tuple[str, ...]]  # (the block, the slots that made it)


def b_header(v: dict[str, Any], slot: str) -> Made:
    return ({"type": "header", "text": v[slot]} if slot in v else None, (slot,))


def b_status(v: dict[str, Any], state: str = "state", note: str = "state_text") -> Made:
    if state not in v:
        return (None, (state,))
    blk: dict[str, Any] = {"type": "status", "state": v[state]}
    if note in v:
        blk["text"] = v[note]
    return (blk, (state, note))


def b_fields(v: dict[str, Any], pairs: list[tuple[str, str]], *, strike: tuple[str, ...] = ()) -> Made:
    """`(label, slot)` pairs — a pair whose slot is blank is not shown; none left = no block."""
    out = []
    for label, slot in pairs:
        if slot in v:
            pair: dict[str, Any] = {"label": label, "value": v[slot]}
            if slot in strike:
                pair["strike"] = True
            out.append(pair)
    return ({"type": "fields", "fields": out} if out else None, tuple(s for _, s in pairs if s in v))  # (the slots that are PRESENT, in order — `fields[j]` of a refusal is the j-th of them)


def b_text(v: dict[str, Any], slot: str, prefix: str = "") -> Made:
    return ({"type": "text", "text": f"{prefix}{v[slot]}"} if slot in v else None, (slot,))


def b_list(v: dict[str, Any], slot: str, type_: str) -> Made:
    return ({"type": type_, "items": v[slot]} if slot in v else None, (slot,))


def b_common_tail(v: dict[str, Any]) -> list[Made]:
    """the parts every preset ends with, in this order: the fold · the next step · the small line"""
    out: list[Made] = []
    if "details" in v:
        d: dict[str, Any] = {"type": "details", "text": v["details"]}
        if "details_title" in v:
            d["summary"] = v["details_title"]
        out.append((d, ("details", "details_title")))
    else:
        out.append((None, ("details",)))
    if "next" in v:
        n: dict[str, Any] = {"type": "next", "text": v["next"]}
        if "next_who" in v:
            n["who"] = v["next_who"]
        out.append((n, ("next", "next_who")))
    else:
        out.append((None, ("next",)))
    out.append(({"type": "context", "text": v["footnote"]} if "footnote" in v else None, ("footnote",)))
    return out


# ── the presets ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
_PROGRESS_ITEM = (
    text("label", required=True),
    enum("status", cb.PROGRESS_STATUSES, required=True),
    text("detail"),
    integer("percent", 0, 100, hint="Progress, 0..100"),
    ref("ref", hint="An object to point at: {kind, ref} — only one the SENDER may see"),
)
_STAT_ITEM = (
    text("label", required=True), text("value", required=True), text("unit"),
    enum("delta_dir", cb.DELTA_DIRS, hint="With delta_text: the direction of a change"), text("delta_text", hint="With delta_dir: the change, e.g. «+2» (≤40)"), flag("delta_good", hint="Whether the change is good (colours it)"),
)
_CHECK_ITEM = (text("label", required=True), enum("state", cb.CHECK_STATES, required=True), text("note"))
_STEP_ITEM = (text("label", required=True), enum("state", cb.STEP_STATES, required=True), text("time"))


def b_fixed_status(v: dict[str, Any], state: str, note: str = "state_text") -> Made:
    """a status block whose STATE is the form's own meaning (a blocked card is blocked) — the note beside it is the agent's"""
    blk: dict[str, Any] = {"type": "status", "state": state}
    if note in v:
        blk["text"] = v[note]
    return (blk, (note,))


def b_stat(v: dict[str, Any], slot: str) -> Made:
    out = []
    for e in v.get(slot, []):
        it: dict[str, Any] = {"label": e["label"], "value": e["value"]}
        if "unit" in e:
            it["unit"] = e["unit"]
        if ("delta_dir" in e) != ("delta_text" in e):
            raise InvalidPresetError("delta_dir and delta_text go together", slot)
        if "delta_dir" in e:
            d: dict[str, Any] = {"dir": e["delta_dir"], "text": e["delta_text"]}
            if "delta_good" in e:
                d["good"] = e["delta_good"]
            it["delta"] = d
        out.append(it)
    return ({"type": "stat", "items": out} if out else None, (slot,))


def b_ref(v: dict[str, Any], slot: str) -> Made:
    return ({"type": "ref", **v[slot]} if slot in v else None, (slot,))


def b_code(v: dict[str, Any], slot: str, title_slot: str) -> Made:
    if slot not in v:
        return (None, (slot,))
    blk: dict[str, Any] = {"type": "code", "text": v[slot]}
    if title_slot in v:
        blk["title"] = v[title_slot]
    return (blk, (slot, title_slot))


def b_fold(v: dict[str, Any], slot: str, summary: str) -> Made:
    return ({"type": "details", "summary": summary, "text": v[slot]} if slot in v else None, (slot,))


def b_table(columns: list[str], rows: list[list[str]], slot: str) -> Made:
    return ({"type": "table", "columns": columns, "rows": rows} if rows else None, (slot,))


def _progress_report(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_status(v), b_list(v, "items", "progress"), *b_common_tail(v)]


def _status_report(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_status(v), b_fields(v, [(w("target"), "target"), (w("commit"), "commit"), (w("branch"), "branch")]), b_list(v, "checks", "checklist"),
            b_text(v, "finding", w("finding_prefix")), *b_common_tail(v)]


def _task_request(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fields(v, [(w("goal"), "goal"), (w("scope"), "scope"), (w("done_when"), "done_when")]), b_text(v, "evidence", w("evidence_prefix")),
            b_text(v, "assumption", w("assumption_prefix")), *b_common_tail(v)]


def _done_handoff(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fixed_status(v, "done"), b_fields(v, [(w("done_work"), "done_work"), (w("result"), "result")]), b_fold(v, "limits", w("limits")), *b_common_tail(v)]


def _story_closed(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fixed_status(v, "done"), b_ref(v, "story"), b_list(v, "criteria", "checklist"), b_fold(v, "limits", w("limits")), b_stat(v, "stats"), *b_common_tail(v)]


def _handoff(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fields(v, [(w("from"), "from_who"), (w("to"), "to_who")]), b_text(v, "content", w("handing_prefix")), b_fields(v, [(w("note"), "note")]), *b_common_tail(v)]


def _standup(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    dash = "—"  # (a person with nothing to say in a column shows a dash, as the cards do)
    rows = [[e["person"], e.get("yesterday", dash), e.get("today", dash), e.get("blocker", dash)] for e in v.get("rows", [])]
    return [b_header(v, "title"), b_table([w("col_person"), w("col_yesterday"), w("col_today"), w("col_blocker")], rows, "rows"), *b_common_tail(v)]


def b_choices(v: dict[str, Any]) -> Made:
    """K2's `choices` block (story 5062): the question of the card and its 2..6 options — one is chosen by a PERSON pressing; the count and the values are K2's own checks (a refusal names `options`)"""
    if "options" not in v:
        return (None, ("options",))
    return ({"type": "choices", "question": v["question"], "options": v["options"]}, ("options",))


def b_actions(v: dict[str, Any]) -> Made:
    """K2's `actions` block: 1..4 buttons, one is pressed by a PERSON (a refusal names `actions`)"""
    return ({"type": "actions", "actions": v["actions"]} if "actions" in v else None, ("actions",))


def _decision_request(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    # story 5066 AC6 — the options and the answer buttons are K2's blocks (`choices` · `actions`, story 5062). With options the QUESTION is the `choices` block's own line, so the head of the card is the form's name (the question
    # would be said twice); without options the head is the question, as it always was (a card of buttons only, or of the question alone, does not change)
    head: Made = ({"type": "header", "text": w("title.decision_request")}, ("question",)) if "options" in v else b_header(v, "question")
    # the order a person reads: why it is asked (the reason) BEFORE the options and the buttons — the buttons are not the first thing seen (PO, 11-30: the room's one-card capture reads question → background → options)
    return [head, b_status(v), b_text(v, "reason", w("reason_prefix")), b_choices(v), b_actions(v), b_fields(v, [(w("meanwhile"), "meanwhile")]), *b_common_tail(v)]


def _decision_made(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fields(v, [(w("question"), "question"), (w("choice"), "choice")]), b_text(v, "reason", w("reason_prefix")),
            b_fields(v, [(w("condition"), "condition"), (w("out_of_scope"), "out_of_scope")]), *b_common_tail(v)]


def _pull_request(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_status(v), b_list(v, "steps", "steps"), b_stat(v, "stats"), *b_common_tail(v)]


def _ci_result(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_status(v), b_stat(v, "stats"), b_code(v, "log", "log_title"), b_fields(v, [(w("cause_type"), "cause_type")]), *b_common_tail(v)]


def _review_result(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_status(v), b_stat(v, "stats"), b_list(v, "findings", "checklist"), *b_common_tail(v)]


def _deployment(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fields(v, [(w("environment"), "environment"), (w("version"), "version")]), b_list(v, "steps", "steps"), b_status(v), *b_common_tail(v)]


def _mutation_test(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    rows = [[e["mutant"], e["result"]] for e in v.get("rows", [])]
    return [b_header(v, "title"), b_stat(v, "stats"), b_table([w("col_mutant"), w("col_result")], rows, "rows"), *b_common_tail(v)]


def _metrics(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_stat(v, "stats"), *b_common_tail(v)]


def _measurement(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fields(v, [(w("measured"), "measured"), (w("environment"), "environment")]), b_stat(v, "stats"), *b_common_tail(v)]


def _comparison_table(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    columns, rows = v["columns"], v["rows"]
    for j, row in enumerate(rows):
        if len(row) != len(columns):
            raise InvalidPresetError(f"[{j}] must have exactly {len(columns)} cells (one per column)", "rows")
    return [b_header(v, "title"), b_table(columns, rows, "rows"), *b_common_tail(v)]


def _chart(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    labels = v["labels"]
    for j, s_ in enumerate(v["series"]):
        if len(s_["points"]) != len(labels):
            raise InvalidPresetError(f"[{j}].points must have exactly {len(labels)} numbers (one per label)", "series")
    return [b_header(v, "title"), ({"type": "chart", "kind": v["kind"], "labels": labels, "series": v["series"]}, ("kind", "labels", "series")), *b_common_tail(v)]


def _blocked(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fixed_status(v, "blocked"), b_fields(v, [(w("blocked_on"), "blocked_on"), (w("waiting_on"), "waiting_on"), (w("since"), "since")]),
            b_text(v, "needs", w("needs_prefix")), *b_common_tail(v)]


def _incident(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fixed_status(v, "failed"), b_fields(v, [(w("impact"), "impact"), (w("occurred_at"), "occurred_at"), (w("owner"), "owner")]), b_list(v, "steps", "steps"), *b_common_tail(v)]


def _correction(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fields(v, [(w("before"), "before"), (w("after"), "after")], strike=("before",)), b_ref(v, "about"), *b_common_tail(v)]


def _announcement(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_text(v, "body"), *b_common_tail(v)]


def _event(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_fields(v, [(w("when"), "when"), (w("where"), "where"), (w("attendees"), "attendees")]), *b_common_tail(v)]


def _title(hint: str = "Card title (≤120)") -> Slot:
    return text("title", required=True, hint=hint)


_DECISION_OPTION = (
    text("value", required=True, hint="What comes back when it is chosen (≤64, unique among the options)"),
    text("label", required=True, hint="The option's words"),
    text("hint", hint="A small line under it"),
    flag("recommended", hint="true on at most one option"),
)
_DECISION_ACTION = (
    text("value", required=True, hint="What comes back when it is pressed (≤64, unique among the buttons)"),
    text("label", required=True, hint="The button's words"),
    enum("style", cb.ACTION_STYLES, hint="primary (the one to press) | danger"),
    text("confirm", hint="A line asking «are you sure» before it is sent"),
)
_STATE = (enum("state", cb.STATE_WORDS, hint="The state of the whole card"), text("state_text", hint="A line beside the state (≤80)"))
_NOTE = text("state_text", hint="A line beside the state (≤80); the state itself is this form's own meaning")


# the registry — in the order of the catalogue's cards (doc «채팅 카드 목록 v1»); `about` is for the agent that reads the listing (English), the title people see is `chat_presets.title.<name>` in the locale table.
# NOT here yet, on purpose: forms whose card needs a block this vocabulary does not have (answer buttons · choices · an input — story 5062 K2; links · images — the address policy, K5a-2).
PRESETS: dict[str, Preset] = {p.name: p for p in (
    Preset("progress_report", "Today's work item by item — each item has a state, an optional progress and an optional object it points at",
           (_title(), *_STATE, items("items", _PROGRESS_ITEM, limit=cb.MAX_PROGRESS_ITEMS, required=True, hint="Items (≤20)")), _progress_report),
    Preset("status_report", "Where a piece of work stands: target · commit · branch, a checklist of checks and one finding",
           (_title(), *_STATE, text("target"), text("commit"), text("branch"), items("checks", _CHECK_ITEM, limit=cb.MAX_CHECK_ITEMS, hint="Checks (≤20)"), text("finding", hint="One finding worth saying (≤2000)")), _status_report),
    Preset("task_request", "Ask someone to do a piece of work: goal · scope · what «done» means, the evidence and what is only assumed",
           (_title(), text("goal"), text("scope"), text("done_when", hint="What counts as done"), text("evidence", hint="What this rests on"), text("assumption", hint="What is assumed and not measured")), _task_request),
    Preset("done_handoff", "A piece of work is done and handed on: what was done, the result and the limits (the state is «done»)",
           (_title(), _NOTE, text("done_work", hint="What was done"), text("result"), text("limits", hint="What it does not cover (≤2000)")), _done_handoff),
    Preset("story_closed", "A story is closed: the story itself (a reference), a checklist of its acceptance criteria, the limits and the numbers (the state is «done»)",
           (_title(), _NOTE, ref("story", hint="The story: {kind: \"story\", ref}"), items("criteria", _CHECK_ITEM, limit=cb.MAX_CHECK_ITEMS, hint="Acceptance criteria (≤20)"),
            text("limits"), items("stats", _STAT_ITEM, limit=cb.MAX_STAT_ITEMS, hint="Numbers (≤6)")), _story_closed),
    Preset("handoff", "Hand a piece of work over: from · to, what is handed over and a note",
           (_title(), text("from_who", hint="Who hands over (≤200)"), text("to_who", hint="Who takes over (≤200)"), text("content", hint="What is handed over"), text("note")), _handoff),
    Preset("standup", "A standup: one row per person — yesterday · today · blocked",
           (_title(), items("rows", (text("person", required=True), text("yesterday"), text("today"), text("blocker")), limit=cb.MAX_TABLE_ROWS, required=True, hint="People (≤20)")), _standup),
    Preset("decision_request", "Ask a person to decide: the question · a state · the options and/or answer buttons a person presses · the reason · what goes on meanwhile. The answer comes back to you as the pressed option's `value`",
           (text("question", required=True, hint="The question, one line (≤120)"), *_STATE,
            items("options", _DECISION_OPTION, limit=6, hint="The options (2..6) — ONE is chosen by a person pressing it; each {value (what you get back, ≤64, unique), label, hint (a small line), recommended (true for at most one)}"),
            items("actions", _DECISION_ACTION, limit=4, hint="Answer buttons (1..4) — ONE is pressed by a person; each {value (what you get back, unique), label, style (primary | danger), confirm (a «Really?» line shown before it is sent)}"),
            text("reason", hint="The reason (≤2000)"), text("meanwhile", hint="What goes on meanwhile")), _decision_request),
    Preset("decision_made", "A decision that was made: the question and the choice, the reason, the condition and what is out of scope",
           (_title(), text("question"), text("choice"), text("reason"), text("condition"), text("out_of_scope")), _decision_made),
    Preset("pull_request", "One pull request: its stages in order (CI · review · QA · merge · deploy) and the size of the change",
           (_title("e.g. «PR 6108 — agents without a project» (≤120)"), *_STATE, items("steps", _STEP_ITEM, limit=cb.MAX_STEP_ITEMS, required=True, hint="Stages (≤12)"),
            items("stats", _STAT_ITEM, limit=cb.MAX_STAT_ITEMS, hint="Numbers such as changes · files · tests (≤6)")), _pull_request),
    Preset("ci_result", "The result of a CI or test run: a state, the counts, the failing lines and the kind of cause",
           (_title(), *_STATE, items("stats", _STAT_ITEM, limit=cb.MAX_STAT_ITEMS, hint="Counts: passed · failed · skipped (≤6)"), text("log", hint="The failing lines, plain text (≤2000)"), text("log_title"), text("cause_type")), _ci_result),
    Preset("review_result", "The result of a review: a state, the findings by severity and a checklist of what was found",
           (_title(), *_STATE, items("stats", _STAT_ITEM, limit=cb.MAX_STAT_ITEMS, hint="Findings by severity (≤6)"), items("findings", _CHECK_ITEM, limit=cb.MAX_CHECK_ITEMS, hint="What was found (≤20)")), _review_result),
    Preset("deployment", "A deployment: the environment and version, its steps and a state",
           (_title(), *_STATE, text("environment"), text("version"), items("steps", _STEP_ITEM, limit=cb.MAX_STEP_ITEMS, hint="Steps (≤12)")), _deployment),
    Preset("mutation_test", "A mutation test: how many mutants were caught and a row per mutant with its result",
           (_title(), items("stats", _STAT_ITEM, limit=cb.MAX_STAT_ITEMS, hint="e.g. mutants caught 8 / 8 (≤6)"),
            items("rows", (text("mutant", required=True), text("result", required=True)), limit=cb.MAX_TABLE_ROWS, required=True, hint="Mutants (≤20)")), _mutation_test),
    Preset("metrics", "A few numbers with their changes, for a period",
           (_title(), items("stats", _STAT_ITEM, limit=cb.MAX_STAT_ITEMS, required=True, hint="Numbers (≤6)")), _metrics),
    Preset("measurement", "A measurement: what was measured, where, and the numbers",
           (_title(), text("measured", hint="What was measured"), text("environment"), items("stats", _STAT_ITEM, limit=cb.MAX_STAT_ITEMS, required=True, hint="Numbers (≤6)")), _measurement),
    Preset("comparison_table", "A comparison as a table: the columns (≤6) and the rows (≤20) — every row has one cell per column",
           (_title(), strings("columns", limit=cb.MAX_TABLE_COLUMNS, required=True, hint="Column names (≤6, each ≤40)"), grid("rows", limit=cb.MAX_TABLE_ROWS, required=True, hint="Rows of cells (≤20, each cell ≤120)")), _comparison_table),
    Preset("chart", "A chart: bars or a line over labels — every series has one number (0 or more) per label",
           (_title(), enum("kind", cb.CHART_KINDS, required=True), strings("labels", limit=cb.MAX_CHART_LABELS, required=True, hint="Labels (≤12, each ≤20)"),
            items("series", (text("name", required=True), numbers("points", limit=cb.MAX_CHART_LABELS, required=True, hint="One number per label")), limit=cb.MAX_CHART_SERIES, required=True, hint="Series (≤4)")), _chart),
    Preset("blocked", "Work that is blocked: what is blocked, who it waits on, since when and what would unblock it (the state is «blocked»)",
           (_title(), _NOTE, text("blocked_on"), text("waiting_on"), text("since"), text("needs", hint="What would unblock it")), _blocked),
    Preset("incident", "An error or incident: impact · time · owner and its steps — detected · mitigating · recovered (the state is «failed»)",
           (_title(), _NOTE, text("impact"), text("occurred_at"), text("owner"), items("steps", _STEP_ITEM, limit=cb.MAX_STEP_ITEMS, hint="Steps (≤12)")), _incident),
    Preset("correction", "Correct something said before: the wrong value (struck through), the right one and what it is about",
           (_title(), text("before", hint="The wrong value"), text("after", hint="The right value"), ref("about", hint="What it is about: {kind, ref}")), _correction),
    Preset("announcement", "An announcement: a title and its words",
           (_title(), text("body", required=True, hint="The words (≤2000)")), _announcement),
    Preset("event", "An event or meeting: when · where · who (the accept / decline buttons come with K2's blocks)",
           (_title(), text("when"), text("where"), text("attendees")), _event),
)}


def slot_listing(s: Slot) -> dict[str, Any]:
    """one slot as the listing serves it (and as an organisation's saved form stores it)"""
    d: dict[str, Any] = {"name": s.name, "kind": s.kind, "required": s.required}
    if s.lo is not None:
        d["range"] = [s.lo, s.hi]
    if s.limit is not None:
        d["max_entries"] = s.limit
    if s.hint:
        d["hint"] = s.hint
    if s.options:
        d["options"] = list(s.options)
    if s.item:
        d["item"] = [slot_listing(i) for i in s.item]
    return d


def list_presets() -> list[dict[str, Any]]:
    """What the listing (the MCP tool · the route) shows: each preset's name · title (both languages — the product's words, from the locale table) · what it is for · its slots (with required · enum words · list keys · limits)."""
    from app.services.i18n_catalog import t

    one = slot_listing

    return [{"source": "builtin", "name": p.name, "title": {"ko": t(f"chat_presets.title.{p.name}", "ko"), "en": t(f"chat_presets.title.{p.name}", "en")}, "about": p.about, "slots": [one(s) for s in (*p.slots, *COMMON)]} for p in PRESETS.values()]


def validate(name: Any, values: Any) -> None:
    """The preset name and its values only — no blocks built (the request model calls this: an early 422 naming the slot; the SPREAD happens in the send path, where the organisation's language is known)."""
    if isinstance(name, str) and name.startswith("org."):  # story 5064 K4: an organisation's own form is read from the database — its values are checked where it is spread (the send path)
        if values is not None and not isinstance(values, dict):
            raise InvalidPresetError("values must be an object")
        return
    if not isinstance(name, str) or name not in PRESETS:
        raise InvalidPresetError(f"preset {name!r} is not one of {sorted(PRESETS)}")
    check_values(PRESETS[name], values)


# which of a block's slots a refusal is about, when the block was made of more than one: the position of the part in the slots tuple (as the builders order them)
_PART_POSITION: dict[str, dict[str, int]] = {"status": {"text": 1}, "details": {"summary": 1}, "next": {"who": 1}, "code": {"title": 1}}


def _slot_of_refusal(blocks: list[dict[str, Any]], origin: list[tuple[str, ...]], e: "cb.InvalidBlocksError") -> str | None:
    """The slot an `InvalidBlocksError` at block `e.index` is about. A block made of ONE slot: that slot. Of several: a slot whose name the reason starts with (a chart's `labels[0] …`) · the part the reason names (a status block's `text` is the note slot,
    a details block's `summary` the title slot …) · for a `fields` block `fields[j]` is the j-th PRESENT slot · else the first. So `values.<slot>` is the value the agent can fix — never the neighbour."""
    slots = origin[e.index]
    reason = e.reason
    if not slots:  # (an organisation's form: a block of the recipe that holds no placeholder — no value to blame)
        return None
    if len(slots) == 1:
        return slots[0]
    for name in slots:
        if reason.startswith(name):
            return name
    kind = blocks[e.index].get("type")
    if kind == "fields":
        m = re.match(r"fields\[(\d+)\]", reason)
        if m and int(m.group(1)) < len(slots):
            return slots[int(m.group(1))]
    for part, pos in _PART_POSITION.get(str(kind), {}).items():
        if reason.startswith(part) and pos < len(slots):
            return slots[pos]
    return slots[0]


def expand(name: Any, values: Any, locale: str = "ko") -> list[dict[str, Any]]:
    """The preset's blocks, spread from the values — checked like hand-sent blocks (`normalize_blocks`); `InvalidPresetError` naming the slot (or the preset) when it does not fit."""
    return expand_with_origin(name, values, locale)[0]


def expand_with_origin(name: Any, values: Any, locale: str = "ko", org_presets: dict[str, Preset] | None = None) -> tuple[list[dict[str, Any]], list[str]]:
    """`expand` + for each block the NAME OF THE SLOT that made it (the first one) — the send path turns a later refusal at a block position (a ref the sender may not see) into the slot the agent sent (`values.items`), never `blocks[2]`.
    `locale` is the ORGANISATION's language: the words the form itself adds (a field label · a prefix) are written in it, once, at send — like the summary of a card made of blocks."""
    from app.services.i18n_catalog import t

    # `org_presets` (story 5064 K4): the CALLER's organisation's own forms, by the name they are called (`org.<name>`) — read from the database by the send path; a built-in name always wins (an organisation's name starts with `org.`, so none can collide)
    found = PRESETS.get(name) if isinstance(name, str) else None
    if found is None and isinstance(name, str) and org_presets:
        found = org_presets.get(name)
    if found is None:
        raise InvalidPresetError(f"preset {name!r} is not one of {sorted(PRESETS)}")
    preset = found
    clean = check_values(preset, values)
    made = preset.build(clean, lambda key: t(f"chat_presets.{key}", locale))
    blocks = [b for b, _ in made if b is not None]
    origin = [slots for b, slots in made if b is not None]
    if not blocks:
        raise InvalidPresetError("the values leave nothing to draw")
    try:
        return cb.normalize_blocks(blocks), [slots[0] if slots else "" for slots in origin]
    except cb.InvalidBlocksError as e:
        slot = _slot_of_refusal(blocks, origin, e) if e.index is not None and e.index < len(origin) else None
        raise InvalidPresetError(e.reason, slot) from e
