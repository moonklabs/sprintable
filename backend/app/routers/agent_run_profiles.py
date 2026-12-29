"""story #4540 (E-DESKTOP-2 C-5) — the model and effort a desktop agent starts with.
Contract: doc «E-DESKTOP-2 C-5 — 에이전트 실행 프로필 계약» v1.1 (20764ba3) §2 · §3 · §4.

- GET /api/v2/agent-run-profile/options       — what the pickers offer (the measured table)
- GET /api/v2/agent-run-profile               — the daemon, with an agent's own key, right before a start: that agent's only
- GET /api/v2/agents/{id}/run-profile         — a person of the org; `can_change` says whether they may change it
- PUT /api/v2/agents/{id}/run-profile         — one agent (a person's own session)
- PUT /api/v2/agents/run-profile              — many agents, all or nothing (a person's own session)

Changing is the runtime PATCH's rule (creator · org owner/admin · never the system agent) and a person's own session only —
an agent key or a person's own API key gets 403. There is no restart here: a change is used from the next start, and
restarting one by one is the desktop app's (ⓓ).
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id_no_project_gate
from app.dependencies.database import get_db
from app.models.member import Member
from app.services import agent_run_profile as profiles
from app.services.member_resolver import is_active_owner, resolve_member

router = APIRouter(prefix="/api/v2", tags=["agent-run-profiles"])

_KEEP = "keep"


class OneChange(BaseModel):
    runtime: str | None = None  # absent: as it is
    model: str | None  # null: the runtime's default
    effort: str | None
    # story #4598 — «묻지 않고 일하기»: absent = as it is · a change of it is an org owner's only (the service: 403 owner_required)
    unattended: bool | None = None
    # harness P1 — absent = as it is · null = clear the cap
    max_runtime_seconds: int | None = None
    max_tokens: int | None = None


class BulkChange(BaseModel):
    agent_ids: list[uuid.UUID]
    runtime: str = _KEEP
    model: str | None = _KEEP
    effort: str | None = _KEEP
    unattended: bool | str = _KEEP  # story #4598 — a bool, or "keep" as the other fields
    max_runtime_seconds: int | None | str = _KEEP
    max_tokens: int | None | str = _KEEP


def _keep(value: Any) -> Any:
    return profiles.KEEP if value == _KEEP else value


def _cap_field(value: Any) -> Any:
    """Bulk cap field: the string "keep", null (clear), or a positive int. Anything else is 422."""
    if value == _KEEP:
        return profiles.KEEP
    if value is None or (isinstance(value, int) and not isinstance(value, bool)):
        return value
    raise HTTPException(status_code=422, detail={"code": "invalid_run_cap"})


async def _person_session(db: AsyncSession, auth: AuthContext, org_id: uuid.UUID):
    from app.routers.auth import _requires_interactive_session

    if _requires_interactive_session(auth):
        raise HTTPException(status_code=403, detail={"code": "person_session_required"})
    member = await resolve_member(auth, org_id, db)
    if member.type != "human":
        raise HTTPException(status_code=403, detail={"code": "person_session_required"})
    return member


@router.get("/agent-run-profile/options")
async def get_options(
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    return profiles.options()


@router.get("/agent-run-profile")
async def get_own_profile(
    project_id: str | None = None,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    caller = await resolve_member(auth, org_id, db)
    if caller.type != "agent":
        raise HTTPException(status_code=403, detail={"code": "agent_key_required"})
    member = await db.get(Member, uuid.UUID(str(caller.id)))
    if member is None or member.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Agent not found")
    view = await profiles.read_for_daemon(db, member=member)
    # story 4680 AC2: the role this agent was hired for (its own default persona; the field is left out when it has none)
    # the project the start is for: an empty or malformed id is simply «no project» (the profile — model · effort · version — is still read; the role is not given)
    try:
        project = uuid.UUID(project_id) if project_id else None
    except ValueError:
        project = None
    persona = await profiles.persona_for_daemon(db, member=member, project_id=project)
    if persona is not None:
        view["persona"] = persona
    return view


@router.get("/agents/{agent_id}/run-profile")
async def get_agent_profile(
    agent_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    person = await resolve_member(auth, org_id, db)  # story 5041 · PO 11-27: the read is a person or an agent; can_change stays false for an agent (it is worked out for this caller)
    view = await profiles.read_for_person(
        db, org_id=org_id, user_id=uuid.UUID(auth.user_id), agent_id=agent_id, actor_is_owner=await is_active_owner(db, person),
    )
    if person.type != "human":
        # story 5041 (Kadir's audit of 6018, L2): the write is a person's session only — an agent's read never says «you can change it» (`may_change` could say so for an agent that made this one)
        view["can_change"] = False
        view["can_change_unattended"] = False
    return view


@router.put("/agents/run-profile")
async def put_many_profiles(
    body: BulkChange,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    person = await _person_session(db, auth, org_id)
    if not isinstance(body.unattended, bool) and body.unattended != _KEEP:
        raise HTTPException(status_code=422, detail={"code": "invalid_unattended"})
    views = await profiles.change(
        db, org_id=org_id, user_id=uuid.UUID(auth.user_id), updated_by=uuid.UUID(str(person.id)),
        agent_ids=body.agent_ids, runtime=_keep(body.runtime), model=_keep(body.model), effort=_keep(body.effort),
        unattended=_keep(body.unattended),
        max_runtime_seconds=_cap_field(body.max_runtime_seconds),
        max_tokens=_cap_field(body.max_tokens),
        actor_is_owner=await is_active_owner(db, person),  # story #4598: the resolver's owner, as «원격 제어» (4585)
    )
    await db.commit()
    return {"profiles": views}


def _one_line(value: str | None, fallback: str, limit: int = 40) -> str:
    """a value the caller typed, as it may stand on an approval card: one line, printable characters only, short — never a line break or control text that could pass for the card's own words"""
    text = "".join(ch if ch.isprintable() else " " for ch in (value or ""))
    text = " ".join(text.split())
    return (text[:limit] if text else fallback)


def run_profile_card_label(agent_name: str, body: "OneChange") -> str:
    return f"{_one_line(agent_name, '—', 60)} → runtime {_one_line(body.runtime, '—')} · model {_one_line(body.model, 'default')} · effort {_one_line(body.effort, 'default')}"


@router.put("/agents/{agent_id}/run-profile")
async def put_agent_profile(
    request: Request,
    agent_id: uuid.UUID,
    body: OneChange,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    # story 5041 B4 — an AGENT may ASK for a change of another agent's runtime · model · effort (a card a person presses); «work without asking» (`unattended`) is NOT one of them — it stays a person's own switch (403 as before) — and the bulk road
    # stays a person's. The road is a person's session, so the setting never lets an agent through (no auto slot): always a card or a block.
    _caller = await resolve_member(auth, org_id, db)
    if _caller.type == "agent":
        from app.services import agent_action

        _refuse = HTTPException(status_code=403, detail={"code": "person_session_required"})
        if body.unattended is not None:
            raise _refuse
        _target = await db.get(Member, agent_id)
        _name = _target.name if _target is not None and _target.org_id == org_id and _target.deleted_at is None and _target.type == "agent" else None
        if _name is None:
            raise HTTPException(status_code=404, detail="Agent not found")
        _decision = await agent_action.gate_agent_for_org(
            request, db, auth=auth, agent=_caller, org_id=org_id, action_key="agent_run_profile.update", refuse=_refuse,
            target_label=run_profile_card_label(_name, body),
        )
        if _decision is None:  # never: «no auto slot» — and were it ever, the agent does not walk into the person path
            raise _refuse
        return _decision
    person = await _person_session(db, auth, org_id)
    actor_is_owner = await is_active_owner(db, person)  # story #4598: the resolver's owner, as «원격 제어» (4585)
    views = await profiles.change(
        db, org_id=org_id, user_id=uuid.UUID(auth.user_id), updated_by=uuid.UUID(str(person.id)),
        agent_ids=[agent_id], runtime=profiles.KEEP if body.runtime is None else body.runtime,
        model=body.model, effort=body.effort,
        unattended=profiles.KEEP if body.unattended is None else body.unattended, actor_is_owner=actor_is_owner,
        max_runtime_seconds=body.max_runtime_seconds if "max_runtime_seconds" in body.model_fields_set else profiles.KEEP,
        max_tokens=body.max_tokens if "max_tokens" in body.model_fields_set else profiles.KEEP,
    )
    await db.commit()
    view = views[0]
    view["can_change"] = True
    view["can_change_unattended"] = actor_is_owner  # story #4598
    return view


@router.delete("/agents/{agent_id}/run-profile/allowed-hosts/{host}")
async def remove_allowed_host(
    agent_id: uuid.UUID,
    host: str,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story #4580 — [빼기] on the agent's «허용 주소» list (a person, with the run profile's own rights · idempotent)."""
    person = await _person_session(db, auth, org_id)
    result = await profiles.remove_allowed_host(
        db, org_id=org_id, user_id=uuid.UUID(auth.user_id), updated_by=uuid.UUID(str(person.id)), agent_id=agent_id, host=host,
    )
    await db.commit()
    return result
