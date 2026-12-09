"""[SID:5153 · session exchange 10b-3a] The HOST STREAM service — the line down which the main computer is told «a phone wants a pipe» (design v3 §2).

WHAT IT IS. `GET /api/v2/desktop/relay/wp/stream` (see `routers/wp_host_stream`) is a server-sent-events line a computer opens with its device token. Frames down it:
  `event: wp_offer`       `data: {"pipe_id":<32 hex>,"cap_host":<64 hex>,"x_id":<64 hex>}`   — a pipe was offered for this computer: take the host side with `cap_host`
  `event: superseded`     `data: {}`                                                         — a newer stream of the SAME computer took over; this one ends
  `event: access_revoked` `data: {"reason":<word>}`                                          — the token / the computer / the organization switch / the person's seat no longer holds; the stream ends
It is a SEPARATE line and service from `/relay/stream` (that file does not change; no relay command row is read or written here — a test counts the statements).

THE RULES (one test each, see `test_5153_wp_host_streams.py`):
  · one computer, one consumer: a second stream of the same `setup_id` ends the first with `superseded`; two computers never see each other's frames (the key is the AUTHENTICATED setup id).
  · the BOX: `cap_host` in the clear lives only here, in a per-computer box (≤ 8 frames — the same value as the per-computer pipe slots; a frame ≤ 256 bytes). A box frame stays until the host side is taken, the pipe is
    closed, or its 15-second window is over. A stream that comes back after a break is given what is still in the box (the host has not taken it yet), once per connection; a taken or expired frame is never sent again.
  · the process holds ≤ 64 streams; a full box or a computer with no live stream REFUSES THE OFFER (`put` raises) — a frame is never dropped quietly.
  · a stream whose reader does not take bytes for 10 s is closed (a slow consumer cannot make the process hold memory): the route's writer enforces it with a timeout on the send.
  · the stream is bound to the EXACT device-token row it was opened with. The guard asks the database for these `(setup, token)` pairs in the same round and the same one statement as the pipes; a token that is
    revoked (even if another token of the computer lives), a computer that is disconnected, an organization whose remote-control switch is off, a person whose seat is gone → `access_revoked`, then the stream ends.
  · fail closed like the registry: with no successful guard round for two periods every stream is closed and none opens until a round succeeds again; before the first success none opens.
Memory only (one process — design §5). Nothing here is reachable while `WP_PIPE_ENABLED` is off: the route is not registered and the guard is not started.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Callable

from app.services.wp_pipe_registry import GUARD_STALE_MS, PipeRegistry

logger = logging.getLogger(__name__)

BOX_MAX = 8  # frames waiting for one computer (= the per-computer pipe slots)
FRAME_MAX = 256  # bytes of one encoded frame
STREAMS_MAX = 64  # open streams in this process
WRITE_STALL_S = 10.0  # a reader that takes no bytes for this long is closed
HEARTBEAT_S = 15.0  # a comment line when nothing else was sent (keeps proxies from closing a quiet line)
TICK_S = 1.0  # how often a quiet stream looks at the guard's clock and its box
OFFER_WINDOW_S = 15.0  # the pipe's offer window: a box frame is older than this → gone

REVOKED_WORDS = frozenset({"access_changed", "guard_stale", "process_restart"})


class StreamLimit(Exception):
    """the process holds its share of streams"""


class StreamUnavailable(Exception):
    """no stream may open now: the guard has not succeeded yet, or has stopped (the word says which)"""

    def __init__(self, word: str) -> None:
        super().__init__(word)
        self.word = word


class NoStream(Exception):
    """the computer has no live stream: an offer for it is refused (the phone tries again)"""


class BoxFull(Exception):
    """the computer's box holds its limit: an offer for it is refused"""


def encode_offer(pipe_id: bytes, cap_host: bytes, x_id: bytes) -> bytes:
    body = json.dumps({"pipe_id": pipe_id.hex(), "cap_host": cap_host.hex(), "x_id": x_id.hex()}, separators=(",", ":"))
    out = f"event: wp_offer\ndata: {body}\n\n".encode()
    if len(out) > FRAME_MAX:
        raise ValueError("a host-stream frame is at most 256 bytes")
    return out


def encode_revoked(word: str) -> bytes:
    return f"event: access_revoked\ndata: {json.dumps({'reason': word if word in REVOKED_WORDS else 'access_changed'}, separators=(',', ':'))}\n\n".encode()


SUPERSEDED = b"event: superseded\ndata: {}\n\n"
OPEN_LINE = b": open\n\n"
BEAT_LINE = b": \n\n"


@dataclass
class _Boxed:
    pipe_id: bytes
    frame: bytes
    expires: float  # time.monotonic()


@dataclass
class Stream:
    setup_id: str
    token_id: str
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    closed: bool = False
    last_word: str = ""  # why it ended (a fixed word)
    sent: set = field(default_factory=set)  # pipe ids already sent down THIS connection
    control: list = field(default_factory=list)  # the final frame(s) (superseded · access_revoked), sent before the line ends

    def finish(self, final: bytes | None, word: str) -> None:
        if self.closed:
            return
        self.closed = True
        self.last_word = word
        if final is not None:
            self.control.append(final)
        self.wake.set()


class HostStreams:
    def __init__(self, registry: PipeRegistry, *, clock: Callable[[], float] = time.monotonic, streams_max: int = STREAMS_MAX, box_max: int = BOX_MAX) -> None:
        self._reg = registry
        self._clock = clock
        self._streams_max = streams_max
        self._box_max = box_max
        self._streams: dict[str, Stream] = {}  # setup id → its one live stream
        self._box: dict[str, list[_Boxed]] = {}  # setup id → frames waiting for the host side to be taken
        self._ok_ms: int | None = None  # the last successful guard round that looked at the streams, in this service's own clock (None = none yet)
        self.refused: dict[str, int] = {}
        self.closed_words: dict[str, int] = {}

    def _now_ms(self) -> int:
        return int(self._clock() * 1000)

    # ── the guard's side (the same period · the same round as the pipes) ──
    def _gate(self) -> str | None:
        if self._ok_ms is None:
            return "guard_not_ready"
        if self._now_ms() - self._ok_ms > GUARD_STALE_MS:
            self.close_all("guard_stale")
            self._ok_ms = None
            return "guard_stale"
        return None

    def guard_snapshot(self) -> tuple[int, list[tuple[str, str]]]:
        """the moment the question is put and the `(setup, token)` of every open stream"""
        return self._now_ms(), [(sid, st.token_id) for sid, st in self._streams.items() if not st.closed]

    def guard_apply(self, asked_at: int, asked: set[tuple[str, str]], alive: set[tuple[str, str]]) -> None:
        """a round that SUCCEEDED. `asked` and `alive` are `(setup, token)` PAIRS: an answer speaks only about the exact stream that was asked about — a stream that was replaced (superseded, or opened with a
        rotated token) while the statement ran is NOT the one the answer is about, so it is neither closed by it nor vouched for by it (the next round asks about it). Of the streams asked about, those the
        database did not vouch for end with `access_revoked`. Stamped with the moment of the QUESTION (never backwards). Also the moment the boxes are swept (every round — even an empty one — passes here)."""
        if self._ok_ms is None or asked_at > self._ok_ms:
            self._ok_ms = asked_at
        for sid, tid in asked:
            st = self._streams.get(sid)
            if st is not None and not st.closed and st.token_id == tid and (sid, tid) not in alive:
                self._end(st, encode_revoked("access_changed"), "access_changed")
        self.sweep()

    def sweep(self) -> None:
        """let go of every box frame that is expired or whose pipe is gone or taken — for every computer, stream or not (a computer that left must not keep a plaintext capability past its 15-second window)"""
        for sid in list(self._box):
            self._purged(sid)

    # ── opening and ending ──
    def open(self, setup_id: str, token_id: str) -> Stream:
        why = self._gate()
        if why is not None:
            self._count(self.refused, why)
            raise StreamUnavailable(why)
        old = self._streams.get(setup_id)
        if old is None and len(self._streams) >= self._streams_max:
            self._count(self.refused, "streams_full")
            raise StreamLimit()
        st = Stream(setup_id=setup_id, token_id=token_id)
        if old is not None:
            self._end(old, SUPERSEDED, "superseded")  # the new stream is the owner
        self._streams[setup_id] = st
        st.wake.set()  # whatever the box still holds goes down at once
        return st

    def release(self, st: Stream) -> None:
        """the route is done with the stream (the line ended for any reason): nothing of it stays"""
        st.finish(None, st.last_word or "gone")
        if self._streams.get(st.setup_id) is st:
            del self._streams[st.setup_id]

    def _end(self, st: Stream, final: bytes | None, word: str) -> None:
        if st.closed:
            return  # already ended (and counted) once: a second reason does not count it again
        st.finish(final, word)
        self._count(self.closed_words, word)
        if self._streams.get(st.setup_id) is st and word != "superseded":
            del self._streams[st.setup_id]

    def close_all(self, word: str) -> int:
        n = 0
        for st in list(self._streams.values()):
            if not st.closed:
                self._end(st, encode_revoked(word), word)
                n += 1
        return n

    def drain_pending(self, st: Stream) -> bool:
        """is there anything this stream has not sent (a box frame, a final frame)? — a read only"""
        if st.control:
            return True
        return any(b.pipe_id not in st.sent for b in self._purged(st.setup_id)) if not st.closed else False

    def tick(self, st: Stream) -> None:
        """a quiet stream looks at the guard's clock: with no successful round for two periods every stream is closed"""
        self._gate()

    def drop(self, st: Stream, word: str) -> None:
        """a line that ended by itself (the reader left · stalled): counted, forgotten"""
        self._end(st, None, word)

    # ── the box ──
    def has_stream(self, setup_id: str) -> bool:
        st = self._streams.get(setup_id)
        return st is not None and not st.closed and self._gate() is None

    def put(self, setup_id: str, pipe_id: bytes, cap_host: bytes, x_id: bytes) -> None:
        """the offer's frame for this computer. Raises `NoStream` (no live stream · the guard is not fine) or `BoxFull` — the caller refuses the offer; nothing is dropped quietly."""
        if not self.has_stream(setup_id):
            self._count(self.refused, "no_stream")
            raise NoStream()
        frame = encode_offer(pipe_id, cap_host, x_id)  # (a frame over the limit raises here, before anything is kept)
        box = self._purged(setup_id)
        if len(box) >= self._box_max:
            self._count(self.refused, "box_full")
            raise BoxFull()
        box.append(_Boxed(pipe_id, frame, self._clock() + OFFER_WINDOW_S))
        self._box[setup_id] = box
        self._streams[setup_id].wake.set()

    def _purged(self, setup_id: str) -> list[_Boxed]:
        now = self._clock()
        keep = [b for b in self._box.get(setup_id, []) if b.expires > now and self._reg.host_pending(b.pipe_id)]
        if keep:
            self._box[setup_id] = keep
        else:
            self._box.pop(setup_id, None)
        return keep

    def withdraw(self, setup_id: str, pipe_id: bytes) -> None:
        """take this pipe's frame (and its plaintext `cap_host`) out of the computer's box now — for an offer whose answer could not be delivered"""
        keep = [b for b in self._box.get(setup_id, []) if b.pipe_id != pipe_id]
        if keep:
            self._box[setup_id] = keep
        else:
            self._box.pop(setup_id, None)

    def box_size(self, setup_id: str) -> int:
        return len(self._purged(setup_id))

    def drain(self, st: Stream) -> list[bytes]:
        """what this stream is to send now: the final frame(s) if it ended; else the box frames not yet sent down THIS connection and still wanted (the host side not taken, the window open)"""
        if st.closed:
            out, st.control = st.control, []
            return out
        out = []
        for b in self._purged(st.setup_id):
            if b.pipe_id not in st.sent:
                st.sent.add(b.pipe_id)
                out.append(b.frame)
        return out

    @staticmethod
    def _count(d: dict[str, int], word: str) -> None:
        d[word] = d.get(word, 0) + 1

    def snapshot(self) -> dict[str, int]:
        return {"streams": len(self._streams), "boxed": sum(len(v) for v in self._box.values())}

    async def aclose(self) -> None:
        self.close_all("process_restart")
        self._streams.clear()
        self._box.clear()
