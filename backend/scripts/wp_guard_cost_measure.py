"""[SID:5153 · 10b-3c] What the pipe guard's ONE statement costs the database — measured on a disposable Postgres (a migrated schema with its real indexes), LOCAL · MAC.

    (run inside scripts/disposable_pg.sh with DATABASE_URL pointing at it, after `alembic upgrade heads`)
    python scripts/wp_guard_cost_measure.py [--rows 50000] [--pipes 256] [--streams 64] [--runs 300] [--out FILE.json]

The tables are filled with SYNTHETIC rows (counts only — no real id, name or time is read from anywhere): `--rows` rows in each of users · org_members · desktop_setups ·
desktop_device_tokens · remote_devices · remote_device_pairings (and rows/10 organizations); the `--pipes` live pipes and `--streams` host streams are drawn from them, every condition
of the statement true. The tables are ANALYZEd (what autovacuum does in a running server). Foreign keys and triggers are off while seeding (session_replication_role = replica): the
statement joins on ids, not on constraints.

  A  the statement alone, `--runs` times back to back: p50 · p95 · max (ms) · the WALL share of the guard's period one call takes (mean ms ÷ 5000 ms; connection and round trip included — wall time, not CPU)
  B  the same while 8 workers do the offer door's two database steps (read the pair with SHARE locks · store an exchange id · commit) as fast as they can
  C  EXPLAIN (ANALYZE, BUFFERS) of one run: node kinds · buffers · the plan's own time

Fails when: A or B p95 over 500 ms (10 % of the 5 s period) · the wall share over 10 % · a max that reaches the statement's own limit (2000 ms: the guard reads that as a failed
check and closes the pipes) · an answer that is not «every pipe alive».
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import statistics
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from sqlalchemy import text  # noqa: E402

from app.core.database import async_session_factory  # noqa: E402
from app.services import wp_pipe_db as db  # noqa: E402
from app.services.wp_pipe_registry import GUARD_PERIOD_MS, PairIdentity  # noqa: E402

LIMITS = {"p95_ms": 0.1 * GUARD_PERIOD_MS, "wall_share": 0.10, "statement_limit_ms": float(db.STATEMENT_TIMEOUT_MS)}


def u(prefix: str, g: str) -> str:
    return f"md5('{prefix}'||{g})::uuid"


def _filler(col) -> str:
    """a literal for a NOT NULL column the seed does not name: the model's own scalar default, else one by type (the rows are synthetic — only ids, generations and the flags the statement reads matter)"""
    d = col.default
    if d is not None and getattr(d, "is_scalar", False):
        v = d.arg
        return "NULL" if v is None else ("true" if v is True else "false" if v is False else str(v) if isinstance(v, (int, float)) else "'" + str(v).replace("'", "''") + "'")
    t = str(col.type).upper()
    if "BOOL" in t:
        return "false"
    if "INT" in t or "NUMERIC" in t or "FLOAT" in t:
        return "0"
    if "TIMESTAMP" in t or "DATETIME" in t:
        return "now()"
    if t == "DATE":
        return "current_date"
    if "UUID" in t:
        return "gen_random_uuid()"
    if "JSON" in t:
        return "'[]'::jsonb" if "ARRAY" in t else "'{}'::jsonb"
    if "ARRAY" in t:
        return "'{}'"
    if "BYTEA" in t or "LARGEBINARY" in t:
        return "'\\x00'::bytea"
    return "'x'"


def insert_sql(table: str, given: dict[str, str], rows: int) -> str:
    from app.core.database import Base

    tb = Base.metadata.tables[table]
    exprs = dict(given)
    for c in tb.columns:
        if c.name in exprs or c.nullable or c.server_default is not None:
            continue
        exprs[c.name] = _filler(c)
    cols = ", ".join(exprs)
    vals = ", ".join(exprs.values())
    return f"INSERT INTO {table} ({cols}) SELECT {vals} FROM generate_series(1,{rows}) g"


async def seed(rows: int) -> None:
    orgs = max(rows // 10, 10)
    org_of = u("o", f"(g % {orgs} + 1)::text")
    async with async_session_factory() as s:
        async with s.begin():
            await s.execute(text("SET LOCAL session_replication_role = replica"))
            await s.execute(text(insert_sql("organizations", {"id": u("o", "g::text"), "name": "'o'||g", "slug": "'o'||g", "remote_control_enabled_at": "now()"}, orgs)))
            await s.execute(text(insert_sql("users", {"id": u("u", "g::text"), "email": "'u'||g||'@example.invalid'", "hashed_password": "'x'"}, rows)))
            await s.execute(text(insert_sql("org_members", {"id": "gen_random_uuid()", "org_id": org_of, "user_id": u("u", "g::text")}, rows)))
            await s.execute(text(insert_sql("desktop_setups", {"id": u("s", "g::text"), "code_hash": "'c'||g", "code_challenge": "'c'", "device_name": "'d'", "expires_at": "now() + interval '1 day'", "org_id": org_of, "confirmed_by": u("u", "g::text"), "confirmed_at": "now()", "exchanged_at": "now()"}, rows)))
            await s.execute(text(insert_sql("desktop_device_tokens", {"id": u("t", "g::text"), "setup_id": u("s", "g::text"), "token_hash": "'t'||g", "issued_at": "now()"}, rows)))
            await s.execute(text(insert_sql("members", {"id": u("m", "g::text"), "org_id": org_of, "type": "'human'"}, rows)))
            await s.execute(text(insert_sql("remote_devices", {"id": u("p", "g::text"), "member_id": u("m", "g::text"), "org_id": org_of, "label": "'l'", "public_key": "'k'", "fingerprint": "'f'||g"}, rows)))
            await s.execute(text(insert_sql("remote_device_pairings", {"id": u("r", "g::text"), "remote_device_id": u("p", "g::text"), "setup_id": u("s", "g::text"), "paired_at": "now()"}, rows)))
    async with async_session_factory() as s:
        conn = await s.connection(execution_options={"isolation_level": "AUTOCOMMIT"})
        for t in ("organizations", "users", "members", "org_members", "desktop_setups", "desktop_device_tokens", "remote_devices", "remote_device_pairings"):
            await conn.execute(text(f"ANALYZE {t}"))


async def live_identities(pipes: int, rows: int) -> list[tuple[bytes, PairIdentity]]:
    orgs = max(rows // 10, 10)
    step = max(rows // pipes, 1)
    gs = [1 + i * step for i in range(pipes)]
    out = []
    async with async_session_factory() as s:
        r = await s.execute(text("""SELECT g, p.generation, d.generation FROM unnest(CAST(:gs AS int[])) g
              JOIN remote_device_pairings p ON p.id = md5('r'||g::text)::uuid JOIN remote_devices d ON d.id = md5('p'||g::text)::uuid"""), {"gs": gs})
        gens = {g: (pg, dg) for g, pg, dg in r.all()}
    for g in gs:
        pg, dg = gens[g]
        async def md5(prefix: str, val: str) -> str:
            return str(uuid.UUID(__import__("hashlib").md5((prefix + val).encode()).hexdigest()))
        ident = PairIdentity(org_id=await md5("o", str(g % orgs + 1)), member_id=await md5("m", str(g)), phone_key_id=await md5("p", str(g)), setup_id=await md5("s", str(g)),
                             pairing_id=await md5("r", str(g)), pairing_generation=int(pg), device_generation=int(dg))
        out.append((g.to_bytes(16, "big"), ident))
    return out


def stream_pairs(streams: int) -> list[tuple[str, str]]:
    import hashlib

    return [(str(uuid.UUID(hashlib.md5(f"s{g}".encode()).hexdigest())), str(uuid.UUID(hashlib.md5(f"t{g}".encode()).hexdigest()))) for g in range(1, streams + 1)]


def every_alive(res, asked, streams) -> bool:
    """the PO's line is «the answer is every pipe and stream alive»: the answer is typed `Alive` and its two sets are EXACTLY the asked ones (not a count)"""
    return type(res).__name__ == "Alive" and set(res.pipe_ids) == {p for p, _ in asked} and {tuple(map(str, x)) for x in res.streams} == {tuple(map(str, x)) for x in streams}


async def one_run(asked, streams) -> tuple[float, object]:
    t0 = time.perf_counter()
    res = await db.guard_query(asked, streams)
    return (time.perf_counter() - t0) * 1000, res


def stats(xs: list[float]) -> dict:
    xs = sorted(xs)
    return {"n": len(xs), "p50_ms": round(xs[len(xs) // 2], 1), "p95_ms": round(xs[int(len(xs) * 0.95)], 1), "max_ms": round(xs[-1], 1), "mean_ms": round(statistics.mean(xs), 1),
            "_raw": {"p95": xs[int(len(xs) * 0.95)], "max": xs[-1], "mean": statistics.mean(xs)}}  # (the verdict reads the unrounded numbers; `_raw` is removed before printing)


async def offer_load(stop: asyncio.Event, counter: dict, asked) -> None:
    from app.services.wp_pipe_db import read_pair_identity, record_exchange_id

    i = 0
    while not stop.is_set():
        _, ident = asked[i % len(asked)]
        i += 1
        try:
            async with async_session_factory() as s:
                got = await read_pair_identity(s, member_id=uuid.UUID(ident.member_id), phone_id=uuid.UUID(ident.phone_key_id), setup_id=uuid.UUID(ident.setup_id))
                if got is None:
                    raise RuntimeError("the pair was not found: the offer's read step found nothing")
                await record_exchange_id(s, pipe_id=uuid.uuid4().bytes, identity=got)
                await s.commit()
            if counter.get("counting"):
                counter["offers"] += 1  # only a committed exchange id inside the timed window counts as an offer
        except Exception as exc:  # noqa: BLE001 — counted and named (a load that errors on every try is not a load)
            counter["errors"] += 1
            counter.setdefault("first_error", f"{type(exc).__name__}: {str(exc)[:160]}")


async def rotation(trials: int) -> dict:
    """D — the server's half of a token rotation, with the REAL guard (period 5 s) over the seeded tables: a host stream is open under the setup's token; the token is rotated the way `issue_device_token`
    does (the old row's revoked_at set, a new row inserted); the number is the seconds until the old stream is closed by the guard. Rotations are spread over the period (a random wait first)."""
    import random

    from app.services import wp_pipe_guard as guardmod
    from app.services import wp_host_streams as hs
    from app.services.wp_pipe_registry import PipeRegistry, NO_SLOT_QUOTAS

    reg = PipeRegistry(quotas=NO_SLOT_QUOTAS, guard_required=True)
    svc = hs.HostStreams(reg)
    guard = guardmod.PipeGuard(reg, db.guard_query, streams=svc)
    setup = stream_pairs(1)[0][0]
    gaps, words = [], []
    try:
        guard.start()
        for _ in range(100):  # the first round: streams may open
            if svc._gate() is None:
                break
            await asyncio.sleep(0.1)
        cur_token = stream_pairs(1)[0][1]
        st = svc.open(setup, cur_token)
        for i in range(trials):
            await asyncio.sleep(random.uniform(0.0, guardmod.GUARD_PERIOD_S))
            new_token = str(uuid.uuid4())
            async with async_session_factory() as s:
                async with s.begin():
                    await s.execute(text("SET LOCAL session_replication_role = replica"))
                    await s.execute(text("UPDATE desktop_device_tokens SET revoked_at = now() WHERE setup_id = :s AND revoked_at IS NULL"), {"s": setup})
                    await s.execute(text("INSERT INTO desktop_device_tokens (id, setup_id, token_hash, issued_at) VALUES (:i, :s, :h, now())"), {"i": new_token, "s": setup, "h": f"r{i}-{new_token}"})
            t0 = time.perf_counter()
            while not st.closed and time.perf_counter() - t0 < 15:
                await asyncio.sleep(0.01)
            raw_gap = time.perf_counter() - t0
            if not st.closed:
                raise RuntimeError(f"trial {i}: the old stream was not closed within 15 s")
            gaps.append(raw_gap)
            words.append(st.last_word)
            for _ in range(100):  # the daemon's new stream (instant here: the daemon's own reconnect time is not in this repository yet)
                try:
                    st = svc.open(setup, new_token)
                    break
                except hs.StreamUnavailable:
                    await asyncio.sleep(0.1)
            else:
                raise RuntimeError(f"trial {i}: the new stream could not be opened (the next trial would measure a stream that is already closed)")
    finally:
        await guard.aclose()
        await reg.aclose()
    gaps_sorted = sorted(gaps)
    return {"guard_period_s": guardmod.GUARD_PERIOD_S, "trials": trials, "seconds_until_old_stream_closed": [round(g, 2) for g in gaps], "p50_s": round(gaps_sorted[len(gaps) // 2], 2), "max_s": round(gaps_sorted[-1], 2), "_raw_max_s": gaps_sorted[-1], "close_words": sorted(set(words)),
            "note": "the daemon's reconnect time is NOT measured: no code in this repository opens the host stream yet (a daemon-side number waits for it)"}


async def refuse_a_database_that_is_not_a_fresh_disposable_one() -> None:
    """the script INSERTS tens of thousands of synthetic rows and rotates tokens: it runs only against a database on this machine that is a FRESH migrated one (no organization, user or setup in it) —
    a developer's local copy, a tunnel to dev, or a second run on the same database all hold rows and are refused before the first write"""
    async with async_session_factory() as s:
        url = s.get_bind().url
        if url.host not in ("127.0.0.1", "localhost", "::1"):
            raise SystemExit(f"refused: the database host is {url.host!r}, not this machine — run this inside scripts/disposable_pg.sh")
        if os.environ.get("WP_MEASURE_DISPOSABLE_PORT") != str(url.port):  # a tunnel to another machine also looks like 127.0.0.1: the caller names the one port it started the throwaway server on
            raise SystemExit("refused: set WP_MEASURE_DISPOSABLE_PORT to the port of the throwaway Postgres you started (scripts/disposable_pg.sh) — it must equal the port in DATABASE_URL")
        for t in ("organizations", "users", "members", "org_members", "desktop_setups", "desktop_device_tokens", "remote_devices", "remote_device_pairings"):
            if (await s.execute(text(f"SELECT EXISTS (SELECT 1 FROM {t})"))).scalar():
                raise SystemExit(f"refused: table {t} already holds rows — this is not a fresh disposable database (migrate a new one inside scripts/disposable_pg.sh)")


async def main(a) -> None:
    if a.runs <= 0 or a.rotation_trials <= 0 or a.rows <= 0 or a.pipes <= 0 or a.streams <= 0:
        raise SystemExit("refused: --rows --pipes --streams --runs --rotation-trials must all be positive")
    if max(a.pipes, a.streams) > a.rows:
        raise SystemExit("refused: --pipes and --streams cannot be more than --rows (every pipe needs its own seeded row)")
    await refuse_a_database_that_is_not_a_fresh_disposable_one()
    out: dict = {"where": "LOCAL · MAC — a disposable Postgres on this machine; synthetic rows (counts only)", "rows_per_table": a.rows, "pipes": a.pipes, "host_streams": a.streams, "limits": LIMITS}
    t0 = time.perf_counter()
    await seed(a.rows)
    out["seed_s"] = round(time.perf_counter() - t0, 1)
    asked = await live_identities(a.pipes, a.rows)
    streams = stream_pairs(a.streams)
    # A: the statement alone
    first_ms, first = await one_run(asked, streams)
    out["first_run_ms"] = round(first_ms, 1)
    times = []
    wrong = 0 if every_alive(first, asked, streams) else 1
    for _ in range(a.runs):
        ms, res = await one_run(asked, streams)
        times.append(ms)
        wrong += 0 if every_alive(res, asked, streams) else 1
    out["A_alone"] = stats(times)
    out["A_alone"]["wall_share_of_5s_period"] = round(out["A_alone"]["mean_ms"] / GUARD_PERIOD_MS, 4)
    out["answer_type"] = type(first).__name__
    out["answers_not_every_pipe_and_stream_alive"] = wrong  # (A + the first run; B has its own count)
    # B: with the offer door's database work running as fast as it can
    stop, counter = asyncio.Event(), {"offers": 0, "errors": 0}
    workers = [asyncio.create_task(offer_load(stop, counter, asked)) for _ in range(8)]
    await asyncio.sleep(1.0)  # (warm-up: not counted)
    counter["counting"] = True
    t1 = time.perf_counter()
    btimes = []
    b_wrong = 0
    for _ in range(a.runs):
        ms, res = await one_run(asked, streams)
        btimes.append(ms)
        b_wrong += 0 if every_alive(res, asked, streams) else 1
    span = time.perf_counter() - t1
    counter["counting"] = False
    stop.set()
    await asyncio.gather(*workers)
    out["B_with_8_offer_workers"] = stats(btimes)
    out["B_with_8_offer_workers"].update({"wall_share_of_5s_period": round(statistics.mean(btimes) / GUARD_PERIOD_MS, 4), "offers_per_s": round(counter["offers"] / span, 1), "offer_errors": counter["errors"], "first_offer_error": counter.get("first_error"), "answers_not_every_pipe_and_stream_alive": b_wrong})
    # C: the plan
    async with async_session_factory() as s:
        idents = [i for _, i in asked]
        params = {
            "pipe_ids": [p for p, _ in asked], "org_ids": [uuid.UUID(i.org_id) for i in idents], "member_ids": [uuid.UUID(i.member_id) for i in idents], "phone_key_ids": [uuid.UUID(i.phone_key_id) for i in idents],
            "setup_ids": [uuid.UUID(i.setup_id) for i in idents], "pairing_ids": [uuid.UUID(i.pairing_id) for i in idents], "pairing_gens": [i.pairing_generation for i in idents],
            "device_gens": [i.device_generation for i in idents], "stream_setup_ids": [uuid.UUID(x) for x, _ in streams], "stream_token_ids": [uuid.UUID(y) for _, y in streams],
        }
        plan = [r[0] for r in (await s.execute(text("EXPLAIN (ANALYZE, BUFFERS) " + db.GUARD_SQL), params)).all()]
    out["C_plan_tail"] = [ln for ln in plan if any(k in ln for k in ("Planning Time", "Execution Time", "Buffers: shared", "Seq Scan", "Index Scan", "Index Only Scan", "Hash Join", "Nested Loop", "Merge Join"))][:40]
    out["D_rotation_old_stream_close"] = await rotation(a.rotation_trials)
    verdict = []
    for name in ("A_alone", "B_with_8_offer_workers"):
        r = out[name]
        raw = r.pop("_raw")
        wall_share_raw = raw["mean"] / GUARD_PERIOD_MS
        fails = []
        if raw["p95"] > LIMITS["p95_ms"]:
            fails.append(f"p95 {r['p95_ms']} ms > {LIMITS['p95_ms']:.0f}")
        if wall_share_raw > LIMITS["wall_share"]:
            fails.append(f"wall share {r['wall_share_of_5s_period']} > {LIMITS['wall_share']}")
        if raw["max"] >= LIMITS["statement_limit_ms"]:
            fails.append(f"max {r['max_ms']} ms reaches the statement limit")
        if name == "B_with_8_offer_workers" and (r["offer_errors"] or r["offers_per_s"] <= 0):
            fails.append(f"the overlapped load did not run: {r['offer_errors']} offer errors, {r['offers_per_s']} offers/s")
        if r.get("answers_not_every_pipe_and_stream_alive", out["answers_not_every_pipe_and_stream_alive"] if name == "A_alone" else 0):
            fails.append("an answer was not exactly «every pipe and stream alive»")
        verdict.append({name: "FAIL: " + "; ".join(fails) if fails else "pass"})
    rot = out["D_rotation_old_stream_close"]
    rot["fail_if_over_s"] = 6.0  # the design's own bound: revocation + at most one guard period + 1 s
    rot["result"] = "pass" if rot.pop("_raw_max_s") <= 6.0 and rot["close_words"] == ["access_changed"] else "FAIL: the old stream outlives the guard period + 1 s, or closed for another word than access_changed"
    verdict.append({"D_rotation_old_stream_close": rot["result"]})
    out["verdict"] = verdict
    print(json.dumps(out, indent=1, default=str), flush=True)
    if a.out:
        Path(a.out).write_text(json.dumps(out, indent=1, default=str))
    if any(not str(list(v.values())[0]).startswith("pass") for v in verdict):
        sys.exit(1)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", type=int, default=50000)
    ap.add_argument("--pipes", type=int, default=256)
    ap.add_argument("--streams", type=int, default=64)
    ap.add_argument("--runs", type=int, default=300)
    ap.add_argument("--rotation-trials", type=int, default=10)
    ap.add_argument("--out")
    asyncio.run(main(ap.parse_args()))
