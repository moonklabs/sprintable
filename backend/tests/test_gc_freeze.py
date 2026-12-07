"""The startup heap is frozen out of full collections in a server process, and left alone under pytest (app/core/gc_freeze.py)."""

import gc

from app.core.gc_freeze import freeze_startup_heap


def test_a_server_process_freezes_what_startup_made(monkeypatch):
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    try:
        frozen = freeze_startup_heap()
        assert frozen > 0
        assert gc.get_freeze_count() == frozen
    finally:
        gc.unfreeze()


def test_pytest_starts_many_apps_in_one_process_and_freezes_none():
    before = gc.get_freeze_count()
    assert freeze_startup_heap() == 0
    assert gc.get_freeze_count() == before
