"""story 5066 (K5) — the list of chat PRESETS (the forms an agent can send as «a name + values»; services/chat_presets.py). Read-only: an agent (through the MCP tool) or a person asks what forms exist, which slots each has (required ·
the words of an enum · the keys of a list's entry). The same list the send path spreads from — one source (the organisation's own forms, story K4, will be listed here beside them).
Org-level like the card catalogue: any authenticated caller of an organisation; nothing here is per project."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id
from app.services.chat_presets import list_presets

router = APIRouter(prefix="/api/v2/chat-presets", tags=["chat-presets", "Organization"])


@router.get("")
async def get_chat_presets(
    org_id=Depends(get_verified_org_id),  # noqa: B008 — (org membership is the gate; the list itself is the product's, the same for every organisation until K4)
    auth: AuthContext = Depends(get_current_user),  # noqa: B008
) -> dict:
    return {"data": list_presets()}
