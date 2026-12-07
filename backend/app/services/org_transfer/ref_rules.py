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
        ("channel_post_drafts", "work_item_id"), ("evidence", "work_item_id"), ("gate", "work_item_id"), ("hitl_gate_audit", "work_item_id"), ("insight_snapshots", "work_item_id"),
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
    ("insight_snapshots", "publication_id"): ("channel_publications",),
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
    **{k: ("members", "users") for k in (
        ("agent_allowed_hosts", "added_by"), ("rejected_relations", "rejected_by"), ("retro_votes", "voter_id"), ("reward_ledger", "granted_by"),
        ("session_records", "owner_id"), ("standup_feedback", "feedback_by_id"),
    )},
}

#: the uuid columns NO rule covers, each with why — a column can point at several kinds of thing (an entity id) · at a table this bundle does not carry (a connection, a desktop
#: setup) · or is not a row id. A new uncovered column fails `tests/test_5154_org_transfer_registry.py` until someone reads it and puts it in a rule or here.
_POLY = "polymorphic: the id of any kind of entity"
_OUT = "points into a table the bundle does not carry (an outside connection · a desktop setup · a session · a run)"
UNCHECKED_ACKNOWLEDGED: dict[str, str] = {
    **dict.fromkeys((
        "activity_events.object_id", "activity_events.representative_event_id", "activity_logs.entity_id", "asset_links.source_id", "chat_command_audit_logs.target_id",
        "deletion_audit_logs.entity_id", "entity_references.source_id", "entity_references.target_id", "entity_slug_history.entity_id", "hypotheses.source_id", "item_dependency.from_id",
        "item_dependency.to_id", "item_label.item_id", "judgments.target_id", "material_lineage.derived_id", "mentions.source_id", "mentions.target_id", "notification_preferences.scope_id",
        "notifications.reference_id", "reference_semantic_candidates.source_id", "reference_semantic_candidates.target_id", "rejected_relations.source_id", "rejected_relations.target_id",
        "reward_ledger.reference_id", "workflow_line_step_runs.entity_id", "agent_message_allowlist.allowed_id",
    ), _POLY),
    **dict.fromkeys((
        "ads_boost_run_cycles.created_connection_id", "ads_boost_runs.created_connection_id", "channel_post_drafts.connection_id", "channel_publications.connection_id",
        "gate.sealed_destination_connection_id", "gate.sealed_ads_connection_id", "recipe_role_bindings.channel_connection_id", "recipe_role_bindings.generation_connector_id",
        "site_post_drafts.connection_id", "session_records.setup_id", "agent_hitl_requests.session_id", "agent_hitl_requests.run_id", "agent_allowed_hosts.request_id",
        "reward_ledger.agent_action_request_id", "workflow_execution_logs.rule_id",
    ), _OUT),
    **dict.fromkeys((
        "ads_boost_run_cycles.created_for_version_id", "ads_boost_runs.created_for_version_id", "gate.sealed_ads_boost_version_id", "gate.sealed_newsletter_version_id",
        "channel_post_drafts.source_content_item_id", "channel_post_drafts.source_site_post_version_id", "publication_commands.destination", "publication_commands.approved_version",
        "chat_command_audit_logs.target_id", "workflow_line_step_runs.line_step_id", "workflow_line_step_runs.event_id", "workflow_line_step_runs.approval_group_id",
        "workflow_line_step_runs.correlation_id", "workflow_step_approvals.approval_group_id", "workflow_step_run_events.correlation_id",
    ), "a version / group / correlation id of a record this organization's tables hold in their own columns (a version of another kind, a grouping key): not a row id of a carried table"),
}


@dataclass(frozen=True)
class RefRule:
    table: str
    column: str
    targets: tuple[str, ...]  # tables whose rows may satisfy it (any of them)
    nullable: bool
    declared: bool
    target_column: str = "id"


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
            elif (n, c.name) in SOFT_TARGETS:
                rules.append(RefRule(n, c.name, SOFT_TARGETS[(n, c.name)], bool(c.nullable), False))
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
