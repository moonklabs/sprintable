'use client';

import { useEffect, useState } from 'react';
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { TabsList, TabsTrigger } from '@/components/ds/tabs';
import { PHONE_BAR_CELL, PHONE_BAR_FRAME, PHONE_BAR_ICON, phoneBarCellTone } from '@/components/nav/phone-bar';
import { MOBILE_BREAKPOINT } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';
import type { PairedScreen } from './screens';

// [SID:5229] The menu of a paired window: one cell per screen of PAIRED_SCREENS.
//  · On a phone (under the web's 1024 line): a bar under the page — the frame, the cell, the lit-cell look and the icon are the web's own phone bar parts (components/nav/phone-bar.tsx: the same file MobileTabBar draws from), so it
//    cannot drift from it. It stays under an open chat room too (before, the tabs went away inside a room, and the person had no way to the other screens but the way back), and it folds while the soft keyboard is up (`kbd`).
//    What is this window's own: the cell is a Tabs primitive's `Tab` (a screen of this window, not a link to a place), and the gesture bar of the phone is ADDED under the cells (a prop of the frame, not taken out of them).
//  · On a wide window: the ds tab row above the page, as before (TabsList · TabsTrigger).
// Two or more screens: with one there is nothing to choose, and a menu of one cell would only be furniture. The cells are the Tabs primitive's own: roving focus, arrow keys, aria-selected and the tab ↔ panel link are its.

/** under the web's desktop line = the phone's layout (the same 1024 as `useIsMobile` / the `lg:` variant); the first render already knows the width, so a phone never draws the wide row for a frame */
export function usePhoneWidth(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.innerWidth < MOBILE_BREAKPOINT);
  useEffect(() => {
    const read = () => setPhone(window.innerWidth < MOBILE_BREAKPOINT);
    const mql = typeof window.matchMedia === 'function' ? window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`) : null;
    mql?.addEventListener('change', read);
    window.addEventListener('resize', read);
    read();
    return () => { mql?.removeEventListener('change', read); window.removeEventListener('resize', read); };
  }, []);
  return phone;
}

export function PairedScreenBar({ screens, active, label, labelOf, phone }: { screens: readonly PairedScreen[]; /** the chosen screen */ active: string; label: string; labelOf: (key: string) => string; phone: boolean }) {
  if (screens.length < 2) return null;
  if (!phone) {
    return (
      <TabsList aria-label={label} data-testid="paired-screen-bar">
        {screens.map(({ id, labelKey }) => <TabsTrigger key={id} value={id}>{labelOf(labelKey)}</TabsTrigger>)}
      </TabsList>
    );
  }
  return (
    <TabsPrimitive.List
      aria-label={label}
      data-testid="paired-screen-bar"
      // the web's frame + the gesture bar of the phone added UNDER the 4rem cells (cells keep their 64 px; the dock's inset counts it too — app.tsx BAR_DOCK)
      className={cn(PHONE_BAR_FRAME, 'h-[calc(var(--mobile-tab-bar-h)+env(safe-area-inset-bottom,0px))] pb-[env(safe-area-inset-bottom,0px)] kbd:hidden')}
    >
      {screens.map(({ id, labelKey, Icon }) => (
        <TabsPrimitive.Tab key={id} value={id} className={cn(PHONE_BAR_CELL, phoneBarCellTone(id === active))}>
          <Icon className={PHONE_BAR_ICON} />
          {labelOf(labelKey)}
        </TabsPrimitive.Tab>
      ))}
    </TabsPrimitive.List>
  );
}
