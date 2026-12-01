// @vitest-environment jsdom
//
// story 5083 — «프로젝트에 적용» window: the admin can take an application back. The window marks the projects the event is already applied to («적용됨» — the delete refusal says only «N places»),
// offers «이 프로젝트의 적용 풀기» for the chosen project (and one for the organisation as a whole when it is applied there), asks ONCE inside the window, and calls DELETE with the SCOPE always named
// (`?project_id=<id>` or `?scope=org` — never a bare DELETE: the server would refuse it, and nothing here may ever ask it). The server's refusal sentence is shown as it is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import { ApplyRecipeDialog } from './apply-recipe-dialog';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';

type LooseTranslator = (key: string, vars?: Record<string, unknown>) => string;
const makeT = (locale: 'ko' | 'en') => createTranslator({ locale, messages: locale === 'ko' ? koMessages : enMessages, namespace: 'organization' } as Parameters<typeof createTranslator>[0]) as unknown as LooseTranslator;
const O = koMessages.organization;

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let LOCALE: 'ko' | 'en' = 'ko';
const wrap = (node: React.ReactNode) => (
  <NextIntlClientProvider locale={LOCALE} messages={LOCALE === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>
);
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };

const TARGET = {
  id: 'def-1', key: 'org.acme.recipe', org_id: 'o1', name: '레시피', description: null,
  payload_schema: { properties: { stage: { enum: ['step_1'] } } }, stage_metadata: { step_1: { role: 'Developer', action: 'do it' } }, enabled: true,
};

type Server = { applied: { org_wide: boolean; project_ids: string[] }; deleteAnswer: () => unknown; calls: { url: string; method?: string }[]; appliedFails?: boolean };
function serve(server: Server) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    server.calls.push({ url, method: init?.method });
    if (url === '/api/projects') return { ok: true, json: async () => ({ data: [{ id: 'proj-1', name: 'Proj One' }, { id: 'proj-2', name: 'Proj Two' }] }) };
    if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [{ id: 'agent-1', name: '디디군' }] }) };
    if (url.endsWith('/applied-scopes')) { if (server.appliedFails) throw new Error('down'); return { ok: true, json: async () => server.applied }; }
    if (url.includes('/bindings') && init?.method === 'DELETE') return server.deleteAnswer();
    if (url.includes('/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
    throw new Error('unexpected fetch: ' + url);
  }));
}
const noContent = () => ({ ok: true, status: 204, json: async () => { throw new SyntaxError('no body'); } });
const refusal = (status: number, error: Record<string, unknown>) => () => ({ ok: false, status, json: async () => ({ data: null, error }) });

const toasts: { type: string; title: string }[] = [];
async function open(server: Server, locale: 'ko' | 'en' = 'ko') {
  LOCALE = locale; toasts.length = 0;
  serve(server);
  await act(async () => {
    root.render(wrap(
      <ApplyRecipeDialog target={TARGET} open onOpenChange={() => {}} t={makeT(locale) as never} tc={((k: string) => k) as never} addToast={((x: { type: string; title: string }) => { toasts.push(x); }) as never} />,
    ));
  });
  await flush();
}
const pick = async (id: string) => {
  const sel = document.body.querySelector('#apply-recipe-project') as HTMLSelectElement;
  await act(async () => { sel.value = id; sel.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
};
const button = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
const click = async (el: HTMLElement) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); await flush(); };
const deletes = (s: Server) => s.calls.filter((c) => c.method === 'DELETE').map((c) => c.url);

beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  useDashboardContextMock.mockReturnValue({ orgId: undefined });
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

describe('[SID:5083] the apply window — taking an application back', () => {
  it('⭐the projects the event is applied to are marked «적용됨» in the picker (the others are not) — so the admin can find WHICH project to unapply', async () => {
    await open({ applied: { org_wide: false, project_ids: ['proj-1'] }, deleteAnswer: noContent, calls: [] });
    const labels = [...document.body.querySelectorAll('#apply-recipe-project option')].map((o) => o.textContent);
    expect(labels).toEqual([O.eventApplyProjectPlaceholder, 'Proj One · 적용됨', 'Proj Two']);
  });

  it('⭐«이 프로젝트의 적용 풀기» shows only when the CHOSEN project is applied — not for a project that is not, not before one is chosen', async () => {
    await open({ applied: { org_wide: false, project_ids: ['proj-1'] }, deleteAnswer: noContent, calls: [] });
    expect(button(O.eventUnapplyCta)).toBeUndefined();
    await pick('proj-2');
    expect(button(O.eventUnapplyCta)).toBeUndefined();
    await pick('proj-1');
    expect(button(O.eventUnapplyCta)).not.toBeUndefined();
  });

  it('⭐one confirm inside the window says what happens (nobody is told about the next stage · cards already sent stay) — «cancel» calls nothing — the confirm calls DELETE with the project NAMED, then the window reads the marks again', async () => {
    const server: Server = { applied: { org_wide: false, project_ids: ['proj-1'] }, deleteAnswer: noContent, calls: [] };
    await open(server);
    await pick('proj-1');
    await click(button(O.eventUnapplyCta)!);
    const text = document.body.textContent ?? '';
    expect(text).toContain('이 프로젝트에서 이 이벤트의 다음 단계를 받을 사람이 없어져요');
    expect(text).toContain('이미 나간 카드는 그대로예요');
    expect(deletes(server)).toEqual([]); // (asking is not doing)
    await click(button('cancel')!);
    expect(deletes(server)).toEqual([]);
    expect(button(O.eventUnapplyCta)).not.toBeUndefined();
    await click(button(O.eventUnapplyCta)!);
    server.applied = { org_wide: false, project_ids: [] }; // (what the server will say after the delete)
    await click(button(O.eventUnapplyConfirmCta)!);
    expect(deletes(server)).toEqual(['/api/events/definitions/def-1/bindings?project_id=proj-1']);
    expect(toasts).toEqual([{ type: 'success', title: O.eventUnapplySuccessToast }]);
    expect([...document.body.querySelectorAll('#apply-recipe-project option')].map((o) => o.textContent)).toEqual([O.eventApplyProjectPlaceholder, 'Proj One', 'Proj Two']); // the mark is gone
    expect(button(O.eventUnapplyCta)).toBeUndefined();
  });

  it('⭐an application of the whole organisation has its own line and button (it is not a project of the picker) — and its call names `scope=org`', async () => {
    const server: Server = { applied: { org_wide: true, project_ids: [] }, deleteAnswer: noContent, calls: [] };
    await open(server);
    expect(document.body.textContent).toContain(O.eventUnapplyOrgNote);
    await click(button(O.eventUnapplyOrgCta)!);
    expect(document.body.textContent).toContain('따로 정해 둔 프로젝트를 뺀 모든 프로젝트');
    await click(button(O.eventUnapplyConfirmCta)!);
    expect(deletes(server)).toEqual(['/api/events/definitions/def-1/bindings?scope=org']);
  });

  it('⭐a call is NEVER bare: every DELETE of this window names `project_id=` or `scope=org`', async () => {
    const server: Server = { applied: { org_wide: true, project_ids: ['proj-1'] }, deleteAnswer: noContent, calls: [] };
    await open(server);
    await click(button(O.eventUnapplyOrgCta)!); await click(button(O.eventUnapplyConfirmCta)!);
    await pick('proj-1'); await click(button(O.eventUnapplyCta)!); await click(button(O.eventUnapplyConfirmCta)!);
    const urls = deletes(server);
    expect(urls.length).toBe(2);
    for (const u of urls) expect(/[?&](project_id=[^&]+|scope=org)$/.test(u), u).toBe(true);
  });

  it('⭐the server\'s refusal sentence is shown as it is (a repeat is still running) — in an alert · nothing is toasted · the question stays open so it can be asked again after the repeat is paused', async () => {
    const sentence = '반복 1개가 돌고 있어요 — 먼저 멈춰 주세요';
    const server: Server = { applied: { org_wide: false, project_ids: ['proj-1'] }, deleteAnswer: refusal(409, { code: 'event_definition_unapply_repeating', message: sentence, user_message: sentence, repeats: 1 }), calls: [] };
    await open(server);
    await pick('proj-1'); await click(button(O.eventUnapplyCta)!); await click(button(O.eventUnapplyConfirmCta)!);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(sentence);
    expect(toasts).toEqual([]);
    expect(document.body.querySelector('#apply-recipe-project option[value="proj-1"]')?.textContent).toBe('Proj One · 적용됨'); // (still applied)
    expect(button(O.eventUnapplyConfirmCta)).not.toBeUndefined();
  });

  it('⭐a refusal WITHOUT a sentence for a person (the network · an error the server has not put in words) is the plain generic line — never the diagnostic', async () => {
    const server: Server = { applied: { org_wide: false, project_ids: ['proj-1'] }, deleteAnswer: refusal(500, { code: 'INTERNAL_ERROR', message: 'Internal server error: relation "x" does not exist' }), calls: [] };
    await open(server);
    await pick('proj-1'); await click(button(O.eventUnapplyCta)!); await click(button(O.eventUnapplyConfirmCta)!);
    const line = document.body.querySelector('[role="alert"]')?.textContent ?? '';
    expect(line).toBe(O.eventApplyErrorGeneric);
    expect(line).not.toContain('relation');
  });

  it('⭐when the window cannot learn where the event is applied (the read fails) it works as it did: no marks, no unapply button — apply is untouched', async () => {
    await open({ applied: { org_wide: true, project_ids: ['proj-1'] }, deleteAnswer: noContent, calls: [], appliedFails: true });
    expect([...document.body.querySelectorAll('#apply-recipe-project option')].map((o) => o.textContent)).toEqual([O.eventApplyProjectPlaceholder, 'Proj One', 'Proj Two']);
    await pick('proj-1');
    expect(button(O.eventUnapplyCta)).toBeUndefined();
    expect(document.body.textContent).not.toContain(O.eventUnapplyOrgNote);
    expect(document.body.querySelectorAll('select').length).toBeGreaterThan(0);
  });

  it('⭐after an organisation-wide unapply the chosen project\'s role mapping is read again too (it may have come from the organisation-wide rows)', async () => {
    const server: Server = { applied: { org_wide: true, project_ids: [] }, deleteAnswer: noContent, calls: [] };
    await open(server);
    await pick('proj-1');
    const bindingReads = () => server.calls.filter((c) => c.url.includes('/bindings?project_id=') && !c.method).length;
    const before = bindingReads();
    expect(before).toBeGreaterThan(0);
    await click(button(O.eventUnapplyOrgCta)!); await click(button(O.eventUnapplyConfirmCta)!);
    expect(deletes(server)).toEqual(['/api/events/definitions/def-1/bindings?scope=org']);
    expect(bindingReads()).toBeGreaterThan(before);
  });

  it('⭐a late answer about the PREVIOUS event cannot paint its marks on the new one (the newest read wins)', async () => {
    let releaseFirst: (v: unknown) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [{ id: 'proj-1', name: 'Proj One' }, { id: 'proj-2', name: 'Proj Two' }] }) };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/events/definitions/def-A/applied-scopes') return new Promise((resolve) => { releaseFirst = resolve; }); // (the first event's answer is slow)
      if (url === '/api/events/definitions/def-B/applied-scopes') return { ok: true, json: async () => ({ org_wide: false, project_ids: ['proj-2'] }) };
      if (url.includes('/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    const render = (id: string) => act(async () => {
      root.render(wrap(<ApplyRecipeDialog target={{ ...TARGET, id }} open onOpenChange={() => {}} t={makeT('ko') as never} tc={((k: string) => k) as never} addToast={(() => {}) as never} />));
    });
    await render('def-A'); await flush();
    await render('def-B'); await flush();
    await act(async () => { releaseFirst({ ok: true, json: async () => ({ org_wide: true, project_ids: ['proj-1'] }) }); await Promise.resolve(); await Promise.resolve(); });
    await flush();
    expect([...document.body.querySelectorAll('#apply-recipe-project option')].map((o) => o.textContent)).toEqual([O.eventApplyProjectPlaceholder, 'Proj One', 'Proj Two · 적용됨']); // def-B's marks, not def-A's
    expect(document.body.textContent).not.toContain(O.eventUnapplyOrgNote);
  });

  it('⭐while an unapply is being waited for the project picker is shut (the answer would come back to a different project)', async () => {
    let release: (v: unknown) => void = () => {};
    const server: Server = { applied: { org_wide: false, project_ids: ['proj-1'] }, deleteAnswer: () => new Promise((resolve) => { release = resolve; }), calls: [] };
    await open(server);
    await pick('proj-1'); await click(button(O.eventUnapplyCta)!);
    await act(async () => { button(O.eventUnapplyConfirmCta)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); });
    const sel = document.body.querySelector('#apply-recipe-project') as HTMLSelectElement;
    expect(sel.disabled).toBe(true);
    await act(async () => { release(noContent()); await Promise.resolve(); await Promise.resolve(); });
    await flush();
    expect((document.body.querySelector('#apply-recipe-project') as HTMLSelectElement).disabled).toBe(false);
  });

  it('⭐when the window is pointed at ANOTHER event while an unapply is waited for, its end reads nothing for the old event (no stale marks · no stale mapping)', async () => {
    let release: (v: unknown) => void = () => {};
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [{ id: 'proj-1', name: 'Proj One' }, { id: 'proj-2', name: 'Proj Two' }] }) };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/events/definitions/def-A/applied-scopes') return { ok: true, json: async () => ({ org_wide: true, project_ids: [] }) };
      if (url === '/api/events/definitions/def-B/applied-scopes') return { ok: true, json: async () => ({ org_wide: false, project_ids: ['proj-2'] }) };
      if (url.includes('/def-A/bindings') && init?.method === 'DELETE') return new Promise((resolve) => { release = resolve; });
      if (url.includes('/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    const render = (id: string) => act(async () => {
      root.render(wrap(<ApplyRecipeDialog target={{ ...TARGET, id }} open onOpenChange={() => {}} t={makeT('ko') as never} tc={((k: string) => k) as never} addToast={(() => {}) as never} />));
    });
    await render('def-A'); await flush();
    await click(button(O.eventUnapplyOrgCta)!);
    await act(async () => { button(O.eventUnapplyConfirmCta)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); });
    await render('def-B'); await flush();
    const readsOfA = () => calls.filter((c) => c.includes('def-A/applied-scopes')).length;
    const before = readsOfA();
    await act(async () => { release(noContent()); await Promise.resolve(); await Promise.resolve(); });
    await flush();
    expect(readsOfA()).toBe(before); // (nothing is read again for the old event)
    expect([...document.body.querySelectorAll('#apply-recipe-project option')].map((o) => o.textContent)).toEqual([O.eventApplyProjectPlaceholder, 'Proj One', 'Proj Two · 적용됨']); // the new event's marks
  });

  it('⭐when the window is CLOSED and OPENED AGAIN (the same event) while an unapply is waited for, its end reads nothing (not the old project)', async () => {
    let release: (v: unknown) => void = () => {};
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [{ id: 'proj-1', name: 'Proj One' }, { id: 'proj-2', name: 'Proj Two' }] }) };
      if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
      if (url.endsWith('/applied-scopes')) return { ok: true, json: async () => ({ org_wide: false, project_ids: ['proj-1'] }) };
      if (url.includes('/bindings') && init?.method === 'DELETE') return new Promise((resolve) => { release = resolve; });
      if (url.includes('/bindings')) return { ok: true, json: async () => ({ bindings: {} }) };
      throw new Error('unexpected fetch: ' + url);
    }));
    const render = (isOpen: boolean) => act(async () => {
      root.render(wrap(<ApplyRecipeDialog target={TARGET} open={isOpen} onOpenChange={() => {}} t={makeT('ko') as never} tc={((k: string) => k) as never} addToast={(() => {}) as never} />));
    });
    await render(true); await flush();
    await pick('proj-1'); await click(button(O.eventUnapplyCta)!);
    await act(async () => { button(O.eventUnapplyConfirmCta)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); });
    await render(false); await flush();
    await render(true); await flush(); // (opened again: a fresh set of reads)
    const before = calls.length;
    await act(async () => { release(noContent()); await Promise.resolve(); await Promise.resolve(); });
    await flush();
    expect(calls.slice(before)).toEqual([]); // the end of the OLD unapply asked for nothing
  });

  it('in English the marks and buttons read in English', async () => {
    await open({ applied: { org_wide: false, project_ids: ['proj-1'] }, deleteAnswer: noContent, calls: [] }, 'en');
    expect([...document.body.querySelectorAll('#apply-recipe-project option')].map((o) => o.textContent)[1]).toBe('Proj One · applied');
    await pick('proj-1');
    expect(button(enMessages.organization.eventUnapplyCta)).not.toBeUndefined();
  });
});
