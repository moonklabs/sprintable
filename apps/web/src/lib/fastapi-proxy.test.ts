// story 7d6b770b PO 승인조건 ⭐1급 게이트: X-Project-Id(project-switch override)가
// getAuthContext/getOrgProjectAuthContext 변경과 완전히 독립적으로 원본 request에서
// FastAPI로 그대로 전달되는지(스테일 JWT project_id로 덮이지 않는지) 증명.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getServerSessionMock, getLocaleMock } = vi.hoisted(() => ({
  getServerSessionMock: vi.fn(),
  getLocaleMock: vi.fn(),
}));

vi.mock('@/lib/db/server', () => ({ getServerSession: getServerSessionMock }));
vi.mock('@/i18n/request', () => ({ getLocale: getLocaleMock }));

import { proxyToFastapi, proxyToFastapiWithParams, proxyToFastapiWrapped, mapApiError } from './fastapi-proxy';
import { NotFoundError, ForbiddenError } from '@sprintable/core-storage';
import { LONG_ROUTES } from '@/lib/bff-route-timeouts';

// story #3786 후속(2026-09-10) — 이 파일의 다른 describe 블록들은 Accept-Language와
// 무관한 축을 검증하므로, 그 블록들에서 getLocale()이 매번 'en'을 주도록 파일 전역
// 기본값을 하나 둔다(개별 블록에서 따로 안 건드리면 이 값). 아래 전용 블록만 이
// 기본값을 재정의/실패시켜 실제 forwarding 로직을 검증한다.
beforeEach(() => {
  getLocaleMock.mockReset();
  getLocaleMock.mockResolvedValue('en');
});

// story #2488 — packages/storage-api/src/utils.ts와 완전 동일한 사본(중복 구현)이라
// 같은 회귀가드를 여기도 둔다(합치는 consolidation은 별개, PO 확定).
describe('fastapi-proxy — mapApiError code/status 보존 (story #2488)', () => {
  it('404 — NotFoundError instanceof 유지 + code/status 보존', () => {
    const err = mapApiError(404, { error: { code: 'STORY_NOT_FOUND', message: 'Story not found' } });
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.code).toBe('STORY_NOT_FOUND');
    expect(err.status).toBe(404);
  });

  it('403 — ForbiddenError instanceof 유지 + code/status 보존', () => {
    const err = mapApiError(403, { error: { code: 'FORBIDDEN', message: 'No access' } });
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.code).toBe('FORBIDDEN');
    expect(err.status).toBe(403);
  });

  it('그 외(422) — 이전엔 generic Error(message만)로 뭉갰다. 이제 code·status가 보존된다', () => {
    const err = mapApiError(422, { error: { code: 'SOME_CODE', message: 'x' } });
    expect(err.code).toBe('SOME_CODE');
    expect(err.status).toBe(422);
  });
});

describe('fastapi-proxy — X-Project-Id override passthrough (story 7d6b770b 회귀가드)', () => {
  beforeEach(() => {
    getServerSessionMock.mockReset();
    getServerSessionMock.mockResolvedValue({
      // JWT claim의 project_id는 'jwt-stale-proj'(과거 탭에서 발급) — 실제 요청은 다른
      // project로 override했다고 가정. 이 값이 절대 승리하면 안 된다(cross-project 오작동).
      access_token: 'token-1', org_id: 'org-1', project_id: 'jwt-stale-proj',
    });
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  it('X-Project-Id 헤더가 있으면 JWT claim project_id 무시하고 그대로 FastAPI에 전달', async () => {
    const request = new Request('http://localhost/api/retro-sessions/abc', {
      headers: { 'x-project-id': 'override-proj-live' },
    });

    await proxyToFastapi(request, '/api/v2/retros/abc');

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['x-project-id']).toBe('override-proj-live');
    // JWT의 stale project_id 값이 어디에도 섞여 나가면 안 됨.
    expect(Object.values(headers)).not.toContain('jwt-stale-proj');
  });

  it('proxyToFastapiWithParams도 동일하게 X-Project-Id를 그대로 전달', async () => {
    const request = new Request('http://localhost/api/retro-sessions/abc', {
      headers: { 'x-project-id': 'override-proj-live' },
    });

    await proxyToFastapiWithParams(request, '/api/v2/retros/[id]', { id: 'abc' });

    const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/v2/retros/abc');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-project-id']).toBe('override-proj-live');
  });

  it('X-Project-Id 헤더가 없으면 아예 안 실림(JWT project_id로 대체 주입되지 않음)', async () => {
    const request = new Request('http://localhost/api/retro-sessions/abc');

    await proxyToFastapi(request, '/api/v2/retros/abc');

    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['x-project-id']).toBeUndefined();
  });
});

// story #3778 최초본은 회고 내보내기 route 하나만 extraHeaders로 Accept-Language를
// opt-in 하는 구조였다. story #3786 후속(유나 실측·페드루 그라운딩 2026-09-10) —
// 그 opt-in 전제가 사고였다: 전역 forward 목록에 없어 BFF 경유 요청 484개 전부가
// getLocale()이 실제로 아는 앱 언어를 BE에 못 실었다(BE i18n 카탈로그 en이 웹앱
// 사용자에게 도달 0). 이제 공통 계층이 매 호출마다 getLocale()을 기본으로 싣고,
// extraHeaders는 라우트별 override 용도로만 남는다.
describe('fastapi-proxy — Accept-Language 공통층 기본 forwarding(story #3786 후속)', () => {
  beforeEach(() => {
    getServerSessionMock.mockReset();
    getServerSessionMock.mockResolvedValue({ access_token: 'token-1', org_id: 'org-1', project_id: 'proj-1' });
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  it('extraHeaders를 안 넘겨도 getLocale()의 값이 Accept-Language로 실린다(공통층 기본)', async () => {
    getLocaleMock.mockResolvedValue('en');
    const request = new Request('http://localhost/api/retro-sessions/abc/export');

    await proxyToFastapi(request, '/api/v2/retros/abc/export');

    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Accept-Language']).toBe('en');
  });

  it('ko 사용자는 ko가 실린다(getLocale()이 소스)', async () => {
    getLocaleMock.mockResolvedValue('ko');
    const request = new Request('http://localhost/api/gates/g1/toss');

    await proxyToFastapi(request, '/api/v2/gates/g1/toss');

    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Accept-Language']).toBe('ko');
  });

  it('extraHeaders로 명시 override하면 그 값이 getLocale() 기본값을 이긴다(라우트별 override 유지)', async () => {
    getLocaleMock.mockResolvedValue('en');
    const request = new Request('http://localhost/api/retro-sessions/abc/export');

    await proxyToFastapi(request, '/api/v2/retros/abc/export', { extraHeaders: { 'Accept-Language': 'ko' } });

    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Accept-Language']).toBe('ko');
  });

  it('getLocale()이 던지면(요청 스코프 밖 등) 원 요청의 Accept-Language 헤더로 폴백한다', async () => {
    getLocaleMock.mockRejectedValue(new Error('next/headers 요청 스코프 밖'));
    const request = new Request('http://localhost/api/me', { headers: { 'Accept-Language': 'ja' } });

    await proxyToFastapi(request, '/api/v2/me');

    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Accept-Language']).toBe('ja');
  });

  it('getLocale()이 던지고 원 요청에도 Accept-Language가 없으면 안 실린다(값을 지어내지 않는다)', async () => {
    getLocaleMock.mockRejectedValue(new Error('next/headers 요청 스코프 밖'));
    const request = new Request('http://localhost/api/me');

    await proxyToFastapi(request, '/api/v2/me');

    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Accept-Language']).toBeUndefined();
  });

  it('proxyToFastapiWithParams도 getLocale()을 기본으로 싣고 extraHeaders가 넘어오면 override한다', async () => {
    getLocaleMock.mockResolvedValue('en');
    const request = new Request('http://localhost/api/retro-sessions/abc/export');

    await proxyToFastapiWithParams(request, '/api/v2/retros/[id]/export', { id: 'abc' }, {
      extraHeaders: { 'Accept-Language': 'ko' },
    });

    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Accept-Language']).toBe('ko');
  });
});

// story #2190 — proxyToFastapi가 응답 헤더를 Content-Type 하나만 남기고 전부 버려서, board
// 분기(list_stories)가 X-Total-Count/X-Next-Cursor로만 내보내는 커서 페이지네이션 신호가
// 호출부(stories/backlog route)에 도달하기 前에 사라지던 결함의 회귀가드. 허용목록만 옮기고
// 절대 통째로 복사하지 않는다(Content-Length/Content-Encoding/Set-Cookie/Transfer-Encoding이
// 재구성된 응답과 어긋나거나 보안 표면이 되는 자리라 — 그래서 이 테스트가 "밖은 안 나간다"도 함께 고정한다).
describe('fastapi-proxy — 응답 헤더 allowlist forward(story #2190)', () => {
  beforeEach(() => {
    getServerSessionMock.mockReset();
    getServerSessionMock.mockResolvedValue({ access_token: 'token-1', org_id: 'org-1', project_id: 'proj-1' });
  });

  it('X-Total-Count·X-Next-Cursor는 응답에 그대로 실려 나온다', async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'x-total-count': '278', 'x-next-cursor': '2026-07-23T07:20:58.962535+00:00' },
    }));
    const request = new Request('http://localhost/api/stories/backlog?project_id=p1&status=backlog&limit=20');

    const res = await proxyToFastapi(request, '/api/v2/stories');

    expect(res.headers.get('x-total-count')).toBe('278');
    expect(res.headers.get('x-next-cursor')).toBe('2026-07-23T07:20:58.962535+00:00');
  });

  it('허용목록 밖 헤더(Set-Cookie 등)는 절대 안 나간다 — 통째로 복사가 아님을 고정', async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify([]), {
      status: 200,
      headers: {
        'set-cookie': 'session=leaked; HttpOnly',
        'content-encoding': 'gzip',
        'x-internal-debug': 'should-not-leak',
      },
    }));
    const request = new Request('http://localhost/api/stories/backlog?project_id=p1');

    const res = await proxyToFastapi(request, '/api/v2/stories');

    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(res.headers.get('x-internal-debug')).toBeNull();
  });

  it('두 헤더 다 없으면 응답 헤더도 Content-Type뿐(무회귀 — 기존 130+ 라우트 전제)', async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const request = new Request('http://localhost/api/me');

    const res = await proxyToFastapi(request, '/api/v2/me');

    expect(res.headers.get('x-total-count')).toBeNull();
    expect(res.headers.get('x-next-cursor')).toBeNull();
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  // story #3517(PO REQUIRED 1, 2026-09-05) — 429 COMMENT_REFRESH_RATE_LIMITED가
  // Retry-After 초를 들고 오는데 허용목록에 없어 조용히 버려지던 결함의 회귀가드.
  // proxyToFastapiWithParams를 mock한 route 테스트로는 이 프록시 통과 자체를 못
  // 재므로, 여기서 실물 fetch stub으로 proxyToFastapi를 직접 검증한다.
  it('Retry-After는 429 응답에 그대로 실려 나온다(comments/refresh route가 이 값을 읽는다)', async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ detail: { code: 'COMMENT_REFRESH_RATE_LIMITED', message: 'x' } }), {
      status: 429,
      headers: { 'retry-after': '60' },
    }));
    const request = new Request('http://localhost/api/organizations/org-1/publications/pub-1/comments/refresh', { method: 'POST' });

    const res = await proxyToFastapi(request, '/api/v2/organizations/org-1/publications/pub-1/comments/refresh');

    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  });

  it('Retry-After가 없으면(429인데 헤더 자체가 없는 응답) null — 초를 지어내지 않는다', async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ detail: { code: 'COMMENT_REFRESH_RATE_LIMITED', message: 'x' } }), {
      status: 429,
    }));
    const request = new Request('http://localhost/api/organizations/org-1/publications/pub-1/comments/refresh', { method: 'POST' });

    const res = await proxyToFastapi(request, '/api/v2/organizations/org-1/publications/pub-1/comments/refresh');

    expect(res.headers.get('retry-after')).toBeNull();
  });
});

// story #2349 라이브 검증(미르코, 2026-08-03) 실측 — DELETE /api/user-blocks/{id}가 매번 500을
// 냈다(빈 목록 API로는 실제로 지워진 것을 확認했으니 BE는 성공했다). 근본원인: BE가 spec대로
// 204+빈 바디를 내는데, 이 프록시가 `new Response(resBody, {status:204})`로 재구성할 때
// resBody가 null이 아니라 빈 문자열이라 Node/undici가 "Invalid response status code 204"로
// 던졌다 — 사용자는 실패로 보지만 서버 쪽 작업은 이미 끝난 상태(차단은 풀렸는데 에러 토스트).
describe('fastapi-proxy — null-body status(204 등) 재구성이 안 던진다(story #2349 회귀가드)', () => {
  beforeEach(() => {
    getServerSessionMock.mockReset();
    getServerSessionMock.mockResolvedValue({ access_token: 'token-1', org_id: 'org-1', project_id: 'proj-1' });
  });

  it('BE가 204(spec대로 빈 바디)를 내도 던지지 않고 그대로 204를 돌려준다', async () => {
    global.fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const request = new Request('http://localhost/api/user-blocks/member-1', { method: 'DELETE' });

    const res = await proxyToFastapi(request, '/api/v2/user-blocks/member-1');

    expect(res.status).toBe(204);
  });

  it('proxyToFastapiWrapped도 204를 그대로 통과시킨다(안 던짐)', async () => {
    global.fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const request = new Request('http://localhost/api/user-blocks/member-1', { method: 'DELETE' });

    const res = await proxyToFastapiWrapped(request, '/api/v2/user-blocks/member-1');

    expect(res.status).toBe(204);
  });

  it('200(본문 있음)은 여전히 그대로 통과한다(회귀 없음 — null-body 처리가 일반 응답을 안 건드림)', async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const request = new Request('http://localhost/api/user-blocks', { method: 'POST', body: '{}' });

    const res = await proxyToFastapi(request, '/api/v2/user-blocks');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

// story #2975(페드루 PO QA 필수 축 지정, 2026-08-24) — gates.py transition_gate_endpoint가 이
// 엔드포인트 처음으로 409에 dict detail({code, message, current_head_sha})을 내보낸다. FE
// (gates/[id]/page.tsx)는 body.error.code로 재조회 여부를 가른다 — 이 프록시가 res.text()로
// 읽어 새 Response로 재구성하는 자리(res.json()이 아니라 텍스트 그대로)라 필드가 안 사라지는
// 것은 코드상 자명해 보이지만, 실제로 실물 경계(mock fetch 응답 → proxyToFastapi 재구성 →
// 최종 Response.json())를 왕복시켜 증명한다 — "코드를 읽고 될 것 같다"와 "실제로 됨"은 다르다.
describe('fastapi-proxy — dict-detail 409(error.code) passthrough(story #2975)', () => {
  beforeEach(() => {
    getServerSessionMock.mockReset();
    getServerSessionMock.mockResolvedValue({ access_token: 'token-1', org_id: 'org-1', project_id: 'proj-1' });
  });

  it('BE의 409 error.code/current_head_sha가 프록시 재구성을 거쳐도 그대로 살아남는다', async () => {
    global.fetch = vi.fn(async () => new Response(
      JSON.stringify({
        data: null,
        error: {
          code: 'gate_head_changed',
          message: '게이트 대상 커밋이 승인 확인 이후 변경되었습니다. 최신 내용을 다시 확인한 뒤 승인해주세요.',
          current_head_sha: 'sha-race-landed',
        },
        meta: null,
      }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    ));
    const request = new Request('http://localhost/api/gates/gate-1/transition', {
      method: 'POST', body: JSON.stringify({ status: 'approved', reviewed_head_sha: 'sha-reviewed' }),
    });

    const res = await proxyToFastapi(request, '/api/v2/gates/gate-1/transition');

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; message: string; current_head_sha: string } };
    expect(body.error.code).toBe('gate_head_changed');
    expect(body.error.current_head_sha).toBe('sha-race-landed');
  });
});

// story #3644(3632 후속, 「봉투가 사라지는」 자리 전수·PO 決 2026-09-07) — grep 실측:
// `if (!_r.ok) return _r` 형이 244개 라우트 파일에 290곳. 유나 v3.1 목록의 "BFF 10곳"은
// 이 공유 프록시를 통해 훨씬 넓은 범위(244+)와 같은 병을 앓는 최소치였다 — 라우트마다
// 고치는 대신 이 헬퍼 한 자리에서 막아 소비 라우트 전부가 물려받는다.
describe('fastapi-proxy — 봉투가 사라지는 자리 전수 fix(story #3644)', () => {
  beforeEach(() => {
    getServerSessionMock.mockReset();
    getServerSessionMock.mockResolvedValue({ access_token: 'token-1', org_id: 'org-1', project_id: 'proj-1' });
  });

  // 표본 1 — 502 HTML: CF가 origin 502/504를 자기 HTML 오류 페이지로 바꿔치는 자리
  // (story #3632 그라운딩). 상류 status(502)는 보존하되, 파싱 안 되는 본문은 새
  // 봉투(UPSTREAM_NON_JSON)로 감싼다 — 화면이 봉투 없이 raw HTML을 받는 사고를 막는다.
  it('상류가 502+비-JSON(HTML) 본문을 내면 UPSTREAM_NON_JSON 봉투로 감싸고 상류 status(502)는 보존한다', async () => {
    global.fetch = vi.fn(async () => new Response(
      '<html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>',
      { status: 502, headers: { 'content-type': 'text/html' } },
    ));
    const request = new Request('http://localhost/api/organizations/org-1/publications/pub-1/comments/refresh', { method: 'POST' });

    const res = await proxyToFastapi(request, '/api/v2/organizations/org-1/publications/pub-1/comments/refresh');

    expect(res.status).toBe(502);
    const body = (await res.json()) as { data: null; error: { code: string; message: string } };
    expect(body.data).toBeNull();
    expect(body.error.code).toBe('UPSTREAM_NON_JSON');
    expect(body.error.message.length).toBeGreaterThan(0);
  });

  // story #3998 CHANGES(카디르 codex 발견, 2026-09-07) — 3516이 한 번 고쳤던
  // Retry-After 소실이 UPSTREAM_NON_JSON 분기에서 재발했다(resHeaders는 계산되지만
  // apiError() 호출에 안 실려 버려짐). CF 429 HTML 오류 페이지도 Retry-After를
  // 실어 보낼 수 있다 — 그 값이 이 봉투에도 보존돼야 한다.
  it('상류가 429+비-JSON(HTML) 본문+Retry-After를 내면 UPSTREAM_NON_JSON 봉투에도 Retry-After가 보존된다', async () => {
    global.fetch = vi.fn(async () => new Response(
      '<html><body>rate limited</body></html>',
      { status: 429, headers: { 'content-type': 'text/html', 'retry-after': '30' } },
    ));
    const request = new Request('http://localhost/api/organizations/org-1/publications/pub-1/comments/refresh', { method: 'POST' });

    const res = await proxyToFastapi(request, '/api/v2/organizations/org-1/publications/pub-1/comments/refresh');

    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
    const body = (await res.json()) as { data: null; error: { code: string } };
    expect(body.error.code).toBe('UPSTREAM_NON_JSON');
  });

  // 표본 2 — 503 JSON 봉투: BE 전역 핸들러가 이미 만든 정상 JSON 오류 봉투는 파싱이
  // 성공하니 그대로 통과(옳음 5 BFF 라우트 무변경 — 이 헬퍼가 재해석하지 않는다).
  it('상류가 503+정상 JSON 오류 봉투를 내면 그대로 통과한다(재해석 0)', async () => {
    global.fetch = vi.fn(async () => new Response(
      JSON.stringify({ data: null, error: { code: 'CHANNEL_PUBLISH_PROVIDER_ERROR', message: '일시적으로 발행할 수 없습니다.' }, meta: null }),
      { status: 503, headers: { 'content-type': 'application/json' } },
    ));
    const request = new Request('http://localhost/api/organizations/org-1/channel-posts/drafts/d1/publish', { method: 'POST' });

    const res = await proxyToFastapi(request, '/api/v2/organizations/org-1/channel-posts/drafts/d1/publish');

    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('CHANNEL_PUBLISH_PROVIDER_ERROR');
  });

  // 표본 3 — fetch 자체가 던짐(DNS·connection refused·abort): 어느 라우트도 이 아래
  // 코드를 못 받는다 — 헬퍼 안에서 즉시 막는다. status=503(502 아님, PO 決) — CF가
  // origin 502/504 본문을 HTML로 바꿔치는 자리와 같은 "진짜 상류 실패" 분류.
  it('fetch 자체가 던지면(네트워크 불능) UPSTREAM_UNREACHABLE 503을 반환한다', async () => {
    global.fetch = vi.fn(async () => { throw new Error('fetch failed: ECONNREFUSED'); });
    const request = new Request('http://localhost/api/me');

    const res = await proxyToFastapi(request, '/api/v2/me');

    expect(res.status).toBe(503);
    const body = (await res.json()) as { data: null; error: { code: string } };
    expect(body.data).toBeNull();
    expect(body.error.code).toBe('UPSTREAM_UNREACHABLE');
  });

  it('proxyToFastapiWrapped도 UPSTREAM_NON_JSON 봉투를 그대로 통과시킨다(재파싱 0)', async () => {
    global.fetch = vi.fn(async () => new Response('<html>gateway error</html>', { status: 502, headers: { 'content-type': 'text/html' } }));
    const request = new Request('http://localhost/api/me');

    const res = await proxyToFastapiWrapped(request, '/api/v2/me');

    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UPSTREAM_NON_JSON');
  });
});

// story #4320 — 백엔드 fetch에 signal · 시간 제한이 없어, 브라우저가 끊어도 BFF → 백엔드 호출이 살아 있고 백엔드가 멈추면 BFF 요청이
// 백엔드가 답할 때까지 붙잡혔다(이 블록의 «멈춘 백엔드» fetch는 signal이 끊기지 않으면 영영 안 끝난다 — 예전 코드면 테스트가 시간 초과).
describe('fastapi-proxy — 백엔드 fetch 취소 · 시간 제한(story #4320)', () => {
  /** signal이 끊길 때까지 안 끝나는 백엔드(멈춘 상류). 끊기면 fetch처럼 그 이유로 reject. */
  const hangingBackend = () => vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
    const s = init?.signal;
    if (!s) return; // signal이 없으면 영원히 대기 — 예전 모양.
    if (s.aborted) { reject(s.reason); return; }
    s.addEventListener('abort', () => reject(s.reason), { once: true });
  }));

  beforeEach(() => {
    getServerSessionMock.mockResolvedValue({ access_token: 'token-1', org_id: 'org-1' });
  });

  it('⭐백엔드가 멈추면 제한 시간에 끊고 503 UPSTREAM_TIMEOUT(연결 실패 UPSTREAM_UNREACHABLE과 다른 코드)', async () => {
    global.fetch = hangingBackend() as unknown as typeof fetch;
    const res = await proxyToFastapi(new Request('http://localhost/api/x'), '/api/v2/x', { timeoutMs: 30 });
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe('UPSTREAM_TIMEOUT');
  });

  it('⭐원 요청이 끊기면(브라우저 4310 시간 초과 · 탭 닫기) 그 취소가 백엔드 fetch까지 간다', async () => {
    const backend = hangingBackend();
    global.fetch = backend as unknown as typeof fetch;
    const controller = new AbortController();
    const pending = proxyToFastapi(new Request('http://localhost/api/x', { signal: controller.signal }), '/api/v2/x', { timeoutMs: 60_000 });
    await vi.waitFor(() => expect(backend).toHaveBeenCalledTimes(1));
    const signal = (backend.mock.calls[0]![1] as RequestInit).signal!;
    expect(signal.aborted).toBe(false);
    controller.abort();
    const res = await pending;
    expect(signal.aborted).toBe(true);
    expect(res.status).toBe(499);
    expect((await res.json()).error.code).toBe('CLIENT_CLOSED_REQUEST');
  });

  it('기본 제한은 4310 브라우저 쪽과 같은 30초 · 라우트 옵션으로 늘린다(변환 계열 — 표 한 곳 · 프런트 한도 안 천장)', async () => {
    const { BFF_BACKEND_TIMEOUT_MS, BFF_BACKEND_CONVERT_TIMEOUT_MS } = await import('./backend-signal');
    const { FETCH_WITH_AUTH_DEFAULT_TIMEOUT_MS } = await import('./db/client');
    expect(BFF_BACKEND_TIMEOUT_MS).toBe(FETCH_WITH_AUTH_DEFAULT_TIMEOUT_MS);
    // story #4320(까디르 QA ①) — 예전 130초는 프런트 Cloud Run 60초에서 실제로 잘리던 잠복 — 표의 천장 안(55초).
    expect(BFF_BACKEND_CONVERT_TIMEOUT_MS).toBe(LONG_ROUTES.attachmentConvert.bffMs);
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    global.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    await proxyToFastapi(new Request('http://localhost/api/x'), '/api/v2/x');
    await proxyToFastapi(new Request('http://localhost/api/x'), '/api/v2/x', { timeoutMs: BFF_BACKEND_CONVERT_TIMEOUT_MS });
    expect(timeoutSpy.mock.calls.map((c) => c[0])).toEqual([30_000, LONG_ROUTES.attachmentConvert.bffMs]);
    timeoutSpy.mockRestore();
  });

  it('연결 실패(시간 초과 · 취소 아님)는 그대로 UPSTREAM_UNREACHABLE', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    const res = await proxyToFastapi(new Request('http://localhost/api/x'), '/api/v2/x');
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe('UPSTREAM_UNREACHABLE');
  });

  // story #5223 — 503만으로는 «끊김»과 «꺼짐»을 가를 수 없었다. 로그 한 줄에 코드만 남고, 주소 · 문장 · id · 토큰은 안 남는다.
  describe('UPSTREAM_UNREACHABLE의 까닭 로그', () => {
    const failWith = (cause: unknown) => { global.fetch = vi.fn(async () => { throw new TypeError('fetch failed', { cause }); }) as unknown as typeof fetch; };
    const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('bff_upstream_unreachable'));

    it.each([
      ['ECONNRESET', Object.assign(new Error('read ECONNRESET 10.0.0.9:8000'), { code: 'ECONNRESET' })],
      ['UND_ERR_SOCKET', Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })],
      ['ECONNREFUSED', Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' })],
      ['UNKNOWN', Object.assign(new Error('x'), { code: 'secret value http://10.0.0.9' })],
      ['UNKNOWN', undefined],
    ])('%s', async (code, cause) => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      failWith(cause);
      const id = '732cd02d-6b24-43d6-a1e9-520940e413c3';
      const res = await proxyToFastapi(new Request(`http://localhost/api/agents/${id}?q=private`, { method: 'POST', body: '{"name":"private"}' }), `/api/v2/agents/${id}`);
      const got = lines(spy);
      spy.mockRestore();
      expect(res.status).toBe(503);
      expect(got.map((l) => JSON.parse(l))).toEqual([{ message: 'bff_upstream_unreachable', code, phase: 'request', method: 'POST', kind: 'v2/agents/+1' }]);
    });

    it('본문을 읽다 끊기면 phase=body', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const cut = new ReadableStream({ start(c) { c.error(Object.assign(new Error('terminated'), { cause: { code: 'UND_ERR_SOCKET' } })); } });
      global.fetch = vi.fn(async () => new Response(cut, { status: 200 })) as unknown as typeof fetch;
      const res = await proxyToFastapi(new Request('http://localhost/api/x'), '/api/v2/me');
      const got = lines(spy);
      spy.mockRestore();
      expect(res.status).toBe(503);
      expect(got.map((l) => JSON.parse(l))).toEqual([{ message: 'bff_upstream_unreachable', code: 'UND_ERR_SOCKET', phase: 'body', method: 'GET', kind: 'v2/me' }]);
    });

    it('시간 초과 · 브라우저가 끊음은 이 줄을 남기지 않는다', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      global.fetch = hangingBackend() as unknown as typeof fetch;
      await proxyToFastapi(new Request('http://localhost/api/x'), '/api/v2/x', { timeoutMs: 20 });
      await proxyToFastapi(new Request('http://localhost/api/x', { signal: AbortSignal.abort() }), '/api/v2/x');
      const got = lines(spy);
      spy.mockRestore();
      expect(got).toEqual([]);
    });
  });

  it('WithParams · Wrapped도 같은 길을 탄다(한 fetch 자리)', async () => {
    global.fetch = hangingBackend() as unknown as typeof fetch;
    const a = await proxyToFastapiWithParams(new Request('http://localhost/api/x'), '/api/v2/x/[id]', { id: '1' }, { timeoutMs: 20 });
    const b = await proxyToFastapiWrapped(new Request('http://localhost/api/x'), '/api/v2/x', { timeoutMs: 20 });
    expect([a.status, b.status]).toEqual([503, 503]);
  });
});

describe('fastapi-proxy — the caller real IP reaches FastAPI (story #4397)', () => {
  beforeEach(() => {
    getServerSessionMock.mockReset();
    getServerSessionMock.mockResolvedValue(null); // the session-less push unregister call
    global.fetch = vi.fn(async () => new Response(null, { status: 204 }));
  });

  it('forwards cf-connecting-ip (per-IP caps key on it behind Cloudflare)', async () => {
    const request = new Request('http://localhost/api/push/devices/unregister', {
      method: 'POST', body: '{}', headers: { 'cf-connecting-ip': '203.0.113.5', 'x-forwarded-for': '203.0.113.5, 10.0.0.1' },
    });
    const res = await proxyToFastapi(request, '/api/v2/push/devices/unregister', { public: true });
    expect(res.status).toBe(204); // reached FastAPI without a session
    const [, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['cf-connecting-ip']).toBe('203.0.113.5');
    expect(headers['x-forwarded-for']).toBe('203.0.113.5, 10.0.0.1');
  });
});
