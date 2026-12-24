'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * story 5228 (AC7 «다른 기기에 바로 보인다»): the documents of a second computer / a phone are read again when the window is SHOWN AGAIN — the tab comes forward (`visibilitychange`) or the window gets the focus back.
 * A window never pushed anything: what another device wrote is seen at the next time this one is looked at. One burst (focus and visibility change come together) counts once (`GAP_MS`).
 * What the callback does with a window that has unsaved words is the callback's own rule (the editor does not read over them).
 */
export const GAP_MS = 1000;

export function useWhenShownAgain(onShown: () => void): void {
  const latest = useRef(onShown);
  useLayoutEffect(() => { latest.current = onShown; }); // (layout: the callback an event reaches is the one of the LAST render)
  useEffect(() => {
    let last = -Infinity;
    const fire = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - last < GAP_MS) return;
      last = now;
      latest.current();
    };
    document.addEventListener('visibilitychange', fire);
    window.addEventListener('focus', fire);
    return () => { document.removeEventListener('visibilitychange', fire); window.removeEventListener('focus', fire); };
  }, []);
}
