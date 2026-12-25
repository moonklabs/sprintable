"""story 5216 (S7c-1) — the session door's request handler: ONE request in, ONE answer out (contracts/session-door-v1.md §3 · §6).

No socket, no frame, no clock of its own: the door's process (S7c-2) reads a RECORD, gives its payload to `DoorHandler.handle(connection, payload)` and writes back what it answers (or closes the door when it says
so). Each op is checked for SHAPE here, before any service is called (a missing, unknown, mistyped or misspelled field = `bad_request`; numbers per R6); the services of S1–S7b do the rest and keep their own
order of checks. Every refusal is one word of the page's closed list (§6).

What a refusal keeps: a nonce a step has SPENT stays spent (R10 · the approve_binding order says «from step 6 on a failure does not give the nonce back»), so a refused request is COMMITTED, not rolled back —
the services write nothing else on a refusal (savepoints). Only an error nobody expected rolls back, and answers `internal` (the log line carries the error's class, never its text).

Provisional (the page says the numbers are not measured): the rate limits below.
"""
from __future__ import annotations

import json
import logging
import re
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User
from app.services import gateway_approval as approval
from app.services import gateway_door_ops as door_ops
from app.services import gateway_presence as presence
from app.services import gateway_secret_op as secret_op
from app.services.gateway_invitation import KINDS, LEASE_SECONDS, ROLES, TTL_MAX_S, TTL_MIN_S, GatewayInvitationError, clean_person_name, ttl_in_range, abort as abort_attempt, confirm as confirm_attempt, consume as consume_invitation, create_invitation

log = logging.getLogger(__name__)

# ── provisional numbers (contract §9: the rate-limit numbers are not measured) — one place; S7d measures the normal flow against them ──────────────────────────────────────────────────────────────────────────────────────
RATE_PER_PIN_PER_MIN = 12
RATE_PER_HOST_PER_MIN = 60
RATE_WINDOW_S = 60.0
RATE_LIMITED_OPS = ("presence_challenge", "create_invitation", "consume", "confirm", "refresh_session")      # (the pin is named by consume · confirm · refresh_session; an invitation and a challenge have none: the host only — a challenge WRITES a nonce row each time)

U64_MAX = (1 << 64) - 1
INT64_MAX = (1 << 63) - 1       # the `generation` column is a bigint: a bigger number matches no line
DETAIL_MAX = 120
# what one connection remembers is bounded (provisional · a door that needs more is opened anew — the page's restart rule): the request ids it has seen, the rate keys it keeps
MAX_IDS_PER_CONNECTION = 100_000
MAX_RATE_KEYS = 1024

_HEX32, _HEX64 = re.compile(r"\A[0-9a-f]{32}\Z"), re.compile(r"\A[0-9a-f]{64}\Z")
_UUID = re.compile(r"\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z")
_U64 = re.compile(r"\A(0|[1-9][0-9]{0,19})\Z")

# §6 `confirm` aborting errors (R8): the host calls `abort` and cleans up its pin; every other refusal leaves the attempt pending
CONFIRM_ABORTING = frozenset({
    "invitation_unknown", "invitation_expired", "invitation_revoked", "binding_unknown", "binding_revoked", "membership_gone", "tuple_mismatch", "generation_mismatch", "lease_expired",
})
# the words of the page's §6 (closed list): a word that is not here is never sent — it is `internal`
WORDS = frozenset({
    "bad_request", "unknown_op", "too_large", "not_ready", "rate_limited", "plan_limit", "internal", "presence_missing", "presence_stale", "presence_bad_signature", "invitation_unknown", "invitation_expired",
    "invitation_locked", "invitation_revoked", "tuple_mismatch", "binding_unknown", "generation_mismatch", "lease_expired", "handle_mismatch", "approver_required", "binding_revoked", "membership_gone",
    "scope_forbidden", "role_forbidden", "pin_type_forbidden", "pin_reused", "approver_missing", "approver_unknown", "approval_bad_signature", "not_pending", "secret_request_unknown", "secret_request_not_open",
})

# service word → page word. The judgement calls are the ones the PR lists as «choices that can be turned over».
_INVITATION_WORDS = {
    "bad_kind": "bad_request", "bad_max_role": "bad_request", "bad_target": "bad_request", "bad_name": "bad_request", "bad_ttl": "bad_request", "use_self_kind": "bad_request", "account_not_verified": "bad_request",
    "invited_role_too_high": "role_forbidden", "creator_not_allowed": "role_forbidden", "bad_project": "scope_forbidden", "account_unavailable": "membership_gone", "plan_limit": "plan_limit",
    "presence_invalid": "presence_bad_signature", "nonce_invalid": "presence_stale",
}
_CONSUME_WORDS = {
    "nonce_invalid": "presence_stale", "presence_invalid": "presence_bad_signature", "invitation_not_found": "invitation_unknown", "bad_host_instance": "bad_request", "tuple_mismatch": "tuple_mismatch",
    "invitation_not_open": "invitation_expired", "invitation_locked": "invitation_locked", "organization_gone": "membership_gone", "account_unavailable": "membership_gone", "no_seat": "membership_gone",
    "creator_not_allowed": "role_forbidden", "project_gone": "scope_forbidden", "bad_host_id": "bad_request", "bad_pin_id": "bad_request", "bad_app_key_hash": "bad_request", "bad_kind": "bad_request",
    "bad_max_role": "bad_request", "invited_role_too_high": "role_forbidden", "bad_pin_type": "pin_type_forbidden", "pin_already_bound": "pin_reused", "key_already_bound": "pin_reused",
}
_CONFIRM_WORDS = {
    "nonce_invalid": "presence_stale", "presence_invalid": "presence_bad_signature", "not_found": "binding_unknown", "tuple_mismatch": "tuple_mismatch", "approval_required": "approver_required",
    "organization_gone": "membership_gone", "project_gone": "membership_gone", "no_seat": "membership_gone", "plan_limit": "membership_gone", "invitation_not_locked": "invitation_expired",
}


class _Bad(Exception):
    """a request the shape rules refuse (`bad_request` + a short detail)"""

    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


class _Refusal(Exception):
    def __init__(self, word: str, detail: str | None = None):
        super().__init__(word)
        self.word, self.detail = word, detail


# ── field checks (each returns the value to use, or raises `_Bad`) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
def _text_id(name: str):
    def check(v: object) -> str:
        if not isinstance(v, str) or not 1 <= len(v) <= 128:
            raise _Bad(f"{name}: 1..128 characters")
        return v
    return check


def _hex(name: str, rx: re.Pattern):
    def check(v: object) -> str:
        if not isinstance(v, str) or not rx.match(v):
            raise _Bad(f"{name}: wrong spelling")
        return v
    return check


def _uuid(name: str):
    def check(v: object) -> str:
        if not isinstance(v, str) or not _UUID.match(v):
            raise _Bad(f"{name}: lower-case uuid")
        return v
    return check


def _role(name: str):
    def check(v: object) -> str:
        if v not in ROLES:
            raise _Bad(f"{name}: owner | admin | member")
        return v
    return check


def _u64(name: str):
    def check(v: object) -> int:
        if not isinstance(v, str) or not _U64.match(v) or int(v) > U64_MAX:
            raise _Bad(f"{name}: decimal string up to 2^64-1")
        return int(v)
    return check


def _str(name: str, *, max_len: int = 4096):
    def check(v: object) -> str:
        if not isinstance(v, str) or len(v) > max_len:
            raise _Bad(f"{name}: a string")
        return v
    return check


def _obj(name: str):
    def check(v: object) -> dict:
        if not isinstance(v, dict):
            raise _Bad(f"{name}: an object")
        return v
    return check


def _list(name: str):
    def check(v: object) -> list:
        if not isinstance(v, list):
            raise _Bad(f"{name}: a list")
        return v
    return check


def _ttl(v: object) -> int:
    if type(v) is not int or not ttl_in_range(v):
        raise _Bad(f"ttl_s: integer {TTL_MIN_S}..{TTL_MAX_S}")
    return v


def _kind(v: object) -> str:
    if v not in KINDS:
        raise _Bad("kind: self | invited")
    return v


def _project_ids(v: object) -> list[str]:
    if not isinstance(v, list) or any(not isinstance(x, str) or not _UUID.match(x) for x in v):
        raise _Bad("project_ids: a list of lower-case uuids")
    if len(v) > 1:
        raise _Bad("project_ids: none or exactly one in v1")
    return list(v)


_HOST, _PIN, _KEY = _text_id("host_id"), _text_id("pin_id"), _hex("app_key_hash", _HEX64)
_ARGS: dict[str, dict[str, Callable[[object], Any]]] = {
    "presence_challenge": {"host_id": _HOST},
    "presence_key_register": {"host_id": _HOST, "public_key_x962": _str("public_key_x962", max_len=260), "presence": _obj("presence")},
    "create_invitation": {"host_id": _HOST, "kind": _kind, "account": _obj("account"), "max_role": _role("max_role"), "org_id": _uuid("org_id"), "project_ids": _project_ids, "ttl_s": _ttl, "presence": _obj("presence")},
    "consume": {"host_id": _HOST, "invitation_id": _hex("invitation_id", _HEX32), "binding_id": _uuid("binding_id"), "pin_type": _str("pin_type", max_len=64), "pin_id": _PIN, "app_key_hash": _KEY,
                "account_id": _uuid("account_id"), "role": _role("role"), "scope_hash": _hex("scope_hash", _HEX64), "host_instance_nonce": _hex("host_instance_nonce", _HEX32), "presence": _obj("presence")},
    "confirm": {"binding_id": _uuid("binding_id"), "invitation_id": _hex("invitation_id", _HEX32), "generation": _u64("generation"), "host_id": _HOST, "pin_type": _str("pin_type", max_len=64), "pin_id": _PIN,
                "app_key_hash": _KEY, "account_id": _uuid("account_id"), "role": _role("role"), "scope_hash": _hex("scope_hash", _HEX64), "attempt_handle": _hex("attempt_handle", _HEX32),
                "host_instance_nonce": _hex("host_instance_nonce", _HEX32), "presence": _obj("presence")},
    "abort": {"binding_id": _uuid("binding_id"), "generation": _u64("generation"), "attempt_handle": _hex("attempt_handle", _HEX32)},
    "issue_session": {"host_id": _HOST, "pin_id": _PIN, "app_key_hash": _KEY},
    "refresh_session": {"host_id": _HOST, "pin_id": _PIN, "app_key_hash": _KEY, "generation": _u64("generation")},
    "list_bindings": {"host_id": _HOST},
    "revoke": {"host_id": _HOST, "binding_id": _uuid("binding_id"), "reason": _str("reason", max_len=64)},
    "snapshot": {"host_id": _HOST},
    "set_approver_pins": {"host_id": _HOST, "pins": _list("pins")},
    "approve_binding": {"host_id": _HOST, "binding_id": _uuid("binding_id"), "generation": _u64("generation"), "pin_type": _str("pin_type", max_len=64), "pin_id": _PIN, "account_id": _uuid("account_id"),
                        "role": _role("role"), "scope_hash": _hex("scope_hash", _HEX64), "app_key_hash": _KEY, "host_instance_nonce": _hex("host_instance_nonce", _HEX32)},
    # [SID:5236] the owner's phone says yes to ONE secret operation a connected computer asked for; and the list of the requests that wait for that yes
    "authorize_secret_op": {"host_id": _HOST, "binding_id": _uuid("binding_id"), "generation": _u64("generation"), "request_handle": _hex("request_handle", _HEX32), "op": _str("op", max_len=32),
                            "agent_id": _uuid("agent_id"), "args_hash": _hex("args_hash", _HEX64)},
    "open_secret_op_requests": {"host_id": _HOST},
}
_OPTIONAL: dict[str, set[str]] = {"presence_challenge": {"key_id"}, "approve_binding": set()}
_APPROVAL_KEYS = ("nonce", "key_id", "sig")
_APPROVAL_OPS = ("approve_binding", "authorize_secret_op")


@dataclass
class Connection:
    """what the door keeps of one connection: whether `ready` was sent, the request ids used, the one host it speaks for, and the rate windows"""

    ready: bool = False
    host_id: str | None = None
    seen_ids: set[int] = field(default_factory=set)
    hits: dict[str, deque] = field(default_factory=dict)


@dataclass
class Answer:
    response: dict | None
    close: bool = False


def _ok(rid: int, result: dict) -> Answer:
    return Answer({"v": 1, "id": rid, "ok": True, "result": result})


def _err(rid: int, word: str, detail: str | None = None, *, abort: bool | None = None) -> Answer:
    if word not in WORDS:
        word, detail = "internal", None
    body: dict[str, Any] = {"v": 1, "id": rid, "ok": False, "err": word}
    if detail:
        body["detail"] = detail[:DETAIL_MAX]
    if abort is not None:
        body["abort"] = abort
    return Answer(body)


class _NotAnInteger:
    """what a fraction · exponent · NaN is read as: it is no number any field accepts (R6), but the request around it stays readable, so its `id` can still be answered"""

    def __init__(self, _text: str):
        pass


def _loads(raw: bytes) -> object:
    """strict: UTF-8, no repeated key; a number that is not a plain integer becomes `_NotAnInteger` (R6: bad_request, not a closed door)"""
    def pairs(items):
        out: dict = {}
        for k, v in items:
            if k in out:
                raise ValueError("repeated key")
            out[k] = v
        return out

    return json.loads(raw.decode("utf-8"), object_pairs_hook=pairs, parse_float=_NotAnInteger, parse_constant=_NotAnInteger)


class DoorHandler:
    def __init__(self, session_factory: Callable[[], AsyncSession], *, clock: Callable[[], float] = time.monotonic):
        self._sf = session_factory
        self._clock = clock

    # ── the one entry ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    async def handle(self, conn: Connection, payload: bytes) -> Answer:
        try:
            msg = _loads(payload)
        except (ValueError, UnicodeDecodeError, RecursionError):
            return Answer(None, close=True)          # nothing to answer to: no readable `id`
        rid = msg.get("id") if isinstance(msg, dict) else None
        if type(rid) is not int or not 0 <= rid <= 0xFFFFFFFF or rid in conn.seen_ids:
            return Answer(None, close=True)          # R7: an id that was used before (or none) closes the channel, no answer
        if len(conn.seen_ids) >= MAX_IDS_PER_CONNECTION:
            return Answer(None, close=True)          # a connection that has asked this many times is opened anew
        conn.seen_ids.add(rid)
        op, args = msg.get("op"), msg.get("args")
        aborts = op == "confirm"                     # EVERY refusal of a `confirm` (even before it is read further) says whether the attempt is over
        if not conn.ready:
            return _err(rid, "not_ready", abort=False if aborts else None)
        if set(msg) - {"v", "id", "op", "args"} or type(msg.get("v")) is not int or msg["v"] != 1 or not isinstance(op, str):
            return _err(rid, "bad_request", "request: v · id · op · args", abort=False if aborts else None)
        if op not in _ARGS:
            return _err(rid, "unknown_op")
        try:
            args = self._shape(op, args)
            self._pin_host(conn, args)
            if op in RATE_LIMITED_OPS and not self._allow(conn, args):
                raise _Refusal("rate_limited")
        except _Bad as e:
            return _err(rid, "bad_request", e.detail, abort=False if aborts else None)
        except _Refusal as r:
            return _err(rid, r.word, r.detail, abort=False if aborts else None)
        async with self._sf() as db:
            try:
                result = await _OPS[op](self, db, args)
                await db.commit()
                return _ok(rid, result)
            except _Refusal as r:
                await db.commit()                    # a nonce a step spent stays spent (R10)
                return _err(rid, r.word, r.detail, abort=(r.word in CONFIRM_ABORTING) if aborts else None)
            except _Bad as e:
                await db.rollback()
                return _err(rid, "bad_request", e.detail, abort=False if aborts else None)
            except Exception as exc:                 # noqa: BLE001 — every expected refusal was turned into `_Refusal` below; this is the one nobody expected
                await db.rollback()
                log.error("door op %s failed: %s", op, type(exc).__name__)
                return _err(rid, "internal", abort=False if aborts else None)

    # ── shape ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    def _shape(self, op: str, args: object) -> dict:
        if not isinstance(args, dict):
            raise _Bad("args: an object")
        spec, optional = _ARGS[op], _OPTIONAL.get(op, set())
        extra = set(args) - set(spec) - optional - ({"approval"} if op in _APPROVAL_OPS else set())
        if extra:
            raise _Bad("args: a field the op does not have")
        missing = [k for k in spec if k not in args]
        if missing:
            raise _Bad(f"args: missing {missing[0]}")
        out = {k: check(args[k]) for k, check in spec.items()}
        if op == "presence_challenge" and "key_id" in args:
            out["key_id"] = _hex("key_id", _HEX64)(args["key_id"])
        if op == "presence_key_register" and "key_id" in args:
            raise _Bad("key_id: a caller never chooses it")
        if op in _APPROVAL_OPS:
            if "approval" in args:                    # (a missing or non-object `approval` is the service's step 2, not a shape error)
                ap = args["approval"]
                if isinstance(ap, dict):
                    if set(ap) - set(_APPROVAL_KEYS) or any(not isinstance(ap[k], str) for k in ap):
                        raise _Bad("approval: nonce · key_id · sig as strings")
                out["approval"] = args["approval"]
            else:
                out["approval"] = None
        if op == "create_invitation":
            self._check_account(out["kind"], out["account"])
        if op == "authorize_secret_op" and out["op"] not in secret_op.OPS:
            raise _Bad("op: agent_key_issue | agent_key_revoke")
        return out

    @staticmethod
    def _check_account(kind: str, account: dict) -> None:
        mode = account.get("mode")
        if mode == "device_only":
            if set(account) != {"mode", "display_name"} or not isinstance(account["display_name"], str):
                raise _Bad("account: device_only needs display_name")
            if clean_person_name(account["display_name"]) is None:     # the service's own rule (one function): refused here, BEFORE the nonce is spent
                raise _Bad("display_name: the length the page allows")
        elif mode == "member":
            if set(account) != {"mode", "user_id"} or not isinstance(account["user_id"], str) or not _UUID.match(account["user_id"]):
                raise _Bad("account: member needs a user_id")
        else:
            raise _Bad("account: mode device_only | member")
        if kind == "self" and mode != "member":
            raise _Bad("account: a self invitation names the owner's own account")

    @staticmethod
    def _pin_host(conn: Connection, args: dict) -> None:
        """one connection speaks for one host: the first `host_id` it names; another one later is refused (a second belt behind the host id every op carries)"""
        host = args.get("host_id")
        if host is None:
            return
        if conn.host_id is None:
            conn.host_id = host
        elif conn.host_id != host:
            raise _Bad("host_id: this connection speaks for one host")

    # ── rate limits (provisional) ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    def _allow(self, conn: Connection, args: dict) -> bool:
        now = self._clock()
        keys = [(f"host:{args['host_id']}", RATE_PER_HOST_PER_MIN)]
        if "pin_id" in args:
            keys.append((f"pin:{args['host_id']}:{args['pin_id']}", RATE_PER_PIN_PER_MIN))
        if len(conn.hits) >= MAX_RATE_KEYS:
            for k in [k for k, q in conn.hits.items() if not q or now - q[-1] >= RATE_WINDOW_S]:
                del conn.hits[k]                     # a key whose newest hit is out of the window holds nothing
            if len(conn.hits) >= MAX_RATE_KEYS and any(key not in conn.hits for key, _ in keys):
                return False
        windows = []
        for key, limit in keys:
            q = conn.hits.setdefault(key, deque())
            while q and now - q[0] >= RATE_WINDOW_S:
                q.popleft()
            if len(q) >= limit:
                return False
            windows.append(q)
        for q in windows:
            q.append(now)
        return True


# ── the ops (each takes the checked args and answers the op's `result`, or raises `_Refusal`) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
def _word_of_door_error(e: door_ops.DoorOpError) -> _Refusal:
    return _Refusal(e.err, e.detail)


async def _op_presence_challenge(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    try:
        return await presence.issue_nonce(db, host_id=a["host_id"], key_id=a.get("key_id"))
    except presence.PresenceError as e:
        raise _Refusal(e.word) from None


async def _op_presence_key_register(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    try:
        return await presence.register_key(db, host_id=a["host_id"], public_key_x962_hex=a["public_key_x962"], key_id_sent=False, evidence=a["presence"])
    except presence.PresenceError as e:
        raise _Refusal(e.word) from None


async def _decide(db: AsyncSession, op: str, host_id: str, values: dict[str, str], evidence: dict) -> presence.Presence:
    try:
        return await presence.decide(db, op=op, host_id=host_id, values=values, evidence=evidence)
    except presence.PresenceError as e:
        raise _Refusal(e.word) from None


async def _op_create_invitation(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    kind, account, host = a["kind"], a["account"], a["host_id"]
    org_id = uuid.UUID(a["org_id"])
    project_id = uuid.UUID(a["project_ids"][0]) if a["project_ids"] else None
    existing: uuid.UUID | None = None
    new_name: str | None = None
    if kind == "self":
        created_by = uuid.UUID(account["user_id"])
        account_ref = f"member:{created_by}"
    else:
        if a["max_role"] != "member":
            raise _Refusal("role_forbidden", "an invited person is a member")
        makers = await door_ops.confirmed_self_accounts(db, host_id=host, org_id=org_id)
        if len(makers) != 1:
            raise _Refusal("role_forbidden", "no single confirmed self binding of this host names the maker" if makers else "no confirmed self binding on this host")
        created_by = makers[0]
        if account["mode"] == "member":
            existing = uuid.UUID(account["user_id"])
            account_ref = f"member:{existing}"
        else:
            new_name = clean_person_name(account["display_name"])
            account_ref = f"device_only:{new_name}"
    values = {"host_id": host, "kind": kind, "account_ref": account_ref, "max_role": a["max_role"], "org_id": str(org_id), "project_ids": "" if project_id is None else str(project_id), "ttl_s": str(a["ttl_s"])}
    pres = await _decide(db, "create_invitation", host, values, a["presence"])
    try:
        plain, row = await create_invitation(
            db, host_id=host, presence=pres, org_id=org_id, created_by=created_by, kind=kind, max_role=a["max_role"], project_id=project_id,
            existing_account_id=existing, new_person_name=new_name, ttl_s=a["ttl_s"],
        )
    except GatewayInvitationError as e:
        raise _Refusal(_INVITATION_WORDS.get(e.code, "internal"), e.code if e.code in _INVITATION_WORDS and _INVITATION_WORDS[e.code] == "bad_request" else None) from None
    await db.refresh(row)
    shown = new_name if new_name is not None else (await db.execute(select(User.display_name).where(User.id == row.account_user_id))).scalar_one_or_none() or ""
    return {
        "invitation_id": plain, "binding_id": str(row.planned_binding_id), "expires_at_ms": door_ops._ms(row.expires_at), "account": {"user_id": str(row.account_user_id), "display_name": shown},
        "role": row.max_role, "scope_hash": presence.scope_hash(org_id, [] if project_id is None else [project_id]),
    }


def _pin_type_or_refuse(a: dict) -> None:
    if a["pin_type"] != "workspace":
        raise _Refusal("pin_type_forbidden")


async def _op_consume(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    _pin_type_or_refuse(a)
    values = {k: a[k] for k in presence.MESSAGE_FIELDS["consume"]}
    pres = await _decide(db, "consume", a["host_id"], values, a["presence"])
    res = await consume_invitation(
        db, invitation_id=a["invitation_id"], binding_id=uuid.UUID(a["binding_id"]), host_id=a["host_id"], pin_id=a["pin_id"], app_key_hash=a["app_key_hash"], pin_type=a["pin_type"],
        host_instance_nonce=a["host_instance_nonce"], presence=pres,
    )
    if not res.ok:
        raise _Refusal(_CONSUME_WORDS.get(res.reason or "", "internal"))
    return {"attempt_handle": res.attempt_handle, "generation": str(res.generation), "lease_expires_in_s": LEASE_SECONDS, "requires_approver": bool(res.requires_approver)}


async def _op_confirm(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    _pin_type_or_refuse(a)
    if a["generation"] > INT64_MAX:
        raise _Refusal("generation_mismatch")
    values = {k: (str(a[k]) if k == "generation" else a[k]) for k in presence.MESSAGE_FIELDS["confirm"]}
    pres = await _decide(db, "confirm", a["host_id"], values, a["presence"])
    binding_id = uuid.UUID(a["binding_id"])
    res = await confirm_attempt(
        db, binding_id=binding_id, invitation_id=a["invitation_id"], generation=a["generation"], attempt_handle=a["attempt_handle"], host_id=a["host_id"], pin_id=a["pin_id"],
        app_key_hash=a["app_key_hash"], host_instance_nonce=a["host_instance_nonce"], presence=pres,
    )
    if not res.ok:
        if res.reason in ("refused", "not_pending"):
            word, _ = await door_ops.explain_refused_confirm(db, binding_id=binding_id, generation=a["generation"])
            raise _Refusal(word)
        raise _Refusal(_CONFIRM_WORDS.get(res.reason or "", "internal"))
    return {"generation": str(res.generation), "state": "confirmed"}


async def _op_abort(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    if a["generation"] > INT64_MAX:
        return {"aborted": False}
    res = await abort_attempt(db, binding_id=uuid.UUID(a["binding_id"]), generation=a["generation"], attempt_handle=a["attempt_handle"])
    return {"aborted": bool(res.ok)}


async def _op_issue_session(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    try:
        return await door_ops.issue_session(db, host_id=a["host_id"], pin_id=a["pin_id"], app_key_hash=a["app_key_hash"])
    except door_ops.DoorOpError as e:
        raise _word_of_door_error(e) from None


async def _op_refresh_session(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    if a["generation"] > INT64_MAX:
        raise _Refusal("generation_mismatch")
    try:
        return await door_ops.refresh_session(db, host_id=a["host_id"], pin_id=a["pin_id"], app_key_hash=a["app_key_hash"], generation=a["generation"])
    except door_ops.DoorOpError as e:
        raise _word_of_door_error(e) from None


async def _op_list_bindings(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    return await door_ops.list_bindings(db, host_id=a["host_id"])


async def _op_snapshot(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    return await door_ops.snapshot(db, host_id=a["host_id"])


async def _op_revoke(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    try:
        return await door_ops.revoke(db, host_id=a["host_id"], binding_id=uuid.UUID(a["binding_id"]), reason=a["reason"])
    except door_ops.DoorOpError as e:
        raise _word_of_door_error(e) from None


async def _op_set_approver_pins(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    try:
        return {"count": await approval.set_approver_pins(db, host_id=a["host_id"], pins=a["pins"])}
    except approval.ApprovalError as e:
        raise _Refusal(e.word) from None


async def _op_approve_binding(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    values = {k: (str(a[k]) if k == "generation" else a[k]) for k in approval.APPROVAL_FIELDS["approve_binding"]}
    try:
        await approval.approve_binding(db, host_id=a["host_id"], binding_id=uuid.UUID(a["binding_id"]), values=values, evidence=a["approval"])
    except approval.ApprovalError as e:
        raise _Refusal(e.word) from None
    return {"binding_id": a["binding_id"], "generation": str(a["generation"]), "state": "approved"}


async def _op_authorize_secret_op(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    if a["generation"] > INT64_MAX:
        raise _Refusal("generation_mismatch")
    values = {k: (str(a[k]) if k == "generation" else a[k]) for k in secret_op.SIGNED_FIELDS}
    try:
        await secret_op.authorize(db, host_id=a["host_id"], values=values, evidence=a["approval"])
    except approval.ApprovalError as e:
        raise _Refusal(e.word) from None
    return {"request_handle": a["request_handle"], "state": "approved"}


async def _op_open_secret_op_requests(h: DoorHandler, db: AsyncSession, a: dict) -> dict:
    return {"requests": await secret_op.open_requests(db, host_id=a["host_id"])}


_OPS: dict[str, Callable[[DoorHandler, AsyncSession, dict], Awaitable[dict]]] = {
    "presence_challenge": _op_presence_challenge, "presence_key_register": _op_presence_key_register, "create_invitation": _op_create_invitation, "consume": _op_consume, "confirm": _op_confirm,
    "abort": _op_abort, "issue_session": _op_issue_session, "refresh_session": _op_refresh_session, "list_bindings": _op_list_bindings, "revoke": _op_revoke, "snapshot": _op_snapshot,
    "set_approver_pins": _op_set_approver_pins, "approve_binding": _op_approve_binding,
    "authorize_secret_op": _op_authorize_secret_op, "open_secret_op_requests": _op_open_secret_op_requests,
}
