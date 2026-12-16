"""story 5154 — which columns of a carried table POINT at another row, and at which tables.

Two users of this list: the exporter, which lets a reference leave only when it lands on a row of the SAME organization (a row of one organization that names a member or a
project of another must never carry that other id out), and the importer's audit (piece 2), which checks that every reference of a bundle lands on something the bundle holds.

Two kinds of reference: the DECLARED foreign keys (read from the models), and the person / project columns that have no foreign key but are references all the same
(`_member_id`, `created_by`, `actor_id` …). A uuid column no rule covers is not guessed at: `unchecked_soft_columns()` lists them, and every report shows that list.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

import app.models  # noqa: F401
from app.core.database import Base
from app.services.org_transfer.registry import EXCLUDE, TABLES

#: soft columns that point at a PERSON — a member row or a user row (a column of this name is either one)
PERSON_COLUMNS = frozenset({
    "created_by", "updated_by", "actor_id", "assignee_id", "author_id", "agent_id", "resolved_by", "resolver_id", "designated_approver_id", "requested_for",
    "responded_by", "cancel_requested_by", "declared_by", "external_publish_paused_by", "remote_control_enabled_by", "sender_id",
})
_MEMBER_RE = re.compile(r"(^|_)member_id$")


#: soft columns that name ONE carried table (the column name alone does not say which): (table, column) → the table it points into
SOFT_TARGETS: dict[tuple[str, str], tuple[str, ...]] = {
    **{k: ("stories",) for k in (
        ("channel_post_drafts", "work_item_id"), ("hitl_gate_audit", "work_item_id"), ("insight_snapshots", "work_item_id"),
        ("material_lineage", "work_item_id"), ("site_post_drafts", "work_item_id"), ("channel_post_comments", "linked_story_id"), ("recipe_repeat_schedules", "last_story_id"),
        ("site_posts", "source_story_id"), ("visual_artifacts", "story_id"),
    )},
    ("ads_boost_run_cycles", "run_id"): ("ads_boost_runs",),
    ("agent_deployments", "persona_id"): ("agent_personas",),
    ("agent_routing_rules", "persona_id"): ("agent_personas",),
    ("agent_hitl_requests", "deployment_id"): ("agent_deployments",),
    ("agent_routing_rules", "deployment_id"): ("agent_deployments",),
    ("artifact_nodes", "parent_id"): ("artifact_nodes",),
    ("channel_post_comment_replies", "comment_id"): ("channel_post_comments",),
    ("channel_post_comment_replies", "command_id"): ("publication_commands",),
    ("channel_post_comments", "publication_id"): ("channel_publications",),
    ("channel_post_comments", "parent_comment_id"): ("channel_post_comments",),
    ("channel_post_images", "draft_id"): ("channel_post_drafts",),
    ("channel_post_videos", "draft_id"): ("channel_post_drafts",),
    ("channel_post_images", "version_id"): ("channel_post_versions",),
    ("channel_post_videos", "version_id"): ("channel_post_versions",),
    ("channel_publications", "version_id"): ("channel_post_versions",),
    ("chat_command_audit_logs", "message_id"): ("conversation_messages",),
    ("judgments", "source_message_id"): ("conversation_messages",),
    ("gate", "sealed_doc_id"): ("docs",),
    ("material_lineage", "source_evidence_id"): ("evidence",),
    ("visual_artifacts", "epic_id"): ("goals",),
    ("workflow_line_definition_versions", "line_definition_id"): ("workflow_line_definitions",),
    ("workflow_line_step_runs", "line_definition_id"): ("workflow_line_definitions",),
    ("workflow_line_definition_versions", "review_gate_id"): ("gate",),
    ("workflow_line_step_runs", "h1_gate_id"): ("gate",),
    ("workflow_step_approvals", "step_run_id"): ("workflow_line_step_runs",),
    ("workflow_step_run_events", "step_run_id"): ("workflow_line_step_runs",),
    ("workflow_execution_logs", "target_agent_id"): ("members",),
    ("agent_message_allowlist", "allowed_id"): ("members",),
    ("workflow_execution_logs", "rule_id"): ("agent_routing_rules",),  # rule_evaluator writes matched_rule.id
    ("judgments", "target_id"): ("judgments",),
    ("channel_post_drafts", "source_content_item_id"): ("site_post_drafts",),
    ("channel_post_drafts", "source_site_post_version_id"): ("site_post_versions",),
    **{k: ("members", "users") for k in (
        ("agent_allowed_hosts", "added_by"), ("rejected_relations", "rejected_by"), ("retro_votes", "voter_id"), ("reward_ledger", "granted_by"),
        ("session_records", "owner_id"), ("standup_feedback", "feedback_by_id"),
    )},
}

#: what a type word (`entity_type`, `source_type`, `reference_type` …) names → the table that holds that kind of row. A column that says «the id of a <type>» is checked against the
#: table of ITS type. A type word not in this map is kept as it is (it names something this list does not know) and is COUNTED in the manifest, so it is never silent.
ENTITY_TABLE: dict[str, str] = {
    "story": "stories", "task": "tasks", "epic": "goals", "goal": "goals", "doc": "docs", "sprint": "sprints", "hypothesis": "hypotheses", "artifact": "visual_artifacts",
    "visual_artifact": "visual_artifacts", "meeting": "meetings", "evidence": "evidence", "project": "projects", "member": "members", "team_member": "members", "agent": "members",
    "user": "users", "conversation": "conversations", "conversation_message": "conversation_messages", "chat_message": "conversation_messages", "message": "conversation_messages",
    "thread": "conversation_messages", "channel_publication": "channel_publications", "publication_command": "publication_commands", "site_post": "site_posts",
    "channel_post_draft": "channel_post_drafts", "loop_artifact": "loop_artifacts", "gate": "gate", "retro_session": "retro_sessions", "organization": "organizations",
    "judgment": "judgments",
    # the one line the agent-retire batch writes into the deletion log names the organization itself (`entity_id = org_id`)
    "agent_retire": "organizations",
    # gate work item types that are not a story / task / doc …: a loop run, a workflow line version, and the two standalone anchors whose work_item_id IS the gate (gate_service.py)
    "loop": "loop_runs", "wf_line_version": "workflow_line_definition_versions", "agent_decision": "gate", "support_escalation": "gate",
}

#: (table, id column) → the column that says what kind of row the id is. Both ends of a link (`source_id`/`target_id`) each have their own type column.
TYPED_REFS: dict[tuple[str, str], str] = {
    ("activity_events", "object_id"): "object_type", ("activity_logs", "entity_id"): "entity_type", ("asset_links", "source_id"): "source_type",
    ("chat_command_audit_logs", "target_id"): "target_type", ("deletion_audit_logs", "entity_id"): "entity_type", ("entity_references", "source_id"): "source_type",
    ("entity_references", "target_id"): "target_type", ("entity_slug_history", "entity_id"): "entity_type", ("hypotheses", "source_id"): "source_type",
    ("item_dependency", "from_id"): "item_type", ("item_dependency", "to_id"): "item_type", ("item_label", "item_id"): "item_type",
    ("material_lineage", "derived_id"): "derived_kind", ("mentions", "source_id"): "source_type", ("mentions", "target_id"): "target_type",
    ("notification_preferences", "scope_id"): "scope_type", ("notifications", "reference_id"): "reference_type",
    ("reference_semantic_candidates", "source_id"): "source_type", ("reference_semantic_candidates", "target_id"): "target_type",
    ("rejected_relations", "source_id"): "source_type", ("rejected_relations", "target_id"): "target_type", ("reward_ledger", "reference_id"): "reference_type",
    ("workflow_line_step_runs", "entity_id"): "entity_type",
    # `publication_id` is polymorphic (models/insight_snapshot.py): a `site_posts` id when the kind is `site_post`, a `channel_publications` id when it is `channel_publication`
    ("insight_snapshots", "publication_id"): "publication_kind",
    # a work item is a story, a task, a doc, an epic, a sprint … — the row says which (`evidence`: story | task; `gate`: also a loop run, a hypothesis, a visual artifact, a workflow line
    # version, or the gate itself for the standalone «agent_decision» / «support_escalation» anchors)
    ("evidence", "work_item_id"): "work_item_type", ("gate", "work_item_id"): "work_item_type",
}

#: typed references whose row may be GONE by design — a deletion log names the thing that was deleted. For these a row is left out only when the id is positively a row of ANOTHER
#: organization; an id that names nothing stays as written, and the importer does not count it as dangling
ABSENT_OK_TYPED: frozenset[tuple[str, str]] = frozenset({("deletion_audit_logs", "entity_id")})

#: soft references to a CARRIED table whose row is meant to outlive what it names: a published post stays when the story it came from is deleted (the story route hard-deletes it).
#: Same rule as above: only a row of ANOTHER organization is refused
ABSENT_OK_SOFT: frozenset[tuple[str, str]] = frozenset({("site_posts", "source_story_id")})

#: ids of rows in a table the bundle does NOT carry (a connection, a desktop setup …): checked against THAT table — the id must be a row of this organization — and kept
#: (the new server makes the row again; piece 2's import says how many such references it met). column → the not-carried table
EXCLUDED_TARGETS: dict[tuple[str, str], str] = {
    **{k: "channel_connections" for k in (
        ("ads_boost_run_cycles", "created_connection_id"), ("ads_boost_runs", "created_connection_id"), ("gate", "sealed_ads_connection_id"),
        ("gate", "sealed_destination_connection_id"), ("channel_post_drafts", "connection_id"), ("channel_publications", "connection_id"), ("site_post_drafts", "connection_id"),
        ("recipe_role_bindings", "channel_connection_id"), ("publication_commands", "destination"),
    )},
    ("recipe_role_bindings", "generation_connector_id"): "org_generation_connectors",
    ("session_records", "setup_id"): "desktop_setups",
    ("agent_hitl_requests", "run_id"): "agent_runs",
    ("agent_hitl_requests", "session_id"): "agent_sessions",
    ("activity_events", "representative_event_id"): "events",
}

#: the uuid columns NO rule checks, each with WHY it cannot point at a row of another organization. Not a guess: `tests/test_5154_org_transfer_registry.py` pins that none of
#: them has a foreign key, and that each reason is one of the three kinds below.
MINTED = "a value the application mints for itself (a re-seal / re-approval / correlation / group key) — it names no row of any table"
CLIENT_MINTED = "an id the desktop app mints for its own permission request — the row it names is in a table the bundle does not carry and that has no organization column"
UNCHECKED_ACKNOWLEDGED: dict[str, str] = {
    **dict.fromkeys((
        "ads_boost_run_cycles.created_for_version_id", "ads_boost_runs.created_for_version_id", "gate.sealed_ads_boost_version_id", "gate.sealed_newsletter_version_id",
        "publication_commands.approved_version", "workflow_line_step_runs.line_step_id", "workflow_line_step_runs.event_id", "workflow_line_step_runs.approval_group_id",
        "workflow_line_step_runs.correlation_id", "workflow_step_approvals.approval_group_id", "workflow_step_run_events.correlation_id", "reward_ledger.agent_action_request_id",
        "ads_boost_run_cycles.run_id_unused",
    ), MINTED),
    "agent_allowed_hosts.request_id": CLIENT_MINTED,
}
UNCHECKED_ACKNOWLEDGED.pop("ads_boost_run_cycles.run_id_unused")


@dataclass(frozen=True)
class RefRule:
    table: str
    column: str
    targets: tuple[str, ...]  # tables whose rows may satisfy it (any of them)
    nullable: bool
    declared: bool
    target_column: str = "id"
    type_column: str | None = None  # the column that says what kind of row the id is (then `targets` is empty and `ENTITY_TABLE` decides)
    absent_ok: bool = False  # the id may name a row that is not there (a table the bundle does not carry · a deleted thing a log names): only a row of ANOTHER organization is refused

    @property
    def carried(self) -> bool:
        """every target is a table the bundle carries (so the importer can find the row in the bundle)"""
        return all(t in TABLES and TABLES[t].kind != EXCLUDE for t in self.targets)


def ref_rules() -> list[RefRule]:
    carried = {n for n, s in TABLES.items() if s.kind != EXCLUDE}
    rules: list[RefRule] = []
    for n in sorted(carried):
        tbl = Base.metadata.tables[n]
        fk_cols = set()
        for fk in tbl.foreign_keys:
            parent = fk.column.table.name
            fk_cols.add(fk.parent.name)
            if parent in carried and n != "users":
                rules.append(RefRule(n, fk.parent.name, (parent,), bool(fk.parent.nullable), True, fk.column.name))
        for c in tbl.c:
            if c.name in fk_cols or c.primary_key or "UUID" not in type(c.type).__name__.upper():
                continue
            if c.name in ("user_id", "target_user_id"):
                rules.append(RefRule(n, c.name, ("users",), bool(c.nullable), False))
            elif c.name == "project_id" and n != "projects":
                rules.append(RefRule(n, c.name, ("projects",), bool(c.nullable), False))
            elif _MEMBER_RE.search(c.name) or c.name in PERSON_COLUMNS:
                rules.append(RefRule(n, c.name, ("members", "users"), bool(c.nullable), False))
            elif (n, c.name) in TYPED_REFS:
                rules.append(RefRule(n, c.name, (), bool(c.nullable), False, type_column=TYPED_REFS[(n, c.name)], absent_ok=(n, c.name) in ABSENT_OK_TYPED))
            elif (n, c.name) in EXCLUDED_TARGETS:
                rules.append(RefRule(n, c.name, (EXCLUDED_TARGETS[(n, c.name)],), bool(c.nullable), False, absent_ok=True))
            elif (n, c.name) in SOFT_TARGETS:
                rules.append(RefRule(n, c.name, SOFT_TARGETS[(n, c.name)], bool(c.nullable), False, absent_ok=(n, c.name) in ABSENT_OK_SOFT))
            elif (target := _named_table(c.name, carried)) is not None and target != n:
                rules.append(RefRule(n, c.name, (target,), bool(c.nullable), False))
    return rules


def _named_table(column: str, carried: set[str]) -> str | None:
    """`gate_id` → the carried table `gate`, `deployment_id` → `agent_deployments`? no — only a table whose name IS the word (or its plural): a column that can mean several
    things (`run_id`, `version_id`, `source_id` …) is not guessed at and shows up in `unchecked_soft_columns()`"""
    if not column.endswith("_id"):
        return None
    word = column[: -len("_id")]
    for cand in (word, word + "s", word + "es"):
        if cand in carried:
            return cand
    return None


def unchecked_soft_columns() -> list[str]:
    """uuid columns of carried tables that no rule covers (and that are not ids) — listed in every report so «not checked» is never silent"""
    covered = {(r.table, r.column) for r in ref_rules()}
    out = []
    for n, s in sorted(TABLES.items()):
        if s.kind == EXCLUDE:
            continue
        fk_cols = {fk.parent.name for fk in Base.metadata.tables[n].foreign_keys}
        for c in Base.metadata.tables[n].c:
            if "UUID" in type(c.type).__name__.upper() and not c.primary_key and c.name not in fk_cols and c.name != "org_id" and (n, c.name) not in covered:
                out.append(f"{n}.{c.name}")
    return out
