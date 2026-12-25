"""story 5227 (④ · the server's part) — the OWNER phone's SEALED ask to attach a second computer, and the main computer's SEALED answer: the `pair_attach` command word (its envelopes are `attach_ask` · `attach_result`), the ask row it shares with the other roads, who may ask,
the header rules, the limits. The server holds envelopes only — never a key, a signature, an offer or a name: it passes the bytes it was given and reads none of them. It is the direct road (4993) and the chat key's road (⑥) with another kind and its own wait;
what those roads already prove is not written a second time here; these tests are the ones that are THIS road's — and the ones that keep the roads apart. Each test goes red without the line it names.
"""
from __future__ import annotations

import ast
import re
import uuid
from datetime import timedelta
from pathlib import Path

import pytest

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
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
from tests.test_4529_desktop_relay_realdb import _tok
from tests.test_4534_desktop_commands_realdb import _commands, _remote_control_on, _world  # noqa: F401
from tests.test_4535_org_remote_control_realdb import _switch as _remote_control_switch  # noqa: F401
from tests.test_4976_sealed_prompt_realdb import b64, now_ms, sealed_env

pytestmark = pytest.mark.anyio

MARK = "ZQ9-PAIR-ATTACH-LEAK-MARKER"  # what must never reach a log line or an error


async def _setup(c, name):
    device, agent, phone, _der, _conv = await _world(c, name)
    sid = (await _sql(fetch=f"SELECT id FROM desktop_setups WHERE device_name = '{name}'"))[0][0]
    return device, agent, phone, sid


def _env(sid, key, *, kind="attach_ask", **over):
    over.setdefault("session_key", "attach")
    over.setdefault("ct", b64(500))  # (the phone's two public keys, its signature and a name, padded to one width — plus the 16-byte tag)
    return sealed_env(sid, key, kind=kind, **over)


def _body(sid, phone, key=None, **env_over):
    key = key or str(uuid.uuid4())
    return {"idempotency_key": key, "phone_key_id": phone, "envelope": _env(sid, key, **env_over)}


def _ask(c, sid, body, who=OWNER):
    return c.post(f"/api/v2/desktop/computers/{sid}/pair-attach", json=body, headers=_person(who))


def _get(c, sid, command_id, who=OWNER):
    return c.get(f"/api/v2/desktop/computers/{sid}/pair-attach/{command_id}", headers=_person(who))


def _answer_env(sid, key, **over):
    fields = {"kind": "attach_result", "from": "host-1", "to": ["phone-1"], "wraps": [{"to": "phone-1", "enc": b64(32), "ek": b64(48)}], "ct": b64(900), **over}
    return _env(sid, key, **fields)


def _put(c, device, command_id, envelope=None, raw=None):
    kw = {"content": raw} if raw is not None else {"json": {"envelope": envelope}}
    h = {**_tok(device["device_token"]), **({"content-type": "application/json"} if raw is not None else {})}
    return c.put(f"/api/v2/desktop/relay/pair-attach/{command_id}", headers=h, **kw)


async def _delivered(command_id):
    await _sql(f"UPDATE desktop_commands SET state = 'delivered' WHERE id = '{command_id}'")


async def _rows(sid):
    return await _sql(fetch=f"SELECT command_id, viewer_id, press_key, payload, written_at, expires_at - created_at FROM desktop_direct_asks WHERE setup_id = '{sid}'")


async def _age(sid):
    """Let the pause and the poll gap pass without waiting."""
    await _sql(f"UPDATE desktop_commands SET created_at = created_at - interval '10 seconds' WHERE setup_id = '{sid}' AND kind IN ('pair_attach', 'chat_add', 'direct_open')")
    await _sql(f"UPDATE desktop_direct_asks SET polled_at = NULL, created_at = created_at - interval '10 seconds' WHERE setup_id = '{sid}'")


# ── the words the server keeps together (no database) ─────────────────────────────────────────────────────────────────────


def test_s01_the_word_is_a_command_kind_with_one_payload_schema_two_envelope_kinds_and_a_check_that_names_it():
    from app.models.desktop_relay import COMMAND_KINDS
    from app.services.desktop_relay import PAYLOAD_SCHEMAS, DesktopRelayError, validate_payload
    from app.services.envelope_shape import ENVELOPE_KINDS, MAX_CT_BYTES_BY_KIND

    assert "pair_attach" in COMMAND_KINDS and "attach" not in COMMAND_KINDS and tuple(PAYLOAD_SCHEMAS) == COMMAND_KINDS
    assert {"attach_ask", "attach_result"} <= ENVELOPE_KINDS
    assert MAX_CT_BYTES_BY_KIND["attach_ask"] == MAX_CT_BYTES_BY_KIND["attach_result"] == 2 * 1024
    # the migration's own list is the code's list (a test holds them together — 0495 · 0500 · 0525 do the same)
    src = (Path(__file__).resolve().parent.parent / "alembic" / "versions" / "0529_pair_attach.py").read_text(encoding="utf-8")
    old = ast.literal_eval(re.search(r"^_OLD = (\(.*\))$", src, re.M).group(1))
    assert old + ("pair_attach",) == COMMAND_KINDS, "the CHECK the migration makes is the list the code has"
    assert validate_payload("pair_attach", {"envelope": {}}).model_dump() == {"envelope": {}}
    for extra in ({"envelope": {}, "signed": "x"}, {"envelope": {}, "g_spki": "x"}, {"envelope": {}, "label": "x"}, {}, {"envelope": "not a dict"}):
        with pytest.raises(DesktopRelayError) as exc:
            validate_payload("pair_attach", extra)
        assert (exc.value.status, exc.value.code) == (422, "invalid_payload"), extra  # (a field the server was not told of is refused, not passed on)


def test_s02_the_roads_have_their_own_words_and_the_other_roads_are_what_they_were():
    from app.services import desktop_direct as dd

    assert (dd.DIRECT.name, dd.DIRECT.ask_kind, dd.DIRECT.answer_kind, dd.DIRECT.session_key) == ("direct", "direct_open", "direct_offer", "direct")
    assert (dd.DIRECT.ttl, dd.DIRECT.interval) == (timedelta(seconds=60), timedelta(seconds=1)) and dd.DIRECT.command_kind == "direct_open"
    assert (dd.CHAT_ADD.name, dd.CHAT_ADD.ask_kind, dd.CHAT_ADD.answer_kind, dd.CHAT_ADD.session_key, dd.CHAT_ADD.command_kind) == ("chat_add", "chat_add", "chat_add_result", "chat_add", "chat_add")
    assert (dd.PAIR_ATTACH.name, dd.PAIR_ATTACH.ask_kind, dd.PAIR_ATTACH.answer_kind, dd.PAIR_ATTACH.session_key, dd.PAIR_ATTACH.command_kind) == ("pair_attach", "attach_ask", "attach_result", "attach", "pair_attach")
    assert (dd.PAIR_ATTACH.ttl, dd.PAIR_ATTACH.interval) == (timedelta(seconds=120), timedelta(seconds=5))
    assert dd.DIRECT.word("direct_too_fast") == "direct_too_fast" and dd.PAIR_ATTACH.word("direct_too_fast") == "pair_attach_too_fast"
    assert dd.PAIR_ATTACH.word("not_allowed_to_open_direct") == "not_allowed_to_open_pair_attach" and dd.PAIR_ATTACH.word("invalid_direct_request") == "invalid_pair_attach_request"


# ── the road ──────────────────────────────────────────────────────────────────────────────────────────────────────────────


async def test_s03_an_ask_queues_one_pair_attach_command_whose_payload_is_the_envelope_unchanged_and_makes_a_two_minute_row(world):
    async with _client() as c:
        _d, _agent, phone, sid = await _setup(c, "d5227 mac a")
        body = _body(sid, phone)
        r = await _ask(c, sid, body)
        assert r.status_code == 201, r.text
        assert r.headers["cache-control"] == "no-store"
        cid = r.json()["command_id"]
        cmds = [x for x in await _commands(sid) if x[0] == "pair_attach"]
        assert [(k, set(p), st) for k, p, _by, _key, st in cmds] == [("pair_attach", {"envelope"}, "queued")]  # no key, no name, nothing readable beside the envelope
        assert cmds[0][1]["envelope"] == body["envelope"], "the envelope the phone sent is the envelope the computer is given — not a byte read or changed"
        rows = await _rows(sid)
        assert [(str(a), str(b), key, pl, w) for a, b, key, pl, w, _ttl in rows] == [(cid, str(OWNER), body["idempotency_key"], None, None)]
        assert timedelta(seconds=120) <= rows[0][5] < timedelta(seconds=121), "the answer waits for the computer's own window (up to a minute) and a little more"


async def test_s04_the_header_must_be_this_presses_own_and_say_pair_attach_never_direct(world):
    async with _client() as c:
        _d, _a, phone, sid = await _setup(c, "d5227 mac b")
        key = str(uuid.uuid4())
        for over in ({"session_key": "direct"}, {"session_key": "s-1"}, {"session_key": ""}, {"setup_id": str(uuid.uuid4())}, {"command_id": str(uuid.uuid4())}, {"ts": now_ms() - 31_000, "expires_at": now_ms() + 60_000}):
            r = await _ask(c, sid, {"idempotency_key": key, "phone_key_id": phone, "envelope": _env(sid, key, **over)})
            assert r.status_code == 422 and r.json()["error"]["code"] == "envelope_header_mismatch", (over, r.text)
        assert [x for x in await _commands(sid) if x[0] == "pair_attach"] == []


async def test_s05_what_is_not_a_pair_attach_ask_is_refused_by_shape_and_by_size_and_never_echoed(world):
    async with _client() as c:
        _d, _a, phone, sid = await _setup(c, "d5227 mac c")
        good = _body(sid, phone)
        bad_bodies = [
            {**good, "envelope": {**good["envelope"], "kind": "direct_open"}},            # the OTHER road's ask
            {**good, "envelope": {**good["envelope"], "kind": "chat_add"}},               # the chat key's ask — another road's, the same shape
            {**good, "envelope": {**good["envelope"], "kind": "attach_result"}},         # an answer is not an ask
            {**good, "envelope": {**good["envelope"], "kind": "send_prompt"}},
            {**good, "envelope": {**good["envelope"], "extra": MARK}},                       # not the agreed shape
            {**good, "envelope": {**good["envelope"], "ct": b64(2 * 1024 + 17)}},            # past the size class of an ask
            {**good, "chat_pub": MARK},                                                    # a key rides along beside the envelope
            {**good, "label": MARK},                                                       # a name rides along beside the envelope
            {k: v for k, v in good.items() if k != "envelope"},
            {**good, "phone_key_id": "not-a-uuid"},
        ]
        for bad in bad_bodies:
            r = await _ask(c, sid, bad)
            assert r.status_code == 422, (list(bad), r.text)
            assert MARK not in r.text and r.json()["error"]["code"] == "invalid_pair_attach_request"
        big = await c.post(f"/api/v2/desktop/computers/{sid}/pair-attach", content=b"{" + b" " * (8 * 1024 + 1) + b"}", headers={**_person(OWNER), "content-type": "application/json"})
        assert big.status_code == 413 and big.json()["error"]["code"] == "pair_attach_request_too_large"
        assert [x for x in await _commands(sid) if x[0] == "pair_attach"] == []
        ok = {**good, "envelope": {**good["envelope"], "ct": b64(2 * 1024 - 16)}}  # the biggest one the size class holds
        assert (await _ask(c, sid, ok)).status_code == 201


async def test_s06_who_may_ask_is_the_computers_pairing_person_with_a_phone_paired_to_it_and_the_refusal_says_pair_attach(world):
    async with _client() as c:
        _d, _a, phone, sid = await _setup(c, "d5227 mac d")
        r = await _ask(c, sid, _body(sid, phone), who=PLAIN)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "not_allowed_to_open_pair_attach"), r.text
        r = await _ask(c, sid, _body(sid, str(uuid.uuid4())))
        assert r.status_code == 409 and r.json()["error"]["code"] == "phone_not_paired"
        assert [x for x in await _commands(sid) if x[0] == "pair_attach"] == []
        assert (await _ask(c, sid, _body(sid, phone))).status_code == 201


async def test_s07_the_computer_answers_once_and_the_person_reads_the_envelope_unchanged_once_and_nobody_else(world):
    async with _client() as c:
        device, _a, phone, sid = await _setup(c, "d5227 mac e")
        body = _body(sid, phone)
        r = await _ask(c, sid, body)
        cid = r.json()["command_id"]
        await _delivered(cid)
        answer = _answer_env(sid, body["idempotency_key"])
        put = await _put(c, device, cid, answer)
        assert put.status_code == 200, put.text
        assert (await _put(c, device, cid, answer)).json()["error"]["code"] == "pair_attach_already_answered"
        assert (await _get(c, sid, cid, who=PLAIN)).status_code in (403, 404), "another person reads nothing"
        got = await _get(c, sid, cid)
        assert got.status_code == 200 and got.json()["envelope"] == answer, "the answer the computer sealed is the answer the phone reads — not a byte read or changed"
        again = await _get(c, sid, cid)
        assert again.status_code == 404 and again.json()["error"]["code"] == "pair_attach_ask_not_found", "read once: the row is gone the moment it was read"
        assert await _rows(sid) == []


async def test_s08_an_answer_of_the_wrong_kind_header_or_size_is_refused_and_never_echoed(world):
    async with _client() as c:
        device, _a, phone, sid = await _setup(c, "d5227 mac f")
        body = _body(sid, phone)
        cid = (await _ask(c, sid, body)).json()["command_id"]
        await _delivered(cid)
        key = body["idempotency_key"]
        for env in (_answer_env(sid, key, kind="direct_offer"), _answer_env(sid, key, kind="attach_ask"), {**_answer_env(sid, key), "extra": MARK}, _answer_env(sid, key, ct=b64(2 * 1024 + 17))):
            r = await _put(c, device, cid, env)
            assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_pair_attach_answer" and MARK not in r.text, (env.get("kind"), r.text)
        for over in ({"session_key": "direct"}, {"command_id": str(uuid.uuid4())}, {"setup_id": str(uuid.uuid4())}):
            r = await _put(c, device, cid, _answer_env(sid, key, **over))
            assert r.status_code == 422 and r.json()["error"]["code"] == "envelope_header_mismatch", (over, r.text)
        big = await _put(c, device, cid, raw=b"{" + b" " * (8 * 1024 + 1) + b"}")
        assert big.status_code == 413 and big.json()["error"]["code"] == "pair_attach_too_large"
        assert [r[3] for r in await _rows(sid)] == [None], "nothing of those was kept"
        assert (await _put(c, device, cid, _answer_env(sid, key))).status_code == 200


async def test_s09_the_two_roads_do_not_read_each_others_rows_nor_share_a_press_key_nor_block_each_other(world):
    async with _client() as c:
        device, _a, phone, sid = await _setup(c, "d5227 mac g")
        chat = _body(sid, phone)
        chat_id = (await _ask(c, sid, chat)).json()["command_id"]
        await _delivered(chat_id)
        # a chat ask is not a direct ask: the direct road finds nothing under its id, and the direct road's answer is not taken for it
        r = await c.get(f"/api/v2/desktop/computers/{sid}/direct/{chat_id}", headers=_person(OWNER))
        assert r.status_code == 404 and r.json()["error"]["code"] == "direct_ask_not_found"
        r = await c.put(f"/api/v2/desktop/relay/direct/{chat_id}", json={"envelope": _env(sid, chat["idempotency_key"], kind="direct_offer", session_key="direct", **{"from": "host-1", "to": ["phone-1"], "wraps": [{"to": "phone-1", "enc": b64(32), "ek": b64(48)}]})}, headers=_tok(device["device_token"]))
        assert r.status_code == 404 and r.json()["error"]["code"] == "direct_ask_not_found"
        # …and the other way round
        dkey = str(uuid.uuid4())
        dbody = {"idempotency_key": dkey, "phone_key_id": phone, "envelope": _env(sid, dkey, kind="direct_open", session_key="direct", ct=b64(240))}
        # (one waiting ask per person is PER ROAD: the chat ask that waits does not make the direct ask «busy»)
        await _age(sid)
        rd = await c.post(f"/api/v2/desktop/computers/{sid}/direct", json=dbody, headers=_person(OWNER))
        assert rd.status_code == 201, rd.text
        direct_id = rd.json()["command_id"]
        assert (await _get(c, sid, direct_id)).json()["error"]["code"] == "pair_attach_ask_not_found"
        # a press key is the road's own (`chat_add:<member>:<key>` · `direct:<member>:<key>`): the same key on the other road is another press, not a repeat (`pair_attach:<member>:<key>` the same way) — and on the SAME road it is the first command again
        await _age(sid)
        await _sql(f"UPDATE desktop_commands SET state = 'done' WHERE id = '{chat_id}'")
        r = await _ask(c, sid, {"idempotency_key": dkey, "phone_key_id": phone, "envelope": _env(sid, dkey)})
        assert r.status_code == 201 and r.json()["command_id"] != direct_id, r.text
        again = await _ask(c, sid, {"idempotency_key": dkey, "phone_key_id": phone, "envelope": _env(sid, dkey)})
        assert again.status_code == 201 and again.json() == r.json()


async def test_s10_limits_one_ask_in_five_seconds_and_one_waiting_ask_per_person(world, monkeypatch):
    from app.services import desktop_direct as dd

    async with _client() as c:
        _d, _a, phone, sid = await _setup(c, "d5227 mac h")
        assert (await _ask(c, sid, _body(sid, phone))).status_code == 201
        last = (await _sql(fetch=f"SELECT max(created_at) FROM desktop_commands WHERE kind = 'pair_attach' AND setup_id = '{sid}'"))[0][0]
        with monkeypatch.context() as m:
            m.setattr(dd, "_now", lambda: last + timedelta(seconds=3))  # three seconds on: past a direct ask's pause, inside a chat ask's
            r = await _ask(c, sid, _body(sid, phone))
            assert r.status_code == 429 and r.json()["error"]["code"] == "pair_attach_too_fast", r.text
        await _age(sid)
        r = await _ask(c, sid, _body(sid, phone))
        assert r.status_code == 409 and r.json()["error"]["code"] == "pair_attach_busy", "the first ask still waits: one at a time (one Touch ID window at a time on the computer)"


async def test_s11_remote_control_turned_off_takes_the_waiting_chat_asks_with_it(world):
    async with _client() as c:
        device, _a, phone, sid = await _setup(c, "d5227 mac i")
        body = _body(sid, phone)
        cid = (await _ask(c, sid, body)).json()["command_id"]
        await _delivered(cid)
        assert (await _put(c, device, cid, _answer_env(sid, body["idempotency_key"]))).status_code == 200
        assert len(await _rows(sid)) == 1
        await _remote_control_switch(c, False)
        assert await _rows(sid) == [], "no answer stays for a computer that cannot be reached"


async def test_s12_a_give_up_a_poll_and_a_put_of_one_road_touch_nothing_of_the_others_row(world):
    async with _client() as c:
        device, _a, phone, sid = await _setup(c, "d5227 mac j")
        chat = _body(sid, phone)
        chat_id = (await _ask(c, sid, chat)).json()["command_id"]
        await _delivered(chat_id)
        await _age(sid)
        dkey = str(uuid.uuid4())
        dbody = {"idempotency_key": dkey, "phone_key_id": phone, "envelope": _env(sid, dkey, kind="direct_open", session_key="direct", ct=b64(240))}
        direct_id = (await c.post(f"/api/v2/desktop/computers/{sid}/direct", json=dbody, headers=_person(OWNER))).json()["command_id"]
        await _delivered(direct_id)
        before = await _rows(sid)
        assert len(before) == 2
        # the give-up of one road does not end the other road's ask (the same person, the same computer)
        gone = await c.delete(f"/api/v2/desktop/computers/{sid}/pair-attach/{direct_id}", headers=_person(OWNER))
        assert (gone.status_code, gone.json()) == (200, {"deleted": False})
        gone = await c.delete(f"/api/v2/desktop/computers/{sid}/direct/{chat_id}", headers=_person(OWNER))
        assert (gone.status_code, gone.json()) == (200, {"deleted": False})
        assert sorted(str(r[0]) for r in await _rows(sid)) == sorted([chat_id, direct_id]), "neither give-up of the wrong road took a row"
        # a read of the other road's id is «not found» straight away — not a «ask again in a moment» that tells it exists, and no poll mark is put on it
        first = await c.get(f"/api/v2/desktop/computers/{sid}/direct/{direct_id}", headers=_person(OWNER))  # the direct road's own look: it marks the direct row polled
        assert first.status_code == 200 and first.json()["state"] == "delivered", first.text
        for _ in range(2):
            r = await _get(c, sid, direct_id)
            assert r.status_code == 404 and r.json()["error"]["code"] == "pair_attach_ask_not_found", r.text
        assert all(r[4] is None for r in await _rows(sid))
        polled = await _sql(fetch=f"SELECT command_id FROM desktop_direct_asks WHERE setup_id = '{sid}' AND polled_at IS NOT NULL")
        assert [str(r[0]) for r in polled] == [direct_id], "only the direct road's own look marked a row"
        # an answer put on the wrong road leaves the other road's row where it was
        r = await _put(c, device, direct_id, _answer_env(sid, chat["idempotency_key"]))
        assert r.status_code == 404 and r.json()["error"]["code"] == "pair_attach_ask_not_found"
        assert sorted(str(r[0]) for r in await _rows(sid)) == sorted([chat_id, direct_id])
        # each road's own give-up still works
        assert (await c.delete(f"/api/v2/desktop/computers/{sid}/pair-attach/{chat_id}", headers=_person(OWNER))).status_code in (200, 204)
        assert [str(r[0]) for r in await _rows(sid)] == [direct_id]


async def test_s13_the_payload_has_its_own_schema_and_a_waiting_ask_is_judged_stale_like_the_other_roads():
    from datetime import datetime, timezone
    from types import SimpleNamespace

    from app.services.desktop_changes import COMMAND_EXPIRY, reject_stale_commands
    from app.services.desktop_relay import PAYLOAD_SCHEMAS

    assert PAYLOAD_SCHEMAS["pair_attach"].__name__ == "PairAttachPayload" and PAYLOAD_SCHEMAS["pair_attach"] is not PAYLOAD_SCHEMAS["chat_add"]
    now = datetime.now(timezone.utc)
    old = SimpleNamespace(kind="pair_attach", created_at=now - COMMAND_EXPIRY - timedelta(seconds=1), state="queued", result_code=None, finished_at=None)
    fresh = SimpleNamespace(kind="pair_attach", created_at=now - timedelta(seconds=5), state="queued", result_code=None, finished_at=None)
    assert await reject_stale_commands(None, [old, fresh], now=now) == [fresh] and (old.state, old.result_code) == ("rejected", "expired"), "an ask that waited past 30 s is never delivered"


async def test_s14_an_ask_that_waited_past_thirty_seconds_is_never_delivered_from_the_queue(world):
    async with _client() as c:
        _d, _a, phone, sid = await _setup(c, "d5227 mac stale")
        cid = (await _ask(c, sid, _body(sid, phone))).json()["command_id"]
        await _sql(f"UPDATE desktop_commands SET created_at = now() - interval '31 seconds' WHERE id = '{cid}'")
        from app.core.database import async_session_factory
        from app.services.desktop_relay import commands_to_send

        async with async_session_factory() as s:
            sent = await commands_to_send(s, uuid.UUID(str(sid)), 0)
            await s.commit()
        assert [x.kind for x in sent if x.kind == "pair_attach"] == []
        assert tuple((await _sql(fetch=f"SELECT state, result_code FROM desktop_commands WHERE id = '{cid}'"))[0]) == ("rejected", "expired")
