"""story #4424 — desktop setup in one go: the desktop app asks for a setup code, a person confirms the recipe on the web,
the app exchanges the code once for its agents' keys. No key is copied or pasted by a person.

Contract (PO 07:15Z · 07:21Z · PO decision on when keys are made — the plaintext is born in the exchange answer only):
- create (no login): `{challenge, device_name}` → a one-time code (256-bit, only its sha256 stored), 10 minutes.
- confirm (a person, org owner/admin — never an agent key): one transaction — the recipe's agent-target stages are grouped
  by their **role** (`stage_metadata[stage].role`; a stage without one is its own role — PO 08:31Z). A role declared `human`
  in `role_actor_kinds` (a table keyed by role) goes to the confirming person; every other role gets **one new** agent
  (role member · no key yet), and all of that role's stages are bound to it (the same upsert as the recipe apply API).
  Channel/connector stages are left for later («connect later»).
- exchange (no login, PKCE S256 verifier): before the confirmation `pending`; after it, once — one transaction issues one key
  per agent (scope = the non-admin tool groups · no expiry · tied to this setup) and marks the setup handed over. Never
  again after that. An existing agent the person attached (story #4565) gets its new key only here, in the same transaction
  that revokes every key it had — one agent, one place: the old launcher's connections end (services/stream_access.py).
- revoke («disconnect this device», a person): every key this setup handed out is revoked, and the agents this setup made stop
  (inactive — out of the org's agent count; their record and work stay · story #4434). Nothing else changes: agents that run
  elsewhere, existing agents this setup attached (#4565 — their key from it is revoked, the agent is not stopped) and the
  people's own rows are untouched.

Failures are closed codes (`DesktopSetupError.code`); the router maps them to statuses."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import unicodedata
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.api_key import ApiKey
from app.models.desktop_setup import DesktopSetup
from app.services.oauth_handoff import pkce_challenge_from_verifier

# story 4669 (U6): 30 minutes — a person who signs up on the web, installs the app and comes back to the setup page found the
# code gone at 10 (failure.expired). The app polls until this `expires_at` (setup-flow.ts), so the number lives here only.
SETUP_CODE_TTL = timedelta(minutes=30)
# story #4426 ② — the setup's own steps, written by the backend (grouped by `session_id` = the setup id). A person's action
# carries `meta.human_hand = true`; the one-line read counts those.
EVENT_CODE_ISSUED = "desktop_setup_code_issued"
EVENT_CONFIRMED = "desktop_setup_confirmed"
EVENT_EXCHANGED = "desktop_setup_exchanged"
EVENT_FIRST_RESULT = "desktop_first_result_seen"  # written by the story comment · status · stage publish paths (below)
EVENT_TOOLS_CONNECTED = "desktop_tools_connected"  # written by the MCP manifest route (below)
# sent by the desktop app — read here, carried into the catalog by the PR that sends them (this exact spelling)
EVENT_FIRST_TASK_HANDED = "desktop_first_task_handed"
EVENT_WORKDIR_FALLBACK = "desktop_workdir_fallback"
EVENT_BLOCKED = "desktop_setup_blocked"
EVENT_FIRST_SCREEN_INPUT = "desktop_first_screen_human_input"
# PO 12:49Z — the reasons the desktop app actually sends for «blocked», taken from the sender: today only the company-managed
# MCP policy (shell 4427, PR 184 `setup-flow.ts:160` found · `:237` after_start). A new reason is added here together with
# the shell change that sends it. Anything else is dropped (the web never shows free text as a reason).
# story #4438 — one source: the entrance checks the same sets (onboarding_funnel.DESKTOP_SHELL_META_SHAPES)
from app.services.onboarding_funnel import BLOCKED_REASONS, BLOCKED_RUNTIMES, BLOCKED_WHEN  # noqa: E402
EVENT_DOC_OPENED = "desktop_doc_opened"
# story #4433 (Min 11:55Z) — sent by the desktop app: an agent's session ended early · the person restarted it
EVENT_AGENT_ENDED_EARLY = "desktop_agent_ended_early"
EVENT_AGENT_RESTARTED = "desktop_agent_restarted"
EVENT_AGENT_START_FAILED = "desktop_agent_start_failed"  # story #4452
EVENT_AGENT_NEEDS_SIGN_IN = "desktop_agent_needs_sign_in"  # story #4658
EVENT_AGENT_SIGN_IN_CLEARED = "desktop_agent_sign_in_cleared"  # story #4658 (the question is over)
from app.services.onboarding_funnel import START_FAILED_CODES, START_FAILED_REASONS  # noqa: E402
from app.services.onboarding_funnel import EXIT_CODE_RANGE as _EXIT_CODE_RANGE  # noqa: E402
# the desktop app's runtime ids → members.runtime_type (the values the rest of the product uses) — story 4680: the table lives in
# agent_runtime.py (runtime_capabilities carries its inverse); this name stays for the readers here
from app.services.agent_runtime import DESKTOP_RUNTIME_TYPES as RUNTIME_TYPES  # noqa: E402
from app.services.agent_runtime import DESKTOP_RUNTIME_REGISTRY, RUNTIME_CAPABILITIES, runtime_offered_to  # noqa: E402
_CHALLENGE_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")  # base64url(sha256) without padding
_VERIFIER_RE = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")  # RFC 7636 §4.1


class DesktopSetupError(Exception):
    """A closed code: request_invalid · service_unavailable · code_not_found · code_expired · code_used · code_not_confirmed_yet · verifier_mismatch ·
    already_confirmed · not_org_admin · recipe_not_found · roles_invalid · recipe_too_large · no_agent_role · human_stage_needs_member ·
    setup_not_found · has_organization · pending_invites (story 4427 (나): the new-organization path) · project_required (story 4496:
    no project chosen while the organization has projects) · agent_not_found · agent_not_in_project (story 4565: an existing agent
    to attach)."""

    def __init__(self, code: str, detail: str | None = None, extra: dict | None = None):
        super().__init__(detail or code)
        self.code = code
        self.detail = detail
        self.extra = dict(extra or {})  # story 4784: fields the answer carries beside the code (the free name an `agent_name_taken` offers)


def _hash(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


# story #4576 — what an app may say it can take when it asks for a code; anything else it names is left out (a newer app's word
# this server does not know yet is no error)
# story 4711: «solo» = the first setup in three steps (one new agent for the folder the person chose · no recipe)
# story 5008 (A1): + one word per runtime that needs the app to say it can drive it («rt-opencode» …) — an older server drops the word, an older app never sends it
KNOWN_CAPABILITIES = ("move", "solo", *RUNTIME_CAPABILITIES)


async def create_setup_code(
    db: AsyncSession, *, challenge: str, device_name: str, capabilities: list[str] | None = None,
) -> tuple[str, datetime, uuid.UUID, str]:
    if not _CHALLENGE_RE.match(challenge):
        raise DesktopSetupError("request_invalid", "challenge must be base64url(sha256(verifier)) without padding")
    name = device_name.strip()[:80]
    if not name:
        raise DesktopSetupError("request_invalid", "device_name is required")
    from app.services.onboarding_funnel import emit_onboarding_event

    code = secrets.token_urlsafe(32)
    # PO 12:21Z — the app's step events prove their setup with this; only its hash is kept
    event_token = secrets.token_urlsafe(32)
    expires_at = _now() + SETUP_CODE_TTL
    setup = DesktopSetup(
        code_hash=_hash(code), code_challenge=challenge, device_name=name, expires_at=expires_at,
        event_token_hash=_hash(event_token),
        capabilities=[c for c in KNOWN_CAPABILITIES if c in (capabilities or [])] or None,
    )
    db.add(setup)
    await db.flush()
    await emit_onboarding_event(db, EVENT_CODE_ISSUED, session_id=setup.id, meta={"flow": "desktop_setup"})
    # the setup id is not a secret (nothing can be done with it without an admin session); the app passes it to the web page
    # so steps before the confirmation (a sign-in) can be keyed by it (PO 08:31Z)
    return code, expires_at, setup.id, event_token


async def is_move_setup(db: AsyncSession, setup_id) -> bool:
    """story #4576 (PO 04:24Z) — a confirmed move (no recipe): nothing is handed to its agents as a first task, so the app's
    «first task handed» step is refused for it. A malformed or unknown id is no move."""
    try:
        sid = uuid.UUID(str(setup_id))
    except (TypeError, ValueError):
        return False
    row = (await db.execute(
        select(DesktopSetup.confirmed_at, DesktopSetup.event_definition_key).where(DesktopSetup.id == sid)
    )).first()
    return row is not None and row.confirmed_at is not None and not row.event_definition_key


async def verify_setup_event(
    db: AsyncSession, *, event: str, setup_id: uuid.UUID | None, event_token: str | None, user_id: uuid.UUID | None,
) -> bool:
    """Is this step event proven for its setup (PO 12:21Z)? A desktop app name: the header token matches the setup's hash
    (constant time). A web name: sent by a signed-in member of the setup's org. Anything else — or no such setup — is not."""
    from app.services.onboarding_funnel import DESKTOP_SHELL_EMIT_EVENTS, FE_EMIT_EVENTS

    if setup_id is None or not event.startswith("desktop_"):
        return False  # only the desktop setup's own step names are ever counted by the setup reads
    setup = (await db.execute(
        select(DesktopSetup.event_token_hash, DesktopSetup.org_id, DesktopSetup.revoked_at).where(DesktopSetup.id == setup_id)
    )).first()
    if setup is None:
        return False
    token_hash, org_id, revoked_at = setup
    if event in DESKTOP_SHELL_EMIT_EVENTS:
        # PO 12:51Z — no time limit; the token ends when the setup is disconnected (DELETE)
        if revoked_at is not None:
            return False
        return bool(event_token and token_hash and hmac.compare_digest(_hash(event_token).encode(), token_hash.encode()))
    if event in FE_EMIT_EVENTS and user_id is not None and org_id is not None:
        from app.models.project import OrgMember

        member = (await db.execute(
            select(OrgMember.id).where(OrgMember.org_id == org_id, OrgMember.user_id == user_id, OrgMember.deleted_at.is_(None))
        )).first()
        return member is not None
    return False


async def _active_agent_count(db: AsyncSession, org_id: uuid.UUID) -> int:
    """The org's agents as the plan limit counts them — story 4717 AC4: the one count (app/services/agent_count.py) that
    ee/plan_limits.check_agent_add_limit and GET /desktop/recipes also call, so «available» here is the number the page showed."""
    from app.services.agent_count import plan_agent_count

    return await plan_agent_count(db, org_id)


async def setup_agent_room(db: AsyncSession, org_id: uuid.UUID | None) -> dict | None:
    """story 4717 AC1 — how many more agents this organization can make, read before [시작] so the setup page can say
    «이 레시피는 에이전트 N개가 필요해요 · 지금 M개 더 만들 수 있어요» instead of meeting a 402 after it.
    `{limit, current, available, tier}`: the limit and the count are the ones `check_agent_add_limit` holds a confirmation to
    (ee/plan_limits.agent_room · the one count), `available` = limit − current, never below 0 — the same number a 402's
    `available` carries (`_with_setup_numbers`). `org_id=None` = a person with no organization yet: a new organization starts
    with none. None = no limit is enforced (OSS · an unlimited plan): the page says nothing about a limit."""
    if not settings.is_ee_enabled:
        return None
    from ee.plan_limits import agent_room, new_org_agent_limit  # type: ignore[import]

    if org_id is None:
        limit = await new_org_agent_limit(db)
        room = None if limit is None else (limit, 0, "free")
    else:
        room = await agent_room(db, org_id)
    if room is None:
        return None
    limit, current, tier = room
    return {"limit": limit, "current": current, "available": max(0, limit - current), "tier": tier}


def _with_setup_numbers(exc: HTTPException, *, needed: int, agents_before: int) -> HTTPException:
    """PO 12:30Z — the plan limit's 402 with two numbers the web's limit screen reads: `needed` (new agents this setup makes)
    and `available` (the limit minus the agents there were before this setup, not below 0). The limit's own `current` counts
    the agents this confirmation had already made, so limit − current is never above 0. Numbers only — no plan, price or
    upgrade text; ee/plan_limits is not changed."""
    detail = exc.detail if isinstance(exc.detail, dict) else None
    if exc.status_code != 402 or not detail or detail.get("code") != "PLAN_LIMIT_EXCEEDED":
        return exc
    limit = detail.get("limit")
    available = max(0, int(limit) - agents_before) if isinstance(limit, int) else None
    return HTTPException(status_code=402, detail={**detail, "needed": needed, "available": available}, headers=exc.headers)


async def _setup_by_code(db: AsyncSession, code: str, *, lock: bool = True) -> DesktopSetup:
    q = select(DesktopSetup).where(DesktopSetup.code_hash == _hash(code))
    row = (await db.execute(q.with_for_update() if lock else q)).scalar_one_or_none()
    if row is None:
        raise DesktopSetupError("code_not_found")
    return row


@dataclass
class RoleChoice:
    """One row of the confirmation body: a runtime (an agent is made for the role), owner «me» (the person confirming holds
    it — only for an either row, Qadir 4834 · PO 05:21Z decision ⒜), or `agent_id` — an agent the organization already has
    is attached to this computer for the role (story #4565: no new member · its runtime is its own)."""
    role: str
    runtime: str | None = None
    owner: str | None = None
    agent_id: str | None = None
    tools: list[str] | None = None  # story 4653 (PO 14015): the CLI names this agent uses — cleaned by clean_agent_tools
    add_to_team: bool = False  # story 4832 (a MOVE row only): the agent is not on the project's team yet — put it there with this confirmation (same transaction, same rule as the access route)


@dataclass
class RoleBinding:
    """Who holds each setup row: the person confirming (human rows and either rows chosen as «me»), a new agent on a
    runtime, or an existing agent (story #4565 · its id, checked against the org in the confirmation). `order` is the
    recipe's own role order."""
    order: list[str]
    person_roles: set[str]
    agent_runtimes: dict[str, str]
    existing_agents: dict[str, uuid.UUID] = field(default_factory=dict)
    agent_tools: dict[str, list[str]] = field(default_factory=dict)  # story 4653: role → cleaned tool names


# the product's limits for one setup (PO 06:04Z: judged here with recipe_too_large, not by the request schema)
SETUP_MAX_ROLES = 50
SETUP_ROLE_NAME_MAX = 200


def bind_setup_roles(rows: list[dict], roles: list[RoleChoice], capabilities: list[str] | None = None) -> RoleBinding:
    """The one place a confirmation body is checked against a recipe's setup rows (`setup_role_rows`) — every confirmation
    route uses it. A human row is never sent (it is the person); an agent row needs a runtime; an either row takes a runtime or
    owner «me». Anything else (an unknown or repeated role, a human row sent, «me» on an agent row, both or neither of runtime
    and owner, a row left out) → roles_invalid. When no row is left for an agent → no_agent_role: the setup exists to start
    agents on this device (a person-only flow makes none). More rows than SETUP_MAX_ROLES or a role name longer than
    SETUP_ROLE_NAME_MAX (in the body or the recipe) → recipe_too_large."""
    if len(roles) > SETUP_MAX_ROLES or len(rows) > SETUP_MAX_ROLES or any(
        len(r.role) > SETUP_ROLE_NAME_MAX for r in roles
    ) or any(len(r["role"]) > SETUP_ROLE_NAME_MAX for r in rows):
        raise DesktopSetupError("recipe_too_large", f"up to {SETUP_MAX_ROLES} roles of up to {SETUP_ROLE_NAME_MAX} characters")
    order = [r["role"] for r in rows]
    kind = {r["role"]: r["kind"] for r in rows}
    person = {r["role"] for r in rows if r["kind"] == "human"}
    runtimes: dict[str, str] = {}
    existing: dict[str, uuid.UUID] = {}
    agent_tools: dict[str, list[str]] = {}
    seen: set[str] = set()
    for r in roles:
        k = kind.get(r.role)
        if r.role in seen or k is None or k == "human":
            raise DesktopSetupError("roles_invalid", f"role {r.role!r}")
        seen.add(r.role)
        if r.tools is not None:
            agent_tools[r.role] = clean_agent_tools(r.tools)
        if sum(x is not None for x in (r.runtime, r.owner, r.agent_id)) > 1:
            raise DesktopSetupError("roles_invalid", f"role {r.role!r}: one of a runtime, owner or agent")
        if r.agent_id is not None:
            # story #4565: an existing agent for an agent or either row — the same agent once per setup (one agent, one place)
            try:
                agent = uuid.UUID(str(r.agent_id))
            except ValueError:
                raise DesktopSetupError("roles_invalid", f"role {r.role!r}: agent id") from None
            if agent in existing.values():
                raise DesktopSetupError("roles_invalid", f"role {r.role!r}: the same agent for two roles")
            existing[r.role] = agent
        elif r.owner == "me" and k == "either":
            person.add(r.role)
        elif r.owner is None and runtime_offered_to(r.runtime, capabilities):  # story 5008: enabled, and — for a runtime that needs it — the app said it can drive it
            runtimes[r.role] = r.runtime
        else:
            raise DesktopSetupError("roles_invalid", f"role {r.role!r} / runtime {r.runtime!r} / owner {r.owner!r}")
    missing = [role for role in order if role not in person and role not in runtimes and role not in existing]
    if missing:
        raise DesktopSetupError("roles_invalid", f"a runtime is needed for: {missing}")
    if not runtimes and not existing:
        raise DesktopSetupError("no_agent_role", "every row is the person's — the setup starts at least one agent")
    return RoleBinding(order=order, person_roles=person, agent_runtimes=runtimes, existing_agents=existing, agent_tools=agent_tools)


def group_exchange_agents(members: list[dict], kind: str) -> dict[str, dict]:
    """The agents an exchange hands over, one entry per agent (pure — story 4653 ④). A recipe's agent appears once per stage, so
    its tools are the union of its rows' tools (cleaned, the runtime left out); a move's agent is its id, runtime and tools."""
    per_agent: dict[str, dict] = {}
    for m in members:
        if m["kind"] != "agent":
            continue
        if kind == "solo":
            # story 4711: a solo setup's agent — made by the confirmation, so not «existing» (its key is made, not rotated); no recipe role
            per_agent.setdefault(m["member_id"], {"member_id": m["member_id"], "runtime": m["runtime"], "name": m.get("name") or "", "tools": clean_agent_tools(m.get("tools"), m.get("runtime"))})
            continue
        if kind == "move":
            # story #4576 (PO 04:24Z): a move's agent — its id and runtime (its name is added with its new key below); no recipe
            # role or stages, there is no recipe
            per_agent.setdefault(m["member_id"], {"member_id": m["member_id"], "runtime": m["runtime"], "existing": True, "tools": clean_agent_tools(m.get("tools"), m.get("runtime"))})
            continue
        entry = per_agent.setdefault(m["member_id"], {"member_id": m["member_id"], "role": m.get("role") or m["stage"], "stages": [], "runtime": m["runtime"], "tools": []})
        entry["tools"] = clean_agent_tools([*entry["tools"], *(clean_agent_tools(m.get("tools"), m.get("runtime")))], m.get("runtime"))
        if m.get("existing"):
            entry["existing"] = True
        entry["stages"].append(m["stage"])
    return per_agent


def stage_role(definition, stage: str) -> str:
    """A stage's role (`stage_metadata[stage].role`); an older definition without one: the stage is its own role."""
    role = (definition.stage_metadata.get(stage) or {}).get("role")
    return role if isinstance(role, str) and role else stage


def ordered_agent_stages(definition) -> list[str]:
    """The agent-target stages in the recipe's own order (the payload's stage enum; else the stage_metadata order)."""
    from app.services.recipe_role_bindings import stage_target

    order = ((definition.payload_schema or {}).get("properties") or {}).get("stage", {}).get("enum") or []
    stages = [s for s in order if s in definition.stage_metadata] + [s for s in definition.stage_metadata if s not in order]
    return [s for s in stages if stage_target(definition, s) == "agent"]


def setup_role_rows(definition) -> list[dict]:
    """PO 16:03Z — the one place a recipe's setup rows are worked out: one row per role that holds an agent-target stage, in the
    recipe's order, `{role, kind, stages}`. kind = the role's `role_actor_kinds` value (human · agent · either; none declared →
    agent). The confirmation checks against these rows and `GET /desktop/recipes` hands them to the web — the web no longer
    works them out itself. A human row is bound to the person confirming; an agent row needs a runtime; an either row takes a
    runtime or owner «me» (bind_setup_roles)."""
    kinds = definition.role_actor_kinds or {}  # keyed by role (events.py reads it the same way)
    rows: list[dict] = []
    by_role: dict[str, dict] = {}
    for s in ordered_agent_stages(definition):
        role = stage_role(definition, s)
        if role not in by_role:
            kind = kinds.get(role)
            by_role[role] = {"role": role, "kind": kind if kind in ("human", "agent", "either") else "agent", "stages": []}
            rows.append(by_role[role])
        by_role[role]["stages"].append(s)
    return rows


def recipe_startable(definition) -> bool:
    """A recipe the desktop setup can start: enabled, a flow (the payload's stage enum), a screen name and at least one row that
    becomes an agent (human-only recipes make no agent on this device)."""
    stages = ((definition.payload_schema or {}).get("properties") or {}).get("stage", {}).get("enum")
    return (
        bool(definition.enabled) and isinstance(stages, list) and bool(stages) and bool((definition.name or "").strip())
        and any(r["kind"] != "human" for r in setup_role_rows(definition))
    )


async def list_setup_recipes(db: AsyncSession, *, org_id: uuid.UUID | None) -> list[dict]:
    """PO 16:03Z — the recipes this org can start from the desktop setup (platform presets ∪ this org's own, the same visibility
    as the confirmation's lookup), each with its setup rows from `setup_role_rows`.
    `org_id=None` (story 4427 (나) · PO 02:26Z — a person with no organization yet): the platform presets only, never any
    organization's own recipe — the condition is `org_id IS NULL` and nothing else."""
    from app.models.event_definition import EventDefinition

    visible = (
        EventDefinition.org_id.is_(None) if org_id is None
        else (EventDefinition.org_id == org_id) | (EventDefinition.org_id.is_(None))
    )
    definitions = (await db.execute(
        select(EventDefinition).where(visible).order_by(EventDefinition.name, EventDefinition.key)
    )).scalars().all()
    return [
        # org_id: null for a platform preset (the web names presets in the viewer's language by key — Qadir 4834)
        {"id": d.id, "key": d.key, "org_id": d.org_id, "name": d.name, "description": d.description, "roles": setup_role_rows(d)}
        for d in definitions if recipe_startable(d)
    ]


async def confirm_setup_new_org(
    db: AsyncSession,
    *,
    code: str,
    user_id: uuid.UUID,
    org_name: str,
    project_name: str,
    recipe_id: uuid.UUID,
    roles: list[RoleChoice],
    auth,
    workdir_hint: str | None = None,
    background_tasks=None,
) -> tuple[uuid.UUID, list[dict], uuid.UUID, uuid.UUID, uuid.UUID]:
    """story 4427 (나) · design doc 9a4cb445 — «시작» on the setup page for a person with no organization: the organization, its
    first project and the setup (agents · bindings · first work item) in **one transaction**. Returns (setup_id, members,
    work_item_id, org_id, project_id). Never commits itself: the confirmation's one commit is the first stage's publish, as in
    `confirm_setup`, and any error before it rolls everything back — no organization is left behind by a failed setup.

    Order (PO 02:57Z): e-mail gate → per-user lock → the code (row lock) → a replay by the same person returns what the code
    made → the code's state → no organization yet → no pending invite → owned-org limit → create → `confirm_setup` itself."""
    from app.repositories.org_invite import OrgInviteRepository
    from app.models.user import User
    from app.services.org_project_create import (
        check_owned_org_limit,
        check_project_create_allowed,
        create_org_with_owner,
        create_project_with_member,
        has_active_org,
        lock_first_org_path,
        require_verified_email_for_org,
    )

    await require_verified_email_for_org(db, str(user_id))
    await lock_first_org_path(db, user_id)
    setup = await _setup_by_code(db, code)
    # the same person pressing again after a confirmation whose answer was lost: what this code made, as it is (nothing made or
    # re-applied). The confirmation row holds the organization and project it was confirmed into.
    if setup.confirmed_at is not None and setup.confirmed_by == user_id and setup.revoked_at is None:
        return setup.id, list(setup.members or []), setup.work_item_id, setup.org_id, setup.project_id
    if setup.revoked_at is not None or setup.exchanged_at is not None:
        raise DesktopSetupError("code_used")
    if _now() >= setup.expires_at:
        raise DesktopSetupError("code_expired")
    if setup.confirmed_at is not None:
        raise DesktopSetupError("already_confirmed")

    if await has_active_org(db, user_id):
        raise DesktopSetupError("has_organization")
    # only a verified e-mail is looked up (as `GET /invites/mine`): an unverified address could be anyone's
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is not None and user.email_verified and user.email:
        if await OrgInviteRepository(db).pending_for_email(user.email, user.id):
            raise DesktopSetupError("pending_invites")
    await check_owned_org_limit(db, str(user_id))

    org = await create_org_with_owner(db, name=org_name, slug=None, user_id=str(user_id), owner_member_id=None)
    await check_project_create_allowed(db, org.id)
    project = await create_project_with_member(
        db, org_id=org.id, name=project_name, description=None, slug=None, user_id=str(user_id),
    )
    setup_id, members, work_item_id = await confirm_setup(
        db, code=code, user_id=user_id, org_id=org.id, project_id=project.id, recipe_id=recipe_id, roles=roles, auth=auth,
        workdir_hint=workdir_hint, background_tasks=background_tasks,
    )
    return setup_id, members, work_item_id, org.id, project.id


async def confirm_setup_first_project(
    db: AsyncSession,
    *,
    code: str,
    user_id: uuid.UUID,
    org_id: uuid.UUID,
    project_name: str,
    recipe_id: uuid.UUID,
    roles: list[RoleChoice],
    auth,
    workdir_hint: str | None = None,
    background_tasks=None,
) -> tuple[uuid.UUID, list[dict], uuid.UUID, uuid.UUID]:
    """story 4496 (PO 09:32Z (가)) — «시작» with no project chosen, in an organization that has **no project yet**: its first
    project and the setup in **one transaction** (the new-organization path's rule, `confirm_setup_new_org`). Returns (setup_id,
    members, work_item_id, project_id). Never commits itself; any error before the first stage's publish rolls everything back.

    Order: the code (row lock) → a replay by the same person returns what the code made (**nothing is made before this** — a
    second press must not make a second project) → the code's state → organization admin → the organization row lock (two codes
    of one organization at once see one count) → the organization's real project count (any → `project_required`: use one of
    them, never make another) → the plan's project limit → create → `confirm_setup` itself."""
    from app.models.organization import Organization
    from app.models.project import Project
    from app.services.org_project_create import check_project_create_allowed, create_project_with_member
    from app.services.project_auth import is_org_owner_or_admin

    setup = await _setup_by_code(db, code)
    if (
        setup.confirmed_at is not None and setup.confirmed_by == user_id and setup.org_id == org_id and setup.revoked_at is None
    ):
        return setup.id, list(setup.members or []), setup.work_item_id, setup.project_id
    if setup.revoked_at is not None or setup.exchanged_at is not None:
        raise DesktopSetupError("code_used")
    if _now() >= setup.expires_at:
        raise DesktopSetupError("code_expired")
    if setup.confirmed_at is not None:
        raise DesktopSetupError("already_confirmed")
    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")

    await db.execute(select(Organization.id).where(Organization.id == org_id).with_for_update())
    existing = (await db.execute(
        select(func.count()).select_from(Project).where(Project.org_id == org_id, Project.deleted_at.is_(None))
    )).scalar_one()
    if existing:
        raise DesktopSetupError("project_required", f"org_id={org_id} has {existing} project(s) — choose one")
    await check_project_create_allowed(db, org_id)
    project = await create_project_with_member(
        db, org_id=org_id, name=project_name, description=None, slug=None, user_id=str(user_id),
    )
    setup_id, members, work_item_id = await confirm_setup(
        db, code=code, user_id=user_id, org_id=org_id, project_id=project.id, recipe_id=recipe_id, roles=roles, auth=auth,
        workdir_hint=workdir_hint, background_tasks=background_tasks,
    )
    return setup_id, members, work_item_id, project.id


async def _put_agent_on_team(db: AsyncSession, *, user_id: uuid.UUID, project_id: uuid.UUID, agent_id: uuid.UUID) -> bool:
    """story 4832 — the move's `add_to_team`: the grant is `grant_agent_project_access` (the access route's own function: the same who-may-do-it rule
    inside it, the same agent checks, nothing committed here — the confirmation commits once, and a confirmation that fails leaves no access
    behind). Its refusals become this flow's closed codes. Returns whether THIS confirmation wrote the grant: an agent another request put on the
    team in the meantime is on the team (True is never claimed for it — the event names only who this confirmation added)."""
    from app.services.project_agent_grant import ALREADY_GRANTED, AGENT_INVALID, NOT_ALLOWED, AgentGrantRefused, grant_agent_project_access

    try:
        await grant_agent_project_access(db, project_id=project_id, member_id=agent_id, by_user_id=user_id)
    except AgentGrantRefused as e:
        if e.reason == ALREADY_GRANTED:
            return False
        if e.reason == NOT_ALLOWED:
            raise DesktopSetupError("not_org_admin") from None
        raise DesktopSetupError("agent_not_found" if e.reason == AGENT_INVALID else "agent_not_in_project") from None
    return True


async def _attachable_runtime(db: AsyncSession, *, org_id: uuid.UUID, project_id: uuid.UUID, agent_id: uuid.UUID, capabilities: list[str] | None = None, chosen: str | None = None) -> str:
    """story #4565 — the runtime (claude · codex) of an agent the confirming person may attach, or a closed code. An id that
    is not an active agent of THIS org is `agent_not_found` (another org's agent and no agent at all read the same — whether it
    exists elsewhere never shows), and so does one on a runtime the desktop cannot run (Qadir lens · the card); not yet in the
    setup's project → `agent_not_in_project` (the person adds it to the project first — the setup never widens an agent's access)."""
    from app.models.member import Member
    from app.services.project_auth import project_accessible_member_ids

    row = (await db.execute(
        select(Member.type, Member.is_active, Member.runtime_type).where(Member.id == agent_id, Member.org_id == org_id)
    )).first()
    if row is None or row.type != "agent" or not row.is_active:
        raise DesktopSetupError("agent_not_found")
    runtime = {v: k for k, v in RUNTIME_TYPES.items()}.get(row.runtime_type or "")
    if runtime is None and not (row.runtime_type or "").strip() and chosen is not None:
        # story 5123 — an agent made without a runtime (the MCP / API way) is moved on the runtime the person CHOSE for it (the move writes it on the agent); only a runtime this server runs
        # on a desktop and this app can drive is accepted — anything else is a bad request, not «no such agent»
        if chosen not in RUNTIME_TYPES or not runtime_offered_to(chosen, capabilities):
            raise DesktopSetupError("roles_invalid", "that runtime cannot be chosen")
        runtime = chosen
    elif chosen is not None:
        raise DesktopSetupError("roles_invalid", "only an agent without a runtime takes one with the move")  # an agent that has its own never takes another from the row
    if runtime is None or not runtime_offered_to(runtime, capabilities):  # story 5008: a runtime that needs the app's word is not attachable by an app that did not say it
        raise DesktopSetupError("agent_not_found")  # Qadir lens (card): another runtime reads the same as no agent
    if agent_id not in await project_accessible_member_ids(db, org_id, project_id):
        raise DesktopSetupError("agent_not_in_project")
    return runtime


def _confirmed_again(setup: DesktopSetup, user_id: uuid.UUID, org_id: uuid.UUID) -> bool:
    """PO 11:48Z — the same person confirming the same setup again gets it as it is (200): after a confirmation whose commit
    went through but whose answer did not (a 500 from a hook after the commit), pressing again must not look like a failure.
    Nothing is made or re-applied (a different body changes nothing). Anyone else is still refused."""
    return setup.confirmed_at is not None and setup.confirmed_by == user_id and setup.org_id == org_id and setup.revoked_at is None


async def _check_confirmable(
    db: AsyncSession, setup: DesktopSetup, *, user_id: uuid.UUID, org_id: uuid.UUID, project_id: uuid.UUID,
) -> None:
    """The code's state and the confirming person's right — the same for a recipe setup and a move (story #4576)."""
    from app.services.project_auth import is_org_owner_or_admin, require_project_access

    if setup.revoked_at is not None or setup.exchanged_at is not None:
        raise DesktopSetupError("code_used")
    if _now() >= setup.expires_at:
        raise DesktopSetupError("code_expired")
    if setup.confirmed_at is not None:
        raise DesktopSetupError("already_confirmed")
    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    await require_project_access(db, user_id, project_id, org_id, not_found_detail="Project not found")


# story 4653 (PO 14015 (가)-a): the CLIs an agent of this setup uses — names only, kept on its member. The app checks these
# (and claude · codex always); a name that is not a short plain word is dropped, and the list is capped.
# ONE rule for the names (PO 17027 ②): a short lowercase word of 1–24 characters. The web's setup screen keeps the same rule
# (apps/web lib/desktop-setup.ts AGENT_TOOL_NAME_RE + AGENT_TOOL_NAME_MAX), and the request refuses a name outside it with a 422.
AGENT_TOOL_NAME = re.compile(r"^[a-z][a-z0-9_-]{0,23}$")
AGENT_TOOL_NAME_MAX = 24
AGENT_TOOLS_CAP = 8  # the list in all, the runtime included


def bad_agent_tool_names(raw: list) -> list[str]:
    """The names in a request list that are not on the rule (PO 17027 ②: the request refuses them with a 422 that names them)."""
    return [str(x) for x in raw if not (isinstance(x, str) and AGENT_TOOL_NAME.fullmatch(x))]


def clean_agent_tools(raw: object, runtime: str | None = None) -> list[str]:
    """The tool names one member keeps, for what is stored and handed to the app: names on the rule, no repeat, the runtime
    NOT among them (the runtime's own sign-in is always checked — PO 17027 ④ «런타임 칩 중복 제거»), at most AGENT_TOOLS_CAP.
    Anything else (not a list, a non-string, a name off the rule) is dropped here, never raised on — the request is refused
    before it gets this far (RoleIn)."""
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for item in raw:
        if isinstance(item, str) and AGENT_TOOL_NAME.fullmatch(item) and item != runtime and item not in out:
            out.append(item)
        if len(out) >= AGENT_TOOLS_CAP:
            break
    return out


async def _write_chosen_runtime(db: AsyncSession, *, org_id: uuid.UUID, agent_id: uuid.UUID, runtime: str) -> None:
    """story 5123 — put the runtime the person chose on an agent that had none (the same writer the web's runtime selector and the solo create use: `members.runtime_type`)"""
    from app.repositories.team_member import TeamMemberRepository

    from app.models.member import Member

    # the row is locked (and read again) before the write: two confirmations of the same blank agent run one after the other — the second sees the runtime the first wrote and is never allowed to
    # write over it (the same value is «already» · another one is refused); an agent switched off or changed since the check is not written
    row = (await db.execute(
        select(Member.type, Member.is_active, Member.runtime_type).where(Member.id == agent_id, Member.org_id == org_id).with_for_update()
    )).first()
    if row is None or row.type != "agent" or not row.is_active:
        raise DesktopSetupError("agent_not_found")
    if (row.runtime_type or "").strip():
        if row.runtime_type == RUNTIME_TYPES[runtime]:
            return
        raise DesktopSetupError("roles_invalid", "the agent has a runtime now")
    repo = TeamMemberRepository(db, org_id)
    member = await repo.get(agent_id) or await repo.get_projectless_agent(agent_id)
    if member is None:
        raise DesktopSetupError("agent_not_found")
    await repo.apply_anchor_update(member, {"runtime_type": RUNTIME_TYPES[runtime]})


def setup_kind(setup: DesktopSetup) -> str | None:
    """story #4576 — which kind of setup this is (the web's progress: a move has two steps, ready → Sprintable connected, and no
    first task or result · the app attaches a move's agents with no recipe role or stages): «move» = confirmed with no recipe ·
    «recipe» = confirmed with one · «solo» (story 4711) = confirmed with no recipe, for one agent the confirmation made ·
    None before a confirmation."""
    if setup.confirmed_at is None:
        return None
    if setup.event_definition_key:
        return "recipe"
    return "solo" if any(m.get("solo") for m in (setup.members or [])) else "move"


async def confirm_move_setup(
    db: AsyncSession,
    *,
    code: str,
    user_id: uuid.UUID,
    org_id: uuid.UUID,
    project_id: uuid.UUID,
    roles: list[RoleChoice],
    workdir_hint: str | None = None,
) -> tuple[uuid.UUID, list[dict], None]:
    """story #4576 (PO 04:11Z) — «옮기기»: agents the organization already has move to this computer. No recipe: the confirmation
    is the device and its keys only — no recipe-stage binding is written (a recipe confirmation upserts the project's one row per
    stage, so moving agents one by one under the same recipe routed every earlier agent's stage work to the last one), no story
    is made and nothing is published. Every row must be an existing agent (`move_needs_existing_agents` otherwise), checked as
    an attached one (#4565 — this org · active · a desktop runtime · already in the project); the same agent once; at most
    SETUP_MAX_ROLES. Its keys rotate at the exchange, as for any attached agent (4565 AC2). Returns (setup_id, members, None);
    never commits."""
    from app.models.member import Member
    from app.services.onboarding_funnel import emit_onboarding_event

    setup = await _setup_by_code(db, code)
    if _confirmed_again(setup, user_id, org_id):
        return setup.id, list(setup.members or []), None
    await _check_confirmable(db, setup, user_id=user_id, org_id=org_id, project_id=project_id)
    # PO 04:24Z — an app from before this cannot take a move's exchange (its agents carry no recipe role or stages): only a code
    # whose app said it can
    if "move" not in (setup.capabilities or []):
        raise DesktopSetupError("app_cannot_move")

    if not roles:
        raise DesktopSetupError("move_needs_existing_agents", "no agent chosen")
    if len(roles) > SETUP_MAX_ROLES:
        raise DesktopSetupError("recipe_too_large", f"{len(roles)} agents (at most {SETUP_MAX_ROLES})")
    agent_ids: list[uuid.UUID] = []
    tools_by_agent: dict[uuid.UUID, list[str] | None] = {}
    chosen_runtime: dict[uuid.UUID, str] = {}  # story 5123: the runtime the person picked for an agent that has none
    for r in roles:
        if r.owner is not None or not r.agent_id:
            raise DesktopSetupError("move_needs_existing_agents", "every row of a move is an agent the organization already has")
        try:
            agent_id = uuid.UUID(str(r.agent_id))
        except ValueError:
            raise DesktopSetupError("roles_invalid", "agent id") from None
        if agent_id in agent_ids:
            raise DesktopSetupError("roles_invalid", "the same agent twice")
        agent_ids.append(agent_id)
        tools_by_agent[agent_id] = r.tools
        if r.runtime is not None:
            chosen_runtime[agent_id] = r.runtime

    members: list[dict] = []
    add_to_team = {uuid.UUID(str(r.agent_id)) for r in roles if r.add_to_team}
    added: list[uuid.UUID] = []  # story 4832: the agents this confirmation put on the project's team (who, not just how many — the event names them)
    for agent_id in agent_ids:
        try:
            runtime = await _attachable_runtime(db, org_id=org_id, project_id=project_id, agent_id=agent_id, capabilities=setup.capabilities, chosen=chosen_runtime.get(agent_id))
        except DesktopSetupError as e:
            # story 4832 (PO 11-03 «팀에 넣고 옮기기»): only a row that ASKED for it, and only for «not on the team yet» — every other refusal (another org's agent,
            # an agent with no desktop runtime, …) stays as it was, and the checks before the team's are `_attachable_runtime`'s own (it is asked again after the grant)
            if e.code != "agent_not_in_project" or agent_id not in add_to_team:
                raise
            if await _put_agent_on_team(db, user_id=user_id, project_id=project_id, agent_id=agent_id):
                added.append(agent_id)
            runtime = await _attachable_runtime(db, org_id=org_id, project_id=project_id, agent_id=agent_id, capabilities=setup.capabilities, chosen=chosen_runtime.get(agent_id))
        if agent_id in chosen_runtime:
            await _write_chosen_runtime(db, org_id=org_id, agent_id=agent_id, runtime=runtime)
        name = (await db.execute(select(Member.name).where(Member.id == agent_id))).scalar_one_or_none() or ""
        # PO 04:24Z — a move's agent is its id, its runtime and its own name: no recipe role, no stages
        members.append({"member_id": str(agent_id), "kind": "agent", "runtime": runtime, "existing": True, "name": " ".join(name.split())[:120],
                        "tools": clean_agent_tools(tools_by_agent.get(agent_id), runtime)})  # story 4653

    setup.org_id = org_id
    setup.project_id = project_id
    setup.event_definition_key = None
    setup.confirmed_by = user_id
    setup.confirmed_at = _now()
    setup.members = members
    setup.workdir_hint = workdir_hint
    await db.flush()
    await emit_onboarding_event(
        db, EVENT_CONFIRMED, session_id=setup.id, org_id=org_id, project_id=project_id,
        meta={"flow": "desktop_move", "human_hand": True, "agents": len(members),
              "added_to_team": len(added), "added_agent_ids": [str(a) for a in added]},
    )
    return setup.id, members, None


async def _with_existing_project(db: AsyncSession, exc: HTTPException, *, org_id: uuid.UUID, user_id: uuid.UUID) -> HTTPException:
    """story 4711 (PO 03:55Z): the plan's project limit (402) on a NEW folder project — when the organization has exactly one project
    and the person can open it, the 402 also names it (`existing_project`), so the card can ask «이 폴더의 에이전트를 ‹{project}›에
    넣어 시작할까요?» and the person's [넣고 시작] sends that `project_id`. Nothing is put there on the server's own: the plan is not
    changed and no one is moved quietly. Any other error passes as it is."""
    from app.models.project import Project
    from app.services.project_auth import has_project_access

    detail = exc.detail if isinstance(exc.detail, dict) else None
    if exc.status_code != 402 or not detail or detail.get("code") != "PLAN_LIMIT_EXCEEDED" or detail.get("resource") != "project":
        return exc
    rows = (await db.execute(
        select(Project.id, Project.name).where(Project.org_id == org_id, Project.deleted_at.is_(None)).limit(2)
    )).all()
    if len(rows) != 1 or not await has_project_access(db, user_id, rows[0].id, org_id):
        return exc
    return HTTPException(
        status_code=402, detail={**detail, "existing_project": {"id": str(rows[0].id), "name": rows[0].name}}, headers=exc.headers,
    )


async def setup_project_room(db: AsyncSession, org_id: uuid.UUID, user_id: uuid.UUID) -> dict | None:
    """story 4934 — whether a NEW project can still be made here, read before [만들기] so the solo card can say «무료 플랜은 프로젝트가
    하나예요 — ‹이름› 프로젝트에 넣어 만들어요» the moment a folder is picked instead of after the first press (the 402 of confirm-solo).
    The one rule: `check_project_create_allowed` is the very call confirm-solo makes (ee/plan_limits.check_project_create_limit), and the
    name comes from `_with_existing_project` — nothing is counted twice here. None = a new project is allowed, or no limit is enforced
    (OSS · a paid plan), or an error that is not the project limit (nothing said · nothing held — a number is never made up).
    `{limit, existing_project}`: existing_project = the organization's one project the person can open, or None when there is none to name.
    Nothing more is shown than the 402 of confirm-solo already hands the same person (the block and that one project's id · name)."""
    from app.services.org_project_create import check_project_create_allowed
    from app.services.project_auth import is_org_owner_or_admin

    if not await is_org_owner_or_admin(db, user_id, org_id):
        return None  # the same gate confirm-solo holds before it ever reaches the project limit: a member who cannot confirm is told nothing about it
    try:
        await check_project_create_allowed(db, org_id)
    except HTTPException as exc:
        held = await _with_existing_project(db, exc, org_id=org_id, user_id=user_id)
        detail = held.detail if isinstance(held.detail, dict) else None
        if held.status_code != 402 or not detail or detail.get("code") != "PLAN_LIMIT_EXCEEDED" or detail.get("resource") != "project":
            return None
        existing = detail.get("existing_project")
        return {"limit": detail.get("limit"), "existing_project": existing if isinstance(existing, dict) else None}
    return None


SOLO_AGENT_NAMES = {r.id: r.agent_name for r in DESKTOP_RUNTIME_REGISTRY}  # story 4711 (Yuna): the agent is called what the person picked (story 5008: the registry carries the names)


_KEY_IGNORED = frozenset("\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0\u2800")  # draw as nothing but are not format characters: grapheme joiner, Hangul/Khmer fillers, braille blank


def _name_key(name: str | None) -> str:
    """What makes two names the same name: compatibility-normalized (full-width letters), format characters dropped (a zero-width space does not make
    a second «Zed Bot»), spaces collapsed, case ignored."""
    # format characters first (a joiner between a letter and a combining mark must not keep them apart), then the folding
    dropped = "".join(ch for ch in (name or "") if unicodedata.category(ch) != "Cf" and ch not in _KEY_IGNORED and not 0xFE00 <= ord(ch) <= 0xFE0F)
    return " ".join(unicodedata.normalize("NFKC", dropped).split()).casefold()


async def _unique_name(db: AsyncSession, model, *conds, base: str, limit: int | None = None) -> str:
    """`base`, or `base 2`, `base 3` … — the first not taken among the rows `conds` select (`_name_key`). With `limit` the answer never passes it: the
    base is cut before the number is added (a 60-character name's free neighbour is still 60 characters)."""
    taken = {_name_key(n) for (n,) in (await db.execute(select(model.name).where(*conds))).all()}
    name, n = base, 1
    while _name_key(name) in taken:
        n += 1
        tail = f" {n}"
        name = f"{base[:max(limit - len(tail), 0)] if limit is not None else base}{tail}"
    return name


async def _write_created_line(db: AsyncSession, *, org_id: uuid.UUID, conversation_id: uuid.UUID, sender_id: uuid.UUID, agent_id: uuid.UUID,
                              name: str, runtime: str, folder: str | None) -> None:
    """story 4784 (PO 08:06Z): the first line of the new room says why the person is here — «에이전트를 만들었어요 · 이름 · 도구 · 폴더», from the
    person who pressed «만들기». Written straight to the room (not dispatched): it asks nothing of the agent, so its activation names nobody
    and expects no answer (the same shape as the remote prompt line)."""
    from app.models.conversation import ConversationMessage
    from app.services.i18n_catalog import t
    from app.services.org_locale import resolve_org_locale

    locale = await resolve_org_locale(db, org_id)
    tool = SOLO_AGENT_NAMES[runtime]
    content = t("desktop_setup.agent_created_line", locale, name=name, tool=tool, folder=folder) if folder \
        else t("desktop_setup.agent_created_line_no_folder", locale, name=name, tool=tool)
    db.add(ConversationMessage(
        id=uuid.uuid4(), conversation_id=conversation_id, sender_id=sender_id, content=content, mentioned_ids=[],
        msg_metadata={"activation": {"audience": [], "kind": "agent_created", "expects_response": False},
                      "agent_created": {"agent_member_id": str(agent_id)}},
    ))
    await db.flush()


async def confirm_solo_setup(
    db: AsyncSession,
    *,
    code: str,
    user_id: uuid.UUID,
    org_id: uuid.UUID,
    runtime: str,
    project_id: uuid.UUID | None,
    project_name: str | None,
    auth,
    workdir_hint: str | None = None,
    tools: list[str] | None = None,
    agent_name: str | None = None,
    agent_role: str | None = None,
    folder_name: str | None = None,
) -> tuple[uuid.UUID, list[dict], uuid.UUID, uuid.UUID]:
    """story 4711 (PO 03:36Z) — the first setup in three steps: one agent on the runtime the person picked, for the folder they
    chose. No recipe, no story, nothing published. Returns (setup_id, members, project_id, conversation_id); never commits.

    The project is the app's answer to «which project already uses this folder» (`project_id` — the app keeps folder → project,
    the server never sees a path), else a new project named after the folder (`project_name`; a name already taken in the
    organization becomes «{name} 2»). The agent is called what the person typed (story 4784 — taken by an active agent: `agent_name_taken`
    with the free name, nothing made); a page from before sends none and the agent is called by its program's name («Claude Code 2» when
    taken). The
    plan's agent limit (402) and project limit roll everything back. The person ↔ agent DM is made with it: it is the first
    screen after the start. A replay by the same person returns what the code made."""
    from app.models.member import Member
    from app.models.organization import Organization
    from app.models.project import Project
    from app.repositories.team_member import TeamMemberRepository
    from app.services.member_resolver import resolve_member
    from app.services.org_agent import create_org_level_agent
    from app.services.project_auth import is_org_owner_or_admin, require_project_access

    # story 4784: two presses at once on different codes must not both find the same name free (no unique key on member names). The organization's
    # row is the one lock every agent-making setup of it takes — and FIRST, before the setup row: the organization's deletion locks organization →
    # agent members → setup rows, so this order (organization → setup) never meets it the other way round.
    # Only for an owner/admin (the refusal below is theirs to get): a plain member's wrong call must not queue on the organization's row (Kadir 5245 ⓑ).
    org_locked = await is_org_owner_or_admin(db, user_id, org_id)
    if org_locked:
        await db.execute(select(Organization.id).where(Organization.id == org_id).with_for_update())
    setup = await _setup_by_code(db, code)
    if _confirmed_again(setup, user_id, org_id):
        members = list(setup.members or [])
        if not (members and members[0].get("solo") and members[0].get("conversation_id")):
            raise DesktopSetupError("already_confirmed")  # confirmed as a recipe or a move: not this request's answer
        return setup.id, members, setup.project_id, uuid.UUID(str(members[0]["conversation_id"]))
    if setup.revoked_at is not None or setup.exchanged_at is not None:
        raise DesktopSetupError("code_used")
    if _now() >= setup.expires_at:
        raise DesktopSetupError("code_expired")
    if setup.confirmed_at is not None:
        raise DesktopSetupError("already_confirmed")
    if "solo" not in (setup.capabilities or []):
        raise DesktopSetupError("app_cannot_solo")
    if not runtime_offered_to(runtime, setup.capabilities):  # story 5008: enabled, and — for a runtime that needs it — the app said it can drive it
        raise DesktopSetupError("roles_invalid", "unknown runtime")
    # `not org_locked`: a member promoted between the first look and this one is refused this time (they press again) — never let a caller past without the lock
    if not org_locked or not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    if (project_id is None) == (not project_name):
        raise DesktopSetupError("request_invalid", "exactly one of project_id and project_name")

    if project_id is not None:
        await require_project_access(db, user_id, project_id, org_id, not_found_detail="Project not found")
    else:
        from app.services.org_project_create import check_project_create_allowed, create_project_with_member

        await db.execute(select(Organization.id).where(Organization.id == org_id).with_for_update())  # two codes at once see one name list
        try:
            await check_project_create_allowed(db, org_id)
        except HTTPException as exc:
            raise await _with_existing_project(db, exc, org_id=org_id, user_id=user_id) from None
        name = await _unique_name(db, Project, Project.org_id == org_id, Project.deleted_at.is_(None), base=project_name, limit=100)
        project_id = (await create_project_with_member(
            db, org_id=org_id, name=name, description=None, slug=None, user_id=str(user_id),
        )).id

    try:
        person_member_id = uuid.UUID(str((await resolve_member(auth, org_id, db, project_id)).id))
    except Exception as exc:  # noqa: BLE001 — no member row for the person in this project: say so, don't guess
        raise DesktopSetupError("human_stage_needs_member") from exc

    agents_before = await _active_agent_count(db, org_id) if settings.is_ee_enabled else 0
    if settings.is_ee_enabled:
        from ee.plan_limits import check_agent_add_limit  # type: ignore[import]

        try:
            await check_agent_add_limit(db, org_id)  # an HTTPException(402) here rolls the whole setup back
        except HTTPException as exc:
            raise _with_setup_numbers(exc, needed=1, agents_before=agents_before) from None
    name_conds = (Member.org_id == org_id, Member.type == "agent", Member.is_active.is_(True), Member.deleted_at.is_(None))
    if agent_name is None:
        agent_name = await _unique_name(db, Member, *name_conds, base=SOLO_AGENT_NAMES[runtime], limit=60)
    else:
        free = await _unique_name(db, Member, *name_conds, base=agent_name, limit=60)
        if free != agent_name:  # the person named it: never renamed behind their back — they see the free name and press again
            raise DesktopSetupError("agent_name_taken", "an active agent of this organization already has that name", {"suggested_name": free})
    agent, _no_key = await create_org_level_agent(
        db, org_id=org_id, created_by=user_id, name=agent_name, role="member", agent_role=agent_role, project_ids=[project_id],
        defer_key_issuance=True,
    )
    await TeamMemberRepository(db, org_id).apply_anchor_update(agent, {"runtime_type": RUNTIME_TYPES[runtime]})

    from app.services.approval_delivery import _get_or_create_approval_dm  # the person ↔ agent DM: one get-or-create room

    conv = await _get_or_create_approval_dm(db, org_id=org_id, project_id=project_id, requester_id=person_member_id, approver_id=agent.id)
    await _write_created_line(db, org_id=org_id, conversation_id=conv.id, sender_id=person_member_id, agent_id=agent.id, name=agent_name,
                              runtime=runtime, folder=folder_name)
    members = [{
        "member_id": str(agent.id), "kind": "agent", "runtime": runtime, "solo": True, "name": agent_name,
        "tools": clean_agent_tools(tools, runtime), "conversation_id": str(conv.id),
    }]
    setup.org_id = org_id
    setup.project_id = project_id
    setup.event_definition_key = None
    setup.confirmed_by = user_id
    setup.confirmed_at = _now()
    setup.members = members
    setup.workdir_hint = workdir_hint
    await db.flush()
    from app.services.onboarding_funnel import emit_onboarding_event

    await emit_onboarding_event(
        db, EVENT_CONFIRMED, session_id=setup.id, org_id=org_id, project_id=project_id,
        meta={"flow": "desktop_solo", "human_hand": True, "agents": 1},
    )
    return setup.id, members, project_id, conv.id


async def confirm_solo_setup_new_org(
    db: AsyncSession,
    *,
    code: str,
    user_id: uuid.UUID,
    org_name: str,
    project_name: str,
    runtime: str,
    auth,
    workdir_hint: str | None = None,
    tools: list[str] | None = None,
    agent_name: str | None = None,
    agent_role: str | None = None,
    folder_name: str | None = None,
) -> tuple[uuid.UUID, list[dict], uuid.UUID, uuid.UUID, uuid.UUID]:
    """story 4711 AC4 (PO 03:42Z) — «시작» of the three steps for a person with no organization: the organization (its name is the
    web's — the screen no longer asks for it), the folder's project and the solo setup in **one transaction**. The folder is the
    only thing that makes a project: no empty «first project» beside it. Returns (setup_id, members, org_id, project_id,
    conversation_id); never commits. Same order as `confirm_setup_new_org` (e-mail gate → per-user lock → the code → a replay →
    the code's state → no organization yet → no pending invite → owned-org limit → create → the solo confirmation itself)."""
    from app.models.user import User
    from app.repositories.org_invite import OrgInviteRepository
    from app.services.org_project_create import (
        check_owned_org_limit,
        create_org_with_owner,
        has_active_org,
        lock_first_org_path,
        require_verified_email_for_org,
    )

    await require_verified_email_for_org(db, str(user_id))
    await lock_first_org_path(db, user_id)
    setup = await _setup_by_code(db, code)
    if setup.confirmed_at is not None and setup.confirmed_by == user_id and setup.revoked_at is None:
        members = list(setup.members or [])
        if not (members and members[0].get("solo") and members[0].get("conversation_id")):
            raise DesktopSetupError("already_confirmed")
        return setup.id, members, setup.org_id, setup.project_id, uuid.UUID(str(members[0]["conversation_id"]))
    if setup.revoked_at is not None or setup.exchanged_at is not None:
        raise DesktopSetupError("code_used")
    if _now() >= setup.expires_at:
        raise DesktopSetupError("code_expired")
    if setup.confirmed_at is not None:
        raise DesktopSetupError("already_confirmed")
    if "solo" not in (setup.capabilities or []):
        raise DesktopSetupError("app_cannot_solo")
    if await has_active_org(db, user_id):
        raise DesktopSetupError("has_organization")
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is not None and user.email_verified and user.email:
        if await OrgInviteRepository(db).pending_for_email(user.email, user.id):
            raise DesktopSetupError("pending_invites")
    await check_owned_org_limit(db, str(user_id))

    org = await create_org_with_owner(db, name=org_name, slug=None, user_id=str(user_id), owner_member_id=None)
    setup_id, members, project_id, conversation_id = await confirm_solo_setup(
        db, code=code, user_id=user_id, org_id=org.id, runtime=runtime, project_id=None, project_name=project_name, auth=auth,
        workdir_hint=workdir_hint, tools=tools, agent_name=agent_name, agent_role=agent_role, folder_name=folder_name,
    )
    return setup_id, members, org.id, project_id, conversation_id


async def confirm_setup(
    db: AsyncSession,
    *,
    code: str,
    user_id: uuid.UUID,
    org_id: uuid.UUID,
    project_id: uuid.UUID,
    recipe_id: uuid.UUID,
    roles: list[RoleChoice],
    auth,
    workdir_hint: str | None = None,
    background_tasks=None,
) -> tuple[uuid.UUID, list[dict], uuid.UUID]:
    """Returns (setup_id, members, work_item_id). Writes only through `db` and never commits — the caller commits, or rolls back on any
    error so nothing of a half-made setup stays."""
    from app.models.event_definition import EventDefinition
    from app.repositories.team_member import TeamMemberRepository
    from app.services.member_resolver import resolve_member
    from app.services.org_agent import create_org_level_agent
    from app.services.project_auth import require_project_access
    from app.services.recipe_role_bindings import upsert_role_binding

    setup = await _setup_by_code(db, code)
    if _confirmed_again(setup, user_id, org_id):
        return setup.id, list(setup.members or []), setup.work_item_id
    await _check_confirmable(db, setup, user_id=user_id, org_id=org_id, project_id=project_id)

    definition = (await db.execute(
        select(EventDefinition).where(
            EventDefinition.id == recipe_id,
            (EventDefinition.org_id == org_id) | (EventDefinition.org_id.is_(None)),
        )
    )).scalar_one_or_none()
    if definition is None:
        raise DesktopSetupError("recipe_not_found")

    # the same rows GET /desktop/recipes hands the web (one function — PO 16:03Z)
    rows = setup_role_rows(definition)
    binding = bind_setup_roles(rows, roles, setup.capabilities)
    role_order = binding.order
    human_roles = binding.person_roles  # human rows and either rows chosen as «me»
    choices = dict(binding.agent_runtimes)
    # story #4565: existing agents — checked here (this org · an active agent · a desktop runtime · already in this project);
    # their runtime is their own. Nothing is made for them and the plan's agent count does not move.
    existing = binding.existing_agents
    for role, agent_id in existing.items():
        choices[role] = await _attachable_runtime(db, org_id=org_id, project_id=project_id, agent_id=agent_id, capabilities=setup.capabilities)

    person_member_id: uuid.UUID | None = None
    if human_roles:
        try:
            person_member_id = uuid.UUID(str((await resolve_member(auth, org_id, db, project_id)).id))
        except Exception as exc:  # noqa: BLE001 — no member row in this project for the person: say so, don't guess
            raise DesktopSetupError("human_stage_needs_member") from exc

    # one member per role: the person for a human role, the chosen agent for an existing one, one new agent for every other role
    role_member: dict[str, uuid.UUID] = {}
    needed = len([r for r in role_order if r not in human_roles and r not in existing])
    agents_before = await _active_agent_count(db, org_id) if settings.is_ee_enabled else 0
    for role in role_order:  # the recipe's own order
        if role in human_roles:
            role_member[role] = person_member_id
            continue
        if role in existing:
            role_member[role] = existing[role]
            continue
        if settings.is_ee_enabled:
            from ee.plan_limits import check_agent_add_limit  # type: ignore[import]

            try:
                await check_agent_add_limit(db, org_id)  # an HTTPException(402) here rolls the whole setup back
            except HTTPException as exc:
                raise _with_setup_numbers(exc, needed=needed, agents_before=agents_before) from None
        agent, _no_key = await create_org_level_agent(
            db, org_id=org_id, created_by=user_id, name=f"{role} · {setup.device_name}"[:120], role="member",
            project_ids=[project_id], defer_key_issuance=True,
        )
        await TeamMemberRepository(db, org_id).apply_anchor_update(agent, {"runtime_type": RUNTIME_TYPES[choices[role]]})
        role_member[role] = agent.id

    members: list[dict] = []
    stage_to_role = {s: r["role"] for r in rows for s in r["stages"]}
    for stage in ordered_agent_stages(definition):  # the flow's own order (the first stage is published below)
        role = stage_to_role[stage]
        human = role in human_roles
        members.append({
            "stage": stage, "role": role, "member_id": str(role_member[role]), "kind": "human" if human else "agent",
            "runtime": None if human else choices[role],
            # story #4565: attached, not made by this setup — its old keys are revoked at the exchange; «disconnect» never stops it
            **({"existing": True} if role in existing else {}),
            # story 4653: the CLI names this agent uses (the exchange hands them to the app; none for a person's row)
            **({} if human else {"tools": clean_agent_tools(binding.agent_tools.get(role), choices[role])}),
        })
        await upsert_role_binding(
            db, org_id=org_id, project_id=project_id, definition_key=definition.key, stage=stage, target="agent",
            value_id=role_member[role], actor_id=user_id,
        )

    setup.org_id = org_id
    setup.project_id = project_id
    setup.event_definition_key = definition.key
    setup.confirmed_by = user_id
    setup.confirmed_at = _now()
    setup.members = members
    setup.workdir_hint = workdir_hint
    await db.flush()

    from app.repositories.story import StoryRepository
    from app.services.onboarding_funnel import emit_onboarding_event

    story = await StoryRepository(db, org_id).create(project_id=project_id, title=(definition.name or definition.key)[:500])
    setup.work_item_id = story.id  # the product's link (PO 11:04Z) — the funnel meta below is for analysis only
    await db.flush()
    await emit_onboarding_event(
        db, EVENT_CONFIRMED, session_id=setup.id, org_id=org_id, project_id=project_id,
        meta={
            "flow": "desktop_setup", "human_hand": True, "agents": len({m["member_id"] for m in members if m["kind"] == "agent"}),
            "work_item_id": str(story.id),  # for analysis; the product reads desktop_setups.work_item_id
        },
    )
    # last: its message commit is the confirmation's one commit (see _publish_first_stage)
    await _publish_first_stage(db, org_id=org_id, story_id=story.id, definition=definition, auth=auth, background_tasks=background_tasks)
    return setup.id, members, story.id


async def _publish_first_stage(
    db: AsyncSession, *, org_id: uuid.UUID, story_id: uuid.UUID, definition, auth, background_tasks,
) -> None:
    """PO 08:22Z — the first work item, in the confirmation's transaction: a story (title = the recipe's name, made by the caller) and the recipe's
    first stage published on it by the confirming person, through the same publish core and checks as the board's «Start»
    (`_publish_registry_event_core`, stage_origin «member»). A recipe run is keyed by its work item, so a publish without one
    would cut progress and stage hand-offs; publishing from a second browser call could leave a half setup if the window
    closed in between.

    The publish is the **last** write of the confirmation and its message commit is the confirmation's one commit: a person's
    message cannot join a caller's transaction (`send_message_core(after_commit=…)` is for server-issued messages — a person's
    message runs the `process_event` hook on the committed session), so instead nothing else is written after it. Any failure
    before that commit raises out of here and the caller rolls everything back (agents · bindings · story · the code's state);
    nothing is swallowed, so no SAVEPOINT. The deliveries it registers run on the request's `background_tasks`, after the
    response. A recipe without stages gets its story and no publish (the caller commits)."""
    from fastapi import BackgroundTasks

    from app.routers.events import _publish_registry_event_core

    stages = ((definition.payload_schema or {}).get("properties") or {}).get("stage", {}).get("enum") or []
    if stages:
        await _publish_registry_event_core(
            db, org_id, auth, definition.key,
            {"work_item_type": "story", "work_item_id": str(story_id), "stage": stages[0]},
            # stage_origin left at its default «member»: the confirming person's publish gets the board «Start» checks
            background_tasks if background_tasks is not None else BackgroundTasks(),
        )


@dataclass
class Exchanged:
    setup_id: uuid.UUID
    agents: list[dict]
    workdir_hint: str | None
    recipe_name: str | None
    org_name: str | None
    # story 4470: which org (not only its shown name, which can change and repeat) — the app keeps the agents' default folder
    # per org, so a setup for another org on the same Mac never works in the folder an earlier org's agents used
    org_id: uuid.UUID | None = None
    # story #4529 — the device's own token for the relay (apart from the agent keys), shown once, in this response
    device_token: str | None = None
    # story #4576 — «move» · «recipe»
    setup_kind: str | None = None
    # [SID:4681] (D3 · piece ③) — which project this setup was for: the app keeps it on each agent's profile, so a start on that
    # Mac can use the project's folder (chosen in the new-project dialog) when the agent has not picked one of its own. An added
    # field — an older app ignores it; None for a setup with no project (a move).
    project_id: uuid.UUID | None = None


async def _lock_in_order(db: AsyncSession, *, member_ids: set[uuid.UUID], setup_ids: set[uuid.UUID]) -> dict[uuid.UUID, DesktopSetup]:
    """story #4565 (PO 02:51Z) — the one lock order every path that touches an agent and setups keeps: the agent member rows
    first, by id, then the setup rows, by id (one statement each). Two exchanges attaching the same agent queue at its member
    row and never reach each other's setup row; «disconnect» takes the same order (no exchange ⟷ disconnect deadlock). The
    setup rows come back re-read under the lock.

    story #4771 — THE one order, for every path that closes or deletes a computer's rows (outermost first; a path takes only the steps it needs, never one out of order):
      ① the users row ......... account deletion (FOR UPDATE, routers/account.py) · exchange (FOR SHARE, `exchange_setup`)
      ② the organization row .. an organization delete / the account deletion closing an organization (FOR UPDATE, repositories/organization.py), `_plan_organizations`
         (an organization delete first takes the USERS that point at it — `users.last_org_id` is set NULL by its final DELETE — in id order, so ① comes before ② there too)
      ③ refresh tokens ........ member removal · role change · account deletion (`_revoke_user_refresh_tokens`, routers/org_members.py)
      ④ the seat rows ......... `org_members`: removal (FOR UPDATE) · account deletion (FOR UPDATE, by id) · exchange (FOR SHARE) · an organization delete (UPDATE)
      ⑤ agent member rows ..... this function, by id — the closers, `_disconnect_setup`, the exchange; an organization delete takes all the organization's agents
      ⑥ setup rows ............ this function, by id — likewise; an organization delete takes all the organization's setups BEFORE any key (its final DELETE cascades to them)
      ⑦ agent keys, then device tokens .. `_disconnect_setup`, the closers, migrations 0463 / 0464 (0464 takes the token and key rows it will record, under ⑥)
      ⑧ everything else ....... commands · clock views · permission requests · human anchors · the cascade of an organization delete
    An organization delete used to revoke the keys (⑦) before its cascade reached the setups (⑥): the opposite of every other path, a deadlock pair with a disconnect or an
    account deletion whenever they overlapped (measured on develop: 3 + 1 of 20 randomly started rounds); tests/test_4771_lock_order_realdb.py keeps the pairs."""
    from app.models.member import Member

    if member_ids:
        await db.execute(select(Member.id).where(Member.id.in_(sorted(member_ids))).order_by(Member.id).with_for_update())
    if not setup_ids:
        return {}
    rows = (await db.execute(
        select(DesktopSetup).where(DesktopSetup.id.in_(sorted(setup_ids))).order_by(DesktopSetup.id).with_for_update()
        .execution_options(populate_existing=True)
    )).scalars().all()
    return {r.id: r for r in rows}


def _attached_agents(setup: DesktopSetup) -> set[uuid.UUID]:
    return {uuid.UUID(str(m["member_id"])) for m in (setup.members or []) if m.get("kind") == "agent" and m.get("existing")}


async def _rotate_existing_agent(db: AsyncSession, *, setup: DesktopSetup, member_id: uuid.UUID, others: list[DesktopSetup]) -> str | None:
    """story #4565 — before an attached agent gets this setup's key (its member row and the setups below already locked —
    `_lock_in_order`): every live key of it revoked (connections already open end on their next recheck —
    services/stream_access.py), and it taken out of the other live setups already handed over (that device's relay no longer
    reports or commands it, and that setup's «disconnect» no longer stops it · Qadir ③). A setup still being exchanged is not
    on any computer yet; when it is, its own exchange takes the agent back the same way. Returns its name for the app. Still
    this org's active agent, or `agent_not_found` (deactivated between the confirmation and the exchange)."""
    from app.models.member import Member

    row = (await db.execute(
        select(Member.name, Member.is_active, Member.type).where(Member.id == member_id, Member.org_id == setup.org_id)
    )).first()
    if row is None or row.type != "agent" or not row.is_active:
        raise DesktopSetupError("agent_not_found")
    await db.execute(
        update(ApiKey).where(ApiKey.team_member_id == member_id, ApiKey.revoked_at.is_(None)).values(revoked_at=_now())
    )
    for other in others:
        if other.revoked_at is not None or other.exchanged_at is None:
            continue
        kept = [m for m in (other.members or []) if str(m.get("member_id")) != str(member_id) or m.get("kind") != "agent"]
        if len(kept) != len(other.members or []):
            other.members = kept
    return row.name


async def list_attachable_agents(db: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID, project_id: uuid.UUID) -> list[dict]:
    """story #4565 — the agents the confirming person may attach to a computer for this project (the web's «이미 있는 에이전트»
    group): this org's active agents on a desktop runtime, each with its runtime, whether it already has this project (not
    yet → the page shows it turned off with why — the confirmation refuses it with agent_not_in_project · PO 04:37Z), how many
    live keys it has (any → the page says the move cuts its current connection) and when one was last used. Never a key value.
    The same person as a confirmation: an owner or admin of the org who can open the project."""
    from app.models.member import Member
    from app.services.project_auth import is_org_owner_or_admin, project_accessible_member_ids, require_project_access

    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    await require_project_access(db, user_id, project_id, org_id, not_found_detail="Project not found")
    in_project = await project_accessible_member_ids(db, org_id, project_id)
    runtime_of = {v: k for k, v in RUNTIME_TYPES.items()}
    rows = (await db.execute(
        select(Member.id, Member.name, Member.runtime_type).where(
            Member.org_id == org_id, Member.type == "agent", Member.is_active.is_(True),
            Member.runtime_type.in_(list(runtime_of)),
        ).order_by(Member.name, Member.id)
    )).all()
    agents = list(rows)  # PO 04:37Z: the ones outside the project come too (the page turns them off and says why)
    keys = {
        r.team_member_id: (r.live, r.last_used_at)
        for r in (await db.execute(
            select(ApiKey.team_member_id, func.count().label("live"), func.max(ApiKey.last_used_at).label("last_used_at")).where(
                ApiKey.team_member_id.in_([a.id for a in agents]), ApiKey.revoked_at.is_(None),
                (ApiKey.expires_at.is_(None)) | (ApiKey.expires_at > _now()),
            ).group_by(ApiKey.team_member_id)
        )).all()
    } if agents else {}
    return [
        {
            "id": str(a.id), "name": a.name or "", "runtime": runtime_of[a.runtime_type],
            "live_keys": keys.get(a.id, (0, None))[0], "last_used_at": keys.get(a.id, (0, None))[1],
            "in_project": a.id in in_project,
            "needs_capability": next((r.capability for r in DESKTOP_RUNTIME_REGISTRY if r.member_type == a.runtime_type), None),
        }
        for a in agents
    ]


# story 5123 — a member runtime that is the SERVER's own voice, never an agent a person moves: not listed at all
_NEVER_LISTED_RUNTIME_TYPES = ("system-publisher",)


async def list_move_extra_agents(db: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID, project_id: uuid.UUID) -> dict[str, list[dict]]:
    """story 5123 — the agents the «옮기기» list used to leave out without a word, so the page can show them and say why:
    `blank` = active agents of this organization with NO runtime (made the MCP / API way — the usual agent of a person who started before the desktop app): moved on the
    runtime the person picks for them (`runtime_choices` = the runtimes this server runs on a desktop — the one registry, not a list of the page's own) · `unsupported` = active
    agents on a runtime no desktop app runs (shown turned off with the reason; the server's own publisher is never listed). Same person as `list_attachable_agents` (an owner or
    admin who can open the project); no key value."""
    from app.models.member import Member
    from app.services.project_auth import is_org_owner_or_admin, project_accessible_member_ids, require_project_access

    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    await require_project_access(db, user_id, project_id, org_id, not_found_detail="Project not found")
    in_project = await project_accessible_member_ids(db, org_id, project_id)
    desktop_member_types = list(RUNTIME_TYPES.values())
    rows = (await db.execute(
        select(Member.id, Member.name, Member.runtime_type).where(
            Member.org_id == org_id, Member.type == "agent", Member.is_active.is_(True), Member.deleted_at.is_(None),
            or_(Member.runtime_type.is_(None), Member.runtime_type == "",
                and_(Member.runtime_type.not_in(desktop_member_types), Member.runtime_type.not_in(_NEVER_LISTED_RUNTIME_TYPES))),
        ).order_by(Member.name, Member.id)  # no cap: the organization's agent count is bounded by its plan, and the list above has none either — a cap would hide agents without a word
    )).all()
    blank = [r for r in rows if not (r.runtime_type or "").strip()]
    keys = {
        r.team_member_id: (r.live, r.last_used_at)
        for r in (await db.execute(
            select(ApiKey.team_member_id, func.count().label("live"), func.max(ApiKey.last_used_at).label("last_used_at")).where(
                ApiKey.team_member_id.in_([a.id for a in blank]), ApiKey.revoked_at.is_(None),
                (ApiKey.expires_at.is_(None)) | (ApiKey.expires_at > _now()),
            ).group_by(ApiKey.team_member_id)
        )).all()
    } if blank else {}
    # each choice says which app word it needs (opencode: `rt-opencode`) — the page keeps a runtime the app that opened it cannot drive off the picker, as it does for every other row
    choices = [{"id": r.id, "needs_capability": r.capability} for r in DESKTOP_RUNTIME_REGISTRY if r.enabled]
    return {
        "blank": [
            {"id": str(a.id), "name": a.name or "", "live_keys": keys.get(a.id, (0, None))[0], "last_used_at": keys.get(a.id, (0, None))[1],
             "in_project": a.id in in_project, "runtime_choices": choices}
            for a in blank
        ],
        "unsupported": [{"id": str(a.id), "name": a.name or "", "runtime_type": a.runtime_type} for a in rows if (a.runtime_type or "").strip()],
    }


_DEVICE_ID_RE = re.compile(r"^[0-9a-f]{64}$")  # sha256 hex of the app's machine id


MACHINE_KEY_INFO = b"sprintable/desktop-machine-key/v1"


def _hkdf_sha256(ikm: bytes, *, info: bytes, length: int = 32) -> bytes:
    """RFC 5869 HKDF with SHA-256 and no salt: extract, then expand (32 bytes = one block). Stdlib only."""
    prk = hmac.new(b"\x00" * hashlib.sha256().digest_size, ikm, hashlib.sha256).digest()
    return hmac.new(prk, info + b"\x01", hashlib.sha256).digest()[:length]


def machine_key_for(org_id: uuid.UUID, device_id: str | None) -> str | None:
    """story 4660 — the org-scoped key of a machine: HMAC(server secret, org_id|device_id). None (fail-safe) when the app sent
    no valid device_id or the server has no secret — then nothing is stored and no old line is closed. Never HMAC with an
    empty key."""
    # the secret is the one the channel OAuth state already signs with (bound in dev and prod). Rotating it only changes
    # the machine keys — the old lines then stay open as new ones; no login or stored credential depends on it.
    secret = settings.channel_oauth_state_secret
    if not secret or not device_id or not _DEVICE_ID_RE.match(device_id):
        return None
    key = _hkdf_sha256(secret.encode(), info=MACHINE_KEY_INFO)
    return hmac.new(key, f"{org_id}|{device_id}".encode(), hashlib.sha256).hexdigest()


def _agents_of(setup: DesktopSetup) -> frozenset[uuid.UUID]:
    """Every agent a setup carries — what «the same agents set up again» is measured by (story 4660 · PO 10-15)."""
    return frozenset(uuid.UUID(str(m["member_id"])) for m in (setup.members or []) if m.get("kind") == "agent")


async def _retire_same_machine(
    db: AsyncSession, *, machine_key: str, others: list[DesktopSetup], now: datetime,
    new_agents: frozenset[uuid.UUID] | set[uuid.UUID], before: dict[uuid.UUID, frozenset[uuid.UUID]],
) -> int:
    """story 4660 — a new setup on the same machine (same org, same machine key) replaces an older line only when it is the
    SAME agents set up again: the older line's agents (`before` — as they were before this exchange moved agents out of it) are
    all among the new setup's agents (`new_agents`). A line with no agent left is covered by anything. Another lane's setup on
    the same computer carries other agents and stays open — one computer holds one setup per lane (PO 10-15). Each replaced
    line is closed with the reason and its device tokens are revoked; the agents and their keys stay — the new setup
    exchanges its own keys."""
    from app.models.desktop_relay import DesktopDeviceToken

    old = [
        o for o in others
        if o.machine_key == machine_key and o.revoked_at is None and before[o.id] <= new_agents
    ]
    for o in old:
        o.revoked_at = now
        o.revoked_reason = "replaced_by_new_setup"
    if old:
        from app.services import desktop_clock

        from app.services import desktop_changes

        await desktop_changes.forget(db, [o.id for o in old], lock=False)  # story #4951 — a replaced line keeps no changed-file list either
        from app.services import desktop_files

        await desktop_files.forget(db, [o.id for o in old], lock=False)  # story 4983 — nor a sealed files answer
        from app.services import desktop_direct

        await desktop_direct.forget(db, [o.id for o in old], lock=False)  # story 4993 — nor a sealed answer to an ask for a direct door
        from app.services import desktop_record_handoff

        await desktop_record_handoff.forget(db, [o.id for o in old], lock=False)  # story 4978 — nor a sealed record-key handoff
        await desktop_clock.forget(db, [o.id for o in old], lock=False)  # story #4733 — a replaced line keeps no clock view (its row is already held: `_lock_in_order` in the exchange)
        from app.services.desktop_relay import forget_prompts

        await forget_prompts(db, [o.id for o in old])  # story 4976 — nor the words of an instruction it still holds (queued · delivered · acked)
        await db.execute(
            update(DesktopDeviceToken)
            .where(DesktopDeviceToken.setup_id.in_([o.id for o in old]), DesktopDeviceToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
    return len(old)


async def exchange_setup(db: AsyncSession, *, code: str, verifier: str, device_id: str | None = None) -> Exchanged | None:
    """None = not confirmed yet (pending). Checks the verifier before anything else about the code, so a code seen in an
    address bar tells nothing without it. A wrong verifier does not burn the code (256-bit verifier: nothing to guess, and
    burning would let anyone who saw the address cancel the person's setup)."""
    from app.repositories.api_key import ApiKeyRepository
    from app.services.mcp_toolset import ALL_GROUPS

    setup = await _setup_by_code(db, code, lock=False)
    if not _VERIFIER_RE.match(verifier) or not hmac.compare_digest(
        setup.code_challenge.encode(), pkce_challenge_from_verifier(verifier).encode()
    ):
        raise DesktopSetupError("verifier_mismatch")
    # story #4565 (PO 02:51Z): the locks in the one order — the attached agents' member rows, then this setup and the other
    # live, handed-over setups of the org, by id — and everything below is read again under them
    attached = _attached_agents(setup)
    # story #4771 (follow-up, security lens): the agents this setup MADE are locked here too, before the setup rows — the key insert below takes a key-share lock on the member row
    # (the foreign key of `agent_api_keys.member_id`) AFTER the setup row is held, the reverse of an organization delete (which takes the agent rows, then the setup rows)
    made = set(_made_agent_ids(setup.members))
    # story 4660: always read — the machine key of this exchange may close a line with no attached agent
    other_ids = set((await db.execute(
        select(DesktopSetup.id).where(
            DesktopSetup.org_id == setup.org_id, DesktopSetup.id != setup.id, DesktopSetup.revoked_at.is_(None),
            DesktopSetup.exchanged_at.is_not(None),
        )
    )).scalars().all())
    # security lens 4767 (Kadir ③): the confirming person's user row FIRST, shared — the account deletion takes that row (FOR UPDATE) before the member rows
    # and the setup rows, so an exchange that overlaps an open deletion waits for it and then finds the person gone (`confirming_person_is_gone` below),
    # instead of handing out keys the deletion's closer (which ran before the confirmation) will never see. Taking it after the setup rows would deadlock.
    locked_confirmer = setup.confirmed_by
    if locked_confirmer is not None:
        from app.models.user import User

        await db.execute(select(User.id).where(User.id == locked_confirmer).with_for_update(read=True))
        # story #4769: …then their SEAT in the setup's organization (a member removal holds that row FOR UPDATE first, then the member and setup rows — the same
        # order), so an exchange that overlaps an open removal waits for it and finds the person gone instead of handing out keys the removal's closer cannot see
        if setup.org_id is not None:
            from app.models.project import OrgMember

            await db.execute(
                select(OrgMember.id).where(OrgMember.org_id == setup.org_id, OrgMember.user_id == locked_confirmer).with_for_update(read=True)
            )
    locked = await _lock_in_order(db, member_ids=attached | made, setup_ids={setup.id, *other_ids})
    if setup.id not in locked:
        raise DesktopSetupError("code_not_found")  # story #4771 (codex r1): the row went with its organization (a delete committed) between the read and the lock — not a KeyError (500)
    setup = locked[setup.id]
    others = [locked[i] for i in sorted(other_ids) if i in locked]
    if not _attached_agents(setup) <= attached or not set(_made_agent_ids(setup.members)) <= made:
        return None  # confirmed between the read and the lock: its agents are not locked yet — the app asks again
    if setup.confirmed_by != locked_confirmer:
        return None  # confirmed (or confirmed by someone else) between the read and the lock: that person's row is not held — the app asks again
    if setup.exchanged_at is not None or setup.revoked_at is not None:
        raise DesktopSetupError("code_used")
    if _now() >= setup.expires_at:
        raise DesktopSetupError("code_expired")
    if setup.confirmed_at is None:
        return None
    if await confirming_person_is_gone(db, setup):
        raise DesktopSetupError("code_used")  # story #4767: the person closed their account between confirming and this exchange — no keys, no device token

    api_url, mcp_url = exchange_urls()
    if not mcp_url or not api_url:
        # no configured address to hand over: an agent would run without its tools, or against a wrong server — refuse before
        # any key exists (PO 08:31Z ③ · 09:45Z)
        raise DesktopSetupError("service_unavailable", "the MCP or API address is not configured")

    # story 4660 — what each other line carried BEFORE this exchange moves agents out of it (`_rotate_existing_agent` below
    # empties a line of the agents this setup takes): «the same agents set up again» is judged on these
    agents_before = {o.id: _agents_of(o) for o in others}
    # one key per agent (a role's agent appears once per stage in `members`)
    kind = setup_kind(setup)
    per_agent = group_exchange_agents(setup.members or [], kind)
    agents: list[dict] = []
    for entry in per_agent.values():
        member_id = uuid.UUID(entry["member_id"])
        if entry.get("existing"):
            # story #4565: an existing agent moves to this computer — its new key is made in this same transaction, after every
            # key it already had is revoked (one agent, one place: the old launcher stops). Not at the confirmation: a code that
            # then expires would have stopped the old place with nothing in its stead.
            entry["name"] = await _rotate_existing_agent(db, setup=setup, member_id=member_id, others=others)
        _key, plaintext = await ApiKeyRepository(db).create(
            team_member_id=member_id, scope=list(ALL_GROUPS), expires_at=None, desktop_setup_id=setup.id,
        )
        agents.append({**entry, "api_key": plaintext})
    mkey = machine_key_for(setup.org_id, device_id)
    if mkey:
        await _retire_same_machine(
            db, machine_key=mkey, others=others, now=_now(),
            new_agents=frozenset(uuid.UUID(str(a)) for a in per_agent), before=agents_before,
        )
        setup.machine_key = mkey
    setup.exchanged_at = _now()
    setup.keys_issued = len(agents)
    await db.flush()
    from app.services.onboarding_funnel import emit_onboarding_event

    # no key material in the event: the counts only (the record path refuses a key-shaped string anyway)
    await emit_onboarding_event(
        db, EVENT_EXCHANGED, session_id=setup.id, org_id=setup.org_id, project_id=setup.project_id,
        meta={"flow": "desktop_setup", "keys": len(agents)},
    )
    from app.models.organization import Organization

    # the org the desktop is now joined to (Qadir 4825): the app shows it, so a person notices a setup confirmed by another org
    org_name = (await db.execute(select(Organization.name).where(Organization.id == setup.org_id))).scalar_one_or_none()
    from app.services.desktop_relay import issue_device_token

    device_token = await issue_device_token(db, setup.id)  # story #4529 — same transaction as the keys: all or nothing
    return Exchanged(
        setup_id=setup.id, agents=agents, workdir_hint=setup.workdir_hint, recipe_name=await _recipe_name(db, setup), org_name=org_name,
        org_id=setup.org_id, device_token=device_token, setup_kind=kind, project_id=setup.project_id,
    )


async def _recipe_ref(db: AsyncSession, setup: DesktopSetup) -> dict | None:
    """The setup's recipe as {key, name, org_id} — org_id null for a platform preset. The org's own definition wins over a
    preset with the same key, as in the publish path. The web names a preset by its translation from key + org_id, the same
    way the recipe list does (PO 10:39Z ①: one name in one flow — not the stored name on the progress screen)."""
    from app.models.event_definition import EventDefinition

    if not setup.event_definition_key:
        return None
    row = (await db.execute(
        select(EventDefinition.key, EventDefinition.name, EventDefinition.org_id).where(
            EventDefinition.key == setup.event_definition_key,
            (EventDefinition.org_id == setup.org_id) | (EventDefinition.org_id.is_(None)),
        ).order_by(EventDefinition.org_id.is_(None)).limit(1)
    )).first()
    return {"key": row.key, "name": row.name, "org_id": row.org_id} if row else None


async def _recipe_name(db: AsyncSession, setup: DesktopSetup) -> str | None:
    """The recipe's stored display name (PO 08:22Z — the app's default folder ~/Sprintable/{recipe})."""
    ref = await _recipe_ref(db, setup)
    return ref["name"] if ref else None


@dataclass
class Revoked:
    """What «disconnect» did: the keys it revoked now, and whether the device was already disconnected before this call (another
    admin first — Qadir 4830 · PO 05:48Z ④: the screen must not say «you disconnected it»). revoked_at / revoked_by are the
    setup's own, whoever it was."""
    keys: int
    already: bool
    revoked_at: datetime
    revoked_by: uuid.UUID | None


async def person_names(db: AsyncSession, org_id: uuid.UUID, user_ids: set) -> dict:
    """user id → the person's name in this org, for «connected by» / «disconnected by». A removed member (is_active false —
    Qadir 4830 ③) or a deleted row gives no name, so nobody who left is named as if still here."""
    from app.models.member import Member

    ids = {u for u in user_ids if u is not None}
    if not ids:
        return {}
    return dict((await db.execute(
        select(Member.user_id, Member.name).where(
            Member.org_id == org_id, Member.type == "human", Member.user_id.in_(ids), Member.deleted_at.is_(None),
            Member.is_active.is_(True),
        )
    )).all())


async def revoke_setup(db: AsyncSession, *, setup_id: uuid.UUID, user_id: uuid.UUID, org_id: uuid.UUID) -> Revoked:
    """«Disconnect this device»: every key this setup handed out, and only those — and the agents this setup made stop
    (story #4434 · PO: «disconnect = that device's agents stop»): they become inactive, so they no longer count toward the
    org's agent limit; their record and work stay (not deleted). Only this setup's own agents, in this org."""
    from app.services.project_auth import is_org_owner_or_admin

    found = (await db.execute(
        select(DesktopSetup).where(DesktopSetup.id == setup_id, DesktopSetup.org_id == org_id)
    )).scalar_one_or_none()
    if found is None:
        raise DesktopSetupError("setup_not_found")
    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    return await _disconnect_setup(db, found, org_id=org_id, revoked_by=user_id)


ACCOUNT_DELETED_REASON = "account_deleted"


async def confirming_person_is_gone(db: AsyncSession, setup: DesktopSetup) -> bool:
    """story #4767/#4769: the account of the person who confirmed this setup is closed or deleted, OR they were removed from the setup's organization.
    No confirmer recorded and no `users` row for it are not «gone»; a recorded confirmer with NO `org_members` row for (organization, person) is (PO 4769,
    fail-closed — the same reading as the relay's device authentication)."""
    from app.models.project import OrgMember
    from app.models.user import User

    if setup.confirmed_by is None:
        return False
    row = (await db.execute(select(User.is_active, User.deleted_at).where(User.id == setup.confirmed_by))).first()
    if row is not None and (row.is_active is False or row.deleted_at is not None):
        return True
    if setup.org_id is None:
        return False
    seat = (await db.execute(
        select(OrgMember.deleted_at).where(OrgMember.org_id == setup.org_id, OrgMember.user_id == setup.confirmed_by)
    )).first()
    return seat is None or seat.deleted_at is not None


MEMBER_REMOVED_REASON = "member_removed"


async def close_setups_of_deleted_account(db: AsyncSession, *, user_id: uuid.UUID) -> int:
    """story #4767 — the computers a person confirmed stay in an organization that outlives their account (another owner stays): the
    row, its device token and its keys kept working — a device token reaches the relay without looking at who confirmed it. The account
    deletion closes each open one of them exactly as a disconnect does (`_disconnect_setup`: keys, device token, open commands, open
    stream, clock view, the agents the setup made), without asking whether the person may still manage the organization — they are
    leaving. `revoked_reason` says why. The organizations that closed with the account took their setups with them (cascade).
    story 4977 B2: the person's sealed records (their history, kept for them alone) go with the account — the rows and their tombstones — in every organization that outlives it.
    Returns how many setups were closed."""
    closed = await _close_open_setups(db, user_id=user_id, org_id=None, revoked_by=user_id, reason=ACCOUNT_DELETED_REASON)
    await _delete_records_of_person(db, user_id=user_id, org_id=None)
    return closed


async def close_setups_of_removed_member(db: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID, removed_by: uuid.UUID) -> int:
    """story #4769 — the same for a person REMOVED from one organization while their account lives on: the computers they confirmed IN THAT
    ORGANIZATION close like a disconnect (`revoked_by` = whoever removed them, `revoked_reason` = member_removed). Their computers in other
    organizations are not touched, nor are agents a setup only attached. story 4977 B2: their sealed records IN THAT ORGANIZATION go too (nobody could read or delete them any more).
    Returns how many setups were closed."""
    closed = await _close_open_setups(db, user_id=user_id, org_id=org_id, revoked_by=removed_by, reason=MEMBER_REMOVED_REASON)
    await _delete_records_of_person(db, user_id=user_id, org_id=org_id)
    return closed


async def _delete_records_of_person(db: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID | None) -> None:
    """story 4977 B2: the sealed records a person kept (`session_records.owner_id`) — a person who leaves leaves no sealed rows behind that nobody can read or delete."""
    from sqlalchemy import delete

    from app.models.session_record import SessionRecord

    cond = [SessionRecord.owner_id == user_id]
    if org_id is not None:
        cond.append(SessionRecord.org_id == org_id)
    await db.execute(delete(SessionRecord).where(*cond))


def _made_agent_ids(members) -> list[uuid.UUID]:
    """The agents a setup MADE (its `members` line has no `existing` mark). A malformed legacy id is skipped, never raised — a removal or deletion must not
    fail whole over one bad line (migrations 0463 / 0464 guard the same cast in SQL; codex 4769 r3)."""
    ids: list[uuid.UUID] = []
    for m in members or []:
        if not isinstance(m, dict) or m.get("kind") != "agent" or not m.get("member_id") or m.get("existing"):
            continue
        try:
            ids.append(uuid.UUID(str(m["member_id"])))
        except ValueError:
            continue
    return ids


async def _close_open_setups(
    db: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID | None, revoked_by: uuid.UUID, reason: str,
) -> int:
    where = [DesktopSetup.confirmed_by == user_id, DesktopSetup.revoked_at.is_(None)]
    if org_id is not None:
        where.append(DesktopSetup.org_id == org_id)
    rows = list((await db.execute(
        select(DesktopSetup.id, DesktopSetup.members).where(*where).order_by(DesktopSetup.id)
    )).all())
    if not rows:
        return 0
    # codex 4767 r2: ONE lock for all of them, in the service's one order (every agent member row any of them made, by id, then the setup rows, by id) — locking
    # setup by setup would hold an earlier setup row while waiting for a later setup's agent row, the order an exchange takes the other way round (deadlock)
    made = {mid for _, members in rows for mid in _made_agent_ids(members)}
    locked = await _lock_in_order(db, member_ids=made, setup_ids={sid for sid, _ in rows})
    closed = 0
    for setup_id in sorted(locked):
        found = locked[setup_id]
        if found.org_id is None:
            continue
        done = await _disconnect_setup(db, found, org_id=found.org_id, revoked_by=revoked_by, reason=reason, locked=locked)
        closed += 0 if done.already else 1
    return closed


async def _disconnect_setup(
    db: AsyncSession, found: DesktopSetup, *, org_id: uuid.UUID, revoked_by: uuid.UUID, reason: str | None = None,
    locked: dict[uuid.UUID, DesktopSetup] | None = None,
) -> Revoked:
    """The disconnect itself (the authority check is the caller's): `revoke_setup` for a person's «disconnect», `close_setups_of_deleted_account`
    for an account that is going away."""
    from sqlalchemy import func

    from app.models.member import Member

    user_id = revoked_by
    # story #4565 (PO 02:51Z): the one lock order — the member rows this disconnect may stop, then the setup row
    made = set(_made_agent_ids(found.members))
    # `locked`: the caller already took every row it will touch in that one order (the account deletion closes several setups)
    rows = locked if locked is not None else await _lock_in_order(db, member_ids=made, setup_ids={found.id})
    setup = rows.get(found.id)
    if setup is None:
        raise DesktopSetupError("setup_not_found")  # story #4771: the row went with its organization (a delete committed) between the read and the lock — «not found», not a KeyError (500)
    now = _now()
    revoked = (await db.execute(
        update(ApiKey).where(ApiKey.desktop_setup_id == setup.id, ApiKey.revoked_at.is_(None))
        .values(revoked_at=now).returning(ApiKey.id)
    )).scalars().all()
    from app.services import desktop_relay

    await desktop_relay.revoke_device_tokens(db, setup.id, now=now)  # story #4529 — the device's relay token goes with its keys
    # story #4554 ④ (PO 11:45Z): nothing waits for a disconnected device — its open commands end as rejected `device_disconnected`,
    # and its open stream is told after the commit so it ends with `access_revoked` now, not at its next 30-second check
    await desktop_relay.reject_open_commands(db, setup_ids=[setup.id], result_code=desktop_relay.DISCONNECTED_CODE)
    desktop_relay.schedule_disconnected_after_commit(db, setup.id)
    from app.services import desktop_clock

    from app.services import desktop_changes

    await desktop_changes.forget(db, [setup.id], lock=False)  # story #4951 — no changed-file list outlives the computer's connection (the row is held: `_lock_in_order` above)
    from app.services import desktop_files

    await desktop_files.forget(db, [setup.id], lock=False)  # story 4983 — nor a sealed files answer (the same row lock)
    from app.services import desktop_direct

    await desktop_direct.forget(db, [setup.id], lock=False)  # story 4993 — nor a sealed answer to an ask for a direct door (the same row lock)
    from app.services import desktop_record_handoff

    await desktop_record_handoff.forget(db, [setup.id], lock=False)  # story 4978 — nor a sealed record-key handoff (the same row lock)
    await desktop_clock.forget(db, [setup.id], lock=False)  # story #4733 — a clock view (draft first lines) does not outlive the computer's connection (the row is held: `_lock_in_order` above)
    await desktop_relay.forget_prompts(db, [setup.id])  # story 4976 — nor the words of an instruction: the open ones ended just above, this also covers an acked one
    # story #4565: only the agents this setup made — an existing agent attached here keeps running elsewhere once moved on
    # (its keys from this setup are revoked above; the agent itself is not stopped)
    agent_ids = set(_made_agent_ids(setup.members))
    if agent_ids:
        await db.execute(
            update(Member).where(Member.id.in_(agent_ids), Member.org_id == org_id, Member.type == "agent")
            .values(is_active=False, updated_at=func.now())
        )
    already = setup.revoked_at is not None
    if not already:
        setup.revoked_at = now
        setup.revoked_by = user_id
        if reason is not None:
            setup.revoked_reason = reason
    await db.flush()
    return Revoked(keys=len(revoked), already=already, revoked_at=setup.revoked_at, revoked_by=setup.revoked_by)


def setup_state(setup: DesktopSetup, now: datetime | None = None) -> str:
    """What the web list shows for a confirmed setup: disconnected · handed_over · waiting_for_app (confirmed, the app has not
    picked the keys up yet) · not_handed_over (the code ran out first — its agents have no key; «disconnect» clears it)."""
    if setup.revoked_at is not None:
        return "disconnected"
    if setup.exchanged_at is not None:
        return "handed_over"
    return "waiting_for_app" if (now or _now()) < setup.expires_at else "not_handed_over"


async def list_setups(db: AsyncSession, *, user_id: uuid.UUID, org_id: uuid.UUID) -> list[dict]:
    """The org's confirmed setups, newest first, with how many of each one's keys are still active (org owner/admin)."""
    from app.services.project_auth import is_org_owner_or_admin

    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    # story 4660 — a line the same machine's new setup replaced is the same computer, not another one: it is left out here.
    # A line a person disconnected (reason null) stays, as before.
    rows = (await db.execute(
        select(DesktopSetup).where(
            DesktopSetup.org_id == org_id, DesktopSetup.confirmed_at.isnot(None),
            DesktopSetup.revoked_reason.is_distinct_from("replaced_by_new_setup"),
        ).order_by(DesktopSetup.confirmed_at.desc()).limit(200)
    )).scalars().all()
    return await setup_items(db, rows, org_id=org_id)


async def setup_items(db: AsyncSession, rows: list[DesktopSetup], *, org_id: uuid.UUID) -> list[dict]:
    """The web list's item of each setup row, in the rows' order (story 4424/4660 — shared by the setup list and story 4734's computer list)."""
    from sqlalchemy import func

    # story 4660 — newest heard-from time per setup (over its tokens; a setup never heard from has none)
    from app.models.desktop_relay import DesktopDeviceToken

    heard = dict((await db.execute(
        select(DesktopDeviceToken.setup_id, func.max(DesktopDeviceToken.last_used_at)).where(
            DesktopDeviceToken.setup_id.in_([r.id for r in rows]),
        ).group_by(DesktopDeviceToken.setup_id)
    )).all()) if rows else {}
    active = dict((await db.execute(
        select(ApiKey.desktop_setup_id, func.count()).where(
            ApiKey.desktop_setup_id.in_([r.id for r in rows]), ApiKey.revoked_at.is_(None),
        ).group_by(ApiKey.desktop_setup_id)
    )).all()) if rows else {}
    # story #4424 (Yuna's /desktop list) — «connected by {name}» · «disconnected by {name}»: the person's name in this org
    names = await person_names(db, org_id, {r.confirmed_by for r in rows} | {r.revoked_by for r in rows})
    now = _now()
    return [{
        "setup_id": r.id, "device_name": r.device_name, "state": setup_state(r, now), "project_id": r.project_id,
        "recipe_key": r.event_definition_key, "confirmed_by": r.confirmed_by, "confirmed_at": r.confirmed_at,
        "confirmed_by_name": names.get(r.confirmed_by), "revoked_by_name": names.get(r.revoked_by),
        "exchanged_at": r.exchanged_at, "revoked_at": r.revoked_at, "keys_issued": r.keys_issued,
        "last_used_at": heard.get(r.id), "revoked_reason": r.revoked_reason,
        "active_keys": active.get(r.id, 0),
        "members": [{k: m.get(k) for k in ("stage", "role", "member_id", "kind", "runtime", "name")} for m in (r.members or [])],
        "setup_kind": setup_kind(r),  # story #4576
    } for r in rows]


def _counted_row():
    """PO 12:21Z — what the setup reads believe: rows the server wrote itself (its names can no longer be sent from outside)
    and client rows the server proved for this setup (0424). Others are kept for analysis but never counted."""
    from sqlalchemy import or_

    from app.models.onboarding_event import OnboardingEvent
    from app.services.onboarding_funnel import BE_EMIT_EVENTS

    return or_(OnboardingEvent.event.in_(BE_EMIT_EVENTS), OnboardingEvent.desktop_setup_verified.is_(True))


async def setup_hands(db: AsyncSession, *, setup_id: uuid.UUID, user_id: uuid.UUID, org_id: uuid.UUID) -> dict:
    """story #4426 ② — one line for one setup: how many times a person had to act, minutes from the code to the first result
    the person saw, how many docs they opened. None where the step has not happened yet (never a guessed number)."""
    from sqlalchemy import func

    from app.models.onboarding_event import OnboardingEvent
    from app.services.project_auth import is_org_owner_or_admin

    setup = (await db.execute(
        select(DesktopSetup).where(DesktopSetup.id == setup_id, DesktopSetup.org_id == org_id)
    )).scalar_one_or_none()
    if setup is None:
        raise DesktopSetupError("setup_not_found")
    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    rows = (await db.execute(
        select(OnboardingEvent.event, OnboardingEvent.meta, OnboardingEvent.server_ts)
        .where(OnboardingEvent.session_id == setup_id, _counted_row()).order_by(OnboardingEvent.server_ts)
    )).all()
    from app.services.onboarding_funnel import HUMAN_HAND_EVENTS

    # a row marked human_hand is a hand; a name that is a person's act by definition (a sign-in) is one hand per setup — the
    # shell keeps «sent» in memory only, so after an app restart the same sign-in can arrive again (Pedro 13:51Z)
    hands = sum(1 for e, meta, _t in rows if e not in HUMAN_HAND_EVENTS and (meta or {}).get("human_hand") is True)
    hands += len({e for e, _m, _t in rows if e in HUMAN_HAND_EVENTS})
    started = next((t for e, _m, t in rows if e == EVENT_CODE_ISSUED), None)
    first_result = next((t for e, _m, t in rows if e == EVENT_FIRST_RESULT), None)
    minutes = round((first_result - started).total_seconds() / 60, 1) if started and first_result else None
    return {
        "setup_id": setup_id, "human_hands": hands, "minutes_to_first_result": minutes,
        "docs_opened": sum(1 for e, _m, _t in rows if e == EVENT_DOC_OPENED),
    }


def _agents_ended(setup: DesktopSetup, rows) -> list[dict]:
    """story #4433 (Min 11:55Z) — per agent of this setup whose session ended early: when it last ended (with the runtime and
    exit code of that report) and when the person last restarted it (None if never). Proven rows only (the caller's rows);
    a member id that is not one of this setup's agents is ignored; runtime outside claude · codex and a non-integer exit code
    are None (the web never shows free text). The setup's own agent order."""
    order: list[str] = []
    for m in setup.members or []:
        mid = str(m.get("member_id") or "")
        if m.get("kind") == "agent" and mid and mid not in order:
            order.append(mid)
    ended: dict[str, tuple[dict, datetime]] = {}
    restarted: dict[str, datetime] = {}
    for e, meta, at in rows:  # oldest first — the last write wins
        mid = str((meta or {}).get("member_id") or "")
        if mid not in order:
            continue
        if e == EVENT_AGENT_ENDED_EARLY:
            ended[mid] = (meta or {}, at)
        elif e == EVENT_AGENT_RESTARTED:
            restarted[mid] = at
    out = []
    for mid in order:
        if mid not in ended:
            continue
        meta, at = ended[mid]
        code = meta.get("exit_code")
        out.append({
            "member_id": mid, "at": at,
            "runtime": meta.get("runtime") if meta.get("runtime") in BLOCKED_RUNTIMES else None,
            "exit_code": code if isinstance(code, int) and not isinstance(code, bool) and code in _EXIT_CODE_RANGE else None,
            "restarted_at": restarted.get(mid),
        })
    return out


async def is_setup_agent(db: AsyncSession, setup_id: uuid.UUID, member_id: object) -> bool:
    """story #4658 — the member is one of this setup's own agents: listed in its members AND belonging to the setup's organization.
    Another organization's agent, or an agent of this organization that is not in the setup, is not — refused at the entrance."""
    from app.models.member import Member

    setup = (await db.execute(select(DesktopSetup).where(DesktopSetup.id == setup_id))).scalar_one_or_none()
    if setup is None:
        return False
    listed = any(m.get("kind") == "agent" and str(m.get("member_id") or "") == str(member_id) for m in (setup.members or []))
    if not listed:
        return False
    # the member itself must belong to the setup's own organization (a foreign id listed by mistake is still refused)
    own = (await db.execute(select(Member.id).where(
        Member.id == uuid.UUID(str(member_id)), Member.org_id == setup.org_id, Member.type == "agent",
    ))).scalar_one_or_none()
    return own is not None


def _agents_sign_in(setup: DesktopSetup, rows) -> list[dict]:
    """story #4658 (PO 17072 (a)) — per agent of this setup that asks for a sign-in now: its last ask (the runtime when it is claude
    or codex, else None). A later «signed in» for that agent clears it. Only this setup's agents; the order is the setup's."""
    order: list[str] = []
    for m in setup.members or []:
        mid = str(m.get("member_id") or "")
        if m.get("kind") == "agent" and mid and mid not in order:
            order.append(mid)
    asking: dict[str, tuple[dict, datetime]] = {}
    for e, meta, at in rows:  # oldest first — the last write wins
        mid = str((meta or {}).get("member_id") or "")
        if mid not in order:
            continue
        if e == EVENT_AGENT_NEEDS_SIGN_IN:
            asking[mid] = (meta or {}, at)
        elif e == EVENT_AGENT_SIGN_IN_CLEARED:
            asking.pop(mid, None)
    out = []
    for mid in order:
        if mid not in asking:
            continue
        meta, at = asking[mid]
        out.append({"member_id": mid, "at": at, "runtime": meta.get("runtime") if meta.get("runtime") in BLOCKED_RUNTIMES else None})
    return out


def _agents_start_failed(setup: DesktopSetup, rows) -> list[dict]:
    """story #4452 (선생님 check A · PO 04:35Z) — per agent of this setup that the shell could not start: its last such report
    (reason · the daemon's code · runtime · a session cap · the agent it waited on), unless the agent connected its tools or was
    restarted after it. Proven rows only; a member id that is not one of this setup's agents is ignored, and every value is read
    back through the same closed sets (None otherwise — the web never shows free text). The setup's own agent order."""
    order: list[str] = []
    for m in setup.members or []:
        mid = str(m.get("member_id") or "")
        if m.get("kind") == "agent" and mid and mid not in order:
            order.append(mid)
    failed: dict[str, tuple[dict, datetime]] = {}
    cleared: dict[str, datetime] = {}
    for e, meta, at in rows:  # oldest first — the last write wins
        mid = str((meta or {}).get("member_id") or "")
        if mid not in order:
            continue
        if e == EVENT_AGENT_START_FAILED:
            failed[mid] = (meta or {}, at)
        elif e in (EVENT_TOOLS_CONNECTED, EVENT_AGENT_RESTARTED):
            cleared[mid] = at
    out = []
    for mid in order:
        if mid not in failed:
            continue
        meta, at = failed[mid]
        if mid in cleared and cleared[mid] >= at:
            continue  # it started after all (tools connected · restarted)
        limit = meta.get("limit")
        first = str(meta.get("first_member_id") or "")
        out.append({
            "member_id": mid, "at": at,
            "reason": meta.get("reason") if meta.get("reason") in START_FAILED_REASONS else None,
            "code": meta.get("code") if meta.get("code") in START_FAILED_CODES else None,
            "runtime": meta.get("runtime") if meta.get("runtime") in BLOCKED_RUNTIMES else None,
            "limit": limit if isinstance(limit, int) and not isinstance(limit, bool) and 0 < limit < 1000 else None,
            "first_member_id": first if first in order and first != mid else None,
        })
    return out


async def setup_status(db: AsyncSession, *, setup_id: uuid.UUID, user_id: uuid.UUID, org_id: uuid.UUID) -> dict:
    """PO 08:31Z — one read for the web's progress line, the folder-fallback notice and failure ⑥: the setup's state and the
    signals read from its events (session_id = the setup id). A signal that has not happened is None, never guessed."""
    from app.models.onboarding_event import OnboardingEvent
    from app.services.project_auth import is_org_owner_or_admin

    setup = (await db.execute(
        select(DesktopSetup).where(DesktopSetup.id == setup_id, DesktopSetup.org_id == org_id)
    )).scalar_one_or_none()
    if setup is None:
        raise DesktopSetupError("setup_not_found")
    if not await is_org_owner_or_admin(db, user_id, org_id):
        raise DesktopSetupError("not_org_admin")
    rows = (await db.execute(
        select(OnboardingEvent.event, OnboardingEvent.meta, OnboardingEvent.server_ts)
        .where(OnboardingEvent.session_id == setup_id, _counted_row()).order_by(OnboardingEvent.server_ts)
    )).all()

    def first(name: str):
        return next(((meta or {}, at) for e, meta, at in rows if e == name), None)

    def last(name: str):
        return next(((meta or {}, at) for e, meta, at in reversed(rows) if e == name), None)

    tools: dict[str, datetime] = {}
    for e, meta, at in rows:
        if e == EVENT_TOOLS_CONNECTED and (meta or {}).get("member_id"):
            tools.setdefault(str(meta["member_id"]), at)
    blocked = last(EVENT_BLOCKED)
    fallback = last(EVENT_WORKDIR_FALLBACK)
    handed = first(EVENT_FIRST_TASK_HANDED)
    result = first(EVENT_FIRST_RESULT)
    reason = (blocked[0].get("reason") if blocked else None)
    screen_input = first(EVENT_FIRST_SCREEN_INPUT)
    recipe = await _recipe_ref(db, setup)
    agents_ended = _agents_ended(setup, rows)
    agents_start_failed = _agents_start_failed(setup, rows)
    agents_sign_in = _agents_sign_in(setup, rows)
    return {
        "setup_id": setup.id, "device_name": setup.device_name, "state": setup_state(setup),  # only a confirmed setup belongs to an org (an unconfirmed one is «not found»)
        "recipe_name": recipe["name"] if recipe else None,
        "recipe": recipe,
        "work_item_id": str(setup.work_item_id) if setup.work_item_id else None,
        "members": [{k: m.get(k) for k in ("stage", "role", "member_id", "kind", "runtime", "name")} for m in (setup.members or [])],
        # story #4576: «move» (no recipe · device and keys only) or «recipe»
        "setup_kind": setup_kind(setup),
        # story 4711: a solo setup's person ↔ agent room — the progress screen's way into the first conversation (none otherwise)
        "conversation_id": next((m["conversation_id"] for m in (setup.members or []) if m.get("solo") and m.get("conversation_id")), None),
        "signals": {
            "tools_connected": [{"member_id": k, "at": v} for k, v in tools.items()],
            "first_task_handed_at": handed[1] if handed else None,
            "first_result_at": result[1] if result else None,
            # story 4468 (Qadir 4880 second line): which agent showed the first result — the web used to guess the flow's first
            # agent. Only one of this setup's agents (the mark is written for those only; anything else reads as unknown).
            "first_result_member_id": _first_result_member(setup, result),
            "workdir_fallback_at": fallback[1] if fallback else None,
            "first_screen_human_input_at": screen_input[1] if screen_input else None,
            "agents_ended": agents_ended,
            "agents_start_failed": agents_start_failed,
            "agents_sign_in": agents_sign_in,
            "blocked": {
                "at": blocked[1],
                "reason": reason if reason in BLOCKED_REASONS else None,
                "runtime": blocked[0].get("runtime") if blocked[0].get("runtime") in BLOCKED_RUNTIMES else None,
                "when": blocked[0].get("when") if blocked[0].get("when") in BLOCKED_WHEN else None,
            } if blocked else None,
        },
    }


def _first_result_member(setup, result) -> str | None:
    if not result:
        return None
    mid = str((result[0] or {}).get("member_id") or "")
    agents = {str(m.get("member_id")) for m in (setup.members or []) if m.get("kind") == "agent" and m.get("member_id")}
    return mid if mid in agents else None


async def _mark_once(s: AsyncSession, *, setup_id: uuid.UUID, member_id: uuid.UUID, event: str) -> None:
    """One `event` row per setup · member (an advisory lock keeps two concurrent first writes to one row)."""
    from sqlalchemy import func

    from app.models.onboarding_event import OnboardingEvent
    from app.services.onboarding_funnel import record_onboarding_event

    await s.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"{event}:{setup_id}:{member_id}"))))
    seen = (await s.execute(
        select(OnboardingEvent.id).where(
            OnboardingEvent.session_id == setup_id, OnboardingEvent.event == event,
            OnboardingEvent.meta["member_id"].astext == str(member_id),
        ).limit(1)
    )).first()
    if seen is None:
        await record_onboarding_event(
            s, event=event, session_id=setup_id, agent_id=member_id,
            meta={"flow": "desktop_setup", "member_id": str(member_id)},
        )


async def mark_tools_connected(api_key_id) -> None:
    """`desktop_tools_connected` (session_id = the setup · meta.member_id) the first time a key handed out by a desktop setup
    fetches the MCP manifest. Once per setup · member. Own short session; any failure is logged, never raised — the manifest
    answer must not depend on this."""
    import logging

    from app.core.database import async_session_factory

    try:
        key_id = uuid.UUID(str(api_key_id))
    except (TypeError, ValueError):
        return
    try:
        async with async_session_factory() as s:
            row = (await s.execute(
                select(ApiKey.desktop_setup_id, ApiKey.team_member_id).where(ApiKey.id == key_id)
            )).first()
            if row is None or row[0] is None:
                return
            await _mark_once(s, setup_id=row[0], member_id=row[1], event=EVENT_TOOLS_CONNECTED)
            await s.commit()
    except Exception:  # noqa: BLE001 — a measurement; the manifest answer goes on
        logging.getLogger(__name__).error("desktop_tools_connected mark failed api_key_id=%s", key_id, exc_info=True)


async def _setups_for_story(db: AsyncSession, story_uuid: uuid.UUID) -> list:
    """The setups whose first work item is this story (one indexed read, alembic 0423)."""
    return (await db.execute(
        select(DesktopSetup.id, DesktopSetup.members).where(DesktopSetup.work_item_id == story_uuid)
    )).all()


async def mark_first_result(story_id, member_id, *, db: AsyncSession | None = None) -> None:
    """`desktop_first_result_seen` (PO 08:44Z · 11:04Z · 11:48Z): the first time one of a setup's **agents** shows a result on
    that setup's first work item — a comment, a stage publish, or a status change to in-review/done (the status one is called
    from `emit_story_status_changed`, the single path every status change passes). Once per setup · member.

    Called after every such write in the product, so it must be cheap for everyone else: the lookup (one indexed read, 0423)
    goes through the caller's session when there is one; a session of its own is opened only when this write really is a
    setup agent's — and even then `_mark_once` keeps it to one row. A failure is logged, never raised."""
    import logging

    from app.core.database import async_session_factory

    if story_id is None or member_id is None:
        return
    try:
        story_uuid = uuid.UUID(str(story_id))
    except ValueError:
        return
    try:
        if db is not None:
            # Qadir 4826 (PO 12:08Z): some callers emit before their commit (a gate resolution · advance_story_to_done), so
            # this read runs inside their open transaction. In a savepoint: if it fails (a statement timeout…) only the
            # savepoint is rolled back and the caller's write still commits — a measurement never blocks the real write.
            async with db.begin_nested():
                setups = await _setups_for_story(db, story_uuid)
        else:
            async with async_session_factory() as s:
                setups = await _setups_for_story(s, story_uuid)
        mine = [
            setup_id for setup_id, members in setups
            if str(member_id) in {m["member_id"] for m in (members or []) if m.get("kind") == "agent"}
        ]
        if not mine:
            return
        async with async_session_factory() as s:
            for setup_id in mine:
                await _mark_once(s, setup_id=setup_id, member_id=uuid.UUID(str(member_id)), event=EVENT_FIRST_RESULT)
            await s.commit()
    except Exception:  # noqa: BLE001 — a measurement; the write it follows is already done
        logging.getLogger(__name__).error("desktop_first_result_seen mark failed story_id=%s", story_id, exc_info=True)


def exchange_urls() -> tuple[str | None, str | None]:
    """The addresses the desktop app writes into its agents' config (not secrets): the API and the hosted MCP. None when the
    deployment did not set one — never the local fallback `resolve_backend_direct_url` gives other callers (Qadir 4825: an
    agent would quietly run against localhost)."""
    import os

    from app.services.agent_onboarding_config import resolve_backend_direct_url, resolve_mcp_public_url

    api = resolve_backend_direct_url() if os.environ.get("FASTAPI_URL", "").strip() else None
    return api, resolve_mcp_public_url()
