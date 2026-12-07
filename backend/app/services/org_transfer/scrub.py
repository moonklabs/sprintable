"""story 5154 — take the secrets out of a JSON value before it goes into a bundle.

A configuration column (an agent deployment's `config`, a persona's, a connector's `org_config` …) takes any JSON a caller sends, so a key can be sitting in it. Two things are
blanked, wherever they are in the value: the value under a key NAMED like a secret (`api_key`, `token`, `password`, `client_secret`, `authorization` …) when that value is text or a
structure, and any string that is SHAPED like a credential (a private-key block, `sk-…`, `ghp_…`, `xox…-…`, `AKIA…`, a three-part JWT). Numbers and true/false under such a key
stay (`max_tokens: 4096` is a setting, not a secret). The caller gets the count, never the value.
"""
from __future__ import annotations

import re
from typing import Any

SECRET_SHAPES = re.compile(
    r"(-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_\-]{20,}|\bghp_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bxox[abprs]-[A-Za-z0-9\-]{10,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,})"
)
_SECRET_KEY = re.compile(
    r"(^|[_\-. ])(api[_\-]?keys?|secrets?|tokens?|passwords?|passwd|credentials?|private[_\-]?keys?|authorization|auth[_\-]?header|bearer|access[_\-]?keys?|client[_\-]?secrets?)($|[_\-. ])",
    re.IGNORECASE,
)


def scrub_json(value: Any) -> tuple[Any, int]:
    """(the value with secrets blanked to None, how many were blanked)"""
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        n = 0
        for k, v in value.items():
            if _SECRET_KEY.search(str(k)) and isinstance(v, (str, list, dict)):
                out[k] = None
                n += 1
                continue
            nv, m = scrub_json(v)
            out[k] = nv
            n += m
        return out, n
    if isinstance(value, list):
        items, n = [], 0
        for v in value:
            nv, m = scrub_json(v)
            items.append(nv)
            n += m
        return items, n
    if isinstance(value, str) and SECRET_SHAPES.search(value):
        return None, 1
    return value, 0
