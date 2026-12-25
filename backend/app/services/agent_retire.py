"""story 5055 ③ — retiring agents that were switched off long ago: the live surface goes, the name stays.

An agent «delete» only sets `members.is_active = false` — its keys, project access, profiles, devices, watches and state stay (dev QA organisation: 1261 inactive agents piled up). A hard delete is not
possible: 128 tables point at a member id WITHOUT a foreign key (a story's assignee, a message's sender, audit and activity rows …), so the records would read «unknown member» (the problem migration 0414 fixed
for departed people). So a retired agent is a NAME SHELL — the `members` row stays with `deleted_at` filled (the retired mark), `avatar_url` · `handle` · `runtime_type` · `default_project_id` emptied — and its
LIVE SURFACE is deleted in the same transaction. The member row count does not drop; the keys · access · profile · device · watch · state rows do, and the handle is free again.

What goes and what stays is a closed decision list (`AGENT_TABLE_POLICY`): every table that points at an agent by `agent_id` · `agent_member_id` · `team_member_id`, or by a foreign key to `members`, has a decision
(a guard test fails when one is added without it; every statement is run on the real schema in a test). The other 100+ `*_member_id` · `created_by` · `sender_id` columns are RECORDS by rule — kept.

Who is retired (all must hold): `type = 'agent'` · `is_active = false` · not retired yet · off for MORE than N days · no key created within the last N days. «Off since»: `updated_at` is the LAST CHANGE time of the member row,
not strictly «when it was switched off» — switching off writes it, and so does a re-activation or any later edit; a later change only moves the window forward (an agent is reached LATER, never earlier — the safe direction).
The keys of a switched-off agent stay live on purpose (story 4739: an agent switched off comes back with the SAME key when it is turned on again; until then its key is refused with `agent_inactive`), so a live key is NOT what
stops the retirement — it is the N-day window that is the «time to come back»; a key made inside it stops the retirement (someone is working on this agent; a switched-off agent's key is refused before it is used, so «used» is not a separate signal). The retirement deletes ALL the agent's keys in the same
transaction (after it no live key of the agent is left; a retired agent cannot be turned on again, 409), and `agent_api_keys` goes last. The road is a person's (owner / admin session), asks `dry_run` first by default, and works `limit` agents at a time.

Table names and where-clauses are module constants (never request data); the only parameters are the organisation id and the agent ids (bound).
"""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

# the decision for every table that points at an agent (develop after 6096: 33 tables · + wp_exchange_ids and wp_sessions of story 5153 = 35 · + gateway_secret_op_requests of story 5236 = 36) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
#   strip : the agent's live surface — keys · access · profiles · devices · watches · state — deleted with the retirement
#   keep  : a record of what happened / was asked, or the copy that resolves an old id — stays
#   other : not an agent's own surface (`members` itself; a PERSON's keys)
_STRIP_COLUMNS: dict[str, tuple[str, ...]] = {
    "agent_api_keys": ("member_id", "team_member_id"),   # ALL of its keys, live ones too (a retired agent cannot be turned on again, so a live key would be a useless one left behind)
    "project_access": ("member_id",),
    "agent_project_profiles": ("member_id",),
    "agent_run_profiles": ("member_id",),
    "agent_allowed_hosts": ("member_id",),
    "remote_devices": ("member_id",),
    "wp_exchange_ids": ("member_id",),   # story 5153: a 20-second record of a pipe offered to a phone key's person — live state, never a record to keep (a person's phone key is not an agent's, so this deletes nothing today)
    "wp_sessions": ("member_id",),   # story 5153 10c-1: the session an exchange made for a person's phone key — live state (30 minutes), never a record to keep (a person's phone key is not an agent's, so this deletes nothing today)
    "agent_watches": ("agent_member_id",),
    "agent_event_cursors": ("agent_id",),
    "agent_gateway_sessions": ("agent_id",),
    "agent_endpoints": ("team_member_id",),
    "agent_message_allowlist": ("agent_member_id", "allowed_id"),   # the retired agent as the owner of a list, or as an allowed sender in another's
    "agent_personas": ("agent_id",),
    "agent_routing_rules": ("agent_id",),
    "agent_deployments": ("agent_id",),
    "hitl_gate_config": ("agent_id",),
    "recipe_role_bindings": ("agent_member_id",),
    # PO 11-28 Q3: the agent's memory and conversation state — a retired agent does not run again
    "agent_sessions": ("agent_id",),
    "agent_session_memories": ("agent_id",),
    "agent_long_term_memories": ("agent_id",),
    # PO 11-28 Q4: the desktop side's state (read cursors · refusals) — `desktop_sessions` is kept, see _KEEP
    "desktop_changes_reads": ("agent_member_id",),
    "desktop_capability_rejections": ("agent_member_id",),
}
_KEEP = (
    # what the agent did / cost, what it was audited on, and what it asked a person
    "agent_runs agent_run_tool_calls agent_audit_logs onboarding_events agent_hitl_requests agent_permission_requests "
    # an old id → this member: without it a record's name would break
    "member_identity_aliases "
    # PO 11-28 Q4's exception: the device's session rows carry `permission_widened_from / to / at` — WHEN a permission was widened is a record, not live state
    "desktop_sessions "
    # reads and a bridge mapping that name a member but belong to what a person did
    "memo_reads messaging_bridge_users "
    # story 5236: what a connected computer asked for (make · end an agent's key), the exact arguments, the owner phone's yes and its one spend — an AUDIT record of a secret operation, no secret in it (it holds no key). A retired agent is a name shell, so
    # the row keeps its name; an open request of a switched-off agent cannot be spent anyway (`agent_in_scope` answers «no such agent» for an inactive agent) and it ends in 60 s by itself
    "gateway_secret_op_requests"
)
_OTHER = "members human_api_keys"

AGENT_TABLE_POLICY: dict[str, str] = {
    **{t: "strip" for t in _STRIP_COLUMNS},
    **{t: "keep" for t in _KEEP.split()},
    **{t: "other" for t in _OTHER.split()},
}
assert len(AGENT_TABLE_POLICY) == len(_STRIP_COLUMNS) + len(_KEEP.split()) + len(_OTHER.split()), "a table is classified twice"

DEFAULT_OLDER_THAN_DAYS = 14
DEFAULT_LIMIT = 200
MAX_LIMIT = 500


@dataclass(frozen=True)
class Step:
    table: str
    where: str


def steps() -> tuple[Step, ...]:
    """every delete the retirement runs, in order: settings and state first, the keys LAST (the one lock order the repo uses: agent member rows → setup rows → keys → tokens — story 4771)"""
    ordered = [t for t in _STRIP_COLUMNS if t != "agent_api_keys"] + ["agent_api_keys"]
    def where(t: str) -> str:
        return " OR ".join(f"{c} = ANY(CAST(:ids AS uuid[]))" for c in _STRIP_COLUMNS[t])

    return tuple(Step(t, where(t)) for t in ordered)


# a key of the agent MADE inside the window (:d days) — someone is still working on this agent, so it is not retired yet. «Used» is not asked: a switched-off agent's key is refused (401 agent_inactive) before `last_used_at`
# is touched, so while the agent is off no key of it is used; a use before the switch-off is older than the window by the first test above (`updated_at`), and a re-activation renews `updated_at`
_RECENT_KEY = """EXISTS (
        SELECT 1 FROM agent_api_keys k
        WHERE (k.member_id = m.id OR k.team_member_id = m.id)
          AND k.created_at >= now() - make_interval(days => :d)
      )"""
# who qualifies (the organisation's own agents only): a switched-off agent, not retired yet, last changed more than N days ago (`updated_at` — see the module note), no key made inside those N days
_CANDIDATES = f"""
    FROM members m
    WHERE m.org_id = :o AND m.type = 'agent' AND m.is_active = false AND m.deleted_at IS NULL
      AND m.updated_at < now() - make_interval(days => :d)
      AND NOT {_RECENT_KEY}
"""


# Postgres says «lock not available» (lock_timeout) or «deadlock detected»: the retirement did not happen, nothing changed
LOCK_SQLSTATES = frozenset({"55P03", "40P01"})


def is_lock_conflict(exc: BaseException) -> bool:
    """True when a database error is a lock timeout / a deadlock (the SQLSTATE sits on the driver's own exception: `orig.sqlstate` or `orig.pgcode`)"""
    orig = getattr(exc, "orig", exc)
    return (getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)) in LOCK_SQLSTATES


# the switched-off agents of the organisation, told by why each is or is not reached — the same window and the same key test as `_CANDIDATES`. Switching an agent off (DELETE /team-members/{id} · PATCH is_active=false)
# writes `is_active = false` and `updated_at = now()` and leaves its keys live (story 4739), so: `too_recent` = changed inside the window; `recent_key` = older, but a key made inside it; the rest is what the retirement
# reaches, and `reached_with_live_key` of those still hold a live key (before this rule a live key stopped the retirement: `reached − reached_with_live_key` is what the old rule reached)
_BREAKDOWN = f"""
    SELECT count(*) AS inactive,
           count(*) FILTER (WHERE m.updated_at >= now() - make_interval(days => :d)) AS too_recent,
           count(*) FILTER (WHERE m.updated_at < now() - make_interval(days => :d) AND {_RECENT_KEY}) AS recent_key,
           count(*) FILTER (WHERE m.updated_at < now() - make_interval(days => :d) AND NOT {_RECENT_KEY} AND EXISTS (
             SELECT 1 FROM agent_api_keys k WHERE (k.member_id = m.id OR k.team_member_id = m.id)
               AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()))) AS reached_with_live_key
    FROM members m
    WHERE m.org_id = :o AND m.type = 'agent' AND m.is_active = false AND m.deleted_at IS NULL
"""


async def inactive_breakdown(session: AsyncSession, params: dict) -> dict:
    """counts of the organisation's switched-off, not-yet-retired agents: `total` = `too_recent` + `recent_key` + reached; `reached_with_live_key` = of the reached, those still holding a live key"""
    r = (await session.execute(text(_BREAKDOWN), {"o": params["o"], "d": params["d"]})).one()
    return {
        "total": int(r.inactive), "too_recent": int(r.too_recent), "recent_key": int(r.recent_key),
        "reached": int(r.inactive) - int(r.too_recent) - int(r.recent_key), "reached_with_live_key": int(r.reached_with_live_key),
    }


async def _apply(session: AsyncSession, ids: list, dry_run: bool) -> dict[str, int]:
    """the retirement itself for the agents `ids` (already chosen and, for a real run, locked): every delete of `steps()` in its order — keys last — and the name shell. A dry run only counts the rows.
    The ONE place both roads (the batch by age `retire_inactive`, a person's single agent `retire_one`) take what goes and what stays from."""
    rows: dict[str, int] = {}
    if not ids:
        return rows
    arg = {"ids": [str(i) for i in ids]}
    for st in steps():
        if dry_run:
            n = int((await session.execute(text(f'SELECT count(*) FROM "{st.table}" WHERE {st.where}'), arg)).scalar_one())  # noqa: S608
        else:
            res = await session.execute(text(f'DELETE FROM "{st.table}" WHERE {st.where}'), arg)  # noqa: S608
            rc = getattr(res, "rowcount", 0)
            n = rc if isinstance(rc, int) else 0
        if n:
            rows[st.table] = n
    if not dry_run:
        # the name shell: `deleted_at` is the retired mark; what only a live agent shows (avatar · handle · runtime · working project) is emptied; name · type · organisation · owner
        await session.execute(
            text("UPDATE members SET deleted_at = now(), avatar_url = NULL, handle = NULL, runtime_type = NULL, default_project_id = NULL WHERE id = ANY(CAST(:ids AS uuid[]))"), arg
        )
    return rows


async def retire_inactive(
    session: AsyncSession, org_id: uuid.UUID, *, older_than_days: int = DEFAULT_OLDER_THAN_DAYS, limit: int = DEFAULT_LIMIT, dry_run: bool = True,
) -> dict:
    """the plan or the retirement of up to `limit` agents of the organisation; the caller commits (a dry run changes nothing). Returns
    `{dry_run, agents, rows: {table: n}, remaining}` — `remaining` = qualifying agents NOT in this batch."""
    params = {"o": org_id, "d": older_than_days}
    if not dry_run:
        # a lock held by someone else for long is not waited for: five seconds, then the whole transaction is refused (the road answers «busy — press again»); it is atomic and safe to repeat
        await session.execute(text("SET LOCAL lock_timeout = '5s'"))
    total = int((await session.execute(text(f"SELECT count(*) {_CANDIDATES}"), params)).scalar_one())  # noqa: S608 — constants only
    # the batch: a real run locks the agent member rows FIRST (id order — the repo's lock order); a dry run only reads
    # SKIP LOCKED: a member row another transaction holds is left for the next batch instead of waited for (no lock wait → no deadlock with a writer that holds a child row and wants the member)
    lock = "" if dry_run else " FOR UPDATE OF m SKIP LOCKED"
    ids = [r[0] for r in (await session.execute(text(f"SELECT m.id {_CANDIDATES} ORDER BY m.id LIMIT :n{lock}"), {**params, "n": limit})).all()]  # noqa: S608
    if ids and not dry_run:
        # a key is created under a key-share lock on the member row, so it either committed before our lock (seen here) or waits for this transaction: look again, now that the rows are held
        busy = {r[0] for r in (await session.execute(text(
            f"SELECT m.id FROM members m WHERE m.id = ANY(CAST(:ids AS uuid[])) AND {_RECENT_KEY}"), {"ids": [str(i) for i in ids], "d": older_than_days})).all()}
        ids = [i for i in ids if i not in busy]
    rows = await _apply(session, ids, dry_run)
    return {"dry_run": dry_run, "agents": len(ids), "rows": rows, "remaining": max(total - len(ids), 0), "inactive": await inactive_breakdown(session, params)}


# story 5122 — a person retires ONE agent they switched off, now (no N-day window: the person decided). Same rows, same name shell, same lock order as the batch (`_apply`).
# The open stories the agent is still assigned to are COUNTED (the confirm dialog says «N open stories — hand them to someone else after»): they are records, never changed.
_OPEN_STORIES = """
    SELECT count(DISTINCT s.id) FROM stories s
    WHERE s.org_id = :o AND s.deleted_at IS NULL AND s.status <> 'done'
      AND (s.assignee_id = :a OR EXISTS (SELECT 1 FROM story_assignees sa WHERE sa.story_id = s.id AND sa.member_id = :a))
"""
REFUSED_NOT_FOUND = "not_found"            # no such agent in this organisation
REFUSED_STILL_ACTIVE = "still_active"      # it is switched ON: switch it off first (the person's own order: «deactivate, then delete»)
REFUSED_ALREADY_RETIRED = "already_retired"


async def retire_one(session: AsyncSession, org_id: uuid.UUID, agent_id: uuid.UUID, *, dry_run: bool = False) -> dict:
    """the plan or the retirement of ONE agent of the organisation; the caller commits (a dry run changes nothing). `refused` says why nothing was done (`not_found` · `still_active` ·
    `already_retired`), else None. Returns `{dry_run, refused, agents, rows, open_stories}`."""
    if not dry_run:
        # a lock held by someone else for long is not waited for: five seconds, then the whole transaction is refused (the road answers «busy — press again»); it is atomic and safe to repeat
        await session.execute(text("SET LOCAL lock_timeout = '5s'"))
    lock = "" if dry_run else " FOR UPDATE OF m"
    row = (await session.execute(
        text(f"SELECT m.is_active, m.deleted_at IS NOT NULL FROM members m WHERE m.id = :a AND m.org_id = :o AND m.type = 'agent'{lock}"), {"a": agent_id, "o": org_id}  # noqa: S608 — constants only
    )).one_or_none()
    refused = None
    if row is None:
        refused = REFUSED_NOT_FOUND
    elif row[1]:
        refused = REFUSED_ALREADY_RETIRED
    elif row[0]:
        refused = REFUSED_STILL_ACTIVE
    if refused:
        return {"dry_run": dry_run, "refused": refused, "agents": 0, "rows": {}, "open_stories": 0}
    open_stories = int((await session.execute(text(_OPEN_STORIES), {"o": org_id, "a": agent_id})).scalar_one())
    rows = await _apply(session, [agent_id], dry_run)
    return {"dry_run": dry_run, "refused": None, "agents": 1, "rows": rows, "open_stories": open_stories}
