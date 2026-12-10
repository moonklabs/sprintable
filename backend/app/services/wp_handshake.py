"""[SID:5153 · connect step C1] THE WORK-SPACE HANDSHAKE, v1 — the bytes, the transcript hashes, the signatures and the key schedule (ac0 design v2.1 R1 · R6), as ONE reference implementation.

Three programs speak this: the phone (A), the main computer (H) and the server (which cannot read the pipe, and does not know the shared key, but RECOMPUTES the transcript and checks both signatures before it issues a
session). The words they all follow are `contracts/wp-handshake-v1.json`; this module builds that file (`backend/tests/test_5153_wp_handshake_contract.py` fails when the two differ) and the server's exchange door (C2) calls
`verify_exchange`. Nothing here touches a database, a socket or a clock — and since M5 (`contracts/wp-handshake-m5-clock-contract.md`) nothing here COMPARES a clock either: `ts_A` and `ts_H` are values the transcript binds, not times anyone is checked against.

WHERE THIS DIFFERS FROM THE DESIGN TEXT (said once, here; the JSON repeats it in `about`):
  · `x_id` is 32 bytes in M1 (the offer made 256-bit values; the design said 16);
  · `gen` in M1 is the PAIRING's generation (u32; a generation beyond 2^32-1 cannot be put on the wire and is refused at the offer's side of the contract, never wrapped);
  · T2 carries `setup_id` once and no `host_id`: a computer is identified by its setup (design R1 had both);
  · the AEAD's AAD carries the length of the SEALED record (ciphertext ‖ tag — the number the outer record carries).

Encodings: integers are big-endian; every field has a fixed length (the table is all there is: no option, no variable order); a message whose length is not the table's is refused. A signature is raw `r ‖ s`, 64 bytes
(P-256, SHA-256), never DER; signing is deterministic (RFC 6979) wherever the vectors are made. A public key on the wire is the uncompressed point, 65 bytes (0x04 ‖ X ‖ Y).
"""
from __future__ import annotations

import hashlib
import hmac
from dataclasses import dataclass

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from cryptography.hazmat.primitives.kdf.hkdf import HKDFExpand

VER = 1
# M5 (12-10): there is NO clock window. The three programs no longer have to agree on the time; freshness is the attempt's own random values (n_A · n_H · E_A · E_H · pipe_id) bound into T1/T2, and replay of an exchange is
# stopped by the ONE-TIME x_id (spent in `wp_exchange_spend`) — not by a clock. `ts_A` / `ts_H` stay in the bytes as transcript-bound values (u64, any value).
PREFIX = b"sprintable/wp/v1/"
LABEL_T1, LABEL_T2, LABEL_T3 = PREFIX + b"t1", PREFIX + b"t2", PREFIX + b"t3"
LABEL_SIG_H, LABEL_SIG_A = PREFIX + b"sigH", PREFIX + b"sigA"
LABEL_MAC_A, LABEL_MAC_H = PREFIX + b"macA", PREFIX + b"macH"
LABEL_HOSTKEY = PREFIX + b"hostkey"  # the proof of possession of a computer's signing key (`host_key_message`)
KDF_LABELS = {"a2h": b"wp1 a2h", "h2a": b"wp1 h2a", "cfA": b"wp1 cfA", "cfH": b"wp1 cfH", "sid": b"wp1 sid"}
DIR_A2H, DIR_H2A = 0x01, 0x02

M1_LEN = 1 + 16 + 16 + 4 + 32 + 32 + 8 + 32  # ver · pipe_id · A_id · gen · E_A · n_A · ts_A_ms · x_id
M2_LEN = 1 + 32 + 32 + 8 + 64  # ver · E_H · n_H · ts_H_ms · sigH
M3_LEN = 64 + 32  # sigA · mac_A
M4_LEN = 32  # mac_H

_ORDER = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551  # the order n of the P-256 group: a signature is valid only for 1 <= r < n and 1 <= s < n (checked here, not left to the library)

# the u-coordinates of the eight points of small order on Curve25519 (x = 0, 1, -1 and the two of order 8): a peer's ephemeral key that reduces to one of them (the top bit masked, then mod p) is refused
_P = 2**255 - 19
_SMALL_ORDER_U = frozenset({0, 1, _P - 1,
                            325606250916557431795983626356110631294008115727848805560023387167927233504,
                            39382357235489614581723060781553021112529911719440698176882885853963445705823})


class HandshakeError(Exception):
    """a message or a proof the contract refuses; `word` is a fixed short word (it never carries a value that was sent)"""

    def __init__(self, word: str) -> None:
        super().__init__(word)
        self.word = word


def u32(n: int) -> bytes:
    return n.to_bytes(4, "big")


def u64(n: int) -> bytes:
    return n.to_bytes(8, "big")


def H(*parts: bytes) -> bytes:
    h = hashlib.sha256()
    for p in parts:
        h.update(p)
    return h.digest()


@dataclass(frozen=True)
class M1:
    pipe_id: bytes
    a_id: bytes
    gen: int
    e_a: bytes
    n_a: bytes
    ts_a_ms: int
    x_id: bytes

    def encode(self) -> bytes:
        for name, v, n in (("pipe_id", self.pipe_id, 16), ("a_id", self.a_id, 16), ("e_a", self.e_a, 32), ("n_a", self.n_a, 32), ("x_id", self.x_id, 32)):
            if len(v) != n:
                raise HandshakeError(f"m1_{name}_length")
        if not 0 <= self.gen < 2**32 or not 0 <= self.ts_a_ms < 2**64:
            raise HandshakeError("m1_number")
        return bytes([VER]) + self.pipe_id + self.a_id + u32(self.gen) + self.e_a + self.n_a + u64(self.ts_a_ms) + self.x_id


def parse_m1(raw: bytes) -> M1:
    if len(raw) != M1_LEN:
        raise HandshakeError("m1_length")
    if raw[0] != VER:
        raise HandshakeError("m1_version")
    o = 1
    pipe_id, a_id = raw[o:o + 16], raw[o + 16:o + 32]
    o += 32
    gen = int.from_bytes(raw[o:o + 4], "big")
    o += 4
    e_a, n_a = raw[o:o + 32], raw[o + 32:o + 64]
    o += 64
    ts = int.from_bytes(raw[o:o + 8], "big")
    o += 8
    return M1(pipe_id=pipe_id, a_id=a_id, gen=gen, e_a=e_a, n_a=n_a, ts_a_ms=ts, x_id=raw[o:o + 32])


def is_small_order(point: bytes) -> bool:
    """an X25519 public key of the wrong length, or one of the small-order points in any of their encodings (the top bit is ignored by the curve; p, p+1 are 0, 1)"""
    if len(point) != 32:
        return True
    return (int.from_bytes(point, "little") & ((1 << 255) - 1)) % _P in _SMALL_ORDER_U


def t1(m1_bytes: bytes) -> bytes:
    return H(LABEL_T1, m1_bytes)


def t2(t1_: bytes, e_h: bytes, n_h: bytes, pub_a_raw: bytes, pub_h_raw: bytes, setup_id: bytes, ts_h_ms: int) -> bytes:
    if len(t1_) != 32 or len(e_h) != 32 or len(n_h) != 32 or len(pub_a_raw) != 65 or len(pub_h_raw) != 65 or len(setup_id) != 16 or not 0 <= ts_h_ms < 2**64:
        raise HandshakeError("t2_input")
    return H(LABEL_T2, t1_, e_h, n_h, H(pub_a_raw), H(pub_h_raw), setup_id, u64(ts_h_ms))


def t3(t2_: bytes, sig_h: bytes) -> bytes:
    if len(t2_) != 32 or len(sig_h) != 64:
        raise HandshakeError("t3_input")
    return H(LABEL_T3, t2_, sig_h)


def sig_h_input(t2_: bytes) -> bytes:
    return LABEL_SIG_H + t2_


def sig_a_input(t3_: bytes) -> bytes:
    return LABEL_SIG_A + t3_


def host_key_message(setup_id: bytes, pub_h_raw: bytes, ts_ms: int) -> bytes:
    """what the computer signs with the new signing key to register it: the key is proved to be held by the one who sends it, for THIS computer, now"""
    if len(setup_id) != 16 or len(pub_h_raw) != 65 or not 0 <= ts_ms < 2**64:
        raise HandshakeError("hostkey_input")
    return LABEL_HOSTKEY + setup_id + pub_h_raw + u64(ts_ms)


def public_key_from_raw(raw: bytes) -> ec.EllipticCurvePublicKey:
    if len(raw) != 65 or raw[0] != 4:
        raise HandshakeError("public_key")
    try:
        return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)  # (also refuses a point that is not on the curve)
    except ValueError as exc:
        raise HandshakeError("public_key") from exc


def raw_from_spki(spki_der: bytes) -> bytes:
    """the uncompressed point of a P-256 key stored as SPKI DER (the phone's registered key)"""
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_der_public_key

    try:
        key = load_der_public_key(spki_der)
        if not isinstance(key, ec.EllipticCurvePublicKey) or key.curve.name != "secp256r1":
            raise HandshakeError("public_key")
        return key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    except ValueError as exc:
        raise HandshakeError("public_key") from exc


def sign(private_key: ec.EllipticCurvePrivateKey, message: bytes) -> bytes:
    """raw r ‖ s, deterministic (RFC 6979)"""
    r, s = utils.decode_dss_signature(private_key.sign(message, ec.ECDSA(hashes.SHA256(), deterministic_signing=True)))
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def verify(pub_raw: bytes, signature: bytes, message: bytes) -> bool:
    """the signature is exactly 64 bytes (63, 65, DER and the like are refused before any arithmetic) and valid for this key and message"""
    if len(signature) != 64:
        return False
    key = public_key_from_raw(pub_raw)
    r, s = int.from_bytes(signature[:32], "big"), int.from_bytes(signature[32:], "big")
    if not (1 <= r < _ORDER and 1 <= s < _ORDER):
        return False
    try:
        key.verify(utils.encode_dss_signature(r, s), message, ec.ECDSA(hashes.SHA256()))
        return True
    except InvalidSignature:
        return False


@dataclass(frozen=True)
class ExchangeRecord:
    """what the server holds for the x_id: the fields of M1 it must find unchanged"""

    pipe_id: bytes
    a_id: bytes
    gen: int
    x_id: bytes


def verify_exchange(*, m1: bytes, e_h: bytes, n_h: bytes, ts_h_ms: int, sig_h: bytes, sig_a: bytes, pub_h_raw: bytes, pub_a_raw: bytes,
                    setup_id: bytes, record: ExchangeRecord) -> bytes:
    """THE SERVER'S LOOK at an exchange (design R6-2): M1 is the one the record says (pipe · phone key · generation · x_id), neither ephemeral key is a small-order point,
    the transcript is RECOMPUTED from the two registered public keys (never from keys the message carries), and both signatures hold: sigH over T2 with the computer's key, sigA over T3 (which contains sigH)
    with the phone's. Returns T3. Refuses with a fixed word; the caller answers every word the same way."""
    parsed = parse_m1(m1)
    if not (hmac.compare_digest(parsed.pipe_id, record.pipe_id) and hmac.compare_digest(parsed.a_id, record.a_id) and parsed.gen == record.gen
            and hmac.compare_digest(parsed.x_id, record.x_id)):
        raise HandshakeError("m1_record")
    if len(e_h) != 32 or len(n_h) != 32 or is_small_order(parsed.e_a) or is_small_order(e_h):
        raise HandshakeError("ephemeral")
    if len(sig_h) != 64 or len(sig_a) != 64:
        raise HandshakeError("signature_length")
    t2_ = t2(t1(m1), e_h, n_h, pub_a_raw, pub_h_raw, setup_id, ts_h_ms)
    if not verify(pub_h_raw, sig_h, sig_h_input(t2_)):
        raise HandshakeError("sig_h")
    t3_ = t3(t2_, sig_h)
    if not verify(pub_a_raw, sig_a, sig_a_input(t3_)):
        raise HandshakeError("sig_a")
    return t3_


@dataclass(frozen=True)
class Keys:
    """what each end derives once both have T2 (the server never does): the two record keys, the two confirmation keys, the session id"""

    k_a2h: bytes
    k_h2a: bytes
    k_cf_a: bytes
    k_cf_h: bytes
    sid: bytes


def derive_keys(secret: bytes, peer_public: bytes, t2_: bytes) -> Keys:
    """X25519 with the peer's ephemeral key, then HKDF: extract with T2 as the salt, expand per label (info = label ‖ 0x00 ‖ T2). A peer key of small order, or a shared secret that is all zero, is refused"""
    if is_small_order(peer_public):
        raise HandshakeError("ephemeral")
    try:
        shared = X25519PrivateKey.from_private_bytes(secret).exchange(X25519PublicKey.from_public_bytes(peer_public))
    except ValueError as exc:
        raise HandshakeError("ephemeral") from exc
    if shared == bytes(32):
        raise HandshakeError("ephemeral")
    prk = hmac.new(t2_, shared, hashlib.sha256).digest()

    def expand(label: bytes, n: int) -> bytes:
        return HKDFExpand(algorithm=hashes.SHA256(), length=n, info=label + b"\x00" + t2_).derive(prk)

    return Keys(k_a2h=expand(KDF_LABELS["a2h"], 32), k_h2a=expand(KDF_LABELS["h2a"], 32), k_cf_a=expand(KDF_LABELS["cfA"], 32),
                k_cf_h=expand(KDF_LABELS["cfH"], 32), sid=expand(KDF_LABELS["sid"], 16))


def mac_a(keys: Keys, t3_: bytes) -> bytes:
    return hmac.new(keys.k_cf_a, LABEL_MAC_A + t3_ + b"\x01", hashlib.sha256).digest()


def mac_h(keys: Keys, t3_: bytes) -> bytes:
    return hmac.new(keys.k_cf_h, LABEL_MAC_H + t3_ + b"\x02", hashlib.sha256).digest()


def record_nonce(counter: int) -> bytes:
    if not 0 <= counter < 2**32:  # the contract ends a connection at 2^32 records (the real limit is far below)
        raise HandshakeError("counter")
    return bytes(4) + u64(counter)


def _direction(direction: int) -> bytes:
    if direction not in (DIR_A2H, DIR_H2A):
        raise HandshakeError("direction")
    return bytes([direction])


def seal_record(key: bytes, direction: int, sid: bytes, counter: int, plaintext: bytes) -> bytes:
    return ChaCha20Poly1305(key).encrypt(record_nonce(counter), plaintext, _direction(direction) + u32(len(plaintext) + 16) + sid)  # the AAD carries the length of the SEALED record (ciphertext + tag): the number the outer record carries


def open_record(key: bytes, direction: int, sid: bytes, counter: int, sealed: bytes) -> bytes:
    aad_direction = _direction(direction)
    nonce = record_nonce(counter)
    if len(sealed) < 16:
        raise HandshakeError("record")
    try:
        return ChaCha20Poly1305(key).decrypt(nonce, sealed, aad_direction + u32(len(sealed)) + sid)
    except Exception as exc:  # noqa: BLE001 — any failure ends the connection; nothing says why
        raise HandshakeError("record") from exc
