'use client';

import { createContext, useContext } from 'react';

/** story #5215 — has the live connection of the member shown now been up at least once? «The connection was lost» is untrue before that: nothing was connected yet. RealtimeProvider gives the
 * answer; outside it the answer is true (the words stay as they were: no connection is being made there). */
export const SseWasConnectedContext = createContext<boolean>(true);

export function useSseWasConnected(): boolean {
  return useContext(SseWasConnectedContext);
}
