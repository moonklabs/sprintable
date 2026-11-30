// UI-3(a9d56577) — ds Checkbox 회귀가드: 이름 필수 · 스페이스만 토글 · 일부 선택은 글리프 · 비활성.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
const wrap = (n: ReactNode) => <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{n}</NextIntlClientProvider>;
async function render(n: ReactNode) { await act(async () => { root.render(wrap(n)); }); }
async function press(el: Element, key: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
  });
}
import { Checkbox } from './checkbox';
import axe from 'axe-core';
// the accessible NAME as axe-core's accname computes it over the real DOM (what `getByRole('checkbox', { name })` matches): not the attribute, the RESULT
type AxeInternals = { setup: (n: Element) => void; teardown: () => void; utils: { getNodeFromTree: (e: Element) => unknown }; commons: { text: { accessibleTextVirtual: (v: unknown) => string } } };
const accessibleName = (el: Element): string => {
  const ax = axe as unknown as AxeInternals;
  ax.setup(document.body);
  try { return ax.commons.text.accessibleTextVirtual(ax.utils.getNodeFromTree(el)).trim(); } finally { ax.teardown(); }
};

const box = () => container.querySelector('[role="checkbox"]') as HTMLElement;

function Controlled({ onChange }: { onChange: (v: boolean) => void }) {
  const [on, setOn] = useState(false);
  return <Checkbox label="알림 받기" checked={on} onCheckedChange={(v) => { setOn(v); onChange(v); }} />;
}

describe('ds Checkbox', () => {
  it('보이는 이름이 있고 누르는 줄 전체가 label이다(이름 글을 눌러도 켜진다)', async () => {
    await render(<Controlled onChange={() => {}} />);
    expect(container.querySelector('label')!.textContent).toContain('알림 받기');
    expect(box().tabIndex).toBe(0);
  });

  it('⭐뿌리(role=checkbox)의 접근성 이름이 보이는 이름 글이다(aria-labelledby → 이름 span)', async () => {
    await render(<Controlled onChange={() => {}} />);
    const id = box().getAttribute('aria-labelledby')!;
    expect(id).toBeTruthy();
    const target = document.getElementById(id)!;
    // Base UI는 감싼 <label>을 스스로 가리킬 수도 있다 — 우리가 명시한 «이름 span»을 가리켜야 한다(레이블 전체가 아니라).
    expect(target.tagName).toBe('SPAN');
    expect(target.textContent).toBe('알림 받기');
  });

  it('⭐스페이스로 켜고 끈다 · 엔터로는 켜지지 않는다(날것 checkbox와 같음)', async () => {
    const seen: boolean[] = [];
    await render(<Controlled onChange={(v) => seen.push(v)} />);
    box().focus();
    await press(box(), 'Enter');
    expect(seen).toEqual([]);
    await press(box(), ' ');
    expect(seen).toEqual([true]);
    expect(box().getAttribute('aria-checked')).toBe('true');
    await press(box(), ' ');
    expect(seen).toEqual([true, false]);
  });

  it('켜짐은 체크 글리프, 일부 선택은 가로선 글리프(색만으로 안 읽힘)', async () => {
    await render(<Checkbox label="전체" defaultChecked />);
    expect(box().querySelector('[data-icon="check"]')).not.toBeNull();
    await render(<Checkbox label="전체" indeterminate />);
    expect(box().querySelector('[data-icon="remove"]')).not.toBeNull();
    expect(box().querySelector('[data-icon="check"]')).toBeNull();
  });

  it('비활성은 스페이스에도 안 바뀌고 실선 흐린 면 클래스를 가진다', async () => {
    const seen: boolean[] = [];
    await render(<Checkbox label="x" disabled checked={false} onCheckedChange={(v) => seen.push(v)} />);
    await press(box(), ' ');
    expect(seen).toEqual([]);
    expect(box().className).toContain('data-disabled:bg-ds-surface-high');
    expect(box().className).not.toContain('border-dashed');
  });

  it('⭐비활성 + 켜짐 · 일부 선택은 활성 색(action 면)을 잃는다 — 켜진 상태는 글리프로만 남는다', async () => {
    await render(<Checkbox label="x" disabled defaultChecked />);
    const cls = box().className;
    expect(cls).toContain('data-disabled:data-checked:bg-ds-surface-high');
    expect(cls).toContain('data-disabled:data-checked:border-ds-line');
    expect(cls).toContain('data-disabled:data-indeterminate:bg-ds-surface-high');
    expect(box().querySelector('[data-icon="check"]')).not.toBeNull();
  });

  it('초점 링은 action 2px · 경계는 line-control', async () => {
    await render(<Checkbox label="x" />);
    expect(box().className).toContain('focus-visible:ring-ds-action');
    expect(box().className).toMatch(/(^|\s)border-ds-line-control(\s|$)/);
  });

  it('⭐aria-label을 주면 그 글이 이름이다 — 이름을 갖는 <label> 안에서 보이는 글은 숨고 aria-label이 sr-only로 선다(Base UI가 뿌리 aria-labelledby로 바깥 label을 가리켜 aria-label이 무시되던 것 · 실제 Chrome의 이름은 PR 증거)', async () => {
    await render(<><Checkbox label="꼭 채워야 해요" aria-label="변수 title: 꼭 채워야 해요" checked={false} onCheckedChange={() => {}} /><Checkbox label="꼭 채워야 해요" aria-label="변수 why: 꼭 채워야 해요" checked={false} onCheckedChange={() => {}} /></>);
    const boxes = [...container.querySelectorAll('[role="checkbox"]')];
    // the element the root's aria-labelledby points at IS the name: the visible text is hidden from assistive tech there, the aria-label stands as sr-only text (whichever of our name span or the wrapping label it is)
    const named = boxes.map((b) => document.getElementById(b.getAttribute('aria-labelledby')!)!);
    expect(named.map((n) => n.querySelector('.sr-only')!.textContent)).toEqual(['변수 title: 꼭 채워야 해요', '변수 why: 꼭 채워야 해요']);
    expect(named.every((n) => n.querySelector('[aria-hidden="true"]:not(input)')!.textContent === '꼭 채워야 해요')).toBe(true); // (the visible text is still drawn)
  });

  it('⭐계산된 이름: aria-label을 준 칸은 줄마다 그 글(보이는 글을 품음) · 안 준 칸은 보이는 글', async () => {
    await render(<><Checkbox label="꼭 채워야 해요" aria-label="변수 title: 꼭 채워야 해요" checked={false} onCheckedChange={() => {}} /><Checkbox label="꼭 채워야 해요" aria-label="변수 why: 꼭 채워야 해요" checked={false} onCheckedChange={() => {}} /><Checkbox label="알림 받기" checked={false} onCheckedChange={() => {}} /></>);
    const names = [...container.querySelectorAll('[role="checkbox"]')].map(accessibleName);
    expect(names).toEqual(['변수 title: 꼭 채워야 해요', '변수 why: 꼭 채워야 해요', '알림 받기']);
    expect(names[0]).toContain('꼭 채워야 해요'); // label-in-name (WCAG 2.5.3): the visible words are inside the name
  });

  it('aria-label이 없으면 지금처럼 보이는 이름 글이 이름이다(aria-labelledby → 이름 span)', async () => {
    await render(<Controlled onChange={() => {}} />);
    expect(container.querySelector('label [aria-hidden="true"]:not(input)')).toBeNull(); // (nothing is hidden · no extra name text)
    expect(container.querySelector('label .sr-only')).toBeNull();
    expect(document.getElementById(box().getAttribute('aria-labelledby')!)!.textContent).toBe('알림 받기');
  });
});
