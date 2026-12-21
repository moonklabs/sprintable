import { describe, expect, it } from 'vitest';

import { gatewayBearer } from './gateway-token';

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
