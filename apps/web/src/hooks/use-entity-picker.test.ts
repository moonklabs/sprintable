// @vitest-environment jsdom
/**
 * story #2263 BE 계약②(PR#2615) — `/api/v2/entities/search`가 flat list에서 `{data, types}`로
 * 바뀐 뒤, Next.js route(apiSuccess)의 이중 wrap을 뚫고 실제 배열을 뽑아내는지 고정한다.
 * ⛔이 테스트가 없던 채로 PR#2615가 merge됐으면 검색 결과가 조용히 0건이 되는 회귀가 났다.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { parseEntitySearchResults, useEntityPicker } from './use-entity-picker';

const item = { entity_type: 'story', entity_id: 's1', title: 'S1', status: null };

describe('parseEntitySearchResults', () => {
  it('과거 형태: Next.js가 flat list를 한 겹만 감싼 {data: [...]}에서 배열을 뽑는다', () => {
    expect(parseEntitySearchResults({ data: [item], error: null, meta: null })).toEqual([item]);
  });

  it('⭐현재 형태(PR#2615): FastAPI가 {data,types}로 바뀐 뒤 Next.js가 또 감싼 이중 wrap을 뚫는다', () => {
    const json = { data: { data: [item], types: { story: { shown: 1, total: 1 } } }, error: null, meta: null };
    expect(parseEntitySearchResults(json)).toEqual([item]);
  });

  it('방어적: json 자체가 이미 flat array인 경우도 받는다', () => {
    expect(parseEntitySearchResults([item])).toEqual([item]);
  });

  it('방어적: 알 수 없는 모양은 빈 배열로 떨어진다(throw 0)', () => {
    expect(parseEntitySearchResults(null)).toEqual([]);
    expect(parseEntitySearchResults(undefined)).toEqual([]);
    expect(parseEntitySearchResults({})).toEqual([]);
    expect(parseEntitySearchResults({ data: { types: {} } })).toEqual([]);
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useEntityPicker — a failing search (story 5228)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('⭐a search that answers a refusal clears the rows of the earlier query (no stale row stays selectable) — even when the body of the refusal looks like a list', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => (n++ === 0 ? new Response(JSON.stringify({ data: [item] })) : new Response(JSON.stringify({ data: [item] }), { status: 500 }))));
    let latest!: ReturnType<typeof useEntityPicker>;
    const Probe = () => { const picker = useEntityPicker('p1'); useEffect(() => { latest = picker; }); return null; }; // (kept after the commit, not written during the render)
    const root = createRoot(document.createElement('div'));
    const until = async (cond: () => boolean) => { const end = Date.now() + 5000; while (!cond() && Date.now() < end) await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); };
    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { latest.setEntityQuery('a'); });
    await until(() => latest.entityResults.length === 1);
    expect(latest.entityResults.length).toBe(1);
    await act(async () => { latest.setEntityQuery('ab'); });
    await until(() => latest.entityResults.length === 0); // (a bounded poll on the state itself, not a fixed wait)
    expect(n).toBe(2);
    expect(latest.entityResults.length).toBe(0);
    expect(latest.entityNotice).toBeNull(); // (the entities' picker has no notice line — only the documents' one)
    await act(async () => { root.unmount(); });
  }, 12_000);
});
