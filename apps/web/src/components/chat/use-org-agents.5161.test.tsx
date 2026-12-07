// @vitest-environment jsdom
//
// story 5161 — the chat list's agents read: after an organisation switch the old organisation's agents are never shown as the new one's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ orgId: 'org-a' as string, gate: null as null | (() => void) }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ orgId: h.orgId }) }));

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  h.orgId = 'org-a'; h.gate = null;
  vi.stubGlobal('fetch', vi.fn(async () => {
    const org = h.orgId;
    if (org === 'org-b') await new Promise<void>((r) => { h.gate = r; }); // the new organisation's answer is slow
    return new Response(JSON.stringify({ data: [{ id: `${org}-1`, name: org, role: 'member', is_active: true }] }), { status: 200 });
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

async function render() {
  const { useOrgAgents } = await import('./use-org-agents');
  function Probe() { const { agents, state } = useOrgAgents(); return <p data-testid="out">{state}:{agents.map((a) => a.id).join(',')}</p>; }
  await act(async () => { root.render(<Probe />); });
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
  return Probe;
}
const out = () => document.querySelector('[data-testid="out"]')!.textContent;

describe('useOrgAgents — organisation switch', () => {
  it('⭐A에서 B로 바꾸면 B의 답이 올 때까지 A의 에이전트를 B 것처럼 보이지 않는다', async () => {
    const Probe = await render();
    expect(out()).toBe('ready:org-a-1');
    h.orgId = 'org-b';
    await act(async () => { root.render(<Probe />); });
    expect(out()).toBe('loading:'); // not A's list under B
    await act(async () => { h.gate?.(); for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
    expect(out()).toBe('ready:org-b-1');
  });
});
