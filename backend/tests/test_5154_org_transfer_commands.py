"""story 5154 piece 4b — the two commands (export / import) as a person runs them: a verdict, tables of counts, an exit code; a dry run that writes nothing; a refusal that says why.

The commands are exercised through `app.services.org_transfer.commands` (what the in-app command of piece 4c will call too) and through the command line's own argument handling.
"""
from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

from tests.org_transfer_empty_server import empty_server as _empty_server
from tests.test_5154_org_export_realdb import _async_url, _seed_org
from tests.test_5154_org_import_realdb import _REAL_DB_URL, _count, _seed_extras
from tests.test_5154_org_transfer_blobs import SRC, TGT, _local, _put, _seed_files, _tree

from app.services.org_transfer.storage_roles import StorageRoles

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _source(tmp_path, monkeypatch, label="cmd"):
    """a seeded organization on the shared test database, its files in a source storage; returns (ids, engine, storage)"""
    from sqlalchemy.ext.asyncio import create_async_engine

    src_root = tmp_path / "src-storage"
    storage = _local(src_root, monkeypatch)
    engine = create_async_engine(_async_url())
    async with engine.begin() as conn:
        ids = await _seed_org(conn, label)
        ids["x"] = await _seed_extras(conn, ids)
        await _seed_files(conn, ids, src_root)
        from sqlalchemy import select

        from app.core.database import Base

        orgs = Base.metadata.tables["organizations"]
        ids["slug"] = (await conn.execute(select(orgs.c.slug).where(orgs.c.id == ids["org"]))).scalar_one()
    return ids, engine, storage


async def test_export_says_what_it_carried_and_a_second_export_needs_force(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        out = tmp_path / "o.zip"
        r = await export_command(engine, org=str(ids["org"]), out=out, storage=storage, roles=SRC)
        assert r.ok and r.exit_code == 0 and out.exists()
        text = r.text()
        assert "exported" in text and "tables" in text and "files" in text and "memo_attachments" in text and "addresses of stored files" in text
        d = r.as_dict()
        assert d["exit_code"] == 0 and d["command"] == "export" and d["tables"][0]["title"] == "tables"
        again = await export_command(engine, org=str(ids["org"]), out=out, storage=storage, roles=SRC)
        assert not again.ok and again.exit_code == 2 and "already exists" in again.summary
        forced = await export_command(engine, org=str(ids["org"]), out=out, force=True, storage=storage, roles=SRC)
        assert forced.ok
    finally:
        await engine.dispose()


async def test_export_refuses_an_unknown_organization_and_a_person_who_is_not_an_owner(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        none = await export_command(engine, org="no-such-organization-slug", out=tmp_path / "n.zip", storage=storage, roles=SRC)
        assert not none.ok and none.exit_code == 2 and "no organization" in none.summary and not (tmp_path / "n.zip").exists()
        stranger = await export_command(engine, org=str(ids["org"]), out=tmp_path / "s.zip", as_user=uuid.uuid4(), storage=storage, roles=SRC)
        assert not stranger.ok and stranger.exit_code == 2 and "owner" in stranger.summary and not (tmp_path / "s.zip").exists()
        by_slug = await export_command(engine, org=ids["slug"], out=tmp_path / "b.zip", storage=storage, roles=SRC)
        assert by_slug.ok
    finally:
        await engine.dispose()


async def test_a_storage_that_cannot_be_read_fails_the_export_and_writes_nothing(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command
    from app.services.storage.local import LocalStorageProvider

    class Denied(LocalStorageProvider):
        async def download_object(self, container, object_path):
            raise PermissionError("denied")

    ids, engine, _ = await _source(tmp_path, monkeypatch)
    try:
        r = await export_command(engine, org=str(ids["org"]), out=tmp_path / "d.zip", storage=Denied(), roles=SRC)
        assert not r.ok and r.exit_code == 1 and "could not be read" in r.summary and not (tmp_path / "d.zip").exists()
    finally:
        await engine.dispose()


async def test_a_dry_run_import_writes_nothing_and_the_real_one_then_the_second_say_what_they_did(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command, import_command

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        bundle = tmp_path / "b.zip"
        assert (await export_command(engine, org=str(ids["org"]), out=bundle, storage=storage, roles=SRC)).ok
    finally:
        await engine.dispose()
    async with _empty_server() as target:
        tgt = _local(tmp_path / "tgt", monkeypatch)
        dry = await import_command(target, bundle=bundle, dry_run=True, storage=tgt, roles=TGT)
        assert dry.ok and dry.dry_run and dry.text().startswith("[dry run — nothing was written]")
        assert ["would be put", 7] in next(t for t in dry.tables if t.title == "files").rows
        assert await _count(target, "organizations") == 0 and _tree(tmp_path / "tgt") == {}
        first = await import_command(target, bundle=bundle, storage=tgt, roles=TGT)
        assert first.ok and not first.dry_run and "was taken in" in first.summary
        files = next(t for t in first.tables if t.title == "files")
        assert ["put", 7] in files.rows and ["already there (same bytes)", 0] in files.rows
        assert await _count(target, "organizations") == 1 and len(_tree(tmp_path / "tgt")) == 7
        second = await import_command(target, bundle=bundle, storage=tgt, roles=TGT)
        files2 = next(t for t in second.tables if t.title == "files")
        assert second.ok and ["put", 0] in files2.rows and ["already there (same bytes)", 7] in files2.rows
        assert "0 row(s) added" in second.summary


async def test_an_import_that_cannot_be_taken_in_says_why_and_exits_2(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command, import_command

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        bundle = tmp_path / "b.zip"
        assert (await export_command(engine, org=str(ids["org"]), out=bundle, storage=storage, roles=SRC)).ok
    finally:
        await engine.dispose()
    junk = tmp_path / "junk.zip"
    junk.write_bytes(b"this is not a zip")
    async with _empty_server() as target:
        no_file = await import_command(target, bundle=tmp_path / "missing.zip")
        assert not no_file.ok and no_file.exit_code == 2 and "not a file" in no_file.summary
        bad = await import_command(target, bundle=junk)
        assert not bad.ok and bad.exit_code == 2 and "not a bundle" in bad.summary
        # a server with no container for channel media (a bucket server without the setting): the files do not fit
        refused = await import_command(target, bundle=bundle, storage=_local(tmp_path / "t2", monkeypatch), roles=StorageRoles(provider="gcs", memo="m", avatars="a", channel_media=None))
        assert not refused.ok and refused.exit_code == 2 and any("channel_media" in n for n in refused.notes)
        assert await _count(target, "organizations") == 0
        assert "- " in refused.text()


async def test_a_file_in_another_container_named_like_this_servers_own_container_is_refused(tmp_path, monkeypatch):
    """the bundle's «other» files keep their container name; one named like this server's avatars / attachments / channel media container would be added to a container the app reads as such"""
    from app.services.org_transfer.commands import export_command, import_command

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        bundle = tmp_path / "b.zip"
        assert (await export_command(engine, org=str(ids["org"]), out=bundle, storage=storage, roles=SRC)).ok  # one asset sits in the source's container «elsewhere»
    finally:
        await engine.dispose()
    async with _empty_server() as target:
        tgt = _local(tmp_path / "t3", monkeypatch)
        like_ours = StorageRoles(provider="local", memo="elsewhere", avatars="avatars", channel_media="channel-media")
        r = await import_command(target, bundle=bundle, storage=tgt, roles=like_ours)
        assert not r.ok and r.exit_code == 2 and any("named like one of this server's own containers" in n for n in r.notes)
        assert await _count(target, "organizations") == 0 and _tree(tmp_path / "t3") == {}
        ok = await import_command(target, bundle=bundle, dry_run=True, storage=tgt, roles=TGT)  # a server whose containers have other names takes it
        assert ok.ok


async def test_an_export_that_loses_a_race_for_its_path_does_not_replace_the_winner(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command
    from app.services.storage.local import LocalStorageProvider

    ids, engine, _ = await _source(tmp_path, monkeypatch)
    out = tmp_path / "race.zip"

    class Racing(LocalStorageProvider):
        async def download_object(self, container, object_path):
            out.write_bytes(b"the other export's file")  # another export finishes first, while this one reads its files
            return await super().download_object(container, object_path)

    try:
        r = await export_command(engine, org=str(ids["org"]), out=out, storage=Racing(), roles=SRC)
        assert not r.ok and r.exit_code == 2 and "appeared while the export ran" in r.summary
        assert out.read_bytes() == b"the other export's file"
        assert not list(tmp_path.glob(".race.zip.*")) and not list(tmp_path.glob("*.part"))
    finally:
        await engine.dispose()


async def test_a_bundle_file_that_cannot_be_written_is_a_failure_with_a_reason_not_a_crash(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        (tmp_path / "a-file").write_bytes(b"x")
        no_dir = await export_command(engine, org=str(ids["org"]), out=tmp_path / "a-file" / "x.zip", storage=storage, roles=SRC)  # the «folder» is a file
        assert not no_dir.ok and no_dir.exit_code == 1 and "could not be written" in no_dir.summary
        folder = tmp_path / "a-folder"
        folder.mkdir()
        as_dir = await export_command(engine, org=str(ids["org"]), out=folder, force=True, storage=storage, roles=SRC)
        assert not as_dir.ok and as_dir.exit_code == 1 and folder.is_dir() and not list(tmp_path.glob(".a-folder.*"))
    finally:
        await engine.dispose()


async def test_an_import_that_could_not_take_its_files_away_does_not_say_nothing_was_written(tmp_path, monkeypatch):
    from app.core.database import Base
    from app.services.org_transfer.commands import export_command, import_command
    from app.services.storage.local import LocalStorageProvider

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        bundle = tmp_path / "b.zip"
        assert (await export_command(engine, org=str(ids["org"]), out=bundle, storage=storage, roles=SRC)).ok
    finally:
        await engine.dispose()
    import zipfile

    from tests.test_5154_org_import_realdb import _rewrite

    foreign = uuid.uuid4()
    edited = _rewrite(bundle, tmp_path / "e.zip", lambda t, rows: [{**r, "sender_id": str(foreign)} for r in rows] if t == "conversation_messages" else rows)
    assert zipfile.is_zipfile(edited)

    class Stuck(LocalStorageProvider):
        async def delete_object(self, container, object_path):
            return False

    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(tmp_path / "stuck"))
    async with _empty_server() as target:
        T = Base.metadata.tables
        async with target.begin() as c:
            other = await _seed_org(c, "holder-cmd")
            await c.execute(T["members"].insert().values(id=foreign, org_id=other["org"], type="human", name="theirs"))
        r = await import_command(target, bundle=edited, storage=Stuck(), roles=TGT)
        assert not r.ok and r.exit_code == 2 and "nothing was written" not in r.summary and "could not be removed again" in r.text()
        assert await _count(target, "organizations") == 1  # only the holder's


async def test_a_storage_that_will_not_take_a_file_is_a_failure_exit_1(tmp_path, monkeypatch):
    from app.services.org_transfer.commands import export_command, import_command
    from app.services.storage.local import LocalStorageProvider

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        bundle = tmp_path / "b.zip"
        assert (await export_command(engine, org=str(ids["org"]), out=bundle, storage=storage, roles=SRC)).ok
    finally:
        await engine.dispose()

    class Full(LocalStorageProvider):
        async def put_object(self, container, object_path, data, *, content_type=None):
            return False

    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(tmp_path / "full"))
    async with _empty_server() as target:
        r = await import_command(target, bundle=bundle, storage=Full(), roles=TGT)
        assert not r.ok and r.exit_code == 1 and "could not be put" in r.summary and await _count(target, "organizations") == 0


async def test_a_reimport_onto_a_server_with_the_same_container_names_is_not_a_clash_but_a_different_name_is(tmp_path, monkeypatch):
    from sqlalchemy import select

    from app.core.database import Base
    from app.services.org_transfer.commands import export_command, import_command

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        T = Base.metadata.tables
        _put(tmp_path / "src-storage", "av-src", "x/a.bin", b"a file of the source's avatars container, named as an asset")
        async with engine.begin() as conn:
            await conn.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=ids["org"], project_id=ids["project"], container="av-src", object_path="x/a.bin", name="a.bin", size_bytes=58))
        bundle = tmp_path / "b.zip"
        assert (await export_command(engine, org=str(ids["org"]), out=bundle, storage=storage, roles=SRC)).ok
    finally:
        await engine.dispose()
    async with _empty_server() as target:
        same = await import_command(target, bundle=bundle, dry_run=True, storage=_local(tmp_path / "same", monkeypatch), roles=SRC)
        assert same.ok, same.notes
        assert _tree(tmp_path / "same") == {} and await _count(target, "organizations") == 0
        like_ours = StorageRoles(provider="local", memo="elsewhere", avatars="avatars", channel_media="channel-media")
        assert not (await import_command(target, bundle=bundle, dry_run=True, storage=_local(tmp_path / "diff", monkeypatch), roles=like_ours)).ok
        # the source's AVATARS container name is this server's ATTACHMENTS container name: not the same role, so a clash
        # two target roles share a name and only one of them matches the source's: the other one makes it a clash
        dup = StorageRoles(provider="local", memo="avatars", avatars="avatars", channel_media="channel-media")
        assert not (await import_command(target, bundle=bundle, dry_run=True, storage=_local(tmp_path / "dup", monkeypatch), roles=StorageRoles(provider="local", memo="av-src", avatars="av-src", channel_media="channel-media"))).ok
        assert dup
        crossed = StorageRoles(provider="local", memo="av-src", avatars="avatars", channel_media="channel-media")
        r = await import_command(target, bundle=bundle, dry_run=True, storage=_local(tmp_path / "crossed", monkeypatch), roles=crossed)
        assert not r.ok and any("named like one of this server's own containers" in n for n in r.notes)
    assert select


async def test_an_organization_whose_slug_looks_like_an_id_is_found_by_it(tmp_path, monkeypatch):
    from sqlalchemy import update

    from app.core.database import Base
    from app.services.org_transfer.commands import resolve_organization

    ids, engine, _ = await _source(tmp_path, monkeypatch)
    try:
        slug = str(uuid.uuid4())
        async with engine.begin() as conn:
            await conn.execute(update(Base.metadata.tables["organizations"]).where(Base.metadata.tables["organizations"].c.id == ids["org"]).values(slug=slug))
        assert await resolve_organization(engine, slug) == ids["org"] and await resolve_organization(engine, str(ids["org"])) == ids["org"]
        assert await resolve_organization(engine, str(uuid.uuid4())) is None
    finally:
        await engine.dispose()


async def test_the_command_line_parses_runs_and_prints_json(tmp_path, monkeypatch):
    from app.services.org_transfer.__main__ import build_parser, run

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        out = io.StringIO()
        code = await run(["export", str(ids["org"]), "--out", str(tmp_path / "c.zip"), "--json"], engine, out, storage=storage, roles=SRC)
        payload = json.loads(out.getvalue())
        assert code == 0 and payload["ok"] is True and payload["command"] == "export" and (tmp_path / "c.zip").exists()
        text = io.StringIO()
        code2 = await run(["export", str(ids["org"]), "--out", str(tmp_path / "c.zip")], engine, text, storage=storage, roles=SRC)
        assert code2 == 2 and "already exists" in text.getvalue()
        refused = io.StringIO()
        assert await run(["export", str(ids["org"]), "--out", str(tmp_path / "c.zip"), "--json"], engine, refused, storage=storage, roles=SRC) == 2
        assert json.loads(refused.getvalue())["exit_code"] == 2 and json.loads(refused.getvalue())["ok"] is False
        assert payload["exit_code"] == 0
    finally:
        await engine.dispose()
    a = build_parser().parse_args(["import", "x.zip", "--dry-run", "--dangling", "empty", "--json"])
    assert a.dry_run and a.dangling == "empty" and a.json and a.bundle == Path("x.zip")
    with pytest.raises(SystemExit):
        build_parser().parse_args(["import"])
    with pytest.raises(SystemExit):
        build_parser().parse_args(["import", "x.zip", "--dangling", "maybe"])


async def test_the_command_line_takes_a_map_user_that_the_operator_chose_and_refuses_a_malformed_one(tmp_path, monkeypatch):
    """list item 8 — `--map-user BUNDLE_ID=THIS_SERVER_ID` (repeatable): the person of the bundle that IS this server's owner. Without it a one-person server refuses; a malformed pair exits 2 before anything is read."""
    from app.services.org_transfer.__main__ import build_parser, run
    from app.services.org_transfer.commands import export_command
    from tests.test_5154_org_import_realdb import _owner_only_server

    ids, engine, storage = await _source(tmp_path, monkeypatch)
    try:
        bundle = tmp_path / "m.zip"
        assert (await export_command(engine, org=str(ids["org"]), out=bundle, storage=storage, roles=SRC)).ok
    finally:
        await engine.dispose()
    a = build_parser().parse_args(["import", "x.zip", "--map-user", "a=b", "--map-user", "c=d"])
    assert a.map_user == ["a=b", "c=d"]
    async with _empty_server() as target:
        mine, _ = await _owner_only_server(target)
        tgt = _local(tmp_path / "tgt", monkeypatch)
        bad = io.StringIO()
        assert await run(["import", str(bundle), "--map-user", "no-equals-sign"], target, bad, storage=tgt, roles=TGT) == 2 and "BUNDLE_ID=THIS_SERVER_ID" in bad.getvalue()
        bad_json = io.StringIO()
        assert await run(["import", str(bundle), "--map-user", "no-equals-sign", "--json"], target, bad_json, storage=tgt, roles=TGT) == 2
        assert json.loads(bad_json.getvalue())["ok"] is False and json.loads(bad_json.getvalue())["exit_code"] == 2
        refused = io.StringIO()
        assert await run(["import", str(bundle)], target, refused, storage=tgt, roles=TGT) == 2
        assert "nobody who can open it" in refused.getvalue() and f"--map-user" in refused.getvalue() and _tree(tmp_path / "tgt") == {}
        ok = io.StringIO()
        code = await run(["import", str(bundle), "--map-user", f"{ids['user']}={mine}", "--json"], target, ok, storage=tgt, roles=TGT)
        payload = json.loads(ok.getvalue())
        assert code == 0 and payload["ok"] is True
        assert any(t["title"] == "people mapped onto this server's accounts" for t in payload["tables"]) and any("is this server's own account" in n or "this server's own account" in n for n in payload["notes"])


def test_python_dash_m_runs_the_command_line_and_exits_2_for_an_organization_that_is_not_there(tmp_path):
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    backend = Path(__file__).resolve().parents[1]
    p = subprocess.run([sys.executable, "-m", "app.services.org_transfer", "export", f"no-such-{uuid.uuid4().hex}", "--out", str(tmp_path / "x.zip")],
                       cwd=backend, env=env, capture_output=True, text=True, timeout=300, stdin=subprocess.DEVNULL)
    assert p.returncode == 2 and "no organization" in p.stdout, (p.stdout + p.stderr)[-1500:]
    h = subprocess.run([sys.executable, "-m", "app.services.org_transfer", "--help"], cwd=backend, env=env, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
    assert h.returncode == 0 and "export" in h.stdout and "import" in h.stdout
    assert _put and _tree  # (helpers shared with the files tests)


def test_a_bundle_file_is_placed_without_replacing_even_where_hard_links_do_not_exist(tmp_path, monkeypatch):
    import errno

    from app.services.org_transfer import exporter
    from app.services.org_transfer.exporter import DestinationExistsError, _place_without_replacing

    def no_links(a, b):
        raise OSError(errno.ENOTSUP, "no hard links here")

    monkeypatch.setattr(exporter.os, "link", no_links)
    tmp, dest = tmp_path / "t.part", tmp_path / "d.zip"
    tmp.write_bytes(b"new bundle")
    _place_without_replacing(tmp, dest)
    assert dest.read_bytes() == b"new bundle" and not tmp.exists() and (dest.stat().st_mode & 0o777) == 0o600
    # a file that is there — even one that appears after any look — is never replaced
    tmp.write_bytes(b"another")
    monkeypatch.setattr(exporter.os.path, "lexists", lambda p: False)
    with pytest.raises(DestinationExistsError):
        _place_without_replacing(tmp, dest)
    assert dest.read_bytes() == b"new bundle" and tmp.exists()


def test_a_temp_file_that_cannot_be_removed_after_the_bundle_is_in_place_is_not_a_failure(tmp_path, monkeypatch):
    from app.services.org_transfer import exporter
    from app.services.org_transfer.exporter import _place_without_replacing

    tmp, dest = tmp_path / "t.part", tmp_path / "d.zip"
    tmp.write_bytes(b"bundle")
    real = exporter.os.unlink

    def stuck(p, *a, **k):
        if str(p) == str(tmp):
            raise PermissionError("no")
        return real(p, *a, **k)

    monkeypatch.setattr(exporter.os, "unlink", stuck)
    _place_without_replacing(tmp, dest)  # no exception: the bundle is at `dest`
    assert dest.read_bytes() == b"bundle"


def test_a_copy_that_fails_halfway_on_a_file_system_without_hard_links_leaves_no_half_bundle(tmp_path, monkeypatch):
    import errno

    from app.services.org_transfer import exporter
    from app.services.org_transfer.exporter import _place_without_replacing

    def no_links(a, b):
        raise OSError(errno.ENOTSUP, "no hard links here")

    def half(src, out, length=0):
        out.write(b"half of a bundle")
        out.flush()
        raise OSError(errno.ENOSPC, "disk full")

    monkeypatch.setattr(exporter.os, "link", no_links)
    monkeypatch.setattr(exporter.shutil, "copyfileobj", half)
    tmp, dest = tmp_path / "t.part", tmp_path / "d.zip"
    tmp.write_bytes(b"bundle")
    with pytest.raises(OSError):
        _place_without_replacing(tmp, dest)
    assert not dest.exists() and tmp.exists()


def test_the_fallback_leaves_no_empty_file_when_the_temp_file_cannot_be_read_and_never_removes_a_swapped_in_file(tmp_path, monkeypatch):
    import errno

    from app.services.org_transfer import exporter
    from app.services.org_transfer.exporter import _place_without_replacing

    def no_links(a, b):
        raise OSError(errno.ENOTSUP, "no hard links here")

    monkeypatch.setattr(exporter.os, "link", no_links)
    dest = tmp_path / "d.zip"
    with pytest.raises(FileNotFoundError):
        _place_without_replacing(tmp_path / "gone.part", dest)
    assert not dest.exists()

    tmp = tmp_path / "t.part"
    tmp.write_bytes(b"bundle")

    def swapped_then_fails(src, out, length=0):
        os.unlink(dest)  # someone else replaces the path while this call copies
        dest.write_bytes(b"someone else's bundle")
        raise OSError(errno.ENOSPC, "disk full")

    monkeypatch.setattr(exporter.shutil, "copyfileobj", swapped_then_fails)
    with pytest.raises(OSError):
        _place_without_replacing(tmp, dest)
    assert dest.read_bytes() == b"someone else's bundle"


def test_a_failure_while_closing_the_copy_leaves_no_half_bundle(tmp_path, monkeypatch):
    import errno

    from app.services.org_transfer import exporter
    from app.services.org_transfer.exporter import _place_without_replacing

    def no_links(a, b):
        raise OSError(errno.ENOTSUP, "no hard links here")

    real_fdopen = os.fdopen

    class FailsOnClose:
        def __init__(self, f):
            self.f = f

        def __enter__(self):
            return self.f

        def __exit__(self, *exc):
            self.f.close()
            raise OSError(errno.ENOSPC, "disk full at the last write")

    monkeypatch.setattr(exporter.os, "link", no_links)
    monkeypatch.setattr(exporter.os, "fdopen", lambda fd, mode: FailsOnClose(real_fdopen(fd, mode)))
    tmp, dest = tmp_path / "t.part", tmp_path / "d.zip"
    tmp.write_bytes(b"bundle")
    with pytest.raises(OSError):
        _place_without_replacing(tmp, dest)
    assert not dest.exists()


async def test_a_readable_file_that_is_not_a_bundle_is_refused_with_a_reason_whatever_is_wrong_with_its_manifest(tmp_path):
    import zipfile

    from app.services.org_transfer.commands import import_command

    async with _empty_server() as target:
        for n, manifest in enumerate(("[]", "{}", '{"format": null}', '"text"')):
            f = tmp_path / f"m{n}.zip"
            with zipfile.ZipFile(f, "w") as z:
                z.writestr("manifest.json", manifest)
            r = await import_command(target, bundle=f)
            assert not r.ok and r.exit_code == 2 and "not a bundle" in r.summary, (manifest, r.summary)
        from app.services.org_transfer.bundle import FORMAT, FORMAT_VERSION

        for n, extra in enumerate(({}, {"organization": []}, {"organization": {"id": "x"}}, {"organization": {"id": "a", "name": "b", "slug": "c"}, "tables": {"members": 5}}, {"organization": {"id": "a", "name": "b", "slug": "c"}, "tables": None}, {"organization": {"id": "a", "name": "b", "slug": "c"}, "tables": []})):
            f = tmp_path / f"n{n}.zip"
            with zipfile.ZipFile(f, "w") as z:
                z.writestr("manifest.json", json.dumps({"format": FORMAT, "format_version": FORMAT_VERSION, **extra}))
                if extra.get("tables"):
                    z.writestr("data/members.jsonl", "")
            r = await import_command(target, bundle=f)
            assert not r.ok and r.exit_code == 2 and "not a bundle" in r.summary, (extra, r.summary)


def test_a_refused_bundle_leaves_its_zip_closed_and_a_failing_fdopen_leaks_no_descriptor(tmp_path, monkeypatch):
    import errno
    import zipfile

    from app.services.org_transfer import exporter
    from app.services.org_transfer.bundle import BundleError, BundleReader
    from app.services.org_transfer.exporter import _place_without_replacing

    f = tmp_path / "m.zip"
    with zipfile.ZipFile(f, "w") as z:
        z.writestr("manifest.json", "[]")
    opened = []
    real = zipfile.ZipFile

    class Spy(real):
        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            opened.append(self)

    monkeypatch.setattr(zipfile, "ZipFile", Spy)
    with pytest.raises(BundleError):
        BundleReader(f)
    assert opened and all(z.fp is None for z in opened)  # closed

    def no_links(a, b):
        raise OSError(errno.ENOTSUP, "no hard links here")

    made = []
    real_open = os.open

    def spy_open(*a, **k):
        fd = real_open(*a, **k)
        made.append(fd)
        return fd

    def broken_fdopen(fd, mode):
        raise OSError(errno.EMFILE, "too many open files")

    monkeypatch.setattr(exporter.os, "link", no_links)
    monkeypatch.setattr(exporter.os, "open", spy_open)
    monkeypatch.setattr(exporter.os, "fdopen", broken_fdopen)
    tmp, dest = tmp_path / "t.part", tmp_path / "d.zip"
    tmp.write_bytes(b"bundle")
    with pytest.raises(OSError):
        _place_without_replacing(tmp, dest)
    assert not dest.exists() and made
    for fd in made:
        with pytest.raises(OSError):
            os.fstat(fd)  # closed
