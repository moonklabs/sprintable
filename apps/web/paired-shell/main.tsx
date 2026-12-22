// [SID:5215] the chat screens with no web server: the pages are the web's own files, imported where they are.
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { ThemeProvider } from 'next-themes';
import ChatsLayout from '@/app/(authenticated)/chats/layout';
import ChatsPage from '@/app/(authenticated)/chats/page';
import ConversationPage from '@/app/(authenticated)/chats/[conversation_id]/page';
import { DashboardCtx } from '@/app/dashboard/dashboard-shell';
import { RealtimeProvider } from '@/components/realtime-provider';
import { ToastProvider } from '@/components/ui/toast';
import { RefreshProvider } from '@/contexts/refresh-context';
import { TopBarProvider } from '@/components/nav/top-bar-context';
import { SidebarProvider } from '@/components/ui/sidebar';
import { TopBar } from '@/components/nav/top-bar';
import { CommandPaletteProvider } from '@/components/command-palette/command-palette-context';
import { ViewerTimeZoneProvider } from '@/components/viewer-time-zone';
import { usePathname } from 'next/navigation';

interface Me { id: string; org_id: string; project_id: string; project_name: string; name: string; role: string; type: 'human' | 'agent' }
let bound: { projectId: string } | null = null;

// every list read is the paired project's: the table takes no list without it
const plain = window.fetch.bind(window);
window.fetch = (input, init) => {
  if (typeof input === 'string' && bound && /^\/api\/conversations(\?|$)/.test(input) && (init?.method ?? 'GET') === 'GET' && !/[?&]project_id=/.test(input)) {
    return plain(`${input}${input.includes('?') ? '&' : '?'}project_id=${bound.projectId}`, init);
  }
  return plain(input, init);
};

function Screens({ me }: { me: Me }) {
  const pathname = usePathname();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const room = /^\/chats\/[^/]+/.test(pathname);
  const memberships = [{ projectId: me.project_id, projectName: me.project_name, orgId: me.org_id }];
  return (
    <ToastProvider><CommandPaletteProvider>
      <DashboardCtx.Provider value={{ currentTeamMemberId: me.id, orgId: me.org_id, projectId: me.project_id, projectName: me.project_name, userName: me.name, role: me.role, currentMemberType: me.type,
        projectMemberships: memberships, orgMemberships: [], orgSyncPending: false, bottomDockBannerSlot: slot, setBottomDockBannerSlot: setSlot, inShell: true }}>
        <RefreshProvider><RealtimeProvider currentTeamMemberId={me.id}>
          <TopBarProvider pathname={pathname}>
            <SidebarProvider className="h-svh dashboard-shell-root" open={false}>
              <div className="flex min-w-0 flex-1 flex-col"><TopBar /><ChatsLayout>{room ? <ConversationPage /> : <ChatsPage />}</ChatsLayout></div>
            </SidebarProvider>
          </TopBarProvider>
        </RealtimeProvider></RefreshProvider>
      </DashboardCtx.Provider>
    </CommandPaletteProvider></ToastProvider>
  );
}
function App({ messages, locale }: { messages: Record<string, never>; locale: string }) {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => { void plain('/api/me').then((r) => r.json()).then((j: { data: Me }) => { bound = { projectId: j.data.project_id }; setMe(j.data); }); }, []);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <NextIntlClientProvider locale={locale} messages={messages} timeZone={tz}><ViewerTimeZoneProvider serverTimeZone={tz}>{me ? <Screens me={me} /> : null}</ViewerTimeZoneProvider></NextIntlClientProvider>
    </ThemeProvider>
  );
}
if (!window.location.pathname.startsWith('/chats')) window.history.replaceState(null, '', '/chats');
const locale = navigator.language.startsWith('ko') ? 'ko' : 'en';
void (locale === 'ko' ? import('../messages/ko.json') : import('../messages/en.json')).then((m) => {
  createRoot(document.getElementById('root')!).render(<App locale={locale} messages={m.default as unknown as Record<string, never>} />);
});
