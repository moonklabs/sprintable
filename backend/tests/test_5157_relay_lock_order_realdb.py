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


async def _wait_until(check, what: str, seconds: float = 15.0) -> None:
    """Poll until `check()` is true — a state the DATABASE reports, not a guess about timing. Failing loudly after `seconds` (never silently carrying on)."""
    loop = asyncio.get_running_loop()
    end = loop.time() + seconds
    while loop.time() < end:
        if await check():
            return
        await asyncio.sleep(0.02)
    raise AssertionError(f"gave up waiting for: {what}")


async def _is_waiting_on_a_lock(pid: int) -> bool:
    return bool(await _sql(fetch=f"SELECT 1 FROM pg_stat_activity WHERE pid = {int(pid)} AND wait_event_type = 'Lock'"))


async def test_a_presence_and_a_report_that_cross_do_not_deadlock():
    """The crossing is forced and nothing depends on timing: the presence takes its first write, then waits until the DATABASE shows the report either HOLDING the setup row (old order: the
    setup row was free) or WAITING on a lock (new order: it queues behind the presence's setup lock). Only then does the presence go on to its second write.
    Old order: presence = token row, then setup row; report = setup row, then token row → a cycle, PostgreSQL kills one (40P01). New order: both start with the setup row — the later one waits."""
    from app.core.database import async_session_factory
    from app.models.desktop_setup import DesktopSetup
    from app.services import desktop_relay as relay

    sid, token = await _a_device()
    presence_wrote = asyncio.Event()
    report_pid: dict[str, int] = {}
    report_holds_first_lock = asyncio.Event()

    async def presence() -> str:
        async with async_session_factory() as s:
            await relay.touch_presence(s, sid, token)  # first write of the presence
            presence_wrote.set()

            async def report_is_at_its_first_lock() -> bool:
                return report_holds_first_lock.is_set() or ("pid" in report_pid and await _is_waiting_on_a_lock(report_pid["pid"]))

            await _wait_until(report_is_at_its_first_lock, "the report to hold or wait for the setup row")
            # the second write of a presence-then-report-style request: a plain UPDATE of the setup row (what startable / clock-view / usage do on it)
            await s.execute(update(DesktopSetup).where(DesktopSetup.id == sid).values(startable_seq=7))
            await s.commit()
            return "presence ok"

    async def report() -> str:
        await presence_wrote.wait()
        async with async_session_factory() as s:
            report_pid["pid"] = (await s.execute(text("SELECT pg_backend_pid()"))).scalar_one()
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


async def test_the_account_reclaim_revokes_a_computers_tokens_only_after_it_holds_the_setup_row():
    """story 5157 (H) — codex found the last reverse order: `_reclaim_unproved_account` revoked the tokens of the computers a squatter confirmed BEFORE it locked their setup rows. Held back at the setup row
    (another request holds it), the reclaim must not yet hold the token row: seen from outside with `FOR UPDATE NOWAIT` on the token row — old order: it is locked (55P03), new order: free."""
    import app.routers.auth as auth_mod
    from app.core.database import async_session_factory
    from app.models.desktop_setup import DesktopSetup
    from app.models.user import User

    uid, setup_id, token_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    await _sql(
        "INSERT INTO users (id,email,hashed_password,display_name,is_active,email_verified,login_fail_count,totp_enabled,totp_fail_count) "
        f"VALUES ('{uid}','squat-{uid.hex[:8]}@d5157.test','x','Sq',true,false,0,false,0)",
        f"INSERT INTO desktop_setups (id,code_hash,code_challenge,device_name,expires_at,confirmed_by) VALUES ('{setup_id}','c-{uid.hex}','ch','d5157 reclaim',now()+interval '1 day','{uid}')",
        f"INSERT INTO desktop_device_tokens (id,setup_id,token_hash) VALUES ('{token_id}','{setup_id}','t-{uid.hex}')",
    )
    try:
        async with async_session_factory() as holder:
            await holder.execute(select(DesktopSetup.id).where(DesktopSetup.id == setup_id).with_for_update(key_share=True))  # another request is on this computer
            pid: dict[str, int] = {}

            async def reclaim() -> None:
                async with async_session_factory() as s:
                    pid["pid"] = (await s.execute(text("SELECT pg_backend_pid()"))).scalar_one()
                    user = (await s.execute(select(User).where(User.id == uid))).scalar_one()
                    assert await auth_mod._reclaim_unproved_account(s, user, keep_provider=("google", f"g-{uid.hex}"), why="d5157") is not None
                    await s.commit()

            task = asyncio.create_task(reclaim())

            async def reclaim_is_waiting() -> bool:
                return "pid" in pid and await _is_waiting_on_a_lock(pid["pid"])

            await _wait_until(reclaim_is_waiting, "the reclaim to wait for the setup row")
            async with async_session_factory() as probe:
                probed = await probe.execute(text(f"SELECT id FROM desktop_device_tokens WHERE id = '{token_id}' FOR UPDATE NOWAIT"))  # raises 55P03 if the reclaim already holds the token row
                assert probed.scalar_one() == token_id
                await probe.rollback()
            await holder.rollback()  # the other request is done → the reclaim goes on
            await asyncio.wait_for(task, 30)
        assert (await _sql(fetch=f"SELECT revoked_at IS NOT NULL FROM desktop_device_tokens WHERE id = '{token_id}'"))[0][0] is True
    finally:
        await _sql(
            f"DELETE FROM desktop_device_tokens WHERE setup_id = '{setup_id}'",
            f"DELETE FROM desktop_setups WHERE id = '{setup_id}'",
            f"DELETE FROM refresh_tokens WHERE user_id = '{uid}'",
            f"DELETE FROM login_audit_logs WHERE user_id = '{uid}'",
            f"DELETE FROM users WHERE id = '{uid}'",
        )


async def _no_system_publisher() -> None:
    """The organisation has no «시스템 발행» member yet — the next publish CREATES it (an INSERT with `ON CONFLICT … DO NOTHING` on a unique index: it waits for any other transaction's unfinished INSERT of that row)."""
    await _sql(
        f"DELETE FROM project_access WHERE member_id IN (SELECT id FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher')",
        f"DELETE FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'",
    )


async def test_the_system_publisher_insert_and_the_setup_row_do_not_cross():
    """dev's other three deadlocks: `INSERT INTO members … ON CONFLICT DO NOTHING` (the organisation's «시스템 발행» member, events.py `_get_or_create_system_publisher`) met the setup / token rows.
    Forced with the database's own state, no timing: W creates the member (the old code left that INSERT unfinished in W's long transaction) and then goes for the computer's rows; Z already holds the
    setup row and then publishes (its INSERT waits for W's unfinished one). W waits for Z, Z waits for W → `deadlock detected`. The row is now created and committed in a transaction of its own
    (H2): Z's publish finds it at once, W waits for the setup row only, and both finish."""
    from app.core.database import async_session_factory
    from app.routers.events import _get_or_create_system_publisher
    from app.services import desktop_relay as relay

    await _no_system_publisher()
    sid, _ = await _a_device()
    w_inserted = asyncio.Event()
    z_pid: dict[str, int] = {}
    z_published = asyncio.Event()

    async def w() -> str:
        async with async_session_factory() as s:
            await _get_or_create_system_publisher(s, ORG)  # old code: the INSERT is flushed, not committed
            w_inserted.set()

            async def z_is_past_or_waiting() -> bool:  # Z either got through its publish (new) or waits on a lock for W's unfinished INSERT (old)
                return z_published.is_set() or ("pid" in z_pid and await _is_waiting_on_a_lock(z_pid["pid"]))

            await _wait_until(z_is_past_or_waiting, "Z to be past its publish or waiting on a lock")
            await relay.touch_device(s, sid)  # the computer's rows
            await s.commit()
            return "w ok"

    async def z() -> str:
        await w_inserted.wait()
        async with async_session_factory() as s:
            z_pid["pid"] = (await s.execute(text("SELECT pg_backend_pid()"))).scalar_one()
            await relay.lock_device_row(s, sid)  # Z's first lock: the setup row
            await _get_or_create_system_publisher(s, ORG)  # old code: waits for W's unfinished INSERT
            z_published.set()
            await s.commit()
            return "z ok"

    out = await asyncio.gather(w(), z(), return_exceptions=True)
    failed = [(type(e).__name__, _sqlstate(e)) for e in out if isinstance(e, BaseException)]
    assert not failed, f"both must finish, got {failed} (40P01 = deadlock detected)"
    assert (await _sql(fetch=f"SELECT count(*) FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'"))[0][0] == 1
    await _no_system_publisher()


async def test_the_system_publisher_is_committed_even_when_the_callers_transaction_rolls_back():
    """H2 itself: the row of the organisation's system publisher outlives the caller's rollback (it is created once per organisation, never part of a request's own work)."""
    from app.core.database import async_session_factory
    from app.routers.events import _get_or_create_system_publisher

    await _no_system_publisher()
    async with async_session_factory() as s:
        created_id = (await _get_or_create_system_publisher(s, ORG)).id
        await s.rollback()
    rows = await _sql(fetch=f"SELECT id FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'")
    assert len(rows) == 1 and rows[0][0] == created_id
    async with async_session_factory() as s:  # a second call finds the same row, creates nothing
        assert (await _get_or_create_system_publisher(s, ORG)).id == created_id
        await s.rollback()
    await _no_system_publisher()


async def test_two_requests_that_each_inserted_a_child_row_do_not_deadlock_on_the_report_lock():
    """`_lock_device_seq` was a plain `FOR UPDATE`: it conflicts with the `FOR KEY SHARE` every child INSERT takes through its foreign key, so two requests that had each inserted a child row and then both took the
    report lock waited for each other (dev: the three-way `SELECT desktop_setups … FOR UPDATE` cycles). `FOR NO KEY UPDATE` does not conflict with KEY SHARE: the second just queues."""
    from app.core.database import async_session_factory
    from app.models.desktop_setup import DesktopSetup
    from app.services import desktop_relay as relay

    sid, _ = await _a_device()
    a_shares, b_shares = asyncio.Event(), asyncio.Event()

    async def request(mine: asyncio.Event, other: asyncio.Event) -> int:
        async with async_session_factory() as s:
            await s.execute(select(DesktopSetup.id).where(DesktopSetup.id == sid).with_for_update(read=True, key_share=True))  # FOR KEY SHARE = what a child-row INSERT holds on its parent
            mine.set()
            await other.wait()  # both hold KEY SHARE now
            seq = await relay._lock_device_seq(s, sid)
            await s.commit()
            return seq

    out = await asyncio.gather(request(a_shares, b_shares), request(b_shares, a_shares), return_exceptions=True)
    bad = [(type(e).__name__, _sqlstate(e)) for e in out if isinstance(e, BaseException)]
    assert not bad, f"both requests must finish, got {bad} (40P01 = deadlock detected)"


def _integrity_error(state: str):
    from sqlalchemy.exc import IntegrityError

    class _Orig(Exception):
        sqlstate = state

    return IntegrityError("INSERT …", {}, _Orig("x"))


async def test_a_session_on_the_engine_takes_the_new_short_transaction_path(monkeypatch):
    """The production path (a session bound to the ENGINE, as `async_session_factory` gives) really goes through the separate short transaction — the rolled-back-connection tests of other files only ever
    see the old in-transaction insert."""
    import app.routers.events as events_mod
    from app.core.database import async_session_factory

    await _no_system_publisher()
    seen: list[int] = []
    real = events_mod._create_system_publisher_apart

    async def spy(engine, org_id, anchor_project_id):
        seen.append(1)
        return await real(engine, org_id, anchor_project_id)

    monkeypatch.setattr(events_mod, "_create_system_publisher_apart", spy)
    async with async_session_factory() as s:
        await events_mod._get_or_create_system_publisher(s, ORG)
        await s.rollback()
    assert seen == [1]
    assert len(await _sql(fetch=f"SELECT 1 FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'")) == 1  # committed by the short transaction, past the caller's rollback
    await _no_system_publisher()


async def test_a_foreign_key_failure_of_the_short_transaction_is_real_and_commits_nothing():
    """The SQLSTATE the caller keys on is what PostgreSQL really answers for an organisation / project that is not committed (here: a project that does not exist): 23503, and the member row did not stay."""
    import app.routers.events as events_mod
    from sqlalchemy.exc import IntegrityError

    from app.core.database import engine

    await _no_system_publisher()
    with pytest.raises(IntegrityError) as e:
        await events_mod._create_system_publisher_apart(engine, ORG, uuid.uuid4())
    assert _sqlstate(e.value) == "23503", e.value
    assert await _sql(fetch=f"SELECT 1 FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'") == []


@pytest.mark.parametrize(
    "raised,outcome",
    [("23503", "falls back to the caller's own insert"), ("55P03", "falls back to the caller's own insert (lock timeout)"), ("23505", "reads the row again (no fallback insert needed when someone put it first)"), ("23502", "rises"), ("boom", "rises")],
    ids=["fk", "lock-timeout", "unique", "other-integrity", "other-exception"],
)
async def test_only_the_two_named_failures_are_caught(monkeypatch, raised, outcome):
    """Only a foreign-key failure or a lock timeout (→ the caller's own insert, as before) and a unique conflict (→ read again) are caught, by SQLSTATE; any other failure of the short transaction rises as it is — no silent
    return to the old, deadlocking path."""
    import app.routers.events as events_mod
    from app.core.database import async_session_factory

    await _no_system_publisher()

    async def failing(engine, org_id, anchor_project_id):
        if raised == "boom":
            raise RuntimeError("the short transaction broke")
        raise _integrity_error(raised)

    monkeypatch.setattr(events_mod, "_create_system_publisher_apart", failing)
    async with async_session_factory() as s:
        if raised in ("23503", "55P03", "23505"):
            member = await events_mod._get_or_create_system_publisher(s, ORG)  # 23503/23505 → no row yet → the caller's own insert creates it
            assert member.org_id == ORG
        else:
            from sqlalchemy.exc import IntegrityError

            with pytest.raises(RuntimeError if raised == "boom" else IntegrityError):
                await events_mod._get_or_create_system_publisher(s, ORG)
        await s.rollback()
    await _no_system_publisher()


async def _time_boxed_publisher_call(s, seconds: float = 8.0):
    """`_get_or_create_system_publisher` in a caller that already holds a lock the short transaction needs: it must come back within `seconds` (the short transaction's 1 s lock timeout, then the caller's own insert) —
    never wait out the request limit (the caller waits for the call in Python, which PostgreSQL's deadlock detection cannot see)."""
    from app.routers.events import _get_or_create_system_publisher

    return await asyncio.wait_for(_get_or_create_system_publisher(s, ORG), seconds)


async def test_a_caller_holding_the_organization_row_gets_its_publisher_without_waiting_for_itself():
    """desktop_setup.py:504 / :878 / :906 · org_billing_lock.py take `organizations … FOR UPDATE` and may publish in the same transaction. The short transaction's Member INSERT needs a `KEY SHARE` on that row
    (foreign key) and would wait for the caller — who waits for it. With the lock timeout it gives up (55P03) and the caller inserts inside its own transaction: the row is the caller's, not committed yet."""
    from app.core.database import async_session_factory

    await _no_system_publisher()
    async with async_session_factory() as s:
        await s.execute(text(f"SELECT id FROM organizations WHERE id = '{ORG}' FOR UPDATE"))
        member = await _time_boxed_publisher_call(s)
        assert member.org_id == ORG
        assert await _sql(fetch=f"SELECT 1 FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'") == []  # still the caller's own, uncommitted insert
        await s.commit()
    assert len(await _sql(fetch=f"SELECT 1 FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'")) == 1
    await _no_system_publisher()


async def test_a_caller_holding_the_anchor_project_row_gets_its_publisher_without_waiting_for_itself():
    """the same with `projects … FOR UPDATE` (repositories/project.py): the short transaction's project-access INSERT needs a `KEY SHARE` on the anchor project."""
    from app.core.database import async_session_factory

    await _no_system_publisher()
    anchor = (await _sql(fetch=f"SELECT id FROM projects WHERE org_id = '{ORG}' AND deleted_at IS NULL ORDER BY created_at ASC, id LIMIT 1"))[0][0]
    async with async_session_factory() as s:
        await s.execute(text(f"SELECT id FROM projects WHERE id = '{anchor}' FOR UPDATE"))
        member = await _time_boxed_publisher_call(s)
        assert member.org_id == ORG
        assert await _sql(fetch=f"SELECT 1 FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'") == []
        await s.commit()
    assert len(await _sql(fetch=f"SELECT 1 FROM members WHERE org_id = '{ORG}' AND runtime_type = 'system-publisher'")) == 1
    await _no_system_publisher()


async def test_an_organization_another_transaction_has_not_committed_is_a_foreign_key_failure_at_once_not_a_wait():
    """the 23503 case as it really happens: the organisation was inserted by ANOTHER transaction that has not committed (not just a project that does not exist) — PostgreSQL answers 23503 straight away."""
    import app.routers.events as events_mod
    from sqlalchemy.exc import DBAPIError

    from app.core.database import async_session_factory, engine

    new_org = uuid.uuid4()
    anchor = (await _sql(fetch=f"SELECT id FROM projects WHERE org_id = '{ORG}' AND deleted_at IS NULL ORDER BY created_at ASC, id LIMIT 1"))[0][0]
    async with async_session_factory() as other:
        await other.execute(text(f"INSERT INTO organizations (id,name,slug,plan) VALUES ('{new_org}','O5157','d5157-{new_org.hex[:8]}','free')"))  # not committed
        with pytest.raises(DBAPIError) as e:
            await asyncio.wait_for(events_mod._create_system_publisher_apart(engine, new_org, anchor), 8)
        assert _sqlstate(e.value) == "23503", e.value
        await other.rollback()
