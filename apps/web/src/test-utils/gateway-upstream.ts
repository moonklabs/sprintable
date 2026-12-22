/**
 * story 5215 — the four headers a second computer's request carries beside its token, read from the contract both halves hold (contracts/wp-gateway-web-hops-v1.json `headers`: the backend half answers with exactly
 * these). A test sends them on the request to the web and holds every backend call to them. Without this, the web dropped them and every such request was a 403 of the backend while both halves were green.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const CONTRACT = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../contracts/wp-gateway-web-hops-v1.json'), 'utf8')) as { headers: Record<string, string> };
const { about: _about, ...NAMED } = CONTRACT.headers;
export const UPSTREAM: Record<string, string> = { ...NAMED, origin: 'http://127.0.0.1:53108' };

/** what a recorded call carries of the four, by name (a header it does not carry is absent) */
export function upstreamOf(init: RequestInit | undefined): Record<string, string> {
  const h = new Headers(init?.headers);
  return Object.fromEntries(Object.keys(UPSTREAM).filter((k) => h.has(k)).map((k) => [k, h.get(k)!]));
}
