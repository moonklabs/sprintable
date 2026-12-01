// @vitest-environment jsdom
//
// story 5073 — a right-click ON a picture of a message adds «이미지 복사» · «이미지 저장…» (of THAT picture) at the top of the message menu; a right-click on the text does not. The page's own
// menu wins over the browser's (the row cancels the event), so without this a picture had no copy at all.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatBubble } from './chat-bubble';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'member-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }),
}));
// eslint-disable-next-line @next/next/no-img-element
vi.mock('next/image', () => ({ default: ({ src, alt }: { src?: string; alt?: string }) => <img src={src} alt={alt} /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: { url: 'https://bucket/signed' } }) })));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const msg = (): ChatMessage => ({
  id: 'm1', memo_id: 'conv-1', created_by: 's1', sender_name: '에이전트', sender_type: 'agent', sender_avatar_url: null, sender_runtime_type: null,
  content: '그림을 보냅니다', created_at: '2026-11-30T01:00:00.000Z',
  attachments: [{ url: 'one.png', name: '첫째.png', content_type: 'image/png' }, { url: 'two.png', name: '둘째.png', content_type: 'image/png' }],
} as ChatMessage);

async function render() {
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatBubble message={msg()} isMine={false} isGrouped={false} /></NextIntlClientProvider>);
  });
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
}
const rightClick = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 })); }); };
const items = () => Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);

describe('ChatBubble — story 5073 right-click on a picture', () => {
  it('⭐every state of the picture frame names its picture (stored link · name) — a right-click knows WHICH picture', async () => {
    await render();
    const frames = Array.from(container.querySelectorAll<HTMLElement>('[data-attachment-image]'));
    expect(frames.map((f) => f.dataset.storedUrl)).toEqual(['one.png', 'two.png']);
    expect(frames.map((f) => f.dataset.name)).toEqual(['첫째.png', '둘째.png']);
  });
  it('⭐a right-click on a picture: the menu leads with «이미지 복사» · «이미지 저장…»; on the text there are none', async () => {
    await render();
    const frame = container.querySelector('[data-attachment-image]')!;
    await rightClick(frame);
    expect(items().slice(0, 2)).toEqual(['이미지 복사', '이미지 저장…']);
    expect(items()).toContain('답글 달기');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    await rightClick(container.querySelector('[data-testid="chat-bubble-text"]')!);
    expect(items(), 'no picture items on the text').not.toContain('이미지 복사');
    expect(items().length, 'the message menu itself still opens').toBeGreaterThan(0);
  });
});
