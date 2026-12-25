"""story 5245 (PO 12-25) — the room says WHAT the agent is doing right now, from what its own computer reports; and the «who is working» line of an agent a desktop host runs follows that computer.

Server half. The report carries `doing` {word, rooms}: ONE closed word the app chose from the kind of tool / item (never a name, an argument, a file or a text) and the rooms whose message started the turn.
The session row keeps it (migration 0528) — overwritten each report, never a history; `GET /working` and the participant-scoped `conversation.working` event put it on the line of THAT room only.
Red when:
 · a room the report did not name (or one the agent is not in · or of another organization) shows the word — the rooms are the only way a word reaches a person
 · the word rides on `desktop.session_changed` (it goes to everyone who has a DM with the agent and must carry nothing of the session)
 · a word outside the closed list · extra keys (a tool name) · a word on a state that is not working / waiting_input · no room · too many rooms is accepted
 · a report without `doing` leaves the old word; an idle report leaves it; the row keeps a history
 · the line of a host-run agent stays after its computer said the turn ended — or goes though a message was handed over after that report — or a bare agent (no host) / a silent computer changes
"""
from __future__ import annotations

import asyncio
import json
import uuid
from datetime import datetime, timezone

import pytest

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    ORG,
    OWNER,
    OWNER_TM,
    PLAIN,
    PROJ,
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _person,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4529_desktop_relay_realdb import _device, _tok
from tests.test_4533_agent_permissions_realdb import _plain_member

pytestmark = pytest.mark.anyio

WORDS = ["read", "edit", "run", "search", "web", "think", "write", "ask", "tool"]


@pytest.fixture(autouse=True)
async def _remote_control_on_and_clean_presence(world):
    from app.services import chat_presence

    await _sql(f"UPDATE organizations SET remote_control_enabled_at = now() WHERE id = '{ORG}'")
    chat_presence._working_store.clear()
    yield
    chat_presence._working_store.clear()


def _now():
    return datetime.now(timezone.utc)


async def _room(*members) -> str:
    conv = str(uuid.uuid4())
    await _sql(f"INSERT INTO conversations (id, org_id, project_id, type, status, free_response) VALUES ('{conv}','{ORG}','{PROJ}','dm','open',false)",
               *[f"INSERT INTO conversation_participants (id, conversation_id, member_id) VALUES (gen_random_uuid(),'{conv}','{m}')" for m in members])
    return conv


async def _scene(c, name):
    """a device with one agent · the agent runs on a HOST (a live stream row of kind host) · room r1 (owner + agent) · room r2 (owner + plain person + agent) · room r3 (owner only: the agent is NOT in it)"""
    device = await _device(c, name)
    agent = device["agents"][0]["member_id"]
    plain = await _plain_member()
    await _sql(f"INSERT INTO project_access (id,project_id,member_id,permission) VALUES (gen_random_uuid(),'{PROJ}','{plain}','granted')")
    await _host_stream(agent)
    return device, agent, plain, await _room(OWNER_TM, agent), await _room(OWNER_TM, plain, agent), await _room(OWNER_TM)


async def _host_stream(agent):
    await _sql(f"INSERT INTO agent_gateway_sessions (id, agent_id, connected_at, last_seen_at, last_ack_seq, client_kind) VALUES (gen_random_uuid(),'{agent}',now(),now(),0,'host')")


async def _report(c, device, agent, state, seq, *, key="s-1", doing=None, expect=200):
    body = {"report_seq": seq, "agent_member_id": agent, "runtime": "claude", "state": state, "at": _now().isoformat()}
    if doing is not None:
        body["doing"] = doing
    r = await c.post(f"/api/v2/desktop/relay/sessions/{key}/state", headers=_tok(device["device_token"]), json=body)
    assert r.status_code == expect, r.text
    return r


async def _working(c, room, who=OWNER) -> list[dict]:
    r = await c.get(f"/api/v2/conversations/{room}/working", headers=_person(who))
    assert r.status_code == 200, r.text
    return r.json()["data"]


async def _set_working(room, agent):
    from app.services import chat_presence

    await chat_presence.set_working(str(room), str(agent))


async def _columns(device, key="s-1"):
    return await _sql(fetch=f"SELECT doing_word, doing_rooms FROM desktop_sessions WHERE setup_id = '{device['setup_id']}' AND session_key = '{key}'")


async def _rows(device):
    return (await _sql(fetch=f"SELECT count(*) FROM desktop_sessions WHERE setup_id = '{device['setup_id']}'"))[0][0]


# ── pure: the closed list and the states are one thing in every place that holds them ──────────────────────────────────────────
def test_the_closed_words_and_states_are_the_same_in_the_model_the_migration_the_report_and_the_reader():
    import pathlib
    import re
    import typing

    from app.models.desktop_relay import SESSION_DOING_WORDS
    from app.services import desktop_relay, session_doing

    assert list(SESSION_DOING_WORDS) == WORDS
    assert list(typing.get_args(desktop_relay.SessionDoing.model_fields["word"].annotation)) == WORDS
    mig = (pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0528_desktop_session_doing.py").read_text(encoding="utf-8")
    assert re.findall(r"doing_word IN \(([^)]*)\)", mig) == ["'" + "','".join(WORDS) + "'"]
    # the CHECK that holds the pair is one text in the model and in the migration
    from app.models.desktop_relay import DesktopSession

    model_rule = next(c.sqltext.text for c in DesktopSession.__table__.constraints if getattr(c, "name", None) == "ck_desktop_sessions_doing_all_or_none")
    assert f'"{model_rule}"' in mig and "jsonb_typeof(doing_rooms) = 'array'" in model_rule
    assert session_doing._DOING_STATES == desktop_relay.DOING_STATES
    assert session_doing._TURN_ACTIVE_STATES == desktop_relay.TURN_ACTIVE_STATES


# ── 1 · the word reaches the rooms the turn started in — and no other ─────────────────────────────────────────────────────────
async def test_01_the_word_is_on_the_line_of_the_named_room_only(world):
    async with _client() as c:
        device, agent, plain, r1, r2, _r3 = await _scene(c, "d5245 a")
        await _set_working(r1, agent)
        await _set_working(r2, agent)
        await _report(c, device, agent, "working", 1, doing={"word": "read", "rooms": [r1]})
        assert await _columns(device) == [("read", [r1])]
        (line,) = await _working(c, r1)
        assert line["member_id"] == agent and line["doing"] == "read" and line["host_run"] is True
        (other,) = await _working(c, r2, who=PLAIN)  # the same agent, working in ANOTHER room (a person who is only in that room)
        assert other["member_id"] == agent and "doing" not in other, "the word reached a room the turn did not start in"


async def test_02_each_report_overwrites_it_and_the_row_keeps_no_history(world):
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 b")
        await _set_working(r1, agent)
        for seq, word in enumerate(["read", "edit", "run"], start=1):
            await _report(c, device, agent, "working", seq, doing={"word": word, "rooms": [r1]})
            assert [l.get("doing") for l in await _working(c, r1)] == [word]
        assert await _rows(device) == 1 and await _columns(device) == [("run", [r1])]


async def test_03_a_report_without_it_or_an_idle_one_clears_it(world):
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 c")
        await _set_working(r1, agent)
        await _report(c, device, agent, "working", 1, doing={"word": "edit", "rooms": [r1]})
        await _report(c, device, agent, "working", 2)  # the turn goes on, nothing said (an older app · a step with no word)
        assert await _columns(device) == [(None, None)]
        (line,) = await _working(c, r1)
        assert "doing" not in line and line["member_id"] == agent  # the line stays (a turn is going) — only the word is gone
        await _report(c, device, agent, "working", 3, doing={"word": "run", "rooms": [r1]})
        await _report(c, device, agent, "idle", 4)
        assert await _columns(device) == [(None, None)]


async def test_04_only_rooms_the_agent_is_in_count(world):
    async with _client() as c:
        device, agent, _p, r1, _r2, r3 = await _scene(c, "d5245 d")
        foreign = str(uuid.uuid4())  # a room that does not exist
        await _report(c, device, agent, "working", 1, doing={"word": "read", "rooms": [r3, foreign, r1, r1]})
        assert await _columns(device) == [("read", [r1])]  # the agent is not in r3 · nothing named foreign · r1 once
        await _report(c, device, agent, "working", 2, doing={"word": "read", "rooms": [r3, foreign]})
        assert await _columns(device) == [(None, None)], "a word with no room it may be shown in was kept"


@pytest.mark.parametrize("doing, state", [
    ({"word": "Read", "rooms": ["R1"]}, "working"),                        # not the closed list (case)
    ({"word": "Bash", "rooms": ["R1"]}, "working"),                        # a tool name
    ({"word": "mcp__x__y", "rooms": ["R1"]}, "working"),
    ({"word": "read", "rooms": ["R1"], "tool": "Bash"}, "working"),        # a key that is not the word and the rooms
    ({"word": "read", "rooms": ["R1"], "command": "ls"}, "working"),
    ({"word": "read", "rooms": []}, "working"),                            # no room
    ({"word": "read", "rooms": ["R1"] * 9}, "working"),                    # more rooms than the cap
    ({"word": "read", "rooms": ["not-a-uuid"]}, "working"),
    ({"word": "read", "rooms": ["R1"]}, "idle"),                           # a state that carries none
    ({"word": "read", "rooms": ["R1"]}, "stopped"),
    ({"word": "read", "rooms": ["R1"]}, "error"),
    ({"word": "read"}, "working"),                                         # no rooms key
    ("read", "working"),                                                   # not an object
])
async def test_05_a_shape_that_is_not_the_contract_is_refused(world, doing, state):
    async with _client() as c:
        device, agent, _p, r1, *_ = await _scene(c, "d5245 e")
        if isinstance(doing, dict):
            doing = {k: ([r1] * 9 if v == ["R1"] * 9 else [r1] if v == ["R1"] else v) for k, v in doing.items()}
        await _report(c, device, agent, state, 1, doing=doing, expect=422)
        assert await _rows(device) == 0, "a refused report left a row"


@pytest.mark.parametrize("word", WORDS)
async def test_06_every_word_of_the_list_is_taken(world, word):
    async with _client() as c:
        device, agent, _p, r1, *_ = await _scene(c, f"d5245 f{WORDS.index(word)}")
        await _report(c, device, agent, "waiting_input" if word == "ask" else "working", 1, doing={"word": word, "rooms": [r1]})
        assert await _columns(device) == [(word, [r1])]


# ── 2 · what goes out on the wire ──────────────────────────────────────────────────────────────────────────────────────────────
async def _until(cond, what, seconds=5.0):
    for _ in range(int(seconds * 20)):
        if cond():
            return
        await asyncio.sleep(0.05)
    raise AssertionError(what)


async def test_07_the_word_never_rides_on_the_nudge_and_the_participant_scoped_event_tells_only_that_room(world, monkeypatch):
    from app.routers import events

    pushed: list[tuple[str, dict]] = []
    told: list[tuple[str, dict, set | None]] = []
    monkeypatch.setattr(events, "_push_to_agent", lambda who, payload, *a, **k: pushed.append((str(who), dict(payload))))

    async def _tell(org_id, event_type, data, *, member_ids=None):
        told.append((event_type, data, set(member_ids) if member_ids is not None else None))

    monkeypatch.setattr(events, "push_to_org_members", _tell)
    async with _client() as c:
        device, agent, plain, r1, r2, _r3 = await _scene(c, "d5245 g")
        await _set_working(r1, agent)
        await _set_working(r2, agent)
        await _report(c, device, agent, "working", 1, doing={"word": "run", "rooms": [r1]})
        await _until(lambda: any(t[0] == "conversation.working" and t[1].get("conversation_id") == r1 for t in told), "the room was not told")
        # the nudge: whoever holds a DM with the agent — body-less, as it always was
        nudges = [p for _w, p in pushed if p.get("event_type") == "desktop.session_changed"]
        assert nudges and all(set(p) == {"event_type", "agent_member_id"} for p in nudges), nudges
        assert "run" not in json.dumps(pushed) and "doing" not in json.dumps(pushed), "the word rode on a nudge that goes outside the room"
        # the event: only that room's participants, the word only on that room's line
        event = [t for t in told if t[0] == "conversation.working" and t[1]["conversation_id"] == r1][-1]
        assert event[2] == {str(OWNER_TM), agent}, event[2]  # (the participants of r1: the owner and the agent — not the plain person of r2)
        assert [l.get("doing") for l in event[1]["working"]] == ["run"]
        assert not [t for t in told if t[1].get("conversation_id") == r2 and any("doing" in l for l in t[1]["working"])], "the other room's event carries the word"


async def test_08_a_word_that_ends_is_told_to_the_rooms_it_was_in(world, monkeypatch):
    from app.routers import events

    told: list[tuple[str, dict]] = []

    async def _tell(org_id, event_type, data, *, member_ids=None):
        told.append((event_type, data))

    monkeypatch.setattr(events, "push_to_org_members", _tell)
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 h")
        await _set_working(r1, agent)
        await _report(c, device, agent, "working", 1, doing={"word": "read", "rooms": [r1]})
        await _until(lambda: any(t[0] == "conversation.working" for t in told), "the first word was not told")
        told.clear()
        await _report(c, device, agent, "idle", 2)  # the turn ended — the room's working list must be re-sent without the line
        mine = lambda: [t[1] for t in told if t[0] == "conversation.working" and t[1]["conversation_id"] == r1]  # noqa: E731
        await _until(lambda: any(e["working"] == [] for e in mine()), f"the end of the turn was not told to the room (told: {mine()})")


# ── 3 · the line follows the computer ─────────────────────────────────────────────────────────────────────────────────────────
async def test_09_a_turn_that_ended_takes_the_line_with_it_and_a_message_handed_over_after_it_brings_it_back(world):
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 i")
        await _set_working(r1, agent)           # a message was handed to the agent …
        assert len(await _working(c, r1)) == 1  # … and no session word yet: the line shows (the delivery's own line)
        await _report(c, device, agent, "working", 1)
        assert len(await _working(c, r1)) == 1
        await asyncio.sleep(0.02)
        await _report(c, device, agent, "idle", 2)  # the computer says the turn ended (no answer was posted)
        assert await _working(c, r1) == [], "the line of a turn that ended stayed"
        await asyncio.sleep(0.02)
        await _set_working(r1, agent)           # a NEW message, handed over after that report
        assert len(await _working(c, r1)) == 1, "a message handed over after the report was hidden"


async def test_10_a_bare_agent_and_a_silent_computer_keep_the_line_as_it_was(world):
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 j")
        await _set_working(r1, agent)
        await _report(c, device, agent, "idle", 1)
        await asyncio.sleep(0.02)
        await _set_working(r1, agent)
        await asyncio.sleep(0.02)
        await _report(c, device, agent, "idle", 2)
        assert await _working(c, r1) == []
        # (a) not run by a host (an MCP-only agent · a webhook): the delivery basis, whatever a session said
        await _sql(f"DELETE FROM agent_gateway_sessions WHERE agent_id = '{agent}'")
        (line,) = await _working(c, r1)
        assert line["host_run"] is False and "doing" not in line
        # (b) a host again, but the computer went silent: nothing to follow
        await _host_stream(agent)
        await _sql(f"UPDATE desktop_device_tokens SET last_used_at = now() - interval '2 hours', last_heard_at = now() - interval '2 hours', last_presence_at = NULL WHERE setup_id = '{device['setup_id']}'")
        assert len(await _working(c, r1)) == 1, "a silent computer made a line vanish"


async def test_11_the_snapshot_carries_it_too_and_a_dropped_session_holds_none(world):
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 k")
        await _set_working(r1, agent)
        body = {"report_seq": 1, "sessions": [{"session_key": "s-1", "agent_member_id": agent, "runtime": "claude", "state": "working", "at": _now().isoformat(),
                                               "doing": {"word": "search", "rooms": [r1]}}]}
        r = await c.put("/api/v2/desktop/relay/sessions", headers=_tok(device["device_token"]), json=body)
        assert r.status_code == 200, r.text
        assert await _columns(device) == [("search", [r1])]
        assert [l.get("doing") for l in await _working(c, r1)] == ["search"]
        r = await c.put("/api/v2/desktop/relay/sessions", headers=_tok(device["device_token"]), json={"report_seq": 2, "sessions": []})
        assert r.status_code == 200, r.text
        assert await _columns(device) == [(None, None)], "a dropped session kept its word"
        assert [l.get("doing") for l in await _working(c, r1)] == [None]  # (the line of a delivery stays as it was — no live session to follow)


async def test_12_an_older_app_that_never_sends_it_changes_nothing(world):
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 l")
        await _set_working(r1, agent)
        await _report(c, device, agent, "working", 1)
        (line,) = await _working(c, r1)
        assert set(line) <= {"member_id", "state", "updated_at", "host_run"}, line  # no new key unless a word stands


async def test_13_a_word_on_a_row_whose_state_carries_none_is_not_shown(world):
    """the writer clears the word whenever the state is not working · waiting_input — the reader must hold the same line by itself (a row written by anything else: a repair · a later writer)"""
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 m")
        await _set_working(r1, agent)
        await _report(c, device, agent, "waiting_permission", 1)  # a turn is going, so the line stays
        await _sql(f"UPDATE desktop_sessions SET doing_word = 'read', doing_rooms = '[\"{r1}\"]'::jsonb WHERE setup_id = '{device['setup_id']}'")
        (line,) = await _working(c, r1)
        assert line["member_id"] == agent and "doing" not in line, line
        await _sql(f"UPDATE desktop_sessions SET state = 'working' WHERE setup_id = '{device['setup_id']}'")
        assert [l.get("doing") for l in await _working(c, r1)] == ["read"]  # the same row, a state that carries it: shown


# ── codex 01a2ad05 (PR 6477 @ ddd90a5a) — a turn that ends tells the rooms whose line goes · the rooms column is a real list ──────────────
async def _told(monkeypatch):
    from app.routers import events

    told: list[dict] = []

    async def _tell(org_id, event_type, data, *, member_ids=None):
        if event_type == "conversation.working":
            told.append(data)

    monkeypatch.setattr(events, "push_to_org_members", _tell)
    return told


async def test_14_a_turn_that_ends_with_no_word_ever_said_still_tells_the_room(world, monkeypatch):
    told = await _told(monkeypatch)
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 n")
        await _set_working(r1, agent)  # a delivery's line — the app never said a word (an older app)
        await _report(c, device, agent, "working", 1)
        await asyncio.sleep(0.3)
        told.clear()
        await _report(c, device, agent, "idle", 2)
        await _until(lambda: any(e["conversation_id"] == r1 and e["working"] == [] for e in told), f"the room was not told the line is gone: {told}")


async def test_15_a_snapshot_that_says_idle_tells_the_room_and_one_that_drops_the_session_leaves_the_line_as_the_delivery_made_it(world, monkeypatch):
    told = await _told(monkeypatch)
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 o")
        await _set_working(r1, agent)
        await _report(c, device, agent, "working", 1)
        await asyncio.sleep(0.3)
        told.clear()
        row = {"session_key": "s-1", "agent_member_id": agent, "runtime": "claude", "state": "idle", "at": _now().isoformat()}
        r = await c.put("/api/v2/desktop/relay/sessions", headers=_tok(device["device_token"]), json={"report_seq": 2, "sessions": [row]})
        assert r.status_code == 200, r.text
        await _until(lambda: any(e["conversation_id"] == r1 and e["working"] == [] for e in told), f"the room was not told the line is gone: {told}")
        assert await _working(c, r1) == []
        # a snapshot that no longer holds the session: it is stopped, nothing governs the line any more — the read and the event say the same (the delivery basis, as for any agent with no live session)
        await _set_working(r1, agent)
        r = await c.put("/api/v2/desktop/relay/sessions", headers=_tok(device["device_token"]), json={"report_seq": 3, "sessions": []})
        assert r.status_code == 200, r.text
        assert [l["member_id"] for l in await _working(c, r1)] == [agent]


async def test_16_a_first_report_of_idle_tells_the_room_whose_line_it_hides_and_one_with_no_line_tells_nobody(world, monkeypatch):
    told = await _told(monkeypatch)
    async with _client() as c:
        device, agent, _p, r1, r2, _r3 = await _scene(c, "d5245 p")
        await _set_working(r1, agent)  # a delivery's line, the session never reported before (codex 01a2ad2d)
        await asyncio.sleep(0.3)
        told.clear()
        await _report(c, device, agent, "idle", 1)
        await _until(lambda: any(e["conversation_id"] == r1 and e["working"] == [] for e in told), f"the room was not told: {told}")
        assert await _working(c, r1) == []
        # the hidden line is still in the presence store until a reply or its time limit — a report that follows may tell its room again (idempotent: the list it carries is the same). With no line in the store at all, nobody is told:
        from app.services import chat_presence

        await chat_presence.clear_working(r1, agent)
        told.clear()
        await _report(c, device, agent, "idle", 2)
        await asyncio.sleep(0.6)
        assert told == [], told


async def test_18_a_stopped_report_tells_nobody_the_line_stays_as_the_delivery_made_it(world, monkeypatch):
    told = await _told(monkeypatch)
    async with _client() as c:
        device, agent, _p, r1, _r2, _r3 = await _scene(c, "d5245 r")
        await _set_working(r1, agent)
        await _report(c, device, agent, "working", 1)
        await asyncio.sleep(0.3)
        told.clear()
        await _report(c, device, agent, "stopped", 2)
        await asyncio.sleep(0.6)
        assert [e for e in told if e["conversation_id"] == r1] == [], "a stopped session changes no line, the room was told"
        assert [l["member_id"] for l in await _working(c, r1)] == [agent]


async def test_19_the_rooms_an_agent_has_a_line_in_are_the_live_ones_only(world):
    from app.services import chat_presence

    a, r_live, r_old = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    await chat_presence.set_working(r_live, a)
    await chat_presence.set_working(r_old, a)
    chat_presence._working_store[r_old][a].updated_at -= chat_presence._TTL_SEC + 5
    assert await chat_presence.working_rooms_of(a) == [r_live]
    assert await chat_presence.working_rooms_of(str(uuid.uuid4())) == []


@pytest.mark.parametrize("word, rooms", [("'read'", "'null'::jsonb"), ("'read'", "'[]'::jsonb"), ("'read'", "'{}'::jsonb"), ("NULL", "'null'::jsonb"), ("'read'", "'[1,2,3,4,5,6,7,8,9]'::jsonb")])
async def test_17_the_column_pair_refuses_a_rooms_value_that_is_not_a_list_of_one_to_eight(world, word, rooms):
    async with _client() as c:
        device, agent, *_ = await _scene(c, "d5245 q")
        await _report(c, device, agent, "working", 1)
        with pytest.raises(Exception, match="ck_desktop_sessions_doing"):
            await _sql(f"UPDATE desktop_sessions SET doing_word = {word}, doing_rooms = {rooms} WHERE setup_id = '{device['setup_id']}'")
        await _sql(f"UPDATE desktop_sessions SET doing_word = 'read', doing_rooms = '[\"{uuid.uuid4()}\"]'::jsonb WHERE setup_id = '{device['setup_id']}'")  # a real list is taken
