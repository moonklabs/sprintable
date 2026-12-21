'use client';

import { firstGraphemes } from '@/lib/first-graphemes';
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatViewerRelativeTime } from '@/lib/storage/format';
import { useMemberNameFallback } from '@/hooks/use-member-name-fallback';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { AlertTriangle, ArrowLeftRight, Check, ChevronDown, GitFork, Loader2, MoreHorizontal, Paperclip, Plus, Tag, X } from 'lucide-react';
import { UnnamedMemberIcon } from '@/components/shared/unnamed-member-icon';
import type { KanbanStory, KanbanMember, DependencyEdge, GateItem } from './types';
import { normalizeAssigneePatch } from './types';
import type { SendAttachment } from '@/hooks/use-chat-sse';
import { getFileIcon } from '@/lib/file-icon';
import { imageFilesFromClipboard } from '@/lib/clipboard-image';
import { parseCursorMeta } from '@/lib/pagination';
import { AttachmentImage } from '@/components/chat/attachment-image';
import { AttachmentFile } from '@/components/chat/attachment-file';
import { EntityChip, getEntityHref } from '@/components/chat/embed-card';
import { parseEntityRef } from '@/components/chat/entity-ref';
import { ReferenceDropNotice, parseDroppedReferences, type DroppedReference } from '@/components/chat/reference-drop-notice';
import { LABEL_PRESET_COLORS, type LabelData } from '@/components/ui/label-chip';
import { DependencyGraph } from './dependency-graph';
import { OutcomeResultCard, type OutcomeResult } from '@/components/outcome/outcome-result-card';
import { StoryHypothesesSection } from '@/components/hypotheses/story-hypotheses-section';
import { StoryInsightsCompareSection } from '@/components/insights-board/story-insights-compare-section';
import { StoryMergeGate } from '@/components/cage/story-merge-gate';
import { EvidenceSection } from '@/components/verify/evidence-section';
import { ChatProofSection, parseStoryProofReferences } from '@/components/verify/chat-proof-section';
import { pickRelevantMergeGate } from '@/services/verify';
import type { WorkcellMessage, WorkcellPipelineStage } from '@/components/workcell/workcell';
import { WorkcellFold } from '@/components/workcell/workcell-fold';
import { useSseNotifications } from '@/hooks/use-sse-notifications';
import type { ProofState, ProofCapsuleEvidence, ProofCapsuleGate, ProofCapsuleProps } from '@/components/proof-capsule/proof-capsule';
import type { TrustSealClaimedProps, TrustSealVerifiedProps } from '@/components/verify/trust-seal';
import { initials, formatDate } from '@/lib/storage/format';
import { formatAtLeast } from '@/lib/format-at-least';
import { cn } from '@/lib/utils';
import { HOVER_REVEAL, HOVER_REVEAL_HIT } from '@/lib/hover-reveal';
import { actorRowLabels, memberDisplayLabel, memberLookup, memberRowLabels } from '@/lib/member-display';
import { ArtifactSection } from '@/components/canvas/artifact-section';
import { StuckHandoffSection } from '@/components/cage/stuck-handoff-section';
import { EntityBacklinksSection } from '@/components/shared/entity-backlinks-section';
import { ConceptCardSection } from '@/components/kanban/concept-card-section';
import { RejectedRelationsSection } from '@/components/shared/rejected-relations-section';
import { StoryOriginSection } from '@/components/shared/story-origin-section';
import { EntityAwareTextarea } from '@/components/shared/entity-aware-textarea';
import { EntityDispatchPanel } from '@/components/dispatch/entity-dispatch-panel';
import { RecipeStartSection } from '@/components/kanban/recipe-start-section';
import { PrLinkSection } from '@/components/integrations/pr-link-section';
import { Button } from '@/components/ds/button';
import { LAYER } from '@/components/ds/layers';
import { Input, Textarea } from '@/components/ds/input';
import { isImeComposing } from '@/lib/ime-composition';
import { Chip } from '@/components/ds/chip';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ds/menu';
import { COLUMNS } from './types';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { ConfirmDialog } from '@/components/ds/dialog';
import { useToast } from '@/components/ui/toast';
import { useSyntheticParentTabHistory } from '@/hooks/use-synthetic-parent-tab-history';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import { useFieldDraft } from '@/hooks/use-field-draft';
import { leaveMultilineFieldOnEsc } from '@/lib/inner-layer-esc';
import { HumanOnlyAction } from '@/components/ui/human-only-action';
import { useOrgSyncVersion } from '@/lib/project-context-client';
import { fetchWithAuth } from '@/lib/db/client';
import { isSystemPublisher } from '@/lib/runtime-capabilities';
import { useFlatHref } from '@/hooks/use-flat-href';
import { useViewerTimeZone } from '@/components/viewer-time-zone';

export interface Task {
  id: string;
  title: string;
  status: string;
}

interface Comment {
  id: string;
  content: string;
  created_by: string;
  created_at: string;
}

interface Activity {
  id: string;
  activity_type: string;
  old_value: string | null;
  new_value: string | null;
  created_by: string;
  created_at: string;
}

interface StoryDetailPanelProps {
  story: KanbanStory;
  tasks: Task[];
  /** story #3703(FE 완전성-정직, 유나 § 2026-09-08) — /api/tasks의 meta.totalCount(story_id
   * 지정 시 BE가 항상 반환, route.ts:110-119). 탭 라벨이 로드된 tasks.length가 아니라 이
   * 진짜 총계를 말해야 「Tasks (20)」이 "총 20개"로 오독되지 않는다. 호출부가 안 넘기면
   * (null/undefined) tasks.length로 자연 폴백 — 하위호환. */
  tasksTotalCount?: number | null;
  /** story #3709(FE 완전성-정직, 3704 후속) — 조회 중(응답 前)엔 tasks=[]·tasksTotalCount=null이
   * «정말 0개»(빈 상태)와 구별이 안 갔다 — 호출부가 이 값을 true로 넘기는 동안은 빈 상태
   * 대신 「불러오는 중」을 그린다. 기본 false — 안 넘기는 호출부는 회귀 0(항상 «조회 끝난
   * 것»으로 취급, 기존 동작 그대로). */
  tasksLoading?: boolean;
  nextTasksCursor?: string | null;
  loadingMoreTasks?: boolean;
  onLoadMoreTasks?: () => void;
  onClose: () => void;
  onStoryUpdate?: (updated: KanbanStory) => void;
  onDeleteSuccess?: (storyId: string) => void;
  memberMap?: Record<string, KanbanMember>;
  /** [SID:4300] memberMap(프로젝트 범위)을 다 받았는지. 받기 전엔 «표에 없음»을 판단하지 않는다(기본 true — 보드는 표를 받은 뒤 패널을 연다). */
  memberMapLoaded?: boolean;
  members?: KanbanMember[];
  storyMap?: Record<string, { title: string; status: string }>;
  epicMap?: Record<string, string>;
  sprintMap?: Record<string, string>;
  onNavigate?: (storyId: string) => void;
  projectId?: string;
  /** story #3289(도메인탈고정·축1 Phase1 FE잔여) — org별 status 라벨 오버라이드 조회 함수
   * (useOrgDomainLabels().statusLabel), story-card.tsx의 getStatusLabel과 동형. 없으면
   * (undefined) 기존 t(...) canonical 문구 그대로(회귀 0) — localStatus 자체(판정/색상)는
   * 안 바뀐다, 표시 텍스트만. */
  getStatusLabel?: (canonicalSlug: string) => string | undefined;
  /** story #3289 AC2 — org 엔티티명 라벨 오버라이드(useOrgDomainLabels().entityTypeLabel).
   * description/AC 편집기의 `#` 피커(EntityAwareTextarea)로 그대로 물려준다. */
  getEntityTypeLabel?: (canonicalSlug: string) => string | undefined;
  /** story #2354 — 갈래 보기의 «지도 위에 겹치는» 소형 팝오버 모드. 생략하면 기존 전체화면
   * 드로어(칸반 그대로, 회귀 없음). 값을 주면 배경 딤을 없애고(지도를 «가리지» 않는다),
   * «top+height 확정값»만 받아 그대로 스타일에 적용한다 — 위/아래 반전 판단(클릭한 노드가
   * 뷰포트 위쪽/아래쪽인가)과 높이 상한 계산 자체는 이 컴포넌트의 책임이 아니다(캔버스
   * 좌표 지식을 이 공용 컴포넌트에 들이지 않는다, 호출부=flow-client.tsx가 노드 DOM
   * 위치를 안다). top+heightPx(px, 확정)를 쓰는 이유 — top/bottom 자동조합은 높이가
   * 암묵값이 되어 내부 `h-full` flex 레이아웃(헤더 고정+본문 스크롤)이 깨진다. */
  overlayPosition?: { top: number; heightPx: number };
}

/** story 4945 — ⌘Enter / Ctrl+Enter in the description · acceptance-criteria editor saves it (the comment box already does). An IME's Enter is a letter-confirm key, never a save. */
function saveOnCmdEnter(e: React.KeyboardEvent<HTMLElement>, saving: boolean, save: () => void | Promise<void>) {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || isImeComposing(e)) return;
  // 글 칸에서 누른 것만 — 취소 단추 같은 곳의 ⌘Enter는 저장이 아니다. 그리고 `#` 피커가 이미 이 Enter를 먹었으면(preventDefault) 저장하지 않는다(고른 참조가 낡은 초안으로 덮이며 창이 닫힘).
  if (e.defaultPrevented || !(e.target instanceof HTMLTextAreaElement)) return;
  e.preventDefault();
  if (!saving) void save();
}

function taskTone(status: string) {
  if (status === 'done') return 'bg-ds-done';
  if (status === 'in-progress') return 'bg-ds-info'; // story #2023 ⓑ: 진행중=시스템 상태(L5), 브랜드 아님
  return 'bg-ds-line-control';
}

// BE _MAX_STORY_ATTACHMENTS 정합 (schemas/story.py)
const STORY_ATTACHMENT_LIMIT = 10;

// story #2269(C-11) AC0-2 보너스 발견: `entity:story:<uuid>` 새 형식 링크의 href가 두 겹
// 필터에 막혀 있었다(EntityChip 경로가 chat-bubble.tsx 전용이던 이유 — description/AC
// 뷰어엔 안 뚫려 있었다) —
//   ①react-markdown 자체의 `urlTransform`(기본값 `defaultUrlTransform`)이 http/https 등
//     "안전 프로토콜"이 아니면 href를 통째로 빈 문자열로 지운다(rehype 단계보다 먼저 작동).
//   ②그걸 통과해도 rehype-sanitize의 defaultSchema가 protocols.href에 http/https/irc/ircs/
//     mailto/xmpp만 허용해 다시 지운다.
// 그래서 chat-bubble.tsx는 이미 `urlTransform` 오버라이드를 갖고 있었다(그쪽엔 ②가 아예
// 없다 — 이 컴포넌트는 rehypeSanitize를 쓰는 게 다른 점) — 이 컴포넌트는 둘 다 뚫어야 한다.
// `descriptionSanitizeSchema`는 ②를 위한 것이고, 아래 `DescriptionViewer`의 `urlTransform` prop이
// ①을 위한 것 — 두 겹 다 `entity:` 하나만 추가로 열고 그 외(특히 javascript:/data:)는
// 원래 막던 대로 둔다(뮤테이션 자가검증: description-viewer.test.tsx의 "javascript:/data:
// href는 여전히 막힌다" 테스트가 그 증거).
// story #2269(C-11) AC0-2 축B(2026-07-29, PO 지적) — `bare-number:` 도 같은 두 겹 필터를
// 통과해야 한다(entity:와 동일 이유). `#<번호>`를 render-time에 `[#번호](bare-number:번호)`
// 로 치환(`prepareBareNumberRefs`)해 이 스킴으로 태우므로 여기서도 열어야 한다.
const descriptionSanitizeSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), 'entity', 'bare-number'],
  },
};

// story #2269(C-11) AC0-3 세는 정의(backend `mention_parser._BARE_STORY_NUMBER_RE`/
// `_redact_code_spans`와 1:1 대응 — 정의가 두 곳에 따로 있으면 그 자체가 드리프트 위험이라
// 정규식을 문자 그대로 포트했다). word-boundary로 `##`·`foo#123` 오탐 배제, 코드블록/인라인
// 코드 안은 참조 아님으로 제외.
const BARE_STORY_NUMBER_RE = /(?<![\w#])#(\d+)\b/g;
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```/g;
const INLINE_CODE_SPAN_RE = /`[^`\n]*`/g;

function redactCodeSpans(content: string): string {
  const blank = (m: string) => ' '.repeat(m.length);
  return content.replace(FENCED_CODE_BLOCK_RE, blank).replace(INLINE_CODE_SPAN_RE, blank);
}

// story #2269(C-11) AC0-2 축B — chat-bubble.tsx의 `prepareMentions()`(@name → [@name]
// (mention:name))와 동형. `#2258` 을 `[#2258](bare-number:2258)` 마크다운 링크 문법으로
// 바꿔 기존 `a` 오버라이드 경로에 태운다. ⛔치환은 redact된 사본에서 위치만 찾고, 실제
// 삽입은 **원문**에 대해 한다(redact가 길이를 보존하므로 위치가 그대로 대응) — 코드블록
// 안의 원문 백틱 등을 훼손하지 않기 위함.
function prepareBareNumberRefs(content: string): string {
  const redacted = redactCodeSpans(content);
  let result = '';
  let lastIndex = 0;
  BARE_STORY_NUMBER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BARE_STORY_NUMBER_RE.exec(redacted)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    result += content.slice(lastIndex, start);
    result += `[#${m[1]}](bare-number:${m[1]})`;
    lastIndex = end;
  }
  result += content.slice(lastIndex);
  return result;
}

// story #2021 후속(PO 리뷰): components 객체를 렌더 함수 안에서 인라인으로 만들면 매 렌더
// 새 함수 참조가 되어 react-markdown이 서브트리를 리마운트한다(chat-bubble 근본원인과 동형).
// 이 패널은 댓글/액티비티 폴링·낙관 업데이트로 자주 리렌더되는 화면이라 위험이 실재한다.
// 다만 여기 오버라이드는 전부 stateless 순수 태그(a도 target=_blank 평문 링크, 자체 state
// 없음)라 useMemo조차 불필요 — 모듈 스코프 상수로 끌어올려 참조를 영구 고정한다.
const descriptionViewerComponents = {
  p: ({ children }: { children?: React.ReactNode }) => <p className="mb-2 break-words text-sm leading-6 text-muted-foreground last:mb-0">{children}</p>,
  h1: ({ children }: { children?: React.ReactNode }) => <h1 className="mb-2 text-lg font-bold text-foreground">{children}</h1>,
  h2: ({ children }: { children?: React.ReactNode }) => <h2 className="mb-2 text-base font-bold text-foreground">{children}</h2>,
  h3: ({ children }: { children?: React.ReactNode }) => <h3 className="mb-1.5 text-sm font-bold text-foreground">{children}</h3>,
  ul: ({ children }: { children?: React.ReactNode }) => <ul className="mb-2 ml-4 list-disc space-y-0.5 text-muted-foreground">{children}</ul>,
  ol: ({ children }: { children?: React.ReactNode }) => <ol className="mb-2 ml-4 list-decimal space-y-0.5 text-muted-foreground">{children}</ol>,
  li: ({ children }: { children?: React.ReactNode }) => <li className="text-sm leading-6">{children}</li>,
  // story #2165: 코드블럭은 전역 스크롤바 숨김 예외.
  pre: ({ children }: { children?: React.ReactNode }) => <pre className="mb-2 overflow-x-auto scrollbar-visible rounded-lg bg-ds-surface-sunk p-3 text-editorial-ui text-foreground">{children}</pre>,
  code: ({ children }: { children?: React.ReactNode }) => <code className="rounded bg-ds-surface-sunk px-1 py-0.5 font-mono text-editorial-ui text-foreground">{children}</code>,
  blockquote: ({ children }: { children?: React.ReactNode }) => <blockquote className="mb-2 border-l-2 border-ds-line pl-3 text-muted-foreground">{children}</blockquote>,
  // 긴급 정정(2026-07-28, PO 검수): description/AC 뷰어는 부모 div에 클릭=편집모드 진입
  // onClick이 걸려 있다(1093·1140줄) — 링크가 stopPropagation 없이 렌더돼 클릭이 그대로
  // 버블링, 링크가 새 탭으로 열리는 동시에 편집모드까지 열렸다. 링크 클릭은 여기서 끊는다.
  a: ({ href, children }: { href?: string; children?: React.ReactNode }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-ds-action-text underline underline-offset-2"
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </a>
  ),
  strong: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold text-foreground">{children}</strong>,
  em: ({ children }: { children?: React.ReactNode }) => <em className="italic text-muted-foreground">{children}</em>,
  hr: () => <hr className="my-2 border-ds-line" />,
};

// story #2269(C-11) AC0 — chat-bubble.tsx의 isGhostReference와 동형(레지스트리 분리 이유는
// ChatMessage['references']와 shape은 같지만 출처가 다른 엔드포인트라 별개 타입으로 둔다).
export interface OutgoingReference {
  target_type: string;
  target_id: string;
}

function isGhostOutgoingReference(
  references: OutgoingReference[] | undefined,
  targetType: string,
  targetId: string,
): boolean {
  if (references === undefined) return false;
  const type = targetType.toLowerCase();
  const id = targetId.toLowerCase();
  return !references.some((r) => r.target_type.toLowerCase() === type && r.target_id.toLowerCase() === id);
}

// export: story #2328(C-11 ㉡층) — 후보/검색 전환 판정을 StoryDetailPanel 전체 마운트 없이
// 격리 검증하기 위함(같은 이유로 huge prop surface라 전체 마운트 테스트가 비실용적). 유나
// 규격 ①③: 2글자 미만(빈 입력·1글자·다 지운 것 — 한 상태)이면 후보, 아니면 검색 결과 —
// 섞지 않는다. 트림 후 판정(공백만 있는 입력도 "미만"으로 취급).
export function selectDepPickerItems<T>(
  depQuery: string,
  candidates: T[],
  searchResults: T[],
): { items: T[]; showingCandidates: boolean } {
  const showingCandidates = depQuery.trim().length < 2;
  return { items: showingCandidates ? candidates : searchResults, showingCandidates };
}

interface RawStoryRow {
  id: string;
  title: string;
  is_reference_candidate?: boolean;
  matched_snippet?: string | null;
}

// export: story #2328 — BE(PR#2659)는 필터링이 아니라 재정렬만 하므로(boost_candidates_from을
// 줘도 전체 목록이 돌아온다), is_reference_candidate===true인 것만 FE가 직접 골라낸다.
// 자기 자신 제외 + 상한 6(기존 검색 결과와 동일 cap, story-detail-panel.tsx:501)은 그대로.
export function extractReferenceCandidates(rows: RawStoryRow[], selfId: string): { id: string; title: string; matched_snippet?: string | null }[] {
  return rows
    .filter((s) => s.id !== selfId && s.is_reference_candidate === true)
    .slice(0, 6)
    .map((s) => ({ id: s.id, title: s.title, matched_snippet: s.matched_snippet }));
}

// export: 회귀 테스트(부모 클릭=편집모드 진입 wrapper 안에서 링크 클릭이 전파를 끊는지)를
// StoryDetailPanel 전체 마운트 없이 격리 검증하기 위함(story-detail-panel.tsx는 huge prop
// surface라 전체 마운트 테스트가 비실용적) — 동작 변경 없는 순수 export 추가.
//
// story #2269(C-11) AC0: `references`는 GET /api/stories/{id}/references?direction=outgoing
// 응답(이 story의 outgoing 참조 전체) — undefined면 유령 판정을 보류한다(#2622와 동일 폴백
// 원칙). `bareNumberTargets`는 같은 응답의 형제 필드(번호→story_id, AC0-2 축B) — undefined면
// `#<번호>` 치환 자체를 보류한다(축A 결과 없이 렌더하면 전부 거짓 유령이 된다). entity:/
// bare-number: 링크 렌더는 `a` 오버라이드 하나만 이 값들에 의존하므로 그 함수만 useMemo로
// 새로 만들고 나머지(descriptionViewerComponents)는 그대로 재사용해 리마운트 표면을 최소화.
export function DescriptionViewer({
  description, references, bareNumberTargets,
}: {
  description: string;
  references?: OutgoingReference[];
  bareNumberTargets?: Record<string, string>;
}) {
  const flatHref = useFlatHref(); // story #4231 3차 — 엔티티 링크(문서 · flat)는 현재 프로젝트를 싣는다
  const components = useMemo(() => ({
    ...descriptionViewerComponents,
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
      // story #2269(C-11) AC0-2 축B — `prepareBareNumberRefs`가 만든 `bare-number:<번호>`
      // 토큰. `bareNumberTargets`에 매칭되면 정상 칩(entityId=uuid), 없으면(미해소·미로드
      // 둘 다) **유령 칩**으로 그린다 — entityId 없이 ghost=true(EntityChip의 ghost 분기는
      // entityId를 아예 안 쓴다). ⛔"삭제됨"이 아니라 "대상이 없습니다"(EntityChip 기존
      // 문구, 시제 중립) 그대로 재사용 — PO 우려(「삭제됨」처럼 보이면 거짓)를 위해 새 문구를
      // 발명하지 않고 기존 문구가 이미 시제 중립임을 그대로 쓴다(문구 변경 0).
      const bareMatch = href?.match(/^bare-number:(\d+)$/);
      if (bareMatch) {
        const number = bareMatch[1]!;
        const targetId = bareNumberTargets?.[number];
        return (
          <span onClick={(e) => e.stopPropagation()}>
            <EntityChip
              entityType="story"
              entityId={targetId}
              label={`#${number}`}
              href={targetId ? getEntityHref('story', targetId, flatHref) : null}
              ghost={!targetId}
            />
          </span>
        );
      }
      // story #2888(S2a) — 파싱은 parseEntityRef SSOT(chat-bubble.tsx·embed-card.tsx와 공유,
      // 정규식 정의 1곳). ghost 판정(isGhostOutgoingReference)은 이 화면 고유 축(story 서술의
      // «나가는» 참조)이라 EmbedRenderer 결정 트리와는 별개 — 그대로 둔다.
      const ref = parseEntityRef(href);
      // ⛔asset은 reference_registry.ENTITY_RESOLVERS 밖의 FE 전용 타입(mention_parser.py
      // 주석 참조) — chat-bubble.tsx와 동일하게 일반 EntityChip 경로를 안 태운다.
      if (ref && ref.entityType.toLowerCase() !== 'asset') {
        const ghost = isGhostOutgoingReference(references, ref.entityType, ref.entityId);
        return (
          // 긴급 정정(2026-07-28) 재발 방지 — 부모 div의 편집모드 진입 onClick으로 버블링 금지.
          <span onClick={(e) => e.stopPropagation()}>
            <EntityChip entityType={ref.entityType} entityId={ref.entityId} label={String(children)} href={getEntityHref(ref.entityType, ref.entityId, flatHref)} ghost={ghost} />
          </span>
        );
      }
      return descriptionViewerComponents.a({ href, children });
    },
  }), [references, bareNumberTargets, flatHref]);

  // bareNumberTargets가 아직 없으면(미로드) 치환을 보류 — #<번호>는 그대로 평문(#2622와
  // 동일 폴백 원칙, 미판정을 유령으로 지어내지 않는다).
  const prepared = bareNumberTargets !== undefined ? prepareBareNumberRefs(description) : description;

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[[rehypeSanitize, descriptionSanitizeSchema]]}
      urlTransform={(url) => (url.startsWith('entity:') || url.startsWith('bare-number:') ? url : defaultUrlTransform(url))}
      components={components}
    >
      {prepared}
    </ReactMarkdown>
  );
}

/** story #4345 — `incoming`이 `current`보다 옛 판인가(둘 다 `updated_at`이 있을 때만 · 같으면 옛것 아님). 서버 판은 갱신마다 단조 증가. */
function isOlderStory(incoming: Pick<KanbanStory, 'updated_at'>, current: Pick<KanbanStory, 'updated_at'>): boolean {
  if (!incoming.updated_at || !current.updated_at) return false;
  const a = Date.parse(incoming.updated_at);
  const b = Date.parse(current.updated_at);
  return Number.isFinite(a) && Number.isFinite(b) && a < b;
}

/** story 4906 ⑩ — the trust-pipeline step a status comes straight from (backend trust_pipeline.derive_trust_stage: queued ← backlog / ready-for-dev · running ← in-progress · claimed_done ← in-review).
 * The Workcell gauge caption uses the story's STATUS word only while the pipeline stage is the one this status maps to. */
/** 4908 — 머리 상태 칩의 색. 색은 «뜻»일 때만: 일하는 중 = action(점 + 글) · 끝남 = done · 나머지는 중립. 낱말은 언제나 같이 간다(색만으로 말하지 않는다). */
const STATUS_CHIP_TONE: Record<string, 'neutral' | 'action' | 'done'> = {
  'in-progress': 'action',
  done: 'done',
};

const STATUS_BACKED_STAGE: Record<string, WorkcellPipelineStage | undefined> = {
  backlog: 'queued', 'ready-for-dev': 'queued', 'in-progress': 'running', 'in-review': 'claimed_done',
};

export function StoryDetailPanel({ story, tasks, tasksTotalCount = null, tasksLoading = false, nextTasksCursor = null, loadingMoreTasks = false, onLoadMoreTasks, onClose, onStoryUpdate, onDeleteSuccess, memberMap: projectMemberMap = {}, memberMapLoaded = true, members = [], storyMap = {}, epicMap = {}, sprintMap = {}, onNavigate, projectId, overlayPosition, getStatusLabel, getEntityTypeLabel }: StoryDetailPanelProps) {
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const t = useTranslations('board');
  // story #3776(1층B) — "닫기"/"취소", common ns의 기존 close/cancel 키 재사용.
  const tc = useTranslations('common');
  const locale = useLocale();
  const displayTimezone = useViewerTimeZone(); // story #4443 PR2b — the viewer's zone (null until known)
  // story #1959(P2-S3): 딥링크 매니페스트(story_detail→parentTab=all) — 콜드 진입 시 "전체"
  // 탭 루트를 BACK 대상으로 선주입. 카드 클릭으로 연 경우(history.length>1)는 no-op.
  useSyntheticParentTabHistory('/more');
  // story #2061 — 이 컴포넌트의 마운트 자체가 "열림"이라 active는 상수 true. Esc는 이미
  // 위(편집모드 우선 취소) 자체 핸들러가 있어 여기선 Tab 트랩+포커스 반환만 담당한다
  // (handleEscape:false — 이중 핸들러로 편집모드 취소 로직을 건너뛰지 않도록).
  const panelTrapRef = useFocusTrap(true, onClose, { handleEscape: false });
  const { addToast } = useToast();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [comments, setComments] = useState<Comment[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  // [SID:4300] 이름표 = 넘겨받은 프로젝트 범위 + 이 패널에 보이는 id가 거기 없을 때만 조직 범위(권한 회수 · 다른 프로젝트 에이전트).
  // 보드로 열든 흐름 그래프로 열든 같은 이름이 서게 패널 안에서 채운다. 담당자 «고르는» 목록(members)은 프로젝트 범위 그대로.
  // OrgMember는 KanbanMember와 같은 모양({id, name, type, runtime_type} · #4284 뒤 name nullable)이라 그대로 넘긴다.
  const { orgId } = useDashboardContext();
  const nameFallback = useMemberNameFallback(orgId, projectMemberMap, [
    story.assignee_id, ...(story.assignee_ids ?? []), story.human_verified_by, story.human_owner_member_id,
    ...comments.map((c) => c.created_by), ...activities.map((a) => a.created_by),
    ...activities.flatMap((a) => (a.activity_type === 'assignee_changed' ? [a.old_value, a.new_value] : [])),
  ], memberMapLoaded);
  const memberMap = nameFallback.memberMap as Record<string, KanbanMember>;
  const memberNamesLoaded = nameFallback.loaded;
  const [nextCommentsCursor, setNextCommentsCursor] = useState<string | null>(null);
  const [nextActivitiesCursor, setNextActivitiesCursor] = useState<string | null>(null);
  const [loadingComments, setLoadingComments] = useState(false);
  const [loadingActivities, setLoadingActivities] = useState(false);
  const [loadingMoreComments, setLoadingMoreComments] = useState(false);
  const [loadingMoreActivities, setLoadingMoreActivities] = useState(false);
  // [SID:4369] 댓글 초안(디디 useFieldDraft · 유나 규칙 ④) — Esc · ✕ · 바깥 누름 · 다른 스토리로 이동으로 닫혀도 남고, 보내기 성공 때만 지운다.
  const [commentInput, setCommentInput, clearCommentDraft] = useFieldDraft({ surface: 'story-panel', targetId: story.id, field: 'comment' });
  const [submittingComment, setSubmittingComment] = useState(false);
  const [expandedActivityId, setExpandedActivityId] = useState<string | null>(null);

  // Edit state
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(story.title);
  const [savingTitle, setSavingTitle] = useState(false);
  const [savingStatus, setSavingStatus] = useState(false);
  const [localStatus, setLocalStatus] = useState(story.status);

  // story #2933 H2(P0-H) — Workcell 스테퍼(pipelineStage, H1이 story.trust_stage 직결로 배선)를
  // `story.trust_stage_changed` SSE로 라이브 갱신한다. AttentionQueueView(story #2923)와 동형
  // 패턴 — SSE payload를 신뢰의 소스로 안 쓰고(트리거로만) 실제 값은 항상 REST 재조회로 얻는다
  // (진실은 서버). undefined=아직 SSE 오버라이드 없음(story prop의 trust_stage 그대로 씀).
  const [ssePipelineStage, setSsePipelineStage] = useState<WorkcellPipelineStage | null | undefined>(undefined);
  const sseDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 더블클릭 = 열기(저장소 · 결재함 · 에이전트 목록과 같은 뜻, 5690의 꼴): 카드를 두 번 누르면 첫 클릭이 이 서랍을 열고 그 자리에 깔린 배경 막을 둘째 클릭(`detail` ≥ 2)이 눌러 서랍을 곧바로 닫았다.
  // 시간(ms)이 아니라 브라우저가 세는 클릭 횟수를 쓰되, «카드를 눌러 연 뒤 서랍 안쪽을 안 누른 동안»의 둘째 이후 클릭만 무시한다 — 서랍 안쪽 누름 · 첫 클릭의 막 누름이 표식을 지운다.
  // 서랍은 카드를 누를 때 새로 서므로(스토리마다 새로 마운트) 서 있는 순간이 곧 «카드로 막 연» 때다.
  const openedByCardRef = useRef(true);
  // PO 리뷰 MEDIUM(PR#3363, 2026-08-22) — story.id 변경 시 「대기 중 타이머」는 지워져도
  // 「이미 발화해 in-flight인 fetch」는 못 막는다. 늦게 도착한 응답이 새 story 패널에 옛
  // story의 stage를 override로 붙이는 레이스였다 — 해소 시점에 「fetch를 쏜 id == 지금 보고
  // 있는 id」를 대조해야 진짜로 막힌다(리셋만으론 pre-fetch 케이스만 덮고 in-flight는 못 덮음).
  const currentStoryIdRef = useRef(story.id);
  // PO 리뷰 확장(PR#3363 codex 교차모델, 2026-08-22) — 위 currentStoryIdRef 가드는 "다른
  // story로 전환"만 막는다. 같은 story에 연속 발화한 두 SSE 이벤트(E1 debounce 만료→fetchA
  // in-flight 상태에서 E2 도착→fetchB 발사)의 응답이 네트워크에서 역순 도착하면(B 먼저,
  // A 나중) — 둘 다 firedForId가 같아 위 가드를 통과하고, 나중에 도착한(=먼저 쏜, 더 옛
  // stage인) A가 이미 반영된 B(더 신선한 stage)를 덮어써 부당 회귀한다(다음 SSE 없으면
  // 자체 회복 안 됨). 처방: AbortController로 in-flight 자체를 최대 1개로 강제 — 새 fetch를
  // 쏘기 직전 이전 컨트롤러를 abort하면 오래된 fetch는 AbortError로 죽어 절대 응답을
  // 반영하지 못한다(순서 문제가 "가장 최근 것만 살아있다"는 불변식으로 구조적 소멸).
  const fetchAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    currentStoryIdRef.current = story.id;
    setSsePipelineStage(undefined);
    return () => {
      if (sseDebounceRef.current) clearTimeout(sseDebounceRef.current);
      fetchAbortRef.current?.abort();
    };
  }, [story.id]);

  const handleTrustStageChanged = useCallback((_eventName: string, data: unknown) => {
    if (typeof data !== 'object' || data === null) return;
    if ((data as Record<string, unknown>)['story_id'] !== story.id) return;
    const firedForId = story.id; // 클로저 캡처 — 이 콜백은 story.id별로 useCallback 재생성됨.
    if (sseDebounceRef.current) clearTimeout(sseDebounceRef.current);
    sseDebounceRef.current = setTimeout(() => {
      sseDebounceRef.current = null;
      // 이전 in-flight fetch를 abort — 동시 in-flight 0건 불변식(위 주석). 새 컨트롤러로 교체.
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      // story #2933 H2(PO 조건②) — 재파생 폴백 없음: SSE payload의 new_stage를 바로 안 쓰고
      // (그 값은 트리거일 뿐), get_story(H1이 trust_stage 배선한 그 엔드포인트)를 다시 불러
      // BE 판정값을 그대로 반영한다. 실패하면 조용히 무시(기존 표시값 유지 — 재파생 0).
      fetchWithAuth(`/api/stories/${firedForId}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          // 레이스 가드 — fetch를 쏜 뒤 다른 story로 전환됐으면(currentStoryIdRef가 그새
          // 바뀜) 늦게 도착한 이 응답은 버린다. 새 story 패널에 옛 값이 새는 것 방지.
          if (currentStoryIdRef.current !== firedForId) return;
          const fresh = json?.data as { trust_stage?: WorkcellPipelineStage | null } | undefined;
          if (fresh && 'trust_stage' in fresh) setSsePipelineStage(fresh.trust_stage ?? null);
        })
        .catch(() => { /* 무시(abort 포함) — 기존 표시값 유지, 재파생 안 함 */ });
    }, 500);
  }, [story.id]);

  useSseNotifications({
    extraEventNames: ['story.trust_stage_changed'],
    onExtraEvent: handleTrustStageChanged,
  });

  // [SID:4369] 설명 · AC 초안(디디 useFieldDraft · 유나 (가)) — 닫는 길과 무관하게 남고 · 저장 성공 · 보이는 «취소»에서만 지운다.
  // 초안이 남은 채 다시 열면 그 칸은 편집 모드로 초안을 보여 준다(서버 글이 바뀌었어도 초안 · 합치기 없음 = 저장하면 덮어씀).
  const [descriptionDraft, setDescriptionDraft, clearDescriptionDraft] = useFieldDraft({ surface: 'story-panel', targetId: story.id, field: 'description' }, story.description ?? '');
  const [acDraft, setAcDraft, clearAcDraft] = useFieldDraft({ surface: 'story-panel', targetId: story.id, field: 'acceptance-criteria' }, story.acceptance_criteria ?? '');
  const [editingDescription, setEditingDescription] = useState(() => descriptionDraft !== (story.description ?? ''));
  const [savingDescription, setSavingDescription] = useState(false);
  const [editingAC, setEditingAC] = useState(() => acDraft !== (story.acceptance_criteria ?? ''));
  const [savingAC, setSavingAC] = useState(false);
  // story #178c7c6d(3015②) — Workcell Brief의 "더 보기"가 위임할 기존 본문 섹션 앵커.
  // ref 기반(전역 DOM id 아님) — 이 패널이 kanban/epic-swimlane/flow-node 여러 곳에서
  // 마운트되므로 id 충돌 없이 인스턴스별로 정확한 자기 섹션을 스크롤한다.
  const descriptionSectionRef = useRef<HTMLDivElement | null>(null);
  const acSectionRef = useRef<HTMLDivElement | null>(null);
  const scrollToDescriptionSection = useCallback(() => {
    descriptionSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  const scrollToAcceptanceCriteriaSection = useCallback(() => {
    acSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  // story #2315 — description/acceptance_criteria PATCH가 참조를 조용히 거를 수 있다(#2294와
  // 같은 병, story 저장 축). BE가 아직 사이드밴드를 안 실어도(parseDroppedReferences가 빈
  // 배열로 폴백) 안 깨지고, 실으면 바로 뜬다 — ephemeral(persist 안 함·패널 재오픈 시 소멸).
  const [referenceDropped, setReferenceDropped] = useState<DroppedReference[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [attachError, setAttachError] = useState(false);
  const attachInputRef = useRef<HTMLInputElement>(null);

  const [editingAssignee, setEditingAssignee] = useState(false);
  // E-BOARD: assignee optimistic local state — mirrors localStatus (L130). Checkmark/collapsed
  // render read this, so a click reflects immediately instead of waiting for the PATCH round-trip
  // + parent `onStoryUpdate` prop push. Decoupling from the `story` prop is what fixes "됐다 안됐다".
  const [localAssigneeIds, setLocalAssigneeIds] = useState<string[]>(() =>
    story.assignee_ids && story.assignee_ids.length > 0
      ? story.assignee_ids
      : story.assignee_id ? [story.assignee_id] : []
  );
  // 연타 race 가드: 옵티미스틱 토글의 source-of-truth. 클릭마다 동기 갱신해 같은 틱 더블클릭에서도
  // 직전 stale snapshot이 아닌 최신값 기준으로 next를 계산(함수형 업데이트와 동등한 보장).
  const assigneeIdsRef = useRef<string[]>(localAssigneeIds);

  const [deps, setDeps] = useState<DependencyEdge[]>([]);
  const [loadingDeps, setLoadingDeps] = useState(false);
  // P0-04(trust-pipeline-minimal-decision) — in-flight 전용 신뢰 칩. story #2922 W2에서
  // GateItem 전체로 넓힘(id·risk_grade도 필요 — Workcell Evidence 구획의 merge 게이트 링크/위험도).
  const [chipGates, setChipGates] = useState<GateItem[]>([]);
  const [showAddDep, setShowAddDep] = useState(false);
  const [depQuery, setDepQuery] = useState('');
  const [depQueryResults, setDepQueryResults] = useState<{ id: string; title: string }[]>([]);
  // story #2328(C-11 ㉡층, 유나 규격 2026-07-29): 검색어 2글자 미만(빈 입력·1글자·다 지운
  // 것 — 한 상태)일 때 "아무것도 안 함" 대신 이 스토리 본문에 나온 의미 후보를 보인다.
  // 패널 열 때(showAddDep true 전이) «한 번»만 불러 상태로 들고 — 이후 쿼리를 지웠다 다시
  // 비워도 재요청하지 않는다(depCandidatesFetchedRef). 후보와 검색 결과는 절대 안 섞는다 —
  // 2글자 이상이면 이 배열이 아니라 depQueryResults를 그린다(아래 렌더 분기 참조).
  const [depCandidates, setDepCandidates] = useState<{ id: string; title: string; matched_snippet?: string | null }[]>([]);
  const depCandidatesFetchedRef = useRef(false);
  const [depType, setDepType] = useState<'blocks' | 'depends_on'>('blocks');
  const [addingDep, setAddingDep] = useState(false);

  const [storyLabels, setStoryLabels] = useState<(LabelData & { itemLabelId: string })[]>([]);
  const [orgLabels, setOrgLabels] = useState<LabelData[]>([]);
  const [loadingLabels, setLoadingLabels] = useState(false);
  const [showLabelPicker, setShowLabelPicker] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState<string>(LABEL_PRESET_COLORS[0]);
  const [creatingLabel, setCreatingLabel] = useState(false);

  // story #3169(P2·prod 실사용·선생님 제보) — 확認 다이얼로그 클릭이 React state(`deleting`)
  // 재렌더 커밋 前에 두 번 처리되면(더블클릭·터치 중복 이벤트 등) `disabled={deleting}`만으론
  // 못 막는다 — ref는 동기 즉시 반영이라 같은 tick 안 두 번째 호출도 확실히 걸러낸다.
  const deletingRef = useRef(false);
  const handleDelete = useCallback(async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      const res = await fetch(`/api/stories/${story.id}`, { method: 'DELETE' });
      // story #3169 — prod 실사고: 이미 삭제된(404) 대상에 재시도 DELETE가 붙으면(이중
      // 발사·다른 화면의 잔존 표시 재클릭 등) 서버 관점에선 "지금 이 스토리가 없다"는
      // 목표 상태가 이미 달성돼 있다 — 사용자에게는 성공과 동일한 결과다. 여기서만
      // generic 실패 토스트(#2485)를 건너뛰고 성공 경로(뷰 제거+패널 닫기)와 합류시킨다.
      if (!res.ok && res.status !== 404) {
        // story #2485 — backend delete_story()는 generic HTTP상태 코드만 낸다(진짜
        // 비즈니스 code 없음, 그라운딩 확認) — raw 서버 message 노출 대신 고정 문구.
        addToast({ type: 'error', title: t('storyDeleteFailed') });
        return;
      }
      onDeleteSuccess?.(story.id);
      onClose();
    } catch {
      addToast({ type: 'error', title: t('storyDeleteFailed') });
    } finally {
      deletingRef.current = false;
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  }, [story.id, onDeleteSuccess, onClose, addToast, t]);

  const titleInputRef = useRef<HTMLInputElement>(null);

  // story #2593(#2545 후속) — kanban `?story=` 딥링크로 이 패널이 콜드 하드네비 직후 열리면,
  // 아래 auto-mount fetch effect들(labels/references/dependencies/gates/comments/activities)이
  // switch-org 완료 前에 구 org_id 토큰으로 먼저 발사될 수 있다. #2946과 동일한 opt-in 패턴
  // (orgSyncVersion을 각 effect deps에 얹어 switch-org 완료 시 재요청 + cancelled 플래그로
  // 늦게 도착한 구 요청이 새 요청을 덮지 않게).
  const orgSyncVersion = useOrgSyncVersion();

  useEffect(() => {
    setTitleDraft(story.title);
    // [SID:4369] 설명 · AC는 useFieldDraft가 대상(스토리) · 서버 값 변화를 따른다(초안이 없을 때만 서버 값) — 여기서 되돌리면 초안이 사라진다.
  }, [story.id, story.title]);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  useEffect(() => {
    let cancelled = false;
    setLoadingLabels(true);
    Promise.all([
      fetchWithAuth(`/api/item-labels?item_type=story&item_id=${story.id}`).then((r) => r.ok ? r.json() : []),
      fetchWithAuth('/api/labels').then((r) => r.ok ? r.json() : []),
    ])
      .then(([itemLabels, allLabels]) => {
        if (cancelled) return;
        const all = allLabels as LabelData[];
        setOrgLabels(all);
        const labelMap = Object.fromEntries(all.map((l) => [l.id, l]));
        const attached = (itemLabels as { id: string; label_id: string }[]).map((il) => ({
          ...(labelMap[il.label_id] ?? { id: il.label_id, name: il.label_id.slice(0, 6), color: null }),
          itemLabelId: il.id,
        }));
        setStoryLabels(attached);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingLabels(false); });
    return () => { cancelled = true; };
  }, [story.id, orgSyncVersion]);

  // description/AC 본문의 entity: 링크 유령 판정용 outgoing 참조 목록. ChatProofSection과
  // 같은 엔드포인트(GET /{id}/references?direction=outgoing)를 재사용한다(전용 라우트
  // 신설 0). 실패·미로드 시 undefined 유지 — #2622와 동일하게 판단 재료가 없으면 유령
  // 판정을 보류한다(false-ghost보다 미판정이 안전).
  const [outgoingRefs, setOutgoingRefs] = useState<OutgoingReference[] | undefined>(undefined);
  // story #2269(C-11) AC0-2 축B(2026-07-29, PO 지적) — 「#<번호>」 관찰 수집(축A, #2643)만
  // 해서는 화면에 아무것도 안 뜬다. 같은 응답의 형제 필드 `bare_number_targets`(번호→story_id)
  // 를 받아 DescriptionViewer의 render-time 치환에 넘긴다. undefined면 치환 자체를 보류(축A
  // 미로드와 동형 폴백 — 안 뜨는 게 거짓 렌더보다 안전).
  const [bareNumberTargets, setBareNumberTargets] = useState<Record<string, string> | undefined>(undefined);
  // story #2922 W5 — Workcell Conversation 구획 요약(대화 근거 건수+링크). count=null이면
  // 확認된 0건(정직한 "연결된 대화 없음"), undefined면 로딩/실패라 렌더 보류(no-fiction).
  // story #4231 — 응답에서는 목적지(대화·메시지)만 담고 href는 렌더에서 만든다: 대상 프로젝트(`?p=`)가 바뀌어도 fetch를 다시 돌리지 않는다.
  const [chatProofRaw, setChatProofRaw] = useState<
    { count: number | null; first: { conversationId: string; startMessageId: string } | null } | undefined
  >(undefined);
  const chatProofSummary = useMemo(
    () => chatProofRaw === undefined ? undefined : {
      count: chatProofRaw.count,
      href: chatProofRaw.first
        ? flatHref(`/chats/${chatProofRaw.first.conversationId}?messageId=${chatProofRaw.first.startMessageId}`)
        : null,
    },
    [chatProofRaw, flatHref],
  );

  useEffect(() => {
    let cancelled = false;
    setOutgoingRefs(undefined);
    setBareNumberTargets(undefined);
    setChatProofRaw(undefined);
    fetchWithAuth(`/api/stories/${story.id}/references?direction=outgoing`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { data?: unknown; bare_number_targets?: unknown } | null) => {
        if (cancelled || !json) return;
        const rows = Array.isArray(json.data) ? json.data : [];
        setOutgoingRefs(
          rows
            .filter((r): r is { target_type: string; target_id: string } =>
              typeof (r as { target_type?: unknown })?.target_type === 'string'
              && typeof (r as { target_id?: unknown })?.target_id === 'string')
            .map((r) => ({ target_type: r.target_type, target_id: r.target_id })),
        );
        if (json.bare_number_targets && typeof json.bare_number_targets === 'object') {
          setBareNumberTargets(json.bare_number_targets as Record<string, string>);
        }
        // story #2922 W5 — 같은 응답을 ChatProofSection과 동일 파서(parseStoryProofReferences)로
        // 재해석해 Workcell 요약도 채운다(전용 fetch 신설 0). 가장 최근(첫) 근거의 대화로 링크.
        const { items } = parseStoryProofReferences(json);
        const first = items[0] ?? null;
        setChatProofRaw({
          count: items.length,
          first: first ? { conversationId: first.conversationId, startMessageId: first.startMessageId } : null,
        });
      })
      .catch(() => { /* undefined 유지 — 유령/치환/대화요약 판정 전부 보류 */ });
    return () => { cancelled = true; };
  }, [story.id, orgSyncVersion]);

  const handleAttachLabel = async (labelId: string) => {
    if (storyLabels.some((l) => l.id === labelId)) return;
    const res = await fetch('/api/item-labels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label_id: labelId, item_id: story.id, item_type: 'story' }),
    });
    if (res.ok) {
      const il = await res.json() as { id: string; label_id: string };
      const label = orgLabels.find((l) => l.id === labelId);
      if (label) setStoryLabels((prev) => [...prev, { ...label, itemLabelId: il.id }]);
    }
  };

  const handleDetachLabel = async (itemLabelId: string) => {
    const res = await fetch(`/api/item-labels/${itemLabelId}`, { method: 'DELETE' });
    if (res.ok) setStoryLabels((prev) => prev.filter((l) => l.itemLabelId !== itemLabelId));
  };

  const handleCreateLabel = async () => {
    if (!newLabelName.trim()) return;
    setCreatingLabel(true);
    try {
      const res = await fetch('/api/labels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newLabelName.trim(), color: newLabelColor }),
      });
      if (res.ok) {
        const newLabel = await res.json() as LabelData;
        setOrgLabels((prev) => [...prev, newLabel]);
        setNewLabelName('');
        await handleAttachLabel(newLabel.id);
      }
    } finally {
      setCreatingLabel(false);
    }
  };

  useEffect(() => {
    if (!depQuery.trim() || depQuery.length < 2) { setDepQueryResults([]); return; }
    const tid = setTimeout(() => {
      const params = new URLSearchParams({ q: depQuery });
      if (projectId) params.set('project_id', projectId);
      fetchWithAuth(`/api/stories?${params}`)
        .then((r) => r.ok ? r.json() : null)
        .then((json) => {
          const results = (json?.data ?? []) as { id: string; title: string }[];
          setDepQueryResults(results.filter((s) => s.id !== story.id).slice(0, 6));
        })
        .catch(() => {});
    }, 300);
    return () => clearTimeout(tid);
  }, [depQuery, story.id, projectId]);

  // story #2328(C-11 ㉡층): 기존 검색 게이트(위 useEffect의 `length < 2`)는 한 줄도 안
  // 건드린다 — 그 "else"가 "아무것도 안 함"에서 "후보를 보임"으로 바뀌는 것뿐이라, 후보는
  // 별도 소스(boost_candidates_from)로 따로 불러온다. BE는 필터링이 아니라 재정렬만 하므로
  // (PR#2659) is_reference_candidate===true인 것만 FE가 직접 골라낸다.
  //
  // 패널을 닫으면 ref를 풀어 "다음에 열 때 다시 부른다" — 닫힘이 자연스러운 무효화 신호라
  // (PO 지적, 2026-07-30). 호출 횟수는 여전히 "사람이 패널을 여는 횟수"만큼이라 늘지 않는다
  // (타이핑마다 부르는 게 아님 — 스펙 ①이 금지하는 것은 그것 하나뿐).
  // ⛔지금 안 하는 것 — 패널이 열린 채로 본문을 저장해 BE가 새 후보를 만들어도(write-path
  // 훅) 이 패널은 갱신하지 않는다. 다음 판으로 미룬다(오늘 규율 — 갭을 적어 남긴다).
  // ⚠️테스트 갭 — `depQuery` 길이에 따라 "무엇을 보이는가"는 순수 함수(selectDepPickerItems/
  // extractReferenceCandidates)로 빼 dep-picker-candidates.test.ts가 잡지만, 이 effect의
  // showAddDep 전이/ref 리셋 자체는 effect라 단위테스트가 못 잡는다 — 이 자리를 만지면
  // "닫고 다시 열어 후보가 새로 오는지"를 손으로(라이브) 확認할 것.
  useEffect(() => {
    if (!showAddDep) { depCandidatesFetchedRef.current = false; return; }
    if (depCandidatesFetchedRef.current) return;
    depCandidatesFetchedRef.current = true;
    const params = new URLSearchParams({ boost_candidates_from: story.id });
    if (projectId) params.set('project_id', projectId);
    fetchWithAuth(`/api/stories?${params}`)
      .then((r) => r.ok ? r.json() : null)
      .then((json) => {
        const results = (json?.data ?? []) as RawStoryRow[];
        setDepCandidates(extractReferenceCandidates(results, story.id));
      })
      .catch(() => {});
  }, [showAddDep, story.id, projectId]);

  const handleAddDep = async (targetId: string) => {
    setAddingDep(true);
    try {
      const res = await fetch('/api/dependencies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from_id: story.id, to_id: targetId, dep_type: depType, item_type: 'story' }),
      });
      if (res.ok) {
        const dep = await res.json() as DependencyEdge;
        setDeps((prev) => [...prev, dep]);
        setDepQuery('');
        setDepQueryResults([]);
        setShowAddDep(false);
      } else if (res.status === 409) {
        addToast({ type: 'warning', title: t('dep.duplicateConnection') });
      } else if (res.status === 422) {
        // story #3786(유나 定 §2, 근본 fix) — 이 자리는 예전에 message 원문에서 한국어
        // "사이클" 낱말을 찾아 cycle/self-reference를 갈랐다(반창고, en 로케일이 착지하면
        // 그 낱말 자체가 없어져 항상 거짓이 되는 결함). BE(dependencies.py)가 이제
        // DEPENDENCY_CYCLE/DEPENDENCY_SELF_REFERENCE를 explicit code로 실어 보내므로
        // 그 code로 가른다 — 로케일 무관, 문자열 매칭 완전 제거.
        const json = await res.json().catch(() => null) as { error?: { code?: string } } | null;
        addToast({ type: 'error', title: json?.error?.code === 'DEPENDENCY_CYCLE' ? t('dep.cycleDetected') : t('dep.invalidSelf') });
      } else {
        addToast({ type: 'error', title: t('dep.addFailed') });
      }
    } catch {
      addToast({ type: 'error', title: t('dep.addFailed') });
    } finally {
      setAddingDep(false);
    }
  };

  const handleRemoveDep = async (depId: string) => {
    const res = await fetch(`/api/dependencies/${depId}`, { method: 'DELETE' });
    if (res.ok) setDeps((prev) => prev.filter((d) => d.id !== depId));
  };

  // story #2258 AC2 — 검증요청: BE(request-verification)는 이미 있었는데 화면이 부르지 않던 경로.
  // 서버 응답의 gate를 그대로 chipGates에 반영(낙관적 아님 — 실제로 저장된 것을 다시 읽는다).
  const [requestingVerification, setRequestingVerification] = useState(false);
  const handleRequestVerification = async () => {
    if (requestingVerification) return;
    setRequestingVerification(true);
    try {
      const res = await fetch(`/api/stories/${story.id}/request-verification`, { method: 'POST' });
      if (res.ok) {
        const gate = await res.json() as GateItem;
        setChipGates((prev) => [...prev.filter((g) => g.gate_type !== 'qa'), gate]);
        addToast({ type: 'success', title: t('verificationRequested') });
      } else {
        addToast({ type: 'error', title: t('verificationRequestFailed') });
      }
    } catch {
      addToast({ type: 'error', title: t('verificationRequestFailed') });
    } finally {
      setRequestingVerification(false);
    }
  };

  // story #2258 AC3: 대기 해제 조건(dep_type) «수정» — 삭제 후 재생성이 아니라 같은 행을 PATCH.
  // 서버 응답의 dep_type을 그대로 반영(낙관적 플립 아님 — 실제로 저장된 값을 다시 읽는다).
  const [updatingDepId, setUpdatingDepId] = useState<string | null>(null);
  const handleToggleDepType = async (dep: DependencyEdge) => {
    if (updatingDepId) return;
    const nextType = dep.dep_type === 'blocks' ? 'depends_on' : 'blocks';
    setUpdatingDepId(dep.id);
    try {
      const res = await fetch(`/api/dependencies/${dep.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dep_type: nextType }),
      });
      if (res.ok) {
        const updated = await res.json() as DependencyEdge;
        setDeps((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      } else {
        addToast({ type: 'error', title: t('dep.addFailed') });
      }
    } catch {
      addToast({ type: 'error', title: t('dep.addFailed') });
    } finally {
      setUpdatingDepId(null);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingDeps(true);
    fetchWithAuth(`/api/dependencies?item_type=story&item_id=${story.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled) return;
        const raw = Array.isArray(json) ? json : [];
        setDeps(raw as DependencyEdge[]);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingDeps(false); });
    return () => { cancelled = true; };
  }, [story.id, orgSyncVersion]);

  // P0-04 in-flight 신뢰 칩 — StoryMergeGate와 동형 데이터소스(work_item_id 필터, BE 추가 0).
  // story #3584 CHANGES(유나 그라운딩·PO 確定 2026-09-06, PR#3938 비차단) — chipGates
  // 초기값이 `[]`라 "로딩 중"과 "게이트 0건"을 값만으로 구분 못 한다. 게이트에만 doc이
  // 있는 스토리(3573류)에서 ConceptCardSection이 이 로딩 중 `[]`를 "게이트 쪽엔 없다"로
  // 오판하면 backlinks가 늦게 와도 이미 블록을 접어 버릴 수 있어 gatesLoaded로 분리한다.
  const [gatesLoaded, setGatesLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetchWithAuth(`/api/gates?work_item_id=${story.id}&work_item_type=story`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : []))
      .then((gates) => { if (!cancelled) setChipGates(Array.isArray(gates) ? gates : []); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setGatesLoaded(true); });
    return () => { cancelled = true; };
  }, [story.id, orgSyncVersion]);

  // Keep the locally-displayed status synced when a different story is selected or the
  // board pushes an external update. Optimistic in-panel changes set it directly (handler),
  // so the badge reflects immediately without waiting for the prop round-trip (S6 AC2 ④).
  useEffect(() => { setLocalStatus(story.status); }, [story.status]);

  const statusKeyMap: Record<string, 'backlog' | 'readyForDev' | 'inProgress' | 'inReview' | 'done'> = {
    backlog: 'backlog',
    'ready-for-dev': 'readyForDev',
    'in-progress': 'inProgress',
    'in-review': 'inReview',
    done: 'done',
  };
  const statusKey = statusKeyMap[localStatus];
  // story #3289 — org 라벨 오버라이드 우선(story-card.tsx와 동형 `?? t(...)` 폴백), 아래
  // Workcell run.now/stage/nextNeed·배지가 전부 이 값 하나로 수렴하므로 여기 한 곳만 바꾸면
  // 표시 텍스트가 전체 소비처에 퍼진다(localStatus 자체·판정/색상은 무변경).
  const statusLabel = getStatusLabel?.(localStatus) ?? (statusKey ? t(statusKey) : localStatus);

  // E-UI-DAEGBYEON P0 — Workcell 최소 실화면 배선(story `e5310d1b`, dead-path 방지).
  // 정직한 최소 표면: 실 필드(title/status/assignee/description/acceptance_criteria/
  // blocked_by/comments)만으로 채울 수 있는 것만 채운다 — 없는 값은 허구로 안 채움:
  // - Run.now/stage는 story.status(coarse) 이상의 세부 행위 신호가 없어 statusLabel 그대로
  //   사용(과장 없음). tools/scopes는 실 데이터 없어 빈 배열(빈 배열=정직, 조작 아님).
  // - story #2922 W2 — Evidence는 이제 실 매핑(아래 workcellEvidence). ac/diff/proofCount는
  //   신호 자체가 없어(story.acceptance_criteria는 freeform 텍스트라 카운트=fiction, glance-hero.tsx
  //   buildEvidence와 동일 규율) 렌더 안 함 — trustSeal(human_verified/self_reported)+
  //   evidence.autoVerify(merge 게이트 neutral_facts.ci_result)+gate(그 게이트 자체)만 real signal.
  // - story #2993(PO 확定①) — human assignee 없어도 Workcell은 렌더한다(2993 이전엔 여기서
  //   전체 생략했으나 "주전장이 안 보인다" 실사고 근본원인 중 하나였다). owner 자리는 정직한
  //   "담당자 없음"으로 대체(허구 human 여전히 금지 — ProofCapsule 배선 규율 그대로).
  // story #2933 H1(P0-H) — 구 FE 재파생(PIPELINE_STAGE_BY_STATUS+trustChip 조합, #3336
  // 드리프트 실사례로 이미 1회 버그난 그 로직)을 폐기하고 BE derive_trust_stage() 판정값을
  // story.trust_stage로 직접 소비한다(get_story/list_stories 둘 다 배선됨). PO 조건①(2933) —
  // 판정은 BE 한 곳(trust_pipeline.derive_trust_stage)에만 존재, FE 재계산 0.
  // PO 조건②(2933) — story prop이 이 필드를 못 채운 응답에서 온 경우(예: handleChangeStatus의
  // `onStoryUpdate?.({ ...story, status: newStatus })` 낙관적 갱신 — status만 덮어쓰고
  // trust_stage는 스프레드로 이전 값이 그대로 남는다)도 "기존값 유지"를 자동으로 만족한다 —
  // 별도 재파생 폴백은 없다. story #2933 H2 — ssePipelineStage(위, `story.trust_stage_changed`
  // 구독 결과)가 있으면 그걸 우선(더 최신 BE 조회값), 없으면(SSE 미도달·아직 이 story에서
  // 이벤트 0건) story prop 그대로.
  const pipelineStage: WorkcellPipelineStage | null = ssePipelineStage !== undefined
    ? ssePipelineStage
    : (story.trust_stage as WorkcellPipelineStage | null) ?? null;

  // story #2933 H3(P0-H 정직성 감사, PO 부수기록ⓐ) — P0-04 in-flight 칩(trustChip)도 BE
  // trust_stage로 수렴한다. 예전엔 deriveInFlightTrustChip(gate 목록 별도 재파생)이 판정했는데
  // pipelineStage의 needs_input/merge_ready가 정확히 같은 개념(BE 판정 SoT, H1)이라 그대로
  // 재사용 — FE 재파생의 두 번째 온상을 닫는다(H1이 스테퍼 쪽을, 이번엔 이 배지 쪽을).
  // done엔 pipelineStage 자체가 이미 null(derive_trust_stage §7 확定④)이라 구 함수가 하던
  // "담당·중복 금지" 강제를 별도 코드 없이 그대로 계승한다 — 단, 이건 story.trust_stage가
  // 실제로 서버에서 새로 온 경우에만 참이다.
  // ⚠️QA changes(PR#3364, codex 교차모델, 2026-08-22) — handleChangeStatus의 낙관적 갱신은
  // `onStoryUpdate?.({ ...story, status: newStatus })`로 status만 덮어쓰고 trust_stage는
  // 스프레드로 «이전 값 그대로» 남긴다(PO 조건②·바로 위 주석). localStatus는 이 낙관 갱신으로
  // 즉시 'done'이 되지만, pipelineStage(=story.trust_stage)는 실 BE 재조회(SSE 트리거
  // 재fetch)가 도착하기 전까지 옛 값(예: 'needs_input')에 머무는 창이 생긴다 — 그 창에서
  // "done인데 in-flight 칩"이 뜨는 부당 표시(구 deriveInFlightTrustChip이 갖고 있던
  // status==='done' 하드가드가 수렴 과정에서 소실됐던 회귀). localStatus==='done'이면
  // pipelineStage 값과 무관하게 명시적으로 차단 — 낙관 갱신 창의 신뢰 축을 status(즉시 반영)
  // 로 고정한다(pipelineStage는 곧 뒤따라 null로 수렴하지만 그 사이 창을 UI에 노출 안 함).
  const trustChip: 'needs_input' | 'merge_ready' | null = localStatus === 'done'
    ? null
    : pipelineStage === 'needs_input' ? 'needs_input' : pipelineStage === 'merge_ready' ? 'merge_ready' : null;
  const trustChipLabel = trustChip === 'needs_input' ? t('trustChipNeedsInput') : trustChip === 'merge_ready' ? t('trustChipMergeReady') : null;

  const assigneeIds = story.assignee_ids?.length ? story.assignee_ids : (story.assignee_id ? [story.assignee_id] : []);
  // story #2993(PO 확定①③) — 「책임자=assignee 중 human」이 유일 소스였던 게 에이전트
  // 단독배정 스토리(오늘 세션 다수 실사례)에서 Workcell 전체를 지우던 근본원인. 우선순위
  // 폴백체인(실데이터 있을 때만 — 지어내지 않음): human_owner_member_id(P0-03, BE가 이미
  // human만 지정 가능하도록 write-time 검증함) → human_verified_by(who 검증했나) →
  // assigneeIds 중 human. memberMap에 실제로 해당 멤버가 resolve된 경우만 채택(부분
  // 데이터로 이름을 지어내지 않는다).
  const proofHumanId =
    (story.human_owner_member_id && memberMap[story.human_owner_member_id] ? story.human_owner_member_id : null) ??
    (story.human_verified_by && memberMap[story.human_verified_by] ? story.human_verified_by : null) ??
    assigneeIds.find((id) => memberMap[id] && memberMap[id]!.type !== 'agent') ??
    null;
  const proofAgentId = assigneeIds.find((id) => memberMap[id]?.type === 'agent');
  const proofHuman = proofHumanId ? memberMap[proofHumanId] : null;
  const proofAgent = proofAgentId ? memberMap[proofAgentId] : null;

  // story #2922 W2 — Workcell Evidence 구획 = ProofCapsule density="full" 실배선. 그 당시
  // 유일한 기존 density="full" 실 호출부(GlanceHero의 buildEvidence/buildTrustSeal, 옛
  // GlanceHero 선례 — 지금은 삭제, story #3715)와 동일 규율: 신호 없는 필드는 절대 지어내지
  // 않는다(no-fiction). claim=story.title(그 선례 그대로).
  const EVIDENCE_STATE_LABEL_BY_STATUS: Partial<Record<string, ProofState>> = {
    'in-progress': 'blue', 'in-review': 'amber', done: 'green',
  };
  const evidenceProofState = EVIDENCE_STATE_LABEL_BY_STATUS[localStatus] ?? null;
  const evidenceStateLabel = evidenceProofState
    ? { blue: t('proofCapsuleStateRunning'), amber: t('proofCapsuleStateReviewing'), green: t('proofCapsuleStateProven') }[evidenceProofState]
    : null;
  // story #2893(설계안 §2 A1) — 스토리당 merge 게이트가 여러 개(PR마다 1개)일 수 있어졌다.
  // pickRelevantMergeGate(미종결 우선·동순위는 최근 PR 우선)로 하나를 고른다 — 옛
  // "배열의 첫 번째"는 실사고1/2의 근본원인과 같은 축(어느 PR인지 무작위로 고정)이었다.
  const mergeGate = pickRelevantMergeGate(chipGates) ?? null;
  const ciResult = mergeGate?.neutral_facts?.['ci_result'];
  const evidenceAutoVerify: 'passed' | 'failed' | null = ciResult === 'pass' ? 'passed' : ciResult === 'fail' ? 'failed' : null;
  const workcellEvidenceSignal: ProofCapsuleEvidence | undefined = evidenceAutoVerify ? { autoVerify: evidenceAutoVerify } : undefined;
  // [SID:4286] 검증자 id 조각(앞 6자)을 이름 칸 · 머리글자에 싣지 않는다 — 읽는 글자: 표에 있는데 이름 빔 → «이름 없는 구성원», 표에 없음 →
  // «알 수 없는 구성원». 신원(머리글자)은 이름 그대로 · 없거나 표에 없으면 null → 사람 아이콘(#4284 name/label 계약).
  // [SID:4300] 표는 프로젝트 범위 + 없을 때 조직 범위(위 nameFallback). 조직 표를 받는 동안(null)은 봉인 자체를 미룬다 — «알 수
  // 없음»이나 «주장만» 봉인이 먼저 섰다가 «검증됨 · 이름»으로 바뀌는 거짓을 안 만든다.
  const verifiedByLookup = story.human_verified_by
    ? memberLookup(memberMap, story.human_verified_by, tc, { loaded: memberNamesLoaded })
    : null;
  const verifiedByPending = !!story.human_verified_by && verifiedByLookup === null;
  const humanVerifiedByName = verifiedByLookup?.label ?? null;
  const humanVerifiedByIdentity = story.human_verified_by ? (memberMap[story.human_verified_by]?.name ?? null) : null;
  const workcellTrustSeal: TrustSealClaimedProps | TrustSealVerifiedProps | undefined = verifiedByPending ? undefined :
    story.human_verified && humanVerifiedByName && story.human_verified_at
      ? { variant: 'verified', humanName: humanVerifiedByIdentity, humanLabel: humanVerifiedByIdentity ? undefined : humanVerifiedByName, when: formatDate(story.human_verified_at, displayTimezone) }
      : story.self_reported
        ? (proofAgent ? { variant: 'claimed', agentInitial: proofAgent.name ? initials(proofAgent.name) : undefined } : { variant: 'claimed' })
        : undefined;
  // Human gate는 pending(아직 결정 안 됨)일 때만 "결정을 청하는" 표면 의미가 있다 — resolved 게이트를
  // 다시 열자고 하면 no-fiction 위반(이미 끝난 결정을 대기 중처럼 보여줌).
  const workcellGate: ProofCapsuleGate | undefined =
    mergeGate && mergeGate.status === 'pending'
      ? { risk: mergeGate.risk_grade ?? undefined, action: t('workcellGateAction'), href: flatHref(`/gates/${mergeGate.id}`) }
      : undefined;
  const workcellEvidence: ProofCapsuleProps | null =
    evidenceProofState && evidenceStateLabel && (workcellEvidenceSignal || workcellTrustSeal || workcellGate)
      ? {
          density: 'full', proofState: evidenceProofState, stateLabel: evidenceStateLabel, claim: story.title,
          human: proofHuman ? { name: proofHuman.name, label: proofHuman.name ? undefined : memberDisplayLabel(null, tc), role: 'human' } : undefined,
          agent: proofAgent ? { name: proofAgent.name, label: proofAgent.name ? undefined : memberDisplayLabel(null, tc) } : undefined,
          evidence: workcellEvidenceSignal, trustSeal: workcellTrustSeal, gate: workcellGate,
        }
      : null;

  const WORKCELL_NEXT_NEED_BY_STATUS: Record<string, string> = {
    'in-progress': t('workcellNextNeedInProgress'),
    'in-review': t('workcellNextNeedInReview'),
    done: t('workcellNextNeedDone'),
  };
  // [SID:4311 PR 2] 댓글 · 활동 줄의 작성자 — 목록마다 행위자 id 한 번 셈 · 같은 이름 둘이면 «· ID 앞 8자»(꼬리 규칙 한 곳).
  const authorLabel = (id: string) => memberLookup(memberMap, id, tc, { loaded: memberNamesLoaded })?.label ?? '';
  const commentAuthorLabels = actorRowLabels(comments.map((c) => ({ id: c.created_by, label: authorLabel(c.created_by) })));
  const activityActorLabels = actorRowLabels(activities.map((a) => ({ id: a.created_by, label: authorLabel(a.created_by) })));
  const workcellMessages: WorkcellMessage[] = comments.map((c) => ({
    // [SID:4286 · 까디르 P1] 작성자 id 통째를 이름 칸에 싣던 자리 — 이름 빔 = «이름 없는 구성원», 표에 없음 = «알 수 없는 구성원».
    // [SID:4300] 조직 표를 받는 동안은 빈 글자.
    author: commentAuthorLabels.get(c.created_by) ?? authorLabel(c.created_by),
    body: c.content,
  }));

  // story #2315 — patchStory는 예전엔 `json.data`만 읽어 최상위 형제 필드를 전부 버렸다(채팅
  // handleSend가 raw 최상위에서 command_gate를 읽는 것과 같은 자리인데, 여기는 그렇게 안 하고
  // 있었다). description/acceptance_criteria PATCH는 BE가 참조를 추출하는데(#2599)
  // 그 결과(`references.dropped[]`)를 아직 안 실어보내는 상태 — 그래도 미리 읽는 쪽을 갖춰
  // 둔다: parseDroppedReferences는 필드가 없으면 빈 배열로 안전하게 폴백하므로(throw 0),
  // BE가 나중에 사이드밴드를 실어도 FE를 따로 안 건드려도 되고, 지금 당장도 안 깨진다.
  const patchStory = async (body: Record<string, unknown>): Promise<{ story: KanbanStory | null; dropped: DroppedReference[] }> => {
    const res = await fetch(`/api/stories/${story.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { story: null, dropped: [] };
    const json = await res.json();
    return { story: json.data as KanbanStory, dropped: parseDroppedReferences(json) };
  };

  const handleChangeStatus = async (newStatus: string) => {
    if (newStatus === localStatus || savingStatus) return;
    const prev = localStatus;
    setSavingStatus(true);
    setLocalStatus(newStatus); // optimistic — badge reflects immediately (local, no prop round-trip)
    // The dedicated status endpoint runs the state-machine validation + events; the general
    // /stories/{id} PATCH (patchStory) intentionally omits `status`, so it would 200 without
    // persisting — the root of the badge reverting after a "successful" change.
    let ok = false;
    let violation: unknown = null;
    try {
      const res = await fetch(`/api/stories/${story.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      ok = res.ok;
      if (ok) {
        const json = await res.json().catch(() => null) as { data?: { violation?: unknown } } | null;
        violation = json?.data?.violation ?? null;
      }
    } catch { /* network error — treat as failure, roll back below */ }
    setSavingStatus(false);
    if (ok) {
      onStoryUpdate?.({ ...story, status: newStatus }); // persisted → sync the board
      // 정공법 A(c1cd484b): 비순차 점프는 BE가 violation(warn)으로 기록·차단X → 비차단 인디케이터(보드와 일관).
      if (violation) addToast({ type: 'warning', title: t('transitionViolation') });
    } else {
      setLocalStatus(prev); // BE rejected (권한 등) — roll back
    }
  };

  const handleSaveTitle = async () => {
    if (!titleDraft.trim() || titleDraft === story.title) {
      setEditingTitle(false);
      return;
    }
    setSavingTitle(true);
    const { story: updated } = await patchStory({ title: titleDraft.trim() });
    setSavingTitle(false);
    setEditingTitle(false);
    // story #3638(유나 §8 별건, 유나 자가 patchStory 층에서 잡음) — 담당자 토글 형제
    // (handleAssigneeToggle)는 이미 실패 토스트를 냈는데, 제목 저장은 편집창만 닫히고
    // 조용히 원래 값으로 남아 실패 신호가 없었다.
    if (updated) onStoryUpdate?.({ ...story, title: updated.title });
    else addToast({ type: 'error', title: t('titleSaveFailed') });
  };

  // E-BOARD S6: 복수 assignee. assignee_ids 우선, 없으면 단일 assignee_id로 폴백(하위호환).
  const currentAssigneeIds = (story.assignee_ids && story.assignee_ids.length > 0)
    ? story.assignee_ids
    : (story.assignee_id ? [story.assignee_id] : []);

  // prop이 바뀌면(네비게이션·외부 갱신·dispatch 패널 onAssigneePatched 경로) 로컬을 재동기화 — localStatus(L319) 미러.
  // 배열 ref가 아닌 내용(join) 기준 → 부모 리렌더가 in-flight 옵티미스틱 값을 덮지 않음.
  const assigneeSyncKey = currentAssigneeIds.join(',');
  useEffect(() => {
    assigneeIdsRef.current = currentAssigneeIds;
    setLocalAssigneeIds(currentAssigneeIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assigneeSyncKey]);

  const handleToggleAssignee = async (memberId: string) => {
    const prev = assigneeIdsRef.current;
    const next = prev.includes(memberId)
      ? prev.filter((id) => id !== memberId)
      : [...prev, memberId];
    assigneeIdsRef.current = next;   // 동기 갱신 → 연타 시 다음 클릭이 최신 기준으로 계산
    setLocalAssigneeIds(next);       // 옵티미스틱 — 체크마크/표시 즉시 반영
    // assignee_ids 전체 배열 교체(서버 last-write-wins) → 연타 시 마지막 로컬과 정합.
    const { story: updated } = await patchStory({ assignee_ids: next });
    if (updated) {
      // story #2133 — BE 응답(assignee_ids 우선, 없으면 로컬 next)을 normalizeAssigneePatch로
      // 통과시켜 assignee_id를 손으로 다시 계산하지 않는다.
      const assigneePatch = normalizeAssigneePatch({ assignee_ids: updated.assignee_ids ?? next });
      assigneeIdsRef.current = assigneePatch.assignee_ids;
      setLocalAssigneeIds(assigneePatch.assignee_ids);
      onStoryUpdate?.({ ...story, ...assigneePatch });
    } else {
      assigneeIdsRef.current = prev; // PATCH 실패 → 직전 값 롤백
      setLocalAssigneeIds(prev);
      addToast({ type: 'error', title: t('assigneeChangeFailed') });
    }
  };

  const handleClearAssignees = async () => {
    const prev = assigneeIdsRef.current;
    assigneeIdsRef.current = [];
    setLocalAssigneeIds([]);         // 옵티미스틱
    setEditingAssignee(false);
    const { story: updated } = await patchStory({ assignee_ids: [] });
    if (updated) {
      onStoryUpdate?.({ ...story, ...normalizeAssigneePatch({ assignee_ids: [] }) });
    } else {
      assigneeIdsRef.current = prev; // 롤백
      setLocalAssigneeIds(prev);
      addToast({ type: 'error', title: t('assigneeChangeFailed') });
    }
  };

  const handleSaveDescription = async () => {
    if (descriptionDraft === (story.description ?? '')) {
      setEditingDescription(false);
      return;
    }
    setSavingDescription(true);
    const { story: updated, dropped } = await patchStory({ description: descriptionDraft || null });
    setSavingDescription(false);
    setEditingDescription(false);
    setReferenceDropped(dropped);
    if (updated) { clearDescriptionDraft(); onStoryUpdate?.({ ...story, description: updated.description }); }
    else addToast({ type: 'error', title: t('descriptionSaveFailed') });
  };

  const handleSaveAC = async () => {
    if (acDraft === (story.acceptance_criteria ?? '')) {
      setEditingAC(false);
      return;
    }
    setSavingAC(true);
    const { story: updated, dropped } = await patchStory({ acceptance_criteria: acDraft || null });
    setSavingAC(false);
    setEditingAC(false);
    setReferenceDropped(dropped);
    if (updated) { clearAcDraft(); onStoryUpdate?.({ ...story, acceptance_criteria: updated.acceptance_criteria }); }
    else addToast({ type: 'error', title: t('acSaveFailed') });
  };

  // story #4345(유나 규격 · PO 10:02~10:03Z) — 터치에서 늘 보이게 된 첨부 삭제 ✕가 첨부(열기 대상) 위에 있어, 오탭 한 번이면
  // 확인 · 되돌리기 없이 지워졌다. 이제:
  // - 누르면 목록에서만 곧바로 숨기고 «첨부를 삭제했어요» + 파일 이름 + «되돌리기» 토스트를 띄운다(확인 창 없음).
  // - 서버에 지우는 요청은 **토스트가 닫힐 때**(시간 끝 · ✕ · 새 토스트에 밀려남) 한 번 — 포인터/초점이 토스트 안이면 안 닫혀서,
  //   «되돌리기»가 보이는 동안엔 요청이 안 나간다. 보낼 때는 **그때의 최신 목록**에서 그 url만 뺀다(묵은 목록으로 남의 새 첨부를 지우지 않게).
  // - 되돌리기: 아직 안 보냈으면 요청 취소(실패 없음). 이미 보냈으면(화면 떠남 · 탭 숨김 flush) 지금 목록에 그 한 항목만 되넣기(이미 있으면 요청 0).
  // - **한 패널에서 가는 PATCH는 늘 하나**(까디르 · PO 4718): 다음 일(삭제 · 되넣기)은 앞 응답이 반영된 뒤 그때의 최신 목록으로 계산해 보낸다.
  //   목록 통째 PATCH라, 겹치면 앞 요청이 모르는 삭제를 뒤 요청이 되살리거나 서버가 순서를 바꿔 처리할 수 있어서다.
  //   예외: `pagehide` · `visibilitychange(hidden)`은 페이지가 곧 멈출 수 있어 줄을 기다리지 않고 keepalive로 **지금** 보낸다(뒤의 일은 이것도 기다림).
  //   이것이 이미 가는 PATCH와 겹칠 때만 두 요청이 함께 간다 — 그래서 보내는 목록은 가는 중인 삭제를 빼고 가는 중인 되넣기를 넣으며,
  //   응답은 더 늦게 보낸 요청의 응답이 이미 반영됐으면 버린다(늦게 온 옛 응답이 목록을 되돌리지 않게).
  // - 부모 갱신(`onStoryUpdate`)은 마운트 중에만 — 닫은 뒤 응답이 오면 칸반이 그 스토리를 다시 골라 닫힌 패널이 다시 열린다(kanban-board onStoryUpdate).
  // - 화면을 떠나면(언마운트) 대기 중인 삭제를 keepalive로 줄에 세운다(의도가 조용히 버려지지 않게 · 앱 안 이동이라 줄은 계속 돈다).
  // - 보낸 삭제가 실패하면 항목이 다시 보이고 «첨부를 삭제하지 못했어요» 토스트 · 되넣기가 실패하면 «첨부를 되돌리지 못했어요».
  type SendResult = { updated: KanbanStory | null; seq: number };
  // state: pending = 토스트 열림(안 보냄) · queued = 줄에 섬 · sent = 가는 중 · done = 응답 옴(토스트가 닫힐 때까지 되돌리기용으로 남김).
  type PendingRemoval = { attachment: SendAttachment; index: number; state: 'pending' | 'queued' | 'sent' | 'done'; closed: boolean };
  const pendingRemovalsRef = useRef(new Map<string, PendingRemoval>());
  const restoringRef = useRef(new Map<string, { attachment: SendAttachment; index: number }>());
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const sendSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const [hiddenAttachmentUrls, setHiddenAttachmentUrls] = useState<string[]>([]);
  const latestRef = useRef({ story, onStoryUpdate, addToast, t });
  // 보내는 목록의 원천 = 마지막 서버 목록(까디르 4718 ②). 매 렌더 props로 덮으면, 부모가 갱신을 안 돌려주는 자리(flow 노드 패널 —
  // onStoryUpdate 없음)에서 첫 삭제 성공 뒤의 서버 목록이 다음 렌더에 옛 props 목록(지운 항목 포함)으로 돌아가 둘째 삭제가 그걸 되살렸다.
  // 부모가 **다른 story 객체**를 넘길 때만(부모가 새로 받거나 우리 갱신을 받아 넘김) 받아들인다 — 같은 객체면 새 소식이 없다.
  // 새 객체라도 **옛 판**이면 버린다(까디르 4718): 에픽 스윔레인은 버전 없는 재조회 결과로 목록을 갈아서, 삭제 전에 출발한 재조회가 삭제 뒤에
  // 도착하면 «새 객체인데 옛 목록»이 된다. 판 = `updated_at`(서버가 갱신마다 단조 증가). 둘 중 하나라도 없으면 객체 비교만.
  const adoptedStoryRef = useRef(story);
  useEffect(() => {
    const fromParent = adoptedStoryRef.current !== story;
    adoptedStoryRef.current = story;
    const current = latestRef.current.story;
    const adopt = fromParent && !isOlderStory(story, current);
    latestRef.current = { story: adopt ? story : current, onStoryUpdate, addToast, t };
  });
  const mountedRef = useRef(true);
  const unhideAttachment = useCallback((url: string) => {
    if (mountedRef.current) setHiddenAttachmentUrls((cur) => cur.filter((u) => u !== url));
  }, []);

  const sendAttachments = useCallback(async (attachments: SendAttachment[], keepalive: boolean): Promise<SendResult> => {
    sendSeqRef.current += 1;
    const seq = sendSeqRef.current;
    try {
      const res = await fetch(`/api/stories/${latestRef.current.story.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attachments }),
        keepalive,
      });
      if (!res.ok) return { updated: null, seq };
      const json = await res.json();
      return { updated: (json.data as KanbanStory) ?? null, seq };
    } catch {
      return { updated: null, seq };
    }
  }, []);

  /** 줄에 세운다 — 앞 일이 끝난(응답이 반영된) 뒤에 돈다. 그 일의 약속을 돌려준다(업로드가 제 PATCH를 기다린다). */
  const enqueue = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const run = chainRef.current.then(job, job);
    chainRef.current = run;
    return run;
  }, []);

  /** 보낼 목록 — 최신 서버 목록에서 `drop` · 가는 중인 삭제를 빼고, 가는 중인 되넣기는 제자리에 넣는다. */
  const outgoingAttachments = useCallback((drop: Set<string>): SendAttachment[] => {
    const gone = new Set(drop);
    for (const [url, p] of pendingRemovalsRef.current) if (p.state === 'sent') gone.add(url);
    const next: SendAttachment[] = (latestRef.current.story.attachments ?? []).filter((a) => !gone.has(a.url));
    for (const [url, r] of restoringRef.current) {
      if (!gone.has(url) && !next.some((a) => a.url === url)) next.splice(Math.min(r.index, next.length), 0, r.attachment);
    }
    return next;
  }, []);

  /** 성공 응답 반영 — 더 늦게 보낸 요청의 응답이 이미 반영됐으면 버린다. 부모 갱신은 마운트 중에만. */
  const applySent = useCallback((result: SendResult, sent: SendAttachment[]) => {
    if (!result.updated || result.seq < appliedSeqRef.current) return;
    appliedSeqRef.current = result.seq;
    // 응답의 판(updated_at)도 싣는다 — 다음에 부모가 넘기는 story가 이보다 옛것인지 가르는 기준.
    const merged = { ...latestRef.current.story, attachments: result.updated.attachments ?? sent, updated_at: result.updated.updated_at ?? latestRef.current.story.updated_at };
    latestRef.current = { ...latestRef.current, story: merged }; // 화면을 떠난 뒤의 되돌리기도 서버 목록 기준으로
    if (mountedRef.current) latestRef.current.onStoryUpdate?.(merged);
  }, []);

  /** 삭제를 지금 보낸다(아직 안 보낸 것만 · 한 PATCH). 끝나면 응답을 반영하고, 토스트가 이미 닫힌 대기표는 치운다. */
  const sendRemovals = useCallback(async (urls: string[], keepalive: boolean): Promise<void> => {
    const targets = urls.map((url) => [url, pendingRemovalsRef.current.get(url)] as const)
      .filter((e): e is readonly [string, PendingRemoval] => !!e[1] && (e[1].state === 'pending' || e[1].state === 'queued'));
    if (targets.length === 0) return;
    const next = outgoingAttachments(new Set(targets.map(([url]) => url)));
    for (const [, p] of targets) p.state = 'sent';
    const result = await sendAttachments(next, keepalive);
    for (const [url, p] of targets) {
      const own = pendingRemovalsRef.current.get(url) === p;
      if (!result.updated) {
        if (own) pendingRemovalsRef.current.delete(url);
        unhideAttachment(url);
      } else {
        p.state = 'done';
        // 숨김은 그대로 — 부모가 새 목록을 안 내려줘도 지운 첨부가 다시 나타나지 않게.
        if (own && p.closed) pendingRemovalsRef.current.delete(url);
      }
    }
    if (!result.updated) {
      if (mountedRef.current) latestRef.current.addToast({ type: 'error', title: latestRef.current.t('attachmentRemoveFailed') });
      return;
    }
    applySent(result, next);
  }, [sendAttachments, outgoingAttachments, applySent, unhideAttachment]);

  /** 대기 중인 삭제를 줄에 세운다(토스트 닫힘 · 언마운트). */
  const queueRemovals = useCallback((urls: string[], keepalive: boolean) => {
    const targets = urls.filter((url) => pendingRemovalsRef.current.get(url)?.state === 'pending');
    if (targets.length === 0) return;
    for (const url of targets) pendingRemovalsRef.current.get(url)!.state = 'queued';
    enqueue(() => sendRemovals(targets, keepalive));
  }, [enqueue, sendRemovals]);

  /** 페이지가 곧 멈출 수 있을 때(pagehide · 탭 숨김) — 줄에 선 것까지 keepalive로 지금 보내고, 뒤의 일은 이것도 기다리게 한다. */
  const flushRemovalsNow = useCallback(() => {
    const urls = [...pendingRemovalsRef.current].filter(([, p]) => p.state === 'pending' || p.state === 'queued').map(([url]) => url);
    if (urls.length === 0) return;
    const inflight = sendRemovals(urls, true);
    chainRef.current = Promise.all([chainRef.current, inflight]);
  }, [sendRemovals]);

  const undoRemoveAttachment = useCallback((url: string) => {
    const p = pendingRemovalsRef.current.get(url);
    if (!p) return;
    pendingRemovalsRef.current.delete(url);
    if (p.state === 'pending' || p.state === 'queued') { unhideAttachment(url); return; } // 아직 안 보냄 — 요청 취소(줄의 일은 이 항목을 건너뜀)
    // 누른 순간부터 «되넣는 중» — 그 사이 지금 보내지는(탭 숨김) 삭제의 목록에도 이 항목이 들어간다(되돌린 것을 다시 지우지 않게).
    restoringRef.current.set(url, { attachment: p.attachment, index: p.index });
    enqueue(async () => {
      try {
        // 줄 덕에 보낸 삭제의 응답은 이미 반영됐다. 목록에 있으면(삭제 실패 · 다른 곳에서 다시 올림) 변경 없음(요청 0).
        if ((latestRef.current.story.attachments ?? []).some((a) => a.url === url)) { unhideAttachment(url); return; }
        // 서버에선 빠졌다 — 지금 목록(그 사이 더해진 첨부 포함)에 그 한 항목만 제자리에 되넣는다.
        const next = outgoingAttachments(new Set());
        const result = await sendAttachments(next, false);
        if (!result.updated) {
          // 되넣기 실패 — 서버엔 지워진 채라 숨긴 채 둔다(보이면 거짓). 이 길에서만 뜨는 문구.
          latestRef.current.addToast({ type: 'error', title: latestRef.current.t('attachmentRestoreFailed') });
          return;
        }
        applySent(result, next);
        unhideAttachment(url);
      } finally {
        restoringRef.current.delete(url);
      }
    });
  }, [enqueue, sendAttachments, outgoingAttachments, applySent, unhideAttachment]);

  const handleRemoveAttachment = (url: string) => {
    const list = story.attachments ?? [];
    const index = list.findIndex((a) => a.url === url);
    if (index < 0 || pendingRemovalsRef.current.has(url)) return;
    pendingRemovalsRef.current.set(url, { attachment: list[index], index, state: 'pending', closed: false });
    setHiddenAttachmentUrls((cur) => [...cur, url]);
    addToast({
      title: t('attachmentRemovedToast'),
      body: list[index].name ?? undefined,
      bodySingleLine: true,
      action: { label: t('attachmentUndoAction'), onClick: () => { undoRemoveAttachment(url); } },
      onClose: (reason) => {
        const p = pendingRemovalsRef.current.get(url);
        if (reason === 'action' || !p) return;
        // 토스트가 닫히면 되돌리기 길이 끝난다 — 응답이 이미 왔으면 대기표를 지금, 아니면 응답 뒤에 치운다.
        p.closed = true;
        if (p.state === 'done') { pendingRemovalsRef.current.delete(url); return; }
        queueRemovals([url], false);
      },
    });
  };

  // E-FILE S4: 스토리 첨부 — GCS 업로드 후 PATCH {attachments} (전체 교체이므로 기존+신규 머지 필수).
  // story #4345(까디르 4718 ③) — 업로드의 PATCH도 **같은 줄**에 선다. 예전엔 올리기 시작할 때의 목록 스냅숏으로 PATCH해서, 삭제가 가는 중에
  // 업로드가 끝나면 지운 항목을 되넣었다(이 PR이 삭제를 늦추며 생긴 창). 이제 보내는 순간의 최신 서버 목록(가는 중 삭제 빼고 · 되넣는 중 넣고)에 새 파일을 붙인다.
  const handleAttachFiles = async (files: File[]) => {
    if (files.length === 0 || uploadingAttachment) return;
    const current = story.attachments ?? [];
    const room = STORY_ATTACHMENT_LIMIT - current.length;
    if (room <= 0) return;
    setUploadingAttachment(true);
    setAttachError(false);
    try {
      const uploaded: SendAttachment[] = [];
      for (const file of files.slice(0, room)) {
        const fd = new FormData();
        fd.append('file', file);
        // 03fe1663: project_id는 업로드 라우트가 story에서 server-side 도출(클라이언트 전달 불요).
        const res = await fetch(`/api/stories/${story.id}/attachments`, { method: 'POST', body: fd });
        if (!res.ok) throw new Error('upload failed');
        uploaded.push(await res.json() as SendAttachment);
      }
      const ok = await enqueue(async () => {
        const base = outgoingAttachments(new Set());
        const next = [...base, ...uploaded.filter((u) => !base.some((a) => a.url === u.url))]; // 전체 교체: 최신 목록 보존 + 신규 누적
        const result = await sendAttachments(next, false);
        applySent(result, next);
        return !!result.updated;
      });
      if (!ok) setAttachError(true);
    } catch {
      setAttachError(true);
    } finally {
      setUploadingAttachment(false);
    }
  };

  // S3: paste an image while editing a story → upload as an attachment (same path as the
  // file picker). Non-image pastes fall through to normal textarea paste.
  const handlePasteAttach = (e: ClipboardEvent) => {
    const images = imageFilesFromClipboard(e);
    if (images.length > 0) {
      e.preventDefault();
      void handleAttachFiles(images);
    }
  };

  const visibleAttachments = (story.attachments ?? []).filter((a) => !hiddenAttachmentUrls.includes(a.url));

  // 탭이 숨거나 페이지를 떠나면 대기 중인 삭제를 keepalive로 지금(한 번만) · 화면을 떠나면(언마운트) 줄에 세운다.
  useEffect(() => {
    mountedRef.current = true;
    const onVisibility = () => { if (document.visibilityState === 'hidden') flushRemovalsNow(); };
    const onLeave = () => queueRemovals([...pendingRemovalsRef.current.keys()], true); // 떠나는 순간의 대기표(살아 있는 Map)
    window.addEventListener('pagehide', flushRemovalsNow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushRemovalsNow);
      document.removeEventListener('visibilitychange', onVisibility);
      mountedRef.current = false;
      onLeave();
    };
  }, [flushRemovalsNow, queueRemovals]);

  // Fetch comments
  useEffect(() => {
    let cancelled = false;
    async function fetchComments() {
      setLoadingComments(true);
      try {
        const res = await fetchWithAuth(`/api/stories/${story.id}/comments?limit=20`);
        if (cancelled) return;
        if (res.ok) {
          const json = await res.json();
          if (cancelled) return;
          setComments(json.data ?? []);
          // story #2230: BE meta 필드는 snake_case(next_cursor) — camelCase 로 읽어 항상
          // undefined였던 것이 커서가 죽어 보이던 세 번째 원인(BE 미반영·프록시 이중포장과 직렬).
          // story #2231 AC4: 그 casing 판단을 여기서 다시 하지 않는다 — 공용 파서로 위임.
          setNextCommentsCursor(parseCursorMeta(json.meta, 'story-detail-panel:comments').nextCursor);
        }
      } catch {
        if (!cancelled) setComments([]);
      } finally {
        if (!cancelled) setLoadingComments(false);
      }
    }
    void fetchComments();
    return () => { cancelled = true; };
  }, [story.id, orgSyncVersion]);

  // Fetch activities
  useEffect(() => {
    let cancelled = false;
    async function fetchActivities() {
      setLoadingActivities(true);
      try {
        const res = await fetchWithAuth(`/api/stories/${story.id}/activities?limit=20`);
        if (cancelled) return;
        if (res.ok) {
          const json = await res.json();
          if (cancelled) return;
          setActivities(json.data ?? []);
          // story #2231 AC4: BE list_activities는 아직 cursor를 안 낸다(CAPPED-NO-NEXT-PAGE) —
          // 지금은 meta가 없어 "더 없음"으로 낙하하는 게 맞지만, 조용히가 아니라 console.error로
          // 드러나야 다음에 BE가 cursor를 추가했을 때 이 자리가 계속 죽어 있는 걸 놓치지 않는다.
          setNextActivitiesCursor(parseCursorMeta(json.meta, 'story-detail-panel:activities').nextCursor);
        }
      } catch {
        if (!cancelled) setActivities([]);
      } finally {
        if (!cancelled) setLoadingActivities(false);
      }
    }
    void fetchActivities();
    return () => { cancelled = true; };
  }, [story.id, orgSyncVersion]);

  // ESC 키로 닫기
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // [SID:4367] 한 Esc = 한 층 — 안쪽 층(설명 · AC의 `#` 후보 · 산출물 댓글 쓰기 칸 · 포털 메뉴)이 이 Esc로 자기를 닫고
        // preventDefault했으면 편집 취소 · 패널 닫기를 하지 않는다(후보를 닫으려던 Esc가 쓴 글까지 버리던 결함).
        if (e.defaultPrevented) return;
        // [SID:4369] 유나 규칙 — ① 조합 중 Esc = 조합만 ② 글 있는 여러 줄 칸(댓글 · 설명 · AC …)의 첫 Esc = 칸에서만 빠져나옴(초점 = 패널 뿌리 ·
        // 글 유지) ③ 그 밖 · 둘째 Esc = 패널 닫힘. Esc는 여러 줄 글을 버리지 않는다(설명 · AC «Esc = 편집 취소»는 없앰 — 초안은 useFieldDraft에 남음).
        if (leaveMultilineFieldOnEsc(e, panelTrapRef.current)) return;
        // 한 줄 칸(제목 인라인)은 «Esc = 취소» 관례 그대로.
        if (editingTitle) { setEditingTitle(false); setTitleDraft(story.title); return; }
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [onClose, editingTitle, story.title, panelTrapRef]);

  const handleSubmitComment = async () => {
    if (!commentInput.trim() || submittingComment) return;

    setSubmittingComment(true);
    try {
      const res = await fetch(`/api/stories/${story.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: commentInput }),
      });

      if (res.ok) {
        const json = await res.json();
        setComments((prev) => [json.data, ...prev]);
        clearCommentDraft();
      }
    } catch {
      // silent
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleLoadMoreComments = async () => {
    if (!nextCommentsCursor || loadingMoreComments) return;

    setLoadingMoreComments(true);
    try {
      const res = await fetch(`/api/stories/${story.id}/comments?limit=20&cursor=${encodeURIComponent(nextCommentsCursor)}`);
      if (res.ok) {
        const json = await res.json();
        setComments((prev) => [...prev, ...(json.data ?? [])]);
        setNextCommentsCursor(parseCursorMeta(json.meta, 'story-detail-panel:comments:loadMore').nextCursor);
      }
    } finally {
      setLoadingMoreComments(false);
    }
  };

  const handleLoadMoreActivities = async () => {
    if (!nextActivitiesCursor || loadingMoreActivities) return;

    setLoadingMoreActivities(true);
    try {
      const res = await fetch(`/api/stories/${story.id}/activities?limit=20&cursor=${encodeURIComponent(nextActivitiesCursor)}`);
      if (res.ok) {
        const json = await res.json();
        setActivities((prev) => [...prev, ...(json.data ?? [])]);
        setNextActivitiesCursor(parseCursorMeta(json.meta, 'story-detail-panel:activities:loadMore').nextCursor);
      }
    } finally {
      setLoadingMoreActivities(false);
    }
  };

  // E-BOARD S4: Activity 상세화 — old→new resolve(UUID 노출 0)·화살표. 긴 값은 expanded 시 전체 표시.
  const truncate = (v: string, n = 40) => (v.length > n ? `${v.slice(0, n)}…` : v);
  const renderChange = (oldLabel: string | null, newLabel: string, expand: boolean): React.ReactNode => (
    <span className="inline-flex flex-wrap items-center gap-1 align-middle">
      {oldLabel != null ? (
        <>
          <span className="min-h-5 rounded bg-ds-surface-sunk px-1.5 py-0.5 text-xs text-muted-foreground line-through">{expand ? oldLabel : truncate(oldLabel)}</span>
          <span className="text-muted-foreground">→</span>
        </>
      ) : null}
      <span className="min-h-5 rounded bg-ds-surface-sunk px-1.5 py-0.5 text-xs font-medium text-foreground">{expand ? newLabel : truncate(newLabel)}</span>
    </span>
  );
  // [SID:4286 · 까디르 P1] id가 있는데 «—»이던 자리(아는 사람 · 모르는 사람 뭉갬) — id 없음만 «—».
  // [SID:4300] 조직 표를 받는 동안은 빈 글자.
  const memberName = (id: string | null) => (id ? memberLookup(memberMap, id, tc, { loaded: memberNamesLoaded })?.label ?? '' : '—');
  const epicName = (id: string | null) => (id ? (epicMap[id] ?? '—') : '—');
  const sprintName = (id: string | null) => (id ? (sprintMap[id] ?? '—') : '—');

  // story #3875(§⑤ 낱말 드리프트, PO 확定 2026-09-14) — status_changed의 old/new는
  // canonical slug("in-progress" 등)라 그대로 그리면 영문 원시 값이 새므로, 헤더의
  // statusLabel 계산(846행 부근)과 같은 정본 경로(getStatusLabel prop 우선 → statusKeyMap
  // 경유 t() → 최후 폴백만 원 slug)로 임의 slug 하나를 해석하는 헬퍼를 둔다.
  const resolveStatusLabel = (slug: string): string => {
    const key = statusKeyMap[slug];
    return getStatusLabel?.(slug) ?? (key ? t(key) : slug);
  };

  // story 5220: the priority slugs the backend stores, in the board's words (a slug outside the four is shown as it is)
  const priorityLabel = (slug: string): string => {
    switch (slug) {
      case 'critical': return t('activityPriorityCritical');
      case 'high': return t('activityPriorityHigh');
      case 'medium': return t('activityPriorityMedium');
      case 'low': return t('activityPriorityLow');
      default: return slug;
    }
  };

  const formatActivityMessage = (activity: Activity, expand: boolean): React.ReactNode => {
    const { activity_type, old_value, new_value } = activity;
    switch (activity_type) {
      case 'created':
        return <span className="text-foreground">{t('activityCreatedLabel')}{new_value ? <>: <span className="font-medium">{expand ? new_value : truncate(new_value)}</span></> : null}</span>;
      case 'status_changed':
        return <span className="text-foreground">{t('status')} {renderChange(old_value ? resolveStatusLabel(old_value) : null, new_value ? resolveStatusLabel(new_value) : '—', expand)}</span>;
      case 'assignee_changed':
        // story #3875 — §⑤-1 낱말 표(doc a699be00)가 이 자리를 「담당」으로 확定(기존
        // board.assignee="담당자"와 다른 낱말·다른 키, 재사용 아님).
        return <span className="text-foreground">{t('activityAssigneeLabel')} {renderChange(old_value ? memberName(old_value) : null, memberName(new_value), expand)}</span>;
      case 'title_changed':
        return <span className="text-foreground">{t('activityTitleLabel')} {renderChange(old_value, new_value ?? '—', expand)}</span>;
      // story 5220: the backend now records these edits in the story's history. The two long texts carry only the lengths (old_value / new_value are character counts), never the text.
      case 'description_changed':
        return <span className="text-ds-ink">{t('activityDescriptionEdited', { before: old_value ?? '0', after: new_value ?? '0' })}</span>;
      case 'acceptance_criteria_changed':
        return <span className="text-ds-ink">{t('activityAcceptanceEdited', { before: old_value ?? '0', after: new_value ?? '0' })}</span>;
      case 'priority_changed':
        return <span className="text-ds-ink">{t('activityPriorityLabel')} {renderChange(old_value ? priorityLabel(old_value) : null, new_value ? priorityLabel(new_value) : '—', expand)}</span>;
      case 'story_points_changed':
        return <span className="text-ds-ink">{t('storyPoints')} {renderChange(old_value, new_value ?? '—', expand)}</span>;
      case 'epic_changed':
        return <span className="text-foreground">{t('activityEpicLabel')} {renderChange(old_value ? epicName(old_value) : null, epicName(new_value), expand)}</span>;
      case 'sprint_changed':
        return <span className="text-foreground">{t('activitySprintLabel')} {renderChange(old_value ? sprintName(old_value) : null, sprintName(new_value), expand)}</span>;
      default:
        // story #3875(AC1) — 미분류 activity_type(내부 enum)을 그대로 그리지 않는다 — 중립
        // 라벨 1개로 감싼다(어떤 유형이 오든 t() 경유, 원시 enum 노출 0). §⑤-1(doc
        // a699be00)이 「알 수 없음」(오류처럼 읽힘)이 아니라 「그 밖의 변경」으로 확定.
        return <span className="text-foreground">{t('activityOtherChangeLabel')}</span>;
    }
  };

  return (
    <>
      {/* Backdrop — overlay 모드(story #2354)에선 완전히 투명한 클릭-바깥-닫기 레이어일 뿐,
          지도를 시각적으로 가리지 않는다(blur/dim 없음 — AC2 "누른 노드를 가리지 않는다"). */}
      <div
        className={overlayPosition ? 'fixed inset-0 z-40' : 'fixed inset-0 z-40 bg-overlay-backdrop backdrop-blur-sm lg:bg-transparent'}
        onClick={(e) => {
          if (e.detail > 1 && openedByCardRef.current) return;
          openedByCardRef.current = false;
          onClose();
        }}
        aria-hidden="true"
      />

      {/* Panel — overlay 모드에선 전체화면 드로어 대신 지도 위에 겹치는 소형 팝오버(호출부가
          계산한 top/bottom + maxHeightPx). 내부 콘텐츠(작업목록·댓글·편집 등)는 완전히 동일 —
          «재사용»이지 새 컴포넌트가 아니다(story #2354 AC7). */}
      <div
        ref={panelTrapRef}
        onPointerDownCapture={() => { openedByCardRef.current = false; }}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={story.title}
        // story #3007(로드맵 P2·PR-E, L1) — 모바일 시트/데스크톱 사이드시트 둘 다 floating이라
        // --elev-overlay.
        className={overlayPosition
          ? `fixed inset-x-4 z-50 mx-auto max-w-xl overflow-hidden rounded-lg border border-ds-line ${LAYER.panel} shadow-[var(--elev-overlay)] outline-none backdrop-blur-xl sm:inset-x-auto sm:right-4 sm:w-full`
          : `fixed inset-0 z-50 ${LAYER.panel} shadow-[var(--elev-overlay)] outline-none backdrop-blur-xl lg:inset-y-0 lg:left-auto lg:right-0 lg:w-full lg:max-w-4xl lg:border-l lg:border-ds-line`}
        style={overlayPosition ? { top: overlayPosition.top, height: overlayPosition.heightPx } : undefined}
      >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between border-b border-ds-line p-5">
          <div className="flex-1 space-y-2 pr-3">
            {story.story_number ? (
              <span className="block text-xs font-medium text-muted-foreground">#{story.story_number}</span>
            ) : null}
            {editingTitle ? (
              <div className="space-y-2">
                <Input
                  ref={titleInputRef}
                  data-testid="story-title-input"
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    // 한글 등 입력기 조합 중의 엔터는 «글자 확정 키»다 — 저장으로 읽으면 반쯤 쓴 제목이 저장되고 편집창이 닫혀 확정된 글자가 사라진다(4831 측정 중 발견).
                    if (isImeComposing(e)) return;
                    if (e.key === 'Enter') void handleSaveTitle();
                  }}
                  className="h-auto px-2 py-1 text-lg font-semibold lg:text-lg"
                />
                <div className="flex gap-2">
                  <Button variant="primary" onClick={handleSaveTitle} disabled={savingTitle || !titleDraft.trim()}>
                    {savingTitle ? t('loading') : t('save')}
                  </Button>
                  <Button variant="quiet" onClick={() => { setEditingTitle(false); setTitleDraft(story.title); }}>
                    {t('cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                type="button"
                variant="quiet"
                // [SID:4362] 디자인 Button 기본이 whitespace-nowrap이라 제목이 한 줄로 패널 밖까지 늘었다(390에서 525px · 초점 링도 패널 밖) →
                // 줄바꿈 허용 · 긴 낱말(경로 · URL)도 꺾음.
                className="group h-auto min-h-0 w-full min-w-0 items-start justify-start gap-1 whitespace-normal p-0 text-left font-normal"
                onClick={() => setEditingTitle(true)}
              >
                <h2 className="min-w-0 text-lg font-semibold text-foreground [overflow-wrap:anywhere]">{story.title}</h2>
                <span className="mt-1 shrink-0 text-xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">✎</span>
              </Button>
            )}
            <div className="flex items-center gap-2">
              <Menu>
                <MenuTrigger
                  render={
                    <Button type="button" variant="quiet" className="h-auto min-h-0 min-w-0 p-0" disabled={savingStatus} aria-label={t('status')}>
                      {/* 4908 — 머리에서 가장 눈에 띄는 요소라 공용 Badge(눌린 거친 결)가 아니라 ds Chip(점 + 글 + 경계 ds-line · 결 없음)으로. 이 자리만 — 공용 Badge는 그대로. 메뉴의 ✓ 표시와 같은 낱말(statusLabel). */}
                      <Chip tone={STATUS_CHIP_TONE[localStatus] ?? 'neutral'} dot className="h-6 cursor-pointer px-2.5 transition hover:brightness-95" data-testid="story-detail-status-chip">
                        {statusLabel}
                        <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
                      </Chip>
                    </Button>
                  }
                />
                <MenuContent align="start">
                  {COLUMNS.map((col) => {
                    const isCurrent = col.id === localStatus;
                    // 정공법 A(c1cd484b): 전이-순서 disable 제거 — 어느 상태로든 선택 가능(하드블록 X).
                    // 비정상 점프는 /status 응답 violation → 비차단 토스트로 가시화.
                    return (
                      <MenuItem
                        key={col.id}
                        disabled={savingStatus || isCurrent}
                        onClick={() => { if (!isCurrent) void handleChangeStatus(col.id); }}
                      >
                        <Check className={`size-ds-icon-sm ${isCurrent ? '' : 'opacity-0'}`} />
                        {getStatusLabel?.(col.id) ?? t(statusKeyMap[col.id] ?? col.i18nKey)}
                      </MenuItem>
                    );
                  })}
                </MenuContent>
              </Menu>
              {/* P0-04(trust-pipeline-minimal-decision) — in-flight 전용 신뢰 칩(입력 필요/병합
                  대기). done엔 렌더 0(TrustSeal 중복 방지)·무신호(gate 없음)면 칩 자체 미렌더. 5-status
                  배지는 무변경(순수 additive 오버레이). 칸반 카드엔 안 얹음(Proofline이 이미 담당).
                  story #2e583f9e(2984-S7, 유나 확定 2026-08-25) — soft-fill SHIFT→헤어라인. dot은
                  색 신호 그대로 KEEP(merge_ready=green·기타=amber) — 계열색 텍스트만 헤어라인 위에서
                  라이트 AA 미달이라 text-foreground로 이전(대비표 정본). */}
              {trustChip && trustChipLabel ? (
                // 4908 — 옛 proof 헤어라인 칩 → ds Chip(점 + 낱말): 입력 필요 = 손 필요(needs-hand) · 병합 대기 = 끝남 쪽(done).
                <Chip data-testid="story-detail-trust-chip" tone={trustChip === 'merge_ready' ? 'done' : 'needs-hand'} dot className="h-6 px-2.5">
                  {trustChipLabel}
                </Chip>
              ) : null}
              {/* story #2258 AC2 — 검증요청: pending "qa" gate가 없을 때만 요청 버튼, 있으면 대기 배지. */}
              {chipGates.some((g) => g.gate_type === 'qa' && g.status === 'pending') ? (
                <Chip tone="needs-hand" dot className="h-6 px-2.5">
                  {t('verificationPending')}
                </Chip>
              ) : (
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => void handleRequestVerification()}
                  disabled={requestingVerification}
                  className="h-auto min-h-0 min-w-0 inline-flex items-center gap-1 rounded-xl border border-ds-line bg-transparent px-2 py-0.5 text-editorial-meta font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  {requestingVerification ? t('loading') : t('requestVerification')}
                </Button>
              )}
            </div>
            {/* E-VERIFY V0-S3 Lv1/Lv2 + P0-04 Claimed-vs-Verified — 완료 badge의 연장으로 읽히도록
                바로 아래. 증거 0이면 EvidenceSection 자체가 null 렌더(행 미노출, §7 상태 매트릭스). */}
            <EvidenceSection
              workItemId={story.id}
              workItemType="story"
              selfReported={story.self_reported}
              humanVerified={story.human_verified}
              humanVerifiedBy={story.human_verified_by}
              humanVerifiedAt={story.human_verified_at}
              memberMap={memberMap}
              memberNamesLoaded={memberNamesLoaded}
            />
            {/* story #2265(C-7) PR1b — "대화 근거"(proof). EvidenceSection 바로 아래,
                "근거" 계열 이름으로(구조 이름 "참조"·"임베드" 미노출, PO 확定). 0건이면
                EvidenceSection과 동일하게 null 렌더. */}
            <ChatProofSection storyId={story.id} />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* story #2104 — BE stories.py:1056이 human-only로 hard-delete를 403 거부한다(되돌릴
                수 없는 조작). 에이전트 계정에도 트리거를 열어두면 #2091/#2103과 같은 결함이라
                미리 숨긴다. */}
            <HumanOnlyAction>
              {/* story 4945 — 닫기(✕) 바로 옆에 지우기가 늘 떠 있어 잘못 누르기 쉬웠다(PO 11-14). 지우기는 «더 보기 ⋯» 안으로 — 같은 동작 · 확인 창(ConfirmDialog)은 그대로. */}
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="quiet"
                      className="h-auto min-h-0 min-w-0 rounded-md border border-ds-line px-2.5 py-2 text-muted-foreground hover:text-foreground"
                      aria-label={t('panelMoreActions')}
                      data-testid="story-detail-more"
                    >
                      <MoreHorizontal className="size-ds-icon-sm" aria-hidden="true" />
                    </Button>
                  }
                />
                <MenuContent align="end">
                  <MenuItem variant="danger" onClick={() => setShowDeleteConfirm(true)} data-testid="story-detail-delete">
                    {t('deleteStory')}
                  </MenuItem>
                </MenuContent>
              </Menu>
            </HumanOnlyAction>
            <Button type="button" variant="quiet" onClick={onClose} className="h-auto min-h-0 min-w-0 rounded-md border border-ds-line px-3 py-2 text-muted-foreground hover:text-foreground">✕</Button>
          </div>
        </div>
        {/* story #2528 — 전역 스크롤바 숨김(#2165) 하에선 스크롤은 되나 바가 안 보여 하단
            (완료조건·댓글)을 인지할 신호가 없었다. .scrollbar-visible은 globals.css의 범용
            옵트인(신규 CSS 아님) — .tableWrapper(#2203)가 이미 라이브 양성으로 검증한 패턴. */}
        <div className="scrollbar-visible flex-1 overflow-y-auto p-5">
          {/* 4908 — 첫 화면 위는 제목 · 상태(머리) 바로 아래 속성 칸이다. lg 이상: 왼쪽 열 = 작업 칸 줄(접힘) · 본문, 오른쪽 열 = 속성 칸(스크롤해도 따라오는 sticky). 좁은 폭: 작업 칸 한 줄 → 속성 칸 → 본문(담당 · 상태가 첫 화면 안에 든다). DOM 순서 = 작업 칸 줄 → 속성 칸 → 본문(초점 순서도 같다). */}
          <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_16rem] lg:grid-rows-[auto_1fr] lg:gap-x-6">
            {/* E-UI-DAEGBYEON P0 — Workcell 데뷔(최소 실화면 배선, story `e5310d1b`) + story #2922
                W1 2×2 재설계. Evidence는 null(정직한 "아직 근거 없음" — EvidenceSection/
                StoryMergeGate 실데이터 매핑은 후속 스코프, 대체 아님).
                story #2993(PO 확定①②) — 이전엔 pipelineStage(done=null)·proofHuman(에이전트
                단독배정=null) 둘 중 하나만 없어도 Workcell 전체가 사라져 "주전장이 안
                보인다" 실사고로 이어졌다. 이제 무조건 렌더 — 각자 정직한 빈 상태로 대체
                (owner=null→"담당자 없음", pipelineStage=null→"파이프라인 범위 밖"). 지어낸
                값은 여전히 0(no-fiction 원칙 유지). */}
            <div className="min-w-0 space-y-5 lg:col-start-1 lg:row-start-1">
            <WorkcellFold
              evidenceCount={workcellEvidence ? [workcellEvidenceSignal, workcellTrustSeal, workcellGate].filter(Boolean).length : 0}
              conversationCount={chatProofSummary === undefined ? undefined : (chatProofSummary.count ?? 0) + workcellMessages.length}
              title={story.title}
              pipelineStage={pipelineStage}
              // story 4906 ⑩ (PO 11-12 [A]): the three steps that come straight from the status say the STATUS word — the same word as the status chip above (not «Queued» beside «Ready for Dev»)
              // — only while status and stage AGREE (the live stage refresh updates the stage first; a status word for a stage the status does not map to would be stale): then the stage word stays
              currentStageLabel={STATUS_BACKED_STAGE[localStatus] === pipelineStage ? statusLabel : undefined}
              brief={{
                goal: story.description?.trim() || null,
                // story #178c7c6d(3015②) — 예전엔 board 네임스페이스의 옛 DoD 미기재 문자열
                // 키를 직접 호출해 넘겼으나, 이제 null로 정직하게 부재를 표현한다. 표시
                // 문구·"본문 AC 보기" 링크는 BriefLayer가 소유(워크셀 자체 i18n으로 이관,
                // 그 옛 board 키는 폐기).
                dod: story.acceptance_criteria?.trim() || null,
                owner: proofHuman ? { name: proofHuman.name, label: proofHuman.name ? undefined : memberDisplayLabel(null, tc), role: 'human' } : null,
                agent: proofAgent ? { name: proofAgent.name, label: proofAgent.name ? undefined : memberDisplayLabel(null, tc) } : undefined,
                onGoalMore: scrollToDescriptionSection,
                onDodMore: scrollToAcceptanceCriteriaSection,
              }}
              run={{
                now: statusLabel,
                stage: statusLabel,
                tools: [],
                scopes: [],
                blocked: story.blocked_by?.length ? t('workcellBlockedReason') : null,
                nextNeed: WORKCELL_NEXT_NEED_BY_STATUS[localStatus] ?? null,
              }}
              evidence={workcellEvidence}
              conversation={{ view: 'run', messages: workcellMessages, chatProof: chatProofSummary }}
            />
            {/* E-DG S12: handoff stuck UX — DISPATCH 직후·handoff_stuck일 때만 조건부 렌더(자체 게이트) */}
            <StuckHandoffSection storyId={story.id} memberMap={memberMap} />
            </div>

            {/* 4908 — 본문 / 속성 칸 분리. 좁은 폭(<lg)에서는 속성 칸이 본문 앞에 서고(예전 순서와 같다: 담당 · 레시피 · 디스패치 · 포인트 · 라벨 · PR), lg 이상에서는 오른쪽 열 맨 위에 붙어 따라온다(sticky). */}
              {/* 4908 — 서랍 = 내용 칸 층(LAYER.panel) · 속성 칸 = 한 단 다른 면(LAYER.rowOthers) + 경계: 자리만 나뉘지 않고 눈으로 갈린다(서랍 → 속성 칸 ≥ 0.05, layer-rule.test). 이 면 위에서 옛 흐린 글(muted-foreground)이 다크 4.44:1로 모자라 속성 칸 안에서만 ds-ink-3(다크 4.56:1)로 바꾼다. */}
              <aside data-testid="story-detail-properties" aria-label={t('detailProperties')} className={`min-w-0 space-y-5 rounded-lg border border-ds-line ${LAYER.rowOthers} p-3 [--muted-foreground:var(--ds-ink-3)] lg:sticky lg:top-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start`}>
            <div>
              <div className="flex items-center justify-between">
                <span className="text-micro font-mono uppercase tracking-wider text-muted-foreground">{t('assignee')}</span>
                {!editingAssignee && (
                  <Button
                    type="button"
                    variant="quiet"
                    onClick={() => setEditingAssignee(true)}
                    className="h-auto min-h-0 min-w-0 p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                  >
                    ✎ {t('edit')}
                  </Button>
                )}
              </div>
              {editingAssignee ? (
                <div className="mt-1 flex flex-col gap-1 rounded-md border border-ds-line bg-ds-surface p-1">
                  <Button
                    type="button"
                    variant="quiet"
                    onClick={() => void handleClearAssignees()}
                    className="h-auto min-h-0 w-full min-w-0 justify-start rounded px-2 py-1.5 text-left text-sm font-normal text-muted-foreground"
                  >
                    — {t('clearAssignees')}
                  </Button>
                  {/* story #3997 CHANGES(자체 그라운딩 확장 2026-09-17) — 담당자 배정
                      토글 후보에서 「시스템 발행」 제외(연결 대상이 아닌 내부 멤버).
                      memberMap 기반 기존 배정 표시는 안 건드린다(위 참고). */}
                  {/* story #4284 — 이름 없는 구성원은 «이름 없는 구성원»(common.memberUnnamed). 라벨을 행 데이터에 실어 `{m.label}`로 그린다. */}
                  {/* 유나 판정 — 이름 없는 구성원이 둘 이상이면 id 꼬리로 가른다(memberRowLabels · 역할이 안 보이는 목록이라 늘 id 꼬리). */}
                  {(() => {
                    const pickable = members.filter((m, i, arr) => arr.findIndex((x) => x.id === m.id) === i && !isSystemPublisher(m.runtime_type));
                    const rowLabels = memberRowLabels(pickable, tc, () => '');
                    return pickable.map((m) => ({ ...m, label: rowLabels.get(m.id) ?? memberDisplayLabel(m.name, tc) }));
                  })().map((m) => {
                    const selected = localAssigneeIds.includes(m.id);
                    return (
                      <Button
                        key={m.id}
                        type="button"
                        variant="quiet"
                        onClick={() => void handleToggleAssignee(m.id)}
                        aria-pressed={selected}
                        className={`h-auto min-h-0 w-full min-w-0 items-center justify-start gap-2 whitespace-normal rounded px-2 py-1.5 text-left text-sm ${selected ? 'font-medium text-foreground' : 'font-normal text-muted-foreground'}`}
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center leading-none justify-center rounded-full bg-ds-surface-sunk text-micro font-medium text-foreground">
                          {/* story #4284 — 이름 없는 구성원은 타입대로 아이콘(에이전트 Bot · 사람 User · UnnamedMemberIcon 정본 · 유나 판정). */}
                          {m.name ? firstGraphemes(m.name, 2).toUpperCase() : <UnnamedMemberIcon type={m.type} />}
                        </span>
                        {/* [SID:4362 · PO 18:11Z 전수] 디자인 Button 기본 nowrap이라 긴 구성원 이름이 줄 밖으로 넘쳤다(390에서 글 483px · 줄 338px) → 줄바꿈 · 긴 낱말 꺾음. */}
                        <span data-assignee-name="" className="min-w-0 flex-1 [overflow-wrap:anywhere]">{m.label}</span>
                        {selected && <span className="ml-auto shrink-0 text-ds-action-text">✓</span>}
                      </Button>
                    );
                  })}
                  <Button
                    type="button"
                    variant="quiet"
                    onClick={() => setEditingAssignee(false)}
                    className="h-auto min-h-0 mt-1 w-full min-w-0 rounded px-2 py-1 text-center text-xs font-normal text-muted-foreground"
                  >
                    {t('cancel')}
                  </Button>
                </div>
              ) : (
                <p className="mt-1 min-h-5 text-sm text-foreground">
                  {localAssigneeIds.length > 0
                    ? localAssigneeIds.map((id) => memberLookup(memberMap, id, tc, { loaded: memberNamesLoaded })?.label ?? '').filter(Boolean).join(', ')
                    : '—'}
                </p>
              )}
            </div>

            {/* story #4075([E-RECIPE-1] «레시피 시작») — assignee 인접·Dispatch 바로 위(위
                Dispatch 주석과 동일 "킥오프=담당자 선택 후 액션" 배치 원칙). 활성화 판단·
                dedup 판정 전부 RecipeStartSection 내부(useRecipeStartCandidates)에 위임. */}
            <RecipeStartSection storyId={story.id} projectId={projectId} />

            {/* E-BOARD S1: Dispatch — assignee 인접(킥오프=assignee 선택 후 액션). EntityDispatchPanel 마운트만(신규 디자인 0). */}
            {projectId && (
              <div className="rounded-lg border border-ds-line bg-ds-surface p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('dispatch')}</p>
                <EntityDispatchPanel
                  entityType="story"
                  entityId={story.id}
                  projectId={projectId}
                  currentAssigneeId={localAssigneeIds.length > 1 ? undefined : (localAssigneeIds[0] ?? story.assignee_id)}
                  // story #2133 — normalizeAssigneePatch가 assignee_id/assignee_ids 정합을
                  // 강제해, 이 경로만 한쪽을 빠뜨리는 실수(#2384 근본)가 구조적으로 불가능해진다.
                  onAssigneePatched={(aid) => {
                    const assigneePatch = normalizeAssigneePatch({ assignee_id: aid });
                    assigneeIdsRef.current = assigneePatch.assignee_ids;
                    setLocalAssigneeIds(assigneePatch.assignee_ids);
                    onStoryUpdate?.({ ...story, ...assigneePatch });
                  }}
                />
              </div>
            )}

            {story.story_points != null ? (
              <div>
                <span className="text-micro font-mono uppercase tracking-wider text-muted-foreground">{t('storyPoints')}</span>
                <p className="mt-1 text-sm text-foreground">{t('storyPointsBadge', { count: story.story_points })}</p>
              </div>
            ) : null}

            {/* Labels */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-micro font-mono uppercase tracking-wider text-muted-foreground">
                  <Tag className="size-3" />
                  <span>{t('labelsSectionTitle')}</span>
                </div>
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => setShowLabelPicker((v) => !v)}
                  className="h-auto min-h-0 min-w-0 rounded px-1.5 py-0.5 text-micro font-normal text-muted-foreground"
                >
                  {showLabelPicker ? tc('close') : t('addGeneric')}
                </Button>
              </div>

              {loadingLabels ? (
                <p className="text-xs text-muted-foreground">{t('loading')}</p>
              ) : (
                <>
                  {storyLabels.length > 0 ? (
                    <div className="mb-2 flex flex-wrap gap-4 pt-3.5">
                      {storyLabels.map((label) => (
                        <span key={label.itemLabelId} className="group relative inline-flex max-w-full">
                          <Chip className="h-auto min-h-5 max-w-full py-0.5 font-sans text-xs text-ds-ink"><span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: label.color ?? LABEL_PRESET_COLORS[LABEL_PRESET_COLORS.length - 1] }} /><span className="min-w-0 truncate">{label.name}</span></Chip>
                          {/* story #4345 — 누르는 자리 24×24: 투명 버튼 안쪽 모서리에 예전 14px 원을 그대로 둔다(원 자리 · 크기 무변 · 칩 쪽으로 안 넓힘 —
                              모서리 자리 그대로 바깥쪽으로). 칩 줄 간격(gap · 위 여백)이 그 바깥 몫을 받아 옆 칩과 겹침 0. */}
                          <Button
                            type="button"
                            variant="quiet"
                            onClick={() => void handleDetachLabel(label.itemLabelId)}
                            className={cn('group/button h-auto absolute -right-3.5 -top-3.5 rounded-full p-0 hover:bg-transparent', HOVER_REVEAL, HOVER_REVEAL_HIT, 'items-end justify-start')}
                            aria-label={t('removeItemAction', { item: label.name })}
                          >
                            {/* story 3466 후속(무효 유틸 4곳) — text-destructive-foreground는 이 테마에 매핑이 없는 no-op.
                                trust-seal.tsx 선례로 hover 상태도 테마별 반전(dark:). 이제 원이 안쪽 span이라 버튼 hover를 group으로 받는다. */}
                            <span aria-hidden="true" className="flex size-3.5 items-center justify-center rounded-full bg-ds-ink-3/20 text-ds-ink group-hover/button:bg-ds-failed group-hover/button:text-ds-on-action">
                              <X className="size-2" />
                            </span>
                          </Button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mb-2 text-xs text-muted-foreground">{t('noLabel')}</p>
                  )}

                  {showLabelPicker && (
                    <div className="space-y-2 rounded-lg border border-ds-line bg-ds-surface p-2">
                      {/* Existing org labels */}
                      {orgLabels.filter((l) => !storyLabels.some((sl) => sl.id === l.id)).length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {orgLabels
                            .filter((l) => !storyLabels.some((sl) => sl.id === l.id))
                            .map((label) => (
                              <Button
                                key={label.id}
                                type="button"
                                variant="quiet"
                                onClick={() => void handleAttachLabel(label.id)}
                                className="h-auto min-h-0 min-w-0 max-w-full items-center gap-1.5 whitespace-normal rounded-full border border-ds-line-strong bg-ds-surface px-2 py-0.5 text-left text-xs font-normal text-foreground [overflow-wrap:anywhere] hover:bg-ds-surface-highest"
                              >
                                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: label.color ?? 'var(--muted-foreground)' }} />
                                {label.name}
                              </Button>
                            ))}
                        </div>
                      )}
                      {/* New label form */}
                      <div className="flex items-center gap-1.5">
                        <div className="flex gap-1">
                          {LABEL_PRESET_COLORS.map((hex) => (
                            <Button
                              key={hex}
                              type="button"
                              variant="quiet"
                              aria-pressed={newLabelColor === hex}
                              onClick={() => setNewLabelColor(hex)}
                              className={`h-4 min-h-0 w-4 min-w-0 rounded-full border-2 p-0 ${newLabelColor === hex ? 'border-foreground' : 'border-transparent'}`}
                              style={{ backgroundColor: hex }}
                              aria-label={hex}
                            />
                          ))}
                        </div>
                        <Input
                          type="text"
                          value={newLabelName}
                          onChange={(e) => setNewLabelName(e.target.value)}
                          // 조합 중의 엔터는 글자 확정 키 — 만들기로 읽으면 반쯤 쓴 이름의 조직 라벨이 실제로 만들어진다(4831 측정 중 발견).
                          onKeyDown={(e) => { if (isImeComposing(e)) return; if (e.key === 'Enter') void handleCreateLabel(); }}
                          placeholder={t('newLabelNamePlaceholder')}
                          className="h-auto min-w-0 flex-1 bg-ds-surface px-2 py-1 lg:text-xs dark:bg-ds-surface"
                        />
                        <Button
                          type="button"
                          variant="primary"
                          onClick={() => void handleCreateLabel()}
                          disabled={!newLabelName.trim() || creatingLabel}
                          className="h-auto min-h-0 min-w-0 rounded px-2 py-1 text-xs font-normal disabled:opacity-50"
                        >
                          {creatingLabel ? '...' : t('createLabel')}
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* E-GHAPP Bot-L.2: PR↔story 명시연결 관리(2-tier·connect-prompt 자체 처리) */}
            <PrLinkSection storyId={story.id} />

              </aside>
              <div data-testid="story-detail-main" className="min-w-0 space-y-5 lg:col-start-1 lg:row-start-2">
            {/* Description */}
            <div ref={descriptionSectionRef}>
              <div className="flex items-center justify-between">
                <span className="text-micro font-mono uppercase tracking-wider text-muted-foreground">{t('description')}</span>
                {!editingDescription && (
                  <Button
                    type="button"
                    variant="quiet"
                    onClick={() => setEditingDescription(true)}
                    className="h-auto min-h-0 min-w-0 p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                  >
                    ✎ {t('edit')}
                  </Button>
                )}
              </div>
              {editingDescription ? (
                <div className="mt-2 space-y-2" onKeyDown={(e) => saveOnCmdEnter(e, savingDescription, handleSaveDescription)}>
                  {/* story #2264(C-6) AC3: 새 자리 비용 = 설정 한 줄 — <textarea>를
                      <EntityAwareTextarea>로 바꾸고 projectId만 넘기면 `#` 피커가 붙는다.
                      참조 코어(chat-input-entity-tokens.ts/use-entity-picker.ts) diff 0. */}
                  <EntityAwareTextarea
                    data-testid="story-description-input"
                    value={descriptionDraft}
                    onChange={setDescriptionDraft}
                    onPaste={handlePasteAttach}
                    projectId={projectId}
                    placeholder={t('markdownPlaceholder')}
                    className="field-sizing-content min-h-40 resize-y py-2 font-mono lg:text-sm"
                    autoFocus
                    getEntityTypeLabel={getEntityTypeLabel}
                    entityCandidatesLabel={t('entityCandidatesLabel')}
                  />
                  <div className="flex gap-2">
                    <Button variant="primary" onClick={handleSaveDescription} disabled={savingDescription}>
                      {savingDescription ? t('loading') : t('save')}
                    </Button>
                    <Button variant="quiet" onClick={() => { setEditingDescription(false); clearDescriptionDraft(); }}>
                      {t('cancel')}
                    </Button>
                  </div>
                </div>
              ) : story.description ? (
                // 긴급 정정(2026-07-28, PO 검수·#2275) — 본문 전체에 클릭=편집모드 onClick이
                // 걸려 있으면 안의 링크 등 대화형 요소가 stopPropagation을 각각 붙여야만
                // 살아남는 구조라 위험하다(#2566은 링크 하나만 증상 패치). 상호작용 규약을
                // 아예 「편집 진입은 위 ✎ 수정 버튼으로만」으로 좁혀 원천 차단한다 — 본문
                // 안의 무엇을 눌러도 편집모드가 끼어들 수 없다.
                // ⛔이 div에 onClick을 다시 붙이지 않는다 — 편집 진입은 «수정 버튼»으로만.
                // 본문 안의 링크·멘션·체크박스가 자기 일을 해야 하기 때문이다.
                <div className="mt-2">
                  <DescriptionViewer description={story.description} references={outgoingRefs} bareNumberTargets={bareNumberTargets} />
                </div>
              ) : (
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => setEditingDescription(true)}
                  className="h-auto min-h-0 mt-2 w-full min-w-0 rounded-md border border-dashed border-ds-line py-3 text-sm font-normal text-muted-foreground hover:border-ds-action hover:text-ds-action-text"
                >
                  + {t('addDescription')}
                </Button>
              )}
            </div>

            {/* Acceptance Criteria — Description 블록 미러 (E-BOARD-UX S3) */}
            <div ref={acSectionRef}>
              <div className="flex items-center justify-between">
                <span className="text-micro font-mono uppercase tracking-wider text-muted-foreground">{t('acceptanceCriteria')}</span>
                {!editingAC && (
                  <Button
                    type="button"
                    variant="quiet"
                    onClick={() => setEditingAC(true)}
                    className="h-auto min-h-0 min-w-0 p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                  >
                    ✎ {t('edit')}
                  </Button>
                )}
              </div>
              {editingAC ? (
                <div className="mt-2 space-y-2" onKeyDown={(e) => saveOnCmdEnter(e, savingAC, handleSaveAC)}>
                  {/* story #2264(C-6) AC3: 같은 설정 한 줄 — description과 동일 컴포넌트 재사용. */}
                  <EntityAwareTextarea
                    value={acDraft}
                    onChange={setAcDraft}
                    projectId={projectId}
                    placeholder={t('markdownPlaceholder')}
                    className="field-sizing-content min-h-40 resize-y py-2 font-mono lg:text-sm"
                    autoFocus
                    getEntityTypeLabel={getEntityTypeLabel}
                    entityCandidatesLabel={t('entityCandidatesLabel')}
                  />
                  <div className="flex gap-2">
                    <Button variant="primary" onClick={handleSaveAC} disabled={savingAC}>
                      {savingAC ? t('loading') : t('save')}
                    </Button>
                    <Button variant="quiet" onClick={() => { setEditingAC(false); clearAcDraft(); }}>
                      {t('cancel')}
                    </Button>
                  </div>
                </div>
              ) : story.acceptance_criteria ? (
                // #2275 — description과 동일 처방: 편집 진입은 위 ✎ 수정 버튼으로만.
                // ⛔이 div에 onClick을 다시 붙이지 않는다 — 본문 안의 링크·멘션·체크박스가
                // 자기 일을 해야 하기 때문이다.
                <div className="mt-2">
                  <DescriptionViewer description={story.acceptance_criteria} references={outgoingRefs} bareNumberTargets={bareNumberTargets} />
                </div>
              ) : (
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => setEditingAC(true)}
                  className="h-auto min-h-0 mt-2 w-full min-w-0 rounded-md border border-dashed border-ds-line py-3 text-sm font-normal text-muted-foreground hover:border-ds-action hover:text-ds-action-text"
                >
                  + {t('addAcceptanceCriteria')}
                </Button>
              )}
            </div>

            {/* story #2315 — description/acceptance_criteria 저장이 참조를 조용히 거를 수
                있다는 것을 화면이 말한다(#2294와 동일 컴포넌트·동일 규율 — 종류-무관 문구). */}
            {referenceDropped.length > 0 && (
              <ReferenceDropNotice dropped={referenceDropped} onDismiss={() => setReferenceDropped([])} />
            )}

            {/* Attachments — chat-attach 자산 미러 (E-FILE S4) */}
            <div>
              <div className="flex items-center justify-between">
                <span className="text-micro font-mono uppercase tracking-wider text-muted-foreground">{t('attachments')}</span>
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => attachInputRef.current?.click()}
                  disabled={uploadingAttachment || (story.attachments?.length ?? 0) >= STORY_ATTACHMENT_LIMIT}
                  className="h-auto min-h-0 min-w-0 flex items-center gap-1 p-0 text-xs font-normal text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  <Paperclip className="size-3" /> {t('addGeneric')}
                </Button>
              </div>
              <input
                ref={attachInputRef}
                type="file"
                multiple
                className="hidden"
                accept="image/*,.pdf,.txt,.md,.csv"
                onChange={(e) => { void handleAttachFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }}
              />
              {visibleAttachments.length > 0 ? (
                <div className="mt-2 flex flex-col gap-1.5">
                  {visibleAttachments.map((att, i) => {
                    const isImage = att.content_type?.startsWith('image/');
                    const Icon = getFileIcon(att.content_type);
                    const label = att.name ?? t('attachmentFileFallback');
                    return (
                      <div key={att.url ?? i} className="group relative">
                        {/* a54ddc16 B1: 보드 첨부도 auth-gated 서명 라우트 경유(chat과 동일 컴포넌트·3상태). */}
                        {att.url ? (
                          isImage ? (
                            <AttachmentImage storedUrl={att.url} storyId={story.id} alt={label} />
                          ) : (
                            <AttachmentFile storedUrl={att.url} storyId={story.id} label={label} Icon={Icon} />
                          )
                        ) : null}
                        <Button
                          type="button"
                          variant="quiet"
                          onClick={() => handleRemoveAttachment(att.url)}
                          // story #4345 — 누르는 자리 24×24(아이콘 그대로 · padding) · 첨부 위 모서리 자리 그대로 바깥쪽으로(안쪽 가장자리 고정).
                          className={cn('h-auto absolute -right-1 -top-1 rounded bg-destructive-tint p-1.5 text-destructive hover:brightness-95', HOVER_REVEAL, HOVER_REVEAL_HIT)}
                          aria-label={t('attachmentDelete')}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : !uploadingAttachment ? (
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => attachInputRef.current?.click()}
                  className="h-auto min-h-0 mt-2 w-full min-w-0 rounded-md border border-dashed border-ds-line py-3 text-sm font-normal text-muted-foreground hover:border-ds-action hover:text-ds-action-text"
                >
                  + {t('addAttachment')}
                </Button>
              ) : null}
              {uploadingAttachment && (
                <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="size-ds-icon-sm animate-spin" /> {t('loading')}
                </div>
              )}
              {/* story #2105 2차 — handleAttachFiles가 재시도 전 setAttachError(false)를 먼저
                  호출해(위 정의) 매 시도마다 언마운트→리마운트된다. */}
              {attachError && (
                <p role="alert" aria-live="assertive" aria-atomic="true" className="mt-1 text-xs text-destructive">{t('attachmentUploadFailed')}</p>
              )}
            </div>

            {/* Dependencies — v2 (그래프 + 추가 + 경고) */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-micro font-mono uppercase tracking-wider text-muted-foreground">
                  <GitFork className="size-3" />
                  <span>{t('dependenciesSectionTitle')}</span>
                </div>
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => setShowAddDep((v) => !v)} aria-expanded={showAddDep}
                  className="h-auto min-h-0 min-w-0 flex items-center gap-0.5 rounded px-1.5 py-0.5 text-micro font-normal text-muted-foreground"
                >
                  <Plus className="size-3" />{t('dep.add')}
                </Button>
              </div>

              {/* 미완선행 경고 strip */}
              {(() => {
                const incompletePreds = deps.filter((d) =>
                  (d.dep_type === 'blocks' && d.to_id === story.id) ||
                  (d.dep_type === 'depends_on' && d.from_id === story.id)
                ).filter((d) => {
                  const otherId = d.dep_type === 'blocks' ? d.from_id : d.to_id;
                  return storyMap[otherId]?.status !== 'done';
                });
                if (incompletePreds.length === 0) return null;
                return (
                  <div className="mb-2 flex items-center gap-1.5 rounded-md border border-warning-border bg-warning-tint px-2.5 py-1.5 text-xs text-foreground">
                    <AlertTriangle className="size-3 shrink-0" />
                    <span>{t('dep.incompletePreds', { count: incompletePreds.length })}</span>
                  </div>
                );
              })()}

              {loadingDeps ? (
                <p className="text-xs text-muted-foreground">{t('loading')}</p>
              ) : (
                <div className="space-y-1.5">
                  {/* 컴팩트 그래프 */}
                  {deps.length > 0 && (
                    <div className="mb-2 rounded-lg border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] p-2">
                      <DependencyGraph
                        storyId={story.id}
                        deps={deps}
                        storyMap={storyMap}
                        onNavigate={onNavigate}
                      />
                    </div>
                  )}

                  {/* Blocked by (blocks && to_id=story) */}
                  {deps.filter((d) => d.dep_type === 'blocks' && d.to_id === story.id).map((d) => {
                    const blocker = storyMap[d.from_id];
                    return (
                      <div key={d.id} className="group flex w-full items-center gap-2 rounded-md border border-warning-border bg-warning-tint px-2.5 py-1.5 text-xs text-foreground">
                        <Button type="button" variant="quiet" onClick={() => onNavigate?.(d.from_id)} className="h-auto min-h-0 min-w-0 flex flex-1 items-center justify-start gap-2 p-0 text-left font-normal" disabled={!onNavigate}>
                          <AlertTriangle className="size-3 shrink-0" />
                          <span className="font-medium shrink-0">{t('dep.blockedByLabel')}</span>
                          <span className="min-w-0 truncate">{blocker?.title ?? `#${d.from_id.slice(0, 6)}`}</span>
                          {blocker?.status ? <span className="ml-auto shrink-0 font-mono text-micro opacity-60">{resolveStatusLabel(blocker.status)}</span> : null}
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleToggleDepType(d)} disabled={updatingDepId === d.id} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-warning-tint', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.toggleType')} title={t('dep.toggleType')}>
                          <ArrowLeftRight className="size-3" />
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleRemoveDep(d.id)} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-warning-tint', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.remove')}>
                          <X className="size-3" />
                        </Button>
                      </div>
                    );
                  })}

                  {/* Blocking (blocks && from_id=story) */}
                  {deps.filter((d) => d.dep_type === 'blocks' && d.from_id === story.id).map((d) => {
                    const blocked = storyMap[d.to_id];
                    return (
                      <div key={d.id} className="group flex w-full items-center gap-2 rounded-md border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] px-2.5 py-1.5 text-xs text-muted-foreground">
                        <Button type="button" variant="quiet" onClick={() => onNavigate?.(d.to_id)} className="h-auto min-h-0 min-w-0 flex flex-1 items-center justify-start gap-2 p-0 text-left font-normal" disabled={!onNavigate}>
                          <GitFork className="size-3 shrink-0" />
                          <span className="font-medium shrink-0">{t('dep.blockingLabel')}</span>
                          <span className="min-w-0 truncate">{blocked?.title ?? `#${d.to_id.slice(0, 6)}`}</span>
                          {blocked?.status ? <span className="ml-auto shrink-0 font-mono text-micro opacity-60">{resolveStatusLabel(blocked.status)}</span> : null}
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleToggleDepType(d)} disabled={updatingDepId === d.id} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-ds-surface-highest', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.toggleType')} title={t('dep.toggleType')}>
                          <ArrowLeftRight className="size-3" />
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleRemoveDep(d.id)} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-ds-surface-highest', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.remove')}>
                          <X className="size-3" />
                        </Button>
                      </div>
                    );
                  })}

                  {/* Depends on (depends_on && from_id=story) — B4 */}
                  {deps.filter((d) => d.dep_type === 'depends_on' && d.from_id === story.id).map((d) => {
                    const target = storyMap[d.to_id];
                    return (
                      <div key={d.id} className="group flex w-full items-center gap-2 rounded-md border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] px-2.5 py-1.5 text-xs text-muted-foreground">
                        <Button type="button" variant="quiet" onClick={() => onNavigate?.(d.to_id)} className="h-auto min-h-0 min-w-0 flex flex-1 items-center justify-start gap-2 p-0 text-left font-normal" disabled={!onNavigate}>
                          <GitFork className="size-3 shrink-0 rotate-90" />
                          <span className="font-medium shrink-0">{t('dep.dependsOnLabel')}</span>
                          <span className="min-w-0 truncate">{target?.title ?? `#${d.to_id.slice(0, 6)}`}</span>
                          {target?.status ? <span className="ml-auto shrink-0 font-mono text-micro opacity-60">{resolveStatusLabel(target.status)}</span> : null}
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleToggleDepType(d)} disabled={updatingDepId === d.id} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-ds-surface-highest', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.toggleType')} title={t('dep.toggleType')}>
                          <ArrowLeftRight className="size-3" />
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleRemoveDep(d.id)} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-ds-surface-highest', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.remove')}>
                          <X className="size-3" />
                        </Button>
                      </div>
                    );
                  })}

                  {/* Depended by (depends_on && to_id=story) — B4 */}
                  {deps.filter((d) => d.dep_type === 'depends_on' && d.to_id === story.id).map((d) => {
                    const source = storyMap[d.from_id];
                    return (
                      <div key={d.id} className="group flex w-full items-center gap-2 rounded-md border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] px-2.5 py-1.5 text-xs text-muted-foreground">
                        <Button type="button" variant="quiet" onClick={() => onNavigate?.(d.from_id)} className="h-auto min-h-0 min-w-0 flex flex-1 items-center justify-start gap-2 p-0 text-left font-normal" disabled={!onNavigate}>
                          <GitFork className="size-3 shrink-0 -rotate-90" />
                          <span className="font-medium shrink-0">{t('dep.dependedByLabel')}</span>
                          <span className="min-w-0 truncate">{source?.title ?? `#${d.from_id.slice(0, 6)}`}</span>
                          {source?.status ? <span className="ml-auto shrink-0 font-mono text-micro opacity-60">{resolveStatusLabel(source.status)}</span> : null}
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleToggleDepType(d)} disabled={updatingDepId === d.id} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-ds-surface-highest', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.toggleType')} title={t('dep.toggleType')}>
                          <ArrowLeftRight className="size-3" />
                        </Button>
                        <Button type="button" variant="quiet" onClick={() => void handleRemoveDep(d.id)} className={cn('h-auto -my-1 shrink-0 rounded p-1.5 hover:bg-ds-surface-highest', HOVER_REVEAL, HOVER_REVEAL_HIT)} aria-label={t('dep.remove')}>
                          <X className="size-3" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* + 의존성 추가 폼 */}
              {showAddDep && (
                <div className="mt-2 space-y-2 rounded-lg border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] p-2">
                  <div className="flex gap-1">
                    {(['blocks', 'depends_on'] as const).map((type) => (
                      <Button
                        key={type}
                        type="button"
                        variant="quiet"
                        aria-pressed={depType === type}
                        onClick={() => setDepType(type)}
                        className={`h-auto min-h-0 min-w-0 rounded px-2 py-0.5 text-micro font-medium ${depType === type ? 'bg-ds-action text-ds-on-action' : 'bg-ds-surface-sunk text-ds-ink-2 hover:text-ds-ink'}`}
                      >
                        {type === 'blocks' ? t('dep.typeBlocks') : t('dep.typeDepends')}
                      </Button>
                    ))}
                  </div>
                  <Input
                    type="text"
                    value={depQuery}
                    onChange={(e) => setDepQuery(e.target.value)}
                    placeholder={t('dep.searchPlaceholder')}
                    className="h-auto bg-ds-surface px-2 py-1 lg:text-xs "
                  />
                  {/* story #2328(C-11 ㉡층): 2글자 미만이면 후보(depCandidates), 2글자
                      이상이면 검색 결과(depQueryResults) — 절대 안 섞는다(갈아치움). */}
                  {(() => {
                    const { items, showingCandidates } = selectDepPickerItems(depQuery, depCandidates, depQueryResults);
                    if (items.length === 0) return null;
                    return (
                      <ul className="focus-inset max-h-32 overflow-y-auto rounded border border-ds-line bg-ds-surface">
                        {showingCandidates && (
                          // story #2328 — 유나 규격 원문의 「── ... ──」는 "구분선이 있다"를
                          // 아스키로 흉내낸 표기였지 문자로 넣으라는 뜻이 아니었다(2026-07-30
                          // 확定, PR#2668 되돌림). 스크린리더가 "대시 대시 대시"로 읽고, 폰트별
                          // 길이가 달라지고, 번역 시 좌우 정렬이 무너진다 — 선이 필요하면 CSS로
                          // 긋고 문자는 머리글 텍스트만 남긴다.
                          <li aria-hidden className="px-2 py-1 text-editorial-meta font-semibold uppercase tracking-wide text-muted-foreground">
                            {t('dep.candidatesHeader')}
                          </li>
                        )}
                        {items.map((s) => (
                          <li key={s.id}>
                            <Button
                              type="button"
                              variant="quiet"
                              onClick={() => void handleAddDep(s.id)}
                              disabled={addingDep}
                              className="h-auto min-h-0 w-full min-w-0 flex-col items-start justify-start px-2 py-1.5 text-left text-xs font-normal disabled:opacity-50"
                            >
                              <span className="block truncate">{s.title}</span>
                              {showingCandidates ? (
                                <span className="block truncate text-editorial-meta text-muted-foreground">
                                  {t('dep.candidateMentionHint')}
                                  {'matched_snippet' in s && s.matched_snippet ? ` · ${s.matched_snippet}` : ''}
                                </span>
                              ) : null}
                            </Button>
                          </li>
                        ))}
                      </ul>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* story #2267(C-9): 「무엇에서 만들었나」(출처) — 컨테이너(epic/sprint/meeting_id,
                위 필드들)와 다른 축이라 별도 섹션. EntityBacklinksSection과 나란히 두되 먼저
                — 출처가 "이 항목이 왜 여기 있는지"에 더 가까운 질문이라 위쪽에 둔다. */}
            <StoryOriginSection storyId={story.id} />

            {/* story #3560(제작 작업대 컨셉 카드, 페드루 PO 確定 2026-09-06) — 「이것을
                가리키는 것들」(아래)과 같은 API를 재사용하되 doc만 걸러 별 블록 —
                컨셉 승인이 무엇을 승인하는지 검증 시트보다 먼저 보인다.
                story #3584 — gates는 새로 안 부르고 위(P0-04 in-flight 칩)가 이미
                fetch한 chipGates를 그대로 넘긴다("새 fetch 0", PO 確定).
                gatesLoaded도 같이 내려 backlinks·gates 둘 다 도착 前엔 판정을
                보류한다(§3584 CHANGES — chipGates 초기값 []가 "로딩 중"과 "0건"을
                못 가른다). */}
            <ConceptCardSection workItemId={story.id} gates={chipGates} gatesLoaded={gatesLoaded} />

            {/* story #2299(E-CONNECT): 이것을 가리키는 것들 — doc/chat_message 참조 목록 첫 자리
                (doc [slug]/view는 후속 판). */}
            <EntityBacklinksSection entityType="story" entityId={story.id} />

            {/* story #2357 — 이 스토리가 기각한 관계 목록 + 되살리기(doc `flow-port-slot-spec`
                ㉣, "되살리기 UI용" BE가 이미 있었는데 FE 소비처가 0건이었다). 빈 목록이면
                아무것도 안 그린다(AC4). */}
            <RejectedRelationsSection storyId={story.id} />

            {/* Outcome result (read-only) + 연결 가설 chip/picker — 인라인 intent 입력은
                S8c서 연결 가설 affordance로 대체(스토리서 가설 생성 금지·AC①). 결과 카드는
                legacy outcome 백필(1519fc60) 전까지 보존. */}
            <div className="space-y-3">
              {story.outcome_status && story.outcome_status !== 'n_a' ? (
                <OutcomeResultCard
                  status={story.outcome_status}
                  hypothesis={story.success_hypothesis}
                  result={story.outcome_result as OutcomeResult | null}
                  pendingMetricLabel={story.metric_definition?.metric}
                />
              ) : null}
              {projectId ? (
                <StoryHypothesesSection
                  storyId={story.id}
                  epicId={story.epic_id}
                  projectId={projectId}
                />
              ) : null}
              {/* H1-S8 surface②: 머지 게이트 evidence(read-only·gate 있을 때만 노출) */}
              <StoryMergeGate storyId={story.id} />
              {/* E-CANVAS AC2 attachment point — BE(C1-S3) 미착지 동안 404→무표시(mock 0). */}
              <ArtifactSection storyId={story.id} memberMap={memberMap} />
              {/* story #3697(Phase2·FE) — 이 story의 blog↔social 성과 대조(#4047 work_item_id
                  필터, 배포 55). rows 0건이면 섹션 자체 무표시(ArtifactSection과 동형 관례). */}
              <StoryInsightsCompareSection storyId={story.id} />
            </div>

            {/* Tabs for Tasks, Comments, Activity */}
            <Tabs defaultValue="tasks" className="w-full">
              <TabsList className="w-full">
                {/* story #3709 후속(페드루 PO 지적, 유나 PASS 뒤 한 줄 더) — 조회 中엔
                    개수를 아예 말하지 않는다. tasksLoading인데도 「Tasks (0)」을 그리면
                    40px 아래 본문의 「불러오는 중...」과 같은 화면 두 세계가 재발한다
                    (탭 라벨=아는 척·본문=정직, 서로 다른 사실을 동시에 말하는 꼴). */}
                <TabsTrigger value="tasks" className="flex-1">{tasksLoading ? t('tasks') : t('tasksCountLabel', { count: tasksTotalCount ?? tasks.length })}</TabsTrigger>
                {/* story #3712(FE 완전성-정직, #4060/#3709 Tasks 탭과 같은 얼굴) — 조회
                    中엔 개수를 아예 말하지 않는다. loadingComments인데도 「Comments (0)」을
                    그리면 40px 아래 본문의 「불러오는 중...」과 같은 화면 두 세계가 된다
                    (본문은 이미 loadingComments를 먼저 검사한다 — 라벨만 빠져 있었다). */}
                <TabsTrigger value="comments" className="flex-1">{/* story #4302(유나 판정) — 댓글은 20건씩 받는다: 더 남았으면(다음 커서) «댓글 (20+)». */}{loadingComments ? t('comments') : t('commentsCountLabel', { count: formatAtLeast(comments.length, nextCommentsCursor !== null) })}</TabsTrigger>
                <TabsTrigger value="activity" className="flex-1">{t('activityTab')}</TabsTrigger>
              </TabsList>

              <TabsContent value="tasks" className="mt-4 space-y-2">
                {/* story #3703 CHANGES(카디르 QA blocker①, 2026-09-08) — 예전엔
                    tasks.length===0을 무조건 「태스크가 없습니다」로 단정해, 로드된 첫
                    페이지가 마침 빈 배열인데 총계(tasksTotalCount)는 0이 아닌 대표
                    시나리오(#4049/#4052 클래스)에서 이 PR이 막으려던 바로 그 오단정이
                    재발했다 — «정말 0개»와 «로드분만 0이고 더 있음»을 tasksTotalCount로
                    가른다. */}
                {tasksLoading ? (
                  // story #3709(FE 완전성-정직) — 조회 중엔 flow-node-story-panel.tsx와 같은
                  // 계열(둘 다 t('loading')="불러오는 중..." 사용 — 실제 문자열 키는
                  // flow-node의 flow.nodesLoading과 다르지만 같은 뜻을 같은 낱말로 말한다)로
                  // «아직 모름»을 그대로 드러낸다 — 이 분기가 없으면 아래 tasks.length===0
                  // 분기가 «없음»으로 오단정한다.
                  <p className="text-sm text-muted-foreground">{t('loading')}</p>
                ) : tasks.length === 0 && (tasksTotalCount == null || tasksTotalCount === 0) ? (
                  <p className="text-sm text-muted-foreground">{t('noTasks')}</p>
                ) : (
                  <>
                    {tasks.length > 0 ? (
                      <ul className="space-y-2">
                        {tasks.map((task) => (
                          <li key={task.id} className="flex items-center gap-3 rounded-md border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] px-3 py-2 text-sm">
                            <span className={`h-2.5 w-2.5 rounded-full ${taskTone(task.status)}`} />
                            <span className={task.status === 'done' ? 'text-muted-foreground line-through' : 'text-foreground'}>{task.title}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {/* story #3703(FE 완전성-정직) — 「더 보기」 버튼(nextTasksCursor)과
                        별개로, 로드분(tasks.length)이 진짜 총계(tasksTotalCount)보다 적으면
                        그 사실 자체를 한 줄로 말한다(로드분 0건 포함 — 위 분기 재구성).
                        onLoadMoreTasks가 없는 호출부(flow-node-story-panel.tsx — 더 보기
                        자체가 없음)에서도 「일부만 보인다」는 정직하게 드러나야 한다(버튼
                        유무와 무관한 축). */}
                    {tasksTotalCount != null && tasksTotalCount > tasks.length ? (
                      <p className="mt-2 text-center text-xs text-muted-foreground">
                        {t('tasksPartialCount', { loaded: tasks.length, total: tasksTotalCount })}
                      </p>
                    ) : null}
                    {nextTasksCursor ? (
                      <div className="mt-3 text-center">
                        <Button variant="secondary" onClick={onLoadMoreTasks} disabled={loadingMoreTasks || !onLoadMoreTasks}>
                          {loadingMoreTasks ? t('loading') : t('loadMore')}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </TabsContent>

              <TabsContent value="comments" className="mt-4 space-y-4">
                {/* Comment input */}
                <div className="space-y-2">
                  <Textarea
                    placeholder={t('commentInputPlaceholder')}
                    value={commentInput}
                    onChange={(e) => setCommentInput(e.target.value)}
                    className="flex field-sizing-content min-h-20 resize-none px-2.5"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        void handleSubmitComment();
                      }
                    }}
                  />
                  <div className="flex justify-end">
                    <Button variant="primary"
                      onClick={handleSubmitComment}
                      disabled={!commentInput.trim() || submittingComment}
                    >
                      {submittingComment ? t('loading') : t('commentSubmit')}
                    </Button>
                  </div>
                </div>

                {/* Comments list */}
                {loadingComments ? (
                  <p className="text-sm text-muted-foreground">{t('loading')}</p>
                ) : comments.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('noComments')}</p>
                ) : (
                  <>
                    <ul className="space-y-3">
                      {comments.map((comment) => (
                        <li key={comment.id} className="rounded-md border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] p-3">
                          <p className="whitespace-pre-wrap text-sm text-foreground">{comment.content}</p>
                          <div className="mt-2 flex items-center gap-2 text-micro font-mono text-muted-foreground">
                            <span>{commentAuthorLabels.get(comment.created_by) ?? authorLabel(comment.created_by)}</span>
                            <span>·</span>
                            <span>{formatViewerRelativeTime(comment.created_at, locale, displayTimezone)}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                    {nextCommentsCursor ? (
                      <div className="text-center">
                        <Button variant="secondary" onClick={handleLoadMoreComments} disabled={loadingMoreComments}>
                          {loadingMoreComments ? t('loading') : t('loadMore')}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </TabsContent>

              <TabsContent value="activity" className="mt-4 space-y-2">
                {loadingActivities ? (
                  <p className="text-sm text-muted-foreground">{t('loading')}</p>
                ) : activities.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('noActivity')}</p>
                ) : (
                  <>
                    <ul className="space-y-2">
                      {activities.map((activity) => {
                        const actorName = activityActorLabels.get(activity.created_by) ?? authorLabel(activity.created_by);
                        const isLong = (activity.old_value?.length ?? 0) > 40 || (activity.new_value?.length ?? 0) > 40;
                        const expanded = expandedActivityId === activity.id;
                        return (
                          <li key={activity.id} className="rounded-md border border-ds-line bg-ds-surface-high [--muted-foreground:var(--ds-ink-3)] p-3">
                            <div className="text-sm">{formatActivityMessage(activity, expanded)}</div>
                            <div className="mt-1 flex items-center gap-2 text-micro font-mono text-muted-foreground">
                              <span>{actorName}</span>
                              <span>·</span>
                              <span>{formatViewerRelativeTime(activity.created_at, locale, displayTimezone)}</span>
                              {isLong ? (
                                <Button
                                  type="button"
                                  variant="quiet"
                                  onClick={() => setExpandedActivityId(expanded ? null : activity.id)}
                                  className="h-auto min-h-0 min-w-0 ml-auto rounded px-1.5 py-0.5 font-normal text-muted-foreground hover:text-foreground"
                                >
                                  {expanded ? t('collapseSection') : t('expandSection')}
                                </Button>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    {nextActivitiesCursor ? (
                      <div className="text-center">
                        <Button variant="secondary" onClick={handleLoadMoreActivities} disabled={loadingMoreActivities}>
                          {loadingMoreActivities ? t('loading') : t('loadMore')}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </TabsContent>
            </Tabs>
              </div>
          </div>
        </div>
      </div>
    </div>

      {/* Delete confirm dialog */}
      <ConfirmDialog
        open={showDeleteConfirm}
        onOpenChange={(open) => { if (!deleting) setShowDeleteConfirm(open); }}
        title={t('deleteStoryDialogTitle')}
        description={t('storyDeleteIrreversible')}
        confirmLabel={deleting ? tc('deleting') : t('permanentDelete')}
        cancelLabel={tc('cancel')}
        tone="danger"
        loading={deleting}
        onConfirm={() => void handleDelete()}
      />

    </>
  );
}
