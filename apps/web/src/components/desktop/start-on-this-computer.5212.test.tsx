// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import { __resetDesktopAppForTest } from '@/lib/desktop-app';

// story 5212 — «이 컴퓨터에서 켜기»: the way back for an agent made in the Mac app's form whose first door (the app's own box) was missed.
// The PO's conditions: (1) only for an agent that runs on NO computer · (2) it only opens the road — the app's own question stays, the web chooses no run mode and no permission ·
// (3) `kind: 'move'` + the agent id go through · (5) the words name the Mac's buttons verbatim and say where to go when the box was missed.

type Row = { agent_id: string; state: string | null; bound_setup_id: string | null; bound_device_name: string | null };
let agentRows: Row[] = [];
let statesLoaded = true;
vi.mock('@/hooks/use-agent-states', () => ({ useAgentStates: () => ({ rows: agentRows, loaded: statesLoaded, readAt: 0, failed: false }) }));
const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) }) as unknown as Response);
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (...a: unknown[]) => (fetchSpy as unknown as (...x: unknown[]) => Promise<Response>)(...a) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

const { startOfferShown, rowMenuOffersStart, startAnswerOf, pressStartOnThisComputer, boundIdsToAsk, AgentDetailStartOffer } = await import('./start-on-this-computer');
const { UnconnectedAgentStartBand } = await import('@/components/chat/unconnected-agent-start-band');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AGENT = 'a15a991d-fdea-428d-b53a-d1c3a26ab881';
let container: HTMLDivElement;
let root: Root;
const wrap = (node: React.ReactNode, locale: 'ko' | 'en' = 'ko') => (
  <NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="UTC">{node}</NextIntlClientProvider>
);
const flush = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); };
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const calls: unknown[] = [];
let answer: { ok: true } | { ok: false; code: string } = { ok: true };
const MINE = ['s1']; // the setup ids this computer took (the app's answer to ownsSetup)
const appBridge = (extra: Record<string, unknown> = { ownsSetup: async (id: string) => MINE.includes(id) }) => Object.freeze({
  inApp: true as const,
  device: Object.freeze({ name: HERE }),
  runtimes: Object.freeze([]),
  pickFolder: async () => null,
  startHere: async (a: unknown) => { calls.push(a); return answer; },
  setProjectFolder: async () => ({ ok: true as const }),
  ...extra,
});
const setBridge = (b: unknown) => { (window as unknown as { sprintableDesktop?: unknown }).sprintableDesktop = b; };

beforeEach(() => {
  __resetDesktopAppForTest();
  setBridge(undefined);
  calls.length = 0;
  answer = { ok: true };
  agentRows = [];
  statesLoaded = true;
  fetchSpy.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  setBridge(undefined);
  __resetDesktopAppForTest();
});

const HERE = 'Lane 컴퓨터';
const row = (o: Partial<Row> = {}): Row => ({ agent_id: AGENT, state: null, bound_setup_id: null, bound_device_name: null, ...o });
describe('story 5212 — the one rule of the offer (PO 12-15: the four cases, and «this computer» by setup ID)', () => {
  const base = { inApp: true, statesLoaded: true, row: row() as Row | null | undefined, neverConnected: true as boolean | null | undefined, boundHere: null as boolean | null | undefined };
  it('case 1 — never connected, bound to no computer, no session → shown', () => {
    expect(startOfferShown(base)).toBe(true);
    expect(startOfferShown({ ...base, row: null })).toBe(true); // the read has no row for it: no session · no computer
  });
  it('case 2 — bound to THIS computer (the app took that setup) but not running (the Mac box was [취소]) → shown, even though it connected once', () => {
    const bound = row({ bound_setup_id: 's1', bound_device_name: HERE });
    expect(startOfferShown({ ...base, row: bound, neverConnected: false, boundHere: true })).toBe(true);
    expect(startOfferShown({ ...base, row: row({ ...bound, state: 'stopped' }), neverConnected: false, boundHere: true })).toBe(true); // a stopped session is not running
  });
  it('case 3 — bound to ANOTHER computer → not shown (moving it from there stays a deliberate act on the move screen) — also when the NAME is the same (two Macs, one name): only the ID counts', () => {
    const other = row({ bound_setup_id: 's2', bound_device_name: HERE }); // same name as this computer · another setup
    expect(startOfferShown({ ...base, row: other, neverConnected: false, boundHere: false })).toBe(false);
    expect(startOfferShown({ ...base, row: other, neverConnected: true, boundHere: false })).toBe(false);
    expect(startOfferShown({ ...base, row: other, boundHere: null })).toBe(false); // not asked yet · unanswered · an app without the hand
    expect(startOfferShown({ ...base, row: other, boundHere: undefined })).toBe(false);
  });
  it('case 4 — running (a live session of it) → not shown, on this computer or any', () => {
    for (const state of ['working', 'idle', 'starting', 'waiting_input', 'error', 'paused_limit', 'unrecognized']) {
      expect(startOfferShown({ ...base, row: row({ state, bound_setup_id: 's1' }), boundHere: true })).toBe(false);
      expect(startOfferShown({ ...base, row: row({ state }) })).toBe(false);
    }
  });
  it('the rest: a browser · the first read not answered · a system publisher · «connected before, bound to none» (unknown) · unreadable verified → not shown', () => {
    expect(startOfferShown({ ...base, inApp: false })).toBe(false);
    expect(startOfferShown({ ...base, statesLoaded: false })).toBe(false);
    expect(startOfferShown({ ...base, systemPublisher: true })).toBe(false);
    expect(startOfferShown({ ...base, neverConnected: false })).toBe(false);
    expect(startOfferShown({ ...base, neverConnected: null })).toBe(false);
    expect(startOfferShown({ ...base, neverConnected: undefined })).toBe(false);
  });
  it('the ids the app is asked about: bound and not running, once each', () => {
    expect(boundIdsToAsk([row({ bound_setup_id: 's1' }), row({ bound_setup_id: 's1', state: 'stopped' }), row({ bound_setup_id: 's2', state: 'working' }), row()])).toEqual(['s1']);
  });
  it('the app\'s answer becomes the line the person reads (declined · busy · anything else = failed) and a throw is «failed»', async () => {
    expect(startAnswerOf({ ok: true })).toEqual({ ok: true });
    expect(startAnswerOf({ ok: false, code: 'declined' })).toEqual({ ok: false, line: 'declined' });
    expect(startAnswerOf({ ok: false, code: 'busy' })).toEqual({ ok: false, line: 'appBusy' });
    expect(startAnswerOf({ ok: false, code: 'box_open' })).toEqual({ ok: false, line: 'boxOpen' }); // story 5212 (PO 12-16): the app's open confirmation box was brought forward
    expect(startAnswerOf({ ok: false, code: 'ignored' })).toEqual({ ok: false, line: 'failed' });
    expect(startAnswerOf(null)).toEqual({ ok: false, line: 'failed' });
    expect(await pressStartOnThisComputer({ startHere: async () => { throw new Error('x'); } }, AGENT)).toEqual({ ok: false, line: 'failed' });
  });
  it('the press hands the app THIS agent and the kind «move» — and nothing else (no mode · no permission · no folder: condition 2)', async () => {
    const seen: unknown[] = [];
    await pressStartOnThisComputer({ startHere: async (a) => { seen.push(a); return { ok: true }; } }, AGENT);
    expect(seen).toEqual([{ agentId: AGENT, kind: 'move' }]);
  });
});

describe('story 5212 — the agent LIST\'s row menu decides with the same rule (codex: a row-menu-only wrong ownership check must not pass)', () => {
  const APP = { startHere: async () => ({ kind: 'opened' }) } as never;
  const menu = (o: Partial<Parameters<typeof rowMenuOffersStart>[0]> = {}) => rowMenuOffersStart({ bridge: APP, statesLoaded: true, row: row(), verified: false, owned: new Map(), systemPublisher: false, ...o });
  it('case 1 — never connected, bound to none → offered', () => { expect(menu()).toBe(true); expect(menu({ row: undefined })).toBe(true); });
  it('case 2 — bound to a setup THIS computer took (the app said yes for that id) and not running → offered', () => {
    expect(menu({ row: row({ bound_setup_id: 's1' }), verified: true, owned: new Map([['s1', true]]) })).toBe(true);
  });
  it('case 3 — bound to a setup this computer did NOT take → not offered; the app\'s answer for ANOTHER id does not count; the computer NAME never counts (same name · different id)', () => {
    const other = row({ bound_setup_id: 's2', bound_device_name: HERE });
    expect(menu({ row: other, verified: true, owned: new Map([['s2', false]]) })).toBe(false);
    expect(menu({ row: other, verified: true, owned: new Map([['s1', true]]) })).toBe(false);
    expect(menu({ row: other, verified: false, owned: new Map() })).toBe(false); // not answered yet
  });
  it('case 4 — running → not offered even when bound here', () => {
    expect(menu({ row: row({ bound_setup_id: 's1', state: 'working' }), owned: new Map([['s1', true]]) })).toBe(false);
  });
  it('a browser · before the first read · a system publisher · connected once and bound to none → not offered', () => {
    expect(menu({ bridge: undefined })).toBe(false);
    expect(menu({ statesLoaded: false })).toBe(false);
    expect(menu({ systemPublisher: true })).toBe(false);
    expect(menu({ verified: true })).toBe(false);
  });
});

describe('story 5212 — the room\'s band', () => {
  const band = () => wrap(<UnconnectedAgentStartBand text="이 에이전트는 연결 안 됨" href="/organization/workforce/x" linkLabel="연결 설정 보기" agentId={AGENT} agentName="Claude Code" />);
  it('in a browser: the plain band — no button, no hint, and no live read is made', async () => {
    await act(async () => { root.render(band()); });
    await flush();
    expect(q('unconnected-agent-band')).not.toBeNull();
    expect(q('unconnected-agent-band-link')).not.toBeNull();
    expect(q('start-on-this-computer-button')).toBeNull();
    expect(q('start-on-this-computer-hint')).toBeNull();
  });
  it('in the app, an agent no computer runs: the button and the first-time hint (the Mac box\'s own button names · where to go when it was missed)', async () => {
    setBridge(appBridge());
    await act(async () => { root.render(band()); });
    await flush();
    expect(q('start-on-this-computer-button')?.textContent).toBe('이 컴퓨터에서 켜기');
    const hint = q('start-on-this-computer-hint')?.textContent ?? '';
    expect(hint).toContain('이 Mac에 에이전트 1개를 설정할까요?'); // the box's own question, verbatim (receiveWords)
    expect(hint).toContain('[설정하기]'); // its own button names, verbatim
    expect(hint).toContain('[취소]');
    expect(hint).toContain('[이 컴퓨터에서 켜기]'); // where to go if it was missed
  });
  it('in the app, an agent that a computer already runs (a live session): no button (condition 1 — the start is only for an agent that runs nowhere)', async () => {
    setBridge(appBridge());
    agentRows = [row({ state: 'working', bound_setup_id: 's1', bound_device_name: HERE })];
    await act(async () => { root.render(band()); });
    await flush();
    expect(q('start-on-this-computer-button')).toBeNull();
    expect(q('unconnected-agent-band')).not.toBeNull();
  });
  it('before the first live read answers: no button (no flash)', async () => {
    setBridge(appBridge());
    statesLoaded = false;
    await act(async () => { root.render(band()); });
    await flush();
    expect(q('start-on-this-computer-button')).toBeNull();
  });
  it('pressing it asks the app once with {agentId, kind: move}, says what to do next, and says «취소» when the Mac box was declined', async () => {
    setBridge(appBridge());
    await act(async () => { root.render(band()); });
    await flush();
    await act(async () => { (q('start-on-this-computer-button') as HTMLButtonElement).click(); });
    await flush();
    expect(calls).toEqual([{ agentId: AGENT, kind: 'move' }]);
    const line = q('start-on-this-computer-line');
    expect(line?.getAttribute('data-state')).toBe('ok');
    expect(line?.textContent).toContain('[옮기기]');
    expect(line?.textContent).toContain('[설정하기]');
    answer = { ok: false, code: 'declined' };
    await act(async () => { (q('start-on-this-computer-button') as HTMLButtonElement).click(); });
    await flush();
    expect(q('start-on-this-computer-line')?.getAttribute('data-state')).toBe('declined');
    expect(q('start-on-this-computer-line')?.textContent).toContain('[취소]');
  });
  it('[PO 12-16] the app says its confirmation box is still open (box_open): the line asks the person to answer THAT box — never «restart the app» — in both languages', async () => {
    setBridge(appBridge());
    answer = { ok: false, code: 'box_open' };
    await act(async () => { root.render(band()); });
    await flush();
    await act(async () => { (q('start-on-this-computer-button') as HTMLButtonElement).click(); });
    await flush();
    const line = q('start-on-this-computer-line');
    expect(line?.getAttribute('data-state')).toBe('boxOpen');
    expect(line?.textContent).toContain('열려 있는 확인 상자에 답해 주세요');
    expect(line?.textContent).not.toContain('다시 켠');
    await act(async () => { root.render(wrap(band().props.children, 'en')); });
    await flush();
    await act(async () => { (q('start-on-this-computer-button') as HTMLButtonElement).click(); });
    await flush();
    expect(q('start-on-this-computer-line')?.textContent).toContain('answer the confirmation box that is open');
    expect(q('start-on-this-computer-line')?.textContent).not.toMatch(/Restart the app/i);
  });
});

describe('story 5212 — the agent detail page\'s place', () => {
  const detail = (neverConnected: boolean | null | undefined) => wrap(<AgentDetailStartOffer agentId={AGENT} agentName="Claude Code" neverConnected={neverConnected} systemPublisher={false} />);
  it('in a browser: nothing', async () => {
    await act(async () => { root.render(detail(true)); });
    await flush();
    expect(q('start-on-this-computer-detail')).toBeNull();
  });
  it('in the app: the same four cases from the page\'s own agent (`verified` from the single read) and the shared live row — no list is read again', async () => {
    setBridge(appBridge());
    const cases: Array<[string, boolean | null | undefined, Row[], boolean]> = [
      ['never connected', true, [], true],
      ['bound to this computer, not running', false, [row({ bound_setup_id: 's1', bound_device_name: HERE })], true],
      ['bound to another computer', false, [row({ bound_setup_id: 's2', bound_device_name: '다른 컴퓨터' })], false],
      ['bound to another computer with the SAME name', false, [row({ bound_setup_id: 's2', bound_device_name: HERE })], false],
      ['running here', false, [row({ state: 'working', bound_setup_id: 's1', bound_device_name: HERE })], false],
      ['verified not read', undefined, [], false],
    ];
    for (const [name, never, rows, shown] of cases) {
      agentRows = rows;
      root = createRoot(container);
      await act(async () => { root.render(detail(never)); });
      await flush();
      expect([name, q('start-on-this-computer-button') !== null]).toEqual([name, shown]);
      if (shown) expect(q('start-on-this-computer-hint')).not.toBeNull();
      await act(async () => { root.unmount(); });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('story 5212 — an app without the ownsSetup hand', () => {
  it('a never-connected agent still gets the button; an agent bound to a computer gets none (it cannot be told which — a miss hides, it never shows a wrong one)', async () => {
    setBridge(appBridge({}));
    agentRows = [row({ bound_setup_id: 's1', bound_device_name: HERE })];
    await act(async () => { root.render(wrap(<AgentDetailStartOffer agentId={AGENT} agentName="Claude Code" neverConnected={false} systemPublisher={false} />)); });
    await flush();
    expect(q('start-on-this-computer-button')).toBeNull();
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    agentRows = [];
    await act(async () => { root.render(wrap(<AgentDetailStartOffer agentId={AGENT} agentName="Claude Code" neverConnected={true} systemPublisher={false} />)); });
    await flush();
    expect(q('start-on-this-computer-button')).not.toBeNull();
  });
});

describe('story 5212 — the words and where the offer is placed (pins that go RED when reverted)', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8');
  it('both languages carry the same keys under desktop.startOnThisComputer, and the hint names the Mac box buttons', () => {
    const ko = (koMessages as unknown as { desktop: { startOnThisComputer: Record<string, string> } }).desktop.startOnThisComputer;
    const en = (enMessages as unknown as { desktop: { startOnThisComputer: Record<string, string> } }).desktop.startOnThisComputer;
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort());
    expect(en.hint).toContain('[Set up]');
    expect(en.opened).toContain('[Move]');
  });
  it('[PO 12-16] the box_open line exists in both languages for both pages, says nothing of restarting the app, and the recruiter page reads the code', () => {
    const ko = (koMessages as unknown as { desktop: { startOnThisComputer: Record<string, string> } }).desktop.startOnThisComputer;
    const en = (enMessages as unknown as { desktop: { startOnThisComputer: Record<string, string> } }).desktop.startOnThisComputer;
    expect(ko.boxOpen).toContain('열려 있는 확인 상자에 답해 주세요'); expect(ko.boxOpen).not.toMatch(/다시 켠|앱을 다시/);
    expect(en.boxOpen).not.toMatch(/restart/i);
    const rk = (koMessages as unknown as { recruiter: Record<string, string> }).recruiter; const re = (enMessages as unknown as { recruiter: Record<string, string> }).recruiter;
    expect(rk.startHereBoxOpen).toContain('열려 있는 확인 상자에 답해 주세요'); expect(re.startHereBoxOpen).not.toMatch(/restart/i);
    const rc = src('app/(authenticated)/organization/workforce/recruiter/recruiter-client.tsx');
    expect(rc.split("t(startHere.code === 'box_open' ? 'startHereBoxOpen' : 'startHereFailed')").length - 1).toBe(3); // all three places
  });
  it('the three places mount the offer: the room\'s one-agent band · the row menu · the detail page', () => {
    expect(src('components/chat/chat-view.tsx')).toMatch(/<UnconnectedAgentStartBand[\s\S]*?agentId=\{unconnectedAgentParticipants\[0\]!\.member_id\}/);
    expect(src('components/agents/agent-management-tab.tsx')).toMatch(/key: 'startHere'[\s\S]*?pressStartOnThisComputer\(inMacApp, agent\.id\)/);
    expect(src('components/agents/agent-management-tab.tsx')).toMatch(/rowMenuOffersStart\(\{ bridge: inMacApp, statesLoaded, row: stateByAgent\.get\(agent\.id\), verified: agent\.verified, owned: ownedSetups/); // one rule, no copy in the tab
    expect(src('app/(authenticated)/organization/workforce/[id]/page.tsx')).toMatch(/<AgentDetailStartOffer agentId=\{id\} agentName=\{agent\.name\} neverConnected=\{agent\.verified === false\}/);
  });
  it('the hint is true for both offered cases (never connected AND bound here but stopped): it says «not running right now», never «never started»', () => {
    const ko = (koMessages as unknown as { desktop: { startOnThisComputer: Record<string, string> } }).desktop.startOnThisComputer;
    const en = (enMessages as unknown as { desktop: { startOnThisComputer: Record<string, string> } }).desktop.startOnThisComputer;
    expect(ko.hint).not.toContain('켜진 적이 없어요');
    expect(en.hint).not.toContain('never been started');
  });
  it('the band hint is read in the foreground colour, not the muted one, on the warning tint (the contrast guard)', () => {
    expect(src('components/chat/unconnected-agent-band.tsx')).not.toMatch(/text-muted-foreground/);
  });
  it('the press always asks for the move kind (a reverted `kind` goes RED here and in the press test above)', () => {
    expect(src('components/desktop/start-on-this-computer.tsx')).toMatch(/bridge\.startHere\(\{ agentId, kind: 'move' \}\)/);
    expect(src('lib/desktop-app.ts')).toMatch(/startHere\(a: \{ agentId: string; kind\?: 'move' \}\)/);
  });
});
