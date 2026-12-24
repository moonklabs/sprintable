'use client';

import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { PHONE_BAR_CELL, PHONE_BAR_FRAME, PHONE_BAR_ICON, phoneBarCellTone } from '@/components/nav/phone-bar';
import { cn } from '@/lib/utils';
import type { PairedScreen } from './screens';
import { navItemOf } from './screen-meta';

// [SID:5229] The menu of a paired window: one cell per screen of PAIRED_SCREENS.
//  · On a phone (under the web's 1024 line): a bar under the page — the frame, the cell, the lit-cell look and the icon are the web's own phone bar parts (components/nav/phone-bar.tsx: the same file MobileTabBar draws from), so it
//    cannot drift from it. It stays under an open chat room too (before, the tabs went away inside a room, and the person had no way to the other screens but the way back), and it folds while the soft keyboard is up (`kbd`).
//    What is this window's own: the cell is a Tabs primitive's `Tab` (a screen of this window, not a link to a place), and the gesture bar of the phone is ADDED under the cells (a prop of the frame, not taken out of them).
//  · A wide window has no bar: it has the icon bar and the list column of the web shell (wide-menu.tsx, story 5228).
// Two or more screens: with one there is nothing to choose, and a menu of one cell would only be furniture. The cells are the Tabs primitive's own: roving focus, arrow keys, aria-selected and the tab ↔ panel link are its.

export function PairedScreenBar({ screens, active, label, labelOf }: { screens: readonly PairedScreen[]; /** the chosen screen */ active: string; label: string; labelOf: (screen: PairedScreen) => string }) {
  if (screens.length < 2) return null;
  return (
    <TabsPrimitive.List
      aria-label={label}
      data-testid="paired-screen-bar"
      // the web's frame + the gesture bar of the phone added UNDER the 4rem cells (cells keep their 64 px; the dock's inset counts it too — app.tsx BAR_DOCK)
      className={cn(PHONE_BAR_FRAME, 'h-[calc(var(--mobile-tab-bar-h)+env(safe-area-inset-bottom,0px))] pb-[env(safe-area-inset-bottom,0px)] kbd:hidden')}
    >
      {screens.map((screen) => {
        const Icon = navItemOf(screen)?.icon;
        if (!Icon) return null; // (a screen that names no item of the catalog has no cell)
        return (
          <TabsPrimitive.Tab key={screen.id} value={screen.id} className={cn(PHONE_BAR_CELL, phoneBarCellTone(screen.id === active))}>
            <Icon className={PHONE_BAR_ICON} />
            {labelOf(screen)}
          </TabsPrimitive.Tab>
        );
      })}
    </TabsPrimitive.List>
  );
}
