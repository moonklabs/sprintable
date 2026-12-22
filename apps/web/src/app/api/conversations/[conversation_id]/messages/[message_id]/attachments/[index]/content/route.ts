import { type NextRequest } from 'next/server';
import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5215 — a picture of a message as a second computer reads it: made small by the server, in one JSON answer (`data_base64`). Only a second computer asks here: the web's own page opens an attachment by its signed link.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ conversation_id: string; message_id: string; index: string }> },
): Promise<Response> {
  const { conversation_id, message_id, index } = await params;
  return proxyToFastapi(request, `/api/v2/conversations/${encodeURIComponent(conversation_id)}/messages/${encodeURIComponent(message_id)}/attachments/${encodeURIComponent(index)}/content`);
}
