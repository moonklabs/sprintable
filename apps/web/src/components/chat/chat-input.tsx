'use client';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Banner } from '@/components/ds/banner';
import { AttachmentNeedsProjectError, movedToOf, OrgMovedError } from '@/lib/chat-attachment-error';
import { MessageTooLongError } from '@/lib/message-too-long';
import Link from 'next/link';
import { AlertTriangle, ChevronDown, Compass, FolderOpen, Loader2, Terminal, Type, X, Hash } from 'lucide-react';
import { getKeyboardOpen, subscribeKeyboardOpen } from '@/lib/keyboard-open-store';
import { useLocale, useTranslations } from 'next-intl';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { useOrgDomainLabels } from '@/hooks/use-org-domain-labels';
import { IconButton } from '@/components/ds/icon-button';
import { Chip } from '@/components/ds/chip';
import { Button as DsButton } from '@/components/ds/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getFileIcon } from '@/lib/file-icon';
import { commandName, dequoteLiteral, isCommand } from '@/lib/command-classifier';
import { isSystemPublisher, resolveRuntimeStatus, runtimeLabel } from '@/lib/runtime-capabilities';
import { orgRoleLabel } from '@/lib/org-member-role';
import { resolveRoleLabel } from '@/app/(authenticated)/organization/trust/trust-utils';
import type { DeliveryMode, SendAttachment } from '@/hooks/use-chat-sse';
import { choiceDrawnFor, DeliveryChoice, type DeliveryChoiceValue } from './delivery-timing';
import type { Asset } from '@/lib/storage/types';
import { imageFilesFromClipboard } from '@/lib/clipboard-image';
import { ENTITY_ICONS } from './embed-card';
import { translateEntityStatus } from './entity-status-labels';
import { AssetPickerPopover } from './asset-picker-popover';
import {
  applyEntity, entityTypeLabel, escapeMarkdownLinkText, getEntityQuery, groupEntitiesByType,
  shouldAcceptEntityPickerSelection, shouldHighlightEntityCandidate, type EntityResult,
} from './chat-input-entity-tokens';
import { useEntityPicker } from '@/hooks/use-entity-picker';
import { canShowAsCard, cardMessageText, dropEntityTrigger } from './chat-input-show-as-card';
import { LAYER } from '@/components/ds/layers';
import { fetchWithAuth } from '@/lib/db/client';
import { insidePhoneApp, isCanonicalProjectId, sayElsewhere, useChatOnlyProject, useChatOnlyScreen } from '@/lib/chat-only-screen';
import { bodyWithFilesFit, FILES_PER_MESSAGE, fileTrouble, type FileTrouble } from '@/lib/paired-composer';
import { ATTACHMENT_MAX_BYTES } from '@/lib/attachment-limit';
import { participantDisplayLabel } from '@/lib/member-display';
import { extractBackendErrorMessage } from '@/lib/api-error-message';
import { useFlatHref } from '@/hooks/use-flat-href';
import { FIELD_FOCUS_WITHIN } from '@/components/ds/field-focus';
import { isImeComposing } from '@/lib/ime-composition';
import { memberDisplayLabel, memberRowLabels, type MemberRow } from '@/lib/member-display';
import { draftOwnerSegment } from '@/lib/tab-owner';

// story #2264(C-6): 토큰조립/그룹핑/라벨은 이제 참조 코어(chat-input-entity-tokens.ts)에
// 산다 — 여기선 재-export만 해서 기존 소비부(테스트 등)의 import 경로를 그대로 둔다.
export { applyEntity, entityTypeLabel, escapeMarkdownLinkText, groupEntitiesByType };

/** S8 #2: pre-send capability 경고 대상 — 대화의 에이전트 participant(본인 제외) runtime. */
export interface CommandTarget {
  agentId: string;
  agentName: string;
  runtimeType: string | null;
}

const MAX_ATTACHMENTS = 10; // BE _MAX_ATTACHMENTS 정합

function getMentionQuery(value: string, cursorPos: number): string | null {
  const before = value.slice(0, cursorPos);
  const m = before.match(/@([\w가-힣]*)$/);
  return m ? m[1] : null;
}

function applyMention(value: string, cursorPos: number, name: string): { text: string; caretPos: number } {
  const before = value.slice(0, cursorPos);
  const m = before.match(/@([\w가-힣]*)$/);
  if (!m) return { text: value, caretPos: cursorPos };
  const start = cursorPos - m[0].length;
  const replacement = `@${name} `;
  return { text: value.slice(0, start) + replacement + value.slice(cursorPos), caretPos: start + replacement.length };
}

// S6: 스토리지 자산 선택 → 토큰 삽입. applyEntity 미러(트리거 문자 없이 caret 위치에 삽입).
// 토큰 형식 정확히 `[${name}](entity:asset:${id}) ` (chat-bubble 의 entity:asset 렌더 경로와 정합).
export function applyAsset(
  value: string,
  cursorPos: number,
  name: string,
  assetId: string,
): { text: string; caretPos: number } {
  const safeName = escapeMarkdownLinkText(name);
  const replacement = `[${safeName}](entity:asset:${assetId}) `;
  return { text: value.slice(0, cursorPos) + replacement + value.slice(cursorPos), caretPos: cursorPos + replacement.length };
}

// command(/) 후보 레지스트리 — command-classifier는 free-form(`^/[a-zA-Z]`·BE 카탈로그/엔드포인트 0·
// commandTargets=에이전트라 command 목록 아님). 큐레이션된 suggestion 목록 신설(선생님 B 결정·mockup #3).
// free-form 유지: 목록 밖 `/cmd`도 그대로 입력·전송 가능(picker는 자동완성 보조).
// ⚠️ 내용(command·설명 i18n)은 mockup #3 시각 레퍼런스 seed — 정합/추가는 가디언 픽셀서 확認.
interface CommandSuggestion {
  name: string;
  descKey: string;
  /** story #92f00dc4(Chat ②층 FE, doc exec-command-final-spec-92f00dc4) — 서버 집행
   * 카탈로그(done/assign/priority)만 인자 힌트가 있다(런타임 커맨드 3종은 무인자). */
  argHintKey?: string;
}
const COMMAND_SUGGESTIONS: CommandSuggestion[] = [
  { name: 'pixel', descKey: 'commandSuggestPixel' },
  { name: 'handoff', descKey: 'commandSuggestHandoff' },
  { name: 'review', descKey: 'commandSuggestReview' },
  // story #92f00dc4(#9a5abc24 BE 짝) — 서버 집행 카탈로그 3종. BE `CATALOG` dict
  // (chat_command_catalog.py)가 어휘 정본 — 카탈로그 목록 엔드포인트가 아직 없어(doc
  // "1차는 정적이되 BE 카탈로그와 future 동기" 주석, 페드루 확定) 이 seed를 손으로
  // 맞춘다. BE가 목록을 추가하면 fetch로 교체할 자리(하드코딩 그대로 두지 말 것).
  { name: 'done', descKey: 'commandSuggestDone', argHintKey: 'commandArgHintDone' },
  { name: 'assign', descKey: 'commandSuggestAssign', argHintKey: 'commandArgHintAssign' },
  { name: 'priority', descKey: 'commandSuggestPriority', argHintKey: 'commandArgHintPriority' },
];

// command picker 트리거: 입력 전체가 `/이름`(공백/args 전·커서가 끝)일 때만. 공백 시작 시 닫고 hint chip이 인계.
function getCommandQuery(value: string, cursorPos: number): string | null {
  const m = value.match(/^\/([a-zA-Z]*)$/);
  return m && cursorPos === value.length ? (m[1] ?? '') : null;
}

// 선택 결과: `/{name} ` 삽입(command-classifier 정합·applyMention/applyEntity 미러).
function applyCommand(name: string): { text: string; caretPos: number } {
  const replacement = `/${name} `;
  return { text: replacement, caretPos: replacement.length };
}

// story #4284 — 예전엔 인라인 `{ name: string }`으로 받아 공용 nullable 계약을 우회했다(이름 없는 구성원 하나면 검색어 입력 때
// `m.name.toLowerCase()` 예외 → 멘션 목록 전체가 «불러오지 못함» · 검색어 없으면 빈 줄 · 고르면 `@null`). 공용 MemberRow(name nullable).
// - type: story #3770 — 휴먼(org role)·에이전트(trust role)가 같은 `role` 필드에 섞여 와 어느 쪽인지 가른다.
// - runtime_type: story #3997 — @멘션 후보에서 「시스템 발행」을 거른다.
type MentionMember = MemberRow;

// story #3770 — /api/members(backend/app/routers/members.py::MemberResponse)가 휴먼은
// org_members.role(owner/admin/member), 에이전트는 team_members.role(participation/
// trust role: implementation 등)을 같은 `role` 필드에 섞어 돌려준다. type으로 갈라
// 각각 맞는 정본을 쓴다(섞지 않는다 — 미확認 type은 원문 그대로, 지어내지 않는다).
function mentionMemberRoleLabel(
  member: MentionMember,
  tSettings: (key: string) => string,
  tOrg: (key: string, values?: Record<string, string | number>) => string,
): string {
  if (!member.role) return '';
  if (member.type === 'agent') return resolveRoleLabel(member.role, null, tOrg);
  return orgRoleLabel(member.role, tSettings);
}

// story #2032 — 대화별 임시저장(localStorage). 대화 전환은 ChatView가 key={conversation_id}로
// ChatInput을 통째로 리마운트시키므로(page.tsx), threadId가 이 컴포넌트 수명 중에 바뀌는
// 경우 자체가 없다 — 마운트 시 lazy initializer로 그 대화의 초안을 1회 읽으면 AC3(대화별
// 분리)가 별도 분기 없이 성립한다.
// story #4490 — the owner segment (`u:<user>:`): another person on this browser (even in the same conversation) never sees it,
// and the same person gets it back after switching away and back.
function draftStorageKey(threadId: string): string {
  return `sprintable:chat-draft:${draftOwnerSegment('local')}${threadId}`;
}

function loadDraft(threadId: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(draftStorageKey(threadId)) ?? '';
  } catch {
    return ''; // localStorage 접근 불가(프라이빗 모드 등) — 초안 없이 시작(무해 폴백).
  }
}

function saveDraft(threadId: string, text: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (text) window.localStorage.setItem(draftStorageKey(threadId), text);
    else window.localStorage.removeItem(draftStorageKey(threadId)); // AC6: 빈 초안을 남기지 않음
  } catch {
    // 쓰기 실패(용량 초과 등) — 조용히 무시, 전송 자체는 막지 않는다.
  }
}

interface ChatInputProps {
  /** story 5046 (C13): the 4th word is the sender's «끝나고 이어서» (`after_turn`) — absent = «지금» (today's meaning) */
  onSend: (content: string, mentionedIds?: string[], attachments?: SendAttachment[], deliveryMode?: DeliveryMode) => Promise<void>;
  /** `options` (story 5215): only the second computer's page gives them — its files go one after the other, can be taken away on the way, and say how far they are */
  onUploadFile?: (file: File, options?: { signal: AbortSignal; onProgress: (part: number) => void }) => Promise<SendAttachment>;
  disabled?: boolean;
  placeholder?: string;
  projectId?: string;
  onMentionIdsChange?: (ids: string[]) => void;
  commandTargets?: CommandTarget[];
  // story #2032: 대화별 초안 스코프 키 + ESC 뒤로가기 위임(모달/팝오버/커맨드팔레트가 없을 때만
  // — 이 컴포넌트 내부 mention/entity/command picker 자체의 Escape가 이미 우선 처리되므로,
  // 그 셋 중 아무것도 안 열려 있을 때만 이 콜백까지 내려온다).
  threadId: string;
  onEscape?: () => void;
  // story #2942(2921-S5, doc steer-event-axis-design-2927 §2/§4) — composer STEER 모드.
  // currentTeamMemberId는 대상 피커에서 본인을 제외하는 데만 쓴다. participants가 없거나
  // (본인 제외) 0명이면 STEER 토글 자체를 숨긴다(대상 없이는 발행이 원천 불가 — 신규
  // 발행경로가 필요 없는 화면에 죽은 버튼을 심지 않는다, graceful).
  currentTeamMemberId?: string;
  // story #3758(9번째, PO 決) — resolved optional·BE 기본값(True)과 짝 맞춰 필드 자체가
  // 없으면 "실존"으로 읽는다(participantDisplayLabel).
  participants?: { member_id: string; name: string | null; resolved?: boolean }[];
  /** story #92f00dc4(doc exec-command-final-spec-92f00dc4 §🎯) — 모호 후보 클릭 =
   * «입력창을 해소된 명령으로 채움(즉시 집행 아님, 사람이 Enter로 확認)». 부모(chat-view)가
   * 후보 클릭 시 이 값을 갱신하면(같은 text라도 매번 새 nonce) 아래 effect가 입력창을
   * 그 텍스트로 교체+포커스+커서 끝으로 보낸다. nonce가 실제 신호(같은 명령을 두 번 연속
   * 눌러도 반응해야 하므로 text 값만으로는 effect 트리거가 안 됨 — 카운터로 "이번이 새
   * 클릭"임을 구분).
   */
  prefillCommand?: { text: string; nonce: number } | null;
  /** story 4946 — files the ROOM took (a drop on the messages, not on this strip): the composer attaches them as it does its own drops. A new `nonce` is a new set (the same file dropped twice still counts twice). */
  incomingFiles?: { nonce: number; files: File[] } | null;
  /** story 4906 — told the whole text of the box whenever it changes (the room's «moved from 홈» note goes when the box is emptied). */
  onDraftChange?: (text: string) => void;
  /** story 5046 (C13): the agents of the room that are working right now (name · runtime) — the delivery choice is drawn only when the message would reach one of them */
  workingAgents?: { id: string; name: string; runtimeType: string | null; /** the server's word (`host_run` of GET /working): a HOST runs this agent. Only those read `delivery_mode` — the choice is drawn for them alone. Absent = not known = not drawn. */ hostRun?: boolean }[];
}

/**
 * story 5143 — the words a send took off the box. The box stays open while a send is out, so by the time it ends the person may have typed more:
 * the same words → empty · the same words with more only ADDED after them → the «more» (without the space that joined them) · anything else (the sent words were edited or written over) → left exactly as it is, nothing is guessed away.
 */
export function takeOffSent(current: string, sent: string, appendOnly = true): string {
  if (current === sent) return '';
  // `appendOnly` = the box was only ever ADDED to since the send began: a person who selected the words and typed over them (a new text that merely starts with the sent one) keeps everything they wrote
  if (appendOnly && sent !== '' && current.startsWith(sent)) return current.slice(sent.length).replace(/^\s+/, '');
  return current;
}

export function ChatInput({ onSend, onUploadFile, disabled, placeholder, projectId, onMentionIdsChange, commandTargets, threadId, onEscape, currentTeamMemberId, participants, prefillCommand, incomingFiles, onDraftChange, workingAgents }: ChatInputProps) {
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const chatOnly = useChatOnlyScreen();
  const participantsRef = useRef(participants); // (read when a name is being typed: the list is a new array on every draw of the room)
  useEffect(() => { participantsRef.current = participants; });
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  const tSettings = useTranslations('settings');
  const tOrg = useTranslations('organization');
  const tMoved = useTranslations('movedOrg');
  // story #3289(도메인탈고정·축1 Phase1 FE잔여, AC2) — 「네비」 실측 결과 사이드바/브레드크럼엔
  // entity_type 렌더지점이 없고, 실제 렌더처는 이 `#` 엔티티 피커(chat-input-entity-tokens.ts
  // entityTypeLabel())였다. 그 코어 파일은 AC3 판정 대상(diff 0 규율, #2264)이라 손대지
  // 않고, 소비처인 여기서 kanban-board.tsx와 동형으로 org 오버라이드를 얹는다.
  const { orgId } = useDashboardContext();
  const locale = useLocale();
  const domainLabels = useOrgDomainLabels(orgId, locale);
  // story 1946(PO 실기기 발견): 터치(가상 키보드)엔 Cmd/Shift 조합이 없어 Enter=발송이면 장문
  // 지시 중 오발송이 잦다. 뷰포트가 아니라 입력 capability로 분기(물리 키보드 연결 태블릿은
  // 데스크톱 거동이 자연스러움) — artifact-stage.tsx와 동형 패턴(`(pointer: coarse)` 1회 판정,
  // SSR 안전 lazy initializer, 하이브리드 기기 중간 전환은 희귀 엣지케이스라 리스너 미부착).
  // story 4510: the blur's delayed close (so a click on a picker row lands first) must not outlive the component — a test that
  // ended within 150 ms of a blur left it running after the file, where `window` was already gone (CI «window is not defined»)
  const blurCloseTimer = useRef<number | null>(null);
  useEffect(() => () => { if (blurCloseTimer.current !== null) window.clearTimeout(blurCloseTimer.current); }, []);
  const [isTouchDevice] = useState(() => insidePhoneApp() || (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)); // (story 5227: a phone's web view may name a finer pointer first — the phone app is a touch screen whatever it says)
  // story #2032 AC2/AC3: 대화별 초안 복원 — 마운트 시 1회, 리마운트당 재평가.
  // story 4906 — AFTER the mount, not in the useState initializer: the server draws the box without a draft (there is no localStorage there), and a first client render that reads the
  // draft differs from that HTML — React does not patch an attribute that differs, so on a reload the box showed the draft while [보내기] stayed `disabled` (measured on dev: React's prop
  // `disabled=false`, the DOM button `disabled`). The first client render now equals the server's; the restore is an ordinary state update (the effect below), and the DOM follows.
  const [text, setText] = useState('');
  useEffect(() => { onDraftChange?.(text); }, [text, onDraftChange]);
  // true from the restore until the save effect has run once: that first save would write the still-empty `text` and REMOVE the stored draft for the instant before the restored text is written
  // back (a tab closing in that instant lost the draft — codex on 5657)
  const restoringDraftRef = useRef(false);
  useEffect(() => {
    const draft = loadDraft(threadId);
    if (!draft) return;
    restoringDraftRef.current = true;
    setText(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount (a room switch remounts the input: key={conversation_id})
  }, []);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  // story #4474: how many files the last add left out over the cap — said out loud instead of dropped in silence
  const [droppedFiles, setDroppedFiles] = useState(0);
  // story 5215 — the files of a second computer: how far each one is · what went wrong with one · the results of those already stored (sent again after a failure, they are not uploaded again) · the one on its way (its X cuts it)
  const [fileParts, setFileParts] = useState<ReadonlyMap<File, number>>(new Map());
  const [fileFailed, setFileFailed] = useState<{ file: File; why: FileTrouble } | null>(null);
  const troubleWords: Record<FileTrouble, string> = {
    main_too_old: t('chatOnlyFileMainOld'), empty: t('chatOnlyFileEmpty'), too_large: t('chatOnlyFileTooLarge'), day_limit: t('chatOnlyFileDayLimit'), failed: t('chatOnlyFileFailed'),
  };
  const [messageOut, setMessageOut] = useState(false);
  const storedFilesRef = useRef(new WeakMap<File, SendAttachment>());
  const fileOnItsWayRef = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);
  const messageOutRef = useRef(false);
  useEffect(() => () => { fileOnItsWayRef.current?.abort(); }, []);
  const maxAttachments = chatOnly ? FILES_PER_MESSAGE : MAX_ATTACHMENTS; // (the same ten on both pages: the main computer's rule)
  const [uploadFailed, setUploadFailed] = useState(false);
  const [attachNeedsProject, setAttachNeedsProject] = useState(false); // story 4847 — the failure is «this room has no project» (a coded refusal), not a plain failure
  const [sendFailed, setSendFailed] = useState<false | 'failed' | 'tooLong'>(false); // ('tooLong', story 5215: the words are more than one request carries)
  const [movedTo, setMovedTo] = useState<string | null>(null); // story 5225 — the send was refused because the organization lives on another server ('' = where is not known); null = no such refusal
  const [sending, setSending] = useState(false);
  // story 5043 (C10): the guard against a second send is a FLAG, not the state above — two presses in one breath (a double click · Enter held) both ran before the state was drawn and made two messages (the live walk)
  const sendingRef = useRef(false);
  const steerSendingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mentionedIdsRef = useRef<string[]>([]);
  // story 5143: the ids chosen in the breath a send is out (null = no send out) — they belong to the NEXT message, so the send takes off only the ids it carried (a member named again counts as chosen again)
  const pickedDuringSendRef = useRef<string[] | null>(null);
  // story 5143: the words a send carries and whether the box was only added to since (see takeOffSent) — null = no send out
  const sendWindowRef = useRef<{ sent: string; appendOnly: boolean } | null>(null);
  // story 5046 (C13): the same ids as a state (the ref does not redraw) — and the sender's pick of WHEN a working agent gets this message (a pick is for ONE message: «지금» again after each send)
  const [mentionedNow, setMentionedNow] = useState<string[]>([]);
  const [delivery, setDelivery] = useState<DeliveryChoiceValue>('now');

  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionMembers, setMentionMembers] = useState<MentionMember[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionLoadFailed, setMentionLoadFailed] = useState(false);

  // story #2264(C-6): 채팅 전용이던 entityQuery/entityResults/entityIndex + 검색 effect가
  // 참조 코어 hook으로 옮겨갔다 — 이 컴포넌트는 소비자일 뿐이다.
  // story 5215: on the second computer's screen the box writes words and names the people of the room — no file · picker · instruction · command, and `#` finds nothing there
  // story 5228: the connected window finds documents by `#` (the card of one is sent by «카드로 보이기») — in the project it is paired with; a whole-organization window looks in the project OF THE ROOM (the gateway carries any canonical project id and the server judges the person's own access). No project of the room → the box says so.
  const pairedProject = useChatOnlyProject();
  const docsProject = typeof pairedProject === 'string' ? pairedProject : (projectId && isCanonicalProjectId(projectId) ? projectId : undefined);
  const entityPicker = useEntityPicker(chatOnly ? docsProject : projectId, { docsOnly: chatOnly });

  const [commandQuery, setCommandQuery] = useState<string | null>(null);
  const [commandIndex, setCommandIndex] = useState(0);

  // story #2942(2921-S5) — composer STEER 모드. 본문(#/@)의 in-text 트리거 파서와는 완전히
  // 분리된 별도 mini-form(steerMode=true일 때만 렌더) — 기존 mention/entity/command 3체계를
  // 전혀 안 건드려 회귀 위험 0으로 만든다(별도 send path, 별도 검증). 대상 피커는 참가자
  // 목록(props, 신규 fetch 0)에서 직접 고르고, work item 피커는 useEntityPicker를 독립
  // 인스턴스로 재사용(같은 참조 코어 — #2264가 이미 "새 자리 비용=설정 한 줄"로 증명한 것).
  const [steerMode, setSteerMode] = useState(false);
  // story 5148: while the soft keyboard is up the tools (clip · picker · compass) fold into ONE button beside the field — pressed, they come back (the field takes a row again); the keyboard going folds them again
  const keyboardUp = useSyncExternalStore(subscribeKeyboardOpen, getKeyboardOpen, () => false);
  const [toolsOpen, setToolsOpen] = useState(false);
  useEffect(() => { if (!keyboardUp) setToolsOpen(false); }, [keyboardUp]);
  const [steerTargetId, setSteerTargetId] = useState('');
  const [steerWorkItem, setSteerWorkItem] = useState<{ entity_type: string; entity_id: string; title: string } | null>(null);
  const [steerWorkItemQuery, setSteerWorkItemQuery] = useState('');
  const workItemPicker = useEntityPicker(projectId);
  const [steerSending, setSteerSending] = useState(false);
  const [steerError, setSteerError] = useState<string | null>(null);
  // doc §4: "현재 스레드 참가자로 한정 권장"(422 예방) — 본인 제외 목록. 0명이면 STEER
  // 토글이 아예 숨는다(아래 JSX, canSteer).
  const steerTargets = chatOnly ? [] : (participants ?? []).filter((p) => p.member_id !== currentTeamMemberId);

  // S6: 첨부 메뉴(파일 업로드/스토리지에서 선택) + 자산 피커.
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const attachMoreRef = useRef<HTMLButtonElement | null>(null); // the ▾ of the split attach button — where focus goes back when the storage picker is dismissed with Escape
  // command 후보 = 레지스트리에서 prefix 필터(로컬·fetch 0). query '' → 전체.
  const commandCandidates = commandQuery === null || chatOnly
    ? []
    : COMMAND_SUGGESTIONS.filter((c) => c.name.toLowerCase().startsWith(commandQuery.toLowerCase()));

  // story #92f00dc4(doc §🎯 모호 후보 클릭) — prefillCommand.nonce가 바뀔 때만 입력창을
  // 그 텍스트로 교체한다(즉시 집행 아님 — 사람이 검토 후 Enter). 마운트 직후(nonce=0 등
  // 초기값)엔 안 돈다는 보장이 없으므로 ref로 "이미 처리한 nonce"를 기억해 중복 적용을
  // 막는다(리렌더마다 이 effect 자체는 매번 평가되지만 nonce가 그대로면 skip).
  const appliedPrefillNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!prefillCommand) return;
    if (appliedPrefillNonceRef.current === prefillCommand.nonce) return;
    appliedPrefillNonceRef.current = prefillCommand.nonce;
    setText(prefillCommand.text);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      textarea?.focus();
      textarea?.setSelectionRange(prefillCommand.text.length, prefillCommand.text.length);
    });
  }, [prefillCommand]);

  useEffect(() => {
    if (mentionQuery === null) { setMentionMembers([]); setMentionLoadFailed(false); return; }
    if (chatOnly) {
      // (the member list is not carried there, and only people already in the room can be named from there: the room's own list is the whole choice)
      const q = mentionQuery.toLowerCase();
      setMentionMembers((participantsRef.current ?? []).filter((p) => p.member_id !== currentTeamMemberId && participantDisplayLabel(p, tc).toLowerCase().includes(q)).map((p) => ({ id: p.member_id, name: participantDisplayLabel(p, tc), role: null })));
      setMentionIndex(0);
      return;
    }
    let cancelled = false;
    // story #3687(3680 클래스) — project_id 없는 대화(org-level DM 등)는 project_id를 안
    // 보냈었다(BE 필수→422). /api/members는 canonical SSOT(grant 휴먼·owner/admin 누락
    // 없음, /api/team-members와 다른 계약 — BFF route.ts 주석)라 project_id가 있는 대화는
    // 계속 이 엔드포인트를 써야 한다(team-members로 바꾸면 grant 휴먼이 사라지는 회귀,
    // PO CHANGES 지적). 대신 BE가 project_id 없으면 org 스코프(grant 판정 불요)로
    // additive 분기했다 — FE는 project_id 있으면 그대로, 없으면 생략만 하면 된다.
    const params = new URLSearchParams({ is_active: 'true' });
    if (projectId) params.set('project_id', projectId);
    fetchWithAuth(`/api/members?${params.toString()}`)
      .then((r) => {
        if (!r.ok) throw new Error(`mention fetch ${r.status}`);
        return r.json();
      })
      .then((json) => {
        if (cancelled) return;
        const all: MentionMember[] = (json.data ?? [])
          .map((m: MemberRow) => ({ id: m.id, name: m.name, role: m.role, type: m.type, runtime_type: m.runtime_type }))
          .filter((m: MentionMember) => !isSystemPublisher(m.runtime_type));
        const q = mentionQuery.toLowerCase();
        // 보이는 라벨로 찾는다(이름 없는 구성원 = «이름 없는 구성원» · null에서 toLowerCase 예외 없음).
        setMentionMembers(q ? all.filter((m) => memberDisplayLabel(m.name, tc).toLowerCase().includes(q)) : all);
        setMentionIndex(0);
        setMentionLoadFailed(false);
      })
      .catch(() => {
        if (cancelled) return;
        // 실패≠0건 — 조용히 빈 목록으로 삼키지 않고 드롭다운에 실패 상태를 드러낸다(AC②).
        setMentionMembers([]);
        setMentionLoadFailed(true);
      });
    return () => { cancelled = true; };
  }, [mentionQuery, projectId, tc, chatOnly, currentTeamMemberId]);

  // story 5143: the three lists the text can open (@ · # · /) — closed when a send starts and when the words that opened them are gone
  const closePickers = () => { setMentionQuery(null); setMentionMembers([]); entityPicker.close(); setCommandQuery(null); };

  // story 5143: the box keeps the keyboard through a send (and takes it back if a press moved it to the button)
  const keepFocusInBox = () => { textareaRef.current?.focus(); };

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  // story #2032 AC1: 진입 시 자동 포커스 — 터치 기기는 제외한다(소프트 키보드가 화면 절반을
  // 덮는 것을 막기 위해, chat-view.tsx 진입 직후 클릭 없이 타이핑 가능해야 한다는 요구는
  // 데스크톱(포인터 정밀)에만 적용). isTouchDevice는 위에서 이미 판정된 값(#2242와 동일 근거)을
  // 그대로 재사용 — 새 판정축을 만들지 않는다. 마운트 1회만(대화 전환은 리마운트라 자동으로 재실행).
  useEffect(() => {
    if (isTouchDevice) return;
    textareaRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // story #2032 AC2: 초안을 복원한 첫 렌더 直後 textarea 높이를 내용에 맞게 1회 보정한다 —
  // adjustHeight는 지금까지 onChange에서만 불렸는데, lazy initializer로 값이 들어온 이번
  // 마운트에는 onChange가 안 일어나 여러 줄 초안이 1줄 높이로 잘려 보이는 것을 막는다.
  useEffect(() => {
    adjustHeight();
  }, []);
  // …and again when the restored draft arrives (story 4906: it is set after the mount now)
  useEffect(() => {
    adjustHeight();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- adjustHeight is a plain closure over the ref
  }, [text === '']);

  // story #2032 AC2/AC6: 대화별 초안 자동저장 — text가 바뀔 때마다 그 대화의 슬롯에 쓴다.
  // 전송 성공 시 handleSend가 setText('')를 부르면 이 effect가 뒤이어 빈 문자열을 써서
  // saveDraft 내부 분기가 자동으로 항목을 지운다(AC6, 별도 clearDraft 호출 불요).
  useEffect(() => {
    if (restoringDraftRef.current) { restoringDraftRef.current = false; return; } // the mount pass of a restore: the stored draft is not touched
    saveDraft(threadId, text);
  }, [threadId, text]);

  const handleTextChange = (nextValue: string, cursorPos: number) => {
    if (sendWindowRef.current && !nextValue.startsWith(sendWindowRef.current.sent)) sendWindowRef.current.appendOnly = false; // story 5143: the sent words were edited / written over during the send
    setText(nextValue);
    adjustHeight();
    const mq = getMentionQuery(nextValue, cursorPos);
    const eq = getEntityQuery(nextValue, cursorPos);
    const cq = getCommandQuery(nextValue, cursorPos);
    if (cq !== null) {
      // command(/)는 position-0 전용이라 @/#와 배타 — 입력 전체가 `/이름`일 때만 picker.
      setCommandQuery(cq);
      setCommandIndex(0);
      setMentionQuery(null);
      setMentionMembers([]);
      entityPicker.close();
    } else if (mq !== null) {
      setMentionQuery(mq);
      setCommandQuery(null);
      entityPicker.close();
    } else if (eq !== null) {
      entityPicker.setEntityQuery(eq);
      setCommandQuery(null);
      setMentionQuery(null);
      setMentionMembers([]);
    } else {
      setMentionQuery(null);
      setMentionMembers([]);
      entityPicker.close();
      setCommandQuery(null);
    }
  };

  const selectMention = (member: MentionMember) => {
    const textarea = textareaRef.current;
    const cursorPos = textarea?.selectionStart ?? text.length;
    // story #4284 — 본문에 넣는 `@…`는 표시일 뿐(배달은 id · mentionedIds). 이름 없는 구성원은 라벨(«이름 없는 구성원») — 유나 판정 대기(PR 본문).
    const { text: nextText, caretPos } = applyMention(text, cursorPos, memberDisplayLabel(member.name, tc));
    setText(nextText);
    setMentionQuery(null);
    setMentionMembers([]);
    if (pickedDuringSendRef.current && !pickedDuringSendRef.current.includes(member.id)) pickedDuringSendRef.current = [...pickedDuringSendRef.current, member.id];
    if (!mentionedIdsRef.current.includes(member.id)) {
      mentionedIdsRef.current = [...mentionedIdsRef.current, member.id];
      setMentionedNow(mentionedIdsRef.current);
      onMentionIdsChange?.(mentionedIdsRef.current);
    }
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(caretPos, caretPos);
    });
  };

  const selectEntity = (entity: EntityResult) => {
    const textarea = textareaRef.current;
    const cursorPos = textarea?.selectionStart ?? text.length;
    const { text: nextText, caretPos } = applyEntity(text, cursorPos, entity.title, entity.entity_type, entity.entity_id);
    setText(nextText);
    entityPicker.close();
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(caretPos, caretPos);
    });
  };

  // story 5059 (B1) — «카드로 보이기»: the picked object is sent AS a message of its reference token alone (the room draws a paragraph that is one reference as a card); the draft stays, minus the «#query» the picker was opened by.
  // The send is the one every message takes — a failure is the ordinary «전송 실패».
  const showEntityAsCard = async (entity: EntityResult) => {
    if (sending || sendingRef.current || steerSending || steerSendingRef.current || disabled || !canShowAsCard(entity)) return; // (not while an instruction is out either)
    const textarea = textareaRef.current;
    const cursorPos = textarea?.selectionStart ?? text.length;
    sendingRef.current = true;
    setSending(true);
    setSendFailed(false); setMovedTo(null);
    entityPicker.close();
    try {
      await onSend(cardMessageText(entity));
    } catch (e) {
      if (e instanceof OrgMovedError) setMovedTo(e.movedTo); else setSendFailed('failed');
      return;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
    // story 5143: the box stays open while the card goes out — what was typed meanwhile is kept; the «#query» comes off only where it was (the text before the cursor is the same), else the box is left as the person has it
    const live = textareaRef.current?.value ?? text;
    if (live.slice(0, cursorPos) !== text.slice(0, cursorPos)) return;
    const { text: nextText, caretPos } = dropEntityTrigger(live, cursorPos);
    setText(nextText);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(caretPos, caretPos);
    });
  };

  // S6: 자산 선택 → caret 위치에 토큰 삽입 + 피커 닫고 textarea 리포커스(selectEntity 미러).
  const selectAsset = (asset: Asset) => {
    const textarea = textareaRef.current;
    const cursorPos = textarea?.selectionStart ?? text.length;
    const { text: nextText, caretPos } = applyAsset(text, cursorPos, asset.name, asset.id);
    setText(nextText);
    adjustHeight();
    setPickerOpen(false);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(caretPos, caretPos);
    });
  };

  const selectCommand = (cmd: CommandSuggestion) => {
    const textarea = textareaRef.current;
    const { text: nextText, caretPos } = applyCommand(cmd.name);
    setText(nextText);
    setCommandQuery(null);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(caretPos, caretPos);
    });
  };

  // story 5046 (C13): the working agents this message would REACH — one named in the text, or the only other member of the room (a 1:1). Only then is «when» worth a choice.
  const onlyOther = steerTargets.length === 1 ? steerTargets[0]!.member_id : null;
  const reachedWorking = (workingAgents ?? []).filter((a) => mentionedNow.includes(a.id) || a.id === onlyOther);
  // …and only when EVERY one of them is run by a host (a webhook or the channel plugin reads `delivery_mode` nowhere: «끝나고 이어서» there would be a promise nothing keeps). A mix, an unknown or an old server's answer (no `host_run`) → no choice: the message goes the old way.
  const deliveryChoiceShown = !steerMode && reachedWorking.length > 0 && choiceDrawnFor(reachedWorking) && (text.trim().length > 0 || pendingFiles.length > 0);
  const cannotInterject = reachedWorking.filter((a) => a.runtimeType === 'opencode').map((a) => a.name); // the one runtime known not to take a message into a running turn (it waits for the turn to end anyway)

  // story 5046 (codex): what the choice is at the moment the SEND goes out — after an upload that took a while the agent may not be a host any more (the choice is gone from the screen): the call must not carry a word the screen no longer offers
  const choiceNowRef = useRef<{ shown: boolean; delivery: DeliveryChoiceValue }>({ shown: false, delivery: 'now' });
  useLayoutEffect(() => { choiceNowRef.current = { shown: deliveryChoiceShown, delivery }; }); // (at commit, before the browser can deliver the next click — not a render behind)

  const handleSend = async () => {
    const trimmed = text.trim();
    if ((!trimmed && pendingFiles.length === 0) || sending || sendingRef.current || steerSendingRef.current || disabled) return; // (not while an instruction is out either: one draft goes to one place)

    sendingRef.current = true;
    stoppedRef.current = false;
    setSending(true);
    keepFocusInBox(); // story 5143: at once, inside the press (a phone gives the keyboard back only to a focus() made while the gesture is still running — not after an await)
    pickedDuringSendRef.current = [];
    const sentRaw = text;
    sendWindowRef.current = { sent: sentRaw, appendOnly: true };
    closePickers(); // story 5143: a list opened by the words that are going out must not be completed INTO them while the send is out (that would rewrite the sent words and the take-off would cut the wrong part)
    const sentFiles = pendingFiles;
    const sentMentionIds = mentionedIdsRef.current; // story 5143: the ids as the send STARTED (an @name chosen while a file uploads is the next message's)
    setUploadFailed(false); setAttachNeedsProject(false);
    setSendFailed(false); setFileFailed(null); setMovedTo(null);
    try {
      // 1) 첨부 업로드 단계 — 실패는 "첨부 업로드 실패"로 표시(pending 유지·재시도 가능).
      let attachments: SendAttachment[] | undefined;
      if (chatOnly && pendingFiles.length > 0 && onUploadFile) {
        // story 5215 — the words are measured before a file goes; then one file after the other. The person may take one away meanwhile: the send stops there, and what is left stays in the box.
        if (!bodyWithFilesFit(trimmed, sentMentionIds, pendingFiles.map((f) => f.name))) { setSendFailed('tooLong'); return; }
        attachments = [];
        for (const f of pendingFiles) {
          let stored = storedFilesRef.current.get(f);
          if (!stored) {
            const onItsWay = new AbortController();
            fileOnItsWayRef.current = onItsWay;
            try {
              stored = await onUploadFile(f, { signal: onItsWay.signal, onProgress: (part) => setFileParts((m) => new Map(m).set(f, part)) });
            } catch (e) {
              if (!onItsWay.signal.aborted) setFileFailed({ file: f, why: fileTrouble(e) });
              return;
            } finally {
              fileOnItsWayRef.current = null;
              setFileParts((m) => { const left = new Map(m); left.delete(f); return left; });
            }
            storedFilesRef.current.set(f, stored);
          }
          if (stoppedRef.current) return; // (a file that was already there, or not yet begun, was taken away: the message as it was pressed is not what is on the screen any more)
          attachments.push(stored);
        }
      } else if (pendingFiles.length > 0 && onUploadFile) {
        try {
          attachments = await Promise.all(pendingFiles.map((f) => onUploadFile(f)));
        } catch (e) {
          if (e instanceof OrgMovedError) { setMovedTo(e.movedTo); return; }
          if (e instanceof AttachmentNeedsProjectError) setAttachNeedsProject(true);
          setUploadFailed(true);
          return; // finally에서 setSending(false)
        }
      }
      // 2) 메시지 전송 단계 — 실패(403·네트워크 등)는 첨부 실패로 오표시하지 않고 전송 실패로 분기.
      messageOutRef.current = true; // (from here the message itself is on its way: a file cannot be taken out of it any more)
      if (chatOnly) setMessageOut(true);
      try {
        await onSend(
          trimmed,
          sentMentionIds.length > 0 ? sentMentionIds : undefined,
          attachments && attachments.length > 0 ? attachments : undefined,
          // story 5046: the 4th word only when «끝나고 이어서» is chosen AND the choice is drawn — «지금» (the default) sends the call exactly as it was before this story
          ...(choiceNowRef.current.shown && choiceNowRef.current.delivery === 'after_turn' ? (['after_turn'] as const) : []),
        );
      } catch (e) {
        // story 4847 — the send that registers an attachment in a room with no project is refused by code: say that, not «전송 실패»
        if (e instanceof OrgMovedError) setMovedTo(e.movedTo);
        else if (e instanceof AttachmentNeedsProjectError) { setAttachNeedsProject(true); setUploadFailed(true); } else setSendFailed(e instanceof MessageTooLongError ? 'tooLong' : 'failed');
        return;
      }
      // story 5143: not setText('') — the keys typed while the send was out are the next message (read from the box itself: this runs a render later than the press)
      const rest = takeOffSent(textareaRef.current?.value ?? sentRaw, sentRaw, sendWindowRef.current?.appendOnly ?? true);
      setText(rest);
      if (rest === '') closePickers(); // (a list opened by the words that went out is closed with them — the press no longer blurs the box, which is what used to close it)
      setPendingFiles((cur) => cur.filter((f) => !sentFiles.includes(f)));
      setDroppedFiles(0);
      setCommandQuery(null);
      const pickedLater = pickedDuringSendRef.current ?? []; // story 5143: the ids chosen after the send started stay for the next message
      mentionedIdsRef.current = pickedLater;
      setMentionedNow(pickedLater);
      setDelivery('now');
      onMentionIdsChange?.(pickedLater);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
      requestAnimationFrame(adjustHeight); // (a rest that is left needs its height; an empty box gets it from the effect on `text === ''`)
    } finally {
      pickedDuringSendRef.current = null;
      sendWindowRef.current = null;
      sendingRef.current = false;
      messageOutRef.current = false; setMessageOut(false);
      setSending(false);
    }
  };

  // story #2942 — doc §2 계약 그대로: 일반 messages POST가 아니라 POST /events/publish를
  // definition_key='preset.steer.instruct'로 호출한다. conversation_id 오버라이드(§2 보강)
  // 덕에 "지금 보는 이 스레드"로 바로 발행되고, 대상이 그 스레드 참가자가 아니면 BE가
  // 422(conversation_target_mismatch)로 fail-closed 거부한다(지시가 조용히 미도달하는 것
  // 방지) — 그 케이스만 doc §4가 요구하는 명시 카피로 갈아끼우고, 그 외 에러는 BE 메시지를
  // 그대로 보여준다(임의 문구 창작 금지 — extractBackendErrorMessage 기존 관례).
  const handleSendSteer = async () => {
    const instruction = text.trim();
    if (!instruction || steerSending || steerSendingRef.current || sendingRef.current || disabled) return; // (not while a message is out either: one draft goes to one place)
    // story 4920 — the work item is OPTIONAL context (an instruction is «to whom · what»: the target and the text). A missing target is said out loud: Enter used to do nothing at all.
    if (!steerTargetId) { setSteerError(t('steerNeedTarget')); return; }
    steerSendingRef.current = true;  // story 5043: a flag read at once, like the plain send (two presses in one breath published the instruction twice)
    setSteerSending(true);
    keepFocusInBox(); // story 5143 (see handleSend)
    const sentRaw = text;
    sendWindowRef.current = { sent: sentRaw, appendOnly: true };
    closePickers(); // (see handleSend)
    setSteerError(null); setSendFailed(false); // (the line of an earlier plain send is not about this one)
    try {
      const res = await fetchWithAuth('/api/events/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          definition_key: 'preset.steer.instruct',
          conversation_id: threadId,
          payload: {
            // story 4920 — the work item rides along only when one was picked (the server routes the card to its stakeholders then; without one the instruction goes to the target alone)
            ...(steerWorkItem ? { work_item_type: steerWorkItem.entity_type, work_item_id: steerWorkItem.entity_id } : {}),
            target_member_id: steerTargetId,
            instruction,
          },
        }),
      });
      if (!res.ok) {
        // story #3601(디디 전수 표 2026-09-07) — BE 전역 봉투는 {data,error,meta}뿐이라
        // body?.detail?.code는 항상 undefined였다 — "참여자 아님" 친절 문구가 영구
        // 사망하고 항상 일반 sendFailed로만 떨어졌다. .detail을 변수로 먼저 옮겨
        // 읽는다(body 뒤에 곧장 물음표 두 번으로 detail.code를 잇는 형은 lint_fe_
        // error_envelope_detail_mismatch.py가 잡는 그 모양이라 다시 걸린다).
        const body = await res.json().catch(() => null) as { error?: { code?: string }; detail?: { code?: string } } | null;
        const moved = movedToOf(body);
        if (moved !== null) { setSteerError(moved ? tMoved('sendRefused', { address: moved }) : tMoved('sendRefusedNoAddress')); return; } // story 5225
        const detail = body?.detail;
        setSteerError(
          (body?.error?.code ?? detail?.code) === 'conversation_target_mismatch'
            ? t('steerErrorNotParticipant')
            : extractBackendErrorMessage(body, t) ?? t('sendFailed'),
        );
        return;
      }
      const rest = takeOffSent(textareaRef.current?.value ?? sentRaw, sentRaw, sendWindowRef.current?.appendOnly ?? true); // story 5143 (see handleSend)
      setText(rest);
      if (rest === '') {
        setSteerTargetId('');
        setSteerWorkItem(null);
        setSteerWorkItemQuery('');
        setSteerMode(false);
        closePickers(); workItemPicker.close();
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
      } // …else the person went on writing: they are still giving an instruction — the panel, the target and the work item stay (the rest is not turned into an ordinary message behind their back)
      requestAnimationFrame(adjustHeight);
    } catch {
      setSteerError(t('sendFailed'));
    } finally {
      sendWindowRef.current = null;
      steerSendingRef.current = false;
      setSteerSending(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 한글 등 입력기 조합 중의 키(엔터=글자 확정, 에스케이프=조합 취소, 방향키=후보 고르기)는 발송 · 선택 · 닫기로 읽지 않는다.
    // 안 거르면 조합 중 엔터가 메시지를 보낸 뒤 확정된 마지막 음절이 빈 입력창에 다시 남는다(4831 측정 중 발견).
    if (isImeComposing(e)) return;
    // command(/) picker — mention/entity와 정확 동일 패턴(§5.2 가드·§5.4 a11y는 렌더). 배타라 최상단.
    if (commandCandidates.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setCommandIndex((i) => (i + 1) % commandCandidates.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setCommandIndex((i) => (i - 1 + commandCandidates.length) % commandCandidates.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); const c = commandCandidates[commandIndex] ?? commandCandidates[0]; if (c) selectCommand(c); return; }
      if (e.key === 'Escape') { setCommandQuery(null); return; }
    }
    if (entityPicker.entityResults.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); entityPicker.moveDown(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); entityPicker.moveUp(); return; }
      // story d6f8e025 — shouldAcceptEntityPickerSelection: 화살표로 능동 탐색한 적 없이
      // Enter를 누르면(전송 키를 겸함) 수락하지 않는다 — preventDefault 없이 통과시켜
      // 아래 일반 Enter=전송 분기가 받게 한다. Tab은 늘 수락(전송 키가 아니라 위험 없음).
      // story 5059 (B1) — Shift+Enter on a candidate the person walked to with the arrows = «카드로 보이기» (the same gate as accepting it: a person who never walked to one gets the ordinary newline)
      if (e.key === 'Enter' && e.shiftKey && entityPicker.hasNavigated) {
        const ent = entityPicker.entityResults[entityPicker.entityIndex] ?? entityPicker.entityResults[0];
        if (ent && canShowAsCard(ent)) { e.preventDefault(); void showEntityAsCard(ent); return; }
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (shouldAcceptEntityPickerSelection(e.key, entityPicker.hasNavigated)) {
          // §5.2 select 가드: async 윈도우서 index가 범위 밖이면 undefined select 방지(클램프+존재 체크).
          e.preventDefault();
          const ent = entityPicker.entityResults[entityPicker.entityIndex] ?? entityPicker.entityResults[0];
          if (ent) selectEntity(ent);
          return;
        }
        entityPicker.close();
      }
      if (e.key === 'Escape') { entityPicker.close(); return; }
    }
    if (mentionMembers.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((i) => (i + 1) % mentionMembers.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex((i) => (i - 1 + mentionMembers.length) % mentionMembers.length); return; }
      // §5.2 select 가드: index 범위 밖 undefined select 방지(클램프+존재 체크).
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); const m = mentionMembers[mentionIndex] ?? mentionMembers[0]; if (m) selectMention(m); return; }
      if (e.key === 'Escape') { setMentionQuery(null); setMentionMembers([]); return; }
    }
    // 터치: Enter=개행(기본 textarea 동작 그대로 통과) · 발송=전송 버튼만(PO 방향, story 1946).
    // 데스크톱: 기존 그대로 Enter=발송·Shift+Enter=개행.
    if (e.key === 'Enter' && !e.shiftKey && !isTouchDevice) {
      e.preventDefault();
      if (steerMode) void handleSendSteer();
      else void handleSend();
    }
    // story #2032 AC4/AC5: ESC 뒤로가기 — 위 세 분기(command/entity/mention picker) 중 아무것도
    // 안 열려 있을 때만 여기 도달한다. 그 셋은 이미 각자 Escape에서 return 하므로, 이 지점은
    // "이 컴포넌트 안에는 닫을 오버레이가 없다"는 뜻이라 우선순위가 구조적으로 보장된다(별도
    // z-index/포커스트랩 조율 불필요). 텍스트는 지우지 않는다 — 초안 자동저장 effect가 이미
    // 최신 text를 들고 있으므로 나가기 前 별도 저장 호출도 불요.
    if (e.key === 'Escape' && onEscape) {
      onEscape();
    }
  };

  const addFiles = (picked: File[]) => {
    if (picked.length === 0) return;
    if (chatOnly && !onUploadFile) { sayElsewhere('file'); return; } // (a page that cannot send files — the phone's, until its own story — says so, never swallows)
    setUploadFailed(false); setAttachNeedsProject(false); setFileFailed(null);
    // story 5263 — a file over the attachment limit is not taken, and the person is told BEFORE anything goes up (the second computer's page says the same when it is sent: file-pieces `too_large`)
    const tooBig = chatOnly ? undefined : picked.find((f) => f.size > ATTACHMENT_MAX_BYTES);
    const files = tooBig ? picked.filter((f) => f.size <= ATTACHMENT_MAX_BYTES) : picked;
    if (tooBig) setFileFailed({ file: tooBig, why: 'too_large' });
    if (files.length === 0) return;
    // the files already attached and the first of the new ones are kept; the overflow is always the LAST of the files just
    // picked — counted so the line below can say so (Yuna: the person must know which ones to pick again)
    setDroppedFiles(Math.max(0, pendingFiles.length + files.length - maxAttachments));
    setPendingFiles((prev) => [...prev, ...files].slice(0, maxAttachments));
  };

  // S3: paste an image from the clipboard → queue it as an attachment (same path as
  // file-select/drop). Non-image pastes fall through to the normal textarea paste.
  const handlePaste = (e: ClipboardEvent) => {
    const images = imageFilesFromClipboard(e);
    if (images.length > 0) {
      e.preventDefault();
      addFiles(images);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    addFiles(Array.from(e.dataTransfer.files));
  };

  // story 4946 — files the room took are attached once per `nonce` (the effect re-runs on every render; the ref remembers what was already applied)
  const appliedIncomingNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!incomingFiles || appliedIncomingNonceRef.current === incomingFiles.nonce) return;
    appliedIncomingNonceRef.current = incomingFiles.nonce;
    addFiles(incomingFiles.files);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- addFiles is re-made each render; the nonce is the signal
  }, [incomingFiles]);

  const removePendingFile = (index: number) => {
    if (sendingRef.current) { // story 5215 (only the second computer's page draws the X while a send is out): the send stops, at once if a file is on its way
      if (messageOutRef.current) return;
      stoppedRef.current = true;
      fileOnItsWayRef.current?.abort();
    }
    setFileFailed(null);
    setPendingFiles((prev) => prev.filter((_, i) => i !== index));
    setDroppedFiles(0);
    setUploadFailed(false); setAttachNeedsProject(false);
  };

  const atMaxAttachments = pendingFiles.length >= maxAttachments;
  const canSend = (text.trim().length > 0 || pendingFiles.length > 0) && !sending && !steerSending && !disabled;
  const canSteerSend = text.trim().length > 0 && !!steerTargetId && !steerSending && !sending && !disabled; // story 4920 — the work item is not required

  return (
    <div
      className="relative flex-shrink-0 border-t border-ds-line bg-ds-background px-2 py-3 sm:px-3"
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      {/* S6: 스토리지 자산 피커 — 첨부 메뉴 '스토리지에서 선택' 진입(목업 ①). */}
      {pickerOpen && projectId && (
        // story 4887 (UI-4 P5-a): Escape ANYWHERE in the picker (its search field, a scope button, an asset row — the picker's own handler only sits on the search field) closes it and puts focus back on the ▾ that opened it (the focused element was inside the picker and is gone with it — focus fell to the page), and marks the Escape as USED (preventDefault — «one Escape = one layer», story 4367: an enclosing drawer's focus trap reads defaultPrevented and stays open). Only Escape: a click outside closes the picker too, and must NOT steal the focus from wherever the person clicked; choosing an asset puts focus in the text box (selectAsset).
        <div onKeyDown={(e) => { if (e.key === 'Escape' && !isImeComposing(e)) { e.preventDefault(); setPickerOpen(false); attachMoreRef.current?.focus(); } }}>
          <AssetPickerPopover
            projectId={projectId}
            onSelect={selectAsset}
            onClose={() => setPickerOpen(false)}
          />
        </div>
      )}
      {deliveryChoiceShown ? <DeliveryChoice value={delivery} onChange={setDelivery} cannotInterject={cannotInterject} /> : null}
      {/* Pending file chips (전송 전) */}
      {pendingFiles.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {pendingFiles.map((file, i) => {
            const Icon = getFileIcon(file.type);
            return (
              <div
                key={`${file.name}-${file.size}-${i}`}
                className={`flex items-center gap-2 rounded-lg border bg-ds-surface-sunk px-3 py-1.5 ${uploadFailed || fileFailed?.file === file ? 'border-destructive' : 'border-border'}`}
              >
                {sending ? (
                  <Loader2 className="size-ds-icon-sm flex-shrink-0 animate-spin text-muted-foreground" />
                ) : (
                  <Icon className="size-ds-icon-sm flex-shrink-0 text-muted-foreground" />
                )}
                <span className="max-w-40 truncate text-xs text-foreground">{file.name}</span>
                {fileParts.has(file) && <span className="text-ds-small text-ds-ink-3">{t('chatOnlyFilePart', { percent: Math.round(fileParts.get(file)! * 100) })}</span>}
                <button
                  type="button"
                  onClick={() => removePendingFile(i)}
                  disabled={sending && (!chatOnly || messageOut)}
                  className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                  aria-label={t('removeAttachment')}
                >
                  <X className="size-ds-icon-sm" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {/* story #2105 2차 — handleSend가 재시도 전 두 상태 모두 false로 리셋해(위 정의) 매
          시도마다 언마운트→리마운트된다. */}
      {uploadFailed && (
        <p role="alert" aria-live="assertive" aria-atomic="true" className="mb-1 text-xs text-destructive">{attachNeedsProject ? t('attachmentNeedsProject') : t('attachmentUploadFailed')}</p>
      )}
      {movedTo !== null && (
        <Banner tone="failed" className="mb-1">
          <span data-testid="send-refused-moved">{movedTo ? tMoved('sendRefused', { address: movedTo }) : tMoved('sendRefusedNoAddress')}</span>
        </Banner>
      )}
      {(fileFailed || sendFailed) && (
        <p role="alert" aria-live="assertive" aria-atomic="true" data-testid={fileFailed ? 'chat-file-failed' : undefined} className="mb-1 break-keep text-xs text-destructive">
          {fileFailed ? troubleWords[fileFailed.why] : sendFailed === 'tooLong' ? t('messageTooLong') : t('sendFailed')}
        </p>
      )}
      {/* story #2942 — STEER 패널(bg-info-tint) 안이 아니라 여기 바깥(무-tint 배경)에 렌더한다.
          #2590(교차-요소 tint×계열색) 가드 — info-tint 조상 안의 text-destructive는 그
          tint의 대비 계산이 destructive 대상이 아니라서 걸린다(verify:cross-element-tint-text
          가 실제로 이 자리를 잡음). 무-tint 배경으로 옮기면 destructive 자체는 이미 무해한
          조합(#2419 계보) — 새 토큰 발명 없이 위치만 옮겨 해소. */}
      {steerError && (
        <p role="alert" aria-live="assertive" aria-atomic="true" className="mb-1 text-xs text-destructive">{steerError}</p>
      )}
      {/* story 4920 — why the send button is off: the person typed an instruction but chose nobody (the one thing an instruction needs besides its text). Said as a status line, not by a silent disabled button. The alert above (Enter pressed) says the same thing, so it stands in then. */}
      {steerMode && !steerError && !steerTargetId && text.trim().length > 0 && (
        <p role="status" data-testid="steer-need-target" className="mb-1 text-xs text-muted-foreground">{t('steerNeedTarget')}</p>
      )}
      {droppedFiles > 0 ? (
        // story #4474 — the files over the cap are named by count and reason (a status, so a screen reader hears it too)
        <p role="status" data-testid="chat-attachments-dropped" className="mb-1 break-keep text-xs text-muted-foreground">
          {t('attachmentsDropped', { dropped: droppedFiles, max: maxAttachments })}
        </p>
      ) : atMaxAttachments && (
        <p className="mb-1 text-xs text-muted-foreground">{t('maxAttachmentsReached', { max: maxAttachments })}</p>
      )}

      {/* S8: command-candidate / 리터럴 escape 입력 affordance (시각 보조 — 전송 차단 아님) */}
      {(() => {
        const cmd = isCommand(text);
        const literal = !cmd && text.startsWith('//');
        if (!cmd && !literal) return null;
        // #2: command 입력 시 미지원 런타임 대상 감지(graceful — commandTargets 없으면 빈 배열 → 경고 미표시).
        const unsupported = cmd
          ? (commandTargets ?? []).filter((tg) => resolveRuntimeStatus(tg.runtimeType) !== 'supported')
          : [];
        if (cmd && unsupported.length > 0) {
          // warning 톤(amber) — 보내기 전 미지원 안내 + 런타임 설정 링크(대상 에이전트별 1행).
          return (
            <div className="mb-2 space-y-1">
              {/* story #2590(TIER1) — tint 위 계열색 글자는 text-foreground(#2420 규칙). Link는
                  조상이 bg-warning-tint인 다른 리터럴(cross-element)이라 별도 표기. */}
              {unsupported.map((tg) => (
                <div
                  key={tg.agentId}
                  className="flex items-center gap-2 rounded-lg border border-warning-border bg-warning-tint px-2.5 py-1.5 text-xs text-foreground"
                >
                  <AlertTriangle className="size-ds-icon-sm shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 text-foreground">
                    {t('commandUnsupportedWarn', {
                      agentName: tg.agentName,
                      runtime: runtimeLabel(tg.runtimeType) ?? t('runtimeUnsetLabel'),
                    })}
                  </span>
                  <Link
                    href={flatHref(`/organization/workforce/${tg.agentId}`)}
                    className="shrink-0 rounded font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {t('commandViewSettings')}
                  </Link>
                </div>
              ))}
            </div>
          );
        }
        const chip = cmd ? `/${commandName(text)}` : (dequoteLiteral(text).trimStart().split(/\s+/)[0] ?? '');
        return (
          // story #2590(TIER3) — tint 위 계열색 글자는 text-foreground(#2420 규칙).
          <div className={`mb-2 flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${cmd ? 'border-info bg-info-tint text-foreground' : 'border-border bg-ds-background text-muted-foreground'}`}>
            {cmd ? <Terminal className="size-ds-icon-sm shrink-0" aria-hidden /> : <Type className="size-ds-icon-sm shrink-0" aria-hidden />}
            <code className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-foreground">{chip}</code>
            <span>{cmd ? t('commandPreviewSendAsCommand') : t('commandPreviewSendAsLiteral')}</span>
          </div>
        );
      })()}

      {/* story #2942(2921-S5) — STEER mini-form. 챗 1급 동작(doc §2 "방향서 4문법")이라
          별도 색 언어(info 계열, command 프리뷰 칩과 같은 톤 — "이 메시지는 평범한 채팅이
          아니다"라는 신호를 재사용, 신규 색 발명 0). 대상 피커=참가자 select(신규 fetch
          0, doc §4 "참가자로 한정"), work item 피커=workItemPicker(useEntityPicker 독립
          인스턴스) 검색 결과 목록. */}
      {steerMode && (
        // story 4887 (UI-4 P5-b · AC3 «지시 대상 이름표 칩»): the steer panel (an info-coloured box: a title row, then the controls under it) is ONE chip strip — the «조종» chip, then the target and the work item on the same line (they wrap on a narrow screen). The same controls, the same data, the same `preset.steer.instruct` event: only the place and the shape changed.
        <div role="group" aria-label={t('steerPanelTitle')} data-testid="steer-strip" className="mb-2 flex flex-wrap items-center gap-1.5">
          <Chip tone="info" icon="explore" aria-hidden="true" data-testid="steer-chip">{t('steerPanelTitle')}</Chip>
          <Select
            aria-label={t('steerPanelTargetLabel')}
            value={steerTargetId}
            onChange={(e) => { setSteerTargetId(e.target.value); if (e.target.value) setSteerError(null); }}
            className="h-auto min-w-[7rem] flex-1 border-ds-line-control bg-ds-surface-sunk dark:bg-ds-surface-sunk px-2 py-1 lg:text-sm"
          >
            <option value="">{t('steerPanelTargetPlaceholder')}</option>
            {steerTargets.map((p) => (
              // story #3203(카디르 QA 블로킹) — BE가 orphan participant.name을 이제 null로
              // 실어보낸다(예전엔 uuid 앞 8자였으나 그마저 없어짐) — p.member_id 그대로 쓰면
              // 36자 uuid 전체가 노출된다(예전보다 더 심함). 사람 언어 폴백으로 통일. story
              // #3758(9번째) — resolved 비트로 갈라 그린다(participantDisplayLabel).
              <option key={p.member_id} value={p.member_id}>{participantDisplayLabel(p, tc)}</option>
            ))}
          </Select>
          <div className="relative min-w-[7rem] flex-1">
            <Input
              type="text"
              value={steerWorkItem ? steerWorkItem.title : steerWorkItemQuery}
              onChange={(e) => {
                setSteerWorkItem(null);
                setSteerWorkItemQuery(e.target.value);
                workItemPicker.setEntityQuery(e.target.value);
              }}
              onFocus={() => { if (!steerWorkItem) workItemPicker.setEntityQuery(steerWorkItemQuery); }}
              placeholder={t('steerPanelWorkItemPlaceholder')}
              aria-label={t('steerPanelWorkItemLabel')}
              className="h-auto border-ds-line-control bg-ds-surface-sunk dark:bg-ds-surface-sunk px-2 py-1 lg:text-sm"
            />
            {/* story #3000 로드맵 PR-B(L1) — 이 파일의 floating 드롭다운 4곳(작업항목·커맨드·
                멘션·엔티티 후보) 전부 --elev-overlay(오버레이 전용) 토큰으로 통일. */}
            {workItemPicker.entityResults.length > 0 && (
              <ul role="listbox" aria-label={t('steerPanelWorkItemLabel')} className="focus-inset absolute top-full left-0 z-50 mt-1 max-h-40 w-full overflow-y-auto rounded-md border border-border bg-popover shadow-[var(--elev-overlay)]">
                {workItemPicker.entityResults.map((ent) => (
                  <li key={`${ent.entity_type}:${ent.entity_id}`}>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setSteerWorkItem({ entity_type: ent.entity_type, entity_id: ent.entity_id, title: ent.title });
                        setSteerWorkItemQuery('');
                        workItemPicker.close();
                      }}
                      className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs text-foreground hover:bg-muted"
                    >
                      <span className="shrink-0 text-muted-foreground">{domainLabels.entityTypeLabel(ent.entity_type) ?? entityTypeLabel(ent.entity_type)}</span>
                      <span className="truncate">{ent.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* story 4887 (UI-4 screen PR · the approved composer): the controls and the field are ONE bordered box — the clip (+ its ▾), the steer compass when there is someone to steer, the text and a «⏎ 보내기» at the right end. */}
      <div className={`relative flex items-end gap-0.5 max-sm:flex-wrap @max-2xs:flex-wrap rounded-ds-control border border-ds-line-control ${LAYER.field} px-0.5 py-1.5 touch:py-0.5 ${FIELD_FOCUS_WITHIN}`} data-testid="chat-composer-box">
        {/* Command dropdown (선생님 B·mockup #3) — mention/entity 셸·키보드 nav 동일·command 활성=info 신호 토큰 */}
        {/* story #92f00dc4 — w-72→w-80: 서버 카탈로그 인자 힌트(예: `<스토리#> <멤버명>`)가
            추가되며 한 줄에 명령+힌트+설명이 안 맞아 줄바꿈되던 것 보정. */}
        {commandCandidates.length > 0 && (
          <ul role="listbox" aria-label={t('commandCandidatesLabel')} className="focus-inset absolute bottom-full left-8 z-50 mb-1 max-h-48 w-80 max-w-[calc(100%-2.5rem)] overflow-y-auto overflow-x-hidden rounded-md border border-border bg-popover shadow-[var(--elev-overlay)]">
            {commandCandidates.map((cmd, idx) => (
              <li key={cmd.name}>
                <button
                  type="button"
                  id={`command-opt-${idx}`}
                  role="option"
                  aria-selected={idx === commandIndex}
                  onMouseDown={(e) => { e.preventDefault(); selectCommand(cmd); }}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition ${idx === commandIndex ? 'bg-ds-action-soft' : 'hover:bg-muted'}`}
                >
                  <Terminal className="size-ds-icon-sm shrink-0 text-muted-foreground" aria-hidden />
                  {/* story #92f00dc4(doc exec-command-final-spec-92f00dc4 §①) — 커맨드명
                      mono+primary·인자 힌트 mono+muted(있을 때만)·설명은 우측 정렬. */}
                  <span className="shrink-0 font-mono text-xs font-semibold text-primary">/{cmd.name}</span>
                  {/* story 4887 (UI-4 P1) — the argument hint is the part that may be long (`/priority ‹스토리#› ‹critical|high|medium|low›` ran past the list's width and was cut mid-word):
                      it now takes what is left and ends in «…» (the whole hint stays on the title); the name and the description keep their room. */}
                  {cmd.argHintKey ? (
                    <span title={t(cmd.argHintKey)} className="min-w-0 truncate whitespace-nowrap font-mono text-editorial-meta text-muted-foreground">{t(cmd.argHintKey)}</span>
                  ) : null}
                  <span className="ml-auto max-w-[45%] shrink-0 truncate pl-2 text-editorial-meta text-foreground">{t(cmd.descKey)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Mention dropdown 실패 상태 — story #3687: 조용한 0건과 구분되는 별도 얼굴. */}
        {mentionQuery !== null && mentionLoadFailed && (
          <div role="status" className="focus-inset absolute bottom-full left-8 z-50 mb-1 w-56 max-w-[calc(100%-2.5rem)] rounded-md border border-border bg-popover px-3 py-2 text-xs text-muted-foreground shadow-[var(--elev-overlay)]">
            {t('mentionLoadFailed')}
          </div>
        )}

        {/* Mention dropdown */}
        {mentionMembers.length > 0 && (
          <ul role="listbox" aria-label={t('mentionCandidatesLabel')} className="focus-inset absolute bottom-full left-8 z-50 mb-1 max-h-48 w-56 max-w-[calc(100%-2.5rem)] overflow-y-auto rounded-md border border-border bg-popover shadow-[var(--elev-overlay)]">
            {/* story #4284(유나 판정) — 행 라벨: 이름 없는 행이 둘 이상이면 역할 라벨로 갈리지 않을 때 «· ID 앞 8자»(본문 `@…`엔 꼬리 없음). */}
            {(() => {
              const rowLabels = memberRowLabels(mentionMembers, tc, (m) => (m.role ? mentionMemberRoleLabel(m, tSettings, tOrg) : ''));
              return mentionMembers.map((m) => ({ ...m, label: rowLabels.get(m.id) ?? memberDisplayLabel(m.name, tc) }));
            })().map((member, idx) => (
              <li key={member.id}>
                <button
                  type="button"
                  id={`mention-opt-${idx}`}
                  role="option"
                  aria-selected={idx === mentionIndex}
                  onMouseDown={(e) => { e.preventDefault(); selectMention(member); }}
                  className={`w-full px-3 py-2 text-left text-sm transition ${idx === mentionIndex ? 'bg-muted text-foreground font-medium' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
                >
                  <span className="font-medium text-primary">@</span>{member.label}
                  {member.role ? <span className="ml-2 text-xs opacity-60">{mentionMemberRoleLabel(member, tSettings, tOrg)}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Entity dropdown — story #2263(C-5) ㉡: 종류별 구역(머리글)으로 묶되 열은 안 나눈다
            (entityResults가 이미 groupEntitiesByType로 그룹 순서라 렌더 순서=entityIndex 순서). */}
        {entityPicker.entityNotice && (
          <div className="absolute bottom-full left-8 z-50 mb-1 w-72 max-w-[calc(100%-2.5rem)]">
            <Banner tone="note"><span data-testid="entity-picker-notice">{entityPicker.entityNotice === 'no-project' ? t('entityDocsNoProject') : t('entityDocsUnreadable')}</span></Banner>
          </div>
        )}
        {entityPicker.entityResults.length > 0 && (
          <ul role="listbox" aria-label={t('entityCandidatesLabel')} className="focus-inset absolute bottom-full left-8 z-50 mb-1 max-h-48 w-72 max-w-[calc(100%-2.5rem)] overflow-y-auto rounded-md border border-border bg-popover shadow-[var(--elev-overlay)]">
            {entityPicker.entityResults.map((entity, idx) => {
              const EntityIcon = ENTITY_ICONS[entity.entity_type] ?? Hash;
              const isNewGroup = idx === 0 || entityPicker.entityResults[idx - 1]!.entity_type !== entity.entity_type;
              // story #2522 — 원시값(in-review 등) 노출 금지, EmbedCard와 같은 클래스의 같은
              // fix(# 피커도 같은 처방이 통한다·close-the-class).
              const statusLabel = entity.status ? translateEntityStatus(entity.entity_type, entity.status) : null;
              return (
              <li key={`${entity.entity_type}:${entity.entity_id}`}>
                {isNewGroup && (
                  <div className="sticky top-0 bg-popover px-3 pb-1 pt-2 text-editorial-meta font-semibold uppercase tracking-wide text-muted-foreground">
                    {domainLabels.entityTypeLabel(entity.entity_type) ?? entityTypeLabel(entity.entity_type)}
                  </div>
                )}
                <div className="flex items-stretch">
                <button
                  type="button"
                  id={`entity-opt-${idx}`}
                  role="option"
                  /* story d6f8e025(유나 design 지적) — 하이라이트/aria-selected를 hasNavigated에
                     게이트한다: 어포던스(화면에 "선택됨"으로 보임)가 실제 동작(Enter가 이걸
                     수락하는지)과 어긋나면 안 된다. 화살표로 능동 탐색 전엔 0번이 시각적으로도
                     "선택 안 됨" 상태라야 Enter=전송이 놀라움 없다. */
                  aria-selected={shouldHighlightEntityCandidate(idx, entityPicker.entityIndex, entityPicker.hasNavigated)}
                  onMouseDown={(e) => { e.preventDefault(); selectEntity(entity); }}
                  className={`flex min-w-0 flex-1 items-center px-3 py-2 text-left text-sm transition ${shouldHighlightEntityCandidate(idx, entityPicker.entityIndex, entityPicker.hasNavigated) ? 'bg-muted text-foreground font-medium' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
                >
                  {/* ㉠: 종류는 위 머리글의 «글자»가 1차 신호 — 이 아이콘은 어디까지나 보조. */}
                  <EntityIcon className="mr-1.5 size-ds-icon-sm shrink-0" aria-hidden />
                  <span className="font-medium">{entity.title}</span>
                  {statusLabel ? (
                    <span className="ml-2 rounded px-1.5 py-0.5 text-xs bg-muted text-muted-foreground">{statusLabel}</span>
                  ) : null}
                </button>
                {canShowAsCard(entity) && (
                  <DsButton
                    variant="quiet"
                    data-testid="entity-show-as-card"
                    aria-label={t('entityShowAsCardFor', { title: entity.title })}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { void showEntityAsCard(entity); }}
                    className="shrink-0 whitespace-nowrap rounded-none px-3 text-ds-small"
                  >
                    {t('entityShowAsCard')}
                  </DsButton>
                )}
                </div>
              </li>
              );
            })}
          </ul>
        )}

        {/* Attach — story 4887 (UI-4 P5-a · AC3 «클립 분할»): the clip opens the file window AT ONCE (one action — a click, a tap, Enter or Space on the focused button: it is a native button element), and the ▾ beside it holds the other way in, «스토리지에서 선택». It was a menu first — clip → «파일 업로드» → file window: one hand more for the common case. The info tint (목업 .iconbtn.on) follows the storage picker being open. */}
        {chatOnly && onUploadFile ? (
          <IconButton
            icon="attach_file"
            label={t('chatOnlyAttachFile')}
            data-testid="chat-attach-file"
            disabled={disabled || sending || atMaxAttachments}
            onClick={() => fileInputRef.current?.click()}
            className="flex-shrink-0"
          />
        ) : null}
        {chatOnly ? null : <div
          data-testid="chat-attach-split"
          className={`flex flex-shrink-0 items-center rounded-md transition-colors ${toolsOpen ? '' : 'kbd:hidden'} ${
            attachMenuOpen || pickerOpen ? 'bg-info-tint text-foreground' : 'text-muted-foreground'
          }`}
        >
          <IconButton
            icon="attach_file"
            label={t('attachMenuUpload')}
            data-testid="chat-attach-upload"
            disabled={disabled || atMaxAttachments}
            onClick={() => fileInputRef.current?.click()}
            // the ds IconButton paints its own ink colour, so the split's «open» tint (the container's text-info) must be passed on to it, or only the ▾ turns blue
            className={`rounded-l-md rounded-r-none ${attachMenuOpen || pickerOpen ? 'text-info hover:text-info' : ''}`}
          />
          <DropdownMenu open={attachMenuOpen} onOpenChange={setAttachMenuOpen}>
            <DropdownMenuTrigger
              ref={attachMoreRef}
              type="button"
              data-testid="chat-attach-more"
              disabled={disabled}
              aria-label={t('attachMenuLabel')}
              className="inline-flex items-center justify-center rounded-r-md px-1.5 py-1.5 transition-colors hover:bg-ds-surface-soft hover:text-foreground disabled:opacity-40 touch:min-h-11 touch:min-w-11"
            >
              <ChevronDown className="size-ds-icon-sm" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" sideOffset={8} className="w-52">
              <DropdownMenuItem
                disabled={!projectId}
                onClick={() => {
                  setAttachMenuOpen(false);
                  setPickerOpen(true);
                }}
              >
                <FolderOpen className="size-ds-icon-sm text-info" aria-hidden />
                {t('attachMenuStorage')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>}

        {/* STEER 토글 — story #2942(2921-S5). doc §4: 대상이 0명(본인만 있는 대화 등)이면
            발행 자체가 원천 불가라 토글을 안 보인다(죽은 버튼 금지). */}
        {steerTargets.length > 0 && (
          <button
            type="button"
            disabled={disabled}
            aria-label={t('steerToggleLabel')}
            aria-pressed={steerMode}
            onClick={() => {
              setSteerMode((v) => !v);
              setSteerError(null);
            }}
            // a 44 × 44 press on a touch screen (it was 28 × 28 — the phone-bar spec's «every press ≥ 44» found it)
            className={`flex-shrink-0 rounded-md p-1.5 transition-colors disabled:opacity-40 touch:inline-flex touch:min-h-11 touch:min-w-11 touch:items-center touch:justify-center ${toolsOpen ? '' : 'kbd:hidden'} ${
              steerMode ? 'bg-info-tint text-foreground' : 'text-muted-foreground hover:bg-ds-surface-soft hover:text-foreground'
            }`}
          >
            <Compass className="size-ds-icon-sm" />
          </button>
        )}
        {/* story 5148 — while the soft keyboard is up: the tools (clip · ▾ · compass) are ONE button beside the field. Pressed, they come back in their own row (the field takes its full row again); the keyboard going folds them again.
            The press must not take the focus from the field (it would close the keyboard): the same guard as the send button's. Drawn only while folded-capable (`hidden kbd:inline-flex`). */}
        {chatOnly ? null : <IconButton
          icon="add"
          label={t('inputToolsToggle')}
          data-testid="chat-tools-fold"
          aria-expanded={toolsOpen}
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setToolsOpen((v) => !v)}
          className={`hidden kbd:inline-flex ${toolsOpen ? 'bg-info-tint text-foreground' : ''}`}
        />}
        {/* story #2805 — accept로 확장자를 좁혀도 실제 게이트가 아니다(드래그앤드롭·붙여넣기는
            원래 accept를 안 타 이미 임의 파일 첨부가 가능했고, 서버도 타입 allowlist가 없다).
            좁은 accept는 그저 "피커 버튼으로 고를 수 있는 파일"만 실제와 불일치시켰다 — docx/pptx
            뷰어가 나온 날 정작 피커로는 그 파일을 못 고르던 사고. 세 경로(피커·드롭·붙여넣기)의
            실제 동작을 일치시키기 위해 accept를 없앤다. */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleFileChange}
        />

        {/* Textarea */}
        <Textarea
          ref={textareaRef}
          rows={1}
          value={text}
          aria-controls={commandCandidates.length > 0 ? 'command-opt-0' : mentionMembers.length > 0 ? 'mention-opt-0' : entityPicker.entityResults.length > 0 ? 'entity-opt-0' : undefined}
          aria-activedescendant={
            commandCandidates.length > 0 ? `command-opt-${commandIndex}`
              : mentionMembers.length > 0 ? `mention-opt-${mentionIndex}`
              : entityPicker.entityResults.length > 0 ? `entity-opt-${entityPicker.entityIndex}`
              : undefined
          }
          onChange={(e) => handleTextChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={() => {
            // story 4510: one pending close at a time, and cleared when the component goes (blurCloseTimer effect above)
            if (blurCloseTimer.current !== null) window.clearTimeout(blurCloseTimer.current);
            blurCloseTimer.current = window.setTimeout(() => {
              blurCloseTimer.current = null;
              setMentionQuery(null);
              setMentionMembers([]);
              entityPicker.close();
              setCommandQuery(null);
            }, 150);
          }}
          // story 5143: the box is NOT locked while a send is out — a focused element that turns `disabled` loses the keyboard focus (measured in Chromium: blur + activeElement = body, and it is not given back when the box is enabled again; on a phone the soft keyboard goes down with it). Only the parent's `disabled` still switches it off. What is typed in that breath is the next message: the send takes off only the words it sent (takeOffSent)
          disabled={disabled}
          aria-busy={sending || steerSending || undefined}
          placeholder={steerMode ? t('steerPanelInstructionPlaceholder') : (placeholder ?? t('inputPlaceholderMobile'))}
          // story 5031 (C1 2b): the same two-row layout applies in a NARROW CONTAINER (`@max-2xs` = under 288 px — the kit's 256 thread slot, whose slot wrapper is the `@container`): a 256 px slot left the field 87 px wide beside the buttons.
          // story 4906 (Yuna lap 3): on a phone the text is written FROM THE LEFT AT THE TOP of the box — the field takes the whole first row (`max-sm:order-first` + `flex-[1_1_100%]`) and the clip · ▾ · compass row sits under it with the send button at the right end; from `sm` up the one row is as before
          className={`min-h-9 touch:min-h-ds-touch max-h-40 flex-1 resize-none border-0 bg-transparent px-1 py-1.5 shadow-none placeholder:truncate focus-visible:border-transparent focus-visible:ring-0 disabled:opacity-40 dark:bg-transparent max-sm:order-first max-sm:flex-[1_1_100%] ${toolsOpen ? '' : 'max-sm:kbd:flex-[1_1_0%]'} @max-2xs:order-first @max-2xs:flex-[1_1_100%]`}
        />

        {chatOnly && sending && !messageOut && pendingFiles.length > 0 && (
          <span role="status" data-testid="chat-files-going" className="self-center break-keep text-ds-small text-ds-ink-3">{t('chatOnlyFilesGoing')}</span>
        )}
        {/* Send — a words button at the right end of the box (the Enter key still sends; Shift+Enter breaks the line) */}
        <DsButton
          type="button"
          variant={(steerMode ? canSteerSend : canSend) ? 'primary' : 'quiet'}
          className="flex-shrink-0 px-3 disabled:border-transparent max-sm:ms-auto @max-2xs:ms-auto"
          // story 5143: pressing the button must not move the focus off the box. Measured in Chromium (mouse and touch emulation): without a guard the focus goes to the button and the box gets a blur — on a finger that is the compat `mousedown` that follows `touchend`.
          // A guard on `pointerdown` keeps the focus before any of that (and cancels the compat mouse events — the click still comes); the `mousedown` one is the same for an engine that sends the mouse event without a pointer event first. `touchstart` cannot carry it: a cancelled touchstart drops the click.
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void (steerMode ? handleSendSteer() : handleSend())}
          disabled={steerMode ? !canSteerSend : !canSend}
          aria-label={t('sendAction')}
          data-testid="chat-send"
        >
          <span aria-hidden>⏎</span>
          <span className="max-sm:sr-only @max-2xs:sr-only">{t('sendAction')}</span>
        </DsButton>
      </div>
    </div>
  );
}
