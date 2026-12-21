"""story 5154 list item 8 — the configuration columns whose strings the move leaves null because NOTHING reads them back.

«No code reads this column» is a claim about the source. Left as prose it is true on the day it is written and silently false the day someone starts to read the column (the strings are then
null on every moved organization). This test turns the claim into a pin: for each such column, the set of files that mention its (distinctive) name is exactly the set read on 12-21, each with
the part it plays. A new file that names the column, or one that stops, turns this red — and whoever did it has to read the column again and either add its keys to `JSON_ALLOWED_KEYS` or
extend the reason in `JSON_REVIEWED_EMPTY`.

The columns whose names are too common to search for (`payload`, `metadata`, `event`, `raw`, `action`) are not here; each has a behaviour test instead."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.services.org_transfer import registry as R

ROOT = Path(__file__).resolve().parents[2]
SEARCHED = (ROOT / "backend" / "app", ROOT / "apps" / "web" / "src")
SUFFIXES = {".py", ".ts", ".tsx"}

# column -> (the name to search for, {file -> the part it plays})
PINNED: dict[tuple[str, str], tuple[str, dict[str, str]]] = {
    ("loop_artifacts", "generation_metadata"): ("generation_metadata", {
        "backend/app/models/loop.py": "the column",
        "backend/app/schemas/loop.py": "the request field and the response field (echoed, never opened)",
        "backend/app/services/loop.py": "stores what the caller sent, hands it back",
    }),
    ("agent_watches", "fired_fact"): ("fired_fact", {
        "backend/app/models/agent_watch.py": "the column",
        "backend/app/services/agent_watches.py": "written when a watch fires; listed back to the agent that owns it (watch_view)",
    }),
    ("workflow_line_definition_versions", "lint_errors"): ("lint_errors", {
        "backend/app/models/workflow_line.py": "the column",
        "backend/app/services/workflow_line_config.py": "recomputed on every draft save and publish request",
        "backend/app/routers/workflow_line_config.py": "returned as it is stored; the screen recomputes through the lint route",
    }),
    ("workflow_line_step_runs", "risk_snapshot"): ("risk_snapshot", {
        "backend/app/models/workflow_line.py": "the column (no writer sets it: always {})",
        "backend/app/services/today_service.py": "reads two booleans (prod_touch · high_risk), which the scrub keeps",
        "backend/app/services/workflow_sla_processor.py": "reads the same two booleans",
    }),
    ("workflow_role_assignments", "delegation_policy"): ("delegation_policy", {
        "backend/app/models/workflow_line.py": "the column (no writer sets it)",
        "backend/app/services/workflow_role_resolver.py": "reads one boolean (deputy_allowed), which the scrub keeps",
    }),
    ("workflow_role_assignments", "metadata"): ("assignment_metadata", {
        "backend/app/models/workflow_line.py": "the column (no writer, no reader)",
    }),
    ("insight_snapshots", "raw_payload"): ("raw_payload", {
        "backend/app/models/insight_snapshot.py": "the column",
        "backend/app/services/insight_snapshots.py": "writes the provider's answer as a debug copy",
        "backend/app/routers/insight_snapshots.py": "leaves it out of the list response",
    }),
}


def _files_naming(word: str) -> set[str]:
    pattern = re.compile(rf"\b{re.escape(word)}\b")
    found: set[str] = set()
    for base in SEARCHED:
        if not base.exists():
            continue
        for path in base.rglob("*"):
            if path.suffix not in SUFFIXES or not path.is_file():
                continue
            rel = path.relative_to(ROOT).as_posix()
            if "/org_transfer/" in rel or ".test." in rel or "/tests/" in rel or rel.endswith("_test.py"):
                continue
            if pattern.search(path.read_text(encoding="utf-8", errors="ignore")):
                found.add(rel)
    return found


def test_the_pinned_columns_are_scrub_columns_that_were_reviewed_as_needing_no_string():
    for column in PINNED:
        assert column in R.JSON_REVIEWED_EMPTY, f"{column} is not a reviewed-empty column any more: its pin belongs to whatever replaced it"


@pytest.mark.parametrize("column", sorted(PINNED), ids=lambda c: f"{c[0]}.{c[1]}")
def test_the_files_that_name_a_column_nothing_reads_are_the_ones_read_on_12_21(column):
    word, expected = PINNED[column]
    assert _files_naming(word) == set(expected), (
        f"`{word}` is now named by a different set of files than the ones read when {column} was judged to need no string. Read the new one: if it reads a string of this column, add its key "
        f"to JSON_ALLOWED_KEYS (and a keep case to test_a_column_keeps_what_its_code_reads); if not, say what it does here."
    )


def test_the_search_finds_what_it_is_looking_for_so_an_empty_result_cannot_pass_the_pins():
    assert _files_naming("generation_metadata"), "the search found nothing: the root or the suffixes are wrong"
    assert "backend/app/services/loop.py" in _files_naming("generation_metadata")
