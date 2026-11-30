"""story 5066 (K5c) — every form of the registry (services/chat_presets.py): the catalogue's cards as «a name + values». No database.

Red when: a form spreads to other blocks than its card · a form has no title in either language of the locale table · a slot hint carries Korean (the guard against hard-coded Korean in app/) · a form is listed without its slots ·
a stat's change is half given · a table row has another width than its columns · a chart series has another count than its labels · a card names its «who/when» wrong · the words a form adds itself are not in the organisation's language ·
a form that needs a block this vocabulary does not have (buttons · choices · an input · links · images) has crept in.
"""
from __future__ import annotations

import re

import pytest

from app.services import chat_blocks as cb
from app.services import chat_presets as cp
from app.services.i18n_catalog import t

REF = {"kind": "story", "ref": "0d6e953f-6d43-42c1-a87c-b023544497db"}
STAT = [{"label": "통과", "value": "3221"}, {"label": "실패", "value": "1", "delta_dir": "up", "delta_text": "+1", "delta_good": False}]
CHECKS = [{"label": "AC1", "state": "pass", "note": "ok"}, {"label": "AC2", "state": "wait"}]
STEPS = [{"label": "감지", "state": "done", "time": "07:10"}, {"label": "대응", "state": "active"}]

# form → (full values, the block types it spreads to, in order)
CASES: dict[str, tuple[dict, list[str]]] = {
    "status_report": ({"title": "t", "state": "working", "state_text": "n", "target": "5061", "commit": "b225c83", "branch": "feat/x", "checks": CHECKS, "finding": "f", "next": "n", "details": "d", "footnote": "f"},
                      ["header", "status", "fields", "checklist", "text", "details", "next", "context"]),
    "task_request": ({"title": "t", "goal": "g", "scope": "s", "done_when": "d", "evidence": "e", "assumption": "a", "next": "n"}, ["header", "fields", "text", "text", "next"]),
    "done_handoff": ({"title": "t", "state_text": "병합됨", "done_work": "w", "result": "r", "limits": "l", "next": "n", "next_who": "페드루"}, ["header", "status", "fields", "details", "next"]),
    "story_closed": ({"title": "t", "state_text": "s", "story": REF, "criteria": CHECKS, "limits": "l", "stats": STAT}, ["header", "status", "ref", "checklist", "details", "stat"]),
    "handoff": ({"title": "t", "from_who": "디캄포", "to_who": "미르코", "content": "c", "note": "n", "next": "n"}, ["header", "fields", "text", "fields", "next"]),
    "standup": ({"title": "t", "rows": [{"person": "디캄포", "yesterday": "a", "today": "b", "blocker": "c"}]}, ["header", "table"]),
    "decision_made": ({"title": "t", "question": "q", "choice": "c", "reason": "r", "condition": "k", "out_of_scope": "o"}, ["header", "fields", "text", "fields"]),
    "ci_result": ({"title": "t", "state": "failed", "state_text": "1건", "stats": STAT, "log": "FAIL x", "log_title": "실패한 줄", "cause_type": "회귀"}, ["header", "status", "stat", "code", "fields"]),
    "review_result": ({"title": "t", "state": "done", "stats": STAT, "findings": CHECKS, "next": "n"}, ["header", "status", "stat", "checklist", "next"]),
    "deployment": ({"title": "t", "environment": "dev", "version": "9b4e5275", "steps": STEPS, "state": "working"}, ["header", "fields", "steps", "status"]),
    "mutation_test": ({"title": "t", "stats": STAT, "rows": [{"mutant": "a", "result": "실패"}]}, ["header", "stat", "table"]),
    "metrics": ({"title": "t", "stats": STAT, "footnote": "기간"}, ["header", "stat", "context"]),
    "measurement": ({"title": "t", "measured": "m", "environment": "dev", "stats": STAT}, ["header", "fields", "stat"]),
    "comparison_table": ({"title": "t", "columns": ["방식", "결과"], "rows": [["a", "1"], ["b", "2"]]}, ["header", "table"]),
    "chart": ({"title": "t", "kind": "bar", "labels": ["24", "25"], "series": [{"name": "카드", "points": [0, 1.5]}]}, ["header", "chart"]),
    "blocked": ({"title": "t", "state_text": "확인을 기다려요", "blocked_on": "문구", "waiting_on": "유나", "since": "11-29", "needs": "두 줄", "next": "n"}, ["header", "status", "fields", "text", "next"]),
    "incident": ({"title": "t", "state_text": "높음", "impact": "i", "occurred_at": "07:10", "owner": "디캄포", "steps": STEPS}, ["header", "status", "fields", "steps"]),
    "correction": ({"title": "t", "before": "12개", "after": "13개", "about": REF, "next": "n"}, ["header", "fields", "ref", "next"]),
    "announcement": ({"title": "t", "body": "b", "footnote": "f"}, ["header", "text", "context"]),
    "event": ({"title": "t", "when": "12-01", "where": "B", "attendees": "셋"}, ["header", "fields"]),
}

# the forms the three earlier tests cover
EARLIER = {"progress_report", "pull_request", "decision_request"}


def test_the_registry_is_the_catalogues_cards_in_order_and_every_form_has_a_case():
    assert EARLIER | set(CASES) == set(cp.PRESETS), set(cp.PRESETS) ^ (EARLIER | set(CASES))
    assert len(cp.PRESETS) == 23


@pytest.mark.parametrize("name", sorted(CASES))
def test_each_form_spreads_to_its_cards_blocks(name):
    values, types = CASES[name]
    out = cp.expand(name, values)
    assert [b["type"] for b in out] == types, (name, [b["type"] for b in out])
    assert cb.normalize_blocks(out) == out  # (a spread is already what the send path stores)
    blocks, origin = cp.expand_with_origin(name, values)
    assert blocks == out and len(origin) == len(out) and all(origin)


@pytest.mark.parametrize("name", sorted(cp.PRESETS))
def test_each_form_is_named_in_both_languages_by_the_locale_table_and_its_slots_are_english(name):
    for loc in ("ko", "en"):
        title = t(f"chat_presets.title.{name}", loc)
        assert title and not title.startswith("chat_presets."), (name, loc)  # (a missing key would come back as itself)
    listed = next(p for p in cp.list_presets() if p["name"] == name)
    assert listed["about"] and not re.search(r"[가-힣]", listed["about"])
    stack = list(listed["slots"])
    while stack:
        s = stack.pop()
        assert not re.search(r"[가-힣]", s.get("hint", "")), (name, s["name"])
        stack.extend(s.get("item", []))


def test_the_words_a_form_adds_itself_follow_the_organisations_language():
    ko = cp.expand("blocked", CASES["blocked"][0])
    en = cp.expand("blocked", CASES["blocked"][0], "en")
    assert [f["label"] for f in ko[2]["fields"]] == ["막힌 일", "기다리는 사람", "언제부터"] and ko[3]["text"] == "해결에 필요한 것: 두 줄"
    assert [f["label"] for f in en[2]["fields"]] == ["Blocked on", "Waiting on", "Since"] and en[3]["text"] == "What unblocks this: 두 줄"
    assert cp.expand("standup", CASES["standup"][0], "en")[1]["columns"] == ["Person", "Yesterday", "Today", "Blocked"]
    assert cp.expand("correction", CASES["correction"][0], "en")[1]["fields"][0] == {"label": "Before", "value": "12개", "strike": True}


def test_a_forms_state_is_its_own_meaning_where_the_card_has_one():
    assert cp.expand("blocked", {"title": "t"})[1] == {"type": "status", "state": "blocked"}  # (a blocked card is blocked — the note beside it is optional)
    assert cp.expand("incident", {"title": "t", "state_text": "높음"})[1] == {"type": "status", "state": "failed", "text": "높음"}
    assert cp.expand("done_handoff", {"title": "t"})[1] == {"type": "status", "state": "done"}
    assert cp.expand("story_closed", {"title": "t", "story": REF})[2] == {"type": "ref", **REF}


def test_a_stats_change_is_given_whole_or_not_at_all():
    out = cp.expand("metrics", {"title": "t", "stats": [{"label": "응답", "value": "420", "unit": "ms", "delta_dir": "down", "delta_text": "−80", "delta_good": True}]})
    assert out[1]["items"][0] == {"label": "응답", "value": "420", "unit": "ms", "delta": {"dir": "down", "text": "−80", "good": True}}
    for half in ({"delta_dir": "up"}, {"delta_text": "+1"}):
        with pytest.raises(cp.InvalidPresetError) as e:
            cp.expand("metrics", {"title": "t", "stats": [{"label": "a", "value": "1", **half}]})
        assert "go together" in str(e.value) and e.value.slot == "stats"
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("metrics", {"title": "t", "stats": [{"label": "a", "value": "1", "delta_dir": "sideways", "delta_text": "x"}]})
    assert e.value.slot == "stats[0].delta_dir"


def test_a_table_has_one_cell_per_column_and_a_chart_one_number_per_label():
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("comparison_table", {"title": "t", "columns": ["a", "b"], "rows": [["1", "2"], ["only"]]})
    assert e.value.slot == "rows" and "exactly 2 cells" in str(e.value)
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("comparison_table", {"title": "t", "columns": ["a"] * 7, "rows": [["1"]]})
    assert e.value.slot == "columns" and "more than 6" in str(e.value)
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("comparison_table", {"title": "t", "columns": ["a"], "rows": [["x"] * 7]})
    assert e.value.slot == "rows"
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("chart", {"title": "t", "kind": "bar", "labels": ["a", "b"], "series": [{"name": "n", "points": [1]}]})
    assert e.value.slot == "series" and "exactly 2 numbers" in str(e.value)
    for bad in (-1, True, "1", float("nan"), float("inf")):
        with pytest.raises(cp.InvalidPresetError) as e:
            cp.expand("chart", {"title": "t", "kind": "line", "labels": ["a"], "series": [{"name": "n", "points": [bad]}]})
        assert e.value.slot == "series[0].points" or "series" in (e.value.slot or ""), (bad, e.value.slot)
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("chart", {"title": "t", "kind": "pie", "labels": ["a"], "series": [{"name": "n", "points": [1]}]})
    assert e.value.slot == "kind"
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("chart", {"title": "t", "kind": "bar", "labels": ["a"] * 13, "series": [{"name": "n", "points": [1] * 13}]})
    assert e.value.slot == "labels" and "more than 12" in str(e.value)


def test_the_standups_empty_cells_show_a_dash_and_its_rows_are_bounded():
    out = cp.expand("standup", {"title": "t", "rows": [{"person": "유나", "blocker": "6113"}]})
    assert out[1]["rows"] == [["유나", "—", "—", "6113"]]
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("standup", {"title": "t", "rows": [{"person": "a"}] * 21})
    assert e.value.slot == "rows" and "more than 20" in str(e.value)
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("standup", {"title": "t", "rows": [{"today": "x"}]})
    assert e.value.slot == "rows" and "person is required" in str(e.value)


def test_no_form_needs_a_block_the_vocabulary_does_not_have():
    """buttons · choices · an input (K2) and links · images (the address policy) are not drawn by any form — a form that needs them waits for those blocks"""
    for name, (values, types) in CASES.items():
        assert set(types) <= set(cb.BLOCK_TYPES), name
    for p in cp.PRESETS.values():
        for slot in p.slots:
            assert slot.kind in ("text", "enum", "list", "ref", "int", "bool", "strings", "grid", "numbers")


def test_a_limit_broken_by_one_of_a_blocks_slots_names_THAT_slot_not_its_neighbour():
    """a block made of more than one slot (a status = state + the note beside it · details = the content + its title · fields = one pair per slot · a chart = kind + labels + series): the 422 names the value the agent can fix"""
    def slot_of(name, values):
        with pytest.raises(cp.InvalidPresetError) as e:
            cp.expand(name, values)
        return e.value.slot

    ok = {"title": "t", "items": [{"label": "a", "status": "done"}]}
    assert slot_of("progress_report", {**ok, "state": "working", "state_text": "s" * 81}) == "state_text"  # (a status block: the note, not the state)
    assert slot_of("blocked", {"title": "t", "state_text": "s" * 81}) == "state_text"  # (a form's own fixed state: only the note can be wrong)
    assert slot_of("progress_report", {**ok, "details": "d", "details_title": "x" * 81}) == "details_title"
    assert slot_of("progress_report", {**ok, "next": "n", "next_who": "w" * 41}) == "next_who"
    assert slot_of("ci_result", {"title": "t", "log": "l", "log_title": "x" * 41}) == "log_title"
    assert slot_of("ci_result", {"title": "t", "log": "l" * 2000 + "x"}) == "log"
    # a fields block: the j-th PRESENT pair — an absent slot before it does not shift the answer
    assert slot_of("status_report", {"title": "t", "commit": "c" * 201, "branch": "b"}) == "commit"
    assert slot_of("status_report", {"title": "t", "target": "x", "branch": "b" * 201}) == "branch"
    assert slot_of("status_report", {"title": "t", "target": "x" * 201, "commit": "c", "branch": "b"}) == "target"
    assert slot_of("task_request", {"title": "t", "scope": "s" * 201}) == "scope"
    # a chart: labels · series · kind each by name
    assert slot_of("chart", {"title": "t", "kind": "bar", "labels": ["x" * 21], "series": [{"name": "n", "points": [1]}]}) == "labels"
    assert slot_of("chart", {"title": "t", "kind": "bar", "labels": ["a"], "series": [{"name": "n" * 25, "points": [1]}]}) == "series"


def test_every_form_has_a_kind_icon_in_the_web_and_the_web_names_no_other_form():
    from pathlib import Path

    ts = (Path(__file__).resolve().parents[2] / "apps/web/src/components/chat/blocks/block-presets.ts").read_text(encoding="utf-8")
    body = re.search(r"PRESET_ICON: Record<string, IconName> = \{(.*?)\};", ts, re.S).group(1)
    names = set(re.findall(r"^\s*([a-z_]+):", body, re.M))
    assert names == set(cp.PRESETS), names ^ set(cp.PRESETS)  # (the card's head tile: a form without an icon would be drawn with the default tile)
