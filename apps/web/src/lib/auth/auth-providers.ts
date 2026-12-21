'use client';

// story 5182 AC3: the sign-in and sign-up pages draw a social button only when that sign-in really works on the server they are talking to. The server says so (`GET /api/auth/providers`); until it has
// answered — and whenever it cannot (offline · an error · an answer of the wrong shape) — nothing is drawn: a button we cannot vouch for is never shown.
import { useEffect, useState } from 'react';

export interface AuthProviders { google: boolean; apple: boolean }
export const NO_PROVIDERS: AuthProviders = { google: false, apple: false };

/** read the server's answer; any failure is «none» (never a guess in favour of showing) */
export async function fetchAuthProviders(fetchFn: typeof fetch = fetch): Promise<AuthProviders> {
  try {
    const res = await fetchFn('/api/auth/providers', { method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return NO_PROVIDERS;
    const json = (await res.json()) as { data?: { google?: unknown; apple?: unknown } } | null;
    return { google: json?.data?.google === true, apple: json?.data?.apple === true };
  } catch {
    return NO_PROVIDERS;
  }
}

export function useAuthProviders(): AuthProviders {
  const [providers, setProviders] = useState<AuthProviders>(NO_PROVIDERS);
  useEffect(() => {
    let live = true;
    void fetchAuthProviders().then((p) => { if (live) setProviders(p); });
    return () => { live = false; };
  }, []);
  return providers;
}
