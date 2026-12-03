"""story 5120 (AC2 round trips) — what a status change sends to the database no longer grows with the size of the organisation, and `db_timing` counts the trips `sql_n` left out.

Measured on one status PATCH (a real app, a real API key; 6 members → 24 members): 166 → 226 statements before the response (13 of the 17 `SET LOCAL statement_timeout` were sent
again at every SAVEPOINT; 3 organisation broadcasts opened one session — a statement, BEGIN, COMMIT — per member), 213 → 393 round trips counting BEGIN / COMMIT / ROLLBACK.

1. `SET LOCAL statement_timeout` is sent at the beginning of each OUTER transaction only: a savepoint inside it adds none (the outer one covers it; rolling the savepoint back does not
   undo it), a new transaction after a commit still gets one, and `lift_statement_timeout` still ends it for the rest of the session.
2. A broadcast to N members = ONE statement and ONE transaction on the database — and N separate notifications arrive on a REAL LISTEN connection, each with its own target id
   (one channel; Postgres folds only identical channel + payload inside a transaction, and every payload here differs).
3. `tx_n` of the `db_timing` line counts begin + commit + rollback of the request (the trips that are not statements).
"""
from __future__ import annotations

import asyncio
import json
import types
import uuid

import pytest

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]


def _request(path: str):
    return types.SimpleNamespace(url=types.SimpleNamespace(path=path))


class _Sent:
    """every statement the engine sends while it is attached"""

    def __init__(self) -> None:
        from app.core import database

        self.engine = database.engine.sync_engine
        self.sql: list[str] = []
        self.events: list[str] = []

    def _stmt(self, conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
        self.sql.append(" ".join(statement.split()))

    def __enter__(self):
        from sqlalchemy import event

        event.listen(self.engine, "before_cursor_execute", self._stmt)
        return self

    def __exit__(self, *exc):
        from sqlalchemy import event

        event.remove(self.engine, "before_cursor_execute", self._stmt)

    def set_locals(self) -> int:
        return sum(1 for q in self.sql if q.upper().startswith("SET LOCAL STATEMENT_TIMEOUT"))


async def _agen_session(agen):
    return await agen.__anext__()


async def _close(agen):
    try:
        await agen.__anext__()
    except StopAsyncIteration:
        pass


# ── 1 · SET LOCAL only on the outer transaction ────────────────────────────────────────────────────

async def test_a_savepoint_adds_no_set_local_and_a_new_transaction_still_gets_one(monkeypatch):
    from sqlalchemy import text

    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    with _Sent() as sent:
        agen = database.get_db(request=_request("/api/v2/stories"))
        session = await _agen_session(agen)
        try:
            await session.execute(text("SELECT 1"))
            for _ in range(5):
                async with session.begin_nested():
                    await session.execute(text("SELECT 2"))
            assert sent.set_locals() == 1, "five savepoints inside one transaction: still ONE send"
            await session.commit()
            await session.execute(text("SELECT 3"))
            assert sent.set_locals() == 2, "the transaction after a commit gets its own"
            assert (await session.execute(text("SHOW statement_timeout"))).scalar_one() == "30s"
        finally:
            await _close(agen)


async def test_a_savepoint_opened_first_still_leaves_the_outer_transaction_with_the_limit(monkeypatch):
    """the savepoint is the FIRST thing the session does (the outer transaction begins because of it): the limit must still be on, once"""
    from sqlalchemy import text

    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    with _Sent() as sent:
        agen = database.get_db(request=_request("/api/v2/stories"))
        session = await _agen_session(agen)
        try:
            async with session.begin_nested():
                assert (await session.execute(text("SHOW statement_timeout"))).scalar_one() == "30s"
            assert sent.set_locals() == 1, sent.sql
        finally:
            await _close(agen)


async def test_a_rolled_back_savepoint_does_not_take_the_limit_with_it(monkeypatch):
    from sqlalchemy import text

    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    agen = database.get_db(request=_request("/api/v2/stories"))
    session = await _agen_session(agen)
    try:
        await session.execute(text("SELECT 1"))
        try:
            async with session.begin_nested():
                await session.execute(text("SELECT 2"))
                raise RuntimeError("the guarded read failed")
        except RuntimeError:
            pass
        assert (await session.execute(text("SHOW statement_timeout"))).scalar_one() == "30s", "the outer transaction's limit survives a savepoint rollback"
    finally:
        await _close(agen)


async def test_lift_still_ends_the_limit_for_the_transaction_and_the_ones_after_it(monkeypatch):
    from sqlalchemy import text

    from app.core import database
    from app.core.config import settings

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    agen = database.get_db(request=_request("/api/v2/stories"))
    session = await _agen_session(agen)
    try:
        await database.lift_statement_timeout(session)
        async with session.begin_nested():
            assert (await session.execute(text("SHOW statement_timeout"))).scalar_one() == "0"
        await session.commit()
        assert (await session.execute(text("SHOW statement_timeout"))).scalar_one() == "0", "the next transaction begins with the database's own default"
    finally:
        await _close(agen)


# ── 2 · one broadcast = one statement · N notifications ──────────────────────────────────────────────

async def _listen(received: list[dict]):
    """a real LISTEN connection on the channel pg_pubsub publishes to"""
    import asyncpg

    from app.services import pg_pubsub

    dsn = _REAL_DB_URL.replace("postgresql+psycopg2://", "postgresql://").replace("postgresql+asyncpg://", "postgresql://")
    conn = await asyncpg.connect(dsn)

    def _on(_c, _pid, _channel, payload):  # noqa: ANN001
        received.append(json.loads(payload))

    await conn.add_listener(pg_pubsub._CHANNEL, _on)
    return conn


async def _until(cond, seconds: float = 10.0):
    for _ in range(int(seconds * 50)):
        if cond():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("did not arrive in time")


async def test_a_broadcast_to_many_members_is_one_statement_and_arrives_as_that_many_notifications():
    from app.services import pg_pubsub

    members = [str(uuid.uuid4()) for _ in range(12)]
    got: list[dict] = []
    conn = await _listen(got)
    try:
        with _Sent() as sent:
            await pg_pubsub.pg_notify_many([("agent", m, "presence", {"x": 1}) for m in members])
        notifies = [q for q in sent.sql if "pg_notify" in q]
        assert len(notifies) == 1, f"ONE statement for 12 members: {sent.sql}"
        await _until(lambda: len(got) >= 12)
    finally:
        await conn.close()
    assert sorted(p["target_id"] for p in got) == sorted(members), "each member's own notification arrived — none folded into another"
    assert all(p["event_type"] == "presence" and p["target"] == "agent" for p in got)


async def test_identical_events_to_different_members_are_not_folded_and_the_order_is_kept():
    from app.services import pg_pubsub

    members = [str(uuid.uuid4()) for _ in range(6)]
    got: list[dict] = []
    conn = await _listen(got)
    try:
        await pg_pubsub.pg_notify_many([("agent", m, "attention.changed", {}) for m in members])
        await _until(lambda: len(got) >= 6)
    finally:
        await conn.close()
    assert [p["target_id"] for p in got] == members, "same payload body, six targets: six notifications, in the order given"


async def test_a_payload_over_the_limit_is_cut_on_its_own_and_the_others_are_whole():
    from app.services import pg_pubsub

    big, small = str(uuid.uuid4()), str(uuid.uuid4())
    got: list[dict] = []
    conn = await _listen(got)
    try:
        await pg_pubsub.pg_notify_many([
            ("agent", big, "msg", {"content": "x" * (pg_pubsub._MAX_PAYLOAD_BYTES + 100), "id": "a"}),
            ("agent", small, "msg", {"content": "short", "id": "b"}),
        ])
        await _until(lambda: len(got) >= 2)
    finally:
        await conn.close()
    by = {p["target_id"]: p for p in got}
    assert "content" not in by[big]["data"] and by[big]["data"]["id"] == "a", "over the limit: the content is dropped, the id stays"
    assert by[small]["data"]["content"] == "short", "the small one keeps its content"


async def test_the_broker_batch_carries_a_broker_event_id_per_member(monkeypatch):
    from app.core.config import settings
    from app.services.event_broker import event_broker

    monkeypatch.setattr(settings, "event_broker_redis_dual_publish_enabled", False)
    monkeypatch.setattr(settings, "event_broker_outbox_enabled", False)
    members = [str(uuid.uuid4()) for _ in range(4)]
    got: list[dict] = []
    conn = await _listen(got)
    try:
        await event_broker.publish_many([("agent", m, "presence", {"k": 1}) for m in members])
        await _until(lambda: len(got) >= 4)
    finally:
        await conn.close()
    ids = {p["data"]["_broker_event_id"] for p in got}
    assert len(ids) == 4, "each member's event has its own correlation id"


async def test_the_events_broadcast_helper_sends_one_notify_statement_for_all_members(monkeypatch):
    """`push_to_org_members(member_ids=…)` — the real helper: N members → one statement"""
    from app.core.config import settings
    from app.routers import events as events_router

    monkeypatch.setattr(settings, "event_broker_redis_dual_publish_enabled", False)
    monkeypatch.setattr(settings, "event_broker_outbox_enabled", False)
    members = {str(uuid.uuid4()) for _ in range(9)}
    got: list[dict] = []
    conn = await _listen(got)
    try:
        with _Sent() as sent:
            await events_router.push_to_org_members(str(uuid.uuid4()), "presence", {}, member_ids=members)
            await _until(lambda: len(got) >= 9)
            await asyncio.sleep(0.2)
        assert len([q for q in sent.sql if "pg_notify" in q]) == 1, sent.sql
    finally:
        await conn.close()
    assert {p["target_id"] for p in got} == members


async def test_one_failure_is_one_warning_for_the_whole_batch(monkeypatch, caplog):
    import logging

    from app.services import pg_pubsub

    class _Boom:
        def __call__(self):
            raise OSError("pool gone")

    monkeypatch.setattr("app.core.database.async_session_factory", _Boom())
    with caplog.at_level(logging.WARNING):
        await pg_pubsub.pg_notify_many([("agent", str(uuid.uuid4()), "presence", {}) for _ in range(5)])
    warnings = [r.getMessage() for r in caplog.records if "pg_notify failed" in r.getMessage()]
    assert len(warnings) == 1 and "count=5" in warnings[0] and "event_type=presence" in warnings[0], warnings


# ── 3 · tx_n ───────────────────────────────────────────────────────────────────────────────────────────

async def test_tx_n_counts_begin_commit_and_rollback_that_sql_n_does_not():
    from sqlalchemy import text

    from app.core import database, request_db_timing

    request_db_timing.instrument_engine(database.engine.sync_engine)
    stats, token = request_db_timing.begin()
    try:
        async with database.async_session_factory() as s:
            await s.execute(text("SELECT 1"))
            await s.commit()  # begin + commit
            await s.execute(text("SELECT 2"))
            await s.rollback()  # begin + rollback
        assert stats.sql_n == 2
        assert stats.tx_n == 4, (stats.sql_n, stats.tx_n)
    finally:
        request_db_timing.end(token)


async def test_tx_n_is_on_the_log_line_and_stays_out_of_a_closed_request(caplog):
    import logging

    from app.core import request_db_timing

    seen: list[str] = []

    class _H(logging.Handler):
        def emit(self, record):  # noqa: ANN001
            seen.append(record.getMessage())

    h = _H()
    logging.getLogger("app.db_timing").addHandler(h)
    logging.getLogger("app.db_timing").setLevel(logging.INFO)
    try:
        from app.core.config import settings

        settings.db_timing_log_enabled = True
        mw = request_db_timing.RequestDbTimingMiddleware

        async def app(scope, receive, send):  # noqa: ANN001
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b""})

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(_m):  # noqa: ANN001
            return None

        await mw(app)({"type": "http", "method": "GET", "path": "/x", "headers": []}, receive, send)
    finally:
        settings.db_timing_log_enabled = False
        logging.getLogger("app.db_timing").removeHandler(h)
    assert seen and " tx_n=0 " in seen[0] and " sql_n=0 " in seen[0], seen


# ── 4 · `push_batch`: a loop of `_push_to_agent` is one statement ─────────────────────────────────────

async def test_a_push_batch_of_a_loop_is_one_statement_n_notifications_and_still_fills_the_local_queues(monkeypatch):
    from app.core.config import settings
    from app.routers import events as ev

    monkeypatch.setattr(settings, "event_broker_redis_dual_publish_enabled", False)
    monkeypatch.setattr(settings, "event_broker_outbox_enabled", False)
    members = [str(uuid.uuid4()) for _ in range(10)]
    queues = {m: asyncio.Queue() for m in members}
    for m, q in queues.items():
        ev._agent_connections[m] = {q}
    got: list[dict] = []
    conn = await _listen(got)
    try:
        with _Sent() as sent:
            with ev.push_batch():
                for m in members:
                    ev._push_to_agent(m, {"event_type": "story.status_changed", "story_id": "s"})
                assert all(q.qsize() == 1 for q in queues.values()), "the local queues are filled at once, not at the end"
                assert not [q for q in sent.sql if "pg_notify" in q], "nothing is sent until the broadcast ends"
            await _until(lambda: len(got) >= 10)
            await asyncio.sleep(0.2)
        assert len([q for q in sent.sql if "pg_notify" in q]) == 1, sent.sql
    finally:
        for m in members:
            ev._agent_connections.pop(m, None)
        await conn.close()
    assert sorted(p["target_id"] for p in got) == sorted(members)


async def test_without_a_batch_each_push_still_goes_out_by_itself(monkeypatch):
    from app.core.config import settings
    from app.routers import events as ev

    monkeypatch.setattr(settings, "event_broker_redis_dual_publish_enabled", False)
    monkeypatch.setattr(settings, "event_broker_outbox_enabled", False)
    members = [str(uuid.uuid4()) for _ in range(3)]
    got: list[dict] = []
    conn = await _listen(got)
    try:
        with _Sent() as sent:
            for m in members:
                ev._push_to_agent(m, {"event_type": "x"})
            await _until(lambda: len(got) >= 3)
            await asyncio.sleep(0.2)
        assert len([q for q in sent.sql if "pg_notify" in q]) == 3, "a single push outside a batch is unchanged"
    finally:
        await conn.close()


async def test_a_nested_batch_joins_the_outer_one_and_a_raise_still_sends_what_was_collected(monkeypatch):
    from app.core.config import settings
    from app.routers import events as ev

    monkeypatch.setattr(settings, "event_broker_redis_dual_publish_enabled", False)
    monkeypatch.setattr(settings, "event_broker_outbox_enabled", False)
    members = [str(uuid.uuid4()) for _ in range(4)]
    got: list[dict] = []
    conn = await _listen(got)
    try:
        with _Sent() as sent:
            with pytest.raises(RuntimeError):
                with ev.push_batch():
                    ev._push_to_agent(members[0], {"event_type": "x"})
                    with ev.push_batch():
                        ev._push_to_agent(members[1], {"event_type": "x"})
                        ev._push_to_agent(members[2], {"event_type": "x"})
                    ev._push_to_agent(members[3], {"event_type": "x"})
                    raise RuntimeError("the block failed after four pushes")
            await _until(lambda: len(got) >= 4)
            await asyncio.sleep(0.2)
        assert len([q for q in sent.sql if "pg_notify" in q]) == 1, sent.sql
    finally:
        await conn.close()
    assert {p["target_id"] for p in got} == set(members)
    assert ev._push_batch.get() is None, "the batch is closed after the block"


def test_every_story_broadcast_loop_runs_inside_a_push_batch():
    """the four loops that pushed one event to every member of a project, one session each (status · trust stage · assignee · position): each is inside `push_batch()`"""
    import pathlib
    import re

    root = pathlib.Path(__file__).resolve().parents[1] / "app"
    for rel, loop_head in [
        ("services/story_status_events.py", "for member_id in member_ids:"),
        ("services/trust_pipeline.py", "for member_id in member_ids:"),
        ("services/story_assignee_events.py", "for member_id in member_ids:"),
        ("routers/stories.py", "for member_id in _pos_member_ids:"),
    ]:
        text = (root / rel).read_text(encoding="utf-8")
        # the member loop that pushes (not any other loop of the same shape earlier in the file)
        at = next(m.start() for m in re.finditer(re.escape(loop_head), text) if "_push_to_agent(" in text[m.start():m.start() + 160])
        before = text[max(0, at - 260):at]
        assert re.search(r"with push_batch\(\):[^\n]*\n\s*$", before), f"{rel}: the member loop is not inside `with push_batch():`"


# ── 5 · codex 6208: one bad payload does not take the batch · the outbox rows are one transaction ───────────

async def test_one_oversized_payload_is_left_out_and_the_rest_of_the_batch_still_goes(caplog):
    import logging

    from app.services import pg_pubsub

    bad, ok1, ok2 = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    got: list[dict] = []
    conn = await _listen(got)
    try:
        with caplog.at_level(logging.WARNING):
            await pg_pubsub.pg_notify_many([
                ("agent", ok1, "msg", {"id": "1"}),
                ("agent", bad, "msg", {"id": "x", "diff": "d" * 9000}),  # not `content`: slimming does not help
                ("agent", ok2, "msg", {"id": "2"}),
            ])
        await _until(lambda: len(got) >= 2)
        await asyncio.sleep(0.2)
    finally:
        await conn.close()
    assert sorted(p["target_id"] for p in got) == sorted([ok1, ok2]), "the two good ones arrived"
    warns = [r.getMessage() for r in caplog.records if "oversized payload" in r.getMessage()]
    assert len(warns) == 1 and bad in warns[0], warns


async def test_the_outbox_rows_of_a_broadcast_are_one_transaction(monkeypatch):
    from sqlalchemy import text

    from app.core import database
    from app.core.config import settings
    from app.services.event_broker import event_broker
    from tests.test_5041_agent_action_realdb import _seed, _session_factory

    monkeypatch.setattr(settings, "event_broker_outbox_enabled", True)
    monkeypatch.setattr(settings, "event_broker_redis_dual_publish_enabled", False)
    eng, Session = await _session_factory()
    try:
        async with Session() as s:
            d = await _seed(s)
        members = [str(uuid.uuid4()) for _ in range(6)]
        with _Sent() as sent:
            await event_broker.publish_many([("agent", m, "presence", {"org_id": str(d["org_id"])}) for m in members])
        inserts = [q for q in sent.sql if q.upper().startswith("INSERT INTO EVENT_OUTBOX")]
        assert len(inserts) <= 1, f"6 rows in one statement or one flush, not one session each: {inserts}"
        async with Session() as s:
            n = (await s.execute(text("SELECT count(*) FROM event_outbox WHERE org_id = :o"), {"o": d["org_id"]})).scalar_one()
        assert n == 6
    finally:
        await eng.dispose()
