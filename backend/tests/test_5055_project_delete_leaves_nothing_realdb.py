"""story 5055 — deleting a project removes what hangs on it, in the same transaction; what is kept is kept on purpose (services/project_purge.py). Real database, the real route.

Measured before this story (11-28): the project row went, its stories · tasks · documents … (no foreign key) stayed as invisible orphans while the approval card said they go away.
"""
from __future__ import annotations

import uuid

import pytest

from tests.test_5041_agent_action_realdb import (  # the same seed and «who makes the next call» as the approval-flow tests
    _REAL_DB_URL,
    _act_as,
    _client_for,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _seed,
    _session_factory,
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


async def _count(Session, sql, **params):
    from sqlalchemy import text

    async with Session() as s:
        return (await s.execute(text(sql), params)).scalar_one()


async def _hang_rows_on(Session, d, project_id, *, tag):
    """rows in the tables a person fills — through the models (their own required columns) — all pointing at `project_id`; returns the story ids"""
    from app.models.activity_log import ActivityLog
    from app.models.agent_run import AgentRun
    from app.models.conversation import Conversation
    from app.models.dependency import ItemDependency
    from app.models.doc import Doc
    from app.models.hitl import HitlRequest
    from app.models.label import ItemLabel
    from app.models.pm import Goal, Sprint, Story, Task
    from app.models.retro import RetroAction, RetroItem, RetroSession, RetroVote
    from app.models.webhook_config import WebhookConfig

    org = d["org_id"]
    async with Session() as s:
        a = Story(id=uuid.uuid4(), org_id=org, project_id=project_id, title=f"{tag} story a", status="backlog")
        b = Story(id=uuid.uuid4(), org_id=org, project_id=project_id, title=f"{tag} story b", status="backlog")
        sprint = Sprint(id=uuid.uuid4(), org_id=org, project_id=project_id, title=f"{tag} sprint", status="planning")
        goal = Goal(id=uuid.uuid4(), org_id=org, project_id=project_id, title=f"{tag} goal")
        doc = Doc(id=uuid.uuid4(), org_id=org, project_id=project_id, title=f"{tag} doc", slug=f"{tag}-{uuid.uuid4().hex[:8]}")
        s.add_all([a, b, sprint, goal, doc])
        await s.commit()
        rs = RetroSession(id=uuid.uuid4(), org_id=org, project_id=project_id, title=f"{tag} retro")
        s.add(rs)
        await s.commit()
        item = RetroItem(id=uuid.uuid4(), session_id=rs.id, category="good", text="x")
        s.add_all([
            Task(id=uuid.uuid4(), org_id=org, story_id=a.id, title=f"{tag} task", status="todo"),
            ItemLabel(id=uuid.uuid4(), org_id=org, label_id=uuid.uuid4(), item_id=a.id, item_type="story"),
            ItemLabel(id=uuid.uuid4(), org_id=org, label_id=uuid.uuid4(), item_id=sprint.id, item_type="sprint"),
            ItemDependency(id=uuid.uuid4(), org_id=org, from_id=a.id, to_id=b.id, dep_type="blocks", item_type="story"),
            item, RetroAction(id=uuid.uuid4(), session_id=rs.id, title="act"),
        ])
        await s.commit()
        s.add(RetroVote(id=uuid.uuid4(), item_id=item.id, voter_id=uuid.uuid4()))
        s.add(WebhookConfig(id=uuid.uuid4(), org_id=org, member_id=d["agent_id"], project_id=project_id, url="https://example.test/hook", events=["x"]))
        s.add(HitlRequest(id=uuid.uuid4(), org_id=org, project_id=project_id, agent_id=d["agent_id"], title="t", prompt="p", requested_for=d["agent_id"], request_type="approval"))
        # kept on purpose: a record, a run, a room
        s.add(ActivityLog(id=uuid.uuid4(), org_id=org, project_id=project_id, actor_type="agent", action=f"{tag}.did"))
        s.add(AgentRun(id=uuid.uuid4(), org_id=org, project_id=project_id, agent_id=d["agent_id"]))
        s.add(Conversation(id=uuid.uuid4(), org_id=org, project_id=project_id, type="group", title=f"{tag} room"))
        await s.commit()
        return [a.id, b.id]


async def _rows_for(Session, project_id):
    """per purged table (hidden children included): how many rows still point at this project — the SAME statements the plan counts"""
    from app.services import project_purge as pp

    async with Session() as s:
        return await pp.plan(s, project_id)


@pytest.mark.anyio
async def test_after_a_project_is_deleted_no_purged_row_points_at_it_and_the_other_project_is_untouched():
    from app.main import app

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
            from app.models.project import Project

            other = Project(id=uuid.uuid4(), org_id=d["org_id"], name="The other project")
            s.add(other)
            await s.commit()
        mine = await _hang_rows_on(Session, d, d["project_id"], tag="mine")
        theirs = await _hang_rows_on(Session, d, other.id, tag="other")
        # a dependency across projects: a story of this project blocks a story of the other one — deleting THIS project's story removes the row, the same as deleting that one story does (routers/stories.py →
        # DependencyRepository.delete_by_item removes a row when EITHER end is the item); keeping it would leave the other project's story pointing at a story that no longer exists
        from app.models.dependency import ItemDependency

        async with Session() as s:
            s.add(ItemDependency(id=uuid.uuid4(), org_id=d["org_id"], from_id=mine[0], to_id=theirs[0], dep_type="blocks", item_type="story"))
            await s.commit()
        before = await _rows_for(Session, d["project_id"])
        assert before.get("stories", 0) >= 4 and before.get("tasks", 0) >= 2 and before.get("item_label") == 2 and before.get("retro_votes") == 1, before  # RED today: nothing of this is removed
        other_before = await _rows_for(Session, other.id)

        await _act_as(app, Session, d["admin_user"], d["org_id"])
        async with _client_for(app) as c:
            r = await c.delete(f"/api/v2/projects/{d['project_id']}")
        assert r.status_code == 200, r.text

        assert await _rows_for(Session, d["project_id"]) == {}, "nothing of a purged table may still point at the deleted project"
        assert await _count(Session, "SELECT count(*) FROM projects WHERE id = :p", p=d["project_id"]) == 0
        for sid in mine:
            assert await _count(Session, "SELECT count(*) FROM stories WHERE id = :i", i=sid) == 0
        assert await _count(Session, "SELECT count(*) FROM tasks t WHERE t.story_id = ANY(CAST(:ids AS uuid[]))", ids=mine) == 0
        assert await _count(Session, "SELECT count(*) FROM retro_votes") == 1, "the other project's retro vote stays (only this project's went)"
        # the other project is exactly as it was
        # exactly one thing of the other project changed: the dependency row that pointed at the deleted project's story (asserted just below)
        assert await _rows_for(Session, other.id) == {**other_before, "item_dependency": other_before["item_dependency"] - 1}
        for sid in theirs:
            assert await _count(Session, "SELECT count(*) FROM stories WHERE id = :i", i=sid) == 1
        assert await _count(Session, "SELECT count(*) FROM item_dependency WHERE from_id = :f OR to_id = :f", f=mine[0]) == 0, "a dependency that touches a deleted story goes (also when the other end is another project's)"
        assert await _count(Session, "SELECT count(*) FROM stories WHERE id = :i", i=theirs[0]) == 1
        # kept on purpose: the record and the run still say what happened; the room stays with no project
        assert await _count(Session, "SELECT count(*) FROM activity_logs WHERE project_id = :p AND action = 'mine.did'", p=d["project_id"]) == 1
        assert await _count(Session, "SELECT count(*) FROM agent_runs WHERE project_id = :p", p=d["project_id"]) == 1
        assert await _count(Session, "SELECT count(*) FROM conversations WHERE org_id = :o AND project_id IS NULL AND title = 'mine room'", o=d["org_id"]) == 1
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.anyio
async def test_the_plan_counts_exactly_what_the_purge_deletes():
    from app.services import project_purge as pp

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        await _hang_rows_on(Session, d, d["project_id"], tag="plan")
        async with Session() as s:
            planned = await pp.plan(s, d["project_id"])
            lost = await pp.purge(s, d["project_id"])
            await s.commit()
        assert planned and planned == lost, (planned, lost)
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_every_table_with_a_project_id_column_in_the_migrated_schema_has_a_decision_and_the_decision_matches_its_foreign_key():
    from sqlalchemy import text

    from app.services import project_purge as pp

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            cols = {r[0] for r in (await s.execute(text("SELECT table_name FROM information_schema.columns WHERE column_name = 'project_id' AND table_schema = 'public'"))).all()}
            views = {r[0] for r in (await s.execute(text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type <> 'BASE TABLE'"))).all()}
            rules = {}
            for t, rule in (await s.execute(text(
                """SELECT k.table_name, rc.delete_rule FROM information_schema.key_column_usage k
                   JOIN information_schema.referential_constraints rc ON rc.constraint_name = k.constraint_name
                   JOIN information_schema.constraint_column_usage u ON u.constraint_name = rc.constraint_name
                   WHERE k.column_name = 'project_id' AND u.table_name = 'projects'"""))).all():
                rules[t] = rule
        tables = cols - views
        assert tables - set(pp.PROJECT_TABLE_POLICY) == set(), f"no decision for: {sorted(tables - set(pp.PROJECT_TABLE_POLICY))}"
        assert set(pp.PROJECT_TABLE_POLICY) - tables == set(), f"a decision for a table that has no project_id column: {sorted(set(pp.PROJECT_TABLE_POLICY) - tables)}"
        for t, decision in pp.PROJECT_TABLE_POLICY.items():
            if decision == "fk":
                assert rules.get(t) == "CASCADE", t
            elif decision == "detach":
                assert rules.get(t) == "SET NULL", t
            else:
                assert t not in rules, f"{t} has a foreign key to projects ({rules[t]}) — it is not a `{decision}` table any more; decide again"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_every_statement_of_the_purge_runs_on_the_real_schema():
    """each step names a real table and real columns: the plan (SELECT count) and the purge (DELETE) of a project with nothing in it must both run without a database error"""
    from app.services import project_purge as pp

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
            from app.models.project import Project

            empty = Project(id=uuid.uuid4(), org_id=d["org_id"], name="Empty project")
            s.add(empty)
            await s.commit()
        async with Session() as s:
            assert await pp.plan(s, empty.id) == {}
            assert await pp.purge(s, empty.id) == {}
            await s.rollback()
    finally:
        await engine.dispose()
