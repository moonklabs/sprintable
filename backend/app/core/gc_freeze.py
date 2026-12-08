"""Keep garbage collection from stopping the event loop.

A started process holds hundreds of thousands of long-lived objects (modules, the SQLAlchemy mappers, the pydantic schemas). CPython's
oldest-generation collection walks all of them every time it runs, and while it runs the event loop answers nothing: on the load test's
laptop server one such collection took 90-137 ms, and under load they came often enough that even the health route waited 240 ms at p95
(docs/scale-test-100-people-2000-agents-log.md).

Two steps, each measured on its own:
- freeze what exists once startup is done: it moves to the permanent generation, so a collection walks only what was made after.
  Frozen objects are still freed by reference counting; only a cycle among them would stay.
- collect less often: the default young-generation threshold (700 allocations) ran an oldest-generation collection about 1.4 times a
  second under load, 10-40 ms each (60-120 thousand objects made after startup). 10,000 runs every generation about 14 times less often
  (24 oldest-generation collections in a run instead of about 600); a young collection then takes about 1.4 ms, and the cycles it frees
  wait a little longer — the process's memory stayed the same (280-293 MB).
"""

from __future__ import annotations

import gc
import os

GEN0_THRESHOLD = 10_000


def freeze_startup_heap() -> int:
    """Collect once, freeze everything still alive, and collect less often from here on. Returns how many objects were frozen (0 under
    pytest, where many apps start and stop in one process and freezing each would keep their cycles forever)."""
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return 0
    from sqlalchemy.orm import configure_mappers

    configure_mappers()  # what the first query would do anyway — done now so the mappers' objects are frozen too
    gc.collect()
    gc.freeze()
    _, gen1, gen2 = gc.get_threshold()
    gc.set_threshold(GEN0_THRESHOLD, gen1, gen2)
    return gc.get_freeze_count()
