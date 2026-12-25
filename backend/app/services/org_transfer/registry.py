"""story 5154 — which tables an organization bundle carries, and how each one is cut out of the database.

A bundle is one organization's workspace (conversations · stories · docs · artifacts · people · agent settings · decision records · …) written out so that
another server can take it in. Every table the models declare has exactly ONE line here (a line for a table the running tree has no model for is allowed only as EXCLUDE — see `table_list_gaps`) — a table the models gain later and this file does not name turns
`tests/test_5154_org_transfer_registry.py` red, so a new table can never be left out of (or leaked into) a bundle silently.

Kinds (what the exporter does with the table):
  ROOT     the `organizations` row itself
  ORG      rows whose own `org_id` is the organization
  CHILD    no `org_id` of its own: the rows whose `via` column points at a row of the `parent` table that is itself in the bundle (a foreign key or a plain
           uuid column — `notification_preferences.member_id` has no foreign key but is the same shape). Parents are cut first, so a chain (retro_votes →
           retro_items → retro_sessions) is resolved by nesting.
  USERS    the people: only the `users` rows that are a member of the organization (`org_members`), with their secrets taken out (`USER_REDACTIONS`)
  REFERENCED  a row of a platform-wide table that THIS organization's rows name (a persona's role template): only the rows that are named are carried. The receiving server keeps
           its own row where it has one (same id, or the same slug under another id) and the persona is pointed at it; a row it lacks is put in as it came.
  EXCLUDE  not carried — with a category and the reason in one line:
             secret      a key, a token, a credential or an invite/share link: the new server issues or connects its own (the bundle never holds one)
             billing     payment and plan state stays on the server that bills
             ephemeral   live state — queues · leases · sessions · locks · pairing · nonces · delivery attempts: the new server builds its own
             telemetry   usage / audit-of-the-machine / analytics numbers that are not the workspace's content
             derived     rebuilt from carried rows (search vectors · a database view)
             external    a link to someone else's service (GitHub · a messaging bridge · an ad/publish account): reconnect it on the new server
             global      not the organization's: platform-wide catalogs and settings

`NULLED_COLUMNS` are columns of CARRIED tables that point into an excluded table (or into another organization): they leave as NULL so the bundle has no
dangling reference. `tests/test_5154_org_transfer_registry.py` also pins that every foreign key of a carried table lands on a carried table or is nulled.
"""
from __future__ import annotations

from dataclasses import dataclass

import app.models  # noqa: F401  (puts every table on Base.metadata — a command-line run has not imported them yet)
from app.core.database import Base

ROOT = "root"
ORG = "org"
CHILD = "child"
USERS = "users"
EXCLUDE = "exclude"
REFERENCED = "referenced"

SECRET = "secret"
BILLING = "billing"
EPHEMERAL = "ephemeral"
TELEMETRY = "telemetry"
DERIVED = "derived"
EXTERNAL = "external"
GLOBAL = "global"


@dataclass(frozen=True)
class TableSpec:
    kind: str
    # CHILD only: the column of this table, and the table it points into
    via: tuple[str, str] | None = None
    # EXCLUDE only
    category: str | None = None
    reason: str | None = None


def _org(*names: str) -> dict[str, TableSpec]:
    return {n: TableSpec(ORG) for n in names}


def _child(*items: tuple[str, str, str]) -> dict[str, TableSpec]:
    return {n: TableSpec(CHILD, via=(col, parent)) for n, col, parent in items}


def _ex(category: str, reason: str, *names: str) -> dict[str, TableSpec]:
    return {n: TableSpec(EXCLUDE, category=category, reason=reason) for n in names}


TABLES: dict[str, TableSpec] = {
    "organizations": TableSpec(ROOT),
    "users": TableSpec(USERS),
    # the role templates the organization's agent personas name (`agent_personas.config.role_template_id`) — see REFERENCED above
    "role_templates": TableSpec(REFERENCED),
    # ---- carried: rows whose own org_id is the organization ----
    **_org(
        "activity_events", "activity_logs", "ads_boost_run_cycles", "ads_boost_runs", "agent_audit_logs", "agent_deployments", "agent_hitl_policies",
        "agent_hitl_requests", "agent_message_allowlist", "agent_personas", "agent_routing_rules", "agent_watches", "artifact_comments", "asset_folders",
        "asset_links", "assets", "campaigns", "chain_escalation_org_config", "channel_post_comment_replies", "channel_post_comments", "channel_post_drafts",
        "channel_post_images", "channel_post_videos", "channel_publications", "chat_command_audit_logs", "conversations", "deletion_audit_logs",
        "doc_comments", "doc_revisions", "doc_slug_aliases", "docs", "entity_references", "entity_slug_history", "event_definitions", "evidence",
        "external_publish_pause_audit_logs", "gate", "goals", "hitl_gate_audit", "hitl_gate_config", "hypotheses", "insight_snapshots", "item_dependency",
        "item_label", "judgments", "label", "loop_artifacts", "loop_runs", "material_lineage", "member_gate_override", "member_identity_aliases", "members",
        "mentions", "notification_settings", "notifications", "org_chat_presets", "org_connector_registry", "org_content_rules", "org_domain_label",
        "org_gate_override", "org_gate_policy", "org_member_trust_snapshots", "org_members", "org_remote_control_audit_logs", "participation",
        "participation_role", "permission_audit_logs", "policy_documents", "projects", "publication_commands", "recipe_repeat_schedules",
        "recipe_role_bindings", "reference_semantic_candidates", "rejected_relations", "retro_sessions", "reward_ledger", "session_records",
        "site_post_drafts", "site_posts", "sprints", "standup_entries", "standup_entry_projects", "standup_feedback", "stories", "story_activities",
        "story_assignees", "story_comments", "tasks", "unattached_story_snapshots", "verdict", "visual_artifacts", "workflow_execution_logs",
        "workflow_line_definition_versions", "workflow_line_definitions", "workflow_line_step_runs", "workflow_role_assignments",
        "workflow_step_approvals", "workflow_step_run_events", "workflow_trigger_types", "workflow_versions",
    ),
    # ---- carried: no org_id of their own, cut out through a parent that is carried ----
    **_child(
        ("agent_allowed_hosts", "member_id", "members"),
        ("agent_project_profiles", "member_id", "members"),
        ("agent_run_profiles", "member_id", "members"),
        ("artifact_exports", "artifact_id", "visual_artifacts"),
        ("artifact_nodes", "artifact_id", "visual_artifacts"),
        ("artifact_spec_pins", "artifact_id", "visual_artifacts"),
        ("artifact_versions", "artifact_id", "visual_artifacts"),
        ("channel_post_versions", "draft_id", "channel_post_drafts"),
        ("conversation_messages", "conversation_id", "conversations"),
        ("conversation_participants", "conversation_id", "conversations"),
        ("hypothesis_epic_links", "hypothesis_id", "hypotheses"),
        ("hypothesis_sprint_links", "hypothesis_id", "hypotheses"),
        ("hypothesis_story_links", "hypothesis_id", "hypotheses"),
        ("meetings", "project_id", "projects"),
        ("notification_preferences", "member_id", "members"),
        ("project_access", "project_id", "projects"),
        ("project_settings", "project_id", "projects"),
        ("retro_actions", "session_id", "retro_sessions"),
        ("retro_items", "session_id", "retro_sessions"),
        ("retro_votes", "item_id", "retro_items"),
        ("site_post_versions", "draft_id", "site_post_drafts"),
        ("user_blocks", "blocker_member_id", "members"),
    ),
    # ---- not carried ----
    **_ex(SECRET, "key hash — the new server issues its own keys; an old server's key must not work on it",
          "agent_api_keys", "human_api_keys", "project_api_keys"),
    **_ex(SECRET, "invite / share token (a bearer secret) — issue a new one on the new server",
          "org_invites", "doc_share_tokens"),
    **_ex(SECRET, "credential or encrypted external token — reconnect on the new server",
          "channel_app_credentials", "channel_connections", "channel_oauth_pending_selections", "ga4_connections", "org_generation_connectors",
          "webhook_configs", "push_devices", "refresh_tokens", "auth_identities", "auth_migration_events", "auth_migrations",
          "auth_native_bootstrap_codes", "oauth_handoff_codes", "device_installations", "device_proof_challenges"),
    **_ex(BILLING, "payment and plan state stays on the server that bills",
          "billing_ledger_entries", "billing_orders", "billing_payment_attempts", "org_billing_keys", "org_metering_keys", "org_subscriptions",
          "usage_meters", "grandfather_policies"),
    **_ex(EPHEMERAL, "live state of this server (queue · lease · session · lock · pairing · nonce · delivery) — the new server builds its own",
          "agent_event_cursors", "agent_event_seqs", "agent_gateway_sessions", "agent_sessions", "agent_permission_requests", "background_jobs",
          "chain_circuit_breaker", "channel_post_comment_collection_schedule", "channel_publication_reconciliations", "conversation_message_nonces",
          "conversation_webhook_deliveries", "delivery_jobs", "desktop_capability_rejections", "desktop_changes_audit", "desktop_changes_reads",
          "desktop_clock_views", "desktop_commands", "desktop_device_token_codes", "desktop_device_tokens", "desktop_direct_asks",
          "desktop_direct_counts", "desktop_file_chunks", "desktop_file_reads", "desktop_record_handoffs", "desktop_sessions",
          "desktop_setup_closures", "desktop_setups", "desktop_usage", "doc_chat_nudge_dispatches", "embedded_timer_runs", "event_outbox", "events",
          "file_locks", "gateway_approver_pins", "gateway_binding_approvals", "gateway_binding_notices", "gateway_bindings", "gateway_invitations", "gateway_presence_keys", "gateway_presence_nonces", "gateway_revoke_outbox", "gateway_secret_op_requests", "gateway_used_nonces", "github_install_nonce", "publication_attempts", "remote_device_pairing_offers", "remote_device_pairing_sessions",
          "remote_device_pairings", "remote_devices", "sse_lease_taken", "sse_leases", "webhook_delivery_nonces", "wp_exchange_ids", "wp_sessions"),
    **_ex(TELEMETRY, "usage · run telemetry · analytics numbers — not the workspace's content",
          "agent_api_key_usage_logs", "agent_auth_failure", "agent_run_tool_calls", "agent_runs", "login_audit_logs", "onboarding_events",
          "org_pageview_daily", "org_pageview_utm_daily", "operator_alerts", "unhandled_error_events", "a2a_tasks"),
    **_ex(DERIVED, "rebuilt on the new server from carried rows",
          "embeddings", "team_members"),
    **_ex(EXTERNAL, "tied to someone else's service — reconnect it on the new server",
          "github_installation", "github_pull_requests", "github_webhook_delivery", "gate_github_check_event", "pull_request_story_link",
          "messaging_bridge_channels", "messaging_bridge_users"),
    **_ex(GLOBAL, "platform-wide, not this organization's",
          "deploy_servings", "legal_document_versions", "offering_versions", "plan_features", "plan_tier_limits", "platform_settings",
          "pricing_versions", "release_notes", "workflow_templates"),
}

#: columns of a CARRIED table that a bundle does not carry at all (not written as NULL — absent): the database fills its own default on the new server. A bundle made on develop must fit a database made from `main`, so a
#: column only develop has, in a carried table, leaves out of the bundle with a reason here (a test holds the list to exactly the columns that differ).
UNCARRIED_COLUMNS: dict[str, dict[str, str]] = {
    "users": {
        "device_only": "story 5216: marks the account an invitation makes for a second computer's person who has no account on the server (one seat, no password, a placeholder address) — an account of the person's own "
                       "devices on THIS server; the line is new, none exists on the server a move comes from, and a person who is invited again on the new server gets the mark there",
    },
}


def exportable_columns(table_name: str) -> list[str]:
    """the columns a bundle carries for a table: every column the database does not compute itself (a generated column — the document's search vector — is rebuilt by the database
    on the new server, and cannot be written into) and that is not in `UNCARRIED_COLUMNS`"""
    left_out = UNCARRIED_COLUMNS.get(table_name, {})
    return [c.name for c in Base.metadata.tables[table_name].c if c.computed is None and c.name not in left_out]


SCRUB = "scrub"      # configuration / event / raw-payload JSON: a value under a secret-NAMED key and any credential-SHAPED string is blanked; the count goes into the manifest
CONTENT = "content"  # what people wrote or drew (messages · stories · meetings · layouts): key names kept; a credential-shaped string or a signed link inside is blanked / stripped (counted)
DROP = "drop"        # not carried (written as NULL): the new server does not need it
SEALED = "sealed"    # sealed by the person's own devices (end-to-end): carried byte for byte, never opened, scanned or changed — no server can read it, and a changed piece makes the record unverifiable

#: every JSON / JSONB column of a carried table has one policy. A JSON column the models gain later and this list does not name turns the registry test red.
JSON_POLICY: dict[tuple[str, str], str] = {
    **dict.fromkeys([
    ("activity_events", "payload"), ("activity_logs", "context"), ("agent_audit_logs", "payload"), ("agent_deployments", "config"), ("agent_deployments", "failure_detail"),
    ("agent_hitl_policies", "config"), ("agent_hitl_requests", "metadata"), ("agent_personas", "config"), ("agent_project_profiles", "agent_config"),
    ("agent_routing_rules", "conditions"), ("agent_routing_rules", "action"), ("agent_routing_rules", "metadata"), ("agent_watches", "target"), ("agent_watches", "fired_fact"),
    ("channel_post_comments", "raw"), ("channel_post_versions", "channel_payload"), ("chat_command_audit_logs", "metadata"), ("entity_references", "proof_payload"),
    ("event_definitions", "payload_schema"), ("event_definitions", "routing"), ("event_definitions", "block_template"), ("event_definitions", "action_auth"),
    ("event_definitions", "stage_metadata"), ("event_definitions", "role_actor_kinds"), ("evidence", "payload"), ("gate", "neutral_facts"),
    ("insight_snapshots", "raw_payload"), ("insight_snapshots", "normalized"), ("loop_artifacts", "generation_metadata"), ("notifications", "event"),
    ("permission_audit_logs", "metadata"), ("publication_commands", "failure_detail"), ("recipe_repeat_schedules", "last_payload_snapshot"),
    ("workflow_execution_logs", "event_context"), ("workflow_execution_logs", "action"), ("workflow_line_definition_versions", "config"),
    ("workflow_line_definition_versions", "lint_errors"), ("workflow_line_step_runs", "routing_context"), ("workflow_line_step_runs", "trust_snapshot"),
    ("workflow_line_step_runs", "risk_snapshot"), ("workflow_line_step_runs", "quorum_policy"), ("workflow_role_assignments", "delegation_policy"),
    ("workflow_role_assignments", "metadata"), ("workflow_step_run_events", "payload"), ("workflow_versions", "snapshot"), ("workflow_versions", "change_summary"),
], SCRUB),
    **dict.fromkeys([
    ("artifact_nodes", "props"), ("artifact_versions", "canvas_bounds"), ("channel_post_drafts", "lint_result"), ("conversation_messages", "metadata"),
    ("conversation_messages", "attachments"), ("goals", "metric_definition"), ("goals", "outcome_result"), ("hypotheses", "metric_definition"), ("hypotheses", "outcome_result"),
    ("hypotheses", "source_snapshot"), ("hypotheses", "draft_metadata"), ("hypotheses", "human_accounting"), ("hypotheses", "gate_contract"), ("loop_runs", "outcome_snapshot"),
    ("org_connector_registry", "kinds"), ("org_connector_registry", "fields"), ("org_connector_registry", "requires_env"), ("org_connector_registry", "org_config"),
    ("meetings", "participants"), ("meetings", "decisions"), ("meetings", "action_items"), ("org_chat_presets", "slots"), ("org_chat_presets", "blocks"),
    ("org_content_rules", "rules"), ("org_member_trust_snapshots", "metrics"), ("retro_sessions", "synthesis"), ("retro_sessions", "next_hypotheses"),
    ("site_post_drafts", "lint_result"), ("site_post_versions", "tags"), ("site_posts", "tags"), ("sprints", "metric_definition"), ("sprints", "outcome_result"),
    ("stories", "declared_scope_paths"), ("stories", "metric_definition"), ("stories", "outcome_result"), ("stories", "attachments"), ("visual_artifacts", "canvas_bounds"),
    # a platform catalog row (what an agent role is): words and settings the product ships, nobody's secret
    ("role_templates", "runtime_overrides"), ("role_templates", "skills"), ("role_templates", "role_behaviors_i18n"), ("role_templates", "description_i18n"),
], CONTENT),
    ("users", "reclaim_notice"): DROP,
    # a person's own record stays until that person deletes it (the 0493 decision, 11-16): moving it is the mission, dropping or blanking it is not. A deleted record is `{}` already.
    ("session_records", "envelope"): SEALED,
}

#: SCRUB columns are an ALLOW list: a string value stays only under a key named here (at any depth; a string inside a list takes the key the list sits under); every other string
#: is blanked and its key NAME goes into the manifest (never the value) so the person who takes the bundle in knows what to put back. Numbers, true/false and null always stay. The
#: right keys are the ones the CODE reads or writes: a key only the data has is of no use on the new server. An EMPTY set means «no string of this column is carried» — the safe
#: default for a column whose keys nobody has read yet; the manifest says so per column. The org connector registry is CONTENT, not here: the server refuses a secret-shaped field
#: name at registration (services/connector_registry.py) and its values are settings.
JSON_ALLOWED_KEYS: dict[tuple[str, str], frozenset[str]] = {k: frozenset() for k, p in JSON_POLICY.items() if p == SCRUB}
JSON_ALLOWED_KEYS.update({
    # caller-set columns: the keys the code reads / writes (agent_persona.py · deployment_lifecycle.py · team_member.py / agent_anchor_sync.py)
    ("agent_personas", "config"): frozenset({"base_persona_id", "role_template_id", "tool_allowlist"}),
    ("agent_deployments", "config"): frozenset({"status", "required_checkpoints", "completed_at", "completed_by"}),
    # list item 7: the seven other keys real rows hold (provider · type · persona · default_runtime · model · registration_kind · session_started_at) are read by no backend · web · MCP
    # code (only docs name them); the code reads `runtime_identity.plugin_version / client_*` and nothing else, so they stay blank on purpose.
    ("agent_project_profiles", "agent_config"): frozenset({"client_name", "client_version", "plugin_version"}),
    # system-written columns whose keys the code fixes: the routing rule's normalised action (repositories/agent_routing_rule.py) and what the rule matches on (rule_evaluator.py).
    # `side_effects[].type / target_status / assign_to_role` are what services/workflow_pipeline.py:31-56 reads (a blank one makes the rule do nothing); `event_params` has the
    # event's own parameter names as keys (rule_evaluator.py:86-94), so every string below it stays — a blank one would make the rule match on «» and never fire.
    ("agent_routing_rules", "action"): frozenset({"auto_reply_mode", "forward_to_agent_id", "side_effects", "type", "target_status", "assign_to_role"}),
    ("agent_routing_rules", "conditions"): frozenset({"trigger_type_slugs", "memo_type", "event_params.*"}),
    # a gate's neutral facts: the keys the gate writers set (routers/gates.py · events.py · stories.py · merge_gate.py); `stage` / `stage_role` are written by
    # services/recipe_gate_hooks.py:631-637 and read by the production workbench (the stage an evidence item belongs to)
    ("gate", "neutral_facts"): frozenset({
        "requested_by_member_id", "version_id", "kind", "reason", "draft_id", "chosen_option", "project_id", "destination", "version", "override_decision", "override_reason",
        "overridden_by_member_id", "doc_title", "story_title", "version_number", "artifact_title", "stage", "stage_role",
        # list item 7 (12-17): the keys a gate card / page / router READS BACK, found in the code and present in a real organization's rows. A decision gate is drawn from
        # question / assumption / options (gate-risk.ts deriveDecisionFacts: no question → the card falls back to a hash); the merge and recipe cards read ci_result (pass / fail),
        # seed_prediction (keep / kill), repo (the PR chip · gate_service.py), doc_summary / draft_doc_summary / channel; events.py reads triggered_by_event (the card's event),
        # gate_service.py:2746 draft_author_member_id (who is told), gate-evidence.tsx the comment id a reply answers. NOT carried (read nowhere as configuration, or other people's
        # words): pr_result / trust_basis (written, no longer read: merge_verdict_gate.py:927), related_work_item_* (written only, gates.py:985), target_text (a provider's comment
        # text), customer_org_name · conversation_summary · detail (a support escalation: another organization's words), the rest of the 48 are history.
        # READ by code but in NO row of the measured organization (0 rows, so nothing is lost today): draft_target / draft_reason / draft_actual (the hypothesis draft card), the two
        # *_reference_token keys, pr_links, budget_limit_minor's siblings — add each the day a row holds it (the manifest's `json_blanked_keys` names it).
        "question", "assumption", "options", "ci_result", "seed_prediction", "repo", "doc_summary", "draft_doc_summary", "channel", "triggered_by_event",
        "draft_author_member_id", "target_external_comment_id", "currency",
        # list item 8 (12-21, the 30-column reading): a string the code tests or follows, null after the scrub. `comment_id` — the guard that stops approving a reply to a comment that is
        # gone (channel_post_comment_replies.py:313: a missing id returns early, the guard is skipped); `reply_id` — the reply a gate's approval sends (gate_service.py:1139: a missing id
        # means no publication command is made, only a warning); `target_text_sha256` — the text the reply answers, compared to the comment's now (channel_post_comment_replies.py:76 ·
        # publication_command.py:1224: a missing hash reads as «the target changed»). NOT carried: `connection_id` (channel_connections is not in a bundle; the channel has to be connected
        # again on the new server and its id is another one), the two *_reference_token keys (0 rows, still the rule above).
        "comment_id", "reply_id", "target_text_sha256",
    }),
    # ---- piece 3 (12-16): each column below was read in the code (writer · reader · the string keys) — the code that writes and reads each is named in the pull request that added it ----
    # list item 7: of the 41 keys real rows hold, the code reads back version_id (events.py:2330), initiated_by (gate-evidence.tsx:607) and — list item 8 — the story history's
    # old_status / new_status / fields (work-list-detail-panel.tsx historyClaim: a line without both statuses reads «another change»; `fields` is a closed set of column names,
    # stories.py:2830). Message previews · titles · notes are words about the event and stay blank; so does `reason` (an enum word in one writer, a person's text in
    # gate_service.py:2018 — the label falls back to «paused automatically»).
    ("activity_logs", "context"): frozenset({"version_id", "initiated_by", "head_sha", "previous_approved_head_sha", "old_status", "new_status", "fields"}),
    ("agent_hitl_policies", "config"): frozenset({"key", "request_type", "timeout_class", "escalation_mode"}),
    ("agent_watches", "target"): frozenset({"repo", "service", "commit"}),
    ("channel_post_versions", "channel_payload"): frozenset({"privacyStatus", "categoryId", "title", "subject", "tags", "thread"}),
    # a story's chat proof (chat-proof-section.tsx parseStoryProofReferences: one item with a blank `content` / `author_id` / `message_id` / `created_at` is NOT drawn and is counted as
    # «cannot be shown»; stories.py:1755 reads conversation_id). `end_message_id` is written (chat-view.tsx) and read nowhere, so it stays blank.
    ("entity_references", "proof_payload"): frozenset({"conversation_id", "start_message_id", "message_id", "author_id", "content", "created_at"}),
    # list item 7: the production workbench sheets (services/verify.ts: verification_sheet items {name, verdict, note} · concept_brief {concept, rationale} · storyboard shots
    # {angle, desc} and beats {emotion} · animatic cost_tier · material collection hooks {key}, material-lineage-tree.ts:60); a blank `name` / `verdict` is a sheet row with no words. `beat` · `ac` · `doc` ·
    # `source` and most of the 202 keys are read by nothing. List item 8: `doc` IS read (recipe_gate_hooks.py:84 — the concept / structure approval card's document link and title; the
    # reader looks the id up in the organization's own docs; a mention token in it («[title](entity:doc:<id>)») is held to the same id rule as a bare id (scrub.py `_ENTITY_TOKEN_ID`): one
    # naming a row outside this organization is blanked whole), and so are the animatic's `artifact_id` and a layout's
    # `layout_artifact_id` (services/verify.ts; both need `visual_artifacts` in ID_NAMING_TABLES) and a material collection item's `tag` / `label` / `ref`
    # (production-workbench-evidence.tsx:80-93; `label` is text a person typed, carried like the sheet's `name` / `note`).
    ("evidence", "payload"): frozenset({
        "kind", "event", "snapshot_kind", "stage", "recorded_by", "publication_id", "comment_id",
        "name", "verdict", "note", "concept", "rationale", "cost_tier", "angle", "desc", "emotion", "key",
        "doc", "artifact_id", "layout_artifact_id", "tag", "label", "ref",
    }),
    ("recipe_repeat_schedules", "last_payload_snapshot"): frozenset({"channel", "source_doc_id", "previous_output_doc_id"}),
    # run history: `metadata.story_id` is the board chip and the duplicate-run guard (workflow_trigger.py:55 · workflow_executions.py:99); the rest is words about the event
    # list item 7: of its 33 keys the only one anything reads is `metadata.story_id`; no web screen draws another (the API returns the log with the room preview withheld, event_room_gate.py)
    ("workflow_execution_logs", "event_context"): frozenset({"story_id", "event_type", "trigger_type_slug"}),
    ("workflow_line_step_runs", "quorum_policy"): frozenset({"type", "reject_policy"}),
    # list item 8: a blank `description` is NOT harmless — the scrub makes it null, and a JSON Schema whose `description` (or any other keyword that takes a string) is null is no schema:
    # `check_schema` raises (event_definition_registry.py:400 · :627), so the definition could not be used to publish an event. Every keyword of the 2020-12 metaschema that takes a string
    # is carried (a test derives the list from the metaschema itself); the free text a property's `description` holds is the definition author's own help text, not a secret.
    ("event_definitions", "payload_schema"): frozenset({
        "type", "format", "enum", "required", "const", "pattern", "title", "$schema",
        "description", "$comment", "$id", "$ref", "$anchor", "$dynamicRef", "$dynamicAnchor", "contentEncoding", "contentMediaType",
    }),
    # list item 8: what the banner of a failed or voided post reads (publish_error_body.py: the facts are built by the server from the exception — a code, a field name, a reason word, the
    # exception's own sentence, a reset time and its time zone; api-error.ts:434 picks the banner by `code`, and the quota banner needs `reset_timezone` too: a code without it would raise
    # KeyError). Numbers (limits · lengths) stay as numbers. `message` is NOT carried: it is the exception's own sentence (`str(exc)`), and for a paused organization it ends with the reason
    # its owner wrote («EXTERNAL_PUBLISH_PAUSED: <reason>»). No screen needs it — every code here has its own entry in components/content/api-error.ts (a static label, or the sentence built
    # from the facts when the failure is read: `preflight_error_body`), and the row is the record of one past attempt that the next try clears.
    ("publication_commands", "failure_detail"): frozenset({"code", "field", "reason", "channel", "reset_at", "reset_timezone"}),
    # list item 8: a gate parked for an agent (gate_enforce.py) is found again by `work_item_id` + `work_type` — blank, an approved park no longer resumes (the agent is asked again), a
    # rejected one stops blocking, the high-risk reason check (hitl.py:187) is skipped, the inbox shows it to owners and admins only; `actor_id` / `actor_type` are who asked (gate_metrics.py:110).
    # An agent action card (agent_action.py) has none of these four keys: its stored call (`snapshot`, with the request body) stays blank, as the reviewed reason says.
    ("agent_hitl_requests", "metadata"): frozenset({"work_item_id", "work_type", "actor_id", "actor_type"}),
    ("event_definitions", "routing"): frozenset({"kind", "target", "member_id_field"}),
    # (a button's `auth` hint is dropped: its key name is secret-shaped, and the server enforces `action_auth` below, not the hint)
    ("event_definitions", "block_template"): frozenset({"type", "action", "definition_key", "role", "text", "label", "value"}),
    ("event_definitions", "action_auth"): frozenset({"role"}),
    ("event_definitions", "stage_metadata"): frozenset({"role", "type", "approver", "surface", "kind", "connector_key", "target", "channels", "action", "ko", "en"}),
    # `{<role name>: "human" | "agent" | "either"}`: the keys are the organization's own role names and every value is one of three words (event_definition_registry.py:50) — all strings stay
    ("event_definitions", "role_actor_kinds"): frozenset({"*"}),
    ("workflow_line_definition_versions", "config"): frozenset({
        "name", "rollout_mode", "from_status", "to_status", "step_type", "gate_type", "enforcement", "on_timeout", "escalate_to", "step_key", "event_type", "emit_event", "mode",
        "decision", "field", "op", "approvers", "approver_role", "self_approval", "role", "fallback", "deputy", "fallback_role",
    }),
    ("workflow_versions", "snapshot"): frozenset({
        "agent_id", "persona_id", "deployment_id", "forward_to_agent_id", "match_type", "target_runtime", "target_model", "auto_reply_mode", "type", "assign_to_role", "target_status",
        "memo_type", "trigger_type_slugs", "name", "event_params.*",
    }),
})

#: SCRUB columns that were READ in the code and need no string: nothing the code reads back from them is a string, or they are history / audit / derived copies, or free text, or
#: a copy of a provider's answer. «Empty» here is a decision with a reason; an empty allow list WITHOUT a line here means nobody has read the column yet and a test fails.
JSON_REVIEWED_EMPTY: dict[tuple[str, str], str] = {
    ("activity_events", "payload"): "a derived copy of notification events (titles · message previews); the feed shows the object id (first 8 characters) when the words are missing, the name refresh skips the row, a wake reason loses its «→ status» tail (team-activity-view.tsx · live_names.py · l2_trigger_worker.py)",
    ("agent_audit_logs", "payload"): "audit history; no code reads it back (it holds typed commands and error text)",
    ("agent_deployments", "failure_detail"): "the failure of one past attempt (error text), cleared on the next success; never read back as configuration",
    ("agent_routing_rules", "metadata"): "template labels and an undo copy no screen reads; the one key the code reads (from_workflow_template) is a boolean and stays",
    ("agent_watches", "fired_fact"): "the record of a watch that has fired (includes a person's login); only listed back to the agent",
    ("channel_post_comments", "raw"): "a raw copy of the provider's comment (other people's words and names); never read back",
    ("chat_command_audit_logs", "metadata"): "the writer never sets it: always {}",
    ("insight_snapshots", "normalized"): "numbers and null only, which always stay",
    ("insight_snapshots", "raw_payload"): "a debug copy of the provider's answer (visitor-controlled campaign strings); never read back",
    ("loop_artifacts", "generation_metadata"): "a free note from the caller; no code reads a key",
    ("notifications", "event"): "bell and inbox history; the stored title and body columns hold the sentence. Deleting a message scrubs its notification by `event.message_id` OR, for a row whose message_id is NULL (a JSON null reads as SQL NULL), by body = the message preview inside the same time window (deleted_message_scrub.py) — a moved row is found the second way",
    ("permission_audit_logs", "metadata"): "audit history; the only read is a rate limit on writing more audit rows",
    ("workflow_execution_logs", "action"): "a snapshot of a routing rule that the rule table itself keeps",
    ("workflow_line_definition_versions", "lint_errors"): "derived: recomputed on every save and publish request",
    ("workflow_line_step_runs", "risk_snapshot"): "no writer; the code reads two booleans, which stay",
    ("workflow_line_step_runs", "routing_context"): "an audit record of one routing decision; the stored value is never read back",
    ("workflow_line_step_runs", "trust_snapshot"): "the code reads booleans and numbers only, which stay",
    ("workflow_role_assignments", "delegation_policy"): "no writer; the only key read is a boolean",
    ("workflow_role_assignments", "metadata"): "no writer and no reader",
    ("workflow_step_run_events", "payload"): "an append-only audit trail; no code reads its keys (it holds users' override text)",
    ("workflow_versions", "change_summary"): "three counters (numbers), which always stay",
}

#: users columns that never leave: the password hash and the 2-step secret (the person sets a new password on the new server), and the sign-in lock state
USER_REDACTIONS: dict[str, object] = {
    "hashed_password": "",  # NOT NULL — «» is the app's own «no usable password» (security.verify_password answers False)
    "password_set_at": None,
    "totp_secret": None,
    "totp_enabled": False,
    "totp_last_timestep": None,
    "totp_fail_count": 0,
    "totp_locked_until": None,
    "login_fail_count": 0,
    "login_locked_until": None,
    "google_id": None,
    "github_id": None,
    "apple_id": None,
}

#: carried tables whose row ids a configuration value (an allowed key in a JSON column) may name. A UUID under an allowed key stays only when it is one of these ids or the
#: organization's own / a role template's (exporter). `gate.neutral_facts` names the draft and the version a post gate is about (services/site_posts.py · routers/channel_posts.py
#: write `draft_id` / `version_id`) — before piece 3 those ids were missing here, so they were blanked and the gate no longer pointed at its post.
ID_NAMING_TABLES: tuple[str, ...] = (
    "members", "projects", "users", "agent_personas",
    "site_post_drafts", "site_post_versions", "channel_post_drafts", "channel_post_versions",
    # piece 3: the other rows an allowed key names — a doc (recipe repeat schedules), a conversation (a story's chat proof), a deployment (a routing-rule snapshot)
    "docs", "conversations", "agent_deployments",
    # a story's chat proof names the messages it quotes (`message_id` · `start_message_id`, chat-proof-section.tsx)
    "conversation_messages",
    # the rows an event-parameter / evidence / gate key names: stories · tasks · goals · sprints (a routing rule's event_params, rule_evaluator.py:86-94), a publication and a comment
    # (an evidence row's idempotency key, x_publish_budget.py:98), a workflow line's version (a publish gate's version_id, workflow_line_config.py:289)
    "stories", "tasks", "goals", "sprints", "channel_publications", "channel_post_comments", "workflow_line_definition_versions",
    # `publication_id` is polymorphic: a hosted-site post's id (site_posts) or a channel publication's (insight_snapshots.py:30-37 · insights_board.py:791)
    "site_posts",
    # list item 8: a reply gate's `reply_id` (gate_service.py:1139) and the animatic / layout artifact an evidence row names (`artifact_id` · `layout_artifact_id`, services/verify.ts)
    "channel_post_comment_replies", "visual_artifacts",
)


def table_list_gaps(server_tables) -> tuple[list[str], list[str]]:
    """the registry measured against the tables the running tree's models declare (story 5154 piece 2).

    One registry file serves every tree it is merged into: `main` keeps its own billing setup and lacks a few tables that `develop` has (and the other way round
    after the next promotion). So a line for a table this tree has no model for is fine WHEN the line says «not carried» — nothing is read from such a table, and
    the tree that has it still gets its line. A CARRIED table without a model is a real fault (the exporter could not cut it), and a model table without any line is
    the leak guard the module docstring promises.

    Returns (tables with no line, carried lines with no model).
    """
    server = set(server_tables)
    return (
        sorted(server - set(TABLES)),
        sorted(n for n, s in TABLES.items() if s.kind != EXCLUDE and n not in server),
    )


#: column of a CARRIED table → NULL on the way out, because what it points at is not in the bundle (or may be another organization's)
NULLED_COLUMNS: dict[str, tuple[str, ...]] = {
    # first-touch attribution: signup_utm_campaign holds the id of the organization whose invite the person accepted (routers/auth.py) — another organization's id inside this one's
    # bundle — and signup_referrer / utm_* are free text a visitor controls (a link with a password in it): none of it is needed on the new server
    "users": ("last_project_id", "last_org_id", "signup_utm_campaign", "signup_utm_source", "signup_utm_medium", "signup_referrer"),
}

#: secret-looking column names that ARE in carried tables and are not secrets — each with the reason (the guard test fails on an unlisted one)
SECRET_NAMED_BUT_FINE: dict[tuple[str, str], str] = {
    ("agent_sessions", "context_window_tokens"): "excluded table — listed only to keep the guard exhaustive",
}
