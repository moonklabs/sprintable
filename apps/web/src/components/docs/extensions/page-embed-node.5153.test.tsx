// @vitest-environment jsdom
/**
 * [SID:5153] 문서 임베드의 미리보기 요청은 `q` 하나만 보낸다. 예전엔 `currentDocId`를 같이 보냈지만 서버(`get_doc_preview`)는 `q`만 읽는 죽은 값이었고,
 * 둘째 컴퓨터의 허용표는 미리보기 줄에서 `q` 밖의 키를 거절하므로 그 값 때문에 임베드가 안 열렸다. 자기 임베드 막기는 화면 안(isSelfEmbed)이 그대로 한다.
 * 틀은 page-embed-node.4378.test.tsx와 같다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../../messages/ko.json';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: fetchMock }));
vi.mock('@tiptap/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tiptap/react')>()),
  NodeViewWrapper: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
}));

const { PageEmbedView } = await import('./page-embed-node');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const docs = koMessages.docs as unknown as Record<string, string>;
type Attrs = { docId: string | null; title: string | null; icon: string | null; slug: string | null };
const CURRENT = 'doc-current';

let container: HTMLDivElement;
let root: Root;
const updates: Partial<Attrs>[] = [];
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock.mockReset();
  updates.length = 0;
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

const ok = (data: Record<string, unknown>) => ({ ok: true, status: 200, json: async () => ({ data }) });
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };

async function mount() {
  function Host() {
    const [attrs, setAttrs] = useState<Attrs>({ docId: null, title: null, icon: null, slug: null });
    const updateAttributes = (next: Partial<Attrs>) => { updates.push(next); setAttrs((a) => ({ ...a, ...next })); };
    const props = { node: { attrs }, updateAttributes, extension: { options: { currentDocId: CURRENT } } } as unknown as Parameters<typeof PageEmbedView>[0];
    return (
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <PageEmbedView {...props} />
      </NextIntlClientProvider>
    );
  }
  await act(async () => { root.render(<Host />); });
  await settle();
}
const input = () => container.querySelector<HTMLInputElement>(`input[placeholder="${docs.pageEmbedPlaceholder}"]`);
const alert = () => container.querySelector<HTMLElement>('[role="alert"]');
async function submit(value: string) {
  const el = input()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await act(async () => { button.focus(); button.click(); });
  await settle();
}

describe('[SID:5153] 미리보기 요청 = q 하나', () => {
  it('입력칸 제출: 요청 주소는 `/api/docs/preview?q=<값>` 하나 — currentDocId 없음(편집기가 문서에 묶여 있어도)', async () => {
    fetchMock.mockImplementation(async () => ok({ id: 'doc-b', title: 'B', icon: null, slug: 'b' }));
    await mount();
    await submit('b');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toBe('/api/docs/preview?q=b');
    expect(url).not.toContain('currentDocId');
    expect(new URL(url, 'http://x').searchParams.getAll('q')).toEqual(['b']);
    expect([...new URL(url, 'http://x').searchParams.keys()]).toEqual(['q']);
  });

  it.each([
    ['slug', 'current-doc'],
    ['id', CURRENT],
  ])('자기 문서 %s(%s)는 여전히 막힌다 — 조회 결과 id로 «자기 자신» 문구 · 속성 쓰기 0 · 그래도 요청은 q 하나', async (_kind, value) => {
    fetchMock.mockImplementation(async () => ok({ id: CURRENT, title: '지금 문서', icon: null, slug: 'current-doc' }));
    await mount();
    await submit(value);
    expect(alert()?.textContent).toBe(docs.pageEmbedSelf);
    expect(updates).toEqual([]);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`/api/docs/preview?q=${value}`);
  });

  it('저장된 자기 임베드는 조회 없이 막힌다(요청 0)', async () => {
    fetchMock.mockImplementation(async () => ok({ id: CURRENT, title: 'x', icon: null, slug: 'x' }));
    function Host() {
      const props = { node: { attrs: { docId: CURRENT, title: null, icon: null, slug: null } }, updateAttributes: () => {}, extension: { options: { currentDocId: CURRENT } } } as unknown as Parameters<typeof PageEmbedView>[0];
      return (
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <PageEmbedView {...props} />
        </NextIntlClientProvider>
      );
    }
    await act(async () => { root.render(<Host />); });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="page-embed-circular"]')).not.toBeNull();
  });
});
