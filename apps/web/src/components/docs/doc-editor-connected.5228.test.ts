// @vitest-environment jsdom
/**
 * story 5228 (PR 3) — the main computer's editor inside the second computer's window / a phone ("connected").
 *
 * Closed here:
 *  ① nothing a document already holds is lost: a document (Markdown AND HTML) with an image, a file, a story mention, a document embed, a link card… is opened, ONE character is typed, and what is saved still has every block
 *     (a block the window could not draw — the picture's address cannot be asked there — must not drop out when the text is saved);
 *  ② the four things whose routes are not rows of the window's table are not offered: no `#` story search, no upload from the slash menu, and a dropped / pasted file is taken but sent nowhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import { makeDocEditor, partsOf, PARTS_FIXTURE } from './doc-editor-roundtrip.fixture';
import { htmlToMarkdown, markdownToHtml } from './lib/content-converter';
import { buildSlashMenuCategories } from './extensions/slash-command';
import { registerDocIdProvider } from './extensions/image-upload';

const ASSET_IMG = '<img data-asset-id="a1b2c3d4-0000-4000-8000-0000000000aa" data-filename="shot.png" data-size="1024" data-mime-type="image/png" alt="화면">';
const MENTION = '<p>스토리 <a href="entity:story:11111111-2222-4333-8444-555555555555">S-12 로그인</a> 참고</p>';
const HTML_DOC = [PARTS_FIXTURE, ASSET_IMG, MENTION, '<p>끝 문단</p>'].join('\n');
const MD_DOC = [
  '# 제목',
  '',
  '본문 한 줄',
  '',
  ASSET_IMG,
  '',
  '<div data-type="fileAttachment" data-filename="report.pdf" data-size="2048" data-mime-type="application/pdf" data-asset-id="a1b2c3d4-0000-4000-8000-000000000001"></div>',
  '',
  '스토리 [S-12 로그인](entity:story:11111111-2222-4333-8444-555555555555) 참고',
  '',
  '<div data-type="embedBlock" data-url="https://example.com/"></div>',
  '',
  '끝 문단',
].join('\n');

let editor: Editor | null = null;
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
  (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null; // (jsdom has no layout: the drop finds no position and falls back to the caret)
});
afterEach(() => { editor?.destroy(); editor = null; vi.unstubAllGlobals(); });

const typeOneCharAtEnd = (e: Editor) => { e.chain().focus('end').insertContent('가').run(); };
const hasAll = (html: string, needles: string[]) => needles.filter((n) => !html.includes(n));

describe('① nothing is lost when one character is typed in the connected editor', () => {
  it('⭐HTML document: every part (embeds · files · columns · math · wiki link · code) + the picture + the story mention are still there after one typed character', () => {
    editor = makeDocEditor(HTML_DOC, { connected: true });
    const before = partsOf(editor.getHTML());
    typeOneCharAtEnd(editor);
    const html = editor.getHTML();
    expect(html).toContain('끝 문단가');
    expect(partsOf(html)).toEqual(before);
    expect(hasAll(html, ['data-asset-id="a1b2c3d4-0000-4000-8000-0000000000aa"', 'entity:story:11111111-2222-4333-8444-555555555555'])).toEqual([]);
  });

  it('⭐Markdown document: the picture · the file · the story mention · the link card are still in the saved Markdown after one typed character', () => {
    editor = makeDocEditor(markdownToHtml(MD_DOC), { connected: true });
    typeOneCharAtEnd(editor);
    const md = htmlToMarkdown(editor.getHTML());
    expect(md).toContain('끝 문단가');
    expect(hasAll(md, [
      'data-asset-id="a1b2c3d4-0000-4000-8000-0000000000aa"',
      'data-asset-id="a1b2c3d4-0000-4000-8000-000000000001"',
      'data-filename="report.pdf"',
      '(entity:story:11111111-2222-4333-8444-555555555555)',
      'data-url="https://example.com/"',
    ])).toEqual([]);
  });

  it('control: the connected editor saves the same text the main computer\'s editor does (nothing is added or dropped by the option)', () => {
    const a = makeDocEditor(markdownToHtml(MD_DOC), { connected: true });
    const b = makeDocEditor(markdownToHtml(MD_DOC));
    typeOneCharAtEnd(a); typeOneCharAtEnd(b);
    expect(htmlToMarkdown(a.getHTML())).toBe(htmlToMarkdown(b.getHTML()));
    a.destroy(); b.destroy();
  });
});

describe('② what the window cannot ask is not offered', () => {
  it('the `#` story search is not in the connected editor (it is in the main computer\'s)', () => {
    editor = makeDocEditor('<p>x</p>', { connected: true });
    expect(editor.extensionManager.extensions.map((x) => x.name)).not.toContain('storyMention');
    const main = makeDocEditor('<p>x</p>');
    expect(main.extensionManager.extensions.map((x) => x.name)).toContain('storyMention');
    main.destroy();
  });

  it('the slash menu has no picture / file upload in the connected editor (it has in the main computer\'s); the link card stays', async () => {
    const { createSlashCommandExtension } = await import('./extensions/slash-command');
    // every text the menu asks for is a string-like object (title · description · …), so that its filter can read it
    const deep = (): unknown => new Proxy(new String('x'), { get: (t, k) => { if (typeof k === 'symbol' || k in t) { const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; } return deep(); } });
    const strings = deep() as never;
    const ids = (cats: ReturnType<typeof buildSlashMenuCategories>) => cats.flatMap((c) => c.items.map((i) => i.id));
    expect(ids(buildSlashMenuCategories(strings))).toEqual(expect.arrayContaining(['image', 'file', 'embed']));
    const connectedExt = createSlashCommandExtension(strings, { connected: true });
    const mainExt = createSlashCommandExtension(strings);
    const listed = (ext: unknown) => {
      const items = (ext as { options: { suggestion: { items: (a: { query: string }) => { id: string }[] } } }).options.suggestion.items({ query: '' });
      return items.map((i) => i.id);
    };
    expect(listed(createSlashCommandExtension(strings, { connected: true }))).not.toContain('image');
    expect(listed(createSlashCommandExtension(strings, { connected: true }))).not.toContain('file');
    expect(listed(createSlashCommandExtension(strings, { connected: true }))).toContain('embed');
    expect(listed(createSlashCommandExtension(strings))).toEqual(expect.arrayContaining(['image', 'file', 'embed']));
  });

  it('⭐a dropped or pasted file is taken (the window must not navigate to it) and sent nowhere — in the main computer\'s editor the same drop IS uploaded', async () => {
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    const drop = () => {
      const ev = new Event('drop', { cancelable: true }) as Event & { dataTransfer?: unknown; clientX: number; clientY: number };
      Object.assign(ev, { dataTransfer: { files: [file] }, clientX: 0, clientY: 0 });
      return ev;
    };
    const paste = () => {
      const ev = new Event('paste', { cancelable: true });
      Object.assign(ev, { clipboardData: { items: [{ type: 'image/png', getAsFile: () => file }] } });
      return ev;
    };
    const run = (e: Editor, ev: Event, prop: 'handleDrop' | 'handlePaste') => {
      let taken = false;
      e.view.someProp(prop, ((f: (v: unknown, ev: Event) => boolean) => { if (f(e.view, ev)) taken = true; return undefined; }) as never);
      return { taken, prevented: ev.defaultPrevented };
    };
    editor = makeDocEditor('<p>x</p>', { connected: true });
    registerDocIdProvider(editor, () => 'doc-self'); // (as the editor component does: an upload WOULD run here if the option did not stop it)
    const fetchSpy = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(run(editor, drop(), 'handleDrop')).toEqual({ taken: true, prevented: true });
    expect(run(editor, paste(), 'handlePaste')).toEqual({ taken: true, prevented: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(editor.getHTML()).toBe('<p>x</p>');
    // control: the main computer's editor takes the same drop AND uploads it (a request is made)
    const main = makeDocEditor('<p>x</p>');
    registerDocIdProvider(main, () => 'doc-self');
    expect(run(main, drop(), 'handleDrop').taken).toBe(true);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    main.destroy();
  });
});
