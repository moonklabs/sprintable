"""story 5064 (K4) — the ORGANISATION's own chat forms («presets»): a name · the slots an agent fills · the K1 blocks the server spreads them into.

The built-in forms live in code (`services/chat_presets.py`, story 5066 K5); an organisation's admin builds more on a screen and they are saved here. An agent calls one as `preset: "org.<name>"` + `values` — the same
road as a built-in (`check_values` → spread → `normalize_blocks`), the saved blocks being only the recipe. A form belongs to ONE organisation (`org_id`): another organisation's agent cannot call it or even list it.
Deleting a form takes nothing from the cards already sent (a sent card stores its spread blocks, not the form)."""
from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class OrgChatPreset(Base):
    __tablename__ = "org_chat_presets"
    __table_args__ = (UniqueConstraint("org_id", "name", name="uq_org_chat_presets_org_name"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    # the short name an agent calls it by, without the `org.` prefix (`release_note` → called as `org.release_note`)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)  # what people see (the card's kind)
    about: Mapped[str] = mapped_column(Text, nullable=False, server_default="")  # what it is for — read by the agent that lists the forms
    slots: Mapped[list] = mapped_column(JSONB, nullable=False)  # the slots, in the shape the listing serves (`services/chat_presets.list_presets`)
    blocks: Mapped[list] = mapped_column(JSONB, nullable=False)  # the recipe: K1 blocks whose string leaves may hold `{{slot}}`
    version: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
