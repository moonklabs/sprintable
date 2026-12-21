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
