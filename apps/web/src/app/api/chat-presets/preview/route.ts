import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5064 (K4 · W2) — «what would the card look like»: the same check and spread a save does, with nothing written (an org admin's only — the backend decides). Body = { slots, blocks, values? }.
export async function POST(request: Request): Promise<Response> {
  return proxyToFastapi(request, '/api/v2/chat-presets/preview');
}

// A template may be NAMED `preview` (the server's name rule takes it): this static route is matched before `[name]`, so the two writes that belong to `[name]` come through here — the backend tells them apart by METHOD
// (`PUT /{name}` · `DELETE /{name}` with name = preview), exactly as it does for any other name.
export async function PUT(request: Request): Promise<Response> {
  return proxyToFastapi(request, '/api/v2/chat-presets/preview');
}

export async function DELETE(request: Request): Promise<Response> {
  return proxyToFastapi(request, '/api/v2/chat-presets/preview');
}
