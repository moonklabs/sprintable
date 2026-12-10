"""[SID:5153 · connect step C2] the exchange door CHECKS THE SIGNATURES — on a real database.

What holds, and the test that goes RED when the line is taken out:
  an honest pair gets a session whose proof is `sig_v1`; the request names no key: the transcript is recomputed from the two REGISTERED keys                    → test_an_honest_pair_…
  every way a signature, a transcript input or an ephemeral key can be wrong (a far-off clock is NOT one since M5 — see the positive clock test) is the SAME refusal (409, the same bytes), spends nothing, and the          → test_every_dishonest_…
    x_id is still there for an honest retry
  a body that is not exactly the seven fields (an old `{"x_id"}` body among them) is 422 and spends nothing                                                      → test_a_body_that_is_not_…
  a signed request is not a ticket: the same bytes a second time are refused; another computer's token with these bytes is refused                              → test_the_same_signed_request_…
  (alembic 0519's own data step — a live `none` session is revoked, the CHECK keeps one from existing — is in test_5153_wp_sessions_migration_realdb.py, which lifts a CHECK and so runs alone)
"""
from __future__ import annotations

import os
import time

import pytest

from tests.test_5153_wp_exchange_door_realdb import (  # noqa: F401 — the autouse line fixture applies here too
    REFUSED,
    _consumed,
    _exchange,
    _sessions,
    _the_line,
    _verify,
    _world,
)
from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4533_agent_permissions_realdb import _remote_control_on  # noqa: F401
from tests.wp_c2_actors import body_of, new_signing_key, raw_pub, signed_fields

_REAL_DB = os.environ.get("ALEMBIC_DATABASE_URL") or os.environ.get("PARITY_TEST_DATABASE_URL")
pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(not _REAL_DB, reason="real Postgres needed (ALEMBIC/PARITY_TEST_DATABASE_URL)")]


def _flip(b: bytes, bit: int = 9) -> bytes:
    out = bytearray(b)
    out[bit // 8] ^= 1 << (bit % 8)
    return bytes(out)


async def test_an_honest_pair_gets_a_signed_session_and_the_request_names_no_key(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c2 honest", svc, reg)
        await _verify(w)
        fields = signed_fields(w)
        assert set(body_of(fields)) == {"x_id", "m1", "e_h", "n_h", "ts_h_ms", "sig_h", "sig_a"}  # no public key, no person, no pipe id: the server reads those from its own rows
        r = await _exchange(w, fields=fields)
        assert r.status_code == 200, r.text
        assert (await _sql(fetch="SELECT proof FROM wp_sessions"))[0][0] == "sig_v1" and await _consumed() == 1


async def test_every_dishonest_request_is_the_same_refusal_spends_nothing_and_leaves_the_x_id_for_an_honest_retry(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c2 dishonest", svc, reg)
        await _verify(w)
        other = new_signing_key()
        real_x = bytes.fromhex(w.x_id)
        cases = {
            "sigH one bit flipped": dict(tamper={"sig_h": _flip}),
            "sigA one bit flipped": dict(tamper={"sig_a": _flip}),
            "sigH made by another key": dict(sk_h=other),
            "sigA made by another key": dict(sk_a=other),
            "the computer signs with the phone's key": dict(sk_h=w.sk_a),
            "the phone signs with the computer's key": dict(sk_a=w.sk_h),
            "T2 built with another computer key": dict(pub_h_for_t2=raw_pub(other)),
            "T2 built with another phone key": dict(pub_a_for_t2=raw_pub(other)),
            "T2 built for another setup": dict(setup_id=os.urandom(16)),
            "M1 names another pipe": dict(pipe_id=os.urandom(16)),
            "M1 names another phone key": dict(a_id=os.urandom(16)),
            "M1 carries another generation": dict(gen=int(w.phone_answer["gen"]) + 1),
            "M1 carries another x_id than the request": dict(x_id=os.urandom(32), tamper={"x_id": real_x}),
            "M1 version 2": dict(tamper={"m1": lambda m: bytes([2]) + m[1:]}),
            "the phone's ephemeral key is a small-order point": dict(e_a=bytes(32)),
            "the computer's ephemeral key is a small-order point": dict(e_h=bytes(32)),
            "the computer's ephemeral key is the point 1": dict(e_h=bytes([1]) + bytes(31)),
        }
        seen = set()
        for name, kw in cases.items():
            r = await _exchange(w, **kw)
            assert r.status_code == 409 and r.json() == REFUSED, (name, r.status_code, r.text)
            seen.add(r.text)
            assert await _sessions() == 0 and await _consumed() == 0, name  # nothing spent: the x_id is still there
        assert len(seen) == 1  # the same bytes for every reason
        r = await _exchange(w)  # the honest request, after all of that
        assert r.status_code == 200 and await _sessions() == 1 and await _consumed() == 1


_YEAR_MS = 365 * 24 * 3600 * 1000


@pytest.mark.parametrize(
    "name, kw",
    [
        ("M1 clock 31 s in the past", dict(ts_a_off_ms=-31_000)),
        ("M1 clock 31 s ahead", dict(ts_a_off_ms=31_000)),
        ("the computer's clock 31 s in the past", dict(ts_h_off_ms=-31_000)),
        ("the computer's clock 31 s ahead", dict(ts_h_off_ms=31_000)),
        ("both clocks a year in the past", dict(ts_a_off_ms=-_YEAR_MS, ts_h_off_ms=-_YEAR_MS)),
        ("both clocks a year ahead", dict(ts_a_off_ms=_YEAR_MS, ts_h_off_ms=_YEAR_MS)),
        ("both clocks at 0", dict(ts_a_ms=0, ts_h_ms=0)),
        ("both clocks at 2^53 - 1", dict(ts_a_ms=2**53 - 1, ts_h_ms=2**53 - 1)),
    ],
)
async def test_a_clock_far_from_the_servers_is_not_a_reason_to_refuse_a_signed_exchange(_the_line, name, kw):
    """M5 (no clock window): the old 30 s rule refused the first four with the same 409 as a bad signature; now the ts values are only what the signatures bind. Each case is a fresh pair, signed for exactly the ts it carries, and gets its
    session — RED if a window is put back in `verify_exchange` (the old refusal returns for every row)."""
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c2 clock " + os.urandom(3).hex(), svc, reg)
        await _verify(w)
        r = await _exchange(w, **kw)
        assert r.status_code == 200, (name, r.status_code, r.text)
        assert await _sessions() == 1 and await _consumed() == 1


async def test_a_body_that_is_not_exactly_the_seven_fields_is_invalid_and_spends_nothing(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        w = await _world(c, "d5153 mac c2 shape", svc, reg)
        await _verify(w)
        good = body_of(signed_fields(w))
        bad = {
            "the old body: the x_id alone": {"x_id": w.x_id},
            "an extra field": {**good, "member_id": "x"},
            "a public key in the request": {**good, "pub_h": "04" + "00" * 64},
            "a missing field": {k: v for k, v in good.items() if k != "sig_a"},
            "upper-case hex": {**good, "sig_h": good["sig_h"].upper()},
            "M1 one byte short": {**good, "m1": good["m1"][:-2]},
            "M1 one byte long": {**good, "m1": good["m1"] + "00"},
            "sigH 63 bytes": {**good, "sig_h": good["sig_h"][:-2]},
            "sigA 65 bytes": {**good, "sig_a": good["sig_a"] + "00"},
            "E_H 31 bytes": {**good, "e_h": good["e_h"][:-2]},
            "a clock as text": {**good, "ts_h_ms": "now"},
            "a clock as a boolean": {**good, "ts_h_ms": True},
            "a negative clock": {**good, "ts_h_ms": -1},
            "a fraction as the clock": {**good, "ts_h_ms": 1.5},
            "a hex value that is not hex": {**good, "n_h": "zz" * 32},
        }
        seen = set()
        for name, body in bad.items():
            r = await _exchange(w, body=body)
            assert r.status_code == 422, (name, r.status_code, r.text)
            seen.add(r.text)
        assert len(seen) == 1
        assert await _sessions() == 0 and await _consumed() == 0
        assert (await _exchange(w)).status_code == 200


async def test_the_same_signed_request_is_not_a_ticket_a_second_time_or_for_another_computer(_the_line):
    reg, svc, _ = _the_line
    async with _client() as c:
        a = await _world(c, "d5153 mac c2 replay a", svc, reg)
        b = await _world(c, "d5153 mac c2 replay b", svc, reg)
        await _verify(a)
        await _verify(b)
        fields = signed_fields(a)
        r = await _exchange(a, fields=fields, headers=b.headers)  # the right bytes with another computer's token
        assert r.status_code == 409 and r.json() == REFUSED and await _sessions() == 0
        assert (await _exchange(a, fields=fields)).status_code == 200
        again = await _exchange(a, fields=fields)  # the same bytes again: the x_id is spent
        assert again.status_code == 409 and again.json() == REFUSED and await _sessions() == 1
        # a pair's signatures made for ONE x_id do not open another x_id of the same pair
        a2 = await _world(c, "d5153 mac c2 replay a2", svc, reg)
        await _verify(a2)
        r = await _exchange(a2, fields=signed_fields(a, tamper={"x_id": bytes.fromhex(a2.x_id)}))
        assert r.status_code == 409 and r.json() == REFUSED and await _sessions() == 1
