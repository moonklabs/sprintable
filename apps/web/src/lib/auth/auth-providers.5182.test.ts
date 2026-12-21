// story 5182 AC3 — the reader of `GET /api/auth/providers`: exactly «true» is a yes; every failure is «none».
import { describe, expect, it, vi } from 'vitest';
import { fetchAuthProviders, NO_PROVIDERS } from './auth-providers';

const reply = (body: unknown, status = 200): typeof fetch => (vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch);

describe('[SID:5182 AC3] fetchAuthProviders', () => {
  it('reads the two booleans', async () => {
    expect(await fetchAuthProviders(reply({ data: { google: true, apple: false } }))).toEqual({ google: true, apple: false });
    expect(await fetchAuthProviders(reply({ data: { google: false, apple: true } }))).toEqual({ google: false, apple: true });
  });
  it('anything but a real true is false (strings · numbers · missing · null)', async () => {
    for (const data of [{ google: 'true' }, { google: 1 }, {}, null, { google: null, apple: 'yes' }]) expect(await fetchAuthProviders(reply({ data })), JSON.stringify(data)).toEqual(NO_PROVIDERS);
  });
  it('an error status · a throw · a body that is not JSON → none', async () => {
    expect(await fetchAuthProviders(reply({ data: { google: true } }, 500))).toEqual(NO_PROVIDERS);
    expect(await fetchAuthProviders((async () => { throw new TypeError('offline'); }) as unknown as typeof fetch)).toEqual(NO_PROVIDERS);
    expect(await fetchAuthProviders((async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch)).toEqual(NO_PROVIDERS);
  });
  it('asks the page\'s own address, not another origin', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ data: { google: true } }), { status: 200 })) as unknown as typeof fetch;
    await fetchAuthProviders(f);
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe('/api/auth/providers');
  });
});
