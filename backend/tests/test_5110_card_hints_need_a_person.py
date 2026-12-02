"""story 5110 (PO 12-02) — the three CARD hints are for a room that has a PERSON in it.

Measured on dev 12-02 (24 h · 817 agent messages with digits · the real `send_hints`): 65 would carry `report_card`, 41 of them (63%) went to PO ↔ lane DMs — decisions · instructions · status lines between AGENTS. «Send it as a card» there is a wrong
word (nobody reads a card) and followed it makes lanes trade cards. `use_choices` (a numbered list → buttons) and `progress_card` (several objects → a progress card) say the same kind of thing — «show a person a card» — so the same gate (PO ruling 2).

Red when: any of the three comes back for `room_has_person=False` · any of the three is lost for `room_has_person=True` (a person's room keeps them exactly as before — the share that goes to people is unchanged) · the default of the new argument is not «has a person» (an
older caller would lose its hints) · `lifted_number_hint` (not a card hint: it says what a «#N» became) is silenced with the room."""
from __future__ import annotations

import uuid

import pytest

from app.services.chat_agent_help import send_hints
from tests.test_5100_report_card_hints import PO_REPORT

CHOICES = "어느 쪽으로 갈까요?\n1. 한 번에\n2. 나눠서"
PROGRESS = "#5101 은 끝났고 #5102 는 리뷰 중이며 #5103 는 시작 전인."
CASES = {"use_choices": CHOICES, "report_card": PO_REPORT, "progress_card": PROGRESS}


def _codes(content, **kw):
    args = dict(content=content, sender_is_agent=True, has_blocks=False, auto_story_ids=set())
    args.update(kw)
    return [h["code"] for h in send_hints(**args)]


@pytest.mark.parametrize("code", sorted(CASES))
def test_a_person_room_keeps_the_hint_exactly_as_before(code):
    assert _codes(CASES[code], room_has_person=True) == [code]
    assert _codes(CASES[code]) == [code]  # the argument's default is «has a person»: a caller that does not know the room keeps its hints


@pytest.mark.parametrize("code", sorted(CASES))
def test_a_room_of_agents_only_gets_none_of_the_three(code):
    assert _codes(CASES[code], room_has_person=False) == []


def test_the_lifted_number_hint_is_no_card_hint_and_stays_in_both_rooms():
    sid = uuid.uuid4()
    words = f"[#7](entity:story:{sid}) 를 봐 주길."
    for person in (True, False):
        assert [h["code"] for h in send_hints(content=words, sender_is_agent=True, has_blocks=False, auto_story_ids={sid}, room_has_person=person)], person


def test_blocks_and_a_persons_own_words_stay_hintless_whatever_the_room():
    for person in (True, False):
        assert _codes(PO_REPORT, has_blocks=True, room_has_person=person) == []
        assert _codes(PO_REPORT, sender_is_agent=False, room_has_person=person) == []
