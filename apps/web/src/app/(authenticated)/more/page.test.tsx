// @vitest-environment jsdom
//
// story #2682(모바일 IA S2) — 「전체」(/more)를 평면 stub에서 데스크톱 GNB(nav-config.ts)
// 미러 그룹형 허브로 재건한 회귀가드. AC1(org 그룹·조직브리핑 포함)·AC3(아코디언 없음·stub
// 배너 제거)·중복 방지(flow/inbox/chats는 바텀 탭이 이미 depth 1로 커버)를 실 렌더로 잰다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../../messages/ko.json';

// story #fddd0e6b(IA ⑦ 전체 메뉴 AC1②) — jsdom엔 window.matchMedia가 없어 훅 자체를
// 모킹한다(workspace-frame-tabs.test.tsx·flow-client.test.tsx와 동일 패턴). 기본은
// desktop(false) — 기존 핀 8건은 이 기본값으로 회귀 0 유지.
let isMobileMock = false;
vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => isMobileMock,
  MOBILE_BREAKPOINT: 1024,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function wrap(node: React.ReactNode, Provider: React.ComponentType<{ children: React.ReactNode }>) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      <Provider>{node}</Provider>
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  isMobileMock = false;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

async function mount() {
  const { default: MorePage } = await import('./page');
  const { TopBarProvider } = await import('@/components/nav/top-bar-context');
  await act(async () => { root.render(wrap(<MorePage />, TopBarProvider)); });
}

// story #3946 — TopBarSlot은 렌더 없이(return null) context에만 title을 심는다. 이 파일의
// 기존 mount()는 소비처(<TopBar/> 등) 없이 Provider만 두르므로 title이 DOM에 아예 안
// 나타난다 — h1 카운트를 재려면 얇은 소비처가 하나 있어야 한다(chats/layout.test.tsx와
// 동일 원칙 — 무관한 실 <TopBar/> 트리는 끌어오지 않는다).
async function mountWithTopBarProbe() {
  const { default: MorePage } = await import('./page');
  const { TopBarProvider, useTopBar } = await import('@/components/nav/top-bar-context');
  function TopBarTitleProbe() {
    const { title } = useTopBar();
    return <div>{title}</div>;
  }
  function Combined({ children }: { children: React.ReactNode }) {
    return <TopBarProvider><TopBarTitleProbe />{children}</TopBarProvider>;
  }
  await act(async () => { root.render(wrap(<MorePage />, Combined)); });
}

describe('MorePage — story #2682 GNB 미러 그룹형 허브(AC1·AC3)', () => {
  // story #3824(UX-v3·FE 1, 페드루 PO 確定 2026-09-13 조건②) — 데스크톱 사이드바가
  // 5항목으로 줄어도 모바일 `/more`는 회귀 0(PO 조건) — NAV_GROUPS 미러 섹션 뒤에
  // LEGACY_NAV_ITEMS가 따라붙는다. 데스크톱 「보드」 자신의 「일감」(zoneDev) 섹션은
  // 그 유일한 항목(board)이 MOBILE_HUB_EXCLUDE_IDS에 있어 빈 채 안 뜬다(무변, 3824
  // 당시 그대로).
  // story #3855(customer-zero·셸, 페드루 PO 판정 2026-09-14 07:34Z 픽셀 커밋) — 「그 밖의
  // 화면」은 다시 단일 카드다(구 stub과 동형 카드 수, 내용만 다름) — §② 흡수 지도 머리말
  // (일감·연결·규칙·지식·이력·설정)은 그 카드 «안»의 소묶음(sub-heading, h2 아님)으로
  // 산다. h2 레벨엔 데스크톱 미러 3개(오늘·결과·연결·규칙) + legacy 카드 1개(그 밖의
  // 화면)뿐 — 소묶음 자체는 nav-config-legacy-grouping.test.ts·legacy-nav-ssot.test.tsx가
  // 전담(별도 축, 이 파일 관심사 아님).
  // story #4885(UI-2 AC4 PR 1) — 새 구조: 구역은 사이드바와 같은 한 정의(오늘 · 일감 · 에이전트 · 지식 · 조직 · 설정) + 맨 아래 «그 밖의 화면». 일감의 보드(탭 «일감»)와 오늘의 결재(탭 «결재»)는
  // 바텀 탭이 depth 1로 커버해 빠진다. 「더보기」 서랍과 그 소묶음 · 캡션은 걷혔다.
  // story 5031 (C1 4단계) — 폰 탭이 홈 · 채팅 · 에이전트 · 설정 넷이 됐다: 허브에서 빠지는 줄 = 홈(org-briefing) · 채팅(chats) · 에이전트(org-workforce) · 설정(settings). 일감(board)은 탭이 아니라 «일감» 구역(보드 · 목표 · 루프)에 남고,
  // «전체»(/more)는 탭이 아니라 상단 막대 검색 → ⌘K 「모든 화면」으로 열린다.
  it('⭐섹션(h2) 순서(폰 탭 넷): 팀 · 지식이 맨 위 두 구역 → [결재 한 줄 머리 없음] → 일감(보드 · 목표 · 루프) → 조직 → 그 밖의 화면 — 설정 구역은 설정 탭이 가져가 없다', async () => {
    await mount();
    // story #4292(유나 1안) — 한 항목 구역(오늘 · 설정)은 머리 없이 항목 줄 하나. 카드(구역)는 여섯 · 순서는 허브 순서(팀 · 지식 · 결재 · 일감 · 조직 · 그 밖).
    const sectionLabels = [...container.querySelectorAll('h2')].map((el) => el.textContent?.trim());
    expect(sectionLabels).toEqual(['팀', '지식', '일감', '조직', '그 밖의 화면']);
    const cards = [...container.querySelectorAll('[data-testid="more-section-card"]')];
    expect(cards).toHaveLength(6);
    expect(cards.map((c) => c.querySelector('[data-testid="more-menu-link"] span span')?.textContent)).toEqual(
      ['조직 구성원', '문서', '결재', '일감', '성과 보드', '리워드'],
    );
    // story #4291(PO) — 머리 없는 카드에 group 이름을 붙이지 않는다(구역 이름 = 그 한 항목 이름이라 화면 읽기가 같은 낱말을 두 번 읽음).
    expect(cards.map((c) => [c.getAttribute('role'), c.getAttribute('aria-label')])).toEqual(cards.map(() => [null, null]));
    // 같은 낱말이 한 카드에 두 번(머리 · 항목) 보이지 않는다.
    for (const card of cards) {
      const header = card.querySelector('[data-slot="ds-section-header"]')?.textContent;
      const rows = card.querySelectorAll('[data-testid="more-menu-link"]');
      if (header && rows.length === 1) expect(rows[0]!.querySelector('span span')?.textContent).not.toBe(header);
    }
    // 서랍의 «새 자리로 옮기는 중이에요» 캡션은 서랍과 함께 걷혔다.
    expect(container.querySelector('[data-testid="legacy-moving-caption"]')).toBeNull();
    expect([...container.querySelectorAll('[data-legacy-group]')]).toHaveLength(0);
  });

  it('「그 밖의 화면」 묶음(워크플로우·구성원)과 결재가 포함된다(AC1 — 기존 stub의 핵심 결함 수복 · 결재 탭이 없어져 «전체»가 결재의 입구 중 하나) · 에이전트 화면 입구(/organization/workforce)는 탭이라 여기 없다', async () => {
    await mount();
    expect(container.textContent).toContain('워크플로우');
    expect(container.textContent).toContain('구성원');
    expect([...container.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/organization/workforce')).toBe(false);
    const approvalsLink = [...container.querySelectorAll('a')].find((a) => (a.getAttribute('href') ?? '').startsWith('/inbox'));
    expect(approvalsLink).toBeDefined();
    expect(approvalsLink?.textContent).toContain('결재');
  });

  it('⭐홈 · 채팅 · 에이전트 · 설정(org-briefing · chats · org-workforce · settings)은 안 뜬다(바텀 탭이 이미 depth 1로 커버 — 중복 진입점 방지) · 일감(보드 /flow) · 결재는 뜬다(탭이 아니다)', async () => {
    await mount();
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
    for (const covered of ['/org-briefing', '/chats', '/organization/workforce', '/settings']) expect(hrefs, covered).not.toContain(covered);
    expect(hrefs).toContain('/flow');
    expect(hrefs.some((h) => h.startsWith('/inbox'))).toBe(true);
  });

  it('임시 stub 배너가 제거됐다(AC3)', async () => {
    await mount();
    expect(container.textContent).not.toContain('임시 목록');
  });

  it('아코디언이 아니다 — 전 섹션의 링크가 펼침 조작 없이 DOM에 항상 존재한다(AC3)', async () => {
    await mount();
    // <button aria-expanded>류 접이식 컨트롤이 그룹 헤더에 없다 — h2는 순수 텍스트.
    const toggles = [...container.querySelectorAll('[aria-expanded]')];
    expect(toggles.length).toBe(0);
    // story #4043(«이벤트»→«레시피» 낱말 통일) — 조직 그룹, 목록 순서상 뒤쪽 섹션이
    // 별도 조작 없이 이미 렌더돼 있다. 텍스트는 orgEvents 값을 따라 레시피로 바뀌었지만
    // href/route(/organization/events)는 이 카드 범위 밖(Tier2)이라 그대로.
    const eventsLink = [...container.querySelectorAll('a')].find((a) => a.textContent?.includes('워크플로우'));
    expect(eventsLink?.getAttribute('href')).toBe('/organization/events');
  });

  it('정적 항목은 절대경로, resource 항목은 bare 폴백 href를 쓴다(리팩터 전 규약 보존)', async () => {
    await mount();
    const links = [...container.querySelectorAll('a')];
    const membersLink = links.find((a) => a.textContent?.includes('구성원'));
    expect(membersLink?.getAttribute('href')).toBe('/organization/members');
    // story #2930 I3 — '스프린트'는 nav-config work 존에서 '보드'로 접혀 빠졌다(href는 옛
    // 흐름의 '/flow' 그대로 보존). resource 폴백 규약 자체를 확認하는 게 목적이라 대체 항목으로.
    const goalsLink = links.find((a) => a.textContent?.includes('목표'));
    expect(goalsLink?.getAttribute('href')).toBe('/goals');
  });

  it('doc a0da40c9 §21-1(2026-09-05) — 조직 그룹에 새로 추가됐던 성과 보드 항목(현 라벨 「성과 보드」, 4913 이름 통일 — 옛 「결과」, story #3824 navResults 개명)이 이 모바일 허브에도 뜬다(하나만 서면 모바일 진입점이 아예 없다는 규율의 회귀가드)', async () => {
    await mount();
    const insightsBoardLink = [...container.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/organization/insights-board');
    expect(insightsBoardLink?.textContent).toContain('성과 보드');
  });

  // story #4885 — «설정»은 머리 없는 자기 구역(카드)이고 «그 밖의 화면» 맨 아래엔 메뉴 입구를 따로 안 만드는 화면들이 선다(리워드 · 채널 채팅).
  it('설정 줄은 설정 탭이 가져가 여기 없고(story 5031), «그 밖의 화면»에는 리워드 · 채널 채팅이 있다(막다른 곳을 안 만든다)', async () => {
    await mount();
    const settingsLink = [...container.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/settings');
    expect(settingsLink).toBeUndefined();
    const links = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain('/rewards');
    expect(links).toContain('/channel');
  });
});

// story #fddd0e6b(IA ⑦ 전체 메뉴) — AC1 부제(수는 별도 파일 page.subtitle-data-driven.test.tsx
// 에서 SSOT 교체로 검증) · AC1② 탭 문장(useIsMobile) · AC2 설명 한 줄(23개 완전성은
// nav-config-descriptions.test.ts) · AC3 찾기 · AC4 형(Card·min-h-12·아코디언 0은 이미 위
// 「아코디언이 아니다」 핀이 재사용) 회귀가드.
describe('MorePage — story #fddd0e6b(IA ⑦ 전체 메뉴)', () => {
  function searchInput() {
    return container.querySelector('[data-testid="more-search-input"]') as HTMLInputElement;
  }

  async function typeQuery(value: string) {
    const input = searchInput();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('행마다 「무엇이 여기 있나」 한 줄(descriptionKey)이 이름 아래 선다(AC2)', async () => {
    await mount();
    const membersLink = [...container.querySelectorAll('a')].find((a) => a.textContent?.includes('구성원'));
    expect(membersLink?.textContent).toContain('사람과 에이전트 명단');
  });

  it('⭐탭 문장의 탭 이름은 탭바가 실제로 그리는 탭 그대로(story #4278 · 유나 ① → story 5031 폰 탭 넷): 「홈」·「채팅」·「에이전트」·「설정」(일감 · 전체 · 결재 탭은 없다)', async () => {
    isMobileMock = true;
    await mount();
    const hint = container.querySelector('[data-testid="more-tab-hint"]');
    expect(hint?.textContent).toBe('아래 탭(「홈」·「채팅」·「에이전트」·「설정」)에 있는 화면은 여기엔 없어요');
  });

  it('⭐데스크톱 폭(lg 이상)에선 탭 문장이 보이지 않는다(탭 바 자체가 없어 거짓이 되므로) — story #4222: JS 분기 대신 lg:hidden', async () => {
    // 서버·첫 렌더와 하이드레이션 뒤가 같아야(흔들림 0) 늘 그리고 CSS로 숨긴다 — display:none이라 데스크톱 스크린리더에도 안 읽힌다.
    isMobileMock = false;
    await mount();
    const hint = container.querySelector('[data-testid="more-tab-hint"]');
    expect(hint).not.toBeNull();
    expect(hint!.className.split(/\s+/)).toContain('lg:hidden');
    // story 4890 — the sentence moved under the sections (it explains what is NOT here); the top of the page is only the search row (no margin left behind on a desktop width).
    expect(hint!.nextElementSibling).toBeNull();
  });

  // story #3845(§①④, 2026-09-14) — retro·standup이 LEGACY_NAV_ITEMS에서 빠지며(각각
  // 「일감」 탭으로 흡수) '회고'·'스탠드업' 질의가 0건이 된다. 단독매치 검증 취지는
  // 그대로 두고 검색어만 흡수 대상이 아닌 고유명 'loops'로 바꾼다(다른 항목 이름/
  // 설명과 안 겹침).
  it('⭐찾기 — 입력값이 이름에 매치하면 그 행만 남고 나머지 구역은 숨는다', async () => {
    await mount();
    await typeQuery('워크플로우');
    const links = [...container.querySelectorAll('a')];
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toContain('워크플로우');
  });

  it('⭐찾기 — 입력값이 설명에만 매치해도 걸린다(이름+설명 둘 다 부분일치)', async () => {
    await mount();
    // '문서'(docs) 설명 = "우리가 쓴 글 — 규격·회의록·원본" — '회의록'은 설명에만 있다.
    await typeQuery('회의록');
    const links = [...container.querySelectorAll('a')];
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toContain('문서');
  });

  it('⭐찾기 — 0건이면 「「{q}」에 맞는 화면이 없어요」 한 줄만 뜨고 카드는 0장', async () => {
    await mount();
    await typeQuery('zzz-no-such-screen');
    // story #3913 — 리터럴 재-pin 대신 ko.json 템플릿 값을 {q} 치환해 대조.
    expect(container.querySelector('[data-testid="more-search-empty"]')?.textContent).toBe(
      koMessages.nav.moreSearchEmpty.replace('{q}', 'zzz-no-such-screen'),
    );
    expect(container.querySelectorAll('a')).toHaveLength(0);
  });

  it('⭐찾기 — 지우면 전량 복귀한다(story #3824로 총 링크 수 변동, 리터럴 수 대신 >1로 검증)', async () => {
    await mount();
    await typeQuery('워크플로우');
    expect(container.querySelectorAll('a')).toHaveLength(1);
    await typeQuery('');
    expect(container.querySelectorAll('a').length).toBeGreaterThan(1);
  });

  it('찾기 placeholder에 ⌘K를 언급하지 않는다(폰엔 키보드 단축키가 없어 거짓)', async () => {
    await mount();
    expect(searchInput().getAttribute('placeholder')).toBe('이 목록에서 화면 이름으로 찾기');
    expect(searchInput().getAttribute('placeholder')).not.toContain('⌘');
  });

  // story #4885 — 구역 = ds Card · 머리 = ds SectionHeader(h2) · 줄 = ds ListRow(asChild · 기본 높이 56 · 폰 누름 영역 44 이상). 손코딩 Link(min-h-12)는 걷었다.
  it('구역은 ds Card · 머리는 ds SectionHeader · 줄은 ds ListRow(기본 높이)다', async () => {
    await mount();
    expect(container.querySelectorAll('[data-slot="ds-card"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-slot="ds-section-header"]').length).toBeGreaterThan(0);
    const membersLink = [...container.querySelectorAll('a')].find((a) => a.textContent?.includes('구성원'));
    expect(membersLink?.getAttribute('data-slot')).toBe('ds-list-row');
    expect(membersLink?.getAttribute('data-density')).toBe('default');
    expect(membersLink?.className).toContain('min-h-ds-row');
    // 모든 메뉴 줄이 같은 부품이다(손코딩 줄이 섞이지 않는다).
    const links = [...container.querySelectorAll('[data-testid="more-menu-link"]')];
    expect(links.length).toBeGreaterThan(10);
    expect(links.every((a) => a.getAttribute('data-slot') === 'ds-list-row')).toBe(true);
    // 아이콘은 막대 · 길잡이와 같은 표(rail-icons)의 ds 글리프 — 모든 줄에 있다.
    expect(links.every((a) => a.querySelector('svg[data-icon]'))).toBe(true);
  });

  // story #4885 — 매일 쓰는 구역이 조직(줄 10개 · 약 700px) 뒤로 밀리지 않는다. story 5031 — 설정 줄은 설정 탭이 가져가 없고, 탭 넷이 가져간 줄(설정 · 에이전트 · 채팅 · 홈)은 어디에도 안 뜬다.
  it('⭐팀 · 지식 줄이 맨 위 · 일감 · 목표 줄은 조직 줄들보다 앞이다(조직 10줄 뒤로 밀리지 않는다) · 탭 넷이 가져간 줄(설정 · 에이전트 · 채팅 · 홈)은 없다', async () => {
    await mount();
    const labels = [...container.querySelectorAll('[data-testid="more-menu-link"]')].map((a) => a.querySelector('span span')?.textContent);
    const at = (name: string) => labels.indexOf(name);
    expect(at('조직 구성원')).toBeGreaterThan(-1);
    expect(at('조직 구성원')).toBeLessThan(at('문서'));
    expect(at('문서')).toBeLessThan(at('일감'));
    expect(at('일감')).toBeLessThan(at('목표'));
    expect(at('목표')).toBeLessThan(at('채널 연결'));
    for (const covered of [koMessages.nav.settings, koMessages.nav.workforce, '채팅', '대화', koMessages.nav.zoneNow]) expect(labels, covered).not.toContain(covered);
  });
});

// story #3946(규칙: 「TopBarSlot 제목은 그 화면에 다른 제목이 없을 때만 h1」) — 이 화면은
// 본문에 별도 마스트헤드가 없어(3946 AC1 실측) TopBarSlot의 h1이 그대로 유일한 h1이다.
describe('MorePage — 페이지 h1 1개(story #3946)', () => {
  it('⭐h1이 정확히 1개다(TopBarSlot 제목)', async () => {
    await mountWithTopBarProbe();
    expect(container.querySelectorAll('h1')).toHaveLength(1);
  });
});
