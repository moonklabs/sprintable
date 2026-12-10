"""[SID:5153 · connect step C1] the work-space handshake CONTRACT: `contracts/wp-handshake-v1.json` is the one file the server, the computer (TypeScript) and the phone read.

This file BUILDS the vectors from fixed secrets with the reference module (`app/services/wp_handshake.py`) and fails when the JSON in the repository differs by a byte (`WP_HANDSHAKE_REGEN=1` rewrites it — a change of the file is a change of the contract and a reviewer sees it as one).
It then holds every negative vector: the server's look (`verify_exchange`) and the parsers refuse each with its fixed word, and the positive vector passes.

RED when: a field of M1 changes place or size, a label changes, T2 loses an input, the signature check accepts a short · long · DER signature or a wrong key, a small-order key is let through, the key schedule changes (the expected bytes are in the file), the record AAD changes.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app.services import wp_handshake as hs

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "wp-handshake-v1.json"

# fixed secrets: the whole file is reproducible
SK_A = ec.derive_private_key(0x1111111111111111111111111111111111111111111111111111111111111111, ec.SECP256R1())  # the phone's signing key (P-256)
SK_H = ec.derive_private_key(0x2222222222222222222222222222222222222222222222222222222222222222, ec.SECP256R1())  # the computer's signing key (P-256)
SK_OTHER = ec.derive_private_key(0x3333333333333333333333333333333333333333333333333333333333333333, ec.SECP256R1())
EPH_A_SECRET = bytes(range(1, 33))
EPH_H_SECRET = bytes(range(101, 133))
PIPE_ID = bytes.fromhex("a1" * 16)
A_ID = bytes.fromhex("b2" * 16)
SETUP_ID = bytes.fromhex("c3" * 16)
X_ID = bytes.fromhex("d4" * 32)
N_A = bytes.fromhex("e5" * 32)
N_H = bytes.fromhex("f6" * 32)
GEN = 7
NOW_MS = 1_800_000_000_000
TS_A = NOW_MS - 1_000
TS_H = NOW_MS - 500
PLAINTEXT_A2H = b"hello host"
PLAINTEXT_H2A = b"hello phone"


def _raw_pub(sk: ec.EllipticCurvePrivateKey) -> bytes:
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    return sk.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def _x25519_public(secret: bytes) -> bytes:
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    return X25519PrivateKey.from_private_bytes(secret).public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


def _flip(b: bytes, bit: int = 0) -> bytes:
    out = bytearray(b)
    out[bit // 8] ^= 1 << (bit % 8)
    return bytes(out)


def build() -> dict:
    pub_a, pub_h = _raw_pub(SK_A), _raw_pub(SK_H)
    e_a, e_h = _x25519_public(EPH_A_SECRET), _x25519_public(EPH_H_SECRET)
    m1 = hs.M1(pipe_id=PIPE_ID, a_id=A_ID, gen=GEN, e_a=e_a, n_a=N_A, ts_a_ms=TS_A, x_id=X_ID).encode()
    T1 = hs.t1(m1)
    T2 = hs.t2(T1, e_h, N_H, pub_a, pub_h, SETUP_ID, TS_H)
    sig_h = hs.sign(SK_H, hs.sig_h_input(T2))
    T3 = hs.t3(T2, sig_h)
    sig_a = hs.sign(SK_A, hs.sig_a_input(T3))
    keys_a = hs.derive_keys(EPH_A_SECRET, e_h, T2)
    keys_h = hs.derive_keys(EPH_H_SECRET, e_a, T2)
    assert keys_a == keys_h
    k = keys_a
    macA, macH = hs.mac_a(k, T3), hs.mac_h(k, T3)
    m2 = bytes([hs.VER]) + e_h + N_H + hs.u64(TS_H) + sig_h
    m3 = sig_a + macA
    m4 = macH
    sealed_a2h = hs.seal_record(k.k_a2h, hs.DIR_A2H, k.sid, 0, PLAINTEXT_A2H)
    sealed_h2a = hs.seal_record(k.k_h2a, hs.DIR_H2A, k.sid, 0, PLAINTEXT_H2A)
    host_key_ts = NOW_MS
    host_key_msg = hs.host_key_message(SETUP_ID, pub_h, host_key_ts)
    host_key_sig = hs.sign(SK_H, host_key_msg)
    X = lambda b: b.hex()  # noqa: E731
    valid = {
        "m1": X(m1), "e_h": X(e_h), "n_h": X(N_H), "ts_h_ms": TS_H, "sig_h": X(sig_h), "sig_a": X(sig_a),
        "pub_h_raw": X(pub_h), "pub_a_raw": X(pub_a), "setup_id": X(SETUP_ID), "now_ms": NOW_MS,
        "record": {"pipe_id": X(PIPE_ID), "a_id": X(A_ID), "gen": GEN, "x_id": X(X_ID)},
    }

    def neg(name: str, word: str, **replace) -> dict:
        """a negative vector is the positive `server_look` with the named fields REPLACED (`record_<field>` replaces a field of the record)"""
        return {"name": name, "expect": word, "replace": replace}

    low = [bytes(32), bytes([1]) + bytes(31), bytes.fromhex("e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800"),
           bytes.fromhex("5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157"), bytes.fromhex("ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"),
           bytes.fromhex("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"), bytes.fromhex("eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"),
           bytes([0]) * 31 + bytes([0x80])]  # (the last: zero with the top bit set — the curve ignores that bit)

    def m1_with_e_a(point: bytes) -> bytes:
        return hs.M1(pipe_id=PIPE_ID, a_id=A_ID, gen=GEN, e_a=point, n_a=N_A, ts_a_ms=TS_A, x_id=X_ID).encode()

    YEAR_MS = 365 * 24 * 3600 * 1000

    def clock_positive(name: str, ts_a: int | None = None, ts_h: int | None = None, **replace) -> dict:
        """a positive vector that the old 30 s window refused: the `server_look` with a clock context and/or ts values replaced and EVERY dependent value re-signed (M1 → T1 → T2 → sigH → T3 → sigA); `T3` is what the look must return"""
        ta, th = TS_A if ts_a is None else ts_a, TS_H if ts_h is None else ts_h
        m1_ = hs.M1(pipe_id=PIPE_ID, a_id=A_ID, gen=GEN, e_a=e_a, n_a=N_A, ts_a_ms=ta, x_id=X_ID).encode()
        t2_ = hs.t2(hs.t1(m1_), e_h, N_H, pub_a, pub_h, SETUP_ID, th)
        sh = hs.sign(SK_H, hs.sig_h_input(t2_))
        t3_ = hs.t3(t2_, sh)
        sa = hs.sign(SK_A, hs.sig_a_input(t3_))
        rep = dict(replace)
        if ts_a is not None or ts_h is not None:
            rep.update(m1=X(m1_), ts_h_ms=th if th < 2**53 else str(th), sig_h=X(sh), sig_a=X(sa))  # a JSON number cannot carry a u64 above 2^53 to a JavaScript reader: those travel as a decimal string
        return {"name": name, "expect": "ok", "replace": rep, "T3": X(t3_)}

    clock_positives = [
        clock_positive("the server's clock is 30,001 ms after the M1's ts_A (the old «M1 clock too early»)", now_ms=TS_A + 30_001),
        clock_positive("the server's clock is 30,001 ms before the M1's ts_A (the old «M1 clock too late»)", now_ms=TS_A - 30_001),
        clock_positive("the M2's ts_H is 30,001 ms ahead of the server's clock, signed for that ts (the old «M2 clock outside the window»)", ts_h=NOW_MS + 30_001),
        clock_positive("ts_A and ts_H a year before the server's clock", ts_a=NOW_MS - YEAR_MS, ts_h=NOW_MS - YEAR_MS),
        clock_positive("ts_A and ts_H a year after the server's clock", ts_a=NOW_MS + YEAR_MS, ts_h=NOW_MS + YEAR_MS),
        clock_positive("ts_A = 0 and ts_H = 0", ts_a=0, ts_h=0),
        clock_positive("ts_A = 1 and ts_H = 1", ts_a=1, ts_h=1),
        clock_positive("ts_A = 2^53 - 1 and ts_H = 2^53 - 1", ts_a=2**53 - 1, ts_h=2**53 - 1),
        clock_positive("ts_A = 2^64 - 1 and ts_H = 2^64 - 1 (u64 maximum: the server's look reads u64)", ts_a=2**64 - 1, ts_h=2**64 - 1),
    ]
    der = __import__("cryptography.hazmat.primitives.asymmetric.utils", fromlist=["x"]).encode_dss_signature(int.from_bytes(sig_h[:32], "big"), int.from_bytes(sig_h[32:], "big"))
    negatives = [
        neg("M1 one byte short", "m1_length", m1=X(m1[:-1])),
        neg("M1 one byte long", "m1_length", m1=X(m1 + b"\x00")),
        neg("M1 version 2", "m1_version", m1=X(bytes([2]) + m1[1:])),
        neg("M1 names another pipe", "m1_record", m1=X(m1[:1] + bytes.fromhex("a2" * 16) + m1[17:])),
        neg("M1 names another phone key", "m1_record", record_a_id=X(bytes.fromhex("b3" * 16))),
        neg("M1 carries another generation", "m1_record", record_gen=GEN + 1),
        neg("M1 carries another x_id", "m1_record", record_x_id=X(bytes.fromhex("d5" * 32))),
        neg("sigH one bit flipped", "sig_h", sig_h=X(_flip(sig_h, 100))),
        neg("sigH 63 bytes", "signature_length", sig_h=X(sig_h[:-1])),
        neg("sigH 65 bytes", "signature_length", sig_h=X(sig_h + b"\x00")),
        neg("sigH in DER", "signature_length", sig_h=X(der)),
        neg("sigH with r = 0", "sig_h", sig_h=X(bytes(32) + sig_h[32:])),
        neg("sigH with s = 0", "sig_h", sig_h=X(sig_h[:32] + bytes(32))),
        neg("sigH with r = n (the group order)", "sig_h", sig_h=X((0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551).to_bytes(32, "big") + sig_h[32:])),
        neg("sigH with s = n (the group order)", "sig_h", sig_h=X(sig_h[:32] + (0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551).to_bytes(32, "big"))),
        neg("sigH with r = 2^256 - 1", "sig_h", sig_h=X(b"\xff" * 32 + sig_h[32:])),
        neg("sigH padded to 65 bytes with the same value", "signature_length", sig_h=X(sig_h[:32] + b"\x00" + sig_h[32:])),
        neg("sigH by the wrong key", "sig_h", sig_h=X(hs.sign(SK_OTHER, hs.sig_h_input(hs.t2(hs.t1(m1), e_h, N_H, pub_a, pub_h, SETUP_ID, TS_H))))),
        neg("sigA one bit flipped", "sig_a", sig_a=X(_flip(sig_a, 3))),
        neg("sigA 63 bytes", "signature_length", sig_a=X(sig_a[:-1])),
        neg("sigA over T2 instead of T3", "sig_a", sig_a=X(hs.sign(SK_A, hs.sig_a_input(T2)))),
        neg("sigA by the wrong key", "sig_a", sig_a=X(hs.sign(SK_OTHER, hs.sig_a_input(T3)))),
        neg("host key of another computer", "sig_h", pub_h_raw=X(_raw_pub(SK_OTHER))),
        neg("phone key of another phone", "sig_h", pub_a_raw=X(_raw_pub(SK_OTHER))),
        neg("another setup id", "sig_h", setup_id=X(bytes.fromhex("c4" * 16))),
        neg("E_H one bit flipped", "sig_h", e_h=X(_flip(e_h))),
        neg("n_H one bit flipped", "sig_h", n_h=X(_flip(N_H))),
        neg("E_H 31 bytes", "ephemeral", e_h=X(e_h[:-1])),
    ] + [neg(f"E_H is a small-order point ({i})", "ephemeral", e_h=X(p)) for i, p in enumerate(low)
         ] + [neg(f"E_A is a small-order point ({i})", "ephemeral", m1=X(m1_with_e_a(p))) for i, p in enumerate(low)]
    # an E_A or E_H that changed is also a record mismatch only when the record carried it: the record does not, so the small-order word wins in both lists
    # (the point's own check comes after the record's fields, which are unchanged here)
    return {
        "about": ("story 5153 · connect step C1: the work-space handshake v1 — bytes, transcript hashes, signatures and key schedule that the PHONE (A), the COMPUTER (H) and the SERVER share. "
                  "Built by backend/tests/test_5153_wp_handshake_contract.py from fixed secrets; the reference module is backend/app/services/wp_handshake.py. Every integer is big-endian, every field has a fixed length, "
                  "a message of any other length is refused. Differences from the design text (ac0 v2.1 R1): x_id is 32 bytes; gen is the pairing's generation (u32); T2 carries setup_id once and no host_id; the record AAD carries the length of the sealed record (ciphertext ‖ tag)."),
        "version": hs.VER,
        "clock_rule": ("M5 (the app's clock contract, rules R1-R3 · R8): there is NO clock window. ts_A (M1) and ts_H (M2) are u64 big-endian milliseconds written by their sender's own clock, which may be wrong; they are bound into T1 / T2 "
                       "and are never compared with any clock by the phone, the computer or the server. Freshness is the attempt's own random values (n_A · n_H · E_A · E_H · pipe_id) bound into the transcript; replay of an exchange is stopped by the "
                       "one-time x_id. The only value check left is on the computer: a ts_A above 2^53 - 1 cannot be handed to its registry as a number and is refused (`clock`) by the machine — the server's look reads u64 and has no such limit. The server as a whole has exactly one limit on the value, and it is a shape check, not a clock comparison: the exchange route accepts `ts_h_ms` only as a JSON integer with 0 <= ts < 2^63 (a value outside it is the route's one 422), so an honest computer never reaches it; ts_A is inside M1 as 8 bytes and has no limit beyond that u64 encoding (0 <= ts_A < 2^64). "
                       "`positive.server_look.now_ms` is kept only as the clock the machines' tests run at; the server's look does not read it. `clock_positives` lists clock situations that the old window refused and that now pass, each with the T3 it must return."),
        "labels": {"t1": hs.LABEL_T1.decode(), "t2": hs.LABEL_T2.decode(), "t3": hs.LABEL_T3.decode(), "sigH": hs.LABEL_SIG_H.decode(), "sigA": hs.LABEL_SIG_A.decode(),
                   "macA": hs.LABEL_MAC_A.decode(), "macH": hs.LABEL_MAC_H.decode(), "hostkey": hs.LABEL_HOSTKEY.decode(), "kdf": {k_: v.decode() for k_, v in hs.KDF_LABELS.items()}},
        "normative": [
            "Every message of this contract is the plain concatenation of the fields of its `layout` row, in that order, each of exactly the listed length. There is no length prefix, no padding, no optional field and no other order. A message whose total length differs from its row is refused and the pipe is closed.",
            "Integers are unsigned and big-endian: u32 is 4 bytes, u64 is 8 bytes (ts_*_ms are milliseconds since the Unix epoch).",
            "If a field of variable length is ever added to a message or to a hash input, it carries a u32 length prefix and `ver` is raised. No version-1 message or hash input gets a variable-length field by any other means.",
            "`gen` is the pairing's generation as u32. A generation that does not fit 32 bits is never truncated: the offer is refused instead (design ac0 v2.1 R1 said x_id 16 bytes, host_id and u32-prefixed bytes fields; this contract replaces those three lines by the three below).",
            "x_id is 32 bytes (the server makes 256-bit values; the same as the merged exchange record).",
            "There is no host_id. The computer is bound into the signed transcript by two inputs of T2: setup_id (16 bytes) and SHA-256(pubH_raw), the computer's signing key, which is registered once for a setup and cannot be changed.",
            "A public key on the wire and in a hash input is the uncompressed point: 0x04 || X (32 bytes, big-endian) || Y (32 bytes, big-endian), 65 bytes. A point that is not on the curve P-256 is refused. SPKI/DER is a storage form and never appears in a message or a hash input.",
            "A signature is exactly 64 bytes: r (32 bytes, big-endian) || s (32 bytes, big-endian). It is valid only if 1 <= r < n and 1 <= s < n (n = the group order 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551) and ECDSA-P256-SHA256 verifies it. DER, 63 or 65 bytes, and a second encoding of the same (r, s) are refused before any verification. A high s is not refused (sigH is part of T3, which sigA signs, so a malleated sigH changes T3).",
            "A signer may sign deterministically (RFC 6979); a verifier must accept any valid signature.",
            "X25519 public keys are 32 bytes. A peer key whose value, with the top bit cleared and reduced modulo 2^255-19, is one of the five small-order u-coordinates (the u-coordinates of the eight small-order points) listed under `definitions.small_order`, and a key of any other length, is refused; so is an all-zero shared secret.",
            "A sealed record is ciphertext || 16-byte tag; one shorter than 16 bytes is refused. The nonce is 4 zero bytes || u64 counter, the counter starts at 0 for each direction and a counter that reaches 2^32 ends the connection. The AAD is one direction byte (0x01 phone to computer, 0x02 computer to phone) || u32 length of the sealed record (ciphertext || tag, the number the outer record carries) || sid. Any other direction byte is refused before anything is decrypted. A record that fails to open ends the connection; no counter is retried.",
            "Comparison of macs, hashes and keys is constant-time.",
            "A negative vector names the refusal word an implementation must reach; implementations may use their own error types but the same cause."
        ],
        "layout": {
            "M1": {"length": hs.M1_LEN, "fields": [["ver", 1], ["pipe_id", 16], ["A_id", 16], ["gen_u32", 4], ["E_A", 32], ["n_A", 32], ["ts_A_ms_u64", 8], ["x_id", 32]]},
            "M2": {"length": hs.M2_LEN, "fields": [["ver", 1], ["E_H", 32], ["n_H", 32], ["ts_H_ms_u64", 8], ["sigH", 64]]},
            "M3": {"length": hs.M3_LEN, "fields": [["sigA", 64], ["mac_A", 32]]},
            "M4": {"length": hs.M4_LEN, "fields": [["mac_H", 32]]},
        },
        "definitions": {
            "T1": "SHA-256(label.t1 || M1)", "T2": "SHA-256(label.t2 || T1 || E_H || n_H || SHA-256(pubA_raw) || SHA-256(pubH_raw) || setup_id || u64(ts_H_ms))", "T3": "SHA-256(label.t3 || T2 || sigH)",
            "sigH": "ECDSA-P256-SHA256 over (label.sigH || T2), raw r||s 64 bytes, RFC 6979", "sigA": "ECDSA-P256-SHA256 over (label.sigA || T3), raw r||s 64 bytes, RFC 6979",
            "prk": "HMAC-SHA256(key = T2, data = X25519 shared secret)", "expand": "HKDF-Expand(SHA-256, prk, info = kdf label || 0x00 || T2, length 32; 16 for sid)",
            "mac_A": "HMAC-SHA256(k_cfA, label.macA || T3 || 0x01)", "mac_H": "HMAC-SHA256(k_cfH, label.macH || T3 || 0x02)",
            "record": "ChaCha20-Poly1305, key k_a2h (phone to computer) or k_h2a, nonce = 4 zero bytes || u64 counter, AAD = direction byte (0x01 a2h, 0x02 h2a) || u32 length of the sealed record (ciphertext || tag, the number the outer record carries) || sid",
            "hostkey_proof": "the computer signs (label.hostkey || setup_id || pubH_raw || u64 ts_ms) with its signing key; the server refuses a ts more than 60 s from its clock",
            "small_order": "an X25519 public key that, with its top bit cleared and reduced mod 2^255-19, is one of the five u-coordinates {0, 1, p-1, 325606250916557431795983626356110631294008115727848805560023387167927233504, 39382357235489614581723060781553021112529911719440698176882885853963445705823} is refused, and so is an all-zero shared secret",
        },
        "secrets": {"A_scalar": "0x" + "11" * 32, "H_scalar": "0x" + "22" * 32, "eph_A_secret": X(EPH_A_SECRET), "eph_H_secret": X(EPH_H_SECRET)},
        "positive": {
            "inputs": {"pipe_id": X(PIPE_ID), "A_id": X(A_ID), "setup_id": X(SETUP_ID), "x_id": X(X_ID), "gen": GEN, "n_A": X(N_A), "n_H": X(N_H), "ts_A_ms": TS_A, "ts_H_ms": TS_H, "now_ms": NOW_MS,
                       "pubA_raw": X(pub_a), "pubH_raw": X(pub_h), "E_A": X(e_a), "E_H": X(e_h)},
            "M1": X(m1), "T1": X(T1), "T2": X(T2), "sigH": X(sig_h), "T3": X(T3), "sigA": X(sig_a), "M2": X(m2), "M3": X(m3), "M4": X(m4),
            "keys": {"k_a2h": X(k.k_a2h), "k_h2a": X(k.k_h2a), "k_cfA": X(k.k_cf_a), "k_cfH": X(k.k_cf_h), "sid": X(k.sid)}, "mac_A": X(macA), "mac_H": X(macH),
            "records": {"a2h_0": {"plaintext": X(PLAINTEXT_A2H), "sealed": X(sealed_a2h)}, "h2a_0": {"plaintext": X(PLAINTEXT_H2A), "sealed": X(sealed_h2a)}},
            "server_look": valid,
        },
        "hostkey_proof": {"setup_id": X(SETUP_ID), "pubH_raw": X(pub_h), "ts_ms": host_key_ts, "message": X(host_key_msg), "sig": X(host_key_sig)},
        "negatives": negatives,
        "clock_positives": clock_positives,
        "record_negatives": [
            {"name": "one bit of the sealed record flipped", "key": "k_a2h", "direction": 1, "counter": 0, "sealed": X(_flip(sealed_a2h, 5)), "expect": "record"},
            {"name": "the record opened with the other direction's byte", "key": "k_a2h", "direction": 2, "counter": 0, "sealed": X(sealed_a2h), "expect": "record"},
            {"name": "the record opened with direction 0", "key": "k_a2h", "direction": 0, "counter": 0, "sealed": X(sealed_a2h), "expect": "direction"},
            {"name": "the record opened with direction 3", "key": "k_a2h", "direction": 3, "counter": 0, "sealed": X(sealed_a2h), "expect": "direction"},
            {"name": "the record opened at counter 2^32 (the connection has ended)", "key": "k_a2h", "direction": 1, "counter": 2**32, "sealed": X(sealed_a2h), "expect": "counter"},
            {"name": "a sealed record shorter than the 16-byte tag", "key": "k_a2h", "direction": 1, "counter": 0, "sealed": X(sealed_a2h[:15]), "expect": "record"},
            {"name": "the record opened at counter 1", "key": "k_a2h", "direction": 1, "counter": 1, "sealed": X(sealed_a2h), "expect": "record"},
            {"name": "the record opened with the other direction's key", "key": "k_h2a", "direction": 1, "counter": 0, "sealed": X(sealed_a2h), "expect": "record"},
        ],
    }


def _json(d: dict) -> str:
    return json.dumps(d, indent=2, sort_keys=False, ensure_ascii=False) + "\n"


def test_the_contract_file_is_exactly_what_the_reference_module_builds():
    built = _json(build())
    if os.environ.get("WP_HANDSHAKE_REGEN") == "1":
        CONTRACT.write_text(built)
    assert CONTRACT.read_text() == built, "contracts/wp-handshake-v1.json differs from what the reference module builds (WP_HANDSHAKE_REGEN=1 rewrites it — and that IS a change of the contract)"


def _load() -> dict:
    return json.loads(CONTRACT.read_text())


def _apply(base: dict, replace: dict) -> dict:
    d = {k_: (dict(v) if isinstance(v, dict) else v) for k_, v in base.items()}
    for key, value in replace.items():
        if key.startswith("record_"):
            d["record"][key[len("record_"):]] = value
        else:
            d[key] = value
    return d


def _look(d: dict) -> bytes:
    return hs.verify_exchange(
        m1=bytes.fromhex(d["m1"]), e_h=bytes.fromhex(d["e_h"]), n_h=bytes.fromhex(d["n_h"]), ts_h_ms=int(d["ts_h_ms"]), sig_h=bytes.fromhex(d["sig_h"]), sig_a=bytes.fromhex(d["sig_a"]),
        pub_h_raw=bytes.fromhex(d["pub_h_raw"]), pub_a_raw=bytes.fromhex(d["pub_a_raw"]), setup_id=bytes.fromhex(d["setup_id"]),
        record=hs.ExchangeRecord(pipe_id=bytes.fromhex(d["record"]["pipe_id"]), a_id=bytes.fromhex(d["record"]["a_id"]), gen=d["record"]["gen"], x_id=bytes.fromhex(d["record"]["x_id"])))


def test_the_positive_vector_passes_the_servers_look_and_every_value_in_it_is_what_the_file_says():
    c = _load()
    p = c["positive"]
    assert _look(p["server_look"]).hex() == p["T3"]
    assert len(bytes.fromhex(p["M1"])) == c["layout"]["M1"]["length"] == sum(n for _f, n in c["layout"]["M1"]["fields"])
    for m in ("M2", "M3", "M4"):
        assert len(bytes.fromhex(p[m])) == c["layout"][m]["length"] == sum(n for _f, n in c["layout"][m]["fields"])
    # the three messages are made of the values the table names, in its order
    assert bytes.fromhex(p["M3"]) == bytes.fromhex(p["sigA"]) + bytes.fromhex(p["mac_A"]) and bytes.fromhex(p["M4"]) == bytes.fromhex(p["mac_H"])
    assert bytes.fromhex(p["M2"]) == bytes([1]) + bytes.fromhex(p["inputs"]["E_H"]) + bytes.fromhex(p["inputs"]["n_H"]) + hs.u64(p["inputs"]["ts_H_ms"]) + bytes.fromhex(p["sigH"])
    # the two ends derive the same keys and each opens what the other sealed
    k = hs.derive_keys(bytes.fromhex(c["secrets"]["eph_A_secret"]), bytes.fromhex(p["inputs"]["E_H"]), bytes.fromhex(p["T2"]))
    assert k == hs.derive_keys(bytes.fromhex(c["secrets"]["eph_H_secret"]), bytes.fromhex(p["inputs"]["E_A"]), bytes.fromhex(p["T2"]))
    assert hs.open_record(k.k_a2h, hs.DIR_A2H, k.sid, 0, bytes.fromhex(p["records"]["a2h_0"]["sealed"])).hex() == p["records"]["a2h_0"]["plaintext"]
    assert hs.open_record(k.k_h2a, hs.DIR_H2A, k.sid, 0, bytes.fromhex(p["records"]["h2a_0"]["sealed"])).hex() == p["records"]["h2a_0"]["plaintext"]
    # the confirmation: each end checks the OTHER's mac with its own derivation
    assert hs.mac_a(k, bytes.fromhex(p["T3"])).hex() == p["mac_A"] and hs.mac_h(k, bytes.fromhex(p["T3"])).hex() == p["mac_H"]
    assert p["mac_A"] != p["mac_H"]


def test_the_host_key_proof_verifies_and_binds_the_computer_the_key_and_the_time():
    c = _load()["hostkey_proof"]
    msg = bytes.fromhex(c["message"])
    assert msg == hs.host_key_message(bytes.fromhex(c["setup_id"]), bytes.fromhex(c["pubH_raw"]), c["ts_ms"])
    assert hs.verify(bytes.fromhex(c["pubH_raw"]), bytes.fromhex(c["sig"]), msg)
    assert not hs.verify(bytes.fromhex(c["pubH_raw"]), bytes.fromhex(c["sig"]), hs.host_key_message(bytes.fromhex("c4" * 16), bytes.fromhex(c["pubH_raw"]), c["ts_ms"]))  # another computer
    assert not hs.verify(bytes.fromhex(c["pubH_raw"]), bytes.fromhex(c["sig"]), hs.host_key_message(bytes.fromhex(c["setup_id"]), bytes.fromhex(c["pubH_raw"]), c["ts_ms"] + 1))  # another time


@pytest.mark.parametrize("vector", _load()["negatives"], ids=lambda v: v["name"])
def test_every_negative_vector_is_refused_with_its_word(vector):
    with pytest.raises(hs.HandshakeError) as exc:
        _look(_apply(_load()["positive"]["server_look"], vector["replace"]))
    assert exc.value.word == vector["expect"], (vector["name"], exc.value.word)


@pytest.mark.parametrize("vector", _load().get("clock_positives", []), ids=lambda v: v["name"])  # (.get: the regeneration run reads the file BEFORE it has the key; the next test fails if the list is empty)
def test_every_clock_situation_the_old_window_refused_now_passes_the_servers_look(vector):
    """M5: no clock window. Every vector here is a clock situation the old 30 s rule refused (clock context far from ts, ts a year either side, 0, 1, 2^53 - 1, 2^64 - 1); the look must return exactly the T3 the file says —
    a window put back (or a `now` read again) turns each of them red."""
    assert _look(_apply(_load()["positive"]["server_look"], vector["replace"])).hex() == vector["T3"], vector["name"]


def test_the_servers_look_has_no_clock_in_it_at_all():
    """the word `clock` is not one of the look's refusals any more, and the look takes no «now»"""
    import inspect

    assert "now_ms" not in inspect.signature(hs.verify_exchange).parameters
    assert not hasattr(hs, "TS_WINDOW_MS")
    words = {v["expect"] for v in _load()["negatives"]}
    assert "clock" not in words
    assert _load()["clock_positives"], "the file lists the clock situations that pass"
    assert "ts_window_ms" not in _load()


@pytest.mark.parametrize("vector", _load()["record_negatives"], ids=lambda v: v["name"])
def test_every_record_negative_is_refused(vector):
    c = _load()["positive"]
    k = hs.derive_keys(bytes.fromhex(_load()["secrets"]["eph_A_secret"]), bytes.fromhex(c["inputs"]["E_H"]), bytes.fromhex(c["T2"]))
    key = {"k_a2h": k.k_a2h, "k_h2a": k.k_h2a}[vector["key"]]
    with pytest.raises(hs.HandshakeError) as exc:
        hs.open_record(key, vector["direction"], k.sid, vector["counter"], bytes.fromhex(vector["sealed"]))
    assert exc.value.word == vector["expect"]


def test_the_small_order_points_really_are_the_points_the_curve_treats_as_zero():
    """the five constants are checked against the library, not trusted: a key schedule with any of them (top bit cleared or set) is refused by us AND yields an all-zero secret or an error from the library"""
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey

    me = X25519PrivateKey.from_private_bytes(bytes(range(1, 33)))
    for u in sorted(hs._SMALL_ORDER_U):
        for top in (0, 1):
            point = (u | (top << 255)).to_bytes(32, "little") if u < 2**255 else None
            assert point is not None and hs.is_small_order(point)
            try:
                shared = me.exchange(X25519PublicKey.from_public_bytes(point))
            except ValueError:
                continue  # the library refuses it too
            assert shared == bytes(32)
    assert not hs.is_small_order(bytes.fromhex(_load()["positive"]["inputs"]["E_A"]))
    assert hs.is_small_order(bytes(31))  # a key of the wrong length is refused the same way


def test_m1_round_trips_and_refuses_what_the_table_does_not_allow():
    m = hs.M1(pipe_id=bytes(16), a_id=bytes(16), gen=2**32 - 1, e_a=bytes(32), n_a=bytes(32), ts_a_ms=2**64 - 1, x_id=bytes(32))
    assert hs.parse_m1(m.encode()) == m
    for bad in (dict(gen=2**32), dict(ts_a_ms=2**64), dict(pipe_id=bytes(15)), dict(x_id=bytes(16))):
        with pytest.raises(hs.HandshakeError):
            hs.M1(**{**m.__dict__, **bad}).encode()


def test_verify_takes_exactly_the_64_byte_form_a_padded_signature_of_the_same_value_is_not_the_signature():
    p = _load()["positive"]
    pub, msg_sig = bytes.fromhex(p["inputs"]["pubH_raw"]), bytes.fromhex(p["sigH"])
    message = hs.sig_h_input(bytes.fromhex(p["T2"]))
    assert hs.verify(pub, msg_sig, message)
    assert not hs.verify(pub, msg_sig[:32] + b"\x00" + msg_sig[32:], message)  # the same r and s as integers, in 65 bytes: a second encoding of one signature is refused
    assert not hs.verify(pub, msg_sig[:-1], message) and not hs.verify(pub, msg_sig + b"\x00", message)
    assert not hs.verify(pub, bytes(64), message)  # r = s = 0


def test_an_independent_node_implementation_reads_the_contract_and_reaches_every_value_and_every_refusal():
    """`contracts/verify-wp-handshake-v1.mjs` shares no code with the reference module: it recomputes M1 · T1~T3 · both signatures · the key schedule · the macs · the records and reaches every negative vector's word from the file's own text.
    (Skipped where node is not installed; the desktop and the phone consume the same file with their own tests.)"""
    import shutil
    import subprocess

    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed here")
    script = CONTRACT.parent / "verify-wp-handshake-v1.mjs"
    done = subprocess.run([node, str(script)], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0 and done.stdout.startswith("ok "), (done.stdout[-300:], done.stderr[-600:])


def test_the_two_contract_files_are_the_bytes_the_app_repository_pins():
    """The contract and the node verifier are ALSO read by the app repository (sprintable-mobile: `contracts/wp-handshake-v1.json` · `contracts/verify-wp-handshake-v1.mjs`, the same bytes), whose host and phone machines are
    checked against them. Each repository pins the sha256 of both files in its own tests, and the two pins hold the same values. This test only proves that the files HERE are the pinned bytes: an edit here is RED here, and the app's
    pins are red only once its copy is changed too. So a change to either file is made in both repositories in the same breath — copy the new bytes over, then update the two constants in this test, in
    desktop-host/test/wp-handshake-contract.test.ts and in lib/wpHandshakeContract.test.js there."""
    import hashlib

    sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()  # noqa: E731
    assert sha(CONTRACT) == "e9b79ae9e0e5c45aa81ffeb5e96aacc9822b778a3c4bd11500f75ff0786b483c"
    assert sha(CONTRACT.parent / "verify-wp-handshake-v1.mjs") == "346a52127c6b4c1b899ce0b3158cdfbbb0db604044714542420cb8f4da35af7e"
