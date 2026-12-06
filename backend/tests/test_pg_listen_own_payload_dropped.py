"""perf (20 agents + 100 people): a process gets back through LISTEN every NOTIFY it sent — it drops its own at once (no task, no JSON read) and still delivers another process's.

Red when: the process's own notification is dispatched (a task and a parse per push it made — hundreds a second in a busy room) · another process's notification is no longer delivered.
"""
from __future__ import annotations

import pytest

from app.services import pg_pubsub


@pytest.fixture
def scheduled(monkeypatch):
    got: list[str] = []

    def fake_fire_and_forget(coro):
        got.append(coro.cr_frame.f_locals["payload_str"])
        coro.close()

    monkeypatch.setattr(pg_pubsub, "fire_and_forget", fake_fire_and_forget)
    return got


def test_its_own_notification_is_dropped_before_anything_is_scheduled(scheduled):
    own = pg_pubsub._envelope_str("agent", "member-1", "conversation.message_created", {"content": "hi"})
    pg_pubsub._on_notification(None, 1, "ch", own)
    assert scheduled == []


def test_another_process_notification_is_still_delivered(scheduled):
    mine = pg_pubsub.INSTANCE_ID
    pg_pubsub.INSTANCE_ID = "another-process"
    try:
        theirs = pg_pubsub._envelope_str("agent", "member-1", "conversation.message_created", {"content": "hi"})
    finally:
        pg_pubsub.INSTANCE_ID = mine
    pg_pubsub._on_notification(None, 1, "ch", theirs)
    assert scheduled == [theirs]
