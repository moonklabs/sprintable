"""story 5169 — 생각을 끌 수 없는 모델(Gemini 3.x · 2.5 Pro · 모르는 모델)에서도 답 자리가 남는다.

dev 실측(12-08 17:55Z · 회고 종합 1회): gemini-3.1-pro-preview가 생각 토큰 489를 쓰고 답 9토큰에서 MAX_TOKENS로 잘려 종합이 502로 실패했다
(코드는 thinking_budget=0 · 한도 512를 보냈다). 이 파일은 «모델 종류에 맞는 생각 설정 + 답 자리가 남는 한도»가 실제 SDK 설정에 실리는 것을 고정한다.
이름 표는 «끌 수 있다고 확인된 것»만 적고(2.5 Flash 계열) 나머지는 전부 «못 끔»으로 간다 — 모르는 모델이 와도 같은 실패가 나지 않게.
실 Vertex 호출은 하지 않는다(외부 API · 크레딧 · 네트워크 회피) — SDK 호출부는 mock, 설정 만들기는 진짜 코드를 태운다.
"""
from __future__ import annotations

import os
from unittest.mock import MagicMock, patch

import pytest
from google.genai import types

from app.services.llm_client import (
    DEFAULT_MAX_OUTPUT_TOKENS,
    THINKING_HEADROOM_TOKENS,
    generate_text,
    generation_config_kwargs,
    thinking_can_be_off,
)

_GEMINI_3 = ["gemini-3.1-pro-preview", "gemini-3.5-flash"]
_CAN_BE_OFF = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-flash-preview-09-2025"]
_CANNOT_BE_OFF_BUT_NOT_3 = ["gemini-2.5-pro", "gemini-2.5-pro-preview-06-05"]
_UNKNOWN = ["gemini-4-ultra", "some-future-model", ""]
# 그림 변종 — 생각 설정을 받지 않는다(모르는 모델과 같은 길: 생각 설정 없음 + 한도 여유)
_IMAGE_VARIANTS = ["gemini-2.5-flash-image", "gemini-3-pro-image-preview", "gemini-3.1-flash-image"]
# Vertex가 받는 이름 꼴 — 같은 모델은 같은 쪽으로 가야 한다(codex 5169)
_FORMS = [("models/gemini-2.5-flash", "gemini-2.5-flash"), ("publishers/google/models/gemini-3.1-pro-preview", "gemini-3.1-pro-preview"),
          ("projects/p/locations/global/publishers/google/models/gemini-2.5-pro", "gemini-2.5-pro"), ("Gemini-2.5-Flash", "gemini-2.5-flash"),
          ("  gemini-3.5-flash ", "gemini-3.5-flash")]


@pytest.mark.parametrize("model", _GEMINI_3)
def test_gemini_3_gets_thinking_level_low_and_no_budget(model):
    tc = generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS)["thinking_config"]
    assert tc.thinking_level == types.ThinkingLevel.LOW
    assert tc.thinking_budget is None  # 3.x는 예산과 수준을 함께 받지 않는다 — 예산 0을 또 보내지 않음


@pytest.mark.parametrize("model", _CAN_BE_OFF)
def test_flash_25_family_still_turns_thinking_off_with_budget_zero_and_unchanged_cap(model):
    kw = generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS)
    assert kw["thinking_config"].thinking_budget == 0
    assert kw["thinking_config"].thinking_level is None
    assert kw["max_output_tokens"] == DEFAULT_MAX_OUTPUT_TOKENS  # 끌 수 있는 모델은 과금 안전핀을 건드리지 않는다


@pytest.mark.parametrize("model", _CANNOT_BE_OFF_BUT_NOT_3)
def test_pro_25_cannot_be_turned_off_so_it_gets_the_minimum_budget_not_zero(model):
    tc = generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS)["thinking_config"]
    assert tc.thinking_budget == 128  # 2.5 Pro는 0을 400으로 거절한다(Vertex 문서) — 최소값
    assert tc.thinking_level is None


@pytest.mark.parametrize("model", _UNKNOWN)
def test_unknown_model_sends_no_thinking_knob_but_still_keeps_room_for_the_answer(model):
    kw = generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS)
    assert "thinking_config" not in kw  # 어느 손잡이가 맞는지 모름 — 틀린 손잡이는 400 → 기능 전체 실패
    assert kw["max_output_tokens"] == DEFAULT_MAX_OUTPUT_TOKENS + THINKING_HEADROOM_TOKENS


@pytest.mark.parametrize("model", _GEMINI_3 + _CANNOT_BE_OFF_BUT_NOT_3 + _UNKNOWN)
def test_models_that_cannot_be_turned_off_keep_room_for_the_answer_on_top_of_thinking(model):
    kw = generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS)
    assert kw["max_output_tokens"] == DEFAULT_MAX_OUTPUT_TOKENS + THINKING_HEADROOM_TOKENS
    # dev 실측: 생각 489 + 답 «9에서 잘림». 한도가 생각 몫을 얹은 값이어야 답 자리가 남는다.
    assert kw["max_output_tokens"] > 489 + DEFAULT_MAX_OUTPUT_TOKENS


def test_caller_chosen_cap_is_the_answer_cap_and_headroom_is_added_on_top():
    assert generation_config_kwargs("gemini-3.1-pro-preview", 128)["max_output_tokens"] == 128 + THINKING_HEADROOM_TOKENS
    assert generation_config_kwargs("gemini-2.5-flash", 128)["max_output_tokens"] == 128


def test_response_schema_still_sets_json_mime_for_every_model_kind():
    schema = {"type": "object", "properties": {"items": {"type": "array"}}}
    for model in ("gemini-3.1-pro-preview", "gemini-2.5-flash", "gemini-2.5-pro", "some-future-model"):
        kw = generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS, schema)
        assert kw["response_mime_type"] == "application/json"
        assert kw["response_json_schema"] == schema
        assert "response_mime_type" not in generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS)


def test_name_table_says_can_be_off_only_for_the_confirmed_flash_family():
    assert all(thinking_can_be_off(m) for m in _CAN_BE_OFF)
    assert not any(thinking_can_be_off(m) for m in _GEMINI_3 + _CANNOT_BE_OFF_BUT_NOT_3 + _UNKNOWN)


def _config_sent_to_sdk_for(model: str):
    fake = MagicMock()
    fake.text = "ok"
    fake.usage_metadata = None
    fake.candidates = []
    with patch.dict(os.environ, {"GOOGLE_APPLICATION_CREDENTIALS": "/fake/path.json"}), \
         patch("google.genai.Client") as client_cls:
        client_cls.return_value.models.generate_content.return_value = fake
        assert generate_text("회고 항목을 종합해 줘", model=model, location="global") == "ok"
        return client_cls.return_value.models.generate_content.call_args.kwargs["config"]


def test_generate_text_sends_the_gemini_3_settings_to_the_sdk():
    cfg = _config_sent_to_sdk_for("gemini-3.1-pro-preview")
    assert cfg.thinking_config.thinking_level == types.ThinkingLevel.LOW
    assert cfg.thinking_config.thinking_budget is None
    assert cfg.max_output_tokens == DEFAULT_MAX_OUTPUT_TOKENS + THINKING_HEADROOM_TOKENS


def test_generate_text_sends_the_flash_25_settings_to_the_sdk():
    cfg = _config_sent_to_sdk_for("gemini-2.5-flash")
    assert cfg.thinking_config.thinking_budget == 0
    assert cfg.max_output_tokens == DEFAULT_MAX_OUTPUT_TOKENS


def test_generate_text_sends_no_thinking_config_for_an_unknown_model():
    cfg = _config_sent_to_sdk_for("some-future-model")
    assert cfg.thinking_config is None
    assert cfg.max_output_tokens == DEFAULT_MAX_OUTPUT_TOKENS + THINKING_HEADROOM_TOKENS


@pytest.mark.parametrize("model", _IMAGE_VARIANTS)
def test_image_variants_send_no_thinking_knob_even_with_a_flash_or_3_name(model):
    kw = generation_config_kwargs(model, DEFAULT_MAX_OUTPUT_TOKENS)
    assert "thinking_config" not in kw  # 2.5 Flash Image에 예산 0, 3.x Image에 LOW를 보내면 400 → None
    assert kw["max_output_tokens"] == DEFAULT_MAX_OUTPUT_TOKENS + THINKING_HEADROOM_TOKENS
    assert not thinking_can_be_off(model)


@pytest.mark.parametrize("spelled,bare", _FORMS)
def test_vertex_name_forms_are_classified_like_the_bare_id(spelled, bare):
    a = generation_config_kwargs(spelled, DEFAULT_MAX_OUTPUT_TOKENS)
    b = generation_config_kwargs(bare, DEFAULT_MAX_OUTPUT_TOKENS)
    assert a["max_output_tokens"] == b["max_output_tokens"]
    assert a["thinking_config"] == b["thinking_config"]
    assert thinking_can_be_off(spelled) == thinking_can_be_off(bare)
