'use client';

import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { ThemeProvider } from 'next-themes';
import { usePathname } from 'next/navigation';
import ChatsLayout from '@/app/(authenticated)/chats/layout';
import ChatsPage from '@/app/(authenticated)/chats/page';
import ConversationPage from '@/app/(authenticated)/chats/[conversation_id]/page';
import { DashboardCtx } from '@/app/dashboard/dashboard-shell';
import { ErrorState } from '@/components/ds/error-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { BottomDock } from '@/components/nav/bottom-dock';
import { TopBar } from '@/components/nav/top-bar';
import { TopBarProvider } from '@/components/nav/top-bar-context';
import { RealtimeProvider } from '@/components/realtime-provider';
import { SidebarProvider } from '@/components/ui/sidebar';
import { ToastProvider, useToast } from '@/components/ui/toast';
import { ViewerTimeZoneProvider } from '@/components/viewer-time-zone';
import { RefreshProvider } from '@/contexts/refresh-context';
import { ChatOnlyProjectProvider, ChatOnlyScreenProvider, FileSaverProvider, onElsewhere, sayElsewhere } from '@/lib/chat-only-screen';
import { SAVER_MARK, type Saver } from './attachment-pieces-contract';
import { probeFileSaver } from './fetch-saver';
import { fetchMe } from '@/lib/me-client';
import { PairedDocs } from './docs-screen';
import { linkClaimed } from './link-claims';
import { isChatPath } from './shims/navigation';

/** who the paired person is — the main computer's `GET /api/me` for a paired session (`project_id` null = paired with the whole organization) */
export interface PairedMe { id: string; org_id: string; project_id: string | null; project_name: string | null; name: string | null; role: string; type?: 'human' | 'agent' }

// the shell the web draws round these pages has a tab bar on a phone and a gap round the page on a desktop; here there is neither, so the page's height counts only the top bar (and a phone's own bottom edge).
// The dock's lines stand above the message box, so a line never covers it
const FRAME = { '--mobile-tab-bar-h': 'env(safe-area-inset-bottom, 0px)', '--shell-inset': '0px', '--bottom-dock-inset': '7rem' } as CSSProperties;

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
      if (!a || e.defaultPrevented) return;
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

export function Screens({ me }: { me: PairedMe }) {
  const t = useTranslations('chats');
  const pathname = usePathname();
  const [screen, setScreen] = useState<'chats' | 'docs'>('chats'); // story 5228: the documents are a second screen of this window (read only), not an address
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const room = /^\/chats\/[^/]+/.test(pathname);
  return (
    <DashboardCtx.Provider
      value={{
        currentTeamMemberId: me.id, orgId: me.org_id, projectId: me.project_id ?? undefined, projectName: me.project_name ?? undefined, userName: me.name ?? undefined, role: me.role, currentMemberType: me.type ?? 'human',
        projectMemberships: me.project_id ? [{ projectId: me.project_id, projectName: me.project_name ?? '', orgId: me.org_id }] : [],
        orgMemberships: [], orgSyncPending: false, bottomDockBannerSlot: slot, setBottomDockBannerSlot: setSlot, inShell: true,
      }}
    >
      <RefreshProvider>
        <RealtimeProvider currentTeamMemberId={me.id}>
          <TopBarProvider pathname={pathname}>
            {/* the list has its own heading: on a phone the bar above it would be an empty strip */}
            <SidebarProvider className="dashboard-shell-root h-svh" style={FRAME} open={false} data-topbar-hidden-phone={room ? undefined : ''}>
              <Tabs value={screen} onValueChange={(v) => setScreen(v === 'docs' ? 'docs' : 'chats')} className="min-w-0 flex-1">
                {/* inside a room on a phone the room has the whole screen; the way to the documents is the list */}
                <div className={room && screen === 'chats' ? 'hidden lg:block' : undefined}>
                  <TabsList aria-label={t('chatOnlyTabsLabel')}>
                    <TabsTrigger value="chats">{t('chatOnlyTabChats')}</TabsTrigger>
                    <TabsTrigger value="docs">{t('chatOnlyTabDocs')}</TabsTrigger>
                  </TabsList>
                </div>
                <TabsContent value="chats" keepMounted className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className={room ? 'contents' : 'hidden lg:contents'}><TopBar /></div>
                  <ChatsLayout>{room ? <ConversationPage /> : <ChatsPage />}</ChatsLayout>
                </TabsContent>
                <TabsContent value="docs" className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <PairedDocs projectId={me.project_id} projectName={me.project_name} />
                </TabsContent>
              </Tabs>
              <BottomDock />
            </SidebarProvider>
          </TopBarProvider>
        </RealtimeProvider>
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
