"""story 4646 — GET /api/v2/conversations/{conversation_id}/messages/{message_id}/attachments/{index}/content.

얇은 라우터: 판단은 services/chat_attachment_service.read_message_attachment 한 곳에 있다.
"""
import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user_or_gateway, get_verified_org_id_no_project_gate_or_gateway
from app.dependencies.database import get_db
from app.services.chat_attachment_service import read_message_attachment, read_message_attachment_piece

router = APIRouter(prefix="/api/v2/conversations", tags=["conversations", "attachments"])


@router.get("/{conversation_id}/messages/{message_id}/attachments/{index}/content")
async def get_message_attachment_content(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    index: int,
    piece: int | None = Query(None, ge=0, le=100_000, description="story 5232 C — with it: that piece of the ORIGINAL bytes (700 KiB each; piece 0 also tells the sha256 of the whole file)"),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user_or_gateway),     # story 5215: a second computer sees the pictures of its rooms here
    org_id: uuid.UUID = Depends(get_verified_org_id_no_project_gate_or_gateway),
) -> dict:
    if piece is not None:
        p = await read_message_attachment_piece(db, auth, org_id, conversation_id, message_id, index, piece)
        return {"kind": p.kind, "name": p.name, "content_type": p.content_type, "size": p.size, "reason": p.reason, "n": p.n, "of": p.of, "sum": p.sum, "data_base64": p.data_base64}
    r = await read_message_attachment(db, auth, org_id, conversation_id, message_id, index)
    return {
        "kind": r.kind, "name": r.name, "content_type": r.content_type, "size": r.size, "reason": r.reason,
        "width": r.width, "height": r.height, "data_base64": r.data_base64, "text": r.text,
    }
