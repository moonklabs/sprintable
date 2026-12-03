"""story 5064 (K4) — the contract between the card-template BUILDER (the web screen) and the server's slot parser.

`contracts/card-template-slot-shapes.json` holds the variable shapes the builder writes for each kind (apps/web `convertSlotKind`). Every one must pass the server's own `slot_from_json` — the web tests stub the server's answers, so a shape
the server refuses (a list variable without `max_entries`, found 11-30) was invisible to them. The same file is checked on the web side (card-template-builder.test.ts) to be exactly what the builder produces.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.services import org_chat_presets as ocp

SHAPES = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "card-template-slot-shapes.json").read_text(encoding="utf-8"))


def test_every_slot_kind_the_server_has_is_in_the_file() -> None:
    """a new server kind must be added to the file (and to the builder's convertSlotKind) — silently skipping it is how the gap was missed"""
    assert {s["kind"] for s in SHAPES["slots"]} == set(ocp.SLOT_KINDS)


@pytest.mark.parametrize("slot", SHAPES["slots"], ids=lambda s: s["kind"])
def test_the_server_accepts_every_shape_the_builder_writes(slot: dict) -> None:
    parsed = ocp.slot_from_json(slot, "slots[0]")
    assert parsed.kind == slot["kind"]


def test_the_entry_keys_the_builder_writes_are_accepted() -> None:
    for key in SHAPES["itemKeys"]:
        one = {"name": "v", "kind": "list", "required": False, "max_entries": 10, "item": [key]}
        assert ocp.slot_from_json(one, "slots[0]").item[0].kind == key["kind"]


@pytest.mark.parametrize("case", SHAPES["refused"], ids=lambda c: c["why"][:40])
def test_the_shapes_listed_as_refused_are_refused(case: dict) -> None:
    with pytest.raises(ocp.InvalidOrgPresetError) as e:
        ocp.slot_from_json(case["slot"], "slots[0]")
    assert case["field"] in str(e.value)


def test_all_shapes_together_are_a_valid_slot_list() -> None:
    """the whole list as a save sends it (names must differ)"""
    slots = [{**s, "name": f"v_{s['kind']}"} for s in SHAPES["slots"]]
    assert len(ocp.slots_from_json(slots)) == len(slots)


# ── the previews the builder asks for (K4 fix 12-01) ─────────────────────────────────────────────────────────────────────────────────────
from app.services.chat_presets import expand_with_origin  # noqa: E402


def _preview(definition: dict, values: dict) -> list:
    """exactly what `POST /api/v2/chat-presets/preview` does with a definition and the values the screen sends (routers/chat_presets.py)"""
    slots = ocp.slots_from_json(definition["slots"])
    template = ocp.check_definition(slots, definition["blocks"])
    preset = ocp.to_preset("preview", "", slots, template)
    blocks, _origin = expand_with_origin("org.preview", values, "en", {"org.preview": preset})
    return blocks


@pytest.mark.parametrize("case", SHAPES["previewCases"], ids=lambda c: c["why"][:48])
def test_the_server_expands_the_previews_the_builder_asks_for(case: dict) -> None:
    """both previews (every variable · required only) — the builder's one sample rule must give values the server's preview takes: a table's grid as wide as its typed columns · a linked item with a UUID · a list entry with the item's keys"""
    full = _preview(case["definition"], case["values"])
    required = _preview(case["definition"], case["requiredValues"])
    assert full, case["why"]
    assert isinstance(required, list), case["why"]  # (a block whose variable is empty is left out: the required-only preview may be shorter, never an error)


def test_the_save_check_sizes_its_own_sample_to_the_block_that_takes_a_list_whole() -> None:
    """the server's save check spreads the recipe with ITS OWN sample values: a `grid` sample is one cell wide, so a table with three typed column heads and its rows from a grid slot used to be refused at save
    («rows[0] must be a list of exactly 3 cells») — the commonest table. Now the sample is as wide as the heads (and a chart's number list as long as its typed labels)."""
    grid = {"name": "body", "kind": "grid", "required": True, "max_entries": 20}
    nums = {"name": "p", "kind": "numbers", "required": True, "max_entries": 12}
    table = [{"type": "table", "columns": ["항목", "상태", "담당"], "rows": "{{body}}"}]
    chart = [{"type": "chart", "kind": "bar", "labels": ["a", "b", "c"], "series": [{"name": "s", "points": "{{p}}"}]}]
    assert ocp.check_definition(ocp.slots_from_json([grid]), table) == table
    assert ocp.check_definition(ocp.slots_from_json([nums]), chart) == chart
    # the preview route's default values (no `values` sent) are sized the same way
    slots = ocp.slots_from_json([grid])
    assert ocp.sample_values(slots, only_required=False, template=table) == {"body": [["Sample", "Sample", "Sample"]]}
    assert ocp.sample_values(slots, only_required=False) == {"body": [["Sample"]]}  # (without the recipe: the one-cell sample, as before)


def test_the_save_check_fits_paired_samples_to_each_other_in_any_block_order() -> None:
    """a numbers slot shared by a chart with TYPED labels (3) and a chart whose labels are a `strings` slot: the labels sample has to be as long as the numbers sample, or the second chart is refused at save
    («points must be a list of exactly 1 numbers») although an agent sending three labels and three numbers fits both — a wrong refusal. The same for a grid shared by two tables."""
    title = {"name": "title", "kind": "text", "required": True}
    chart_slots = [title, {"name": "labels", "kind": "strings", "required": False, "max_entries": 12}, {"name": "trend", "kind": "numbers", "required": False, "max_entries": 12}]
    table_slots = [title, {"name": "cols", "kind": "strings", "required": False, "max_entries": 6}, {"name": "body", "kind": "grid", "required": False, "max_entries": 20}]
    typed_chart = {"type": "chart", "kind": "line", "labels": ["1월", "2월", "3월"], "series": [{"name": "a", "points": "{{trend}}"}]}
    var_chart = {"type": "chart", "kind": "line", "labels": "{{labels}}", "series": [{"name": "b", "points": "{{trend}}"}]}
    typed_table = {"type": "table", "columns": ["a", "b", "c"], "rows": "{{body}}"}
    var_table = {"type": "table", "columns": "{{cols}}", "rows": "{{body}}"}
    head = {"type": "header", "text": "{{title}}"}
    for slots, blocks in ((chart_slots, [head, typed_chart, var_chart]), (chart_slots, [head, var_chart, typed_chart]), (table_slots, [head, typed_table, var_table]), (table_slots, [head, var_table, typed_table])):
        assert ocp.check_definition(ocp.slots_from_json(slots), blocks) == blocks
    fitted = ocp.sample_values(ocp.slots_from_json(chart_slots), only_required=False, template=[head, typed_chart, var_chart])
    assert fitted["labels"] == ["Sample"] * 3 and fitted["trend"] == [1, 2, 3]
    fitted = ocp.sample_values(ocp.slots_from_json(table_slots), only_required=False, template=[head, typed_table, var_table])
    assert fitted["cols"] == ["Sample"] * 3 and fitted["body"] == [["Sample"] * 3]


def test_two_blocks_that_need_different_sizes_of_one_list_are_refused_and_the_later_block_is_named_in_either_order() -> None:
    """a numbers slot used by a chart with 3 typed labels and a chart with 5: no value fits both, so the save check refuses — and it names the LATER block whichever order they stand in (the first block that sizes the slot wins)"""
    slots = [{"name": "title", "kind": "text", "required": True}, {"name": "p", "kind": "numbers", "required": False, "max_entries": 12}]
    head = {"type": "header", "text": "{{title}}"}
    three = {"type": "chart", "kind": "bar", "labels": ["a", "b", "c"], "series": [{"name": "s", "points": "{{p}}"}]}
    five = {"type": "chart", "kind": "bar", "labels": ["a", "b", "c", "d", "e"], "series": [{"name": "s", "points": "{{p}}"}]}
    for blocks, named in (([head, three, five], "blocks[2]"), ([head, five, three], "blocks[2]")):
        with pytest.raises(ocp.InvalidOrgPresetError) as e:
            ocp.check_definition(ocp.slots_from_json(slots), blocks)
        assert named in str(e.value), (blocks, str(e.value))
    assert ocp.sample_values(ocp.slots_from_json(slots), only_required=False, template=[head, three, five])["p"] == [1, 2, 3]
    assert ocp.sample_values(ocp.slots_from_json(slots), only_required=False, template=[head, five, three])["p"] == [1, 2, 3, 4, 5]


def test_a_sample_the_slots_own_limit_forbids_is_refused_naming_the_slot() -> None:
    """12 typed labels with a numbers slot capped at 5 can never be sent: the save check says so, at that slot (not as a block error)"""
    nums = {"name": "p", "kind": "numbers", "required": True, "max_entries": 5}
    chart = [{"type": "chart", "kind": "bar", "labels": [str(i) for i in range(12)], "series": [{"name": "s", "points": "{{p}}"}]}]
    with pytest.raises(ocp.InvalidOrgPresetError) as e:
        ocp.check_definition(ocp.slots_from_json([nums]), chart)
    assert "slots.p" in str(e.value)
