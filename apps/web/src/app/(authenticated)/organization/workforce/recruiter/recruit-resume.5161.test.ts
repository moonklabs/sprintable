// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { clearRecruitResume, loadRecruitResume, saveRecruitResume } from './recruit-resume';
import { narrowRoleGroups, type RoleGroup } from './recruiter-client';

const snap = {
  projectId: 'p1',
  step: 3 as const,
  selectedRoleSlug: 'ux-writer',
  equipSkip: false,
  runtime: 'codex',
  scopeMode: 'projects' as const,
  scopeProjectIds: ['p1', 'p2'],
  hired: { agentId: '11111111-2222-3333-4444-555555555555', name: '새 에이전트' },
};

beforeEach(() => { window.sessionStorage.clear(); });

describe('story 5161 AC4 — what a hire had chosen comes back after the app', () => {
  it('puts back the choices and the hired agent (so the start never hires twice)', () => {
    saveRecruitResume(snap, 1_000);
    const got = loadRecruitResume('p1', 2_000);
    expect(got).toMatchObject({ step: 3, selectedRoleSlug: 'ux-writer', runtime: 'codex', scopeMode: 'projects', scopeProjectIds: ['p1', 'p2'], hired: snap.hired });
  });

  it('never restores a snapshot made in another project', () => {
    saveRecruitResume(snap, 1_000);
    expect(loadRecruitResume('other-project', 2_000)).toBeNull();
  });

  it('drops a snapshot from another sitting (older than six hours) and a clock-skewed future one', () => {
    saveRecruitResume(snap, 1_000);
    expect(loadRecruitResume('p1', 1_000 + 6 * 60 * 60 * 1000 + 1)).toBeNull();
    saveRecruitResume(snap, 10_000_000);
    expect(loadRecruitResume('p1', 1_000)).toBeNull();
  });

  it('reads a broken or foreign value as nothing', () => {
    window.sessionStorage.setItem('sprintable.recruit.resume.5161', '{not json');
    expect(loadRecruitResume('p1')).toBeNull();
    window.sessionStorage.setItem('sprintable.recruit.resume.5161', JSON.stringify({ projectId: 'p1', step: 9, savedAt: Date.now() }));
    expect(loadRecruitResume('p1')).toBeNull();
  });

  it('is gone once the hire is finished', () => {
    saveRecruitResume(snap);
    clearRecruitResume();
    expect(loadRecruitResume('p1')).toBeNull();
  });

  it('never stores a key: the snapshot has no key field at all', () => {
    saveRecruitResume(snap);
    const raw = window.sessionStorage.getItem('sprintable.recruit.resume.5161') ?? '';
    expect(raw).not.toMatch(/api_key|apikey|secret|token/i);
  });
});

describe('story 5161 AC2 — the window shows one division of role cards at a time', () => {
  const groups: RoleGroup[] = [
    { label: '디자인', roles: [] },
    { label: '엔지니어링', roles: [] },
  ];
  it('narrows to the chosen division, shows all for none', () => {
    expect(narrowRoleGroups(groups, null)).toEqual(groups);
    expect(narrowRoleGroups(groups, '디자인').map((g) => g.label)).toEqual(['디자인']);
  });
  it('a stale chip (a division the search no longer has) shows all instead of an empty list', () => {
    expect(narrowRoleGroups(groups, '없는 분류')).toEqual(groups);
  });
});
