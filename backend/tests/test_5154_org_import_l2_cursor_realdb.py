"""story 5154 — an import puts the activity worker's position past the activities it brought, or refuses when it cannot do that without waking people for old news.

The worker (`l2_trigger_worker`) reads every activity beyond its saved position, with no age limit, and wakes whoever a story or doc is assigned to for each status change it finds. An
organization's activities come in with their own numbers (the bundle's order is kept), so on a server whose position is behind them the worker would read the whole imported past as new.
Three servers, three answers: an EMPTY server (nothing of its own to look at) — the position is put past the imported activities; a server whose worker is already past them — left alone; a
server whose worker still has activity of its own to look at — the import is REFUSED before a row is written (taken in, the worker would be handed that and the bundle's past together).
A server that never ran the worker keeps its «start» position (turning the worker on reads everything there, imported or not — as before the import) and says so."""
from __future__ import annotations

import os
import uuid

import pytest
from sqlalchemy import text

from tests.org_transfer_empty_server import empty_server as _empty_server
from tests.test_5154_org_export_realdb import NOW
from tests.test_5154_org_import_realdb import _count, _ddl, _export_seeded

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")
pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)")]

WORKER = "l2_trigger"


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _number() -> int:
    return 2_000_000 + uuid.uuid4().int % 1_000_000_000  # above anything an earlier run of the shared test database wrote


async def _bundle_with_activity(tmp_path, number: int):
    from app.core.database import Base

    async def mutate(conn, ids):
        await conn.execute(Base.metadata.tables["activity_events"].insert().values(
            activity_id=uuid.uuid4(), org_id=ids["org"], project_id=ids["project"], verb="status_changed", object_type="story", object_id=ids["story"], occurred_at=NOW,
            dedup_key=f"l2-{number}", activity_seq=number))

    return await _export_seeded(tmp_path, mutate=mutate)


async def _state_table(target) -> None:
    """the worker's table is made by a migration, not by a model: the empty server gets its own copy (so that the shared schema's one is never written)"""
    await _ddl(target, "CREATE TABLE l2_trigger_state (LIKE public.l2_trigger_state INCLUDING ALL)")


async def _position(target) -> int | None:
    async with target.connect() as c:
        return (await c.execute(text("SELECT last_activity_seq FROM l2_trigger_state WHERE worker_name = :w AND org_id IS NULL"), {"w": WORKER})).scalar_one_or_none()


async def _native_activity(target, seq: int) -> None:
    await _ddl(target, f"INSERT INTO activity_events (activity_id, org_id, project_id, verb, occurred_at, dedup_key, activity_seq) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', now(), 'native-{seq}', {seq})")


async def test_01_an_empty_server_gets_the_workers_position_past_the_imported_activities_so_turning_the_worker_on_reads_none_of_them(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        with BundleReader(bundle) as r:
            dry = await import_bundle(target, r, dry_run=True)
        assert dry.l2_cursor is None and await _position(target) is None  # a dry run writes nothing
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.tables["activity_events"].inserted == 1
        assert rep.l2_cursor == {"action": "created", "from": None, "to": number}
        assert await _position(target) == number
        async with target.connect() as c:
            beyond = (await c.execute(text("SELECT count(*) FROM activity_events WHERE activity_seq > :p"), {"p": number})).scalar_one()
        assert beyond == 0  # the worker, turned on now, polls «beyond the position»: nothing


async def test_02_a_worker_already_past_the_imported_activities_is_left_where_it_is(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        ahead = number + 500  # beyond the imported activity AND beyond the newest activity the server has: the position must not come back down to either
        await _native_activity(target, 100)
        await _ddl(target, f"INSERT INTO l2_trigger_state (worker_name, org_id, last_activity_seq) VALUES ('{WORKER}', NULL, {ahead})")
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.l2_cursor == {"action": "unchanged", "from": ahead, "to": ahead}
        assert await _position(target) == ahead


async def test_03_a_worker_with_activity_of_its_own_still_to_look_at_refuses_the_import_and_nothing_is_written(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        await _native_activity(target, 100)
        await _native_activity(target, 101)
        await _ddl(target, f"INSERT INTO l2_trigger_state (worker_name, org_id, last_activity_seq) VALUES ('{WORKER}', NULL, 99)")
        for dry in (False, True):
            with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
                await import_bundle(target, r, dry_run=dry)
            assert "activity worker" in e.value.summary and "2 activit" in e.value.problems[0] and "99" in e.value.problems[0], e.value.problems
        assert await _count(target, "organizations") == 0 and await _count(target, "conversation_messages") == 0
        assert await _count(target, "activity_events") == 2  # only the server's own two
        assert await _position(target) == 99


async def test_04_a_worker_that_caught_up_takes_the_import_and_its_position_moves_past_the_imported_activities(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        await _native_activity(target, 100)
        await _ddl(target, f"INSERT INTO l2_trigger_state (worker_name, org_id, last_activity_seq) VALUES ('{WORKER}', NULL, 100)")  # caught up: nothing beyond 100
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.l2_cursor == {"action": "moved", "from": 100, "to": number}
        assert await _position(target) == number


async def test_05_a_server_that_never_ran_the_worker_and_has_activity_of_its_own_keeps_the_start_position_and_says_so(tmp_path):
    from app.services.org_transfer.commands import import_command

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        await _native_activity(target, 100)
        result = await import_command(target, bundle=bundle)
        assert result.ok, result.summary
        assert await _position(target) is None  # no row made: nothing was decided for a worker that has never looked
        assert any("never run here" in n and "reads ALL of the activity" in n for n in result.notes), result.notes


async def test_06_a_bundle_without_activity_and_a_server_without_the_workers_table_touch_nothing(tmp_path):
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    _, bundle = await _export_seeded(tmp_path, label="quiet")  # the seeded organization carries no activity row (an earlier test of this run may have left some in the shared source: see below)
    async with _empty_server() as target:
        await _state_table(target)
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert rep.l2_cursor is None and await _position(target) is None
    number = _number()
    _, with_activity = await _bundle_with_activity(tmp_path, number)
    async with _empty_server(isolated=True) as target:  # no l2_trigger_state here at all
        with BundleReader(with_activity) as r:
            rep = await import_bundle(target, r)
        assert rep.l2_cursor is None and rep.tables["activity_events"].inserted == 1


async def test_07_the_workers_own_write_never_takes_its_position_backwards(tmp_path):
    """the import raises the position while the worker may still be finishing a batch: its write of an older number must not undo it"""
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.services.l2_trigger_worker import L2TriggerWorker

    async with _empty_server() as target:
        await _state_table(target)
        await _ddl(target, f"INSERT INTO l2_trigger_state (worker_name, org_id, last_activity_seq) VALUES ('{WORKER}', NULL, 500)")
        worker = L2TriggerWorker(use_advisory_lock=False)
        async with AsyncSession(target) as db:
            await worker._write_cursor(db, 300)
        assert await _position(target) == 500
        async with AsyncSession(target) as db:
            await worker._write_cursor(db, 700)
        assert await _position(target) == 700


async def test_08_an_activity_the_server_wrote_while_the_bundle_was_being_taken_in_refuses_the_import_for_it_would_be_skipped_for_good(tmp_path, monkeypatch):
    """the position is one number: put past the bundle's activities it would also pass an activity of the server's own that arrived (and committed) after the first look — the whole import is
    refused instead, and nothing of it stays"""
    from app.services.org_transfer import importer
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        await _ddl(target, f"INSERT INTO l2_trigger_state (worker_name, org_id, last_activity_seq) VALUES ('{WORKER}', NULL, 100)")
        real = importer.advance_sequences

        async def after_a_native_one(conn, names):
            await _native_activity(target, 150)  # another connection writes and commits after the import's first look and before its sequences are moved
            return await real(conn, names)

        monkeypatch.setattr(importer, "advance_sequences", after_a_native_one)
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "arrived while the bundle was being taken in" in e.value.problems[0] and "1 activit" in e.value.problems[0], e.value.problems
        assert await _count(target, "organizations") == 0 and await _count(target, "activity_events") == 1  # only the server's own
        assert await _position(target) == 100


async def test_09_from_the_moment_the_sequences_are_moved_no_activity_can_arrive_until_the_import_ends(tmp_path, monkeypatch):
    """the check in `settle_l2_position` is only as good as the lock it runs under: `advance_sequences` holds `activity_events` exclusively until the commit, so a writer waits"""
    from sqlalchemy import text as sql

    from app.services.org_transfer import importer
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        real = importer.settle_l2_position
        seen: dict = {}

        async def settle_and_look(conn, before, brought):
            async with target.connect() as other:  # a second connection asks for the table in the mode a writer needs
                await other.execute(sql("SET lock_timeout = '300ms'"))
                try:
                    await other.execute(sql("LOCK TABLE activity_events IN ROW EXCLUSIVE MODE"))
                    seen["writer_waited"] = False
                except Exception:  # noqa: BLE001 — a lock timeout is the answer wanted
                    seen["writer_waited"] = True
                finally:
                    await other.rollback()
            return await real(conn, before, brought)

        monkeypatch.setattr(importer, "settle_l2_position", settle_and_look)
        with BundleReader(bundle) as r:
            rep = await import_bundle(target, r)
        assert seen == {"writer_waited": True}
        assert rep.l2_cursor == {"action": "created", "from": None, "to": number}


async def test_10_a_native_activity_with_the_same_number_as_an_imported_one_is_still_the_servers_own(tmp_path, monkeypatch):
    """activity_seq is an identity column, not a unique one: the bundle's rows are told from the server's own by id, so a native activity that carries the number of an imported one still refuses the import"""
    from app.services.org_transfer import importer
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import ImportRefused, import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        await _ddl(target, f"INSERT INTO l2_trigger_state (worker_name, org_id, last_activity_seq) VALUES ('{WORKER}', NULL, 100)")
        real = importer.advance_sequences

        async def after_a_native_one(conn, names):
            await _native_activity(target, number)  # the very number the bundle's activity carries
            return await real(conn, names)

        monkeypatch.setattr(importer, "advance_sequences", after_a_native_one)
        with BundleReader(bundle) as r, pytest.raises(ImportRefused) as e:
            await import_bundle(target, r)
        assert "1 activit" in e.value.problems[0], e.value.problems
        assert await _count(target, "organizations") == 0 and await _count(target, "activity_events") == 1
        assert await _position(target) == 100


async def test_11_an_import_that_commits_between_the_workers_two_reads_is_not_handed_to_the_evaluation_as_new(tmp_path, monkeypatch):
    """the worker reads its position (one statement) and then the activities beyond it (another): a READ COMMITTED session sees the import's commit in the second one but not in the first, so the
    imported past would be read as «beyond the old position» and evaluated (people woken for old news). Whatever is read in that window is thrown away; the next round reads the new position."""
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.services.l2_trigger_worker import L2TriggerWorker
    from app.services.org_transfer.bundle import BundleReader
    from app.services.org_transfer.importer import import_bundle

    number = _number()
    _, bundle = await _bundle_with_activity(tmp_path, number)
    async with _empty_server() as target:
        await _state_table(target)
        await _native_activity(target, 100)
        await _ddl(target, f"INSERT INTO l2_trigger_state (worker_name, org_id, last_activity_seq) VALUES ('{WORKER}', NULL, 100)")  # caught up: the import is taken
        worker = L2TriggerWorker(use_advisory_lock=False)
        handed: list[int] = []

        async def evaluate(db, signals):
            handed.extend(s.activity_seq for s in signals)
            return []

        monkeypatch.setattr(worker, "_evaluate_signals", evaluate)
        real_read = worker._read_cursor
        reads: list[int] = []

        async def read_then_the_import_commits(db):
            value = await real_read(db)
            reads.append(value)
            if len(reads) == 1:  # only after the FIRST read: the position the worker holds is the old one
                with BundleReader(bundle) as r:
                    await import_bundle(target, r)
            return value

        monkeypatch.setattr(worker, "_read_cursor", read_then_the_import_commits)
        async with AsyncSession(target, expire_on_commit=False) as db:
            await worker._poll_once(db)
        assert reads[0] == 100 and await _position(target) == number  # the worker did hold the old position, and the import did move it
        assert handed == [], f"the imported past was handed to the evaluation as new: {handed}"
        async with AsyncSession(target, expire_on_commit=False) as db:
            assert await worker._poll_once(db) == []  # the next round reads the new position: nothing beyond it
        assert handed == [] and await _position(target) == number

