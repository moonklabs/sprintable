// @vitest-environment jsdom
// [SID:5233] the seen parts of the project switcher draw only what they are given: a piece with no value (or no handler) is not drawn — nothing that does nothing when pressed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import koMessages from '../../../messages/ko.json';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SidebarProvider } from '@/components/ui/sidebar';
import { SwitcherMenuFrame, SwitcherProjectGroup, SwitcherTrigger, SwitcherTriggerFace } from './project-switcher-parts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const nav = koMessages.nav as Record<string, string>;
const LABELS = { loading: koMessages.common.loading, orgSettings: nav.switcherOrgSettingsAria!, newProject: nav.switcherNewProject! };
const LINES = [{ projectId: 'p1', projectName: '첫 프로젝트' }, { projectId: 'p2', projectName: '둘째 프로젝트' }];
let container: HTMLDivElement;
let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; });
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };
const withIntl = (node: React.ReactNode) => <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>;
async function openGroup(group: React.ReactNode) {
  await act(async () => { root.render(withIntl(<DropdownMenu><DropdownMenuTrigger render={<button type="button" data-testid="t">t</button>} /><DropdownMenuContent>{group}</DropdownMenuContent></DropdownMenu>)); });
  await act(async () => { (container.querySelector('[data-testid="t"]') as HTMLElement).click(); });
  await settle();
  return document.body.querySelector('[data-slot="dropdown-menu-content"]') as HTMLElement;
}

describe('SwitcherTriggerFace', () => {
  it('with an organization name: its initial, the name over the project name; without: the project name alone, no initial', async () => {
    await act(async () => { root.render(<div data-testid="a"><SwitcherTriggerFace orgName="뭉클랩" projectName="Sprintable" /></div>); });
    expect(container.textContent).toBe('뭉Sprintable'.replace('뭉', '뭉뭉클랩'));
    await act(async () => { root.render(<div data-testid="b"><SwitcherTriggerFace projectName="Sprintable" /></div>); });
    expect(container.textContent).toBe('Sprintable');
    expect(container.querySelector('.bg-brand')).toBeNull(); // no initial square at all
    await act(async () => { root.render(<div><SwitcherTriggerFace orgName="뭉클랩" projectName={null} /></div>); }); // (while a switch is pending the project name is not given)
    expect(container.textContent).toBe('뭉뭉클랩');
  });
});

describe('SwitcherProjectGroup', () => {
  it('⭐ only the lines are drawn when nothing else is given: no organization header, no gear, no «새 프로젝트», no loading line; the current line has the check', async () => {
    const menu = await openGroup(<SwitcherProjectGroup labels={LABELS} projects={LINES} currentProjectId="p2" onPick={() => {}} />);
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    expect(items.map((i) => i.textContent)).toEqual(['첫 프로젝트', '둘째 프로젝트']);
    expect(items[0]!.querySelector('svg')).toBeNull(); expect(items[1]!.querySelector('svg')).not.toBeNull();
    expect(menu.querySelector('button')).toBeNull(); // no gear
    expect(menu.textContent).not.toContain(nav.switcherNewProject);
  });

  it('⭐ a press on a line gives that project to onPick (once); a disabled group presses nothing', async () => {
    const onPick = vi.fn();
    const menu = await openGroup(<SwitcherProjectGroup labels={LABELS} projects={LINES} onPick={onPick} />);
    await act(async () => { (menu.querySelectorAll('[role="menuitem"]')[1] as HTMLElement).click(); });
    expect(onPick).toHaveBeenCalledTimes(1); expect(onPick).toHaveBeenCalledWith('p2');
  });

  it('⭐ the organization header, the gear (only under a header), «새 프로젝트» and the loading line are drawn exactly when given, and each press reaches its own handler', async () => {
    const onSettings = vi.fn(); const onNew = vi.fn();
    const menu = await openGroup(<SwitcherProjectGroup labels={LABELS} orgName="뭉클랩" projects={LINES} currentProjectId="p1" loading onPick={() => {}} onOrgSettings={onSettings} onNewProject={onNew} />);
    expect(menu.textContent).toContain('뭉클랩'); expect(menu.textContent).toContain(koMessages.common.loading);
    await act(async () => { (menu.querySelector(`button[aria-label="${nav.switcherOrgSettingsAria}"]`) as HTMLElement).click(); });
    expect(onSettings).toHaveBeenCalledTimes(1);
    const newLine = [...menu.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent?.trim() === nav.switcherNewProject) as HTMLElement;
    await act(async () => { newLine.click(); });
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it('⭐ an organization header with no settings handler draws no gear (a gear that does nothing is not drawn)', async () => {
    const menu = await openGroup(<SwitcherProjectGroup labels={LABELS} orgName="뭉클랩" projects={LINES} onPick={() => {}} />);
    expect(menu.textContent).toContain('뭉클랩');
    expect(menu.querySelector('button')).toBeNull();
  });

  it('⭐ a disabled group presses nothing (the lines are marked disabled and onPick is not called)', async () => {
    const onPick = vi.fn();
    const menu = await openGroup(<SwitcherProjectGroup labels={LABELS} projects={LINES} disabled onPick={onPick} />);
    const first = menu.querySelectorAll('[role="menuitem"]')[0] as HTMLElement;
    expect(first.hasAttribute('data-disabled') || first.getAttribute('aria-disabled') === 'true').toBe(true);
    await act(async () => { first.click(); });
    expect(onPick).not.toHaveBeenCalled();
  });

  it('⭐ the words are the caller\'s: the loading line, the gear\'s name and the «새 프로젝트» line show exactly the labels given (the part reads no language of its own)', async () => {
    const menu = await openGroup(<SwitcherProjectGroup orgName="O" projects={LINES} loading labels={{ loading: 'L-1', orgSettings: 'G-2', newProject: 'N-3' }} onPick={() => {}} onOrgSettings={() => {}} onNewProject={() => {}} />);
    expect(menu.textContent).toContain('L-1'); expect(menu.textContent).toContain('N-3');
    expect(menu.querySelector('button')!.getAttribute('aria-label')).toBe('G-2');
  });

  it('the file draws from what it is given: it imports no translation hook, request, router or switcher state', () => {
    const src = readFileSync(join(__dirname, 'project-switcher-parts.tsx'), 'utf8');
    for (const w of ['next-intl', 'next/navigation', 'fetchWithAuth', 'use-unified-switcher', 'useTranslations']) expect(src).not.toContain(w);
  });

  it('a gear handler with no organization name draws no gear (the gear lives in the header)', async () => {
    const menu = await openGroup(<SwitcherProjectGroup labels={LABELS} projects={LINES} onPick={() => {}} onOrgSettings={() => {}} />);
    expect(menu.querySelector('button')).toBeNull();
  });
});

describe('the two frames (trigger · menu) — one frame for the list column and the stories cell', () => {
  async function openFramed(trigger: React.ReactNode, frame: (children: React.ReactNode) => React.ReactNode) {
    await act(async () => {
      root.render(withIntl(<SidebarProvider open={false}><DropdownMenu>{trigger}{frame(<SwitcherProjectGroup labels={LABELS} projects={LINES} onPick={() => {}} />)}</DropdownMenu></SidebarProvider>));
    });
    await act(async () => { (container.querySelector('[data-sidebar="menu-button"]') as HTMLElement).click(); });
    await settle();
  }

  it('⭐ the trigger is the sidebar\'s large menu button (full width, at least the control height) around the face, and the extra props land on that button', async () => {
    await openFramed(<SwitcherTrigger projectName="Sprintable" aria-label="프로젝트" data-testid="trig" />, (c) => <SwitcherMenuFrame>{c}</SwitcherMenuFrame>);
    const button = container.querySelector('[data-testid="trig"]') as HTMLElement;
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('data-sidebar')).toBe('menu-button');
    expect(button.getAttribute('data-size')).toBe('lg');
    expect(button.getAttribute('aria-label')).toBe('프로젝트');
    expect(button.className).toContain('h-auto');
    expect(button.className).toContain('min-h-ds-control-xl');
    expect(button.className).toContain('w-full');
    expect(button.textContent).toBe('Sprintable');
  });

  it('the trigger\'s own className is added to the frame\'s, and disabled shuts the press', async () => {
    await act(async () => { root.render(withIntl(<SidebarProvider open={false}><DropdownMenu><SwitcherTrigger projectName="P" className="extra-x" disabled /></DropdownMenu></SidebarProvider>)); });
    const button = container.querySelector('[data-sidebar="menu-button"]') as HTMLButtonElement;
    expect(button.className).toContain('extra-x');
    expect(button.className).toContain('min-h-ds-control-xl');
    expect(button.disabled).toBe(true);
  });

  it('⭐ the menu frame is at least 16rem wide (w-auto · min-w-64), opens under the trigger, and takes only what the caller adds as className', async () => {
    await openFramed(<SwitcherTrigger projectName="P" />, (c) => <SwitcherMenuFrame className="only-for-the-body">{c}</SwitcherMenuFrame>);
    const menu = document.body.querySelector('[data-slot="dropdown-menu-content"]') as HTMLElement;
    expect(menu.className).toContain('w-auto');
    expect(menu.className).toContain('min-w-64');
    expect(menu.className).toContain('only-for-the-body');
    const positioner = menu.parentElement as HTMLElement;
    expect(positioner.getAttribute('data-side')).toBe('bottom');
    expect(positioner.getAttribute('data-align')).toBe('start');
    expect(menu.textContent).toContain('첫 프로젝트');
  });

  it('⭐ the gear is the ds button (ghost · small icon size: 24 on a mouse, a 44 press on a finger) — no raw button element and no hand-written class or colour in the file', async () => {
    const menu = await openGroup(<SwitcherProjectGroup orgName="O" projects={LINES} labels={LABELS} onPick={() => {}} onOrgSettings={() => {}} />);
    const gear = menu.querySelector('button') as HTMLElement;
    expect(gear.getAttribute('data-slot')).toBe('button');
    expect(gear.getAttribute('aria-label')).toBe(LABELS.orgSettings);
    expect(gear.className).toContain('size-6');
    expect(gear.className).toContain('touch:size-ds-touch');
    expect(gear.className).toContain('hover:bg-muted');
    const src = readFileSync(join(__dirname, 'project-switcher-parts.tsx'), 'utf8');
    expect(src).not.toMatch(/<button[\s>]/);
    expect(src).not.toContain('p-0.5 text-muted-foreground');
  });
});

