"""story 5080 — DELETE /api/v2/events/definitions/{id}: an organisation admin deletes an event definition of THEIR OWN organisation that was NEVER used.

PO's rule (12-01): the earlier rule of #2636 «no hard delete» stands for everything that was used — a card is drawn from the LIVE definition's template, so deleting a used one would leave its sent cards a bare text. So:
- who: a person who is an org admin/owner (a member 403 · an AGENT's call 403);
- what: this organisation's own definition (a default 403 · another organisation's 404 · an unknown id 404);
- when: nothing hangs on it — applied to projects / repeat schedules (named by the KEY; there is no way to take an application back) → 409; cards already sent (chat messages tagged `event.event_key`) → 409;
- after: the row is gone, the same key can be made again, and a press that names a deleted / turned-off event is refused in a sentence a person reads (the request's language) with a `code`.
Real Postgres (the sentences are the catalog's; the counts are the real queries).
"""
from __future__ import annotations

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


_SCHEMA = {"type": "object", "additionalProperties": False, "properties": {"stage": {"type": "string"}}, "required": ["stage"]}
_ROUTING = {"escalation": {"kind": "server_derived", "target": "none"}, "broadcast": {"kind": "server_derived", "target": "none"}}


async def _seed_definition(session, org_id, key, *, enabled=True):
    from app.models.event_definition import EventDefinition

    d = EventDefinition(id=uuid.uuid4(), org_id=org_id, key=key, name=f"이벤트 {key}", payload_schema=_SCHEMA, routing=_ROUTING, enabled=enabled)
    session.add(d)
    await session.commit()
    return d


async def _seed_card(session, org_id, key, *, deleted=False):
    """one chat message tagged as an event card of `key` (what `publish_registry_event` leaves: metadata.event.event_key)"""
    from datetime import datetime, timezone
    from app.models.conversation import Conversation, ConversationMessage

    conv = Conversation(id=uuid.uuid4(), org_id=org_id, type="group", title="room")
    session.add(conv)
    await session.flush()
    msg = ConversationMessage(id=uuid.uuid4(), conversation_id=conv.id, content="카드", msg_metadata={"event": {"event_key": key}})
    if deleted:
        msg.deleted_at = datetime.now(timezone.utc)
    session.add(msg)
    await session.commit()


async def _delete(s, definition_id, *, user_id, org_id, lang="ko"):
    from app.routers.events import delete_event_definition

    return await delete_event_definition(definition_id, request=_request(lang), db=s, auth=_auth(user_id, org_id), org_id=org_id)


async def _row(s, definition_id):
    from sqlalchemy import select
    from app.models.event_definition import EventDefinition

    return (await s.execute(select(EventDefinition).where(EventDefinition.id == definition_id))).scalar_one_or_none()


def _detail(exc: HTTPException) -> dict:
    """the sentence travels in `user_message` too — the field the web already shows as it is (`api-error-message.ts`: the card of a button · the events screen), so a refusal reaches a person in words, not as «HTTP 409»"""
    assert isinstance(exc.detail, dict), exc.detail
    assert exc.detail.get("user_message") == exc.detail.get("message") and exc.detail["message"], exc.detail
    return exc.detail


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_an_admin_deletes_a_definition_that_was_never_used_and_the_same_key_can_be_made_again():
    from app.routers.events import CreateEventDefinitionRequest, create_event_definition

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            d = await _seed_definition(s, org_id, f"org.{slug}.never_used")
            res = await _delete(s, d.id, user_id=admin, org_id=org_id)
            assert res.status_code == 204
            assert await _row(s, d.id) is None
            # the key is free again (it never had a history)
            again = await create_event_definition(
                CreateEventDefinitionRequest(key=f"org.{slug}.never_used", name="다시 만든 것", payload_schema=_SCHEMA, routing=_ROUTING),
                db=s, auth=_auth(admin, org_id), org_id=org_id,
            )
            assert again.key == f"org.{slug}.never_used"
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_an_owner_may_delete_too_and_a_turned_off_definition_can_be_deleted():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            owner = await _seed_member(s, org_id, role="owner")
            d = await _seed_definition(s, org_id, f"org.{slug}.off_one", enabled=False)
            assert (await _delete(s, d.id, user_id=owner, org_id=org_id)).status_code == 204
            assert await _row(s, d.id) is None
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_who_may_not_a_member_403_an_agent_403_and_the_row_stays():
    from app.services import agent_action

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            member = await _seed_member(s, org_id, role="member")
            d = await _seed_definition(s, org_id, f"org.{slug}.guarded")
            with pytest.raises(HTTPException) as e1:
                await _delete(s, d.id, user_id=member, org_id=org_id)
            assert e1.value.status_code == 403
            assert _detail(e1.value)["code"] == "event_definition_delete_not_admin" and "조직 관리자만" in _detail(e1.value)["message"]  # a person gets words, not «HTTP 403»
            # an AGENT's call (even a key that belongs to an admin's account) is a 403 in a sentence — a person's hand
            real = agent_action.calling_agent

            async def _an_agent(*a, **k):
                return SimpleNamespace(type="agent")

            agent_action.calling_agent = _an_agent
            try:
                with pytest.raises(HTTPException) as e2:
                    await _delete(s, d.id, user_id=admin, org_id=org_id)
            finally:
                agent_action.calling_agent = real
            assert e2.value.status_code == 403
            assert _detail(e2.value)["code"] == "event_definition_delete_agent"
            assert "사람 관리자만" in _detail(e2.value)["message"]
            assert await _row(s, d.id) is not None
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_what_may_not_a_default_definition_403_another_organisations_404_an_unknown_id_404():
    from app.models.event_definition import EventDefinition

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            other_org, other_slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            preset = EventDefinition(id=uuid.uuid4(), org_id=None, key=f"preset.t5080_{uuid.uuid4().hex[:6]}.made", name="기본", payload_schema=_SCHEMA, routing=_ROUTING)
            s.add(preset)
            await s.commit()
            theirs = await _seed_definition(s, other_org, f"org.{other_slug}.theirs")
            with pytest.raises(HTTPException) as e1:
                await _delete(s, preset.id, user_id=admin, org_id=org_id)
            assert e1.value.status_code == 403 and _detail(e1.value)["code"] == "event_definition_is_default"
            assert "기본 이벤트는 지울 수 없어요" in _detail(e1.value)["message"]
            with pytest.raises(HTTPException) as e2:
                await _delete(s, theirs.id, user_id=admin, org_id=org_id)
            assert e2.value.status_code == 404 and _detail(e2.value)["code"] == "event_definition_not_found"
            with pytest.raises(HTTPException) as e3:
                await _delete(s, uuid.uuid4(), user_id=admin, org_id=org_id)
            assert e3.value.status_code == 404
            assert await _row(s, preset.id) is not None and await _row(s, theirs.id) is not None
            # the same sentence in the request's other language
            with pytest.raises(HTTPException) as e4:
                await _delete(s, preset.id, user_id=admin, org_id=org_id, lang="en")
            assert "default event can't be deleted" in _detail(e4.value)["message"]
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_applied_to_a_project_or_with_a_repeat_is_a_409_in_numbers_and_turning_it_off_still_works():
    from datetime import datetime, timezone
    from app.models.recipe_repeat_schedule import RecipeRepeatSchedule
    from app.models.recipe_role_binding import RecipeRoleBinding
    from app.routers.events import UpdateEventDefinitionRequest, update_event_definition

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            applied = await _seed_definition(s, org_id, f"org.{slug}.applied")
            repeating = await _seed_definition(s, org_id, f"org.{slug}.repeating")
            p1, p2 = uuid.uuid4(), uuid.uuid4()
            for pid, stage in ((p1, "draft"), (p2, "draft"), (p1, "done")):  # two projects (three rows) — counted by the PLACES, not the rows
                s.add(RecipeRoleBinding(id=uuid.uuid4(), org_id=org_id, project_id=pid, event_definition_key=applied.key, stage=stage, agent_member_id=uuid.uuid4()))
            now = datetime.now(timezone.utc)
            s.add(RecipeRepeatSchedule(id=uuid.uuid4(), org_id=org_id, project_id=uuid.uuid4(), definition_key=repeating.key, work_item_type="story", anchor_time=now, next_run_at=now, repeat="weekly", last_payload_snapshot={}))
            await s.commit()
            with pytest.raises(HTTPException) as e1:
                await _delete(s, applied.id, user_id=admin, org_id=org_id)
            d1 = _detail(e1.value)
            assert e1.value.status_code == 409 and d1["code"] == "event_definition_in_use" and d1["projects"] == 2 and d1["repeats"] == 0
            assert "프로젝트 2곳에 적용" in d1["message"] and "«프로젝트에 적용» 창에서 풀 수 있어요" in d1["message"] and "끄기는 바로 돼요" in d1["message"]  # (story 5083: the way to take an application back is named)
            assert "반복" not in d1["message"] and "0" not in d1["message"]  # only the part that is not zero
            with pytest.raises(HTTPException) as e2:
                await _delete(s, repeating.id, user_id=admin, org_id=org_id)
            d2 = _detail(e2.value)
            assert e2.value.status_code == 409 and d2["repeats"] == 1 and d2["projects"] == 0 and "반복 1개" in d2["message"]
            assert "프로젝트" not in d2["message"] and "0" not in d2["message"]
            both = await _seed_definition(s, org_id, f"org.{slug}.both")
            s.add(RecipeRoleBinding(id=uuid.uuid4(), org_id=org_id, project_id=p1, event_definition_key=both.key, stage="draft", agent_member_id=uuid.uuid4()))
            s.add(RecipeRepeatSchedule(id=uuid.uuid4(), org_id=org_id, project_id=p1, definition_key=both.key, work_item_type="story", anchor_time=now, next_run_at=now, repeat="weekly", last_payload_snapshot={}))
            await s.commit()
            with pytest.raises(HTTPException) as e3:
                await _delete(s, both.id, user_id=admin, org_id=org_id)
            d3 = _detail(e3.value)
            assert d3["projects"] == 1 and d3["repeats"] == 1 and "프로젝트 1곳에 적용" in d3["message"] and "반복 1개" in d3["message"]
            assert await _row(s, applied.id) is not None and await _row(s, repeating.id) is not None
            # turning it off is unchanged
            off = await update_event_definition(applied.id, UpdateEventDefinitionRequest(enabled=False), db=s, auth=_auth(admin, org_id), org_id=org_id)
            assert off.enabled is False
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_card_already_sent_is_a_409_with_the_number_and_a_message_deleted_from_a_room_still_counts():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            used = await _seed_definition(s, org_id, f"org.{slug}.used")
            await _seed_card(s, org_id, used.key)
            await _seed_card(s, org_id, used.key)
            await _seed_card(s, org_id, used.key, deleted=True)  # (deleted from a room — it is still a publish of this event in its history: `publish-history` lists it)
            with pytest.raises(HTTPException) as e:
                await _delete(s, used.id, user_id=admin, org_id=org_id)
            d = _detail(e.value)
            assert e.value.status_code == 409 and d["code"] == "event_definition_has_cards" and d["cards"] == 3
            assert "이 이벤트로 나간 카드가 3장 있어 지울 수 없어요 — 끄기는 돼요" == d["message"]
            assert await _row(s, used.id) is not None
            # even when the only card was deleted from its room it was a use (the history still lists it): turning it off is the road
            gone = await _seed_definition(s, org_id, f"org.{slug}.only_deleted")
            await _seed_card(s, org_id, gone.key, deleted=True)
            with pytest.raises(HTTPException) as e_gone:
                await _delete(s, gone.id, user_id=admin, org_id=org_id)
            assert e_gone.value.status_code == 409 and _detail(e_gone.value)["cards"] == 1
            assert await _row(s, gone.id) is not None
            # another organisation's card of the same-looking key does not count (the count is of THIS organisation's rooms)
            other_org, _ = await _seed_org(s)
            lonely = await _seed_definition(s, org_id, f"org.{slug}.lonely")
            await _seed_card(s, other_org, lonely.key)
            assert (await _delete(s, lonely.id, user_id=admin, org_id=org_id)).status_code == 204
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_publish_that_names_a_deleted_or_turned_off_event_is_refused_in_a_sentence_with_a_code(monkeypatch):
    """the button of a card names an event by its key: when that event is gone (or off) the server says so in words — in the request's language"""
    from app.routers import events as ev

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            off = await _seed_definition(s, org_id, f"org.{slug}.turned_off", enabled=False)

            async def _resolve_member(*a, **k):
                return SimpleNamespace(id=uuid.uuid4(), type="human", role="admin")

            monkeypatch.setattr("app.services.member_resolver.resolve_member", _resolve_member)
            for key in (f"org.{slug}.never_was", off.key):
                for lang, want in (("ko", f"이 이벤트({key})는 없거나 꺼져 있어요"), ("en", f"This event ({key}) does not exist or is turned off")):
                    with pytest.raises(HTTPException) as e:
                        await ev._publish_registry_event_core(s, org_id, _auth(admin, org_id), key, {"stage": "x"}, BackgroundTasks(), resolved_locale=lang)
                    assert e.value.status_code == 404
                    d = _detail(e.value)
                    assert d["code"] == "event_definition_unavailable" and d["message"] == want
    finally:
        await engine.dispose()


def test_the_catalog_has_every_sentence_in_both_languages_with_the_numbers_in_place():
    from app.services.i18n_catalog import t

    for lang in ("ko", "en"):
        assert "k.x" in t("events.definition_unavailable", lang, event="k.x")
        assert t("events.definition_delete_default", lang) and t("events.definition_delete_agent", lang) and t("events.definition_not_found", lang)
        assert t("events.definition_delete_not_admin", lang)
        in_use = t("events.definition_delete_in_use", lang, projects=3, repeats=4)
        assert "3" in in_use and "4" in in_use
        only_projects = t("events.definition_delete_in_use_projects", lang, projects=3, repeats=0)
        only_repeats = t("events.definition_delete_in_use_repeats", lang, projects=0, repeats=4)
        assert "3" in only_projects and "4" not in only_projects and "0" not in only_projects
        assert "4" in only_repeats and "3" not in only_repeats and "0" not in only_repeats
        assert "7" in t("events.definition_delete_has_cards", lang, cards=7)


async def _set_short_lock_timeout(s):
    """the call waits for a lock held by ANOTHER session: give it 300ms to give up (the holder never lets go during the call, so it is not a race — without the lock the call would never wait at all)"""
    from sqlalchemy import text

    await s.execute(text("SET LOCAL lock_timeout = '300ms'"))


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_delete_waits_for_a_publish_of_the_same_key_in_flight_and_goes_through_when_it_is_over():
    """⭐a publish that landed between the count and the delete would leave a card of a deleted definition: a publish holds the key's lock (shared) to the end of ITS transaction, a delete takes it exclusively before it counts"""
    from sqlalchemy.exc import DBAPIError
    from app.routers import events as ev

    engine, Session = await _realdb_session()
    try:
        async with Session() as holder, Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            d = await _seed_definition(s, org_id, f"org.{slug}.racing")
            d_id, d_key = d.id, d.key  # (a rollback expires the objects of the session)
            await ev._event_definition_use_lock(holder, org_id, d_key, exclusive=False)  # a publish in flight
            await _set_short_lock_timeout(s)
            with pytest.raises(DBAPIError):
                await _delete(s, d_id, user_id=admin, org_id=org_id)
            await s.rollback()
            assert await _row(s, d_id) is not None
            await holder.rollback()  # the publish ended
            assert (await _delete(s, d_id, user_id=admin, org_id=org_id)).status_code == 204
            assert await _row(s, d_id) is None
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_publish_waits_for_a_delete_in_flight_and_publishes_do_not_wait_for_each_other(monkeypatch):
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError
    from app.routers import events as ev

    engine, Session = await _realdb_session()
    try:
        async with Session() as holder, Session() as other, Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            d = await _seed_definition(s, org_id, f"org.{slug}.publishing")
            d_key = d.key  # (a rollback expires the objects of the session)

            async def _resolve_member(*a, **k):
                return SimpleNamespace(id=uuid.uuid4(), type="human", role="admin")

            monkeypatch.setattr("app.services.member_resolver.resolve_member", _resolve_member)
            # two publishes of one key at the same time: the second takes the (shared) lock at once
            await ev._event_definition_use_lock(holder, org_id, d_key, exclusive=False)
            got = (await other.execute(text("SELECT pg_try_advisory_xact_lock_shared(hashtextextended(:k, 0))"), {"k": f"event_definition_use:{org_id}:{d_key}"})).scalar_one()
            assert got is True
            await other.rollback()
            await holder.rollback()
            # a delete in flight (holding the lock exclusively) is waited for by a publish — before the publish reads the definition
            await ev._event_definition_use_lock(holder, org_id, d_key, exclusive=True)
            await _set_short_lock_timeout(s)
            with pytest.raises(DBAPIError):
                await ev._publish_registry_event_core(s, org_id, _auth(admin, org_id), d_key, {"stage": "x"}, BackgroundTasks(), resolved_locale="ko")
            await s.rollback()
            await holder.rollback()
    finally:
        await engine.dispose()
