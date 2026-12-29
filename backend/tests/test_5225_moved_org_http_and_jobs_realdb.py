"""story 5225 — what the refusal looks like from outside (AC2), what a moved organization still does (signing in, staying connected, reading), and the jobs that leave it alone (AC9) without stopping for
everybody else (AC3)."""
from __future__ import annotations

import datetime as dt
import os
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import moved_org as M
from tests.moved_org_database import moved_database, own_database  # noqa: F401 (a fixture)
from tests.test_5154_org_export_realdb import _seed_org

pytestmark = [pytest.mark.skipif(not (os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")), reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"),
              pytest.mark.timeout(180)]  # (the file makes a database of its own first: every table of the app)
NEW = "https://team.example.com"


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_a_refused_write_is_one_answer_whatever_the_route_did_with_the_error(moved_database, monkeypatch):
    from fastapi import Depends, FastAPI, HTTPException
    from httpx import ASGITransport, AsyncClient

    from app import main

    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
        await M.switch_on(eng, a["org"], NEW)

        async def db():
            async with AsyncSession(eng) as s:
                yield s

        app = FastAPI()
        for kind, handler in main.app.exception_handlers.items():
            app.add_exception_handler(kind, handler)
        rename = text("UPDATE stories SET title = 'x' WHERE id = :s")

        @app.post("/plain/{sid}")
        @app.post("/api/v2/a2a/members/{sid}/rpc")
        async def plain(sid: uuid.UUID, s: AsyncSession = Depends(db)):
            await s.execute(rename, {"s": sid})
            await s.commit()
            return {"ok": True}

        @app.post("/dressed/{sid}")
        async def dressed(sid: uuid.UUID, s: AsyncSession = Depends(db)):
            try:
                await s.execute(rename, {"s": sid})
            except Exception:
                raise HTTPException(status_code=409, detail="title taken")

        @app.post("/swallowed/{sid}")
        async def swallowed(sid: uuid.UUID, s: AsyncSession = Depends(db)):
            try:
                await s.execute(rename, {"s": sid})
            except Exception:
                pass
            await s.execute(text("SELECT 1"))

        @app.post("/other/{sid}")
        async def other(sid: uuid.UUID, s: AsyncSession = Depends(db)):
            await s.execute(text("SELECT 1/0"))

        # a real route that answers its own 500 to whatever goes wrong
        from app.routers import cron, verdict_capture
        from tests.conftest import override_db_and_read

        async def refused(*, session, **_):
            await session.execute(rename, {"s": a["story"]})

        monkeypatch.setattr(cron, "CRON_SECRET", "s")
        monkeypatch.setattr(verdict_capture, "capture_pr_ci_verdict", refused)
        monkeypatch.setattr(verdict_capture, "capture_review_verdict", refused)
        app.include_router(verdict_capture.router)
        override_db_and_read(app, db)

        async with AsyncClient(transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://t") as http:
            for road, body in (("capture-pr", {"pr_title": f"[SID:{a['story']}] x", "pr_number": 1}), ("capture-review", {"story_id": str(a["story"]), "role": "qa", "member_id": str(uuid.uuid4()), "result": "pass"})):
                r = await http.post(f"/api/v2/internal/verdict/{road}", json=body, headers={"Authorization": "Bearer s"})
                assert r.status_code == 423 and r.json()["error"]["code"] == "ORG_MOVED", (road, r.status_code, r.text)
            for road in ("plain", "dressed", "swallowed"):
                r = await http.post(f"/{road}/{a['story']}")
                assert r.status_code == 423, (road, r.text)
                e = r.json()["error"]
                assert e["code"] == "ORG_MOVED" and e["moved_to"] == NEW and e["org_id"] == str(a["org"])
                # AC5: the words alone are enough for an agent
                assert NEW in e["message"] and "nothing was saved" in e["message"] and "will not work" in e["message"]
            # another agent's JSON-RPC road answers 200 whatever happened: the same fields are in the error's data
            r = await http.post(f"/api/v2/a2a/members/{a['story']}/rpc", json={"jsonrpc": "2.0", "id": "7", "method": "SendMessage"})
            assert r.status_code == 200 and r.json()["id"] == "7" and NEW in r.json()["error"]["message"]
            assert r.json()["error"]["data"] == {"code": "ORG_MOVED", "moved_to": NEW, "org_id": str(a["org"]), "retryable": False}
            assert (await http.post(f"/plain/{b['story']}")).status_code == 200
            assert (await http.post(f"/other/{a['story']}")).status_code == 500


@pytest.mark.anyio
async def test_a_person_of_a_moved_organization_signs_in_and_an_agent_stays_connected(moved_database, monkeypatch):
    from app.core.database import Base
    from app.models.user import User
    from app.routers.auth import _build_app_metadata
    from app.services.agent_anchor_sync import sync_agent_profile_presence
    from app.services.trust_score import compute_and_snapshot

    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
            for o in (a, b):
                await c.execute(Base.metadata.tables["agent_project_profiles"].insert().values(id=uuid.uuid4(), member_id=o["agent"], project_id=o["project"]))
            # an invitation of each organization waits for one person who is in neither; the moved one's is the older, and the oldest is the one a sign-in takes
            guest = uuid.uuid4()
            await c.execute(Base.metadata.tables["users"].insert().values(id=guest, email="guest-5225@example.com", hashed_password="x", email_verified=True))
            for o, days in ((a, 2), (b, 1)):
                await c.execute(text("UPDATE org_invites SET email = 'guest-5225@example.com', status = 'pending', role = 'member', created_at = now() - make_interval(days => :d), expires_at = now() + interval '1 day' WHERE id = :i"), {"d": days, "i": o["invite"]})
        await M.switch_on(eng, a["org"], NEW)
        async with AsyncSession(eng) as s:
            md = await _build_app_metadata(await s.get(User, guest), s)
            await s.commit()
            assert md["org_id"] == str(b["org"])
            assert (await s.execute(text("SELECT status FROM org_invites WHERE id = :i"), {"i": a["invite"]})).scalar_one() == "pending"
        async with AsyncSession(eng) as s:
            person = await s.get(User, a["user"])
            md = await _build_app_metadata(person, s, a["org"])
            await s.commit()
            assert md["org_id"] == str(a["org"])
            # reads that keep something on the side: they answer, and keep nothing
            await compute_and_snapshot(s, a["org"], a["owner_member"])
            await sync_agent_profile_presence(s, a["agent"], last_seen_at=dt.datetime.now(dt.timezone.utc), agent_status="online")
            await s.commit()
            assert (await s.execute(text("SELECT count(*) FROM org_member_trust_snapshots WHERE org_id = :o"), {"o": a["org"]})).scalar_one() == 0
            with pytest.raises(DBAPIError):  # taking a story on IS a write
                await sync_agent_profile_presence(s, a["agent"], active_story_id=a["story"], agent_status="online")


@pytest.mark.anyio
async def test_every_scheduled_job_runs_through_with_a_moved_organization_in_the_way_and_changes_nothing_of_it(moved_database, monkeypatch):
    """Each of the manifest's jobs is called over the real route against a database where one organization is moved. A job that picks its row up fails or changes it; the same rows of the other organization
    are worked on as always. The whole manifest, not the app's own timers (`LOCAL_JOBS`): on `main` those are only some of the jobs, and the cloud scheduler calls the rest."""
    import json
    from pathlib import Path

    from httpx import ASGITransport, AsyncClient

    from app.core import database as dbm
    from app.core.database import Base
    from app.main import app
    from app.services import embedded_timers as timers
    from tests.conftest import override_db_and_read

    jobs = json.loads((Path(__file__).resolve().parents[2] / "infra" / "cloud-scheduler" / "jobs.json").read_text(encoding="utf-8"))["jobs"]
    assert {j.route for j in timers.LOCAL_JOBS} | set(timers.EXCLUDED) == {j["route"] for j in jobs}
    monkeypatch.setenv("CRON_SECRET", "s5225")
    from app.core.config import settings
    if hasattr(settings, "cron_secret"):
        monkeypatch.setattr(settings, "cron_secret", "s5225")
    async with own_database(moved_database) as eng:
        T = Base.metadata.tables
        past = "now() - interval '40 days'"
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
            await c.execute(text("INSERT INTO platform_settings DEFAULT VALUES"))  # (a migration makes this row)
            for o in (a, b):
                await c.execute(text(f"UPDATE users SET deleted_at = {past} WHERE id = :u"), {"u": o["user"]})
                old = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=40)
                await c.execute(T["hypotheses"].insert().values(id=uuid.uuid4(), org_id=o["org"], project_id=o["project"], statement="h", status="active", metric_definition={"source": "internal_ops", "metric": "completion_pct", "target": 100}, measure_after=old, owner_member_id=o["owner_member"], created_by_member_id=o["owner_member"]))
                await c.execute(T["goals"].insert().values(id=uuid.uuid4(), org_id=o["org"], project_id=o["project"], title="g", status="active", measure_after=old, assignee_id=o["owner_member"]))
                await c.execute(T["agent_hitl_requests"].insert().values(id=uuid.uuid4(), org_id=o["org"], project_id=o["project"], agent_id=o["agent"], requested_for=o["owner_member"], request_type="approval", title="t", prompt="p", status="pending", expires_at=old))
                await c.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=o["org"], project_id=o["project"], container="c", object_path=f"p/{uuid.uuid4().hex}", name="f.png", deleted_at=old))
        await M.switch_on(eng, a["org"], NEW)

        from app.services.org_transfer.exporter import table_where

        async def picture(o) -> dict[str, str]:
            out = {}
            async with eng.connect() as c:
                for t in M.refused_tables():
                    where = str(table_where(t, o["org"]).compile(dialect=eng.dialect, compile_kwargs={"literal_binds": True}))
                    out[t] = (await c.exec_driver_sql(f'SELECT md5(coalesce(string_agg(x::text, \'|\' ORDER BY x::text), \'\')) FROM (SELECT * FROM "{t}" WHERE {where}) x')).scalar_one()
            return out

        async def db():
            async with AsyncSession(eng, expire_on_commit=False) as s:
                yield s
                await s.commit()

        override_db_and_read(app, db)
        app.dependency_overrides[dbm.get_worker_db] = db
        import app.routers.cron as cron

        class _Store:
            async def delete_object(self, container, object_path):
                return True

        monkeypatch.setattr(cron, "get_storage_provider", lambda: _Store())
        before = {"moved": await picture(a), "stays": await picture(b)}
        failed = []
        async with AsyncClient(transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://t") as http:
            for job in jobs:
                r = await http.request(job["method"], timers.CRON_PREFIX + job["route"], headers={"Authorization": "Bearer s5225"})
                body = r.text
                if r.status_code >= 400 or '"error":"unhandled"' in body.replace(" ", ""):
                    failed.append((job["route"], r.status_code, body[:300]))
        assert not failed, "\n".join(map(str, failed))
        after = {"moved": await picture(a), "stays": await picture(b)}
        assert after["moved"] == before["moved"], [t for t in before["moved"] if after["moved"][t] != before["moved"][t]]
        worked = {t for t in before["stays"] if after["stays"][t] != before["stays"][t]}
        assert {"hypotheses", "agent_hitl_requests", "assets", "members", "unattached_story_snapshots"} <= worked, worked


@pytest.mark.anyio
async def test_the_screens_are_told_by_the_same_state_and_an_account_of_a_moved_organization_is_not_deleted_here(moved_database):
    """AC4: the organization list says where it went (and says nothing of the others, nor after it is off); the account window and the deletion name it as the reason, and the deletion keeps nothing."""
    from fastapi import HTTPException

    from app.dependencies.auth import AuthContext
    from app.repositories.organization import OrganizationRepository
    from app.routers.account import delete_account, delete_account_preview
    from app.routers.organizations import list_my_organizations

    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
            # one person, both organizations
            await c.execute(text("UPDATE org_members SET user_id = :u WHERE org_id = :o AND user_id = :was"), {"u": a["user"], "o": b["org"], "was": b["user"]})
        auth = AuthContext(user_id=str(a["user"]), email=a["email"], claims={"app_metadata": {}})

        async def told(s: AsyncSession) -> dict:
            return {o.id: o.moved_to for o in await list_my_organizations(repo=OrganizationRepository(s), auth=auth)}

        async with AsyncSession(eng) as s:
            assert set((await told(s)).values()) == {None}
        await M.switch_on(eng, a["org"], NEW)
        async with AsyncSession(eng) as s:
            assert await told(s) == {a["org"]: NEW, b["org"]: None}
            plan = await delete_account_preview(session=s, auth=auth)
            assert [(x["id"], x["reason"], x["moved_to"]) for x in plan["blocked"] if x["reason"] == "moved"] == [(str(a["org"]), "moved", NEW)]
            assert str(a["org"]) not in {x["id"] for x in plan["closing"]}
        async with AsyncSession(eng) as s:
            with pytest.raises(HTTPException) as e:
                await delete_account(session=s, auth=auth)
            assert e.value.status_code == 409 and e.value.detail["code"] == "ORG_BLOCKS_ACCOUNT_DELETE"
            assert "moved" in {x["reason"] for x in e.value.detail["orgs"]}
            await s.rollback()
            assert (await s.execute(text("SELECT deleted_at FROM users WHERE id = :u"), {"u": a["user"]})).scalar_one() is None
        await M.switch_off(eng, a["org"])
        async with AsyncSession(eng) as s:
            assert set((await told(s)).values()) == {None}
            assert "moved" not in {x["reason"] for x in (await delete_account_preview(session=s, auth=auth))["blocked"]}


@pytest.mark.anyio
async def test_a_paired_window_is_told_by_its_own_me_that_its_organization_was_moved(moved_database):
    """AC4 (the connected window · a phone · a second computer): they have no organization list to read `moved_to` from — `GET /api/v2/me` says it, by the person's session and by a paired (gateway) one,
    and says nothing for an organization that stays, nor after it is off."""
    from types import SimpleNamespace

    from app.dependencies.auth import AuthContext
    from app.routers.me import _gateway_me, get_me

    from app.core.database import Base

    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a, b, n = await _seed_org(c, "moved"), await _seed_org(c, "stays"), await _seed_org(c, "noseat")
            for o in (a, b):  # (the test database is made from the models: `team_members`, a view in a real one, is a table here — the person's seat in the project is put in it by hand)
                await c.execute(Base.metadata.tables["team_members"].insert().values(id=o["owner_member"], project_id=o["project"], org_id=o["org"], user_id=o["user"], type="human", name="person", role="member"))

        def person(o: dict, project: bool) -> AuthContext:  # (a person of a project is answered from its seat · one of an organization with none, from the organization's membership: two ways out of `get_me`)
            meta = {"org_id": str(o["org"]), **({"project_id": str(o["project"])} if project else {})}
            return AuthContext(user_id=str(o["user"]), email=o["email"], org_id=str(o["org"]), claims={"app_metadata": meta})

        async def told(o: dict) -> tuple[str | None, ...]:
            gw = SimpleNamespace(org_id=o["org"], user_id=o["user"], project_id=None, role="member")
            async with AsyncSession(eng) as s:
                mine = [(await get_me(member_id=None, session=s, auth=person(o, project))) for project in (True, False)]
                return mine[0].moved_to, mine[1].moved_to, (await _gateway_me(s, gw, None)).moved_to

        async def told_without_a_seat() -> str | None:  # (a person with no seat in a project: answered from the organization's membership — the third way out of `get_me`)
            async with AsyncSession(eng) as s:
                return (await get_me(member_id=None, session=s, auth=person(n, False))).moved_to

        assert (await told(a), await told(b), await told_without_a_seat()) == ((None, None, None), (None, None, None), None)
        await M.switch_on(eng, a["org"], NEW)
        await M.switch_on(eng, n["org"], NEW)
        assert (await told(a), await told(b), await told_without_a_seat()) == ((NEW, NEW, NEW), (None, None, None), NEW)
        await M.switch_off(eng, a["org"])
        await M.switch_off(eng, n["org"])
        assert (await told(a), await told_without_a_seat()) == ((None, None, None), None)


@pytest.mark.anyio
async def test_nothing_is_sent_out_for_a_moved_organization_and_the_others_go_as_always(moved_database, monkeypatch):
    """AC9: the jobs that act on the world outside (a post, a newsletter, an ad, a webhook, a long job) — both organizations have one due; only the one that lives here is picked up, and the moved
    one's is not even begun (its new server does it; here it would go out and leave no trace)"""
    from app.core import database as dbm
    from app.core.database import Base
    from app.services import ads_boost_execution, background_jobs, delivery_dispatcher, desktop_limit_notice, newsletter_send_execution, publication_command

    async with own_database(moved_database) as eng:
        T = Base.metadata.tables
        due = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=5)
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
            for o in (a, b):
                gate = {"org_id": o["org"], "work_item_id": o["story"], "work_item_type": "story", "status": "approved", "resolver_id": o["owner_member"]}
                post = uuid.uuid4()
                await c.execute(T["gate"].insert().values(id=post, gate_type="external_publish", **gate))
                await c.execute(T["gate"].insert().values(id=uuid.uuid4(), gate_type=newsletter_send_execution._NEWSLETTER_SEND_GATE_TYPE, sealed_newsletter_scheduled_at=due, **gate))
                await c.execute(T["gate"].insert().values(id=uuid.uuid4(), gate_type=ads_boost_execution._ADS_BOOST_GATE_TYPE, sealed_ads_starts_at=due, **gate))
                await c.execute(T["publication_commands"].insert().values(id=uuid.uuid4(), org_id=o["org"], gate_id=post, destination=uuid.uuid4(), approved_version=uuid.uuid4(), requested_by_member_id=o["owner_member"], status="pending", scheduled_at=due))
                # what each tick puts right before it picks its work: a command that waited for a pause which is over, and a post that was begun and has no command. Refused, they would end the tick of everybody
                await c.execute(T["publication_commands"].insert().values(id=uuid.uuid4(), org_id=o["org"], gate_id=post, destination=uuid.uuid4(), approved_version=uuid.uuid4(), requested_by_member_id=o["owner_member"], status="blocked", failure_kind="paused"))
                await c.execute(T["channel_publications"].insert().values(id=uuid.uuid4(), org_id=o["org"], gate_id=post, version_id=uuid.uuid4(), connection_id=uuid.uuid4(), channel="threads", status="container_created", created_at=due - dt.timedelta(minutes=5)))
                await c.execute(T["delivery_jobs"].insert().values(id=uuid.uuid4(), org_id=o["org"], kind="org_webhook", payload={}, status="pending"))
                await c.execute(T["background_jobs"].insert().values(id=uuid.uuid4(), org_id=o["org"], kind="channel_video_confirm", status="pending", requested_by_member_id=o["owner_member"]))
                # «working again» of a computer: a chat line. Two sessions each: the organization is the computer's, one step away from the session's row
                setup = uuid.uuid4()
                await c.execute(T["desktop_setups"].insert().values(id=setup, org_id=o["org"], device_name="mac", code_challenge="c", code_hash=setup.hex, expires_at=due))
                for key in ("s-1", "s-2"):
                    await c.execute(T["desktop_sessions"].insert().values(id=uuid.uuid4(), setup_id=setup, agent_member_id=o["owner_member"], session_key=key, runtime="claude", state="working", state_at=due,
                                                                          last_report_seq=1, limited=False, limit_cleared_at=due))
        await M.switch_on(eng, a["org"], NEW)
        begun: dict[str, list] = {}

        def note(name):
            async def begin(_db, *args, **kw):
                begun.setdefault(name, []).append(kw["org_id"] if "org_id" in kw else args[0].org_id)
            return begin

        async def one_second(*_a, **_k):
            return 1

        monkeypatch.setattr(publication_command, "_process_one_command", note("post"))
        monkeypatch.setattr(publication_command, "command_worst_case_seconds", one_second)
        monkeypatch.setattr(newsletter_send_execution, "request_newsletter_send_command", note("newsletter"))
        monkeypatch.setattr(ads_boost_execution, "request_ads_boost_start", note("ad"))
        monkeypatch.setattr(desktop_limit_notice, "_lifted", note("working again"))
        monkeypatch.setattr(dbm, "async_session_factory", lambda: AsyncSession(eng, expire_on_commit=False))
        monkeypatch.setitem(background_jobs.HANDLERS, "channel_video_confirm", object())
        monkeypatch.setattr(background_jobs, "_worst_seconds", lambda _kind: 1)
        async with AsyncSession(eng, expire_on_commit=False) as s:
            await publication_command.process_due_publication_commands(s)
            await newsletter_send_execution.process_due_newsletter_sends(s)
            await ads_boost_execution.process_due_ads_boost_starts(s)
            assert await desktop_limit_notice.sweep_due_lifts(s) == 2
            while (job := await background_jobs._claim_next(s, remaining_seconds=100, skipped=set())) is not None:
                begun.setdefault("job", []).append(job.org_id)
        begun["webhook"] = [j["org_id"] for j in await delivery_dispatcher._claim_batch()]
        assert begun == {"post": [b["org"], b["org"]], "working again": [b["org"], b["org"]], **{k: [b["org"]] for k in ("newsletter", "ad", "job", "webhook")}}
        async with eng.connect() as c:
            commands = {o["org"]: sorted((await c.execute(text("SELECT status FROM publication_commands WHERE org_id = :o"), {"o": o["org"]})).scalars()) for o in (a, b)}
        assert commands == {a["org"]: ["blocked", "pending"], b["org"]: ["in_progress", "in_progress", "pending"]}


@pytest.mark.anyio
@pytest.mark.parametrize("name, word, row", [
    ("publication_commands", "in_progress", lambda o: {"gate_id": None, "destination": uuid.uuid4(), "approved_version": uuid.uuid4(), "requested_by_member_id": o["owner_member"]}),
    ("delivery_jobs", "claimed", lambda _o: {"kind": "org_webhook", "payload": {}}),
    ("background_jobs", "in_progress", lambda o: {"kind": "channel_video_confirm", "requested_by_member_id": o["owner_member"]}),
])
async def test_it_is_not_turned_on_while_a_worker_is_sending(moved_database, name, word, row):
    """AC9: a worker commits «I have this» and sends afterwards. Turned on in between, the post would go out and its record be refused: the command says so and changes nothing"""
    from app.core.database import Base
    from app.services.org_transfer.commands import moved_on_command

    async with own_database(moved_database) as eng:
        T, now = Base.metadata.tables, dt.datetime.now(dt.timezone.utc)
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
            ids = {}
            for o in (a, b):
                values = {**row(o), "id": uuid.uuid4(), "org_id": o["org"], "status": word, "claimed_at": now}
                if "gate_id" in values:
                    values["gate_id"] = uuid.uuid4()
                    await c.execute(T["gate"].insert().values(id=values["gate_id"], gate_type="external_publish", org_id=o["org"], work_item_id=o["story"], work_item_type="story", status="approved", resolver_id=o["owner_member"]))
                await c.execute(T[name].insert().values(**values))
                ids[o["org"]] = values["id"]
        said = await moved_on_command(eng, org=str(a["org"]), moved_to=NEW)
        assert not said.ok and "being sent out right now" in said.summary and "--app-is-stopped" in said.summary
        async with eng.connect() as c:
            assert await M.moved_orgs(c) == {}
        assert (await moved_on_command(eng, org=str(a["org"]), moved_to=NEW, app_is_stopped=True)).ok
        await M.switch_off(eng, a["org"])
        long_ago = now - dt.timedelta(seconds=M._sending()[name][1] + 1)  # a worker that died: nothing of it goes out any more
        async with eng.begin() as c:
            await c.execute(T[name].update().where(T[name].c.id == ids[a["org"]]).values(claimed_at=long_ago))
        assert (await moved_on_command(eng, org=str(a["org"]), moved_to=NEW)).ok  # (the other organization's own is still under way: it holds nothing up)


@pytest.mark.anyio
async def test_a_row_that_moved_while_a_job_measured_it_is_skipped_and_not_a_failure(moved_database, monkeypatch):
    """the job read both organizations' rows, then the switch came: the other one's is written, the moved one's is counted apart — and the next run does not even pick it (no failure piles up)"""
    import json

    from app.core.database import Base
    from app.routers import cron

    async with own_database(moved_database) as eng:
        T = Base.metadata.tables
        async with eng.begin() as c:
            a, b = await _seed_org(c, "moved"), await _seed_org(c, "stays")
            for o in (a, b):
                await c.execute(T["stories"].update().where(T["stories"].c.id == o["story"]).values(
                    outcome_status="pending", metric_definition={"source": "ga4"}, measure_after=dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=1)))
        measured = []

        async def measure(_fn, *_a):
            if not measured:
                await M.switch_on(eng, a["org"], NEW)
            measured.append(1)
            return {"outcome_status": "hit", "outcome_result": {"actual": 1}}

        monkeypatch.setattr(cron, "verify_cron", lambda _r: None)
        monkeypatch.setattr(cron.asyncio, "to_thread", measure)

        async def run():
            async with AsyncSession(eng) as s:
                d = json.loads((await cron.score_ga4_outcomes(None, s)).body)["data"]
                return {k: [x["id"] for x in d[k]] for k in ("scored", "failed", "moved")}

        assert await run() == {"scored": [str(b["story"])], "failed": [], "moved": [str(a["story"])]}
        assert await run() == {"scored": [], "failed": [], "moved": []}


@pytest.mark.anyio
async def test_a_refusal_is_never_taken_for_the_reason_of_another_sessions_error(moved_database):
    """one task, two sessions: each error is answered by what happened on ITS connection"""
    from sqlalchemy.exc import PendingRollbackError

    from app.models.pm import Story

    async with own_database(moved_database) as eng:
        async with eng.begin() as c:
            a, b, d = await _seed_org(c, "moved"), await _seed_org(c, "stays"), await _seed_org(c, "movedtoo")
        await M.switch_on(eng, a["org"], NEW)
        await M.switch_on(eng, d["org"], NEW)  # (to the same address: only the organization tells them apart)

        async def fail(session, sql, **values):
            with pytest.raises(DBAPIError) as e:
                await session.execute(text(sql), values)
            return M.refusal_behind(e.value)

        rename = "UPDATE stories SET title = 'x' WHERE id = :s"
        async with AsyncSession(eng) as other, AsyncSession(eng) as mine, AsyncSession(eng) as third:
            assert await fail(other, "SELECT 1/0") is None
            assert (await fail(mine, rename, s=a["story"]))["org_id"] == str(a["org"])
            assert (await fail(third, rename, s=d["story"]))["org_id"] == str(d["org"])
            assert await fail(other, "SELECT 1") is None  # «the transaction is aborted» — by its own division by zero
            assert (await fail(mine, "SELECT 1"))["org_id"] == str(a["org"])
            assert (await fail(third, "SELECT 1"))["org_id"] == str(d["org"])
            await mine.rollback()
            assert await fail(mine, "SELECT 1/0") is None and await fail(mine, "SELECT 1") is None  # a new transaction on the same connection
            await mine.rollback()
            # refused inside a savepoint that is taken back, and the SAME transaction is then ended by an error of its own
            await mine.execute(text("SAVEPOINT s"))
            assert (await fail(mine, rename, s=a["story"]))["org_id"] == str(a["org"])
            await mine.execute(text("ROLLBACK TO SAVEPOINT s"))
            assert await fail(mine, "SELECT 1/0") is None and await fail(mine, "SELECT 1") is None
            await mine.rollback()
            # refused, and the next transaction of that connection is ended by an error only the driver saw
            assert (await fail(mine, rename, s=a["story"]))["org_id"] == str(a["org"])
            await mine.rollback()
            await mine.execute(text("SELECT 1"))
            driver = (await (await mine.connection()).get_raw_connection()).driver_connection
            with pytest.raises(Exception, match="division by zero"):
                await driver.execute("SELECT 1/0")
            assert await fail(mine, "SELECT 1") is None

        async def flush(s, story, **change):
            row = await s.get(Story, story)
            for k, v in change.items():
                setattr(row, k, v)
            with pytest.raises(Exception):
                await s.flush()
            with pytest.raises(PendingRollbackError) as e:
                await s.execute(text("SELECT 1"))
            return M.refusal_behind(e.value)

        async with AsyncSession(eng) as mine, AsyncSession(eng) as other:
            assert (await flush(mine, a["story"], title="y"))["moved_to"] == NEW
            assert await flush(other, b["story"], title=None) is None

        # one refused, then another one of a second organization, and only then the first one's next statement: still the first one's own reason
        async with AsyncSession(eng) as mine, AsyncSession(eng) as third:
            for s, story in ((mine, a["story"]), (third, d["story"])):
                (await s.get(Story, story)).title = "z"
                with pytest.raises(DBAPIError):
                    await s.flush()
            for s, org in ((mine, a["org"]), (third, d["org"])):
                with pytest.raises(PendingRollbackError) as e:
                    await s.execute(text("SELECT 1"))
                assert M.refusal_behind(e.value)["org_id"] == str(org)


def test_no_route_answers_a_refused_write_with_an_error_of_its_own():
    """a route that catches everything and RETURNS its own error never reaches the one place that says «moved»: it must let the refusal through first (the scheduler's own routes are not read by anybody)"""
    import ast
    import pathlib

    found = []
    for p in sorted((pathlib.Path(__file__).resolve().parents[1] / "app/routers").rglob("*.py")):
        if p.name == "cron.py":
            continue
        for h in ast.walk(ast.parse(p.read_text(encoding="utf-8"))):
            if not isinstance(h, ast.ExceptHandler) or not (h.type is None or "Exception" in {getattr(n, "id", "") for n in ast.walk(h.type)}):
                continue
            answers = [r for r in ast.walk(h) if isinstance(r, ast.Return) and isinstance(r.value, ast.Call) and any(isinstance(n, ast.Constant) and n.value in range(500, 600) for n in ast.walk(r.value))]
            if answers and "refusal_behind" not in ast.unparse(h):
                found.append(f"{p.name}:{h.lineno}")
    assert found == []


def test_what_an_agent_reads_names_the_new_server_and_says_not_to_try_again():
    """AC5: the first line of a refused tool call, as the MCP server prints it"""
    from sprintable_mcp.api_client import SprintableApiError
    from sprintable_mcp.response import err

    org = M.MovedOrg(uuid.uuid4(), NEW, "2026-12-22T00:00:00+00:00")
    answer = M.refusal_answer(org)
    line = err(SprintableApiError(M.MOVED_STATUS, answer["message"], {"error": answer}, code=answer["code"]))[0].text.splitlines()[0]
    assert line.startswith("Error: ORG_MOVED: ")
    assert NEW in line and "nothing was saved" in line and "trying again here will not work" in line and "with a key issued there" in line
