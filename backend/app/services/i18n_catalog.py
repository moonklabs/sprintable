"""story #3786(3779 3층 ①, 페드루 PO 判 2026-09-10 10:00Z) — BE 사용자 문장 공용 카탈로그.

story #3778의 `retro_export_i18n.py`(회고 내보내기 전용 미니 카탈로그)와 같은 형(dict 카탈로그 +
`resolve_locale`)을 **범용 모듈로 승격**한 것 — 새 기전 발명 금지, 이 위에 얹는다. 로케일
해석 자체는 재구현하지 않는다: E-I18N Phase C(story 11f1087c) `resolve_locale`/
`resolve_locale_from_request`(`app/services/agent_onboarding_config.py`)를 그대로 재사용한다.

## 사용 패턴 — Header DI는 라우트 경계에서만(까심 QA CI FAILURE 2026-07-08 원칙, `agents.py`
`get_agent_connection_artifact`/`_connection_artifact` 선례 그대로)
`Header()` DI 마커는 FastAPI ASGI 파이프라인을 통해서만 plain str/None으로 풀린다 — realdb/유닛
테스트처럼 라우터 함수를 **직접 호출**하면 `Header` 객체가 그대로 남아 크래시한다(HTTP 경로만
타는 QA로는 안 잡히는 클래스, 이 레포에서 이미 한 번 실사고). 그래서:
  - `@router.xxx` 데코레이터가 붙은 라우트 함수만 `locale: str | None = None` +
    `accept_language: str | None = Header(None, alias="Accept-Language")`를 받고,
    `resolve_locale_from_request(locale, accept_language)`로 즉시 풀어 plain str로 만든다.
  - 그 plain str만 서비스/헬퍼 함수로 내려보낸다(`Header()` 마커가 라우트 경계를 못 넘는다).

## 가드 2종(카드 明示)
  - 가드 1: ko/en 키 집합이 어긋나면(한쪽만 채워진 키) 테스트 RED — `test_3786_i18n_catalog.py`
    참조. 죽은 키(story #3765류) 재발 예방.
  - 가드 2: 카탈로그에 없는 키로 `t()`를 부르면 조용한 폴백 없이 즉시 예외 — 오타 키가
    "그냥 en으로 보인다"처럼 조용히 넘어가는 것을 막는다.
"""
from __future__ import annotations

from app.services.agent_onboarding_config import SUPPORTED_LOCALES, resolve_locale

__all__ = ["LEGACY_SYSTEM_TEXTS", "MessageCatalog", "TIMEZONE_DISPLAY_NAMES", "UnknownMessageKeyError", "t"]


class UnknownMessageKeyError(KeyError):
    """카탈로그에 없는 key로 t()를 호출했다 — 가드 2. 조용한 폴백 대신 즉시 예외."""


# story #3815(배포 83 픽셀 결함, 페드루 PO 지적 2026-09-12 23:50Z) — 채널 어댑터
# `quota_reset_timezone`(youtube/youtube_sandbox 선언값)의 IANA 이름 → 로케일별
# 사람이 읽는 표기. `youtube_quota.py`가 아니라 이 파일에 두는 이유: 이 스캐너
# (verify_no_new_korean_user_strings.py)가 이 파일 하나만 EXEMPT_FILES로 등록돼
# 있다(story #3786 페드루 PO 明示 2026-09-10) — 사용자 문장 리터럴은 전부 여기
# 한 곳에 모여야 그 예외가 성립한다. `channel_posts.youtube_usage_exceeded`가
# `{tz_display}` 자리에 이 값을 그대로 받는다(reset_at 계산과 같은 선언값에서
# 파생 — 두 곳이 각자 짓지 않는다). 선언되지 않은 IANA 이름이 오면 즉시
# KeyError(fail-closed — 지어낸 표기를 내느니 죽는 편이 낫다, insight_metrics류
# "지어내지 않는다" 원칙과 동형).
TIMEZONE_DISPLAY_NAMES: dict[str, dict[str, str]] = {
    "America/Los_Angeles": {"ko": "태평양 시간", "en": "Pacific Time"},
}


# story #4888 — a system text this catalog CHANGED: the OLD text a database row may still carry, by catalog key. Migration 0473 corrects the rows that exist; the repository
# that owns the rows corrects (exact match, never a pattern) what the old release seeded after the migration ran. Kept here — the one file the scanner exempts — so the old
# and the new wording of a system text are read from one place and no other file holds a user sentence for them.
LEGACY_SYSTEM_TEXTS: dict[str, str] = {
    "workflow_trigger.kickoff.description": "스프린트 또는 에픽 킥오프",
}


# key → {locale: template}. `.format(**params)`로 렌더 — 지금 슬라이스 1의 모든 문자열은
# 파라미터가 없는 plain literal이라 params 없이도 그대로 반환된다(향후 슬라이스가 f-string
# 동적 값이 섞인 문장을 옮길 때 이 메커니즘을 그대로 재사용).
## en 문장 = 유나 定(2026-09-10, 카드 코멘트 착지) — 이 레포 404/409/422 detail 관례
## (`<Noun> not found`·`<Noun> already exists`·거절 문장형) 실측 대조 근거로 확定됨.
_CATALOG: dict[str, dict[str, str]] = {
    # story #4888 — the system workflow trigger «kickoff»: its description (seeded into `workflow_trigger_types`; «goal», not «epic» — the one name a person sees)
    "workflow_trigger.kickoff.description": {"ko": "스프린트 또는 목표 킥오프", "en": "Sprint or goal kickoff"},
    # story #4533 — an agent's permission request notice (명세 모음 B-2 «폰 알림»: the agent and the tool only — no command,
    # no path; a lock screen and a notice history keep them)
    "agent_permission.notice_title": {"ko": "권한 대기 · {agent}", "en": "Waiting for permission · {agent}"},
    "agent_permission.notice_title_bare": {"ko": "권한 대기", "en": "Waiting for permission"},
    # story #4631 (Yuna «4631» §5 · §5-1) — a conversation whose agent messages are paused (the flood block): what the refused agent
    # reads (423 · true to how this org's block is released), and the notice to org owners/admins (where to resume it)
    "conversation.agents_paused_message": {
        "ko": "이 대화의 에이전트 메시지가 멈춰 있어요(에이전트끼리 짧은 사이에 메시지가 너무 많이 오감)",
        "en": "Agent messages in this conversation are paused (agents sent each other too many messages in a short time)",
    },
    "conversation.agents_paused_hint_manual": {
        "ko": "조직 관리자가 풀 때까지 이 대화에 보내지 마세요 — 다시 보내도 막혀요",
        "en": "Don't send to this conversation until an organization admin resumes it — sending again is blocked too",
    },
    "conversation.agents_paused_hint_auto": {
        "ko": "대화가 {n}분쯤 조용하면 다시 보낼 수 있어요 — 그 전에 보내면 또 막혀요",
        "en": "You can send again once the conversation has been quiet for about {n} minutes — sending before then is blocked too",
    },
    # n = 1 (an org whose window is 30 s or less): the catalog has no plural forms, so the singular is its own key (Yuna «4631» 63행)
    "conversation.agents_paused_hint_auto_one": {
        "ko": "대화가 {n}분쯤 조용하면 다시 보낼 수 있어요 — 그 전에 보내면 또 막혀요",
        "en": "You can send again once the conversation has been quiet for about {n} minute — sending before then is blocked too",
    },
    "conversation.agents_paused_notice_title": {"ko": "에이전트 메시지를 멈췄어요 · {conversation}", "en": "Agent messages paused · {conversation}"},
    "conversation.agents_paused_notice_title_bare": {"ko": "에이전트 메시지를 멈췄어요", "en": "Agent messages paused"},
    "conversation.agents_paused_notice_body": {
        "ko": "에이전트끼리 짧은 사이에 메시지를 너무 많이 주고받았어요. 대화를 열어 [멈춤 풀기]로 풀 수 있어요.",
        "en": "Agents sent each other too many messages in a short time. Open the conversation to resume them with [Resume agent messages].",
    },
    # story #4534 — a phone's [지금 지시] line in the conversation and its turn-end notice (명세 B-3: no instruction text,
    # command or path in the notice; «마쳤어요» is not used — the turn ended, not the work)
    "desktop_command.prompt_line": {"ko": "지시 · 지금 턴에 보냄", "en": "Instruction · sent into the current turn"},
    # story #4534 (Yuna 03:49Z): pasted while a tool was open — it goes in after that step, so «sent into the current turn» would be false
    "desktop_setup.agent_created_line": {"ko": "에이전트를 만들었어요 · 이름 {name} · 도구 {tool} · 폴더 {folder}", "en": "Agent created · name {name} · tool {tool} · folder {folder}"},
    "desktop_setup.agent_created_line_no_folder": {"ko": "에이전트를 만들었어요 · 이름 {name} · 도구 {tool}", "en": "Agent created · name {name} · tool {tool}"},
    "desktop_command.prompt_line_after_step": {"ko": "지시 · 하던 단계 뒤에 넣음", "en": "Instruction · queued after the step in progress"},
    # story 4976 (PO 11-18): a SEALED instruction — the server holds no word of it, so its line in the conversation is these fixed words (the phone opens the sealed record; story 4977 replaces this line with it)
    "desktop_command.prompt_line_sealed": {"ko": "지시 · 지금 턴에 보냄 · 잠긴 글(앱에서 열기)", "en": "Instruction · sent into the current turn · sealed (open in the app)"},
    "desktop_command.prompt_line_sealed_after_step": {"ko": "지시 · 하던 단계 뒤에 넣음 · 잠긴 글(앱에서 열기)", "en": "Instruction · queued after the step in progress · sealed (open in the app)"},
    "desktop_command.turn_end_title": {"ko": "{agent} · 다음 일 기다림", "en": "{agent} · Waiting for work"},
    "desktop_command.turn_end_title_bare": {"ko": "다음 일 기다림", "en": "Waiting for work"},
    "desktop_command.turn_end_body": {
        "ko": "하던 일을 멈추고 다음 일을 기다려요 — 눌러서 대화를 확인해 주세요",
        "en": "It stopped and is waiting for the next task — tap to check the conversation",
    },
    # story #4534 (Yuna 04:05Z): the turn ended in the board's own word — the title is that state's chip word (one table), the body
    # what is true there (an error · a usage limit are not «waiting for work»); no instruction text, command or path (B-3)
    "desktop_command.turn_end_title.waiting_input": {"ko": "{agent} · 입력 대기", "en": "{agent} · Waiting for input"},
    "desktop_command.turn_end_title.usage_limit": {"ko": "{agent} · 사용 한도", "en": "{agent} · Usage limit"},
    "desktop_command.turn_end_title.paused_limit": {"ko": "{agent} · 한도로 쉬는 중", "en": "{agent} · Paused at usage limit"},
    # story #4685 (Yuna `limit-notice-1014.md` — the words as written): an agent on the person's computer stood at the usage limit, and
    # the one notice that it is working again. One agent: the title is the existing paused_limit one above (same words for the same
    # state). Several told together: «{agent} and {others} more». No account · model · number of tries in the words.
    "desktop_limit_notice.stood.title_many": {"ko": "{agent} 외 {others}개 · 한도로 쉬는 중", "en": "{agent} and {others} more · Paused at usage limit"},
    "desktop_limit_notice.stood.body_known": {
        "ko": "사용 한도에 걸려 멈췄어요 — {time}에 풀려요. 다시 일하기 시작하면 또 알려요.",
        "en": "Hit the usage limit and stopped — it resets at {time}. You'll get another notice when work starts again.",
    },
    "desktop_limit_notice.stood.body_unknown": {
        "ko": "사용 한도에 걸려 멈췄어요 — 풀리는 시각은 아직 몰라요. 다시 일하기 시작하면 또 알려요.",
        "en": "Hit the usage limit and stopped — the reset time isn't known yet. You'll get another notice when work starts again.",
    },
    # story 4863: an agent on the person's computer was ended from outside and nothing started it again — the one notice (provisional words: Yuna's lens is asked for in the PR).
    # No token · key · account · path in them.
    "desktop_restart_notice.title": {"ko": "{agent} · 꺼진 뒤 다시 서지 못함", "en": "{agent} · Stopped and did not start again"},
    "desktop_restart_notice.title_many": {"ko": "{agent} 외 {others}개 · 꺼진 뒤 다시 서지 못함", "en": "{agent} and {others} more · Stopped and did not start again"},
    "desktop_restart_notice.body": {
        "ko": "밖에서 꺼진 뒤 다시 띄우지 못했어요. 이 컴퓨터의 Sprintable 앱을 열어 확인해 주세요.",
        "en": "It was ended from outside and could not be started again. Open the Sprintable app on that computer to check.",
    },
    # story #4686 (Yuna `run-info-1014.md` (5)): where the limit hit — the account first (a usage limit hits the ACCOUNT), then the model.
    # Appended to the «stood» body only (never to «lifted»); no line at all when nothing is known.
    "desktop_limit_notice.where": {"ko": "한도가 걸린 곳: {where}.", "en": "Limit reached on: {where}."},
    "desktop_limit_notice.where_account_model": {"ko": "{account} · {model}", "en": "{account} · {model}"},
    "desktop_limit_notice.where_more_accounts": {"ko": "{account} 외 계정 {k}개", "en": "{account} and {k} more accounts"},
    # the {time} of the body: the person's clock — «오후 3:20» / «3:20 PM»; another day adds the date — «10월 15일 오전 9:00» / «Oct 15, 9:00 AM»
    "desktop_limit_notice.time.am": {"ko": "오전", "en": "AM"},
    "desktop_limit_notice.time.pm": {"ko": "오후", "en": "PM"},
    "desktop_limit_notice.time.clock": {"ko": "{ampm} {hour}:{minute}", "en": "{hour}:{minute} {ampm}"},
    "desktop_limit_notice.time.dated": {"ko": "{month}월 {day}일 {clock}", "en": "{month} {day}, {clock}"},
    "desktop_limit_notice.lifted.title_one": {"ko": "{agent} · 작업 중", "en": "{agent} · Working"},
    "desktop_limit_notice.lifted.title_many": {"ko": "{agent} 외 {others}개 · 작업 중", "en": "{agent} and {others} more · Working"},
    "desktop_limit_notice.lifted.body_one": {"ko": "사용 한도가 풀려 다시 일하기 시작했어요.", "en": "The usage limit reset and it's working again."},
    "desktop_limit_notice.lifted.body_many": {"ko": "사용 한도가 풀려 다시 일하기 시작했어요.", "en": "The usage limit reset and they're working again."},
    "desktop_command.turn_end_title.error": {"ko": "{agent} · 오류", "en": "{agent} · Error"},
    "desktop_command.turn_end_title_bare.waiting_input": {"ko": "입력 대기", "en": "Waiting for input"},
    "desktop_command.turn_end_title_bare.usage_limit": {"ko": "사용 한도", "en": "Usage limit"},
    "desktop_command.turn_end_title_bare.paused_limit": {"ko": "한도로 쉬는 중", "en": "Paused at usage limit"},
    "desktop_command.turn_end_title_bare.error": {"ko": "오류", "en": "Error"},
    # story 4714 AC2 — the mail the phone app's no-Mac screen asks for («Mac에서 열 링크를 메일로 받기»): the words are Yuna's sheet
    # `4714-ac2-mac-link-mail-copy-1018.md` §2, character for character. The link carries no token or code (a plain `{app_url}/desktop`),
    # and two lines promise exactly that — `expiry_note` and `security_note` change with it if a token is ever added.
    "mac_link_mail.subject": {"ko": "Mac에서 Sprintable을 시작할 링크예요", "en": "Your link to start Sprintable on your Mac"},
    "mac_link_mail.intro_1": {"ko": "폰에서 요청하신 Mac용 Sprintable 링크예요.", "en": "Here is the link to Sprintable for Mac that you asked for on your phone."},
    "mac_link_mail.intro_2": {
        "ko": "Mac에서 이 메일을 열고 아래 버튼을 눌러 주세요. 로그인한 뒤 앱을 받고 첫 에이전트를 시작할 수 있어요.",
        "en": "Open this email on your Mac and click the button below. After you sign in, you can get the app and start your first agent.",
    },
    "mac_link_mail.cta_label": {"ko": "Mac 앱 다운로드", "en": "Get the Mac app"},
    "mac_link_mail.expiry_note": {
        "ko": "이 링크는 계속 쓸 수 있어요. 열어도 로그인해야 계정에 들어가요.",
        "en": "This link doesn't expire. You still have to sign in to get into your account.",
    },
    "mac_link_mail.security_note": {
        "ko": "본인이 요청하지 않으셨다면 이 메일을 무시하셔도 돼요 — 링크에는 계정 정보가 들어 있지 않아요.",
        "en": "If you didn't ask for this, you can safely ignore this email — the link holds no account information.",
    },
    "mac_link_mail.fallback_label": {
        "ko": "버튼이 열리지 않으면 아래 주소를 브라우저에 붙여넣어 주세요:",
        "en": "If the button doesn't work, paste this address into your browser:",
    },
    "desktop_command.turn_end_body.waiting_input": {
        "ko": "그 컴퓨터의 터미널에서 답을 기다리고 있어요 — 눌러서 대화를 확인해 주세요",
        "en": "It's waiting for an answer in that computer's terminal — tap to check the conversation",
    },
    "desktop_command.turn_end_body.usage_limit": {
        "ko": "사용 한도에 걸렸어요 — 눌러서 어떻게 이어 갈지 확인해 주세요", "en": "Hit its usage limit — tap to see how it can go on",
    },
    "desktop_command.turn_end_body.paused_limit": {
        "ko": "사용 한도에 걸려 멈췄어요 — 한도가 풀리면 스스로 이어서 해요", "en": "Hit its usage limit — it continues by itself when the limit resets",
    },
    "desktop_command.turn_end_body.error_limit": {
        "ko": "사용 한도에 걸려 멈췄어요 — 눌러서 확인해 주세요", "en": "Hit its usage limit and stopped — tap to check",
    },
    "desktop_command.turn_end_body.error": {
        "ko": "에이전트가 오류로 멈췄어요 — 까닭은 그 컴퓨터의 데스크톱 앱에서 볼 수 있어요",
        "en": "The agent stopped with an error — the reason is in the desktop app on that computer",
    },
    # story 4972 (선생님 결정): the words of a notice sit on a lock screen and in a notice history — the agent and «an approval is waiting» only; the tool is inside the card
    "agent_permission.notice_body": {
        "ko": "승인 요청이 왔어요",
        "en": "An approval is waiting",
    },
    # story #3786 슬라이스 1 — dependencies.py(8건, 고유 키 5개: "의존성을 찾을 수 없음"이
    # 4개 호출부에서 재사용됨).
    "dependencies.item_not_found": {
        "ko": "의존성 대상 아이템을 찾을 수 없음",
        # 새로 짓지 않고 이 레포에 이미 4회 있는 문자열을 재사용(유나 定) — 이 게이트가
        # create/list/update/delete/graph 공유 자리라 목적어를 좁히지 않는 편이 정확하다.
        "en": "Item not found",
    },
    "dependencies.self_reference_not_allowed": {
        "ko": "자기참조 의존성은 허용되지 않음",
        # 집안 `Cannot link a story to itself`와 같은 결(422 거절 문장형, 유나 定).
        "en": "An item cannot depend on itself",
    },
    "dependencies.already_exists": {
        "ko": "이미 존재하는 의존성",
        "en": "Dependency already exists",
    },
    "dependencies.cycle_not_allowed": {
        "ko": "사이클이 발생하는 의존성은 허용되지 않음",
        "en": "This dependency would create a cycle",
    },
    "dependencies.not_found": {
        "ko": "의존성을 찾을 수 없음",
        "en": "Dependency not found",
    },
    # story #3793(3779 3층 ②) — gates.py http_detail 20건. en = 유나 定(2026-09-10, 카드
    # 코멘트 착지) — 이 레포 라우터 en detail 768건 실측 관례(마침표 0%·문장 첫 글자
    # 대문자·"X — Y" em-dash 안내형·집안 어순 "admin/owner") 근거로 확定됨. 마지막 두 건
    # (toss_unsupported_gate_type/toss_requester_or_designated_only)은 「토스」를 그대로
    # 옮기지 않는다 — 화면 어디에도 그 낱말이 없고(`chats.approvalRequestTossTrigger` 등의
    # 표시 문구는 ko/en 둘 다 「다른 방에 보내기/Send to another room」) 유나가 그 은유
    # 누출을 지적했다(ko 원문 두 건의 「토스」 자체는 이 카드 범위 밖 — 별건으로 남김).
    "gates.create_doc_gate_not_allowed": {
        "ko": "doc 결재 게이트는 doc 상신 경로로만 생성돼요 (직접 생성 불가).",
        "en": "Doc approval gates are created only through the doc submission flow — direct creation is not allowed",
    },
    # story #4190(유나 확정 · PO 11:53Z) — 레시피 발행 승인 화면을 연 뒤 초안이 새 버전으로 바뀌었을 때(409 gate_draft_changed).
    "gates.draft_changed": {
        "ko": "그 사이 초안이 새 버전으로 바뀌어 승인되지 않았어요. 최신 초안을 확인한 뒤 다시 승인해 주세요.",
        "en": "The draft was updated in the meantime, so it wasn't approved. Review the latest draft, then approve again.",
    },
    "gates.approve_human_only": {
        "ko": "게이트 승인/거부는 휴먼 멤버만 가능해요 (에이전트 승인 불가).",
        "en": "Only human members can approve or reject a gate — agents cannot approve",
    },
    "gates.approve_self_not_allowed": {
        "ko": "본인이 상신한 doc 결재는 본인이 승인/거부할 수 없어요 (self-approval 금지·상신자 미검증 차단).",
        "en": "You cannot approve or reject a doc approval you submitted — self-approval is not allowed",
    },
    # story #4083 — recipe_gate_default_approver_member_id도 merge_gate_default_approver_
    # member_id(hitl_config.py, story #3319)와 같은 불변식(사람 owner/admin, 에이전트 불가)이라
    # 검증 자체는 같은 형으로 짓는다(발명 0). 다만 그 문구는 #3319 당시 grandfather돼
    # baseline에 남아 있고, 이 필드는 새로 만드는 거라 korean_user_strings_baseline.txt에 얹지
    # 않고(#4092 PO 정정 재적용) 이 카탈로그로 바로 옮긴다.
    #
    # ⚠️정정(페드루 PO 리뷰, 2026-09-21, PR #4477) — 최초 문구가 필드명(snake_case)·영문
    # 내부 속성어("human owner/admin"·"requires_human")를 그대로 담아 API 소비자 전용
    # 표현이었다. 이 카탈로그는 «사용자 문장 자리»(파일 docstring)이므로 화면에 그대로
    # 떠도 되는 사람 문장으로 다시 짓는다 — API detail이 곧 화면 문구가 되는 이 레포 관례
    # (story e0c1b24c, HTTPException.detail raw passthrough)상 카탈로그 쪽이 뿌리.
    "gates.recipe_default_approver_invalid_member": {
        "ko": "레시피 게이트 기본 승인자는 이 조직의 소유자 또는 관리자(사람)만 지정할 수 있어요.",
        "en": "The recipe gate default approver must be a human owner or admin of this organization.",
    },
    "gates.approve_no_doc_access": {
        "ko": "doc 결재 권한이 없어요 (대상 프로젝트 접근 필요).",
        "en": "No permission to act on this doc approval — access to the target project is required",
    },
    "gates.approve_no_project_admin_access": {
        "ko": "이 게이트를 승인/거부할 권한이 없어요 (해당 프로젝트의 소유자/관리자여야 해요). 프로젝트 관리자에게 권한을 요청하세요.",
        "en": "No permission to approve or reject this gate — project owner/admin required; ask a project admin for access",
    },
    "gates.transition_high_risk_note_required": {
        "ko": "고위험(risk_grade=high) 게이트 승인은 사유(note) 입력이 필수예요.",
        "en": "Approving a high-risk gate (risk_grade=high) requires a note",
    },
    "gates.transition_high_risk_evidence_required": {
        "ko": "고위험(risk_grade=high) 게이트 승인은 근거 열람 확인(evidence_viewed=true)이 필수예요.",
        "en": "Approving a high-risk gate (risk_grade=high) requires confirming you reviewed the evidence (evidence_viewed=true)",
    },
    "gates.reevaluate_merge_only": {
        "ko": "병합 게이트만 재평가를 지원해요.",
        "en": "Only merge gates support re-evaluation",
    },
    "gates.reevaluate_no_pr_info": {
        "ko": "게이트에 연결된 PR 정보가 없어 재평가할 수 없어요.",
        "en": "Cannot re-evaluate — this gate has no linked PR",
    },
    "gates.reevaluate_no_github_app": {
        "ko": "GitHub App 설치가 없어 재평가할 수 없어요.",
        "en": "Cannot re-evaluate — no GitHub App installation",
    },
    "gates.reevaluate_token_fetch_failed": {
        "ko": "GitHub 인증 토큰 발급 실패 — 잠시 후 다시 시도해 주세요.",
        "en": "GitHub auth token request failed — please try again shortly",
    },
    "gates.reevaluate_pr_fetch_failed": {
        "ko": "GitHub PR 정보 조회 실패 — 잠시 후 다시 시도해 주세요.",
        "en": "GitHub PR lookup failed — please try again shortly",
    },
    "gates.reevaluate_head_sha_unavailable": {
        "ko": "GitHub PR head SHA를 확인할 수 없어요.",
        "en": "Couldn't determine the GitHub PR head SHA",
    },
    "gates.void_owner_admin_only": {
        "ko": "게이트 무효화는 조직 소유자/관리자만 가능해요.",
        "en": "Voiding a gate requires org admin/owner",
    },
    "gates.require_admin_generic": {
        "ko": "이 액션은 조직 소유자/관리자만 가능해요.",
        "en": "This action requires org admin/owner",
    },
    "gates.approval_not_found": {
        "ko": "결재 항목을 찾을 수 없어요.",
        "en": "Approval item not found",
    },
    "gates.approval_self_or_foreign": {
        "ko": "본인에게 배정된 결재 항목만 처리할 수 있어요.",
        "en": "You can only act on an approval item assigned to you",
    },
    "gates.delegate_designated_only": {
        "ko": "지정 결재자 본인만 위임할 수 있어요.",
        "en": "Only the designated approver can delegate",
    },
    "gates.delegate_self_not_allowed": {
        "ko": "본인에게 위임할 수 없어요.",
        "en": "You cannot delegate to yourself",
    },
    "gates.toss_unsupported_gate_type": {
        # 페드루 PO 전달 유나 定(2026-09-10 13:08Z) — ko도 「토스」 은유를 걷어 화면 낱말
        # 「다른 방에도 보내기」로 정렬(별건 승인, 이 카드에 동봉). 「게이트 유형」도 화면
        # 낱말 「결재」로.
        "ko": "이 결재는 다른 방에 보낼 수 없어요.",
        # 유나 정정(2026-09-10 13:50Z, 페드루 전달) — 시트 en이 "this approval"이라
        # ko와 같은 화면·같은 낱말("gate type"이 아니라 "approval")로 맞춘다.
        "en": "This approval can't be sent to another room",
    },
    "gates.toss_requester_or_designated_only": {
        "ko": "상신자 또는 지정 결재자 본인만 다른 방에 보낼 수 있어요.",
        "en": "Only the submitter or the designated approver can send this approval to another room",
    },
    # story #3793 후속(페드루 전달 유나 定, 2026-09-10 13:57Z) — 원래 http_detail 20건
    # 밖(이미 code 붙어 있어 스캐너가 안 잡음, 카드 코멘트 표 주석 참고)이었으나, toss
    # 어휘 정렬 김에 이 둘도 같은 PR에서 카탈로그로 이관.
    "gates.toss_no_designated_approver": {
        "ko": "지정 결재자가 없는 결재는 다른 방에 보낼 수 없어요.",
        "en": "An approval with no designated approver can't be sent to another room.",
    },
    # 페드루 判(2026-09-10 13:57Z, "선택·미르코 판단") — 같은 toss 자리·같은 어휘 정렬
    # 이유라 같이 이관. FE는 code로 갈아끼우지만 API 직접 소비자(에이전트 등)에겐
    # message 원문이 그대로 노출된다.
    "gates.toss_gate_already_resolved": {
        "ko": "이미 처리된 결재는 다른 방에 보낼 수 없어요.",
        "en": "An approval that's already been decided can't be sent to another room.",
    },
    "gates.require_owner_generic": {
        "ko": "이 액션은 조직 소유자만 가능해요.",
        "en": "This action requires org owner",
    },
    # story #3796(페드루 PO 確定 2026-09-10 — 2차 CHANGES 2026-09-11, 3779 가드 발견) —
    # 애초에 미존재·타 org 소유 둘 다 이 문구로 404(존재 자체 비노출, 응답 완전 동일
    # — insight_snapshots.py 라우터 docstring 참조).
    "insight_snapshots.publication_not_found_in_org": {
        "ko": "이 조직에 없는 발행물이에요",
        "en": "Publication not found in this organization",
    },
    # story #3806(Phase3·3-2 PR1, 페드루 PO 確定 2026-09-11) — Meta Ads 광고 계정
    # 연결. channel_connections.py는 이 스토리 前엔 i18n_catalog을 안 쓰던 파일(기존
    # 문구는 story #3779 baseline에 grandfather) — 새로 추가하는 4개만 카탈로그로
    # (freeze 가드가 신규 0건을 요구, 파일 전체 이관은 이 PR 범위 밖).
    "channel_connections.meta_ads_no_accounts_available": {
        "ko": "연결할 수 있는 광고 계정이 없어요 — 이 계정이 접근 가능한 Meta 광고 계정이 없거나, "
              "광고 계정 권한을 허용하지 않았어요.",
        "en": "No ad accounts available to connect — this account has no accessible Meta ad accounts, "
              "or ad account permissions were not granted.",
    },
    "channel_connections.pending_selection_forbidden_ads": {
        "ko": "이 선택 대기 상태를 시작한 사람만 광고 계정을 고를 수 있어요.",
        "en": "Only the person who started this pending selection can choose an ad account.",
    },
    "channel_connections.pending_selection_invalid_account": {
        "ko": "선택한 광고 계정이 이 선택 대기 상태의 후보 목록에 없어요.",
        "en": "The selected ad account is not in this pending selection's candidate list.",
    },
    "ads_sandbox.review_rejected": {
        "ko": "이 앱 자격의 ads_management 권한 심사가 거부됐어요 — Meta 앱 검수를 다시 신청해 주세요.",
        "en": "This app credential's ads_management permission review was rejected — please reapply for Meta App Review.",
    },
    # story #3369(BE, 페드루 PO 確定 2026-09-11) — events.py::_render_gate_verdict_
    # message의 external_publish 승인 「다음 행동」 2갈래(site_post 발행 명령 자동 생성
    # vs 휴먼 화면 발행). BE 한글 사용자 문장 가드 baseline에서 이 2줄을 걷고 카탈로그로
    # 이관(#3796/#3614와 같은 형).
    "events.gate_verdict_next_action_publish_command_created": {
        "ko": "다음 행동: 없음 — 승인으로 발행 명령이 만들어졌고 다음 워커 tick(최대 1분)에 발행돼요. 결과는 원문 상세 «발행 결과» 줄에서 확인해요.",
        "en": "Next action: none — approval created the publish command, and it will publish on the next worker tick (within 1 minute). Check the result in the \"Publish result\" line on the source detail page.",
    },
    "events.gate_verdict_next_action_publish_human_only": {
        "ko": "다음 행동: 할 일 없음 — 발행은 휴먼이 화면에서 해요.",
        "en": "Next action: nothing to do — a human publishes this from the screen.",
    },
    # story #4076(BE, 페드루 PO 確定 2026-09-21) — events.py 레시피 stage 자기설명 렌더러
    # (사이클)·판정 렌더러(_render_gate_verdict_message) 공용. stage_metadata[stage].gate
    # 선언이 어느 발행에 묶이는지에 따라 두 문장으로 갈린다(recipe_gate_hooks.py::
    # maybe_create_stage_gate — routing 직후·메시지 발송 전에 "지금 발행되는 그 stage"의
    # 게이트를 만든다, events.py:1845-1854).
    # story #4251(PO 판정) — 원시 발행이 레시피 stage 순서 · 권한을 어겨 거부될 때의 본문. 사람과 에이전트가 같은 문장을 읽고
    # 스스로 멈추게 «무엇이 막혔나(첫 줄) + 지금 stage와 담당(둘째 줄)»을 싣는다(events.py `_stage_publish_rejection_detail`).
    # 문안 = 유나 11:08Z — 자리표시자 뒤에 조사를 두지 않는다(값마다 받침이 달라 «이고/고» · «예요/이에요»가 틀린다).
    # story 5080 — 조직이 만든 이벤트 정의 지우기(DELETE /definitions/{id}) · 없거나 꺼진 정의를 부른 발행의 404. 문안 = «처음 보는 사람 말» · 자리표시자 뒤에 조사를 두지 않는다(수 + 단위 «곳 · 개 · 장»만).
    "events.definition_unavailable": {
        "ko": "이 이벤트({event})는 없거나 꺼져 있어요",
        "en": "This event ({event}) does not exist or is turned off",
    },
    "events.definition_not_found": {
        "ko": "이 이벤트를 찾지 못했어요",
        "en": "That event was not found",
    },
    "events.definition_delete_default": {
        "ko": "기본 이벤트는 지울 수 없어요",
        "en": "A default event can't be deleted",
    },
    # story 5081 — a refusal of an event publish, in words (the card's button · the events screen show `user_message` as it is)
    "events.payload_refused": {
        "ko": "이 이벤트가 받는 값과 맞지 않아요",
        "en": "These values don't match what this event accepts",
    },
    "events.payload_unknown_field": {
        "ko": "{field} 칸은 이 이벤트가 받지 않아요",
        "en": "This event doesn't accept the '{field}' field",
    },
    "events.payload_missing_field": {
        "ko": "{field} 칸이 비어 있어요",
        "en": "The '{field}' field is empty",
    },
    "events.payload_mismatch_field": {
        "ko": "{field} 칸의 값이 이 이벤트가 받는 꼴과 맞지 않아요",
        "en": "The value of '{field}' doesn't match what this event accepts",
    },
    "events.payload_more": {
        "ko": "(외 {more}곳)",
        "en": "(and {more} more)",
    },
    "events.payload_routing_invalid": {
        "ko": "이 이벤트를 알릴 사람을 정하는 값이 비어 있거나 맞지 않아요",
        "en": "The value that decides who is told about this event is empty or doesn't match",
    },
    "events.payload_extra_members_unknown": {
        "ko": "알릴 사람 가운데 이 조직에 없는 사람이 있어요",
        "en": "Someone to be told is not a member of this organisation",
    },
    "events.payload_work_item_unknown": {
        "ko": "이 이벤트가 가리키는 일감을 찾을 수 없어요",
        "en": "The work item this event points to can't be found",
    },
    "events.action_denied_human_only": {
        "ko": "이 단추는 사람만 누를 수 있어요",
        "en": "Only a person can press this button",
    },
    "events.action_denied_role": {
        "ko": "이 단추는 {roles} 역할만 누를 수 있어요",
        "en": "Only these roles can press this button: {roles}",
    },
    "events.role_label_owner": {"ko": "소유자", "en": "owner"},
    "events.role_label_admin": {"ko": "관리자", "en": "admin"},
    "events.role_label_member": {"ko": "멤버", "en": "member"},
    "events.definition_edit_not_admin": {
        "ko": "이벤트는 조직 관리자만 만들거나 고칠 수 있어요",
        "en": "Only an organisation admin can create or change an event",
    },
    "events.definition_delete_not_admin": {
        "ko": "이벤트는 조직 관리자만 지울 수 있어요",
        "en": "Only an organisation admin can delete an event",
    },
    "events.definition_delete_agent": {
        "ko": "이벤트는 사람 관리자만 지울 수 있어요",
        "en": "Only a person who is an admin can delete an event",
    },
    "events.definition_delete_in_use": {
        "ko": "프로젝트 {projects}곳에 적용 · 반복 {repeats}개가 걸려 있어 지울 수 없어요 — 적용은 «프로젝트에 적용» 창에서 풀 수 있어요 · 끄기는 바로 돼요",
        "en": "It is applied in projects ({projects}) and has repeats ({repeats}), so it can't be deleted — you can unapply it in the «Apply to project» window · turning it off works right away",
    },
    # (the PO's rule: say only the part that is not zero — «프로젝트 0곳에 적용 · 반복 2개» makes a first-time reader ask «0 places, then why?»; the numbers stay in the body)
    "events.definition_delete_in_use_projects": {
        "ko": "프로젝트 {projects}곳에 적용돼 있어 지울 수 없어요 — 적용은 «프로젝트에 적용» 창에서 풀 수 있어요 · 끄기는 바로 돼요",
        "en": "It is applied in projects ({projects}), so it can't be deleted — you can unapply it in the «Apply to project» window · turning it off works right away",
    },
    "events.definition_delete_in_use_repeats": {
        "ko": "반복 {repeats}개가 걸려 있어 지울 수 없어요 — 끄기는 바로 돼요",
        "en": "It has repeats ({repeats}), so it can't be deleted — turning it off works right away",
    },
    # story 5083 — taking back an application (the «프로젝트에 적용» window): every refusal in words
    "events.unapply_scope_required": {
        "ko": "어느 범위의 적용을 풀지 알려 주세요",
        "en": "Say which scope's application to unapply",
    },
    "events.unapply_agent": {
        "ko": "적용은 사람 관리자만 풀 수 있어요",
        "en": "Only a person who is an admin can unapply an event",
    },
    "events.unapply_not_admin": {
        "ko": "적용은 조직 관리자만 풀 수 있어요",
        "en": "Only an organisation admin can unapply an event",
    },
    "events.unapply_project_not_found": {
        "ko": "프로젝트를 찾지 못했어요",
        "en": "That project can't be found",
    },
    "events.definition_not_applied": {
        "ko": "적용돼 있지 않아요",
        "en": "It is not applied there",
    },
    "events.unapply_repeating": {
        "ko": "반복 {repeats}개가 돌고 있어요 — 먼저 멈춰 주세요",
        "en": "{repeats} repeat(s) are still running — pause them first",
    },
    "events.definition_delete_has_cards": {
        "ko": "이 이벤트로 나간 카드가 {cards}장 있어 지울 수 없어요 — 끄기는 돼요",
        "en": "Cards already sent with this event: {cards}. It can't be deleted — turning it off still works",
    },
    "events.stage_publish_rejected_not_next": {
        "ko": "{stage} 단계는 지금 낼 수 없어요 — 레시피는 단계를 건너뛰거나 되돌아가지 않아요. 다음에 낼 단계: {next}",
        "en": "The {stage} stage can't be published now — a recipe never skips or goes back a stage. Next stage to publish: {next}",
    },
    "events.stage_publish_rejected_not_next_last": {
        "ko": "{stage} 단계는 지금 낼 수 없어요 — 레시피가 이미 마지막 단계에 와 있어요.",
        "en": "The {stage} stage can't be published now — the recipe is already at its last stage.",
    },
    "events.stage_publish_rejected_not_assignee": {
        "ko": "{stage} 단계는 {allowed}만 낼 수 있어요 — 직접 내지 말고 그 멤버가 이어 가게 두세요.",
        "en": "Only {allowed} can publish the {stage} stage — don't publish it yourself; let them continue.",
    },
    "events.stage_publish_rejected_not_approved": {
        "ko": "{current} 단계의 승인이 아직이에요 — 승인 알림(preset.gate.verdict)을 받은 뒤 {stage} 단계를 내 주세요.",
        "en": "The {current} stage isn't approved yet — publish the {stage} stage after the approval notification "
        "(preset.gate.verdict) arrives.",
    },
    # PO 12:59Z — 게이트가 이미 승인된 stage를 다시 내려 할 때(문안 = 유나 13:16Z · «순서 밖» 줄과 같은 틀 — 누가 이을지는
    # 둘째 줄 담당이 알려 준다 · 마지막 stage면 «다음에 낼 단계»를 뺀다).
    "events.stage_publish_rejected_already_approved": {
        "ko": "{stage} 단계는 다시 낼 수 없어요 — 이미 승인됐어요. 다음에 낼 단계: {next}",
        "en": "The {stage} stage can't be published again — it's already approved. Next stage to publish: {next}",
    },
    "events.stage_publish_rejected_already_approved_last": {
        "ko": "{stage} 단계는 다시 낼 수 없어요 — 이미 승인됐어요.",
        "en": "The {stage} stage can't be published again — it's already approved.",
    },
    "events.stage_publish_rejected_server": {
        "ko": "{stage} 단계는 서버가 내요 — 직접 내지 마세요. 서버 일이 성공하면 워크플로우가 다음 단계로 넘어가요.",
        "en": "The server publishes the {stage} stage — don't publish it yourself. Once the server's work succeeds, the "
        "workflow moves to the next stage.",
    },
    "events.stage_publish_rejected_now": {
        "ko": "지금 단계: {current} · 담당: {assignee}",
        "en": "Current stage: {current} · assigned to: {assignee}",
    },
    "events.stage_publish_rejected_not_started": {
        "ko": "이 작업 항목에서 이 레시피는 아직 시작 전이에요.",
        "en": "This recipe hasn't started on this work item yet.",
    },
    "events.stage_publish_rejected_nobody": {
        "ko": "담당 없음",
        "en": "no one",
    },
    "events.stage_gate_already_open": {
        "ko": "지금 사람 승인 게이트가 열려 있어요({approver_clause}) — 승인 알림"
        "(preset.gate.verdict) 뒤 다음 단계를 발행해 주세요.",
        "en": "A human approval gate is already open ({approver_clause}) — publish "
        "the next stage after you receive the approval notification (preset.gate.verdict).",
    },
    # story #4149(리허설 2호 실측, 페드루 PO 確定 2026-09-22) — 위 events.stage_gate_
    # already_open의 {approver_clause} 두 갈래. #4083 OrgGatePolicy.recipe_gate_default_
    # approver_member_id가 설정돼 있으면(정책 지정) 그 멤버 표시명을 그대로 싣고, 미설정
    # (기본값, recipe_gate_hooks.py::_resolve_org_owner의 org owner 폴백 그대로)이면 역할
    # 문구만 — "org_owner"(내부 role 참조 슬러그) 리터럴이 문장에 그대로 새던 실사고
    # (댄 보고 원문, #4145 스모크) 처방.
    "events.stage_gate_approver_clause_policy": {
        "ko": "승인자: {name}(정책 지정)",
        "en": "approver: {name} (policy-designated)",
    },
    "events.stage_gate_approver_clause_default": {
        "ko": "승인자 역할: org 소유자",
        "en": "approver role: org owner",
    },
    "events.stage_gate_opens_on_publish": {
        "ko": "이 발행을 하면 사람 승인 게이트가 열려요 — 승인 알림(preset.gate.verdict) "
        "뒤에 그다음 단계를 발행해 주세요.",
        "en": "Publishing this will open a human approval gate — publish the following stage "
        "only after you receive the approval notification (preset.gate.verdict).",
    },
    # story #4090([E-RECIPE-1] Publisher 슬롯) AC3(페드루 PO 確定 2026-09-21) — 다음
    # stage가 채널 자동발행 대상(capability.target=="channel_connection")일 때의
    # 네 갈래 안내(AC2 훅의 실제 gate.publish_outcome을 그대로 반영, 지어내지 않는다).
    "events.gate_verdict_recipe_auto_published": {
        "ko": "다음 행동: 할 일 없음 — 이 승인으로 바인딩된 채널에 이미 자동 발행됐어요.",
        "en": "Next action: nothing — this approval already auto-published to the bound "
        "channel connection.",
    },
    "events.gate_verdict_recipe_auto_publish_scheduled": {
        "ko": "다음 행동: 할 일 없음 — 예약 시각에 자동 발행돼요.",
        "en": "Next action: nothing — this will auto-publish at the scheduled time.",
    },
    # story #4142(페드루 PO 처방, 2026-09-22) — 비동기 컨테이너(REELS 등)가 아직
    # 완결 안 된 비최종 상태. "이미 발행됐어요"(published 키)와 명확히 갈라야 한다 —
    # 이 카드가 발행 완료를 거짓으로 알리던 실사고의 직접 처방.
    "events.gate_verdict_recipe_auto_publish_processing": {
        "ko": "다음 행동: 할 일 없음 — 지정 채널로 발행 진행 중이에요, 잠시 후 완료돼요.",
        "en": "Next action: nothing — publishing to the bound channel is in progress, it "
        "will finish shortly.",
    },
    "events.gate_verdict_recipe_auto_publish_skipped": {
        "ko": "다음 행동: {reason}",
        "en": "Next action: {reason}",
    },
    "events.gate_verdict_recipe_auto_publish_pending": {
        "ko": "다음 행동: 채널 포스트 초안을 만들어 제출하면 승인이 자동으로 발행까지 이어져요.",
        "en": "Next action: create and submit a channel post draft — approval will auto-publish it.",
    },
    # story #4090 AC3 정정(story #3779 가드, 2026-09-21) — gate.publish_outcome은 닫힌
    # 어휘 코드(no_channel_binding|no_submitted_draft|no_resolver|publish_failed:*)라
    # skipped 안내문의 {reason} 자리에 코드→문구 번역이 필요해졌다(4갈래 세분).
    "events.gate_verdict_recipe_auto_publish_reason_no_channel": {
        "ko": "발행 채널이 아직 지정되지 않았어요 — 레시피 적용 화면에서 발행 채널을 먼저 지정해 주세요.",
        "en": "No publish channel is bound yet — bind one from the recipe apply screen first.",
    },
    "events.gate_verdict_recipe_auto_publish_reason_no_draft": {
        "ko": "제출된 채널 포스트 초안이 없어 발행을 건너뛰었어요 — 채널 포스트 초안을 만들어 제출한 뒤 "
        "다시 승인해 주세요.",
        "en": "No submitted channel post draft — create and submit one, then re-approve.",
    },
    "events.gate_verdict_recipe_auto_publish_reason_no_resolver": {
        "ko": "승인자를 확인할 수 없어 발행을 건너뛰었어요.",
        "en": "Skipped — could not resolve an approver.",
    },
    # story #4090/#4093 정정(페드루 PO 지적 2026-09-21) — "publish_failed:<code>"의
    # code도 닫힌 어휘(connector_error|rate_limited|auth_expired, channel_posts.py::
    # classify_publish_failure_outcome)라 커넥터 원문을 안 싣고 각 코드별로 번역한다.
    "events.gate_verdict_recipe_auto_publish_reason_auth_expired": {
        "ko": "채널 연결이 끊겼거나 만료됐어요 — 조직 설정에서 연결을 갱신한 뒤 다시 승인해 주세요.",
        "en": "The channel connection expired or was revoked — reconnect it, then re-approve.",
    },
    "events.gate_verdict_recipe_auto_publish_reason_rate_limited": {
        "ko": "채널 발행 한도에 걸렸어요 — 잠시 뒤 다시 승인해 주세요.",
        "en": "Hit the channel's rate limit — re-approve again shortly.",
    },
    "events.gate_verdict_recipe_auto_publish_reason_connector_error": {
        "ko": "자동 발행이 실패했어요 — 채널 상태를 확인한 뒤 다시 승인해 주세요.",
        "en": "Auto-publish failed — check the channel, then re-approve.",
    },
    # story #4264(유나 4632 · PO 처방) — 같은 승인본의 앞 시도가 «나갔는지 모름»으로 멈춰 자동 발행이 다시 쏘지 않았을 때.
    # «다시 승인»을 권하면 새 명령으로 한 번 더 나갈 수 있으니 채널 확인 → 재시도로만 안내한다.
    # 유나 조건(PO 23:40Z) — 이 verdict 문장이 뜨는 채팅엔 글 화면 링크가 없어 긴 형(«글 화면에서»)을 쓴다.
    "events.gate_verdict_recipe_auto_publish_reason_needs_check": {
        "ko": "채널에 이미 나갔을 수 있어서 다시 보내지 않았어요 — 글 화면에서 확인한 뒤 다시 보내 주세요.",
        "en": "Not sent again — this may already be on the channel. Check on the post screen, then send it again.",
    },
    "events.gate_verdict_recipe_auto_publish_reason_unknown_failure": {
        "ko": "자동 발행이 실패했어요 — 다시 승인해 주세요.",
        "en": "Auto-publish failed — re-approve.",
    },
    # story #4076 CI 정정(2026-09-21, 페드루 PO 지적) — 아래 두 키는 원래 events.py에
    # f-string 리터럴로 있었으나(라벨+발행 예시 JSON을 한 문자열로), 사이클 렌더러와
    # verdict 렌더러가 JSON 빌더 헬퍼(`_next_stage_publish_payload_json`)를 공유하도록
    # 리팩터하면서 라벨 부분의 AST 리터럴 경계가 바뀌어 BE 한글 사용자 문장 가드(#3779)가
    # "신규 한글"로 잡았다 — 라벨을 카탈로그로 옮겨 근본 해결(리터럴 경계가 코드 구조를
    # 바꿀 때마다 다시 걸리는 일을 막는다).
    "events.site_draft_link_candidates": {
        "ko": "이 스토리에 발행 전 블로그 초안이 여럿이라 {field}를 자동으로 채우지 않았어요. 이번 회차에 submit_site_post_draft로 제출하는 초안의 id를 후보에서 골라 {field}에 넣어요. 후보: {ids}",
        "en": "This story has several unpublished blog drafts, so {field} was not filled in automatically. Pick the id of the draft you submit with submit_site_post_draft in this run and put it in {field}. Candidates: {ids}",
    },
    # story #4261 — 유나 확정 문안(13:39Z). 지금 단계를 모르면(마지막 발행 못 찾음) «— 지금 단계: …» 구절을 뺀 문장.
    "events.recipe_already_started": {
        "ko": "이 스토리에서 이 레시피는 이미 시작됐어요 — 지금 단계: {stage}. 레시피는 스토리마다 한 번만 실행돼요. 다시 실행하려면 새 스토리에서 시작하세요.",
        "en": "This recipe has already started on this story — current stage: {stage}. A recipe runs once per story. To run it again, start it on a new story.",
    },
    "events.recipe_already_started_no_stage": {
        "ko": "이 스토리에서 이 레시피는 이미 시작됐어요. 레시피는 스토리마다 한 번만 실행돼요. 다시 실행하려면 새 스토리에서 시작하세요.",
        "en": "This recipe has already started on this story. A recipe runs once per story. To run it again, start it on a new story.",
    },
    "events.stage_next_publish_example": {
        "ko": "다음 단계로 넘기는 발행 예시: publish_event({example})",
        "en": "Publish example for the next stage: publish_event({example})",
    },
    "events.gate_verdict_next_action_publish_example": {
        "ko": "다음 행동: 이 정의의 다음 stage 이벤트를 발행하세요: publish_event({example})",
        "en": "Next action: publish the next stage event for this definition: "
        "publish_event({example})",
    },
    # story #4085(리허설 1호 실측, PO 확定 2026-09-21) — gate_type={gate_type} 게이트를
    # 여는 stage 발행에 봉인 필드가 빠졌을 때의 422 메시지(recipe_gate_hooks.py::
    # MissingGateSealedFieldError, events.py 라우터가 그대로 옮겨 담는다). 해요체 규칙.
    "events.gate_sealed_field_missing": {
        "ko": "gate_type={gate_type} 게이트를 열려면 다음 필드가 필요해요: {fields}.",
        "en": "Opening a gate_type={gate_type} gate requires the following field(s): {fields}.",
    },
    # story #4092(E-RECIPE-1 팔로우업, PO 확定 2026-09-21) — 사람 역할 stage(role_actor_kinds
    # 선언 human) 발행은 애초 에이전트 바인딩이 없는 게 정상이라 zero_reach 경고 대신 이
    # 중립 안내를 싣는다(MCP 표면은 "[안내] "로 강조, tools/events.py 참조).
    # story #4250 — zero_reach 경고(발행 응답 `warning` · MCP가 "[경고]"로 강조). 발행자가 읽는 문장이라 조직/요청 로케일로.
    # ko는 옛 하드코딩 문장과 같은 뜻 · 카탈로그 톤 가드(test_3931)에 맞춰 해요체로(«~습니다» → «~이에요/~아요»).
    "events.zero_reach_warning": {
        "ko": "발행은 됐지만 escalation·broadcast 대상이 모두 0명이에요 — work_item이 미배정이거나 routing이 아무도 가리키지 않아요.",
        "en": "Published, but escalation and broadcast both reached 0 people — the work item is unassigned or the routing points to no one.",
    },
    "events.human_stage_zero_reach_notice": {
        "ko": "이 단계는 사람이 판단해요 — 에이전트 바인딩이 필요 없어요.",
        "en": "This stage is handled by a human — no agent binding is needed.",
    },
    # story #4092(§b) — validate_role_actor_kinds(정의 등록/수정 시점 검증)의 거부 사유 3종.
    # 페드루 PO CHANGES(2026-09-21) — 정의 저자에게 닿는 사용자 문장이라 baseline grandfather
    # 대신 이 카탈로그로. 플레이스홀더 뒤 고정 조사 결합(#4086류 결함) 회피 위해 값 자리는
    # 전부 "라벨: 값" 콜론 형태로 — 받침 유무와 무관하게 항상 맞는다.
    "events.role_actor_kinds_not_object": {
        "ko": "role_actor_kinds는 role명과 human/agent/either 값으로 이루어진 객체여야 해요 — 받은 타입: {type_name}",
        "en": "role_actor_kinds must be an object mapping role names to human/agent/either — received type: {type_name}",
    },
    "events.role_actor_kinds_value_outside_vocabulary": {
        "ko": "role_actor_kinds[{role}]의 값이 닫힌 어휘(human/agent/either) 밖이에요 — 받은 값: {kind}",
        "en": "role_actor_kinds[{role}] value is outside the closed vocabulary (human/agent/either) — received: {kind}",
    },
    "events.role_actor_kinds_role_not_declared": {
        "ko": "role_actor_kinds에 선언한 role명이 stage_metadata 어디에도 없어요(오타로 의심돼요) — "
        "선언한 role: {role} · 실재하는 role: {declared_roles}",
        "en": "The role name declared in role_actor_kinds isn't found anywhere in stage_metadata (likely "
        "a typo) — declared role: {role} · roles present: {declared_roles}",
    },
    # story #4085 AC1 — 자기설명 렌더러가 다음 stage 발행 예시에 봉인 필드(예:
    # estimated_cost_minor)를 실값 예시로 채운 뒤, 그 값이 왜 필요한지 바로 아래 한 줄로
    # 붙이는 설명(recipe_gate_hooks.py::SealedFieldSpec.explanation_catalog_key).
    # story #4191 — newsletter_send 게이트(레시피 발송 단계)의 봉인 필드 3종 설명.
    "events.sealed_field_newsletter_publication_id": {
        "ko": "publication_id는 위 예시값이 아니라 이 스토리에서 발행 완료된 뉴스레터 캠페인(스티비)의"
        " 발행물 id로 바꿔서 채워야 해요 — 무엇을 보낼지가 이 값으로 정해져요.",
        "en": "Replace the example above with the publication id of this story's published newsletter"
        " campaign (Stibee) for publication_id — it decides what gets sent.",
    },
    "events.sealed_field_newsletter_segment_name": {
        "ko": "segment_name은 실제로 보낼 수신 대상(스티비 세그먼트 이름)으로 바꿔서 채워야 해요 —"
        " 승인 카드에 «누구에게»로 봉인돼요.",
        "en": "Replace segment_name with the actual recipients (the Stibee segment name) — it is sealed"
        " onto the approval card as who receives it.",
    },
    "events.sealed_field_newsletter_scheduled_at": {
        "ko": "scheduled_at은 실제 발송 예정 시각(시간대를 붙인 ISO 8601)으로 바꿔서 채워야 해요 —"
        " 승인 카드에 «언제»로 봉인되고, 사람이 승인하면 이 시각에 발송돼요.",
        "en": "Replace scheduled_at with the actual send time (ISO 8601 with a time zone) — it is sealed"
        " onto the approval card as when, and the send goes out at this time once a person approves.",
    },
    "events.sealed_field_estimated_cost_minor": {
        "ko": "estimated_cost_minor는 위 예시값이 아니라 실제 예상 비용(정수, 조직 통화의"
        " 최소 단위)으로 바꿔서 채워야 해요 — 이 값이 승인 카드에 예상 비용으로 봉인돼요.",
        "en": "Replace the example above with the actual estimated cost (an integer, in the"
        " organization's minor currency unit) for estimated_cost_minor — this value is sealed"
        " onto the approval card as the estimated cost.",
    },
    # story #4088(E-RECIPE-1, PO 분담조정 2026-09-21 "2/2") — 리허설 1호가 잡은 자기설명
    # 멘션 구멍 3종. 전부 stage_metadata.capability.kind/gate.type 선언에서 유도(하드코딩
    # 0) — _render_event_message_content의 capability/gate 분기가 이 3키를 참조한다.
    "events.capability_hint_attach_video": {
        "ko": "영상은 attach_channel_post_video로 초안에 첨부해요.",
        "en": "Attach the video to the draft using attach_channel_post_video.",
    },
    # story #4176(레시피 4호 SNS) — 이미지 포스트의 첨부 단계. attach_video와 같은 축(에이전트 자기 도구).
    "events.capability_hint_attach_image": {
        "ko": "이미지는 attach_channel_post_image로 초안에 첨부해요.",
        "en": "Attach the images to the draft using attach_channel_post_image.",
    },
    # story #4174(레시피 2호 블로그) — 에이전트 멘션 안내(도구 이름은 에이전트용 식별자).
    "events.capability_hint_draft_site_post": {
        "ko": "블로그 초안은 create_site_post_draft로 같은 스토리에 만들어요.",
        "en": "Create the blog draft for the same story using create_site_post_draft.",
    },
    "events.capability_hint_submit_site_post": {
        "ko": "검수를 마친 초안은 submit_site_post_draft로 제출하고, 제출한 초안의 draft_id(submit_site_post_draft에 넣은 값)를 다음 단계 발행의 site_post_draft_id에 넣어요 — 발행 승인은 사람이 결재함의 그 초안에서 해요.",
        "en": "Submit the reviewed draft using submit_site_post_draft and put the submitted draft's draft_id (the value you passed to submit_site_post_draft) in site_post_draft_id when you publish the next stage — a person approves publishing on that draft in Approvals.",
    },
    "events.capability_hint_site_post_auto_publish": {
        "ko": "승인된 초안은 서버가 블로그에 발행했어요. get_site_post_publication으로 공개 주소를 확인해요.",
        "en": "The server published the approved draft to the blog. Check its public URL using get_site_post_publication.",
    },
    # 유나 문안(PO 09:16Z) — 한 문장에 «발행» 두 뜻(블로그/이벤트)이 섞이지 않게 금지 대상을 도구 이름으로.
    # story #4174(까디르 P2) — 서버 몫 다음 단계 줄의 «다음 단계:» 머리(영문 로케일에서도 한국어로 나가던 것).
    "events.stage_next_label": {
        "ko": "다음 단계: {stage}",
        "en": "Next stage: {stage}",
    },
    "events.event_line_header": {
        "ko": "[이벤트] {event_key}",
        "en": "[Event] {event_key}",
    },
    # story 4921 — the line a PERSON sees for an event message (the summary the bell carries, a notification body, the activity log's preview): the machine text of the message (what an agent reads)
    # is never shown to a person. Same words as the web's `eventCard.steerHeader / genericEventHeader / memberMissing`.
    "events.preview_generic": {
        "ko": "이벤트",
        "en": "Event",
    },
    "events.preview_steer": {
        "ko": "방향 전환 · {instruction}",
        "en": "Direction change · {instruction}",
    },
    "events.preview_steer_target": {
        "ko": "{line} → {name}",
        "en": "{line} → {name}",
    },
    "events.preview_member_missing": {
        "ko": "(알 수 없는 구성원)",
        "en": "(unknown member)",
    },
    "events.preview_with_words": {
        "ko": "{head} · {words}",
        "en": "{head} · {words}",
    },
    "events.stage_action_label": {
        "ko": "할 일: {action}",
        "en": "To do: {action}",
    },
    # story #4224(까디르 QA P3 · AC2 «en 본문 한국어 0») — 판정 알림 본문의 나머지 줄 · 앞 단계 산출물 레이블. ko는 옛 리터럴 그대로이되,
    # 카탈로그 톤 가드(verify_user_facing_tone)에 맞춰 합니다체 어미 3곳만 해요체로(정합니다→정해요 · 재오픈됩니다→재오픈돼요 · 없습니다→없어요).
    "events.gate_verdict_gate_line": {
        "ko": "게이트: {gate_type} → {verdict}",
        "en": "Gate: {gate_type} → {verdict}",
    },
    "events.gate_verdict_reason_line": {
        "ko": "사유: {note}",
        "en": "Reason: {note}",
    },
    "events.gate_verdict_target_artifact_line": {
        "ko": "대상 산출물: {ref}",
        "en": "Target artifact: {ref}",
    },
    "events.gate_verdict_next_action_none_author_decides": {
        "ko": "다음 행동: 할 일 없음 — 다시 올릴지는 작성자가 정해요.",
        "en": "Next action: nothing to do — the author decides whether to resubmit.",
    },
    "events.gate_verdict_next_action_revise_and_republish": {
        "ko": "다음 행동: 산출물을 수정한 뒤, 같은 레시피 정의의 approve stage 이벤트를 다시 발행하세요(payload.previous_output_doc_id=수정본 id) — 게이트는 그 발행으로 자동 재오픈돼요.",
        "en": "Next action: revise the artifact, then publish the same recipe definition's approve stage event again (payload.previous_output_doc_id=revised doc id) — the gate reopens automatically on that publish.",
    },
    "events.gate_verdict_next_action_publish_via_connector": {
        "ko": "다음 행동: {connector_key} 커넥터로 발행하세요(channel={channel}).",
        "en": "Next action: publish with the {connector_key} connector (channel={channel}).",
    },
    "events.gate_verdict_next_action_no_connector_mapping": {
        "ko": "다음 행동: channel={channel}에 대한 커넥터 매핑이 없어요 — 조직 설정에 channel_connector_map을 등록하세요.",
        "en": "Next action: there is no connector mapping for channel={channel} — register channel_connector_map in the organization settings.",
    },
    # story #4265(유나 확정) — 레시피 게이트 승인인데 다음 stage가 없음(마지막 단계). 끝났다고 하지 않는다 — 발행할 다음 단계가 없다는 사실만.
    "events.gate_verdict_next_action_recipe_last_stage": {
        "ko": "다음 행동: 할 일 없음 — 레시피의 마지막 단계라 더 낼 단계가 없어요.",
        "en": "Next action: nothing — this is the recipe's last stage, so there is no next stage to publish.",
    },
    "events.gate_verdict_next_action_publish_next_stage": {
        "ko": "다음 행동: 이 정의의 다음 stage 이벤트를 발행하세요(publish 단계라면 이 승인 게이트를 확인하는 발행 도구를 쓰세요).",
        "en": "Next action: publish this definition's next stage event (at a publish stage, use the publishing tool that checks this approval gate).",
    },
    "events.previous_output_doc_label": {
        "ko": "앞 단계 산출물",
        "en": "Previous stage output",
    },
    # story #4255 — 마지막 단계가 서버의 채널 게시일 때 결과 통지 줄(문안 = 유나).
    "events.stage_last_channel_published": {
        "ko": "다음 행동: 할 일 없음 — 발행됐어요. 공개 주소: {permalink}",
        "en": "Next action: nothing — it's published. Public URL: {permalink}",
    },
    "events.stage_last_channel_published_no_link": {
        "ko": "다음 행동: 할 일 없음 — 발행됐어요. 공개 주소는 채널에서 아직 받지 못했어요.",
        "en": "Next action: nothing — it's published. The channel hasn't sent the public URL yet.",
    },
    # story #4258 — 레시피 비동기 발행 멈춤 통지(preset.recipe.publish_failed · 문안 = 유나 · 4258 본문 «디자인 확정» 표). 발행물
    # 목록 실패 배지(failure-action-badge · content.channelPostsFailure*)와 같은 말을 쓴다.
    "events.recipe_publish_failed_what_newsletter_send": {
        "ko": "무엇: 뉴스레터 발송이 멈췄어요.", "en": "What: the newsletter send has stopped.",
    },
    "events.recipe_publish_failed_what_channel_post": {
        "ko": "무엇: 채널 발행이 멈췄어요.", "en": "What: publishing to the channel has stopped.",
    },
    "events.recipe_publish_failed_what_site_post": {
        "ko": "무엇: 블로그 발행이 멈췄어요.", "en": "What: publishing to the blog has stopped.",
    },
    "events.recipe_publish_failed_reason_dead_letter": {
        "ko": "사유: 자동 재시도를 멈췄어요.", "en": "Reason: automatic retries have stopped.",
    },
    "events.recipe_publish_failed_reason_dead_letter_code": {
        "ko": "사유: 자동 재시도를 멈췄어요(코드 {code}).", "en": "Reason: automatic retries have stopped (code {code}).",
    },
    "events.recipe_publish_failed_reason_needs_check": {
        "ko": "사유: 채널에 나갔는지 알 수 없어요.", "en": "Reason: we can't tell if it went out.",
    },
    "events.recipe_publish_failed_reason_needs_check_code": {
        "ko": "사유: 채널에 나갔는지 알 수 없어요(코드 {code}).", "en": "Reason: we can't tell if it went out (code {code}).",
    },
    # 표에 있는 reason_code — FE `CHANNEL_POST_DEAD_LETTER_REASON_MESSAGE_KEYS`의 같은 키 문장과 같다(짝 테스트가 고정).
    "events.recipe_publish_failed_reason_youtube_quota_exceeded": {
        "ko": "사유: 오늘 YouTube 사용량을 다 썼어요 — 사용량은 매일 태평양 시간 자정에 초기화돼요(플랫폼 공유 한도).",
        "en": "Reason: Today's YouTube usage limit has been reached — it resets daily at midnight Pacific Time (shared platform-wide limit).",
    },
    "events.recipe_publish_failed_reason_blocked": {
        "ko": "사유: 연결 문제로 멈췄어요.", "en": "Reason: stopped by a connection problem.",
    },
    "events.recipe_publish_failed_next_dead_letter": {
        "ko": "다음 행동: 사람이 다시 시도해야 해요 — {retry_url}",
        "en": "Next action: a person needs to retry — {retry_url}",
    },
    "events.recipe_publish_failed_next_needs_check": {
        "ko": "다음 행동: 사람이 채널에서 확인한 뒤 다시 시도해야 해요 — {retry_url}",
        "en": "Next action: a person needs to check the channel, then retry — {retry_url}",
    },
    # 연결이 끊긴 blocked는 재연결 뒤에도 스스로 이어지지 않는다(재연결 경로에 명령 재큐 없음) — 유나 대안 문장.
    "events.recipe_publish_failed_next_blocked": {
        "ko": "다음 행동: 사람이 채널을 다시 연결한 뒤 다시 시도해야 해요 — {retry_url}",
        "en": "Next action: a person needs to reconnect the channel, then retry — {retry_url}",
    },
    # 재시도 화면이 정해지지 않은 발행(뉴스레터 발송 — FE에 발송 명령 재시도 자리가 아직 없다)은 링크 없이 같은 문장.
    "events.recipe_publish_failed_next_dead_letter_no_link": {
        "ko": "다음 행동: 사람이 다시 시도해야 해요.", "en": "Next action: a person needs to retry.",
    },
    "events.recipe_publish_failed_next_needs_check_no_link": {
        "ko": "다음 행동: 사람이 채널에서 확인한 뒤 다시 시도해야 해요.",
        "en": "Next action: a person needs to check the channel, then retry.",
    },
    "events.recipe_publish_failed_next_blocked_no_link": {
        "ko": "다음 행동: 사람이 채널을 다시 연결한 뒤 다시 시도해야 해요.",
        "en": "Next action: a person needs to reconnect the channel, then retry.",
    },
    "events.recipe_publish_failed_next_newsletter_unavailable": {
        "ko": "다음 행동: 뉴스레터 발송은 아직 앱에서 다시 시도할 수 없어요.",
        "en": "Next action: newsletter sends can't be retried in the app yet.",
    },
    "events.recipe_publish_failed_recipe_stopped": {
        "ko": "레시피는 이 단계에 멈춰 있어요.", "en": "The recipe is paused at this stage.",
    },
    "events.stage_next_none": {
        "ko": "다음 단계: 없음(마지막 stage)",
        "en": "Next stage: none (last stage)",
    },
    "events.stage_next_server_driven": {
        "ko": "블로그 발행이 끝나면 서버가 다음 단계로 넘겨요 — 이 단계에서는 publish_event를 부르지 마세요.",
        "en": "The server moves to the next stage once the blog post is published — don't call publish_event from this stage.",
    },
    # story #4174 — 승인 뒤 에이전트가 받는 판정 알림의 «다음 행동»(레시피 문맥 블로그) · 유나 문안 6 정정본.
    # — «바로»가 없는 것은 예약 시각이 봉인된 초안은 그 시각에 발행되기 때문.
    "events.gate_verdict_next_action_recipe_site_auto_publish": {
        "ko": "다음 행동: 할 일 없음 — 자동으로 발행되고, 발행이 끝나면 워크플로우가 다음 단계로 넘어가요.",
        "en": "Next action: nothing — it publishes automatically, and the workflow moves to the next stage once publishing finishes.",
    },
    # story #4254 — 승인 뒤 다음 단계를 서버가 내는 게이트(발송 게이트). 발행 예시를 싣지 않는다(그대로 따르면 발송 전에
    # 다음 단계가 나 흐름이 거짓 완료된다). 문안 = 유나.
    "events.gate_verdict_next_action_recipe_server_sends": {
        "ko": "다음 행동: 할 일 없음 — 서버가 발송하고, 발송에 성공하면 워크플로우가 다음 단계로 넘어가요. 이 단계에서는 publish_event를 부르지 마세요.",
        "en": "Next action: nothing — the server sends it, and the workflow moves to the next stage once the send succeeds. Don't call publish_event at this stage.",
    },
    # story #4111(#4110 BE 후속, 페드루 PO 지시 2026-09-21) — 생성(옛 «연산») 단계 자기설명 멘션에
    # get_generation_connector(#4110 REST를 부르는 플러그인 도구, sprintable-agent-plugins
    # PR #52) 안내 1줄 추가. 기존 마스터컷 evidence 문장은 무변(별개 사실 — "무엇을 남겨야
    # 하는지"와 "무엇으로 실행하는지"는 다른 축) · 새 문장을 그 뒤에 붙인다.
    "events.capability_hint_master_cut_evidence": {
        "ko": "type=url·ref=live-run:master-cut evidence를 남겨야 계보가 생겨요."
        " 생성 단계에서는 get_generation_connector로 org 커넥터 config·자격을 받아 자기 실행해요.",
        "en": "Record evidence with type=url and ref=live-run:master-cut so lineage gets created."
        " For the generation stage, call get_generation_connector to get the org connector's"
        " config and credentials, then run it yourself.",
    },
    # story #4088 CHANGES(페드루 PO 리뷰, 2026-09-21) — 원문 "승인이 자동 충족돼요"는
    # "사람 승인이 아예 불요"로 오독될 수 있었다. 실물(#4069 자동충족 훅 + #4090 승인→
    # 자동발행)은 "제출해 두면 그 뒤 사람 승인 한 번이 발행까지 이어진다"는 뜻 — 승인
    # 단계 자체가 없어지는 게 아니라 승인 이후 사람 손(발행 클릭)이 없어지는 것.
    "events.gate_hint_external_publish_auto_satisfy": {
        "ko": "같은 스토리에 채널 초안을 만들어 제출해 두면 사람 승인 한 번으로 자동 발행까지 이어져요.",
        "en": "Create and submit a channel draft for the same story; one human approval then publishes it automatically.",
    },
    # story #4104(페드루 PO 라이브 실측, 2026-09-21) — apply 준비 경고 루프(story #3317 PR B)
    # 두 문구가 "설정 스킬을 먼저 실행하세요"라는 내부어(고객이 뭘 해야 할지 모르는 표현)를
    # 담고 있었다 — apply 다이얼로그가 warnings를 화면에 그대로 보여주므로 사용자 문장이어야
    # 한다. 합니다체 → 해요체 전환 겸.
    #
    # story #4108(페드루 PO 確定, 2026-09-21) — #4104가 해요체·목적지 문장으로 바꿨지만
    # `stage={stage!r}`·`kind={kind!r}` 등 파이썬 repr 토큰은 그대로 남아 있었다(#4107이
    # 이 warnings를 마케팅 v2 다이얼로그에도 노출하면서 실사용자가 읽음). `stage` 자리는
    # 호출부(events.py)가 이미 사람말 라벨로 바꿔 `stage_label`로 넘긴다 — 여기서는 그
    # 라벨과 나머지 값(kind/connector_key/channel)을 따옴표·repr 없이 그대로 문장에 싣는다.
    # story #4108 — "단계" 접미사 자체가 새 한글 사용자 문장이라(BE 한글 가드 story #3779가
    # 잡음) 이 조각도 events.py의 raw f-string이 아니라 카탈로그 항목으로 뽑는다. role이
    # 없으면(방어적 폴백) events.py가 이 키를 아예 안 부르고 stage 키를 그대로 쓴다.
    #
    # story #4108 design CHANGES(유나·페드루 PO, 2026-09-21) — 첫 push는
    # `stage_metadata[stage].role`을 그대로 사람말이라 가정했지만, 실 정의는 그 자리에
    # 영어 enum(Publisher/Creator/Compute/Director 등, story #4049/#3773 정본)을 쓴다 —
    # 고치기 전이면 "Publisher 단계: …"로 원어가 그대로 샜을 것(story #4460류 재발).
    # FE `apps/web/src/lib/stage-role.ts`(story #3773, 유나 定)가 이미 이 17종의
    # 한글 라벨 정본이라 그 집합과 1:1로 여기 옮긴다(새 어휘 발명 0) — events.py가
    # role → 이 카탈로그 라벨(미등재 role은 원시값 그대로 pass-through, FE와 동형
    # 원칙) → 아래 apply_stage_role_label로 "{role} 단계" 조립.
    "events.stage_role.Agent": {"ko": "에이전트", "en": "Agent"},
    "events.stage_role.Any": {"ko": "누구나", "en": "Any"},
    "events.stage_role.Approver": {"ko": "승인자", "en": "Approver"},
    "events.stage_role.Compute": {"ko": "생성", "en": "Compute"},
    "events.stage_role.Creator": {"ko": "크리에이터", "en": "Creator"},
    "events.stage_role.Dev": {"ko": "개발자", "en": "Dev"},
    "events.stage_role.Director": {"ko": "디렉터", "en": "Director"},
    "events.stage_role.Executor": {"ko": "실행자", "en": "Executor"},
    "events.stage_role.Human": {"ko": "사람", "en": "Human"},
    "events.stage_role.Lead": {"ko": "리드", "en": "Lead"},
    "events.stage_role.Maker": {"ko": "제작자", "en": "Maker"},
    "events.stage_role.Member": {"ko": "구성원", "en": "Member"},
    "events.stage_role.PO": {"ko": "PO", "en": "PO"},
    "events.stage_role.Publisher": {"ko": "발행자", "en": "Publisher"},
    "events.stage_role.QA": {"ko": "QA", "en": "QA"},
    "events.stage_role.Reviewer": {"ko": "검토자", "en": "Reviewer"},
    "events.stage_role.Worker": {"ko": "작업자", "en": "Worker"},
    "events.apply_stage_role_label": {
        "ko": "{role} 단계",
        "en": "{role} stage",
    },
    # story #4115(유나 문구 정본, 페드루 PO 確定 2026-09-21 15:11Z) — "조직 설정에서
    # 채널을 먼저 연결하세요"는 틀린 세계를 가리켰다(라이브 실사고: 채널은 이미 연결돼
    # 있는데 org_connectors 레지스트리 행이 없어서 뜬 경고였다 — 사람이 "조직 설정"에서
    # 할 수 있는 일이 아니라, 레지스트리 행은 에이전트가 설정 스킬(POST .../connectors/
    # {key}, connectors.py 106행 — org member 누구나, owner/admin 전용 아님을 코드로
    # 확認)로 등록하는 것). 목적지를 실물(담당 발행 에이전트가 설정)로 교정.
    "events.apply_connector_registered_missing": {
        "ko": "{stage_label}: {connector_key} 커넥터가 아직 준비되지 않았어요 — 담당 발행 에이전트가 이 채널의 발행 도구를 먼저 설정해야 해요.",
        "en": "{stage_label}: connector {connector_key} isn't ready yet — the assigned publisher agent must set up its publish tool for this channel first",
    },
    # story #4119(페드루 PO 確定, 2026-09-21) — #4108이 stage_metadata[stage].role을
    # 한글 라벨로 바꿨지만 capability.kind는 영어 식별자(publish/collect) 그대로 남아
    # 있었다(유나 #4115 앵커 비차단 지적). capability.kind는 열린 값이라(판별 기준으로
    # 못 씀, event_definition_registry.py 49행) stage_role과 동형으로 닫힌 라벨 집합
    # (등재 kind만) + 미등재 raw pass-through(events.py `_CAPABILITY_KIND_LABEL_KEYS`).
    "events.capability_kind.publish": {"ko": "발행", "en": "Publish"},
    "events.capability_kind.collect": {"ko": "수집", "en": "Collect"},
    "events.apply_kind_connector_not_registered": {
        # story #4119 — 원문 "{kind} 종류 발행 커넥터가…"는 kind가 publish로 라벨링되면
        # "발행 종류 발행 커넥터"로 겹쳐 읽혔다("종류"+하드코딩된 "발행" 중복). {kind}
        # 자리가 이제 사람말 라벨(발행/수집)을 직접 받으므로 "종류"를 떼고 라벨을
        # 커넥터에 바로 붙인다 — "발행 커넥터가 아직 준비되지 않았어요"(PO 제시 목표문).
        "ko": "{stage_label}: {kind} 커넥터가 아직 준비되지 않았어요 — 담당 발행 에이전트가 이 채널의 발행 도구를 먼저 설정해야 해요.",
        "en": "{stage_label}: the {kind} connector isn't ready yet — the assigned publisher agent must set up its publish tool for this channel first",
    },
    "events.apply_channel_connector_map_missing": {
        "ko": "{stage_label}: {channel} 채널에 대한 커넥터 연결이 없어요 — 담당 발행 에이전트가 이 채널의 발행 도구를 먼저 설정해야 해요.",
        "en": "{stage_label}: no connector is mapped for channel {channel} — the assigned publisher agent must set up its publish tool for this channel first",
    },
    "events.apply_connector_config_incomplete": {
        "ko": "{stage_label}: {connector_key} 커넥터의 필수 설정값이 비어 있어요 — {missing}. 조직 설정 화면에서 채워주세요.",
        "en": "{stage_label}: connector {connector_key} is missing required configuration — {missing}. Fill it in from organization settings",
    },
    "events.apply_kind_connector_config_incomplete": {
        # story #4119 — 위 not_registered와 동형으로 "종류"를 떼고 라벨을 커넥터에 바로
        # 붙인다("발행 커넥터는 등록돼 있지만…").
        # story #4119 CHANGES(유나 문구 확認, 페드루 PO 전달, 2026-09-21) — "등록돼
        # 있지만 … 등록하세요"는 "이미 등록됨"과 "등록하라"가 한 문장에서 모순됐다.
        # 이 갈래는 커넥터가 이미 등록돼 있고 필수 설정값만 비어 있는 상태라 꼬리를
        # "설정을 완료하세요"로 교정(새 등록이 아니라 기존 등록의 설정 완결).
        "ko": "{stage_label}: {kind} 커넥터는 등록돼 있지만 필수 설정값이 아직 비어 있어요 — 조직 설정 화면에서 설정을 완료하세요.",
        "en": "{stage_label}: a connector supporting kind {kind} is registered but its required configuration is incomplete — complete its settings in organization settings",
    },
    # story #3614 갭(BE, 페드루 PO 確定 2026-09-11) — 폐기(withdrawn, 종결)된 초안
    # submit 거부(409). 새 한글 사용자 문장이라 3796(insight_snapshots.py)과 같은
    # 형으로 처음부터 카탈로그에 등재(BE 한글 사용자 문장 가드 신규 위반 대응).
    "channel_posts.draft_withdrawn": {
        "ko": "폐기된 초안은 다시 상신할 수 없어요 — 새 초안을 만드세요.",
        "en": "A discarded draft can't be resubmitted — create a new draft.",
    },
    # story #3805 CI 정정(2026-09-11, 카디르 실측·페드루 전달) — engagement_items.py
    # PATCH 3자리(휴먼 전용 403·404·422)의 신규 한글 사용자 문장. 처음부터 카탈로그로
    # 등재(#3796/#3614·events.py와 같은 형).
    "engagement_items.not_found": {
        "ko": "반응 항목을 찾을 수 없어요",
        "en": "Engagement item not found",
    },
    "engagement_items.invalid_status": {
        "ko": "알 수 없는 처리 상태예요.",
        "en": "Unknown triage status",
    },
    # story #3806(Phase3·3-2 PR2, 페드루 PO 確定 2026-09-11) — ads_boost 게이트
    # 라우터(app/routers/ads_boost.py)의 5개 사용자 문장. 유나 §절 카드 본문 착지
    # (2026-09-11) — boost의 사람 낱말="홍보"(en Boost), 재승인 409 user_message는
    # 이 레포 다른 재승인류와 동형("예산/기간이 바뀌어 재승인이 필요합니다"류)이나
    # 이 PR엔 재승인 자체가 409를 별도로 내지 않아(201로 그대로 반환·reapproval_
    # required 필드로 신호) 해당 문장은 등재 대상 밖 — 미사용.
    "ads_boost.create_human_only": {
        "ko": "광고 홍보(boost) 요청은 휴먼 멤버만 가능해요(에이전트는 제안만).",
        "en": "Only human members can request an ads boost (agents may only propose).",
    },
    "ads_boost.invalid_schedule": {
        "ko": "시작 시각은 종료 시각보다 빨라야 해요.",
        "en": "The start time must be earlier than the end time.",
    },
    # story #4417 — a boost currency outside the minor-unit table (app/services/currency_minor.py)
    "ads_boost.unknown_currency": {
        "ko": "이 통화로는 홍보를 요청할 수 없어요 — {supported} 중 하나로 요청해 주세요.",
        "en": "Boosts can't be requested in this currency — use one of {supported}.",
    },
    "ads_boost.publication_not_found": {
        "ko": "이 조직에 없는 발행물이에요.",
        "en": "Publication not found in this organization.",
    },
    # 페드루 PO 追加 確定(2026-09-11, PR 3 착수 직전 보완) — ad_connection_id 검증
    # 실패(존재 안 함/타 org/채널 불일치/비활성) 전부 이 한 문장으로 뭉뚱그린다
    # (필드별 원인 노출은 채널연결 구조를 캐는 오라클이 된다, ads_boost.py 예외
    # docstring과 동일 판단).
    "ads_boost.invalid_ad_connection": {
        "ko": "지정한 광고 계정 연결을 쓸 수 없어요 — 이 조직의 활성 Meta 광고 계정 연결인지 확인하세요.",
        "en": "The specified ad account connection can't be used — check that it's an active Meta ads connection in this organization.",
    },
    "ads_boost.approver_role_missing": {
        "ko": "승인할 사람이 지정되지 않았어요 — 승인자 역할을 먼저 두어 주세요.",
        "en": "No one is set up to approve this — please set an approver role first.",
    },
    "ads_boost.budget_exceeds_seal": {
        "ko": "요청 예산이 봉인된 예산({sealed_budget_minor})보다 커요 — 증액은 지원하지 않아요.",
        "en": "The requested budget exceeds the sealed budget ({sealed_budget_minor}) — increasing it is not supported.",
    },
    # story #3806(Phase3·3-2 PR3, 페드루 PO 確定 2026-09-11) — ads_boost 실행·중지·
    # 재개 라우터(app/routers/ads_boost_execution.py)의 사용자 문장. PR 2와 같은
    # 「홍보」(en Boost) 낱말 유지(유나 §절 카드 본문, 2026-09-11 착지).
    "ads_boost.execute_human_only": {
        "ko": "광고 홍보(boost) 실행·중지·재개는 휴먼 멤버만 가능해요.",
        "en": "Only human members can start, pause, or resume an ads boost.",
    },
    "ads_boost.gate_not_found": {
        "ko": "이 조직에 없는 광고 홍보(boost) 건이에요.",
        "en": "Ads boost not found in this organization.",
    },
    # story #4460 — a boost's cancel (drafts · Yuna's copy)
    "ads_boost.cancel_forbidden": {
        "ko": "이 홍보는 요청한 사람이나 관리자만 취소할 수 있어요.",
        "en": "Only the person who requested this promotion or an admin can cancel it.",
    },
    "ads_boost.already_cancelled": {
        "ko": "이미 취소된 홍보예요.",
        "en": "This promotion is already cancelled.",
    },
    "ads_boost.cancel_in_progress": {
        "ko": "이 글의 홍보를 취소하는 중이에요 — 광고가 멈춘 게 확인되면 다시 요청할 수 있어요.",
        "en": "This post's promotion is being cancelled — you can request again once the ad is confirmed paused.",
    },
    "ads_boost.gate_not_approved": {
        "ko": "아직 승인되지 않은 광고 홍보(boost) 건이에요.",
        "en": "This ads boost hasn't been approved yet.",
    },
    "ads_boost.not_started": {
        "ko": "아직 시작하지 않은 광고 홍보(boost) 건이에요.",
        "en": "This ads boost hasn't been started yet.",
    },
    "ads_boost.already_paused": {
        "ko": "이미 중지된 광고 홍보(boost) 건이에요.",
        "en": "This ads boost is already paused.",
    },
    # story #4417 — the spend can't be checked against the budget (another currency · repeated read failures)
    "ads_boost.spend_unreadable_no_resume": {
        "ko": "광고비를 예산과 맞춰 볼 수 없어 멈춘 홍보라 다시 켤 수 없어요.",
        "en": "This boost was paused because its ad spend can't be checked against the budget, so it can't be resumed.",
    },
    # story #4486 (Yuna 04:02Z) — a resume · a start refused because the spend reached the approved total budget this cycle
    "ads_boost.cap_reached_no_resume": {
        "ko": "쓴 광고비가 총예산에 닿아 멈춘 홍보라 다시 켤 수 없어요 — 더 쓰려면 «홍보 취소» 뒤 같은 글로 새로 요청해 주세요.",
        "en": "This promotion stopped when its ad spend reached the total budget, so it can't be switched on again. To spend more, cancel it («Cancel promotion») and request the same post again.",
    },
    "ads_boost.cap_reached_no_start": {
        "ko": "다시 승인돼도 총예산에 닿아 멈춘 홍보는 다시 시작하지 않아요 — 더 쓰려면 «홍보 취소» 뒤 같은 글로 새로 요청해 주세요.",
        "en": "Even with a new approval, a promotion that stopped at its total budget won't start again. To spend more, cancel it («Cancel promotion») and request the same post again.",
    },
    "ads_boost.spend_unreadable_title": {
        "ko": "광고 홍보를 멈췄어요",
        "en": "We paused an ad boost",
    },
    # story #4417 (Qadir 01a0eb71 A) — the ad connection is gone: we can't read the spend and can't pause it at Meta ourselves
    "ads_boost.spend_context_lost_title": {
        "ko": "광고 관리자에서 홍보를 직접 멈춰 주세요",
        "en": "Pause your ad boost in Ads Manager",
    },
    "ads_boost.spend_context_lost_body": {
        "ko": "광고 계정 연결이 끊겨 홍보를 멈출 수 없어요 — 멈추기 전까지 광고비가 계속 나갈 수 있어요. 광고 관리자에서 직접 멈춰 주세요.",
        "en": "The ad account connection is gone, so we can't pause the boost — ad spend may continue until it's paused. Please pause it in Ads Manager.",
    },
    # story #4417 (Yuna 5884175792) — sent while the pause is requested but not in effect yet: never «paused» before it is
    "ads_boost.spend_unreadable_pausing_title": {
        "ko": "광고 홍보를 멈추고 있어요",
        "en": "We're pausing an ad boost",
    },
    "ads_boost.spend_unreadable_pausing_body": {
        "ko": "광고비를 승인한 예산과 맞춰 볼 수 없어 홍보를 멈추고 있어요. 멈추면 더는 광고비가 나가지 않아요.",
        "en": "We couldn't check the ad spend against the approved budget, so we're pausing the boost. Once it's paused, no more ad spend.",
    },
    "ads_boost.spend_unreadable_body": {
        "ko": "광고비를 승인한 예산과 맞춰 볼 수 없어 홍보를 멈췄어요. 더는 광고비가 나가지 않아요.",
        "en": "We couldn't check the ad spend against the approved budget, so we paused the boost. No more ad spend.",
    },
    "ads_boost.not_paused": {
        "ko": "중지 상태가 아닌 광고 홍보(boost) 건이에요.",
        "en": "This ads boost is not paused.",
    },
    "ads_boost.already_running": {
        "ko": "이미 진행 중인 광고 홍보(boost) 건이에요.",
        "en": "This ads boost is already running.",
    },
    # story #3806(Phase3·3-2 PR 12, 페드루 PO 確定 2026-09-11 17:26Z) — 「광고비
    # 다시 수집」 429 rate-limit 문구(comments/refresh와 동형 뜻, 그 파일은 이
    # 가드(#3779) 시행 前 코드라 baseline 잔존 — 여기서 새로 만드는 자리는 처음부터
    # 이 카탈로그를 거친다).
    "ads_boost.spend_refresh_rate_limited": {
        "ko": "{seconds}초 뒤 다시 시도하세요.",
        "en": "Please try again in {seconds} seconds.",
    },
    # story #3813(Phase3·3-4 PR1, 페드루 PO 確定 2026-09-12) — 스티비(Stibee) 연결
    # 생성/자격교체 공용 422 문구. wordpress/webhook 형제(WORDPRESS_FIELDS_REQUIRED·
    # WEBHOOK_FIELDS_REQUIRED)는 이 가드(#3779) 시행 前 baseline 잔존 raw 문자열이라
    # 안 옮기지만, 새 등재는 처음부터 이 카탈로그를 거친다(spend_refresh_rate_limited
    # 키 주석과 동형 판단). 페드루 PO CHANGES(2026-09-12 00:29Z) — 필드명(api_key)이
    # 사람 대상 폼 문구에 그대로 새는 클래스, 자연어 문장으로 정정(합니다체·한자 0).
    "channel_connections.stibee_fields_required": {
        "ko": "스티비 API 키·주소록 ID·발신자 이메일·발신자 이름을 모두 입력해 주세요.",
        "en": "Enter your Stibee API key, address book ID, sender email, and sender name.",
    },
    # story #3813(Phase3·3-4 PR5-a, 페드루 PO 確定 2026-09-12) — 저장 시 auth-check
    # 실호출이 실패(401/403/네트워크)했을 때의 fail-closed 문구. 연결 행 자체를
    # 저장하지 않는다(「가짜 키=초록 Connected」 결함의 처방).
    "channel_connections.stibee_api_key_invalid": {
        "ko": "API 키가 유효하지 않아요 · 스티비 설정에서 다시 발급해 주세요.",
        "en": "Your API key isn't valid — reissue it from your Stibee settings.",
    },
    # story #3813(Phase3·3-4 PR5-a CHANGES, 페드루 PO 確定 2026-09-12) — 스티비가
    # 안 닿는 것(네트워크·타임아웃·5xx)과 키가 틀린 것(스티비가 응답해서 거절)은
    # 사람이 할 일이 다르다(전자=잠시 뒤 재시도, 후자=키 재발급) — 별도 문구.
    "channel_connections.stibee_auth_check_unavailable": {
        "ko": "스티비에 연결할 수 없어요 · 잠시 뒤 다시 시도해 주세요.",
        "en": "Couldn't reach Stibee — please try again in a moment.",
    },
    # story #3816(Phase3·3-6 PR1, 페드루 PO 確定 2026-09-12) — Ghost 연결 생성/자격
    # 교체 공용 422 문구. stibee_fields_required와 동형 관례(처음부터 이 카탈로그를
    # 거친다).
    "channel_connections.ghost_fields_required": {
        "ko": "사이트 주소와 Admin API 키를 모두 입력해 주세요.",
        "en": "Enter your site URL and Admin API key.",
    },
    # story #3816(Phase3·3-6 PR1, 페드루 PO §낱말 확定 2026-09-12 10:46Z) — 저장 시
    # site 검증(GET /ghost/api/admin/site/) 실호출이 실패(4xx·형식 오류)했을 때의
    # fail-closed 문구. PO 明示 — 이 문구는 PR2의 발행 시점 GHOST_AUTH_FAILED(JWT
    # 401→재서명 1회→401)와도 같은 낱말을 쓴다("다시 확인" — stibee의 "다시 발급"과
    # 다른 어조, 지어내지 않고 PO 지정 그대로).
    "channel_connections.ghost_admin_key_invalid": {
        "ko": "Admin API 키가 유효하지 않아요 · Ghost 설정에서 다시 확인해 주세요.",
        "en": "Your Admin API key isn't valid — check it in your Ghost settings.",
    },
    # story #3816 CHANGES 1(페드루 PO 지목 2026-09-12) — site_url 자체가 틀림
    # (오타·Ghost가 아닌 사이트, 흔히 404)은 키 오류와 다른 처방(주소를 고쳐야
    # 풀림)이라 별도 코드·문구.
    "channel_connections.ghost_site_not_found": {
        "ko": "Ghost 사이트를 찾을 수 없어요 · 사이트 주소를 확인해 주세요.",
        "en": "Couldn't find a Ghost site at that address — check the site URL.",
    },
    # story #3816(Phase3·3-6 PR1) — Ghost 사이트가 안 닿는 것(네트워크·타임아웃·5xx)과
    # 키가 틀린 것은 사람이 할 일이 다르다 — stibee_auth_check_unavailable 동형.
    "channel_connections.ghost_site_verify_unavailable": {
        "ko": "Ghost 사이트에 연결할 수 없어요 · 잠시 뒤 다시 시도해 주세요.",
        "en": "Couldn't reach your Ghost site — please try again in a moment.",
    },
    # story #3813(Phase3·3-4 PR2, 페드루 PO 確定 2026-09-12) — 뉴스레터 발송
    # 요청 API 사용자 문구(ads_boost.* 형제와 동형 어조, newsletter_send.py 라우터).
    "newsletter_send.publication_not_found": {
        "ko": "이 조직에 없는 발행물이에요.",
        "en": "Publication not found in this organization.",
    },
    "newsletter_send.invalid_channel": {
        "ko": "이 발행물은 뉴스레터 채널이 아니에요.",
        "en": "This publication is not on a newsletter channel.",
    },
    "newsletter_send.not_published": {
        "ko": "아직 발행(캠페인 생성)이 끝나지 않은 발행물이에요.",
        "en": "This publication hasn't finished being created as a campaign yet.",
    },
    "newsletter_send.approver_role_missing": {
        "ko": "승인할 사람이 지정되지 않았어요 — 승인자 역할을 먼저 두어 주세요.",
        "en": "No one is set up to approve this — please set an approver role first.",
    },
    # story #3813(Phase3·3-4 PR5-b CHANGES, 카디르 실측 2026-09-12 — 가드 #3779
    # FAIL 3건) — command.last_error/예외 메시지가 사람에게 닿는 자리인데 하드코딩
    # 한글 문자열이었다. 코드는 키+파라미터만 넘긴다.
    "newsletter_send.channel_unsupported": {
        "ko": "newsletter_send에 배선되지 않은 채널이에요(channel={channel}).",
        "en": "This channel isn't wired for newsletter_send (channel={channel}).",
    },
    "newsletter_send.connection_unavailable": {
        "ko": "연결·봉인 시각·캠페인 id 중 하나가 없어요.",
        "en": "One of connection, sealed schedule time, or campaign id is missing.",
    },
    "stibee_publish.connection_incomplete": {
        "ko": "stibee 발행에 필요한 제목·주소록 ID·발신자 정보가 없어요.",
        "en": "Missing subject, address book ID, or sender info required to publish to Stibee.",
    },
    # story #3815(Phase3·3-5 PR2, 페드루 PO 낱말 확定 2026-09-12 10:46Z, CHANGES①
    # 2026-09-12 11:34Z 정정) — 코드(YOUTUBE_QUOTA_EXCEEDED)·마커(sandbox:youtube-
    # quota-exceeded)는 그대로. 최초엔 "내일 다시"(상대 표현)로 확定했으나, 리셋
    # 경계가 자정 «시각»이라 다른 시간대 사용자에겐 "내일"이 실제로는 그날 오후
    # 부터라 거짓 — 정적 절대 시각 문장으로 교체(경계 자체가 고정값이라 정적
    # 문자열로 충분·`reset_at` 필드는 여전히 응답에 실어 FE가 필요하면 참고).
    #
    # story #3815(배포 83 픽셀 결함, 페드루 PO 지적 2026-09-12 23:50Z) — 이전엔
    # "매일 오전 9시(한국 시간)"/"00:00 UTC"가 UTC 자정을 전제로 한 문장이었으나
    # 실 YouTube quota는 태평양 시간(America/Los_Angeles, DST 관례 有) 자정에
    # 리셋된다(공개 문서 지식, ⚠️미확認 — channel_adapters.py quota_reset_timezone
    # 필드 주석 참고) — UTC 고정 가정이던 "오전 9시"류 절대 시각 표기는 PDT/PST
    # 전환에 따라 실제로 8시/9시를 오간다는 뜻이라 애초에 정적 절대 시각으로
    # 못 박을 수 없다(그때그때 달라지는 KST 환산 시각을 문구에 하드코딩하면
    # 그 자체가 거짓말이 된다). `{tz_display}`로 시간대 명칭만 표기하고 정확한
    # 순간은 `reset_at` 필드(FE가 필요하면 로컬 시각으로 환산)에 맡긴다 —
    # `{tz_display}`는 라우터가 `youtube_quota.TIMEZONE_DISPLAY_NAMES`에서
    # `reset_timezone`(=채널 어댑터의 `quota_reset_timezone` 선언값, `reset_at`과
    # 같은 소스)으로 조회해 넘긴다(두 곳이 각자 짓지 않는다).
    "channel_posts.youtube_usage_exceeded": {
        "ko": "오늘 YouTube 사용량을 다 썼어요 — 사용량은 매일 {tz_display} 자정에 초기화돼요(플랫폼 공유 한도).",
        "en": "Today's YouTube usage limit has been reached — it resets daily at midnight {tz_display} (shared platform-wide limit).",
    },
    # story #3815(Phase3·3-5, 미르코 PR4 그라운딩 발견 → 페드루 PO 지적 2026-09-12
    # 14:37Z) — `_validate_youtube_metadata`가 던지는 `ChannelYouTubeMetadataError`
    # 를 라우터 어디서도 안 잡아 사용자에게 코드 없는 500이 나가던 실 결함. 이
    # 문장은 4필드(title/tags/categoryId/privacyStatus) 중 어느 게 틀렸는지
    # 구체적으로 말하지 않는다(field/reason은 detail의 별도 키로 실림, 문장 자체는
    # 그 4필드 전체를 가리키는 안내).
    # story #4264(유나 4632 · PO 처방) — «나갔는지 모름»(needs_check)으로 멈춘 발행에 다른 길로 새 발행이 들어왔을 때. 일어난 것
    # («보내지 않았다»)을 먼저, 다음 행동(확인 → «확인했어요 · 다시 시도»)을 뒤에.
    "channel_posts.publish_needs_check": {
        "ko": "채널에 이미 나갔을 수 있어서 다시 보내지 않았어요 — 채널에서 확인한 뒤 «확인했어요 · 다시 시도»로 보내 주세요.",
        "en": "Not sent again — this may already be on the channel. Check there, then use \"Checked · retry\".",
    },
    "channel_posts.youtube_metadata_invalid": {
        "ko": "YouTube 제목·태그·카테고리·공개 범위 값을 확인해 주세요.",
        "en": "Check the YouTube title, tags, category, and privacy values.",
    },
    # story #4336(PO P2) — 발행 전 검사의 이어쓰기 실패(요청 422 · 워커가 남긴 본문 공용). 넘침 문장은 편집 화면
    # `channelPostsThreadOverCap`과 같은 낱말.
    "channel_posts.thread_unsupported": {
        "ko": "이 채널은 이어쓰기를 지원하지 않아요.",
        "en": "This channel doesn't support continuation segments.",
    },
    "channel_posts.thread_over_cap": {
        "ko": "이 채널은 이어쓰기를 최대 {max}건까지 지원해요.",
        "en": "Up to {max} continuation segments on this channel.",
    },
    "channel_posts.thread_segment_too_long": {
        "ko": "{segment}번째 이어쓰기가 {max}자 한도를 넘어요(지금 {current}자).",
        "en": "Continuation {segment} is over the {max}-character limit (now {current}).",
    },
    # story #3821(customer-zero 실측, 페드루 PO 확定 2026-09-13, PR B) —
    # approval_delivery.py::dispatch_approval_request_cards의 스레드 답글 문구.
    # 그 파일 자신은 EXEMPT_FILES 대상이 아니라(verify_no_new_korean_user_
    # strings.py) 새 한글 리터럴을 직접 못 심는다 — 이 신규 문구만 이 카탈로그를
    # 경유한다(그 파일의 기존 문구들, 예: "'{title}' 결재 요청"은 그 가드 도입
    # 前부터 있던 grandfather 항목이라 무변경). 이 소비처는 locale 협상이 없는
    # 내부 시스템 챗 메시지라 항상 "ko"로만 호출한다 — en 값은 가드 1(ko/en 키
    # 짝 무결성) 충족용.
    "approval_delivery.reopen_reply": {
        "ko": "다시 결재가 필요해요",
        "en": "Re-approval is needed",
    },
    # story #4042(evidence.py::_validate_and_normalize_evidence_payload, kind fail-closed
    # 화이트리스트) — 신규 코드라 verify_no_new_korean_user_strings.py 대상, EXEMPT_FILES가
    # 아닌 evidence.py 자신에 리터럴로 못 심어 이 카탈로그를 경유한다.
    "evidence.kind_unregistered": {
        "ko": "payload.kind={kind}는 등재되지 않은 kind예요 — 허용: {allowed}.",
        "en": "payload.kind={kind} is not a registered kind — allowed: {allowed}.",
    },
    # story #4294(PO 05:01Z) — 기간 질의의 오프셋 없는 일시는 해석을 지어내지 않고 거절한다(`app/core/datetime_query.py`).
    "common.datetime_offset_required": {
        "ko": "{param}에 시간대를 붙여 주세요 — 예: 2020-01-01T00:00:00Z 또는 2020-01-01T09:00:00+09:00.",
        "en": "Add a timezone offset to {param} — e.g. 2020-01-01T00:00:00Z or 2020-01-01T09:00:00+09:00.",
    },
    "evidence.kind_type_mismatch": {
        "ko": "payload.kind={kind}는 type={expected_type}로 실려야 해요 (받은 type={received_type}).",
        "en": "payload.kind={kind} must be sent with type={expected_type} (received type={received_type}).",
    },
    # story 5034 (C4) — the text a card message carries (the web draws the CARD; this line is what an agent reading the room through MCP, or a notification, sees). `{kind}` is the kind's own word below.
    # story 5061 (K1) — the last line of the words that stand for a blocks message (the web draws the BLOCKS; this is what an agent reading the room through MCP, a notification and an older web see)
    "chat_blocks.summary_count": {"ko": "카드 블록 {n}개", "en": "{n} blocks"},
    # story 5066 (K5): the chat PRESETS (services/chat_presets.py) — the card's name (what a person sees) and the words a form adds itself. Words come from the vocabulary table (doc 채팅 카드 낱말 표 v1).
    "chat_presets.title.progress_report": {"ko": "진행 보고", "en": "Progress report"},
    "chat_presets.title.pull_request": {"ko": "PR", "en": "Pull request"},
    "chat_presets.title.decision_request": {"ko": "결정 요청", "en": "Decision request"},
    "chat_presets.reason_prefix": {"ko": "이유: ", "en": "Reason: "},
    "chat_presets.meanwhile": {"ko": "그동안 진행하는 작업", "en": "Meanwhile"},
    "chat_presets.title.status_report": {"ko": "상태 보고", "en": "Status update"},
    "chat_presets.title.task_request": {"ko": "작업 요청", "en": "Task request"},
    "chat_presets.title.done_handoff": {"ko": "완료 · 인계", "en": "Done · Handoff"},
    "chat_presets.title.story_closed": {"ko": "스토리 완료", "en": "Story closed"},
    "chat_presets.title.handoff": {"ko": "인계", "en": "Handoff"},
    "chat_presets.title.standup": {"ko": "스탠드업", "en": "Standup"},
    "chat_presets.title.decision_made": {"ko": "결정 사항", "en": "Decision"},
    "chat_presets.title.ci_result": {"ko": "CI · 테스트 결과", "en": "CI · Test results"},
    "chat_presets.title.review_result": {"ko": "리뷰 결과", "en": "Review result"},
    "chat_presets.title.deployment": {"ko": "배포", "en": "Deployment"},
    "chat_presets.title.mutation_test": {"ko": "변이 테스트", "en": "Mutation test"},
    "chat_presets.title.metrics": {"ko": "지표", "en": "Metrics"},
    "chat_presets.title.measurement": {"ko": "측정 결과", "en": "Measurement"},
    "chat_presets.title.comparison_table": {"ko": "비교표", "en": "Comparison table"},
    "chat_presets.title.chart": {"ko": "차트", "en": "Chart"},
    "chat_presets.title.blocked": {"ko": "진행 막힘", "en": "Blocked"},
    "chat_presets.title.incident": {"ko": "오류 · 장애", "en": "Error · Incident"},
    "chat_presets.title.correction": {"ko": "정정", "en": "Correction"},
    "chat_presets.title.announcement": {"ko": "공지", "en": "Announcement"},
    "chat_presets.title.event": {"ko": "일정 · 회의", "en": "Event · Meeting"},
    "chat_presets.target": {"ko": "대상", "en": "Target"},
    "chat_presets.commit": {"ko": "커밋", "en": "Commit"},
    "chat_presets.branch": {"ko": "브랜치", "en": "Branch"},
    "chat_presets.goal": {"ko": "목표", "en": "Goal"},
    "chat_presets.scope": {"ko": "범위", "en": "Scope"},
    "chat_presets.done_when": {"ko": "완료 기준", "en": "Done when"},
    "chat_presets.evidence_prefix": {"ko": "근거: ", "en": "Evidence: "},
    "chat_presets.assumption_prefix": {"ko": "추정(미확인): ", "en": "Assumption (unverified): "},
    "chat_presets.finding_prefix": {"ko": "발견: ", "en": "Finding: "},
    "chat_presets.done_work": {"ko": "완료한 작업", "en": "Done"},
    "chat_presets.result": {"ko": "결과", "en": "Result"},
    "chat_presets.limits": {"ko": "제한 사항", "en": "Limits"},
    "chat_presets.from": {"ko": "보내는 사람", "en": "From"},
    "chat_presets.to": {"ko": "받는 사람", "en": "To"},
    "chat_presets.handing_prefix": {"ko": "인계 내용: ", "en": "Handing over: "},
    "chat_presets.note": {"ko": "주의", "en": "Note"},
    "chat_presets.question": {"ko": "질문", "en": "Question"},
    "chat_presets.choice": {"ko": "선택", "en": "Choice"},
    "chat_presets.condition": {"ko": "조건", "en": "Condition"},
    "chat_presets.out_of_scope": {"ko": "범위 제외", "en": "Out of scope"},
    "chat_presets.cause_type": {"ko": "원인 유형", "en": "Cause type"},
    "chat_presets.environment": {"ko": "환경", "en": "Environment"},
    "chat_presets.version": {"ko": "버전", "en": "Version"},
    "chat_presets.measured": {"ko": "측정 대상", "en": "Measured"},
    "chat_presets.impact": {"ko": "영향", "en": "Impact"},
    "chat_presets.occurred_at": {"ko": "발생 시각", "en": "Time"},
    "chat_presets.owner": {"ko": "담당", "en": "Owner"},
    "chat_presets.blocked_on": {"ko": "막힌 일", "en": "Blocked on"},
    "chat_presets.waiting_on": {"ko": "기다리는 사람", "en": "Waiting on"},
    "chat_presets.since": {"ko": "언제부터", "en": "Since"},
    "chat_presets.needs_prefix": {"ko": "해결에 필요한 것: ", "en": "What unblocks this: "},
    "chat_presets.before": {"ko": "정정 전", "en": "Before"},
    "chat_presets.after": {"ko": "정정 후", "en": "After"},
    "chat_presets.when": {"ko": "일시", "en": "When"},
    "chat_presets.where": {"ko": "장소", "en": "Where"},
    "chat_presets.attendees": {"ko": "참석자", "en": "Attendees"},
    "chat_presets.col_person": {"ko": "사람", "en": "Person"},
    "chat_presets.col_yesterday": {"ko": "어제", "en": "Yesterday"},
    "chat_presets.col_today": {"ko": "오늘", "en": "Today"},
    "chat_presets.col_blocker": {"ko": "막힘", "en": "Blocked"},
    "chat_presets.col_mutant": {"ko": "변이", "en": "Mutant"},
    "chat_presets.col_result": {"ko": "결과", "en": "Result"},
    # story 5062 (K2) — the line a PERSON's press on a card leaves in the room (what the agent that sent the card receives: who · which · among what)
    "chat_blocks.answered_choice": {"ko": "{name}님의 선택: {label} (선택지: {options})", "en": "{name} chose: {label} (options: {options})"},
    "chat_blocks.answered_action": {"ko": "{name}님이 단추를 눌렀어요: {label} (단추: {options})", "en": "{name} pressed: {label} (buttons: {options})"},
    # story 5242 — the `form` card: what it says it asks · the line a SENT form leaves in the room (the words are cut short: the whole values are in `metadata.block_answer.values`)
    "chat_blocks.form_asks": {"ko": "입력 요청", "en": "Input asked"},
    "chat_blocks.answered_form": {"ko": "{name}님이 입력을 보냈어요 — {summary}", "en": "{name} sent the input — {summary}"},
    "chat_blocks.form_yes": {"ko": "예", "en": "yes"},
    "chat_blocks.form_no": {"ko": "아니요", "en": "no"},
    "chat_blocks.someone": {"ko": "누군가", "en": "Someone"},  # (a person whose display name is not known: the line still says it was a person)
    "chat_blocks.answered_decision": {"ko": "'{question}' — {name}님의 선택: {label}", "en": "'{question}' — {name} chose: {label}"},
    "chat_blocks.answered_decision_note": {"ko": "덧붙인 말: {note}", "en": "Note: {note}"},
    "chat_blocks.answered_question": {"ko": "질문: {question}", "en": "Question: {question}"},
    "chat_card.text_shown": {"ko": "{kind} 카드", "en": "A {kind} card"},
    "chat_card.text_refused": {"ko": "볼 수 없는 {kind} 카드", "en": "A {kind} card that could not be shown"},
    "chat_card.kind.story": {"ko": "스토리", "en": "story"},  # (the vocabulary table: 장 → 스토리 — this word reaches a room list preview and a notification)
    "chat_card.kind.epic": {"ko": "에픽", "en": "epic"},
    "chat_card.kind.task": {"ko": "태스크", "en": "task"},
    "chat_card.kind.sprint": {"ko": "스프린트", "en": "sprint"},
    "chat_card.kind.doc": {"ko": "문서", "en": "doc"},
    "chat_card.kind.artifact": {"ko": "산출물", "en": "artifact"},
    "chat_card.kind.hypothesis": {"ko": "가설", "en": "hypothesis"},
    "chat_card.kind.evidence": {"ko": "증거", "en": "evidence"},
    "chat_card.kind.kanban": {"ko": "스프린트 칸반", "en": "sprint board"},
    "chat_card.kind.deploy": {"ko": "프로젝트 소속", "en": "project membership"},
    # story 5041 (C0b) — an agent asked for something a person must press: the card's words (the SERVER writes them — never the agent) and the reply the agent reads.
    "agent_action.what.story_delete": {"ko": "스토리 «{target}» 삭제", "en": "Delete story «{target}»"},
    "agent_action.what.task_delete": {"ko": "태스크 «{target}» 삭제", "en": "Delete task «{target}»"},
    "agent_action.what.goal_delete": {"ko": "목표 «{target}» 삭제", "en": "Delete goal «{target}»"},
    "agent_action.what.doc_delete": {"ko": "문서 «{target}» 삭제", "en": "Delete doc «{target}»"},
    "agent_action.what.sprint_delete": {"ko": "스프린트 «{target}» 삭제", "en": "Delete sprint «{target}»"},
    "agent_action.what.sprint_close": {"ko": "스프린트 «{target}» 닫기", "en": "Close sprint «{target}»"},
    "agent_action.what.meeting_delete": {"ko": "회의 «{target}» 삭제", "en": "Delete meeting «{target}»"},
    "agent_action.what.reward_give": {"ko": "보상 지급 — {target}", "en": "Give a reward — {target}"},
    "agent_action.what.spec_pin_delete": {"ko": "스펙 핀 삭제 — {target}", "en": "Delete spec pin — {target}"},
    "agent_action.what.content_rules_update": {"ko": "콘텐츠 규칙 저장 — {target}", "en": "Save the content rules — {target}"},
    "agent_action.what.agent_run_profile_update": {"ko": "에이전트 실행 설정 바꾸기 — {target}", "en": "Change an agent's run settings — {target}"},
    "agent_action.what.desktop_computer_disconnect": {"ko": "컴퓨터 «{target}» 연결 해제", "en": "Disconnect the computer «{target}»"},
    "agent_action.what.desktop_setup_disconnect": {"ko": "데스크톱 연결 «{target}» 해제", "en": "Disconnect the desktop link «{target}»"},
    "agent_action.what.agent_run_cancel": {"ko": "에이전트 실행 중지 요청 — {target}", "en": "Ask to stop an agent's run — {target}"},
    "agent_action.what.event_publish_human_only": {"ko": "사람 전용 이벤트 발행 — {target}", "en": "Publish a people-only event — {target}"},
    "agent_action.what.org_delete": {"ko": "조직 삭제 — {target}", "en": "Delete the organization — {target}"},
    "agent_action.what.project_delete": {"ko": "프로젝트 삭제 — {target}", "en": "Delete the project — {target}"},
    "agent_action.deletion_counts_org": {"ko": "«{name}» — 조직을 닫음: 접근 · 키 · 공개 링크 · 채널 토큰이 무효가 돼요 · 프로젝트 {projects}개 · 스토리 {stories}개 · 대화 {conversations}개의 자료는 지워지지 않아요", "en": "«{name}» — the organization is closed: access, keys, public links and channel tokens stop working · the data of {projects} projects · {stories} stories · {conversations} conversations stays"},
    "agent_action.deletion_counts_project": {"ko": "«{name}» · 스토리 {stories}개 · 할 일 {tasks}개 · 문서 · 스프린트 · 설정까지 이 프로젝트의 자료를 모두 지워요 · 활동 · 감사 · 실행 기록과 대화 {conversations}개는 남아요(프로젝트 없는 방으로)", "en": "«{name}» · deletes its {stories} stories, {tasks} tasks, documents, sprints and settings · activity, audit and run records and {conversations} conversations stay (as rooms with no project)"},
    "agent_action.what.goal_activate": {"ko": "목표 시작(활성화) — {target}", "en": "Activate the goal — {target}"},
    "agent_action.what.hypothesis_guided_create": {"ko": "가설 만들고 측정 시작 — {target}", "en": "Create a hypothesis and start measuring — {target}"},
    "agent_action.what.ads_boost_request": {"ko": "광고 부스트 요청 — {target}", "en": "Request an ads boost — {target}"},
    "agent_action.what.ads_boost_start": {"ko": "광고 부스트 시작 — {target}", "en": "Start the ads boost — {target}"},
    "agent_action.what.ads_boost_adopt": {"ko": "광고 계정에 이미 있는 캠페인 연결 — {target}", "en": "Adopt the campaign already in the ad account — {target}"},
    "agent_action.what.ads_boost_resume": {"ko": "광고 부스트 다시 켜기 — {target}", "en": "Resume the ads boost — {target}"},
    "agent_action.what.ads_boost_cancel": {"ko": "광고 부스트 취소 — {target}", "en": "Cancel the ads boost — {target}"},
    "agent_action.what.channel_post_publish": {"ko": "채널 글 발행 — {target}", "en": "Publish the channel post — {target}"},
    "agent_action.what.channel_post_cancel_scheduled": {"ko": "예약한 채널 글 발행 취소 — {target}", "en": "Cancel the scheduled channel post — {target}"},
    "agent_action.what.channel_post_unpublish": {"ko": "발행한 채널 글 회수(채널에서 지움) — {target}", "en": "Take the channel post down (deletes it on the channel) — {target}"},
    "agent_action.what.publication_retry": {"ko": "멈춘 발행 다시 시도 — {target}", "en": "Retry a stopped publication — {target}"},
    "agent_action.what.site_post_publish": {"ko": "사이트 글 공개 — {target}", "en": "Publish the site post — {target}"},
    "agent_action.what.site_post_publish_draft": {"ko": "사이트 글 초안 공개 — {target}", "en": "Publish the site post draft — {target}"},
    "agent_action.what.site_post_unpublish": {"ko": "공개한 사이트 글 비공개로 — {target}", "en": "Unpublish the site post — {target}"},
    "agent_action.card_text": {"ko": "{what} — 승인 요청 · 요청한 에이전트: {agent}", "en": "{what} — approval requested · asked by the agent: {agent}"},
    "agent_action.prompt.irreversible": {"ko": "되돌릴 수 없어요. 누르면 누른 분의 이름과 권한으로 바로 실행돼요.", "en": "This cannot be undone. Pressing runs it right away, in your name and with your rights."},
    "agent_action.prompt.partly": {"ko": "일부는 되돌릴 수 없어요. 누르면 누른 분의 이름과 권한으로 바로 실행돼요.", "en": "Part of this cannot be undone. Pressing runs it right away, in your name and with your rights."},
    "agent_action.reply_pending": {"ko": "승인 카드를 올렸어요 · 누가 누르면 실행돼요 (요청 {request_id}, {hours}시간 안에 안 눌리면 거절로 닫혀요)", "en": "An approval card is up — it runs when someone presses it (request {request_id}; it closes as a refusal if nobody presses within {hours} hours)"},
    "agent_action.reply_no_card": {"ko": "승인 요청은 남겼지만 카드를 받을 사람을 찾지 못했어요 (요청 {request_id}) — 사람에게 직접 알려 주세요", "en": "The approval request is saved, but nobody could be found to receive the card (request {request_id}) — tell a person yourself"},
    "agent_action.screen.prompt": {"ko": "이 일은 사람이 화면에서 직접 해야 해요. 아래에서 화면을 열어 주세요.", "en": "A person does this on the screen themselves. Open the screen below."},
    "agent_action.screen.channel_connections": {"ko": "채널 연결은 화면에서 직접 해요", "en": "Connect channels on the screen yourself"},
    "agent_action.screen.generation_connectors": {"ko": "생성 커넥터는 화면에서 직접 설정해요", "en": "Set up generation connectors on the screen yourself"},
    "agent_action.screen.desktop_setups": {"ko": "데스크톱 연결은 화면에서 직접 확인해요", "en": "Check desktop connections on the screen yourself"},
    "agent_retire.reactivate_refused": {"ko": "이 에이전트는 정리돼서 다시 켤 수 없어요 · 새로 만들어 주세요", "en": "This agent was retired and can't be turned back on — please create a new one"},
    # story 5121 — the bell's titles that carry a person's or agent's name (the writers and the read-time rebuild in `services/live_names.py` both read these: one text, one place)
    "notification.title.mention": {"ko": "{name}님이 나를 멘션했어요", "en": "{name} mentioned you"},
    "notification.title.new_message": {"ko": "{name}님의 새 메시지", "en": "New message from {name}"},
    "notification.title.agent_joined": {"ko": "새 에이전트 합류: {name}", "en": "New agent joined: {name}"},
    # story 5122 — what is said after the name of an agent a person deleted, wherever its name is read: «{name} ({this})»
    "member.retired_agent_suffix": {"ko": "지운 에이전트", "en": "deleted agent"},
    "agent_action.blocked": {"ko": "이 동작은 사용자 설정으로 막혀 있어요 — 에이전트는 할 수 없어요.", "en": "This action is blocked by the user's setting — an agent cannot do it."},
    "agent_action.result.approved": {"ko": "승인되어 실행했어요 — {what}", "en": "Approved and done — {what}"},
    "agent_action.result.rejected": {"ko": "거절됐어요 — {what}", "en": "Refused — {what}"},
    "agent_action.result.expired": {"ko": "아무도 누르지 않아 거절로 닫혔어요 — {what}", "en": "Nobody pressed it in time, so it closed as a refusal — {what}"},
    "agent_action.result.failed": {"ko": "승인됐지만 실행하지 못했어요 — {what} ({reason})", "en": "Approved, but it could not be done — {what} ({reason})"},
    "agent_action.result.changed": {"ko": "그새 바뀌어서 실행하지 않았어요 — {what} ({reason})", "en": "It changed in the meantime, so nothing was done — {what} ({reason})"},
    "agent_action.target.goal_with_stories": {"ko": "{title} (안의 스토리 {n}개도 함께 지워져요)", "en": "{title} (its {n} stories go with it)"},
    "agent_action.result.unfinished": {"ko": "눌렀지만 끝나지 않았어요 — {what}. 다시 누르면 이어서 처리해요(같은 요청은 두 번 처리되지 않아요)", "en": "It was pressed but did not finish — {what}. Pressing again continues it (the same request is never done twice)"},
    "ai.not_connected": {"ko": "이 서버에는 AI가 연결되어 있지 않아요", "en": "No AI is connected to this server"},
}


def t(key: str, locale: str, **params: object) -> str:
    """카탈로그 조회 + 렌더. `locale`은 이미 resolve_locale_from_request()를 거친 plain str이어야
    한다(이 함수 자신은 로케일을 재해석하지 않음 — 이중 해석 금지, SSOT는 Phase C 쪽 하나)."""
    entry = _CATALOG.get(key)
    if entry is None:
        # 개발자 대상 내부 에러(사용자 비노출) — 영문 고정: 1층 가드(verify_no_new_korean_
        # user_strings.py)가 app/ 전체를 한글 리터럴로 스캔하므로, 이 모듈 자신의 진단
        # 메시지에 한글을 쓰면 그 가드에 스스로 걸린다(2026-09-10 실측으로 발견).
        raise UnknownMessageKeyError(
            f"i18n_catalog: unregistered key {key!r} — register both ko/en in _CATALOG first."
        )
    resolved_locale = resolve_locale(locale)
    template = entry.get(resolved_locale, entry[resolved_locale])  # KeyError면 가드1 위반 신호
    return template.format(**params) if params else template


class MessageCatalog:
    """테스트 전용 접근자 — `_CATALOG`를 직접 import하지 않고 가드 테스트가 이 클래스를 통해서만
    검사하게 해, 카탈로그 내부 구조가 바뀌어도 가드 테스트 파일이 안 흔들리게 한다."""

    @staticmethod
    def keys() -> frozenset[str]:
        return frozenset(_CATALOG.keys())

    @staticmethod
    def locales_for(key: str) -> frozenset[str]:
        return frozenset(_CATALOG[key].keys())

    @staticmethod
    def all_entries() -> dict[str, dict[str, str]]:
        return {k: dict(v) for k, v in _CATALOG.items()}


assert set(SUPPORTED_LOCALES) == {"ko", "en"}, (
    "i18n_catalog assumes SUPPORTED_LOCALES is exactly {ko,en} — if Phase C ever adds a "
    "locale, this module's guard-1 logic must be updated too (would silently drift otherwise)."
)
