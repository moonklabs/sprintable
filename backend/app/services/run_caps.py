"""Per-run time and token caps stored on agent_run_profiles.

A NULL cap is no cap. When a running run crosses a cap it reuses the human stop
(status cancel_requested, reason ``run_cap:time`` or ``run_cap:tokens``) and, when the
org has an owner or admin, files an ``agent_decision_request`` asking whether to raise
the cap. The decision open sits in a savepoint so a failure there does not undo the stop.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.agent_run import AgentRun
from app.models.agent_run_profile import AgentRunProfile

logger = logging.getLogger(__name__)

CANCELLABLE = frozenset({"queued", "held", "running", "hitl_pending"})
MAX_RUNTIME_SECONDS = 24 * 60 * 60
MAX_TOKEN_CAP = 50_000_000


def cap_value_problem(name: str, value: object) -> str | None:
    """None when the value is a legal cap (or an explicit clear)."""
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        return "invalid_run_cap"
    if name == "max_runtime_seconds" and value > MAX_RUNTIME_SECONDS:
        return "invalid_run_cap"
    if name == "max_tokens" and value > MAX_TOKEN_CAP:
        return "invalid_run_cap"
    return None


def breach_kind(
    *,
    started_at: datetime | None,
    now: datetime,
    input_tokens: int | None,
    output_tokens: int | None,
    max_runtime_seconds: int | None,
    max_tokens: int | None,
) -> str | None:
    """``time`` or ``tokens`` when a cap is crossed. Unset caps and unreported tokens are not a breach."""
    if (
        max_runtime_seconds is not None
        and started_at is not None
        and started_at.tzinfo is not None
        and now.tzinfo is not None
        and (now - started_at).total_seconds() >= max_runtime_seconds
    ):
        return "time"
    if max_tokens is not None and (input_tokens is not None or output_tokens is not None):
        used = (input_tokens or 0) + (output_tokens or 0)
        if used >= max_tokens:
            return "tokens"
    return None


def cap_decision_copy(kind: str) -> dict:
    if kind == "time":
        question = "이 실행이 프로필의 시간 상한에 닿았습니다. 상한을 올려 이어갈까요, 여기서 멈출까요?"
    else:
        question = "이 실행이 프로필의 토큰 상한에 닿았습니다. 상한을 올려 이어갈까요, 여기서 멈출까요?"
    return {
        "question": question,
        "options": ["상한을 올리고 다시 실행", "여기서 멈춤"],
        "assumption": "상한을 올리지 않으면 이 실행은 멈춘 채로 둡니다.",
    }


def mark_cancel_for_cap(run: AgentRun, kind: str, now: datetime) -> bool:
    """Move a still-open run to cancel_requested. Already stopped runs are left alone."""
    if run.status not in CANCELLABLE:
        return False
    run.status = "cancel_requested"
    run.cancel_requested_at = now
    run.cancel_reason = f"run_cap:{kind}"
    meta = dict(run.run_metadata or {})
    meta["run_cap"] = {"kind": kind, "at": now.isoformat()}
    run.run_metadata = meta
    return True


async def _load_profile(session: AsyncSession, agent_id: uuid.UUID) -> AgentRunProfile | None:
    return await session.get(AgentRunProfile, agent_id)


async def open_cap_decision(session: AsyncSession, run: AgentRun, kind: str) -> None:
    """File one decision request for this run. No owner/admin, or one already filed: no-op."""
    if (run.run_metadata or {}).get("cap_decision_gate_id"):
        return
    from app.models.project import OrgMember
    from app.services.gate_service import DECISION_REQUEST_GATE_TYPE, create_gate
    from app.services.workflow_line_config import _default_role_id

    approver = (await session.execute(
        select(OrgMember.id).where(
            OrgMember.org_id == run.org_id,
            OrgMember.role.in_(("owner", "admin")),
            OrgMember.deleted_at.is_(None),
        ).order_by(OrgMember.role.desc(), OrgMember.id).limit(1)
    )).scalar_one_or_none()
    if approver is None:
        return
    gate_id = uuid.uuid4()
    role_id = await _default_role_id(session, run.org_id) or gate_id
    facts = {
        **cap_decision_copy(kind),
        "requested_by_member_id": str(run.agent_id),
        "project_id": str(run.project_id),
        "related_work_item_type": "agent_run",
        "related_work_item_id": str(run.id),
        "kind": "run_cap",
        "cap": kind,
    }
    gate = await create_gate(
        session=session,
        org_id=run.org_id,
        work_item_id=gate_id,
        work_item_type="agent_decision",
        gate_type=DECISION_REQUEST_GATE_TYPE,
        member_id=run.agent_id,
        role_id=role_id,
        neutral_facts=facts,
        project_id=run.project_id,
        gate_id=gate_id,
        designated_approver_id=approver,
        notify=False,
    )
    meta = dict(run.run_metadata or {})
    meta["cap_decision_gate_id"] = str(gate.id)
    run.run_metadata = meta
    await session.flush()


async def _maybe_open_decision(session: AsyncSession, run: AgentRun, kind: str) -> None:
    if not (run.cancel_reason or "").startswith("run_cap:"):
        return
    if (run.run_metadata or {}).get("cap_decision_gate_id"):
        return
    try:
        async with session.begin_nested():
            await open_cap_decision(session, run, kind)
    except Exception:
        logger.warning("run cap decision request failed run=%s", getattr(run, "id", None), exc_info=True)


async def enforce_run_cap(session: AsyncSession, run: AgentRun, *, now: datetime | None = None) -> str | None:
    """Stop ``run`` when its profile cap is crossed. Returns the cap kind, or None."""
    now = now or datetime.now(timezone.utc)
    profile = await _load_profile(session, run.agent_id)
    if profile is None:
        return None
    kind = breach_kind(
        started_at=run.started_at,
        now=now,
        input_tokens=run.input_tokens,
        output_tokens=run.output_tokens,
        max_runtime_seconds=profile.max_runtime_seconds,
        max_tokens=profile.max_tokens,
    )
    if kind is None:
        return None
    if mark_cancel_for_cap(run, kind, now):
        await session.flush()
    await _maybe_open_decision(session, run, kind)
    return kind


async def enforce_open_run_caps(session: AsyncSession, *, now: datetime | None = None) -> list[str]:
    """Stop every open run that has crossed its profile cap. Returns the run ids stopped now."""
    now = now or datetime.now(timezone.utc)
    rows = (await session.execute(
        select(AgentRun, AgentRunProfile).join(
            AgentRunProfile, AgentRunProfile.member_id == AgentRun.agent_id,
        ).where(
            AgentRun.status.in_(tuple(CANCELLABLE)),
            or_(
                AgentRunProfile.max_runtime_seconds.is_not(None),
                AgentRunProfile.max_tokens.is_not(None),
            ),
        )
    )).all()
    stopped: list[str] = []
    for run, profile in rows:
        kind = breach_kind(
            started_at=run.started_at,
            now=now,
            input_tokens=run.input_tokens,
            output_tokens=run.output_tokens,
            max_runtime_seconds=profile.max_runtime_seconds,
            max_tokens=profile.max_tokens,
        )
        if kind is None:
            continue
        if mark_cancel_for_cap(run, kind, now):
            stopped.append(str(run.id))
        await _maybe_open_decision(session, run, kind)
    if stopped:
        await session.flush()
    return stopped
