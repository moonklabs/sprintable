// next/navigation for a page with no Next server: the address bar (history API) is the only state.
import { useMemo, useSyncExternalStore } from 'react';
const subs = new Set<() => void>();
const tell = () => { for (const f of [...subs]) f(); };
if (typeof window !== 'undefined') window.addEventListener('popstate', tell);
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const href = () => window.location.pathname + window.location.search;
function go(to: string, how: 'pushState' | 'replaceState') {
  const u = new URL(to, window.location.href);
  if (u.origin !== window.location.origin) return; // another origin is the app's to open, never this page's
  if (u.href === window.location.href) return;
  window.history[how](null, '', u.pathname + u.search + u.hash);
  tell();
}
const router = {
  push: (to: string) => go(to, 'pushState'), replace: (to: string) => go(to, 'replaceState'),
  back: () => window.history.back(), forward: () => window.history.forward(), refresh: () => {}, prefetch: () => {},
};
export const useRouter = () => router;
export const usePathname = () => useSyncExternalStore(sub, () => window.location.pathname);
export function useSearchParams() { const h = useSyncExternalStore(sub, href); return useMemo(() => new URLSearchParams(h.split('?')[1] ?? ''), [h]); }
export function useParams<T = Record<string, string>>(): T {
  const p = usePathname();
  return useMemo(() => { const m = /^\/chats\/([^/]+)/.exec(p); return (m ? { conversation_id: decodeURIComponent(m[1]!) } : {}) as T; }, [p]);
}
export const useSelectedLayoutSegments = () => usePathname().split('/').filter(Boolean);
export const useSelectedLayoutSegment = () => useSelectedLayoutSegments()[0] ?? null;
export function redirect(to: string): never { router.replace(to); throw new Error('redirect'); }
export function notFound(): never { throw new Error('not found'); }
