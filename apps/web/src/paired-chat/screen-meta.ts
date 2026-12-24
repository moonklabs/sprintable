import { useTranslations } from 'next-intl';
import { allNavItems, type NavItemConfig } from '@/lib/nav-config';
import { navItemRoute } from '@/lib/nav-depth1';
import type { PairedScreen } from './screens';

// [SID:5228] What a screen of a paired window is CALLED, DRAWN WITH and where it LIVES comes from the one catalog the web shell's own sidebar reads (lib/nav-config.ts): a screen names its catalog item
// (`nav`), and the label (messages `nav.*`), the icon and the place (the item's row in lib/nav-placement.json) follow. So when the main computer's sidebar renames a row, changes its icon or moves it
// to another place, this window follows, with no second name written here.

/** the catalog item a screen stands for (undefined: no such item — the tests catch a wrong id) */
export function navItemOf(screen: Pick<PairedScreen, 'nav'>): NavItemConfig | undefined {
  return allNavItems().find((item) => item.id === screen.nav);
}

/** the screens that have a place in a menu: the ones that name an item of the catalog (a menu of one cell is no menu, so the bar counts THESE) */
export function menuScreens<T extends Pick<PairedScreen, 'nav'>>(screens: readonly T[]): T[] {
  return screens.filter((s) => navItemOf(s) !== undefined);
}

/** the row of the placement table (`/chats`, `/[ws]/[proj]/docs`, …) of a screen's item */
export function routeOf(screen: Pick<PairedScreen, 'nav'>): string | undefined {
  const item = navItemOf(screen);
  return item ? navItemRoute(item) : undefined;
}

/** a screen's name in the web sidebar's own words */
export function useScreenLabel(): (screen: Pick<PairedScreen, 'nav'>) => string {
  const t = useTranslations('nav');
  return (screen) => { const item = navItemOf(screen); return item ? t(item.labelKey as never) : screen.nav; };
}
