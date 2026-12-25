"""[SID:5236 · P1] the request of a secret operation made from a connected computer (alembic 0526): one row per attempt — asked, approved by the owner's phone, spent once, then told to the phone.

The shape and the plain CHECKs live here as in the other gateway models; the rules (who may ask · what is signed · what spends an approval) are `app/services/gateway_secret_op.py`. No secret is ever a column."""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Index, Integer, LargeBinary, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class GatewaySecretOpRequest(Base):
    __tablename__ = "gateway_secret_op_requests"
    __table_args__ = (
        UniqueConstraint("request_handle", name="uq_gateway_secret_op_requests_handle"),
        UniqueConstraint("approval_nonce", name="uq_gateway_secret_op_requests_nonce"),
        CheckConstraint("request_handle ~ '^[0-9a-f]{32}$' AND confirm_code ~ '^[0-9]{4}$'", name="ck_gateway_secret_op_requests_words"),
        CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND generation >= 0 AND octet_length(args_hash) = 32", name="ck_gateway_secret_op_requests_shape"),
        CheckConstraint(
            "(op = 'agent_key_issue' AND tool_scope IS NOT NULL AND expires_at IS NOT NULL AND key_id IS NULL) "
            "OR (op = 'agent_key_revoke' AND key_id IS NOT NULL AND tool_scope IS NULL AND expires_at IS NULL)",
            name="ck_gateway_secret_op_requests_op_args",
        ),
        CheckConstraint(
            "(approved_at IS NULL) = (approver_key_id IS NULL) AND (approved_at IS NULL) = (approval_nonce IS NULL) AND (approved_at IS NULL) = (approval_signature IS NULL)",
            name="ck_gateway_secret_op_requests_approval_whole",
        ),
        CheckConstraint("approver_key_id IS NULL OR approver_key_id ~ '^[0-9a-f]{64}$'", name="ck_gateway_secret_op_requests_approver_key"),
        CheckConstraint("consumed_at IS NULL OR approved_at IS NOT NULL", name="ck_gateway_secret_op_requests_consumed_was_approved"),
        CheckConstraint("consumed_at IS NULL OR cancelled_at IS NULL", name="ck_gateway_secret_op_requests_consumed_or_cancelled"),
        CheckConstraint("(acknowledged_at IS NULL) = (acknowledged_key_id IS NULL) AND (acknowledged_at IS NULL OR consumed_at IS NOT NULL)", name="ck_gateway_secret_op_requests_ack"),
        CheckConstraint(
            "(result_key_id IS NULL) = (keys_ended IS NULL) AND (result_key_id IS NULL) = (result_key_prefix IS NULL) AND (result_key_id IS NULL OR consumed_at IS NOT NULL)", name="ck_gateway_secret_op_requests_result",
        ),
        Index("uq_gateway_secret_op_requests_one_open", "binding_id", unique=True, postgresql_where=text("consumed_at IS NULL AND cancelled_at IS NULL")),
        Index("ix_gateway_secret_op_requests_host_open", "host_id", "created_at", postgresql_where=text("consumed_at IS NULL AND cancelled_at IS NULL")),
        Index("ix_gateway_secret_op_requests_host_unacknowledged", "host_id", "consumed_at", postgresql_where=text("consumed_at IS NOT NULL AND acknowledged_at IS NULL")),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()"), default=uuid.uuid4)
    request_handle: Mapped[str] = mapped_column(Text, nullable=False)
    binding_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("gateway_bindings.id", ondelete="CASCADE"), nullable=False)
    host_id: Mapped[str] = mapped_column(Text, nullable=False)
    generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    op: Mapped[str] = mapped_column(Text, nullable=False)
    agent_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    key_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    tool_scope: Mapped[list[str] | None] = mapped_column(ARRAY(Text), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    args_hash: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    confirm_code: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()"))
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    approver_key_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    approval_nonce: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    approval_signature: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged_key_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    # story 5236 (P2 · alembic 0527): what the spend DID — the key it made (issue: id + display prefix; revoke: the key it ended) and how many live keys it ended. Never a secret.
    result_key_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    result_key_prefix: Mapped[str | None] = mapped_column(Text, nullable=True)
    keys_ended: Mapped[int | None] = mapped_column(Integer, nullable=True)
