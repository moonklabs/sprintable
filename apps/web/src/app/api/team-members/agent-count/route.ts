import { handleApiError } from '@/lib/api-error';
import { apiSuccess } from '@/lib/api-response';
import { proxyToFastapi } from '@/lib/fastapi-proxy';

/** GET — the organisation's switched-on agents, counted (`{ active }`): the chat list's «에이전트 N» button before its window reads the list */
export async function GET(request: Request) {
  try {
    const res = await proxyToFastapi(request, '/api/v2/team-members/agent-count');
    if (!res.ok) return res;
    return apiSuccess(await res.json());
  } catch (err: unknown) {
    return handleApiError(err);
  }
}
