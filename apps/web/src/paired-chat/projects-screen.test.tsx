// @vitest-environment jsdom
//
// story 5228 (③) — the PROJECTS screen of a second computer / a phone (`PairedProjects`): the list the main computer already gives (`{id, name, slug, description}`), one press opens that project's stories inside the cell.
// Every request must be a row of the allow table (contracts/wp-gateway-allow-v1.json, read here as the judge); the list reads only.
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ko from '../../messages/ko.json';
import en from '../../messages/en.json';

vi.mock('next/navigation', () => import('./shims/navigation'));
vi.mock('next/link', () => import('./shims/link'));
vi.mock('next/image', () => import('./shims/image'));

import { ToastProvider } from '@/components/ui/toast';
import { SidebarProvider } from '@/components/ui/sidebar';
import { PairedProjects } from './projects-screen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { method: string; path: string; query: string[]; active: boolean }
const table = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[]; app_rows: Row[] };
const carried = (method: string, url: string): boolean => {
  const u = new URL(url, 'http://x');
  return [...table.allow, ...table.app_rows].some((r) => r.active && r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(u.pathname) && [...u.searchParams.keys()].every((k) => r.query.includes(k)));
};

const P1 = '33333333-3333-4333-8333-333333333333';
const P2 = '33333333-3333-4333-8333-333333333334';
const WORDS = '이 프로젝트가 하는 일을 한 줄로 적은 글';
const PROJECTS = [{ id: P1, name: '첫 프로젝트', slug: 'first', description: WORDS }, { id: P2, name: '둘째 프로젝트', slug: 'second', description: null }, { id: 'not-a-uuid', name: '깨진', slug: 'x', description: 'a row without a real id' }];

let asked: { method: string; url: string }[];
let answer: () => Response;
let container: HTMLDivElement;
let root: Root;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  asked = []; answer = () => json({ data: PROJECTS });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? 'GET').toUpperCase();
    asked.push({ method, url });
    const p = url.split('?')[0]!;
    if (method === 'GET' && p === '/api/projects') return answer();
    if (method === 'GET' && p === '/api/stories') return json({ data: [{ id: '77777777-7777-4777-8777-777777777771', title: '그 프로젝트의 스토리', status: 'backlog', story_number: 3 }], meta: { hasMore: false, nextCursor: null } });
    return json({ error: { code: 'refused' } }, 502);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const show = async (projectId: string | null, lang: 'ko' | 'en' = 'ko') => {
  await act(async () => { root.render(<NextIntlClientProvider locale={lang} messages={lang === 'ko' ? ko : en}><ToastProvider><SidebarProvider open={false}><PairedProjects projectId={projectId} projectName={null} /></SidebarProvider></ToastProvider></NextIntlClientProvider>); });
  await settle();
};
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const rows = () => [...document.querySelectorAll('[data-testid="paired-projects-row"]')] as HTMLElement[];
const notCarried = () => [...new Set(asked.filter((a) => !carried(a.method, a.url)).map((a) => `${a.method} ${a.url}`))];

describe('the projects screen', () => {
  it('⭐ lists the person\'s projects by name (a row without a real id is left out), marks the connected one, and asks for nothing outside the table', async () => {
    await show(P1);
    expect(rows().map((r) => r.textContent)).toEqual([`첫 프로젝트${WORDS}지금 연결된`, '둘째 프로젝트']);
    expect(document.querySelectorAll('[data-testid="paired-projects-current"]')).toHaveLength(1);
    expect(rows().every((r) => r.tagName === 'BUTTON' && r.getAttribute('type') === 'button' && r.getAttribute('data-slot') === 'ds-list-row')).toBe(true);
    expect(rows().every((r) => !r.hasAttribute('role') && !r.hasAttribute('tabindex'))).toBe(true); // (the button takes the keyboard itself: no hand-made role · tab stop · key handler)
    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual(['GET /api/projects']);
    expect(notCarried()).toEqual([]);
  });

  it('⭐ (story 5237) the words of a project are the second line of ITS row (ds ListRow subtitle) — a project with none, or with only blanks, or with a non-text value draws no second line, and never takes another project\'s words', async () => {
    answer = () => json({ data: [{ id: P1, name: '첫 프로젝트', slug: 'first', description: WORDS }, { id: P2, name: '둘째 프로젝트', slug: 'second', description: '   ' }, { id: '33333333-3333-4333-8333-333333333335', name: '셋째', slug: 'third', description: 7 }, { id: '33333333-3333-4333-8333-333333333336', name: '넷째', slug: 'fourth' }] });
    await show(P1);
    const second = (r: HTMLElement) => r.querySelector('[data-slot="ds-list-row-subtitle"]')?.textContent ?? null;
    expect(rows().map((r) => [r.querySelector('div > div')?.textContent, second(r)])).toEqual([['첫 프로젝트', WORDS], ['둘째 프로젝트', null], ['셋째', null], ['넷째', null]]);
    expect(notCarried()).toEqual([]);
  });

  it('⭐ a press opens the stories of THAT project inside the cell, and «목록으로» comes back to the list', async () => {
    await show(P1);
    await act(async () => { rows()[1]!.click(); }); await settle();
    expect(q('paired-projects-open')).not.toBeNull();
    expect(document.body.textContent).toContain('그 프로젝트의 스토리');
    const stories = asked.filter((a) => a.url.startsWith('/api/stories?')).map((a) => new URL(a.url, 'http://x').searchParams.get('project_id'));
    expect(stories).toEqual([P2]);
    await act(async () => { q('paired-projects-back')!.click(); }); await settle();
    expect(q('paired-projects')).not.toBeNull();
    expect(notCarried()).toEqual([]);
  });

  it('a failed list says so and asks again on the button; no project at all says so', async () => {
    answer = () => json({ error: 'x' }, 502);
    await show(P1);
    expect(q('paired-projects-failed')).not.toBeNull();
    answer = () => json({ data: [] });
    await act(async () => { (q('paired-projects-failed')!.querySelector('button') as HTMLButtonElement).click(); }); await settle();
    expect(q('paired-projects-empty')).not.toBeNull();
  });

  it('the list and the opening of a project only read (the one write — a story\'s status — is the stories screen\'s own, asked for by a person in it)', async () => {
    await show(P1);
    await act(async () => { rows()[0]!.click(); }); await settle();
    expect(asked.every((a) => a.method === 'GET')).toBe(true);
    expect(notCarried()).toEqual([]);
  });

  it('the words follow the language of the window', async () => {
    await show(P1, 'en');
    expect(q('paired-projects-current')?.textContent).toBe('Connected');
  });
});
