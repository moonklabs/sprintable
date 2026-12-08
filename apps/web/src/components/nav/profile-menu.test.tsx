// @vitest-environment jsdom
//
// story #2870 — GNB의 법적 고지 접점이 단일화됐다(사이드바 footer 「사업자 정보」 토글로
// 수렴). ProfileMenu의 「약관 및 정책」 그룹(story #2865에서 추가)은 중복이라 제거됐다 —
// 이 스위트는 그 회귀를 막는다: 배선이 아니라 «표시 부재»를 테스트한다.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ProfileMenu } from './profile-menu';
import { EmbeddedServerProvider } from '@/components/embedded-server-context';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ data: { accounts: [] } }) })),
  );
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  document.querySelectorAll('[data-slot="dropdown-menu-content"]').forEach((el) => el.remove());
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function mount(node: React.ReactNode) {
  await act(async () => { root.render(wrap(node)); });
}

async function openMenu() {
  const trigger = container.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
  expect(trigger).toBeTruthy();
  await act(async () => { trigger.click(); });
}

describe('ProfileMenu — 약관 및 정책 그룹 제거 회귀가드 (story #2870)', () => {
  it('드롭다운에 법적 문서 링크가 0건이다(GNB footer 토글로 수렴)', async () => {
    await mount(<ProfileMenu name="송윤재" />);
    await openMenu();

    const anchors = Array.from(document.querySelectorAll('[data-slot="dropdown-menu-content"] a'));
    const hrefs = anchors.map((a) => a.getAttribute('href'));
    expect(hrefs).not.toContain('/terms');
    expect(hrefs).not.toContain('/privacy');
    expect(hrefs).not.toContain('/refund-policy');
  });

  it('설정 항목 바로 다음이 로그아웃이다(약관 그룹 자리가 완전히 비었다)', async () => {
    await mount(<ProfileMenu name="송윤재" />);
    await openMenu();

    const content = document.querySelector('[data-slot="dropdown-menu-content"]');
    expect(content).toBeTruthy();
    const items = Array.from(content!.querySelectorAll('[role="menuitem"]')).map(
      (el) => el.textContent ?? '',
    );
    const settingsIdx = items.findIndex((t) => t.includes('설정'));
    const signOutIdx = items.findIndex((t) => t.includes('로그아웃'));
    expect(settingsIdx).toBeGreaterThanOrEqual(0);
    expect(signOutIdx).toBe(settingsIdx + 1);
  });
});

// story #3775(유나 定 2026-09-10) — OAuth 신규 가입(display_name 없음)이 이전엔
// `{userName && <ProfileMenu .../>}`(호출부)로 걸러져 이 컴포넌트 자체가 안 그려졌다 —
// 인증 셸 안에서 /settings로 가는 **유일한 상시 진입점**이 그래서 통째로 막혔었다(유나
// 전수 확認, 4개 후보 중 나머지 셋은 상시가 아님). name=null이어도 항상 그린다.
describe('ProfileMenu — name 없음(OAuth 신규 가입)도 항상 그린다(story #3775, 설정 진입점 복원)', () => {
  it('⭐name=null → 칩에 「이름 없는 구성원」(common.memberUnnamed 재사용, 새 낱말 0)', async () => {
    await mount(<ProfileMenu name={null} />);
    const trigger = container.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toContain(koMessages.common.memberUnnamed);
  });

  it('⭐name=null → 드롭다운에 「이름 설정」 항목이 있고 /settings로 간다', async () => {
    await mount(<ProfileMenu name={null} />);
    await openMenu();
    const content = document.querySelector('[data-slot="dropdown-menu-content"]');
    const setNameItem = Array.from(content!.querySelectorAll('a')).find(
      (a) => a.textContent?.includes(koMessages.accountSwitcher.setName),
    );
    expect(setNameItem).toBeTruthy();
    expect(setNameItem?.getAttribute('href')).toBe('/settings');
  });

  // ⭐되돌리면 RED — 이름이 있으면 「이름 설정」 항목이 사라져야 한다(재노출 조건 자체가
  // 불필요하다는 유나 定의 핵심 — 상태가 곧 표시).
  it('⭐name이 있으면(기존 회귀) 「이름 설정」 항목이 없다', async () => {
    await mount(<ProfileMenu name="송윤재" />);
    await openMenu();
    const content = document.querySelector('[data-slot="dropdown-menu-content"]');
    const setNameItem = Array.from(content!.querySelectorAll('*')).find(
      (el) => el.textContent === koMessages.accountSwitcher.setName,
    );
    expect(setNameItem).toBeFalsy();
  });

  it('빈 문자열("")도 null과 동형(메일 로컬파트 등으로 굽지 않은 빈 값) — 「이름 없는 구성원」', async () => {
    await mount(<ProfileMenu name="" />);
    const trigger = container.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
    expect(trigger.textContent).toContain(koMessages.common.memberUnnamed);
  });
});

// story #3146/#3147(모바일 스위처 통합 재설계, doc mobile-switcher-redesign-spec-4758744a)
// — 계정 스위치 로직을 useAccountSwitcher 훅으로 추출(profile-menu.tsx 원 동작 재구현
// 0)+데스크톱 트리거를 밝은 배경(context-switcher-chip.tsx 계정층)에도 재사용 가능하게
// triggerClassName 오버라이드 신설.
describe('ProfileMenu — story #3146/#3147 훅 추출 후 무회귀 + triggerClassName 오버라이드', () => {
  it('triggerClassName 생략 시 기존 sidebar 테마 트리거 그대로(회귀 0)', async () => {
    await mount(<ProfileMenu name="송윤재" />);
    const trigger = container.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
    expect(trigger.className).toContain('hover:bg-muted'); // story 5158: 올려놓음 = muted(sunk) · sidebar-accent는 고른 줄 값
    const nameSpan = trigger.querySelector('span.truncate');
    expect(nameSpan?.className).toContain('text-sidebar-foreground');
  });

  it('triggerClassName 전달 시 그 클래스로 완전히 갈아끼워진다(밝은 배경용)', async () => {
    await mount(<ProfileMenu name="송윤재" triggerClassName="min-h-12 rounded-xl bg-red-500" />);
    const trigger = container.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement;
    expect(trigger.className).toBe('min-h-12 rounded-xl bg-red-500');
    const nameSpan = trigger.querySelector('span.truncate');
    expect(nameSpan?.className).toContain('text-foreground');
    expect(nameSpan?.className).not.toContain('sidebar');
  });

  it('훅 추출 후에도 계정 전환 클릭이 여전히 /api/auth/switch-account를 호출한다(로직 회귀 0)', async () => {
    const fetchSpy = vi.fn(async (url: string) => {
      if (url === '/api/accounts') {
        return { ok: true, json: async () => ({ data: { accounts: [
          { account_id: 'a1', name: '송윤재', email: null, org_name: null, avatar_url: null, status: 'active' },
          { account_id: 'a2', name: '부계정', email: null, org_name: null, avatar_url: null, status: 'inactive' },
        ] } }) };
      }
      if (url === '/api/auth/switch-account') {
        return { ok: true, json: async () => ({ data: { ok: true } }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('location', { assign: vi.fn() } as unknown as Location);

    await mount(<ProfileMenu name="송윤재" />);
    await openMenu();
    const items = Array.from(document.querySelectorAll('[data-slot="dropdown-menu-content"] [role="menuitem"]'));
    const otherAccountItem = items.find((el) => el.textContent?.includes('부계정'));
    expect(otherAccountItem).toBeTruthy();
    await act(async () => { (otherAccountItem as HTMLElement).click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(fetchSpy).toHaveBeenCalledWith('/api/auth/switch-account', expect.objectContaining({ method: 'POST' }));
  });
});

describe('[SID:4832] the account line on the app\'s own server', () => {
  const ACCOUNTS = [{ account_id: 'a1', name: '나', email: 'owner@local.sprintable', org_name: null, avatar_url: null, status: 'active' }];
  const open = async (embedded: boolean) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/accounts' ? { ok: true, json: async () => ({ data: { accounts: ACCOUNTS } }) } : { ok: true, json: async () => ({}) })));
    await mount(<EmbeddedServerProvider embedded={embedded}><ProfileMenu name="나" /></EmbeddedServerProvider>);
    await openMenu();
    return document.querySelector('[data-slot="dropdown-menu-content"]')?.textContent ?? '';
  };
  it('a local owner has an address that means nothing to the person (owner@local.sprintable): not shown under the name there; a hosted account still shows its address', async () => {
    expect(await open(false)).toContain('owner@local.sprintable');
    act(() => root.unmount()); root = createRoot(container);
    document.querySelectorAll('[data-slot="dropdown-menu-content"]').forEach((el) => el.remove());
    const local = await open(true);
    expect(local).toContain('나');
    expect(local).not.toContain('owner@local.sprintable');
  });
});
