// @vitest-environment jsdom
//
// story 5065 — «← 채팅으로» REPLACES the artifact's history entry (chat → artifact → «← 채팅으로» → the browser's Back must not land on the artifact again: no back-navigation loop), the parent link PUSHES (a real step forward).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ArtifactContextRow } from './artifact-context-row';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// the link as a plain anchor that shows whether it was given `replace`
vi.mock('next/link', () => ({ default: ({ replace, href, children, ...rest }: { replace?: boolean; href: string; children: React.ReactNode }) => <a href={href} data-replace={String(Boolean(replace))} {...rest}>{children}</a> }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

describe('[SID:5065] ArtifactContextRow history', () => {
  it('⭐the way back replaces the history entry; the parent link does not (reverted → Back loops between chat and artifact)', async () => {
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <ArtifactContextRow backTo={{ roomId: '32b8cff9-de06-49eb-a4e1-4f328f502bea', messageId: null }} parent={{ kind: 'story', id: 's-1', title: '장' }} />
        </NextIntlClientProvider>,
      );
    });
    expect(container.querySelector('[data-testid="artifact-back-to-chat"]')?.getAttribute('data-replace')).toBe('true');
    expect(container.querySelector('[data-testid="artifact-parent-link"]')?.getAttribute('data-replace')).toBe('false');
  });
});
