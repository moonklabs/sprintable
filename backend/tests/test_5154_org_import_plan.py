"""story 5154 piece 2 — the order tables go in, the columns that wait, and the person columns: pinned against the models, no database needed."""
from __future__ import annotations

import app.models  # noqa: F401
from app.core.database import Base
from app.services.org_transfer import registry as R
from app.services.org_transfer.importer import USER_REF_COLUMNS
from app.services.org_transfer.plan import build_plan, exportable_columns
from app.services.org_transfer.refs import ref_rules, unchecked_soft_columns

T = Base.metadata.tables
CARRIED = {n for n, s in R.TABLES.items() if s.kind != R.EXCLUDE}


def test_the_plan_lists_every_carried_table_once_and_parents_come_before_children():
    plan = build_plan()
    assert sorted(plan.order) == sorted(CARRIED) and len(set(plan.order)) == len(plan.order)
    pos = {t: i for i, t in enumerate(plan.order)}
    for n in CARRIED:
        for fk in T[n].foreign_keys:
            parent = fk.column.table.name
            if parent in CARRIED and parent != n and fk.parent.name not in plan.deferred.get(n, ()):
                assert pos[parent] < pos[n], f"{n}.{fk.parent.name} points at {parent}, which would come later"


def test_only_nullable_columns_wait_and_the_known_circles_are_among_them():
    plan = build_plan()
    for t, cols in plan.deferred.items():
        for c in cols:
            assert T[t].c[c].nullable, f"{t}.{c} waits but cannot be empty"
    # the circles of today: a thing that points at its own kind, and the two circles across tables
    for t, c in (("docs", "parent_id"), ("conversation_messages", "thread_id"), ("members", "owner_member_id"), ("artifact_versions", "source_comment_id"),
                 ("artifact_comments", "node_id"), ("loop_runs", "chosen_artifact_id")):
        assert c in plan.deferred[t], (t, c)


def test_a_generated_column_is_never_carried():
    assert "search_vector" not in exportable_columns("docs")
    for n in CARRIED:
        computed = {c.name for c in T[n].c if c.computed is not None}
        assert not computed & set(exportable_columns(n)), n


def test_every_column_that_holds_a_user_id_is_rewritten_when_a_person_is_mapped():
    # a person column the mapping misses would keep pointing at the bundle's id — a row that points at nobody on the new server
    found = {}
    for n in CARRIED:
        if n == "users":
            continue
        for c in T[n].c:
            if any(fk.column.table.name == "users" for fk in c.foreign_keys) or c.name in ("user_id", "target_user_id"):
                found.setdefault(n, set()).add(c.name)
    assert {k: set(v) for k, v in USER_REF_COLUMNS.items()} == found


def test_the_reference_audit_covers_every_user_column_and_says_what_it_does_not_check():
    covered = {(r.table, r.column) for r in ref_rules()}
    for t, cols in USER_REF_COLUMNS.items():
        for c in cols:
            assert (t, c) in covered
    unchecked = unchecked_soft_columns()
    assert unchecked and all("." in u for u in unchecked)  # the list exists and is shown in every report, so what is not checked is never silent
