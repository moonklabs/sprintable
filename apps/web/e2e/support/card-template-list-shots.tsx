// story 5064 (K4 · W1) — the list screen as a still picture for the PO's full-screen review (390 · 1440 × light · dark × admin · not admin): the REAL list component inside the page frame, no network.
import React from 'react';
import { PageFrame } from '../../src/components/ds/page-frame';
import { PageHead } from '../../src/components/ds/page-head';
import { CardTemplateList } from '../../src/components/organization/card-template-list';
import type { CardTemplate } from '../../src/lib/card-templates';

const SLOTS: CardTemplate['slots'] = [
  { name: 'title', kind: 'text', required: true, hint: '릴리스 이름 한 줄' },
  { name: 'state', kind: 'enum', required: false, options: ['working', 'done'] },
  { name: 'why', kind: 'text', required: false, hint: '배포한 이유' },
  { name: 'items', kind: 'list', required: false, item: [{ name: 'label', kind: 'text', required: true }, { name: 'status', kind: 'enum', required: true, options: ['done', 'active'] }] },
];
const BLOCKS = [{ type: 'header', text: '{{title}}' }, { type: 'status', state: '{{state}}' }, { type: 'text', text: '이유: {{why}}' }, { type: 'progress', items: '{{items}}' }];
const T = (short: string, title: string, about: string, extra: Partial<CardTemplate> = {}): CardTemplate => ({
  source: 'org', name: `org.${short}`, title: { ko: title, en: title }, about, slots: SLOTS, blocks: BLOCKS, broken: false, version: 2, ...extra,
});
const NOW = new Date(Date.now() - 40 * 60 * 1000).toISOString();
const LIST: CardTemplate[] = [
  T('release_note', '릴리스 노트', '릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지', { updated_at: NOW }),
  T('incident_note', '장애 보고', '장애가 났을 때의 영향 · 원인 · 대응', { broken: true, broken_reason: "blocks[2].type 'map' is not in the vocabulary", updated_at: new Date(Date.now() - 3 * 86400000).toISOString() }),
  T('weekly_wrap', '주간 정리', '한 주를 마치며 한 일 · 막힌 일 · 다음 주 계획', { updated_at: new Date(Date.now() - 4 * 86400000).toISOString() }),
];
const noop = async () => {};

export const GROUPS = {
  a: { title: '관리자', open: 'org.incident_note', isAdmin: true },
  b: { title: '관리자 아님', open: 'org.release_note', isAdmin: false },
  c: { title: '빈 목록', open: null, isAdmin: true },
} as const;
export type GroupKey = keyof typeof GROUPS;

export function ListPage({ group }: { group: GroupKey }) {
  const g = GROUPS[group];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h1 className="m-0 text-sm font-medium text-ds-ink">카드 템플릿</h1>
      <PageFrame width="reading">
        <PageHead description="조직에서 자주 쓰는 카드를 템플릿으로 만들어 두면 에이전트는 이름과 값만 보내요." />
        <CardTemplateList templates={group === 'c' ? [] : LIST} builtinCount={23} isAdmin={g.isAdmin} onDelete={noop} onDuplicate={noop} defaultExpanded={g.open} />
      </PageFrame>
    </div>
  );
}

export function BuilderPage({ group }: { group: GroupKey }) {
  return React.createElement(ListPage, { group });
}
