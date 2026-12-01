"""story 5074 (K4b) — the contract between the event card BUILDER (the web screen) and the server's event-definition gate.

`contracts/event-block-template-shapes.json` is read by the web tests (apps/web/src/lib/event-card-builder.test.ts) and by this file, which feeds every case to the REAL server code:
- `templates`: a block_template as stored → `validate_block_template` + `validate_block_template_refs` answer `ok` or `refused` as the file says (the web side reads the same template and writes it back identical);
- `builds`: what the builder's own editing functions write → the server takes every one;
- `publish`: «can this card's payload be published as THAT event?» — the picker's `canPublishWith` says `fits` / `misfit` / `unprovable`; the server's `validate_event_payload` must agree: `fits` ⇒ every listed payload passes the TARGET schema · `misfit` ⇒ at least one is refused ·
  `unprovable` ⇒ no claim. Every listed payload must first be valid under the CURRENT schema (the premise of the question).
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.services.event_definition_registry import (
    InvalidBlockTemplateError,
    InvalidEventPayloadError,
    validate_block_template,
    validate_block_template_refs,
    validate_event_payload,
)

FX = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "event-block-template-shapes.json").read_text(encoding="utf-8"))


def _schema(ref):
    return FX[ref[1:]] if isinstance(ref, str) else ref


def _gate(template: dict, payload_schema: dict) -> None:
    """the two gates of a registration, in the server's order: the structure, then the cross-check of the mustaches"""
    validate_block_template(template)
    validate_block_template_refs(payload_schema, template)


@pytest.mark.parametrize("case", FX["templates"], ids=lambda c: c["name"][:60])
def test_the_server_answers_every_template_as_the_file_says(case: dict) -> None:
    schema = _schema(case["payload_schema"])
    if case["server"] == "ok":
        _gate(case["template"], schema)
    else:
        with pytest.raises(InvalidBlockTemplateError):
            _gate(case["template"], schema)


@pytest.mark.parametrize("case", FX["builds"], ids=lambda c: c["name"][:60])
def test_the_server_takes_what_the_builder_writes(case: dict) -> None:
    _gate(case["template"], _schema(case["payload_schema"]))


def _passes(schema: dict, payload: dict) -> bool:
    try:
        validate_event_payload(schema, payload)
        return True
    except InvalidEventPayloadError:
        return False


@pytest.mark.parametrize("case", FX["publish"], ids=lambda c: c["name"][:60])
def test_the_picker_and_the_server_agree_on_which_events_a_card_can_publish(case: dict) -> None:
    current, target, payloads = case["current"], case["target"], case["payloads"]
    # the premise: every listed payload is one the CURRENT schema allows (otherwise the case says nothing about «this card's payload»)
    for p in payloads:
        assert _passes(current, p), f"the case's own payload is not valid for the current schema: {p}"
    results = [_passes(target, p) for p in payloads]
    if case["verdict"] == "fits":
        assert all(results), f"«fits» but the server refused a payload the current schema allows: {[p for p, r in zip(payloads, results) if not r]}"
    elif case["verdict"] == "misfit":
        assert not all(results), "«misfit» claims a counter-example — the server accepted every listed payload"
    # `unprovable`: no claim — the listed payloads only show the two outcomes exist (some of these cases are refused, some pass)


def test_a_misfit_case_always_lists_the_payload_that_proves_it() -> None:
    """the file itself: every `misfit` must come with a refused payload — a case that claims a counter-example and lists none would test nothing"""
    for case in FX["publish"]:
        if case["verdict"] == "misfit":
            assert any(not _passes(case["target"], p) for p in case["payloads"]), case["name"]


def test_every_verdict_is_in_the_file() -> None:
    assert {c["verdict"] for c in FX["publish"]} == {"fits", "misfit", "unprovable"}


def test_no_section_of_the_file_is_empty() -> None:
    """an emptied list would make its parametrized test pass with zero cases — the file must keep all three sections alive"""
    assert len(FX["templates"]) >= 10 and len(FX["builds"]) >= 2 and len(FX["publish"]) >= 20
    assert {c["server"] for c in FX["templates"]} == {"ok", "refused"}
