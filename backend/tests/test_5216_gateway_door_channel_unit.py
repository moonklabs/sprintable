"""story 5216 (S7a) — the server's end of the session door's channel, judged against the contract's own vectors and the contract test's independent reference code.

No database, no socket. The vectors (`contracts/session-door-v1-vectors.json` `handshake` · `negative` · `constants`) are replayed through
`app.services.gateway_door_channel.ServerChannel`; the supervisor's side is built with the reference functions of `test_5153_session_door_contract`
(hello · proof · direction_key · record · frame), so a rule changed on one side only turns this red.
"""
from __future__ import annotations

import json
import struct
from pathlib import Path

import pytest

from app.services.gateway_door_channel import (
    FEED_MAX,
    FRAME_MESSAGE_MAX, RECORD_PAYLOAD_MAX, SEQ_LIMIT, DoorChannelError, FrameReader, ServerChannel, encode_frame, identity,
)
from tests import test_5153_session_door_contract as ref

VECTORS = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json").read_text(encoding="utf-8"))
H = VECTORS["handshake"]
KEY = bytes.fromhex(H["key_hex"])
N_SUP, N_SRV = bytes.fromhex(H["nonce_supervisor_hex"]), bytes.fromhex(H["nonce_server_hex"])
ID_SRV, ID_SUP = bytes.fromhex(H["id_server_hex"]), bytes.fromhex(H["id_supervisor_hex"])
K_SRV2SUP, K_SUP2SRV = bytes.fromhex(H["key_srv2sup_hex"]), bytes.fromhex(H["key_sup2srv_hex"])


def _channel() -> ServerChannel:
    return ServerChannel(KEY, id_server=ID_SRV, id_supervisor=ID_SUP, _nonce=N_SRV)


def _hello_exchanged() -> ServerChannel:
    ch = _channel()
    assert ch.start().hex() == H["hello_server_hex"]
    out = ch.receive(bytes.fromhex(H["hello_supervisor_hex"]))
    assert [m.hex() for m in out.to_send] == [H["proof_server_hex"]]
    return ch


def _open() -> ServerChannel:
    ch = _hello_exchanged()
    ch.receive(bytes.fromhex(H["proof_supervisor_hex"]))
    assert ch.open
    return ch


def _sup_record(seq: int, payload: bytes) -> bytes:
    return ref.record(K_SUP2SRV, seq, payload)


def _closes(ch: ServerChannel, message: bytes, reason: str) -> None:
    with pytest.raises(DoorChannelError) as e:
        ch.receive(message)
    assert e.value.reason == reason
    assert ch.closed and not ch.open
    assert ch._key is None and ch._k_send is None and ch._k_recv is None          # every failure erased the key (§1), not only an explicit close
    with pytest.raises(DoorChannelError):                        # closed for good: nothing after it is tried, not even a good message
        ch.receive(bytes.fromhex(H["proof_supervisor_hex"]))
    with pytest.raises(DoorChannelError):
        ch.seal(b"{}")


def test_01_the_handshake_makes_the_contracts_bytes():
    ch = _open()
    assert ch._k_send == K_SRV2SUP and ch._k_recv == K_SUP2SRV                    # both direction keys, as the contract derives them
    sealed = ch.seal(H["record_server_seq0"]["payload_utf8"].encode())            # our first RECORD is the vector's, byte for byte
    assert sealed.hex() == H["record_server_seq0"]["record_hex"]
    assert encode_frame(sealed).hex() == H["record_server_seq0"]["frame_hex"]
    got = ch.receive(bytes.fromhex(H["record_supervisor_seq0"]["record_hex"]))
    assert got.payloads == [H["record_supervisor_seq0"]["payload_utf8"].encode()]


def test_02_our_side_agrees_with_the_independent_reference_on_every_piece():
    assert ref.hello(N_SRV).hex() == H["hello_server_hex"]
    assert ref.proof(KEY, "server", N_SUP, N_SRV, ID_SRV, ID_SUP).hex() == H["proof_server_hex"]
    assert ref.proof(KEY, "supervisor", N_SRV, N_SUP, ID_SRV, ID_SUP).hex() == H["proof_supervisor_hex"]
    assert identity(4242).hex() == H["id_server_hex"] and identity(1313).hex() == H["id_supervisor_hex"]


def test_03_every_negative_vector_closes_the_server_and_nothing_after_it_is_tried():
    neg = {n["name"]: n for n in VECTORS["negative"]}
    # the vectors with `to: server`
    ch = _hello_exchanged()
    _closes(ch, bytes.fromhex(neg["the server's proof sent back to the server (reflected)"]["message_hex"]), "bad_proof")
    ch = _channel(); ch.start()
    _closes(ch, bytes.fromhex(neg["a hello of another version"]["message_hex"]), "bad_version")
    # the frame vectors
    for name, why in (("a frame of length 0", "bad_frame"), ("a frame announcing one byte more than the largest message", "too_long")):
        reader = FrameReader()
        with pytest.raises(DoorChannelError) as e:
            reader.feed(bytes.fromhex(neg[name]["frame_hex"]))                    # refused on the 4 length bytes alone — before any body is waited for
        assert e.value.reason == why == neg[name]["reader_closes_because"]


def test_04_the_same_wrongs_in_the_other_direction_close_us_too():
    payload = b'{"v":1,"id":1,"op":"snapshot","args":{"host_id":"host-0001"}}'
    ch = _hello_exchanged()
    _closes(ch, _sup_record(0, payload), "record_before_auth")                      # a record before both proofs
    ch = _open()
    flipped = bytearray(_sup_record(0, payload)); flipped[-1] ^= 1
    _closes(ch, bytes(flipped), "bad_mac")                                          # one bit of the MAC
    ch = _open(); ch.receive(_sup_record(0, payload))
    _closes(ch, _sup_record(0, payload), "bad_seq")                                 # the same record twice
    ch = _open()
    _closes(ch, _sup_record(5, payload), "bad_seq")                                 # a skipped number
    ch = _open()
    _closes(ch, ref.record(K_SRV2SUP, 0, payload), "bad_mac")                       # a record in OUR direction's key sent to us (a reflected record)


def test_05_a_proof_of_the_wrong_label_is_nothing_here():
    ch = _hello_exchanged()
    daemon_like = bytes([2]) + ref.mac(KEY, ref.lp(b"ipc-v1-sup"), ref.lp(N_SRV), ref.lp(N_SUP), ref.lp(ID_SRV), ref.lp(ID_SUP))
    _closes(ch, daemon_like, "bad_proof")
    ch = _hello_exchanged()
    wrong_ids = bytes([2]) + ref.mac(KEY, ref.lp(b"door-v1-sup"), ref.lp(N_SRV), ref.lp(N_SUP), ref.lp(identity(1)), ref.lp(ID_SUP))
    _closes(ch, wrong_ids, "bad_proof")                                             # another pid in the identity (not a direct parent/child pair)
    ch = _hello_exchanged()
    _closes(ch, bytes.fromhex(H["proof_supervisor_hex"])[:-1], "bad_proof")         # a short proof


def test_06_messages_out_of_order_or_unknown_close():
    ch = _channel()                                                                 # a message before our own start
    _closes(ch, bytes.fromhex(H["hello_supervisor_hex"]), "bad_message")
    ch = _channel(); ch.start()
    _closes(ch, bytes.fromhex(H["proof_supervisor_hex"]), "bad_proof")              # a proof before the hello
    ch = _channel(); ch.start()
    _closes(ch, b"\x09" + b"\x00" * 33, "bad_message")                               # an unknown type
    ch = _hello_exchanged()
    _closes(ch, bytes.fromhex(H["hello_supervisor_hex"]), "bad_hello")              # a second hello
    ch = _open()
    _closes(ch, bytes.fromhex(H["proof_supervisor_hex"]), "bad_proof")              # a second proof


def test_07_sizes_and_numbers():
    assert FRAME_MESSAGE_MAX == VECTORS["constants"]["frame_message_max"] and RECORD_PAYLOAD_MAX == VECTORS["constants"]["record_payload_max"]
    assert SEQ_LIMIT == VECTORS["numbers"]["seq_limit"]                            # a number must stay BELOW this (the page: «2^53 − 1 미만»)
    big = b"x" * RECORD_PAYLOAD_MAX
    ch = _open(); assert ch.receive(_sup_record(0, big)).payloads == [big]          # the largest payload goes through
    ch = _open()
    head = bytes([3]) + struct.pack(">QI", 0, RECORD_PAYLOAD_MAX + 1)
    _closes(ch, head + b"x" * (RECORD_PAYLOAD_MAX + 1) + b"\x00" * 32, "bad_record")
    ch = _open()
    _closes(ch, bytes([3]) + struct.pack(">QI", 0, 10) + b"short", "bad_record")     # a length that does not fit the message
    ch = _open()
    with pytest.raises(DoorChannelError) as e:
        ch.seal(big + b"x")                                                         # we never send an oversized record either: it is a failure like any other
    assert e.value.reason == "too_long" and ch.closed and ch._k_send is None and ch._key is None
    ch = _open()
    _closes(ch, _sup_record(0, b"{}") + b"\x00", "bad_record")                       # a valid record followed by one more byte


def test_08_the_number_limit_closes_both_ways():
    ch = _open(); ch._seq_send = SEQ_LIMIT - 1
    ch.seal(b"{}")                                                                  # the last number below the limit is still used…
    with pytest.raises(DoorChannelError) as e:
        ch.seal(b"{}")
    assert e.value.reason == "seq_limit" and ch.closed                              # …the next one closes the channel
    ch = _open(); ch._seq_recv = SEQ_LIMIT
    _closes(ch, _sup_record(SEQ_LIMIT, b"{}"), "bad_seq")


def test_09_a_closed_channel_has_erased_its_key():
    ch = _open()
    ch.close("test")
    assert ch._key is None and ch._k_send is None and ch._k_recv is None


def test_11_the_vectors_server_side_messages_are_what_our_seal_makes():
    """the vectors with `to: supervisor` are records OUR side sends; the bytes in the vector file are compared with what `seal` makes (so a change in the file shows here)"""
    neg = {n["name"]: bytes.fromhex(n["message_hex"]) for n in VECTORS["negative"] if "message_hex" in n}
    first = neg["a record before both proofs"]
    payload = first[13:-32]
    ch = _open()
    assert ch.seal(payload) == first                                                # the record the vector sends before the proofs is our number 0 …
    flipped = neg["a record with one bit of its MAC flipped"]
    assert flipped == first[:-1] + bytes([first[-1] ^ 1])                          # … and its bit-flipped twin
    ch = _open(); ch._seq_send = 5
    assert ch.seal(payload) == neg["a record that skips numbers (first one received is 5)"]
    assert neg["the same record twice (second one)"] == first
    assert VECTORS["constants"]["nonce_len"] == 32 and VECTORS["constants"]["mac_len"] == 32


def test_12_one_feed_is_bounded():
    r = FrameReader()
    with pytest.raises(DoorChannelError) as e:
        r.feed(b"\x00\x00\x00\x01x" * ((FEED_MAX // 5) + 1))
    assert e.value.reason == "too_long"
    with pytest.raises(DoorChannelError):
        r.feed(b"")                                                                 # closed for good
    ok = FrameReader()
    assert len(ok.feed(b"\x00\x00\x00\x01x" * (FEED_MAX // 5))) == FEED_MAX // 5     # the largest piece still goes through


def test_10_the_frame_reader_splits_and_joins_whatever_the_chunking():
    msgs = [bytes.fromhex(H["hello_supervisor_hex"]), bytes.fromhex(H["proof_supervisor_hex"]), bytes.fromhex(H["record_supervisor_seq0"]["record_hex"])]
    wire = b"".join(encode_frame(m) for m in msgs)
    for step in (1, 3, 7, len(wire)):
        r = FrameReader(); got: list[bytes] = []
        for i in range(0, len(wire), step):
            got += r.feed(wire[i:i + step])
        assert got == msgs, step
    with pytest.raises(ValueError):
        encode_frame(b"")
    with pytest.raises(ValueError):
        encode_frame(b"x" * (FRAME_MESSAGE_MAX + 1))
