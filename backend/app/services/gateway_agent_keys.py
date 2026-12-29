"""story 5236 (P2) — the three agent-key routes as a connected computer (a gateway session) reaches them: list · make (= replace) · end. The person's own paths in `routers/api_keys.py` are NOT changed; a gateway session takes the branch
here, and only here.

Every path asks the same four things in this order, before it touches a key: (C1) `assert_secret_issuer` — the binding is the owner's own, stored and current role owner/admin · (C0) `agent_in_scope` — the agent is inside what the
binding is bound to · (ⓔ) the person's own ownership rule (`assert_agent_owner[_mutable]`) — the gateway never widens it · and, for the two writes, the owner PHONE's approval of THIS request (C2).

A write has two rounds. Round 1 (no `request_handle`): the request row is written and COMMITTED, then the answer is 403 `secret_op_needs_approval` with the handle and the 4-digit code — no secret, no argument echoed. Round 2 (the
same body + the handle, 60 s later at most): the approval is spent in the SAME transaction that ends the old keys, makes the new one and records the result on the request row — that row IS the audit line (C4 · C6) — the commit guard of the route asks the line once more
before that transaction commits, and a failure anywhere gives the approval back. A make does NOT call `ensure_creator_allowlisted` (C8: the connected computer's reach never widens the list of who may wake the agent).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import HTTPException, Response
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import GatewayAuth
from app.dependencies.ownership import assert_agent_owner, assert_agent_owner_mutable
from app.models.api_key import ApiKey
from app.repositories.api_key import ApiKeyRepository
from app.schemas.api_key import ApiKeyCreatedResponse, ApiKeyResponse
from app.services import gateway_secret_op as gso
from app.services.recruit_service import acquire_agent_mutation_lock


def _word(e: gso.SecretOpError) -> HTTPException:
    return HTTPException(status_code=e.status_code, detail=e.word)


async def _before(db: AsyncSession, auth: GatewayAuth, org_id: uuid.UUID, agent_id: uuid.UUID, *, mutable: bool) -> None:
    """C1 · C0 · ⓔ — a refusal here has touched nothing"""
    try:
        await gso.assert_secret_issuer(db, auth, org_id)
    except gso.SecretOpError as e:
        raise _word(e) from None
    await gso.agent_in_scope(db, auth, agent_id, org_id)
    owner = uuid.UUID(auth.user_id)
    if mutable:
        await assert_agent_owner_mutable(agent_id, db, org_id, owner)
    else:
        await assert_agent_owner(agent_id, db, org_id, owner)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


async def list_keys(db: AsyncSession, repo: ApiKeyRepository, auth: GatewayAuth, org_id: uuid.UUID, agent_id: uuid.UUID) -> list[ApiKeyResponse]:
    """A1 — prefixes and dates only (`ApiKeyResponse` has no secret and no hash)"""
    await _before(db, auth, org_id, agent_id, mutable=False)
    return [ApiKeyResponse.model_validate(k) for k in await repo.list_by_member(agent_id)]


def needs_approval(request_handle: str, confirm_code: str) -> HTTPException:
    """round 1's answer: a STRUCTURED detail, so the word stays the envelope's `error.code` (a plain string detail would become code `FORBIDDEN` with the word in `error.message`, as `_word` below does). The shapes of both are pinned
    by `contracts/secret-op-refusal-shapes-v1.json`, which the connected-window screen's tests read too."""
    return HTTPException(status_code=403, detail={"code": gso.NEEDS_APPROVAL, "message": gso.NEEDS_APPROVAL, "request_handle": request_handle, "confirm_code": confirm_code})


async def _ask(db: AsyncSession, auth: GatewayAuth, **args) -> None:
    """round 1: the request row, committed, then the 403 that carries the handle · the code"""
    try:
        asked = await gso.create_request(db, auth, **args)
    except gso.SecretOpError as e:
        raise _word(e) from None
    await db.commit()
    raise needs_approval(asked.request_handle, asked.confirm_code)


async def _result(db: AsyncSession, request_handle: str, **result) -> None:
    """the audit of the operation: the request row says what was made or ended (C6 · the owner's phone is told from it) — no other table, no secret"""
    try:
        await gso.record_result(db, request_handle, **result)
    except gso.SecretOpError as e:
        raise _word(e) from None


async def issue_key(
    db: AsyncSession, repo: ApiKeyRepository, auth: GatewayAuth, org_id: uuid.UUID, agent_id: uuid.UUID, *, scope: list[str] | None, expires_at: datetime | None, request_handle: str | None, response: Response,
) -> ApiKeyCreatedResponse:
    """A2 — make a key (= replace: every live key of the agent ends in the same transaction)"""
    await _before(db, auth, org_id, agent_id, mutable=True)
    if request_handle is None:
        await _ask(db, auth, op=gso.OP_ISSUE, agent_id=agent_id, tool_scope=scope, expires_at=expires_at)
    try:
        if scope is None:
            raise gso.SecretOpError("scope_required", 422)
        if expires_at is None:
            raise gso.SecretOpError("expiry_required", 422)
        canonical, until = gso.canonical_scope(scope), gso.normalise_expiry(expires_at)
    except gso.SecretOpError as e:
        raise _word(e) from None
    await acquire_agent_mutation_lock(db, agent_id)
    try:
        await gso.spend_approval(db, auth, org_id=org_id, request_handle=request_handle, op=gso.OP_ISSUE, agent_id=agent_id, tool_scope=scope, expires_at=expires_at)
    except gso.SecretOpError as e:
        raise _word(e) from None
    ended = await repo.revoke_all_active(agent_id)
    key, plaintext = await repo.create(team_member_id=agent_id, scope=canonical, expires_at=until)
    await _result(db, request_handle, key_id=key.id, key_prefix=key.key_prefix, keys_ended=len(ended))
    _no_store(response)
    data = ApiKeyResponse.model_validate(key)
    return ApiKeyCreatedResponse(**data.model_dump(), api_key=plaintext)


async def revoke_key(
    db: AsyncSession, repo: ApiKeyRepository, auth: GatewayAuth, org_id: uuid.UUID, agent_id: uuid.UUID, key_id: uuid.UUID, *, request_handle: str | None,
) -> dict:
    """A3 — end one key of the agent (the owner's phone says yes to this very key)"""
    await _before(db, auth, org_id, agent_id, mutable=True)
    key = await repo.get(key_id)
    if key is None or key.team_member_id != agent_id or key.revoked_at is not None:
        raise HTTPException(status_code=404, detail="API key not found for this agent")      # (the same 404 as a key of an agent outside the binding: that agent was already «no agent» above · a key already ended is no key to end: no phone is asked for nothing, and its end time is not written over)
    if request_handle is None:
        await _ask(db, auth, op=gso.OP_REVOKE, agent_id=agent_id, key_id=key_id)
    await acquire_agent_mutation_lock(db, agent_id)
    try:
        await gso.spend_approval(db, auth, org_id=org_id, request_handle=request_handle, op=gso.OP_REVOKE, agent_id=agent_id, key_id=key_id)
    except gso.SecretOpError as e:
        raise _word(e) from None
    # the end is a compare-and-set on «still live»: a key another request ended since the look above is no key to end — the 404 rolls the transaction back, so the approval is given back and its end time is not written over (codex round 2)
    ended = (await db.execute(update(ApiKey).where(ApiKey.id == key_id, ApiKey.team_member_id == agent_id, ApiKey.revoked_at.is_(None)).values(revoked_at=datetime.now(timezone.utc)).returning(ApiKey.id))).first()
    if ended is None:
        raise HTTPException(status_code=404, detail="API key not found for this agent")
    await _result(db, request_handle, key_id=key_id, key_prefix=key.key_prefix, keys_ended=1)
    return {"ok": True}
