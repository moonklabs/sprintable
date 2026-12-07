"""story 5157 (H) — one lock order for a computer's rows: the `desktop_setups` row FIRST, its `desktop_device_tokens` rows after.

Dev saw 11 `deadlock detected` in two hours, every one a 500 on the computer's own line (presence · usage · startable · sessions · clock-view): the presence wrote the token row and THEN
stamped the app version on the setup row, while a report held the setup row and then wrote the token row (ABBA). Nothing here is a matter of luck: the two requests are made to cross on
purpose (an event holds one open between its two writes), so the old order is a deadlock every time and the new order never is.
"""
from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    ORG,
    _addresses,
    _client,
    _code,
    _confirm,
    _dispose_global_engine_after_test,
    _exchange,
    _sql,
    anyio_backend,
    world,
)

pytestmark = pytest.mark.anyio


@pytest.fixture(autouse=True)
async def _remote_control_on(world):
    await _sql(f"UPDATE organizations SET remote_control_enabled_at = now() WHERE id = '{ORG}'")
    yield


async def _a_device() -> tuple[uuid.UUID, str]:
    async with _client() as c:
        code, verifier = await _code(c, "d5157 mac")
        assert (await _confirm(c, code)).status_code == 200
        r = await _exchange(c, code, verifier)
        assert r.status_code == 200, r.text
        token = r.json()["device_token"]
    sid = (await _sql(fetch="SELECT id FROM desktop_setups WHERE device_name='d5157 mac' ORDER BY created_at DESC LIMIT 1"))[0][0]
    return uuid.UUID(str(sid)), token


def _sqlstate(exc: BaseException) -> str | None:
    orig = getattr(exc, "orig", None)
    return getattr(getattr(orig, "__cause__", None), "sqlstate", None) or getattr(orig, "sqlstate", None)


async def test_a_presence_and_a_report_that_cross_do_not_deadlock():
    """The crossing is forced: the presence takes its first write, then WAITS (event) until the report has taken its first lock; only then does the presence go on to the second write.
    Old order: presence = token row, then setup row; report = setup row, then token row → a cycle, PostgreSQL kills one (40P01). New order: both start with the setup row — the later one waits."""
    from app.core.database import async_session_factory
    from app.models.desktop_setup import DesktopSetup
    from app.services import desktop_relay as relay

    sid, token = await _a_device()
    presence_wrote = asyncio.Event()
    report_holds_first_lock = asyncio.Event()

    async def presence() -> str:
        async with async_session_factory() as s:
            await relay.touch_presence(s, sid, token)  # first write of the presence
            presence_wrote.set()
            try:  # the report moves in now. Old order: it takes the setup row at once and this event is set. New order: it queues behind the presence's setup lock — the event never comes (cap 1 s)
                await asyncio.wait_for(report_holds_first_lock.wait(), 1.0)
            except asyncio.TimeoutError:
                pass
            # the second write of a presence-then-report-style request: a plain UPDATE of the setup row (what startable / clock-view / usage do on it)
            await s.execute(update(DesktopSetup).where(DesktopSetup.id == sid).values(startable_seq=7))
            await s.commit()
            return "presence ok"

    async def report() -> str:
        await presence_wrote.wait()
        async with async_session_factory() as s:
            await s.execute(select(DesktopSetup.id).where(DesktopSetup.id == sid).with_for_update(key_share=True))  # what the usage report takes first
            report_holds_first_lock.set()
            await relay.touch_heard(s, sid, token)  # then the token row
            await s.commit()
            return "report ok"

    out = await asyncio.gather(presence(), report(), return_exceptions=True)
    bad = [(type(e).__name__, _sqlstate(e)) for e in out if isinstance(e, BaseException)]
    assert not bad, f"a crossing presence / report must both finish, got {bad} (40P01 = deadlock detected)"


WRITERS = ["touch_device", "touch_presence", "touch_heard", "revoke_device_tokens", "issue_device_token"]


@pytest.mark.parametrize("writer", WRITERS)
async def test_every_token_writer_takes_the_setup_row_lock_before_it_writes_a_token_row(writer):
    """The rule itself, one writer at a time: while another request holds the setup row, a token writer must WAIT at the setup row — it does not get as far as the token rows. With a 300 ms
    lock timeout that wait is an error (55P03) ; a writer that went straight to the token rows (free: nobody holds them) would simply succeed — and a request that holds a token row while it
    waits for the setup row is the whole defect."""
    from app.core.database import async_session_factory
    from app.models.desktop_setup import DesktopSetup
    from app.services import desktop_relay as relay

    sid, token = await _a_device()
    async with async_session_factory() as holder:
        await holder.execute(select(DesktopSetup.id).where(DesktopSetup.id == sid).with_for_update(key_share=True))
        async with async_session_factory() as s:
            await s.execute(text("SET LOCAL lock_timeout = '300ms'"))
            call = {
                "touch_device": lambda: relay.touch_device(s, sid),
                "touch_presence": lambda: relay.touch_presence(s, sid, token),
                "touch_heard": lambda: relay.touch_heard(s, sid, token),
                "revoke_device_tokens": lambda: relay.revoke_device_tokens(s, sid),
                "issue_device_token": lambda: relay.issue_device_token(s, sid),
            }[writer]
            with pytest.raises(DBAPIError) as e:
                await call()
            assert _sqlstate(e.value) == "55P03", f"{writer} did not wait at the setup row (it wrote past it): {e.value!r}"
            await s.rollback()
        await holder.rollback()


async def test_the_app_version_stamp_skips_a_row_somebody_else_holds_and_stamps_when_free():
    """The stamp is a convenience: held by another request → skipped at once (no wait · no error · False); free → written. A request that holds the row itself still stamps."""
    from app.core.database import async_session_factory
    from app.models.desktop_setup import DesktopSetup
    from app.services import desktop_relay as relay

    sid, _ = await _a_device()
    async with async_session_factory() as holder:
        await holder.execute(select(DesktopSetup.id).where(DesktopSetup.id == sid).with_for_update(key_share=True))
        async with async_session_factory() as s:
            await s.execute(text("SET LOCAL lock_timeout = '300ms'"))
            assert await relay.record_app_version(s, sid, "0.5.157 (test)") is False  # skipped, not blocked (a blocked stamp would raise 55P03 here)
            await s.rollback()
        await holder.rollback()
    async with async_session_factory() as s:
        assert await relay.record_app_version(s, sid, "0.5.157 (test)") is True
        await s.commit()
    assert (await _sql(fetch=f"SELECT app_version FROM desktop_setups WHERE id='{sid}'"))[0][0] == "0.5.157 (test)"
    async with async_session_factory() as s:  # own lock held → still stamps (a different value, so the guard lets it through)
        await s.execute(select(DesktopSetup.id).where(DesktopSetup.id == sid).with_for_update(key_share=True))
        assert await relay.record_app_version(s, sid, "0.5.158 (test)") is True
        await s.commit()
