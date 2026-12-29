"""Two-step reviews must come from the other coding runtime.

claude-code is reviewed by codex, and codex by claude-code. Any other pair that shares
one runtime is also refused. A human author (no runtime) is not subject to the pair
rule — two-step is also used for non-code approvals. The recorded result is a
``cross_review`` verdict plus merge-gate evidence. It does not approve the merge gate.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

_OPPOSITE = {"claude-code": "codex", "codex": "claude-code"}
_OUTCOMES = frozenset({"PASS", "ISSUES", "BLOCKED"})


class CrossReviewError(Exception):
    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


def review_pair_problem(author_runtime: str | None, reviewer_runtime: str | None) -> str | None:
    """None when this pair may review. A code when the two-step rule refuses it."""
    if author_runtime in _OPPOSITE:
        if not reviewer_runtime:
            return "reviewer_runtime_required"
        if reviewer_runtime != _OPPOSITE[author_runtime]:
            return "cross_runtime_required"
        return None
    if author_runtime and reviewer_runtime and author_runtime == reviewer_runtime:
        return "same_runtime"
    return None


def build_cross_review_evidence(
    *,
    outcome: str,
    author_id: uuid.UUID,
    reviewer_id: uuid.UUID,
    author_runtime: str | None,
    reviewer_runtime: str | None,
    note: str | None,
    recorded_at: str,
) -> dict[str, Any]:
    if outcome not in _OUTCOMES:
        raise CrossReviewError("invalid_outcome")
    return {
        "outcome": outcome,
        "result": "pass" if outcome == "PASS" else "fail",
        "author_member_id": str(author_id),
        "reviewer_member_id": str(reviewer_id),
        "author_runtime": author_runtime,
        "reviewer_runtime": reviewer_runtime,
        "note": note,
        "recorded_at": recorded_at,
    }


async def story_in_org(session: AsyncSession, org_id: uuid.UUID, story_id: uuid.UUID) -> bool:
    from app.models.pm import Story

    row = (await session.execute(
        select(Story.id).where(Story.id == story_id, Story.org_id == org_id)
    )).scalar_one_or_none()
    return row is not None


async def implementation_author(session: AsyncSession, org_id: uuid.UUID, story_id: uuid.UUID) -> uuid.UUID | None:
    from app.models.participation import Participation, ParticipationRole

    return (await session.execute(
        select(Participation.member_id).join(
            ParticipationRole, ParticipationRole.id == Participation.role_id,
        ).where(
            Participation.org_id == org_id,
            Participation.story_id == story_id,
            ParticipationRole.key == "implementation",
        ).order_by(Participation.created_at.desc()).limit(1)
    )).scalar_one_or_none()


async def member_runtime(session: AsyncSession, org_id: uuid.UUID, member_id: uuid.UUID) -> str | None:
    from app.models.member import Member

    row = (await session.execute(
        select(Member.id, Member.runtime_type).where(
            Member.id == member_id, Member.org_id == org_id, Member.deleted_at.is_(None),
        )
    )).first()
    if row is None:
        raise CrossReviewError("member_not_found")
    return row.runtime_type


async def record_cross_runtime_review(
    session: AsyncSession,
    *,
    org_id: uuid.UUID,
    story_id: uuid.UUID,
    reviewer_member_id: uuid.UUID,
    outcome: str,
    note: str | None = None,
    author_member_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    if not await story_in_org(session, org_id, story_id):
        raise CrossReviewError("story_not_found")
    author_id = author_member_id or await implementation_author(session, org_id, story_id)
    if author_id is None:
        raise CrossReviewError("author_unresolved")
    author_rt = await member_runtime(session, org_id, author_id)
    reviewer_rt = await member_runtime(session, org_id, reviewer_member_id)
    problem = review_pair_problem(author_rt, reviewer_rt)
    if problem:
        raise CrossReviewError(problem)
    evidence = build_cross_review_evidence(
        outcome=outcome,
        author_id=author_id,
        reviewer_id=reviewer_member_id,
        author_runtime=author_rt,
        reviewer_runtime=reviewer_rt,
        note=note,
        recorded_at=datetime.now(timezone.utc).isoformat(),
    )
    from app.services.merge_verdict_gate import record_cross_review_evidence
    from app.services.verdict_capture import capture_cross_review_verdict

    verdict = await capture_cross_review_verdict(
        session, org_id, story_id, reviewer_member_id, outcome,
    )
    attached = await record_cross_review_evidence(session, org_id, story_id, evidence)
    return {"ok": True, "verdict": verdict, "evidence_attached": attached, "evidence": evidence}
