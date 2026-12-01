// @vitest-environment jsdom
//
// story #2664 — 조직 설정 > 이벤트 관리 화면. BE #2663(GET 목록 id 필드, PR#3069 재QA 중)이
// 아직 develop에 없어 GET 응답에 id가 없는 항목이 실제로 존재한다 — 그 상태에서 수정/비활성
// 버튼이 절대 뜨면 안 된다는 회귀가드가 이 스위트의 핵심(id 없는 걸 PATCH하면 서버가 405/404).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../../../messages/ko.json';

const { useDashboardContextMock } = vi.hoisted(() => ({
  useDashboardContextMock: vi.fn(),
}));

vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => useDashboardContextMock(),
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

const ORG_ID = 'org-1';

const CURRENT_MEMBER_ID = 'member-me-1';

// 4913 C2 — 정의 행(RowList): 수정 · 발행 테스트 · 비활성화는 행 «⋯» 메뉴(우클릭도 같은 항목)에 있고 «프로젝트에 적용»은 행 오른쪽 단추다. 펼침 = 행 오른쪽 쉐브론(aria-expanded) · Enter · 더블클릭.
const rowOf = (key?: string) => (key
  ? container.querySelector(`[data-testid="event-def-row-${key}"]`)
  : container.querySelector('[data-slot="ds-row-list-item"][data-testid^="event-def-row-"]')) as HTMLElement | null;
async function openRowMenu(key?: string) {
  const trigger = rowOf(key)?.querySelector('[data-slot="ds-row-actions-trigger"]') as HTMLElement | null;
  if (!trigger) return [] as HTMLElement[];
  await act(async () => { trigger.click(); });
  return [...document.body.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
}
/** 행 메뉴의 항목 글(없으면 빈 목록) — 메뉴는 읽고 닫는다. */
async function rowMenuLabels(key?: string) {
  const labels = (await openRowMenu(key)).map((i) => i.textContent ?? '');
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  return labels;
}
async function rowAction(label: string, key?: string) {
  const item = (await openRowMenu(key)).find((i) => i.textContent === label)!;
  await act(async () => { item.click(); });
}
async function toggleRow(key?: string) {
  const chevron = rowOf(key)!.querySelector('[aria-expanded]') as HTMLElement;
  await act(async () => { chevron.click(); });
}

function asAdmin() {
  useDashboardContextMock.mockReturnValue({
    orgId: ORG_ID,
    orgMemberships: [{ orgId: ORG_ID, orgName: '뭉클랩', orgSlug: 'moonklabs', role: 'admin' }],
    projectMemberships: [],
    currentTeamMemberId: CURRENT_MEMBER_ID,
  });
}

function asMember() {
  useDashboardContextMock.mockReturnValue({
    orgId: ORG_ID,
    orgMemberships: [{ orgId: ORG_ID, orgName: '뭉클랩', orgSlug: 'moonklabs', role: 'member' }],
    projectMemberships: [],
  });
}

// story #3745(BE name 필수화) — 실 프리셋은 항상 name을 갖는다(0245/0274 시드 관례,
// 0358이 잔존 1건도 백필). 픽스처도 실물과 같은 모양으로.
function preset(overrides: Record<string, unknown> = {}) {
  return {
    key: 'preset.gate.verdict',
    name: '게이트 판정',
    org_id: null,
    payload_schema: { type: 'object', properties: {}, additionalProperties: false },
    routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'server_derived', target: 'work_item_stakeholders' } },
    block_template: null,
    enabled: true,
    version: 2,
    ...overrides,
  };
}

// story #2663 갭 재현 — 목록에 id가 없는 org 커스텀 정의(오늘 등록된 decision/gate_cycle과
// 동형 픽스처).
function customNoId(overrides: Record<string, unknown> = {}) {
  return {
    key: 'org.moonklabs.work.decision',
    name: '작업 판단',
    org_id: ORG_ID,
    payload_schema: { type: 'object', properties: {}, additionalProperties: false },
    routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'server_derived', target: 'none' } },
    block_template: null,
    enabled: true,
    version: 1,
    ...overrides,
  };
}

// #2663 머지 이후를 시뮬레이션하는 픽스처(id 있음).
function customWithId(overrides: Record<string, unknown> = {}) {
  return { ...customNoId(), id: 'def-1', ...overrides };
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  asAdmin();
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function mockFetches(defs: unknown[], opts?: { onPost?: (body: unknown) => { ok: boolean; status?: number; json: () => Promise<unknown> }; onPatch?: (id: string, body: unknown) => { ok: boolean; status?: number; json: () => Promise<unknown> } }) {
  const calls: { url: string; method?: string; body?: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method, body: init?.body });
    if (url === '/api/events/definitions' && (!init || !init.method || init.method === 'GET')) {
      return { ok: true, json: async () => defs };
    }
    if (url === '/api/events/definitions' && init?.method === 'POST') {
      const body = JSON.parse(init.body ?? '{}');
      return opts?.onPost?.(body) ?? { ok: true, json: async () => ({ ...body, id: 'new-id' }) };
    }
    if (url.startsWith('/api/events/definitions/') && init?.method === 'PATCH') {
      const id = url.split('/').pop()!;
      const body = JSON.parse(init.body ?? '{}');
      return opts?.onPatch?.(id, body) ?? { ok: true, json: async () => ({ ...customWithId(), ...body, id }) };
    }
    if (url === '/api/events/publish' && init?.method === 'POST') {
      return { ok: true, json: async () => ({}) };
    }
    // story #2665 — 정의 행을 펼치면 PublishHistorySection이 이 엔드포인트를 호출한다.
    // 응답 계약(PR#3087)은 배열이라 기본값도 배열이어야 한다({}가 아님) — 이 스위트의
    // 다른 대부분 테스트는 이력 자체를 안 재므로 빈 배열(정상 빈 상태)로 안전 폴백.
    if (url.startsWith('/api/events/definitions/publish-history')) {
      return { ok: true, json: async () => [] };
    }
    return { ok: true, json: async () => ({}) };
  }));
  return calls;
}

async function mount() {
  const { default: OrganizationEventsPage } = await import('./page');
  // 4913 C2 — 화면 제목은 앱 틀 위 막대(TopBarSlot)로 간다: 막대 컨텍스트는 화면과 같은 번(모듈 비움 뒤)에 불러온다 — 정적으로 불러오면 컨텍스트가 둘이 된다.
  const { TopBarProvider } = await import('@/components/nav/top-bar-context');
  await act(async () => { root.render(wrap(<TopBarProvider><OrganizationEventsPage /></TopBarProvider>)); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  // story #4049 후속(페드루 PO, 2026-09-19, [시안이탈첫노출]) — 기본 탭이 marketing으로
  // 바뀌어(레시피-first 의도) 이 스위트(개발 워크플로우 CRUD)는 워크플로우 탭으로 명시
  // 전환해야 기존 콘텐츠가 보인다. 이 파일 44개 테스트 전부가 워크플로우 탭 대상이라
  // 공유 mount() 안에서 한 번만 처리한다(개별 테스트마다 반복 안 함).
  const workflowTab = [...document.body.querySelectorAll('[role="tab"], button')].find((el) => el.textContent?.startsWith(koMessages.organization.recipeGalleryTabWorkflow)) as HTMLElement | undefined;
  if (workflowTab) {
    await act(async () => { workflowTab.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  }
}

// story #2670 — create는 「기본」(3서식 폼) 탭이 기본으로 열린다. 「고급」 탭 경로를 재는
// 스위트들이 공유하는 헬퍼라 모듈 스코프로 둔다(describe 하나에 갇혀 있으면 다른
// describe에서 못 쓴다 — story #2666 작업 중 실제로 겪은 스코프 버그).
function switchToAdvancedTab() {
  const tabBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent?.startsWith(koMessages.organization.definerTabAdvanced)) as HTMLButtonElement;
  tabBtn.click();
}

// story #3745 — 이름 필드는 탭(기본/고급) 밖이라 두 경로 모두 이 헬퍼로 채운다. 대부분의
// 기존 제출 테스트는 이름 자체를 안 따지므로 값 하나면 충분(빈 값이면 submit()이 그
// 자리에서 막는다 — 새 클라측 선검증).
function fillName(value: string) {
  const nameInput = document.body.querySelector('#event-name') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(nameInput, value);
  nameInput.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('OrganizationEventsPage', () => {
  it('프리셋·커스텀 그룹을 나눠 렌더하고 관리자에겐 새 정의 버튼이 뜬다', async () => {
    mockFetches([preset(), customWithId()]);
    await mount();
    expect(container.textContent).toContain(koMessages.organization.eventsPresetGroupTitle);
    expect(container.textContent).toContain(koMessages.organization.eventsCustomGroupTitle);
    expect(container.textContent).toContain('preset.gate.verdict');
    expect(container.textContent).toContain('org.moonklabs.work.decision');
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === koMessages.organization.eventCreateCta)).toBe(true);
  });

  // 카디르 QA changes(#4082, 2026-09-09 08:34Z) — «셀렉터만 바뀐 테스트»가 아니라 되돌리면
  // RED인 단언을 요구. 문자열 결합("커스텀 정의 (N)")으로 되돌리면 h2 textContent가 /\(\d+\)/에
  // 걸려 이 테스트가 RED가 된다.
  it('story #3737(E절) — 그룹 제목은 고정 문자열, 수는 h2 밖 Badge뿐(제목 문자열 안에 수를 안 넣는다)', async () => {
    mockFetches([preset(), customWithId(), customWithId({ id: 'def-2', key: 'org.moonklabs.second' })]);
    await mount();
    const headings = [...container.querySelectorAll('h2')];
    const customHeading = headings.find((h) => h.textContent?.includes(koMessages.organization.eventsCustomGroupTitle));
    const presetHeading = headings.find((h) => h.textContent?.includes(koMessages.organization.eventsPresetGroupTitle));
    expect(customHeading).toBeTruthy();
    expect(presetHeading).toBeTruthy();
    expect(customHeading?.textContent).not.toMatch(/\(\d+\)/);
    expect(presetHeading?.textContent).not.toMatch(/\(\d+\)/);
    // 페드루 PO 적기만(#4082) — Badge→CountBadge(plain span, data-slot 없음).
    expect([...customHeading!.querySelectorAll('span')].at(-1)?.textContent).toBe('2');
    expect([...presetHeading!.querySelectorAll('span')].at(-1)?.textContent).toBe('1');
  });

  // story #3745(name===key 잔존, 페드루 PO 決·유나 定 2026-09-09) — `name || 폴백`(#4082
  // 판정 당시 것)은 name===key 행(org 커스텀이 이름 자리에 코드 키를 그대로 등록한 옛
  // 데이터)을 못 잡았다 — name이 빈 문자열이 아니라 "org.moonklabs.same_as_key" 자체라
  // 폴백이 안 걸려 title=key로 서던 실 결함(디디 3745 첫 절 그라운딩·PO 라이브 실측
  // 10:15Z). ⭐되돌리면 RED — titleLabel 판정에서 `!== def.key` 비교를 빼면 이 행의
  // 제목이 다시 raw key로 서고 부제(key와 동값)가 억제돼 raw 값이 제목 자리에만 선다.
  it('⭐story #3745 — name===key(org 커스텀 방치)·이름 없는 행 둘 다 「이름 없는 이벤트」+부제(key)·name≠key 행만 제 이름', async () => {
    mockFetches([
      customWithId({ id: 'def-samekey', key: 'org.moonklabs.same_as_key', name: 'org.moonklabs.same_as_key' }),
      customWithId({ id: 'def-nameless', key: 'org.moonklabs.no_name', name: '' }), // name 자체가 없음 → 「이름 없는 이벤트」
      customWithId({ id: 'def-named', key: 'org.moonklabs.named', name: '배포 완료' }),
    ]);
    await mount();
    // name===key 행도 이제 「이름 없는 이벤트」(제목 자리에 코드 키가 서지 않는다) — 부제로
    // key가 정직하게 뜬다(raw 값이 한 줄에 두 번 서는 것과는 다른 문제 — 여긴 애초에 라벨이
    // 없어 부제 하나로만 진실을 말한다).
    const samekeyTitle = rowOf('org.moonklabs.same_as_key')?.querySelector('[data-slot="ds-list-row"] .font-semibold');
    expect(samekeyTitle?.textContent).toBe(koMessages.organization.eventUnnamedDefinition);
    expect(container.querySelector('[data-testid="event-def-key-subtitle-org.moonklabs.same_as_key"]')?.textContent).toBe('org.moonklabs.same_as_key');
    // name이 없으면 제목이 「이름 없는 이벤트」(key가 아니다) — 부제로 key가 정직하게 뜬다.
    expect(container.querySelector('[data-testid="event-def-key-subtitle-org.moonklabs.no_name"]')?.textContent).toBe('org.moonklabs.no_name');
    expect(container.textContent).toContain(koMessages.organization.eventUnnamedDefinition);
    expect(container.querySelector('[data-testid="event-def-key-subtitle-org.moonklabs.named"]')?.textContent).toBe('org.moonklabs.named');
  });

  it('일반 멤버는 새 정의 버튼이 없고 읽기전용 안내가 뜬다', async () => {
    asMember();
    mockFetches([preset(), customWithId()]);
    await mount();
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === koMessages.organization.eventCreateCta)).toBe(false);
    expect(container.textContent).toContain(koMessages.organization.eventReadonlyNotAdmin);
  });

  it('프리셋 항목은 관리자여도 수정/비활성 버튼이 절대 안 뜬다(읽기전용)', async () => {
    mockFetches([preset()]);
    await mount();
    const labels = await rowMenuLabels();
    expect(labels).not.toContain(koMessages.organization.eventEditCta);
    expect(labels).not.toContain(koMessages.organization.eventDeactivateCta);
  });

  // story #2663 회귀가드(핵심) — GET 목록에 id가 없는 동안(develop에 아직 안 올라온 상태)
  // 수정/비활성 버튼을 그리면 클릭 시 PATCH 타겟이 없어 깨진다 — id 부재를 관대하게 다루지 않는다.
  it('id 없는 커스텀 정의(#2663 머지 전 상태)는 관리자여도 수정/비활성 버튼이 안 뜬다', async () => {
    mockFetches([customNoId()]);
    await mount();
    expect(container.textContent).toContain('org.moonklabs.work.decision');
    const labels = await rowMenuLabels();
    expect(labels).not.toContain(koMessages.organization.eventEditCta);
    expect(labels).not.toContain(koMessages.organization.eventDeactivateCta);
  });

  it('id 있는 커스텀 정의(#2663 머지 후)는 관리자에게 수정/비활성 버튼이 뜬다', async () => {
    mockFetches([customWithId()]);
    await mount();
    const labels = await rowMenuLabels();
    expect(labels).toContain(koMessages.organization.eventEditCta);
    expect(labels).toContain(koMessages.organization.eventDeactivateCta);
  });

  it('비활성 정의는 비활성화 버튼이 안 뜬다(이미 비활성인데 또 끌 이유 없음)', async () => {
    mockFetches([customWithId({ enabled: false })]);
    await mount();
    const labels = await rowMenuLabels();
    expect(labels).toContain(koMessages.organization.eventEditCta);
    expect(labels).not.toContain(koMessages.organization.eventDeactivateCta);
  });

  it('키 항목 클릭 시 payload_schema/routing JSON이 펼쳐진다', async () => {
    mockFetches([preset()]);
    await mount();
    // story #3745 — 행 제목이 name(게이트 판정)이라 key로는 못 찾는다.
    expect(container.textContent).not.toContain('"work_item_stakeholders"');
    await toggleRow();
    expect(container.textContent).toContain('"work_item_stakeholders"');
  });

  it('생성 폼 제출 시 org.{slug}. 접두사가 자동으로 붙고 파싱된 JSON을 POST한다', async () => {
    const calls = mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { switchToAdvancedTab(); });

    const keyInput = document.body.querySelector('#event-key') as HTMLInputElement;
    await act(async () => {
      fillName('내 이벤트'); // story #3745 — 이름 필수, 없으면 submit()이 그 자리에서 막는다.
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(keyInput, 'my_event');
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    const postCall = calls.find((c) => c.method === 'POST' && c.url === '/api/events/definitions');
    expect(postCall).toBeDefined();
    const body = JSON.parse(postCall!.body!);
    expect(body.name).toBe('내 이벤트');
    expect(body.key).toBe('org.moonklabs.my_event');
    expect(body.payload_schema).toEqual({ type: 'object', properties: {}, required: [], additionalProperties: false });
    expect(body.action_auth).toBeNull();
  });

  it('payload_schema에 잘못된 JSON을 넣으면 제출을 막고 에러를 보여준다(POST 미발행)', async () => {
    const calls = mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { switchToAdvancedTab(); });

    const keyInput = document.body.querySelector('#event-key') as HTMLInputElement;
    const schemaTextarea = document.body.querySelector('#event-payload-schema') as HTMLTextAreaElement;
    await act(async () => {
      const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      inputSetter.call(keyInput, 'broken');
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
      taSetter.call(schemaTextarea, '{not valid json');
      schemaTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(document.body.querySelector('[data-slot="dialog-content"]')?.textContent).toContain('JSON');
  });

  it('수정 폼은 key가 읽기전용이고 기존 JSON이 채워진 채로 열리며, 저장 시 PATCH(id 타겟)를 호출한다', async () => {
    const calls = mockFetches([customWithId({ id: 'def-42', key: 'org.moonklabs.my_event' })]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);

    const keyInput = document.body.querySelector('#event-key') as HTMLInputElement;
    expect(keyInput.value).toBe('org.moonklabs.my_event');
    expect(keyInput.disabled).toBe(true);

    const submitBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventEditSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    const patchCall = calls.find((c) => c.method === 'PATCH');
    expect(patchCall?.url).toBe('/api/events/definitions/def-42');
  });

  it('비활성화 확인 다이얼로그에서 확정하면 PATCH {enabled:false}를 호출한다', async () => {
    const calls = mockFetches([customWithId({ id: 'def-9' })]);
    await mount();
    await rowAction(koMessages.organization.eventDeactivateCta);

    const confirmBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventDeactivateConfirmCta) as HTMLButtonElement;
    await act(async () => { confirmBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    const patchCall = calls.find((c) => c.method === 'PATCH' && c.url === '/api/events/definitions/def-9');
    expect(patchCall).toBeDefined();
    expect(JSON.parse(patchCall!.body!)).toEqual({ enabled: false });
  });

  it('발행 테스트는 POST /api/events/publish를 definition_key+payload로 호출한다', async () => {
    const calls = mockFetches([customWithId({ id: 'def-7', key: 'org.moonklabs.my_event' })]);
    await mount();
    await rowAction(koMessages.organization.eventTestPublishCta);

    const submitBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventTestPublishSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    const publishCall = calls.find((c) => c.url === '/api/events/publish');
    expect(publishCall).toBeDefined();
    expect(JSON.parse(publishCall!.body!)).toEqual({ definition_key: 'org.moonklabs.my_event', payload: {} });
  });

  it('비활성 정의는 발행 테스트 버튼이 비활성화된다', async () => {
    mockFetches([customWithId({ id: 'def-1', enabled: false })]);
    await mount();
    const item = (await openRowMenu()).find((i) => i.textContent === koMessages.organization.eventTestPublishCta)!;
    expect(item.getAttribute('aria-disabled') === 'true' || item.hasAttribute('data-disabled')).toBe(true);
  });

  it('BE 거부(400 invalid_definition)를 사람이 읽을 문구로 그대로 보여준다', async () => {
    mockFetches([], {
      onPost: () => ({ ok: false, status: 400, json: async () => ({ error: { message: '네임스페이스가 org.moonklabs.로 시작해야 합니다' } }) }),
    });
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { switchToAdvancedTab(); });
    const keyInput = document.body.querySelector('#event-key') as HTMLInputElement;
    await act(async () => {
      fillName('테스트 이벤트'); // story #3745 — 이름 필수.
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(keyInput, 'x');
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(document.body.textContent).toContain('네임스페이스가 org.moonklabs.로 시작해야 합니다');
  });
});

// story #2670(A층) — 휴먼용 이벤트 정의기(3서식 폼). 판별자: JSON 없이 사이클형 1건을
// 정의→미리보기→저장까지. AC3(폼↔JSON 왕복)는 별도 describe.
describe('OrganizationEventsPage — 이벤트 정의기(story #2670 A층)', () => {
  function dialogContent() {
    return document.body.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  }
  function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('생성 다이얼로그는 「기본」 탭으로 열리고 사이클형이 기본 선택돼 있다(AC1 진입점)', async () => {
    mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(dialogContent().textContent).toContain(koMessages.organization.definerFormat_cycle);
    // 고급 탭 전용 필드(JSON textarea)는 기본 탭에서 안 보인다.
    expect(dialogContent().querySelector('#event-payload-schema')).toBeNull();
    // 미리보기 패널(실 렌더러)이 이미 붙어 있다.
    expect(dialogContent().textContent).toContain(koMessages.organization.definerPreviewLabel);
  });

  it('사이클형 정의 — 이름·키·단계 2개 입력 후 저장하면 파생 JSON을 그대로 POST한다(AC1)', async () => {
    const calls = mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    await act(async () => {
      // story #3745 — #definer-name(block_template 헤더용, 기존)과 #event-name(정의
      // 목록 제목용, 신규)은 다른 값이다 — 둘 다 채운다.
      fillName('릴리즈 흐름');
      setInputValue(dialogContent().querySelector('#definer-name') as HTMLInputElement, '릴리즈 흐름');
      setInputValue(dialogContent().querySelector('#definer-key') as HTMLInputElement, 'release_flow');
    });
    const addStageBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.organization.definerAddStage))!;
    await act(async () => { addStageBtn.click(); });
    await act(async () => { addStageBtn.click(); });
    const stageNameInputs = dialogContent().querySelectorAll('input[placeholder="' + koMessages.organization.definerStageNamePlaceholder + '"]');
    expect(stageNameInputs.length).toBe(2);
    await act(async () => {
      setInputValue(stageNameInputs[0] as HTMLInputElement, 'draft');
      setInputValue(stageNameInputs[1] as HTMLInputElement, 'done');
    });

    const submitBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });

    const postCall = calls.find((c) => c.method === 'POST' && c.url === '/api/events/definitions');
    expect(postCall).toBeDefined();
    const body = JSON.parse(postCall!.body!);
    expect(body.key).toBe('org.moonklabs.release_flow');
    expect(body.payload_schema).toEqual({
      type: 'object',
      // routing 기본값(발행할 때 지정)이라 대상 필드가 스키마에도 실린다(PO review_changes
      // 2차 근인 — additionalProperties:false에서 스키마에 없는 필드는 실 발행이 거부됨).
      properties: { stage: { type: 'string', enum: ['draft', 'done'] }, assignee_member_id: { type: 'string' } },
      required: ['stage', 'assignee_member_id'],
      additionalProperties: false,
    });
    expect(body.routing).toEqual({
      escalation: { kind: 'server_derived', target: 'none' },
      broadcast: { kind: 'payload_field', member_id_field: 'assignee_member_id' },
    });
    expect(body.action_auth).toBeNull();
  });

  it('저장 성공 후 다이얼로그가 닫히지 않고 「테스트 발행」이 열린다(§4 한 흐름)', async () => {
    const calls = mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => {
      fillName('테스트'); // story #3745 — 이름 필수.
      setInputValue(dialogContent().querySelector('#definer-key') as HTMLInputElement, 'x');
    });
    const addStageBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.organization.definerAddStage))!;
    await act(async () => { addStageBtn.click(); });
    await act(async () => {
      setInputValue(dialogContent().querySelector('input[placeholder="' + koMessages.organization.definerStageNamePlaceholder + '"]') as HTMLInputElement, 'a');
    });
    const submitBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });

    // 다이얼로그 여전히 열려 있음(닫혔으면 dialogContent()가 null) + 테스트 발행 버튼 활성.
    expect(dialogContent()).not.toBeNull();
    const testBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.definerTestPublishCta) as HTMLButtonElement;
    expect(testBtn.disabled).toBe(false);

    await act(async () => { testBtn.click(); });
    const publishCall = calls.find((c) => c.url === '/api/events/publish');
    expect(publishCall).toBeDefined();
    const publishBody = JSON.parse(publishCall!.body!);
    expect(publishBody.definition_key).toBe('org.moonklabs.x');
    // PO 라이브 실측 회귀가드(review_changes) — 기본 routing(발행할 때 지정=payload_field,
    // member_id_field=assignee_member_id)인데 테스트 발행 payload에 그 필드가 없으면 BE가
    // 거부해 "나에게만 보내는 실 발행"(§4) 약속이 깨진다 — 로그인한 나로 자동 충전돼야 한다.
    expect(publishBody.payload.assignee_member_id).toBe(CURRENT_MEMBER_ID);
  });

  it('routing이 「기록만」(server_derived)이면 테스트 발행 payload에 멤버 id를 안 넣는다(과다주입 금지)', async () => {
    const calls = mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => {
      fillName('테스트'); // story #3745 — 이름 필수.
      setInputValue(dialogContent().querySelector('#definer-key') as HTMLInputElement, 'y');
    });
    const recordOnlyRadio = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.organization.definerRoutingRecordTitle)) as HTMLButtonElement;
    await act(async () => { recordOnlyRadio.click(); });
    const addStageBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.organization.definerAddStage))!;
    await act(async () => { addStageBtn.click(); });
    await act(async () => {
      setInputValue(dialogContent().querySelector('input[placeholder="' + koMessages.organization.definerStageNamePlaceholder + '"]') as HTMLInputElement, 'a');
    });
    const submitBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    const testBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.definerTestPublishCta) as HTMLButtonElement;
    await act(async () => { testBtn.click(); });

    const publishCall = calls.find((c) => c.url === '/api/events/publish');
    const publishBody = JSON.parse(publishCall!.body!);
    expect(publishBody.payload.assignee_member_id).toBeUndefined();
  });

  // story 5081 — the definer's own «테스트 발행…» after a save: a refusal is the server's sentence (which field and why), never jsonschema's words · «HTTP 400» · the browser's «Failed to fetch»
  async function definerTestPublish(give: () => unknown) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url === '/api/events/definitions' && init?.method === 'POST') return { ok: true, json: async () => ({ ...JSON.parse(init.body ?? '{}'), id: 'new-id' }) };
      if (url === '/api/events/publish' && init?.method === 'POST') return give();
      return { ok: true, json: async () => [] };
    }));
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { fillName('테스트'); setInputValue(dialogContent().querySelector('#definer-key') as HTMLInputElement, 'x'); });
    const addStageBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.organization.definerAddStage))!;
    await act(async () => { addStageBtn.click(); });
    await act(async () => { setInputValue(dialogContent().querySelector('input[placeholder="' + koMessages.organization.definerStageNamePlaceholder + '"]') as HTMLInputElement, 'a'); });
    const submitBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    const testBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.definerTestPublishCta) as HTMLButtonElement;
    await act(async () => { testBtn.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    return dialogContent().textContent ?? '';
  }

  it('⭐테스트 발행 refused with a sentence for a person: the dialog shows the server\'s sentence — not the diagnostic, not «HTTP 400»', async () => {
    const field = 'assignee_member_id 칸이 비어 있어요';
    const text = await definerTestPublish(() => ({ ok: false, status: 400, json: async () => ({ data: null, error: { code: 'invalid_payload', message: 'payload가 payload_schema를 위반합니다(1건)', user_message: field } }) }));
    expect(text).toContain(field);
    expect(text).not.toContain('payload_schema');
    expect(text).not.toContain('HTTP');
  });

  it('⭐테스트 발행 refused with no sentence: the plain «try again» — never «HTTP 500» nor the diagnostic', async () => {
    const text = await definerTestPublish(() => ({ ok: false, status: 500, json: async () => ({ data: null, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }) }));
    expect(text).toContain(koMessages.organization.eventErrorGeneric);
    expect(text).not.toContain('HTTP');
    expect(text).not.toContain('Internal server error');
  });

  it('키가 비었으면 저장 버튼이 비활성이다(fail-closed·서버 400 재생산 방지)', async () => {
    mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const submitBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
  });

  // story #3745 — 키 검증(definerKeyError, 위 테스트)과 같은 급의 fail-closed. 키·단계는
  // 채우고 이름만 비운 상태를 따로 재 이름 자체가 원인임을 못박는다(되돌리면 RED).
  it('⭐키·단계를 채워도 이름이 비어 있으면 저장 버튼이 비활성이다', async () => {
    mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => {
      setInputValue(dialogContent().querySelector('#definer-key') as HTMLInputElement, 'z');
    });
    const addStageBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.organization.definerAddStage))!;
    await act(async () => { addStageBtn.click(); });
    await act(async () => {
      setInputValue(dialogContent().querySelector('input[placeholder="' + koMessages.organization.definerStageNamePlaceholder + '"]') as HTMLInputElement, 'a');
    });
    const submitBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    await act(async () => { fillName('이제 채움'); });
    expect(submitBtn.disabled).toBe(false);
  });

  // AC3 — JSON→폼 왕복.
  it('폼이 표현 가능한 모양(사이클형)의 기존 정의는 수정 시 「기본」 탭에 복원된 상태로 열린다', async () => {
    mockFetches([customWithId({
      id: 'def-cycle',
      key: 'org.moonklabs.release_flow',
      payload_schema: { type: 'object', properties: { stage: { type: 'string', enum: ['draft', 'done'] }, assignee_member_id: { type: 'string' } }, required: ['stage', 'assignee_member_id'], additionalProperties: false },
      routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'payload_field', member_id_field: 'assignee_member_id' } },
      block_template: { blocks: [{ type: 'header', text: '릴리즈 흐름' }] },
    })]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);

    // 기본 탭이 활성(고급 전용 배지 없음) — #event-key(JSON탭 전용)는 안 보이고 폼 필드가 보인다.
    expect(dialogContent().textContent).not.toContain(koMessages.organization.definerAdvancedOnlyBadge);
    // PO review_changes 2차 — 수정 진입 시 이름이 "이름 없음"으로 비던 유실 회귀가드.
    expect((dialogContent().querySelector('#definer-name') as HTMLInputElement).value).toBe('릴리즈 흐름');
    const stageNameInputs = dialogContent().querySelectorAll('input[placeholder="' + koMessages.organization.definerStageNamePlaceholder + '"]') as NodeListOf<HTMLInputElement>;
    expect([...stageNameInputs].map((i) => i.value)).toEqual(['draft', 'done']);
    // assignee_member_id(routing 파생 필드)는 ⑥ 추가 필드 편집 행으로 새어 나오면 안 된다
    // (「이 폼이 파생하는 것」 요약 패널엔 정상적으로 스키마 키로 보이므로 dialog 전체가 아닌
    // 입력 필드 값만 좁혀서 확認).
    const inputValues = [...dialogContent().querySelectorAll('input')].map((i) => (i as HTMLInputElement).value);
    expect(inputValues).not.toContain('assignee_member_id');
  });

  it('폼이 표현 못 하는 모양(routing이 커스텀에서 불가능한 target)의 기존 정의는 「고급 전용」으로 떨어진다(AC3)', async () => {
    mockFetches([customWithId({
      id: 'def-weird',
      key: 'org.moonklabs.weird',
      payload_schema: { type: 'object', properties: { foo: { type: 'string' } }, required: [], additionalProperties: false },
      routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'server_derived', target: 'goal_owner' } },
    })]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);

    expect(dialogContent().textContent).toContain(koMessages.organization.definerAdvancedOnlyBadge);
    // 고급 탭이 강제로 열려 JSON textarea가 보인다(기존 #3070 편집기 기능 유지 — 손실 0).
    expect(dialogContent().querySelector('#event-payload-schema')).not.toBeNull();
    // 기본 탭 버튼은 비활성 — 표현 못 하는 정의를 폼으로 잘못 편집하게 두지 않는다.
    // [SID:4388] 공용 탭(base-ui)은 비활성 탭을 aria-disabled로 두고(초점은 받되 고를 수 없음) 누름을 무시한다.
    const basicTabBtn = [...dialogContent().querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.definerTabBasic) as HTMLButtonElement;
    expect(basicTabBtn.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { basicTabBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(basicTabBtn.getAttribute('aria-selected')).toBe('false');
    expect(dialogContent().querySelector('#event-payload-schema')).not.toBeNull();
  });
});

// story #2665 — PR#3087(디디) BE 계약 소비. 정의 상세(행 펼침)에 최근 발행 이력.
describe('OrganizationEventsPage — 발행 이력(story #2665)', () => {
  it('관리자가 행을 펼치면 definition_key+limit으로 조회하고 발행자·시각·대화 링크가 뜬다(AC1·AC2)', async () => {
    const calls: { url: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push({ url });
      if (url === '/api/events/definitions') return { ok: true, json: async () => [customWithId({ id: 'def-1', key: 'org.moonklabs.my_event', name: '내 이벤트' })] };
      if (url.startsWith('/api/events/definitions/publish-history')) {
        return {
          ok: true,
          json: async () => [
            { id: 'pub-1', conversation_id: 'conv-9', sender_id: 'member-1', sender_name: '페드루 올리베이라', created_at: '2026-08-15T12:00:00Z' },
          ],
        };
      }
      return { ok: true, json: async () => ({}) };
    }));
    await mount();
    // story #3745 — 행 제목이 name이라 key로는 못 찾는다.
    await toggleRow();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

    const historyCall = calls.find((c) => c.url.startsWith('/api/events/definitions/publish-history'));
    expect(historyCall).toBeDefined();
    const url = new URL(historyCall!.url, 'http://x');
    expect(url.searchParams.get('definition_key')).toBe('org.moonklabs.my_event');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(container.textContent).toContain('페드루 올리베이라');
    const chatLink = [...container.querySelectorAll('a')].find((a) => a.textContent === koMessages.organization.eventPublishHistoryOpenChat) as HTMLAnchorElement;
    expect(chatLink.getAttribute('href')).toBe('/chats/conv-9');
  });

  it('이력이 빈 배열이면 빈 상태 문구를 보인다', async () => {
    mockFetches([customWithId({ id: 'def-2', key: 'org.moonklabs.empty_event' })]);
    await mount();
    // story #3745 — 행 제목이 name(customWithId 기본값 「작업 판단」)이라 key로는 못 찾는다.
    await toggleRow();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain(koMessages.organization.eventPublishHistoryEmpty);
  });

  it('조회 실패 시 에러 문구를 보이되 카드 자체는 안 죽는다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/events/definitions') return { ok: true, json: async () => [customWithId({ id: 'def-3', key: 'org.moonklabs.err_event' })] };
      if (url.startsWith('/api/events/definitions/publish-history')) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({}) };
    }));
    await mount();
    await toggleRow();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain(koMessages.organization.eventPublishHistoryError);
    // 나머지 상세(payload_schema 등)는 여전히 렌더된다 — 이력 실패가 카드 전체를 안 죽인다.
    expect(container.textContent).toContain(koMessages.organization.eventPayloadSchemaLabel);
  });

  it('일반 멤버는 행을 펼쳐도 이력 조회 자체를 안 한다(BE가 admin 전용이라 헛된 403 방지)', async () => {
    asMember();
    const calls = mockFetches([customWithId({ id: 'def-4', key: 'org.moonklabs.member_view' })]);
    await mount();
    await toggleRow();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(calls.some((c) => c.url.startsWith('/api/events/definitions/publish-history'))).toBe(false);
  });
});

// story #2666 — 「고급」탭 key 입력이 「기본」탭과 같은 클라 선검증(validateKeySuffix)을
// 받는다. 서버 메시지("...로 시작해야 합니다")가 문자셋 위반을 접두 문제로 오진시키던 것을
// 클라에서 먼저 정확한 원인(문자셋)으로 막는다 — 서버 검증은 그대로 유지(우회 아님).
describe('OrganizationEventsPage — 고급 탭 key 문자셋 클라 선검증(story #2666)', () => {
  it('하이픈 포함 key는 정확한 문자셋 에러를 보이고 클라에서 막혀 서버 오진 메시지에 도달하지 않는다(AC1·AC2·AC3 양성대조)', async () => {
    const calls = mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { switchToAdvancedTab(); });

    const keyInput = document.body.querySelector('#event-key') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      // story #2666의 원 재현 — screen-check처럼 하이픈이 들어간 key.
      setter.call(keyInput, 'screen-check');
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // 정확한 원인(문자셋)을 지목한다. 상단 정적 안내("org.{slug}. 로 시작해야 합니다")는
    // 늘 떠 있는 별개 문구라 그 substring으로는 못 가른다 — 대신 실제로 서버까지 요청이
    // 가서 서버의 오진 메시지("org 커스텀 정의의 key는...")를 받는 일 자체가 없는지
    // (클라에서 막혀 POST가 0건인지)로 정확히 잰다.
    expect(document.body.textContent).toContain(koMessages.organization.definerKeyErrorCharset);

    const submitBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // 클라에서 막혔으니 방어적으로 클릭해도(disabled 우회 시도) POST가 안 나간다.
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/events/definitions')).toBe(false);
  });

  it('유효한 key(스네이크)로 바꾸면 힌트 문구로 되돌아가고 저장이 다시 가능해진다', async () => {
    mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { switchToAdvancedTab(); });

    const keyInput = document.body.querySelector('#event-key') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      fillName('테스트'); // story #3745 — 이름도 채워야 저장이 열린다.
      setter.call(keyInput, 'bad-key');
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.body.textContent).toContain(koMessages.organization.definerKeyErrorCharset);

    await act(async () => {
      setter.call(keyInput, 'good_key');
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain(koMessages.organization.definerKeyErrorCharset);
    expect(document.body.textContent).toContain(koMessages.organization.definerKeyHint);
    const submitBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventCreateSubmit) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
  });

  it('수정 모드(key 읽기전용)에서는 클라 선검증이 안 뜬다(회귀 0 — 기존 값은 항상 유효)', async () => {
    mockFetches([customWithId({ id: 'def-9', key: 'org.moonklabs.existing-ish' })]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);
    await act(async () => { switchToAdvancedTab(); });
    expect(document.body.textContent).not.toContain(koMessages.organization.definerKeyErrorCharset);
    expect(document.body.textContent).not.toContain(koMessages.organization.definerKeyHint);
  });
});

// story #2677 — 정의 행 펼침 기본 뷰=사람 언어(서식 요약·받는 사람·필드 표·실물 카드),
// JSON은 「고급」 접기. PO review_changes(head cbb0ff0c) — 최초안은 이 전부를
// tryReverseParse(정의기 폼이 만들 수 있는 정확한 모양) 하나에 묶어 프리셋 4종이 전부 JSON
// 그대로였다. fix 후: 필드 표·받는 사람·실물 카드는 raw JSON에서 직접 읽어 역파생 없이
// 항상 뜬다 — 폴백은 «서식(사이클/신호/측정) 분류» 한 줄로만 좁혀진다(AC2).
describe('OrganizationEventsPage — 정의 상세보기 사람 언어 기본(story #2677)', () => {
  function measureCustom(overrides: Record<string, unknown> = {}) {
    return customWithId({
      id: 'def-human-1',
      key: 'org.moonklabs.deploy.completed',
      payload_schema: {
        type: 'object',
        properties: { metric_value: { type: 'number' } },
        required: ['metric_value'],
        additionalProperties: false,
      },
      routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'server_derived', target: 'none' } },
      action_auth: null,
      block_template: { blocks: [{ type: 'header', text: '배포 완료' }, { type: 'fields', fields: [{ label: '측정치', value: '{{payload.metric_value}}' }] }] },
      ...overrides,
    });
  }

  function expandRow(key: string) {
    // story #3737(D2) — 토글 버튼 라벨이 이제 name(있으면) 우선이라 key와 다를 수
    // 있다(현재 텍스트가 아니라 data-testid로 안정적으로 찾는다).
    return toggleRow(key);
  }

  it('서식이 분류되는 정의는 서식/받는 사람/필드 표/실물 카드가 JSON 없이 먼저 보인다', async () => {
    mockFetches([measureCustom()]);
    await mount();
    await expandRow('org.moonklabs.deploy.completed');

    expect(container.textContent).toContain(koMessages.organization.definerFormat_measure);
    // broadcast=server_derived/none은 정의기가 부르는 이름(«기록만») 그대로.
    expect(container.textContent).toContain(koMessages.organization.definerRoutingRecordTitle);
    expect(container.textContent).toContain('metric_value');
    expect(container.textContent).toContain('배포 완료');
  });

  it('JSON 원문은 「고급」 접기 안에 그대로 남아있다(제거 아님, textContent로 확인)', async () => {
    mockFetches([measureCustom()]);
    await mount();
    await expandRow('org.moonklabs.deploy.completed');

    expect(container.textContent).toContain(koMessages.organization.definerTabAdvanced);
    // <details> 닫힌 상태에서도 DOM엔 존재한다(jsdom textContent는 open 여부와 무관) — 제거
    // 여부만 검증하면 충분하다(펼침 UI 자체의 접근성/애니메이션은 이 스토리 범위 밖).
    expect(container.textContent).toContain('"metric_value"');
  });

  it('프리셋(gate.verdict)도 받는 사람·필드 표·JSON 접기가 전부 뜬다(폴백은 서식 한 줄뿐, AC2)', async () => {
    mockFetches([preset()]);
    await mount();
    await expandRow('preset.gate.verdict');

    // properties={}라 3서식(cycle/signal/measure) 어디에도 안 맞아 서식 줄만 미분류 표시.
    expect(container.textContent).toContain(koMessages.organization.eventSummaryFormatUnclassified);
    // 받는 사람(broadcast=work_item_stakeholders)은 역파생과 무관하게 직접 읽혀 사람 언어로 뜬다.
    expect(container.textContent).toContain(koMessages.organization.definerRoutingStakeholdersTitle);
    // JSON은 제거되지 않았다 — 「고급」 접기 안에 여전히 존재.
    expect(container.textContent).toContain('"work_item_stakeholders"');
  });

  it('프리셋(goal.measured)은 metric_value가 있어 서식도 실제로 분류된다(폴백이 필요조차 없는 사례)', async () => {
    mockFetches([preset({
      key: 'preset.goal.measured',
      payload_schema: {
        type: 'object',
        properties: { goal_id: { type: 'string' }, metric_value: { type: 'number' }, metric_unit: { type: 'string' } },
        required: ['goal_id', 'metric_value'],
      },
      routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'server_derived', target: 'goal_owner' } },
    })]);
    await mount();
    await expandRow('preset.goal.measured');

    expect(container.textContent).toContain(koMessages.organization.definerFormat_measure);
    expect(container.textContent).toContain(koMessages.organization.eventRoutingTargetGoalOwner);
    expect(container.textContent).not.toContain(koMessages.organization.eventSummaryFormatUnclassified);
  });

  it('손편집 커스텀(3서식 키와 안 겹치는 스키마)도 받는 사람·필드 표는 직접 렌더된다', async () => {
    mockFetches([customWithId({
      id: 'def-manual-1',
      key: 'org.moonklabs.manual.thing',
      payload_schema: { type: 'object', properties: { foo: { type: 'string' } }, required: [], additionalProperties: false },
      routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'payload_field', member_id_field: 'weird_field_name' } },
    })]);
    await mount();
    await expandRow('org.moonklabs.manual.thing');

    expect(container.textContent).toContain(koMessages.organization.eventSummaryFormatUnclassified);
    expect(container.textContent).toContain(koMessages.organization.definerRoutingAssignTitle);
    expect(container.textContent).toContain('foo');
  });

  it('비활성 정의도 펼침 시 사람 언어 요약이 뜬다(AC3)', async () => {
    mockFetches([measureCustom({ enabled: false })]);
    await mount();
    await expandRow('org.moonklabs.deploy.completed');
    expect(container.textContent).toContain(koMessages.organization.definerFormat_measure);
  });
});

// story #3316 — 카탈로그에 「프로젝트에 적용」 진입점이 없던 갭 + stage_metadata(role/action/
// gate/capability) 상세뷰 부재. cyclicStages()(loop-create-dialog.tsx SSOT) 판별과 동형으로
// payload_schema.properties.stage.enum이 있는 정의만 "적용" 버튼/상세뷰를 얻어야 한다.
describe('OrganizationEventsPage — 카탈로그 적용 진입점 + stage_metadata 상세(story #3316)', () => {
  function cyclicCustom(overrides: Record<string, unknown> = {}) {
    return customWithId({
      id: 'def-cyclic-1',
      key: 'org.moonklabs.recipe.cyclic',
      name: '사이클 레시피',
      payload_schema: {
        type: 'object',
        properties: { stage: { type: 'string', enum: ['draft', 'review'] } },
        required: ['stage'],
        additionalProperties: false,
      },
      stage_metadata: {
        draft: { role: 'Writer', action: '초안 작성' },
        review: {
          role: 'Reviewer', action: '검토',
          gate: { type: 'qa', approver: 'assignee' },
          capability: { kind: 'publish', connector_key: 'slack' },
        },
      },
      ...overrides,
    });
  }

  function expandRow(key: string) {
    // story #3737(D2) — 토글 버튼 라벨이 이제 name(있으면) 우선이라 key와 다를 수
    // 있다(현재 텍스트가 아니라 data-testid로 안정적으로 찾는다).
    return toggleRow(key);
  }

  it('사이클형 정의는 펼치면 stage별 role/action과 gate/capability가 사람 언어로 뜬다', async () => {
    mockFetches([cyclicCustom()]);
    await mount();
    await expandRow('org.moonklabs.recipe.cyclic');

    expect(container.textContent).toContain('초안 작성');
    expect(container.textContent).toContain('Writer'); // 조직 커스텀 값 — 정본 밖이라 원어 그대로(story #3773).
    expect(container.textContent).toContain('검토');
    // story #3773 — 'Reviewer'는 프리셋 13종 중 하나라 이제 stageRoleLabel()을 거쳐
    // '검토자'로 뜬다(회귀 아님 — 이 테스트 자신의 "사람 언어로 뜬다" 의도가 오히려 이제
    // 실제로 참이 됨). 되돌리면(role 정본 걷어내면) 원어 'Reviewer'가 다시 새 나온다.
    expect(container.textContent).toContain('검토자');
    expect(container.textContent).not.toContain('Reviewer');
    expect(container.textContent).toContain('qa');
    expect(container.textContent).toContain('publish');
  });

  it('사이클형 정의는 「프로젝트에 적용」 버튼이 뜨고, 클릭하면 적용 다이얼로그가 열린다', async () => {
    mockFetches([cyclicCustom()]);
    await mount();

    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventApplyCta);
    expect(applyBtn).not.toBeUndefined();
    await act(async () => { applyBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(document.body.textContent).toContain(
      koMessages.organization.eventApplyDialogTitle.replace('{name}', '사이클 레시피'),
    );
  });

  it('신호/측정형(stage.enum 없음) 정의는 「프로젝트에 적용」 버튼이 안 뜬다(AC — 적용할 stage가 없음)', async () => {
    // measureCustom()은 story #2677 describe 블록 로컬 스코프라(switchToAdvancedTab이 남긴
    // 실사고 메모 그대로 재발 방지 — 모듈 스코프가 아니면 딴 describe에서 못 씀) 여기선
    // customWithId()에 stage.enum 없는 payload_schema를 직접 얹어 동형 픽스처를 만든다.
    mockFetches([customWithId({
      id: 'def-measure-1', key: 'org.moonklabs.measure.thing', name: '측정형',
      payload_schema: { type: 'object', properties: { metric_value: { type: 'number' } }, required: ['metric_value'], additionalProperties: false },
      stage_metadata: {},
    })]);
    await mount();

    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventApplyCta);
    expect(applyBtn).toBeUndefined();
  });

  it('프리셋(org_id=null)도 사이클형이면 「프로젝트에 적용」이 뜬다(읽기전용은 정의 수정만 막지, 적용은 별개)', async () => {
    mockFetches([cyclicCustom({ org_id: null, key: 'preset.recipe.cyclic', name: '프리셋 사이클 레시피' })]);
    await mount();

    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventApplyCta);
    expect(applyBtn).not.toBeUndefined();
  });
});

// story #4370(유나 판정 (가)) — 정의 만들기/고치기 창은 여러 줄 칸(고급 JSON)이 든 폼이라 폼 전체가 초안(만들기 = 조직 · 고치기 = 정의).
// 창이 Esc로 닫혀도 다시 열면 그대로 · 보이는 «취소»와 성공에서만 지운다. 시험 발행 payload는 초안 제외(PO 처분).
describe('OrganizationEventsPage — 폼 초안(story #4370)', () => {
  // story #4471 — these tests run on a late-frame clock, so the race that went red now and then under a loaded full run is
  // made on purpose, every run. Animation frames (what Base UI's enqueueFocus asks for) are held and delivered in request
  // order — never by elapsed time — only at the moments a real late frame could land:
  //   · right after the next key the test sends (the worst moment: between the two Escapes of closeByEsc);
  //   · before the test's own 30 ms timer (a real frame, ~16 ms, always runs before it);
  //   · when the test itself waits for a frame (frames run in request order: every frame asked for earlier lands first).
  // cancelAnimationFrame is honoured (enqueueFocus cancels its previous frame). Without the wait in open() below, a draft test
  // goes red here every run with the dialog still open (data-open).
  const held = new Map<number, FrameRequestCallback>();
  const testWaits = new WeakSet<FrameRequestCallback>();
  let nextFrame = 1;
  let realRaf: typeof requestAnimationFrame;
  let realCaf: typeof cancelAnimationFrame;
  const deliverFrames = () => {
    const due = [...held.values()];
    held.clear();
    due.forEach((cb) => cb(performance.now()));
  };
  const afterKey = () => { queueMicrotask(deliverFrames); };
  beforeEach(() => {
    realRaf = globalThis.requestAnimationFrame;
    realCaf = globalThis.cancelAnimationFrame;
    const lateRaf = ((cb: FrameRequestCallback) => {
      const id = nextFrame++;
      held.set(id, cb);
      if (testWaits.has(cb)) queueMicrotask(deliverFrames);
      return id;
    }) as typeof requestAnimationFrame;
    const lateCaf = ((id: number) => { held.delete(id); }) as typeof cancelAnimationFrame;
    globalThis.requestAnimationFrame = lateRaf; window.requestAnimationFrame = lateRaf;
    globalThis.cancelAnimationFrame = lateCaf; window.cancelAnimationFrame = lateCaf;
    window.addEventListener('keydown', afterKey, true);
  });
  afterEach(() => {
    window.removeEventListener('keydown', afterKey, true);
    deliverFrames();
    globalThis.requestAnimationFrame = realRaf; window.requestAnimationFrame = realRaf;
    globalThis.cancelAnimationFrame = realCaf; window.cancelAnimationFrame = realCaf;
  });
  const dialog = () => document.body.querySelector('[data-slot="dialog-content"]') as HTMLElement | null;
  const btn = (scope: ParentNode, label: string) => [...scope.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement;
  const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(() => { deliverFrames(); r(null); }, 30)); }); };
  function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // story #4471 — Base UI does a dialog's opening work one animation frame later (it moves focus to the first tabbable element ·
  // enqueueFocus). A test that acts before that frame races it: under a loaded full run the frame could land between the two
  // Escapes of closeByEsc, sending focus back into the field that holds text, so the second Escape was spent leaving the field
  // again and the dialog stayed open. Frames run in request order — waiting for one requested now lets every frame the dialog
  // asked for before it land first. A condition, not a fixed sleep.
  const pendingFrames = async () => {
    await act(async () => {
      await new Promise<void>((resolve) => {
        const frame = () => resolve();
        testWaits.add(frame);
        requestAnimationFrame(frame);
      });
    });
  };
  const open = async (label: string) => {
    if (label === koMessages.organization.eventTestPublishCta) await rowAction(label); // 4913 C2 — «발행 테스트»는 행 «⋯» 메뉴에 있다
    else await act(async () => { btn(container, label).click(); });
    await pendingFrames();
  };
  async function closeByEsc(field: HTMLElement) {
    const esc = (t: EventTarget) => t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await act(async () => { field.focus(); });
    await act(async () => { esc(field); });
    await act(async () => { esc(document.activeElement ?? document.body); });
    await settle();
  }

  it('만들기: 고급 탭 JSON · 이름을 쓰고 Esc로 닫았다 열면 그대로(탭 포함) · «취소»는 지운다', async () => {
    mockFetches([]);
    await mount();
    await open(koMessages.organization.eventCreateCta);
    await act(async () => { switchToAdvancedTab(); });
    // story 5074 — the advanced tab opens the card shape with blocks first; this test is about the JSON text, so it goes to the JSON view (the view is part of the draft too)
    await act(async () => { ([...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.eventCardBuilder.viewJson) as HTMLElement).click(); });
    await act(async () => {
      fillName('릴리즈 흐름');
      setValue(document.body.querySelector('#event-block-template') as HTMLTextAreaElement, '{\n  "title": "릴리즈"\n}');
    });
    await closeByEsc(document.body.querySelector('#event-block-template') as HTMLTextAreaElement);
    expect(dialog()).toBeNull();
    await open(koMessages.organization.eventCreateCta);
    expect((document.body.querySelector('#event-name') as HTMLInputElement).value).toBe('릴리즈 흐름');
    expect((document.body.querySelector('#event-block-template') as HTMLTextAreaElement).value).toBe('{\n  "title": "릴리즈"\n}');
    await act(async () => { btn(dialog()!, koMessages.common.cancel).click(); });
    await settle();
    await open(koMessages.organization.eventCreateCta);
    expect((document.body.querySelector('#event-name') as HTMLInputElement).value).toBe('');
    expect(document.body.querySelector('#event-block-template')).toBeNull();  // 기본 탭으로 새로 시작
  });

  it('시험 발행 payload는 초안에서 뺀다(PO 처분 · 임의 JSON이라 토큰류가 들 수 있음) — 닫았다 열면 {} · 저장소에 안 남는다', async () => {
    mockFetches([customWithId({ id: 'def-7', key: 'org.moonklabs.my_event' })]);
    await mount();
    const payload = () => document.body.querySelector('#event-test-publish-payload') as HTMLTextAreaElement;
    await open(koMessages.organization.eventTestPublishCta);
    await act(async () => { setValue(payload(), '{\n  "token": "secret-like"\n}'); });
    await closeByEsc(payload());
    expect(dialog()).toBeNull();
    expect(Object.keys(window.sessionStorage).filter((k) => k.includes('event-test-publish'))).toEqual([]);
    expect(JSON.stringify(Object.values(window.sessionStorage))).not.toContain('secret-like');
    await open(koMessages.organization.eventTestPublishCta);
    expect(payload().value).toBe('{}');
  });
});

function panelFacts(root: ParentNode) {
  // Each tab points at its panel (aria-controls) and the rendered panel is named by the chosen tab and is a focus stop.
  const tabs = [...root.querySelectorAll<HTMLElement>('[role="tab"]')];
  const panels = [...root.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
  const chosen = tabs.find((t) => t.getAttribute('aria-selected') === 'true')!;
  return {
    panels: panels.length,
    namedByChosenTab: panels[0]?.getAttribute('aria-labelledby') === chosen.id,
    chosenControlsIt: chosen.getAttribute('aria-controls') === panels[0]?.id,
    focusable: panels[0]?.tabIndex === 0,
  };
}

describe('[SID:4388] event definer dialog — «기본 · 고급» uses the shared tabs (announced · arrow keys)', () => {
  it('«기본» starts selected; switching to «고급» moves aria-selected', async () => {
    mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const dialog = document.body.querySelector('[data-slot="dialog-content"]')!;
    const tabs = () => [...dialog.querySelectorAll('[role="tablist"] [role="tab"]')]
      .map((el) => `${el.textContent?.startsWith(koMessages.organization.definerTabBasic) ? 'basic' : 'advanced'}:${el.getAttribute('aria-selected')}`);

    expect(tabs()).toEqual(['basic:true', 'advanced:false']);
    await act(async () => { switchToAdvancedTab(); });
    expect(tabs()).toEqual(['basic:false', 'advanced:true']);
  });

  it('arrow keys move the selection between «기본» and «고급»', async () => {
    mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const dialog = document.body.querySelector('[data-slot="dialog-content"]')!;
    const tab = (i: number) => dialog.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')[i];
    const selected = () => [tab(0), tab(1)].map((el) => el.getAttribute('aria-selected'));

    await act(async () => { tab(0).focus(); tab(0).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    expect(selected()).toEqual(['false', 'true']);
    expect(document.body.querySelector('#event-payload-schema')).not.toBeNull(); // the advanced editor is shown

    await act(async () => { tab(1).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(selected()).toEqual(['true', 'false']);
  });

  it('each body is the tab panel of the chosen tab (named by it · a focus stop) and follows the choice', async () => {
    mockFetches([]);
    await mount();
    const createBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.organization.eventCreateCta)!;
    await act(async () => { createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const dialog = document.body.querySelector('[data-slot="dialog-content"]')!;
    const full = { panels: 1, namedByChosenTab: true, chosenControlsIt: true, focusable: true };
    expect(panelFacts(dialog)).toEqual(full);
    expect(dialog.querySelector('[role="tabpanel"] #event-payload-schema')).toBeNull();

    await act(async () => { switchToAdvancedTab(); });
    expect(panelFacts(dialog)).toEqual(full);
    expect(dialog.querySelector('[role="tabpanel"] #event-payload-schema')).not.toBeNull();
    // the name field stays outside the panels (it belongs to both tabs)
    expect(dialog.querySelector('[role="tabpanel"] #event-name')).toBeNull();
  });
});

// story 5074 (K4b) (c) — the advanced tab builds the card shape with blocks first; the JSON view is one click away and both work on the SAME text
describe('[SID:5074] event dialog — the card shape built with blocks (advanced tab)', () => {
  const OLD_TEMPLATE = { blocks: [{ type: 'header', text: '릴리즈 {{payload.foo}}' }, { type: 'divider' }, { type: 'actions', actions: [{ label: '확인', action: 'publish', definition_key: 'org.moonklabs.weird', auth: { human_only: true } }] }] };
  // (a routing the three-form «기본» tab cannot show → the edit dialog opens on the advanced tab)
  const weird = (overrides: Record<string, unknown> = {}) => customWithId({
    id: 'def-weird', key: 'org.moonklabs.weird',
    payload_schema: { type: 'object', properties: { foo: { type: 'string' } }, required: [], additionalProperties: false },
    routing: { escalation: { kind: 'server_derived', target: 'none' }, broadcast: { kind: 'server_derived', target: 'goal_owner' } },
    block_template: OLD_TEMPLATE, ...overrides,
  });
  const content = () => document.body.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  const button = (text: string) => [...content().querySelectorAll('button')].find((b) => b.textContent === text || (b.textContent ?? '').includes(text)) as HTMLButtonElement;
  const setText = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    await act(async () => {
      const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const save = async () => { await act(async () => { button(koMessages.organization.eventEditSubmit).dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };
  const patched = (calls: { method?: string; body?: string }[]) => JSON.parse(calls.find((c) => c.method === 'PATCH')!.body!) as { block_template: unknown };

  it('⭐an old definition opens on the blocks (not the JSON) and saving it untouched sends the SAME template — the unknown block included', async () => {
    const calls = mockFetches([weird()]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);
    expect(content().querySelector('[data-testid="event-card-builder"]')).not.toBeNull();
    expect(content().querySelector('#event-block-template')).toBeNull();
    expect(content().querySelectorAll('[data-block-id]').length).toBe(3);
    // the words a first-time person reads (PO): the head says «카드 모양», not the field name · the tab says «고급» (the JSON is the «JSON 보기» button's word)
    const section = content().querySelector('[data-testid="event-block-template-section"]')!.textContent!;
    expect(section).toContain(koMessages.eventCardBuilder.cardShapeLabel);
    expect(section).not.toContain('block_template');
    expect([koMessages.organization.definerTabAdvanced, koMessages.eventCardBuilder.cardShapeLabel]).toEqual(['고급', '카드 모양']);
    expect(content().textContent).not.toContain('고급 (JSON)');
    await save();
    expect(patched(calls).block_template).toEqual(OLD_TEMPLATE);
  });

  it('⭐blocks and the JSON view exchange the SAME text: built → shown as JSON · the JSON changed → shown as blocks · what is saved is that text', async () => {
    const calls = mockFetches([weird({ block_template: null })]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);
    expect(content().querySelectorAll('[data-block-id]').length).toBe(0);
    await act(async () => { button(koMessages.eventCardBuilder.blockText).click(); });
    await setText(content().querySelector(`textarea[aria-label="${koMessages.eventCardBuilder.textField}"], input[aria-label="${koMessages.eventCardBuilder.textField}"]`) as HTMLInputElement, '블록으로 쓴 글 {{payload.foo}}');
    await act(async () => { button(koMessages.eventCardBuilder.viewJson).click(); });
    const json = content().querySelector('#event-block-template') as HTMLTextAreaElement;
    expect(JSON.parse(json.value)).toEqual({ blocks: [{ type: 'text', text: '블록으로 쓴 글 {{payload.foo}}' }] });
    await setText(json, JSON.stringify({ blocks: [{ type: 'header', text: 'JSON으로 고친 제목' }] }));
    await act(async () => { button(koMessages.eventCardBuilder.viewBuild).click(); });
    expect(content().querySelectorAll('[data-block-id]').length).toBe(1);
    expect((content().querySelector(`input[aria-label="${koMessages.eventCardBuilder.headerField}"]`) as HTMLInputElement).value).toBe('JSON으로 고친 제목');
    await save();
    expect(patched(calls).block_template).toEqual({ blocks: [{ type: 'header', text: 'JSON으로 고친 제목' }] });
  });

  it('⭐the events the page lists (a platform default and a disabled one too) are the targets a button of the card may pick — nothing is hidden', async () => {
    mockFetches([
      weird({ block_template: { blocks: [{ type: 'actions', actions: [{ label: '확인', action: 'publish', definition_key: '' }] }] } }),
      customWithId({ id: 'def-other', key: 'org.moonklabs.other', name: '다른 이벤트' }),
      customWithId({ id: 'def-off', key: 'org.moonklabs.paused', name: '꺼 둔 이벤트', enabled: false }),
      { ...customNoId(), id: undefined, key: 'preset.stage_changed', org_id: null, name: '기본 이벤트' },
    ]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta, 'org.moonklabs.weird');
    await act(async () => { (content().querySelector('[data-testid="action-row-0"] button[aria-label^="내보낼 이벤트"]') as HTMLButtonElement).click(); });
    for (const k of ['org.moonklabs.other', 'org.moonklabs.paused', 'preset.stage_changed']) expect(document.body.querySelector(`[data-testid="target-${k}"]`), k).not.toBeNull();
    expect(document.body.querySelector('[data-testid="target-org.moonklabs.paused"]')!.hasAttribute('data-disabled')).toBe(true); // (shown, with its reason — not hidden)
  });

  it('the dialog head lets the tabs drop to their own line and keeps the title its own width (on a phone the tabs used to eat the title: one letter per line — measured in a real Chrome at 430 → 320 px)', async () => {
    mockFetches([weird()]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);
    const head = content().querySelector('[data-testid="event-dialog-head"]') as HTMLElement;
    expect(head.className).toContain('flex-wrap');
    expect(head.querySelector('[data-slot="dialog-title"]')!.className).toContain('shrink-0');
  });

  it('every block taken out sends no template at all (null — the same as an empty JSON field)', async () => {
    const calls = mockFetches([weird({ block_template: { blocks: [{ type: 'text', text: '글' }] } })]);
    await mount();
    await rowAction(koMessages.organization.eventEditCta);
    await act(async () => { (content().querySelector('[data-testid="builder-block-0"] button[aria-label$="삭제"]') as HTMLButtonElement).click(); });
    await save();
    expect(patched(calls).block_template).toBeNull();
  });
});

// story 5080 — an organisation admin deletes an event definition of their own organisation that was never used (the SERVER decides: a used one / applied / repeating → 409 in its own sentence · a default 403)
describe('[SID:5080] event screen — delete (a rare hand: the row menu + one confirm)', () => {
  // (the suite's mount() draws no toast: this one puts the page inside the app's toast provider so what the person would READ can be asserted)
  async function mountWithToasts() {
    const { default: OrganizationEventsPage } = await import('./page');
    const { TopBarProvider } = await import('@/components/nav/top-bar-context');
    const { ToastProvider, useToast } = await import('@/components/ui/toast');
    // (the app's shell draws the toasts in its bottom dock — here a small watcher writes the toasts' words into the page)
    const Watcher = () => { const { toasts } = useToast(); return <ul data-testid="toast-words">{toasts.map((x) => <li key={x.id}>{`${x.title} ${x.body ?? ''}`}</li>)}</ul>; };
    await act(async () => { root.render(wrap(<ToastProvider><TopBarProvider><OrganizationEventsPage /><Watcher /></TopBarProvider></ToastProvider>)); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    const workflowTab = [...document.body.querySelectorAll('[role="tab"], button')].find((el) => el.textContent?.startsWith(koMessages.organization.recipeGalleryTabWorkflow)) as HTMLElement | undefined;
    if (workflowTab) { await act(async () => { workflowTab.click(); }); await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); }
  }
  const DELETE_ITEM = koMessages.organization.eventDeleteCta;
  const confirmBtn = () => [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventDeleteConfirmCta) as HTMLButtonElement;

  it('⭐«삭제» is in the row menu of the organisation\'s own definitions (enabled or turned off) — never on a default definition, and never a standing button', async () => {
    mockFetches([
      customWithId({ id: 'def-on', key: 'org.moonklabs.on_one', name: '켜진 것' }),
      customWithId({ id: 'def-off', key: 'org.moonklabs.off_one', name: '꺼진 것', enabled: false }),
      { ...customNoId(), id: 'preset-1', key: 'preset.work.status_changed', org_id: null, name: '기본' },
    ]);
    await mount();
    expect(await rowMenuLabels('org.moonklabs.on_one')).toContain(DELETE_ITEM);
    expect(await rowMenuLabels('org.moonklabs.off_one')).toContain(DELETE_ITEM);
    expect(await rowMenuLabels('preset.work.status_changed')).not.toContain(DELETE_ITEM);
    // not a standing button: the row itself draws no «삭제» button (only the menu has it)
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === DELETE_ITEM)).toBe(false);
  });

  it('⭐the confirm says what happens in plain words; «취소» calls nothing; the confirm calls DELETE on that definition\'s id and the list is read again', async () => {
    const calls = mockFetches([customWithId({ id: 'def-77', key: 'org.moonklabs.gone_soon' })]);
    await mount();
    await rowAction(DELETE_ITEM, 'org.moonklabs.gone_soon');
    const dialog = document.body.querySelector('[data-slot="dialog-content"]')!;
    expect(dialog.textContent).toContain(koMessages.organization.eventDeleteDialogTitle);
    expect(dialog.textContent).toContain('org.moonklabs.gone_soon');
    expect(dialog.textContent).toContain('되돌릴 수 없어요');
    expect(dialog.textContent).toContain('이미 쓰인 이벤트는 비활성화로 꺼 주세요');
    await act(async () => { ([...dialog.querySelectorAll('button')].find((b) => b.textContent === koMessages.common.cancel) as HTMLButtonElement).click(); });
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const listReads = () => calls.filter((c) => c.url === '/api/events/definitions' && (!c.method || c.method === 'GET')).length;
    const before = listReads();
    await rowAction(DELETE_ITEM, 'org.moonklabs.gone_soon');
    await act(async () => { confirmBtn().dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const del = calls.filter((c) => c.method === 'DELETE');
    expect(del.map((c) => c.url)).toEqual(['/api/events/definitions/def-77']);
    expect(listReads()).toBeGreaterThan(before); // (the screen reads the list again — the deleted one goes)
  });

  it('⭐a refusal (409: it was used) is shown in the SERVER\'s own sentence · nothing else is said', async () => {
    const sentence = '이 이벤트로 나간 카드가 2장 있어 지울 수 없어요 — 끄기는 돼요';
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      calls.push({ url, method: init?.method });
      // (the real shape: the server's HTTPException goes through the global handler → `error` with the code, the diagnostic `message` and the sentence for a person in `user_message`)
      if (init?.method === 'DELETE') return { ok: false, status: 409, json: async () => ({ data: null, error: { code: 'event_definition_has_cards', message: sentence, user_message: sentence, cards: 2 } }) };
      if (url === '/api/events/definitions') return { ok: true, json: async () => [customWithId({ id: 'def-used', key: 'org.moonklabs.used_one' })] };
      return { ok: true, json: async () => [] };
    }));
    await mountWithToasts();
    await rowAction(DELETE_ITEM, 'org.moonklabs.used_one');
    await act(async () => { confirmBtn().dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/events/definitions/def-used')).toBe(true);
    expect(document.body.textContent).toContain(sentence);
  });
});

describe('[SID:5081] event screen — a refusal of a hand says what could not be done and why, not «try again»', () => {
  const TITLE_DELETE = koMessages.organization.eventDeleteRefusedTitle;
  const TITLE_OFF = koMessages.organization.eventDeactivateRefusedTitle;
  const GENERIC = koMessages.organization.eventErrorGeneric;
  const SENTENCE = '이 이벤트로 나간 카드가 2장 있어 지울 수 없어요 — 끄기는 돼요';
  const confirmBtn = () => [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventDeleteConfirmCta) as HTMLButtonElement;

  async function mountWithToasts() {
    const { default: OrganizationEventsPage } = await import('./page');
    const { TopBarProvider } = await import('@/components/nav/top-bar-context');
    const { ToastProvider, useToast } = await import('@/components/ui/toast');
    const Watcher = () => { const { toasts } = useToast(); return <ul>{toasts.map((x) => <li key={x.id} data-testid="toast" data-head={x.title} data-body={x.body ?? ''} />)}</ul>; };
    await act(async () => { root.render(wrap(<ToastProvider><TopBarProvider><OrganizationEventsPage /><Watcher /></TopBarProvider></ToastProvider>)); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    const workflowTab = [...document.body.querySelectorAll('[role="tab"], button')].find((el) => el.textContent?.startsWith(koMessages.organization.recipeGalleryTabWorkflow)) as HTMLElement | undefined;
    if (workflowTab) { await act(async () => { workflowTab.click(); }); await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); }
  }
  const toastsNow = () => [...document.body.querySelectorAll('[data-testid="toast"]')].map((e) => ({ head: e.getAttribute('data-head'), body: e.getAttribute('data-body') }));
  const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };
  /** the page's fetch where one call (`method` on a definition id) answers as given and the rest is the usual list */
  function answer(method: 'DELETE' | 'PATCH', give: () => unknown) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === method && url.startsWith('/api/events/definitions/')) return give();
      if (url === '/api/events/definitions') return { ok: true, json: async () => [customWithId({ id: 'def-9', key: 'org.moonklabs.nine', name: '아홉' })] };
      return { ok: true, json: async () => [] };
    }));
  }
  const refusal = (status: number, error: Record<string, unknown>) => ({ ok: false, status, json: async () => ({ data: null, error }) });
  async function deleteIt() {
    await mountWithToasts();
    await rowAction(koMessages.organization.eventDeleteCta, 'org.moonklabs.nine');
    await act(async () => { confirmBtn().dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await settle();
  }

  it('⭐a delete the server refused in a sentence: the head says what could not be done, the body is the server\'s sentence — and «try again» is NOT said', async () => {
    answer('DELETE', () => refusal(409, { code: 'event_definition_has_cards', message: SENTENCE, user_message: SENTENCE, cards: 2 }));
    await deleteIt();
    expect(toastsNow()).toEqual([{ head: TITLE_DELETE, body: SENTENCE }]);
    expect(TITLE_DELETE).not.toContain('다시 시도');
  });

  it('⭐a delete that failed WITHOUT a sentence (an error the server has not put in words · a body that is not JSON · the network) is the plain «try again» — and the browser\'s own words never reach the screen', async () => {
    for (const give of [
      () => refusal(500, { code: 'INTERNAL_ERROR', message: 'Internal server error' }),
      () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } }),
      () => { throw new TypeError('Failed to fetch'); },
    ]) {
      answer('DELETE', give);
      await deleteIt();
      expect(toastsNow(), String(give)).toEqual([{ head: GENERIC, body: '' }]);
      await act(async () => { root.unmount(); }); container.remove();
      container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
    }
  });

  it('⭐turning an event off is the same: a sentence → «이벤트를 끄지 못했어요» + that sentence · none → the plain «try again»', async () => {
    const why = '이 이벤트를 끌 수 없어요';
    answer('PATCH', () => refusal(403, { code: 'forbidden', message: 'org admin/owner required', user_message: why }));
    await mountWithToasts();
    await rowAction(koMessages.organization.eventDeactivateCta, 'org.moonklabs.nine');
    const off = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventDeactivateConfirmCta) as HTMLButtonElement | undefined;
    await act(async () => { (off ?? ([...document.body.querySelectorAll('[data-slot="dialog-content"] button')].pop() as HTMLButtonElement)).dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await settle();
    expect(toastsNow()).toEqual([{ head: TITLE_OFF, body: why }]);
  });

  /** «발행 테스트» (the row menu): the admin types a payload and presses send — the dialog shows what the server said */
  async function testPublishWith(give: () => unknown) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (url === '/api/events/publish' && init?.method === 'POST') return give();
      if (url === '/api/events/definitions') return { ok: true, json: async () => [customWithId({ id: 'def-9', key: 'org.moonklabs.nine', name: '아홉' })] };
      return { ok: true, json: async () => [] };
    }));
    await mount();
    await rowAction(koMessages.organization.eventTestPublishCta, 'org.moonklabs.nine');
    const send = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === koMessages.organization.eventTestPublishSubmit) as HTMLButtonElement;
    await act(async () => { send.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await settle();
    return document.body.querySelector('[data-slot="dialog-content"]')!.textContent ?? '';
  }

  it('⭐«발행 테스트» with a payload the event does not accept: the dialog says WHICH field and why (the server\'s sentence) — not jsonschema\'s words, not «HTTP 400»', async () => {
    const field = 'stage 칸의 값이 이 이벤트가 받는 꼴과 맞지 않아요';
    const dialog = await testPublishWith(() => refusal(400, { code: 'invalid_payload', message: 'payload가 payload_schema를 위반합니다(1건)', user_message: field, errors: ["'x' does not match '^[a-z]+$'"] }));
    expect(dialog).toContain(field);
    expect(dialog).not.toContain('payload_schema');
    expect(dialog).not.toContain('does not match');
    expect(dialog).not.toContain('HTTP');
  });

  it('⭐«발행 테스트» that failed without a sentence or with the network down: the plain «try again» — never «HTTP 500» and never the browser\'s «Failed to fetch»', async () => {
    for (const give of [() => refusal(500, { code: 'INTERNAL_ERROR', message: 'Internal server error' }), () => { throw new TypeError('Failed to fetch'); }]) {
      const dialog = await testPublishWith(give);
      expect(dialog, String(give)).toContain(GENERIC);
      expect(dialog).not.toContain('HTTP');
      expect(dialog).not.toContain('Failed to fetch');
      expect(dialog).not.toContain('Internal server error');
      await act(async () => { root.unmount(); }); container.remove();
      container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
    }
  });

  it('⭐the diagnostic `message` of a refusal is never shown (only `user_message`): a refusal with a developer sentence in `message` and none for a person is the plain «try again»', async () => {
    answer('DELETE', () => refusal(409, { code: 'something_new', message: 'payload가 payload_schema를 위반합니다(1건)' }));
    await deleteIt();
    expect(toastsNow()).toEqual([{ head: GENERIC, body: '' }]);
    expect(document.body.textContent).not.toContain('payload_schema');
  });
});
