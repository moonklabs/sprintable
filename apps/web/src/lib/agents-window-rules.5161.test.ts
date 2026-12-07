import { describe, expect, it } from 'vitest';
import {
  activeAgentCount,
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

describe('story 5161 — agents window rules', () => {
  it('folds the switched-off agents and keeps the server order inside each group', () => {
    const { active, inactive } = splitAgentsForWindow(agents);
    expect(active.map((a) => a.id)).toEqual(['a', 'c']);
    expect(inactive.map((a) => a.id)).toEqual(['b', 'd', 'e']);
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
