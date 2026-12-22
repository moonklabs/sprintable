/**
 * story 5216 (piece A) — a second computer reaches this server with ONE name: `Authorization: Bearer <gateway session token>`. The web opens nothing and judges nothing: it only RECOGNIZES the
 * kind of token by the label in its header (the same cheap unverified look the backend takes first, `security.looks_like_gateway_token`) and hands the token on, unchanged, to the backend —
 * which is the single verifier (signature · expiry · the binding's line asked again on every request). A forged header gains nothing: the backend refuses what it cannot verify.
 *
 * Anything else (an API key `sk_live_*`, a person's session, a token of another kind) is NOT recognized here and goes the way it always went.
 */
const GATEWAY_TOKEN_KID = 'gateway';

export function gatewayBearer(authorization: string | null | undefined): string | null {
  if (!authorization || !authorization.startsWith('Bearer ')) return null;
  const token = authorization.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) return null;
  try {
    const header: unknown = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
    if (header && typeof header === 'object' && (header as { kid?: unknown }).kid === GATEWAY_TOKEN_KID) return token;
  } catch {
    /* not a token of ours */
  }
  return null;
}

/**
 * story 5215 — the four headers the backend asks of a second computer's request, each exactly once (`services/gateway_session.check_upstream_headers`: the one `Origin` it was configured with, same-origin, a short
 * list of modes and destinations; anything else is a 403). They are written by the desktop app, which sends the request here; the web only hands them on AS THEY CAME, and only beside a gateway token:
 * it never makes one up and never adds them to anybody else's request. ALL FOUR or none: node's own `fetch` writes `sec-fetch-mode: cors` when it is not given one, so three handed on would arrive as four — with none, the
 * backend refuses the request, as it should.
 */
export const GATEWAY_UPSTREAM_HEADERS = ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'] as const;

export function gatewayUpstreamHeaders(headers: Pick<Headers, 'get'>): Record<string, string> {
  if (gatewayBearer(headers.get('authorization')) === null) return {};
  const out: Record<string, string> = {};
  for (const name of GATEWAY_UPSTREAM_HEADERS) {
    const value = headers.get(name);
    if (value === null) return {};
    out[name] = value;
  }
  return out;
}
