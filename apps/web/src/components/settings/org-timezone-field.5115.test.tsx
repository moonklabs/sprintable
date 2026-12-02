// @vitest-environment jsdom
//
// story 5115 — the organization's time zone on the settings › organization card: an owner / admin picks it (this browser's zone is OFFERED, never filled in),
// the save sends `{ timezone }` (null = not set), a plain member only reads it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

const { fetchSpy, toastSpy, viewer } = vi.hoisted(() => ({ fetchSpy: vi.fn(), toastSpy: vi.fn(), viewer: { zone: 'Asia/Seoul' as string | null } }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: fetchSpy }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ addToast: toastSpy }) }));
vi.mock('@/components/viewer-time-zone', () => ({ useViewerTimeZone: () => viewer.zone }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onSaved = vi.fn();

beforeEach(() => {
  fetchSpy.mockReset(); toastSpy.mockReset(); onSaved.mockReset(); viewer.zone = 'Asia/Seoul';
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

async function mount(props: { timezone: string | null; canEdit: boolean }) {
  const { OrgTimezoneField } = await import('./org-timezone-field');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <OrgTimezoneField orgId="org-1" timezone={props.timezone} canEdit={props.canEdit} onSaved={onSaved} />
      </NextIntlClientProvider>,
    );
  });
}
const select = () => container.querySelector('select') as HTMLSelectElement;
const buttons = () => Array.from(container.querySelectorAll('button'));
const saveButton = () => buttons().find((b) => b.textContent === '저장') as HTMLButtonElement;
const useBrowser = () => container.querySelector('[data-testid="org-timezone-use-browser"]') as HTMLButtonElement | null;
async function choose(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    setter.call(select(), value);
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('OrgTimezoneField', () => {
  it('an owner sees «not set» first, then the zones; nothing is filled in and Save waits for a change', async () => {
    await mount({ timezone: null, canEdit: true });
    expect(select().value).toBe('');
    expect(select().options[0]!.textContent).toContain('정하지 않음');
    expect(Array.from(select().options).some((o) => o.value === 'Asia/Seoul')).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(container.textContent).toContain('세계 표준시 날짜로 세어져'); // the not-set hint says what it costs
  });

  it('this browser\'s zone is OFFERED as one press — a press picks it into the select, it does not save', async () => {
    await mount({ timezone: null, canEdit: true });
    expect(useBrowser()!.textContent).toContain('Asia/Seoul');
    await act(async () => { useBrowser()!.click(); });
    expect(select().value).toBe('Asia/Seoul');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(false);
    expect(useBrowser()).toBeNull(); // already the chosen one: nothing left to offer
  });

  it('a browser that will not say its zone offers nothing', async () => {
    viewer.zone = null;
    await mount({ timezone: null, canEdit: true });
    expect(useBrowser()).toBeNull();
  });

  it('Save sends the chosen zone with PATCH to the organization, tells the page, and toasts', async () => {
    fetchSpy.mockResolvedValue({ ok: true });
    await mount({ timezone: null, canEdit: true });
    await choose('Asia/Tokyo');
    await act(async () => { saveButton().click(); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('/api/organizations/org-1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ timezone: 'Asia/Tokyo' });
    expect(onSaved).toHaveBeenCalledWith('Asia/Tokyo');
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', title: '시간대를 저장했어요' }));
  });

  it('choosing «not set» on a set organization saves null (the server reads that as «clear it»)', async () => {
    fetchSpy.mockResolvedValue({ ok: true });
    await mount({ timezone: 'Asia/Seoul', canEdit: true });
    expect(select().value).toBe('Asia/Seoul');
    await choose('');
    await act(async () => { saveButton().click(); });
    expect(JSON.parse(fetchSpy.mock.calls[0]![1].body)).toEqual({ timezone: null });
    expect(onSaved).toHaveBeenCalledWith(null);
  });

  it('a failed save says so under the field, tells nobody it saved, and keeps the choice', async () => {
    fetchSpy.mockResolvedValue({ ok: false });
    await mount({ timezone: null, canEdit: true });
    await choose('Asia/Tokyo');
    await act(async () => { saveButton().click(); });
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('시간대를 저장하지 못했어요');
    expect(onSaved).not.toHaveBeenCalled();
    expect(toastSpy).not.toHaveBeenCalled();
    expect(select().value).toBe('Asia/Tokyo');
  });

  it('a stored zone this browser does not list is still shown and selectable', async () => {
    await mount({ timezone: 'Etc/GMT+14', canEdit: true });
    expect(select().value).toBe('Etc/GMT+14');
  });

  it('a plain member only reads the zone (or «not set») — no select, no save, no offer', async () => {
    await mount({ timezone: 'Asia/Seoul', canEdit: false });
    expect(container.querySelector('select')).toBeNull();
    expect(container.textContent).toContain('Asia/Seoul');
    expect(buttons()).toHaveLength(0);
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await mount({ timezone: null, canEdit: false });
    expect(container.textContent).toContain('정하지 않음');
  });
});
