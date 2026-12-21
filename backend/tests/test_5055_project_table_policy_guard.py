"""story 5055 — the project-delete policy is a closed list: every table that carries a `project_id` column has a decision in `services/project_purge.PROJECT_TABLE_POLICY`.
No database: the ORM metadata is read, and the decision logic is proven on stand-in tables (never by deleting a real row)."""
from __future__ import annotations

import importlib
import pkgutil

from app.services import project_purge as pp


def _metadata_tables_with_project_id() -> set[str]:
    import app.models as models
    from app.core.database import Base

    for mod in pkgutil.iter_modules(models.__path__):
        try:
            importlib.import_module(f"app.models.{mod.name}")
        except Exception:  # a model file that cannot import here is simply not read (the real-DB guard reads the migrated schema)
            pass
    # `team_members` is a VIEW over `members` (migration 0088), mapped as a model so old code still reads it — it holds no rows of its own, so it has no delete decision
    views = {"team_members"}
    return {name for name, t in Base.metadata.tables.items() if "project_id" in t.columns and name not in views}


def unclassified(tables: set[str], policy: dict[str, str]) -> set[str]:
    return {t for t in tables if t not in policy}


def test_every_model_table_with_a_project_id_column_has_a_decision():
    missing = unclassified(_metadata_tables_with_project_id(), pp.PROJECT_TABLE_POLICY)
    assert missing == set(), f"a table with a project_id column has no delete decision (add it to PROJECT_TABLE_POLICY with a reason): {sorted(missing)}"


def test_the_guard_would_catch_a_table_added_without_a_decision():
    # stand-ins only: a new table, and a policy that lost a real one — no row of any real table is touched
    assert unclassified({"stories", "brand_new_table"}, pp.PROJECT_TABLE_POLICY) == {"brand_new_table"}
    without_stories = {k: v for k, v in pp.PROJECT_TABLE_POLICY.items() if k != "stories"}
    assert unclassified({"stories"}, without_stories) == {"stories"}


def test_decisions_are_one_of_the_four_words_and_the_lists_do_not_overlap():
    assert set(pp.PROJECT_TABLE_POLICY.values()) == {"purge", "keep", "detach", "fk"}
    assert len(pp.PROJECT_TABLE_POLICY) == 85, "the policy covers the 82 tables measured on develop 88479bb98 + the three tables of story 5216 with a project id (S2: two · S3b: the notices) — a new table adds one line and this number"


def test_the_kept_records_are_the_ones_the_po_ruled_on():
    keep = {t for t, d in pp.PROJECT_TABLE_POLICY.items() if d == "keep"}
    assert {"activity_logs", "agent_audit_logs", "reward_ledger", "analytics_events", "hitl_gate_audit", "refresh_tokens"} <= keep  # PO 11-28 keep list
    assert {"agent_runs", "material_lineage", "mcp_connection_requests", "workflow_change_events", "org_integrations"} <= keep      # PO 11-28 Q1 · Q2 · Q3
    purge = set(pp.purge_tables())
    assert {"workflow_execution_logs", "workflow_line_step_runs", "workflow_step_approvals", "workflow_step_run_events"} <= purge  # PO 11-28 Q4
    assert {"conversations", "events"} == {t for t, d in pp.PROJECT_TABLE_POLICY.items() if d == "detach"}


def test_a_stand_up_entry_filed_under_another_project_is_not_in_the_purge_where():
    where = dict((s.table, s.where) for s in pp.steps())["standup_entries"]
    assert "standup_entry_projects" in where and "<> :p" in where


def test_hidden_children_run_before_the_tables_they_point_at():
    order = [s.table for s in pp.steps()]
    for child, parent in (("tasks", "stories"), ("retro_items", "retro_sessions"), ("retro_votes", "retro_items"), ("workflow_events", "workflow_instances"),
                          ("workflow_instances", "workflow_contracts"), ("workflow_executions", "workflow_rules"), ("workflow_timers", "workflow_executions"), ("item_label", "stories")):
        assert order.index(child) < (order.index(parent) if parent in order else len(order)), (child, parent)
