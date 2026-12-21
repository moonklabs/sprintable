"""[SID:5216 · S3a] the proof a person was at the computer (door contract `session-door-v1`, §2.2): the public keys of the computers' Secure Enclaves and the nonces the server issues for them. See migration 0522."""
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, Index, LargeBinary, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class GatewayPresenceKey(Base):
    """The table's rules are the migration's (0522): the point is checked ON the curve by `gateway_presence_point_ok`, and a trigger lets a key be born only `unattested` and move only forward. This model carries the
    shape and the checks that are plain SQL; a schema made from it alone (`create_all`, tests only) lacks the function and the trigger, as the model of the gateway bindings lacks its own."""
    __tablename__ = "gateway_presence_keys"
    __table_args__ = (
        CheckConstraint("octet_length(public_key) = 65 AND get_byte(public_key, 0) = 4", name="ck_gateway_presence_keys_point"),
        CheckConstraint("key_id = encode(sha256(public_key), 'hex')", name="ck_gateway_presence_keys_id_is_hash"),
        CheckConstraint("state IN ('unattested', 'attested')", name="ck_gateway_presence_keys_state"),
        CheckConstraint("(state = 'attested') = (attested_at IS NOT NULL)", name="ck_gateway_presence_keys_attested_time"),
    )

    key_id: Mapped[str] = mapped_column(Text, primary_key=True)      # SHA-256 of the X9.62 bytes, hex — the table checks it (R3)
    public_key: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="unattested", server_default="unattested")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    attested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class GatewayPresenceNonce(Base):
    __tablename__ = "gateway_presence_nonces"
    __table_args__ = (
        CheckConstraint("octet_length(nonce) = 16", name="ck_gateway_presence_nonces_size"),
        CheckConstraint("(used_at IS NULL) = (used_for IS NULL)", name="ck_gateway_presence_nonces_used"),
        Index("ix_gateway_presence_nonces_issued", "issued_at"),
    )

    nonce: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    host_id: Mapped[str] = mapped_column(Text, nullable=False)
    issued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()"))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    used_for: Mapped[str | None] = mapped_column(Text, nullable=True)
