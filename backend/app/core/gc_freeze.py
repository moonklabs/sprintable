"""Keep the startup heap out of every full garbage collection.

A started process holds hundreds of thousands of long-lived objects (modules, the SQLAlchemy mappers, the pydantic schemas). CPython's
oldest-generation collection walks all of them every time it runs, and while it runs the event loop answers nothing: on the load test's
laptop server one such collection took 90-137 ms, and under load they came often enough that even the health route waited 240 ms at p95
(docs/scale-test-100-people-2000-agents-log.md). Freezing what exists once startup is done moves it to the permanent generation, so a
collection walks only what was made after. Frozen objects are still freed by reference counting; only a cycle among them would stay.
"""

from __future__ import annotations

import gc
import os


def freeze_startup_heap() -> int:
    """Collect once, then freeze everything still alive. Returns how many objects were frozen (0 under pytest, where many apps start
    and stop in one process and freezing each would keep their cycles forever)."""
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return 0
    from sqlalchemy.orm import configure_mappers

    configure_mappers()  # what the first query would do anyway — done now so the mappers' objects are frozen too
    gc.collect()
    gc.freeze()
    return gc.get_freeze_count()
