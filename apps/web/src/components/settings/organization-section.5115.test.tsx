// @vitest-environment jsdom
//
// story 5115 — the organization card carries the time zone field: an owner / admin gets the select, a plain member only reads it, and a saved zone
// reaches the page through `onTimezoneSaved` (the page keeps the stored value).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

const { fetchSpy } = vi.hoisted(() => ({ fetchSpy: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: fetchSpy }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));
vi.mock('@/components/viewer-time-zone', () => ({ useViewerTimeZone: () => 'Asia/Seoul' }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { fetchSpy.mockReset(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

async function mount(role: string, timezone: string | null, onTimezoneSaved = vi.fn()) {
  const { OrganizationSection } = await import('./organization-section');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <OrganizationSection orgInfo={{ id: 'org-1', name: 'Acme', slug: 'acme', timezone }} role={role} name="Acme" onNameChange={() => {}} onSave={() => {}} saving={false} nameError={null} onTimezoneSaved={onTimezoneSaved} />
      </NextIntlClientProvider>,
    );
  });
  return onTimezoneSaved;
}

describe('OrganizationSection — the time zone field', () => {
  it('an admin gets the zone select (and it shows the stored zone)', async () => {
    await mount('admin', 'Asia/Tokyo');
    expect((container.querySelector('select') as HTMLSelectElement).value).toBe('Asia/Tokyo');
    expect(container.textContent).toContain('시간대');
  });

  it('a plain member reads the zone only — no select', async () => {
    await mount('member', 'Asia/Tokyo');
    expect(container.querySelector('select')).toBeNull();
    expect(container.textContent).toContain('Asia/Tokyo');
  });

  it('a saved zone reaches the page through onTimezoneSaved', async () => {
    fetchSpy.mockResolvedValue({ ok: true });
    const saved = await mount('owner', null);
    await act(async () => { (container.querySelector('[data-testid="org-timezone-use-browser"]') as HTMLButtonElement).click(); });
    // (the name's own Save is disabled — only the zone's is live)
    await act(async () => { (Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '저장' && !b.disabled) as HTMLButtonElement).click(); });
    expect(saved).toHaveBeenCalledWith('Asia/Seoul');
  });
});
