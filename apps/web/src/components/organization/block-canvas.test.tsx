// @vitest-environment jsdom
//
// story 5074 (K4b) slice (a) — the block canvas's hands work for a model that is NOT the card builder's `BuilderModel`: a block here is `{ id, text }`, nothing more. (The card builder's own tests — card-template-builder.test.tsx — still guard the exact
// behaviour 6143 / 6145 shipped; this file is the proof that nothing in block-canvas.tsx depends on what a block is made of, so a second builder can stand on it.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { BlockCanvasDnd, BlockFrame, BlockList, LeaveDialog, PaletteItem, useBlockHands } from './block-canvas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const T = koMessages.cardTemplates;
interface Mini { blocks: { id: string; text: string }[] }
const saved = vi.fn(async () => {});
const cancelled = vi.fn();
const navigated = vi.fn();

function MiniBuilder({ initial, guard }: { initial: Mini; guard?: boolean }) {
  const [m, setM] = useState<Mini>(initial);
  const hands = useBlockHands<Mini>({
    model: m, onChange: setM, save: saved, onCancel: cancelled, onNavigate: navigated, guard,
    ops: {
      remove: (x, id) => ({ blocks: x.blocks.filter((b) => b.id !== id) }),
      insert: (x, b, i) => { const blocks = [...x.blocks]; blocks.splice(Math.max(0, Math.min(i, blocks.length)), 0, b); return { blocks }; },
      drop: (x) => x, // (a drop is judged by the model's own rule — not exercised here)
    },
  });
  return (
    <div>
      <LeaveDialog hands={hands} />
      <button type="button" onClick={hands.requestCancel}>취소하기</button>
      <BlockCanvasDnd hands={hands}>
        <PaletteItem dragId="palette:x" label="새 블록" hint="설명" icon="add" onAdd={() => setM({ blocks: [...m.blocks, { id: `n${m.blocks.length}`, text: '' }] })} />
        <BlockList hands={hands} ids={m.blocks.map((b) => b.id)}>
          {m.blocks.map((b, i) => (
            <BlockFrame key={b.id} id={b.id} index={i} last={i === m.blocks.length - 1} flagged={false} name={`블록 ${b.id}`} icon="code"
              onMove={() => {}} onMoveEdge={() => {}} onRemove={(viaKey) => hands.removeById(b.id, viaKey)}>
              <input aria-label={`글 ${b.id}`} value={b.text} onChange={(e) => setM({ blocks: m.blocks.map((x) => (x.id === b.id ? { ...x, text: e.target.value } : x)) })} />
            </BlockFrame>
          ))}
        </BlockList>
      </BlockCanvasDnd>
    </div>
  );
}

let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); saved.mockClear(); cancelled.mockClear(); navigated.mockClear(); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });
async function draw(initial: Mini, guard?: boolean) {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><MiniBuilder initial={initial} guard={guard} /></NextIntlClientProvider>); });
}
const ids = () => [...container.querySelectorAll('[data-block-id]')].map((e) => e.getAttribute('data-block-id'));
const press = (el: Element | Window, key: string, init: KeyboardEventInit = {}) => { const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }); act(() => { (el as EventTarget).dispatchEvent(ev); }); return ev; };
const frame = (i: number) => container.querySelector(`[data-testid="builder-block-${i}"]`) as HTMLElement;
const THREE: Mini = { blocks: [{ id: 'a', text: '가' }, { id: 'b', text: '나' }, { id: 'c', text: '다' }] };

describe('block canvas — a model of its own', () => {
  it('⭐Delete on a frame removes it (the neighbour takes the focus) · ⌘Z puts it back in its place · the take-back line shows only while there is something to take back', async () => {
    await draw(THREE);
    act(() => { frame(1).focus(); });
    press(frame(1), 'Delete');
    expect(ids()).toEqual(['a', 'c']);
    expect(container.querySelector('[data-testid="builder-removed"]')).not.toBeNull();
    expect((document.activeElement as HTMLElement).getAttribute('data-block-id')).toBe('c');
    const back = press(window, 'z', { ctrlKey: true });
    expect(back.defaultPrevented).toBe(true);
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(container.querySelector('[data-testid="builder-removed"]')).toBeNull();
  });

  it('⭐⌘S calls the save the screen handed in · a text field keeps its own ⌘Z', async () => {
    await draw(THREE);
    expect(press(window, 's', { metaKey: true }).defaultPrevented).toBe(true);
    expect(saved).toHaveBeenCalledTimes(1);
    act(() => { frame(0).focus(); });
    press(frame(0), 'Delete');
    const inField = press(container.querySelector('input') as HTMLElement, 'z', { metaKey: true });
    expect(inField.defaultPrevented).toBe(false);
    expect(ids()).toEqual(['b', 'c']);
  });

  it('⭐cancel asks only after an edit (the same question as the card builder) · «나가기» calls onCancel', async () => {
    await draw(THREE);
    await act(async () => { (container.querySelector('button') as HTMLButtonElement).click(); });
    expect(cancelled).toHaveBeenCalledTimes(1);
    cancelled.mockClear();
    const input = container.querySelector('input') as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '고침'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (container.querySelector('button') as HTMLButtonElement).click(); });
    expect(cancelled).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(T.leaveTitle);
    const leave = [...document.body.querySelectorAll('button')].find((b) => b.textContent === T.leaveConfirm) as HTMLButtonElement;
    await act(async () => { leave.click(); });
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it('⭐a right click inside a text field is the field\'s own (no block menu) · on the frame it opens the block menu', async () => {
    await draw(THREE);
    const inField = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 });
    act(() => { container.querySelector('input')!.dispatchEvent(inField); });
    expect(inField.defaultPrevented).toBe(false);
    expect(document.body.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
    const onFrame = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 });
    await act(async () => { frame(0).firstElementChild!.dispatchEvent(onFrame); });
    expect(document.body.querySelectorAll('[role="menuitem"]').length).toBe(5);
  });
});

describe('block canvas — inside a dialog (guard off): the page\'s own guards stay out of the way', () => {
  it('⭐with guard off a change asks nothing: ⌘S does not save · closing the tab is not stopped · an in-app link is not caught · the cancel button just cancels — and the removed block can still be taken back', async () => {
    await draw(THREE, false);
    const input = container.querySelector('input[aria-label="글 a"]') as HTMLInputElement;
    await act(async () => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(input, '가!'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { press(window, 's', { ctrlKey: true }); });
    expect(saved).not.toHaveBeenCalled();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    const a = document.createElement('a'); a.href = '/somewhere-else'; container.appendChild(a);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(navigated).not.toHaveBeenCalled();
    await act(async () => { (Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '취소하기') as HTMLButtonElement).click(); });
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(T.leaveTitle);
    // the take-back still works
    await act(async () => { frame(1).focus(); press(frame(1), 'Delete'); });
    expect(ids()).toEqual(['a', 'c']);
    await act(async () => { press(window, 'z', { ctrlKey: true }); });
    expect(ids()).toEqual(['a', 'b', 'c']);
  });
});
