"""[SID:5153 · 10b-3c] The host stream's BOX limits, measured — LOCAL · MAC, in one process, with the real `HostStreams` + `HostStreamResponse` and the registry's own fakes.

    PYTHONPATH=. python scripts/wp_box_measure.py [--out FILE.json]

  B1  one computer's box: the 9th frame is refused loudly (BoxFull), never dropped (frames put − frames drained = 0)
  B2  a burst of offers over 64 computers (a consumer drains each every 5 ms): every frame is delivered or refused by name — the count of frames that vanish is the number to read
  B3  memory of 64 open streams with frames boxed (tracemalloc bytes · process footprint) — against the 16 MiB bound
  B4  a reader that takes nothing: the real `HostStreamResponse` with a send that never completes and the REAL 10 s stall limit: seconds until the line ends with the word `write_stalled`

Fails when: a frame vanishes (B1/B2) · B3 grows by more than 16 MiB · B4 ends later than the stall limit + 1 s.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import subprocess
import sys
import time
import tracemalloc
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.routers import wp_host_stream as route  # noqa: E402
from app.services import wp_host_streams as hs  # noqa: E402
from app.services.wp_pipe import PipeLimit  # noqa: E402
from tests.test_5153_wp_guard_core import guarded, offer, ready  # noqa: E402
from tests.test_5153_wp_host_streams import CAP_H, X_ID, Wire  # noqa: E402

LIMITS = {"memory_growth_mib": 16.0, "stall_slack_s": 0.5}  # 10 s write stall + the 0.5 s sweep


def footprint_mib() -> float:
    import os

    out = subprocess.run(["footprint", "-p", str(os.getpid())], capture_output=True, text=True).stdout
    for line in out.splitlines():
        if "Footprint:" in line:
            num, unit = line.split("Footprint:")[1].split()[:2]
            f = float(num)
            return round(f / 1024 if unit.upper().startswith("K") else f * 1024 if unit.upper().startswith("G") else f, 1)
    raise RuntimeError("footprint gave no number: the memory measurement failed, so nothing is claimed")


def service():
    reg, clock = guarded()
    ready(reg)
    svc = hs.HostStreams(reg, clock=clock)
    svc.guard_apply(svc._now_ms(), set(), set())
    return reg, svc, clock


PIPE_ID = re.compile(rb'"pipe_id":\s*"([0-9a-f]{32})"')


def delivered_list(wire: Wire) -> list[bytes]:
    """the pipe ids that really went out on the (fake) connection, in order, repeats kept: parsed from the bytes the response SENT, not from what the box handed over"""
    return [bytes.fromhex(m.decode()) for m in PIPE_ID.findall(wire.body())]


def delivered(wire: Wire) -> set[bytes]:
    return set(delivered_list(wire))


async def b1() -> dict:
    reg, svc, _ = service()
    st = svc.open("comp1", "t1")
    w = Wire()
    task = asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send))
    ok_ids, refused = [], 0
    for n in range(1, 40):
        pid = offer(reg, n)
        try:
            svc.put("comp1", pid, CAP_H, X_ID)  # the door puts under the pipe's own setup id; all 39 go to one computer
            ok_ids.append(pid)
        except hs.BoxFull:
            refused += 1
            reg.cancel(pid)
    t0 = time.perf_counter()
    while len(delivered(w)) < len(ok_ids) and time.perf_counter() - t0 < 5:
        await asyncio.sleep(0.01)
    got = delivered(w)
    w.left.set()
    await asyncio.wait_for(task, 5)
    await reg.aclose()
    wire_list = delivered_list(w)
    return {"box_max": hs.BOX_MAX, "put_ok": len(ok_ids), "refused_boxfull": refused, "sent_on_the_wire": len(got), "vanished": len(set(ok_ids) - got), "not_put_but_sent": len(got - set(ok_ids)),
            "wire_repeats": len(wire_list) - len(got), "expected_split_holds": len(ok_ids) == hs.BOX_MAX and refused == 39 - hs.BOX_MAX}


async def b2() -> dict:
    reg, svc, _ = service()
    wires, tasks = [], []
    for n in range(hs.STREAMS_MAX):
        st = svc.open(f"comp{n}", f"t{n}")
        w = Wire()
        wires.append(w)
        tasks.append(asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send)))
    ok_ids: set[bytes] = set()
    ok_by_wire: dict[int, set[bytes]] = {n: set() for n in range(hs.STREAMS_MAX)}
    seen: set[bytes] = set()
    boxfull = nostream = pipelimit = 0
    stop = asyncio.Event()

    def take() -> None:
        """the computer got a frame on the wire and answers: the pipe it was told about is ended, which frees the pipe's place and the frame"""
        for w in wires:
            for pid in delivered(w) - seen:
                seen.add(pid)
                reg.cancel(pid)

    async def consume() -> None:
        while not stop.is_set():
            await asyncio.sleep(0.005)
            take()

    c = asyncio.create_task(consume())
    t0 = time.perf_counter()
    n_try = 0
    while time.perf_counter() - t0 < 5.0:
        n_try += 1
        comp = f"comp{n_try % hs.STREAMS_MAX}" if n_try % 97 else "comp_absent"
        try:
            pid = offer(reg, n_try)
        except PipeLimit:  # the pipe budget or a slot quota (SlotLimit is one): refused by name at the offer, before any frame — any other exception is a bug and stops the run
            pipelimit += 1
            await asyncio.sleep(0)
            continue
        try:
            svc.put(comp, pid, CAP_H, X_ID)
            ok_ids.add(pid)
            ok_by_wire[int(comp[4:])].add(pid)
        except hs.BoxFull:
            boxfull += 1
            reg.cancel(pid)
        except hs.NoStream:
            nostream += 1
            reg.cancel(pid)
        if n_try % 50 == 0:
            await asyncio.sleep(0)
    t1 = time.perf_counter()
    while (ok_ids - delivered_all(wires)) and time.perf_counter() - t1 < 5:  # the last frames still in the boxes go out
        await asyncio.sleep(0.01)
    stop.set()
    await c
    take()
    got = delivered_all(wires)
    for w in wires:
        w.left.set()
    await asyncio.wait_for(asyncio.gather(*tasks), 10)
    per_wire_wrong = 0
    for n, w in enumerate(wires):
        lst = delivered_list(w)
        if len(lst) != len(set(lst)) or set(lst) != ok_by_wire[n]:
            per_wire_wrong += 1
    out = {"seconds": 5, "connections_whose_frames_differ_from_what_was_put_for_them": per_wire_wrong, "offers_tried": n_try, "put_ok": len(ok_ids), "refused_boxfull": boxfull, "refused_no_stream": nostream, "refused_pipe_limit_at_offer": pipelimit,
           "sent_on_the_wire": len(got), "vanished": len(ok_ids - got), "not_put_but_sent": len(got - ok_ids)}
    await reg.aclose()
    return out


def delivered_all(wires: list) -> set[bytes]:
    out: set[bytes] = set()
    for w in wires:
        out |= delivered(w)
    return out


async def b3() -> dict:
    reg, svc, _ = service()
    import gc

    gc.collect()
    tracemalloc.start()
    base_tm, base_fp = tracemalloc.get_traced_memory()[0], footprint_mib()
    wires, tasks = [], []
    for n in range(hs.STREAMS_MAX):
        st = svc.open(f"comp{n}", f"t{n}")
        w = Wire(slow=True)
        wires.append(w)
        tasks.append(asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send)))
    k = 0
    for n in range(hs.STREAMS_MAX):
        for _ in range(4):  # 64 × 4 = 256 = the registry's own pipe budget (a box can hold at most 256 frames in the whole process)
            k += 1
            svc.put(f"comp{n}", offer(reg, k), CAP_H, X_ID)
    await asyncio.sleep(0.5)
    cur_tm, fp = tracemalloc.get_traced_memory()[0], footprint_mib()
    out = {"streams": svc.snapshot()["streams"], "boxed_frames": svc.snapshot()["boxed"], "traced_growth_kib": round((cur_tm - base_tm) / 1024, 1),
           "per_stream_kib": round((cur_tm - base_tm) / 1024 / hs.STREAMS_MAX, 2), "footprint_growth_mib": round(fp - base_fp, 1),
           "upper_bound_of_all_boxed_frames_kib": round(256 * hs.FRAME_MAX / 1024, 1)}
    tracemalloc.stop()
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await reg.aclose()
    return out


async def b4() -> dict:
    reg, svc, _ = service()
    tasks = []
    for n in range(hs.STREAMS_MAX):
        st = svc.open(f"comp{n}", f"t{n}")
        w = Wire(slow=True)
        tasks.append(asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send)))
    t0 = time.perf_counter()
    await asyncio.wait_for(asyncio.gather(*tasks), 30)
    took = time.perf_counter() - t0
    out = {"stall_limit_s": route.WRITE_STALL_S, "seconds_until_all_64_lines_ended": round(took, 2), "_raw_seconds": took, "closed_words": dict(svc.closed_words), "streams_left": svc.snapshot()["streams"]}
    await reg.aclose()
    return out


async def main(out_path: str | None) -> None:
    out = {"where": "LOCAL · MAC (one process; fake clock for the registry, real clock for the 10 s stall)", "limits": LIMITS}
    out["B1_one_box"] = await b1()
    out["B2_burst"] = await b2()
    out["B3_memory_64_streams"] = await b3()
    out["B4_reader_that_takes_nothing"] = await b4()
    fails = []
    for k in ("B1_one_box", "B2_burst"):
        if out[k]["vanished"] or out[k]["not_put_but_sent"]:
            fails.append(f"{k}: a frame vanished or an unknown one was sent")
    if out["B1_one_box"]["wire_repeats"] or not out["B1_one_box"]["expected_split_holds"]:
        fails.append("B1: not 8 accepted and 31 refused, or a frame went out twice")
    if out["B2_burst"]["connections_whose_frames_differ_from_what_was_put_for_them"] or out["B2_burst"]["put_ok"] <= 0:
        fails.append("B2: a connection's frames differ from what was put for it (or nothing was put)")
    if out["B3_memory_64_streams"]["footprint_growth_mib"] > LIMITS["memory_growth_mib"]:
        fails.append("memory growth over the bound")
    b4r = out["B4_reader_that_takes_nothing"]
    if b4r.pop("_raw_seconds") > b4r["stall_limit_s"] + LIMITS["stall_slack_s"]:  # (the raw time, not the rounded one)
        fails.append("the stall close came late")
    if b4r["closed_words"] != {"write_stalled": hs.STREAMS_MAX} or b4r["streams_left"] != 0:
        fails.append("the 64 lines did not all end with the word write_stalled and leave no stream")
    out["verdict"] = "FAIL: " + "; ".join(fails) if fails else "pass"
    print(json.dumps(out, indent=1), flush=True)
    if out_path:
        Path(out_path).write_text(json.dumps(out, indent=1))
    if fails:
        sys.exit(1)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out")
    asyncio.run(main(ap.parse_args().out))
