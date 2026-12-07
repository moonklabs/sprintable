'use client';

import { handleListKeys } from '@/lib/list-keys';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnchoredPopover, isOutsidePress, usePortalMenuKeys } from '@/components/shared/anchored-popover';
import { withProjectParam } from '@/lib/with-project-param';
import { useRouter } from 'next/navigation';
import {
  Bell,
  BookOpen,
  CheckCheck,
  FolderKanban,
  Inbox,
  X,
  Zap,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { toPlainPreview } from '@/components/chat/entity-ref';
import { humanizeMachineEventSummary } from '@/components/chat/event-block-card';
import { CountBadge } from '@/components/ds/count-badge';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { useEventDefinitionNames } from '@/hooks/use-event-definition-names';
import { fetchWithAuth } from '@/lib/db/client';
import { formatViewerRelativeTime } from '@/lib/storage/format';
import { useSseNotifications, type SseEventNotification } from '@/hooks/use-sse-notifications';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import { useMediaQuery } from '@/lib/use-media-query';
import { dispatchedInnerType, getDispatchedHeadline, getEventTypeCopy, isChatMessageBellCopy } from '@/services/notification-display';
import { hasDesktopNotifyBridge, notifyViaDesktopBridge } from '@/lib/desktop-notify-bridge';
import { useToast } from '@/components/ui/toast';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { Avatar } from '@/components/ds/avatar';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { EmptyState } from '@/components/ds/empty-state';
import { Icon } from '@/components/ds/icon';
import { IconButton } from '@/components/ds/icon-button';
import { SectionHeader } from '@/components/ds/section-header';

type FilterTab = 'all' | 'story' | 'system';

const FILTER_TABS: { value: FilterTab; labelKey: 'filterAll' | 'filter_story' | 'filter_system' }[] = [
  { value: 'all', labelKey: 'filterAll' },
  { value: 'story', labelKey: 'filter_story' },
  { value: 'system', labelKey: 'filter_system' },
];

// story #4520 — dispatched 줄은 실어 온 꼴(payload.event_type)로 가른다(있는 세 탭 안에서만 · 결재 · 댓글 등
// → «시스템»). 실어 온 꼴이 없는 진짜 «작업 전달»은 그대로 «스토리».
function getNotificationTab(n: Pick<EventNotification, 'event_type' | 'payload'>): 'story' | 'system' {
  const eventType = dispatchedInnerType(n.event_type, n.payload) ?? n.event_type;
  if (
    eventType.startsWith('story') ||
    eventType.startsWith('task') ||
    eventType === 'dispatched'
  )
    return 'story';
  return 'system';
}

export interface EventNotification {
  id: string;
  event_type: string;
  source_entity_type: string | null;
  source_entity_id: string | null;
  payload: {
    summary?: string;
    sender_name?: string;
    slug?: string;
    [key: string]: unknown;
  } | null;
  read_at: string | null;
  created_at: string;
  // story #4244 — 목록(GET /api/v2/event-notifications) 항목만 싣는다: 대상(source_entity)의 프로젝트와 문서 slug(BE 배치 해소).
  // `project_id`(events 행)는 수신자 멤버 행의 프로젝트라 링크에 쓰지 않는다. SSE로 막 들어온 항목엔 없다(→ 주소 그대로).
  target_project_id?: string | null;
  target_doc_slug?: string | null;
  // story 4890 — the room's name for a chat line (the list carries it only for a named room the person can read now; a live (SSE) line has none until the list is read again)
  target_conversation_title?: string | null;
  // story 4890 — a live (SSE) chat frame has no `source` ids and no nested payload: its room id is a top-level key, carried here so the line can open the room
  conversation_id?: string | null;
  // story 4890 — the same for the «cannot read this room now» flag: a live frame carries it at the top level, a listed row inside `payload`
  content_withheld?: boolean;
}

/** story 4890 — the room id of a live (SSE) chat frame: the BE pushes the message's keys at the top level (no `source` ids, no nested `payload`). null for any other frame. */
function liveRoomId(frame: SseEventNotification): string | null {
  const id = (frame as { conversation_id?: unknown }).conversation_id;
  return typeof id === 'string' && id ? id : null;
}

/** story 4890 — who wrote a chat line, when the row carries it (the message_created / mention payload's `sender`): the bell draws that person's Avatar instead of the generic bell, and the room's name under the line */
export function chatLineSender(n: Pick<EventNotification, 'event_type' | 'payload'>): { name: string; avatarUrl: string | null; actorType: 'human' | 'agent'; runtimeType: string | null } | null {
  if (n.event_type !== 'conversation.message_created' && n.event_type !== 'conversation:mention') return null;
  const sender = n.payload?.sender as { name?: unknown; avatar_url?: unknown; type?: unknown; runtime_type?: unknown } | undefined;
  if (!sender || typeof sender.name !== 'string' || !sender.name.trim()) return null;
  return {
    name: sender.name,
    avatarUrl: typeof sender.avatar_url === 'string' && sender.avatar_url ? sender.avatar_url : null,
    actorType: sender.type === 'agent' ? 'agent' : 'human',
    runtimeType: typeof sender.runtime_type === 'string' && sender.runtime_type ? sender.runtime_type : null,
  };
}

// export — story #2956 QA changes(카디르+codex, 2026-08-23) 회귀가드(notification-bell.test.tsx)가
// 전체 컴포넌트 마운트 없이 딥링크 판정만 직접 검증.
export function getEntityHref(
  notification: Pick<EventNotification, 'source_entity_type' | 'source_entity_id' | 'payload' | 'target_project_id' | 'target_doc_slug'> & { event_type?: string; conversation_id?: string | null; content_withheld?: boolean },
): string | null {
  const { source_entity_type, source_entity_id } = notification;
  // story 4890 (UI-7 AC5 «알림에서 들어가기») — a chat line (a message · a mention) opens its ROOM. Before this it had no link: tapping it only marked it read and closed the panel (dev 11-12 emulator: the
  // address did not change). It is decided BEFORE the entity check: a live (SSE) frame carries no `source` ids — only the room id (top level). A line for a room the person cannot read now
  // (`content_withheld`: an outside-room mention, a room they left) opens nothing: the room answers 404. The room page works out its own project (story 4847), so no `?p=` is needed — one on the row is kept.
  const chatEvent = dispatchedInnerType(notification.event_type ?? '', notification.payload) ?? notification.event_type;
  if (source_entity_type === 'conversation_message' || source_entity_type === 'conversation' || chatEvent === 'conversation.message_created' || chatEvent === 'conversation:mention') {
    if (notification.payload?.content_withheld === true || notification.content_withheld === true) return null;
    const fromPayload = notification.payload?.conversation_id;
    const roomId = typeof fromPayload === 'string' && fromPayload ? fromPayload
      : notification.conversation_id ? notification.conversation_id
      : (source_entity_type === 'conversation' ? source_entity_id : null);
    return roomId ? withProjectParam(`/chats/${roomId}`, notification.target_project_id ?? null) : null;
  }
  if (!source_entity_id) return null;
  // story #4244 — 링크는 대상 자기 프로젝트(target_project_id)를 싣는다(모르면 주소 그대로 — 틀린 p를 만들지 않는다).
  const p = notification.target_project_id ?? null;
  // story #4833 — 에이전트가 한도로 멈췄다 · 다시 돈다는 알림은 열 화면이 «오늘»이다(딥링크 목록의 target=now). «오늘»의 주소는 플래그를 따르므로
  // (nav-v3-destinations) 여기서 적지 않고, 로그인한 사람을 «오늘»로 보내는 루트 `/`로 간다(이 종이 푸시 딥링크 기본값으로 이미 쓰는 그 주소).
  // 다른 에이전트 알림(입장 등)은 그대로.
  const inner = dispatchedInnerType(notification.event_type ?? '', notification.payload) ?? notification.event_type;
  if (inner === 'agent.limit_paused' || inner === 'agent.limit_lifted' || inner === 'agent.restart_stopped') return '/'; // story 4863: the restart-stopped notice lands on «오늘» too
  switch (source_entity_type) {
    case 'story':
      return withProjectParam(`/flow?story=${source_entity_id}`, p);
    case 'task':
      return withProjectParam(`/flow?task_id=${source_entity_id}`, p);
    case 'epic':
      // ⚠️QA changes(PR#3381, 카디르+codex, 2026-08-23) — 이 딥링크는 story #2956이 지운
      // RENAMED_RESOURCES(epics→goals) 301에 얹혀 살고 있었다: `/epics/{id}`가 bare 승격
      // (MIGRATED_RESOURCES) 後 `/{ws}/{proj}/epics/{id}`가 됐다가 그 rename이 다시
      // `/{ws}/{proj}/goals/{id}`로 옮겨줬다 — 신 `[ws]/[proj]/epics/`엔 목록(`page.tsx`)만
      // 있고 `[id]` 서브라우트가 없어(#3377 스코프에 상세 페이지 없음), rename 제거로
      // 404가 됐다. Goal=Epic이라 `goals/[id]`가 이미 에픽 상세 정본 — 직접 가리킨다.
      return withProjectParam(`/goals/${source_entity_id}`, p);
    case 'sprint':
      // sprints-client.tsx에서 id 파라미터 처리 추가됨
      return withProjectParam(`/sprints?id=${source_entity_id}`, p);
    case 'doc': {
      // docs-shell-client.tsx는 slug 파라미터 사용. story #4244 — BE가 해소한 slug 우선, 없으면 payload slug(옛 경로).
      const slug = notification.target_doc_slug ?? (notification.payload?.slug as string | undefined);
      return withProjectParam(slug ? `/docs/${slug}` : `/docs`, p);
    }
    // story #4244 — 게이트 알림(approval_delivery의 source_entity_type='gate')도 게이트 상세로 · 게이트 대상의 프로젝트.
    case 'gate':
      return withProjectParam(`/gates/${source_entity_id}`, p);
    default:
      return null;
  }
}

function getEventIcon(n: Pick<EventNotification, 'event_type' | 'payload'>) {
  // story #4520 — dispatched 줄은 실어 온 꼴로(결재 요청 = 결재함 진입점과 같은 Inbox 아이콘 · ⚡는 진짜 작업 전달만).
  const eventType = dispatchedInnerType(n.event_type, n.payload) ?? n.event_type;
  if (eventType.startsWith('gate')) return <Inbox className="size-ds-icon-sm" />;
  if (eventType.startsWith('story') || eventType.startsWith('status')) return <FolderKanban className="size-ds-icon-sm" />;
  if (eventType === 'dispatched') return <Zap className="size-ds-icon-sm" />;
  if (eventType.startsWith('doc')) return <BookOpen className="size-ds-icon-sm" />;
  return <Bell className="size-ds-icon-sm" />;
}

// story #2192 — 30건에서 조용히 잘리던 결함의 회귀가드. NOTIFICATIONS_PAGE_SIZE만큼 요청해
// 정확히 그 개수가 돌아오면(BE는 limit을 초과해 주지 않는다 — over-fetch 없음) 다음 페이지가
// 있을 수 있다고 본다(프록시가 계산한 meta.hasMore를 그대로 신뢰). offset을 넘기면 그 뒤
// 페이지를 이어서 받는다.
const NOTIFICATIONS_PAGE_SIZE = 30;

interface NotificationsPage {
  items: EventNotification[];
  hasMore: boolean;
}

function notificationsUrl(projectId: string | undefined, offset: number): string {
  const params = new URLSearchParams({ limit: String(NOTIFICATIONS_PAGE_SIZE), offset: String(offset) });
  if (projectId) params.set('project_id', projectId);
  return `/api/event-notifications?${params.toString()}`;
}

async function fetchNotifications(projectId?: string, offset = 0): Promise<NotificationsPage> {
  // story #2160 — 401을 조용히 삼키던 폴링을 fetchWithAuth로 전환(세션만료 인지+재로그인 유도).
  const res = await fetchWithAuth(notificationsUrl(projectId, offset));
  if (!res.ok) return { items: [], hasMore: false };
  return parseNotificationsPage((await res.json()) as unknown);
}

// story #4295(까디르) — 목록을 서버 값으로 맞출 때 쓰는 조회: 실패(망 오류 · 깨진 JSON · !ok)는 null(던지지 않음 · 빈 목록으로 덮지 않게).
async function fetchNotificationsOrNull(projectId: string | undefined, offset: number): Promise<NotificationsPage | null> {
  try {
    const res = await fetchWithAuth(notificationsUrl(projectId, offset));
    if (!res.ok) return null;
    return parseNotificationsPage((await res.json()) as unknown);
  } catch {
    return null;
  }
}

function parseNotificationsPage(json: unknown): NotificationsPage {
  if (Array.isArray(json)) return { items: json as EventNotification[], hasMore: false }; // 옛 raw-array 응답 하위호환
  if (json && typeof json === 'object') {
    const obj = json as Record<string, unknown>;
    const items = Array.isArray(obj['data'])
      ? obj['data'] as EventNotification[]
      : (obj['items'] && Array.isArray(obj['items']) ? obj['items'] as EventNotification[] : []);
    const meta = obj['meta'] as { hasMore?: boolean } | null | undefined;
    return { items, hasMore: meta?.hasMore ?? false };
  }
  return { items: [], hasMore: false };
}

// story #2201 — PR #2554(BE) 계약. `returned`는 캡이 아니라 실제 전송 건수(디디군이 테스트로
// 못박음) — 이 훅은 판정에 안 쓴다(complete/reason만으로 충분). no_cursor는 "최초 연결"이라
// 강등이 아니다 — 제외한다(오르테가군 확定).
interface SseSyncStatus {
  complete: boolean;
  reason: 'no_cursor' | 'cursor_not_found' | 'cursor_stale' | null;
  returned: number;
}

function isSyncDegraded(data: SseSyncStatus): boolean {
  return !data.complete && data.reason !== null && data.reason !== 'no_cursor';
}

// story #2686(축D) — 채팅 mark-read가 그 대화의 event-notification read_at을 서버에서
// 동기하도록 BE가 확장됐다(디디 계약). 벨은 기존 30초 폴링+visibility로도 결국 반영되지만
// (안전망, 아래 useEffect 그대로 유지), conversation.read SSE(conversations.py
// mark_conversation_read가 이미 본인 커넥션에 쏘는 기존 payload — 새 필드 불요)를 받는 즉시
// unread-count를 재fetch하면 "채팅 읽자마자 벨이 준다"가 30초 대기 없이 성립한다.
const BELL_EXTRA_EVENT_NAMES = ['sync_status', 'conversation.read'];

// story #4295(까디르) — 실패(망 오류 · 깨진 JSON · !ok)는 던지지 않고 null. 부르는 쪽은 값이 있을 때만 배지에 반영한다
// (예전엔 !ok면 0이라 실패가 «안 읽음 0»으로 보였고, 망 오류는 `.then(setUnreadCount)` 호출처에서 처리 안 된 거부로 샜다).
async function fetchUnreadCount(projectId?: string): Promise<number | null> {
  const params = projectId ? `?project_id=${projectId}` : '';
  let json: unknown;
  try {
    // story #2160 — 30초 폴링이 401을 조용히 삼키던 자리(fetchWithAuth로 전환).
    const res = await fetchWithAuth(`/api/event-notifications/unread-count${params}`);
    if (!res.ok) return null;
    json = (await res.json()) as unknown;
  } catch {
    return null;
  }
  if (json && typeof json === 'object') {
    const obj = json as Record<string, unknown>;
    if (typeof obj['count'] === 'number') return obj['count'];
    if (typeof obj['unread_count'] === 'number') return obj['unread_count'];
    if (obj['data'] && typeof obj['data'] === 'object') {
      const data = obj['data'] as Record<string, unknown>;
      if (typeof data['count'] === 'number') return data['count'];
    }
  }
  return 0;
}

interface NotificationPanelProps {
  notifications: EventNotification[] | null;
  onMarkAllRead: () => void;
  onNavigate: (notification: EventNotification) => void;
  onClose: () => void;
  // story #2192 AC3/AC4 — hasMore가 false면 버튼 자체를 안 그린다(음성대조).
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  // story #2201 — SSE backfill이 커서 무효/캡으로 강등됐을 때만 true(no_cursor는 제외).
  syncDegraded: boolean;
}

function NotificationPanel({
  notifications,
  onMarkAllRead,
  onNavigate,
  onClose,
  hasMore,
  loadingMore,
  onLoadMore,
  syncDegraded,
}: NotificationPanelProps) {
  const t = useTranslations('inbox');
  const tEventCard = useTranslations('eventCard');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const { orgId: panelOrgId } = useDashboardContext();
  const eventDefinitionName = useEventDefinitionNames(panelOrgId); // story 4925 — an event with no sentence of its own is named by its definition here too (the room list and the inbox already do)
  const displayTimezone = useViewerTimeZone(); // story #4443 PR2b — the viewer's zone (null until known)
  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [showUnreadOnly, setShowUnreadOnly] = useState(false);

  const loading = notifications === null;
  // story 4890 — the dispatched copy of a chat message is not a line (its message_created row is): neither drawn nor counted as «something to mark read»
  const hasUnread = notifications?.some((n) => !n.read_at && !isChatMessageBellCopy(n.event_type, n.payload)) ?? false;

  const filtered = notifications?.filter((n) => {
    if (isChatMessageBellCopy(n.event_type, n.payload)) return false;
    if (showUnreadOnly && n.read_at) return false;
    if (filterTab !== 'all') return getNotificationTab(n) === filterTab;
    return true;
  }) ?? [];

  const emptyMessage =
    filterTab === 'story' ? t('emptyStory') :
    filterTab === 'system' ? t('emptySystem') :
    t('emptyAll');

  // story 4890 (UI-7 · 알림 화면 통째): the panel on the B skeleton — one header line (title · [전체 읽음] · ✕ 44), ONE chip row (전체 · 스토리 · 시스템 + 안읽음만), rows of TWO lines (headline / «방 · 보낸이 · 시각») with an unread dot,
  // and on the «all» view the list is cut in two groups, «안 읽음» first (with its count) and «이전» after — before: a tab strip + a pill + rows of three or four lines (title · room · sender · time).
  // story #4557: a flex item that may shrink (min-h-0 · flex-1) — in the lg+ popover (a flex column capped at 480px) `h-full` resolved to the content and never shrank, so the list below got no bounded height and did not scroll
  const grouped = filterTab === 'all' && !showUnreadOnly;
  const unreadRows = grouped ? filtered.filter((n) => !n.read_at) : [];
  const earlierRows = grouped ? filtered.filter((n) => !!n.read_at) : [];
  const renderRow = (n: EventNotification) => {
    const lineSender = chatLineSender(n);
    const room = n.target_conversation_title;
    const sender = n.payload?.sender_name;
    return (
      <li key={n.id} data-row-key={n.id}>
        <Button
          type="button"
          variant="quiet"
          onClick={() => onNavigate(n)}
          className={cn('h-auto min-h-14 w-full justify-start gap-3 rounded-none border-0 border-b border-ds-line px-4 py-3 text-left font-normal', !n.read_at && 'bg-ds-action-soft')}
        >
          {lineSender ? (
            <span className="shrink-0" data-testid="notification-line-avatar">
              <Avatar decorative name={lineSender.name} avatarUrl={lineSender.avatarUrl} actorType={lineSender.actorType} runtimeType={lineSender.runtimeType} size={32} />
            </span>
          ) : (
            <span className={cn('shrink-0 rounded-full p-1.5', n.read_at ? 'bg-ds-surface-high text-ds-ink-3' : 'bg-ds-action-soft text-ds-action-text')}>
              {getEventIcon(n)}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span data-testid="notification-line-headline" className={cn('block truncate text-ds-body text-ds-ink', !n.read_at && 'font-semibold')}>{headline(t, n, tEventCard, eventDefinitionName)}</span>
            <span className="block truncate text-ds-small text-ds-ink-3">
              {room ? <span data-testid="notification-line-room">{room}</span> : null}
              {room && sender ? ' · ' : null}
              {sender ? <span>{sender}</span> : null}
              {room || sender ? ' · ' : null}
              <span>{formatViewerRelativeTime(n.created_at, locale, displayTimezone)}</span>
            </span>
          </span>
          {!n.read_at ? <span className="size-2 shrink-0 rounded-full bg-ds-action" aria-hidden /> : null}
        </Button>
      </li>
    );
  };
  const chip = (active: boolean) => cn('h-8 shrink-0 px-3 text-ds-small', active && 'border-ds-action bg-ds-action-soft text-ds-action-text');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 헤더 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ds-line px-4 py-2">
        <h2 className="text-ds-card-title font-semibold text-ds-ink">{t('panelTitle')}</h2>
        <div className="flex items-center gap-1">
          {hasUnread && (
            <Button variant="quiet" onClick={onMarkAllRead} iconStart={<Icon name="done_all" size="md" />} className="text-ds-small">
              {t('markAllRead')}
            </Button>
          )}
          <IconButton icon="close" label={tCommon('close')} size="lg" variant="quiet" onClick={onClose} />
        </div>
      </div>

      {/* story #2201 — SSE backfill이 강등된 연결에서만 뜨는 옅은 한 줄. no_cursor(최초 연결)는 제외 — "일부 유실"이 아니라 "아직 아무것도 안 받은 정상 상태"이기 때문. */}
      {syncDegraded && <Banner tone="note" className="rounded-none border-x-0 border-t-0">{t('syncDegradedBanner')}</Banner>}

      {/* 칩 한 줄: 보는 종류 + 안읽음만 */}
      <div className="focus-inset flex shrink-0 items-center gap-2 overflow-x-auto border-b border-ds-line px-4 py-2">
        {FILTER_TABS.map((tab) => (
          <Button key={tab.value} type="button" variant="secondary" onClick={() => setFilterTab(tab.value)} aria-pressed={filterTab === tab.value} className={chip(filterTab === tab.value)}>
            {t(tab.labelKey)}
          </Button>
        ))}
        <Button type="button" variant="secondary" onClick={() => setShowUnreadOnly((v) => !v)} aria-pressed={showUnreadOnly} className={cn('ml-auto', chip(showUnreadOnly))}>
          {t('unreadOnly')}
        </Button>
      </div>

      {/* story 4954 (the desktop app) — ↑ ↓ (j k) walk the rows, focus only: the same list keys the home · goals · runs lists use (`handleListKeys`); Enter / Space open a row as a button does */}
      {/* 목록 */}
      <div className="focus-inset min-h-0 flex-1 overflow-y-auto" onKeyDown={(e) => { if ((e.target as HTMLElement).closest('[data-row-key]')) handleListKeys(e, () => undefined); }}>
        {loading ? (
          <div className="py-12 text-center text-ds-body text-ds-ink-3">{tCommon('loading')}</div>
        ) : filtered.length === 0 ? (
          <EmptyState icon="notifications" title={emptyMessage} />
        ) : (
          <>
            {grouped ? (
              <>
                {unreadRows.length > 0 ? (
                  <section data-testid="notification-group-unread">
                    <SectionHeader title={t('groupUnread')} level={3} count={<CountBadge count={unreadRows.length} />} className="px-4" />
                    <ul>{unreadRows.map(renderRow)}</ul>
                  </section>
                ) : null}
                {earlierRows.length > 0 ? (
                  <section data-testid="notification-group-earlier">
                    {unreadRows.length > 0 ? <SectionHeader title={t('groupEarlier')} level={3} className="px-4" /> : null}
                    <ul>{earlierRows.map(renderRow)}</ul>
                  </section>
                ) : null}
              </>
            ) : (
              <ul>{filtered.map(renderRow)}</ul>
            )}
            {/* story #2192 AC3/AC4 — hasMore일 때만 렌더(음성대조: 30건 이하 계정은 버튼 자체가 없음). */}
            {hasMore && (
              <div className="flex justify-center py-3">
                <Button variant="secondary" onClick={onLoadMore} disabled={loadingMore}>
                  {loadingMore ? tCommon('loading') : t('loadMore')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}


// story #4182 — summary는 서버가 만든 미리보기지만 이미 저장된 옛 행엔 내부 HTML 주석이 남아 있다.
// 렌더에서도 평문화하고, 비면(주석뿐이던 경우) 이벤트 타입 문구로 폴백한다.
// 벨 줄 머리글: summary → (dispatched면) 실어 온 꼴의 문구 → 이벤트 종류 폴백(story #4520).
function headline(t: (key: string) => string, n: Pick<EventNotification, 'event_type' | 'payload'>, tEventCard: (key: string) => string, eventDefinitionName?: (eventKey: string) => string | undefined): string {
  // story 4921 — a row stored BEFORE the server wrote a human summary for event messages still carries «{sender}: [이벤트] preset.x …» (the machine text an agent reads): shown as «{sender}: 이벤트[ · the person's words]»
  const summary = humanizeMachineEventSummary(n.payload?.summary, n.payload?.['event'], tEventCard, eventDefinitionName, n.event_type === 'conversation.message_created' || n.event_type === 'conversation:mention');
  return plainSummary(summary, getDispatchedHeadline(t, n.event_type, n.payload) ?? getEventTypeCopy(t, n.event_type));
}

function plainSummary(summary: string | null | undefined, fallback: string): string {
  return (summary ? toPlainPreview(summary) : '') || fallback;
}
export function NotificationBell() {
  const router = useRouter();
  const t = useTranslations('inbox');
  const tEventCard = useTranslations('eventCard');
  const { projectId, orgId } = useDashboardContext();
  const eventDefinitionName = useEventDefinitionNames(orgId);
  const eventNameRef = useRef(eventDefinitionName); // the live handler below is not re-made when the names arrive
  eventNameRef.current = eventDefinitionName;
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  // null = 로딩 중, array = 로드 완료
  const [notifications, setNotifications] = useState<EventNotification[] | null>(null);
  // story #2192 — "더 보기" 상태. offsetRef는 API로 실제 가져온 건수만 누적한다(SSE로 앞에
  // 끼워 넣은 실시간 알림은 offset 계산에서 제외 — notifications.length를 그대로 쓰면 SSE
  // prepend가 "더 보기" 다음 페이지 경계를 밀려나게 만들어 중복/누락이 생긴다).
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // story #2201 — SSE backfill이 강등된 채로 도착했을 때만 true. 재연결로 sync_status가
  // 다시 오면(complete:true거나 no_cursor) 자동으로 걷힌다 — 별도 dismiss 없음(스펙 그대로).
  const [syncDegraded, setSyncDegraded] = useState(false);
  const offsetRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);
  // story #4349(전수 15번) — 넓은 화면 드롭다운은 셸 스크롤 면(`overflow-y-auto`) 안의 absolute였다(창보다 길면 잘림) → body로 포털.
  // 포털이라 DOM 순서상 벨 뒤가 아니다 → 벨에서 Tab이면 패널 첫 조작으로 · 끝을 넘거나 Esc면 닫고 벨로(패널형 · 공용 훅).
  const desktopPanelRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // story #2061 — 모바일 풀스크린 오버레이(< lg)만 손수구현 모달이라 포커스 트랩 배선.
  // 데스크톱 드롭다운(lg+)은 풀스크린이 아니라 대상 밖(범위 밖 판정, AC1 ⓑ). 데스크톱에서는
  // open이어도 모바일 오버레이가 CSS로만 숨겨질 뿐 DOM엔 남아있어(lg:hidden), 뷰포트 체크
  // 없이 트랩을 걸면 desktop 드롭다운의 Tab/Esc까지 삼킨다 — GNB와 동일 lg(1024px) 기준.
  const isDesktopViewport = useMediaQuery('(min-width: 1024px)');
  const mobileOverlayRef = useFocusTrap(open && !isDesktopViewport, useCallback(() => setOpen(false), []));

  // SSE 실시간 알림 수신
  const handleSseNotification = useCallback((incoming: SseEventNotification) => {
    // story 4890 — the dispatched copy of a chat message arrives next to its message_created row: it adds no line, no +1, no second desktop / browser notification
    if (isChatMessageBellCopy(incoming.event_type, incoming.payload)) return;
    // unread count 즉시 증가
    setUnreadCount((c) => c + 1);
    // 패널 열린 상태면 목록 맨 앞에 추가
    setNotifications((prev) => {
      if (prev === null) return prev;
      const notification: EventNotification = {
        id: incoming.id ?? crypto.randomUUID(),
        event_type: incoming.event_type,
        source_entity_type: incoming.source_entity_type,
        source_entity_id: incoming.source_entity_id,
        payload: incoming.payload,
        conversation_id: liveRoomId(incoming),
        content_withheld: (incoming as { content_withheld?: unknown }).content_withheld === true,
        read_at: null,
        created_at: incoming.created_at,
      };
      return [notification, ...prev];
    });
    // story #3074 — 데스크톱 셸(bridge-init.js가 top-frame+정확 origin에서만 window.__sprintableBridge를
    // 노출)이 있으면 그 경로«만» 쓴다 — 중복/포커스 억제는 네이티브 단독 판정이라 document.hidden
    // 조건 없이 항상 부른다. 브리지가 없을 때(일반 브라우저)만 기존 웹 Notification 경로(회귀 0).
    const summary = headline(t, incoming, tEventCard, (key) => eventNameRef.current(key));
    if (hasDesktopNotifyBridge()) {
      const body = incoming.payload?.sender_name ? `${incoming.payload.sender_name} · ${summary}` : summary;
      void notifyViaDesktopBridge({
        event_type: incoming.event_type,
        body,
        deeplink_path: getEntityHref(incoming) ?? '/',
      });
      return;
    }

    // 탭 비활성 상태에서 브라우저 알림 표시
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      void new Notification(summary, {
        body: incoming.payload?.sender_name ?? undefined,
        icon: '/favicon.ico',
      });
    }
  }, [t, tEventCard]);

  // story #2201 — sync_status는 SseEventNotification 계약과 무관한 별도 이벤트라
  // extraEventNames/onExtraEvent로 구독한다(핸들러 파이프라인을 안 건드림). story #2686(축D) —
  // conversation.read도 같은 축(별도 계약, 같은 커넥션)으로 추가 — 채팅을 읽으면 BE가 그
  // 대화의 event-notification read_at도 동기하므로, 이 신호를 받는 즉시 unread-count를
  // 서버 truth로 재fetch한다(payload 자체는 안 읽는다 — 벨 카운트를 그 payload에서 역산하지
  // 않고 항상 재조회, 30초 폴링·mark_read PATCH 후 재조회와 동일 관례).
  const handleExtraEvent = useCallback((eventName: string, data: unknown) => {
    if (eventName === 'sync_status') {
      const parsed = data as Partial<SseSyncStatus>;
      if (typeof parsed.complete !== 'boolean') return;
      setSyncDegraded(isSyncDegraded(parsed as SseSyncStatus));
      return;
    }
    if (eventName === 'conversation.read') {
      void fetchUnreadCount(projectId ?? undefined).then((count) => { if (count !== null) setUnreadCount(count); });
    }
  }, [projectId]);

  useSseNotifications({
    onNotification: handleSseNotification,
    extraEventNames: BELL_EXTRA_EVENT_NAMES,
    onExtraEvent: handleExtraEvent,
  });

  // unread count 폴링 (30초 — SSE 실패 보완)
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      const count = await fetchUnreadCount(projectId ?? undefined);
      if (!cancelled && count !== null) setUnreadCount(count);
    };
    void poll();
    intervalRef.current = setInterval(() => { if (document.hidden) return; void poll(); }, 30_000); // story 5157 J3: a window nobody can see is not asked (coming back asks once: `onVisibility` below)
    const onVisibility = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      if (intervalRef.current) clearInterval(intervalRef.current);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [projectId]);

  // 패널 열릴 때 알림 목록 로드 + 브라우저 Notification 권한 요청
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchNotifications(projectId ?? undefined, 0).then(({ items, hasMore: more }) => {
      if (cancelled) return;
      setNotifications(items);
      setHasMore(more);
      offsetRef.current = items.length;
    });
    // 브라우저 Notification 권한 — 최초 패널 오픈 시 요청
    if ('Notification' in window && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
    return () => { cancelled = true; };
  }, [open, projectId]);

  // story #2192 AC3 — "더 보기": offsetRef(SSE prepend와 무관하게 API로 실제 가져온 건수)부터
  // 이어서 받아 뒤에 붙인다. 이 콜백은 notifications를 deps에 안 갖는다(의도) — offsetRef로
  // 추적하므로 불필요하다.
  // ⚠️여기서 offsetRef.current를 notifications.length(또는 notifications?.length)로 바꾸면
  // 두 가지가 동시에 깨진다: ① SSE prepend가 offset을 오염시키는 원래 버그가 되돌아오고,
  // ② 이 콜백이 useCallback으로 메모이즈돼 notifications가 deps에 없어 stale closure로
  // 조용히 옛 값을 읽는다(뮤테이션 셀프체크 중 실측 — 그 상태로는 회귀테스트도 우연히
  // 통과해버려서 "테스트가 초록"과 "테스트가 이 결함을 잡는다"가 갈리는 걸 직접 봤다).
  const handleLoadMore = useCallback(async () => {
    if (!hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      const { items, hasMore: more } = await fetchNotifications(projectId ?? undefined, offsetRef.current);
      setNotifications((prev) => (prev ? [...prev, ...items] : items));
      setHasMore(more);
      offsetRef.current += items.length;
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loadingMore, projectId]);

  // 외부 클릭으로 패널 닫기 (데스크톱)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (isOutsidePress(containerRef.current, e.target)) setOpen(false); // 포털된 데스크톱 패널은 공용 규칙이 «안»으로 셈
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const handleMarkRead = useCallback(async (id: string) => {
    const readAt = new Date().toISOString();
    // 낙관적 업데이트
    setNotifications((prev) =>
      prev ? prev.map((n) => (n.id === id ? { ...n, read_at: readAt } : n)) : prev,
    );
    setUnreadCount((c) => Math.max(0, c - 1));
    // story #4295 — 망 오류(fetch가 던짐)도 서버 실패와 같게 롤백 · 알림(예전엔 낙관적 «읽음»이 남고 처리 안 된 거부).
    const ok = await fetch(`/api/event-notifications/${id}/read`, { method: 'PATCH' }).then((res) => res.ok, () => false);
    // 서버 실패 시 롤백
    if (!ok) {
      // story #3637(유나 silent-failure-sweep-3632) — 안읽음으로 조용히 되돌아가던 자리.
      addToast({ title: t('markReadFailed'), type: 'error' });
      setNotifications((prev) =>
        prev ? prev.map((n) => (n.id === id ? { ...n, read_at: null } : n)) : prev,
      );
      setUnreadCount((c) => c + 1);
    }
  }, [addToast, t]);

  const handleMarkAllRead = useCallback(async () => {
    const readAt = new Date().toISOString();
    const countBefore = unreadCount;
    // 낙관적 업데이트 — 이번 시도가 «읽음»으로 바꾼 행 id를 적어 둔다(되돌림 · 다시 읽음이 이 행들만 만지게 · 복구 도중 SSE로 온
    // 새 알림은 이 집합에 없어 서버 그대로 안 읽음으로 남는다). updater가 두 번 불려도(StrictMode) 같은 id라 집합은 같다.
    const changedIds = new Set<string>();
    setNotifications((prev) => prev ? prev.map((n) => {
      if (n.read_at) return n;
      changedIds.add(n.id);
      return { ...n, read_at: readAt };
    }) : prev);
    setUnreadCount(0);
    const readAllParams = projectId ? `?project_id=${projectId}` : '';
    // story #4295(까디르 · 유나) — 서버가 답한 실패(!ok)와 답을 못 받은 망 오류는 다르다: 망 오류는 서버가 커밋했을 수도 있다.
    const outcome: 'ok' | 'serverError' | 'networkError' = await fetch(`/api/event-notifications/read-all${readAllParams}`, { method: 'PATCH' })
      .then((res) => (res.ok ? 'ok' : 'serverError'), () => 'networkError');
    if (outcome === 'ok') return;
    // 열린 목록 · 개수를 바꾸기 전으로(개별 읽음 롤백과 같은 문법) — 이번에 «읽음»으로 바꾼 행(changedIds)만 되돌린다(원래 읽음이던
    // 항목은 제 시각 그대로). 아래 재조회가 실패해도 이 상태가 안전판이다.
    setNotifications((prev) => prev ? prev.map((n) => (changedIds.has(n.id) ? { ...n, read_at: null } : n)) : prev);
    setUnreadCount(countBefore);
    // 개수 · 목록 첫 쪽을 패널 열 때와 같은 길로 다시 받아 서버 값으로 맞춘다(둘 다 던지지 않음 · 실패면 null).
    const [count, page] = await Promise.all([
      fetchUnreadCount(projectId ?? undefined),
      fetchNotificationsOrNull(projectId ?? undefined, 0),
    ]);
    if (count !== null) setUnreadCount(count);
    if (page) {
      setNotifications(page.items);
      setHasMore(page.hasMore);
      offsetRef.current = page.items.length;
    }
    // 토스트는 재조회 결과로 고른다(목록과 토스트가 다른 말을 하지 않게).
    if (outcome === 'serverError') {
      // story #3637(유나 silent-failure-sweep-3632) — 배지가 조용히 다시 차오르던 자리.
      addToast({ title: t('markAllReadFailed'), type: 'error' });
      return;
    }
    if (count === null && !page) {
      // 둘 다 못 받음 — 확정 실패가 아니라 확인이 필요한 상태(유나 판정) · 목록은 되돌린 그대로.
      addToast({ title: t('markAllReadUnconfirmed'), type: 'warning' });
      return;
    }
    if (count === 0 && !page) {
      // 개수만 받음 — «안 읽음 0»은 서버가 말한 값이다(PO · 까디르 판정). 목록 재조회가 실패해 되돌린 행이 «안 읽음»으로 남으면
      // 배지 0과 어긋나므로 이번에 되돌린 행(changedIds)만 서버 값대로 읽음으로 둔다 — 복구 도중 SSE로 온 새 알림은 그 집합에 없어
      // 안 읽음 그대로(PO 정정 · 까디르 P2: 예전엔 안 읽은 행 전부를 읽음으로 숨겼다). 사용자 입장에선 성공 — 토스트 없음.
      setNotifications((prev) => prev ? prev.map((n) => (changedIds.has(n.id) && !n.read_at ? { ...n, read_at: readAt } : n)) : prev);
      return;
    }
    if (count === null && page && !page.items.some((n) => !n.read_at)) {
      // 목록만 받았고 그 쪽은 전부 읽음인데 배지는 서버 값을 못 받았다 — 성공처럼 조용히 두지 않고 «확인 필요».
      addToast({ title: t('markAllReadUnconfirmed'), type: 'warning' });
      return;
    }
    const stillUnread = (count ?? 0) > 0 || (page?.items.some((n) => !n.read_at) ?? false);
    // 서버가 전부 읽음으로 처리했다면 사용자 입장에선 성공 — 실패 문장을 띄우지 않는다.
    if (stillUnread) addToast({ title: t('markAllReadFailed'), type: 'error' });
  }, [projectId, addToast, t, unreadCount]);

  const handleNavigate = useCallback(
    (notification: EventNotification) => {
      if (!notification.read_at) void handleMarkRead(notification.id);
      const href = getEntityHref(notification);
      setOpen(false);
      if (href) router.push(href);
    },
    [handleMarkRead, router],
  );

  const closePanel = useCallback(() => setOpen(false), []);
  const panelKeys = usePortalMenuKeys({ open, onClose: closePanel, popoverRef: desktopPanelRef, triggerRef: bellRef, kind: 'panel' });

  return (
    <div ref={containerRef} className="relative">
      {/* 벨 버튼 */}
      <button
        ref={bellRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={panelKeys.onTriggerKeyDown}
        aria-expanded={open}
        // 패널형 ARIA(#4349 공용 훅) — 열렸을 때 보이는 면을 가리킨다(lg 이상 포털 패널 · 그 밑 풀스크린 오버레이).
        aria-controls={open ? (isDesktopViewport ? panelKeys.id : `${panelKeys.id}-overlay`) : undefined}
        // story #3518(유나 사전 스티어 G, 2026-09-05) — 이름엔 원수(unreadCount)를
        // 쓴다. 배지 표시(badgeLabel)는 '99+' 문자열이라 그대로 넣으면 "알림 99+개"
        // 처럼 문법이 어긋난다 — 100 이상은 전용 문장(bellAriaLabelCountCapped)으로
        // "그 이상"이라는 사실을 말로 낸다(표시 '99+'와 같은 뜻, 다른 표현).
        aria-label={
          unreadCount > 0
            ? (unreadCount > 99 ? t('bellAriaLabelCountCapped') : t('bellAriaLabelCount', { count: unreadCount }))
            : t('panelTitle')
        }
        className="relative flex size-8 items-center justify-center rounded-md text-foreground/70 transition hover:bg-accent hover:text-foreground touch:size-11"
      >
        <Bell className="size-ds-icon-md" />
        {/* story #3431(공용, PO 確定 2026-09-05) — 공용 배지로 통합(4890부터 ds CountBadge · team-presence-
            toggle.tsx와 동일 정의). 색 계산 근거(story 3466이 이미 확保)와 크기(9→10px,
            AC4)는 ds/count-badge.tsx 참고 — 정의를 두 곳에 중복하지 않는다. */}
        {unreadCount > 0 && (
          <CountBadge count={unreadCount} aria-hidden className="absolute right-0 top-0" />
        )}
      </button>

      {/* 데스크톱 드롭다운 (lg+) */}
      {open && (
        // story #3007(로드맵 P2·PR-E, L1) — 드롭다운 패널은 floating이라 --elev-overlay.
        <AnchoredPopover anchorRef={containerRef} popoverRef={desktopPanelRef} align="end" gap={4} onKeyDown={panelKeys.onPopoverKeyDown} {...panelKeys.popoverProps} data-dropdown-panel="notification-bell" className="z-50 hidden w-80 overflow-hidden rounded-lg border bg-background shadow-[var(--elev-overlay)] lg:flex lg:flex-col" style={{ maxHeight: '480px' }}>
          <NotificationPanel
            notifications={notifications}
            onMarkAllRead={handleMarkAllRead}
            onNavigate={handleNavigate}
            onClose={() => setOpen(false)}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={() => void handleLoadMore()}
            syncDegraded={syncDegraded}
          />
        </AnchoredPopover>
      )}

      {/* 모바일 풀스크린 오버레이 (< lg) */}
      {/* story 4890 (UI-7 · P14): the full-screen overlay is drawn in <body>, not inside the top bar — the top bar is a CSS container (`@container` = layout containment), so a `fixed inset-0` child was sized to the 48 px bar and the
          page showed through everything below it (dev emulator 11-11: overlay rect 412×47 on a 766 px screen). `data-anchored-popover` = «inside» for the outside-press rule (anchored-popover.tsx). */}
      {open && typeof document !== 'undefined' && createPortal(
        <div
          data-anchored-popover
          ref={mobileOverlayRef}
          id={`${panelKeys.id}-overlay`}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={t('panelTitle')}
          className="fixed inset-0 z-50 flex flex-col bg-ds-background outline-none lg:hidden"
        >
          <NotificationPanel
            notifications={notifications}
            onMarkAllRead={handleMarkAllRead}
            onNavigate={handleNavigate}
            onClose={() => setOpen(false)}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={() => void handleLoadMore()}
            syncDegraded={syncDegraded}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}
