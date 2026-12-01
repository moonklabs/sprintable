"""story 5081 — a refusal of an event publish reaches a person in words.

The card's button (and the events screen) show `error.user_message` as it is; the diagnostic `message` of these refusals is jsonschema's words or a developer sentence and must never be what a
person reads. So: a payload that does not fit → the FIELD NAME and why (never its value) · a role / people-only limit → who may · a missing event (5080) — each as `user_message` in the request's
language, and it goes through the REAL global error handler into `error.user_message`.
Real Postgres (the definitions are seeded; the sentences are the catalog's).
"""
from __future__ import annotations

import json
import uuid
from types import SimpleNamespace

import pytest
from fastapi import BackgroundTasks, HTTPException, Request

_REAL_DB_URL = __import__("os").getenv("PARITY_TEST_DATABASE_URL") or __import__("os").getenv("ALEMBIC_DATABASE_URL")

pytestmark = pytest.mark.destructive_schema


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _realdb_session():
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
    from app.core.database import Base
    import app.models  # noqa: F401

    url = _REAL_DB_URL
    for prefix in ("postgresql+psycopg2://", "postgresql://"):
        if url.startswith(prefix):
            url = "postgresql+asyncpg://" + url[len(prefix):]
            break
    engine = create_async_engine(url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    return engine, async_sessionmaker(engine, expire_on_commit=False)


async def _seed_org(session):
    from app.models.organization import Organization

    slug = f"acme-{uuid.uuid4().hex[:8]}"
    org = Organization(id=uuid.uuid4(), name=f"Org-{slug}", slug=slug)
    session.add(org)
    await session.commit()
    return org.id, slug


async def _seed_member(session, org_id, *, role):
    from app.models.project import OrgMember

    user_id = uuid.uuid4()
    session.add(OrgMember(id=uuid.uuid4(), org_id=org_id, user_id=user_id, role=role))
    await session.commit()
    return user_id


def _auth(user_id, org_id):
    from app.dependencies.auth import AuthContext

    return AuthContext(user_id=str(user_id), email="admin@example.com", claims={"app_metadata": {"org_id": str(org_id)}}, org_id=str(org_id))


def _request(lang: str | None = "ko") -> Request:
    headers = [(b"accept-language", lang.encode())] if lang else []
    return Request({"type": "http", "method": "DELETE", "path": "/", "query_string": b"", "headers": headers})


_ROUTING = {"escalation": {"kind": "server_derived", "target": "none"}, "broadcast": {"kind": "server_derived", "target": "none"}}


_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["stage", "owner"],
    "properties": {"stage": {"type": "string", "pattern": "^[a-z]+$"}, "owner": {"type": "string"}},
}


async def _seed_definition(session, org_id, key, *, action_auth=None, schema=None, routing=None):
    from app.models.event_definition import EventDefinition

    d = EventDefinition(id=uuid.uuid4(), org_id=org_id, key=key, name=f"이벤트 {key}", payload_schema=schema or _SCHEMA, routing=routing or _ROUTING, enabled=True, action_auth=action_auth)
    session.add(d)
    await session.commit()
    return d.key


async def _publish(s, org_id, user_id, key, payload, *, lang="ko"):
    from app.routers import events as ev

    return await ev._publish_registry_event_core(s, org_id, _auth(user_id, org_id), key, payload, BackgroundTasks(), resolved_locale=lang)


async def _through_the_real_handler(exc: HTTPException) -> dict:
    """what the web gets: the global HTTPException handler's body (`error.*`)"""
    from app.main import http_exception_handler

    res = await http_exception_handler(_request("ko"), exc)
    return json.loads(res.body)["error"]


def _as(monkeypatch, *, type_="human", role="admin"):
    async def _resolve_member(*a, **k):
        return SimpleNamespace(id=uuid.uuid4(), type=type_, role=role)

    monkeypatch.setattr("app.services.member_resolver.resolve_member", _resolve_member)


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_payload_that_does_not_fit_is_a_400_whose_user_message_names_the_field_and_it_reaches_error_user_message(monkeypatch):
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            key = await _seed_definition(s, org_id, f"org.{slug}.strict")
            _as(monkeypatch)
            for lang, want in (("ko", "stage 칸의 값이 이 이벤트가 받는 꼴과 맞지 않아요"), ("en", "The value of 'stage' doesn't match what this event accepts")):
                with pytest.raises(HTTPException) as e:
                    await _publish(s, org_id, admin, key, {"stage": "Not Valid 1", "owner": "x"}, lang=lang)
                assert e.value.status_code == 400
                d = e.value.detail
                assert d["code"] == "invalid_payload" and d["user_message"] == want
                assert d["message"] != d["user_message"] and "payload_schema" in d["message"] and d["errors"]  # the diagnostic stays for machines
                body = await _through_the_real_handler(e.value)
                assert body["code"] == "invalid_payload" and body["user_message"] == want  # what the web reads
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_role_or_people_only_limit_says_who_may_and_reaches_error_user_message(monkeypatch):
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            owners = await _seed_definition(s, org_id, f"org.{slug}.owners_only", action_auth={"role": ["owner"]})
            people = await _seed_definition(s, org_id, f"org.{slug}.people_only", action_auth={"human_only": True})
            _as(monkeypatch, role="member")
            with pytest.raises(HTTPException) as e1:
                await _publish(s, org_id, admin, owners, {"stage": "ok", "owner": "x"})
            assert e1.value.status_code == 403 and e1.value.detail["code"] == "action_auth_denied"
            assert e1.value.detail["user_message"] == "이 단추는 소유자 역할만 누를 수 있어요"
            assert (await _through_the_real_handler(e1.value))["user_message"] == "이 단추는 소유자 역할만 누를 수 있어요"
            with pytest.raises(HTTPException) as e1en:
                await _publish(s, org_id, admin, owners, {"stage": "ok", "owner": "x"}, lang="en")
            assert e1en.value.detail["user_message"] == "Only these roles can press this button: owner"
            _as(monkeypatch, type_="agent", role="member")
            with pytest.raises(HTTPException) as e2:
                await _publish(s, org_id, admin, people, {"stage": "ok", "owner": "x"})
            assert e2.value.status_code == 403 and e2.value.detail["user_message"] == "이 단추는 사람만 누를 수 있어요"
            assert (await _through_the_real_handler(e2.value))["user_message"] == "이 단추는 사람만 누를 수 있어요"
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_missing_event_and_a_refusal_of_5080_reach_error_user_message_through_the_real_handler(monkeypatch):
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            _as(monkeypatch)
            with pytest.raises(HTTPException) as e:
                await _publish(s, org_id, admin, f"org.{slug}.never_was", {"stage": "x"})
            body = await _through_the_real_handler(e.value)
            assert body["code"] == "event_definition_unavailable" and body["user_message"] == f"이 이벤트(org.{slug}.never_was)는 없거나 꺼져 있어요"
    finally:
        await engine.dispose()


_LOOSE = {"type": "object", "additionalProperties": False, "properties": {"work_item_type": {"type": "string"}, "work_item_id": {"type": "string"}, "notify": {"type": "string"}}}
_NOTIFY = {"escalation": {"kind": "server_derived", "target": "none"}, "broadcast": {"kind": "payload_field", "member_id_field": "notify"}}


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_the_other_400s_of_a_publish_are_in_words_too_never_an_id_or_an_exception_text(monkeypatch):
    """a work item that is not an id · who to tell is missing / not in this organisation · an extra person to tell that is not a member — `message` keeps the diagnostic (ids and all) for machines; the person gets a fixed sentence"""
    from app.routers import events as ev

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            items = await _seed_definition(s, org_id, f"org.{slug}.items", schema=_LOOSE)
            notify = await _seed_definition(s, org_id, f"org.{slug}.notify", schema=_LOOSE, routing=_NOTIFY)
            _as(monkeypatch)
            stranger = str(uuid.uuid4())
            cases = [
                (items, {"work_item_type": "story", "work_item_id": "pr-3084"}, {}, "이 이벤트가 가리키는 일감을 찾을 수 없어요", "The work item this event points to can't be found"),
                (notify, {}, {}, "이 이벤트를 알릴 사람을 정하는 값이 비어 있거나 맞지 않아요", "The value that decides who is told about this event is empty or doesn't match"),
                (notify, {"notify": stranger}, {}, "알릴 사람 가운데 이 조직에 없는 사람이 있어요", "Someone to be told is not a member of this organisation"),
                (items, {}, {"extra_broadcast_member_ids": [uuid.uuid4()]}, "알릴 사람 가운데 이 조직에 없는 사람이 있어요", "Someone to be told is not a member of this organisation"),
            ]
            for key, payload, extra, ko, en in cases:
                for lang, want in (("ko", ko), ("en", en)):
                    with pytest.raises(HTTPException) as e:
                        await ev._publish_registry_event_core(s, org_id, _auth(admin, org_id), key, payload, BackgroundTasks(), resolved_locale=lang, **extra)
                    d = e.value.detail
                    assert e.value.status_code == 400 and d["code"] == "invalid_payload", (key, payload, d)
                    assert d["user_message"] == want, (key, payload, d)
                    assert stranger not in d["user_message"] and "pr-3084" not in d["user_message"]  # (an id typed by the sender never goes into the sentence)
                    assert d["message"] != d["user_message"]  # the diagnostic stays for machines
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_the_card_an_agent_is_stopped_by_for_a_people_only_event_carries_the_sentence_too(monkeypatch):
    """`_gate_people_only_event` builds the 403 the approval gate shows when the user's setting lets nothing through — the same «only a person» sentence, in the request's language (the organisation's when it has none)"""
    from app.routers import events as ev
    from app.services import agent_action

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            seen: dict = {}

            async def _gate(request, db, **kw):
                seen.update(kw)
                return "gated"

            monkeypatch.setattr(agent_action, "gate_agent_for_org", _gate)
            for locale, want in (("en", "Only a person can press this button"), ("ko", "이 단추는 사람만 누를 수 있어요"), (None, "이 단추는 사람만 누를 수 있어요")):
                seen.clear()
                out = await ev._gate_people_only_event(_request("ko"), s, _auth(admin, org_id), org_id, SimpleNamespace(id=uuid.uuid4()), f"org.{slug}.people", {}, locale)
                assert out == "gated"
                refuse = seen["refuse"]
                assert refuse.status_code == 403 and refuse.detail["code"] == "action_auth_denied" and refuse.detail["user_message"] == want, (locale, refuse.detail)
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_person_who_is_not_an_admin_is_told_why_when_creating_or_turning_off_an_event():
    """the events screen hides these hands from a non-admin, but a stale session still reaches them: the 403 is a sentence (the organisation's language), not the developer string «org admin/owner required»"""
    from app.routers import events as ev
    from app.routers.events import UpdateEventDefinitionRequest

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            member = await _seed_member(s, org_id, role="member")
            key = await _seed_definition(s, org_id, f"org.{slug}.guarded")
            want = "이벤트는 조직 관리자만 만들거나 고칠 수 있어요"
            with pytest.raises(HTTPException) as e1:
                await ev.update_event_definition(uuid.uuid4(), UpdateEventDefinitionRequest(enabled=False), db=s, auth=_auth(member, org_id), org_id=org_id)
            with pytest.raises(HTTPException) as e2:
                await ev.create_event_definition(SimpleNamespace(), db=s, auth=_auth(member, org_id), org_id=org_id)
            for e in (e1, e2):
                assert e.value.status_code == 403 and e.value.detail["code"] == "event_definition_admin_required"
                assert e.value.detail["user_message"] == want and e.value.detail["message"] == want
                body = await _through_the_real_handler(e.value)
                assert body["user_message"] == want and "org admin/owner required" not in json.dumps(body, ensure_ascii=False)
            del key
    finally:
        await engine.dispose()
