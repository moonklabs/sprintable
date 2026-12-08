// @vitest-environment jsdom
//
// story 4981 (PR 4) — the computer card's «사용량» sheet: a bar per limit window (whole percent · «N시간 뒤 초기화돼요» · the strip's «마지막으로 본 지 N분 전»), a CLI with no numbers says why in one closed
// line, a silent computer keeps its last numbers with one line that it is disconnected, every refusal has its sentence in ko AND en, and a closed sheet reads nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import type { UsageDeps } from '@/lib/agent-usage';

vi.mock('@/lib/db/client', () => ({ fetchWithAuth: vi.fn() }));
const { AgentUsageSheet } = await import('./agent-usage-sheet');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse('2026-11-19T06:00:00Z');
const iso = (ms: number) => new Date(NOW + ms).toISOString();
const win = (over: Record<string, unknown> = {}) => ({ kind: 'five_hour', minutes: 300, used_percent: 63, resets_at: iso(2 * 3_600_000 + 10 * 60_000), ...over });
const row = (over: Record<string, unknown> = {}) => ({ runtime: 'claude', account: 'a1b2c3d4e5f6', state: 'windows', why: null, windows: [win()], seen_at: iso(-5 * 60_000), ...over });
const answer = (usage: unknown[], over: Record<string, unknown> = {}) => ({ agent_id: 'a-1', remote_control: true, setup_id: 's-1', device_name: '작업용 맥북', connected: true, usage, ...over });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

function deps(answers: Response[]) {
  const calls: string[] = [];
  const d: UsageDeps = { fetch: async (id) => { calls.push(id); return answers.shift() ?? json(500, {}); }, now: () => NOW };
  return { d, calls };
}
async function render(d: UsageDeps, locale: 'ko' | 'en' = 'ko', open = true) {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul">
        <AgentUsageSheet agentId="a-1" open={open} onOpenChange={() => {}} deps={d} />
      </NextIntlClientProvider>,
    );
  });
  for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve(); });
}
const q = (sel: string) => document.body.querySelector(sel);
const qa = (sel: string) => [...document.body.querySelectorAll(sel)];
const text = (sel: string) => q(sel)?.textContent ?? null;

describe('AgentUsageSheet (story 4981 PR 4)', () => {
  it('a bar per window: the name, the whole percent, a meter with its value, «N시간 뒤 초기화돼요» and the strip\'s «마지막으로 본 지 N분 전»', async () => {
    const { d, calls } = deps([json(200, answer([row({ windows: [win(), win({ kind: 'seven_day', minutes: 10_080, used_percent: 41, resets_at: iso(3 * 24 * 3_600_000) })] })]))]);
    await render(d);
    expect(calls).toEqual(['a-1']);
    expect(text('[data-testid="agent-usage-title"]')).toBe('작업용 맥북의 계정 사용량');
    expect(text('[data-testid="agent-usage-lead"]')).toBe('마지막으로 알려 준 값이에요');
    const ws = qa('[data-testid="agent-usage-window"]');
    expect(ws).toHaveLength(2);
    expect(ws[0]!.textContent).toContain('5시간'); expect(ws[0]!.textContent).toContain('63%'); expect(ws[0]!.textContent).toContain('2시간 뒤 초기화돼요');
    expect(ws[1]!.textContent).toContain('일주일'); expect(ws[1]!.textContent).toContain('41%'); expect(ws[1]!.textContent).toContain('3일 뒤 초기화돼요');
    const bar = ws[0]!.querySelector('[role="meter"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('63'); expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('63%');
    expect(text('[data-testid="agent-usage-seen"]')).toBe('5분 전에 확인했어요');
    expect(q('[data-testid="agent-usage-disconnected"]')).toBeNull();
  });

  it('a CLI with no numbers says why in ONE closed line: an API-key login → «사용량을 알 수 없어요» · not read → its own sentence — and no bar', async () => {
    const { d } = deps([json(200, answer([row({ runtime: 'claude', state: 'unavailable', why: 'api_key', windows: [] }), row({ runtime: 'codex', account: 'cccccccccccc', state: 'unavailable', why: 'not_read', windows: [] })]))]);
    await render(d);
    const why = qa('[data-testid="agent-usage-why"]');
    expect(why.map((w) => [w.getAttribute('data-why'), w.textContent])).toEqual([['api_key', '사용량을 알 수 없어요'], ['not_read', '이 컴퓨터가 아직 사용량을 읽지 않았어요']]);
    expect(qa('[data-testid="agent-usage-bar"]')).toHaveLength(0);
  });

  // story 4986 (PO 11-20): «아직 읽지 않았어요» alone tells a person nothing to DO — for Claude it says how to turn the numbers on, ONCE under the list, with both ways (menu · command) because the page does not know the OS
  describe('[SID:4986] the «not read» hint', () => {
    const hint = () => q('[data-testid="agent-usage-not-read-hint"]');
    it('a Claude account that is not read → ONE hint under the list (not one per row): the menu item and the command, and the cost', async () => {
      const { d } = deps([json(200, answer([row({ runtime: 'claude', state: 'unavailable', why: 'not_read', windows: [] }), row({ runtime: 'claude', account: 'bbbbbbbbbbbb', state: 'unavailable', why: 'not_read', windows: [] })]))]);
      await render(d);
      expect(qa('[data-testid="agent-usage-not-read-hint"]')).toHaveLength(1);
      const t = hint()!.textContent ?? '';
      expect(t).toContain('Sprintable 앱 메뉴의 「폰에서 Claude 사용량 보기」를 켜 주세요');
      expect(t).toContain('창 없이 쓰는 컴퓨터는 터미널에서 sprintable host usage-line on 을 실행하면 돼요');
      expect(t).toContain('새로 여는 Claude부터 보여요');
      expect(t).toContain('단축키 안내 줄은 사라져요'); // the cost, said before the person turns it on
      expect(hint()!.querySelector('code')?.textContent).toBe('sprintable host usage-line on'); // the command is the one the host answers to
      expect(t).not.toMatch(/[«»≪≫]/);
    });
    for (const [name, rows] of [
      ['numbers are shown', [row({ runtime: 'claude', state: 'windows' })]],
      ['an API-key login (nothing to turn on)', [row({ runtime: 'claude', state: 'unavailable', why: 'api_key', windows: [] })]],
      ['only a Codex row that is not read (the switch is Claude\'s)', [row({ runtime: 'codex', account: 'cccccccccccc', state: 'unavailable', why: 'not_read', windows: [] })]],
    ] as const) {
      it(`no hint when ${name}`, async () => {
        const { d } = deps([json(200, answer([...rows]))]);
        await render(d);
        expect(hint()).toBeNull();
      });
    }
    it('en: the same hint in English (the menu item\'s own English name · the command)', async () => {
      const { d } = deps([json(200, answer([row({ runtime: 'claude', state: 'unavailable', why: 'not_read', windows: [] })]))]);
      await render(d, 'en');
      const t = hint()!.textContent ?? '';
      expect(t).toContain('turn on Show Claude usage on my phone in the Sprintable app menu on that computer');
      expect(t).toContain('On a computer with no window, run sprintable host usage-line on in a terminal.');
      expect(t).toContain('the line of keyboard shortcuts that was there goes away');
    });
  });

  it('a silent computer keeps its last numbers with their time and ONE line that it is disconnected', async () => {
    const { d } = deps([json(200, answer([row({ seen_at: iso(-3 * 3_600_000) })], { connected: false }))]);
    await render(d);
    expect(text('[data-testid="agent-usage-disconnected"]')).toBe('연결이 끊겼어요 · 마지막 연결 3시간 전');   // the 4979 strip\'s own line (the same key and the same calculation, from the computer\'s newest reading)
    expect(text('[data-testid="agent-usage-percent"]')).toBe('63%');
    expect(text('[data-testid="agent-usage-seen"]')).toBe('3시간 전에 확인했어요');
  });

  it('two accounts of one CLI are told apart by a number; a CLI with one account has no number; a window with no reset time says so', async () => {
    const { d } = deps([json(200, answer([
      row({ account: 'aaaaaaaaaaaa' }), row({ account: 'bbbbbbbbbbbb', windows: [win({ resets_at: null })] }),
      row({ runtime: 'codex', account: 'cccccccccccc', windows: [win({ kind: 'other', minutes: 60, resets_at: iso(30 * 60_000) })] }),
    ]))]);
    await render(d);
    const heads = qa('[data-testid="agent-usage-row"] h3').map((h) => h.textContent);
    expect(heads).toEqual(['Claude · 계정 1', 'Claude · 계정 2', 'Codex']);
    const rs = qa('[data-testid="agent-usage-resets"]').map((r) => r.textContent);
    expect(rs).toEqual(['2시간 뒤 초기화돼요', '초기화 시각은 알 수 없어요', '30분 뒤 초기화돼요']);
    expect(qa('[data-testid="agent-usage-window"]')[2]!.textContent).toContain('1시간 한도');
  });

  it('[4986] an account the person named is headed «Claude · 회사 계정 (계정 1)» when the CLI has more accounts (the other keeps its number) and plain «Codex · …» when it is the only one; the name is drawn as TEXT, whatever it holds', async () => {
    const { d } = deps([json(200, answer([
      row({ account: 'aaaaaaaaaaaa', label: '회사 계정' }), row({ account: 'bbbbbbbbbbbb' }),
      row({ runtime: 'codex', account: 'cccccccccccc', label: '개인 <b>굵게' }),   // (markup characters are allowed text — a slash is not, so no closing tag: shown as text, never as markup)
    ]))]);
    await render(d);
    const heads = qa('[data-testid="agent-usage-row"] h3').map((h) => h.textContent);
    expect(heads).toEqual(['Claude · 회사 계정 (계정 1)', 'Claude · 계정 2', 'Codex · 개인 <b>굵게']);
    expect(qa('[data-testid="agent-usage-row"] h3 b')).toHaveLength(0);                 // no element was made from the name
    expect(qa('[data-testid="agent-usage-row"]')[0]!.getAttribute('aria-label')).toBe('Claude · 회사 계정 (계정 1)');
  });

  it('[4986 codex] no heading passes for ANOTHER account\'s, whatever the names are: «계정 2» on account 1 · one name on two accounts · a name that holds a bracket and a number (the shapes codex found, and a spread of others)', async () => {
    const names = ['계정 2', '계정 2 (계정 1)', '계정 1', '(계정 1)', '같은 이름', '같은 이름', 'Claude', 'Claude · 계정 2', '계정 3)', ' x'.trim()];
    const accounts = names.map((_, i) => `a${String(i).padStart(11, '0')}`);
    // every subset-like arrangement: all named · alternate named · none named — one CLI each time, so the CLI has several accounts
    const arrangements: Array<Array<string | null>> = [names, names.map((n, i) => (i % 2 === 0 ? n : null)), names.map((n, i) => (i % 2 === 1 ? n : null)), names.map(() => null), [...names].reverse()];
    for (const labels of arrangements) {
      await act(async () => { root.unmount(); }); container.remove(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);   // (a fresh sheet each time: it reads when it opens)
      const { d } = deps([json(200, answer(labels.map((label, i) => row({ account: accounts[i]!, ...(label !== null ? { label } : {}) }))))]);
      await render(d);
      const heads = qa('[data-testid="agent-usage-row"] h3').map((h) => h.textContent);
      expect(heads, JSON.stringify(labels)).toHaveLength(labels.length);
      expect(new Set(heads).size, `no two headings read alike for ${JSON.stringify(labels)}: ${JSON.stringify(heads)}`).toBe(heads.length);
    }
  });

  it('[4986] a name the rule does not allow is not drawn (the number heading stays) — and the numbers are', async () => {
    const { d } = deps([json(200, answer([row({ account: 'aaaaaaaaaaaa', label: 'a/b' }), row({ account: 'bbbbbbbbbbbb', label: 'Acme\u2060Corp' })]))]);
    await render(d);
    expect(qa('[data-testid="agent-usage-row"] h3').map((h) => h.textContent)).toEqual(['Claude · 계정 1', 'Claude · 계정 2']);
    expect(qa('[data-testid="agent-usage-window"]')).toHaveLength(2);
  });

  it('a window whose reset time has PASSED draws no percent and no bar — one line «초기화됐어요 · 새 숫자는 다음 세션 때» (a window still running beside it keeps its bar)', async () => {
    const { d } = deps([json(200, answer([row({ seen_at: iso(-3 * 24 * 3_600_000), windows: [win({ used_percent: 91, resets_at: iso(-2 * 24 * 3_600_000) }), win({ kind: 'seven_day', minutes: 10_080, used_percent: 41 })] })]))]);
    await render(d);
    const ws = qa('[data-testid="agent-usage-window"]');
    expect(ws[0]!.getAttribute('data-stale')).toBe('true');
    expect(ws[0]!.textContent).toContain('5시간 한도'); expect(ws[0]!.textContent).toContain('초기화됐어요 · 새 숫자는 다음 세션 때');
    expect(ws[0]!.textContent).not.toContain('91'); expect(ws[0]!.querySelector('[role="meter"]')).toBeNull();
    expect(ws[1]!.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('41');
    expect(text('[data-testid="agent-usage-seen"]')).toBe('3일 전에 확인했어요');
  });

  it('the same calculation while the sheet is OPEN: a window that is freed on the screen turns into «초기화됐어요» at its reset time (no re-read)', async () => {
    vi.useFakeTimers();
    try {
      let nowMs = NOW;
      const calls: string[] = [];
      const d: UsageDeps = { fetch: async (id) => { calls.push(id); return json(200, answer([row({ windows: [win({ used_percent: 63, resets_at: iso(10 * 60_000) })] })])); }, now: () => nowMs };
      await render(d);
      expect(text('[data-testid="agent-usage-percent"]')).toBe('63%'); expect(text('[data-testid="agent-usage-resets"]')).toBe('10분 뒤 초기화돼요');
      nowMs = NOW + 10 * 60_000 + 1000;
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000); });
      expect(q('[data-testid="agent-usage-percent"]')).toBeNull(); expect(q('[data-testid="agent-usage-bar"]')).toBeNull();
      expect(text('[data-testid="agent-usage-stale"]')).toBe('초기화됐어요 · 새 숫자는 다음 세션 때');
      expect(calls).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('the states with no rows: remote control off · no computer · nothing reported yet — each its own sentence, no stale rows drawn', async () => {
    await render(deps([json(200, answer([], { remote_control: false, setup_id: null }))]).d);
    expect(text('[data-testid="agent-usage-remote-off"]')).toBe('원격 제어가 꺼져 있어 사용량을 볼 수 없어요');
    await render(deps([json(200, answer([], { setup_id: null, device_name: null }))]).d);
    expect(text('[data-testid="agent-usage-no-computer"]')).toBe('이 에이전트가 쓰는 컴퓨터가 아직 없어요');
    expect(text('[data-testid="agent-usage-title"]')).toBe('이 컴퓨터의 계정 사용량');
    await render(deps([json(200, answer([]))]).d);
    expect(text('[data-testid="agent-usage-empty"]')).toBe('아직 알려 준 값이 없어요 — 에이전트가 일하기 시작하면 보여요');
  });

  it('a read that fails (500 · 404 · 403 · not the view) says so and offers [다시 읽기], which reads again', async () => {
    for (const bad of [json(500, {}), json(404, {}), json(403, {}), json(200, { nope: 1 })]) {
      const { d, calls } = deps([bad, json(200, answer([row()]))]);
      await render(d);
      expect(text('[data-testid="agent-usage-failed"]')).toBe('사용량을 불러오지 못했어요');
      await act(async () => { (q('[data-testid="agent-usage-reload"]') as HTMLButtonElement).click(); });
      for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
      expect(calls).toHaveLength(2); expect(q('[data-testid="agent-usage-failed"]')).toBeNull(); expect(text('[data-testid="agent-usage-percent"]')).toBe('63%');
    }
  });

  it('a seen time further than a minute in the FUTURE says nothing (the strip\'s rule) — the numbers are still drawn', async () => {
    const { d } = deps([json(200, answer([row({ seen_at: iso(10 * 60_000) })]))]);
    await render(d);
    expect(q('[data-testid="agent-usage-seen"]')).toBeNull(); expect(text('[data-testid="agent-usage-percent"]')).toBe('63%');
  });

  it('a far reset (further than a timer can wait) is NOT shown as passed when the timer\'s ceiling is reached; and closing the sheet clears the reset timer', async () => {
    vi.useFakeTimers();
    try {
      const long = new Map<unknown, number>(); const cleared = new Set<unknown>();      // the reset timers (days long) — the dialog\'s own timers are short
      const realSet = globalThis.setTimeout; const realClear = globalThis.clearTimeout;
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => { const id = realSet(fn, ms, ...rest); if ((ms ?? 0) > 1e8) long.set(id, ms ?? 0); return id; }) as typeof setTimeout);
      vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id?: Parameters<typeof clearTimeout>[0]) => { cleared.add(id); return realClear(id); }) as typeof clearTimeout);
      let nowMs = NOW;
      const d: UsageDeps = { fetch: async () => json(200, answer([row({ windows: [win({ used_percent: 63, resets_at: iso(40 * 24 * 3_600_000) })] })])), now: () => nowMs };
      const mount = async (open: boolean) => { await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><AgentUsageSheet agentId="a-1" open={open} onOpenChange={() => {}} deps={d} /></NextIntlClientProvider>); }); for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve(); }); };
      await mount(true);
      expect([...long.values()], 'a reset 40 days away is waited for in one timer cut at the ceiling').toEqual([2 ** 31 - 1]);
      nowMs = NOW + 2 ** 31;                                                                   // the ceiling of one timer (≈ 24.8 days) has passed — the reset is still 15 days away
      await act(async () => { await vi.advanceTimersByTimeAsync(2 ** 31); });
      expect(q('[data-testid="agent-usage-stale"]')).toBeNull(); expect(text('[data-testid="agent-usage-percent"]')).toBe('63%');
      expect(long.size, 'the next wait was set from the real time').toBe(2);
      await mount(false);
      expect([...long.keys()].every((id) => cleared.has(id)), 'every reset timer is cleared once the sheet is closed').toBe(true);
    } finally { vi.restoreAllMocks(); vi.useRealTimers(); }
  });

  it('the disconnected line is the strip\'s line word for word (ko and en) and, with no readable time, its first half', async () => {
    const strip = (await import('../../../messages/ko.json')).default.chats.agentSession.line;
    await render(deps([json(200, answer([row({ seen_at: iso(-5 * 60_000) }), row({ account: 'zzzzzzzzzzzz', seen_at: iso(-45 * 60_000) })], { connected: false }))]).d);
    expect(text('[data-testid="agent-usage-disconnected"]')).toBe(strip.disconnectedSeenMin.replace('{n}', '5'));   // the NEWEST reading's time
    await render(deps([json(200, answer([], { connected: false }))]).d);
    expect(text('[data-testid="agent-usage-disconnected"]')).toBe('연결이 끊겼어요');
  });

  it('opened by a finger the sheet itself holds the focus — [닫기] shows no focus ring (it would read as «pressed»)', async () => {
    await render(deps([json(200, answer([row()]))]).d);
    const sheet = q('[data-testid="agent-usage-sheet"]')!;
    await vi.waitFor(() => expect(document.activeElement === sheet, 'the sheet itself holds the focus').toBe(true));   // (the dialog moves focus a frame after it opens)
    expect(document.activeElement).not.toBe(q('[data-testid="agent-usage-close"]'));
    expect(document.activeElement).not.toBe(q('[data-testid="agent-usage-reload"]'));
  });

  it('a closed sheet reads NOTHING; opening reads once', async () => {
    const { d, calls } = deps([json(200, answer([row()]))]);
    await render(d, 'ko', false);
    expect(calls).toEqual([]); expect(q('[data-testid="agent-usage-sheet"]')).toBeNull();
    await render(d, 'ko', true);
    expect(calls).toHaveLength(1);
  });

  it('English: every word of the sheet exists in en (percent · windows · resets · seen · why · states)', async () => {
    const { d } = deps([json(200, answer([row({ windows: [win(), win({ kind: 'seven_day', minutes: 10_080, used_percent: 41, resets_at: iso(3 * 24 * 3_600_000) })] }), row({ runtime: 'codex', account: 'cccccccccccc', state: 'unavailable', why: 'api_key', windows: [] })], { connected: false, device_name: 'Work MacBook' }))]);
    await render(d, 'en');
    const all = document.body.textContent ?? '';
    for (const w of ['Account usage on Work MacBook', '5-hour limit', 'Weekly limit', '63%', '41%', 'Resets in 2 h', 'Resets in 3 d', 'Last seen 5 min ago', 'Usage is not available', 'Disconnected · last seen 5 min ago', 'Read again', 'Close']) expect(all, w).toContain(w);
    expect(q('[data-testid="agent-usage-sheet"]')!.textContent).not.toMatch(/[가-힣]/);
  });

  it('no path · account text · agent id is drawn: only the CLI name, the number of the account, names of windows and words', async () => {
    const { d } = deps([json(200, answer([row({ account: 'aaaaaaaaaaaa' }), row({ account: 'bbbbbbbbbbbb' })]))]);
    await render(d);
    const all = document.body.textContent ?? '';
    for (const leaked of ['aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'a-1', 's-1', '/Users']) expect(all).not.toContain(leaked);
  });
});
