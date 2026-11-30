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
    kind: str  # "text" | "enum" | "list" | "ref" | "int" | "bool"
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
    return ({"type": "fields", "fields": out} if out else None, tuple(s for _, s in pairs))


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


def _progress_report(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    return [b_header(v, "title"), b_status(v), b_list(v, "items", "progress"), *b_common_tail(v)]


def _pull_request(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    stats = [{"label": s["label"], "value": s["value"], **({"unit": s["unit"]} if "unit" in s else {})} for s in v.get("stats", [])]
    return [
        b_header(v, "title"), b_status(v),
        b_list(v, "steps", "steps"),
        ({"type": "stat", "items": stats} if stats else None, ("stats",)),
        *b_common_tail(v),
    ]


def _decision_request(v: dict[str, Any], w: Callable[[str], str]) -> list[Made]:
    # the OPTIONS and the answer buttons are K2's blocks (`choices` · `actions`, story 5062) — they are added at the END of the vocabulary after K2 lands; this form leaves their place empty (no slot for them yet), so nothing
    # built on it has to change when they arrive: the question · the state · the reason · what goes on meanwhile are here already
    return [
        b_header(v, "question"), b_status(v),
        b_text(v, "reason", w("reason_prefix")),
        b_fields(v, [(w("meanwhile"), "meanwhile")]),
        *b_common_tail(v),
    ]


PRESETS: dict[str, Preset] = {p.name: p for p in (
    Preset("progress_report", "Today's work item by item — each item has a state, an optional progress and an optional object it points at",
           (text("title", required=True, hint="Card title (≤120)"), enum("state", cb.STATE_WORDS, hint="The state of the whole card"), text("state_text", hint="A line beside the state (≤80)"),
            items("items", _PROGRESS_ITEM, limit=cb.MAX_PROGRESS_ITEMS, required=True, hint="Items (≤20)")), _progress_report),
    Preset("pull_request", "One pull request: its stages in order (CI · review · QA · merge · deploy) and the size of the change",
           (text("title", required=True, hint="e.g. «PR 6108 — agents without a project» (≤120)"), enum("state", cb.STATE_WORDS), text("state_text"),
            items("steps", (text("label", required=True), enum("state", cb.STEP_STATES, required=True), text("time")), limit=cb.MAX_STEP_ITEMS, required=True, hint="Stages (≤12)"),
            items("stats", (text("label", required=True), text("value", required=True), text("unit")), limit=cb.MAX_STAT_ITEMS, hint="Numbers such as changes · files · tests (≤6)")), _pull_request),
    Preset("decision_request", "Ask a person to decide: the question · a state · the reason · what goes on meanwhile (the options and the answer buttons come with K2's blocks, in this place)",
           (text("question", required=True, hint="The question, one line (≤120)"), enum("state", cb.STATE_WORDS), text("state_text", hint="e.g. «Waiting for Pedro's decision · due today 18:00»"),
            text("reason", hint="The reason (≤2000)"), text("meanwhile", hint="What goes on meanwhile")), _decision_request),
)}


def list_presets() -> list[dict[str, Any]]:
    """What the listing (the MCP tool · the route) shows: each preset's name · title (both languages — the product's words, from the locale table) · what it is for · its slots (with required · enum words · list keys · limits)."""
    from app.services.i18n_catalog import t

    def one(s: Slot) -> dict[str, Any]:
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
            d["item"] = [one(i) for i in s.item]
        return d

    return [{"name": p.name, "title": {"ko": t(f"chat_presets.title.{p.name}", "ko"), "en": t(f"chat_presets.title.{p.name}", "en")}, "about": p.about, "slots": [one(s) for s in (*p.slots, *COMMON)]} for p in PRESETS.values()]


def validate(name: Any, values: Any) -> None:
    """The preset name and its values only — no blocks built (the request model calls this: an early 422 naming the slot; the SPREAD happens in the send path, where the organisation's language is known)."""
    if not isinstance(name, str) or name not in PRESETS:
        raise InvalidPresetError(f"preset {name!r} is not one of {sorted(PRESETS)}")
    check_values(PRESETS[name], values)


def expand(name: Any, values: Any, locale: str = "ko") -> list[dict[str, Any]]:
    """The preset's blocks, spread from the values — checked like hand-sent blocks (`normalize_blocks`); `InvalidPresetError` naming the slot (or the preset) when it does not fit."""
    return expand_with_origin(name, values, locale)[0]


def expand_with_origin(name: Any, values: Any, locale: str = "ko") -> tuple[list[dict[str, Any]], list[str]]:
    """`expand` + for each block the NAME OF THE SLOT that made it (the first one) — the send path turns a later refusal at a block position (a ref the sender may not see) into the slot the agent sent (`values.items`), never `blocks[2]`.
    `locale` is the ORGANISATION's language: the words the form itself adds (a field label · a prefix) are written in it, once, at send — like the summary of a card made of blocks."""
    from app.services.i18n_catalog import t

    if not isinstance(name, str) or name not in PRESETS:
        raise InvalidPresetError(f"preset {name!r} is not one of {sorted(PRESETS)}")
    preset = PRESETS[name]
    clean = check_values(preset, values)
    made = preset.build(clean, lambda key: t(f"chat_presets.{key}", locale))
    blocks = [b for b, _ in made if b is not None]
    origin = [slots for b, slots in made if b is not None]
    if not blocks:
        raise InvalidPresetError("the values leave nothing to draw")
    try:
        return cb.normalize_blocks(blocks), [slots[0] for slots in origin]
    except cb.InvalidBlocksError as e:
        slot = origin[e.index][0] if e.index is not None and e.index < len(origin) else None
        raise InvalidPresetError(e.reason, slot) from e
