"""story 5081 — a refusal of an event publish, said in words a person reads.

The server refuses a publish in a few ways (a payload that does not fit the event's schema · a role/people-only limit · a missing event). The web shows `error.user_message` as it is
(`api-error-message.ts` — the one field the server marks «fine for a person to read»); the diagnostic `message` of these refusals is a jsonschema sentence or a developer sentence and must
never reach a screen. These helpers build the person's sentence from what the validator found — the NAME of the field and WHY, never its value (a value can be anything the sender typed).
"""
from __future__ import annotations

import re

from app.services.i18n_catalog import t

_MAX_FIELD_CHARS = 40
_MAX_NAMED_ROLES = 5

_KIND_KEY = {
    "unknown": "events.payload_unknown_field",
    "missing": "events.payload_missing_field",
    "mismatch": "events.payload_mismatch_field",
}
_KNOWN_ROLES = {"owner": "events.role_label_owner", "admin": "events.role_label_admin", "member": "events.role_label_member"}


def _clean(text: object, limit: int) -> str:
    """one line, bounded, and only letters · digits · `_` `-` `.` and spaces — a field name can be a key the SENDER typed, and the sentence is read by a web screen AND by clients that render
    Markdown (a key like `[x](https://…)` must not become a link or an image): every other character is shown as `?`"""
    s = re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f]", " ", str(text))).strip()
    s = "".join(ch if (ch.isalnum() or ch in "_-. ") else "?" for ch in s)
    return s if len(s) <= limit else s[: limit - 1] + "\u2026"


def payload_refusal_sentence(details: list[dict] | None, locale: str) -> str:
    """the sentence for a payload that does not fit the event: the first thing wrong, by field name · «and N more» when there are others.
    `details` = [{"kind": "unknown" | "missing" | "mismatch", "field": "<dotted path>"}] (the validator's, never a value); nothing usable → the plain «does not match» sentence."""
    seen: list[tuple[str, str]] = []
    for d in details or []:
        kind, field = str((d or {}).get("kind", "mismatch")), _clean((d or {}).get("field", ""), _MAX_FIELD_CHARS)
        if kind not in _KIND_KEY or not field or (kind, field) in seen:
            continue
        seen.append((kind, field))
    if not seen:
        return t("events.payload_refused", locale)
    kind, field = seen[0]
    sentence = t(_KIND_KEY[kind], locale, field=field)
    if len(seen) > 1:
        sentence += " " + t("events.payload_more", locale, more=len(seen) - 1)
    return sentence


def role_words(roles: object, locale: str) -> str:
    """«owner · admin» → the names a person knows; a role the catalog does not know is shown as it is (it is the organisation's own word)"""
    items = [roles] if isinstance(roles, str) else list(roles) if isinstance(roles, (list, tuple, set)) else []
    names = [t(_KNOWN_ROLES[str(r)], locale) if str(r) in _KNOWN_ROLES else _clean(r, 24) for r in items[:_MAX_NAMED_ROLES] if str(r).strip()]
    return " · ".join(names)


def action_denied_sentence(kind: str, locale: str, *, roles: object = None) -> str:
    """kind = "human_only" (only a person may press it) | "role" (only some roles may)"""
    if kind == "role":
        names = role_words(roles, locale)
        if names:
            return t("events.action_denied_role", locale, roles=names)
    return t("events.action_denied_human_only", locale)
