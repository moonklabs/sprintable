// @vitest-environment jsdom
//
// story 5067 (K1b) — an organization's event card is drawn by the chat blocks' own card (`BlockCard` · the design system's Card), not by a shell of its own — and the press on its buttons is STILL what it
// was: it PUBLISHES a new event (`POST /api/events/publish` with the definition key + the card's payload), once per card after it went through, again after a failure, never when the viewer may not. Pinned here so the
// move of the look cannot move the behaviour (the organizations' flow — «publish → the recipe's next stage» — is built on that press).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { EventBlockCard } from './event-block-card';
import koMessages from '../../../messages/ko.json';

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();

const TEMPLATE = {
  blocks: [
    { type: 'header' as const, text: '승인 요청 {{payload.name}}' },
    { type: 'text' as const, text: '확인해 주세요' },
    { type: 'fields' as const, fields: [{ label: '대상', value: '{{payload.name}}' }, { label: '단계', value: '검토' }] },
    { type: 'actions' as const, actions: [
      { label: '승인으로 올리기', action: 'publish' as const, definition_key: 'org.acme.approve' },
      { label: '반려로 올리기', action: 'publish' as const, definition_key: 'org.acme.reject', auth: { human_only: true } },
      { label: '관리자만', action: 'publish' as const, definition_key: 'org.acme.admin_only', auth: { role: ['admin'] } },
    ] },
  ],
};
const PAYLOAD = { name: '가입 흐름', stage: 'review' };

async function draw(viewer: { currentMemberType: 'human' | 'agent'; role: string }, template: { blocks: unknown[] } = TEMPLATE) {
  useDashboardContextMock.mockReturnValue({ ...viewer, orgId: 'org-1', currentTeamMemberId: 'member-1' });
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <EventBlockCard template={template as never} payload={PAYLOAD} />
      </NextIntlClientProvider>,
    );
  });
}
const button = (label: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(label)) as HTMLButtonElement | undefined;
async function press(label: string) { await act(async () => { button(label)!.click(); }); await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }
const ok = () => ({ ok: true, status: 201, json: async () => ({}) });

beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

describe('EventBlockCard — drawn by the chat blocks\' card (story 5067)', () => {
  it('⭐the card is the blocks\' card: its head is the card head, its fields the card\'s label/value grid — and the values are filled in', async () => {
    await draw({ currentMemberType: 'human', role: 'admin' });
    const card = container.querySelector('[data-block-card]');
    expect(card, 'drawn as a BlockCard').not.toBeNull();
    expect(card!.querySelector('header h3')?.textContent).toBe('승인 요청 가입 흐름');
    expect(card!.querySelector('dl')?.textContent).toContain('가입 흐름');
    expect(card!.textContent).toContain('확인해 주세요');
    expect(container.innerHTML).not.toContain('rounded-tl-sm'); // (the old shell's message-tail corner)
  });

  it('⭐the card head is the FIRST header of the template wherever it stands (codex 11-30) — a later header stays a bold line in the body', async () => {
    await draw({ currentMemberType: 'human', role: 'admin' }, { blocks: [
      { type: 'text', text: '먼저 나온 글' },
      { type: 'header', text: '뒤에 선 머리' },
      { type: 'header', text: '또 다른 머리' },
      { type: 'fields', fields: [{ label: '대상', value: '값' }] },
    ] });
    const card = container.querySelector('[data-block-card]')!;
    expect(card.querySelectorAll('header h3')).toHaveLength(1);
    expect(card.querySelector('header h3')?.textContent).toBe('뒤에 선 머리');
    expect(card.querySelector('header')!.nextElementSibling?.textContent).toContain('먼저 나온 글'); // (the words come after the head: the head is on top)
    expect(card.textContent).toContain('또 다른 머리');
    expect(card.querySelectorAll('h3')).toHaveLength(1);
  });

  it('⭐the words keep their emphasis (PO 11-30): a bold run is bold (700 — the card body is Medium 500, a 600 run is not seen) and an inline code run is code (mono class · its own ground)', async () => {
    await draw({ currentMemberType: 'human', role: 'admin' }, { blocks: [{ type: 'text', text: '넘길까요? **검토 단계** 와 `rule-7`' }] });
    const strong = container.querySelector('[data-block-card] p strong')!;
    const code = container.querySelector('[data-block-card] p code')!;
    expect(strong.textContent).toBe('검토 단계');
    expect(strong.className).toContain('font-bold');
    expect(code.textContent).toBe('rule-7');
    expect(code.className).toContain('font-mono');
    expect(code.className).toContain('bg-muted');
  });

  it('⭐a long unbroken field label may wrap (codex 11-30: it was clipped at phone width)', async () => {
    await draw({ currentMemberType: 'human', role: 'admin' }, { blocks: [{ type: 'fields', fields: [{ label: 'A'.repeat(80), value: 'v' }] }] });
    expect(container.querySelector('[data-block-card] dt')!.className).toContain('[overflow-wrap:anywhere]');
  });

  it('⭐no shell of its own is left anywhere in the chat components (the old constant · its class string)', () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    const offenders = files.filter((f) => /EVENT_CARD_SHELL|EVENT_CARD_HEADER|rounded-xl rounded-tl-sm border border-ds-line bg-ds-surface px-3\.5/.test(readFileSync(path.join(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('EventBlockCard — the press still publishes (story 5067 · the behaviour the look move must not move)', () => {
  it('⭐a press posts the definition key + the card\'s payload to the publish route — then the button gives way to the «published» line, and the other buttons stay', async () => {
    fetchMock.mockResolvedValue(ok());
    await draw({ currentMemberType: 'human', role: 'admin' });
    await press('승인으로 올리기');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('/api/events/publish');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ definition_key: 'org.acme.approve', payload: PAYLOAD });
    expect(button('승인으로 올리기')).toBeUndefined(); // (it cannot be pressed twice: it is the «published» line now)
    expect(container.textContent).toContain(koMessages.chats.eventActionPublished);
    expect(button('반려로 올리기')).not.toBeUndefined(); // (each button is its own press)
  });

  it('⭐while one press is in flight the button is shut — a second click posts nothing', async () => {
    let release: (v: unknown) => void = () => {};
    fetchMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    await draw({ currentMemberType: 'human', role: 'admin' });
    await act(async () => { button('승인으로 올리기')!.click(); });
    expect(button('승인으로 올리기')!.disabled).toBe(true);
    await act(async () => { button('승인으로 올리기')!.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { release(ok()); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain(koMessages.chats.eventActionPublished);
  });

  it('⭐a refusal says so in an alert and the button stays — a second press publishes again', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: { code: 'ACTION_AUTH_DENIED' } }) }).mockResolvedValueOnce(ok());
    await draw({ currentMemberType: 'human', role: 'admin' });
    await press('승인으로 올리기');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('403');
    expect(button('승인으로 올리기')).not.toBeUndefined();
    await press('승인으로 올리기');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain(koMessages.chats.eventActionPublished);
  });

  it('⭐a viewer the action is not for sees the button shut with the reason beside it — and a click publishes nothing (people-only for an agent · a role the viewer lacks)', async () => {
    await draw({ currentMemberType: 'agent', role: 'member' });
    for (const label of ['반려로 올리기', '관리자만']) {
      expect(button(label)!.disabled, label).toBe(true);
      await act(async () => { button(label)!.click(); });
    }
    expect(container.textContent).toContain(koMessages.chats.eventActionUnauthorized);
    for (const label of ['반려로 올리기', '관리자만']) { // (codex 11-30: the reason is TIED to the shut button — a `title` alone is not read on touch)
      const reason = document.getElementById(button(label)!.getAttribute('aria-describedby') ?? '');
      expect(reason?.textContent, label).toBe(koMessages.chats.eventActionUnauthorized);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    // (dev 11-30, 390: the ds Button is `shrink-0`, so a long shut label BESIDE its reason ran out of the card and was cut — the shut button and its reason stand in a COLUMN and the button may not outgrow the card)
    for (const label of ['반려로 올리기', '관리자만']) {
      expect(button(label)!.parentElement!.className, label).toContain('flex-col');
      expect(button(label)!.className, label).toContain('max-w-full');
    }
    expect(button('승인으로 올리기')!.disabled).toBe(false); // (the open one stays open)
  });
});
