// story 5123 — the helpers of «an agent without a runtime» in the move list, and the two words of copy that must stay together
import { describe, expect, it } from 'vitest';
import koMessages from '../../messages/ko.json';
import enMessages from '../../messages/en.json';
import { blankAsAttachable, blankRuntimeChoices, moveConfirmBody, moveRowState, type BlankRuntimeAgent } from './desktop-setup';

const BLANK: BlankRuntimeAgent = {
  id: 'a-1', name: 'MCP', live_keys: 2, last_used_at: null, in_project: true,
  runtime_choices: [{ id: 'claude', needs_capability: null }, { id: 'codex', needs_capability: null }, { id: 'opencode', needs_capability: 'rt-opencode' }, { id: 'from-a-newer-server', needs_capability: null }],
};

describe('[SID:5123] a blank agent as a move row', () => {
  it('the picker holds the server\'s runtimes in the server\'s order, minus one this page has no label for', () => {
    expect(blankRuntimeChoices(BLANK).map((c) => c.id)).toEqual(['claude', 'codex', 'opencode']);
    expect(blankRuntimeChoices({ runtime_choices: undefined as never })).toEqual([]);
  });

  it('no runtime picked (or one off the list) → no row; a pick → the row the one state rule judges, with the app word the choice needs', () => {
    expect(blankAsAttachable(BLANK, undefined)).toBeNull();
    expect(blankAsAttachable(BLANK, '')).toBeNull();
    expect(blankAsAttachable(BLANK, 'from-a-newer-server')).toBeNull();
    const row = blankAsAttachable(BLANK, 'opencode')!;
    expect(row).toMatchObject({ id: 'a-1', runtime: 'opencode', live_keys: 2, in_project: true, needs_capability: 'rt-opencode' });
    expect(moveRowState(row, ['opencode'], [])).toBe('app-outdated');
    expect(moveRowState(row, ['opencode'], ['rt-opencode'])).toBe('ok');
    expect(moveRowState(blankAsAttachable(BLANK, 'claude')!, ['codex'])).toBe('runtime-missing');
    expect(moveRowState(blankAsAttachable({ ...BLANK, in_project: false }, 'claude')!, ['claude'])).toBe('needs-team');
  });

  it('the body carries a pick in the row of THAT agent only; with no pick the row is as before', () => {
    expect(moveConfirmBody('c', 'p', ['a-1', 'a-2'], [], { 'a-1': 'claude' }).roles).toEqual([{ role: 'move', agent_id: 'a-1', runtime: 'claude' }, { role: 'move', agent_id: 'a-2' }]);
    expect(moveConfirmBody('c', 'p', ['a-1'], ['a-1'], { 'a-1': 'codex' }).roles).toEqual([{ role: 'move', agent_id: 'a-1', add_to_team: true, runtime: 'codex' }]);
    expect(moveConfirmBody('c', 'p', ['a-2']).roles).toEqual([{ role: 'move', agent_id: 'a-2' }]);
    expect(moveConfirmBody('c', 'p', ['a-2'], [], { 'a-1': 'claude' }).roles).toEqual([{ role: 'move', agent_id: 'a-2' }]); // a pick of an agent that is not moved goes nowhere
  });
});

describe('[SID:5123] the name-taken line points at the move link under the card, by its own words', () => {
  it('ko: the line names the link as the link names itself · en: the same', () => {
    const koLink = koMessages.desktop.setup.quick.move.replace(/\s*→\s*$/, '');
    const enLink = enMessages.desktop.setup.quick.move.replace(/\s*→\s*$/, '');
    for (const k of ['nameTaken', 'nameTakenNoSuggestion'] as const) {
      expect(koMessages.desktop.setup.quick[k]).toContain(`«${koLink}»`);
      expect(enMessages.desktop.setup.quick[k]).toContain(`«${enLink}»`);
    }
  });
});
