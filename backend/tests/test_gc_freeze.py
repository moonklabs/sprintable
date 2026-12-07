"""A server process freezes its startup heap and collects less often; pytest leaves the collector alone (app/core/gc_freeze.py)."""

import gc

from app.core.gc_freeze import GEN0_THRESHOLD, freeze_startup_heap


def test_a_server_process_freezes_what_startup_made_and_collects_less_often(monkeypatch):
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    threshold = gc.get_threshold()
    try:
        frozen = freeze_startup_heap()
        assert frozen > 0
        assert gc.get_freeze_count() == frozen
        assert gc.get_threshold() == (GEN0_THRESHOLD, threshold[1], threshold[2])
    finally:
        gc.unfreeze()
        gc.set_threshold(*threshold)


def test_pytest_starts_many_apps_in_one_process_and_leaves_the_collector_alone():
    before = (gc.get_freeze_count(), gc.get_threshold())
    assert freeze_startup_heap() == 0
    assert (gc.get_freeze_count(), gc.get_threshold()) == before
