// story 5119 — the Contrast guard's hover axis. It hovered ONE thing (the sidebar «도움말» link, taken out of the product by SID:2870 on 2026-08-21), found nothing, `test.skip()`ped, and said nothing for 3.5 months.
// What is pinned here: (1) the target table is the product's — every cited face really is on the cited line, every marker the locators use really is in the markup; (2) a target that is not drawn is a NAMED
// FAILURE and the spec never skips; (3) what counts as caused by the hover; (4) every page of the guard has targets.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hoverOnlyColorPairs, hoverTargetsFor, missingHoverTargetMessage, ONBOARDING_HOVER_TARGETS, ONBOARDING_PATH, SHELL_HOVER_TARGETS } from '../../e2e/support/hover-targets';

const REPO = join(__dirname, '..', '..', '..', '..');
const WEB = join(__dirname, '..', '..');
const spec = readFileSync(join(WEB, 'e2e', 'contrast-guard.spec.ts'), 'utf8');
const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8');
const ALL = [...SHELL_HOVER_TARGETS, ...ONBOARDING_HOVER_TARGETS];

describe('the target table says what the product does', () => {
  it('every target cites a file:line whose line carries the face (every class token of it)', () => {
    for (const target of ALL) {
      const m = /^(.+):(\d+)$/.exec(target.source);
      expect(m, `${target.id}: source «${target.source}» is not file:line`).not.toBeNull();
      const lines = read(m![1]!).split('\n');
      const line = lines[Number(m![2]) - 1] ?? '';
      for (const token of target.face.split(' ')) expect(line, `${target.id}: «${token}» is not on ${target.source}`).toContain(token);
    }
  });
  it('ids are unique and the table has the faces the PO named: surface-high (a rail icon AND a text-bearing field) · text-ink · the legacy accent face · the onboarding primary', () => {
    expect(new Set(ALL.map((t) => t.id)).size).toBe(ALL.length);
    expect(SHELL_HOVER_TARGETS.map((t) => t.id)).toEqual(['rail-link', 'top-bar-search-field', 'top-bar-crumb', 'notification-bell']);
    expect(ONBOARDING_HOVER_TARGETS.map((t) => t.id)).toEqual(['onboarding-create']);
  });
  it('the markers the locators use are in the markup today (a renamed marker turns THIS red first, with the file named)', () => {
    expect(read('apps/web/src/components/nav/nav-rail.tsx')).toContain('data-rail-item={`depth1-${item.id}`}');
    expect(read('apps/web/src/lib/nav-placement.ts')).toContain("{ id: 'agents',");
    expect(read('apps/web/src/components/nav/top-bar-search.tsx')).toContain('data-testid="top-bar-search-field"');
    expect(read('apps/web/src/components/nav/top-bar-switcher.tsx')).toContain('data-testid={`top-bar-switcher-${kind}`}');
    expect(read('apps/web/src/components/nav/top-bar.tsx')).toContain('data-testid="top-bar-buttons"');
    expect(read('apps/web/src/app/onboarding/project-step.tsx')).toContain('data-testid="onboarding-project-create"');
    expect(read('apps/web/src/app/onboarding/project-step.tsx')).toContain('data-testid="onboarding-project-name"');
  });
  it('the table\'s locators use exactly those markers (so a marker changed on one side only turns a test red)', () => {
    const table = readFileSync(join(WEB, 'e2e', 'support', 'hover-targets.ts'), 'utf8');
    for (const marker of ["[data-rail-item=\"depth1-agents\"]", "getByTestId('top-bar-search-field')", "getByTestId('top-bar-switcher-org')", "getByTestId('top-bar-buttons').getByRole('button', { name: /notification|알림/i })", "getByTestId('onboarding-project-create')", "getByTestId('onboarding-project-name').fill("]) {
      expect(table, marker).toContain(marker);
    }
  });
  it('the old target is gone for good: no «도움말» link in the table and no `nav.help` message', () => {
    expect(ALL.some((t) => /help|도움말/i.test(`${t.id} ${t.label}`))).toBe(false);
    for (const lang of ['ko', 'en']) expect(JSON.parse(readFileSync(join(WEB, 'messages', `${lang}.json`), 'utf8')).nav.help).toBeUndefined();
    expect(readFileSync(join(WEB, 'scripts', 'i18n-dead-key-baseline.json'), 'utf8')).not.toContain('"nav.help"');
  });
});

describe('every page of the guard has targets', () => {
  const pages = [...spec.matchAll(/^\s*\{ path: '(\/[^']*)', label:/gm)].map((m) => m[1]!);
  it('the spec lists its pages (a guard against this test reading nothing)', () => {
    expect(pages.length).toBeGreaterThanOrEqual(7);
    expect(pages).toContain(ONBOARDING_PATH);
  });
  it('each of them resolves to at least one target; /onboarding to the onboarding one, the others to the shell ones', () => {
    for (const page of pages) expect(hoverTargetsFor(page).length, page).toBeGreaterThan(0);
    expect(hoverTargetsFor(ONBOARDING_PATH)).toBe(ONBOARDING_HOVER_TARGETS);
    expect(hoverTargetsFor('/settings')).toBe(SHELL_HOVER_TARGETS);
  });
});

describe('a missing target is a named failure, never a skip', () => {
  it('the message names page · theme · every missing target and says it is not skipped; no message when nothing is missing', () => {
    const msg = missingHoverTargetMessage('/inbox', 'dark', ['rail-link', 'top-bar-crumb']);
    expect(msg).toContain('[hover 대상 없음]');
    expect(msg).toContain('/inbox[dark]');
    expect(msg).toContain('rail-link · top-bar-crumb');
    expect(msg).toContain('건너뛰지 않고 실패');
    expect(missingHoverTargetMessage('/inbox', 'dark', [])).toBe('');
  });
  it('the spec makes that message a failure and has NO skip left (no test.skip · no skip-reason annotation) — the skip is what hid the deleted link', () => {
    expect(spec).not.toMatch(/test\.skip\(/);
    expect(spec).not.toContain('skip-reason');
    expect(spec).toContain('expect(missing, missingHoverTargetMessage(pagePath, theme, missing)).toEqual([]);');
    expect(spec).toContain('if ((await target.locate(page).count()) === 0) missing.push(target.id);');
  });
  it('the spec hovers each target for real, one test per page × theme (the old one-target-per-test name is gone)', () => {
    expect(spec).toContain('await target.locate(page).first().hover();');
    expect(spec).toContain('test(`대비(hover) 등록 대상 전부 [${pagePath}::${theme}]`');
    expect(spec).not.toContain('sidebarHelpTarget');
    expect(spec).not.toMatch(/const HOVER_TARGETS/);
  });
});

describe('only what the hover brought counts', () => {
  it('pairs that were already there before the hover are not the hover\'s; the new ones are, each once, in order', () => {
    expect(hoverOnlyColorPairs(['#aaa/#bbb'], ['#aaa/#bbb'])).toEqual([]);
    expect(hoverOnlyColorPairs(['#aaa/#bbb'], ['#aaa/#bbb', '#ccc/#ddd', '#ccc/#ddd', '#eee/#fff'])).toEqual(['#ccc/#ddd', '#eee/#fff']);
    expect(hoverOnlyColorPairs([], ['#ccc/#ddd'])).toEqual(['#ccc/#ddd']);
  });
  it('the spec scans the page BEFORE the first hover (mouse not moved) and subtracts it, for the baseline-able ones and for the invisible ones alike', () => {
    expect(spec).toContain('const rest = await scanContrast(page, `${pagePath}[${theme}] before hover`);');
    expect(spec).toContain('!restPairs.some((pair) => k.endsWith(`::hover::${pair}`))');
    expect(spec).toContain('!restInvisiblePairs.some((pair) => k.endsWith(`::hover::${pair}`))');
    expect(spec.indexOf('before hover')).toBeLessThan(spec.indexOf('await target.locate(page).first().hover();'));
  });
});
