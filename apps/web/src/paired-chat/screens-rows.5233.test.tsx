// @vitest-environment jsdom
// [SID:5233] the stories row of the paired window's menu: ONE row in the registry that names the web sidebar's catalog item the stories live in (`board`) — its name, icon and place are THAT item's
// (screen-meta.ts), no tab-name key and no hand-picked icon of its own. There is no projects row: the web picks a project in the switcher at the top of the side bar, not in a menu row.
import { describe, expect, it } from 'vitest';
import { isValidElement } from 'react';
import { PAIRED_SCREENS } from './screens';
import { PairedStories } from './stories-screen';
import { PairedAgents } from './agents-screen';
import { navItemOf } from './screen-meta';

describe('the stories row of the screens registry', () => {
  it('⭐ the registry is chats · docs · stories · agents, each id once, and the stories row names the catalog item `board` (no label key, no icon, no route of its own)', () => {
    expect(PAIRED_SCREENS.map((s) => s.id)).toEqual(['chats', 'docs', 'stories', 'agents']);
    const row = PAIRED_SCREENS[2]!;
    expect(row.nav).toBe('board');
    expect(Object.keys(row).sort()).toEqual(['id', 'nav', 'render']);
    expect(navItemOf(row)?.id).toBe('board');
    expect(PAIRED_SCREENS.some((s) => s.id === 'projects')).toBe(false); // (no projects row: the switcher is the web's way to choose a project)
  });

  it('⭐ the stories row draws the stories screen for the member\'s project (and keeps no mount behind another screen)', () => {
    const row = PAIRED_SCREENS[2]!;
    const el = row.render({ me: { id: 'm', org_id: 'o', project_id: 'p-1', project_name: '프로젝트', name: null, role: 'member' }, room: false });
    expect(isValidElement(el)).toBe(true);
    const node = el as { type: unknown; props: { projectId: unknown; projectName: unknown } };
    expect(node.type).toBe(PairedStories);
    expect(node.props.projectId).toBe('p-1'); expect(node.props.projectName).toBe('프로젝트');
    expect(row.keepMounted).toBeUndefined();
    const whole = row.render({ me: { id: 'm', org_id: 'o', project_id: null, project_name: null, name: null, role: 'member' }, room: false }) as { props: { projectId: unknown } };
    expect(whole.props.projectId).toBeNull(); // a pairing of the whole organization: the screen asks for the person's projects itself
  });

  it('⭐ story 5228 AC2: the agents row names the catalog item `org-workforce` (its name, icon and place are THAT item\'s), draws the read-only agents screen, and keeps no mount behind another screen', () => {
    const row = PAIRED_SCREENS[3]!;
    expect(row.id).toBe('agents'); expect(row.nav).toBe('org-workforce');
    expect(Object.keys(row).sort()).toEqual(['id', 'nav', 'render']);
    expect(navItemOf(row)?.id).toBe('org-workforce');
    const el = row.render({ me: { id: 'm', org_id: 'o', project_id: null, project_name: null, name: null, role: 'member' }, room: false }) as { type: unknown };
    expect(el.type).toBe(PairedAgents);
  });
});
