import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5064 (K4 · W2) — «what would the card look like»: the same check and spread a save does, with nothing written (an org admin's only — the backend decides). Body = { slots, blocks, values? }.
export async function POST(request: Request): Promise<Response> {
  return proxyToFastapi(request, '/api/v2/chat-presets/preview');
}
