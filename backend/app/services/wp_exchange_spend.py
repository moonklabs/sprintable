"""[SID:5153 · session exchange 10c-1] SPENDING AN x_id — the one place a work-space session is made (design v3 §4.5 · ac0 v2.1 R6-3).

`spend` runs in ONE transaction and is the only code that sets `wp_exchange_ids.consumed_at` or inserts a `wp_sessions` row:

  1. the x_id row is found by its HASH, for THIS computer only, not spent, not expired — and held FOR UPDATE (two spends of one x_id meet here: the second sees it spent);
  2. the rows the answer depends on are held FOR SHARE, in the order `replace_pairings` takes them (the computer's row · its token row · the phone key row · the pairing row): from here until the commit none of
     them can change. A writer that comes meanwhile (a disconnect, a revocation, a removal, a re-pairing) waits for this commit — so «the generation I compared» is still the generation when the session exists;
  3. THE POINT — the two generations stored with the x_id (the pairing's and the phone key's, taken at the offer) are compared with the CURRENT ones on the held rows, and ANY difference refuses. So are the
     rest of the facts (the pairing not removed · the key not revoked · its owner and organization the same · the computer not disconnected · the token this call came with live · its confirming person still seated
     · the organization's switch on). The window between a guard check and a claim (design v3 §11: revocation + ≤ one period + 1 s) therefore carries NO authority: a pairing that moved in it gets no session;
  4. the pipe must be alive in the registry NOW for this computer (v3 §4.5): an x_id of a pipe that has closed spends nothing;
  5. only then: `consumed_at` is set, and the session row is inserted with the person, organization, phone key, computer and pairing taken FROM THE X_ID RECORD — nothing of who the session is for comes from the request.

THE LOCKS, said exactly. All four are `FOR SHARE`, taken under `lock_timeout` (250 ms, well under the database's deadlock detector, 1 s by default): the writers of these rows do not agree on an order among themselves
(the account cut-off takes the keys and then the computers' rows; `replace_pairings` the computer's row, then the keys, then the pairings), so a ring with one of them is possible in principle — and this transaction is the
one that gives up, within 250 ms, as a refusal («busy»: nothing is spent, the computer asks again within the x_id's 20 s). The detector never has to pick, so it can never pick the writer.

A refusal ends the transaction with a ROLLBACK: the x_id is not spent by a refusal. (A pairing that moved never matches again; a lock that timed out may.) The CALLER — not this module — answers every refusal with the same bytes.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable, Literal

from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.agent_permission import RemoteDevice, RemoteDevicePairing
from app.models.desktop_relay import DesktopDeviceToken
from app.models.desktop_setup import DesktopSetup
from app.models.wp_exchange import WpExchangeId, WpSession
from app.services import desktop_relay as relay
from app.services import remote_control
from app.services.wp_pipe_db import hash_x_id

logger = logging.getLogger(__name__)

SESSION_TTL_S = 1800  # a session lives 30 minutes (design R6-5); renewal is 10c-2
LOCK_TIMEOUT_MS = 250  # < the deadlock detector's wait (1 s default): see the module text
STATEMENT_TIMEOUT_MS = 2000
ACCEPTED_PROOFS: frozenset[str] = frozenset()  # what a reader takes as proof: nothing yet (see `session_current`)
PROOF_NONE = "none"  # the exchange had the computer's device token and the x_id only — the connect step's PR makes the signatures required and voids every «none» row

Reason = Literal["unknown", "moved", "pipe_gone", "busy", "error"]


@dataclass(frozen=True)
class Issued:
    token: bytes  # the plaintext token (32 bytes): in the answer only — the database keeps its hash
    pipe_id: bytes
    org_id: str
    expires_in_s: int


@dataclass(frozen=True)
class Refused:
    """why — for the log (a word, never a value) and for the caller's own bookkeeping; the ANSWER to the client is the same for every reason"""

    reason: Reason
    pipe_id: bytes | None = None  # set when the x_id record was found: a caller that wants the pipe ended (a pairing that moved) knows which


def _hash_token(token: bytes) -> bytes:
    return hashlib.sha256(token).digest()


async def spend(
    db: AsyncSession, *, x_id: bytes, setup_id: uuid.UUID, token_id: uuid.UUID, device_token: str,
    pipe_alive: Callable[[bytes, str, str], bool], now: datetime | None = None,
) -> Issued | Refused:
    """spend `x_id` for the computer (`setup_id`, authenticated with `device_token` whose row is `token_id`). `pipe_alive(pipe_id, org_id, setup_id)` is the registry's own answer, asked INSIDE the transaction.
    The caller owns the transaction: on `Issued` it commits (and may still void the session if the pipe has meanwhile gone); on `Refused` it rolls back."""
    now = now or datetime.now(timezone.utc)
    try:
        await db.execute(text("SELECT set_config('lock_timeout', :lt, true), set_config('statement_timeout', :st, true)"), {"lt": f"{LOCK_TIMEOUT_MS}ms", "st": str(STATEMENT_TIMEOUT_MS)})
        # (1) the x_id record — by hash, for this computer, not spent, not expired; held FOR UPDATE
        rec = (await db.execute(
            select(WpExchangeId)
            .where(WpExchangeId.x_id_hash == hash_x_id(x_id), WpExchangeId.setup_id == setup_id, WpExchangeId.consumed_at.is_(None), WpExchangeId.expires_at > now)
            .with_for_update().execution_options(populate_existing=True)
        )).scalar_one_or_none()
        if rec is None:
            return Refused("unknown")
        # (2) the rows the answer rests on, FOR SHARE, in `replace_pairings`' order
        setup = (await db.execute(select(DesktopSetup).where(DesktopSetup.id == rec.setup_id).with_for_update(read=True).execution_options(populate_existing=True))).scalar_one_or_none()
        token_row = (await db.execute(
            select(DesktopDeviceToken).where(DesktopDeviceToken.id == token_id, DesktopDeviceToken.setup_id == rec.setup_id).with_for_update(read=True).execution_options(populate_existing=True)
        )).scalar_one_or_none()
        device = (await db.execute(select(RemoteDevice).where(RemoteDevice.id == rec.phone_key_id).with_for_update(read=True).execution_options(populate_existing=True))).scalar_one_or_none()
        pairing = (await db.execute(select(RemoteDevicePairing).where(RemoteDevicePairing.id == rec.pairing_id).with_for_update(read=True).execution_options(populate_existing=True))).scalar_one_or_none()
        if setup is None or token_row is None or device is None or pairing is None:
            return Refused("moved", rec.pipe_id)
        # (3) the generations, then everything else the answer rests on
        if int(pairing.generation) != int(rec.pairing_generation) or int(device.generation) != int(rec.device_generation):
            return Refused("moved", rec.pipe_id)
        now_hash = hashlib.sha256(bytes(setup.wp_host_sign_pub)).digest() if setup.wp_host_sign_pub else None
        then_hash = bytes(rec.host_key_hash) if rec.host_key_hash else None
        if (now_hash is None) != (then_hash is None) or (now_hash is not None and not hmac.compare_digest(now_hash, then_hash)):
            return Refused("moved", rec.pipe_id)  # the computer's signing key is not the one it had when the offer was made (registered or — impossible today — changed since)
        if (pairing.removed_at is not None or pairing.remote_device_id != device.id or pairing.setup_id != setup.id
                or device.revoked_at is not None or device.member_id != rec.member_id or device.org_id != rec.org_id
                or setup.org_id != rec.org_id or setup.revoked_at is not None or token_row.revoked_at is not None):
            return Refused("moved", rec.pipe_id)
        if await relay.device_for_token(db, device_token) is None or not await remote_control.is_enabled(db, rec.org_id):  # the repo's own words for «this computer's token is good» (confirming person · seat · exchanged)
            return Refused("moved", rec.pipe_id)
        # (4) the pipe is alive now, for this computer
        if not pipe_alive(rec.pipe_id, str(rec.org_id), str(rec.setup_id)):
            return Refused("pipe_gone", rec.pipe_id)
        # (5) spend and issue — who the session is for comes from the record
        token = secrets.token_bytes(32)
        await db.execute(update(WpExchangeId).where(WpExchangeId.id == rec.id).values(consumed_at=now))
        db.add(WpSession(
            id=uuid.uuid4(), token_hash=_hash_token(token), pipe_id=rec.pipe_id, org_id=rec.org_id, member_id=rec.member_id, phone_key_id=rec.phone_key_id,
            setup_id=rec.setup_id, pairing_id=rec.pairing_id, pairing_generation=rec.pairing_generation, device_generation=rec.device_generation,
            proof=PROOF_NONE, created_at=now, expires_at=now + timedelta(seconds=SESSION_TTL_S),
        ))
        await db.flush()
        return Issued(token=token, pipe_id=bytes(rec.pipe_id), org_id=str(rec.org_id), expires_in_s=SESSION_TTL_S)
    except DBAPIError as exc:
        code = getattr(exc.orig, "sqlstate", None) or getattr(getattr(exc.orig, "__cause__", None), "sqlstate", None)
        logger.warning("wp exchange: the database refused (%s)", code or type(exc).__name__)  # the word and the class — never the text (it may carry values)
        return Refused("busy" if code in ("55P03", "57014", "40P01") else "error")


async def void_session(db: AsyncSession, pipe_id: bytes) -> None:
    """the pipe went away between the spend's check and the answer: the session made for it is revoked now (its row stays for the record)"""
    await db.execute(text("SELECT set_config('lock_timeout', :lt, true), set_config('statement_timeout', :st, true)"), {"lt": f"{LOCK_TIMEOUT_MS}ms", "st": str(STATEMENT_TIMEOUT_MS)})  # (the spend's SET LOCAL ended with its commit)
    await db.execute(update(WpSession).where(WpSession.pipe_id == pipe_id, WpSession.revoked_at.is_(None)).values(revoked_at=datetime.now(timezone.utc)))


async def session_current(
    db: AsyncSession, token: bytes, *, pipe_alive: Callable[[bytes, str, str], bool], accepted_proofs: frozenset[str] = ACCEPTED_PROOFS, now: datetime | None = None,
) -> WpSession | None:
    """the READING side, for the step that takes a session (nothing calls it yet). The row of this token — only if ALL of these hold:
      · its `proof` is one the reader accepts: `ACCEPTED_PROOFS` is EMPTY today, so a session made without the two ends' signatures is no authority here, whatever else is true (PO 12-09: the connect step's PR
        fills the set when the signatures exist, and voids what was made before);
      · it is not revoked and not expired;
      · its pairing and its phone key still carry the generations it was made under, and are not removed · revoked;
      · its PIPE is alive in the registry now, for its computer (`pipe_alive`): an answer that was sent after the pipe closed is a token with nothing behind it.
    (V6's lock on the request's transaction is the gateway step's work.)"""
    now = now or datetime.now(timezone.utc)
    if not accepted_proofs:
        return None
    row = (await db.execute(
        select(WpSession)
        .join(RemoteDevicePairing, RemoteDevicePairing.id == WpSession.pairing_id)
        .join(RemoteDevice, RemoteDevice.id == WpSession.phone_key_id)
        .where(WpSession.token_hash == _hash_token(token), WpSession.proof.in_(sorted(accepted_proofs)), WpSession.revoked_at.is_(None), WpSession.expires_at > now,
               RemoteDevicePairing.generation == WpSession.pairing_generation, RemoteDevicePairing.removed_at.is_(None),
               RemoteDevice.generation == WpSession.device_generation, RemoteDevice.revoked_at.is_(None))
    )).scalar_one_or_none()
    if row is None or not pipe_alive(bytes(row.pipe_id), str(row.org_id), str(row.setup_id)):
        return None
    return row
