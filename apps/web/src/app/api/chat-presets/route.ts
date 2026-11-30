import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5064 (K4) — the forms an agent can send as «a name + values»: GET /api/v2/chat-presets lists the product's forms and THIS organisation's own (`source: builtin | org`).
// POST saves a new organisation form (org admin/owner only — the backend decides, 403 passes through). Raw passthrough: the 422 that names where a form does not fit comes back as it is.
export async function GET(request: Request): Promise<Response> {
  return proxyToFastapi(request, '/api/v2/chat-presets');
}

export async function POST(request: Request): Promise<Response> {
  return proxyToFastapi(request, '/api/v2/chat-presets');
}
