"""[SID:5236 · P1] a SECRET operation made from a connected computer: making or ending an agent's API key, with the owner's PHONE saying yes to that very request (design `5236-design-agent-keys-from-connected-computer.md` §4 C0–C8).

Three parts, each one small:

  · the request (`create_request`) — the connected computer asked: one row with the EXACT arguments, their hash, a 4-digit confirm code (the phone shows it, the computer shows it, the person compares) and a handle the
    computer sends again when it retries. One open request per binding; a new one ends the old one; one request per 10 seconds per binding.
  · the approval (`authorize`) — a door operation (`authorize_secret_op`): the owner's phone signs `request_handle · binding · generation · operation · agent · args_hash` (the same ECDSA P-256 / S1 message as every other
    approval, `gateway_approval.approval_message`); the server checks the signature, the nonce, the host's phone list, and that EVERY value is the request's own row. Reachable from the door only — never from a web route.
  · the spend (`spend_approval`) — the route that does the work calls it INSIDE its own transaction: ONE statement names the request, the binding at its current generation, the operation, the agent and the argument hash, and
    only then marks the approval spent. A refused statement spends nothing; a rolled-back transaction gives the approval back (60 s by the database clock).

Nothing here holds a secret. The key's plaintext is made by the route after the spend and goes to the one response, nowhere else.

`assert_secret_issuer` and `agent_in_scope` are the two questions a route asks BEFORE it creates a request: «is this binding a person's own computer with an owner / admin's authority» and «is this agent inside the binding».
"""
from __future__ import annotations

import hashlib
import secrets
import struct
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Mapping

from fastapi import HTTPException, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.gateway_binding import GatewayBinding
from app.models.gateway_secret_op import GatewaySecretOpRequest
from app.services import gateway_approval as approval
from app.services.gateway_approval import ApprovalError

OP_ISSUE = "agent_key_issue"
OP_REVOKE = "agent_key_revoke"
OPS = (OP_ISSUE, OP_REVOKE)
SIGNED_FIELDS = approval.APPROVAL_FIELDS["authorize_secret_op"]       # the values of the phone's signed message, in order (contract S line of `authorize_secret_op`)
REQUEST_OPEN_S = 60            # the phone has this long to say yes
APPROVAL_VALID_S = 60          # the computer has this long (from the yes) to do the work
REQUEST_GAP_S = 10             # one request per binding per 10 s
MAX_EXPIRY_DAYS = 365          # a key made from a connected computer never lasts longer (PO 12-25 ruling 5)
SECRET_ROLES = ("owner", "admin")

FORBIDDEN = "secret_op_forbidden"            # 403 — this binding may not make or end keys
NEEDS_APPROVAL = "secret_op_needs_approval"  # 403 — the request is made; the phone must say yes
NOT_AUTHORIZED = "secret_op_not_authorized"  # 403 — no valid approval for THIS request
RATE_LIMITED = "secret_op_rate_limited"      # 429 — one request per 10 s


class SecretOpError(Exception):
    """a refusal with the word the route answers (`status_code`, `word`)."""

    def __init__(self, word: str, status_code: int = 403):
        super().__init__(word)
        self.word, self.status_code = word, status_code


def _lp(x: bytes) -> bytes:
    """the contract's length prefix (two bytes, big endian) — the same as every signed message of the door"""
    if len(x) > 0xFFFF:
        raise ValueError("too long")
    return struct.pack(">H", len(x)) + x


# ── the arguments, in one spelling ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
def normalise_expiry(moment: datetime) -> datetime:
    """UTC, whole seconds (cut, never rounded) — the value the hash covers AND the value the key must be stored with, so the key can never outlive what the phone showed."""
    if moment.tzinfo is None:
        raise SecretOpError("expiry_required", 422)
    return moment.astimezone(timezone.utc).replace(microsecond=0)


def _uuid_text(v: object) -> str:
    return str(uuid.UUID(str(v)))


def canonical_scope(tool_scope: list[str]) -> list[str]:
    """sorted, no repeats; every entry a non-empty ASCII word (the keys' scope vocabulary is ASCII)"""
    if not isinstance(tool_scope, list) or not tool_scope or any(not isinstance(t, str) or not t or not t.isascii() or len(t) > 64 for t in tool_scope):
        raise SecretOpError("scope_required", 422)
    return sorted(set(tool_scope))


def args_hash(*, op: str, binding_id: object, generation: int, agent_id: object, tool_scope: list[str] | None, expires_at: datetime | None, key_id: object | None) -> bytes:
    """`SHA-256("secret-op-v1" ‖ lp(op) ‖ lp(binding_id) ‖ lp(generation) ‖ lp(agent_id) ‖ u16(count) ‖ lp(scope entry)… ‖ lp(expires_at) ‖ lp(key_id))` — the phone computes the same from what it SHOWS. Equal requests hash equal
    (scope order and repeats, uuid case, the time's zone and fraction do not matter); any other difference hashes differently. An issue has a scope and an expiry and no key; a revoke has a key and neither."""
    if op == OP_ISSUE:
        if key_id is not None or tool_scope is None or expires_at is None:
            raise ValueError("an issue names a scope and an expiry, and no key")
        scope, expiry, key = canonical_scope(tool_scope), normalise_expiry(expires_at).strftime("%Y-%m-%dT%H:%M:%SZ"), ""
    elif op == OP_REVOKE:
        if key_id is None or tool_scope is not None or expires_at is not None:
            raise ValueError("a revoke names a key, and no scope or expiry")
        scope, expiry, key = [], "", _uuid_text(key_id)
    else:
        raise ValueError("unknown operation")
    body = b"secret-op-v1" + _lp(op.encode()) + _lp(_uuid_text(binding_id).encode()) + _lp(str(int(generation)).encode()) + _lp(_uuid_text(agent_id).encode())
    body += struct.pack(">H", len(scope)) + b"".join(_lp(s.encode()) for s in scope) + _lp(expiry.encode()) + _lp(key.encode())
    return hashlib.sha256(body).digest()


def hash_of_row(row: GatewaySecretOpRequest) -> bytes:
    return args_hash(op=row.op, binding_id=row.binding_id, generation=row.generation, agent_id=row.agent_id, tool_scope=row.tool_scope, expires_at=row.expires_at, key_id=row.key_id)


# ── the two questions a route asks first ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def assert_secret_issuer(db: AsyncSession, auth, org_id: uuid.UUID) -> None:
    """C1 — all of it true, or `secret_op_forbidden` (403), before any key is touched: the binding is the person's OWN computer (`kind = self`), its STORED highest role is owner or admin, the role of THIS request (the
    least of the organization's · the project's · the binding's, read from the database now) is owner or admin, the binding is `confirmed` and belongs to this organization. A person's own session and an API key are not
    gateway sessions: they have nothing to prove here (the caller does not ask)."""
    row = (await db.execute(
        select(GatewayBinding.kind, GatewayBinding.max_role, GatewayBinding.state, GatewayBinding.org_id, GatewayBinding.account_user_id).where(GatewayBinding.id == auth.binding_id)
    )).first()
    if (row is None or row.state != "confirmed" or row.kind != "self" or row.max_role not in SECRET_ROLES or auth.role not in SECRET_ROLES
            or str(row.org_id) != str(org_id) or str(row.account_user_id) != str(auth.user_id)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=FORBIDDEN)


async def agent_in_scope(db: AsyncSession, auth, agent_id: uuid.UUID, org_id: uuid.UUID) -> None:
    """C0 — the agent is inside what the binding is bound to, or the answer is the one of «no such agent» (404): a binding of ONE project reaches the ACTIVE agents that hold a seat in THAT project; a binding of the whole
    organization reaches the organization's active agents (the ones that hold no project too) — the very predicate the list and the single read of a gateway session use (5228 AC2), so a key can never be made for an
    agent the session cannot even see. `assert_agent_owner_mutable` (the creator or an organization admin) is a SECOND question the route still asks: it reads the organization, never the project."""
    from app.repositories.team_member import TeamMemberRepository
    from app.services.gateway_scope import bound_project_of

    repo = TeamMemberRepository(db, org_id)
    bound = bound_project_of(auth)
    if bound is not None:
        seat = next((m for m in await repo.list(project_id=bound, type="agent", is_active=True) if m.id == agent_id), None)
    else:
        seat = await repo.get(agent_id) or await repo.get_projectless_agent(agent_id)
    if seat is None or seat.type != "agent" or not seat.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found")


# ── the request ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
@dataclass(frozen=True)
class Requested:
    request_handle: str
    confirm_code: str


async def create_request(
    db: AsyncSession, auth, *, op: str, agent_id: uuid.UUID, tool_scope: list[str] | None = None, expires_at: datetime | None = None, key_id: uuid.UUID | None = None,
) -> Requested:
    """the connected computer asked: one row. The caller COMMITS it before it answers 403 (an exception that rolls the transaction back would take the request with it). `secret_op_rate_limited` (429) when this binding
    asked less than 10 s ago; otherwise every still-open request of the binding is ended and the new one is the one open request."""
    if op == OP_ISSUE:
        if tool_scope is None:
            raise SecretOpError("scope_required", 422)            # «no scope» would mean every tool: a connected computer names its tools
        if expires_at is None:
            raise SecretOpError("expiry_required", 422)           # a connected computer never makes a key that does not end
        expires_at = normalise_expiry(expires_at)
        now = datetime.now(timezone.utc)
        if expires_at <= now or expires_at > now + timedelta(days=MAX_EXPIRY_DAYS):
            raise SecretOpError("expiry_out_of_range", 422)
        tool_scope = canonical_scope(tool_scope)
    digest = args_hash(op=op, binding_id=auth.binding_id, generation=auth.generation, agent_id=agent_id, tool_scope=tool_scope, expires_at=expires_at, key_id=key_id)
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"secret-op:{auth.binding_id}"})        # two requests of one binding do not interleave
    recent = (await db.execute(
        text("SELECT 1 FROM gateway_secret_op_requests WHERE binding_id = :b AND created_at > clock_timestamp() - make_interval(secs => :g) LIMIT 1"), {"b": auth.binding_id, "g": REQUEST_GAP_S},
    )).first()
    if recent is not None:
        raise SecretOpError(RATE_LIMITED, 429)
    await db.execute(
        text("UPDATE gateway_secret_op_requests SET cancelled_at = clock_timestamp() WHERE binding_id = :b AND consumed_at IS NULL AND cancelled_at IS NULL"), {"b": auth.binding_id},
    )
    host = (await db.execute(select(GatewayBinding.host_id).where(GatewayBinding.id == auth.binding_id))).scalar_one()
    row = GatewaySecretOpRequest(
        request_handle=secrets.token_hex(16), binding_id=auth.binding_id, host_id=host, generation=auth.generation, op=op, agent_id=agent_id, key_id=key_id, tool_scope=tool_scope,
        expires_at=expires_at, args_hash=digest, confirm_code=f"{secrets.randbelow(10000):04d}",
    )
    db.add(row)
    await db.flush()
    return Requested(row.request_handle, row.confirm_code)


# ── the approval (a door operation) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def authorize(db: AsyncSession, *, host_id: str, values: Mapping[str, str], evidence: object) -> bool:
    """the phone's signed «yes» for ONE request. `values` are exactly `SIGNED_FIELDS` (strings). Words (the door's): the approval words of `gateway_approval._verified` (a spent nonce stays spent), then
    `secret_request_unknown` (no such request of this host) · `secret_request_not_open` (already approved, spent, ended or older than 60 s) · `binding_revoked` · `generation_mismatch` · `tuple_mismatch` (a value that
    is not the request's own, the hash included)."""
    signed = await approval._verified(db, op="authorize_secret_op", host_id=host_id, values=values, evidence=evidence)
    row = (await db.execute(
        select(GatewaySecretOpRequest).where(GatewaySecretOpRequest.request_handle == values["request_handle"]).with_for_update().execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if row is None or row.host_id != host_id:
        raise ApprovalError("secret_request_unknown")
    binding = (await db.execute(text("SELECT state, generation FROM gateway_bindings WHERE id = :b FOR SHARE"), {"b": row.binding_id})).first()
    if binding is None or binding.state != "confirmed":
        raise ApprovalError("binding_revoked")
    if binding.generation != row.generation:
        raise ApprovalError("generation_mismatch")
    open_row = (await db.execute(
        text("SELECT 1 FROM gateway_secret_op_requests WHERE id = :i AND approved_at IS NULL AND consumed_at IS NULL AND cancelled_at IS NULL AND created_at >= clock_timestamp() - make_interval(secs => :s)"),
        {"i": row.id, "s": REQUEST_OPEN_S},
    )).first()
    if open_row is None:
        raise ApprovalError("secret_request_not_open")
    mine = {
        "host_id": row.host_id, "binding_id": str(row.binding_id), "generation": str(row.generation), "request_handle": row.request_handle, "op": row.op, "agent_id": str(row.agent_id),
        "args_hash": hash_of_row(row).hex(),
    }
    if any(values[k] != v for k, v in mine.items()):
        raise ApprovalError("tuple_mismatch")
    # (the age and the open state sit on THIS statement too: a transaction that waited past 60 s between the read above and here must not write a yes for an expired request — and it must change exactly ONE row)
    wrote = (await db.execute(
        text(
            "UPDATE gateway_secret_op_requests SET approved_at = clock_timestamp(), approver_key_id = :k, approval_nonce = :n, approval_signature = :s "
            "WHERE id = :i AND approved_at IS NULL AND consumed_at IS NULL AND cancelled_at IS NULL AND created_at >= clock_timestamp() - make_interval(secs => :t) RETURNING id"
        ),
        {"k": signed.key_id, "n": signed.nonce, "s": signed.signature, "i": row.id, "t": REQUEST_OPEN_S},
    )).first()
    if wrote is None:
        raise ApprovalError("secret_request_not_open")
    return True


async def open_requests(db: AsyncSession, *, host_id: str) -> list[dict]:
    """what the host's supervisor shows the phone: the requests of THIS host that wait for a yes (not older than 60 s, binding still confirmed at the generation they were made at), with every value a person must read
    before they say yes — and the hash the phone signs. Plain words and numbers; no key, no secret."""
    rows = (await db.execute(
        text(
            "SELECT r.request_handle, r.binding_id, r.generation, r.op, r.agent_id, r.key_id, r.tool_scope, r.expires_at, r.args_hash, r.confirm_code, r.created_at, b.pin_id, "
            "(SELECT m.name FROM members m WHERE m.id = r.agent_id) AS agent_name, "
            "(SELECT count(*) FROM agent_api_keys k WHERE k.team_member_id = r.agent_id AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > clock_timestamp())) AS active_keys "
            "FROM gateway_secret_op_requests r JOIN gateway_bindings b ON b.id = r.binding_id "
            "WHERE r.host_id = :h AND r.approved_at IS NULL AND r.consumed_at IS NULL AND r.cancelled_at IS NULL AND r.created_at >= clock_timestamp() - make_interval(secs => :s) "
            "AND b.state = 'confirmed' AND b.generation = r.generation ORDER BY r.created_at, r.id"
        ),
        {"h": host_id, "s": REQUEST_OPEN_S},
    )).all()
    return [
        {
            "request_handle": r.request_handle, "binding_id": str(r.binding_id), "generation": str(r.generation), "op": r.op, "agent_id": str(r.agent_id), "agent_name": r.agent_name or "",
            "key_id": None if r.key_id is None else str(r.key_id), "tool_scope": r.tool_scope, "expires_at": None if r.expires_at is None else r.expires_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "active_keys": int(r.active_keys), "pin_id": r.pin_id, "confirm_code": r.confirm_code, "args_hash": bytes(r.args_hash).hex(), "created_at_ms": int(r.created_at.timestamp() * 1000),
        }
        for r in rows
    ]


# ── the spend (the route's own transaction) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async def spend_approval(
    db: AsyncSession, auth, *, org_id: uuid.UUID, request_handle: str, op: str, agent_id: uuid.UUID, tool_scope: list[str] | None = None, expires_at: datetime | None = None, key_id: uuid.UUID | None = None,
) -> None:
    """ONE statement: the request named by `request_handle` is this binding at its CURRENT generation, this operation, this agent, this very argument hash, approved less than 60 s ago by a phone that is still on the host's
    list, not spent, not ended — and the binding is still `confirmed` at that generation. Then it is spent. Otherwise `secret_op_not_authorized` (403) and nothing changed. The caller runs this FIRST in the
    transaction that also revokes the old keys, makes the new one, writes the audit line and commits (the commit guard of a gateway write reads the binding once more); a rollback gives the approval back.
    C0 again, AT THE SPEND: the phone said yes to an agent that was inside the binding's scope when asked; the agent is read once more here, in the transaction that spends the approval, and an agent that has since
    left the scope or been switched off is «no such agent» (404 `HTTPException`, NOT a `SecretOpError`: the route lets it through as the answer) with the approval left unspent. `org_id` must be the session's own
    organization (`secret_op_not_authorized` otherwise). NO row lock is taken on the agent · its seat · its grants (codex rounds 2-3 asked for them and found a new unlocked source each time — `members`,
    `agent_project_profiles`, `project_access`; the locks would also cross the commit guard's `org_members` / `project` order): a seat change that commits in the milliseconds between this read and the commit is
    NOT stopped, and that is accepted — the owner's phone said yes to THIS agent a few seconds ago, and that yes (not the seat) is what lets the key be made; the route takes the ownership check (`assert_agent_owner_mutable`) in the same transaction."""
    if str(org_id) != str(auth.org_id):
        raise SecretOpError(NOT_AUTHORIZED)                      # (the organization is the session's own: a caller cannot name another one to widen what the agent check reads)
    await agent_in_scope(db, auth, agent_id, org_id)
    try:
        digest = args_hash(op=op, binding_id=auth.binding_id, generation=auth.generation, agent_id=agent_id, tool_scope=tool_scope, expires_at=expires_at, key_id=key_id)
    except ValueError:
        raise SecretOpError(NOT_AUTHORIZED) from None
    got = (await db.execute(
        text(
            "UPDATE gateway_secret_op_requests r SET consumed_at = clock_timestamp() "
            "WHERE r.request_handle = :h AND r.binding_id = :b AND r.generation = :g AND r.op = :op AND r.agent_id = :a AND r.args_hash = :d "
            "AND r.approved_at IS NOT NULL AND r.consumed_at IS NULL AND r.cancelled_at IS NULL AND r.approved_at >= clock_timestamp() - make_interval(secs => :s) "
            "AND EXISTS (SELECT 1 FROM gateway_bindings gb WHERE gb.id = r.binding_id AND gb.state = 'confirmed' AND gb.generation = r.generation) "
            "AND EXISTS (SELECT 1 FROM gateway_approver_pins p WHERE p.host_id = r.host_id AND p.key_id = r.approver_key_id) RETURNING r.id"
        ),
        {"h": request_handle, "b": auth.binding_id, "g": auth.generation, "op": op, "a": agent_id, "d": digest, "s": APPROVAL_VALID_S},
    )).first()
    if got is None:
        raise SecretOpError(NOT_AUTHORIZED)


async def record_result(db: AsyncSession, request_handle: str, *, key_id: uuid.UUID, key_prefix: str, keys_ended: int) -> None:
    """the record of what the spend DID (the audit of this operation — the request row IS the audit line: who asked, from which binding, the exact arguments, the phone's yes, the spend, and now the result). Once, only on
    a row that was spent and has no result yet; never a secret (the prefix is the display prefix the key list shows)."""
    done = (await db.execute(
        text(
            "UPDATE gateway_secret_op_requests SET result_key_id = :k, result_key_prefix = :p, keys_ended = :n "
            "WHERE request_handle = :h AND consumed_at IS NOT NULL AND result_key_id IS NULL RETURNING id"
        ),
        {"k": key_id, "p": key_prefix, "n": keys_ended, "h": request_handle},
    )).first()
    if done is None:
        raise SecretOpError(NOT_AUTHORIZED)


async def spent_id(db: AsyncSession, request_handle: str) -> uuid.UUID | None:
    """the request row of a handle (the audit line and the notice name it); None when there is none"""
    return (await db.execute(select(GatewaySecretOpRequest.id).where(GatewaySecretOpRequest.request_handle == request_handle))).scalar_one_or_none()
