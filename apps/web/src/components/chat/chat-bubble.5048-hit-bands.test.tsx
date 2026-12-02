// @vitest-environment jsdom
//
// story 5048 T0 AC4 · Two-Pass 2차 고침 — 폰(390)의 누르는 곳이 44 아래로 읽혔다: 「⋯」 메시지 메뉴 단추(32) · 상대 아바타(28 · 상대 프로필을 여는 누름). 눈에 보이는 크기는 그대로 두고
// 누름 «영역»만 넓힌다 — 단추 · 아바타 안에 투명한 띠(`aria-hidden`)를 두어 띠를 누르면 곧 그 단추를 누른 것이다(story #4888 활성화 칩과 같은 꼴). jsdom은 배치가 없어 «띠가 있고 · 몇 px 나가는가 · 누구 것인가»를 지킨다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatBubble } from './chat-bubble';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'member-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }) }));
vi.mock('next/image', () => ({ default: ({ src, alt }: { src?: string; alt?: string }) => <img src={src} alt={alt} /> })); // eslint-disable-line @next/next/no-img-element
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

let container: HTMLDivElement;
let root: Root;
const message = (): ChatMessage => ({ id: 'm5048', memo_id: 'conv-1', created_by: 'member-2', sender_name: '친절', sender_type: 'human', sender_avatar_url: null, sender_runtime_type: null, content: 'hello', attachments: [], created_at: '2026-07-20T00:00:00.000Z' });
async function render(isMine: boolean) {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatBubble message={message()} isMine={isMine} onOpenThread={() => {}} /></NextIntlClientProvider>); });
}
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) }))); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

describe('[SID:5070] 폰에서 보낸 사람 이름 · «N개의 답글»', () => {
  it('⭐상대 이름은 터치에서 따로 누르는 곳이 아니다(`touch:pointer-events-none` — 옆 아바타(44 띠)가 같은 프로필을 연다) · 키보드 · 마우스 · 화면 읽기에는 그대로(role · tabIndex)', async () => {
    await render(false);
    const avatar = q('chat-bubble-avatar-hit')!; // the avatar's own band carries the touch press for the same profile
    expect(avatar).not.toBeNull(); expect(avatar.className).toContain('touch:block');
    const nameBtn = Array.from(container.querySelectorAll('[role="button"]')).find((el) => el.textContent === '친절' && el !== avatar.parentElement) as HTMLElement | undefined;
    expect(nameBtn, 'the name is still a button for a mouse / keyboard / screen reader').toBeDefined();
    expect(nameBtn!.className).toContain('touch:pointer-events-none');
    expect(nameBtn!.getAttribute('tabindex')).toBe('0');
    expect(q('chat-bubble-name-hit')).toBeNull(); // (no band over a neighbour's presses)
  });
  it('⭐«N개의 답글»(그려진 높이 24)은 터치에서 진짜 44 단추다(`touch:min-h-ds-touch` · 띠가 아님 — 위 시간 줄의 «⋯» · 답글 단추 위에 안 덮음)', async () => {
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatBubble message={{ ...message(), reply_count: 2, last_reply_at: '2026-07-20T01:00:00.000Z' }} isMine={false} onOpenThread={() => {}} /></NextIntlClientProvider>); });
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('답글') && b.getAttribute('data-chat-meta') !== null) as HTMLElement;
    expect(btn.className).toContain('touch:min-h-ds-touch');
    expect(q('chat-bubble-replycount-hit')).toBeNull();
  });
});

describe('[SID:5048] 누름 띠 — 눈에 보이는 크기는 그대로, 누름 영역만 44', () => {
  it('⭐story 5107 — 「⋯」 메시지 메뉴 단추는 투명 띠가 없다: 폰에서 단추 몸통이 이미 44(ui Button `touch:min-h/min-w-ds-touch`가 `min-h-0 min-w-0`을 이김)라 띠(사방 6px)는 56 × 56으로 부풀려 옆 답글 단추를 덮을 뿐이었다', async () => {
    await render(false);
    const btn = q('chat-bubble-menu-button')!;
    expect(q('chat-bubble-menu-hit'), 'no band any more').toBeNull();
    expect(btn.className).toContain('touch:min-h-ds-touch'); expect(btn.className).toContain('touch:min-w-ds-touch'); // the 44 body (the ui Button default floor) — the band's only job
    expect(btn.className).toMatch(/(^|\s)touch:inline-flex(\s|$)/); expect(btn.className).toMatch(/(^|\s)hidden(\s|$)/); // a phone-only button: a mouse never draws it, so the band's removal changes nothing on a mouse
  });
  it('⭐상대 아바타(28 · 프로필을 여는 누름)는 터치에서만 사방 8px → 44 띠를 갖는다(마우스에선 숨김)', async () => {
    await render(false);
    const avatar = q('chat-bubble-avatar-hit')!;
    expect(avatar).not.toBeNull();
    const wrap = avatar.parentElement as HTMLElement;
    expect(wrap.getAttribute('role')).toBe('button');
    expect(wrap.className).toMatch(/(^|\s)relative(\s|$)/); // 띠의 기준 상자
    expect(avatar.className).toContain('-inset-2'); expect(avatar.className).toContain('hidden'); expect(avatar.className).toContain('touch:block');
    expect(avatar.getAttribute('aria-hidden')).toBe('true');
  });
  it('내 말풍선의 아바타는 누름이 아니라(role 없음) 띠도 없다', async () => {
    await render(true);
    expect(q('chat-bubble-avatar-hit')).toBeNull();
  });
  it('⭐the two presses do not overlap (story 5107): «⋯» is a 44 body (ml-1 → ends at 4 + 44 = 48 px) and the touch reply twin starts at 52 px (ml-13 — a 4 px gap); a twin at 42 (story 5048: a 32 body + 6 px bands) left a 12 px overlap once the body became 44', async () => {
    await render(false);
    const menu = q('chat-bubble-menu-button')!;
    expect(menu.className).toContain('ml-1'); expect(menu.className).toContain('touch:min-w-ds-touch');
    expect(q('chat-bubble-menu-hit')).toBeNull();
    const reply = container.querySelector('[data-testid="chat-bubble-reply-button-touch"]') as HTMLElement | null;
    expect(reply, 'the reply twin is drawn (a thread can be opened) — a test that skips it would pass on a revert').not.toBeNull();
    expect(reply!.className).toContain('left-full'); expect(reply!.className).toContain('ml-13'); expect(reply!.className).not.toContain('ml-10.5');
    await render(true);
    const mine = container.querySelector('[data-testid="chat-bubble-reply-button-touch"]') as HTMLElement | null;
    expect(mine).not.toBeNull();
    expect(mine!.className).toContain('right-full'); expect(mine!.className).toContain('mr-13'); expect(mine!.className).not.toContain('mr-10.5');
  });
});


describe('[SID:5071] 코드 블록 복사 단추 · 그림 확대 조작', () => {
  it('⭐코드 블록 복사 단추(그려진 24)는 터치에서 44 — 자기 안의 투명 띠(`-inset-2.5` · `hidden touch:block`)', async () => {
    await act(async () => {
      root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatBubble message={{ ...message(), content: '```\nconst a = 1;\nconsole.log(a);\n```' }} isMine={false} /></NextIntlClientProvider>);
    });
    const band = q('chat-bubble-code-copy-hit')!;
    expect(band).not.toBeNull();
    expect(band.getAttribute('aria-hidden')).toBe('true');
    for (const c of ['absolute', '-inset-2.5', 'hidden', 'touch:block']) expect(band.className, c).toContain(c);
    expect(band.closest('button'), 'the band is inside the copy button').not.toBeNull();
    expect(band.closest('[class*="group/code"]')!.className, 'a ONE-line block is at least 32 high on touch so the <pre> does not clip the band').toContain('touch:min-h-8');
  });
});
