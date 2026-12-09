"""[SID:5153 · session exchange 10b-2] the database's side of the work-space pipe, on a real migrated Postgres (ALEMBIC_DATABASE_URL).

What is held here (every line goes RED when the thing it names is taken out — the mutation list is in the PR):
  · the GENERATION: raised by the database (a trigger) when a pair is removed / put back / pinned again with a new time, and when a phone key changes hands or is revoked — and NOT raised by the
    computer's ordinary repeated snapshot (a healthy pipe is never closed by its own bookkeeping);
  · the guard's ONE question: a pipe is alive only while every condition of design v3 §4.1 holds; each condition flipped alone takes exactly that pipe out; the answer is typed — an error · a
    timeout · a replica · a missing sentinel is `Failed`, never an empty set; a cancelled or timed-out query leaves no open transaction; no database text reaches the log;
  · `read_pair_identity` holds the key and the pair with a SHARE lock; `record_exchange_id` stores only a hash, 20 s, with the table's own CHECKs;
  · with the real registry and `PipeGuard`: a pair removed and put back between two looks closes its pipe — and 0 bytes were copied.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    ORG,
    OWNER,
    OWNER_TM,
    ORG2,
    PLAIN,
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4529_desktop_relay_realdb import _device
from tests.test_4533_agent_permissions_realdb import _pair, _plain_member, _register, _remote_control_on  # noqa: F401

from app.core.database import async_session_factory
from app.services import wp_pipe_db as db
from app.services import wp_pipe_guard as guardmod
from app.services import wp_pipe_registry as regmod
from app.services.desktop_relay import device_still_valid

_RAW = os.environ.get("ALEMBIC_DATABASE_URL") or os.environ.get("PARITY_TEST_DATABASE_URL") or ""
pytestmark = [pytest.mark.anyio, pytest.mark.skipif(not _RAW, reason="real-DB URL 미설정 — skip")]


async def stack(c, name="d5153 mac"):
    """a real computer (setup + device token), a real phone key of OWNER, and the pair between them as the computer reports it"""
    device = await _device(c, name=name)
    phone_id, der = await _register(c)
    at = datetime.now(timezone.utc)
    await _pair(c, device["device_token"], der, at=at)
    return device, phone_id, der, at


async def identity(setup_id, phone_id):
    async with async_session_factory() as s:
        async with s.begin():
            return await db.read_pair_identity(s, member_id=OWNER_TM, phone_id=uuid.UUID(str(phone_id)), setup_id=uuid.UUID(str(setup_id)))


async def alive(pipes: dict) -> set:
    ans = await db.guard_query(list(pipes.items()))
    assert isinstance(ans, guardmod.Alive), ans
    return set(ans.pipe_ids)


def pid() -> bytes:
    return uuid.uuid4().bytes


async def gens(setup_id, phone_id):
    p = (await _sql(fetch=f"SELECT generation FROM remote_device_pairings WHERE setup_id = '{setup_id}' AND remote_device_id = '{phone_id}'"))[0][0]
    d = (await _sql(fetch=f"SELECT generation FROM remote_devices WHERE id = '{phone_id}'"))[0][0]
    return p, d


# ══ the migration's shape ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_the_migration_made_the_columns_the_triggers_and_the_table(world):
    cols = await _sql(fetch="SELECT table_name, column_default, is_nullable FROM information_schema.columns WHERE column_name = 'generation' "
                            "AND table_name IN ('remote_devices','remote_device_pairings') ORDER BY table_name")
    assert [(r[0], r[1].split("::")[0].strip("'"), r[2]) for r in cols] == [("remote_device_pairings", "0", "NO"), ("remote_devices", "0", "NO")]
    trg = await _sql(fetch="SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('trg_remote_devices_generation','trg_remote_device_pairings_generation') ORDER BY 1")
    assert [r[0] for r in trg] == ["trg_remote_device_pairings_generation", "trg_remote_devices_generation"]
    fn = await _sql(fetch="SELECT proconfig FROM pg_proc WHERE proname = 'wp_generation_bump'")
    assert fn and any("search_path" in x for x in fn[0][0])  # a trigger function must not resolve names through the caller's path
    names = await _sql(fetch="SELECT conname FROM pg_constraint WHERE conrelid = 'wp_exchange_ids'::regclass AND contype IN ('c','u') ORDER BY 1")
    assert {r[0] for r in names} == {"ck_wp_exchange_ids_hash_size", "ck_wp_exchange_ids_host_key_hash", "ck_wp_exchange_ids_pipe_size", "ck_wp_exchange_ids_generation", "ck_wp_exchange_ids_window", "uq_wp_exchange_ids_hash", "uq_wp_exchange_ids_pipe"}


# ══ the generation ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_the_computers_ordinary_snapshot_raises_no_generation(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        assert await gens(sid, phone_id) == (0, 0)
        for _ in range(5):  # the same list with the same time, again and again (what the daemon does)
            await _pair(c, device["device_token"], der, at=at)
        assert await gens(sid, phone_id) == (0, 0)
        await _sql(f"UPDATE remote_device_pairings SET reported_at = now() WHERE setup_id = '{sid}'", f"UPDATE remote_devices SET last_used_at = now(), label = 'x' WHERE id = '{phone_id}'")
        await _sql(f"UPDATE remote_device_pairings SET paired_at = paired_at, removed_at = removed_at WHERE setup_id = '{sid}'")  # a same-value update
        assert await gens(sid, phone_id) == (0, 0)


async def test_a_pair_removed_and_put_back_and_pinned_again_raises_the_pairing_generation_each_time(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        await _sql(f"UPDATE remote_device_pairings SET removed_at = now() WHERE setup_id = '{sid}'")
        assert (await gens(sid, phone_id))[0] == 1
        await _sql(f"UPDATE remote_device_pairings SET removed_at = NULL WHERE setup_id = '{sid}'")  # put back with the SAME values: still a new incarnation
        assert (await gens(sid, phone_id))[0] == 2
        await _sql(f"UPDATE remote_device_pairings SET paired_at = paired_at + interval '1 second' WHERE setup_id = '{sid}'")  # pinned again by a new QR
        assert (await gens(sid, phone_id)) == (3, 0)


async def test_a_key_that_changes_hands_and_comes_back_or_is_revoked_raises_the_device_generation(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        other = await _plain_member()
        await _sql(f"UPDATE remote_devices SET member_id = '{other}' WHERE id = '{phone_id}'")
        await _sql(f"UPDATE remote_devices SET member_id = '{OWNER_TM}' WHERE id = '{phone_id}'")  # A→B→A
        assert (await gens(sid, phone_id))[1] == 2
        await _sql(f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{phone_id}'")
        assert (await gens(sid, phone_id))[1] == 3
        await _sql(f"UPDATE remote_devices SET revoked_at = NULL WHERE id = '{phone_id}'")
        assert (await gens(sid, phone_id)) == (0, 4)


async def test_every_field_the_guard_compares_raises_the_generation_when_it_changes(world):
    """FINDING 3 of the code review: the guard compares the key's organization and the pair's key and computer too — a direct update of any of them is a new incarnation"""
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        assert await gens(sid, phone_id) == (0, 0)
        await _sql(f"UPDATE remote_devices SET org_id = '{ORG2}' WHERE id = '{phone_id}'")
        await _sql(f"UPDATE remote_devices SET org_id = '{ORG}' WHERE id = '{phone_id}'")  # away and back
        assert (await gens(sid, phone_id))[1] == 2
        dev2, ph2, _d, _a = await stack(c, name="d5153 other computer")
        ph3, _der3 = await _register(c)
        await _sql(f"UPDATE remote_device_pairings SET remote_device_id = '{ph3}' WHERE setup_id = '{sid}' AND remote_device_id = '{phone_id}'")  # the pair row now says another key
        assert (await _sql(fetch=f"SELECT generation FROM remote_device_pairings WHERE setup_id = '{sid}' AND remote_device_id = '{ph3}'"))[0][0] == 1
        await _sql(f"UPDATE remote_device_pairings SET setup_id = '{dev2['setup_id']}' WHERE setup_id = '{sid}' AND remote_device_id = '{ph3}'")  # and now another computer
        assert (await _sql(fetch=f"SELECT generation FROM remote_device_pairings WHERE setup_id = '{dev2['setup_id']}' AND remote_device_id = '{ph3}'"))[0][0] == 2


# ══ the guard's one question ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_a_pair_that_holds_is_alive_and_an_empty_question_has_an_empty_authoritative_answer(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        ident = await identity(device["setup_id"], phone_id)
        assert ident is not None and (ident.pairing_generation, ident.device_generation) == (0, 0)
        p = pid()
        assert await alive({p: ident}) == {p}
        ans = await db.guard_query([])
        assert ans == guardmod.Alive(frozenset())  # the sentinel is there: an empty set is a real answer


FLIPS = {
    "pair_removed": lambda s, ph, org: [f"UPDATE remote_device_pairings SET removed_at = now() WHERE setup_id = '{s}'"],
    "pair_removed_and_put_back": lambda s, ph, org: [f"UPDATE remote_device_pairings SET removed_at = now() WHERE setup_id = '{s}'", f"UPDATE remote_device_pairings SET removed_at = NULL WHERE setup_id = '{s}'"],
    "pair_pinned_again": lambda s, ph, org: [f"UPDATE remote_device_pairings SET paired_at = paired_at + interval '1 second' WHERE setup_id = '{s}'"],
    "key_revoked": lambda s, ph, org: [f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{ph}'"],
    "key_revoked_and_restored": lambda s, ph, org: [f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{ph}'", f"UPDATE remote_devices SET revoked_at = NULL WHERE id = '{ph}'"],
    "setup_revoked": lambda s, ph, org: [f"UPDATE desktop_setups SET revoked_at = now() WHERE id = '{s}'"],
    "every_token_revoked": lambda s, ph, org: [f"UPDATE desktop_device_tokens SET revoked_at = now() WHERE setup_id = '{s}'"],
    "remote_control_off": lambda s, ph, org: [f"UPDATE organizations SET remote_control_enabled_at = NULL WHERE id = '{org}'"],
    "confirmer_deactivated": lambda s, ph, org: [f"UPDATE users SET is_active = false WHERE id = '{OWNER}'"],
    "confirmer_deleted": lambda s, ph, org: [f"UPDATE users SET deleted_at = now() WHERE id = '{OWNER}'"],
    "confirmer_lost_the_seat": lambda s, ph, org: [f"UPDATE org_members SET deleted_at = now() WHERE org_id = '{org}' AND user_id = '{OWNER}'"],
}


@pytest.mark.parametrize("flip", sorted(FLIPS))
async def test_each_condition_flipped_alone_takes_exactly_that_pipe_out(world, flip):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        ident = await identity(sid, phone_id)
        mine, bystander = pid(), pid()
        pipes = {mine: ident, bystander: ident}
        assert await alive(pipes) == {mine, bystander}
        # a second pipe whose identity does not hold from the start: never alive, whatever else is true
        wrong = pid()
        import dataclasses

        pipes[wrong] = dataclasses.replace(ident, pairing_generation=ident.pairing_generation + 1000)  # (a number the pair never reaches in this test)
        assert await alive(pipes) == {mine, bystander}
        await _sql(*FLIPS[flip](sid, phone_id, ORG))
        assert await alive(pipes) == set(), flip  # all three pipes carry that same pair: all go (the flip is about the pair, not the pipe)


@pytest.mark.parametrize("flip, trigger, table", [
    ("pair_removed", "trg_remote_device_pairings_generation", "remote_device_pairings"),
    ("key_revoked", "trg_remote_devices_generation", "remote_devices"),
])
async def test_the_guard_does_not_rely_on_the_trigger_alone(world, flip, trigger, table):
    """a removal or a revocation is also read from the row's own flag: with the generation trigger switched off the pipe is still not alive (and the number did not move — so only the flag can say it)"""
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        ident = await identity(sid, phone_id)
        p = pid()
        await _sql(f"ALTER TABLE {table} DISABLE TRIGGER {trigger}")
        try:
            await _sql(*FLIPS[flip](sid, phone_id, ORG))
            assert await gens(sid, phone_id) == (0, 0)  # nobody raised it
            assert await alive({p: ident}) == set(), flip
        finally:
            await _sql(f"ALTER TABLE {table} ENABLE TRIGGER {trigger}")


async def test_a_pipe_whose_identity_names_something_else_is_not_alive(world):
    import dataclasses

    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        ident = await identity(device["setup_id"], phone_id)
        for field, value in (("org_id", str(uuid.uuid4())), ("member_id", str(uuid.uuid4())), ("phone_key_id", str(uuid.uuid4())), ("setup_id", str(uuid.uuid4())), ("pairing_id", str(uuid.uuid4())),
                             ("pairing_generation", ident.pairing_generation + 1), ("device_generation", ident.device_generation + 1)):
            p = pid()
            assert await alive({p: dataclasses.replace(ident, **{field: value})}) == set(), field
        p = pid()
        assert await alive({p: ident}) == {p}


async def test_the_organization_switch_is_a_rule_of_the_guard_only_and_the_stream_does_not_have_it(world):
    """FINDING 4: the guard also requires the organization's «원격 제어» switch; `device_still_valid` (the open stream) does not — an intended difference, pinned here so it is never a surprise:
    the switch is refused at the doors of the relay, and a pipe is a NEW door that must close the moment it goes off"""
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        ident = await identity(sid, phone_id)
        await _sql(*FLIPS["remote_control_off"](sid, phone_id, ORG))
        p = pid()
        assert await alive({p: ident}) == set()
        async with async_session_factory() as s:
            assert await device_still_valid(s, uuid.UUID(str(sid))) is True


async def test_the_guards_setup_conditions_say_what_device_still_valid_says(world):
    """the setup-level conditions of the guard are the ones the open stream already uses — held together by running both over the same states"""
    states = [None, "setup_revoked", "every_token_revoked", "confirmer_deactivated", "confirmer_deleted", "confirmer_lost_the_seat"]
    for state in states:
        async with _client() as c:
            device, phone_id, der, at = await stack(c, name=f"d5153 parity {state}")
            sid = device["setup_id"]
            ident = await identity(sid, phone_id)
            if state:
                await _sql(*FLIPS[state](sid, phone_id, ORG))
            p = pid()
            guard_says = (await alive({p: ident})) == {p}
            async with async_session_factory() as s:
                stream_says = await device_still_valid(s, uuid.UUID(str(sid)))
            assert guard_says == stream_says == (state is None), (state, guard_says, stream_says)
        await _sql(f"UPDATE users SET is_active = true, deleted_at = NULL WHERE id = '{OWNER}'", f"UPDATE org_members SET deleted_at = NULL WHERE org_id = '{ORG}'",
                   f"DELETE FROM remote_devices WHERE org_id = '{ORG}'")  # (a person may hold three keys)


# ══ the host streams (10b-3a): the guard's second question, in the same statement ════════════════════════════════════════════════════════════


async def live_token(setup_id) -> str:
    return str((await _sql(fetch=f"SELECT id FROM desktop_device_tokens WHERE setup_id = '{setup_id}' AND revoked_at IS NULL"))[0][0])


async def streams_alive(streams: list) -> set:
    ans = await db.guard_query([], streams)
    assert isinstance(ans, guardmod.Alive), ans
    return set(ans.streams)  # `(setup, token)` pairs


async def test_a_stream_is_alive_while_its_exact_token_row_its_computer_and_its_organization_hold(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        tok = await live_token(sid)
        assert await streams_alive([(str(sid), tok)]) == {(str(sid), tok)}
        assert await streams_alive([]) == set()  # nothing asked: an answer that was RUN (the sentinel is there), and empty


@pytest.mark.parametrize("flip", ["setup_revoked", "every_token_revoked", "remote_control_off", "confirmer_deactivated", "confirmer_deleted", "confirmer_lost_the_seat"])
async def test_each_condition_flipped_alone_takes_exactly_that_stream_out(world, flip):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        tok = await live_token(sid)
        bystander_device, _ph, _d, _a = await stack(c, name="d5153 bystander")  # another computer of the same organization is only touched by the flips that are about the organization or the person
        bsid = bystander_device["setup_id"]
        asked = [(str(sid), tok), (str(bsid), await live_token(bsid))]
        assert await streams_alive(asked) == set(asked)
        await _sql(*FLIPS[flip](sid, phone_id, ORG))
        left = await streams_alive(asked)
        if flip in ("setup_revoked", "every_token_revoked"):
            assert left == {asked[1]}, flip  # a flip about THIS computer takes exactly this stream
        else:
            assert left == set(), flip  # a flip about the organization or the confirming person takes the streams that rest on it


async def test_a_stream_of_a_token_that_was_replaced_is_not_alive_even_though_the_computer_lives_on(world):
    """B of the PO (12-08): the stream is bound to the EXACT token row it was opened with; a rotation (`issue_device_token`) revokes it"""
    from app.services.desktop_relay import issue_device_token

    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        old = await live_token(sid)
        async with async_session_factory() as s:
            async with s.begin():
                await issue_device_token(s, uuid.UUID(str(sid)))
        new = await live_token(sid)
        assert new != old
        assert await streams_alive([(str(sid), old)]) == set()  # the old token's stream goes
        assert await streams_alive([(str(sid), new)]) == {(str(sid), new)}  # the new token's would not


async def test_a_stream_naming_another_computers_token_or_a_setup_that_is_not_exchanged_is_not_alive(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        other, _ph, _d, _a = await stack(c, name="d5153 other")
        sid, osid = device["setup_id"], other["setup_id"]
        assert await streams_alive([(str(sid), await live_token(osid))]) == set()  # (setup A, the token row of B)
        assert await streams_alive([(str(uuid.uuid4()), await live_token(sid))]) == set()
        await _sql(f"UPDATE desktop_setups SET exchanged_at = NULL WHERE id = '{sid}'")
        assert await streams_alive([(str(sid), await live_token(sid))]) == set()


async def test_the_streams_conditions_say_what_device_for_token_says(world):
    """the stream's door is `device_for_token` (+ the switch + the exact live token row): held together by running both over the same states"""
    from app.services.desktop_relay import device_for_token

    states = [None, "setup_revoked", "every_token_revoked", "confirmer_deactivated", "confirmer_deleted", "confirmer_lost_the_seat"]
    for state in states:
        async with _client() as c:
            device, phone_id, der, at = await stack(c, name=f"d5153 stream parity {state}")
            sid = device["setup_id"]
            tok = await live_token(sid)
            if state:
                await _sql(*FLIPS[state](sid, phone_id, ORG))
            stream_says = (await streams_alive([(str(sid), tok)])) == {(str(sid), tok)}
            async with async_session_factory() as s:
                door_says = (await device_for_token(s, device["device_token"])) is not None
            assert stream_says == door_says == (state is None), (state, stream_says, door_says)
        await _sql(f"UPDATE users SET is_active = true, deleted_at = NULL WHERE id = '{OWNER}'", f"UPDATE org_members SET deleted_at = NULL WHERE org_id = '{ORG}'",
                   f"DELETE FROM remote_devices WHERE org_id = '{ORG}'")


async def test_pipes_and_streams_are_answered_by_one_statement_and_a_stream_error_is_a_failure_not_an_empty_set(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        ident = await identity(sid, phone_id)
        p = pid()
        tok = await live_token(sid)
        ans = await db.guard_query([(p, ident)], [(str(sid), tok)])
        assert ans == guardmod.Alive(frozenset({p}), frozenset({(str(sid), tok)}))
        # the typed answer covers the stream rows too: a replica / no sentinel / an error is `Failed` whatever was asked
        rep = await db._run([], async_session_factory, db.STATEMENT_TIMEOUT_MS, "SELECT 'S' AS kind, false AS on_primary, NULL::bytea AS pipe_id, NULL::uuid AS stream_setup, NULL::uuid AS stream_token", [(str(sid), "x" * 0 + str(uuid.uuid4()))])
        assert rep == guardmod.Failed("replica")
        none = await db._run([], async_session_factory, db.STATEMENT_TIMEOUT_MS, "SELECT 'T' AS kind, true AS on_primary, NULL::bytea AS pipe_id, gen_random_uuid() AS stream_setup, gen_random_uuid() AS stream_token", [(str(sid), str(uuid.uuid4()))])
        assert none == guardmod.Failed("no_sentinel")  # a stream row alone is not an answer: only the sentinel makes it one
        bad = await db._run([], async_session_factory, db.STATEMENT_TIMEOUT_MS, "SELECT CAST('x' AS integer)", [(str(sid), str(uuid.uuid4()))])
        assert bad == guardmod.Failed("error")


async def test_the_one_statement_costs_a_bounded_time_for_many_pipes_and_streams(world):
    """64 streams + 256 pipes in one statement (the process budget) answer well inside the statement timeout"""
    import dataclasses
    import time

    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        ident = await identity(sid, phone_id)
        pipes = [(pid(), dataclasses.replace(ident)) for _ in range(256)]
        streams = [(str(sid), await live_token(sid))] + [(str(uuid.uuid4()), str(uuid.uuid4())) for _ in range(63)]
        t0 = time.monotonic()
        ans = await db.guard_query(pipes, streams)
        took = time.monotonic() - t0
        assert isinstance(ans, guardmod.Alive) and len(ans.pipe_ids) == 256 and ans.streams == {streams[0]}
        assert took < db.STATEMENT_TIMEOUT_MS / 1000 / 2, took  # well inside the database's own limit (the number itself is measured in 10b-3c)


async def test_the_routes_lookup_gives_the_setup_and_the_exact_token_row_and_nothing_for_anything_else(world):
    """`/relay/wp/stream` opens only for a live device token of a computer whose organization has the switch on; the stream is bound to THAT token row"""
    from app.routers import wp_host_stream as route

    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        bearer = "Bearer " + device["device_token"]
        assert await route._host(bearer) == (str(sid), await live_token(sid))
        assert await route._host("bEaReR " + device["device_token"]) == (str(sid), await live_token(sid))  # the scheme word is read case-insensitively
        assert await route._host("Bearer " + device["device_token"].lower()) is None  # the token itself is not
        assert await route._host(None) is None and await route._host("") is None and await route._host("Bearer") is None and await route._host("Basic " + device["device_token"]) is None
        assert await route._host("Bearer sdt_" + "x" * 40) is None
        await _sql(*FLIPS["remote_control_off"](sid, phone_id, ORG))
        assert await route._host(bearer) is None  # the organization's switch is off: the same «nothing»
        await _sql(f"UPDATE organizations SET remote_control_enabled_at = now() WHERE id = '{ORG}'")
        assert await route._host(bearer) == (str(sid), await live_token(sid))
        await _sql(*FLIPS["every_token_revoked"](sid, phone_id, ORG))
        assert await route._host(bearer) is None  # a revoked token


async def test_the_routes_lookup_does_not_rely_on_the_door_alone_for_a_token_revoked_in_between(world, monkeypatch):
    """`device_for_token` and the exact-row read are two statements: a token revoked BETWEEN them must not give a stream bound to a dead row — the door is made to say yes, the row read alone says no"""
    from app.routers import wp_host_stream as route

    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        await _sql(*FLIPS["every_token_revoked"](sid, phone_id, ORG))
        real = route.relay.device_for_token

        async def door_said_yes_a_moment_ago(db, token):
            from app.models.desktop_setup import DesktopSetup

            return await db.get(DesktopSetup, uuid.UUID(str(sid)))

        monkeypatch.setattr(route.relay, "device_for_token", door_said_yes_a_moment_ago)
        assert await route._host("Bearer " + device["device_token"]) is None
        monkeypatch.setattr(route.relay, "device_for_token", real)


# ══ read_pair_identity gives the generation of NOW, not of what the session read before ═════════════════════════════════════════════════════════


async def test_read_pair_identity_is_not_fooled_by_a_row_the_session_already_holds(world):
    """PO 12-08: the session keeps rows after a commit (`expire_on_commit=False`); a generation the trigger raised meanwhile must not be hidden by the copy the session already has. It errs only toward closing — still wrong to hide"""
    from app.models.agent_permission import RemoteDevicePairing

    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        pairing_id = (await _sql(fetch=f"SELECT id FROM remote_device_pairings WHERE setup_id = '{sid}'"))[0][0]
        async with async_session_factory() as s:
            row = await s.get(RemoteDevicePairing, pairing_id)
            assert row.generation == 0
            await _sql(f"UPDATE remote_device_pairings SET removed_at = now() WHERE id = '{pairing_id}'")
            await _sql(f"UPDATE remote_device_pairings SET removed_at = NULL WHERE id = '{pairing_id}'")  # the database says 2 now
            got = await db.read_pair_identity(s, member_id=OWNER_TM, phone_id=uuid.UUID(str(phone_id)), setup_id=uuid.UUID(str(sid)))
            assert got is not None and got.pairing_generation == 2


# ── the answer is typed ──


async def test_a_replica_answer_is_a_failure():
    ans = await db._run([], async_session_factory, db.STATEMENT_TIMEOUT_MS, "SELECT 'S' AS kind, false AS on_primary, NULL::bytea AS pipe_id")
    assert ans == guardmod.Failed("replica")


async def test_no_sentinel_is_a_failure_even_though_the_statement_ran():
    ans = await db._run([], async_session_factory, db.STATEMENT_TIMEOUT_MS, "SELECT 'A' AS kind, true AS on_primary, NULL::bytea AS pipe_id WHERE false")
    assert ans == guardmod.Failed("no_sentinel")


async def test_a_database_error_is_a_failure_and_its_text_reaches_nothing(caplog):
    with caplog.at_level(logging.DEBUG):
        ans = await db._run([], async_session_factory, db.STATEMENT_TIMEOUT_MS, "SELECT CAST('secret-value-9' AS integer) AS kind, true AS on_primary, NULL::bytea AS pipe_id")
    assert ans == guardmod.Failed("error")
    assert "secret-value-9" not in caplog.text and all(r.exc_info is None for r in caplog.records)


async def test_the_servers_statement_timeout_is_a_timeout_failure_and_the_next_call_works():
    ans = await db._run([], async_session_factory, 150, "SELECT 'S' AS kind, (pg_sleep(2) IS NOT NULL) AS on_primary, NULL::bytea AS pipe_id")
    assert ans == guardmod.Failed("timeout")
    assert await db.guard_query([]) == guardmod.Alive(frozenset())  # the connection went back clean: the LOCAL timeout did not stay on it


async def test_a_cancelled_query_leaves_no_transaction_open():
    slow = "SELECT 'S' AS kind, (pg_sleep(5) IS NOT NULL) AS on_primary, NULL::bytea AS pipe_id"
    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(db._run([], async_session_factory, 10_000, slow), 0.3)
    for _ in range(50):
        n = (await _sql(fetch="SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction' AND query LIKE '%pg_sleep(5)%'"))[0][0]
        if n == 0:
            break
        await asyncio.sleep(0.1)
    assert n == 0
    assert await db.guard_query([]) == guardmod.Alive(frozenset())  # FINDING 6: and the next checkout works (the cancelled query's connection did not come back broken)


async def test_the_guard_asks_the_primary_only():
    import ast
    import inspect

    tree = ast.parse(inspect.getsource(db))
    named = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)} | {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
    named |= {a.name for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names}
    assert "read_session_factory" not in named  # the replica-capable factory is never named in code
    assert db.async_session_factory is async_session_factory
    assert list(inspect.signature(db.guard_query).parameters) == ["asked", "streams"]  # what to ask about, and nothing else: no other statement and no other factory can be given to the guard's own query


# ══ read_pair_identity ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_the_identity_is_only_for_the_persons_own_key_on_a_live_pair(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        other = await _plain_member()
        async with async_session_factory() as s:
            async with s.begin():
                assert await db.read_pair_identity(s, member_id=other, phone_id=uuid.UUID(phone_id), setup_id=uuid.UUID(sid)) is None  # someone else's key
                assert await db.read_pair_identity(s, member_id=OWNER_TM, phone_id=uuid.UUID(phone_id), setup_id=uuid.uuid4()) is None  # not paired with that computer
        assert (await identity(sid, phone_id)) is not None
        for flip in ("pair_removed", "key_revoked", "setup_revoked"):
            async with _client() as c2:
                dev2, ph2, _der, _at = await stack(c2, name=f"d5153 ident {flip}")
            await _sql(*FLIPS[flip](dev2["setup_id"], ph2, ORG))
            assert await identity(dev2["setup_id"], ph2) is None, flip


async def test_the_identity_holds_the_key_and_the_pair_so_a_revocation_waits(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        async with async_session_factory() as s:
            async with s.begin():
                assert await db.read_pair_identity(s, member_id=OWNER_TM, phone_id=uuid.UUID(phone_id), setup_id=uuid.UUID(sid)) is not None
                async with async_session_factory() as other:
                    async with other.begin():
                        await other.execute(text("SET LOCAL lock_timeout = '300ms'"))
                        with pytest.raises(Exception) as err:  # a revocation / a removal meanwhile waits for the offer's transaction
                            await other.execute(text("UPDATE remote_devices SET revoked_at = now() WHERE id = CAST(:i AS uuid)"), {"i": phone_id})
                        assert "lock timeout" in str(err.value).lower()
        # once the offer's transaction ended, the same revocation goes through
        await _sql(f"UPDATE remote_devices SET revoked_at = now() WHERE id = '{phone_id}'")


# ══ the exchange record ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_the_exchange_record_keeps_a_hash_twenty_seconds_and_the_generations(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        ident = await identity(device["setup_id"], phone_id)
        p = pid()
        now = datetime.now(timezone.utc)
        async with async_session_factory() as s:
            async with s.begin():
                x_id = await db.record_exchange_id(s, pipe_id=p, identity=ident, now=now)
        assert len(x_id) == 32
        rows = await _sql(fetch=f"SELECT x_id_hash, pipe_id, expires_at - created_at, pairing_generation, device_generation, consumed_at, setup_id, pairing_id FROM wp_exchange_ids")
        assert len(rows) == 1
        h, pipe, ttl, pg, dg, consumed, setup, pairing = rows[0]
        assert bytes(h) == hashlib.sha256(x_id).digest() and bytes(pipe) == p and ttl == timedelta(seconds=20) and (pg, dg) == (0, 0) and consumed is None
        assert str(setup) == device["setup_id"] and str(pairing) == ident.pairing_id
        whole_row = (await _sql(fetch="SELECT CAST(w AS text) FROM wp_exchange_ids w"))[0][0]
        assert x_id.hex() not in whole_row  # the plaintext is nowhere in the row (only its hash)


async def test_the_exchange_record_refuses_a_bad_size_a_repeat_and_goes_with_its_pair(world):
    from sqlalchemy.exc import IntegrityError

    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        ident = await identity(device["setup_id"], phone_id)
        with pytest.raises(IntegrityError):  # a pipe id of the wrong size
            async with async_session_factory() as s:
                async with s.begin():
                    await db.record_exchange_id(s, pipe_id=b"short", identity=ident)
        x1 = None
        async with async_session_factory() as s:
            async with s.begin():
                x1 = await db.record_exchange_id(s, pipe_id=pid(), identity=ident)
        with pytest.raises(IntegrityError):  # the same x_id twice (forced): one hash, one row
            async with async_session_factory() as s:
                async with s.begin():
                    orig = db.new_x_id
                    db.new_x_id = lambda: x1
                    try:
                        await db.record_exchange_id(s, pipe_id=pid(), identity=ident)
                    finally:
                        db.new_x_id = orig
        p2 = pid()
        async with async_session_factory() as s:
            async with s.begin():
                await db.record_exchange_id(s, pipe_id=p2, identity=ident)
        with pytest.raises(IntegrityError):  # FINDING 5: a second record for the same pipe (an ambiguous retry) — one pipe, one record
            async with async_session_factory() as s:
                async with s.begin():
                    await db.record_exchange_id(s, pipe_id=p2, identity=ident)
        await _sql(f"DELETE FROM remote_device_pairings WHERE setup_id = '{device['setup_id']}'")
        assert (await _sql(fetch="SELECT count(*) FROM wp_exchange_ids"))[0][0] == 0  # it goes with its pair


async def test_purge_removes_only_rows_that_expired_long_ago(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        ident = await identity(device["setup_id"], phone_id)
        now = datetime.now(timezone.utc)
        async with async_session_factory() as s:
            async with s.begin():
                await db.record_exchange_id(s, pipe_id=pid(), identity=ident, now=now - timedelta(hours=3))  # expired 3 h ago
                await db.record_exchange_id(s, pipe_id=pid(), identity=ident, now=now)  # alive
                await db.record_exchange_id(s, pipe_id=pid(), identity=ident, now=now - timedelta(minutes=5))  # expired minutes ago: kept for a while
        async with async_session_factory() as s:
            async with s.begin():
                assert await db.purge_exchange_ids(s, now=now) == 1
        assert (await _sql(fetch="SELECT count(*) FROM wp_exchange_ids"))[0][0] == 2


# ══ the real registry + the real guard + the real database ═════════════════════════════════════════════════════════════════════════════════════════


async def test_a_pair_removed_and_put_back_between_two_looks_closes_its_pipe_with_no_byte_copied(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        sid = device["setup_id"]
        ident = await identity(sid, phone_id)
        reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
        guard = guardmod.PipeGuard(reg, db.guard_query)
        try:
            assert await guard.round() is True  # the first success: the registry takes offers
            ticket, caps = b"T" * 32, {"a": hashlib.sha256(b"A" * 32).digest(), "h": hashlib.sha256(b"H" * 32).digest()}
            pipe_id = reg.offer(org_id=ident.org_id, member_id=ident.member_id, principals={"a": ("phone", ident.phone_key_id), "h": ("computer", ident.setup_id)},
                                cap_hashes=caps, ticket_hash=hashlib.sha256(ticket).digest(), identity=ident)
            pipe = reg._pipes[pipe_id]
            assert await guard.round() is True and pipe.verified_at is not None and not pipe.machine.closed  # looked at: claimable
            # between two looks: the pair is removed and put back with the very same values
            await _sql(f"UPDATE remote_device_pairings SET removed_at = now() WHERE setup_id = '{sid}'", f"UPDATE remote_device_pairings SET removed_at = NULL WHERE setup_id = '{sid}'")
            assert await guard.round() is True
            assert pipe.machine.closed and reg.closed_words == {"pair_changed": 1} and reg.open_pipes == 0
            assert all(d.size == 0 for d in pipe.to.values())  # not one byte
        finally:
            await reg.aclose()


async def test_a_key_that_changed_hands_and_came_back_between_two_looks_closes_its_pipe(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        ident = await identity(device["setup_id"], phone_id)
        other = await _plain_member()
        reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
        guard = guardmod.PipeGuard(reg, db.guard_query)
        try:
            assert await guard.round() is True
            reg.offer(org_id=ident.org_id, member_id=ident.member_id, principals={"a": ("phone", ident.phone_key_id), "h": ("computer", ident.setup_id)},
                      cap_hashes={"a": b"a" * 32, "h": b"h" * 32}, ticket_hash=b"t" * 32, identity=ident)
            await _sql(f"UPDATE remote_devices SET member_id = '{other}' WHERE id = '{phone_id}'", f"UPDATE remote_devices SET member_id = '{OWNER_TM}' WHERE id = '{phone_id}'")
            assert await guard.round() is True
            assert reg.open_pipes == 0 and reg.closed_words == {"pair_changed": 1}
        finally:
            await reg.aclose()


async def test_a_computer_disconnected_between_two_looks_closes_every_pipe_of_that_computer(world):
    async with _client() as c:
        device, phone_id, der, at = await stack(c)
        ident = await identity(device["setup_id"], phone_id)
        reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
        guard = guardmod.PipeGuard(reg, db.guard_query)
        try:
            assert await guard.round() is True
            reg.offer(org_id=ident.org_id, member_id=ident.member_id, principals={"a": ("phone", ident.phone_key_id), "h": ("computer", ident.setup_id)},
                      cap_hashes={"a": b"a" * 32, "h": b"h" * 32}, ticket_hash=b"t" * 32, identity=ident)
            await _sql(f"UPDATE desktop_setups SET revoked_at = now() WHERE org_id = '{ORG}'")  # (a disconnect: the setup row stays, revoked)
            assert await guard.round() is True and reg.open_pipes == 0
        finally:
            await reg.aclose()
