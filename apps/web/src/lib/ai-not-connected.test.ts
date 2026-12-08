import { describe, expect, it, vi } from 'vitest';
import { AI_NOT_CONNECTED_CODE, isAiNotConnected } from './ai-not-connected';

const res = (body: unknown, status = 503) => new Response(JSON.stringify(body), { status });

describe('isAiNotConnected (story 5164)', () => {
  it('reads the code from the BFF envelope, a raw FastAPI body, and leaves the body readable', async () => {
    const a = res({ error: { code: AI_NOT_CONNECTED_CODE, message: 'x' } });
    expect(await isAiNotConnected(a)).toBe(true);
    expect((await a.json()).error.code).toBe('AI_NOT_CONNECTED'); // a clone was read — the caller can still read the body
    expect(await isAiNotConnected(res({ detail: { code: AI_NOT_CONNECTED_CODE } }))).toBe(true);
  });

  it('is false for any other failure, an ok response, and a body that is not JSON', async () => {
    expect(await isAiNotConnected(res({ error: { code: 'EMBED_UNAVAILABLE' } }))).toBe(false);
    expect(await isAiNotConnected(res({}, 500))).toBe(false);
    expect(await isAiNotConnected(new Response('{"error":{"code":"AI_NOT_CONNECTED"}}', { status: 200 }))).toBe(false);
    expect(await isAiNotConnected(new Response('not json', { status: 503 }))).toBe(false);
  });
});

describe('requestRetroSynthesis (story 5164)', () => {
  it('answers AI_NOT_CONNECTED at once for that refusal (no job is waited for) and null for another failure', async () => {
    vi.resetModules();
    const fetchWithAuth = vi.fn();
    vi.doMock('@/lib/db/client', () => ({ fetchWithAuth: (...a: unknown[]) => fetchWithAuth(...a) }));
    const { requestRetroSynthesis } = await import('./retro-synthesis-request');
    fetchWithAuth.mockResolvedValueOnce(res({ error: { code: AI_NOT_CONNECTED_CODE } }));
    expect(await requestRetroSynthesis({ sessionId: 's', projectId: 'p', orgId: 'o' })).toBe(AI_NOT_CONNECTED_CODE);
    fetchWithAuth.mockResolvedValueOnce(res({ error: { code: 'SOMETHING_ELSE' } }, 502));
    expect(await requestRetroSynthesis({ sessionId: 's', projectId: 'p', orgId: 'o' })).toBeNull();
  });
});
