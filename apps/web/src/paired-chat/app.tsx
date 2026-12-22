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
import { TopBar } from '@/components/nav/top-bar';
import { TopBarProvider } from '@/components/nav/top-bar-context';
import { RealtimeProvider } from '@/components/realtime-provider';
import { SidebarProvider } from '@/components/ui/sidebar';
import { ToastContainer, ToastProvider, useToast } from '@/components/ui/toast';
import { ViewerTimeZoneProvider } from '@/components/viewer-time-zone';
import { RefreshProvider } from '@/contexts/refresh-context';
import { ChatOnlyScreenProvider, onElsewhere, sayElsewhere } from '@/lib/chat-only-screen';
import { fetchWithAuth } from '@/lib/db/client';
import { isChatPath } from './shims/navigation';

/** who the paired person is — the main computer's `GET /api/me` for a paired session (`project_id` null = paired with the whole organization) */
export interface PairedMe { id: string; org_id: string; project_id: string | null; project_name: string | null; name: string | null; role: string; type?: 'human' | 'agent' }

// the shell the web draws round these pages has a tab bar on a phone and a gap round the page on a desktop; here there is neither, so the page's height counts only the top bar (and a phone's own bottom edge)
const FRAME = { '--mobile-tab-bar-h': 'env(safe-area-inset-bottom, 0px)', '--shell-inset': '0px' } as CSSProperties;

/** a press that leads out of the chat pages is always answered */
function ElsewhereToast() {
  const t = useTranslations('chats');
  const { toasts, addToast, dismissToast } = useToast();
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
      sayElsewhere('screen');
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
  // (the web draws its toasts in the shell's dock, which is not here; above the message box, so a line never covers it)
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-32 z-50 flex max-h-[50svh] min-h-0 flex-col items-end justify-end">
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export function Screens({ me }: { me: PairedMe }) {
  const pathname = usePathname();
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
              <div className="flex min-w-0 flex-1 flex-col">
                <div className={room ? 'contents' : 'hidden lg:contents'}><TopBar /></div>
                <ChatsLayout>{room ? <ConversationPage /> : <ChatsPage />}</ChatsLayout>
              </div>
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
      const res = await fetchWithAuth('/api/me');
      if (!res.ok) throw new Error(`me ${res.status}`);
      const me = ((await res.json()) as { data?: PairedMe }).data;
      if (!me?.id || !me.org_id) throw new Error('me shape');
      onMe(me);
      setRead({ state: 'ready', me });
    } catch { setRead({ state: 'failed' }); }
  }, [onMe]);
  useEffect(() => { void ask(); }, [ask]);
  if (read.state === 'ready') return <Screens me={read.me} />;
  if (read.state === 'loading') return null;
  return (
    <div className="flex h-svh items-center justify-center p-4">
      <ErrorState title={t('chatOnlyOpenFailed')} onRetry={() => { setRead({ state: 'loading' }); void ask(); }} data-testid="paired-chat-open-failed" />
    </div>
  );
}

export function PairedChatApp({ messages, locale, onMe }: { messages: Record<string, unknown>; locale: string; onMe: (me: PairedMe) => void }) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <NextIntlClientProvider locale={locale} messages={messages as never} timeZone={tz}>
        <ViewerTimeZoneProvider serverTimeZone={tz}>
          <ChatOnlyScreenProvider>
            <ToastProvider>
              <ElsewhereToast />
              <Opened onMe={onMe} />
            </ToastProvider>
          </ChatOnlyScreenProvider>
        </ViewerTimeZoneProvider>
      </NextIntlClientProvider>
    </ThemeProvider>
  );
}
