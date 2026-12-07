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
        assert manifest["format"] == "sprintable-org-bundle" and manifest["format_version"] == 1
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
                org_id=a["org"], project_id=a["project"], agent_id=a["agent"], name="per", slug=f"per-{tag}", config={"password": nested, "tone": "calm"}))
            await conn.execute(T["agent_project_profiles"].insert().values(member_id=a["agent"], project_id=a["project"], agent_config={"client_secret": profile_key, "temperature": 0.2}))
        dest = tmp_path / "eta.zip"
        await export_org(engine, a["org"], dest, exported_at=NOW)
        manifest, data, everything = _read_bundle(dest)

        for leaked in (live, nested, shaped, profile_key):
            assert leaked.encode() not in everything, f"a key left in a configuration column: {leaked[:10]}…"
        dep = data["agent_deployments"][0]["config"]
        assert dep["model"] == "m-1" and dep["max_tokens"] == 4096 and dep["api_key"] is None and dep["note"] is None
        assert data["agent_personas"][0]["config"] == {"password": None, "tone": "calm"}
        assert data["agent_project_profiles"][0]["agent_config"] == {"client_secret": None, "temperature": 0.2}
        assert manifest["json_scrubbed"] == {"agent_deployments.config": 3, "agent_personas.config": 1, "agent_project_profiles.agent_config": 1}
        assert "agent_deployments.config" in manifest["json_policy"]["scrub"]
    finally:
        await engine.dispose()
