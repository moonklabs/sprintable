"""story 5120 — the routes whose work is ONE long statement (or a bulk of them) lift the request statement limit FIRST (`lift_statement_timeout`) — read from the routes' own source order, so it needs no database.

A person's request path has a 30 s statement limit (`database.apply_request_statement_timeout`). These are the person-started operations whose single statement may legitimately run longer — deleting a whole
organisation or closing an account (one `DELETE FROM organizations` cascading to every row), deleting a whole project, removing a member (their setups and records), a batch of up to 200 agents, an organisation's
stale-event cleanup. A route that forgets the lift is cut at 30 s and rolled back."""
from __future__ import annotations

import importlib
import inspect

import pytest


def test_the_organisation_deleting_routes_lift_the_limit_before_the_cascading_delete():
    """the two routes that delete a whole organisation (the owner's `DELETE /organizations/{id}` and the account closure) call `lift_statement_timeout` BEFORE the repository's delete"""
    import inspect

    from app.routers import account, organizations

    org_src = inspect.getsource(organizations.delete_organization)
    assert org_src.index("lift_statement_timeout(session)") < org_src.index("repo.delete_by_user("), "organisation delete: lift first"
    acc_src = inspect.getsource(account.delete_account)
    assert acc_src.index("lift_statement_timeout(session)") < acc_src.index("repo.delete_for_account_closure("), "account closure: lift first"




@pytest.mark.parametrize("module, function, session_name, long_call", [
    ("app.routers.projects", "delete_project", "session", "repo.delete("),
    ("app.routers.org_members", "delete_org_member", "session", "close_setups_of_removed_member("),
    ("app.routers.agent_retire", "retire_inactive_agents", "session", "agent_retire.retire_inactive("),
    ("app.routers.events", "expire_stale_events", "db", "expire_stale_events_core("),
])
def test_the_other_bulk_delete_routes_lift_the_limit_before_their_long_statement(module, function, session_name, long_call):
    """the routes a person starts whose work is a bulk delete / update of many rows (a whole project, a removed member's records, a batch of 200 agents, an organisation's stale events) lift the request limit FIRST"""
    import importlib
    import inspect

    fn = getattr(importlib.import_module(module), function)
    src = inspect.getsource(fn)
    marker = f"lift_statement_timeout({session_name})"
    assert marker in src, f"{module}.{function} does not lift the statement limit"
    assert src.index(marker) < src.index(long_call), f"{module}.{function}: the lift must come BEFORE {long_call}"
