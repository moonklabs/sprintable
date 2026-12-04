"""story #4424 — desktop setup code · confirm · exchange · disconnect (contract in `app/services/desktop_setup.py`).

`setup-codes` and `exchange` take no login (the desktop app carries no web session; the exchange is guarded by the PKCE
verifier only) and are rate limited per address; `confirm` and the disconnect need a person's session (org owner/admin) — an
agent key is refused there. Answers never carry more than the contract: the plaintext keys exist only in the first `200`
of an exchange."""
from __future__ import annotations

import unicodedata
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rate_limit import hit_person_limits, open_setup_limiter
from app.dependencies.auth import AuthContext, bearer_scheme, get_current_user, get_verified_org_id_no_project_gate
from app.dependencies.database import get_db
from app.services import capability_set
from app.services import desktop_device_token_codes as device_codes
from app.services.desktop_setup import (
    AGENT_TOOLS_CAP,
    DesktopSetupError,
    RoleChoice,
    bad_agent_tool_names,
    list_attachable_agents,
    list_move_extra_agents,
    confirm_move_setup,
    confirm_setup,
    confirm_setup_first_project,
    confirm_setup_new_org,
    confirm_solo_setup,
    confirm_solo_setup_new_org,
    create_setup_code,
    exchange_setup,
    exchange_urls,
    list_setup_recipes,
    list_setups,
    person_names,
    revoke_setup,
    setup_agent_room,
    setup_hands,
    setup_project_room,
    setup_status,
)

router = APIRouter(prefix="/api/v2/desktop", tags=["desktop"])

# closed code → status (the desktop app acts on the status: 410 = start again · 403/404 = refused)
_STATUS = {
    "code_not_found": 404,
    "setup_not_found": 404,
    "recipe_not_found": 404,
    "verifier_mismatch": 403,
    "not_org_admin": 403,
    "code_expired": 410,
    "code_used": 410,
    "already_confirmed": 409,
    "computer_changing": 409,  # story 4734: setups of the computer kept appearing while it was being locked — nothing was changed, try again
    "computer_too_large": 409,  # story 4734: the org has more setups than the grouping reads — a computer-wide act would leave some out
    "setup_disconnected": 409,
    "remote_control_off": 409,  # story #4535 — the device's org turned «원격 제어» off  # story #4548 — the device was disconnected (its token code can no longer be confirmed or exchanged)
    "roles_invalid": 422,
    "request_invalid": 422,
    "service_unavailable": 503,
    "human_stage_needs_member": 422,
    "no_agent_role": 422,
    "recipe_too_large": 422,
    # story 4427 (나): the new-organization path — the person already has one (use the usual confirm) · has an invite (join)
    "has_organization": 409,
    "pending_invites": 409,
    # story 4496: no project chosen, and the organization has projects — the web picks one of them (none is made)
    "project_required": 409,
    # story #4565: an existing agent to attach — not an active agent of this org on a desktop runtime (another org's, none, a
    # person, an inactive one, another runtime: all read the same) · not yet in the setup's project
    "agent_not_found": 404,
    "agent_not_in_project": 422,
    # story #4576: a move (no recipe) takes only agents the organization already has — a new-agent or «me» row is refused
    "move_needs_existing_agents": 422,
    # story #4576 (PO 04:24Z): the app that made the code did not say it can take a move (an app from before) — update the app
    "app_cannot_move": 409,
    # story 4711: the app that made the code did not say it can take a solo setup (an app from before) — update the app
    "app_cannot_solo": 409,
    # story 4784: the name the person typed for the new agent is taken by an active agent of the organization — the answer names the free one
    "agent_name_taken": 409,
}


def _error(e: DesktopSetupError) -> HTTPException:
    return HTTPException(status_code=_STATUS.get(e.code, 400), detail={"code": e.code, "message": e.detail or e.code, **e.extra})


def _human_only(auth: AuthContext) -> uuid.UUID:
    """A person at a browser, not a key: an agent key never confirms or disconnects a setup (it would make agents and keys for
    itself), and neither does a person's own API key (hu_live_ — codex 01a10155 T1 · PO 10:59Z: a script holding an admin's key
    would skip «a person confirms on the web» and take a device token). The same rule set-password already uses."""
    from app.routers.auth import _requires_interactive_session

    if _requires_interactive_session(auth):
        raise HTTPException(status_code=403, detail={"code": "person_session_required", "message": "a person's session is required"})
    return uuid.UUID(str(auth.user_id))


async def _person_or_open_screen(request: Request, db: AsyncSession, auth: AuthContext, org_id: uuid.UUID | None = None) -> uuid.UUID:
    """story 5041 (A1, PO 11-28) — the READ roads of the desktop setup page: a person's session as before; an AGENT is answered the same 403 and a CARD with a button to the screen is put in front of the person (nothing is kept to approve) —
    no plain 403 is left on a road an agent is asked to read. A person's own API key and every caller that is not an agent get the road's own refusal, unchanged. The organisation is the road's own, or the one the agent's key carries."""
    try:
        return _human_only(auth)
    except HTTPException as refusal:
        from app.services.agent_action import SCREENS, OpenScreenRequired, calling_agent

        oid = org_id
        claimed = auth.org_id or ((getattr(auth, "claims", None) or {}).get("app_metadata") or {}).get("org_id")
        if oid is None and claimed:
            try:
                oid = uuid.UUID(str(claimed))
            except ValueError:
                oid = None
        agent = await calling_agent(db, auth, oid, request) if (oid is not None and "desktop_setups" in SCREENS) else None
        if agent is not None:
            raise OpenScreenRequired("desktop_setups", org_id=oid, agent=agent, detail=refusal.detail) from None
        raise


class SetupCodeRequest(BaseModel):
    challenge: str = Field(min_length=43, max_length=43)
    device_name: str = Field(min_length=1, max_length=200)
    # story #4576 (PO 04:24Z): what this app can take — «move» (a move's exchange: agents with no recipe role or stages). Words
    # this server does not know are left out; an app from before sends none (the web then offers no «옮기기»)
    capabilities: list[str] | None = Field(default=None, max_length=8)


class SetupCodeResponse(BaseModel):
    code: str
    expires_at: datetime
    # PO 12:21Z — the app's step events carry it (header `X-Setup-Event-Token`) to be counted; given once, only its hash kept
    event_token: str
    setup_id: uuid.UUID  # not a secret — the app passes it to the web page (`&setup=`) so pre-confirm steps can be keyed


@router.post("/setup-codes", status_code=201, response_model=SetupCodeResponse)
@open_setup_limiter.limit("10/minute")  # per user IP (PO 13:04Z)
async def post_setup_code(request: Request, response: Response, body: SetupCodeRequest, db: AsyncSession = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    try:
        code, expires_at, setup_id, event_token = await create_setup_code(
            db, challenge=body.challenge, device_name=body.device_name, capabilities=[c[:32] for c in (body.capabilities or [])],
        )
    except DesktopSetupError as e:
        raise _error(e) from None
    await db.commit()
    return SetupCodeResponse(code=code, expires_at=expires_at, setup_id=setup_id, event_token=event_token)


# abuse caps for the request body (generous — the product's own limits are judged with a closed code, PO 06:04Z)
ROLE_FIELD_CAP = 1000
ROLES_FIELD_CAP = 500


class RoleIn(BaseModel):
    """One setup row: `{role, runtime}` — a new agent on that runtime — or `{role, owner: "me"}` — the person confirming holds
    it (an either row only · Qadir 4834 · PO 05:21Z ⒜) — or `{role, agent_id}` — an existing agent (story #4565). Exactly one.

    PO 06:04Z — the schema only caps sizes against abuse (generous); every rule a person can break — exactly one of runtime /
    owner, a known runtime, a repeated role, the product's limits — is judged by bind_setup_roles with a closed code
    (roles_invalid · recipe_too_large), so the web never has to read a generic 422's `loc` to tell a body defect from a recipe
    that is too large."""
    role: str = Field(max_length=ROLE_FIELD_CAP)  # a recipe role (stage_metadata[stage].role), not a stage
    runtime: str | None = Field(default=None, max_length=32)
    owner: str | None = Field(default=None, max_length=32)
    # story #4565: `{role, agent_id}` — an agent the organization already has, attached to this computer for the role
    agent_id: str | None = Field(default=None, max_length=64)
    # story 4653 (PO 14015 · 17027 ②): the CLI names this agent uses — the runtime's own included or not; a name off the rule, or a
    # list longer than the cap, is refused with a 422 that names it (never dropped silently)
    tools: list[str] | None = Field(default=None, max_length=AGENT_TOOLS_CAP)
    # story 4832: a MOVE row whose agent is not on the project's team yet — put it there with the confirmation (only the move honours it)
    add_to_team: bool = False

    @field_validator("tools")
    @classmethod
    def _tools_on_the_rule(cls, v: list[str] | None) -> list[str] | None:
        if v is not None:
            bad = bad_agent_tool_names(v)
            if bad:
                raise ValueError(f"tool names outside the rule (lowercase letters, digits, - or _, 1-24 characters): {bad}")
        return v


# Qadir 4825 (PO 09:45Z) — the setup code travels in bodies only, never in a URL: a path is written to the access log and the
# error handler's log (the exchange polls for the code's whole life — SETUP_CODE_TTL — a line each time), and a code plus any org's admin session could
# bind someone else's desktop to that org. So neither route has the code in its path.
SETUP_CODE_FIELD = Field(min_length=20, max_length=128)


class ConfirmRequest(BaseModel):
    code: str = SETUP_CODE_FIELD
    # story 4496: left out → the setup makes the organization's first project (`project_name`) — only when it has none
    project_id: uuid.UUID | None = None
    project_name: str | None = Field(default=None, min_length=1, max_length=100)
    # story #4576: left out → a move («옮기기»): every row is `{role, agent_id}` of an agent the organization already has, and the
    # confirmation is the device and its keys only (no recipe-stage binding · no story · no publish); needs project_id
    recipe_id: uuid.UUID | None = None
    roles: list[RoleIn] = Field(max_length=ROLES_FIELD_CAP)  # abuse cap only — the product limit is recipe_too_large
    # the folder chosen on the web, handed back as is in the exchange (≤200 · no control characters); the desktop app judges
    # the path itself (under home · no `..`), the server does not
    workdir_hint: str | None = Field(default=None, max_length=200)

    @field_validator("project_name")
    @classmethod
    def _project_name_trimmed(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip()
        if not v:
            raise ValueError("must not be blank")
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in v):
            raise ValueError("must not contain control characters")
        return v

    @field_validator("workdir_hint")
    @classmethod
    def _no_control_characters(cls, v: str | None) -> str | None:
        if v is not None and any(ord(ch) < 32 or ord(ch) == 127 for ch in v):
            raise ValueError("workdir_hint must not contain control characters")
        return v


class ConfirmedMember(BaseModel):
    stage: str | None = None  # story #4576: a move's agents have no stage or recipe role
    role: str | None = None
    member_id: str
    kind: Literal["agent", "human"]
    name: str | None = None  # story #4576: a move's agents carry their own name (no recipe role to call them by)


class ConfirmResponse(BaseModel):
    setup_id: uuid.UUID
    members: list[ConfirmedMember]
    # the story the recipe's first stage was published on — none for a move (story #4576: nothing is published)
    work_item_id: uuid.UUID | None = None
    # story 4496: the organization's first project, when this confirmation made it (the web makes it the tab's project)
    project_id: uuid.UUID | None = None


@router.post("/setup-codes/confirm", response_model=ConfirmResponse, response_model_exclude_unset=True)
async def post_confirm(
    body: ConfirmRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    user_id = _human_only(auth)
    roles = [RoleChoice(role=r.role, runtime=r.runtime, owner=r.owner, agent_id=r.agent_id, tools=r.tools, add_to_team=r.add_to_team) for r in body.roles]
    made_project: uuid.UUID | None = None
    try:
        if body.project_id is None and not body.project_name:
            raise DesktopSetupError("request_invalid", "project_id or project_name is required")
        if body.recipe_id is None:
            # story #4576: a move — the agents it takes are already in a project, so it never makes the first one
            if body.project_id is None:
                raise DesktopSetupError("request_invalid", "a move needs project_id")
            setup_id, members, work_item_id = await confirm_move_setup(
                db, code=body.code, user_id=user_id, org_id=org_id, project_id=body.project_id, roles=roles,
                workdir_hint=body.workdir_hint,
            )
        elif body.project_id is None:
            # story 4496 (PO 09:32Z (가)): no project chosen — the first project is made with the setup when the organization has
            # none (the server counts; the web's list is not trusted for it), else 409 project_required
            setup_id, members, work_item_id, made_project = await confirm_setup_first_project(
                db, code=body.code, user_id=user_id, org_id=org_id, project_name=body.project_name,
                recipe_id=body.recipe_id, roles=roles, auth=auth, workdir_hint=body.workdir_hint, background_tasks=background_tasks,
            )
        else:
            setup_id, members, work_item_id = await confirm_setup(
                db, code=body.code, user_id=user_id, org_id=org_id, project_id=body.project_id, recipe_id=body.recipe_id,
                roles=roles, auth=auth, workdir_hint=body.workdir_hint, background_tasks=background_tasks,
            )
    except DesktopSetupError as e:
        # AC2: any error leaves the request by raising, and get_db rolls the whole session back — e.g. the plan's agent
        # limit (402) on the second agent takes the first one with it
        raise _error(e) from None
    await db.commit()
    return ConfirmResponse(
        setup_id=setup_id, work_item_id=work_item_id, project_id=made_project,
        members=[ConfirmedMember(**{k: m[k] for k in ("stage", "role", "member_id", "kind", "name") if k in m}) for m in members],
    )


AGENT_NAME_MAX = 60
AGENT_ROLE_MAX = 200  # the role is the label shown beside the agent in the team lists (the agent's profile `agent_role`) — not the daemon's persona (that is `agent_personas`)


_BLANK_LOOKING = ("\u3164", "\u2800", "\u115f", "\u1160", "\uffa0")  # letters/symbols that draw as empty: Hangul fillers, the braille blank


_JOINERS = ("\u200c", "\u200d")  # zero-width non-joiner / joiner — real text needs them (Persian, Indic scripts, emoji sequences) — but only BETWEEN two characters


def _joiner_has_neighbours(v: str, i: int) -> bool:
    """A joiner at `i` stands between two characters that are not spaces or format/control characters (another joiner is one, so a run of them is refused)."""
    return 0 < i < len(v) - 1 and all(unicodedata.category(v[j])[0] not in ("Z", "C") for j in (i - 1, i + 1))


def _no_control_characters(v: str) -> str:
    """One honest line wherever it is drawn (the room's first line, the team lists): refused on the same list the persona text is cleaned with
    (`agent_run_profile.TEXT_DROP_CATEGORIES`: Cc controls · Cf format characters — bidi overrides, zero-width space, BOM, soft hyphen, the invisible tag
    block — · Zl/Zp line and paragraph separators), except a zero-width joiner / non-joiner between two characters (story 4784, Kadir: «👩‍💻 Dev»,
    Persian and Indic names are real names)."""
    from app.services.agent_run_profile import TEXT_DROP_CATEGORIES

    for i, ch in enumerate(v):
        if unicodedata.category(ch) in TEXT_DROP_CATEGORIES and not (ch in _JOINERS and _joiner_has_neighbours(v, i)):
            raise ValueError("must not contain control characters")
    return v


def _cleaned_for_display(v: str) -> str:
    """The persona text's own cleaning: the characters of that list are left out, not refused (for a value the person did not type — the Mac's folder name)."""
    from app.services.agent_run_profile import TEXT_DROP_CATEGORIES

    return "".join(ch for ch in v if unicodedata.category(ch) not in TEXT_DROP_CATEGORIES)


def _has_visible_character(v: str) -> bool:
    """Something that draws: not only spaces, combining marks or fillers (a name that is blank to the eye is no name)."""
    return any(unicodedata.category(ch)[0] not in ("Z", "C", "M") and ch not in _BLANK_LOOKING for ch in v)


def _agent_name_one_line(v: str | None) -> str | None:
    """story 4784: the name the person typed — trimmed, inner runs of spaces kept as typed words, never blank, no control characters."""
    if v is None:
        return v
    v = _no_control_characters(v.strip())
    if not _has_visible_character(v):
        raise ValueError("must not be blank")
    return v


def _agent_role_one_line(v: str | None) -> str | None:
    """story 4784: the role is optional — a blank one is no role (the agent is made as before, with none)."""
    if v is None:
        return v
    v = _no_control_characters(v.strip())
    return v if _has_visible_character(v) else None


def _folder_name_one_line(v: str | None) -> str | None:
    """The folder's NAME comes from the folder the person picked on the Mac, not from their typing, and only goes into the room's first line — so it is cleaned,
    never refused (a refusal here would end every «만들기» for a folder called «👨‍👩‍👧» or with a stray mark, and no retry could fix it)."""
    if v is None:
        return v
    v = _cleaned_for_display(v).strip()
    return v if _has_visible_character(v) else None


class ConfirmSoloRequest(BaseModel):
    """story 4711 — «시작» of the first setup in three steps: the runtime the person picked and the folder's project. Exactly one of
    `project_id` (the app found a project that already uses the chosen folder) and `project_name` (the folder's name — a new
    project). No path: the server never sees the folder."""
    model_config = ConfigDict(extra="forbid")

    code: str = SETUP_CODE_FIELD
    runtime: str = Field(min_length=1, max_length=32)
    project_id: uuid.UUID | None = None
    project_name: str | None = Field(default=None, min_length=1, max_length=100)
    workdir_hint: str | None = Field(default=None, max_length=200)
    tools: list[str] | None = Field(default=None, max_length=AGENT_TOOLS_CAP)
    # story 4784 — what the person saw and pressed «만들기» on: the agent's name and role, and the folder's NAME (never a path). All optional
    # on the wire (a page from before still starts with the program's name); the new card always sends them.
    agent_name: str | None = Field(default=None, max_length=AGENT_NAME_MAX)
    agent_role: str | None = Field(default=None, max_length=AGENT_ROLE_MAX)
    folder_name: str | None = Field(default=None, max_length=100)

    @field_validator("agent_name")
    @classmethod
    def _agent_name_one_line(cls, v: str | None) -> str | None:
        return _agent_name_one_line(v)

    @field_validator("agent_role")
    @classmethod
    def _agent_role_one_line(cls, v: str | None) -> str | None:
        return _agent_role_one_line(v)

    @field_validator("folder_name")
    @classmethod
    def _folder_name_one_line(cls, v: str | None) -> str | None:
        return _folder_name_one_line(v)

    @field_validator("project_name")
    @classmethod
    def _project_name_trimmed(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip()
        if not v:
            raise ValueError("must not be blank")
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in v):
            raise ValueError("must not contain control characters")
        return v

    @field_validator("workdir_hint")
    @classmethod
    def _hint_no_control_characters(cls, v: str | None) -> str | None:
        if v is not None and any(ord(ch) < 32 or ord(ch) == 127 for ch in v):
            raise ValueError("workdir_hint must not contain control characters")
        return v

    @field_validator("tools")
    @classmethod
    def _tools_on_the_rule(cls, v: list[str] | None) -> list[str] | None:
        if v is not None:
            bad = bad_agent_tool_names(v)
            if bad:
                raise ValueError(f"tool names outside the rule (lowercase letters, digits, - or _, 1-24 characters): {bad}")
        return v


class ConfirmSoloResponse(ConfirmResponse):
    project_id: uuid.UUID
    conversation_id: uuid.UUID  # the person ↔ agent room the first screen opens


@router.post("/setup-codes/confirm-solo", response_model=ConfirmSoloResponse, response_model_exclude_unset=True)
async def post_confirm_solo(
    body: ConfirmSoloRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    user_id = _human_only(auth)
    try:
        setup_id, members, project_id, conversation_id = await confirm_solo_setup(
            db, code=body.code, user_id=user_id, org_id=org_id, runtime=body.runtime, project_id=body.project_id,
            project_name=body.project_name, auth=auth, workdir_hint=body.workdir_hint, tools=body.tools,
            agent_name=body.agent_name, agent_role=body.agent_role, folder_name=body.folder_name,
        )
    except DesktopSetupError as e:
        # get_db rolls the whole session back: no project, agent or room is left by a failed start (the plan's 402 too)
        raise _error(e) from None
    await db.commit()
    return ConfirmSoloResponse(
        setup_id=setup_id, project_id=project_id, conversation_id=conversation_id,
        members=[ConfirmedMember(**{k: m[k] for k in ("stage", "role", "member_id", "kind", "name") if k in m}) for m in members],
    )


# story 4427 (나) · design doc 9a4cb445 §1 · §8 · §10 — a person with no organization: «시작» makes the organization, its first
# project and the setup in one transaction. No organization or project field at all (extra=forbid): this path can only make a
# new organization, never point at an existing one.
CONFIRM_NEW_ORG_LIMITS = ("3/hour", "10/day")  # PO 02:57Z — the way an organization is made (OSS has no EE owner limit)
RECIPES_NEW_ORG_LIMITS = ("60/minute",)  # PO 02:57Z — a read


def _rate_limited(retry_after: int) -> HTTPException:
    """The same answer as the shared limiters' handler (429 RATE_LIMITED + Retry-After)."""
    return HTTPException(
        status_code=429, detail={"code": "RATE_LIMITED", "message": "Too many requests"}, headers={"Retry-After": str(retry_after)},
    )


class ConfirmNewOrgRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = SETUP_CODE_FIELD
    recipe_id: uuid.UUID
    roles: list[RoleIn] = Field(max_length=50)
    workdir_hint: str | None = Field(default=None, max_length=200)
    org_name: str = Field(min_length=1, max_length=100)
    project_name: str = Field(min_length=1, max_length=100)

    @field_validator("workdir_hint")
    @classmethod
    def _hint_no_control_characters(cls, v: str | None) -> str | None:
        if v is not None and any(ord(ch) < 32 or ord(ch) == 127 for ch in v):
            raise ValueError("workdir_hint must not contain control characters")
        return v

    @field_validator("org_name", "project_name")
    @classmethod
    def _name_trimmed_no_control_characters(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("must not be blank")
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in v):
            raise ValueError("must not contain control characters")
        return v


class ConfirmNewOrgResponse(ConfirmResponse):
    org_id: uuid.UUID
    project_id: uuid.UUID


@router.post("/setup-codes/confirm-new-org", response_model=ConfirmNewOrgResponse, response_model_exclude_unset=True)
async def post_confirm_new_org(
    body: ConfirmNewOrgRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
):
    user_id = _human_only(auth)
    retry = hit_person_limits("desktop-confirm-new-org", str(user_id), *CONFIRM_NEW_ORG_LIMITS)
    if retry is not None:
        raise _rate_limited(retry)
    try:
        setup_id, members, work_item_id, org_id, project_id = await confirm_setup_new_org(
            db, code=body.code, user_id=user_id, org_name=body.org_name, project_name=body.project_name, recipe_id=body.recipe_id,
            roles=[RoleChoice(role=r.role, runtime=r.runtime, owner=r.owner, agent_id=r.agent_id, tools=r.tools) for r in body.roles], auth=auth, workdir_hint=body.workdir_hint,
            background_tasks=background_tasks,
        )
    except DesktopSetupError as e:
        # get_db rolls the whole session back: no organization, project or agent is left by a failed setup
        raise _error(e) from None
    await db.commit()
    return ConfirmNewOrgResponse(
        setup_id=setup_id, work_item_id=work_item_id, org_id=org_id, project_id=project_id,
        members=[ConfirmedMember(**{k: m[k] for k in ("stage", "role", "member_id", "kind", "name") if k in m}) for m in members],
    )


class ConfirmSoloNewOrgRequest(BaseModel):
    """story 4711 AC4 — a person with no organization: the folder's project and the organization (named by the web) are made with
    the start. No ids at all (extra=forbid): this path can only make a new organization."""
    model_config = ConfigDict(extra="forbid")

    code: str = SETUP_CODE_FIELD
    runtime: str = Field(min_length=1, max_length=32)
    org_name: str = Field(min_length=1, max_length=100)
    project_name: str = Field(min_length=1, max_length=100)
    workdir_hint: str | None = Field(default=None, max_length=200)
    tools: list[str] | None = Field(default=None, max_length=AGENT_TOOLS_CAP)
    agent_name: str | None = Field(default=None, max_length=AGENT_NAME_MAX)  # story 4784 — as in ConfirmSoloRequest
    agent_role: str | None = Field(default=None, max_length=AGENT_ROLE_MAX)
    folder_name: str | None = Field(default=None, max_length=100)

    @field_validator("agent_name")
    @classmethod
    def _agent_name_one_line(cls, v: str | None) -> str | None:
        return _agent_name_one_line(v)

    @field_validator("agent_role")
    @classmethod
    def _agent_role_one_line(cls, v: str | None) -> str | None:
        return _agent_role_one_line(v)

    @field_validator("folder_name")
    @classmethod
    def _folder_name_one_line(cls, v: str | None) -> str | None:
        return _folder_name_one_line(v)

    @field_validator("org_name", "project_name")
    @classmethod
    def _name_trimmed_no_control_characters(cls, v: str) -> str:
        return ConfirmNewOrgRequest._name_trimmed_no_control_characters(v)

    @field_validator("workdir_hint")
    @classmethod
    def _hint_no_control_characters(cls, v: str | None) -> str | None:
        return ConfirmNewOrgRequest._hint_no_control_characters(v)

    @field_validator("tools")
    @classmethod
    def _tools_on_the_rule(cls, v: list[str] | None) -> list[str] | None:
        return ConfirmSoloRequest._tools_on_the_rule(v)


class ConfirmSoloNewOrgResponse(ConfirmSoloResponse):
    org_id: uuid.UUID


@router.post("/setup-codes/confirm-solo-new-org", response_model=ConfirmSoloNewOrgResponse, response_model_exclude_unset=True)
async def post_confirm_solo_new_org(
    body: ConfirmSoloNewOrgRequest,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
):
    user_id = _human_only(auth)
    retry = hit_person_limits("desktop-confirm-new-org", str(user_id), *CONFIRM_NEW_ORG_LIMITS)  # the same limit as the way an organization is made
    if retry is not None:
        raise _rate_limited(retry)
    try:
        setup_id, members, org_id, project_id, conversation_id = await confirm_solo_setup_new_org(
            db, code=body.code, user_id=user_id, org_name=body.org_name, project_name=body.project_name, runtime=body.runtime,
            auth=auth, workdir_hint=body.workdir_hint, tools=body.tools,
            agent_name=body.agent_name, agent_role=body.agent_role, folder_name=body.folder_name,
        )
    except DesktopSetupError as e:
        raise _error(e) from None  # get_db rolls the whole session back: no organization, project, agent or room is left
    await db.commit()
    return ConfirmSoloNewOrgResponse(
        setup_id=setup_id, org_id=org_id, project_id=project_id, conversation_id=conversation_id,
        members=[ConfirmedMember(**{k: m[k] for k in ("stage", "role", "member_id", "kind", "name") if k in m}) for m in members],
    )


class ExchangeRequest(BaseModel):
    code: str = SETUP_CODE_FIELD
    verifier: str = Field(min_length=43, max_length=128)
    # story 4660 — the app's stable machine id (sha256 of the hardware UUID with the app's fixed salt); optional
    device_id: str | None = None


@router.post("/setup-codes/exchange")
# per user IP; the app asks every 1.5 s (40/minute) while the person confirms, and several can sit behind one NAT — the
# exchange is guarded by the verifier, so this limit is only against load (PO 13:04Z)
@open_setup_limiter.limit("240/minute")
async def post_exchange(request: Request, body: ExchangeRequest, db: AsyncSession = Depends(get_db)):
    headers = {"Cache-Control": "no-store"}
    try:
        done = await exchange_setup(db, code=body.code, verifier=body.verifier, device_id=body.device_id)
    except DesktopSetupError as e:
        await db.rollback()  # returned, not raised: nothing may be committed on the way out
        err = _error(e)
        # the app's error envelope (main.py http_exception_handler), with no-store like every exchange answer
        return JSONResponse(status_code=err.status_code, content={"data": None, "error": err.detail, "meta": None}, headers=headers)
    # any other error raises → get_db rolls back (AC2: no key without the «handed over» mark, and the reverse)
    if done is None:
        await db.rollback()
        return JSONResponse(status_code=202, content={"status": "pending"}, headers=headers)
    await db.commit()
    api_url, mcp_url = exchange_urls()
    return JSONResponse(
        status_code=200,
        content={
            "setup_id": str(done.setup_id), "agents": done.agents, "api_url": api_url, "mcp_url": mcp_url,
            "workdir_hint": done.workdir_hint, "org_name": done.org_name,
            # story #4576 (PO 04:24Z): a move has no recipe — no recipe_name at all; «setup_kind» says which (an older app ignores it)
            **({} if done.setup_kind in ("move", "solo") else {"recipe_name": done.recipe_name}),
            "setup_kind": done.setup_kind,
            # story 4470: the org's id (an added field — an older app ignores it)
            "org_id": str(done.org_id) if done.org_id else None,
            # story #4529 — the device token for /api/v2/desktop/relay/* (shown once · an older app ignores it)
            "device_token": done.device_token,
            # [SID:4681] (D3 · piece ③): the setup's project — the app keeps it per agent profile for the project folder's cwd (an
            # added field — an older app ignores it · null for a setup with no project)
            "project_id": str(done.project_id) if done.project_id else None,
            # story 5025 (C1 · §5.3): the keys the server signs a computer's phone capabilities with — handed over HERE, once (trust on first use: this moment's server). Left out entirely on a server with no signing key (an older answer, byte for byte)
            **({"attest_keys": keys} if (keys := capability_set.attest_keys()) else {}),
        },
        headers=headers,
    )


class SetupMember(BaseModel):
    stage: str | None = None  # story #4576: none for a move's agent
    role: str | None = None
    member_id: str
    kind: Literal["agent", "human"]
    runtime: str | None = None  # story 5008: a plain string in an ANSWER (a name the registry knows later must not turn it into a 500); the value is the registry's
    name: str | None = None  # story #4576: a move's agent, by its own name


class SetupItem(BaseModel):
    setup_id: uuid.UUID
    device_name: str
    state: Literal["waiting_for_app", "handed_over", "not_handed_over", "disconnected"]
    project_id: uuid.UUID | None
    # story 4660 — the newest heard-from time of this device's tokens (the «오래됨» rule reads it); null if never heard
    last_used_at: datetime | None = None
    # story 4660 — the closed reason the server closed this line, if it did
    revoked_reason: str | None = None
    recipe_key: str | None
    confirmed_by: uuid.UUID | None
    confirmed_at: datetime | None
    confirmed_by_name: str | None = None  # the person's name in this org (none: left, or no name)
    exchanged_at: datetime | None
    revoked_at: datetime | None
    revoked_by_name: str | None = None
    keys_issued: int
    active_keys: int
    members: list[SetupMember]
    setup_kind: Literal["move", "recipe", "solo"] | None = None  # story #4576 — None before a confirmation


class SetupListResponse(BaseModel):
    setups: list[SetupItem]


class ComputerSetupItem(SetupItem):
    paired_phones: int = 0  # phones with a live pair with this setup (story 4734: the web's «paired with fewer phones than the others» line)


class ComputerItem(BaseModel):
    """story 4734 — one computer (one Mac · one person · one organization): its setups inside, the same item the setup list gives."""
    computer_id: uuid.UUID
    device_name: str
    state: Literal["waiting_for_app", "handed_over", "not_handed_over", "disconnected"]  # as alive as its best setup
    confirmed_by: uuid.UUID | None
    confirmed_by_name: str | None = None
    confirmed_at: datetime | None
    last_used_at: datetime | None = None  # the newest heard-from time over its setups
    live_setups: int  # setups still connected
    active_keys: int
    setups: list[ComputerSetupItem]


class ComputerListResponse(BaseModel):
    computers: list[ComputerItem]
    truncated: bool = False  # more computers than the list holds (the newest are here)


class ComputerVersionItem(BaseModel):
    """story 5141 — one computer and the app version it said. No secret and nothing that opens a door: a name, a version text, two times."""
    computer_id: uuid.UUID
    device_name: str
    app_version: str | None = None  # None = it never said (an app from before this line): the reader says «모름 (오래된 앱)»
    app_version_seen_at: datetime | None = None
    last_heard_at: datetime | None = None


class ComputerVersionsResponse(BaseModel):
    computers: list[ComputerVersionItem]
    truncated: bool = False


class SetupRecipeRole(BaseModel):
    role: str
    kind: Literal["human", "agent", "either"]  # human → the person confirming · agent → a runtime · either → a runtime or owner «me»
    stages: list[str]


class SetupRecipe(BaseModel):
    id: uuid.UUID
    key: str
    org_id: uuid.UUID | None  # null = a platform preset (the web names it in the viewer's language by key)
    name: str
    description: str | None
    roles: list[SetupRecipeRole]


class SetupAgentRoom(BaseModel):
    """story 4717 AC1 — the plan's agent limit as the confirmation will hold it (see services.desktop_setup.setup_agent_room)."""
    limit: int
    current: int
    available: int
    tier: str  # as a 402's `tier` — the web words the limit with it (free names the plan)


class SetupExistingProject(BaseModel):
    id: str
    name: str


class SetupProjectRoom(BaseModel):
    """story 4934 — the plan's project limit as confirm-solo will hold a NEW project to it (see services.desktop_setup.setup_project_room):
    present only when no new project can be made; `existing_project` = the one project the person can put the agent into (null = none to name)."""
    limit: int | None = None
    existing_project: SetupExistingProject | None = None


class SetupRecipesResponse(BaseModel):
    recipes: list[SetupRecipe]
    # story 4717 AC1: how many more agents can be made — null = no limit is enforced (nothing to say before [시작])
    agent_room: SetupAgentRoom | None = None
    # story 4934: null = a new project can be made (or no limit is enforced) — the solo card then says «만들기» as it always did
    project_room: SetupProjectRoom | None = None


@router.get("/recipes", response_model=SetupRecipesResponse)
async def get_setup_recipes(
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """PO 16:03Z — the recipes the desktop setup page can start, each with its setup rows worked out by the same function the
    confirmation checks with (the web draws them as they come)."""
    user_id = await _person_or_open_screen(request, db, auth, org_id)
    return SetupRecipesResponse(
        recipes=[SetupRecipe(**r) for r in await list_setup_recipes(db, org_id=org_id)],
        agent_room=await setup_agent_room(db, org_id),
        project_room=await setup_project_room(db, org_id, user_id),
    )


@router.get("/recipes/for-new-org", response_model=SetupRecipesResponse)
async def get_setup_recipes_for_new_org(
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
):
    """story 4427 (나) · PO 02:26Z — the recipes a person with **no organization** can start (the «새 조직» setup page): the
    platform presets only (`org_id IS NULL`), in the same shape and rows as `/recipes`. A person who has an organization gets
    409 has_organization (they read `/recipes`)."""
    from app.services.org_project_create import has_active_org

    user_id = await _person_or_open_screen(request, db, auth)
    retry = hit_person_limits("desktop-recipes-new-org", str(user_id), *RECIPES_NEW_ORG_LIMITS)
    if retry is not None:
        raise _rate_limited(retry)
    if await has_active_org(db, user_id):
        raise _error(DesktopSetupError("has_organization"))
    return SetupRecipesResponse(
        recipes=[SetupRecipe(**r) for r in await list_setup_recipes(db, org_id=None)],
        agent_room=await setup_agent_room(db, None),
    )


class AttachableAgent(BaseModel):
    id: uuid.UUID
    name: str
    runtime: str  # story 5008: see above
    live_keys: int
    last_used_at: datetime | None = None
    in_project: bool
    # story 5009 (A2 · AC5): the word an app must say (`caps=rt-…`) to drive this runtime — None = every app can. The page compares it with the words the app that opened it said, and shows
    # «update the app» (never «no such agent», never «not on this computer») for an app from before the runtime
    needs_capability: str | None = None


class RuntimeChoice(BaseModel):
    id: str
    needs_capability: str | None = None  # the word an app must have said to drive it (None = every app)


class BlankRuntimeAgent(BaseModel):
    """story 5123 — an active agent of the organization with NO runtime (made the MCP / API way): the move offers it with a runtime to pick from `runtime_choices` (the desktop runtimes the server runs)"""
    id: uuid.UUID
    name: str
    live_keys: int
    last_used_at: datetime | None = None
    in_project: bool
    runtime_choices: list[RuntimeChoice]


class UnsupportedAgent(BaseModel):
    """story 5123 — an active agent on a runtime no desktop app runs: listed turned off, with the reason (it used to vanish)"""
    id: uuid.UUID
    name: str
    runtime_type: str


class AttachableAgentsResponse(BaseModel):
    agents: list[AttachableAgent]
    blank_runtime_agents: list[BlankRuntimeAgent] = []  # story 5123 (additive): the old readers see `agents` as they were
    unsupported_agents: list[UnsupportedAgent] = []


@router.get("/setup/agents", response_model=AttachableAgentsResponse)
async def get_attachable_agents(
    request: Request,
    project_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story #4565 — the existing agents the setup page may offer for a role («이미 있는 에이전트»): this org's, in this project,
    on a desktop runtime — with how many live keys each has (the page's «the move cuts its current connection» line). A
    person who is an owner or admin of the org only, as for the confirmation."""
    user_id = await _person_or_open_screen(request, db, auth, org_id)
    try:
        extra = await list_move_extra_agents(db, user_id=user_id, org_id=org_id, project_id=project_id)
        return AttachableAgentsResponse(
            agents=[AttachableAgent(**a) for a in await list_attachable_agents(db, user_id=user_id, org_id=org_id, project_id=project_id)],
            blank_runtime_agents=[BlankRuntimeAgent(**a) for a in extra["blank"]],
            unsupported_agents=[UnsupportedAgent(**a) for a in extra["unsupported"]],
        )
    except DesktopSetupError as e:
        raise _error(e) from None


@router.get("/setups", response_model=SetupListResponse)
async def get_setups(
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """The org's desktop setups for the web list (who · which device · state · keys still active)."""
    user_id = await _person_or_open_screen(request, db, auth, org_id)
    try:
        return SetupListResponse(setups=[SetupItem(**s) for s in await list_setups(db, user_id=user_id, org_id=org_id)])
    except DesktopSetupError as e:
        raise _error(e) from None


class ToolsConnected(BaseModel):
    member_id: str
    at: datetime


class SetupBlocked(BaseModel):
    at: datetime
    reason: str | None  # closed list (services/desktop_setup.BLOCKED_REASONS); anything else → null
    runtime: str | None = None  # claude | codex
    when: str | None = None  # found (while finding the runtime) | after_start (the session ended right after start)


class AgentEnded(BaseModel):
    """story #4433 — an agent whose session ended early: its last report and the person's last restart (None if never)."""
    member_id: str
    at: datetime
    runtime: str | None = None  # story 5008
    exit_code: int | None = None
    restarted_at: datetime | None = None


class AgentSignIn(BaseModel):
    """story #4658 — an agent that asks for a sign-in now (cleared by its «signed in»): when it asked, and the runtime's name when known."""
    member_id: str
    at: datetime
    runtime: str | None = None  # story 5008


class AgentStartFailed(BaseModel):
    """story #4452 — an agent the shell could not start: its last report (cleared once it connects or is restarted after it).
    `reason`/`code` are closed sets (onboarding_funnel START_FAILED_*) — the web words them; None = not one it knows."""
    member_id: str
    at: datetime
    reason: Literal["runtime_missing", "credentials_refused", "start_refused", "key_unreadable", "first_not_ready", "workdir_needed"] | None = None
    code: Literal[
        "session_limit", "credentials_missing", "profile_invalid", "unknown_profile", "adapter_prepare_failed", "spawn_failed",
        "not_connected", "bad_reply", "ended", "timeout",
    ] | None = None
    runtime: str | None = None  # story 5008
    limit: int | None = None
    first_member_id: str | None = None


class SetupSignals(BaseModel):
    tools_connected: list[ToolsConnected]  # per agent: its first MCP connection (the manifest fetch)
    first_task_handed_at: datetime | None
    first_result_at: datetime | None
    first_result_member_id: str | None = None  # story #4468 — the agent that showed the first result (one of the setup's)
    first_screen_human_input_at: datetime | None  # the person typed on the agent's first screen (PO 12:23Z · web ⑦)
    workdir_fallback_at: datetime | None
    blocked: SetupBlocked | None
    agents_ended: list[AgentEnded] = []  # story #4433 — one row per agent whose session ended early
    agents_start_failed: list[AgentStartFailed] = []  # story #4452 — one row per agent the shell could not start
    agents_sign_in: list[AgentSignIn] = []  # story #4658 — one row per agent asking for a sign-in now


class SetupStatusRecipe(BaseModel):
    key: str
    name: str | None
    org_id: uuid.UUID | None  # null = a platform preset (the web names it by its translation, as the recipe list does)


class SetupStatusResponse(BaseModel):
    setup_id: uuid.UUID
    device_name: str
    state: Literal["waiting_for_app", "handed_over", "not_handed_over", "disconnected"]
    recipe_name: str | None
    recipe: SetupStatusRecipe | None = None
    work_item_id: str | None
    members: list[SetupMember]
    # story #4576: «move» = no recipe, device and keys only (the web shows two steps · no first task or result) · «recipe»
    setup_kind: Literal["move", "recipe", "solo"] | None = None
    conversation_id: uuid.UUID | None = None  # story 4711: a solo setup's person ↔ agent room (the progress screen opens it)
    signals: SetupSignals


@router.get("/setups/{setup_id}", response_model=SetupStatusResponse)
async def get_setup_status(
    request: Request,
    setup_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """PO 08:31Z — one setup's state and the signals read from its events (web progress · folder fallback · failure ⑥)."""
    user_id = await _person_or_open_screen(request, db, auth, org_id)
    try:
        return SetupStatusResponse(**await setup_status(db, setup_id=setup_id, user_id=user_id, org_id=org_id))
    except DesktopSetupError as e:
        raise _error(e) from None


class SetupHandsResponse(BaseModel):
    setup_id: uuid.UUID
    human_hands: int
    minutes_to_first_result: float | None
    docs_opened: int


@router.get("/setups/{setup_id}/hands", response_model=SetupHandsResponse)
async def get_setup_hands(
    request: Request,
    setup_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story #4426 ② — «human hands N · first result after M minutes · docs opened K» for one setup (the admin surface is 3801)."""
    user_id = await _person_or_open_screen(request, db, auth, org_id)
    try:
        return SetupHandsResponse(**await setup_hands(db, setup_id=setup_id, user_id=user_id, org_id=org_id))
    except DesktopSetupError as e:
        raise _error(e) from None


class RevokeResponse(BaseModel):
    revoked_keys: int
    # Qadir 4830 · PO 05:48Z ④ — true when the device was already disconnected before this call (another admin first); the
    # screen then says so and shows who and when from here, instead of «you disconnected it»
    already_disconnected: bool
    revoked_at: datetime
    revoked_by_name: str | None


@router.get("/computers/versions", response_model=ComputerVersionsResponse)
async def get_computer_versions(
    db: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story 5141 — which app version each computer of the organization runs (name · version · when seen · last heard). Read by a MEMBER of the organization — a person or an agent alike (PO 12-04: the product sets no separate right for agents;
    `get_verified_org_id_no_project_gate` is the membership check). Nothing here is a secret, and nothing here changes anything."""
    from app.services.desktop_computers import list_computer_versions

    return ComputerVersionsResponse(**await list_computer_versions(db, org_id=org_id))


@router.get("/computers", response_model=ComputerListResponse)
async def get_computers(
    request: Request,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story 4734 — the org's desktop setups grouped into computers for the web «연결된 기기» (one line per computer; its setups inside)."""
    from app.services.desktop_computers import list_computers

    user_id = await _person_or_open_screen(request, db, auth, org_id)
    try:
        return ComputerListResponse(**await list_computers(db, user_id=user_id, org_id=org_id))
    except DesktopSetupError as e:
        raise _error(e) from None


async def _calling_agent_card_gate(request: Request, db: AsyncSession, auth: AuthContext, org_id: uuid.UUID):
    """story 5041 B4b — the calling AGENT (its member), or None for a person / a caller the road already refuses its own way"""
    from app.services.agent_action import calling_agent

    return await calling_agent(db, auth, org_id, request)


async def _setup_card_name(db: AsyncSession, org_id: uuid.UUID, setup_id: uuid.UUID) -> str:
    """the device name a card shows for a setup of THIS organisation (another organisation's id, or none: the road's own «not found»)"""
    from sqlalchemy import select

    from app.models.desktop_setup import DesktopSetup
    from app.services.agent_action import card_text

    name = (await db.execute(select(DesktopSetup.device_name).where(DesktopSetup.id == setup_id, DesktopSetup.org_id == org_id))).scalar_one_or_none()
    if name is None:
        raise _error(DesktopSetupError("setup_not_found"))
    return card_text(name, "—", 80)


def _person_session_refusal() -> HTTPException:
    """the road's own refusal of an agent (a person's session is required) — what an agent that holds no project keeps, and what it gets were the user's setting ever to let it through (no auto slot)"""
    return HTTPException(status_code=403, detail={"code": "person_session_required", "message": "a person's session is required"})


class ComputerRevokeResponse(BaseModel):
    setups_disconnected: int  # setups this call disconnected (0 when the computer had none connected)
    revoked_keys: int
    already_disconnected: bool  # nothing of it was connected before this call
    revoked_at: datetime | None
    revoked_by_name: str | None


@router.delete("/computers/{computer_id}", response_model=ComputerRevokeResponse)
async def delete_computer(
    request: Request,
    computer_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    """story 4734 — «disconnect this computer»: every setup of it that is still connected, in one transaction (org owner/admin only)."""
    from app.services.desktop_computers import revoke_computer
    from app.services.project_auth import is_org_owner_or_admin

    # story 5041 B4b — an AGENT's «disconnect this computer» is a card a person presses (their session, their rights), or what the user's setting says; no `auto` slot (an agent is never an organisation admin)
    _agent = await _calling_agent_card_gate(request, db, auth, org_id)
    if _agent is not None:
        from app.services import agent_action
        from app.services.desktop_computers import ComputerGroupingIncomplete, setup_ids_of_computer

        try:
            _ids = await setup_ids_of_computer(db, org_id, computer_id, live_only=False)
        except ComputerGroupingIncomplete:
            _ids = []
        if not _ids:
            raise _error(DesktopSetupError("setup_not_found"))
        _live = await setup_ids_of_computer(db, org_id, computer_id, live_only=True)
        _label = await _setup_card_name(db, org_id, _ids[0])
        _refuse = _person_session_refusal()
        _decision = await agent_action.gate_agent_for_org(
            request, db, auth=auth, agent=_agent, org_id=org_id, action_key="desktop_computer.disconnect", refuse=_refuse,
            target_label=_label + (f" (+{len(_live) - 1})" if len(_live) > 1 else ""),
        )
        if _decision is None:  # never (no auto slot) — and were it ever, the agent does not walk into the person's code path
            raise _refuse
        return _decision
    user_id = _human_only(auth)
    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise _error(DesktopSetupError("not_org_admin"))
    try:
        done = await revoke_computer(db, computer_id=computer_id, user_id=user_id, org_id=org_id)
        names = await person_names(db, org_id, {done["revoked_by"]} if done["revoked_by"] else set())
    except DesktopSetupError as e:
        await db.rollback()
        raise _error(e) from None
    await db.commit()
    return ComputerRevokeResponse(
        setups_disconnected=done["setups"], revoked_keys=done["keys"], already_disconnected=done["already"], revoked_at=done["revoked_at"],
        revoked_by_name=names.get(done["revoked_by"]) if done["revoked_by"] else None,
    )


@router.delete("/setups/{setup_id}", response_model=RevokeResponse)
async def delete_setup(
    request: Request,
    setup_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate),
):
    from app.services.project_auth import is_org_owner_or_admin

    # story 5041 B4b — an AGENT's «disconnect this desktop line» is a card too (see `delete_computer`)
    _agent = await _calling_agent_card_gate(request, db, auth, org_id)
    if _agent is not None:
        from app.services import agent_action

        _refuse = _person_session_refusal()
        _decision = await agent_action.gate_agent_for_org(
            request, db, auth=auth, agent=_agent, org_id=org_id, action_key="desktop_setup.disconnect", refuse=_refuse, target_label=await _setup_card_name(db, org_id, setup_id),
        )
        if _decision is None:  # never (no auto slot)
            raise _refuse
        return _decision
    user_id = _human_only(auth)
    # a setup is an org-level record (who connected which device): the org owner/admin gate is its guard, checked here at the
    # route and again in the service; the lookup below is scoped to this org, so another org's id is «not found»
    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise _error(DesktopSetupError("not_org_admin"))
    try:
        done = await revoke_setup(db, setup_id=setup_id, user_id=user_id, org_id=org_id)
        names = await person_names(db, org_id, {done.revoked_by})
    except DesktopSetupError as e:
        await db.rollback()
        raise _error(e) from None
    await db.commit()
    return RevokeResponse(
        revoked_keys=done.keys, already_disconnected=done.already, revoked_at=done.revoked_at,
        revoked_by_name=names.get(done.revoked_by),
    )


# ── story #4548 — an already set-up device gets its relay token by a person's confirmation (contract 02d2cf71 v1.4 §1.1) ──


async def _auth_or_none(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    x_agent_api_key: str | None = Header(default=None, alias="x-agent-api-key"),
    request: Request = None,  # type: ignore[assignment]
) -> AuthContext | None:
    """The caller's identity, or None — so «no key» answers like every other refusal of the code (setup_not_found)."""
    try:
        return await get_current_user(credentials, x_agent_api_key, None, request)
    except HTTPException:
        return None


class DeviceTokenCodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    setup_id: uuid.UUID | None = None  # PO 11:51Z — left out: the key's own setup
    challenge: str = Field(min_length=43, max_length=43)


class DeviceTokenCodeResponse(BaseModel):
    code: str
    expires_at: datetime


class DeviceTokenCodeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = SETUP_CODE_FIELD


class DeviceTokenCodePeek(BaseModel):
    device_name: str
    org_name: str | None
    expires_at: datetime


class DeviceTokenCodeConfirmed(BaseModel):
    setup_id: uuid.UUID


class DeviceTokenExchangeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = SETUP_CODE_FIELD
    verifier: str = Field(min_length=43, max_length=128)


@router.post("/device-token-codes", status_code=201, response_model=DeviceTokenCodeResponse)
@open_setup_limiter.limit("10/minute")  # per IP, as the setup code
async def post_device_token_code(
    request: Request, response: Response, body: DeviceTokenCodeRequest, db: AsyncSession = Depends(get_db),
    auth: AuthContext | None = Depends(_auth_or_none),
):
    """Asked with the setup's own agent key (PO 08:36Z) — the key asks, it never receives a token."""
    response.headers["Cache-Control"] = "no-store"
    api_key_id = ((auth.claims.get("app_metadata") or {}).get("api_key_id")) if auth is not None else None
    try:
        code, expires_at = await device_codes.create_code(db, api_key_id=api_key_id, setup_id=body.setup_id, challenge=body.challenge)
    except DesktopSetupError as e:
        raise _error(e) from None
    await db.commit()
    return DeviceTokenCodeResponse(code=code, expires_at=expires_at)


@router.post("/device-token-codes/peek", response_model=DeviceTokenCodePeek)
async def post_device_token_code_peek(
    request: Request,
    body: DeviceTokenCodeBody, db: AsyncSession = Depends(get_db), auth: AuthContext = Depends(get_current_user),
):
    user_id = await _person_or_open_screen(request, db, auth)
    try:
        peeked = await device_codes.peek_code(db, code=body.code, user_id=user_id)
    except DesktopSetupError as e:
        raise _error(e) from None
    return DeviceTokenCodePeek(device_name=peeked.device_name, org_name=peeked.org_name, expires_at=peeked.expires_at)


@router.post("/device-token-codes/confirm", response_model=DeviceTokenCodeConfirmed)
async def post_device_token_code_confirm(
    body: DeviceTokenCodeBody, db: AsyncSession = Depends(get_db), auth: AuthContext = Depends(get_current_user),
):
    """A person's session, an owner/admin of the device's own org (not the org the web has open)."""
    user_id = _human_only(auth)
    try:
        setup_id = await device_codes.confirm_code(db, code=body.code, user_id=user_id)
    except DesktopSetupError as e:
        raise _error(e) from None
    await db.commit()
    return DeviceTokenCodeConfirmed(setup_id=setup_id)


@router.post("/device-token-codes/exchange")
@open_setup_limiter.limit("240/minute")  # the app asks every 1.5 s while the person confirms (as the setup exchange)
async def post_device_token_exchange(request: Request, body: DeviceTokenExchangeRequest, db: AsyncSession = Depends(get_db)):
    headers = {"Cache-Control": "no-store"}
    try:
        done = await device_codes.exchange_code(db, code=body.code, verifier=body.verifier)
    except DesktopSetupError as e:
        await db.rollback()
        err = _error(e)
        return JSONResponse(status_code=err.status_code, content={"data": None, "error": err.detail, "meta": None}, headers=headers)
    if done is None:
        await db.rollback()
        return JSONResponse(status_code=202, content={"status": "pending"}, headers=headers)
    await db.commit()
    setup_id, token, agent_ids = done
    return JSONResponse(
        status_code=200, content={"setup_id": str(setup_id), "device_token": token, "agent_member_ids": agent_ids}, headers=headers,
    )
