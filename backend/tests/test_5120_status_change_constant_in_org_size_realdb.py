"""story 5120 (AC2) — what a status change sends to the database does NOT grow with the number of people and agents in the organisation.

The probe of the dev slowness: one agent changes one story's status through the REAL app (real middlewares, a real API key row, `get_current_user`), once in an organisation of 2 people +
2 agents and once in one of 9 + 9; every statement the engine sends (and every BEGIN / COMMIT / ROLLBACK) is counted until the background work has settled. Before the story's round-trip
fixes the large one sent 226 statements to the small one's 166 before the response (3 organisation broadcasts × one session per member); now the two are EQUAL — so any new per-member loop
on this path (one statement or one session per member) turns this RED.
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid

import pytest
from sqlalchemy import event, text

from tests.test_5041_agent_action_realdb import (
    _REAL_DB_URL,
    _dispose_global_engine_after_test,  # noqa: F401  (autouse fixture)
    _seed,
    _session_factory,
    anyio_backend,  # noqa: F401
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="needs a real PG (PARITY/ALEMBIC_DATABASE_URL)"), pytest.mark.anyio]


async def _world(Session, h: int, a: int) -> dict:
    from app.core.security import hash_token
    from app.models.api_key import ApiKey
    from app.models.member import Member
    from app.models.project import OrgMember
    from app.models.project_access import ProjectAccess
    from app.models.user import User
    from app.services.agent_anchor_sync import ensure_human_member

    async with Session() as s:
        d = await _seed(s)
        for i in range(max(h - 2, 0)):
            uid = uuid.uuid4()
            s.add(User(id=uid, email=f"p{i}-{uid.hex[:8]}@test.com", hashed_password="x"))
            await s.commit()
            om = OrgMember(id=uuid.uuid4(), org_id=d["org_id"], user_id=uid, role="member")
            s.add(om)
            await s.commit()
            await ensure_human_member(s, om.id)
            s.add(ProjectAccess(id=uuid.uuid4(), project_id=d["project_id"], org_member_id=om.id, member_id=om.id, permission="granted"))
            await s.commit()
        for i in range(max(a - 1, 0)):
            m = Member(id=uuid.uuid4(), org_id=d["org_id"], type="agent", name=f"Extra Agent {i}", is_active=True, owner_member_id=d["admin_om"])
            s.add(m)
            await s.commit()
            s.add(ProjectAccess(id=uuid.uuid4(), project_id=d["project_id"], member_id=m.id, permission="granted", role="member"))
            await s.commit()
        raw = f"sk_live_probe{uuid.uuid4().hex}"
        s.add(ApiKey(id=uuid.uuid4(), team_member_id=d["agent_id"], member_id=d["agent_id"], key_prefix=raw[:12], key_hash=hash_token(raw)))
        await s.commit()
        d["raw_key"] = raw
        await s.execute(text("UPDATE stories SET assignee_id = :a WHERE id = :s"), {"a": d["agent_id"], "s": d["story_id"]})
        await s.commit()
    return d


async def _patch_status(app, d: dict, status: str) -> tuple[int, list[str]]:
    payload = json.dumps({"status": status}).encode()
    path = f"/api/v2/stories/{d['story_id']}/status"
    headers = [(b"host", b"test"), (b"authorization", f"Bearer {d['raw_key']}".encode()), (b"content-type", b"application/json"),
               (b"content-length", str(len(payload)).encode()), (b"x-project-id", str(d["project_id"]).encode())]
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "PATCH", "path": path, "raw_path": path.encode(), "query_string": b"",
             "headers": headers, "client": ("127.0.0.1", 1), "server": ("test", 80), "scheme": "http", "root_path": ""}
    sent_body = False
    code = {"v": None}

    async def receive():
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": payload, "more_body": False}
        await asyncio.sleep(0.05)
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.start":
            code["v"] = message["status"]

    from app.core import database

    seen: list[str] = []

    def _stmt(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
        seen.append("pg_notify" if "pg_notify" in statement else statement.split()[0].upper())

    def _tx(conn, *a):  # noqa: ANN001
        seen.append("TX")

    eng = database.engine.sync_engine
    event.listen(eng, "before_cursor_execute", _stmt)
    for name in ("begin", "commit", "rollback"):
        event.listen(eng, name, _tx)
    try:
        await app(scope, receive, send)
        await asyncio.sleep(1.0)  # the background work of the request settles
    finally:
        event.remove(eng, "before_cursor_execute", _stmt)
        for name in ("begin", "commit", "rollback"):
            event.remove(eng, name, _tx)
    return code["v"], seen


async def test_a_status_change_sends_the_same_to_the_database_in_a_small_and_a_large_organisation(monkeypatch):
    from app.core.config import settings
    from app.main import app

    monkeypatch.setattr(settings, "db_request_statement_timeout_ms", 30_000)
    eng, Session = await _session_factory()
    try:
        counts = {}
        for label, (h, a) in {"small": (2, 2), "large": (9, 9)}.items():
            d = await _world(Session, h, a)
            for status in ("in-progress", "ready-for-dev", "in-review"):  # the last one is the steady one
                code, seen = await _patch_status(app, d, status)
                assert code == 200, (label, status, code)
            counts[label] = seen
    finally:
        await eng.dispose()
    kinds = lambda seen: {k: seen.count(k) for k in sorted(set(seen))}  # noqa: E731
    assert kinds(counts["small"]) == kinds(counts["large"]), f"the database work grows with the organisation: small {kinds(counts['small'])} vs large {kinds(counts['large'])}"
    assert kinds(counts["large"]).get("pg_notify", 0) <= 8, "the broadcasts are a few statements, not one per member"
