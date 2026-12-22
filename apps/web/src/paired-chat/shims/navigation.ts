// next/navigation for a page with no Next server (story 5215): the address bar (the history API) is the only state. Only the chat pages are here — an address outside `/chats` is answered with «that is on the main computer».
import { useMemo, useSyncExternalStore } from 'react';
import { sayElsewhere } from '@/lib/chat-only-screen';

const heard = new Set<() => void>();
const tell = () => { for (const f of [...heard]) f(); };
if (typeof window !== 'undefined') window.addEventListener('popstate', tell);
const subscribe = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
const here = () => window.location.pathname + window.location.search;

/** is this address one of the pages of the bundle? */
export function isChatPath(pathname: string): boolean {
  return /^\/chats(?:\/[^/]+)?\/?$/.test(pathname);
}

function go(to: string, how: 'pushState' | 'replaceState'): void {
  const u = new URL(to, window.location.href);
  if (u.origin !== window.location.origin || !isChatPath(u.pathname)) { sayElsewhere('screen'); return; }
  if (u.href === window.location.href) return;
  window.history[how](null, '', u.pathname + u.search + u.hash);
  tell();
}
const router = {
  push: (to: string) => go(to, 'pushState'),
  replace: (to: string) => go(to, 'replaceState'),
  back: () => window.history.back(),
  forward: () => window.history.forward(),
  refresh: () => {},
  prefetch: () => {},
};
export const useRouter = () => router;
export const usePathname = () => useSyncExternalStore(subscribe, () => window.location.pathname);
export function useSearchParams(): URLSearchParams {
  const h = useSyncExternalStore(subscribe, here);
  return useMemo(() => new URLSearchParams(h.split('?')[1] ?? ''), [h]);
}
export function useParams<T = Record<string, string>>(): T {
  const p = usePathname();
  return useMemo(() => {
    const m = /^\/chats\/([^/]+)/.exec(p);
    return (m ? { conversation_id: decodeURIComponent(m[1]!) } : {}) as T;
  }, [p]);
}
export const useSelectedLayoutSegments = () => usePathname().split('/').filter(Boolean);
export const useSelectedLayoutSegment = () => useSelectedLayoutSegments()[0] ?? null;
export function redirect(to: string): never { router.replace(to); throw new Error('redirect'); }
export function notFound(): never { throw new Error('not found'); }
