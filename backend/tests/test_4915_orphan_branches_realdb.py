"""story 4915 — a refresh WINNER ends the orphan branches of its own sign-in (real PostgreSQL).

The hole: two refreshes with one cookie inside the grace window (§2449) make a winner and a race LOSER's fork; nothing points at the fork and nobody may ever use it, yet it lives 30 days. Dev measured
1,565 such branches (one family: 879 live tokens). Now the next refresh WINNER of the family ends the live, never-rotated tokens of that family that are older than
`auth_orphan_branch_min_age_seconds` (24 h), in the same transaction. A token younger than that may be the cookie of a second hand (PO 2026-12-03: two hands that both
go on using their cookie exist in the data — one of them rested 125 minutes) and is left alone.

Red on develop: the first test (an old branch survives a winner's refresh). The rest pins what the cleanup must NOT do: a younger branch · another family · another person · rows a rotation already ended
(their grace window) · the new token · the fork path (a loser) · a locked row (skip, never wait).
"""
from __future__ import annotations

import asyncio
import os
import uuid

import pytest

from tests.test_4782_revoke_vs_issue_race_realdb import _live_except, _two_refreshes_with_one_cookie  # noqa: F401
from tests.test_4782_switch_after_revoke_realdb import _close, _dispose_global_engine_after_test, _no_rate_limit, _world, anyio_backend  # noqa: F401

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]


async def _exec(w, sql: str, **params) -> None:
    from sqlalchemy import text

    async with w.Session() as s:
        await s.execute(text(sql), params)
        await s.commit()


async def _fetch(w, sql: str, **params) -> list[tuple]:
    from sqlalchemy import text

    async with w.Session() as s:
        return [tuple(r) for r in (await s.execute(text(sql), params)).all()]


async def _age(w, pair: dict, minutes: int) -> None:
    """make the token's row `minutes` old (created_at) — the age the cleanup reads"""
    from app.core.security import hash_token

    await _exec(w, "UPDATE refresh_tokens SET created_at = now() - make_interval(mins => :m) WHERE token_hash = :h", m=minutes, h=hash_token(pair["refresh_token"]))


async def _is_live(w, pair: dict) -> bool:
    from app.core.security import hash_token

    rows = await _fetch(w, "SELECT revoked_at IS NULL AND expires_at > now() FROM refresh_tokens WHERE token_hash = :h", h=hash_token(pair["refresh_token"]))
    return bool(rows[0][0])


async def test_an_old_branch_of_the_family_ends_when_the_winner_refreshes_again():
    """the shape of the 1,565: a race left a fork, the winner's line goes on, hours later its next refresh ends the fork"""
    engine, w = await _world()
    try:
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        await _age(w, fork, 1500)
        assert await _is_live(w, fork)
        step = await w.refresh(winner["refresh_token"])
        assert step.status_code == 200, step.text
        assert not await _is_live(w, fork), "the orphan branch is still alive after the family's next winner refresh"
        assert (await w.refresh(fork["refresh_token"])).status_code == 401
        assert await _live_except(w, None) == 1, "only the winner's new token stays live"
    finally:
        await _close(engine, w)


async def test_a_branch_younger_than_the_age_is_a_second_hand_that_may_be_alive_and_is_left_alone():
    """the age edge on both sides (default 24 h): 23 h old lives, 25 h old ends — a `<` turned into `>` or an age of 0 fails one of the two"""
    engine, w = await _world()
    try:
        r0, winner, young = await _two_refreshes_with_one_cookie(w)
        await _age(w, young, 1380)
        step = await w.refresh(winner["refresh_token"])
        assert step.status_code == 200, step.text
        assert await _is_live(w, young), "a branch that is 23 hours old was ended — a second hand that rests overnight would be logged out"
        assert (await w.refresh(young["refresh_token"])).status_code == 200, "the second hand's own refresh must still work"
    finally:
        await _close(engine, w)
    engine, w = await _world()
    try:
        r0, winner, old = await _two_refreshes_with_one_cookie(w)
        await _age(w, old, 1500)
        assert (await w.refresh(winner["refresh_token"])).status_code == 200
        assert not await _is_live(w, old), "a branch 25 hours old (past the age) survived"
    finally:
        await _close(engine, w)


async def test_another_sign_in_of_the_same_person_and_another_person_are_not_touched():
    """a second device is its OWN family, however old its token; and `user_id` is part of the key: another person's row carrying this family's value (damaged data) is left alone"""
    from app.core.security import hash_token

    engine, w = await _world()
    try:
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        other_device = await w.login()
        admin = await w.login(w.admin_email)
        await _age(w, fork, 1500)
        await _age(w, other_device, 3000)
        await _age(w, admin, 3000)
        family = (await _fetch(w, "SELECT family_id FROM refresh_tokens WHERE token_hash = :h", h=hash_token(r0["refresh_token"])))[0][0]
        await _exec(w, "UPDATE refresh_tokens SET family_id = :f WHERE token_hash = :h", f=family, h=hash_token(admin["refresh_token"]))
        assert (await w.refresh(winner["refresh_token"])).status_code == 200
        assert not await _is_live(w, fork)
        assert await _is_live(w, other_device), "another device (another family) of the person was ended"
        assert await _is_live(w, admin), "a row of another person was ended through a shared family value"
    finally:
        await _close(engine, w)


async def test_the_new_token_and_the_grace_window_of_rotated_rows_are_not_touched():
    """the cleanup ends LIVE never-rotated rows only: a rotated row keeps its §2449 window (`expires_at`), and the token this very refresh made is the one excepted by id even when its row looks old"""
    engine, w = await _world()
    try:
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        await _age(w, fork, 1500)
        before = await _fetch(w, "SELECT token_hash, expires_at, revoked_at FROM refresh_tokens WHERE user_id = :u AND revoked_at IS NOT NULL ORDER BY token_hash", u=w.user_id)
        assert before, "the first rotation's old token is a rotated row"
        step = await w.refresh(winner["refresh_token"])
        assert step.status_code == 200
        after = {r[0]: r for r in await _fetch(w, "SELECT token_hash, expires_at, revoked_at FROM refresh_tokens WHERE user_id = :u AND revoked_at IS NOT NULL", u=w.user_id)}
        for old in before:
            assert after[old[0]][1] == old[1], "a rotated row's grace window was closed by the cleanup"
        new_pair = step.json()["data"]
        assert await _is_live(w, new_pair), "the winner's new token was ended"
        assert (await w.refresh(new_pair["refresh_token"])).status_code == 200
    finally:
        await _close(engine, w)


async def test_a_refresh_that_lost_the_race_the_fork_path_cleans_nothing():
    """only a WINNER cleans: a straggler's refresh (inside the window, `won_atomic_rotation` false) makes one more fork and leaves an old orphan as it was"""
    engine, w = await _world()
    try:
        r0, winner, old_fork = await _two_refreshes_with_one_cookie(w)
        await _age(w, old_fork, 1500)
        straggler = await w.refresh(r0["refresh_token"])  # r0 was rotated a moment ago: inside the window it forks
        assert straggler.status_code == 200, straggler.text
        assert await _is_live(w, old_fork), "a fork-path refresh ended an orphan: it is not a winner"
    finally:
        await _close(engine, w)


async def test_a_family_with_hundreds_of_orphans_ends_in_one_refresh():
    """the dev shape (879 live tokens in one family): one winner refresh ends them all and keeps exactly the new token"""
    from app.core.security import hash_token

    engine, w = await _world()
    try:
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        family = (await _fetch(w, "SELECT family_id FROM refresh_tokens WHERE token_hash = :h", h=hash_token(r0["refresh_token"])))[0][0]
        await _exec(
            w,
            "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, family_id, created_at) "
            "SELECT gen_random_uuid(), :u, 'orphan4915-' || :tag || '-' || g, now() + interval '30 days', :f, now() - interval '30 hours' FROM generate_series(1, 300) g",
            u=w.user_id, f=family, tag=str(w.user_id),
        )
        await _age(w, fork, 1500)
        assert await _live_except(w, None) == 302
        assert (await w.refresh(winner["refresh_token"])).status_code == 200
        assert await _live_except(w, None) == 1, "orphans survived a winner's refresh"
    finally:
        await _close(engine, w)


async def test_a_row_another_transaction_holds_is_skipped_not_waited_for():
    """two rotations of one family that meet each other's rows would deadlock on a plain UPDATE; the cleanup skips a held row (it is ended by a later refresh) and the refresh still answers"""
    from sqlalchemy import text

    from app.core.security import hash_token

    engine, w = await _world()
    try:
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        await _age(w, fork, 1500)
        async with w.Session() as holder:
            await holder.execute(text("SELECT id FROM refresh_tokens WHERE token_hash = :h FOR UPDATE"), {"h": hash_token(fork["refresh_token"])})
            step = await asyncio.wait_for(w.refresh(winner["refresh_token"]), timeout=20)
            assert step.status_code == 200, step.text
            await holder.rollback()
        assert await _is_live(w, fork), "the held row was ended (or waited for)"
        assert (await w.refresh(step.json()["data"]["refresh_token"])).status_code == 200
        assert not await _is_live(w, fork), "the next winner refresh must end the row that was held before"
    finally:
        await _close(engine, w)


async def test_the_age_is_a_setting_and_zero_turns_the_cleanup_off(monkeypatch):
    from app.core.config import settings

    engine, w = await _world()
    try:
        monkeypatch.setattr(settings, "auth_orphan_branch_min_age_seconds", 0)
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        await _age(w, fork, 600)
        first = await w.refresh(winner["refresh_token"])
        assert first.status_code == 200
        assert await _is_live(w, fork), "age 0 must leave every branch alone"
        monkeypatch.setattr(settings, "auth_orphan_branch_min_age_seconds", 300)  # 5 minutes: the 10-hour-old branch is past it
        assert (await w.refresh(first.json()["data"]["refresh_token"])).status_code == 200
        assert not await _is_live(w, fork), "the setting is not read: the age did not move"
    finally:
        await _close(engine, w)


async def test_rows_that_are_not_live_never_rotated_tokens_are_left_exactly_as_they_were():
    """three shapes that look old but are not orphans: an old row with an END time (`revoked_at` set, grace window still open, no successor link) · an old row that already points at a successor
    (`replaced_by` set while live — damaged, but the link says «rotated») · an old row whose life is over (`expires_at` past). None is rewritten."""
    from app.core.security import hash_token

    engine, w = await _world()
    try:
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        ended, linked, expired = await w.login(), await w.login(), await w.login()
        family = (await _fetch(w, "SELECT family_id FROM refresh_tokens WHERE token_hash = :h", h=hash_token(r0["refresh_token"])))[0][0]
        winner_id = (await _fetch(w, "SELECT id FROM refresh_tokens WHERE token_hash = :h", h=hash_token(winner["refresh_token"])))[0][0]
        for pair in (ended, linked, expired):
            await _exec(w, "UPDATE refresh_tokens SET family_id = :f, created_at = now() - interval '30 hours' WHERE token_hash = :h", f=family, h=hash_token(pair["refresh_token"]))
        await _exec(w, "UPDATE refresh_tokens SET revoked_at = now() - interval '10 seconds' WHERE token_hash = :h", h=hash_token(ended["refresh_token"]))
        await _exec(w, "UPDATE refresh_tokens SET replaced_by = :s WHERE token_hash = :h", s=winner_id, h=hash_token(linked["refresh_token"]))
        await _exec(w, "UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = :h", h=hash_token(expired["refresh_token"]))
        snap = "SELECT token_hash, revoked_at, expires_at, replaced_by FROM refresh_tokens WHERE token_hash IN (:a, :b, :c) ORDER BY token_hash"
        keys = dict(a=hash_token(ended["refresh_token"]), b=hash_token(linked["refresh_token"]), c=hash_token(expired["refresh_token"]))
        before = await _fetch(w, snap, **keys)
        assert (await w.refresh(winner["refresh_token"])).status_code == 200
        assert await _fetch(w, snap, **keys) == before, "a row that is not a live never-rotated token was rewritten"
    finally:
        await _close(engine, w)


async def test_the_token_the_rotation_just_made_is_excepted_by_id_even_when_its_row_would_qualify():
    """called directly: a live old row is ended unless it is the one named `keep_id` — the exception is by id, not by luck of its age"""
    from datetime import datetime, timezone

    from app.core.security import hash_token
    from app.routers.auth import _retire_orphan_branches

    engine, w = await _world()
    try:
        a, b = await w.login(), await w.login()
        family = (await _fetch(w, "SELECT family_id FROM refresh_tokens WHERE token_hash = :h", h=hash_token(a["refresh_token"])))[0][0]
        await _exec(w, "UPDATE refresh_tokens SET family_id = :f WHERE token_hash = :h", f=family, h=hash_token(b["refresh_token"]))
        await _age(w, a, 1500)
        await _age(w, b, 1500)
        a_id = (await _fetch(w, "SELECT id FROM refresh_tokens WHERE token_hash = :h", h=hash_token(a["refresh_token"])))[0][0]
        async with w.Session() as s:
            ended = await _retire_orphan_branches(s, w.user_id, family, a_id, datetime.now(timezone.utc))
            await s.commit()
        assert ended == 1
        assert await _is_live(w, a), "keep_id was ended"
        assert not await _is_live(w, b)
    finally:
        await _close(engine, w)


async def test_a_failing_cleanup_does_not_take_the_refresh_down_with_it(monkeypatch):
    """codex (4915): the cleanup runs before the refresh's one commit. A DATABASE error inside it (here a real division by zero, which poisons the transaction) must roll back only the cleanup (a savepoint):
    the person still gets the new token, the old one is spent exactly once, the link is written — and a later refresh, with the cleanup healthy again, ends the orphan"""
    from sqlalchemy import text

    from app.core.security import hash_token
    from app.routers import auth as auth_module

    engine, w = await _world()
    try:
        r0, winner, fork = await _two_refreshes_with_one_cookie(w)
        await _age(w, fork, 1500)
        real = auth_module._retire_orphan_branches

        async def broken(session, *args, **kwargs):
            await session.execute(text("SELECT 1/0"))

        monkeypatch.setattr(auth_module, "_retire_orphan_branches", broken)
        step = await w.refresh(winner["refresh_token"])
        assert step.status_code == 200, f"a failed cleanup took the refresh down: {step.status_code} {step.text}"
        new_pair = step.json()["data"]
        assert await _is_live(w, new_pair), "the new token was not committed"
        assert (await _fetch(w, "SELECT replaced_by IS NOT NULL FROM refresh_tokens WHERE token_hash = :h", h=hash_token(winner["refresh_token"])))[0][0], "the rotation link was lost"
        assert await _is_live(w, fork), "nothing should have been ended by the failed cleanup"
        monkeypatch.setattr(auth_module, "_retire_orphan_branches", real)
        assert (await w.refresh(new_pair["refresh_token"])).status_code == 200
        assert not await _is_live(w, fork), "the next refresh must retry the cleanup"
    finally:
        await _close(engine, w)


async def test_a_row_without_a_family_belongs_to_no_family_and_asking_for_none_ends_nothing():
    """a legacy row (before migration 0468) has `family_id` NULL; `family_id == None` would read as «IS NULL» and name all of them. The helper refuses a None family on its own"""
    from datetime import datetime, timezone

    from app.core.security import hash_token
    from app.routers.auth import _retire_orphan_branches

    engine, w = await _world()
    try:
        legacy = await w.login()
        await _exec(w, "UPDATE refresh_tokens SET family_id = NULL, created_at = now() - interval '30 hours' WHERE token_hash = :h", h=hash_token(legacy["refresh_token"]))
        async with w.Session() as s:
            ended = await _retire_orphan_branches(s, w.user_id, None, uuid.uuid4(), datetime.now(timezone.utc))
            await s.commit()
        assert ended == 0
        assert await _is_live(w, legacy), "a family-less row was ended by a None family"
    finally:
        await _close(engine, w)


def test_the_default_age_is_a_day_not_the_hour_the_first_draft_assumed():
    """PO read 2026-12-03: a second hand of the owner's family rested 125 minutes and came back. An age near an hour would have logged them out; the default is 24 h (86400 s) and a lower value needs a measured reason"""
    from app.core.config import Settings

    assert Settings.model_fields["auth_orphan_branch_min_age_seconds"].default == 86400
