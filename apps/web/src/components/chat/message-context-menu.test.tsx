// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { MessageContextMenu } from './message-context-menu';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// story #3776(1층A) — MessageContextMenu가 chats ns의 useTranslations('사용자 차단' 라벨)
// 를 부르게 되며 next-intl 컨텍스트가 필요해졌다(blocked-users-section.test.tsx 선례 동형).
function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

const NOOP = () => {};

describe('MessageContextMenu — story #2265(C-7) PR2 citeAction 확장', () => {
  it('citeAction을 안 주면(기존 호출부) 인용 항목이 안 그려진다(회귀 0)', async () => {
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP} />,
      ));
    });
    expect(container.textContent).not.toContain('인용');
  });

  it('citeAction kind="start"이면 "여기부터 인용"이 뜨고 클릭 시 onSelect+onClose가 불린다', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu
          x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={onClose}
          citeAction={{ kind: 'start', onSelect }}
        />,
      ));
    });
    expect(container.textContent).toContain('여기부터 인용');
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('여기부터 인용'));
    expect(btn).not.toBeUndefined();
    await act(async () => { btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('citeAction kind="end"이면 "여기까지 인용"이 뜬다(이미 anchor가 찍힌 상태를 반영)', async () => {
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu
          x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP}
          citeAction={{ kind: 'end', onSelect: NOOP }}
        />,
      ));
    });
    expect(container.textContent).toContain('여기까지 인용');
    expect(container.textContent).not.toContain('여기부터 인용');
  });

  it('기존 메뉴 항목(답글·복사)은 citeAction 유무와 무관하게 그대로 있다', async () => {
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu
          x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP}
          citeAction={{ kind: 'start', onSelect: NOOP }}
        />,
      ));
    });
    expect(container.textContent).toContain('답글 달기');
    expect(container.textContent).toContain('복사');
  });
});

describe('MessageContextMenu — story #2349 사용자 차단', () => {
  it('onBlock을 안 주면(기존 호출부) 「사용자 차단」 항목이 안 그려진다(회귀 0)', async () => {
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP} />,
      ));
    });
    expect(container.textContent).not.toContain('사용자 차단');
  });

  it('onBlock을 주고 isMine=false면 「사용자 차단」이 뜨고 클릭 시 onBlock+onClose가 불린다', async () => {
    const onBlock = vi.fn();
    const onClose = vi.fn();
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={onClose} onBlock={onBlock} />,
      ));
    });
    expect(container.textContent).toContain('사용자 차단');
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('사용자 차단'));
    expect(btn).not.toBeUndefined();
    await act(async () => { btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onBlock).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // ⛔자기 자신 차단 금지 — isMine=true면 onBlock을 줘도 항목 자체가 안 뜬다.
  it('onBlock을 줘도 isMine=true면 「사용자 차단」이 안 뜬다(자기 자신 차단 금지)', async () => {
    const onBlock = vi.fn();
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu x={0} y={0} isMine={true} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP} onBlock={onBlock} />,
      ));
    });
    expect(container.textContent).not.toContain('사용자 차단');
  });
});

// story #3000 로드맵 PR-B(L1) — floating 팝업은 --elev-overlay 토큰이어야 한다(shadow-md
// 리터럴 회귀가드).
describe('MessageContextMenu — 로드맵 PR-B L1(floating elev-overlay)', () => {
  it('메뉴 컨테이너가 shadow-[var(--elev-overlay)]를 쓰고 shadow-md는 안 쓴다', async () => {
    await act(async () => {
      root.render(wrap(
        <MessageContextMenu x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP} />,
      ));
    });
    const menu = container.querySelector('[role="menu"]');
    expect(menu?.className).toContain('shadow-[var(--elev-overlay)]');
    expect(menu?.className).not.toContain('shadow-md');
  });
});

describe('MessageContextMenu — story 4855 clamping by the menu\'s measured size', () => {
  it('a menu wider than the estimate opened near the right edge is moved left by its own width', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 220, height: 120, x: 0, y: 0, top: 0, left: 0, right: 220, bottom: 120, toJSON: () => ({}) } as DOMRect);
    await act(async () => {
      root.render(wrap(<MessageContextMenu x={390} y={50} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP} />));
    });
    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    expect(menu.style.left).toBe('172px'); // 400 - 220 - 8
    spy.mockRestore();
  });

  it('with a selection the first item copies the selection', async () => {
    const onCopySelection = vi.fn();
    await act(async () => {
      root.render(wrap(<MessageContextMenu x={0} y={0} isMine={false} onReply={NOOP} onCopy={NOOP} onDelete={NOOP} onClose={NOOP} selectedText="abc" onCopySelection={onCopySelection} />));
    });
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
    expect(items[1]!.textContent).toContain('선택한 글 복사');
    await act(async () => { items[1]!.click(); });
    expect(onCopySelection).toHaveBeenCalledTimes(1);
  });
});

describe('MessageContextMenu — story 5071 폰에서 모든 항목이 44', () => {
  it('⭐메뉴의 모든 항목(답글 · 선택 복사 · 전체 복사 · 차단 · 인용 · 삭제)이 터치에서 44(touch:min-h-ds-touch) — 마우스 크기는 그대로', async () => {
    const f = () => {};
    await act(async () => {
      root.render(wrap(<MessageContextMenu x={10} y={10} isMine={false} onReply={f} onCopy={f} selectedText="글" onCopySelection={f} onDelete={f} onClose={f} citeAction={{ kind: 'start', onSelect: f }} onBlock={f} />));
    });
    const other = Array.from(document.querySelectorAll('[role="menuitem"]'));
    expect(other.length, '답글 · 선택 복사 · 전체 복사 · 차단 · 인용').toBe(5);
    for (const el of other) expect(el.className, el.textContent ?? '').toContain('touch:min-h-ds-touch');
    await act(async () => {
      root.render(wrap(<MessageContextMenu x={10} y={10} isMine onReply={f} onCopy={f} onDelete={f} onClose={f} />));
    });
    const mine = Array.from(document.querySelectorAll('[role="menuitem"]'));
    expect(mine.length, '답글 · 전체 복사 · 삭제').toBe(3);
    for (const el of mine) expect(el.className, el.textContent ?? '').toContain('touch:min-h-ds-touch');
  });
});

describe('MessageContextMenu — story 5073 그림 위 우클릭', () => {
  it('⭐imageActions를 주면 «이미지 복사» · «이미지 저장…»이 맨 앞(답글보다 위)에 뜨고 누르면 그 그림의 동작이 불린다 — 안 주면 항목이 없다', async () => {
    const f = () => {};
    const copy = vi.fn(); const save = vi.fn();
    await act(async () => {
      root.render(wrap(<MessageContextMenu x={10} y={10} isMine={false} onReply={f} onCopy={f} onDelete={f} onClose={f} imageActions={{ onCopyImage: copy, onSaveImage: save }} />));
    });
    const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);
    expect(labels.slice(0, 2)).toEqual(['이미지 복사', '이미지 저장…']);
    expect(labels).toContain('답글 달기');
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    await act(async () => { items[0]!.click(); });
    await act(async () => { items[1]!.click(); });
    expect(copy).toHaveBeenCalledTimes(1); expect(save).toHaveBeenCalledTimes(1);
    for (const el of items.slice(0, 2)) expect(el.className).toContain('touch:min-h-ds-touch');
    await act(async () => { root.render(wrap(<MessageContextMenu x={10} y={10} isMine={false} onReply={f} onCopy={f} onDelete={f} onClose={f} />)); });
    expect(Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)).not.toContain('이미지 복사');
  });

  it('⭐imageOnly(확대 창 그림 우클릭)면 그림 항목 둘만 — 답글 · 복사 · 삭제는 없다', async () => {
    const f = () => {};
    await act(async () => {
      root.render(wrap(<MessageContextMenu x={10} y={10} isMine={false} imageOnly imageActions={{ onCopyImage: f, onSaveImage: f }} onReply={f} onCopy={f} onDelete={f} onClose={f} />));
    });
    expect(Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)).toEqual(['이미지 복사', '이미지 저장…']);
  });
});
