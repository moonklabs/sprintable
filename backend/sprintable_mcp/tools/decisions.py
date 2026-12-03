"""비동기 결정 요청(story #2709) — AskUserQuestion류 블로킹 질문을 논블로킹 결재 사이클로
승격. 새 게이트 메커니즘 발명 0(Gate/approval-request-card/approvals-queue 전부 재사용) —
`POST /api/v2/gates/decisions`가 self-referencing standalone anchor를 원자 생성하는 것만
신규. 답변은 기존 `poll_events`가 실어나른다(별도 왕복 배관 불요, gate_service.py의
`_notify_doc_gate_requester` 일반화가 이미 `_dispatch_conversation_event`→Event INSERT를
탄다)."""
from __future__ import annotations

from mcp.types import TextContent

from ..api_client import client
from ..response import err, ok
from ..schemas import SprintableInput


class RequestDecisionInput(SprintableInput):
    question: str
    assumption: str  # 필수 — 답을 못 받아도 이 가정으로 계속 진행한다는 선언.
    options: list[str] | None = None  # 힌트로만 렌더(강제 아님) — 사람은 자유텍스트로도 답함.
    related_work_item_type: str | None = None
    related_work_item_id: str | None = None
    # story #3004(선생님 정책 확定 2026-08-24) — 결재선(org member_id) 필수. 이 도구는
    # #2985 당시 designated_approver_id 자체를 노출하지 않은 갭이 있었다(HTTP 레이어
    # DecisionRequestCreate.approver_member_id만 있었음) — 이번에 처음 배선하며 정책대로
    # 곧바로 required로 건다(optional로 시작했다가 다시 조이는 두 단계를 밟지 않는다).
    approver_member_id: str


async def request_decision(args: RequestDecisionInput) -> list[TextContent]:
    """사람 판단이 필요한 순간, AskUserQuestion처럼 블로킹 대기하지 말고 이 도구로 결정을
    발행한 뒤 즉시 `assumption`대로 계속 일한다 — 결재함+해당 채팅에 카드로 뜨고(approve=
    가정 확인, reject=note에 실제 답), 답이 오면 poll_events로 왕복한다. 즉답을 강제하지
    않는다(원탭 승인 — 서명/근거열람 불요, 빠른 확인이 이 도구의 존재 이유).

    `options`를 주면 사람 화면에 선택지 단추로 뜬다 — 하나를 누르면 결과 글이 «'질문' — ○○님의 선택: 라벨»로
    온다(그 라벨이 답이다 · «승인»이 아니다)."""
    try:
        body: dict = {
            "question": args.question, "assumption": args.assumption,
            "approver_member_id": args.approver_member_id,
        }
        if args.options:
            body["options"] = args.options
        if args.related_work_item_type and args.related_work_item_id:
            body["related_work_item_type"] = args.related_work_item_type
            body["related_work_item_id"] = args.related_work_item_id
        result = await client.post("/api/v2/gates/decisions", json=body)
        return ok(result)
    except Exception as exc:
        return err(exc)
