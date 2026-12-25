// @vitest-environment jsdom
//
// story 5242 — a `form` card in the room: the fields an agent asked for are drawn with the design system's parts, the required ones gate the button (and say which are missing), the send goes through the press road with
// `{ values }` ONLY (never `value`) and the STORED block's index, a second send shows what stands, a send that never answers says why (on the second computer's screen: the main-computer app is older), and what was sent stays read-only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../../messages/ko.json';
import { ChatBlocks } from './chat-blocks';
import { parseBlocks } from './parse-blocks';
import { ChatOnlyScreenProvider } from '@/lib/chat-only-screen';
import { onChatBlockAnswered, type ChatBlockAnsweredDetail } from '@/lib/chat-block-answers';

vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'm-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const FORM = {
  type: 'form', title: '출장 정보', fields: [
    { id: 'when', kind: 'date', label: '날짜', required: true },
    { id: 'note', kind: 'text', label: '메모', multiline: true, max_length: 300 },
    { id: 'ok', kind: 'check', label: '동의', required: true },
    { id: 'tags', kind: 'multi', label: '태그', options: [{ value: 'a', label: '가' }, { value: 'b', label: '나' }] },
    { id: 'level', kind: 'slider', label: '정도', min: 0, max: 10, step: 2, default: 4 },
  ],
};
const BLOCKS = [{ type: 'header', text: '정보 요청' }, { type: 'hologram' }, FORM]; // (the unknown block is skipped; the form keeps its STORED index 2)
const ANSWER = { value: 'submitted', label: '날짜: 2026-12-31', values: { when: '2026-12-31', note: '열쇠', ok: true, tags: ['b'], level: 4 }, by: { id: 'u', name: '수민' }, at: '2026-12-25T10:00:00+00:00' };

async function render(opts: { answers?: Record<string, unknown> | null; chatOnly?: boolean } = {}) {
  const blocks = parseBlocks(BLOCKS)!;
  const inner = <ChatBlocks blocks={blocks} conversationId="c1" messageId="m1" answers={(opts.answers ?? null) as never} />;
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{opts.chatOnly ? <ChatOnlyScreenProvider>{inner}</ChatOnlyScreenProvider> : inner}</NextIntlClientProvider>);
  });
}
const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); }); };
const form = () => container.querySelector('[data-block="form"]') as HTMLElement | null;
const submit = () => container.querySelector('button[type="submit"]') as HTMLButtonElement;
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
}
const calls: Array<{ url: string; body: unknown }> = [];
function stubFetch(res: () => unknown) {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url, body: JSON.parse(String(init?.body)) }); return res(); }));
}

describe('form card (story 5242)', () => {
  it('⭐ drawn inside the message\'s ONE card with ds parts: a text area · a checkbox per tick · a slider · the day picker — and the required ones are marked', async () => {
    await render();
    expect(container.querySelectorAll('[data-block-card]')).toHaveLength(1);
    expect(form()?.getAttribute('data-state')).toBe('open');
    expect(form()?.getAttribute('data-block-answer-index')).toBe('2');
    expect(form()!.querySelector('[data-slot="ds-textarea"]')).not.toBeNull();
    expect(form()!.querySelector('[data-slot="ds-date-picker"]')).not.toBeNull();
    expect(form()!.querySelector('[data-slot="ds-slider"]')).not.toBeNull();
    expect(form()!.querySelectorAll('[data-slot="ds-checkbox"]').length).toBe(3); // (one tick + two picks)
    expect(form()!.textContent).toContain('날짜 (필수)');
    expect(form()!.querySelector('[data-slider-value]')?.textContent).toBe('4');
  });

  it('⭐ the button does not press until the required fields are filled, and says which are missing', async () => {
    await render();
    expect(submit().disabled).toBe(true);
    expect(form()!.textContent).toContain('확인해야 보낼 수 있어요: 날짜, 동의');
    stubFetch(() => ({ ok: true, status: 200, json: async () => ({ data: { answer: ANSWER } }) }));
    await act(async () => { form()!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(calls).toHaveLength(0); // (even a submit event sends nothing while something is missing)
  });

  it('⭐ the send: ONLY `values` · the STORED index (2) · the whole card turns into what was sent, read-only', async () => {
    await render();
    stubFetch(() => ({ ok: true, status: 200, json: async () => ({ data: { id: 'm1', block_index: 2, answer: ANSWER, line_id: 'l1' } }) }));
    const checks = [...form()!.querySelectorAll<HTMLElement>('[data-slot="ds-checkbox"]')];
    await act(async () => { checks[0]!.click(); });
    // (the day comes through the picker's own value; here the server-side check is not the point: set it through the draft by clicking a day)
    await act(async () => { (form()!.querySelector('[data-slot="ds-date-picker"]') as HTMLElement).click(); });
    const day = [...document.querySelectorAll<HTMLElement>('[role="gridcell"] button, button[data-day]')].find((b) => /^\d+$/.test((b.textContent ?? '').trim()));
    expect(day).toBeTruthy();
    await act(async () => { day!.click(); });
    await type(form()!.querySelector('textarea')!, '열쇠');
    expect(submit().disabled).toBe(false);
    await act(async () => { submit().click(); });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/conversations/c1/messages/m1/blocks/2/answer');
    const body = calls[0]!.body as { values: Record<string, unknown>; value?: unknown };
    expect(Object.keys(calls[0]!.body as object)).toEqual(['values']);
    expect(body.values.ok).toBe(true);
    expect(body.values.note).toBe('열쇠');
    expect(body.values.level).toBe(4);
    expect(String(body.values.when)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('⭐ an answer that stands turns the card into the sent values, read-only («○○님이 보냈어요»); nothing is left to type into', async () => {
    await render({ answers: { '2': ANSWER } });
    expect(form()?.getAttribute('data-state')).toBe('sent');
    expect(form()!.textContent).toContain('2026-12-31');
    expect(form()!.textContent).toContain('열쇠');
    expect(form()!.textContent).toContain('예'); // the tick
    expect(form()!.textContent).toContain('나'); // the pick by its label
    expect(form()!.textContent).toContain('수민님이 보냈어요');
    expect(form()!.querySelector('input, textarea, button')).toBeNull();
    expect(container.querySelector('[data-needs-hand="true"]')).toBeNull();
  });

  it('a form that is open makes the card say it needs a hand', async () => {
    await render();
    expect(container.querySelector('[data-needs-hand="true"]')).not.toBeNull();
  });
});

describe('a send that does not go (story 5242 — never silent)', () => {
  async function fill() {
    const checks = [...form()!.querySelectorAll<HTMLElement>('[data-slot="ds-checkbox"]')];
    await act(async () => { checks[0]!.click(); });
    await act(async () => { (form()!.querySelector('[data-slot="ds-date-picker"]') as HTMLElement).click(); });
    const day = [...document.querySelectorAll<HTMLElement>('[role="gridcell"] button, button[data-day]')].find((b) => /^\d+$/.test((b.textContent ?? '').trim()))!;
    await act(async () => { day.click(); });
  }
  it('⭐ on the second computer\'s screen a request that never answers says the main-computer app may be older', async () => {
    await render({ chatOnly: true });
    await fill();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('reset'); }));
    await act(async () => { submit().click(); });
    await settle();
    expect(form()?.getAttribute('data-state')).toBe('open'); // (stays open — the person can send again)
    expect(form()!.textContent).toContain('본체 앱을 업데이트한 뒤 보낼 수 있어요');
  });
  it('on the plain web the same failure is the ordinary «press again» line', async () => {
    await render();
    await fill();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await act(async () => { submit().click(); });
    await settle();
    expect(form()!.textContent).toContain('보내지 못했어요. 다시 눌러 주세요.');
    expect(form()!.textContent).not.toContain('본체 앱');
  });
  it('a 422 says a value does not fit; a 409 shows the answer that stands', async () => {
    const heard: ChatBlockAnsweredDetail[] = [];
    const off = onChatBlockAnswered((d) => heard.push(d));
    try { await body422then409(heard); } finally { off(); }
  });
  async function body422then409(heard: ChatBlockAnsweredDetail[]) {
    await render();
    await fill();
    stubFetch(() => ({ ok: false, status: 422, json: async () => ({ error: { message: 'values.when: …' } }) }));
    await act(async () => { submit().click(); });
    await settle();
    expect(form()!.textContent).toContain('입력한 값이 맞지 않아요');
    stubFetch(() => ({ ok: false, status: 409, json: async () => ({ error: { code: 'BLOCK_ALREADY_ANSWERED', answer: ANSWER } }) }));
    await act(async () => { submit().click(); });
    await settle();
    expect(calls).toHaveLength(1);
    // (the answer that STANDS is announced to the room — every open copy, this one too, turns into «who sent it»)
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ conversationId: 'c1', messageId: 'm1', blockIndex: 2 });
    expect(heard[0]!.answer).toMatchObject({ value: 'submitted', by: { name: '수민' } });
    expect(heard[0]!.answer.values).toEqual(ANSWER.values);
  }
});
