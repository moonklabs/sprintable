import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story #3293(축2-ⓒ §B) — GET /api/v2/events/definitions/{id}/bindings 프록시. query
// project_id(선택) 그대로 전달(url.search 자동 forward). 응답 {bindings: {stage: agent_id}}.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return proxyToFastapi(request, `/api/v2/events/definitions/${id}/bindings`);
}

// story 5083 — DELETE /api/v2/events/definitions/{id}/bindings: take back an application. The SCOPE is always named by the caller in the query (`?project_id=<id>` or `?scope=org`) and forwarded as it is
// (`proxyToFastapi` carries the query string); the server refuses a call that names neither (400) — nothing here fills a default.
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return proxyToFastapi(request, `/api/v2/events/definitions/${id}/bindings`);
}
