// @vitest-environment jsdom
//
// story 5064 (K4 mockup review) — «빈 띠 0»: a card whose head is all that is left (every other block fell away — e.g. a template drawn with only its required variables) is the head ALONE:
// no empty body band under it and no rule under the head. With something below the head (a body block or a foot line) both are drawn as before.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { BlockCard } from './block-card';
import type { ChatBlockV2 } from './block-types';
import koMessages from '../../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });
const draw = async (blocks: ChatBlockV2[], frame?: Parameters<typeof BlockCard>[0]['frame']) => { await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><BlockCard blocks={blocks} frame={frame} /></NextIntlClientProvider>); }); };
const HEAD = { type: 'header', text: 'v1.2 릴리스' } as ChatBlockV2;
const bodyBand = () => container.querySelector('[data-block-card] > div.p-3');
const headRule = () => container.querySelector('header')!.className.includes('border-b');

describe('BlockCard — no empty band', () => {
  it('⭐a head alone is the head alone: no body band · no rule under the head', async () => {
    await draw([HEAD]);
    expect(container.querySelector('header')!.textContent).toContain('v1.2 릴리스');
    expect(bodyBand()).toBeNull();
    expect(headRule()).toBe(false);
  });
  it('a head with a body block keeps its body band and the rule under the head', async () => {
    await draw([HEAD, { type: 'text', text: '이유: 고객 요청이 가장 많았어요' } as ChatBlockV2]);
    expect(bodyBand()).not.toBeNull();
    expect(bodyBand()!.textContent).toContain('이유');
    expect(headRule()).toBe(true);
  });
  it('a head with only a foot line (the last `context`) has no body band and ONE rule between head and foot (the foot\'s own — not doubled)', async () => {
    await draw([HEAD, { type: 'context', text: '작은 글' } as ChatBlockV2]);
    expect(bodyBand()).toBeNull();
    expect(headRule()).toBe(false);
    expect(container.querySelector('footer')!.className).toContain('border-t');
    expect(container.querySelector('footer')!.textContent).toContain('작은 글');
  });
  it('a head with only the frame foot (who · when) is the same: no band, one rule (the foot\'s)', async () => {
    await draw([HEAD], { foot: <span>수정됨</span> });
    expect(bodyBand()).toBeNull();
    expect(headRule()).toBe(false);
    expect(container.querySelector('footer')!.className).toContain('border-t');
    expect(container.querySelector('footer')!.textContent).toContain('수정됨');
  });
  it('unchanged behaviour, pinned: a card with no blocks at all still draws its (empty) body band — only a HEAD standing alone skips it', async () => {
    await draw([]);
    expect(container.querySelector('header')).toBeNull();
    expect(bodyBand()).not.toBeNull();
  });
  it('a card with no head still draws its body (the body band is only skipped when a head stands alone)', async () => {
    await draw([{ type: 'text', text: '머리 없는 글' } as ChatBlockV2]);
    expect(container.querySelector('header')).toBeNull();
    expect(bodyBand()!.textContent).toContain('머리 없는 글');
  });
});
