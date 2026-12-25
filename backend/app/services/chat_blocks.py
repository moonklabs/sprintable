"""story 5061 (K1) + 5066 (K5) — the chat BLOCK vocabulary (v1 + the v2 blocks of K5): an agent sends a LIST of blocks in one message and the room draws a design-system card out of them. The list is CLOSED and says only MEANING (a status · a primary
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
import re
import uuid
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

BLOCK_TYPES: tuple[str, ...] = ("header", "text", "fields", "divider", "context", "ref", "progress", "table",
                                "status", "stat", "steps", "checklist", "code", "details", "next", "chart", "choices", "actions", "form")
ANSWER_BLOCK_TYPES: tuple[str, ...] = ("choices", "actions", "form")  # (story 5062 K2: the blocks a PERSON answers by pressing · story 5242: `form` is answered by SENDING its fields once)
PRESS_BLOCK_TYPES: tuple[str, ...] = ("choices", "actions")  # (one `value` comes back) — a `form` brings `values` instead
ACTION_STYLES: tuple[str, ...] = ("primary", "danger")
PROGRESS_STATUSES: tuple[str, ...] = ("pending", "active", "done", "blocked")
# story 5066 (K5) — the words of the v2 blocks (meaning only; colour · icon · look are the design system's). `image` and `links` are not here yet: what an address in a block may be is the PO's call (K5 note).
STATE_WORDS: tuple[str, ...] = ("working", "waiting", "done", "blocked", "failed")
STEP_STATES: tuple[str, ...] = ("done", "active", "pending", "failed")
CHECK_STATES: tuple[str, ...] = ("pass", "fail", "wait")
DELTA_DIRS: tuple[str, ...] = ("up", "down", "flat")
CHART_KINDS: tuple[str, ...] = ("bar", "line")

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
MAX_STATUS_TEXT = 80
MAX_STAT_ITEMS = 6
MAX_STAT_LABEL = 40
MAX_STAT_VALUE = 24
MAX_STAT_UNIT = 12
MAX_DELTA_TEXT = 40
MAX_STEP_ITEMS = 12
MAX_STEP_LABEL = 80
MAX_STEP_TIME = 24
MAX_CHECK_ITEMS = 20
MAX_CHECK_LABEL = 120
MAX_CHECK_NOTE = 160
MAX_CODE = 2000
MAX_CODE_TITLE = 40
MAX_DETAILS_SUMMARY = 80
MAX_NEXT_TEXT = 160
MAX_NEXT_WHO = 40
MAX_CHART_LABELS = 12
MAX_CHART_LABEL = 20
MAX_CHART_SERIES = 4
MAX_SERIES_NAME = 24
MAX_CHOICE_QUESTION = 200
MAX_CHOICE_CONTEXT = 300
MIN_CHOICE_OPTIONS = 2
MAX_CHOICE_OPTIONS = 6
MAX_ANSWER_VALUE = 64
MAX_ANSWER_LABEL = 80
MAX_ANSWER_HINT = 120
MAX_ACTIONS = 4
MAX_ACTION_LABEL = 40
MAX_ACTION_CONFIRM = 120
MAX_SUMMARY = 500  # (the words that stand for the blocks in `content`)
# story 5242 — the `form` block: 1..10 input fields in one card, sent back ONCE as `values` ({field id: value}).
FORM_FIELD_KINDS: tuple[str, ...] = ("text", "date", "check", "multi", "slider")
DATE_MODES: tuple[str, ...] = ("date", "datetime")
MAX_FORM_FIELDS = 10
MAX_FORM_TITLE = 80
MAX_FORM_SUBMIT = 40
MAX_FORM_LABEL = 80
MAX_FORM_HINT = 120
MAX_FIELD_ID = 32
MAX_TEXT_LENGTH = 2000      # (one text field's own cap)
DEFAULT_TEXT_LENGTH = 500
MAX_TEXT_TOTAL = 2000       # (the sum of the text fields' caps: what a form can carry in words)
MIN_MULTI_OPTIONS = 2
MAX_MULTI_OPTIONS = 10
MAX_MULTI_VALUE = 32
MAX_SLIDER_STEPS = 1000
MAX_SLIDER_ABS = 1_000_000_000
MAX_DATE_TEXT = 40
_FIELD_ID_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# (a moment ALWAYS carries its offset: «Z» or ±HH:MM — a clock time without one is read differently by whoever reads it)
_DATETIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$")


class InvalidBlocksError(ValueError):
    """The list does not fit the vocabulary. `index` is the block (None for the list as a whole); the message is the reason, in English — it is for the agent that sent it (a developer-facing tool answer), never shown to a person."""

    def __init__(self, index: int | None, reason: str, field: int | None = None) -> None:
        self.index = index
        self.reason = reason
        self.field = field  # (story 5242: the input field of a `form` block that does not fit — «blocks[i].fields[j]: reason»)
        if index is None:
            super().__init__(reason)
        elif field is None:
            super().__init__(f"blocks[{index}]: {reason}")
        else:
            super().__init__(f"blocks[{index}].fields[{field}]: {reason}")


def _text(v: Any, limit: int, what: str, *, index: int, required: bool = True) -> str | None:
    if v is None and not required:
        return None
    if not isinstance(v, str) or not v.strip():
        raise InvalidBlocksError(index, f"{what} must be a non-empty string")
    if len(v) > limit:
        raise InvalidBlocksError(index, f"{what} is longer than {limit} characters")
    return v


def _word(v: Any, allowed: tuple[str, ...], what: str, *, index: int) -> str:
    if v not in allowed:
        raise InvalidBlocksError(index, f"{what} must be one of {list(allowed)}")
    return v  # type: ignore[return-value]


def _items(raw: Any, limit: int, what: str, *, index: int) -> list[dict]:
    if not isinstance(raw, list) or not raw:
        raise InvalidBlocksError(index, f"{what} must be a non-empty list")
    if len(raw) > limit:
        raise InvalidBlocksError(index, f"{what} has more than {limit} entries")
    for j, it in enumerate(raw):
        if not isinstance(it, dict):
            raise InvalidBlocksError(index, f"{what}[{j}] must be an object")
    return raw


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


def _answer_value(v: Any, *, index: int, what: str) -> str:
    """the machine value of a button (what the agent receives back): a short non-empty string without spaces at its ends."""
    if not isinstance(v, str) or not v.strip() or v != v.strip():
        raise InvalidBlocksError(index, f"{what} must be a non-empty string without spaces at its ends")
    if len(v) > MAX_ANSWER_VALUE:
        raise InvalidBlocksError(index, f"{what} is longer than {MAX_ANSWER_VALUE} characters")
    return v


def _normalize_answer_block(i: int, t: str, raw: dict[str, Any]) -> dict[str, Any]:
    """story 5062 (K2) — `choices` (a question + 2..6 options, ONE is chosen) and `actions` (1..4 buttons, ONE is pressed). Both are answered by a PERSON pressing: the value that comes back is one of the stored
    `value`s (the server checks it against the stored block, never against what the screen sends)."""
    if t == "choices":
        options = raw.get("options")
        if not isinstance(options, list) or not MIN_CHOICE_OPTIONS <= len(options) <= MAX_CHOICE_OPTIONS:
            raise InvalidBlocksError(i, f"options must be a list of {MIN_CHOICE_OPTIONS}..{MAX_CHOICE_OPTIONS} entries")
        out_opts: list[dict[str, Any]] = []
        seen: set[str] = set()
        for j, o in enumerate(options):
            if not isinstance(o, dict):
                raise InvalidBlocksError(i, f"options[{j}] must be {{value, label}}")
            value = _answer_value(o.get("value"), index=i, what=f"options[{j}].value")
            if value in seen:
                raise InvalidBlocksError(i, f"options[{j}].value {value!r} is used twice")
            seen.add(value)
            opt: dict[str, Any] = {"value": value, "label": _text(o.get("label"), MAX_ANSWER_LABEL, f"options[{j}].label", index=i)}
            hint = _text(o.get("hint"), MAX_ANSWER_HINT, f"options[{j}].hint", index=i, required=False)
            if hint is not None:
                opt["hint"] = hint
            if o.get("recommended") is not None:
                if not isinstance(o["recommended"], bool):
                    raise InvalidBlocksError(i, f"options[{j}].recommended must be true or false")
                if o["recommended"]:
                    opt["recommended"] = True
            out_opts.append(opt)
        if sum(1 for o in out_opts if o.get("recommended")) > 1:
            raise InvalidBlocksError(i, "at most one option may be recommended")
        out_c: dict[str, Any] = {"type": t, "question": _text(raw.get("question"), MAX_CHOICE_QUESTION, "question", index=i), "options": out_opts}
        context = _text(raw.get("context"), MAX_CHOICE_CONTEXT, "context", index=i, required=False)
        if context is not None:
            out_c["context"] = context
        return out_c
    actions = raw.get("actions")
    if not isinstance(actions, list) or not 1 <= len(actions) <= MAX_ACTIONS:
        raise InvalidBlocksError(i, f"actions must be a list of 1..{MAX_ACTIONS} entries")
    out_a: list[dict[str, Any]] = []
    seen_a: set[str] = set()
    for j, a in enumerate(actions):
        if not isinstance(a, dict):
            raise InvalidBlocksError(i, f"actions[{j}] must be {{value, label}}")
        value = _answer_value(a.get("value"), index=i, what=f"actions[{j}].value")
        if value in seen_a:
            raise InvalidBlocksError(i, f"actions[{j}].value {value!r} is used twice")
        seen_a.add(value)
        act: dict[str, Any] = {"value": value, "label": _text(a.get("label"), MAX_ACTION_LABEL, f"actions[{j}].label", index=i)}
        style = a.get("style")
        if style is not None:
            if style not in ACTION_STYLES:
                raise InvalidBlocksError(i, f"actions[{j}].style must be one of {list(ACTION_STYLES)}")
            act["style"] = style
        confirm = _text(a.get("confirm"), MAX_ACTION_CONFIRM, f"actions[{j}].confirm", index=i, required=False)
        if confirm is not None:
            act["confirm"] = confirm
        out_a.append(act)
    if sum(1 for a in out_a if a.get("style") == "primary") > 1:
        raise InvalidBlocksError(i, "at most one action may be primary")
    return {"type": t, "actions": out_a}


def _form_number(v: Any, what: str, *, i: int, j: int) -> Decimal:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise InvalidBlocksError(i, f"{what} must be a number", j)
    try:
        d = Decimal(str(v))
    except InvalidOperation:
        raise InvalidBlocksError(i, f"{what} must be a number", j) from None
    if not d.is_finite() or abs(d) > MAX_SLIDER_ABS:
        raise InvalidBlocksError(i, f"{what} must be a finite number within ±{MAX_SLIDER_ABS}", j)
    return d


def _number_out(d: Decimal) -> int | float:
    return int(d) if d == d.to_integral_value() else float(d)


def parse_form_moment(v: Any, mode: str) -> date | datetime | None:
    """a stored / sent `date` (YYYY-MM-DD) or `datetime` (ISO 8601 WITH its offset) text → the value, or None when it does not fit."""
    if not isinstance(v, str) or len(v) > MAX_DATE_TEXT:
        return None
    try:
        if mode == "date":
            return date.fromisoformat(v) if _DATE_RE.match(v) else None
        if not _DATETIME_RE.match(v):
            return None
        d = datetime.fromisoformat(v)
        return d if d.tzinfo is not None else None
    except ValueError:
        return None


def _form_field(i: int, j: int, f: Any, seen: set[str]) -> dict[str, Any]:
    if not isinstance(f, dict):
        raise InvalidBlocksError(i, "a field must be an object", j)

    def bad(reason: str) -> InvalidBlocksError:
        return InvalidBlocksError(i, reason, j)

    fid = f.get("id")
    if not isinstance(fid, str) or not _FIELD_ID_RE.match(fid):
        raise bad(f"id must be lowercase letters, digits or _ (starting with a letter, at most {MAX_FIELD_ID} characters)")
    if fid in seen:
        raise bad(f"id {fid!r} is used twice")
    seen.add(fid)
    kind = f.get("kind")
    if kind not in FORM_FIELD_KINDS:
        raise bad(f"kind must be one of {list(FORM_FIELD_KINDS)}")
    out: dict[str, Any] = {"id": fid, "kind": kind}
    try:
        out["label"] = _text(f.get("label"), MAX_FORM_LABEL, "label", index=i)
        hint = _text(f.get("hint"), MAX_FORM_HINT, "hint", index=i, required=False)
    except InvalidBlocksError as e:
        raise bad(e.reason) from None
    if hint is not None:
        out["hint"] = hint
    required = f.get("required")
    if required is not None and not isinstance(required, bool):
        raise bad("required must be true or false")
    if required:
        out["required"] = True
    if kind == "text":
        n = f.get("max_length", DEFAULT_TEXT_LENGTH)
        if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= MAX_TEXT_LENGTH:
            raise bad(f"max_length must be a whole number 1..{MAX_TEXT_LENGTH}")
        out["max_length"] = n
        ml = f.get("multiline")
        if ml is not None and not isinstance(ml, bool):
            raise bad("multiline must be true or false")
        if ml:
            out["multiline"] = True
    elif kind == "date":
        mode = f.get("mode", "date")
        if mode not in DATE_MODES:
            raise bad(f"mode must be one of {list(DATE_MODES)}")
        out["mode"] = mode
        for bound in ("min", "max"):
            if f.get(bound) is not None:
                if parse_form_moment(f[bound], mode) is None:
                    raise bad(f"{bound} must be {'YYYY-MM-DD' if mode == 'date' else 'an ISO 8601 time with its offset (Z or +HH:MM)'}")
                out[bound] = f[bound]
        if "min" in out and "max" in out and parse_form_moment(out["min"], mode) > parse_form_moment(out["max"], mode):  # type: ignore[operator]
            raise bad("min is after max")
    elif kind == "check":
        pass
    elif kind == "multi":
        options = f.get("options")
        if not isinstance(options, list) or not MIN_MULTI_OPTIONS <= len(options) <= MAX_MULTI_OPTIONS:
            raise bad(f"options must be a list of {MIN_MULTI_OPTIONS}..{MAX_MULTI_OPTIONS} entries")
        opts: list[dict[str, Any]] = []
        seen_o: set[str] = set()
        for k, o in enumerate(options):
            if not isinstance(o, dict):
                raise bad(f"options[{k}] must be {{value, label}}")
            v = o.get("value")
            if not isinstance(v, str) or not _SLUG_RE.match(v):
                raise bad(f"options[{k}].value must be lowercase letters, digits, _ or - (at most {MAX_MULTI_VALUE} characters)")
            if v in seen_o:
                raise bad(f"options[{k}].value {v!r} is used twice")
            seen_o.add(v)
            try:
                lab = _text(o.get("label"), MAX_ANSWER_LABEL, f"options[{k}].label", index=i)
            except InvalidBlocksError as e:
                raise bad(e.reason) from None
            opts.append({"value": v, "label": lab})
        out["options"] = opts
        for bound in ("min", "max"):
            if f.get(bound) is not None:
                n = f[bound]
                if isinstance(n, bool) or not isinstance(n, int) or not 0 <= n <= len(opts):
                    raise bad(f"{bound} must be a whole number 0..{len(opts)}")
                out[bound] = n
        if "min" in out and "max" in out and out["min"] > out["max"]:
            raise bad("min is more than max")
    else:  # slider
        lo = _form_number(f.get("min"), "min", i=i, j=j)
        hi = _form_number(f.get("max"), "max", i=i, j=j)
        step = _form_number(f.get("step", 1), "step", i=i, j=j)
        if hi <= lo:
            raise bad("max must be more than min")
        if step <= 0:
            raise bad("step must be more than 0")
        if (hi - lo) / step > MAX_SLIDER_STEPS:
            raise bad(f"the slider has more than {MAX_SLIDER_STEPS} steps")
        out.update({"min": _number_out(lo), "max": _number_out(hi), "step": _number_out(step)})
        if f.get("default") is not None:
            d = _form_number(f["default"], "default", i=i, j=j)
            if not lo <= d <= hi or (d - lo) % step != 0:
                raise bad("default must be inside min..max and on a step")
            out["default"] = _number_out(d)
    return out


def _normalize_form(i: int, raw: dict[str, Any]) -> dict[str, Any]:
    """story 5242 — `form`: 1..10 input fields (text · date · check · multi · slider) in ONE card, sent back once as `values` by a PERSON. A field that does not fit is named by its place: «blocks[i].fields[j]: reason»."""
    fields = raw.get("fields")
    if not isinstance(fields, list) or not 1 <= len(fields) <= MAX_FORM_FIELDS:
        raise InvalidBlocksError(i, f"fields must be a list of 1..{MAX_FORM_FIELDS} entries")
    seen: set[str] = set()
    out_fields = [_form_field(i, j, f, seen) for j, f in enumerate(fields)]
    total = sum(f["max_length"] for f in out_fields if f["kind"] == "text")
    if total > MAX_TEXT_TOTAL:
        raise InvalidBlocksError(i, f"the text fields together allow {total} characters; at most {MAX_TEXT_TOTAL}")
    out: dict[str, Any] = {"type": "form", "fields": out_fields}
    title = _text(raw.get("title"), MAX_FORM_TITLE, "title", index=i, required=False)
    if title is not None:
        out["title"] = title
    submit = _text(raw.get("submit_label"), MAX_FORM_SUBMIT, "submit_label", index=i, required=False)
    if submit is not None:
        out["submit_label"] = submit
    return out


class FormValuesError(ValueError):
    """a `values` entry that does not fit the stored field: `field` is its id (None for the object as a whole)."""

    def __init__(self, field: str | None, reason: str) -> None:
        self.field = field
        self.reason = reason
        super().__init__(reason if field is None else f"values.{field}: {reason}")


def validate_form_values(block: dict[str, Any], values: Any) -> dict[str, Any]:
    """story 5242 — what a PERSON sent for a stored `form` block, checked against the STORED fields (never against what the screen thinks): an id the form does not have · a missing required field · a kind · a length ·
    a date shape · a moment without its offset · a slider off its range or step · a count of picks → `FormValuesError`. Returns the values as kept: only the fields that have a value (an empty optional text · an
    unticked-and-untouched optional field is left out; `check` is kept as true/false)."""
    if not isinstance(values, dict):
        raise FormValuesError(None, "values must be an object {field id: value}")
    fields = {f["id"]: f for f in block["fields"]}
    for k in values:
        if k not in fields:
            raise FormValuesError(str(k)[:MAX_FIELD_ID], "the form has no such field")
    out: dict[str, Any] = {}
    for f in block["fields"]:
        fid, kind = f["id"], f["kind"]
        v = values.get(fid)
        if kind == "text":
            if v is None or v == "":
                if f.get("required"):
                    raise FormValuesError(fid, "is required")
                continue
            if not isinstance(v, str):
                raise FormValuesError(fid, "must be a string")
            if f.get("required") and not v.strip():
                raise FormValuesError(fid, "is required")
            if len(v) > f["max_length"]:
                raise FormValuesError(fid, f"is longer than {f['max_length']} characters")
            out[fid] = v
        elif kind == "date":
            if v is None or v == "":
                if f.get("required"):
                    raise FormValuesError(fid, "is required")
                continue
            m = parse_form_moment(v, f["mode"])
            if m is None:
                raise FormValuesError(fid, "must be YYYY-MM-DD" if f["mode"] == "date" else "must be an ISO 8601 time with its offset (Z or +HH:MM)")
            if "min" in f and m < parse_form_moment(f["min"], f["mode"]):  # type: ignore[operator]
                raise FormValuesError(fid, f"is before {f['min']}")
            if "max" in f and m > parse_form_moment(f["max"], f["mode"]):  # type: ignore[operator]
                raise FormValuesError(fid, f"is after {f['max']}")
            out[fid] = v
        elif kind == "check":
            if v is None:
                if f.get("required"):
                    raise FormValuesError(fid, "must be ticked")
                continue
            if not isinstance(v, bool):
                raise FormValuesError(fid, "must be true or false")
            if f.get("required") and not v:
                raise FormValuesError(fid, "must be ticked")
            out[fid] = v
        elif kind == "multi":
            if v is None:
                v = []
            if not isinstance(v, list) or any(not isinstance(x, str) for x in v):
                raise FormValuesError(fid, "must be a list of option values")
            allowed = {o["value"] for o in f["options"]}
            if len(set(v)) != len(v):
                raise FormValuesError(fid, "has a value twice")
            if any(x not in allowed for x in v):
                raise FormValuesError(fid, "has a value that is not one of the options")
            lo = max(f.get("min", 0), 1 if f.get("required") else 0)
            if len(v) < lo:
                raise FormValuesError(fid, f"needs at least {lo} pick(s)")
            if "max" in f and len(v) > f["max"]:
                raise FormValuesError(fid, f"allows at most {f['max']} pick(s)")
            if v:
                out[fid] = v
        else:  # slider
            if v is None:
                if f.get("required"):
                    raise FormValuesError(fid, "is required")
                continue
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                raise FormValuesError(fid, "must be a number")
            try:
                d = Decimal(str(v))
            except InvalidOperation:
                raise FormValuesError(fid, "must be a number") from None
            lo, hi, step = Decimal(str(f["min"])), Decimal(str(f["max"])), Decimal(str(f["step"]))
            if not d.is_finite() or not lo <= d <= hi:
                raise FormValuesError(fid, f"must be between {f['min']} and {f['max']}")
            if (d - lo) % step != 0:
                raise FormValuesError(fid, f"must be on a step of {f['step']} from {f['min']}")
            out[fid] = _number_out(d)
    return out


def answer_options(block: dict[str, Any]) -> list[dict[str, Any]]:
    """the pressable entries of a stored `choices` / `actions` block (each carries `value` · `label`)."""
    return list(block.get("options") or block.get("actions") or [])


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
    if t == "form":
        return _normalize_form(i, raw)
    if t in PRESS_BLOCK_TYPES:
        return _normalize_answer_block(i, t, raw)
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
            pair: dict[str, Any] = {
                "label": _text(f.get("label"), MAX_FIELD_LABEL, f"fields[{j}].label", index=i),
                "value": _text(f.get("value"), MAX_FIELD_VALUE, f"fields[{j}].value", index=i),
            }
            if f.get("strike") is not None:  # (story 5066 K5: a corrected value shows the old one struck through)
                if not isinstance(f["strike"], bool):
                    raise InvalidBlocksError(i, f"fields[{j}].strike must be true or false")
                pair["strike"] = f["strike"]
            out.append(pair)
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
    if t == "status":
        out_s: dict[str, Any] = {"type": t, "state": _word(raw.get("state"), STATE_WORDS, "state", index=i)}
        text = _text(raw.get("text"), MAX_STATUS_TEXT, "text", index=i, required=False)
        if text is not None:
            out_s["text"] = text
        return out_s
    if t == "stat":
        stat_items = []
        for j, it in enumerate(_items(raw.get("items"), MAX_STAT_ITEMS, "items", index=i)):
            one: dict[str, Any] = {"label": _text(it.get("label"), MAX_STAT_LABEL, f"items[{j}].label", index=i), "value": _text(it.get("value"), MAX_STAT_VALUE, f"items[{j}].value", index=i)}
            unit = _text(it.get("unit"), MAX_STAT_UNIT, f"items[{j}].unit", index=i, required=False)
            if unit is not None:
                one["unit"] = unit
            if it.get("delta") is not None:
                d = it["delta"]
                if not isinstance(d, dict):
                    raise InvalidBlocksError(i, f"items[{j}].delta must be {{dir, text}}")
                delta: dict[str, Any] = {"dir": _word(d.get("dir"), DELTA_DIRS, f"items[{j}].delta.dir", index=i), "text": _text(d.get("text"), MAX_DELTA_TEXT, f"items[{j}].delta.text", index=i)}
                if d.get("good") is not None:
                    if not isinstance(d["good"], bool):
                        raise InvalidBlocksError(i, f"items[{j}].delta.good must be true or false")
                    delta["good"] = d["good"]
                one["delta"] = delta
            stat_items.append(one)
        return {"type": t, "items": stat_items}
    if t == "steps":
        step_items = []
        for j, it in enumerate(_items(raw.get("items"), MAX_STEP_ITEMS, "items", index=i)):
            one = {"label": _text(it.get("label"), MAX_STEP_LABEL, f"items[{j}].label", index=i), "state": _word(it.get("state"), STEP_STATES, f"items[{j}].state", index=i)}
            when = _text(it.get("time"), MAX_STEP_TIME, f"items[{j}].time", index=i, required=False)
            if when is not None:
                one["time"] = when
            step_items.append(one)
        return {"type": t, "items": step_items}
    if t == "checklist":
        check_items = []
        for j, it in enumerate(_items(raw.get("items"), MAX_CHECK_ITEMS, "items", index=i)):
            one = {"label": _text(it.get("label"), MAX_CHECK_LABEL, f"items[{j}].label", index=i), "state": _word(it.get("state"), CHECK_STATES, f"items[{j}].state", index=i)}
            note = _text(it.get("note"), MAX_CHECK_NOTE, f"items[{j}].note", index=i, required=False)
            if note is not None:
                one["note"] = note
            check_items.append(one)
        return {"type": t, "items": check_items}
    if t == "code":
        out_c: dict[str, Any] = {"type": t, "text": _text(raw.get("text"), MAX_CODE, "text", index=i)}
        title = _text(raw.get("title"), MAX_CODE_TITLE, "title", index=i, required=False)
        if title is not None:
            out_c["title"] = title
        return out_c
    if t == "details":
        out_d: dict[str, Any] = {"type": t, "text": _text(raw.get("text"), MAX_TEXT, "text", index=i)}
        summary = _text(raw.get("summary"), MAX_DETAILS_SUMMARY, "summary", index=i, required=False)
        if summary is not None:
            out_d["summary"] = summary
        if raw.get("open") is not None:
            if not isinstance(raw["open"], bool):
                raise InvalidBlocksError(i, "open must be true or false")
            out_d["open"] = raw["open"]
        return out_d
    if t == "next":
        out_n: dict[str, Any] = {"type": t, "text": _text(raw.get("text"), MAX_NEXT_TEXT, "text", index=i)}
        who = _text(raw.get("who"), MAX_NEXT_WHO, "who", index=i, required=False)
        if who is not None:
            out_n["who"] = who
        return out_n
    if t == "chart":
        kind = _word(raw.get("kind"), CHART_KINDS, "kind", index=i)
        labels = raw.get("labels")
        if not isinstance(labels, list) or not labels:
            raise InvalidBlocksError(i, "labels must be a non-empty list")
        if len(labels) > MAX_CHART_LABELS:
            raise InvalidBlocksError(i, f"labels has more than {MAX_CHART_LABELS} entries")
        norm_labels = [_text(lb, MAX_CHART_LABEL, f"labels[{k}]", index=i) for k, lb in enumerate(labels)]
        series_raw = raw.get("series")
        if not isinstance(series_raw, list) or not series_raw:
            raise InvalidBlocksError(i, "series must be a non-empty list")
        if len(series_raw) > MAX_CHART_SERIES:
            raise InvalidBlocksError(i, f"series has more than {MAX_CHART_SERIES} entries")
        norm_series = []
        for j, sr in enumerate(series_raw):
            if not isinstance(sr, dict):
                raise InvalidBlocksError(i, f"series[{j}] must be {{name, points}}")
            points = sr.get("points")
            if not isinstance(points, list) or len(points) != len(norm_labels):
                raise InvalidBlocksError(i, f"series[{j}].points must be a list of exactly {len(norm_labels)} numbers")
            for k, pt in enumerate(points):
                if isinstance(pt, bool) or not isinstance(pt, (int, float)) or pt != pt or pt in (float("inf"), float("-inf")) or pt < 0:
                    raise InvalidBlocksError(i, f"series[{j}].points[{k}] must be a finite number, 0 or more")  # (a negative value has no bar in this chart — the face draws from a zero line)
            norm_series.append({"name": _text(sr.get("name"), MAX_SERIES_NAME, f"series[{j}].name", index=i), "points": list(points)})
        return {"type": t, "kind": kind, "labels": norm_labels, "series": norm_series}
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
    """The words that stand for the blocks when the agent gave none: the head (the first `header`), the first `text` block, and a count line («N blocks» — the number of BLOCKS of the card, not of the items inside one block). It is what an agent reading the room through MCP, a notification
    and an older web see; the web draws the BLOCKS, not this line."""
    from app.services.i18n_catalog import t

    head = next((b["text"] for b in blocks if b["type"] == "header"), "")
    body = next((b["text"] for b in blocks if b["type"] == "text"), "")
    lines = [s for s in (head, body) if s]
    # (story 5062 K2: a card that asks says WHAT it asks and among what — an older web · an agent reading through MCP see the question, not only a count)
    ask = next((b for b in blocks if b["type"] == "choices"), None)
    if ask is not None:
        lines.append(f"{ask['question']}: " + " · ".join(o["label"] for o in ask["options"]))
    form = next((b for b in blocks if b["type"] == "form"), None)
    if form is not None:
        lines.append((form.get("title") or t("chat_blocks.form_asks", locale)) + ": " + " · ".join(f["label"] for f in form["fields"]))
    lines.append(t("chat_blocks.summary_count", locale, n=len(blocks)))
    return "\n".join(lines)[:MAX_SUMMARY]
