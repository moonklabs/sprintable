"""story 5100 (가)(다) — a dedicated tool for the report a bare agent writes as plain text: «numbers · states · progress · a list» told to a person.

Measured on dev (12-01 · 5100 probes v4/v5): bare Claude and bare Codex agents send ONE `send_chat_message` with the whole report as text in `content` and stop — hints AFTER the send change nothing
(6171 merged · 6174 closed). So the guidance has to stand BEFORE the send: the `content` argument's first line, the send tool's first sentence — and this tool, whose arguments ARE the card
(headline · items · stats), so that calling it is the shortest road for such a report (like `request_decision` for a question).

It posts through the SAME `send_chat_message` code (the nonce · retry · hints · outcome-unknown handling are all there): `content` is EMPTY on purpose, `blocks` = header · stat · progress — the closed
block list the server already checks (services/chat_blocks.py). WHY `content` is empty (PO 12-02): words the agent gives are the agent's OWN — the send route marks them `summary_filled: False`, `words_are_summary` is false, and the room draws them beside the card; with the
headline both as `content` and as the header block, a person sees the same head twice. With no words of its own the SERVER writes the message's words (the card's summary: head · first text · item count) and marks them `summary_filled: True` — the room then draws the card alone and
the list preview is the card's summary (conversations.py `if not (body.content or "").strip()`, story 5066 K5c · 5101). It is built from BLOCKS, not from the `progress_report` preset, on purpose: that preset has no `stats` slot (only story_closed · ci_result · review_result
have), and the measurement before a deploy runs against the dev server as it is today."""
from __future__ import annotations

import json
from typing import Annotated, Literal

from mcp.types import TextContent
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, field_validator, model_validator

from ..response import err
from .chat import ConversationScopedInput, SendChatInput, send_chat_message

STAT_VALUE_MAX = 24  # the server's `stat` block limit (value ≤ 24)
BLOCKS_MAX_BYTES = 16 * 1024  # the server's limit for the WHOLE card as the JSON that is stored (services/chat_blocks.py MAX_BYTES — a test pins the two equal; this process cannot import `app.*`)

# the server refuses a text that is blank after `.strip()` (chat_blocks `_text`) — so the door strips first, then counts (a «   » is refused here, not by a 422 round trip; the length is the stripped one)
def _py_strip(v):
    """Python's `str.strip()` — the very one the server's `_text` calls (pydantic's own strip is the Rust one and leaves U+001C..U+001F, U+0085 … in place, which Python strips: a text the door let through and the server refused)"""
    return v.strip() if isinstance(v, str) else v


_Headline = Annotated[str, BeforeValidator(_py_strip), StringConstraints(min_length=1, max_length=120)]
_Label120 = Annotated[str, BeforeValidator(_py_strip), StringConstraints(min_length=1, max_length=120)]
_Label40 = Annotated[str, BeforeValidator(_py_strip), StringConstraints(min_length=1, max_length=40)]
_Detail = Annotated[str, BeforeValidator(_py_strip), StringConstraints(max_length=160)]


class ProgressItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid")  # (a nested row: no `project_id` here — that is the call's, not the row's)

    label: _Label120 = Field(description="이 항목이 무엇인지 한 줄(≤120 · 공백뿐이면 안 됨).")
    status: Literal["pending", "active", "done", "blocked"] = Field(description="pending(아직) · active(하는 중) · done(끝) · blocked(막힘) 중 하나.")
    percent: int | None = Field(default=None, ge=0, le=100, strict=True, description="진행률 0~100 정수(모르면 생략) — 참 · 거짓이나 소수는 안 된다.")  # strict: the server's rule is «an int, not a bool» (chat_blocks percent)
    detail: _Detail | None = Field(default=None, description="이 항목의 부연 한 줄(≤160 · 선택 — 공백뿐이면 없는 것으로 본다).")

    @field_validator("detail", mode="before")
    @classmethod
    def _blank_detail_is_none(cls, v):
        return None if isinstance(v, str) and not v.strip() else v


class ProgressStatInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: _Label40 = Field(description="수치의 이름(≤40 · 공백뿐이면 안 됨).")
    value: str | int | float = Field(description="수치(글자로 바꿔 24자 이내) — 숫자 · «12/20» · «95%» 모두 된다.")

    @field_validator("value")
    @classmethod
    def _value_fits(cls, v: str | int | float) -> str | int | float:
        if len(str(v)) > STAT_VALUE_MAX or not str(v).strip():
            raise ValueError(f"value는 1~{STAT_VALUE_MAX}자여야 합니다(더 긴 내용은 항목의 detail로).")
        return v


class SendProgressReportInput(ConversationScopedInput):
    headline: _Headline = Field(description="머리말 한 줄(≤120 · 공백뿐이면 안 됨) — 카드 제목이자 채팅 목록에 보이는 글.")
    items: list[ProgressItemInput] = Field(min_length=1, max_length=20, description="항목 목록(1~20개) — 각각 label · status(pending|active|done|blocked) · percent? · detail?.")
    stats: list[ProgressStatInput] | None = Field(default=None, max_length=6, description="맨 위에 크게 보일 수치 목록(최대 6개) — 각각 label · value. 없으면 생략.")


    @model_validator(mode="after")
    def _the_card_fits_the_servers_size_limit(self) -> "SendProgressReportInput":
        """the server limits the WHOLE list as stored JSON (UTF-8 bytes — a Korean character is three of them): twenty full-length Korean rows pass every per-field limit and are still a 422"""
        size = len(json.dumps(build_report_blocks(self), ensure_ascii=False).encode("utf-8"))
        if size > BLOCKS_MAX_BYTES:
            raise ValueError(f"카드가 너무 큽니다({size}바이트 > {BLOCKS_MAX_BYTES}바이트) — 항목 수를 줄이거나 detail · label을 짧게 하세요(한글은 글자마다 3바이트).")
        return self


def build_report_blocks(args: SendProgressReportInput) -> list[dict]:
    """header → stat (when given) → progress: the card the room draws for a report of states and numbers"""
    blocks: list[dict] = [{"type": "header", "text": args.headline}]
    if args.stats:
        blocks.append({"type": "stat", "items": [{"label": s.label, "value": str(s.value)} for s in args.stats]})
    items: list[dict] = []
    for it in args.items:
        row: dict = {"label": it.label, "status": it.status}
        if it.percent is not None:
            row["percent"] = it.percent
        if it.detail:
            row["detail"] = it.detail
        items.append(row)
    blocks.append({"type": "progress", "items": items})
    return blocks


async def send_progress_report(args: SendProgressReportInput) -> list[TextContent]:
    """여러 항목의 상태 · 진행 · 수치(목록 · 표 · 여러 숫자)를 사람에게 보고할 때 쓴다 — `headline`(머리말 한 줄) · `items`(항목별 상태) · `stats`(수치)를 주면 한 장의 카드로 간다.
    긴 글을 `send_chat_message`의 content에 쓰는 대신 이 도구를 부른다(보내는 길은 같다 — 응답도 같다). 값이 둘 이상이면(예: 상태별 개수) 한 줄에 들어가도 이 도구로 카드. 하나를 묻는 짧은 물음(몇 개 · 누구 · 언제)의 답이 값 하나이면 쓰지 않고 글 한 줄로 답하되 그 글도 이 대화방에 보낸다."""
    try:
        return await send_chat_message(
            SendChatInput(
                conversation_id=args.conversation_id,
                project_id=args.project_id,
                content="",  # (on purpose: the server fills the words from the card — see the module note; the headline is the header block)
                blocks=build_report_blocks(args),
                message_kind="ack",  # story 5264: a status card is not a question — marked, the receiving host does not send it again when that agent's turn only read
            )
        )
    except Exception as exc:
        return err(exc)
