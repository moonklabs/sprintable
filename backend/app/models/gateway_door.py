"""[SID:5216 · S7b] the revoke outbox of the session door (alembic 0524): one row per binding that ENDED, written by the database in the revoking transaction; the door's process pushes the rows its host has not been told about."""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Identity, Text, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class GatewayRevokeOutbox(Base):
    __tablename__ = "gateway_revoke_outbox"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    binding_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, unique=True)   # no foreign key: the line outlives the binding row (alembic 0524)
    host_id: Mapped[str] = mapped_column(Text, nullable=False)
    pin_id: Mapped[str] = mapped_column(Text, nullable=False)
    generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp())
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
