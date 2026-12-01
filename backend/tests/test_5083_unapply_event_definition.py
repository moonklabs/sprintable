"""story 5083 — an organisation admin takes back an application of an event («프로젝트에 적용»): `DELETE /definitions/{id}/bindings` · and the window learns WHERE it is applied (`GET .../applied-scopes`).

PO's rules (12-01): the scope is always named (`?project_id=` or `?scope=org` — neither / both is a 400, a bare DELETE never clears everything) · one project's rows go with ALL their stages · a person who is an
org admin/owner (an AGENT 403 · a member 403 · another organisation's / unknown 404) · a default (platform) event's application is the organisation's own rows, so it can be taken back too · nothing applied → 404 ·
a repeat schedule still RUNNING there → 409 (a paused one does not block) · after it, a never-used event can be deleted (5080).
Real Postgres (the sentences are the catalog's; the counts are the real queries).
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Request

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


_SCHEMA = {"type": "object", "additionalProperties": False, "properties": {"stage": {"type": "string"}}, "required": ["stage"]}
_ROUTING = {"escalation": {"kind": "server_derived", "target": "none"}, "broadcast": {"kind": "server_derived", "target": "none"}}


async def _seed_definition(s, org_id, key, *, preset=False):
    from app.models.event_definition import EventDefinition

    d = EventDefinition(id=uuid.uuid4(), org_id=None if preset else org_id, key=key, name=f"이벤트 {key}", payload_schema=_SCHEMA, routing=_ROUTING, enabled=True)
    s.add(d)
    await s.commit()
    return d.id, d.key


async def _seed_project(s, org_id):
    from app.models.project import Project

    p = Project(id=uuid.uuid4(), org_id=org_id, name="P")
    s.add(p)
    await s.commit()
    return p.id


async def _bind(s, org_id, key, project_id, stages=("draft",)):
    from app.models.recipe_role_binding import RecipeRoleBinding

    for st in stages:
        s.add(RecipeRoleBinding(id=uuid.uuid4(), org_id=org_id, project_id=project_id, event_definition_key=key, stage=st, agent_member_id=uuid.uuid4()))
    await s.commit()


async def _repeat(s, org_id, project_id, key, *, status="active"):
    from app.models.recipe_repeat_schedule import RecipeRepeatSchedule

    now = datetime.now(timezone.utc)
    s.add(RecipeRepeatSchedule(id=uuid.uuid4(), org_id=org_id, project_id=project_id, definition_key=key, work_item_type="story", anchor_time=now, next_run_at=now, repeat="P30D", last_payload_snapshot={}, status=status))
    await s.commit()


def _ordered(pairs):
    """(project id or None, stage) pairs in a stable order (None first)"""
    return sorted(pairs, key=lambda x: (x[0] or "", x[1]))


async def _rows(s, org_id, key):
    """(project_id or None, stage) of every binding row of this key"""
    from sqlalchemy import select
    from app.models.recipe_role_binding import RecipeRoleBinding

    return _ordered(((str(p) if p else None), st) for p, st in (await s.execute(select(RecipeRoleBinding.project_id, RecipeRoleBinding.stage).where(RecipeRoleBinding.org_id == org_id, RecipeRoleBinding.event_definition_key == key))).all())


async def _unapply(s, definition_id, *, user_id, org_id, project_id=None, scope=None, lang="ko"):
    from app.routers.events import unapply_recipe_role_bindings

    return await unapply_recipe_role_bindings(definition_id, request=_request(lang), project_id=project_id, scope=scope, db=s, auth=_auth(user_id, org_id), org_id=org_id)


def _detail(exc: HTTPException) -> dict:
    assert isinstance(exc.detail, dict), exc.detail
    assert exc.detail.get("user_message") == exc.detail.get("message") and exc.detail["message"], exc.detail
    return exc.detail


async def _through_the_real_handler(exc: HTTPException) -> dict:
    from app.main import http_exception_handler

    res = await http_exception_handler(_request("ko"), exc)
    return json.loads(res.body)["error"]


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_unapplying_one_project_takes_all_its_stages_and_nothing_else():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            did, key = await _seed_definition(s, org_id, f"org.{slug}.recipe")
            p1, p2 = await _seed_project(s, org_id), await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1, ("draft", "review", "done"))
            await _bind(s, org_id, key, p2, ("draft",))
            await _bind(s, org_id, key, None, ("draft",))
            res = await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)
            assert res.status_code == 204
            assert await _rows(s, org_id, key) == _ordered([(str(p2), "draft"), (None, "draft")])  # p1 · all three stages gone — the other project and the organisation-wide row stay
            res = await _unapply(s, did, user_id=admin, org_id=org_id, scope="org")
            assert res.status_code == 204
            assert await _rows(s, org_id, key) == [(str(p2), "draft")]  # scope=org takes ONLY the organisation-wide rows
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_the_scope_is_always_named_a_bare_delete_clears_nothing():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            did, key = await _seed_definition(s, org_id, f"org.{slug}.recipe")
            p1 = await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1)
            await _bind(s, org_id, key, None)
            before = await _rows(s, org_id, key)
            for kw in ({}, {"scope": "all"}, {"scope": "org", "project_id": p1}, {"scope": ""}, {"scope": "all", "project_id": p1}, {"scope": "", "project_id": p1}):
                with pytest.raises(HTTPException) as e:
                    await _unapply(s, did, user_id=admin, org_id=org_id, **kw)
                assert e.value.status_code == 400 and _detail(e.value)["code"] == "unapply_scope_required", kw
                assert _detail(e.value)["message"] == "어느 범위의 적용을 풀지 알려 주세요"
            assert await _rows(s, org_id, key) == before  # nothing was taken
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_who_may_and_what_may_not_member_403_agent_403_another_org_404_unknown_404_not_applied_404(monkeypatch):
    from app.services import agent_action

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            member = await _seed_member(s, org_id, role="member")
            did, key = await _seed_definition(s, org_id, f"org.{slug}.recipe")
            p1 = await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1)
            before = await _rows(s, org_id, key)
            with pytest.raises(HTTPException) as e1:
                await _unapply(s, did, user_id=member, org_id=org_id, project_id=p1)
            assert e1.value.status_code == 403 and _detail(e1.value)["code"] == "event_definition_unapply_not_admin" and "조직 관리자만" in _detail(e1.value)["message"]
            real = agent_action.calling_agent

            async def _an_agent(*a, **k):
                return SimpleNamespace(type="agent")

            agent_action.calling_agent = _an_agent
            try:
                with pytest.raises(HTTPException) as e2:
                    await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)
            finally:
                agent_action.calling_agent = real
            assert e2.value.status_code == 403 and _detail(e2.value)["code"] == "event_definition_unapply_agent" and "사람 관리자만" in _detail(e2.value)["message"]
            other_org, other_slug = await _seed_org(s)
            other_admin = await _seed_member(s, other_org, role="admin")
            with pytest.raises(HTTPException) as e3:  # another organisation's admin names this organisation's event: nothing is told
                await _unapply(s, did, user_id=other_admin, org_id=other_org, scope="org")
            assert e3.value.status_code == 404 and _detail(e3.value)["code"] == "event_definition_not_found"  # «no such event» — not «not applied» (that would tell that the event exists)
            other_project = await _seed_project(s, other_org)
            with pytest.raises(HTTPException) as e4:  # a project of another organisation
                await _unapply(s, did, user_id=admin, org_id=org_id, project_id=other_project)
            assert e4.value.status_code == 404 and _detail(e4.value)["code"] == "project_not_found" and _detail(e4.value)["message"] == "프로젝트를 찾지 못했어요"
            with pytest.raises(HTTPException) as e5:
                await _unapply(s, uuid.uuid4(), user_id=admin, org_id=org_id, project_id=p1)
            assert e5.value.status_code == 404 and _detail(e5.value)["code"] == "event_definition_not_found"
            p_empty = await _seed_project(s, org_id)
            with pytest.raises(HTTPException) as e6:  # nothing applied there
                await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p_empty)
            assert e6.value.status_code == 404 and _detail(e6.value)["code"] == "event_definition_not_applied" and _detail(e6.value)["message"] == "적용돼 있지 않아요"
            with pytest.raises(HTTPException) as e7:  # nothing applied organisation-wide
                await _unapply(s, did, user_id=admin, org_id=org_id, scope="org")
            assert e7.value.status_code == 404 and _detail(e7.value)["code"] == "event_definition_not_applied"
            assert await _rows(s, org_id, key) == before  # every refusal left the rows alone
            body = await _through_the_real_handler(e1.value)
            assert body["user_message"] == "적용은 조직 관리자만 풀 수 있어요"  # what the web reads
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_default_events_application_is_the_organisations_own_rows_and_can_be_taken_back():
    from app.routers.events import delete_event_definition

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            did, key = await _seed_definition(s, org_id, f"preset.t5083.{uuid.uuid4().hex[:8]}", preset=True)
            p1 = await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1, ("draft", "review"))
            other_org, _ = await _seed_org(s)
            await _bind(s, other_org, key, p1)  # (another organisation's application of the same default event)
            assert (await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)).status_code == 204
            assert await _rows(s, org_id, key) == []  # this organisation's rows are gone
            assert await _rows(s, other_org, key) == [(str(p1), "draft")]  # another organisation's application is not touched
            with pytest.raises(HTTPException) as e:  # deleting the default event itself is still a 403 (5080)
                await delete_event_definition(did, request=_request("ko"), db=s, auth=_auth(admin, org_id), org_id=org_id)
            assert e.value.status_code == 403
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_a_running_repeat_blocks_a_paused_one_does_not_and_org_wide_only_counts_projects_without_their_own_application():
    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            did, key = await _seed_definition(s, org_id, f"org.{slug}.recipe")
            p1, p2, p3 = await _seed_project(s, org_id), await _seed_project(s, org_id), await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1)
            await _repeat(s, org_id, p1, key)
            with pytest.raises(HTTPException) as e1:
                await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)
            d = _detail(e1.value)
            assert e1.value.status_code == 409 and d["code"] == "event_definition_unapply_repeating" and d["repeats"] == 1
            assert d["message"] == "반복 1개가 돌고 있어요 — 먼저 멈춰 주세요"
            assert await _rows(s, org_id, key) == [(str(p1), "draft")]  # still applied
            # a paused one does not block
            from sqlalchemy import update
            from app.models.recipe_repeat_schedule import RecipeRepeatSchedule

            await s.execute(update(RecipeRepeatSchedule).where(RecipeRepeatSchedule.project_id == p1).values(status="paused"))
            await s.commit()
            assert (await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)).status_code == 204
            # organisation-wide: a repeat in p2 (which has an application of its own) keeps its recipients — it does not block; a repeat in p3 (served only by the organisation-wide rows) does
            await _bind(s, org_id, key, None)
            await _bind(s, org_id, key, p2)
            await _repeat(s, org_id, p2, key)
            await s.execute(update(RecipeRepeatSchedule).where(RecipeRepeatSchedule.project_id == p1).values(status="paused"))
            await _repeat(s, org_id, p3, key)
            with pytest.raises(HTTPException) as e2:
                await _unapply(s, did, user_id=admin, org_id=org_id, scope="org")
            assert e2.value.status_code == 409 and _detail(e2.value)["repeats"] == 1  # only p3's
            await s.execute(update(RecipeRepeatSchedule).where(RecipeRepeatSchedule.project_id == p3).values(status="paused"))
            await s.commit()
            assert (await _unapply(s, did, user_id=admin, org_id=org_id, scope="org")).status_code == 204  # (p2's repeat runs on — it has its own application)
            assert await _rows(s, org_id, key) == [(str(p2), "draft")]
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_after_unapplying_a_never_used_event_can_be_deleted_and_the_refusal_names_the_way():
    """AC2 — the 5080 refusal tells where to unapply (no promise that it can then be deleted); once the applications are gone a never-used event is deleted (409 → 204), a used one (cards) stays a 409"""
    from app.routers.events import delete_event_definition

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            did, key = await _seed_definition(s, org_id, f"org.{slug}.recipe")
            p1 = await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1)
            with pytest.raises(HTTPException) as e:
                await delete_event_definition(did, request=_request("ko"), db=s, auth=_auth(admin, org_id), org_id=org_id)
            d = _detail(e.value)
            assert e.value.status_code == 409 and d["projects"] == 1 and d["repeats"] == 0
            assert d["message"] == "프로젝트 1곳에 적용돼 있어 지울 수 없어요 — 적용은 «프로젝트에 적용» 창에서 풀 수 있어요 · 끄기는 바로 돼요"  # the way is named; «지울 수 있어요» is not promised
            assert "지울 수 있어요" not in d["message"].replace("지울 수 없어요", "")
            assert (await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)).status_code == 204
            assert (await delete_event_definition(did, request=_request("ko"), db=s, auth=_auth(admin, org_id), org_id=org_id)).status_code == 204
            # a used event (a card was sent) stays a 409 even with nothing applied
            did2, key2 = await _seed_definition(s, org_id, f"org.{slug}.used")
            from app.models.conversation import Conversation, ConversationMessage

            conv = Conversation(id=uuid.uuid4(), org_id=org_id, type="group", title="room")
            s.add(conv)
            await s.flush()
            s.add(ConversationMessage(id=uuid.uuid4(), conversation_id=conv.id, content="카드", msg_metadata={"event": {"event_key": key2}}))
            await s.commit()
            with pytest.raises(HTTPException) as e2:
                await delete_event_definition(did2, request=_request("ko"), db=s, auth=_auth(admin, org_id), org_id=org_id)
            assert e2.value.status_code == 409 and _detail(e2.value)["code"] == "event_definition_has_cards"
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_the_window_learns_where_it_is_applied_only_the_projects_the_person_can_open():
    from app.routers.events import get_recipe_applied_scopes

    engine, Session = await _realdb_session()
    try:
        async with Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            member = await _seed_member(s, org_id, role="member")  # (an org member with no project)
            did, key = await _seed_definition(s, org_id, f"org.{slug}.recipe")
            p1, p2 = await _seed_project(s, org_id), await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1, ("draft", "review"))
            await _bind(s, org_id, key, p2)
            r = await get_recipe_applied_scopes(did, db=s, auth=_auth(admin, org_id), org_id=org_id)
            assert r.org_wide is False and r.project_ids == sorted([str(p1), str(p2)])  # (an admin opens every project of the organisation; a project once, not per stage)
            await _bind(s, org_id, key, None)
            r = await get_recipe_applied_scopes(did, db=s, auth=_auth(admin, org_id), org_id=org_id)
            assert r.org_wide is True
            r = await get_recipe_applied_scopes(did, db=s, auth=_auth(member, org_id), org_id=org_id)
            assert r.org_wide is True and r.project_ids == []  # a person who cannot open the projects is not told which they are
            with pytest.raises(HTTPException) as e:
                await get_recipe_applied_scopes(uuid.uuid4(), db=s, auth=_auth(admin, org_id), org_id=org_id)
            assert e.value.status_code == 404
    finally:
        await engine.dispose()


def test_the_catalog_has_every_unapply_sentence_in_both_languages_and_the_new_tails():
    from app.services.i18n_catalog import t

    for lang in ("ko", "en"):
        for key in ("events.unapply_scope_required", "events.unapply_agent", "events.unapply_not_admin", "events.unapply_project_not_found", "events.definition_not_applied"):
            assert t(key, lang)
        assert "2" in t("events.unapply_repeating", lang, repeats=2)
        both = t("events.definition_delete_in_use", lang, projects=3, repeats=4)
        only_projects = t("events.definition_delete_in_use_projects", lang, projects=3, repeats=0)
        only_repeats = t("events.definition_delete_in_use_repeats", lang, projects=0, repeats=4)
        assert "3" in both and "4" in both and "3" in only_projects and "0" not in only_projects and "4" in only_repeats and "0" not in only_repeats
    ko = t("events.definition_delete_in_use_projects", "ko", projects=3, repeats=0)
    assert ko == "프로젝트 3곳에 적용돼 있어 지울 수 없어요 — 적용은 «프로젝트에 적용» 창에서 풀 수 있어요 · 끄기는 바로 돼요"
    assert t("events.definition_delete_in_use_repeats", "ko", projects=0, repeats=4) == "반복 4개가 걸려 있어 지울 수 없어요 — 끄기는 바로 돼요"  # (a repeat has no «unapply» way: it says only what works)


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_the_count_of_running_repeats_and_the_delete_are_not_separated_by_a_publish_or_a_resume():
    """a repeat that starts between the count and the delete would leave a running repeat with no application. A publish of the key (it may create the schedule) and a RESUME of a schedule of the key both hold the
    key's lock shared to the end of their transaction, so the unapply (exclusive) WAITS for them, and a resume WAITS for an unapply in flight. The holder never lets go during the call, so it is not a race (without the
    locks the call would not wait at all). No schedule row is locked by the unapply (the scheduler holds a batch of due rows and publishes in one transaction: a row lock here would deadlock with it)."""
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError
    from app.models.recipe_repeat_schedule import RecipeRepeatSchedule
    from app.routers import events as ev
    from app.routers.recipe_repeat_schedules import resume_repeat_schedule
    from sqlalchemy import select

    engine, Session = await _realdb_session()
    try:
        async with Session() as holder, Session() as s:
            org_id, slug = await _seed_org(s)
            admin = await _seed_member(s, org_id, role="admin")
            did, key = await _seed_definition(s, org_id, f"org.{slug}.recipe")
            p1 = await _seed_project(s, org_id)
            await _bind(s, org_id, key, p1)
            await _repeat(s, org_id, p1, key, status="paused")
            schedule_id = (await s.execute(select(RecipeRepeatSchedule.id).where(RecipeRepeatSchedule.definition_key == key))).scalar_one()
            before = await _rows(s, org_id, key)
            # ① a publish / a resume of this key in flight holds the key's lock (shared): the unapply waits
            await ev._event_definition_use_lock(holder, org_id, key, exclusive=False)
            await s.execute(text("SET LOCAL lock_timeout = '300ms'"))
            with pytest.raises(DBAPIError):
                await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)
            await s.rollback(); await holder.rollback()
            assert await _rows(s, org_id, key) == before
            # ② an unapply in flight holds it exclusively: a RESUME of a schedule of this key waits (so it cannot slip in after the count)
            await ev._event_definition_use_lock(holder, org_id, key, exclusive=True)
            await s.execute(text("SET LOCAL lock_timeout = '300ms'"))
            with pytest.raises(DBAPIError):
                await resume_repeat_schedule(p1, schedule_id, auth=_auth(admin, org_id), session=s)
            await s.rollback(); await holder.rollback()
            status = (await s.execute(select(RecipeRepeatSchedule.status).where(RecipeRepeatSchedule.id == schedule_id))).scalar_one()
            assert status == "paused"  # (the resume did not go through)
            # ③ nothing in flight: the paused repeat does not block and the unapply goes
            assert (await _unapply(s, did, user_id=admin, org_id=org_id, project_id=p1)).status_code == 204
    finally:
        await engine.dispose()
