"""story 5216 (S7a) — the server's end of the session door's channel (contracts/session-door-v1.md §1): framing, the two-way proof, the numbered MACed records.

Pure bytes in, bytes out — no socket, no database, no clock. The door's process (a later piece) owns the descriptors and feeds this machine; the machine
decides only «is this message what the contract says, from the one who holds the key». Every failure CLOSES the channel for good (the next message is
not even tried) and erases the key (§1: «닫히면 열쇠를 지운다»).

The shapes and labels are the page's; `contracts/session-door-v1-vectors.json` (`handshake`, `negative`, `constants`) pins them and the unit test of this
module replays them. The labels differ from the daemon channel's (`ipc-v1-*`), so a PROOF or RECORD of that channel is nothing here.
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
import struct
from dataclasses import dataclass, field

VERSION = 1
T_HELLO, T_PROOF, T_RECORD = 1, 2, 3
NONCE_LEN = 32
MAC_LEN = 32
RECORD_PAYLOAD_MAX = 262_144
FRAME_MESSAGE_MAX = 1 + 8 + 4 + RECORD_PAYLOAD_MAX + MAC_LEN      # a RECORD is the longest message
FEED_MAX = 1 << 20                                                 # the most one `feed` takes: the door reads its descriptor in pieces (≤ 64 KiB); a bigger piece is a caller that is not reading in pieces
SEQ_LIMIT = (1 << 53) - 1                                          # the number must stay BELOW this on both sides (the app's channel refuses the same)
_LABEL_PROOF = {"server": b"door-v1-srv", "supervisor": b"door-v1-sup"}
_LABEL_KEY = {"srv2sup": b"door-v1-key-srv2sup", "sup2srv": b"door-v1-key-sup2srv"}


class DoorChannelError(Exception):
    """the channel is closed for good; `reason` is a short word for the log (never a secret)"""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _lp(x: bytes) -> bytes:
    if len(x) > 0xFFFF:
        raise ValueError("lp: too long")
    return struct.pack(">H", len(x)) + x


def _mac(key: bytes, *parts: bytes) -> bytes:
    return hmac.new(key, b"".join(parts), hashlib.sha256).digest()


def identity(pid: int) -> bytes:
    """what each side means by «that process»: its pid as u32 BE (the server is the supervisor's DIRECT child: the server's own pid, the supervisor's = the server's parent pid)"""
    return struct.pack(">I", pid)


def encode_frame(message: bytes) -> bytes:
    if not 1 <= len(message) <= FRAME_MESSAGE_MAX:
        raise ValueError("frame: length outside 1..frame_message_max")
    return struct.pack(">I", len(message)) + message


class FrameReader:
    """`u32 BE length ‖ body`; a length of 0 or above the limit closes BEFORE the body is waited for (the same rule as the app's frame reader)"""

    def __init__(self) -> None:
        self._buf = bytearray()
        self._closed = False

    def feed(self, data: bytes) -> list[bytes]:
        if self._closed:
            raise DoorChannelError("closed")
        if len(data) > FEED_MAX:
            self._closed = True                               # (the frames this call would cut out of it are bounded by the piece; the piece is bounded here)
            raise DoorChannelError("too_long")
        self._buf += data
        out: list[bytes] = []
        while True:
            if len(self._buf) < 4:
                break
            (n,) = struct.unpack(">I", bytes(self._buf[:4]))
            if n == 0:
                self._closed = True
                raise DoorChannelError("bad_frame")
            if n > FRAME_MESSAGE_MAX:
                self._closed = True
                raise DoorChannelError("too_long")
            if len(self._buf) < 4 + n:
                break
            out.append(bytes(self._buf[4:4 + n]))
            del self._buf[:4 + n]
        return out


@dataclass
class Received:
    """what one message made: messages to send back (already framed-ready bodies, in order) and request payloads that passed every check"""

    to_send: list[bytes] = field(default_factory=list)
    payloads: list[bytes] = field(default_factory=list)


class ServerChannel:
    """the server's side. Use: `first = ch.start()` (send it), then `ch.receive(message)` for each framed message read; after `ch.open`, `ch.seal(payload)` makes a RECORD to send."""

    def __init__(self, key: bytes, *, id_server: bytes, id_supervisor: bytes, _nonce: bytes | None = None) -> None:
        if len(key) != 32 or len(id_server) != 4 or len(id_supervisor) != 4:
            raise ValueError("door channel: key must be 32 bytes and each identity 4")
        self._key: bytes | None = key
        self._id_srv, self._id_sup = id_server, id_supervisor
        self._nonce_srv = _nonce if _nonce is not None else secrets.token_bytes(NONCE_LEN)
        self._nonce_sup: bytes | None = None
        self._k_send: bytes | None = None      # server → supervisor
        self._k_recv: bytes | None = None      # supervisor → server
        self._started = False
        self._got_hello = False
        self._got_proof = False
        self._sent_proof = False
        self._closed = False
        self._seq_send = 0
        self._seq_recv = 0

    # ── state ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    @property
    def closed(self) -> bool:
        return self._closed

    @property
    def open(self) -> bool:
        """both proofs passed (ours sent, theirs verified) and nothing closed it"""
        return not self._closed and self._got_proof and self._sent_proof

    def _close(self, reason: str) -> DoorChannelError:
        self._closed = True
        self._key = self._k_send = self._k_recv = None        # §1: a closed channel erases its key
        return DoorChannelError(reason)

    def close(self, reason: str = "closed") -> None:
        self._close(reason)

    # ── start ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    def start(self) -> bytes:
        """our HELLO (both sides send one first)"""
        if self._closed or self._started:
            raise DoorChannelError("closed" if self._closed else "already_started")
        self._started = True
        return bytes([T_HELLO, VERSION]) + self._nonce_srv

    # ── receive ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    def receive(self, message: bytes) -> Received:
        if self._closed:
            raise DoorChannelError("closed")
        if not self._started or not message:
            raise self._close("bad_message")
        t = message[0]
        if t == T_HELLO:
            return self._on_hello(message)
        if t == T_PROOF:
            return self._on_proof(message)
        if t == T_RECORD:
            return self._on_record(message)
        raise self._close("bad_message")

    def _on_hello(self, m: bytes) -> Received:
        if self._got_hello or len(m) != 2 + NONCE_LEN:
            raise self._close("bad_hello")
        if m[1] != VERSION:
            raise self._close("bad_version")
        self._got_hello = True
        self._nonce_sup = m[2:]
        key = self._key
        assert key is not None
        # the server's PROOF answers the supervisor's HELLO: asker = the supervisor's nonce, answerer = ours
        proof = bytes([T_PROOF]) + _mac(key, _lp(_LABEL_PROOF["server"]), _lp(self._nonce_sup), _lp(self._nonce_srv), _lp(self._id_srv), _lp(self._id_sup))
        self._k_send = _mac(key, _lp(_LABEL_KEY["srv2sup"]), _lp(self._nonce_srv), _lp(self._nonce_sup), _lp(self._id_srv), _lp(self._id_sup))
        self._k_recv = _mac(key, _lp(_LABEL_KEY["sup2srv"]), _lp(self._nonce_srv), _lp(self._nonce_sup), _lp(self._id_srv), _lp(self._id_sup))
        self._sent_proof = True
        return Received(to_send=[proof])

    def _on_proof(self, m: bytes) -> Received:
        if not self._got_hello or self._got_proof or len(m) != 1 + MAC_LEN or self._key is None or self._nonce_sup is None:
            raise self._close("bad_proof")
        # the supervisor's PROOF answers OUR HELLO: asker = our nonce, answerer = the supervisor's — a reflected PROOF of ours does not fit
        want = bytes([T_PROOF]) + _mac(self._key, _lp(_LABEL_PROOF["supervisor"]), _lp(self._nonce_srv), _lp(self._nonce_sup), _lp(self._id_srv), _lp(self._id_sup))
        if not hmac.compare_digest(m, want):
            raise self._close("bad_proof")
        self._got_proof = True
        return Received()

    def _on_record(self, m: bytes) -> Received:
        if not self.open or self._k_recv is None:
            raise self._close("record_before_auth")
        if len(m) < 1 + 8 + 4 + MAC_LEN:
            raise self._close("bad_record")
        seq, n = struct.unpack(">QI", m[1:13])
        if n > RECORD_PAYLOAD_MAX or len(m) != 13 + n + MAC_LEN:
            raise self._close("bad_record")
        payload, tag = m[13:13 + n], m[13 + n:]
        if not hmac.compare_digest(tag, _mac(self._k_recv, m[:13], payload)):
            raise self._close("bad_mac")
        if seq != self._seq_recv or seq >= SEQ_LIMIT:
            raise self._close("bad_seq")
        self._seq_recv += 1
        return Received(payloads=[payload])

    # ── send ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    def seal(self, payload: bytes) -> bytes:
        """a RECORD of ours (the caller frames it). The number must stay below 2^53 − 1; at the limit the channel closes (the door is opened anew with a new key)."""
        if not self.open or self._k_send is None:
            raise DoorChannelError("closed" if self._closed else "not_open")
        if len(payload) > RECORD_PAYLOAD_MAX:
            raise self._close("too_long")                    # our own record above the contract's limit is a failure like any other: the channel closes, the key goes
        if self._seq_send >= SEQ_LIMIT:
            raise self._close("seq_limit")
        head = bytes([T_RECORD]) + struct.pack(">QI", self._seq_send, len(payload))
        self._seq_send += 1
        return head + payload + _mac(self._k_send, head, payload)
