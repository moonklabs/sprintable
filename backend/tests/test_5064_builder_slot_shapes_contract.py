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
