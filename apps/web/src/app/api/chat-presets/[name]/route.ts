import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5064 (K4) — one organisation form by its short name (the part after `org.`). PUT (W2): save the builder's edit (version +1) · DELETE: remove it — org admin/owner only (the backend decides). Sent cards stay as they are.
export async function PUT(request: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  return proxyToFastapi(request, `/api/v2/chat-presets/${encodeURIComponent(name)}`);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  return proxyToFastapi(request, `/api/v2/chat-presets/${encodeURIComponent(name)}`);
}
