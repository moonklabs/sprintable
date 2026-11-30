// @vitest-environment jsdom
//
// story 5066 (K5a) — two small faces of the v2 blocks: the CODE block's copy button really copies (exactly the text sent · says so · a refusing browser leaves it as it was) and a STAT value that is one long unbroken word wraps instead of widening its cell.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { CodeBlockFace, StatBlockFace } from './v2-blocks';
import koMessages from '../../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });
const draw = async (node: React.ReactNode) => { await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>); }); };
const CODE = 'pnpm test\n<script>alert(1)</script>  two  spaces';

describe('CodeBlockFace — the copy button', () => {
  it('⭐copies the text exactly as sent and says «복사됨» (the code itself is drawn as plain text — no markup)', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await draw(<CodeBlockFace block={{ type: 'code', title: '터미널', text: CODE }} />);
    expect(container.querySelector('pre')!.textContent).toBe(CODE);
    expect(container.querySelector('script')).toBeNull();
    const btn = container.querySelector('button')!;
    await act(async () => { btn.click(); });
    expect(writeText).toHaveBeenCalledWith(CODE);
    expect(container.querySelector('[role="status"]')!.textContent).toBe('복사됨');
  });
  it('a browser that refuses leaves the button as it was (no «복사됨»)', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => { throw new Error('denied'); }) } });
    await draw(<CodeBlockFace block={{ type: 'code', text: 'x' }} />);
    await act(async () => { container.querySelector('button')!.click(); });
    expect(container.querySelector('[role="status"]')!.textContent).toBe('');
  });
});

describe('StatBlockFace — a long unbroken value wraps', () => {
  it('the value and the unit may break anywhere and the line may wrap (a 24-character value must not widen a phone cell)', async () => {
    await draw(<StatBlockFace block={{ type: 'stat', items: [{ label: '값', value: '123456789012345678901234', unit: 'unbrokenunitword' }] }} />);
    const dd = container.querySelector('dd')!;
    expect(dd.className).toContain('flex-wrap');
    const [value, unit] = Array.from(dd.querySelectorAll('span'));
    expect(value!.className).toContain('[overflow-wrap:anywhere]');
    expect(unit!.className).toContain('[overflow-wrap:anywhere]');
  });
});
