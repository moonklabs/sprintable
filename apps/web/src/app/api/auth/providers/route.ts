import { NextResponse } from 'next/server';
import { backendFetch } from '@/lib/backend-fetch';
import { fastapiBaseUrl } from '@/lib/fastapi-url';

/**
 * GET /api/auth/providers — story 5182 AC3: which social sign-ins work on THIS server (public: the sign-in and sign-up pages ask before anyone is signed in).
 * The answer is rebuilt here as exactly two booleans — whatever else the server sent never reaches the page. A server that cannot answer is passed through as its error (the page then draws no button:
 * a button we cannot vouch for is never shown).
 */
export async function GET(request: Request) {
  const res = await backendFetch(`${fastapiBaseUrl()}/api/v2/auth/providers`, { request, method: 'GET' });
  if (!res.ok) {
    return NextResponse.json({ error: { code: 'PROVIDERS_UNAVAILABLE', message: 'Request failed' } }, { status: res.status, headers: { 'Cache-Control': 'no-store' } });
  }
  const json = (await res.json().catch(() => null)) as { data?: { google?: unknown; apple?: unknown } } | null;
  return NextResponse.json({ data: { google: json?.data?.google === true, apple: json?.data?.apple === true } }, { headers: { 'Cache-Control': 'no-store' } });
}
