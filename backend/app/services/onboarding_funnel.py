"""OB-4: 온보딩 funnel 계측 — 이벤트 카탈로그·PII 가드·record/emit (측정계약 doc SSOT).

측정계약 `ob-4-onboarding-funnel-measurement-contract` §1/§2/§4/§5. FE 4종은 프록시
`POST /onboarding/events`로 들어오고, BE 8종은 OB-1~3 동선 seam에서 `emit_onboarding_event`로 박는다.
**키 평문 미저장**(key_prefix prefix-only·전체키 패턴 reject·AC3).
"""
from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.onboarding_event import OnboardingEvent
from app.services.agent_runtime import DESKTOP_RUNTIME_IDS

logger = logging.getLogger(__name__)

# FE-emit — the names the web sends through `POST /onboarding/events` (apps/web/src/app/onboarding/onboarding-telemetry.ts
# `OnboardingEvent`). story #4426 — three of them were never in the catalog and every send was a silent 422
# (`abandoned_explicit` since OB-4 — named in this comment but left out of the set · `desktop_handoff_selected` ·
# `desktop_key_copied` from #3983). The two lists are pinned equal by test_4426_onboarding_event_contract.py.
FE_EMIT_EVENTS = frozenset({
    "onboarding_started", "config_copied", "verify_started", "abandoned_explicit",
    "desktop_handoff_selected", "desktop_key_copied",
    # story #4427 — AC2 «문서 0»: 설정이 진행 중인 탭에서 문서 · 가이드 링크를 열 때(웹 · session_id = setup_id).
    "desktop_doc_opened",
})
# BE-emit 8종(seam map).
BE_EMIT_EVENTS = frozenset({
    "agent_created", "config_generated", "first_auth_seen", "stream_connected",
    "event_sent", "ack_received", "verified", "abandoned",
    # story #4424 — the desktop setup's own steps, written by its endpoints (services/desktop_setup.py)
    "desktop_setup_code_issued", "desktop_setup_confirmed", "desktop_setup_exchanged",
    # the MCP manifest route marks an agent's first tools connection (services/desktop_setup.mark_tools_connected)
    "desktop_tools_connected", "desktop_first_result_seen",
})
# story #4424 (PO 08:42Z) — the names the desktop app (sprintable-mobile) sends through `POST /onboarding/events`, keyed by
# the setup id. That repository cannot carry a line of this list, so the PR that *reads* them (the setup status) carries it;
# the app keeps a copy of these names with a «sent names ⊆ copy» test pointing here. Merge this before the app sends them.
DESKTOP_SHELL_EMIT_EVENTS = frozenset({
    "desktop_workdir_fallback", "desktop_setup_blocked", "desktop_first_screen_human_input", "desktop_first_task_handed",
    # PO 09:58Z — the shell reopens the setup page after a sign-in (the code never sits in the web), so it is the one that
    # knows a sign-in happened: a human hand, sent by the shell
    "desktop_setup_signed_in",
    # story #4433 (Min 11:55Z) — an agent's session ended early (meta member_id · runtime · exit_code) and the person restarted
    # it (meta member_id); the setup status reads them as signals.agents_ended
    "desktop_agent_ended_early", "desktop_agent_restarted",
    # story #4452 (선생님 check A · PO 04:35Z) — an agent of the setup could not be started (meta member_id · reason · code ·
    # runtime · limit · first_member_id); the setup status reads it as signals.agents_start_failed
    "desktop_agent_start_failed",
    # story #4658 (PO 17072 (a) · 17077) — an agent asks for a sign-in (meta member_id · runtime?) and the question is over (meta member_id); the setup
    # status reads them as signals.agents_sign_in
    "desktop_agent_needs_sign_in", "desktop_agent_sign_in_cleared",
})
# story #4438 (PO 18:42Z) — the meta of each name the desktop app sends, one closed shape per name, checked at the entrance
# (POST /onboarding/events): a known field of the wrong kind or with an unknown value → 422 `invalid_meta`, nothing stored; a
# field not in the shape is dropped and the rest stored (PO 19:07Z — refusing the whole event would lose a hand, and an app
# build that adds a field before the server knows it would lose every such event). Twice today a non-string field became a 500 on the read side (4828 reason · 4846 runtime); this closes the class
# instead of one isinstance per read. The readers keep their own guards for rows stored before this check. The app's copy of
# the names is desktop-electron/src/shell-events.ts (sprintable-mobile); a name here needs a shape here (test pins it).
BLOCKED_REASONS = frozenset({"managed_mcp"})
BLOCKED_RUNTIMES = frozenset(DESKTOP_RUNTIME_IDS)  # story 5008: the registry's names (an app build that knows a newer runtime reports it; an older reader reads unknown values as none)
BLOCKED_WHEN = frozenset({"found", "after_start"})  # seen while finding the runtime · the session ended right after start
AGENT_RUNTIMES = frozenset(DESKTOP_RUNTIME_IDS)
EXIT_CODE_RANGE = range(-(2**31), 2**31)
# story #4452 — why the shell could not start an agent: its reason, and for a refusal the daemon's closed code (desktop-protocol:
# adapter_prepare_failed · spawn_failed split out of profile_invalid so the reason is the real one) or the first agent's wait
# (ended · timeout). The web words each one (Yuna 04:41Z); free text is never sent.
START_FAILED_REASONS = frozenset({"runtime_missing", "credentials_refused", "start_refused", "key_unreadable", "first_not_ready", "workdir_needed"})  # 4565: an attached agent waits for its folder
START_FAILED_CODES = frozenset({
    "session_limit", "credentials_missing", "profile_invalid", "unknown_profile", "adapter_prepare_failed", "spawn_failed",
    "not_connected", "bad_reply", "ended", "timeout",
})
_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _fits(spec: dict, v: object) -> bool:
    """One field's value against its spec (the contract file's words): `const` · `enum` (strings) · `type` bool | uuid | int32.
    An unknown spec never fits (closed: a typo in the table refuses, it never lets anything through)."""
    if "const" in spec:
        return v is spec["const"]
    if "enum" in spec:
        return isinstance(v, str) and v in spec["enum"]
    kind = spec.get("type")
    if kind == "bool":
        return isinstance(v, bool)
    if kind == "uuid":
        return isinstance(v, str) and bool(_UUID_RE.match(v))
    if kind == "int32":
        return isinstance(v, int) and not isinstance(v, bool) and v in EXIT_CODE_RANGE
    return False


def _field(required: bool, **spec: object) -> dict:
    return {"required": required, **spec}


# name → field → {required, value spec}. Plain data, so the test holds it equal to the contract file, values included (Kadir
# 228 · PO 19:45Z). Optional fields are the ones an app build may leave out (older builds · unknown values).
DESKTOP_SHELL_META_SHAPES: dict[str, dict[str, dict]] = {
    "desktop_workdir_fallback": {"hinted": _field(True, type="bool")},
    "desktop_setup_blocked": {
        "reason": _field(True, enum=sorted(BLOCKED_REASONS)),
        "runtime": _field(False, enum=sorted(BLOCKED_RUNTIMES)),
        "when": _field(False, enum=sorted(BLOCKED_WHEN)),
    },
    "desktop_first_screen_human_input": {"human_hand": _field(True, const=True)},
    "desktop_first_task_handed": {"via": _field(True, enum=["start", "turn"])},
    "desktop_setup_signed_in": {},
    "desktop_agent_ended_early": {
        "member_id": _field(True, type="uuid"),
        "runtime": _field(False, enum=sorted(AGENT_RUNTIMES)),
        "exit_code": _field(False, type="int32"),
    },
    "desktop_agent_restarted": {"member_id": _field(True, type="uuid")},
    "desktop_agent_start_failed": {
        "member_id": _field(True, type="uuid"),
        "reason": _field(True, enum=sorted(START_FAILED_REASONS)),
        "code": _field(False, enum=sorted(START_FAILED_CODES)),
        "runtime": _field(False, enum=sorted(AGENT_RUNTIMES)),
        "limit": _field(False, type="int32"),  # session_limit's cap (the status read keeps a positive one only)
        "first_member_id": _field(False, type="uuid"),  # first_not_ready: the agent it waited on (the web names its role)
    },
    "desktop_agent_needs_sign_in": {
        "member_id": _field(True, type="uuid"),
        "runtime": _field(False, enum=sorted(AGENT_RUNTIMES)),
    },
    "desktop_agent_sign_in_cleared": {"member_id": _field(True, type="uuid")},
}


def desktop_meta_error(event: str, meta: object) -> str | None:
    """The first known field of `meta` that breaks `event`'s shape (or «meta» itself), None when it fits · None for other
    names. Fields not in the shape are not judged here — desktop_meta_known drops them."""
    shape = DESKTOP_SHELL_META_SHAPES.get(event)
    if shape is None:
        return None
    if not isinstance(meta, dict):
        return "meta"
    for key, spec in shape.items():
        if key not in meta:
            if spec["required"]:
                return key
            continue
        if not _fits(spec, meta[key]):
            return key
    return None


def desktop_meta_known(event: str, meta: dict) -> dict:
    """`meta` with only the fields `event`'s shape knows (the same dict for names without a shape)."""
    shape = DESKTOP_SHELL_META_SHAPES.get(event)
    return meta if shape is None else {k: v for k, v in meta.items() if k in shape}


# Pedro 13:51Z (4426) — names that are a person's act by definition: the hand count reads them by name (once per setup),
# whatever the meta says — the shell sends desktop_setup_signed_in with no meta, and apps already in people's hands keep doing
# so; counting here makes every app build and every row already stored count right.
HUMAN_HAND_EVENTS = frozenset({"desktop_setup_signed_in"})
# §1 canonical = FE-emit ∪ BE-emit (one source each; the router accepts exactly this).
EVENT_CATALOG = FE_EMIT_EVENTS | BE_EMIT_EVENTS | DESKTOP_SHELL_EMIT_EVENTS
# §4 실패사유 taxonomy(8).
FAILURE_REASONS = frozenset({
    "config_error", "no_copy", "no_auth", "stream_unreachable",
    "no_ack", "verify_timeout", "verify_error", "abandoned_explicit",
})

KEY_PREFIX_MAX = 12
# 전체키 형태(sk_live_/sk_test_ + 20자+) — 어느 필드든 발견 시 저장 거부(AC3).
_SECRET_RE = re.compile(r"sk_(live|test)_[A-Za-z0-9]{20,}")


def contains_secret(value: object) -> bool:
    """문자열/중첩 dict/list 어디든 전체키 패턴이 있으면 True(=저장 금지)."""
    if isinstance(value, str):
        return bool(_SECRET_RE.search(value))
    if isinstance(value, dict):
        return any(contains_secret(k) or contains_secret(v) for k, v in value.items())
    if isinstance(value, (list, tuple)):
        return any(contains_secret(v) for v in value)
    return False


def safe_key_prefix(api_key_plaintext: str | None) -> str | None:
    """api_key → prefix-only(≤12자). 평문키 절대 미저장."""
    if not api_key_plaintext:
        return None
    return api_key_plaintext[:KEY_PREFIX_MAX]


def _onboarding_event_row(
    *,
    event: str,
    session_id: uuid.UUID | None = None,
    agent_id: uuid.UUID | None = None,
    org_id: uuid.UUID | None = None,
    project_id: uuid.UUID | None = None,
    runtime: str | None = None,
    env: str | None = None,
    transport: str | None = None,
    key_prefix: str | None = None,
    failure_reason: str | None = None,
    client_ts: datetime | None = None,
    meta: dict | None = None,
) -> OnboardingEvent:
    """The row `record_onboarding_event` stores — built, secret-checked, not yet added to a session (the sweep adds many rows in one flush)."""
    if contains_secret({
        "key_prefix": key_prefix, "failure_reason": failure_reason,
        "runtime": runtime, "env": env, "transport": transport, "meta": meta,
    }):
        raise ValueError("onboarding event contains a secret-shaped value — refused")
    return OnboardingEvent(
        event=event,
        session_id=session_id,
        agent_id=agent_id,
        org_id=org_id,
        project_id=project_id,
        runtime=runtime,
        env=env,
        transport=transport,
        key_prefix=(key_prefix[:KEY_PREFIX_MAX] if key_prefix else None),
        failure_reason=failure_reason,
        client_ts=client_ts,
        meta=meta or {},
    )


async def record_onboarding_event(
    db: AsyncSession,
    *,
    event: str,
    session_id: uuid.UUID | None = None,
    agent_id: uuid.UUID | None = None,
    org_id: uuid.UUID | None = None,
    project_id: uuid.UUID | None = None,
    runtime: str | None = None,
    env: str | None = None,
    transport: str | None = None,
    key_prefix: str | None = None,
    failure_reason: str | None = None,
    client_ts: datetime | None = None,
    meta: dict | None = None,
) -> OnboardingEvent:
    """단일 onboarding_event INSERT(저장 SSOT). 호출자가 commit.

    **RC-1 choke-point PII 방어(산티아고)**: 어느 호출자(endpoint·BE emit·future caller)든 이 단일
    저장 경로를 타므로, 여기서 secret-형태(전체키)를 한 번 더 막는다 — meta 등에 평문키가 섞이면
    ValueError raise(endpoint=422로 전환·emit=fail-silent로 미저장). key_prefix 는 ≤12 절삭(2중화).
    """
    row = _onboarding_event_row(
        event=event, session_id=session_id, agent_id=agent_id, org_id=org_id, project_id=project_id,
        runtime=runtime, env=env, transport=transport, key_prefix=key_prefix,
        failure_reason=failure_reason, client_ts=client_ts, meta=meta,
    )
    db.add(row)
    await db.flush()
    return row


async def emit_onboarding_event(
    db: AsyncSession,
    event: str,
    *,
    agent_id: uuid.UUID | None = None,
    session_id: uuid.UUID | None = None,
    org_id: uuid.UUID | None = None,
    project_id: uuid.UUID | None = None,
    runtime: str | None = None,
    env: str | None = None,
    transport: str | None = None,
    key_prefix: str | None = None,
    failure_reason: str | None = None,
    meta: dict | None = None,
) -> None:
    """BE seam emit — **non-blocking·fail-silent**(측정이 wizard/런타임 UX 절대 안 막음).

    ``begin_nested``(SAVEPOINT)로 격리: emit flush 실패가 호출부 트랜잭션을 poison 하지 않게 한다
    (보조 write 실패→PendingRollbackError 방지). 실패는 삼키고 경고만 — 단일경로 fix·핫패스 무회귀.
    """
    try:
        async with db.begin_nested():
            await record_onboarding_event(
                db, event=event, agent_id=agent_id, session_id=session_id, org_id=org_id,
                project_id=project_id, runtime=runtime, env=env, transport=transport,
                key_prefix=key_prefix, failure_reason=failure_reason, meta=meta,
            )
    except Exception:
        logger.warning("onboarding emit failed event=%s agent=%s", event, agent_id, exc_info=True)


# ─── abandoned 파생(BE SoT·cron) ──────────────────────────────────────────────

ABANDON_THRESHOLD_MINUTES = 30


def _derive_abandon_reason(events: set[str]) -> str:
    """furthest 도달 단계로 실패사유 도출(§4 taxonomy). 단계가 멀수록 후반 사유."""
    if "event_sent" in events or "ack_received" in events:
        return "no_ack"             # verify 디스패치됐으나 ack 미도달
    if "stream_connected" in events:
        return "verify_timeout"     # 연결됐으나 verify 미시작/미완
    if "first_auth_seen" in events:
        return "stream_unreachable"  # 인증했으나 stream 미연결
    if "config_copied" in events:
        return "no_auth"            # 복사했으나 인증 안 함
    return "no_copy"                # config 생성됐으나 복사 안 함


# The events after which an agent's onboarding is over — the sweep never adds `abandoned` after one of them. story #4426
# (Qadir): `abandoned_explicit` (the web's leave signal) was in the docstring but not in the check; it was never stored before
# (a silent 422), and once stored it would have been counted twice (explicit + the sweep's `abandoned`).
SWEEP_TERMINAL_EVENTS = ("verified", "abandoned", "abandoned_explicit")


def _stalled_agents_select(threshold: datetime):
    """The agents the sweep adds `abandoned` for: a `config_generated` older than `threshold` and no terminal event for the same agent — one
    statement (NOT EXISTS), the single definition `has_abandon_candidates` and `sweep_abandoned_onboarding` both read."""
    from sqlalchemy.orm import aliased

    first = aliased(OnboardingEvent)
    return select(first.agent_id).where(
        first.event == "config_generated",
        first.agent_id.isnot(None),
        first.server_ts < threshold,
        ~select(OnboardingEvent.id).where(
            OnboardingEvent.agent_id == first.agent_id,
            OnboardingEvent.event.in_(SWEEP_TERMINAL_EVENTS),
        ).exists(),
    )


async def has_abandon_candidates(db: AsyncSession, *, older_than_minutes: int = ABANDON_THRESHOLD_MINUTES) -> bool:
    """Whether `sweep_abandoned_onboarding` would find an agent to emit for — the sweep's own candidate condition as one read (no lock, no write). The in-app
    timer (story 5156) asks it before a lap; the sweep itself stays what decides."""
    threshold = datetime.now(timezone.utc) - timedelta(minutes=older_than_minutes)
    return (await db.execute(_stalled_agents_select(threshold).limit(1))).first() is not None


async def sweep_abandoned_onboarding(
    db: AsyncSession, *, older_than_minutes: int = ABANDON_THRESHOLD_MINUTES
) -> int:
    """BE-SoT ``abandoned`` 파생: ``config_generated`` 후 ``older_than`` 경과·미``verified``·미``abandoned``
    인 에이전트마다 ``abandoned`` 1건 emit(furthest 단계로 failure_reason). cron 호출.

    **AC3 이중계상 금지**: terminal(``verified``/``abandoned``·FE ``abandoned_explicit`` 포함)이 이미
    있으면 skip — FE explicit/기존 cron-emit 과 중복 카운트하지 않는다. 호출자(cron)가 commit 됨.

    story 5168: the number of statements does not depend on the number of agents — one read gives every stalled agent's events (the old loop asked
    «terminal?» and «events?» per agent over EVERY agent that ever had a `config_generated`, finished ones included: 2,744 statements · 4.8 s on dev),
    and the new `abandoned` rows go in with one flush.
    """
    # RC-2(산티아고 concurrency): 동시 cron 2개가 같은 stalled 에이전트에 중복 abandoned 를 insert 하지
    # 않게 sweep 을 직렬화 — sweep-scoped advisory xact lock. 2번째 cron 은 1번째 commit 까지 대기 후
    # terminal dedup 으로 skip(후보→terminal→insert 분리 구간의 race 차단).
    await db.execute(select(func.pg_advisory_xact_lock(func.hashtext("onboarding_abandoned_sweep"))))

    threshold = datetime.now(timezone.utc) - timedelta(minutes=older_than_minutes)
    stalled = _stalled_agents_select(threshold).distinct()
    events_of: dict[uuid.UUID, set[str]] = {}
    for agent_id, event in (await db.execute(
        select(OnboardingEvent.agent_id, OnboardingEvent.event).where(OnboardingEvent.agent_id.in_(stalled))
    )).all():
        events_of.setdefault(agent_id, set()).add(event)

    if events_of:
        # Writers of `verified` / `abandoned_explicit` do not take the sweep's lock — ask again right before the insert (one more statement, however many agents)
        # so an agent that finished since the read above is not given an `abandoned` on top; the gap left is the flush itself, as in the per-agent loop.
        still_stalled = set((await db.execute(_stalled_agents_select(threshold))).scalars().all())
        events_of = {agent_id: events for agent_id, events in events_of.items() if agent_id in still_stalled}

    rows = [
        _onboarding_event_row(event="abandoned", agent_id=agent_id, failure_reason=_derive_abandon_reason(events))
        for agent_id, events in events_of.items()
    ]
    if rows:
        db.add_all(rows)
        await db.flush()
    await db.commit()
    return len(rows)
