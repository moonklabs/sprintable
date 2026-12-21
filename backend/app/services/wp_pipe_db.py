"""[SID:5153 · session exchange 10b-2] the database's side of the work-space pipe: the guard's ONE question, the pair's identity at offer time, and the exchange record.

NO ROUTE · NO PRODUCT CALLER yet (10b-3 wires them). What is here:

`guard_query` — the injected query of `PipeGuard`. ONE statement per round, on the PRIMARY only (`async_session_factory`; `read_session_factory` may be a replica and is never named here),
inside a transaction that carries `statement_timeout` (`set_config(..., true)` = SET LOCAL) and ends with the session's `close` whatever happens (a test holds: no transaction is left open after a cancel). Its answer is typed (design v3 §4.2):
  · a SENTINEL row is part of the statement (`NOT pg_is_in_recovery()`): no sentinel row → `Failed("no_sentinel")`; the sentinel says «in recovery» → `Failed("replica")`;
  · an exception → `Failed("error")` (the text and the traceback of a database error are never kept — they may carry values); the server's statement timeout (SQLSTATE 57014) or the outer
    `asyncio.TimeoutError` → `Failed("timeout")`;
  · only a statement that RAN, on the primary, with its sentinel, is `Alive(ids)` — and an empty set then is a real answer (none of the pipes holds), never an error read as «nobody».
A pipe is ALIVE when, in the database right now, all of these hold (design §4.1; the setup-level ones are the same conditions `desktop_relay.device_still_valid` uses — a test holds the two together):
  the pairing row is the one the pipe was offered under (id · phone key · computer) AND is not removed AND carries the SAME `generation`; the phone key is the person's own (same person · same
  organization) AND is not revoked AND carries the SAME `generation`; the computer's setup is of that organization, not revoked, has at least one live device token, and its confirming person (if any)
  is neither deactivated nor deleted and still has a seat; and the organization's «원격 제어» switch is on.
A HOST STREAM (10b-3a) is alive when the EXACT device-token row it was opened with is not revoked and belongs to that setup, the setup is not revoked and was exchanged, the organization's switch is on, and the confirming person is
neither deactivated nor deleted and still has a seat (the conditions of `desktop_relay.device_for_token`, plus the switch). They come back as `T` rows in the SAME statement; the sentinel covers them too.

`read_pair_identity` — step 1 of the offer (§3): the person's own phone key paired with that computer now, held with a SHARE lock (a removal or a revocation that comes meanwhile waits for it) and
returned as the `PairIdentity` the registry's `offer` takes.

`record_exchange_id` / `purge_exchange_ids` — the x_id row (only the SHA-256 of the 32-byte x_id is kept) and its cleanup.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Callable, Sequence

from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import async_session_factory
from app.models.agent_permission import RemoteDevice, RemoteDevicePairing
from app.models.desktop_relay import DesktopDeviceToken
from app.models.desktop_setup import DesktopSetup
from app.models.wp_exchange import WpExchangeId
from app.services.wp_pipe_guard import Alive, Failed
from app.services.wp_pipe_registry import PairIdentity

logger = logging.getLogger(__name__)

STATEMENT_TIMEOUT_MS = 2000  # the database's own limit for the guard's statement (the outer deadline of a round is `QUERY_DEADLINE_S`)
EXCHANGE_TTL_S = 20  # an x_id lives 20 s (the pipe's offer window is 15 s)

# One statement. The first row is the sentinel; every following row is a pipe that is alive. `unnest` over parallel arrays hands the database the identities the pipes were offered under.
GUARD_SQL = """
SELECT 'S' AS kind, (NOT pg_is_in_recovery()) AS on_primary, NULL::bytea AS pipe_id, NULL::uuid AS stream_setup, NULL::uuid AS stream_token
UNION ALL
SELECT 'A', true, a.pipe_id, NULL, NULL
FROM unnest(
    CAST(:pipe_ids AS bytea[]), CAST(:org_ids AS uuid[]), CAST(:member_ids AS uuid[]), CAST(:phone_key_ids AS uuid[]),
    CAST(:setup_ids AS uuid[]), CAST(:pairing_ids AS uuid[]), CAST(:pairing_gens AS bigint[]), CAST(:device_gens AS bigint[])
) AS a(pipe_id, org_id, member_id, phone_key_id, setup_id, pairing_id, pairing_gen, device_gen)
JOIN remote_device_pairings p ON p.id = a.pairing_id AND p.remote_device_id = a.phone_key_id AND p.setup_id = a.setup_id
                              AND p.removed_at IS NULL AND p.generation = a.pairing_gen
JOIN remote_devices d ON d.id = a.phone_key_id AND d.member_id = a.member_id AND d.org_id = a.org_id
                      AND d.revoked_at IS NULL AND d.generation = a.device_gen
JOIN desktop_setups s ON s.id = a.setup_id AND s.org_id = a.org_id AND s.revoked_at IS NULL
JOIN organizations o ON o.id = a.org_id AND o.remote_control_enabled_at IS NOT NULL
WHERE EXISTS (SELECT 1 FROM desktop_device_tokens t WHERE t.setup_id = s.id AND t.revoked_at IS NULL)
  AND (s.confirmed_by IS NULL OR (
        NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.confirmed_by AND (u.is_active IS FALSE OR u.deleted_at IS NOT NULL))
        AND EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = s.org_id AND om.user_id = s.confirmed_by AND om.deleted_at IS NULL)))
UNION ALL
SELECT 'T', true, NULL, a.setup_id, a.token_id
FROM unnest(CAST(:stream_setup_ids AS uuid[]), CAST(:stream_token_ids AS uuid[])) AS a(setup_id, token_id)
JOIN desktop_device_tokens t ON t.id = a.token_id AND t.setup_id = a.setup_id AND t.revoked_at IS NULL
JOIN desktop_setups s ON s.id = a.setup_id AND s.revoked_at IS NULL AND s.exchanged_at IS NOT NULL AND s.org_id IS NOT NULL
JOIN organizations o ON o.id = s.org_id AND o.remote_control_enabled_at IS NOT NULL
WHERE (s.confirmed_by IS NULL OR (
        NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.confirmed_by AND (u.is_active IS FALSE OR u.deleted_at IS NOT NULL))
        AND EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = s.org_id AND om.user_id = s.confirmed_by AND om.deleted_at IS NULL)))
"""

_QUERY_CANCELED = "57014"


def _failure_word(exc: BaseException) -> str:
    if isinstance(exc, asyncio.TimeoutError):
        return "timeout"
    if isinstance(exc, DBAPIError):
        code = getattr(exc.orig, "sqlstate", None) or getattr(getattr(exc.orig, "__cause__", None), "sqlstate", None)
        if code == _QUERY_CANCELED:
            return "timeout"
    return "error"


async def guard_query(asked: Sequence[tuple[bytes, PairIdentity]], streams: Sequence[tuple[str, str]] = ()) -> Alive | Failed:
    """the guard's ONE question (see the module text): the fixed statement, on the PRIMARY, with the fixed timeout. Nothing here can be given another statement or another factory —
    the tests drive `_run`."""
    return await _run(asked, async_session_factory, STATEMENT_TIMEOUT_MS, GUARD_SQL, streams)


async def _run(asked: Sequence[tuple[bytes, PairIdentity]], factory: Callable, timeout_ms: int, statement: str, streams: Sequence[tuple[str, str]] = ()) -> Alive | Failed:
    ids = [pid for pid, _ in asked]
    idents = [i for _, i in asked]
    params = {
        "pipe_ids": ids, "org_ids": [uuid.UUID(str(i.org_id)) for i in idents], "member_ids": [uuid.UUID(str(i.member_id)) for i in idents],
        "phone_key_ids": [uuid.UUID(str(i.phone_key_id)) for i in idents], "setup_ids": [uuid.UUID(str(i.setup_id)) for i in idents],
        "pairing_ids": [uuid.UUID(str(i.pairing_id)) for i in idents], "pairing_gens": [int(i.pairing_generation) for i in idents],
        "device_gens": [int(i.device_generation) for i in idents],
        "stream_setup_ids": [uuid.UUID(str(sid)) for sid, _ in streams], "stream_token_ids": [uuid.UUID(str(tid)) for _, tid in streams],
    }
    try:
        async with factory() as session:
            await session.execute(text("SELECT set_config('statement_timeout', :ms, true)"), {"ms": str(int(timeout_ms))})
            rows = (await session.execute(text(statement), params)).all()
            # (the statement wrote nothing; leaving the `async with` closes the session, which ends the transaction and its LOCAL timeout — on an error and on a cancel as well)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # the CLASS goes to the log, never the text (it may carry values)
        word = _failure_word(exc)
        logger.error("wp_pipe guard query failed (%s · %s)", word, type(exc).__name__)
        return Failed(word)
    sentinel = [r for r in rows if r[0] == "S"]
    if not sentinel:
        return Failed("no_sentinel")
    if sentinel[0][1] is not True:
        return Failed("replica")
    return Alive(frozenset(bytes(r[2]) for r in rows if r[0] == "A" and r[2] is not None),
                 frozenset((str(r[3]), str(r[4])) for r in rows if r[0] == "T" and r[3] is not None and r[4] is not None))


async def read_pair_identity(db: AsyncSession, *, member_id: uuid.UUID, phone_id: uuid.UUID, setup_id: uuid.UUID) -> PairIdentity | None:
    """step 1 of an offer: the person's own phone key paired with that computer now (not removed · not revoked · the computer not disconnected) — or None. The key row and the pairing row are
    held with a SHARE lock until the transaction ends (a removal or revocation that comes meanwhile waits for the offer). Same conditions as `agent_permissions.paired_phone`."""
    stmt = (
        select(RemoteDevice, RemoteDevicePairing)
        .join(RemoteDevicePairing, RemoteDevicePairing.remote_device_id == RemoteDevice.id)
        .join(DesktopSetup, DesktopSetup.id == RemoteDevicePairing.setup_id)
        .where(RemoteDevice.id == phone_id, RemoteDevice.member_id == member_id, RemoteDevice.revoked_at.is_(None),
               RemoteDevicePairing.setup_id == setup_id, RemoteDevicePairing.removed_at.is_(None), DesktopSetup.revoked_at.is_(None))
        .with_for_update(read=True, of=(RemoteDevice, RemoteDevicePairing))
        .execution_options(populate_existing=True)  # a session that already holds these rows (an identity map filled earlier in the request) must be given what the database says NOW: the trigger raises a generation without this session knowing
    )
    row = (await db.execute(stmt)).first()
    if row is None:
        return None
    device, pairing = row
    return PairIdentity(org_id=str(device.org_id), member_id=str(device.member_id), phone_key_id=str(device.id), setup_id=str(pairing.setup_id),
                        pairing_id=str(pairing.id), pairing_generation=int(pairing.generation), device_generation=int(device.generation))


def new_x_id() -> bytes:
    return secrets.token_bytes(32)


def hash_x_id(x_id: bytes) -> bytes:
    return hashlib.sha256(x_id).digest()


async def record_exchange_id(db: AsyncSession, *, pipe_id: bytes, identity: PairIdentity, host_key_hash: bytes | None = None, now: datetime | None = None, ttl_s: int = EXCHANGE_TTL_S) -> bytes:
    """step 3 of an offer: insert the x_id row (the caller commits — credentials leave only after the commit) and return the plaintext x_id; only its hash is stored."""
    now = now or datetime.now(timezone.utc)
    x_id = new_x_id()
    db.add(WpExchangeId(
        id=uuid.uuid4(), x_id_hash=hash_x_id(x_id), pipe_id=pipe_id, org_id=uuid.UUID(identity.org_id), member_id=uuid.UUID(identity.member_id),
        phone_key_id=uuid.UUID(identity.phone_key_id), setup_id=uuid.UUID(identity.setup_id), pairing_id=uuid.UUID(identity.pairing_id),
        pairing_generation=identity.pairing_generation, device_generation=identity.device_generation, host_key_hash=host_key_hash, created_at=now, expires_at=now + timedelta(seconds=ttl_s),
    ))
    await db.flush()
    return x_id


async def purge_exchange_ids(db: AsyncSession, *, now: datetime | None = None, keep_s: int = 3600) -> int:
    """delete the rows that expired more than `keep_s` ago (a consumed or expired x_id has nothing left to say)"""
    now = now or datetime.now(timezone.utc)
    res = await db.execute(delete(WpExchangeId).where(WpExchangeId.expires_at < now - timedelta(seconds=keep_s)))
    return int(res.rowcount or 0)
