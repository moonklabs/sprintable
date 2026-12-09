# Session exchange — load numbers (story 5153 · step 3c)

Every number below was measured **locally on one Mac** (Apple silicon, loopback, one process, one worker), except 4① which is a count read from the dev database (aggregates only).
None of it is a number for the dev or prod VM: the VM has other CPUs, other memory pressure and a real network. Dev/prod numbers wait until the exchange is deployed.
Nothing here is a claim about the phone or the daemon: the load drivers are Python clients standing in for both ends.

Scripts (all in `backend/scripts/`, local one-off tools, not in the image):

| script | what it measures |
|---|---|
| `wp_load_measure.py` (+ `wp_pipe_measure.py`: the real route and registry with a stub credential lookup) | ① seats: memory, event-loop lag, completeness and byte check with N open pairs, both directions |
| `wp_box_measure.py` | ② box limits of the host stream |
| `wp_guard_cost_measure.py` | ③ cost of the guard statement · ④② token rotation → old stream closed (refuses to run unless the database is on this machine, has no rows in the tables it seeds, and the caller named its port in `WP_MEASURE_DISPOSABLE_PORT`) |

Server settings in ① are the Dockerfile CMD's: `--ws app.core.ws_protocol:PipeAwareWebSocketProtocol --ws-max-size 524288 --ws-max-queue 8`.
Memory is macOS `footprint` (not `ps`), sampled every 2 s during the load and once after it, so the peak is the highest SAMPLE: a short spike between two samples can be missed (the true peak is at least the number shown). Baseline of the real app (`app.main` imported, idle) = **233 MiB**; the measurement server alone is about 89 MiB.
"growth" = loaded peak − the measurement server's own idle baseline, so *baseline + growth* below is 233 + growth.

## ① Seat cap — 256 pipes (`SLOT_QUOTAS`: phone 2 · member 4 · computer 8 · org 64)

The script's pass predicate, for every run: 233 + growth ≤ 640 MiB · growth ≤ 400 MiB · loop lag p99 ≤ 100 ms (a missing number fails) · 0 bytes differing (each frame carries a counter and a random body, checked on receipt) ·
0 frames sent but not received, counted per direction · 0 receive errors that are not the quiet end of a run · 0 ends closed (seen by the client) and 0 pipes closed by the registry during the load (its own count, before/after) · at least one frame sent · 0 pipes left after closing.
The script exits non-zero when any run fails (a ladder is meant to show where it fails).

Table = the last of three full ladders (the first two are summarised below the table).

| load | N pairs | growth MiB | 233 + growth | lag p99 ms | ends closed | frames missing | result |
|---|---|---|---|---|---|---|---|
| saturated (back to back, both ways, about 1.2–1.7 GiB/s) | 16 | 63 | 296 | 2 | 0 | 0 | pass |
| | 32 | 120 | 353 | 3 | 0 | 0 | pass |
| | 64 | 222 | 455 | 8 | 0 | 0 | pass |
| | 96 | 310 | 543 | 13 | 0 | 0 | pass |
| | 128 | 381 | 614 | 9 | 148 | 5,253 | **fail** (ends closed, frames missing) |
| | 192 | 526 | 759 | 16 | 244 | 6,598 | **fail** (growth, total, closed) |
| | 256 | 531 | 764 | 15 | 374 | 7,448 | **fail** (growth, total, closed) |
| paced, 1 full frame per direction per second | 64 / 128 / 256 | 45 / 75 / 133 | 278 / 308 / 366 | 3 / 3 / 3 | 0 | 0 | pass |
| paced, **10** full frames per direction per second (313 MiB/s at 256) | 128 | 85 | 318 | 3 | 0 | 0 | pass |
| | 256 | 115 | 348 | 3 | 0 | 0 | pass |
| saturated, `--ws-max-queue 2` | 64 | 143 | 376 | 5 | 0 | 0 | pass |
| | 128 | 216 | 449 | 8 | 96 | 2,303 | **fail** (ends closed, frames missing) |
| | 256 | 341 | 574 | 15 | 290 | 4,210 | **fail** (ends closed, frames missing) |

Reading:

- With a full 64 KiB frame, ten times a second, in both directions, on every one of 256 pipes, nothing is lost or closed and memory and lag are far inside the lines (348 of 640 MiB; p99 3 ms). This is the number the 256-pipe budget rests on.
- Under **saturation** (every pipe sending back to back, which the phone and the daemon do not do) total growth is 2.1–3.9 MiB per pair (growth ÷ N over the table; it falls as N rises because part of it is fixed).
  Across the three ladders the largest saturated N with no fail was **64, 96 and 96**; N = 128 failed in all three (closed ends and lost frames in two, growth 420 MiB over the 400 line in one); 192 and 256 failed in all three. Read "clean saturated N" as 64–96, not one number.
- **Not diagnosed:** under saturation from N = 96–128 up, pipes get closed by the registry with its word `transport` (one end's connection dropped: the client sees BrokenPipe / ConnectionReset / no close frame) and the frames in flight are lost. No byte ever differs, and nothing is closed or lost in any paced run.
  I ruled out the driver's file-descriptor limit. A loopback or driver artifact of one saturated core is a guess; it is **not** shown to be so, and it could equally be a limit of the server.
- **Driver split (12-09, after the PO's question):** the same saturated 128-pair run with the client side split over 4 driver processes (`--drivers 4`), three runs, against three single-driver controls in the same session. Single driver: the registry closes 34–104 of the 128 pipes (words `transport` and `peer_drop`), 2,116–7,021 frames lost, server CPU 14.8–15.1 s of a 15 s window. Four drivers: all 128 pipes closed in each of the three runs (`transport` 93–119, `peer_drop` 9–35), 7,220–8,818 frames lost, server CPU 14.0–15.0 s. The closes did **not** go away, so they are not the driver's one core; the server process runs at about one full core in both setups. This does not locate the cause: it is either a limit of the single server process under saturation or something between the two sockets of a pipe — a separate story, which does not block 10c.
- `--ws-max-queue 2` lowers saturated growth (at 128: 381 → 216 MiB) but did not remove the closes in this ladder (first at 128). It is a lever for the PO; it was measured, not applied.
- Whether `SLOT_QUOTAS` and the 256-pipe budget stay as they are is the PO's call; this table does not move them.

## ② Box limits — 8 frames per connection · frame ≤ 256 B · 64 streams · 10 s write stall

The script fails if: a frame put into a box does not appear on the connection's bytes (counted by pipe id parsed from what the real `HostStreamResponse` SENT) or an unknown one does · 64 full streams grow the process footprint by more than 16 MiB ·
the 64 lines do not all end with the word `write_stalled` and leave no stream · the stall close comes later than 10 s + 0.5 s (raw time) · B1 is not 8 accepted / 31 refused · a connection's frames differ from what was put for it. Exits non-zero on a fail.
Real `HostStreams` + `HostStreamResponse`; the registry is the test fake with a fake clock; the connection is a fake ASGI peer (no socket); the stalled reader is a `send` that never completes.

| measure | result |
|---|---|
| one computer's box, 39 offers | 8 accepted, 31 refused as `BoxFull` (named), 8 on the wire, **0 vanished** |
| 5 s burst over 64 computers (a reader that ends each pipe it was told about) | 57,961 offers tried → 57,111 boxed and all 57,111 on the wire, per connection exactly what was put for it; 594 refused (no stream), 256 refused at the offer (pipe limit); **0 vanished**, 0 unknown, 0 repeats |
| 64 streams, 4 frames each (256 = the registry's pipe budget, the most the process can hold) | footprint +1.0 MiB (limit 16); Python-traced +2.8 MiB, 44 KiB per stream |
| 64 readers that take nothing | all 64 lines ended with `write_stalled` after **10.0 s**; 0 streams left |

Not measured: a real TCP reader that stops reading (kernel buffers add time before `send` blocks); the box on a different clock than the fake one.

## ③ Guard statement — 256 pipes + 64 host streams, every 5 s (`GUARD_SQL`, statement timeout 2000 ms)

The script fails if: p95 > 500 ms · wall share > 10 % · max ≥ 2000 ms · any answer is not typed `Alive` with EXACTLY the asked pipe ids and (setup, token) pairs (checked for the first run, all 300 alone and all 300 overlapped).
"Wall share" = mean wall time of one `guard_query()` call (connection, round trip and statement included) ÷ 5000 ms. It is the PO's "one-core share" definition, but it is **wall time, not CPU**:
it is an upper bound of the app's CPU for the call and says nothing about the database server's CPU.
Disposable local Postgres (migrated to heads, empty before the seed), **50,000 synthetic rows per table** (counts only, no real data), 5,000 organizations, 300 runs each.

| run | p50 ms | p95 ms | max ms | mean ms | wall share | exact answers | result |
|---|---|---|---|---|---|---|---|
| statement alone | 3.0 | 3.3 | 19.9 | 3.1 | 0.06 % | 301 / 301 | pass |
| overlapped with 8 workers running the exchange write path (1,860 committed offers/s in the timed window, 0 errors: `read_pair_identity` under `FOR SHARE` + `record_exchange_id`) | 6.7 | 12.6 | 30.0 | 7.4 | 0.15 % | 300 / 300 | pass |

Five earlier runs of the same script gave the same picture: p95 3.2–4.8 ms alone and 9.3–12.8 ms overlapped (verdicts read the unrounded numbers). The script also fails when the overlapped load did not run (errors or no offers) and refuses a database that is not local, holds any row in the eight tables it seeds, or whose port the caller has not named; it also refuses non-positive counts. Memory sampling fails closed (no fallback to `ps`).
The plan (`EXPLAIN (ANALYZE, BUFFERS)`) is nested loops with an index scan for every per-pipe lookup, about 7,000 shared-buffer hits, and one sequential scan over `organizations` (5,000 rows); the script's output keeps only the tail of the plan.
Not measured: a remote database with network latency, a cold cache, tables with real skew. The dev VM's own number is for after the exchange is deployed.

## ④ Token rotation

① **How often it happens** (a count read from the dev database with the read-only tool, aggregates only — not a local measurement): 1,562 setups, 1,562 tokens ever issued, 247 issued in the last 7 days, at most 1 token per setup, **0 re-issues**. No setup on dev has ever rotated a token.

② **Rotation → old stream closed**, the server's half, with the real guard (period 5 s) over the seeded tables, 10 rotations at random offsets in the period, six runs (each trial must also reopen a stream for the next one):
closed after 0.57–4.87 s, 0.22–5.00 s, 0.58–4.82 s, 0.51–4.67 s, 0.03–4.06 s and 1.26–4.92 s, always with word `access_changed` (the script fails on any other word). Line: ≤ one period + 1 s = 6 s → **pass**.
The spread is the guard's schedule (uniform over 0–5 s), not a latency of the statement.

**Not measured:** the daemon's reconnect time. No code in this repository opens the host stream yet, so there is nothing to read the value from; it waits for the daemon.
The "5 s" line from the plan therefore stays open for the second half (new stream open after the old one closes) and becomes its own story if the daemon's reconnect is slower.

## What this document does not say

- It does not say the VM holds 256 pairs: no VM number was taken.
- It does not say why saturated pipes get closed from N = 96–128, nor one number for the clean saturated N (64, 96, 96 in three runs).
- It does not claim real-network, real-phone or real-daemon behaviour, or database CPU.
