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

  // ── the proactive renewal: a still-valid access cookie in its last five minutes (the loop of dev 11-27 08:41:47–08:46:46Z was exactly that window) ──
  const nearlyExpired = () => accessToken('user-123', 120);

  it('⭐a valid access cookie in its last five minutes with a DEAD sp_rt: ONE refusal clears sp_rt (and the dead vault) — the access cookie stays — and the next request asks nothing', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const at = await nearlyExpired();
    const first = await middleware(req('/dashboard', { sp_at: at, sp_rt: 'dead-rt', [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }));
    expect(refreshCalls().length).toBe(2); // sp_rt, then the vault token — once
    expect(first.status).toBe(200); // this request is fine: the access cookie is still valid
    expect(cleared(first, 'sp_rt')).toBe(true);
    expect(cleared(first, VAULT)).toBe(true);
    expect(cleared(first, 'sp_at'), 'a valid access cookie is not this fix\'s to clear').toBe(false);
    mockFetch.mockClear();
    // what the browser sends next: the clears applied, the access cookie still there (and still in its last five minutes)
    for (let i = 0; i < 5; i += 1) {
      const next = await middleware(req('/dashboard', { sp_at: at, sp_active_account: ACTIVE }));
      expect(next.status).toBe(200);
      expect(setCookies(next).filter((c) => /^(sp_at|sp_rt|sp_acct_rt_)/.test(c)), 'nothing left to clear: no Set-Cookie on the follow-ups').toEqual([]);
      expect(next.headers.get('x-session-changed'), 'and no repeated «session changed» announcement').toBeNull();
    }
    expect(refreshCalls().length, 'five more requests inside the window: not one more refusal').toBe(0);
  });

  it('a good answer for ANOTHER account than the active one (refreshMatchesActive false) clears nothing and writes nothing: the proactive renewal leaves the session as it is', async () => {
    const at = await nearlyExpired();
    const otherAccountsAt = await accessToken('someone-else');
    mockFetch.mockResolvedValue(answer(200, { data: { access_token: otherAccountsAt, refresh_token: 'other-rt' } }));
    const res = await middleware(req('/dashboard', { sp_at: at, sp_rt: 'rt', [VAULT]: 'vault-rt', sp_active_account: ACTIVE }));
    expect(res.status).toBe(200);
    expect(tokensSent(), 'the proactive renewal really ran, with the presented refresh token').toEqual(['rt']);
    expect(setCookies(res).filter((c) => /^(sp_at|sp_rt|sp_acct_rt_)/.test(c))).toEqual([]);
  });

  // ── the known limit (PO ruling 12-04): the backend answers a refresh token a ROTATION ended less than 180 s ago with a 200 FORK, never a 401 (auth.py straggler select · `auth_refresh_chain_resolve_window_seconds`),
  //    so the proxy reads `ok` and clears nothing: only a request that reaches the backend AFTER that window gets the 401 this story clears on ──
  it('a token a rotation already ended, answered 200 (the backend forks inside its 180 s window): the new pair replaces the cookies and NOTHING is cleared — not sp_rt, not the vault, not the access cookie', async () => {
    for (const [label, cookies] of [
      ['proactive (access cookie in its last five minutes)', async () => ({ sp_at: await nearlyExpired(), sp_rt: 'already-rotated-rt', [VAULT]: 'vault-rt', sp_active_account: ACTIVE })],
      ['no access cookie', async () => ({ sp_rt: 'already-rotated-rt', [VAULT]: 'vault-rt', sp_active_account: ACTIVE })],
    ] as const) {
      mockFetch.mockClear();
      const fresh = await accessToken(ACTIVE); // the pair belongs to the ACTIVE account (the pointer): refreshMatchesActive is true
      mockFetch.mockResolvedValue(answer(200, { data: { access_token: fresh, refresh_token: 'forked-rt' } }));
      const res = await middleware(req('/dashboard', await cookies()));
      const set = setCookies(res);
      expect(tokensSent(), label).toEqual(['already-rotated-rt']);
      expect(set.join('\n'), label).toContain('sp_rt=forked-rt');
      expect(set.some((c) => /^sp_rt=;/.test(c) || /^sp_at=;/.test(c) || c.startsWith(`${VAULT}=;`)), label).toBe(false);
    }
  });

  it('the same without a vault: a dead sp_rt alone is cleared on the first refusal of the proactive renewal and not presented again', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const at = await nearlyExpired();
    const first = await middleware(req('/dashboard', { sp_at: at, sp_rt: 'dead-rt' }));
    expect(refreshCalls().length).toBe(1);
    expect(cleared(first, 'sp_rt')).toBe(true);
    expect(cleared(first, 'sp_at')).toBe(false);
    mockFetch.mockClear();
    await middleware(req('/dashboard', { sp_at: at }));
    expect(refreshCalls().length).toBe(0);
  });

  it('the proactive renewal clears nothing when the answer is «not confirmed» or «superseded», and a good answer still replaces the cookies', async () => {
    const at = await nearlyExpired();
    for (const [status, code] of [[503, 'UNAVAILABLE'], [429, 'RATE'], [401, 'TOKEN_SUPERSEDED']] as const) {
      mockFetch.mockResolvedValue(answer(status, { error: { code } }));
      const res = await middleware(req('/dashboard', { sp_at: at, sp_rt: 'rt', [VAULT]: 'vault-rt', sp_active_account: ACTIVE }));
      expect(setCookies(res).filter((c) => /^(sp_at|sp_rt|sp_acct_rt_)/.test(c)), `${status} ${code}`).toEqual([]);
    }
    const fresh = await accessToken('user-123');
    mockFetch.mockResolvedValue(answer(200, { data: { access_token: fresh, refresh_token: 'new-rt' } }));
    const ok = await middleware(req('/dashboard', { sp_at: at, sp_rt: 'rt' }));
    expect(setCookies(ok).join('\n')).toContain('sp_rt=new-rt');
  });

  it('an access cookie with plenty of life left asks nothing (the proactive renewal is only the last five minutes)', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/dashboard', { sp_at: await accessToken('user-123', 1800), sp_rt: 'dead-rt' }));
    expect(refreshCalls().length).toBe(0);
    expect(setCookies(res).filter((c) => /^(sp_at|sp_rt)=/.test(c))).toEqual([]);
  });

  it('the pointer is client-controlled and becomes part of a cookie NAME: one that is not a plain account id is never turned into a name to clear (sp_rt is cleared as always)', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    for (const weird of ['a.b', 'a%20b', 'x'.repeat(200), 'ünï']) {
      mockFetch.mockClear();
      const res = await middleware(req('/dashboard', { sp_rt: 'dead-rt', [`sp_acct_rt_${weird}`]: 'dead-vault-rt', sp_active_account: weird }));
      expect(cleared(res, 'sp_rt'), weird).toBe(true);
      expect(setCookies(res).some((c) => c.startsWith('sp_acct_rt_')), weird).toBe(false);
    }
  });

  it('the clear carries the SAME attributes the vault cookie was set with (a clear with other attributes is another cookie to the browser)', async () => {
    mockFetch.mockResolvedValue(answer(401, { error: { code: 'TOKEN_REVOKED' } }));
    const res = await middleware(req('/dashboard', { sp_rt: 'dead-rt', [VAULT]: 'dead-vault-rt', sp_active_account: ACTIVE }));
    const attrs = (name: string) => (setCookies(res).find((c) => c.startsWith(`${name}=;`)) ?? '').split(';').slice(1).map((s) => s.trim().toLowerCase()).filter((s) => !s.startsWith('expires=') && !s.startsWith('max-age=')).sort();
    expect(attrs(VAULT).length).toBeGreaterThan(0);
    expect(attrs(VAULT)).toEqual(attrs('sp_rt'));
  });
});
