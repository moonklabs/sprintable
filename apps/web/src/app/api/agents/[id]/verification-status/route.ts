import { handleApiError } from '@/lib/api-error';
import { apiSuccess, ApiErrors } from '@/lib/api-response';
import { getOrgProjectAuthContext } from '@/lib/auth-helpers';
import { proxyToFastapi } from '@/lib/fastapi-proxy';

type RouteParams = { params: Promise<{ id: string }> };

/** GET /api/agents/[id]/verification-status — OB-2 연결 검증 6단계 상태(poll) */
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id: agent_id } = await params;
    const me = await getOrgProjectAuthContext(request);
    if (!me) return ApiErrors.unauthorized();
    // story 5228 (AC2): the server's own name of the path id (`{agent_id}`) — the allow table of a second computer's gateway reads the server path off this line
    const _r = await proxyToFastapi(request, `/api/v2/agents/${agent_id}/verification-status`);
    if (!_r.ok) return _r;
    return apiSuccess(await _r.json());
  } catch (err: unknown) { return handleApiError(err); }
}
