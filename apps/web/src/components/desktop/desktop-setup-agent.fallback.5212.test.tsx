// @vitest-environment jsdom
//
// story 5212 (condition 4, PO 12-16) — the `agent=` page falls to the FULL setup page when the quick card cannot take the agent (not in this project's team · not movable now ·
// the person cannot move agents · no project yet). That fall is a second call site of `DesktopSetup` and must hand over what the address said, like the first one
// (desktop-setup.tsx): `canWorkdir` (the app's `caps=workdir` — the progress page's [작업 폴더 고르기] links are drawn from it; without it a person is told to find a
// button «below the window» with no link) and `initialKind` (`kind=move` → the move chosen). This file pins the props at the boundary: `DesktopSetup` is replaced by a recorder.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

const { ctx, seen } = vi.hoisted(() => ({ ctx: vi.fn(), seen: [] as Record<string, unknown>[] }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ctx() }));
vi.mock('next/navigation', async (orig) => ({ ...(await orig<typeof import('next/navigation')>()), useSearchParams: () => null }));
vi.mock('@/lib/ee', () => ({ isEEEnabled: () => false }));
vi.mock('./desktop-setup', async (orig) => ({ ...(await orig<typeof import('./desktop-setup')>()), DesktopSetup: (p: Record<string, unknown>) => { seen.push(p); return null; } }));

import { DesktopSetupAgent } from './desktop-setup-quick';
import { parseSetupFragment } from '@/lib/desktop-setup';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = `${'A'.repeat(20)}_-${'b'.repeat(21)}`;
const PROJ = '11111111-1111-4111-8111-111111111111';
const AGENT = '22222222-2222-4222-8222-222222222222';
let container: HTMLDivElement;
let root: Root;
let inProject: boolean;

const frag = (caps: string, extra = '') => `#code=${CODE}&runtimes=claude,codex&caps=${caps}&rv=claude:2.1.289&agent=${AGENT}${extra}`;
const member = (role: string) => ({ projectId: PROJ, currentProjectSlug: 'proj', userName: 'x', orgId: 'o-1', orgMemberships: [{ orgId: 'o-1', orgName: 'O', orgSlug: 'o', role }], projectMemberships: [{ projectId: PROJ, projectName: 'P', orgId: 'o-1' }] });

beforeEach(() => {
  seen.length = 0; inProject = false;
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('/api/desktop/setup/agents')) return new Response(JSON.stringify({ agents: [{ id: AGENT, name: 'Dan', runtime: 'claude', live_keys: 0, last_used_at: null, in_project: inProject }] }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
  ctx.mockReturnValue(member('owner'));
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

async function render(hash: string) {
  const query = parseSetupFragment(hash)!;
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><DesktopSetupAgent query={query} onTeam={() => {}} /></NextIntlClientProvider>); });
  for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const last = () => seen[seen.length - 1];

describe('[SID:5212] the agent page\'s fall to the full setup page hands over canWorkdir and the start kind', () => {
  it('not in the project team (the form agent) · caps=workdir · kind=move → canWorkdir true, initialKind move', async () => {
    await render(frag('move,solo,workdir', '&kind=move'));
    expect(last()).toBeDefined();
    expect(last()!['canWorkdir']).toBe(true); // the fall dropped it → undefined → no folder links on the progress page → fails
    expect(last()!['initialKind']).toBe('move');
    expect(last()!['preselect']).toBe(AGENT); // (already handed over before this story)
  });

  it('an app that did not say workdir and no kind=move → canWorkdir not true, the recipe stays the default', async () => {
    await render(frag('move,solo'));
    expect(last()!['canWorkdir']).not.toBe(true);
    expect(last()!['initialKind']).toBe('recipe');
  });

  it('the other ways to fall hand over the same: a person who cannot move agents (member) · no project', async () => {
    ctx.mockReturnValue(member('member'));
    await render(frag('move,solo,workdir', '&kind=move'));
    expect(last()!['canWorkdir']).toBe(true);
    expect(last()!['initialKind']).toBe('move');
    seen.length = 0;
    await act(async () => { root.render(<div />); });
    ctx.mockReturnValue({ ...member('owner'), projectId: undefined, projectMemberships: [] });
    await render(frag('move,solo,workdir', '&kind=move'));
    expect(last()!['canWorkdir']).toBe(true);
    expect(last()!['initialKind']).toBe('move');
  });
});
