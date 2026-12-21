"""story 5154 — take the secrets out of a JSON value before it goes into a bundle.

A configuration column (an agent deployment's `config`, a persona's, a connector's `org_config` …) takes any JSON a caller sends, so a key can be sitting in it. Three things are
blanked, wherever they are in the value:
  1. the value under a key NAMED like a secret — read with case and separators ignored (`apiKey` · `API-KEY` · `Client Secret` · `pwd` · `auth`) — and, in the pair form
     `{"key": "api_key", "value": "…"}`, the value next to a secret-named name. Numbers and true/false stay (`max_tokens: 4096` is a setting, not a secret);
  2. a string SHAPED like a credential: a private-key block, `sk-…`, `ghp_…`, `xox…-…`, `AKIA…`, a three-part JWT, `Bearer …` / `Basic …`, a command-line flag that carries one
     (`--token=…`), a URL with a password in it (`https://user:pass@host`);
  3. a signed link: a URL whose query string carries a signature / token / key keeps its address and loses that query string.
`names=False` (the people's own content columns: messages' attachments, stories' …) applies 2 and 3 only: a person's JSON keeps its key names. The caller gets the count, never the value.
"""
from __future__ import annotations

import re
from typing import Any

SECRET_SHAPES = re.compile(
    r"(-----BEGIN [A-Z ]*PRIVATE KEY-----"
    r"|\bsk-[A-Za-z0-9_\-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bxox[abprs]-[A-Za-z0-9\-]{10,}|\bAKIA[0-9A-Z]{16}\b"
    r"|\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"
    r"|\b(?:Bearer|Basic)\s+(?:(?=[A-Za-z0-9._~+/=\-]*\d)[A-Za-z0-9._~+/=\-]{12,}|[A-Za-z0-9._~+/=\-]{16,})"
    r"|(?:^|\s)--?(?:[A-Za-z][A-Za-z0-9\-_]*)?(?:token|secret|password|passwd|pwd|key|auth)[A-Za-z0-9\-_]*[= ]\S+"
    r"|://[^/\s:@]+:[^/\s@]+@)",
    re.IGNORECASE,
)
_SIGNED_PARAM = re.compile(
    r"^(?:x-goog-[a-z\-]*|x-amz-[a-z\-]*|signature|sig|token|access[_\-]?token|id[_\-]?token|key|api[_\-]?key|apikey|password|passwd|pwd|secret|sas|se|sp|sv|skoid|sktid|auth|code|hmac|hash|mac|signed|policy|credential)$",
    re.IGNORECASE,
)
_URL = re.compile(r"^(https?://[^\s?#]+)\?([^\s#]*)(#\S*)?$", re.IGNORECASE)

# a key name is read with case, `_`, `-`, `.` and spaces ignored: any name that CONTAINS one of these words is a secret's name, as is a name that IS one of the short words
_SECRET_WORDS = (
    "apikey", "secret", "token", "password", "passwd", "passphrase", "credential", "privatekey", "authorization", "bearer", "accesskey", "signingkey", "encryptionkey", "sshkey",
    "cookie", "sessionid", "webhookurl", "authkey",
)
_SECRET_EXACT = frozenset({"pwd", "pass", "auth", "jwt", "pin", "otp", "sig", "signature", "dsn", "pem", "creds", "authheader", "xapikey"})
_NAME_FIELDS = ("key", "name", "k", "id", "field", "label")
_VALUE_FIELDS = ("value", "val", "v", "secret")


def _norm(name: object) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name).lower())


def _secret_name(name: object) -> bool:
    n = _norm(name)
    return n in _SECRET_EXACT or any(w in n for w in _SECRET_WORDS)


# What is done to a link depends on WHERE it sits (a name list can never be complete — `session` · `sid` · `ticket` · `oauth` · `passcode` … — so a configuration column does not use one):
#   · a configuration column (`names=True`): the string is free text under a key we keep (a post's title · subject · thread …) and nobody reviewed what a link in it carries, so ANY query string
#     and fragment goes and the link keeps its address (`strict`);
#   · a content column (what people wrote): carried as written; only a parameter on the fixed `_SIGNED_PARAM` list (signatures · tokens · keys) goes, as before this piece.
_URL_ANY = re.compile(r"^(https?://[^\s?#]*)([?#]\S*)?$", re.IGNORECASE)  # `*`: even `https://?token=x` (no host) loses its query


def _clean_url(s: str, strict: bool = False) -> tuple[str, int]:
    """a link keeps its address; `strict` drops the whole query string and fragment, otherwise only the parameters on the signed-link list go"""
    if strict:
        m2 = _URL_ANY.match(s)
        if not m2 or not m2.group(2):
            return s, 0
        return m2.group(1), 1
    m = _URL.match(s)
    if not m:
        return s, 0
    kept, dropped = [], 0
    for part in m.group(2).split("&"):
        if part and _SIGNED_PARAM.match(part.split("=", 1)[0]):
            dropped += 1
        elif part:
            kept.append(part)
    if not dropped:
        return s, 0
    return m.group(1) + (("?" + "&".join(kept)) if kept else "") + (m.group(3) or ""), 1


_URL_IN_TEXT = re.compile(r"https?://[^\s\"'<>]+", re.IGNORECASE)
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
# a mention token inside a sentence («[title](entity:doc:<id>)», the form a doc is named in a free-text key) names a row too; the id in it is held to the same rule as a bare id
_ENTITY_TOKEN_ID = re.compile(r"entity:[a-z_]+:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})")


def clean_text_links(s: str, strict: bool = False) -> tuple[str, int]:
    """a signed link that sits INSIDE a sentence loses its signature the same way a link that is the whole value does (`strict`: its whole query string and fragment).
    A link is a run of characters up to the next space or quote; in `strict` mode everything after the first `?` / `#` of that run goes. Known limit, on purpose: two markdown links glued
    together with no space (`[a](https://x/p?q=1)[b](https://y/r?s=2)`) are one run, so the second link is dropped with the first one's query string. Splitting such a run by looking for
    `)[` was tried and rejected: where one link ends and the next begins cannot be told from the characters alone (a URL inside another URL's query looked like a second link and its
    text survived) and the split recursed once per link (a long run overflowed the stack and would have aborted the export). Dropping is the safe side."""
    total = 0

    def one(m: re.Match[str]) -> str:
        nonlocal total
        url = m.group(0)
        kept_len = len(url.rstrip(".,;:!?)]}"))  # one slice, not one per character: a long run of closing brackets stays linear
        url, tail = url[:kept_len], url[kept_len:]
        cleaned, c = _clean_url(url, strict)
        total += c
        return cleaned + tail

    return _URL_IN_TEXT.sub(one, s), total


def scrub_json(
    value: Any, *, names: bool = True, allowed: frozenset[str] | None = None, blanked: dict[str, int] | None = None, valid_ids: frozenset[str] | None = None, _key: str | None = None,
) -> tuple[Any, int]:
    """(the value with secrets blanked, how many were blanked).

    `names=True` is a configuration column: secret-named keys and credential-shaped strings are blanked, and with `allowed` a string stays only under one of those key names (the
    nearest key above it; a list takes the key it sits under) — every other string is blanked and its key NAME counted in `blanked` (the name, never the value). Numbers, true/false
    and null stay. `valid_ids` (with `allowed`): a string under an allowed key that is a UUID stays only if it is one of these ids (this organization's people, projects and the
    organization itself) — an allowed key can name a row, and it must not name another organization's. `names=False` is a content column (what the organization wrote): its words are carried as written; the only thing taken out is the signature of a signed link."""
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        n = 0
        # the pair form: {"key": "api_key", "value": "…"} — the NAME is in one field and the secret in its sibling
        paired = names and next((v for f, v in value.items() if _norm(f) in _NAME_FIELDS and isinstance(v, str) and _secret_name(v)), None) is not None
        for k, v in value.items():
            if names and (_secret_name(k) or (paired and _norm(k) in _VALUE_FIELDS)) and isinstance(v, (str, list, dict)):
                out[k] = None
                n += 1
                continue
            # an allow list can say «every string below this key» (`"event_params.*"`: the keys under it are the event's own parameter names) or «every string» (`"*"`)
            below = frozenset({"*"}) if allowed is not None and f"{k}.*" in allowed else allowed
            nv, m = scrub_json(v, names=names, allowed=below, blanked=blanked, valid_ids=valid_ids, _key=str(k))
            out[k] = nv
            n += m
        return out, n
    if isinstance(value, list):
        items, n = [], 0
        for v in value:
            nv, m = scrub_json(v, names=names, allowed=allowed, blanked=blanked, valid_ids=valid_ids, _key=_key)
            items.append(nv)
            n += m
        return items, n
    if isinstance(value, str):
        if names and allowed is not None and "*" not in allowed and value != "" and (_key is None or _key not in allowed):
            if blanked is not None:
                blanked[_key or "<top level>"] = blanked.get(_key or "<top level>", 0) + 1
            return None, 1
        if names and allowed is not None and valid_ids is not None and (
            (_UUID.match(value) and value.lower() not in valid_ids) or any(i.lower() not in valid_ids for i in _ENTITY_TOKEN_ID.findall(value))
        ):
            if blanked is not None:
                blanked[f"{_key} (an id outside this organization)"] = blanked.get(f"{_key} (an id outside this organization)", 0) + 1
            return None, 1
        cleaned, c = clean_text_links(value, strict=bool(names and allowed is not None))
        if names and SECRET_SHAPES.search(cleaned):
            return None, 1
        if c:
            return cleaned, c
    return value, 0
