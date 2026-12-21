import { isSystemPublisher } from '@/lib/runtime-capabilities';

/**
 * story 5161 — the rules of the chat list's «에이전트» window, kept as plain functions so the window, its head button and the tests all read ONE definition.
 */

/** the part of an organisation agent these rules read */
export interface WindowAgent {
  id: string;
  is_active: boolean;
  runtime_type?: string | null;
}

/**
 * The list rule (5159 AC2 §3 · the same rule 5160 #2 puts on the Home list): switched-on agents first and in sight; the switched-off ones folded
 * behind one «비활성 N» line. Order inside each group is the order the server gave (never re-sorted here).
 * The server's own publisher («시스템 발행») is no hire of anyone's: it is in neither group, so it is not counted, not listed and has no «끄기» (the number reads this same function).
 */
export function splitAgentsForWindow<T extends WindowAgent>(agents: readonly T[]): { active: T[]; inactive: T[] } {
  const active: T[] = [];
  const inactive: T[] = [];
  for (const a of agents) {
    if (isSystemPublisher(a.runtime_type)) continue;
    (a.is_active ? active : inactive).push(a);
  }
  return { active, inactive };
}

/** the number on the head button — switched-on agents only, from the same split as the list (a number that disagrees with the list is the bug) */
export function activeAgentCount(agents: readonly WindowAgent[]): number {
  return splitAgentsForWindow(agents).active.length;
}

/**
 * The key a hire makes is shown ONCE: leaving the window before it is copied loses it for good. Ask once, only in that case.
 * `keyShown` = the key is on the screen now; `keyCopied` = the person pressed a copy / download of it.
 */
export function shouldConfirmWindowClose(state: { keyShown: boolean; keyCopied: boolean }): boolean {
  return state.keyShown && !state.keyCopied;
}

/** the address query that reopens the window on «에이전트 추가» after the person comes back from the app (`?hire=1`) */
export const HIRE_PARAM = 'hire';

export function wantsHireWindow(search: string | URLSearchParams | null | undefined): boolean {
  if (!search) return false;
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const v = params.get(HIRE_PARAM);
  return v === '1' || v === 'true';
}

/** the address with `?hire=1` set (on) or removed (off) — every other query part stays */
export function withHireParam(search: string, on: boolean): string {
  const params = new URLSearchParams(search);
  if (on) params.set(HIRE_PARAM, '1');
  else params.delete(HIRE_PARAM);
  const q = params.toString();
  return q ? `?${q}` : '';
}

export interface LinkPress {
  href: string;
  target?: string | null;
  download?: boolean;
  button: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/**
 * Whether a link press takes this tab to another page of the app — the only press the key guard holds back.
 * A new-tab or download link, a modified or non-primary click, another origin, a custom scheme (it opens the desktop app and the page stays)
 * and a jump inside the current page all leave the window where it is.
 */
export function pressLeavesPage(press: LinkPress, currentHref: string): boolean {
  if (press.target === '_blank' || press.download || press.button !== 0) return false;
  if (press.metaKey || press.ctrlKey || press.shiftKey || press.altKey) return false;
  let to: URL; let here: URL;
  try { to = new URL(press.href, currentHref); here = new URL(currentHref); } catch { return false; }
  if (to.protocol !== 'http:' && to.protocol !== 'https:') return false;
  if (to.origin !== here.origin) return false;
  return !(to.pathname === here.pathname && to.search === here.search);
}
