'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Pencil } from 'lucide-react';
import { Icon } from '@/components/ds/icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { RoomHead, RoomBarTitle } from '@/components/chat/room-head';
import { TopBarSlot } from '@/components/nav/top-bar-slot';
import { useIsBelowLg, useWidthClass } from '@/hooks/use-mobile';
import { StatusLabel } from '@/components/ds/status-label';
import { AgentSessionStrip } from '@/components/chat/agent-session-strip';
import { AgentRecordsSheet } from '@/components/chat/agent-records-sheet';
import { useRecordsShell } from '@/components/chat/use-records-shell';
import { AgentsPausedBand, type AgentsPausedState } from '@/components/chat/agents-paused-band';
import { ChatView } from '@/components/chat/chat-view';
import type { PresenceStatus } from '@/components/chat/presence-dot';

// the one word an agent's chip carries (the keys the presence dot already speaks with)
const PRESENCE_WORD: Record<PresenceStatus, string> = { online: 'presenceOnline', idle: 'presenceIdle', offline: 'presenceOffline' };
import { AddParticipantModal } from '@/components/chat/add-participant-modal';
import { DeliveryContractModal } from '@/components/chat/delivery-contract-modal';
import { ChannelSettingsModal } from '@/components/chat/channel-settings-modal';
import { IconButton } from '@/components/ds/icon-button';
import { ROOM_MUTED_EVENT } from '@/components/chat/room-muted-event';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { RoomProjectAsk } from '@/components/chat/room-project-ask';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { Avatar } from '@/components/shared/avatar';
import { useDashboardContext } from '../../../dashboard/dashboard-shell';
import { useSyntheticParentTabHistory } from '@/hooks/use-synthetic-parent-tab-history';

import { fetchWithAuth } from '@/lib/db/client';
import { useChatOnlyScreen } from '@/lib/chat-only-screen';
import { CHAT_API_PREFIX } from '@/lib/chat-api-prefix';
import { participantDisplayLabel } from '@/lib/member-display';
import { useFlatHref } from '@/hooks/use-flat-href';
import { isImeComposing } from '@/lib/ime-composition';

interface Participant {
  member_id: string;
  name: string | null;
  avatar_url?: string | null;
  type?: string;
  // S8b: list participants 직렬화에 runtime_type 노출(미머지 시 필드 부재=undefined → #2 경고 미표시 graceful).
  runtime_type?: string | null;
  // story #3194 — 미연결 배너 판별용(아래 fetchPresence가 채움). conversation 응답 자체엔
  // 없는 필드라 항상 undefined로 시작 — merge된 값만 ChatView에 내려간다(mutate 아님).
  verified?: boolean | null;
  // story #3758(9번째, PO 決) — name=null이 「실존·표시명 없음」인지 「orphan(해소 실패)」
  // 인지 가르는 비트(conversations.py `_fetch_conversation_participants`가 채움). optional
  // — BE 기본값(True)과 짝 맞춰 필드 자체가 없으면 "실존"으로 읽는다(participantDisplayLabel).
  resolved?: boolean;
  // story #4752 — the account was deleted and anonymized (name stays null): shown as «탈퇴한 사용자 / Deleted user» by participantDisplayLabel.
  departed?: boolean;
}

interface ConversationMeta {
  title: string | null;
  type: 'dm' | 'group';
  participants: Participant[];
  // per-대화 알림 mute (270c87e6). conversation list/detail 응답의 caller `muted`
  // (#1427에서 노출)로 벨 초기 상태를 그린다. 부재 시 false로 graceful(하위호환).
  muted: boolean;
  // story #1977(트랙B): #1976 read state 계약 — caller last_read_at. ChatView의 "여기부터
  // 안읽음" 마커 경계로 소비(진입 시점 값만 필요, 마커는 이 화면 방문 내내 동결).
  lastReadAt: string | null;
  // story #2621 v1 — 전달 계약 편집 모달의 free_response 초기값(conversation.free_response,
  // EF-S2/#2603 P0). 부재 시 false로 graceful(하위호환 — 옛 응답엔 이 필드가 없을 수 있음).
  freeResponse: boolean;
  // story #4631 C — the open flood block (agent messages paused), absent when none is open
  agentsPaused: AgentsPausedState | null;
  // story 4847 (AC2) — the project THIS ROOM belongs to (the server's single-room answer says it). It is what the story/doc pickers, the attachments and the
  // mention search work in — not the project the person happens to be looking at: opening a room no longer switches the current project. null = the room has none;
  // undefined = the answer did not say (an older response without the field): not the same as «none», so nothing is asked and nothing is guessed.
  projectId: string | null | undefined;
  // story 5032 (C2) — this room is its project's channel (one per project): its head says «사람 N · 부를 수 있는 에이전트 N» and has a settings cog. false = a one-to-one / group room (an older server never says).
  isProjectChannel: boolean;
}

// story #2168 PR-②(오르테가 지적) — `?from=`은 사용자가 URL을 통해 조작 가능한 값이다.
// 형식이 project id(UUID)가 아니면 그대로 뒤로가기 URL에 실어 보내지 않는다(임의 값이
// URL을 타고 계속 돌지 않게) — docs.ts의 기존 UUID 판별 정규식과 동형.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidProjectId(value: string | null): value is string {
  return !!value && UUID_RE.test(value);
}

function formatHeaderTitle(
  meta: ConversationMeta, currentMemberId: string, t: (key: string) => string, tc: (key: string) => string,
): string {
  if (meta.title) return meta.title;
  const others = meta.participants.filter((p) => p.member_id !== currentMemberId);
  // story #3776(1층A) — "그룹 채팅", chats ns의 기존 groupSection 키 재사용.
  if (others.length === 0) return meta.type === 'dm' ? 'DM' : t('groupSection');
  // story #3203(카디르 QA·PO 지시) — 같은 participants 계약 소비처, chat-list-view.tsx의
  // formatParticipantNames와 동일 사람언어 폴백으로 통일('?'는 비인간어). story #3758
  // (9번째) — resolved 비트로 「알 수 없는 구성원」(orphan)과 「이름 없는 구성원」(실존·
  // 표시명 없음)을 갈라 그린다(participantDisplayLabel).
  if (meta.type === 'dm') return participantDisplayLabel(others[0] ?? { name: null, resolved: false }, tc);
  const MAX = 3;
  if (others.length <= MAX) return others.map((p) => participantDisplayLabel(p, tc)).join(', ');
  return `${others.slice(0, MAX).map((p) => participantDisplayLabel(p, tc)).join(', ')} 외 ${others.length - MAX}명`;
}

export default function ConversationPage() {
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const { conversation_id } = useParams<{ conversation_id: string }>();
  const router = useRouter();
  const width = useWidthClass(); // story 5031 (5a): the desktop bar's room name goes up only when the width is KNOWN to be lg-up (not on a phone's cold load, when it is still unknown)
  const isBelowLg = useIsBelowLg(); // the phone shell's width (below lg = 1024), read at the first client render: the room head goes into the shell's header row there
  // story #1959(P2-S3): 딥링크 매니페스트(chat_thread→parentTab=chat) — 콜드 진입 시 "채팅"
  // 탭 루트를 BACK 대상으로 선주입. 목록에서 클릭해 온 경우(history.length>1)는 no-op.
  useSyntheticParentTabHistory('/chats');
  // Deeplink (ade2d6d5): /chats/{id}?messageId={uuid} → ChatView scrolls to + highlights it.
  // ChatView has key={conversation_id} so this is read fresh per conversation.
  const searchParams = useSearchParams();
  const scrollToMessageId = searchParams.get('messageId') ?? undefined;
  // story #3831 — 「오늘」 지시 한 줄이 chat-list-view.tsx의 기존 리다이렉트/새 대화 경로를
  // 거쳐 `?compose=`로 도착하면 ChatView의 기존 prefillCommand 기전에 그대로 싣는다.
  const composeText = searchParams.get('compose');
  // story 4906 — arrived by the list's hand-over of the home line (not by the person picking this room): the room says where the line is and why it was not sent
  // the id is the list's own token (base36) — anything else in the URL (a hand-made or shared link) is not a hand-over and says nothing
  const composeNoteRaw = searchParams.get('composeNote');
  const composeNoteId = composeNoteRaw && /^[0-9a-z]{6,24}$/.test(composeNoteRaw) ? composeNoteRaw : null;
  const composeMoved = !!composeText && !!composeNoteId;
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  const { currentTeamMemberId, projectMemberships, orgMemberships, orgId } = useDashboardContext();
  const chatOnly = useChatOnlyScreen(); // story 5215: the second computer's screen — what its gateway does not carry (presence · session strip · rename · mute · settings · adding people) is left out
  // story 5032 (C2): only an organization owner / admin may read or change another member's (an agent's) delivery level — the server's rule; the channel settings draw the per-agent switches for them only
  const orgRole = orgMemberships?.find((o) => o.orgId === orgId)?.role;
  const canEditChannelAgents = orgRole === 'admin' || orgRole === 'owner';
  const { addToast } = useToast();
  // story 4847 — this page component is REUSED when the person moves from one room to the next (the route segment only changes): what was read for another room is not this room's.
  // Each piece of per-room state therefore says which room it is for, and an answer for another room is dropped. (The room's project is now what the pickers and the attachments
  // work in, so a stale one would put a room's files into another room's project.)
  const [metaRaw, setMeta] = useState<(ConversationMeta & { convId: string }) | null>(null);
  const meta = metaRaw && metaRaw.convId === conversation_id ? metaRaw : null;
  const conversationIdRef = useRef(conversation_id);
  // the ref follows the route in an effect (declared before the effect that reads the room, so it is current when that one runs)
  useEffect(() => { conversationIdRef.current = conversation_id; }, [conversation_id]);
  const [showAddParticipant, setShowAddParticipant] = useState(false);
  // story 5060 — «find in this room»: each press of the header's magnifier grows this number; the room (ChatView) opens its search bar on the change (⌘F opens it from inside the room)
  const [roomSearchAsk, setRoomSearchAsk] = useState<{ room: string; n: number }>({ room: '', n: 0 }); // per room: this page component is reused between rooms, an ask made in one must not open the search in the next
  const [showDeliveryContract, setShowDeliveryContract] = useState(false);
  const [showChannelSettings, setShowChannelSettings] = useState(false); // story 5032 (C2) — the channel head's cog
  const channelCogRef = useRef<HTMLButtonElement>(null); // story 5032 (C2): the channel head's cog — where focus returns when the cog opened the settings dialog
  const [deliveryFromCog, setDeliveryFromCog] = useState(false);
  const headMenuTriggerRef = useRef<HTMLButtonElement>(null); // the «⋯» button: where focus returns after the notification-settings window closes (the menu item that opened it is gone)
  // story 4977 (B3-3): the «기록» sheet of an agent's DM — also for a room whose session is over. It is open for ONE room (the room's id, not a bare flag): a page reused for another room opens nothing by itself
  const [recordsOpenFor, setRecordsOpenFor] = useState<string | null>(null);
  // story 5106: the agent strip's «기록» sheet (it goes through THIS session's computer) opens from the «⋯» menu now — the strip hands over the opener while it has one
  const [stripRecordsOpen, setStripRecordsOpen] = useState<(() => void) | null>(null);
  const takeStripRecordsOpener = useCallback((open: (() => void) | null) => setStripRecordsOpen(() => open), []);
  const [headMenuOpen, setHeadMenuOpen] = useState(false); // story 4887 (UI-4 P3-a) — the room head's «⋯» menu (controlled: the library closes it through onOpenChange after an item is chosen)
  const [editingTitle, setEditingTitle] = useState(false);
  // story 5031 (5b): the desktop head's rename pencil — where the focus returns when Enter / Esc closes the rename input (never after a blur: the person clicked elsewhere)
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const focusRenameButtonAfterEdit = useRef(false);
  // story 5031 (pencil follow-up · codex): where the focus goes when Enter / Esc closes the input — the desktop pencil; on a PHONE (the pencil is not mounted below lg) the title button; and the head's «⋯» when neither is there. A callback ref for the title
  // button: it is mounted by the shell's bar a commit AFTER the input is gone (the bar re-draws from what the page publishes), so the focus is given the moment it appears, not when this effect runs.
  const titleButtonElRef = useRef<HTMLButtonElement | null>(null);
  const titleButtonRef = useCallback((el: HTMLButtonElement | null) => {
    titleButtonElRef.current = el;
    if (el && focusRenameButtonAfterEdit.current) { focusRenameButtonAfterEdit.current = false; el.focus(); }
  }, []);
  useEffect(() => {
    if (editingTitle || !focusRenameButtonAfterEdit.current) return;
    if (renameButtonRef.current) { focusRenameButtonAfterEdit.current = false; renameButtonRef.current.focus(); return; }
    if (titleButtonElRef.current) { focusRenameButtonAfterEdit.current = false; titleButtonElRef.current.focus(); return; }
    // Is there a title button to wait for? Only in a GROUP room on a phone: the input has just closed, the bar draws the title button on its next commit (RoomBarTitle always draws its `title`), and `titleButtonRef` gives it the focus then — however long that takes, no timer.
    if (isBelowLg && meta?.type === 'group') return;
    // …in every other case no title button can come (a one-to-one room · a room still loading · a desktop whose pencil is not there): «⋯» now, and the request is over — a room that resolves into a group later finds nothing left to steal the focus
    focusRenameButtonAfterEdit.current = false;
    headMenuTriggerRef.current?.focus();
  }, [editingTitle, isBelowLg, meta?.type]);
  const [titleDraft, setTitleDraft] = useState('');
  // story 5031 (pencil follow-up · codex): this page component is REUSED between rooms (only ChatView is keyed by the room). The name edit — the open input and its draft — belongs to the room it was started in: leaving that room closes it and DISCARDS the draft
  // (state adjusted while rendering — React's «derive from a changed prop» form, so no frame draws room B with room A's input). Not saved: a person who clicked away has already saved it (the input's blur); what is left is the browser's back / a link that
  // takes no blur, and a save from here would go to the wrong room.
  const [renameRoom, setRenameRoom] = useState(conversation_id);
  if (renameRoom !== conversation_id) { setRenameRoom(conversation_id); setEditingTitle(false); setTitleDraft(''); }
  // story 5031 (pencil follow-up): a group room's «이름 바꾸기» line in the «⋯» menu opens the same input as the pencil. The menu closes by itself when an item is chosen and would hand the focus back to the «⋯» button — which would BLUR the input that
  // opened a moment ago (its onBlur saves = closes it). So the input is opened AFTER the menu has closed, and that one close does not return the focus (the input takes it). Both flags live for this one choice only: they are cleared when the menu opens again
  // and when they have been used, so a menu closed any other way (Esc · a click outside · another item) returns the focus to «⋯» as before.
  const renameAfterMenuCloseRef = useRef(false);
  const skipMenuReturnFocusRef = useRef(false);
  // ONE way to open the rename input — the desktop pencil, the phone's title button and the «⋯» menu's line all call this
  const startRename = () => { focusRenameButtonAfterEdit.current = false; setTitleDraft(meta?.title ?? ''); setEditingTitle(true); };
  // the opening that waits for the menu to close (below) is a timer: it is kept, and CANCELLED when anything makes it stale — the menu opens again, another line is chosen, the room changes, the page goes — and it re-checks the room and the state when it fires
  const renameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPendingRename = () => {
    renameAfterMenuCloseRef.current = false;
    skipMenuReturnFocusRef.current = false;
    if (renameTimerRef.current !== null) { clearTimeout(renameTimerRef.current); renameTimerRef.current = null; }
  };
  const latestRoomRef = useRef({ conversation_id, isGroup: meta?.type === 'group', editing: editingTitle, start: startRename });
  useEffect(() => { latestRoomRef.current = { conversation_id, isGroup: meta?.type === 'group', editing: editingTitle, start: startRename }; });
  useEffect(() => () => {
    // leaving a room (or the page): nothing of this room's rename is left pending — the opening timer, the menu's two flags, and the request to put the focus back (it would otherwise steal the focus into the next room)
    renameAfterMenuCloseRef.current = false;
    skipMenuReturnFocusRef.current = false;
    focusRenameButtonAfterEdit.current = false;
    if (renameTimerRef.current !== null) { clearTimeout(renameTimerRef.current); renameTimerRef.current = null; }
  }, [conversation_id]);
  const onHeadMenuOpenChange = (next: boolean) => {
    setHeadMenuOpen(next);
    if (next) { cancelPendingRename(); return; }
    if (renameAfterMenuCloseRef.current) {
      renameAfterMenuCloseRef.current = false;
      skipMenuReturnFocusRef.current = true; // the menu's own focus return would blur the input
      const forRoom = conversation_id;
      renameTimerRef.current = setTimeout(() => { // after the menu has closed
        renameTimerRef.current = null;
        const now = latestRoomRef.current;
        if (now.conversation_id !== forRoom || !now.isGroup || now.editing) return;
        now.start();
      }, 0);
    }
  };
  const [chosen, setChosen] = useState<{ convId: string; projectId: string } | null>(null); // story 4847 — for a room that has no project of its own
  const chosenProjectId = chosen && chosen.convId === conversation_id ? chosen.projectId : null;
  const [metaFailedFor, setMetaFailedFor] = useState<string | null>(null); // story 4847 — the room whose own facts could not be read (not a 403): say so and offer to read them again
  const metaFailed = metaFailedFor === conversation_id;

  // story #2168 PR-② — chat-list-view.tsx의 "다른 프로젝트" 항목 클릭이 실어 보내는 복귀 정보.
  // `from` = 원래 있던 프로젝트(뒤로가기 시 복귀 대상) · `pn` = 이 대화가 속한 프로젝트명(권한
  // 회수 등으로 조회 자체가 403이면 그 응답에서 이름을 못 얻으므로 클릭 시점 값을 폴백으로 씀).
  const fromProjectIdRaw = searchParams.get('from');
  const fromProjectId = isValidProjectId(fromProjectIdRaw) ? fromProjectIdRaw : null;
  const conversationProjectName = searchParams.get('pn');
  // ⛔실패 자리(스펙 확定) — 능동으로 눌러 들어왔는데(다른 프로젝트 섹션 경유) 그 사이 권한이
  // 회수돼 403이면, 조용히 빠지는 게 아니라 그때만 안내한다(중립 톤·다음 발 포함·빨강 금지).
  const [blockedFor, setBlockedFor] = useState<string | null>(null);
  const blocked = blockedFor === conversation_id;

  // story #2009: 목록 통호출(`/api/conversations?project_id=`, default limit 30)+client
  // `.find()` 우회를 폐기 — 대화 1건 메타 보려고 매번 최대30건치 쿼리(latest_message N+1
  // 포함)를 낭비했고, org 대화가 30건 넘으면 최근 30건 밖 대화를 열 때 `.find()`가 undefined를
  // 반환해 헤더가 영구 공백이었다(정합성 버그, BE #2286이 단독조회에 participants 추가해 해소).
  const fetchMeta = useCallback(async () => {
    const forId = conversation_id;
    try {
      const res = await fetchWithAuth(`/api/conversations/${forId}`);
      if (conversationIdRef.current !== forId) return; // the person has moved to another room: this answer is not for the one on screen
      if (res.status === 403) { setBlockedFor(forId); return; }
      if (!res.ok) { setMetaFailedFor(forId); return; }
      const conv = await res.json() as {
        title: string | null; type: 'dm' | 'group'; participants?: Participant[]; muted?: boolean; last_read_at?: string | null;
        free_response?: boolean; circuit_breaker?: AgentsPausedState | null; project_id?: string | null; is_project_channel?: boolean | null;
      };
      if (conversationIdRef.current !== forId) return;
      setMeta({
        convId: forId,
        title: conv.title,
        type: conv.type,
        participants: conv.participants ?? [],
        muted: conv.muted ?? false,
        lastReadAt: conv.last_read_at ?? null,
        freeResponse: conv.free_response ?? false,
        agentsPaused: conv.circuit_breaker ?? null,
        projectId: conv.project_id,
        isProjectChannel: conv.is_project_channel === true,
      });
      setMetaFailedFor((f) => (f === forId ? null : f));
    } catch { if (conversationIdRef.current === forId) setMetaFailedFor(forId); }
  }, [conversation_id]);

  // per-대화 알림 mute 토글 (270c87e6 AC③⑤). 낙관 갱신 → PATCH /mute → 실패 시 롤백.
  // mute는 알림 생성/노출만 억제(참여자 지위·메시지 수신 불변, BE).
  const handleToggleMute = useCallback(async () => {
    if (!meta) return;
    const next = !meta.muted;
    setMeta((m) => (m ? { ...m, muted: next } : m));
    try {
      const res = await fetchWithAuth(`/api/conversations/${conversation_id}/mute`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ muted: next }),
      });
      // story #3638(유나 §8 별건) — 뮤트 토글이 실패해도 조용히 원복되던 자리(§2 클래스).
      if (!res.ok) {
        addToast({ title: t('muteToggleFailed'), type: 'error' });
        setMeta((m) => (m ? { ...m, muted: !next } : m));
      }
    } catch {
      addToast({ title: t('muteToggleFailed'), type: 'error' });
      setMeta((m) => (m ? { ...m, muted: !next } : m));
    }
  }, [meta, conversation_id, addToast, t]);

  // story 4946 — the list beside this room flipped its mute flag from the room row's menu: take the same value
  useEffect(() => {
    const onMuted = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; muted: boolean }>).detail;
      if (d?.id === conversation_id) setMeta((m) => (m ? { ...m, muted: d.muted } : m));
    };
    window.addEventListener(ROOM_MUTED_EVENT, onMuted);
    return () => window.removeEventListener(ROOM_MUTED_EVENT, onMuted);
  }, [conversation_id]);

  // EF-S2: rename a group room. Optimistic; the BE PATCH persists the title.
  const handleSaveTitle = useCallback(async () => {
    const next = titleDraft.trim();
    setEditingTitle(false);
    if (!next || next === (meta?.title ?? '')) return;
    setMeta((m) => (m ? { ...m, title: next } : m));
    try {
      await fetchWithAuth(`/api/conversations/${conversation_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: next }),
      });
    } catch { /* optimistic; a later refetch reconciles */ }
  }, [titleDraft, meta, conversation_id]);

  // 1aeecdde P2: 에이전트 presence_status(연결축 dot) 폴링 — P1 진실값. 15s 갱신(시간 기반 상태).
  const [presenceById, setPresenceById] = useState<Record<string, PresenceStatus>>({});
  // story #3194 — 같은 응답의 verified(#2751 get_verified_map, 발명 0)도 같이 읽는다 — 별도
  // fetch를 새로 만들지 않고 이미 15s마다 도는 이 폴링에 얹는다(연결되면 다음 사이클에
  // 자연 갱신 → 배너 자연 소멸, AC2).
  const [verifiedById, setVerifiedById] = useState<Record<string, boolean | null>>({});
  const fetchPresence = useCallback(async () => {
    try {
      const res = await fetchWithAuth('/api/team-members?type=agent');
      if (!res.ok) return;
      const json = await res.json() as { data?: Array<{ id: string; presence_status?: string | null; verified?: boolean | null }> };
      const map: Record<string, PresenceStatus> = {};
      const vMap: Record<string, boolean | null> = {};
      for (const m of json.data ?? []) {
        if (m.presence_status === 'online' || m.presence_status === 'idle' || m.presence_status === 'offline') {
          map[m.id] = m.presence_status;
        }
        vMap[m.id] = m.verified ?? null;
      }
      setPresenceById(map);
      setVerifiedById(vMap);
    } catch { /* non-critical */ }
  }, []);

  // 마운트 1회 fetch(단일행·기존 fetchMeta 패턴 동형) + 15s 폴링(시간 기반 presence 갱신).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!chatOnly) void fetchPresence(); }, [fetchPresence, chatOnly]);
  useEffect(() => {
    if (chatOnly) return undefined;
    const interval = setInterval(() => { void fetchPresence(); }, 15000);
    return () => clearInterval(interval);
  }, [fetchPresence, chatOnly]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void fetchMeta(); }, [fetchMeta]);

  const handleParticipantAdded = useCallback((newConversationId?: string) => {
    setShowAddParticipant(false);
    if (newConversationId && newConversationId !== conversation_id) {
      // DM → group fork: navigate to new group chat
      router.push(flatHref(`/chats/${newConversationId}`));
    } else {
      void fetchMeta();
    }
  }, [conversation_id, fetchMeta, router, flatHref]);

  // story #1990: replace(), not push() — 콜드-진입 합성 스택에 세번째 엔트리를 쌓지 않아 브라우저 BACK 재진입 트랩을 구조적으로 없앤다(§3.2). back()류 직접 호출은 하지 않는다([[feedback-history-back-nextjs]]).
  // story #2168 PR-② AC④ — "다른 프로젝트" 경유로 왔으면(`from` 존재) 원래 프로젝트로 `?p=`를 실어 복귀시킨다: 이 뒤로가기가 그 역할을 겸한다.
  const goBackToList = () => router.replace(fromProjectId ? flatHref(`/chats?p=${fromProjectId}`) : flatHref('/chats'));

  // story 4977 (B3-3): the history of a chat with an agent is the person's own, session or not — an entry in the room's «⋯» menu, in the phone app only, only where THIS shell opens records.
  // (a hook: above the early return below, so every render calls it)
  const recordsPeer = meta?.type === 'dm' ? meta.participants.find((p) => p.member_id !== currentTeamMemberId) : null;
  const recordsAgentId = recordsPeer?.type === 'agent' ? recordsPeer.member_id : null;
  const recordsEntry = useRecordsShell(recordsAgentId !== null && !chatOnly);

  if (!currentTeamMemberId) {
    return (
      <>
        {/* story 4887 — a PHONE's shell header row is not left empty while the person's own member id is still on its way (0.30–0.89 s on a cold load, measured on dev): the generic «← 대화» first; the people and the «⋯» follow with the room */}
        {isBelowLg ? (
          <TopBarSlot
            title={<RoomBarTitle backLabel={t('title')} onBack={goBackToList} title={t('title')} tag={null} subline={null} peopleLabel={t('roomPeopleOpen')} peopleCount={0} chips={[]} addLabel={t('addParticipants')} />}
            actions={null}
          />
        ) : null}
        <div className="flex h-64 items-center justify-center">
          <p className="text-sm text-muted-foreground">{tc('loading')}</p>
        </div>
      </>
    );
  }

  // story #3776(1층B) — "대화"(폴백 제목), chats ns의 기존 title 키 재사용.
  const headerTitle = meta
    ? formatHeaderTitle(meta, currentTeamMemberId, t, tc)
    : (meta === null ? t('title') : tc('loading'));

  // story #2968 — 리스트(chat-list-view.tsx)와 동일 원칙: 1:1(DM)만 상대가 특정되므로
  // avatar.tsx 정본으로 실사진을 보여준다. group은 다인원이라 대표 사진이 없어 미표시 유지.
  const headerAvatarParticipant = meta?.type === 'dm'
    ? meta.participants.find((p) => p.member_id !== currentTeamMemberId)
    : null;
  // story 5215: the strip reads and drives the agent's session through routes a second computer does not have — there the room keeps the ordinary head
  const stripAgent = headerAvatarParticipant?.type === 'agent' && !chatOnly ? headerAvatarParticipant : null;

  // S8 #2: pre-send capability 경고 대상 = 에이전트 participant(본인 제외)·runtime_type 필드 존재시만.
  // (S8b 미머지 → runtime_type undefined → commandTargets 빈 배열 → 경고 미표시 graceful.)
  const commandTargets = (meta?.participants ?? [])
    .filter((p) => p.type === 'agent' && p.member_id !== currentTeamMemberId && p.runtime_type !== undefined)
    // story #3203(카디르 QA·PO 지시) — 같은 participants 계약 소비처, 사람언어 폴백 통일.
    // story #3758(9번째) — resolved 비트로 갈라 그린다.
    .map((p) => ({ agentId: p.member_id, agentName: participantDisplayLabel(p, tc), runtimeType: p.runtime_type ?? null }));

  // story 4847 (AC2) — the room's own project works the pickers and the attachments; a room with none lets the person choose (one project → that one).
  const roomProjectId = meta ? (meta.projectId ?? (meta.projectId === null ? (chosenProjectId ?? (projectMemberships.length === 1 ? projectMemberships[0]!.projectId : undefined)) : undefined)) : undefined;
  const askRoomProject = Boolean(meta) && meta!.projectId === null && projectMemberships.length > 1;

  // story 4887 (UI-4 screen PR · the approved layout B3) — the room head: name · tag · one line of facts · a chip per participant (an agent's chip says how it is connected, from the presence the page already polls)
  const roomProjectName = meta?.projectId ? (projectMemberships.find((m) => m.projectId === meta.projectId)?.projectName ?? null) : null;
  // story 5032 (C2 · PO 11-26): ONE chip in the head says the room's project (the rows of the list carry none): the project's name — «프로젝트 방» only while the name is not known yet; a room with none says its kind (DM · 그룹); a channel says «채널» (its title is the project)
  const headTag = meta ? (meta.isProjectChannel ? t('roomTagChannel') : meta.projectId ? (roomProjectName ?? t('roomTagProject')) : meta.type === 'dm' ? t('dmSection') : t('groupSection')) : null;
  // story 5032 (C2): a channel's head says who is in it at a glance — «사람 N · 부를 수 있는 에이전트 N» (the people are the humans in the room, the agents are the ones that can be called here)
  const channelPeople = meta ? meta.participants.filter((p) => p.type !== 'agent').length : 0;
  const channelAgents = meta ? meta.participants.filter((p) => p.type === 'agent').length : 0;
  // story 5032 (C2 · PO 11-27, 390): a channel's people button draws the two counts apart (the sum alone left people and agents indistinguishable)
  const channelPeopleParts = meta?.isProjectChannel ? { people: channelPeople, agents: channelAgents, spoken: t('roomHeadChannelFacts', { people: channelPeople, agents: channelAgents }) } : undefined;
  const headSubline = meta
    ? (meta.isProjectChannel
      ? t('roomHeadChannelFacts', { people: channelPeople, agents: channelAgents })
      : t('roomHeadPeople', { count: meta.participants.length }))
    : null;
  const HEAD_CHIP_MAX = 8;
  const headChips = (meta?.participants ?? []).slice(0, HEAD_CHIP_MAX).map((p) => {
    const name = participantDisplayLabel(p, tc);
    const status = p.type === 'agent' ? presenceById[p.member_id] : undefined;
    return {
      id: p.member_id,
      who: (
        <>
          <Avatar name={p.name ?? null} label={name} avatarUrl={p.avatar_url ?? null} actorType={p.type === 'agent' ? 'agent' : 'human'} size={18} className="flex-shrink-0" runtimeType={p.type === 'agent' ? (p.runtime_type ?? null) : null} />
          <span className="min-w-0 truncate">{p.member_id === currentTeamMemberId ? `${name}(${t('you')})` : name}</span>
        </>
      ),
      state: status ? <StatusLabel status={status} label={t(PRESENCE_WORD[status])} /> : undefined,
    };
  });
  const headMoreCount = Math.max(0, (meta?.participants.length ?? 0) - HEAD_CHIP_MAX);
  // the room's name: a group's is editable in place (story #2969 · #1990), a DM's is the other's name, an unknown room says «대화» / «불러오는 중»
  // the rename input — ONE definition for the phone's title (below) and the desktop head's rename control
  const renameInput = (
    <Input
      autoFocus
      value={titleDraft}
      onChange={(e) => setTitleDraft(e.target.value)}
      onKeyDown={(e) => {
        // 한글 등 입력기 조합 중의 엔터(글자 확정) · 에스케이프(조합 취소)는 저장 · 닫기로 읽지 않는다 — 반쯤 쓴 방 이름이 저장되던 것(4831 측정 중 발견).
        if (isImeComposing(e)) return;
        if (e.key === 'Enter') { focusRenameButtonAfterEdit.current = true; void handleSaveTitle(); }
        else if (e.key === 'Escape') { focusRenameButtonAfterEdit.current = true; setEditingTitle(false); }
      }}
      onBlur={() => void handleSaveTitle()}
      aria-label={t('editRoomName')}
      className="h-auto w-auto min-w-0 px-1.5 py-0.5 font-medium"
    />
  );
  // story 5031 (C1 step 5b): from lg the room's NAME is the top bar's h1 (below), so the head keeps only the way to change it — a pencil button (a group room only; a DM's name is the other person's). Pressing it swaps the pencil for the same input the phone uses;
  // Enter / Esc put the focus back on the pencil (the input is gone, the focus must not fall to the page). Why a button in the head and not editing the bar's crumb: the bar is the window's drag strip with the path's switcher and the search field in it — an input there would fight
  // them for width and for the drag region, and the crumb is a heading (no control inside a heading).
  const renameControl = meta?.type === 'group' && !chatOnly ? (
    editingTitle ? renameInput : (
      // story 5031 (pencil follow-up): the pencil is quiet until the hand is on the head's first line (hover) or the focus is inside it — only where a mouse really can hover (`mouse:`, the repo's rule for hover-revealed controls: lib/hover-reveal.ts · hover-reveal.guard.test.ts: a finger / an emulator webview / an app shell never hides it).
      // `opacity-0`, never `hidden` — a Tab still reaches it (and shows it). The group is the head's first line (`group/head`, room-head.tsx).
      <span className="flex opacity-100 transition-opacity mouse:opacity-0 mouse:group-hover/head:opacity-100 mouse:group-focus-within/head:opacity-100" data-testid="room-head-pencil">
        <IconButton
          ref={renameButtonRef}
          icon="edit"
          label={t('editRoomName')}
          onClick={startRename}
        />
      </span>
    )
  ) : null;
  const headTitle = editingTitle && meta?.type === 'group' ? (
    renameInput
  ) : meta?.type === 'group' && !chatOnly ? (
    <button
      ref={titleButtonRef}
      type="button"
      onClick={startRename}
      // story 5048 T0 AC4 — a button is as wide as its text (shrink-to-fit), not as wide as the h1 it sits in: a long name made the box run under the people button beside it and the press (read at the box's middle) landed on the people button (phone: box 131 wide, the h1 had 36). `max-w-full` ends the box at the h1's edge (the name truncates inside it), and the row is a 44 press on touch.
      className="group/title flex min-w-0 max-w-full items-center gap-1 touch:min-h-ds-touch"
      aria-label={t('editRoomName')}
    >
      <span className="min-w-0 truncate">{headerTitle}</span>
      <Pencil className="size-ds-icon-sm flex-shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100" aria-hidden />
    </button>
  ) : (
    <span className="min-w-0 truncate">{headerTitle}</span>
  );
  const headTrailing = meta ? (
    <>
      {/* story 5060: find a word in this room — a «find in page» button (not a second magnifier: the shell bar's magnifier is the global search) in the header row, the desktop's button beside «⋯» (⌘F does the same from inside the room) */}
      <IconButton icon="find_in_page" label={t('roomSearchOpen')} data-testid="room-head-search" onClick={() => setRoomSearchAsk((a) => ({ room: conversation_id, n: a.room === conversation_id ? a.n + 1 : 1 }))} />
      {/* story 5032 (C2): the channel's settings cog — the channel's delivery settings (who gets every word) are the same dialog the «⋯» menu opens for any room */}
      {meta.isProjectChannel && !chatOnly ? (
        <IconButton ref={channelCogRef} icon="settings" label={t('roomChannelSettings')} data-testid="room-head-channel-settings" onClick={() => setShowChannelSettings(true)} />
      ) : null}
      {/* per-대화 알림 mute (270c87e6): the muted STATE stays visible — a person must see a room is muted without opening anything (story 4887 · P3-a) */}
      {meta.muted ? (
        <span className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground" role="status" data-testid="room-muted-indicator">
          <Icon name="notifications_off" size="sm" />
          {/* the words stay for assistive tech below sm (sr-only) and show from sm up — a phone screen reader must still hear that the room is muted */}
          <span className="sr-only sm:not-sr-only">{t('notificationsMuted')}</span>
        </span>
      ) : null}
      {chatOnly ? null : <DropdownMenu open={headMenuOpen} onOpenChange={onHeadMenuOpenChange}>
        <DropdownMenuTrigger
          ref={headMenuTriggerRef}
          type="button"
          aria-label={t('roomMoreActions')}
          title={t('roomMoreActions')}
          data-testid="room-head-menu"
          className="flex items-center rounded-md p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground touch:min-h-11 touch:min-w-11 touch:justify-center"
        >
          <Icon name="more_horiz" size="sm" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="w-52"
          finalFocus={() => {
            // the one close that opens the rename input does not hand the focus back to «⋯» (the input takes it) — every other close does (`true` = the library's own default)
            if (skipMenuReturnFocusRef.current) { skipMenuReturnFocusRef.current = false; return false; }
            return true;
          }}
        >
          {/* story 5031 (pencil follow-up): a group room's rename, first in the menu (the desktop pencil is quiet until hover; on a phone this is the line next to the title button) — the same opener as the pencil. Not testid `room-head-rename`: that is the head's wrapper of the pencil. */}
          {meta.type === 'group' ? (
            <DropdownMenuItem onClick={() => { renameAfterMenuCloseRef.current = true; }} data-testid="room-head-menu-rename">
              <Icon name="edit" size="sm" className="text-muted-foreground" />
              {t('editRoomName')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => { cancelPendingRename(); void handleToggleMute(); }} data-testid="room-head-mute">
            <Icon name={meta.muted ? 'notifications' : 'notifications_off'} size="sm" className="text-muted-foreground" />
            {meta.muted ? t('unmuteNotifications') : t('muteNotifications')}
          </DropdownMenuItem>
          {recordsEntry || stripRecordsOpen ? (
            <DropdownMenuItem onClick={() => { cancelPendingRename(); if (stripRecordsOpen) stripRecordsOpen(); else setRecordsOpenFor(conversation_id); }} data-testid="room-head-records">
              <Icon name="history" size="sm" className="text-muted-foreground" />
              {t('agentSession.records.button')}
            </DropdownMenuItem>
          ) : null}
          {/* story #2621 v1 — 전달 계약 편집 진입점(대화 설정). */}
          <DropdownMenuItem onClick={() => { cancelPendingRename(); setDeliveryFromCog(false); setShowDeliveryContract(true); }} data-testid="room-head-settings">
            <Icon name="settings" size="sm" className="text-muted-foreground" />
            {t('deliveryContractTitle')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
    </>
  ) : null;

  return (
    <>
      {/* story 4887 (UI-4) — a PHONE (below lg) puts the room's name · people · «⋯» into the shell's own header row (no second head under it: 135 px of reading column); lg up keeps the in-column head below. */}
      {/* story 5031 (C1 step 5b): from lg the bar's path ends with the room's name — org › 채팅 › room — and it is the page's ONE h1 (the room head below draws no heading; the list rail beside it is an h2 on a room route). The name's change lives in the head (a pencil). */}
      {width === 'lg-up' ? <TopBarSlot title={<h1 className="text-sm font-medium">{headerTitle}</h1>} titleText={headerTitle} actions={null} /> : null}
      {isBelowLg ? (
        <TopBarSlot
          title={(
            <RoomBarTitle
              backLabel={t('title')}
              onBack={goBackToList}
              title={headTitle}
              tag={headTag}
              subline={headSubline}
              peopleLabel={t('roomPeopleOpen')}
              peopleCount={meta?.participants.length ?? 0}
              peopleParts={channelPeopleParts}
              chips={headChips}
              moreCount={headMoreCount}
              addLabel={t('addParticipants')}
              onAdd={meta && !chatOnly ? () => setShowAddParticipant(true) : undefined}
            />
          )}
          actions={meta ? headTrailing : null}
        />
      ) : null}
      {isBelowLg || (stripAgent && !blocked) ? null : (
        <RoomHead
          rename={renameControl}
          tag={headTag}
          subline={headSubline}
          chips={headChips}
          moreCount={headMoreCount}
          addLabel={t('addParticipants')}
          onAdd={meta && !chatOnly ? () => setShowAddParticipant(true) : undefined}
          trailing={meta ? headTrailing : null}
          peopleLabel={t('roomPeopleOpen')}
          peopleCount={meta?.participants.length ?? 0}
          peopleParts={channelPeopleParts}
          />
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-background">
        {blocked ? (
          // story #2168 PR-② — 능동 클릭 후 접근 불가(권한 회수 등, BE 403 — 인가는 이미
          // 쿼리 자체가 막는다·여기선 신규 인가 로직 0). ⛔중립 톤(destructive/빨강 금지) —
          // 사용자가 실패한 게 아니라 접근 범위 밖인 상태(#2198 403 문구와 같은 규율).
          // 관리자 "이름"은 이번 스코프 밖(그 자체로 새 인가 표면) — "요청하세요"까지만.
          <div className="flex h-full items-center justify-center p-4">
            <EmptyState
              title={t('conversationBlockedTitle')}
              description={`${t('conversationBlockedBody', { project: conversationProjectName ?? t('conversationBlockedProjectFallback') })} ${t('conversationBlockedNext', { project: conversationProjectName ?? t('conversationBlockedProjectFallback') })}`}
              className="w-full max-w-sm"
            />
          </div>
        ) : (
          <>
          {/* story #4534 — a DM with an agent: its session on the computer (the web looks · inside the phone app: [멈춤] [지금 지시]) */}
          {stripAgent ? (
            <AgentSessionStrip
              agentId={stripAgent.member_id}
              conversationId={conversation_id}
              projectId={roomProjectId ?? null}
              agentName={stripAgent.name}
              onRecordsOpener={takeStripRecordsOpener}
              // story 5106 (PO 12-02): from lg up the strip IS the head of a DM with an agent — ONE row: tag · state · computer · people · «바뀐 파일» · «⋯» (it was the room head's two rows + the strip's two)
              head={isBelowLg ? undefined : { tag: headTag, subline: headSubline, chips: headChips, moreCount: headMoreCount, addLabel: t('addParticipants'), onAdd: meta && !chatOnly ? () => setShowAddParticipant(true) : undefined, trailing: meta ? headTrailing : null }}
            />
          ) : null}
          {recordsEntry && recordsAgentId ? <AgentRecordsSheet key={conversation_id} conversationId={conversation_id} setupId={null} agentId={recordsAgentId} open={recordsOpenFor === conversation_id} onOpenChange={(o) => setRecordsOpenFor(o ? conversation_id : null)} /> : null}
          {/* story #4631 C · D — agent messages paused: the band (and an owner/admin's [멈춤 풀기]) — one per conversation */}
          {metaFailed && !meta ? (
            <div className="flex items-center gap-2 border-b border-border px-4 py-2" role="status" data-testid="room-info-failed">
              <p className="text-xs text-muted-foreground">{t('roomInfoLoadFailed')}</p>
              <Button type="button" variant="link" size="xs" onClick={() => void fetchMeta()} className="h-auto px-0 text-xs">{tc('retry')}</Button>
            </div>
          ) : null}
          {askRoomProject ? (
            <RoomProjectAsk value={chosenProjectId ?? ''} projects={projectMemberships} onChange={(projectId) => setChosen(projectId ? { convId: conversation_id, projectId } : null)} />
          ) : null}
          <AgentsPausedBand key={conversation_id} conversationId={conversation_id} state={meta?.agentsPaused ? { ...meta.agentsPaused, can_release: meta.agentsPaused.can_release && !chatOnly } : null} onResumed={() => void fetchMeta()} />
          <ChatView
            key={`${conversation_id}:${composeNoteId ?? ''}`}
            threadId={conversation_id}
            currentTeamMemberId={currentTeamMemberId}
            projectId={roomProjectId}
            apiPrefix={CHAT_API_PREFIX}
            commandTargets={commandTargets}
            presenceById={presenceById}
            scrollToMessageId={scrollToMessageId}
            initialLastReadAt={meta ? meta.lastReadAt : undefined}
            participants={(meta?.participants ?? []).map((p) => ({ ...p, verified: verifiedById[p.member_id] }))}
            initialComposeText={composeText ?? undefined}
            composeNotice={composeMoved && meta ? t('composeMovedNotice', { room: formatHeaderTitle(meta, currentTeamMemberId, t, tc) }) : undefined}
            composeNoticeId={composeMoved ? composeNoteId ?? undefined : undefined}
            searchSignal={roomSearchAsk.room === conversation_id ? roomSearchAsk.n : 0}
          />
          </>
        )}
      </div>

      {showAddParticipant && meta && (
        <AddParticipantModal
          conversationId={conversation_id}
          conversationType={meta.type}
          existingParticipantIds={meta.participants.map((p) => p.member_id)}
          onClose={() => setShowAddParticipant(false)}
          onAdded={handleParticipantAdded}
        />
      )}

      {showChannelSettings && meta?.isProjectChannel && (
        <ChannelSettingsModal
          conversationId={conversation_id}
          agents={meta.participants.filter((p) => p.type === 'agent').map((p) => ({ member_id: p.member_id, name: p.name ?? null, avatar_url: p.avatar_url ?? null, runtime_type: p.runtime_type ?? null }))}
          canEditAgents={canEditChannelAgents}
          roomFreeResponse={meta.freeResponse}
          onClose={() => setShowChannelSettings(false)}
          onOpenMyNotifications={() => { setShowChannelSettings(false); setDeliveryFromCog(true); setShowDeliveryContract(true); }}
          returnFocusRef={channelCogRef}
        />
      )}

      {showDeliveryContract && meta && (
        <DeliveryContractModal
          conversationId={conversation_id}
          conversationType={meta.type}
          freeResponse={meta.freeResponse}
          onClose={() => setShowDeliveryContract(false)}
          returnFocusRef={deliveryFromCog ? channelCogRef : headMenuTriggerRef}
          onFreeResponseChange={(next) => setMeta((m) => (m ? { ...m, freeResponse: next } : m))}
        />
      )}
    </>
  );
}
