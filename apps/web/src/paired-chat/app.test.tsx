// @vitest-environment jsdom
//
// story 5215 — the chat pages of a second computer ask ONLY what the main computer's gateway carries. The table itself (contracts/wp-gateway-allow-v1.json) is the judge here, not a copy of it: a new read
// put into the shared chat components turns this red until it is left out on this screen (useChatOnlyScreen) or its row is on. The same screens WITHOUT that value are the control: they do ask for more.
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ko from '../../messages/ko.json';
import { GAP_MS } from './shown-again';

vi.mock('next/navigation', () => import('./shims/navigation'));
vi.mock('next/link', () => import('./shims/link'));
vi.mock('next/image', () => import('./shims/image'));
// story 5228 (PR 3): the main computer's rich editor (tiptap / ProseMirror) cannot mount in jsdom — here it is a plain field that takes the SAME props and answers with the same calls, so that every rule of the editor SCREEN (autosave · drafts · conflict · size · refusals) is still driven through it. The real editor — what it keeps when typed in, what it offers, what it requests — is closed by `components/docs/doc-editor*.5228.test.*` (a real tiptap editor in jsdom) and was driven in a real Electron window.
vi.mock('@/components/docs/doc-editor', () => ({
  DocEditor: ({ value, contentFormat, onChange, onNormalize }: { value: string; contentFormat: string; onChange: (v: string) => void; onNormalize?: (v: string) => void }) => (
    <>
      <textarea aria-label="body" data-testid="paired-doc-edit-content" data-format={contentFormat} value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" data-testid="stub-editor-tidies" onClick={() => onNormalize?.(`${value}\n`)}>tidy</button>
    </>
  ),
}));

import { ToastProvider } from '@/components/ui/toast';
import { PairedChatApp, Screens, type PairedMe } from './app';
import { placeOf, placesOf } from './wide-menu';
import { navItemOf } from './screen-meta';
import { allNavItems } from '@/lib/nav-config';
import { navItemRoute } from '@/lib/nav-depth1';
import { ROUTE_PLACEMENT } from '@/lib/nav-placement';
import { carriedFetch } from './carried-fetch';
import { CHAT_ONLY_CARD_KINDS } from '@/lib/chat-only-screen';
import { AUTOSAVE_MS, forgetDrafts } from './doc-edit';
import { PAIRED_SCREENS, type PairedScreen } from './screens';
import { PHONE_BAR_CELL, PHONE_BAR_FRAME, PHONE_BAR_ICON, phoneBarCellTone } from '@/components/nav/phone-bar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { method: string; path: string; query: string[]; active: boolean }
const table = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[]; app_rows: Row[] };
const carried = (method: string, url: string): boolean => {
  const u = new URL(url, 'http://x');
  return [...table.allow, ...table.app_rows].some((r) => r.active && r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(u.pathname) && [...u.searchParams.keys()].every((k) => r.query.includes(k)));
};

const ME: PairedMe = { id: '11111111-1111-4111-8111-111111111111', org_id: '22222222-2222-4222-8222-222222222222', project_id: '33333333-3333-4333-8333-333333333333', project_name: '첫 프로젝트', name: '나', role: 'member' };
const AGENT = '44444444-4444-4444-8444-444444444444';
const ROOM = '55555555-5555-4555-8555-555555555555';
const people = [{ member_id: ME.id, name: '나', type: 'human', role: 'member' }, { member_id: AGENT, name: '도우미', type: 'agent', role: 'member' }];
const room = { id: ROOM, title: '걷기 방', type: 'group', status: 'active', org_id: ME.org_id, project_id: ME.project_id, created_by: ME.id, created_at: '2026-12-22T00:00:00Z', updated_at: '2026-12-22T00:00:00Z', participants: people, unread_count: 0, last_message: null };
const line = (n: number, content: string, more: object = {}) => ({ id: `66666666-6666-4666-8666-66666666666${n}`, conversation_id: ROOM, content, created_by: ME.id, sender: { id: ME.id, name: '나', type: 'human' }, created_at: `2026-12-22T00:0${n}:00Z`, reply_count: 0, mentioned_ids: [], attachments: [], ...more });
const LINES = [
  line(1, '보통 글'),
  line(2, '가리키는 글 [걷기 스토리](entity:story:77777777-7777-4777-8777-777777777777) https://example.com/x'),
  line(3, '파일', { attachments: [{ url: 'https://files.invalid/a.pdf', type: 'application/pdf', name: '계획서.pdf', size: 10 }] }),
  line(9, '사진과 영상', { attachments: [{ url: 'org/o/chat/c/notes.txt', content_type: 'text/plain', name: '메모.txt', size: 1 }, { url: 'org/o/chat/c/cap.png', content_type: 'image/png', name: '캡처.png', size: 10 }, { url: 'org/o/chat/c/v.mp4', content_type: 'video/mp4', name: '영상.mp4', size: 10 }] }),
  line(4, '에이전트의 글', { created_by: AGENT, sender: { id: AGENT, name: '도우미', type: 'agent' }, agent_wake: [{ agent_id: AGENT, name: '도우미' }] }),
  // (a link that is all of its paragraph: the web draws a card there, which reads the thing)
  line(5, '[링크뿐인 결재](entity:gate:88888888-8888-4888-8888-888888888881)', { created_by: AGENT, sender: { id: AGENT, name: '도우미', type: 'agent' } }),
  line(6, '두 문단\n\n[링크뿐인 산출물](entity:artifact:88888888-8888-4888-8888-888888888882)'),
  line(7, '[링크뿐인 에픽](entity:epic:88888888-8888-4888-8888-888888888883)'),
  line(8, '그림 ![바깥 그림](https://example.com/p.png) 그리고 [![링크 속 그림](https://example.com/q.png)](https://example.com/page) 또 ![여기 그림](/local.png) 또 [![메일 속 그림](https://example.com/m.png)](mailto:a@example.com) 또 [![스토리 속 그림](https://example.com/s.png)](entity:story:88888888-8888-4888-8888-888888888884)'),
];

let asked: { method: string; url: string }[];
/** story 5232 C: what the page said to the app's own door (`/__sprintable-files/`, answered by the app, never carried) and how the door answers (403 = a window without a saver) */
let door: string[]; let doorAnswer: (route: string) => Response;
let roomType: 'group' | 'dm';
let unauthorized: Set<string>; // the paths that answer 401, once each
let meAnswers: (() => Response)[];
let extra: Record<string, (url: string, init?: RequestInit) => Response | Promise<Response>>;
let sent: { method: string; url: string; body: string | null }[]; // (story 5228 AC7) what was WRITTEN: method · address · body // (story 5228) answers a test adds, by path
let extraLines: object[]; // (story 5228) lines a test adds to the room
let container: HTMLDivElement;
let root: Root;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
class Stream { onopen = null; onmessage = null; onerror = null; readyState = 1; constructor(url: string) { asked.push({ method: 'GET', url: url.replace(/^https?:\/\/[^/]+/, '') }); } addEventListener() {} removeEventListener() {} close() {} }

beforeEach(() => {
  forgetDrafts(); held = { latest: null, patch: null };
  door = []; doorAnswer = () => new Response(null, { status: 403 });
  asked = []; sent = []; meAnswers = []; roomType = 'group'; unauthorized = new Set(); extra = {}; extraLines = [];
  vi.stubGlobal('EventSource', Stream);
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); }, clear: () => { kept.clear(); } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.scrollTo = (() => {}) as never;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? 'GET').toUpperCase();
    if (url.startsWith('/__sprintable-files/')) { door.push(`${method} ${url}`); return doorAnswer(url.split('?')[0]!.slice('/__sprintable-files/'.length)); }
    asked.push({ method, url });
    if (method !== 'GET') sent.push({ method, url, body: typeof init?.body === 'string' ? init.body : null });
    const p = url.split('?')[0]!;
    if (unauthorized.delete(p)) return json({ data: null, error: { code: 'UNAUTHORIZED', message: 'no' }, meta: null }, 401);
    if (p === '/api/me') return meAnswers.shift()?.() ?? json({ data: ME });
    if (method === 'POST' && extra[p]) return extra[p]!(url, init); // (story 5225: a test answers a SEND of its own)
    if (p === '/api/conversations') return json({ data: [{ ...room, type: roomType }], meta: { total: 1 } });
    if (p === `/api/conversations/${ROOM}`) return json({ ...room, type: roomType }); // (one room comes bare, a list in `data` — as the server answers)
    if (p === `/api/conversations/${ROOM}/messages`) return json({ data: [...LINES, ...extraLines], meta: { has_more: false } });
    if (p === `/api/conversations/${ROOM}/working`) return json({ data: [] });
    if (p === `/api/conversations/${ROOM}/read`) return json({ data: {} });
    if (extra[p]) return extra[p]!(url, init);
    return json({ error: { code: 'refused' } }, 502);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const open = async (at: string) => { window.history.replaceState(null, '', at); await act(async () => { root.render(<PairedChatApp locale="ko" messages={ko} onMe={() => {}} />); }); await settle(); };
const notCarried = () => [...new Set(asked.filter((a) => !carried(a.method, a.url)).map((a) => `${a.method} ${a.url}`))];
const text = () => document.body.textContent ?? '';

describe('every request of these screens is a row of the table', () => {
  it('the list', async () => {
    await open('/chats');
    expect(text()).toContain('걷기 방');
    expect(asked.some((a) => a.url.startsWith('/api/conversations'))).toBe(true);
    expect(notCarried()).toEqual([]);
  });

  it('a room with a reference, a link, a file and an agent in it', async () => {
    await open(`/chats/${ROOM}`);
    expect(text()).toContain('보통 글');
    for (const name of ['링크뿐인 결재', '링크뿐인 산출물', '링크뿐인 에픽']) expect(text()).toContain(name); // its name, and no card
    expect(asked.filter((a) => a.url.includes('88888888'))).toEqual([]);
    expect(notCarried()).toEqual([]);
  });

  it('⭐a picture is drawn, called by its message and its place among the attachments; a file and a video keep the line that says where they can be seen', async () => {
    await open(`/chats/${ROOM}`);
    const frames = [...document.querySelectorAll('[data-attachment-image]')].map((e) => [e.getAttribute('data-name'), e.getAttribute('data-stored-url')]);
    expect(frames).toEqual([['캡처.png', `/api/conversations/${ROOM}/messages/66666666-6666-4666-8666-666666666669/attachments/1/content`]]);
    const lines = [...document.querySelectorAll('[data-testid="on-main-computer-file"]')].map((e) => e.textContent ?? '');
    for (const name of ['계획서.pdf', '메모.txt', '영상.mp4']) expect(lines.some((l) => l.includes(name))).toBe(true);
    expect(lines).toHaveLength(3);
  });

  it('a room of two, with an agent (the web asks for the session of its computer there)', async () => {
    roomType = 'dm';
    await open(`/chats/${ROOM}`);
    expect(text()).toContain('보통 글');
    expect(notCarried()).toEqual([]);
  });

  it('control: the same screens as the web draws them ask for more than the table carries', async () => {
    window.history.replaceState(null, '', `/chats/${ROOM}`);
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ToastProvider><Screens me={ME} /></ToastProvider></NextIntlClientProvider>); });
    await settle();
    expect(notCarried().length).toBeGreaterThan(0);
  });
});

describe('a file is received through the app that saves it (story 5232 C)', () => {
  const MSG9 = '66666666-6666-4666-8666-666666666669';
  afterEach(() => { delete (window as unknown as Record<string, unknown>).__sprintableFiles; });

  it('where the app has a saver the file has «받기»; its request is a row of the table, the bytes reach the saver, and the line «on the main computer» is gone for that file', async () => {
    const got: string[] = [];
    (window as unknown as Record<string, unknown>).__sprintableFiles = {
      begin: async (_id: string, f: { name: string; size: number; of: number }) => { got.push(`begin ${f.name} ${f.size} ${f.of}`); },
      piece: async (_id: string, n: number, bytes: Uint8Array) => { got.push(`piece ${n} ${new TextDecoder().decode(bytes)}`); },
      finish: async () => ({ ok: true, openable: true }), abort: async () => undefined, open: async () => true, reveal: async () => undefined,
    };
    extra[`/api/conversations/${ROOM}/messages/${MSG9}/attachments/0/content`] = () => json({ kind: 'piece', name: '메모.txt', content_type: 'text/plain', size: 1, reason: null, n: 0, of: 1, sum: 'c'.repeat(64), data_base64: btoa('x') });
    await open(`/chats/${ROOM}`);
    const receive = [...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? '').startsWith('받기 ·'));
    expect(receive.map((b) => b.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['받기 · 메모.txt', '받기 · 영상.mp4', '받기 · 계획서.pdf']));
    // [SID:5232 AC2] «본체 컴퓨터에서 볼 수 있어요» is for the app that cannot save, never for a file a saver can take: no line and no such words anywhere on this second computer's screen
    expect(document.querySelectorAll('[data-testid="on-main-computer-file"]')).toHaveLength(0);
    expect(document.body.textContent).not.toContain('본체 컴퓨터에서 볼 수 있어요');
    await act(async () => { receive.find((b) => b.getAttribute('aria-label') === '받기 · 메모.txt')!.click(); });
    await settle();
    expect(got).toEqual(['begin 메모.txt 1 1', 'piece 0 x']);
    expect(asked.filter((a) => a.url.includes('?piece='))).toEqual([{ method: 'GET', url: `/api/conversations/${ROOM}/messages/${MSG9}/attachments/0/content?piece=0` }]);
    expect(notCarried()).toEqual([]);                                  // (`piece` is a key of that row of the table)
    expect(document.querySelector('[aria-label="열기 · 메모.txt"]')).not.toBeNull();
  });

  it('⭐ a desktop window with no preload: the page asks the app\'s own door; a 204 to `ping` gives it the saver, pieces and sum go to the door, and nothing of the door is carried to the other computer', async () => {
    doorAnswer = (route) => (route === 'ping' || route === 'begin' || route === 'piece' ? new Response(null, { status: 204 }) : route === 'finish' ? Response.json({ ok: true, openable: true }) : new Response(null, { status: 204 }));
    extra[`/api/conversations/${ROOM}/messages/${MSG9}/attachments/0/content`] = () => json({ kind: 'piece', name: '메모.txt', content_type: 'text/plain', size: 1, reason: null, n: 0, of: 1, sum: 'c'.repeat(64), data_base64: btoa('x') });
    await open(`/chats/${ROOM}`);
    expect(door[0]).toBe('GET /__sprintable-files/ping');
    await act(async () => { [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '받기 · 메모.txt')!.click(); });
    await settle();
    expect(door.slice(1).map((d) => d.replace(/id=[0-9a-f-]{36}/, 'id=ID'))).toEqual(['POST /__sprintable-files/begin?id=ID', 'POST /__sprintable-files/piece?id=ID&n=0', 'POST /__sprintable-files/finish?id=ID']);
    expect(notCarried()).toEqual([]); expect(asked.some((a) => a.url.includes('__sprintable-files'))).toBe(false);
    expect(document.querySelector('[aria-label="열기 · 메모.txt"]')).not.toBeNull();
  });

  it('control: an app with no saver keeps the line for every file, as before', async () => {
    await open(`/chats/${ROOM}`);
    expect(document.querySelectorAll('[data-testid="on-main-computer-file"]')).toHaveLength(3);
    expect([...document.querySelectorAll('button')].some((b) => (b.getAttribute('aria-label') ?? '').startsWith('받기'))).toBe(false);
  });
});

describe('nothing on the screen leads nowhere', () => {
  it('a file says where it can be seen, by its name; a reference keeps its name and is no link', async () => {
    await open(`/chats/${ROOM}`);
    expect(document.querySelector('[data-testid="on-main-computer-file"]')?.textContent).toContain('계획서.pdf');
    expect(text()).toContain('걷기 스토리');
    expect([...document.querySelectorAll('a[href]:not([data-rail-item])')].map((a) => a.getAttribute('href')).filter((h) => h!.startsWith('/') && !h!.startsWith('/chats'))).toEqual([]);
  });

  it('a picture from outside is a link by its description, not a broken picture; inside a link, or with no web address, it is the words alone', async () => {
    await open(`/chats/${ROOM}`);
    expect([...document.querySelectorAll('img')].map((i) => i.getAttribute('src')).filter((s) => s?.includes('example.com') || s?.includes('local.png'))).toEqual([]);
    const to = (words: string) => [...document.querySelectorAll('a')].filter((a) => a.textContent === words).map((a) => a.getAttribute('href'));
    expect(to('바깥 그림')).toEqual(['https://example.com/p.png']);
    expect(to('링크 속 그림')).toEqual(['https://example.com/page']);
    expect(to('메일 속 그림')).toEqual(['mailto:a@example.com']);
    expect(to('스토리 속 그림')).toEqual([]); expect(text()).toContain('스토리 속 그림');
    expect(document.querySelector('a a')).toBeNull();
    expect(to('여기 그림')).toEqual([]);
    expect(text()).toContain('여기 그림');
  });

  it('the menu of my own message offers no «delete» (its request is not carried)', async () => {
    await open(`/chats/${ROOM}`);
    const b = document.querySelector<HTMLElement>('[data-testid="chat-bubble-menu-button"]')!;
    await act(async () => { b.click(); });
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((x) => x.textContent?.trim());
    expect(items).toContain('답글 달기');
    expect(items).not.toContain('삭제');
  });

  it('the message box names only what works here: «@» and «#» for documents, not «/»', async () => {
    await open(`/chats/${ROOM}`);
    expect(document.querySelector('textarea')!.placeholder).toBe(ko.chats.chatOnlyInputPlaceholder);
    expect(ko.chats.chatOnlyInputPlaceholder).toContain('#');
  });

  it('«@» offers the people of the room without asking anybody; «/» offers nothing; what is sent carries its nonce', async () => {
    await open(`/chats/${ROOM}`);
    const box = document.querySelector('textarea')!;
    const type = async (v: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, v); box.setSelectionRange(v.length, v.length); box.dispatchEvent(new Event('input', { bubbles: true })); }); await settle(); };
    const offered = () => [...document.querySelectorAll('[role="listbox"]')].map((l) => l.textContent).join('|');
    await type('/');
    expect(offered()).toBe('');
    await type('@');
    expect(offered()).toContain('도우미');
    expect(notCarried()).toEqual([]);
    await type('보내는 글');
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="chat-send"]')!.click(); });
    await settle();
    const sent = vi.mocked(fetch).mock.calls.find(([u, i]) => String(u).endsWith('/messages') && i?.method === 'POST');
    expect(JSON.parse(String(sent![1]!.body))).toMatchObject({ content: '보내는 글', client_nonce: expect.any(String) });
    expect(notCarried()).toEqual([]);
  });

  it('an address outside the chat pages is answered in words and the page stays', async () => {
    await open('/chats');
    const { useRouter } = await import('./shims/navigation');
    await act(async () => { useRouter().push('/stories/1'); });
    expect(window.location.pathname).toBe('/chats');
    expect(text()).toContain(ko.chats.chatOnlyScreenElsewhere);
    const a = document.createElement('a'); a.href = '/settings'; document.body.appendChild(a);
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    a.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe('the first read', () => {
  it('a failed «who am I» is said, with a way to ask again — never an empty window', async () => {
    meAnswers = [() => json({ error: { code: 'failed' } }, 502)];
    await open('/chats');
    expect(text()).toContain(ko.chats.chatOnlyOpenFailed);
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="paired-chat-open-failed"] button')!.click(); });
    await settle();
    expect(text()).toContain('걷기 방');
  });

  it.each(['/api/me', '/api/conversations', `/api/conversations/${ROOM}/messages`])('one 401 (%s) does not end the page: nothing asks to renew a session here, and what is asked next goes out', async (p) => {
    window.fetch = carriedFetch(window.fetch, () => ME.project_id); // (as main.tsx puts it in place)
    unauthorized.add(p);
    await open(p.endsWith('/messages') ? `/chats/${ROOM}` : '/chats');
    expect(unauthorized.size).toBe(0);
    expect(asked.map((a) => a.url)).not.toContain('/api/auth/refresh');
    const before = asked.length;
    const again = [...document.querySelectorAll<HTMLElement>('button')].find((b) => /다시/.test(b.textContent ?? ''));
    expect(again).toBeTruthy();
    await act(async () => { again!.click(); });
    await settle();
    expect(asked.length).toBeGreaterThan(before);
    expect(text()).toContain(p.endsWith('/messages') ? '보통 글' : '걷기 방');
  });
});

// story 5228 (AC 5) — the cards of a story and of a document are drawn and opened on this screen, through rows the table carries; the other kinds keep the line; a refusal ends at its card
const DOC = '99999999-9999-4999-8999-999999999991';
const DOC_FAR = '99999999-9999-4999-8999-999999999992';
const STORY = '99999999-9999-4999-8999-999999999993';
const STORY_FAR = '99999999-9999-4999-8999-999999999994';
const EPIC = '99999999-9999-4999-8999-999999999995';
const agentLine = (n: number, content: string, more: object = {}) => line(n, content, { created_by: AGENT, sender: { id: AGENT, name: '도우미', type: 'agent' }, ...more });
const docPreview = (id: string, projectId: string, title: string) => ({ data: { id, title, slug: `slug-${id.slice(-1)}`, projectId, orgSlug: 'org', projectSlug: 'proj' } });
const answerCards = () => {
  extra['/api/docs/preview'] = (url) => (url.includes(DOC_FAR) ? json(docPreview(DOC_FAR, 'ffffffff-ffff-4fff-8fff-ffffffffffff', '먼 프로젝트 문서')) : json(docPreview(DOC, ME.project_id!, '계획 문서')));
  extra[`/api/stories/${STORY}`] = () => json({ data: { id: STORY, title: '걷기 스토리 카드', status: 'in-progress', project_id: ME.project_id } });
  extra[`/api/stories/${STORY_FAR}`] = () => json({ data: null, error: { code: 'FORBIDDEN', message: 'no' }, meta: null }, 403);
  extra['/api/docs'] = () => json({ data: { id: DOC, title: '계획 문서', slug: 'slug-1', content: '문서 본문 한 줄', project_id: ME.project_id } });
};
const cardOf = (kind: string) => document.querySelector(`[data-testid="chat-card-${kind}"]`);

describe('[SID:5228] the cards of a story and of a document', () => {
  it('⭐a card message of a document and of a story is drawn from rows the table carries (no «on the main computer» line for them); an epic card keeps the line', async () => {
    answerCards();
    extraLines = [agentLine(11, '문서 카드', { card: { kind: 'doc', ref: DOC } }), agentLine(12, '스토리 카드', { card: { kind: 'story', ref: STORY } }), agentLine(13, '에픽 카드', { card: { kind: 'epic', ref: EPIC } })];
    await open(`/chats/${ROOM}`);
    expect(cardOf('doc')?.textContent).toContain('계획 문서');
    expect(cardOf('story')?.textContent).toContain('걷기 스토리 카드');
    expect(document.querySelectorAll('[data-testid="on-main-computer-card"]')).toHaveLength(1); // the epic's only
    expect(asked.some((a) => a.url === `/api/docs/preview?q=${DOC}`)).toBe(true);
    expect(asked.some((a) => a.url === `/api/stories/${STORY}`)).toBe(true);
    expect(asked.filter((a) => a.url.includes(EPIC))).toEqual([]); // nothing asked for the epic
    expect(notCarried()).toEqual([]);
  });

  it('a document in the blocks of a message is drawn the same way', async () => {
    answerCards();
    extraLines = [agentLine(14, '보고', { blocks: [{ type: 'header', text: '보고서' }, { type: 'ref', kind: 'doc', ref: DOC }, { type: 'ref', kind: 'epic', ref: EPIC }] })];
    await open(`/chats/${ROOM}`);
    expect(cardOf('doc')?.textContent).toContain('계획 문서');
    expect(document.querySelectorAll('[data-testid="on-main-computer-card"]')).toHaveLength(1);
    expect(notCarried()).toEqual([]);
  });

  it('⭐pressing the card of a document of the paired project opens it: its preview line, then its body by project and slug — both rows of the table', async () => {
    answerCards();
    extraLines = [agentLine(11, '문서 카드', { card: { kind: 'doc', ref: DOC } })];
    await open(`/chats/${ROOM}`);
    await act(async () => { (cardOf('doc')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&slug=slug-1`)).toBe(true);
    expect(text()).toContain('문서 본문 한 줄');
    expect(notCarried()).toEqual([]);
  });

  it('⭐a document of ANOTHER project is never asked for (the gateway would refuse it and hold the whole screen for 5 s): the pane says it is on the main computer', async () => {
    answerCards();
    extraLines = [agentLine(11, '먼 문서', { card: { kind: 'doc', ref: DOC_FAR } })];
    await open(`/chats/${ROOM}`);
    await act(async () => { (cardOf('doc')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(asked.filter((a) => a.url.startsWith('/api/docs?'))).toEqual([]);
    expect(document.querySelector('[data-testid="on-main-computer-doc"]')?.textContent).toContain('본체 컴퓨터');
    expect(notCarried()).toEqual([]);
  });

  it('⭐a refusal ends at its own card: the story the main computer refuses says so on that card only, the next card is drawn and the room still works', async () => {
    answerCards();
    extraLines = [agentLine(11, '먼 스토리', { card: { kind: 'story', ref: STORY_FAR } }), agentLine(12, '스토리 카드', { card: { kind: 'story', ref: STORY } })];
    await open(`/chats/${ROOM}`);
    const cards = [...document.querySelectorAll('[data-testid="chat-card-story"]')];
    expect(cards).toHaveLength(2);
    const faces = cards.map((c) => c.textContent ?? '');
    expect(faces.filter((t) => t.includes('걷기 스토리 카드'))).toHaveLength(1); // the card the server answered is drawn
    expect(faces.filter((t) => t.includes('찾을 수 없어요'))).toHaveLength(1); // the refused one says «not found» on ITS card (a thing not there and a thing not yours look the same)
    expect(document.querySelectorAll('[data-testid="chat-card-story"][data-card-state="hidden"]')).toHaveLength(1);
    expect(text()).toContain('보통 글'); // the room around them is still drawn
  });

  it('⭐a pairing of the WHOLE organization (no project) asks the server for the body of a document of any project: the one it may read opens, the one the server answers «no document» to ends at that card', async () => {
    answerCards();
    meAnswers = [() => json({ data: { ...ME, project_id: null, project_name: null } }), () => json({ data: { ...ME, project_id: null, project_name: null } })];
    extra['/api/docs'] = (url) => (url.includes('project_id=ffffffff-ffff-4fff-8fff-ffffffffffff')
      ? json({ error: { code: 'NOT_FOUND' } }, 404)
      : json({ data: { id: DOC, title: '계획 문서', slug: 'slug-1', content: '문서 본문 한 줄', project_id: ME.project_id } }));
    extraLines = [agentLine(11, '문서 카드', { card: { kind: 'doc', ref: DOC } }), agentLine(12, '먼 문서', { card: { kind: 'doc', ref: DOC_FAR } })];
    await open(`/chats/${ROOM}`);
    const [near, far] = [...document.querySelectorAll('[data-testid="chat-card-doc"]')] as HTMLElement[];
    await act(async () => { (near!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(text()).toContain('문서 본문 한 줄');
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&slug=slug-1`)).toBe(true);
    await act(async () => { (far!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(asked.some((a) => a.url.startsWith('/api/docs?project_id=ffffffff-ffff-4fff-8fff-ffffffffffff'))).toBe(true);
    expect(document.querySelector('[data-testid="on-main-computer-doc"]')).toBeNull(); // the page did not decide it was «elsewhere»: the server answered, and the room around still works
    expect(text()).toContain('보통 글');
    expect(notCarried()).toEqual([]);
  });

  it('⭐a pairing of the WHOLE organization never sends a project id the gateway would refuse (not a canonical lower-case id): no body request, the pane says it is on the main computer', async () => {
    answerCards();
    extra['/api/docs/preview'] = () => json(docPreview(DOC, 'NOT-A-CANONICAL-ID', '계획 문서'));
    meAnswers = [() => json({ data: { ...ME, project_id: null, project_name: null } })];
    extraLines = [agentLine(11, '문서 카드', { card: { kind: 'doc', ref: DOC } })];
    await open(`/chats/${ROOM}`);
    await act(async () => { (cardOf('doc')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(asked.filter((a) => a.url.startsWith('/api/docs?'))).toEqual([]);
    expect(document.querySelector('[data-testid="on-main-computer-doc"]')?.textContent).toContain('본체 컴퓨터');
    expect(notCarried()).toEqual([]);
  });

  it('⭐a pairing bound to ONE project never asks for a document of another project (the gateway would refuse it and hold the screen for 5 s)', async () => {
    answerCards();
    extraLines = [agentLine(11, '먼 문서', { card: { kind: 'doc', ref: DOC_FAR } })];
    await open(`/chats/${ROOM}`);
    await act(async () => { (cardOf('doc')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(asked.filter((a) => a.url.startsWith('/api/docs?'))).toEqual([]);
    expect(document.querySelector('[data-testid="on-main-computer-doc"]')).not.toBeNull();
  });

  it('⭐a REFUSED card of a story or a document keeps the line: its words would ask for the team members, rows the table does not carry', async () => {
    answerCards();
    extraLines = [agentLine(11, '막힌 카드', { card: { kind: 'story', ref: STORY, refused_for: AGENT } }), agentLine(12, '막힌 문서', { card: { kind: 'doc', ref: DOC, refused_for: AGENT } })];
    await open(`/chats/${ROOM}`);
    expect(document.querySelectorAll('[data-testid="on-main-computer-card"]')).toHaveLength(2);
    expect(asked.filter((a) => a.url.includes('team-members') || a.url.includes(STORY) || a.url.includes(DOC))).toEqual([]);
    expect(notCarried()).toEqual([]);
  });

  it('⭐the pane of a document and of a story draws no «전체 보기» (its screen is on the main computer: pressing it could only answer «open it there»); the pane itself still opens with its body', async () => {
    const viewAll = () => [...document.querySelectorAll('a')].filter((a) => /전체 보기/.test(a.textContent ?? ''));
    answerCards();
    extra[`/api/stories/${STORY}`] = () => json({ data: { id: STORY, title: '걷기 스토리 카드', status: 'in-progress', project_id: ME.project_id, description: '스토리 본문 한 줄' } });
    extraLines = [agentLine(11, '문서 카드', { card: { kind: 'doc', ref: DOC } }), agentLine(12, '스토리 카드', { card: { kind: 'story', ref: STORY } })];
    await open(`/chats/${ROOM}`);
    await act(async () => { (cardOf('doc')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(text()).toContain('문서 본문 한 줄');
    expect(viewAll()).toEqual([]);
    await act(async () => { (cardOf('story')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(text()).toContain('스토리 본문 한 줄');
    expect(viewAll()).toEqual([]);
    expect(notCarried()).toEqual([]);
  });

  it('⭐a chip of an epic inside the pane of a story opens nothing (its pane would ask a route the table refuses), while a chip of a story still opens', async () => {
    answerCards();
    extra[`/api/stories/${STORY}`] = () => json({ data: { id: STORY, title: '걷기 스토리 카드', status: 'in-progress', project_id: ME.project_id, description: `[에픽 이름](entity:epic:${EPIC}) 와 [다른 스토리](entity:story:${STORY_FAR})` } });
    extraLines = [agentLine(11, '스토리 카드', { card: { kind: 'story', ref: STORY } })];
    await open(`/chats/${ROOM}`);
    await act(async () => { (cardOf('story')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    const chip = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('에픽 이름')) as HTMLButtonElement | undefined;
    expect(chip, 'the chip is drawn as a name').toBeTruthy();
    expect(chip!.disabled).toBe(true);
    await act(async () => { chip!.click(); });
    await settle();
    expect(asked.filter((a) => a.url.includes(EPIC))).toEqual([]);
    expect(notCarried()).toEqual([]);
  });

  it('⭐a kind is readable here only with its rows: the readable kinds\' reads ARE rows of the table; the unreadable kinds\' reads are NOT (a row that lands makes this fail, so the kind gets added on purpose)', () => {
    const read: Record<string, string> = {
      story: '/api/stories/x', doc: '/api/docs/preview?q=x',
      epic: '/api/goals/x', task: '/api/tasks/x', sprint: '/api/sprints/x', artifact: '/api/visual-artifacts/preview?id=x', hypothesis: '/api/hypotheses/x', evidence: '/api/evidence/x',
    };
    for (const kind of CHAT_ONLY_CARD_KINDS) expect(carried('GET', read[kind]!), kind).toBe(true);
    for (const kind of Object.keys(read).filter((k) => !(CHAT_ONLY_CARD_KINDS as readonly string[]).includes(k))) expect(carried('GET', read[kind]!), kind).toBe(false);
  });
});

// story 5228 (AC2 · AC6) — the documents of this window, read only: a second screen next to the chats
const P2 = '33333333-3333-4333-8333-333333333334';
const DOC2 = '99999999-9999-4999-8999-999999999996';
const docRow = (id: string, title: string) => ({ id, title, slug: `slug-${id.slice(-1)}`, parent_id: null, is_folder: false, updated_at: '2026-12-22T00:00:00Z' });
// (a wide window's screens are the rows of its list column — the web shell's NavRow; a phone's are the cells of the bottom bar)
const tabDocs = () => document.querySelector('[data-nav-id="docs"]') as HTMLElement;
const tabChats = () => document.querySelector('[data-nav-id="chats"]') as HTMLElement;
const pressDocs = async () => { await act(async () => { tabDocs().click(); }); await settle(); };
const docRows = () => [...document.querySelectorAll('[data-testid="paired-docs-row"]')] as HTMLButtonElement[];
const answerDocs = (content = '문서 본문 한 줄') => {
  extra['/api/docs'] = (url) => {
    const q = new URL(url, 'http://x').searchParams;
    if (q.get('slug')) return json({ data: { id: DOC, title: q.get('slug') === 'other-slug' ? '다른 문서' : '계획 문서', slug: q.get('slug'), content: q.get('slug') === 'other-slug' ? '다른 문서의 본문' : content, project_id: q.get('project_id') } });
    const all = q.get('project_id') === P2 ? [docRow(DOC2, '둘째 프로젝트 문서')] : [docRow(DOC, '계획 문서'), { ...docRow(AGENT, '폴더'), is_folder: true }];
    const found = q.get('q') ? all.filter((d) => d.title.includes(q.get('q')!)) : all;
    return json({ data: found, meta: { hasMore: false, nextCursor: null } });
  };
  extra['/api/docs/preview'] = (url) => (url.includes('gone-slug') ? json({ data: null, error: { code: 'NOT_FOUND', message: 'no' }, meta: null }, 404)
    : url.includes('other-slug') ? json({ data: { id: DOC2, title: '다른 문서', slug: 'other-slug', projectId: ME.project_id, orgSlug: 'org', projectSlug: 'proj' } })
    : json(docPreview(url.includes(DOC2) ? DOC2 : DOC, url.includes(DOC2) ? P2 : ME.project_id!, url.includes(DOC2) ? '둘째 프로젝트 문서' : '계획 문서')));
};

describe('[SID:5228] sharing a document — the receiving side (a reference in a chat)', () => {
  const SHARED = `[계획 문서](entity:doc:${DOC})`;
  const refOf = (id: string, type: string) => [{ id: `rf-${id.slice(-1)}`, target_type: type, target_id: id, form: 'link' }];
  it('⭐a message of ONE reference to a document (a person\'s own words, not a server card) is drawn as the document\'s card from the rows the table carries; pressing it opens the document', async () => {
    answerCards();
    extraLines = [line(11, SHARED, { references: refOf(DOC, 'doc') })];
    await open(`/chats/${ROOM}`);
    expect(cardOf('doc')?.textContent).toContain('계획 문서');
    expect(asked.some((a) => a.url === `/api/docs/preview?q=${DOC}`)).toBe(true);
    await act(async () => { (cardOf('doc')!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&slug=slug-1`)).toBe(true);
    expect(text()).toContain('문서 본문 한 줄');
    expect(notCarried()).toEqual([]);
  });

  it('⭐the same for a story; an epic · a gate · an artifact stay their name (no card, nothing asked); a reference among other words stays its name too', async () => {
    answerCards();
    extraLines = [
      line(11, `[걷기 스토리 카드](entity:story:${STORY})`, { references: refOf(STORY, 'story') }),
      line(12, `[에픽 이름](entity:epic:${EPIC})`, { references: refOf(EPIC, 'epic') }),
      line(13, `말과 함께 ${SHARED} 끝`, { references: refOf(DOC, 'doc') }),
    ];
    await open(`/chats/${ROOM}`);
    expect(cardOf('story')?.textContent).toContain('걷기 스토리 카드');
    expect(text()).toContain('에픽 이름');
    expect(document.querySelectorAll('[data-testid="chat-card-epic"]')).toHaveLength(0);
    expect(asked.filter((a) => a.url.includes(EPIC))).toEqual([]);
    expect(cardOf('doc'), 'a reference among other words is not a card').toBeNull();
    expect(text()).toContain('말과 함께 계획 문서 끝');
    expect(notCarried()).toEqual([]);
  });

  it('⭐a reference the server did not keep (a ghost: the message has references, this one is not among them) stays its name — nothing is asked for it', async () => {
    answerCards();
    extraLines = [line(11, SHARED, { references: refOf(DOC_FAR, 'doc') })];
    await open(`/chats/${ROOM}`);
    expect(cardOf('doc')).toBeNull();
    expect(text()).toContain('계획 문서');
    expect(asked.filter((a) => a.url.includes(DOC))).toEqual([]);
  });

  it('⭐a story the main computer refuses ends at its own card (the next card is drawn, the room works)', async () => {
    answerCards();
    extraLines = [line(11, `[먼 스토리](entity:story:${STORY_FAR})`, { references: refOf(STORY_FAR, 'story') }), line(12, SHARED, { references: refOf(DOC, 'doc') })];
    await open(`/chats/${ROOM}`);
    expect(cardOf('doc')?.textContent).toContain('계획 문서');
    expect(notCarried()).toEqual([]);
  });
});

describe('[SID:5228] the documents screen (read only)', () => {
  it('⭐the chats are the first screen and ask nothing of the documents until «문서» is pressed; then a project-bound window lists ITS project only (no project list asked), folders left out', async () => {
    answerDocs();
    await open('/chats');
    expect(asked.filter((a) => a.url.startsWith('/api/docs') || a.url.startsWith('/api/projects'))).toEqual([]);
    await pressDocs();
    expect(asked.filter((a) => a.url.startsWith('/api/docs')).map((a) => a.url)).toEqual([`/api/docs?project_id=${ME.project_id}&limit=30`]);
    expect(asked.filter((a) => a.url.startsWith('/api/projects'))).toEqual([]);
    expect(docRows().map((r) => r.textContent)).toEqual(['계획 문서']);
    expect(notCarried()).toEqual([]);
  });

  it('⭐pressing a document reads it through the preview and the document of ITS project; nothing is written and there is no «전체 보기»', async () => {
    answerDocs();
    await open('/chats');
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); });
    await settle();
    expect(asked.some((a) => a.url === `/api/docs/preview?q=${DOC}`)).toBe(true);
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&slug=slug-1`)).toBe(true);
    expect(text()).toContain('문서 본문 한 줄');
    expect([...document.querySelectorAll('a')].filter((a) => /전체 보기/.test(a.textContent ?? ''))).toEqual([]);
    expect(asked.filter((a) => a.method !== 'GET' && !a.url.includes('/read'))).toEqual([]);
    expect(notCarried()).toEqual([]);
  });

  it('a search asks the same list with `q`; no match says so', async () => {
    answerDocs();
    await open('/chats');
    await pressDocs();
    const input = document.querySelector('[data-testid="paired-docs-search"]') as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { set.call(input, '없는말'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (document.querySelector('form[role="search"]') as HTMLFormElement).requestSubmit(); });
    await settle();
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&limit=30&q=${encodeURIComponent('없는말')}`)).toBe(true);
    expect(document.querySelector('[data-testid="paired-docs-empty"]')?.textContent).toContain('찾는 문서가 없어요');
    expect(notCarried()).toEqual([]);
  });

  it('⭐a whole-organization window asks the person\'s own projects (the one row of the list), lists the first, and a chosen project is the one asked', async () => {
    answerDocs();
    extra['/api/projects'] = () => json({ data: [{ id: ME.project_id, name: '첫 프로젝트', slug: 'a' }, { id: P2, name: '둘째 프로젝트', slug: 'b' }], meta: null });
    meAnswers.push(() => json({ data: { ...ME, project_id: null, project_name: null } }));
    await open('/chats');
    await pressDocs();
    expect(asked.filter((a) => a.url.startsWith('/api/projects')).map((a) => a.url)).toEqual(['/api/projects']);
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&limit=30`)).toBe(true);
    const pick = document.querySelector('[data-testid="paired-docs-project"]') as HTMLSelectElement;
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => { set.call(pick, P2); pick.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
    expect(asked.some((a) => a.url === `/api/docs?project_id=${P2}&limit=30`)).toBe(true);
    expect(docRows().map((r) => r.textContent)).toEqual(['둘째 프로젝트 문서']);
    expect(notCarried()).toEqual([]);
  });

  it('a refused project list says so in one line and offers to ask again (an older main-computer app); no document is asked without a project', async () => {
    answerDocs();
    extra['/api/projects'] = () => json({ error: { code: 'refused' } }, 403);
    meAnswers.push(() => json({ data: { ...ME, project_id: null, project_name: null } }));
    await open('/chats');
    await pressDocs();
    expect(document.querySelector('[data-testid="paired-docs-projects-failed"]')?.textContent).toContain('프로젝트 목록을 불러오지 못했어요');
    expect(asked.filter((a) => a.url.startsWith('/api/docs'))).toEqual([]);
  });

  it('the tabs are the only way between the two screens and the chat screen stays mounted (its room is not asked again)', async () => {
    answerDocs();
    await open(`/chats/${ROOM}`);
    const before = asked.filter((a) => a.url === `/api/conversations/${ROOM}/messages`).length;
    const lineNode = [...document.querySelectorAll('p, span, div')].find((e) => e.children.length === 0 && e.textContent === '보통 글')!;
    expect(lineNode, 'the line is drawn').toBeTruthy();
    await pressDocs();
    expect(lineNode.isConnected, 'still in the page while the documents are shown').toBe(true);
    await act(async () => { tabChats().click(); });
    await settle();
    expect(asked.filter((a) => a.url === `/api/conversations/${ROOM}/messages`).length).toBe(before);
    expect(lineNode.isConnected && text().includes('보통 글'), 'the very same line, not a new drawing').toBe(true);
  });
});

describe('[SID:5228] links and chips inside a document body (the documents screen)', () => {
  const linkIn = (href: string) => document.querySelector(`[data-testid="paired-docs-reading"] a[href="${href}"]`) as HTMLAnchorElement | null;
  const readFirst = async (content: string) => {
    answerDocs(content);
    await open('/chats');
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); });
    await settle();
  };

  it('⭐a link to another DOCUMENT opens it in the reading pane (its preview and its document are asked; no «open it on the main computer» line); the pane then shows that document', async () => {
    await readFirst('본문 [다른 문서](/org/proj/docs/other-slug/view) 끝');
    expect(linkIn('/org/proj/docs/other-slug/view'), 'the link is drawn').toBeTruthy();
    await act(async () => { linkIn('/org/proj/docs/other-slug/view')!.click(); });
    await settle();
    expect(asked.some((a) => a.url === '/api/docs/preview?q=other-slug')).toBe(true);
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&slug=other-slug`)).toBe(true);
    expect(text()).toContain('다른 문서의 본문');
    expect(text()).not.toContain('본체 컴퓨터에서 열어 주세요');
    expect(window.location.pathname).toBe('/chats');
    expect(notCarried()).toEqual([]);
  });

  it('a link whose slug is a broken escape opens nothing and still gets the one «open it on the main computer» line (it must not be swallowed)', async () => {
    await readFirst('본문 [깨진](/org/proj/docs/%E0%A4%A/view) 끝');
    const broken = [...document.querySelectorAll('[data-testid="paired-docs-reading"] a')].find((x) => x.textContent === '깨진') as HTMLAnchorElement | undefined;
    expect(broken, 'the link is drawn: ' + document.querySelector('[data-testid="paired-docs-reading"]')?.innerHTML.slice(0, 400)).toBeTruthy();
    await act(async () => { broken!.click(); });
    await settle();
    expect(text()).toContain('이 화면은 본체 컴퓨터에서 열어 주세요');
    expect(asked.filter((a) => a.url.startsWith('/api/docs/preview') && a.url.includes('%E0'))).toEqual([]);
  });

  it('a flat `/docs/{slug}` link opens the same way', async () => {
    await readFirst('본문 [다른 문서](/docs/other-slug) 끝');
    await act(async () => { linkIn('/docs/other-slug')!.click(); });
    await settle();
    expect(text()).toContain('다른 문서의 본문');
  });

  it('⭐a link to a screen this window does not have (a board) is the ONE case that says «open it on the main computer»', async () => {
    await readFirst('본문 [보드](/org/proj/board) 끝');
    await act(async () => { linkIn('/org/proj/board')!.click(); });
    await settle();
    expect(text()).toContain('이 화면은 본체 컴퓨터에서 열어 주세요');
    expect(window.location.pathname).toBe('/chats');
    expect(asked.filter((a) => a.url.startsWith('/api/docs/preview') && a.url.includes('board'))).toEqual([]);
  });

  it('⭐a chip of a document in a body opens in the pane too — no window over the screen', async () => {
    await readFirst(`본문 [다른 문서](entity:doc:${DOC2}) 끝`);
    const chip = [...document.querySelectorAll('[data-testid="paired-docs-reading"] button')].find((b) => b.textContent?.includes('다른 문서')) as HTMLButtonElement | undefined;
    expect(chip, 'the chip is drawn').toBeTruthy();
    await act(async () => { chip!.click(); });
    await settle();
    expect(asked.some((a) => a.url === `/api/docs/preview?q=${DOC2}`)).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(notCarried()).toEqual([]);
  });

  it('a document that is not there says so as «이 문서를 찾지 못했어요» (not the main computer\'s doing)', async () => {
    await readFirst('본문 [없는 문서](/org/proj/docs/gone-slug/view) 끝');
    await act(async () => { linkIn('/org/proj/docs/gone-slug/view')!.click(); });
    await settle();
    expect(text()).toContain('이 문서를 찾지 못했어요');
    expect(text()).not.toContain('본체 컴퓨터');
  });

  it('on a phone the way back is «목록으로» alone: the pane\'s ✕ is for the wide screen only; «목록으로» empties the pane', async () => {
    await readFirst('본문');
    const close = [...document.querySelectorAll('[data-testid="paired-docs-reading"] button')].find((b) => b.getAttribute('aria-label') === '닫기') as HTMLElement;
    expect(close.className).toContain('max-lg:hidden');
    const back = document.querySelector('[data-testid="paired-docs-back"]') as HTMLButtonElement;
    expect(back).toBeTruthy();
    await act(async () => { back.click(); });
    await settle();
    expect(document.querySelector('[data-testid="paired-docs-back"]')).toBeNull();
  });

  it('a long title carries its whole text as a hover title; the chat list head (the tab already says «대화») is for reading aloud only', async () => {
    answerDocs();
    await open('/chats');
    expect(document.querySelector('[data-testid="chat-list-head"]')?.className).toContain('sr-only');
    await pressDocs();
    expect(docRows()[0]!.querySelector('span')?.getAttribute('title')).toBe('계획 문서');
  });
});


// story 5228 (AC7 · PR 2) — the documents screen WRITES: a document's title and Markdown text, and a new document
const BASE_AT = '2026-12-22T00:00:00.000000Z';
const NEXT_AT = '2026-12-22T00:00:05.000000Z';
const NEW_DOC = '99999999-9999-4999-8999-999999999995';
const docField = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLInputElement & HTMLTextAreaElement;
const writeInto = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const press = async (id: string) => { await act(async () => { docField(id).click(); }); await settle(); };
const patchesSent = () => sent.filter((w) => w.method === 'PATCH');
/** wait for something to be true (polled; a generous bound, not a delay): the autosave fires when its timer does */
const until = async (cond: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); expect(cond()).toBe(true); };
const quiet = async () => { await act(async () => { await new Promise((r) => setTimeout(r, AUTOSAVE_MS + 800)); }); await settle(); }; // (nothing is expected to happen: wait past the autosave timer with room to spare)
/** the documents: the list, the preview, the document (with its format and `updated_at`), and what a write is answered with */
/** a read or a write held until a test lets it go (the answer comes only then) */
let held: { latest: Promise<void> | null; patch: Promise<void> | null } = { latest: null, patch: null };
const later = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };
const answerEdit = (o: { format?: string; patch?: (body: Record<string, unknown>, n: number) => Response; post?: (body: Record<string, unknown>) => Response } = {}) => {
  answerDocs();
  let at = BASE_AT; // (what the server holds: it moves when a save is taken)
  const stored = { title: '계획 문서', content: '문서 본문 한 줄' }; // … and so does the text
  const preview = extra['/api/docs/preview']!;
  extra['/api/docs/preview'] = (url, init) => (url.includes(NEW_DOC) ? json(docPreview(NEW_DOC, ME.project_id!, '새로 만든 문서')) : preview(url, init));
  const list = extra['/api/docs']!;
  extra['/api/docs'] = (url, init) => {
    if ((init?.method ?? 'GET').toUpperCase() === 'POST') return o.post ? o.post(JSON.parse(String(init!.body))) : json({ data: { id: NEW_DOC, title: '새로 만든 문서', slug: 'untitled-1' } }, 201);
    const q = new URL(url, 'http://x').searchParams;
    if (q.get('slug')) { const hold = held.latest; held.latest = null; if (hold) return hold.then(() => json({ data: { id: DOC, title: stored.title, slug: q.get('slug'), content: stored.content, content_format: 'markdown', updated_at: at, project_id: q.get('project_id') } })); }
    if (q.get('slug')) return json({ data: { id: q.get('slug') === 'slug-5' ? NEW_DOC : DOC, title: q.get('slug') === 'slug-5' ? '새로 만든 문서' : stored.title, slug: q.get('slug'), content: q.get('slug') === 'slug-5' ? '' : stored.content, content_format: o.format ?? 'markdown', updated_at: at, project_id: q.get('project_id') } });
    return list(url, init);
  };
  extra[`/api/docs/${DOC}`] = (_url, init) => { const answer = o.patch ? o.patch(JSON.parse(String(init!.body)), patchesSent().length) : json({ id: DOC, updated_at: NEXT_AT }); const hold = held.patch; held.patch = null; const body = JSON.parse(String(init!.body)) as { title?: string; content?: string };
    const settled = (a: Response) => { if (a.ok) { at = NEXT_AT; if (body.title !== undefined) stored.title = body.title; if (body.content !== undefined) stored.content = body.content; } return a; }; const done = settled(answer); /* (the server takes the write when it ARRIVES; only the answer is held) */ return hold ? hold.then(() => done) : done; };
  return { another: (title: string, content: string, when: string) => { stored.title = title; stored.content = content; at = when; } }; // (what another device saved)
};
const openEditor = async () => {
  await open('/chats'); await pressDocs();
  await act(async () => { docRows()[0]!.click(); }); await settle();
  await press('paired-docs-edit');
};

describe('[SID:5228] AC7 the documents screen writes (title + Markdown text)', () => {
  it('⭐«고치기» opens the title and the text of the document as fields (read the way the reading pane reads it); nothing is written until something is typed', async () => {
    answerEdit();
    await openEditor();
    expect(docField('paired-doc-edit-title').value).toBe('계획 문서');
    expect(docField('paired-doc-edit-content').value).toBe('문서 본문 한 줄');
    expect(asked.some((a) => a.url === `/api/docs/preview?q=${DOC}`)).toBe(true);
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&slug=slug-1`)).toBe(true);
    expect(sent).toEqual([]);
    expect(notCarried()).toEqual([]);
  });

  it('⭐going back saves what was typed with the base it was read at (`expected_updated_at`), title and text only; the next save goes from the base the server answered', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '고친 본문');
    await press('paired-doc-edit-back');
    expect(patchesSent().map((w) => [w.url, JSON.parse(w.body!)])).toEqual([[`/api/docs/${DOC}`, { content: '고친 본문', expected_updated_at: BASE_AT }]]);
    // the pane reads again after the save (a new reading of the document is asked), and a second round goes from the NEW base
    await press('paired-docs-edit');
    await writeInto(docField('paired-doc-edit-title'), '새 제목');
    await press('paired-doc-edit-back');
    expect(patchesSent().map((w) => JSON.parse(w.body!))[1]).toEqual({ title: '새 제목', expected_updated_at: NEXT_AT });
    expect(notCarried()).toEqual([]);
  });

  it('⭐a title typed in the editor is the heading of the reading pane when the person goes back (the heading no longer keeps the title the document was opened with)', async () => {
    answerEdit();
    await openEditor();
    expect((document.querySelector('[data-testid="paired-docs-reading"]') as HTMLElement).textContent).not.toContain('윈도에서 고친 제목');
    await writeInto(docField('paired-doc-edit-title'), '윈도에서 고친 제목');
    await press('paired-doc-edit-back');
    expect(patchesSent().length).toBe(1);
    expect((document.querySelector('[data-testid="paired-docs-reading"]') as HTMLElement).textContent).toContain('윈도에서 고친 제목');
    expect(notCarried()).toEqual([]);
  });

  it('⭐a save of the document that was LEFT is answered late: its title is no heading of the document shown now', async () => {
    answerEdit();
    const gate = later(); held.patch = gate.p;
    await openEditor();
    await writeInto(docField('paired-doc-edit-title'), '떠난 문서의 제목');
    await press('paired-doc-edit-back'); // (the save is sent and held)
    expect(patchesSent().length).toBe(1);
    await press('paired-docs-new');
    await writeInto(docField('paired-docs-new-title'), '새로 만든 문서');
    await act(async () => { (document.querySelector('[data-testid="paired-docs-new-form"]') as HTMLFormElement).requestSubmit(); }); await settle();
    gate.go(); await settle(); await settle();
    const pane = (document.querySelector('[data-testid="paired-docs-reading"]') as HTMLElement).textContent ?? '';
    expect(pane).not.toContain('떠난 문서의 제목');
    expect(pane).toContain('새로 만든 문서');
  }, 12_000);

  it('⭐a typed text is saved by itself after a pause (autosave), once; the state line says so', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '쓰는 중');
    expect(docField('paired-doc-edit-status').textContent).toBe('저장하지 않았어요');
    expect(patchesSent()).toEqual([]);
    await until(() => patchesSent().length === 1);
    await settle();
    expect(docField('paired-doc-edit-status').textContent).toBe('저장했어요');
  }, 10_000);

  it('⭐the editor tidying what it opened (an empty last paragraph…) is no edit: nothing is saved, the line stays «저장했어요»; the NEXT typed text is still saved (with the tidied text as its base)', async () => {
    answerEdit();
    await openEditor();
    await act(async () => { (document.querySelector('[data-testid="stub-editor-tidies"]') as HTMLButtonElement).click(); });
    await quiet();
    expect(patchesSent()).toEqual([]);
    expect(docField('paired-doc-edit-status').textContent).toBe('저장했어요');
    const tidied = docField('paired-doc-edit-content').value;
    expect(tidied.endsWith('\n')).toBe(true); // (the tidied text is what the editor now shows)
    await writeInto(docField('paired-doc-edit-content'), `${tidied}x`);
    await writeInto(docField('paired-doc-edit-content'), tidied); // typed and taken back: the text equals the TIDIED base again — no edit left
    expect(docField('paired-doc-edit-status').textContent).toBe('저장했어요');
    await quiet();
    expect(patchesSent()).toEqual([]);
    await writeInto(docField('paired-doc-edit-content'), '고친 글');
    await until(() => patchesSent().length === 1);
    expect((JSON.parse(patchesSent()[0]!.body ?? '{}') as { content?: string }).content).toBe('고친 글');
  }, 12_000);

  it('⭐another editor got there first (409): what was typed STAYS in the field, no overwrite is offered; «최신본 불러오기» puts the latest in and keeps what was typed below, copyable', async () => {
    answerEdit({ patch: () => json({ error: { code: 'DOC_CONFLICT', current_updated_at: NEXT_AT } }, 409) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '내가 쓴 글');
    await until(() => document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status') === 'conflict');
    await settle();
    expect(document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status')).toBe('conflict');
    expect(docField('paired-doc-edit-content').value).toBe('내가 쓴 글');
    expect(text()).not.toMatch(/덮어/);
    expect(patchesSent().every((w) => !('force_overwrite' in JSON.parse(w.body!)))).toBe(true);
    await press('paired-doc-edit-latest');
    expect(docField('paired-doc-edit-content').value).toBe('문서 본문 한 줄');
    expect((document.querySelector('[data-testid="paired-doc-edit-mine-text"]') as HTMLTextAreaElement).value).toContain('내가 쓴 글');
    // (while that box is up, the state line must not say «saved»: the person's own words are NOT saved)
    expect(docField('paired-doc-edit-status').textContent).toBe('내 글은 아직 저장 안 됐어요');
    expect(text()).toContain('최신본을 불러오기 전에 쓴 글');
  }, 10_000);

  it('⭐the box of «what I wrote before loading the latest» belongs to that one editor: leaving the document and opening it again shows no old box', async () => {
    answerEdit({ patch: () => json({ error: { code: 'DOC_CONFLICT', current_updated_at: NEXT_AT } }, 409) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '앞 장면의 글');
    await until(() => document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status') === 'conflict');
    await press('paired-doc-edit-latest');
    expect(document.querySelector('[data-testid="paired-doc-edit-mine"]')).not.toBeNull();
    await act(async () => { tabChats().click(); }); await settle();
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    expect(document.querySelector('[data-testid="paired-doc-edit-mine"]')).toBeNull();
  }, 15_000);

  it('⭐the person may not edit this document (403): the text stays where it is, no further save is tried on its own, and leaving and coming back gives the text back', async () => {
    answerEdit({ patch: () => json({ error: { code: 'forbidden' } }, 403) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '쓰다 만 글');
    await press('paired-doc-edit-back');
    expect(patchesSent().length).toBe(1);
    expect(document.querySelector('[data-testid="paired-doc-edit"]')).not.toBeNull(); // (a save that is refused keeps the person here: the line says why)
    expect(document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status')).toBe('forbidden');
    await press('paired-doc-edit-back'); // (pressed again it leaves; the text is kept as a draft)
    expect(document.querySelector('[data-testid="paired-doc-edit"]')).toBeNull();
    await press('paired-docs-edit');
    expect(docField('paired-doc-edit-content').value).toBe('쓰다 만 글');
    expect(text()).toContain('저장하지 못한 글을 되살렸어요');
  });

  it('⭐a 403 on a save leaves the field as typed and says it in one line; typing more makes NO new request on its own', async () => {
    answerEdit({ patch: () => json({ error: { code: 'forbidden' } }, 403) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '첫 글');
    await until(() => document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status') === 'forbidden');
    await settle();
    expect(document.querySelector('[data-testid="paired-doc-edit-banner"]')?.textContent).toContain('이 문서는 고칠 수 없어요');
    expect(docField('paired-doc-edit-content').value).toBe('첫 글');
    await writeInto(docField('paired-doc-edit-content'), '첫 글 그리고 둘째');
    await quiet();
    await settle();
    expect(patchesSent().length).toBe(1);
    expect(docField('paired-doc-edit-content').value).toBe('첫 글 그리고 둘째');
  }, 12_000);

  it('⭐the size guard counts the JSON the request really is: a text whose letters are under the cap but whose quotes and line breaks are not is NOT sent', async () => {
    answerEdit();
    await openEditor();
    // 40,000 quotes = 40,000 letters (under 65,432) but 80,000 bytes once written as JSON (each is `\"`)
    await writeInto(docField('paired-doc-edit-content'), '"'.repeat(40_000));
    await press('paired-doc-edit-back');
    expect(patchesSent()).toEqual([]);
    expect(text()).toContain('이 화면에서 저장하기에 너무 길어요');
    expect(docField('paired-doc-edit-content').value.length).toBe(40_000);
    // …and what fits is sent: 30,000 quotes are 60,000 bytes plus the small rest
    await writeInto(docField('paired-doc-edit-content'), '"'.repeat(30_000));
    await press('paired-doc-edit-back');
    expect(patchesSent().length).toBe(1);
  });

  it('⭐an older main computer refuses a body over one record with «message_too_long» (422): the one line says to update it, the text stays; the same 422 on a small body is just «not saved now»', async () => {
    answerEdit({ patch: () => json({ error: { code: 'message_too_long' } }, 422) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), 'a'.repeat(20_000));
    await press('paired-doc-edit-back');
    expect(document.querySelector('[data-testid="paired-doc-edit-banner"]')?.textContent).toMatch(/^저장하지 못했어요 — 본체 컴퓨터 앱을 업데이트하면 긴 문서도 고칠 수 있어요/);
    expect(docField('paired-doc-edit-retry').textContent).toBe('본체 업데이트 뒤 다시 저장');
    expect(docField('paired-doc-edit-content').value.length).toBe(20_000);
  });

  it('a save the server refuses as a big cut (400) says so and keeps the text; a document in another format is not opened for editing', async () => {
    answerEdit({ patch: () => json({ error: { code: 'bad' } }, 400) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '');
    await press('paired-doc-edit-back');
    expect(text()).toContain('크게 줄어드는 저장은 이 화면에서 할 수 없어요');
    expect(docField('paired-doc-edit-content').value).toBe('');
    sent.length = 0;
  });

  it('⭐an HTML document is opened in the editor in its own format (it used to be «본체에서 고쳐 주세요»); only a format that is neither Markdown nor HTML is not', async () => {
    answerEdit({ format: 'html' });
    await openEditor();
    expect(docField('paired-doc-edit-content').dataset['format']).toBe('html');
    expect(document.querySelector('[data-testid="paired-doc-edit-format"]')).toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container);
    answerEdit({ format: 'markdown' });
    await openEditor();
    expect(docField('paired-doc-edit-content').dataset['format']).toBe('markdown');
  });

  it('a document that is not Markdown nor HTML is not opened for editing: «본체에서 고쳐 주세요» and no field', async () => {
    answerEdit({ format: 'pdf' });
    await openEditor();
    expect(document.querySelector('[data-testid="paired-doc-edit-format"]')?.textContent).toContain('본체에서 고쳐 주세요');
    expect(document.querySelector('[data-testid="paired-doc-edit-content"]')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('⭐a new document: a title in the project shown makes `POST /api/docs` with that project and the title (no slug · no org · no folder flag), then opens it for editing', async () => {
    answerEdit();
    await open('/chats'); await pressDocs();
    await press('paired-docs-new');
    await writeInto(docField('paired-docs-new-title'), '새로 만든 문서');
    await act(async () => { (document.querySelector('[data-testid="paired-docs-new-form"]') as HTMLFormElement).requestSubmit(); });
    await settle();
    expect(sent.map((w) => [w.method, w.url, JSON.parse(w.body!)])).toEqual([['POST', '/api/docs', { project_id: ME.project_id, title: '새로 만든 문서', content: '' }]]);
    expect(document.querySelector('[data-testid="paired-doc-edit"]')).not.toBeNull();
    expect(docField('paired-doc-edit-title').value).toBe('새로 만든 문서');
    expect(notCarried()).toEqual([]);
  });

  it('⭐«최신본 불러오기»: what is typed WHILE the latest is being read goes into the kept text (nothing typed can vanish)', async () => {
    answerEdit({ patch: () => json({ error: { code: 'DOC_CONFLICT', current_updated_at: NEXT_AT } }, 409) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '먼저 쓴 글');
    await until(() => document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status') === 'conflict');
    const gate = later(); held.latest = gate.p;
    await act(async () => { docField('paired-doc-edit-latest').click(); });
    await writeInto(docField('paired-doc-edit-content'), '먼저 쓴 글 + 읽는 동안 쓴 글');
    gate.go(); await settle();
    expect((document.querySelector('[data-testid="paired-doc-edit-mine-text"]') as HTMLTextAreaElement).value).toContain('읽는 동안 쓴 글');
  }, 12_000);

  it('⭐an editor that was LEFT: its late save answer neither deletes nor rewrites the draft a newer editor of the same document keeps', async () => {
    answerEdit({ patch: (_b, n) => (n === 2 ? json({ error: { code: 'x' } }, 500) : json({ id: DOC, updated_at: NEXT_AT })) }); // (the newer editor's own save is refused: its draft must stay)
    const gate = later(); held.patch = gate.p;
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), 'A');
    await act(async () => { tabChats().click(); }); await settle(); // (left: the one try is sent and held)
    expect(patchesSent().length).toBe(1);
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    expect(docField('paired-doc-edit-content').value).toBe('A'); // (the draft of the editor that was left)
    await writeInto(docField('paired-doc-edit-content'), 'B');
    await act(async () => { tabChats().click(); }); await settle(); // (the newer editor is left too: its draft is B)
    gate.go(); await settle(); // (the old editor's save is answered now)
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    expect(docField('paired-doc-edit-content').value).toBe('B');
  }, 12_000);

  it('⭐a save answered AFTER the editor was left starts no autosave of its own, though more was typed while it was in flight', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), 'A');
    const gate = later(); held.patch = gate.p;
    await until(() => patchesSent().length === 1); // (the autosave is sent and held)
    await writeInto(docField('paired-doc-edit-content'), 'AB');
    await act(async () => { tabChats().click(); }); await settle();
    gate.go(); await quiet();
    expect(patchesSent().length).toBe(1);
  }, 12_000);

  it('⭐what was typed on the way out and DID get saved is not given back as a draft (and the next save goes from the new base, not from the draft\'s old one)', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), 'A');
    await act(async () => { tabChats().click(); }); await settle(); // (left: the one try is made and the server takes it)
    expect(patchesSent().length).toBe(1);
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    expect(docField('paired-doc-edit-content').value).toBe('A');
    expect(text()).not.toContain('저장하지 못한 글을 되살렸어요');
    await writeInto(docField('paired-doc-edit-content'), 'AB');
    await press('paired-doc-edit-back');
    expect(patchesSent().map((w) => JSON.parse(w.body!).expected_updated_at)).toEqual([BASE_AT, NEXT_AT]);
  });

  it('⭐leaving while a save is in flight: more typed meanwhile is given back with the base the save made (no false conflict), and a text reverted meanwhile is not lost', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), 'A');
    const gate = later(); held.patch = gate.p;
    await until(() => patchesSent().length === 1);
    await writeInto(docField('paired-doc-edit-content'), 'AB');
    await act(async () => { tabChats().click(); }); await settle();
    gate.go(); await settle(); // (the save of A lands: the server holds A at the new base)
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    expect(docField('paired-doc-edit-content').value).toBe('AB');
    await press('paired-doc-edit-back');
    expect(patchesSent().map((w) => JSON.parse(w.body!).expected_updated_at)).toEqual([BASE_AT, NEXT_AT]); // (from the base A made — no conflict with the person's own save)
  }, 15_000);

  it('⭐leaving while a save is in flight, after typing back the ORIGINAL text: the save lands, and the original text is still what comes back (not the server\'s A)', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), 'A');
    const gate = later(); held.patch = gate.p;
    await until(() => patchesSent().length === 1);
    await writeInto(docField('paired-doc-edit-content'), '문서 본문 한 줄');
    await act(async () => { tabChats().click(); }); await settle();
    gate.go(); await settle();
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    expect(docField('paired-doc-edit-content').value).toBe('문서 본문 한 줄');
  }, 15_000);

  it('⭐the answer of a «최신본 불러오기» that comes after the editor was left does not delete the draft a newer editor keeps', async () => {
    answerEdit({ patch: () => json({ error: { code: 'DOC_CONFLICT', current_updated_at: NEXT_AT } }, 409) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), 'X');
    await until(() => document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status') === 'conflict');
    const gate = later(); held.latest = gate.p;
    await act(async () => { docField('paired-doc-edit-latest').click(); });
    await act(async () => { tabChats().click(); }); await settle(); // (left while the latest is still being read)
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    await writeInto(docField('paired-doc-edit-content'), 'Y');
    await act(async () => { tabChats().click(); }); await settle(); // (the newer editor is left: its draft is Y)
    gate.go(); await settle();
    await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    await press('paired-docs-edit');
    expect(docField('paired-doc-edit-content').value).toBe('Y');
  }, 15_000);

  it('⭐a title too long for one request (counted as JSON) is not sent: one line, the form stays', async () => {
    answerEdit();
    await open('/chats'); await pressDocs();
    await press('paired-docs-new');
    await writeInto(docField('paired-docs-new-title'), 't'.repeat(66_000));
    await act(async () => { (document.querySelector('[data-testid="paired-docs-new-form"]') as HTMLFormElement).requestSubmit(); });
    await settle();
    expect(sent).toEqual([]);
    expect(document.querySelector('[data-testid="paired-docs-new-said"]')?.textContent).toContain('제목이 너무 길어요');
  });

  it('a new document the server refuses says why in one line and keeps the form (403 · 409 · other)', async () => {
    for (const [status, said] of [[403, '여기서는 문서를 만들 수 없어요'], [409, '같은 이름의 문서가 이미 있어요'], [500, '문서를 만들지 못했어요']] as const) {
      sent.length = 0;
      answerEdit({ post: () => json({ error: { code: 'x' } }, status) });
      await open('/chats'); await pressDocs();
      await press('paired-docs-new');
      await writeInto(docField('paired-docs-new-title'), '이름');
      await act(async () => { (document.querySelector('[data-testid="paired-docs-new-form"]') as HTMLFormElement).requestSubmit(); });
      await settle();
      expect(document.querySelector('[data-testid="paired-docs-new-said"]')?.textContent, String(status)).toContain(said);
      expect(docField('paired-docs-new-title').value).toBe('이름');
      await act(async () => { root.unmount(); }); root = createRoot(container);
    }
  });

  it('⭐leaving the documents for the chats saves what was typed (the editor is left: one try, and the text is kept as a draft either way)', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '쓰다가 대화로');
    await act(async () => { tabChats().click(); });
    await settle();
    expect(patchesSent().map((w) => JSON.parse(w.body!))).toEqual([{ content: '쓰다가 대화로', expected_updated_at: BASE_AT }]);
  });

  it('⭐a whole editing session asks only rows of the table: preview · document · PATCH · POST, and nothing else is written', async () => {
    answerEdit();
    await openEditor();
    await writeInto(docField('paired-doc-edit-title'), '다른 제목');
    await press('paired-doc-edit-back');
    expect(notCarried()).toEqual([]);
    expect([...new Set(sent.map((w) => `${w.method} ${w.url.replace(DOC, '{id}')}`))]).toEqual(['PATCH /api/docs/{id}']);
  });
});

describe('[SID:5228] sharing a document — the sending side (# finds a document, «카드로 보이기» sends its card)', () => {
  const typeIn = async (v: string) => {
    const box = document.querySelector('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, v); box.setSelectionRange(v.length, v.length); box.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  const offeredDocs = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((o) => o.textContent ?? '');
  const posts = () => vi.mocked(fetch).mock.calls.filter(([u, i]) => String(u).endsWith('/messages') && i?.method === 'POST');

  it('⭐«#» asks the document LIST of the paired project (the one search its table carries — limit 10, with the letters) and offers its documents, folders left out; `/api/entities/search` is never asked', async () => {
    answerDocs();
    await open(`/chats/${ROOM}`);
    await typeIn('#계');
    await until(() => offeredDocs().length > 0);
    expect(offeredDocs().join('|')).toContain('계획 문서');
    await typeIn('#'); // (no letters: the whole list comes, the folder among it — the picker leaves it out)
    await until(() => offeredDocs().join('|').includes('계획 문서') && asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&limit=10`));
    expect(offeredDocs().join('|')).not.toContain('폴더');
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&limit=10&q=${encodeURIComponent('계')}`)).toBe(true);
    expect(asked.filter((a) => a.url.includes('/api/entities/search'))).toEqual([]);
    expect(notCarried()).toEqual([]);
  }, 12_000);

  it('⭐«카드로 보이기» sends ONE message that is the reference token alone, by the one road every message takes (content + nonce, nothing else); the draft stays', async () => {
    answerDocs();
    await open(`/chats/${ROOM}`);
    await typeIn('먼저 쓴 말 #계');
    await until(() => offeredDocs().length > 0);
    const before = posts().length;
    await act(async () => { (document.querySelector('[data-testid="entity-show-as-card"]') as HTMLButtonElement).click(); });
    await settle();
    expect(posts().length).toBe(before + 1);
    const body = JSON.parse(String(posts()[before]![1]!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ content: `[계획 문서](entity:doc:${DOC})`, client_nonce: expect.any(String) });
    expect(Object.keys(body).sort()).toEqual(['client_nonce', 'content']);
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('먼저 쓴 말 ');
    expect(notCarried()).toEqual([]);
  }, 12_000);

  it('⭐picking the row itself writes the token into the draft; the message that goes out carries the words and the token (a plain send)', async () => {
    answerDocs();
    await open(`/chats/${ROOM}`);
    await typeIn('이 문서 #계');
    await until(() => offeredDocs().length > 0);
    await act(async () => { document.querySelector('[role="listbox"] [role="option"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toContain(`[계획 문서](entity:doc:${DOC})`);
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="chat-send"]')!.click(); });
    await settle();
    const last = posts().at(-1)!;
    expect(JSON.parse(String(last[1]!.body)).content).toContain(`(entity:doc:${DOC})`);
    expect(notCarried()).toEqual([]);
  }, 12_000);

  const wholeOrg = () => { meAnswers.push(() => json({ data: { ...ME, project_id: null, project_name: null } })); };
  const noticeOf = () => document.querySelector('[data-testid="entity-picker-notice"]')?.textContent ?? '';

  it('⭐a whole-organization window looks in the project OF THE ROOM (the same list row; the id in its spelling) and sends the card the same way', async () => {
    answerDocs();
    wholeOrg();
    await open(`/chats/${ROOM}`);
    expect(document.querySelector('textarea')!.placeholder).toBe(ko.chats.chatOnlyInputPlaceholder);
    await typeIn('#계');
    await until(() => offeredDocs().length > 0);
    expect(offeredDocs().join('|')).toContain('계획 문서');
    expect(asked.some((a) => a.url === `/api/docs?project_id=${ME.project_id}&limit=10&q=${encodeURIComponent('계')}`)).toBe(true);
    expect(asked.filter((a) => a.url.includes('/api/entities/search'))).toEqual([]);
    expect(noticeOf()).toBe('');
    const before = posts().length;
    await act(async () => { (document.querySelector('[data-testid="entity-show-as-card"]') as HTMLButtonElement).click(); });
    await settle();
    expect(JSON.parse(String(posts()[before]![1]!.body))).toMatchObject({ content: `[계획 문서](entity:doc:${DOC})` });
    expect(notCarried()).toEqual([]);
  }, 12_000);

  it('⭐a whole-organization window in a room with NO project says so (a line, not a blank) and asks nothing', async () => {
    answerDocs();
    wholeOrg();
    const r = room as { project_id: string | null };
    const kept = r.project_id; r.project_id = null;
    try {
      await open(`/chats/${ROOM}`);
      await typeIn('#계');
      await until(() => noticeOf() !== '');
      expect(noticeOf()).toBe(ko.chats.entityDocsNoProject);
      expect(offeredDocs()).toEqual([]);
      await act(async () => { await new Promise((r2) => setTimeout(r2, 500)); });
      expect(asked.filter((a) => a.url.startsWith('/api/docs') || a.url.includes('/api/entities/search'))).toEqual([]);
    } finally { r.project_id = kept; }
  }, 12_000);

  it('a whole-organization window never sends a room project id the gateway would refuse (not a canonical id → the same line, no request)', async () => {
    answerDocs();
    wholeOrg();
    const r = room as { project_id: string | null };
    const kept = r.project_id; r.project_id = 'Not-A-Canonical-ID';
    try {
      await open(`/chats/${ROOM}`);
      await typeIn('#계');
      await until(() => noticeOf() !== '');
      expect(asked.filter((a2) => a2.url.startsWith('/api/docs') || a2.url.includes('/api/entities/search'))).toEqual([]);
    } finally { r.project_id = kept; }
  }, 12_000);

  it('⭐a project whose list cannot be read (a refusal, either window) says so — and the line goes when the box closes', async () => {
    wholeOrg();
    extra['/api/docs'] = () => json({ error: { code: 'NOT_FOUND' } }, 404);
    await open(`/chats/${ROOM}`);
    await typeIn('#계');
    await until(() => noticeOf() !== '');
    expect(noticeOf()).toBe(ko.chats.entityDocsUnreadable);
    expect(offeredDocs()).toEqual([]);
    await typeIn('#계획'); // (a new query does not inherit the old one's failure: the line is gone at once, before its own answer)
    expect(noticeOf()).toBe('');
    await until(() => noticeOf() !== '');
    expect(noticeOf()).toBe(ko.chats.entityDocsUnreadable);
    await typeIn('');
    expect(noticeOf()).toBe('');
  }, 12_000);

  it('a document list that answers a refusal or a strange body offers nothing (no card of a thing that is not there)', async () => {
    extra['/api/docs'] = () => json({ error: { code: 'x' } }, 500);
    await open(`/chats/${ROOM}`);
    await typeIn('#계');
    await until(() => noticeOf() !== '');
    expect(noticeOf()).toBe(ko.chats.entityDocsUnreadable);
    expect(offeredDocs()).toEqual([]);
    extra['/api/docs'] = () => json({ data: [{ id: 7, title: '숫자 아이디' }, { title: '아이디 없음' }] });
    await typeIn('#다');
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
    expect(offeredDocs()).toEqual([]);
    extra['/api/docs'] = () => json({ data: [null, 'x', 3] });
    await typeIn('#라');
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
    expect(offeredDocs()).toEqual([]);
  }, 12_000);
});

describe('[SID:5229] the menu of a paired window stays under the page, in a room too', () => {
  const bar = () => document.querySelector('[data-testid="paired-screen-bar"]') as HTMLElement | null;
  const cells = () => [...(bar()?.querySelectorAll('[role="tab"]') ?? [])] as HTMLElement[];
  const shell = () => document.querySelector('.dashboard-shell-root') as HTMLElement;
  const mountScreens = async (screens: readonly PairedScreen[]) => {
    window.history.replaceState(null, '', '/chats');
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ToastProvider><Screens me={ME} screens={screens} /></ToastProvider></NextIntlClientProvider>); });
    await settle();
  };
  // (a phone is a window under the web's 1024 line — the first render already knows it)
  // (the same ruler the web shell uses — `useIsBelowLg`, a media query — is what the test sets: a window of this width answers `(max-width: 1023px)` yes)
  const mediaBefore = window.matchMedia;
  let mediaWidth = 1280; const mediaListeners = new Set<() => void>();
  const setMediaWidth = (w: number) => { mediaWidth = w; mediaListeners.forEach((l) => l()); };
  const phoneWidth = () => { mediaWidth = 390; };
  beforeEach(() => {
    mediaWidth = 1280; mediaListeners.clear();
    window.matchMedia = ((q: string) => {
      const max = /max-width:\s*(\d+)px/.exec(q); const min = /min-width:\s*(\d+)px/.exec(q);
      return {
        get matches() { return (max ? mediaWidth <= Number(max[1]) : true) && (min ? mediaWidth >= Number(min[1]) : true); },
        media: q, addEventListener: (_: string, l: () => void) => { mediaListeners.add(l); }, removeEventListener: (_: string, l: () => void) => { mediaListeners.delete(l); },
        addListener: (l: () => void) => { mediaListeners.add(l); }, removeListener: (l: () => void) => { mediaListeners.delete(l); },
      } as unknown as MediaQueryList;
    }) as typeof window.matchMedia;
  });
  afterEach(() => { window.matchMedia = mediaBefore; });

  it('⭐ phone, the list: one cell per screen of the registry, the chats lit, the bar the LAST thing of the page frame\'s column and in no screen', async () => {
    phoneWidth(); await open('/chats');
    expect(cells().map((c) => c.textContent)).toEqual(['대화', '문서', '일감', '에이전트']);
    expect(cells().map((c) => c.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false']);
    expect(cells().map((c) => c.hasAttribute('data-active'))).toEqual([true, false, false, false]);
    expect(bar()!.parentElement!.lastElementChild).toBe(bar());
    for (const panel of document.querySelectorAll('[role="tabpanel"]')) expect(panel.contains(bar()), 'the bar is not inside a screen: it is under all of them').toBe(false);
    expect(bar()!.parentElement!.parentElement).toBe(shell()); // (a direct child of the page frame's column: under the page, not nested in it)
    expect(bar()!.getAttribute('aria-label')).toBe('화면 고르기');
  });

  it('⭐ phone: the bar is drawn from the web\'s OWN phone-bar parts (frame · cell · icon · lit tone) — what MobileTabBar draws from', async () => {
    phoneWidth(); await open('/chats');
    for (const c of PHONE_BAR_FRAME.split(' ').filter((w) => !w.startsWith('h-['))) expect(bar()!.className.split(/\s+/), `frame: ${c}`).toContain(c); // (the height class is this window's own: the web's 4rem + the gesture bar)
    for (const cell of cells()) { for (const c of PHONE_BAR_CELL.split(' ')) expect(cell.className.split(/\s+/), `cell: ${c}`).toContain(c); }
    // the lit tone is the same function the web's bar uses (one word list): the chosen cell has the lit words, the other the muted ones
    cells().forEach((cell, i) => { for (const c of phoneBarCellTone(i === 0).split(' ')) expect(cell.className.split(/\s+/), `tone ${i}: ${c}`).toContain(c); for (const c of phoneBarCellTone(i !== 0).split(' ')) expect(cell.className.split(/\s+/), `not tone ${i}: ${c}`).not.toContain(c); });
    for (const svg of bar()!.querySelectorAll('svg')) expect(svg.getAttribute('class')).toContain(PHONE_BAR_ICON);
  });

  it('⭐ phone, INSIDE a room: the bar is there and no ancestor of it is `hidden` (before: the tab row was `hidden` inside a room on a phone — the person saw no menu)', async () => {
    phoneWidth(); await open(`/chats/${ROOM}`);
    expect(text()).toContain('보통 글');
    expect(bar()).not.toBeNull(); expect(cells()).toHaveLength(4);
    for (let e: HTMLElement | null = bar(); e && e !== document.body; e = e.parentElement) expect(e.className.split(/\s+/), e.className).not.toContain('hidden');
  });

  it('⭐ phone: one press from inside a room reaches the other screen, and the way back finds the room as it was', async () => {
    phoneWidth(); await open(`/chats/${ROOM}`);
    await act(async () => { cells()[1].click(); }); await settle();
    expect(cells().map((c) => c.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false', 'false']);
    expect(document.querySelector('[data-testid="paired-docs"]')).not.toBeNull();
    await act(async () => { cells()[0].click(); }); await settle();
    expect(text()).toContain('보통 글');
  });

  it('⭐ phone: the keyboard folds the bar (`kbd:hidden`) and the real watcher sets `<html data-keyboard-open>` when a field has the focus and the height drops', async () => {
    phoneWidth(); await open('/chats');
    expect(bar()!.className.split(/\s+/)).toContain('kbd:hidden');
    const field = document.createElement('textarea'); document.body.appendChild(field); field.focus();
    const rest = window.innerHeight; Object.defineProperty(window, 'innerHeight', { configurable: true, value: Math.floor(rest * 0.5) });
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(true);
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: rest });
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    field.remove();
  });

  it('⭐ phone: the cells keep the web\'s 4rem and the gesture bar is added UNDER them; the dock stands above the message box AND the bar', async () => {
    phoneWidth(); await open('/chats');
    expect(shell().style.getPropertyValue('--mobile-tab-bar-h')).toBe(''); // (the global 4rem — 0 while the keyboard is up — is the one in use)
    expect(shell().className).toContain('max-lg:[--bottom-dock-inset:calc(7rem+var(--mobile-tab-bar-h)+env(safe-area-inset-bottom,0px))]');
    expect(bar()!.className).toContain('h-[calc(var(--mobile-tab-bar-h)+env(safe-area-inset-bottom,0px))]');
  });

  it('⭐ a wide window has NO bottom bar and no tab row (its menu is the shell\'s icon bar and list column — story 5228), the old frame', async () => {
    await open('/chats');
    expect(bar()).toBeNull(); expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(shell().style.getPropertyValue('--mobile-tab-bar-h')).toBe('env(safe-area-inset-bottom, 0px)');
    expect(shell().className).not.toContain('--bottom-dock-inset');
  });

  it('⭐ the window follows the web shell\'s own ruler live: narrowed under the 1024 line the row above becomes the bar, widened it goes back; the window has no ruler of its own', async () => {
    await open('/chats');
    expect(bar()).toBeNull(); expect(document.querySelector('[data-testid="nav-rail"]')).not.toBeNull();
    await act(async () => { setMediaWidth(390); }); await settle();
    expect(cells()).toHaveLength(4); expect(bar()!.className).toContain('border-t'); expect(document.querySelector('[data-testid="nav-rail"]')).toBeNull();
    await act(async () => { setMediaWidth(1023); }); await settle();
    expect(bar()!.className).toContain('border-t');
    await act(async () => { setMediaWidth(1024); }); await settle();
    expect(bar()).toBeNull(); expect(document.querySelector('[data-testid="nav-rail"]')).not.toBeNull();
    const src = fs.readFileSync(path.resolve(import.meta.dirname, 'app.tsx'), 'utf8') + fs.readFileSync(path.resolve(import.meta.dirname, 'screen-bar.tsx'), 'utf8');
    expect(src).toMatch(/useIsBelowLg\(\)/); expect(src).not.toMatch(/innerWidth|usePhoneWidth|MOBILE_BREAKPOINT/);
  });

  it('⭐ crossing the 1024 line keeps the panels MOUNTED (the same elements) AND the draft in an open room: a resize (a phone turned, a laptop window dragged) does not lose the typed words', async () => {
    await open(`/chats/${ROOM}`);
    const panels = () => [...document.querySelector('main[data-slot="sidebar-inset"]')!.children];
    const before = panels(); expect(before.length).toBeGreaterThan(0);
    const box = document.querySelector('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '쓰다 만 글'); box.setSelectionRange(5, 5); box.dispatchEvent(new Event('input', { bubbles: true })); });
    await settle(); expect(document.querySelector('textarea')!.value).toBe('쓰다 만 글');
    await act(async () => { setMediaWidth(390); }); await settle();
    expect(panels()).toEqual(before); for (let n = 0; n < before.length; n++) expect(panels()[n]).toBe(before[n]);
    expect(document.querySelector('textarea')).toBe(box); expect(document.querySelector('textarea')!.value).toBe('쓰다 만 글');
    await act(async () => { setMediaWidth(1280); }); await settle();
    expect(document.querySelector('textarea')).toBe(box); expect(document.querySelector('textarea')!.value).toBe('쓰다 만 글');
    expect(panels()[0]).toBe(before[0]);
  });

  it('⭐ a phone\'s panels are tab panels of its tabs; a wide window has no tabs, so its panels claim no tabpanel role (and are not tab stops)', async () => {
    phoneWidth(); await open('/chats');
    expect(document.querySelectorAll('[role="tabpanel"]').length).toBeGreaterThan(0);
    await act(async () => { setMediaWidth(1280); }); await settle();
    expect(document.querySelectorAll('[role="tabpanel"]')).toHaveLength(0);
    for (const p of document.querySelectorAll('[data-slot="tabs-content"]')) { expect(p.getAttribute('role')).toBe('presentation'); expect(p.getAttribute('tabindex')).toBe('-1'); expect(p.hasAttribute('aria-labelledby')).toBe(false); }
  });

  it('⭐ a screen that names no item of the catalog has no cell on a phone either (and does not crash)', async () => {
    const orphan: PairedScreen = { id: 'orphan', nav: 'no-such-item', render: () => <p /> };
    phoneWidth(); await mountScreens([orphan, ...PAIRED_SCREENS]);
    expect(cells().map((c) => c.textContent)).toEqual(['대화', '문서', '일감', '에이전트']);
  });

  it('⭐ a screen with no catalog item does not make a menu of ONE cell: [orphan, chats] has no bar and not the bar\'s frame', async () => {
    const orphan: PairedScreen = { id: 'orphan', nav: 'no-such-item', render: () => <p /> };
    phoneWidth(); await mountScreens([orphan, PAIRED_SCREENS[0]]);
    expect(bar()).toBeNull(); expect(shell().className).not.toContain('--bottom-dock-inset');
  });

  it('⭐ ONE screen has no bar (nothing to choose); the registry is the only list: a fifth row is a fifth cell and its panel', async () => {
    phoneWidth(); await mountScreens([PAIRED_SCREENS[0]]);
    expect(bar()).toBeNull(); expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(shell().style.getPropertyValue('--mobile-tab-bar-h')).toBe('env(safe-area-inset-bottom, 0px)');
    expect(shell().className).not.toContain('--bottom-dock-inset');
    const third: PairedScreen = { id: 'third', nav: 'org-briefing', render: () => <p data-testid="third-screen">셋째 화면</p> };
    await mountScreens([...PAIRED_SCREENS, third]);
    expect(cells().map((c) => c.textContent)).toEqual(['대화', '문서', '일감', '에이전트', ko.nav.zoneNow]);
    await act(async () => { cells()[4].click(); }); await settle();
    expect(document.querySelector('[data-testid="third-screen"]')).not.toBeNull();
  });
});

describe('[SID:5228] a wide window has the web shell\'s own icon bar and list column', () => {
  const rail = () => document.querySelector('[data-testid="nav-rail"]') as HTMLElement | null;
  const railItems = () => [...(rail()?.querySelectorAll('[data-rail-item]') ?? [])].map((e) => e.getAttribute('data-rail-item'));
  const column = () => document.querySelector('[data-testid="paired-list-column"]') as HTMLElement | null;
  const rows = () => [...(column()?.querySelectorAll('[data-nav-id]') ?? [])] as HTMLElement[];
  const shell = () => document.querySelector('.dashboard-shell-root') as HTMLElement;
  const mountScreens = async (screens: readonly PairedScreen[]) => {
    await act(async () => { root?.unmount(); });
    root = createRoot(container);
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ToastProvider><Screens me={ME} screens={screens} /></ToastProvider></NextIntlClientProvider>); });
    await settle();
  };
  const mediaBefore = window.matchMedia;
  beforeEach(() => { window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia; });
  afterEach(() => { window.matchMedia = mediaBefore; });

  it('⭐ the icon bar has ONLY the places this window opens (chat · agents) and the search icon, no account; the list column has one row per screen of the list, the chosen one lit', async () => {
    await open('/chats');
    expect(railItems()).toEqual(['depth1-chat', 'depth1-agents', 'search']); // (the agents screen of story 5228 AC2 lives in the agents place: its own icon; the search icon is the web's own, last in the bar)
    expect(rows().map((r) => r.textContent)).toEqual(['대화', '문서', '일감']);
    expect(rows().map((r) => r.getAttribute('aria-current'))).toEqual(['page', null, null]);
    expect(rail()!.querySelector('[data-rail-item="depth1-chat"]')!.getAttribute('aria-current')).toBe('page');
  });

  it('⭐ a row is pressed in the window itself: the documents show, the row is lit, no address changes, and the way back keeps the chats as they were', async () => {
    await open('/chats');
    const before = window.location.pathname;
    await act(async () => { tabDocs().click(); }); await settle();
    expect(document.body.textContent).toContain('읽을 문서를 골라 주세요');
    expect(rows().map((r) => r.getAttribute('aria-current'))).toEqual([null, 'page', null]);
    expect(window.location.pathname).toBe(before);
    await act(async () => { tabChats().click(); }); await settle();
    expect(rows().map((r) => r.getAttribute('aria-current'))).toEqual(['page', null, null]);
  });

  it('⭐ the place of a row is READ FROM the table the shell reads (nav-placement): a row in another place gives that place an icon, a screen the table does not list in a place gives nothing', async () => {
    const agentsRow: PairedScreen = { id: 'agentsrow', nav: 'org-workforce', render: () => <p data-testid="agents-screen">에이전트 화면</p> };
    // (a catalog item the table gives NO row in a list: not a depth1 door, or outside the four places)
    const noRow = allNavItems().find((i) => { const r = ROUTE_PLACEMENT[navItemRoute(i)]; return !r || r.slot === 'outside' || !r.doors.includes('depth1'); });
    expect(noRow, 'the catalog has an item without a list row').toBeDefined();
    const hidden: PairedScreen = { id: 'hiddenrow', nav: noRow!.id, render: () => <p /> };
    await mountScreens([...PAIRED_SCREENS.filter((s) => s.id !== 'agents'), agentsRow, hidden]);
    expect(railItems()).toEqual(['depth1-chat', 'depth1-agents', 'search']);
    expect(rows().map((r) => r.textContent)).toEqual(['대화', '문서', '일감']); // the chat place's rows
    await act(async () => { (rail()!.querySelector('[data-rail-item="depth1-agents"]') as HTMLElement).click(); }); await settle();
    expect(document.querySelector('[data-testid="agents-screen"]')).not.toBeNull();
    expect(rows().map((r) => r.getAttribute('data-nav-id'))).toEqual(['agentsrow']); // the lit place's rows
    expect(rail()!.querySelector('[data-rail-item="depth1-agents"]')!.getAttribute('aria-current')).toBe('page');
    expect(rail()!.querySelector('[data-rail-item="depth1-chat"]')!.getAttribute('aria-current')).toBeNull();
    expect(placeOf(hidden)).toBeUndefined();
  });

  it('⭐ every screen of the real list has a row in the table of the places (slot of the four · door depth1): a row added with a wrong route is caught here', () => {
    for (const s of PAIRED_SCREENS) expect(placeOf(s), s.id).toBe(s.id === 'agents' ? 'agents' : 'chat');
    expect(placesOf(PAIRED_SCREENS)).toEqual(['chat', 'agents']);
    expect(placeOf({ nav: 'no-such-item' })).toBeUndefined();
  });

  it('⭐ a screen that names NO item of the catalog (or has no row in a list) draws no row and no cell, does not light a place and does not crash — even when it is the first, chosen screen', async () => {
    const orphan: PairedScreen = { id: 'orphan', nav: 'no-such-item', render: () => <p data-testid="orphan-screen">x</p> };
    await mountScreens([orphan, ...PAIRED_SCREENS]);
    expect(railItems()).toEqual(['depth1-chat', 'depth1-agents', 'search']);
    expect(rows().map((r) => r.textContent)).toEqual(['대화', '문서', '일감']);
    expect(rows().some((r) => r.getAttribute('data-nav-id') === 'orphan')).toBe(false);
  });

  it('⭐ the window\'s own menu is answered by the window: a link of the icon bar or of the list column is not «an address outside the chat pages» (the toast guard lets it through), a plain anchor is still stopped', async () => {
    await open('/chats');
    const { PAIRED_MENU_LINK } = await import('./wide-menu');
    const realRail = document.querySelector('[data-rail-item="depth1-chat"]')!; const realRow = document.querySelector('[data-testid="paired-list-column"] [data-nav-id]')!;
    expect(realRail.matches(PAIRED_MENU_LINK)).toBe(true); expect(realRow.matches(PAIRED_MENU_LINK)).toBe(true);
    const menuLink = document.createElement('a'); menuLink.href = '/organization/workforce'; menuLink.setAttribute('data-rail-item', 'depth1-agents'); document.body.appendChild(menuLink);
    const ev1 = new MouseEvent('click', { bubbles: true, cancelable: true }); menuLink.dispatchEvent(ev1);
    expect(ev1.defaultPrevented).toBe(false);
    const plain = document.createElement('a'); plain.href = '/settings'; document.body.appendChild(plain);
    const ev2 = new MouseEvent('click', { bubbles: true, cancelable: true }); plain.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(true);
    menuLink.remove(); plain.remove();
  });

  it('⭐ name · icon · place are the web sidebar\'s own: each screen of the list is an item of the catalog and its row says what that item says (change the catalog row → this window follows)', async () => {
    await open('/chats');
    for (const s of PAIRED_SCREENS) expect(navItemOf(s), s.id).toBeDefined();
    const names = ko.nav as Record<string, string>;
    expect(rows().map((r) => r.textContent)).toEqual(PAIRED_SCREENS.filter((s) => placeOf(s) === 'chat').map((s) => names[navItemOf(s)!.labelKey]));
    expect(PAIRED_SCREENS.map((s) => navItemOf(s)!.id)).toEqual(PAIRED_SCREENS.map((s) => s.nav));
    const src = fs.readFileSync(path.resolve(import.meta.dirname, 'screens.tsx'), 'utf8') + fs.readFileSync(path.resolve(import.meta.dirname, 'screen-bar.tsx'), 'utf8') + fs.readFileSync(path.resolve(import.meta.dirname, 'wide-menu.tsx'), 'utf8');
    expect(src).not.toMatch(/lucide-react|labelKey: '|Icon: /); // (no icon or name of its own)
  });

  it('⭐ the list has no empty bar above it (the page counts the bar as hidden)', async () => {
    await open('/chats');
    expect(document.querySelector('[data-testid="top-bar"]')).toBeNull();
    expect(shell().hasAttribute('data-topbar-hidden')).toBe(true);
  });

  it('⭐ inside a room the bar is there (its own buttons) and the page counts it', async () => {
    await open(`/chats/${ROOM}`);
    expect(document.querySelector('[data-testid="top-bar"]')).not.toBeNull();
    expect(shell().hasAttribute('data-topbar-hidden')).toBe(false);
  });

  it('⭐ the wide menu is the web shell\'s own parts, not a copy: NavRail · NavRow · the ui Sidebar, and no own nav / anchor / colour of its own', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, 'wide-menu.tsx'), 'utf8');
    expect(src).toMatch(/<NavRail\b/); expect(src).toMatch(/<NavRow\b/); expect(src).toMatch(/<Sidebar\b/);
    expect(src).not.toMatch(/<nav\b|<a\b|<button\b|\bbg-|\btext-(?:ds|primary|muted)|\bborder-/);
  });
});

// story 5228 (AC7 «다른 기기에 바로 보인다»): the documents screen reads again when the window is shown again (visibility · focus) — never over words that are not saved, never a write, never a push
describe('[SID:5228] AC7 shown again → read again', () => {
  const listReads = () => asked.filter((a) => /^\/api\/docs\?project_id=[^&]+&limit=30/.test(a.url)).length;
  const docReads = () => asked.filter((a) => a.url.includes('&slug=')).length;
  const previewReads = () => asked.filter((a) => a.url.startsWith('/api/docs/preview')).length;
  const makeVisible = () => Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  const shownAgain = async (how: 'visibility' | 'focus' = 'visibility') => {
    makeVisible();
    await act(async () => { if (how === 'visibility') document.dispatchEvent(new Event('visibilitychange')); else window.dispatchEvent(new Event('focus')); });
    await settle();
  };
  const pause = async () => { await act(async () => { await new Promise((r) => setTimeout(r, GAP_MS + 150)); }); };
  /** the list and the document as one moving thing: `state.at` is what another device's save moved */
  const answerMoving = () => {
    const state = { content: '문서 본문 한 줄', at: '2026-12-22T00:00:00Z', paged: false, two: false, title: '계획 문서', folders: 0, dropFirst: false, holdMore: null as Promise<void> | null, hold: null as Promise<void> | null };
    answerDocs();
    const base = extra['/api/docs']!;
    extra['/api/docs'] = (url, init) => {
      const q = new URL(url, 'http://x').searchParams;
      if (q.get('slug')) return json({ data: { id: DOC, title: state.title, slug: q.get('slug'), content: state.content, content_format: 'markdown', project_id: q.get('project_id'), updated_at: state.at } });
      if (state.at === 'down') return json({ error: { code: 'refused' } }, 502);
      if (state.paged && state.hold && !q.get('cursor')) { const hold = state.hold; state.hold = null; state.paged = true; return hold.then(() => json({ data: [docRow('PAGED-S', '검색된 문서')], meta: { hasMore: false, nextCursor: null } })); }
      if (state.paged) {
        const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ ...docRow(`PAGED-${from + i}`, `쪽 문서 ${from + i}`), slug: `paged-${from + i}`, updated_at: '2026-12-22T00:00:00Z' }));
        const folders = Array.from({ length: state.folders }, (_, i) => ({ ...docRow(`FOLDER-${i}`, `폴더 ${i}`), is_folder: true }));
        if (q.get('cursor')) {
          const more = () => json({ data: rows(30, 2), meta: { hasMore: false, nextCursor: null } });
          const heldMore = state.holdMore; if (heldMore) { state.holdMore = null; return heldMore.then(more); }
          return more();
        }
        const first = [...folders, ...rows(0, 30 - state.folders)].filter((r) => !(state.dropFirst && r.id === 'PAGED-0'));
        return json({ data: first, meta: { hasMore: true, nextCursor: 'c1' } });
      }
      const answer = () => (state.at === '2026-12-22T00:00:00Z' && !state.two ? base(url, init) : json({ data: [{ ...docRow(DOC, state.title), updated_at: state.at }, docRow(DOC2, '둘째 문서')], meta: { hasMore: false, nextCursor: null } }));
      const hold = state.hold; if (hold) { state.hold = null; return hold.then(answer); }
      return answer();
    };
    return state;
  };
  afterEach(() => { Reflect.deleteProperty(document, 'visibilityState'); });

  it('⭐a list shown again is read again without a «loading» (a new document of another device appears), and the document in the reading pane is read again ONLY when the list says it changed', async () => {
    const state = answerMoving();
    await open('/chats'); await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    expect(text()).toContain('문서 본문 한 줄');
    const lists = listReads(); const docs = docReads();
    await shownAgain();
    expect(listReads()).toBe(lists + 1);
    expect(docReads()).toBe(docs); // (the list says: unchanged → the pane is not disturbed)
    await pause();
    state.content = '다른 기기가 고친 본문'; state.at = '2026-12-22T00:10:00Z'; state.title = '다른 기기가 바꾼 제목';
    await shownAgain('focus');
    expect(listReads()).toBe(lists + 2);
    expect(docReads()).toBe(docs + 1);
    expect(text()).toContain('다른 기기가 고친 본문');
    expect(document.querySelector('[data-testid="paired-docs-reading"]')!.textContent).toContain('다른 기기가 바꾼 제목'); // (the heading of the pane follows the rename)
    expect(sent).toEqual([]);
    expect(notCarried()).toEqual([]);
  }, 15_000);

  it('⭐a list the person paged through (more pages loaded) keeps every page when shown again — the first page is only looked at to see what changed', async () => {
    const state = answerMoving(); state.paged = true;
    await open('/chats'); await pressDocs();
    expect(docRows().length).toBe(30);
    await act(async () => { (document.querySelector('[data-testid="paired-docs-more"]') as HTMLElement).click(); }); await settle();
    expect(docRows().length).toBe(32);
    const lists = listReads();
    await shownAgain();
    expect(listReads()).toBe(lists + 1);
    expect(docRows().length).toBe(32);
    expect(document.querySelector('[data-testid="paired-docs-more"]')).toBeNull();
  }, 15_000);

  it('⭐a list with folders in it (folders are left out of the rows) is still known to be paged: two pages with fewer than a page of rows keep both when shown again', async () => {
    const state = answerMoving(); state.paged = true; state.folders = 5;
    await open('/chats'); await pressDocs();
    expect(docRows().length).toBe(25);
    await act(async () => { (document.querySelector('[data-testid="paired-docs-more"]') as HTMLElement).click(); }); await settle();
    expect(docRows().length).toBe(27);
    await shownAgain();
    expect(docRows().length).toBe(27);
  }, 15_000);

  it('⭐a list whose first page is still on its way (a search was just made) is not taken over by a quiet read when the window is shown again', async () => {
    const state = answerMoving(); state.paged = true;
    await open('/chats'); await pressDocs();
    await act(async () => { (document.querySelector('[data-testid="paired-docs-more"]') as HTMLElement).click(); }); await settle();
    const gate = later(); state.hold = gate.p; // (the search's first page is held)
    const box = document.querySelector('[data-testid="paired-docs-search"]') as HTMLInputElement | null;
    expect(box).not.toBeNull();
    await writeInto(box!, '검색어');
    await act(async () => { box!.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); await settle();
    const lists = listReads();
    await shownAgain();
    expect(listReads()).toBe(lists); // (nothing is asked over the search that is on its way)
    await act(async () => { gate.go(); }); await settle();
    expect(document.querySelector('[data-testid="paired-docs-loading"]')).toBeNull();
    expect(docRows().length).toBeGreaterThan(0);
  }, 15_000);

  it('⭐a «more» question that is on its way is not cancelled by a read when the window is shown again', async () => {
    const state = answerMoving(); state.paged = true;
    await open('/chats'); await pressDocs();
    const gate = later(); state.holdMore = gate.p;
    await act(async () => { (document.querySelector('[data-testid="paired-docs-more"]') as HTMLElement).click(); }); await settle();
    const lists = listReads();
    await shownAgain();
    expect(listReads()).toBe(lists);
    await act(async () => { gate.go(); }); await settle();
    expect(docRows().length).toBe(32);
  }, 15_000);

  it('⭐an open document that is no longer on the first page of a paged list is read again (it is not «known» any more)', async () => {
    const state = answerMoving(); state.paged = true;
    await open('/chats'); await pressDocs();
    await act(async () => { (document.querySelector('[data-testid="paired-docs-more"]') as HTMLElement).click(); }); await settle();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    const reads = previewReads();
    state.dropFirst = true;
    await shownAgain();
    expect(previewReads()).toBe(reads + 1);
    expect(docRows().length).toBe(32);
  }, 15_000);

  it('⭐an answer of a list read that was started for document A does not remount document B, opened while it was on its way', async () => {
    const state = answerMoving(); state.two = true;
    await open('/chats'); await pressDocs();
    await act(async () => { docRows()[0]!.click(); }); await settle();
    const gate = later(); state.hold = gate.p; state.at = '2026-12-22T00:10:00Z'; // (the list will say: A changed)
    await shownAgain();
    await act(async () => { docRows()[1]!.click(); }); await settle(); // (B is opened while the list read is on its way)
    const reads = previewReads();
    await act(async () => { gate.go(); }); await settle();
    expect(previewReads()).toBe(reads); // (a remount of B's pane would ask its preview again)
  }, 15_000);

  it('a read again that fails leaves the list as it was (no failure screen over a list that is there), and a window that is not visible reads nothing', async () => {
    const state = answerMoving();
    await open('/chats'); await pressDocs();
    expect(docRows().map((r) => r.textContent)).toEqual(['계획 문서']);
    const lists = listReads();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); }); await settle();
    expect(listReads()).toBe(lists);
    state.at = 'down';
    await shownAgain();
    expect(listReads()).toBe(lists + 1);
    expect(docRows().map((r) => r.textContent)).toEqual(['계획 문서']);
    expect(document.querySelector('[data-testid="paired-docs-failed"]')).toBeNull();
  }, 15_000);

  it('visibility and focus that come together are one read (the burst counts once)', async () => {
    answerMoving();
    await open('/chats'); await pressDocs();
    const lists = listReads();
    makeVisible();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); }); await settle();
    expect(listReads()).toBe(lists + 1);
  });

  it('⭐a CLEAN editor reads the document again and shows what another device saved; the next save goes from that new base', async () => {
    const server = answerEdit();
    await openEditor();
    expect(docField('paired-doc-edit-content').value).toBe('문서 본문 한 줄');
    server.another('다른 기기의 제목', '다른 기기가 쓴 본문', NEXT_AT);
    const reads = docReads();
    await shownAgain();
    expect(docReads()).toBe(reads + 1);
    expect(docField('paired-doc-edit-content').value).toBe('다른 기기가 쓴 본문');
    expect(docField('paired-doc-edit-title').value).toBe('다른 기기의 제목');
    expect(docField('paired-doc-edit-status').textContent).toBe('저장했어요');
    await writeInto(docField('paired-doc-edit-content'), '그 위에 이어 쓴 글');
    await until(() => patchesSent().length === 1);
    expect((JSON.parse(patchesSent()[0]!.body ?? '{}') as { expected_updated_at?: string }).expected_updated_at).toBe(NEXT_AT);
  }, 15_000);

  it('⭐an editor with words that are not saved reads NOTHING when the window is shown again: the words stay (and the conflict, if any, comes the way it always did)', async () => {
    const server = answerEdit({ patch: () => json({ error: { code: 'DOC_CONFLICT', current_updated_at: NEXT_AT } }, 409) });
    await openEditor();
    await writeInto(docField('paired-doc-edit-content'), '쓰는 중인 글');
    server.another('다른 기기의 제목', '다른 기기가 쓴 본문', NEXT_AT);
    const reads = docReads(); const lists = listReads();
    await shownAgain();
    expect(docReads()).toBe(reads);
    expect(listReads()).toBe(lists); // (the list behind an open editor is not read either: the editor is what is shown)
    expect(docField('paired-doc-edit-content').value).toBe('쓰는 중인 글');
    await until(() => document.querySelector('[data-testid="paired-doc-edit-banner"]')?.getAttribute('data-status') === 'conflict');
    await pause();
    await shownAgain('focus'); // (a conflict line is not «saved»: the person's own «load the latest» answers it — nothing is read over their words)
    expect(docReads()).toBe(reads);
    expect(docField('paired-doc-edit-content').value).toBe('쓰는 중인 글');
  }, 20_000);

  it('typing that starts while the read of «shown again» is on its way wins over what was read', async () => {
    const server = answerEdit();
    await openEditor();
    server.another('다른 기기의 제목', '다른 기기가 쓴 본문', NEXT_AT);
    const gate = later(); held.latest = gate.p;
    await shownAgain();
    await writeInto(docField('paired-doc-edit-content'), '그 사이에 친 글');
    await act(async () => { gate.go(); }); await settle();
    expect(docField('paired-doc-edit-content').value).toBe('그 사이에 친 글');
  }, 15_000);

  it('nothing is written or pushed by a read again: no write, no stream of its own', async () => {
    const server = answerEdit();
    await openEditor();
    server.another('다른 기기의 제목', '다른 기기가 쓴 본문', NEXT_AT);
    await shownAgain();
    expect(sent).toEqual([]);
    expect(notCarried()).toEqual([]);
  }, 15_000);
});


describe('[SID:5228] AC1 the chats\' unread total — one number on the chats icon, asked of the one row of the table', () => {
  const mediaBefore = window.matchMedia;
  const media = (phone: boolean) => { window.matchMedia = ((q: string) => ({ matches: /max-width/.test(q) ? phone : /min-width/.test(q) ? !phone : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia; };
  afterEach(() => { window.matchMedia = mediaBefore; });
  const unreadAsks = () => asked.filter((a) => a.url.startsWith('/api/conversations/unread-count'));
  const railBadge = () => (document.querySelector('[data-rail-item="depth1-chat"] [data-testid="rail-badge"]')?.textContent ?? null)?.replace('안 읽은 글 ', '') ?? null; // (the badge says «안 읽은 글 N» to a reader: the number is what is left)
  const barBadge = () => document.querySelector('[data-testid="paired-screen-bar"] [data-testid="paired-chat-unread"]')?.textContent ?? null;

  it('⭐ wide: the chats icon of the icon bar carries the number the server answers; the request is a row of the table (and no other unread-ish line is asked)', async () => {
    media(false); extra['/api/conversations/unread-count'] = () => json({ count: 7 });
    await open('/chats');
    expect(unreadAsks().map((a) => `${a.method} ${a.url}`)).toEqual(['GET /api/conversations/unread-count']);
    expect(carried('GET', '/api/conversations/unread-count')).toBe(true); // the table is the judge: the row is there and active
    expect(railBadge()).toBe('7');
    expect(document.querySelector('[data-rail-item="depth1-agents"] [data-testid="rail-badge"]')).toBeNull(); // one number, on the chats icon only
    expect(notCarried()).toEqual([]);
  }, 15_000);

  it('⭐ phone: the chats cell of the bar carries the number (and its words for a reader), no other cell does; the bar keeps its four cells', async () => {
    media(true); extra['/api/conversations/unread-count'] = () => json({ count: 12 });
    await open('/chats');
    expect(barBadge()).toBe('12');
    const cells = [...document.querySelectorAll('[data-testid="paired-screen-bar"] [role="tab"]')] as HTMLElement[];
    expect(cells.map((c) => c.textContent?.replace(/\d+|안 읽은 메시지 \d+건/g, '').trim())).toEqual(['대화', '문서', '일감', '에이전트']);
    expect(cells[0]!.textContent).toContain('안 읽은 메시지 12건');
    expect(document.querySelectorAll('[data-testid="paired-chat-unread"]')).toHaveLength(1);
    expect(notCarried()).toEqual([]);
  }, 15_000);

  it('⭐ nothing unread (0) or a refused / failed read draws no badge — never a «0», never a guess', async () => {
    media(false); extra['/api/conversations/unread-count'] = () => json({ count: 0 });
    await open('/chats');
    expect(railBadge()).toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container);
    extra['/api/conversations/unread-count'] = () => json({ error: { code: 'refused' } }, 403);
    await open('/chats');
    expect(railBadge()).toBeNull();
  }, 15_000);

  it('the number is the server\'s: a very large one is capped by the web\'s own badge (99+)', async () => {
    media(false); extra['/api/conversations/unread-count'] = () => json({ count: 450 });
    await open('/chats');
    expect(railBadge()).toBe('99+');
  }, 15_000);
});

describe('story 5225 (AC4): an organization that was moved to another server, in the paired window', () => {
  const NEW = 'https://team.example.com';
  const MOVED = (moved_to: string | null) => () => json({ data: { ...ME, moved_to } });
  const banner = () => document.querySelector('[data-testid="moved-org-banner"]');

  it.each([['the list', '/chats'], ['a room', `/chats/${ROOM}`]])('⭐ %s says «moved» and where to write now — the line the web draws, from the answer of the server', async (_n, at) => {
    meAnswers = [MOVED(NEW)];
    await open(at);
    expect(banner()?.textContent).toBe(`${ko.movedOrg.title} ${ko.movedOrg.body.replace('{address}', NEW)}`);
    expect(document.querySelector('a[href="' + NEW + '"]')).not.toBeNull();
    expect(notCarried()).toEqual([]);
  });

  it('a moved organization whose address is not known says so without one', async () => {
    meAnswers = [MOVED('')];
    await open('/chats');
    expect(banner()?.textContent).toBe(`${ko.movedOrg.title} ${ko.movedOrg.bodyNoAddress}`);
    expect(document.querySelector('a[href^="http"]')).toBeNull();
  });

  it('an organization that stays draws no line', async () => {
    meAnswers = [MOVED(null)];
    await open('/chats');
    expect(text()).toContain('걷기 방');
    expect(banner()).toBeNull();
  });

  it('an answer without the field (an older server) draws no line', async () => {
    await open('/chats'); // (the default answer has no `moved_to` at all)
    expect(text()).toContain('걷기 방');
    expect(banner()).toBeNull();
  });

  it('⭐ a message that is refused says why and keeps what was written — the same words as the web', async () => {
    meAnswers = [MOVED(NEW)];
    extra[`/api/conversations/${ROOM}/messages`] = (_u, init) => init?.method === 'POST'
      ? json({ data: null, error: { code: 'ORG_MOVED', message: 'This workspace was moved', moved_to: NEW, org_id: ME.org_id }, meta: null }, 423)
      : json({ data: [...LINES], meta: { has_more: false } });
    await open(`/chats/${ROOM}`);
    const box = document.querySelector('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '쓰던 글'); box.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="chat-send"]')!.click(); });
    await settle();
    expect(document.querySelector('[data-testid="send-refused-moved"]')?.textContent).toBe(ko.movedOrg.sendRefused.replace('{address}', NEW));
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('쓰던 글');
  });
});
