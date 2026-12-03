// @vitest-environment jsdom
//
// story 5064 (K4 · W2) — the builder screen: blocks added from the palette · text with variable chips · the checks before a save name their block · the save is a POST (new) / PUT (edit) of exactly what the model serializes · a block it cannot edit goes back unchanged · the server's refusal is shown where it points.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (...args: unknown[]) => fetchMock(...args) }));

import { CardTemplateBuilder } from './card-template-builder';
import { emptyModel, fromTemplate } from '@/lib/card-template-builder';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const T = koMessages.cardTemplates;
let container: HTMLDivElement; let root: Root;
const onSaved = vi.fn(); const onCancel = vi.fn(); const onNavigate = vi.fn();

function json(status: number, body: unknown) { return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); }
const setNative = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
};
async function type(el: Element, value: string) { await act(async () => { setNative(el as HTMLInputElement, value); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); }); }
const btn = (label: string, root: ParentNode = container) => [...root.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label) as HTMLButtonElement;
async function click(el: Element) { await act(async () => { (el as HTMLElement).click(); }); }
async function draw(initial = emptyModel(), isNew = true) {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><CardTemplateBuilder initial={initial} isNew={isNew} onSaved={onSaved} onCancel={onCancel} onNavigate={onNavigate} /></NextIntlClientProvider>); });
}
const calls = (path: string) => fetchMock.mock.calls.filter((c) => c[0] === path);
const block = (i: number) => container.querySelector(`[data-testid="builder-block-${i}"]`) as HTMLElement;
const palette = () => container.querySelector(`section[aria-label="${T.paletteTitle}"]`) as HTMLElement;

beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  fetchMock.mockReset(); onSaved.mockReset(); onCancel.mockReset(); onNavigate.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/chat-presets/preview') return json(200, { data: { blocks: [{ type: 'header', text: 'v1' }] } });
    if (init?.method === 'POST' || init?.method === 'PUT') return json(init.method === 'POST' ? 201 : 200, { data: { name: 'org.release_note' } });
    return json(200, { data: [] });
  });
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

const EXISTING = { name: 'org.release_note', title: { ko: '릴리스 노트', en: '릴리스 노트' }, about: '소식', slots: [{ name: 'title', kind: 'text', required: true }] as never, blocks: [{ type: 'header', text: '{{title}}' }, { type: 'future_block', x: 1 }] };

describe('카드 템플릿 만들기', () => {
  it('⭐블록 추가 → 변수 추가 → 칩 끼움 → 저장 = POST {이름 · 제목 · 용도 · 변수 · 블록}', async () => {
    await draw();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockHeader}`)!);
    await click(btn(T.varAdd));
    const sel = block(0).querySelector('select[aria-label^="변수 넣기"]')!;
    await type(sel, 'value_1');
    const nameFields = container.querySelectorAll('input');
    await type([...nameFields].find((i) => i.getAttribute('aria-label') === null && i.className.includes('font-mono') && !i.disabled)!, 'release_note'); // the name to call
    await type([...container.querySelectorAll('input')].find((i) => i.closest('label, div')?.textContent?.includes(T.nameLabel) && !i.className.includes('font-mono'))!, '릴리스 노트');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => c[0] === '/api/chat-presets' && (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(post).toBeTruthy();
    const body = JSON.parse((post![1] as RequestInit).body as string);
    expect(body.name).toBe('release_note');
    expect(body.title).toBe('릴리스 노트');
    expect(body.slots).toEqual([{ name: 'value_1', kind: 'text', required: false }]);
    expect(body.blocks).toEqual([{ type: 'header', text: '{{value_1}}' }]);
    expect(onSaved).toHaveBeenCalled();
  });

  it('⭐비어 있는 필수 칸 · 안 쓰는 변수는 저장 前에 블록 번호와 함께 알려 주고 아무것도 보내지 않음', async () => {
    await draw(emptyModel());
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockNext}`)!);
    await click(btn(T.varAdd));
    await click(btn(T.save));
    const text = container.textContent!;
    expect(text).toContain('1번째 블록(다음 단계): 무엇을 입력이 비어 있어요');
    expect(text).toContain('쓰는 블록이 없는 변수가 있어요: value_1');
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  it('⭐쓰는 블록이 있는 변수는 지워지지 않음(누르면 까닭을 말함) · 글에서 칩을 빼면 지울 수 있음', async () => {
    await draw(fromTemplate(EXISTING, 'release_note'), false);
    const sel = '[data-testid="builder-var-title"] button[aria-label="변수 title 지우기"]';
    await click(container.querySelector(sel) as HTMLButtonElement);
    expect(container.querySelector(sel)).not.toBeNull();
    expect(container.querySelector('[data-testid="builder-var-title"]')!.textContent).toContain('쓰는 블록이 있어서 지울 수 없어요');
  });

  it('⭐고치기 = PUT(짧은 이름) · 고칠 수 없는 블록은 그대로 돌려보냄 · 이름 칸은 못 고침', async () => {
    await draw(fromTemplate(EXISTING, 'release_note'), false);
    expect(container.textContent).toContain(T.rawHint);
    const header = block(0).querySelector('input[aria-label="제목"]') as HTMLInputElement;
    await type(header, 'v2 ');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const put = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')!;
    expect(put[0]).toBe('/api/chat-presets/release_note');
    const body = JSON.parse((put[1] as RequestInit).body as string);
    expect(body.blocks[1]).toEqual({ type: 'future_block', x: 1 }); // (the block this screen cannot edit yet, untouched)
    expect(body.blocks[0].text).toContain('{{title}}');
    expect(container.querySelector('input.font-mono[disabled]')).not.toBeNull();
  });

  it('⭐서버가 거절하면(422) 까닭과 «n번째 블록»을 보이고 그 블록을 붉게 짚음', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/chat-presets/preview') return json(200, { data: { blocks: [{ type: 'header', text: 'v1' }] } });
      if (init?.method === 'PUT') return json(422, { detail: "blocks[0]: text is longer than 120 characters (with every slot filled)" }); // (the save check's real shape)
      return json(200, { data: [] });
    });
    await draw(fromTemplate({ ...EXISTING, blocks: [{ type: 'header', text: '{{title}}' }], slots: [EXISTING.slots[0]] } as never, 'release_note'), false);
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain(T.saveFailed);
    expect(container.textContent).toContain('1번째 블록에서 거절됐어요');
    expect(container.textContent).toContain('너무 길어요. 최대 120자까지 쓸 수 있어요'); // (the server's English sentence, said in plain words)
    expect(container.textContent).not.toContain('is longer than');
    expect(container.textContent).not.toContain('blocks[0]'); // (the block is pointed at once: red + «1번째 블록에서 거절됐어요»)
    expect(block(0).className).toContain('border-ds-failed');
  });

  it('⭐쓰는 블록이 있는 변수: 문장은 처음엔 없고 «지우기»를 누를 때만 나오며, 변수는 안 지워짐 · 안 쓰는 변수는 바로 지워짐', async () => {
    await draw(fromTemplate({ ...EXISTING, blocks: [{ type: 'header', text: '{{title}}' }], slots: [EXISTING.slots[0], { name: 'spare', kind: 'text', required: false }] } as never, 'release_note'), false);
    expect(container.textContent).not.toContain('쓰는 블록이 있어서 지울 수 없어요');
    const delTitle = container.querySelector('button[aria-label="변수 title 지우기"]') as HTMLButtonElement | null;
    expect(delTitle).not.toBeNull();
    expect(delTitle!.disabled).toBe(false);
    await click(delTitle!);
    expect(container.textContent).toContain('쓰는 블록이 있어서 지울 수 없어요');
    expect(container.querySelector('button[aria-label="변수 title 지우기"]')).not.toBeNull(); // (still there)
    expect(container.textContent).not.toContain('변수 spare 지우기 — ');
    await click(container.querySelector('button[aria-label="변수 spare 지우기"]') as HTMLButtonElement);
    expect(container.querySelector('button[aria-label="변수 spare 지우기"]')).toBeNull();
  });

  it('⭐«쓰는 블록이 있어서…» 문장은 누른 그 줄 것 — 다른 편집을 하면 사라지고 같은 이름의 다른 변수 줄에 안 뜸', async () => {
    await draw(fromTemplate({ ...EXISTING, blocks: [{ type: 'header', text: '{{title}}' }], slots: [EXISTING.slots[0], { name: 'spare', kind: 'text', required: false }] } as never, 'release_note'), false);
    await click(container.querySelector('button[aria-label="변수 title 지우기"]') as HTMLButtonElement);
    expect(container.textContent).toContain('쓰는 블록이 있어서 지울 수 없어요');
    await click(container.querySelector('button[aria-label="변수 spare 지우기"]') as HTMLButtonElement); // another edit (the unused one goes)
    expect(container.textContent).not.toContain('쓰는 블록이 있어서 지울 수 없어요');
  });

  it('⭐서버 문장이 쉬운 말 표에 없으면 «자세한 내용:» 아래 서버 글을 그대로 보임(말을 지어내지 않음)', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/chat-presets/preview') return json(200, { data: { blocks: [{ type: 'header', text: 'v1' }] } });
      if (init?.method === 'PUT') return json(422, { detail: 'blocks[0]: a rule the server added after this screen was written' });
      return json(200, { data: [] });
    });
    await draw(fromTemplate({ ...EXISTING, blocks: [{ type: 'header', text: '{{title}}' }], slots: [EXISTING.slots[0]] } as never, 'release_note'), false);
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain('자세한 내용:');
    expect(container.textContent).toContain('a rule the server added after this screen was written');
  });

  it('⭐미리 보기 둘과 «에이전트가 보내는 형식»은 견본을 한 규칙으로 채움 — 변수 이름(보기는 첫 낱말 · 목록은 항목 칸 이름) · 서버의 영어 «Sample» 0 · 둘째는 필수 변수만', async () => {
    const rich = { ...EXISTING, slots: [{ name: 'title', kind: 'text', required: true }, { name: 'state', kind: 'enum', required: false, options: ['working', 'done'] }, { name: 'items', kind: 'list', required: false, max_entries: 5, item: [{ name: 'label', kind: 'text', required: true }] }], blocks: [{ type: 'header', text: '{{title}}' }, { type: 'status', state: '{{state}}' }, { type: 'progress', items: '{{items}}' }] };
    await draw(fromTemplate(rich as never, 'release_note'), false);
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
    const previews = calls('/api/chat-presets/preview').map((c) => JSON.parse((c[1] as RequestInit).body as string));
    expect(previews).toHaveLength(2);
    const full = previews.find((b) => Object.keys(b.values ?? {}).length === 3)!;
    const required = previews.find((b) => Object.keys(b.values ?? {}).length === 1)!;
    expect(full.values).toEqual({ title: 'title', state: 'working', items: [{ label: 'label' }] });
    expect(required.values).toEqual({ title: 'title' });
    expect(JSON.stringify(previews)).not.toContain('Sample');
    // the text under «에이전트가 보내는 형식» is the SAME rule (a linked item aside)
    const shape = container.textContent ?? '';
    expect(shape).toContain('"title": "title"');
    expect(shape).toContain('"state": "working"');
    expect(shape).toContain('"label": "label"');
  });

  it('위 · 아래 · 삭제 단추: 블록 순서가 바뀌고 줄어듦', async () => {
    await draw(fromTemplate({ ...EXISTING, slots: [EXISTING.slots[0]], blocks: [{ type: 'header', text: '{{title}}' }, { type: 'divider' }] } as never, 'release_note'), false);
    expect(block(0).textContent).toContain(T.blockHeader);
    await click(block(0).querySelector('button[aria-label$="아래로 이동"]')!);
    expect(block(0).textContent).toContain(T.blockDivider);
    await click(block(0).querySelector('button[aria-label$="삭제"]')!);
    expect(container.querySelectorAll('[data-testid^="builder-block-"]')).toHaveLength(1);
  });

  it('⭐친 {{이름}}은 바로 변수 칩이 됨(보이는 것 = 저장되는 것) · 없는 변수면 저장 前에 짚음', async () => {
    await draw(fromTemplate({ ...EXISTING, slots: [EXISTING.slots[0]], blocks: [{ type: 'header', text: '{{title}}' }] } as never, 'release_note'), false);
    const input = block(0).querySelector('input[aria-label="제목"]') as HTMLInputElement;
    await type(input, '{{ghost}}');
    expect(block(0).textContent).toContain('ghost');
    expect(block(0).querySelector('button[aria-label="변수 ghost 빼기"]')).not.toBeNull();
    await click(btn(T.save));
    expect(container.textContent).toContain('정해지지 않은 변수가 쓰이고 있어요: ghost');
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false);
  });

  it('⭐저장을 빠르게 두 번 눌러도 한 번만 보냄', async () => {
    await draw(fromTemplate({ ...EXISTING, slots: [EXISTING.slots[0]], blocks: [{ type: 'header', text: '{{title}}' }] } as never, 'release_note'), false);
    const save = btn(T.save);
    await act(async () => { save.click(); save.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toHaveLength(1);
  });

  it('변수 줄의 칸마다 변수 이름이 든 라벨(어느 줄의 칸인지 읽힘) · 종류를 바꾸면 그 종류에 없는 키(보기 · 범위)는 안 따라감', async () => {
    const withEnum = { ...EXISTING, slots: [{ name: 'title', kind: 'text', required: true }, { name: 'state', kind: 'enum', required: false, options: ['a', 'b'] }], blocks: [{ type: 'header', text: '{{title}} {{state}}' }] };
    await draw(fromTemplate(withEnum as never, 'release_note'), false);
    expect(container.querySelector('[data-testid="builder-var-state"] input[aria-label="변수 state 보기(쉼표로 나눠요)"]')).not.toBeNull();
    // the checkbox's NAME (what a screen reader · getByRole gets) carries the variable — not only its aria-label attribute (the ds Checkbox used to hide that behind the visible words: every row was just «꼭 채워야 해요»)
    const nameOf = (v: string) => { const cb = container.querySelector(`[data-testid="builder-var-${v}"] [role="checkbox"]`)!; return document.getElementById(cb.getAttribute('aria-labelledby')!)!.querySelector('.sr-only')?.textContent; };
    expect(nameOf('state')).toBe('변수 state: 꼭 채워야 해요');
    expect(nameOf('title')).toBe('변수 title: 꼭 채워야 해요');
    await type(container.querySelector('[data-testid="builder-var-state"] select[aria-label="변수 state 종류"]')!, 'int');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const put = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')!;
    const slots = JSON.parse((put[1] as RequestInit).body as string).slots as Array<Record<string, unknown>>;
    const state = slots.find((x) => x.name === 'state')!;
    expect(state.kind).toBe('int');
    expect(state.range).toEqual([0, 100]);
    expect('options' in state).toBe(false); // (the server refuses `options` on a number: the old keys must not follow the kind)
  });

  const fillNames = async () => {
    await type([...container.querySelectorAll('input')].find((i) => i.className.includes('font-mono') && !i.disabled)!, 'steps_card');
    await type([...container.querySelectorAll('input')].find((i) => i.closest('label, div')?.textContent?.includes(T.nameLabel) && !i.className.includes('font-mono'))!, '단계 카드');
  };
  it('⭐진행 상황 블록: 항목 추가 → 이름 · 상태(낱말) · 진행률 → 저장 = 항목이 그대로 {label · status · percent}', async () => {
    await draw();
    await fillNames();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockProgress}`)!);
    await click(btn('항목들 추가'));
    await type(block(0).querySelector('input[aria-label="항목들 1: 이름"]')!, 'API 정리');
    await type(block(0).querySelector('select[aria-label="항목들 1: 상태"]')!, 'done');
    await type(block(0).querySelector('input[aria-label="항목들 1: 진행률(%)"]')!, '60');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string).blocks).toEqual([{ type: 'progress', items: [{ label: 'API 정리', status: 'done', percent: 60 }] }]);
  });

  it('⭐항목이 없거나 · 항목의 필수 칸이 비면 저장 前에 «n번째 블록(이름) 항목 n: 칸»으로 알림 · 아무것도 안 보냄', async () => {
    await draw();
    await fillNames();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockSteps}`)!);
    await click(btn(T.save));
    expect(container.textContent).toContain('1번째 블록(단계): 항목이 하나도 없어요');
    await click(btn('단계 목록 추가'));
    await click(btn(T.save));
    expect(container.textContent).toContain('1번째 블록(단계): 1번 항목의 이름 입력이 비어 있어요');
    expect(container.textContent).toContain('1번째 블록(단계): 1번 항목의 상태 입력이 비어 있어요');
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  it('⭐목록 변수로 받기: 목록 변수를 만들고(항목 칸 기본 «label») 블록이 그 변수를 통째로 씀 = `{{변수}}` · 항목 칸을 더하면 변수 JSON에 실림', async () => {
    await draw();
    await fillNames();
    await click(btn(T.varAdd));
    await type(container.querySelector('[data-testid="builder-var-value_1"] select[aria-label="변수 value_1 종류"]')!, 'list');
    expect(container.querySelector('[data-testid="builder-itemkeys-value_1"]')).not.toBeNull();
    await click(container.querySelector('[data-testid="builder-itemkeys-value_1"]')!.querySelector('button:not([aria-label])') as HTMLButtonElement);
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockChecklist}`)!);
    await click(container.querySelector('[aria-label="체크 항목: 목록 변수로 받기"]')!);
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse((post[1] as RequestInit).body as string);
    expect(body.blocks).toEqual([{ type: 'checklist', items: '{{value_1}}' }]);
    expect(body.slots).toEqual([{ name: 'value_1', kind: 'list', required: false, item: [{ name: 'label', kind: 'text', required: true }, { name: 'key_2', kind: 'text', required: false }], max_entries: 10 }]); // (the server takes no list variable without max_entries 1..30)
  });

  it('⭐목록 변수의 «항목 수 상한»: 기본 10이 칸에 보이고 · 0으로 바꾸면 저장 前에 막히고(아무것도 안 보냄) · 25로 바꾸면 그 값이 저장에 실림', async () => {
    await draw();
    await fillNames();
    await click(btn(T.varAdd));
    await type(container.querySelector('[data-testid="builder-var-value_1"] select[aria-label="변수 value_1 종류"]')!, 'list');
    const input = () => container.querySelector('[data-testid="builder-var-value_1"] input[aria-label="변수 value_1 항목 수 상한"]') as HTMLInputElement;
    expect(input().value).toBe('10');
    await type(input(), '0');
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockProgress}`)!);
    await click(container.querySelector('[aria-label="항목들: 목록 변수로 받기"]')!);
    await click(btn(T.save));
    expect(container.textContent).toContain('1에서 30 사이의 정수로 정해 주세요: value_1');
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
    await type(input(), '1.5');
    await click(btn(T.save));
    expect(container.textContent).toContain('1에서 30 사이의 정수로 정해 주세요: value_1'); // (kept as typed and flagged — not cut to 1 and saved)
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
    await type(input(), '25');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string).slots[0].max_entries).toBe(25);
  });

  it('⭐선택지 블록: 질문 · 답 둘(값 · 글자 · 추천) → 저장 = options가 그대로 · 추천 안 한 답엔 recommended 키가 없음', async () => {
    await draw();
    await fillNames();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockChoices}`)!);
    await type(block(0).querySelector('input[aria-label="질문"]')!, '어디로 배포할까요?');
    await click(btn('고를 수 있는 답 추가')); await click(btn('고를 수 있는 답 추가'));
    await type(block(0).querySelector('input[aria-label="고를 수 있는 답 1: 사람에게 보이는 글"]')!, '스테이징');
    await type(block(0).querySelector('input[aria-label="고를 수 있는 답 1: 에이전트가 돌려받는 값"]')!, 'staging');
    await click(block(0).querySelector('[aria-label="고를 수 있는 답 1: 추천하는 답"]')!);
    await type(block(0).querySelector('input[aria-label="고를 수 있는 답 2: 사람에게 보이는 글"]')!, '운영');
    await type(block(0).querySelector('input[aria-label="고를 수 있는 답 2: 에이전트가 돌려받는 값"]')!, 'prod');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string).blocks).toEqual([{ type: 'choices', question: '어디로 배포할까요?', options: [{ label: '스테이징', value: 'staging', recommended: true }, { label: '운영', value: 'prod' }] }]);
  });

  it('⭐단추 블록: 같은 값 두 개 → 저장 前에 «n번 항목의 값이 앞의 항목과 같아요» · 아무것도 안 보냄', async () => {
    await draw();
    await fillNames();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockActions}`)!);
    await click(btn('누를 수 있는 단추 추가')); await click(btn('누를 수 있는 단추 추가'));
    for (const n of [1, 2]) {
      await type(block(0).querySelector(`input[aria-label="누를 수 있는 단추 ${n}: 단추 글자"]`)!, `단추${n}`);
      await type(block(0).querySelector(`input[aria-label="누를 수 있는 단추 ${n}: 누르면 돌려받는 값"]`)!, 'same');
    }
    await click(btn(T.save));
    expect(container.textContent).toContain('1번째 블록(단추): 2번 항목 · 누르면 돌려받는 값 — 앞의 항목과 같아요');
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  it('⭐연결된 글 블록: «연결된 항목» 변수를 만들고 고르면 저장 = kind · ref 두 칸이 그 변수로', async () => {
    await draw();
    await fillNames();
    await click(btn(T.varAdd));
    await type(container.querySelector('[data-testid="builder-var-value_1"] select[aria-label="변수 value_1 종류"]')!, 'ref');
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockRef}`)!);
    await type(block(0).querySelector('select[aria-label="가리킬 것"]')!, 'value_1');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse((post[1] as RequestInit).body as string);
    expect(body.blocks).toEqual([{ type: 'ref', kind: '{{value_1.kind}}', ref: '{{value_1.ref}}' }]);
    expect(body.slots).toEqual([{ name: 'value_1', kind: 'ref', required: false }]);
  });

  it('⭐표 블록: 열 이름 둘 · 행 하나(칸마다 열 이름) → 저장 = columns · rows가 그대로 · 열을 하나 더 넣으면 행에 빈 칸이 따라 늘어남', async () => {
    await draw();
    await fillNames();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockTable}`)!);
    await click(btn('열 이름 추가')); await click(btn('열 이름 추가'));
    await type(block(0).querySelector('input[aria-label="1번째 열 이름"]')!, '이름');
    await type(block(0).querySelector('input[aria-label="2번째 열 이름"]')!, '상태');
    await click(btn(T.gridRowAdd));
    await type(block(0).querySelector('input[aria-label="1번째 행 · 1번째 열: 이름"]')!, 'API');
    await type(block(0).querySelector('input[aria-label="1번째 행 · 2번째 열: 상태"]')!, '완료');
    await click(btn('열 이름 추가')); // a third column: the typed row gets an empty cell for it
    expect(block(0).querySelector('input[aria-label="1번째 행 · 3번째 열: 이름 없는 열"]')).not.toBeNull();
    await type(block(0).querySelector('input[aria-label="3번째 열 이름"]')!, '담당');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string).blocks).toEqual([{ type: 'table', columns: ['이름', '상태', '담당'], rows: [['API', '완료', '']] }]);
  });

  it('⭐표 블록: «글 목록» · «표» 변수를 만들어 열과 행을 통째로 받음 = `{{변수}}` 둘 · 변수 종류 둘에 항목 수 상한이 붙음', async () => {
    await draw();
    await fillNames();
    await click(btn(T.varAdd)); await click(btn(T.varAdd));
    await type(container.querySelector('[data-testid="builder-var-value_1"] select[aria-label="변수 value_1 종류"]')!, 'strings');
    await type(container.querySelector('[data-testid="builder-var-value_2"] select[aria-label="변수 value_2 종류"]')!, 'grid');
    expect((container.querySelector('[data-testid="builder-var-value_1"] input[aria-label="변수 value_1 항목 수 상한"]') as HTMLInputElement).value).toBe('10');
    expect((container.querySelector('[data-testid="builder-var-value_2"] input[aria-label="변수 value_2 항목 수 상한"]') as HTMLInputElement).value).toBe('10');
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockTable}`)!);
    const boxes = [...block(0).querySelectorAll('[role="checkbox"]')];
    await click(boxes[0]!); await click(boxes[1]!);
    await type(block(0).querySelector('select[aria-label="열 이름: 글 목록 변수 지정"]')!, 'value_1');
    await type(block(0).querySelector('select[aria-label="행 내용: 표 변수 지정"]')!, 'value_2');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    const body = JSON.parse((post[1] as RequestInit).body as string);
    expect(body.blocks).toEqual([{ type: 'table', columns: '{{value_1}}', rows: '{{value_2}}' }]);
    expect(body.slots).toEqual([{ name: 'value_1', kind: 'strings', required: false, max_entries: 10 }, { name: 'value_2', kind: 'grid', required: false, max_entries: 10 }]);
  });

  it('⭐차트 블록: 모양 · 가로 이름 둘 · 계열 하나(이름 + 라벨마다 숫자) → 저장 = kind · labels · series가 그대로 · 가로 이름을 하나 더 넣으면 숫자 칸이 따라 늘어남', async () => {
    await draw();
    await fillNames();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockChart}`)!);
    await type(block(0).querySelector('select[aria-label="차트 모양"]')!, 'line');
    await click(btn('가로 이름 추가')); await click(btn('가로 이름 추가'));
    await type(block(0).querySelector('input[aria-label="1번째 가로 이름"]')!, '1월');
    await type(block(0).querySelector('input[aria-label="2번째 가로 이름"]')!, '2월');
    await click(btn('계열 추가'));
    await type(block(0).querySelector('input[aria-label="계열 1: 계열 이름"]')!, '신규');
    await type(block(0).querySelector('input[aria-label="계열 1: 차트 수치 · 1번째"]')!, '3');
    await type(block(0).querySelector('input[aria-label="계열 1: 차트 수치 · 2번째"]')!, '5');
    await click(btn('가로 이름 추가')); // a third label: the series gets an empty third number
    expect(block(0).querySelector('input[aria-label="계열 1: 차트 수치 · 3번째"]')).not.toBeNull();
    await type(block(0).querySelector('input[aria-label="3번째 가로 이름"]')!, '3월');
    await type(block(0).querySelector('input[aria-label="계열 1: 차트 수치 · 3번째"]')!, '8');
    await click(btn(T.save));
    await act(async () => { await Promise.resolve(); });
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string).blocks).toEqual([{ type: 'chart', kind: 'line', labels: ['1월', '2월', '3월'], series: [{ name: '신규', points: [3, 5, 8] }] }]);
  });

  it('⭐차트 블록: 빈 숫자가 있으면 저장 前에 «n번째 항목의 수치가 비었거나 0보다 작아요» · 아무것도 안 보냄', async () => {
    await draw();
    await fillNames();
    await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockChart}`)!);
    await type(block(0).querySelector('select[aria-label="차트 모양"]')!, 'bar');
    await click(btn('가로 이름 추가'));
    await type(block(0).querySelector('input[aria-label="1번째 가로 이름"]')!, '1월');
    await click(btn('계열 추가'));
    await type(block(0).querySelector('input[aria-label="계열 1: 계열 이름"]')!, '신규');
    await click(btn(T.save));
    expect(container.textContent).toContain('1번째 블록(차트): 1번째 항목의 수치가 비었거나 0보다 작아요');
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  it('⭐목록 블록 8종: 줄 이름 · 추가 · 이동 단추가 그 목록의 자기 낱말을 씀 — «계열 · 1번째» · «단계 목록 추가» · «누를 수 있는 단추 1 위로 이동» (모든 줄이 «항목» 하나로 불리던 것)', async () => {
    const CASES: [string, string][] = [[T.blockFields, '칸 목록'], [T.blockStat, '지표 목록'], [T.blockProgress, '항목들'], [T.blockSteps, '단계 목록'], [T.blockChecklist, '체크 항목'], [T.blockChoices, '고를 수 있는 답'], [T.blockActions, '누를 수 있는 단추'], [T.blockChart, '계열']];
    await draw();
    for (const [i, [blockName, noun]] of CASES.entries()) {
      await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${blockName}`)!);
      await click(btn(`${noun} 추가`, block(i)));
      expect(block(i).textContent, blockName).toContain(`${noun} · 1번째`);
      expect(block(i).querySelector(`button[aria-label="${noun} 1 위로 이동"]`), blockName).not.toBeNull();
      expect(block(i).querySelector(`button[aria-label="${noun} 1 지우기"]`), blockName).not.toBeNull();
      expect(block(i).textContent, blockName).not.toContain('1번째 항목'); // (the generic word is gone)
    }
  });

  it('⭐«변수로 받기» 문구는 고르는 변수의 종류를 말함 — 열 이름 «글 목록 변수» · 행 내용 «표 변수» · 차트 수치 «숫자 목록 변수» · 진행 항목 «목록 변수»', async () => {
    await draw();
    for (const name of [T.blockTable, T.blockChart, T.blockProgress]) await click([...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${name}`)!);
    expect(block(0).querySelector('[aria-label="열 이름: 글 목록 변수로 받기"]')).not.toBeNull();
    expect(block(0).querySelector('[aria-label="행 내용: 표 변수로 받기"]')).not.toBeNull();
    // the VISIBLE words too (what a person reads next to the checkbox — the accessible name above is only part of it)
    const visible = (root: Element) => [...root.querySelectorAll('[data-slot="ds-checkbox-field"]')].map((l) => (l.querySelector('span[aria-hidden="true"]') ?? l).textContent);
    expect(visible(block(0))).toEqual(expect.arrayContaining(['글 목록 변수로 받기', '표 변수로 받기']));
    expect(block(0).textContent).not.toContain('목록 변수로 받기 목록 변수');
    await click(btn('계열 추가', block(1)));
    expect(block(1).querySelector('[aria-label="가로 이름: 글 목록 변수로 받기"]')).not.toBeNull();
    expect(block(1).querySelector('[aria-label="계열 1: 차트 수치: 숫자 목록 변수로 받기"]')).not.toBeNull();
    expect(visible(block(1))).toEqual(expect.arrayContaining(['글 목록 변수로 받기', '숫자 목록 변수로 받기']));
    expect(visible(block(2))).toEqual(expect.arrayContaining(['목록 변수로 받기']));
    expect(block(2).querySelector('[aria-label="항목들: 목록 변수로 받기"]')).not.toBeNull();
  });
});

// ── story 5064 W3c-3a — the hands: ⌘S · Delete · ⌘↑ ⌘↓ on a block · leaving with unsaved changes asks first
const THREE = { ...EXISTING, blocks: [{ type: 'header', text: '{{title}}' }, { type: 'text', text: '둘째 줄' }, { type: 'context', text: '셋째 줄' }] };
const frame = (i: number) => block(i);
const order = () => [...container.querySelectorAll('[data-block-id]')].map((el) => (el.getAttribute('aria-label') ?? '').replace(/^\d+번째 블록: /, ''));
function press(el: Element | Window, key: string, over: KeyboardEventInit = {}) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over });
  act(() => { (el as EventTarget).dispatchEvent(ev); });
  return ev;
}
/** jsdom does not drop the focus when React moves a node, a real browser does — so the focus is judged by the CALL: which block did the screen ask to focus? */
function watchFocus() {
  const asked: string[] = [];
  const orig = HTMLElement.prototype.focus;
  const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, o?: FocusOptions) { asked.push(this.getAttribute('data-block-id') ?? ''); return orig.call(this, o); });
  return { asked, done: () => spy.mockRestore() };
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const dialogBtn = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

describe('손길 — ⌘S · Delete · ⌘↑ ⌘↓', () => {
  it('⭐⌘S · Ctrl+S = 저장 단추와 같은 저장(브라우저의 «페이지 저장»은 막음) · 그냥 s는 아무 일 없음', async () => {
    await draw(fromTemplate(EXISTING, 'release_note'), false);
    const plain = press(window, 's');
    expect(plain.defaultPrevented).toBe(false);
    await flush();
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false);
    const mac = press(window, 's', { metaKey: true });
    expect(mac.defaultPrevented).toBe(true);
    await flush();
    expect(fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toHaveLength(1);
    const win = press(container.querySelector('input') as HTMLElement, 's', { ctrlKey: true }); // (from inside a field too)
    expect(win.defaultPrevented).toBe(true);
  });

  it('⭐Delete · Backspace = 블록 틀(포커스 받은 블록)만 지움 — 칸 안에서는 글자만 지워짐 · 지운 뒤 이웃 블록이 포커스를 받음', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    expect(order()).toHaveLength(3);
    const inField = press(frame(1).querySelector('input, textarea') as HTMLElement, 'Backspace');
    expect(inField.defaultPrevented).toBe(false);
    expect(order()).toHaveLength(3);
    act(() => { frame(1).focus(); });
    const next = frame(2).getAttribute('data-block-id');
    const w = watchFocus();
    const del = press(frame(1), 'Delete');
    expect(del.defaultPrevented).toBe(true);
    expect(order()).toHaveLength(2);
    expect(order()).not.toContain(T.blockText);
    expect(w.asked).toContain(next); // the screen gave the focus to the block that took its place
    expect((document.activeElement as HTMLElement).getAttribute('data-block-id')).toBe(frame(1).getAttribute('data-block-id'));
    w.done();
  });

  it('⭐⌘↓ · Ctrl+↓ / ⌘↑ = 블록을 한 칸 옮기고 포커스는 그 블록에 · 맨 위 ⌘↑ · 맨 아래 ⌘↓ 는 가만히 · 글자 칸 안에서는 옮기지 않음(커서 이동 몫)', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    const before = order();
    const id0 = frame(0).getAttribute('data-block-id');
    act(() => { frame(0).focus(); });
    expect(press(frame(0), 'ArrowUp', { metaKey: true }).defaultPrevented).toBe(true); // already at the top
    expect(order()).toEqual(before);
    const w = watchFocus();
    press(frame(0), 'ArrowDown', { metaKey: true });
    expect(order()).toEqual([before[1], before[0], before[2]]);
    expect(w.asked).toContain(id0); // the screen gave the focus back to the block it moved (a real browser drops it when the node moves)
    expect((document.activeElement as HTMLElement).getAttribute('data-block-id')).toBe(id0);
    w.done();
    press(document.activeElement as Element, 'ArrowDown', { ctrlKey: true });
    expect(order()).toEqual([before[1], before[2], before[0]]);
    press(document.activeElement as Element, 'ArrowDown', { ctrlKey: true }); // already at the bottom
    expect(order()).toEqual([before[1], before[2], before[0]]);
    press(document.activeElement as Element, 'ArrowUp', { metaKey: true });
    expect(order()).toEqual([before[1], before[0], before[2]]);
    const field = frame(0).querySelector('input, textarea') as HTMLElement;
    const inField = press(field, 'ArrowDown', { metaKey: true });
    expect(inField.defaultPrevented).toBe(false);
    expect(order()).toEqual([before[1], before[0], before[2]]);
  });

  it('⭐블록 틀 안의 단추(위로 · 아래로)에 포커스가 있어도 ⌘↓ 가 먹음 · 키 안내가 보임', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    const before = order();
    const up = frame(1).querySelector('button[aria-label$="위로 이동"]') as HTMLButtonElement;
    expect(up).not.toBeNull();
    press(up, 'ArrowDown', { metaKey: true });
    expect(order()).toEqual([before[0], before[2], before[1]]);
    expect(container.textContent).toContain('Delete로 지우고');
  });
});

describe('이탈 경고 — 저장하지 않은 변경이 있을 때만', () => {
  it('⭐고친 게 없으면 «취소»는 바로 나감 · 고친 뒤엔 묻고(계속 고치기 = 그대로 · 나가기 = onCancel)', async () => {
    await draw(fromTemplate(EXISTING, 'release_note'), false);
    await click(btn(T.cancel));
    expect(onCancel).toHaveBeenCalledTimes(1);
    onCancel.mockReset();
    await click(btn(T.varAdd));
    await click(btn(T.cancel));
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(T.leaveTitle);
    await act(async () => { dialogBtn(T.leaveStay)!.click(); });
    expect(onCancel).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-testid^="builder-var-"]').length).toBeGreaterThan(1); // the edit is still there
    await click(btn(T.cancel));
    await act(async () => { dialogBtn(T.leaveConfirm)!.click(); });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('⭐탭 닫기 · 새로고침(beforeunload) = 고친 뒤에만 브라우저가 한 번 묻고, 저장한 뒤엔 안 물음', async () => {
    await draw(fromTemplate(EXISTING, 'release_note'), false);
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    await type(block(0).querySelector('input[aria-label="제목"]') as HTMLInputElement, 'v2 '); // an edit that can be saved
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
    await click(btn(T.save));
    await flush();
    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')).toBe(true);
    const saved = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(saved);
    expect(saved.defaultPrevented).toBe(false);
  });

  it('⭐앱 안 링크(사이드바 따위)를 누르면 — 고친 뒤엔 막고 묻고(나가기 = onNavigate(href)) · 고친 게 없거나 새 탭 · Ctrl-클릭 · 다른 사이트 · 같은 쪽이면 그냥 둠', async () => {
    await draw(fromTemplate(EXISTING, 'release_note'), false);
    const a = (href: string, attrs: Record<string, string> = {}) => { const el = document.createElement('a'); el.href = href; Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v)); el.textContent = 'x'; document.body.appendChild(el); return el; };
    const go = a('/organization/members');
    const clickIt = (el: HTMLElement, init: MouseEventInit = {}) => { const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }); act(() => { el.dispatchEvent(ev); }); return ev; };
    expect(clickIt(go).defaultPrevented).toBe(false); // nothing edited yet
    await click(btn(T.varAdd));
    expect(clickIt(a('/organization/members', { target: '_blank' })).defaultPrevented).toBe(false);
    expect(clickIt(go, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(clickIt(a('https://example.com/x')).defaultPrevented).toBe(false);
    expect(clickIt(a(window.location.pathname + window.location.search + '#top')).defaultPrevented).toBe(false); // the same page
    const caught = clickIt(go);
    expect(caught.defaultPrevented).toBe(true);
    expect(document.body.textContent).toContain(T.leaveTitle);
    expect(onNavigate).not.toHaveBeenCalled();
    await act(async () => { dialogBtn(T.leaveConfirm)!.click(); });
    expect(onNavigate).toHaveBeenCalledWith('/organization/members');
    document.querySelectorAll('body > a').forEach((n) => n.remove());
  });
});

// ── story 5064 W3c-3b — the menu (right click + ⋯) · taking a removed block back · the parts a drag needs
const menuItems = () => [...document.body.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
const menuItem = (label: string) => menuItems().find((el) => el.textContent?.includes(label));
async function rightClick(el: Element) { await act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 })); }); }
const pickItem = async (label: string) => { const it = menuItem(label); expect(it, `menu item «${label}»`).toBeTruthy(); await act(async () => { it!.click(); }); };

describe('메뉴 — 우클릭 · ⋯ 단추 (같은 항목)', () => {
  it('⭐우클릭하면 블록 메뉴가 열리고(위로 · 아래로 · 맨 위로 · 맨 아래로 · 지우기) 맨 아래로 보내기가 먹음 · 맨 위 블록의 «위로 · 맨 위로»는 비활성', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    const before = order();
    await rightClick(frame(0));
    expect(menuItems().map((el) => el.textContent?.trim())).toEqual([T.menuUp, T.menuDown, T.menuTop, T.menuBottom, T.menuRemove]);
    expect(menuItem(T.menuUp)!.getAttribute('aria-disabled') ?? menuItem(T.menuUp)!.getAttribute('data-disabled')).not.toBeNull();
    expect(menuItem(T.menuTop)!.getAttribute('aria-disabled') ?? menuItem(T.menuTop)!.getAttribute('data-disabled')).not.toBeNull();
    await pickItem(T.menuBottom);
    expect(order()).toEqual([before[1], before[2], before[0]]);
  });

  it('⭐⋯ 단추는 우클릭과 같은 항목 · 이 블록 지우기 = 지움(되돌리기 줄이 뜸)', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    const before = order();
    const more = frame(1).querySelector('button[aria-label$="더 보기"]') as HTMLButtonElement;
    expect(more).not.toBeNull();
    await click(more);
    expect(menuItems().map((el) => el.textContent?.trim())).toEqual([T.menuUp, T.menuDown, T.menuTop, T.menuBottom, T.menuRemove]);
    await pickItem(T.menuRemove);
    expect(order()).toEqual([before[0], before[2]]);
    expect(container.querySelector('[data-testid="builder-removed"]')).not.toBeNull();
  });
});

describe('지운 블록 되돌리기 — ⌘/Ctrl+Z · 되돌리기 단추', () => {
  it('⭐키로 지운 블록은 ⌘Z로 제자리에 돌아오고 포커스를 받음 · 글자 칸 안의 ⌘Z는 칸의 되돌리기 몫이라 안 먹음 · 한 번 되돌리면 더 없음', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    const before = order();
    act(() => { frame(1).focus(); });
    press(frame(1), 'Delete');
    expect(order()).toEqual([before[0], before[2]]);
    expect(container.querySelector('[data-testid="builder-removed"]')!.textContent).toContain(T.undoRemove);
    const inField = press(frame(0).querySelector('input, textarea') as HTMLElement, 'z', { metaKey: true });
    expect(inField.defaultPrevented).toBe(false);
    expect(order()).toEqual([before[0], before[2]]);
    const w = watchFocus();
    const back = press(window, 'z', { ctrlKey: true });
    expect(back.defaultPrevented).toBe(true);
    expect(order()).toEqual(before);
    expect(w.asked).toContain(frame(1).getAttribute('data-block-id'));
    w.done();
    expect(container.querySelector('[data-testid="builder-removed"]')).toBeNull();
    expect(press(window, 'z', { metaKey: true }).defaultPrevented).toBe(false); // nothing left to take back
  });

  it('⭐되돌리기 단추도 같음(단추로 지운 블록도) · 맨 끝 블록도 제자리로 · 두 번째 지움이 첫째를 대신함(한 단계)', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    const before = order();
    await click(frame(2).querySelector('button[aria-label$="삭제"]') as HTMLButtonElement);
    expect(order()).toEqual([before[0], before[1]]);
    await click(btn(T.undoRemove));
    expect(order()).toEqual(before);
    await click(frame(0).querySelector('button[aria-label$="삭제"]') as HTMLButtonElement);
    await click(frame(0).querySelector('button[aria-label$="삭제"]') as HTMLButtonElement); // the former second block, now first
    expect(order()).toEqual([before[2]]);
    await click(btn(T.undoRemove));
    expect(order()).toEqual([before[1], before[2]]); // only the LAST removal came back
  });
});

describe('끌기 부품 — 손잡이 · 팔레트 항목 · 놓는 띠', () => {
  it('⭐블록마다 끌기 손잡이(접근 이름 «n번째 블록(이름) 끌어서 옮기기») · 목록 아래 놓는 띠 · 팔레트 항목은 끌 수 있어도 누르면 그대로 맨 아래에 더함', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    for (let i = 0; i < 3; i += 1) expect(frame(i).querySelector('button[aria-label$="끌어서 옮기기"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="builder-drop-end"]')).not.toBeNull();
    const add = [...palette().querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `블록 추가: ${T.blockHeader}`)!;
    await click(add);
    expect(order()).toHaveLength(4);
  });
  it('빈 템플릿에는 놓는 띠가 안내 글과 함께 크게 보임', async () => {
    await draw(emptyModel(), true);
    expect(container.querySelector('[data-testid="builder-drop-end"]')!.textContent).toContain(T.dropEnd);
  });
});

// ── the block menu must not swallow a text field's own right click / long press (PO 6145 · Base UI's trigger listens on the whole frame)
describe('블록 메뉴는 글자 칸의 자기 메뉴를 빼앗지 않음 — 우클릭 · 길게 누르기', () => {
  const touch = (el: Element, type: 'touchstart' | 'touchend') => {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'touches', { value: type === 'touchstart' ? [{ clientX: 12, clientY: 12 }] : [] });
    act(() => { el.dispatchEvent(ev); });
  };
  const ctx = (el: Element) => { const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 }); act(() => { el.dispatchEvent(ev); }); return ev; };
  const field = () => frame(0).querySelector('input, textarea') as HTMLElement;
  const header = () => frame(0).querySelector('[data-testid="builder-block-0"] > div') as HTMLElement | null ?? frame(0).firstElementChild as HTMLElement;

  it('⭐① 글자 칸 안 우클릭 = 블록 메뉴 0 · defaultPrevented false(브라우저의 칸 메뉴가 그대로) ② 틀 · 머리 줄 우클릭 = 메뉴 5항목', async () => {
    await draw(fromTemplate(THREE, 'release_note'), false);
    const inField = ctx(field());
    expect(inField.defaultPrevented).toBe(false);
    await act(async () => { await Promise.resolve(); });
    expect(menuItems()).toHaveLength(0);
    const onHeader = ctx(header());
    expect(onHeader.defaultPrevented).toBe(true);
    await act(async () => { await Promise.resolve(); });
    expect(menuItems().map((el) => el.textContent?.trim())).toEqual([T.menuUp, T.menuDown, T.menuTop, T.menuBottom, T.menuRemove]);
  });

  it('⭐열린 ⋯ 메뉴의 항목에서 우클릭 · 길게 눌러도 블록 메뉴가 하나 더 뜨지 않음(⋯ 메뉴 팝업은 포털 — 화면에선 틀 밖 · React 트리에선 틀 안) — codex 6145', async () => {
    vi.useFakeTimers();
    try {
      await draw(fromTemplate(THREE, 'release_note'), false);
      await act(async () => { (frame(1).querySelector('button[aria-label$="더 보기"]') as HTMLButtonElement).click(); });
      expect(menuItems()).toHaveLength(5);
      const entry = menuItem(T.menuTop)!;
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 20, clientY: 20 });
      act(() => { entry.dispatchEvent(ev); });
      await act(async () => { vi.advanceTimersByTime(50); });
      expect(menuItems()).toHaveLength(5); // still only the ⋯ menu's five (a second, block menu would make ten)
      touch(entry, 'touchstart');
      await act(async () => { vi.advanceTimersByTime(900); });
      expect(menuItems()).toHaveLength(5);
    } finally { vi.useRealTimers(); }
  });

  it('⭐③ 글자 칸 안 길게 누르기(500ms+) = 블록 메뉴 0 · 머리 줄 길게 누르기 = 메뉴(대조군)', async () => {
    vi.useFakeTimers();
    try {
      await draw(fromTemplate(THREE, 'release_note'), false);
      touch(field(), 'touchstart');
      await act(async () => { vi.advanceTimersByTime(900); });
      expect(menuItems()).toHaveLength(0);
      touch(field(), 'touchend');
      touch(header(), 'touchstart');
      await act(async () => { vi.advanceTimersByTime(900); });
      expect(menuItems().length).toBeGreaterThan(0); // (the control: the same long press on the head line does open the block menu)
    } finally { vi.useRealTimers(); }
  });
});

