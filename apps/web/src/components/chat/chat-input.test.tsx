// @vitest-environment jsdom
//
// story #2032 — 채팅 입력 연속성(자동 포커스·대화별 임시저장·ESC 뒤로가기) 회귀가드.
// 순수 헬퍼(멘션/엔티티 파싱)는 기존 chat-input.test.ts가 이미 덮는다 — 이 파일은 그 위에
// 새로 얹은 상호작용(effect·localStorage·keydown 우선순위)을 실 렌더로 검증한다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatInput } from './chat-input';
import { invalidateOrgDomainLabels } from '@/hooks/use-org-domain-labels';
import { AttachmentNeedsProjectError } from '@/lib/chat-attachment-error';

// story #3289(도메인탈고정·축1 Phase1 FE잔여, AC2) — kanban-board.test.tsx와 동형 mock.
// orgId를 안 주면(기본 beforeEach) useOrgDomainLabels가 no-op이라 기존 44개 테스트는 무회귀.
const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => useDashboardContextMock(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function withIntl(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

function stubMatchMedia(coarse: boolean) {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: coarse } as MediaQueryList));
}

// story #2059(kanban-board.test.tsx)와 동일 패턴 — jsdom/Node의 네이티브 localStorage가
// 이 실행 환경에서 온전치 않아(--localstorage-file 미설정 시 .clear() 등이 없는 스텁으로
// 대체됨) Map 기반 페이크로 통째로 교체한다.
let store: Map<string, string>;
function stubLocalStorage() {
  store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  invalidateOrgDomainLabels(); // story #4748 — 라벨은 조직당 한 번 받아 두는 훅이라, 시험끼리 받아 둔 값을 물려주지 않게 비운다
  stubLocalStorage();
  stubMatchMedia(false); // 기본은 데스크톱(포인터 정밀) — AC1 대상
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function textarea(): HTMLTextAreaElement {
  return container.querySelector('textarea[data-slot="textarea"]') as HTMLTextAreaElement;
}

describe('ChatInput — 진입 시 자동 포커스(story #2032 AC1)', () => {
  it('데스크톱(pointer:fine)이면 마운트 직후 textarea에 포커스가 잡힌다', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    expect(document.activeElement).toBe(textarea());
  });

  it('터치 기기(pointer:coarse)면 자동 포커스하지 않는다(소프트 키보드가 화면을 덮는 것 방지)', async () => {
    stubMatchMedia(true);
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    expect(document.activeElement).not.toBe(textarea());
  });

  it('⭐inside the phone app the box waits for a tap, whatever pointer its web view names (story 5227)', async () => {
    vi.stubGlobal('PairedRoad', {}); // (the port the app puts on its page · the pointer is «fine» here)
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    expect(document.activeElement).not.toBe(textarea()); // reverted → focused → RED
  });
});

describe('ChatInput — 대화별 임시저장(story #2032 AC2/AC3/AC6)', () => {
  // story #4490 — drafts carry this browser's owner (`u:<user>:`): the same conversation's draft of another person is not read
  beforeEach(() => { window.localStorage.setItem('sprintable_tab_owner', 'user-a'); });
  afterEach(() => { window.localStorage.removeItem('sprintable_tab_owner'); });

  it('another person\'s draft for the same conversation is not shown (story #4490)', async () => {
    window.localStorage.setItem('sprintable:chat-draft:u:user-b:c1', 'B의 초안');
    window.localStorage.setItem('sprintable:chat-draft:c1', '주인 없는 옛 초안');
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    expect(textarea().value).toBe('');
  });

  it('마운트 시 그 대화의 저장된 초안을 복원한다(AC2)', async () => {
    window.localStorage.setItem('sprintable:chat-draft:u:user-a:c1', '쓰던 내용');
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    expect(textarea().value).toBe('쓰던 내용');
  });

  it('타이핑하면 그 대화 슬롯에 자동저장된다(AC2)', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    await act(async () => {
      const el = textarea();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(el, '작성 중');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(window.localStorage.getItem('sprintable:chat-draft:u:user-a:c1')).toBe('작성 중');
  });

  it('대화별로 분리된다 — A 대화 초안이 B 대화에 나타나지 않는다(AC3)', async () => {
    window.localStorage.setItem('sprintable:chat-draft:u:user-a:conv-A', 'A 대화 초안');
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="conv-B" onSend={vi.fn()} />));
    });
    expect(textarea().value).toBe(''); // B에는 A의 초안이 안 보임
    expect(window.localStorage.getItem('sprintable:chat-draft:u:user-a:conv-A')).toBe('A 대화 초안'); // A 것은 그대로 보존
  });

  it('메시지를 전송하면 그 대화의 임시저장이 비워진다(AC6)', async () => {
    window.localStorage.setItem('sprintable:chat-draft:u:user-a:c1', '보낼 내용');
    const onSend = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={onSend} />));
    });
    // the send button by its NAME (it used to be «the first button with an icon that is no menu» — the attach clip is such a button now, story 4887 P5-a)
    const sendButton = container.querySelector(`button[aria-label="${koMessages.chats.sendAction}"]`) as HTMLElement | null;
    await act(async () => {
      sendButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onSend).toHaveBeenCalledWith('보낼 내용', undefined, undefined);
    expect(window.localStorage.getItem('sprintable:chat-draft:u:user-a:c1')).toBeNull();
  });
});

describe('ChatInput — ESC 우선순위(story #2032 AC4/AC5)', () => {
  it('아무 오버레이도 안 열려 있으면 ESC가 onEscape를 부른다(AC4)', async () => {
    const onEscape = vi.fn();
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onEscape={onEscape} />));
    });
    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('멘션 후보가 열려 있으면 ESC는 그 후보를 먼저 닫고 onEscape는 안 부른다(AC5)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: 'm1', name: '오르테가' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const onEscape = vi.fn();
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onEscape={onEscape} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '@오');
      el.selectionStart = 2;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // 멘션 fetch가 resolve될 시간을 준다.
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull(); // 후보가 실제로 떠 있음(전제 확認)

    await act(async () => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(onEscape).not.toHaveBeenCalled(); // 후보 우선 — 대화 밖으로 안 나감
  });
});

describe('ChatInput — `#` 엔티티 피커 종류별 그룹화(story #2263 ㉠㉡㉢)', () => {
  it('뒤섞인 종류 응답이 실 렌더에서 종류별 머리글로 묶여 나온다(모르는 종류도 정상 렌더)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/api/entities/search')) {
        return new Response(JSON.stringify({
          // 일부러 인터리빙(doc·story·doc·sprint) — 그룹핑이 실제로 재배열해야만
          // "문서 둘"이 "스토리 하나"보다 앞으로 옮겨진다(그룹핑 없으면 원본 순서 그대로라
          // "스토리 하나"가 "문서 둘"보다 앞에 남아 이 assertion이 그 결여를 잡아낸다).
          data: [
            { entity_type: 'doc', entity_id: 'd1', title: '문서 하나', status: null },
            { entity_type: 'story', entity_id: 's1', title: '스토리 하나', status: 'in-progress' },
            { entity_type: 'doc', entity_id: 'd2', title: '문서 둘', status: null },
            { entity_type: 'sprint', entity_id: 'sp1', title: '스프린트 하나', status: null },
          ],
        }));
      }
      return new Response(JSON.stringify({ data: [] }));
    }));

    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" projectId="p1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '#');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // 엔티티 검색은 200ms 디바운스 뒤 fetch — 실 타이머로 흘려보낸다.
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });

    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    const text = listbox!.textContent ?? '';
    // ㉡: 인터리빙된 응답이 doc 그룹으로 다시 묶인다 — 그룹핑이 없다면 "문서 둘"은
    // 원본 순서상 "스토리 하나" 뒤에 그대로 남아 이 assertion이 실패한다(mutation-verified).
    expect(text.indexOf('문서 둘')).toBeLessThan(text.indexOf('스토리 하나'));
    expect(text.indexOf('문서 하나')).toBeLessThan(text.indexOf('문서 둘'));
    // ㉠: 종류 라벨이 글자로 보인다.
    expect(text).toContain('문서');
    expect(text).toContain('스토리');
    // ㉢: 모르는 종류(sprint)도 빈 값·물음표 없이 원문 그대로 정상 렌더된다.
    expect(text).toContain('sprint');
    expect(text).toContain('스프린트 하나');
  });

  // story #2522 — EmbedCard와 같은 클래스의 같은 gap(close-the-class, PO 지시 2026-08-08):
  // `#` 피커도 entity.status 원시값을 그대로 노출하고 있었다.
  it('후보 status가 번역된 말로 뜬다(원시값 in-review 노출 금지)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/api/entities/search')) {
        return new Response(JSON.stringify({
          data: [{ entity_type: 'story', entity_id: 's1', title: '스토리 하나', status: 'in-review' }],
        }));
      }
      return new Response(JSON.stringify({ data: [] }));
    }));

    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" projectId="p1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '#');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });

    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox!.textContent).toContain('검토 중');
    expect(listbox!.textContent).not.toContain('in-review');
  });
});

// story #3289(도메인탈고정·축1 Phase1 FE잔여, AC2) — 「네비」 실측 결과 사이드바/브레드크럼엔
// entity_type 렌더지점이 없고, 실제 렌더처가 이 `#` 엔티티 피커였다(kanban-board.test.tsx
// #3287 AC4와 동형 처방 — 참조 코어 chat-input-entity-tokens.ts는 diff 0, 여기서만 얹는다).
describe('ChatInput — org 엔티티명 라벨 오버라이드(story #3289 AC2)', () => {
  function stubFetchWithDomainLabels(
    entities: Array<{ entity_type: string; entity_id: string; title: string; status: string | null }>,
    labels: Array<{ domain: string; canonical_slug: string; label_ko: string | null; label_en: string | null }>,
  ) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/api/entities/search')) {
        return new Response(JSON.stringify({ data: entities }));
      }
      if (typeof url === 'string' && url.includes('/domain-labels')) {
        return new Response(JSON.stringify(labels));
      }
      return new Response(JSON.stringify({ data: [] }));
    }));
  }

  it('오버라이드 없는 org(빈 목록)면 canonical entityTypeLabel() 그대로("스토리", 회귀 0)', async () => {
    stubFetchWithDomainLabels(
      [{ entity_type: 'story', entity_id: 's1', title: '스토리 하나', status: null }],
      [],
    );
    useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', orgId: 'org-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });

    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" projectId="p1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '#');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });

    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox!.textContent).toContain('스토리');
  });

  it('org가 story 라벨을 오버라이드하면 `#` 피커 그룹 헤더가 그 문구로 바뀐다', async () => {
    // 제목 자체에 "스토리" 문자열이 없어야 group-header 텍스트만 정확히 잰다(entity.title은
    // 자유 텍스트라 우연히 겹치면 assertion이 오염된다).
    stubFetchWithDomainLabels(
      [{ entity_type: 'story', entity_id: 's1', title: '표시용 제목', status: null }],
      [{ domain: 'entity_type', canonical_slug: 'story', label_ko: '작업건', label_en: null }],
    );
    useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', orgId: 'org-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });

    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" projectId="p1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '#');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // domain-labels 조회(useOrgDomainLabels)와 entity 검색(useEntityPicker, 200ms 디바운스)이
    // 둘 다 흐를 시간을 준다.
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });

    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox!.textContent).toContain('작업건');
    expect(listbox!.textContent).not.toContain('스토리');
  });
});

// story #2942(2921-S5, doc steer-event-axis-design-2927 §2/§4) — composer STEER 모드.
// 본문(@/#) in-text 트리거와 완전히 분리된 별도 send path라 그쪽 기존 44개 테스트는
// 무회귀(위 describe 블록들 그대로) — 이 블록은 STEER 전용 표면만 잰다.
describe('ChatInput — STEER 모드(story #2942)', () => {
  const PARTICIPANTS = [
    { member_id: 'me', name: '나' },
    { member_id: 'u1', name: '동료1' },
  ];

  function toggleBtn(): HTMLButtonElement | null {
    return [...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '작업 지시') as HTMLButtonElement | undefined ?? null;
  }

  function setValue(el: HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? window.HTMLSelectElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  }

  it('참가자가 본인 1명뿐이면(대상 0명) STEER 토글 자체가 안 보인다', async () => {
    await act(async () => {
      root.render(withIntl(
        <ChatInput threadId="c1" onSend={vi.fn()} currentTeamMemberId="me" participants={[{ member_id: 'me', name: '나' }]} />,
      ));
    });
    expect(toggleBtn()).toBeNull();
  });

  it('대상이 있으면 토글이 보이고, 클릭하면 STEER 패널이 열려 textarea placeholder가 바뀐다', async () => {
    await act(async () => {
      root.render(withIntl(
        <ChatInput threadId="c1" onSend={vi.fn()} currentTeamMemberId="me" participants={PARTICIPANTS} />,
      ));
    });
    expect(toggleBtn()).not.toBeNull();
    await act(async () => { toggleBtn()!.click(); });
    expect(container.textContent).toContain('작업 지시');
    expect(textarea().placeholder).toBe('지시 내용을 입력하세요');
    // 본인(me)은 대상 select에 없다 — 본인에게 STEER를 보내는 건 무의미.
    const select = container.querySelector('select') as HTMLSelectElement;
    expect(select.textContent).not.toContain('나');
    expect(select.textContent).toContain('동료1');
  });

  it('대상 + 지시 글이면 전송 버튼이 켜진다 — 일감(작업)은 붙이는 맥락일 뿐 필수가 아니다(story 4920)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/api/entities/search')) {
        return new Response(JSON.stringify({ data: [{ entity_type: 'story', entity_id: 's1', title: '대상 스토리', status: 'in-progress' }] }));
      }
      return new Response(JSON.stringify({ data: [] }));
    }));
    await act(async () => {
      root.render(withIntl(
        <ChatInput threadId="c1" onSend={vi.fn()} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" />,
      ));
    });
    await act(async () => { toggleBtn()!.click(); });
    const sendBtn = container.querySelector('[data-testid="chat-send"]') as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    // 지시 텍스트만 채움 — 여전히 비활성(대상 미선택).
    await act(async () => { setValue(textarea(), '이제 A로 가자'); });
    expect(sendBtn.disabled).toBe(true);

    // 대상 선택 → 켜진다(작업은 안 골라도).
    const select = container.querySelector('select') as HTMLSelectElement;
    await act(async () => { setValue(select, 'u1'); });
    expect(sendBtn.disabled).toBe(false);

    // 작업을 골라도 켜진 채(맥락을 붙이는 것).
    const workItemInput = container.querySelectorAll('input[type="text"]')[0] as HTMLInputElement;
    await act(async () => { setValue(workItemInput, '대상'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    const candidate = [...container.querySelectorAll('[role="listbox"] button')].find((b) => b.textContent?.includes('대상 스토리')) as HTMLButtonElement;
    expect(candidate, '작업 후보를 못 찾음').toBeDefined();
    await act(async () => { candidate.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
    expect(sendBtn.disabled).toBe(false);
  });

  it('전송 성공 — POST /api/events/publish를 정확한 body로 호출하고, 성공 後 STEER 패널이 닫힌다', async () => {
    let publishBody: unknown = null;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url.includes('/api/entities/search')) {
        return new Response(JSON.stringify({ data: [{ entity_type: 'story', entity_id: 's1', title: '대상 스토리', status: 'in-progress' }] }));
      }
      if (url === '/api/events/publish' && init?.method === 'POST') {
        publishBody = JSON.parse(init.body ?? '{}');
        return new Response(JSON.stringify({ data: { conversation_id: 'c1', message_id: 'm1' } }), { status: 201 });
      }
      return new Response(JSON.stringify({ data: [] }));
    }));
    await act(async () => {
      root.render(withIntl(
        <ChatInput threadId="c1" onSend={vi.fn()} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" />,
      ));
    });
    await act(async () => { toggleBtn()!.click(); });
    await act(async () => { setValue(textarea(), '이제 A로 가자'); });
    const select = container.querySelector('select') as HTMLSelectElement;
    await act(async () => { setValue(select, 'u1'); });
    const workItemInput = container.querySelectorAll('input[type="text"]')[0] as HTMLInputElement;
    await act(async () => { setValue(workItemInput, '대상'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    const candidate = [...container.querySelectorAll('[role="listbox"] button')][0] as HTMLButtonElement;
    await act(async () => { candidate.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });

    const sendBtn = container.querySelector('[data-testid="chat-send"]') as HTMLButtonElement;
    await act(async () => { sendBtn.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(publishBody).toEqual({
      definition_key: 'preset.steer.instruct',
      conversation_id: 'c1',
      payload: {
        work_item_type: 'story', work_item_id: 's1',
        target_member_id: 'u1', instruction: '이제 A로 가자',
      },
    });
    // 성공 後 패널이 닫힌다(steerMode=false) — placeholder가 원래대로 돌아온다.
    expect(container.textContent).not.toContain('작업 지시');
  });

  it('422 conversation_target_mismatch — 명시 한국어 에러 카피가 뜨고 패널은 열린 채 유지된다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (url.includes('/api/entities/search')) {
        return new Response(JSON.stringify({ data: [{ entity_type: 'story', entity_id: 's1', title: '대상 스토리', status: 'in-progress' }] }));
      }
      if (url === '/api/events/publish' && init?.method === 'POST') {
        return new Response(JSON.stringify({ detail: { code: 'conversation_target_mismatch', message: 'internal BE msg', errors: ['u1'] } }), { status: 422 });
      }
      return new Response(JSON.stringify({ data: [] }));
    }));
    await act(async () => {
      root.render(withIntl(
        <ChatInput threadId="c1" onSend={vi.fn()} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" />,
      ));
    });
    await act(async () => { toggleBtn()!.click(); });
    await act(async () => { setValue(textarea(), '이제 A로 가자'); });
    const select = container.querySelector('select') as HTMLSelectElement;
    await act(async () => { setValue(select, 'u1'); });
    const workItemInput = container.querySelectorAll('input[type="text"]')[0] as HTMLInputElement;
    await act(async () => { setValue(workItemInput, '대상'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    const candidate = [...container.querySelectorAll('[role="listbox"] button')][0] as HTMLButtonElement;
    await act(async () => { candidate.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });

    const sendBtn = container.querySelector('[data-testid="chat-send"]') as HTMLButtonElement;
    await act(async () => { sendBtn.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // BE 원문 메시지가 아니라 doc §4가 요구하는 명시 카피로 교체돼야 한다.
    expect(container.textContent).not.toContain('internal BE msg');
    expect(container.textContent).toContain('이 스레드에 없는 사람에게는 여기서 작업 지시를 보낼 수 없어요');
    // 패널은 열린 채 유지(재시도 가능 — 대상 재선택 등).
    expect(container.textContent).toContain('작업 지시');
  });

  // story #3601(디디 전수 표 2026-09-07) — 실 BE 봉투({data:null,error:{code,message},
  // meta:null}, BE 전역 http_exception_handler 그대로)로도 같은 명시 카피가 선다.
  // 위 테스트는 `{detail:{...}}` 모양이라 body?.detail?.code가 항상 undefined였던
  // 예전 코드에서도(우연히) 통과했다 — 이 테스트가 실 봉투 회귀를 고정한다.
  it('422 conversation_target_mismatch — 실 봉투({error:{code,message}})로도 명시 카피가 뜬다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (url.includes('/api/entities/search')) {
        return new Response(JSON.stringify({ data: [{ entity_type: 'story', entity_id: 's1', title: '대상 스토리', status: 'in-progress' }] }));
      }
      if (url === '/api/events/publish' && init?.method === 'POST') {
        return new Response(JSON.stringify({ data: null, error: { code: 'conversation_target_mismatch', message: 'internal BE msg', errors: ['u1'] }, meta: null }), { status: 422 });
      }
      return new Response(JSON.stringify({ data: [] }));
    }));
    await act(async () => {
      root.render(withIntl(
        <ChatInput threadId="c1" onSend={vi.fn()} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" />,
      ));
    });
    await act(async () => { toggleBtn()!.click(); });
    await act(async () => { setValue(textarea(), '이제 A로 가자'); });
    const select = container.querySelector('select') as HTMLSelectElement;
    await act(async () => { setValue(select, 'u1'); });
    const workItemInput = container.querySelectorAll('input[type="text"]')[0] as HTMLInputElement;
    await act(async () => { setValue(workItemInput, '대상'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    const candidate = [...container.querySelectorAll('[role="listbox"] button')][0] as HTMLButtonElement;
    await act(async () => { candidate.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });

    const sendBtn = container.querySelector('[data-testid="chat-send"]') as HTMLButtonElement;
    await act(async () => { sendBtn.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(container.textContent).not.toContain('internal BE msg');
    expect(container.textContent).toContain('이 스레드에 없는 사람에게는 여기서 작업 지시를 보낼 수 없어요');
  });

  // story #3203(카디르 QA 블로킹·2026-08-29) — BE가 orphan participant.name을 이제 null로
  // 실어보낸다(예전엔 uuid 앞 8자였으나 그마저 없어짐). 대상 select가 `p.name ?? p.member_id`
  // 폴백을 쓰고 있어 36자 uuid 전체가 옵션 텍스트로 그대로 새는 회귀였다 — 이 PR의 BE 변경이
  // 처음 깨운 것이라 pin 필수.
  it('대상 참가자의 name이 null이고 resolved=false면(BE orphan 폴백) "알 수 없는 구성원"으로 뜬다 — uuid 전체 노출 금지', async () => {
    // story #3758(9번째) — 낱말 정("멤버"→"구성원") + resolved 비트 명시.
    const orphanId = '767988e5-df5b-48e8-9964-7062fe84d691';
    await act(async () => {
      root.render(withIntl(
        <ChatInput
          threadId="c1"
          onSend={vi.fn()}
          currentTeamMemberId="me"
          participants={[{ member_id: 'me', name: '나', resolved: true }, { member_id: orphanId, name: null, resolved: false }]}
        />,
      ));
    });
    await act(async () => { toggleBtn()!.click(); });
    const select = container.querySelector('select') as HTMLSelectElement;
    expect(select.textContent).toContain('알 수 없는 구성원');
    expect(select.textContent).not.toContain(orphanId);
  });
});

// story #3000 로드맵 PR-B(L1) — floating 드롭다운(멘션 등)은 --elev-overlay 토큰이어야 한다
// (shadow-md 리터럴 회귀가드).
describe('ChatInput — 로드맵 PR-B L1(floating elev-overlay)', () => {
  it('멘션 후보 드롭다운이 shadow-[var(--elev-overlay)]를 쓰고 shadow-md는 안 쓴다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: 'm1', name: '오르테가' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '@오');
      el.selectionStart = 2;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    expect(listbox?.className).toContain('shadow-[var(--elev-overlay)]');
    expect(listbox?.className).not.toContain('shadow-md');
  });
});

// story #92f00dc4(Chat ②층 FE, doc exec-command-final-spec-92f00dc4 §①) — 서버에서 실행
// 카탈로그(done/assign/priority) 자동완성 회귀가드.
describe('ChatInput — 서버에서 실행 커맨드 자동완성(story #92f00dc4 §①)', () => {
  // story 4887 (UI-4 P1) — a long argument hint (`/priority ‹스토리#› ‹critical|high|medium|low›`) ran past the 320 px list and was cut mid-word on dev. The hint must be the part that
  // gives way (min-w-0 + truncate, the whole hint on the title), the list must not scroll sideways, and the name and the description must keep their room (shrink-0).
  it('4887 ⭐ a long argument hint truncates (title = the whole hint); the list does not scroll sideways; name and description keep their room', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '/');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const listbox = container.querySelector('[role="listbox"][aria-label="커맨드 후보"]') as HTMLElement;
    expect(listbox.className).toContain('overflow-x-hidden');
    const rows = [...listbox.querySelectorAll('button[role="option"]')] as HTMLElement[];
    const withHint = rows.filter((r) => r.querySelector('span[title]'));
    expect(withHint.length).toBeGreaterThanOrEqual(3); // done · assign · priority carry a hint
    for (const row of withHint) {
      const spans = [...row.querySelectorAll('span')] as HTMLElement[];
      const name = spans.find((s) => s.textContent?.startsWith('/'))!;
      const hint = row.querySelector('span[title]') as HTMLElement;
      const desc = spans[spans.length - 1]!;
      expect(hint.className).toContain('min-w-0');
      expect(hint.className).toContain('truncate');
      expect(hint.className).not.toContain('shrink-0');
      expect(hint.getAttribute('title')).toBe(hint.textContent);
      expect(name.className).toContain('shrink-0');
      expect(desc.className).toContain('shrink-0');
    }
    const priority = rows.find((r) => r.textContent?.includes('/priority'))!;
    expect((priority.querySelector('span[title]') as HTMLElement).getAttribute('title')).toContain('critical|high|medium|low');
  });

  it('"/" 입력 시 done/assign/priority가 인자 힌트와 함께 뜬다', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '/');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const listbox = container.querySelector('[role="listbox"][aria-label="커맨드 후보"]');
    expect(listbox).not.toBeNull();
    const text = listbox!.textContent ?? '';
    expect(text).toContain('/done');
    expect(text).toContain('/assign');
    expect(text).toContain('/priority');
    expect(text).toContain('‹스토리#›'); // done 인자 힌트
    expect(text).toContain('‹스토리#› ‹구성원 이름›'); // assign 인자 힌트
    // 회귀가드 — commandArgHintPriority는 `<critical|high|medium|low>`처럼 `<...>`를 쓰면
    // next-intl이 rich-text 태그 문법으로 오인해 파싱 실패, 화면에 "chats.commandArgHintPriority"
    // 원시 키가 그대로 새는 실사고가 있었다(스크린샷 검증으로 발견). guillemet(‹›)로 우회.
    expect(text).not.toContain('chats.commandArgHintPriority');
    expect(text).toContain('critical|high|medium|low');
  });

  it('/do 접두로 좁히면 done만 남는다(prefix 필터 회귀 없음)', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '/do');
      el.selectionStart = 3;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const listbox = container.querySelector('[role="listbox"][aria-label="커맨드 후보"]');
    const text = listbox!.textContent ?? '';
    expect(text).toContain('/done');
    expect(text).not.toContain('/assign');
    expect(text).not.toContain('/priority');
  });

  it('done 후보 클릭 시 입력창이 "/done "으로 채워진다(기존 selectCommand 경로 재사용 확認)', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '/');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const button = [...container.querySelectorAll('[role="listbox"][aria-label="커맨드 후보"] button')]
      .find((b) => b.textContent?.includes('/done')) as HTMLButtonElement;
    expect(button).toBeTruthy();
    await act(async () => { button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(el.value).toBe('/done ');
  });
});

// story #92f00dc4(doc §🎯 모호 후보 클릭) — 결과 카드의 후보 클릭이 입력창을 채우는 배선
// (chat-view.tsx handleFillComposer → ChatInput의 prefillCommand prop).
describe('ChatInput — prefillCommand(story #92f00dc4 §🎯 모호 후보 클릭 배선)', () => {
  it('prefillCommand가 오면 입력창이 그 텍스트로 교체+포커스된다(즉시 전송 아님)', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} prefillCommand={{ text: '/assign #2947 채영1', nonce: 1 }} />));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); // requestAnimationFrame 흘려보냄
    expect(textarea().value).toBe('/assign #2947 채영1');
    expect(document.activeElement).toBe(textarea());
  });

  it('같은 nonce가 재전달되면(리렌더) 중복 적용하지 않는다 — 사용자가 그 사이 지운 텍스트를 되살리지 않음', async () => {
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} prefillCommand={{ text: '/done #1', nonce: 1 }} />));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, ''); // 사용자가 지움
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // 같은 nonce=1로 리렌더(부모가 다른 이유로 재렌더된 상황 재현) — effect가 재적용하면 안 됨.
    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} prefillCommand={{ text: '/done #1', nonce: 1 }} />));
    });
    expect(textarea().value).toBe('');
  });
});

// story #3997 CHANGES(페드루 PO 지적 2026-09-17) — @멘션 후보가 `/api/members`를 그대로
// 쓰는데 「시스템 발행」을 안 걸러 멘션할 수 있던 결함(연결 대상이 아닌 내부 멤버).
describe('ChatInput — @멘션 후보 시스템 발행 제외(story #3997 CHANGES)', () => {
  it('⭐@멘션 드롭다운에 「시스템 발행」이 안 뜨고 실 멤버는 그대로 뜬다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/api/members')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'm1', name: '유나', type: 'human', role: 'member' },
            { id: 'sp1', name: '시스템 발행', type: 'agent', role: 'member', runtime_type: 'system-publisher' },
            { id: 'a1', name: '점검봇', type: 'agent', role: 'member', runtime_type: 'claude-code' },
          ],
        }));
      }
      return new Response(JSON.stringify({ data: [] }));
    }));

    await act(async () => {
      root.render(withIntl(<ChatInput threadId="c1" projectId="p1" onSend={vi.fn()} />));
    });
    const el = textarea();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(el, '@');
      el.selectionStart = 1;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    const text = listbox!.textContent ?? '';
    expect(text).not.toContain('시스템 발행');
    expect(text).toContain('유나');
    expect(text).toContain('점검봇');
  });
});

describe('ChatInput — files over the cap are said, not dropped in silence (story #4474)', () => {
  const files = (n: number, from = 0) => Array.from({ length: n }, (_, i) => new File(['x'], `f${from + i}.txt`, { type: 'text/plain' }));
  async function pick(list: File[]) {
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: list });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  const dropped = () => container.querySelector('[data-testid=chat-attachments-dropped]');

  it('12 picked at once: 10 are kept and the line says the 2 left out and why', async () => {
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onUploadFile={vi.fn()} />)); });
    await pick(files(12));
    expect(container.textContent).toContain('f9.txt');
    expect(container.textContent).not.toContain('f10.txt');
    expect(dropped()?.textContent).toBe('고른 파일 중 마지막 2개는 올리지 못했어요 — 한 메시지에 최대 10개까지 올릴 수 있어요.');
    expect(dropped()?.getAttribute('role')).toBe('status');
    expect(container.textContent).not.toContain('한 번에 최대 10개까지 올릴 수 있어요.'); // said once, by the dropped line
  });

  it('8 kept, then 4 more: the 2 that did not fit are counted (not 4)', async () => {
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onUploadFile={vi.fn()} />)); });
    await pick(files(8));
    expect(dropped()).toBeNull(); // nothing left out yet
    await pick(files(4, 8));
    expect(dropped()?.textContent).toContain('마지막 2개는 올리지 못했어요');
  });

  it('exactly at the cap: no dropped line, the old «at most 10» line stays; removing one clears a dropped line', async () => {
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onUploadFile={vi.fn()} />)); });
    await pick(files(10));
    expect(dropped()).toBeNull();
    expect(container.textContent).toContain('한 번에 최대 10개까지 올릴 수 있어요.');
    await pick(files(1, 10));
    expect(dropped()?.textContent).toContain('마지막 1개는 올리지 못했어요');
    const removeLabel = (koMessages as { chats: { removeAttachment: string } }).chats.removeAttachment;
    const remove = container.querySelector(`button[aria-label="${removeLabel}"]`) as HTMLButtonElement;
    expect(remove).not.toBeNull();
    await act(async () => { remove.click(); });
    expect(dropped()).toBeNull();
  });
});

// story 4510: the textarea's blur closed the pickers on a 150 ms timer that nobody cleared. A test that ended within 150 ms of a
// blur left it running past the file — CI shard 1 caught «window is not defined» from chat-input.tsx onBlur after
// chat-view.4444.test.tsx (run 37085485591). The timer now goes with the component.
describe('ChatInput — the blur timer goes with the component (story 4510)', () => {
  it('a blur then an unmount leaves no timer behind; a second blur replaces the first', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} />)); });
      const before = vi.getTimerCount();
      await act(async () => { textarea().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      await act(async () => { textarea().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      expect(vi.getTimerCount()).toBe(before + 1); // one pending close, not two
      await act(async () => { root.unmount(); });
      expect(vi.getTimerCount()).toBe(before); // nothing of ours runs after the component is gone
      root = createRoot(container); // afterEach unmounts again
    } finally {
      vi.useRealTimers();
    }
  });
});

// story 4847 — a room with no project (it outlives its project since 4846 PR1) cannot take a NEW attachment: the refusal is a CODE, and the composer says why in its own words
// instead of the bare «첨부 업로드 실패». (4846 PR2 · AC6 lifts the refusal; the code then simply stops coming and these tests describe the refusal only.)
describe('ChatInput — 프로젝트 없는 방의 첨부 거절을 까닭과 함께 말한다(story 4847)', () => {
  const needs = koMessages.chats.attachmentNeedsProject;
  const generic = koMessages.chats.attachmentUploadFailed;
  async function pickOne() {
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  async function pressEnter() {
    await act(async () => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }
  const alertText = () => [...container.querySelectorAll('[role=alert]')].map((e) => e.textContent).join(' | ');

  it('⭐the upload refused by code → the one-line reason, not the bare failure', async () => {
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onUploadFile={vi.fn().mockRejectedValue(new AttachmentNeedsProjectError())} />)); });
    await pickOne();
    await pressEnter();
    expect(alertText()).toContain(needs);
    expect(alertText()).not.toContain(generic);
  });

  it('any other upload failure still says the bare failure', async () => {
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onUploadFile={vi.fn().mockRejectedValue(new Error('boom'))} />)); });
    await pickOne();
    await pressEnter();
    expect(alertText()).toContain(generic);
    expect(alertText()).not.toContain(needs);
  });

  it('⭐the send that registers the attachment refused by code → the same reason, not «전송 실패»', async () => {
    const onSend = vi.fn().mockRejectedValue(new AttachmentNeedsProjectError());
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={onSend} onUploadFile={vi.fn().mockResolvedValue({ url: 'u', name: 'a.txt', content_type: 'text/plain', size: 1 })} />)); });
    await pickOne();
    await pressEnter();
    expect(onSend).toHaveBeenCalled();
    expect(alertText()).toContain(needs);
    expect(alertText()).not.toContain(koMessages.chats.sendFailed);
  });

  it('a send refused any other way still says «전송 실패»', async () => {
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn().mockRejectedValue(new Error('403'))} />)); });
    await act(async () => { textarea().focus(); });
    const ta = textarea();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, '안녕');
    await act(async () => { ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await pressEnter();
    expect(alertText()).toContain(koMessages.chats.sendFailed);
    expect(alertText()).not.toContain(needs);
  });

  it('⭐a coded refusal and then an ordinary failure on the next try: the second says the bare failure (the first reason is not carried over)', async () => {
    const upload = vi.fn().mockRejectedValueOnce(new AttachmentNeedsProjectError()).mockRejectedValue(new Error('boom'));
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onUploadFile={upload} />)); });
    await pickOne();
    await pressEnter();
    expect(alertText()).toContain(needs);
    await pressEnter();
    expect(alertText()).toContain(generic);
    expect(alertText()).not.toContain(needs);
  });

  it('⭐the reason goes away with the next try (it is not left standing)', async () => {
    const upload = vi.fn().mockRejectedValueOnce(new AttachmentNeedsProjectError()).mockResolvedValue({ url: 'u', name: 'a.txt', content_type: 'text/plain', size: 1 });
    await act(async () => { root.render(withIntl(<ChatInput threadId="c1" onSend={vi.fn()} onUploadFile={upload} />)); });
    await pickOne();
    await pressEnter();
    expect(alertText()).toContain(needs);
    await pressEnter();
    expect(alertText()).not.toContain(needs);
  });
});
