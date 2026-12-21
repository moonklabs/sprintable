"""story 5154 piece 4a — the FILES of an organization travel with it, and the addresses that name them are written for the receiving server.

The cases that matter: a file arrives byte for byte in the receiving server's container of its ROLE (not the source's container name), an address of the source's own container is written for
the receiving server and one that points anywhere else is left exactly as written, nothing is written when the bundle's files do not fit the server, and nothing stays when the import fails.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import subprocess
import uuid
import zipfile
from pathlib import Path

import pytest

from tests.org_transfer_empty_server import empty_server as _empty_server
from tests.test_5154_org_export_realdb import NOW, _seed_org
from tests.test_5154_org_import_realdb import _REAL_DB_URL, _another_person, _count, _export_seeded, _rewrite

from app.services.org_transfer.storage_roles import StorageRoles

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]

SRC = StorageRoles(provider="gcs", memo="mem-src", avatars="av-src", channel_media="ch-src")
TGT = StorageRoles(provider="local", memo="sprintable-memo-attachments", avatars="avatars", channel_media="channel-media")


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _put(root: Path, container: str, path: str, data: bytes) -> None:
    p = root / container / path
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)


# --- the pure parts -------------------------------------------------------------------------------------------------------------------------------------------------------------------


def test_the_defaults_of_the_roles_are_the_ones_the_app_reads():
    """`storage_roles.current_roles` repeats three defaults of the app; a drift is a test failure, not a silently different container"""
    from app.services import avatar_upload
    from app.services.org_transfer import storage_roles as sr

    root = Path(__file__).resolve().parents[1] / "app"
    attachments = (root / "routers" / "attachments.py").read_text()
    m = re.search(r'os\.environ\.get\("GCS_MEMO_ATTACHMENTS_BUCKET", "([^"]+)"\)', attachments)
    assert m and m.group(1) == sr.DEFAULT_MEMO_CONTAINER
    assert avatar_upload.LOCAL_AVATARS_CONTAINER == sr.LOCAL_AVATARS_CONTAINER


def test_current_roles_follow_the_environment(monkeypatch):
    from app.services.org_transfer.storage_roles import current_roles

    for k in ("STORAGE_PROVIDER", "GCS_MEMO_ATTACHMENTS_BUCKET", "GCS_AVATARS_BUCKET", "GCS_CHANNEL_MEDIA_BUCKET"):
        monkeypatch.delenv(k, raising=False)
    local = current_roles()
    assert (local.provider, local.memo, local.avatars, local.channel_media) == ("local", "sprintable-memo-attachments", "avatars", "channel-media")
    monkeypatch.setenv("STORAGE_PROVIDER", "gcs")
    gcs = current_roles()
    assert (gcs.provider, gcs.avatars, gcs.channel_media) == ("gcs", None, None)  # a bucket server without the setting has no such container
    monkeypatch.setenv("GCS_AVATARS_BUCKET", "av-x")
    monkeypatch.setenv("GCS_CHANNEL_MEDIA_BUCKET", "ch-x")
    monkeypatch.setenv("GCS_MEMO_ATTACHMENTS_BUCKET", "mem-x")
    assert current_roles().as_manifest()["containers"] == {"memo_attachments": "mem-x", "avatars": "av-x", "channel_media": "ch-x"}


def test_addresses_are_told_by_the_apps_own_rule():
    from app.services.org_transfer.blobs import avatar_object_path, memo_object_path

    assert memo_object_path("org/o/f.png", "mem-src") == "org/o/f.png"
    assert memo_object_path("https://storage.googleapis.com/mem-src/org/o/f.png", "mem-src") == "org/o/f.png"
    assert memo_object_path("https://storage.googleapis.com/another-bucket/org/o/f.png", "mem-src") is None
    assert memo_object_path("https://example.com/mem-src/org/o/f.png", "mem-src") is None
    assert avatar_object_path("https://storage.googleapis.com/av-src/avatar/a.png", "av-src") == "avatar/a.png"
    assert avatar_object_path("/api/storage/local/avatars/avatar/a.png", "avatars") == "avatar/a.png"
    assert avatar_object_path("https://storage.googleapis.com/other/avatar/a.png", "av-src") is None
    assert avatar_object_path("https://lh3.googleusercontent.com/a.png", "av-src") is None
    assert avatar_object_path("https://storage.googleapis.com/av-src/a.png", None) is None
    # a path a bundle may not carry is not «ours»: the address stays as written (it would otherwise be rewritten to a file the bundle does not hold)
    assert avatar_object_path("https://storage.googleapis.com/av-src/avatar/./a.png", "av-src") is None
    assert memo_object_path("org/./f.png", "mem-src") is None


@pytest.mark.parametrize("path,ok", [("org/o/f.png", True), ("a", True), ("../x", False), ("a/../b", False), ("/abs", False), ("a//b", False), ("a\\b", False), ("https://x/y", False), ("", False), ("a\x00b", False), ("a/./b", False), ("a?b", False), ("a#b", False), ("./a", False)])
def test_a_path_a_bundle_may_name(path, ok):
    from app.services.org_transfer.blobs import valid_object_path

    assert valid_object_path(path) is ok


def test_every_column_that_looks_like_the_address_of_a_stored_file_is_classified():
    """a column added later whose name looks like a file address must be put in `ADDRESS_COLUMNS` (and rewritten / collected) or in `NOT_A_STORED_FILE` with the reason — never carried by luck"""
    import app.models  # noqa: F401
    from app.core.database import Base
    from app.services.org_transfer.blobs import ADDRESS_COLUMNS, NOT_A_STORED_FILE
    from app.services.org_transfer.registry import EXCLUDE, TABLES, exportable_columns

    looks = re.compile(r"(object_path|_url$|^url$|path$|storage|blob|bucket|container|media|file|image|avatar|thumbnail|attachment)", re.I)
    found = set()
    for n, spec in TABLES.items():
        if spec.kind == EXCLUDE or n not in Base.metadata.tables:
            continue
        for c in exportable_columns(n):
            if looks.search(c):
                found.add(f"{n}.{c}")
    assert found - set(ADDRESS_COLUMNS) - set(NOT_A_STORED_FILE) == set(), "classify these"
    # nothing is listed that does not exist (a typo would hide a column)
    every = {f"{n}.{c.name}" for n, t in Base.metadata.tables.items() for c in t.c}
    assert (set(ADDRESS_COLUMNS) | set(NOT_A_STORED_FILE)) - every == set()
    assert set(ADDRESS_COLUMNS) & set(NOT_A_STORED_FILE) == set()


# --- the round trip -------------------------------------------------------------------------------------------------------------------------------------------------------------------

F1, F2, AV, CH_O, CH_D, CH_V, OTHER_F = (b"file-one-" * 300, b"file-two-" * 500, b"\x89PNG-avatar" * 40, b"channel-original" * 90, b"channel-derived" * 30, b"channel-video" * 700, b"other-bucket-bytes" * 20)


async def _seed_files(conn, ids: dict, src_root: Path) -> dict:
    """a source whose rows name files in the source's containers: a registered file (two ways of naming it), one of another container, an avatar, a canvas image, a foreign address, channel media"""
    from app.core.database import Base

    T = Base.metadata.tables
    x = ids["x"]
    org, project, owner = ids["org"], ids["project"], ids["owner_member"]
    _put(src_root, "mem-src", "org/o/f1.png", F1)
    _put(src_root, "mem-src", "org/o/f2.png", F2)
    _put(src_root, "av-src", "avatar/a.png", AV)
    _put(src_root, "ch-src", "channel-media/o/d/orig.png", CH_O)
    _put(src_root, "ch-src", "channel-media/o/d/derived.png", CH_D)
    _put(src_root, "ch-src", "channel-media/o/d/v.mp4", CH_V)
    _put(src_root, "elsewhere", "x/y.bin", OTHER_F)
    await conn.execute(T["assets"].update().where(T["assets"].c.id == x["asset"]).values(container="mem-src", object_path="org/o/f1.png", name="f1.png", content_type="image/png", size_bytes=len(F1)))
    await conn.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=org, project_id=project, container="mem-src", object_path="org/o/f2.png", name="f2.png", content_type="image/png", size_bytes=len(F2)))
    await conn.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=org, project_id=project, container="elsewhere", object_path="x/y.bin", name="y.bin", content_type="application/octet-stream", size_bytes=len(OTHER_F)))
    await conn.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=org, project_id=project, container="mem-src", object_path="org/o/gone.png", name="gone.png", size_bytes=5))  # the file is not in the storage
    atts = [
        {"url": "org/o/f1.png", "name": "f1.png", "size": len(F1), "content_type": "image/png"},
        {"url": "https://storage.googleapis.com/mem-src/org/o/f2.png", "name": "f2.png", "size": len(F2), "content_type": "image/png"},
        {"url": "https://storage.googleapis.com/some-other-bucket/z.png", "name": "z.png", "size": 3, "content_type": "image/png"},
    ]
    await conn.execute(T["conversation_messages"].update().where(T["conversation_messages"].c.id == ids["msg1"]).values(attachments=atts))
    await conn.execute(T["stories"].update().where(T["stories"].c.id == ids["story"]).values(attachments=[atts[1]]))
    await conn.execute(T["members"].update().where(T["members"].c.id == owner).values(avatar_url="https://storage.googleapis.com/av-src/avatar/a.png"))
    await conn.execute(T["members"].update().where(T["members"].c.id == ids["agent"]).values(avatar_url="https://example.com/not-ours.png"))
    await conn.execute(T["artifact_nodes"].update().where(T["artifact_nodes"].c.id == x["node"]).values(props={"src": "https://storage.googleapis.com/mem-src/org/o/f1.png", "alt": "kept"}))
    cd, cv, img, vid = (uuid.uuid4() for _ in range(4))
    await conn.execute(T["channel_post_drafts"].insert().values(id=cd, org_id=org, work_item_id=ids["story"], channel="threads", connection_id=uuid.uuid4()))
    await conn.execute(T["channel_post_versions"].insert().values(id=cv, draft_id=cd, version=1, text="t", body_sha256="0" * 64, author_member_id=owner, author_kind="human"))
    await conn.execute(T["channel_post_images"].insert().values(
        id=img, org_id=org, draft_id=cd, version_id=cv, position=0, original_object_path="channel-media/o/d/orig.png", original_sha256=_sha(CH_O), original_content_type="image/png", original_bytes=len(CH_O), original_width=10, original_height=10,
        derived_object_path="channel-media/o/d/derived.png", derived_sha256=_sha(CH_D), derived_content_type="image/png", derived_bytes=len(CH_D), derived_width=5, derived_height=5, created_by=owner))
    await conn.execute(T["channel_post_videos"].insert().values(
        id=vid, org_id=org, draft_id=cd, version_id=cv, original_object_path="channel-media/o/d/v.mp4", original_sha256=_sha(CH_V), original_content_type="video/mp4", original_bytes=len(CH_V), duration_seconds=1, width=10, height=10, codec="h264", created_by=owner))
    return {"draft": cd, "version": cv}


def _local(root: Path, monkeypatch):
    from app.services.storage.local import LocalStorageProvider

    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(root))
    return LocalStorageProvider()


async def _export_with_files(tmp_path, monkeypatch, label="blobs"):
    src_root = tmp_path / "src-storage"
    storage = _local(src_root, monkeypatch)

    async def mutate(conn, ids):
        ids["files"] = await _seed_files(conn, ids, src_root)

    ids, bundle = await _export_seeded(tmp_path, label, mutate=mutate, export_kwargs={"storage": storage, "roles": SRC})
    return ids, bundle, src_root


def _tree(root: Path) -> dict[str, str]:
    return {str(p.relative_to(root)): _sha(p.read_bytes()) for p in sorted(root.rglob("*")) if p.is_file()}


async def _import_to(tmp_path, monkeypatch, bundle, engine, *, roles=TGT, name="tgt-storage", **kw):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    root = tmp_path / name
    storage = _local(root, monkeypatch)
    with BundleReader(bundle) as r:
        report = await import_bundle(engine, r, storage=storage, roles=roles, **kw)
    return report, root


async def test_the_files_arrive_in_the_receiving_servers_containers_and_the_addresses_are_written_for_it(tmp_path, monkeypatch):
    from sqlalchemy import select

    from app.core.database import Base

    ids, bundle, src_root = await _export_with_files(tmp_path, monkeypatch)
    with zipfile.ZipFile(bundle) as zf:
        m = json.loads(zf.read("manifest.json"))
    assert m["storage"]["provider"] == "gcs" and m["storage"]["containers"] == {"memo_attachments": "mem-src", "avatars": "av-src", "channel_media": "ch-src"}
    assert m["blobs"]["carried"] and m["blobs"]["files"] == 7 and m["blobs"]["listed"] == 8 and m["blobs"]["not_carried"]["missing"] == 1
    assert m["blobs"]["by_role"]["channel_media"]["files"] == 3 and m["blobs"]["by_role"]["avatars"]["files"] == 1 and m["blobs"]["by_role"]["other"]["files"] == 1
    assert m["storage"]["addresses"]["conversation_messages.attachments"] == {"ours": 2, "not_ours": 1}
    assert m["storage"]["addresses"]["members.avatar_url"] == {"ours": 1, "not_ours": 1}
    async with _empty_server() as target:
        report, tgt_root = await _import_to(tmp_path, monkeypatch, bundle, target)
        # the bytes are in the TARGET's container of each role, not in the source's container names
        tree = _tree(tgt_root)
        assert tree == {
            "sprintable-memo-attachments/org/o/f1.png": _sha(F1), "sprintable-memo-attachments/org/o/f2.png": _sha(F2), "avatars/avatar/a.png": _sha(AV),
            "channel-media/channel-media/o/d/orig.png": _sha(CH_O), "channel-media/channel-media/o/d/derived.png": _sha(CH_D), "channel-media/channel-media/o/d/v.mp4": _sha(CH_V),
            "elsewhere/x/y.bin": _sha(OTHER_F),
        }
        assert report.files.put == 7 and report.files.not_carried_by_the_bundle == {"missing": 1}
        T = Base.metadata.tables
        async with target.connect() as c:
            containers = sorted((await c.execute(select(T["assets"].c.container))).scalars().all())
            msg = (await c.execute(select(T["conversation_messages"].c.attachments).where(T["conversation_messages"].c.id == ids["msg1"]))).scalar_one()
            story = (await c.execute(select(T["stories"].c.attachments).where(T["stories"].c.id == ids["story"]))).scalar_one()
            avatars = dict((await c.execute(select(T["members"].c.id, T["members"].c.avatar_url))).all())
            props = (await c.execute(select(T["artifact_nodes"].c.props).where(T["artifact_nodes"].c.id == ids["x"]["node"]))).scalar_one()
        assert containers == ["elsewhere", "sprintable-memo-attachments", "sprintable-memo-attachments", "sprintable-memo-attachments"]
        assert [a["url"] for a in msg] == ["org/o/f1.png", "org/o/f2.png", "https://storage.googleapis.com/some-other-bucket/z.png"]  # ours → the object path; the other bucket as written
        assert [a["url"] for a in story] == ["org/o/f2.png"]
        assert avatars[ids["owner_member"]] == "/api/storage/local/avatars/avatar/a.png" and avatars[ids["agent"]] == "https://example.com/not-ours.png"
        assert props == {"src": "https://storage.googleapis.com/sprintable-memo-attachments/org/o/f1.png", "alt": "kept"}
        assert report.addresses_rewritten == {"artifact_nodes.props": 1, "assets.container": 3, "conversation_messages.attachments": 1, "members.avatar_url": 1, "stories.attachments": 1}
        assert report.addresses_left_as_written == {"conversation_messages.attachments": 1, "members.avatar_url": 1}


LEGACY = "https://storage.googleapis.com/sprintable-memo-attachments/"  # the compiled-in attachments bucket name: rows written before a cloud server split its buckets by environment still carry it


async def test_an_address_of_the_old_attachments_bucket_is_moved_when_the_source_holds_the_file_and_stays_as_written_when_it_does_not(tmp_path, monkeypatch):
    """story 5154 piece 5 — the source's own container is `mem-src`; some rows still name the old bucket. The file is looked for in the source's OWN container by the same path (that is where the
    registry rows of such attachments point): found → it travels and the address is written for the receiving server; not found → the address stays exactly as written and the manifest says
    «old bucket, not held» (a different number from «ours and gone»). A file the registry names too is the same file: carried once."""
    from sqlalchemy import select

    from app.core.database import Base

    src_root = tmp_path / "src-storage"
    storage = _local(src_root, monkeypatch)
    L1, L4 = b"legacy-one" * 7, b"legacy-four" * 5

    async def mutate(conn, ids):
        T = Base.metadata.tables
        org, project = ids["org"], ids["project"]
        _put(src_root, "mem-src", "org/o/l1.png", L1)
        _put(src_root, "mem-src", "org/o/l4.png", L4)
        await conn.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=org, project_id=project, container="mem-src", object_path="org/o/l4.png", name="l4.png", size_bytes=len(L4)))
        await conn.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=org, project_id=project, container="mem-src", object_path="org/o/l5.png", name="l5.png", size_bytes=3))  # named by the registry, not in storage
        atts = [{"url": LEGACY + "org/o/l1.png", "name": "l1.png"}, {"url": LEGACY + "org/o/l2.png", "name": "l2.png"}, {"url": LEGACY + "org/o/l4.png", "name": "l4.png"}, {"url": LEGACY + "org/o/l5.png", "name": "l5.png"}]
        await conn.execute(T["conversation_messages"].update().where(T["conversation_messages"].c.id == ids["msg1"]).values(attachments=atts))
        await conn.execute(T["artifact_nodes"].update().where(T["artifact_nodes"].c.id == ids["x"]["node"]).values(props={"src": LEGACY + "org/o/l3.png"}))

    ids, bundle = await _export_seeded(tmp_path, "legacy", mutate=mutate, export_kwargs={"storage": storage, "roles": SRC})
    with zipfile.ZipFile(bundle) as zf:
        m = json.loads(zf.read("manifest.json"))
        index = [json.loads(line) for line in zf.read("files/index.jsonl").decode().splitlines()]
    nc = m["blobs"]["not_carried"]
    assert m["blobs"]["files"] == 2 and nc["missing_old_bucket_address"] == 2  # l1 + l4 carried · l2, l3 named only by the old bucket and absent
    ours_and_gone = {e["path"] for e in index if e["status"] == "missing" and not e.get("old_bucket_address_only")}
    assert nc["missing"] == len(ours_and_gone) and "org/o/l5.png" in ours_and_gone  # l5: the registry's own and absent (the seeded organization has one more of its own)
    assert {e["path"] for e in index if e.get("old_bucket_address_only")} == {"org/o/l1.png", "org/o/l2.png", "org/o/l3.png"}  # l4 is also the registry's: not «old bucket only»
    assert m["storage"]["addresses"]["conversation_messages.attachments"] == {"ours": 4, "not_ours": 0}
    async with _empty_server() as target:
        report, tgt_root = await _import_to(tmp_path, monkeypatch, bundle, target)
        assert _tree(tgt_root) == {"sprintable-memo-attachments/org/o/l1.png": _sha(L1), "sprintable-memo-attachments/org/o/l4.png": _sha(L4)}
        assert report.files.not_carried_by_the_bundle == {"missing": nc["missing"], "missing_old_bucket_address": 2}
        T = Base.metadata.tables
        async with target.connect() as c:
            msg = (await c.execute(select(T["conversation_messages"].c.attachments).where(T["conversation_messages"].c.id == ids["msg1"]))).scalar_one()
            props = (await c.execute(select(T["artifact_nodes"].c.props).where(T["artifact_nodes"].c.id == ids["x"]["node"]))).scalar_one()
        assert [a["url"] for a in msg] == ["org/o/l1.png", LEGACY + "org/o/l2.png", "org/o/l4.png", LEGACY + "org/o/l5.png"]  # found → the object path · not found → as written
        assert props == {"src": LEGACY + "org/o/l3.png"}
        assert report.addresses_rewritten["conversation_messages.attachments"] == 2 and report.addresses_left_as_written["conversation_messages.attachments"] == 2
        assert report.addresses_left_as_written["artifact_nodes.props"] == 1


def test_an_old_bucket_address_whose_file_did_not_come_along_is_left_exactly_as_written():
    """the rewriter needs the set of paths the bundle holds a file for (no default): an old-bucket address outside it stays as written, one inside it is written for the receiving server"""
    import inspect

    from app.services.org_transfer.blobs import Rewriter

    assert inspect.signature(Rewriter).parameters["carried_memo_paths"].default is inspect.Parameter.empty
    url = LEGACY + "org/o/x.png"
    for carried, expected in ((frozenset(), url), (frozenset({"org/o/y.png"}), url), (frozenset({"org/o/x.png"}), "org/o/x.png")):
        values = {"attachments": [{"url": url}]}
        Rewriter(SRC, TGT, lambda c, p: "", carried).row("conversation_messages", values)
        assert values["attachments"][0]["url"] == expected


def test_the_old_bucket_form_is_read_only_on_a_server_whose_own_container_is_named_otherwise():
    from app.services.org_transfer.blobs import memo_address

    assert memo_address(LEGACY + "a/b.png", "mem-src") == ("a/b.png", True)
    assert memo_address("https://storage.googleapis.com/mem-src/a/b.png", "mem-src") == ("a/b.png", False)
    assert memo_address("a/b.png", "mem-src") == ("a/b.png", False)  # a bare path is the server's own
    assert memo_address(LEGACY + "a/b.png", "sprintable-memo-attachments") == ("a/b.png", False)  # the same name: not «old»
    assert memo_address("https://storage.googleapis.com/another-bucket/a/b.png", "mem-src") == (None, False)
    assert memo_address("https://example.com/sprintable-memo-attachments/a/b.png", "mem-src") == (None, False)
    assert memo_address(LEGACY + "a/../b.png", "mem-src") == (None, False)
    assert memo_address("ftp://storage.googleapis.com/sprintable-memo-attachments/a/b.png", "mem-src") == (None, False)  # not the https form the app wrote


def _vitest() -> Path | None:
    """the web test runner: apps/web's own, or the one the lane keeps (a worktree has no node_modules of its own)"""
    web = Path(__file__).resolve().parents[2] / "apps" / "web"
    for base in (web, Path(os.environ.get("ORG_TRANSFER_WEB_NODE_DIR", "")) if os.environ.get("ORG_TRANSFER_WEB_NODE_DIR") else None):
        if base and (base / "node_modules" / ".bin" / "vitest").exists():
            return base
    return None


async def test_a_moved_avatar_and_attachment_are_served_by_the_receiving_servers_web_route(tmp_path, monkeypatch):
    """the whole way, not just rows: after the move into a local-provider server, THIS server's web route (`/api/storage/local/...`, run by vitest) serves the moved avatar and a moved
    attachment with the same sha256 as in the source. Needs the web test runner (skipped where there is none — the two defaults the answer rests on are pinned below without it)."""
    from sqlalchemy import select

    from app.core.database import Base

    base = _vitest()
    if base is None:
        pytest.skip("no web test runner (apps/web/node_modules) here")
    from app.services.org_transfer.storage_roles import current_roles

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    for k in ("GCS_MEMO_ATTACHMENTS_BUCKET", "GCS_AVATARS_BUCKET", "GCS_CHANNEL_MEDIA_BUCKET"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("STORAGE_PROVIDER", "local")  # a fresh local server: the receiving containers are what its own defaults say, not what this test says
    async with _empty_server() as target:
        _, tgt_root = await _import_to(tmp_path, monkeypatch, bundle, target, roles=current_roles())
        T = Base.metadata.tables
        async with target.connect() as c:
            avatar = (await c.execute(select(T["members"].c.avatar_url).where(T["members"].c.id == ids["owner_member"]))).scalar_one()
            row = (await c.execute(select(T["assets"].c.container, T["assets"].c.object_path).where(T["assets"].c.object_path == "org/o/f1.png"))).one()
            msg = (await c.execute(select(T["conversation_messages"].c.attachments).where(T["conversation_messages"].c.id == ids["msg1"]))).scalar_one()
    fixture = tmp_path / "served.json"
    fixture.write_text(json.dumps({
        "root": str(tgt_root),
        "avatar": {"url": avatar, "sha256": _sha(AV)},
        "attachment": {"container": row.container, "object_path": row.object_path, "sha256": _sha(F1)},
        "bare_attachment": {"object_path": msg[1]["url"], "sha256": _sha(F2)},
    }))
    env = {**os.environ, "ORG_TRANSFER_SERVED_FIXTURE": str(fixture), "CI": "1"}
    web = Path(__file__).resolve().parents[2] / "apps" / "web"
    proc = subprocess.run(
        [str(base / "node_modules" / ".bin" / "vitest"), "run", "src/app/api/storage/local/[...path]/route.org-transfer.5154.test.ts", "--reporter=default"],
        cwd=web, env=env, capture_output=True, text=True, timeout=600, stdin=subprocess.DEVNULL,
    )
    out = proc.stdout + proc.stderr
    assert proc.returncode == 0 and "3 passed" in out and "skipped" not in out, out[-3000:]


def test_the_web_servers_defaults_are_the_containers_the_transfer_writes_to():
    """without the web test runner the answer still rests on two literals of the web side: the avatar container and the attachment container a local server reads"""
    web = Path(__file__).resolve().parents[2] / "apps" / "web" / "src" / "lib" / "storage"
    assert "process.env['GCS_AVATARS_BUCKET'] || 'avatars'" in (web / "local-public.ts").read_text()
    assert "process.env['GCS_MEMO_ATTACHMENTS_BUCKET'] ?? 'sprintable-memo-attachments'" in (web / "config.ts").read_text()
    from app.services.org_transfer.storage_roles import StorageRoles

    assert (TGT.memo, TGT.avatars) == ("sprintable-memo-attachments", "avatars") and isinstance(TGT, StorageRoles)


async def test_exported_again_from_the_receiving_server_every_file_is_the_same(tmp_path, monkeypatch):
    """the bundle that comes out of the receiving server holds the same files, byte for byte, role for role — the check a transfer is measured by"""
    from app.services.org_transfer.exporter import export_org

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    async with _empty_server() as target:
        _, tgt_root = await _import_to(tmp_path, monkeypatch, bundle, target)
        storage = _local(tgt_root, monkeypatch)
        again = await export_org(target, ids["org"], tmp_path / "again.zip", exported_at=NOW, storage=storage, roles=TGT)

    def files(path: Path) -> dict[tuple[str, str], str]:
        with zipfile.ZipFile(path) as zf:
            return {(e["role"], e["path"]): e["sha256"] for e in map(json.loads, zf.read("files/index.jsonl").decode().splitlines()) if e["status"] == "ok"}

    assert files(again.path) == files(bundle) and len(files(bundle)) == 7
    assert again.manifest["blobs"]["files"] == 7 and again.manifest["blobs"]["not_carried"]["missing"] == 1  # the one that was never in the storage is still not there — counted, never silently gone


async def test_a_dry_run_puts_no_file_and_a_second_import_finds_them_already_there(tmp_path, monkeypatch):
    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    async with _empty_server() as target:
        report, root = await _import_to(tmp_path, monkeypatch, bundle, target, dry_run=True, name="dry")
        assert not root.exists() or _tree(root) == {}
        assert report.files.put == 0 and report.files.already_there == 0
        assert await _count(target, "organizations") == 0
        first, root2 = await _import_to(tmp_path, monkeypatch, bundle, target, name="real")
        second, _ = await _import_to(tmp_path, monkeypatch, bundle, target, name="real")
        assert first.files.put == 7 and second.files.put == 0 and second.files.already_there == 7
        assert len(_tree(root2)) == 7


async def test_a_server_with_no_container_for_a_kind_of_file_refuses_and_writes_nothing(tmp_path, monkeypatch):
    from app.services.org_transfer.importer import ImportRefused

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    no_channel = StorageRoles(provider="gcs", memo="mem-t", avatars="av-t", channel_media=None)
    async with _empty_server() as target:
        with pytest.raises(ImportRefused) as e:
            await _import_to(tmp_path, monkeypatch, bundle, target, roles=no_channel, name="refused")
        assert "3 channel_media file(s)" in str(e.value) and "no container" in str(e.value)
        assert await _count(target, "organizations") == 0
        assert not (tmp_path / "refused").exists() or _tree(tmp_path / "refused") == {}


async def test_a_file_already_in_the_receiving_container_with_other_bytes_is_not_overwritten(tmp_path, monkeypatch):
    from app.services.org_transfer.importer import ImportRefused

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    root = tmp_path / "taken"
    _put(root, "sprintable-memo-attachments", "org/o/f1.png", b"somebody else's file")
    async with _empty_server() as target:
        with pytest.raises(ImportRefused) as e:
            await _import_to(tmp_path, monkeypatch, bundle, target, name="taken")
        assert "different bytes" in str(e.value)
        assert (root / "sprintable-memo-attachments/org/o/f1.png").read_bytes() == b"somebody else's file"
        assert await _count(target, "organizations") == 0


async def test_when_the_import_fails_the_files_it_put_are_taken_away_again(tmp_path, monkeypatch):
    """a refusal AFTER the files are in (an id that names another organization's member on this server) — the files this run created are removed, the one that was already there stays"""
    from app.core.database import Base
    from app.services.org_transfer.importer import ImportRefused

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    foreign = uuid.uuid4()
    edited = _rewrite(bundle, tmp_path / "edited.zip", lambda t, rows: [{**r, "sender_id": str(foreign)} for r in rows] if t == "conversation_messages" else rows)
    async with _empty_server() as target:
        T = Base.metadata.tables
        async with target.begin() as c:
            other = await _seed_org(c, "holder-files")
            await _another_person(c)
            await c.execute(T["members"].insert().values(id=foreign, org_id=other["org"], type="human", name="theirs"))
        root = tmp_path / "cleanup"
        _put(root, "sprintable-memo-attachments", "org/o/f2.png", F2)  # already there with the same bytes: not this run's to remove
        with pytest.raises(ImportRefused) as e:
            await _import_to(tmp_path, monkeypatch, edited, target, name="cleanup")
        assert "another organization" in str(e.value)
    assert _tree(root) == {"sprintable-memo-attachments/org/o/f2.png": _sha(F2)}


async def test_when_the_storage_stops_taking_files_half_way_what_was_put_is_taken_away_again(tmp_path, monkeypatch):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle
    from app.services.storage.local import LocalStorageProvider

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    root = tmp_path / "halfway"
    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(root))

    class Full(LocalStorageProvider):
        puts = 0

        async def put_object(self, container, object_path, data, *, content_type=None):
            Full.puts += 1
            return False if Full.puts == 4 else await super().put_object(container, object_path, data, content_type=content_type)

    from app.services.org_transfer.blob_files import FileWriteError

    async with _empty_server() as target:
        with BundleReader(bundle) as r, pytest.raises(FileWriteError):
            await import_bundle(target, r, storage=Full(), roles=TGT)
        assert await _count(target, "organizations") == 0
    assert Full.puts == 4 and _tree(root) == {}


# --- a bundle that was damaged or edited ------------------------------------------------------------------------------------------------------------------------------------


def _tamper(src: Path, dst: Path, edit) -> Path:
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for n in zin.namelist():
            data = edit(n, zin.read(n))
            if data is not None:
                zout.writestr(n, data)
    return dst


async def test_a_bundle_whose_files_do_not_match_its_manifest_is_refused_before_anything_is_written(tmp_path, monkeypatch):
    from app.services.org_transfer.bundle import BundleError, BundleReader

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    with zipfile.ZipFile(bundle) as zf:
        key = next(n for n in zf.namelist() if n.startswith("files/") and n != "files/index.jsonl")
        index = zf.read("files/index.jsonl").decode()

    def changed_bytes(n, d):
        return d + b"x" if n == key else d

    def swapped_bytes(n, d):  # the same length, other bytes: only the checksum can tell
        return (b"X" + d[1:]) if n == key else d

    def dropped_file(n, d):
        return None if n == key else d

    def extra_file(n, d):
        return d

    def edited_index(n, d):
        return d.replace(b'"path":"org/o/f1.png"', b'"path":"org/o/../f1.png"') if n == "files/index.jsonl" else d

    for name, edit in (("bytes", changed_bytes), ("swapped", swapped_bytes), ("dropped", dropped_file), ("index", edited_index)):
        bad = _tamper(bundle, tmp_path / f"bad-{name}.zip", edit)
        with pytest.raises(BundleError):
            with BundleReader(bad) as r:
                r.verify_integrity()
    # a file the index does not name
    extra = tmp_path / "bad-extra.zip"
    with zipfile.ZipFile(bundle) as zin, zipfile.ZipFile(extra, "w") as zout:
        for n in zin.namelist():
            zout.writestr(n, zin.read(n))
        zout.writestr("files/" + "0" * 64, b"smuggled")
    with pytest.raises(BundleError):
        with BundleReader(extra) as r:
            r.verify_integrity()
    assert '"status"' in index


async def test_a_file_the_source_storage_cannot_read_stops_the_export_but_a_missing_one_is_counted(tmp_path, monkeypatch):
    """«not there» is a number in the manifest; «could not be read» (credentials, network) is an error — it is never guessed to be «not there»"""
    from app.services.org_transfer.blob_files import BlobReadError
    from app.services.org_transfer.exporter import export_org
    from app.services.storage.local import LocalStorageProvider
    from sqlalchemy.ext.asyncio import create_async_engine

    class Broken(LocalStorageProvider):
        async def download_object(self, container, object_path):
            if object_path.endswith("f2.png"):
                raise PermissionError("denied")
            return await super().download_object(container, object_path)

    src_root = tmp_path / "src-storage"
    _local(src_root, monkeypatch)

    async def mutate(conn, ids):
        ids["files"] = await _seed_files(conn, ids, src_root)

    with pytest.raises(BlobReadError):
        await _export_seeded(tmp_path, "broken", mutate=mutate, export_kwargs={"storage": Broken(), "roles": SRC})
    assert not list(tmp_path.glob(".broken.zip.*.part")) and not (tmp_path / "broken.zip").exists()
    assert create_async_engine and export_org  # (imported for the readers of this test)


# --- what a second look at the first version found ------------------------------------------------------------------------------------------------------------------------------


def _edit_manifest(src: Path, dst: Path, edit) -> Path:
    def go(n, d):
        if n != "manifest.json":
            return d
        m = json.loads(d)
        edit(m)
        return json.dumps(m, indent=2, sort_keys=True)

    return _tamper(src, dst, go)


async def test_a_manifest_that_does_not_tell_what_the_index_tells_is_refused(tmp_path, monkeypatch):
    from app.services.org_transfer.bundle import BundleError, BundleReader

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)

    def other_container(m):
        m["storage"]["containers"]["memo_attachments"] = "mem-other"  # the index still says «mem-src»: the files would go to one container and the assets name another

    def other_counts(m):
        m["blobs"]["by_role"]["avatars"]["files"] += 1
        m["blobs"]["files"] += 1

    def other_missing(m):
        m["blobs"]["not_carried"]["missing"] = 0

    for name, edit in (("container", other_container), ("counts", other_counts), ("missing", other_missing)):
        bad = _edit_manifest(bundle, tmp_path / f"m-{name}.zip", edit)
        with pytest.raises(BundleError):
            with BundleReader(bad) as r:
                r.verify_integrity()


async def test_a_file_larger_than_the_cap_is_refused_before_it_is_read(tmp_path, monkeypatch):
    from app.services.org_transfer import blob_files
    from app.services.org_transfer.bundle import BundleError, BundleReader

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    monkeypatch.setattr(blob_files, "MAX_BLOB_BYTES", 1000)  # the cap this reader holds: the 5-10 KB files of the bundle are over it
    with pytest.raises(BundleError) as e:
        with BundleReader(bundle) as r:
            r.verify_integrity()
    assert "larger than" in str(e.value)


async def test_an_export_that_finds_none_of_its_files_is_a_wrong_storage_setting_not_an_empty_organization(tmp_path, monkeypatch):
    from app.services.org_transfer.blob_files import BlobReadError

    root = tmp_path / "wrong-root"
    storage = _local(root, monkeypatch)  # nothing is in it

    async def mutate(conn, ids):
        await _seed_files(conn, ids, tmp_path / "elsewhere")

    with pytest.raises(BlobReadError) as e:
        await _export_seeded(tmp_path, "wrong", mutate=mutate, export_kwargs={"storage": storage, "roles": SRC})
    assert "none of the" in str(e.value) and "storage settings" in str(e.value)
    # «I know»: the same export goes through, and says in its manifest that nothing was carried
    _, again = await _export_seeded(tmp_path, "wrong-ok", mutate=mutate, export_kwargs={"storage": storage, "roles": SRC, "check_something_was_found": False})
    with zipfile.ZipFile(again) as zf:
        assert json.loads(zf.read("manifest.json"))["blobs"]["files"] == 0


def test_a_file_that_only_deleted_rows_name_is_counted_as_such():
    from app.services.org_transfer.blobs import Collector

    c = Collector(SRC)
    c.row("conversation_messages", {"attachments": [{"url": "org/o/a.png"}], "deleted_at": "2026-01-01T00:00:00+00:00"})
    c.row("conversation_messages", {"attachments": [{"url": "org/o/b.png"}], "deleted_at": None})
    c.row("conversation_messages", {"attachments": [{"url": "org/o/b.png"}], "deleted_at": "2026-01-01T00:00:00+00:00"})
    live = {r.path: r.live for r in c.refs.values()}
    assert live == {"org/o/a.png": False, "org/o/b.png": True}


def test_a_path_the_bundle_may_not_carry_is_counted_and_not_collected():
    from app.services.org_transfer.blobs import Collector

    c = Collector(SRC)
    c.row("members", {"avatar_url": "https://storage.googleapis.com/av-src/avatar/./a.png", "deleted_at": None})
    c.row("assets", {"container": "mem-src", "object_path": "x/../y.png", "deleted_at": None})
    assert c.refs == {} and c.addresses["members.avatar_url"].not_ours == 1 and c.addresses["assets.object_path"].not_ours == 1


async def test_two_imports_of_the_same_bundle_at_once_both_end_with_every_file_in_place(tmp_path, monkeypatch):
    """the files go in under the organization's lock: neither import sees «not there» for a file the other is putting, and a finished import's files are nobody's to take away"""
    import asyncio

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    async with _empty_server() as target:
        results = await asyncio.gather(
            _import_to(tmp_path, monkeypatch, bundle, target, name="same"),
            _import_to(tmp_path, monkeypatch, bundle, target, name="same"),
        )
        assert sorted(r.files.put for r, _ in results) == [0, 7] and sorted(r.files.already_there for r, _ in results) == [0, 7]
        assert len(_tree(tmp_path / "same")) == 7


async def test_files_that_cannot_be_taken_away_again_are_named_in_the_failure(tmp_path):
    from app.services.org_transfer.blob_files import remove_created
    from app.services.storage.local import LocalStorageProvider

    class Stuck(LocalStorageProvider):
        async def delete_object(self, container, object_path):
            raise PermissionError("no")

    class Refusing(LocalStorageProvider):  # says «no» without raising, and cannot tell «not there» from «could not look»
        async def delete_object(self, container, object_path):
            return False

        async def head_object(self, container, object_path):
            return None

    assert await remove_created(Stuck(), [("c", "a/b.png")]) == [("c", "a/b.png")]
    assert await remove_created(Refusing(), [("c", "a/b.png")]) == [("c", "a/b.png")]


def test_the_files_read_at_once_are_bounded_by_the_size_the_storage_reports_not_by_eight_times_the_cap():
    from app.services.org_transfer.blob_files import _CONCURRENCY, _batches
    from app.services.org_transfer.blobs import MAX_BLOB_BYTES, BlobRef

    def ref(n, declared=1):
        return (f"k{n}", BlobRef(role="memo_attachments", container="c", path=f"p{n}", content_type=None, declared_bytes=declared, declared_sha256=None, live=True))

    big = [ref(i) for i in range(3)]  # the ROWS say 1 byte; the storage says two of these together are over the cap
    assert [len(b) for b in _batches(big, {k: MAX_BLOB_BYTES // 2 + 1 for k, _ in big})] == [1, 1, 1]
    small = [ref(i) for i in range(_CONCURRENCY * 2 + 1)]
    assert [len(b) for b in _batches(small, {k: 1000 for k, _ in small})] == [_CONCURRENCY, _CONCURRENCY, 1]
    unknown = [ref(i) for i in range(_CONCURRENCY)]  # no size told (absent, or could not be looked at): it may be as large as the cap, so each is read alone
    assert [len(b) for b in _batches(unknown, {})] == [1] * _CONCURRENCY


async def test_a_file_the_storage_says_is_over_the_cap_is_counted_and_never_downloaded(tmp_path, monkeypatch):
    from app.services.org_transfer import blob_files
    from app.services.storage.local import LocalStorageProvider

    calls: list[str] = []

    class Watching(LocalStorageProvider):
        async def download_object(self, container, object_path):
            calls.append(object_path)
            return await super().download_object(container, object_path)

    src_root = tmp_path / "src-storage"
    _local(src_root, monkeypatch)
    monkeypatch.setattr(blob_files, "MAX_BLOB_BYTES", 3000)  # f1 (2700 bytes) fits, f2 (4500), the channel video (9100) and the others do not

    async def mutate(conn, ids):
        ids["files"] = await _seed_files(conn, ids, src_root)

    _, bundle = await _export_seeded(tmp_path, "toolarge", mutate=mutate, export_kwargs={"storage": Watching(), "roles": SRC})
    with zipfile.ZipFile(bundle) as zf:
        m = json.loads(zf.read("manifest.json"))
    assert m["blobs"]["not_carried"]["too_large"] >= 2
    assert "org/o/f2.png" not in calls and "channel-media/o/d/v.mp4" not in calls and "org/o/f1.png" in calls


async def test_an_asset_whose_path_the_bundle_cannot_carry_keeps_its_container_as_written(tmp_path, monkeypatch):
    from sqlalchemy import select

    from app.core.database import Base

    src_root = tmp_path / "src-storage"
    storage = _local(src_root, monkeypatch)

    async def mutate(conn, ids):
        await _seed_files(conn, ids, src_root)
        T = Base.metadata.tables
        await conn.execute(T["assets"].insert().values(id=uuid.uuid4(), org_id=ids["org"], project_id=ids["project"], container="mem-src", object_path="x/../y.png", name="y.png"))

    _, bundle = await _export_seeded(tmp_path, "oddpath", mutate=mutate, export_kwargs={"storage": storage, "roles": SRC})
    async with _empty_server() as target:
        await _import_to(tmp_path, monkeypatch, bundle, target)
        T = Base.metadata.tables
        async with target.connect() as c:
            row = (await c.execute(select(T["assets"].c.container).where(T["assets"].c.object_path == "x/../y.png"))).scalar_one()
    assert row == "mem-src"


async def test_the_import_transaction_is_told_to_wait_idle_before_any_file_is_put(tmp_path, monkeypatch):
    from app.services.org_transfer import importer

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    order: list[str] = []
    real = importer.put_files

    async def watching(*a, **k):
        order.append("put")
        return await real(*a, **k)

    monkeypatch.setattr(importer, "put_files", watching)
    async with _empty_server() as target:
        from sqlalchemy import event

        @event.listens_for(target.sync_engine, "before_cursor_execute")
        def _see(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
            if "idle_in_transaction_session_timeout" in statement:
                order.append("timeout-off")

        await _import_to(tmp_path, monkeypatch, bundle, target)
    assert order == ["timeout-off", "put"]


async def test_a_failed_import_takes_its_files_away_before_it_rolls_back_and_lets_go_of_the_locks(tmp_path, monkeypatch):
    """if the transaction (and with it the advisory locks) were ended first, another import could adopt a file this one is about to remove: the removal comes before the rollback"""
    from sqlalchemy.ext.asyncio import AsyncTransaction

    from app.core.database import Base
    from app.services.org_transfer import importer
    from app.services.org_transfer.importer import ImportRefused

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    foreign = uuid.uuid4()
    edited = _rewrite(bundle, tmp_path / "edited2.zip", lambda t, rows: [{**r, "sender_id": str(foreign)} for r in rows] if t == "conversation_messages" else rows)
    order: list[str] = []
    real_remove, real_rollback = importer.remove_created, AsyncTransaction.rollback

    async def watching_remove(*a, **k):
        order.append("remove")
        return await real_remove(*a, **k)

    async def watching_rollback(self, *a, **k):
        order.append("rollback")
        return await real_rollback(self, *a, **k)

    async with _empty_server() as target:
        T = Base.metadata.tables
        async with target.begin() as c:
            other = await _seed_org(c, "holder-order")
            await _another_person(c)
            await c.execute(T["members"].insert().values(id=foreign, org_id=other["org"], type="human", name="theirs"))
        monkeypatch.setattr(importer, "remove_created", watching_remove)
        monkeypatch.setattr(AsyncTransaction, "rollback", watching_rollback)
        with pytest.raises(ImportRefused) as refused:
            await _import_to(tmp_path, monkeypatch, edited, target, name="order")
    assert "another organization" in str(refused.value)
    assert order == ["remove", "rollback"], order


async def test_a_commit_whose_answer_never_came_leaves_the_files_in_place(tmp_path, monkeypatch):
    """the rows may be in; a file left is an orphan at worst, a file taken away under committed rows is lost data"""
    from sqlalchemy.ext.asyncio import AsyncTransaction

    from app.core.database import Base
    from sqlalchemy import func, select

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    real_commit = AsyncTransaction.commit

    async def lost_answer(self, *a, **k):
        await real_commit(self, *a, **k)
        raise ConnectionResetError("the answer was lost")

    monkeypatch.setattr(AsyncTransaction, "commit", lost_answer)
    async with _empty_server() as target:
        with pytest.raises(ConnectionResetError) as e:
            await _import_to(tmp_path, monkeypatch, bundle, target, name="lost")
        assert any("outcome is unknown" in n for n in e.value.__notes__)
        async with target.connect() as c:
            assert (await c.execute(select(func.count()).select_from(Base.metadata.tables["organizations"]))).scalar_one() == 1
    assert len(_tree(tmp_path / "lost")) == 7


async def test_a_cancellation_in_the_middle_of_a_put_still_takes_that_file_away(tmp_path, monkeypatch):
    """the path is in the caller's list BEFORE the put, and the cleanup is shielded: nothing of this run stays"""
    import asyncio

    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle
    from app.services.storage.local import LocalStorageProvider

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    root = tmp_path / "cancel"
    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(root))

    class Cancelling(LocalStorageProvider):
        async def head_object(self, container, object_path):
            size = await super().head_object(container, object_path)
            if size is not None and not (self._seen if hasattr(self, "_seen") else False):
                self._seen = True
                raise asyncio.CancelledError  # the first check AFTER a put: the file is there, the import is told to stop
            return size

    async with _empty_server() as target:
        with pytest.raises(asyncio.CancelledError), BundleReader(bundle) as r:
            await import_bundle(target, r, storage=Cancelling(), roles=TGT)
    assert _tree(root) == {}


async def test_an_error_inside_the_cleanup_does_not_skip_the_rollback(tmp_path, monkeypatch):
    import asyncio

    from sqlalchemy.ext.asyncio import AsyncTransaction

    from app.core.database import Base
    from app.services.org_transfer import importer
    from app.services.org_transfer.importer import ImportRefused  # noqa: F401

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    foreign = uuid.uuid4()
    edited = _rewrite(bundle, tmp_path / "edited3.zip", lambda t, rows: [{**r, "sender_id": str(foreign)} for r in rows] if t == "conversation_messages" else rows)
    rolled: list[int] = []
    real_rollback = AsyncTransaction.rollback

    async def broken_remove(*a, **k):
        raise asyncio.CancelledError  # not an Exception: remove_created's own guard does not catch it

    async def watching_rollback(self, *a, **k):
        rolled.append(1)
        return await real_rollback(self, *a, **k)

    async with _empty_server() as target:
        T = Base.metadata.tables
        async with target.begin() as c:
            other = await _seed_org(c, "holder-cleanup")
            await c.execute(T["members"].insert().values(id=foreign, org_id=other["org"], type="human", name="theirs"))
        monkeypatch.setattr(importer, "remove_created", broken_remove)
        monkeypatch.setattr(AsyncTransaction, "rollback", watching_rollback)
        with pytest.raises(asyncio.CancelledError):
            await _import_to(tmp_path, monkeypatch, edited, target, name="cleanup2")
    assert rolled == [1]


async def test_an_import_stopped_by_a_cancel_scope_still_takes_its_files_away(tmp_path, monkeypatch):
    """the repository's cancellation is level-triggered (every later await is cancelled again): the cleanup runs in a shielded scope, or the files of a stopped import would stay"""
    import anyio

    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle
    from app.services.storage.local import LocalStorageProvider

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)
    root = tmp_path / "scoped"
    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(root))
    async with _empty_server() as target:
        with anyio.CancelScope() as scope:

            class Stopping(LocalStorageProvider):
                async def head_object(self, container, object_path):
                    size = await super().head_object(container, object_path)
                    if size is not None:  # right after the first put
                        scope.cancel()
                        await anyio.sleep(0)
                    return size

                async def delete_object(self, container, object_path):
                    await anyio.sleep(0)  # a checkpoint: an unshielded cleanup is cancelled here
                    return await super().delete_object(container, object_path)

            with BundleReader(bundle) as r:
                await import_bundle(target, r, storage=Stopping(), roles=TGT)
        assert scope.cancelled_caught
    assert _tree(root) == {}


async def _import_whose_commit_fails(tmp_path, monkeypatch, make_error, name):
    from sqlalchemy.ext.asyncio import AsyncTransaction

    ids, bundle, _ = await _export_with_files(tmp_path, monkeypatch)

    async def failing(self, *a, **k):
        raise make_error()

    monkeypatch.setattr(AsyncTransaction, "commit", failing)
    async with _empty_server() as target:
        with pytest.raises(Exception) as e:
            await _import_to(tmp_path, monkeypatch, bundle, target, name=name)
    return e.value, _tree(tmp_path / name)


async def test_a_commit_the_database_answered_with_an_error_takes_the_files_away(tmp_path, monkeypatch):
    """a deferred constraint at COMMIT (or a serialization failure): the server SAID no, the transaction is rolled back — nothing of this import may stay"""
    from sqlalchemy.exc import IntegrityError

    class Orig(Exception):
        sqlstate = "23503"

    err, tree = await _import_whose_commit_fails(tmp_path, monkeypatch, lambda: IntegrityError("COMMIT", {}, Orig("violates")), "refused")
    assert tree == {} and not any("outcome is unknown" in n for n in getattr(err, "__notes__", []))


async def test_a_commit_that_met_a_lost_connection_is_unknown_and_keeps_the_files(tmp_path, monkeypatch):
    from sqlalchemy.exc import DBAPIError

    class Orig(Exception):
        sqlstate = "08006"

    err, tree = await _import_whose_commit_fails(tmp_path, monkeypatch, lambda: DBAPIError("COMMIT", {}, Orig("connection failure")), "lostconn")
    assert len(tree) == 7 and any("outcome is unknown" in n for n in err.__notes__)
