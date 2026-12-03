// @vitest-environment jsdom
// story 5048 T0 AC4 — the band's link is rendered for real and its classes are read from the DRAWN element (not from the source text: a class in a comment passed a text pin).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { UnconnectedAgentBand } from './unconnected-agent-band';

let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

describe('[SID:5048] 미연결 띠 — «연결 설정 보기» 링크', () => {
  it('⭐그려진 링크가 터치에서 44 이상이 되는 클래스를 갖고, 마우스 모양(px-1.5 py-1)은 그대로다', async () => {
    await act(async () => { root.render(<UnconnectedAgentBand text="올리베이라가 아직 연결되지 않았어요" href="/organization/workforce/a1" linkLabel="연결 설정 보기" />); });
    const a = container.querySelector('[data-testid="unconnected-agent-band-link"]') as HTMLAnchorElement;
    expect(a).not.toBeNull();
    expect(a.tagName).toBe('A'); expect(a.getAttribute('href')).toBe('/organization/workforce/a1'); expect(a.textContent).toBe('연결 설정 보기');
    const cls = a.className.split(/\s+/);
    for (const c of ['touch:min-h-ds-touch', 'touch:min-w-ds-touch', 'px-1.5', 'py-1']) expect(cls, c).toContain(c);
  });
  it('띠는 글(한 줄)과 링크 하나만 갖는다', async () => {
    await act(async () => { root.render(<UnconnectedAgentBand text="글" href="/x" linkLabel="L" />); });
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(container.querySelector('[data-testid="unconnected-agent-band"]')!.textContent).toBe('글L');
  });
});
