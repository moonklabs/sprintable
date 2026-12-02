// story 5115 — the «make an organization» request carries the zone of the browser it is made in (only a new organization gets it)
import { afterEach, describe, expect, it, vi } from 'vitest';

const zone = vi.hoisted(() => ({ value: 'Asia/Seoul' as string | null }));
vi.mock('@/lib/viewer-time-zone', async (orig) => ({ ...(await orig<object>()), runtimeTimeZone: () => zone.value }));

import { newOrgBody } from './new-org-body';

afterEach(() => { zone.value = 'Asia/Seoul'; });

describe('newOrgBody', () => {
  it('adds the browser zone to what the person typed, and keeps every typed field', () => {
    expect(newOrgBody({ name: '우리 팀' })).toEqual({ name: '우리 팀', timezone: 'Asia/Seoul' });
    expect(newOrgBody({ name: 'Acme', slug: 'acme' })).toEqual({ name: 'Acme', slug: 'acme', timezone: 'Asia/Seoul' });
  });
  it('a browser that will not say its zone leaves the field out (nothing is made up)', () => {
    zone.value = null;
    const body = newOrgBody({ name: 'Acme' });
    expect(body).toEqual({ name: 'Acme' });
    expect('timezone' in body).toBe(false);
  });
});
