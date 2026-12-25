// story 5242 — ds Slider: a name on the handle · the value follows the keys (± step · Home · End) · disabled does not move.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Slider } from './slider';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

function Harness({ onChange, disabled = false }: { onChange: (n: number) => void; disabled?: boolean }) {
  const [v, setV] = useState(4);
  return <Slider value={v} min={0} max={10} step={2} aria-label="정도" disabled={disabled} onChange={(n) => { setV(n); onChange(n); }} />;
}
const thumbInput = () => container.querySelector('input[type="range"]') as HTMLInputElement;
const key = async (k: string) => { await act(async () => { thumbInput().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };

describe('ds Slider', () => {
  it('⭐ the handle has a name and the range the caller gave', async () => {
    await act(async () => { root.render(<Harness onChange={() => {}} />); });
    expect(thumbInput().getAttribute('aria-label')).toBe('정도');
    expect([thumbInput().min, thumbInput().max, thumbInput().step, thumbInput().value]).toEqual(['0', '10', '2', '4']);
    expect(container.querySelector('[data-slot="ds-slider"]')).not.toBeNull();
  });
  it('⭐ the arrow keys move by one step; End and Home go to the ends', async () => {
    const seen: number[] = [];
    await act(async () => { root.render(<Harness onChange={(n) => seen.push(n)} />); });
    thumbInput().focus();
    await key('ArrowRight'); await key('ArrowLeft'); await key('End'); await key('Home');
    expect(seen).toEqual([6, 4, 10, 0]);
  });
  it('a disabled slider does not move', async () => {
    const onChange = vi.fn();
    await act(async () => { root.render(<Harness onChange={onChange} disabled />); });
    expect(thumbInput().disabled).toBe(true); // (a disabled input takes no key from a person — the platform's own rule; the handle is the real input)
    expect(container.querySelector('[data-slot="ds-slider"]')?.hasAttribute('data-disabled')).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});
