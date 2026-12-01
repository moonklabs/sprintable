"""story 5081 — the sentences of a refused event publish (pure: no database). The server-side road that carries them to `error.user_message` is in test_5081_event_refusal_words.py (real Postgres)."""
from __future__ import annotations

import json

import pytest

_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["stage", "owner"],
    "properties": {"stage": {"type": "string", "pattern": "^[a-z]+$"}, "owner": {"type": "string"}},
}


def test_the_sentence_names_the_field_and_why_never_a_value_and_stays_one_short_line():
    from app.services.event_definition_registry import InvalidEventPayloadError, validate_event_payload
    from app.services.event_refusal_words import payload_refusal_sentence

    def sentence(payload, lang):
        with pytest.raises(InvalidEventPayloadError) as e:
            validate_event_payload(_SCHEMA, payload)
        return payload_refusal_sentence(e.value.details, lang), e.value.details

    ko, details = sentence({"stage": "SECRET-VALUE-9", "owner": "x"}, "ko")
    assert ko == "stage 칸의 값이 이 이벤트가 받는 꼴과 맞지 않아요"  # the PO's own example, word for word
    assert "SECRET-VALUE-9" not in ko and "SECRET-VALUE-9" not in json.dumps(details)  # names only
    assert sentence({"stage": "SECRET-VALUE-9", "owner": "x"}, "en")[0] == "The value of 'stage' doesn't match what this event accepts"
    assert sentence({"stage": "ok"}, "ko")[0] == "owner 칸이 비어 있어요"
    assert sentence({"stage": "ok", "owner": "x", "nope": 1}, "ko")[0] == "nope 칸은 이 이벤트가 받지 않아요"
    many, _ = sentence({"a": 1, "b": 2, "c": 3, "stage": "ok", "owner": "x"}, "ko")
    assert many.endswith("(외 2곳)") and "\n" not in many
    both, both_details = sentence({}, "en")  # two required fields missing
    assert both == "The 'stage' field is empty (and 1 more)"
    assert both_details == [{"kind": "missing", "field": "stage"}, {"kind": "missing", "field": "owner"}]  # (one entry per field: a `required` finding is one per missing key and each lists all of them)
    long_key = "k" * 300 + "\n\x07tail"
    odd, _ = sentence({"stage": "ok", "owner": "x", long_key: 1}, "ko")
    assert len(odd) < 90 and "\n" not in odd and "\x07" not in odd and "…" in odd  # a typed key is cut and cleaned
    # a key the SENDER typed goes into the sentence: Markdown / HTML meta characters must not survive (a client that renders Markdown would draw a link or an image)
    evil, evil_details = sentence({"stage": "ok", "owner": "x", "[click](https://attacker.example/x)": 1, "<img src=x onerror=1>": 1}, "ko")
    named = evil.split(" 칸은")[0]  # (the field NAME part of the sentence — the catalog's own «(외 N곳)» has parentheses of its own)
    for ch in "[]()<>/:=*`~|!\\&#\"'":
        assert ch not in named, (ch, evil)
    assert "?" in named and named  # (the syntax is gone — shown as «?» — the sentence is still one short line)
    keep, _ = sentence({"stage": "ok", "owner": "x", "단계_이름-2.v": 1}, "ko")
    assert "단계_이름-2.v" in keep  # (a normal key — Korean letters · underscore · dash · dot — is shown as it is)
    # nothing usable → the plain sentence (never empty · never jsonschema's words)
    assert payload_refusal_sentence([], "ko") == "이 이벤트가 받는 값과 맞지 않아요"
    assert payload_refusal_sentence([{"kind": "mismatch", "field": ""}], "en") == "These values don't match what this event accepts"


def test_who_may_press_it_in_words_with_the_roles_a_person_knows():
    from app.services.event_refusal_words import action_denied_sentence, role_words

    assert action_denied_sentence("human_only", "ko") == "이 단추는 사람만 누를 수 있어요"
    assert action_denied_sentence("human_only", "en") == "Only a person can press this button"
    assert action_denied_sentence("role", "ko", roles=["owner", "admin"]) == "이 단추는 소유자 · 관리자 역할만 누를 수 있어요"
    assert action_denied_sentence("role", "en", roles=["admin"]) == "Only these roles can press this button: admin"
    assert role_words(["pm"], "ko") == "pm"  # the organisation's own word is shown as it is
    assert role_words("owner", "ko") == "소유자"
    assert action_denied_sentence("role", "ko", roles=[]) == "이 단추는 사람만 누를 수 있어요"  # no role to name → the people-only sentence, never an empty list
    assert len(role_words([f"r{i}" for i in range(30)], "ko").split(" · ")) == 5  # bounded


def test_the_catalog_has_every_refusal_sentence_in_both_languages():
    from app.services.i18n_catalog import t

    for lang in ("ko", "en"):
        assert "x" in t("events.payload_unknown_field", lang, field="x") and "x" in t("events.payload_missing_field", lang, field="x") and "x" in t("events.payload_mismatch_field", lang, field="x")
        assert "3" in t("events.payload_more", lang, more=3) and "R" in t("events.action_denied_role", lang, roles="R")
        for key in ("events.payload_refused", "events.payload_routing_invalid", "events.payload_extra_members_unknown", "events.payload_work_item_unknown", "events.action_denied_human_only",
                    "events.role_label_owner", "events.role_label_admin", "events.role_label_member"):
            assert t(key, lang)
