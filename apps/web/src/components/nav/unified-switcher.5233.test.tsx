// @vitest-environment jsdom
// [SID:5233] the project switcher was taken apart (project-switcher-parts.tsx): the list column's UnifiedSwitcher draws the SAME markup as before — the closed trigger and the opened menu
// (the current organization's lines with the check, the gear, «새 프로젝트», another organization, «새 조직») are pinned as files written from the code BEFORE the move.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import koMessages from '../../../messages/ko.json';
import { SidebarProvider } from '@/components/ui/sidebar';
import { UnifiedSwitcher } from './unified-switcher';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/moonklabs/sprintable/board',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/nav/create-organization-dialog', () => ({ CreateOrganizationDialog: () => null }));
vi.mock('@/components/nav/create-project-dialog', () => ({ CreateProjectDialog: () => null }));
vi.mock('@/lib/db/client', () => ({
  fetchWithAuth: async () => ({ ok: true, json: async () => ({ data: [{ id: 'proj-1', name: 'Sprintable' }, { id: 'proj-2', name: '디자인' }] }) }),
  switchOrg: async () => ({ ok: true }), switchProject: async () => ({ ok: true }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORGS = [
  { orgId: 'org-1', orgName: '뭉클랩', orgSlug: 'moonklabs', role: 'admin' },
  { orgId: 'org-2', orgName: '두번째', orgSlug: 'second', role: 'member' },
];
const PROJECTS = [{ projectId: 'proj-1', projectName: 'Sprintable' }, { projectId: 'proj-2', projectName: '디자인' }];
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) })));
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear(), key: () => null, length: 0 });
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });
// the fixtures were written from the code BEFORE the move (the file's own html with only the generated ids blanked) — this test only reads and compares them
const FIXTURES = join(__dirname, '__fixtures__');
function pinned(name: string, html: string) {
  expect(html).toBe(readFileSync(join(FIXTURES, name), 'utf8'));
}
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); };
// (ids the menu library makes are different on every run — only they are blanked)
const plain = (html: string) => html.replace(/(id|aria-controls|aria-labelledby|aria-owns|for)="[^"]*"/g, '$1="_"').replace(/></g, '>\n<');

describe('UnifiedSwitcher — the same markup as before the parts were taken out (story 5233)', () => {
  it('⭐ the closed trigger line and the opened menu are written exactly as before', async () => {
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <SidebarProvider><UnifiedSwitcher orgs={ORGS} currentOrgId="org-1" projects={PROJECTS} currentProjectId="proj-1" /></SidebarProvider>
        </NextIntlClientProvider>,
      );
    });
    await settle();
    pinned('unified-switcher.5233.trigger.html', plain(container.innerHTML));
    const trigger = container.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
    await act(async () => { trigger.click(); });
    await settle();
    const menu = document.body.querySelector('[data-slot="dropdown-menu-content"]') as HTMLElement;
    expect(menu).not.toBeNull();
    pinned('unified-switcher.5233.menu.html', plain(menu.outerHTML));
  });

  it('the className the caller gives the switcher lands on the trigger button (next to the frame\'s own classes)', async () => {
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <SidebarProvider><UnifiedSwitcher orgs={ORGS} currentOrgId="org-1" projects={PROJECTS} currentProjectId="proj-1" className="from-the-caller" /></SidebarProvider>
        </NextIntlClientProvider>,
      );
    });
    await settle();
    const trigger = container.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
    expect(trigger.className).toContain('from-the-caller');
    expect(trigger.className).toContain('min-h-ds-control-xl');
  });
});
