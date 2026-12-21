"""story 5154 goal 6 — a bundle is taken only by a database at the migration head the bundle was exported at (the manifest's `schema_head`; PO 12-21: «the real move goes only to a
server at the exporter's head — an old head taking a new head's bundle is not a road we choose»). The column fit is a second line, not a stand-in: a database a few migrations behind
can fit every column and still differ in a constraint, a trigger or a default the rows rely on.

Each test names what it removes: the rule, the equality (one of several), a bundle that does not say its head, a database that has no migration record."""
from __future__ import annotations

import os

import pytest

from tests.org_transfer_empty_server import empty_server as _empty_server
from tests.test_5154_org_export_realdb import NOW
from tests.test_5154_org_import_realdb import _count, _ddl, _export_seeded

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def _heads_of(eng) -> list[str]:
    from sqlalchemy import text

    async with eng.connect() as c:
        return sorted((await c.execute(text("SELECT version_num FROM alembic_version"))).scalars())


async def _nothing_written(eng) -> None:
    for t in ("organizations", "docs", "conversation_messages"):
        assert await _count(eng, t) == 0, t


async def test_01_a_database_at_another_head_than_the_bundles_refuses_it_for_a_real_run_and_a_dry_run_and_writes_nothing(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    with BundleReader(bundle) as r:
        bundle_head = r.manifest["schema_head"]  # what the BUNDLE says, not what a database says
    assert isinstance(bundle_head, str) and bundle_head
    async with _empty_server() as target:
        assert await _heads_of(target) == [bundle_head]  # the same migrated target the other tests use
        await _ddl(target, "UPDATE alembic_version SET version_num = 'older_head_5154'")
        for dry in (False, True):
            with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
                await import_bundle(target, r, dry_run=dry)
            text_of = " ".join(e.value.problems)
            assert bundle_head in text_of and "older_head_5154" in text_of, (dry, e.value.problems)  # both heads are named
        await _nothing_written(target)
        # and the same database at the bundle's head takes it
        await _ddl(target, f"UPDATE alembic_version SET version_num = '{bundle_head}'")
        with BundleReader(bundle) as r:
            report = await import_bundle(target, r)
        assert report.inserted_total > 0


async def test_02_a_database_ahead_of_the_bundle_refuses_it_too_not_only_one_behind(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "UPDATE alembic_version SET version_num = 'zzzz_newer_head_5154'")
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "zzzz_newer_head_5154" in " ".join(e.value.problems), e.value.problems
        await _nothing_written(target)


async def test_03_a_database_with_two_recorded_heads_is_not_the_bundles_head_even_when_one_of_them_is(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "INSERT INTO alembic_version (version_num) VALUES ('second_head_5154')")
        assert len(await _heads_of(target)) == 2
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "second_head_5154" in " ".join(e.value.problems), e.value.problems
        await _nothing_written(target)


async def test_04_a_bundle_that_does_not_say_its_head_is_refused(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        for value in (None, "", 5):
            with BundleReader(bundle) as r:
                r.manifest["schema_head"] = value  # the manifest as read; the rows and files are untouched
                with pytest.raises(ImportRefused) as e:
                    await import_bundle(target, r)
            assert "does not say which migration head" in " ".join(e.value.problems), (value, e.value.problems)
        await _nothing_written(target)


async def test_05_a_database_with_no_migration_record_is_refused_and_says_so(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server(isolated=True) as target:  # only the private schema on the search path: dropping its record leaves nothing to fall back to
        await _ddl(target, "DROP TABLE alembic_version")
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "no migration record" in " ".join(e.value.problems), e.value.problems
        await _nothing_written(target)


async def test_06_the_head_is_checked_before_a_file_is_put_so_a_refusal_leaves_the_storage_as_it_was(tmp_path):
    """the head check comes first: a bundle with files at another head never reaches the step that puts them"""
    from app.services.org_transfer import importer
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "UPDATE alembic_version SET version_num = 'older_head_5154'")
        touched: list[str] = []
        real_plan = importer.plan_files

        async def spy(*a, **k):
            touched.append("plan")
            return await real_plan(*a, **k)

        importer.plan_files = spy
        try:
            with BundleReader(bundle) as r, pytest.raises(ImportRefused):
                await import_bundle(target, r)
        finally:
            importer.plan_files = real_plan
        assert touched == [], "the files were planned (and would be put) before the head was checked"


async def test_07_a_head_mismatch_is_told_before_the_bundles_rows_are_read_so_a_damaged_bundle_at_another_head_says_the_head(tmp_path):
    """the order the codex review asked for: the head comes before the integrity scan of every table's bytes"""
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    _, bundle = await _export_seeded(tmp_path)
    async with _empty_server() as target:
        await _ddl(target, "UPDATE alembic_version SET version_num = 'older_head_5154'")
        with BundleReader(bundle) as r:
            def boom():
                raise AssertionError("the bundle's rows were read before the head was checked")

            r.verify_integrity = boom
            with pytest.raises(ImportRefused) as e:
                await import_bundle(target, r)
        assert "older_head_5154" in " ".join(e.value.problems), e.value.problems


async def test_08_a_database_that_records_no_head_cannot_export_and_the_command_says_so_instead_of_writing_a_bundle_nobody_can_take(tmp_path):
    from app.services.org_transfer.commands import export_command
    from app.services.org_transfer.exporter import NoMigrationRecordError, export_org
    from tests.test_5154_org_export_realdb import _seed_org

    out = tmp_path / "nohead.zip"
    for isolated, statement in ((False, "DELETE FROM alembic_version"), (True, "DROP TABLE alembic_version")):  # an empty record · no record at all
        async with _empty_server(isolated=isolated) as target:
            async with target.begin() as conn:
                ids = await _seed_org(conn, f"nohead{int(isolated)}")  # a real organization on THIS server, so the command's own sequence (look the organization up, then export) is the one measured
            await _ddl(target, statement)
            with pytest.raises(NoMigrationRecordError):
                await export_org(target, ids["org"], out, exported_at=NOW)
            assert not out.exists()
            res = await export_command(target, org=str(ids["org"]), out=out)
            assert not res.ok and "no migration head" in res.summary and res.exit_code == 2, (res.ok, res.summary, res.exit_code)
            assert not out.exists()
