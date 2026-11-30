"""story 5066 AC6 — the `decision_request` form carries K2's blocks: `options` (2..6 → one `choices` block) and `actions` (1..4 → one `actions` block).

Red when: options do not become a `choices` block (the question in it · the options as given) · buttons do not become an `actions` block · the card with options says its question twice (the head of such a card is the
form's name — the question is the `choices` block's own line) · a card WITHOUT options changes from what it always was (head = the question) · a refusal of K2's rules (fewer than 2 options · more than 6 · a value used twice ·
two recommended · more than 4 buttons · a style outside the two) is not told by the slot's name (`values.options` · `values.actions`) · a key the entry does not have is taken.
"""
from __future__ import annotations

import pytest

from app.services import chat_presets as cp

OPTS = [{"value": "a", "label": "Roll back"}, {"value": "b", "label": "Fix forward", "hint": "two hours", "recommended": True}, {"value": "c", "label": "Wait"}]
ACTS = [{"value": "go", "label": "Deploy", "style": "primary"}, {"value": "stop", "label": "Cancel", "style": "danger", "confirm": "Really?"}]


def _types(blocks):
    return [b["type"] for b in blocks]


def test_options_become_one_choices_block_and_buttons_one_actions_block_in_the_order_a_person_reads():
    blocks = cp.expand("decision_request", {"question": "Which way?", "state": "waiting", "options": OPTS, "actions": ACTS, "reason": "the build is red", "meanwhile": "nothing ships", "next": "I act on your answer"}, "en")
    assert _types(blocks) == ["header", "status", "text", "choices", "actions", "fields", "next"], _types(blocks)  # (the reason BEFORE the options and the buttons: why it is asked is read first)
    choices = blocks[3]
    assert choices["question"] == "Which way?" and [o["value"] for o in choices["options"]] == ["a", "b", "c"]
    assert choices["options"][1] == {"value": "b", "label": "Fix forward", "hint": "two hours", "recommended": True}
    assert blocks[4]["actions"][1] == {"value": "stop", "label": "Cancel", "style": "danger", "confirm": "Really?"}
    # the question is said ONCE (by the choices block): the head is the form's name, in the organisation's language
    assert blocks[0] == {"type": "header", "text": "Decision request"}
    assert cp.expand("decision_request", {"question": "Which way?", "options": OPTS}, "ko")[0] == {"type": "header", "text": "결정 요청"}


def test_a_card_without_options_is_what_it_always_was_the_head_is_the_question():
    only_q = cp.expand("decision_request", {"question": "Ship it?", "reason": "tests are green"}, "en")
    assert _types(only_q) == ["header", "text"] and only_q[0] == {"type": "header", "text": "Ship it?"}
    buttons = cp.expand("decision_request", {"question": "Ship it?", "actions": ACTS}, "en")  # (buttons only: the question stays the head — no choices block carries it)
    assert _types(buttons) == ["header", "actions"] and buttons[0]["text"] == "Ship it?"


@pytest.mark.parametrize("values,slot", [
    ({"question": "q", "options": OPTS[:1]}, "values.options"),                                             # fewer than 2
    ({"question": "q", "options": [{"value": str(i), "label": "x"} for i in range(7)]}, "values.options"),   # more than 6 (the form's own limit)
    ({"question": "q", "options": [{"value": "a", "label": "x"}, {"value": "a", "label": "y"}]}, "values.options"),  # a value used twice
    ({"question": "q", "options": [{"value": "a", "label": "x", "recommended": True}, {"value": "b", "label": "y", "recommended": True}]}, "values.options"),  # two recommended
    ({"question": "q", "options": [{"value": "a"}, {"value": "b", "label": "y"}]}, "values.options"),       # an option without its label
    ({"question": "q", "options": [{"value": "a", "label": "x", "colour": "red"}, {"value": "b", "label": "y"}]}, "values.options"),  # a key the option does not have
    ({"question": "q", "actions": [{"value": str(i), "label": "x"} for i in range(5)]}, "values.actions"),   # more than 4 buttons
    ({"question": "q", "actions": [{"value": "a", "label": "x", "style": "loud"}]}, "values.actions"),       # a style outside the two
    ({"question": "q", "actions": [{"value": "a", "label": "x"}, {"value": "a", "label": "y"}]}, "values.actions"),  # a value used twice
])
def test_a_refusal_of_k2s_rules_is_told_by_the_slots_name(values, slot):
    with pytest.raises(cp.InvalidPresetError) as e:
        cp.expand("decision_request", values, "en")
    assert slot in str(e.value), (values, str(e.value))


def test_the_listing_names_the_new_slots_and_their_entry_keys_for_the_agent_that_reads_it():
    p = cp.PRESETS["decision_request"]
    slots = {s.name: s for s in p.slots}
    assert slots["options"].kind == "list" and slots["options"].limit == 6 and [s.name for s in slots["options"].item] == ["value", "label", "hint", "recommended"]
    assert slots["actions"].kind == "list" and slots["actions"].limit == 4 and [s.name for s in slots["actions"].item] == ["value", "label", "style", "confirm"]
    assert "value" in p.about and "pressed" in p.about
