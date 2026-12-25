'use client';

import { NavRail } from '@/components/nav/nav-rail';
import { useChatUnreadTotal } from '@/hooks/use-chat-unread-total';
import { NavRow } from '@/components/nav/sidebar-nav-parts';
import { LIST_COLUMN_CONTENT, LIST_COLUMN_FRAME, LIST_COLUMN_GROUP, LIST_COLUMN_MENU } from '@/components/nav/list-column';
import { cn } from '@/lib/utils';
import { Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarMenu } from '@/components/ui/sidebar';
import { DEPTH1_ITEMS, DEPTH1_IDS, type Depth1Id } from '@/lib/nav-depth1';
import { ROUTE_PLACEMENT } from '@/lib/nav-placement';
import type { PairedScreen } from './screens';
import { navItemOf, routeOf } from './screen-meta';

// [SID:5228] The menu of a paired window that is wide (the second computer's window): the web shell's OWN parts — the icon bar (NavRail) and the list column's rows (NavRow in the ui Sidebar) —
// not a copy. WHERE a screen lives is read from the table the shell reads (lib/nav-placement.json, through the screen's catalog item: screen-meta.ts): a row stands in its place's list, and a place gets an icon only when
// some screen of this window stands in it (the places the main computer does not give to this window have no icon). A new row in screens.tsx is therefore one line there — its name, icon and place follow
// from the web sidebar's catalog and the table (screen-meta.ts).

/** the place a screen's row lives in (undefined: the table does not give the screen a row in a list) */
export function placeOf(screen: Pick<PairedScreen, 'nav'>): Depth1Id | undefined {
  const route = routeOf(screen);
  const row = route ? ROUTE_PLACEMENT[route] : undefined;
  return row && row.slot !== 'outside' && row.doors.includes('depth1') ? row.slot : undefined;
}

/** the links of this menu (the icon bar's and the list column's): the window answers their press itself — they are not «addresses outside the chat pages» (app.tsx ElsewhereToast) */
export const PAIRED_MENU_LINK = 'a[data-rail-item], [data-testid="paired-list-column"] a';

/** the places that have at least one row here, in the shell's order */
export function placesOf(screens: readonly Pick<PairedScreen, 'nav'>[]): Depth1Id[] {
  return DEPTH1_IDS.filter((id) => screens.some((s) => placeOf(s) === id));
}

export function PairedWideMenu({ screens, active, onPick, labelOf, onSearch, meId }: { /** who the window is (the unread number leaves out my own messages) */ meId: string; /** opens the window's search (the icon bar's search icon, as on the web) — none: no icon */ onSearch?: () => void; screens: readonly PairedScreen[]; /** the chosen screen's id */ active: string; onPick: (id: string) => void; labelOf: (screen: PairedScreen) => string }) {
  const current = screens.find((s) => s.id === active);
  const chatUnreadTotal = useChatUnreadTotal(meId); // story 5228: the chats' unread total on the chat place's icon, as on the web's icon bar
  const places = placesOf(screens);
  // (a screen that has no row in a list — or names no item of the catalog — is never drawn as a row, and does not light a place: the window then lights the first place it has)
  const place = (current ? placeOf(current) : undefined) ?? places[0];
  const rows = place ? screens.filter((s) => placeOf(s) === place) : []; // (a place is only given to a screen whose catalog item exists: the icon below is there)
  const href = DEPTH1_ITEMS.find((d) => d.id === place)?.path ?? '';
  return (
    <>
      <NavRail
        places={places}
        active={place}
        chatUnreadTotal={chatUnreadTotal}
        withSearch={onSearch !== undefined}
        onOpenPalette={onSearch}
        onPlace={(id) => { const first = screens.find((s) => placeOf(s) === id); if (first) onPick(first.id); }}
      />
      {/* the list column: same frame as the shell's (app-sidebar.tsx) — the icon bar holds the left edge, the column stands to the right of it */}
      <Sidebar variant="inset" collapsible="offcanvas" className={LIST_COLUMN_FRAME}>
        <SidebarContent className={cn(LIST_COLUMN_CONTENT, 'pt-3')}>
          <SidebarGroup className={LIST_COLUMN_GROUP}>
            <SidebarGroupContent>
              <SidebarMenu className={LIST_COLUMN_MENU} data-testid="paired-list-column" data-depth1-slot={place}>
                {rows.map((s) => (
                  <NavRow
                    key={s.id}
                    navId={s.id}
                    href={href}
                    label={labelOf(s)}
                    Icon={navItemOf(s)!.icon}
                    isActive={s.id === active}
                    onPress={(e) => { e.preventDefault(); onPick(s.id); }}
                  />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
    </>
  );
}
