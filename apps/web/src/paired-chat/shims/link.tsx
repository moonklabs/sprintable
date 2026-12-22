import type { AnchorHTMLAttributes, MouseEvent, Ref } from 'react';
import { useRouter } from './navigation';
type P = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { href: string | { pathname?: string; query?: Record<string, string> }; prefetch?: unknown; replace?: boolean; scroll?: boolean; shallow?: boolean; ref?: Ref<HTMLAnchorElement> };
export default function Link({ href, prefetch: _p, replace, scroll: _s, shallow: _h, onClick, ...rest }: P) {
  const router = useRouter();
  const to = typeof href === 'string' ? href : `${href.pathname ?? ''}${href.query ? `?${new URLSearchParams(href.query)}` : ''}`;
  // native-press-allow: the stand-in for next/link — the caller's own classes (its touch floor among them) are what it draws
  return <a {...rest} href={to} onClick={(e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || (rest.target && rest.target !== '_self') || !to.startsWith('/')) return;
    e.preventDefault(); router[replace ? 'replace' : 'push'](to);
  }} />;
}
export const useLinkStatus = () => ({ pending: false });
