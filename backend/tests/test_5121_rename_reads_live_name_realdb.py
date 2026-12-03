"""story 5121 — rename an agent and what a person reads names it by the NEW name: the bell (title · event.sender_name) and the activity stream (sender.name · sender_name · summary head).

The census of the old code (AC0 · `~/.sprintable-shared/mirko/5121/ac0/ac0.md`): the chat list / room messages / room detail / activity logs read the member and already showed the new name; the bell and the activity
stream gave the name kept when the row was written. Here the same flow on a real database asserts the new name, plus the shapes the reader must leave alone (a row it does not know · a sender it cannot find · a
member of another organization · a member with no name)."""
from __future__ import annotations

import uuid

import pytest

from tests.test_3106_message_sender_runtime_type_realdb import _REAL_DB_URL, _client_for, _session_factory, _setup

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="a real PG is needed"),
    pytest.mark.anyio,
]

OLD = "Zorblax"
NEW = "Quintessa"


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


class _World:
    """a person (org owner) and an agent called OLD in one room; `as_(who)` switches who the next request is made as"""

    def __init__(self, Session, org, user, human, agent, conv):
        self.Session, self.org, self.user, self.human, self.agent, self.conv = Session, org, user, human, agent, conv

    def as_(self, app, who):
        from app.dependencies.auth import AuthContext, get_current_user

        if who == "human":
            ctx = AuthContext(user_id=str(self.user.id), email="human@test", claims={"app_metadata": {"org_id": str(self.org.id)}})
        else:
            ctx = AuthContext(user_id=str(self.agent.id), email=None, claims={"app_metadata": {"org_id": str(self.org.id), "api_key_id": str(uuid.uuid4())}})
        app.dependency_overrides[get_current_user] = lambda: ctx


async def _build():
    from sqlalchemy import select, update

    from app.models.member import Member
    from app.models.project import OrgMember
    from app.models.project_access import ProjectAccess

    engine, Session = await _session_factory()
    async with Session() as s:
        org, project, human, user, agent, conv = await _setup(s)
        await s.execute(update(Member).where(Member.id == agent.id).values(name=OLD))
        await s.execute(update(ProjectAccess).where(ProjectAccess.member_id == human.id).values(role="admin"))
        if (await s.execute(select(OrgMember.id).where(OrgMember.org_id == org.id, OrgMember.user_id == user.id))).first() is None:
            s.add(OrgMember(org_id=org.id, user_id=user.id, role="owner"))
        await s.commit()
    return engine, _World(Session, org, user, human, agent, conv)


async def _run(body):
    """build the world, give `body(app, world, client)` a client, always clean up"""
    from app.main import app
    from tests.conftest import override_db_and_read

    engine, w = await _build()
    try:
        async def _db():
            async with w.Session() as s:
                try:
                    yield s
                    await s.commit()
                except Exception:
                    await s.rollback()
                    raise

        override_db_and_read(app, _db)
        async with _client_for(app) as c:
            await body(app, w, c)
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


async def _talk_then_rename(app, w, c):
    """the person mentions the agent · the agent mentions the person and then writes a plain line — then the person renames the agent through the product's own route"""
    base = f"/api/v2/conversations/{w.conv.id}"
    w.as_(app, "human")
    assert (await c.post(f"{base}/messages", json={"content": "a line from the person", "mentioned_ids": [str(w.agent.id)]})).status_code == 201
    w.as_(app, "agent")
    assert (await c.post(f"{base}/messages", json={"content": "hello person", "mentioned_ids": [str(w.human.id)]})).status_code == 201
    assert (await c.post(f"{base}/messages", json={"content": "a plain line from the agent"})).status_code == 201
    w.as_(app, "human")
    assert (await c.patch(f"/api/v2/team-members/{w.agent.id}", json={"name": NEW})).status_code == 200


def _bell_rows(resp):
    assert resp.status_code == 200, resp.text[:300]
    return resp.json()["data"]


async def test_the_bell_names_the_sender_by_the_current_name():
    async def body(app, w, c):
        await _talk_then_rename(app, w, c)
        rows = _bell_rows(await c.get("/api/v2/notifications"))
        kinds = {r["type"]: r for r in rows}
        assert kinds["conversation.mention"]["title"] == f"{NEW}님이 나를 멘션했어요"
        assert kinds["conversation.message"]["title"] == f"{NEW}님의 새 메시지"
        for r in rows:
            assert OLD not in str(r), r
            if r["type"] in ("conversation.mention", "conversation.message"):
                assert r["event"]["sender_name"] == NEW and r["event"]["message_id"]  # the card's other keys are as they were
    await _run(body)


async def test_the_activity_stream_names_the_sender_by_the_current_name():
    async def body(app, w, c):
        await _talk_then_rename(app, w, c)
        r = await c.get("/api/v2/activity-stream")
        import re as _re
        assert r.status_code == 200 and OLD not in r.text, [m for m in _re.findall(r'.{140}Zorblax.{80}', r.text)][:2]
        mine = [i for i in r.json()["items"] if isinstance(i["payload"].get("sender"), dict) and i["payload"]["sender"]["id"] == str(w.agent.id)]
        assert mine, "the agent's lines are in the stream"
        for i in mine:
            assert i["payload"]["sender"]["name"] == NEW
            assert i["payload"]["summary"].startswith(f"{NEW}: "), i["payload"]["summary"]  # only the name at the head changed — the words are the words
            assert i["payload"]["content"] in ("hello person", "a plain line from the agent")
    await _run(body)


async def test_the_event_based_bell_the_inbox_reads_names_the_sender_by_the_current_name():
    """the web inbox reads GET /api/v2/event-notifications (events rows with the kept message payload), not only /notifications — codex found it after the census had missed it"""
    async def body(app, w, c):
        await _talk_then_rename(app, w, c)
        r = await c.get("/api/v2/event-notifications")
        assert r.status_code == 200 and OLD not in r.text, r.text[:300]
        rows = r.json()
        assert rows and any(NEW in str(x["payload"]) for x in rows), "the agent's lines are in the person's event bell under the new name"
        first = next(x for x in rows if NEW in str(x["payload"]))
        marked = await c.patch(f"/api/v2/event-notifications/{first['id']}/read")  # the answer of «mark read» too
        assert marked.status_code == 200 and OLD not in marked.text and NEW in marked.text, marked.text[:300]
        stored = _bell_rows(await c.get("/api/v2/notifications"))
        one = await c.patch(f"/api/v2/notifications/{stored[0]['id']}/read")
        assert one.status_code == 200 and OLD not in one.text, one.text[:300]
    await _run(body)


async def test_a_line_written_while_the_sender_had_no_name_gets_the_new_name_at_its_head():
    """`_build_message_summary` heads such a line with «Someone: …»; the member is named later → the stream says «{name}: …», not «Someone: …» next to sender.name {name}"""
    from sqlalchemy import update

    from app.models.member import Member

    async def body(app, w, c):
        async with w.Session() as s:
            await s.execute(update(Member).where(Member.id == w.agent.id).values(name=None))
            await s.commit()
        base = f"/api/v2/conversations/{w.conv.id}"
        w.as_(app, "agent")
        sent = await c.post(f"{base}/messages", json={"content": "written without a name"})
        assert sent.status_code == 201, sent.text[:200]
        w.as_(app, "human")
        assert (await c.patch(f"/api/v2/team-members/{w.agent.id}", json={"name": NEW})).status_code == 200
        r = await c.get("/api/v2/activity-stream")
        mine = [i for i in r.json()["items"] if isinstance(i["payload"].get("sender"), dict) and i["payload"]["sender"].get("id") == str(w.agent.id)]
        assert mine and all(i["payload"]["summary"].startswith(f"{NEW}: ") for i in mine), [i["payload"].get("summary") for i in mine]
    await _run(body)


def test_the_summary_head_is_replaced_only_where_the_old_name_stands():
    from app.services.live_names import _renamed_summary as f

    assert f("Old: hello", "Old", "New") == "New: hello" and f("Old", "Old", "New") == "New"
    assert f("Someone: hi", "Someone", "New") == "New: hi"
    assert f("Old: Old: twice", "Old", "New") == "New: Old: twice"      # only the head
    assert f("Older: x", "Old", "New") == "Older: x"                      # a longer name that merely begins with it is not ours
    assert f("hello Old: x", "Old", "New") == "hello Old: x" and f(None, "Old", "New") is None and f("x", None, "New") == "x"


async def test_rows_of_a_shape_the_reader_does_not_know_are_given_back_as_stored():
    from app.models.notification import Notification

    async def body(app, w, c):
        async with w.Session() as s:
            s.add_all([
                # an old row of the kind (no `event`) — no sender can be found → exactly as stored
                Notification(org_id=w.org.id, user_id=w.user.id, type="conversation.message", title=f"{OLD}님의 새 메시지", body="old"),
                # a kind this reader does not know
                Notification(org_id=w.org.id, user_id=w.user.id, type="story.assigned", title=f"{OLD} gave you a story", body="x", event={"sender_name": OLD}),
                # a bare mention row (a person named from outside the room): it carries the sender's id, no message
                Notification(org_id=w.org.id, user_id=w.user.id, type="conversation.mention", title=f"{OLD}님이 나를 멘션했어요", body=None,
                             event={"sender_name": OLD, "sender_id": str(w.agent.id)}),
                # an agent-joined row names the agent by the id of its reference
                Notification(org_id=w.org.id, user_id=w.user.id, type="agent_joined", title=f"새 에이전트 합류: {OLD}", body=f"x(에이전트)이 {OLD}을 생성했어요.",
                             reference_type="team_member", reference_id=w.agent.id),
            ])
            await s.commit()
        w.as_(app, "human")
        assert (await c.patch(f"/api/v2/team-members/{w.agent.id}", json={"name": NEW})).status_code == 200
        rows = {(r["type"], r["title"]): r for r in _bell_rows(await c.get("/api/v2/notifications"))}
        assert ("conversation.message", f"{OLD}님의 새 메시지") in rows          # no event → stored title stays
        assert ("story.assigned", f"{OLD} gave you a story") in rows           # unknown kind → stays
        assert ("conversation.mention", f"{NEW}님이 나를 멘션했어요") in rows, sorted((k, str(v["event"])[:90]) for k, v in rows.items())
        assert rows[("conversation.mention", f"{NEW}님이 나를 멘션했어요")]["event"]["sender_name"] == NEW  # the bare row is found by its sender_id
        assert ("agent_joined", f"새 에이전트 합류: {NEW}") in rows
        joined = rows[("agent_joined", f"새 에이전트 합류: {NEW}")]
        assert OLD in joined["body"]  # the sentence «x created OLD» is what was said then — only the title is rebuilt (story 5121 PO ruling)
    await _run(body)


async def test_a_name_of_another_organization_is_never_taken():
    """the reader looks names up for the organization the person reads in — an id of another organization's member (a stored row cannot name one, but the lookup must not trust that) gives no name"""
    from app.models.member import Member
    from app.models.notification import Notification
    from app.models.organization import Organization
    from app.models.project import Project

    async def body(app, w, c):
        async with w.Session() as s:
            other = Organization(id=uuid.uuid4(), name="Other", slug=f"org-{uuid.uuid4().hex[:8]}")
            s.add(other)
            await s.commit()
            other_project = Project(id=uuid.uuid4(), org_id=other.id, name="B")
            s.add(other_project)
            await s.commit()
            foreign = Member(id=uuid.uuid4(), org_id=other.id, type="agent", name="ForeignName", runtime_type="claude_code", is_active=True)
            s.add(foreign)
            await s.commit()
            from app.models.project_access import ProjectAccess
            s.add(ProjectAccess(project_id=other_project.id, member_id=foreign.id, permission="granted", role="member"))  # it IS a live member of its own organization
            await s.commit()
            from app.services.live_names import current_names
            assert (await current_names(s, w.org.id, [foreign.id])) == {}  # asked for THIS organization, another one's member gives no name
            s.add(Notification(org_id=w.org.id, user_id=w.user.id, type="conversation.mention", title=f"{OLD}님이 나를 멘션했어요",
                               event={"sender_name": OLD, "sender_id": str(foreign.id)}))
            await s.commit()
        w.as_(app, "human")
        rows = _bell_rows(await c.get("/api/v2/notifications"))
        assert [r["title"] for r in rows] == [f"{OLD}님이 나를 멘션했어요"] and "ForeignName" not in str(rows)
    await _run(body)


async def test_a_member_with_no_name_keeps_the_stored_title():
    from sqlalchemy import update

    from app.models.member import Member
    from app.models.notification import Notification

    async def body(app, w, c):
        async with w.Session() as s:
            s.add(Notification(org_id=w.org.id, user_id=w.user.id, type="conversation.mention", title=f"{OLD}님이 나를 멘션했어요",
                               event={"sender_name": OLD, "sender_id": str(w.agent.id)}))
            await s.execute(update(Member).where(Member.id == w.agent.id).values(name=None))
            await s.commit()
        w.as_(app, "human")
        rows = _bell_rows(await c.get("/api/v2/notifications"))
        assert [r["title"] for r in rows] == [f"{OLD}님이 나를 멘션했어요"]
    await _run(body)


def test_the_writers_and_the_reader_share_one_set_of_title_builders():
    """a title the writer builds and the one the reader rebuilds cannot drift apart: both call the same builders over the catalog, and no writer keeps a hand-made copy of the text"""
    from pathlib import Path

    from app.services.i18n_catalog import t
    from app.services.live_names import agent_joined_title, mention_title, new_message_title

    assert mention_title("A") == "A님이 나를 멘션했어요" and new_message_title("A") == "A님의 새 메시지" and agent_joined_title("A") == "새 에이전트 합류: A"
    assert mention_title(None) == "이름 없는 구성원님이 나를 멘션했어요" and new_message_title(None) == "이름 없는 구성원님의 새 메시지"
    assert mention_title("A", "en") == t("notification.title.mention", "en").format(name="A") and "A" in mention_title("A", "en")
    root = Path(__file__).resolve().parents[1] / "app"
    conv = (root / "routers" / "conversations.py").read_text(encoding="utf-8")
    assert "님이 나를 멘션했어요" not in conv and "님의 새 메시지" not in conv, "no hand-made copy of the title text in the writer"
    assert "mention_title(sender.name)" in conv and "new_message_title(sender.name)" in conv
    assert "새 에이전트 합류:" not in (root / "routers" / "team_members.py").read_text(encoding="utf-8")
    assert "agent_joined_title(member.name)" in (root / "routers" / "team_members.py").read_text(encoding="utf-8")
