// @vitest-environment jsdom
/**
 * story 5228 (PR 3) — `DocEditor` itself, mounted with a REAL tiptap editor (the view needs no layout here), in the second computer's window and on the main computer:
 *  · it builds its extensions with `connected` ONLY inside the connected window (so the `#` story search and the upload hooks are not there);
 *  · the gutter «+» (insert picture / file) and the file-drag overlay are not drawn in the connected window, and are on the main computer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import type { Editor } from '@tiptap/core';
import koMessages from '../../../messages/ko.json';
import { ChatOnlyScreenProvider } from '@/lib/chat-only-screen';

const hold = vi.hoisted(() => ({ editor: null as unknown, opts: [] as { connected?: boolean }[] }));
vi.mock('@tiptap/react', async (orig) => ({
  ...(await orig<typeof import('@tiptap/react')>()),
  useEditor: () => hold.editor,
  EditorContent: () => <div data-testid="editor-content-stub" />,
}));
vi.mock('@tiptap/react/menus', () => ({ BubbleMenu: () => null }));
vi.mock('./doc-editor-extensions', async (orig) => {
  const real = await orig<typeof import('./doc-editor-extensions')>();
  return { ...real, createDocEditorExtensions: (o: Parameters<typeof real.createDocEditorExtensions>[0]) => { hold.opts.push({ connected: o.connected }); return real.createDocEditorExtensions(o); } };
});

const { DocEditor } = await import('./doc-editor');
const { makeDocEditor } = await import('./doc-editor-roundtrip.fixture');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABELS = {
  contentFormat: 'Format', markdown: 'Markdown', preview: 'Preview', save: 'Save', toolbar: 'Toolbar',
  placeholder: 'Write something…', h1: 'H1', h2: 'H2', bold: 'Bold', italic: 'Italic', bullet: 'Bullet',
  quote: 'Quote', code: 'Code', link: 'Link', autosave: 'Autosave', undo: 'Undo', redo: 'Redo',
};

let container: HTMLDivElement;
let root: Root;
let editor: Editor;
beforeEach(() => {
  editor = makeDocEditor('<p>hello</p>');
  hold.opts.length = 0; // (only what the DocEditor component itself builds is counted)
  (editor.view as unknown as { coordsAtPos: () => { top: number; bottom: number; left: number; right: number } }).coordsAtPos = () => ({ top: 12, bottom: 30, left: 0, right: 0 }); // (jsdom has no layout: the caret line is «found» at 12)
  hold.editor = editor;
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); editor.destroy(); });

const draw = async (connected: boolean) => {
  const el = <DocEditor value="hello" contentFormat="markdown" onChange={() => {}} labels={LABELS} />;
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{connected ? <ChatOnlyScreenProvider>{el}</ChatOnlyScreenProvider> : el}</NextIntlClientProvider>); });
  await act(async () => { editor.commands.focus('end'); });
};
const plus = () => container.querySelector('[aria-label="삽입 메뉴 열기"]');
const dragFiles = async () => {
  const wrapper = container.querySelector('.tiptap-editor-wrapper') as HTMLElement;
  const ev = new Event('dragenter', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { types: ['Files'] } });
  await act(async () => { wrapper.dispatchEvent(ev); });
  return container.querySelector('[data-testid="doc-editor-drop-overlay"]');
};

describe('DocEditor in the connected window', () => {
  it('⭐builds its extensions with `connected` inside the connected window, and without it on the main computer', async () => {
    await draw(true);
    expect(hold.opts.length).toBeGreaterThan(0);
    expect(hold.opts.every((o) => o.connected === true)).toBe(true);
    await act(async () => { root.unmount(); }); root = createRoot(container); hold.opts.length = 0;
    await draw(false);
    expect(hold.opts.length).toBeGreaterThan(0);
    expect(hold.opts.every((o) => !o.connected)).toBe(true);
  });

  it('⭐the gutter «+» (insert picture / file) is not drawn in the connected window; it is on the main computer (control)', async () => {
    await draw(false);
    expect(plus()).not.toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await draw(true);
    expect(plus()).toBeNull();
  });

  it('⭐dragging a file over the editor draws no «drop here» overlay in the connected window; it does on the main computer (control)', async () => {
    await draw(false);
    expect(await dragFiles()).not.toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await draw(true);
    expect(await dragFiles()).toBeNull();
  });
});
