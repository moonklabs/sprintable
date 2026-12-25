'use client';

import { MissedLinesStrip } from './missed-lines-strip';
import { useCatchUp } from './use-catch-up';
import { useRegisterRoomSend } from '@/components/command-palette/command-palette-context';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { throwForFailedResponse } from '@/lib/chat-attachment-error';
import { throwIfTooLong } from '@/lib/message-too-long';
import { sendPairedFile } from '@/lib/paired-composer';
import { LAYER } from '@/components/ds/layers';
import { ComposeMovedNotice } from './compose-moved-notice';
import { useSendAttempts } from './use-send-attempts';
import { ChevronLeft, RefreshCw } from 'lucide-react';
import { UnconnectedAgentBand } from './unconnected-agent-band';
import { UnconnectedAgentStartBand } from './unconnected-agent-start-band'; // story 5212: the one-agent band, with «이 컴퓨터에서 켜기» inside the Mac app
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { isSystemPublisher } from '@/lib/runtime-capabilities';
import { pickIGaJosa } from '@/lib/korean-particle';
import { ChatBubble } from './chat-bubble';
import { getEntityHref } from './embed-card';
import { continuesRun } from './timeline-grouping';
import { ConnectionLostBanner } from './connection-lost-banner';
import type { PresenceStatus } from './presence-dot';
import { CommandHintNotice, type BlockedHint } from './command-hint-notice';
import { AgentWakeNotice } from './agent-wake-notice';
import { agentsStillToWake, recalledAgentWake } from '@/lib/chat/agent-wake';
import { ReferenceDropNotice, parseDroppedReferences, type DroppedReference } from './reference-drop-notice';
import { ChatInput, type CommandTarget } from './chat-input';
import { SupportLauncherClearance } from '@/components/support-widget/support-launcher-clearance';
import { useRoomFileDrop } from './use-room-file-drop';
import { ThreadPanel } from './thread-panel';
import { hasGap, joinFilled, readGap, type KnownEnd } from './chat-gap-fill';
import { ReadingPanel, type ReadingPanelTarget } from './reading-panel';
import { useReadingPanelStack } from './use-reading-panel-stack';
import { ReadingPanelOrigin, ReadingPanelProvider } from './reading-panel-context';
import { buildChatReturnToken, withChatReturn } from '@/lib/chat-return-href';
import { readingPanelLayout } from './reading-panel-layout';
import { createReadMark } from './read-mark';
import type { ChatMessage, DeliveryMode, SendAttachment } from '@/hooks/use-chat-sse';
import { useIsMobile } from '@/hooks/use-mobile';
import { normalizeToMessage, sentMessageFromAnswer, useChatSse, type SseWorkingPayload } from '@/hooks/use-chat-sse';
import { isHitlReply, parseHitlRequest } from '@/lib/hitl-classifier';
import type { HitlAnswer } from './hitl-approval-card';
import type { EntityStatusFetchState } from '@/components/chat/entity-status-labels';
import { useEntityStatusBatchFetch } from '@/hooks/use-entity-status-batch';
import { useGateBatchFetch } from '@/hooks/use-gate-batch';
import type { CardState as GateCardState } from '@/components/chat/approval-request-card';
import type { EventDefinitionSummary } from '@/lib/block-template';
import { useMessageRangeSelection } from '@/hooks/use-message-range-selection';
import { CitationComposeBar, type CitationSaveState } from './citation-compose-bar';
import { StoryPickerDialog } from '@/components/canvas/story-picker-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ds/error-state';
import { useToast } from '@/components/ui/toast';
import { applyKnownBlockAnswers, onChatBlockAnswered, withBlockAnswer } from '@/lib/chat-block-answers';
import { announceChatMessageDeleted, knownDeletedAt, onChatMessageDeleted, tombstoneKnownDeleted, withMessageTombstoned } from '@/lib/chat-message-deleted';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { fetchWithAuth } from '@/lib/db/client';
import { insidePhoneApp, phoneCarriesBytes, useChatOnlyScreen } from '@/lib/chat-only-screen';
import { onChatMessageUpdated, withMessageRefreshed } from '@/lib/chat-message-updated';
import { actorRowLabels } from '@/lib/member-display';
import { useChatRail } from '@/app/(authenticated)/chats/chat-rail-context';
import { useFlatHref } from '@/hooks/use-flat-href';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { formatViewerDate } from '@/lib/viewer-time-zone';
import { CHAT_API_PREFIX } from '@/lib/chat-api-prefix';
import { Button } from '@/components/ds/button';
import { RoomSearchBar } from './room-search-bar';
import type { RoomSearchHit } from './use-room-search';

interface ChatViewProps {
  threadId: string;
  currentTeamMemberId: string;
  projectId?: string;
  apiPrefix?: string;
  // story #2032 AC4: ESC로 나갈 목적지. router.replace()로 이동한다(router.back()/
  // window.history.back() 직접호출 금지 — [[feedback-history-back-nextjs]] 하우스룰,
  // #2266이 이미 이 페이지의 헤더 백버튼에 적용한 것과 동일 패턴).
  backHref?: string;
  // S8 #2: pre-send capability 경고 대상(에이전트 participant runtime). 빈 배열이면 경고 미표시(graceful).
  commandTargets?: CommandTarget[];
  // 1aeecdde P2: 에이전트 member_id → presence_status(연결축 dot). 없으면 dot 미표시(graceful).
  presenceById?: Record<string, PresenceStatus>;
  // Deeplink (ade2d6d5): 진입 시 스크롤+하이라이트할 메시지 id(?messageId=). 없으면 일반 동작(하단 스크롤).
  scrollToMessageId?: string;
  // story #1977(트랙B): #1976 read state 계약(last_read_at)의 caller 값. undefined=아직 로드
  // 전(meta fetch 레이스, "여기부터 안읽음" 마커 계산을 그 값 도착까지 보류) · null=한 번도 안
  // 읽음(모든 타인 메시지 앞에 마커) · string=그 시각 이후 타인 메시지 앞에 마커.
  initialLastReadAt?: string | null;
  // story #2942(2921-S5) — composer STEER 모드의 대상 피커. 대화 참가자로 한정해야
  // (doc steer-event-axis-design-2927 §4) POST /events/publish의 conversation_id 오버라이드
  // fail-closed(§2 보강, 422 conversation_target_mismatch)를 애초에 안 만난다. 없으면(구
  // 호출부·비-2942 화면) STEER 토글 자체를 숨긴다(graceful — 신규 표면 0 강제 아님).
  // story #3194 — type/verified 추가(둘 다 optional·graceful). verified는 agent_verify.py::
  // get_verified_map()과 같은 정의(#2751 설계②가 워크포스 "연결 안 됨" 배지에 쓰는 그 판별자,
  // 발명 0) — false=stdio verify 미완주. undefined/null/human이면 미연결 배너 미표시.
  participants?: { member_id: string; name: string | null; type?: string; verified?: boolean | null; runtime_type?: string | null }[];
  // story #3831(UX-v3·FE 3·오늘) — 「오늘」의 지시 한 줄이 여기까지 오면 이 값으로 컴포저를
  // 채운다. 새 프리필 기전을 짓지 않는다 — #92f00dc4 prefillCommand(모호 명령 후보 클릭)와
  // 동일 경로를 그대로 재사용(마운트 시 1회 시드).
  initialComposeText?: string;
  /** story 4906 — a line above the composer saying the text in it was moved here from «홈» and not sent (and why). Gone once the person sends or clears the text. */
  composeNotice?: string;
  /** story 4906 — the id of the hand-over that brought the line here (the URL's `composeNote`): the note's «done» memory is per room + id, so a reload of the same hand-over stays quiet and a later hand-over is new. */
  composeNoticeId?: string;
  /** story 5060 — a number that grows each time the room's header asks to open «find in this room» (the phone's magnifier · the desktop's button); 0/absent = never asked. ⌘F inside the room opens it too. */
  searchSignal?: number;
}

/** story 5060 — the one shape the messages road answers: `{ data: [...], meta: {...} }`. Anything else is a failed read (never guessed into a page). */
async function readMessagesPage(res: Response): Promise<{ data: Record<string, unknown>[]; meta: Record<string, unknown> } | null> {
  const body = await res.json() as { data?: unknown; meta?: unknown };
  if (!Array.isArray(body.data)) return null;
  return { data: body.data as Record<string, unknown>[], meta: (body.meta ?? {}) as Record<string, unknown> };
}

interface MessageGroup {
  date: string;
  messages: ChatMessage[];
}

// story 5060 — the deep link used to climb older pages one by one (10 × 50 = the latest ~500 lines only). It now reads the window AROUND the line in one call (`?around=`), however old the line is.
/** one row of the room's working list as the server tells it — by GET /working and by the SSE `conversation.working` event alike; `host_run` (a desktop host runs this agent) rides on the row itself */
type WorkingRow = { member_id: string; host_run?: boolean; /** story 5245: what the agent does now — ONE word of the closed list the server keeps (`DOING_WORDS`), only on the line of a room whose message started the turn; anything else is not drawn */ doing?: string };
const NO_WORKING_ROWS: WorkingRow[] = [];
const NO_MESSAGES: ChatMessage[] = []; // (one array: an effect that lists it does not run again)
/** story 5245: the closed list of «what it does now» (the server's `SESSION_DOING_WORDS`) — a word outside it draws nothing; a test holds this list to the server's */
export const DOING_WORDS = ['read', 'edit', 'run', 'search', 'web', 'think', 'write', 'ask', 'tool'] as const;
export type DoingWord = (typeof DOING_WORDS)[number];
const asDoingWord = (v: unknown): DoingWord | null => (typeof v === 'string' && (DOING_WORDS as readonly string[]).includes(v) ? (v as DoingWord) : null);
type TypingAgent = { id: string; name: string; hostRun: boolean; doing: DoingWord | null };
const NO_TYPING_AGENTS: TypingAgent[] = []; // (one array for «none», so a room with no list does not make a new one every render)
/** the working list as the screen needs it: names from the CURRENT target list (put on when drawn — the parent rebuilds that list on every render, so nothing may be read or remembered by it), `hostRun` true ONLY for a row that says so */
function namedWorkingAgents(rows: readonly WorkingRow[], targets: ReadonlyArray<{ agentId: string; agentName?: string }> | undefined): TypingAgent[] {
  if (rows.length === 0) return NO_TYPING_AGENTS;
  return rows
    .map((w) => ({ id: w.member_id, name: (targets ?? []).find((tg) => tg.agentId === w.member_id)?.agentName, hostRun: w.host_run === true, doing: asDoingWord(w.doing) }))
    .filter((a): a is TypingAgent => !!a.name);
}

/** story 5245: the one line of «what it does now» — every key written out (no key is built from the word), so a key nobody reads is found by the guard. No word → the line as it always was. */
function doingLine(t: (key: string, values?: Record<string, string | number>) => string, doing: DoingWord | null, name: string): string {
  switch (doing) {
    case 'read': return t('doingRead', { name });
    case 'edit': return t('doingEdit', { name });
    case 'run': return t('doingRun', { name });
    case 'search': return t('doingSearch', { name });
    case 'web': return t('doingWeb', { name });
    case 'think': return t('doingThink', { name });
    case 'write': return t('doingWrite', { name });
    case 'ask': return t('doingAsk', { name });
    case 'tool': return t('doingTool', { name });
    default: return t('isTyping', { name });
  }
}

// story #3493 — 날짜 구분선(day divider)은 "기록"도 "약속"도 아니다(개별 시각이 decay하는
// 값이 아니라, 그 날 하루 전체를 대표하는 고정 달력 라벨 — formatRelativeTime을 쓰면 그룹
// 헤더가 시간이 지나며 "3일 전"으로 계속 바뀌어 구분선 목적과 어긋나고, formatScheduledAt은
// 시각·TZ 접미사가 붙어 날짜 전용 헤더에 맞지 않는다). schedule-format.ts의 toDateKey와
// 같은 방식(Intl.DateTimeFormat 직접 호출 — 새 포맷 함수 신설 아님, 기존 정본과 동형 패턴)
// 으로 하드코딩 'ko-KR'만 실제 locale로 교정한다. PR 분류표에 "기록/약속 밖(날짜 구분선)"으로
// 별도 표기.
// story #4443 PR2b — grouped and labelled by the viewer's day (one zone for both); not known yet → one group, no label (never UTC)
function groupByDate(messages: ChatMessage[], locale: string, displayTimezone: string | null): MessageGroup[] {
  const groups: Record<string, ChatMessage[]> = {};
  for (const msg of messages) {
    const date = formatViewerDate(msg.created_at, locale, displayTimezone, { year: 'numeric', month: 'long', day: 'numeric' }) ?? '';
    (groups[date] ??= []).push(msg);
  }
  return Object.entries(groups).map(([date, msgs]) => ({ date, messages: msgs }));
}

// story #3081(정본 ⑤) — 재연결·focus 재조회(before 없는 fetchMessages 호출)가 서버 최신
// 50개로 통째로 setMessages(data)하면 사용자가 위로 스크롤해 loadMore로 펼쳐 둔 과거
// 페이지가 날아간다. data[0](가장 오래된 신규 항목)보다 더 과거인 prev 항목만 보존해
// 앞에 붙인다 — dedup은 id로(data와 겹치는 구간은 새 값을 신뢰).
export function mergeBackfilledMessages(prev: ChatMessage[], data: ChatMessage[]): ChatMessage[] {
  if (!data.length) return prev;
  const newIds = new Set(data.map((m) => m.id));
  const olderKept = prev.filter((m) => !newIds.has(m.id) && m.created_at < data[0]!.created_at);
  // story 5227: a line that came live AFTER the server made this page is not in it — it stays at the end (it used to vanish until the next read)
  const liveKept = prev.filter((m) => !newIds.has(m.id) && m.created_at >= data[data.length - 1]!.created_at); // (the same instant too: a line is never dropped over a tie)
  return [...olderKept, ...data, ...liveKept];
}

// story #3081(정본 ③) — backfill(fetchMessages 재조회)이 채운 신규 메시지도 addMessage(SSE
// 실시간 수신)와 동일하게 「활성 뷰어가 하단을 보고 있으면 mark-read」돼야 한다. 표시할
// up_to 시각을 판정만 순수함수로 뽑는다(호출 자체는 handleReconnect가 한다).
export function resolveBackfillMarkReadIso(latest: ChatMessage[] | undefined, nearBottom: boolean): string | null {
  if (!latest?.length || !nearBottom) return null;
  return latest[latest.length - 1]!.created_at;
}

// story #3194 — 미연결 에이전트 참가자(본인 제외) 판별을 순수함수로 뽑아 직접 단위테스트
// 가능하게 한다(mergeBackfilledMessages/resolveBackfillMarkReadIso와 동형 관례). verified
// ===false만 대상(undefined/null=판별 불가라 배너 미표시 — agent-management-tab.tsx와 동일
// 안전 방향, 침묵 실패보다 과소표시가 낫다). 판정 자체는 #2751 get_verified_map 그대로(발명
// 0) — 이 함수는 그 결과를 소비만 한다.
//
// [SID:4763 AC8] 시스템 발행(runtime_type 'system-publisher')은 «연결»이라는 개념이 없는 서버 쪽 발신자라(워크포스 상세도 같은 판정으로
// 연결 안내를 감춘다) 정상 연결된 에이전트 대화에서도 «시스템 발행이 아직 연결되지 않았어요» 띠가 떴다 — 실제로 미연결인 에이전트만 센다.
export function filterUnconnectedAgentParticipants(
  participants: { member_id: string; name: string | null; type?: string; verified?: boolean | null; runtime_type?: string | null }[] | undefined,
  currentTeamMemberId: string,
): { member_id: string; name: string | null; type?: string; verified?: boolean | null; runtime_type?: string | null }[] {
  return (participants ?? []).filter(
    (p) => p.member_id !== currentTeamMemberId && p.type === 'agent' && p.verified === false && !isSystemPublisher(p.runtime_type),
  );
}

// [SID:4286 · 유나 결정 1] 미연결 에이전트 한 명 배너 문장 — 배너 조건이 type === 'agent'라 이름이 비면 날것 «?»(«?가 연결되지…»)
// 대신 «이름 없는 에이전트»(common.agentUnnamed)로, 조사(이/가)도 그 폴백 글자에서(«…에이전트가»). en은 관사가 붙는 별도 문장
// («An unnamed agent isn't connected yet — …»). 무거운 ChatView 마운트 없이 테스트하려고 순수 함수로 뽑았다.
export function agentNotConnectedBannerText(
  p: { name: string | null },
  tChats: (key: string, values?: Record<string, string>) => string,
  tc: (key: string) => string,
): string {
  if (!p.name) {
    const fallback = tc('agentUnnamed');
    return tChats('agentNotConnectedBannerUnnamed', { name: fallback, josa: pickIGaJosa(fallback) });
  }
  return tChats('agentNotConnectedBanner', { name: p.name, josa: pickIGaJosa(p.name) });
}

/** story #4444 — a failed block answer that retrying can fix: a server error, a timeout, too many requests. */
function blockFailureIsRetryable(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export function ChatView({ threadId, currentTeamMemberId, projectId, apiPrefix = CHAT_API_PREFIX, backHref: backHrefProp, commandTargets, presenceById, scrollToMessageId, initialLastReadAt, participants, initialComposeText, composeNotice, composeNoticeId, searchSignal }: ChatViewProps) {
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  // story #4231 3차 — 기본 복귀 목적지(대화 목록 · flat)도 현재 프로젝트를 싣는다(넘겨받은 값은 호출처 책임).
  const backHref = backHrefProp ?? flatHref('/chats');
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations('chats');
  // story #3783 — "불러오는 중…", common ns의 기존 loading 키 재사용.
  const tc = useTranslations('common');
  const locale = useLocale();
  const displayTimezone = useViewerTimeZone(); // story #4443 PR2b — the viewer's zone (null until known)
  // story #3194 — 'agents' 네임스페이스의 viewConnectionSettings 키를 그대로 재사용(발명 0,
  // agent-management-tab.tsx의 동일 CTA와 문구 일치).
  const ta = useTranslations('agents');
  const isMobile = useIsMobile();
  const chatOnly = useChatOnlyScreen(); // story 5215: the second computer's screen — no definitions · status · gate reads (none is a row of its table)
  const { addToast } = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef<ChatMessage[]>([]); // story #4761 — the SSE handler reads the list as it is now (the nudge line of a message)
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  // story #3638(유나 디자인 CHANGES 2026-09-07) — 초기 로드(:349) 실패가 messages를
  // 빈 배열로 남겨 「대화를 시작하세요」를 그렸다 — 메시지가 있는 대화를 «없다»고
  // 말하는 §1 클래스(모름을 없음으로 오독). ConnectionLostBanner는 handlePoll 경로
  // 하나만 덮어(SSE 끊김에서만 뜸) 이 자리를 못 막는다. messages.length===0 렌더
  // 분기에서만 소비되므로(성공 뒤 메시지가 있으면 이 플래그가 서 있어도 무해) 별도
  // 호출부 분기 없이 fetchMessages() 공용 함수 레벨에서 갱신한다.
  const [messagesLoadFailed, setMessagesLoadFailed] = useState(false);
  // story #2265(C-7) 저장 조각(2026-07-29) — write 엔드포인트(#2632)가 서서 citeAction을
  // 실제로 켠다. 선택 확定(confirming) 후 스토리 피커를 열어 골라진 스토리에 저장한다.
  const citeSelection = useMessageRangeSelection();
  const orderedMessageIds = useMemo(() => messages.map((m) => m.id), [messages]);
  const [citationPickerOpen, setCitationPickerOpen] = useState(false);
  const [citationSaveState, setCitationSaveState] = useState<CitationSaveState>('idle');
  // story #92f00dc4(doc exec-command-final-spec-92f00dc4 §🎯) — 서버 집행 커맨드 결과 카드의
  // 「모호」 후보 클릭 = 입력창을 해소된 명령으로 채움(즉시 집행 아님). nonce는 같은 텍스트를
  // 두 번 연속 눌러도 ChatInput의 effect가 반응하도록 매 클릭마다 증가시키는 카운터.
  // story #3831 — initialComposeText가 있으면 마운트 시 그 값으로 시드(nonce 0). threadId가
  // 바뀌어도(다른 대화로 재마운트) 이 초기값 계산은 최초 렌더 1회뿐이라 재프리필되지 않는다
  // (useState 초기화자 관례 그대로 — 의도적으로 effect가 아니라 이 자리에 둔다).
  // story 4946 — files dropped on the room (not on the composer's strip) go to the composer as attachments, once per drop
  const [incomingFiles, setIncomingFiles] = useState<{ nonce: number; files: File[] } | null>(null);
  const roomDrop = useRoomFileDrop(useCallback((files: File[]) => setIncomingFiles((prev) => ({ nonce: (prev?.nonce ?? 0) + 1, files })), []));
  // story 5043 (C10) — the moved line is seeded ONCE: a hand-over (`?compose=…&composeNote=<id>`) that this tab already sent or cleared is never put back into the box. The address keeps carrying `compose=` after a send, and a
  // remount of the room (a reload · the room drawn again once its data is in) would seed the SAME words again — the live walk saw the sent draft come back into the box next to a message that was already sent (the person presses Send again:
  // a second copy). The memory is the one the note already keeps (per room + the hand-over's own id, below), read here before the first seed.
  const composeDoneKey = composeNoticeId ? `sprintable:compose-note-done:${threadId}:${composeNoticeId}` : null;
  const [prefillCommand, setPrefillCommand] = useState<{ text: string; nonce: number } | null>(
    () => {
      if (!initialComposeText) return null;
      if (composeDoneKey) { try { if (window.sessionStorage.getItem(composeDoneKey)) return null; } catch { /* storage unreadable: seeded as before */ } }
      return { text: initialComposeText, nonce: 0 };
    },
  );
  const handleFillComposer = useCallback((text: string) => {
    setPrefillCommand((prev) => ({ text, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);
  // story 4906 — the note lives while the moved text is in the composer: it goes when the person has had text there and the box is empty again (sent or cleared).
  // `sawDraft` keeps the first empty report (before the prefill lands) from closing it.
  const [composeNoticeOpen, setComposeNoticeOpen] = useState(true);
  const sawDraftRef = useRef(false);
  // Once the person has sent or cleared the moved line the note is DONE for that hand-over: the marked URL (`?compose=…&composeNote=<id>`) stays in the address bar, and a reload / a visit back to it re-seeds the
  // composer (3831) — without this the note would come back and say «not sent» about a line that was sent (a duplicate-send nudge). The memory is per room + the hand-over's OWN id (never the words, never a hash of
  // them): a later hand-over of the same text into the same room has a new id and is a new note; a picked room (no id) writes nothing. Browser storage, per tab; unreadable → just no memory.
  const noticeDoneKey = composeDoneKey;
  useEffect(() => {
    if (!noticeDoneKey) return;
    try { if (window.sessionStorage.getItem(noticeDoneKey)) setComposeNoticeOpen(false); } catch { /* storage unreadable: the note simply has no memory */ }
  }, [noticeDoneKey]);
  const handleDraftChange = useCallback((draft: string) => {
    if (draft.trim()) { sawDraftRef.current = true; return; }
    if (!sawDraftRef.current) return;
    setComposeNoticeOpen(false);
    setPrefillCommand((p) => (p !== null && p.nonce === 0 ? null : p)); // story 5043: the moved line is not seeded again by a remount of the box (the later fills — a picked candidate — have their own nonce and stay)
    if (noticeDoneKey) { try { window.sessionStorage.setItem(noticeDoneKey, '1'); } catch { /* as above */ } }
  }, [noticeDoneKey]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  // story 5060 — «a window of the past»: after a jump to an old line the list is the window around it, NOT the room's end. While it is, the live paths that assume «the list ends at the newest line» stand aside:
  // a new line (SSE) is counted, not appended; the poll / reconnect read of the latest page is not merged in (it would leave a hole); the read mark is not moved. `awayRef` is what those handlers read (state in a closure would be stale).
  const [awayFromLatest, setAwayFromLatestState] = useState(false);
  const awayRef = useRef(false);
  const setAway = useCallback((v: boolean) => { awayRef.current = v; setAwayFromLatestState(v); }, []);
  const [newerCursor, setNewerCursor] = useState<string | null>(null);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const awayNewIdsRef = useRef<Set<string>>(new Set());
  const windowGenRef = useRef(0); // grows each time the list is replaced by a window (or by the latest page): a newer-side read that answers after that belongs to a window that is gone
  const [newWhileAway, setNewWhileAway] = useState(0);
  const [jump, setJump] = useState<{ id: string; seq: number } | null>(null);
  const jumpSeqRef = useRef(0);
  const [jumpFailed, setJumpFailed] = useState(false);
  // the URL's `?messageId=` is the first target only: once the person has chosen a line of their own (or gone back to the end) it must not pull the screen back to it
  const [deepLinkActive, setDeepLinkActive] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const [showNewIndicator, setShowNewIndicator] = useState(false);
  // S5: 미지원 런타임 커맨드 차단 hint — 트리거 메시지 id에 keyed된 ephemeral state.
  // POST 응답 command_gate.blocked에서만 적재(persist 안 함·reload 시 소멸).
  const [commandHints, setCommandHints] = useState<Record<string, BlockedHint[]>>({});
  // story #2294 AC8 — 낙관적으로 링크만 그리고 저장 결과를 안 보던 침묵을 깬다. 응답 최상위
  // (data의 형제, conversations.py:2165) references.dropped[]를 트리거 메시지 id에 keyed
  // 적재(commandHints와 동일 ephemeral 패턴 — persist 안 함·reload 시 소멸, 저장 성공/실패
  // 자체는 이미 DB에 반영돼 있어 잃을 정보가 없다).
  const [referenceDropHints, setReferenceDropHints] = useState<Record<string, DroppedReference[]>>({});
  // story #2262 PR② — 참조 칩 「지금 상태」 배치조회 캐시. 대화 전체에서 하나(같은 엔티티를
  // 여러 메시지가 참조해도 fetch는 「타입:id」당 1회) — 키는 `${entityType}:${entityId}`(소문자).
  const [entityStatusByKey, setEntityStatusByKey] = useState<Record<string, EntityStatusFetchState>>({});
  // fetch 이미 시작한 키(loading/resolved/error 무관) — React state가 아니라 ref인 이유는
  // 이 값을 읽어 effect의 재실행 여부를 판단하지 않기 때문(state로 하면 setState가 effect를
  // 재트리거해 순환 위험). messages만 dependency로 두고 "새로 보인 참조가 있는가"만 본다.
  const requestedEntityStatusKeysRef = useRef<Set<string>>(new Set());
  // story #5ace2e84 — 결재카드 gate 배치조회 캐시(entityStatusByKey와 동일 정신·같은
  // requestedKeysRef 패턴). PO 실측: 카드마다 독립 fetchGate()가 대화당 최대 51발(고유 38·
  // 중복 13) N+1을 냈다 — 대화 전체 메시지를 한 번에 훑어 `?ids=` 배치(use-gate-batch.ts)로
  // 수렴시킨다.
  const [gateByKey, setGateByKey] = useState<Record<string, GateCardState>>({});
  const requestedGateIdsRef = useRef<Set<string>>(new Set());
  // story #2637 — event_definitions 카탈로그(block_template 포함) 배치조회. entityStatusByKey와
  // 같은 이유로 대화당 1회만 fetch(카탈로그는 event_key 조합에 무관하게 항상 전체를 돌려주는
  // 응답이라, 메시지별로 다시 부를 이유가 없다 — 메시지가 100개여도 fetch는 1회).
  const [eventDefinitionsByKey, setEventDefinitionsByKey] = useState<Record<string, EventDefinitionSummary> | null>(null);
  useEffect(() => {
    if (chatOnly) return undefined;
    let cancelled = false;
    void fetchWithAuth('/api/events/definitions')
      .then((r) => (r.ok ? r.json() : null))
      .then((json: unknown) => {
        if (cancelled || !json) return;
        const list = Array.isArray(json) ? json as EventDefinitionSummary[] : [];
        const byKey: Record<string, EventDefinitionSummary> = {};
        for (const d of list) byKey[d.key] = d;
        setEventDefinitionsByKey(byKey);
      })
      .catch(() => { /* non-critical — 렌더러가 못 찾으면 제네릭 폴백으로 graceful */ });
    return () => { cancelled = true; };
  }, [chatOnly]);
  // 1aeecdde P2: 답장 생성 중 에이전트 typing — #1353 GET /working 폴링(BE 45s TTL) 결과.
  // The working list is what the server last SAID — a read of GET /working or an SSE event, each row carrying `host_run` — tagged with the room it is for. Nothing is merged or remembered per agent: a newer list replaces the older one whole.
  const [workingRows, setWorkingRows] = useState<{ thread: string; rows: WorkingRow[] }>({ thread: threadId, rows: [] });
  const workingSeqRef = useRef(0); // bumped by every SSE event (an event carries the whole list): a read that was asked for BEFORE one is older than it and is not shown
  const workingReadRef = useRef(0); // one number per read, newest wins: a read that is not the newest (an older one landing late — of this room or of the room before) is not shown
  const workingNow = workingRows.thread === threadId ? workingRows.rows : NO_WORKING_ROWS;
  const typingAgents = useMemo(() => namedWorkingAgents(workingNow, commandTargets), [workingNow, commandTargets]);
  // story 5046 (codex 6th): what the COMPOSER judges is every row the server said — a row whose name this room cannot put (an agent that is not in the target list) is not shown in the «…is typing» line, but it still counts as a working agent that may be reached by a mention, and it is not a host (name '' · no runtime): the choice must not be drawn over it
  const composerWorking = useMemo(() => workingNow.map((w) => {
    const tg = (commandTargets ?? []).find((x) => x.agentId === w.member_id);
    return { id: w.member_id, name: tg?.agentName ?? '', runtimeType: tg?.runtimeType ?? null, hostRun: w.host_run === true && !!tg?.agentName };
  }), [workingNow, commandTargets]);
  // Deeplink (ade2d6d5): 진입 메시지를 일시적으로 하이라이트(ring). null이면 미표시.
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // CB-S9: 스레드 패널 상태
  const [activeThread, setActiveThread] = useState<ChatMessage | null>(null);
  const [threadIncoming, setThreadIncoming] = useState<ChatMessage | null>(null);
  const [reconnects, setReconnects] = useState(0); // story 5227: grows when the stream is back — the open thread reads its replies again (the ones sent while it was down never come live)
  // story #4761 — the nudge line ends ONE WAY: once an agent has answered in the thread of my message (those replies never enter
  // `messages`) it is struck from that message's line for good — nothing later (a cap, a reused view, a flood of other threads) brings it
  // back. Only an agent that is on an open line is written down, so this holds a few ids, not every reply.
  const [wakeEnded, setWakeEnded] = useState<Record<string, string[]>>({});
  // activeThread 열림 여부를 ref로 추적 — popstate 핸들러 stale closure 방지
  const activeThreadRef = useRef(false);

  // story #2766(레인 A) — ReadingPanel도 우측 패널이라 스레드와 동일 슬롯을 공유한다(동시
  // 2패널 레이아웃은 인계 doc에 없는 새 영역이라 짓지 않음 — 열면 서로 배타적으로 닫는다).
  // story #2888/S2 R5 — 단일 target에서 스택(배열)으로. 빈 배열=닫힘(기존 null과 동형).
  // story #2904 — 스택 오케스트레이션(최대 깊이 truncation·history 1회 정책)은
  // use-reading-panel-stack.ts로 추출(단위 테스트 가능). 이 컴포넌트는 스레드 패널과의
  // 상호배타(activeThread 클리어)만 감싸서 얹는다.
  // 훅이 반환하는 객체 자체는 매 렌더 새 참조라 그대로 deps에 넣으면 콜백 메모이제이션이
  // 무의미해진다(exhaustive-deps도 "readingPanel 전체"를 요구해 그 무의미함을 강제) — 여기서
  // 바로 구조분해해 안정 참조(각 함수는 훅 내부 useCallback([])로 고정)만 아래에서 쓴다.
  const { stack: readingPanelStack, isOpenRef: activeReadingPanelRef, open: openReadingPanelStack, close: closeReadingPanelStack, navigateTo: navigateReadingPanelTo, expanded: readingPanelExpanded, toggleExpanded: toggleReadingPanelExpanded } = useReadingPanelStack();

  // story #2921 S6 — layout.tsx의 리스트 레일에 "지금 ReadingPanel이 열려 있는지"를 끌어올린다
  // (xl 미만에서 rail 자동 접힘 판단에 필요, 이 컴포넌트만 아는 상태라 layout.tsx가 직접 볼 수
  // 없다). Thread는 이 신호 대상이 아니다(chat-rail-context.tsx 주석 — w-80이 480보다 훨씬
  // 좁아 같은 폭에서 눌림이 덜하고 유나 확定 문구가 "Reading 열림"만 명시).
  const { railMode, setReadingOpen } = useChatRail();
  useEffect(() => {
    setReadingOpen(readingPanelStack.length > 0);
  }, [readingPanelStack.length, setReadingOpen]);
  // story 5031 (C1 2b) — the rail provider outlives this view: leaving the room (e.g. straight to /chats) must not leave «a reading panel is open» behind — with the list at 400 the list would start folded between 1280 and 1535 for no reading panel at all
  useEffect(() => () => setReadingOpen(false), [setReadingOpen]);

  // 스레드 열기: 현재 URL 유지한 채 history entry 추가
  const openThread = useCallback((message: ChatMessage) => {
    closeReadingPanelStack();
    setActiveThread(message);
    activeThreadRef.current = true;
    const url = window.location.pathname + window.location.search;
    window.history.pushState({ _sprintableThread: true }, '', url);
  }, [closeReadingPanelStack]);

  // 스레드 닫기: history.back() 제거 — Next.js router와 충돌 방지 (P0 리그레션 원인)
  const closeThread = useCallback(() => {
    activeThreadRef.current = false;
    setActiveThread(null);
  }, []);

  // story #2888/S2 R5 — 패널이 이미 열려 있으면(스택 비어있지 않음) push(임베드 안에서 또
  // 임베드), 닫혀 있었으면 새 1단 스택으로 시작(정확한 truncation·history 정책은
  // use-reading-panel-stack.ts#open 참고).
  const openReadingPanel = useCallback((target: ReadingPanelTarget) => {
    // story 5065 (선생님 11-30 «시안도 클릭하면 바로 보이는 화면…»): an artifact is not read in the side panel — one press opens ITS OWN screen (zoom · comments · versions). The address carries the way back to this line (`from=` → «← 채팅으로»).
    // The ONE place every chat press lands in (a card · a chip in the words · a server card), so all of them follow.
    const ownScreen = target.kind === 'entity' && target.entityType === 'artifact' ? getEntityHref('artifact', target.entityId, (h) => h) : null;
    if (target.kind === 'entity' && ownScreen) {
      router.push(withChatReturn(ownScreen, buildChatReturnToken(threadId, target.fromMessageId)));
      return;
    }
    activeThreadRef.current = false;
    setActiveThread(null);
    openReadingPanelStack(target);
  }, [openReadingPanelStack, router, threadId]);

  const closeReadingPanel = closeReadingPanelStack;
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const isFirstLoad = useRef(true);
  // Deeplink (ade2d6d5): 하이라이트 클리어 타이머·중복 스크롤 가드·페이지 로드 시도 카운터(런어웨이 방지).
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrolledIdRef = useRef<string | null>(null);
  const scrollTargetRef = useRef<string | undefined>(undefined);
  const aroundTriedForRef = useRef<string | null>(null); // story 5060: the deep link asks the server for the window around its line ONCE per target
  // scroll race fix: rAF(post-paint 측정)·settle 디바운스(prepend/이미지로드로 target 밀림 재보정)·done(유저 스크롤 존중).
  const scrollRafRef = useRef<number | null>(null);
  const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollDoneRef = useRef(false);
  // CB-S8: render 후 스크롤 트리거용 ref (setTimeout 패턴 대체)
  const shouldScrollToBottomRef = useRef(false);
  // CB-S8: pull-to-refresh 터치 추적
  const touchStartYRef = useRef<number | null>(null);
  // story #1987: 네이티브 터치 리스너(non-passive)에서 즉시 읽을 pullDistance — state는 리렌더 배치라
  // 다음 touchmove 틱까지 반영이 안 늦어질 수 있어 판정용으로는 ref를 별도로 둔다(렌더용 state는 유지).
  const pullDistanceRef = useRef(0);
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const PULL_THRESHOLD = 64;
  // story #1977: "여기부터 안읽음" 마커 경계 — 진입 시점 initialLastReadAt에 동결(첫 정의값에서만
  // 1회 세팅). initialLastReadAt은 meta fetch(page.tsx)와 별개 레이스로 undefined→값 순서로
  // 도착할 수 있어 useEffect로 "처음 정의되는 순간"을 잡는다 — 그 이후로는 이 화면에서 스크롤이나
  // mark-read가 일어나도 마커 위치가 안 움직인다(같은 방문 세션 내 유지, 재방문 시에만 재계산).
  const [markerBoundary, setMarkerBoundary] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (markerBoundary === undefined && initialLastReadAt !== undefined) {
      setMarkerBoundary(initialLastReadAt);
    }
  }, [initialLastReadAt, markerBoundary]);

  // story #2262 PR② — 참조 칩 「지금 상태」 배치조회(메인 채널 메시지 담당). requestedEntityStatusKeysRef·
  // setEntityStatusByKey를 ThreadPanel에도 그대로 물려줘(아래 렌더부) 스레드 답글 전용 참조도
  // 같은 장부·같은 캐시로 잡힌다(PO 지적 2026-08-08 — 이전엔 스레드 전용 참조가 영원히
  // "아직 모름"에 고착됐었다).
  useEntityStatusBatchFetch(chatOnly ? NO_MESSAGES : messages, requestedEntityStatusKeysRef, setEntityStatusByKey);
  // story #5ace2e84 — 결재카드 gate 배치조회(위 entityStatusByKey와 동일 패턴). requestedGateIdsRef·
  // setGateByKey를 ThreadPanel에도 그대로 물려줘(아래 렌더부) 스레드 답글의 결재카드도 같은
  // 장부·같은 캐시로 잡힌다.
  useGateBatchFetch(chatOnly ? NO_MESSAGES : messages, requestedGateIdsRef, setGateByKey);
  // story #1977: 같은 지점까지의 읽음은 한 번만 보낸다 · story 5215: 실패한 답(401 · 503 포함)은 간격을 두고 몇 번만 다시 보낸다 — read-mark.ts
  const readMark = useMemo(() => createReadMark((upTo) => fetch(`${apiPrefix}/${threadId}/read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ up_to: upTo }),
  })), [apiPrefix, threadId]);
  useEffect(() => { readMark.start(); return () => readMark.stop(); }, [readMark]);
  const markRead = readMark.mark;

  const scrollToBottom = useCallback((smooth = false) => {
    bottomRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'instant' });
  }, []);

  // AC2: 하단 50px 이내인지 판별
  const isNearBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 50;
  }, []);

  // story 5031 (C1): reads of the LATEST messages (no `before`) take a ticket; only the newest ticket may say «failed» or end the initial loading — an older read that answers late
  // (a reconnect / poll that was already in flight when «다시 시도» was pressed) must not bring a failure back over a retry that has succeeded. A success is a merge, so it is always applied.
  // A read with `before` (older pages) never touches the ticket.
  const latestReadSeqRef = useRef(0);
  // …and the ticket of the newest read whose answer was APPLIED. A read of the latest messages that answers after a NEWER read has already been applied (a poll that was in flight when «다시 시도» was pressed,
  // answering after the retry) carries an older snapshot: applying it would put the older newest-50 over the newer ones (`mergeBackfilledMessages` trusts `data` where they overlap) and its cursor over the newer cursor.
  // It is dropped — but only then: an older answer that arrives while the newer read is still OUT is applied (a slow server must not starve the screen of every answer).
  const appliedReadSeqRef = useRef(0);
  // story 5227: the list's last line that a READ vouches for (a live line does not move it) — a latest page that does not reach back to it leaves a gap, which is read before anything is put after the list
  const knownEndRef = useRef<KnownEnd | null>(null);
  const liveOnlyIdsRef = useRef<Set<string>>(new Set()); // lines that came live and that no read has brought yet (known at once: `messagesRef` follows only after a render)
  const markKnownEnd = useCallback((data: ChatMessage[]) => {
    const last = data[data.length - 1];
    if (last) knownEndRef.current = { id: last.id, created_at: last.created_at };
    let counted = false;
    for (const m of data) { liveOnlyIdsRef.current.delete(m.id); counted = awayNewIdsRef.current.delete(m.id) || counted; }
    if (counted) setNewWhileAway(awayNewIdsRef.current.size); // a line that is on the screen now is not «new» any more
  }, []);
  const fetchMessages = useCallback(async (before?: string): Promise<ChatMessage[] | undefined> => {
    let merged: ChatMessage[] | undefined;
    // story 5060: away from the newest line, a read of the LATEST page (poll · reconnect · pull-down) has nothing to merge into — the window's end is not the room's end. A success with nothing in it; going back is `returnToLatest`.
    if (!before && awayRef.current) return [];
    const seq = before ? null : ++latestReadSeqRef.current;
    const isNewest = () => seq === null || seq === latestReadSeqRef.current;
    try {
      const params = new URLSearchParams({ limit: '50' });
      if (before) params.set('before', before);
      const res = await fetch(`${apiPrefix}/${threadId}/messages?${params.toString()}`);
      if (!res.ok) { if (isNewest()) setMessagesLoadFailed(true); return undefined; }
      // Backend: { data: _to_chat_message[], meta: { next_cursor, has_more } }
      const raw = await res.json() as Record<string, unknown>;
      const rawData = (Array.isArray(raw) ? raw : (raw.data ?? [])) as Record<string, unknown>[];
      const meta = Array.isArray(raw) ? null : raw.meta as { next_cursor?: string; has_more?: boolean } | undefined;
      const data = rawData.map(normalizeToMessage);
      // a success is `[]`, not `undefined` (`handlePoll` reads `undefined` as a failure); nothing to mark read in an empty list
      // story 5060: a read of the latest page that was already in flight when the person jumped to an old line answers into a window of the past — it has nothing to merge into (a hole)
      if (!before && awayRef.current) return [];
      if (seq !== null && seq < appliedReadSeqRef.current) return [];
      if (before) {
        setMessages((prev) => { merged = [...data, ...prev]; return merged; });
        setCursor(meta?.next_cursor ?? null);
        setHasMore(meta?.has_more ?? false);
        setMessagesLoadFailed(false);
        return merged;
      }
      const known = knownEndRef.current;
      if (hasGap(known, data, meta?.has_more === true)) {
        const gen = windowGenRef.current;
        const gap = await readGap((query) => fetch(`${apiPrefix}/${threadId}/messages?${query}`), known, data);
        if (gap.kind === 'failed') { if (isNewest()) setMessagesLoadFailed(true); return undefined; } // nothing is put after the list: the next read finds the same gap
        if (awayRef.current || gen !== windowGenRef.current || seq! < appliedReadSeqRef.current) return []; // the list it was read for is gone, or a newer read is on the screen
        appliedReadSeqRef.current = seq!;
        setMessagesLoadFailed(false);
        if (gap.kind === 'lines') {
          // the older side is the list's own: its cursor stays
          if (gap.newerCursor === null) {
            setMessages((prev) => { merged = joinFilled(prev, known, gap, data); return merged; });
            markKnownEnd(data);
            return merged ?? data; // (React may run the updater later: a success is never told as `undefined`, which means «failed»)
          }
          // too many to read in one go: the place on the screen stays and the room says it is away from the end (story 5060) — the newer lines are read on from here, or [최신으로]
          setMessages((prev) => joinFilled(prev.slice(0, prev.findIndex((m) => m.id === known.id) + 1), known, gap, []));
          markKnownEnd(gap.lines);
          windowGenRef.current += 1;
          setNewerCursor(gap.newerCursor);
          // a line that came live meanwhile leaves the list with the rest of the unread end: it is counted like every line that comes while away
          awayNewIdsRef.current = liveOnlyIdsRef.current;
          liveOnlyIdsRef.current = new Set();
          setNewWhileAway(awayNewIdsRef.current.size);
          setShowNewIndicator(false);
          setAway(true);
          return [];
        }
        // the line the list ended at is gone: there is nothing to fill from — the latest page takes the list's place
        windowGenRef.current += 1;
        merged = data;
        setMessages(data);
        markKnownEnd(data);
      } else {
        appliedReadSeqRef.current = seq!;
        const ids = new Set(data.map((m) => m.id));
        // lines older than this page stay on the screen → the older side goes on from THEIR top, not from this page's (else climbing brings lines that are already there)
        const keepsOlder = known !== null && data.length > 0 && messagesRef.current.some((m) => !ids.has(m.id) && m.created_at < data[0]!.created_at);
        // no read has vouched for the lines on the screen yet (the first read failed, a live line came) and this page is not the whole room: what lies between is not known — the page stands alone
        const unvouched = known === null && meta?.has_more === true;
        setMessages((prev) => { merged = mergeBackfilledMessages(unvouched ? prev.filter((m) => m.created_at >= (data[0]?.created_at ?? '')) : prev, data); return merged; });
        markKnownEnd(data);
        setMessagesLoadFailed(false);
        if (keepsOlder) return merged ?? data;
      }
      setCursor(meta?.next_cursor ?? null);
      setHasMore(meta?.has_more ?? false);
      return merged ?? data;
    } catch {
      // story #3638(유나 재판정 CHANGES 2026-09-07) — fetch 자체가 던지면(오프라인·
      // DNS·res.json() 파싱 실패) !res.ok 분기를 안 거쳐 setMessagesLoadFailed가
      // 안 서고 finally만 돌아 messages=[]·플래그=false로 「대화를 시작하세요」가
      // 다시 섰다. 이 함수의 계약(undefined 반환=실패, handlePoll이 그대로 소비)을
      // 지키며 던짐도 !res.ok와 동일하게 처리한다.
      if (isNewest()) setMessagesLoadFailed(true);
      return undefined;
    } finally {
      if (isNewest()) setLoading(false);
      setLoadingMore(false);
    }
  }, [threadId, apiPrefix, setAway, markKnownEnd]);

  useEffect(() => {
    fetchMessages();
  }, [fetchMessages]);

  // story 5060 — read the window AROUND one line (`?around=` · the server centres a reply as its parent) and make it the list. Returns the centred line's id and the window, or null when the line is not reachable (not in this room · the read failed).
  const readWindowAround = useCallback(async (id: string): Promise<{ anchorId: string; data: ChatMessage[] } | null> => {
    try {
      const res = await fetch(`${apiPrefix}/${threadId}/messages?around=${encodeURIComponent(id)}&limit=50`);
      if (!res.ok) return null;
      const page = await readMessagesPage(res);
      if (!page) return null;
      const meta = page.meta as { next_cursor?: string | null; has_more?: boolean; newer_cursor?: string | null; has_newer?: boolean; anchor_id?: string };
      const data = page.data.map(normalizeToMessage);
      latestReadSeqRef.current += 1; // a latest-page read that is still out must not answer over the window
      windowGenRef.current += 1;
      setMessages(data);
      markKnownEnd(data);
      setCursor(meta.next_cursor ?? null);
      setHasMore(meta.has_more ?? false);
      setNewerCursor(meta.newer_cursor ?? null);
      awayNewIdsRef.current = new Set();
      liveOnlyIdsRef.current = new Set();
      setNewWhileAway(0);
      setAway(meta.has_newer === true); // a window that already reaches the room's end is not «away»
      setMessagesLoadFailed(false);
      return { anchorId: meta.anchor_id ?? id, data };
    } catch {
      return null;
    }
  }, [apiPrefix, threadId, setAway, markKnownEnd]);

  // go to a line of this room — already on the screen: just scroll to it; else the window around it. A hit that is a reply goes to its parent's window and opens the parent's thread.
  const goToMessage = useCallback(async (id: string, parentId?: string | null): Promise<void> => {
    setJumpFailed(false);
    setDeepLinkActive(false);
    const target = parentId ?? id;
    let list = messagesRef.current;
    let anchorId = target;
    if (!list.some((m) => m.id === target)) {
      const win = await readWindowAround(target);
      if (!win) { setJumpFailed(true); return; }
      list = win.data;
      anchorId = win.anchorId;
    }
    setJump({ id: anchorId, seq: ++jumpSeqRef.current });
    if (parentId) {
      const parent = list.find((m) => m.id === parentId);
      if (parent) openThread(parent);
    }
  }, [readWindowAround, openThread]);

  // back to the room's end: the latest page REPLACES the window (a merge would leave the hole between them)
  // Answers whether the screen is at the end now. The away state is left ONLY when the latest page has really come (a failed read leaves the window, the strip and the live counting as they were — the button can be pressed again).
  const returnToLatest = useCallback(async (): Promise<boolean> => {
    setDeepLinkActive(false);
    const seq = ++latestReadSeqRef.current;
    try {
      const res = await fetch(`${apiPrefix}/${threadId}/messages?limit=50`);
      if (!res.ok) return !awayRef.current;
      const page = await readMessagesPage(res);
      if (!page) return !awayRef.current;
      const meta = page.meta as { next_cursor?: string; has_more?: boolean };
      if (seq !== latestReadSeqRef.current) return !awayRef.current;
      const data = page.data.map(normalizeToMessage);
      windowGenRef.current += 1;
      setAway(false);
      setNewerCursor(null);
      awayNewIdsRef.current = new Set();
      setNewWhileAway(0);
      setJump(null);
      setMessages(data);
      markKnownEnd(data);
      setCursor(meta.next_cursor ?? null);
      setHasMore(meta.has_more ?? false);
      shouldScrollToBottomRef.current = true;
      const latest = data[data.length - 1];
      if (latest) markRead(latest.created_at);
      void fetchMessages(); // fills what arrived while the page was on its way (a merge — the live paths are back)
      return true;
    } catch {
      return !awayRef.current;
    }
  }, [apiPrefix, threadId, setAway, markRead, fetchMessages, markKnownEnd]);

  // the window's NEWER side (`?after=`): appended to the end; when the server has no more, the window has met the room's end — the live paths take over again (and one merge read fills what arrived meanwhile)
  const loadNewer = useCallback(async (): Promise<void> => {
    if (!awayRef.current || !newerCursor || loadingNewer) return;
    const gen = windowGenRef.current;
    setLoadingNewer(true);
    try {
      const res = await fetch(`${apiPrefix}/${threadId}/messages?after=${encodeURIComponent(newerCursor)}&limit=50`);
      if (!res.ok) return;
      const page = await readMessagesPage(res);
      if (!page || gen !== windowGenRef.current) return; // the window it was read for is gone (another jump · back to the end)
      const meta = page.meta as { newer_cursor?: string | null; has_newer?: boolean };
      const data = page.data.map(normalizeToMessage);
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...prev, ...data.filter((m) => !seen.has(m.id))];
      });
      markKnownEnd(data);
      if (meta.has_newer === true && meta.newer_cursor) {
        setNewerCursor(meta.newer_cursor);
      } else {
        setNewerCursor(null);
        setAway(false);
        awayNewIdsRef.current = new Set();
        setNewWhileAway(0);
        void fetchMessages();
      }
    } catch {
      // the strip's button stays: the person can press it again
    } finally {
      setLoadingNewer(false);
    }
  }, [apiPrefix, threadId, newerCursor, loadingNewer, setAway, fetchMessages, markKnownEnd]);

  // story 5046 (C13): the server's record of how a «끝나고 이어서» message of mine went in arrives AFTER the send (the agent's host reports when it hands the message in) and nothing pushes it — so while one is still
  // waiting for its record the list is read again every 5 s (the newest 50 are replaced by what the server has, which is how a late field reaches the screen). Not for ever: a message older than 15 minutes is no longer waited for.
  const awaitingDeliveryRecord = messages.some((m) => m.created_by === currentTeamMemberId && m.delivery_mode === 'after_turn' && !m.delivery_log && m.deleted_at === null);
  const messagesForRecordRef = useRef(messages);
  useEffect(() => { messagesForRecordRef.current = messages; }, [messages]);
  useEffect(() => {
    if (!awaitingDeliveryRecord) return;
    const timer = window.setInterval(() => {
      const stillWaiting = messagesForRecordRef.current.some((m) => m.created_by === currentTeamMemberId && m.delivery_mode === 'after_turn' && !m.delivery_log && m.deleted_at === null && Date.now() - Date.parse(m.created_at) < 15 * 60 * 1000);
      if (stillWaiting) void fetchMessages();
      else window.clearInterval(timer); // nothing is waited for any more (the only one left was past the 15 minutes): the loop ends here instead of ticking for ever
    }, 5000);
    return () => window.clearInterval(timer);
  }, [awaitingDeliveryRecord, currentTeamMemberId, fetchMessages]);

  useEffect(() => {
    if (!loading && isFirstLoad.current) {
      // Deeplink (ade2d6d5): scrollToMessageId가 있으면 하단 자동스크롤을 건너뛴다
      // (scroll-to-message와 충돌 방지). 일반 진입(messageId 부재)은 기존대로 하단 스크롤.
      if (!scrollToMessageId) {
        scrollToBottom();
        // story #1977: 딥링크(특정 옛 메시지로 진입)가 아닌 일반 진입은 곧장 최신까지 본 것 —
        // 마지막 메시지 시각으로 mark-read. 딥링크 경로는 스크롤로 하단 도달 시(아래 onScroll)에만.
        const latest = messages[messages.length - 1];
        if (latest) markRead(latest.created_at);
      }
      isFirstLoad.current = false;
    }
  }, [loading, scrollToBottom, scrollToMessageId, messages, markRead]);

  // Deeplink (ade2d6d5): 언마운트 시 타이머/rAF 정리(메모리·setState-after-unmount 방지).
  useEffect(() => () => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    if (scrollSettleTimerRef.current) clearTimeout(scrollSettleTimerRef.current);
    if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
  }, []);

  // 1aeecdde P2: 에이전트 typing 즉시 해제(답장 메시지 도착 시·다음 폴링 전 갭 제거).
  const clearTyping = useCallback((agentId: string) => {
    // (a reply asks for no new read: the server clears the agent's working state with the reply and sends the `conversation.working` event right after — that event is the newer list)
    setWorkingRows((prev) => (prev.thread === threadId && prev.rows.some((a) => a.member_id === agentId) ? { thread: prev.thread, rows: prev.rows.filter((a) => a.member_id !== agentId) } : prev));
  }, [threadId]);

  // `own` (story 5227): the person just sent it from this box — the room follows it to its end wherever the view stood (with a phone's keyboard up the end is out of view, and their own line stayed below it and counted as unread)
  const addMessage = useCallback((msg: ChatMessage, own = false) => {
    clearTyping(msg.created_by); // 답장 도착 → 해당 에이전트 typing 즉시 해제(AC1)
    // story 5060: away from the room's end the new line is counted («새 글 N · 최신으로»), not put after a window of the past
    if (awayRef.current) {
      if (!awayNewIdsRef.current.has(msg.id)) {
        awayNewIdsRef.current.add(msg.id);
        setNewWhileAway(awayNewIdsRef.current.size);
      }
      return;
    }
    const nearBottom = own || isNearBottom();
    if (!messagesRef.current.some((m) => m.id === msg.id)) liveOnlyIdsRef.current.add(msg.id);
    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
    // CB-S8: setTimeout 대신 ref 플래그 → render 완료 후 useEffect에서 스크롤
    if (nearBottom) {
      shouldScrollToBottomRef.current = true;
      // story #1977: 이미 하단을 보고 있던 활성 뷰어라면 신규 메시지도 즉시 mark-read —
      // 안 그러면 GNB/리스트 배지가 능동 열람 중에도 잠깐 튀어오른다.
      markRead(msg.created_at);
    } else {
      setShowNewIndicator(true);
    }
  }, [isNearBottom, clearTyping, markRead]);

  // HIGH-2: conversation:message SSE — payload uses conversation_id (normalizeToMessage maps it to memo_id)
  const handleConversationMessage = useCallback((payload: Record<string, unknown>) => {
    const conversationId = (payload.conversation_id ?? payload.id) as string | undefined;
    if (conversationId !== threadId) return;
    const msg = normalizeToMessage(payload);
    // CB-S9: thread reply → inject into thread panel; top-level → add to main + update reply_count
    if (msg.parent_id) {
      setThreadIncoming(msg);
      const parent = msg.parent_id;
      const by = msg.created_by;
      const openLine = messagesRef.current.find((m) => m.id === parent)?.agent_wake ?? recalledAgentWake(parent);
      if (openLine?.required.some((a) => a.member_id === by)) {
        setWakeEnded((prev) => (prev[parent]?.includes(by) ? prev : { ...prev, [parent]: [...(prev[parent] ?? []), by] }));
      }
      // Update reply_count on parent message in the main list
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.parent_id
            ? { ...m, reply_count: (m.reply_count ?? 0) + 1, last_reply_at: msg.created_at }
            : m,
        ),
      );
    } else {
      addMessage(msg);
    }
  }, [threadId, addMessage]);

  // AC4: 재연결 시 누락 메시지 backfill
  // 1aeecdde P2: working 목록 — 처음 · 재연결 때 GET /working 한 번(통째로 바꿈), 그 뒤는 conversation.working SSE 이벤트의 값만(story 5046: 이벤트도 행마다 host_run을 싣는다).
  // 이름=commandTargets(없으면 미표시 graceful). 읽는 동안 이벤트나 답글이 오면 그 읽기는 더 옛것이라 보이지 않는다(workingSeqRef).
  const fetchWorking = useCallback(async (): Promise<boolean> => {
    const seq = workingSeqRef.current;
    const ticket = ++workingReadRef.current;
    try {
      const res = await fetchWithAuth(`/api/conversations/${threadId}/working`);
      if (!res.ok) return false;
      const json = await res.json() as { data?: WorkingRow[] };
      if (seq === workingSeqRef.current && ticket === workingReadRef.current) setWorkingRows({ thread: threadId, rows: json.data ?? [] });
      return true;
    } catch { return false; }
  }, [threadId]);
  // A read that is asked for again when it fails (2 s · 4 s · 6 s) — the first read and the read a reconnect makes alike. Without it a newer read that FAILS would leave nothing: the older read that succeeded was set aside for it.
  // A retry belongs to the room (and the view's life) it was asked in: the generation number ends it when the room changes or the view goes.
  const workingRetryGenRef = useRef(0);
  const workingRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readWorkingWithRetry = useCallback((gen: number, attempt: number): void => {
    void fetchWorking().then((ok) => {
      if (ok || attempt >= 3 || gen !== workingRetryGenRef.current) return;
      workingRetryTimerRef.current = setTimeout(() => { workingRetryTimerRef.current = null; if (gen === workingRetryGenRef.current) readWorkingWithRetry(gen, attempt + 1); }, 2000 * (attempt + 1));
    });
  }, [fetchWorking]);
  // Every start of a read is its OWN chain (a new number; the older chain's timer is taken away): a reconnect that comes while an earlier chain is still waiting to retry does not add a second chain, it replaces it.
  const startWorkingRead = useCallback((): void => {
    if (workingRetryTimerRef.current) { clearTimeout(workingRetryTimerRef.current); workingRetryTimerRef.current = null; }
    readWorkingWithRetry(++workingRetryGenRef.current, 0);
  }, [readWorkingWithRetry]);

  // story #3081(정본 ③) — backfill이 놓친 신규 메시지를 채워도 이 fetchMessages 경로는
  // addMessage(SSE 실시간 수신)와 달리 markRead를 안 태웠다 — 활성 뷰어가 하단을 보고
  // 있어도 배지가 안 꺼지는 갭. fetchMessages가 반환하는 실 데이터(merged 결과)로
  // 최신 메시지를 판별해 addMessage와 동일 조건(isNearBottom)으로 mark-read한다.
  const catchUp = useCallback(async (): Promise<boolean> => {
    const latest = await fetchMessages();
    const markReadIso = resolveBackfillMarkReadIso(latest, isNearBottom());
    if (markReadIso) markRead(markReadIso);
    return latest !== undefined;
  }, [fetchMessages, isNearBottom, markRead]);
  const { behind: missedLines, run: runCatchUp } = useCatchUp(catchUp); // story 5227: a failed read is asked for again, and the strip says so meanwhile
  const handleReconnect = useCallback(() => {
    setReconnects((n) => n + 1);
    startWorkingRead(); // story 5046: an event missed while the stream was down: the working list is read again whole (it is not left as it was) — and again if that read fails
    runCatchUp();
  }, [runCatchUp, startWorkingRead]);

  // R2(da9d1781): 1.5s working 폴 제거 → conversation.working SSE 이벤트로 목록 갱신(payload 가 working 목록을 실음 — story 5046: 행마다 host_run도). 이벤트의 값이 곧 목록이다(합치지 않고 통째로 바꿈).
  const handleWorking = useCallback((payload: SseWorkingPayload) => {
    if (payload.conversation_id !== threadId) return;
    workingSeqRef.current += 1;
    setWorkingRows({ thread: threadId, rows: payload.working ?? [] });
  }, [threadId]);

  // the first read — a room that is already working when the view opens is not left waiting for an event
  useEffect(() => {
    startWorkingRead();
    return () => { workingRetryGenRef.current += 1; if (workingRetryTimerRef.current) { clearTimeout(workingRetryTimerRef.current); workingRetryTimerRef.current = null; } };
  }, [startWorkingRead]);


  // story #2987 — AC2 후반(연결 끊김 표시+수동 갱신). `connected`는 훅이 이미 반환하던 값
  // (mux 경로는 getter로 최신값을 항상 읽되 참조 안정적 — story #2144)인데 이 컴포넌트가
  // 그동안 아무도 안 읽고 있었다.
  // story #3621 AC1 — connected가 끊긴 채 threshold 이상 머물면 이 대화를 폴링으로
  // 갱신한다. fetchMessages()가 undefined를 반환하면(!res.ok·throw) 실패로 간주해
  // 폴 간격을 넓힌다(useChatSse 내부, sse-polling-fallback.ts).
  const handlePoll = useCallback(async () => (await fetchMessages()) !== undefined, [fetchMessages]);

  const { connected, polling } = useChatSse({
    onConversationMessage: handleConversationMessage,
    onWorking: handleWorking,
    onReconnect: handleReconnect,
    onPoll: handlePoll,
  });
  // 짧은 순단(정상 60초 재연결 사이클, sse-reconnect-backoff.ts 주석 참고)까지 매번 배너를
  // 띄우면 소음이라, 끊김이 일정 시간(2s) 이상 지속될 때만 보인다 — 자동 재연결(#2987 §1)이
  // 대부분 그 안에 복구하므로 실사용자는 배너를 거의 못 본다. 안 붙으면(주소창 없는 앱에서
  // 자동 재연결도 실패) 수동 갱신 affordance가 유일한 탈출구가 된다.
  const [showDisconnectedBanner, setShowDisconnectedBanner] = useState(false);
  useEffect(() => {
    if (connected) { setShowDisconnectedBanner(false); return; }
    const timer = setTimeout(() => setShowDisconnectedBanner(true), 2000);
    return () => clearTimeout(timer);
  }, [connected]);

  // fix: popstate — 스레드/리딩패널 열린 상태에서만 가로채기 (Next.js 네비게이션 비간섭)
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      // story #2766(레인 A) — 모바일 뒤로가기 제스처가 ReadingPanel도 ThreadPanel과 동일하게
      // "페이지 이탈"이 아니라 "패널만 닫기"로 소비돼야 한다(전체화면 드로어 규약).
      if (!activeThreadRef.current && !activeReadingPanelRef.current) return; // 둘 다 없으면 Next.js가 처리
      // 패널 닫기 + 현재 URL 재push → 실제 뒤로가기 취소, 채팅 화면 유지
      activeThreadRef.current = false;
      setActiveThread(null);
      closeReadingPanelStack();
      window.history.pushState(e.state ?? null, '', window.location.pathname + window.location.search);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [closeReadingPanelStack, activeReadingPanelRef]);

  // CB-S8: 모바일 pull-to-refresh — 스크롤 최상단에서 아래로 당기면 새로고침
  // fix(story #1987): React onTouch* prop은 루트에 passive로 위임돼 있어(React 17+) preventDefault()가
  // 무효화된다([[feedback-react-onwheel-passive-preventdefault]]와 동일 근본 클래스 — onWheel에서 이미
  // 겪은 버그). 네이티브 오버스크롤 바운스와 커스텀 pull 인디케이터가 동시에 뜨는 원인이었다. addEventListener를
  // {passive: false}로 직결해야 preventDefault가 실제로 네이티브 스크롤을 억제한다.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      if (el.scrollTop > 0) return;
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (touchStartYRef.current === null) return;
      const delta = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
      if (delta > 0) {
        // 최상단에서 아래로 당기는 제스처만 가로챈다 — 그 외 스크롤은 네이티브 그대로 통과.
        e.preventDefault();
        const next = Math.min(delta, PULL_THRESHOLD * 1.5);
        pullDistanceRef.current = next;
        setPullDistance(next);
      }
    };

    const onTouchEnd = () => {
      if (pullDistanceRef.current >= PULL_THRESHOLD) {
        setIsRefreshing(true);
        void fetchMessages().finally(() => setIsRefreshing(false));
      }
      pullDistanceRef.current = 0;
      setPullDistance(0);
      touchStartYRef.current = null;
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, [fetchMessages]);

  // CB-S9/story #2319: 메시지 삭제(본인 메시지만) — tombstone(PO 결정, hard delete 아님).
  // 목록에서 빼지 않는다(행이 자리에 남아 placeholder로 보인다 — AC①의 근거: 대화는 여럿이
  // 읽는 자리라 통째로 지우면 답글·맥락이 끊긴다). AC②: 실패는 무조건 사용자에게 보인다
  // (404/500/네트워크 예외 전부) — 예전엔 `if (!res.ok) return`으로 조용히 아무 일도 없었다.
  const handleDeleteMessage = useCallback(async (messageId: string) => {
    try {
      const res = await fetch(`${apiPrefix}/${threadId}/messages/${messageId}`, { method: 'DELETE' });
      if (!res.ok) {
        addToast({ type: 'error', title: t('deleteMessageErrorTitle'), body: t('deleteMessageErrorBody') });
        return;
      }
      const body = (await res.json()) as { deleted_at?: string | null };
      const deletedAt = body.deleted_at ?? new Date().toISOString();
      // the room LIST keeps this room's latest message as a one-line preview: tell it (the server scrubs it on refetch — the list does the same now, not at the next refetch)
      const gone = messagesRef.current.find((m) => m.id === messageId);
      if (gone) announceChatMessageDeleted({ conversationId: threadId, createdAt: gone.created_at, messageId, threadId: gone.parent_id ?? null, deletedAt }); // with the id: the list matches by it, and remembers it for a response already in flight (5664 codex)
      setMessages((prev) => prev.map((m) => (
        m.id === messageId ? { ...m, content: '', deleted_at: deletedAt } : m
      )));
      // the open thread holds its own COPY of its original: the same tombstone there, or the panel keeps showing the text of a message that is gone (codex round 1 on the thread-menu PR)
      setActiveThread((prev) => (prev && prev.id === messageId ? { ...prev, content: '', deleted_at: deletedAt } : prev));
    } catch {
      addToast({ type: 'error', title: t('deleteMessageErrorTitle'), body: t('deleteMessageErrorBody') });
    }
  }, [apiPrefix, threadId, addToast, t]);

  // story 4903 AC3 — ANOTHER person deleted a message of this room: the server's frame (`useChatMessageDeletedSse`, mounted by the chats layout) reaches this open room as the same
  // «message deleted» announcement — with the message's id (a delete made on THIS screen announces none: it has already tombstoned its own copies). The row turns into the tombstone
  // at once, and so does the open thread's COPY of its original.
  // …and a fetch that was already in flight when the frame arrived (the first load · an older page · a reconnect's backfill) must not bring the text back: after every change of the list — before it
  // is painted — what is known to be deleted is a tombstone again. The same list comes back when nothing changes, so this never loops.
  useLayoutEffect(() => {
    setMessages((prev) => tombstoneKnownDeleted(prev, threadId));
    setActiveThread((prev) => {
      if (!prev || prev.deleted_at) return prev;
      const at = knownDeletedAt(threadId, prev.id);
      return at === undefined ? prev : { ...prev, content: '', deleted_at: at ?? new Date().toISOString() };
    });
  }, [messages, activeThread, threadId]);
  // story 5062 (K2) — a card of this room was ANSWERED (this screen's own press, or another tab · person: the server's `conversation.block_answered` frame): the card turns into its answer at once,
  // and a fetch that was already in flight when it was answered must not bring the open card back (re-applied after every change of the list, before paint — the same list when nothing changes)
  useLayoutEffect(() => { setMessages((prev) => applyKnownBlockAnswers(prev, threadId)); }, [messages, threadId]);
  useEffect(() => onChatBlockAnswered((d) => {
    if (d.conversationId !== threadId) return;
    setMessages((prev) => withBlockAnswer(prev, d.messageId, d.blockIndex, d.answer));
  }), [threadId]);
  useEffect(() => onChatMessageDeleted((d) => {
    if (d.conversationId !== threadId || !d.messageId) return;
    setMessages((prev) => withMessageTombstoned(prev, d.messageId!, d.deletedAt));
    setActiveThread((prev) => (prev && prev.id === d.messageId && !prev.deleted_at ? { ...prev, content: '', deleted_at: d.deletedAt ?? new Date().toISOString() } : prev));
  }), [threadId]);

  // story 5066 (K5c-2) — an agent UPDATED a card of this room in place: the server's frame (`useChatMessageUpdatedSse`, mounted by the chats layout) carries ids only; this screen reads THAT message again — with its own rights, so what this viewer may
  // see is never decided by a frame — and puts the fresh blocks · form · «updated n-th» · words in the row. A read that fails changes nothing (the next load shows it).
  useEffect(() => onChatMessageUpdated((d) => {
    if (d.conversationId !== threadId) return;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/conversations/${threadId}/messages/${d.messageId}`);
        if (!res.ok) return;
        // the ONE shape the backend sends for a single message: the message itself (no `data` envelope — the BFF passes it through as is). Anything else is not a message: nothing is changed.
        const body = await res.json() as Parameters<typeof normalizeToMessage>[0] & { id?: unknown };
        if (typeof body?.id !== 'string' || body.id !== d.messageId) return;
        setMessages((prev) => withMessageRefreshed(prev, normalizeToMessage(body)));
      } catch { /* a screen that cannot read it keeps what it has */ }
    })();
  }), [threadId]);

  // story #2349 — 사용자 차단. 낙관적 오버레이(blockedMemberIds)는 이미 로드된 메시지 목록을
  // 새로고침 없이 즉시 마스킹하려는 것 — 서버 is_blocked_sender는 다음 fetch부터 반영된다.
  const [blockConfirmTarget, setBlockConfirmTarget] = useState<{ memberId: string; memberName: string } | null>(null);
  const [blockedMemberIds, setBlockedMemberIds] = useState<Set<string>>(new Set());
  const [blockSubmitting, setBlockSubmitting] = useState(false);

  const handleRequestBlockUser = useCallback((memberId: string, memberName: string) => {
    setBlockConfirmTarget({ memberId, memberName });
  }, []);

  const handleConfirmBlockUser = useCallback(async () => {
    if (!blockConfirmTarget) return;
    setBlockSubmitting(true);
    try {
      const res = await fetch('/api/user-blocks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocked_member_id: blockConfirmTarget.memberId }),
      });
      if (!res.ok) {
        // story #4444 (Yuna 23:01Z) — the body says the cause; «다시 시도해 주세요» only where retrying can work (a network
        // failure: the catch below). 404 = the person is no longer in this org; any other refusal = they can't be blocked.
        const body = res.status === 404 ? t('blockUserErrorBodyGone')
          : blockFailureIsRetryable(res.status) ? t('blockUserErrorBody')
          : t('blockUserErrorBodyCannot');
        addToast({ type: 'error', title: t('blockUserErrorTitle'), body });
        return;
      }
      setBlockedMemberIds((prev) => new Set(prev).add(blockConfirmTarget.memberId));
      addToast({ type: 'success', title: t('blockUserSuccessTitle') });
    } catch {
      addToast({ type: 'error', title: t('blockUserErrorTitle'), body: t('blockUserErrorBody') });
    } finally {
      setBlockSubmitting(false);
      setBlockConfirmTarget(null);
    }
  }, [blockConfirmTarget, addToast, t]);

  // story #2265(C-7) 저장 조각 — 확定된 range(rangeStartId~rangeEndId, orderedMessageIds
  // 순서 기준 양끝 포함)를 스냅샷으로 얼려 골라진 스토리에 proof로 POST한다. 스냅샷을
  // 얼리는 이유는 PO 판정(2026-07-29): "얼려야 대조가 가능하다" — proof_payload.snapshot
  // 참조.
  const handleSaveCitation = useCallback(async (storyId: string) => {
    const { rangeStartId, rangeEndId } = citeSelection;
    if (!rangeStartId || !rangeEndId) return;
    const startIndex = orderedMessageIds.indexOf(rangeStartId);
    const endIndex = orderedMessageIds.indexOf(rangeEndId);
    if (startIndex === -1 || endIndex === -1) return;
    const rangeMessages = messages.slice(startIndex, endIndex + 1);
    if (rangeMessages.length === 0) return;

    setCitationSaveState('saving');
    try {
      const res = await fetch(`/api/stories/${storyId}/references`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_type: 'chat_message',
          target_id: rangeStartId,
          form: 'proof',
          proof_payload: {
            conversation_id: threadId,
            start_message_id: rangeStartId,
            end_message_id: rangeEndId,
            snapshot: rangeMessages.map((m) => ({
              message_id: m.id, author_id: m.created_by, content: m.content, created_at: m.created_at,
            })),
          },
        }),
      });
      if (!res.ok) {
        // story #2265(C-7), PO 지적(2026-07-29): 실패를 하나로 뭉치면 사용자가 무엇을
        // 고쳐야 할지 못 가른다 — 원인별로 다른 상태를 세운다(재시도/취소는 항상 남긴다,
        // 조용히 idle로 안 돌아간다 — "저장됐다"고 믿게 만드는 것이 제일 나쁜 자리).
        setCitationSaveState(res.status === 404 ? 'error_permission' : res.status === 400 ? 'error_invalid' : 'error_network');
        return;
      }
      setCitationSaveState('saved');
      setCitationPickerOpen(false);
      window.setTimeout(() => {
        citeSelection.cancel();
        setCitationSaveState('idle');
      }, 1500);
    } catch {
      setCitationSaveState('error_network');
    }
  }, [citeSelection, orderedMessageIds, messages, threadId]);

  // P2 RC: 자신이 보낸 스레드 답글은 SSE 미수신 → 로컬에서 reply_count +1
  const handleReplyAdded = useCallback((parentId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === parentId
          ? { ...m, reply_count: (m.reply_count ?? 0) + 1, last_reply_at: new Date().toISOString() }
          : m,
      ),
    );
  }, []);

  const { nonceFor, accepted } = useSendAttempts();
  const handleSend = useCallback(async (content: string, mentionedIds?: string[], attachments?: SendAttachment[], deliveryMode?: DeliveryMode) => {
    // story 5043 (C10): the token belongs to the DRAFT, not to the call — the same words (and files · mentions · delivery) sent again after a send that failed or whose answer was lost carry the same token, so the server answers with
    // the message that is already there instead of making a second copy; other words are another send with a new token. It is let go when the server has accepted the send.
    const attemptKey = JSON.stringify([content, mentionedIds ?? null, attachments?.map((a) => a.url) ?? null, deliveryMode ?? null]);
    // story 5060: a line sent from a window of the past goes to the room's end — and the screen follows it there first, so the sent line is not put after a window
    if (awayRef.current) await returnToLatest();
    const body: Record<string, unknown> = { content, client_nonce: nonceFor(attemptKey) }; // story #4440 — its echo is dropped here
    if (deliveryMode === 'after_turn') body.delivery_mode = 'after_turn'; // story 5046 (C13): «끝나고 이어서» — «지금» is the server's default, never sent
    if (mentionedIds && mentionedIds.length > 0) body.mentioned_ids = mentionedIds;
    if (attachments && attachments.length > 0) body.attachments = attachments;
    const res = await fetch(`${apiPrefix}/${threadId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await throwIfTooLong(res, (attachments?.length ?? 0) > 0); // story 5215
    if (!res.ok) await throwForFailedResponse(res, 'Failed to send message'); // …and so does a send that registers an attachment in such a room
    // Backend: { data: _to_chat_message } or { forked: true, forked_conversation_id, data }
    const raw = await res.json() as Record<string, unknown>;
    accepted(attemptKey); // accepted (a 200 that answers a re-sent token is accepted too): the next send is a new one
    // AC3: DM fork 응답 감지 → 새 그룹 conversation으로 자동 네비게이션
    if (raw.forked === true && typeof raw.forked_conversation_id === 'string') {
      // story #4442 (Qadir · PO 00:04Z) — the message belongs to the new group: this tab's lists still hear about it (its
      // echo is dropped here by the nonce), but this DM's view does not add it
      const data = (raw.data && typeof raw.data === 'object' ? raw.data : {}) as Record<string, unknown>;
      sentMessageFromAnswer({ ...raw, data: { ...data, conversation_id: raw.forked_conversation_id } });
      const newPath = pathname.replace(threadId, raw.forked_conversation_id);
      router.push(newPath);
      return;
    }
    const sent = sentMessageFromAnswer(raw); // story #4430 — the send answer's `delivery` on the sender's own line
    addMessage(sent, true);
    // S5: 미지원 런타임 차단 hint를 트리거 메시지에 keyed로 적재(차단 발생 시에만 키 존재).
    const gate = raw.command_gate as { blocked?: BlockedHint[] } | undefined;
    const blocked = gate?.blocked;
    if (blocked?.length) {
      setCommandHints((prev) => ({ ...prev, [sent.id]: blocked }));
    }
    // story #2294 AC8/AC11 — references도 raw 최상위(data의 형제)에 실린다. 정상 경로에선
    // dropped가 항상 빈 배열(#2294 AC1이 검색 허용목록을 registry에서 파생시켜 화면이 못
    // 고르는 종류를 애초에 못 보내게 막는다) — 그래도 사람이 손으로 토큰을 치거나 에이전트가
    // API로 본문을 직접 쓰는 경로는 여전히 열려 있어(PO 실측, 2026-07-28) dropped가 비지
    // 않으면 그 자체가 결함 신호다.
    const dropped = parseDroppedReferences(raw);
    if (dropped.length) {
      setReferenceDropHints((prev) => ({ ...prev, [sent.id]: dropped }));
    }
  }, [threadId, addMessage, apiPrefix, pathname, router, nonceFor, accepted, returnToLatest]);

  // story 5059 (B1): while this room is open, ⌘K can put a document in it as a card — through THIS send (the road every message takes); the registration goes with the room
  const sendOne = useCallback((content: string) => handleSend(content), [handleSend]);
  useRegisterRoomSend(sendOne);

  const dismissReferenceDropHint = useCallback((messageId: string) => {
    setReferenceDropHints((prev) => {
      if (!(messageId in prev)) return prev;
      const next = { ...prev };
      delete next[messageId];
      return next;
    });
  }, []);

  // chat-attach: 파일을 GCS에 업로드(서버사이드)하고 첨부 메타를 반환 — 유령경로(/api/chats/.../upload) 폐기.
  // 반환된 메타는 chat-input이 모아 handleSend의 attachments로 한 메시지에 함께 전송한다.
  const handleUploadFile = useCallback(async (file: File, options?: { signal: AbortSignal; onProgress: (part: number) => void }): Promise<SendAttachment> => {
    if (chatOnly) return sendPairedFile(threadId, file, options ?? { signal: new AbortController().signal, onProgress: () => {} }); // story 5232: as it is, in pieces
    const formData = new FormData();
    formData.append('file', file);
    if (projectId) formData.append('project_id', projectId);
    const res = await fetch(`${apiPrefix}/${threadId}/attachments`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) await throwForFailedResponse(res, 'Failed to upload attachment'); // story 4847 — a room with no project says so (by code), not a bare «failed»
    return await res.json() as SendAttachment;
  }, [apiPrefix, threadId, projectId, chatOnly]);

  const handleLoadMore = useCallback(async () => {
    if (!hasMore || !cursor || loadingMore) return;
    const scrollEl = scrollRef.current;
    const prevScrollHeight = scrollEl?.scrollHeight ?? 0;
    setLoadingMore(true);
    await fetchMessages(cursor);
    if (scrollEl) {
      scrollEl.scrollTop += scrollEl.scrollHeight - prevScrollHeight;
    }
  }, [hasMore, cursor, loadingMore, fetchMessages]);

  // CB-S8: 매 render 후 플래그 확인 → DOM에 새 메시지 반영된 직후 스크롤
  useEffect(() => {
    if (shouldScrollToBottomRef.current) {
      shouldScrollToBottomRef.current = false;
      scrollToBottom(true);
    }
  });

  // Deeplink (ade2d6d5) + story 5060 (a hit chosen in the room search): go to a line — scroll to it and flash it (2.2 s).
  // The target is either a chosen line (`jump`: a hit · the same hit again scrolls again, by `seq`) or the URL's `?messageId=`. A line that is not on the screen is NOT searched for page by page any more:
  // the room reads the window AROUND it in one call (`goToMessage` → `?around=`), so a line further back than the latest ~500 is reached too. A line the room does not have (404) → nothing happens (graceful).
  const urlTarget = deepLinkActive ? scrollToMessageId : undefined;
  const scrollTargetId = jump ? jump.id : urlTarget;
  const scrollTargetKey = jump ? `${jump.id}#${jump.seq}` : urlTarget;
  useEffect(() => {
    if (!scrollTargetId || loading) return;
    // 대상이 바뀌면 상태 리셋.
    if (scrollTargetRef.current !== scrollTargetKey) {
      scrollTargetRef.current = scrollTargetKey;
      scrollDoneRef.current = false;
      lastScrolledIdRef.current = null;
    }
    // settle 완료(추가 레이아웃 변화 없음) → 재보정 중단(유저 스크롤 존중).
    if (scrollDoneRef.current) return;

    const container = scrollRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`#msg-${CSS.escape(scrollTargetId)}`);
    if (el) {
      // race fix: 동기 scrollIntoView 는 prepend 페이지 paint/이미지로드 前 측정→target 이 이후
      // 성장으로 밀려 off-screen(top≈15022). rAF 로 paint 後 측정 + messages 변경마다(prepend·이미지) center 재보정.
      if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = requestAnimationFrame(() => {
        container.querySelector<HTMLElement>(`#msg-${CSS.escape(scrollTargetId)}`)?.scrollIntoView({ block: 'center' });
      });
      // 첫 발견 시에만 하이라이트(2.2s).
      if (lastScrolledIdRef.current !== scrollTargetKey) {
        lastScrolledIdRef.current = scrollTargetKey ?? null;
        if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
        setHighlightId(scrollTargetId);
        highlightTimerRef.current = setTimeout(() => setHighlightId(null), 2200);
      }
      // settle 디바운스: 추가 messages 변경 없이 안정되면 done(재보정 정지).
      if (scrollSettleTimerRef.current) clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = setTimeout(() => { scrollDoneRef.current = true; }, 600);
      return;
    }
    // 미발견(URL 딥링크만 — 고른 줄은 goToMessage가 창을 읽은 뒤에만 jump가 선다): 그 줄 둘레 창을 한 번 읽는다.
    if (!jump && urlTarget && aroundTriedForRef.current !== urlTarget) {
      aroundTriedForRef.current = urlTarget;
      void goToMessage(urlTarget);
    }
  }, [scrollTargetId, scrollTargetKey, jump, urlTarget, loading, messages, goToMessage]);

  // 스크롤을 직접 내리면 인디케이터 자동 해제 + story #1977: 하단 근접 시 mark-read(마커를
  // 지나 실제로 최신까지 봤을 때만 — 시안 "스크롤 하단 근접 시 POST /read up_to=최신 본 메시지").
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      if (isNearBottom()) {
        // story 5060: the end of a window of the past is not the room's end — the read mark does not move; the newer side is read instead
        if (awayRef.current) { void loadNewer(); return; }
        setShowNewIndicator(false);
        const latest = messages[messages.length - 1];
        if (latest) markRead(latest.created_at);
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [isNearBottom, messages, markRead, loadNewer]);

  // story 5227 — the room's box gets lower (a phone's keyboard comes up · the message box grows): a browser keeps `scrollTop`, so the last lines go out of view under the edge. Whoever was at the end stays at the end.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let height = el.clientHeight;
    const seen = new ResizeObserver(() => {
      const before = height;
      height = el.clientHeight;
      if (height < before && !awayRef.current && el.scrollHeight - el.scrollTop - before <= 50) scrollToBottom();
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [scrollToBottom]);

  // story 5060 — «find in this room»: ⌘F / Ctrl+F while the room is open (the desktop app has no page-find of its own to lose; in a plain browser the room's find takes the key while the room is open) and the header's button (`searchSignal`).
  const openSearch = useCallback(() => { setSearchOpen(true); setSearchFocusSeq((n) => n + 1); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        // not while another layer owns the keys (a dialog's focus trap · a key somebody else already used) — the room's find must not steal the key from it
        if (e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open]')) return;
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);
  useEffect(() => { if (searchSignal) openSearch(); }, [searchSignal, openSearch]);
  const formatSearchTime = useCallback((iso: string) => formatViewerDate(iso, locale, displayTimezone, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) ?? '', [locale, displayTimezone]);
  const onSearchJump = useCallback((hit: RoomSearchHit) => { void goToMessage(hit.id, hit.threadId); }, [goToMessage]);

  // Auto-load when scrolled to top (IntersectionObserver watches topSentinelRef inside scrollRef)
  useEffect(() => {
    const sentinel = topSentinelRef.current;
    const container = scrollRef.current;
    if (!sentinel || !container || loading) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && hasMore && !loadingMore) {
          void handleLoadMore();
        }
      },
      { root: container, threshold: 0 },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loading, hasMore, loadingMore, handleLoadMore]);

  // story #2572 AC3: 이미 답변된 승인 요청은 버튼을 잠근다(다른 기기·새로고침 후에도 유지).
  // 요청(에이전트 발신, 고정 포맷) 다음에 오는 첫 human allow/deny 답을 그 요청의 답으로
  // 짝짓는다 — 새 요청이 끼어들면 미답변인 채로 넘어간다(그 사이 pendingRequestId 재대입).
  const hitlAnswers = useMemo(() => {
    const map = new Map<string, HitlAnswer>();
    let pendingRequestId: string | null = null;
    for (const m of messages) {
      if (m.sender_type === 'agent' && parseHitlRequest(m.content)) {
        pendingRequestId = m.id;
        continue;
      }
      if (pendingRequestId && m.sender_type === 'human') {
        const reply = isHitlReply(m.content);
        if (reply) {
          map.set(pendingRequestId, reply);
          pendingRequestId = null;
        }
      }
    }
    return map;
  }, [messages]);

  const groups = groupByDate(messages, locale, displayTimezone);
  // [SID:4311 PR 3] 발신자 라벨 — 같은 이름 서로 다른 발신자 둘이면 «· ID 앞 8자»(발신자 id마다 한 번 · 불러온 메시지 안에서만).
  // 내 메시지는 «나»로 서서 셈에서 뺀다(내 이름이 남의 줄에 꼬리를 만들지 않게).
  // story 5032 (C2) — the sender's «→ @○○에게만 전달» line names agents by the room's participants
  const deliveryNameOf = (memberId: string): string | undefined => participants?.find((p) => p.member_id === memberId)?.name?.trim() || undefined;
  const senderLabels = actorRowLabels(messages.filter((m) => m.created_by !== currentTeamMemberId).map((m) => ({ id: m.created_by, label: m.sender_name || t('team') })));

  // story #1977: "여기부터 안읽음" 마커 위치 — markerBoundary(동결된 진입 시점 last_read_at)
  // 이후·타인 발신(§4-1 BE unread 정의 sender IS DISTINCT FROM 나와 동형) 첫 메시지 앞.
  // markerBoundary===undefined(아직 로드 전)면 마커 계산을 보류(오판 방지) — 값 도착 시 자동 재계산.
  const unreadMarkerMessageId = markerBoundary === undefined ? null : (() => {
    const boundaryMs = markerBoundary === null ? 0 : new Date(markerBoundary).getTime();
    const firstUnread = messages.find(
      (m) => m.created_by !== currentTeamMemberId && new Date(m.created_at).getTime() > boundaryMs,
    );
    return firstUnread?.id ?? null;
  })();

  // CB-S9: 모바일에서 스레드 뷰로 전환 중인지 (< lg)
  const isMobileThreadView = activeThread !== null;
  // story #2766(레인 A) — ReadingPanel도 같은 "메인 채팅 숨김" 규칙을 탄다(모바일 전체화면
  // 드로어). ReadingPanel 자신이 이미 자체 닫기(X) 버튼을 갖고 있어(FileViewer/EntityPreviewModal
  // 헤더) ThreadPanel처럼 별도 상단 "뒤로" 바를 새로 만들지 않는다.
  const isMobileReadingView = readingPanelStack.length > 0;
  const isMobileRightPanelView = isMobileThreadView || isMobileReadingView;
  // story 5034 (C4): how the chat and the reading panel share the row — the normal rule is the shell lane's (unchanged), the expanded mode (the whole window, chat beside) is the card story's
  const panelLayout = readingPanelLayout({ expanded: readingPanelExpanded, railMode, isMobileReadingView });

  const unconnectedAgentParticipants = filterUnconnectedAgentParticipants(participants, currentTeamMemberId);

  // story #461e9a54(P0) — 채팅 하위 트리 전체(메시지·입력창 포함)를 이 Provider로 감싼다.
  // EntityChip(embed-card.tsx)·approval-request-card.tsx가 이 값을 useReadingPanel()로
  // 직접 소비 — prop-drilling 없이도 새 임베드 소비처가 자동으로 패널行 된다.
  const readingPanelContextValue = useMemo(
    () => ({ open: openReadingPanel, close: closeReadingPanel, navigateTo: navigateReadingPanelTo }),
    [openReadingPanel, closeReadingPanel, navigateReadingPanelTo],
  );

  return (
    <ReadingPanelProvider value={readingPanelContextValue}>
    <div className={`flex h-full flex-col overflow-hidden ${LAYER.page}`}>
      {/* Mobile thread back — only while a thread panel is open (closes it). The page
          TopBar owns the conversation header, so this no longer duplicates it (S2). */}
      {isMobileThreadView && (
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-border px-3 py-2 lg:hidden">
          <button
            type="button"
            onClick={closeThread}
            className="flex min-h-ds-control touch:min-h-ds-touch items-center gap-1 px-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ChevronLeft className="size-ds-icon-md" />
            {t('title')}
          </button>
          <span className="truncate text-sm font-medium text-foreground">{t('threadLabel')}</span>
        </div>
      )}

      {/* Body: main chat + optional thread panel (side-by-side on desktop) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">

        {/* Main chat — AC8: 모바일에서 스레드/리딩패널 뷰 활성 시 hidden */}
        <div className={`relative flex min-w-0 flex-1 flex-col overflow-hidden ${isMobileRightPanelView ? 'hidden lg:flex' : 'flex'}`} style={panelLayout.chatStyle} {...roomDrop.handlers}>
          {/* story 4946 — the drop guide while a file is over the room (the storage screen's own guide: the same dashed panel, no new part) */}
          {roomDrop.dragging ? (
            <div data-testid="room-drop-overlay" role="status" className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-ds-panel border-2 border-dashed border-ds-action bg-ds-action-soft/80 text-ds-body font-semibold text-ds-action-text">
              {t('dropToAttach')}
            </div>
          ) : null}
          {/* story #2987 AC2 후반+#3621(유나 CHANGES, 단일화) — ConnectionLostBanner
              (connection-lost-banner.tsx) 참고. */}
          {showDisconnectedBanner && (
            <ConnectionLostBanner polling={polling} onRefresh={() => void fetchMessages()} />
          )}
          {missedLines && !showDisconnectedBanner && !awayFromLatest && messages.length > 0 && <MissedLinesStrip onRefresh={runCatchUp} />}
          {/* story #3194(PO 신규 회원 친절도 실측) — 미연결 에이전트에게 첫 메시지를 보내도
              화면 어디에도 신호가 없어 "제품이 죽었다"로 읽히던 결함. 판별자(verified===false)
              는 #2751이 워크포스 목록에 쓰는 get_verified_map 그대로(발명 0) — 여기서 새
              판정을 만들지 않는다. 연결되면(다음 폴링 사이클, page.tsx fetchPresence 15s)
              participants의 verified가 갱신돼 이 배너는 조건이 저절로 꺼진다(자연 소멸,
              별도 dismiss 상태 불요). */}
          {unconnectedAgentParticipants.length === 1 && (
            // story 5212: ONE agent → inside the Mac app the band also offers [이 컴퓨터에서 켜기] (a browser: the same band as before)
            <UnconnectedAgentStartBand
              text={agentNotConnectedBannerText(unconnectedAgentParticipants[0]!, t, tc)}
              href={flatHref(`/organization/workforce/${unconnectedAgentParticipants[0]!.member_id}`)}
              linkLabel={ta('viewConnectionSettings')}
              agentId={unconnectedAgentParticipants[0]!.member_id}
              agentName={unconnectedAgentParticipants[0]!.name}
            />
          )}
          {unconnectedAgentParticipants.length > 1 && (
            <UnconnectedAgentBand
              text={t('agentNotConnectedBannerMulti', { count: unconnectedAgentParticipants.length })}
              href={flatHref(`/organization/workforce/${unconnectedAgentParticipants[0]!.member_id}`)}
              linkLabel={ta('viewConnectionSettings')}
            />
          )}
          {/* story 5060 — find a word in this room (⌘F · the header's magnifier): the bar and the list of hits; a chosen hit goes to its line */}
          <RoomSearchBar
            open={searchOpen}
            focusSeq={searchFocusSeq}
            onClose={() => setSearchOpen(false)}
            apiPrefix={apiPrefix}
            roomId={threadId}
            onJump={onSearchJump}
            formatTime={formatSearchTime}
            foldListOnChoose={isMobile}
            notice={jumpFailed ? t('roomAwayJumpFailed') : null}
          />
          {/* Messages */}
          <div
            ref={scrollRef}
            className="relative min-h-0 flex-1 overflow-y-auto px-6 py-3"
          >
            {/* CB-S8: pull-to-refresh 인디케이터 */}
            {(pullDistance > 0 || isRefreshing) && (
              <div
                className="pointer-events-none flex justify-center pb-2 transition-all"
                style={{ height: isRefreshing ? 40 : pullDistance * 0.6 }}
              >
                <RefreshCw
                  className={`size-ds-icon-md text-muted-foreground transition-transform ${isRefreshing ? 'animate-spin' : ''}`}
                  style={{ transform: `rotate(${(pullDistance / PULL_THRESHOLD) * 180}deg)` }}
                />
              </div>
            )}
            {loading ? (
              <div className="flex h-full items-center justify-center">
                {/* story 5031 (C1): role=status — pressing «다시 시도» removes the focused button, so the loading must be spoken */}
                <p role="status" className="text-sm text-muted-foreground">{tc('loading')}</p>
              </div>
            ) : messages.length === 0 && messagesLoadFailed ? (
              <div className="flex h-full items-center justify-center">
                {/* story 5031 (C1): a failed first read says so AND offers the way out — a finger on a phone had only the sentence (the auto-poll runs only while the live link is down; the pull-down is a hidden gesture) */}
                <ErrorState
                  title={t('messagesLoadFailed')}
                  onRetry={() => { setLoading(true); void fetchMessages(); }}
                />
              </div>
            ) : messages.length === 0 ? (
              <div className="flex h-full items-center justify-center">
                <EmptyState
                  title={t('messagesEmptyTitle')}
                  className="w-full max-w-xs"
                />
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {/* sentinel: IntersectionObserver triggers auto-load when scrolled to top */}
                <div ref={topSentinelRef} className="h-px w-full" />
                {hasMore && (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => void handleLoadMore()}
                      disabled={loadingMore}
                      className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      {loadingMore ? tc('loading') : t('viewPreviousMessages')}
                    </button>
                  </div>
                )}

                {groups.map((group) => (
                  <div key={group.date} className="flex flex-col gap-3">
                    <div className="flex items-center gap-3">
                      <div className="h-px flex-1 bg-ds-line" />
                      <span className="text-editorial-meta text-muted-foreground">{group.date}</span>
                      <div className="h-px flex-1 bg-ds-line" />
                    </div>

                    {group.messages.map((msg, idx) => {
                      const prev = group.messages[idx - 1];
                      // story 4887 (UI-4 P4-a) — one run = the same sender with no gap over five minutes (timeline-grouping.ts)
                      const isGrouped = continuesRun(prev, msg);
                      return (
                        <Fragment key={msg.id}>
                          {/* story #1977: "여기부터 안읽음" — info 톤(안내), 빨강 0(시안 768e89b5 v2). */}
                          {msg.id === unreadMarkerMessageId && (
                            <div className="my-1 flex items-center gap-2.5" role="separator" aria-label={t('unreadMarker')}>
                              <div className="h-px flex-1 bg-info/50" />
                              {/* story #2590(TIER3) — tint 위 계열색 글자는 text-foreground(#2420 규칙). */}
                              <span className="rounded-full bg-info-tint px-3 py-0.5 text-editorial-meta font-bold text-foreground">
                                {t('unreadMarker')}
                              </span>
                              <div className="h-px flex-1 bg-info/50" />
                            </div>
                          )}
                          <ReadingPanelOrigin messageId={msg.id}>
                          <ChatBubble
                            message={
                              blockedMemberIds.has(msg.created_by) && msg.is_blocked_sender !== true
                                ? { ...msg, is_blocked_sender: true }
                                : msg
                            }
                            isMine={msg.created_by === currentTeamMemberId}
                            isGrouped={isGrouped}
                            senderLabel={senderLabels.get(msg.created_by)}
                            deliveryNameOf={deliveryNameOf}
                            onOpenThread={openThread}
                            onGoToMessage={(id) => { void goToMessage(id); }}
                            onOpenReadingPanel={(target) => openReadingPanel(target.kind === 'entity' ? { ...target, fromMessageId: msg.id } : target)}
                            onDelete={handleDeleteMessage}
                            onBlockUser={
                              msg.created_by !== currentTeamMemberId
                                ? () => handleRequestBlockUser(msg.created_by, msg.sender_name)
                                : undefined
                            }
                            presenceStatus={presenceById?.[msg.created_by]}
                            isWorking={typingAgents.some((a) => a.id === msg.created_by)}
                            highlight={msg.id === highlightId}
                            projectId={projectId}
                            entityStatusByKey={entityStatusByKey}
              eventDefinitionsByKey={eventDefinitionsByKey}
                            gateByKey={gateByKey}
                            onFillComposer={handleFillComposer}
                            hitlAnswer={hitlAnswers.get(msg.id) ?? null}
                            onRespondHitl={(content) => handleSend(content)}
                            isCiteAnchor={citeSelection.isAnchor(msg.id)}
                            isCiteInRange={citeSelection.isInRange(msg.id, orderedMessageIds)}
                            citeAction={
                              citeSelection.mode === 'confirming'
                                ? undefined // 범위 확定 후엔 저장/취소를 먼저 끝내게(재선택은 취소부터).
                                : citeSelection.mode === 'anchored'
                                  ? { kind: 'end', onSelect: () => citeSelection.confirmEnd(msg.id, orderedMessageIds) }
                                  : { kind: 'start', onSelect: () => citeSelection.startSelection(msg.id) }
                            }
                          />
                          </ReadingPanelOrigin>
                          {/* story #4761 (D3): 내가 방금 보낸 메시지가 스스로는 못 닿는 에이전트(맨 호스팅 MCP)로 갈 때 — «입력 중» 대신
                              사실과 할 일. 그 에이전트가 이 뒤로 한 마디라도 하면 줄이 사라진다. */}
                          {msg.created_by === currentTeamMemberId && (msg.agent_wake ?? recalledAgentWake(msg.id)) && (
                            <AgentWakeNotice
                              targets={agentsStillToWake(msg.agent_wake ?? recalledAgentWake(msg.id), [...messages.slice(messages.findIndex((m) => m.id === msg.id) + 1), ...(wakeEnded[msg.id] ?? []).map((created_by) => ({ created_by }))])}
                            />
                          )}
                          {/* S5: 트리거 메시지 직후 차단 hint notice(차단 에이전트별 1건) */}
                          {commandHints[msg.id]?.map((h) => (
                            <CommandHintNotice key={h.agent_id} hint={h} />
                          ))}
                          {/* story #2294 AC8: 트리거 메시지 직후 참조 저장실패 notice(종류-무관 1건) */}
                          {referenceDropHints[msg.id] && (
                            <ReferenceDropNotice
                              dropped={referenceDropHints[msg.id]!}
                              onDismiss={() => dismissReferenceDropHint(msg.id)}
                            />
                          )}
                        </Fragment>
                      );
                    })}
                  </div>
                ))}

                <div ref={bottomRef} />
              </div>
            )}
          </div>

          {/* story 5060 — away from the room's end (after a jump to an old line): say so, offer the newer lines and the way back (new lines that came meanwhile are counted on the button) */}
          {awayFromLatest && (
            <div className="flex flex-shrink-0 flex-wrap items-center justify-center gap-2 border-t border-ds-line bg-ds-surface px-4 py-1.5" data-testid="room-away-strip">
              <span role="status" className="text-ds-small text-ds-ink-2">{t('roomAwayBanner')}</span>
              {newerCursor ? (
                <Button type="button" variant="quiet" disabled={loadingNewer} onClick={() => void loadNewer()} data-testid="room-away-load-newer">{t('roomAwayLoadNewer')}</Button>
              ) : null}
              <Button type="button" variant="primary" onClick={() => void returnToLatest()} data-testid="room-away-back">
                {newWhileAway > 0 ? t('roomAwayNewCount', { count: newWhileAway }) : t('roomAwayBackToLatest')}
              </Button>
            </div>
          )}

          {/* AC2(CB-S8): 새 메시지 인디케이터 */}
          {showNewIndicator && (
            <div className="flex flex-shrink-0 justify-center py-1">
              <button
                type="button"
                onClick={() => { setShowNewIndicator(false); scrollToBottom(true); }}
                className="rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-primary shadow-sm transition-colors hover:bg-ds-surface-soft"
              >
                {t('newMessagesIndicator')}
              </button>
            </div>
          )}

          {/* 1aeecdde P2: "...is typing" — 메시지 리스트 아래·composer 위·답장 생성 중·완료 시 사라짐(aria-live) */}
          {typingAgents.length > 0 && (
            <div className="flex flex-shrink-0 items-center gap-2 px-4 py-1.5 text-xs text-muted-foreground" aria-live="polite">
              <span className="flex items-center gap-0.5" aria-hidden>
                <span className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-pulse" />
                <span className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-pulse [animation-delay:150ms]" />
                <span className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-pulse [animation-delay:300ms]" />
              </span>
              <span>
                {typingAgents.length === 1
                  ? doingLine(t, typingAgents[0]?.doing ?? null, typingAgents[0]?.name ?? '')
                  : t('othersTyping', { name: typingAgents[0]?.name ?? '', count: typingAgents.length - 1 })}
              </span>
            </div>
          )}

          {/* story #2265(C-7) 저장 조각 — 선택 중/확定 후 안내+저장. idle이면 안 뜬다(무변화). */}
          {citeSelection.mode !== 'idle' && (
            <CitationComposeBar
              mode={citeSelection.mode}
              selectedCount={
                citeSelection.rangeStartId && citeSelection.rangeEndId
                  ? Math.max(0, orderedMessageIds.indexOf(citeSelection.rangeEndId) - orderedMessageIds.indexOf(citeSelection.rangeStartId) + 1)
                  : 0
              }
              saveState={citationSaveState}
              onCancel={() => { citeSelection.cancel(); setCitationSaveState('idle'); }}
              onSave={() => { if (projectId) setCitationPickerOpen(true); }}
            />
          )}

          {composeNotice && composeNoticeOpen ? <ComposeMovedNotice text={composeNotice} /> : null}

          {/* Input — story 4906: while the round support button is drawn the composer keeps its right 64px free, so [Send] is not under it */}
          <SupportLauncherClearance>
            <ChatInput
              threadId={threadId}
              onSend={handleSend}
              onUploadFile={chatOnly && insidePhoneApp() && !phoneCarriesBytes() ? undefined : handleUploadFile}
              projectId={projectId}
              commandTargets={commandTargets}
              placeholder={chatOnly ? t('chatOnlyInputPlaceholder') : isMobile ? t('inputPlaceholderMobile') : t('inputPlaceholderFull')}
              onEscape={() => router.replace(backHref)}
              currentTeamMemberId={currentTeamMemberId}
              participants={participants}
              prefillCommand={prefillCommand}
              incomingFiles={incomingFiles}
              onDraftChange={handleDraftChange}
              workingAgents={composerWorking}
            />
          </SupportLauncherClearance>

          {/* story #2265(C-7) — 확定된 범위를 어느 스토리에 붙일지 고르는 자리. 기존
              StoryPickerDialog 재사용(새 피커 0). projectId 없으면(비-프로젝트 DM 등)
              저장 버튼 자체를 못 누르게 막지 않고 다이얼로그 진입만 막는다(방어적). */}
          {projectId && (
            <StoryPickerDialog
              open={citationPickerOpen}
              onOpenChange={setCitationPickerOpen}
              projectId={projectId}
              onSelect={(storyId) => { if (storyId) void handleSaveCitation(storyId); }}
            />
          )}
        </div>

        {/* AC7/AC8: 스레드 패널 — 데스크톱 사이드 패널 / 모바일 전체 뷰 */}
        {activeThread && (
          // story #2910(S2f/R3) — ReadingPanel과 동형 slide-in(1회, activeThread가 null→값
          // 전환될 때만 — 다른 스레드로 전환은 ThreadPanel 자체 key가 담당, 이 wrapper는 안
          // 리마운트돼 재발화 없음). exit 애니 의도적 무(ReadingPanel과 동일 판정).
          // story 4887 (UI-4 P6-b) — this wrapper exists ONLY while a thread is open (activeThread), which is exactly when isMobileThreadView is true: the old
          // `isMobileThreadView ? 'flex-1' : 'hidden w-80 …'` therefore always took the first branch, and on desktop the thread panel was `flex-1` like the main
          // column — an even split of the space, not the fixed 320 px slot the second branch described (that branch was dead code). Now: full screen on a phone
          // (`flex-1`), a FIXED slot from lg up (`flex-none`): 300 px between lg and xl, 320 px from xl.
          <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right duration-150 @container flex flex-col overflow-hidden flex-1 lg:w-75 lg:flex-none xl:w-64">
            <ThreadPanel
              key={activeThread.id}
              parentMessage={activeThread}
              conversationId={threadId}
              currentTeamMemberId={currentTeamMemberId}
              projectId={projectId}
              onClose={closeThread}
              incomingMessage={threadIncoming?.parent_id === activeThread.id ? threadIncoming : null}
              refreshSignal={reconnects}
              onReplyAdded={handleReplyAdded}
              onMarkRead={markRead}
              onDeleteParent={handleDeleteMessage}
              entityStatusByKey={entityStatusByKey}
              eventDefinitionsByKey={eventDefinitionsByKey}
              requestedEntityStatusKeysRef={requestedEntityStatusKeysRef}
              setEntityStatusByKey={setEntityStatusByKey}
              gateByKey={gateByKey}
              requestedGateIdsRef={requestedGateIdsRef}
              setGateByKey={setGateByKey}
            />
          </div>
        )}

        {/* story #2766(레인 A) §A1 — ReadingPanel: 데스크톱 clamp(480px,40vw,720px) 사이드 /
            모바일 전체 뷰. ThreadPanel과 같은 슬롯이지만 폭 규격이 다르다(320px 고정이 아님
            — 문서 가독 기준 폭). */}
        {readingPanelStack.length > 0 && (
          // story #2910(S2f/R3) — 패널이 처음 열릴 때 1회만 slide-in(이 div는 push/pop마다
          // readingPanelStack 참조만 바뀔 뿐 리마운트되지 않아 재발화 안 함 — 스택 전환은
          // reading-panel.tsx 안쪽 콘텐츠 wrapper가 자기 key로 별도 담당, 자연 분리).
          // exit(닫기) 애니는 의도적 무(PO 판정 — 즉시 사라짐=반응성 피드백).
          <div
            className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right duration-150 flex flex-col overflow-hidden flex-1 lg:w-(--reading-w) lg:flex-none lg:shrink-0"
            // story #2921 S6(유나 확定④) — rail이 접힌/오버레이 상태(xl 미만+reading 열림)에선
            // clamp 대신 480px 고정(Pedro 산수: main 544 보장은 reading=480 전제). xl↑나
            // reading 닫힘(=railMode 'normal')은 기존 clamp(480,40vw,720) 그대로.
            // story 5031 (C1, found by the BE lane · PO 11-26): `isMobileReadingView` is true whenever a panel is open, so the fixed width never applied — on a desktop the room and the panel split 50/50. A phone is full screen (`flex-1`); from lg up the panel is a fixed slot whose width is this CSS variable.
            // C4 (5034): the whole-window tier brings its own flex style (panelLayout); the CSS variable is the fixed slot the other two tiers use — one style object carries both.
            style={{ ...panelLayout.panelStyle, '--reading-w': railMode === 'normal' ? 'clamp(480px, 40vw, 720px)' : '480px' } as CSSProperties}
          >
            <ReadingPanel stack={readingPanelStack} onNavigateTo={navigateReadingPanelTo} onClose={closeReadingPanel} expanded={readingPanelExpanded} onToggleExpanded={toggleReadingPanelExpanded} />
          </div>
        )}
      </div>
      {/* story #2349 — 「안 바뀌는 것」을 말하는 문장이 핵심(PO 규격, 빼지 않는다). */}
      <ConfirmDialog
        open={blockConfirmTarget !== null}
        onOpenChange={(open) => { if (!open) setBlockConfirmTarget(null); }}
        title={t('blockUserConfirmTitle')}
        description={t('blockUserConfirmDescription', { name: blockConfirmTarget?.memberName ?? '' })}
        cancelLabel={t('blockUserConfirmCancel')}
        confirmLabel={t('blockUserConfirmConfirm')}
        onConfirm={() => { if (!blockSubmitting) void handleConfirmBlockUser(); }}
      />
    </div>
    </ReadingPanelProvider>
  );
}
