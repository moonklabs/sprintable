"""[SID:5216 · S1] the binding line of a second computer's person (goal 5, gateway design v3 §4.2 / §4.4): the SERVER's record of «this pin on this host is this account, up to this role».

One row = one pin (a host's workspace pin) bound to one account in one organization. The row is the authority: a host's own pin line is only a key to it (design §4.4 ⑧). Rows are never
deleted by code — a `revoked` / `aborted` row stays as the record, which is also what refuses reuse: `(host_id, pin_id)` and `(host_id, app_key_hash)` are unique for the life of the row,
so a pin or a key that was ever bound cannot be bound again. (The row goes only with its organization or account — the foreign keys cascade.)

`generation` is the number every reader compares: it rises by exactly one in EVERY write to the row (a database trigger refuses any other write — alembic 0520), so it can neither fall
nor repeat, and nothing but the two functions in `app/services/gateway_binding.py` (`bump` · `revoke_binding`) writes it. `state` only moves forward (pending → confirmed → revoked, or
pending → aborted); the identity columns (host · pin · key · pin type · kind · organization · account · highest role) never change.
"""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, Boolean, CheckConstraint, DateTime, ForeignKey, Index, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class GatewayBinding(Base):
    __tablename__ = "gateway_bindings"
    __table_args__ = (
        CheckConstraint("app_key_hash ~ '^[0-9a-f]{64}$'", name="ck_gateway_bindings_app_key_hash"),  # the same spelling as the supervisor's `pin` (64 lower-case hex)
        CheckConstraint("pin_type IN ('workspace')", name="ck_gateway_bindings_pin_type"),  # a pin without a type, or of a type this server does not know, is never read as `workspace`
        CheckConstraint("kind IN ('self', 'invited')", name="ck_gateway_bindings_kind"),
        CheckConstraint("max_role IN ('owner', 'admin', 'member')", name="ck_gateway_bindings_max_role"),
        CheckConstraint("kind = 'self' OR max_role = 'member'", name="ck_gateway_bindings_invited_not_admin"),  # an invited person is never owner or admin (design §6)
        CheckConstraint("state IN ('pending', 'confirmed', 'revoked', 'aborted')", name="ck_gateway_bindings_state"),
        CheckConstraint("generation >= 0", name="ck_gateway_bindings_generation"),
        CheckConstraint("char_length(host_id) BETWEEN 1 AND 128 AND char_length(pin_id) BETWEEN 1 AND 128", name="ck_gateway_bindings_ids"),
        CheckConstraint("(state IN ('revoked', 'aborted')) = (revoked_at IS NOT NULL)", name="ck_gateway_bindings_closed_has_time"),
        CheckConstraint("revoked_reason IS NULL OR revoked_at IS NOT NULL", name="ck_gateway_bindings_reason_only_when_closed"),
        UniqueConstraint("host_id", "pin_id", name="uq_gateway_bindings_host_pin"),
        UniqueConstraint("host_id", "app_key_hash", name="uq_gateway_bindings_host_key"),
        Index("ix_gateway_bindings_org_account", "org_id", "account_user_id"),
        Index("ix_gateway_bindings_account", "account_user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)  # the binding id
    host_id: Mapped[str] = mapped_column(Text, nullable=False)
    pin_id: Mapped[str] = mapped_column(Text, nullable=False)
    app_key_hash: Mapped[str] = mapped_column(Text, nullable=False)
    pin_type: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    account_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    max_role: Mapped[str] = mapped_column(Text, nullable=False)
    requires_approver: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    state: Mapped[str] = mapped_column(Text, nullable=False, default="pending", server_default="pending")
    generation: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
