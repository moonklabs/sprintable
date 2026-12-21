"""story 5055 — what deleting a PROJECT removes, in ONE place: the plan (what the card counts) and the purge (what is deleted) are the SAME statements.

Why this exists. A project row is deleted for real, but most of what hung on it has no foreign key (68 of the 82 tables that carry a `project_id` column), so stories, tasks, documents,
settings … stayed behind as invisible orphans while the approval card said they «go away» (11-28 measurement; story 5041 B3). The rule here:

    deleting a project = what deleting each thing in it ONE BY ONE removes (a story's labels · dependencies · tasks …) + the project-scoped settings, in the same transaction.

`PROJECT_TABLE_POLICY` classifies EVERY table that has a `project_id` column (a guard test fails when a table is added without a decision, or a decision names a table that is gone):

    purge   deleted with the project (the thing means nothing without it)
    keep    stays — a record (activity · audit · analytics · ledger · sessions · run history · lineage) or a copy that lets the kept records be read; its `project_id` then names a
            project that is gone, which no list shows (the project's access rows go with it)
    detach  the foreign key already sets `project_id` to NULL (rooms and events outlive their project — story 5032)
    fk      a foreign key CASCADE already deletes it

Children that carry NO `project_id` and NO foreign key but point at a parent that is purged (a task → its story, a memo's replies, a retro's items, the gates · judgments · insights about a story …) are `VIA_PARENT` steps: they run FIRST, while the
parent rows still exist. Children that DO have a foreign key (39 tables) go with their parent by themselves (CASCADE) — nothing here is ordered against them.

Table names and WHERE clauses below are module constants (never request data); the only parameter is the project id — passed as TEXT: a few of these tables keep `project_id` in a text column (the driver refuses a UUID there), and Postgres reads the text as the uuid for the uuid ones.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

# ── the decision for every table with a `project_id` column (develop 88479bb98: 82 tables) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
_PURGE = (
    # work items and writing
    "stories story_activities story_comments sprints goals meetings memos retro_sessions standup_feedback standup_entries "
    # documents and what sits beside them (a public link must die with its document)
    "docs doc_comments doc_revisions doc_share_tokens doc_slug_aliases "
    "visual_artifacts artifact_comments "
    # what an agent held in this project, and its approval policy / pending requests (decisions stay in hitl_gate_audit)
    "agent_sessions agent_session_memories agent_long_term_memories agent_personas agent_deployments agent_routing_rules agent_hitl_policies agent_hitl_requests hitl_gate_config "
    # workflow definitions, the run records that hang on them (PO 11-28 Q4), and the waiting sends
    "workflow_contracts workflow_delivery_outbox workflow_line_definition_versions workflow_line_definitions workflow_role_assignments workflow_rules workflow_versions "
    "workflow_execution_logs workflow_line_step_runs workflow_step_approvals workflow_step_run_events "
    # settings · connections · schedules scoped to this project (an organisation-wide row has no project_id and is not touched)
    "messaging_bridge_channels messaging_bridge_reply_dispatches policy_documents project_ai_settings project_settings recipe_repeat_schedules recipe_role_bindings chain_circuit_breaker webhook_configs org_domain_label "
    # short-lived codes · requests · locks, a device's registration
    "auth_native_bootstrap_codes device_proof_challenges desktop_file_reads file_locks device_installations"
)
_KEEP = (
    # activity · audit · analytics records (PO keep)
    "activity_events activity_logs agent_audit_logs analytics_events chat_command_audit_logs hitl_gate_audit onboarding_events "
    # ledger and sessions (PO keep)
    "reward_ledger refresh_tokens "
    # a copy that resolves an old person id — without it the kept records cannot be read
    "member_identity_aliases team_members_legacy "
    # PO 11-28: what the agents did and cost (Q1) · where a material came from (Q3) · three tables no code reads (Q2 — «usage 0 · cleaned up elsewhere»)
    "agent_runs material_lineage mcp_connection_requests workflow_change_events org_integrations "
    # story 5216 (S2): who was bound where, and the invitation that bound them — no foreign key on purpose; the project's deletion ENDS its bindings (`ProjectRepository.delete`), the rows stay as the record
    # story 5216 (S3b): the notice of a new device carries the scope project the same way (no foreign key; the notice is the record that the owner was told)
    "gateway_bindings gateway_invitations gateway_binding_notices"
)
_DETACH = "conversations events"
_FK = (
    "agent_project_profiles agent_watches asset_folders assets desktop_setups embeddings hypotheses loop_runs project_access project_api_keys standup_entry_projects unattached_story_snapshots"
)

PROJECT_TABLE_POLICY: dict[str, str] = {
    **{t: "purge" for t in _PURGE.split()},
    **{t: "keep" for t in _KEEP.split()},
    **{t: "detach" for t in _DETACH.split()},
    **{t: "fk" for t in _FK.split()},
}
assert len(PROJECT_TABLE_POLICY) == len(_PURGE.split()) + len(_KEEP.split()) + len(_DETACH.split()) + len(_FK.split()), "a table is classified twice"


@dataclass(frozen=True)
class Step:
    table: str
    where: str       # a SQL condition over `:p` (the project id)
    label: str = ""  # what the plan calls it when it differs from the table


# parents of the hidden children (all of them are purged tables, so the parent rows still exist when these run)
_STORIES = "(SELECT id FROM stories WHERE project_id = :p)"
_SPRINTS = "(SELECT id FROM sprints WHERE project_id = :p)"
_GOALS = "(SELECT id FROM goals WHERE project_id = :p)"
_MEMOS = "(SELECT id FROM memos WHERE project_id = :p)"
_RETROS = "(SELECT id FROM retro_sessions WHERE project_id = :p)"
_RULES = "(SELECT id FROM workflow_rules WHERE project_id = :p)"
_LINES = "(SELECT id FROM workflow_line_definitions WHERE project_id = :p)"
_CONTRACTS = "(SELECT id FROM workflow_contracts WHERE project_id = :p)"
_INSTANCES = f"(SELECT id FROM workflow_instances WHERE contract_id IN {_CONTRACTS})"
_EXECUTIONS = f"(SELECT id FROM workflow_executions WHERE rule_id IN {_RULES})"
_RETRO_ITEMS = f"(SELECT id FROM retro_items WHERE session_id IN {_RETROS})"
# a label / a dependency names its item by (item_type, id): epic = goal · sprint · story — exactly what deleting one story / sprint removes (routers/stories.py · sprints.py)
_ITEM = f"(item_type = 'story' AND item_id IN {_STORIES}) OR (item_type = 'sprint' AND item_id IN {_SPRINTS}) OR (item_type = 'epic' AND item_id IN {_GOALS})"
_DEP = (
    f"(item_type = 'story' AND (from_id IN {_STORIES} OR to_id IN {_STORIES})) OR (item_type = 'sprint' AND (from_id IN {_SPRINTS} OR to_id IN {_SPRINTS}))"
    f" OR (item_type = 'epic' AND (from_id IN {_GOALS} OR to_id IN {_GOALS}))"
)

_DOCS = "(SELECT id FROM docs WHERE project_id = :p)"
_TASKS = f"(SELECT id FROM tasks WHERE story_id IN {_STORIES})"
# approvals · judgments · insights name their work item by (type, id) with no foreign key. They are what lists show («gates of …», «judgments about …»): once the story is really gone such a row would read as an
# ORGANISATION-level one and appear for everybody — story 4688 pinned «what a deleted project held shows nowhere». So they go with the work items they are about (the decision trail stays in hitl_gate_audit · activity).
_GATE = (
    f"(work_item_type = 'story' AND work_item_id IN {_STORIES}) OR (work_item_type = 'task' AND work_item_id IN {_TASKS}) OR (work_item_type = 'doc' AND work_item_id IN {_DOCS})"
    f" OR (work_item_type = 'sprint' AND work_item_id IN {_SPRINTS}) OR (work_item_type = 'epic' AND work_item_id IN {_GOALS})"
)
# a judgment about items of several projects stays (it is only partly about this one): only one whose every item is a story of this project goes
_JUDGMENT = f"scope = 'items' AND cardinality(work_item_ids) > 0 AND work_item_ids <@ ARRAY(SELECT id FROM stories WHERE project_id = :p)"

VIA_PARENT: tuple[Step, ...] = (
    Step("gate", _GATE),
    Step("judgments", _JUDGMENT),
    Step("insight_snapshots", f"work_item_id IN {_STORIES}"),
    Step("item_label", _ITEM),
    Step("item_dependency", _DEP),
    Step("tasks", f"story_id IN {_STORIES}"),
    Step("gate_github_check_event", f"story_id IN {_STORIES}"),
    Step("workflow_timers", f"story_id IN {_STORIES} OR execution_id IN {_EXECUTIONS}"),
    Step("memo_assignees", f"memo_id IN {_MEMOS}"),
    Step("memo_mentions", f"memo_id IN {_MEMOS}"),
    Step("memo_reads", f"memo_id IN {_MEMOS}"),
    Step("memo_replies", f"memo_id IN {_MEMOS}"),
    Step("retro_votes", f"item_id IN {_RETRO_ITEMS}"),
    Step("retro_items", f"session_id IN {_RETROS}"),
    Step("retro_actions", f"session_id IN {_RETROS}"),
    Step("workflow_events", f"instance_id IN {_INSTANCES}"),
    Step("workflow_instances", f"contract_id IN {_CONTRACTS}"),
    Step("workflow_executions", f"rule_id IN {_RULES}"),
    Step("workflow_line_steps", f"line_definition_id IN {_LINES}"),
)

# a stand-up entry can be written for several projects (standup_entry_projects): one that is also filed under ANOTHER project stays
_SPECIAL_WHERE = {
    "standup_entries": "project_id = :p AND NOT EXISTS (SELECT 1 FROM standup_entry_projects sep WHERE sep.entry_id = standup_entries.id AND sep.project_id <> :p)",
}


def purge_tables() -> list[str]:
    return sorted(t for t, d in PROJECT_TABLE_POLICY.items() if d == "purge")


def steps() -> tuple[Step, ...]:
    """every statement the purge runs, in order: the hidden children first (their parents still exist), then each purged table"""
    direct = tuple(Step(t, _SPECIAL_WHERE.get(t, "project_id = :p")) for t in purge_tables())
    return VIA_PARENT + direct


async def plan(session: AsyncSession, project_id: uuid.UUID) -> dict[str, int]:
    """how many rows each step would delete, per table (zero counts left out) — the SAME statements `purge` runs, as counts"""
    counts: dict[str, int] = {}
    for s in steps():
        n = (await session.execute(text(f'SELECT count(*) FROM "{s.table}" WHERE {s.where}'), {"p": str(project_id)})).scalar_one()  # noqa: S608 — constants only
        if n:
            counts[s.table] = counts.get(s.table, 0) + int(n)
    return counts


async def purge(session: AsyncSession, project_id: uuid.UUID) -> dict[str, int]:
    """delete everything the plan counts, in the caller's transaction (it commits or rolls back with the project row); returns what each table lost"""
    lost: dict[str, int] = {}
    for s in steps():
        res = await session.execute(text(f'DELETE FROM "{s.table}" WHERE {s.where}'), {"p": str(project_id)})  # noqa: S608 — constants only
        rc = getattr(res, "rowcount", 0)
        if isinstance(rc, int) and rc > 0:
            lost[s.table] = lost.get(s.table, 0) + rc
    return lost


async def kept_conversations(session: AsyncSession, project_id: uuid.UUID) -> int:
    """the rooms that stay (their project becomes none) — the number the card says stays"""
    return int((await session.execute(text("SELECT count(*) FROM conversations WHERE project_id = :p"), {"p": str(project_id)})).scalar_one())
