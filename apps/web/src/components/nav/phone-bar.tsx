// [SID:5229] The phone's bottom bar, drawn ONCE. The web's own bar (mobile-tab-bar.tsx) and the paired window's bar (paired-chat/screen-bar.tsx) both take the frame, the cell, the lit-cell look and the icon size from here — a change
// to how the bar looks is one change in this file, and the two bars cannot drift. Only the cell's ELEMENT differs: a link on the web (a place), a Tabs primitive's `Tab` in the paired window (a screen inside the window).

/** the bar's frame: the web's one height token (globals.css `.dashboard-shell-root`: 4rem), a line above, the card surface. The caller adds where it shows (`lg:hidden` · `kbd:hidden` …). */
export const PHONE_BAR_FRAME = 'flex h-[var(--mobile-tab-bar-h)] shrink-0 border-t border-border bg-card';

/** one cell: icon over label, 48 high at least, sharing the width */
export const PHONE_BAR_CELL = 'relative flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 text-ds-body';

/** the icon of a cell: the step «lg» (24); the line weight is the house default (story 5048 4-3) */
export const PHONE_BAR_ICON = 'size-ds-icon-lg';

/** the lit cell = colour AND weight (never colour alone); the others are the muted colour. One function for both bars: a link tells «lit» by the page, a Tabs `Tab` by the window's chosen screen. */
export function phoneBarCellTone(active: boolean): string {
  return active ? 'font-semibold text-primary' : 'text-muted-foreground';
}
