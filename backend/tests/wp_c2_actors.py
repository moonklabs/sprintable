"""[SID:5153 · connect step C2] the two ends of the work-space handshake for the real-database tests: a phone with a signing key it holds, a computer with a signing key it holds, and the exchange request they would make.

Not a test file (no `test_` prefix, nothing is collected here). The messages are built with the reference module (`app/services/wp_handshake.py`); the independent reader of the contract is `contracts/verify-wp-handshake-v1.mjs`.
`signed_fields(w, ...)` is what an HONEST pair puts in the request for the offer `w` holds: the phone's M1 from what the offer ANSWERED the phone (pipe id, x_id, generation), the computer's reply, both signatures.
Every keyword replaces one input BEFORE signing (a signature over the wrong thing is a valid signature of that thing), `tamper` replaces a finished field AFTER signing (a value, or a function of the finished field).
"""
from __future__ import annotations

import base64
import os
import time
import uuid

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.services import wp_handshake as hs


def new_signing_key() -> ec.EllipticCurvePrivateKey:
    return ec.generate_private_key(ec.SECP256R1())


def raw_pub(sk: ec.EllipticCurvePrivateKey) -> bytes:
    return sk.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def spki_b64(sk: ec.EllipticCurvePrivateKey) -> tuple[str, bytes]:
    der = sk.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    return base64.urlsafe_b64encode(der).rstrip(b"=").decode(), der


def _x25519_public(secret: bytes) -> bytes:
    return X25519PrivateKey.from_private_bytes(secret).public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


def signed_fields(w, *, x_id: bytes | None = None, pipe_id: bytes | None = None, a_id: bytes | None = None, gen: int | None = None, ts_a_ms: int | None = None, ts_h_ms: int | None = None, ts_a_off_ms: int | None = None, ts_h_off_ms: int | None = None,
                  sk_h=None, sk_a=None, pub_h_for_t2: bytes | None = None, pub_a_for_t2: bytes | None = None, setup_id: bytes | None = None, e_a: bytes | None = None, e_h: bytes | None = None,
                  tamper: dict | None = None) -> dict:
    """the seven fields of an exchange request, as bytes (and `ts_h_ms` as an int). `ts_a_off_ms` / `ts_h_off_ms` put a time RELATIVE to the moment the request is built (the wall clock is read here, per request): a case
    that says «31 s ahead» is 31 s ahead of the server when it is sent, however long the earlier cases took."""
    answer = w.phone_answer
    x = x_id if x_id is not None else bytes.fromhex(answer["x_id"])
    now = int(time.time() * 1000)
    e_a_ = e_a if e_a is not None else _x25519_public(w.eph_a)
    e_h_ = e_h if e_h is not None else _x25519_public(w.eph_h)
    m1 = hs.M1(
        pipe_id=pipe_id if pipe_id is not None else bytes.fromhex(answer["pipe_id"]), a_id=a_id if a_id is not None else uuid.UUID(str(w.phone_id)).bytes,
        gen=gen if gen is not None else int(answer["gen"]), e_a=e_a_, n_a=os.urandom(32), ts_a_ms=ts_a_ms if ts_a_ms is not None else now + (ts_a_off_ms or 0), x_id=x,
    ).encode()
    n_h = os.urandom(32)
    ts_h = ts_h_ms if ts_h_ms is not None else now + (ts_h_off_ms or 0)
    t2 = hs.t2(hs.t1(m1), e_h_, n_h, pub_a_for_t2 or raw_pub(w.sk_a), pub_h_for_t2 or raw_pub(w.sk_h), setup_id or uuid.UUID(str(w.sid)).bytes, ts_h)
    sig_h = hs.sign(sk_h or w.sk_h, hs.sig_h_input(t2))
    t3 = hs.t3(t2, sig_h)
    sig_a = hs.sign(sk_a or w.sk_a, hs.sig_a_input(t3))
    out = {"x_id": x, "m1": m1, "e_h": e_h_, "n_h": n_h, "ts_h_ms": ts_h, "sig_h": sig_h, "sig_a": sig_a}
    for name, value in (tamper or {}).items():
        out[name] = value(out[name]) if callable(value) else value
    return out


def body_of(fields: dict) -> dict:
    """the JSON body of the request: the bytes as lower-case hex, the clock as a number"""
    return {k: (v if k == "ts_h_ms" else v.hex()) for k, v in fields.items()}
