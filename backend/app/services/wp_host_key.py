"""[SID:5153 · connect step C1] registering a computer's signing key — the ONE place `desktop_setups.wp_host_sign_pub` is written.

One transaction, the order the rest of the line takes (the computer's row, then its token row), under a short `lock_timeout` so a writer that holds either row for long makes this answer «busy» (nothing written) instead of queueing:
  1. the computer's row FOR UPDATE — two registrations for one computer are serialized here, and a revoke or a switch-off of the computer waits for us or we for it;
  2. its token row FOR SHARE, and the same «is this device live» judgement every other door of the line makes (`device_for_token`: token live · computer connected · the confirming person's seat), plus the organization's remote-control switch — all read AFTER the locks, never from the earlier authentication;
  3. exactly one of: no key yet → write it (and the time, together); the same key → «already»; another key → «different» (the caller says so with a word the computer can act on).
Every branch, the answering ones too, is decided on the rows held here: a token rotated or revoked, or a computer switched off, between the caller's authentication and now is «gone» and nothing is said about the key.
The caller owns the transaction (it commits on `registered`, rolls back otherwise).
"""
from __future__ import annotations

import hmac
from datetime import datetime, timezone

from sqlalchemy import text, select

from app.models.desktop_relay import DesktopDeviceToken
from app.models.desktop_setup import DesktopSetup
from app.services import desktop_relay as relay
from app.services import remote_control

LOCK_TIMEOUT_MS = 250
STATEMENT_TIMEOUT_MS = 2000


async def register(db, *, setup_id, token_id, device_token: str, pub: bytes, now: datetime | None = None) -> str:
    """'registered' | 'already' | 'different' | 'gone' | 'busy' | 'error' — a fixed word; the caller maps it"""
    now = now or datetime.now(timezone.utc)
    try:
        await db.execute(text("SELECT set_config('lock_timeout', :lt, true), set_config('statement_timeout', :st, true)"), {"lt": f"{LOCK_TIMEOUT_MS}ms", "st": str(STATEMENT_TIMEOUT_MS)})
        setup = (await db.execute(select(DesktopSetup).where(DesktopSetup.id == setup_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
        if setup is None or setup.revoked_at is not None or setup.org_id is None:
            return "gone"
        token = (await db.execute(
            select(DesktopDeviceToken).where(DesktopDeviceToken.id == token_id, DesktopDeviceToken.setup_id == setup_id).with_for_update(read=True).execution_options(populate_existing=True)
        )).scalar_one_or_none()
        if token is None or token.revoked_at is not None:
            return "gone"
        live = await relay.device_for_token(db, device_token)
        if live is None or live.id != setup.id or not await remote_control.is_enabled(db, setup.org_id):
            return "gone"
        current = setup.wp_host_sign_pub
        if current is None:
            setup.wp_host_sign_pub = pub
            setup.wp_host_key_at = now
            await db.flush()
            return "registered"
        return "already" if hmac.compare_digest(bytes(current), pub) else "different"
    except Exception as exc:  # noqa: BLE001 — a lock timeout is «busy»; anything else is an error; neither says what was sent
        name = type(exc).__name__
        pgcode = getattr(getattr(exc, "orig", None), "pgcode", None) or getattr(getattr(getattr(exc, "orig", None), "__cause__", None), "sqlstate", None)
        return "busy" if pgcode in ("55P03", "57014") or "LockNotAvailable" in name or "QueryCanceled" in name else "error"
