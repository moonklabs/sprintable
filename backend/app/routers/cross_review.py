"""Record a two-step cross-runtime review as merge-gate evidence."""
from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id
from app.dependencies.database import get_db
from app.services.cross_runtime_review import CrossReviewError, record_cross_runtime_review
from app.services.member_resolver import assert_caller_is_member

router = APIRouter(prefix="/api/v2/stories", tags=["stories", "Work"])

_STATUS = {
    "story_not_found": 404,
    "member_not_found": 422,
    "author_unresolved": 422,
    "reviewer_runtime_required": 422,
    "cross_runtime_required": 422,
    "same_runtime": 422,
    "invalid_outcome": 422,
}


class CrossReviewBody(BaseModel):
    reviewer_member_id: uuid.UUID
    outcome: Literal["PASS", "ISSUES", "BLOCKED"]
    note: str | None = Field(default=None, max_length=4000)
    author_member_id: uuid.UUID | None = None


@router.post("/{story_id}/cross-review")
async def post_cross_review(
    story_id: uuid.UUID,
    body: CrossReviewBody,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> dict:
    """The reviewer records PASS, ISSUES, or BLOCKED. The author runtime must differ.

    claude-code and codex must review each other. The result is a cross_review verdict
    and, when a merge gate already exists, neutral_facts.cross_review on that gate.
    """
    await assert_caller_is_member(
        body.reviewer_member_id, auth, session, org_id,
        detail="Only the reviewer can record this review",
    )
    try:
        return await record_cross_runtime_review(
            session,
            org_id=org_id,
            story_id=story_id,
            reviewer_member_id=body.reviewer_member_id,
            outcome=body.outcome,
            note=body.note,
            author_member_id=body.author_member_id,
        )
    except CrossReviewError as exc:
        status = _STATUS.get(exc.code, 422)
        raise HTTPException(status_code=status, detail={"code": exc.code, "message": exc.code}) from exc
