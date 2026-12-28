// @vitest-environment jsdom
//
// story 5228 (AC2) — the AGENTS screen of a second computer / a phone (`PairedAgents`): the list the main computer gives (ten cells an agent), one press opens one agent. It only READS, every request is a row of the allow
// table (contracts/wp-gateway-allow-v1.json, read here as the judge), and there is no button to change, recruit, retire or give a key — a line says those stay on the main computer.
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
import { asAgent, PairedAgents } from './agents-screen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { method: string; path: string; query: string[]; active: boolean }
const table = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[]; app_rows: Row[]; agent_cells: string[] };
const carried = (method: string, url: string): boolean => {
  const u = new URL(url, 'http://x');
  return [...table.allow, ...table.app_rows].some((r) => r.active && r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(u.pathname) && [...u.searchParams.keys()].every((k) => r.query.includes(k)));
};

const A1 = '44444444-4444-4444-8444-444444444441';
const A2 = '44444444-4444-4444-8444-444444444442';
const A3 = '44444444-4444-4444-8444-444444444443';
const cell = (id: string, over: Record<string, unknown> = {}) => ({ id, name: '에이전트', type: 'agent', avatar_url: null, is_active: true, color: '#3385f8', agent_role: 'developer', runtime_type: 'claude-code', verified: true, presence_status: 'online', ...over });
const AGENTS = [cell(A1, { name: '산티아고' }), cell(A2, { name: '대기 중', verified: false, presence_status: 'offline', agent_role: null }), cell(A3, { name: '꺼진 에이전트', is_active: false, verified: false }),
  { ...cell('55555555-5555-4555-8555-555555555555', { name: '사람' }), type: 'human' }, { id: 'not-a-uuid', type: 'agent', name: '깨진' }];

let asked: { method: string; url: string }[];
let one: (id: string) => Response;
let list: () => Response;
let container: HTMLDivElement;
let root: Root;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  asked = []; list = () => json({ data: AGENTS }); one = (id) => json({ data: AGENTS.find((a) => a.id === id) });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? 'GET').toUpperCase();
    if (url.startsWith('/__sprintable-clip/')) return new Response(null, { status: 403 }); // (the app's own door to the clipboard's wipe, story 5236: not a request of the road — this window has none)
    asked.push({ method, url });
    const p = url.split('?')[0]!;
    if (method === 'GET' && p === '/api/team-members') return list();
    if (method === 'GET' && /^\/api\/agents\/[^/]+\/api-key$/.test(p)) return json({ data: [] }); // (the keys card of one agent: story 5236 — its own test holds what it does)
    const m = /^\/api\/team-members\/([^/]+)$/.exec(p);
    if (method === 'GET' && m) return one(m[1]!);
    return json({ error: { code: 'refused' } }, 502);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const show = async (lang: 'ko' | 'en' = 'ko') => {
  await act(async () => { root.render(<NextIntlClientProvider locale={lang} messages={lang === 'ko' ? ko : en}><ToastProvider><SidebarProvider open={false}><PairedAgents /></SidebarProvider></ToastProvider></NextIntlClientProvider>); });
  await settle();
};
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const rows = () => [...document.querySelectorAll('[data-testid="paired-agents-row"]')] as HTMLElement[];
const notCarried = () => [...new Set(asked.filter((a) => !carried(a.method, a.url)).map((a) => `${a.method} ${a.url}`))];

describe('the agents screen', () => {
  it('⭐ lists the agents by name with what each is and whether it is connected (a person\'s row and a row without a real id are left out), and asks for nothing outside the table', async () => {
    await show();
    expect(rows().map((r) => r.textContent)).toEqual(['산산티아고developer · Claude Code · 온라인연결됨', '대대기 중Claude Code · 오프라인연결 안 됨', '꺼꺼진 에이전트developer · Claude Code · 온라인비활성연결 안 됨']);
    expect(document.body.textContent).not.toContain('사람'); expect(document.body.textContent).not.toContain('깨진');
    expect(rows().every((r) => r.tagName === 'BUTTON' && r.getAttribute('data-slot') === 'ds-list-row')).toBe(true);
    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual(['GET /api/team-members?type=agent']);
    expect(notCarried()).toEqual([]);
  });

  it('⭐ says in one line that the settings are the main computer\'s, and draws no button to change, recruit or retire an agent (the keys of one agent have their own card)', async () => {
    await show();
    expect(q('paired-agents-note')?.textContent).toBe('에이전트 설정은 본체 컴퓨터에서 바꿀 수 있어요.');
    const buttons = [...document.querySelectorAll('button')];
    expect(buttons.every((b) => b.getAttribute('data-testid') === 'paired-agents-row')).toBe(true); // (only the rows are pressable: nothing that writes)
    await act(async () => { rows()[0]!.click(); }); await settle();
    expect([...document.querySelectorAll('button')].map((b) => b.getAttribute('data-testid'))).toEqual(['paired-agents-back', 'paired-agent-keys-make']); // (nothing that changes the agent: the back button and the keys card's one «make»)
    expect(q('paired-agents-note')?.textContent).toBe('에이전트 설정은 본체 컴퓨터에서 바꿀 수 있어요.');
    expect(asked.every((a) => a.method === 'GET')).toBe(true); // (opening an agent writes nothing: a key is made only by a press, in two rounds)
  });

  it('⭐ a press opens that agent (its name, what it is, whether it is online and whether it is connected) from one read of the agent, and «목록으로» comes back', async () => {
    one = (id) => json({ data: { ...AGENTS.find((a) => a.id === id), verified: false } }); // (the one read is newer than the list: it wins)
    await show();
    await act(async () => { rows()[0]!.click(); }); await settle();
    expect(q('paired-agents-open')).not.toBeNull();
    expect(q('paired-agents-name')?.textContent).toBe('산티아고');
    expect(q('paired-agents-kind')?.textContent).toBe('developer · Claude Code');
    expect(q('paired-agents-presence')?.textContent).toBe('온라인');
    expect(q('paired-agents-not-connected')).not.toBeNull(); expect(q('paired-agents-connected')).toBeNull();
    expect(asked.map((a) => `${a.method} ${a.url}`).sort()).toEqual([`GET /api/agents/${A1}/api-key`, 'GET /api/team-members?type=agent', `GET /api/team-members/${A1}`].sort());
    await act(async () => { q('paired-agents-back')!.click(); }); await settle();
    expect(q('paired-agents')).not.toBeNull();
    expect(notCarried()).toEqual([]);
  });

  it('a failed read of one agent keeps what the list said; an agent that is gone says so', async () => {
    one = () => json({ error: 'x' }, 502);
    await show();
    await act(async () => { rows()[0]!.click(); }); await settle();
    expect(q('paired-agents-name')?.textContent).toBe('산티아고'); expect(q('paired-agents-connected')).not.toBeNull();
    await act(async () => { q('paired-agents-back')!.click(); }); await settle();
    one = () => json({ error: 'nobody' }, 404);
    await act(async () => { rows()[0]!.click(); }); await settle();
    expect(q('paired-agents-gone')).not.toBeNull(); expect(q('paired-agents-name')).toBeNull();
  });

  it('a failed list says so and asks again on the button; no agent at all says so', async () => {
    list = () => json({ error: 'x' }, 502);
    await show();
    expect(q('paired-agents-failed')).not.toBeNull();
    list = () => json({ data: [] });
    await act(async () => { (q('paired-agents-failed')!.querySelector('button') as HTMLButtonElement).click(); }); await settle();
    expect(q('paired-agents-empty')).not.toBeNull();
    expect(q('paired-agents-note')).not.toBeNull();
  });

  it('⭐ (story 5237) the connection and the presence of a row are drawn by the rule of the main computer\'s rows: the presence in WORDS beside the face\'s dot, «연결됨» as plain words (no chip dot of its own), «연결 안 됨» the needs-hand chip, «비활성» for a switched-off agent', async () => {
    await show();
    const [on, offline, off] = rows();
    expect(on!.querySelector('[data-testid="paired-agents-connected"]')?.textContent).toBe('연결됨');
    expect(on!.querySelector('[data-testid="paired-agents-connected"]')?.tagName).toBe('SPAN');          // plain words — not a ds Chip (a Chip carries the dot that disagreed with the face's)
    expect(on!.querySelector('[data-slot="ds-chip"]')).toBeNull();
    expect(offline!.querySelector('[data-testid="paired-agents-not-connected"]')?.textContent).toBe('연결 안 됨');
    expect(offline!.querySelector('[data-testid="paired-agents-not-connected"]')?.getAttribute('data-slot')).toBe('ds-chip');
    expect(off!.querySelector('[data-testid="paired-agents-off"]')?.textContent).toBe('비활성');
    expect(off!.querySelector('[data-testid="paired-agents-connected"]')).toBeNull(); expect(off!.querySelector('[data-testid="paired-agents-not-connected"]')?.textContent).toBe('연결 안 됨'); // (both chips, as the main computer's row draws them — the server sends active agents only, so this row is a defence)
    expect(rows().map((r) => r.querySelector('[data-slot="ds-list-row-subtitle"]')?.textContent)).toEqual(['developer · Claude Code · 온라인', 'Claude Code · 오프라인', 'developer · Claude Code · 온라인']);
  });

  it('⭐ (story 5237) a presence the server does not tell reads «오프라인» (as the main computer\'s row does); the idle word is the main computer\'s «대기»; the role is the agent_role as it is (the main computer draws it raw too)', async () => {
    list = () => json({ data: [cell(A1, { name: '하나', presence_status: null, agent_role: 'developer' }), cell(A2, { name: '둘', presence_status: 'idle', agent_role: 'qa' })] });
    await show();
    expect(rows().map((r) => r.querySelector('[data-slot="ds-list-row-subtitle"]')?.textContent)).toEqual(['developer · Claude Code · 오프라인', 'qa · Claude Code · 대기']);
  });

  it('⭐ (story 5237) the system sender is never told «연결 안 됨» and says in a sentence, in its own screen, that it needs no connecting', async () => {
    const SYS = cell(A1, { name: '시스템 발행', runtime_type: 'system-publisher', verified: false, agent_role: null });
    list = () => json({ data: [SYS] }); one = () => json({ data: SYS });
    await show();
    expect(q('paired-agents-not-connected')).toBeNull(); expect(q('paired-agents-connected')).toBeNull();
    await act(async () => { rows()[0]!.click(); }); await settle();
    expect(q('paired-agents-system')?.textContent).toBe('Sprintable이 자동으로 남기는 알림·기록의 보낸 이예요 — 따로 연결하지 않아도 돼요.');
    expect(q('paired-agents-not-connected')).toBeNull();
  });

  it('the words follow the language of the window', async () => {
    await show('en');
    expect(q('paired-agents-connected')?.textContent).toBe('Connected');
    expect(q('paired-agents-note')?.textContent).toBe("You can change an agent's settings on your main computer.");
  });
});

describe('what the screen reads of an answer', () => {
  it('⭐ the cells it draws are cells of the contract\'s ten (a cell the server does not tell is never read)', () => {
    const drawn = Object.keys(asAgent(cell(A1))!);
    for (const k of drawn) expect(table.agent_cells).toContain(k);
    expect(table.agent_cells).toHaveLength(10);
  });

  it('an entry that is not an agent with a real id is no agent; a cell of another kind reads as «not told»', () => {
    expect(asAgent(null)).toBeNull(); expect(asAgent({ ...cell(A1), type: 'human' })).toBeNull(); expect(asAgent({ ...cell(A1), id: 'x' })).toBeNull();
    expect(asAgent({ ...cell(A1), verified: 'yes', presence_status: 'busy', name: '  ' })).toMatchObject({ verified: null, presence_status: null, name: null });
  });
});
