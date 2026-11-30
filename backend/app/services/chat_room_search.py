"""story 5060 — find a word inside ONE chat room (the pure parts: the word → a LIKE pattern, a message → the piece around its first match).

The road itself (`GET /conversations/{id}/messages/search`, conversations.py) owns who may ask and which rows count; this module only turns
words into SQL text and long messages into short pieces, so both can be tested without a database.
"""
from __future__ import annotations

import re

SEARCH_WORD_MAX = 100          # characters of the asked word kept (a longer word is refused, not cut: a cut word finds other lines)
SNIPPET_BEFORE = 40            # characters kept before the first match
SNIPPET_AFTER = 80             # characters kept from the match on (the match itself included)
LIKE_ESCAPE = "\\"


def escape_like(word: str) -> str:
    """The word as LITERAL text inside a LIKE pattern: `%` `_` and the escape character mean themselves, never «anything».
    (`%` as the asked word must find only lines with a percent sign — not every line of the room.)"""
    return word.replace(LIKE_ESCAPE, LIKE_ESCAPE * 2).replace("%", LIKE_ESCAPE + "%").replace("_", LIKE_ESCAPE + "_")


def like_pattern(word: str) -> str:
    """`%word%` with the word escaped — a partial match anywhere in the line (Korean has no word boundary to respect)."""
    return "%" + escape_like(word) + "%"


def make_snippet(content: str, word: str) -> dict[str, object]:
    """A short piece of `content` around the first match of `word` (compared the way ILIKE compares: case-folded).

    Returns `{snippet, cut_before, cut_after}` — the two flags say a piece of the line was left out on that side (the screen draws «…»).
    A line the match cannot be located in (the database folds some letters the language does not) keeps its start: the hit is still
    shown, only without a centred piece. The screen finds every match inside the snippet by the word itself, so no offsets are sent
    (a character offset means different things in Python and in a browser for letters outside the basic plane)."""
    text = content or ""
    found = re.search(re.escape(word), text, re.IGNORECASE) if word else None   # the index is into the ORIGINAL text (a case-folded copy can change length)
    at = found.start() if found else -1
    if at < 0:
        start, end = 0, min(len(text), SNIPPET_BEFORE + SNIPPET_AFTER)
    else:
        start = max(0, at - SNIPPET_BEFORE)
        end = min(len(text), at + max(len(word), SNIPPET_AFTER))
        # never cut a snippet shorter than the word it must show, never longer than the bound plus the word
    piece = text[start:end]
    return {"snippet": piece, "cut_before": start > 0, "cut_after": end < len(text)}
