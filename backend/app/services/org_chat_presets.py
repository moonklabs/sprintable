"""story 5064 (K4) — the ORGANISATION's own chat forms: saved slots + a recipe of K1 blocks, called by an agent as `preset: "org.<name>"` + `values`.

NOT a new machine: a saved form is turned into the same `Preset` the built-in forms are (`services/chat_presets.py`) — the same `check_values` (a value that does not fit is refused naming `values.<slot>`), the same spread
(`expand_with_origin`), the same K1 `normalize_blocks` at the end, the same re-check of every `ref` against the SENDER's own rights (`assert_refs_visible`, in the send path). What is new is only the part that was code: the
build step — here an interpreter that fills a saved list of blocks with the values.

THE RECIPE: a list of K1 blocks. A string leaf may hold `{{slot}}`:
 - the leaf is EXACTLY `{{slot}}` → the slot's value as it is (any kind: a text, a list of entries, …); `{{slot.kind}}` / `{{slot.ref}}` reach into a `ref` slot's two keys.
 - a longer string (`Reason: {{why}}`) → the slot's value written into the words (a text · word · number · true/false slot only).
A placeholder whose slot has no value MISSING makes the LINE fall out: a block with one is dropped; inside a list (the entries of a `fields` block …) only the entry is dropped (and the block when none is left) — «a blank
leaves no empty line». The common parts every form has (next step · fold · footnote) are added after the recipe, as for a built-in form.

SAVING checks (`check_definition`): the slots are well-formed, every placeholder names a slot, every slot is used, and the recipe — filled with a sample of every slot, then with only the required ones — passes
`normalize_blocks` both times (so it can never be saved in a shape the vocabulary refuses). The same check run later says whether a saved form is BROKEN (the vocabulary moved under it): such a form still sends — as words
(`degraded_blocks`) — and the listing marks it so its admin can mend it. Everything the agent reads here is English; the words people see are the form's own (written by the admin)."""
from __future__ import annotations

import copy
import re
from typing import Any

from app.services import chat_blocks as cb
from app.services.chat_presets import COMMON, InvalidPresetError, Made, Preset, Slot, b_common_tail, check_values, slot_listing

ORG_PREFIX = "org."
NAME_RE = re.compile(r"[a-z][a-z0-9_]{1,39}")
SLOT_NAME_RE = re.compile(r"[a-z][a-z0-9_]{0,31}")
PLACEHOLDER = re.compile(r"\{\{\s*([a-z][a-z0-9_]*)(?:\.([a-z]+))?\s*\}\}")
SLOT_KINDS = ("text", "enum", "list", "ref", "int", "bool", "strings", "grid", "numbers")
ITEM_KINDS = ("text", "enum", "int", "bool", "ref")  # (the keys of one entry of a list slot: no list inside a list)
SCALAR_KINDS = ("text", "enum", "int", "bool")  # (what may be written INTO words)
LIST_KINDS = ("list", "strings", "grid", "numbers")

MAX_PRESETS_PER_ORG = 30
MAX_SLOTS = 20
MAX_ITEM_KEYS = 8
MAX_ENUM_OPTIONS = 20
MAX_OPTION_LEN = 40
MAX_HINT = 200
MAX_TITLE = 40
MAX_ABOUT = 300
MAX_ENTRIES = 30
MAX_TEMPLATE_BYTES = 16 * 1024
MAX_DEPTH = 8  # (how deep a recipe may nest: a K1 block is at most a few levels — a block · its list · an entry · an object inside it)
MAX_RANGE = 1_000_000
_COMMON_NAMES = frozenset(s.name for s in COMMON)
_SAMPLE_UUID = "00000000-0000-4000-8000-000000000001"


class InvalidOrgPresetError(ValueError):
    """a saved form that does not fit (422): `field` names where — `slots[2].kind` · `blocks[1]` · `name`"""

    def __init__(self, reason: str, field: str | None = None) -> None:
        self.reason = reason
        self.field = field
        super().__init__(reason if field is None else f"{field}: {reason}")


def full_name(name: str) -> str:
    return f"{ORG_PREFIX}{name}"


def short_name(called: Any) -> str | None:
    """`org.release_note` → `release_note`; anything that is not an organisation form's name → None"""
    if isinstance(called, str) and called.startswith(ORG_PREFIX) and NAME_RE.fullmatch(called[len(ORG_PREFIX):]):
        return called[len(ORG_PREFIX):]
    return None


# ── the slots as JSON (the shape the listing serves is the shape that is stored) ──────────────────────────────────────────────────────────
def slot_from_json(raw: Any, path: str, *, in_item: bool = False) -> Slot:
    if not isinstance(raw, dict):
        raise InvalidOrgPresetError("must be an object", path)
    allowed = {"name", "kind", "required", "hint", "options", "range", "max_entries", "item"}
    stray = sorted(set(raw) - allowed)
    if stray:
        raise InvalidOrgPresetError(f"has no key {stray} (keys: {sorted(allowed)})", path)
    name = raw.get("name")
    if not isinstance(name, str) or not SLOT_NAME_RE.fullmatch(name):
        raise InvalidOrgPresetError("name must be a lowercase word (a-z, 0-9, _) of at most 32 characters", f"{path}.name")
    if not in_item and name in _COMMON_NAMES:
        raise InvalidOrgPresetError(f"{name!r} is a part every form already has — pick another name", f"{path}.name")
    kind = raw.get("kind")
    if kind not in (ITEM_KINDS if in_item else SLOT_KINDS):
        raise InvalidOrgPresetError(f"kind must be one of {list(ITEM_KINDS if in_item else SLOT_KINDS)}", f"{path}.kind")
    required = raw.get("required", False)
    if not isinstance(required, bool):
        raise InvalidOrgPresetError("must be true or false", f"{path}.required")
    hint = raw.get("hint", "")
    if not isinstance(hint, str) or len(hint) > MAX_HINT:
        raise InvalidOrgPresetError(f"hint must be a string of at most {MAX_HINT} characters", f"{path}.hint")
    options: tuple[str, ...] = ()
    lo = hi = limit = None
    item: tuple[Slot, ...] = ()
    if kind == "enum":
        opts = raw.get("options")
        if not isinstance(opts, list) or not 1 <= len(opts) <= MAX_ENUM_OPTIONS or any(not isinstance(o, str) or not 1 <= len(o) <= MAX_OPTION_LEN for o in opts) or len(set(opts)) != len(opts):
            raise InvalidOrgPresetError(f"options must be 1..{MAX_ENUM_OPTIONS} different words of at most {MAX_OPTION_LEN} characters", f"{path}.options")
        options = tuple(opts)
    elif "options" in raw:
        raise InvalidOrgPresetError("only a word slot (enum) has options", f"{path}.options")
    if kind == "int":
        rng = raw.get("range")
        if not isinstance(rng, list) or len(rng) != 2 or any(isinstance(x, bool) or not isinstance(x, int) for x in rng) or not 0 <= rng[0] <= rng[1] <= MAX_RANGE:
            raise InvalidOrgPresetError(f"range must be [low, high] whole numbers, 0 <= low <= high <= {MAX_RANGE}", f"{path}.range")
        lo, hi = rng
    elif "range" in raw:
        raise InvalidOrgPresetError("only a number slot (int) has a range", f"{path}.range")
    if kind in LIST_KINDS:
        me = raw.get("max_entries")
        if isinstance(me, bool) or not isinstance(me, int) or not 1 <= me <= MAX_ENTRIES:
            raise InvalidOrgPresetError(f"max_entries must be a whole number 1..{MAX_ENTRIES}", f"{path}.max_entries")
        limit = me
    elif "max_entries" in raw:
        raise InvalidOrgPresetError("only a list slot has max_entries", f"{path}.max_entries")
    if kind == "list":
        its = raw.get("item")
        if not isinstance(its, list) or not 1 <= len(its) <= MAX_ITEM_KEYS:
            raise InvalidOrgPresetError(f"item must list 1..{MAX_ITEM_KEYS} keys", f"{path}.item")
        item = tuple(slot_from_json(s, f"{path}.item[{j}]", in_item=True) for j, s in enumerate(its))
        if len({s.name for s in item}) != len(item):
            raise InvalidOrgPresetError("a key is used twice", f"{path}.item")
    elif "item" in raw:
        raise InvalidOrgPresetError("only a list slot has item keys", f"{path}.item")
    return Slot(name, kind, required, hint, options=options, item=item, lo=lo, hi=hi, limit=limit)


def slots_from_json(raw: Any) -> tuple[Slot, ...]:
    if not isinstance(raw, list) or len(raw) > MAX_SLOTS:
        raise InvalidOrgPresetError(f"slots must be a list of at most {MAX_SLOTS} slots", "slots")
    slots = tuple(slot_from_json(s, f"slots[{i}]") for i, s in enumerate(raw))
    if len({s.name for s in slots}) != len(slots):
        raise InvalidOrgPresetError("a slot name is used twice", "slots")
    return slots


def slots_to_json(slots: tuple[Slot, ...]) -> list[dict[str, Any]]:
    return [slot_listing(s) for s in slots]


# ── the recipe: placeholders ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
class _Missing:
    """a placeholder whose slot has no value"""


MISSING = _Missing()


def placeholders(node: Any) -> list[tuple[str, str | None, bool]]:
    """every `{{slot}}` / `{{slot.key}}` in the recipe node, in the order they stand: (slot, key, whole_leaf)"""
    out: list[tuple[str, str | None, bool]] = []
    if isinstance(node, str):
        whole = PLACEHOLDER.fullmatch(node.strip()) is not None
        for m in PLACEHOLDER.finditer(node):
            out.append((m.group(1), m.group(2), whole))
    elif isinstance(node, list):
        for x in node:
            out.extend(placeholders(x))
    elif isinstance(node, dict):
        for x in node.values():
            out.extend(placeholders(x))
    return out


def _word(value: Any) -> str:
    return ("true" if value else "false") if isinstance(value, bool) else str(value)


def _fill(node: Any, v: dict[str, Any]) -> Any:
    """the node with its placeholders filled by the values — or `MISSING` when one has no value (the line falls out): a block with one is dropped; an entry of a list is dropped (the list when none is left)"""
    if isinstance(node, str):
        whole = PLACEHOLDER.fullmatch(node.strip())
        if whole:
            slot, key = whole.group(1), whole.group(2)
            if slot not in v:
                return MISSING
            val = v[slot]
            if key is not None:
                val = val.get(key) if isinstance(val, dict) else None
                return MISSING if val is None else val
            return copy.deepcopy(val)
        missing = False

        def sub(m: re.Match[str]) -> str:
            nonlocal missing
            if m.group(1) not in v:
                missing = True
                return ""
            return _word(v[m.group(1)])

        written = PLACEHOLDER.sub(sub, node)
        return MISSING if missing else written
    if isinstance(node, list):
        out = []
        for el in node:
            filled = _fill(el, v)
            if filled is MISSING:
                if isinstance(el, dict):  # (an entry that cannot be made falls out alone)
                    continue
                return MISSING  # (a plain list — chart labels — keeps its alignment or is not drawn)
            out.append(filled)
        return out if out else (MISSING if node else out)
    if isinstance(node, dict):
        out_d = {}
        for k, el in node.items():
            filled = _fill(el, v)
            if filled is MISSING:
                return MISSING
            out_d[k] = filled
        return out_d
    return node


def build_blocks(template: list[dict[str, Any]], v: dict[str, Any]) -> list[Made]:
    """the recipe filled with the values: each block (or None when its line falls out) with the slots that made it — what a refusal at that block is told by"""
    out: list[Made] = []
    for block in template:
        filled = _fill(block, v)
        names = tuple(dict.fromkeys(p[0] for p in placeholders(block)))
        out.append((None if filled is MISSING else filled, names))
    return out


# ── a saved form AS a Preset ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
def to_preset(name: str, about: str, slots: tuple[Slot, ...], template: list[dict[str, Any]]) -> Preset:
    def build(v: dict[str, Any], w: Any) -> list[Made]:
        return [*build_blocks(template, v), *b_common_tail(v)]

    return Preset(full_name(name), about, slots, build)


# ── saving: the checks ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
def _sample(slot: Slot) -> Any:
    if slot.kind == "text":
        return "Sample"
    if slot.kind == "enum":
        return slot.options[0]
    if slot.kind == "int":
        return slot.lo if slot.lo is not None else 0
    if slot.kind == "bool":
        return True
    if slot.kind == "ref":
        return {"kind": "story", "ref": _SAMPLE_UUID}
    if slot.kind == "strings":
        return ["Sample"]
    if slot.kind == "grid":
        return [["Sample"]]
    if slot.kind == "numbers":
        return [1]
    return [{s.name: _sample(s) for s in slot.item}]  # (list: one entry with every key)


def sample_values(slots: tuple[Slot, ...], *, only_required: bool, template: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """one sample per slot — with the recipe given, a list-like slot that a block takes WHOLE is sized to fit THAT block (`_fit_to_blocks`): without it a table with typed column heads and its rows from a `grid` slot could never be saved
    (the one-cell sample `[["Sample"]]` is not as wide as the heads — «rows[0] must be a list of exactly 3 cells»)"""
    values = {s.name: _sample(s) for s in slots if s.required or not only_required}
    return _fit_to_blocks(slots, template, values) if template else values


_WHOLE = re.compile(r"^\{\{\s*([a-z][a-z0-9_]*)\s*\}\}$")


def _whole_slot(slots_by_name: dict[str, Slot], leaf: Any, kind: str) -> Slot | None:
    """the slot a block value names WHOLE (`"{{name}}"`) when it is a slot of `kind`, else None"""
    m = _WHOLE.match(leaf) if isinstance(leaf, str) else None
    s = slots_by_name.get(m.group(1)) if m else None
    return s if s is not None and s.kind == kind else None


def _fit_to_blocks(slots: tuple[Slot, ...], template: list[dict[str, Any]], values: dict[str, Any]) -> dict[str, Any]:
    """the sample of a list-like slot that a block takes WHOLE must fit that block — and the samples that are paired in a block must fit EACH OTHER:
    1. a table with TYPED column heads whose rows are a whole `grid` slot: every sample row is as wide as the heads · a chart with TYPED labels whose series points are a whole `numbers` slot: one sample number per label;
    2. column heads / labels that are THEMSELVES a slot (`strings`): as many sample words as the grid row / points list they are paired with (so a template that uses the same `numbers` slot in a chart with typed labels AND in a chart with labels
       from a slot saves — the agent who sends three labels and three numbers fits both). Unpaired ones stay one sample wide (the one-cell grid and the one-number list already fit).
    A sample the SLOT'S OWN limit forbids (12 labels with `max_entries` 5) stays as it is: the save check then names that slot."""
    by_name = {s.name: s for s in slots}
    blocks = [b for b in template if isinstance(b, dict)]
    size: dict[str, int] = {}  # a `grid` / `numbers` slot -> how many cells / numbers its sample needs
    for b in blocks:
        if b.get("type") == "table" and isinstance(b.get("columns"), list) and b["columns"]:
            g = _whole_slot(by_name, b.get("rows"), "grid")
            if g is not None:
                size.setdefault(g.name, len(b["columns"]))  # (the FIRST block that sizes a slot wins: two blocks that need different sizes cannot both be met by any value — the later one is the one the save check names)
        if b.get("type") == "chart" and isinstance(b.get("labels"), list) and b["labels"] and isinstance(b.get("series"), list):
            for sr in b["series"]:
                n = _whole_slot(by_name, sr.get("points") if isinstance(sr, dict) else None, "numbers")
                if n is not None:
                    size.setdefault(n.name, len(b["labels"]))
    words: dict[str, int] = {}  # a `strings` slot used as heads / labels -> how many sample words it needs
    for b in blocks:
        if b.get("type") == "table":
            c, g = _whole_slot(by_name, b.get("columns"), "strings"), _whole_slot(by_name, b.get("rows"), "grid")
            if c is not None and g is not None and g.name in size:
                words[c.name] = size[g.name]
        if b.get("type") == "chart" and isinstance(b.get("series"), list):
            lab = _whole_slot(by_name, b.get("labels"), "strings")
            for sr in b["series"]:
                n = _whole_slot(by_name, sr.get("points") if isinstance(sr, dict) else None, "numbers")
                if lab is not None and n is not None and n.name in size:
                    words[lab.name] = size[n.name]
    out = dict(values)
    for name, n in size.items():
        if name in out:
            out[name] = [["Sample"] * n] if by_name[name].kind == "grid" else list(range(1, n + 1))
    for name, n in words.items():
        if name in out:
            out[name] = ["Sample"] * n
    return out


def too_deep(node: Any, limit: int = MAX_DEPTH) -> bool:
    """is the JSON `node` nested more than `limit` levels? Walked with a stack, never by recursion — a deeply nested body is refused here, before anything recursive (`json.dumps` · `placeholders` · `_fill`) touches it"""
    stack: list[tuple[Any, int]] = [(node, 1)]
    while stack:
        cur, depth = stack.pop()
        if isinstance(cur, dict):
            children = list(cur.values())
        elif isinstance(cur, list):
            children = cur
        else:
            continue
        if depth > limit:
            return True
        stack.extend((c, depth + 1) for c in children)
    return False


def check_template_shape(slots: tuple[Slot, ...], blocks: Any) -> list[dict[str, Any]]:
    import json

    if not isinstance(blocks, list) or not 1 <= len(blocks) <= cb.MAX_BLOCKS:
        raise InvalidOrgPresetError(f"blocks must be a list of 1..{cb.MAX_BLOCKS} blocks", "blocks")
    if too_deep(blocks):
        raise InvalidOrgPresetError(f"is nested more than {MAX_DEPTH} levels deep", "blocks")
    try:
        size = len(json.dumps(blocks, ensure_ascii=False))
    except (TypeError, ValueError) as e:
        raise InvalidOrgPresetError("must be plain JSON", "blocks") from e
    if size > MAX_TEMPLATE_BYTES:
        raise InvalidOrgPresetError(f"is larger than {MAX_TEMPLATE_BYTES} bytes", "blocks")
    by_name = {s.name: s for s in slots}
    used: set[str] = set()
    for i, b in enumerate(blocks):
        if not isinstance(b, dict) or b.get("type") not in cb.BLOCK_TYPES:
            raise InvalidOrgPresetError(f"type must be one of {list(cb.BLOCK_TYPES)}", f"blocks[{i}]")
        for slot, key, whole in placeholders(b):
            s = by_name.get(slot)
            if s is None:
                raise InvalidOrgPresetError(f"{{{{{slot}}}}} names no slot (slots: {sorted(by_name)})", f"blocks[{i}]")
            used.add(slot)
            if key is not None and (s.kind != "ref" or key not in ("kind", "ref")):
                raise InvalidOrgPresetError(f"only an object slot (ref) has `.kind` / `.ref` — not {slot!r}", f"blocks[{i}]")
            if key is None and not whole and s.kind not in SCALAR_KINDS:
                raise InvalidOrgPresetError(f"a {s.kind} slot cannot be written into words — give the whole {{{{{slot}}}}} as the value", f"blocks[{i}]")
    for s in slots:
        if s.name not in used:
            raise InvalidOrgPresetError("is not used by any block", f"slots.{s.name}")
    return blocks


def check_definition(slots: tuple[Slot, ...], blocks: Any) -> list[dict[str, Any]]:
    """the whole save check: the shape, then the recipe spread twice (every slot filled · only the required ones) — both must pass the K1 vocabulary. Returns the recipe."""
    template = check_template_shape(slots, blocks)
    preset = to_preset("check", "", slots, template)
    for only_required in (False, True):
        label = "with only the required slots filled" if only_required else "with every slot filled"
        try:
            clean = check_values(preset, sample_values(slots, only_required=only_required, template=template))
        except InvalidPresetError as e:
            raise InvalidOrgPresetError(f"a sample value does not fit its slot ({e})", f"slots.{e.slot}" if e.slot else "slots") from e
        made = build_blocks(template, clean)
        kept = [(i, b) for i, (b, _slots) in enumerate(made) if b is not None]
        if not kept:
            raise InvalidOrgPresetError(f"nothing is left to draw {label} — make a slot required or add a block without a placeholder", "blocks")
        try:
            cb.normalize_blocks([b for _i, b in kept])
        except cb.InvalidBlocksError as e:
            where = kept[e.index][0] if e.index is not None and e.index < len(kept) else None
            raise InvalidOrgPresetError(f"{e.reason} ({label})", f"blocks[{where}]" if where is not None else "blocks") from e
    return template


def broken_reason(slots_json: Any, blocks: Any) -> str | None:
    """why a SAVED form no longer spreads (the vocabulary moved under it, or the row is not what it was) — None when it is sound"""
    try:
        check_definition(slots_from_json(slots_json), blocks)
    except InvalidOrgPresetError as e:
        return str(e)
    except Exception as e:  # noqa: BLE001 — a saved row of any shape is judged, never allowed to raise out of a listing
        return f"cannot be read ({type(e).__name__})"
    return None


# ── a form that can no longer be spread is still SENT — as words ─────────────────────────────────────────────────────────────────────────
def degraded_blocks(title: str, slots: tuple[Slot, ...], values: dict[str, Any]) -> list[dict[str, Any]]:
    """«<title>» and one line per value: the card of a broken form, made only of a header and a text block (always inside the vocabulary)"""
    lines: list[str] = []
    for s in slots:
        if s.name in values:
            v = values[s.name]
            lines.append(f"{s.name}: {_word(v) if isinstance(v, (str, int, bool)) else _compact(v)}")
    head = (title or "Form")[: cb.MAX_HEADER]
    blocks: list[dict[str, Any]] = [{"type": "header", "text": head}]
    if lines:
        blocks.append({"type": "text", "text": "\n".join(lines)[:1500]})
    return blocks


def degraded_form_blocks(row: Any, values: Any) -> list[dict[str, Any]]:
    """a SAVED form that no longer spreads, sent as words: the values are still checked against the slots (a value that does not fit is refused, as always) — `InvalidPresetError` when they do not. A row whose slots cannot
    even be read is shown by the raw values."""
    try:
        slots = slots_from_json(row.slots)
    except InvalidOrgPresetError:
        slots = ()
    if slots:
        values = check_values(to_preset(row.name, row.about or "", slots, []), values)
    elif not isinstance(values, dict):
        values = {}
    shown = tuple(Slot(k, "text") for k in values) if not slots else slots
    return degraded_blocks(row.title, shown, values)


def _compact(v: Any) -> str:
    import json

    return json.dumps(v, ensure_ascii=False)[:300]


# ── the database ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def get_form(db: Any, *, org_id: Any, called: str) -> Any | None:
    """THIS organisation's form by the name it is called (`org.<name>`) — another organisation's is not found, whatever its name"""
    from sqlalchemy import select

    from app.models.org_chat_preset import OrgChatPreset

    name = short_name(called)
    if name is None:
        return None
    return (await db.execute(select(OrgChatPreset).where(OrgChatPreset.org_id == org_id, OrgChatPreset.name == name))).scalar_one_or_none()


async def list_forms(db: Any, *, org_id: Any) -> list[Any]:
    from sqlalchemy import select

    from app.models.org_chat_preset import OrgChatPreset

    return list((await db.execute(select(OrgChatPreset).where(OrgChatPreset.org_id == org_id).order_by(OrgChatPreset.name))).scalars().all())


def row_to_preset(row: Any) -> Preset:
    """a saved row as the `Preset` the spread machine takes — `InvalidPresetError` when the row's slots cannot be read (the caller treats an unreadable form as broken)"""
    try:
        slots = slots_from_json(row.slots)
    except InvalidOrgPresetError as e:
        raise InvalidPresetError(f"the organisation's form {full_name(row.name)!r} cannot be read: {e}") from e
    return to_preset(row.name, row.about or "", slots, row.blocks)


def listing(row: Any) -> dict[str, Any]:
    """one saved form as the listing serves it: the built-in shape + `source: org` + `broken` (and why) so the admin can mend it"""
    reason = broken_reason(row.slots, row.blocks)
    out: dict[str, Any] = {
        "name": full_name(row.name), "title": {"ko": row.title, "en": row.title}, "about": row.about or "", "slots": row.slots, "source": "org",
        "broken": reason is not None, "blocks": row.blocks, "version": row.version,
    }
    # when it was last saved and by whom (a member id): the builder's list shows «마지막 수정» — the row has both, the listing only did not say them
    updated_at = getattr(row, "updated_at", None)
    if updated_at is not None:
        out["updated_at"] = updated_at.isoformat()
    updated_by = getattr(row, "updated_by", None)
    if updated_by is not None:
        out["updated_by"] = str(updated_by)
    if reason is not None:
        out["broken_reason"] = reason
    return out
