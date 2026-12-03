"""story 5055 ③ — retire the agents that were switched off long ago (services/agent_retire.py). `POST /api/v2/agent-retire` — an organisation owner / admin's PERSON session only (no agent key, no personal
`hu_live_` key — the same rule as pressing an approval card or setting an agent's policy); it answers a plan by default (`dry_run` true) and works `limit` agents at a time."""
from __future__ import annotations

import json
import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import DBAPIError
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id
from app.dependencies.database import get_db
from app.models.deletion_audit import DeletionAuditLog
from app.services import agent_retire
from app.services.member_resolver import resolve_member
from app.services.project_auth import is_org_owner_or_admin

router = APIRouter(prefix="/api/v2/agent-retire", tags=["agents"])


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


async def _admin_person(auth: AuthContext, org_id: uuid.UUID, session: AsyncSession):
    meta = (auth.claims or {}).get("app_metadata") or {}
    if meta.get("api_key_id") or meta.get("human_api_key_id"):
        raise _error(403, "AGENT_RETIRE_PERSON_SESSION_REQUIRED", "a person's session is required")
    who = await resolve_member(auth, org_id, session)
    if who.type != "human":
        raise _error(403, "AGENT_RETIRE_PERSON_SESSION_REQUIRED", "a person's session is required")
    if not await is_org_owner_or_admin(session, uuid.UUID(auth.user_id), org_id):
        raise _error(403, "AGENT_RETIRE_ADMIN_REQUIRED", "only an organization owner or admin may retire agents")
    return who


class RetireRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    older_than_days: int = Field(default=agent_retire.DEFAULT_OLDER_THAN_DAYS, ge=1, le=3650)
    limit: int = Field(default=agent_retire.DEFAULT_LIMIT, ge=1, le=agent_retire.MAX_LIMIT)
    dry_run: bool = True


@router.post("")
async def retire_inactive_agents(
    body: RetireRequest,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    who = await _admin_person(auth, org_id, session)
    from app.core.database import lift_statement_timeout

    await lift_statement_timeout(session)  # story 5120: a batch of up to 200 agents deletes their rows table by table — a statement may run longer than the request limit
    try:
        result = await agent_retire.retire_inactive(session, org_id, older_than_days=body.older_than_days, limit=body.limit, dry_run=body.dry_run)
    except DBAPIError as exc:
        if agent_retire.is_lock_conflict(exc):
            await session.rollback()   # nothing was retired; the same call can be pressed again
            raise _error(409, "AGENT_RETIRE_BUSY", "the agents are being changed right now — try again in a moment") from None
        raise
    if not body.dry_run and result["agents"]:
        # one audit line per run: who, how many, what went from which table
        session.add(DeletionAuditLog(
            id=uuid.uuid4(), org_id=org_id, actor_id=who.id, entity_type="agent_retire", entity_id=org_id,
            entity_title=f"{result['agents']} agents", note=json.dumps({"older_than_days": body.older_than_days, "rows": result["rows"]}, sort_keys=True),
        ))
    return result


# ── story 5122 — one agent, by the person who switched it off ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
# `POST /api/v2/agent-retire/{agent_id}` — the agent management tab's «지우기» on a SWITCHED-OFF agent. A person's session only (a key — an agent's or a person's — is refused, like the batch). WHO: the same
# rule as switching the agent off (`assert_agent_owner_mutable`: its creator while they still hold a seat, or an organisation admin; the server's own publisher is refused) — one rule, not a second one.
# `dry_run` (default FALSE here — the button asks the plan first with `dry_run: true` for the dialog's count of open stories, then presses with `false`).
class RetireOneRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dry_run: bool = False


async def _person_session(auth: AuthContext, org_id: uuid.UUID, session: AsyncSession):
    meta = (auth.claims or {}).get("app_metadata") or {}
    if meta.get("api_key_id") or meta.get("human_api_key_id"):
        raise _error(403, "AGENT_RETIRE_PERSON_SESSION_REQUIRED", "a person's session is required")
    who = await resolve_member(auth, org_id, session)
    if who.type != "human":
        raise _error(403, "AGENT_RETIRE_PERSON_SESSION_REQUIRED", "a person's session is required")
    return who


@router.post("/{agent_id}")
async def retire_one_agent(
    agent_id: uuid.UUID,
    body: RetireOneRequest,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    from app.dependencies.ownership import assert_agent_owner_mutable

    who = await _person_session(auth, org_id, session)
    agent = await assert_agent_owner_mutable(agent_id, session, org_id, uuid.UUID(auth.user_id))  # 404 · 403 · 409 SYSTEM_PUBLISHER_RESERVED — the rule of switching it off
    try:
        result = await agent_retire.retire_one(session, org_id, agent_id, dry_run=body.dry_run)
    except DBAPIError as exc:
        if agent_retire.is_lock_conflict(exc):
            await session.rollback()   # nothing was retired; the same call can be pressed again
            raise _error(409, "AGENT_RETIRE_BUSY", "the agent is being changed right now — try again in a moment") from None
        raise
    refused = result["refused"]
    if refused == agent_retire.REFUSED_NOT_FOUND:
        raise _error(404, "AGENT_RETIRE_NOT_FOUND", "no such agent in this organization")
    if refused == agent_retire.REFUSED_ALREADY_RETIRED:
        raise _error(409, "AGENT_RETIRE_ALREADY", "this agent is already deleted")
    if refused == agent_retire.REFUSED_STILL_ACTIVE:
        raise _error(409, "AGENT_RETIRE_STILL_ACTIVE", "switch the agent off first, then delete it")
    if not body.dry_run:
        session.add(DeletionAuditLog(
            id=uuid.uuid4(), org_id=org_id, actor_id=who.id, entity_type="agent_retire", entity_id=agent_id,
            entity_title=str(getattr(agent, "name", None) or "agent")[:200], note=json.dumps({"single": True, "rows": result["rows"]}, sort_keys=True),
        ))
    return {"agent_id": str(agent_id), **result}
