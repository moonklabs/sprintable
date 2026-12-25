'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { hasNoVisibleText, remarkStripHtmlComments, stripHtmlCommentsFromPlainText } from '@/lib/remark-strip-html-comments';
import { Check, Copy, MessageSquare, MessageSquareReply, MoreHorizontal } from 'lucide-react';
import { Card } from '@/components/ds/card';
import { Chip } from '@/components/ds/chip';
import { Icon } from '@/components/ds/icon';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ds/dialog';
import { ViewerDate } from '@/components/viewer-time-zone';
import { VIEWER_TIME_OPTIONS } from '@/lib/viewer-time-zone';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import { AgentIdentity } from '@/components/ui/agent-identity';
import { Button } from '@/components/ui/button';
import { commandArgs, commandName, dequoteLiteral, isCommand } from '@/lib/command-classifier';
import { copyTextSafely } from '@/lib/clipboard';
import { selectionCopyHtml, selectionCopyText } from './selection-copy-text';
import { EmbedCard, EntityChip, getEntityHref } from '@/components/chat/embed-card';
import { parseEntityRef } from '@/components/chat/entity-ref';
import { isGhostReference, resolveEmbedDecision } from '@/components/chat/embed-renderer';
import type { EntityStatusFetchState } from '@/components/chat/entity-status-labels';
import { AssetEmbedCard } from '@/components/chat/asset-embed-card';
import { getFileIcon } from '@/lib/file-icon';
import { AttachmentImage } from './attachment-image';
import { AttachmentMedia } from './attachment-media';
import { AttachmentFile } from './attachment-file';
import { ImageLightbox, type LightboxItem } from './image-lightbox';
import type { ReadingPanelTarget } from './reading-panel';
import { MessageContextMenu, type CiteAction } from './message-context-menu';
import { ImageActionsHost, type PressedImage } from './image-actions-host';
import { SenderProfilePopover } from './sender-profile-popover';
import { type PresenceStatus } from './presence-dot';
import { Avatar } from '@/components/shared/avatar';
import { ReferenceSuggestionRow } from './reference-suggestion-row';
import { IntentSuggestionCard } from './intent-suggestion-card';
import { parseHitlRequest } from '@/lib/hitl-classifier';
import { WithheldDeliveryLine } from './withheld-delivery-line';
import { DeliveryDecisionLine } from './delivery-decision-line';
import { DeliveryTimingLine } from './delivery-timing';
import { HitlApprovalCard, type HitlAnswer } from './hitl-approval-card';
import { ApprovalRequestCard, type CardState } from './approval-request-card';
import { ChatCard } from './cards/card-catalog';
import { ChatBlocks } from './blocks/chat-blocks';
import { CorrectionLines } from './correction-lines';
import { parseBlocks } from './blocks/parse-blocks';
import { parseUnderRefs, UnderRefsCard } from './blocks/under-refs-card';
import { parseBlockAnswers } from '@/lib/chat-block-answers';
import { parseCardRef } from './cards/card-kinds';

// story 5228 — on the chat-only screen a message card is drawn only when it is a story's or a document's AND not a refused one (a `refused_for` card asks for the team members' names — rows the table does not carry)
const chatOnlyCardIsReadable = (card: unknown): boolean => {
  const ref = parseCardRef(card);
  return ref !== null && !ref.refusedFor && chatOnlyCardReadable(ref.kind);
};
import { EventBlockCard, isMachineEventContent } from './event-block-card';
import { EventTextFallback } from './event-text-fallback';
import { parseBlockTemplate, type EventDefinitionSummary } from '@/lib/block-template';
import { dropGroupsCoveredByCard, segmentMessageContent } from './message-segments';
import { classifyChatHref, HAS_MENTION_RE, MENTION_RE, splitPlainUrls } from './chat-link-rules';
import { EmbedGroup } from './embed-group';
import { toEmbedCardOpenPanel } from './embed-card-open-panel-adapter';
import { ReportMessageSummary } from './report-message-summary';
import { ServerCommandResultCard } from './server-command-result-card';
import { useFlatHref } from '@/hooks/use-flat-href';
import { chatOnlyCardReadable, useChatOnlyScreen } from '@/lib/chat-only-screen';
import { InsideLink, PictureAsLink } from './picture-as-link';
import { pictureAddress } from '@/lib/picture-address';
import { OnMainComputerLine } from './on-main-computer-line';
import { ReceivedFile } from './received-file';
import { LAYER } from '@/components/ds/layers';
import { isSystemPublisher } from '@/lib/runtime-capabilities';

interface ChatBubbleProps {
  message: ChatMessage;
  isMine: boolean;
  /** story 4887 (UI-4 screen PR · the approved thread) — a PLAIN ROW: left-aligned, no bubble, full width — every sender reads like an agent does in the room (name · time, then the text on the page). Used by the thread panel; `isMine` still decides what a person may do with the message. */
  plainRow?: boolean;
  isGrouped?: boolean;
  /** [SID:4311 PR 3] 목록이 actorRowLabels로 지은 발신자 라벨(같은 이름 둘이면 «· ID 앞 8자») — 머리글자 · 아바타는 원래 이름. */
  senderLabel?: string;
  /** story 5032 (C2) — a room member's name by id, for the sender's «→ @○○에게만 전달» line (the room's participants; absent = no names) */
  deliveryNameOf?: (memberId: string) => string | undefined;
  onOpenThread?: (message: ChatMessage) => void;
  /** the context menu's «답글 달기» where there is no reply button to draw — a message INSIDE a thread (its replies are flat: «reply» means «write in this thread»). Never draws a button. */
  onMenuReply?: (message: ChatMessage) => void;
  onDelete?: (messageId: string) => void;
  /** story 5066 (K5c-3) — go to another message of this room (the correction lines' buttons: «수정본 보기» · «이전 메시지»). Absent = the lines show their words only. */
  onGoToMessage?: (messageId: string) => void;
  /** story #2349 — 생략하면(undefined) 컨텍스트 메뉴에 「사용자 차단」 항목 자체가 안 뜬다
   * (자기 메시지엔 호출부가 안 넘긴다). 실제 차단 확認/API 호출은 호출부(ChatView) 몫 —
   * 여기는 의도만 위로 전달한다. */
  onBlockUser?: () => void;
  // 1aeecdde P2: 2축 presence — 연결(dot) + 활동(working ring). 에이전트 sender만 적용.
  presenceStatus?: PresenceStatus | null;
  isWorking?: boolean;
  // Deeplink (ade2d6d5): 딥링크 진입 시 일시 하이라이트(ring). 토큰 기반·테마 인지.
  highlight?: boolean;
  /** story #2283: 참조 후보(#번호·#슬러그) 해소 스코프. 없으면 그 확인 UI가 시도를 안 한다. */
  projectId?: string;
  /** story #2265(C-7) — 대화 인용(proof) 범위 선택 배선. 셋 다 생략하면(undefined) 기존
   * 렌더와 완전히 동일하다 — 진입점(citeAction)을 호출부가 아직 안 넘기는 한 이 기능은
   * 사용자에게 안 보인다("짓되 안 켜는다", PO 지시 2026-07-29). */
  isCiteAnchor?: boolean;
  isCiteInRange?: boolean;
  citeAction?: CiteAction;
  /** story #2262 AC2 PR② — chat-view.tsx가 배치조회한 「타입:id → 상태」 캐시(대화 전체
   * 메시지에 걸쳐 하나만 존재 — 같은 엔티티를 여러 메시지가 참조해도 fetch는 타입당 1회).
   * 생략하면(undefined) `EntityChip`이 기존처럼 `{kind:'loading'}`으로 안전 폴백한다. */
  entityStatusByKey?: Record<string, EntityStatusFetchState>;
  /** story #2572 — 이 메시지가 HITL 승인요청이고 이미 답이 관측됐으면(다른 기기 포함) 전달.
   * chat-view.tsx가 전체 messages를 훑어 계산한다(이 컴포넌트는 단일 메시지만 봄). */
  hitlAnswer?: HitlAnswer | null;
  /** story #2572 AC2 — 카드의 허용/거부 클릭이 규약 메시지(「allow」/「deny <사유>」)를 human
   * 발신으로 게시하는 기존 전송 경로(handleSend) 그대로 재사용. 생략하면(undefined) 카드
   * 자체가 안 뜬다(일반 텍스트로 폴백) — 호출부가 아직 안 넘기는 화면에서 깨진 카드가
   * 뜨지 않게 하는 안전장치. */
  onRespondHitl?: (content: string) => Promise<void>;
  /** story #2637 — chat-view.tsx가 대화당 1회 배치조회한 event_definitions 카탈로그(entityStatusByKey와
   * 동일 패턴). 생략하면(undefined) 이벤트 메시지도 BE 제네릭 폴백 텍스트로 안전하게 그려진다. */
  eventDefinitionsByKey?: Record<string, EventDefinitionSummary> | null;
  /** story #5ace2e84 — chat-view.tsx가 대화 단위로 배치조회한 gate_id→상태 캐시(entityStatusByKey와
   * 동일 물려받기 패턴, use-gate-batch.ts). ApprovalRequestCard에 맵 «전체»를 그대로 넘긴다
   * (단건 lookup을 여기서 미리 뽑지 않는다 — 그러면 "항목 없음"과 "맵 자체가 없음"이
   * undefined 하나로 뭉개져 첫 마운트 레이스가 재발한다, approval-request-card.tsx의
   * gateByKey prop 문서 참고). 생략하면(undefined) 카드가 기존처럼 개별 fetch로 안전 폴백
   * (회귀 0). */
  gateByKey?: Record<string, CardState>;
  /** story #2766(레인 A) — ChatView가 물려주면 doc 임베드 미리보기·비-이미지 첨부 클릭이
   * 중앙 모달/새 탭 대신 우측 ReadingPanel을 연다. 생략하면(undefined, ThreadPanel 등 아직
   * 안 물려주는 호출부) 기존 동작(모달·window.open) 그대로 — 회귀 없음. */
  onOpenReadingPanel?: (target: ReadingPanelTarget) => void;
  /** story #92f00dc4(doc exec-command-final-spec-92f00dc4 §🎯) — 모호 후보 클릭 콜백(입력창
   * 채움, 즉시 집행 아님). ChatView가 ChatInput의 prefillCommand 상태로 연결한다. 생략하면
   * (undefined) 후보 버튼이 비활성 상태로만 뜬다(기능 저하, 에러 아님). */
  onFillComposer?: (text: string) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  /** story 4855 — the text the person had selected in this message when the menu opened ('' = none). */
  selectedText?: string;
  /** story 5073 — the picture the right-click landed on (copy · save of THAT picture lead the menu); absent = a right-click anywhere else in the message */
  image?: PressedImage;
}

// story #2671 — EmbedCard(ME-S5 원조 카드 렌더)가 실 렌더 경로에 미배선이던 것을 여기서
// 되살린다: 문단이 참조 링크 «하나뿐»(다른 텍스트 0)이면 인라인 EntityChip 대신 카드로
// 그린다 — Slack/Discord/Notion의 "단독 링크→언퍼얼 카드" 관례와 같은 자리. react-markdown
// v10은 hast-util-to-jsx-runtime에 `passNode:true`를 내부 고정해 커스텀 컴포넌트에 원본
// hast 노드를 항상 건네준다(옵션 켤 필요 없음) — 그 `node.children`(렌더된 React가 아닌
// 원본 AST)으로만 "링크 하나뿐"을 정확히 잰다(렌더된 children으로는 이미 자식 컴포넌트
// 타입이 뭉개져 있어 못 잰다).
/** story 5062 (K2) — the LINE a press leaves in the room carries `block_answer` (message · block · value · label · options); null when the value is not that */
function parseBlockAnswerLine(raw: unknown): { label: string; form: boolean } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return typeof r.label === 'string' && r.label.length > 0 && typeof r.message_id === 'string' ? { label: r.label, form: r.block_type === 'form' } : null;
}

type HastTextLike = { type?: string; value?: string; children?: HastTextLike[] };
type HastElementLike = { type?: string; tagName?: string; properties?: { href?: unknown }; children?: HastTextLike[] };

function soleLinkChild(node: HastElementLike | undefined): HastElementLike | null {
  const kids = node?.children;
  if (!kids || kids.length !== 1) return null;
  const only = kids[0] as HastElementLike;
  return only?.type === 'element' && only.tagName === 'a' ? only : null;
}

function hastNodeText(node: HastTextLike | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(hastNodeText).join('');
}

// Convert @name tokens to markdown links so react-markdown v10 can render them via the `a` component.
// Uses negative lookbehind to skip already-linked mentions (e.g. inside [...]).
function prepareMentions(content: string): string {
  return content.replace(MENTION_RE, '[@$1](mention:$1)'); // story 4854: not the «@example» of an e-mail address (chat-link-rules.ts)
}

// story #2002: 원클릭 복사 — inline(단일 백틱)은 클릭 즉시 복사, 블록(펜스)은 호버 시 드러나는
// 코너 버튼. inline/block 판별은 doc-content-renderer.tsx의 기존 검증된 휴리스틱과 동일
// (className에 language- 없음 + 개행 없음 = inline) — 팀 컨벤션 재사용.
/** a non-empty text selection stands (the person is selecting / has selected something) */
function hasSelectedText(): boolean {
  if (typeof window === 'undefined') return false;
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}
/** how long a plain click on an inline code span waits before it copies (a second click or a selection in that time ends it) */
export const INLINE_CODE_COPY_DELAY_MS = 400;

function CopyableCode({ raw, inline, className, onMine = false }: { raw: string; inline: boolean; className: string; onMine?: boolean }) {
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  const [copied, setCopied] = useState(false);
  // story #3986(클래스 «거짓 성공 표시») — 옛 코드는 실패를 삼키고 피드백 자체가
  // 없었다(성공 표시는 안 됐지만 "왜 안 됐는지"도 안 보였다). 코드 자체는
  // <code>에 이미 선택 가능하게 떠 있어 별도 노출 블록은 불요.
  const [copyFailed, setCopyFailed] = useState(false);

  // story 4855 — the one-click copy of an inline code span must not run while the person is SELECTING part of it (a drag ends in a click → the whole span overwrote the clipboard,
  // measured) or double-clicking a word of it. A plain click copies after a short moment, and the moment ends the copy if a second click came or a selection stands.
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (clickTimerRef.current) clearTimeout(clickTimerRef.current); }, []);
  const handleCopy = useCallback(() => {
    void (async () => {
      const result = await copyTextSafely(raw);
      if (!result.ok) {
        setCopyFailed(true);
        window.setTimeout(() => setCopyFailed(false), 3000);
        return;
      }
      setCopyFailed(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    })();
  }, [raw]);

  if (inline) {
    return (
      <>
        <code
          role="button"
          tabIndex={0}
          onClick={(e) => {
            if (clickTimerRef.current) { clearTimeout(clickTimerRef.current); clickTimerRef.current = null; }
            if (e.detail > 1) return; // a double (triple) click selects a word (a line): not a copy
            if (hasSelectedText()) return; // the click that ends a drag-selection
            // a finger: the copy happens INSIDE the tap (a web view on iOS refuses a clipboard write that comes after the gesture); drag-selection and double click are mouse things
            if (isTouchEvent(e.nativeEvent)) { handleCopy(); return; }
            clickTimerRef.current = setTimeout(() => {
              clickTimerRef.current = null;
              if (!hasSelectedText()) handleCopy();
            }, INLINE_CODE_COPY_DELAY_MS);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (clickTimerRef.current) { clearTimeout(clickTimerRef.current); clickTimerRef.current = null; } // one copy, not a click's and a key's
              handleCopy();
            }
          }}
          title={copyFailed ? tc('copyFailedSelectManually') : copied ? t('copied') : t('clickToCopy')}
          className={`${className} cursor-pointer transition hover:brightness-95 active:brightness-90`}
        >
          {raw}
          {copied && <Check className="ml-0.5 inline size-3 align-text-top" aria-hidden />}
        </code>
        {/* story #3986 CHANGES(페드루 PO C3) — title만 바뀌면 터치 기기·hover 없이는
            실패가 안 보였다. 눈에 보이는 3초짜리 알림을 별도로 낸다(<code> 자체는
            이미 선택 가능한 원문이라 여기선 문구만). */}
        {copyFailed && (
          <span role="alert" data-copy-ui="" className={`ml-1 text-xs ${onMine ? 'text-ds-on-mine' : 'text-destructive'}`}>{tc('copyFailedSelectManually')}</span>
        )}
      </>
    );
  }

  return (
    <span className="group/code relative block touch:min-h-8">
      <code className={className}>{raw}</code>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copyFailed ? tc('copyFailedSelectManually') : copied ? t('copied') : t('copyCode')}
        title={copyFailed ? tc('copyFailedSelectManually') : copied ? t('copied') : t('copyCode')}
        className="absolute right-1 top-1 rounded p-1 opacity-60 transition hover:bg-overlay-fill-3 group-hover/code:opacity-100"
      >
        {/* story 5071 — the copy button is drawn 24 px: on a touch screen a transparent band inside it reaches 10 px out on every side → a 44 px press (the drawn button is unchanged; the code beneath keeps its look). The block is at least 32 px high on touch: a ONE-line block is ~18 px and the <pre> clips (overflow-x-auto) what lies below its 10 px padding — the band's lower 10 px would be cut (codex 11-30) */}
        <span aria-hidden="true" data-testid="chat-bubble-code-copy-hit" className="absolute -inset-2.5 hidden touch:block" />
        {copied ? <Check className="size-ds-icon-sm" /> : <Copy className={copyFailed ? 'size-ds-icon-sm text-destructive' : 'size-ds-icon-sm'} />}
      </button>
    </span>
  );
}

// story #ec57c80c(v2 3호) — report-message-summary.tsx가 「전문 보기」 펼침 상태에서 이
// 컴포넌트를 그대로 재사용한다(사본 분화 금지 — 접힘 해제 시 원래 렌더 경로와 완전히 동일).
export function ChatMarkdown({ content: rawContent, isMine, references, entityStatusByKey, onOpenReadingPanel, eventDefinitionsByKey, coveredByCard }: {
  content: string; isMine: boolean; references: ChatMessage['references'];
  /** story 5091 — the pointers of the progress card drawn under these words: a link group whose objects are all among them is not drawn twice (see `dropGroupsCoveredByCard`) */
  coveredByCard?: ReadonlyArray<{ kind: string; ref: string }> | null;
  entityStatusByKey?: Record<string, EntityStatusFetchState>;
  onOpenReadingPanel?: (target: ReadingPanelTarget) => void;
  /** story #2905(S2c②) — gate 단건 sole-link 참조가 ApprovalRequestCard(Block Kit 리치 블록,
   * 사본 분화 금지 재사용)로 뜰 때 그 컴포넌트가 요구하는 카탈로그를 그대로 물려준다. */
  eventDefinitionsByKey?: Record<string, EventDefinitionSummary> | null;
}) {
  const chatOnly = useChatOnlyScreen(); // story 5215
  const flatHref = useFlatHref(); // story #4231 3차 — 엔티티 링크(문서 · flat)는 현재 프로젝트를 싣는다
  // story #2921 S4(유나 확定) — 「내 메시지=blue-soft」로 바뀌며 isMine 버블도 밝은 배경이
  // 됐다(옛 solid bg-primary 위 흰 글자 전제가 깨졌다). 이제 양쪽 다 밝은 무채/blue-soft
  // 패널 위 어두운 ink라 isMine으로 갈릴 이유가 없다 — Proof Capsule(proof-capsule.tsx)도
  // 발화자와 무관하게 항상 proof-ink/proof-ink-2를 쓰는 것과 같은 이치.
  // story 5048 T0 ①(키트 결): 내 글 줄(ds-mine)은 «진한 바탕»(라이트 검정 · 다크 흰)이라 그 위 글자는 ds-on-mine 세트다 — 위 «양쪽 다 밝은 패널이라 isMine으로 갈릴 이유가 없다»는 전제는 이번에 끝났다.
  const text = isMine ? 'text-ds-on-mine' : 'text-foreground';
  // 4906 — 글 줄 면(남의 글 ds-surface-high · 내 글 ds-mine) 위의 보조 글 · 링크는 ds 글자 토큰: 옛 muted-foreground/primary는 새 면 위에서 4.5:1을 못 넘었다(다크 ds-mine 위 3.5:1).
  const muted = isMine ? 'text-ds-on-mine-2' : 'text-ds-ink-2';
  const codeBg = isMine ? 'bg-ds-surface text-ds-ink' : 'bg-muted text-foreground'; // 진한 바탕 위 코드는 «밝은 칩»(면 색 + 본문 글자)
  const border = isMine ? 'border-ds-on-mine-2' : 'border-border';
  const mentionText = isMine ? 'text-ds-on-mine-link decoration-ds-on-mine-link/40' : 'text-ds-action-text decoration-ds-action-text/40';

  // story #4197 — 내부 HTML 주석(`<!-- linear-comment-id … -->`). 마크다운·코드 문법이 하나라도 있으면(들여쓰기 코드 포함)
  // 마크다운 경로에서 remarkStripHtmlComments가 AST의 주석 노드만 뺀다(코드 안 `<!--`는 안 건드림). 문법이 전혀 없는
  // 평문이면 평문 경로(pre-wrap) 그대로 두고 주석을 줄 단위로 걷는다 — 주석 뺀 같은 메시지와 줄 수가 같게(유나 design).
  const hasComment = rawContent.includes('<!--');
  // 판정만 주석을 뺀 글로 한다(`-->`의 `>`가 인용 문법으로 잡혀 평문 메시지가 마크다운 경로로 새지 않게) — 렌더엔 안 쓴다.
  const detectionText = hasComment ? rawContent.replace(/<!--[\s\S]*?(?:-->|$)/g, '') : rawContent;
  // 주석이 있던 메시지는 예전엔 `-->` 때문에 늘 마크다운 경로였다 — 목록·들여쓰기 코드 구조가 평문으로 깨지지 않게
  // 그 둘도 마크다운 표지로 친다(주석 없는 메시지의 판정은 그대로).
  const markdownish = /[*_`#\[\]>~]|entity:/.test(detectionText)
    || (hasComment && (/^(?: {4}|\t)/m.test(rawContent) || /^\s*(?:[-*+]|\d+[.)])\s/m.test(detectionText)));
  const content = hasComment && !markdownish ? stripHtmlCommentsFromPlainText(rawContent) : rawContent;
  const hasMention = HAS_MENTION_RE.test(content);
  const hasMarkdown = markdownish;

  // story #2021: react-markdown이 리졸브한 컴포넌트 함수 참조를 그대로 React 엘리먼트 type으로
  // 쓴다(hast-util-to-jsx-runtime `state.components[name]`). 이 객체를 매 렌더 인라인으로 새로
  // 만들면 `a`(엔티티 칩/미리보기 모달 포함)·`code`(CopyableCode) 서브트리가 타입 불일치로
  // 매번 언마운트→리마운트된다 — 무관한 부모 리렌더(presence 폴링 등)마다 열려 있던 문서
  // 미리보기 모달의 로컬 state(showModal)가 통째로 날아가 닫히던 근본 원인. isMine이 안 바뀌는
  // 한 참조를 고정해 react-markdown이 같은 컴포넌트 인스턴스를 재사용하게 한다. hasMarkdown이
  // false인 이른 return보다 위에 둬 훅 호출 순서를 무조건화한다(rules-of-hooks).
  const components = useMemo(() => ({
    p: ({ children, node }: { children?: React.ReactNode; node?: HastElementLike }) => {
      // story #2671 — 참조 링크 하나가 문단의 전부면(다른 텍스트 0) 카드 임베드로.
      // story #2888(S2a) — 파싱은 parseEntityRef SSOT·결정은 resolveEmbedDecision(EmbedRenderer)
      // 공유. 이 슬롯은 'card' kind일 때만 반응하고(allowCard:true), asset/chip은 원래도
      // 여기선 무동작이라(기존 동작 그대로) 그대로 아래 <p> 폴백으로 떨어진다.
      const link = soleLinkChild(node);
      const href = link?.properties?.href;
      const ref = typeof href === 'string' ? parseEntityRef(href) : null;
      // story 5228 (the receiving side of «sharing a document»): a paragraph that is ONE reference of a story or a document is the card here too — the card of the kind the screen can read (the same card a message card makes; the reads are rows the table carries), whoever wrote the message (the web · an agent · another device). A reference the server did not keep (a ghost) and every other kind stay the name.
      if (ref && chatOnly) {
        const asCard = { kind: ref.entityType.toLowerCase(), ref: ref.entityId };
        if (chatOnlyCardIsReadable(asCard) && !isGhostReference(references, ref.entityType, ref.entityId)) return <ChatCard card={asCard} />;
      }
      const decision = ref && !chatOnly ? resolveEmbedDecision(ref.entityType, ref.entityId, references, { allowCard: true }) : null; // (story 5215: a card reads the thing; there the link below says its name)
      if (ref && decision?.kind === 'card') {
        // story #2905(S2c②) — gate 단건 sole-link 참조 = §3 Block Kit 리치 블록. approval-
        // request-card.tsx를 그대로 재사용(PO 판정 — 사본 분화 금지). ApprovalRequestCard가
        // 자체 fetch(GET /api/gates/{id}, GateResponse에 work_item_type/work_item_id 1급
        // 필드로 실림)로 완결되므로 여기선 placeholder만 넘긴다(실사용은 fetch 후 컴포넌트
        // 내부에서 gate 실물로 대체 — approval-request-card.tsx 자체 수정분 참고). 자체
        // 인터랙션(승인/반려/서명)을 가진 컴포넌트라 onOpenReadingPanel 클릭-전체-래핑
        // 대상이 아니다(버튼-안-버튼 방지, §8 "표면은 둘·실체는 하나").
        if (ref.entityType === 'gate') {
          return (
            <ApprovalRequestCard
              target={{ work_item_type: '', work_item_id: '', gate_id: ref.entityId }}
              eventDefinitionsByKey={eventDefinitionsByKey}
            />
          );
        }
        const statusFetch = entityStatusByKey?.[`${ref.entityType.toLowerCase()}:${ref.entityId.toLowerCase()}`];
        const status = statusFetch?.kind === 'resolved' ? statusFetch.raw : null;
        // PO 리뷰 지적 — 링크 라벨이 여러 자식(예: **강조** 섞인 텍스트)으로 쪼개질 수
        // 있어 첫 자식만 읽으면 라벨이 잘린다. 전 자식을 이어붙인다(hastNodeText가
        // 재귀로 하듯 여기도 동일 패턴).
        const label = (link!.children ?? []).map(hastNodeText).join('') || ref.entityId;
        // object(ReadingPanelTarget)→5-인자 어댑터는 embed-card-open-panel-adapter.ts SSOT
        // (embed-group.tsx의 캐러셀/간결 리스트와 진짜 같은 참조 — 카디르 QA #3319 지적으로
        // 각자 로컬 구현하던 드리프트를 제거했다).
        const openReadingPanel = toEmbedCardOpenPanel(onOpenReadingPanel);
        return <EmbedCard entity_type={ref.entityType} entity_id={ref.entityId} title={label} status={status} onOpenReadingPanel={openReadingPanel} />;
      }
      return <p className={`mb-1.5 [overflow-wrap:anywhere] text-sm leading-normal last:mb-0 ${text}`}>{children}</p>;
    },
    strong: ({ children }: { children?: React.ReactNode }) => <strong className={`font-semibold ${text}`}>{children}</strong>,
    em: ({ children }: { children?: React.ReactNode }) => <em className={`italic ${text}`}>{children}</em>,
    code: ({ className, children }: { className?: string; children?: React.ReactNode }) => {
      // story #4197 AC1d — 빈 코드 블록(```` ```\n``` ````·`~~~`)이면 children이 없어 String()이 «undefined»를 냈다.
      const raw = String(children ?? '').replace(/\n$/, '');
      const inline = !className?.includes('language-') && !raw.includes('\n');
      return (
        <CopyableCode
          raw={raw}
          inline={inline}
          onMine={isMine}
          className={`rounded px-1 py-0.5 font-mono text-xs [overflow-wrap:anywhere] ${codeBg}`}
        />
      );
    },
    // story #2165: 코드블럭은 전역 스크롤바 숨김 예외 — 가로로 잘린 줄이 있다는 것을 알려야 한다.
    pre: ({ children }: { children?: React.ReactNode }) => <pre className={`mb-1.5 overflow-x-auto scrollbar-visible rounded-lg p-2.5 text-xs ${codeBg}`}>{children}</pre>,
    // story #2035 AC2 — 표는 자기 컨테이너 안에서만 가로 스크롤(doc-content-renderer.tsx의
    // 검증된 not-prose overflow-x-auto 패턴 재사용). whitespace-nowrap 없으면 브라우저가
    // 열 텍스트를 좁은 말풍선 폭에 맞춰 줄바꿈/축약해버려 "열 삭제·축약 금지" 위반이 됨 —
    // nowrap으로 열 폭을 원문 그대로 유지하고 넘치는 만큼 래퍼가 스크롤하게 한다.
    // story #2165: 표도 코드블럭과 같은 성격 — 스크롤바 숨김 예외.
    table: ({ children }: { children?: React.ReactNode }) => (
      <div className={`mb-1.5 overflow-x-auto scrollbar-visible rounded-lg border ${border}`}>
        <table className="whitespace-nowrap text-xs">{children}</table>
      </div>
    ),
    thead: ({ children }: { children?: React.ReactNode }) => <thead className={muted}>{children}</thead>,
    th: ({ children }: { children?: React.ReactNode }) => <th className={`border-b px-2 py-1 text-left font-semibold ${border} ${text}`}>{children}</th>,
    td: ({ children }: { children?: React.ReactNode }) => <td className={`border-b px-2 py-1 ${border} ${text}`}>{children}</td>,
    ul: ({ children }: { children?: React.ReactNode }) => <ul className={`mb-1.5 ml-4 list-disc space-y-0.5 text-sm ${text}`}>{children}</ul>,
    ol: ({ children }: { children?: React.ReactNode }) => <ol className={`mb-1.5 ml-4 list-decimal space-y-0.5 text-sm ${text}`}>{children}</ol>,
    li: ({ children }: { children?: React.ReactNode }) => <li className={`text-sm leading-normal ${text}`}>{children}</li>,
    blockquote: ({ children }: { children?: React.ReactNode }) => <blockquote className={`mb-1.5 border-l-2 pl-3 ${border} ${muted}`}>{children}</blockquote>,
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
      if (href?.startsWith('mention:')) {
        // story #2921 S4 — 옛 isMine 분기(흰 글자 vs text-primary)는 solid bg-primary 버블
        // 전제였다. blue-soft로 바뀐 지금은 발화자 무관하게 같은 밝은 배경이라 갈릴 이유가
        // 없다(위 text/muted/codeBg/border와 동일 논리).
        return (
          <span className={`font-medium underline ${mentionText}`}>
            {children}
          </span>
        );
      }
      // id 는 UUID 만 허용 — `dead`·`----` 등 비-UUID는 매칭 실패→평문 링크로 폴백(엔티티 칩/카드 미렌더).
      // story #2888(S2a) — 파싱·결정은 parseEntityRef+resolveEmbedDecision(EmbedRenderer) 공유.
      const ref = parseEntityRef(href);
      if (ref && chatOnly) return <span className={`font-medium ${text}`}><InsideLink.Provider value>{children}</InsideLink.Provider></span>; // (its name; there is no screen of it here)
      if (ref) {
        const decision = resolveEmbedDecision(ref.entityType, ref.entityId, references, { allowCard: false });
        // S6: 자산 토큰은 컴팩트 칩 대신 리치 임베드 카드(썸네일+메타+화살표).
        // ⛔asset은 reference_registry.ENTITY_RESOLVERS 밖의 FE 전용 타입이라(embed-card.tsx
        // 주석 참조) mention_parser가 애초에 entity_references에 안 쓴다 — stored 참조와
        // 대조하면 asset 임베드가 전부 유령으로 오판된다. 유령 판정 자체를 안 태운다.
        if (decision.kind === 'asset') {
          return <AssetEmbedCard entityId={ref.entityId} label={String(children)} onOpenReadingPanel={onOpenReadingPanel} />;
        }
        // allowCard:false라 decision.kind는 여기서 항상 'chip'('card'는 불가능 — resolveEmbedDecision
        // 계약: opts.allowCard가 false면 'card'를 반환하지 않는다).
        if (decision.kind === 'chip') {
          return (
            <EntityChip
              entityType={ref.entityType}
              entityId={ref.entityId}
              label={String(children)}
              // 대상-프로젝트: 메시지 참조 토큰엔 type · id뿐이라 대상 프로젝트를 모른다 — 칩을 열면 미리보기가 응답의 자기 프로젝트로 «전체 보기»를 싣는다(#4253).
              href={getEntityHref(ref.entityType, ref.entityId, flatHref)}
              ghost={decision.ghost}
              referenceMeta={decision.referenceMeta}
              entityStatus={entityStatusByKey?.[`${ref.entityType.toLowerCase()}:${ref.entityId.toLowerCase()}`]}
            />
          );
        }
      }
      // story 4854 — an address that is not a link (empty: a `javascript:` link the markdown reader emptied · or any kind but http(s)/mailto) is text; before, it was an anchor that
      // looked like a link and, pressed, opened THIS page again in a new window. A mail address is a plain anchor (no new window).
      // story 4855 — `draggable={false}` on both anchors: the link does not take the drag over (a default draggable link starts a link drag instead of a selection), so a selection that
      // STARTS on the text next to a link runs on over the link's text. A selection that starts INSIDE the link text is not made by Chromium (measured: nothing is selected) — this does not change that.
      const kind = classifyChatHref(href);
      if (kind === 'none') return <span className={text}>{children}</span>;
      if (kind === 'mail') return <a href={href} draggable={false} className={`underline underline-offset-2 ${text}`}><InsideLink.Provider value>{children}</InsideLink.Provider></a>;
      return <a href={href} target="_blank" rel="noopener noreferrer" draggable={false} className={`underline underline-offset-2 ${text}`}><InsideLink.Provider value>{children}</InsideLink.Provider></a>;
    },
    ...(chatOnly ? { img: ({ src, alt }: { src?: unknown; alt?: string }) => <PictureAsLink src={typeof src === 'string' ? src : undefined} alt={alt} className={text} /> } : {}), // story 5215
  }), [isMine, text, muted, codeBg, border, mentionText, references, entityStatusByKey, onOpenReadingPanel, eventDefinitionsByKey, flatHref, chatOnly]);

  if (!hasMarkdown && !hasMention) {
    return (
      <span className={`whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-normal ${text}`}>
        {/* story 4854 — a plain message (no markdown character) used to show an address as dead text; the plain path links http(s) addresses now (whitespace and line breaks stay as typed) */}
        {splitPlainUrls(content).map((part, i) => part.kind === 'url'
          ? <a key={i} href={part.value} target="_blank" rel="noopener noreferrer" className={`underline underline-offset-2 ${text}`}>{part.value}</a>
          : <Fragment key={i}>{part.value}</Fragment>)}
      </span>
    );
  }

  const prepared = hasMention ? prepareMentions(content) : content;

  // story #2905(S2c③④) — 렌더 전에 메시지를 세그먼트로 미리 쪼갠다(§3 delta 「연속 판별」).
  // 산문/단건 sole-link 세그먼트는 원문 그대로 기존 단일 ReactMarkdown 경로(components 재사용,
  // 회귀 0)로 흘러가고, 2개↑ 연속 sole-link 세그먼트만 EmbedGroup(캐러셀/간결 리스트/gate
  // 접힘)으로 대체된다. references(유령·asset 판정)는 그룹 판별에도 같은 SSOT를 쓴다
  // (message-segments.ts가 resolveEmbedDecision을 직접 호출).
  const segments = chatOnly ? [{ kind: 'text' as const, text: prepared }] : dropGroupsCoveredByCard(segmentMessageContent(prepared, references), coveredByCard);

  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === 'group' ? (
          <EmbedGroup
            key={idx}
            entityType={seg.entityType}
            refs={seg.refs}
            onOpenReadingPanel={onOpenReadingPanel}
            eventDefinitionsByKey={eventDefinitionsByKey}
          />
        ) : (
          <ReactMarkdown
            key={idx}
            remarkPlugins={[remarkGfm, remarkBreaks, remarkStripHtmlComments]}
            urlTransform={(url) =>
              url.startsWith('entity:') || url.startsWith('mention:') ? url : defaultUrlTransform(url)
            }
            components={components}
          >
            {seg.text}
          </ReactMarkdown>
        ),
      )}
    </>
  );
}

const LONG_PRESS_MS = 500;

/** story 4855 — a touch gesture: the event says so (`pointerType`), and where a web view delivers a plain mouse-shaped event without it, the device's primary pointer decides */
function isTouchEvent(e: Event): boolean {
  const pt = (e as PointerEvent).pointerType;
  if (pt) return pt === 'touch';
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

/** story 4855 — the text of a message bubble as it is drawn (`innerText` keeps the lines of paragraphs · list items · code lines). `root` is THIS bubble's own element (the same message can be on the page twice:
 * the chat and its thread panel); the markdown source (`fallback`) when the bubble is not drawn or is a folded summary. */
export function visibleMessageText(root: HTMLElement | null, fallback: string): string {
  const el = root?.querySelector<HTMLElement>('[data-testid="chat-bubble-text"]');
  if (!el) return fallback;
  // a folded report card shows a summary, not the message: its source is what «whole message» means
  if (el.querySelector('[data-copy-source]')) return fallback;
  // the bubble's own controls that carry text (the «couldn't copy» notice · «view full») are not the message: hidden for the read (synchronously — nothing is painted in between)
  const controls = Array.from(el.querySelectorAll<HTMLElement>('[data-copy-ui]'));
  const before = controls.map((c) => c.style.display);
  controls.forEach((c) => { c.style.display = 'none'; });
  let shown = '';
  try {
    shown = el.innerText ?? el.textContent ?? '';
  } finally {
    controls.forEach((c, i) => { c.style.display = before[i]!; });
  }
  // only the lines around the text go (a code line's own leading spaces stay)
  shown = shown.replace(/^\s*\n/, '').replace(/\n\s*$/, '');
  return shown.trim().length > 0 ? shown : fallback;
}

export function ChatBubble(given: ChatBubbleProps) {
  // story 5215: on the second computer's screen a bubble keeps what its gateway carries (reading · replying in a thread · copying · answering a card's buttons) and loses the rest
  const chatOnly = useChatOnlyScreen();
  const {
  message, isMine, plainRow = false, isGrouped = false, senderLabel, deliveryNameOf, onOpenThread, onMenuReply, onDelete, onGoToMessage, onBlockUser, presenceStatus, isWorking = false,
  highlight = false, projectId, isCiteAnchor = false, isCiteInRange = false, citeAction, entityStatusByKey,
  hitlAnswer = null, onRespondHitl, eventDefinitionsByKey, onOpenReadingPanel, onFillComposer, gateByKey,
  } = chatOnly ? { ...given, onDelete: undefined, onBlockUser: undefined, citeAction: undefined, onOpenReadingPanel: undefined, onFillComposer: undefined } : given;
  const t = useTranslations('chats');
  const locale = useLocale();
  const tc = useTranslations('common');
  const isAgent = message.sender_type === 'agent';
  // story #2319 — tombstone. content는 서버가 이미 ""로 스크럽했다(오발송 대응 목적).
  const isDeleted = Boolean(message.deleted_at);
  // story #2572 — sniffing 조건: 에이전트 발신(사람이 같은 텍스트를 쳐도 카드화 금지, PO 가드①)
  // + 플러그인 고정 포맷 정확 매칭(패턴이 안 맞으면 null → 일반 텍스트 폴백, PO 가드②)
  // + 응답 핸들러가 실제로 있을 때만(없는 화면=스레드 패널 등에서 깨진 카드 방지).
  const hitlRequest = !isDeleted && isAgent && onRespondHitl ? parseHitlRequest(message.content) : null;
  // story #2604 P2 — BE가 실은 approval_target(additive)이 있으면 카드로 렌더. hitlRequest와
  // 달리 sniffing(정규식 매칭) 없이 구조화 필드 존재만으로 판별 — BE가 이미 결정한 사실이라
  // FE가 다시 추측할 이유가 없다.
  const approvalTarget = !isDeleted ? message.approval_target ?? null : null;
  // story 5034 (C4): a card the SERVER put on this message («kind + reference») — drawn by the catalogue, for the viewer
  const chatCard = !isDeleted ? message.card ?? null : null; // (an approval_target outranks it in the chain below — one order, in one place)
  // story 5059 (A): the object the server chose to show UNDER an agent's words (the words stay — `card` above is the card INSTEAD of them). Only an ordinary text bubble of an agent carries it (the other shapes are drawn whole by their own branch).
  const unfurlRef = !isDeleted && isAgent && !chatCard && !chatOnly ? parseCardRef(message.unfurl) : null;
  // story 5063 (K3): the progress card the SERVER put under an agent's words — pointers only; each row is read for the viewer
  const underRefs = !isDeleted && isAgent && !chatCard && !chatOnly ? parseUnderRefs(message.under_refs) : null;
  // story 5061 (K1): the blocks an AGENT sent (a person never writes them) are drawn as ONE card INSTEAD of the words (the words are the server's summary of them — what an older web and an agent reading through MCP see). Nothing the web can
  // draw (an unknown type · a line that does not fit) = null = the words are drawn as before.
  const chatBlocks = !isDeleted && isAgent && !chatCard ? parseBlocks(message.blocks) : null;
  // story 5066 (K5): a card of blocks is a wide thing (progress rows · a table · a fixed-height item card) — on a TOUCH screen its column takes the row's width minus the 36 px avatar gutter instead of 72 % (a phone showed it ~200 px wide, an item card's title cut to two letters a line, PO 11-30). Under a mouse the usual 72 % / reply-button cap (story 4887) stays: the hover reply button sits outside this column and needs its room. The unusual case (a narrow desktop window) keeps the old rule.
  const blocksCardShown = chatBlocks !== null && !message.event;
  // story 5062 (K2): the press that stands for each answered block of this card, and — on the LINE a press leaves in the room — what that line answers (drawn as a small line, not a bubble)
  const blockAnswers = !isDeleted ? parseBlockAnswers(message.block_answers) : null;
  const blockAnswerLine = !isDeleted ? parseBlockAnswerLine(message.block_answer) : null;
  // story #2637 AC0-a — approval_target과 동일 규율(구조화 필드 존재만으로 판별).
  const eventTarget = !isDeleted ? message.event ?? null : null;
  // story #2637 AC2/PO 리뷰(head 80319636c ①) — block_template이 실제로 파싱 가능할 때만
  // EventBlockCard로 간다. 파싱 실패/부재(정의 없음·구버전 캐시 등)는 이 상수 자체가 null이
  // 되어 아래 렌더 분기가 자연히 일반 메시지(ChatMarkdown) 경로로 흘러간다 — EventBlockCard가
  // 자체 폴백 div를 갖지 않는다(제네릭 content의 마크다운 렌더 경로까지 완전히 동일해야
  // 비회귀 — 예: "- " 리스트가 불릿으로 남아야지 하이픈 리터럴로 후퇴하면 안 된다).
  const eventBlockTemplate = eventTarget?.event_key
    ? parseBlockTemplate(eventDefinitionsByKey?.[eventTarget.event_key]?.block_template)
    : null;
  // story #92f00dc4(#9a5abc24 BE 짝) — approval_target/event와 동일 규율(구조화 필드
  // 존재만으로 판별, sniffing 0). 있으면 서버가 직접 집행한 카탈로그 커맨드 결과 카드.
  const serverCommand = !isDeleted ? message.server_command ?? null : null;
  // S8: 슬래시 커맨드는 전용 버블(brand·mono·⌘). 리터럴(`//`)은 dequote된 일반 텍스트.
  const isCmd = isCommand(message.content);
  const isLiteral = !isCmd && message.content.startsWith('//');
  // story 4921 — an event message drawn as TEXT (its definition has no card template · the definitions could not be read · an old message with no `event` at all) shows the definition's name (or «이벤트»), the person's own
  // words and the other fields as a readable list — never the machine header line («[이벤트] preset.x») or raw key names, and the content is not dropped (PO 11-13 18:3xZ). Cards and ordinary messages are untouched.
  const eventTextFallback = !eventBlockTemplate && !approvalTarget && !chatCard && !serverCommand && !isDeleted && isMachineEventContent(message.content);
  const displayContent = isLiteral ? dequoteLiteral(message.content) : message.content;
  // story 5101: the agent's OWN words that came with the card — shown above it. Only when the server says so (`words_are_summary === false`): a summary the server wrote for the card (`true`) · an older server that does not tell (null) · empty words stay the card alone, as before.
  const ownWordsBesideCard = blocksCardShown && message.words_are_summary === false && displayContent.trim() !== '';
  // story #4197·#4200(유나 결정) — 보여 줄 글자 0(빈 문자열·공백뿐·주석뿐, 단일 술어 hasNoVisibleText)이면 기본 텍스트
  // 말풍선 자리에서: 첨부가 있으면 말풍선을 생략하고 첨부만, 첨부가 없으면 «표시할 내용이 없는 메시지예요».
  // references 메타는 조건에 없다 — 참조 카드는 본문 안 entity 토큰이 있어야 그려지고, 토큰이 있으면 글자가 0이 아니다.
  // 삭제·차단·승인·이벤트·서버 커맨드·HITL·커맨드 분기가 먼저 이긴다(그 메시지는 본문이 비어도 카드로 그려진다).
  const noVisibleText = hasNoVisibleText(displayContent);
  const hasAttachments = (message.attachments?.length ?? 0) > 0;
  // story 5091 (PO 12-01): the progress card the SERVER put under the words is drawn ONLY in the shapes below (one predicate — the card and the dedupe read the same one); when it is drawn, a link group of the words that it already shows is not
  // drawn twice (`dropGroupsCoveredByCard` — every object of the group among the card's pointers; a partial overlap draws both). Words that are only such groups leave no text block at all (no empty bubble).
  const underRefsShown = underRefs !== null && !approvalTarget && !serverCommand && !hitlRequest && !isCmd && !(eventTarget && eventBlockTemplate) && !eventTextFallback && !chatBlocks;
  const coveredByCard = underRefsShown ? underRefs : null;
  const wordsAllCovered = coveredByCard !== null && !noVisibleText && dropGroupsCoveredByCard(segmentMessageContent(displayContent, message.references), coveredByCard).length === 0;
  const cmdName = isCmd ? commandName(message.content) : null;
  const args = isCmd ? commandArgs(message.content) : '';
  const displayName = isMine ? t('you') : (senderLabel || message.sender_name || t('team'));
  const replyCount = message.reply_count ?? 0;
  const lastReplyAt = message.last_reply_at;

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  // story #2349 — "상대 프로필" 진입점(자기 자신엔 없다, isMine 게이트).
  const [profilePopover, setProfilePopover] = useState<ContextMenuState | null>(null);
  // story #2037 — 라이트박스. 이 메시지의 이미지 첨부에만 국한된 순번(AC3, 여러 장 넘기기는
  // 메시지 단위 스코프)을 attachments 원 배열 순서 그대로 매겨 둔다(비-이미지 첨부가 섞여
  // 있어도 이미지끼리의 상대 순서만 쓰면 되므로). react-hooks/immutability가 render 중
  // 변수 재대입을 막아 카운터를 안 쓴다 — 대신 "이 위치 앞의 이미지 개수"를 순수하게 센다
  // (한 메시지 첨부 수는 항상 소수라 O(n²)는 무관하다).
  // story 4856 — the id a signed-URL request for this message's attachments names: the CONVERSATION's. `memo_id` is the parent message's id for a thread reply, which the backend
  // answers «conversation not found» (so a picture in a thread never showed).
  const attachmentConversationId = message.conversation_id || message.memo_id;
  const imageAttachmentEntries = useMemo(() => {
    const atts = message.attachments ?? [];
    // story #5002 — 크게 볼 수 있는 첨부 = 이미지 + 영상(오디오 · 그 외 파일은 아님). 좌우 넘기기가 둘을 첨부 순서대로 함께 넘긴다.
    const isViewableAtt = (a: (typeof atts)[number]) => Boolean(a.url) && Boolean(a.content_type?.startsWith('image/') || (!chatOnly && a.content_type?.startsWith('video/')));
    return atts.map((given, pos) => ({
      // story 5215: on the second computer a picture is asked for by its message, not by its place in storage
      att: chatOnly && given.url && given.content_type?.startsWith('image/') ? { ...given, url: pictureAddress(attachmentConversationId, message.id, pos) } : given,
      imageIndex: isViewableAtt(given) ? atts.slice(0, pos).filter(isViewableAtt).length : undefined,
      pos, // (story 5254: the attachment's own place in the message — the receive asks the main computer for it by this number)
    }));
  }, [message.attachments, attachmentConversationId, message.id, chatOnly]);
  const lightboxItems: LightboxItem[] = useMemo(
    () => imageAttachmentEntries
      .filter((e) => e.imageIndex !== undefined)
      .map((e): LightboxItem => ({
        storedUrl: e.att.url!,
        alt: e.att.name ?? e.att.filename ?? t('attachmentFileAlt'),
        kind: e.att.content_type?.startsWith('video/') ? 'video' : 'image',
        receive: { messageId: message.id, index: e.pos, size: e.att.size }, // (story 5254: the large view's «download» on the second computer receives this one's ORIGINAL)
      })),
    [imageAttachmentEntries, t, message.id],
  );
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const handleOpenProfilePopover = useCallback((e: { currentTarget: Element }) => {
    if (isMine) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setProfilePopover({ x: rect.left, y: rect.bottom + 4 });
  }, [isMine]);
  // story 4855 — THIS bubble's own row (not a lookup by id: the same message can be on the page twice — the chat and its thread panel)
  const rowRef = useRef<HTMLDivElement>(null);
  const longPressFiredRef = useRef(false);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchPosRef = useRef<{ x: number; y: number } | null>(null);
  // story #2349 — tombstone(deleted_at)과 다르다: 서버는 내용을 그대로 내려주고, 가리는 것은
  // 클라 몫이다("보기"로 펼칠 수 있어야 한다 — PO 규격). 기본은 가린 상태.
  const [blockedMessageRevealed, setBlockedMessageRevealed] = useState(false);
  const isBlockedSender = message.is_blocked_sender === true;

  // story 4855 — a long press ON the message text belongs to the platform (it selects a word and shows its own Copy · Share · Select all); the web's own menu used to open at the
  // same moment and sit on top of the selection handles (measured on the phone app). The menu opens from the long press only OFF the text (the avatar · the margins · the time row),
  // and a touch device has the «⋯» button on every message (below) for the menu.
  // «on the text» = anywhere in the message column except its name · time · reply-count line (data-chat-meta): the plain bubble, the command box, the cards all hold text a person may select
  const touchStartedOnText = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest('[data-chat-content]') !== null && target.closest('[data-chat-meta]') === null;
  /** the text the person has selected INSIDE this message (empty when the selection is elsewhere or collapsed) */
  const selectionInThisMessage = (): string => {
    if (typeof window === 'undefined') return '';
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return '';
    const box = rowRef.current;
    // BOTH ends inside this message: a drag from one message into another is not «this message's selection»
    if (!(box && sel.anchorNode && sel.focusNode && box.contains(sel.anchorNode) && box.contains(sel.focusNode)) || sel.rangeCount < 1) return '';
    // story 5147 — the words as the message says them (a bullet's «- » · a number's «2. » written back · the name · time line left out), not what the browser makes of the rendered markdown
    return selectionCopyText(sel.getRangeAt(0), box);
  };
  /** story 5147 — the copy key / the platform's «Copy» on a selection that is inside this one message puts those words on the clipboard; any other selection is the browser's own */
  const handleCopyEvent = (e: React.ClipboardEvent) => {
    // a text field (a card's input · a textarea) keeps the browser's own selection copy
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) return;
    const text = selectionInThisMessage();
    if (!text) return;
    // the browser's own copy is cancelled only AFTER ours is on the clipboard: a clipboard that cannot be written leaves the person's copy as it was
    try {
      e.clipboardData.setData('text/plain', text);
      // story 5150: the structure too (bold · links · lists) for a rich-text paste target — the plain words above are what 5147 measured and stay as they are; a failure to make the HTML never costs the plain copy
      try {
        const sel = window.getSelection();
        const box = rowRef.current;
        const html = sel && box && sel.rangeCount > 0 ? selectionCopyHtml(sel.getRangeAt(0), box, window.location.href) : '';
        if (html) e.clipboardData.setData('text/html', html);
      } catch { /* plain only */ }
      e.preventDefault();
    } catch { /* the browser copies the selection as it always did */ }
  };

  // AC1: 우클릭 컨텍스트 메뉴 (데스크톱)
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    const touch = isTouchEvent(e.nativeEvent);
    // a touch «context menu» on the text is the platform's long press (selection): not ours
    if (touch && touchStartedOnText(e.target)) return;
    e.preventDefault();
    // story 5073 — a right-click ON a picture of this message: the menu leads with that picture's «copy image» · «save image» (the page's menu wins over the browser's own, so without this a picture had none)
    const frame = !touch && e.target instanceof Element ? e.target.closest<HTMLElement>('[data-attachment-image]') : null;
    const image = frame?.dataset.storedUrl ? { storedUrl: frame.dataset.storedUrl, name: frame.dataset.name ?? '' } : undefined;
    setContextMenu({ x: e.clientX, y: e.clientY, selectedText: selectionInThisMessage(), ...(image ? { image } : {}) });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.id]);

  // AC2: 롱프레스 컨텍스트 메뉴 (모바일) — off the text only (see above)
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    // a NEW touch ends the «swallow the click that follows a long press» of an earlier one: that click may never have come (the platform took the gesture over), and the next tap must not be eaten
    longPressFiredRef.current = false;
    const touch = e.touches[0];
    if (!touch) return;
    if (touchStartedOnText(e.target)) return; // the platform selects the word; no menu timer
    touchPosRef.current = { x: touch.clientX, y: touch.clientY };
    longPressTimerRef.current = setTimeout(() => {
      if (touchPosRef.current) {
        // the press that opened the menu must not also «click» the avatar · name · reply count it ended on (the click that follows the release is swallowed once)
        longPressFiredRef.current = true;
        setContextMenu({ x: touchPosRef.current.x, y: touchPosRef.current.y, selectedText: selectionInThisMessage() });
      }
    }, LONG_PRESS_MS);
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchPosRef.current = null;
  }, []);

  const handleTouchMove = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  // a touch the platform took over (it began a scroll · a system gesture → `touchcancel`) or a bubble that left the page must not open the menu later
  useEffect(() => () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  // story #3986(클래스 «거짓 성공 표시») — 옛 코드는 결과를 아예 안 봤다(성공
  // 표시도 원래 없었으니 그 자리는 그대로 두되, 실패는 이제 알려야 한다).
  const [copyMessageFailed, setCopyMessageFailed] = useState(false);
  const copyAndReport = useCallback((text: string) => {
    void copyTextSafely(text).then((result) => {
      if (!result.ok) {
        setCopyMessageFailed(true);
        setTimeout(() => setCopyMessageFailed(false), 3000);
      } else {
        setCopyMessageFailed(false); // a retry that worked ends the notice of the try that did not
      }
    });
  }, []);
  const handleCopy = useCallback(() => {
    // story 4855 — what is copied is what the person SEES (the rendered bubble's text: no code fences, no `**` · `_` · `- ` marks); the markdown source is the fallback only when
    // the bubble is not on the screen's DOM (a card message · a test)
    copyAndReport(visibleMessageText(rowRef.current, message.content));
  }, [message.content, copyAndReport]);
  // story 4855 — «copy the selected text» from the menu (the selection was read when the menu opened: opening a menu may clear it)
  const handleCopySelection = useCallback(() => {
    const text = contextMenu?.selectedText;
    if (text) copyAndReport(text);
  }, [contextMenu, copyAndReport]);
  // story 4855 — the touch-only «⋯» button: the menu next to the button (a selection that survives the tap is carried too)
  const handleOpenMenuButton = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    // a plain row (a thread reply) is left-aligned whoever wrote it — the menu opens from the button's left edge there (codex round 2)
    setContextMenu({ x: isMine && !plainRow ? rect.right - 160 : rect.left, y: rect.bottom + 4, selectedText: selectionInThisMessage() });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMine, plainRow, message.id]);

  // story 4912 follow-up (PO 11-13): «삭제» used to delete at once (no way back — the row turns into a tombstone for everybody). It asks ONCE, with the ds confirm (danger: the first focus lands on «취소»);
  // the confirm lives in the bubble, so the room's rows, a thread's original and a thread's replies — all of them reach the delete through this menu — ask the same way.
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const handleDelete = useCallback(() => {
    setConfirmDeleteOpen(true);
  }, []);
  // the menu's «삭제» item is gone by the time the confirm opens, so Base UI has no trigger to hand the focus back to (it would fall to <body>): the message's own row takes it (codex round 1)
  // …only if nothing else took the focus in the meantime (the user may already be somewhere else — codex round 2)
  const returnFocusToRow = useCallback(() => {
    window.setTimeout(() => {
      const a = document.activeElement;
      if (!a || a === document.body) rowRef.current?.focus({ preventScroll: true });
    }, 0);
  }, []);
  const handleConfirmDelete = useCallback(() => {
    setConfirmDeleteOpen(false);
    onDelete?.(message.id);
    returnFocusToRow();
  }, [message.id, onDelete, returnFocusToRow]);

  const handleOpenThread = useCallback(() => {
    (onOpenThread ?? onMenuReply)?.(message);
  }, [message, onOpenThread, onMenuReply]);


  return (
    <>
      <div
        id={`msg-${message.id}`}
        ref={rowRef}
        tabIndex={-1}
        onClickCapture={(e) => {
          if (!longPressFiredRef.current) return;
          longPressFiredRef.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}
        className={`group/bubble flex scroll-mt-4 gap-2 transition-shadow ${isMine && !plainRow ? 'flex-row-reverse' : 'flex-row'} ${isGrouped ? 'mt-1' : 'mt-4'} ${highlight ? 'rounded-lg ring-2 ring-primary ring-offset-2 ring-offset-background' : ''} ${(isCiteAnchor || isCiteInRange) ? 'border-l-[3px] border-l-primary pl-1' : ''} outline-none focus-visible:ring-2 focus-visible:ring-ds-action`}
        onContextMenu={handleContextMenu}
        onCopy={handleCopyEvent}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onTouchMove={handleTouchMove}
      >
        {/* Avatar — hidden when grouped. 1aeecdde P2: agent에 연결 dot + working ring(2축). */}
        {isGrouped ? (
          <div className="w-7 flex-shrink-0" />
        ) : (
          <div
            role={isMine ? undefined : 'button'}
            data-copy-ui=""
            tabIndex={isMine ? undefined : 0}
            onClick={isMine ? undefined : handleOpenProfilePopover}
            onKeyDown={isMine ? undefined : (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleOpenProfilePopover(e); } }}
            className={`relative flex-shrink-0 ${isMine ? '' : 'cursor-pointer'}`}
          >
            {/* story 5048 T0 AC4 2차 고침 — the 28 px avatar is a press (opens the person's card): on touch its PRESS area is 44 — a transparent band inside it reaches 8 px out on every side (the avatar's own drawing is unchanged). */}
            {!isMine && <span aria-hidden="true" data-testid="chat-bubble-avatar-hit" className="absolute -inset-2 hidden touch:block" />}
            {/* story #2349 — "상대 프로필" 진입점. 자기 자신 아바타는 클릭 불가(role/tabIndex도 안 붙임).
                story #2901(3335)+#2921 S4(3339) 합성(유나 확定 5규칙, avatar-unification-design-memo-2921) —
                Avatar가 정본(사본 분화 금지) — shape(에이전트=circle·human=square)·idle blue 링·
                working citron 펄스·human 테두리는 전부 avatar.tsx 내부가 결정한다. */}
            <Avatar
              // story #3791(페드루 재검토 12:23Z) — name(이니셜 재료)에 표시-폴백 문구
              // (displayName="당신"/"팀" 등)를 넘기면 그 첫 글자가 가짜 이니셜로 뜬다 —
              // name은 원시 sender_name(빈 문자열이면 자동으로 아이콘 tier), 표시 문구는
              // label로.
              name={message.sender_name}
              label={displayName}
              avatarUrl={message.sender_avatar_url ?? null}
              actorType={isAgent ? 'agent' : 'human'}
              size={28}
              presenceStatus={isAgent ? presenceStatus : null}
              isWorking={isWorking}
              runtimeType={isAgent ? message.sender_runtime_type : null}
            />
          </div>
        )}

        {/* Bubble + meta. min-w-0 breaks the flex min-width:auto trap (d67e5478): without it
            a long unbreakable code line/URL's min-content overrides max-w-[72%] and overflows
            the row → page. With it, the column respects max-w and the inner content contains
            itself — whitespace-pre-wrap code wraps, <pre> scrolls (overflow-x-auto), URLs break. */}
        {/* story 4887 (UI-4 P6-a) — where a mouse can hover, the reply button (28 px + 4 px gap) and the continuation's hover time (≈ 47 px, 56 px with room for font and locale) sit OUTSIDE this column on its outer side, beside the 36 px avatar gutter: so — where that button is drawn (`--reply-cap`, not inside a thread) — the column may take at most the row's width minus 128 px (36 gutter + 36 button + 56 time), or the usual 72%, whichever is smaller. From a ~490 px window up the 72% still wins (nothing changes); in a narrower window the bubble gives way so the time stays on screen at any width. Touch has no hover time and its reply button sits in the time line below, so it keeps the plain 72%; so does a bubble inside a thread (no reply button there). */}
        <div data-chat-content="" className={`relative flex min-w-0 max-w-[min(72%,var(--container-ds-bubble))] [@media(pointer:fine)_and_(hover:hover)]:max-w-[min(72%,var(--container-ds-bubble),calc(100%_-_var(--reply-cap,0px)))] flex-col gap-0.5 ${isMine && !plainRow ? 'items-end' : 'items-start'}${plainRow ? ' !max-w-full' : ''}${blocksCardShown ? ' touch:!max-w-[calc(100%_-_36px)]' : ''}`}
          style={onOpenThread ? ({ '--reply-cap': '144px' } as CSSProperties) /* story 5048 T0 ②d: 128 → 144 — the hover time is 16 px now (it was 10): 36 gutter + 36 button + 72 time */ : undefined}>
          {/* story 4887 (UI-4 P6-a · AC3 «답글 아이콘 상시»): the first reply used to sit behind a right-click / «⋯» menu (two hands). ONE reply control opens the thread at once, in the place each kind of device can use:
              · a MOUSE (this button — hover-capable, fine pointer): beside the bubble on its outer side, transparent until the row is hovered or holds keyboard focus (WCAG 1.4.13; the repo's HOVER_REVEAL shape — lib/hover-reveal.ts), still in the tab order (opacity, never display:none, on a mouse device);
              · a TOUCH screen (the twin in the time line below): always shown at 44 × 44 right beside «⋯», so the two controls form one row-local cluster that cannot reach into the previous or next message. Each twin is display:none exactly where the other shows (the same two media conditions as «⋯»), so a screen reader or the Tab key meets one.
              Not drawn where no thread can be opened (inside a thread). The accessible name says WHOSE message — a list of these is not dozens of the same name. The continuation's hover time moved out by this button's width (28 px + 4 px gap + 4 px = ml-9 / mr-9) so the two never meet; the column's mouse-only width cap below keeps that time on screen at every window width. */}
          {onOpenThread && (
            <Button
              type="button"
              variant="ghost"
              data-testid="chat-bubble-reply-button"
              aria-label={isMine ? t('replyToMyMessage') : t('replyToMessageFrom', { name: displayName })}
              onClick={handleOpenThread}
              className={`absolute top-0 inline-flex h-7 min-h-0 w-7 min-w-0 items-center justify-center rounded-full border-0 p-0 text-muted-foreground opacity-100 touch:hidden pointer-fine:opacity-0 pointer-fine:group-hover/bubble:opacity-100 pointer-fine:group-focus-within/bubble:opacity-100 pointer-fine:focus-visible:opacity-100 ${isMine && !plainRow ? 'right-full mr-1' : 'left-full ml-1'}`}
            >
              <MessageSquareReply className="size-ds-icon-sm" aria-hidden="true" />
            </Button>
          )}
          {/* Sender name — hidden when grouped */}
          {!isGrouped && (
            <div data-chat-meta="" className="flex items-center gap-1.5">
              <span
                role={isMine ? undefined : 'button'}
                tabIndex={isMine ? undefined : 0}
                onClick={isMine ? undefined : handleOpenProfilePopover}
                onKeyDown={isMine ? undefined : (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleOpenProfilePopover(e); } }}
                // story 5070 — on a touch screen the NAME is no separate press: it is drawn 16 px high and there is no room around it for a 44 px band (the row above ends in its «⋯» · reply buttons' zones and the bubble's own words begin 2 px below — a band
                // would take presses from them), and the avatar beside it opens the SAME profile with its 44 px band (story 5048). `pointer-events-none` on touch leaves the name to a mouse, a keyboard and a screen reader (role · tabIndex stay).
                className={`text-editorial-meta font-medium text-muted-foreground touch:pointer-events-none ${isMine ? '' : 'cursor-pointer hover:underline'}`}
              >
                {displayName}
              </span>
              {isAgent && !isSystemPublisher(message.sender_runtime_type) && (
                // story 5041 (PO 11-27) — «시스템 발행» is the server's own voice, not an agent a person talks to: no «Agent» label on it
                // story #3049(2984-S1) — AgentIdentity 프리미티브(헤어라인+proof-blue 신호
                // dot) 채택, soft-fill 폐지.
                <AgentIdentity />
              )}
              {/* story 4887 (UI-4 P4-a) — the run's time, once, beside the name (fine pointers). A touch screen keeps the time line under each bubble: it is where the touch «⋯» menu button sits (story 4855) and there is no hover to reveal a time */}
              <time className="hidden text-micro text-muted-foreground [@media(pointer:fine)_and_(hover:hover)]:inline" dateTime={message.created_at} data-testid="bubble-head-time"><ViewerDate value={message.created_at} options={VIEWER_TIME_OPTIONS} /></time>
            </div>
          )}

          {/* Content — S8: command 전용 버블(brand·mono·⌘ 태그) vs 일반(리터럴은 dequote 표시).
              story #2035: min-w-0+max-w-full — 부모 컬럼(min-w-0 max-w-[72%] items-start/end)이
              flex-item 자식을 cross-axis에서 stretch가 아닌 shrink-to-fit으로 배치하므로, 이
              말풍선 배경 div 자체에 상한이 없으면 표·코드블록의 min-content가 부모 max-w를
              무시하고 새어나간다(재현·측정 확認 — 아래 근거 참고). max-w-full로 컬럼의 269px
              상한을 이 자식에도 강제해야 안의 pre(overflow-x-auto)·표(overflow-x-auto 래퍼)가
              비로소 자기 박스 안에서 스크롤된다. */}
          {/* story 5066 (K5c-3): the two ends of a correction — never on a tombstone */}
          {!isDeleted && <CorrectionLines correctedById={message.corrected_by?.id ?? null} correctsId={message.corrects ?? null} onGoTo={onGoToMessage} />}
          {isDeleted ? (
            // story #2319 — tombstone placeholder. 색/경고 없이 무채색(story #2299 AC⑤와 같은
            // 규율 — 「끊어짐」은 사실 표시일 뿐 에러가 아니다).
            <div className={`min-w-0 max-w-full rounded-ds-bubble px-3.5 py-2.5 text-sm italic text-ds-ink-2 ${
              isMine ? `rounded-tr-ds-tail ${LAYER.rowOthers}` : `rounded-tl-ds-tail ${LAYER.rowOthers}`
            }`}>
              {t('deletedMessagePlaceholder')}
            </div>
          ) : isBlockedSender && !blockedMessageRevealed ? (
            // story #2349 — tombstone과 다르다: 서버는 내용을 그대로 내려준다. 여기서 클라가
            // 가리고, "보기"로 펼칠 수 있어야 한다(PO 규격 — 되돌릴 수 없는 tombstone과 구분).
            <div className={`min-w-0 max-w-full rounded-ds-bubble px-3.5 py-2.5 text-sm italic text-ds-ink-2 ${
              isMine ? `rounded-tr-ds-tail ${LAYER.rowOthers}` : `rounded-tl-ds-tail ${LAYER.rowOthers}`
            }`}>
              {t('blockedSenderMessagePlaceholder')}{' '}
              <button
                type="button"
                data-copy-ui=""
                onClick={() => setBlockedMessageRevealed(true)}
                className="not-italic underline underline-offset-2 hover:text-foreground touch:inline-flex touch:min-h-ds-touch touch:min-w-ds-touch touch:items-center touch:justify-center"
              >
                {/* story 5079 — «보기» ends the placeholder's sentence: on a touch screen it is a 44 × 44 button (a taller box, not a transparent band — a band would lie over the sentence's last words and take a long press that starts a text selection) */}
                {t('blockedSenderMessageReveal')}
              </button>
            </div>
          ) : chatOnly && (approvalTarget || (chatCard && !chatOnlyCardIsReadable(chatCard))) ? (
            <OnMainComputerLine what="card" words={message.content} />
          ) : approvalTarget ? (
            <ApprovalRequestCard
              target={approvalTarget}
              eventDefinitionsByKey={eventDefinitionsByKey}
              gateByKey={gateByKey}
            />
          ) : chatCard ? (
            <ChatCard card={chatCard} />
          ) : blockAnswerLine && !isAgent ? (
            // story 5062 (K2): a person's press on a card, said in their name — one quiet line (the words the server wrote stay in `content`: an older web and the agent read those)
            <p data-testid="chat-block-answer-line" className="m-0 flex min-w-0 max-w-full items-center gap-1.5 text-ds-small text-ds-ink-2 [overflow-wrap:anywhere]">
              <Icon name="check_circle" className="shrink-0 text-ds-done" />
              <span className="min-w-0">{t(blockAnswerLine.form ? 'blockFormBy' : 'blockChoicesBy', { name: displayName, label: blockAnswerLine.label })}</span>
            </p>
          ) : chatBlocks && !eventTarget ? (
            <>
            {ownWordsBesideCard && (
              <div data-testid="chat-bubble-blocks-words" className={`min-w-0 max-w-full text-sm leading-normal ${isMine ? 'text-ds-on-mine' : 'text-foreground'} [overflow-wrap:anywhere]`}>
                <ReportMessageSummary
                  messageId={message.id} content={displayContent} messageKind={message.message_kind} isMine={isMine} coveredByCard={null}
                  references={message.references} entityStatusByKey={entityStatusByKey}
                  onOpenReadingPanel={onOpenReadingPanel} eventDefinitionsByKey={eventDefinitionsByKey}
                />
              </div>
            )}
            <div data-testid="chat-bubble-blocks" className="min-w-0 max-w-full"><ChatBlocks blocks={chatBlocks} conversationId={message.conversation_id ?? message.memo_id} messageId={message.id} answers={blockAnswers} preset={message.preset ?? null} updated={message.updated ?? null} /></div>
            </>
          ) : eventTarget && eventBlockTemplate ? (
            <EventBlockCard
              template={eventBlockTemplate}
              payload={eventTarget.payload}
              refs={eventTarget.refs}
              definition={eventDefinitionsByKey?.[eventTarget.event_key] ?? null}
            />
          ) : serverCommand ? (
            <ServerCommandResultCard
              content={message.content}
              serverCommand={serverCommand}
              onFillComposer={onFillComposer}
            />
          ) : hitlRequest ? (
            <HitlApprovalCard
              request={hitlRequest}
              createdAt={message.created_at}
              answer={hitlAnswer}
              onRespond={onRespondHitl!}
            />
          ) : isCmd ? (
            // story 4887 (UI-4 P4-c) — the runtime-command bubble is a ds Card with a ds Chip («커맨드»); the /name and its args keep their reading order and the args still go through ChatMarkdown.
            <Card data-testid="command-bubble" className="min-w-0 max-w-full px-3 py-2">
              <div className="mb-1">
                <Chip icon="terminal">{t('commandTag')}</Chip>
              </div>
              {/* story #3129 — 커맨드 렌더도 args 안의 참조 토큰(`[제목](entity:type:id)`)은
                  링크/칩으로 풀려야 한다. `/cmdName`만 code로 고정하고, args는 일반 메시지와
                  동일한 ChatMarkdown 경로(references·엔티티 칩 SSOT 공유)로 넘긴다 — args가
                  순수 텍스트뿐이면 마크다운 매치가 없어 기존과 동일하게 보인다(회귀 0). */}
              <code className="font-mono text-ds-body text-ds-ink">/{cmdName}</code>
              {args && (
                <div className="mt-0.5 font-mono text-ds-body text-ds-ink-2 [&_p]:mb-0">
                  <ChatMarkdown
                    content={args}
                    isMine={false} /* story 5048 T0 ①: the args sit on the command Card's own (light) face, not on the own-message face — the on-mine colours would be white on white */
                    references={message.references}
                    entityStatusByKey={entityStatusByKey}
                    onOpenReadingPanel={onOpenReadingPanel}
                    eventDefinitionsByKey={eventDefinitionsByKey}
                  />
                </div>
              )}
            </Card>
          ) : eventTextFallback ? (
            // story 5067 (K1b · from 4906): an event message with no card template is drawn as the SAME card as the template card (the blocks' own `BlockCard`) — its head · words · list are the card's own parts; a person's own words stay a bubble
            <div data-testid="chat-bubble-text" data-event-card="text" className="min-w-0 max-w-full">
              <EventTextFallback
                content={message.content} eventKey={eventTarget?.event_key} payload={eventTarget?.payload}
                refs={eventTarget?.refs as Record<string, unknown> | undefined}
                definition={eventTarget?.event_key ? eventDefinitionsByKey?.[eventTarget.event_key] : null}
                eventDefinitionName={(key) => eventDefinitionsByKey?.[key]?.name ?? undefined}
                renderWords={(words) => <ChatMarkdown content={words} isMine={false} references={message.references} entityStatusByKey={entityStatusByKey} onOpenReadingPanel={onOpenReadingPanel} eventDefinitionsByKey={eventDefinitionsByKey} />}
              />
            </div>
          ) : noVisibleText ? (
            hasAttachments ? null : (
              // story #4197·#4200(유나 확정) — 보여 줄 글자도 첨부도 없는 메시지. 빈 말풍선 대신 «삭제된 메시지»와
              // 같은 틀(italic muted·bg-ds-background·경고색·펼치기 없음).
              <div className={`min-w-0 max-w-full rounded-ds-bubble px-3.5 py-2.5 text-sm italic text-ds-ink-2 ${
                isMine ? `rounded-tr-ds-tail ${LAYER.rowOthers}` : `rounded-tl-ds-tail ${LAYER.rowOthers}`
              }`} data-testid="chat-bubble-empty-placeholder">
                {t('emptyMessagePlaceholder')}
              </div>
            )
          ) : wordsAllCovered ? null : (
            /* story #2921 S4(유나 확定) — 버블=무채 panel(내 메시지=blue-soft). 옛
               bg-primary(solid 채색)+text-primary-foreground(흰 글자)를 proof-blue-soft
               (밝은 틴트)+text-foreground(어두운 ink)로 — Proof Capsule과 같은 어휘(옅은
               배경 위 ink, 색은 아이콘/배지가 진다는 #2420 규율과 동형). */
            // story 4887 (UI-4 P4-b · AC3 B3) — an AGENT's message has no bubble: the head line above (name · tag · time) says who, and the text sits on the page. A person's message (mine or another person's) keeps its bubble — it is the bubble that tells the two kinds apart at a glance (B3: «에이전트 글만 말풍선 없는 평문»).
            <div data-testid="chat-bubble-text" className={`min-w-0 max-w-full text-sm leading-normal ${isMine ? 'text-ds-on-mine' : 'text-foreground'} [overflow-wrap:anywhere] ${
              plainRow
                ? `rounded-lg ${isMine ? LAYER.rowMine : LAYER.rowOthers} px-3 py-2`
                : isMine
                  ? `rounded-ds-bubble rounded-tr-ds-tail ${LAYER.rowMine} px-3.5 py-2.5`
                  : isAgent
                    ? `rounded-ds-bubble rounded-tl-ds-tail ${LAYER.rowOthers} px-3.5 py-2.5`
                    : `rounded-ds-bubble rounded-tl-ds-tail ${LAYER.rowOthers} px-3.5 py-2.5`
            }`} data-bubble={plainRow ? 'plain' : 'filled'}>
              {/* story #ec57c80c(v2 3호) — report성 밀도 재설계는 에이전트 메시지에만
                  적용한다(진단·처방 전부 "에이전트 report성 메시지" 범위, human 메시지는
                  무변경). ReportMessageSummary 내부가 발동 조건(computeReportDensity) 미충족
                  이면 곧바로 ChatMarkdown으로 폴백하므로 인간 메시지 경로는 항상 원본 그대로. */}
              {isAgent ? (
                <ReportMessageSummary
                  messageId={message.id} content={displayContent} messageKind={message.message_kind} isMine={isMine} coveredByCard={coveredByCard}
                  references={message.references} entityStatusByKey={entityStatusByKey}
                  onOpenReadingPanel={onOpenReadingPanel} eventDefinitionsByKey={eventDefinitionsByKey}
                />
              ) : (
                <ChatMarkdown content={displayContent} isMine={isMine} references={message.references} entityStatusByKey={entityStatusByKey} onOpenReadingPanel={onOpenReadingPanel} eventDefinitionsByKey={eventDefinitionsByKey} />
              )}
            </div>
          )}

          {underRefsShown && underRefs && (
            <div data-testid="chat-bubble-under-refs" className="min-w-0 max-w-full"><UnderRefsCard refs={underRefs} /></div>
          )}

          {/* story 5059 (A) — the object the agent's words point at, drawn as the card the viewer's own rights allow (ChatCard reads it for the viewer). Not for the other shapes (approval · event · command · hitl): they are drawn whole above. */}
          {unfurlRef && !approvalTarget && !serverCommand && !hitlRequest && !isCmd && !(eventTarget && eventBlockTemplate) && !eventTextFallback && (
            <div data-testid="chat-bubble-unfurl" className="min-w-0 max-w-full">
              <ChatCard card={message.unfurl} />
            </div>
          )}

          {/* story #4430 — right under the sender's own bubble, above the suggestion/reference rows */}
          {!isDeleted && <WithheldDeliveryLine withheld={message.delivery_withheld} isMine={isMine} />}
          {/* story 5032 (C2) — who the server really delivered it to (agents by name · people as a count) */}
          {!isDeleted && <DeliveryDecisionLine decision={message.delivery_decision} isMine={isMine} nameOf={deliveryNameOf ?? (() => undefined)} />}
          {!isDeleted && <DeliveryTimingLine mode={message.delivery_mode} log={message.delivery_log} isMine={isMine} nameOf={deliveryNameOf ?? (() => undefined)} />}

          {/* story #2349(유나 design:changes) — "보기"로 펼친 뒤 되돌릴 문턱이 없으면
              "이걸 누르면 계속 보이나?"가 걸려 아예 안 누르게 된다(가리기+확認 가능을 둘 다
              주려던 설계가 반만 서는 것). 되돌릴 수 있어야 눌러 볼 수 있다. */}
          {!isDeleted && isBlockedSender && blockedMessageRevealed && (
            <button
              type="button"
              data-copy-ui=""
              onClick={() => setBlockedMessageRevealed(false)}
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground touch:inline-flex touch:min-h-ds-touch touch:min-w-ds-touch touch:items-center touch:justify-center"
            >
              {/* story 5079 — «숨기기» stands on its own line under the message: on a touch screen it is a taller button (a band would lie over the time line's «⋯» · reply buttons just below it) */}
              {t('blockedSenderMessageHide')}
            </button>
          )}

          {/* story #2283 — 보낸 직후 그 메시지 바로 아래에서 한 번 제안(작성자 본인에게만,
              isMine 게이트는 컴포넌트 내부에서 건다). ⛔남의 메시지엔 안 뜬다. tombstone된
              메시지엔 제안할 실 내용이 없다(story #2319). */}
          {!chatOnly && !isCmd && !isDeleted && !hitlRequest && !approvalTarget && !chatCard && !(eventTarget && eventBlockTemplate) && <ReferenceSuggestionRow messageId={message.id} content={message.content} isMine={isMine} projectId={projectId} />}

          {/* story #2638(P3=B1) — «승인 주시면»류 의도 문구를 말로만 쓰고 실제 기제(상신·완료
              전환·배정)를 안 거는 재발을 능동 제안으로 잡는다. ReferenceSuggestionRow와 동일
              게이트(isMine·비명령·비삭제) — 두 제안이 동시에 뜨는 것 자체는 막지 않는다(서로
              다른 축의 별개 제안이라 배타적일 이유가 없다). */}
          {!chatOnly && !isCmd && !isDeleted && !hitlRequest && !approvalTarget && !chatCard && !(eventTarget && eventBlockTemplate) && (
            <IntentSuggestionCard
              messageId={message.id}
              content={message.content}
              isMine={isMine}
              entityStatusByKey={entityStatusByKey}
            />
          )}

          {/* Attachments — a54ddc16: auth-gated 서명 라우트 경유(public 직링크 미사용).
              이미지=AttachmentImage(3상태 render)·오디오/비디오=AttachmentMedia(story #2051,
              [재생] 누르기 전엔 fetch 0)·그 외=AttachmentFile(클릭 시 서명 다운로드).
              story #2319 미완 — tombstone된 메시지의 첨부는 그리지 않는다(2차 방어. 서버가
              이미 응답에서 빼고 authorize도 거부하므로 이 게이트가 빠져도 안전하지만, 화면이
              서버 계약을 스스로 어기지 않는다는 것을 명시한다). */}
          {!isDeleted && message.attachments && message.attachments.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {imageAttachmentEntries.map(({ att, imageIndex }, i) => {
                const href = att.url;
                if (!href) return null;
                const label = att.name ?? att.filename ?? t('attachmentFileAlt');
                if (chatOnly && !att.content_type?.startsWith('image/')) return <ReceivedFile key={href} conversationId={attachmentConversationId} messageId={message.id} index={i} name={label} size={att.size} locale={locale} />; // (story 5232 C: a line «on the main computer» where the app cannot save a file)
                if (imageIndex !== undefined && att.content_type?.startsWith('video/')) {
                  // story #5002 — 영상: 칸을 누르면 사진처럼 크게 보기(라이트박스)가 열리고 재생은 거기서.
                  return (
                    <AttachmentMedia
                      key={href ?? i}
                      storedUrl={href}
                      conversationId={attachmentConversationId}
                      label={label}
                      kind="video"
                      onOpen={() => setLightboxIndex(imageIndex)}
                    />
                  );
                }
                if (imageIndex !== undefined) {
                  const receive = chatOnly ? { messageId: message.id, index: i, size: att.size, locale } : undefined; // (story 5254: on the second computer the picture is drawn small — its ORIGINAL is received by the same path as any other file)
                  return (
                    <AttachmentImage
                      key={href ?? i}
                      storedUrl={href}
                      conversationId={attachmentConversationId}
                      alt={label}
                      onOpen={() => setLightboxIndex(imageIndex)}
                      receive={receive}
                    />
                  );
                }
                const isAudio = att.content_type?.startsWith('audio/');
                const isVideo = att.content_type?.startsWith('video/');
                if (isAudio || isVideo) {
                  return (
                    <AttachmentMedia
                      key={href ?? i}
                      storedUrl={href}
                      conversationId={attachmentConversationId}
                      label={label}
                      kind={isAudio ? 'audio' : 'video'}
                    />
                  );
                }
                return (
                  <AttachmentFile
                    key={href ?? i}
                    storedUrl={href}
                    conversationId={attachmentConversationId}
                    label={label}
                    Icon={getFileIcon(att.content_type)}
                    contentType={att.content_type}
                    assetId={att.asset_id}
                    onOpenPanel={
                      onOpenReadingPanel
                        ? (t) => onOpenReadingPanel({ kind: 'attachment', ...t })
                        : undefined
                    }
                  />
                );
              })}
            </div>
          )}

          {/* story #4443 PR2 — the viewer's zone and locale (was ko-KR in the runtime's zone: «오전 07:32» in en too) */}
          {/* story 4855 — touch-only «⋯» opens the menu (a long press on the text is the platform's selection).
              Shown where the primary pointer is coarse OR nothing can hover (a device that reports a fine primary pointer — a stylus source, a tablet with a mouse — but cannot hover would otherwise never show it).
              Absolutely placed beside the time (never over it, never pushing it) and out of the way of the text. */}
          <span
            data-chat-meta=""
            data-testid="bubble-meta-line"
            // story 4887 (UI-4 P4-a) — where a mouse can hover (fine pointer + hover): the first message of a run has no time line (its head has the time); a continuation keeps its time for screen readers (sr-only) and shows it beside the bubble while the row is hovered OR holds the keyboard focus (WCAG 1.4.13: what hover reveals, focus reveals too — a link or button inside the bubble). Everywhere else (touch · a stylus that cannot hover) the line stays under the bubble as before — the touch «⋯» button sits on it (story 4855)
            className={isGrouped
              ? (isMine && !plainRow
                ? 'relative inline-block [@media(pointer:fine)_and_(hover:hover)]:sr-only [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:not-sr-only [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:absolute [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:bottom-0 [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:right-full [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:mr-[var(--reply-room,8px)] [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:whitespace-nowrap [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:not-sr-only [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:absolute [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:bottom-0 [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:right-full [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:mr-[var(--reply-room,8px)] [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:whitespace-nowrap'
                : 'relative inline-block [@media(pointer:fine)_and_(hover:hover)]:sr-only [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:not-sr-only [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:absolute [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:bottom-0 [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:left-full [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:ml-[var(--reply-room,8px)] [@media(pointer:fine)_and_(hover:hover)]:group-hover/bubble:whitespace-nowrap [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:not-sr-only [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:absolute [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:bottom-0 [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:left-full [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:ml-[var(--reply-room,8px)] [@media(pointer:fine)_and_(hover:hover)]:group-focus-within/bubble:whitespace-nowrap')
              : 'relative inline-block [@media(pointer:fine)_and_(hover:hover)]:hidden'}
            // story 4887 (UI-4 P6-a) — the room the mouse reply button takes beside the bubble; only where that button is drawn (inside a thread it is not, and the hover time keeps its old 8 px)
            style={onOpenThread ? ({ '--reply-room': '36px' } as CSSProperties) : undefined}
          >
            <time className="text-micro text-muted-foreground" dateTime={message.created_at}><ViewerDate value={message.created_at} options={VIEWER_TIME_OPTIONS} /></time>
            <Button
              type="button"
              variant="ghost"
              data-testid="chat-bubble-menu-button"
              aria-label={t('messageActions')}
              onClick={handleOpenMenuButton}
              className={`absolute top-1/2 hidden h-8 min-h-0 w-8 min-w-0 -translate-y-1/2 items-center justify-center rounded-full border-0 p-0 text-muted-foreground touch:inline-flex ${isMine && !plainRow ? 'right-full mr-1' : 'left-full ml-1'}`}
            >
              <MoreHorizontal className="size-ds-icon-sm" aria-hidden="true" />
              {/* story 5107 — the «⋯» body is already a 44 box on touch (ui Button `touch:min-h/min-w-ds-touch` beats `min-h-0 min-w-0`): no press band is drawn (story 5048's 6 px band made it a 56 box that lay over the reply twin). The twin starts 4 px beyond it (ml/mr-13). */}
            </Button>
            {onOpenThread && (
              <Button
                type="button"
                variant="ghost"
                data-testid="chat-bubble-reply-button-touch"
                aria-label={isMine ? t('replyToMyMessage') : t('replyToMessageFrom', { name: displayName })}
                onClick={handleOpenThread}
                className={`absolute top-1/2 hidden h-11 min-h-0 w-11 min-w-0 -translate-y-1/2 items-center justify-center rounded-full border-0 p-0 text-muted-foreground touch:inline-flex ${isMine && !plainRow ? 'right-full mr-13' : 'left-full ml-13'}`}
              >
                <MessageSquareReply className="size-ds-icon-sm" aria-hidden="true" />
              </Button>
            )}
          </span>

          {/* AC5: 답글 수 표시 — reply_count > 0 */}
          {replyCount > 0 && (
            <button
              type="button"
              onClick={handleOpenThread}
              data-chat-meta=""
              // story 5070 — «N개의 답글» is a real 44 px target on a touch screen (a taller button, not a band: a band here would lie over the «⋯» · reply buttons of the time line above — the row is only as tall as it needs, 20 px more on a row that has replies)
              className="mt-0.5 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-ds-action-soft touch:mt-2.5 touch:min-h-ds-touch"
            >
              <MessageSquare className="h-3 w-3" />
              {t('replyCount', { count: replyCount })}
              {lastReplyAt && (
                <span className="font-normal text-muted-foreground"><ViewerDate value={lastReplyAt} options={VIEWER_TIME_OPTIONS} /></span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* story #3986(클래스 «거짓 성공 표시») — 컨텍스트 메뉴 「복사」 실패 안내
          (메시지 내용 자체는 위 버블에 이미 선택 가능하게 떠 있다). */}
      {copyMessageFailed ? (
        <p role="alert" className={`mt-0.5 text-xs text-destructive ${isMine ? 'text-right' : 'text-left'}`}>
          {tc('copyFailedSelectManually')}
        </p>
      ) : null}

      {/* AC1/AC2: 컨텍스트 메뉴 */}
      {contextMenu && (() => {
        const menu = (given?: { onCopyImage: () => void; onSaveImage: () => void }) => {
          // story 5254: on the second computer the browser's own «save image» is refused by the window — the picture's «받기» card under it is the save; the menu keeps only «copy»
          const imageActions = given && chatOnly ? { onCopyImage: given.onCopyImage } : given;
          return (
          <MessageContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            isMine={isMine}
            onReply={handleOpenThread}
            onCopy={handleCopy}
            selectedText={contextMenu.selectedText}
            onCopySelection={handleCopySelection}
            onDelete={onDelete ? handleDelete : undefined}
            onClose={() => setContextMenu(null)}
            citeAction={citeAction}
            isDeleted={isDeleted}
            onBlock={onBlockUser}
            imageActions={imageActions}
          />
          );
        };
        const image = contextMenu.image;
        // story 5073 — the picture's actions (and the toast hook they need) exist only while the menu of a picture is open
        return image ? <ImageActionsHost image={image} scope={{ conversationId: attachmentConversationId }}>{(actions) => menu(actions)}</ImageActionsHost> : menu();
      })()}

      {onDelete ? (
        <ConfirmDialog
          open={confirmDeleteOpen && !isDeleted}
          onOpenChange={(open) => { setConfirmDeleteOpen(open); if (!open) returnFocusToRow(); }}
          title={t('deleteMessageConfirmTitle')}
          description={t('deleteMessageConfirmBody')}
          confirmLabel={tc('delete')}
          cancelLabel={tc('cancel')}
          tone="danger"
          onConfirm={handleConfirmDelete}
        />
      ) : null}

      {/* story #2349 — "상대 프로필" 진입점 */}
      {profilePopover && (
        <SenderProfilePopover
          x={profilePopover.x}
          y={profilePopover.y}
          name={displayName}
          rawName={message.sender_name}
          isAgent={isAgent}
          avatarUrl={message.sender_avatar_url ?? null}
          runtimeType={isAgent ? message.sender_runtime_type : null}
          onClose={() => setProfilePopover(null)}
          onBlock={onBlockUser}
        />
      )}

      {/* story #2037 — 이미지 첨부 확대 뷰 */}
      {lightboxIndex !== null && (
        <ImageLightbox
          items={lightboxItems}
          startIndex={lightboxIndex}
          conversationId={attachmentConversationId}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </>
  );
}
