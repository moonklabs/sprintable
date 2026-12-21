"""[SID:5216 · S2] the invitation of a second computer's person (gateway design v3 §6) and the nonces its consume / confirm spend.

An invitation is made by an owner or admin of an organization for ONE account (fixed when it is made — whoever later registers with the same address is nobody to it), up to ONE highest role, in ONE
scope (the organization, or one project of it), of one kind: `self` (the owner binds their own second computer: the account is the owner's own) or `invited` (another person: an account that already is
on this server, or a new device-only account the invitation makes). It is single use: `open` → `locked` (a computer took it; a binding is pending) → `consumed` (the binding was confirmed), or `revoked` /
`expired`; a pending binding that is given up or lapses puts it back to `open`. The id the person is given is 128 random bits shown ONCE; only its SHA-256 is kept.

`gateway_used_nonces`: the proof a person was at the computer is tied to ONE call; the call is refused if its nonce was ever spent (only the SHA-256 is kept).
"""
import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, LargeBinary, Text, UniqueConstraint, false, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class GatewayInvitation(Base):
    __tablename__ = "gateway_invitations"
    __table_args__ = (
        CheckConstraint("octet_length(id_hash) = 32", name="ck_gateway_invitations_hash_size"),
        CheckConstraint("kind IN ('self', 'invited')", name="ck_gateway_invitations_kind"),
        CheckConstraint("max_role IN ('owner', 'admin', 'member')", name="ck_gateway_invitations_max_role"),
        CheckConstraint("kind = 'self' OR max_role = 'member'", name="ck_gateway_invitations_invited_not_admin"),
        CheckConstraint("kind <> 'self' OR account_user_id = created_by", name="ck_gateway_invitations_self_is_own_account"),
        CheckConstraint("state IN ('open', 'locked', 'consumed', 'revoked', 'expired')", name="ck_gateway_invitations_state"),
        CheckConstraint("expires_at > created_at", name="ck_gateway_invitations_window"),
        CheckConstraint("state NOT IN ('locked', 'consumed') OR binding_id IS NOT NULL", name="ck_gateway_invitations_locked_has_binding"),
        UniqueConstraint("id_hash", name="uq_gateway_invitations_hash"),
        Index("ix_gateway_invitations_org_state", "org_id", "state"),
        Index("ix_gateway_invitations_account", "account_user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    id_hash: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    # no foreign key (see `GatewayBinding.project_id`): an invitation of a project that is gone is refused when it is taken
    project_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    account_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    max_role: Mapped[str] = mapped_column(Text, nullable=False)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="open", server_default="open")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    # the person had no seat in the organization when the invitation was made: the confirmation makes it (never when the seat was ended afterwards — a removed person is not seated again by a confirmation)
    seat_on_confirm: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # the id of the invitation's one binding: the server picks it when the invitation is made (the creation answers with it; the person signs it at `consume`, which compares it with this)
    planned_binding_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, default=uuid.uuid4, server_default=text("gen_random_uuid()"))
    binding_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)  # the pending / confirmed binding this invitation was taken by (no foreign key: the line outlives a lock)


class GatewayUsedNonce(Base):
    __tablename__ = "gateway_used_nonces"
    __table_args__ = (CheckConstraint("octet_length(nonce_hash) = 32", name="ck_gateway_used_nonces_hash_size"),)

    nonce_hash: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    used_for: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
