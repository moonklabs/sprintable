// @vitest-environment jsdom
//
// story 5064 (K4 · W1) — 조직 설정 › 카드 템플릿(목록): the organisation's own templates as rows — in use / needs fixing · open (what it is for · its variables · what an agent sends) · copy · delete.
// The writes are an organisation admin's only (a member only reads); the BFF answers `{ data: [...] }` with the product's templates first (`source: builtin`) and the organisation's own after (`source: org`).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../../../messages/ko.json';
import { TopBarProvider, useTopBar } from '@/components/nav/top-bar-context';

const { useDashboardContextMock, fetchMock, pushMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn(), fetchMock: vi.fn(), pushMock: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushMock }) }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (...args: unknown[]) => fetchMock(...args) }));

import OrganizationCardTemplatesPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORG_ID = 'org-1';
const T = koMessages.cardTemplates;
let container: HTMLDivElement; let root: Root;

const SLOTS = [
  { name: 'title', kind: 'text', required: true, hint: '릴리스 이름 한 줄' },
  { name: 'state', kind: 'enum', required: false, options: ['working', 'done'] },
  { name: 'items', kind: 'list', required: false, item: [{ name: 'label', kind: 'text', required: true }, { name: 'status', kind: 'enum', required: true, options: ['done', 'active'] }] },
];
const BLOCKS = [{ type: 'header', text: '{{title}}' }, { type: 'status', state: '{{state}}' }, { type: 'progress', items: '{{items}}' }];
const LIST = [
  { source: 'builtin', name: 'progress_report', title: { ko: '진행 보고', en: 'Progress' }, about: '', slots: [] },
  { source: 'builtin', name: 'pull_request', title: { ko: 'PR', en: 'PR' }, about: '', slots: [] },
  { source: 'org', name: 'org.release_note', title: { ko: '릴리스 노트', en: '릴리스 노트' }, about: '릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지', slots: SLOTS, blocks: BLOCKS, broken: false, version: 2, updated_at: '2026-11-30T07:20:00+00:00' },
  { source: 'org', name: 'org.incident_note', title: { ko: '장애 보고', en: '장애 보고' }, about: '장애가 났을 때', slots: SLOTS, blocks: BLOCKS, broken: true, broken_reason: 'blocks[2].type \'map\' is not in the vocabulary', version: 1 },
];

function json(status: number, body: unknown) { return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); }
function asRole(role: 'admin' | 'owner' | 'member') {
  useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [{ orgId: ORG_ID, orgName: '뭉클랩', orgSlug: 'moonklabs', role }], projectMemberships: [] });
}
// the screen's title goes to the bar above the app frame (TopBarSlot): this probe draws that place so the test can see the one h1
function TopBarTitleProbe() { const { title } = useTopBar(); return <div data-testid="topbar-probe">{title}</div>; }
async function drawPage() {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><TopBarProvider><TopBarTitleProbe /><OrganizationCardTemplatesPage /></TopBarProvider></NextIntlClientProvider>); });
  await act(async () => { await Promise.resolve(); });
}
const rowOf = (short: string) => container.querySelector(`[data-testid="card-template-row-${short}"]`) as HTMLElement | null;
async function openRowMenu(short: string) {
  const trigger = rowOf(short)!.querySelector('[data-slot="ds-row-actions-trigger"]') as HTMLElement;
  await act(async () => { trigger.click(); });
  return [...document.body.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
}
async function menuAction(short: string, label: string) {
  const item = (await openRowMenu(short)).find((i) => i.textContent === label)!;
  await act(async () => { item.click(); });
}

beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  fetchMock.mockReset();
  pushMock.mockReset();
  fetchMock.mockImplementation(async () => json(200, { data: LIST }));
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; });

describe('카드 템플릿 목록', () => {
  it('⭐우리 조직 템플릿만 줄로 · 기본 템플릿은 개수로만 · 사용 중 / 수정 필요 칩', async () => {
    asRole('admin');
    await drawPage();
    expect(fetchMock).toHaveBeenCalledWith('/api/chat-presets');
    expect(container.querySelector('[data-testid="topbar-probe"] h1')!.textContent).toBe(T.title); // (the title is the sidebar's own word)
    expect(rowOf('release_note')!.textContent).toContain('릴리스 노트');
    expect(rowOf('release_note')!.textContent).toContain('org.release_note');
    expect(rowOf('release_note')!.textContent).toContain(T.inUse);
    expect(rowOf('incident_note')!.textContent).toContain(T.needsFix);
    expect(container.querySelector('[data-testid="card-template-row-progress_report"]')).toBeNull(); // (the product's own are not rows here)
    expect(container.textContent).toContain('기본 템플릿 2개는 항상 쓸 수 있어요');
    expect(rowOf('release_note')!.textContent).toContain('변수 3 · 블록 3');
  });

  it('⭐관리자의 행 메뉴 = 열기 · 복제 · 삭제 / 일반 멤버 = 열기만 + 안내 띠', async () => {
    asRole('admin');
    await drawPage();
    expect((await openRowMenu('release_note')).map((i) => i.textContent)).toEqual([T.open, T.copy, T.delete]);
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await act(async () => { root.unmount(); }); root = createRoot(container);
    asRole('member');
    await drawPage();
    expect(container.textContent).toContain(T.notAdmin);
    expect((await openRowMenu('release_note')).map((i) => i.textContent)).toEqual([T.open]);
  });

  it('열기 = 용도 · 변수(종류 · 필수) · 에이전트가 보내는 형식 / 깨진 템플릿은 까닭과 함께', async () => {
    asRole('admin');
    await drawPage();
    await act(async () => { (rowOf('release_note')!.querySelector('[aria-expanded]') as HTMLElement).click(); });
    const detail = container.querySelector('[data-testid="card-template-detail-release_note"]')!;
    expect(detail.textContent).toContain('릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지');
    expect(detail.textContent).toContain('title');
    expect(detail.textContent).toContain(T.required);
    expect(detail.textContent).toContain(T.kindList);
    const call = detail.querySelector('pre')!.textContent!;
    expect(call).toContain('preset: "org.release_note"');
    expect(call).toContain('"title": "릴리스 이름 한 줄"');
    expect(call).toContain('"state": "working"');
    expect(call).toContain('"label"');
    expect(detail.textContent).not.toContain(T.brokenBody);
    await act(async () => { (rowOf('incident_note')!.querySelector('[aria-expanded]') as HTMLElement).click(); });
    const broken = container.querySelector('[data-testid="card-template-detail-incident_note"]')!;
    expect(broken.textContent).toContain(T.brokenBody);
    expect(broken.textContent).toContain("blocks[2].type 'map' is not in the vocabulary");
  });

  it('⭐삭제 = 확인 한 번 뒤 DELETE(짧은 이름) → 목록 다시 읽음', async () => {
    asRole('admin');
    await drawPage();
    await menuAction('release_note', T.delete);
    expect(document.body.textContent).toContain('삭제할 템플릿: org.release_note');
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === 'DELETE' ? json(200, { data: { name: 'org.release_note', deleted: true } }) : json(200, { data: LIST.filter((x) => x.name !== 'org.release_note') })));
    const confirm = [...document.body.querySelectorAll('button')].find((b) => b.textContent === T.deleteConfirm)!;
    await act(async () => { confirm.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledWith('/api/chat-presets/release_note', { method: 'DELETE' });
    expect(fetchMock).toHaveBeenCalledWith('/api/chat-presets');
    expect(rowOf('release_note')).toBeNull();
  });

  it('⭐복제 = 새 이름(기본 <이름>_copy)으로 같은 변수 · 블록을 POST / 이미 있으면 칸 아래에 알림 · 이름 규칙에 안 맞으면 막음', async () => {
    asRole('admin');
    await drawPage();
    await menuAction('release_note', T.copy);
    const input = document.body.querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('release_note_copy');
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => json(409, { detail: "the form 'org.release_note_copy' already exists" }));
    const copyBtn = () => [...document.body.querySelectorAll('button')].find((b) => b.textContent === T.copyConfirm) as HTMLButtonElement;
    await act(async () => { copyBtn().click(); });
    await act(async () => { await Promise.resolve(); });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/chat-presets');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ name: 'release_note_copy', title: '릴리스 노트', about: '릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지', slots: SLOTS, blocks: BLOCKS });
    expect(document.body.textContent).toContain(T.copyExists);
    // a name the server's rule would refuse is stopped here
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setValue.call(input, 'Bad Name'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(copyBtn().disabled).toBe(true);
    expect(document.body.textContent).toContain(T.nameInvalid);
  });

  it('⭐복제가 되면 창이 닫히고 목록을 다시 읽음', async () => {
    asRole('admin');
    await drawPage();
    await menuAction('release_note', T.copy);
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? json(201, { data: { name: 'org.release_note_copy' } }) : json(200, { data: LIST })));
    const copyBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === T.copyConfirm) as HTMLButtonElement;
    await act(async () => { copyBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledWith('/api/chat-presets');
    expect(document.body.textContent).not.toContain(T.copyTitle);
  });

  it('템플릿이 하나도 없으면 빈 줄 안내', async () => {
    asRole('admin');
    fetchMock.mockImplementation(async () => json(200, { data: [LIST[0]] }));
    await drawPage();
    expect(container.textContent).toContain(T.emptyTitle);
  });

  it('⭐관리자의 «열기»(메뉴 · 더블클릭) = 만들기 화면으로 · «새 템플릿» = 이름 없이 · 멤버는 «열기» = 펼침 · «새 템플릿» 없음', async () => {
    asRole('admin');
    await drawPage();
    await menuAction('release_note', T.open);
    expect(pushMock).toHaveBeenCalledWith('/organization/card-templates/builder?name=release_note');
    const add = [...container.querySelectorAll('button')].find((b) => b.textContent === T.newTemplate) as HTMLButtonElement;
    await act(async () => { add.click(); });
    expect(pushMock).toHaveBeenLastCalledWith('/organization/card-templates/builder');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    pushMock.mockReset();
    asRole('member');
    await drawPage();
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === T.newTemplate)).toBe(false);
    await menuAction('release_note', T.open);
    expect(pushMock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="card-template-detail-release_note"]')).not.toBeNull();
  });
});
