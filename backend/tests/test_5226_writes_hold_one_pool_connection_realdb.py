"""story 5226 AC6 — the writes an agent makes all day hold one pooled connection at a time (migrated PG · the real app · the real `get_db` · an agent's real key).

Not a list of suspects: every write below is made on a request pool of ONE connection. A road that asks for a second one while it holds the first can only time out, and the pool remembers
who asked and from which line (the callers swallow that error — the answer still says 200). What is made by one step is what the next one changes.
"""
from __future__ import annotations

import contextlib

import pytest

from tests.test_5226_message_post_holds_one_pool_connection_realdb import _app_on_a_pool, _client, _settled, _world
from tests.test_5129_auth_never_holds_two_pool_connections_realdb import _REAL_DB_URL

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]


@pytest.fixture
def anyio_backend():
    return "asyncio"


@contextlib.asynccontextmanager
async def _agent_on_one_connection(only_asked: frozenset[str] = frozenset()):
    """→ (world, step): `step(name, method, path, body)` is one write by the agent's own key on a pool of ONE; leaving the block says which writes asked for a second connection — and which were
    refused (a refused write measured nothing). `only_asked`: the writes that wait for a person's approval (202) — the road up to the card is measured, what the person's press then does is not."""
    from app.services import pg_pubsub

    waited: dict[str, list[str]] = {}
    refused: dict[str, str] = {}
    asked: set[str] = set()
    async with _world() as w, _app_on_a_pool(1, 0) as pool, _client(w, person=False) as c:
        async def step(name: str, method: str, path: str, body: dict | None = None) -> dict:
            pool.timeouts.clear()
            answer = await c.request(method, f"/api/v2{path}", json=body, headers={"Authorization": f"Bearer {w.keys[0]}"})
            await _settled(pg_pubsub)
            if pool.timeouts:
                waited[name] = list(pool.timeouts)
            if answer.status_code >= 300:
                refused[name] = f"{answer.status_code} {answer.text[:300]}"
                return {}
            if answer.status_code == 202:
                asked.add(name)
            data = answer.json() if answer.content else {}
            return data.get("data", data) if isinstance(data, dict) else {}

        yield w, step
    told = [f"{k}: asked for a second connection while the request held the only one: {v}" for k, v in waited.items()] + [f"{k}: refused, so it measured nothing: {v}" for k, v in refused.items()]
    told += [f"{k}: {'only asked for an approval, the write itself was not measured' if k in asked else 'expected to ask for an approval, it did not'}" for k in sorted(asked ^ only_asked)]
    assert told == [], "\n" + "\n".join(told)


@pytest.mark.timeout(240)  # (every wait in vain is 3 s: a red run must live long enough to name them all)
async def test_every_everyday_write_of_an_agent_ends_on_a_pool_of_one_connection():
    async with _agent_on_one_connection() as (w, step):
        ids = {"project_id": str(w.project), "org_id": str(w.org)}
        me = str(w.agents[0].id)

        goal = await step("make a goal", "POST", "/goals", {**ids, "title": "G"})
        story = await step("make a story", "POST", "/stories", {**ids, "title": "S1", "epic_id": goal.get("id"), "assignee_id": me})
        other = await step("make a second story", "POST", "/stories", {**ids, "title": "S2"})
        sid = story.get("id")
        await step("change a story", "PATCH", f"/stories/{sid}", {"title": "S1b", "description": "words", "assignee_ids": [me, str(w.listener)]})
        for status in ("ready-for-dev", "in-progress", "in-review"):
            await step(f"story status {status}", "PATCH", f"/stories/{sid}/status", {"status": status})
        await step("comment on a story", "POST", f"/stories/{sid}/comments", {"content": "a comment"})
        task = await step("make a task", "POST", "/tasks", {"story_id": sid, "org_id": str(w.org), "title": "T", "assignee_id": me})
        for status in ("in-progress", "done"):
            await step(f"task status {status}", "PATCH", f"/tasks/{task.get('id')}", {"status": status})
        doc = await step("make a doc", "POST", "/docs", {**ids, "title": "D", "slug": "d-5226", "content": "one"})
        await step("change a doc", "PATCH", f"/docs/{doc.get('id')}", {"content": "one and two"})
        await step("comment on a doc", "POST", f"/docs/{doc.get('id')}/comments", {"content": "a comment"})
        link = await step("make a dependency", "POST", "/dependencies", {"from_id": other.get("id"), "to_id": sid, "dep_type": "blocks", "item_type": "story"})
        await step("change a dependency", "PATCH", f"/dependencies/{link.get('id')}", {"dep_type": "depends_on"})
        await step("change a goal", "PATCH", f"/goals/{goal.get('id')}", {"title": "Gb"})
        await step("when a goal is measured", "PATCH", f"/goals/{goal.get('id')}", {
            "metric_definition": {"metric": "signups", "source": "manual", "target": 100, "direction": "up"}, "measure_after": "2027-01-10T00:00:00Z"})
        await step("goal to done", "POST", f"/goals/{goal.get('id')}/transition", {"status": "done"})
        for change in ({"dep_type": "blocks"}, {"dep_type": "depends_on"}, {"dep_type": "blocks"}):
            await step(f"a dependency to {change['dep_type']}", "PATCH", f"/dependencies/{link.get('id')}", change)
        await step("delete a dependency", "DELETE", f"/dependencies/{link.get('id')}")


@pytest.mark.timeout(300)
async def test_every_other_write_of_the_agents_tools_ends_on_a_pool_of_one_connection():
    """the rest of what `sprintable_mcp` can write (sprints · meetings · hypotheses · retros · evidence · decisions · events · artifacts · watches · rooms · runs · hooks · deletions)"""
    import uuid

    from app.models.a2a_task import A2ATask
    from app.models.agent_watch import GithubPullRequest
    from app.models.member import Member
    from app.models.notification import Notification
    from app.models.project import OrgMember

    only_asked = frozenset({"end a sprint", "delete a sprint", "delete a meeting", "delete a pin", "a reward asked for", "delete a task", "delete a doc", "delete a story", "delete a goal"})
    async with _agent_on_one_connection(only_asked) as (w, step):
        ids = {"project_id": str(w.project), "org_id": str(w.org)}
        me, person = str(w.agents[0].id), str(w.person)
        asked = A2ATask(id=uuid.uuid4(), member_id=w.agents[0].id, state="TASK_STATE_WORKING")
        told = Notification(id=uuid.uuid4(), org_id=w.org, user_id=w.agents[0].id, type="info", title="N")
        async with w.Session() as s:  # the person owns the organisation and made the agent; and what only others would have put there: a request of another agent, a notice, a pull request
            (await s.get(Member, w.agents[0].id)).owner_member_id = w.person
            s.add_all([OrgMember(id=w.person, org_id=w.org, user_id=w.user, role="owner"), asked, told, GithubPullRequest(org_id=w.org, repo="a/b", number=1, state="open")])
            await s.commit()
        goal = (await step("make a goal", "POST", "/goals", {**ids, "title": "G"})).get("id")
        story = (await step("make a story", "POST", "/stories", {**ids, "title": "S", "epic_id": goal, "assignee_id": me})).get("id")
        doc = (await step("make a doc", "POST", "/docs", {**ids, "title": "D", "slug": "d2-5226", "content": "one"})).get("id")
        task = (await step("make a task", "POST", "/tasks", {"story_id": story, "org_id": str(w.org), "title": "T"})).get("id")

        sprint = (await step("make a sprint", "POST", "/sprints", {**ids, "title": "Sp", "start_date": "2026-12-01", "end_date": "2026-12-14"})).get("id")
        await step("change a sprint", "PATCH", f"/sprints/{sprint}", {"goal": "words"})
        await step("a story into the sprint", "PATCH", f"/stories/{story}", {"sprint_id": sprint})
        guess = (await step("make a hypothesis", "POST", "/hypotheses", {
            "project_id": str(w.project), "statement": "if A then B", "metric_definition": {"metric": "signups", "source": "manual", "target": 100, "direction": "up"},
            "measure_after": "2027-01-10T00:00:00Z", "owner_member_id": person,
        })).get("id")
        await step("change a hypothesis", "PATCH", f"/hypotheses/{guess}", {"statement": "if A then C"})
        await step("link a hypothesis", "POST", f"/hypotheses/{guess}/links", {"story_ids": [story], "sprint_id": sprint})
        await step("start a sprint", "POST", f"/sprints/{sprint}/activate")
        await step("end a sprint", "POST", f"/sprints/{sprint}/close")
        for n, last in (("a", "cancel"), ("b", "")):
            other = (await step(f"make sprint {n}", "POST", "/sprints", {**ids, "title": n})).get("id")
            await step(f"{last or 'delete'} a sprint", "POST" if last else "DELETE", f"/sprints/{other}" + (f"/{last}" if last else ""))

        meeting = (await step("make a meeting", "POST", "/meetings", {"project_id": str(w.project), "title": "M"})).get("id")
        await step("change a meeting", "PUT", f"/meetings/{meeting}", {"title": "Mb"})
        await step("delete a meeting", "DELETE", f"/meetings/{meeting}")
        await step("a standup", "POST", "/standups", {**ids, "author_id": me, "date": "2026-12-22", "done": "a", "plan": "b"})
        await step("a judgment", "POST", "/judgments", {"scope": "items", "kind": "judgment", "statement": "so", "work_item_ids": [story]})
        await step("evidence", "POST", "/evidence", {"work_item_id": story, "work_item_type": "story", "type": "url", "ref": "https://example.com/a"})

        await step("a hypothesis given up", "POST", f"/hypotheses/{guess}/transition", {"status": "killed"})
        retro = (await step("a retro", "POST", "/retros", {**ids, "title": "R"})).get("id")
        action = (await step("a retro action", "POST", f"/retros/{retro}/actions", {"title": "do", "assignee_id": me})).get("id")
        await step("a retro action done", "PATCH", f"/retros/{retro}/actions/{action}", {"status": "done"})
        await step("the retro of a sprint", "POST", "/retros/by-sprint", {"sprint_id": sprint})

        art = (await step("make an artifact", "POST", "/visual-artifacts", {"title": "A", "story_id": story, "nodes": [{"type": "text", "props": {}}]})).get("id")
        await step("change an artifact", "POST", f"/visual-artifacts/{art}/edit", {"operations": [{"op": "add", "type": "text", "props": {}}]})
        await step("comment on an artifact", "POST", f"/visual-artifacts/{art}/comments", {"content": "a comment"})
        pin = (await step("a pin on an artifact", "POST", f"/visual-artifacts/{art}/pins", {"anchor_type": "coord", "anchor_x": 0.5, "anchor_y": 0.5, "description": "here"})).get("id")
        await step("change a pin", "PATCH", f"/visual-artifacts/{art}/pins/{pin}", {"description": "there"})
        await step("delete a pin", "DELETE", f"/visual-artifacts/{art}/pins/{pin}")
        await step("a version of an artifact proposed as the one", "POST", f"/visual-artifacts/{art}/versions/1/canonicalize")
        await step("delete an artifact", "DELETE", f"/visual-artifacts/{art}")

        room = (await step("make a room", "POST", "/conversations", {"participant_ids": [person, me], "type": "group", "title": "Room", "project_id": str(w.project)})).get("id")
        await step("a message", "POST", f"/conversations/{room}/messages", {"content": "words", "mentioned_ids": [person]})
        await step("a message with a card", "POST", f"/conversations/{room}/messages", {"content": "w", "blocks": [{"type": "header", "text": "H"}]})
        await step("a card", "POST", f"/conversations/{room}/card", {"kind": "story", "ref": story})
        block = (await step("a message to change", "POST", f"/conversations/{room}/messages", {"content": "w", "blocks": [{"type": "header", "text": "H"}]})).get("id")
        await step("change a message's card", "PATCH", f"/conversations/{room}/messages/{block}", {"blocks": [{"type": "header", "text": "Hb"}]})
        gate = (await step("a decision asked", "POST", "/gates/decisions", {"question": "A or B?", "assumption": "A", "options": ["A", "B"], "approver_member_id": person, "related_work_item_type": "story", "related_work_item_id": story})).get("id")
        await step("an event published", "POST", "/events/publish", {
            "definition_key": "preset.work.status_changed", "payload": {"work_item_type": "story", "work_item_id": story, "from_status": "backlog", "to_status": "in-progress"}})

        await step("events seen", "POST", "/agent/events/ack", {"seq": 1})
        await step("the story taken", "POST", f"/team-members/{me}/claim", {"story_id": story})
        await step("files locked", "POST", f"/team-members/{me}/file-lock", {"file_paths": ["a.py"], "story_id": story})
        await step("files unlocked", "POST", f"/team-members/{me}/file-unlock", {"file_paths": ["a.py"]})
        await step("the story given back", "POST", f"/team-members/{me}/unclaim")
        await step("a doc for approval", "POST", f"/docs/{doc}/transition", {"status": "pending", "approver_member_id": person})
        await step("a doc as a story's concept", "POST", f"/docs/{doc}/concept-approval", {"work_item_id": story, "work_item_type": "story", "approver_member_id": person})
        await step("another agent's request waits for a gate", "POST", f"/a2a/tasks/{asked.id}/link-gate", {"gate_id": gate})
        await step("one notification read", "PATCH", f"/notifications/{told.id}/read")
        await step("a person blocked", "POST", "/user-blocks", {"blocked_member_id": str(w.listener)})
        await step("a person unblocked", "DELETE", f"/user-blocks/{w.listener}")
        await step("a reward asked for", "POST", "/rewards", {"project_id": str(w.project), "member_id": person, "amount": 1, "reason": "r", "granted_by": me})
        await step("a site post drafted", "POST", f"/organizations/{w.org}/site-posts/drafts", {"work_item_id": story, "title": "P", "slug": "p-5226", "lang": "en", "summary": "s", "body_md": "words"})
        watch = (await step("a watch", "POST", "/watches", {"condition": "github.pr_merged", "target": {"repo": "a/b", "pr": 1}})).get("id")
        await step("a watch ended", "DELETE", f"/watches/{watch}")
        hook = (await step("a webhook", "PUT", "/webhooks/config", {"member_id": me, "url": "https://example.com/hook", "events": ["story.updated"]})).get("id")
        await step("a webhook removed", "DELETE", f"/webhooks/config?id={hook}")
        await step("the project I start in", "PATCH", "/auth/me/default-project", {"project_id": str(w.project)})

        run = (await step("an agent run", "POST", "/agent-runs", {"agent_id": me, "project_id": str(w.project), "status": "running", "story_id": story})).get("id")
        await step("an agent run ends", "PATCH", f"/agent-runs/{run}", {"status": "completed"})
        await step("heartbeat", "PATCH", f"/team-members/{me}/heartbeat", {})
        await step("all notifications read", "PATCH", "/notifications/mark-all-read")

        for what, path in (("task", f"/tasks/{task}"), ("doc", f"/docs/{doc}"), ("story", f"/stories/{story}"), ("goal", f"/goals/{goal}")):
            await step(f"delete a {what}", "DELETE", path)


async def test_attention_changed_is_sent_after_the_commit_only_and_changes_that_wait_share_one(monkeypatch):
    """Nothing before the commit, nothing at all after a rollback, and changes committed while a notice of the same organisation still waits for its turn are told by that one."""
    import asyncio

    from sqlalchemy import text

    from app.core.database import async_session_factory
    from app.services import attention_events, pg_pubsub

    sent: list[str] = []
    hold = asyncio.Event()

    async def push(org_id: str, event_type: str, data: dict, **_kw) -> None:
        sent.append(org_id)
        await hold.wait()

    monkeypatch.setattr("app.routers.events.push_to_org_members", push)

    async def change(org: str, *, commit: bool = True) -> None:
        async with async_session_factory() as s:
            await s.execute(text("SELECT 1"))
            attention_events.notify_attention_changed_after_commit(s, org)
            await asyncio.sleep(0)
            before.append(list(sent))
            await (s.commit() if commit else s.rollback())

    before: list[list[str]] = []
    await change("rolled-back", commit=False)
    await asyncio.sleep(0.05)
    assert sent == []
    await change("a")
    await asyncio.sleep(0.05)
    assert before == [[], []] and sent == ["a"]  # the first one is being sent now, and is held there
    for org in ("a", "a", "b", "a"):
        await change(org)
    await asyncio.sleep(0.05)
    assert sent == ["a"]  # one at a time
    hold.set()
    await _settled(pg_pubsub)
    assert sent == ["a", "a", "b"]  # the change after the first had begun is told again — once, not three times
    assert attention_events._announce_waiting == set()



@pytest.mark.parametrize("change", ["a story's status", "a goal's status", "a blocking dependency", "when a goal is measured"])
async def test_a_real_request_tells_attention_changed_once_its_change_can_be_read(monkeypatch, change):
    """The request itself, from the agent's key to the notice: it goes out, and at that moment another connection already reads what changed."""
    from sqlalchemy import text

    from app.routers import events
    from app.services import pg_pubsub

    async with _world() as w, _app_on_a_pool(3, 1), _client(w, person=False) as c:
        ids = {"project_id": str(w.project), "org_id": str(w.org)}

        async def ask(method: str, path: str, body: dict) -> dict:
            answer = await c.request(method, f"/api/v2{path}", json=body, headers={"Authorization": f"Bearer {w.keys[0]}"})
            assert answer.status_code < 300, answer.text[:300]
            data = answer.json()
            return data.get("data", data)

        goal = (await ask("POST", "/goals", {**ids, "title": "G"}))["id"]
        story, other = [(await ask("POST", "/stories", {**ids, "title": n}))["id"] for n in ("S1", "S2")]
        method, path, body, read, value = {
            "a story's status": ("PATCH", f"/stories/{story}/status", {"status": "ready-for-dev"}, f"SELECT status FROM stories WHERE id = '{story}'", "ready-for-dev"),
            "a goal's status": ("POST", f"/goals/{goal}/transition", {"status": "done"}, f"SELECT status FROM goals WHERE id = '{goal}'", "done"),
            "a blocking dependency": ("POST", "/dependencies", {"from_id": other, "to_id": story, "dep_type": "blocks", "item_type": "story"},
                                      f"SELECT dep_type FROM item_dependency WHERE from_id = '{other}'", "blocks"),
            "when a goal is measured": ("PATCH", f"/goals/{goal}", {"metric_definition": {"metric": "signups", "source": "manual", "target": 100, "direction": "up"}, "measure_after": "2027-01-10T00:00:00Z"},
                                        f"SELECT to_char(measure_after AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM goals WHERE id = '{goal}'", "2027-01-10"),
        }[change]
        await _settled(pg_pubsub)
        told: list[tuple[str, str | None]] = []

        async def _tell(org_id, event_type, data, *, member_ids=None):
            if event_type == "attention.changed":
                async with w.Session() as s:  # another connection: it sees only what is committed
                    told.append((org_id, (await s.execute(text(read))).scalar_one_or_none()))

        monkeypatch.setattr(events, "push_to_org_members", _tell)
        await ask(method, path, body)
        await _settled(pg_pubsub)
    assert told == [(str(w.org), value)]


# ── the one connection outside the pools ───────────────────────────────────────────────────────────

async def test_the_connection_outside_the_pools_is_opened_with_the_pools_own_settings():
    """Every setting a pooled session was given by its client is there, with the same value — the settings here are ones only `like` knows."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core import database
    from tests.test_5129_auth_never_holds_two_pool_connections_realdb import _async_url

    given = {"application_name": "t5226-like", "idle_in_transaction_session_timeout": "54321", "statement_timeout": "43210", "search_path": "public,pg_catalog"}
    of_the_test = create_async_engine(_async_url(), pool_size=1, max_overflow=0, hide_parameters=True, connect_args={"server_settings": given})
    ask = text("SELECT name, setting FROM pg_settings WHERE source = 'client' ORDER BY name")

    async def settings_of(engine) -> dict[str, str]:
        async with engine.connect() as conn:
            return {n: v for n, v in (await conn.execute(ask)).all()}

    for like in (of_the_test, database.engine, database.worker_engine):
        apart = database.engine_outside_the_pools(like)
        try:
            pooled = await settings_of(like)
            assert pooled and await settings_of(apart) == pooled
            if like is of_the_test:
                assert given.items() <= pooled.items()  # (what the comparison stands on)
            assert apart.sync_engine.hide_parameters is like.sync_engine.hide_parameters
        finally:
            await apart.dispose()
            await like.dispose()


@pytest.mark.parametrize("how", ["it is refused", "its caller is cancelled"])
async def test_the_publishers_own_connection_is_closed_when_its_transaction_fails(how, monkeypatch):
    import asyncio
    import uuid

    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core import database
    from app.routers import events
    from tests.test_5129_auth_never_holds_two_pool_connections_realdb import _async_url

    # every engine it makes stays referenced to the end: a connection that was merely left behind would otherwise be closed by the garbage collector, and look closed here
    made = []
    make = database.engine_outside_the_pools
    monkeypatch.setattr(database, "engine_outside_the_pools", lambda like: made.append(make(like)) or made[-1])

    name = f"t5226-{uuid.uuid4().hex[:8]}"
    like = create_async_engine(_async_url(), pool_size=1, max_overflow=0, connect_args={"server_settings": {"application_name": name}})

    async with _world() as w, w.Session() as eyes:
        async def open_now() -> int:
            await eyes.rollback()
            return (await eyes.execute(text("SELECT count(*) FROM pg_stat_activity WHERE application_name = :n"), {"n": name})).scalar_one()

        async def until(n: int) -> None:
            async with asyncio.timeout(10):
                while await open_now() != n:
                    await asyncio.sleep(0.02)

        if how == "it is refused":
            with pytest.raises(DBAPIError):  # a project that does not exist
                await events._create_system_publisher_apart(like, w.org, uuid.uuid4())
        else:
            async with w.Session() as holder:  # it stands in the middle of its transaction, waiting for this row, when the cancellation comes
                await holder.execute(text("SELECT id FROM organizations WHERE id = :o FOR UPDATE"), {"o": w.org})
                call = asyncio.create_task(events._create_system_publisher_apart(like, w.org, w.project))
                await until(1)
                call.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await call
        await until(0)
        assert len(made) == 1
        assert like.sync_engine.pool.checkedout() == 0 and like.sync_engine.pool.checkedin() == 0, "it never touched the caller's pool"
    await like.dispose()
