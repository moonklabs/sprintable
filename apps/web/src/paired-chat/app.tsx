'use client';

import { cn } from '@/lib/utils';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { ThemeProvider } from 'next-themes';
import { usePathname } from 'next/navigation';
import { DashboardCtx } from '@/app/dashboard/dashboard-shell';
import { MovedOrgBanner } from '@/components/dashboard/moved-org-banner';
import { ErrorState } from '@/components/ds/error-state';
import { Tabs, TabsContent } from '@/components/ds/tabs';
import { BottomDock } from '@/components/nav/bottom-dock';
import { KeyboardOpenWatcher } from '@/components/nav/keyboard-open-watcher';
import { TopBarProvider } from '@/components/nav/top-bar-context';
import { RealtimeProvider } from '@/components/realtime-provider';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { ToastProvider, useToast } from '@/components/ui/toast';
import { ViewerTimeZoneProvider } from '@/components/viewer-time-zone';
import { RefreshProvider } from '@/contexts/refresh-context';
import { ChatOnlyProjectProvider, ChatOnlyScreenProvider, FileSaverProvider, onElsewhere, sayElsewhere } from '@/lib/chat-only-screen';
import { SAVER_MARK, type Saver } from './attachment-pieces-contract';
import { probeFileSaver } from './fetch-saver';
import { fetchMe } from '@/lib/me-client';
import { useIsBelowLg } from '@/hooks/use-mobile';
import { PairedScreenBar } from './screen-bar';
import { PairedSearch } from './search-dialog';
import { PairedSearchContext } from './search-context';
import { PairedWideMenu, PAIRED_MENU_LINK } from './wide-menu';
import { menuScreens, useScreenLabel } from './screen-meta';
import { PAIRED_SCREENS, type PairedScreen } from './screens';
import { linkClaimed } from './link-claims';
import { isChatPath } from './shims/navigation';

/** who the paired person is — the main computer's `GET /api/me` for a paired session (`project_id` null = paired with the whole organization) */
export interface PairedMe { id: string; org_id: string; project_id: string | null; project_name: string | null; name: string | null; role: string; type?: 'human' | 'agent'; /** story 5225: this organization lives on another server now and is read-only here (its address; '' = not known) — absent/null = not moved */ moved_to?: string | null }

// the shell the web draws round these pages has a tab bar on a phone and a gap round the page on a desktop; here there is neither, so the page's height counts only the top bar (and a phone's own bottom edge).
// The dock's lines stand above the message box, so a line never covers it
const FRAME = { '--mobile-tab-bar-h': 'env(safe-area-inset-bottom, 0px)', '--shell-inset': '0px', '--bottom-dock-inset': '7rem' } as CSSProperties;
// [SID:5229] With the screen bar under the page (two or more screens) the page's height counts the web's own bar token (4rem, 0 while the keyboard is up: globals.css), and the dock's lines stand above the message box AND the bar
const FRAME_BAR = { '--shell-inset': '0px' } as CSSProperties;
const BAR_DOCK = 'max-lg:[--bottom-dock-inset:calc(7rem+var(--mobile-tab-bar-h)+env(safe-area-inset-bottom,0px))] lg:[--bottom-dock-inset:7rem]';

/** a press that leads out of the chat pages is always answered */
function ElsewhereToast() {
  const t = useTranslations('chats');
  const { addToast } = useToast();
  useEffect(() => onElsewhere((what) => {
    addToast({ type: 'info', title: what === 'file' ? t('chatOnlySendFileElsewhere') : t('chatOnlyScreenElsewhere') });
  }), [addToast, t]);
  // a plain anchor to another screen of the app would load a page that is not here
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!a || e.defaultPrevented || a.matches(PAIRED_MENU_LINK)) return; // (the window's own menu answers its press itself: wide-menu.tsx)
      const u = new URL((a as HTMLAnchorElement).href, window.location.href);
      if (u.origin !== window.location.origin || isChatPath(u.pathname)) return;
      e.preventDefault();
      e.stopPropagation();
      if (linkClaimed(u)) return; // (a screen that opens this address itself: the documents screen, for a link to a document)
      sayElsewhere('screen');
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
  return null; // (the line itself is drawn by the dock, as on the web)
}

export function Screens({ me, screens = PAIRED_SCREENS }: { me: PairedMe; /** the screens of this window (one list: screens.tsx) — a test may give its own */ screens?: readonly PairedScreen[] }) {
  const t = useTranslations('chats');
  const pathname = usePathname();
  const [screen, setScreen] = useState<string>(screens[0]?.id ?? ''); // story 5228: the documents are a second screen of this window (read only), not an address
  const labelOf = useScreenLabel();
  const phone = useIsBelowLg(); // (the web shell's own ruler: under the 1024 line, known at the first render)
  const bar = menuScreens(screens).length >= 2 && phone; // the bottom bar (the wide window keeps its row above the page and the old frame)
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const kinds = { doc: screens.some((s) => s.id === 'docs'), story: screens.some((s) => s.id === 'stories') }; // (the search finds what this window has a screen to open)
  const searchable = kinds.doc || kinds.story;
  const openSearch = useCallback(() => setSearchOpen(true), []);
  // ⌘K / Ctrl+K, as on the web — but not out of a field the person is typing in (the documents' editor takes Ctrl+K for a link), and not again while the box is open
  useEffect(() => {
    if (!searchable || searchOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
      if ((e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      e.preventDefault(); setSearchOpen(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [searchable, searchOpen]);
  const room = /^\/chats\/[^/]+/.test(pathname);
  const panels = screens.map((s) => (
    // (a wide window has no tab for a panel — its menu is links: the panel is then no «tabpanel» of nothing)
    <TabsContent key={s.id} value={s.id} keepMounted={s.keepMounted} className="flex min-h-0 min-w-0 flex-1 flex-col" {...(phone ? {} : { role: 'presentation', tabIndex: -1 })}>
      {s.render({ me, room })}
    </TabsContent>
  ));
  return (
    <DashboardCtx.Provider
      value={{
        currentTeamMemberId: me.id, orgId: me.org_id, projectId: me.project_id ?? undefined, projectName: me.project_name ?? undefined, userName: me.name ?? undefined, role: me.role, currentMemberType: me.type ?? 'human',
        projectMemberships: me.project_id ? [{ projectId: me.project_id, projectName: me.project_name ?? '', orgId: me.org_id }] : [],
        orgMemberships: me.moved_to == null ? [] : [{ orgId: me.org_id, orgName: '', orgSlug: '', movedTo: me.moved_to }], orgSyncPending: false, bottomDockBannerSlot: slot, setBottomDockBannerSlot: setSlot, inShell: true,
      }}
    >
      <RefreshProvider>
        <PairedSearchContext.Provider value={searchable ? openSearch : null}>
        <RealtimeProvider currentTeamMemberId={me.id}>
          <TopBarProvider pathname={pathname}>
            {/* the list has its own heading: on a phone the bar above it would be an empty strip */}
            <SidebarProvider className={cn('dashboard-shell-root h-svh', bar && BAR_DOCK)} style={bar ? FRAME_BAR : FRAME} open={!phone} data-topbar-hidden-phone={room ? undefined : ''} data-topbar-hidden={room ? undefined : ''}>
              <Tabs value={screen} onValueChange={(v) => { if (screens.some((s) => s.id === v)) setScreen(v); }} className={phone ? 'min-w-0 flex-1' : 'contents'}>
                {/* story 5228: a wide window has the web shell's own icon bar and list column (the screens it can open, by the place the shell's table gives them) */}
                {!phone ? <PairedWideMenu screens={screens} active={screen} onPick={setScreen} labelOf={labelOf} onSearch={searchable ? openSearch : undefined} meId={me.id} /> : null}
                {/* the SAME element in both widths: a window that crosses the 1024 line keeps its panels mounted (an open room, its scroll, its draft) */}
                <SidebarInset className={phone ? 'min-h-0 min-w-0' : 'relative min-w-0 overflow-hidden'}>
                  {/* story 5225: a moved organization is read-only here — said on every screen of this window, as on the web (the state is the one that refuses the writes) */}
                  <div className="px-3 pt-3 empty:hidden"><MovedOrgBanner /></div>
                  {panels}
                </SidebarInset>
                {/* story 5229: the menu stays under an open room too (before, the tab row went away inside a room on a phone, and the person had no way to the other screens) */}
                {phone ? <PairedScreenBar screens={screens} active={screen} label={t('chatOnlyTabsLabel')} labelOf={labelOf} meId={me.id} /> : null}
              </Tabs>
              {searchable ? <PairedSearch open={searchOpen} onOpenChange={setSearchOpen} projectId={me.project_id} projectName={me.project_name} kinds={kinds} onPick={(k) => setScreen(k === 'doc' ? 'docs' : 'stories')} /> : null}
              <KeyboardOpenWatcher />
              <BottomDock />
            </SidebarProvider>
          </TopBarProvider>
        </RealtimeProvider>
        </PairedSearchContext.Provider>
      </RefreshProvider>
    </DashboardCtx.Provider>
  );
}

/** first who the person is, then the screens. A failed read says so and offers to ask again — never an empty window. */
function Opened({ onMe }: { onMe: (me: PairedMe) => void }) {
  const t = useTranslations('chats');
  const [read, setRead] = useState<{ state: 'loading' | 'failed' } | { state: 'ready'; me: PairedMe }>({ state: 'loading' });
  const ask = useCallback(async () => {
    try {
      const res = await fetchMe();
      if (!res.ok) throw new Error(`me ${res.status}`);
      const me = ((await res.json()) as { data?: PairedMe }).data;
      if (!me?.id || !me.org_id) throw new Error('me shape');
      onMe(me);
      setRead({ state: 'ready', me });
    } catch { setRead({ state: 'failed' }); }
  }, [onMe]);
  useEffect(() => { void ask(); }, [ask]);
  if (read.state === 'ready') return <ChatOnlyProjectProvider projectId={read.me.project_id}><Screens me={read.me} /></ChatOnlyProjectProvider>;
  if (read.state === 'loading') return null;
  return (
    <div className="flex h-svh items-center justify-center p-4">
      <ErrorState title={t('chatOnlyOpenFailed')} onRetry={() => { setRead({ state: 'loading' }); void ask(); }} data-testid="paired-chat-open-failed" />
    </div>
  );
}

/** story 5232 C — the saver the app's preload put on the page (none on an app that cannot save a file: the page keeps its line «on the main computer») */
function appSaver(): Saver | null {
  const s = typeof window === 'undefined' ? undefined : (window as unknown as Record<string, unknown>)[SAVER_MARK];
  return s !== null && typeof s === 'object' && ['begin', 'piece', 'finish', 'abort', 'open', 'reveal'].every((k) => typeof (s as Record<string, unknown>)[k] === 'function') ? (s as Saver) : null;
}

export function PairedChatApp({ messages, locale, onMe }: { messages: Record<string, unknown>; locale: string; onMe: (me: PairedMe) => void }) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // the saver is the app's own (`window.__sprintableFiles`) when it gave one, else the one the window's own scheme answers (a desktop second computer: paired-chat/fetch-saver.ts); none = the line «on the main computer»
  const [saver, setSaver] = useState<Saver | null>(appSaver);
  useEffect(() => {
    if (saver !== null) return;
    let alive = true;
    void probeFileSaver().then((s) => { if (alive && s !== null) setSaver(s); });
    return () => { alive = false; };
  }, [saver]);
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <NextIntlClientProvider locale={locale} messages={messages as never} timeZone={tz}>
        <ViewerTimeZoneProvider serverTimeZone={tz}>
          <ChatOnlyScreenProvider>
            <FileSaverProvider saver={saver}>
              <ToastProvider>
                <ElsewhereToast />
                <Opened onMe={onMe} />
              </ToastProvider>
            </FileSaverProvider>
          </ChatOnlyScreenProvider>
        </ViewerTimeZoneProvider>
      </NextIntlClientProvider>
    </ThemeProvider>
  );
}
