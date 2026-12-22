'use client';

import { MissedLinesStrip } from './missed-lines-strip';
import { useCatchUp } from './use-catch-up';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { IconButton } from '@/components/ds/icon-button';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import { normalizeToMessage, sentMessageFromAnswer } from '@/hooks/use-chat-sse';
import { useSendAttempts } from './use-send-attempts';
import { ChatBubble } from './chat-bubble';
import { ReadingPanelOrigin } from './reading-panel-context';
import { ChatInput } from './chat-input';
import { useChatOnlyScreen } from '@/lib/chat-only-screen';
import { SupportLauncherClearance } from '@/components/support-widget/support-launcher-clearance';
import type { EntityStatusFetchState } from '@/components/chat/entity-status-labels';
import { useEntityStatusBatchFetch } from '@/hooks/use-entity-status-batch';
import { useGateBatchFetch } from '@/hooks/use-gate-batch';
import type { CardState as GateCardState } from '@/components/chat/approval-request-card';
import type { EventDefinitionSummary } from '@/lib/block-template';

import { fetchWithAuth } from '@/lib/db/client';
import { parseCursorMeta } from '@/lib/pagination';
import { throwIfTooLong } from '@/lib/message-too-long';
import { useToast } from '@/components/ui/toast';
import { throwForFailedResponse } from '@/lib/chat-attachment-error';
import { applyKnownBlockAnswers, onChatBlockAnswered, withBlockAnswer } from '@/lib/chat-block-answers';
import { announceChatMessageDeleted, onChatMessageDeleted, tombstoneKnownDeleted, withMessageTombstoned } from '@/lib/chat-message-deleted';
import { actorRowLabels } from '@/lib/member-display';
import { LAYER } from '@/components/ds/layers';

// story #2262 PR② — 배치조회가 꺼진(구 호출부) 경우 훅에 넘길 안정적인 빈 배열 참조(매
// 렌더 새 배열을 만들면 useEntityStatusBatchFetch의 effect가 messages 변경으로 오인해
// 매번 재실행된다 — 어차피 빈 배열이라 fetch는 안 나가지만 불필요한 재실행 자체를 막는다).
const EMPTY_THREAD_MESSAGES: ChatMessage[] = [];

interface ThreadPanelProps {
  parentMessage: ChatMessage;
  conversationId: string;
  currentTeamMemberId: string;
  projectId?: string;
  onClose: () => void;
  // Injected by parent SSE to push new thread messages
  incomingMessage?: ChatMessage | null;
  // P2 RC: notify parent to increment reply_count when own reply sent
  onReplyAdded?: (parentId: string) => void;
  /** story #2262 AC2 PR② — ChatView가 만든 「대화 전체 1개」 캐시·요청장부를 그대로
   * 물려받는다(별도로 안 만든다) — 부모 메시지는 이미 채워진 캐시를 그리기만 하지만,
   * 스레드 답글 자신의 참조는 이 훅으로 직접 배치조회한다(같은 requestedKeysRef를
   * 공유해 중복 fetch 방지, PO 지적 2026-08-08 — 스레드 전용 참조가 예전엔 영원히
   * "아직 모름"에 고착됐었다). 둘 다 생략하면(undefined) 스레드 패널 배치조회 자체가
   * 꺼진다(기존 회귀 없음 — 옛 테스트 호출부 대비). */
  entityStatusByKey?: Record<string, EntityStatusFetchState>;
  requestedEntityStatusKeysRef?: RefObject<Set<string>>;
  setEntityStatusByKey?: (updater: (prev: Record<string, EntityStatusFetchState>) => Record<string, EntityStatusFetchState>) => void;
  /** story #2637 — chat-view.tsx의 event_definitions 카탈로그 캐시를 그대로 물려받는다
   * (entityStatusByKey와 동일 이유·별도로 안 만든다). */
  eventDefinitionsByKey?: Record<string, EventDefinitionSummary> | null;
  /** story #5ace2e84 — chat-view.tsx의 gate 배치조회 캐시·요청장부를 그대로 물려받는다
   * (entityStatusByKey와 동일 이유). 스레드 답글에 걸린 결재카드도 같은 장부를 공유해
   * 부모 메시지 카드와 중복 fetch가 안 난다. 둘 다 생략하면(undefined) 이 패널의 gate
   * 배치조회가 꺼지고 카드는 개별 fetchGate()로 자연 폴백(회귀 0). */
  gateByKey?: Record<string, GateCardState>;
  requestedGateIdsRef?: RefObject<Set<string>>;
  setGateByKey?: (updater: (prev: Record<string, GateCardState>) => Record<string, GateCardState>) => void;
  /** 답글 뱃지 안 꺼지는 버그 fix(2026-08-24, 선생님 리포트) — chat-view.tsx의 markRead(top-level
   * mark-read와 동일 엔드포인트·멱등 GREATEST 래칫)를 그대로 물려받는다. 이 패널은 열리면 항상
   * 최신 답글까지 자동 스크롤(위 shouldScrollToBottomRef)이라 "열람=끝까지 봄"이 성립 — 로드
   * 완료 시·신규 답글 수신 시 마크리드해야 conversation-level unread_count가 내려간다(스레드
   * 답글도 parent_id 구분 없이 unread_count를 올리는 chat-list-view.tsx#applyConversationMessageUpdate
   * 와 대칭). */
  /** deleting the ORIGINAL message (shown at the top of the thread) is the room's business — it lives in the room's list: the room hands its own delete handler */
  onDeleteParent?: (messageId: string) => void;
  onMarkRead?: (upToIso: string) => void;
  /** story 5227 — grows when the live stream is back: the replies that came while it was down are read again */
  refreshSignal?: number;
}

/** story 5227: how many pages of 200 replies a reconnect reads back to meet the last reply that was read */
const CATCH_UP_PAGES = 3;
/** the replies a read brought, then the ones that came live after the server made that page */
function withLiveEnd(data: ChatMessage[], prev: ChatMessage[]): ChatMessage[] {
  const ids = new Set(data.map((m) => m.id));
  const last = data[data.length - 1]?.created_at ?? '';
  return [...data, ...prev.filter((m) => !ids.has(m.id) && m.created_at >= last)];
}

export function ThreadPanel({
  parentMessage,
  conversationId,
  currentTeamMemberId,
  projectId,
  onClose,
  incomingMessage,
  onReplyAdded,
  entityStatusByKey,
  requestedEntityStatusKeysRef,
  setEntityStatusByKey,
  eventDefinitionsByKey,
  gateByKey,
  requestedGateIdsRef,
  setGateByKey,
  onMarkRead,
  onDeleteParent,
  refreshSignal = 0,
}: ThreadPanelProps) {
  // story #3783 — "불러오는 중…", common ns의 기존 loading 키 재사용.
  const tc = useTranslations('common');
  const t = useTranslations('chats');
  const chatOnly = useChatOnlyScreen(); // story 5215: the second computer's screen — no status / gate batch reads
  const { addToast } = useToast();
  const panelRef = useRef<HTMLDivElement>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef<ChatMessage[]>([]); // the delete handler reads the replies as they are now
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const [loading, setLoading] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);
  // AC6: CB-S8 패턴 — render 후 DOM 반영된 직후 스크롤 보장
  const shouldScrollToBottomRef = useRef(false);

  // story #2262 PR② — ChatView가 안 물려주면(구 호출부·테스트) 배치조회 기능 자체를 끈다
  // (fetch 자체가 안 나가게 messages를 빈 배열로 훅에 넘긴다 — hook 자체는 rules-of-hooks
  // 때문에 조건부 호출 불가라 항상 부르되 입력으로 무력화한다).
  const localRequestedKeysRef = useRef<Set<string>>(new Set());
  const noopSetEntityStatusByKey = useCallback(() => {}, []);
  useEntityStatusBatchFetch(
    setEntityStatusByKey && !chatOnly ? messages : EMPTY_THREAD_MESSAGES,
    requestedEntityStatusKeysRef ?? localRequestedKeysRef,
    setEntityStatusByKey ?? noopSetEntityStatusByKey,
  );

  // story #5ace2e84 — 위 entityStatusByKey와 동일 정신(꺼짐 폴백 패턴 그대로).
  const localRequestedGateIdsRef = useRef<Set<string>>(new Set());
  const noopSetGateByKey = useCallback(() => {}, []);
  useGateBatchFetch(
    setGateByKey && !chatOnly ? messages : EMPTY_THREAD_MESSAGES,
    requestedGateIdsRef ?? localRequestedGateIdsRef,
    setGateByKey ?? noopSetGateByKey,
  );

  // story 5227: the thread is read when it opens and again when the stream is back. An older read that answers after a newer one was applied is dropped (it would take the newer replies away)
  const readSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const readEndRef = useRef<string | null>(null); // the last reply a READ vouches for (a live reply does not move it: the stream may have missed some before it)
  const openRef = useRef(true); // an answer that comes after the thread was closed is dropped: nobody saw those replies, so they are not marked read
  useEffect(() => { openRef.current = true; return () => { openRef.current = false; }; }, []);
  const fetchThreadMessages = useCallback(async () => {
    const seq = ++readSeqRef.current;
    try {
      const res = await fetchWithAuth(
        `/api/conversations/${conversationId}/messages?thread_id=${parentMessage.id}`,
      );
      if (!res.ok) return;
      const raw = await res.json() as Record<string, unknown>;
      const rawData = (Array.isArray(raw) ? raw : (raw.data ?? [])) as Record<string, unknown>[];
      const data = rawData.map(normalizeToMessage);
      if (!openRef.current || seq < appliedSeqRef.current) return;
      appliedSeqRef.current = seq;
      readEndRef.current = data[data.length - 1]?.id ?? null;
      setMessages((prev) => withLiveEnd(data, prev));
      // 패널이 열리면 항상 하단까지 스크롤(아래 effect)이라 "로드=최신까지 열람" — 답글이
      // 없으면 원 메시지까지만 본 것이므로 parentMessage.created_at으로 마크리드.
      const latest = data[data.length - 1];
      onMarkRead?.(latest ? latest.created_at : parentMessage.created_at);
    } finally {
      setLoading(false);
    }
  }, [conversationId, parentMessage.id, parentMessage.created_at, onMarkRead]);

  useEffect(() => {
    void fetchThreadMessages();
  }, [fetchThreadMessages]);

  // story 5227 — the stream is back: the replies from the first one on the screen on are taken from the server; a reply that came live after the page was made stays at the end.
  // Nothing new → nothing moves (no scroll, no read mark). A failed read leaves the thread as it is and is asked for again (use-catch-up.ts).
  const catchUp = useCallback(async (): Promise<boolean> => {
    const seq = ++readSeqRef.current;
    const end = readEndRef.current;
    let rows: ChatMessage[] = [];
    let before: string | null = null;
    let met = false;
    // back from the newest page until it meets the last reply that was read; past that many pages the newest ones stand alone, as when the thread is opened (never a hole between two parts)
    for (let i = 0; i < CATCH_UP_PAGES; i += 1) {
      const res = await fetchWithAuth(`/api/conversations/${conversationId}/messages?thread_id=${parentMessage.id}&limit=200${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      if (!res.ok) return false;
      const raw = await res.json() as { data?: unknown; meta?: unknown };
      if (!Array.isArray(raw.data)) return false;
      rows = [...(raw.data as Record<string, unknown>[]).map(normalizeToMessage), ...rows];
      met = end !== null && rows.some((m) => m.id === end);
      const paging = parseCursorMeta(raw.meta, 'thread-panel catch-up');
      before = paging.hasMore ? paging.nextCursor : null;
      if (met || !before) break;
    }
    if (!openRef.current || seq < appliedSeqRef.current) return true;
    appliedSeqRef.current = seq;
    setLoading(false); // the first read may still be out: the replies are here, so the thread shows them now
    const top = met ? messagesRef.current[0]?.created_at ?? '' : '';
    const data = rows.filter((m) => m.created_at >= top);
    const latest = data[data.length - 1];
    if (!latest) return true;
    readEndRef.current = latest.id;
    const known = new Set(messagesRef.current.map((m) => m.id));
    const ids = new Set(data.map((m) => m.id));
    setMessages((prev) => [...(met ? prev.filter((m) => !ids.has(m.id) && m.created_at < data[0]!.created_at) : []), ...withLiveEnd(data, prev)]);
    if (data.every((m) => known.has(m.id))) return true;
    shouldScrollToBottomRef.current = true;
    onMarkRead?.(latest.created_at);
    return true;
  }, [conversationId, parentMessage.id, onMarkRead]);
  const { behind: missedLines, run: runCatchUp } = useCatchUp(catchUp);
  const seenSignalRef = useRef(refreshSignal);
  useEffect(() => {
    if (seenSignalRef.current === refreshSignal) return;
    seenSignalRef.current = refreshSignal;
    runCatchUp();
  }, [refreshSignal, runCatchUp]);

  // Scroll to bottom on load
  useEffect(() => {
    if (!loading) bottomRef.current?.scrollIntoView({ behavior: 'instant' });
  }, [loading]);

  // AC4/AC6: SSE 주입 + CB-S8 패턴 스크롤 (setTimeout 제거)
  useEffect(() => {
    if (!incomingMessage) return;
    setMessages((prev) => {
      if (prev.some((m) => m.id === incomingMessage.id)) return prev;
      return [...prev, incomingMessage];
    });
    shouldScrollToBottomRef.current = true;
    // 패널이 열려있는 동안 도착한 답글도 자동 스크롤로 즉시 열람됨 — top-level chat-view.tsx의
    // addMessage(nearBottom일 때 markRead)와 동형.
    onMarkRead?.(incomingMessage.created_at);
  }, [incomingMessage, onMarkRead]);

  // AC6: 매 render 후 플래그 확인 → DOM 업데이트 직후 스크롤 (bare useEffect)
  useEffect(() => {
    if (shouldScrollToBottomRef.current) {
      shouldScrollToBottomRef.current = false;
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  });

  const { nonceFor, accepted } = useSendAttempts();
  const handleSend = useCallback(async (content: string, mentionedIds?: string[]) => {
    // story 5043 (C10): the token belongs to the DRAFT — the same reply sent again after a failed or lost send keeps it (the server makes one message of it); let go when the server accepted
    const attemptKey = JSON.stringify([parentMessage.id, content, mentionedIds ?? null]);
    const body: Record<string, unknown> = { content, thread_id: parentMessage.id, client_nonce: nonceFor(attemptKey) }; // story #4440
    if (mentionedIds && mentionedIds.length > 0) body.mentioned_ids = mentionedIds;
    const res = await fetchWithAuth(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await throwIfTooLong(res, false); // story 5215 (a reply carries no file)
    if (!res.ok) await throwForFailedResponse(res, 'Failed to send thread reply'); // story 5225 — a moved organization's refusal keeps its reason
    const raw = await res.json() as Record<string, unknown>;
    accepted(attemptKey);
    const msg = sentMessageFromAnswer(raw); // story #4430 — the send answer's `delivery` on the sender's own line
    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
    // P2 RC: SSE excludes own messages → manually bump parent reply_count
    onReplyAdded?.(parentMessage.id);
    // AC3/AC6: optimistic update 후 render 완료 시 스크롤
    shouldScrollToBottomRef.current = true;
  }, [conversationId, parentMessage.id, onReplyAdded, nonceFor, accepted]);

  // [SID:4311 PR 3] 원본 + 답글 한 목록 — 같은 이름 서로 다른 발신자 둘이면 «· ID 앞 8자»(발신자 id마다 한 번 · 내 메시지는 «나»라 셈에서 뺌).
  const senderLabels = actorRowLabels([parentMessage, ...messages].filter((m) => m.created_by !== currentTeamMemberId).map((m) => ({ id: m.created_by, label: m.sender_name || t('team') })));

  // what the thread is ABOUT, in one word (the head says «스레드 ··· {kind} · N개의 답글»): an approval request, an event card, a command's result or a plain message
  const parentKind = parentMessage.approval_target ? t('approvalRequestLabel')
    : parentMessage.event ? t('threadKindEvent')
    : parentMessage.server_command ? t('serverCommandBadge')
    : t('threadKindMessage');

  // story 4887 — the message menu inside a thread used to be a dead end («답글 달기» · «삭제» did nothing). A thread is flat: «reply» means «write in THIS thread» — the composer takes the focus.
  const focusReply = useCallback(() => {
    panelRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
  }, []);

  // story 4903 AC3 — ANOTHER person deleted a reply of this thread: the server's frame reaches this open panel (see the room's own listener) and the reply becomes the tombstone at once.
  // (The thread's original is the room's copy: the room tombstones it and hands the panel the new copy.)
  // a replies fetch that was already in flight (or the replies a closed panel kept while it was closed) must not bring the text back: re-applied after every change, before paint
  useLayoutEffect(() => { setMessages((prev) => tombstoneKnownDeleted(prev, conversationId)); }, [messages, conversationId]);
  // story 5062 (K2) — a card among the replies was ANSWERED: it turns into its answer at once (the room's own listener does the same for the room's list)
  useLayoutEffect(() => { setMessages((prev) => applyKnownBlockAnswers(prev, conversationId)); }, [messages, conversationId]);
  useEffect(() => onChatBlockAnswered((d) => {
    if (d.conversationId !== conversationId) return;
    setMessages((prev) => withBlockAnswer(prev, d.messageId, d.blockIndex, d.answer));
  }), [conversationId]);
  useEffect(() => onChatMessageDeleted((d) => {
    if (d.conversationId !== conversationId || !d.messageId) return;
    setMessages((prev) => withMessageTombstoned(prev, d.messageId!, d.deletedAt));
  }), [conversationId]);

  // the same tombstone the room's list uses (the row stays as a placeholder; a failure is always shown — story #2319 AC②)
  const handleDeleteReply = useCallback(async (messageId: string) => {
    try {
      const res = await fetchWithAuth(`/api/conversations/${conversationId}/messages/${messageId}`, { method: 'DELETE' });
      if (!res.ok) {
        addToast({ type: 'error', title: t('deleteMessageErrorTitle'), body: t('deleteMessageErrorBody') });
        return;
      }
      const body = (await res.json()) as { deleted_at?: string | null };
      // the room LIST may hold this reply as the room's latest message (its one-line preview): tell it
      const gone = messagesRef.current.find((m) => m.id === messageId);
      if (gone) announceChatMessageDeleted({ conversationId, createdAt: gone.created_at, messageId, threadId: parentMessage.id, deletedAt: body.deleted_at ?? null }); // with the id (5664 codex): matched by it, remembered for a response in flight
      setMessages((prev) => prev.map((m) => (
        m.id === messageId ? { ...m, content: '', deleted_at: body.deleted_at ?? new Date().toISOString() } : m
      )));
    } catch {
      addToast({ type: 'error', title: t('deleteMessageErrorTitle'), body: t('deleteMessageErrorBody') });
    }
  }, [conversationId, parentMessage.id, addToast, t]);

  return (
    <div ref={panelRef} className={`flex h-full flex-col overflow-hidden border-l border-border ${LAYER.page}`} data-testid="thread-panel">
      {/* Header — story #2911(S2e②③/R4) 「s2e-thread-depth-grammar」 확定: ReadingPanel과
          «같은 칩 브레드크럼» 문법(칩 버튼 + `›` text-border 구분자, 동일 토큰/스타일).
          「스레드」 평문 폐기. 스레드는 단일 레벨이라 세그먼트는 정확히 2개 — [대화](뒤로
          어포던스, 모바일 「← 대화」 텍스트 바를 이 칩이 대체) › [원 메시지 요약](스크롤로
          pin이 밀려도 헤더에 «어느 스레드인지» 상시 유지, 현 위치라 비클릭·ReadingPanel의
          최상단 세그먼트와 같은 문법). tint는 유나양 확定(2026-08-21) — chat_message는
          의도적 무색(§2263 C-7)이고 메시지는 5계열 어느 의미도 아니라 둘 다 중립 muted bg
          하나로 통일, 구분은 색이 아니라 아이콘+텍스트 weight로만(아래). */}
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-ds-line px-4 py-0.5" data-testid="thread-head">
        {/* the phone's way back to the room: a thread is a full screen there */}
        <IconButton icon="arrow_back" label={t('title')} onClick={onClose} className="-ml-1 lg:hidden" data-testid="thread-back" />
        <h2 className="m-0 text-ds-body font-semibold text-ds-ink">{t('threadLabel')}</h2>
        <p className="ml-auto min-w-0 truncate text-ds-mono-md tabular-nums text-ds-ink-3" data-testid="thread-meta">
          {parentKind} · {t('replyCount', { count: messages.length })}
        </p>
        <IconButton icon="close" label={t('closeThread')} onClick={onClose} />
      </div>

      {/* story 4887 (UI-4 screen PR · the approved thread) — the original message sits at the top as the thread's subject: no «원본 메시지» label, no rail — a card (approval · event) already draws itself as a card */}
      <div className="flex-shrink-0 border-b border-ds-line px-4 py-3" data-testid="thread-original">
        {/* story 5065: what is pressed inside this message (an artifact chip · a server card) knows its message — the way back from the artifact's own screen lands on this line (a reply: the room reads the window around its parent) */}
        <ReadingPanelOrigin messageId={parentMessage.id}>
          <ChatBubble
            message={parentMessage}
            isMine={parentMessage.created_by === currentTeamMemberId}
            plainRow
            isGrouped={false}
            onMenuReply={focusReply}
            onDelete={onDeleteParent}
            senderLabel={senderLabels.get(parentMessage.created_by)}
            projectId={projectId}
            entityStatusByKey={entityStatusByKey}
            eventDefinitionsByKey={eventDefinitionsByKey}
            gateByKey={gateByKey}
          />
        </ReadingPanelOrigin>
      </div>

      {missedLines && <MissedLinesStrip onRefresh={runCatchUp} />}

      {/* Thread messages — 유나양 design 반려 fix(2026-08-21, 로컬 렌더 실측): 이전
          `py-3`의 top 12px가 pin 블록 rail-bottom과 답글 rail-top 사이를 세로로 끊었다
          (「코드 연속≠픽셀 연속」). pt-0으로 상단 패딩 제거해 flush — border-b는 구분자로
          그대로 유지. */}
      <div className="flex-1 overflow-y-auto px-4 pb-3 pt-1" data-testid="thread-replies">
        {loading ? (
          <p className="text-center text-sm text-muted-foreground">{tc('loading')}</p>
        ) : messages.length === 0 ? (
          <p className="pt-3 text-center text-sm text-muted-foreground">{t('noRepliesYet')}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {messages.map((msg, idx) => {
              const prev = messages[idx - 1];
              const isGrouped = Boolean(prev && prev.created_by === msg.created_by);
              return (
                <ReadingPanelOrigin key={msg.id} messageId={msg.id}>
                  <ChatBubble
                    message={msg}
                    isMine={msg.created_by === currentTeamMemberId}
                    plainRow
                    isGrouped={isGrouped}
                    onMenuReply={focusReply}
                    onDelete={handleDeleteReply}
                    senderLabel={senderLabels.get(msg.created_by)}
                    projectId={projectId}
                    entityStatusByKey={entityStatusByKey}
                    eventDefinitionsByKey={eventDefinitionsByKey}
                    gateByKey={gateByKey}
                  />
                </ReadingPanelOrigin>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Input — story 4906: while the round support button is drawn the thread composer keeps its right 64px free, so [Send] is not under it */}
      <SupportLauncherClearance>
        <ChatInput
          // story #2032: 스레드 답글 초안은 부모 대화의 본문 초안과 같은 슬롯을 쓰면 서로
          // 덮어써 사고가 난다(AC3, "A 대화 초안이 B 대화에 나타나면 사고"와 같은 클래스) —
          // conversationId만이 아니라 parentMessage.id까지 합성해 스레드별로도 분리한다.
          threadId={`${conversationId}:thread:${parentMessage.id}`}
          onSend={handleSend}
          projectId={projectId}
          placeholder={t('threadReplyPlaceholder')}
          // story #2032 AC5류 우선순위 — 스레드 패널이 열린 상태에서 ESC는 대화 전체를 나가는
          // 것이 아니라 이 패널을 먼저 닫는다(중첩 오버레이는 안쪽부터 닫히는 것과 동형).
          onEscape={onClose}
        />
      </SupportLauncherClearance>
    </div>
  );
}
