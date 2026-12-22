'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSseMultiplexerContext } from '@/components/realtime-provider';
import { useRouter, useSearchParams } from 'next/navigation';
import { MessageSquare, Users } from 'lucide-react';
import { readRooms, withMoreRooms } from './read-rooms';
import { createListRefreshGate } from './list-refresh-gate';
import { useLocale, useTranslations } from 'next-intl';
import { EmptyState } from '@/components/ui/empty-state';
import { formatViewerRelativeTime } from '@/lib/storage/format';
import { IconButton } from '@/components/ds/icon-button';
import { Button as DsButton } from '@/components/ds/button';
import { ErrorState } from '@/components/ds/error-state';
import { ChatListSkeleton } from '@/components/chat/chat-list-skeleton';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select } from '@/components/ui/select';
import { NewConversationModal } from './new-conversation-modal';
import { AgentsEntry } from './agents-entry';
import { NewChannelDialogHost } from './new-channel-dialog';
import { SectionHeader } from '@/components/ds/section-header';
import { splitRooms } from './room-groups';
import { ChatListEmptyState } from './no-peers-next-steps';
import { ConnectionLostBanner } from './connection-lost-banner';
import { isOwnMessage, useChatSse, type SseConversationReadPayload } from '@/hooks/use-chat-sse';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { queuePendingToast } from './cross-project-toast-provider';
import { Avatar } from '@/components/ds/avatar';
import { Icon } from '@/components/ds/icon';
import { Button } from '@/components/ui/button';
import { CountBadge } from '@/components/ui/count-badge';
import { AgentIdentity } from '@/components/ui/agent-identity';
import { NowStrip } from './now-strip';
import { PulseCard } from './pulse-card';
import { useChatRailOptional } from '@/app/(authenticated)/chats/chat-rail-context';
import { isNoProjectAtAll, projectsUnknownBecauseFailed } from '@/app/(authenticated)/chats/no-project';

import { fetchWithAuth } from '@/lib/db/client';
import { useChatOnlyScreen } from '@/lib/chat-only-screen';
import { handleListKeys } from '@/lib/list-keys';
import { useToast } from '@/components/ui/toast';
import { RoomRowContextMenu } from './room-row-context-menu';
import { ROOM_MUTED_EVENT } from './room-muted-event';
import { DeliveryContractModal } from './delivery-contract-modal';
import { participantDisplayLabel } from '@/lib/member-display';
import { composeEventPreviewLine, composeEventPreviewFallback } from './event-block-card';
import { toListPreview } from './list-preview';
import { useOrgDomainLabels, type OrgDomainLabels } from '@/hooks/use-org-domain-labels';
import { useEventDefinitionNames } from '@/hooks/use-event-definition-names';
import { useFlatHref } from '@/hooks/use-flat-href';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { DeviceChip } from '@/components/desktop/device-chip';
import { blankKnownDeletedPreviews, isDeletedLatest, isoToMicros, knownDeletedAt, onChatMessageDeleted } from '@/lib/chat-message-deleted';

interface Participant {
  member_id: string;
  name: string | null;
  avatar_url?: string | null;
  type?: 'agent' | 'human';
  /** story #3106(#3092 후속) — BE `_fetch_conversation_participants`가 이미 싣던 필드(agent만
   * 값, human=null)를 이 타입이 안 받아 그동안 버려지고 있었다. */
  runtime_type?: string | null;
  // story #3758(9번째, PO 決) — name=null이 「실존·표시명 없음」인지 「orphan(해소 실패)」
  // 인지 가르는 비트(같은 BE 헬퍼 `_fetch_conversation_participants` 소비 — chats/
  // [conversation_id]/page.tsx의 Participant와 동일 계약). optional — BE 기본값(True)과
  // 짝 맞춰 필드 자체가 없으면 "실존"으로 읽는다(participantDisplayLabel).
  resolved?: boolean;
  /** story #4752 — the account was deleted and anonymized: «탈퇴한 사용자 / Deleted user» (participantDisplayLabel). */
  departed?: boolean;
  /** story 4675 (F2) — the computer an agent participant is bound to (the server's `_fetch_conversation_participants` · this
   *  org's setups only); null/absent for humans, agents with no live desktop key, and an older server */
  device_name?: string | null;
}

interface ConversationItem {
  id: string;
  type: 'dm' | 'group';
  /** story 4946 — the caller's own mute flag and the room's free-response flag (the list endpoint already sends both): the room row's right-click menu reads and flips them */
  muted?: boolean;
  free_response?: boolean;
  title: string | null;
  // story #3888(§⑤·Chat) — event(event_key+payload)는 BE list_conversations가 새로
  // 실어주는 additive 필드(msg_metadata['event'], _event_payload()와 동형 — conversations.py
  // GET /conversations 참고). 이벤트 메시지면 미리보기를 헤더+요약으로 조립하는 데 쓴다.
  // 없으면(구버전 캐시·일반 메시지 등) 기존 content 그대로 쓴다.
  //
  // story #3893 — `refs`는 이미 `_event_payload()`가 그대로 투영해오던 값(BE 스키마
  // 변경 0, msg_metadata['event']에 애초부터 실려 있었다 — events.py
  // `_publish_registry_event_core`의 event_context가 refs를 포함, 그라운딩 확認).
  // 이 타입 선언에 없어 여태 FE가 못 읽었을 뿐 — preset.work.assigned 미리보기(담당자
  // 이름)가 처음으로 이 값을 소비한다.
  latest_message: {
    /** story 4903 — which message it is (the server sends it since 5653): a delete names its message by id; an older server sends none and the moment decides */
    id?: string;
    content: string;
    created_at: string;
    // story #4442 — the list row reads «첨부 파일» when the latest message has no text but files (the server already sends it)
    has_attachments?: boolean;
    event?: {
      event_key: string;
      payload: Record<string, unknown>;
      refs?: Record<string, string | null | { found: boolean; token?: string; type?: string; name?: string }>;
    } | null;
  } | null;
  updated_at: string;
  unread_count?: number;
  participants?: Participant[];
  /** story 4847 — the project the room is filed under, as the organization-wide list says it (null = the room has none; absent = the project-only list of an older server) */
  project_id?: string | null;
  project_name?: string | null;
  /** story 5032 (C2): the room is its project's channel (one per project) — the list draws it in the «채널» group under the project's name; absent/false = a one-to-one or group room */
  is_project_channel?: boolean | null;
}

interface ChatListViewProps {
  /** the project the person is looking at now, or null when none is picked — the list does not need one (it is the organization's rooms); it only seeds a NEW room's project and the admin's agent tab */
  projectId: string | null;
  currentTeamMemberId: string;
  open?: boolean;
  onOpenChange?: (v: boolean) => void;
  /** story 4887 (UI-4 screen PR) — whether the person can start a room here: the «+» in the list head (it used to be the layout's «새 대화» button). */
  canStartRoom?: boolean;
  /** the list's heading level: 1 on the list route (it is the page's h1), 2 beside an open room (the room head owns the h1) */
  headingLevel?: 1 | 2;
}

// story #2168 PR-② — 현재 프로젝트 밖에서 caller가 참여 중인 최근 대화(BE
// GET /conversations/recent-outside-project, caller last_read_at DESC·최대 5개).
// story #2972 — participants 추가(BE delta). DM 행은 title이 항상 NULL이라 이게 없으면
// FE가 상대 이름을 조립할 재료가 아예 없었다("님과의 대화" 반쪽 문자열 버그의 원인).
interface OutsideProjectConversation {
  id: string;
  type: 'dm' | 'group';
  title: string | null;
  project_id: string;
  project_name: string;
  project_slug: string;
  participants?: Participant[];
}

// story #3493 — 손으로 짠 상대시각(하드코딩 'ko-KR', locale 무시)이 3436 묶음 8
// 정본(formatRelativeTime)과 별개로 존재하던 자리. 대화 최근시각은 "기록"이라 정본에 위임.
function formatTime(iso: string, locale: string, displayTimezone: string | null): string {
  return formatViewerRelativeTime(iso, locale, displayTimezone);
}

function formatParticipantNames(
  participants: Participant[],
  currentMemberId: string,
  type: 'dm' | 'group',
  t: (key: string, values?: Record<string, string | number>) => string,
  tc: (key: string) => string,
): string {
  const others = participants.filter((p) => p.member_id !== currentMemberId);
  if (others.length === 0) return type === 'dm' ? 'DM' : t('groupSection');
  // story #3203 — 이름 해석 실패(orphan/삭제 멤버, BE participant.name=null) 폴백은
  // '?' 1글자가 아니라 사람 언어 문구로("uuid 노출" 실사고 재발 방지 축 — BE는 raw
  // 식별자를 아예 안 실어 보내게 고쳤으니 FE 폴백도 그 계약과 짝을 맞춘다). story #3758
  // (9번째) — resolved 비트로 「알 수 없는 구성원」(orphan)과 「이름 없는 구성원」(실존·
  // 표시명 없음)을 갈라 그린다(participantDisplayLabel).
  if (type === 'dm') return participantDisplayLabel(others[0] ?? { name: null, resolved: false }, tc);
  const MAX = 3;
  if (others.length <= MAX) return others.map((p) => participantDisplayLabel(p, tc)).join(', ');
  const visible = others.slice(0, MAX).map((p) => participantDisplayLabel(p, tc)).join(', ');
  return `${visible} ${t('participantsOthers', { count: others.length - MAX })}`;
}

function getOtherParticipants(participants: Participant[], currentMemberId: string): Participant[] {
  return participants.filter((p) => p.member_id !== currentMemberId);
}

function hasAgentParticipant(participants: Participant[]): boolean {
  return participants.some((p) => p.type === 'agent');
}

/** story 4887 (UI-4 P2-d) — «we couldn't load your projects» + [Try again] (reload — the same way the Recruit tab does it, story 4891); a failure is not «no project» */
function ProjectsLoadFailed({ t }: { t: (key: string) => string }) {
  return (
    <div className="flex flex-col items-center gap-3" data-testid="chats-projects-failed">
      <p className="text-sm text-muted-foreground">{t('projectsLoadFailed')}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()} data-testid="chats-retry-projects">{t('projectsRetry')}</Button>
    </div>
  );
}

/**
 * story 5215 — what stands beside a room's name: it gets the width the name and the time leave (it asks for none itself), and when that is less than its content needs at the least, it is not shown rather than cut to a letter or two.
 * How: one line high, wrapping, clipped — after a strut of no width, content that does not fit goes to the second line, which is outside. It stays in the page, so a screen reader still reads it. No measuring in script.
 */
function BesideName({ children }: { children: ReactNode }) {
  return (
    <span className="-ml-1.5 flex h-5 min-w-0 flex-1 flex-wrap items-center overflow-hidden" data-testid="room-beside-name">
      <span aria-hidden="true" className="h-5 w-0" />
      {children}
    </span>
  );
}

function ConversationRow({
  conv,
  currentMemberId,
  isAgentConv,
  domainLabels,
  eventDefinitionName,
  onClick,
  onContextMenu,
}: {
  conv: ConversationItem;
  currentMemberId: string;
  isAgentConv?: boolean;
  // story #3888 CHANGES①(PO PR 코멘트, 2026-09-14 18:53Z) — 부모(ChatListView)가 1회만
  // 호출한 useOrgDomainLabels 결과를 prop으로 받는다(행마다 재호출 금지 — 요청 중복 방지).
  domainLabels: OrgDomainLabels;
  /** story 4921 — the event definition's human name by key (read once by the parent, like the domain labels) — for the fallback line of an event with no sentence of its own */
  eventDefinitionName: (eventKey: string) => string | undefined;
  onClick: () => void;
  /** story 4946 — a right-click on the row (the desktop app): the list opens the room's menu at the pointer */
  onContextMenu?: (e: React.MouseEvent, conv: ConversationItem) => void;
}) {
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  const tBoard = useTranslations('board');
  const tCage = useTranslations('cage');
  const tDashboard = useTranslations('dashboard');
  const tEventCard = useTranslations('eventCard');
  const tOutcomeLoop = useTranslations('outcomeLoop');
  // useLocale()은 순수 Context 읽기(HTTP 요청 0)라 행마다 불러도 되는 것 — CHANGES①이
  // 지적한 것은 useOrgDomainLabels(HTTP fetch를 매 마운트 발사)뿐이다.
  const locale = useLocale();
  const displayTimezone = useViewerTimeZone(); // story #4443 PR2b — the viewer's zone (null until known)

  const isChannel = conv.is_project_channel === true; // story 5032 (C2): the project's channel is named by the project (one channel per project)
  const displayName = (isChannel ? conv.project_name?.trim() || null : null) ?? conv.title ??
    (conv.participants && conv.participants.length > 0
      ? formatParticipantNames(conv.participants, currentMemberId, conv.type, t, tc)
      : conv.type === 'dm' ? t('dmWith') : t('groupSection'));

  // story #3888(§⑤·Chat, PO 확定 2026-09-14 18:19Z) — 이벤트 메시지면 raw content(발행
  // 시점에 구운 slug) 대신 「{헤더} · {요약}」로 렌더 시점 조립(composeEventPreviewLine,
  // event-block-card.tsx — 같은 재료 재사용). 조립 실패(미지원 event_key·payload 결손)는
  // null이라 기존 content 폴백으로 조용히 떨어진다.
  const previewHelpers = { tBoard, tCage, tDashboard, tEventCard, tEntity: t, tOutcomeLoop, domainLabels, eventDefinitionName };
  // story 4921 — an event with no sentence of its own (workflow stages · marketing recipes · recipe publish stopped · an org's custom events …) used to fall to its `content`: the MACHINE text an agent reads
  // («[이벤트] preset.x», «- key: value» lines). A person sees the definition's name + their own words, or the one word «이벤트» — never a slug or an id. A content somebody WROTE is still shown as it is.
  const eventPreview = composeEventPreviewLine(
    conv.latest_message?.event?.event_key,
    conv.latest_message?.event?.payload,
    previewHelpers,
    conv.latest_message?.event?.refs,
  ) ?? composeEventPreviewFallback(
    conv.latest_message?.content,
    conv.latest_message?.event?.event_key,
    conv.latest_message?.event?.payload,
    previewHelpers,
  );
  // story #3949 — 이벤트 조립이 없으면(위 null 폴백) 남는 건 «보통» 메시지 원문 —
  // 마크다운 링크/entity 참조 토큰이 그대로 샐 수 있어 평문화(toPlainPreview → 4887: list-preview.ts의 toListPreview)한다.
  // story 4887 (UI-4 P1) — an ordinary message goes through toListPreview (no markdown markers on a one-line summary). An event with an unsupported key or a short payload still falls to
  // its content on purpose (the story #3888 / #3893 contract, locked by its tests) — that is not changed here.
  const preview = eventPreview
    ?? (conv.latest_message?.content ? toListPreview(conv.latest_message.content) : null)
    ?? (conv.latest_message?.has_attachments ? t('latestAttachmentOnly') : null) // story #4442 (Yuna)
    ?? t('noMessages');
  const time = conv.latest_message?.created_at ?? conv.updated_at;
  const unread = conv.unread_count ?? 0;

  const others = conv.participants ? getOtherParticipants(conv.participants, currentMemberId) : [];
  const isAgentInConv = conv.participants ? hasAgentParticipant(conv.participants) : false;
  const agentCount = others.filter((p) => p.type === 'agent').length;
  // story #2968 — 1:1(conv.type==='dm')만 상대가 특정되므로 avatar_url 실사진을 그대로 쓴다
  // (avatar.tsx=정본, story #2887/#2921 — 3단 폴백[이미지→이니셜→아이콘]도 그쪽이 갖고 있다).
  // group은 "그 방을 대표하는 단일 인물"이 없어(다인원) 기존 Users 아이콘을 유지한다.
  //
  // 카디르 QA(#3397, HIGH) — isAgentConv를 조건에 넣으면 agent탭의 group 대화까지 걸려
  // others[0](임의 참가자 1인)을 대표사진처럼 노출했다(agentOnlyConvs 필터가 conv.type을
  // 안 가려 group에도 isAgentConv=true가 붙는다, ChatListView 참고). 순수 conv.type만 본다
  // — isAgentConv는 이름/actorType 폴백에서만 쓴다(agent탭 DM의 상대가 실제 에이전트임을
  // 보강하는 용도, group 판정에는 관여하지 않는다).
  const oneOnOneParticipant = conv.type === 'dm' ? others[0] : null;
  // story 4887 (UI-4 P2-b) — who is in a group, in words: the first two names and «외 N명» (the same for a people-only group and one with agents — the agents' count leads the line, the names follow)
  const groupNames = `${others.slice(0, 2).map((p) => participantDisplayLabel(p, tc)).join(', ')}${others.length > 2 ? ` ${t('participantsOthers', { count: others.length - 2 })}` : ''}`;

  // story 4887 (UI-4 P2-e) — who a DM is with: the title already says it (a DM with no name of its own is titled with the other person's display name) and so does the avatar. The line repeats it only when the title is something else
  // (a DM the people named · an other whose name did not resolve): then the other's NAME is kept (never «나 ↔» — the viewer is always the other side), so «who is this room with» never disappears from the row.
  const dmOtherLabel = conv.type === 'dm' ? participantDisplayLabel(others[0] ?? { name: null, resolved: false }, tc) : '';
  const dmNameRepeatsTitle = dmOtherLabel !== '' && dmOtherLabel === displayName;
  const showDmOtherName = conv.type === 'dm' && !dmNameRepeatsTitle;

  // story 5048 (chat row, PO 11-27: the row was 84 px — the chips took their own lines): a row is TWO lines, about 60 — the name line (name · the «에이전트» mark / a group's «N명 · names» sentence · time · unread) and the preview line.
  // Who gives way first (story 5215): the NAME takes the width it needs, and what stands beside it — a group's sentence · a DM's «에이전트» mark — gets only what the name and the time leave; too little to read = not shown (the sentence stays in its `title`, both stay in the page for a screen reader).
  // Before, name and sentence shrank together: the name lost its few pixels to a long sentence and read «글…» for «글 방» even in a 400 px list, and at the 248 px list the mark left a DM's name 0 px. On the preview line: the DM's other-name before the computer chip, the chip to an ellipsis before the preview.
  // The COMPUTER chip (story 4675 F2) leads the PREVIEW line, not the name line: measured at the real 248 / 270 list the name line has no width left for it (0 of 44 px of «SYJ-Mac» was read — the 4887 layout spec «a short computer name is READ in full» still stands).
  const groupLine = `${isAgentInConv && agentCount > 0 ? t('agentCount', { count: agentCount }) : t('personCount', { count: others.length + 1 })}${groupNames ? ` · ${groupNames}` : ''}`;
  // a person's DM whose title already says who it is with has no layer at all
  const hasDmLine = Boolean(conv.participants && conv.participants.length > 0) && conv.type === 'dm' && (showDmOtherName || isAgentInConv);
  const nameLineExtra = conv.participants && conv.participants.length > 0 ? (
    conv.type === 'dm' ? (
      // story 4930 follow-up (PO): the «agent» mark is ONE shared part (ui/agent-identity.tsx — hairline + blue signal dot + muted word, the same one the bubble · inbox · participant window use), not a hand copy of a tinted chip here.
      isAgentInConv ? <AgentIdentity className="ml-1.5 shrink-0 py-0" /> : null
    ) : (
      // story 4887 (UI-4 P2-b) — the group's participants are one line of text: how many (the agents' count when there are agents, else the people's) AND who: the first two names + «외 N명». A group with nobody but the viewer (the server allows it) has no names: the count stands alone — no dangling « · ».
      <span className="ml-1.5 min-w-14 flex-1 truncate text-editorial-meta text-muted-foreground" title={groupLine} data-testid="room-group-line">{groupLine}</span>
    )
  ) : null;

  return (
    // story 4946 — the row is a `data-row-key` element (the keys of `handleListKeys` · ↑ ↓ walk the rows) and answers a right-click with the room's menu; the layout is the button's, unchanged
    <div data-row-key={conv.id} onContextMenu={onContextMenu ? (e) => onContextMenu(e, conv) : undefined}>
    <Button
      type="button"
      variant="ghost"
      data-row-focus
      onClick={onClick}
      // story 4853 (phone · point 1) — while the round support button floats over this list (it carries `data-support-launcher` on <html>, support-widget-launcher.tsx) the row keeps its
      // right side clear of it at phone width, so the time and the unread badge are not hidden behind it. A class literal on purpose (Tailwind reads it as written): the attribute is the launcher's SUPPORT_LAUNCHER_ATTR.
      className="h-auto min-h-ds-chat-row w-full items-center justify-start gap-3 rounded-ds-control px-3 py-2.5 text-left font-normal transition hover:bg-ds-surface-soft active:bg-muted max-md:[:root[data-support-launcher]_&]:pr-16" /* story 5048 T0 ②c(키트): 대화 목록 줄 88 · 아바타 36(키트 64 · 좌우 16은 C1의 400 칸 뒤) · 이름 20 Medium · 미리보기 16 */
    >
      {/* story #2968 — 1:1(DM·agent 탭)은 avatar.tsx 정본으로 실사진(3단 폴백은 그 컴포넌트
          책임). group은 특정 1인 사진이 의미가 없어(다인원) 기존 아이콘 자리를 유지한다. */}
      {oneOnOneParticipant ? (
        <Avatar
          // story #3791(페드루 재검토 12:23Z) — name(이니셜 재료)에 표시-폴백 문구를 넘기면
          // 그 문구 첫 글자가 가짜 이니셜로 뜬다(「에이전트」→「에」·"DM"→"D") — name은
          // 원시, 표시 문구는 label로.
          // 카디르 QA 정정(12:52Z) — `??`는 null만 잡고 빈 문자열 name("")은 안 잡아
          // label=""로 새(아이콘 tier에서 aria-label="" 재현, 일반/에이전트 탭 둘 다).
          // trim 후 빈 값도 포괄하는 `?.trim() || …` 형으로.
          name={oneOnOneParticipant.name ?? null}
          label={oneOnOneParticipant.name?.trim() || (isAgentConv ? t('agent') : 'DM')}
          avatarUrl={oneOnOneParticipant.avatar_url ?? null}
          actorType={isAgentConv || oneOnOneParticipant.type === 'agent' ? 'agent' : 'human'}
          size={32} /* story 5048 T0 ②c → chat density (11-27): the row is 60 high now with a 32 avatar and 10 px padding (it was the kit's 64 / 16 px that need the 400 px list column — C1 · 민); at today's ~248–280 px column a bigger avatar cuts the computer name of the DM line (measured: 64 → 11 of 36 px read · 48 → 27 · 40 → 38 of 41 on the CI font); the avatar stays 36 until the column is 400 */
          runtimeType={(isAgentConv || oneOnOneParticipant.type === 'agent') ? (oneOnOneParticipant.runtime_type ?? null) : null}
        />
      ) : (
        <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-ds-surface-high text-ds-ink-2" data-testid="room-row-glyph">
          <Icon name={isChannel ? 'tag' : conv.type === 'dm' ? 'chat_bubble' : 'groups'} size="md" />
        </div>
      )}

      {/* Info */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {/* story #2969 §1.3-b(doc proofline-system-layer-2969, PR-5) — 대화명=Claim(600)로
              재분류(구조·크기 불변). preview는 이미 text-xs+muted+기본무게(400)라 Body-small
              규칙에 이미 부합 — 무편집. */}
          <span className="min-w-0 shrink truncate text-ds-body text-foreground">{displayName}</span>
          {nameLineExtra ? <BesideName>{nameLineExtra}</BesideName> : null}
          {/* story 4887 (UI-4 P2-b) — the time and the unread count share the title line (B3 row); the preview below keeps the whole width */}
          <span className="ml-auto flex flex-shrink-0 items-center gap-1.5">
            <span className="text-micro text-muted-foreground">{formatTime(time, locale, displayTimezone)}</span>
            {unread > 0 && (
              <span className="rounded-full bg-primary px-1.5 py-0.5 text-micro font-semibold text-primary-foreground" data-testid="room-unread">
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </span>
        </div>
        {/* story 4887 (UI-4 P2-c · 5048) — the DM line: ONE line that never runs past the column. The other's name is one plain text segment that gives way first (P2-e: only when the title does not already say it), then the computer chip (story 4675 F2: it may shrink to an ellipsis, its whole name is its `title`) before the preview. A group row says nothing here (several · Q-b). */}
        <div className="flex min-w-0 items-center gap-1.5" data-testid={hasDmLine ? 'room-dm-line' : undefined}>
          {hasDmLine && showDmOtherName ? (
            // story #3203(카디르 QA·PO 지시) — 같은 participants 계약 소비처, formatParticipantNames와 동일 사람언어 폴백으로 통일('...'는 비인간어). story #3758(9번째) — resolved 비트.
            <span className="min-w-0 max-w-24 shrink truncate text-editorial-meta font-medium text-muted-foreground" data-testid="room-dm-other">{dmOtherLabel}</span>
          ) : null}
          {hasDmLine && isAgentInConv ? <DeviceChip name={others[0]?.device_name} className="h-4 !min-h-4 max-w-28 min-w-0 shrink py-0 text-micro leading-none" /> : null}
          <p className="min-w-12 flex-1 truncate text-ds-small text-muted-foreground" data-testid="room-preview">{preview}</p>
        </div>
      </div>
    </Button>
    </div>
  );
}

// story #2168 PR-② — "다른 프로젝트" 섹션의 항목. ConversationRow(현재 프로젝트 목록)와 다른
// 컴포넌트로 둔다 — BE가 unread_count/latest_message/participants를 안 주고(스펙: 정렬축=내
// last_read_at, 목록 자체가 참여 확인용이지 미리보기용이 아님), 유일한 필수 표기(③ 프로젝트명
// 병기)도 이쪽에만 있다. onClick은 부모가 준다(project 전환+토스트는 목록 상태를 알아야 함).
function OutsideProjectRow({
  conv,
  currentMemberId,
  onClick,
}: {
  conv: OutsideProjectConversation;
  currentMemberId: string;
  onClick: () => void;
}) {
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  // story #2972 — DM 행 title은 항상 NULL(list_conversations 관례)이라 participants로
  // 조립해야만 상대 이름이 뜬다(ConversationRow와 동일 패턴). BE가 이제 participants를
  // 실어줘(delta) 여기서도 formatParticipantNames를 탈 수 있다 — participants가 비어있는
  // 진짜 무재료 상황만 no-fiction 폴백(dmWith/groupSection, 완결된 단어로 수정됨)으로 떨어진다.
  const displayName = conv.title ??
    (conv.participants && conv.participants.length > 0
      ? formatParticipantNames(conv.participants, currentMemberId, conv.type, t, tc)
      : conv.type === 'dm' ? t('dmWith') : t('groupSection'));

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      className="h-auto w-full items-center justify-start gap-3 rounded-lg px-3 py-2.5 text-left font-normal transition hover:bg-ds-surface-soft active:bg-muted"
    >
      <div className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-sm font-medium ${
        conv.type === 'dm' ? 'bg-ds-action-soft text-primary' : 'bg-info-tint text-foreground'
      }`}>
        {conv.type === 'dm' ? <MessageSquare className="size-ds-icon-sm" /> : <Users className="size-ds-icon-sm" />}
      </div>
      <div className="min-w-0 flex-1">
        {/* story #2969 §1.3-b(PR-5) — 대화명=Claim(600), ConversationRow와 동일 처방. */}
        <span className="truncate text-sm font-semibold text-foreground">{displayName}</span>
        {/* ⭐AC③ — 프로젝트명 병기("왜 여기 있지"를 그 자리서 답한다) */}
        <p className="truncate text-xs text-muted-foreground">{conv.project_name}</p>
      </div>
    </Button>
  );
}

export function applyConversationMessageUpdate(
  prev: ConversationItem[],
  payload: { conversation_id?: string; content?: string; created_at?: string } & Record<string, unknown>,
  onRefetch: () => void,
  meId?: string,
): ConversationItem[] {
  const { conversation_id, content, created_at } = payload;
  const hasAttachments = Array.isArray(payload.attachments) && payload.attachments.length > 0;
  if (!conversation_id) return prev;
  // story 4903 AC3 — a (re-delivered) event of a message already known to be deleted changes nothing: no preview, no unread count, no «updated» moment (the ordering guard below accepts an EQUAL moment,
  // which is what such a replay of the latest message carries)
  const eventMessageId = typeof payload.id === 'string' ? payload.id : typeof payload.message_id === 'string' ? payload.message_id : null;
  if (eventMessageId && knownDeletedAt(conversation_id, eventMessageId) !== undefined) return prev;
  const idx = prev.findIndex((c) => c.id === conversation_id);
  if (idx === -1) {
    onRefetch();
    return prev;
  }
  // story 4903 AC3 — an OLDER message never takes the place of a newer latest message: a re-delivered event (a reconnect's backfill gives the last few events, in any order) used to put
  // an earlier message into the row — after a delete it showed the one before the deleted message. Compared to the microsecond (the server's clock); an unreadable time keeps the old behaviour.
  const incomingAt = isoToMicros(created_at);
  const currentAt = isoToMicros(prev[idx]!.latest_message?.created_at);
  if (incomingAt !== null && currentAt !== null && incomingAt < currentAt) return prev;
  const updated = [...prev];
  const item = { ...updated[idx]! };
  // story #4442 — an attachment-only message (no text) updates the row too: «첨부 파일» and its time
  if (created_at && (content || hasAttachments)) {
    // story 4921 — an event message keeps its `event` (key · payload · refs) on a live update too: the row's sentence (a person's words, a name) is built from it — without it the row would only say «이벤트» until the next refetch
    const liveEvent = payload.event && typeof payload.event === 'object' ? { event: payload.event as NonNullable<ConversationItem['latest_message']>['event'] } : {};
    item.latest_message = { ...(eventMessageId ? { id: eventMessageId } : {}), content: content ?? '', created_at, ...(hasAttachments ? { has_attachments: true } : {}), ...liveEvent };
    item.updated_at = created_at;
    // story #4440 — my own message (sent from another tab or device) moves the row up but is never unread
    if (!isOwnMessage(payload, meId)) item.unread_count = (item.unread_count ?? 0) + 1;
  }
  updated.splice(idx, 1);
  return [item, ...updated];
}

const PAGE_LIMIT = 30;
/** the server says the list is not this person's to read (any more): that is told, also over a list that stands there */
const refusesReading = (status: number) => status === 401 || status === 403;
/** story 4847 — the tab's own «걸러 보기» choice (a tab-scoped convenience: it never reaches the server and never changes the current project) */
export const CHAT_PROJECT_FILTER_KEY = 'sprintable.chats.projectFilter';

export function ChatListView({ projectId, currentTeamMemberId, open, onOpenChange, canStartRoom: roomMayStart = false, headingLevel = 1 }: ChatListViewProps) {
  const chatOnly = useChatOnlyScreen(); // story 5215: the second computer's screen — no new room · no agents window · no «⋯» · no row menu (none of their requests is carried there)
  const canStartRoom = roomMayStart && !chatOnly;
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const t = useTranslations('chats');
  // story #3783 — "불러오는 중…", common ns의 기존 loading 키 재사용.
  const tc = useTranslations('common');
  const router = useRouter();
  // story #3831(UX-v3·FE 3·오늘, 페드루 PO 確定(c) 2026-09-13 14:04Z) — 「오늘」 화면 하단
  // "지시 한 줄"이 보내면 여기(`/chats?compose=<text>`)로 옮겨 온다. 새 수신자 규칙은
  // 지어내지 않는다(전송 대상 규칙은 후속 카드) — 대신 기존 두 경로만 재사용: 대화가
  // 있으면 가장 최근 대화의 기존 프리필 기전(chat-input.tsx의 prefillCommand, #92f00dc4
  // 그대로)에 실어 보내고, 0건이면 기존 "새 대화" 모달을 그 값을 들고 연다(새 API 0).
  const composeParam = useSearchParams().get('compose');
  const consumedComposeRef = useRef(false);
  // perf(17960f86): role 은 DashboardContext(서버 /api/v2/me 투영)에서 — 채팅 진입마다 `/api/me`
  // 재호출하던 round-trip 제거. /me checkRole 과 동일한 effective role 이라 게이트 의미 보존.
  const dashboardCtx = useDashboardContext();
  const { orgId, orgMemberships, projectMemberships } = dashboardCtx;
  const noProjectAtAll = isNoProjectAtAll(dashboardCtx);
  // story 4887 (UI-4 P2-d) — the request for the person's projects FAILED (story 4891 `projectMembershipsFailed`): that is not «no project» — the person may have projects. Say so, with a way to try again.
  const projectsFailed = projectsUnknownBecauseFailed(dashboardCtx);
  // story 4847 — the admin's «agents» tab reads the CURRENT project's agent-only rooms (`include_agent_conversations`), so it needs a current project.
  // The server gives that view to a person only as an organization owner/admin — the ORGANIZATION role (`org_members.role`, the list `/api/v2/organizations` carries into
  // `orgMemberships`), not the shell's «role» (/me: the larger of the project role and the organization role — a project admin would see a tab the server then refuses with 403).
  const orgRole = orgMemberships?.find((o) => o.orgId === orgId)?.role;
  const isAdminOrOwner = (orgRole === 'admin' || orgRole === 'owner') && Boolean(projectId);
  // story #3888 CHANGES①(PO PR 코멘트, 2026-09-14 18:53Z) — useOrgDomainLabels를
  // ConversationRow(행 컴포넌트) 안에서 부르면 목록 1회 마운트에 대화 수만큼(최대 30+
  // 에이전트 대화) 같은 domain-labels 요청이 중복 발사된다(story #4748 前엔 훅 자체에 캐시·dedupe가 없었다 — 지금은 훅이 한 조직 값을 한 번만 받아 이 부모 1회 호출은 렌더 수를 줄이는 몫만 남는다).
  // 이 부모(ChatListView)에서 1회만 호출해 domainLabels를 prop으로 내린다 — 행이 몇
  // 개든 요청은 항상 1건.
  const locale = useLocale();
  const domainLabels = useOrgDomainLabels(orgId, locale);
  const eventDefinitionName = useEventDefinitionNames(orgId); // story 4921 — one read for every row (like the domain labels)
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [allConversations, setAllConversations] = useState<ConversationItem[]>([]);
  // story 4946 (the desktop app) — ↑ ↓ walk the room rows (focus only: Enter · Space open one, as a button does — a press of an arrow never navigates), and a right-click on a row opens the room's menu (the room's «⋯» items, no more)
  // the keys act only from a room row: «load more» (inside the same container, no row around it) keeps its own behaviour
  const moveBetweenRooms = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (!(e.target as HTMLElement).closest?.('[data-row-key]')) return;
    handleListKeys(e, () => undefined);
  }, []);
  const { addToast } = useToast();
  // the menu keeps the room's ID (not a copy of the room): it reads the room as the list holds it NOW, so a refetch that changes the mute flag never leaves a stale label, and a room that left the list closes the menu
  const [rowMenu, setRowMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [contractId, setContractId] = useState<string | null>(null);
  const rowFocusRef = useRef<HTMLElement | null>(null); // the row's button: where the focus goes back when the menu or the settings window closes
  const openRowMenu = useCallback((e: React.MouseEvent, conv: ConversationItem) => {
    if (chatOnly) return;
    e.preventDefault();
    rowFocusRef.current = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-row-focus]');
    setRowMenu({ id: conv.id, x: e.clientX, y: e.clientY });
  }, [chatOnly]);
  const roomById = (id: string | null) => (id ? [...conversations, ...allConversations].find((c) => c.id === id) ?? null : null);
  const menuRoom = roomById(rowMenu?.id ?? null);
  const contractRoom = roomById(contractId);
  const openingSettingsRef = useRef(false);
  const patchRoom = useCallback((id: string, patch: Partial<ConversationItem>) => {
    const apply = (list: ConversationItem[]) => list.map((c) => (c.id === id ? { ...c, ...patch } : c));
    setConversations(apply);
    setAllConversations(apply);
  }, []);
  /** the room's mute flag, flipped here as the room's own menu does: optimistic, then PATCH /mute, put back when it fails */
  const toggleRoomMute = useCallback(async (conv: ConversationItem) => {
    const next = !(conv.muted ?? false);
    patchRoom(conv.id, { muted: next });
    try {
      const res = await fetchWithAuth(`/api/conversations/${conv.id}/mute`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ muted: next }) });
      if (!res.ok) { addToast({ title: t('muteToggleFailed'), type: 'error' }); patchRoom(conv.id, { muted: !next }); }
      else window.dispatchEvent(new CustomEvent(ROOM_MUTED_EVENT, { detail: { id: conv.id, muted: next } })); // the open room (beside this list) keeps its own copy of the flag
    } catch {
      addToast({ title: t('muteToggleFailed'), type: 'error' });
      patchRoom(conv.id, { muted: !next });
    }
  }, [patchRoom, addToast, t]);
  // agent 탭(allConversations·include_agent_conversations) 첫 활성화 1회만 fetch 하기 위한 가드.
  const agentLoadedRef = useRef(false);
  const [loading, setLoading] = useState(true);
  // story #3788(B-③ 후속, 유나 定·페드루 그라운딩 2026-09-10 10:43Z) — agent 탭 첫 로드
  // 여부를 알리는 render 신호. `loading`(my 탭)과 동형 — 최초 1회 로드만 재는 얕은 신호이고
  // (project 전환 시 재로드 직전에만 별도로 true로 되돌린다), 그 밖엔 재무장하지 않는다.
  const [agentLoading, setAgentLoading] = useState(true);
  // story #3790(유나 定) — "아직 로딩 中"·"fetch 실패"·"정말 0건"을 가른다(docs
  // hasContentRef 자리와 같은 클래스, docs-client-layout.tsx:64 참고). 시도 시작 시 먼저
  // 걷고, 실패하면 catch가 다시 켠다.
  const [loadError, setLoadError] = useState(false);
  const [agentLoadError, setAgentLoadError] = useState(false);
  // story 4847 — the server refused the agents view (403): it is for organization owners/admins only. The line of defence behind the tab's own condition (a role that changed under us, an older shell).
  const [agentForbidden, setAgentForbidden] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [myOffset, setMyOffset] = useState(0);
  const [myTotal, setMyTotal] = useState(0);
  const [agentOffset, setAgentOffset] = useState(0);
  const [agentTotal, setAgentTotal] = useState(0);
  // story #5215 — how many rooms the person asked to see (the first page + every «더 보기»): reading a list again asks for as many, so a stream that comes back does not cut it to the first page
  const myWantRef = useRef(PAGE_LIMIT);
  const agentWantRef = useRef(PAGE_LIMIT);
  const myHeldRef = useRef(false); // rooms of THIS question are on the screen: a failed second reading leaves them there
  const agentHeldRef = useRef(false);
  // story #3788(B-③ 후속) — 사용자가 지금 보고 있는 탭. ChatRailContext로 끌어올려(아래)
  // 우측 outlet이 «보이는 목록»을 세도록 한다(안 보이는 탭의 0/N은 모순을 안 만든다).
  const [activeList, setActiveList] = useState<'my' | 'agent'>('my');
  // story 4847 (AC1) — «걸러 보기»: '' = every room of the organization, 'none' = the rooms that have no project, else one project's id. It is the TAB's own choice
  // (sessionStorage), never the current project — looking at one project's rooms does not move the person.
  const [projectFilter, setProjectFilter] = useState('');
  const [filterReady, setFilterReady] = useState(false);
  // story 4847 — an older server answers the organization-wide read with 422 (it still wants a project): fall back to that project's own list (and the old «다른 프로젝트» block)
  const [projectOnly, setProjectOnly] = useState(false);
  // …and with no current project an older server has nothing to list: the screen then says so in one line, as it did before (the layout used to stop there)
  const [needsProject, setNeedsProject] = useState(false);
  const [internalShowModal, setInternalShowModal] = useState(false);
  const showModal = open !== undefined ? open : internalShowModal;
  const setShowModal = onOpenChange ?? setInternalShowModal;
  const [channelDialogOpen, setChannelDialogOpen] = useState(false); // story 5032 (C2): «+ 새 채널» (the host is mounted only while it is open)
  const grouped = splitRooms(conversations);
  const closeChannelDialog = useCallback(() => setChannelDialogOpen(false), []);

  // story #3178(S3b) AC2 — 「지금」 스트립 vs pulse 카드 합산 불변식(최대 1 expand). 단일
  // 값이라 구조적으로 둘이 동시에 펼쳐질 수 없다(하나를 펼치면 다른 값으로 덮어써 자동 접힘).
  const [expandedSurface, setExpandedSurface] = useState<'strip' | 'pulse' | null>(null);

  // story #2168 PR-② — 프로젝트 밖 최근 대화(최대 5개).
  const [outsideProjectConvs, setOutsideProjectConvs] = useState<OutsideProjectConversation[]>([]);

  const convsRef = useRef(conversations);
  useEffect(() => { convsRef.current = conversations; }, [conversations]);

  // story #3788(B-③, 유나 定·페드루 그라운딩 2026-09-10) — 목록 로드 상태를 ChatRailContext로
  // 끌어올린다(DocsLayoutContext 형). 실제 lift 효과는 activeList/agentOnlyConvs가 갖춰진
  // 아래(agentOnlyConvs 정의 뒤)에 있다 — «보이는 탭»의 값만 밀어야 하기 때문(10:43Z 그라운딩:
  // my 0건이어도 사용자가 지금 에이전트 탭을 보고 있고 거기 N건이 있으면 우측이 「없다」고
  // 말하면 안 된다). optional이라 ChatRailProvider 밖(격리 단위테스트)에서는 조용히 no-op.
  const chatRail = useChatRailOptional();
  // story 4847 — the server answered the whole-organization read: it serves the organization's rooms as a whole, so a room may be made without a project too (the «조직(프로젝트 없음)» choice, and a «새 대화» for a person who has no project).
  // An older server answers 422 there and gets neither. Only a question about all rooms (or the ones with none) proves it: a project's own list is one an older server answers as well.
  // The answer lives in the rail context (the layout's button and the outlet read it, and it outlives this list's remount); the list keeps its own only without a provider (isolated tests).
  const [localOrgWide, setLocalOrgWide] = useState(false);
  const roomsAreOrgWide = chatRail ? chatRail.roomsAreOrgWide : localOrgWide;
  const setRoomsAreOrgWide = chatRail ? chatRail.setRoomsAreOrgWide : setLocalOrgWide;

  // 전환 in-flight 경합 가드(RC): fetch 응답 적용 시점에 여전히 같은 프로젝트인지 검증해 stale 응답을
  // drop 한다. render 단계 동기라 async resolve 시 항상 최신 projectId 를 가리킨다(assignee last-write-wins 동류).
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  // story 4847 — the MY list's requests are numbered: only the newest whole-list ask (and a «더 보기» that belongs to it) may answer. Comparing what was asked is not enough —
  // two asks for the same thing (the filter set back to «all», a refetch after a reconnect) must not let the older one's failure, 422 or page cover the newer list.
  const listSeqRef = useRef(0);
  // the project the list is scoped by: only the project-only fallback is — in the organization-wide list the current project is not part of the question, so changing it asks nothing
  const scopeProjectId = projectOnly ? projectId : null;
  // story 5031 — …and the ORGANIZATION is not part of the URL either (it rides on the session · the fetch interceptor's X-Org-Id): the effect below that asks for the list lists `orgId` itself

  // story #3621 — boolean 반환(성공/실패)을 추가했다. AC1 폴링 fallback이 이 값으로
  // 폴 간격을 좁히거나(성공) 넓힌다(실패, sse-polling-fallback.ts). 기존 호출부(`void
  // fetchConversations(...)`)는 반환값을 안 봐 회귀 0.
  const fetchConversations = useCallback(async (nextOffset = 0, append = false): Promise<boolean> => {
    // story #3790 — "더 보기"(append) 실패는 이미 그려진 목록을 통째로 실패 화면으로
    // 덮지 않는다(그 실패는 loadingMore 버튼 자리가 이미 담당). 전체/최초 로드(append=false)
    // 실패만 loadError로 세계를 가른다. 재시도(retry)는 항상 append=false로 부른다.
    //
    // 카디르 QA(#4142, 9e6bd5c8d 재현) — 성공 경로는 stale 응답을 거르는데 실패 경로(!res.ok·catch)는
    // 그 검사가 없어, A pending 中 B로 전환 → B 성공 렌더 → 뒤늦게 도착한 A의 실패가 B 화면을 덮는
    // 클래스가 있었다("지정 경로만 막는 fix는 클래스를 남긴다"). 성공/실패/422/finally 모두 같은 `stale()`를 먼저 탄다.
    // story 4847: 비교 대상은 «무엇을 물었나»가 아니라 «몇 번째 물음인가»(같은 것을 두 번 물으면 같은 질문이라 못 가른다).
    const seq = append ? listSeqRef.current : ++listSeqRef.current;
    const stale = () => seq !== listSeqRef.current;
    let fallingBack = false; // the project-only list is being asked for next: until it answers the screen is still «loading», not «0 rooms»
    if (!append) setLoadError(false);
    const scopeQuery = scopeProjectId ? `&project_id=${scopeProjectId}` : projectFilter ? `&project_id=${projectFilter}` : '';
    const wantBefore = myWantRef.current;
    if (append) myWantRef.current = Math.max(wantBefore, nextOffset + PAGE_LIMIT);
    try {
      const got = await readRooms<ConversationItem>(
        () => (append ? PAGE_LIMIT : myWantRef.current),
        (limit, offset) => fetchWithAuth(`/api/conversations?limit=${limit}&offset=${nextOffset + offset}${scopeQuery}`),
        stale,
      );
      if (got.kind === 'overtaken') return true; // 더 새로운 물음이 있음 — 이 응답은 현 화면 안 덮음. (실패가 아니다: 폴링은 `true`면 간격을 넓히지 않는다 — 밀려난 물음을 실패로 세면 안 된다)
      if (got.kind === 'refused') {
        // story 4847 — a server that does not yet answer the organization-wide read (it requires a project): ask for the current project's rooms instead
        if (got.status === 422) {
          setRoomsAreOrgWide(false);
          if (!projectIdRef.current) { setNeedsProject(true); return false; } // nothing to ask for: the «pick a project» line (also when the project was lost while in the project-only list)
          if (!projectOnly) { fallingBack = true; setProjectOnly(true); return false; }
        }
        if (append) myWantRef.current = wantBefore;
        else if (!myHeldRef.current || refusesReading(got.status)) setLoadError(true);
        return false;
      }
      if (!scopeProjectId && (!projectFilter || projectFilter === 'none')) setRoomsAreOrgWide(true);
      setConversations((prev) => append ? withMoreRooms(prev, got.rooms) : got.rooms);
      setMyOffset(nextOffset + got.next);
      setMyTotal(got.total);
      myHeldRef.current = true;
      return true;
    } catch {
      if (!stale()) {
        if (append) myWantRef.current = wantBefore;
        else if (!myHeldRef.current) setLoadError(true);
      }
      return false;
    } finally {
      // 페드루 그라운딩(2026-09-10 12:34Z) — 위 loadError와 같은 축: A의 늦은 finally가
      // B로 전환된 뒤 B의 loading을 조용히 꺼버리면(응답 도착 前인데도 "로딩 아님"으로
      // 보임) B가 아직 안 왔는데도 순간 잘못된 화면(0건 등)이 뜬다.
      if (!stale()) { if (!fallingBack) setLoading(false); setLoadingMore(false); }
    }
  }, [scopeProjectId, projectFilter, projectOnly, setRoomsAreOrgWide]);

  const allSeqRef = useRef(0);
  const fetchAllConversations = useCallback(async (nextOffset = 0, append = false) => {
    // 카디르 QA(#4142) — 위 fetchConversations와 동형 stale-drop 가드(성공/실패 두 경로 대칭).
    // story 4903 (PO 결정 on 5664) — 이 PR이 «최신 글 지움 → 다시 불러오기»로 이 목록도 다시 묻는 길을 새로 만들어 겹친 물음의 응답 순서까지 이 PR 몫이다: 성공 · 실패(!res.ok) · catch · finally 네 길이
    // 상태를 쓰는 자리는 아래 `write` 한 곳뿐이고, 거기서 «몇 번째 물음인가»(밀려난 물음이면 안 씀)와 «어느 프로젝트인가»(떠난 프로젝트면 안 씀)를 함께 본다.
    const seq = append ? allSeqRef.current : ++allSeqRef.current;
    const write = (apply: () => void) => { if (seq === allSeqRef.current && projectId === projectIdRef.current) apply(); };
    write(() => { if (!append) { setAgentLoadError(false); setAgentForbidden(false); } });
    if (!projectId) return; // story 4847 — the agents tab only exists with a current project
    const wantBefore = agentWantRef.current;
    if (append) agentWantRef.current = Math.max(wantBefore, nextOffset + PAGE_LIMIT);
    try {
      const got = await readRooms<ConversationItem>(
        () => (append ? PAGE_LIMIT : agentWantRef.current),
        (limit, offset) => fetchWithAuth(`/api/conversations?project_id=${projectId}&include_agent_conversations=true&limit=${limit}&offset=${nextOffset + offset}`),
        () => seq !== allSeqRef.current || projectId !== projectIdRef.current,
      );
      if (got.kind === 'overtaken') return;
      if (got.kind === 'refused') {
        write(() => {
          if (got.status === 403) setAgentForbidden(true); // not a failure to retry: this view is not this person's
          else if (append) agentWantRef.current = wantBefore;
          else if (!agentHeldRef.current || refusesReading(got.status)) setAgentLoadError(true);
        });
        return;
      }
      write(() => {
        setAllConversations((prev) => append ? withMoreRooms(prev, got.rooms) : got.rooms);
        setAgentOffset(nextOffset + got.next);
        setAgentTotal(got.total);
        agentHeldRef.current = true;
      });
    } catch {
      write(() => {
        if (append) agentWantRef.current = wantBefore;
        else if (!agentHeldRef.current) setAgentLoadError(true);
      });
    } finally {
      // story #3788(B-③ 후속) — agentLoading을 loading(my 탭)과 동형으로 finally에서 해소(같은 `write`를 거침: 밀려난 물음이 늦게 끝나도 새 물음의 «불러오는 중»을 못 끈다).
      write(() => setAgentLoading(false));
    }
  }, [projectId]);

  // story #2168 PR-② — 프로젝트 밖 최근 대화. BE가 이미 인가로 거른 5개만 주므로 페이지네이션
  // 불요. 전환 in-flight 가드는 위 fetchConversations와 동형(stale 응답 drop).
  const fetchOutsideProjectConversations = useCallback(async () => {
    // story 4847 — the organization-wide list already holds every room: this block (kept, not removed) is only the project-only fallback's
    if (!projectOnly || !projectId) { setOutsideProjectConvs([]); return; }
    try {
      const res = await fetchWithAuth(`/api/conversations/recent-outside-project?project_id=${projectId}&limit=5`);
      if (!res.ok) return;
      const json = await res.json() as { data?: OutsideProjectConversation[] };
      if (projectId !== projectIdRef.current) return;
      setOutsideProjectConvs(json.data ?? []);
    } catch { /* non-critical — 섹션이 비어도 현재 프로젝트 목록엔 영향 없음 */ }
  }, [projectId, projectOnly]);

  useEffect(() => { void fetchOutsideProjectConversations(); }, [fetchOutsideProjectConversations]);

  // ④ 누르면 프로젝트가 바뀌되 눈에 보이게 — R2 프로젝트 SSOT(project-context-client.ts)가
  // 이미 `?p=`를 탭별 effective project로 승격하므로, 목적지 URL에 `?p={target}`을 실어 보내는
  // 것만으로 헤더·스위처가 그 프로젝트로 실제 전환된다(별도 switch-project 호출 불요 — 이 경로는
  // 명시 project_id를 이미 실은 URL이라 R2 우선순위상 accessible 검증만 통과하면 채택된다).
  // `from`(원 프로젝트)은 대화 상세 페이지의 기존 "← 채팅" 뒤로가기 버튼이 그대로 소비해
  // "고르면 여기로 돌아온다"를 완성한다(새 뒤로가기 UI를 만들지 않는다).
  //
  // ⚠️토스트는 queuePendingToast로 넘긴다(직접 addToast 아님) — 라이브 실측으로 발견: 이 클릭
  // 직후 곧장 router.push하면 이 컴포넌트(ChatListView) 자체가 언마운트되며 로컬 토스트도 화면에
  // 페인트될 새 없이 함께 사라졌다. cross-project-toast-provider.tsx(layout 레벨 상주)가 도착한
  // 페이지에서 대신 띄운다.
  const handleOutsideProjectClick = useCallback((conv: OutsideProjectConversation) => {
    if (!projectId) return; // story 4847 — the block only exists in the project-only list, which always has a current project
    queuePendingToast(t('movedToProjectToast', { name: conv.project_name }));
    // `pn`(대상 프로젝트명)은 실패 화면(권한 회수 등)에서 dashboardContext.projectMemberships가
    // 이미 그 프로젝트를 못 가진 상태일 수 있어(바로 그게 실패 사유) 클릭 시점 값을 실어 보낸다.
    const params = new URLSearchParams({ p: conv.project_id, from: projectId, pn: conv.project_name });
    // 대상-프로젝트: 이 목록은 현재 프로젝트의 대화만 부른다(/api/conversations?project_id=현재) — 현재 p가 곧 대화 자기 프로젝트.
    router.push(flatHref(`/chats/${conv.id}?${params.toString()}`));
  }, [t, router, projectId, flatHref]);

  // story 5031 — the organization the list (and the stored «프로젝트로 걸러 보기») belongs to. A switch of organization on this same, still mounted list (the chats layout mounts ONE list; the switch only pushes `?p=` and refreshes, it does not remount)
  // must ask again and drop the old organization's project choice: a project of the OLD organization asked of the new one answers nothing and would flash.
  // The choice is dropped IN THE RENDER the new organization arrives (React's «adjust state while rendering» — the render re-runs at once, before anything is committed), not in an effect: an effect that clears it would re-render later, and in that gap
  // (a) an answer of the old ask could still pass the stale guard and fill the old rooms, (b) a second ask could carry the old project. Here the effect below only ever sees the cleared choice, so it asks ONCE and the gap does not exist.
  // An organization that is first known LATE (the context was empty at mount) is just recorded — that is the first look, not a switch (the stored choice is then judged by the «not one of the person's projects» effect below, as before).
  const [filterOrgId, setFilterOrgId] = useState(orgId);
  if (orgId && orgId !== filterOrgId) {
    setFilterOrgId(orgId);
    if (filterOrgId && projectFilter) setProjectFilter(''); // the stored copy is removed after the commit (the effect below the storage read) — a render may be thrown away, so it writes nothing outside React
  }

  // 카디르 QA(#4142) 뒤 페드루 그라운딩(2026-09-10 12:34Z) — 에이전트 탭의 project-switch
  // 효과(아래)와 같은 형을 my 탭에도 미러. 예전엔 `fetchConversations`만 재호출해 새 응답이
  // 오기 前까지 우측이 **이전 프로젝트**의 conversations.length를 그대로 단정했다(A 0건→B
  // 있음으로 전환하면 순간 「대화가 없습니다」). 전환 즉시(fetchConversations identity가
  // projectId 변경으로 바뀌는 매 순간) 목록을 비우고 로딩을 세운 뒤 새로 fetch한다.
  // story 5031: `orgId` is a dependency too — the organization-wide ask has the same URL in every organization (the organization rides on the session / X-Org-Id), so nothing else changes when it does.
  // story 5031 — a chosen project that is not one of the person's projects (the same condition as the «not one of the person's projects» effect below): do not ask WITH it — that effect drops it and this one runs again, so no ask carries another organization's project
  // (an organization first known late · a context that shows the new organization before the old choice is gone).
  const filterOutsideMine = Boolean(projectFilter) && projectFilter !== 'none' && projectMemberships.length > 0 && !projectMemberships.some((m) => m.projectId === projectFilter);
  useEffect(() => {
    if (!filterReady || filterOutsideMine) return; // story 4847 — ask once the tab's own filter is read (no first ask for «all» that the stored choice then replaces)
    setConversations([]);
    myWantRef.current = PAGE_LIMIT;
    myHeldRef.current = false;
    setLoading(true);
    void fetchConversations(0, false);
  }, [fetchConversations, filterReady, orgId, filterOutsideMine]);

  // story 4847 (AC1) — the tab's stored filter, read after mount (the storage is not readable while hydrating) and only kept when it still names one of the person's projects.
  useEffect(() => {
    let stored = '';
    try { stored = window.sessionStorage.getItem(CHAT_PROJECT_FILTER_KEY) ?? ''; } catch { /* storage unavailable — «all» */ }
    // the person's project list may not be known at this first moment (the shell fills it in): a project-shaped value is kept then and dropped below once the list says it is not theirs
    // — but not for a person who is KNOWN to have no project (that value is another organization's or a stale one: asking with it would answer nothing and hide the room-start button)
    const known = projectMemberships.length === 0 ? !noProjectAtAll && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stored) : projectMemberships.some((m) => m.projectId === stored);
    if (stored === 'none' || known) setProjectFilter(stored);
    setFilterReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // story 5031 — the stored copy of the choice made in the OLD organization goes when the organization really changes (the state was already cleared in the render); a first look at a late-known organization only records it
  const storedOrgRef = useRef(orgId);
  useEffect(() => {
    if (!orgId) return;
    if (storedOrgRef.current && storedOrgRef.current !== orgId) {
      try { window.sessionStorage.removeItem(CHAT_PROJECT_FILTER_KEY); } catch { /* storage unavailable — nothing was kept */ }
    }
    storedOrgRef.current = orgId;
  }, [orgId]);

  // an older server, and a project is picked after all: the project-only list it can answer
  useEffect(() => {
    if (needsProject && projectId) { setNeedsProject(false); setProjectOnly(true); setLoading(true); setRoomsAreOrgWide(false); } // loading in the same step: no moment of «0 rooms» for the instruction line to land on
  }, [needsProject, projectId, setRoomsAreOrgWide]);

  const handleProjectFilterChange = useCallback((next: string) => {
    setProjectFilter(next);
    try {
      if (next) window.sessionStorage.setItem(CHAT_PROJECT_FILTER_KEY, next);
      else window.sessionStorage.removeItem(CHAT_PROJECT_FILTER_KEY);
    } catch { /* storage unavailable — the choice just does not outlive the page */ }
  }, []);

  // story 4847 — a chosen project that is not (or no longer) one of the person's: back to «all» (e.g. the filter was kept before the project list was known)
  useEffect(() => {
    if (!projectFilter || projectFilter === 'none') return;
    if (projectMemberships.length === 0) { if (noProjectAtAll) handleProjectFilterChange(''); return; } // known to have none: nothing to filter by; merely not told yet: wait
    if (!projectMemberships.some((m) => m.projectId === projectFilter)) handleProjectFilterChange('');
  }, [projectFilter, projectMemberships, noProjectAtAll, handleProjectFilterChange]);

  // story #3831 — compose 값은 목록이 로드된 뒤 딱 한 번만 소비한다(consumedComposeRef) —
  // 안 그러면 목록이 갱신될 때마다(새 메시지 SSE 등) 다시 리다이렉트/모달을 트리거한다.
  // 대화가 있으면 updated_at 최신 1건(가장 최근 대화)으로 보낸다 — API 응답 배열 순서에
  // 기대지 않고 값으로 직접 고른다.
  useEffect(() => {
    if (!composeParam || loading || needsProject || consumedComposeRef.current) return; // with the «pick a project» line up there is no list to route to yet
    // story 5043 (C10): a hand-over belongs to the LIST page (`/chats?compose=…`, where nobody has chosen a room). When the address is already a ROOM that carries `compose=` (a shared compose link; the desktop app's picked-element
    // draft; a room that took the line before) this list — drawn beside the room — must not hand the line over AGAIN once its own data comes in: the second hand-over put a fresh note id in the address, the room's key changed with it,
    // the room was made anew (the sent draft seeded into the box again, the send token forgotten: pressing Send again made a second copy — the live walk, dev, 2026-11-28). The room reads its own `compose=` (the chats page). (The path is read from the window, not from a hook: the flat-link hook's own note says why — hundreds of tests partly mock next/navigation.)
    if (typeof window !== 'undefined' && /\/chats\/[^/?#]+/.test(window.location.pathname)) return;
    // story 4847 — the instruction line came from the current project's «오늘»: it goes to that project's latest room (the list now holds every project's)
    const pool = projectId ? conversations.filter((c) => c.project_id === undefined || c.project_id === projectId) : conversations;
    // no room to route to and no window that can make one (no project of one's own, on a server not known to allow a room without one — e.g. the read failed): keep the line, a later answer may allow it
    if (pool.length === 0 && noProjectAtAll && !roomsAreOrgWide) return;
    consumedComposeRef.current = true;
    if (pool.length > 0) {
      const mostRecent = pool.reduce((a, b) => (a.updated_at > b.updated_at ? a : b));
      // 대상-프로젝트: 이 목록은 현재 프로젝트의 대화만 부른다(/api/conversations?project_id=현재) — 현재 p가 곧 대화 자기 프로젝트.
      // story 4906 — the line was moved here without being sent (the person has no single agent DM to send to, «no receiver invented» · 3831): `composeNote=<id>` makes the room say so above its input.
      // The id is THIS hand-over's own (a time token + a random tail, so two hand-overs never share one): the room remembers «that note is done» per id, so a reload of the same URL stays quiet while a later hand-over of the same text into the same room is new.
      router.replace(flatHref(`/chats/${mostRecent.id}?compose=${encodeURIComponent(composeParam)}&composeNote=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`));
    } else {
      setShowModal(true);
    }
  }, [composeParam, loading, needsProject, noProjectAtAll, roomsAreOrgWide, conversations, projectId, router, setShowModal, flatHref]);

  // perf(17960f86): agent 탭("전체/에이전트", include_agent_conversations=true)은 비기본 탭이라
  // mount 시 eager fetch(측정 ~663ms 낭비) 하지 않고, 사용자가 탭을 처음 열 때 1회만 lazy 로드.
  const loadAgentConversationsOnce = useCallback(() => {
    if (agentLoadedRef.current) return;
    agentLoadedRef.current = true;
    void fetchAllConversations(0, false);
  }, [fetchAllConversations]);

  // 프로젝트 전환 시 agent 탭 stale 방지(RC): ref-guard 가 re-render 에 안 리셋되므로 projectId 변경마다
  // 명시 리셋 + agent 리스트 클리어. 이미 열려있던 탭이면 새 프로젝트로 재로드(기존 자동 refetch 동작 보존),
  // 한 번도 안 연 탭이면 lazy 유지. 마운트(첫 projectId)엔 wasLoaded=false 라 무fetch.
  useEffect(() => {
    const wasLoaded = agentLoadedRef.current;
    agentLoadedRef.current = false;
    setAllConversations([]);
    agentWantRef.current = PAGE_LIMIT;
    agentHeldRef.current = false;
    setAgentOffset(0);
    setAgentTotal(0);
    // story #3788(B-③ 후속) — 재로드 직전에만 agentLoading을 되돌린다(clear 직후의 순간
    // length===0을 「진짜 0건」으로 우측이 오독하지 않게 — 위 conversations 클리어와 같은 축).
    if (wasLoaded) { setAgentLoading(true); loadAgentConversationsOnce(); }
  }, [projectId, loadAgentConversationsOnce]);

  // story 4903 — the «window» in which the list is being asked for again because of a delete, as TWO generation numbers (not a flag): a delete — or, while the window is open, a new message — raises the DIRTY
  // generation; a refetch holds the dirty generation it started with and, however it ends (an answer · a failure · dropped for a newer ask), raises the APPLIED generation to max(applied, held). The window is
  // open while dirty > applied: an ask pushed aside by a newer one ends with a LOWER generation and closes nothing; whichever path ends the newest ask closes it, by the same one line.
  const dirtyGenRef = useRef(0);
  const appliedGenRef = useRef(0);
  const dirtyRoomsRef = useRef<Set<string>>(new Set()); // the rooms a delete touched while the window was open (a second delete of the same room is then a «hit» although the row no longer holds that message)
  const windowOpen = () => dirtyGenRef.current > appliedGenRef.current;
  const askListsAfterDirty = useCallback(() => {
    const held = dirtyGenRef.current;
    const asks: Array<Promise<unknown>> = [fetchConversations(0, false)];
    if (agentLoadedRef.current) asks.push(fetchAllConversations(0, false));
    void Promise.allSettled(asks).then(() => {
      appliedGenRef.current = Math.max(appliedGenRef.current, held);
      if (!windowOpen()) dirtyRoomsRef.current.clear();
    });
  }, [fetchConversations, fetchAllConversations]);
  const markDirtyAndAsk = useCallback((room?: string) => {
    dirtyGenRef.current += 1;
    if (room) dirtyRoomsRef.current.add(room);
    askListsAfterDirty();
  }, [askListsAfterDirty]);
  const handleConversationMessage = useCallback((payload: { conversation_id?: string; content?: string; created_at?: string } & Record<string, unknown>) => {
    setConversations((prev) => applyConversationMessageUpdate(prev, payload, () => void fetchConversations(0, false), currentTeamMemberId));
    // agent 탭을 아직 안 연 상태에선 allConversations 를 reactive 로드하지 않는다(lazy 유지) —
    // 탭 첫 활성화 시 loadAgentConversationsOnce 가 최신본을 받으므로 누락 없음.
    if (agentLoadedRef.current) {
      setAllConversations((prev) => applyConversationMessageUpdate(prev, payload, () => void fetchAllConversations(0, false), currentTeamMemberId));
    }
    // story 4903 (codex on 5664) — a message that arrives while the window is open would be overwritten by the (older) answer on its way: ask once more, the newest ask wins
    if (windowOpen()) markDirtyAndAsk();
  }, [fetchConversations, fetchAllConversations, currentTeamMemberId, markDirtyAndAsk]);

  // story #1977(트랙B): 다른 탭/기기에서 mark-read → conversation.read SSE(#1976, 본인 타
  // 커넥션 전파)로 이 목록이 열려있는 동안에도 unread 배지가 즉시 서버 truth로 자가정정.
  // story 4887 — a message deleted on THIS screen (the room or its thread) that is a room's latest message: blank its preview now, as the server's refetch would (content «» · no attachment flag · no event card) — it kept showing the deleted text until the next refetch
  // story 4903 — …and then the list asks the server again: the preview is the newest message that is STILL THERE (the server skips the deleted one and sends it with its id), «메시지 없음» only when none is left.
  // Matched by the message id when both sides have one (else by the moment); a delete of a message that is not a room's latest changes nothing and asks nothing.
  const listsRef = useRef<{ projectRooms: ConversationItem[]; allRooms: ConversationItem[] }>({ projectRooms: [], allRooms: [] });
  useLayoutEffect(() => { listsRef.current = { projectRooms: conversations, allRooms: allConversations }; }, [conversations, allConversations]);
  useEffect(() => onChatMessageDeleted((deleted) => {
    const { conversationId } = deleted;
    const { projectRooms, allRooms } = listsRef.current;
    const isLatest = (c: ConversationItem) => c.id === conversationId && Boolean(c.latest_message) && isDeletedLatest(c.latest_message!, deleted);
    const hit = [...projectRooms, ...allRooms].some(isLatest) || (windowOpen() && dirtyRoomsRef.current.has(conversationId));
    if (!hit) return;
    const blank = (list: ConversationItem[]) => list.map((c) => (
      isLatest(c)
        ? { ...c, latest_message: { ...(c.latest_message!.id ? { id: c.latest_message!.id } : {}), content: '', created_at: c.latest_message!.created_at, event: null } }
        : c
    ));
    setConversations(blank);
    setAllConversations(blank);
    markDirtyAndAsk(conversationId);
  }), [markDirtyAndAsk]);

  // story 4903 AC3 — a list response that was already in flight when the delete frame arrived must not bring the preview back: what is known to be deleted stays blank, re-applied after every change
  // of the lists (before paint; the same list comes back when nothing changes, so it never loops)
  useLayoutEffect(() => {
    setConversations(blankKnownDeletedPreviews);
    setAllConversations(blankKnownDeletedPreviews);
  }, [conversations, allConversations]);

  const handleConversationRead = useCallback((payload: SseConversationReadPayload) => {
    const applyRead = (list: ConversationItem[]) =>
      list.map((c) => (c.id === payload.conversation_id ? { ...c, unread_count: payload.unread_count } : c));
    setConversations(applyRead);
    if (agentLoadedRef.current) setAllConversations(applyRead);
  }, []);

  // story #1978(트랙C) — SSE 드롭 후 놓친 conversation.message_created는 이 목록에 영영
  // 반영 안 됐다(handleConversationMessage는 살아있는 이벤트에만 반응). chat-view.tsx의
  // handleReconnect(fetchMessages 재호출)와 동형 — "재연결됐다"는 신호를 받으면 목록을
  // 통째로 다시 가져와 서버 truth로 백필한다. agent 탭은 이미 연 적 있을 때만(lazy 유지 원칙,
  // loadAgentConversationsOnce와 동일 가드).
  // story #3081 — SSE onReconnect(연결 자체의 재연결)와 아래 visibility/focus 리스너가
  // 근접 시점에 겹쳐 부르면(예: 짧은 네트워크 끊김 직후 탭 포커스 복귀) 같은 재fetch가
  // 중복 실행된다. 결과 자체는 idempotent라 데이터 오염은 없지만 불필요한 API 처칭을
  // 억제한다.
  // story 5157 — the three triggers (reconnect · poll · window back) share ONE gate: the list is read at most once per LIST_REFRESH_MIN_INTERVAL_MS, extra asks are folded into a single read at
  // the end of that window (see list-refresh-gate.ts). It replaces the 1 s drop that only folded asks of the same moment — a stream cut and reopened every few seconds read the list on every reopening.
  const readListAgain = useCallback(async () => {
    const ok = await fetchConversations(0, false);
    if (agentLoadedRef.current) void fetchAllConversations(0, false);
    return ok;
  }, [fetchConversations, fetchAllConversations]);
  const readListAgainRef = useRef(readListAgain);
  useEffect(() => { readListAgainRef.current = readListAgain; }, [readListAgain]);
  const listRefreshGate = useMemo(() => createListRefreshGate(() => readListAgainRef.current()), []);
  useEffect(() => () => listRefreshGate.cancel(), [listRefreshGate]);
  const handleReconnect = useCallback(() => { void listRefreshGate.request(); }, [listRefreshGate]);

  // story #3621 AC1 — connected가 끊긴 채 threshold 이상 머물면 목록을 폴링으로
  // 갱신한다(handleReconnect와 같은 재조회 대상 · 같은 gate). 접힌 요청은 «답함»(true)이라 폴링 간격이 늘지 않는다.
  const handlePoll = useCallback(() => listRefreshGate.request(), [listRefreshGate]);

  const { connected, polling } = useChatSse({
    onConversationMessage: handleConversationMessage,
    onSentHere: handleConversationMessage, // story #4442 — this tab's own sends (my message: up, never unread)
    onConversationRead: handleConversationRead,
    onReconnect: handleReconnect,
    onPoll: handlePoll,
  });
  // story #3621 AC3 — chat-view.tsx의 끊김 배너와 같은 낱말·같은 2s 지연(그 파일 §2987
  // 주석 참고). 목록 뷰엔 이 표시 자체가 없었다.
  const [showDisconnectedBanner, setShowDisconnectedBanner] = useState(false);
  useEffect(() => {
    if (connected) { setShowDisconnectedBanner(false); return; }
    const timer = setTimeout(() => setShowDisconnectedBanner(true), 2000);
    return () => clearTimeout(timer);
  }, [connected]);


  // story #1978(트랙C) — onReconnect(SSE 커넥션 자체의 재연결)와는 다른 축: 탭이 백그라운드에
  // 있는 동안엔 SSE가 안 끊겨도(브라우저가 살려둘 수 있음) 목록이 갱신 안 됐을 수 있다.
  // use-chat-unread-total.ts와 동일 패턴(document.visibilitychange, !document.hidden에서만).
  // story #3081 — 데스크톱 셸(창은 계속 visible)에서 OS 포커스만 잃었다 되찾는 경우
  // visibilitychange는 안 fire하므로 window.focus를 같은 핸들러에 추가 배선한다.
  // story #4263 AC2 — 단, SSE가 살아 있으면(mux.isAlive · 4252와 같은 판정 · 백그라운드 동안에도 message_created가 들어와 목록을 따라갔다)
  // 포커스 재조회를 생략한다. 죽었거나 끊겼던 뒤엔 재조회(정확성 우선 · 재연결은 onReconnect가 따로 백필).
  const mux = useSseMultiplexerContext();
  const muxRef = useRef(mux);
  useEffect(() => { muxRef.current = mux; }, [mux]);
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) return;
      if (muxRef.current?.isAlive()) return;
      handleReconnect();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
    };
  }, [handleReconnect]);

  // story #3196 ② — 생성 직후 좌측 리스트가 자기 자신을 다시 안 물어봐 "대화가 없습니다"
  // 옆에서 새 대화가 진행되는 상태였다(리로드해야 정상). 페이지 이동만 하고 리스트 state
  // 는 그대로 뒀던 것 — fetchConversations(0, false)는 이미 목록 최신화에 쓰이는 그 함수
  // 그대로(발명 0, handleReconnect/새 메시지 수신 시와 동일 재조회).
  const handleCreated = (conversationId: string) => {
    setShowModal(false);
    // story #3831 — 「오늘」에서 넘어온 지시 한 줄이 있으면(0건 대화라 새 대화 모달을
    // 거친 경우) 그 새 대화의 컴포저에도 같은 기전으로 싣는다.
    router.push(
      // 대상-프로젝트: 이 목록은 현재 프로젝트의 대화만 부른다(/api/conversations?project_id=현재) — 현재 p가 곧 대화 자기 프로젝트.
      composeParam ? flatHref(`/chats/${conversationId}?compose=${encodeURIComponent(composeParam)}`) : flatHref(`/chats/${conversationId}`),
    );
    void fetchConversations(0, false);
  };

  // story 5032 (C2 · PO 11-26): a row carries NO project line — to a person a project is a channel (the first group, named by the project) and a room's own project is said once, as the chip in the room's head. (story 4847's per-row project name moved there.)

  const myConvIds = new Set(conversations.map((c) => c.id));
  const agentOnlyConvs = allConversations.filter((c) => !myConvIds.has(c.id));

  // 카디르 QA(#4139, 772f755e9 재현) — 세션 中 role이 admin/owner→member로 하향되면(리마운트
  // 없이 me.role만 갱신) Tabs 자체는 isAdminOrOwner 가드로 사라지는데, activeList state는
  // 'agent'에 남아 있어 안 보이는 탭의 count를 아웃렛에 계속 공급했다(왼쪽 「대화가
  // 없습니다」·오른쪽 「선택하면…」 모순 재발). 처방 둘 다: ①isAgent 판정 자체에
  // isAdminOrOwner를 게이트 ②isAdminOrOwner가 꺼지는 전환에서 activeList를 'my'로 리셋.
  useEffect(() => {
    if (!isAdminOrOwner) {
      setActiveList('my');
      // story 4847 — the agents view is gone with the tab: what it was told (a refusal) and that it was read must not outlive it, or the same person getting the tab back would see the old refusal without a new ask
      agentLoadedRef.current = false;
      setAgentForbidden(false);
    }
  }, [isAdminOrOwner]);

  // story #3790(유나 定) — 재시도는 항상 append=false(전체 재조회)로 부른다. 시작 시
  // 해당 loading을 명시적으로 다시 세운다 — 실패 뒤엔 보여줄 게 없으므로 "지금 로딩
  // 中"이 맞다(재요청마다 무조건 세우는 게 아니라 실패 복구라는 특정 계기에서만).
  const retryMyConversations = useCallback(() => {
    setLoading(true);
    void fetchConversations(0, false);
  }, [fetchConversations]);

  const retryAgentConversations = useCallback(() => {
    setAgentLoading(true);
    void fetchAllConversations(0, false);
  }, [fetchAllConversations]);

  const retryActiveList = useCallback(() => {
    if (isAdminOrOwner && activeList === 'agent') retryAgentConversations();
    else retryMyConversations();
  }, [isAdminOrOwner, activeList, retryMyConversations, retryAgentConversations]);

  // story #3788(B-③ 후속, 페드루 그라운딩 2026-09-10 10:43Z) — «보이는 목록»만 센다. my
  // 탭 0건이어도 사용자가 지금 에이전트 탭을 보고 있고 거기 N건이 있으면 우측 outlet이
  // 「대화가 없습니다」를 말하면 안 된다(카드가 원래 잡던 모순이 탭 하나 옆으로 옮겨 앉는
  // 사례) — activeList로 어느 탭의 loading/count를 밀지 가른다.
  // story #3790 후속 — 같은 원칙을 실패 축에도 적용한다: conversationsLoadError도 활성
  // 탭 것만 민다(로딩·실패·0건 판단 순서는 이 값을 읽는 쪽 — chats/page.tsx — 이 가른다).
  useEffect(() => {
    const isAgent = isAdminOrOwner && activeList === 'agent';
    chatRail?.setActiveList(isAgent ? 'agent' : 'my');
    chatRail?.setConversationsLoading(isAgent ? agentLoading : loading);
    chatRail?.setConversationCount(isAgent ? agentOnlyConvs.length : conversations.length);
    chatRail?.setConversationsLoadError(isAgent ? agentLoadError : loadError);
    chatRail?.setRetryConversations(retryActiveList);
  }, [
    chatRail, isAdminOrOwner, activeList, loading, agentLoading, conversations.length, agentOnlyConvs.length,
    loadError, agentLoadError, retryActiveList,
  ]);

  // story #5215 — no channel among the rooms loaded so far, and more rooms are left: neither «no channel yet» nor «0» is known to be true
  const channelsUnknown = grouped.channels.length === 0 && conversations.length < myTotal;
  // story 5032 (C2): the «채널» head with «+ 새 채널» — drawn with the groups and, when there is no room at all, above the empty state (a person with nothing yet can still start the first channel)
  const channelsHeader = (
    <SectionHeader
      level={3}
      title={<span id="chat-list-channels-h">{t('channelsSection')}</span>}
      count={channelsUnknown ? undefined : <span className="text-ds-mono-md tabular-nums text-ds-ink-3" data-testid="chat-list-channels-count">{grouped.channels.length}</span>}
      trailing={canStartRoom ? <IconButton icon="add" label={t('newChannel')} data-testid="chat-list-new-channel" onClick={() => setChannelDialogOpen(true)} /> : undefined}
    />
  );

  const myListContent = loading ? (
    <ChatListSkeleton label={tc('loading')} />
  ) : loadError ? (
    // story #3790(유나 定) — 오른쪽 outlet이 실패 배너로 갈라졌는데 이 레일이 「대화가
    // 없습니다」(0건)로 남으면 한 화면이 두 말을 하는 자리가 그대로 남는다(docs
    // indexLoadError와 같은 형 — 같은 키를 좌우가 공유). 폭이 좁아 Alert 대신 한 줄 +
    // 텍스트 재시도.
    // story 5048 ⑤-⑨: the ONE error of a failed list = the ds ErrorState (role=alert · retry = the ds secondary press, 44 on a phone). The outlet beside it is an empty state with no retry and no sentence (chats/page.tsx) — one failure, one voice, one press.
    <ErrorState title={t('conversationsLoadFailed')} onRetry={retryMyConversations} data-testid="chat-list-load-error" />
  ) : conversations.length === 0 ? (
    // story 4847 — a person with no project AND no room read has nothing to look at and nowhere to start one: say what to do next (the line the layout used to stop on).
    // A person with no project but rooms never gets here — they see their rooms. On an org-wide server a room can be made with no project, so there is somewhere to start: the ordinary empty state.
    noProjectAtAll && !roomsAreOrgWide ? (
      <div className="flex h-full items-center justify-center px-6 text-center" data-testid="chats-no-project">
        {projectsFailed ? <ProjectsLoadFailed t={t} /> : <p className="text-sm text-muted-foreground">{t('noProjectYet')}</p>}
      </div>
    ) : (
      <div className="flex h-full flex-col">
        <section aria-labelledby="chat-list-channels-h" data-testid="chat-list-channels">{channelsHeader}</section>
        <div className="flex flex-1 items-center justify-center">
          {chatOnly ? <EmptyState title={t('chatOnlyNoRooms')} className="w-full max-w-xs" /> : <ChatListEmptyState />}
        </div>
      </div>
    )
  ) : (
    <div className="space-y-1" onKeyDown={moveBetweenRooms}>
      {/* story 5032 (C2) — TWO groups: the projects' channels (named by the project · «+ 새 채널» = a new project), then the one-to-one / group rooms. The server marks a channel `is_project_channel`; a room it does not mark (an older server too) stays in the second group in the server's order. */}
      <section aria-labelledby="chat-list-channels-h" data-testid="chat-list-channels">
        {channelsHeader}
        {channelsUnknown ? null : grouped.channels.length === 0 ? <p className="px-4 py-2 text-ds-small text-ds-ink-3" data-testid="chat-list-channels-empty">{t('channelsEmpty')}</p> : grouped.channels.map((conv) => (
          <ConversationRow key={conv.id} conv={conv} currentMemberId={currentTeamMemberId} onContextMenu={openRowMenu} domainLabels={domainLabels} eventDefinitionName={eventDefinitionName} onClick={() => router.push(flatHref(`/chats/${conv.id}`) /* 대상-프로젝트: 이 목록은 현재 프로젝트의 대화만 부른다(/api/conversations?project_id=현재) — 현재 p가 곧 대화 자기 프로젝트. */)} />
        ))}
      </section>
      <section aria-labelledby="chat-list-rooms-h" data-testid="chat-list-room-group">
        <SectionHeader
          level={3}
          title={<span id="chat-list-rooms-h">{t('roomsSection')}</span>}
          count={<span className="text-ds-mono-md tabular-nums text-ds-ink-3" data-testid="chat-list-rooms-count">{grouped.rooms.length}</span>}
        />
        {grouped.rooms.map((conv) => (
          <ConversationRow key={conv.id} conv={conv} currentMemberId={currentTeamMemberId} onContextMenu={openRowMenu} domainLabels={domainLabels} eventDefinitionName={eventDefinitionName} onClick={() => router.push(flatHref(`/chats/${conv.id}`) /* 대상-프로젝트: 이 목록은 현재 프로젝트의 대화만 부른다(/api/conversations?project_id=현재) — 현재 p가 곧 대화 자기 프로젝트. */)} />
        ))}
      </section>      {conversations.length < myTotal && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => { setLoadingMore(true); void fetchConversations(myOffset, true); }}
          disabled={loadingMore}
          className="h-auto w-full rounded-lg py-2 text-ds-body font-normal text-muted-foreground transition hover:text-foreground disabled:opacity-50"
        >
          {loadingMore ? (
            tc('loading')
          ) : (
            <span className="inline-flex items-center gap-1.5">
              {tc('loadMore')}
              <CountBadge count={myTotal - conversations.length} />
            </span>
          )}
        </Button>
      )}
    </div>
  );

  // story #2168 PR-② AC② — 현재 목록 **아래** 구분 섹션(현재 목록 골격은 안 건드림). 비어 있으면
  // 조용히 안 보인다 — "몰랐다"(완전 분리)도 "경계 흐림"(섞음)도 아닌 세 번째 선택.
  const outsideProjectSection = outsideProjectConvs.length > 0 && (
    <div className="mt-4 border-t border-border pt-4">
      <p className="mb-1 px-3 text-editorial-meta font-medium text-muted-foreground">
        {t('otherProjectsSection')}
      </p>
      {outsideProjectConvs.map((conv) => (
        <OutsideProjectRow key={conv.id} conv={conv} currentMemberId={currentTeamMemberId} onClick={() => handleOutsideProjectClick(conv)} />
      ))}
    </div>
  );

  const myConversationList = (
    <>
      {myListContent}
      {outsideProjectSection}
    </>
  );

  const agentConversationList = agentLoading ? (
    // story #3790 — 이 탭은 여태 loading 갈래가 없어 첫 로드 中에도 0건 문구가 잠깐
    // 스쳤다(my 탭과 형을 맞춘다, 실패 축 신설과 같은 정리 범위).
    <ChatListSkeleton label={tc('loading')} />
  ) : agentForbidden ? (
    <div className="px-2 py-4" data-testid="agent-chats-admin-only">
      <p className="text-xs text-muted-foreground">{t('agentChatsAdminOnly')}</p>
    </div>
  ) : agentLoadError ? (
    <ErrorState title={t('conversationsLoadFailed')} onRetry={retryAgentConversations} data-testid="chat-list-load-error" />
  ) : agentOnlyConvs.length === 0 ? (
    <div className="flex h-full items-center justify-center">
      <EmptyState title={t('noAgentConversations')} className="w-full max-w-xs" />
    </div>
  ) : (
    <div onKeyDown={moveBetweenRooms}>
      <p className="mb-1 px-3 text-editorial-meta font-medium text-muted-foreground">
        {t('agentSection')}
      </p>
      {agentOnlyConvs.map((conv) => (
        <ConversationRow key={conv.id} conv={conv} currentMemberId={currentTeamMemberId} onContextMenu={openRowMenu} isAgentConv domainLabels={domainLabels} eventDefinitionName={eventDefinitionName} onClick={() => router.push(flatHref(`/chats/${conv.id}`) /* 대상-프로젝트: 이 목록은 현재 프로젝트의 대화만 부른다(/api/conversations?project_id=현재) — 현재 p가 곧 대화 자기 프로젝트. */)} />
      ))}
      {allConversations.length < agentTotal && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => void fetchAllConversations(agentOffset, true)}
          className="h-auto w-full rounded-lg py-2 text-ds-body font-normal text-muted-foreground transition hover:text-foreground"
        >
          <span className="inline-flex items-center gap-1.5">
            {tc('loadMore')}
            <CountBadge count={agentTotal - allConversations.length} />
          </span>
        </Button>
      )}
    </div>
  );

  if (needsProject) {
    return (
      <>
        {/* the overlay rail is labelled by this id — the fallback keeps the name (codex round 1); outside the box so the box's own words stay exactly the instruction */}
        {headingLevel === 2 ? <h2 id="chat-rail-heading" className="sr-only">{t('title')}</h2> : <h1 id="chat-rail-heading" className="sr-only">{t('title')}</h1>}
        <div className="flex h-64 items-center justify-center px-6 text-center" data-testid="chats-no-project">
          {projectsFailed ? <ProjectsLoadFailed t={t} /> : <p className="text-sm text-muted-foreground">{projectMemberships.length === 0 ? t('noProjectYet') : t('pickProject')}</p>}
        </div>
      </>
    );
  }

  // the list head: the count of the list that is SHOWN (the same number the rail context lifts for the outlet), a switch between the two lists, and the narrowing chip
  const headCount = isAdminOrOwner && activeList === 'agent' ? agentOnlyConvs.length : conversations.length;
  const selectList = (v: 'my' | 'agent') => {
    if (v === 'agent') loadAgentConversationsOnce();
    setActiveList(v);
  };
  const filteredProjectName = projectFilter && projectFilter !== 'none' ? projectMemberships.find((m) => m.projectId === projectFilter)?.projectName ?? null : null;
  const activeFilterLabel = isAdminOrOwner && activeList === 'agent'
    ? t('agentChatsTab')
    : projectFilter === 'none' ? t('roomNoProject') : filteredProjectName;
  const clearListFilter = () => {
    if (activeList === 'agent') setActiveList('my');
    else handleProjectFilterChange('');
  };

  return (
    <div className="flex h-full flex-col">
      {/* story #3621 AC3(유나 CHANGES, 단일화) — ConnectionLostBanner(connection-
          lost-banner.tsx) 참고. 배너(2s)·폴링 시작(10s) 사이 8초 구간에도 새로고침
          버튼을 항상 같이 그린다(조치 수단 0인 구간 제거). */}
      {showDisconnectedBanner && (
        <ConnectionLostBanner polling={polling} onRefresh={handlePoll} />
      )}
      {/* story #3177(S3a)+#3178(S3b) — chat 구심점 최상단 고정 「지금」 스트립+pulse 카드
          (대화 스크롤과 분리, 훑기 밀도 보존). Tabs 밖에 둔다 — my/agent 탭 전환과 무관하게
          항상 상단 고정. AC2 합산 불변식(#3178) — expandedSurface 하나로 둘 중 최대 1개만
          펼쳐지게 끌어올린다(하나를 펼치면 다른 하나는 자동 접힘). */}
      {/* story 4887 (UI-4 screen PR · the approved layout) — the list head is ONE line: «대화 N» + «+» (a new room) + «⋯». Everything that used to sit above the rooms and eat ~230 px —
          the «지금» strip and the project card, the project filter, the «내 대화 / 에이전트 대화» tabs — lives in the «⋯» popover now (none is removed); a narrowing that is ON shows as one chip under the head so it is never forgotten. */}
      <div className="@container flex flex-shrink-0 items-center gap-2 border-b border-ds-line px-4 py-1" data-testid="chat-list-head">
        {/* one h1 per page: the list owns it on /chats only; beside an open room the room head owns it and this is an h2 (codex round 1) */}
        {headingLevel === 2 ? <h2 id="chat-rail-heading" className="shrink-0 whitespace-nowrap text-ds-body font-semibold text-ds-ink">{t('title')}</h2> : <h1 id="chat-rail-heading" className="shrink-0 whitespace-nowrap text-ds-body font-semibold text-ds-ink">{t('title')}</h1>}
        <span className="shrink-0 text-ds-mono-md tabular-nums text-ds-ink-3" data-testid="chat-list-count">{headCount}</span>
        <div className="ml-auto flex items-center gap-1">
          {/* story 5161 — the «에이전트 N» button (the person's choice of place) and the window it opens */}
          {chatOnly ? null : <AgentsEntry />}
          {canStartRoom ? <IconButton icon="add" label={t('newConversation')} data-testid="chat-list-new" onClick={() => setShowModal(true)} /> : null}
          {chatOnly ? null : <Popover>
            <PopoverTrigger render={<IconButton icon="more_horiz" label={t('listOptions')} data-testid="chat-list-options" />} />
            <PopoverContent align="end" aria-label={t('listOptions')} className="flex w-80 flex-col gap-3 p-3">
              {/* story #3177 · #3178 — the «지금» strip and the project card (one of the two open at a time) */}
              <div className="flex flex-col gap-2" data-testid="chat-list-now">
                <NowStrip
                  expanded={expandedSurface === 'strip'}
                  onExpandedChange={(v) => setExpandedSurface(v ? 'strip' : null)}
                />
                <PulseCard
                  expanded={expandedSurface === 'pulse'}
                  onExpandedChange={(v) => setExpandedSurface(v ? 'pulse' : null)}
                />
              </div>
              {/* story 4847 (AC1) — 프로젝트로 걸러 보기: the organization's rooms are all here; this narrows them to one project's (or to the ones with none) without moving the person */}
              {!projectOnly && projectMemberships.length > 1 && activeList === 'my' ? (
                <div className="flex flex-col gap-1">
                  <label htmlFor="chat-list-project-filter" className="text-ds-small font-semibold text-ds-ink-2">{t('projectFilterLabel')}</label>
                  <Select
                    id="chat-list-project-filter"
                    aria-label={t('projectFilterLabel')}
                    data-testid="project-filter"
                    value={projectFilter}
                    onChange={(e) => handleProjectFilterChange(e.target.value)}
                  >
                    <option value="">{t('projectFilterAll')}</option>
                    {projectMemberships.map((m) => (
                      <option key={m.projectId} value={m.projectId}>{m.projectName}</option>
                    ))}
                    <option value="none">{t('roomNoProject')}</option>
                  </Select>
                </div>
              ) : null}
              {/* an organization owner / admin also reads the agents' rooms: the two lists are one switch */}
              {isAdminOrOwner ? (
                <div role="group" aria-label={t('title')} className="flex gap-1" data-testid="chat-list-tabs">
                  <DsButton type="button" variant={activeList === 'my' ? 'primary' : 'secondary'} aria-pressed={activeList === 'my'} onClick={() => selectList('my')}>{t('myChatsTab')}</DsButton>
                  <DsButton type="button" variant={activeList === 'agent' ? 'primary' : 'secondary'} aria-pressed={activeList === 'agent'} onClick={() => selectList('agent')}>{t('agentChatsTab')}</DsButton>
                </div>
              ) : null}
            </PopoverContent>
          </Popover>}
        </div>
      </div>
      {activeFilterLabel ? (
        <div className="flex flex-shrink-0 items-center gap-1.5 border-b border-ds-line px-4 py-1.5" data-testid="chat-list-active-filter">
          <span className="min-w-0 truncate text-ds-small text-ds-ink-2">{activeFilterLabel}</span>
          <IconButton icon="close" label={t('clearListFilter')} className="ml-auto" onClick={clearListFilter} />
        </div>
      ) : null}
      <div className="flex-1 overflow-y-auto px-2 py-2" data-testid="chat-list-rooms">
        {isAdminOrOwner && activeList === 'agent' ? agentConversationList : myConversationList}
      </div>

      {rowMenu && menuRoom && (
        <RoomRowContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          muted={menuRoom.muted ?? false}
          onToggleMute={() => void toggleRoomMute(menuRoom)}
          onOpenSettings={() => { openingSettingsRef.current = true; setContractId(menuRoom.id); }}
          onClose={() => {
            setRowMenu(null);
            if (openingSettingsRef.current) { openingSettingsRef.current = false; return; } // the settings window takes the focus (and gives it back to the row when it closes)
            queueMicrotask(() => rowFocusRef.current?.focus());
          }}
        />
      )}
      {contractRoom && (
        <DeliveryContractModal
          conversationId={contractRoom.id}
          conversationType={contractRoom.type}
          freeResponse={contractRoom.free_response ?? false}
          onClose={() => setContractId(null)}
          returnFocusRef={rowFocusRef}
          onFreeResponseChange={(next) => patchRoom(contractRoom.id, { free_response: next })}
        />
      )}

      {showModal && (
        <NewConversationModal
          projectId={projectFilter ? projectFilter : projectId}
          allowNoProject={roomsAreOrgWide}
          onClose={() => setShowModal(false)}
          onCreated={handleCreated}
        />
      )}
      {channelDialogOpen ? <NewChannelDialogHost onClose={closeChannelDialog} /> : null}
    </div>
  );
}
