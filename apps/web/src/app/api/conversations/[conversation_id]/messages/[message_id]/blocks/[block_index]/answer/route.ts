import { type NextRequest } from 'next/server';
import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5062 (K2) — a person presses a button of an agent's card. The server decides everything (who may press · once · which value): this only carries the request.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ conversation_id: string; message_id: string; block_index: string }> },
): Promise<Response> {
  const { conversation_id, message_id, block_index } = await params;
  return proxyToFastapi(request, `/api/v2/conversations/${conversation_id}/messages/${message_id}/blocks/${block_index}/answer`);
}
