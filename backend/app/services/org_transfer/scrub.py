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
# a key name is read with case, `_`, `-`, `.` and spaces ignored: `apiKey` · `API_KEY` · `api-key` are one word. Any key name that CONTAINS one of these is a secret's name.
_SECRET_WORDS = (
    "apikey", "secret", "token", "password", "passwd", "passphrase", "credential", "privatekey", "authorization", "bearer", "accesskey", "signingkey", "encryptionkey", "sshkey",
    "cookie", "sessionid", "webhookurl",
)
_NAME_FIELDS = ("key", "name", "k", "id", "field", "label")
_VALUE_FIELDS = ("value", "val", "v", "secret")


def _norm(name: object) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name).lower())


def _secret_name(name: object) -> bool:
    n = _norm(name)
    return any(w in n for w in _SECRET_WORDS)


def scrub_json(value: Any) -> tuple[Any, int]:
    """(the value with secrets blanked to None, how many were blanked)"""
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        n = 0
        # the pair form: {"key": "api_key", "value": "…"} — the NAME is in one field and the secret in its sibling
        paired = next((v for f, v in value.items() if _norm(f) in _NAME_FIELDS and isinstance(v, str) and _secret_name(v)), None)
        for k, v in value.items():
            if (_secret_name(k) or (paired is not None and _norm(k) in _VALUE_FIELDS)) and isinstance(v, (str, list, dict)):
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
