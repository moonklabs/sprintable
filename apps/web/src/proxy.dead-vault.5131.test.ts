// story 5131 — a dead account-vault token is cleared with sp_at/sp_rt, so the NEXT request does not present it again.
// dev 11-27 08:41–08:46Z: 79 refusals of ONE refresh key in five minutes (ua=node = this server): the access/refresh cookies had been cleared after the first 401, but the proxy's fallback (story 2124 ㉮) then took the
// vault token of the active account on every following request — and `clearAuthCookies` never cleared that cookie. Reverting the `deadVault` line (or the `invalid` outcome carrying it) turns the loop cases red;
// the scope cases pin what must NOT change: a LIVE vault token still renews (account switching), another account's vault cookie is never touched, an unconfirmed (transient / superseded) answer clears nothing.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', (...args: unknown[]) => mockFetch(...args));
import { proxy as middleware } from './proxy';

const JWT_SECRET = 'test-secret-for-proxy-tests';
const ACTIVE = '5dfbd9fc-94c2-4afc-9814-da4b7ad08c28';
const VAULT = `sp_acct_rt_${ACTIVE}`;

async function accessToken(sub: string, ttl = 3600): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ type: 'access', email: 't@example.com' }).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuedAt(now - 100).setExpirationTime(now + ttl).sign(new TextEncoder().encode(JWT_SECRET));
}
const DOC = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-dest': 'document' };
const req = (path: string, cookies: Record<string, string> = {}, headers: Record<string, string> = DOC): NextRequest => {
  const r = new NextRequest(`https://app.example.com${path}`, { headers });
  for (const [k, v] of Object.entries(cookies)) r.cookies.set(k, v);
  return r;
};
const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: new Headers() });
const setCookies = (res: Response): string[] => res.headers.getSetCookie();
const cleared = (res: Response, name: string): boolean => setCookies(res).some((c) => c.startsWith(`${name}=;`) && /max-age=0/i.test(c));
const refreshCalls = () => mockFetch.mock.calls.filter((c) => String(c[0]).includes('/api/v2/auth/refresh'));
const tokensSent = () => refreshCalls().map((c) => (JSON.parse(String((c[1] as { body: string }).body)) as { refresh_token: string }).refresh_token);

describe('a dead vault token is not presented again (story 5131)', () => {
  beforeEach(() => { process.env['JWT_SECRET'] = JWT_SECRET; process.env['NEXT_PUBLIC_FASTAPI_URL'] = 'http://localhost:8000'; mockFetch.mockReset(); });
  afterEach(() => { delete process.env['JWT_SECRET']; });

  it('⭐both sp_rt and the vault token refused (401): all three cookies are cleared — sp_at · sp_rt · the active account\'s vault cookie', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/dashboard', { sp_rt: 'dead-rt', [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }));
    expect(tokensSent().sort()).toEqual(['dead-rt', 'dead-vault-rt']);
    expect(cleared(res, 'sp_rt')).toBe(true);
    expect(cleared(res, 'sp_at')).toBe(true);
    expect(cleared(res, VAULT), 'the vault cookie of the refused token is cleared too').toBe(true);
    expect(cleared(res, 'sp_active_account'), 'the pointer is not this fix\'s to clear').toBe(false);
  });

  it('⭐the loop of dev 11-27: with the vault cookie gone from the browser, the SECOND request makes NO backend call', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const first = await middleware(req('/dashboard', { [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }));
    expect(refreshCalls().length).toBe(1);
    expect(cleared(first, VAULT)).toBe(true);
    // what the browser sends next: it applied the Set-Cookie clears — the vault cookie is gone, the pointer stays
    mockFetch.mockClear();
    const second = await middleware(req('/dashboard', { sp_active_account: ACTIVE }));
    expect(refreshCalls().length, 'a refused token must not be asked about again').toBe(0);
    expect(second.status).toBe(307); // still signed out → the sign-in page, as before
  });

  it('the same for an API path (the page\'s polling): the clear rides on the 401-passing response too', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/api/v2/some-resource', { [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }, {}));
    expect(refreshCalls().length).toBe(1);
    expect(cleared(res, VAULT)).toBe(true);
  });

  it('the same for the expired-access-cookie branch (sp_at present but expired): the vault cookie is cleared there as well', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const expired = await accessToken('user-123', -60);
    const res = await middleware(req('/dashboard', { sp_at: expired, sp_rt: 'dead-rt', [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }));
    expect(cleared(res, VAULT)).toBe(true);
  });

  it('the root `/` renewal clears it too (its own `invalid` branch)', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/', { [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }));
    expect(refreshCalls().length).toBe(1);
    expect(cleared(res, VAULT)).toBe(true);
    expect(res.headers.get('location')).toBeNull();
  });

  it('a LIVE vault token still renews (account switching): refused sp_rt + good vault → signed in, nothing of the vault cleared', async () => {
    const fresh = await accessToken(ACTIVE);
    mockFetch.mockImplementation((_u: string, init: { body: string }) => {
      const t = (JSON.parse(init.body) as { refresh_token: string }).refresh_token;
      return Promise.resolve(t === 'live-vault-rt' ? answer(200, { data: { access_token: fresh, refresh_token: 'new-rt' } }) : answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    });
    const res = await middleware(req('/dashboard', { sp_rt: 'dead-rt', [VAULT]: 'live-vault-rt', sp_active_account: ACTIVE }));
    expect(res.status).toBe(200);
    expect(setCookies(res).join('\n')).toContain(`sp_at=${fresh}`);
    expect(cleared(res, VAULT)).toBe(false);
    expect(cleared(res, 'sp_rt')).toBe(false);
  });

  it('another account\'s vault cookie is never touched', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/dashboard', { sp_rt: 'dead-rt', [VAULT]: 'dead-vault-rt', sp_acct_rt_other_account: 'someone-elses-token', sp_active_account: ACTIVE }));
    expect(cleared(res, VAULT)).toBe(true);
    expect(setCookies(res).some((c) => c.startsWith('sp_acct_rt_other_account='))).toBe(false);
    expect(tokensSent()).not.toContain('someone-elses-token');
  });

  it('a pointer that names an account with no vault cookie: nothing named, nothing extra cleared (the old behaviour)', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/dashboard', { sp_rt: 'dead-rt', sp_active_account: 'account-with-no-vault', sp_acct_rt_other_account: 'x' }));
    expect(refreshCalls().length).toBe(1);
    expect(cleared(res, 'sp_rt')).toBe(true);
    expect(setCookies(res).some((c) => c.startsWith('sp_acct_rt_'))).toBe(false);
  });

  it('«not confirmed» keeps everything: sp_rt dead + vault answered 503 (or sp_rt unconfirmed + vault dead) clears nothing — the vault cookie stays', async () => {
    for (const [primary, vault] of [[401, 503], [503, 401]] as const) {
      mockFetch.mockImplementation((_u: string, init: { body: string }) => {
        const t = (JSON.parse(init.body) as { refresh_token: string }).refresh_token;
        const status = t === 'vault-rt' ? vault : primary;
        return Promise.resolve(answer(status, status === 401 ? { error: { code: 'TOKEN_REVOKED' } } : { error: { code: 'UNAVAILABLE' } }));
      });
      const res = await middleware(req('/dashboard', { sp_rt: 'rt', [VAULT]: 'vault-rt', sp_active_account: ACTIVE }));
      expect(cleared(res, VAULT), `${primary}/${vault}`).toBe(false);
      expect(cleared(res, 'sp_rt'), `${primary}/${vault}`).toBe(false);
    }
  });

  it('«superseded» keeps everything too: sp_rt superseded + vault dead clears nothing (a switch is in flight)', async () => {
    mockFetch.mockImplementation((_u: string, init: { body: string }) => {
      const t = (JSON.parse(init.body) as { refresh_token: string }).refresh_token;
      return Promise.resolve(answer(401, { error: { code: t === 'vault-rt' ? 'TOKEN_REVOKED' : 'TOKEN_SUPERSEDED' } }));
    });
    const res = await middleware(req('/dashboard', { sp_rt: 'rt', [VAULT]: 'vault-rt', sp_active_account: ACTIVE }));
    expect(cleared(res, VAULT)).toBe(false);
    expect(cleared(res, 'sp_rt')).toBe(false);
  });

  it('the clear carries the SAME attributes the vault cookie was set with (a clear with other attributes is another cookie to the browser)', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/dashboard', { sp_rt: 'dead-rt', [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }));
    const attrs = (name: string) => (setCookies(res).find((c) => c.startsWith(`${name}=;`)) ?? '').split(';').slice(1).map((s) => s.trim().toLowerCase()).filter((s) => !s.startsWith('expires=') && !s.startsWith('max-age=')).sort();
    expect(attrs(VAULT).length).toBeGreaterThan(0);
    expect(attrs(VAULT)).toEqual(attrs('sp_rt'));
  });
});
