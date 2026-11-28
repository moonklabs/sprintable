"""story 5055 ③ — retiring agents that were switched off long ago: the live surface goes, the name stays.

An agent «delete» only sets `members.is_active = false` — its keys, project access, profiles, devices, watches and state stay (dev QA organisation: 1261 inactive agents piled up). A hard delete is not
possible: 128 tables point at a member id WITHOUT a foreign key (a story's assignee, a message's sender, audit and activity rows …), so the records would read «unknown member» (the problem migration 0414 fixed
for departed people). So a retired agent is a NAME SHELL — the `members` row stays with `deleted_at` filled (the retired mark), `avatar_url` · `handle` · `runtime_type` · `default_project_id` emptied — and its
LIVE SURFACE is deleted in the same transaction. The member row count does not drop; the keys · access · profile · device · watch · state rows do, and the handle is free again.

What goes and what stays is a closed decision list (`AGENT_TABLE_POLICY`): every table that points at an agent by `agent_id` · `agent_member_id` · `team_member_id`, or by a foreign key to `members`, has a decision
(a guard test fails when one is added without it; every statement is run on the real schema in a test). The other 100+ `*_member_id` · `created_by` · `sender_id` columns are RECORDS by rule — kept.

Who is retired (all must hold): `type = 'agent'` · `is_active = false` · not retired yet · switched off at least N days ago (`updated_at`, which a re-activation renews) · NO live key (a key that is neither revoked nor
expired: the agent is still reachable — a person revokes it first). The road is a person's (owner / admin session), asks `dry_run` first by default, and works `limit` agents at a time.

Table names and where-clauses are module constants (never request data); the only parameters are the organisation id and the agent ids (bound).
"""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

# the decision for every table that points at an agent (develop after 6096: 33 tables) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
#   strip : the agent's live surface — keys · access · profiles · devices · watches · state — deleted with the retirement
#   keep  : a record of what happened / was asked, or the copy that resolves an old id — stays
#   other : not an agent's own surface (`members` itself; a PERSON's keys)
_STRIP_COLUMNS: dict[str, tuple[str, ...]] = {
    "agent_api_keys": ("member_id", "team_member_id"),   # only ever the revoked / expired ones (a live key stops the retirement)
    "project_access": ("member_id",),
    "agent_project_profiles": ("member_id",),
    "agent_run_profiles": ("member_id",),
    "agent_allowed_hosts": ("member_id",),
    "remote_devices": ("member_id",),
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
    "memo_reads messaging_bridge_users"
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


# a key row is deleted only when it is DEAD (revoked, or past its expiry) — a belt on top of the candidate check and the re-check under the lock
_DEAD_KEY = "(revoked_at IS NOT NULL OR (expires_at IS NOT NULL AND expires_at <= now()))"


def steps() -> tuple[Step, ...]:
    """every delete the retirement runs, in order: settings and state first, the keys LAST (the one lock order the repo uses: agent member rows → setup rows → keys → tokens — story 4771)"""
    ordered = [t for t in _STRIP_COLUMNS if t != "agent_api_keys"] + ["agent_api_keys"]
    def where(t: str) -> str:
        w = " OR ".join(f"{c} = ANY(CAST(:ids AS uuid[]))" for c in _STRIP_COLUMNS[t])
        return f"({w}) AND {_DEAD_KEY}" if t == "agent_api_keys" else w

    return tuple(Step(t, where(t)) for t in ordered)


# who qualifies (the organisation's own agents only): a switched-off agent, not retired yet, quiet for N days, with no live key
_CANDIDATES = """
    FROM members m
    WHERE m.org_id = :o AND m.type = 'agent' AND m.is_active = false AND m.deleted_at IS NULL
      AND m.updated_at < now() - make_interval(days => :d)
      AND NOT EXISTS (
        SELECT 1 FROM agent_api_keys k
        WHERE (k.member_id = m.id OR k.team_member_id = m.id)
          AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
      )
"""


# Postgres says «lock not available» (lock_timeout) or «deadlock detected»: the retirement did not happen, nothing changed
LOCK_SQLSTATES = frozenset({"55P03", "40P01"})


def is_lock_conflict(exc: BaseException) -> bool:
    """True when a database error is a lock timeout / a deadlock (the SQLSTATE sits on the driver's own exception: `orig.sqlstate` or `orig.pgcode`)"""
    orig = getattr(exc, "orig", exc)
    return (getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)) in LOCK_SQLSTATES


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
        live = {r[0] for r in (await session.execute(text(
            """SELECT m.id FROM members m WHERE m.id = ANY(CAST(:ids AS uuid[])) AND EXISTS (
                 SELECT 1 FROM agent_api_keys k WHERE (k.member_id = m.id OR k.team_member_id = m.id)
                   AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()))"""), {"ids": [str(i) for i in ids]})).all()}
        ids = [i for i in ids if i not in live]
    rows: dict[str, int] = {}
    if ids:
        arg = {"ids": [str(i) for i in ids]}
        for s in steps():
            if dry_run:
                n = int((await session.execute(text(f'SELECT count(*) FROM "{s.table}" WHERE {s.where}'), arg)).scalar_one())  # noqa: S608
            else:
                res = await session.execute(text(f'DELETE FROM "{s.table}" WHERE {s.where}'), arg)  # noqa: S608
                rc = getattr(res, "rowcount", 0)
                n = rc if isinstance(rc, int) else 0
            if n:
                rows[s.table] = n
        if not dry_run:
            # the name shell: `deleted_at` is the retired mark; what only a live agent shows (avatar · handle · runtime · working project) is emptied; name · type · organisation · owner stay
            await session.execute(
                text("UPDATE members SET deleted_at = now(), avatar_url = NULL, handle = NULL, runtime_type = NULL, default_project_id = NULL WHERE id = ANY(CAST(:ids AS uuid[]))"), arg,
            )
    return {"dry_run": dry_run, "agents": len(ids), "rows": rows, "remaining": max(total - len(ids), 0)}
