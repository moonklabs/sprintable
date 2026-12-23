"""story 5154 piece 2 — take a bundle into an EMPTY server and get the same organization: the same rows (byte for byte once exported again), the links that circle back on
themselves, no double on a second import, a clear refusal (table · column · count) for what cannot be taken, and nothing written when it fails.

The empty server is a fresh schema of the test database built from the models (`create_all`), reached through its own connection settings — so no second database is needed."""
from __future__ import annotations

import hashlib
import io
import json
import os
import uuid
import zipfile
from pathlib import Path

import pytest

from tests.org_transfer_tree_shape import develop_vs_main
from tests.org_transfer_empty_server import async_url as _async_url
from tests.org_transfer_empty_server import empty_server as _empty_server
from tests.test_5154_org_export_realdb import NOW, _seed_org

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _seed_extras(conn, ids: dict) -> dict:
    """the links that circle back: a document under a document and one that supersedes another · a reply in a thread · a folder in a folder · a comment ↔ node ↔ version
    circle of an artifact · a loop run ↔ its chosen artifact"""
    from app.core.database import Base

    T = Base.metadata.tables
    x = {k: uuid.uuid4() for k in ("doc2", "doc3", "reply", "folder1", "folder2", "art", "ver", "node", "cmt1", "cmt2", "loop1", "loop2", "asset", "lart")}
    org, project, owner = ids["org"], ids["project"], ids["owner_member"]
    await conn.execute(T["docs"].insert().values(id=x["doc2"], org_id=org, project_id=project, title="child", slug=f"c-{uuid.uuid4().hex[:6]}", parent_id=ids["doc"]))
    await conn.execute(T["docs"].insert().values(id=x["doc3"], org_id=org, project_id=project, title="newer", slug=f"n-{uuid.uuid4().hex[:6]}"))
    await conn.execute(T["docs"].update().where(T["docs"].c.id == ids["doc"]).values(superseded_by=x["doc3"]))
    await conn.execute(T["conversation_messages"].insert().values(id=x["reply"], conversation_id=ids["conv"], content="a reply", sender_id=owner, thread_id=ids["msg1"]))
    await conn.execute(T["asset_folders"].insert().values(id=x["folder1"], org_id=org, project_id=project, name="top"))
    await conn.execute(T["asset_folders"].insert().values(id=x["folder2"], org_id=org, project_id=project, name="inner", parent_id=x["folder1"]))
    await conn.execute(T["visual_artifacts"].insert().values(id=x["art"], org_id=org, project_id=project, title="art"))
    await conn.execute(T["artifact_versions"].insert().values(id=x["ver"], artifact_id=x["art"], version_number=1))
    await conn.execute(T["artifact_nodes"].insert().values(id=x["node"], artifact_id=x["art"], version_id=x["ver"], type="frame"))
    await conn.execute(T["artifact_comments"].insert().values(id=x["cmt1"], artifact_id=x["art"], org_id=org, project_id=project, content="c1", created_by=owner, node_id=x["node"]))
    await conn.execute(T["artifact_comments"].insert().values(id=x["cmt2"], artifact_id=x["art"], org_id=org, project_id=project, content="c2", created_by=owner, parent_id=x["cmt1"]))
    await conn.execute(T["artifact_versions"].update().where(T["artifact_versions"].c.id == x["ver"]).values(source_comment_id=x["cmt2"]))
    await conn.execute(T["assets"].insert().values(id=x["asset"], org_id=org, project_id=project, container="c", object_path=f"p/{uuid.uuid4().hex}", name="f.png"))
    await conn.execute(T["loop_runs"].insert().values(id=x["loop1"], org_id=org, project_id=project, title="loop", created_by_member_id=owner))
    await conn.execute(T["loop_runs"].insert().values(id=x["loop2"], org_id=org, project_id=project, title="child loop", created_by_member_id=owner, parent_loop_id=x["loop1"]))
    await conn.execute(T["loop_artifacts"].insert().values(
        id=x["lart"], org_id=org, loop_id=x["loop1"], asset_id=x["asset"], variant_group="g", variant_label="a", created_by_member_id=owner,
    ))
    await conn.execute(T["loop_runs"].update().where(T["loop_runs"].c.id == x["loop1"]).values(chosen_artifact_id=x["lart"]))
    return x


def _tables_of(path: Path) -> dict[str, str]:
    with zipfile.ZipFile(path) as zf:
        return {t: v["sha256"] for t, v in json.loads(zf.read("manifest.json"))["tables"].items()}


def _rewrite(src: Path, dst: Path, edit) -> Path:
    """a copy of a bundle with one table's rows edited (`edit(table, rows) -> rows`) and the manifest kept honest (checksum · count) — for the cases a database would never produce"""
    with zipfile.ZipFile(src) as zin:
        manifest = json.loads(zin.read("manifest.json"))
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
            for n in zin.namelist():
                if n == "manifest.json":
                    continue
                if n.startswith("files/"):
                    zout.writestr(n, zin.read(n))  # the files travel as they are
                    continue
                t = n[len("data/"):-len(".jsonl")]
                rows = [json.loads(line) for line in zin.read(n).decode().splitlines() if line]
                rows = edit(t, rows)
                body = "".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in rows).encode()
                zout.writestr(n, body)
                manifest["tables"][t]["rows"] = len(rows)
                manifest["tables"][t]["sha256"] = hashlib.sha256(body).hexdigest()
            zout.writestr("manifest.json", json.dumps(manifest))
    dst.write_bytes(out.getvalue())
    return dst


async def _export_seeded(tmp_path, label="alpha", extras=True, mutate=None, export_kwargs=None):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.services.org_transfer.exporter import export_org

    src = create_async_engine(_async_url())
    try:
        async with src.begin() as conn:
            ids = await _seed_org(conn, label)
            if extras:
                ids["x"] = await _seed_extras(conn, ids)
            if mutate:
                await mutate(conn, ids)
        res = await export_org(src, ids["org"], tmp_path / f"{label}.zip", exported_at=NOW, **(export_kwargs or {}))
    finally:
        await src.dispose()
    return ids, res.path


async def _count(eng, table):
    from sqlalchemy import func, select

    from app.core.database import Base

    async with eng.connect() as c:
        return (await c.execute(select(func.count()).select_from(Base.metadata.tables[table]))).scalar_one()


async def test_a_bundle_taken_into_an_empty_server_is_the_same_organization_and_a_second_time_adds_nothing(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.exporter import carried_tables, export_org
    from app.services.org_transfer.importer import import_bundle

    ids, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        # a dry run reads everything, reports everything, writes nothing
        with BundleReader(bundle) as r:
            dry = await import_bundle(target, r, dry_run=True)
        assert dry.dry_run and dry.inserted_total > 0
        assert await _count(target, "organizations") == 0 and await _count(target, "conversation_messages") == 0

        with BundleReader(bundle) as r:
            first = await import_bundle(target, r)
        for t, rep in first.tables.items():
            assert rep.inserted + rep.mapped_away == rep.bundle_rows, f"{t}: {rep}"
        assert first.inserted_total == sum(v["rows"] for v in json.loads(zipfile.ZipFile(bundle).read("manifest.json"))["tables"].values())

        # the links that circle back were all put in place
        from sqlalchemy import select

        from app.core.database import Base
        T = Base.metadata.tables
        x = ids["x"]
        async with target.connect() as c:
            assert (await c.execute(select(T["docs"].c.parent_id).where(T["docs"].c.id == x["doc2"]))).scalar_one() == ids["doc"]
            assert (await c.execute(select(T["docs"].c.superseded_by).where(T["docs"].c.id == ids["doc"]))).scalar_one() == x["doc3"]
            assert (await c.execute(select(T["conversation_messages"].c.thread_id).where(T["conversation_messages"].c.id == x["reply"]))).scalar_one() == ids["msg1"]
            assert (await c.execute(select(T["artifact_versions"].c.source_comment_id).where(T["artifact_versions"].c.id == x["ver"]))).scalar_one() == x["cmt2"]
            assert (await c.execute(select(T["artifact_comments"].c.node_id).where(T["artifact_comments"].c.id == x["cmt1"]))).scalar_one() == x["node"]
            assert (await c.execute(select(T["loop_runs"].c.chosen_artifact_id).where(T["loop_runs"].c.id == x["loop1"]))).scalar_one() == x["lart"]
            assert (await c.execute(select(T["members"].c.owner_member_id).where(T["members"].c.id == ids["agent"]))).scalar_one() == ids["owner_member"]

        # exported again from the new server, every table is byte for byte what it was (same rows · same order · same values)
        again = await export_org(target, ids["org"], tmp_path / "again.zip", exported_at=NOW)
        assert _tables_of(again.path) == _tables_of(bundle)
        assert sorted(_tables_of(again.path)) == carried_tables()

        # a second time adds nothing
        with BundleReader(bundle) as r:
            second = await import_bundle(target, r)
        assert second.inserted_total == 0
        assert all(rep.already_there == rep.bundle_rows - rep.mapped_away for rep in second.tables.values())
        assert await _count(target, "conversation_messages") == first.tables["conversation_messages"].inserted
        assert await _count(target, "organizations") == 1


async def test_a_reference_the_database_does_not_enforce_names_nothing_and_is_taken_but_not_another_organizations_row(tmp_path):
    """story 5154 piece 3c (PO 12-16) — a message from a member who is gone, a participant who is gone: the source holds the row with an id that names nothing, so it moves that way and the
    id arrives as written. The same ids naming a member of ANOTHER organization on the receiving server are refused, in table · column · count terms, nothing written."""
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    ghost = uuid.uuid4()

    async def mutate(conn, ids):
        T = Base.metadata.tables
        await conn.execute(T["conversation_messages"].insert().values(id=uuid.uuid4(), conversation_id=ids["conv"], content="from a ghost", sender_id=ids["agent"]))
        await conn.execute(T["conversation_messages"].insert().values(id=uuid.uuid4(), conversation_id=ids["conv"], content="from a ghost 2", sender_id=ids["agent"]))
        await conn.execute(T["conversation_participants"].insert().values(id=uuid.uuid4(), conversation_id=ids["conv"], member_id=ids["agent"]))

    def to_ghost(t, rows):
        if t == "conversation_messages":
            return [{**r, "sender_id": str(ghost)} if r["content"].startswith("from a ghost") else r for r in rows]
        if t == "conversation_participants":
            return [{**r, "member_id": str(ghost)} for r in rows]
        return rows

    ids, bundle0 = await _export_seeded(tmp_path, "ghost", extras=False, mutate=mutate)
    bundle = _rewrite(bundle0, tmp_path / "ghost-edited.zip", to_ghost)
    T = Base.metadata.tables
    # the ids name nothing here: they go in, as written
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            await import_bundle(target, r)
        m, cp = T["conversation_messages"], T["conversation_participants"]
        async with target.connect() as c:
            assert (await c.execute(select(m.c.sender_id).where(m.c.content.like("from a ghost%")))).scalars().all() == [ghost, ghost]
            assert (await c.execute(select(cp.c.member_id).where(cp.c.member_id == ghost))).scalars().all() == [ghost]
    # the ids name a member of ANOTHER organization on this server: refused, nothing written
    async with _empty_server() as target2:
        async with target2.begin() as c:
            other = await _seed_org(c, "holder6")
            await _another_person(c)
            await c.execute(T["members"].insert().values(id=ghost, org_id=other["org"], type="human", name="theirs"))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target2, r)
        text_ = str(e.value)
        assert "conversation_messages.sender_id: 2 row(s) name a row that belongs to another organization" in text_ and "conversation_participants.member_id: 1 row(s)" in text_
        assert str(ghost) in text_
        async with target2.connect() as c:  # the holder's own rows are there; none of the bundle's
            assert (await c.execute(select(T["conversation_messages"].c.id).where(T["conversation_messages"].c.content.like("from a ghost%")))).first() is None
            assert (await c.execute(select(T["organizations"].c.id).where(T["organizations"].c.id == ids["org"]))).first() is None


async def test_an_id_naming_a_person_of_no_organization_on_this_server_is_taken(tmp_path):
    """a user who belongs to no organization names no organization's row: not «another organization's» (story 5154 piece 3c, from the independent review)"""
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    loose = uuid.uuid4()

    async def mutate(conn, ids):
        T = Base.metadata.tables
        await conn.execute(T["conversation_messages"].insert().values(id=uuid.uuid4(), conversation_id=ids["conv"], content="from a loose person", sender_id=ids["agent"]))

    ids, bundle0 = await _export_seeded(tmp_path, "loose", extras=False, mutate=mutate)
    bundle = _rewrite(bundle0, tmp_path / "loose-edited.zip", lambda t, rows: [{**r, "sender_id": str(loose)} if r["content"] == "from a loose person" else r for r in rows] if t == "conversation_messages" else rows)
    T = Base.metadata.tables
    async with _empty_server() as target:
        async with target.begin() as c:
            await c.execute(T["users"].insert().values(id=loose, email=f"loose-{uuid.uuid4().hex[:8]}@example.test", hashed_password=f"pw-{uuid.uuid4().hex}", display_name="Loose"))
            await _another_person(c)
        with BundleReader(bundle) as r:
            await import_bundle(target, r)
        async with target.connect() as c:
            assert (await c.execute(select(T["conversation_messages"].c.sender_id).where(T["conversation_messages"].c.content == "from a loose person"))).scalars().all() == [loose]


async def test_a_declared_foreign_key_that_names_nothing_in_the_bundle_is_refused_or_emptied_when_it_may_be(tmp_path):
    """what the database enforces cannot name nothing: a `thread_id` that points at a message the bundle does not hold is refused (table · column · count), or emptied when the operator says
    so and the column may be NULL."""
    from sqlalchemy import func, select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    ghost = uuid.uuid4()

    async def mutate(conn, ids):
        T = Base.metadata.tables
        for i in range(2):
            await conn.execute(T["conversation_messages"].insert().values(id=uuid.uuid4(), conversation_id=ids["conv"], content=f"thread {i}", sender_id=ids["agent"], thread_id=ids["msg1"]))

    ids, bundle0 = await _export_seeded(tmp_path, "thread", extras=False, mutate=mutate)
    bundle = _rewrite(bundle0, tmp_path / "thread-edited.zip", lambda t, rows: [{**r, "thread_id": str(ghost)} if r["content"].startswith("thread ") else r for r in rows] if t == "conversation_messages" else rows)
    async with _empty_server() as target:
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "conversation_messages.thread_id: 2 row(s)" in str(e.value) and str(ghost) in str(e.value)
        assert await _count(target, "organizations") == 0
    async with _empty_server() as target2:
        with BundleReader(bundle) as r:
            rep = await import_bundle(target2, r, dangling="empty")
        assert rep.tables["conversation_messages"].emptied_refs == 2
        m = Base.metadata.tables["conversation_messages"]
        async with target2.connect() as c:
            assert (await c.execute(select(func.count()).select_from(m).where(m.c.content.like("thread %"), m.c.thread_id.is_(None)))).scalar_one() == 2


async def test_a_declared_foreign_key_that_lands_outside_the_bundle_is_named_before_the_database_complains(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    ids, bundle = await _export_seeded(tmp_path, "fk", extras=False)
    cut = _rewrite(bundle, tmp_path / "cut.zip", lambda t, rows: [r for r in rows if r["id"] != str(ids["project"])] if t == "projects" else rows)
    async with _empty_server() as target:
        with BundleReader(cut) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "conversations.project_id" in str(e.value) and "stories.project_id" in str(e.value) and "row(s)" in str(e.value)
        assert await _count(target, "organizations") == 0


async def test_a_person_with_the_same_email_under_another_id_is_refused_and_says_how_to_map_them(tmp_path):
    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    ids, bundle = await _export_seeded(tmp_path, "people", extras=False)
    T = Base.metadata.tables
    mine = uuid.uuid4()  # the owner the new server was set up with — same e-mail here, another id
    async with _empty_server() as target:
        async with target.begin() as c:
            await c.execute(T["users"].insert().values(id=mine, email=ids["email"].upper(), hashed_password="x"))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "users.email" in str(e.value) and f"--map-user {ids['user']}={mine}" in str(e.value) and await _count(target, "organizations") == 0


async def _owner_only_server(target, email="owner@local.sprintable", **kw):
    """this server as the app first starts it: ONE person, its owner, with an organization of their own"""
    from app.core.database import Base

    T = Base.metadata.tables
    mine, org = uuid.uuid4(), uuid.uuid4()
    async with target.begin() as c:
        await c.execute(T["users"].insert().values(id=mine, email=email, hashed_password="", **kw))
        await c.execute(T["organizations"].insert().values(id=org, name="My workspace", slug=f"mine-{uuid.uuid4().hex[:8]}"))
        await c.execute(T["org_members"].insert().values(org_id=org, user_id=mine, role="owner"))
    return mine, org


async def _another_person(conn):
    """a server with two people is one somebody can be invited to (the one-person guard of `_check_people` does not apply) — for tests that mean to reach a LATER refusal"""
    from app.core.database import Base

    await conn.execute(Base.metadata.tables["users"].insert().values(id=uuid.uuid4(), email=f"p-{uuid.uuid4().hex[:8]}@example.test", hashed_password=""))


async def _what_the_owner_sees(target, user_id, org_id):
    """the questions the app asks to draw the organization list and to let a person open an organization (repositories/organization.py): (the ids listed, the role in `org_id`)"""
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.repositories.organization import OrganizationRepository

    async with AsyncSession(target) as s:
        repo = OrganizationRepository(s)
        listed = {o.id for o in await repo.list_for_user(user_id)}
        role = await repo.get_member_role(org_id=org_id, user_id=user_id)
        await s.rollback()
    return listed, role


async def test_a_person_of_the_bundle_who_is_this_servers_owner_opens_the_organization_and_every_id_of_theirs_follows(tmp_path):
    """list item 8 — the app's own server has ONE person; the bundle's people have no account here. Before the map the organization was in and nobody could see it (404 / 403). The operator says which
    person of the bundle IS the server's owner; their row is not written and EVERY id of theirs — the four certain columns, the soft ones (`stories.assignee_id`), a typed one (a `user` reference) —
    names the server's own account."""
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    T = Base.metadata.tables

    async def mutate(conn, ids):
        await conn.execute(T["stories"].update().where(T["stories"].c.id == ids["story"]).values(assignee_id=ids["user"]))
        for kind, rid in (("user", ids["user"]), ("member", ids["owner_member"])):
            await conn.execute(T["notifications"].insert().values(org_id=ids["org"], user_id=ids["user"], type="t", title=kind, reference_type=kind, reference_id=rid))

    ids, bundle = await _export_seeded(tmp_path, "owner", extras=False, mutate=mutate)
    async with _empty_server() as target:
        mine, own_org = await _owner_only_server(target)
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r, user_map={str(ids["user"]).upper(): str(mine)})  # the id in either case is the same id
        assert rep.tables["users"].mapped_away == 1 and await _count(target, "users") == 1
        listed, role = await _what_the_owner_sees(target, mine, ids["org"])
        assert listed == {own_org, ids["org"]}, "the owner sees the organization that was taken in"
        assert role == "owner"
        async with target.connect() as c:
            assert (await c.execute(select(T["org_members"].c.user_id).where(T["org_members"].c.org_id == ids["org"]))).scalars().all() == [mine]
            assert (await c.execute(select(T["members"].c.user_id).where(T["members"].c.id == ids["owner_member"]))).scalar_one() == mine
            assert (await c.execute(select(T["stories"].c.assignee_id).where(T["stories"].c.id == ids["story"]))).scalar_one() == mine
            notes = {r[0]: (r[1], r[2]) for r in (await c.execute(select(T["notifications"].c.title, T["notifications"].c.reference_id, T["notifications"].c.user_id))).all()}
            assert notes["user"] == (mine, mine), "a reference TYPED as a user follows the person"
            assert notes["member"] == (ids["owner_member"], mine), "a member id is not a user id: it stays"
        assert {"org_members.user_id", "members.user_id", "notifications.user_id", "notifications.reference_id", "stories.assignee_id"} <= set(rep.people_rewritten)
        # the same bundle with the same map again adds nothing
        with BundleReader(bundle) as r:
            again = await import_bundle(target, r, user_map={str(ids["user"]): str(mine)})
        assert again.inserted_total == 0 and await _count(target, "users") == 1


async def test_a_server_with_one_person_refuses_a_bundle_without_a_map_before_writing_and_an_unreasonable_map_is_refused_too(tmp_path):
    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    T = Base.metadata.tables
    ids, bundle = await _export_seeded(tmp_path, "nobody", extras=False)
    async with _empty_server() as target:
        mine, _ = await _owner_only_server(target)
        for dry in (True, False):
            with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
                await import_bundle(target, r, dry_run=dry)
            text = str(e.value)
            assert "nobody who can open it" in text and f"users.id {ids['user']}" in text and f"users.id {mine}" in text and "--map-user" in text
            assert await _count(target, "organizations") == 1 and await _count(target, "members") == 0 and await _count(target, "users") == 1
        # the chosen map has to name a person the bundle holds and an account that can sign in
        for bad, why in (
            ({str(uuid.uuid4()): str(mine)}, "the bundle does not hold"),
            ({str(ids["user"]): str(uuid.uuid4())}, "this server does not have"),
            ({"not-an-id": str(mine)}, "not an id"),
        ):
            with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
                await import_bundle(target, r, user_map=bad)
            assert why in str(e.value) and await _count(target, "members") == 0
        # two people of the bundle cannot be one account here
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r, user_map={str(ids["user"]): str(mine), str(uuid.uuid4()): str(mine)})
        assert "same person" in str(e.value) and await _count(target, "members") == 0
        async with target.begin() as c:
            gone = uuid.uuid4()
            await c.execute(T["users"].insert().values(id=gone, email="gone@example.test", hashed_password="x", is_active=False))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r, user_map={str(ids["user"]): str(gone)})
        assert "cannot sign in" in str(e.value) and await _count(target, "members") == 0
    # a server that already has several people is a server somebody can invite from: no map needed, nothing refused
    async with _empty_server() as target:
        await _owner_only_server(target)
        await _owner_only_server(target, email="second@example.test")
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.inserted_total > 0 and rep.tables["users"].inserted == 1
        # and once the bundle's people are here, mapping one of them onto itself (the same id) is not a mapping
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r, user_map={str(ids["user"]): str(ids["user"])})
        assert "also holds under that id" in str(e.value)


async def test_a_bundle_already_in_is_not_refused_when_it_comes_again_even_where_its_one_person_is_the_only_person_the_server_has(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    ids, bundle = await _export_seeded(tmp_path, "again", extras=False)
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            assert (await import_bundle(target, r)).inserted_total > 0
        assert await _count(target, "users") == 1
        with BundleReader(bundle) as r:
            assert (await import_bundle(target, r)).inserted_total == 0


async def test_a_person_mapped_onto_the_account_that_has_their_e_mail_is_not_a_collision(tmp_path):
    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    ids, bundle = await _export_seeded(tmp_path, "samemail", extras=False)
    async with _empty_server() as target:
        mine, _ = await _owner_only_server(target, email=ids["email"].upper())  # the account here carries the person's e-mail under another id
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r, user_map={str(ids["user"]): str(mine)})
        assert rep.tables["users"].mapped_away == 1
        listed, role = await _what_the_owner_sees(target, mine, ids["org"])
        assert ids["org"] in listed and role == "owner"


async def test_a_bundle_person_who_is_here_but_cannot_sign_in_is_nobody_who_can_open_the_organization(tmp_path):
    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    ids, bundle = await _export_seeded(tmp_path, "inactive", extras=False)
    async with _empty_server() as target:
        await _owner_only_server(target)
        async with target.begin() as c:  # the bundle's owner id is on this server already — but deactivated
            await c.execute(Base.metadata.tables["users"].insert().values(id=ids["user"], email=f"gone-{uuid.uuid4().hex[:8]}@example.test", hashed_password="", is_active=False))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "nobody who can open it" in str(e.value) and await _count(target, "members") == 0
    async with _empty_server() as target:  # the same for one that was removed (still marked active)
        await _owner_only_server(target)
        async with target.begin() as c:
            await c.execute(Base.metadata.tables["users"].insert().values(id=ids["user"], email=f"rm-{uuid.uuid4().hex[:8]}@example.test", hashed_password="", deleted_at=__import__("datetime").datetime.now(__import__("datetime").timezone.utc)))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "nobody who can open it" in str(e.value)


async def test_a_person_mapping_with_no_users_in_the_bundle_is_refused_not_ignored():
    from types import SimpleNamespace

    from app.services.org_transfer.importer import ImportRefused, _check_people

    with pytest.raises(ImportRefused) as e:
        await _check_people(None, SimpleNamespace(tables={}), {str(uuid.uuid4()): str(uuid.uuid4())})
    assert "does not hold" in str(e.value)
    assert await _check_people(None, SimpleNamespace(tables={}), {}) == set()


async def test_a_map_together_with_dangling_empty_does_not_empty_the_account_the_person_became(tmp_path):
    """`--dangling empty` empties a column that points outside the bundle. The account a mapped person became is not in the bundle — but the bundle SAID the person (who is in it): it is asked of
    what the bundle says, so the person stays attached."""
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    ids, bundle = await _export_seeded(tmp_path, "dangle", extras=False)
    async with _empty_server() as target:
        mine, _ = await _owner_only_server(target)
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r, user_map={str(ids["user"]): str(mine)}, dangling="empty")
        listed, role = await _what_the_owner_sees(target, mine, ids["org"])
        assert ids["org"] in listed and role == "owner" and not rep.dangling
        async with target.connect() as c:
            from sqlalchemy import select

            from app.core.database import Base

            assert (await c.execute(select(Base.metadata.tables["members"].c.user_id).where(Base.metadata.tables["members"].c.id == ids["owner_member"]))).scalar_one() == mine
        assert rep.tables["members"].emptied_refs == 0 and rep.tables["org_members"].emptied_refs == 0


async def test_a_bundle_that_is_damaged_or_does_not_fit_is_refused_before_anything_is_written(tmp_path):
    from app.services.org_transfer.bundle import BundleError, BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    ids, bundle = await _export_seeded(tmp_path, "bad", extras=False)

    # 1. a byte changed after the manifest was written
    damaged = tmp_path / "damaged.zip"
    with zipfile.ZipFile(bundle) as zin, zipfile.ZipFile(damaged, "w") as zout:
        for n in zin.namelist():
            data = zin.read(n)
            if n == "data/stories.jsonl":
                data = data.replace(b"Story bad", b"Story BAD")
            zout.writestr(n, data)
    # 2. a file that is not a table of a bundle
    alien = tmp_path / "alien.zip"
    with zipfile.ZipFile(bundle) as zin, zipfile.ZipFile(alien, "w") as zout:
        for n in zin.namelist():
            zout.writestr(n, zin.read(n))
        zout.writestr("data/agent_api_keys.jsonl", b'{"key_hash":"x"}\n')
    # 3. a column this server does not have / a required one missing
    def extra_col(t, rows):
        return [{**r, "from_the_future": 1} for r in rows] if t == "labels" or t == "label" else rows
    newer = _rewrite(bundle, tmp_path / "newer.zip", extra_col)
    with zipfile.ZipFile(newer) as z:
        m = json.loads(z.read("manifest.json"))
    m["tables"]["label"]["columns"].append("from_the_future")
    with zipfile.ZipFile(newer) as zin, zipfile.ZipFile(tmp_path / "newer2.zip", "w") as zout:
        for n in zin.namelist():
            zout.writestr(n, json.dumps(m) if n == "manifest.json" else zin.read(n))
    # 4. not a zip at all
    junk = tmp_path / "junk.zip"
    junk.write_bytes(b"not a zip")

    async with _empty_server() as target:
        for path in (damaged, alien, junk):
            with pytest.raises(BundleError):
                with BundleReader(path) as r:
                    await import_bundle(target, r)
        with BundleReader(tmp_path / "newer2.zip") as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "label: the bundle has columns this server's table does not" in str(e.value)
        assert await _count(target, "organizations") == 0


async def test_a_failure_in_the_middle_leaves_nothing_behind_and_an_organization_slug_taken_by_another_is_refused(tmp_path):
    from sqlalchemy.exc import IntegrityError

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    T = Base.metadata.tables
    ids, bundle = await _export_seeded(tmp_path, "mid", extras=False)

    # a stories row with no title: the database refuses it after the organizations / projects / … before it were already written
    broken = _rewrite(bundle, tmp_path / "broken.zip", lambda t, rows: [{**r, "title": None} for r in rows] if t == "stories" else rows)
    async with _empty_server() as target:
        with BundleReader(broken) as r, pytest.raises(IntegrityError):
            await import_bundle(target, r)
        for t in ("organizations", "projects", "members", "users", "docs"):
            assert await _count(target, t) == 0, t

        async with target.begin() as c:
            await c.execute(T["organizations"].insert().values(id=uuid.uuid4(), name="Other", slug=json.loads(zipfile.ZipFile(bundle).read("manifest.json"))["organization"]["slug"]))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "organizations.slug" in str(e.value)
        assert await _count(target, "projects") == 0


async def test_a_row_that_loses_to_another_rows_unique_key_is_refused_by_name_and_the_whole_import_is_undone(tmp_path):
    from sqlalchemy import delete, select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    T = Base.metadata.tables
    ids, bundle = await _export_seeded(tmp_path, "uniq")
    folder = ids["x"]["folder1"]
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            await import_bundle(target, r)
        # the folder is gone here and a DIFFERENT folder (another id) now holds its name: the bundle's folder can neither be written nor be found
        async with target.begin() as c:
            row = (await c.execute(select(T["asset_folders"]).where(T["asset_folders"].c.id == folder))).mappings().one()
            await c.execute(delete(T["asset_folders"]).where(T["asset_folders"].c.parent_id == folder))
            await c.execute(delete(T["asset_folders"]).where(T["asset_folders"].c.id == folder))
            await c.execute(T["asset_folders"].insert().values({**dict(row), "id": uuid.uuid4()}))
            await c.execute(delete(T["conversation_messages"]).where(T["conversation_messages"].c.id == ids["msg1"]))
        before = await _count(target, "conversation_messages")
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "asset_folders" in str(e.value) and "unique key" in str(e.value)
        # undone: the message that was missing is still missing (the tables before asset_folders were written inside the same transaction, then rolled back)
        assert await _count(target, "conversation_messages") == before


# ---- the database at the other end is not the database of the code that runs the import (story 5154 piece 1, 12-16) ---------------------------------------------------------
#
# The app's own server runs the pinned `main`, the team's dev server `develop`. A bundle is taken only by a database at the migration head it was exported at (story 5154 goal 6, PO 12-21:
# «an old head never takes a new head's bundle» — `test_5154_org_import_schema_head_realdb.py` pins that refusal). Below, the SECOND line: for a database that says the same head but whose
# tables differ (the test makes one by dropping what develop alone has, as main would not have), the column fit is checked by name — and the refusals for the cases that do not fit.

async def _ddl(eng, *statements: str) -> None:
    from sqlalchemy import text

    async with eng.begin() as c:
        for s in statements:
            await c.execute(text(s))


async def test_a_database_at_the_same_head_but_without_the_develop_only_tables_takes_the_bundle_and_a_second_time_adds_nothing(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.exporter import export_org
    from app.services.org_transfer.importer import import_bundle
    from sqlalchemy.ext.asyncio import create_async_engine

    ids, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        only_tables, only_columns = develop_vs_main()
        await _ddl(
            target,
            *[f"DROP TABLE {t} CASCADE" for t in only_tables],
            *[f"ALTER TABLE {t} DROP COLUMN {c} CASCADE" for t, cols in only_columns.items() for c in cols],
        )
        with BundleReader(bundle) as r:
            first = await import_bundle(target, r)
        assert first.inserted_total > 0
        with BundleReader(bundle) as r:
            second = await import_bundle(target, r)
        assert second.inserted_total == 0
        # exporting from the old-shaped server gives the same tables, byte for byte
        again = await export_org(target, ids["org"], tmp_path / "again.zip", exported_at=NOW)
        assert _tables_of(again.path) == _tables_of(bundle)


async def test_a_database_that_lacks_a_column_the_bundle_carries_is_refused_by_name_and_nothing_is_written(tmp_path):
    import pytest

    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "ALTER TABLE conversation_messages DROP COLUMN content CASCADE")
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert any("conversation_messages" in p and "content" in p and "newer version" in p for p in e.value.problems), e.value.problems
        assert await _count(target, "organizations") == 0


async def test_a_database_that_needs_a_column_the_bundle_does_not_carry_is_refused_by_name(tmp_path):
    import pytest

    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "ALTER TABLE docs ADD COLUMN zz_5154 text NOT NULL")
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert any("docs" in p and "zz_5154" in p and "older version" in p for p in e.value.problems), e.value.problems
        assert await _count(target, "organizations") == 0


async def test_a_database_without_a_table_of_the_bundle_is_refused_as_missing_migrations(tmp_path):
    import pytest

    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    # isolated: with the shared schema behind it on the search path, a dropped table would just be found there
    async with _empty_server(isolated=True) as target:
        await _ddl(target, "DROP TABLE loop_artifacts CASCADE")
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert any("loop_artifacts" in p and "no such table" in p for p in e.value.problems), e.value.problems


async def test_a_database_column_the_bundle_does_not_carry_is_fine_when_it_fills_itself(tmp_path):
    """a newer database may have a NOT NULL column with a default (or nullable one): the bundle from the older version has no value for it and the database makes one"""
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "ALTER TABLE docs ADD COLUMN zz_default text NOT NULL DEFAULT 'filled'", "ALTER TABLE docs ADD COLUMN zz_null text")
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.inserted_total > 0
        from sqlalchemy import text

        async with target.connect() as c:
            assert (await c.execute(text("SELECT count(*) FROM docs WHERE zz_default <> 'filled'"))).scalar_one() == 0


async def test_a_foreign_key_only_the_database_has_decides_the_order_too(tmp_path):
    """a migration can add a key the model does not declare (project_access.member_id → members, measured on a database built by the migrations): the rows of the parent must come first"""
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "ALTER TABLE project_access ADD CONSTRAINT fk_zz_5154 FOREIGN KEY (member_id) REFERENCES members(id)")
        with BundleReader(bundle) as r:
            first = await import_bundle(target, r)
        assert first.tables["project_access"].inserted > 0
        with BundleReader(bundle) as r:
            assert (await import_bundle(target, r)).inserted_total == 0


async def test_a_number_the_bundle_brought_is_not_handed_out_again_by_the_servers_own_counter(tmp_path):
    """an identity column (activity_events.activity_seq) is written with the bundle's own number; the server's next ordinary insert must not hand the same number out again"""
    from sqlalchemy import text

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    number = 1_000_000 + uuid.uuid4().int % 1_000_000_000  # the shared test database keeps what earlier runs wrote: a number no other run used

    async def mutate(conn, ids):
        await conn.execute(Base.metadata.tables["activity_events"].insert().values(
            activity_id=uuid.uuid4(), org_id=ids["org"], project_id=ids["project"], verb="created", occurred_at=NOW, dedup_key=f"zz-{number}", activity_seq=number))

    ids, bundle = await _export_seeded(tmp_path, mutate=mutate)
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            dry = await import_bundle(target, r, dry_run=True)
        assert dry.sequences_moved == []
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.tables["activity_events"].inserted == 1 and "activity_events.activity_seq" in rep.sequences_moved
        async with target.begin() as c:
            ins = text("INSERT INTO activity_events (activity_id, org_id, project_id, verb, occurred_at, dedup_key) VALUES (:id, :org, :p, 'x', now(), 'zz-next') RETURNING activity_seq")
            nxt = (await c.execute(ins, {"id": uuid.uuid4(), "org": ids["org"], "p": ids["project"]})).scalar_one()
        assert nxt > number


async def test_a_row_already_here_with_another_circular_link_is_refused_not_left_wrong(tmp_path):
    """the links that circle back are written only for rows this run inserted; a row that is already on the server with another value must not stay wrong in silence"""
    from sqlalchemy import text

    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    ids, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            await import_bundle(target, r)
        async with target.begin() as c:
            await c.execute(text("UPDATE docs SET parent_id = NULL WHERE id = :i"), {"i": ids["x"]["doc2"]})
        before = await _count(target, "docs")
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "docs.parent_id" in str(e.value) and "1 row(s)" in str(e.value)
        async with target.connect() as c:
            assert (await c.execute(text("SELECT parent_id FROM docs WHERE id = :i"), {"i": ids["x"]["doc2"]})).scalar_one() is None
        assert await _count(target, "docs") == before
        # the same bundle again, with nothing changed, is still a quiet no-op
        async with target.begin() as c:
            await c.execute(text("UPDATE docs SET parent_id = :p WHERE id = :i"), {"p": ids["doc"], "i": ids["x"]["doc2"]})
        with BundleReader(bundle) as r:
            assert (await import_bundle(target, r)).inserted_total == 0


async def test_a_reference_to_a_table_the_bundle_does_not_carry_is_kept_and_counted_in_the_report(tmp_path):
    """session_records.setup_id points at a desktop setup — a table no bundle carries, and a column the database has no key on: kept as it is, and the report says how many"""
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    ids, bundle = await _export_seeded(tmp_path)

    setup = str(uuid.uuid4())

    def add_record(table, rows):
        if table != "session_records":
            return rows
        return [{"id": str(uuid.uuid4()), "seq": 1_000_000 + uuid.uuid4().int % 1_000_000_000, "org_id": str(ids["org"]), "setup_id": setup, "owner_id": str(ids["owner_member"]),
                 "conversation_id": str(ids["conv"]), "record_id": "r1", "kind": "chat_line", "rec_gen": 1, "writer": "w", "epoch": 1, "ctr": 1, "byte_size": 1, "envelope": {"a": 1},
                 "created_at": "2026-01-01T00:00:00+00:00", "replaced_at": None, "deleted_at": None}]

    with_record = _rewrite(bundle, tmp_path / "with_record.zip", add_record)
    async with _empty_server() as target:
        with BundleReader(with_record) as r:
            rep = await import_bundle(target, r)
        assert rep.tables["session_records"].inserted == 1
        assert rep.kept_refs_to_tables_not_carried.get("session_records.setup_id") == 1
        from sqlalchemy import text
        async with target.connect() as c:
            assert str((await c.execute(text("SELECT setup_id FROM session_records"))).scalar_one()) == setup  # kept as it was, not emptied and not changed
        with BundleReader(bundle) as r:
            assert (await import_bundle(target, r, dry_run=True)).kept_refs_to_tables_not_carried.get("session_records.setup_id") is None


async def test_a_counter_that_is_already_ahead_is_left_alone_and_one_not_yet_called_is_moved_when_it_would_collide(tmp_path):
    from sqlalchemy import text

    from app.services.org_transfer.importer import advance_sequences

    nxt = text("SELECT nextval(pg_get_serial_sequence('activity_events', 'activity_seq'))")
    async with _empty_server() as target:
        async with target.begin() as c:
            await c.execute(text("INSERT INTO activity_events (activity_id, org_id, project_id, verb, occurred_at, dedup_key, activity_seq) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', now(), 'a', 50)"))
        await _ddl(target, "ALTER TABLE activity_events ALTER COLUMN activity_seq RESTART WITH 100")  # not called: the next number is 100
        async with target.begin() as c:
            assert await advance_sequences(c, ["activity_events"]) == []  # 50 < 100: nothing to move
            assert (await c.execute(nxt)).scalar_one() == 100
        await _ddl(target, "ALTER TABLE activity_events ALTER COLUMN activity_seq RESTART WITH 50")  # not called, next would be 50 — a taken number
        async with target.begin() as c:
            assert await advance_sequences(c, ["activity_events"]) == ["activity_events.activity_seq"]
            assert (await c.execute(nxt)).scalar_one() == 51


async def test_the_same_link_spelled_another_way_or_left_out_of_an_older_bundle_is_not_a_difference(tmp_path):
    """`_deferred_differs` compares typed values (another spelling of one uuid is the same link) and says nothing about a column the bundle does not carry"""
    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import _deferred_differs, import_bundle

    ids, bundle = await _export_seeded(tmp_path)
    tbl = Base.metadata.tables["docs"]
    doc2, parent = str(ids["x"]["doc2"]), str(ids["doc"])
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            await import_bundle(target, r)
        async with target.connect() as c:
            same = await _deferred_differs(c, tbl, ["id"], ("parent_id",), [{"id": doc2, "parent_id": parent.upper()}])
            omitted = await _deferred_differs(c, tbl, ["id"], ("parent_id",), [{"id": doc2}])
            other = await _deferred_differs(c, tbl, ["id"], ("parent_id",), [{"id": doc2, "parent_id": str(uuid.uuid4())}])
        assert same == [] and omitted == []
        assert len(other) == 1 and other[0].startswith("docs.parent_id: 1 row(s)")


async def test_moving_a_counter_waits_for_a_writer_that_holds_a_row_lock_on_the_table(tmp_path):
    """a writer that did SELECT … FOR UPDATE and will draw from the counter next must make the move wait (lock timeout here), never slip between its read and its setval"""
    import asyncpg
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    from app.services.org_transfer.importer import advance_sequences

    async with _empty_server() as target:
        async with target.begin() as c:
            await c.execute(text("INSERT INTO activity_events (activity_id, org_id, project_id, verb, occurred_at, dedup_key, activity_seq) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', now(), 'a', 50)"))
        holder = await target.connect()
        try:
            await holder.begin()
            await holder.execute(text("SELECT activity_id FROM activity_events FOR UPDATE"))  # ROW SHARE
            async with target.begin() as c:
                await c.execute(text("SET LOCAL lock_timeout = '1s'"))
                with pytest.raises(DBAPIError) as e:
                    await advance_sequences(c, ["activity_events"])
                assert isinstance(e.value.orig.__cause__, asyncpg.exceptions.LockNotAvailableError) or "lock" in str(e.value).lower()
        finally:
            await holder.rollback()
            await holder.close()


async def test_a_sealed_record_arrives_on_the_new_server_exactly_as_it_left_and_goes_out_again_the_same(tmp_path):
    """story 5154 piece 3 (PO decision 12-16: a person's record stays until the person deletes it — it is carried sealed, never opened) — export → import → export again: every
    session record's envelope is the same JSON, row by row, and a deleted record is still `{}`. The computer (setup) row is not carried and is not there on the new server; the records
    still go out again with `setup_id` as written (piece 3b). Whether the phone finds them again through the re-paired computer is what piece 5 measures."""
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.exporter import export_org
    from app.services.org_transfer.importer import import_bundle

    setup = uuid.uuid4()
    envs = {
        "r1": {"v": 1, "ct": "ghp_" + "a" * 36, "sig": "https://example.test/x?token=abc123&keep=1", "nonce": "Bearer abcdefghijklmnop12", "from": "device-a", "n": 7, "ok": True, "x": None},
        "r2": {"v": 1, "ct": "c2VhbGVk", "pad": ["AAAA", "BBBB"], "nested": {"k": "dG9rZW4="}},
        "r3": {},
    }

    async def seed(conn, ids):
        T = Base.metadata.tables
        await conn.execute(T["desktop_setups"].insert().values(id=setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=ids["org"]))
        for n, (rid, env) in enumerate(envs.items(), start=1):
            await conn.execute(T["session_records"].insert().values(
                seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=ids["org"], setup_id=setup, owner_id=ids["owner_member"], conversation_id=ids["conv"], record_id=rid,
                kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=n, byte_size=1, envelope=env))

    ids, bundle = await _export_seeded(tmp_path, label="sealed", mutate=seed)
    T = Base.metadata.tables

    async def envelopes(eng):
        async with eng.connect() as c:
            return {r.record_id: r.envelope for r in (await c.execute(select(T["session_records"].c.record_id, T["session_records"].c.envelope)))}

    def digest(env):
        return hashlib.sha256(json.dumps(env, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.tables["session_records"].inserted == 3
        got = await envelopes(target)
        assert {k: digest(v) for k, v in got.items()} == {k: digest(v) for k, v in envs.items()}
        # (no computer row on the new server: the records still go out again — a record is the organization's by its own row, `setup_id` as written)
        again = await export_org(target, ids["org"], tmp_path / "sealed-again.zip", exported_at=NOW)
        assert _tables_of(again.path)["session_records"] == _tables_of(bundle)["session_records"]


async def test_two_records_without_a_computer_row_go_out_come_in_and_go_out_again_as_two(tmp_path):
    """story 5154 piece 3b (PO 12-16) — the computer (`desktop_setups`) row is not carried and may already be gone on the old server. Two session records that name no computer row:
    export → import → export again is two rows each time, `setup_id` the same as written."""
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.exporter import export_org
    from app.services.org_transfer.importer import import_bundle

    gone = uuid.uuid4()

    async def seed(conn, ids):
        T = Base.metadata.tables
        for n, rid in enumerate(("g1", "g2"), start=1):
            await conn.execute(T["session_records"].insert().values(
                seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=ids["org"], setup_id=gone, owner_id=ids["owner_member"], conversation_id=ids["conv"], record_id=rid,
                kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=n, byte_size=1, envelope={"v": 1, "ct": rid}))

    ids, bundle = await _export_seeded(tmp_path, label="nosetup", mutate=seed)
    def rows_of(path):
        with zipfile.ZipFile(path) as zf:
            return json.loads(zf.read("manifest.json"))["tables"]["session_records"]["rows"]

    assert rows_of(bundle) == 2
    T = Base.metadata.tables
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.tables["session_records"].inserted == 2
        async with target.connect() as c:
            assert {x.record_id: x.setup_id for x in (await c.execute(select(T["session_records"].c.record_id, T["session_records"].c.setup_id)))} == {"g1": gone, "g2": gone}
        again = await export_org(target, ids["org"], tmp_path / "nosetup-again.zip", exported_at=NOW)
        assert rows_of(again.path) == 2
        assert _tables_of(again.path)["session_records"] == _tables_of(bundle)["session_records"]


async def test_with_dangling_empty_a_typed_reference_that_lands_inside_the_bundle_is_kept(tmp_path):
    """story 5154 piece 3b — `RefIndex.dangles` needs the row to read a typed reference's type word; the «empty» mode called it without the row, so EVERY typed reference was emptied
    (and a required one then failed on NOT NULL)."""
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    async def seed(conn, ids):
        await conn.execute(Base.metadata.tables["evidence"].insert().values(id=uuid.uuid4(), org_id=ids["org"], work_item_id=ids["story"], work_item_type="story", type="url", ref="typed-ok"))

    ids, bundle = await _export_seeded(tmp_path, label="typed", extras=False, mutate=seed)
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            await import_bundle(target, r, dangling="empty")
        e = Base.metadata.tables["evidence"]
        async with target.connect() as c:
            assert (await c.execute(select(e.c.work_item_id).where(e.c.ref == "typed-ok"))).scalar_one() == ids["story"]


async def test_an_id_that_names_a_row_of_another_organization_on_this_server_is_refused_and_one_that_names_nothing_is_taken(tmp_path):
    """story 5154 piece 3b (PO 12-16) — the columns the exporter lets name a row that is not there (`setup_id`, a deletion log's `entity_id`, a published post's `source_story_id`) are taken
    without a word when the id names nothing here. A bundle is a file: when such an id names a row of ANOTHER organization on THIS server, nothing is written and the refusal names
    table · column · count. An id that names nothing, or a row of the same organization, goes in."""
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    x_setup, x_story = uuid.uuid4(), uuid.uuid4()

    async def seed(conn, ids):
        T = Base.metadata.tables
        for n, rid in enumerate(("o1", "o2"), start=1):
            await conn.execute(T["session_records"].insert().values(
                seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=ids["org"], setup_id=x_setup, owner_id=ids["owner_member"], conversation_id=ids["conv"], record_id=rid,
                kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=n, byte_size=1, envelope={"v": 1, "ct": rid}))
        gate = uuid.uuid4()
        await conn.execute(T["gate"].insert().values(id=gate, org_id=ids["org"], work_item_id=ids["story"], work_item_type="story", gate_type="site_post"))
        await conn.execute(T["site_posts"].insert().values(
            id=uuid.uuid4(), org_id=ids["org"], lang="ko", slug=f"p-{uuid.uuid4().hex[:6]}", title="post", summary="s", body_md="b", published_at=NOW, source_story_id=x_story, gate_id=gate))
        await conn.execute(T["deletion_audit_logs"].insert().values(id=uuid.uuid4(), org_id=ids["org"], actor_id=ids["owner_member"], entity_type="story", entity_id=x_story, entity_title="gone"))

    ids, bundle = await _export_seeded(tmp_path, label="foreignref", extras=False, mutate=seed)
    T = Base.metadata.tables
    # a server that already holds ANOTHER organization's computer row and story under those ids
    async with _empty_server() as target:
        async with target.begin() as c:
            other = await _seed_org(c, "holder")
            await _another_person(c)
            await c.execute(T["desktop_setups"].insert().values(id=x_setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=other["org"]))
            await c.execute(T["stories"].insert().values(id=x_story, org_id=other["org"], project_id=other["project"], title="theirs"))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        text_ = str(e.value)
        assert "session_records.setup_id: 2 row(s)" in text_ and "site_posts.source_story_id: 1 row(s)" in text_ and "deletion_audit_logs.entity_id: 1 row(s)" in text_
        assert str(x_setup) in text_ and str(x_story) in text_
        async with target.connect() as c:
            assert (await c.execute(select(Base.metadata.tables["organizations"].c.id).where(Base.metadata.tables["organizations"].c.id == ids["org"]))).first() is None
            assert await _count(target, "session_records") == 0
    # a server where those ids name nothing: the same bundle goes in, the ids as written
    async with _empty_server() as target2:
        with BundleReader(bundle) as r:
            rep = await import_bundle(target2, r)
        assert rep.tables["session_records"].inserted == 2 and rep.tables["site_posts"].inserted == 1 and rep.tables["deletion_audit_logs"].inserted == 1
        sp, sr, dl = (Base.metadata.tables[n] for n in ("site_posts", "session_records", "deletion_audit_logs"))
        async with target2.connect() as c:  # the ids as written
            assert {r[0] for r in (await c.execute(select(sr.c.setup_id)))} == {x_setup}
            assert (await c.execute(select(sp.c.source_story_id))).scalar_one() == x_story and (await c.execute(select(dl.c.entity_id))).scalar_one() == x_story
    # a dry run asks the same question and writes nothing
    async with _empty_server() as target3:
        async with target3.begin() as c:
            other3 = await _seed_org(c, "holder3")
            await _another_person(c)
            await c.execute(T["desktop_setups"].insert().values(id=x_setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=other3["org"]))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused):
            await import_bundle(target3, r, dry_run=True)
        assert await _count(target3, "session_records") == 0


async def test_an_id_that_names_a_row_of_the_same_organization_on_this_server_is_taken(tmp_path):
    """story 5154 piece 3b — the refusal above is only for ANOTHER organization's row: the second import of the same bundle finds those ids naming the organization's own rows (a computer row,
    a story) and is the usual quiet «nothing new»."""
    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    setup = uuid.uuid4()

    async def seed(conn, ids):
        T = Base.metadata.tables
        await conn.execute(T["desktop_setups"].insert().values(id=setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=ids["org"]))
        await conn.execute(T["session_records"].insert().values(
            seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=ids["org"], setup_id=setup, owner_id=ids["owner_member"], conversation_id=ids["conv"], record_id="s1",
            kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=1, byte_size=1, envelope={"v": 1, "ct": "s1"}))
        await conn.execute(T["deletion_audit_logs"].insert().values(id=uuid.uuid4(), org_id=ids["org"], actor_id=ids["owner_member"], entity_type="story", entity_id=ids["story"], entity_title="own"))

    ids, bundle = await _export_seeded(tmp_path, label="sameorg", extras=False, mutate=seed)
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            first = await import_bundle(target, r)
        assert first.tables["deletion_audit_logs"].inserted == 1
        async with target.begin() as c:  # the setup row is not carried: the person has paired the computer again on this server, under the same id
            await c.execute(Base.metadata.tables["desktop_setups"].insert().values(id=setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=ids["org"]))
        with BundleReader(bundle) as r:
            second = await import_bundle(target, r)
        assert second.inserted_total == 0 and second.tables["session_records"].already_there == 1


async def test_another_organizations_id_in_another_spelling_is_the_same_row_and_counted_as_such(tmp_path):
    """story 5154 piece 3b — a hand-edited bundle writes another organization's computer id in upper case or without hyphens: the database reads it as the same id, so the check must (and a
    value that is no UUID at all never gets that far — reading it into the column refuses it)."""
    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    x_setup = uuid.uuid4()

    async def seed(conn, ids):
        T = Base.metadata.tables
        for n, rid in enumerate(("m1", "m2"), start=1):
            await conn.execute(T["session_records"].insert().values(
                seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=ids["org"], setup_id=uuid.uuid4(), owner_id=ids["owner_member"], conversation_id=ids["conv"], record_id=rid,
                kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=n, byte_size=1, envelope={"v": 1, "ct": rid}))

    ids, bundle0 = await _export_seeded(tmp_path, label="spelling", extras=False, mutate=seed)
    spelled = {"m1": str(x_setup).upper(), "m2": x_setup.hex}
    bundle = _rewrite(bundle0, tmp_path / "spelling-edited.zip", lambda t, rows: [{**r, "setup_id": spelled[r["record_id"]]} for r in rows] if t == "session_records" else rows)
    T = Base.metadata.tables
    async with _empty_server() as target:
        async with target.begin() as c:
            other = await _seed_org(c, "holder4")
            await _another_person(c)
            await c.execute(T["desktop_setups"].insert().values(id=x_setup, code_hash=f"h-{uuid.uuid4().hex}", code_challenge="c", device_name="mac", expires_at=NOW, org_id=other["org"]))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "session_records.setup_id: 2 row(s) name a row that belongs to another organization" in str(e.value)


async def test_a_row_with_an_empty_optional_reference_beside_a_foreign_one_is_refused_cleanly(tmp_path):
    """story 5154 piece 3b — `agent_hitl_requests.run_id` may be empty: the count of the refusal must not trip over the row that has none."""
    from sqlalchemy import text

    from app.core.database import Base
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    x_run = uuid.uuid4()

    async def seed(conn, ids):
        T = Base.metadata.tables
        for title, run in (("with-run", x_run), ("no-run", None)):
            await conn.execute(T["agent_hitl_requests"].insert().values(
                org_id=ids["org"], project_id=ids["project"], agent_id=ids["agent"], title=title, prompt="p", requested_for=ids["owner_member"], run_id=run))

    ids, bundle = await _export_seeded(tmp_path, label="emptyref", extras=False, mutate=seed)
    T = Base.metadata.tables
    async with _empty_server() as target:
        async with target.begin() as c:
            other = await _seed_org(c, "holder5")
            await _another_person(c)
            await c.execute(T["agent_runs"].insert().values(id=x_run, org_id=other["org"], project_id=other["project"], agent_id=other["agent"], trigger="manual", status="running"))
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "agent_hitl_requests.run_id: 1 row(s) name a row that belongs to another organization" in str(e.value)
        assert await _count(target, "agent_hitl_requests") == 0 and text  # nothing written


async def test_a_writer_holding_a_table_the_last_check_reads_makes_the_import_stop_with_a_refusal_not_hang(tmp_path, monkeypatch):
    """story 5154 piece 3b — the last check takes a SHARE lock on the tables it reads; a writer that holds one longer than LOCK_TIMEOUT ends the import with a refusal, nothing written."""
    import asyncio

    from sqlalchemy import text

    from app.core.database import Base
    from app.services.org_transfer import importer as importer_mod
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    async def seed(conn, ids):
        T = Base.metadata.tables
        await conn.execute(T["session_records"].insert().values(
            seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=ids["org"], setup_id=uuid.uuid4(), owner_id=ids["owner_member"], conversation_id=ids["conv"], record_id="l1",
            kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=1, byte_size=1, envelope={"v": 1, "ct": "l1"}))

    ids, bundle = await _export_seeded(tmp_path, label="lock", extras=False, mutate=seed)
    monkeypatch.setattr(importer_mod, "LOCK_TIMEOUT", "300ms")
    async with _empty_server() as target:
        async with target.connect() as holder:
            trans = await holder.begin()
            await holder.execute(text("LOCK TABLE desktop_setups IN ROW EXCLUSIVE MODE"))
            try:
                with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
                    await asyncio.wait_for(import_bundle(target, r), timeout=30)
                assert "held by a writer" in str(e.value)
            finally:
                await trans.rollback()
        assert await _count(target, "session_records") == 0


async def test_the_short_wait_of_the_last_check_does_not_stay_on_for_the_rest_of_the_import(tmp_path, monkeypatch):
    """story 5154 piece 3b — only the table locks of the last check wait `LOCK_TIMEOUT`; the sequence step after it (an EXCLUSIVE lock on every table with a counter) keeps the
    server's own wait, so a writer that lets go a moment later does not turn a good import into an error."""
    import asyncio

    from sqlalchemy import text

    from app.core.database import Base
    from app.services.org_transfer import importer as importer_mod
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    async def seed(conn, ids):
        T = Base.metadata.tables
        await conn.execute(T["session_records"].insert().values(
            seq=2_000_000 + uuid.uuid4().int % 1_000_000_000, org_id=ids["org"], setup_id=uuid.uuid4(), owner_id=ids["owner_member"], conversation_id=ids["conv"], record_id="k1",
            kind="chat_line", rec_gen=1, writer="w", epoch=1, ctr=1, byte_size=1, envelope={"v": 1, "ct": "k1"}))

    ids, bundle = await _export_seeded(tmp_path, label="keep", extras=False, mutate=seed)
    monkeypatch.setattr(importer_mod, "LOCK_TIMEOUT", "300ms")
    async with _empty_server() as target:
        async with target.connect() as holder:
            trans = await holder.begin()
            await holder.execute(text("LOCK TABLE session_records IN ROW EXCLUSIVE MODE"))

            async def let_go():
                await asyncio.sleep(2)
                await trans.rollback()

            task = asyncio.create_task(let_go())
            with BundleReader(bundle) as r:
                rep = await asyncio.wait_for(import_bundle(target, r), timeout=60)
            await task
        assert rep.tables["session_records"].inserted == 1


async def test_the_last_check_knows_how_many_rows_were_put_in_also_right_after_a_dry_run(tmp_path, monkeypatch):
    """story 5154 — a dry run puts every row in and rolls it back; the server's autovacuum may then write «0 rows» down for those tables, and the last check of the real import chose a
    road for an empty table (148 s instead of 5 s on a real organization). Held by the row count the planner has when the check starts, never by a clock."""
    from sqlalchemy import text

    from app.services.org_transfer import importer as importer_mod
    from app.services.org_transfer.bundle import BundleReader

    async def planner_rows(conn) -> dict[str, float]:
        return {n: float(r) for n, r in (await conn.execute(text("SELECT relname, reltuples FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r'"))).all()}

    _, bundle = await _export_seeded(tmp_path, label="stats")
    seen: list[dict[str, float]] = []
    real = importer_mod.refs_into_other_organizations

    async def looked(conn, *a, **k):
        seen.append(await planner_rows(conn))
        return await real(conn, *a, **k)

    monkeypatch.setattr(importer_mod, "refs_into_other_organizations", looked)
    async with _empty_server() as target:
        with BundleReader(bundle) as r:
            await importer_mod.import_bundle(target, r, dry_run=True)
        # what autovacuum does a moment later, done here so that the test does not wait for it
        async with target.connect() as c:
            auto = await c.execution_options(isolation_level="AUTOCOMMIT")
            await auto.execute(text("VACUUM conversations, conversation_messages"))
            before = await planner_rows(auto)
        assert (before["conversations"], before["conversation_messages"]) == (0, 0), "the state the slow check was measured in"

        with BundleReader(bundle) as r:
            rep = await importer_mod.import_bundle(target, r)
    assert len(seen) == 2  # the dry run's check and the real one's
    put_in = {t: x.inserted for t, x in rep.tables.items() if x.inserted}
    assert put_in["conversation_messages"] > 0
    assert {t: seen[1][t] for t in put_in} == put_in, "the planner knows the rows of every table this import wrote to"
    assert seen[0]["conversation_messages"] == put_in["conversation_messages"], "and so does the dry run"


async def test_maintenance_that_holds_a_table_makes_the_import_stop_with_a_refusal_not_hang(tmp_path, monkeypatch):
    """story 5154 — the ANALYZE before the last check needs a lock that a VACUUM or an index being built concurrently holds: it waits `LOCK_TIMEOUT`, then the import is refused in
    words and nothing is in. The wait does not stay on for the rest of the import."""
    import asyncio

    from sqlalchemy import text

    from app.services.org_transfer import importer as importer_mod
    from app.services.org_transfer.bundle import BundleReader

    _, bundle = await _export_seeded(tmp_path, label="held")
    async with _empty_server() as target:
        async with target.connect() as holder:
            trans = await holder.begin()
            await holder.execute(text("LOCK TABLE conversation_messages IN SHARE UPDATE EXCLUSIVE MODE"))
            with monkeypatch.context() as m:
                m.setattr(importer_mod, "LOCK_TIMEOUT", "300ms")
                with BundleReader(bundle) as r, pytest.raises(importer_mod.ImportRefused, match="held by maintenance"):
                    await asyncio.wait_for(importer_mod.import_bundle(target, r), timeout=60)
            await trans.rollback()
        assert await _count(target, "organizations") == 0
        async with target.connect() as c:
            was = (await c.execute(text("SHOW lock_timeout"))).scalar_one()
            await importer_mod.refresh_statistics(c, ["conversations"])
            assert (await c.execute(text("SHOW lock_timeout"))).scalar_one() == was
