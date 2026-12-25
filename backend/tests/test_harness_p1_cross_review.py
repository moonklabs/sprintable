"""Harness P1 — cross-runtime review on the two-step template."""
from __future__ import annotations

import inspect
import uuid
from unittest.mock import AsyncMock

import pytest

from app.services.cross_runtime_review import (
    CrossReviewError,
    build_cross_review_evidence,
    record_cross_runtime_review,
    review_pair_problem,
)
from app.services.merge_verdict_gate import merge_cross_review_facts
from app.services.verdict_capture import capture_cross_review_verdict


def test_coding_pair_must_be_the_other_runtime():
    assert review_pair_problem("claude-code", "codex") is None
    assert review_pair_problem("codex", "claude-code") is None
    assert review_pair_problem("claude-code", "claude-code") == "cross_runtime_required"
    assert review_pair_problem("codex", "cursor") == "cross_runtime_required"
    assert review_pair_problem("claude-code", None) == "reviewer_runtime_required"
    assert review_pair_problem("cursor", "cursor") == "same_runtime"
    assert review_pair_problem(None, None) is None
    assert review_pair_problem(None, "codex") is None


def test_evidence_keeps_the_outcome_word_and_a_pass_fail_result():
    author, reviewer = uuid.uuid4(), uuid.uuid4()
    evidence = build_cross_review_evidence(
        outcome="ISSUES", author_id=author, reviewer_id=reviewer,
        author_runtime="codex", reviewer_runtime="claude-code", note="repro: pytest tests/x.py",
        recorded_at="2026-12-08T00:00:00+00:00",
    )
    facts = merge_cross_review_facts({"ci_result": "pass"}, evidence)
    assert facts["ci_result"] == "pass"
    assert facts["cross_review"]["outcome"] == "ISSUES"
    assert facts["cross_review"]["result"] == "fail"
    with pytest.raises(CrossReviewError):
        build_cross_review_evidence(
            outcome="MAYBE", author_id=author, reviewer_id=reviewer,
            author_runtime="codex", reviewer_runtime="claude-code", note=None, recorded_at="t",
        )


def test_cross_review_verdict_does_not_resolve_a_qa_gate():
    source = inspect.getsource(capture_cross_review_verdict)
    assert "await resolve_gate_from_verdict" not in source
    assert 'source="cross_review"' in source


@pytest.mark.asyncio
async def test_record_wires_verdict_and_gate_evidence(monkeypatch):
    org_id, story_id = uuid.uuid4(), uuid.uuid4()
    author, reviewer = uuid.uuid4(), uuid.uuid4()

    async def _in_org(*_a, **_k):
        return True

    async def _author(*_a, **_k):
        return author

    async def _runtime(_session, _org, member_id):
        return "claude-code" if member_id == author else "codex"

    capture = AsyncMock(return_value={"recorded": True, "source": "cross_review", "result": "pass"})
    attach = AsyncMock(return_value=True)
    monkeypatch.setattr("app.services.cross_runtime_review.story_in_org", _in_org)
    monkeypatch.setattr("app.services.cross_runtime_review.implementation_author", _author)
    monkeypatch.setattr("app.services.cross_runtime_review.member_runtime", _runtime)
    monkeypatch.setattr("app.services.verdict_capture.capture_cross_review_verdict", capture)
    monkeypatch.setattr("app.services.merge_verdict_gate.record_cross_review_evidence", attach)

    result = await record_cross_runtime_review(
        AsyncMock(), org_id=org_id, story_id=story_id, reviewer_member_id=reviewer, outcome="PASS",
    )
    assert result["verdict"]["result"] == "pass"
    assert result["evidence_attached"] is True
    assert result["evidence"]["author_runtime"] == "claude-code"
    assert result["evidence"]["reviewer_runtime"] == "codex"
    capture.assert_awaited()
    attach.assert_awaited()


@pytest.mark.asyncio
async def test_record_refuses_same_runtime(monkeypatch):
    author = uuid.uuid4()

    async def _in_org(*_a, **_k):
        return True

    async def _author(*_a, **_k):
        return author

    async def _runtime(*_a, **_k):
        return "codex"

    monkeypatch.setattr("app.services.cross_runtime_review.story_in_org", _in_org)
    monkeypatch.setattr("app.services.cross_runtime_review.implementation_author", _author)
    monkeypatch.setattr("app.services.cross_runtime_review.member_runtime", _runtime)
    with pytest.raises(CrossReviewError) as exc:
        await record_cross_runtime_review(
            AsyncMock(), org_id=uuid.uuid4(), story_id=uuid.uuid4(),
            reviewer_member_id=uuid.uuid4(), outcome="PASS",
        )
    assert exc.value.code == "cross_runtime_required"
