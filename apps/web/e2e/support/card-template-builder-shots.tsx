// story 5064 (K4 · W2) — the builder screen for the PO's full-screen review: the REAL component in a real browser, the server's answers stood in (card-template-builder-fetch-stub.ts). #n new · #e edit · #r refused save · #m not an admin.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../messages/ko.json';
import { Banner } from '../../src/components/ds/banner';
import { Button } from '../../src/components/ds/button';
import { CardTemplateBuilder } from '../../src/components/organization/card-template-builder';
import { addBlock, addSlot, emptyModel, fromTemplate, setField, type BuilderModel } from '../../src/lib/card-template-builder';

const SLOTS = [
  { name: 'title', kind: 'text' as const, required: true, hint: '릴리스 이름 한 줄' },
  { name: 'state', kind: 'enum' as const, required: false, options: ['working', 'done'], hint: '진행 중 · 완료' },
  { name: 'why', kind: 'text' as const, required: false, hint: '배포한 이유' },
  { name: 'items', kind: 'list' as const, required: false, item: [{ name: 'label', kind: 'text' as const, required: true }] },
];
const RECIPE = [{ type: 'header', text: '{{title}}' }, { type: 'status', state: '{{state}}' }, { type: 'text', text: '이유: {{why}}' }, { type: 'progress', items: '{{items}}' }, { type: 'context', text: '문의: 릴리스 채널' }];
const EXISTING = { name: 'org.release_note', title: { ko: '릴리스 노트', en: '릴리스 노트' }, about: '릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지', slots: SLOTS, blocks: RECIPE };

const LIST_SLOTS = [
  { name: 'title', kind: 'text' as const, required: true },
  { name: 'checks', kind: 'list' as const, required: false, item: [{ name: 'label', kind: 'text' as const, required: true }, { name: 'state', kind: 'enum' as const, required: true, options: ['pass', 'fail', 'wait'] }, { name: 'note', kind: 'text' as const, required: false }] },
];
const LIST_RECIPE = [
  { type: 'header', text: '{{title}}' },
  { type: 'fields', fields: [{ label: '담당', value: '디디' }, { label: '기한', value: '12월 5일', strike: false }] },
  { type: 'stat', items: [{ label: '통과율', value: '98', unit: '%' }, { label: '걸린 시간', value: '12', unit: '분' }] },
  { type: 'progress', title: '배포 순서', items: [{ label: 'API 정리', status: 'done', percent: 100 }, { label: '화면 붙이기', status: 'active', percent: 60, detail: '두 화면 남음' }, { label: '문서', status: 'pending' }] },
  { type: 'steps', items: [{ label: '빌드', state: 'done', time: '10:02' }, { label: '배포', state: 'active' }] },
  { type: 'checklist', items: '{{checks}}' },
];
const LIST_EXISTING = { name: 'org.release_check', title: { ko: '릴리스 점검', en: '릴리스 점검' }, about: '배포 전 점검 결과', slots: LIST_SLOTS, blocks: LIST_RECIPE };

function fresh(): BuilderModel {
  let m = emptyModel();
  m = { ...m, title: '릴리스 노트', name: 'release_note', about: '릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지' };
  for (const s of SLOTS.slice(0, 3)) m = addSlot(m, s);
  m = addBlock(addBlock(addBlock(m, 'header'), 'status'), 'text');
  m = setField(m, m.blocks[0]!.id, 'text', [{ v: 'title' }]);
  m = setField(m, m.blocks[1]!.id, 'state', [{ v: 'state' }]);
  m = setField(m, m.blocks[2]!.id, 'text', [{ t: '이유: ' }, { v: 'why' }]);
  return m;
}

function App() {
  const sc = location.hash.replace('#', '') || 'n';
  const noop = () => {};
  if (sc === 'm') {
    return (
      <div className="flex flex-col gap-3 p-4"><Banner tone="info">{ko.cardTemplates.notAdmin}</Banner><Button variant="secondary" className="self-start">{ko.cardTemplates.backToList}</Button></div>
    );
  }
  const model = sc === 'n' ? fresh() : sc === 'l' ? fromTemplate(LIST_EXISTING as never, 'release_check') : fromTemplate(EXISTING as never, 'release_note');
  return <div className="mx-auto w-full max-w-[72rem] p-4 sm:p-6"><CardTemplateBuilder initial={model} isNew={sc === 'n'} onSaved={noop} onCancel={noop} /></div>;
}

createRoot(document.getElementById('root')!).render(
  <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><App /></NextIntlClientProvider>,
);
