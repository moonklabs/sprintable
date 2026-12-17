"""story 5154 piece 1 — export one organization from a real (alembic-migrated) database: its rows are all there, the other organization's are not, and no secret is."""
from __future__ import annotations

import datetime as dt
import json
import os
import stat
import uuid
import zipfile
from pathlib import Path

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]

NOW = dt.datetime(2026, 12, 7, 2, 0, 0, tzinfo=dt.timezone.utc)
PASSWORD_HASH = "$2b$12$abcdefghijklmnopqrstuuVERYSECRETHASHVALUE0123456789abcdefghij"
KEY_HASH = "keyhash-SECRET-0123456789abcdef0123456789abcdef"
TOTP = "JBSWY3DPEHPK3PXP-TOTP-SECRET"
WEBHOOK_SECRET = "whsec-SECRET-should-never-leave"
INVITE_TOKEN = "invite-TOKEN-should-never-leave-0123456789"


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _async_url() -> str:
    url = _REAL_DB_URL or ""
    for prefix in ("postgresql+psycopg2://", "postgresql+asyncpg://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix):]
    return url


async def _seed_org(conn, label: str) -> dict:
    """one organization with a person, an agent, a project, a conversation with messages, a story, a doc — and the secrets that must stay home"""
    from app.core.database import Base

    T = Base.metadata.tables
    ids = {k: uuid.uuid4() for k in ("org", "user", "owner_member", "agent", "project", "conv", "msg1", "msg2", "story", "doc", "key", "hook", "invite")}
    ids["email"] = f"{label}-{uuid.uuid4().hex[:6]}@example.test"
    tag = uuid.uuid4().hex[:8]  # the test database is kept between runs: unique values must be new each time
    ids["secrets"] = {"password": f"{PASSWORD_HASH}-{tag}", "key": f"{KEY_HASH}-{tag}", "totp": f"{TOTP}-{tag}", "webhook": f"{WEBHOOK_SECRET}-{tag}", "invite": f"{INVITE_TOKEN}-{tag}"}
    sec = ids["secrets"]
    await conn.execute(T["organizations"].insert().values(id=ids["org"], name=f"Org {label}", slug=f"org-{label}-{uuid.uuid4().hex[:6]}"))
    await conn.execute(T["users"].insert().values(
        id=ids["user"], email=ids["email"], hashed_password=sec["password"], totp_secret=sec["totp"], totp_enabled=True, display_name=f"Person {label}",
        last_org_id=ids["org"], last_project_id=ids["project"] if False else None,
    ))
    await conn.execute(T["org_members"].insert().values(org_id=ids["org"], user_id=ids["user"], role="owner"))
    await conn.execute(T["members"].insert().values(id=ids["owner_member"], org_id=ids["org"], type="human", user_id=ids["user"], name=f"Person {label}", org_role="owner"))
    await conn.execute(T["members"].insert().values(id=ids["agent"], org_id=ids["org"], type="agent", name=f"Agent {label}", owner_member_id=ids["owner_member"]))
    await conn.execute(T["projects"].insert().values(id=ids["project"], org_id=ids["org"], name=f"Project {label}"))
    await conn.execute(T["project_access"].insert().values(project_id=ids["project"], org_member_id=None, member_id=ids["owner_member"]))
    await conn.execute(T["conversations"].insert().values(id=ids["conv"], org_id=ids["org"], project_id=ids["project"]))
    for k, text_ in (("msg1", f"hello from {label}"), ("msg2", f"한글 메시지 {label}")):
        await conn.execute(T["conversation_messages"].insert().values(id=ids[k], conversation_id=ids["conv"], content=text_, sender_id=ids["owner_member"]))
    await conn.execute(T["stories"].insert().values(id=ids["story"], org_id=ids["org"], project_id=ids["project"], title=f"Story {label}"))
    await conn.execute(T["docs"].insert().values(id=ids["doc"], org_id=ids["org"], project_id=ids["project"], title=f"Doc {label}", slug=f"doc-{label}-{uuid.uuid4().hex[:6]}"))
    # the things that stay home
    await conn.execute(T["agent_api_keys"].insert().values(id=ids["key"], team_member_id=ids["agent"], member_id=ids["agent"], key_prefix="sk_test", key_hash=sec["key"]))
    await conn.execute(T["webhook_configs"].insert().values(id=ids["hook"], org_id=ids["org"], member_id=ids["agent"], url="https://example.test/hook", secret=sec["webhook"]))
    await conn.execute(T["org_invites"].insert().values(
        id=ids["invite"], organization_id=ids["org"], email=f"invitee-{label}@example.test", token=sec["invite"],
        expires_at=NOW + dt.timedelta(days=7), created_by=ids["user"],
    ))
    return ids


async def _rows_in_db(conn, table: str, where_org: uuid.UUID | None = None) -> int:
    from sqlalchemy import func, select

    from app.core.database import Base
    from app.services.org_transfer.exporter import table_where

    t = Base.metadata.tables[table]
    q = select(func.count()).select_from(t)
    if where_org is not None:
        q = q.where(table_where(table, where_org))
    return (await conn.execute(q)).scalar_one()


def _read_bundle(path: Path) -> tuple[dict, dict[str, list[dict]], bytes]:
    with zipfile.ZipFile(path) as zf:
        manifest = json.loads(zf.read("manifest.json"))
        data = {n[len("data/"):-len(".jsonl")]: [json.loads(line) for line in zf.read(n).decode("utf-8").splitlines() if line] for n in zf.namelist() if n.startswith("data/")}
        everything = b"".join(zf.read(n) for n in zf.namelist())
    return manifest, data, everything


async def test_export_one_organization_has_its_rows_not_the_others_and_no_secrets(tmp_path):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.services.org_transfer.exporter import carried_tables, export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            a = await _seed_org(conn, "alpha")
            b = await _seed_org(conn, "beta")

        dest = tmp_path / "bundles" / "alpha.sprintable-org.zip"
        result = await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)

        # 1. the file is private to its owner (and its new folder too)
        assert stat.S_IMODE(os.stat(dest).st_mode) == 0o600
        assert stat.S_IMODE(os.stat(dest.parent).st_mode) == 0o700
        assert not [p for p in dest.parent.iterdir() if p.name.endswith(".part")], "no half-written file stays behind"
        assert result.manifest == manifest

        # 2. every carried table is in the bundle, and its row count is what the database holds for this organization
        assert sorted(data) == carried_tables()
        async with engine.connect() as conn:
            for name in carried_tables():
                assert len(data[name]) == manifest["tables"][name]["rows"], name
                if name != "users":
                    assert manifest["tables"][name]["rows"] == await _rows_in_db(conn, name, a["org"]), name

        # 3. the organization's own content is there, with its ids kept as they are
        by_id = lambda t: {r["id"] for r in data[t]}  # noqa: E731
        assert str(a["org"]) in by_id("organizations") and len(data["organizations"]) == 1
        assert {str(a["msg1"]), str(a["msg2"])} <= by_id("conversation_messages")
        assert str(a["story"]) in by_id("stories") and str(a["doc"]) in by_id("docs")
        assert {str(a["owner_member"]), str(a["agent"])} <= by_id("members")
        assert any(r["content"] == "한글 메시지 alpha" for r in data["conversation_messages"]), "Korean text is written as it is, not as \\u escapes"
        assert "\\u" not in "".join(r["content"] for r in data["conversation_messages"] if "한글" in r["content"])

        # 4. nothing of the other organization — not a row, not an id, not a word
        for name, rows in data.items():
            for r in rows:
                assert str(b["org"]) not in json.dumps(r), f"{name} carries the other organization's id"
        for k in ("user", "owner_member", "agent", "project", "conv", "msg1", "msg2", "story", "doc"):
            assert str(b[k]).encode() not in everything, f"the other organization's {k} is in the bundle"
        assert b["email"].encode() not in everything
        assert [r["id"] for r in data["users"]] == [str(a["user"])]

        # 5. the secrets stay home: the people's hash and 2-step secret are blanked, and the tables that hold keys / invites / webhook secrets are not in the bundle at all
        user = data["users"][0]
        assert user["hashed_password"] == "" and user["totp_secret"] is None and user["totp_enabled"] is False
        assert user["last_org_id"] is None and user["last_project_id"] is None
        for secret in a["secrets"].values():
            assert secret.encode() not in everything, f"secret leaked into the bundle: {secret[:12]}…"
        for table in ("agent_api_keys", "webhook_configs", "org_invites", "refresh_tokens"):
            assert table not in data and table in manifest["excluded"]
            assert manifest["excluded"][table]["reason"]

        # 6. the manifest says what this is
        assert "search_vector" not in manifest["tables"]["docs"]["columns"] and all("search_vector" not in r for r in data["docs"])
        assert manifest["format"] == "sprintable-org-bundle" and manifest["format_version"] == 2
        assert manifest["organization"]["id"] == str(a["org"])
        assert manifest["schema_head"]
        assert manifest["exported_at"] == NOW.isoformat()
        for name in carried_tables():
            import hashlib
            with zipfile.ZipFile(dest) as zf:
                assert hashlib.sha256(zf.read(f"data/{name}.jsonl")).hexdigest() == manifest["tables"][name]["sha256"], name
    finally:
        await engine.dispose()


async def test_export_of_a_missing_organization_leaves_no_file(tmp_path):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.services.org_transfer.exporter import OrgNotFoundError, export_org

    engine = create_async_engine(_async_url())
    try:
        dest = tmp_path / "x.zip"
        with pytest.raises(OrgNotFoundError):
            await export_org(engine, uuid.uuid4(), dest, exported_at=NOW)
        assert list(tmp_path.iterdir()) == []
    finally:
        await engine.dispose()


async def test_only_an_owner_of_the_organization_may_export_it():
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.access import NotOrgOwnerError, ensure_org_owner

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            a = await _seed_org(conn, "gamma")
            b = await _seed_org(conn, "delta")
            T = Base.metadata.tables
            # a plain member of org a
            member_user = uuid.uuid4()
            await conn.execute(T["users"].insert().values(id=member_user, email=f"plain-{uuid.uuid4().hex[:6]}@example.test", hashed_password=""))
            await conn.execute(T["org_members"].insert().values(org_id=a["org"], user_id=member_user, role="member"))
            await conn.execute(T["members"].insert().values(id=uuid.uuid4(), org_id=a["org"], type="human", user_id=member_user, name="Plain", org_role="member"))
        async with AsyncSession(engine) as db:
            assert await ensure_org_owner(db, a["org"], a["user"]) == a["owner_member"]
            for who, org in ((member_user, a["org"]), (b["user"], a["org"]), (uuid.uuid4(), a["org"])):
                with pytest.raises(NotOrgOwnerError):
                    await ensure_org_owner(db, org, who)
    finally:
        await engine.dispose()


async def test_a_row_of_this_organization_never_carries_a_reference_into_another_one(tmp_path):
    """a project access of A's project for B's member · a profile of A's agent in B's project · a block of B's member by A's: the table's own cutting column is A's, the OTHER reference is B's"""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org
    from app.services.org_transfer.ref_rules import ref_rules

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "eps")
            b = await _seed_org(conn, "zeta")
            # rows that belong with A and stay
            await conn.execute(T["project_access"].insert().values(project_id=a["project"], member_id=a["agent"]))
            await conn.execute(T["agent_project_profiles"].insert().values(member_id=a["agent"], project_id=a["project"]))
            await conn.execute(T["user_blocks"].insert().values(blocker_member_id=a["owner_member"], blocked_member_id=a["agent"]))
            # rows of A that name B
            cross_access = uuid.uuid4()
            await conn.execute(T["project_access"].insert().values(id=cross_access, project_id=a["project"], member_id=b["owner_member"]))
            await conn.execute(T["agent_project_profiles"].insert().values(member_id=a["agent"], project_id=b["project"]))
            await conn.execute(T["user_blocks"].insert().values(blocker_member_id=a["owner_member"], blocked_member_id=b["owner_member"]))
            await conn.execute(T["user_blocks"].insert().values(blocker_member_id=b["owner_member"], blocked_member_id=a["owner_member"]))
        dest = tmp_path / "eps.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)

        for k in ("org", "owner_member", "agent", "project", "user"):
            assert str(b[k]).encode() not in everything, f"the other organization's {k} is in the bundle"
        # the optional reference is written as empty, the row stays (counted) ; rows whose required reference is outside are left out (counted)
        cut = manifest["references_cut"]
        assert cut["optional_references_written_as_null"] == {"project_access.member_id": 1}
        assert cut["rows_left_out_for_a_required_reference_outside_the_organization"] == {"agent_project_profiles": 1, "user_blocks": 1}  # B blocks A is not A's row at all (its cutting column is B's)
        assert {r["id"]: r["member_id"] for r in data["project_access"]}[str(cross_access)] is None
        assert len(data["agent_project_profiles"]) == 1 and len(data["user_blocks"]) == 1
        assert manifest["tables"]["user_blocks"]["rows"] == 1

        # the general rule, for every table: each reference that is set lands on a row of the bundle
        ids = {t: {r["id"] for r in rows} for t, rows in data.items() if rows and "id" in rows[0]}
        stray = []
        for rule in ref_rules():
            if rule.table == "users" or rule.target_column != "id":
                continue
            held = set().union(*(ids.get(t, set()) for t in rule.targets))
            stray += [(rule.table, rule.column, r[rule.column]) for r in data[rule.table] if r.get(rule.column) and r[rule.column] not in held]
        assert stray == [], stray[:5]
    finally:
        await engine.dispose()


async def test_a_key_inside_a_configuration_column_does_not_leave(tmp_path):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    tag = uuid.uuid4().hex[:10]
    live, nested, shaped, profile_key = (f"sk_live_{tag}_A", f"nested-token-{tag}", f"sk-{tag}{'x' * 30}", f"profile-secret-{tag}")
    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "eta")
            await conn.execute(T["agent_deployments"].insert().values(
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="dep",
                config={"api_key": live, "model": "m-1", "max_tokens": 4096, "headers": {"Authorization": f"Bearer {nested}"}, "note": f"use {shaped} here"}))
            await conn.execute(T["agent_personas"].insert().values(
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="per", slug=f"per-{tag}", config={"password": nested, "tone": "calm", "role_template_id": "rt-1", "tool_allowlist": ["a", "b"]}))
            await conn.execute(T["agent_project_profiles"].insert().values(member_id=a["agent"], project_id=a["project"], agent_config={"client_secret": profile_key, "temperature": 0.2}))
        dest = tmp_path / "eta.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)

        for leaked in (live, nested, shaped, profile_key):
            assert leaked.encode() not in everything, f"a key left in a configuration column: {leaked[:10]}…"
        dep = data["agent_deployments"][0]["config"]
        # a configuration column is an allow list: only a string under a key the code reads stays, a number stays
        assert dep["model"] is None and dep["max_tokens"] == 4096 and dep["api_key"] is None and dep["note"] is None
        assert data["agent_personas"][0]["config"] == {"password": None, "tone": None, "role_template_id": "rt-1", "tool_allowlist": ["a", "b"]}
        assert data["agent_project_profiles"][0]["agent_config"] == {"client_secret": None, "temperature": 0.2}
        assert manifest["json_scrubbed"] == {"agent_deployments.config": 4, "agent_personas.config": 2, "agent_project_profiles.agent_config": 1}
        assert manifest["json_blanked_keys"] == {"agent_deployments.config": {"model": 1, "note": 1}, "agent_personas.config": {"tone": 1}}  # key NAMES, never values
        assert "agent_deployments.config" in manifest["json_policy"]["scrub"]
    finally:
        await engine.dispose()


async def test_typed_and_member_references_into_another_organization_do_not_leave(tmp_path):
    """the columns whose meaning depends on a sibling: `entity_id` + `entity_type` (a story of B on A's step run), `notifications.reference_id` + `reference_type`, and
    `agent_message_allowlist.allowed_id` (a member of B allowed to talk to A's agent)"""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "iota")
            b = await _seed_org(conn, "kappa")
            run = lambda entity: dict(  # noqa: E731
                org_id=a["org"], project_id=a["project"], entity_type="story", entity_id=entity, to_status="done", mode="shadow", correlation_id=uuid.uuid4(), transition_id=str(uuid.uuid4()))
            own_run, cross_run = uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["workflow_line_step_runs"].insert().values(id=own_run, **run(a["story"])))
            await conn.execute(T["workflow_line_step_runs"].insert().values(id=cross_run, **run(b["story"])))
            own_note, cross_note = uuid.uuid4(), uuid.uuid4()
            for nid, ref in ((own_note, a["story"]), (cross_note, b["story"])):
                await conn.execute(T["notifications"].insert().values(id=nid, org_id=a["org"], user_id=a["user"], type="x", title="t", reference_id=ref, reference_type="story"))
            await conn.execute(T["agent_message_allowlist"].insert().values(org_id=a["org"], agent_member_id=a["agent"], allowed_id=a["owner_member"]))
            await conn.execute(T["agent_message_allowlist"].insert().values(org_id=a["org"], agent_member_id=a["agent"], allowed_id=b["owner_member"]))
            await conn.execute(T["users"].update().where(T["users"].c.id == a["user"]).values(signup_utm_campaign=str(b["org"]), signup_referrer=f"https://attacker:pw{b['org']}@example.test/landing", signup_utm_source="src"))
        dest = tmp_path / "iota.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)

        for k in ("org", "owner_member", "story", "project", "user"):
            assert str(b[k]).encode() not in everything, f"the other organization's {k} is in the bundle"
        runs = {r["id"] for r in data["workflow_line_step_runs"]}
        assert str(own_run) in runs and str(cross_run) not in runs
        notes = {r["id"]: r["reference_id"] for r in data["notifications"]}
        assert notes[str(own_note)] == str(a["story"]) and notes[str(cross_note)] is None
        assert [r["allowed_id"] for r in data["agent_message_allowlist"]] == [str(a["owner_member"])]
        assert data["users"][0]["signup_utm_campaign"] is None and data["users"][0]["signup_referrer"] is None and data["users"][0]["signup_utm_source"] is None
        assert b"attacker" not in everything
        cut = manifest["references_cut"]
        assert cut["optional_references_written_as_null"]["notifications.reference_id"] == 1
        assert cut["rows_left_out_for_a_required_reference_outside_the_organization"]["workflow_line_step_runs"] == 1
        assert cut["rows_left_out_for_a_required_reference_outside_the_organization"]["agent_message_allowlist"] == 1
    finally:
        await engine.dispose()


async def test_a_key_in_camel_case_or_in_a_name_value_pair_does_not_leave(tmp_path):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    tag = uuid.uuid4().hex[:10]
    one, two, three = (f"opaque-{tag}-1", f"opaque-{tag}-2", f"opaque-{tag}-3")
    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "lambda")
            await conn.execute(T["agent_deployments"].insert().values(
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="dep",
                config={"apiKey": one, "env": [{"key": "api_key", "value": two}, {"name": "REGION", "value": "kr"}], "nested": {"clientSecret": three}, "model": "m"}))
        dest = tmp_path / "lambda.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)
        for leaked in (one, two, three):
            assert leaked.encode() not in everything
        cfg = data["agent_deployments"][0]["config"]
        assert cfg["model"] is None and cfg["env"][1] == {"name": None, "value": None}  # no allowed key: no string stays
    finally:
        await engine.dispose()


async def test_a_deactivated_or_erased_account_is_not_an_owner():
    from sqlalchemy import update
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.access import NotOrgOwnerError, ensure_org_owner

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            a = await _seed_org(conn, "mu")
        U = Base.metadata.tables["users"]
        async with AsyncSession(engine) as db:
            assert await ensure_org_owner(db, a["org"], a["user"]) == a["owner_member"]
        for change in ({"is_active": False}, {"deleted_at": NOW}):
            async with engine.begin() as conn:
                await conn.execute(update(U).where(U.c.id == a["user"]).values(**change))
            async with AsyncSession(engine) as db:
                with pytest.raises(NotOrgOwnerError):
                    await ensure_org_owner(db, a["org"], a["user"])
            async with engine.begin() as conn:
                await conn.execute(update(U).where(U.c.id == a["user"]).values(is_active=True, deleted_at=None))
    finally:
        await engine.dispose()


async def test_a_typed_reference_of_a_type_the_list_does_not_know_does_not_leave(tmp_path):
    """`reference_type = 'gizmo'` is no type the list knows — so «this id is a row of this organization» cannot be shown, and the id (here: another organization's story) stays home"""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "nu")
            b = await _seed_org(conn, "xi")
            note, run = uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["notifications"].insert().values(id=note, org_id=a["org"], user_id=a["user"], type="x", title="t", reference_id=b["story"], reference_type="gizmo"))
            await conn.execute(T["workflow_line_step_runs"].insert().values(
                id=run, org_id=a["org"], project_id=a["project"], entity_type="gizmo", entity_id=b["story"], to_status="done", mode="shadow", correlation_id=uuid.uuid4(),
                transition_id=str(uuid.uuid4())))
        dest = tmp_path / "nu.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)
        assert str(b["story"]).encode() not in everything
        assert {r["id"]: r["reference_id"] for r in data["notifications"]}[str(note)] is None
        assert str(run) not in {r["id"] for r in data["workflow_line_step_runs"]}
        assert manifest["references_cut"]["of_unknown_type"] == {"notifications.reference_id": 1, "workflow_line_step_runs.entity_id": 1}
    finally:
        await engine.dispose()


async def test_more_ways_a_secret_or_a_foreign_id_could_ride_along(tmp_path):
    """a routing-rule id of another organization in a log · a run id in a hitl request · a signed attachment link · short key names and flags · and the owner check inside the export"""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.access import NotOrgOwnerError
    from app.services.org_transfer.exporter import export_org

    tag = uuid.uuid4().hex[:10]
    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "omicron")
            b = await _seed_org(conn, "pi")
            rule_b = uuid.uuid4()
            await conn.execute(T["agent_routing_rules"].insert().values(id=rule_b, org_id=b["org"], project_id=b["project"], agent_id=b["agent"], name="b-rule"))
            await conn.execute(T["workflow_execution_logs"].insert().values(org_id=a["org"], project_id=a["project"], event_type="x", rule_id=rule_b))
            run_b = uuid.uuid4()
            # the run id is ANOTHER organization's run (a row of a table the bundle does not carry): it must not leave. (An id that names no row at all stays — piece 3b.)
            await conn.execute(T["agent_runs"].insert().values(id=run_b, org_id=b["org"], project_id=b["project"], agent_id=b["agent"], trigger="manual", status="running"))
            await conn.execute(T["agent_hitl_requests"].insert().values(
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], title="t", prompt="p", requested_for=a["owner_member"], run_id=run_b))
            gone_run = uuid.uuid4()  # a run that names no row at all (purged): stays as written — piece 3b
            await conn.execute(T["agent_hitl_requests"].insert().values(
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], title="t2", prompt="p", requested_for=a["owner_member"], run_id=gone_run))
            signed = f"https://storage.googleapis.com/bucket/file.png?X-Goog-Algorithm=G&X-Goog-Signature=sig{tag}&keep=1"
            await conn.execute(T["conversation_messages"].insert().values(
                conversation_id=a["conv"], content="with file", sender_id=a["owner_member"], attachments=[{"url": signed, "name": "file.png"}]))
            await conn.execute(T["agent_deployments"].insert().values(
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="dep",
                config={"pwd": f"pw-{tag}", "auth": f"au-{tag}", "args": [f"--token=tk-{tag}"], "dsn": f"postgres://user:dbpass{tag}@db.example.test/x", "mode": "fast"}))
        dest = tmp_path / "omicron.zip"
        # the owner check runs inside the export's own snapshot
        with pytest.raises(NotOrgOwnerError):
            await export_org(engine, a["org"], tmp_path / "no.zip", exported_at=NOW, requested_by=b["user"])
        assert not (tmp_path / "no.zip").exists() and not [p for p in tmp_path.iterdir() if p.name.endswith(".part")]
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, everything = _read_bundle(dest)

        assert str(rule_b).encode() not in everything and str(run_b).encode() not in everything
        assert data["workflow_execution_logs"][0]["rule_id"] is None
        assert {r["title"]: r["run_id"] for r in data["agent_hitl_requests"]} == {"t": None, "t2": str(gone_run)}
        for leaked in (f"sig{tag}", f"pw-{tag}", f"au-{tag}", f"tk-{tag}", f"dbpass{tag}"):
            assert leaked.encode() not in everything, leaked
        att = [r for r in data["conversation_messages"] if r["content"] == "with file"][0]["attachments"]
        assert att == [{"url": "https://storage.googleapis.com/bucket/file.png?keep=1", "name": "file.png"}]
        assert data["agent_deployments"][0]["config"]["mode"] is None
    finally:
        await engine.dispose()



async def test_an_allowed_key_cannot_carry_another_organizations_id_and_a_link_in_a_sentence_is_stripped(tmp_path):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    tag = uuid.uuid4().hex[:10]
    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "rho")
            b = await _seed_org(conn, "sigma")
            gate_own, gate_cross = uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["gate"].insert().values(id=gate_own, org_id=a["org"], work_item_id=a["story"], work_item_type="story", gate_type="x", neutral_facts={"project_id": str(a["project"]), "reason": "ok"}))
            await conn.execute(T["gate"].insert().values(id=gate_cross, org_id=a["org"], work_item_id=a["story"], work_item_type="story", gate_type="y", neutral_facts={"project_id": str(b["project"]), "reason": "ok"}))
            await conn.execute(T["agent_routing_rules"].insert().values(
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="r", action={"auto_reply_mode": "x", "forward_to_agent_id": str(b["agent"])}))
            await conn.execute(T["conversation_messages"].insert().values(
                conversation_id=a["conv"], content="m", sender_id=a["owner_member"], metadata={"caption": f"download https://s.example/f.png?X-Goog-Signature=SIG{tag}&expires=1 now."}))
        dest = tmp_path / "rho.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)
        for k in ("project", "agent"):
            assert str(b[k]).encode() not in everything, k
        facts = {r["id"]: r["neutral_facts"] for r in data["gate"]}
        assert facts[str(gate_own)] == {"project_id": str(a["project"]), "reason": "ok"}
        assert facts[str(gate_cross)] == {"project_id": None, "reason": "ok"}
        assert data["agent_routing_rules"][0]["action"] == {"auto_reply_mode": "x", "forward_to_agent_id": None}
        assert manifest["json_blanked_keys"]["gate.neutral_facts"] == {"project_id (an id outside this organization)": 1}
        assert f"SIG{tag}".encode() not in everything
        msg = [r for r in data["conversation_messages"] if r["content"] == "m"][0]["metadata"]
        assert msg == {"caption": "download https://s.example/f.png?expires=1 now."}
    finally:
        await engine.dispose()


async def test_ids_the_code_reads_in_a_persona_stay_and_a_signed_avatar_link_loses_its_signature(tmp_path):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    tag = uuid.uuid4().hex[:10]
    engine = create_async_engine(_async_url())
    rt_id = None
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "tau")
            base_p, child_p, rt_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["role_templates"].insert().values(id=rt_id, slug=f"rt-{tag}", name="rt", category="c", role_behaviors="x"))
            for pid, cfg in ((base_p, {}), (child_p, {"base_persona_id": str(base_p), "role_template_id": str(rt_id)})):
                await conn.execute(T["agent_personas"].insert().values(id=pid, org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name=f"p{pid}", slug=f"p-{pid}", config=cfg))
            await conn.execute(T["members"].update().where(T["members"].c.id == a["agent"]).values(avatar_url=f"https://storage.example/avatar.png?X-Amz-Signature=SIG{tag}&X-Amz-Credential=CRED{tag}&v=2"))
        dest = tmp_path / "tau.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)
        cfgs = {r["id"]: r["config"] for r in data["agent_personas"]}
        assert cfgs[str(child_p)] == {"base_persona_id": str(base_p), "role_template_id": str(rt_id)}
        assert f"SIG{tag}".encode() not in everything and f"CRED{tag}".encode() not in everything
        assert [r["avatar_url"] for r in data["members"] if r["id"] == str(a["agent"])] == ["https://storage.example/avatar.png?v=2"]
        assert manifest["signed_links_stripped"]["members.avatar_url"] == 1
    finally:
        # role_templates is a GLOBAL table (no org_id): a row left here is read by every later test on the same DB — test_migration_0166's «every template has an EN
        # role_behaviors» went red in CI shard 7 on `rt-<hex>` (PR 6251 run, 12-07). Organisation rows may stay behind; this one must not.
        if rt_id is not None:
            async with engine.begin() as conn:
                await conn.execute(Base.metadata.tables["role_templates"].delete().where(Base.metadata.tables["role_templates"].c.id == rt_id))
        await engine.dispose()


async def test_only_the_role_templates_the_personas_name_are_carried_and_the_receiving_server_keeps_its_own_row(tmp_path):
    """the platform's role templates are no organization's, but an agent persona names one: the bundle carries exactly the named rows. On the receiving server its own row wins — the same id is
    used as it is (never overwritten), the same slug under another id is the row the persona is pointed at (version differences counted), a template it lacks is put in as it came."""
    from sqlalchemy import select, text
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.exporter import export_org
    from app.services.org_transfer.importer import import_bundle
    from tests.org_transfer_empty_server import empty_server

    T = Base.metadata.tables
    tag = uuid.uuid4().hex[:10]
    same_id, same_slug, lacking, unnamed = (uuid.uuid4() for _ in range(4))
    ids = (same_id, same_slug, lacking, unnamed)
    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            a = await _seed_org(conn, "templates")
            for i, (rid, slug) in enumerate(((same_id, "same-id"), (same_slug, "same-slug"), (lacking, "lacking"), (unnamed, "unnamed"))):
                await conn.execute(T["role_templates"].insert().values(id=rid, slug=f"rt-{slug}-{tag}", name=f"template {slug}", category="c", role_behaviors="x", version=3))
            for rid in (same_id, same_slug, lacking):
                pid = uuid.uuid4()
                await conn.execute(T["agent_personas"].insert().values(id=pid, org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name=f"p{pid}", slug=f"p-{pid}", config={"role_template_id": str(rid)}))
            # the id written in upper case still names the template; a list under the key names nothing and must not fail the import (codex round 31)
            upper_p, list_p = uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["agent_personas"].insert().values(id=upper_p, org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="upper", slug=f"upper-{tag}", config={"role_template_id": str(same_slug).upper()}))
            await conn.execute(T["agent_personas"].insert().values(id=list_p, org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="listed", slug=f"listed-{tag}", config={"role_template_id": [str(same_slug)]}))
            # a stray value under the key must not fail the export
            await conn.execute(T["agent_personas"].insert().values(id=uuid.uuid4(), org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="stray", slug=f"stray-{tag}", config={"role_template_id": "not-an-id"}))
        dest = tmp_path / "templates.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, _ = _read_bundle(dest)
        assert sorted(r["id"] for r in data["role_templates"]) == sorted(str(i) for i in (same_id, same_slug, lacking))  # the unnamed one stays home
        assert manifest["tables"]["role_templates"]["kind"] == "referenced"

        async with empty_server() as there:
            async with there.begin() as c:
                await c.execute(T["role_templates"].insert().values(id=same_id, slug=f"rt-same-id-{tag}", name="this server's own", category="c", role_behaviors="own", version=4))
                other_id = uuid.uuid4()
                await c.execute(T["role_templates"].insert().values(id=other_id, slug=f"rt-same-slug-{tag}", name="this server's row", category="c", role_behaviors="own", version=5))
            with BundleReader(dest) as reader:
                report = await import_bundle(there, reader)
            assert report.role_templates["same_id_here"] == 1 and report.role_templates["same_slug_under_another_id"] == 1 and report.role_templates["put_in_as_it_came"] == 1
            assert report.role_templates["version_differs"] == 2 and report.role_templates["personas_pointed_at_the_row_here"] == 2  # the lower- and the upper-case persona
            async with there.connect() as c:
                rows = {str(r[0]): (r[1], r[2]) for r in (await c.execute(select(T["role_templates"].c.id, T["role_templates"].c.name, T["role_templates"].c.version))).all()}
                assert rows[str(same_id)] == ("this server's own", 4)  # not overwritten
                assert str(same_slug) not in rows and rows[str(other_id)] == ("this server's row", 5)
                assert rows[str(lacking)] == ("template lacking", 3)  # put in as it came
                pointed = {r[0]["role_template_id"] for r in (await c.execute(select(T["agent_personas"].c.config).where(T["agent_personas"].c.org_id == a["org"]))).all() if isinstance(r[0].get("role_template_id"), str)}
                assert {str(same_id), str(other_id), str(lacking)} <= pointed and str(same_slug) not in pointed
                by_persona = {str(r[0]): r[1] for r in (await c.execute(select(T["agent_personas"].c.id, T["agent_personas"].c.config).where(T["agent_personas"].c.org_id == a["org"]))).all()}
                assert by_persona[str(upper_p)] == {"role_template_id": str(other_id)}  # the upper-case id was met too
        # a dry run says the same and writes nothing
        async with empty_server() as dry:
            with BundleReader(dest) as reader:
                dry_report = await import_bundle(dry, reader, dry_run=True)
            assert dry_report.role_templates["put_in_as_it_came"] == 3
            async with dry.connect() as c:
                assert (await c.execute(text("SELECT count(*) FROM role_templates"))).scalar_one() == 0
    finally:
        # role_templates is a platform table (no org_id): a row left behind is read by every later test on the same DB
        async with engine.begin() as conn:
            await conn.execute(T["role_templates"].delete().where(T["role_templates"].c.id.in_(ids)))
        await engine.dispose()


async def test_a_post_gate_keeps_the_ids_of_its_own_draft_and_version_and_blanks_another_organizations(tmp_path):
    """story 5154 piece 3 — `gate.neutral_facts.draft_id / version_id` name the draft and version a post gate is about (site and channel posts). They are this organization's own rows,
    carried in the same bundle, so the gate must still point at them after the move; another organization's draft id is blanked."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "tau")
            b = await _seed_org(conn, "upsilon")
            ids = {}
            for who, o in (("a", a), ("b", b)):
                sd, sv, cd, cv = (uuid.uuid4() for _ in range(4))
                await conn.execute(T["site_post_drafts"].insert().values(id=sd, org_id=o["org"], work_item_id=o["story"], slug=f"s-{sd.hex[:8]}"))
                await conn.execute(T["site_post_versions"].insert().values(
                    id=sv, draft_id=sd, version=1, title="t", lang="ko", summary="s", body_md="b", body_sha256="0" * 64, author_member_id=o["owner_member"], author_kind="human"))
                await conn.execute(T["channel_post_drafts"].insert().values(id=cd, org_id=o["org"], work_item_id=o["story"], channel="threads", connection_id=uuid.uuid4()))
                await conn.execute(T["channel_post_versions"].insert().values(
                    id=cv, draft_id=cd, version=1, text="t", body_sha256="0" * 64, author_member_id=o["owner_member"], author_kind="human"))
                ids[who] = {"site_draft": sd, "site_version": sv, "channel_draft": cd, "channel_version": cv}
            gates = {k: uuid.uuid4() for k in ("site", "channel", "cross")}
            facts = {
                "site": {"draft_id": str(ids["a"]["site_draft"]), "version_id": str(ids["a"]["site_version"])},
                "channel": {"draft_id": str(ids["a"]["channel_draft"]), "version_id": str(ids["a"]["channel_version"])},
                "cross": {"draft_id": str(ids["b"]["site_draft"]), "version_id": str(ids["b"]["channel_version"])},
            }
            for k, gid in gates.items():
                await conn.execute(T["gate"].insert().values(id=gid, org_id=a["org"], work_item_id=a["story"], work_item_type="story", gate_type=k, neutral_facts=facts[k]))
        dest = tmp_path / "tau.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)
        got = {r["id"]: r["neutral_facts"] for r in data["gate"]}
        assert got[str(gates["site"])] == facts["site"]
        assert got[str(gates["channel"])] == facts["channel"]
        assert got[str(gates["cross"])] == {"draft_id": None, "version_id": None}
        # the rows the gates name are in the same bundle
        assert {r["id"] for r in data["site_post_drafts"]} >= {str(ids["a"]["site_draft"])}
        assert {r["id"] for r in data["channel_post_versions"]} >= {str(ids["a"]["channel_version"])}
        for k in ("site_draft", "site_version", "channel_draft", "channel_version"):
            assert str(ids["b"][k]).encode() not in everything, k
        assert manifest["json_blanked_keys"]["gate.neutral_facts"] == {"draft_id (an id outside this organization)": 1, "version_id (an id outside this organization)": 1}
    finally:
        await engine.dispose()


async def test_a_story_chat_proof_keeps_the_messages_it_quotes_and_drops_the_id_of_a_message_of_another_organization(tmp_path):
    """list item 7 — the story page draws a chat proof only if every quoted message keeps `message_id`, `author_id`, `content`, `created_at` and the proof its `start_message_id`
    (chat-proof-section.tsx). Those were blanked before; the message ids are this organization's rows (`conversation_messages` names ids now) and nobody else's."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "tau")
            b = await _seed_org(conn, "ypsilon")
            own, cross = uuid.uuid4(), uuid.uuid4()
            snap = lambda mid: {"message_id": str(mid), "author_id": str(a["owner_member"]), "content": "what was said", "created_at": "2026-12-01T00:00:00+00:00"}
            for rid, quoted in ((own, a["msg1"]), (cross, b["msg1"])):
                await conn.execute(T["entity_references"].insert().values(
                    id=rid, org_id=a["org"], source_type="story", source_field="proof", source_id=a["story"], target_type="chat_message", target_id=a["msg1"], form="proof",
                    proof_payload={"conversation_id": str(a["conv"]), "start_message_id": str(quoted), "end_message_id": str(quoted), "snapshot": [snap(quoted)]}))
        dest = tmp_path / "tau.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)
        got = {r["id"]: r["proof_payload"] for r in data["entity_references"]}
        assert got[str(own)] == {"conversation_id": str(a["conv"]), "start_message_id": str(a["msg1"]), "end_message_id": None, "snapshot": [snap(a["msg1"])]}
        # a quoted message of another organization: its words · author · time go with its id (PO 12-17) — the page would not draw the item anyway
        assert got[str(cross)]["start_message_id"] is None
        assert got[str(cross)]["snapshot"] == [{"message_id": None, "author_id": None, "content": None, "created_at": None}]
        assert str(b["msg1"]).encode() not in everything
        blanked = manifest["json_blanked_keys"]["entity_references.proof_payload"]
        from app.services.org_transfer.exporter import PROOF_FOREIGN_ITEM
        assert blanked[PROOF_FOREIGN_ITEM] == 1, "one line in the manifest per withheld item; the own item is not counted"
        assert blanked["end_message_id"] == 2 and blanked["start_message_id (an id outside this organization)"] == 1 and blanked["message_id (an id outside this organization)"] == 1
    finally:
        await engine.dispose()


async def test_the_ids_an_allowed_key_may_name_are_this_organizations_rows_of_the_listed_tables_and_nobody_elses():
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import organization_ids, table_where
    from app.services.org_transfer.registry import ID_NAMING_TABLES

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            a = await _seed_org(conn, "phi")
            b = await _seed_org(conn, "chi")
            ids_a = await organization_ids(conn, a["org"])
            ids_b = await organization_ids(conn, b["org"])
            assert str(a["org"]) in ids_a and str(b["org"]) not in ids_a
            seen = {}
            for t in ID_NAMING_TABLES:
                tt = Base.metadata.tables[t]
                own = {str(i) for i in (await conn.execute(select(tt.c.id).where(table_where(t, a["org"])))).scalars()}
                theirs = {str(i) for i in (await conn.execute(select(tt.c.id).where(table_where(t, b["org"])))).scalars()}
                assert own <= ids_a, t
                assert not (theirs - own) & ids_a, f"{t}: another organization's id is in this organization's set"
                seen[t] = len(own)
            # the seed has docs and a conversation, so the new tables are really exercised
            assert seen["docs"] > 0 and seen["conversations"] > 0 and seen["projects"] > 0 and seen["stories"] > 0
            assert str(a["story"]) in ids_a and str(b["story"]) not in ids_a and str(b["doc"]) not in ids_a
            assert ids_b.isdisjoint({str(i) for i in (await conn.execute(select(Base.metadata.tables["docs"].c.id).where(table_where("docs", a["org"])))).scalars()})
    finally:
        await engine.dispose()


async def test_a_sealed_record_is_carried_byte_for_byte_even_where_a_piece_looks_like_a_secret_and_a_deleted_one_stays_empty(tmp_path):
    """story 5154 piece 3 (PO decision 12-16) — `session_records.envelope` is sealed by the person's own devices (ct / sig / nonce …): a person's record stays until that person deletes
    it, and nothing on a server can open it. It is carried exactly as written — a piece that looks like a token, a link or a bearer string included — and a deleted record is `{}`."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    envs = {
        1: {"v": 1, "ct": "ghp_" + "a" * 36, "sig": "https://example.test/x?token=abc123&keep=1", "nonce": "Bearer abcdefghijklmnop12", "from": "device-a", "n": 7, "ok": True, "x": None},
        2: {"v": 1, "ct": "c2VhbGVk", "pad": ["AAAA", "BBBB"]},
        3: {},
    }
    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "psi")
            setup = uuid.uuid4()
            # the export keeps a record whose computer (setup) row is this organization's — a record of a setup that is gone is left out and counted (piece 5 measures that)
            await conn.execute(T["desktop_setups"].insert().values(id=setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=a["org"]))
            for n, env in envs.items():
                await conn.execute(T["session_records"].insert().values(
                    seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=a["org"], setup_id=setup, owner_id=a["owner_member"], conversation_id=a["conv"], record_id=f"r{n}",
                    kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=n, byte_size=1, envelope=env))
        dest = tmp_path / "psi.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, everything = _read_bundle(dest)
        got = {r["record_id"]: r["envelope"] for r in data["session_records"]}
        assert got == {f"r{n}": env for n, env in envs.items()}
        assert manifest["json_policy"]["sealed_carried_as_written"] == ["session_records.envelope"]
        assert "session_records.envelope" not in manifest["json_scrubbed"] and "session_records.envelope" not in manifest["json_blanked_keys"]
        assert "session_records.envelope" not in manifest["secret_shaped_strings"]  # not read at all, so not counted either
    finally:
        await engine.dispose()


def _record(T, a, setup, rid, n):
    return T["session_records"].insert().values(
        seq=3_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=a["org"], setup_id=setup, owner_id=a["owner_member"], conversation_id=a["conv"], record_id=rid,
        kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=n, byte_size=1, envelope={"v": 1, "ct": rid})


async def test_a_record_stays_in_the_export_when_its_computer_row_is_gone_and_goes_only_when_that_row_is_another_organizations(tmp_path):
    """story 5154 piece 3b (PO 12-16) — a session record is the organization's by ITS OWN row. The computer (`desktop_setups`) row it names is not carried and is removed when the person
    pairs again, so a record whose computer row is gone must still leave, `setup_id` as written. A record that names ANOTHER organization's computer row is the one thing refused — and
    counted in the manifest."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a, b = await _seed_org(conn, "gone-a"), await _seed_org(conn, "gone-b")
            gone, theirs, mine = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["desktop_setups"].insert().values(id=theirs, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=b["org"]))
            await conn.execute(T["desktop_setups"].insert().values(id=mine, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=a["org"]))
            for n, (rid, setup) in enumerate((("gone-1", gone), ("gone-2", gone), ("mine-1", mine), ("theirs-1", theirs)), start=1):
                await conn.execute(_record(T, a, setup, rid, n))
        dest = tmp_path / "gone.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, everything = _read_bundle(dest)
        got = {r["record_id"]: r["setup_id"] for r in data["session_records"]}
        assert got == {"gone-1": str(gone), "gone-2": str(gone), "mine-1": str(mine)}
        assert manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]["session_records"] == 1
        assert str(theirs) not in everything.decode("utf-8")
    finally:
        await engine.dispose()


async def test_an_insight_snapshot_of_a_hosted_site_post_leaves_by_its_kind_and_one_of_another_organizations_post_does_not(tmp_path):
    """story 5154 piece 3b — `insight_snapshots.publication_id` is a `site_posts` id when `publication_kind` is `site_post`, a `channel_publications` id when it is
    `channel_publication`. The rule used to read it as a channel publication only, so every snapshot of a hosted-site post was left out."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a, b = await _seed_org(conn, "ins-a"), await _seed_org(conn, "ins-b")
            posts = {}
            for key, ids in (("a", a), ("b", b)):
                posts[key] = uuid.uuid4()
                # the snapshot's rule only asks whether the post is a row of the organization (the post itself needs its own references to be exported — not asked here)
                await conn.execute(T["site_posts"].insert().values(
                    id=posts[key], org_id=ids["org"], lang="ko", slug=f"p-{uuid.uuid4().hex[:8]}", title=f"t-{key}", summary="s", body_md="b", published_at=NOW,
                    source_story_id=ids["story"], gate_id=uuid.uuid4()))
            snaps = {}
            for key, ids, post in (("mine", a, posts["a"]), ("theirs", a, posts["b"])):
                sid = uuid.uuid4()
                snaps[key] = sid
                await conn.execute(T["insight_snapshots"].insert().values(
                    id=sid, org_id=ids["org"], publication_id=post, publication_kind="site_post", work_item_id=ids["story"], channel="hosted_site", due_at=NOW))
        dest = tmp_path / "ins.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, _ = _read_bundle(dest)
        assert [r["id"] for r in data["insight_snapshots"]] == [str(snaps["mine"])]
        assert manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]["insight_snapshots"] == 1
    finally:
        await engine.dispose()


async def test_a_deletion_log_stays_when_the_thing_it_names_is_gone_and_goes_only_when_it_names_another_organizations_row(tmp_path):
    """story 5154 piece 3b — a deletion log names what was deleted, so the row is gone by design: every log of a deleted story, doc, project … used to be left out. The batch that retires
    agents writes `entity_type="agent_retire"`, `entity_id` = the organization itself."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a, b = await _seed_org(conn, "del-a"), await _seed_org(conn, "del-b")
            gone = uuid.uuid4()
            logs = {"gone-story": ("story", gone), "live-story": ("story", a["story"]), "retire": ("agent_retire", a["org"]), "theirs": ("story", b["story"]), "odd-kind": ("gizmo", gone)}
            for key, (kind, ent) in logs.items():
                await conn.execute(T["deletion_audit_logs"].insert().values(id=uuid.uuid4(), org_id=a["org"], actor_id=a["owner_member"], entity_type=kind, entity_id=ent, entity_title=key))
        dest = tmp_path / "del.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, everything = _read_bundle(dest)
        assert sorted(r["entity_title"] for r in data["deletion_audit_logs"]) == ["gone-story", "live-story", "retire"]
        assert manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]["deletion_audit_logs"] == 2  # another organization's story · a kind nobody knows
        assert str(b["story"]) not in everything.decode("utf-8")
    finally:
        await engine.dispose()


async def test_a_gate_and_evidence_of_a_task_or_a_standalone_anchor_stay_and_one_of_another_organizations_task_does_not(tmp_path):
    """story 5154 piece 3b — `gate.work_item_id` and `evidence.work_item_id` name a story, a task, a doc, an epic … — the row's own `work_item_type` says which. The rule read them as
    stories only, so a task's gate and a task's evidence were left out."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a, b = await _seed_org(conn, "wi-a"), await _seed_org(conn, "wi-b")
            task_a, task_b, anchor = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["tasks"].insert().values(id=task_a, org_id=a["org"], story_id=a["story"], title="ta"))
            await conn.execute(T["tasks"].insert().values(id=task_b, org_id=b["org"], story_id=b["story"], title="tb"))
            await conn.execute(T["gate"].insert().values(id=uuid.uuid4(), org_id=a["org"], work_item_id=task_a, work_item_type="task", gate_type="qa_review"))
            await conn.execute(T["gate"].insert().values(id=uuid.uuid4(), org_id=a["org"], work_item_id=a["doc"], work_item_type="doc", gate_type="doc_approval"))
            await conn.execute(T["gate"].insert().values(id=anchor, org_id=a["org"], work_item_id=anchor, work_item_type="agent_decision", gate_type="agent_decision"))
            await conn.execute(T["gate"].insert().values(id=uuid.uuid4(), org_id=a["org"], work_item_id=task_b, work_item_type="task", gate_type="qa_review"))  # another organization's task
            for ref, (wid, wtype) in {"ev-task": (task_a, "task"), "ev-story": (a["story"], "story"), "ev-theirs": (task_b, "task")}.items():
                await conn.execute(T["evidence"].insert().values(id=uuid.uuid4(), org_id=a["org"], work_item_id=wid, work_item_type=wtype, type="url", ref=ref))
        dest = tmp_path / "wi.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, everything = _read_bundle(dest)
        assert sorted((r["work_item_type"], r["gate_type"]) for r in data["gate"]) == [("agent_decision", "agent_decision"), ("doc", "doc_approval"), ("task", "qa_review")]
        assert sorted(r["ref"] for r in data["evidence"]) == ["ev-story", "ev-task"]
        cut = manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]
        assert cut["gate"] == 1 and cut["evidence"] == 1
        assert str(task_b).encode() not in everything
    finally:
        await engine.dispose()


async def test_a_published_post_stays_when_the_story_it_came_from_was_deleted_and_one_naming_another_organizations_story_does_not(tmp_path):
    """story 5154 piece 3b — the story route hard-deletes a story and leaves the published posts made from it: the post is the organization's, and stays."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a, b = await _seed_org(conn, "post-a"), await _seed_org(conn, "post-b")
            gate = uuid.uuid4()
            await conn.execute(T["gate"].insert().values(id=gate, org_id=a["org"], work_item_id=a["story"], work_item_type="story", gate_type="site_post"))
            gone_story = uuid.uuid4()
            for slug, story in (("gone", gone_story), ("live", a["story"]), ("theirs", b["story"])):
                await conn.execute(T["site_posts"].insert().values(
                    id=uuid.uuid4(), org_id=a["org"], lang="ko", slug=f"{slug}-{uuid.uuid4().hex[:6]}", title=slug, summary="s", body_md="b", published_at=NOW, source_story_id=story, gate_id=gate))
        dest = tmp_path / "post.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, everything = _read_bundle(dest)
        assert sorted(r["title"] for r in data["site_posts"]) == ["gone", "live"]
        assert manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]["site_posts"] == 1
        assert str(b["story"]).encode() not in everything
    finally:
        await engine.dispose()


async def test_a_computer_row_with_no_organization_is_nobodys_else_and_its_record_stays(tmp_path):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "noorg")
            setup = uuid.uuid4()
            await conn.execute(T["desktop_setups"].insert().values(id=setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=None))
            await conn.execute(_record(T, a, setup, "noorg-1", 1))
        dest = tmp_path / "noorg.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        _, data, _ = _read_bundle(dest)
        assert [r["record_id"] for r in data["session_records"]] == ["noorg-1"]
    finally:
        await engine.dispose()


async def test_an_id_that_names_no_row_leaves_as_written_and_is_counted_per_column_and_another_organizations_row_does_not(tmp_path):
    """story 5154 piece 3c (PO 12-16) — the source database holds a comment by an erased person, a gate and a note of a deleted story: the row moves as it is, the id as written. The
    manifest counts, per column, the ids that left naming no row (so a transfer check can set that number beside the source's own); another organization's row still leaves out."""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.exporter import export_org

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a, b = await _seed_org(conn, "nil-a"), await _seed_org(conn, "nil-b")
            erased, gone_story = uuid.uuid4(), uuid.uuid4()
            for text_, who in (("by an erased person", erased), ("by a person here", a["owner_member"]), ("by another organization's member", b["owner_member"])):
                await conn.execute(T["story_comments"].insert().values(id=uuid.uuid4(), org_id=a["org"], story_id=a["story"], project_id=a["project"], created_by=who, content=text_))
            # an OPTIONAL id (a story's assignee): one of ours, one that names nothing, one of another organization's member
            loose = uuid.uuid4()  # a person who belongs to no organization at all (invited and never placed)
            await conn.execute(T["users"].insert().values(id=loose, email=f"loose-{uuid.uuid4().hex[:8]}@example.test", hashed_password=f"{PASSWORD_HASH}-loose-{uuid.uuid4().hex[:8]}", display_name="Loose"))
            both = uuid.uuid4()  # a person who is a member of this organization AND of the other one: the registry carries them with this organization
            await conn.execute(T["users"].insert().values(id=both, email=f"both-{uuid.uuid4().hex[:8]}@example.test", hashed_password=f"{PASSWORD_HASH}-both-{uuid.uuid4().hex[:8]}", display_name="Both"))
            await conn.execute(T["org_members"].insert().values(org_id=a["org"], user_id=both, role="member"))
            await conn.execute(T["org_members"].insert().values(org_id=b["org"], user_id=both, role="member"))
            for title, who in (("assigned to a person of both", both), ("assigned to ours", a["owner_member"]), ("assigned to nobody known", erased), ("assigned to theirs", b["owner_member"]),
                               ("assigned to their person", b["user"]), ("assigned to a person of no organization", loose), ("assigned to our person", a["user"])):
                await conn.execute(T["stories"].insert().values(id=uuid.uuid4(), org_id=a["org"], project_id=a["project"], title=title, assignee_id=who))
            await conn.execute(T["gate"].insert().values(id=uuid.uuid4(), org_id=a["org"], work_item_id=gone_story, work_item_type="story", gate_type="qa_review"))
            await conn.execute(T["evidence"].insert().values(id=uuid.uuid4(), org_id=a["org"], work_item_id=gone_story, work_item_type="story", type="url", ref="of-a-deleted-story"))
            await conn.execute(T["evidence"].insert().values(id=uuid.uuid4(), org_id=a["org"], work_item_id=b["story"], work_item_type="story", type="url", ref="of-another-organizations-story"))
        dest = tmp_path / "nil.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, everything = _read_bundle(dest)
        assert sorted(r["content"] for r in data["story_comments"]) == ["by a person here", "by an erased person"]
        assert [r["work_item_id"] for r in data["gate"]] == [str(gone_story)]
        assert [r["ref"] for r in data["evidence"]] == ["of-a-deleted-story"]
        kept = manifest["references_kept_naming_no_row"]
        assert kept["story_comments.created_by"] == 1 and kept["gate.work_item_id"] == 1 and kept["evidence.work_item_id"] == 1
        assignee = {r["title"]: r["assignee_id"] for r in data["stories"] if r["title"].startswith("assigned")}
        assert assignee == {"assigned to ours": str(a["owner_member"]), "assigned to nobody known": str(erased), "assigned to theirs": None, "assigned to their person": None,
                            "assigned to a person of no organization": str(loose), "assigned to our person": str(a["user"]), "assigned to a person of both": str(both)}
        # the one naming nobody and the person of no organization (no organization's row is named, so nothing says it is another's); the two written as NULL are the «cut» count, not this one
        assert kept["stories.assignee_id"] == 2
        assert kept.get("story_comments.story_id") is None  # a declared foreign key names a row, always
        cut = manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]
        assert cut["story_comments"] == 1 and cut["evidence"] == 1
        assert str(b["owner_member"]).encode() not in everything and str(b["story"]).encode() not in everything
    finally:
        await engine.dispose()


async def test_a_row_whose_parent_is_left_out_is_left_out_with_it_and_the_bundle_can_be_taken_in(tmp_path):
    """a story whose project is ANOTHER organization's is left out (it is not this organization's to carry) — and so is everything the database ties to that story, down the chain:
    otherwise the bundle holds rows naming a story it does not hold, and the receiving server refuses it"""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.exporter import export_org
    from app.services.org_transfer.importer import import_bundle
    from tests.org_transfer_empty_server import empty_server

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a, b = await _seed_org(conn, "orphan"), await _seed_org(conn, "orphan-other")
            theirs, role = uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["stories"].insert().values(id=theirs, org_id=a["org"], project_id=b["project"], title="story filed under their project"))
            await conn.execute(T["participation_role"].insert().values(id=role, org_id=a["org"], key=f"r-{uuid.uuid4().hex[:6]}", label="role"))
            for story in (theirs, a["story"]):
                await conn.execute(T["participation"].insert().values(id=uuid.uuid4(), org_id=a["org"], story_id=story, member_id=a["owner_member"], role_id=role))
        dest = tmp_path / "orphan.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, _ = _read_bundle(dest)
        assert [r["title"] for r in data["stories"]] == ["Story orphan"]
        left = manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]
        assert left["stories"] == 1 and left["participation"] == 1  # the story, and the row the database ties to it
        assert [r["story_id"] for r in data["participation"]] == [str(a["story"])]
    finally:
        await engine.dispose()
    async with empty_server() as target:
        with BundleReader(dest) as reader:
            report = await import_bundle(target, reader)
        assert report.tables["participation"].inserted == 1 and report.tables["stories"].inserted == 1


async def test_a_story_whose_project_is_gone_is_carried_as_it_is_where_the_database_holds_no_key_and_counted(tmp_path):
    """the development database holds stories (and goals, and what hangs on them) whose project row is gone: no key stops it. They are people's rows — they move as written, the manifest says
    which keys the source does not hold and how many rows name nothing; a receiving server that DOES hold the key refuses them, loudly, by the bundle audit"""
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.exporter import export_org
    from app.services.org_transfer.ref_rules import ref_rules
    from app.services.org_transfer.refs import RefIndex, audit

    engine = create_async_engine(_async_url())
    try:
        async with engine.begin() as conn:
            T = Base.metadata.tables
            a = await _seed_org(conn, "gone-project")
            gone, orphan, role = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
            await conn.execute(T["stories"].insert().values(id=orphan, org_id=a["org"], project_id=gone, title="story of a project that is gone"))
            await conn.execute(T["participation_role"].insert().values(id=role, org_id=a["org"], key=f"r-{uuid.uuid4().hex[:6]}", label="role"))
            await conn.execute(T["participation"].insert().values(id=uuid.uuid4(), org_id=a["org"], story_id=orphan, member_id=a["owner_member"], role_id=role))
            await conn.execute(T["story_activities"].insert().values(id=uuid.uuid4(), org_id=a["org"], story_id=orphan, project_id=gone, activity_type="x", created_by=a["owner_member"]))
        dest = tmp_path / "gone.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW, requested_by=a["user"])
        manifest, data, _ = _read_bundle(dest)
        assert sorted(r["title"] for r in data["stories"]) == ["Story gone-project", "story of a project that is gone"]
        assert len(data["participation"]) == 1 and len(data["story_activities"]) == 1
        assert "stories.project_id -> projects" in manifest["keys_not_enforced_by_source"]
        assert manifest["references_kept_naming_no_row"]["stories.project_id"] == 1 and manifest["references_kept_naming_no_row"]["story_activities.project_id"] == 1
        left = manifest["references_cut"]["rows_left_out_for_a_required_reference_outside_the_organization"]
        assert not left.get("stories") and not left.get("participation")
        # a database that holds no key on those columns takes the bundle; one that holds the model's keys finds the rows pointing at nothing
        with BundleReader(dest) as reader:
            assert [d for d in audit(reader, RefIndex(reader, frozenset())) if d.table == "stories"] == []
            held = frozenset((r.table, r.column) for r in ref_rules() if r.declared)
            assert [d.column for d in audit(reader, RefIndex(reader, held)) if d.table == "stories"] == ["project_id"]
    finally:
        await engine.dispose()
    # the importer asks the RECEIVING database: one that holds the key refuses the story (the audit says which key and how many rows), one that holds none takes it as written
    from sqlalchemy import text

    from app.services.org_transfer.importer import ImportRefused, import_bundle
    from tests.org_transfer_empty_server import empty_server

    async with empty_server() as holds_keys:
        with BundleReader(dest) as reader, pytest.raises(ImportRefused) as refused:
            await import_bundle(holds_keys, reader)
        assert any(p.startswith("stories.project_id: 1 row(s)") for p in refused.value.problems)
    async with empty_server() as holds_none:
        async with holds_none.begin() as c:
            for table in ("stories", "story_activities"):
                for (name,) in (await c.execute(text("SELECT conname FROM pg_constraint WHERE contype = 'f' AND conrelid = CAST(:t AS regclass) AND conkey && (SELECT array_agg(attnum) FROM pg_attribute WHERE attrelid = CAST(:t AS regclass) AND attname = 'project_id')"), {"t": table})).all():
                    await c.execute(text(f'ALTER TABLE {table} DROP CONSTRAINT "{name}"'))
        with BundleReader(dest) as reader:
            report = await import_bundle(holds_none, reader)
        assert report.tables["stories"].inserted == 2 and report.tables["participation"].inserted == 1 and report.tables["story_activities"].inserted == 1
    # …but where that project id is ANOTHER organization's row on the receiving server, the story is refused: a key the database does not hold still must not point into someone else's data
    async with empty_server() as holds_none_other_org:
        async with holds_none_other_org.begin() as c:
            for table in ("stories", "story_activities"):
                for (name,) in (await c.execute(text("SELECT conname FROM pg_constraint WHERE contype = 'f' AND conrelid = CAST(:t AS regclass) AND conkey && (SELECT array_agg(attnum) FROM pg_attribute WHERE attrelid = CAST(:t AS regclass) AND attname = 'project_id')"), {"t": table})).all():
                    await c.execute(text(f'ALTER TABLE {table} DROP CONSTRAINT "{name}"'))
            other_org = uuid.uuid4()
            await c.execute(Base.metadata.tables["organizations"].insert().values(id=other_org, name="Someone else", slug=f"else-{uuid.uuid4().hex[:6]}"))
            await c.execute(Base.metadata.tables["projects"].insert().values(id=gone, org_id=other_org, name="a project of someone else"))
        with BundleReader(dest) as reader, pytest.raises(ImportRefused) as refused_other:
            await import_bundle(holds_none_other_org, reader)
        assert any("stories.project_id" in p and "organization" in p for p in refused_other.value.problems), refused_other.value.problems


async def test_the_keys_are_read_from_the_tables_this_connection_reaches_not_from_a_table_of_the_same_name_elsewhere():
    """another schema on the search path may hold a table of the same name with a key this one lacks: the answer is about the table the connection really reads"""
    from sqlalchemy import text

    from app.services.org_transfer.ref_rules import enforced_foreign_keys
    from tests.org_transfer_empty_server import empty_server

    async with empty_server() as eng:
        async with eng.connect() as c:
            assert ("participation", "story_id") in await enforced_foreign_keys(c)  # the schema built for the test holds the model's key
        async with eng.begin() as c:
            for (name,) in (await c.execute(text("SELECT conname FROM pg_constraint WHERE contype = 'f' AND conrelid = CAST('participation' AS regclass) AND conkey && (SELECT array_agg(attnum) FROM pg_attribute WHERE attrelid = CAST('participation' AS regclass) AND attname = 'story_id')"))).all():
                await c.execute(text(f'ALTER TABLE participation DROP CONSTRAINT "{name}"'))
        async with eng.connect() as c:
            held = await enforced_foreign_keys(c)
        # the shared `public` tables sit behind this schema on the search path and DO hold participation.story_id: they are not the table this connection reads
        assert ("participation", "story_id") not in held


def test_the_keys_a_database_holds_reach_every_hop_of_a_chain_of_required_references(monkeypatch):
    from app.services.org_transfer import exporter
    from app.services.org_transfer.ref_rules import RefRule

    def rule(table, column, target):
        return RefRule(table=table, column=column, targets=(target,), nullable=False, declared=True, target_column="id", type_column=None, absent_ok=False)

    chain = {"participation": [rule("participation", "story_id", "stories")], "stories": [rule("stories", "sprint_id", "sprints")], "sprints": []}
    asked: list = []

    def rules_of(table, enforced=None):
        asked.append((table, enforced))
        return chain.get(table, [])

    monkeypatch.setattr(exporter, "_rules_of", rules_of)
    held = frozenset({("participation", "story_id")})
    exporter._row_leaves("participation", uuid.uuid4(), (), held)
    assert [t for t, _ in asked] == ["participation", "stories", "sprints"]
    assert all(e is held for _, e in asked), asked  # every hop is judged by the keys of the SAME database


def test_a_chain_of_required_references_that_leads_back_to_itself_ends(monkeypatch):
    """no two carried tables require each other today; if two ever do, the filter must still be built (the table already being resolved is checked by organization only)"""
    from app.services.org_transfer import exporter
    from app.services.org_transfer.ref_rules import RefRule

    def rule(table, column, target):
        return RefRule(table=table, column=column, targets=(target,), nullable=False, declared=True, target_column="id", type_column=None, absent_ok=False)

    cyc = {"stories": [rule("stories", "project_id", "projects")], "projects": [rule("projects", "org_id", "stories")]}
    monkeypatch.setattr(exporter, "_rules_of", lambda t, enforced=None: cyc.get(t, []))
    sql = str(exporter._row_leaves("stories", uuid.uuid4()).compile())
    # stories → (projects → (stories by organization only)): two nested selects, no more (the cycle ends) and no fewer (the chain is followed, not just the organization)
    assert sql.count("SELECT") == 2, sql

