"""story 5066 (K5) · 5064 (K4) — the CHAT PRESETS: the forms an agent can send as «a name + values» (`services/chat_presets.py`) — the product's built-in ones AND the ORGANISATION's own (K4: an admin builds them on a screen, they are
saved in `org_chat_presets` and called as `org.<name>`).

- GET: every form the caller may call — the built-in ones then the caller's organisation's own (`source: builtin | org`; an organisation's form carries `broken` + `broken_reason` when the vocabulary moved under it, so its admin
  can mend it). Any authenticated caller of an organisation (an agent key too). The rows are ONLY the caller's organisation's: another organisation's forms are not listed and cannot be called.
- POST / PUT / DELETE: an ORGANISATION ADMIN or owner only (the same gate as an organisation's own event definitions) — never an agent, never a plain member. A form that does not fit the vocabulary is refused at the save (422, naming
  where); nothing a form saves can be anything the K1 vocabulary refuses.
- POST /preview: the same check and the spread, with no row written — what the builder draws while an admin builds (admin only)."""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.database import get_db
from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id
from app.dependencies.ownership import _is_org_admin
from app.models.org_chat_preset import OrgChatPreset
from app.services import org_chat_presets as ocp
from app.services.chat_presets import InvalidPresetError, expand_with_origin, list_presets

router = APIRouter(prefix="/api/v2/chat-presets", tags=["chat-presets", "Organization"])


class OrgPresetBody(BaseModel):
    """a saved form: what people call it · what it is for · the slots an agent fills · the recipe of K1 blocks (string leaves may hold `{{slot}}`)"""

    model_config = ConfigDict(extra="forbid")
    name: str
    title: str = Field(min_length=1, max_length=ocp.MAX_TITLE)
    about: str = Field(default="", max_length=ocp.MAX_ABOUT)
    slots: list[dict[str, Any]]
    blocks: list[dict[str, Any]]


class OrgPresetEditBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=ocp.MAX_TITLE)
    about: str = Field(default="", max_length=ocp.MAX_ABOUT)
    slots: list[dict[str, Any]]
    blocks: list[dict[str, Any]]


class OrgPresetPreviewBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slots: list[dict[str, Any]]
    blocks: list[dict[str, Any]]
    values: dict[str, Any] | None = None


async def _require_admin(db: AsyncSession, org_id: uuid.UUID, auth: AuthContext) -> None:
    if not await _is_org_admin(db, org_id, uuid.UUID(auth.user_id)):
        raise HTTPException(status_code=403, detail="org admin/owner required")


def _checked(title_name: str | None, slots_raw: Any, blocks_raw: Any) -> tuple[Any, list[dict[str, Any]]]:
    try:
        slots = ocp.slots_from_json(slots_raw)
        template = ocp.check_definition(slots, blocks_raw)
    except ocp.InvalidOrgPresetError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except RecursionError as e:  # (belt and braces: the depth check above refuses a deep body first)
        raise HTTPException(status_code=422, detail="blocks: nested too deeply") from e
    return slots, template


@router.get("")
async def get_chat_presets(
    org_id=Depends(get_verified_org_id),  # noqa: B008 — (org membership is the gate: the built-in forms are the product's, the organisation's own are its rows only)
    auth: AuthContext = Depends(get_current_user),  # noqa: B008
    db: AsyncSession = Depends(get_db),  # noqa: B008
) -> dict:
    return {"data": [*list_presets(), *[ocp.listing(r) for r in await ocp.list_forms(db, org_id=org_id)]]}


@router.post("/preview")
async def preview_chat_preset(
    body: OrgPresetPreviewBody,
    org_id=Depends(get_verified_org_id),  # noqa: B008
    auth: AuthContext = Depends(get_current_user),  # noqa: B008
    db: AsyncSession = Depends(get_db),  # noqa: B008
) -> dict:
    await _require_admin(db, org_id, auth)
    slots, template = _checked(None, body.slots, body.blocks)
    preset = ocp.to_preset("preview", "", slots, template)
    values = body.values if body.values is not None else ocp.sample_values(slots, only_required=False, template=template)
    try:
        blocks, _origin = expand_with_origin("org.preview", values, "en", {"org.preview": preset})
    except InvalidPresetError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    return {"data": {"blocks": blocks}}


@router.post("", status_code=201)
async def create_chat_preset(
    body: OrgPresetBody,
    org_id=Depends(get_verified_org_id),  # noqa: B008
    auth: AuthContext = Depends(get_current_user),  # noqa: B008
    db: AsyncSession = Depends(get_db),  # noqa: B008
) -> dict:
    await _require_admin(db, org_id, auth)
    if not ocp.NAME_RE.fullmatch(body.name):
        raise HTTPException(status_code=422, detail="name: a lowercase word (a-z, 0-9, _), 2..40 characters, starting with a letter")
    slots, template = _checked(body.name, body.slots, body.blocks)
    # the 30-form cap is counted under a per-organisation lock held to the commit: two saves at once cannot both see «29» and both go in
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(CAST(:k AS text), 0))"), {"k": f"org_chat_presets:{org_id}"})
    count = (await db.execute(select(func.count()).select_from(OrgChatPreset).where(OrgChatPreset.org_id == org_id))).scalar_one()
    if count >= ocp.MAX_PRESETS_PER_ORG:
        raise HTTPException(status_code=422, detail=f"an organisation keeps at most {ocp.MAX_PRESETS_PER_ORG} forms")
    if await ocp.get_form(db, org_id=org_id, called=ocp.full_name(body.name)) is not None:
        raise HTTPException(status_code=409, detail=f"the form {ocp.full_name(body.name)!r} already exists")
    row = OrgChatPreset(
        id=uuid.uuid4(), org_id=org_id, name=body.name, title=body.title.strip(), about=body.about.strip(), slots=ocp.slots_to_json(slots), blocks=template,
        created_by=uuid.UUID(auth.user_id), updated_by=uuid.UUID(auth.user_id),
    )
    db.add(row)
    try:
        await db.commit()
    except IntegrityError as e:  # (two saves of the same name at once: the unique index decides)
        await db.rollback()
        raise HTTPException(status_code=409, detail=f"the form {ocp.full_name(body.name)!r} already exists") from e
    await db.refresh(row)
    return {"data": ocp.listing(row)}


@router.put("/{name}")
async def update_chat_preset(
    name: str,
    body: OrgPresetEditBody,
    org_id=Depends(get_verified_org_id),  # noqa: B008
    auth: AuthContext = Depends(get_current_user),  # noqa: B008
    db: AsyncSession = Depends(get_db),  # noqa: B008
) -> dict:
    await _require_admin(db, org_id, auth)
    row = (await db.execute(select(OrgChatPreset).where(OrgChatPreset.org_id == org_id, OrgChatPreset.name == name).with_for_update())).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="form not found")
    slots, template = _checked(name, body.slots, body.blocks)
    row.title = body.title.strip()
    row.about = body.about.strip()
    row.slots = ocp.slots_to_json(slots)
    row.blocks = template
    row.version = (row.version or 1) + 1
    row.updated_by = uuid.UUID(auth.user_id)
    row.updated_at = func.now()
    await db.commit()
    await db.refresh(row)
    return {"data": ocp.listing(row)}


@router.delete("/{name}")
async def delete_chat_preset(
    name: str,
    org_id=Depends(get_verified_org_id),  # noqa: B008
    auth: AuthContext = Depends(get_current_user),  # noqa: B008
    db: AsyncSession = Depends(get_db),  # noqa: B008
) -> dict:
    await _require_admin(db, org_id, auth)
    row = (await db.execute(select(OrgChatPreset).where(OrgChatPreset.org_id == org_id, OrgChatPreset.name == name).with_for_update())).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="form not found")
    await db.delete(row)
    await db.commit()
    return {"data": {"name": ocp.full_name(name), "deleted": True}}
