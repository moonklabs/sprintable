"""story 5141 (맥 앱 · 버전) — the app version a COMPUTER says on its presence, kept on its setup row, and read back per computer by any member of the organization (a person or an agent).

What each test pins (each goes red without the line it names):
- the version comes only from the device's own token, in a bounded alphabet; anything else is dropped silently and the presence still answers ok;
- an app from before this line (no header) leaves nothing: the read says `app_version: null` (the MCP tool says «모름 (오래된 앱)») — never 0, never blank;
- an unchanged value is not written again inside 5 minutes (a presence every minute is no write load); a changed value is written at once; after 5 minutes the «seen at» is renewed;
- the read is open to a member of the organization — a plain person AND an agent key — and to no one outside it (another organization sees none of these computers; no login is refused);
- the answer carries no secret: five fields, nothing that opens a door;
- a computer = its setups: the version it said LAST wins; a disconnected computer is not listed.
"""
from __future__ import annotations

import uuid

import pytest

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    ORG,
    ORG2,
    OUTSIDER,
    OWNER,
    PLAIN,
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _person,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4529_desktop_relay_realdb import _device, _tok
from tests.test_4534_desktop_commands_realdb import _remote_control_on  # noqa: F401 — an autouse fixture: the organization has remote control on (a presence is refused 409 without it)

PRESENCE = "/api/v2/desktop/relay/presence"
VERSIONS = "/api/v2/desktop/computers/versions"
FIELDS = {"computer_id", "device_name", "app_version", "app_version_seen_at", "last_heard_at"}


def _v(token, version):
    return {**_tok(token), "x-desktop-app-version": version}


async def _row(setup_id):
    rows = await _sql(fetch=f"SELECT app_version, app_version_seen_at FROM desktop_setups WHERE id = '{setup_id}'")
    assert len(rows) == 1
    return rows[0]


async def _by_name(c, headers, name):
    r = await c.get(VERSIONS, headers=headers)
    assert r.status_code == 200, r.text
    return [x for x in r.json()["computers"] if x["device_name"] == name]


@pytest.mark.anyio
async def test_01_a_presence_with_the_header_keeps_the_version_and_the_time_on_that_devices_own_setup(world):
    async with _client() as c:
        a = await _device(c, name="d5141 mac A")
        b = await _device(c, name="d5141 mac B")
        assert await _row(a["setup_id"]) == (None, None)
        r = await c.post(PRESENCE, headers=_v(a["device_token"], "0.2.504 (4bac093)"))
        assert r.status_code == 200 and r.json() == {"ok": True}, r.text
        version, seen = await _row(a["setup_id"])
        assert version == "0.2.504 (4bac093)" and seen is not None
        assert await _row(b["setup_id"]) == (None, None)                                   # another device's row is not touched by this token


@pytest.mark.anyio
async def test_02_an_app_from_before_this_line_says_nothing_and_the_read_says_null(world):
    async with _client() as c:
        d = await _device(c, name="d5141 old app")
        assert (await c.post(PRESENCE, headers=_tok(d["device_token"]))).status_code == 200      # no header at all
        assert await _row(d["setup_id"]) == (None, None)
        got = await _by_name(c, _person(OWNER), "d5141 old app")
        assert len(got) == 1 and got[0]["app_version"] is None and got[0]["app_version_seen_at"] is None  # null, never 0 · never ""


@pytest.mark.anyio
@pytest.mark.parametrize("bad", ["", "   ", "x" * 65, "0.2.504\n0.9.9", "<script>", "../../etc", "0.2.504; drop", "버전", "-1.0", "0.2.504 \t(a)"])
async def test_03_a_value_that_is_not_a_version_is_dropped_silently_and_the_presence_still_answers_ok(world, bad):
    async with _client() as c:
        d = await _device(c, name=f"d5141 bad {abs(hash(bad)) % 10**6}")
        ok = await c.post(PRESENCE, headers=_v(d["device_token"], "0.2.510"))
        assert ok.status_code == 200 and (await _row(d["setup_id"]))[0] == "0.2.510"
        try:
            r = await c.post(PRESENCE, headers=_v(d["device_token"], bad))
        except Exception:
            return                                                                          # (a client that cannot even send the header — nothing reaches the server)
        assert r.status_code == 200 and r.json() == {"ok": True}
        assert (await _row(d["setup_id"]))[0] == "0.2.510"                                  # the good value stays


@pytest.mark.anyio
@pytest.mark.parametrize("good", ["0.2.504", "0.2.504 (4bac093)", "0.3.0-beta.1", "1.10.0+4bac093e2", "x" * 64])
async def test_04_the_closed_alphabet_takes_real_versions(world, good):
    async with _client() as c:
        d = await _device(c, name=f"d5141 good {abs(hash(good)) % 10**6}")
        assert (await c.post(PRESENCE, headers=_v(d["device_token"], good))).status_code == 200
        assert (await _row(d["setup_id"]))[0] == good


@pytest.mark.anyio
async def test_05_an_unchanged_value_is_not_written_again_within_five_minutes_a_new_value_at_once_and_an_old_seen_at_is_renewed(world):
    async with _client() as c:
        d = await _device(c, name="d5141 throttle")
        t = d["device_token"]
        assert (await c.post(PRESENCE, headers=_v(t, "0.2.504"))).status_code == 200
        first = await _row(d["setup_id"])
        await _sql(f"UPDATE desktop_setups SET app_version_seen_at = now() - interval '1 minute' WHERE id = '{d['setup_id']}'")
        aged = await _row(d["setup_id"])
        assert (await c.post(PRESENCE, headers=_v(t, "0.2.504"))).status_code == 200
        assert await _row(d["setup_id"]) == aged                                            # same value, seen a minute ago: not one write
        assert (await c.post(PRESENCE, headers=_v(t, "0.2.510"))).status_code == 200
        v2, s2 = await _row(d["setup_id"])
        assert v2 == "0.2.510" and s2 > aged[1]                                             # a new value is written at once
        await _sql(f"UPDATE desktop_setups SET app_version_seen_at = now() - interval '6 minutes' WHERE id = '{d['setup_id']}'")
        old = await _row(d["setup_id"])
        assert (await c.post(PRESENCE, headers=_v(t, "0.2.510"))).status_code == 200
        v3, s3 = await _row(d["setup_id"])
        assert v3 == "0.2.510" and s3 > old[1]                                              # after 5 minutes the «seen at» is renewed
        assert first[0] == "0.2.504"


@pytest.mark.anyio
async def test_06_the_version_needs_the_device_token_a_person_or_a_wrong_token_cannot_say_it(world):
    async with _client() as c:
        d = await _device(c, name="d5141 auth")
        for h in ({"x-desktop-app-version": "9.9.9"}, {**_person(OWNER), "x-desktop-app-version": "9.9.9"}, _v("sdt_not-a-token", "9.9.9")):
            assert (await c.post(PRESENCE, headers=h)).status_code == 401
        assert await _row(d["setup_id"]) == (None, None)


@pytest.mark.anyio
async def test_07_the_read_is_open_to_a_member_person_and_to_an_agent_and_to_nobody_outside_the_organization(world):
    async with _client() as c:
        d = await _device(c, name="d5141 reader")
        assert (await c.post(PRESENCE, headers=_v(d["device_token"], "0.2.504 (4bac093)"))).status_code == 200
        for who, headers in (("the owner", _person(OWNER)), ("a plain member (not an admin)", _person(PLAIN)), ("an agent of the organization", {"Authorization": f"Bearer {d['agents'][0]['api_key']}"})):
            got = await _by_name(c, headers, "d5141 reader")
            assert len(got) == 1 and got[0]["app_version"] == "0.2.504 (4bac093)", who
        outside = await c.get(VERSIONS, headers=_person(OUTSIDER, ORG2))
        assert outside.status_code == 200 and all(x["device_name"] != "d5141 reader" for x in outside.json()["computers"])   # another organization sees none of this organization's computers
        assert (await c.get(VERSIONS, headers=_person(OUTSIDER, ORG))).status_code in (401, 403)                              # naming an organization one does not belong to is refused
        assert (await c.get(VERSIONS)).status_code == 401                                                                       # no login


@pytest.mark.anyio
async def test_08_the_answer_carries_five_fields_and_no_secret(world):
    async with _client() as c:
        d = await _device(c, name="d5141 fields")
        assert (await c.post(PRESENCE, headers=_v(d["device_token"], "0.2.504"))).status_code == 200
        r = await c.get(VERSIONS, headers=_person(PLAIN))
        assert r.status_code == 200 and set(r.json()) == {"computers", "truncated"}
        mine = [x for x in r.json()["computers"] if x["device_name"] == "d5141 fields"][0]
        assert set(mine) == FIELDS
        assert mine["last_heard_at"] is not None                                            # heard from (the presence stamped it)
        text = r.text.lower()
        for secret in (d["device_token"].lower(), d["agents"][0]["api_key"].lower(), "machine_key", "code_hash", "event_token"):
            assert secret not in text


@pytest.mark.anyio
async def test_09_one_computer_many_setups_the_version_said_last_wins_and_a_disconnected_computer_is_gone(world):
    async with _client() as c:
        s1 = await _device(c, name="d5141 same mac")
        s2 = await _device(c, name="d5141 same mac")                                         # the same name and the same person, no machine key: one computer
        assert (await c.post(PRESENCE, headers=_v(s1["device_token"], "0.2.504"))).status_code == 200
        assert (await c.post(PRESENCE, headers=_v(s2["device_token"], "0.2.510"))).status_code == 200
        await _sql(f"UPDATE desktop_setups SET app_version_seen_at = now() - interval '1 hour' WHERE id = '{s1['setup_id']}'")
        got = await _by_name(c, _person(OWNER), "d5141 same mac")
        assert len(got) == 1 and got[0]["app_version"] == "0.2.510"                          # the setup that said it most recently
        await _sql(f"UPDATE desktop_setups SET app_version_seen_at = now() - interval '2 hours' WHERE id = '{s2['setup_id']}'")
        assert (await _by_name(c, _person(OWNER), "d5141 same mac"))[0]["app_version"] == "0.2.504"   # (and when the other said it earlier, the first wins)
        for s in (s1, s2):
            r = await c.delete(f"/api/v2/desktop/setups/{s['setup_id']}", headers=_person(OWNER))
            assert r.status_code == 200, r.text
        assert await _by_name(c, _person(OWNER), "d5141 same mac") == []                     # disconnected: not a computer that runs anything now
