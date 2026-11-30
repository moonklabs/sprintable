"""story 5064 (K4) — the organisation's own forms: the recipe interpreter, the slots as JSON and the save check (no database).

Red when: a placeholder is not filled by its slot's value (the whole-leaf `{{items}}` keeps a list as a list · `{{slot.kind}}` reaches into an object slot · a word written into words) · a blank leaves an EMPTY line (a block with a
missing placeholder must fall out · an entry of a list falls out alone · an empty list drops the block) · a recipe the K1 vocabulary refuses can be saved (every slot filled · only the required ones — both are checked) · a
placeholder that names no slot / a slot nothing uses / a list written into words is accepted · a slot kind outside the closed list, an enum without words, an int range outside 0..1e6 is accepted · the form's own name can
shadow a built-in one · a broken form is not named broken · the degraded card carries the values as words.
"""
from __future__ import annotations

import pytest

from app.services import chat_presets as cp
from app.services import org_chat_presets as oc

SLOTS = [
    {"name": "title", "kind": "text", "required": True},
    {"name": "state", "kind": "enum", "options": ["working", "done"]},
    {"name": "why", "kind": "text"},
    {"name": "items", "kind": "list", "max_entries": 5, "item": [{"name": "label", "kind": "text", "required": True}, {"name": "status", "kind": "enum", "options": ["pending", "active", "done", "blocked"], "required": True}]},
    {"name": "story", "kind": "ref"},
]
RECIPE = [
    {"type": "header", "text": "{{title}}"},
    {"type": "status", "state": "{{state}}"},
    {"type": "text", "text": "Reason: {{why}}"},
    {"type": "progress", "items": "{{items}}"},
    {"type": "ref", "kind": "{{story.kind}}", "ref": "{{story.ref}}"},
]


def _form(slots=SLOTS, recipe=RECIPE):
    s = oc.slots_from_json(slots)
    return s, oc.check_definition(s, recipe)


def _spread(values, slots=SLOTS, recipe=RECIPE):
    s, t = _form(slots, recipe)
    return cp.expand_with_origin("org.demo", values, "en", {"org.demo": oc.to_preset("demo", "", s, t)})


STORY = {"kind": "story", "ref": "0d6e953f-6d43-42c1-a87c-b023544497db"}


def test_values_fill_the_recipe_a_list_stays_a_list_words_get_the_value_written_in_and_an_object_slot_is_reached_into():
    blocks, origin = _spread({"title": "T", "state": "done", "why": "tests are green", "items": [{"label": "a", "status": "done"}], "story": STORY})
    assert [b["type"] for b in blocks] == ["header", "status", "text", "progress", "ref"]
    assert blocks[0]["text"] == "T" and blocks[1]["state"] == "done" and blocks[2]["text"] == "Reason: tests are green"
    assert blocks[3]["items"] == [{"label": "a", "status": "done"}]  # (the whole-leaf placeholder keeps the list as the list it is)
    assert blocks[4] == {"type": "ref", "kind": "story", "ref": STORY["ref"]}
    assert origin[:3] == ["title", "state", "why"]


def test_a_blank_leaves_no_empty_line_the_block_with_a_missing_placeholder_falls_out():
    blocks, _ = _spread({"title": "T"})  # (only the required slot)
    assert [b["type"] for b in blocks] == ["header"]
    blocks, _ = _spread({"title": "T", "why": "x"})
    assert [b["type"] for b in blocks] == ["header", "text"]  # (the status and the progress and the ref are gone — no empty rows)
    blocks, _ = _spread({"title": "T", "items": []})  # (an empty list is a blank)
    assert [b["type"] for b in blocks] == ["header"]


def test_an_entry_of_a_list_falls_out_alone_and_the_block_goes_when_none_is_left():
    slots = [{"name": "a", "kind": "text", "required": True}, {"name": "b", "kind": "text"}, {"name": "c", "kind": "text"}]
    recipe = [{"type": "fields", "fields": [{"label": "A", "value": "{{a}}"}, {"label": "B", "value": "{{b}}"}, {"label": "C", "value": "{{c}}"}]}]
    assert _spread({"a": "1", "c": "3"}, slots, recipe)[0][0]["fields"] == [{"label": "A", "value": "1"}, {"label": "C", "value": "3"}]
    only_blank = [{"type": "fields", "fields": [{"label": "B", "value": "{{b}}"}]}, {"type": "text", "text": "{{a}}"}]
    s = [{"name": "a", "kind": "text", "required": True}, {"name": "b", "kind": "text"}]
    assert [b["type"] for b in _spread({"a": "1"}, s, only_blank)[0]] == ["text"]


def test_the_common_parts_every_form_has_come_after_the_recipe():
    blocks, _ = _spread({"title": "T", "next": "ship it", "next_who": "me", "footnote": "small"})
    assert [b["type"] for b in blocks] == ["header", "next", "context"] and blocks[1] == {"type": "next", "text": "ship it", "who": "me"}


def test_a_value_that_does_not_fit_is_refused_naming_the_slot_like_a_built_in_form():
    with pytest.raises(cp.InvalidPresetError) as e:
        _spread({"title": "T", "state": "finished"})
    assert "values.state" in str(e.value)
    with pytest.raises(cp.InvalidPresetError) as e:
        _spread({"state": "done"})  # (a required slot missing)
    assert "values.title" in str(e.value)
    with pytest.raises(cp.InvalidPresetError) as e:
        _spread({"title": "T", "nope": 1})
    assert "no slot" in str(e.value)
    with pytest.raises(cp.InvalidPresetError) as e:
        _spread({"title": "x" * 150})  # (longer than the header takes: the vocabulary refuses, the slot is named)
    assert "values.title" in str(e.value)


def _with(*replace):
    """the sound recipe with some blocks replaced (every slot stays used, so the check that fires is the one under test)"""
    out = list(RECIPE)
    for i, blk in replace:
        out[i] = blk
    return out


@pytest.mark.parametrize("recipe,needle", [
    (_with((0, {"type": "html", "text": "{{title}}"})), "blocks[0]"),                                       # a type outside the vocabulary
    (_with((0, {"type": "header", "text": "{{nope}}"})), "names no slot"),                                    # a placeholder with no slot
    ([*RECIPE, {"type": "text", "text": "see {{items}} here"}], "cannot be written into words"),             # (a list is not words)
    ([*RECIPE, {"type": "text", "text": "{{story}}"}], "blocks[5]"),                                          # (the whole object into a text field: the vocabulary refuses the sample)
    ([*RECIPE, {"type": "header", "text": "{{title.kind}}"}], "only an object slot"),
    ([{"type": "header", "text": "{{title}}"}], "is not used by any block"),                                  # slots state / why / items / story are unused
    ([*RECIPE, {"type": "progress", "items": [{"label": "{{title}}", "status": "nope"}]}], "blocks[5]"),      # a recipe the vocabulary refuses
    ([], "blocks"),
])
def test_a_recipe_the_vocabulary_refuses_or_that_uses_slots_wrongly_cannot_be_saved(recipe, needle):
    slots = oc.slots_from_json(SLOTS)
    with pytest.raises(oc.InvalidOrgPresetError) as e:
        oc.check_definition(slots, recipe)
    assert needle in str(e.value), str(e.value)


def test_both_spreads_are_checked_a_recipe_that_is_only_sound_when_everything_is_filled_is_refused():
    slots = oc.slots_from_json([{"name": "a", "kind": "text"}])  # (nothing is required)
    with pytest.raises(oc.InvalidOrgPresetError) as e:
        oc.check_definition(slots, [{"type": "text", "text": "{{a}}"}])
    assert "only the required slots" in str(e.value)  # (with nothing filled nothing is left to draw)
    # a block without a placeholder keeps it drawable
    oc.check_definition(slots, [{"type": "header", "text": "Fixed"}, {"type": "text", "text": "{{a}}"}])


@pytest.mark.parametrize("slot,needle", [
    ({"name": "Bad Name", "kind": "text"}, "lowercase word"),
    ({"name": "next", "kind": "text"}, "every form already has"),
    ({"name": "x", "kind": "markdown"}, "kind must be one of"),
    ({"name": "x", "kind": "enum"}, "options"),
    ({"name": "x", "kind": "enum", "options": ["a", "a"]}, "options"),
    ({"name": "x", "kind": "text", "options": ["a"]}, "only a word slot"),
    ({"name": "x", "kind": "int", "range": [5, 1]}, "range"),
    ({"name": "x", "kind": "int", "range": [0, 10_000_000]}, "range"),
    ({"name": "x", "kind": "strings"}, "max_entries"),
    ({"name": "x", "kind": "list", "max_entries": 3}, "item"),
    ({"name": "x", "kind": "list", "max_entries": 3, "item": [{"name": "y", "kind": "list", "max_entries": 2, "item": []}]}, "kind must be one of"),
    ({"name": "x", "kind": "text", "colour": "red"}, "has no key"),
    ({"name": "x", "kind": "text", "hint": "h" * 300}, "hint"),
])
def test_a_slot_that_is_not_well_formed_is_refused(slot, needle):
    with pytest.raises(oc.InvalidOrgPresetError) as e:
        oc.slots_from_json([slot])
    assert needle in str(e.value), str(e.value)


def test_the_slots_are_bounded_and_unique_and_round_trip_through_the_json_the_listing_serves():
    with pytest.raises(oc.InvalidOrgPresetError):
        oc.slots_from_json([{"name": f"s{i}", "kind": "text"} for i in range(oc.MAX_SLOTS + 1)])
    with pytest.raises(oc.InvalidOrgPresetError):
        oc.slots_from_json([{"name": "a", "kind": "text"}, {"name": "a", "kind": "text"}])
    slots = oc.slots_from_json(SLOTS)
    assert oc.slots_to_json(slots) == SLOTS or [dict(s, required=s.get("required", False)) for s in SLOTS] == oc.slots_to_json(slots)
    assert oc.slots_from_json(oc.slots_to_json(slots)) == slots


def test_names_the_organisation_form_is_called_by():
    assert oc.short_name("org.release_note") == "release_note"
    for bad in ("release_note", "org.", "org.A", "org.x", "org.a-b", None, 5, "ORG.release", "org.release note"):
        assert oc.short_name(bad) is None, bad
    assert oc.NAME_RE.fullmatch("ab") and not oc.NAME_RE.fullmatch("a")


def test_a_built_in_name_cannot_be_taken_by_the_organisation_and_an_unknown_org_name_is_not_found():
    s, t = _form()
    org = {"org.demo": oc.to_preset("demo", "", s, t)}
    # a built-in name is looked up in the product's list first: an org dict cannot shadow it
    shadow = {"progress_report": oc.to_preset("progress_report", "", s, t)}
    blocks, _ = cp.expand_with_origin("progress_report", {"title": "t", "items": [{"label": "a", "status": "done"}]}, "en", shadow)
    assert blocks[0] == {"type": "header", "text": "t"} and any(b["type"] == "progress" for b in blocks)
    with pytest.raises(cp.InvalidPresetError):
        cp.expand_with_origin("org.other", {"title": "t"}, "en", org)  # (another name: not found — the message lists only the product's own names)


def test_the_early_check_of_a_request_lets_an_org_name_through_to_be_read_from_the_database_and_still_refuses_non_objects():
    cp.validate("org.anything", {"x": 1})
    cp.validate("org.anything", None)
    with pytest.raises(cp.InvalidPresetError):
        cp.validate("org.anything", [1])
    with pytest.raises(cp.InvalidPresetError):
        cp.validate("nope", {})


def test_a_broken_form_is_named_broken_with_the_reason_and_the_card_still_goes_out_as_words():
    ok = oc.broken_reason(SLOTS, RECIPE)
    assert ok is None
    broken_recipe = [{"type": "removed_block_kind", "text": "x"}]  # (the vocabulary moved: a block kind that is gone)
    reason = oc.broken_reason(SLOTS, broken_recipe)
    assert reason and "blocks[0]" in reason
    assert oc.broken_reason("not a list", RECIPE) and oc.broken_reason(SLOTS, "nope")  # (a saved row of any shape is judged, never raised)

    class Row:  # (a stand-in for the saved row)
        name = "demo"; about = ""; title = "Release note"; slots = SLOTS; blocks = broken_recipe

    blocks = oc.degraded_form_blocks(Row, {"title": "T", "why": "because", "items": [{"label": "a", "status": "done"}]})
    assert [b["type"] for b in blocks] == ["header", "text"] and blocks[0]["text"] == "Release note"
    assert "title: T" in blocks[1]["text"] and "why: because" in blocks[1]["text"] and "items:" in blocks[1]["text"]
    with pytest.raises(cp.InvalidPresetError):
        oc.degraded_form_blocks(Row, {"title": "T", "state": "finished"})  # (a value that does not fit is still refused)
    cp_blocks = cp.expand_with_origin  # (the degraded blocks are inside the vocabulary: a header and a text)
    from app.services import chat_blocks as cb

    assert cb.normalize_blocks(blocks)


def test_the_listing_marks_each_form_by_its_source():
    assert {p["source"] for p in cp.list_presets()} == {"builtin"}


def test_a_deeply_nested_recipe_is_measured_without_recursion_and_refused():
    node: object = "x"
    for _ in range(5000):
        node = [node]  # (far deeper than the interpreter would recurse)
    assert oc.too_deep(node) is True
    assert oc.too_deep([{"type": "progress", "items": [{"label": "a", "ref": {"kind": "story", "ref": "x"}}]}]) is False
    assert oc.too_deep([[[[[[[["x"]]]]]]]], limit=8) is False and oc.too_deep([[[[[[[[["x"]]]]]]]]], limit=8) is True
    slots = oc.slots_from_json([{"name": "title", "kind": "text", "required": True}])
    with pytest.raises(oc.InvalidOrgPresetError) as e:
        oc.check_definition(slots, [{"type": "text", "text": "{{title}}", "x": node}])
    assert "nested" in str(e.value)


def test_the_listing_says_when_and_by_whom_a_form_was_last_saved():
    import datetime as dt
    import types
    import uuid

    who = uuid.UUID("11111111-1111-4111-8111-111111111111")
    row = types.SimpleNamespace(name="release_note", title="Release", about="", slots=[{"name": "title", "kind": "text", "required": True}], blocks=[{"type": "header", "text": "{{title}}"}], version=3,
                                updated_at=dt.datetime(2026, 11, 30, 16, 20, tzinfo=dt.timezone.utc), updated_by=who)
    out = oc.listing(row)
    assert out["updated_at"] == "2026-11-30T16:20:00+00:00" and out["updated_by"] == str(who)
    bare = types.SimpleNamespace(name="release_note", title="Release", about="", slots=row.slots, blocks=row.blocks, version=1, updated_at=None, updated_by=None)
    assert "updated_at" not in oc.listing(bare) and "updated_by" not in oc.listing(bare)  # (no value → no key; nothing invented)
