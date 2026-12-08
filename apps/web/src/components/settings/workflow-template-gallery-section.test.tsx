// @vitest-environment jsdom
//
// story #3293(도메인탈고정 축2-ⓒ) — 구세대 workflow_templates 소비를 신세대
// (EventDefinition/recipe_role_bindings, 축2-ⓐ story #3288) 이전에 맞춰 전면 재작성.
// story #2501(error.message 분기)·#3010(elev-card 토큰) 회귀가드는 새 fetch 표면
// (/api/events/definitions 계열)에 맞춰 그대로 보존.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { WorkflowTemplateGallerySection } from './workflow-template-gallery-section';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

let LOCALE: 'ko' | 'en' = 'ko';
function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale={LOCALE} messages={LOCALE === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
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
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

const DEFINITION = {
  id: 'def-1',
  key: 'preset.test.recipe',
  org_id: null,
  name: '테스트 레시피',
  description: '설명',
  payload_schema: { properties: { stage: { enum: ['step_1'] } } },
  stage_metadata: {},
  enabled: true,
};

function stubFetch(overrides: Record<string, unknown> = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [DEFINITION] };
    if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
    if (url.includes('/api/events/definitions/def-1/bindings')) {
      // step_1이 이미 배정돼 있어야 requiredStages 검증(빈 매핑 차단)을 통과하고
      // 실제 apply fetch까지 도달한다 — 이 describe 블록의 관심사는 apply 실패
      // 응답 렌더링이지 역할매핑 완결성 검증이 아니므로 최소 fixture로 그 표면만 자른다.
      return { ok: true, json: async () => ({ bindings: { step_1: 'agent-1' } }) };
    }
    if (url === '/api/events/definitions/def-1/apply' && overrides['apply']) {
      return overrides['apply'];
    }
    throw new Error('unexpected fetch: ' + url);
  }));
}

// story #3519(§16-7 2부, PO 確定 2026-09-05) — defRes(주, 갤러리 몸통)와 memberRes
// (부수)가 미격리 Promise.all에 있어, memberRes가 네트워크단 reject하면 defRes도
// 조용히 못 채워져 갤러리가 거짓 "항목 없음"으로 보이던 결함의 회귀가드.
describe('WorkflowTemplateGallerySection — Promise.all 부수 격리(story #3519)', () => {
  it('/api/team-members가 네트워크 reject해도 정의 목록(주 데이터)은 그대로 뜬다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [DEFINITION] };
      if (url.includes('/api/team-members')) throw new Error('network down');
      if (url.includes('/api/events/definitions/def-1/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
      return { ok: false, json: async () => null };
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    expect(container.textContent).toContain('테스트 레시피');
  });
});

describe('WorkflowTemplateGallerySection — 제출 매핑(까디르 4606 P1)', () => {
  it('승인이 stage 밖인 읽기 전용 stage에 예전 바인딩이 남아 있어도 제출 payload에 그 stage는 0', async () => {
    const definition = {
      ...DEFINITION,
      payload_schema: { properties: { stage: { enum: ['brief', 'kickoff'] } } },
      stage_metadata: {
        brief: { role: 'PO', action: '브리프', approval: { surface: 'doc_approval' } },
        kickoff: { role: 'PO', action: '기획' },
      },
      role_actor_kinds: { PO: 'either' },
    };
    const capture = { body: null as unknown };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [definition] };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [{ id: 'agent-1', name: '디디군' }] }) };
      if (url.includes('/api/events/definitions/def-1/bindings')) {
        return { ok: true, json: async () => ({ bindings: { brief: 'agent-old', kickoff: 'agent-1' } }) };
      }
      if (url === '/api/events/definitions/def-1/apply') {
        capture.body = init?.body ? JSON.parse(init.body as string) : null;
        return { ok: true, json: async () => ({ ok: true, bindings_upserted: 1, warnings: [] }) };
      }
      throw new Error('unexpected fetch: ' + url);
    }));

    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    await act(async () => { tmplBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '재적용(덮어쓰기)');
    expect(applyBtn).not.toBeUndefined();
    await act(async () => { applyBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(capture.body).toEqual({ project_id: 'proj-1', role_mapping: { kickoff: 'agent-1' } });
  });
});

describe('WorkflowTemplateGallerySection — error.message 분기 (story #2501 계승)', () => {
  it('적용 실패 사유가 raw "적용하지 못했어요" 폴백 대신 실 서버 메시지로 뜬다(핵심 회귀가드)', async () => {
    stubFetch({
      apply: {
        ok: false,
        json: async () => ({
          data: null,
          error: { code: 'UNPROCESSABLE_ENTITY', message: 'agent(s) not found in this org: abc' },
          meta: null,
        }),
      },
    });

    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    await act(async () => { tmplBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '재적용(덮어쓰기)');
    expect(applyBtn).not.toBeUndefined();
    await act(async () => { applyBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(container.textContent).not.toContain('적용하지 못했어요');
    expect(container.textContent).toContain('agent(s) not found in this org: abc');
  });

  it('backend가 error.message를 안 주면(네트워크 계층 등) 안전 폴백 "적용하지 못했어요"로 간다(회귀 없음)', async () => {
    stubFetch({
      apply: { ok: false, json: async () => ({ data: null, error: {}, meta: null }) },
    });

    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    await act(async () => { tmplBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '재적용(덮어쓰기)');
    await act(async () => { applyBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(container.textContent).toContain('적용하지 못했어요');
  });
});

// story #3010(로드맵 P3, L1) — 선택 가능한 템플릿 카드는 인라인 카드라 --elev-card.
describe('WorkflowTemplateGallerySection — 로드맵 P3 L1(템플릿 카드 elevation 토큰)', () => {
  it('템플릿 카드가 hover:shadow-[var(--elev-card)]를 쓰고 hover:shadow-sm은 안 쓴다', async () => {
    stubFetch();
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    expect(tmplBtn).not.toBeUndefined();
    expect(tmplBtn?.className).toContain('hover:shadow-[var(--elev-card)]');
    expect(tmplBtn?.className).not.toMatch(/hover:shadow-sm(\s|$)/);
  });
});

// story #3293(축2-ⓒ) 신규 — PO 확定 A: overwrite 확認 다이얼로그 없이 기존 배정값 프리필.
describe('WorkflowTemplateGallerySection — 축2-ⓒ 프리필(PO 확定 A)', () => {
  it('기존 배정이 있으면 확認 다이얼로그 없이 드롭다운에 프리필된다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) {
        return { ok: true, json: async () => [{ ...DEFINITION, stage_metadata: { step_1: { role: 'Developer', action: 'do it' } } }] };
      }
      if (url.includes('/api/team-members')) {
        return { ok: true, json: async () => ({ data: [{ id: 'agent-1', name: '디디군', type: 'agent' }] }) };
      }
      if (url.includes('/api/events/definitions/def-1/bindings')) {
        return { ok: true, json: async () => ({ bindings: { step_1: 'agent-1' } }) };
      }
      throw new Error('unexpected fetch: ' + url);
    }));

    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    // "적용됨" 배지가 이미 떠 있어야 한다(bindings 비어있지 않음).
    expect(container.textContent).toContain('적용됨');

    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    await act(async () => { tmplBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    // 확認 다이얼로그 텍스트가 없어야 한다(PO 확定 A — 다이얼로그 자체를 없앰).
    expect(container.textContent).not.toContain('교체됩니다');
    // 대신 select가 기존 배정값으로 프리필돼 있어야 한다.
    const select = container.querySelector('select');
    expect(select?.value).toBe('agent-1');
    // 버튼 라벨도 "재적용" 문구로 이미 적용됨을 알린다.
    expect(container.textContent).toContain('재적용');
  });
});

// story #3994(«거짓 경고» 클래스, PO 확定) — 「시스템 발행」에 워크플로 역할을
// 매핑하는 것 자체가 의미 없다(연결 대상이 아닌 내부 멤버) — select에서 제외.
describe('WorkflowTemplateGallerySection — 시스템 발행 제외(story #3994)', () => {
  it('⭐team-members에 「시스템 발행」이 섞여 와도 역할매핑 select 옵션엔 안 뜬다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [DEFINITION] };
      if (url.includes('/api/team-members')) {
        return {
          ok: true,
          json: async () => ({
            data: [
              { id: 'sp1', name: '시스템 발행', type: 'agent', runtime_type: 'system-publisher' },
              { id: 'a1', name: '디디군', type: 'agent', runtime_type: 'claude-code' },
            ],
          }),
        };
      }
      if (url.includes('/api/events/definitions/def-1/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
      throw new Error('unexpected fetch: ' + url);
    }));

    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    await act(async () => { tmplBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const select = container.querySelector('select');
    const optionLabels = [...(select?.querySelectorAll('option') ?? [])].map((o) => o.textContent);
    expect(optionLabels).not.toContain('시스템 발행');
    expect(optionLabels).toContain('디디군');
  });
});

// story #3316 — apply 응답 warnings[]가 지금까지 이 갤러리에서 destructure조차 안 돼(응답 필드
// 자체가 빠짐) 조용히 버려지고 있었다(회귀 없음 확인 + 재발 방지 핀).
describe('WorkflowTemplateGallerySection — apply warnings[] 렌더(story #3316 회귀수정)', () => {
  it('apply 응답에 warnings가 있으면 화면에 그려진다', async () => {
    stubFetch({
      // story #3288 route.ts — /apply는 apiSuccess로 감싸지 않는 raw proxyToFastapi 그대로라
      // 응답 필드(ok/bindings_upserted/warnings)가 top-level에 온다(위 실패 케이스 fixture의
      // data:null은 죽은 키 — 컴포넌트가 안 읽음. 여기선 애초에 안 넣어 그 함정을 반복 안 함).
      apply: {
        ok: true,
        json: async () => ({ ok: true, bindings_upserted: 1, warnings: ['connector "slack" 미해소 — 수동 확인 필요'] }),
      },
    });

    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    await act(async () => { tmplBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '재적용(덮어쓰기)');
    await act(async () => { applyBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(container.textContent).toContain('connector "slack" 미해소 — 수동 확인 필요');
  });

  it('apply 응답에 warnings가 없으면(정상 케이스) 주의 블록 자체가 안 그려진다', async () => {
    stubFetch({
      apply: {
        ok: true,
        json: async () => ({ ok: true, bindings_upserted: 1, warnings: [] }),
      },
    });

    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    const tmplBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('테스트 레시피'));
    await act(async () => { tmplBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const applyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '재적용(덮어쓰기)');
    await act(async () => { applyBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(container.textContent).not.toContain('주의');
  });
});

// story #3521(유나 §22-2, PO 確定 2026-09-05) — defRes(주)는 #3519 당시에도 catch가
// 없었다(§16-7 주 계약대로 "던져도 된다"였지만, 받을 에러 상태 자체가 없어 finally만
// 있는 이 컴포넌트에선 그 throw가 조용히 unhandled rejection으로 새고 화면은 초기값
// (빈 배열)인 "항목 없음"과 똑같이 보였다). 이제 「불러오지 못했습니다」 얼굴로 갈린다.
describe('WorkflowTemplateGallerySection — 주 leg 실패/진짜 0건 세 얼굴(story #3521)', () => {
  it('defRes가 네트워크 reject하면(응답 없음) "못 불러옴" 얼굴+다시 시도가 뜨고 정의는 안 보인다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) throw new Error('network down');
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    expect(container.querySelector('[data-testid="workflow-gallery-load-error"]')).not.toBeNull();
    expect(container.textContent).not.toContain('테스트 레시피');
    expect(container.querySelector('[data-testid="workflow-gallery-empty"]')).toBeNull();
  });

  it('defRes가 500이면(응답은 왔지만 실패) 위와 동형으로 "못 불러옴" 얼굴이 뜬다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: false, status: 500, json: async () => ({}) };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    expect(container.querySelector('[data-testid="workflow-gallery-load-error"]')).not.toBeNull();
  });

  it('defRes가 200+빈 배열이면(진짜 0건) "적용 가능한 워크플로우 템플릿이 없습니다"만 뜨고 실패 얼굴은 안 뜬다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [] };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    expect(container.querySelector('[data-testid="workflow-gallery-empty"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="workflow-gallery-load-error"]')).toBeNull();
  });

  it('「다시 시도」 클릭 — 재조회 성공 시 정상 목록으로 복구된다', async () => {
    let shouldFail = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) {
        if (shouldFail) throw new Error('network down');
        return { ok: true, json: async () => [DEFINITION] };
      }
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      if (url.includes('/api/events/definitions/def-1/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    expect(container.querySelector('[data-testid="workflow-gallery-load-error"]')).not.toBeNull();

    shouldFail = false;
    const retryBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '다시 시도') as HTMLButtonElement;
    await act(async () => { retryBtn.click(); });
    await flush();

    expect(container.querySelector('[data-testid="workflow-gallery-load-error"]')).toBeNull();
    expect(container.textContent).toContain('테스트 레시피');
  });

  // memberRes(부수)는 #3519 그대로 격리 유지 — 3521이 defRes(주) 취급을 바꿔도 이 회귀는
  // 깨지면 안 된다(위 첫 describe 블록과 같은 계약, 다른 앵글로 재확인).
  it('memberRes가 실패해도(부수) defRes(주)가 성공이면 loadError는 안 뜨고 정의가 보인다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [DEFINITION] };
      if (url.includes('/api/team-members')) throw new Error('network down');
      if (url.includes('/api/events/definitions/def-1/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    expect(container.querySelector('[data-testid="workflow-gallery-load-error"]')).toBeNull();
    expect(container.textContent).toContain('테스트 레시피');
  });

  // story #3521 REQUIRED 1(유나 Design 변경요청·PO 確定 2026-09-06, 카디르 QA #3873
  // 관찰 계기) — cyclic.map(...)이 만드는 N개짜리 "적용됨" 배지 조회는 부수(항목 하나
  // 없어도 목록 자체는 온전)인데, 격리 없이 바깥 try/catch에만 기대면 항목 하나의
  // 실패가 이미 성공한 definitions 전체를 "못 불러옴"으로 뒤덮인다(부수가 주를
  // 삼키는 3519 클래스가 새 그릇으로 돌아온 자리).
  it('cyclic 배지 조회 하나가 network reject해도 목록은 그대로 뜨고 loadError는 안 뜬다(항목별 격리)', async () => {
    const DEF_2 = { ...DEFINITION, id: 'def-2', key: 'preset.test.recipe2', name: '두 번째 레시피' };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [DEFINITION, DEF_2] };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      if (url.includes('/api/events/definitions/def-1/bindings')) throw new Error('network down');
      if (url.includes('/api/events/definitions/def-2/bindings')) return { ok: true, json: async () => ({ bindings: { step_1: 'agent-1' } }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();

    expect(container.querySelector('[data-testid="workflow-gallery-load-error"]')).toBeNull();
    expect(container.textContent).toContain('테스트 레시피');
    expect(container.textContent).toContain('두 번째 레시피');
    // def-2(성공한 leg)는 배지가 붙고, def-1(실패한 leg)은 배지 없이(정직한 폴백) 목록엔 여전히 뜬다.
    expect(container.textContent).toContain('적용됨');
  });
});

// story #4202(까디르 QA) — 자리별 회귀 핀: 설정 템플릿 갤러리 카드 이름(숨은 탭이지만 같은 헬퍼).
describe('WorkflowTemplateGallerySection — 프리셋 이름 로케일(story #4202)', () => {
  it('en — 플랫폼 마케팅 프리셋 카드 이름·설명이 영어', async () => {
    const def = { ...DEFINITION, key: 'preset.marketing.video_production', name: '영상 제작(릴스·쇼츠)', description: '원문 설명' };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [def] };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
    LOCALE = 'en';
    try {
      await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
      await flush();
      expect(container.textContent).toContain(enMessages.recipePreset.videoProductionName);
      expect(container.textContent).toContain(enMessages.recipePreset.videoProductionDescription);
      expect(container.textContent).not.toContain('영상 제작(릴스·쇼츠)');
    } finally {
      LOCALE = 'ko';
    }
  });
});

// story #4359(PO 23:36Z · 유나) — 단계 수 배지가 영어 고정(«1-step» · `${n}-step`)이었다. 조직 레시피 갤러리와 같은 키(ko «단계 {count}» ·
// en 복수형)로. 한 단계 · 세 단계 둘 다 — ko/en 로케일에서.
describe('WorkflowTemplateGallerySection — 단계 수 배지(story #4359)', () => {
  const THREE = { ...DEFINITION, id: 'def-3', key: 'preset.test.three', name: '세 단계', payload_schema: { properties: { stage: { enum: ['a', 'b', 'c'] } } } };
  async function renderWith(locale: 'ko' | 'en') {
    LOCALE = locale;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events/definitions' && !init?.method) return { ok: true, json: async () => [DEFINITION, THREE] };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: true, json: async () => ({ bindings: {} }) };
    }));
    await act(async () => { root.render(wrap(<WorkflowTemplateGallerySection projectId="proj-1" />)); });
    await flush();
    LOCALE = 'ko';
  }

  it('⭐ko — «단계 1» · «단계 3» · 영어 «-step» 0', async () => {
    await renderWith('ko');
    const text = container.textContent ?? '';
    expect(text).toContain('단계 1');
    expect(text).toContain('단계 3');
    expect(text).not.toMatch(/step|Kanban/);
  });

  it('⭐en — 복수형(«1 stage» · «3 stages»)', async () => {
    await renderWith('en');
    const text = container.textContent ?? '';
    expect(text).toContain('1 stage');
    expect(text).toContain('3 stages');
    expect(text).not.toMatch(/-step/);
  });
});
