import { describe, expect, it } from 'vitest';
import {
  activeAgentCount,
  pressLeavesPage,
  shouldConfirmWindowClose,
  splitAgentsForWindow,
  wantsHireWindow,
  withHireParam,
} from './agents-window-rules';

const agents = [
  { id: 'a', is_active: true },
  { id: 'b', is_active: false },
  { id: 'c', is_active: true },
  { id: 'd', is_active: false },
  { id: 'e', is_active: false },
];

describe('story 5161 — pressLeavesPage (the only link press the key guard holds back)', () => {
  const here = 'http://localhost/chats?hire=1';
  const base = { button: 0 };
  it('holds back a plain press to another page of the app', () => {
    expect(pressLeavesPage({ ...base, href: 'http://localhost/flow?view=list' }, here)).toBe(true);
    expect(pressLeavesPage({ ...base, href: '/flow?view=list' }, here)).toBe(true);
  });
  it('lets through new tab, download, modified and non-primary presses', () => {
    const href = 'http://localhost/flow';
    expect(pressLeavesPage({ ...base, href, target: '_blank' }, here)).toBe(false);
    expect(pressLeavesPage({ ...base, href, download: true }, here)).toBe(false);
    for (const k of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const) expect(pressLeavesPage({ ...base, href, [k]: true }, here)).toBe(false);
    expect(pressLeavesPage({ button: 1, href }, here)).toBe(false);
  });
  it('lets through a custom scheme, another origin and a jump inside the page', () => {
    expect(pressLeavesPage({ ...base, href: 'ai.sprintable:/desktop/setup?x=1' }, here)).toBe(false);
    expect(pressLeavesPage({ ...base, href: 'https://example.com/a' }, here)).toBe(false);
    expect(pressLeavesPage({ ...base, href: '#section' }, here)).toBe(false);
    expect(pressLeavesPage({ ...base, href: 'http://localhost/chats?hire=1#x' }, here)).toBe(false);
  });
  it('does not throw on an address it cannot read', () => {
    expect(pressLeavesPage({ ...base, href: 'http://' }, here)).toBe(false);
  });
});

describe('story 5161 — agents window rules', () => {
  it('folds the switched-off agents and keeps the server order inside each group', () => {
    const { active, inactive } = splitAgentsForWindow(agents);
    expect(active.map((a) => a.id)).toEqual(['a', 'c']);
    expect(inactive.map((a) => a.id)).toEqual(['b', 'd', 'e']);
  });

  it('⭐the server\'s own publisher (switched on) is in neither group and is not counted', () => {
    const withPublisher = [...agents, { id: 'sys', is_active: true, runtime_type: 'system-publisher' }, { id: 'sys-off', is_active: false, runtime_type: 'system-publisher' }];
    const { active, inactive } = splitAgentsForWindow(withPublisher);
    expect(active.map((a) => a.id)).toEqual(['a', 'c']);
    expect(inactive.map((a) => a.id)).toEqual(['b', 'd', 'e']);
    expect(activeAgentCount(withPublisher)).toBe(2);
  });

  it('counts only the switched-on agents (the head button and the list can never disagree)', () => {
    expect(activeAgentCount(agents)).toBe(2);
    expect(activeAgentCount(agents)).toBe(splitAgentsForWindow(agents).active.length);
    expect(activeAgentCount([])).toBe(0);
  });

  it('asks before closing only while a key is on screen and not yet copied', () => {
    expect(shouldConfirmWindowClose({ keyShown: true, keyCopied: false })).toBe(true);
    expect(shouldConfirmWindowClose({ keyShown: true, keyCopied: true })).toBe(false);
    expect(shouldConfirmWindowClose({ keyShown: false, keyCopied: false })).toBe(false);
  });

  it('reads ?hire=1 and writes it back without losing the other query parts', () => {
    expect(wantsHireWindow('?hire=1')).toBe(true);
    expect(wantsHireWindow('hire=true&x=1')).toBe(true);
    expect(wantsHireWindow('?hire=0')).toBe(false);
    expect(wantsHireWindow('')).toBe(false);
    expect(wantsHireWindow(null)).toBe(false);
    expect(withHireParam('?p=abc', true)).toBe('?p=abc&hire=1');
    expect(withHireParam('?p=abc&hire=1', false)).toBe('?p=abc');
    expect(withHireParam('?hire=1', false)).toBe('');
  });
});
