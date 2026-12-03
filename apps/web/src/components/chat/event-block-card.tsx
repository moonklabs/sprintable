'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Icon } from '@/components/ds/icon';
import { BlockCard, FieldsFace, TextFace } from '@/components/chat/blocks/block-card';
import type { ChatBlockV2, MockActionsBlock } from '@/components/chat/blocks/block-types';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { renderBlockTemplate, type BlockTemplate, type BlockTemplateBlock, type EventDefinitionSummary } from '@/lib/block-template';
import { extractBackendErrorMessage } from '@/lib/api-error-message';
import { EntityChip, getEntityHref } from '@/components/chat/embed-card';
import { parseEntityRef, unescapeReferenceLabel } from '@/components/chat/entity-ref';
import { useOrgDomainLabels } from '@/hooks/use-org-domain-labels';
import { useFlatHref } from '@/hooks/use-flat-href';
import { withProjectParam } from '@/lib/with-project-param';
import { GATE_STATUS_LABEL_KEYS, gateStatusLabel } from '@/lib/gate-status-label';
import { gateTypeLabel } from '@/lib/gate-type-label';
import { recipeStageLabel } from '@/lib/recipe-stage-label';
import { entityTypeLabel, hasEntityTypeLabel } from '@/components/chat/chat-input-entity-tokens';
import { formatLocaleDateTime } from '@/lib/i18n';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { isLocalizedPlatformPreset, localizeLegacyUnnamedHeader, localizePresetBlockTemplate, localizeSeedStageTextBlocks, presetName } from '@/lib/platform-preset-copy';

// story #3893 CHANGES①(PO PR#4298 리뷰 2026-09-15) — outcome-intent-fields.tsx의
// INTERNAL_METRICS와 동일 닫힌 집합(outcomeLoop.metric_{slug} 낱말이 실존하는 metric
// 이름만) — 이 목록 밖은 GA4 소스의 임의 문자열이라 번역 대상이 아니다(단위 생략).
const METRIC_UNIT_KEYS = ['velocity', 'backlog_remaining', 'progress', 'completion_pct'] as const;

// story #3893 CHANGES(PO PR#4298 2차 리뷰 2026-09-15) — preset.goal.measured의
// 「출처」 필드가 `{{payload.source}}`(raw slug "internal_ops"/"ga4")를 그대로 노출했다
// (metric_unit과 같은 클래스 결함 — 「raw slug 0」은 코드 낱말이 사용자에게 보이는지가
// 기준이지, 렌더 성공 여부가 아니다). outcome_scorer.py 그라운딩상 이 preset의 실
// source 값은 "internal_ops"/"ga4" 둘뿐(닫힌 집합) — hypotheses 네임스페이스의 기존
// sourceInternal/sourceGa4 낱말(hypothesis-form.tsx 등 4곳이 이미 씀, 신규 어간 0)을
// 그대로 재사용한다. 미등재 값은 라벨을 안 채워 optional 필드 생략(metric_unit과 동일
// 원칙 — 지어내지 않는다).
const SOURCE_LABEL_KEYS: Record<string, 'sourceInternal' | 'sourceGa4'> = {
  internal_ops: 'sourceInternal',
  ga4: 'sourceGa4',
};

// story #3881(customer-zero) — story status_changed preset의 {{label.from_status}}/
// {{label.to_status}} 해소용. story-detail-panel.tsx:846의 statusKeyMap과 동형(그 파일은
// export 안 해 재사용 불가 — 이 저장소 기존 관례가 이미 소비처마다 로컬 복제, kanban-
// list-view.tsx/story-card.tsx 등도 각자 갖고 있다. 새 공유 모듈 신설은 이 스토리 범위 밖).
/** story 4925 — a value no label knows, as a person reads it («waiting-on-legal» → «waiting on legal», «visual_artifact» → «visual artifact»): the one rule for an unmapped slug on a human line (the same underscore → space the bubble's field list uses) */
export function readableSlug(slug: string): string {
  return slug.replace(/[_-]+/g, ' ').trim();
}
const entityTypeWords = (type: string, t: (key: string) => string): string =>
  hasEntityTypeLabel(type) ? entityTypeLabel(type, t) : readableSlug(type);
const gateVerdictWords = (verdict: string, tCage: (key: string) => string): string =>
  GATE_STATUS_LABEL_KEYS[verdict] ? gateStatusLabel(verdict, tCage) : readableSlug(verdict);

const STORY_STATUS_KEY_MAP: Record<string, string> = {
  backlog: 'backlog',
  'ready-for-dev': 'readyForDev',
  'in-progress': 'inProgress',
  'in-review': 'inReview',
  done: 'done',
};

interface EventBlockCardProps {
  /** story #2637 AC2/PO 리뷰(head 80319636c ①) — 파싱은 chat-bubble.tsx가 미리 끝낸다. 이
   * 컴포넌트는 "파싱된 템플릿이 있을 때만" 렌더되고, 파싱 실패/부재는 chat-bubble.tsx가 이
   * 컴포넌트를 아예 안 부르고 기존 ChatMarkdown(제네릭 content) 경로로 보낸다 — 폴백
   * 렌더 경로까지 일반 메시지와 완전히 동일해야 AC2 비회귀가 성립한다(자체 폴백 div를
   * 갖지 않는 이유). */
  template: BlockTemplate;
  payload: Record<string, unknown>;
  /** story #3332 — 서버가 발행 시점에 계산한 참조 토큰({{ref.X}} 해소용). 생략(구버전 캐시
   * 등)은 undefined→{} 폴백(block-template.ts renderBlockTemplate 기본값)과 동형.
   *
   * story #3884(AC1) — `work_item` 값이 세 모양으로 넓어졌다(events.py
   * `_render_event_notification_work_item_ref`): 찾음(`{found:true, token}`)·리졸버는
   * 있는데 못 찾음(`{found:false, type}` — 삭제·조직 밖, 텍스트는 이 컴포넌트가 렌더
   * 시점에 짓는다)·리졸버 자체가 없음(키 자체 부재, agent_decision·support_escalation
   * — 구조적 부재). 예전 계약(순 문자열)도 방어적으로 남겨둔다(구버전 캐시/직접 호출부
   * 호환) — 현재 실 프리셋은 더 이상 `{{ref.X}}`를 직접 참조하지 않는다(전부
   * `labels.work_item_target` 경유, 아래).
   *
   * story #3893 — `assignee`/`assigned_by` 값은 `work_item`과 다른 두 모양(member는
   * 항상 단일 리졸버라 "리졸버 자체가 없음" 갈래가 없다, events.py
   * `_render_event_notification_member_ref`): 찾음(`{found:true, name}`)·못 찾음
   * (`{found:false}` — 텍스트는 이 컴포넌트가 렌더 시점에 짓는다). */
  refs?: Record<
    string,
    | string
    | null
    | { found: boolean; token?: string; type?: string; name?: string }
  >;
  /** story #4209 — 이 이벤트의 정의(key·org_id·name). 플랫폼 마케팅·워크플로우 프리셋이면 카드 머리말·본문·필드
   * 라벨을 로케일 문안으로 바꾼다(localizePresetBlockTemplate). 없거나 조직 정의면 템플릿 원문 그대로. */
  definition?: EventDefinitionSummary | null;
}

// story #2637 — 유나 design 스티어 2차(08-14, 재작업 방식까지 PR 前 확定).
// ⟨missing: payload.x⟩는 콘텐츠와 구분되는 「에러 상태」로 보인다 — solid text-warning-strong
// (#2594 패턴, 알파 금지) + 이탤릭. 빨강(destructive) 금지 — 치환 실패는 저자(템플릿) 실수지
// 사용자 위험이 아니다. 마커를 **먼저** 이 정규식으로 갈라내고, 인라인 마크다운(굵게/코드)은
// 마커가 아닌 조각에만 적용한다 — 순서를 바꾸면 마커 안 `payload.x`의 `_`가 이탤릭으로
// 오파싱될 위험이 있다(마커는 항상 리터럴 텍스트로 유지). renderBlockTemplate은 완성된
// 문자열을 주므로 여기서 정규식으로 다시 갈라 부분 스타일만 입힌다(block-template.ts 파서
// 자체는 순수 문자열 계약 그대로 유지 — 세그먼트 구조로 바꾸지 않는다).
// story #3332 — {{ref.X}}도 같은 "미해소=명시 마커" 원칙이라 시각적으로 동일하게 구분돼야
// 한다(payload.와 ref. 두 네임스페이스를 하나의 alternation으로).
// story #3881 — {{label.X}}(block-template.ts 3번째 네임스페이스) 신설 시 이 alternation에
// 추가를 누락하면 ⟨missing: label.x⟩가 마커 스타일(경고색+이탤릭) 없이 평문으로 새는
// 자리가 생긴다 — 실측으로 발견해 처방(뮤테이션 셀프체크: 추가 前엔 라벨 미싱 케이스가
// 스타일 없이 렌더돼 회귀).
// story #3884 — {{t.X}}(4번째 네임스페이스) 신설 시 같은 누락 위험 — alternation에 추가.
const MISSING_MARKER_RE = /(⟨missing: (?:payload|ref|label|t)\.[a-zA-Z0-9_]+⟩)/g;
// AC0-b 스펙 의도(굵게 `**…**`·코드 `` `…` ``)만 지원하는 최소 인라인 마크다운 — 그 밖의
// 마크다운 문법(링크·이탤릭 등)은 AC0-b 예시에 없어 v1 범위 밖으로 다루지 않는다.
const INLINE_MD_RE = /(\*\*[^*]+\*\*|`[^`]+`)/g;

// story #3332 — {{ref.X}}가 치환하는 값은 BE `build_reference_token`과 정확히 같은 모양
// (`[제목](entity:type:id)`, escape 규칙까지 동일 — reference_token.py/mention_parser.py의
// FE 미러). 이 카드의 인라인 렌더러는 원래 **bold**/`code`만 알아서, 이 토큰을 그대로 두면
// 「대상: [제목](entity:doc:UUID)」처럼 UUID가 그대로 텍스트에 노출된다(story #2637 Q2
// "UUID 노출 금지" 위반, 실측 — chat-bubble.test.tsx 회귀로 발견).
//
// PO 리뷰(PR#3714) — 채팅·결재 dialog(#3710)·문서·스토리 패널이 전부 같은 토큰 클래스를
// `EntityChip`(embed-card.tsx SSOT)으로 그린다. 여기만 자체 `<a>`/`<span>`을 새로 짓지
// 않는다(두 벌 금지) — 토큰 span 자체를 찾는 정규식만 이 파일 몫으로 남기고(ReactMarkdown
// 없이 직접 정규식으로 훑는 소비부라 span 탐지 자체는 대체할 게 없다 — chat-bubble.tsx 등은
// ReactMarkdown이 이미 `[title](href)`를 `<a>`로 갈라 주지만 이 렌더러는 그 파서가 없다),
// href 파싱은 `parseEntityRef`(entity-ref.ts SSOT, 비-UUID는 null → 폴백)·제목 unescape는
// `unescapeReferenceLabel`(같은 SSOT 파일 — ReactMarkdown이 없는 소비부 전용)·렌더는
// `EntityChip` 그대로 재사용한다. `references` 사이드밴드가 없는 소비부라(서버가 발행
// 시점에 계산한 합성 토큰 — 유령 판정 대상 아님) `resolveEmbedDecision` 없이 embed-card.tsx
// `MdBody`의 references-less 패턴과 동형으로 ghost/referenceMeta 생략 기본값을 그대로 쓴다.
const ENTITY_TOKEN_SPAN_RE = /\[((?:[^\]\\]|\\.)*)\]\(([^)]*)\)/g;

function renderTextWithEntityTokens(text: string, withProject: (href: string) => string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let lastEnd = 0;
  let i = 0;
  for (const m of text.matchAll(ENTITY_TOKEN_SPAN_RE)) {
    const [full, rawTitle, href] = m;
    const ref = parseEntityRef(href);
    if (!ref) continue;
    const start = m.index ?? 0;
    if (start > lastEnd) parts.push(<span key={i++}>{renderInlineMarkdown(text.slice(lastEnd, start))}</span>);
    parts.push(
      <EntityChip
        key={i++}
        entityType={ref.entityType}
        entityId={ref.entityId}
        label={unescapeReferenceLabel(rawTitle)}
        href={getEntityHref(ref.entityType, ref.entityId, withProject)}
      />,
    );
    lastEnd = start + full.length;
  }
  if (lastEnd === 0) return renderInlineMarkdown(text);
  if (lastEnd < text.length) parts.push(<span key={i++}>{renderInlineMarkdown(text.slice(lastEnd))}</span>);
  return parts;
}

// PO 리뷰(head 57316d4e7, node 재현 첨부) — 예전엔 여기 "전체가 단일 토큰"일 때 렌더를
// 건너뛰는 fast-path가 있었는데, 그 판별에 모듈 전역 /g 정규식의 .test()를 썼다. /g는
// lastIndex를 정규식 "객체"에 남기므로, 같은 렌더 패스 안에서 같은 정규식으로 연속 호출되면
// (예: fields의 두 값이 둘 다 백틱 하나짜리 완전일치) 두 번째 호출이 앞 호출이 남긴
// lastIndex부터 찾다 못 찾고 fast-path를 잘못 타 리터럴로 샜다. 고침: fast-path를 아예
// 없앤다 — split 결과의 각 조각을 그대로 매핑하면(무매치든 매치든) startsWith/endsWith
// 내용 검사만으로 충분히 정확하고, 공유 정규식 객체의 상태에 기대지 않는다.
function renderInlineMarkdown(text: string): React.ReactNode {
  const parts = text.split(INLINE_MD_RE).filter((p) => p !== '');
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i} className="font-bold text-foreground">{part.slice(2, -2)}</strong>; // (bold = 700: the card's words are the ds body at Medium 500, so a semibold 600 run was no longer SEEN as bold — PO 11-30)
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-editorial-ui text-foreground">{part.slice(1, -1)}</code>;
    }
    return <span key={i}>{part}</span>;
  });
}

// 마커 조각 판별도 같은 이유로 .test() 재검사 대신 split 결과의 인덱스 홀짝으로 가른다 —
// 캡처 그룹 1개짜리 정규식의 split은 [평문, 매치, 평문, 매치, ...] 순서를 보장하므로
// (홀수 인덱스=캡처된 매치) 공유 정규식 객체의 lastIndex 상태와 완전히 무관하다.
// story 5074 — the event card builder's preview draws its words with this SAME renderer (bold · `code` · entity chips · the «missing» marker) so the preview and the chat card cannot differ
export function renderTextWithMissingMarkers(text: string, withProject: (href: string) => string): React.ReactNode {
  const parts = text.split(MISSING_MARKER_RE);
  if (parts.length === 1) return renderTextWithEntityTokens(text, withProject);
  return parts.map((part, i) =>
    i % 2 === 1
      ? <em key={i} className="italic text-warning-strong">{part}</em>
      : <span key={i}>{renderTextWithEntityTokens(part, withProject)}</span>,
  );
}

/**
 * story #2637 — event_definitions.block_template v1 렌더러. 호출부(chat-bubble.tsx)가 이미
 * parseBlockTemplate로 파싱을 끝낸 template만 받는다 — 파싱 실패/정의 없음일 땐 이 컴포넌트가
 * 아예 안 불린다(AC2 비회귀는 호출부의 분기 책임).
 *
 * ⚠️ action_auth(human_only/role) 집행 — **보안 경계는 BE(publish_registry_event, definition-
 * level 검사 — story #2637 §범위3/#3037, PO 08-14 확定)에 있다.** 이 컴포넌트의 «권한 없어
 * 보이면 숨김/문구» 표시는 UX 안내일 뿐이다 — REST를 직접 때리면 이 UI를 거치지 않고도
 * 도달할 수 있어(2091과 동형 클래스), 여기서 버튼을 숨겼다고 그게 실 차단이라고 오인하면
 * 안 된다. 실 거부는 BE가 403 `{code:"action_auth_denied", message}`로 내려준다(아래
 * EventPublishActionButton의 catch가 그 message를 그대로 보여준다 — FE가 재구성 안 함).
 *
 * role 축 의미(#3037 리뷰 기록, 2026-08-14): `action_auth.role`은 **조직 role**(member/
 * admin/owner — team_members.role, `/api/me`가 내려주는 그 값)이다. 직무 템플릿 slug(예:
 * "backend-engineer")가 아니다 — 이름이 비슷해 헷갈리기 쉬운 축이라 명시한다.
 */
export function EventBlockCard({ template, payload, refs, definition }: EventBlockCardProps) {
  const t = useTranslations('chats');
  const tBoard = useTranslations('board');
  const tCage = useTranslations('cage');
  const tDashboard = useTranslations('dashboard');
  const tOrg = useTranslations('organization');
  const tEventCard = useTranslations('eventCard');
  const tOutcomeLoop = useTranslations('outcomeLoop');
  const tHypotheses = useTranslations('hypotheses');
  const tPreset = useTranslations('recipePreset');
  const locale = useLocale();
  const viewerTz = useViewerTimeZone(); // story #4443 PR2
  const { currentMemberType, role, orgId, currentTeamMemberId } = useDashboardContext();
  const flatHref = useFlatHref();
  // story #3287(도메인탈고정) — org 커스텀 status 라벨 오버라이드. statusLabel()이 undefined면
  // (오버라이드 미설정) 아래에서 canonical i18n(STORY_STATUS_KEY_MAP→tBoard)으로 폴백한다 —
  // kanban-board.tsx 등 기존 소비처와 동일 3단 폴백(org 커스텀 → canonical i18n → 원시 slug).
  const domainLabels = useOrgDomainLabels(orgId, locale);

  // story #3881(customer-zero, PO 確定 2026-09-14) — preset.work.status_changed/
  // preset.gate.verdict가 원시 slug(from_status/to_status/verdict/work_item_type/
  // gate_type)를 payload로 실어 보내면 그 값은 발행 시점에 고정돼(en 사용자·org 커스텀
  // 라벨과 안 맞음) 렌더 시점에 해석해야 한다 — block-template.ts는 순수 함수라 t()를
  // 못 쓰므로, 이 호출부가 미리 계산해 `{{label.X}}` 네임스페이스로 넘긴다(ref와 동형
  // 패턴). payload에 해당 키가 없으면(다른 preset이라 무관) labels에도 안 실어 — 그
  // 템플릿에 `{{label.X}}` 자체가 없으니 무해.
  const labels: Record<string, string> = {};
  for (const key of ['from_status', 'to_status'] as const) {
    const slug = payload[key];
    if (typeof slug !== 'string') continue;
    const statusKey = STORY_STATUS_KEY_MAP[slug];
    labels[key] = domainLabels.statusLabel(slug) ?? (statusKey ? tBoard(statusKey) : readableSlug(slug));
  }
  const verdict = payload['verdict'];
  if (typeof verdict === 'string') {
    labels['verdict'] = gateVerdictWords(verdict, tCage);
  }
  // 페드루 CHANGES(2026-09-14 15:26Z) — 캡처 리뷰로 실측 적출: work_item_type("story")·
  // gate_type("external_publish" 등)도 같은 클래스의 원시 slug였다(AC2 "slug 0"과 동일
  // 원칙). 기존 SSOT 재사용(새 매핑 0) — entityTypeLabel()(chat-input-entity-tokens.ts,
  // §②-1 낱말 표와 정합)·gateTypeLabel()(lib/gate-type-label.ts, dashboard 네임스페이스).
  const workItemType = payload['work_item_type'];
  if (typeof workItemType === 'string') {
    labels['work_item_type'] = entityTypeWords(workItemType, t);
  }
  const gateType = payload['gate_type'];
  if (typeof gateType === 'string') {
    labels['gate_type'] = gateTypeLabel(tDashboard, gateType);
  }
  // story #4086 — 레시피 사이클형 정의(preset.marketing.video_production 등)의 단계
  // 알림이 raw stage slug("draft" 등)를 그대로 노출했다. recipe-stage-label.ts(story
  // #4049/#4082, 스토리 패널·결재함·게이트 상세 3표면이 이미 쓰는 그 SSOT — 두 번째
  // 사전 0)로 해소 — 미등재 slug는 원시값 그대로(지어내지 않음, 기존 recipeStageLabel
  // pass-through 계약 그대로).
  const stage = payload['stage'];
  if (typeof stage === 'string') {
    labels['stage'] = recipeStageLabel(stage, tOrg);
  }

  // story #3884 AC1 — refs.work_item(events.py의 세 모양)을 labels.work_item_target으로
  // 미리 해석한다. 찾음=토큰 문자열 그대로(EntityChip 렌더는 renderTextWithEntityTokens가
  // 최종 문자열만 보고 판별하므로 namespace 무관 — 새 렌더 기전 0) / 리졸버는 있는데 못
  // 찾음=은은한 targetMissing 문구(fail-loud ⟨missing:…⟩ 마커와 다른 층 — PO 확定,
  // «리졸버가 돌았고 엔티티가 삭제됨»은 알려진 상태라 조용히) / 리졸버 자체가 없음(refs.
  // work_item 키 자체 부재)=labels 키를 안 채워 block-template.ts의 기존 optional elision
  // 이 그 field entry를 줄 생략시킨다(새 메커니즘 0).
  const workItemRef = refs?.['work_item'];
  if (typeof workItemRef === 'string') {
    // 구계약(순 문자열) 방어적 호환 — 현재 실 publisher는 이 모양을 안 낸다.
    labels['work_item_target'] = workItemRef;
  } else if (workItemRef && typeof workItemRef === 'object') {
    if (workItemRef.found && typeof workItemRef.token === 'string') {
      labels['work_item_target'] = workItemRef.token;
    } else if (!workItemRef.found && typeof workItemRef.type === 'string') {
      // 유나 §⑤ 표(doc a699be00, 3884 절) — en targetMissing만 소문자로(entityTypeLabel en
      // 값은 "Story"류 대문자라, 이 문장 중간 자리에선 소문자가 맞다 — "(deleted Story)"
      // 아니라 "(deleted story)"). ko는 대소문자 구분이 없어 toLowerCase()가 no-op이라
      // 로케일 분기 없이 안전하게 항상 적용한다.
      labels['work_item_target'] = tEventCard('targetMissing', {
        type: entityTypeWords(workItemRef.type, t).toLowerCase(),
      });
    }
  }

  // story #3893(PO 確定 2026-09-14) — refs.assignee/refs.assigned_by(events.py
  // `_render_event_notification_member_ref`의 두 모양)를 labels.assignee_name/
  // assigned_by_name으로 미리 해석한다. work_item_target과 동형 원칙이되 member는
  // "리졸버 자체가 없음" 갈래가 없다(항상 단일 리졸버) — 찾음=이름 그대로 / 못 찾음=
  // 은은한 assigneeMissing 문구(fail-loud ⟨missing:…⟩ 마커와 다른 층, targetMissing과
  // 동일 원칙) / refs 키 자체 부재(해당 preset이 아님)=labels 키 미설정→optional
  // elision.
  for (const [refsKey, labelKey] of [
    ['assignee', 'assignee_name'],
    ['assigned_by', 'assigned_by_name'],
  ] as const) {
    const memberRef = refs?.[refsKey];
    if (memberRef && typeof memberRef === 'object') {
      if (memberRef.found && typeof memberRef.name === 'string') {
        labels[labelKey] = memberRef.name;
      } else if (!memberRef.found) {
        labels[labelKey] = tEventCard('assigneeMissing');
      }
    }
  }
  // story 4921 — the direction instruction's target (`refs.target`, the same two shapes): a name; a member who is gone now = «알 수 없는 구성원» (never the uuid); NO ref at all
  // (a message published before this story) = no label → the card's optional «지시 대상자» line is left out — the member is simply not named there, and the card does not claim «unknown».
  const targetRef = refs?.['target'];
  if (targetRef && typeof targetRef === 'object') {
    if (targetRef.found && typeof targetRef.name === 'string') labels['target_name'] = targetRef.name;
    else if (!targetRef.found) labels['target_name'] = tEventCard('memberMissing');
  }

  // story #3893 CHANGES②(PO PR#4298 리뷰 2026-09-15) — refs.goal(preset.goal.measured의
  // goal_id, 실은 epic.id — events.py `_render_event_notification_work_item_ref`의
  // "epic" 갈래 재사용, work_item_target과 완전 동형 3모양 계약)을 labels.goal_target으로.
  const goalRef = refs?.['goal'];
  if (goalRef && typeof goalRef === 'object') {
    if (goalRef.found && typeof goalRef.token === 'string') {
      labels['goal_target'] = goalRef.token;
    } else if (!goalRef.found && typeof goalRef.type === 'string') {
      labels['goal_target'] = tEventCard('targetMissing', {
        type: entityTypeWords(goalRef.type, t).toLowerCase(),
      });
    }
  }

  // story #3893 CHANGES①(PO PR#4298 리뷰 2026-09-15) — metric_unit은 「%」 같은 단위
  // 기호가 아니라 metric **이름**이다(completion_pct·GA4 임의 문자열 — outcome_scorer.py
  // 그라운딩). outcomeLoop 네임스페이스의 기존 `metric_{slug}` 낱말(outcome-intent-
  // fields.tsx가 이미 씀, 신규 어간 0)을 재사용해 등재 4종만 번역하고, 미등재(GA4 임의
  // 값 등)는 라벨을 아예 안 채워 optional 필드 자체를 생략한다(raw slug 노출 방지 —
  // 지어내지 않는다 원칙, targetMissing류 은은한 폴백조차 없음: "번역 불가능한 임의
  // 문자열"은 «삭제됨» 같은 알려진 상태가 아니라 그냥 노출하지 않는 게 맞다).
  const metricUnit = payload['metric_unit'];
  if (typeof metricUnit === 'string' && (METRIC_UNIT_KEYS as readonly string[]).includes(metricUnit)) {
    labels['metric_unit_label'] = tOutcomeLoop(`metric_${metricUnit}` as 'metric_velocity');
  }

  // story #3893 CHANGES③ — measured_at(ISO 8601)을 lib/i18n.ts::formatLocaleDateTime
  // (기존 Intl 포매터, 신규 로직 0)로 렌더 시점 로케일 포맷. 파싱 실패(빈 문자열 반환,
  // formatLocaleDate의 기존 계약)는 labels 키를 안 채워 optional 생략.
  const measuredAtRaw = payload['measured_at'];
  // story #4443 PR2 — in the viewer's zone; not known yet → the optional label is left out (never a UTC time)
  if (typeof measuredAtRaw === 'string' && viewerTz) {
    const formatted = formatLocaleDateTime(measuredAtRaw, locale, viewerTz);
    if (formatted) labels['measured_at'] = formatted;
  }

  // story #3893 CHANGES(PO PR#4298 2차 리뷰 2026-09-15) — source(raw slug "internal_ops"/
  // "ga4")를 hypotheses.sourceInternal/sourceGa4 기존 낱말로. 미등재는 optional 생략
  // (metric_unit과 동일 원칙).
  const source = payload['source'];
  if (typeof source === 'string' && source in SOURCE_LABEL_KEYS) {
    labels['source_label'] = tHypotheses(SOURCE_LABEL_KEYS[source]!);
  }

  // story #3884 AC2 — preset.gate.verdict 본문 접속어. PO 구조 결정: 리터럴 「게이트」를
  // 없애고(미등재 gate_type이 ccGateGeneric 「게이트」 폴백일 때 헤더 "게이트 판정"과
  // 겹쳐 "게이트 게이트 — …"로 이중 인쇄되는 잠재 결함 해소) gateType/verdict 두 라벨만
  // 남긴다. next-intl ICU 단일 중괄호 보간(tEventCard 호출 자체)과 이 파일의 이중 중괄호
  // {{label.X}} mustache는 서로 다른 계층 — 여기서 완성 문자열로 미리 조립해 labels에
  // 싣는다(block-template.ts는 여전히 순수 함수).
  if (typeof labels['gate_type'] === 'string' && typeof labels['verdict'] === 'string') {
    labels['gate_connective_line'] = tEventCard('gateConnective', {
      gateType: labels['gate_type'],
      verdict: labels['verdict'],
    });
  }

  // story #3884 AC2 — 헤더·필드 라벨(예: {{t.targetLabel}})은 payload와 무관한 고정 UI
  // 카피라 `label`과 다른 네임스페이스(`t`)로 렌더 시점에 해석한다(eventCard 낱말 표,
  // 유나 확定 2026-09-14 16:02Z·doc a699be00). 현재 프리셋이 실제로 참조하는 키만
  // 나열(신규 키 추가 시 여기도 같이 넓혀야 렌더에 반영된다).
  const translations: Record<string, string> = {
    statusChangedHeader: tEventCard('statusChangedHeader'),
    gateVerdictHeader: tEventCard('gateVerdictHeader'),
    targetLabel: tEventCard('targetLabel'),
    noteLabel: tEventCard('noteLabel'),
    reasonLabel: tEventCard('reasonLabel'),
    // story #3893
    workAssignedHeader: tEventCard('workAssignedHeader'),
    goalMeasuredHeader: tEventCard('goalMeasuredHeader'),
    assigneeLabel: tEventCard('assigneeLabel'),
    assignedByLabel: tEventCard('assignedByLabel'),
    goalLabel: tEventCard('goalLabel'),
    unitLabel: tEventCard('unitLabel'),
    sourceLabel: tEventCard('sourceLabel'),
    metricValueLabel: tEventCard('metricValueLabel'),
    measuredAtLabel: tEventCard('measuredAtLabel'),
    // story #4258 — preset.recipe.publish_failed(레시피 비동기 발행 멈춤) 카드 머리.
    recipePublishFailedHeader: tEventCard('recipePublishFailedHeader'),
    // story 4921 — preset.steer.instruct: its header and the «지시 대상자» label were Korean text baked into the row (an English reader saw them in Korean)
    steerHeader: tEventCard('steerHeader'),
    steerTargetLabel: tEventCard('steerTargetLabel'),
  };

  // story #3884 — 현재 실 프리셋(status_changed·gate.verdict)은 더 이상 `{{ref.X}}`를
  // 템플릿에서 직접 참조하지 않는다(work_item이 유일 종류였고 label 경유로 옮겨갔다, 위
  // workItemRef 처리). 하지만 `{{ref.X}}` 자체(story #3332 일반 메커니즘)는 여전히
  // 살아 있어야 한다 — 구버전 캐시·org 커스텀 오버라이드가 아직 예전 계약(`{{ref.
  // work_item}}` 직접 참조, 순 문자열 값)을 쓸 수 있다. 그래서 refs를 그대로 버리지
  // 않고, 순 문자열(구계약)만 골라 renderBlockTemplate의 refs 인자로 넘긴다 — 새 dict
  // 모양(found/type)은 'ref' 네임스페이스가 기대하는 값이 아니므로(labels.
  // work_item_target으로 이미 소비했다) 여기선 제외한다.
  const refsForTemplate: Record<string, string | null> = {};
  if (refs) {
    for (const [key, value] of Object.entries(refs)) {
      if (typeof value === 'string' || value === null) refsForTemplate[key] = value;
    }
  }
  // story #4209(유나 확정) — 플랫폼 마케팅·워크플로우 프리셋은 시드 block_template(한 언어·옛 이름·합니다체·워크플로우는
  // stage slug 원문)을 로케일 문안으로: 머리말 «{이름} 워크플로우» · 본문 «**{단계 라벨}** 단계로 넘어갔어요» · «대상» 필드
  // 라벨. 조직 정의·정의 모름은 원문 그대로(isLocalizedPlatformPreset).
  const stageMovedBody = typeof labels['stage'] === 'string' ? tPreset('stageMovedBody', { stage: labels['stage'] }) : null;
  // story #4257(PO 11:27Z) — 조직 정의 · 정의 모름은 원문 그대로이되, 플랫폼이 넣어 준 기본 단계 문장(씨앗과 같은 text 블록)만 로케일로.
  const localizedTemplate = isLocalizedPlatformPreset(definition)
    ? localizePresetBlockTemplate(template, definition, {
      header: tPreset('headerTemplate', { name: presetName(definition, tPreset) }),
      body: stageMovedBody,
      targetLabel: tEventCard('targetLabel'),
    })
    : localizeLegacyUnnamedHeader(
      localizeSeedStageTextBlocks(template, stageMovedBody),
      // story #4257(PO 12:59Z) — 옛 자리 표시 머리말은 정의 이름(필수값) · 이름을 모르면(정의 모름 · 구 캐시) 로케일 자리 표시.
      definition?.name?.trim() || tOrg('definerUnnamedPreview'),
    );
  const blocks = renderBlockTemplate(localizedTemplate, payload, refsForTemplate, labels, translations);

  // story #4249(유나 design ⑥) — 레시피 stage 카드는 그 stage 담당(발행 시점 바인딩 · refs.stage_assignee)이 보는 사람일 때만
  // 그 스토리로 가는 링크 하나. 카드가 아직 현재 단계인지는 여기서 모르므로 행동을 약속하지 않는 «스토리 보기»다(«스토리에서
  // 완료하기»는 현재 단계를 알 수 있을 때만 — 지난 카드에 «완료하기»가 남으면 거짓).
  const stageAssignee = refs?.['stage_assignee'];
  const storyId = payload['work_item_type'] === 'story' && typeof payload['work_item_id'] === 'string' ? payload['work_item_id'] : null;
  // PO 4623 리뷰 — 채팅은 조직 전체가 보는 자리라 «항목 자기 프로젝트»(이벤트가 가진 프로젝트 · refs → payload)를 싣고, 모를
  // 때만 보는 사람의 현재 프로젝트로 폴백한다.
  const eventProjectId = typeof refs?.['project_id'] === 'string'
    ? refs['project_id'] as string
    : typeof payload['project_id'] === 'string' ? payload['project_id'] : null;
  // 유나 10:32Z — 프로젝트를 고르는 함수 자체를 `getEntityHref`에 넘긴다. story 주소가 이미 `?p=`를 싣고 오는 모양(4612)이면
  // `withProjectParam`은 «이미 실은 p는 그대로»라 뒤에서 얹는 방식은 이벤트 프로젝트를 버린다. 결과에 한 번 더 거는 것은 story가
  // 프로젝트 함수를 안 쓰는 모양(4612 전)을 위한 것이다 — 이미 p가 있으면 그대로라 두 번 걸어도 값이 같다.
  const pickProject = (href: string) => (eventProjectId ? withProjectParam(href, eventProjectId) : flatHref(href));
  const storyPath = storyId && typeof stageAssignee === 'string' && currentTeamMemberId && stageAssignee === currentTeamMemberId
    ? getEntityHref('story', storyId, pickProject)
    : null;
  const storyHref = storyPath ? pickProject(storyPath) : null;

  // story 5067 (K1b): the card is the chat blocks' own card (`BlockCard` · the design system's Card) — the template's header · text · fields become the same blocks a message carries; the «publish» buttons are
  // the one thing the chat's blocks do not know (a press PUBLISHES a new event, it does not answer this card), so they are handed in through `renderBlock`.
  const publishActions = new Map<ChatBlockV2, Extract<BlockTemplateBlock, { type: 'actions' }>>();
  const cardBlocks: ChatBlockV2[] = [];
  // (the card has ONE head — the FIRST header block of the template, wherever it stands (the chat blocks' card promotes it the same way); a later header keeps its place as a bold line)
  const headAt = blocks.findIndex((b) => b.type === 'header');
  const headBlock = headAt >= 0 ? blocks[headAt] : undefined;
  if (headBlock && headBlock.type === 'header') cardBlocks.push({ type: 'header', text: headBlock.text });
  blocks.forEach((block, i) => {
    if (block.type === 'header') {
      if (i !== headAt) cardBlocks.push({ type: 'text', text: `**${block.text}**` });
    } else if (block.type === 'text') {
      cardBlocks.push({ type: 'text', text: block.text });
    } else if (block.type === 'fields') {
      cardBlocks.push({ type: 'fields', fields: block.fields.map((f) => ({ label: f.label, value: f.value })) });
    } else {
      const slot: MockActionsBlock = { type: 'actions', items: block.actions.map((a) => ({ label: a.label })) };
      publishActions.set(slot, block);
      cardBlocks.push(slot);
    }
  });
  // 대상-프로젝트: 이벤트 본문 엔티티 토큰은 type · id뿐이라 대상 프로젝트를 모른다(승인 카드처럼 게이트 프로젝트를 아는 호출처는 자기 래퍼를 넘긴다).
  const renderWords = (text: string) => renderTextWithMissingMarkers(text, flatHref);
  return (
    <BlockCard
      blocks={cardBlocks}
      renderText={renderWords}
      renderBlock={(block) => {
        const actions = publishActions.get(block);
        if (!actions) return undefined;
        return (
          <div className="flex flex-wrap items-start gap-2">
            {actions.actions.map((a, i) => (
              <EventPublishActionButton
                key={i}
                label={a.label}
                definitionKey={a.definition_key}
                payload={payload}
                authorized={isActionAuthorized(a.auth, currentMemberType, role)}
                t={t}
              />
            ))}
          </div>
        );
      }}
      frame={storyHref ? {
        foot: (
          <Link href={storyHref} className="text-ds-small font-medium text-ds-action-text hover:underline" data-testid="event-card-view-story">
            {tEventCard('viewStory')}
          </Link>
        ),
      } : undefined}
    />
  );
}

function isActionAuthorized(
  auth: { human_only?: boolean; role?: string[] } | undefined,
  currentMemberType: 'human' | 'agent' | undefined,
  currentRole: string | undefined,
): boolean {
  if (!auth) return true;
  if (auth.human_only && currentMemberType !== 'human') return false;
  if (auth.role && auth.role.length > 0 && (!currentRole || !auth.role.includes(currentRole))) return false;
  return true;
}

/**
 * story #2637 AC4 — the text / fields of a block template, drawn WITHOUT a card of their own (the approval card consumes the verdict template's static blocks inside its own card). Same faces as the chat
 * blocks' card (story 5067): `TextFace` · `FieldsFace`. A header or an actions block is not drawn here (null).
 * withProject — carries the project to the body's entity chips (story #4231 3차 · required): the caller passes its own wrapper.
 */
export function renderStaticEventBlock(block: BlockTemplateBlock, key: number, withProject: (href: string) => string): React.ReactNode {
  const renderWords = (text: string) => renderTextWithMissingMarkers(text, withProject);
  if (block.type === 'text') return <TextFace key={key} text={block.text} renderText={renderWords} />;
  if (block.type === 'fields') return <FieldsFace key={key} fields={block.fields} renderText={renderWords} />;
  return null;
}

/** (same long-label rule as the chat blocks' buttons: the label wraps inside the button, never past the card) */
const PUBLISH_BUTTON = 'h-auto min-h-ds-control-sm max-w-full whitespace-normal py-2 text-left [overflow-wrap:anywhere]';

function EventPublishActionButton({
  label, definitionKey, payload, authorized, t,
}: {
  label: string;
  definitionKey: string;
  payload: Record<string, unknown>;
  authorized: boolean;
  t: ReturnType<typeof useTranslations>;
}) {
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState(false);
  const [error, setError] = useState<{ text: string; status?: number } | null>(null);
  const reasonId = useId(); // (the reason a shut button is shut: tied to the button for a screen reader — a `title` alone is not read on touch)

  if (!authorized) {
    // story #2637 유나 design 스티어 — "무음 회색 버튼만 두지 말 것": 비활성 상태를 실제
    // disabled 버튼으로 보여주고(어떤 액션이 막혔는지 시각적으로 남김) 바로 옆에 왜 막혔는지
    // 보조문구를 둔다(호버 전제인 툴팁 단독 대신 — 터치 기기에서도 항상 보임).
    return (
      <div className="flex min-w-0 max-w-full flex-col items-start gap-1">{/* (a column — the ds Button is `shrink-0`, so a long label beside its reason in a row ran out of the card and was cut (dev 11-30, 390): the button wraps its label inside the card's width and the reason stands under it) */}
        <Button type="button" variant="primary" disabled title={t('eventActionUnauthorized')} aria-describedby={reasonId} iconStart={<Icon name="send" size="md" />} className={PUBLISH_BUTTON}>
          {label}
        </Button>
        <p id={reasonId} className="m-0 text-ds-small text-ds-ink-3">{t('eventActionUnauthorized')}</p>
      </div>
    );
  }
  if (published) {
    return (
      <p className="m-0 flex items-center gap-1.5 text-ds-small font-medium text-ds-ink-2">
        <Icon name="check_circle" className="shrink-0 text-ds-done" />
        {t('eventActionPublished')}
      </p>
    );
  }

  const handleClick = async () => {
    setPublishing(true);
    setError(null);
    try {
      const res = await fetch('/api/events/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ definition_key: definitionKey, payload }),
      });
      if (!res.ok) {
        // story #2637 §범위3/#3037 — the server is the authority and the only source of the reason: a refusal that carries a sentence for a person (`error.user_message` — story #3615's
        // contract; extractBackendErrorMessage: #2647) is shown as it is. story 5081 — one that carries none (a code the server has not put in words yet) is NOT shown as «HTTP 400»: it is a
        // sentence of our own with the number small after it. (The server's `message` is a diagnostic — jsonschema's words · an exception — and is never read here: story #3601.)
        const body = await res.json().catch(() => null);
        const sentence = extractBackendErrorMessage(body, t);
        setError(sentence ? { text: sentence } : { text: t('eventActionPublishFailed'), status: res.status });
        return;
      }
      setPublished(true);
    } catch {
      // the network is down / the request never left: the browser's own exception text («Failed to fetch») is English and says nothing to a person
      setError({ text: t('eventActionPublishFailed') });
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="flex min-w-0 max-w-full flex-col items-start gap-1">
      <Button type="button" variant="primary" onClick={() => void handleClick()} disabled={publishing} iconStart={<Icon name="send" size="md" />} className={PUBLISH_BUTTON}>
        {label}
      </Button>
      {error && (
        <p role="alert" aria-live="assertive" className="m-0 text-ds-small text-ds-failed">
          {error.text}
          {error.status !== undefined && <span className="ml-1 text-ds-ink-3">{t('eventActionStatusCode', { status: error.status })}</span>}
        </p>
      )}
    </div>
  );
}

export interface EventPreviewHelpers {
  tBoard: (key: string) => string;
  tCage: (key: string) => string;
  tDashboard: (key: string) => string;
  tEventCard: (key: string) => string;
  tEntity: (key: string) => string;
  /** story #3893 CHANGES①(PO PR#4298 리뷰) — metric_unit(metric 이름, 「%」 아님) 매핑용,
   * event-block-card.tsx의 METRIC_UNIT_KEYS 닫힌 집합과 동형 재사용. */
  tOutcomeLoop: (key: string) => string;
  domainLabels: {
    statusLabel: (slug: string) => string | undefined;
    /** story #4281 — 알림 본문의 종류 낱말도 조직 커스텀 라벨이 먼저(`useOrgDomainLabels` 그대로 넘기면 채워짐). */
    entityTypeLabel?: (slug: string) => string | undefined;
  };
  /** story 4921 — the event definition's own (human) name for a key, when the screen has the definitions (the room list and the inbox read them once). Used only by the fallback line. */
  eventDefinitionName?: (eventKey: string) => string | undefined;
}

/**
 * story #3888(§⑤·Chat, PO 확定 2026-09-14 18:19Z) — 대화 목록 미리보기(chat-list-view.tsx)
 * 가 이벤트 메시지의 raw content(발행 시점에 구운 「[이벤트] preset.gate.verdict」류
 * slug — backend/app/routers/events.py의 `_render_gate_verdict_message` 등)를 그대로
 * 보여주던 것을 막는다. 이 파일의 헤더/필드 라벨 해석 재료(gateTypeLabel·gateStatusLabel·
 * entityTypeLabel·STORY_STATUS_KEY_MAP·domainLabels)로 "{헤더} · {요약}" 한 줄만
 * 조립한다(PO 예: "게이트 판정 · 외부 발행 — 승인됨"·"작업 상태 변경 · 스토리 개발 대기
 * → 진행 중") — EventBlockCard 전체(다중 블록) 렌더 재사용이 아니라 그 안의 "헤더+한 줄
 * 요약" 재료만 재사용(새 낱말 0, 새 라벨 해석 로직 0). gateConnective i18n 키는 여기서
 * 안 쓴다 — 그 값이 ChatMarkdown용 `**bold**` 마크다운을 품고 있어(block-template 렌더
 * 전용) 순수 텍스트 리스트 행에 쓰면 별표(`**`)가 그대로 샌다.
 *
 * 현재 이 4 preset만 처리(gate.verdict·work.status_changed — PO가 실측한 사고 자리,
 * story #3893으로 work.assigned·goal.measured 추가) — 다른 event_key·필수 payload
 * 필드 부재(work.assigned는 refs.assignee 미해소 포함)는 null을 돌려줘 호출부가 기존
 * content 폴백으로 떨어진다(과잉 일반화 금지, 발명 0).
 */
export function composeEventPreviewSentence(
  eventKey: string | undefined,
  payload: Record<string, unknown> | undefined,
  helpers: EventPreviewHelpers,
  // story #3893(PO 確定 2026-09-14) — preset.work.assigned 미리보기가 담당자 이름을
  // 실으려면 BE가 발행 시점에 계산한 refs(assignee)가 필요하다(work_item_target과
  // 동형 원칙 — FE가 매 행마다 멤버 조회 API를 새로 부르면 CHANGES①(useOrgDomainLabels
  // 행별 중복요청 제거)이 막은 것과 같은 N+1 클래스가 된다). msg_metadata['event']에
  // 이미 실려 있다(_event_payload()가 additive로 그대로 투영, BE 스키마 변경 0 —
  // 그라운딩 확認: _publish_registry_event_core가 event_context 전체를 msg_metadata에
  // 저장하고 그 dict가 이미 refs를 포함).
  refs?: Record<string, string | null | { found: boolean; token?: string; type?: string; name?: string }>,
): { line: string; used: string[] } | null {
  if (!eventKey || !payload) return null;
  const { tBoard, tCage, tDashboard, tEventCard, tEntity, tOutcomeLoop, domainLabels } = helpers;

  if (eventKey === 'preset.gate.verdict') {
    const gateType = payload['gate_type'];
    const verdict = payload['verdict'];
    if (typeof gateType !== 'string' || typeof verdict !== 'string') return null;
    const gateTypeLbl = gateTypeLabel(tDashboard, gateType);
    const verdictLbl = gateVerdictWords(verdict, tCage);
    return { line: `${tEventCard('gateVerdictHeader')} · ${gateTypeLbl} — ${verdictLbl}`, used: ['gate_type', 'verdict'] };
  }

  if (eventKey === 'preset.work.status_changed') {
    const fromStatus = payload['from_status'];
    const toStatus = payload['to_status'];
    if (typeof fromStatus !== 'string' || typeof toStatus !== 'string') return null;
    const resolveStatusLabel = (slug: string) => {
      const statusKey = STORY_STATUS_KEY_MAP[slug];
      return domainLabels.statusLabel(slug) ?? (statusKey ? tBoard(statusKey) : readableSlug(slug));
    };
    const fromLabel = resolveStatusLabel(fromStatus);
    const toLabel = resolveStatusLabel(toStatus);
    const workItemType = payload['work_item_type'];
    const typeLabel = typeof workItemType === 'string' ? entityTypeWords(workItemType, tEntity) : null;
    const summary = typeLabel ? `${typeLabel} ${fromLabel} → ${toLabel}` : `${fromLabel} → ${toLabel}`;
    return { line: `${tEventCard('statusChangedHeader')} · ${summary}`, used: ['from_status', 'to_status', ...(typeLabel ? ['work_item_type'] : [])] };
  }

  // story #3893(유나 §⑤ 확定 2026-09-14 19:47Z) — "작업 배정 · {work_item_type 라벨} →
  // {담당자 이름}"(예 "작업 배정 · 스토리 → 미르코"). 담당자 미해소(refs.assignee 없음/
  // found:false)는 다른 필수 필드 부재와 동일하게 null(과잉 일반화 금지 — 이 preset은
  // 담당자 없이는 문장이 성립하지 않는다, work_item_type/verdict 부재 시 null과 동형).
  if (eventKey === 'preset.work.assigned') {
    const workItemType = payload['work_item_type'];
    const typeLabel = typeof workItemType === 'string' ? entityTypeWords(workItemType, tEntity) : null;
    const assigneeRef = refs?.['assignee'];
    const assigneeName =
      assigneeRef && typeof assigneeRef === 'object' && assigneeRef.found && typeof assigneeRef.name === 'string'
        ? assigneeRef.name
        : null;
    if (!typeLabel || !assigneeName) return null;
    return { line: `${tEventCard('workAssignedHeader')} · ${typeLabel} → ${assigneeName}`, used: ['work_item_type', 'assignee_member_id'] };
  }

  // story #3893(유나 §⑤ 확定 「목표 측정 · {metric_value}{metric_unit}」) — CHANGES①(PO
  // PR#4298 리뷰 2026-09-15)로 metric_unit 해석 그라운딩 정정: 원 문구는 metric_unit을
  // 「%」류 단위 기호로 가정했으나 실 값은 metric **이름**(completion_pct·GA4 임의
  // 문자열, outcome_scorer.py 그라운딩) — outcomeLoop.metric_{slug} 낱말(기존 재사용,
  // 신규 어간 0)로 등재 4종만 매핑하고 미등재는 값만("목표 측정 · 12", raw slug 0).
  // 등재분은 라벨 자체가 단위 기호를 품고 있어(예: 「완료율 %」) 공백으로 접합한다
  // (metric_unit이 진짜 기호였을 때의 접미 접합과 다른 합성 — 그 가정 자체가 틀렸다).
  if (eventKey === 'preset.goal.measured') {
    const metricValue = payload['metric_value'];
    if (metricValue === undefined || metricValue === null || metricValue === '') return null;
    const metricUnit = payload['metric_unit'];
    const unitLabel =
      typeof metricUnit === 'string' && (METRIC_UNIT_KEYS as readonly string[]).includes(metricUnit)
        ? tOutcomeLoop(`metric_${metricUnit}` as 'metric_velocity')
        : null;
    const summary = unitLabel ? `${metricValue} ${unitLabel}` : `${metricValue}`;
    return { line: `${tEventCard('goalMeasuredHeader')} · ${summary}`, used: ['metric_value', ...(unitLabel ? ['metric_unit'] : [])] };
  }

  // story 4921 — «방향 전환 · {지시 글 앞부분}[ → {대상 이름}]». The target's name comes from `refs.target` (found); a message published before this story has no ref → no « → name» (the sentence stays whole);
  // a member who is gone now → «알 수 없는 구성원». The instruction is the person's own text (first line).
  if (eventKey === 'preset.steer.instruct') return steerPreviewSentence(payload, refs, tEventCard);

  return null;
}

/** the one-line sentence of the presets that have one (null for any other) — every surface but the bubble reads only the line */
export function composeEventPreviewLine(
  eventKey: string | undefined,
  payload: Record<string, unknown> | undefined,
  helpers: EventPreviewHelpers,
  refs?: Record<string, string | null | { found: boolean; token?: string; type?: string; name?: string }>,
): string | null {
  return composeEventPreviewSentence(eventKey, payload, helpers, refs)?.line ?? null;
}

/** how much of a person's own text the one-line preview keeps */
const PREVIEW_TEXT_MAX = 60;

/** «방향 전환 · {지시 글}[ → {대상 이름}]» — one sentence for every surface (room list · inbox · bell · bubble · v3), so a surface that has only the text fallback says the same thing */
function steerPreviewSentence(
  payload: Record<string, unknown> | undefined,
  refs: Record<string, unknown> | undefined,
  tEventCard: (key: string) => string,
): { line: string; used: string[] } | null {
  const instruction = firstHumanLine(payload?.['instruction'], PREVIEW_TEXT_MAX);
  if (!instruction) return null;
  const targetRef = refs?.['target'] as { found?: boolean; name?: unknown } | null | undefined;
  const targetName =
    targetRef && typeof targetRef === 'object'
      ? (targetRef.found && typeof targetRef.name === 'string' ? targetRef.name : (!targetRef.found ? tEventCard('memberMissing') : null))
      : null;
  return { line: `${tEventCard('steerHeader')} · ${instruction}${targetName ? ` → ${targetName}` : ''}`, used: ['instruction', ...(targetName ? ['target_member_id'] : [])] };
}
/** the payload fields that hold a PERSON'S words (an instruction, a message, a summary, a note) — NOT `title` / `body` / `content` / `reason` (workflow and recipe payloads carry slugs, ids and paths there) — the first usable one, first line, is what a fallback line may show */
const HUMAN_TEXT_FIELDS = ['instruction', 'message', 'summary', 'note'] as const;
/** a line that is an id, a path or a link is not a person's words even in a text field */
const NOT_WORDS_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|^\/|^[a-z][a-z0-9+.-]*:\/\/|entity:[a-z_]+:/i;

/**
 * story 4925 — a person's words may carry a reference the chat gives as a link («[이 일감](entity:story:<id>)», the label escaped like «\\[결함\\]»): where there is no chip to draw (a preview line · a plain text list) it reads as its LABEL — the id never shows.
 * A link with no label (or a label that is itself an id) stays what it was, so it is still «not words»; only the chat's own token shape counts (a UUID id, like entity-ref.ts), and a label holds no bare `[` — so a long run of brackets is scanned once, not once per bracket.
 */
const ENTITY_LINK_RE = /\[((?:\\.|[^[\]\\])*)\]\(entity:\w+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)/gi;
export function entityLinksToLabels(text: string): string {
  return text.replace(ENTITY_LINK_RE, (whole, label: string) => {
    const plain = label.replace(/\\([[\]()\\])/g, '$1').trim();
    return plain && !NOT_WORDS_RE.test(plain) ? plain : whole;
  });
}

function firstHumanLine(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const line = entityLinksToLabels(value).split('\n').map((l) => l.trim()).find((l) => l.length > 0);
  if (!line || NOT_WORDS_RE.test(line)) return null;
  const chars = Array.from(line); // by code point: a cut never splits an emoji (a surrogate pair)
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : line;
}

/**
 * story 4921 — the machine text an event message carries as its `content` (what an AGENT reads: «[이벤트] preset.x» / «[Event] preset.x», then «- key: value» lines — the server writes it, events.py
 * `_generic_event_message_lines` / the stage renderers; it is the whole channel for agents and stays). A person never reads it: it is a slug, ids and field names.
 */
export function isMachineEventContent(content: string | null | undefined): boolean {
  return typeof content === 'string' && /^\[(?:이벤트|Event)\]\s+\S/.test(content);
}

/** the words the event card already has for a payload field (eventCard) — the second place a label is looked up for the bubble's text fallback */
const CARD_FIELD_LABEL_KEYS: Record<string, string> = {
  note: 'noteLabel', reason: 'reasonLabel', assignee_member_id: 'assigneeLabel', assigned_by_member_id: 'assignedByLabel', goal_id: 'goalLabel',
  metric_unit: 'unitLabel', source: 'sourceLabel', metric_value: 'metricValueLabel', measured_at: 'measuredAtLabel',
  target_member_id: 'steerTargetLabel', work_item_id: 'targetLabel',
};
/** the member / work-item ref that names an id field: `target_member_id` → refs.target · `work_item_id` → refs.work_item */
const refKeyOfIdField = (key: string) => key.replace(/_member_id$/, '').replace(/_id$/, '');

export interface EventBodyFallback {
  /** the head line: the one-line sentence of a preset that has one, else the definition's human name, else «이벤트» — never the «[이벤트] preset.x» header line or a slug */
  head: string;
  /** the person's own words (instruction · message · summary · note), whole */
  words: string | null;
  /** every other payload field as a readable «label: value» line (label: the definition's schema title → the card's own words → the key made readable; an id that refs names shows the name) */
  items: Array<{ label: string; value: string }>;
}

/**
 * story 4921 — what a chat BUBBLE shows for an event message that has no card template (the definition has none · could not be read · an old message): the head, the person's words and the other fields as
 * a readable list — the content is not dropped (a bubble body keeps what happened); only the machine header line and raw key names go. «이벤트» alone is what remains when there is no field at all.
 */
export function composeEventBodyFallback(
  content: string | null | undefined,
  eventKey: string | undefined,
  payload: Record<string, unknown> | undefined,
  refs: Record<string, unknown> | undefined,
  definition: { name?: string | null; payload_schema?: Record<string, unknown> } | null | undefined,
  helpers: EventPreviewHelpers,
): EventBodyFallback | null {
  if (!isMachineEventContent(content)) return null;
  const { tEventCard } = helpers;
  const made = composeEventPreviewSentence(eventKey, payload, helpers, refs as never);
  const sentence = made?.line ?? null;
  // the fields the head sentence already said are not said again in the list (one place, from the sentence's own builder)
  const said = new Set(made?.used ?? []);
  const definitionName = (eventKey ? helpers.eventDefinitionName?.(eventKey) ?? definition?.name : definition?.name)?.trim();
  const head = sentence || definitionName || tEventCard('genericEventHeader');
  let words: string | null = null;
  let wordsField: string | null = null;
  for (const field of HUMAN_TEXT_FIELDS) {
    const v = payload?.[field];
    if (typeof v === 'string' && v.trim()) { words = v.trim(); wordsField = field; break; }
  }
  // a short one-line instruction the head sentence already says is not said twice
  if (words && sentence && !words.includes('\n') && Array.from(words).length <= PREVIEW_TEXT_MAX && sentence.includes(words)) words = null;
  const schemaProps = (definition?.payload_schema as { properties?: Record<string, { title?: unknown }> } | undefined)?.properties;
  const items: Array<{ label: string; value: string }> = [];
  for (const [key, raw] of Object.entries(payload ?? {})) {
    if (key === wordsField || said.has(key) || raw === null || raw === undefined) continue;
    let value: string;
    if (typeof raw === 'string') value = entityLinksToLabels(raw).trim(); // story 4925 — a link in a listed value reads as its label
    else if (typeof raw === 'number' || typeof raw === 'boolean') value = String(raw);
    else { try { value = JSON.stringify(raw); } catch { continue; } }
    if (!value) continue;
    if (/_id$/.test(key)) {
      const ref = refs?.[refKeyOfIdField(key)] as { found?: boolean; name?: unknown } | null | undefined;
      if (ref && typeof ref === 'object' && ref.found && typeof ref.name === 'string' && ref.name) value = ref.name;
      else if (ref && typeof ref === 'object' && ref.found === false) value = tEventCard('memberMissing');
    }
    const title = schemaProps?.[key]?.title;
    const cardKey = CARD_FIELD_LABEL_KEYS[key];
    const label = (typeof title === 'string' && title.trim()) || (cardKey ? tEventCard(cardKey) : '') || readableSlug(key);
    items.push({ label, value: value.length > 200 ? `${Array.from(value).slice(0, 200).join('')}…` : value });
  }
  return { head, words, items };
}

/**
 * story 4921 — a notification SUMMARY stored in the machine shape «{sender}: [이벤트] preset.x\n- key: value …» (what the server wrote for event messages before it wrote the human line) is shown as
 * «{sender}: {the fallback line}». Anything else — a summary that is not that shape, a missing one — is returned as it is.
 */
export function humanizeMachineEventSummary(
  summary: string | null | undefined,
  event: unknown,
  tEventCard: (key: string) => string,
  eventDefinitionName?: (eventKey: string) => string | undefined,
  /** the row is a chat line (a message · a mention): its summary is a message preview, so the server's «이벤트 · …» may be re-said with the definition's name. Any other row's summary is its own sentence and stays. */
  isChatLine = false,
): string | null | undefined {
  if (typeof summary !== 'string') return summary;
  const card = (event && typeof event === 'object' ? event : {}) as { event_key?: unknown; payload?: unknown; refs?: unknown };
  const payload = card.payload && typeof card.payload === 'object' ? (card.payload as Record<string, unknown>) : undefined;
  const refs = card.refs && typeof card.refs === 'object' ? (card.refs as Record<string, unknown>) : undefined;
  const eventKey = typeof card.event_key === 'string' ? card.event_key : undefined;
  const m = /^([^\n]*?): (\[(?:이벤트|Event)\] [\s\S]*)$/.exec(summary);
  if (!m) {
    // story 4925 — the server's own line for an event with no sentence of its own is «이벤트[ · words]» (it reads no definition names): this screen has them, so it says the NAME (the same line the room list gives)
    const head = /^([^\n]*?): /.exec(summary);
    const rest = head ? summary.slice(head[0].length) : '';
    const named = isChatLine && head && eventKey && isServerGenericEventLine(rest, tEventCard) ? composeGenericEventLine(eventKey, payload, { tEventCard, eventDefinitionName }, refs) : null;
    return named ? `${head![1]}: ${named}` : summary;
  }
  const line = composeEventPreviewFallback(m[2], eventKey, payload, { tEventCard, eventDefinitionName }, refs);
  return line ? `${m[1]}: ${line}` : summary;
}

/**
 * story 4921 — the line a person sees where `composeEventPreviewLine` has no sentence of its own (every event but the five it knows: workflow stages · marketing recipes · recipe publish stopped · an org's custom events …):
 * the definition's own human NAME (when the screen has the definitions; else the one word «이벤트») · the person's own words from the payload (`instruction` · `message` · `summary` …, first line) when there are some.
 * Never a slug, an id or a «- key: value» line. Returns null when the content is NOT machine text (a sentence somebody wrote — kept as it is by the caller).
 */
export function composeEventPreviewFallback(
  content: string | null | undefined,
  eventKey: string | undefined,
  payload: Record<string, unknown> | undefined,
  helpers: Pick<EventPreviewHelpers, 'tEventCard' | 'eventDefinitionName'>,
  refs?: Record<string, unknown>,
): string | null {
  if (!isMachineEventContent(content)) return null;
  const { tEventCard, eventDefinitionName } = helpers;
  if (eventKey === 'preset.steer.instruct') {
    const steer = steerPreviewSentence(payload, refs, tEventCard);
    if (steer) return steer.line;
  }
  return eventNameLine(eventKey, payload, helpers);
}

function eventNameLine(
  eventKey: string | undefined,
  payload: Record<string, unknown> | undefined,
  helpers: Pick<EventPreviewHelpers, 'tEventCard' | 'eventDefinitionName'>,
): string {
  const { tEventCard, eventDefinitionName } = helpers;
  const name = (eventKey ? eventDefinitionName?.(eventKey)?.trim() : '') || tEventCard('genericEventHeader');
  let text: string | null = null;
  for (const field of HUMAN_TEXT_FIELDS) {
    text = firstHumanLine(payload?.[field], PREVIEW_TEXT_MAX);
    if (text) break;
  }
  return text ? `${name} · ${text}` : name;
}

/**
 * story 4925 — is this text the line the SERVER wrote for an event with no sentence of its own («이벤트» or «이벤트 · {words}», «Event» in an English message)? The screen's own word for it and the English word count (a line written in the OTHER language stays as the server wrote it). Only that line is said again with the definition's name: a text a person wrote
 * (the publish-stopped explanation …) on a row that carries an event card stays exactly as written.
 */
export function isServerGenericEventLine(text: string | null | undefined, tEventCard: (key: string) => string): boolean {
  if (typeof text !== 'string') return false;
  return [tEventCard('genericEventHeader'), 'Event'].some((head) => text === head || text.startsWith(`${head} · `));
}

/** the events that have a sentence of their own (composeEventPreviewSentence) — every other event is named by its definition */
const SENTENCE_PRESET_KEYS: ReadonlySet<string> = new Set([
  'preset.gate.verdict', 'preset.work.status_changed', 'preset.work.assigned', 'preset.goal.measured', 'preset.steer.instruct',
]);

/**
 * story 4925 — the line for an event MESSAGE (its card is known: key · payload) that the SERVER already turned into words («이벤트 · …»): the same line the fallback gives — the definition's name and the person's words — but only when the event has no
 * sentence of its own (a known preset's sentence · the steer sentence the server wrote stay as they are). Null when there is nothing to add.
 */
export function composeGenericEventLine(
  eventKey: string,
  payload: Record<string, unknown> | undefined,
  helpers: Pick<EventPreviewHelpers, 'tEventCard' | 'eventDefinitionName'>,
  // the refs a sentence would read — none of the events this line is for has one
  _refs?: Record<string, unknown>,
): string | null {
  if (SENTENCE_PRESET_KEYS.has(eventKey)) return null;
  return eventNameLine(eventKey, payload, helpers);
}
