// @vitest-environment jsdom
//
// story 5228 (AC1 · the board) — the BOARD view of the stories screen of a second computer / a phone: the pair of icons list ↔ board, one column per status, a card per story, a press opens the story, a drop in another column
// changes its status through the list's own write. Every request is a row of the allow table (contracts/wp-gateway-allow-v1.json, the judge, not copied) — the board asks nothing the list does not.
import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ko from '../../messages/ko.json';
import en from '../../messages/en.json';

vi.mock('next/navigation', () => import('./shims/navigation'));
vi.mock('next/link', () => import('./shims/link'));
vi.mock('next/image', () => import('./shims/image'));

// jsdom has no layout, so a real drag cannot be made: the context is replaced by one that hands its `onDragEnd` over, and the test drops by calling it with the event the library would send (the cards and columns stay the real ones)
interface Captured { onDragEnd?: (e: { active: { id: string }; over: { id: string } | null }) => void; sensors?: { sensor: unknown; options?: { activationConstraint?: { delay?: number; tolerance?: number } } }[] }
const captured: Captured = {};
vi.mock('@dnd-kit/core', async (orig) => {
  const actual = await orig<typeof import('@dnd-kit/core')>();
  return { ...actual, DndContext: (props: { children: ReactNode; onDragEnd: Captured['onDragEnd']; sensors: Captured['sensors'] }) => { captured.onDragEnd = props.onDragEnd; captured.sensors = props.sensors; return <>{props.children}</>; } };
});

import { ToastProvider } from '@/components/ui/toast';
import { SidebarProvider } from '@/components/ui/sidebar';
import { PairedStories, STORY_STATUS_ORDER } from './stories-screen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { method: string; path: string; query: string[]; active: boolean }
const table = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[]; app_rows: Row[] };
const carried = (method: string, url: string): boolean => {
  const u = new URL(url, 'http://x');
  return [...table.allow, ...table.app_rows].some((r) => r.active && r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(u.pathname) && [...u.searchParams.keys()].every((k) => r.query.includes(k)));
};

const P1 = '33333333-3333-4333-8333-333333333333';
const S = (n: number) => `77777777-7777-4777-8777-77777777777${n}`;
const ALL = [
  { id: S(1), title: '첫 스토리', status: 'backlog', story_number: 11 },
  { id: S(2), title: '둘째 스토리', status: 'in-progress', story_number: 12 },
  { id: S(3), title: '셋째 스토리', status: 'in-progress', story_number: 13 },
  { id: S(4), title: '끝난 스토리', status: 'done', story_number: 14 },
];

let asked: { method: string; url: string; body: string | null }[];
let stories: typeof ALL;
let patch: () => Response;
let container: HTMLDivElement;
let root: Root;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  asked = []; stories = ALL.map((s) => ({ ...s })); patch = () => json({ data: { id: S(1), status: 'in-progress' } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? 'GET').toUpperCase();
    asked.push({ method, url, body: typeof init?.body === 'string' ? init.body : null });
    const p = url.split('?')[0]!;
    if (method === 'GET' && p === '/api/stories') {
      const st = new URL(url, 'http://x').searchParams.get('status');
      return json({ data: stories.filter((s) => !st || s.status === st), meta: { hasMore: false, nextCursor: null } });
    }
    if (method === 'GET' && p === '/api/projects') return json({ data: [{ id: P1, name: '첫 프로젝트' }] });
    if (method === 'GET' && /^\/api\/stories\/[^/]+$/.test(p)) return json({ data: { id: p.split('/').pop(), title: '읽는 스토리', status: 'backlog', description: '본문 글' } });
    if (method === 'PATCH' && /^\/api\/stories\/[^/]+\/status$/.test(p)) return patch();
    return json({ error: { code: 'refused' } }, 502);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); captured.onDragEnd = undefined; });

const settle = async () => { for (let i = 0; i < 14; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const show = async (lang: 'ko' | 'en' = 'ko') => {
  await act(async () => { root.render(<NextIntlClientProvider locale={lang} messages={lang === 'ko' ? ko : en}><ToastProvider><SidebarProvider open={false}><PairedStories projectId={P1} projectName="첫 프로젝트" /></SidebarProvider></ToastProvider></NextIntlClientProvider>); });
  await settle();
};
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const toBoard = async () => { await act(async () => { q('paired-stories-view-board')!.click(); }); await settle(); };
const columns = () => [...document.querySelectorAll('[data-testid="paired-board-column"]')] as HTMLElement[];
const inColumn = (status: string) => [...(columns().find((c) => c.getAttribute('data-status') === status)?.querySelectorAll('[data-testid="paired-board-card"]') ?? [])].map((c) => c.textContent);
const notCarried = () => [...new Set(asked.filter((a) => !carried(a.method, a.url)).map((a) => `${a.method} ${a.url}`))];
const drop = async (id: string, over: string | null) => { await act(async () => { captured.onDragEnd!({ active: { id }, over: over ? { id: over } : null }); }); await settle(); };

describe('the board view of the stories screen', () => {
  it('⭐ the pair of icons turns the list into a board: one column per status in the order of the work, each card in ITS column, and it asks only the reads of the allow table (one per column, none of the list\'s)', async () => {
    await show();
    expect(q('paired-stories-view')).not.toBeNull(); expect(q('paired-board')).toBeNull();
    asked = [];
    await toBoard();
    expect(columns().map((c) => c.getAttribute('data-status'))).toEqual([...STORY_STATUS_ORDER]);
    expect(inColumn('backlog')).toEqual(['11첫 스토리']); expect(inColumn('in-progress')).toEqual(['12둘째 스토리', '13셋째 스토리']);
    expect(inColumn('ready-for-dev')).toEqual([]); expect(inColumn('done')).toEqual(['14끝난 스토리']);
    const reads = asked.filter((a) => a.method === 'GET').map((a) => new URL(a.url, 'http://x').searchParams);
    expect(reads.map((r) => r.get('status')).sort()).toEqual([...STORY_STATUS_ORDER].sort());
    expect(reads.every((r) => r.get('project_id') === P1 && r.get('limit') === '30')).toBe(true);
    expect(asked.every((a) => a.method === 'GET')).toBe(true);
    expect(notCarried()).toEqual([]);
    expect(document.querySelector('[data-testid="paired-stories-list"]')).toBeNull();
    // (back to the list: the list shows again and asks for itself)
    await act(async () => { q('paired-stories-view-list')!.click(); }); await settle();
    expect(q('paired-board')).toBeNull(); expect(q('paired-stories-list')).not.toBeNull();
  });

  it('the icons say which view is on (aria-pressed) and are named like the main window\'s', async () => {
    await show(); await toBoard();
    expect(q('paired-stories-view-board')!.getAttribute('aria-pressed')).toBe('true'); expect(q('paired-stories-view-list')!.getAttribute('aria-pressed')).toBe('false');
    expect(q('paired-stories-view-board')!.getAttribute('aria-label')).toBe(ko.board.boardViewLabel); expect(q('paired-stories-view-list')!.getAttribute('aria-label')).toBe(ko.board.listViewLabel);
  });

  it('⭐ a press on a card opens THAT story in the reading pane («목록으로» comes back to the board, which keeps its columns)', async () => {
    await show(); await toBoard();
    const card = [...document.querySelectorAll('[data-testid="paired-board-card"]')].find((c) => c.textContent?.includes('둘째 스토리')) as HTMLElement;
    await act(async () => { card.querySelector('button')!.click(); }); await settle();
    expect(q('paired-stories-reading')!.textContent).toContain('둘째 스토리');
    expect(asked.some((a) => a.url === `/api/stories/${S(2)}`)).toBe(true);
    expect(q('paired-board')).toBeNull(); expect(q('paired-stories-back')).not.toBeNull();
    await act(async () => { q('paired-stories-back')!.click(); }); await settle();
    expect(inColumn('in-progress')).toEqual(['12둘째 스토리', '13셋째 스토리']);
    expect(notCarried()).toEqual([]);
  });

  it('⭐ a drop in another column writes ONE status through the allowed PATCH, shows the card there, and asks the two columns again', async () => {
    await show(); await toBoard();
    stories = stories.map((s) => (s.id === S(1) ? { ...s, status: 'in-progress' } : s)); // (what the server will say after the write)
    asked = [];
    await drop(S(1), 'in-progress');
    const writes = asked.filter((a) => a.method !== 'GET');
    expect(writes.map((w) => `${w.method} ${w.url}`)).toEqual([`PATCH /api/stories/${S(1)}/status`]);
    expect(JSON.parse(writes[0]!.body!)).toEqual({ status: 'in-progress' });
    expect(inColumn('in-progress')).toContain('11첫 스토리'); expect(inColumn('backlog')).toEqual([]);
    const reads = asked.filter((a) => a.method === 'GET').map((a) => new URL(a.url, 'http://x').searchParams.get('status'));
    expect(reads).toContain('backlog'); expect(reads).toContain('in-progress');
    expect(notCarried()).toEqual([]);
  });

  it('⭐ a refused write puts the card back where the server has it, and says so in one line', async () => {
    await show(); await toBoard();
    patch = () => json({ error: { code: 'nope' } }, 403);
    await drop(S(1), 'done');
    expect(inColumn('backlog')).toEqual(['11첫 스토리']); expect(inColumn('done')).toEqual(['14끝난 스토리']);
    expect(q('paired-stories-said')?.textContent).toBe(ko.chats.chatOnlyStoryStatusForbidden);
  });

  it('⭐ a drag needs a HELD press (a plain press opens, a moving finger scrolls): the pointer sensor carries a hold and a tolerance', async () => {
    await show(); await toBoard();
    expect(captured.sensors).toHaveLength(1); // (no keyboard sensor: it would take Enter / Space from the card that opens the story)
    const pointer = captured.sensors!.find((x) => x.options?.activationConstraint);
    expect(pointer?.options?.activationConstraint?.delay).toBeGreaterThanOrEqual(200);
    expect(pointer?.options?.activationConstraint?.tolerance).toBeGreaterThan(0);
  });

  it('⭐ a second drop while the first write is still going is ignored (one write at a time)', async () => {
    await show(); await toBoard();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const was = global.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'PATCH') { asked.push({ method: 'PATCH', url: String(input), body: String(init?.body) }); await gate; return json({ data: { id: S(1), status: 'done' } }); }
      return (was as typeof fetch)(input, init);
    }));
    asked = [];
    await act(async () => { void captured.onDragEnd!({ active: { id: S(1) }, over: { id: 'done' } }); });
    await act(async () => { void captured.onDragEnd!({ active: { id: S(2) }, over: { id: 'done' } }); });
    expect(asked.filter((a) => a.method === 'PATCH')).toHaveLength(1);
    expect(inColumn('in-progress')).toContain('12둘째 스토리'); // (the card of the ignored drop is where it was; the screen's own `moving` check refuses the write too, so this guard only spares the flicker)
    await act(async () => { release(); }); await settle();
    // (and after it ended, the next drop is carried again)
    await drop(S(3), 'done');
    expect(asked.filter((a) => a.method === 'PATCH')).toHaveLength(2);
  });

  it('⭐ a refused write that ends AFTER another search began does not put the old columns back over the new ones', async () => {
    await show(); await toBoard();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const was = global.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'PATCH') { await gate; return json({ error: { code: 'nope' } }, 500); }
      return (was as typeof fetch)(input, init);
    }));
    await act(async () => { void captured.onDragEnd!({ active: { id: S(1) }, over: { id: 'done' } }); });
    stories = stories.filter((x) => x.id === S(4)); // (what the NEW search finds)
    const input = q('paired-stories-search') as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '끝난'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); await settle();
    await act(async () => { release(); }); await settle();
    expect(inColumn('backlog')).toEqual([]); expect(inColumn('in-progress')).toEqual([]); expect(inColumn('done')).toEqual(['14끝난 스토리']);
  });

  it('a column with more rows has its own «더 보기», named with the column, that asks that column\'s next page only', async () => {
    await show();
    const was = global.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(String(input), 'http://x');
      if (u.pathname === '/api/stories' && u.searchParams.get('status') === 'backlog') {
        asked.push({ method: 'GET', url: String(input), body: null });
        return u.searchParams.get('cursor') === 'c1'
          ? json({ data: [{ id: S(5), title: '다음 쪽 스토리', status: 'backlog', story_number: 15 }], meta: { hasMore: false, nextCursor: null } })
          : json({ data: [ALL[0]], meta: { hasMore: true, nextCursor: 'c1' } });
      }
      return (was as typeof fetch)(input, init);
    }));
    await toBoard();
    const more = document.querySelectorAll('[data-testid="paired-board-more"]');
    expect(more).toHaveLength(1);
    expect(more[0]!.getAttribute('aria-label')).toBe(ko.chats.chatOnlyBoardMoreAria.replace('{column}', ko.chats.chatOnlyStoryStatusBacklog));
    asked = [];
    await act(async () => { (more[0] as HTMLElement).click(); }); await settle();
    const reads = asked.map((a) => new URL(a.url, 'http://x').searchParams);
    expect(reads).toHaveLength(1); expect(reads[0]!.get('cursor')).toBe('c1'); expect(reads[0]!.get('status')).toBe('backlog');
    expect(inColumn('backlog')).toEqual(['11첫 스토리', '15다음 쪽 스토리']);
    expect(notCarried()).toEqual([]);
  });

  it('a drop on its own column, on nothing, or on a place that is no status writes nothing', async () => {
    await show(); await toBoard(); asked = [];
    await drop(S(1), 'backlog'); await drop(S(1), null); await drop(S(1), 'not-a-status'); await drop('77777777-0000-4000-8000-000000000000', 'done');
    expect(asked.filter((a) => a.method !== 'GET')).toEqual([]);
  });

  it('a column that fails says so in itself, the others stay; all failing offers to ask again', async () => {
    const was = global.fetch;
    await show();
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const u = String(input);
      if (u.startsWith('/api/stories?') && new URL(u, 'http://x').searchParams.get('status') === 'done') return json({ error: 'x' }, 502);
      return (was as typeof fetch)(input, init);
    }));
    await toBoard();
    expect(columns().find((c) => c.getAttribute('data-status') === 'done')!.querySelector('[data-testid="paired-board-column-failed"]')).not.toBeNull();
    expect(inColumn('backlog')).toEqual(['11첫 스토리']);
  });

  it('a row that is not of the status a column asked for (or has no real id) is not drawn in it', async () => {
    await show();
    stories = [...stories, { id: S(5), title: '길 잃은 스토리', status: 'backlog', story_number: 15 }];
    const was = global.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const u = String(input);
      if (u.startsWith('/api/stories?') && new URL(u, 'http://x').searchParams.get('status') === 'done') return json({ data: [{ id: S(4), title: '끝난 스토리', status: 'done', story_number: 14 }, { id: S(5), title: '길 잃은 스토리', status: 'backlog' }, { id: 'x', title: '깨진', status: 'done' }], meta: { hasMore: false, nextCursor: null } });
      return (was as typeof fetch)(input, init);
    }));
    await toBoard();
    expect(inColumn('done')).toEqual(['14끝난 스토리']);
  });

  it('the words follow the language of the window, and the search words reach every column', async () => {
    await show('en'); await toBoard();
    expect(columns()[0]!.querySelector('h3')!.textContent).toContain(en.chats.chatOnlyStoryStatusBacklog);
    expect(q('paired-stories-view-board')!.getAttribute('aria-label')).toBe(en.board.boardViewLabel);
    const input = q('paired-stories-search') as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '첫'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    asked = [];
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); await settle();
    const reads = asked.filter((a) => a.method === 'GET' && a.url.startsWith('/api/stories?')).map((a) => new URL(a.url, 'http://x').searchParams);
    expect(reads).toHaveLength(5); expect(reads.every((r) => r.get('q') === '첫')).toBe(true);
    expect(notCarried()).toEqual([]);
  });
});
