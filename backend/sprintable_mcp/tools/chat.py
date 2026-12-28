"""채팅 MCP 도구 (5개)."""
from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from typing import Literal

import httpx
from mcp.types import TextContent
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..api_client import SprintableApiError, UnsafeRequestPath, client
from ..response import err, ok
from ..schemas import SprintableInput
from .attachments import upload_attachments

logger = logging.getLogger(__name__)

# story 1995: `[title](entity:type:id) ` 토큰 구조를 변조하는 문자(`\ [ ] ( )`)를 escape.
# FE applyAsset()(chat-input.tsx ~L78-79)의 escape 로직 미러 — raw title에 `]`/`(`/`)`가 섞이면
# markdown-link 토큰 구조를 깨고 임의 링크를 위조할 수 있다(예: `x](https://phish)[y` →
# 렌더 시 phishing 링크로 탈바꿈). 개행은 토큰 한 줄 구조를 깨므로 공백으로 접는다.
_MENTION_TITLE_ESCAPE_RE = re.compile(r"[\\\[\]()]")
_MENTION_TITLE_NEWLINE_RE = re.compile(r"[\r\n]+")


def escape_mention_title(title: str) -> str:
    """agent-authored mention 토큰의 title을 escape — token-injection/forged-link 방지.

    FE `applyAsset()`(chat-input.tsx)와 동일 규칙을 Python으로 미러: `\\`, `[`, `]`, `(`, `)`를
    백슬래시로 escape하고, `\r`/`\n` 연속을 단일 공백으로 접는다. title이 caller 제공이든
    (agent가 임의 문자열 전달 가능) DB에서 fetch한 것이든(문서 제목에 임의 문자 가능) 동일하게
    적용해야 `[{title}](entity:doc:{id})` 토큰 구조가 깨지지 않는다.

    ⛔PO 지적(2026-07-28, #2585 리뷰): 이 함수가 여전히 「규칙이 둘인 자리」 하나를 남긴다 —
    title을 caller가 직접 지정하는 경로(`_resolve_mention_content`에서 `mention.title is not
    None`인 분기)는 백엔드 `build_reference_token`이 만들 토큰이 애초에 없다(그 문자열은 DB에
    없는 caller 전용 표시 문구이므로). 그래서 이 경로만은 어쩔 수 없이 로컬 escape를 계속 쓴다 —
    `_escape_title`(reference_token.py)과 규칙이 갈리면 다시 벌어질 자리로 표시해 둔다.
    """
    escaped = _MENTION_TITLE_ESCAPE_RE.sub(lambda m: "\\" + m.group(0), title)
    return _MENTION_TITLE_NEWLINE_RE.sub(" ", escaped)


# story #2283 후속(오르테가 라이브 실측, 2026-07-28): #2282가 만든 escape-aware 정규식은
# «escape된» `]`만 통과시키고 날것 `]`은 여전히 파서를 못 넘는다(설계상 유지 — greedy/lazy로
# 늘리면 토큰 경계가 모호해져 더 큰 사고를 부른다는 PO 판정). 그러니 "제목을 손으로 짜서
# 토큰 문자열을 만드는" 경로는 이 조직 명명 관례([TAG] 제목)에서 구조적으로 깨진다 — 정답은
# 손으로 안 짓고 **백엔드가 준 reference_token을 그대로 쓰는** 것(#2282 SSOT). doc만
# 지원하던 것을 story/epic까지 넓혀 «형제 비대칭»(FE만 안 깨지는 것)을 없앤다.
#
# ⛔story #2294(2026-07-28, 실제로 걸린 드리프트): task가 백엔드 ENTITY_RESOLVERS에 열렸는데
# 이 dict는 안 늘어 test_mention_entity_endpoints_match_backend_entity_resolvers가 develop
# HEAD에서 RED였다 — 서로 다른 두 PR이 각각은 옳은 변경이었는데 합쳐지며 이 축이 깨진
# "merge-order로만 드러나는" 드리프트였다(#2585는 #2294보다 먼저 작성돼 task를 몰랐다).
# ⛔B단계(2026-07-29): sprint·artifact·hypothesis도 같이 연다(GET /{id} 단건조회 엔드포인트가
# 실재해 title 미지정 mention의 auto-fetch가 가능함을 확認).
# ⛔C단계(story #2314, 2026-07-29): `evidence`도 연다 — GET /api/v2/evidence/{id}가 신설돼
# 그동안 「의도적 제외」였던 근거(단건조회 라우트 자체가 없음)가 사라졌다. evidence엔 title이
# 없어 reference_token은 ref를 대신 쓴다(evidence.py EvidenceResponse.reference_token 참조).
_MENTION_ENTITY_ENDPOINTS: dict[str, str] = {
    "doc": "/api/v2/docs/{id}",
    "story": "/api/v2/stories/{id}",
    "epic": "/api/v2/goals/{id}",
    "task": "/api/v2/tasks/{id}",
    "sprint": "/api/v2/sprints/{id}",
    "artifact": "/api/v2/visual-artifacts/{id}",
    "hypothesis": "/api/v2/hypotheses/{id}",
    "evidence": "/api/v2/evidence/{id}",
}


class MentionRef(SprintableInput):
    """agent 발신 채팅 메시지에 첨부할 entity mention — story 1995(doc 링크 안 됨 근본수정) +
    story #2283/#2294 후속(2026-07-28~29, doc→doc/story/epic/task/sprint/artifact/
    hypothesis 확장) + story #2314(2026-07-29, evidence 확장 — GET /{id} 단건조회 신설로
    「의도적 제외」 근거가 사라져 걷었다).

    type은 스키마 레벨에서 이 목록만 허용(Literal). MCP 서버는 백엔드 `app.*`를 import 하지
    않고 HTTP로만 통신하는 별도 프로세스라(api_client.py 참조) 이 목록을 백엔드
    `reference_registry.ENTITY_RESOLVERS`에서 런타임에 **파생시킬 수 없다** — 두 프로세스가
    같은 값을 손으로 맞춰 유지하는 수밖에 없는 자리다. 대신
    `test_mention_entity_endpoints_match_backend_entity_resolvers`가 **테스트로** 그 동일성을
    고정한다 — 백엔드 registry가 더 늘면 이 테스트가 빨개져서 여기(이 Literal +
    `_MENTION_ENTITY_ENDPOINTS`)도 늘리도록 강제한다.

    ⛔가드가 걸렸을 때 나올 수 있는 세 가지 반응 — 목록을 넓힌다 / 테스트를 고친다(또는
    느슨하게 한다) / 무시한다 — 중 첫 번째만 옳다. GET /{id}가 아예 없는 타입만 예외로, 이유와
    함께 명시 등재한다(조용히 빼지 않는다) — 지금은 그런 타입이 없다.
    """

    type: Literal["doc", "story", "epic", "task", "sprint", "artifact", "hypothesis", "evidence"]
    id: str
    title: str | None = None


class ConversationScopedInput(SprintableInput):
    """story #2427 — send/list/get_chat_message 셋이 요청은 `thread_id`로 받으면서 실제로는
    conversation_id를 뜻했다(URL 경로로 씀). 그런데 이 셋의 «응답」은 백엔드
    `_msg_payload()`(app/routers/conversations.py)가 매번 `conversation_id`·`thread_id`
    필드를 «둘 다» 싣는다 — 응답의 thread_id는 진짜 회신 스레드(nullable, 보통 null)라
    요청의 thread_id(=conversation)와 다른 것을 가리킨다. 같은 이름이 요청·응답에서
    다른 뜻이면, 응답을 보고 그 값을 그대로 다시 넣는 자연스러운 다음 행동이 조용히
    틀린 값을 보내게 된다 — 그게 이 결함의 정의였다(PO 판정, 2026-08-02).

    처방: 요청 쪽 정식 이름을 `conversation_id`로 맞춘다(응답이 이미 그 이름으로 준다).
    `thread_id`는 «폐기 예정 별칭»으로 한동안 받는다 — extra="forbid"(story #2412)와는
    안 부딪힌다(둘 다 «선언된» 필드라 미선언 인자를 막는 축과 다른 축이다). 둘 다 왔는데
    값이 다르면 거부한다 — 조용히 하나를 고르면 이 판이 없애려는 병이 그대로 되살아난다.

    ⛔걷을 조건 — 다음 판에서 실사용 로그(agent 호출)를 세어 `thread_id`(옛 이름) 사용이
    0에 수렴하면 이 필드와 아래 검증을 뺀다. #2792에서 react-hooks lint disable에 붙인
    것과 같은 형태(면제/별칭은 «언제 없앨 수 있는가»가 없으면 영원히 남는다).

    ⛔PO 지적(2026-08-02, #2799 리뷰) — 「걷을 조건」이 적혀만 있으면 그 조건이 «충족됐는지»를
    아무도 못 잰다(호출자는 코드가 아니라 에이전트들의 습관이라 grep으로 못 센다). `thread_id`
    로 들어오면 매번 경고 로그 한 줄을 남긴다 — 이 로그가 그 카운터다. Cloud Logging에서
    `logger="sprintable_mcp.tools.chat"` + "deprecated thread_id alias"로 검색해 최근 N일간
    발화 빈도를 센다. 0에 수렴하면(또는 특정 소수 소비처로만 좁혀지면) 그때 별칭을 걷는다.
    """

    conversation_id: str | None = None
    thread_id: str | None = None  # 폐기 예정 별칭 — conversation_id를 쓰세요

    @model_validator(mode="after")
    def _resolve_conversation_id(self) -> "ConversationScopedInput":
        if self.conversation_id and self.thread_id and self.conversation_id != self.thread_id:
            raise ValueError(
                "conversation_id와 thread_id가 둘 다 주어졌는데 값이 다릅니다 — "
                "thread_id는 conversation_id의 폐기 예정 별칭입니다(응답의 thread_id와는 "
                "다른 뜻이니 혼동하지 마세요). 하나만 쓰거나 같은 값을 주세요."
            )
        if self.thread_id and not self.conversation_id:
            logger.warning(
                "%s: deprecated thread_id alias used instead of conversation_id "
                "(story #2427 — usage counter for when to remove the alias)",
                self.__class__.__name__,
            )
        resolved = self.conversation_id or self.thread_id
        if not resolved:
            raise ValueError(
                "conversation_id가 필요합니다 — thread_id는 폐기 예정 별칭이니 "
                "conversation_id를 쓰세요."
            )
        self.conversation_id = resolved
        return self


class SendChatInput(ConversationScopedInput):
    # story #2629(2026-08-14, 발견 표면 보조축): 「#24」류 맨 스토리 번호는 서버가 발신
    # 시점에 자동으로 entity 임베드 카드로 승격한다(문법을 몰라도 됨) — 이 설명은 그
    # 사실을 알리는 것이지, 아래 escape 규칙을 «가르치려는» 게 아니다(플랫폼이 흡수하는
    # 축과 발견 표면 축은 별개 — 안 배워도 되지만, 알면 entity 토큰(`[제목](entity:type:id)`)
    # 문법을 mentions 필드로 직접 구성할 수도 있다는 것도 알려 준다).
    content: str = Field(
        default="",
        description=(
            # story 5100 (가): the FIRST line of the argument an agent fills — the words are the PO's (12-02): a report of numbers · states · progress · a list goes to a person as a card, and `content` is only its one-line head.
            "여러 항목의 상태 · 진행 · 수치(목록 · 표 · 여러 숫자)를 사람에게 보고하면 content는 머리말 한 줄 · 내용은 blocks(또는 preset). 값이 둘 이상이면(예: 상태별 개수) 한 줄에 들어가도 카드. 하나를 묻는 짧은 물음(몇 개 · 누구 · 언제)의 답이 값 하나이면 카드 없이 글 한 줄로 답하되 그 글도 이 대화방에 보낸다(터미널에만 쓰지 않는다). "
            "메시지 본문(`blocks`를 보내면 비워도 된다 — 서버가 머리·첫 글·항목 수로 채운다). 「#24」처럼 맨 스토리 번호만 써도(코드블록/인라인코드 제외) "
            "서버가 발신 시점에 자동으로 entity 임베드 카드로 승격한다 — 문법을 몰라도 됨. "
            "doc/epic 등 다른 엔티티나 커스텀 표시 문구가 필요하면 `mentions` 필드로 "
            "`[제목](entity:type:id)` 토큰을 직접 구성할 수도 있다."
        ),
    )
    reply_thread_id: str | None = None
    # story 5061 (K1) — a LIST of blocks the room draws as ONE card (progress · table · fields · object cards …). The same closed list the server checks (services/chat_blocks.py) — listed here so an agent need not guess.
    blocks: list[dict] | None = Field(
        default=None,
        description=(
            "방이 한 장의 카드로 그리는 블록 목록(최대 20개·16KB). 블록은 의미만 말한다(모양은 방이 정함): "
            "{type:\"header\",text≤120} · {type:\"text\",text≤2000} · {type:\"fields\",fields:[{label≤40,value≤200}]≤10} · "
            "{type:\"divider\"} · {type:\"context\",text≤200} · {type:\"ref\",kind:\"story\"|\"epic\"|\"task\"|\"sprint\"|\"doc\"|\"artifact\"|\"hypothesis\"|\"evidence\",ref:UUID} · "
            "{type:\"progress\",title?,items:[{label≤120,status:\"pending\"|\"active\"|\"done\"|\"blocked\",detail?≤160,percent?0-100,ref?:{kind,ref}}]≤20} · "
            "{type:\"table\",columns:[≤6],rows:[[셀≤120]]≤20} · "
            "{type:\"status\",state:\"working\"|\"waiting\"|\"done\"|\"blocked\"|\"failed\",text?≤80} · "
            "{type:\"stat\",items:[{label≤40,value≤24,unit?≤12,delta?:{dir:\"up\"|\"down\"|\"flat\",text≤40,good?:bool}}]≤6} · "
            "{type:\"steps\",items:[{label≤80,state:\"done\"|\"active\"|\"pending\"|\"failed\",time?≤24}]≤12} · "
            "{type:\"checklist\",items:[{label≤120,state:\"pass\"|\"fail\"|\"wait\",note?≤160}]≤20} · "
            "{type:\"code\",text≤2000,title?≤40} · {type:\"details\",text≤2000,summary?≤80,open?:bool}(긴 내용을 접어 둠) · "
            "{type:\"next\",text≤160,who?≤40}(다음 단계 — 누가 · 무엇을) · "
            "{type:\"chart\",kind:\"bar\"|\"line\",labels:[≤20]≤12,series:[{name≤24,points:[0 이상의 숫자 — labels와 같은 개수]}]≤4} · "
            "{type:\"choices\",question≤200,context?≤300,options:[{value≤64(같은 블록 안에서 겹치지 않게),label≤80,hint?≤120,recommended?:bool(하나만)}]2~6}(사람에게 하나를 고르게 한다 — 단추로 뜨고, 누르면 «○○님의 선택: 라벨»이 방에 한 줄로 오며 그 값이 그대로 나에게 도착한다. 번호 목록 «1. 2. 3.» 글 대신 쓴다) · "
            "{type:\"actions\",actions:[{value≤64,label≤40,style?:\"primary\"|\"danger\"(primary는 하나만),confirm?≤120(되돌릴 수 없으면 확인 문구)}]1~4}(단추 — 사람이 하나를 누르면 같은 식으로 도착한다) · "
            "{type:\"form\",title?≤80,submit_label?≤40,fields:[{id(소문자·숫자·_ ≤32, 겹치지 않게),kind:\"text\"|\"date\"|\"check\"|\"multi\"|\"slider\",label≤80,hint?≤120,required?:bool, "
            "text: max_length?1~2000(기본 500)·multiline?, date: mode?\"date\"(YYYY-MM-DD)|\"datetime\"(시간대 오프셋 포함 ISO)·min?·max?, check: 참/거짓, multi: options:[{value≤32 소문자·숫자·_·-,label≤80}]2~10·min?·max?(고르는 개수), slider: min·max·step?·default?}]1~10}"
            "(날짜 · 메모 · 여러 값을 사람에게 물을 땐 글로 풀어 묻지 말고 이 카드 한 장으로 — 사람이 칸을 채워 한 번에 보내면 «○○님이 입력을 보냈어요 — …» 한 줄이 방에 오고, 값은 그 줄의 block_answer.values({칸 id: 값})로 도착한다. 글 칸 max_length 합은 2000 이하). "
            "fields의 값에 strike:true를 주면 정정 전 값이 취소선으로 보인다. 목록 밖 type·한도 초과·내가 못 보는 객체를 가리키는 ref는 글 전체가 422(몇 번째 블록인지 알려 준다). "
            "응답의 blocks_drawn이 방이 그린 블록 수다. "
            "글은 처음 보는 사람이 바로 알아듣는 흔한 제품 말로 쓴다 — 장→스토리 · 시험→테스트 · 가름→결정 · 넘김→인계 · 검수→검토 · 판→버전 · 가지·머리→브랜치·커밋 · 올림·서빙→배포·서비스 반영 · "
            "바퀴→확인 절차 · 대본→절차 · 탐침→점검 · 게이트→검사 · 사실←출처·짐작→근거·추정 · 잰·안 잼→측정함·미측정 · 죽은 변이→검출한 변이."
        ),
    )
    # story 5066 (K5) — a PRESET: «a form name + values», the server spreads it into blocks (so an agent does not build twenty blocks by hand). The forms and their slots come from `sprintable_list_chat_presets`.
    preset: str | None = Field(
        default=None,
        description=(
            "틀 이름(예: progress_report · pull_request · decision_request, 또는 이 조직 관리자가 만든 틀 org.release_note) — 틀 목록과 칸은 `sprintable_list_chat_presets`로 본다. `values`에 칸 값을 주면 서버가 블록으로 펼쳐 방이 한 장의 카드로 그린다"
            "(빈 칸은 그 줄이 빠진다 · 필수 칸이 빠지거나 모르는 칸 · 낱말 밖 값은 글 전체가 422로 칸 이름을 알려 준다). `blocks`와 같이 못 쓴다(둘 중 하나). 응답의 blocks_drawn이 방이 그린 블록 수다. 조직 틀이 더는 펼쳐지지 않으면(블록 종류가 바뀌어 깨진 틀) 카드 대신 글로만 가고 응답에 preset_degraded.reason이 온다 — 그 틀은 조직 관리자가 고칠 때까지 쓰지 않는다."
        ),
    )
    values: dict | None = Field(
        default=None,
        description="`preset`의 칸 값 — {칸이름: 값}. 칸 종류: 글(문자열) · 낱말(정해진 낱말 중 하나) · 목록([{키:값}]) · 객체 가리킴({kind, ref}) · 숫자 · true/false. 모든 틀이 공통으로 가진 칸: next(다음 단계 한 줄) · next_who · details(긴 내용 접기) · details_title · footnote.",
    )
    # story 5066 (K5c-3) — a CORRECTION: this message corrects an earlier message of YOURS in this room (its id). The server marks the earlier one «corrected» (with a way to the new one) and this one shows «earlier message».
    corrects: str | None = Field(
        default=None,
        description="이 메시지가 바로잡는 «내가 이 방에 보낸 앞 메시지»의 id. 서버가 앞 메시지에 «수정됨 · 수정본 보기»를 붙이고 이 메시지에는 «이전 메시지»를 보인다. 내 글이 아니거나 다른 방의 글 · 지운 글이면 거절(422) · 이미 바로잡은 글이면 409(그 정정글을 다시 바로잡으세요). 보통은 틀 `correction`(잘못된 값 · 바른 값 · 무엇에 대한 것인지)과 같이 보낸다",
    )
    # story #4329 — `message_type` · `review_type` · `metadata`는 뺐다: MCP가 `metadata`로 묶어 보냈지만 BE `SendMessageRequest`에
    # 그 필드가 없어 조용히 버려졌다(저장 · 표시된 적 없음). 저장이 필요한 쓰임이 생기면 별도 카드(PO 결정 · API 표면 넓히지 않음).
    # story #5c29454b(③ 구조화 회신, AC1 발신 계약) — BE `SendMessageRequest.message_kind`
    # (conversations.py, E-ACTIVATION S1)가 이미 받는 4-enum 발신 신호인데, 이 MCP 도구가
    # 여태 노출을 안 해 발신측이 kind를 실을 길이 없었다(FE result 카드 레일이 헛도는
    # 근본원인 — doc result-card-final-spec-5c29454b). top-level 4-enum이라 BE가
    # `_ACTIVATION_KINDS`로 검증한다. 명시 안 하면 None 유지(조용한 유도 금지 — no-fiction).
    message_kind: Literal["request", "handoff", "result", "ack"] | None = Field(
        default=None,
        description=(
            "이 메시지의 의미 유형(4개뿐). result로 보내면 FE가 "
            "«판정+근거+다음 행동» 카드로 렌더한다(긴 report성 메시지일 때) — 판정을 보고할 "
            "땐 반드시 이걸 실어라, 안 실으면 보수적 어휘 추론(PASS/FAIL 등)에만 기대야 "
            "하고 판정 dot(성공/반려 색)도 안 뜬다. 원문에 「다음: ...」류 다음 행동 문구를 "
            "같이 적어야 다음 행동 박스가 뜬다(지어내지 않음). "
            "상태 · 진행 글은 ack, 끝 보고는 result로 보낸다. 안 달면 받는 에이전트가 읽기만 했을 때 그 글이 한 번 더 갈 수 있다."
        ),
    )
    # [{content_base64, name, content_type}, ...] — 스샷/작은 문서(최대 5개·파일당 2MiB·총 6MiB).
    attachments: list[dict] | None = None
    # story 1995: agent가 human의 `#` 트리거 doc mention(chat-input.tsx applyEntity())과 동형인
    # `[title](entity:doc:id) ` 토큰을 content에 합성 — human 경로가 만드는 토큰을 agent 경로도
    # 만들 수 있게 해 doc backlink/link가 agent 발신 메시지에서도 동작하게 한다.
    mentions: list[MentionRef] | None = None
    # story #2618: 위 `mentions`(entity-참조)와 별개 — 팀원 @멘션(구조화, UUID). REST
    # `SendMessageRequest.mentioned_ids`(app/routers/conversations.py)에 그대로 전달한다.
    # FE 피커(chat-input.tsx)가 이미 채워 보내는 필드인데 MCP 스키마에만 없었다(#3000 그라운딩
    # ⑦ 발견) — channel_router.py mentions-레벨 알림게이팅·전용 conversation.mention 알림/푸시·
    # DM 비참가자 멘션 시 group 자동 포크·체인뎁스 초과 시 human_intervention 타깃 한정, 4개
    # 소비처가 실제로 갈리므로(#2636 (b)안류 죽은 파라미터 아님) 배선만으로 실효과가 난다.
    # 이름→ID 해석은 기존 `sprintable_list_team_members`(id+name 노출)로 이미 가능. 텍스트
    # `@handle` 파싱 경로는 story #2646(2026-08-14)로 은퇴 — 팀원 멘션은 이 필드가 유일 경로.
    mentioned_ids: list[str] | None = None


class CreateConversationInput(SprintableInput):
    participant_ids: list[str]
    title: str | None = None


class ListChatMessagesInput(ConversationScopedInput):
    limit: int | None = None
    before: str | None = None


class ListConversationsInput(SprintableInput):
    """story #3331 — 에이전트가 자기 conversation 목록을 조회할 도구가 없어(id를 이미 알아야
    읽히는 send/list_chat_messages/get_chat_message뿐) «채널로 밀려온 방」 밖의 존재를 아예
    몰랐다(실사고: 담롱↔선생님 DM 896235be에 담롱 앞 결재 카드 2장이 있었는데도 세션 내내
    발견 못 함). `GET /api/v2/conversations`(agent 키 호환 확認 完 — 이 라우터의 다른
    엔드포인트와 동일 `get_current_user` 의존성)를 그대로 노출 — 새 REST·새 인증 0.

    ⚠️이 REST가 받는 파라미터는 project_id(선택 — 거르기만)·include_agent_conversations·limit·offset
    뿐이다(conversations.py::list_conversations 실측) — `since`나 참여자 필터는 API 자체에
    없어 지어내지 않는다(story 처방 2/3은 이 PR 스코프 밖, API 확장이 별도 필요).

    story #4846 (ORG-CHAT) — 방은 조직의 것이고 프로젝트는 표시다. 이 목록은 **«내가 든 방 전부»**(프로젝트 없는 방 포함)이고, 각 줄이 자기
    `project_id` / `project_name`(없으면 null)을 말한다. `project_id`(베이스 클래스 필드)를 주면 그 프로젝트의 방만 거르고, 안 주면 조직 전체 —
    프로젝트가 여럿이어도 오류 없음. «프로젝트 없는 방만»은 `only_without_project=true`."""

    only_without_project: bool = Field(
        default=False,
        description="true면 프로젝트가 없는 방만 거른다(project_id와 같이 쓰지 않음). 기본: 조직 안 내 모든 방.",
    )

    include_agent_conversations: bool = Field(
        default=False,
        description=(
            "org owner/admin 키에서만 유효 — agent끼리만 있는(휴먼 미참여) 대화까지 포함한다. "
            "그 외 role은 서버가 403을 낸다."
        ),
    )
    limit: int | None = None
    offset: int | None = None


class GetChatMessageInput(ConversationScopedInput):
    message_id: str


# story 5089 — a story is linked ONCE in a message. The server lifts a bare «#N» of the words into the story's link (and, from 5089, only the first of a story); this tool appends the `mentions` tokens at the END —
# so a mention whose story is already in the words (its `entity:` token, or its bare number that the server will lift) would put the same story in the message twice. The bare-number reading below is a HEURISTIC of
# the words (code spans and «PR #N» are not counted — the server leaves those alone, and a mention skipped for them would lose its link); the token check by id is exact.
_CODE_SPAN_RE = re.compile(r"```.*?```|`[^`\n]+`", re.DOTALL)
_PR_BEFORE_RE = re.compile(r"(?:\b[Pp][Rr]s?|\b[Pp]ull(?:[\s_-]*[Rr]equest)?|\b[Mm][Rr]s?)[\s:]*$")


def _mention_already_in_content(content: str, mention_type: str, mention_id: str, story_number: int | None = None) -> bool:
    """story 5089 — is this mention's entity already a part of the words? By its `entity:<type>:<id>` token (exact), or — for a story whose number is known — by its bare «#N» outside code spans and pull-request mentions."""
    if not content:
        return False
    if f"entity:{mention_type}:{mention_id}".lower() in content.lower():
        return True
    if story_number is None or mention_type != "story":
        return False
    plain = _CODE_SPAN_RE.sub(lambda m: " " * len(m.group(0)), content)
    # (the server's own reading of a bare number: digits — any Unicode digit, `int()` reads them — and NOT followed by a Latin letter (`#46abc` is a hex colour, not a story): the same boundary here; a number glued after a word or a path is left to the
    # server as «not sure» — then the mention is appended as before)
    for m in re.finditer(r"(?<![\w#/])#(\d+)(?![A-Za-z])", plain):
        if int(m.group(1)) == story_number and not _PR_BEFORE_RE.search(plain[max(0, m.start() - 24):m.start()]):
            return True
    return False


async def _resolve_mention_content(args: SendChatInput) -> str:
    """story 1995 + #2283 후속: mentions → `[title](entity:<type>:id) ` 토큰을 합성해 content에
    붙인다.

    ⛔title 미지정 mention은 GET(_MENTION_ENTITY_ENDPOINTS)으로 엔티티를 조회하고, 그 응답의
    `reference_token` 필드(#2282 SSOT — DocResponse/StoryResponse/GoalResponse가
    @computed_field로 매 직렬화마다 서버가 escape까지 끝내 만든 것)를 **그대로** 쓴다 — title을
    가져와 여기서 다시 escape하지 않는다. 로컬 escape 로직(`escape_mention_title`)과 백엔드
    `build_reference_token`의 escape 규칙이 각각 따로 존재하면(오늘 하루 반복 걸린 twin-system
    클래스) 한쪽만 고쳐질 때 다시 벌어진다 — 서버가 이미 만든 토큰을 재사용하면 그 위험 자체가
    없다. 응답에 `reference_token`이 없으면(구버전 백엔드 등 방어적 폴백) title로 로컬 조립하고
    경고 로그를 남긴다. 404/기타 에러는 그대로 propagate(호출자 send_chat_message의 try/except가
    잡아 err()로 노출·메시지 POST 자체를 막는다 — broken 토큰이 실린 반쪽 메시지가 저장되는 걸
    방지).

    title **지정** mention(캐릭터가 표시 문구를 커스텀하고 싶을 때)은 백엔드에 해당 문자열의
    토큰이 없으므로 로컬 escape로 직접 짓는다 — 이 경로만 `escape_mention_title`을 쓴다.

    join 컨벤션: 각 토큰은 FE applyEntity()/applyAsset() 관례와 동일하게 trailing space를 포함
    (`[title](entity:doc:id) `) — 여러 mention은 토큰을 그대로 이어붙이고(토큰마다 이미 뒤 공백이
    있어 추가 구분자 불필요), 원 content가 비어있지 않으면 content와 토큰 블록 사이에 공백 하나를
    삽입한다. 예: content="see this" + mentions=[{title:"My Doc", id:"<uuid>"}] →
    "see this [My Doc](entity:doc:<uuid>) ".
    """
    tokens: list[str] = []
    added: set[tuple[str, str]] = set()  # story 5089 — (type, id) already appended: the same entity named twice in `mentions` is one token
    for mention in args.mentions or []:
        key = (mention.type, str(mention.id).lower())
        if key in added or _mention_already_in_content(args.content, mention.type, mention.id):
            continue  # (its token is in the words already — nothing to look up either)
        if mention.title is not None:
            tokens.append(f"[{escape_mention_title(mention.title)}](entity:{mention.type}:{mention.id}) ")
            added.add(key)
            continue
        endpoint = _MENTION_ENTITY_ENDPOINTS[mention.type].format(id=mention.id)
        entity = await client.get(endpoint)
        number = entity.get("story_number") if isinstance(entity, dict) else None
        if isinstance(number, int) and _mention_already_in_content(args.content, mention.type, mention.id, number):
            continue  # (its bare number is in the words: the server lifts that one into the link)
        token = (entity.get("reference_token") if isinstance(entity, dict) else None) or None
        if token is None:
            # ⛔PO 지적(2026-07-28, #2585 리뷰): "경고만"으로는 이 폴백이 실제로 얼마나
            # 타는지 아무도 모른다 — 그러면 twin-rule(로컬 escape vs 서버 build_reference_token)
            # 이 살아 있는데 살아 있는 줄 모르는 상태가 된다. 이 경고 로그 자체가 그 카운터다 —
            # Cloud Logging에서 logger="sprintable_mcp.tools.chat" + "missing reference_token"
            # 문자열로 검색해 발화 빈도를 센다. 만료 날짜를 미리 정하지 않은 이유: MCP와 백엔드가
            # 같은 배포 유닛(둘 다 backend/ 하위)이라 정상 상태에선 skew가 없어야 하지만, Cloud
            # Run 리비전 교체 중 짧은 창(구 리비전 파드가 아직 트래픽을 받는 순간)엔 실제로 있을
            # 수 있다 — 그게 "일회성"인지 "배포마다 반복"인지 아직 실측이 없다. 카운트가 0에
            # 수렴하면(또는 배포 롤아웃 창에서만 튀는 패턴이 확인되면) 그때 폴백을 걷는다.
            title = (entity.get("title") or "") if isinstance(entity, dict) else ""
            token = f"[{escape_mention_title(title)}](entity:{mention.type}:{mention.id})"
            logger.warning(
                "send_chat_message: %s %s GET response missing reference_token — built locally "
                "as fallback (possible backend/mcp version skew)",
                mention.type, mention.id,
            )
        tokens.append(f"{token} ")
        added.add(key)
    token_block = "".join(tokens)
    if not token_block:
        return args.content  # (everything named is in the words already: the words as they are)
    return f"{args.content} {token_block}" if args.content else token_block


# story 5095 — a send whose request WAS made but whose answer never came back (a read timeout · a connection that went away · an unreadable answer) is not a failure the server confirmed: the message may be saved already
# (measured 12-01: the answer was an empty «UNKNOWN», the message was in the room, the agent sent it again and the room held it twice). What to do now is said in the answer, not guessed by the agent.
_SEND_OUTCOME_UNKNOWN_HINT = (
    "서버가 이 글을 이미 저장했을 수 있어요(답이 오기 前에 끊겼어요) — 다시 보내기 前에 sprintable_list_chat_messages로 이 방의 최근 글을 읽어 같은 글이 이미 있는지 확인하세요."
)


# (a REPLY is not in the room's list of latest messages — `sprintable_list_chat_messages` lists the top level only — so a reply is checked on the message it answers)
_SEND_OUTCOME_UNKNOWN_REPLY_HINT = (
    "서버가 이 답을 이미 저장했을 수 있어요(답이 오기 前에 끊겼어요) — 답은 방의 최근 글 목록에 안 나와요. 다시 보내기 前에 sprintable_get_chat_message로 답을 단 그 글의 reply_count · last_reply_at을 보고 같은 답이 이미 달렸는지 확인하세요."
)


# story 5095 (PO 12-01 review of PR 6163): did the request reach the app? Three kinds of failure say «no» or «the app judged it»:
#  · a failure while CONNECTING (ConnectError · ConnectTimeout · PoolTimeout) — the request body never went out, nothing can be saved;
#  · a path refused before any request (UnsafeRequestPath);
#  · an answer the APP gave — a JSON body (4xx, a 5xx the app raised itself). The front (Cloud Run's) answers 502 · 503 · 504 with HTML or plain text or
#    nothing: that is NOT the app's answer — the app may have saved before the front gave up — so only those three codes with a non-JSON body are «unknown».
#  · …and the app's OWN «unhandled exception» 500 (JSON, code INTERNAL_ERROR — main.py unhandled_exception_handler): send_message commits BEFORE it
#    is done (`await db.commit()` at conversations.py:4903, then `db.refresh(msg)` · `_msg_payload` · the SSE push · `_announce_message_updated` · the answer
#    itself — none of them caught), so that 500 can be «saved, then the error». An HTTPException 500 («event dispatch failed» → code HTTP_500) is raised
#    BEFORE the commit and stays «not told as unknown».
# Everything else that came back after the request went out (read timeout, a dropped connection, a body that would not parse …) is unknown.
_NOT_SENT_TRANSPORT_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)
_FRONT_ANSWER_STATUSES = frozenset({502, 503, 504})
_APP_UNHANDLED_ERROR_CODE = "INTERNAL_ERROR"  # (the code of main.py's unhandled-exception envelope — an uncaught exception, which can come AFTER the commit)


def _send_outcome_unknown(exc: BaseException) -> bool:
    if isinstance(exc, (UnsafeRequestPath, *_NOT_SENT_TRANSPORT_ERRORS)):
        return False
    if isinstance(exc, SprintableApiError):
        if exc.status == 500 and exc.code == _APP_UNHANDLED_ERROR_CODE:
            return True
        return exc.status in {500, *_FRONT_ANSWER_STATUSES} and not isinstance(exc.body, dict)
    return True


# story 5095 (B): when the answer of a send did not come back (the outcome unknown, as `_send_outcome_unknown` tells), it is sent ONCE more with the SAME token — the server answers a repeat with the message it already made. Only when the
# server said it takes an agent's token (`client.agent_send_nonce`, from /auth/me): an older server would make a second message. The whole send stays inside one budget — the shortest tool-call limit a host sets by default is Codex's 300 s
# (openai/codex codex-rs/codex-mcp/src/rmcp_client.rs DEFAULT_TOOL_TIMEOUT, tag rust-v0.160.1 line 106; Claude Code's default is 1e8 ms, MCP_TOOL_TIMEOUT overrides), a user may set it lower — so 55 s in all: the first try as ever
# (30 s a step), the second only for what is left of the budget, and not at all when less than 5 s is left.
SEND_TOTAL_BUDGET_S = 55.0
SEND_MIN_RETRY_S = 5.0


async def _post_send(conversation_id: str, payload: dict, *, may_send_again: bool):  # (the path is built HERE from the id — a literal the MCP path contract guard reads, not a path handed in)
    started = time.monotonic()
    try:
        return await client.post_full(f"/api/v2/conversations/{conversation_id}/messages", json=payload)
    except Exception as first_failure:  # noqa: BLE001
        if not may_send_again or not _send_outcome_unknown(first_failure):
            raise
        remaining = SEND_TOTAL_BUDGET_S - (time.monotonic() - started)
        if remaining < SEND_MIN_RETRY_S:
            raise
        logger.warning("send_chat_message: the answer did not come back (%s) — sending once more with the same token (%.0f s left)", type(first_failure).__name__, remaining)
    return await asyncio.wait_for(client.post_full(f"/api/v2/conversations/{conversation_id}/messages", json=payload), timeout=remaining)


async def send_chat_message(args: SendChatInput) -> list[TextContent]:
    """conversation thread에 채팅 메시지 발송.

    응답의 thread_id는 «회신 스레드» ID입니다(대화 ID가 아닙니다 — 대화 ID는
    conversation_id입니다). 회신이 아닌 메시지는 보통 null입니다.
    """
    uploaded_urls: list[str] = []
    request_made = False  # story 5095: the POST was sent (an answer that did not come back is then «outcome unknown», not «not sent»)
    try:
        if not args.content and not args.blocks and not args.preset:
            raise ValueError("content, blocks, preset 중 하나는 있어야 합니다.")
        if args.preset and args.blocks:
            raise ValueError("blocks와 preset은 같이 보낼 수 없습니다(둘 중 하나).")
        content = await _resolve_mention_content(args) if args.mentions else args.content
        payload: dict = {"content": content}
        if args.blocks:
            payload["blocks"] = args.blocks
        if args.preset:  # story 5066 (K5): the SERVER spreads the form into blocks (and names which form on the message)
            payload["preset"] = args.preset
            if args.values is not None:
                payload["values"] = args.values
        if args.corrects:  # story 5066 (K5c-3)
            payload["corrects"] = args.corrects
        if args.reply_thread_id:
            payload["thread_id"] = args.reply_thread_id
        if args.mentioned_ids:
            payload["mentioned_ids"] = args.mentioned_ids
        # story #5c29454b AC1 — top-level 필드(meta에 얹지 않는다, BE가 top-level에서만
        # 읽는다 — conversations.py SendMessageRequest.message_kind).
        if args.message_kind:
            payload["message_kind"] = args.message_kind
        attachments = await upload_attachments(
            f"/api/v2/conversations/{args.conversation_id}/attachments", args.attachments,
        )
        uploaded_urls = [a["url"] for a in attachments if isinstance(a, dict) and a.get("url")]
        if attachments:
            payload["attachments"] = attachments
        # ⛔story #2294 ③ 후속(오르테가 라이브 실측, 2026-07-29): 백엔드 응답은
        # `{"data": {...메시지}, "references": {...}?, "command_gate": {...}?}` 모양인데,
        # 일반 unwrap 경로(SprintableApiClient.request의 기본 동작)가 sibling 키를 전부
        # 버리고 data만 반환했다 — references{stored,dropped} 사이드밴드가 CI green·배포
        # SHA 일치에도 MCP 호출부에는 한 번도 안 닿던 정확한 원인(같은 이유로 command_gate도
        # 처음부터 MCP 경로에서 안 보였다 — 이번에 같이 드러난 기존 버그). unwrap=False로
        # 원본을 받아 여기서 명시적으로 재구성한다 — 기존 MCP 호출부가 기대하는 평탄한
        # 메시지 필드 모양은 그대로 유지하면서 sibling 키만 얹는다(회귀 0: sibling이 없는
        # 평문 메시지는 이전과 byte-identical).
        may_send_again = client.agent_send_nonce  # story 5095 (B): a token per call, and a second send of it, only against a server that said it takes one
        if may_send_again:
            payload["client_nonce"] = uuid.uuid4().hex
        request_made = True
        raw = await _post_send(args.conversation_id, payload, may_send_again=may_send_again)
        result: dict = dict(raw.get("data") or {}) if isinstance(raw, dict) else raw
        if isinstance(raw, dict):
            # story #4430 — `delivery` (participants a block kept the message from: a count and a closed reason) must reach
            # the agent that sent it too; the silent two-month loss had an agent on the sending side.
            for sibling_key in ("references", "command_gate", "forked", "forked_conversation_id", "delivery", "hints", "preset_degraded"):  # ("preset_degraded": story 5064 K4 — the organisation's form could not be spread, the card went out as words: the sender must hear why) ("hints": story 5063 — what the product tells an agent about the shape of its own words)
                if sibling_key in raw:
                    result[sibling_key] = raw[sibling_key]
        if isinstance(result, dict) and result.get("blocks"):
            result["blocks_drawn"] = len(result["blocks"])  # story 5061 (K1): how many blocks the room draws
        return ok(result)
    except Exception as exc:
        if uploaded_urls:
            # 업로드는 성공했으나 메시지 생성이 실패한 경우 — asset registry 는 SAVE-time(메시지
            # 저장 트랜잭션)에만 동기화되므로 이 객체들은 미등록 orphan blob 으로 남는다(무해·
            # data-loss 아님). 운영 가시성을 위해 로그만 남김(best-effort cleanup 대상 아님 —
            # storage 자체 GC/grace cron 이 있다면 그쪽이 담당).
            logger.warning(
                "send_chat_message: message create failed after %d attachment upload(s) — "
                "orphaned object(s): %s", len(uploaded_urls), uploaded_urls,
            )
        if request_made and _send_outcome_unknown(exc):
            logger.warning("send_chat_message: the app's answer did not come back (%s%s) — the message may be saved (conversation %s)", type(exc).__name__, f" {exc.status}" if isinstance(exc, SprintableApiError) else "", args.conversation_id)
            exc.mcp_hint = _SEND_OUTCOME_UNKNOWN_REPLY_HINT if args.reply_thread_id else _SEND_OUTCOME_UNKNOWN_HINT  # type: ignore[attr-defined]  # (carried by err() — the except block's return stays the plain `return err(exc)` of story #3933's guard)
        return err(exc)


class ProgressItemPatchInput(BaseModel):
    """story 5245 (AC3) — ONE change to ONE line of a progress card you already sent. A plain model, NOT `SprintableInput`: that base carries the tool-level `project_id`, which would ride inside an entry the server refuses."""

    # the validator below wants at least one of the three change fields, NOT null; the schema a client builds its call from says the same (a key that is present and not null)
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "anyOf": [
                {"required": ["status"], "properties": {"status": {"type": "string"}}},
                {"required": ["percent"], "properties": {"percent": {"type": "integer"}}},
                {"required": ["detail"], "properties": {"detail": {"type": "string"}}},
            ]
        },
    )

    block: int = Field(ge=0, description="카드 안 블록 번호(0부터). 진행(progress) 블록이어야 한다.")
    item: int = Field(ge=0, description="그 진행 블록 안 항목 번호(0부터).")
    status: Literal["pending", "active", "done", "blocked"] | None = Field(default=None, description="항목 상태: pending(아직) · active(하는 중) · done(끝) · blocked(막힘).")
    percent: int | None = Field(default=None, ge=0, le=100, strict=True, description="진행률 0~100 정수.")
    detail: str | None = Field(default=None, max_length=160, description="항목 부연 한 줄(≤160). 빈 글을 주면 부연이 지워진다.")

    @model_validator(mode="after")
    def _says_something(self) -> "ProgressItemPatchInput":
        if self.status is None and self.percent is None and self.detail is None:
            raise ValueError("status · percent · detail 중 하나는 있어야 합니다.")
        return self


class UpdateChatMessageInput(SprintableInput):
    """story 5066 (K5c-2) — update a card of blocks you already sent, IN PLACE: the new blocks as `blocks` OR as a form + values (`preset` + `values`) OR (story 5245) a `patch` of one progress line — exactly one of the three."""

    conversation_id: str
    message_id: str = Field(description="보낸 카드(블록이 든 글)의 id — send_chat_message의 응답 id.")
    blocks: list[dict] | None = Field(
        default=None,
        description="새 블록 목록 — send_chat_message의 blocks와 같은 어휘 · 한도 · 규칙(못 보는 객체를 가리키는 ref는 422). 글 전체가 아니라 «통째로» 바뀐다.",
    )
    preset: str | None = Field(default=None, description="틀 이름(기본 틀 또는 조직 틀 org.<이름>) — `sprintable_list_chat_presets`의 틀. `values`와 같이 준다(blocks와는 둘 중 하나). 깨진 조직 틀이면 카드가 글로 바뀌고 응답에 preset_degraded.reason이 온다.")
    values: dict | None = Field(default=None, description="`preset`의 칸 값 — send_chat_message의 values와 같다.")
    patch: list[ProgressItemPatchInput] | None = Field(
        default=None,
        min_length=1,
        max_length=20,
        description="진행 카드의 «한 줄만» 고치기(카드를 다시 보내지 않는다): [{block, item, status? · percent? · detail?}] — block = 블록 번호 · item = 그 안 항목 번호(둘 다 0부터) · 최대 20개. blocks · preset과는 같이 못 준다. 카드의 나머지는 그대로이고, 번호가 없거나 진행 블록이 아니면 422. 사람이 답한 블록은 어차피 안 건드린다.",
    )

    @model_validator(mode="after")
    def _exactly_one_way(self) -> "UpdateChatMessageInput":
        if self.patch is not None:
            if self.blocks is not None or self.preset is not None or self.values is not None:  # (an empty list / empty name is still «also sent» — it would be dropped from the payload and the patch applied instead of refused)
                raise ValueError("patch는 blocks · preset · values와 같이 보낼 수 없습니다(셋 중 하나).")
            if not self.patch:
                raise ValueError("patch는 한 개 이상이어야 합니다.")
            return self
        if self.preset and self.blocks:
            raise ValueError("blocks와 preset은 같이 보낼 수 없습니다(둘 중 하나).")
        if not self.preset and not self.blocks:
            raise ValueError("blocks · preset(+values) · patch 중 하나는 있어야 합니다.")
        if self.values is not None and not self.preset:
            raise ValueError("values는 preset과 함께 줍니다.")
        return self


async def update_chat_message(args: UpdateChatMessageInput) -> list[TextContent]:
    """내가 보낸 블록 카드를 같은 자리에서 갱신(진행 보고 · PR처럼 이어지는 카드) — 새 글을 쌓지 않고, 깨움 · 알림도 다시 내지 않는다. 내가 보낸 글만 · 블록이 든 글만 · 지운 글은 안 된다.
    사람이 이미 답한 선택지 블록은 그 자리 · 그 모양 그대로 둬야 통과(아니면 409). 글을 비워 보낸 카드의 요약 글은 새 블록 따라 서버가 다시 채운다.
    진행 카드에서 한 줄만 움직이면 카드를 다시 보내지 말고 `patch`(블록 번호 · 항목 번호 + status · percent · detail)를 준다 — 나머지는 서버가 저장된 카드에서 읽는다."""
    try:
        payload: dict = {}
        if args.patch is not None:
            payload["patch"] = [one.model_dump(exclude_none=True) for one in args.patch]
        if args.blocks:
            payload["blocks"] = args.blocks
        if args.preset:
            payload["preset"] = args.preset
            if args.values is not None:
                payload["values"] = args.values
        result = await client.patch(f"/api/v2/conversations/{args.conversation_id}/messages/{args.message_id}", json=payload)
        if isinstance(result, dict) and result.get("blocks"):
            result["blocks_drawn"] = len(result["blocks"])  # how many blocks the room draws now
        return ok(result)
    except Exception as exc:
        return err(exc)


class ListChatPresetsInput(SprintableInput):
    """story 5066 (K5) · 5064 (K4) — no arguments: the product's forms, then the CALLER'S ORGANISATION's own (`org.<name>`, built by an org admin — another organisation's are never listed)."""


async def list_chat_presets(args: ListChatPresetsInput) -> list[TextContent]:
    """보낼 수 있는 틀(preset) 목록 — 기본 틀과 이 조직의 틀(이름이 org.로 시작) · 이름 · 제목 · 쓰임 · 칸(필수 여부 · 낱말 목록 · 목록 칸의 키). 조직 틀은 source가 org이고 깨진 틀은 broken: true + broken_reason이 붙는다. `sprintable_send_chat_message`의 `preset` + `values`로 보낸다."""
    try:
        raw = await client.get("/api/v2/chat-presets")
        return ok(raw)
    except Exception as exc:
        return err(exc)


async def list_conversations(args: ListConversationsInput) -> list[TextContent]:
    """내가 든 conversation 목록(프로젝트 없는 방 포함) — id·프로젝트·제목·참여자·마지막 메시지·미읽음 수. 알림이 안
    왔어도(채널 미도달·이벤트 conversation 부재 등) 스스로 «내 앞으로 뭐가 왔는지» 점검하는
    백스톱(story #3331) — id를 몰라도 되는 유일한 대화 발견 경로. `create_conversation`은
    조회가 아니라 매번 새 방을 만드는 도구이니(dedup 없음) 기존 방이 있는지 먼저 이걸로
    확인할 것."""
    try:
        params: dict = {}
        if args.only_without_project:
            if args.project_id:
                raise ValueError("only_without_project와 project_id는 같이 쓸 수 없습니다.")
            params["project_id"] = "none"
        elif args.project_id:
            params["project_id"] = args.project_id
        if args.include_agent_conversations:
            # an admin's view of the agents' rooms of ONE project (or, with `only_without_project`, of the ones that have no project): it needs the explicit
            # project, else the key's default — and `none` is kept, never replaced by a default
            if "project_id" not in params:
                params["project_id"] = client.require_project_id()
            params["include_agent_conversations"] = "true"
        if args.limit is not None:
            params["limit"] = str(args.limit)
        if args.offset is not None:
            params["offset"] = str(args.offset)
        return ok(await client.get_full("/api/v2/conversations", params=params))
    except Exception as exc:
        return err(exc)


async def create_conversation(args: CreateConversationInput) -> list[TextContent]:
    """새 conversation thread **생성**(조회 아님 — dedup 없이 매 호출 신규 방을 만든다, story
    #3331). 이 방이 이미 있는지 확인하고 싶으면 먼저 `list_conversations`를 쓸 것 — 이 도구를
    조회 우회로 쓰면 빈 방만 하나 더 생긴다. `project_id`는 선택(story #4846): 주면 그 프로젝트의 방, 안 주면 키의 기본 프로젝트가 하나면 그것,
    없으면 프로젝트 없는 방 — 프로젝트가 여럿이어도 오류 없다."""
    try:
        # story #4846 (AC5): `project_id` is optional — the one given, else the key's default project when it has exactly one, else the room has NO
        # project (never an «ambiguous» error: a room belongs to the organization, its project is a label).
        body: dict = {"type": "group", "participant_ids": args.participant_ids}
        project_id = args.project_id or client.project_id
        if project_id:
            body["project_id"] = project_id
        if args.title:
            body["title"] = args.title
        conv = await client.post("/api/v2/conversations", json=body)
        conv_id = conv.get("id") if isinstance(conv, dict) else None
        return ok({"conversation_id": conv_id, **(conv if isinstance(conv, dict) else {})})
    except Exception as exc:
        return err(exc)


async def list_chat_messages(args: ListChatMessagesInput) -> list[TextContent]:
    """conversation thread 메시지 목록 조회.

    각 메시지의 thread_id는 «회신 스레드» ID입니다(대화 ID가 아닙니다 — 대화 ID는
    conversation_id입니다). 회신이 아닌 메시지는 보통 null입니다.
    """
    params: dict = {}
    if args.limit is not None:
        params["limit"] = str(args.limit)
    if args.before:
        params["before"] = args.before
    try:
        return ok(await client.get(f"/api/v2/conversations/{args.conversation_id}/messages", params=params))
    except Exception as exc:
        return err(exc)


async def get_chat_message(args: GetChatMessageInput) -> list[TextContent]:
    """메시지 단건 원문 조회 — 웹훅 payload가 잘렸을 때 message_id로 즉시 원문 픽업.

    응답의 thread_id는 «회신 스레드» ID입니다(대화 ID가 아닙니다 — 대화 ID는
    conversation_id입니다). 회신이 아닌 메시지는 보통 null입니다.
    """
    try:
        return ok(await client.get(f"/api/v2/conversations/{args.conversation_id}/messages/{args.message_id}"))
    except Exception as exc:
        return err(exc)
