'use client';

// story 5227 — the read that fills in what was missed while the live stream was down. Nothing else asks for those lines again (the poll runs only while the stream is DOWN), so a read that fails is asked for again
// a few times (2 s · 4 s · … · 10 s: half a minute in all), and `behind` lets the screen say that lines may be missing. Then it stops: a read that can never succeed (an answer too large for a second computer, a session that has
// ended) must not be asked for without end. `behind` stays, and the person's button or the next reconnect starts from the beginning. The room and an open thread both use it.
import { useCallback, useEffect, useRef, useState } from 'react';

const RETRIES = 5;

/** `read` answers true when the screen has what the server has. `run` starts a new chain and takes the place of one that is still waiting; the chain ends with the view (or when `read` changes: another room) */
export function useCatchUp(read: () => Promise<boolean>): { behind: boolean; run: () => void } {
  const [behind, setBehind] = useState(false);
  const chainRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback(() => {
    chainRef.current += 1;
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  }, []);
  const run = useCallback(() => {
    stop();
    const chain = chainRef.current;
    const attempt = (n: number) => {
      void read().catch(() => false).then((ok) => {
        if (chain !== chainRef.current) return;
        setBehind(!ok);
        if (!ok && n < RETRIES) timerRef.current = setTimeout(() => attempt(n + 1), 2000 * (n + 1));
      });
    };
    attempt(0);
  }, [read, stop]);
  useEffect(() => () => { stop(); setBehind(false); }, [run, stop]);
  return { behind, run };
}
