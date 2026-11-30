// @vitest-environment jsdom
//
// story 5059 (B1) — «카드로 보이기»: a row of the `#` picker can be sent AS the room's card. No new road: the message is the object's reference token ALONE (the room draws a paragraph that is one reference as a card) sent by the
// ordinary send. The draft stays (minus the «#query»); a kind the catalogue cannot draw gets no such button; a failed send is the ordinary «전송 실패».
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatInput } from './chat-input';
import { canShowAsCard, cardMessageText, dropEntityTrigger } from './chat-input-show-as-card';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));

const ID = '0d6e953f-6d43-42c1-a87c-b023544497db';
let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false } as MediaQueryList));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('/api/entities/search')
    ? new Response(JSON.stringify({ data: [
      { entity_type: 'story', entity_id: ID, title: '카드로 볼 장', status: null },
      { entity_type: 'asset', entity_id: 'a1', title: '자산 하나', status: null },
    ] }))
    : new Response(JSON.stringify({ data: [] })))));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const textarea = () => container.querySelector('textarea[data-slot="textarea"]') as HTMLTextAreaElement;
const cardButtons = () => Array.from(container.querySelectorAll('[data-testid="entity-show-as-card"]')) as HTMLButtonElement[];
async function mount(onSend: (c: string) => Promise<void>) {
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" projectId="p1" onSend={onSend as never} /></NextIntlClientProvider>);
  });
}
async function type(value: string) {
  const el = textarea();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(el, value); el.selectionStart = value.length; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 260)); }); // (the search waits 200ms)
}

describe('chat-input-show-as-card (pure)', () => {
  it('the message is ONE reference token — the title escaped like the picker\'s own token', () => {
    expect(cardMessageText({ entity_type: 'story', entity_id: ID, title: 'a [b] (c)' })).toBe(`[a \\[b\\] \\(c\\)](entity:story:${ID})`);
  });
  it('only a kind the catalogue draws gets the action', () => {
    expect(canShowAsCard({ entity_type: 'story', entity_id: ID })).toBe(true);
    expect(canShowAsCard({ entity_type: 'asset', entity_id: ID })).toBe(false);
    expect(canShowAsCard({ entity_type: 'story', entity_id: 'not-a-uuid' })).toBe(false);
  });
  it('the «#query» goes and what was typed around it stays', () => {
    expect(dropEntityTrigger('보세요 #카드 이어서', 7)).toEqual({ text: '보세요  이어서', caretPos: 4 });
    expect(dropEntityTrigger('no trigger', 4)).toEqual({ text: 'no trigger', caretPos: 4 });
  });
});

describe('ChatInput — «카드로 보이기» (story 5059 B1)', () => {
  it('⭐ the button sends the reference token ALONE and keeps the rest of the draft', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    await mount(onSend);
    await type('먼저 쓴 말 #카드');
    expect(cardButtons()).toHaveLength(1); // the story row; the asset row (the catalogue does not draw it) has none
    await act(async () => { cardButtons()[0]!.click(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(`[카드로 볼 장](entity:story:${ID})`); // ONE token — nothing else (a paragraph that is one reference is drawn as a card)
    expect(textarea().value).toBe('먼저 쓴 말 '); // the draft stays, minus «#카드»
    expect(container.querySelector('[role="listbox"]')).toBeNull(); // the picker is closed
  });

  it('a failed send is the ordinary «전송 실패» — the draft is not touched', async () => {
    const onSend = vi.fn().mockRejectedValue(new Error('lost'));
    await mount(onSend);
    await type('말 #카드');
    await act(async () => { cardButtons()[0]!.click(); });
    expect(textarea().value).toBe('말 #카드');
    expect(container.textContent).toContain('메시지 전송에 실패했어요');
  });

  it('Shift+Enter on a row the person walked to with the arrows does the same', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    await mount(onSend);
    await type('#카드');
    await act(async () => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    await act(async () => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); });
    await act(async () => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })); });
    expect(onSend).toHaveBeenCalledWith(`[카드로 볼 장](entity:story:${ID})`);
  });

  it('a person who never walked to a row gets no surprise send from Shift+Enter (the ordinary key)', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    await mount(onSend);
    await type('#카드');
    await act(async () => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })); });
    expect(onSend).not.toHaveBeenCalled();
  });
});
