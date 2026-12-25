"""story 5242 — the `form` block: input fields (text · date · check · multi · slider) in ONE card, sent back once as `values`.

Red when: a field that does not fit is not named by its place («blocks[i].fields[j]: …») · an id is used twice · the text fields together may carry more than 2000 characters · eleven fields pass · a slider with no
step grid / a date without its shape / a moment without its offset passes · a sent value is checked against anything but the STORED field (unknown id · missing required · kind · length · date shape · offset ·
range · step · count of picks) · `value` and `values` mix · the worst body a form can legally send is larger than the gateway's body cap · the room's line is not cut short · the hint fires on words that ask nobody.
"""
from __future__ import annotations

import json
import pathlib

import pytest

from app.services import chat_blocks as cb
from app.services.chat_agent_help import form_hint, send_hints
from app.services.chat_block_answers import MAX_LINE_TOTAL, form_summary
from app.services.chat_blocks import FormValuesError, InvalidBlocksError, normalize_blocks, validate_form_values

FORM = {
    "type": "form", "title": "Trip", "submit_label": "Send",
    "fields": [
        {"id": "when", "kind": "date", "label": "Day", "required": True},
        {"id": "at", "kind": "date", "mode": "datetime", "label": "Time"},
        {"id": "note", "kind": "text", "label": "Note", "multiline": True, "max_length": 300},
        {"id": "ok", "kind": "check", "label": "Agree", "required": True},
        {"id": "tags", "kind": "multi", "label": "Tags", "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}, {"value": "c", "label": "C"}], "min": 1, "max": 2},
        {"id": "level", "kind": "slider", "label": "Level", "min": 0, "max": 10, "step": 2, "default": 4},
    ],
}


def _form(**over):
    return {**FORM, **over}


def _block():
    return normalize_blocks([FORM])[0]


def _bad_field(field, j=0):
    with pytest.raises(InvalidBlocksError) as e:
        normalize_blocks([{"type": "form", "fields": [*[{"id": f"f{k}", "kind": "check", "label": "x"} for k in range(j)], field]}])
    return e.value


def test_a_good_form_is_kept_with_only_its_own_keys():
    out = normalize_blocks([{**FORM, "junk": 1, "fields": [{**f, "junk": 1} for f in FORM["fields"]]}])[0]
    assert out["type"] == "form" and out["title"] == "Trip" and out["submit_label"] == "Send"
    assert [f["id"] for f in out["fields"]] == ["when", "at", "note", "ok", "tags", "level"]
    assert all("junk" not in f for f in out["fields"]) and "junk" not in out
    assert out["fields"][2]["max_length"] == 300 and out["fields"][2]["multiline"] is True
    assert out["fields"][5] == {"id": "level", "kind": "slider", "label": "Level", "min": 0, "max": 10, "step": 2, "default": 4}
    assert out["fields"][1]["mode"] == "datetime" and out["fields"][0]["mode"] == "date"
    assert json.loads(json.dumps(out)) == out
    assert "form" in cb.BLOCK_TYPES and "form" in cb.ANSWER_BLOCK_TYPES and "form" not in cb.PRESS_BLOCK_TYPES


@pytest.mark.parametrize("field,why", [
    ({"id": "A", "kind": "text", "label": "x"}, "id"),
    ({"id": "1a", "kind": "text", "label": "x"}, "id"),
    ({"id": "x" * 33, "kind": "text", "label": "x"}, "id"),
    ({"id": "a", "kind": "color", "label": "x"}, "kind"),
    ({"id": "a", "kind": "text"}, "label"),
    ({"id": "a", "kind": "text", "label": "x" * 81}, "label"),
    ({"id": "a", "kind": "text", "label": "x", "hint": "h" * 121}, "hint"),
    ({"id": "a", "kind": "text", "label": "x", "required": "yes"}, "required"),
    ({"id": "a", "kind": "text", "label": "x", "max_length": 0}, "max_length"),
    ({"id": "a", "kind": "text", "label": "x", "max_length": 2001}, "max_length"),
    ({"id": "a", "kind": "text", "label": "x", "max_length": True}, "max_length"),
    ({"id": "a", "kind": "date", "label": "x", "mode": "time"}, "mode"),
    ({"id": "a", "kind": "date", "label": "x", "min": "2026-13-01"}, "min"),
    ({"id": "a", "kind": "date", "label": "x", "min": "2026-02-01", "max": "2026-01-01"}, "min is after max"),
    ({"id": "a", "kind": "date", "label": "x", "mode": "datetime", "min": "2026-02-01T10:00"}, "min"),  # (no offset)
    ({"id": "a", "kind": "multi", "label": "x", "options": [{"value": "a", "label": "A"}]}, "options"),
    ({"id": "a", "kind": "multi", "label": "x", "options": [{"value": "a", "label": "A"}, {"value": "a", "label": "B"}]}, "twice"),
    ({"id": "a", "kind": "multi", "label": "x", "options": [{"value": "A b", "label": "A"}, {"value": "b", "label": "B"}]}, "value"),
    ({"id": "a", "kind": "multi", "label": "x", "options": [{"value": f"o{k}", "label": "o"} for k in range(11)]}, "options"),
    ({"id": "a", "kind": "multi", "label": "x", "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}], "min": 2, "max": 1}, "more than max"),
    ({"id": "a", "kind": "multi", "label": "x", "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}], "max": 3}, "max"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 0}, "max"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 5, "max": 5}, "more than min"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 0, "max": 5, "step": 0}, "step"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 0, "max": 5, "step": -1}, "step"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 0, "max": 5000, "step": 1}, "steps"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 0, "max": 5, "default": 6}, "default"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 0, "max": 5, "step": 2, "default": 1}, "default"),
    ({"id": "a", "kind": "slider", "label": "x", "min": True, "max": 5}, "number"),
    ({"id": "a", "kind": "slider", "label": "x", "min": 0, "max": 1e12}, "within"),
])
def test_a_field_that_does_not_fit_is_named_by_its_place(field, why):
    for j in (0, 2):  # (the position follows the field, not a constant)
        e = _bad_field(field, j)
        assert e.index == 0 and e.field == j, (e.index, e.field)
        assert str(e).startswith(f"blocks[0].fields[{j}]: "), str(e)
        assert why in str(e), str(e)


def test_the_position_is_the_blocks_index_and_the_fields_index():
    with pytest.raises(InvalidBlocksError) as e:
        normalize_blocks([{"type": "header", "text": "x"}, {"type": "form", "fields": [{"id": "a", "kind": "check", "label": "ok"}, {"id": "a", "kind": "check", "label": "twice"}]}])
    assert str(e.value) == "blocks[1].fields[1]: id 'a' is used twice"


def test_ids_labels_counts_and_the_text_total_are_bounded():
    for fields in ([], None, "x"):
        with pytest.raises(InvalidBlocksError, match=r"^blocks\[0\]: fields must be a list of 1\.\.10"):
            normalize_blocks([{"type": "form", "fields": fields}])
    with pytest.raises(InvalidBlocksError, match=r"1\.\.10"):
        normalize_blocks([{"type": "form", "fields": [{"id": f"f{k}", "kind": "check", "label": "x"} for k in range(11)]}])
    normalize_blocks([{"type": "form", "fields": [{"id": f"f{k}", "kind": "check", "label": "x"} for k in range(10)]}])  # (ten pass)
    # text fields together: 2000 passes, 2001 does not
    two = lambda a, b: [{"type": "form", "fields": [{"id": "a", "kind": "text", "label": "a", "max_length": a}, {"id": "b", "kind": "text", "label": "b", "max_length": b}]}]
    normalize_blocks(two(1000, 1000))
    with pytest.raises(InvalidBlocksError, match="together allow 2001"):
        normalize_blocks(two(1000, 1001))
    with pytest.raises(InvalidBlocksError, match="title"):
        normalize_blocks([_form(title="t" * 81)])
    with pytest.raises(InvalidBlocksError, match="submit_label"):
        normalize_blocks([_form(submit_label="s" * 41)])


def test_the_summary_of_a_card_names_a_form():
    from app.services.chat_blocks import summary_text

    s = summary_text(normalize_blocks([FORM]), "en")
    assert "Trip: Day · Time · Note · Agree · Tags · Level" in s


# ── what a person sends is checked against the STORED fields ────────────────────────────────────────────────────────────────────────────────
GOOD = {"when": "2026-12-31", "at": "2026-12-31T09:30:00+09:00", "note": "hello", "ok": True, "tags": ["a", "c"], "level": 6}


def test_good_values_are_kept_as_sent():
    assert validate_form_values(_block(), GOOD) == GOOD
    assert validate_form_values(_block(), {"when": "2026-12-31", "ok": True, "tags": ["b"]}) == {"when": "2026-12-31", "ok": True, "tags": ["b"]}  # (the optional ones may be left out)
    assert validate_form_values(_block(), {**GOOD, "at": "2026-12-31T00:30Z", "level": 6.0})["level"] == 6


@pytest.mark.parametrize("patch,field,why", [
    ({"nope": 1}, "nope", "no such field"),
    ({"when": None}, "when", "required"),
    ({"when": ""}, "when", "required"),
    ({"when": "2026-12-32"}, "when", "YYYY-MM-DD"),
    ({"when": "20261231"}, "when", "YYYY-MM-DD"),
    ({"when": "2026-12-31T00:00:00Z"}, "when", "YYYY-MM-DD"),
    ({"when": 20261231}, "when", "YYYY-MM-DD"),
    ({"at": "2026-12-31T09:30:00"}, "at", "offset"),     # (a clock time with no offset is read differently by whoever reads it)
    ({"at": "2026-12-31T09:30"}, "at", "offset"),
    ({"at": "2026-12-31"}, "at", "offset"),
    ({"at": "2026-12-31 09:30:00+09:00"}, "at", "offset"),
    ({"at": "2026-12-31T09:30:00-00:00"}, "at", "offset"),  # («-00:00» is RFC 3339 for «the offset is not known» — not an offset)
    ({"note": 5}, "note", "string"),
    ({"note": "x" * 301}, "note", "longer than 300"),
    ({"ok": False}, "ok", "ticked"),
    ({"ok": None}, "ok", "ticked"),
    ({"ok": "true"}, "ok", "true or false"),
    ({"ok": 1}, "ok", "true or false"),
    ({"tags": []}, "tags", "at least 1"),
    ({"tags": ["a", "b", "c"]}, "tags", "at most 2"),
    ({"tags": ["a", "a"]}, "tags", "twice"),
    ({"tags": ["z"]}, "tags", "not one of the options"),
    ({"tags": "a"}, "tags", "list"),
    ({"tags": [1]}, "tags", "list"),
    ({"level": 11}, "level", "between"),
    ({"level": -2}, "level", "between"),
    ({"level": 5}, "level", "step"),
    ({"level": True}, "level", "number"),
    ({"level": "6"}, "level", "number"),
])
def test_a_value_that_does_not_fit_the_stored_field_is_named(patch, field, why):
    with pytest.raises(FormValuesError) as e:
        validate_form_values(_block(), {**GOOD, **patch})
    assert e.value.field == field and str(e.value).startswith(f"values.{field}: ") and why in str(e.value), str(e.value)


def test_a_required_text_field_needs_words_not_just_a_key():
    b = normalize_blocks([{"type": "form", "fields": [{"id": "why", "kind": "text", "label": "Why", "required": True}, {"id": "more", "kind": "text", "label": "More"}]}])[0]
    for empty in ({}, {"why": None}, {"why": ""}, {"why": "   "}):
        with pytest.raises(FormValuesError) as e:
            validate_form_values(b, empty)
        assert e.value.field == "why" and "required" in str(e.value), empty
    assert validate_form_values(b, {"why": "because", "more": ""}) == {"why": "because"}  # (an empty optional text is not kept)


def test_an_optional_text_of_only_blanks_is_nothing_sent_and_a_required_one_is_refused():
    b = normalize_blocks([{"type": "form", "fields": [{"id": "why", "kind": "text", "label": "Why", "required": True}, {"id": "more", "kind": "text", "label": "More"}]}])[0]
    assert validate_form_values(b, {"why": "x", "more": "   \n\t "}) == {"why": "x"}
    with pytest.raises(FormValuesError):
        validate_form_values(b, {"why": " \n ", "more": "y"})


def test_the_body_of_an_answer_names_exactly_one_key_even_when_the_other_is_an_explicit_null():
    from pydantic import ValidationError

    from app.routers.conversations import BlockAnswerBody

    assert BlockAnswerBody(value="a").value == "a" and BlockAnswerBody(values={"k": 1}).values == {"k": 1} and BlockAnswerBody(values={}).values == {}
    for bad in ({}, {"value": None}, {"values": None}, {"value": "a", "values": {"k": 1}}, {"value": "a", "values": None}, {"value": None, "values": {"k": 1}}, {"values": {f"f{i}": 1 for i in range(11)}}):
        with pytest.raises(ValidationError):
            BlockAnswerBody(**bad)


def test_the_range_of_a_date_is_the_stored_one():
    b = normalize_blocks([{"type": "form", "fields": [{"id": "d", "kind": "date", "label": "d", "min": "2026-01-10", "max": "2026-01-20"},
                                                         {"id": "t", "kind": "date", "mode": "datetime", "label": "t", "min": "2026-01-10T00:00:00Z", "max": "2026-01-10T12:00:00Z"}]}])[0]
    assert validate_form_values(b, {"d": "2026-01-10", "t": "2026-01-10T20:00:00+09:00"})  # (11:00Z — inside)
    for patch in ({"d": "2026-01-09"}, {"d": "2026-01-21"}, {"t": "2026-01-10T22:00:00+09:00"}, {"t": "2026-01-10T12:00:01Z"}):
        with pytest.raises(FormValuesError):
            validate_form_values(b, {"d": "2026-01-15", "t": "2026-01-10T01:00:00Z", **patch})


def test_a_non_object_or_a_slider_on_decimals_is_checked():
    for bad in (None, [], "x", 3):
        with pytest.raises(FormValuesError):
            validate_form_values(_block(), bad)
    b = normalize_blocks([{"type": "form", "fields": [{"id": "s", "kind": "slider", "label": "s", "min": 0, "max": 1, "step": 0.1}]}])[0]
    assert validate_form_values(b, {"s": 0.3}) == {"s": 0.3}  # (0.3 is on the 0.1 grid — exact decimals, not floats)
    with pytest.raises(FormValuesError):
        validate_form_values(b, {"s": 0.25})


# ── the words the room keeps ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_line_in_the_room_is_cut_short_and_the_whole_values_are_not_lost():
    b = normalize_blocks([{"type": "form", "fields": [{"id": "n", "kind": "text", "label": "Note", "max_length": 2000, "multiline": True}]}])[0]
    big = "word " * 400
    line = form_summary(b, {"n": big}, "en")
    assert len(line) <= MAX_LINE_TOTAL and line.startswith("Note: word") and line.endswith("…"), line
    assert "\n" not in form_summary(b, {"n": "a\nb\n\nc"}, "en") and form_summary(b, {"n": "a\nb"}, "en") == "Note: a b"
    ten = normalize_blocks([{"type": "form", "fields": [{"id": f"f{k}", "kind": "text", "label": "L" * 40, "max_length": 200} for k in range(10)]}])[0]
    assert len(form_summary(ten, {f"f{k}": "v" * 200 for k in range(10)}, "en")) <= MAX_LINE_TOTAL
    assert form_summary(b, {}, "en") == "—"
    typed = form_summary(b, {"n": "see [here](entity:story:7f1c1b9e-0000-4000-8000-000000000001) now"}, "en")
    assert "](" not in typed and "[" not in typed and "entity:" in typed, typed
    assert "@alice" not in form_summary(b, {"n": "ping @alice now"}, "en") and "@" in form_summary(b, {"n": "ping @alice now"}, "en")   # (no mention link: the «@» is followed by a zero-width break)   # (no card made from a typed token; the whole text stays in `values`)


# ── a form can never be a body the gateway refuses ──────────────────────────────────────────────────────────────────────────────────────────
def test_the_worst_legal_body_fits_the_gateways_cap():
    """a `values` body built from the LIMITS (not from a number written here): field ids as long as an id may be, ONE text field holding all MAX_TEXT_TOTAL characters (a browser writes the worst one, a control character, as six bytes
    «\\u0001»; any other character is at most four bytes of UTF-8) and the other MAX_FORM_FIELDS - 1 fields carrying the longest legal picks (distinct values, each as long as one may be). More fields of text only SHARE the
    2000 characters, so one text field + nine pick fields is the heaviest legal mix. If a limit grows past the cap a person would fill a card the gateway then refuses."""
    allow = json.loads((pathlib.Path(__file__).resolve().parents[2] / "contracts" / "wp-gateway-allow-v1.json").read_text(encoding="utf-8"))
    row = next(r for r in allow["allow"] if r["method"] == "POST" and r["path"].endswith("/blocks/{block_index}/answer"))
    ids = [("f%02d" % k).ljust(cb.MAX_FIELD_ID, "x") for k in range(cb.MAX_FORM_FIELDS)]
    assert all(len(x) == cb.MAX_FIELD_ID for x in ids) and len(set(ids)) == cb.MAX_FORM_FIELDS
    picks = ["%02d" % k + "x" * (cb.MAX_MULTI_VALUE - 2) for k in range(cb.MAX_MULTI_OPTIONS)]
    assert all(len(p) == cb.MAX_MULTI_VALUE for p in picks) and len(set(picks)) == cb.MAX_MULTI_OPTIONS
    values = {ids[0]: "\u0001" * cb.MAX_TEXT_TOTAL, **{i: picks for i in ids[1:]}}
    body = json.dumps({"values": values}, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
    assert len(body) <= row["body_cap_bytes"], (len(body), row["body_cap_bytes"])
    # (and it IS a legal answer: the same limits accept it)
    block = normalize_blocks([{"type": "form", "fields": [{"id": ids[0], "kind": "text", "label": "t", "max_length": cb.MAX_TEXT_TOTAL}] + [
        {"id": i, "kind": "multi", "label": "m", "options": [{"value": p, "label": "o"} for p in picks]} for i in ids[1:]]}])[0]
    assert len(validate_form_values(block, values)) == cb.MAX_FORM_FIELDS
    assert "values" in row["body"]["allowed"] and "value" in row["body"]["allowed"], row["body"]


def test_a_form_that_fits_every_field_limit_but_not_the_whole_message_is_refused_at_send_with_a_reason_not_a_500():
    fat = {"type": "form", "fields": [{"id": ("m%02d" % k).ljust(cb.MAX_FIELD_ID, "x"), "kind": "multi", "label": "L" * cb.MAX_FORM_LABEL, "hint": "H" * cb.MAX_FORM_HINT,
                                       "options": [{"value": ("%02d" % o) + "x" * (cb.MAX_MULTI_VALUE - 2), "label": "O" * 80} for o in range(cb.MAX_MULTI_OPTIONS)]} for k in range(cb.MAX_FORM_FIELDS)]}
    with pytest.raises(InvalidBlocksError) as e:
        normalize_blocks([fat])
    assert "16" in str(e.value) or "KB" in str(e.value) or "bytes" in str(e.value).lower(), str(e.value)


# ── the hint ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_hint_fires_on_words_that_ask_for_values_one_by_one_and_not_on_a_report():
    asks = [
        "Please tell me the date and a note for the trip.",
        "When is the deadline? And what is the reason?",
        "\ub0a0\uc9dc\uc640 \uba54\ubaa8\ub97c \uc54c\ub824 \uc8fc\uc138\uc694.",
        "\ub9c8\uac10 \ub0a0\uc9dc\uac00 \uc5b8\uc81c\uc778\uac00\uc694? \uc0ac\uc720\ub3c4 \uc801\uc5b4 \uc8fc\uc138\uc694.",
    ]
    for t in asks:
        h = form_hint(t)
        assert h is not None and h["code"] == "use_form" and '"type":"form"' in h["text"], t
    for t in (
        "The date moved to Friday and the name of the owner is Kim.",              # a report: names a date and a name, asks nobody
        "Please tell me which one you want?",                                         # asks, but for no value
        "Done. Date: 12-25. Note: shipped. Reason: none.",
        "",
        "`date` and `note` are the keys?",                                          # (code spans do not count)
    ):
        assert form_hint(t) is None, t
    # (a card that already carries blocks gets no hint; a numbered list of options is `choices`, not a form)
    kw = dict(sender_is_agent=True, auto_story_ids=frozenset())
    assert [h["code"] for h in send_hints(content=asks[0], has_blocks=False, **kw)] == ["use_form"]
    assert send_hints(content=asks[0], has_blocks=True, **kw) == []
    assert send_hints(content=asks[0], has_blocks=False, room_has_person=False, **kw) == []
    assert [h["code"] for h in send_hints(content="Pick one?\n1. date\n2. note\n3. reason", has_blocks=False, **kw)] == ["use_choices"]


def test_the_tool_description_names_the_form_block():
    src = (pathlib.Path(__file__).resolve().parents[1] / "sprintable_mcp" / "tools" / "chat.py").read_text(encoding="utf-8")
    assert 'type:\\"form\\"' in src and "block_answer.values" in src
