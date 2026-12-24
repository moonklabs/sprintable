// @vitest-environment jsdom
/**
 * story 5228 (PR 3) — the picture / file blocks of a document drawn in the second computer's window: the address of a stored picture / file is NOT asked there
 * (`/api/attachments/sign` is no row of its table — a refusal would hold the whole screen), the block says «본체에서 보세요» and stays in the document; on the main computer the same block still asks.
 */
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNodeViewProps } from '@tiptap/react';
import ko from '../../../../messages/ko.json';
import { ToastProvider, useToast } from '@/components/ui/toast';
import { ChatOnlyScreenProvider } from '@/lib/chat-only-screen';
import { ImageView } from './image-node';
import { FileAttachmentView } from './file-node';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const props = (attrs: Record<string, unknown>) => ({ node: { attrs, textContent: '' }, updateAttributes: () => {}, selected: false }) as unknown as ReactNodeViewProps;
const IMAGE = props({ assetId: 'a1b2c3d4-0000-4000-8000-0000000000aa', src: null, alt: '화면', filename: 'shot.png', size: 1024, uploading: false, uploadError: false });
const FILE = props({ assetId: 'a1b2c3d4-0000-4000-8000-000000000001', filename: 'report.pdf', size: 2048, mimeType: 'application/pdf', data: '', uploading: false, uploadError: false });

let container: HTMLDivElement;
let root: Root;
let asked: string[];
const said: string[] = [];
function ToastLog() { const { toasts } = useToast(); useEffect(() => { said.length = 0; for (const t of toasts) said.push(String(t.title)); }); return null; }
beforeEach(() => {
  asked = [];
  vi.spyOn(window, 'open').mockReturnValue(null);
  vi.stubGlobal('fetch', vi.fn(async (u: string) => { asked.push(String(u)); return new Response(JSON.stringify({ data: { url: 'https://files.invalid/x' } }), { status: 200 }); }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const draw = async (node: React.ReactNode, connected: boolean) => {
  const inner = connected ? <ChatOnlyScreenProvider>{node}</ChatOnlyScreenProvider> : node;
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ToastProvider><ToastLog />{inner}</ToastProvider></NextIntlClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

describe('picture and file blocks in the connected window', () => {
  it('⭐a stored picture asks for nothing and says «본체에서 보세요» (on the main computer the same block asks for its address)', async () => {
    await draw(<ImageView {...IMAGE} />, true);
    expect(asked).toEqual([]);
    expect(container.querySelector('[data-testid="doc-image-on-main-computer"]')?.textContent).toContain('본체에서 보세요');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await draw(<ImageView {...IMAGE} />, false);
    expect(asked.some((u) => u.startsWith('/api/attachments/sign'))).toBe(true);
    expect(container.querySelector('[data-testid="doc-image-on-main-computer"]')).toBeNull();
  });

  it('⭐a stored file asks for nothing when pressed: it says «본체에서 보세요» (on the main computer the same press asks for its address)', async () => {
    await draw(<FileAttachmentView {...FILE} />, true);
    const press = async () => { await act(async () => { (container.querySelector('button[aria-label="파일 다운로드"]') as HTMLElement).click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
    await press();
    expect(asked).toEqual([]);
    expect(said).toEqual(['본체에서 보세요']);
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await draw(<FileAttachmentView {...FILE} />, false);
    await press();
    expect(asked.some((u) => u.startsWith('/api/attachments/sign'))).toBe(true);
  });
});
