// @vitest-environment jsdom
//
// story 5081 — the press on an event card's button that the server REFUSES says why, in words a person reads. Before: the red line under the button was «HTTP 400» · «HTTP 403» (PO measurement 12-01 · dev e4 round) —
// the card could not tell which button was refused for which reason, and a dropped network showed the browser's own English «Failed to fetch».
// The rule: the server's sentence for a person (`error.user_message`, story #3615's contract — the server puts it in the request's language) is shown AS IT IS; a refusal that carries none is a sentence of our own
// («전송에 실패했어요…») with the number small after it; the server's diagnostic `message` (jsonschema's words · a developer sentence — story #3601) is never read; the line is an alert (a screen reader says it).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { EventBlockCard } from './event-block-card';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();

const TEMPLATE = {
  blocks: [
    { type: 'header' as const, text: '승인 요청 {{payload.name}}' },
    { type: 'actions' as const, actions: [{ label: '승인으로 올리기', action: 'publish' as const, definition_key: 'org.acme.approve' }] },
  ],
};
const PAYLOAD = { name: '가입 흐름', stage: 'review' };
const LABEL = '승인으로 올리기';

async function draw(locale: 'ko' | 'en' = 'ko') {
  useDashboardContextMock.mockReturnValue({ currentMemberType: 'human', role: 'admin', orgId: 'org-1', currentTeamMemberId: 'member-1' });
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul">
        <EventBlockCard template={TEMPLATE as never} payload={PAYLOAD} />
      </NextIntlClientProvider>,
    );
  });
}
const button = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(LABEL)) as HTMLButtonElement | undefined;
async function press() { await act(async () => { button()!.click(); }); await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }
const alertLine = () => container.querySelector('[role="alert"]');
/** the server's refusal the way the global error handler sends it: `error` with the code · the diagnostic `message` · and (when the server has put it in words) `user_message` */
const refusal = (status: number, error: Record<string, unknown>) => ({ ok: false, status, json: async () => ({ data: null, error, meta: null }) });

beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

describe('EventBlockCard — a refused press says why (story 5081)', () => {
  const CASES: [string, number, Record<string, unknown>, string][] = [
    ['400 invalid_payload — which field and why', 400, { code: 'invalid_payload', message: 'payload가 payload_schema를 위반합니다(1건)', errors: ["'x' does not match '^[a-z]+$'"], user_message: 'stage 칸의 값이 이 이벤트가 받는 꼴과 맞지 않아요' }, 'stage 칸의 값이 이 이벤트가 받는 꼴과 맞지 않아요'],
    ['403 action_auth_denied — who may press', 403, { code: 'action_auth_denied', message: '이 이벤트(org.acme.approve)는 [\'owner\'] role만 허용합니다.', user_message: '이 단추는 소유자 역할만 누를 수 있어요' }, '이 단추는 소유자 역할만 누를 수 있어요'],
    ['404 event_definition_unavailable — the event is gone or off', 404, { code: 'event_definition_unavailable', message: '이 이벤트(org.acme.approve)는 없거나 꺼져 있어요', user_message: '이 이벤트(org.acme.approve)는 없거나 꺼져 있어요' }, '이 이벤트(org.acme.approve)는 없거나 꺼져 있어요'],
  ];
  for (const [name, status, error, sentence] of CASES) {
    it(`⭐${name}: the line under the button is the server's sentence, exactly — no «HTTP», no number, no diagnostic`, async () => {
      fetchMock.mockResolvedValue(refusal(status, error));
      await draw();
      await press();
      const line = alertLine();
      expect(line?.textContent).toBe(sentence);
      expect(line?.textContent).not.toContain('HTTP');
      expect(line?.textContent).not.toContain(String(status));
      expect(line?.textContent).not.toContain('payload_schema');
      expect(button()).not.toBeUndefined(); // (the button stays: it can be pressed again — the behaviour is as it was)
    });
  }

  it('⭐a refusal with NO sentence for a person (a code the server has not put in words · only the diagnostic `message`) is a sentence of our own with the number small after it — never «HTTP 500» alone, never the diagnostic', async () => {
    fetchMock.mockResolvedValue(refusal(500, { code: 'INTERNAL_ERROR', message: 'Internal server error: relation "x" does not exist' }));
    await draw();
    await press();
    const line = alertLine()!;
    expect(line.textContent).toContain(koMessages.chats.eventActionPublishFailed);
    expect(line.textContent).toContain(koMessages.chats.eventActionStatusCode.replace('{status}', '500'));
    expect(line.textContent).not.toContain('HTTP');
    expect(line.textContent).not.toContain('Internal server error');
    expect(line.textContent).not.toContain('relation');
    // (the number is the small part: its own element, after the sentence)
    expect(line.querySelector('span')?.textContent).toBe(koMessages.chats.eventActionStatusCode.replace('{status}', '500'));
    expect(line.firstChild?.textContent).toBe(koMessages.chats.eventActionPublishFailed);
  });

  it('⭐an answer that is not JSON at all (a gateway page) is the same: our sentence + the number', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); } });
    await draw();
    await press();
    expect(alertLine()?.textContent).toContain(koMessages.chats.eventActionPublishFailed);
    expect(alertLine()?.textContent).toContain('502');
    expect(alertLine()?.textContent).not.toContain('Unexpected token');
  });

  it('⭐the network down (the request never left): our sentence only — the browser\'s English «Failed to fetch» never reaches the screen, and there is no number to show', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await draw();
    await press();
    expect(alertLine()?.textContent).toBe(koMessages.chats.eventActionPublishFailed);
    expect(alertLine()?.querySelector('span')).toBeNull();
  });

  it('⭐in English the card shows the server\'s English sentence as it is · and our own English sentence + number when it has none', async () => {
    fetchMock.mockResolvedValueOnce(refusal(400, { code: 'invalid_payload', message: 'payload violates payload_schema', user_message: "The value of 'stage' doesn't match what this event accepts" }));
    await draw('en');
    await press();
    expect(alertLine()?.textContent).toBe("The value of 'stage' doesn't match what this event accepts");
    fetchMock.mockResolvedValueOnce(refusal(500, { code: 'INTERNAL_ERROR', message: 'boom' }));
    await press();
    expect(alertLine()?.textContent).toContain(enMessages.chats.eventActionPublishFailed);
    expect(alertLine()?.textContent).toContain(enMessages.chats.eventActionStatusCode.replace('{status}', '500'));
  });

  it('⭐the line is an alert (a screen reader says it) and goes away on the next press that goes through', async () => {
    fetchMock.mockResolvedValueOnce(refusal(403, { code: 'action_auth_denied', message: 'x', user_message: '이 단추는 사람만 누를 수 있어요' })).mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({}) });
    await draw();
    await press();
    expect(alertLine()?.getAttribute('aria-live')).toBe('assertive');
    await press();
    expect(alertLine()).toBeNull();
    expect(container.textContent).toContain(koMessages.chats.eventActionPublished);
  });
});
