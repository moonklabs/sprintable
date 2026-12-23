'use client';

import { createContext, useContext } from 'react';

/** story #5215 — «connect now» for the strip's button (`connectNow` of the multiplexer). RealtimeProvider gives it; outside it there is no connection to make and nothing happens. */
export const SseConnectNowContext = createContext<() => void>(() => undefined);

export function useSseConnectNow(): () => void {
  return useContext(SseConnectNowContext);
}
