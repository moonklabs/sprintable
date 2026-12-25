/**
 * story 5236 — the 2FA setup answer (the TOTP secret and its provisioning link, shown once) is never cached either: the web port builds a new response from the backend's body, so the header has to be put on here.
 * The real handler runs; only the session, the CSRF check and the backend call are replaced.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ upstream: { current: new Response() } }));
vi.mock('@/lib/db/server', () => ({ getServerSession: async () => ({ access_token: 't', user_id: 'u' }) }));
vi.mock('@/lib/auth/csrf', () => ({ verifyCsrfOrigin: () => null }));
vi.mock('@/lib/backend-fetch', () => ({ backendFetch: async () => h.upstream.current.clone() }));

import { POST } from './auth/2fa/setup/route';

const SECRET = { totp_secret: 'JBSWY3DPEHPK3PXP', provisioning_uri: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP' };

describe('the 2FA setup answer is never cached (story 5236)', () => {
  beforeEach(() => {
    h.upstream.current = new Response(JSON.stringify({ data: SECRET }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  it('answers no-store with the same envelope', async () => {
    const res = await POST(new Request('http://localhost/api/auth/2fa/setup', { method: 'POST' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ data: { secret: SECRET.totp_secret, uri: SECRET.provisioning_uri }, error: null, meta: null });
  });

  it('a backend refusal is answered as before', async () => {
    h.upstream.current = new Response(JSON.stringify({ error: { code: 'MFA_ERROR', message: 'nope' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    const res = await POST(new Request('http://localhost/api/auth/2fa/setup', { method: 'POST' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('MFA_ERROR');
  });
});
