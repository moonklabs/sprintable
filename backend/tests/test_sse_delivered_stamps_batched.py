"""perf (20 agents + 100 people): the «delivered» stamps of live SSE frames are written together — one UPDATE per half second for the process, every frame's event in it.

Red when: a frame's event is never stamped (it would be backfilled again on every reconnect for the recent-delivered window and beyond) · the stamps go back to one session + commit per frame
· a failed write raises into the stream (the frame was already sent; the event only stays «pending»).
"""
from __future__ import annotations

import asyncio
import uuid

import pytest

from app.routers import events as ev


class _FakeSession:
    writes: list[set[uuid.UUID]] = []
    fail = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def execute(self, stmt):
        if _FakeSession.fail:
            raise RuntimeError("database went away")
        ids = next(v for v in stmt.compile().params.values() if isinstance(v, (list, set, tuple)))
        _FakeSession.writes.append(set(ids))

    async def commit(self):
        pass


@pytest.fixture
def fake_db(monkeypatch):
    import app.core.database as database

    _FakeSession.writes, _FakeSession.fail = [], False
    monkeypatch.setattr(database, "async_session_factory", lambda: _FakeSession())
    monkeypatch.setattr(ev, "_DELIVERED_STAMP_EVERY_SEC", 0.05)
    return _FakeSession


@pytest.mark.anyio
async def test_the_frames_of_one_moment_are_stamped_by_one_write(fake_db):
    stamps = ev._DeliveredStamps()
    ids = [uuid.uuid4() for _ in range(30)]   # one message's fan-out to a busy room
    for i in ids:
        stamps.add(i)
    await asyncio.sleep(0.15)
    assert fake_db.writes == [set(ids)], "every frame's event, in ONE write"

    later = uuid.uuid4()
    stamps.add(later)
    await asyncio.sleep(0.15)
    assert fake_db.writes[1:] == [{later}], "a frame after the write is stamped by the next one"


@pytest.mark.anyio
async def test_a_failed_write_does_not_reach_the_stream(fake_db):
    fake_db.fail = True
    stamps = ev._DeliveredStamps()
    stamps.add(uuid.uuid4())   # never raises: the frame is already out
    await asyncio.sleep(0.15)
    fake_db.fail = False
    again = uuid.uuid4()
    stamps.add(again)
    await asyncio.sleep(0.15)
    assert fake_db.writes == [{again}], "the stamps go on after a failed write"


@pytest.fixture
def anyio_backend():
    return "asyncio"
