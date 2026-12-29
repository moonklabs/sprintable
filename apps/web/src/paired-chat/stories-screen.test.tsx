// @vitest-environment jsdom
//
// story 5228 (③) — the STORIES screen of a second computer / a phone (`PairedStories`). Every request it makes must be a row of the allow table (contracts/wp-gateway-allow-v1.json, read here as the judge, not copied):
// the list, the filter, the search, the reading view, the project list, and its ONE write — the status of a story.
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
import { PairedStories, STORY_STATUS_ORDER } from './stories-screen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { method: string; path: string; query: string[]; active: boolean }
const table = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[]; app_rows: Row[] };
const carried = (method: string, url: string): boolean => {
  const u = new URL(url, 'http://x');
  return [...table.allow, ...table.app_rows].some((r) => r.active && r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(u.pathname) && [...u.searchParams.keys()].every((k) => r.query.includes(k)));
};

const P1 = '33333333-3333-4333-8333-333333333333';
const P2 = '33333333-3333-4333-8333-333333333334';
const S1 = '77777777-7777-4777-8777-777777777771';
const S2 = '77777777-7777-4777-8777-777777777772';
const STORIES = [
  { id: S1, title: '첫 스토리', status: 'backlog', story_number: 11 },
  { id: S2, title: '둘째 스토리', status: 'in-progress', story_number: 12 },
];

let asked: { method: string; url: string; body: string | null }[];
let answers: Record<string, (url: string, init?: RequestInit) => Response | Promise<Response>>;
let container: HTMLDivElement;
let root: Root;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  asked = []; answers = {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? 'GET').toUpperCase();
    asked.push({ method, url, body: typeof init?.body === 'string' ? init.body : null });
    const p = url.split('?')[0]!;
    if (answers[`${method} ${p}`]) return answers[`${method} ${p}`]!(url, init);
    if (method === 'GET' && p === '/api/stories') return json({ data: STORIES, meta: { hasMore: false, nextCursor: null } });
    if (method === 'GET' && p === '/api/projects') return json({ data: [{ id: P1, name: '첫 프로젝트' }, { id: P2, name: '둘째 프로젝트' }] });
    if (method === 'GET' && /^\/api\/stories\/[^/]+$/.test(p)) return json({ data: { id: p.split('/').pop(), title: '읽는 스토리', status: 'backlog', description: '본문 글' } });
    if (method === 'PATCH' && /^\/api\/stories\/[^/]+\/status$/.test(p)) return json({ data: { id: p.split('/')[3], status: 'done' } });
    return json({ error: { code: 'refused' } }, 502);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const show = async (projectId: string | null, projectName: string | null, lang: 'ko' | 'en' = 'ko') => {
  await act(async () => { root.render(<NextIntlClientProvider locale={lang} messages={lang === 'ko' ? ko : en}><ToastProvider><SidebarProvider open={false}><PairedStories projectId={projectId} projectName={projectName} /></SidebarProvider></ToastProvider></NextIntlClientProvider>); });
  await settle();
};
const text = () => document.body.textContent ?? '';
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const rows = () => [...document.querySelectorAll('[data-testid="paired-stories-row"]')] as HTMLElement[];
const notCarried = () => [...new Set(asked.filter((a) => !carried(a.method, a.url)).map((a) => `${a.method} ${a.url}`))];
const pick = async (el: HTMLSelectElement, value: string) => {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
};
const listAsks = () => asked.filter((a) => a.method === 'GET' && a.url.startsWith('/api/stories?')).map((a) => new URL(a.url, 'http://x').searchParams);

describe('the stories screen of a bound project', () => {
  it('⭐ lists the stories of the project (number · title · status in words), and every request is a row of the table', async () => {
    await show(P1, '첫 프로젝트');
    expect(rows().map((r) => r.textContent)).toEqual(['첫 스토리11대기', '둘째 스토리12진행 중']);
    expect(q('paired-stories-project')?.textContent).toBe('첫 프로젝트');
    expect(listAsks()[0]!.get('project_id')).toBe(P1); expect(listAsks()[0]!.get('limit')).toBe('30');
    expect(notCarried()).toEqual([]);
  });

  it('the status filter asks the list again with that status (and «모든 상태» takes it off); the words are the board\'s', async () => {
    await show(P1, '첫 프로젝트');
    const filter = q('paired-stories-filter') as HTMLSelectElement;
    expect([...filter.options].map((o) => o.textContent)).toEqual(['모든 상태', '대기', '착수 대기', '진행 중', '검토 중', '완료']);
    expect([...filter.options].slice(1).map((o) => o.value)).toEqual([...STORY_STATUS_ORDER]);
    await pick(filter, 'in-progress');
    expect(listAsks().at(-1)!.get('status')).toBe('in-progress');
    await pick(filter, '');
    expect(listAsks().at(-1)!.has('status')).toBe(false);
    expect(notCarried()).toEqual([]);
  });

  it('the search asks with `q`; an empty answer says nothing matches (and a plain empty list says there are none)', async () => {
    answers['GET /api/stories'] = (url) => json({ data: new URL(url, 'http://x').searchParams.get('q') ? [] : STORIES, meta: { hasMore: false, nextCursor: null } });
    await show(P1, '첫 프로젝트');
    const input = q('paired-stories-search') as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '없는'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (input.closest('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    expect(listAsks().at(-1)!.get('q')).toBe('없는');
    expect(q('paired-stories-empty')?.textContent).toContain('찾는 스토리가 없어요');
    expect(notCarried()).toEqual([]);
  });

  it('a project with no story at all says there are none (not «nothing matches»)', async () => {
    answers['GET /api/stories'] = () => json({ data: [], meta: { hasMore: false, nextCursor: null } });
    await show(P1, '첫 프로젝트');
    expect(q('paired-stories-empty')?.textContent).toContain('아직 스토리가 없어요');
    expect(q('paired-stories-empty')?.textContent).not.toContain('찾는 스토리가 없어요');
  });

  it('⭐ the status words follow the language of the window (English words in an English window, never the board\'s Korean ones)', async () => {
    await show(P1, 'First project', 'en');
    const filter = q('paired-stories-filter') as HTMLSelectElement;
    expect([...filter.options].map((o) => o.textContent)).toEqual(['All statuses', 'Backlog', 'Ready for dev', 'In progress', 'In review', 'Done']);
    expect(rows().map((r) => r.querySelector('[data-testid="paired-stories-row-status"]')?.textContent)).toEqual(['Backlog', 'In progress']);
  });

  it('a failed list says so and asks again on the button; a list with a next page shows «더 보기» and asks with the cursor', async () => {
    let fail = true;
    answers['GET /api/stories'] = (url) => (fail ? json({ error: 'x' }, 500) : json({ data: new URL(url, 'http://x').searchParams.get('cursor') ? [{ id: S2, title: '둘째 스토리', status: 'done', story_number: 12 }] : [STORIES[0]], meta: { hasMore: !new URL(url, 'http://x').searchParams.get('cursor'), nextCursor: 'c2' } }));
    await show(P1, '첫 프로젝트');
    expect(q('paired-stories-failed')).not.toBeNull();
    fail = false;
    await act(async () => { (q('paired-stories-failed')!.querySelector('button') as HTMLButtonElement).click(); }); await settle();
    expect(rows()).toHaveLength(1);
    await act(async () => { q('paired-stories-more')!.click(); }); await settle();
    expect(rows().map((r) => r.textContent)).toEqual(['첫 스토리11대기', '둘째 스토리12완료']);
    expect(listAsks().at(-1)!.get('cursor')).toBe('c2');
    expect(notCarried()).toEqual([]);
  });
});

describe('the rows are the web\'s own parts (ds ListRow · the work list\'s status style), not a hand-drawn line', () => {
  it('⭐ a row is a ds ListRow pressed as a whole (a real button; title, the number under it, the status word at its end); done and in-review are set apart as in the work list, the rest neutral', async () => {
    answers['GET /api/stories'] = () => json({ data: [{ ...STORIES[0]!, status: 'done' }, { ...STORIES[1]!, status: 'in-review' }, { id: '77777777-7777-4777-8777-777777777773', title: '셋째', status: 'backlog', story_number: 13 }], meta: { hasMore: false, nextCursor: null } });
    await show(P1, '첫 프로젝트');
    expect(rows().every((r) => r.tagName === 'BUTTON' && r.getAttribute('type') === 'button' && r.getAttribute('data-slot') === 'ds-list-row')).toBe(true);
    expect(rows().every((r) => !r.hasAttribute('role') && !r.hasAttribute('tabindex'))).toBe(true); // (the button is what takes the keyboard: no hand-made role · tab stop · key handler)
    expect(rows()[0]!.querySelector('[data-slot="ds-list-row-subtitle"]')?.textContent).toBe('11');
    const cls = (i: number) => rows()[i]!.querySelector('[data-testid="paired-stories-row-status"]')!.className;
    expect(cls(0)).toContain('text-ds-done'); expect(cls(0)).toContain('font-semibold');
    expect(cls(1)).toContain('text-ds-ink-2'); expect(cls(1)).toContain('font-semibold');
    expect(cls(2)).toContain('text-ds-ink-3'); expect(cls(2)).not.toContain('font-semibold');
  });

  it('a press on a row opens it and marks it pressed (a real button: Enter and space press it in the browser)', async () => {
    await show(P1, '첫 프로젝트');
    await act(async () => { rows()[1]!.click(); }); await settle();
    expect(asked.some((a) => a.method === 'GET' && a.url.startsWith(`/api/stories/${S2}`))).toBe(true);
    expect(rows()[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(rows()[0]!.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('reading a story and changing its status — the one write', () => {
  const read = async () => { await show(P1, '첫 프로젝트'); await act(async () => { rows()[0]!.click(); }); await settle(); };
  const move = async (to: string) => pick(q('paired-stories-move') as HTMLSelectElement, to);
  const patches = () => asked.filter((a) => a.method === 'PATCH');

  it('⭐ a story opens in the reading pane (the chat\'s own story view) and its status is changed through the status route only', async () => {
    await read();
    expect(asked.some((a) => a.method === 'GET' && a.url.startsWith(`/api/stories/${S1}`))).toBe(true);
    expect(text()).toContain('본문 글');
    await move('done');
    expect(patches().map((a) => [a.url, a.body])).toEqual([[`/api/stories/${S1}/status`, JSON.stringify({ status: 'done' })]]);
    expect(q('paired-stories-said')?.textContent).toContain('상태를 바꿨어요');
    expect(notCarried()).toEqual([]);
  });

  it('a jump the state machine records (violation) is told in one line, the change is kept', async () => {
    answers['PATCH /api/stories/' + S1 + '/status'] = () => json({ data: { status: 'done', violation: { from: 'backlog', to: 'done' } } });
    await read(); await move('done');
    expect(q('paired-stories-said')?.textContent).toContain('건너뛴');
  });

  it('a refusal (403) and a failure say so in their own line; nothing else is written; a value that is not a status is never sent', async () => {
    answers['PATCH /api/stories/' + S1 + '/status'] = () => json({ error: { code: 'forbidden' } }, 403);
    await read(); await move('done');
    expect(q('paired-stories-said')?.textContent).toContain('바꿀 수 없어요');
    answers['PATCH /api/stories/' + S1 + '/status'] = () => json({ error: { code: 'x' } }, 500);
    await move('in-review');
    expect(q('paired-stories-said')?.textContent).toContain('바꾸지 못했어요');
    const before = patches().length;
    const sel = q('paired-stories-move') as HTMLSelectElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, ''); sel.dispatchEvent(new Event('change', { bubbles: true })); }); await settle();
    expect(patches()).toHaveLength(before);
    expect(asked.filter((a) => a.method !== 'GET').every((a) => a.method === 'PATCH' && /\/status$/.test(a.url))).toBe(true);
    expect(notCarried()).toEqual([]);
  });

  it('⭐ after a change the reading pane and the list ask again (the new status is what they show)', async () => {
    let now = 'backlog';
    answers['GET /api/stories'] = () => json({ data: [{ ...STORIES[0]!, status: now }, STORIES[1]], meta: { hasMore: false, nextCursor: null } });
    answers['PATCH /api/stories/' + S1 + '/status'] = () => { now = 'done'; return json({ data: { status: 'done' } }); };
    await read();
    const reads = () => asked.filter((a) => a.method === 'GET' && a.url.startsWith(`/api/stories/${S1}`)).length;
    const lists = () => listAsks().length;
    const [r0, l0] = [reads(), lists()];
    await move('done');
    expect(reads()).toBe(r0 + 1);
    expect(lists()).toBe(l0 + 1);
    expect(rows()[0]!.querySelector('[data-testid="paired-stories-row-status"]')?.textContent).toBe('완료');
  });

  it('⭐ a change that ends AFTER the person chose another filter does not bring the old filter back (the list is asked for what is chosen NOW)', async () => {
    let release: (r: Response) => void = () => {};
    answers['PATCH /api/stories/' + S1 + '/status'] = () => new Promise<Response>((resolve) => { release = resolve; });
    await read();
    await move('done'); // (the write is pending)
    await pick(q('paired-stories-filter') as HTMLSelectElement, 'in-progress');
    expect(listAsks().at(-1)!.get('status')).toBe('in-progress');
    await act(async () => { release(json({ data: { status: 'done' } })); }); await settle();
    expect(listAsks().at(-1)!.get('status')).toBe('in-progress');
    expect(listAsks().at(-1)!.get('project_id')).toBe(P1);
  });

  it('the reading pane stays open after a change (only another project · filter · search closes it)', async () => {
    await read(); await move('done');
    expect(q('paired-stories-move')).not.toBeNull();
    await pick(q('paired-stories-filter') as HTMLSelectElement, 'in-progress');
    expect(q('paired-stories-move')).toBeNull();
  });

  it('a change is not started while another one is on its way', async () => {
    answers['PATCH /api/stories/' + S1 + '/status'] = () => new Promise<Response>(() => {});
    await read(); await move('done');
    expect((q('paired-stories-move') as HTMLSelectElement).disabled).toBe(true);
    await move('in-review'); // (even a change event that reaches the disabled select is not written)
    expect(patches()).toHaveLength(1);
  });

  it('«목록으로» goes back to the list; the reading pane then asks for nothing more', async () => {
    await read();
    await act(async () => { q('paired-stories-back')!.click(); }); await settle();
    expect(q('paired-stories-reading')?.textContent).toContain('읽을 스토리를 골라 주세요');
  });
});

describe('a pairing of the whole organization (no project bound)', () => {
  it('asks for the projects, lists the stories of the first, and another project asks again', async () => {
    await show(null, null);
    expect(asked.some((a) => a.method === 'GET' && a.url === '/api/projects')).toBe(true);
    expect(listAsks()[0]!.get('project_id')).toBe(P1);
    expect(q('paired-stories-project')?.textContent).toBe('첫 프로젝트');
    await act(async () => { q('paired-stories-project')!.click(); }); await settle();
    const lines = [...document.body.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    expect(lines.map((l) => l.textContent)).toEqual(['첫 프로젝트', '둘째 프로젝트', '프로젝트 목록']); // (the web switcher's lines + the one line that opens the project list (story 5237) — nothing else: no organization header, gear, «새 프로젝트», other organization, «새 조직»)
    const menuText = document.body.querySelector('[data-slot="dropdown-menu-content"]')!.textContent ?? '';
    for (const w of [ko.nav.switcherNewProject, ko.nav.switcherNewOrganization]) expect(menuText).not.toContain(w);
    expect(document.body.querySelector(`[aria-label="${ko.nav.switcherOrgSettingsAria}"]`)).toBeNull(); // nothing that does nothing when pressed is left on the screen
    await act(async () => { lines[1]!.click(); }); await settle();
    expect(q('paired-stories-project')?.textContent).toBe('둘째 프로젝트');
    expect(listAsks().at(-1)!.get('project_id')).toBe(P2);
    expect(notCarried()).toEqual([]);
  });

  it('⭐ (story 5237) the switcher\'s menu has ONE more line, «프로젝트 목록»: it opens the project list (name, and under it the words the person wrote), the connected one marked; a press on a row shows THAT project\'s stories; «스토리 목록» goes back; the list asks for `GET /api/projects` only', async () => {
    const WORDS = '이 프로젝트가 하는 일을 한 줄로 적은 글';
    answers['GET /api/projects'] = () => json({ data: [{ id: P1, name: '첫 프로젝트', slug: 'a', description: WORDS }, { id: P2, name: '둘째 프로젝트', slug: 'b', description: null }] });
    await show(null, null); // (a pairing of the whole organization: the screen asks for the projects itself — a bound pairing is told ONE)
    expect(q('paired-projects')).toBeNull();
    await act(async () => { q('paired-stories-project')!.click(); }); await settle();
    await act(async () => { q('paired-stories-projects-list')!.click(); }); await settle();
    expect(q('paired-stories-listing')).not.toBeNull(); expect(q('paired-stories')).toBeNull();
    const second = (r: HTMLElement) => r.querySelector('[data-slot="ds-list-row-subtitle"]')?.textContent ?? null;
    const prow = [...document.querySelectorAll('[data-testid="paired-projects-row"]')] as HTMLElement[];
    expect(prow.map(second)).toEqual([WORDS, null]);
    expect(document.querySelectorAll('[data-testid="paired-projects-current"]')).toHaveLength(1);
    await act(async () => { q('paired-stories-listing-back')!.click(); }); await settle();
    expect(q('paired-stories')).not.toBeNull(); expect(q('paired-stories-project')?.textContent).toBe('첫 프로젝트');
    await act(async () => { q('paired-stories-project')!.click(); }); await settle();
    await act(async () => { q('paired-stories-projects-list')!.click(); }); await settle();
    await act(async () => { ([...document.querySelectorAll('[data-testid="paired-projects-row"]')][1] as HTMLElement).click(); }); await settle();
    expect(q('paired-stories-listing')).toBeNull(); expect(q('paired-stories-project')?.textContent).toBe('둘째 프로젝트');
    expect(listAsks().at(-1)!.get('project_id')).toBe(P2);
    expect(asked.every((x) => x.method === 'GET')).toBe(true);
    expect(notCarried()).toEqual([]);
  });

  it('a failed project list says so (the main computer is old) and asks again on the button; no project at all says so', async () => {
    answers['GET /api/projects'] = () => json({ error: 'x' }, 502);
    await show(null, null);
    expect(q('paired-stories-projects-failed')).not.toBeNull();
    answers['GET /api/projects'] = () => json({ data: [] });
    await act(async () => { (q('paired-stories-projects-failed')!.querySelector('button') as HTMLButtonElement).click(); }); await settle();
    expect(q('paired-stories-no-projects')).not.toBeNull();
  });
});
