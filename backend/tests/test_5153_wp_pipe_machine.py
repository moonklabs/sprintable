"""[SID:5153 AC0 · server line 1] The server's pipe state machine (app/services/wp_pipe.py) against the SAME files the phone-repository
model reads: the table (`app/services/wp-pipe-state-table.json`, the same bytes as sprintable-mobile `contracts/wp-pipe-state-table.json`)
and the scenarios (`contracts/wp-pipe-scenarios.json`, the same bytes there). Both repos pin the sha256 of both files, so an edit on one
side only is RED.

Groups: the pinned bytes · every scenario step by step (state · outputs · the counters at the end) · the table is complete (a cell exists
exactly where the event can happen · a closing cell releases and turns the timer off) · the time rule (the offer window is over at D+1 · the
paired silence and the stall act at D · an event at exactly D arrived first · the limit that was over FIRST wins, the stall on the same ms) ·
unreachable events throw · the clock goes forward only · after CLOSED nothing is looked at · a release happens exactly once · a random walk
keeps the counters equal to the sum of what the open pipes hold.
"""

import hashlib
import json
import random
from pathlib import Path

import pytest

from app.services.wp_pipe import Counters, PipeLimit, PipeMachine, PipeModelError, TABLE_FILE, limits, table

SCENARIOS_FILE = Path(__file__).resolve().parents[2] / "contracts" / "wp-pipe-scenarios.json"
SCENARIOS = json.loads(SCENARIOS_FILE.read_text(encoding="utf-8"))["scenarios"]
L = limits()


def test_the_shared_files_are_the_ones_pinned_in_both_repos():
    assert hashlib.sha256(TABLE_FILE.read_bytes()).hexdigest() == "6ba58585aa6fb3d3d0250ec275778b89a6a48e2da596d7a0cf29126e68d367fa"
    assert hashlib.sha256(SCENARIOS_FILE.read_bytes()).hexdigest() == "0cac6d95337b3b14970081c85b3fdb1548756eed011d48b00dfebd2bf6e67d2e"


@pytest.mark.parametrize("sc", SCENARIOS, ids=[s["name"][:70] for s in SCENARIOS])
def test_every_scenario_step_by_step(sc):
    c = Counters()
    p = PipeMachine(c, sc.get("start", 0))
    for i, st in enumerate(sc["steps"]):
        r = p.tick(st["at"]) if st["ev"] == "tick" else p.step(st["ev"], st.get("at"))
        assert (r.state, list(r.out)) == (st["state"], st["out"]), f"step {i + 1} ({st['ev']})"
    assert c.as_dict() == sc["end"]


def test_the_scenarios_are_the_28_of_the_shared_file():
    assert len(SCENARIOS) == 28


def test_a_cell_exists_exactly_where_the_event_can_happen_and_a_closing_cell_gives_everything_back():
    t = table()
    events = [e for e in t["events"] if e != "late"]
    for s in t["states"]:
        for e in events:
            gone = e in t["unreachable"].get(s, [])
            assert (e in t["table"][s]) == (not gone), f"{s} x {e}"
        for e, cell in t["table"][s].items():
            if s == "CLOSED":  # the closed row answers late events and changes nothing
                assert cell["next"] == "CLOSED" and "release_all" not in cell["out"] and cell["delta"] == {}, f"{s} x {e}"
                continue
            assert (cell["next"] == "CLOSED") == ("release_all" in cell["out"]), f"{s} x {e}"
            assert (cell["timer"] == "off") == (cell["next"] == "CLOSED"), f"{s} x {e}"


def _paired(c: Counters, at: int = 0) -> PipeMachine:
    p = PipeMachine(c, at)
    p.step("connect_a", at)
    p.step("connect_h", at)
    return p


def test_the_offer_window_is_over_at_d_plus_1_the_paired_silence_and_the_stall_act_at_d():
    d_o, d_s, d_st = L["offeredHalfTimeoutMs"], L["pairedSilenceMs"], L["stalledMs"]
    p = PipeMachine(Counters())
    assert p.tick(d_o).state == "OFFERED" and p.tick(d_o + 1).state == "CLOSED"
    p = PipeMachine(Counters())
    p.step("connect_a", d_o)  # a first side at exactly D still counts
    assert p.tick(d_o).state == "HALF" and p.tick(d_o + 1).state == "CLOSED"
    p = _paired(Counters(), 2)
    assert p.tick(2 + d_s - 1).state == "PAIRED" and p.tick(2 + d_s).state == "CLOSED"
    p = _paired(Counters())
    p.step("buffer_over", 1000)
    p.step("bytes", 100_000)
    assert p.tick(1000 + d_st - 1).state == "PAIRED"
    r = p.tick(1000 + d_st)
    assert r.state == "CLOSED" and "log:stalled" in r.out


def test_an_event_at_exactly_d_arrived_first_and_one_ms_later_finds_the_pipe_closed():
    c = Counters()
    p = _paired(c)
    assert p.step("bytes", L["pairedSilenceMs"]).state == "PAIRED"  # at exactly D: arrived first, the limit moves to 2 D
    r = p.step("bytes", 2 * L["pairedSilenceMs"] + 1)
    assert r.state == "CLOSED" and "release_all" in r.out  # the limit came first, the byte is not read
    assert c.as_dict() == {"pipes": 0, "half": 0, "buffers": 0, "timers": 0}


def test_the_limit_that_was_over_first_wins_and_the_stall_only_on_the_same_ms():
    p = _paired(Counters())
    p.step("buffer_over", 1000)  # stall at 121,000 · the silence limit (from 0) is over at 120,000
    r = p.tick(130_000)
    assert r.state == "CLOSED" and "log:stalled" not in r.out
    p = _paired(Counters(), 2)
    p.step("buffer_over", 2)  # both over at 120,002: the stall wins
    assert "log:stalled" in p.tick(120_002).out


def test_bytes_and_drained_before_paired_do_not_exist_and_a_refused_event_changes_nothing():
    for ev in ("bytes", "buffer_drained"):
        c = Counters()
        p = PipeMachine(c)
        with pytest.raises(PipeModelError, match="unreachable"):
            p.step(ev, 1)
        p.step("connect_a", 2)
        with pytest.raises(PipeModelError, match="unreachable"):
            p.step(ev, 3)
        assert c.as_dict() == {"pipes": 1, "half": 1, "buffers": 0, "timers": 1}


def test_the_clock_goes_forward_only_in_whole_milliseconds_and_never_near_the_top_of_the_safe_range():
    for bad in (-1, 0.5, 2**53 - 1, 2**53 - 1 - L["pairedSilenceMs"], True):
        with pytest.raises(PipeModelError):
            PipeMachine(Counters(), bad)  # type: ignore[arg-type]
    p = _paired(Counters(), 100)
    for bad_t in (99, 100.5):
        with pytest.raises(PipeModelError):
            p.tick(bad_t)  # type: ignore[arg-type]
    with pytest.raises(PipeModelError):
        p.step("bytes", 99)


def test_after_closed_nothing_is_looked_at_not_even_the_clock_and_the_release_happens_once():
    c = Counters()
    p = _paired(c, 5000)
    assert p.step("peer_drop", 6000).state == "CLOSED"
    assert p.tick(10).state == "CLOSED" and p.tick(10).out == ()
    assert p.step("connect_a", 1).out == ("close_zero_bytes",)
    for ev in ("timeout", "buffer_stalled", "drop_device", "process_restart", "peer_drop", "late", "bytes", "buffer_drained"):
        p.step(ev)
    assert p.release_count == 1 and c.as_dict() == {"pipes": 0, "half": 0, "buffers": 0, "timers": 0}
    assert p.holds == {"pipe": False, "half": False, "buffers": False, "timer": False} and p.next_due_ms is None


def test_the_next_due_time_is_the_first_ms_a_tick_would_close_the_pipe():
    p = PipeMachine(Counters())
    assert p.next_due_ms == L["offeredHalfTimeoutMs"] + 1
    q = _paired(Counters())
    assert q.next_due_ms == L["pairedSilenceMs"]
    q.step("buffer_over", 10)
    q.step("bytes", 100_000)
    assert q.next_due_ms == 10 + L["stalledMs"]  # the stall comes before the pushed silence limit
    for machine in (p, q):  # the tick at exactly that ms closes it, one ms before does not
        due = machine.next_due_ms
        assert due is not None
        assert machine.tick(due - 1).state != "CLOSED" and machine.tick(due).state == "CLOSED"


def test_the_pipe_budget_is_enforced_and_a_full_half_budget_rejects_a_connect():
    c = Counters()
    pipes = [PipeMachine(c) for _ in range(L["pipes"])]
    with pytest.raises(PipeLimit):
        PipeMachine(c)
    assert c.pipes == L["pipes"]
    for p in pipes[: L["half"]]:
        assert p.step("connect_a", 1).state == "HALF"
    assert c.half == L["half"]
    r = pipes[L["half"]].step("connect_a", 1)  # the 65th half-open pipe: the connect is rejected, nothing changes
    assert r.state == "OFFERED" and r.out == ("close_zero_bytes",)
    assert c.half == L["half"]


def test_a_random_walk_keeps_the_counters_equal_to_what_the_open_pipes_hold():
    rnd = random.Random(5153)
    events = [e for e in table()["events"] if e != "late"] + ["late"]
    c = Counters()
    pipes: list[PipeMachine] = []
    now = 0
    for _ in range(4000):
        now += rnd.choice([0, 1, 7, 999, 30_000])
        if rnd.random() < 0.08 and c.pipes < L["pipes"]:
            pipes.append(PipeMachine(c, now))
        if not pipes:
            continue
        p = rnd.choice(pipes)
        ev = rnd.choice(events)
        try:
            if ev == "late" and p.state != "CLOSED":
                continue
            p.tick(now) if rnd.random() < 0.3 else p.step(ev, now)
        except PipeModelError:
            continue
        open_ = [q for q in pipes if not q.closed]
        assert c.pipes == len(open_) and c.timers == len(open_)
        assert c.half == sum(1 for q in open_ if q.holds["half"]) and c.buffers == sum(1 for q in open_ if q.holds["buffers"])
        assert all(q.release_count <= 1 for q in pipes)


def test_the_result_names_the_event_the_machine_applied_a_limit_that_came_first_included():
    p = _paired(Counters())
    assert p.step("bytes", 5).event == "bytes"
    assert p.step("bytes", 5 + L["pairedSilenceMs"] + 1).event == "timeout"  # the limit came first: the byte was not read
    q = PipeMachine(Counters())
    assert q.step("connect_a", 1).event == "connect_a"
    s_ = _paired(Counters())
    s_.step("bytes", 10)
    s_.step("buffer_over", 10)
    assert s_.tick(10 + L["stalledMs"]).event == "buffer_stalled"
