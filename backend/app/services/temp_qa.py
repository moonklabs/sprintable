"""[TEMP-QA] story cards must stay off the board (story #2187).

Live verification creates throwaway stories an agent cannot delete. The board hides
``is_excluded`` cards. A title that carries ``[TEMP-QA]`` and is not excluded inflates
visible counts, so create and update reject that combination.
"""
from __future__ import annotations

import re

_TEMP_QA = re.compile(r"\[TEMP-QA\]", re.IGNORECASE)

_MESSAGE = (
    "[TEMP-QA] stories must be created or updated with is_excluded=true "
    "so they stay off the board. Delete stays human-only."
)


class TempQaExcludedRequired(ValueError):
    """Title is a temporary QA card and is_excluded is not true."""


def is_temp_qa_title(title: str | None) -> bool:
    return bool(title and _TEMP_QA.search(title))


def assert_temp_qa_excluded(title: str | None, is_excluded: bool) -> None:
    """Raise when a [TEMP-QA] title would be counted on the board."""
    if is_temp_qa_title(title) and not is_excluded:
        raise TempQaExcludedRequired(_MESSAGE)
