import { type NextRequest } from 'next/server';
import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5060 — find a word inside ONE room (`?q=&limit=&cursor=`). Read-only; who may ask is decided by the server (the same room check as the message list).
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ conversation_id: string }> },
): Promise<Response> {
  const { conversation_id } = await params;
  return proxyToFastapi(request, `/api/v2/conversations/${conversation_id}/messages/search`);
}
