/**
 * story 5119 — the Contrast guard's hover axis: WHICH things it hovers, and what counts as «caused by the hover».
 *
 * The axis used to hover ONE thing — the sidebar's «도움말» link — and when that link was taken out of the product (SID:2870, 2026-08-21) the 14 hover tests found nothing, hit `test.skip()` and said
 * nothing for 3.5 months. Two rules now (PO 12-03):
 *   1. A target that is not drawn is a NAMED FAILURE (`missingHoverTargetMessage`) — never a skip. A hover target must be something the CI owner's empty organization ALWAYS draws (a shell control),
 *      never a card or a row that needs data (that is the same road to a silent skip).
 *   2. Targets are chosen by HOVER FACE (the classes a hover puts on), one per distinct face on the controls every page draws — not by how many controls there are. A control whose face is the same as a
 *      listed one is not added (it would catch nothing more).
 *
 * `hoverOnlyColorPairs`: the hover scan is axe on the whole page, so it also reports what was already wrong BEFORE the hover (the rest scan owns that — its own tests and baseline). Only the pairs that
 * the hover brought are the hover's.
 */
import type { Locator, Page } from '@playwright/test';

export interface HoverTargetDef {
  /** short stable name — it is in the failure message */
  id: string;
  /** what it is, for a person reading a red run */
  label: string;
  /** the hover face this target stands for (the classes a hover puts on) */
  face: string;
  /** where that face is written: file:line (a pin test reads it against the source) */
  source: string;
  locate: (page: Page) => Locator;
  /** what the target needs before it can be hovered the way a person hovers it (e.g. a disabled button the person has just filled in for) */
  prepare?: (page: Page) => Promise<void>;
}

export const ONBOARDING_PATH = '/onboarding';

/** the controls every page of the app shell draws, whatever the organization holds (rail · top bar) — one per hover face */
export const SHELL_HOVER_TARGETS: readonly HoverTargetDef[] = [
  {
    id: 'rail-link',
    label: 'rail link «Agents» (icon only — never the active one on a guarded page)',
    face: 'hover:bg-ds-surface-soft',
    source: 'apps/web/src/components/nav/nav-rail.tsx:41',
    locate: (p) => p.locator('[data-rail-item="depth1-agents"]'),
  },
  {
    id: 'top-bar-search-field',
    label: 'top bar search field (a TEXT on the same surface-soft — the only target that puts words on that face)',
    face: 'hover:bg-ds-surface-soft',
    source: 'apps/web/src/components/nav/top-bar-search.tsx:32',
    locate: (p) => p.getByTestId('top-bar-search-field'),
  },
  {
    id: 'top-bar-crumb',
    label: 'top bar organization crumb (text colour ink-3 → ink)',
    face: 'hover:text-ds-ink',
    source: 'apps/web/src/components/nav/top-bar-switcher.tsx:46',
    locate: (p) => p.getByTestId('top-bar-switcher-org'),
  },
  {
    id: 'notification-bell',
    label: 'top bar notification bell (the hover face bg-muted · text-foreground — story 5158 moved hover off bg-accent, which is now the selected value)',
    face: 'hover:bg-muted hover:text-foreground',
    source: 'apps/web/src/components/nav/notification-bell.tsx:725',
    locate: (p) => p.getByTestId('top-bar-buttons').getByRole('button', { name: /notification|알림/i }),
  },
];

/** `/onboarding` is outside the shell (its own root layout): its one control is the create button — a ds primary button, disabled until a name is typed */
export const ONBOARDING_HOVER_TARGETS: readonly HoverTargetDef[] = [
  {
    id: 'onboarding-create',
    label: 'onboarding «Create Project» button (ds primary — hovered after a name is typed, as a person would)',
    face: 'hover:brightness-95',
    source: 'apps/web/src/components/ds/button.tsx:28',
    locate: (p) => p.getByTestId('onboarding-project-create'),
    prepare: async (p) => {
      await p.getByTestId('onboarding-project-name').fill('hover-probe');
    },
  },
];

/** the targets a page is hovered with; a page the table does not know is an ERROR (a new page must name its targets — not silently get none) */
export function hoverTargetsFor(pagePath: string): readonly HoverTargetDef[] {
  const list = pagePath === ONBOARDING_PATH ? ONBOARDING_HOVER_TARGETS : SHELL_HOVER_TARGETS;
  if (list.length === 0) throw new Error(`[hover] no hover target registered for ${pagePath}`);
  return list;
}

/** the colour pairs of `after` that were not already in `rest` — what the hover brought (order kept, each pair once) */
export function hoverOnlyColorPairs(restPairs: readonly string[], afterPairs: readonly string[]): string[] {
  const rest = new Set(restPairs);
  return [...new Set(afterPairs)].filter((pair) => !rest.has(pair));
}

/** the failure a missing target makes: WHICH page · theme · target, and what it most likely means */
export function missingHoverTargetMessage(pagePath: string, theme: string, missingIds: readonly string[]): string {
  if (missingIds.length === 0) return '';
  return `[hover 대상 없음] ${pagePath}[${theme}] — ${missingIds.join(' · ')}: 등록된 hover 대상이 이 화면에 그려지지 않았다(제품에서 지워졌거나 이름·표지가 바뀜). 건너뛰지 않고 실패시킨다 — e2e/support/hover-targets.ts의 표를 지금 제품에 맞게 고칠 것.`;
}
