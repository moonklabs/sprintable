// @vitest-environment jsdom
//
// story 5228 (search) — the search of a second computer / a phone: one box that finds documents and stories of a project. Every request is a row of the allow table (contracts/wp-gateway-allow-v1.json, read
// here as the judge); a result opens in the screen of its kind; the wide window has the icon in its icon bar (and ⌘K), a phone has it in the head of the two screens that have a list.
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ko from '../../messages/ko.json';

vi.mock('next/navigation', () => import('./shims/navigation'));
vi.mock('next/link', () => import('./shims/link'));
vi.mock('next/image', () => import('./shims/image'));

import { ToastProvider } from '@/components/ui/toast';
import { PairedChatApp, Screens, type PairedMe } from './app';
import { PAIRED_SCREENS } from './screens';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { method: string; path: string; query: string[]; active: boolean }
const table = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[]; app_rows: Row[] };
const carried = (method: string, url: string): boolean => {
  const u = new URL(url, 'http://x');
  return [...table.allow, ...table.app_rows].some((r) => r.active && r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(u.pathname) && [...u.searchParams.keys()].every((k) => r.query.includes(k)));
};

const P1 = '33333333-3333-4333-8333-333333333333';
const P2 = '33333333-3333-4333-8333-333333333334';
const ME: PairedMe = { id: '11111111-1111-4111-8111-111111111111', org_id: '22222222-2222-4222-8222-222222222222', project_id: P1, project_name: '첫 프로젝트', name: '나', role: 'member' };
const DOC = '99999999-9999-4999-8999-999999999991';
const FOLDER = '99999999-9999-4999-8999-999999999992';
const STORY = '77777777-7777-4777-8777-777777777771';

let asked: { method: string; url: string }[];
let me: PairedMe;
let answers: Record<string, (url: string) => Response>;
let container: HTMLDivElement;
let root: Root;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
class Stream { onopen = null; onmessage = null; onerror = null; readyState = 1; constructor(url: string) { asked.push({ method: 'GET', url: url.replace(/^https?:\/\/[^/]+/, '') }); } addEventListener() {} removeEventListener() {} close() {} }

const found = () => {
  answers['/api/docs'] = () => json({ data: [{ id: DOC, title: '계획 문서', slug: 'plan' }, { id: FOLDER, title: '계획 폴더', slug: 'dir', is_folder: true }], meta: { hasMore: false, nextCursor: null } });
  answers['/api/stories'] = () => json({ data: [{ id: STORY, title: '계획 스토리', status: 'backlog', story_number: 21 }], meta: { hasMore: false, nextCursor: null } });
};

beforeEach(() => {
  asked = []; answers = {}; me = ME;
  vi.stubGlobal('EventSource', Stream);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? 'GET').toUpperCase();
    asked.push({ method, url });
    const p = url.split('?')[0]!;
    if (p === '/api/me') return json({ data: me });
    if (p === '/api/conversations') return json({ data: [], meta: { total: 0 } });
    if (p === '/api/projects') return json({ data: [{ id: P1, name: '첫 프로젝트' }, { id: P2, name: '둘째 프로젝트' }] });
    if (p === '/api/docs/preview') return json({ data: { id: DOC, title: '계획 문서', slug: 'plan', projectId: new URL(url, 'http://x').searchParams.get('q') === DOC ? P2 : P1, orgSlug: 'o', projectSlug: 'p' } });
    if (answers[p]) return answers[p]!(url);
    if (p === `/api/stories/${STORY}`) return json({ data: { id: STORY, title: '계획 스토리', status: 'backlog', description: '스토리 본문' } });
    return json({ error: { code: 'refused' } }, 502);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); window.matchMedia = mediaBefore; });

const mediaBefore = window.matchMedia;
const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const waitFor300 = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 420)); }); await settle(); };
const open = async () => { window.history.replaceState(null, '', '/chats'); await act(async () => { root.render(<PairedChatApp locale="ko" messages={ko} onMe={() => {}} />); }); await settle(); };
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const all = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)] as HTMLElement[];
const notCarried = () => [...new Set(asked.filter((a) => !carried(a.method, a.url)).map((a) => `${a.method} ${a.url}`))];
const type = async (value: string) => {
  const input = q('paired-search-input') as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await waitFor300();
};
const railSearch = () => document.querySelector('[data-testid="nav-rail"] [data-rail-item="search"]') as HTMLElement | null;
const openWide = async () => { await open(); await act(async () => { railSearch()!.click(); }); await settle(); };
const searchReads = () => asked.filter((a) => a.method === 'GET' && (a.url.startsWith('/api/docs?') || a.url.startsWith('/api/stories?'))).map((a) => ({ path: a.url.split('?')[0]!, p: new URL(a.url, 'http://x').searchParams }));

describe('the search of the connected window', () => {
  it('⭐ the icon bar has the web\'s own search icon; it opens the box, which finds documents AND stories of the project — only rows of the allow table, five of each at most, a folder is not a result', async () => {
    found(); await open();
    expect(railSearch()).not.toBeNull();
    await act(async () => { railSearch()!.click(); }); await settle();
    expect(q('paired-search')).not.toBeNull();
    asked = [];
    await type('계획');
    const reads = searchReads();
    expect(reads.map((r) => r.path).sort()).toEqual(['/api/docs', '/api/stories']);
    expect(reads.every((r) => r.p.get('project_id') === P1 && r.p.get('q') === '계획' && r.p.get('limit') === '5')).toBe(true);
    expect(all('paired-search-doc').map((e) => e.textContent)).toEqual(['계획 문서']);
    expect(all('paired-search-story')).toHaveLength(1); expect(all('paired-search-story')[0]!.textContent).toContain('계획 스토리'); expect(all('paired-search-story')[0]!.textContent).toContain('21');
    expect(asked.every((a) => a.method === 'GET')).toBe(true);
    expect(notCarried()).toEqual([]);
  });

  it('⭐ a result document opens in the documents screen (its reading pane), a result story in the stories screen — the box closes', async () => {
    found(); await openWide(); await type('계획');
    asked = [];
    await act(async () => { (q('paired-search-doc') as HTMLElement).click(); }); await settle();
    expect(q('paired-search')).toBeNull();
    expect(q('paired-docs-reading')).not.toBeNull();
    expect(asked.some((a) => a.url === `/api/docs/preview?q=${DOC}`)).toBe(true);
    await act(async () => { railSearch()!.click(); }); await settle(); await type('계획');
    asked = [];
    await act(async () => { (q('paired-search-story') as HTMLElement).click(); }); await settle();
    expect(q('paired-stories-reading')!.textContent).toContain('계획 스토리');
    expect(asked.some((a) => a.url === `/api/stories/${STORY}`)).toBe(true);
    expect(notCarried()).toEqual([]);
  });

  it('nothing found says so; a failed search says so and asks again on the press', async () => {
    await openWide(); await type('없는');
    expect(q('paired-search-failed')).not.toBeNull(); // (no answer prepared: the stub refuses)
    answers['/api/docs'] = () => json({ data: [], meta: { hasMore: false, nextCursor: null } });
    answers['/api/stories'] = () => json({ data: [], meta: { hasMore: false, nextCursor: null } });
    asked = [];
    await act(async () => { (q('paired-search-failed')!.querySelector('button') as HTMLElement).click(); }); await waitFor300();
    expect(searchReads()).toHaveLength(2);
    expect(q('paired-search-none')).not.toBeNull(); expect(q('paired-search-failed')).toBeNull();
  });

  it('an empty box asks nothing; closing and opening again starts empty', async () => {
    found(); await openWide();
    await type('  ');
    expect(searchReads()).toEqual([]);
    await type('계획');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle();
    await act(async () => { railSearch()!.click(); }); await settle();
    expect((q('paired-search-input') as HTMLInputElement).value).toBe('');
    expect(all('paired-search-doc')).toEqual([]);
  });

  it('⌘K and Ctrl+K open it', async () => {
    found(); await open();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })); }); await settle();
    expect(q('paired-search')).not.toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })); }); await settle();
    expect(q('paired-search')).not.toBeNull();
  });

  it('⭐ ⌘K is not taken out of a field the person types in (the documents\' editor has Ctrl+K for a link), and is not taken again while the box is open', async () => {
    found(); await open();
    const field = document.createElement('input'); document.body.appendChild(field);
    const fromField = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { field.dispatchEvent(fromField); }); await settle();
    expect(q('paired-search')).toBeNull(); expect(fromField.defaultPrevented).toBe(false);
    const edit = document.createElement('div'); edit.setAttribute('contenteditable', 'true'); document.body.appendChild(edit);
    const fromEditor = new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { edit.dispatchEvent(fromEditor); }); await settle();
    expect(q('paired-search')).toBeNull(); expect(fromEditor.defaultPrevented).toBe(false);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })); }); await settle();
    expect(q('paired-search')).not.toBeNull();
    const again = new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { document.dispatchEvent(again); }); await settle();
    expect(again.defaultPrevented).toBe(false);
  });

  it('⭐ a whole-organization pairing whose project list fails says so (not «no projects») and asks again on the press', async () => {
    me = { ...ME, project_id: null, project_name: null };
    found();
    const was = global.fetch; let fail = true;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => (String(input) === '/api/projects' && fail ? json({ error: { code: 'refused' } }, 502) : (was as typeof fetch)(input, init))));
    await openWide();
    expect(q('paired-search-projects-failed')).not.toBeNull(); expect(q('paired-search-no-projects')).toBeNull();
    fail = false;
    await act(async () => { (q('paired-search-projects-failed')!.querySelector('button') as HTMLElement).click(); }); await settle();
    expect(q('paired-search-projects-failed')).toBeNull();
    await type('계획');
    expect(all('paired-search-doc')).toHaveLength(1);
  });

  it('a project id that is not a real id is never searched', async () => {
    me = { ...ME, project_id: 'not-a-uuid' };
    found(); await openWide(); asked = [];
    await type('계획');
    expect(searchReads()).toEqual([]);
  });

  it('⭐ a pairing of the whole organization asks for the person\'s own projects, searches the one chosen, and a result of ANOTHER project opens the screen on that project', async () => {
    me = { ...ME, project_id: null, project_name: null };
    found(); await openWide();
    expect(asked.some((a) => a.url === '/api/projects')).toBe(true);
    const select = q('paired-search-project') as HTMLSelectElement;
    expect(select.value).toBe(P1);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, P2); select.dispatchEvent(new Event('change', { bubbles: true })); }); await settle();
    asked = [];
    await type('계획');
    expect(searchReads().every((r) => r.p.get('project_id') === P2)).toBe(true);
    await act(async () => { (q('paired-search-story') as HTMLElement).click(); }); await settle();
    expect(q('paired-stories-reading')!.textContent).toContain('계획 스토리');
    expect(asked.some((a) => a.url.startsWith('/api/stories?') && new URL(a.url, 'http://x').searchParams.get('project_id') === P2)).toBe(true);
    // (and a document of that project: the documents screen moves to the project, then opens it)
    await act(async () => { railSearch()!.click(); }); await settle(); await type('계획');
    asked = [];
    await act(async () => { (q('paired-search-doc') as HTMLElement).click(); }); await settle();
    expect((q('paired-docs-project') as HTMLSelectElement).value).toBe(P2);
    expect(q('paired-docs-reading')!.textContent).toContain('계획 문서');
    expect(asked.some((a) => a.url === `/api/docs/preview?q=${DOC}`)).toBe(true);
    expect(notCarried()).toEqual([]);
  });

  it('a phone has no icon bar: the icon is in the head of the documents and the stories screens, and opens the same box', async () => {
    window.matchMedia = ((query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
    found(); await open();
    expect(railSearch()).toBeNull();
    for (const id of ['docs', 'stories']) {
      await act(async () => { ([...document.querySelectorAll('[data-testid="paired-screen-bar"] [role="tab"]')].find((c) => c.textContent === (id === 'docs' ? '문서' : '일감')) as HTMLElement).click(); }); await settle();
      const icon = q('paired-search-open');
      expect(icon, id).not.toBeNull();
      await act(async () => { icon!.click(); }); await settle();
      expect(q('paired-search')).not.toBeNull();
      await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle();
      expect(q('paired-search')).toBeNull();
    }
  });

  it('a window with neither the documents nor the stories screen has no search (no icon, no ⌘K)', async () => {
    window.history.replaceState(null, '', '/chats');
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ToastProvider><Screens me={ME} screens={PAIRED_SCREENS.filter((s) => s.id === 'chats' || s.id === 'agents')} /></ToastProvider></NextIntlClientProvider>); });
    await settle();
    expect(railSearch()).toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })); }); await settle();
    expect(q('paired-search')).toBeNull();
  });
});
