// story 5048 T0 AC4 — the «connection settings» link in the not-connected band is a press of at least 44 on touch (the phone read it 80 x 23, 3 of 9 points).
// ChatView is too heavy to mount for one class (the unconnected-agent test above does the same: no full mount) — the pin reads the link's own element in the source: the Link that carries this label.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(__dirname, 'chat-view.tsx'), 'utf8');

describe('[SID:5048] 미연결 띠의 «연결 설정 보기» 링크 — 터치 44', () => {
  it('⭐그 링크 요소가 touch:min-h-ds-touch · touch:min-w-ds-touch를 갖는다(마우스 모양은 그대로)', () => {
    const at = SRC.indexOf("{ta('viewConnectionSettings')}");
    expect(at, 'the link label is in chat-view.tsx').toBeGreaterThan(0);
    const open = SRC.lastIndexOf('<Link', at);
    expect(open).toBeGreaterThan(0);
    const tag = SRC.slice(open, at);
    expect(tag).toContain('touch:min-h-ds-touch'); expect(tag).toContain('touch:min-w-ds-touch');
    expect(tag).toContain('px-1.5 py-1'); // the drawn size on a mouse is untouched
  });
  it('이 라벨을 그리는 링크는 한 곳뿐이다(핀이 다른 자리를 가리키지 않는다)', () => {
    expect(SRC.split("{ta('viewConnectionSettings')}").length - 1).toBe(1);
  });
});
