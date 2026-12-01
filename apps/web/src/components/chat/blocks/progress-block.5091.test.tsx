// @vitest-environment jsdom
//
// story 5091 (PO 12-01) — the row press of the progress card (the server's card and an agent's progress block alike) is 44 on a TOUCH screen only; with a mouse it keeps the drawn density. jsdom has no media queries, so the
// class tokens are read: `touch:min-h-ds-touch` is there and the bare `min-h-ds-touch` (a floor for every pointer) is not. The pixels are measured in Chromium by e2e/chat-progress-card.5091.layout.spec.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ProgressBlockFace } from './progress-block';
import koMessages from '../../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

describe('ProgressBlockFace row press (story 5091)', () => {
  it('an openable row is 44 high on touch only — `touch:min-h-ds-touch`, never the bare `min-h-ds-touch`', async () => {
    await act(async () => {
      root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ProgressBlockFace block={{ type: 'progress', title: '진행', items: [{ label: '장 하나', status: 'active', ref: { kind: 'story', ref: '00000000-0000-4000-8000-000000000011' } }] }} onOpen={() => {}} /></NextIntlClientProvider>);
    });
    const rowButton = container.querySelector('li button') as HTMLButtonElement;
    expect(rowButton, 'the row button').not.toBeNull();
    const tokens = rowButton.className.split(/\s+/);
    expect(tokens).toContain('touch:min-h-ds-touch');
    expect(tokens, 'a floor for every pointer').not.toContain('min-h-ds-touch');
  });
});
