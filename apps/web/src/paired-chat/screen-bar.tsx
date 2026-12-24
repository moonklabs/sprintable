'use client';

import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { cn } from '@/lib/utils';
import type { PairedScreen } from './screens';

// [SID:5229] The menu of a paired window: one cell per screen of PAIRED_SCREENS, under the page on a phone (the web's own bottom bar: the same height token, a line above, the lit cell = colour + weight, icon 24) and the same
// cells in a row above the page on a wide window. It stays under an open chat room too (before, the tabs went away inside a room, and the person had no way to the other screens but the way back). It folds while the soft
// keyboard is up (`kbd`) so the message box has the room. Two or more screens: with one there is nothing to choose, and a menu of one cell would only be furniture.
// The cells are the Tabs primitive's own `Tab`s inside its `List` (it sits in the `Tabs` root of app.tsx): the roving focus, arrow keys, aria-selected and the tab ↔ panel association are the primitive's.

export function PairedScreenBar({ screens, label, labelOf }: { screens: readonly PairedScreen[]; label: string; labelOf: (key: string) => string }) {
  if (screens.length < 2) return null;
  return (
    <TabsPrimitive.List
      aria-label={label}
      data-testid="paired-screen-bar"
      // the height is the web's one token (globals.css `.dashboard-shell-root`: 4rem; 0 while the keyboard is up) — the bottom edge of a phone is kept clear inside the bar, not added to it
      className="flex h-[var(--mobile-tab-bar-h)] shrink-0 border-t border-ds-line bg-ds-surface pb-[env(safe-area-inset-bottom)] max-lg:kbd:hidden lg:order-first lg:h-ds-control lg:justify-start lg:gap-ds-4 lg:border-b lg:border-t-0 lg:px-ds-4 lg:pb-0"
    >
      {screens.map(({ id, labelKey, Icon }) => (
        <TabsPrimitive.Tab
          key={id}
          value={id}
          className={cn(
            'relative flex flex-1 flex-col items-center justify-center gap-ds-1 text-ds-body text-ds-ink-3 outline-none lg:flex-none lg:flex-row lg:gap-ds-2',
            'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ds-action',
            'data-active:font-semibold data-active:text-ds-action-text',
          )}
        >
          <Icon className="size-ds-icon-lg lg:size-ds-icon-md" />
          {labelOf(labelKey)}
        </TabsPrimitive.Tab>
      ))}
    </TabsPrimitive.List>
  );
}
