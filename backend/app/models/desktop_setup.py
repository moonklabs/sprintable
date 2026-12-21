"""story #4424 — one desktop setup (alembic 0422). See the migration docstring for what each column records."""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Index, Integer, LargeBinary, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class DesktopSetup(Base):
    __tablename__ = "desktop_setups"
    __table_args__ = (
        CheckConstraint("char_length(device_name) BETWEEN 1 AND 80", name="ck_desktop_setups_device_name_len"),
        CheckConstraint("exchanged_at IS NULL OR confirmed_at IS NOT NULL", name="ck_desktop_setups_exchange_after_confirm"),
        CheckConstraint(
            "(wp_host_sign_pub IS NULL AND wp_host_key_at IS NULL) OR (wp_host_sign_pub IS NOT NULL AND octet_length(wp_host_sign_pub) = 65 AND get_byte(wp_host_sign_pub, 0) = 4 AND wp_host_key_at IS NOT NULL)", name="ck_desktop_setups_wp_host_sign_pub",
        ),
        Index("uq_desktop_setups_code_hash", "code_hash", unique=True),
        Index("ix_desktop_setups_org_id", "org_id"),
        Index("ix_desktop_setups_org_machine_key", "org_id", "machine_key"),
        Index("ix_desktop_setups_work_item_id", "work_item_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    code_hash: Mapped[str] = mapped_column(Text, nullable=False)
    code_challenge: Mapped[str] = mapped_column(Text, nullable=False)
    # alembic 0424 — sha256 of the per-setup event token (the plaintext exists only in the setup code answer)
    event_token_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    device_name: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    org_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=True)
    project_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=True)
    event_definition_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # [{stage, member_id, kind: agent|human, runtime}] — what the confirmation bound
    members: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # alembic 0439 (story #4576) — what the app that made the code can take (["move"]); None = an app from before named none
    capabilities: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # alembic 0455 (story #4714) — the (agent, project) pairs the computer says it has a usable folder for: [{agent_member_id, project_id}], ids only
    # (never a path), replaced whole by the computer's own PUT /relay/startable; NULL = it has said nothing. Shown to the phone; the computer decides.
    startable: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # alembic 0458 (story #4714) — the highest report number applied to `startable`: a PUT numbered at or below it is ignored (a late request cannot cover a newer list)
    startable_seq: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # alembic 0459 (story #4733) — the same ordering for the computer's clock view reports (kept when the view row is deleted), and when the computer first/last
    # spoke of it (NULL = never: an older app — the phone hides [퇴근]/[출근]). No content here; the view itself is in desktop_clock_views.
    clock_view_seq: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    clock_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # alembic 0513 (story 5141) — the app version the COMPUTER last said (`x-desktop-app-version` on its presence) and when the server saw it. NULL = it never said: an app from before this line
    # (shown as «모름 (오래된 앱)» — never 0 and never blank). An OBSERVATION by the computer itself, not a fact the server checked: it decides nothing and opens nothing.
    app_version: Mapped[str | None] = mapped_column(Text, nullable=True)
    app_version_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # the folder chosen on the web — handed back as is in the exchange; the desktop app is the judge of the path
    workdir_hint: Mapped[str | None] = mapped_column(Text, nullable=True)
    # alembic 0423 — the story the confirmation created (its first work item); the status read and the first-result mark
    # find the setup by this, not by a funnel event
    work_item_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("stories.id", ondelete="SET NULL", name="fk_desktop_setups_work_item_id"), nullable=True,
    )
    exchanged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    keys_issued: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # story #4529 (alembic 0429) — the last `desktop_commands.device_seq` handed out for this device (the stream's event id)
    relay_command_seq: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story 4972 (0481): the moment this computer first registered an offer on the NEW pairing procedure — one way, never cleared: the old six-digit offer is refused for it from then on (a mark that outlives the offer rows it came from)
    pairing_v2_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story 4972 (0483 · AC3 ①): the server's now() of the first committed SEALED card whose receivers all were pinned phones of this computer — one way (a trigger), never cleared: a computer with it (or a sibling setup of the same Mac: org_id + machine_key) takes no PLAINTEXT card (422 sealed_required)
    sealed_cards_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story 5025 (0499 · B1): the server's now() of the first pin report of this setup that said `seal_to_v1` (the host asks which phones may read a card BEFORE it seals one) — one way (a trigger), never cleared: a setup with it has every sealed card
    # checked (`to` ⊆ the receiver's phones) even when an older build of the host later joins it without the word
    seal_to_v1_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # alembic 0500 (story 5025 · C1): the last `capability_set` serial handed out for this computer (`serial = max(previous + 1, unix_ms)`: a database restored to an older state never hands out a serial at or below
    # one a host has seen, because the clock is ahead), a hash of the set last pushed (a push only when the set changed or its half-life is over) and when it was pushed. No secret in any of the three.
    capability_serial: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default="0")
    capability_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    capability_pushed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story 4976 (0489 · A5): the server's now() of the first time this computer's app said `sealed_prompt` (it opens a sealed instruction) — one way (a trigger), never cleared: a computer with it (or a sibling setup of the same Mac: org_id + machine_key) takes no PLAINTEXT instruction into a turn (422 `sealed_required`)
    sealed_prompts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    # story 4660 — why the server closed it (a closed text, e.g. «새 셋업으로 대체»); null for a person's disconnect
    revoked_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    # alembic 0518 (story 5153 connect step) — the computer's P-256 signing key (uncompressed point, 65 bytes) for the work-space handshake, and when it was registered: WRITE-ONCE (a trigger refuses a change)
    wp_host_sign_pub: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    wp_host_key_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story 4660 — HMAC(server secret, org_id || device_id) of the machine this setup was exchanged on; null when the
    # app sent no device_id or the server has no secret
    machine_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
