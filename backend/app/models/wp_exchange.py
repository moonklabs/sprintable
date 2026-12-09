"""[SID:5153 · session exchange 10b-2 · alembic 0515] the exchange record of a work-space pipe offer (the «x_id», design v3 §3).

One row per pipe a phone was offered: who (organization · person · phone key · computer · pairing row) and the pairing's and the key's generations at that moment, 20 s to live, and a `consumed_at`
that the exchange (10c) sets once. Only the SHA-256 of the 32-byte x_id is kept — a reader of this table cannot present an x_id. Nothing reads it yet: the database's side only; no route offers anything."""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Index, LargeBinary, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class WpExchangeId(Base):
    __tablename__ = "wp_exchange_ids"
    __table_args__ = (
        CheckConstraint("octet_length(x_id_hash) = 32", name="ck_wp_exchange_ids_hash_size"),
        CheckConstraint("octet_length(pipe_id) = 16", name="ck_wp_exchange_ids_pipe_size"),
        CheckConstraint("pairing_generation >= 0 AND device_generation >= 0", name="ck_wp_exchange_ids_generation"),
        CheckConstraint("expires_at > created_at", name="ck_wp_exchange_ids_window"),
        CheckConstraint("host_key_hash IS NULL OR octet_length(host_key_hash) = 32", name="ck_wp_exchange_ids_host_key_hash"),
        UniqueConstraint("x_id_hash", name="uq_wp_exchange_ids_hash"),
        UniqueConstraint("pipe_id", name="uq_wp_exchange_ids_pipe"),
        Index("ix_wp_exchange_ids_expires_at", "expires_at"),
        Index("ix_wp_exchange_ids_org_id", "org_id"),
        Index("ix_wp_exchange_ids_member_id", "member_id"),
        Index("ix_wp_exchange_ids_phone_key_id", "phone_key_id"),
        Index("ix_wp_exchange_ids_setup_id", "setup_id"),
        Index("ix_wp_exchange_ids_pairing_id", "pairing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    x_id_hash: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    pipe_id: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    member_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("members.id", ondelete="CASCADE"), nullable=False)
    phone_key_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("remote_devices.id", ondelete="CASCADE"), nullable=False)
    setup_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("desktop_setups.id", ondelete="CASCADE"), nullable=False)
    pairing_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("remote_device_pairings.id", ondelete="CASCADE"), nullable=False)
    pairing_generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    device_generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    host_key_hash: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)  # alembic 0518: SHA-256 of the computer's signing key when the offer was made (NULL = none yet)


class WpSession(Base):
    """[SID:5153 · 10c-1 · alembic 0517] what the exchange issues when an x_id is spent (see the migration text). Only the SHA-256 of the token is kept; `proof` is `sig_v1` (alembic 0519: the exchange checks both ends' signatures; the sessions of 10c-1, made without them, were revoked and the CHECK keeps any such row void)."""

    __tablename__ = "wp_sessions"
    __table_args__ = (
        CheckConstraint("octet_length(token_hash) = 32", name="ck_wp_sessions_hash_size"),
        CheckConstraint("octet_length(pipe_id) = 16", name="ck_wp_sessions_pipe_size"),
        CheckConstraint("pairing_generation >= 0 AND device_generation >= 0", name="ck_wp_sessions_generation"),
        CheckConstraint("expires_at > created_at", name="ck_wp_sessions_window"),
        CheckConstraint("proof IN ('none', 'sig_v1')", name="ck_wp_sessions_proof"),  # alembic 0519
        CheckConstraint("proof <> 'none' OR revoked_at IS NOT NULL", name="ck_wp_sessions_none_is_void"),  # alembic 0519: a session made without the signatures is only ever a voided record
        UniqueConstraint("token_hash", name="uq_wp_sessions_hash"),
        UniqueConstraint("pipe_id", name="uq_wp_sessions_pipe"),
        Index("ix_wp_sessions_expires_at", "expires_at"),
        Index("ix_wp_sessions_org_id", "org_id"),
        Index("ix_wp_sessions_member_id", "member_id"),
        Index("ix_wp_sessions_phone_key_id", "phone_key_id"),
        Index("ix_wp_sessions_setup_id", "setup_id"),
        Index("ix_wp_sessions_pairing_id", "pairing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    token_hash: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    pipe_id: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    member_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("members.id", ondelete="CASCADE"), nullable=False)
    phone_key_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("remote_devices.id", ondelete="CASCADE"), nullable=False)
    setup_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("desktop_setups.id", ondelete="CASCADE"), nullable=False)
    pairing_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("remote_device_pairings.id", ondelete="CASCADE"), nullable=False)
    pairing_generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    device_generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    proof: Mapped[str] = mapped_column(Text, nullable=False, server_default="none")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
