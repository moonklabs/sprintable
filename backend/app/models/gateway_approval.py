"""[SID:5216 · S3b] the owner's phone says yes (door contract `session-door-v1`, §2.3): the approver pins of a computer, the approvals of a pending binding, the notices of a new device.

The tables' rules are the migration's (0523): the curve check of a pin's point (`gateway_presence_point_ok`, 0522) and the guard triggers (a pin is replaced, never changed; an approval is never changed; a notice
changes only by its one acknowledgement) live there. This model carries the shape and the plain CHECKs, as the models of the gateway bindings and of the presence do."""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Index, LargeBinary, PrimaryKeyConstraint, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class GatewayApproverPin(Base):
    __tablename__ = "gateway_approver_pins"
    __table_args__ = (
        PrimaryKeyConstraint("host_id", "approver_pin_id"),
        CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND char_length(approver_pin_id) BETWEEN 1 AND 128", name="ck_gateway_approver_pins_ids"),
        CheckConstraint("octet_length(phone_spki) = 91", name="ck_gateway_approver_pins_spki_shape"),
        CheckConstraint("key_id = encode(sha256(phone_spki), 'hex')", name="ck_gateway_approver_pins_id_is_hash"),
        Index("ix_gateway_approver_pins_host_key", "host_id", "key_id"),
    )

    host_id: Mapped[str] = mapped_column(Text, nullable=False)
    approver_pin_id: Mapped[str] = mapped_column(Text, nullable=False)      # the phone's pin on the host — not the workspace pin of a binding (`pin_id`)
    phone_spki: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)     # the phone's DeviceKey: a P-256 SubjectPublicKeyInfo (91 bytes)
    key_id: Mapped[str] = mapped_column(Text, nullable=False)                  # SHA-256 of `phone_spki`, hex — the table checks it
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()"))


class GatewayBindingApproval(Base):
    __tablename__ = "gateway_binding_approvals"
    __table_args__ = (
        UniqueConstraint("binding_id", "generation", name="uq_gateway_binding_approvals_binding_generation"),
        UniqueConstraint("nonce", name="uq_gateway_binding_approvals_nonce"),
        CheckConstraint("generation >= 0 AND octet_length(tuple_hash) = 32 AND octet_length(nonce) = 16 AND octet_length(signature) BETWEEN 8 AND 72", name="ck_gateway_binding_approvals_shape"),
        CheckConstraint("key_id ~ '^[0-9a-f]{64}$'", name="ck_gateway_binding_approvals_key_id"),
        CheckConstraint("char_length(host_id) BETWEEN 1 AND 128", name="ck_gateway_binding_approvals_host"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    binding_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("gateway_bindings.id", ondelete="CASCADE"), nullable=False)
    host_id: Mapped[str] = mapped_column(Text, nullable=False)
    generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    tuple_hash: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    key_id: Mapped[str] = mapped_column(Text, nullable=False)
    nonce: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    signature: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    approved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()"))


class GatewayBindingNotice(Base):
    __tablename__ = "gateway_binding_notices"
    __table_args__ = (
        UniqueConstraint("binding_id", name="uq_gateway_binding_notices_binding"),
        CheckConstraint("(acknowledged_at IS NULL) = (acknowledged_key_id IS NULL)", name="ck_gateway_binding_notices_ack_both_or_none"),
        CheckConstraint("acknowledged_key_id IS NULL OR acknowledged_key_id ~ '^[0-9a-f]{64}$'", name="ck_gateway_binding_notices_ack_key_id"),
        CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND char_length(pin_id) BETWEEN 1 AND 128", name="ck_gateway_binding_notices_ids"),
        CheckConstraint("kind IN ('self', 'invited') AND max_role IN ('owner', 'admin', 'member')", name="ck_gateway_binding_notices_words"),
        CheckConstraint("kind = 'self' OR max_role = 'member'", name="ck_gateway_binding_notices_invited_not_admin"),
        Index("ix_gateway_binding_notices_org_open", "org_id", postgresql_where=text("acknowledged_at IS NULL")),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    binding_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("gateway_bindings.id", ondelete="CASCADE"), nullable=False)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    host_id: Mapped[str] = mapped_column(Text, nullable=False)
    pin_id: Mapped[str] = mapped_column(Text, nullable=False)
    account_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    max_role: Mapped[str] = mapped_column(Text, nullable=False)
    project_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()"))
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged_key_id: Mapped[str | None] = mapped_column(Text, nullable=True)
