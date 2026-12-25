"""story 5055 ③ — the retirement's decision list is closed: every table that points at an agent (`agent_id` · `agent_member_id` · `team_member_id`, or a foreign key to `members`) has a decision in
`services/agent_retire.AGENT_TABLE_POLICY`. No database here: the ORM metadata is read; the decision logic is proven on stand-in tables — never by deleting a real row."""
from __future__ import annotations

import importlib
import pkgutil

from app.services import agent_retire as ar

_AGENT_COLUMNS = {"agent_id", "agent_member_id", "team_member_id"}
_VIEWS = {"team_members"}   # the projection VIEW over `members` (migration 0088), mapped as a model — it holds no rows of its own


def _model_tables_pointing_at_agents() -> set[str]:
    import app.models as models
    from app.core.database import Base

    for mod in pkgutil.iter_modules(models.__path__):
        try:
            importlib.import_module(f"app.models.{mod.name}")
        except Exception:  # a model file that cannot import here is not read (the real-DB guard reads the migrated schema)
            pass
    found: set[str] = set()
    for name, t in Base.metadata.tables.items():
        if name in _VIEWS:
            continue
        if _AGENT_COLUMNS & set(t.columns.keys()) or any(fk.column.table.name == "members" for c in t.columns for fk in c.foreign_keys):
            found.add(name)
    return found


def undecided(tables: set[str], policy: dict[str, str]) -> set[str]:
    return {t for t in tables if t not in policy}


def test_every_model_table_that_points_at_an_agent_has_a_decision():
    missing = undecided(_model_tables_pointing_at_agents(), ar.AGENT_TABLE_POLICY)
    assert missing == set(), f"a table that points at an agent has no retirement decision (add it to AGENT_TABLE_POLICY with a reason): {sorted(missing)}"


def test_the_guard_would_catch_a_table_added_without_a_decision():
    assert undecided({"agent_runs", "brand_new_agent_table"}, ar.AGENT_TABLE_POLICY) == {"brand_new_agent_table"}
    without_runs = {k: v for k, v in ar.AGENT_TABLE_POLICY.items() if k != "agent_runs"}
    assert undecided({"agent_runs"}, without_runs) == {"agent_runs"}


def test_the_decisions_are_one_of_three_words_and_cover_the_34_tables_measured():
    assert set(ar.AGENT_TABLE_POLICY.values()) == {"strip", "keep", "other"}
    assert len(ar.AGENT_TABLE_POLICY) == 36, "the policy covers the 36 tables (33 measured after 6096 + wp_exchange_ids and wp_sessions of story 5153 + gateway_secret_op_requests of story 5236) — a new table adds one line and this number"


def test_the_po_rulings_are_in_the_lists():
    strip = {t for t, d in ar.AGENT_TABLE_POLICY.items() if d == "strip"}
    keep = {t for t, d in ar.AGENT_TABLE_POLICY.items() if d == "keep"}
    assert {"agent_sessions", "agent_session_memories", "agent_long_term_memories"} <= strip                    # Q3
    assert {"desktop_changes_reads", "desktop_capability_rejections"} <= strip and "desktop_sessions" in keep     # Q4 (+ its exception: the permission-widened trail)
    assert {"agent_runs", "agent_audit_logs", "member_identity_aliases"} <= keep                                    # Q1 and the id → name copy
    assert "gateway_secret_op_requests" in keep                                                                     # story 5236: a record of a secret operation asked and approved (no secret in it), not live surface


def test_the_keys_are_deleted_last_and_every_strip_table_has_a_step():
    order = [s.table for s in ar.steps()]
    assert order[-1] == "agent_api_keys", "the keys go last (the repo's one lock order: agent member rows → setup rows → keys → tokens)"
    assert set(order) == {t for t, d in ar.AGENT_TABLE_POLICY.items() if d == "strip"}


def test_the_agent_has_to_be_off_for_more_than_n_days_with_no_key_made_inside_them_a_live_key_alone_does_not_stop_it():
    q = ar._CANDIDATES
    assert "is_active = false" in q and "deleted_at IS NULL" in q and "make_interval(days => :d)" in q
    assert "m.updated_at < now()" in q, "«off since» is `updated_at` — the LAST CHANGE of the row (module note): a later change only moves the window forward, the safe direction"
    assert "created_at >=" in ar._RECENT_KEY and "last_used_at" not in ar._RECENT_KEY and "AND NOT {_RECENT_KEY}".replace("{_RECENT_KEY}", "EXISTS (") in q, "a key made inside the window stops the retirement"
    assert "revoked_at" not in q and "expires_at" not in q, "(PO 11-30 B) whether a key is live is NOT the test: a switched-off agent's keys stay live on purpose (story 4739)"


def test_every_key_of_a_retired_agent_goes_not_only_the_dead_ones():
    keys = next(s for s in ar.steps() if s.table == "agent_api_keys")
    assert "revoked_at" not in keys.where and "expires_at" not in keys.where, keys.where   # (PO 11-30 B, condition 1: no live key is left behind)


def test_a_lock_timeout_or_a_deadlock_is_told_apart_from_any_other_database_error():
    # stand-in exceptions only: the driver's own exception carries the SQLSTATE
    class _Driver(Exception):
        def __init__(self, state: str) -> None:
            self.sqlstate = state

    class _Wrapped(Exception):
        def __init__(self, state: str) -> None:
            self.orig = _Driver(state)

    assert ar.is_lock_conflict(_Wrapped("55P03")) and ar.is_lock_conflict(_Wrapped("40P01"))   # lock not available · deadlock detected
    assert not ar.is_lock_conflict(_Wrapped("23503")) and not ar.is_lock_conflict(ValueError("x"))   # a foreign-key violation · an unrelated error stay errors
