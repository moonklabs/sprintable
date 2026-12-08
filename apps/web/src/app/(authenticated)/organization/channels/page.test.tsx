// @vitest-environment jsdom
//
// story #3376(Phase1·마케팅운영) — 채널 연결 화면. content/page.test.tsx·organization/
// connectors/page.test.tsx와 동형 harness(useDashboardContext 목·NextIntlClientProvider·
// createRoot·stubFetch). useSearchParams는 next/navigation 자체를 목으로 대체한다.
import { existsSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../../../messages/ko.json';
import enMessages from '../../../../../messages/en.json';

const { useDashboardContextMock, useSearchParamsMock, routerReplaceMock } = vi.hoisted(() => ({
  useDashboardContextMock: vi.fn(),
  useSearchParamsMock: vi.fn(),
  routerReplaceMock: vi.fn(),
}));

vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => useDashboardContextMock(),
}));
// story #4019 — OAuthResultBanner(oauth-result-banner.tsx)가 usePathname·useRouter도
// 쓴다(결과 인자 정리, AC2). replace는 no-op 목 — 실 네비게이션은 안 검증(그 자체는
// oauth-result-banner.test.tsx 몫), 여기는 이 화면이 배너를 그대로 그리는지만 본다.
vi.mock('next/navigation', () => ({
  useSearchParams: () => useSearchParamsMock(),
  usePathname: () => '/organization/channels',
  useRouter: () => ({ replace: routerReplaceMock }),
}));

import OrganizationChannelsPage from './page';
import { TopBarProvider, useTopBar } from '@/components/nav/top-bar-context';
import { formatScheduledAt, resolveDisplayTimezone } from '@/lib/schedule-format';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

// 4913 C판 — 화면 제목은 앱 틀 위 막대(TopBarSlot)로 간다: 막대 컨텍스트를 감싸고(이 파일은 모듈을 비우지 않아 정적 import가 화면과 같은 컨텍스트다), 막대에 올라간 제목을 읽는 프로브를 둔다.
function TopBarTitleProbe() {
  const { title } = useTopBar();
  return <div data-testid="topbar-probe">{title}</div>;
}
function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      <TopBarProvider><TopBarTitleProbe />{node}</TopBarProvider>
    </NextIntlClientProvider>
  );
}

const ORG_ID = 'org-1';

beforeEach(() => {
  useSearchParamsMock.mockReturnValue(new URLSearchParams());
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const CONNECTION_ACTIVE = {
  id: 'conn-1', channel: 'threads', account_id: 'acc-1', account_label: '@sprintable_ai',
  credential_kind: 'oauth', status: 'active', token_expires_at: null, last_refreshed_at: null,
  last_error: null, can_auto_refresh: true, connected_by: 'member-1',
  created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
};

const AVAILABLE_CHANNELS_DEFAULT = [
  { channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' },
];

function stubFetch(opts: {
  connections?: unknown[];
  credentials?: { configured: boolean; app_id_suffix: string | null; effective_source: 'org' | 'platform' | 'none' };
  // story #3733 — non-owner 「소유자에게 요청」 안내용 GET /api/org-members 스텁.
  // 기본은 404(그 응답으로 falls back to unnamed — 대부분 테스트가 신경 안 써도 되게).
  orgMembers?: Array<{ role: string; name: string; email?: string | null }>;
  // story f30da19a(AC2) — available-channels 목록을 테스트별로 바꿀 수 있게(sandbox
  // 포함/미포함·kind='blog' 필터 등).
  availableChannels?: { channel: string; display_name: string; credential_kind: string; kind: string }[];
  // story f30da19a — 성공하면 nextConnections로 이후의 목록 재조회(onRefresh→load)가
  // 새 행을 반영하는지까지 pin할 수 있게 한다.
  onCreateSandbox?: (init?: RequestInit) => { status: number; body?: unknown; nextConnections?: unknown[] };
  // story #3504 — 해제 실패 표면화 검증용.
  disconnectStatus?: number;
  disconnectErrorCode?: string;
  // story #3540 — 「성과 수집」 섹션. 기본값은 빈 배열(섹션 자체가 안 뜬다, 기존
  // 테스트 전부 회귀 0). measurementLoadFails=true면 GET 자체가 실패.
  measurementConnections?: {
    key: 'beacon' | 'utm' | 'ga4'; status: string; last_seen_at: string | null; count_7d: number | null;
    settings_path: string | null; property_id?: string | null; property_name?: string | null;
    reason?: 'expired' | 'revoked' | 'error' | null;
  }[];
  measurementLoadFails?: boolean;
  onMeteringKey?: () => { status: number; body?: unknown };
  // story #3549 — Facebook Page 「선택 대기」 select 호출.
  onFacebookSelect?: (body: unknown) => { status: number; body: unknown; nextConnections?: unknown[] };
  // story #3806 PR 7 — meta_ads/ads_sandbox 「선택 대기」 select 호출(별도 엔드포인트,
  // onFacebookSelect와 동형 관례).
  onMetaAdsSelect?: (body: unknown) => { status: number; body: unknown; nextConnections?: unknown[] };
  // story #3583 — GA4 인증/속성 목록/속성 선택/해제. select·disconnect 성공 뒤
  // onRefresh()가 다시 부르는 GET이 새 상태를 보게 하려면 nextMeasurementConnections로
  // 교체한다(onFacebookSelect의 nextConnections와 같은 관례).
  onGa4Authorize?: () => { status: number; body?: unknown };
  ga4Properties?: { property_id: string; display_name: string }[];
  ga4PropertiesFails?: boolean;
  onGa4Select?: (body: unknown) => { status: number; body?: unknown; nextMeasurementConnections?: unknown[] };
  onGa4Disconnect?: () => { status: number; nextMeasurementConnections?: unknown[] };
  // story #3815(PR4) — 「오늘 사용량」 GET. 미지정=200 고정값(대부분 테스트가 신경
  // 안 써도 되게), status>=400=BE 갭/실패 재현용.
  youtubeUsage?: { status: number; body?: unknown };
}) {
  let connections = opts.connections ?? [];
  const credentials = opts.credentials ?? { configured: false, app_id_suffix: null, effective_source: 'platform' };
  const availableChannels = opts.availableChannels ?? AVAILABLE_CHANNELS_DEFAULT;
  let measurementConnections = opts.measurementConnections ?? [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    // story #3583 — GA4 하위 경로가 '/measurement-connections'의 부분문자열이라
    // 그 체크보다 먼저 봐야 한다(available-channels/channel-connections와 같은 순서 규율).
    if (url.includes('/measurement-connections/ga4/authorize') && init?.method === 'POST') {
      const result = opts.onGa4Authorize?.() ?? { status: 200, body: { authorize_url: 'https://accounts.google.com/o/oauth2/mock' } };
      const ok = result.status < 400;
      return { ok, status: result.status, json: async () => (ok ? { data: result.body } : { data: null, error: { code: 'INTERNAL' } }) } as Response;
    }
    if (url.includes('/measurement-connections/ga4/properties')) {
      if (opts.ga4PropertiesFails) return { ok: false, status: 500, json: async () => ({ data: null, error: { code: 'INTERNAL' } }) } as Response;
      return { ok: true, status: 200, json: async () => ({ data: opts.ga4Properties ?? [] }) } as Response;
    }
    if (url.includes('/measurement-connections/ga4/select') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}'));
      const result = opts.onGa4Select?.(body) ?? { status: 200, body: { ok: true } };
      const ok = result.status < 400;
      if (ok && result.nextMeasurementConnections) measurementConnections = result.nextMeasurementConnections as typeof measurementConnections;
      return { ok, status: result.status, json: async () => (ok ? { data: result.body } : { data: null, error: { code: 'INTERNAL' } }) } as Response;
    }
    if (url.includes('/measurement-connections/ga4') && init?.method === 'DELETE') {
      const result = opts.onGa4Disconnect?.() ?? { status: 200 };
      const ok = result.status < 400;
      if (ok && result.nextMeasurementConnections) measurementConnections = result.nextMeasurementConnections as typeof measurementConnections;
      return { ok, status: result.status, json: async () => (ok ? { data: { ok: true } } : { data: null, error: { code: 'INTERNAL' } }) } as Response;
    }
    if (url.includes('/measurement-connections')) {
      if (opts.measurementLoadFails) return { ok: false, status: 500, json: async () => ({ data: null, error: { code: 'INTERNAL' } }) } as Response;
      return { ok: true, status: 200, json: async () => ({ data: measurementConnections }) } as Response;
    }
    if (url.includes('/metering-key')) {
      const result = opts.onMeteringKey?.() ?? { status: 200, body: { public_key: 'pk_test_1234567890' } };
      const ok = result.status < 400;
      return { ok, status: result.status, json: async () => (ok ? { data: result.body } : { data: null, error: { code: 'INTERNAL' } }) } as Response;
    }
    // available-channels가 '/channel-connections'의 부분문자열이라 그 체크보다 먼저 봐야 한다.
    if (url.includes('/channel-connections/available-channels')) {
      return { ok: true, status: 200, json: async () => ({ data: availableChannels }) } as Response;
    }
    if (url.includes('/youtube-usage')) {
      const result = opts.youtubeUsage ?? {
        status: 200,
        body: { used_units: 120, limit_units: 10000, remaining_units: 9880, reset_at: '2026-09-13T00:00:00Z', scope: 'platform' },
      };
      const ok = result.status < 400;
      return { ok, status: result.status, json: async () => (ok ? { data: result.body } : { data: null, error: { code: 'INTERNAL' } }) } as Response;
    }
    if (url.includes('/disconnect') && init?.method === 'POST') {
      const status = opts.disconnectStatus ?? 200;
      const ok = status < 400;
      return {
        ok, status,
        json: async () => (ok ? { data: { ok: true } } : { data: null, error: { code: opts.disconnectErrorCode ?? 'CHANNEL_DISCONNECT_FAILED' } }),
      } as Response;
    }
    if (url.includes('/channel-connections/sandbox') && init?.method === 'POST') {
      const result = opts.onCreateSandbox?.(init) ?? {
        status: 201,
        body: { id: 'conn-sb-1', channel: 'sandbox', account_id: 'sandbox-org-1', status: 'active' },
        nextConnections: [{ ...CONNECTION_ACTIVE, id: 'conn-sb-1', channel: 'sandbox', credential_kind: 'none', account_label: null, account_id: 'sandbox-org-1' }],
      };
      const ok = result.status < 400;
      if (ok && result.nextConnections) connections = result.nextConnections;
      return { ok, status: result.status, json: async () => (ok ? { data: result.body } : { data: null, error: { code: (result.body as { code?: string })?.code } }) } as Response;
    }
    if (url.includes('/app-credentials')) {
      return { ok: true, status: 200, json: async () => ({ data: credentials }) } as Response;
    }
    if (url.includes('/org-members')) {
      if (!opts.orgMembers) return { ok: false, status: 403, json: async () => ({ data: null, error: { code: 'FORBIDDEN' } }) } as Response;
      return { ok: true, status: 200, json: async () => ({ data: opts.orgMembers }) } as Response;
    }
    if (url.includes('/channel-connections/facebook/select') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}'));
      const result = opts.onFacebookSelect?.(body) ?? {
        status: 201,
        body: { id: 'conn-fb-1', channel: 'facebook', account_id: body.page_id, account_label: '선택된 페이지', status: 'active', credential_kind: 'oauth' },
        nextConnections: [{ ...CONNECTION_ACTIVE, id: 'conn-fb-1', channel: 'facebook', account_id: body.page_id, account_label: '선택된 페이지' }],
      };
      const ok = result.status < 400;
      if (ok && result.nextConnections) connections = result.nextConnections;
      return { ok, status: result.status, json: async () => (ok ? { data: result.body } : { data: null, error: (result.body as { error?: unknown })?.error ?? result.body }) } as Response;
    }
    // story #3806 PR 7 — meta_ads/ads_sandbox 「선택 대기」 select(별도 엔드포인트,
    // 위 facebook/select와 동형 관례 · candidate 축은 account_id).
    if (url.includes('/channel-connections/meta-ads/select') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}'));
      const result = opts.onMetaAdsSelect?.(body) ?? {
        status: 201,
        body: { id: 'conn-ads-1', channel: 'ads_sandbox', account_id: body.account_id, account_label: '선택된 광고 계정', status: 'active', credential_kind: 'oauth' },
        nextConnections: [{ ...CONNECTION_ACTIVE, id: 'conn-ads-1', channel: 'ads_sandbox', account_id: body.account_id, account_label: '선택된 광고 계정' }],
      };
      const ok = result.status < 400;
      if (ok && result.nextConnections) connections = result.nextConnections;
      return { ok, status: result.status, json: async () => (ok ? { data: result.body } : { data: null, error: (result.body as { error?: unknown })?.error ?? result.body }) } as Response;
    }
    if (url.includes('/channel-connections')) {
      return { ok: true, status: 200, json: async () => ({ data: connections }) } as Response;
    }
    return { ok: false, status: 404, json: async () => ({ data: null, error: { code: 'NOT_FOUND' } }) } as Response;
  }));
}

async function mount(role: string) {
  useDashboardContextMock.mockReturnValue({
    orgId: ORG_ID, orgMemberships: [{ orgId: ORG_ID, orgName: 'Org', orgSlug: 'org', role }], projectMemberships: [],
  });
  await act(async () => { root.render(wrap(<OrganizationChannelsPage />)); });
  await flush();
}

// story #3743 CHANGES(페드루 PO 決 2026-09-09 11:44Z) — 행이 접힌 한 줄이 되며 앱 자격
// 폼·연결 상세(Test/Disconnect 등)가 그 행의 다음 발 또는 ⋯로 골랐을 때만 인라인으로
// 선다. 기존 테스트 다수가 "그 안의 버튼/폼이 항상 보인다"는 전제였으므로, 그 콘텐츠를
// 보기 前에 이 헬퍼로 펼친다 — 다음 발 버튼(channel-row-primary-*)이 있으면 그것을,
// 없으면 ⋯ 메뉴를 열어 라벨이 일치하는 항목을 클릭한다.
async function expandChannelRow(opts: { viaMenuLabel?: string; rowChannel?: string } = {}) {
  if (!opts.viaMenuLabel) {
    const primaryBtn = [...container.querySelectorAll('button')].find((b) => b.dataset['testid']?.startsWith('channel-row-primary-'));
    if (primaryBtn) {
      await act(async () => { primaryBtn.click(); });
      await flush();
      return;
    }
  }
  // 화면에 채널이 2개 이상이면 ⋯ 트리거도 여럿(채널마다 하나) — rowChannel로
  // aria-label(channelRowMoreActionsAriaLabel="{channel} 더보기")을 지정해 그 행만 집는다.
  const moreBtn = opts.rowChannel
    ? [...container.querySelectorAll('[data-slot="ds-row-actions-trigger"]')].find(
        (el) => el.getAttribute('aria-label') === koMessages.channelConnect.channelRowMoreActionsAriaLabel.replace('{channel}', opts.rowChannel!),
      )
    : container.querySelector('[data-slot="ds-row-actions-trigger"]');
  await act(async () => { moreBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await flush();
  // base-ui Menu.Popup은 Portal로 document.body 바로 아래(container 밖)에 뜬다 —
  // container 안에서만 찾으면 늘 0건이다.
  const items = [...document.body.querySelectorAll('[role="menuitem"]')];
  const item = opts.viaMenuLabel ? items.find((el) => el.textContent === opts.viaMenuLabel) : items[0];
  await act(async () => { item!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await flush();
}

describe('OrganizationChannelsPage — 목록·상태(story #3376)', () => {
  it('owner에게 연결된 계정과 상태 칩이 보인다', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE] });
    await mount('owner');
    expect(container.textContent).toContain('@sprintable_ai');
    expect(container.textContent).toContain('연결됨');
  });

  // story #3743 CHANGES(④, 페드루 PO 決) — 옛 「비활성 연결 버튼+이유」는 §5-2 위반
  // (그려진 컨트롤=할 수 있다는 약속). 이제 다음 발 자체가 「앱 인증 정보 등록」(항상
  // 활성)이고, 이유는 부제로 옮겨졌다 — 비활성 버튼은 어디에도 없다.
  it('⭐effective_source=none이면 다음 발이 「앱 인증 정보 등록」(활성)이고, 이유는 부제로 뜬다', async () => {
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'none' } });
    await mount('owner');
    expect(container.textContent).toContain('설정 미완');
    // story #3743 CHANGES Ⓓ(페드루 PO, 2026-09-09 12:36Z) — 부제가 1280px에서 잘리던
    // 결함 정정으로 짧은 시안 문장으로 교체.
    expect(container.textContent).toContain(koMessages.channelConnect.channelConfigIncompleteReason);
    const registerBtn = container.querySelector('[data-testid="channel-row-primary-register"]') as HTMLButtonElement;
    expect(registerBtn).not.toBeNull();
    expect(registerBtn.disabled).toBeFalsy();
    expect(container.querySelectorAll('button').length > 0
      && [...container.querySelectorAll('button')].every((b) => !(b.textContent?.includes('연결') && b.disabled))).toBe(true);
  });

  // story #3603(페드루 PO 確定 2026-09-07, 유나 3597 관찰) — 연결 상태 승격이 이제
  // last_error_code·last_error_at도 채운다. 「서버 응답 보기」 토글이 그 둘을
  // 기존 last_error 원문과 같은 자리에 나란히 보이는지 고정한다(새 UI 섹션 0).
  it('last_error_code·last_error_at이 있으면 「서버 응답 보기」 토글에 원문과 나란히 선다', async () => {
    stubFetch({
      connections: [{
        ...CONNECTION_ACTIVE, status: 'expired', last_error: '토큰이 만료되었습니다(401)',
        last_error_code: 'CHANNEL_TOKEN_EXPIRED', last_error_at: '2026-09-07T02:30:00Z',
      }],
    });
    await mount('owner');
    // story #3743 CHANGES — last_error 원문은 펼친 연결 상세(ConnectionRow) 안에만
    // 있다(⋯ → 「연결 관리」로 연다, single conn이라 다음 발은 「다시 연결」뿐).
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    expect(container.textContent).toContain('토큰이 만료되었습니다(401)');
    expect(container.textContent).toContain('CHANNEL_TOKEN_EXPIRED');
  });

  it('last_error_code·last_error_at이 없는 옛 행은 last_error 원문 한 줄만(새 값 지어내지 않음)', async () => {
    stubFetch({
      connections: [{
        ...CONNECTION_ACTIVE, status: 'expired', last_error: '토큰이 만료되었습니다(401)',
        last_error_code: null, last_error_at: null,
      }],
    });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    expect(container.textContent).toContain('토큰이 만료되었습니다(401)');
    expect(container.textContent).not.toContain('CHANNEL_TOKEN_EXPIRED');
  });

  it('member는 해제·다시 연결 버튼 대신 owner 안내 문구를 본다', async () => {
    // story #3504 — 해제·재인증은 owner 전용(_require_owner)이라 owner만 문구가 맞다
    // (옛 owner·admin 문구는 이 두 자리에선 거짓이었다).
    // story #3743 CHANGES — reauth_required는 다음 발이 owner에게만 뜨므로 member는
    // ⋯의 「연결 관리」로 펼쳐야 이 문구(ConnectionRow 내부, 무변경)가 보인다.
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'expired' }] });
    await mount('member');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    const disconnectBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '해제');
    expect(disconnectBtn).toBeUndefined();
    expect(container.textContent).toContain('소유자만 할 수 있어요');
  });

  it('story #3504 — admin도 해제·재인증 버튼이 안 보이고(owner 전용) owner만 문구를 본다', async () => {
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'expired' }] });
    await mount('admin');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    const disconnectBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '해제');
    expect(disconnectBtn).toBeUndefined();
    const reauthBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '다시 연결');
    expect(reauthBtn).toBeUndefined();
    expect(container.textContent).toContain('소유자만 할 수 있어요');
  });

  it('story #3504 — 해제 실패(403 CHANNEL_CONNECTION_OWNER_ONLY)는 카드 안 문구로 표면화된다', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE], disconnectStatus: 403, disconnectErrorCode: 'CHANNEL_CONNECTION_OWNER_ONLY' });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    const disconnectBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '해제') as HTMLButtonElement;
    await act(async () => { disconnectBtn.click(); });
    await flush();
    expect(container.textContent).toContain('소유자만 할 수 있어요');
  });

  it('story #3504 — 해제 실패(그 외 오류)는 일반 실패 문구로 표면화된다', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE], disconnectStatus: 500 });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    const disconnectBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '해제') as HTMLButtonElement;
    await act(async () => { disconnectBtn.click(); });
    await flush();
    expect(container.textContent).toContain('연결을 해제하지 못했어요');
    // 4913 C판 — 실패는 ds Banner(failed = role="alert")로 즉시 읽힌다(글만 서는 것이 아니다)
    expect(container.querySelector('[data-testid="channel-disconnect-error"] [role="alert"][data-slot="ds-banner"]')).not.toBeNull();
  });

  it('member도 연결 시험은 할 수 있다', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE] });
    await mount('member');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    const testBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '연결 테스트');
    expect(testBtn).not.toBeUndefined();
    expect(testBtn?.disabled).toBeFalsy();
  });

  // story #3661 후속(2026-09-07) — 「연결 테스트」 성공 응답에 계정 username이 없으면
  // 이전엔 conn.account_id(webhook류는 139자 URL)로 폴백했다. channelConnectionIdentityLabel
  // 재사용으로 통일 — account_label이 없으면 「채널명(…짧은 꼬리)」.
  it('연결 시험 성공 응답에 username이 없으면 raw account_id 대신 채널명+짧은 꼬리로 폴백한다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/channel-connections/available-channels')) {
        return {
          ok: true, status: 200,
          json: async () => ({ data: [{ channel: 'webhook', display_name: 'Webhook', credential_kind: 'pasted_secret', kind: 'social' }] }),
        } as Response;
      }
      if (url.includes('/app-credentials')) {
        return { ok: true, status: 200, json: async () => ({ data: { configured: false, app_id_suffix: null, effective_source: 'platform' } }) } as Response;
      }
      if (url.endsWith('/test') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ data: { ok: true, account: {} } }) } as Response;
      }
      if (url.includes('/channel-connections')) {
        return {
          ok: true, status: 200,
          json: async () => ({ data: [{ ...CONNECTION_ACTIVE, id: 'conn-webhook-1', channel: 'webhook', account_label: null, account_id: 'https://example.com/webhook' }] }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({ data: null, error: { code: 'NOT_FOUND' } }) } as Response;
    }));
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    const testBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '연결 테스트') as HTMLButtonElement;
    await act(async () => { testBtn.click(); });
    await flush();
    expect(container.textContent).not.toContain('https://example.com/webhook');
    expect(container.textContent).toContain('…');
  });

  it('?connected= 쿼리로 성공 배너가 뜬다', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('connected=threads'));
    stubFetch({ connections: [] });
    await mount('owner');
    // story 3436(묶음 6) — channelLabel()이 raw 쿼리값을 사람이 읽는 이름으로 정규화한다.
    expect(container.textContent).toContain('Threads 연결이 완료됐어요');
  });

  // story #4019(PO 確定 2026-09-17 16:05Z) AC2 — 두 화면 다 표시 뒤 결과 인자를 지워
  // 새로고침 반복을 0으로 만든다. 조건①(state 캡처 뒤 제거라 안 꺼짐)·③(결과 인자
  // 5개만·select_pending류는 보존)·④(history 새 항목 0·스크롤 0=router.replace+
  // {scroll:false}).
  describe('OAuth 결과 인자 정리(story #4019 AC2)', () => {
    it('⭐배너를 그린 뒤 router.replace로 결과 인자 5개를 지운다(select_pending류는 보존) — 지운다고 배너가 사라지지 않는다', async () => {
      useSearchParamsMock.mockReturnValue(
        new URLSearchParams('connected=threads&select_pending=instagram&pending_id=p1&candidates=%5B%5D'),
      );
      stubFetch({ connections: [] });
      routerReplaceMock.mockClear();
      await mount('owner');
      expect(container.textContent).toContain('Threads 연결이 완료됐어요');
      expect(routerReplaceMock).toHaveBeenCalledTimes(1);
      const [url, opts] = routerReplaceMock.mock.calls[0]!;
      expect(url).not.toContain('connected=');
      expect(url).toContain('select_pending=instagram');
      expect(url).toContain('pending_id=p1');
      expect(url).toContain('candidates=');
      expect(opts).toEqual({ scroll: false });
    });

    it('결과 인자가 아예 없으면 router.replace를 안 부른다(빈 리다이렉트 소음 0)', async () => {
      useSearchParamsMock.mockReturnValue(new URLSearchParams('select_pending=instagram&pending_id=p1&candidates=%5B%5D'));
      stubFetch({ connections: [] });
      routerReplaceMock.mockClear();
      await mount('owner');
      expect(routerReplaceMock).not.toHaveBeenCalled();
    });

    it('결과 인자만 있고 다른 쿼리가 없으면 물음표 없는 pathname으로 정리한다', async () => {
      useSearchParamsMock.mockReturnValue(new URLSearchParams('connected=threads'));
      stubFetch({ connections: [] });
      routerReplaceMock.mockClear();
      await mount('owner');
      expect(routerReplaceMock).toHaveBeenCalledWith('/organization/channels', { scroll: false });
    });
  });

  it('?connect_error=로 알려진 코드는 사람 말로, 모르는 코드는 일반 실패 문구로 뜬다', async () => {
    // story #3409 — 이 코드는 owner에게도 뜨므로 isOwner 분기로 owner용 키를 그린다.
    // 문자열을 하드코딩하면 문구 개정마다 이 테스트가 깨진다 — 메시지 키(koMessages)로
    // 대조해 "그 키가 렌더됐는가"만 본다(문구 자체는 i18n 파일이 정본).
    useSearchParamsMock.mockReturnValue(new URLSearchParams('connect_error=CHANNEL_APP_CREDENTIALS_MISSING'));
    stubFetch({ connections: [] });
    await mount('owner');
    expect(container.textContent).toContain(koMessages.channelConnect.channelConnectErrorAppCredentialsMissing);

    await act(async () => { root.unmount(); });
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useSearchParamsMock.mockReturnValue(new URLSearchParams('connect_error=SOME_UNKNOWN_CODE'));
    await mount('owner');
    expect(container.textContent).toContain(koMessages.channelConnect.channelConnectErrorGeneric);
  });

  // story #3672(2026-09-07, 3663 실사고, AC5) — BFF가 릴레이한 error_id가 있으면
  // Alert 안에 「오류 번호: …」 한 줄이 덧붙는다(복사 가능한 일반 텍스트).
  it('?connect_error=에 error_id가 실려 있으면 「오류 번호」 줄이 덧붙는다', async () => {
    useSearchParamsMock.mockReturnValue(
      new URLSearchParams('connect_error=INTERNAL_ERROR&error_id=11111111-2222-3333-4444-555555555555'),
    );
    stubFetch({ connections: [] });
    await mount('owner');
    expect(container.textContent).toContain(
      koMessages.channelConnect.channelConnectErrorId.replace('{errorId}', '11111111-2222-3333-4444-555555555555'),
    );
  });

  it('?connect_error=에 error_id가 없으면(기존 4xx류) 「오류 번호」 줄 자체가 안 뜬다', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('connect_error=CHANNEL_APP_CREDENTIALS_MISSING'));
    stubFetch({ connections: [] });
    await mount('owner');
    expect(container.textContent).not.toContain('오류 번호');
  });

  // 페드루 PO 권고②(#4025 리뷰) — 쿼리는 조작 가능한 입력, uuid 형식이 아니면 표시 안 함.
  it('?error_id=가 uuid 형식이 아니면(손상된 URL) 「오류 번호」 줄이 안 뜬다', async () => {
    useSearchParamsMock.mockReturnValue(
      new URLSearchParams('connect_error=INTERNAL_ERROR&error_id=not-a-real-uuid'),
    );
    stubFetch({ connections: [] });
    await mount('owner');
    expect(container.textContent).not.toContain('오류 번호');
  });

  it('⭐story #3409 — CHANNEL_APP_CREDENTIALS_MISSING을 member가 보면 owner에게 요청하라는 별도 키가 뜬다(owner용 화면 안 문구는 안 뜸)', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('connect_error=CHANNEL_APP_CREDENTIALS_MISSING'));
    stubFetch({ connections: [] });
    await mount('member');
    expect(container.textContent).toContain(koMessages.channelConnect.channelConnectErrorAppCredentialsMissingMember);
    expect(container.textContent).not.toContain(koMessages.channelConnect.channelConnectErrorAppCredentialsMissing);
  });

  it('채널 행 상태는 계정 중 최악으로 승격된다(정상+재인증필요 → 재인증필요)', async () => {
    stubFetch({
      connections: [
        CONNECTION_ACTIVE,
        { ...CONNECTION_ACTIVE, id: 'conn-2', account_id: 'acc-2', account_label: '@second', status: 'revoked' },
      ],
    });
    await mount('owner');
    const chips = [...container.querySelectorAll('[data-status-chip]')];
    const headerChip = chips.find((c) => c.getAttribute('data-status-chip') !== 'connected');
    expect(headerChip?.getAttribute('data-status-chip')).toBe('reauth_required');
  });

  // story #3650(PO Test Org 실측 2026-09-07) — 「다시 연결」이 어느 행을 재인증하려는
  // 것인지 authorize 쿼리에 실려야 콜백이 대상을 안다.
  it('재인증 필요 행의 「다시 연결」 링크에 connection_id가 그 행의 id로 실린다', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, id: 'conn-needs-reauth', status: 'revoked' }],
    });
    await mount('owner');
    const reauthLink = [...container.querySelectorAll('a')].find((a) => a.textContent === '다시 연결') as HTMLAnchorElement;
    expect(reauthLink).not.toBeUndefined();
    const href = reauthLink.getAttribute('href')!;
    expect(href).toContain('connection_id=conn-needs-reauth');
    expect(href).toContain('channel=threads');
  });

  // story #3650 — credential_kind='none'(예: instagram_sandbox) 행은 OAuth authorize
  // 자체가 그 채널을 지원 안 해 「다시 연결」이 구조적 막다른 길이다. 버튼 대신 문장.
  it('테스트용 연결(credential_kind=none)이 재인증 필요면 「다시 연결」 버튼 대신 문장이 뜬다', async () => {
    stubFetch({
      availableChannels: [
        { channel: 'instagram_sandbox', display_name: 'Instagram Sandbox', credential_kind: 'none', kind: 'social' },
      ],
      connections: [{
        ...CONNECTION_ACTIVE, id: 'conn-ig-sandbox', channel: 'instagram_sandbox',
        credential_kind: 'none', status: 'revoked',
      }],
    });
    await mount('owner');
    const reauthLink = [...container.querySelectorAll('a')].find((a) => a.textContent === '다시 연결');
    expect(reauthLink).toBeUndefined();
    // story #3743 CHANGES — 이 문장은 이제 행의 부제 자리(ListRow subtitle)에 선다
    // (testid는 펼친 상세 안 ConnectionRow 몫으로 남아 여기선 textContent로 확인).
    expect(container.textContent).toContain('테스트용 연결은 다시 연결할 수 없어요');
  });

  // story #3813 PR5-a(그라운딩 2026-09-12, 페드루 PO 確定) — pasted_secret(wordpress·
  // webhook·stibee)이 재인증 필요 상태가 되면 옛 코드는 credential_kind='none'만
  // 걸러 OAuth authorize href를 그대로 붙였다(실측: stibee 재인증 클릭시 깨진 링크
  // — OAuth 흐름 자체가 없는 채널). 「다시 연결」 낱말은 유지하되 메커니즘은 행을
  // 펼쳐 ReplaceCredentialCard(자격 제자리 교체)로 보내야 한다.
  it('pasted_secret 연결이 재인증 필요면 「다시 연결」이 OAuth href가 아니라 행을 펼치는 버튼이다', async () => {
    stubFetch({
      availableChannels: [
        { channel: 'wordpress', display_name: 'WordPress', credential_kind: 'pasted_secret', kind: 'blog' },
      ],
      connections: [{
        id: 'conn-wp-revoked', channel: 'wordpress', account_id: 'https://blog.example.com', account_label: 'admin',
        credential_kind: 'pasted_secret', status: 'revoked', token_expires_at: null, last_refreshed_at: null,
        last_error: null, can_auto_refresh: false, connected_by: 'member-1',
        created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', secret_hint: '1234',
      }],
    });
    await mount('owner');
    // 깨진 OAuth 링크가 어디에도 없다 — <a> 태그로도, href로도.
    const oauthLinks = [...container.querySelectorAll('a')].filter(
      (a) => a.getAttribute('href')?.includes('/api/oauth-channel/authorize'),
    );
    expect(oauthLinks).toHaveLength(0);
    // 「다시 연결」은 <button>으로 존재(누르면 onExpand — href 없음).
    const reauthBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '다시 연결');
    expect(reauthBtn).not.toBeUndefined();
    expect(reauthBtn?.tagName).toBe('BUTTON');
    await act(async () => { reauthBtn!.click(); });
    await flush();
    // 펼치면 실제 재입력 경로(ReplaceCredentialCard)가 보인다.
    expect(container.querySelector('[data-testid="channel-connect-replace-credential-button-conn-wp-revoked"]')).not.toBeNull();
  });

  // story #3813 PR5-b CHANGES(유나 Design REQUESTED 2026-09-12) — STIBEE_PLAN_
  // RESTRICTED/STIBEE_SENDER_NOT_VERIFIED는 재연결로 안 풀리는 오류(kind:
  // 'provider_error', api-error.ts)라 「다시 연결」이 거짓 진입점이었다. 칩은
  // 코드별 구체 문구, 주 액션엔 「다시 연결」이 없어야 한다(뮤테이션 대상 — 이
  // 분기를 지우면 이 테스트가 반드시 RED여야 한다).
  it.each([
    ['STIBEE_PLAN_RESTRICTED', '요금제 제한'],
    ['STIBEE_SENDER_NOT_VERIFIED', '발신자 미인증'],
  ])('provider_error(%s) 연결은 칩이 「%s」이고 「다시 연결」 버튼이 없다', async (errorCode, chipLabel) => {
    stubFetch({
      availableChannels: [
        { channel: 'stibee', display_name: 'Stibee', credential_kind: 'pasted_secret', kind: 'social' },
      ],
      connections: [{
        id: 'conn-stibee-provider-error', channel: 'stibee', account_id: 'stibee', account_label: 'list-1',
        credential_kind: 'pasted_secret', status: 'error', token_expires_at: null, last_refreshed_at: null,
        last_error: 'Stibee 400', last_error_code: errorCode, last_error_at: '2026-09-12T09:00:00Z',
        can_auto_refresh: false, connected_by: 'member-1',
        created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', secret_hint: '1234',
      }],
    });
    await mount('owner');
    const headerChip = container.querySelector('[data-status-chip]');
    expect(headerChip?.getAttribute('data-status-chip')).toBe('provider_error');
    expect(headerChip?.textContent).toContain(chipLabel);
    const reauthBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '다시 연결');
    expect(reauthBtn).toBeUndefined();
  });

  // story #3650 — dev 실측 재현: 재연결 대상과 콜백이 실제로 갱신한 행이 다르면
  // ?connected=&mismatch=&updated= 세 쿼리가 함께 온다. 화면이 두 id를 이미 불러온
  // connections에서 라벨로 바꿔 한 문장으로 보인다(침묵 0).
  it('?mismatch=&updated= 쿼리가 있으면 일반 성공 배너 대신 대상 불일치 문장이 뜬다', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('connected=threads&mismatch=conn-page2&updated=conn-page1'));
    stubFetch({
      connections: [
        { ...CONNECTION_ACTIVE, id: 'conn-page1', account_label: 'Page 1', status: 'active' },
        { ...CONNECTION_ACTIVE, id: 'conn-page2', account_label: 'Page 2', status: 'revoked' },
      ],
    });
    await mount('owner');
    const note = container.querySelector('[data-testid="channel-reauth-mismatch-note"]');
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain('Page 1');
    expect(note?.textContent).toContain('Page 2');
    expect(container.textContent).not.toContain(koMessages.channelConnect.channelConnectSuccess.replace('{channel}', 'Threads'));
  });

  // story #3661(3650 후속, 유나 판정 정정 2026-09-07) — 목록(connections)이 아직 안
  // 불린 동안 mismatch 파라미터의 raw UUID가 그대로(aria-live=polite라 스크린리더가
  // 읽는다) 서던 결함. /channel-connections가 아직 응답 안 한 시점(fetch pending)엔
  // Alert 자체를 안 그린다 — flush()를 부르지 않고 초기 렌더 직후 상태를 본다.
  it('연결 목록 fetch가 아직 안 끝났으면 mismatch Alert를 안 그린다(raw UUID 노출 0)', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));  // 영원히 안 풀리는 pending
    useSearchParamsMock.mockReturnValue(
      new URLSearchParams('connected=threads&mismatch=382e18bd-target&updated=cdd3106d-updated'),
    );
    useDashboardContextMock.mockReturnValue({
      orgId: ORG_ID, orgMemberships: [{ orgId: ORG_ID, orgName: 'Org', orgSlug: 'org', role: 'owner' }], projectMemberships: [],
    });
    await act(async () => { root.render(wrap(<OrganizationChannelsPage />)); });
    const note = container.querySelector('[data-testid="channel-reauth-mismatch-note"]');
    expect(note).toBeNull();
    expect(container.textContent).not.toContain('382e18bd-target');
    expect(container.textContent).not.toContain('cdd3106d-updated');
  });

  // story #3661 — account_label이 null인 연결(webhook류는 account_id가 139자 URL)로
  // 폴백하면 문장을 URL이 관통했다. 폴백은 «채널명 + 연결 id 짧은 꼬리»로 정체만 남긴다
  // (뮤테이션 대상: channelConnectionIdentityLabel의 폴백을 conn.account_id로
  // 되돌리면 이 테스트가 RED — 실제로 되돌려 확認, 아래 결과 참고).
  it('account_label이 없는 연결은 「채널명(…짧은 꼬리)」로 폴백하고 긴 URL을 노출하지 않는다', async () => {
    useSearchParamsMock.mockReturnValue(new URLSearchParams('connected=threads&mismatch=conn-page2&updated=conn-page1'));
    stubFetch({
      connections: [
        {
          ...CONNECTION_ACTIVE, id: 'conn-page1', channel: 'webhook', account_label: null,
          account_id: 'https://example.com/webhook/callback?token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_extra_padding_to_reach_139_chars_xxxxxxxxxxxxxxxxxxxxxxxxx',
          status: 'active',
        },
        { ...CONNECTION_ACTIVE, id: 'conn-page2', account_label: 'Page 2', status: 'revoked' },
      ],
    });
    await mount('owner');
    const note = container.querySelector('[data-testid="channel-reauth-mismatch-note"]');
    expect(note).not.toBeNull();
    expect(note?.textContent).not.toContain('https://example.com');
    expect(note?.textContent).not.toContain('conn-page1');
    expect(note?.textContent).toContain('…');
  });
});

// story #3436 묶음10(유나 §17-21⑧⑨, PO 確定 2026-09-06) — oauth 갈래 「{channel}
// 계정 연결」 버튼 낱말. 0개면 그대로·1개 이상이면 「계정 추가」로 갈린다(sandbox
// #3537과 달리 threads는 둘째 연결이 존재하지 않지만 이 축 자체는 oauth 갈래
// 공통 — wordpress/webhook 실재를 근거로 oauth에도 같은 원칙 적용). 0개일 때
// "추가"가 붙으면 거짓이므로 조건이 핵심 — 0/1/2 × owner/member 매트릭스로 pin.
describe('OrganizationChannelsPage — oauth 연결 버튼 낱말 매트릭스(story #3436 묶음10)', () => {
  function nConnections(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      ...CONNECTION_ACTIVE, id: `conn-${i}`, account_id: `acc-${i}`, account_label: `@acc${i}`,
    }));
  }

  // story #3743 CHANGES(②③, 페드루 PO 決) — 연결이 1개 이상(=healthy, 다음 발 없음)이면
  // 「또 다른 계정 연결」은 더 이상 행에 항상 뜨는 버튼이 아니다 — ⋯로 펼쳐야 나온다
  // (다음 발 자리는 count===0에서만 「연결하기」를 직접 쥔다, 그 외엔 ⋯ → 펼침).
  it.each([
    { count: 0, expectedKey: 'channelConnectAction' as const, viaMenu: false },
    { count: 1, expectedKey: 'channelConnectAnotherAction' as const, viaMenu: true },
    { count: 2, expectedKey: 'channelConnectAnotherAction' as const, viaMenu: true },
  ])('owner·연결 $count개 — 버튼 낱말이 $expectedKey', async ({ count, expectedKey, viaMenu }) => {
    stubFetch({ connections: nConnections(count) });
    await mount('owner');
    const expectedText = koMessages.channelConnect[expectedKey].replace('{channel}', 'Threads');
    if (viaMenu) {
      await expandChannelRow({ viaMenuLabel: expectedText });
    }
    // 행마다 "연결 테스트"(channelTestAction) 버튼도 "연결" 부분문자열을 포함해
    // 느슨한 include 매칭은 잘못된 버튼을 집는다 — 기대 전체 문자열과 정확히
    // 일치하는 버튼을 직접 찾는다. 유나 CHANGES(#4090 리뷰) — href 기반 다음 발은
    // 이제 Button asChild(단일 <a> 요소)라 button 태그만으론 못 찾는다.
    const btn = [...container.querySelectorAll('button, a')].find((b) => b.textContent === expectedText);
    expect(btn).not.toBeUndefined();
    if (count === 0) expect(btn?.textContent).not.toContain('추가');
  });

  it.each([0, 1, 2])('member·연결 %i개 — 버튼 없이 전용 사유만(연결 수 무관, owner 전용 폭)', async (count) => {
    stubFetch({ connections: nConnections(count) });
    await mount('member');
    // story #3743 CHANGES — member는 ⋯ 자체에 「다른 계정 연결」 항목이 없다(isOwnerOrAdmin
    // 게이트) — count>=1이면 「연결 관리」만 있어 그걸로 펼쳐도 add-another 버튼은 안 뜬다.
    if (count >= 1) {
      await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    }
    const connectBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === koMessages.channelConnect.channelConnectAction.replace('{channel}', 'Threads')
        || b.textContent === koMessages.channelConnect.channelConnectAnotherAction.replace('{channel}', 'Threads'),
    );
    expect(connectBtn).toBeUndefined();
    expect(container.textContent).toContain(
      koMessages.channelConnect.channelConnectOwnerOnlyReason.replace('{channel}', 'Threads'),
    );
  });
});

// story dd29e6dd(유나 5회차 관찰) — 헤더 rollup 칩이 연결 1개일 때 행 칩과 같은
// 문장을 두 번 보여주던 것. 처방=연결 0이면 자격 상태, 그 외(1/≥2)에만 중복 판단
// (연결 !== 1). 3표본(0/1/2개) 그대로 pin.
//
// ⚠️카디르군 REQUEST_CHANGES(2026-09-05, PR#3826) — 최초 버전은 「칩 총 개수 + 값」만
// 재서, "헤더 자리에 뜨고 행 자리엔 없는"(자리가 뒤바뀐) 회귀를 주입해도 그대로
// PASS했다(개수 1은 그대로 1이니까). data-testid로 헤더 컨테이너·행 컨테이너를
// 구조적으로 갈라 "그 자리 안에 몇 개가 있나"를 직접 잰다 — 값이 아니라 위치가 검증
// 대상이다.
//
// ⚠️PO 보정(2026-09-05, 유나 지적) — 최초 처방(`>= 2`)은 연결 0개일 때 헤더가 지는
// «자격 상태»(설정 미완·미연결)까지 지워 회귀를 냈다. 아래 "0개" 표본은 그래서
// 헤더 칩이 **없다**가 아니라 **자격 칩이 있다**를 pin한다(뒤집힌 것이 아니라 원래
// 잘못 pin됐던 것을 바로잡는 것).
describe('OrganizationChannelsPage — 헤더 rollup 칩 임계값(story dd29e6dd)', () => {
  it('⭐연결 0개 — 헤더 자리에 자격 상태 칩(설정 미완)이 그대로 남는다(rollup과는 다른 신호, 지우면 회귀)', async () => {
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'none' } });
    await mount('owner');
    const header = container.querySelector('[data-testid="channel-section"] [data-slot="ds-list-row"]')!;
    const headerChips = header.querySelectorAll('[data-status-chip]');
    expect(headerChips).toHaveLength(1);
    expect(headerChips[0]?.getAttribute('data-status-chip')).toBe('config_incomplete');
    expect(container.querySelector('[data-testid="channel-section-rows"]')).toBeNull();
  });

  // story #3743(UI 재설계 ③) — 채널 행 머리(ListRow)가 이제 모든 연결 수에서 일관되게
  // 상태 칩을 보인다(#3743 원칙 — 접기/펼치기가 없어져 머리가 항상 유일한 요약 자리다).
  // 중복 억제는 그대로 살되 방향이 바뀌었다 — 연결 1개면 안쪽(ConnectionRow) 칩을
  // 숨긴다(머리 칩과 같은 문장이 두 번 안 서는 목적은 동일, 억제 대상만 바뀜).
  it('⭐연결 1개 — 헤더 자리 칩 1(항상)·행 컨테이너 안엔 0(같은 문장 두 번 안 남, 억제 대상이 뒤바뀜)', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE] });
    await mount('owner');
    // story #3743 CHANGES — 연결 목록(channel-section-rows)은 이제 펼친 상세 안에만.
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    const header = container.querySelector('[data-testid="channel-section"] [data-slot="ds-list-row"]')!;
    const rows = container.querySelector('[data-testid="channel-section-rows"]')!;
    const headerChips = header.querySelectorAll('[data-status-chip]');
    expect(headerChips).toHaveLength(1);
    expect(headerChips[0]?.getAttribute('data-status-chip')).toBe('connected');
    expect(rows.querySelectorAll('[data-status-chip]')).toHaveLength(0);
  });

  it('⭐연결 2개(active+expired) — 헤더 자리에 정확히 1개(최악=expired)·행 컨테이너 안에 정확히 2개(현행 유지)', async () => {
    stubFetch({
      connections: [
        CONNECTION_ACTIVE,
        { ...CONNECTION_ACTIVE, id: 'conn-2', account_id: 'acc-2', account_label: '@second', status: 'expired', token_expires_at: '2020-01-01T00:00:00Z' },
      ],
    });
    await mount('owner');
    // story #3743 CHANGES — 연결 2개면 다음 발 자체가 「연결 관리」(직접 펼침).
    await expandChannelRow();
    const header = container.querySelector('[data-testid="channel-section"] [data-slot="ds-list-row"]')!;
    const rows = container.querySelector('[data-testid="channel-section-rows"]')!;
    const headerChips = header.querySelectorAll('[data-status-chip]');
    expect(headerChips).toHaveLength(1);
    expect(headerChips[0]?.getAttribute('data-status-chip')).toBe('reauth_required');
    expect(rows.querySelectorAll('[data-status-chip]')).toHaveLength(2);
  });
});

// story #3816(Phase3·3-6, 페드루 PO 지적 2026-09-12·배포 81 라이브 회차 유나 판정
// CHANGES 1) — sandbox(credential_kind==='none') 연결은 재연결 경로가 구조적으로
// 없다(ReauthNote 옆 분기가 버튼 대신 「테스트용 연결은 다시 연결할 수 없어요」
// 문장을 낸다) — 그런데 칩은 여전히 공용 「다시 연결 필요」를 내 같은 행 안에서
// 칩·문장이 반대 뜻을 말했다(4222 축 재현).
//
// CHANGES(페드루 PO 확認 1, 2026-09-12 15:48Z) — reason 분기 없음(reason 무관
// «재연결 불가 세계» 라벨). BE grep 실측: sandbox 연결도 `/disconnect`가
// credential_kind 무관·owner 전용이라(FE 「해제」 버튼도 동일 무조건) reason=
// 'revoked' 도달 가능(사람이 그 버튼을 누르면 즉시) — 아래 두 번째 테스트가
// 그 경로를 pin한다. reason='error'는 오늘 자동 경로 0(주석 참고, page.tsx의
// reauthChipLabel 옆)이지만 라벨은 reason 무관이라 그 경로가 생겨도 안전.
describe('OrganizationChannelsPage — sandbox 재연결 불가 칩 낱말(story #3816)', () => {
  const AVAILABLE_WITH_SANDBOX = [
    { channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' },
    { channel: 'sandbox', display_name: 'Sandbox', credential_kind: 'none', kind: 'social' },
  ];

  it('⭐sandbox(credential_kind=none) expired — 칩이 「다시 연결 불가」(재연결 경로 없음, 「다시 연결 필요」는 거짓 약속)', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, id: 'conn-sandbox-1', channel: 'sandbox', credential_kind: 'none', status: 'expired' }],
      availableChannels: AVAILABLE_WITH_SANDBOX,
    });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction, rowChannel: koMessages.channelConnect.channelLabelSandbox });
    const chip = container.querySelector('[data-testid="channel-section"] [data-status-chip="reauth_required"]');
    expect(chip?.textContent).toBe(koMessages.channelConnect.channelStatusReconnectUnavailable);
    expect(chip?.textContent).not.toBe(koMessages.channelConnect.channelStatusReauthRequired);
    // 같은 행 안의 문장(버튼 대신)과 뜻이 어긋나면 안 된다 — 둘 다 "재연결 불가" 쪽.
    expect(container.textContent).toContain('다시 연결할 수 없어요');
  });

  // story #3816 CHANGES(페드루 PO 확認 1) — sandbox 연결도 「해제」(disconnect)를
  // 누르면 status='revoked'가 된다(BE `/disconnect`가 credential_kind 무관).
  // 「만료됨」처럼 reason별 낱말을 썼다면 이 행엔 "시간이 지나 저절로"라는 새
  // 거짓이 붙었을 것 — reason 무관 라벨이라 여기서도 정확하다.
  it('⭐sandbox(credential_kind=none) revoked(해제 뒤) — 칩이 그대로 「다시 연결 불가」(reason 무관, 「만료됨」류 시간-기반 낱말 아님)', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, id: 'conn-sandbox-1', channel: 'sandbox', credential_kind: 'none', status: 'revoked' }],
      availableChannels: AVAILABLE_WITH_SANDBOX,
    });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction, rowChannel: koMessages.channelConnect.channelLabelSandbox });
    const chip = container.querySelector('[data-testid="channel-section"] [data-status-chip="reauth_required"]');
    expect(chip?.textContent).toBe(koMessages.channelConnect.channelStatusReconnectUnavailable);
  });

  it('⭐양성대조 — oauth(재연결 가능) expired는 그대로 「다시 연결 필요」(회귀 0)', async () => {
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'expired' }] });
    await mount('owner');
    const chip = container.querySelector('[data-status-chip="reauth_required"]');
    expect(chip?.textContent).toBe(koMessages.channelConnect.channelStatusReauthRequired);
  });

  it('⭐양성대조 — oauth(재연결 가능) revoked도 그대로 「다시 연결 필요」(회귀 0, reason 무관 라벨이 credential_kind 축을 안 넘는다)', async () => {
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'revoked' }] });
    await mount('owner');
    const chip = container.querySelector('[data-status-chip="reauth_required"]');
    expect(chip?.textContent).toBe(koMessages.channelConnect.channelStatusReauthRequired);
  });
});

describe('OrganizationChannelsPage — 앱 자격(AC2, story #3376)', () => {
  // story #3743 CHANGES — AppCredentialsCard는 이제 펼친 상세 안에만 있다. connections=[]
  // +effectiveSource!=='none'이면 다음 발은 「연결하기」라 카드는 ⋯의 「{channel} 앱 인증 정보」
  // (appCredentialsTitle)로 펼쳐야 보인다.
  const appCredMenuLabel = koMessages.channelConnect.appCredentialsTitle.replace('{channel}', 'Threads');

  it('org 자격이면 끝 4자리를, platform이면 공용 앱 문구를 보여준다(섞지 않는다)', async () => {
    stubFetch({ connections: [], credentials: { configured: true, app_id_suffix: 'ab12', effective_source: 'org' } });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: appCredMenuLabel });
    expect(container.textContent).toContain('끝 4자리');
    expect(container.textContent).toContain('ab12');
    expect(container.textContent).not.toContain('공용 앱으로 연결해요');
  });

  it('platform 기본이면 「공용 앱」 문구가 뜨고 secret 값은 어디에도 없다', async () => {
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'platform' } });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: appCredMenuLabel });
    expect(container.textContent).toContain('공용 앱으로 연결해요');
  });

  it('owner가 등록 버튼을 누르면 App Secret 입력란이 password 타입으로 뜬다', async () => {
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'platform' } });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: appCredMenuLabel });
    const registerBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '앱 인증 정보 등록');
    await act(async () => { registerBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const secretInput = container.querySelector('input[type="password"]');
    expect(secretInput).not.toBeNull();
  });

  it('member는 앱 자격 등록 버튼 자체가 없다', async () => {
    // story #3504 — 앱 자격 저장은 owner 전용(set_channel_app_credentials =
    // _require_owner)이라 owner만 문구가 맞다. story #3733(유나 定) — 그 문구가
    // 이제 「조직 소유자에게 요청」안내로 바뀌었다(GET /api/org-members가 이 테스트
    // 스텁엔 없어 unnamed 폴백 문구가 정답 — 이름을 지어내지 않는다).
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'platform' } });
    await mount('member');
    const registerBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '앱 인증 정보 등록');
    expect(registerBtn).toBeUndefined();
    expect(container.textContent).toContain('조직 소유자에게 앱 인증 정보 등록을 요청해 주세요.');
  });

  it('story #3504 — admin도 앱 자격 등록 버튼이 없다(owner 전용, admin은 owner|admin이 아니다)', async () => {
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'platform' } });
    await mount('admin');
    const registerBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '앱 인증 정보 등록');
    expect(registerBtn).toBeUndefined();
    expect(container.textContent).toContain('조직 소유자에게 앱 인증 정보 등록을 요청해 주세요.');
  });

  // story #3733 로컬 라이브 캡처(2026-09-09) 실측 발견 — 실 org-members 응답은 실명이
  // 없으면 name을 email로 폴백한다(BE COALESCE(m.name, u.display_name, u.email)). 그
  // 폴백을 그대로 표시하면 「이메일은 절대 안 싣는다」가 조용히 깨진다.
  it('org-members의 name이 email 폴백이면(실명 없음) 이름 없는 문구로 떨어진다 — 이메일 미노출', async () => {
    stubFetch({
      connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'platform' },
      orgMembers: [{ role: 'owner', name: 'owner@sprintable.dev', email: 'owner@sprintable.dev' }],
    });
    await mount('member');
    expect(container.textContent).toContain('조직 소유자에게 앱 인증 정보 등록을 요청해 주세요.');
    expect(container.textContent).not.toContain('owner@sprintable.dev');
  });

  it('org-members의 name이 실명이면(email과 다름) 이름을 실은 안내가 선다', async () => {
    stubFetch({
      connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'platform' },
      orgMembers: [{ role: 'owner', name: '이윤재', email: 'owner@sprintable.dev' }],
    });
    await mount('member');
    expect(container.textContent).toContain('조직 소유자 이윤재님에게 앱 인증 정보 등록을 요청해 주세요.');
    expect(container.textContent).not.toContain('owner@sprintable.dev');
  });
});

// story f30da19a(AC2) — CHANNELS 하드코딩 대신 available-channels 목록으로 렌더한다.
describe('OrganizationChannelsPage — available-channels 목록 기반 렌더(story f30da19a AC2)', () => {
  const AVAILABLE_WITH_SANDBOX = [
    { channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' },
    { channel: 'sandbox', display_name: 'Sandbox', credential_kind: 'none', kind: 'social' },
  ];

  it('⭐available-channels에 sandbox가 없으면(prod) 그 카드·버튼 자체가 안 그려진다(dev 전용 env 분기 없이 데이터로 성립)', async () => {
    stubFetch({ connections: [], availableChannels: [{ channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' }] });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-button"]')).toBeNull();
    expect(container.textContent).not.toContain('Sandbox');
  });

  it('⭐available-channels에 sandbox가 있으면(dev) owner에게 「연결 만들기」 버튼이 보인다', async () => {
    stubFetch({ connections: [], availableChannels: AVAILABLE_WITH_SANDBOX });
    await mount('owner');
    const btn = container.querySelector('[data-testid="channel-connect-sandbox-button"]');
    expect(btn).not.toBeNull();
    // story 3436(묶음 6) — display_name("Sandbox") 대신 channelLabel(§13-6 어휘)로 렌더 —
    // 배지("테스트용 연결")와 버튼 문구가 이제 일치한다.
    expect(btn?.textContent).toContain('테스트용');
  });

  it('member는 sandbox 버튼 대신 owner·admin 안내 문구를 본다', async () => {
    stubFetch({ connections: [], availableChannels: AVAILABLE_WITH_SANDBOX });
    await mount('member');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-button"]')).toBeNull();
    expect(container.textContent).toContain('소유자·관리자만 할 수 있어요');
  });

  it('story #3504 — admin에게도 sandbox 「연결 만들기」 버튼이 보인다(owner|admin 폭)', async () => {
    stubFetch({ connections: [], availableChannels: AVAILABLE_WITH_SANDBOX });
    await mount('admin');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-button"]')).not.toBeNull();
  });

  // story #3537(유나 18회차 발견, PO 確定 2026-09-06) — 배지는 연결 「행」의
  // credential_kind(상태)로, 버튼은 채널 「항목」의 credential_kind(성질)로만 그려
  // 연결이 이미 있어도 「…연결 만들기」가 활성으로 남았다. 채널에 연결이 하나라도
  // 있으면(상태 무관) 버튼 자체가 안 뜬다 — "다시 만들기" 경로는 의도적으로 없다.
  it('⭐#3537 — 이 채널에 연결이 이미 있으면(channel 일치) 「연결 만들기」 버튼이 안 뜬다', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, id: 'conn-sandbox-1', channel: 'sandbox', credential_kind: 'none' }],
      availableChannels: AVAILABLE_WITH_SANDBOX,
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-button"]')).toBeNull();
    // 배지는 여전히 뜬다(연결 자체가 사라진 게 아니다 — 버튼만 안 뜨는 것) — 이제
    // 펼친 상세(ConnectionRow) 안에만 있다. threads도 같은 화면에 있어(⋯ 둘) rowChannel로
    // sandbox 행을 콕 집는다.
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction, rowChannel: koMessages.channelConnect.channelLabelSandbox });
    expect(container.querySelector('[data-testid="channel-connect-sandbox-connection-badge"]')).not.toBeNull();
  });

  it('⭐#3537 — 연결 상태(만료 등)와 무관하게 그 채널에 행이 하나라도 있으면 버튼이 안 뜬다("다시 만들기" 경로 없음)', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, id: 'conn-sandbox-1', channel: 'sandbox', credential_kind: 'none', status: 'expired' }],
      availableChannels: AVAILABLE_WITH_SANDBOX,
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-button"]')).toBeNull();
  });

  it('⭐#3537 — 연결이 이미 있으면 member에게도 owner·admin 안내 문구가 안 뜬다(버튼과 조건 일치, 존재하지 않는 액션의 사유는 노이즈)', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, id: 'conn-sandbox-1', channel: 'sandbox', credential_kind: 'none' }],
      availableChannels: AVAILABLE_WITH_SANDBOX,
    });
    await mount('member');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-button"]')).toBeNull();
    expect(container.textContent).not.toContain('소유자·관리자만 할 수 있어요');
  });

  it('⭐#3537 — 다른 채널(threads)에만 연결이 있으면 sandbox 「연결 만들기」 버튼은 그대로 뜬다(channel 하드코딩 0, 일치로만 판정)', async () => {
    stubFetch({
      connections: [CONNECTION_ACTIVE], // channel: 'threads'
      availableChannels: AVAILABLE_WITH_SANDBOX,
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-button"]')).not.toBeNull();
  });

  it('⭐sandbox 「연결 만들기」를 누르면 BFF POST 성공 뒤 리로드 없이 새 연결 행이 추가된다', async () => {
    stubFetch({ connections: [], availableChannels: AVAILABLE_WITH_SANDBOX });
    await mount('owner');
    // story #3661 후속 — account_label이 null인 새 연결은 raw account_id(sandbox-org-1)가
    // 아니라 channelConnectionIdentityLabel 폴백(「테스트용(…연결id 짧은 꼬리)」)으로 선다.
    expect(container.textContent).not.toContain('테스트용(…onn-sb-1)');

    const btn = container.querySelector('[data-testid="channel-connect-sandbox-button"]') as HTMLButtonElement;
    await act(async () => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(container.textContent).toContain('테스트용(…onn-sb-1)');
    expect(container.querySelector('[data-testid="channel-connect-sandbox-error"]')).toBeNull();
  });

  it('sandbox 생성이 CHANNEL_SANDBOX_DISABLED(404)로 실패하면 방어적 사유 문구가 뜬다', async () => {
    stubFetch({
      connections: [],
      availableChannels: AVAILABLE_WITH_SANDBOX,
      onCreateSandbox: () => ({ status: 404, body: { code: 'CHANNEL_SANDBOX_DISABLED' } }),
    });
    await mount('owner');
    const btn = container.querySelector('[data-testid="channel-connect-sandbox-button"]') as HTMLButtonElement;
    await act(async () => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    expect(container.querySelector('[data-testid="channel-connect-sandbox-error"]')?.textContent)
      .toBe(koMessages.channelConnect.channelSandboxDisabledReason);
  });

  // story #3450 후속(페드루 PO 確定 2026-09-05) — f30da19a(2026-09-04 13:52Z)의
  // "kind='blog'는 이 화면 범위 밖" 결정을 PO가 직접 뒤집었다. 연결 필요 여부는
  // BE requires_connection 하나가 결정하고(hosted_site가 그래서 애초에 이 목록에
  // 안 옴, BE 몫이라 여기서 pin 안 함), FE는 kind로 더는 안 거른다 — kind='blog'
  // (WordPress·webhook)도 credential_kind에 맞는 카드로 그려져야 정상이다.
  it('⭐kind=blog+credential_kind=pasted_secret(WordPress) — PastedSecretConnectCard로 그려진다(더는 안 걸러짐)', async () => {
    stubFetch({
      connections: [],
      availableChannels: [
        { channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' },
        { channel: 'wordpress', display_name: 'WordPress', credential_kind: 'pasted_secret', kind: 'blog' },
      ],
    });
    await mount('owner');
    expect(container.textContent).toContain('WordPress');
    // story #3743 CHANGES — 붙여넣기 폼은 다음 발(「WordPress 계정 연결」)로 펼쳐야 보인다
    // (Threads도 같은 testid의 다음 발을 가져 helper의 첫 매치 대신 낱말로 직접 집는다).
    const wpConnectBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === koMessages.channelConnect.channelConnectAction.replace('{channel}', 'WordPress'),
    ) as HTMLButtonElement;
    await act(async () => { wpConnectBtn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="channel-connect-pasted-secret-button-wordpress"]')).not.toBeNull();
  });

  it('kind=blog+credential_kind=oauth(WordPress.com류 대비) — oauth 카드로 그려진다', async () => {
    stubFetch({
      connections: [],
      availableChannels: [
        { channel: 'wordpress', display_name: 'WordPress', credential_kind: 'oauth', kind: 'blog' },
      ],
      credentials: { configured: false, app_id_suffix: null, effective_source: 'platform' },
    });
    await mount('owner');
    expect(container.textContent).toContain('WordPress');
    expect(container.querySelector('[data-testid="channel-connect-pasted-secret-button-wordpress"]')).toBeNull();
  });

  // story #3523(PO 실측(3523 그라운딩·page.tsx:239)·確定 2026-09-06) — handleCreateSandbox가
  // 채널 문자열과 무관하게 항상 리터럴 `.../channel-connections/sandbox`로 고정돼 있어,
  // instagram_sandbox 카드의 「연결 만들기」를 눌러도 실은 Threads류 sandbox 연결을
  // 만드는 조용한 오분기였다. 이 테스트는 그 오분기 자체를 재현·고정한다 — 되돌리면
  // (item.channel 대신 다시 리터럴 'sandbox'로) RED.
  it('⭐instagram_sandbox 카드의 「연결 만들기」는 .../instagram_sandbox/sandbox로 가지 .../sandbox(리터럴)로 새지 않는다', async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') calledUrls.push(url);
      if (url.includes('/channel-connections/available-channels')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            data: [
              { channel: 'sandbox', display_name: 'Sandbox', credential_kind: 'none', kind: 'social' },
              { channel: 'instagram_sandbox', display_name: 'Instagram Sandbox', credential_kind: 'none', kind: 'social' },
            ],
          }),
        } as Response;
      }
      if (url.includes('/instagram_sandbox/sandbox') && init?.method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ data: { id: 'ig-sb-1', channel: 'instagram_sandbox', account_id: 'instagram-sandbox-org-1', status: 'active' } }) } as Response;
      }
      if (url.includes('/app-credentials')) {
        return { ok: true, status: 200, json: async () => ({ data: { configured: false, app_id_suffix: null, effective_source: 'platform' } }) } as Response;
      }
      if (url.includes('/channel-connections')) {
        return { ok: true, status: 200, json: async () => ({ data: [] }) } as Response;
      }
      return { ok: false, status: 404, json: async () => ({ data: null, error: { code: 'NOT_FOUND' } }) } as Response;
    }));
    await mount('owner');

    const btns = [...container.querySelectorAll('[data-testid="channel-connect-sandbox-button"]')];
    expect(btns.length).toBe(2);
    // 두 번째 섹션(instagram_sandbox)의 버튼 — channelLabel로 문구가 갈린다(§13-6 어휘).
    const instagramSandboxBtn = btns.find((b) => b.textContent?.includes('Instagram 테스트용')) as HTMLButtonElement;
    expect(instagramSandboxBtn).not.toBeUndefined();

    await act(async () => { instagramSandboxBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const sandboxPostCalls = calledUrls.filter((u) => u.includes('/channel-connections/') && (u.endsWith('/sandbox') || u.includes('/sandbox/')));
    expect(sandboxPostCalls).toEqual([expect.stringContaining('/instagram_sandbox/sandbox')]);
    expect(sandboxPostCalls.some((u) => u.endsWith('/channel-connections/sandbox'))).toBe(false);
    expect(container.querySelector('[data-testid="channel-connect-sandbox-error"]')).toBeNull();
  });
});

// story #3450 FE 후속(3653a18c §2, 페드루 PO 確定 2026-09-04 23:13Z·23:20Z) —
// pasted_secret(WordPress·webhook) 자리 채움이 실제로 이 화면에 배선됐는지.
// 필드 단위 pin은 pasted-secret-connect-card.test.tsx가 다룬다 — 여기서는 이
// 페이지가 그 컴포넌트를 credential_kind==='pasted_secret'에 정확히 얹는지와
// AC5(재방문 화면에 secret 끝 4자리조차 없음)만 확인한다.
describe('OrganizationChannelsPage — pasted_secret 자리 채움(story #3450 FE 후속)', () => {
  const WORDPRESS_AVAILABLE = [
    { channel: 'wordpress', display_name: 'WordPress', credential_kind: 'pasted_secret', kind: 'blog' },
  ];

  it('⭐credential_kind===pasted_secret 채널에 PastedSecretConnectCard 토글 버튼이 뜬다(owner)', async () => {
    stubFetch({ connections: [], availableChannels: WORDPRESS_AVAILABLE });
    await mount('owner');
    await expandChannelRow();
    expect(container.querySelector('[data-testid="channel-connect-pasted-secret-button-wordpress"]')).not.toBeNull();
  });

  it('member는 버튼 대신 owner·admin 전용 사유만 본다(§5·AC4)', async () => {
    // story #3504 — 붙여넣기 연결 생성은 owner|admin 폭
    // (create_pasted_secret_channel_connection = _require_owner_or_admin)이라
    // owner·admin 문구가 맞다(owner 전용 문구는 이 자리에선 거짓이다).
    // story #3436 묶음10(유나 §17-21⑨) — 이 버튼 자리 전용 키로 분리.
    stubFetch({ connections: [], availableChannels: WORDPRESS_AVAILABLE });
    await mount('member');
    expect(container.querySelector('[data-testid="channel-connect-pasted-secret-button-wordpress"]')).toBeNull();
    expect(container.textContent).toContain(
      koMessages.channelConnect.channelConnectOwnerOrAdminOnlyReason.replace('{channel}', 'WordPress'),
    );
  });

  it('story #3504 — admin은 붙여넣기 연결 카드를 실제로 본다(owner|admin 폭)', async () => {
    stubFetch({ connections: [], availableChannels: WORDPRESS_AVAILABLE });
    await mount('admin');
    await expandChannelRow();
    expect(container.querySelector('[data-testid="channel-connect-pasted-secret-button-wordpress"]')).not.toBeNull();
  });

  it('⭐(AC5, story #3492로 secret_hint 부재 시로 범위 재확定) 응답에 secret_hint가 없으면 마스킹 흔적도 없다', async () => {
    stubFetch({
      connections: [{
        id: 'conn-wp-1', channel: 'wordpress', account_id: 'https://blog.example.com', account_label: 'admin',
        credential_kind: 'pasted_secret', status: 'active', token_expires_at: null, last_refreshed_at: null,
        last_error: null, can_auto_refresh: false, connected_by: 'member-1',
        created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
      }],
      availableChannels: WORDPRESS_AVAILABLE,
    });
    await mount('owner');
    // 계정 라벨(username)만 보이고(ConnectionRow는 account_label이 있으면 account_id
    // 대신 그것만 그린다, 정상 기존 동작) — app_password류 흔적(마스킹 문자열 포함)이
    // 어디에도 없다. secret_hint 필드 자체가 응답에 없으면(구버전 BFF·null) 이 화면이
    // 지어낼 값이 없다(story #3492 이전 AC5 원문 그대로, "필드 자체가 없던" 시절 대신
    // 지금은 "필드가 null·부재인" 케이스로 범위가 좁아졌을 뿐 — 있으면 다음 테스트처럼
    // 끝 4자리를 보여주는 게 정상 동작으로 바뀌었다).
    expect(container.textContent).toContain('admin');
    expect(container.textContent).not.toMatch(/•{2,}|\*{2,}/);
  });

  it('⭐story #3492 — secret_hint가 있으면 owner는 끝 4자리 힌트와 「인증 정보 바꾸기」 버튼을 본다(원문은 절대 안 보인다)', async () => {
    stubFetch({
      connections: [{
        id: 'conn-wp-1', channel: 'wordpress', account_id: 'https://blog.example.com', account_label: 'admin',
        credential_kind: 'pasted_secret', status: 'active', token_expires_at: null, last_refreshed_at: null,
        last_error: null, can_auto_refresh: false, connected_by: 'member-1',
        created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', secret_hint: '1234',
      }],
      availableChannels: WORDPRESS_AVAILABLE,
    });
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });
    expect(container.querySelector('[data-testid="channel-connect-secret-hint-conn-wp-1"]')?.textContent).toBe('현재 인증 정보 끝 4자리 1234');
    expect(container.querySelector('[data-testid="channel-connect-replace-credential-button-conn-wp-1"]')).not.toBeNull();
  });

  it('story #3492 — member는 힌트도 「인증 정보 바꾸기」 버튼도 안 보이고 owner 전용 사유만 본다', async () => {
    stubFetch({
      connections: [{
        id: 'conn-wp-1', channel: 'wordpress', account_id: 'https://blog.example.com', account_label: 'admin',
        credential_kind: 'pasted_secret', status: 'active', token_expires_at: null, last_refreshed_at: null,
        last_error: null, can_auto_refresh: false, connected_by: 'member-1',
        created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', secret_hint: '1234',
      }],
      availableChannels: WORDPRESS_AVAILABLE,
    });
    await mount('member');
    expect(container.querySelector('[data-testid="channel-connect-secret-hint-conn-wp-1"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-connect-replace-credential-button-conn-wp-1"]')).toBeNull();
  });

  it('story #3492 — owner가 「인증 정보 바꾸기」 폼을 열고 제출하면 목록이 재조회되고 폼이 닫힌다', async () => {
    let patchCalled = false;
    let patchBody: unknown = null;
    const connectionWithHint = {
      id: 'conn-wp-1', channel: 'wordpress', account_id: 'https://blog.example.com', account_label: 'admin',
      credential_kind: 'pasted_secret', status: 'active', token_expires_at: null, last_refreshed_at: null,
      last_error: null, can_auto_refresh: false, connected_by: 'member-1',
      created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', secret_hint: '1234',
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/channel-connections/available-channels')) {
        return { ok: true, status: 200, json: async () => ({ data: WORDPRESS_AVAILABLE }) } as Response;
      }
      if (url.includes('/credentials') && init?.method === 'PATCH') {
        patchCalled = true;
        patchBody = init.body ? JSON.parse(init.body as string) : null;
        return { ok: true, status: 200, json: async () => ({ data: { ...connectionWithHint, secret_hint: '9999' } }) } as Response;
      }
      if (url.includes('/channel-connections')) {
        return { ok: true, status: 200, json: async () => ({ data: [connectionWithHint] }) } as Response;
      }
      return { ok: false, status: 404, json: async () => ({ data: null, error: { code: 'NOT_FOUND' } }) } as Response;
    }));
    await mount('owner');
    await expandChannelRow({ viaMenuLabel: koMessages.channelConnect.channelManageConnectionsAction });

    const openBtn = container.querySelector('[data-testid="channel-connect-replace-credential-button-conn-wp-1"]') as HTMLButtonElement;
    await act(async () => { openBtn.click(); });
    await flush();

    // 유나 정본 §2④(페드루 PO 차단, PR#3841 리뷰) — 「이 자격이 어디서 오나」 필드-위
    // 도움말이 폼을 열면 보여야 한다(생성 폼과 같은 다섯 규격).
    expect(
      container.querySelector('[data-testid="channel-connect-replace-credential-hint-conn-wp-1"]')?.textContent,
    ).toContain('애플리케이션 비밀번호');

    const pwInput = container.querySelector('#conn-wp-1-app_password') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(pwInput, 'new-app-password-9999');
      pwInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-connect-replace-credential-submit-conn-wp-1"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    expect(patchCalled).toBe(true);
    expect((patchBody as { app_password?: string })?.app_password).toBe('new-app-password-9999');
    // 폼이 닫히고(재입력 필드가 사라지고) 목록 재조회로 새 힌트가 반영된다.
    expect(container.querySelector('[data-testid="channel-connect-replace-credential-form-conn-wp-1"]')).toBeNull();
  });
});

// story #3486(3436 묶음 8 잔여, 유나 10회차 관찰 2026-09-05) — 「연결 시각」이
// new Date(...).toLocaleString()(브라우저 로케일 의존)이던 것을 묶음 8 정본
// (formatRelativeTime)으로 정정. "지금"을 고정해(vi.setSystemTime) 결정적으로 잰다.
describe('OrganizationChannelsPage — 연결 시각 상대시각 정본(story #3486)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('⭐연결 3일 전 — 상대시각(브라우저 로케일 절대 포맷 아님)으로 보인다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-04T00:00:00Z'));
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, created_at: '2026-09-01T00:00:00Z' }] });
    await mount('owner');

    // 브라우저 로케일 절대 포맷(toLocaleString 특유의 "2026. 9. 1." 류 마침표 구분·
    // 오전/오후)이 하나도 안 남는다 — 이게 바로 이 스토리가 잡는 회귀 모양이다.
    expect(container.textContent).not.toMatch(/\d{4}\. \d{1,2}\. \d{1,2}\./);
    expect(container.textContent).not.toContain('오전');
    expect(container.textContent).not.toContain('오후');
    // 7일 이내라 formatRelativeTime의 상대 분기("전")로 떨어진다.
    expect(container.textContent).toContain('전');
  });

  it('연결 10일 전(7일 폴백 경계 밖) — formatRelativeTime의 절대 포맷(§11-2)으로 정상 폴백한다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-11T00:00:00Z'));
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, created_at: '2026-09-01T00:00:00Z' }] });
    await mount('owner');

    // 폴백도 formatScheduledAt(§11-2 정본)이지 브라우저 toLocaleString이 아니다 —
    // "MM-DD HH:mm TZ" 꼴(마침표 구분자 없음).
    // story #4280 — 화면은 표시 시간대(조직 tz 없으면 실행 기계 TZ)로 날짜를 그린다. 날짜를 박아 두면 음의 오프셋 기계(LA)에서 하루 앞으로 밀려 깨졌다 — 같은 포맷터로 기대값.
    expect(container.textContent).toContain(formatScheduledAt('2026-09-01T00:00:00Z', resolveDisplayTimezone().tz, Intl.DateTimeFormat().resolvedOptions().timeZone).display);
    expect(container.textContent).not.toMatch(/\d{4}\. \d{1,2}\. \d{1,2}\./);
  });
});

// story #3815(Phase3·3-5 PR4, 페드루 PO 決定①) — 「오늘 사용량」은 youtube/
// youtube_sandbox 연결에서만 뜨고(다른 채널은 이 줄 자체가 없다), 로드 前/실패는
// «미측정»(0 아님).
describe('OrganizationChannelsPage — YouTube 오늘 사용량(story #3815 PR4)', () => {
  it('youtube 연결이 아니면 사용량 줄 자체가 없다', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE] });
    await mount('owner');
    await expandChannelRow();
    expect(container.querySelector('[data-testid="channel-connect-youtube-usage-line"]')).toBeNull();
  });

  it('youtube 연결 — GET 성공 시 「오늘 사용량 {used}/{limit} · 플랫폼 공유」', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, channel: 'youtube' }],
      availableChannels: [{ channel: 'youtube', display_name: 'YouTube', credential_kind: 'oauth', kind: 'social' }],
      youtubeUsage: { status: 200, body: { used_units: 250, limit_units: 10000, remaining_units: 9750, reset_at: '2026-09-13T00:00:00Z', scope: 'platform' } },
    });
    await mount('owner');
    await expandChannelRow();
    await flush();
    const line = container.querySelector('[data-testid="channel-connect-youtube-usage-line"]');
    // story #3808(페드루 PO 지적 2026-09-12 23:50Z) — limit_units=10000은 천 단위
    // 구분(콤마)이 있어야 한다("10000"이 옛 결함 그대로였다 — 같은 화면 금액은 이미
    // 콤마가 있어 표기가 어긋났었다). formatCount(Intl.NumberFormat) 경유로 처방.
    expect(line?.textContent).toBe(koMessages.channelConnect.channelYoutubeUsageLine.replace('{used}', '250').replace('{limit}', '10,000'));
  });

  it('⭐used_units가 4자리 이상이어도 콤마가 붙는다(양쪽 다 그룹핑 확認)', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, channel: 'youtube' }],
      availableChannels: [{ channel: 'youtube', display_name: 'YouTube', credential_kind: 'oauth', kind: 'social' }],
      youtubeUsage: { status: 200, body: { used_units: 3200, limit_units: 10000, remaining_units: 6800, reset_at: '2026-09-13T00:00:00Z', scope: 'platform' } },
    });
    await mount('owner');
    await expandChannelRow();
    await flush();
    const line = container.querySelector('[data-testid="channel-connect-youtube-usage-line"]');
    expect(line?.textContent).toBe(koMessages.channelConnect.channelYoutubeUsageLine.replace('{used}', '3,200').replace('{limit}', '10,000'));
  });

  it('youtube_sandbox 연결도 같은 줄이 뜬다(샌드박스도 축 공유)', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, channel: 'youtube_sandbox', credential_kind: 'none' }],
      availableChannels: [{ channel: 'youtube_sandbox', display_name: 'YouTube(Sandbox)', credential_kind: 'none', kind: 'social' }],
    });
    await mount('owner');
    await expandChannelRow();
    await flush();
    expect(container.querySelector('[data-testid="channel-connect-youtube-usage-line"]')).not.toBeNull();
  });

  it('GET 실패 — «미측정»(0으로 안 보인다)', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, channel: 'youtube' }],
      availableChannels: [{ channel: 'youtube', display_name: 'YouTube', credential_kind: 'oauth', kind: 'social' }],
      youtubeUsage: { status: 500 },
    });
    await mount('owner');
    await expandChannelRow();
    await flush();
    const line = container.querySelector('[data-testid="channel-connect-youtube-usage-line"]');
    expect(line?.textContent).toBe(koMessages.channelConnect.channelYoutubeUsageLineUnmeasured);
    expect(line?.textContent).not.toContain('0/');
  });
});

// story #3540(Phase1·마케팅운영, 페드루 PO 確定 2026-09-06) — 「성과 수집」 섹션.
// 발행 채널 카드와 별개 축(beacon·UTM). GA4 줄은 그리지 않는다(유나 §13-7 明示).
describe('OrganizationChannelsPage — 성과 수집(story #3540)', () => {
  it('BE 응답이 빈 배열이면 섹션 자체가 안 뜬다(기존 화면 회귀 0)', async () => {
    stubFetch({});
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-connections-section"]')).toBeNull();
  });

  it('조회 실패면 일반 오류 배너만 뜬다(섹션은 안 그림)', async () => {
    stubFetch({ measurementLoadFails: true });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-connections-section"]')).toBeNull();
    expect(container.textContent).toContain(koMessages.channelConnect.measurementLoadFailed);
  });

  it('beacon=not_started — 「아직 쓰지 않음」+「시작하기」, GA4 줄은 없다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'beacon', status: 'not_started', last_seen_at: null, count_7d: null, settings_path: null },
        { key: 'utm', status: 'off', last_seen_at: null, count_7d: null, settings_path: '/organization/content-rules' },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-beacon-status"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementBeaconNotStarted);
    expect(container.textContent).toContain(koMessages.channelConnect.measurementBeaconStartAction);
    // 「연결됨」 낱말 금지(유나 §13-7 明示) · GA4 줄 자체가 없다(Phase 2 선행).
    expect(container.textContent).not.toContain('연결됨');
    expect(container.textContent).not.toContain('GA4');
  });

  it('⭐「시작하기」 클릭 → 키 인라인 패널(값+복사+스니펫) → 같은 마운트에서 상태가 no_data_yet으로 갱신된다(재로드 없이)', async () => {
    // 페드루 PO REQUIRED①(2026-09-06, #3896 리뷰) — 스니펫 베이스는 BE 주소
    // (NEXT_PUBLIC_FASTAPI_URL)여야 한다. FE 호스트(window.location.origin,
    // jsdom 기본 http://localhost:3000)가 섞이면 안 된다.
    vi.stubEnv('NEXT_PUBLIC_FASTAPI_URL', 'https://api.sprintable.example');
    let measurementCallCount = 0;
    stubFetch({
      measurementConnections: [
        { key: 'beacon', status: 'not_started', last_seen_at: null, count_7d: null, settings_path: null },
      ],
      onMeteringKey: () => ({ status: 200, body: { public_key: 'pk_live_abcdef123456' } }),
    });
    // stubFetch가 매 GET마다 같은 값을 주므로, 두 번째 measurement-connections 조회
    // 시점부터 no_data_yet을 돌려주도록 별도 스텁으로 다시 감싼다.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/measurement-connections')) {
        measurementCallCount += 1;
        const status = measurementCallCount === 1 ? 'not_started' : 'no_data_yet';
        return {
          ok: true, status: 200,
          json: async () => ({ data: [{ key: 'beacon', status, last_seen_at: null, count_7d: status === 'no_data_yet' ? 0 : null, settings_path: null }] }),
        } as Response;
      }
      return (originalFetch as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as typeof fetch;

    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-beacon-status"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementBeaconNotStarted);

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === koMessages.channelConnect.measurementBeaconStartAction) as HTMLButtonElement;
    await act(async () => { startBtn.click(); });
    await flush();

    expect(container.querySelector('[data-testid="measurement-beacon-key-value"]')?.textContent).toBe('pk_live_abcdef123456');
    const snippetText = container.querySelector('[data-testid="measurement-beacon-snippet"]')?.textContent ?? '';
    expect(snippetText).toContain('pk_live_abcdef123456');
    expect(snippetText).toContain('/api/v2/public/pageview');
    // 페드루 PO REQUIRED①(2026-09-06, #3896 리뷰) — BE 베이스가 실려야 하고,
    // FE 호스트가 섞이면 안 된다(되돌리면 window.location.origin이 다시 붙어 RED).
    expect(snippetText).toContain('https://api.sprintable.example/api/v2/public/pageview');
    expect(snippetText).not.toContain(window.location.origin);
    expect(snippetText).toContain('utm_source');
    expect(snippetText).toContain('keepalive');
    // 재로드 없이 같은 마운트에서 상태 문구가 갱신됐다.
    expect(container.querySelector('[data-testid="measurement-beacon-status"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementBeaconNoDataYet);
  });

  it('beacon=has_data — 마지막 기록 상대시각·최근 7일 건수가 보인다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-06T12:00:00Z'));
    stubFetch({
      measurementConnections: [
        { key: 'beacon', status: 'has_data', last_seen_at: '2026-09-06T11:00:00Z', count_7d: 12, settings_path: null },
      ],
    });
    await mount('owner');
    const text = container.querySelector('[data-testid="measurement-beacon-status"]')?.textContent ?? '';
    expect(text).toContain('전');
    // 페드루 PO REQUIRED③(2026-09-06, #3896 리뷰) — count_7d가 문구에 실린다.
    expect(text).toContain('12');
  });

  it('beacon=has_data·count_7d=0 — 「0건」으로 뜬다(null이 아니다, null≠0 원칙)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-06T12:00:00Z'));
    stubFetch({
      measurementConnections: [
        { key: 'beacon', status: 'has_data', last_seen_at: '2026-08-31T11:00:00Z', count_7d: 0, settings_path: null },
      ],
    });
    await mount('owner');
    const text = container.querySelector('[data-testid="measurement-beacon-status"]')?.textContent ?? '';
    expect(text).toContain('0');
  });

  it('utm=auto — 자동 부착 문구·콘텐츠 규칙 링크', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'utm', status: 'auto', last_seen_at: null, count_7d: null, settings_path: '/organization/content-rules' },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-utm-status"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementUtmAuto);
    const link = container.querySelector('[data-testid="measurement-utm-settings-link"]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/organization/content-rules');
  });

  it('utm=manual — 수동 규칙 문구', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'utm', status: 'manual', last_seen_at: null, count_7d: null, settings_path: '/organization/content-rules' },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-utm-status"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementUtmManual);
  });

  it('utm=off — 꺼짐 문구', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'utm', status: 'off', last_seen_at: null, count_7d: null, settings_path: '/organization/content-rules' },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-utm-status"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementUtmOff);
  });
});

// story #3583(Phase2·마케팅운영, 페드루 PO 確定 2026-09-06 · 유나 §13-9) — GA4 「고객
// 소유」 연결. status 4종: disconnected·property_pending·connected·needs_reauth.
// 낱말 자리 일부(행 라벨·속성 placeholder류)는 유나 §절 확定 前 자리표시자.
describe('OrganizationChannelsPage — GA4 연결(story #3583)', () => {
  it('disconnected — 「미연결」+연결 버튼(GA4 계정 연결), 속성 선택 UI는 없다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'disconnected', last_seen_at: null, count_7d: null, settings_path: null },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-status"]')?.textContent)
      .toBe(koMessages.channelConnect.channelStatusNotConnected);
    const btn = container.querySelector('[data-testid="measurement-ga4-authorize-button"]') as HTMLButtonElement;
    expect(btn.textContent).toBe(koMessages.channelConnect.channelConnectAction.replace('{channel}', 'GA4'));
    expect(container.querySelector('[data-testid="measurement-ga4-property-select"]')).toBeNull();
  });

  it('⭐disconnected — 연결 버튼 클릭 시 POST authorize 뒤 authorize_url로 전체 페이지 리다이렉트한다', async () => {
    const originalLocation = window.location;
    // jsdom의 location은 직접 대입이 안 막혀 있지 않으므로 href만 감시하는 대체 객체로 교체.
    Object.defineProperty(window, 'location', { value: { ...originalLocation, href: '' }, writable: true });
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'disconnected', last_seen_at: null, count_7d: null, settings_path: null },
      ],
      onGa4Authorize: () => ({ status: 200, body: { authorize_url: 'https://accounts.google.com/o/oauth2/mock-ga4' } }),
    });
    await mount('owner');
    const btn = container.querySelector('[data-testid="measurement-ga4-authorize-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(window.location.href).toBe('https://accounts.google.com/o/oauth2/mock-ga4');
    Object.defineProperty(window, 'location', { value: originalLocation, writable: true });
  });

  it('needs_reauth — 「재인증 필요」+「다시 연결」 버튼(disconnected와 같은 authorize 경로)', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'needs_reauth', last_seen_at: null, count_7d: null, settings_path: null },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-status"]')?.textContent)
      .toBe(koMessages.channelConnect.channelStatusReauthRequired);
    expect((container.querySelector('[data-testid="measurement-ga4-authorize-button"]') as HTMLButtonElement).textContent)
      .toBe(koMessages.channelConnect.channelReauthAction);
  });

  // story #3583 CHANGES(PO, PR#3935, 2026-09-06) — 계약 보강: needs_reauth에 reason이
  // 실리면 ConnectionRow와 같은 ReauthNote 낱말을 재사용한다. reason 없으면 note 0.
  it('⭐needs_reauth — reason이 있으면 ReauthNote 낱말이 그대로 뜬다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'needs_reauth', last_seen_at: null, count_7d: null, settings_path: null, reason: 'revoked' },
      ],
    });
    await mount('owner');
    expect(container.textContent).toContain(koMessages.channelConnect.channelReauthRevoked);
  });

  // story #3598(유나 §AC9 문구 確定 2026-09-06 15:44Z) — channelReauthError 교체 2 —
  // 「갱신에 실패했습니다」(reason=error가 갱신 문제라고 잘못 단정하던 옛 문구)를
  // 「이 연결로 지금 발행할 수 없어요 — 다시 연결해 주세요.」로(재연결로 풀린다고
  // 약속하지 않는다). story #3951(3595 표 후속, 유나 §⑤ 판정 2026-09-16) — ④(앱
  // 비활성)가 Graph 신호로 구별 불가하다는 그라운딩이 확定돼(developers.facebook.com
  // 공식 문서 재확認) 「다시 연결해 주세요」의 단정을 「다시 연결해 보세요」로
  // 완화(재연결이 항상 통한다고 거짓 약속하지 않는다).
  it('⭐#3598/#3951 — needs_reauth reason=error면 새 문구(발행 불가·재연결 유도·완화된 어미)가 뜬다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'needs_reauth', last_seen_at: null, count_7d: null, settings_path: null, reason: 'error' },
      ],
    });
    await mount('owner');
    expect(container.textContent).toContain(koMessages.channelConnect.channelReauthError);
    expect(container.textContent).not.toContain('갱신에 실패했습니다');
    expect(container.textContent).not.toContain('서버 응답');
  });

  // story #3951 — 유나 §⑤ 판정(전→후)을 값으로 고정(판정 선언은 테스트로 pin) —
  // 3문장이 「무슨 일 — 무엇을 하라」 한 형태로 통일됐는지 리터럴로 잠근다. ②·③
  // (권한 회수·페이지 연결 해제)은 안 가른다는 판정이라 channelReauthRevoked 하나가
  // 둘 다를 포괄하는 문장이어야 한다(별도 pin 불요 — 같은 키 재사용 자체가 그 증거).
  it('⭐#3951 — 유나 판정 문구 3종이 정확히 그 값으로 고정된다(ko)', () => {
    expect(koMessages.channelConnect.channelReauthExpired).toBe('연결이 만료됐어요 — 다시 연결해 주세요.');
    expect(koMessages.channelConnect.channelReauthRevoked).toBe('채널 쪽에서 연결이 끊겼어요 — 다시 연결해 주세요.');
    expect(koMessages.channelConnect.channelReauthError).toBe('이 연결로 지금 발행할 수 없어요 — 다시 연결해 주세요.');
  });

  // story #3951 — 유나가 별도 코멘트(2026-09-16 12:58Z, artifact 9ec22395)로 못박은
  // en.json 짝(「디디군이 영어 발명 안 하게」) — ko와 마찬가지로 리터럴 고정.
  it('⭐#3951 — 유나 판정 문구 3종이 정확히 그 값으로 고정된다(en)', () => {
    expect(enMessages.channelConnect.channelReauthExpired).toBe('This connection expired — please reconnect.');
    expect(enMessages.channelConnect.channelReauthRevoked).toBe('The channel disconnected this connection — please reconnect.');
    expect(enMessages.channelConnect.channelReauthError).toBe("You can't publish with this connection right now — try reconnecting.");
  });

  it('needs_reauth — reason이 없으면 note 자체를 안 그린다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'needs_reauth', last_seen_at: null, count_7d: null, settings_path: null },
      ],
    });
    await mount('owner');
    expect(container.textContent).not.toContain(koMessages.channelConnect.channelReauthExpired);
    expect(container.textContent).not.toContain(koMessages.channelConnect.channelReauthRevoked);
    expect(container.textContent).not.toContain(koMessages.channelConnect.channelReauthError);
  });

  it('⭐property_pending — 속성 목록을 자동으로 불러오고, 드롭다운+확인 버튼이 뜬다(연결 버튼은 없다)', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'property_pending', last_seen_at: null, count_7d: null, settings_path: null },
      ],
      ga4Properties: [{ property_id: 'p1', display_name: '뭉클랩 GA4' }, { property_id: 'p2', display_name: '테스트 속성' }],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-authorize-button"]')).toBeNull();
    const dropdown = container.querySelector('[data-testid="measurement-ga4-property-dropdown"]') as HTMLSelectElement;
    expect(dropdown).not.toBeNull();
    const optionLabels = Array.from(dropdown.options).map((o) => o.textContent);
    expect(optionLabels).toContain('뭉클랩 GA4');
    expect(optionLabels).toContain('테스트 속성');
    expect((container.querySelector('[data-testid="measurement-ga4-property-confirm"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('property_pending — 속성 목록 로드 실패면 실패 문구+「다시 시도」 버튼(드롭다운 없음)', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'property_pending', last_seen_at: null, count_7d: null, settings_path: null },
      ],
      ga4PropertiesFails: true,
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-properties-error"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="measurement-ga4-property-dropdown"]')).toBeNull();
    expect(container.querySelector('[data-testid="measurement-ga4-properties-retry-button"]')?.textContent)
      .toBe(koMessages.common.retry);
  });

  // 유나 CHANGES ④(PR#3935) — 자동 로딩이라 실패 시 「다시 시도」 버튼 없인 재시도할
  // 방법이 없다. 클릭하면 다시 부르고, 이번엔 성공하면 드롭다운이 뜬다.
  it('⭐property_pending — 「다시 시도」 클릭 시 목록을 다시 부른다(실패→성공)', async () => {
    let callCount = 0;
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'property_pending', last_seen_at: null, count_7d: null, settings_path: null },
      ],
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/measurement-connections/ga4/properties')) {
        callCount += 1;
        if (callCount === 1) return { ok: false, status: 500, json: async () => ({ data: null, error: { code: 'INTERNAL' } }) } as Response;
        return { ok: true, status: 200, json: async () => ({ data: [{ property_id: 'p1', display_name: '뭉클랩 GA4' }] }) } as Response;
      }
      return (originalFetch as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as typeof fetch;
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-properties-error"]')).not.toBeNull();
    const retryBtn = container.querySelector('[data-testid="measurement-ga4-properties-retry-button"]') as HTMLButtonElement;
    await act(async () => { retryBtn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="measurement-ga4-properties-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="measurement-ga4-property-dropdown"]')).not.toBeNull();
  });

  // 유나 CHANGES 필수①(PR#3935) — 속성 0개는 드롭다운(빈 목록) 대신 사유 문장.
  it('⭐property_pending — 속성이 0개면 드롭다운 대신 안내 문장(빈 드롭다운 금지)', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'property_pending', last_seen_at: null, count_7d: null, settings_path: null },
      ],
      ga4Properties: [],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-property-dropdown"]')).toBeNull();
    expect(container.querySelector('[data-testid="measurement-ga4-no-properties"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementGa4NoProperties);
  });

  it('⭐property_pending — 속성 선택 후 확인 클릭 → select 호출 → 같은 마운트에서 connected로 갱신된다', async () => {
    let selectedBody: unknown = null;
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'property_pending', last_seen_at: null, count_7d: null, settings_path: null },
      ],
      ga4Properties: [{ property_id: 'p1', display_name: '뭉클랩 GA4' }],
      onGa4Select: (body) => {
        selectedBody = body;
        return {
          status: 200, body: { ok: true },
          nextMeasurementConnections: [
            { key: 'ga4', status: 'connected', last_seen_at: null, count_7d: null, settings_path: null, property_id: 'p1', property_name: '뭉클랩 GA4' },
          ],
        };
      },
    });
    await mount('owner');
    const dropdown = container.querySelector('[data-testid="measurement-ga4-property-dropdown"]') as HTMLSelectElement;
    await act(async () => { dropdown.value = 'p1'; dropdown.dispatchEvent(new Event('change', { bubbles: true })); });
    const confirmBtn = container.querySelector('[data-testid="measurement-ga4-property-confirm"]') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);
    await act(async () => { confirmBtn.click(); });
    await flush();

    expect(selectedBody).toEqual({ property_id: 'p1' });
    expect(container.querySelector('[data-testid="measurement-ga4-status"]')?.textContent)
      .toBe(`${koMessages.channelConnect.channelStatusConnected} · 뭉클랩 GA4`);
  });

  it('⭐connected — 속성명이 상태 줄에 보이고, 「해제」 버튼 아래 상시 사유 문장이 있다(확인 대화상자 없음)', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'connected', last_seen_at: null, count_7d: null, settings_path: null, property_id: 'p1', property_name: '뭉클랩 GA4' },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-status"]')?.textContent)
      .toBe(`${koMessages.channelConnect.channelStatusConnected} · 뭉클랩 GA4`);
    expect((container.querySelector('[data-testid="measurement-ga4-disconnect-button"]') as HTMLButtonElement).textContent)
      .toBe(koMessages.channelConnect.channelDisconnectAction);
    expect(container.querySelector('[data-testid="measurement-ga4-disconnect-effect"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementGa4DisconnectEffect);
  });

  it('⭐connected — 해제 클릭 → DELETE 호출(확인 대화상자 없이 즉시) → 같은 마운트에서 disconnected로 갱신된다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'connected', last_seen_at: null, count_7d: null, settings_path: null, property_id: 'p1', property_name: '뭉클랩 GA4' },
      ],
      onGa4Disconnect: () => ({
        status: 200,
        nextMeasurementConnections: [{ key: 'ga4', status: 'disconnected', last_seen_at: null, count_7d: null, settings_path: null }],
      }),
    });
    await mount('owner');
    const disconnectBtn = container.querySelector('[data-testid="measurement-ga4-disconnect-button"]') as HTMLButtonElement;
    await act(async () => { disconnectBtn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="measurement-ga4-status"]')?.textContent)
      .toBe(koMessages.channelConnect.channelStatusNotConnected);
  });

  // 유나 CHANGES 필수②(PR#3935, §17-23 ⑤-1) — property_name이 없으면(구버전 응답 등)
  // 「연결됨 · 」 구분자까지 함께 뺀다.
  it('⭐connected — property_name이 없으면 구분자(·) 없이 「연결됨」만 뜬다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'connected', last_seen_at: null, count_7d: null, settings_path: null },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="measurement-ga4-status"]')?.textContent)
      .toBe(koMessages.channelConnect.channelStatusConnected);
  });

  // 유나 CHANGES ⑤(PR#3935, 3575 ⑤ 동형) — 응답 있음/응답 없음 두 문장.
  it('⭐해제 실패(응답 있음, 500) — 상태코드 문장이 뜬다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'connected', last_seen_at: null, count_7d: null, settings_path: null, property_id: 'p1', property_name: '뭉클랩 GA4' },
      ],
      onGa4Disconnect: () => ({ status: 500 }),
    });
    await mount('owner');
    const disconnectBtn = container.querySelector('[data-testid="measurement-ga4-disconnect-button"]') as HTMLButtonElement;
    await act(async () => { disconnectBtn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="measurement-ga4-action-error"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementGa4ActionFailedWithStatus.replace('{status}', '500'));
  });

  it('⭐해제 실패(응답 없음, 네트워크) — 연결 문장이 뜬다', async () => {
    stubFetch({
      measurementConnections: [
        { key: 'ga4', status: 'connected', last_seen_at: null, count_7d: null, settings_path: null, property_id: 'p1', property_name: '뭉클랩 GA4' },
      ],
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/measurement-connections/ga4') && init?.method === 'DELETE') {
        throw new TypeError('network error');
      }
      return (originalFetch as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as typeof fetch;
    await mount('owner');
    const disconnectBtn = container.querySelector('[data-testid="measurement-ga4-disconnect-button"]') as HTMLButtonElement;
    await act(async () => { disconnectBtn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="measurement-ga4-action-error"]')?.textContent)
      .toBe(koMessages.channelConnect.measurementGa4ActionFailedNoResponse);
  });
});

// story #3549(3547 BE·디디 계약, 유나 §13-8, PO 確定 2026-09-06) — Facebook Page
// 연결 화면. 새로 짓는 것은 「선택 대기」 얼굴 하나뿐(§13-8 그라운딩) — 연결
// 시작 카드·연결 카드·실패 문구 배선은 기존 것을 그대로 쓴다.
describe('OrganizationChannelsPage — Facebook Page 연결(story #3549)', () => {
  const FACEBOOK_AVAILABLE = [
    { channel: 'facebook', display_name: 'Facebook', credential_kind: 'oauth', kind: 'social' },
  ];

  function selectPendingQuery(
    candidates: { page_id: string; name: string }[], extra: Record<string, string> = {}, channel = 'facebook',
  ) {
    return new URLSearchParams({
      select_pending: channel, pending_id: 'pending-1',
      candidates: JSON.stringify(candidates), ...extra,
    });
  }

  it('⭐§13-8① — owner에게 앱 안내 한 줄이 연결 버튼 위에 뜬다(연결 0개, 선택 대기 아님)', async () => {
    stubFetch({ connections: [], availableChannels: FACEBOOK_AVAILABLE });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-facebook-app-guidance"]')?.textContent)
      .toBe(koMessages.channelConnect.channelConnectFacebookAppGuidance);
  });

  it('member는 앱 안내를 안 본다(연결 버튼 자체가 없는 사람에게 준비물을 알려도 할 일이 없다)', async () => {
    stubFetch({ connections: [], availableChannels: FACEBOOK_AVAILABLE });
    await mount('member');
    expect(container.querySelector('[data-testid="channel-connect-facebook-app-guidance"]')).toBeNull();
  });

  it('⭐§13-8② — 후보 2개면 라디오 목록(이름+ID)이 뜨고 기본 선택이 없다, 앱 안내는 이제 안 뜬다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([
      { page_id: 'p1', name: '우리 회사 페이지' }, { page_id: 'p2', name: '2호점' },
    ]));
    stubFetch({ connections: [], availableChannels: FACEBOOK_AVAILABLE });
    await mount('owner');
    const select = container.querySelector('[data-testid="channel-connect-facebook-select"]')!;
    expect(select.textContent).toContain('우리 회사 페이지');
    expect(select.textContent).toContain('p1');
    expect(select.textContent).toContain('2호점');
    const radios = select.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    expect(radios.length).toBe(2);
    expect([...radios].every((r) => !r.checked)).toBe(true);
    const submitBtn = container.querySelector('[data-testid="channel-connect-facebook-select-submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-connect-facebook-app-guidance"]')).toBeNull();
  });

  it('⭐§13-8② — 페이지를 고르면 버튼이 활성화되고, 「연결」을 누르면 select 호출 뒤 같은 자리가 연결 카드로 바뀐다(재로드 없이)', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([{ page_id: 'p1', name: '우리 회사 페이지' }]));
    let selectedBody: unknown = null;
    stubFetch({
      connections: [], availableChannels: FACEBOOK_AVAILABLE,
      onFacebookSelect: (body) => {
        selectedBody = body;
        return {
          status: 201,
          body: { id: 'conn-fb-1', channel: 'facebook', account_id: 'p1', account_label: '우리 회사 페이지', status: 'active', credential_kind: 'oauth' },
          nextConnections: [{ ...CONNECTION_ACTIVE, id: 'conn-fb-1', channel: 'facebook', account_id: 'p1', account_label: '우리 회사 페이지' }],
        };
      },
    });
    await mount('owner');
    const radio = container.querySelector('input[type="radio"][value="p1"]') as HTMLInputElement;
    await act(async () => { radio.click(); });
    const submitBtn = container.querySelector('[data-testid="channel-connect-facebook-select-submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => { submitBtn.click(); });
    await flush();
    expect(selectedBody).toEqual({ pending_id: 'pending-1', page_id: 'p1' });
    expect(container.querySelector('[data-testid="channel-connect-facebook-select"]')).toBeNull();
    expect(container.textContent).toContain('우리 회사 페이지');
  });

  // 페드루 QA(2026-09-06) — FacebookPageSelectCard 자체의 owner 게이트가 호출부의
  // isOwnerStrict 조건과 중복이면 뮤테이션으로 안 걸리는 죽은 코드다(PastedSecretConnectCard
  // 선례 그대로 — owner 판정은 카드 안에서 진다, 호출부가 한 번 더 안 거른다). member도
  // 이 카드까지는 도달하되 카드 안에서 사유만 본다.
  it('member는 선택 대기 상태에서도 라디오 목록이 아니라 owner 전용 사유만 본다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([{ page_id: 'p1', name: '우리 회사 페이지' }]));
    stubFetch({ connections: [], availableChannels: FACEBOOK_AVAILABLE });
    await mount('member');
    expect(container.querySelector('[data-testid="channel-connect-facebook-select"]')).toBeNull();
    expect(container.textContent).toContain(
      koMessages.channelConnect.channelConnectOwnerOnlyReason.replace('{channel}', 'Facebook'),
    );
  });

  it('⭐§13-8③ — 후보 0개는 두 원인을 하나로 뭉치지 않은 문구를 보인다(선택 UI 없음)', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([]));
    stubFetch({ connections: [], availableChannels: FACEBOOK_AVAILABLE });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-facebook-no-pages"]')?.textContent)
      .toBe(koMessages.channelConnect.channelConnectFacebookNoPages);
    expect(container.querySelector('[data-testid="channel-connect-facebook-select"]')).toBeNull();
  });

  it.each([
    ['CHANNEL_OAUTH_PENDING_SELECTION_NOT_FOUND'],
    ['CHANNEL_OAUTH_PENDING_SELECTION_EXPIRED'],
    ['CHANNEL_OAUTH_PENDING_SELECTION_FORBIDDEN'],
  ] as const)('⭐§13-8④ — select 실패 %s는 「다시 연결」(기존 재인증 낱말 재사용)로 안내한다', async (code) => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([{ page_id: 'p1', name: 'X' }]));
    stubFetch({
      connections: [], availableChannels: FACEBOOK_AVAILABLE,
      onFacebookSelect: () => ({ status: 404, body: { error: { code } } }),
    });
    await mount('owner');
    const radio = container.querySelector('input[type="radio"][value="p1"]') as HTMLInputElement;
    await act(async () => { radio.click(); });
    await act(async () => { (container.querySelector('[data-testid="channel-connect-facebook-select-submit"]') as HTMLButtonElement).click(); });
    await flush();
    const errorBlock = container.querySelector('[data-testid="channel-connect-facebook-select-error"]')!;
    expect(errorBlock.textContent).toContain(koMessages.channelConnect.channelConnectFacebookSelectGone);
    const reauthLink = errorBlock.querySelector('a');
    expect(reauthLink?.textContent).toBe(koMessages.channelConnect.channelReauthAction);
    expect(reauthLink?.getAttribute('href')).toBe('/api/oauth-channel/authorize?org=org-1&channel=facebook');
  });

  // 페드루 PO REQUIRED 2(#3905 리뷰, 유나 §13-8④-b 채택, 2026-09-06) — 503과
  // INVALID_PAGE는 원인이 다르니 서버 message를 더는 그대로 보여주지 않고 고정
  // 두 문장으로 가른다. 503은 같은 페이지 재시도가 뜻이 있어 「다시 시도」 유지 —
  // 이 화면엔 자동 재시도가 없어 §22-15의 "다시 시도" 금지 사유가 안 걸린다.
  it('⭐§13-8④-b — select 실패 PROVIDER_UNAVAILABLE(503)은 고정 문장+「다시 시도」로 같은 페이지를 재전송한다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([{ page_id: 'p1', name: 'X' }]));
    let attempts = 0;
    let lastBody: unknown = null;
    stubFetch({
      connections: [], availableChannels: FACEBOOK_AVAILABLE,
      onFacebookSelect: (body) => {
        attempts += 1;
        lastBody = body;
        return { status: 503, body: { error: { code: 'CHANNEL_OAUTH_PROVIDER_UNAVAILABLE', message: '서버 메시지(이제 안 씀)' } } };
      },
    });
    await mount('owner');
    const radio = container.querySelector('input[type="radio"][value="p1"]') as HTMLInputElement;
    await act(async () => { radio.click(); });
    await act(async () => { (container.querySelector('[data-testid="channel-connect-facebook-select-submit"]') as HTMLButtonElement).click(); });
    await flush();
    const errorBlock = container.querySelector('[data-testid="channel-connect-facebook-select-error"]')!;
    expect(errorBlock.textContent).toContain(koMessages.channelConnect.channelConnectFacebookSelectProviderUnavailable);
    expect(errorBlock.querySelector('a')).toBeNull();
    const retryBtn = errorBlock.querySelector('button') as HTMLButtonElement;
    expect(retryBtn.textContent).toBe(koMessages.channelConnect.channelConnectFacebookSelectRetryCta);
    await act(async () => { retryBtn.click(); });
    await flush();
    expect(attempts).toBe(2);
    expect(lastBody).toEqual({ pending_id: 'pending-1', page_id: 'p1' });
  });

  it('⭐§13-8④-b — select 실패 INVALID_PAGE는 고정 문장을 보이며 라디오 목록으로 돌아가고 선택이 해제된다(같은 실패로 가는 버튼 금지, 재시도 CTA 없음)', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([
      { page_id: 'p1', name: 'X' }, { page_id: 'p2', name: 'Y' },
    ]));
    stubFetch({
      connections: [], availableChannels: FACEBOOK_AVAILABLE,
      onFacebookSelect: () => ({ status: 400, body: { error: { code: 'CHANNEL_OAUTH_PENDING_SELECTION_INVALID_PAGE' } } }),
    });
    await mount('owner');
    const radioP1 = container.querySelector('input[type="radio"][value="p1"]') as HTMLInputElement;
    await act(async () => { radioP1.click(); });
    await act(async () => { (container.querySelector('[data-testid="channel-connect-facebook-select-submit"]') as HTMLButtonElement).click(); });
    await flush();

    // 별도 에러 화면이 아니라 라디오 목록 그대로 — 재시도 버튼도 없다.
    expect(container.querySelector('[data-testid="channel-connect-facebook-select-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-connect-facebook-select-invalid-page"]')?.textContent)
      .toBe(koMessages.channelConnect.channelConnectFacebookSelectInvalidPage);
    const radios = container.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    expect([...radios].every((r) => !r.checked)).toBe(true);
    const submitBtn = container.querySelector('[data-testid="channel-connect-facebook-select-submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // 다른 페이지를 고르면 문구가 사라지고 다시 제출할 수 있다.
    const radioP2 = container.querySelector('input[type="radio"][value="p2"]') as HTMLInputElement;
    await act(async () => { radioP2.click(); });
    expect(container.querySelector('[data-testid="channel-connect-facebook-select-invalid-page"]')).toBeNull();
    expect(submitBtn.disabled).toBe(false);
  });

  // 페드루 PO REQUIRED 1(#3905 리뷰, 2026-09-06) — 실 Meta App Review 前엔
  // facebook_sandbox가 §13-8 라이브 검증(AC5)의 유일한 길이다. 카드·앱 안내·
  // select BFF 전부 channel 문자열이 아니라 kind 판별자만 보게 채널 무관이어야
  // 한다(디디 PR#3904 실측: select는 pending.channel로 어댑터를 뽑지 URL로 안
  // 가른다 — channel_connections.py:661/663/687, facebook_sandbox pending도
  // 같은 리터럴 /facebook/select로 통과).
  const FACEBOOK_SANDBOX_AVAILABLE = [
    { channel: 'facebook_sandbox', display_name: 'Facebook Page Sandbox', credential_kind: 'oauth', kind: 'social' },
  ];

  it('facebook_sandbox — 앱 안내·선택 대기 얼굴이 facebook과 동형으로 뜬다(채널 문자열이 아니라 kind만 본다)', async () => {
    stubFetch({ connections: [], availableChannels: FACEBOOK_SANDBOX_AVAILABLE });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-facebook-app-guidance"]')?.textContent)
      .toBe(koMessages.channelConnect.channelConnectFacebookAppGuidance);
  });

  it('facebook_sandbox — select_pending=facebook_sandbox면 그 채널 카드에서만 라디오 목록이 뜬다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery(
      [{ page_id: 'sandbox-page-1', name: 'Sandbox Page 1' }], {}, 'facebook_sandbox',
    ));
    stubFetch({ connections: [], availableChannels: FACEBOOK_SANDBOX_AVAILABLE });
    await mount('owner');
    const select = container.querySelector('[data-testid="channel-connect-facebook-select"]')!;
    expect(select.textContent).toContain('Sandbox Page 1');
  });

  it('facebook_sandbox — 선택 성공 시 select 호출이 (stubFetch의 literal /facebook/select 라우팅에) 맞아 카드가 연결 행으로 바뀐다(디디 PR#3904 실측 — pending.channel로 어댑터를 뽑지 URL 세그먼트로 안 가른다)', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery(
      [{ page_id: 'sandbox-page-1', name: 'Sandbox Page 1' }], {}, 'facebook_sandbox',
    ));
    let selectCalled = false;
    stubFetch({
      connections: [], availableChannels: FACEBOOK_SANDBOX_AVAILABLE,
      onFacebookSelect: (body) => {
        selectCalled = true;
        return {
          status: 201,
          body: { id: 'conn-fbs-1', channel: 'facebook_sandbox', account_id: (body as { page_id: string }).page_id, account_label: 'Sandbox Page 1', status: 'active', credential_kind: 'oauth' },
          nextConnections: [{ ...CONNECTION_ACTIVE, id: 'conn-fbs-1', channel: 'facebook_sandbox', account_id: 'sandbox-page-1', account_label: 'Sandbox Page 1' }],
        };
      },
    });
    await mount('owner');
    const radio = container.querySelector('input[type="radio"][value="sandbox-page-1"]') as HTMLInputElement;
    await act(async () => { radio.click(); });
    await act(async () => { (container.querySelector('[data-testid="channel-connect-facebook-select-submit"]') as HTMLButtonElement).click(); });
    await flush();
    // stubFetch는 url.includes('/channel-connections/facebook/select')일 때만
    // onFacebookSelect를 태운다 — 이게 true라는 사실 자체가 카드의 실제 호출이
    // 리터럴 facebook 세그먼트를 쓴다는 증거다(channel prop='facebook_sandbox'인데도).
    expect(selectCalled).toBe(true);
    expect(container.querySelector('[data-testid="channel-connect-facebook-select"]')).toBeNull();
    expect(container.textContent).toContain('Sandbox Page 1');
  });
});

// story #3806 PR 7(페드루 PO 確定 2026-09-11, 「적기만 아니라 3806 첫 출시 결함」) —
// meta_ads/ads_sandbox도 콜백이 광고 계정 2개 이상이면 같은 「선택 대기」 갈래를
// 타는데(channel_connections.py `_meta_ads_channel_connection_callback`), 이 화면의
// 선택 카드가 isFacebookOauthChannel로만 게이트돼 있어 안 뜨던 결함의 회귀 가드
// (실 Meta 계정도 보통 계정이 여럿이라 라이브에서도 막히는 결함이었다).
describe('OrganizationChannelsPage — 광고 계정 연결 「선택 대기」(story #3806 PR 7)', () => {
  const ADS_SANDBOX_AVAILABLE = [
    { channel: 'ads_sandbox', display_name: 'Ads Sandbox', credential_kind: 'oauth', kind: 'social' },
  ];

  // story #3806 PR 7(페드루 PO 리뷰 2026-09-11 14:16Z 실측 — 진짜 결함) — 위 stubFetch가
  // url.includes()로 global.fetch를 통째로 가로채기 때문에, 아래 테스트들은 실제 Next.js
  // BFF 라우트 파일이 존재하는지와 무관하게 항상 초록이었다(그 파일이 없으면 브라우저에서
  // 404가 났는데도 이 스위트는 못 잡음 — 실측: meta-ads/select/route.ts가 처음엔 아예
  // 없었다). fetch mock으로는 못 잡는 이 갭을 route-ia-cleanup-3167.test.ts와 동형인
  // existsSync 핀으로 별도 고정한다(파일이 사라지면 이 한 줄이 즉시 RED).
  it('⭐meta-ads/select BFF 라우트 파일이 실제로 존재한다(facebook/select와 동형 — fetch mock이 못 잡는 갭)', () => {
    const routeFile = join(__dirname, '../../../api/organizations/[id]/channel-connections/meta-ads/select/route.ts');
    expect(existsSync(routeFile)).toBe(true);
  });

  // Facebook describe 블록의 selectPendingQuery와 동형(그 함수는 그 describe
  // 스코프에 갇혀 있어 재사용 불가 — 새 이름으로 로컬 복제, candidate 축만 account_id).
  function selectPendingQuery(
    candidates: { account_id: string; name: string }[], extra: Record<string, string> = {}, channel = 'ads_sandbox',
  ) {
    return new URLSearchParams({
      select_pending: channel, pending_id: 'pending-1',
      candidates: JSON.stringify(candidates), ...extra,
    });
  }

  it('⭐ads_sandbox — select_pending=ads_sandbox면 계정 2개 라디오 목록(이름+id)이 뜬다(정정 前엔 isFacebookOauthChannel 게이트에 막혀 0)', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery(
      [{ account_id: 'sandbox-ads-account-1', name: 'Sandbox Ads Account 1' }, { account_id: 'sandbox-ads-account-2', name: 'Sandbox Ads Account 2' }],
      {}, 'ads_sandbox',
    ));
    stubFetch({ connections: [], availableChannels: ADS_SANDBOX_AVAILABLE });
    await mount('owner');
    const select = container.querySelector('[data-testid="channel-connect-ad-account-select"]')!;
    expect(select).not.toBeNull();
    expect(select.textContent).toContain('Sandbox Ads Account 1');
    expect(select.textContent).toContain('sandbox-ads-account-1');
    expect(select.textContent).toContain('Sandbox Ads Account 2');
    const radios = select.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    expect(radios.length).toBe(2);
    // 「광고 계정」 낱말 분기(페드루 PO 요청 — 페이지/계정 문구 분기) — Facebook Page
    // 낱말이 아니라 광고 계정 낱말이 뜬다.
    expect(select.textContent).toContain(koMessages.channelConnect.channelConnectAdAccountSelectInstruction);
    expect(select.textContent).not.toContain(koMessages.channelConnect.channelConnectFacebookSelectInstruction);
  });

  it('⭐ads_sandbox — 계정을 고르면 `meta-ads/select`(account_id 축)로 제출되고 같은 자리가 연결 행으로 바뀐다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery(
      [{ account_id: 'sandbox-ads-account-1', name: 'Sandbox Ads Account 1' }], {}, 'ads_sandbox',
    ));
    let selectedBody: unknown = null;
    stubFetch({
      connections: [], availableChannels: ADS_SANDBOX_AVAILABLE,
      onMetaAdsSelect: (body) => {
        selectedBody = body;
        return {
          status: 201,
          body: { id: 'conn-ads-1', channel: 'ads_sandbox', account_id: 'sandbox-ads-account-1', account_label: 'Sandbox Ads Account 1', status: 'active', credential_kind: 'oauth' },
          nextConnections: [{ ...CONNECTION_ACTIVE, id: 'conn-ads-1', channel: 'ads_sandbox', account_id: 'sandbox-ads-account-1', account_label: 'Sandbox Ads Account 1' }],
        };
      },
    });
    await mount('owner');
    const radio = container.querySelector('input[type="radio"][value="sandbox-ads-account-1"]') as HTMLInputElement;
    await act(async () => { radio.click(); });
    const submitBtn = container.querySelector('[data-testid="channel-connect-ad-account-select-submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => { submitBtn.click(); });
    await flush();
    // stubFetch는 url.includes('/channel-connections/meta-ads/select')일 때만
    // onMetaAdsSelect를 태운다 — page_id가 아니라 account_id 바디로 제출한다는
    // 증거(facebook/select와 다른 계약).
    expect(selectedBody).toEqual({ pending_id: 'pending-1', account_id: 'sandbox-ads-account-1' });
    expect(container.querySelector('[data-testid="channel-connect-ad-account-select"]')).toBeNull();
    expect(container.textContent).toContain('Sandbox Ads Account 1');
  });

  it('ads_sandbox — 후보 0개는 광고 계정 전용 문구(페이지 문구 아님)를 보인다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([], {}, 'ads_sandbox'));
    stubFetch({ connections: [], availableChannels: ADS_SANDBOX_AVAILABLE });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-ad-account-no-accounts"]')?.textContent)
      .toBe(koMessages.channelConnect.channelConnectAdAccountNoAccounts);
    expect(container.querySelector('[data-testid="channel-connect-ad-account-select"]')).toBeNull();
  });

  it('ads_sandbox — select 실패 INVALID_ACCOUNT는 광고 계정 전용 문구를 보이며 선택이 해제된다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery(
      [{ account_id: 'a1', name: 'X' }, { account_id: 'a2', name: 'Y' }], {}, 'ads_sandbox',
    ));
    stubFetch({
      connections: [], availableChannels: ADS_SANDBOX_AVAILABLE,
      onMetaAdsSelect: () => ({ status: 400, body: { error: { code: 'CHANNEL_OAUTH_PENDING_SELECTION_INVALID_ACCOUNT' } } }),
    });
    await mount('owner');
    const radioA1 = container.querySelector('input[type="radio"][value="a1"]') as HTMLInputElement;
    await act(async () => { radioA1.click(); });
    await act(async () => { (container.querySelector('[data-testid="channel-connect-ad-account-select-submit"]') as HTMLButtonElement).click(); });
    await flush();
    expect(container.querySelector('[data-testid="channel-connect-ad-account-select-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-connect-ad-account-select-invalid-account"]')?.textContent)
      .toBe(koMessages.channelConnect.channelConnectAdAccountSelectInvalidAccount);
    const submitBtn = container.querySelector('[data-testid="channel-connect-ad-account-select-submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
  });

  // story #3806 PR 7(페드루 PO 리뷰 2026-09-11 14:16Z 실측 — 실사고) — BFF 라우트가
  // 없어 404가 났을 때(또는 그 어떤 알려진 코드도 아닌 실패) 카드가 «눌렀는데 아무 일도
  // 없음»으로 남던 결함의 회귀 가드. body에 error.code가 없는 실패(HTML 404·5xx류와
  // 같은 급)를 흉내 — 라디오 목록·선택은 그대로 유지되고(재시도 가능) 오류 문장이 뜬다.
  it('⭐ads_sandbox — 알려진 코드가 아닌 실패(404 등)는 빈 반응이 아니라 오류 문장을 보이고 선택·목록을 유지한다', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery(
      [{ account_id: 'a1', name: 'X' }], {}, 'ads_sandbox',
    ));
    stubFetch({
      connections: [], availableChannels: ADS_SANDBOX_AVAILABLE,
      onMetaAdsSelect: () => ({ status: 404, body: {} }),
    });
    await mount('owner');
    const radioA1 = container.querySelector('input[type="radio"][value="a1"]') as HTMLInputElement;
    await act(async () => { radioA1.click(); });
    await act(async () => { (container.querySelector('[data-testid="channel-connect-ad-account-select-submit"]') as HTMLButtonElement).click(); });
    await flush();
    expect(container.querySelector('[data-testid="channel-connect-select-unknown-error"]')?.textContent)
      .toBe(koMessages.channelConnect.channelConnectSelectUnknownError);
    // 목록·선택 유지 — 재시도 가능(빈 반응이 아니되 라디오를 다시 고르게 강요하지 않는다).
    expect(radioA1.checked).toBe(true);
    const submitBtn = container.querySelector('[data-testid="channel-connect-ad-account-select-submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
  });

  it('member는 ads_sandbox 선택 대기 상태에서도 라디오 목록이 아니라 owner 전용 사유만 본다(광고 계정 채널 낱말표 등재 확認)', async () => {
    useSearchParamsMock.mockReturnValue(selectPendingQuery([{ account_id: 'a1', name: 'X' }], {}, 'ads_sandbox'));
    stubFetch({ connections: [], availableChannels: ADS_SANDBOX_AVAILABLE });
    await mount('member');
    expect(container.querySelector('[data-testid="channel-connect-ad-account-select"]')).toBeNull();
    expect(container.textContent).toContain(
      koMessages.channelConnect.channelConnectOwnerOnlyReason.replace('{channel}', koMessages.channelConnect.channelLabelAdsSandbox),
    );
  });
});

// story #3743(UI 재설계 ③, 페드루 PO 決) — 헤더 주 액션 「앱 인증 정보 등록」. 공유 stubFetch는
// credentials가 전 채널 공용이라(url.includes만 봄) 채널별로 다른 effective_source를 못
// 만든다 — 이 describe만 자체 fetch mock을 쓴다.
describe('OrganizationChannelsPage — 헤더 주 액션(story #3743)', () => {
  function stubFetchPerChannel(channels: { channel: string; effectiveSource: 'org' | 'platform' | 'none' }[]) {
    const availableChannels = channels.map((c) => ({ channel: c.channel, display_name: c.channel, credential_kind: 'oauth', kind: 'social' }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/available-channels')) return { ok: true, status: 200, json: async () => ({ data: availableChannels }) } as Response;
      if (url.includes('/app-credentials')) {
        const seg = channels.find((c) => url.includes(`/${c.channel}/app-credentials`));
        return { ok: true, status: 200, json: async () => ({ data: { configured: false, app_id_suffix: null, effective_source: seg?.effectiveSource ?? 'platform' } }) } as Response;
      }
      if (url.includes('/measurement-connections')) return { ok: true, status: 200, json: async () => ({ data: [] }) } as Response;
      if (url.includes('/org-members')) return { ok: false, status: 403, json: async () => ({ data: null, error: {} }) } as Response;
      if (url.includes('/channel-connections')) return { ok: true, status: 200, json: async () => ({ data: [] }) } as Response;
      return { ok: false, status: 404, json: async () => ({ data: null, error: {} }) } as Response;
    }));
  }

  // jsdom이 scrollIntoView를 구현 안 해(goToChannel의 ?. 가드가 기본 조용히 건너뛴다) —
  // 아래 두 테스트만 스파이로 갈아 호출 자체를 잰다. 다른 테스트 파일로 새는 것을
  // 막기 위해 이 describe 블록 안에서만 되돌린다.
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  // 4913 C1 후속(PO 판정) — 머리 «앱 자격 등록 ▾»는 행마다 있는 «앱 인증 정보 등록» 단추와 «같은 일»(그 채널 행으로 스크롤 + 펼침)이라 걷었다: 한 자리 = 행 단추.
  // 옛 머리 단추 시험은 같은 의도를 행 단추로 옮겨 그대로 지킨다(owner 전용 · 미등록일 때만 · 누르면 그 행 펼침 + 스크롤 · 둘 이상이어도 각 행이 자기 단추).
  const registerBtns = () => [...container.querySelectorAll('[data-testid="channel-row-primary-register"]')] as HTMLButtonElement[];

  it('⭐머리(PageHead)에는 «앱 인증 정보 등록» 단추가 없다 — 그 일은 행마다 있는 단추 한 자리다(같은 일을 두 자리에 세우지 않는다)', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'none' }]);
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-connect-header-register-action"]')).toBeNull();
    expect(container.querySelector('[data-slot="ds-page-head"] button')).toBeNull();
    expect(registerBtns()).toHaveLength(2);
  });

  it('⭐행마다 «앱 인증 정보 등록» 단추의 접근 이름에 채널 이름이 든다(옛 머리 메뉴가 항목마다 채널 이름을 가졌던 것 — 보조기술 단추 목록에서 같은 이름이 되지 않게)', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'none' }]);
    await mount('owner');
    const names = registerBtns().map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(2);
    expect(names[0]).toContain(koMessages.channelConnect.channelThreads);
    expect(names[1]).toContain(koMessages.channelConnect.channelLabelFacebook);
    for (const n of names) expect(n).toContain(koMessages.channelConnect.appCredentialsRegisterAction);
  });

  it('⭐비-소유자는 미등록 채널이 있어도 «앱 인증 정보 등록» 단추가 어디에도 안 보인다(owner 전용, §5-2)', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }]);
    await mount('member');
    expect(registerBtns()).toHaveLength(0);
  });

  it('⭐미등록(effective_source=none) oauth 채널이 0개면 «앱 인증 정보 등록» 행 단추 자체를 안 그린다(그려진 컨트롤=할 수 있다는 약속)', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'platform' }]);
    await mount('owner');
    expect(registerBtns()).toHaveLength(0);
  });

  it('⭐미등록 1개 — 그 행의 단추 하나(메뉴 없음)를 누르면 그 채널 행이 펼쳐지고 scrollIntoView가 불린다', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'org' }]);
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    await mount('owner');
    expect(registerBtns()).toHaveLength(1);
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-section-body"]')).toBeNull();
    await act(async () => { registerBtns()[0]!.click(); });
    await flush();
    expect(scrollSpy).toHaveBeenCalled();
    const threadsSection = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelThreads));
    expect(threadsSection?.querySelector('[data-testid="channel-section-body"]')).not.toBeNull();
  });

  it('⭐미등록 2개 이상 — 각 행이 자기 단추를 갖고, 둘째 행 단추는 그 채널 행만 펼치고 scrollIntoView가 불린다', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'none' }]);
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    await mount('owner');
    expect(registerBtns()).toHaveLength(2);
    await act(async () => { registerBtns()[1]!.click(); });
    await flush();
    expect(scrollSpy).toHaveBeenCalled();
    const facebookSection = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelLabelFacebook));
    expect(facebookSection?.querySelector('[data-testid="channel-section-body"]')).not.toBeNull();
    const threadsSection = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelThreads));
    expect(threadsSection?.querySelector('[data-testid="channel-section-body"]')).toBeNull();
  });

  // 4913 C1 후속(PO 판정) — «같은 말 세 자리»: 설정 미완 사유는 채널마다 같은 문장이라 둘 이상이면 목록 위에 한 번만.
  const REASON = koMessages.channelConnect.channelConfigIncompleteReason;
  const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

  it('⭐설정 미완 채널이 둘 이상이면 사유 문장은 목록 위에 «한 번만» 서고 행 아래에는 안 선다', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'none' }, { channel: 'instagram', effectiveSource: 'none' }]);
    await mount('owner');
    const once = container.querySelector('[data-testid="channel-config-incomplete-once"]')!;
    expect(once.textContent).toBe(REASON);
    expect(occurrences(container.textContent ?? '', REASON)).toBe(1);
    for (const sec of container.querySelectorAll('[data-testid="channel-section"]')) expect(sec.textContent).not.toContain(REASON);
    // 칩(«설정 미완»)은 행마다 그대로 — 사유만 한 번이다
    expect(container.querySelectorAll('[data-status-chip="config_incomplete"]')).toHaveLength(3);
  });

  it('⭐설정 미완 채널이 하나면 목록 위 줄은 없고 그 행 아래에 사유가 그대로 선다(행마다 다른 사유일 때만 행 아래라는 규칙의 한 행 경우)', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'org' }]);
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-config-incomplete-once"]')).toBeNull();
    const threads = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelThreads))!;
    expect(threads.querySelector('[data-slot="ds-row-footnote"]')!.textContent).toContain(REASON);
    expect(occurrences(container.textContent ?? '', REASON)).toBe(1);
  });

  it('⭐연결이 이미 있는 채널은 «설정 미완» 개수에 안 센다 — 미등록 채널이 하나뿐이면 목록 위 줄 없이 그 행 아래에 사유', async () => {
    stubFetch({
      connections: [{ ...CONNECTION_ACTIVE, id: 'conn-fb', channel: 'facebook', account_label: '@fb' }],
      credentials: { configured: false, app_id_suffix: null, effective_source: 'none' },
      availableChannels: [
        { channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' },
        { channel: 'facebook', display_name: 'Facebook', credential_kind: 'oauth', kind: 'social' },
      ],
    });
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-config-incomplete-once"]')).toBeNull();
    const threads = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelThreads))!;
    expect(threads.querySelector('[data-slot="ds-row-footnote"]')!.textContent).toContain(REASON);
  });

  it('⭐행마다 다른 사유(예: facebook 앱 안내)는 행 아래에 그대로 서고, 한 번만 규칙은 같은 «설정 미완» 문장에만 건다', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'instagram', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'org' }]);
    await mount('owner');
    expect(container.querySelector('[data-testid="channel-config-incomplete-once"]')!.textContent).toBe(REASON); // 설정 미완 둘 → 위 한 줄
    const facebook = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelLabelFacebook))!;
    expect(facebook.querySelector('[data-slot="ds-row-footnote"]')!.textContent).toContain(koMessages.channelConnect.channelConnectFacebookAppGuidance); // 이 행만의 사유는 행 아래
    expect(occurrences(container.textContent ?? '', REASON)).toBe(1);
  });

  // 카디르 QA changes(#4090 리뷰) — 「펼침은 페이지당 1행」을 재는 테스트 0이었다(두
  // 행 연속 펼쳐도 전체 초록). expandedChannel이 페이지 레벨 단일값이라는 계약을 직접
  // pin — 되돌리면(채널별 로컬 expanded state로 바꾸면) RED.
  it('⭐행 A를 펼친 뒤 행 B의 다음 발을 누르면 A는 접히고 B만 펼쳐진다(펼침은 페이지당 1행)', async () => {
    stubFetchPerChannel([{ channel: 'threads', effectiveSource: 'none' }, { channel: 'facebook', effectiveSource: 'none' }]);
    await mount('owner');
    const registerBtns = () => [...container.querySelectorAll('[data-testid="channel-row-primary-register"]')] as HTMLButtonElement[];
    await act(async () => { registerBtns()[0]!.click(); });
    await flush();
    expect(container.querySelectorAll('[data-testid="channel-section-body"]')).toHaveLength(1);
    const threadsSection = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelThreads));
    expect(threadsSection?.querySelector('[data-testid="channel-section-body"]')).not.toBeNull();

    await act(async () => { registerBtns()[1]!.click(); });
    await flush();
    // 여전히 1행만 — threads가 아니라 facebook으로 바뀐다.
    expect(container.querySelectorAll('[data-testid="channel-section-body"]')).toHaveLength(1);
    expect(threadsSection?.querySelector('[data-testid="channel-section-body"]')).toBeNull();
    const facebookSection = [...container.querySelectorAll('[data-testid="channel-section"]')].find((el) => el.textContent?.includes(koMessages.channelConnect.channelLabelFacebook));
    expect(facebookSection?.querySelector('[data-testid="channel-section-body"]')).not.toBeNull();
  });
});

// story #3743(유나 定, 페드루 PO 決 — 72h 아님, 48h 그대로·문구는 실값 N일) — 만료 임박
// 노트가 실제 남은 일수를 낱말로 보인다.
describe('OrganizationChannelsPage — 만료 임박 실값(story #3743)', () => {
  it('⭐24시간 이내면 「오늘」, 그 외는 실 일수(예: 2일 뒤)', async () => {
    const soon = new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString(); // 20시간 뒤
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'active', token_expires_at: soon, can_auto_refresh: false }] });
    await mount('owner');
    expect(container.textContent).toContain(koMessages.channelConnect.channelExpiringToday);
  });

  it('⭐N일 남았으면 그 실값이 뜬다(지어낸 날짜 문구 없음 — 임계 48h 안쪽에서 47h=1일)', async () => {
    // connection-status.ts 임계(48h)를 넘으면 애초에 expiring_soon이 안 뜬다(connected로
    // 판정) — 47h는 그 안쪽이면서 floor(47/24)=1로 정확히 "1일 뒤"를 낸다(경계값 47h에
    // 붙어 있는 48h 자체를 테스트에 쓰면 밀리초 타이밍에 따라 흔들린다).
    const in47h = new Date(Date.now() + 47 * 60 * 60 * 1000).toISOString();
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'active', token_expires_at: in47h, can_auto_refresh: false }] });
    await mount('owner');
    expect(container.textContent).toContain(koMessages.channelConnect.channelExpiringDaysCount.replace('{count}', '1'));
  });

  // story #3808(페드루 PO 지적 2026-09-12 18:31Z, 배포 82 픽셀 a117f726 실측) — x_sandbox/
  // youtube_sandbox 행이 자동 갱신 가능한 토큰인데도 「만료 임박」(경고) 칩을 냈다. 규율=
  // 「연결 상태 칩은 사람이 고쳐야 풀리는 것에만」 — can_auto_refresh=true면 칩은 「연결됨」
  // 그대로, 부연 문장만 정보성으로 남아야 한다(위 두 테스트의 can_auto_refresh=false 갈래와
  // 대구 — 같은 임박 만료라도 칩 색이 갈린다).
  it('⭐can_auto_refresh=true면 만료 임박이어도 칩은 「연결됨」 그대로 — 부연 문장만 정보성으로 남는다', async () => {
    const soon = new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString(); // 20시간 뒤
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'active', token_expires_at: soon, can_auto_refresh: true }] });
    await mount('owner');
    // 연결 1개면 행 칩은 숨고 헤더 칩만 그린다(showStatusChip 관례, 위 731행대 선례와 동형).
    const headerChip = container.querySelector('[data-status-chip]');
    expect(headerChip?.getAttribute('data-status-chip')).toBe('connected');
    expect(container.querySelector('[data-status-chip="expiring_soon"]')).toBeNull();
    // 부연 문장(정보성)은 여전히 뜬다 — channelExpiringInfoNote 축(자동으로 갱신돼요).
    expect(container.textContent).toContain(koMessages.channelConnect.channelExpiringToday);
    expect(container.textContent).toContain('자동으로 갱신돼요');
  });
});

// ── 4913(UI-R5) C판 — 채널 연결이 «한 쪽 틀» 안에 선다: 제목은 위 막대 · 본문은 reading 틀 · 채널 목록은 RowList(우클릭 = «⋯» · 더블클릭 · Enter · Esc) · 행 아래 늘 서는 사유(footnote) ──
describe('OrganizationChannelsPage — 한 쪽 틀(4913 C판)', () => {
  const GUIDE = koMessages.channelConnect;
  const menuLabels = () => [...document.body.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent);
  const rowOf = (channelKey: string) => container.querySelector<HTMLElement>(`#channel-row-${channelKey}`)!;
  const keyOn = (el: Element, k: string) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });

  it('⭐제목은 위 막대의 h1 하나뿐이고(본문 h1 0) 본문은 reading 틀(PageFrame) 안에 선다', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE] });
    await mount('owner');
    const h1s = [...container.querySelectorAll('h1')];
    expect(h1s).toHaveLength(1);
    expect(h1s[0]!.textContent).toBe(GUIDE.pageTitle);
    expect(container.querySelector('[data-testid="topbar-probe"] h1')).not.toBeNull(); // 막대 자리에 오른다
    const frame = container.querySelector('[data-slot="ds-page-frame"]')!;
    expect(frame.getAttribute('data-width')).toBe('reading');
    expect(frame.querySelector('h1')).toBeNull(); // 틀 안에는 제목이 없다
  });

  it('⭐채널 목록은 RowList(role=list · 이름 = 화면 이름)이고 채널 하나 = 행 하나(listitem)다', async () => {
    stubFetch({
      connections: [],
      availableChannels: [
        { channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' },
        { channel: 'wordpress', display_name: 'WordPress', credential_kind: 'pasted_secret', kind: 'blog' },
      ],
    });
    await mount('owner');
    const list = container.querySelector('[data-testid="channel-list"] [role="list"]')!;
    expect(list.getAttribute('aria-label')).toBe(GUIDE.pageTitle);
    expect(list.querySelectorAll('[data-testid="channel-section"]')).toHaveLength(2);
    expect(list.querySelectorAll('[data-testid="channel-section"][role="listitem"]')).toHaveLength(2);
  });

  it('⭐행 우클릭 = 그 행 «⋯» 메뉴와 같은 항목이다(같은 배열) — 연결이 있는 행', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE] });
    await mount('owner');
    const trigger = container.querySelector('[data-testid="channel-section"] [data-slot="ds-row-context-trigger"]')!;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30, button: 2 })); });
    const viaContext = menuLabels();
    expect(viaContext.length).toBeGreaterThan(0);
    expect(viaContext).toContain(GUIDE.channelManageConnectionsAction);
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    const more = container.querySelector('[data-testid="channel-section"] [data-slot="ds-row-actions-trigger"]') as HTMLElement;
    expect(more.getAttribute('aria-label')).toBe(GUIDE.channelRowMoreActionsAriaLabel.replace('{channel}', GUIDE.channelThreads));
    await act(async () => { more.click(); });
    expect(menuLabels()).toEqual(viaContext);
  });

  it('⭐우클릭으로 고른 «연결 관리»도 행을 펼친다(우클릭 길 = «⋯» 길과 같은 일)', async () => {
    stubFetch({ connections: [CONNECTION_ACTIVE] });
    await mount('owner');
    const trigger = container.querySelector('[data-testid="channel-section"] [data-slot="ds-row-context-trigger"]')!;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30, button: 2 })); });
    const manage = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent === GUIDE.channelManageConnectionsAction)!;
    await act(async () => { manage.click(); });
    await flush();
    expect(container.querySelector('[data-testid="channel-section-body"]')).not.toBeNull();
  });

  it('⭐더블클릭 = 행 펼침 · Enter = 펼침/접힘 · Esc = 접힘(펼침 칸은 한 번에 채널 하나)', async () => {
    stubFetch({
      connections: [],
      availableChannels: [
        { channel: 'threads', display_name: 'Threads', credential_kind: 'oauth', kind: 'social' },
        { channel: 'wordpress', display_name: 'WordPress', credential_kind: 'pasted_secret', kind: 'blog' },
      ],
    });
    await mount('owner');
    const bodies = () => container.querySelectorAll('[data-testid="channel-section-body"]').length;
    expect(bodies()).toBe(0);
    await act(async () => { rowOf('threads').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })); });
    await flush();
    expect(bodies()).toBe(1);
    expect(container.querySelector('[data-testid="channel-section"][data-open] #channel-row-threads')).not.toBeNull();
    // Esc — 행에 초점이 있을 때 접힌다
    rowOf('threads').focus();
    await keyOn(rowOf('threads'), 'Escape');
    await flush();
    expect(bodies()).toBe(0);
    // Enter — 다른 행을 펼치면 앞의 펼침은 접힌다(한 번에 하나)
    rowOf('threads').focus();
    await keyOn(rowOf('threads'), 'Enter');
    await flush();
    expect(bodies()).toBe(1);
    rowOf('wordpress').focus();
    await keyOn(rowOf('wordpress'), 'Enter');
    await flush();
    expect(bodies()).toBe(1);
    expect(container.querySelector('[data-testid="channel-section"][data-open] #channel-row-wordpress')).not.toBeNull();
    await keyOn(rowOf('wordpress'), 'Enter'); // 같은 행 Enter = 접힘
    await flush();
    expect(bodies()).toBe(0);
  });

  it('⭐행이 접혀 있어도 사유 문장은 행 아래(footnote)에 선다 — 설정 미완 사유 · 권한 사유', async () => {
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'none' } });
    await mount('owner');
    const note = rowOf('threads').closest('[data-testid="channel-section"]')!.querySelector('[data-slot="ds-row-footnote"]')!;
    expect(note.textContent).toContain(GUIDE.channelConfigIncompleteReason);
    expect(container.querySelector('[data-testid="channel-section-body"]')).toBeNull(); // 접힘 — 펼침 칸은 없다
    // member: «owner만 연결할 수 있어요» 사유
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    stubFetch({ connections: [], credentials: { configured: true, app_id_suffix: 'abcd', effective_source: 'org' } });
    await mount('member');
    const note2 = container.querySelector('[data-testid="channel-section"] [data-slot="ds-row-footnote"]')!;
    expect(note2.textContent).toContain(GUIDE.channelConnectOwnerOnlyReason.replace('{channel}', GUIDE.channelThreads));
  });

  it('⭐행 줄(subtitle)에는 짧은 «계정 · 시각»만, 긴 문장(재인증)은 footnote로 간다(줄은 한 줄로 잘린다)', async () => {
    stubFetch({ connections: [{ ...CONNECTION_ACTIVE, status: 'expired', token_expires_at: '2020-01-01T00:00:00Z', can_auto_refresh: false }] });
    await mount('owner');
    const section = container.querySelector('[data-testid="channel-section"]')!;
    const row = section.querySelector('[data-slot="ds-list-row"]')!;
    expect(row.textContent).not.toContain(GUIDE.channelReauthExpired); // 줄 안에 문장이 없다
    expect(section.querySelector('[data-slot="ds-row-footnote"]')!.textContent).toContain(GUIDE.channelReauthExpired);
  });

  it('⭐불러오는 중에는 상태(role=status · aria-busy)로 알리고 틀 안에 스켈레톤이 선다', async () => {
    useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [{ orgId: ORG_ID, orgName: 'Org', orgSlug: 'org', role: 'owner' }], projectMemberships: [] });
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))); // 영영 안 끝나는 요청
    await act(async () => { root.render(wrap(<OrganizationChannelsPage />)); });
    const status = container.querySelector('[data-slot="ds-page-frame"] [role="status"][aria-busy="true"]');
    expect(status).not.toBeNull();
    expect(container.querySelectorAll('h1')).toHaveLength(1); // 로딩에서도 제목은 위 막대에
  });

  it('⭐채널 종류가 하나도 없으면 Card 안 EmptyState다(옛 ui/empty-state 아님)', async () => {
    stubFetch({ connections: [], availableChannels: [] });
    await mount('owner');
    const empty = container.querySelector('[data-slot="ds-empty-state"]')!;
    expect(empty.textContent).toContain(GUIDE.channelsEmptyTitle);
    expect(empty.closest('[data-slot="ds-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-list"]')).toBeNull();
  });

  it('⭐성과 수집은 RowList(h2 머리 + 설명 한 줄 + 행 셋)이고, 키 패널은 행 아래(footnote)에 선다', async () => {
    stubFetch({
      connections: [CONNECTION_ACTIVE],
      measurementConnections: [
        { key: 'beacon', status: 'not_started', last_seen_at: null, count_7d: null, settings_path: null },
        { key: 'utm', status: 'auto', last_seen_at: null, count_7d: null, settings_path: '/settings' },
        { key: 'ga4', status: 'disconnected', last_seen_at: null, count_7d: null, settings_path: null },
      ],
    });
    await mount('owner');
    const section = container.querySelector('[data-testid="measurement-connections-section"]')!;
    const list = section.querySelector('[data-slot="ds-row-list"]')!;
    expect(list.querySelector('h2')!.textContent).toBe(GUIDE.measurementSectionTitle);
    expect(list.textContent).toContain(GUIDE.measurementSectionSubtitle);
    expect(list.querySelectorAll('[role="listitem"]')).toHaveLength(3);
    const startBtn = [...section.querySelectorAll('button')].find((b) => b.textContent === GUIDE.measurementBeaconStartAction)!;
    await act(async () => { startBtn.click(); });
    await flush();
    const beaconRow = section.querySelector('[data-testid="measurement-beacon-row"]')!;
    expect(beaconRow.querySelector('[data-slot="ds-row-footnote"] [data-testid="measurement-beacon-key-panel"]')).not.toBeNull();
  });

  it('⭐머리(PageHead)는 설명 한 줄뿐이고 본문에 제목 머리(PageHeader)는 없다 — 주 행동은 행 단추 한 자리', async () => {
    stubFetch({ connections: [], credentials: { configured: false, app_id_suffix: null, effective_source: 'none' } });
    await mount('owner');
    const head = container.querySelector('[data-slot="ds-page-head"]')!;
    expect(head.textContent).toContain(GUIDE.pageDescription);
    expect(head.querySelector('button, a')).toBeNull();
    expect(head.querySelector('h1, h2')).toBeNull();
  });

  it('⭐채널 목록을 못 불러오면 ds Banner(failed · role=alert)로 알린다 · 틀과 제목은 그대로다', async () => {
    useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [{ orgId: ORG_ID, orgName: 'Org', orgSlug: 'org', role: 'owner' }], projectMemberships: [] });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ data: null, error: { code: 'INTERNAL' } }) }) as Response));
    await act(async () => { root.render(wrap(<OrganizationChannelsPage />)); });
    await flush();
    const banner = container.querySelector('[data-slot="ds-page-frame"] [data-slot="ds-banner"][data-tone="failed"]')!;
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain(GUIDE.channelLoadFailed);
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelector('[data-testid="channel-list"]')).toBeNull();
  });
});
