"""story 5226 — posting a message never holds one pooled connection while asking the pool for a second one (migrated PG · the real app · the real `get_db`).

12-22, the first two-app walk: four messages posted at the same moment on a person's own computer (request pool 3 + 1) stopped its server for 30 seconds and answered 503. Every post held
the connection of its transaction and then announced «typing off» / presence INLINE — `emit_conversation_working` opens its own session, a second connection of the SAME pool. Four posts
held all four places and each waited for a fifth nobody could give back.

What is asserted, and why it goes red when the announcement comes back inside the transaction:
1. 4 and 8 posts at once on a pool of 3 + 1 (the app's own default), by a person and by agents with real keys: every one is stored and answered 201, and the pool never timed out.
2. ONE post on a pool of ONE connection: the request may hold it, so any second connection it waits for can only time out. The waits are swallowed (these roads are best effort), so the
   proof is the pool's own count of timeouts: zero.
3. What people see is unchanged: the announcement goes out after the message can be read, says the sender is no longer typing, and its failure costs nothing but the announcement.
"""
from __future__ import annotations

import asyncio
import contextlib
import secrets
import sys
import types
import uuid

import pytest
from sqlalchemy import exc as sa_exc
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import AsyncAdaptedQueuePool, NullPool

from tests.test_5129_auth_never_holds_two_pool_connections_realdb import _REAL_DB_URL, _async_url

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]

_WAIT = 3.0  # seconds a request waits for a place: long enough for any healthy post, short enough that a stuck one ends the test


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _asked_from() -> str:
    """the app's own lines that asked for the connection, innermost first (the pool runs in SQLAlchemy's greenlet: the callers are in its parent)"""
    import greenlet

    parent, lines = greenlet.getcurrent().parent, []
    frame = parent.gr_frame if parent is not None else None
    while frame is not None and len(lines) < 4:
        name = frame.f_code.co_filename.replace("\\", "/")
        if "/backend/app/" in name:
            lines.append(f"app/{name.split('/backend/app/')[1]}:{frame.f_lineno}")
        frame = frame.f_back
    return " < ".join(lines) or "outside app/"


class _CountingPool(AsyncAdaptedQueuePool):
    """the app's pool class, and it remembers every time somebody waited in vain, and from where (the callers swallow that error, so it cannot be read from an answer)"""

    timeouts: list[str] = []

    def _do_get(self):
        try:
            return super()._do_get()
        except sa_exc.TimeoutError:
            type(self).timeouts.append(_asked_from())
            raise


@contextlib.asynccontextmanager
async def _app_on_a_pool(size: int, overflow: int):
    """the app's request pool replaced by one of this size — in `app.core.database` and in every module that took the factory by name when it was imported"""
    from app.core import bounded_gate, database
    from app.services import pg_pubsub

    bounded_gate.reset_all()  # another test's shutdown may have opened the gates
    _CountingPool.timeouts = []
    original = database.async_session_factory
    engine = create_async_engine(_async_url(), poolclass=_CountingPool, pool_size=size, max_overflow=overflow, pool_timeout=_WAIT)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    holders = [m for n, m in list(sys.modules.items()) if n.startswith("app.") and getattr(m, "async_session_factory", None) is original]
    assert database in holders
    for module in holders:
        module.async_session_factory = factory
    try:
        yield _CountingPool
    finally:
        await _settled(pg_pubsub)
        for module in holders:
            module.async_session_factory = original
        await engine.dispose()


async def _settled(pg_pubsub, limit: float = 30.0) -> None:
    """every «after the commit» task has ended (they take pool places too: a leftover one would reach into the next test)"""
    async with asyncio.timeout(limit):
        while pg_pubsub._background_tasks:
            await asyncio.gather(*list(pg_pubsub._background_tasks), return_exceptions=True)


@contextlib.asynccontextmanager
async def _world(agents: int = 1):
    """an org, a project, a person who writes, a second person, `agents` agents with real keys and a live stream each; one room per agent (all with the two people and a listening agent)"""
    from app.core.security import hash_token
    from app.models.agent_gateway import AgentGatewaySession
    from app.models.conversation import Conversation, ConversationParticipant
    from app.models.member import Member
    from app.models.organization import Organization
    from app.models.project import Project
    from app.models.project_access import ProjectAccess
    from app.models.api_key import ApiKey
    from app.models.user import User

    engine = create_async_engine(_async_url(), poolclass=NullPool)  # the test's own eyes: never a place of the pool under test
    Session = async_sessionmaker(engine, expire_on_commit=False)
    w = types.SimpleNamespace(Session=Session, keys=[], agents=[], rooms=[])
    async with Session() as s:
        w.org = uuid.uuid4()
        s.add(Organization(id=w.org, name="Org", slug=f"o5226-{w.org.hex[:8]}"))
        await s.flush()
        project = Project(id=uuid.uuid4(), org_id=w.org, name="P")
        s.add(project)
        users = [User(id=uuid.uuid4(), email=f"{n}-{uuid.uuid4().hex[:8]}@test.local", hashed_password="x") for n in "ab"]
        s.add_all(users)
        await s.flush()
        people = [Member(id=uuid.uuid4(), org_id=w.org, type="human", user_id=u.id, name=f"Person {i}") for i, u in enumerate(users)]
        listener = Member(id=uuid.uuid4(), org_id=w.org, type="agent", name="Listener")
        w.agents = [Member(id=uuid.uuid4(), org_id=w.org, type="agent", name=f"Agent {i}") for i in range(agents)]
        everyone = [*people, listener, *w.agents]
        s.add_all(everyone)
        await s.flush()
        s.add_all([ProjectAccess(project_id=project.id, member_id=m.id, permission="granted", role="member") for m in everyone])
        s.add_all([AgentGatewaySession(agent_id=m.id) for m in (listener, *w.agents)])
        for agent in w.agents:
            plain = "sk_live_" + secrets.token_urlsafe(24)
            s.add(ApiKey(id=uuid.uuid4(), team_member_id=agent.id, member_id=agent.id, key_prefix=plain[:12], key_hash=hash_token(plain), scope=["read", "write"]))
            w.keys.append(plain)
            room = Conversation(id=uuid.uuid4(), org_id=w.org, project_id=project.id, type="group", created_by=people[0].id)
            s.add(room)
            await s.flush()
            s.add_all([ConversationParticipant(conversation_id=room.id, member_id=m.id) for m in (*people, listener, agent)])
            w.rooms.append(room.id)
        await s.commit()
    w.project = project.id
    w.user, w.person, w.listener = users[0].id, people[0].id, listener.id
    try:
        yield w
    finally:
        await engine.dispose()


@contextlib.asynccontextmanager
async def _client(w, *, person: bool):
    """the whole app; a person comes in by an overridden sign-in, an agent by its own key. The database dependencies are the app's own — they are what is under test."""
    from httpx import ASGITransport, AsyncClient

    from app.dependencies.auth import AuthContext, get_current_user, get_current_user_or_gateway
    from app.main import app

    if person:
        async def _auth():
            return AuthContext(user_id=str(w.user), email="person@test", claims={"app_metadata": {"org_id": str(w.org)}})

        app.dependency_overrides[get_current_user] = _auth
        app.dependency_overrides[get_current_user_or_gateway] = _auth
    try:
        async with AsyncClient(transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test") as c:
            yield c
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        app.dependency_overrides.pop(get_current_user_or_gateway, None)


def _post(c, room, words: str, key: str | None = None):
    return c.post(f"/api/v2/conversations/{room}/messages", json={"content": words}, headers={"Authorization": f"Bearer {key}"} if key else {})


async def _stored(w) -> list[str]:
    from app.models.conversation import ConversationMessage

    async with w.Session() as s:
        return sorted((await s.execute(select(ConversationMessage.content).where(ConversationMessage.conversation_id.in_(w.rooms)))).scalars())


# ── 1 · several at once on the app's own pool size ─────────────────────────────────────────────────

@pytest.mark.parametrize("who", ["person", "agent"])
@pytest.mark.parametrize("n", [4, 8])
async def test_posts_at_the_same_moment_are_all_stored_on_a_pool_of_four(n, who):
    async with _world(agents=n) as w, _app_on_a_pool(3, 1) as pool, _client(w, person=who == "person") as c:
        answers = await asyncio.gather(*[_post(c, w.rooms[i], f"m{i}", w.keys[i] if who == "agent" else None) for i in range(n)])
        assert [a.status_code for a in answers] == [201] * n, [a.text[:200] for a in answers if a.status_code != 201]
        assert await _stored(w) == sorted(f"m{i}" for i in range(n))
    assert pool.timeouts == [], "somebody waited for a connection until the pool gave up"


# ── 2 · one post, one connection ───────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("who", ["person", "agent"])
async def test_one_post_never_waits_for_a_second_connection_while_it_holds_the_first(who):
    async with _world() as w, _app_on_a_pool(1, 0) as pool, _client(w, person=who == "person") as c:
        answer = await _post(c, w.rooms[0], "alone", w.keys[0] if who == "agent" else None)
        assert answer.status_code == 201, answer.text[:300]
    assert pool.timeouts == [], "the post asked for a second connection while it held the only one"


async def test_the_answer_of_a_post_whose_read_back_failed_takes_its_time_from_the_one_connection(monkeypatch):
    """the rare road (story 5095): committed, but the row cannot be read back — the answer reads the time on a connection of its own, after the request has given its first one back"""
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.models.conversation import ConversationMessage

    real = AsyncSession.refresh

    async def _no_read_back(self, instance, *a, **k):
        if isinstance(instance, ConversationMessage):
            await self.execute(select(1))  # the connection is taken, as by a refresh that got that far
            raise RuntimeError("the read back failed")
        return await real(self, instance, *a, **k)

    async with _world() as w, _app_on_a_pool(1, 0) as pool, _client(w, person=False) as c:
        monkeypatch.setattr(AsyncSession, "refresh", _no_read_back)
        answer = await _post(c, w.rooms[0], "made", w.keys[0])
        assert answer.status_code == 201, answer.text[:300]
        assert "created_at" in answer.text, "the time could not be read: the answer waited for a connection the request itself held"
        assert await _stored(w) == ["made"]
    assert pool.timeouts == []


# ── 3 · what people see ────────────────────────────────────────────────────────────────────────────

async def test_typing_goes_off_and_presence_is_told_after_the_message_can_be_read(monkeypatch):
    from app.models.conversation import ConversationMessage
    from app.routers import events
    from app.services import chat_presence

    told: list[tuple[str, dict, int]] = []

    async with _world() as w, _app_on_a_pool(3, 1), _client(w, person=False) as c:
        room, agent = w.rooms[0], w.agents[0].id
        await chat_presence.set_working(str(room), str(agent))

        async def _tell(org_id, event_type, data, *, member_ids=None):
            async with w.Session() as s:  # another connection: it sees only what is committed
                readable = (await s.execute(select(func.count()).select_from(ConversationMessage).where(ConversationMessage.conversation_id == room))).scalar_one()
            told.append((event_type, data, readable))

        monkeypatch.setattr(events, "push_to_org_members", _tell)
        assert (await _post(c, room, "the answer", w.keys[0])).status_code == 201
    assert {t[0] for t in told} >= {"conversation.working", "presence"}, told
    assert all(readable == 1 for _, _, readable in told), "an announcement went out before the message was committed"
    last = [d for kind, d, _ in told if kind == "conversation.working"][-1]
    working = {str(x["member_id"]) for x in last["working"]}
    assert last["conversation_id"] == str(room)
    assert str(agent) not in working, "the agent has answered: it is no longer typing"


async def test_an_announcement_that_fails_costs_the_message_nothing(monkeypatch):
    from app.routers import events

    asked: list[str] = []

    async def _broken(org_id, event_type, data, *, member_ids=None):
        asked.append(event_type)
        raise RuntimeError("the bus is down")

    async with _world() as w, _app_on_a_pool(3, 1), _client(w, person=False) as c:
        monkeypatch.setattr(events, "push_to_org_members", _broken)
        answer = await _post(c, w.rooms[0], "kept", w.keys[0])
        assert answer.status_code == 201, answer.text[:300]
        assert await _stored(w) == ["kept"]
    assert set(asked) >= {"conversation.working", "presence"}, "the broken road must really have been walked"


async def test_a_post_that_is_rolled_back_announces_nothing(monkeypatch):
    from app.routers import conversations, events

    told: list[str] = []

    async def _tell(org_id, event_type, data, *, member_ids=None):
        told.append(event_type)

    async def _fails(*a, **k):
        raise RuntimeError("the delivery rows could not be written")

    async with _world() as w, _app_on_a_pool(3, 1), _client(w, person=False) as c:
        monkeypatch.setattr(events, "push_to_org_members", _tell)
        monkeypatch.setattr(conversations, "_dispatch_conversation_event", _fails)
        assert (await _post(c, w.rooms[0], "lost", w.keys[0])).status_code == 500
        assert await _stored(w) == []
    assert told == []
