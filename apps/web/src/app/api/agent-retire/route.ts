import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story 5055 ③ — retire the agents that were switched off long ago: the plan (dry run, the default) or the retirement, a batch at a time. The server decides who may (an organisation
// owner / admin's PERSON session) and answers 403 to everyone else; the body (older_than_days · limit · dry_run) travels with the request.
export async function POST(request: Request): Promise<Response> {
  return proxyToFastapi(request, '/api/v2/agent-retire');
}
