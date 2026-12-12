"""story #4540 (E-DESKTOP-2 C-5 · alembic 0435) — the model and effort a desktop agent starts with.
Contract: doc «E-DESKTOP-2 C-5 — 에이전트 실행 프로필 계약» v1.1 (20764ba3) §1.

The runtime stays where it always was (`members.runtime_type`, one truth); this row only adds what the CLI is started with.
NULL means the runtime's own default — nothing is made up to fill it. `version` goes up on every change: the daemon keeps the
version it started with and compares it with this one to tell «running ≠ saved» (§4)."""
import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Text, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class AgentRunProfile(Base):
    __tablename__ = "agent_run_profiles"

    member_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("members.id", ondelete="CASCADE"), primary_key=True,
    )
    model: Mapped[str | None] = mapped_column(Text, nullable=True)
    effort: Mapped[str | None] = mapped_column(Text, nullable=True)
    # story #4598 (alembic 0441) → #4708 — «묻지 않고 일하기»: on → the next session starts in the CLI's bypassPermissions mode — tools run
    # right away, and what the agent may and may not do follows the person's own Claude Code settings on that computer (the app adds no
    # sandbox · no deny lines · no allow list). Owners only may change it (contract 4598 v0.1 §1). False = today's asking mode, the
    # default for every row and a new customer. (The 0441 migration's docstring is the record of the first contract — dontAsk · fences up — and stays as written.)
    unattended: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # harness P1 — per-run caps. NULL = no cap. Enforcement is app.services.run_caps (cancel_requested).
    max_runtime_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    max_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
