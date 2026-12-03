import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5083 — GET /api/v2/events/definitions/{id}/applied-scopes: where this event is applied (`{org_wide, project_ids}`) — the apply window marks the projects «적용됨» with it.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return proxyToFastapi(request, `/api/v2/events/definitions/${id}/applied-scopes`);
}
