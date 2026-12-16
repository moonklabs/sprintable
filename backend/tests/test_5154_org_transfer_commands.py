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


def test_python_dash_m_runs_the_command_line_and_exits_2_for_an_organization_that_is_not_there(tmp_path):
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    backend = Path(__file__).resolve().parents[1]
    p = subprocess.run([sys.executable, "-m", "app.services.org_transfer", "export", f"no-such-{uuid.uuid4().hex}", "--out", str(tmp_path / "x.zip")],
                       cwd=backend, env=env, capture_output=True, text=True, timeout=300, stdin=subprocess.DEVNULL)
    assert p.returncode == 2 and "no organization" in p.stdout, (p.stdout + p.stderr)[-1500:]
    h = subprocess.run([sys.executable, "-m", "app.services.org_transfer", "--help"], cwd=backend, env=env, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
    assert h.returncode == 0 and "export" in h.stdout and "import" in h.stdout
    assert _put and _tree  # (helpers shared with the files tests)
