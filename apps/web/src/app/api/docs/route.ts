import { randomInt } from 'node:crypto';
import { parseBody, createDocSchema } from '@sprintable/shared';
import { DocsService } from '@/services/docs';
import { handleApiError } from '@/lib/api-error';
import { getAuthContext, getOrgProjectAuthContext } from '@/lib/auth-helpers';
import { apiSuccess, apiError, ApiErrors } from '@/lib/api-response';
import { parseCursorPageInput } from '@/lib/pagination';
import { checkResourceLimit } from '@/lib/check-feature';
import { createDocRepository } from '@/lib/storage/factory';
import type { CreateDocInput } from '@sprintable/core-storage';
import { gatewayBearer } from '@/lib/gateway-token';

export async function GET(request: Request) {
  try {
    const me = await getOrgProjectAuthContext(request);
    if (!me) return ApiErrors.unauthorized();
    if (me.rateLimitExceeded) return ApiErrors.tooManyRequests(me.rateLimitRemaining, me.rateLimitResetAt);
    const dbClient = undefined;
    const { searchParams } = new URL(request.url);

    // story #2262 PR②(BE #2905) — ids 배치 lookup은 project_id 없이 org 전체에서 조회한다
    // (stories/goals/tasks route.ts의 ids 분기와 동일 패턴) — 그래서 project_id 필수 검사
    // 前에 먼저 갈라야 한다.
    const IDS_BATCH_CAP = 200;
    const idsParam = searchParams.get('ids');
    const parsedIds = idsParam ? idsParam.split(',').map((id) => id.trim()).filter(Boolean).slice(0, IDS_BATCH_CAP) : [];
    if (parsedIds.length > 0) {
      const repo = await createDocRepository();
      const service = new DocsService(repo, dbClient);
      const result = await service.listByIds(parsedIds);
      return apiSuccess(result.items);
    }

    const projectId = searchParams.get('project_id');
    if (!projectId) return ApiErrors.badRequest('project_id required');
    const repo = await createDocRepository();
    const service = new DocsService(repo, dbClient);
    const slug = searchParams.get('slug');
    if (slug) return apiSuccess(await service.getDoc(projectId, slug));

    // story #2191(#2231 규약 A) — "view=tree" 전용 무커서 경로를 소거했다. BE 라우터는
    // parent_id 유무로만 tree/list를 가르는데 이 route는 project_id만 보내 애초에 항상
    // 일반 list() 분기로 떨어지고 있었다("tree 분기"는 실재하지 않았다) — 사이드바 문서
    // 트리(기본 진입)도 태그 필터와 완전히 같은 커서 경로를 탄다. limit='20' 죽은
    // 파라미터도 여기서 함께 정리(BE가 이제 실제로 cursor/limit을 받는다).
    // story #4376 — 사이드바 트리는 한 번에(BE 상한까지 · limit 무시) + total. 20개씩 층 구분 없이 받아 방금 만든 문서 · 폴더가
    // 뒤 쪽에 떨어지면 새로고침 뒤 트리에서 사라졌다. 상한을 넘는 프로젝트만 hasMore · nextCursor로 이어 받는다.
    if (searchParams.get('tree') === 'true') {
      const tagsParam = searchParams.get('tags');
      const result = await service.list(projectId, {
        tree: true,
        cursor: searchParams.get('cursor'),
        tags: tagsParam ? tagsParam.split(',').map((t) => t.trim()).filter(Boolean) : undefined,
      });
      return apiSuccess(result.items, { hasMore: result.hasMore, nextCursor: result.nextCursor, totalCount: result.total ?? null });
    }

    const pageInput = parseCursorPageInput({
      limit: searchParams.get('limit') ? Number(searchParams.get('limit')) : undefined,
      cursor: searchParams.get('cursor'),
    }, { defaultLimit: 40, maxLimit: 100 });
    const query = searchParams.get('q');
    const tagsParam = searchParams.get('tags');
    const tags = tagsParam ? tagsParam.split(',').map((t) => t.trim()).filter(Boolean) : undefined;
    const result = query
      ? await service.search(projectId, query, { ...pageInput, tags })
      : await service.list(projectId, { ...pageInput, tags });
    // ⛔BE가 has_more/next_cursor를 직접 계산해 낸다(#2540) — FE는 그 값을 그대로 믿는다.
    // buildCursorPageMeta로 재추론하지 않는다(재추론은 오늘 여러 번 확認한 "같은 것을
    // 두 곳에서 계산하는" 병의 근원).
    return apiSuccess(result.items, { hasMore: result.hasMore, nextCursor: result.nextCursor });
  } catch (err: unknown) { return handleApiError(err); }
}

export async function POST(request: Request) {
  try {
    const me = await getAuthContext(request);
    if (!me) return ApiErrors.unauthorized();
    if (me.rateLimitExceeded) return ApiErrors.tooManyRequests(me.rateLimitRemaining, me.rateLimitResetAt);
    const dbClient = undefined;
    const check = await checkResourceLimit(dbClient, me.org_id, 'max_docs', 'docs');
    if (!check.allowed) return apiError('UPGRADE_REQUIRED', check.reason ?? 'Document limit reached. Upgrade to Team.', 403);
    // story 5216 (piece C2): a second computer (a gateway token) names its project itself — the web never fills in «the caller's default one» for it (a request without `project_id` is refused
    // here, before anything is sent), and what goes to the backend is the allow table's fields only (no `is_folder`, no `created_by`: the backend refuses any other key, and takes the author from the session).
    const secondComputer = gatewayBearer(request.headers.get('authorization')) !== null;
    let namedProject: string | undefined;
    if (secondComputer) {
      const raw = (await request.clone().json().catch(() => null)) as { project_id?: unknown; is_folder?: unknown } | null;
      if (typeof raw?.project_id !== 'string' || !raw.project_id) return apiError('VALIDATION_ERROR', 'project_id is required', 400);
      if (raw.is_folder === true) return apiError('VALIDATION_ERROR', 'a second computer creates pages only', 400);
      namedProject = raw.project_id;
    }
    const parsed = await parseBody(request, createDocSchema); if (!parsed.success) return parsed.response; const body = parsed.data;
    const repo = await createDocRepository();
    const service = new DocsService(repo, dbClient);
    const fields = {
      org_id: me.org_id, project_id: namedProject ?? me.project_id,
      title: body.title,
      // story 6185e437 (UI-9): `slug` is optional in the schema, and an EMPTY slug is a slug — the first doc/folder of a project took '' and every later one broke the unique
      // (project_id, slug) index with a 500. The screen always sends one; without it, take the same «untitled-<digits>» family the screen uses (an automatic slug, not locked — migration 0107; digits only: `isUntitledSlug` is /^untitled-\d+$/ and the editor renames it from the title) — a millisecond clock plus three random digits.
      slug: body.slug?.trim() || `untitled-${Date.now()}${randomInt(100, 1000)}`,
      content: body.content ?? '', content_format: body.content_format ?? 'markdown',
      icon: body.icon ?? null, tags: body.tags ?? [],
      parent_id: body.parent_id ?? undefined,
    };
    const doc = await service.createDoc(secondComputer ? (fields as CreateDocInput) : { ...fields, is_folder: body.is_folder ?? false, created_by: me.id });
    return apiSuccess(doc, undefined, 201);
  } catch (err: unknown) { return handleApiError(err); }
}
