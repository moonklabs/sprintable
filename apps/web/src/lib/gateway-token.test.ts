import { describe, expect, it } from 'vitest';

import { UPSTREAM } from '@/test-utils/gateway-upstream';
import { gatewayBearer, gatewayUpstreamHeaders } from './gateway-token';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (header: unknown) => `${b64(header)}.${b64({ sub: 'x' })}.sig`;

describe('gatewayBearer (story 5216 piece A) — recognizes the kind by the label in the header, opens nothing else', () => {
  it('a token whose header says `gateway` is handed on unchanged', () => {
    const t = jwt({ alg: 'HS256', typ: 'JWT', kid: 'gateway' });
    expect(gatewayBearer(`Bearer ${t}`)).toBe(t);
  });

  it('anything else is not recognized: a person session · an API key · another label · no label', () => {
    expect(gatewayBearer(`Bearer ${jwt({ alg: 'HS256', typ: 'JWT' })}`)).toBeNull();
    expect(gatewayBearer(`Bearer ${jwt({ alg: 'HS256', kid: 'other' })}`)).toBeNull();
    expect(gatewayBearer('Bearer sk_live_abcdef')).toBeNull();
    expect(gatewayBearer(`Bearer ${jwt({ kid: ['gateway'] })}`)).toBeNull();
  });

  it('a malformed value is never a token of ours', () => {
    expect(gatewayBearer(null)).toBeNull();
    expect(gatewayBearer(undefined)).toBeNull();
    expect(gatewayBearer('')).toBeNull();
    expect(gatewayBearer('Basic abc')).toBeNull();
    expect(gatewayBearer('Bearer ')).toBeNull();
    expect(gatewayBearer(`Bearer ${b64({ kid: 'gateway' })}.only-two`)).toBeNull();
    expect(gatewayBearer(`Bearer ${b64({ kid: 'gateway' })}..sig`)).toBeNull();
    expect(gatewayBearer('Bearer !!!.@@@.###')).toBeNull();
    expect(gatewayBearer(`Bearer ${Buffer.from('not json').toString('base64url')}.a.b`)).toBeNull();
    expect(gatewayBearer(`bearer ${jwt({ kid: 'gateway' })}`)).toBeNull();   // the scheme is spelled `Bearer` (as getSpAt reads it)
  });
});

describe('gatewayUpstreamHeaders (story 5215) — the four headers go on as they came, for a second computer only', () => {
  const token = jwt({ alg: 'HS256', typ: 'JWT', kid: 'gateway' });
  it('beside a gateway token: exactly the four of the contract, unchanged, and nothing else of the request', () => {
    expect(gatewayUpstreamHeaders(new Headers({ ...UPSTREAM, authorization: `Bearer ${token}`, cookie: 'a=b', 'x-org-id': 'o', 'sec-fetch-user': '?1' }))).toEqual(UPSTREAM);
  });
  it('a value the backend will refuse is handed on as it is — the backend is the judge; one that did not come is not made up, and then none of the four goes on', () => {
    const odd = { ...UPSTREAM, origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' };
    expect(gatewayUpstreamHeaders(new Headers({ authorization: `Bearer ${token}`, ...odd }))).toEqual(odd);
    for (const name of Object.keys(UPSTREAM)) expect(gatewayUpstreamHeaders(new Headers({ authorization: `Bearer ${token}`, ...Object.fromEntries(Object.entries(UPSTREAM).filter(([k]) => k !== name)) })), `without ${name}`).toEqual({});
    expect(gatewayUpstreamHeaders(new Headers({ authorization: `Bearer ${token}` }))).toEqual({});
  });
  it('for anybody else nothing is added: a person session · an API key · no token', () => {
    for (const authorization of [`Bearer ${jwt({ alg: 'HS256' })}`, 'Bearer sk_live_abcdef', '']) expect(gatewayUpstreamHeaders(new Headers({ ...UPSTREAM, authorization }))).toEqual({});
    expect(gatewayUpstreamHeaders(new Headers(UPSTREAM))).toEqual({});
  });
});
