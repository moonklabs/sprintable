// story 5237 (AC2) — the second line of an agent's row is ONE pure function for the main computer's list and the paired screens: the pieces, their order, and what is left out when a piece is not held.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentSubtitleParts } from './agent-subtitle';

const words = {
  roleT: (k: string) => ({ roleGroupMember: '구성원', trustRoleLabelQa: 'QA' } as Record<string, string>)[k] ?? k,
  granted: (n: number) => (n === 0 ? '어느 프로젝트에도 없음' : `프로젝트 ${n}곳`),
  modelUnset: '모델 · 런타임 기본값',
  systemNeutral: '시스템 보낸 이',
};
const line = (a: Parameters<typeof agentSubtitleParts>[0]) => agentSubtitleParts(a, words).map((p) => p.text).join(' · ');

describe('agentSubtitleParts', () => {
  it('⭐ draws the pieces in the main computer\'s order: role · projects granted · computer · model not named · system sentence · runtime line', () => {
    expect(line({ role: 'member', grantedCount: 2, deviceName: '서재 맥', modelUnset: true, systemPublisher: true, runtimeLine: 'v1.2 · 세션 3분 전' }))
      .toBe('구성원 · 프로젝트 2곳 · 서재 맥 · 모델 · 런타임 기본값 · 시스템 보낸 이 · v1.2 · 세션 3분 전');
    expect(agentSubtitleParts({ role: 'qa', grantedCount: 0, deviceName: 'x' }, words).map((p) => p.key)).toEqual(['role', 'granted', 'device']);
  });

  it('⭐ a piece that is not held is left out, never guessed: a second computer gives the role and the system flag only (zero projects granted is a piece; «not given» is not)', () => {
    expect(line({ role: 'qa', systemPublisher: false })).toBe('QA');
    expect(line({ role: null, systemPublisher: true })).toBe('시스템 보낸 이');
    expect(line({})).toBe('');
    expect(line({ grantedCount: 0 })).toBe('어느 프로젝트에도 없음');
    expect(line({ role: 'x', modelUnset: false, deviceName: null, runtimeLine: null })).toBe('x');
  });

  it('the role is said by the one role function: an org role and a default job key in words, any other text as it is, an empty one not at all', () => {
    expect(line({ role: 'member' })).toBe('구성원'); expect(line({ role: 'qa' })).toBe('QA'); expect(line({ role: 'developer' })).toBe('developer'); expect(line({ role: '' })).toBe('');
  });

  it('⭐ both screens CALL it (the main computer\'s agent list and the paired agents screen) and neither keeps a role / presence rule of its own on the second line', () => {
    const read = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, f), 'utf8');
    const main = read('../components/agents/agent-management-tab.tsx'); const paired = read('../paired-chat/agents-screen.tsx');
    expect(main).toMatch(/agentSubtitleParts\(/); expect(paired).toMatch(/agentSubtitleParts\(/);
    expect(paired).not.toMatch(/\[kindOf\(a\), presenceWord\(a\)\]/); // (the old hand-copied line: role raw · runtime · presence word)
  });
});
