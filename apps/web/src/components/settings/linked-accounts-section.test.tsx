// @vitest-environment jsdom
//
// story #3122(계정·후속) — 수동 «계정 연결(link)». #3118 그라운딩(Apple private relay
// 이메일이면 자동 이메일 병합 불가)에 대한 처방: 사용자 주도 수동 연결 UI.
// AC1(연결 표면)·AC2(다른 계정에 이미 묶인 provider 명시 거부 문구)·AC3(최소 1개 로그인
// 수단 — 클라 disabled + 서버 거부 시 문구 분기)를 렌더 레벨에서 고정한다.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

const { useSearchParamsMock } = vi.hoisted(() => ({
  useSearchParamsMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => useSearchParamsMock(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useSearchParamsMock.mockReturnValue(new URLSearchParams());
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

// story 5205: the section asks the server which sign-ins work (`/api/auth/providers`, the same question the sign-in screens ask); these older tests run on a server that has both
const BOTH_ON = { google: true, apple: true };
async function mount(meData: { linked_providers: string[]; has_password?: boolean }, providers: unknown = BOTH_ON) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/me') return { ok: true, json: async () => ({ data: meData }) };
    if (url === '/api/auth/providers') return { ok: true, json: async () => ({ data: providers }) };
    throw new Error('unexpected fetch: ' + url);
  }));
  const { LinkedAccountsSection } = await import('./linked-accounts-section');
  await act(async () => { root.render(wrap(<LinkedAccountsSection />)); });
  await flush();
}

describe('LinkedAccountsSection — 연결 상태 렌더 (AC1)', () => {
  it('linked_providers에 있으면 연결됨+연결 해제, 없으면 연결 안 됨+연결', async () => {
    await mount({ linked_providers: ['google'], has_password: true });
    const items = Array.from(container.querySelectorAll('li'));
    const googleItem = items.find((li) => li.textContent?.includes('Google'));
    const appleItem = items.find((li) => li.textContent?.includes('Apple'));
    expect(googleItem?.textContent).toContain('연결됨');
    expect(googleItem?.querySelector('button')?.textContent).toBe('연결 해제');
    expect(appleItem?.textContent).toContain('연결 안 됨');
    expect(appleItem?.querySelector('a')?.getAttribute('href')).toBe('/auth/link?provider=apple');
  });

  it('Connect 링크는 /auth/link?provider={id}로 나간다', async () => {
    await mount({ linked_providers: [], has_password: true });
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual(
      expect.arrayContaining(['/auth/link?provider=google', '/auth/link?provider=apple']),
    );
  });
});

describe('LinkedAccountsSection — 최소 1개 로그인 수단 가드 (AC3)', () => {
  it('연결된 provider 1개뿐 + has_password=false면 Disconnect 버튼이 disabled', async () => {
    await mount({ linked_providers: ['apple'], has_password: false });
    const items = Array.from(container.querySelectorAll('li'));
    const appleItem = items.find((li) => li.textContent?.includes('Apple'));
    const btn = appleItem?.querySelector('button');
    expect(btn?.disabled).toBe(true);
  });

  it('⭐story 4891: the REASON the only login method cannot be disconnected is a visible line the button points at (aria-describedby) — not a hover title — and each row\'s buttons carry the provider in their name', async () => {
    await mount({ linked_providers: ['apple'], has_password: false });
    const appleItem = Array.from(container.querySelectorAll('li')).find((li) => li.textContent?.includes('Apple'))!;
    const btn = appleItem.querySelector('button')!;
    expect(btn.disabled).toBe(true);
    expect(btn.hasAttribute('title')).toBe(false);
    const reasonId = btn.getAttribute('aria-describedby');
    expect(reasonId).toBeTruthy();
    expect(document.getElementById(reasonId!)?.textContent).toBe(koMessages.settings.linkedAccountsOnlyMethodTitle);
    expect(btn.getAttribute('aria-label')).toBe(koMessages.settings.linkedAccountsDisconnectAria.replace('{provider}', 'Apple'));
    const googleItem = Array.from(container.querySelectorAll('li')).find((li) => li.textContent?.includes('Google'))!;
    expect(googleItem.querySelector('a')?.getAttribute('aria-label')).toBe(koMessages.settings.linkedAccountsConnectAria.replace('{provider}', 'Google'));
  });

  it('⭐story 4891 (label-in-name): while a disconnect is out, the button says «해제 중…» AND its accessible name follows it (not the idle «연결 해제» name)', async () => {
    let release: (v: unknown) => void = () => {};
    const pending = new Promise((r) => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { linked_providers: ['google', 'apple'], has_password: false } }) };
      if (url === '/api/auth/oauth/unlink' && init) { await pending; return { ok: true, json: async () => ({ data: { ok: true } }) }; }
      throw new Error('unexpected fetch: ' + url);
    }));
    const { LinkedAccountsSection } = await import('./linked-accounts-section');
    await act(async () => { root.render(wrap(<LinkedAccountsSection />)); });
    await flush();
    const googleBtn = Array.from(container.querySelectorAll('li')).find((li) => li.textContent?.includes('Google'))!.querySelector('button')!;
    await act(async () => { googleBtn.click(); await Promise.resolve(); });
    const running = Array.from(container.querySelectorAll('li')).find((li) => li.textContent?.includes('Google'))!.querySelector('button')!;
    expect(running.textContent).toBe(koMessages.settings.linkedAccountsDisconnecting);
    // reverted (the idle name kept while it runs) → the visible words are not in the name
    expect(running.getAttribute('aria-label')).toContain(koMessages.settings.linkedAccountsDisconnecting);
    expect(running.getAttribute('aria-label')).toContain('Google');
    await act(async () => { release(undefined); await Promise.resolve(); await Promise.resolve(); });
  });

  it('연결된 provider 2개면(비밀번호 없어도) 둘 다 Disconnect 활성', async () => {
    await mount({ linked_providers: ['google', 'apple'], has_password: false });
    const buttons = Array.from(container.querySelectorAll('button'));
    expect(buttons.every((b) => !b.disabled)).toBe(true);
  });

  it('서버가 LAST_LOGIN_METHOD로 거부하면 전용 안내 문구', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { linked_providers: ['google', 'apple'], has_password: false } }) };
      if (url === '/api/auth/oauth/unlink' && init) {
        return { ok: false, json: async () => ({ error: { code: 'LAST_LOGIN_METHOD' } }) };
      }
      throw new Error('unexpected fetch: ' + url);
    }));
    const { LinkedAccountsSection } = await import('./linked-accounts-section');
    await act(async () => { root.render(wrap(<LinkedAccountsSection />)); });
    await flush();
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '연결 해제');
    await act(async () => { btn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    expect(container.textContent).toContain('이 계정의 유일한 로그인 수단이에요');
  });
});

describe('LinkedAccountsSection — 콜백 리다이렉트 쿼리 문구 (AC2)', () => {
  it('linked=apple면 성공 문구', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('linked=apple'));
    await mount({ linked_providers: ['apple'] });
    expect(container.textContent).toContain('Apple 계정이 연결됐어요.');
  });

  it('link_error=PROVIDER_ALREADY_LINKED면 "다른 계정에 이미 연결됨" 문구(병합 아님을 명시)', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('link_error=PROVIDER_ALREADY_LINKED'));
    await mount({ linked_providers: [] });
    expect(container.textContent).toContain('이미 다른 Sprintable 계정에 연결되어 있어요');
  });

  it('link_error=LINK_SESSION_MISMATCH면 세션 변경 안내', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('link_error=LINK_SESSION_MISMATCH'));
    await mount({ linked_providers: [] });
    expect(container.textContent).toContain('연결 중 세션이 변경됐어요');
  });
});

// story #3149(선생님 실사용 발견) — 이 섹션이 next-intl 미배선으로 100% 영문 렌더되던
// 결함의 회귀가드. i18n 배선 전 문구가 다시 하드코딩 영문으로 새지 않는지 직접 고정.
describe('LinkedAccountsSection — story #3149 i18n 배선 회귀가드', () => {
  it('제목·부제가 한국어로 렌더된다("Connected Accounts" 원문 노출 0)', async () => {
    await mount({ linked_providers: [], has_password: true });
    expect(container.textContent).toContain('연결된 계정');
    expect(container.textContent).toContain('다른 로그인 방법을 이 계정에 연결하거나');
    expect(container.textContent).not.toContain('Connected Accounts');
    expect(container.textContent).not.toContain('Connect another sign-in method');
  });

  it('en 로케일로 마운트하면 원래 영문 문구가 그대로 나온다(키 자체는 정상 매핑)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { linked_providers: [], has_password: true } }) };
      if (url === '/api/auth/providers') return { ok: true, json: async () => ({ data: BOTH_ON }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    const enMessages = (await import('../../../messages/en.json')).default;
    const { LinkedAccountsSection } = await import('./linked-accounts-section');
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" messages={enMessages} timeZone="Asia/Seoul">
          <LinkedAccountsSection />
        </NextIntlClientProvider>,
      );
    });
    await flush();
    expect(container.textContent).toContain('Connected Accounts');
    expect(container.textContent).toContain('Connect another sign-in method to this account');
  });
});

// story #3772 CHANGES(페드루 PO 픽셀 지적 2026-09-10 — my-profile-section.tsx에서 실측된
// "실패 배너 아래 로딩 문구 잔존" 클래스, 네 섹션 전부 같은 검사) — 이 섹션은 이미
// `linkedProviders === null`(로딩·실패 공통) → return null이라 회귀가 아니지만, 네 섹션
// 동형 보장 규율대로 핀을 남긴다.
describe('LinkedAccountsSection — /api/me 실패 시 로딩 문구 잔존 없음(story #3772 CHANGES 핀)', () => {
  it('⭐/api/me 실패(500) → 빈 렌더(로딩 문구 포함 0)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/me') return { ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL' } }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    const { LinkedAccountsSection } = await import('./linked-accounts-section');
    await act(async () => { root.render(wrap(<LinkedAccountsSection />)); });
    await flush();

    expect(container.textContent).toBe('');
    expect(container.textContent).not.toContain(koMessages.common.loading);
  });
});

// story #3772 CHANGES(카디르 QA b5ca5e384·07:36Z) — refresh()는 초기 로드뿐 아니라
// OAuth 연결·연동 해제 성공 뒤 후속 갱신에도 재사용된다. 후속 refresh가 실패해도
// onLoadError가 또 불리면, 부모 탭(settings/page.tsx)의 「불러오지 못했습니다」 배너가
// 방금 뜬 "연결 해제되었습니다" 성공 메시지 바로 아래 뜨는 모순이 난다(codex vitest
// probe로 실제 재현됨) — isInitialLoad 구분이 원 설계였는데 재사용 시 그 경계가 깨졌던
// 자리를 여기서 고정한다.
describe('LinkedAccountsSection — story #3772 CHANGES(카디르 QA b5ca5e384) 후속 refresh는 onLoadError를 안 부른다', () => {
  it('⭐연동 해제 성공 뒤 후속 refresh 실패 → onLoadError는 초기 로드 1회만(추가 호출 0), 성공 메시지는 그대로 남는다', async () => {
    const onLoadError = vi.fn();
    let meCallCount = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/me') {
        meCallCount += 1;
        if (meCallCount === 1) {
          return { ok: true, json: async () => ({ data: { linked_providers: ['google', 'apple'], has_password: false } }) };
        }
        // 후속(연동 해제 뒤) refresh — 이번엔 실패시킨다.
        return { ok: false, json: async () => ({ error: { code: 'INTERNAL' } }) };
      }
      if (url === '/api/auth/oauth/unlink' && init) {
        return { ok: true, json: async () => ({}) };
      }
      throw new Error('unexpected fetch: ' + url);
    }));
    const { LinkedAccountsSection } = await import('./linked-accounts-section');
    await act(async () => { root.render(wrap(<LinkedAccountsSection onLoadError={onLoadError} />)); });
    await flush();
    expect(onLoadError).not.toHaveBeenCalled();

    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '연결 해제');
    await act(async () => { btn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    // ⭐되돌리면(refresh의 isInitialLoad 구분 제거) RED — 후속 refresh 실패가 onLoadError를 또 부른다.
    expect(onLoadError).not.toHaveBeenCalled();
    expect(container.textContent).toContain('계정 연결이 해제됐어요');
  });
});

// story 5205 — a provider this server does not use is not offered in settings either (the same single question as the sign-in / sign-up screens: `/api/auth/providers`; no second list here)
describe('LinkedAccountsSection — 안 쓰는 공급자는 «연결»을 내밀지 않음 (story 5205)', () => {
  const rows = () => Array.from(container.querySelectorAll('li'));
  const row = (name: string) => rows().find((li) => li.textContent?.includes(name));
  const connectLinks = () => Array.from(container.querySelectorAll('a[href^="/auth/link"]')).map((a) => a.getAttribute('href'));

  it('⭐구글만 켠 서버: 구글 «연결»은 보이고 애플 줄은 없다', async () => {
    await mount({ linked_providers: [], has_password: true }, { google: true, apple: false });
    expect(connectLinks()).toEqual(['/auth/link?provider=google']);
    expect(row('Apple')).toBeUndefined();
  });

  it('⭐아무것도 안 켠 서버(구글 꺼짐): «연결» 링크 0 · 줄 0 · 섹션 통째로 안 그림', async () => {
    await mount({ linked_providers: [], has_password: true }, { google: false, apple: false });
    expect(connectLinks()).toEqual([]);
    expect(rows()).toHaveLength(0);
    expect(container.textContent).not.toContain('Google');
  });

  it('⭐이미 연결한 공급자는 서버가 그 로그인을 껐어도 «연결 해제»가 남는다(해제 길은 안 막음)', async () => {
    await mount({ linked_providers: ['google'], has_password: true }, { google: false, apple: false });
    expect(row('Google')?.querySelector('button')?.textContent).toBe('연결 해제');
    expect(row('Apple')).toBeUndefined();
    expect(connectLinks()).toEqual([]);
  });

  it('서버가 답하지 못하면(오류 · 잘못된 꼴) 아무것도 내밀지 않는다 — 보증 못 하는 단추는 안 그림', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { linked_providers: [], has_password: true } }) };
      if (url === '/api/auth/providers') return { ok: false, status: 500, json: async () => ({}) };
      throw new Error('unexpected fetch: ' + url);
    }));
    const { LinkedAccountsSection } = await import('./linked-accounts-section');
    await act(async () => { root.render(wrap(<LinkedAccountsSection />)); });
    await flush();
    expect(connectLinks()).toEqual([]);
    expect(rows()).toHaveLength(0);
  });

  it('둘 다 켠 서버는 옛 그대로: 두 줄 · 두 «연결»', async () => {
    await mount({ linked_providers: [], has_password: true }, BOTH_ON);
    expect(connectLinks()).toEqual(['/auth/link?provider=google', '/auth/link?provider=apple']);
  });

  it('둘째 목록이 아니다: 이 섹션은 서버가 켰는지를 공유 훅(useAuthProviders)으로만 묻는다', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, 'linked-accounts-section.tsx'), 'utf8');
    expect(src).toMatch(/import \{ useAuthProviders \} from '@\/lib\/auth\/auth-providers'/);
    expect(src).toMatch(/const working = useAuthProviders\(\)/);
    expect(src).toMatch(/PROVIDERS\.filter\(\(\{ id \}\) => linkedProviders\.includes\(id\) \|\| working\[id\]\)/);
    expect(src).not.toMatch(/process\.env|NEXT_PUBLIC/);
  });
});
