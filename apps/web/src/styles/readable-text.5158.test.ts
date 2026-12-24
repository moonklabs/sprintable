/**
 * story 5158 — readable text. The product's type scale (design-system.css): body 14 for anything the reader has to act on or navigate by
 * (button · tab · path · switcher name), small 13 only for description · preview · time. These sites used to say 12/13 for body-role text.
 * Each pin reads the element's own class string and is red if the old, smaller token comes back.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.join(__dirname, '..');
const read = (rel: string) => readFileSync(path.join(SRC, rel), 'utf8');
const lineWith = (src: string, needle: string) => {
  const hit = src.split('\n').filter((l) => l.includes(needle));
  expect(hit.length, `anchor «${needle}» must exist exactly once`).toBe(1);
  return hit[0]!;
};

describe('5158 body-role text is the body size (14), not 12/13', () => {
  it('top bar path crumb · the organization/project crumb buttons', () => {
    expect(lineWith(read('components/nav/top-bar-path.tsx'), 'const CRUMB =')).toMatch(/text-ds-body/);
    expect(lineWith(read('components/nav/top-bar-path.tsx'), 'const CRUMB =')).not.toMatch(/text-ds-small/);
    const sw = read('components/nav/top-bar-switcher.tsx');
    expect(lineWith(sw, "'inline-flex min-w-0 max-w-full items-center gap-ds-1")).toMatch(/text-ds-body/);
    expect(lineWith(sw, 'if (!ctx) return')).toMatch(/text-ds-body/);
  });

  it('sidebar organization name is body 14 and the project line is small 13 (a secondary line, never under 13)', () => {
    // (story 5233: the trigger's two lines are drawn by the part the switcher shares with the paired window — both files are read)
    const src = `${read('components/nav/unified-switcher.tsx')}\n${read('components/nav/project-switcher-parts.tsx')}`;
    expect(lineWith(src, 'truncate text-ds-body font-semibold text-foreground leading-tight')).toBeTruthy();
    expect(src).not.toMatch(/truncate text-xs font-semibold text-foreground leading-tight/);
    expect(src).not.toMatch(/truncate text-micro font-medium text-muted-foreground leading-tight/);
  });

  it('bottom tab labels · chat «더 보기» · editor toolbar buttons · gate detail actions', () => {
    expect(lineWith(read('components/nav/phone-bar.tsx'), "'relative flex min-h-12 flex-1 flex-col")).toMatch(/text-ds-body/);
    const chat = read('components/chat/chat-list-view.tsx');
    const more = chat.split('\n').filter((l) => l.includes('h-auto w-full rounded-lg py-2'));
    expect(more.length).toBe(2);
    for (const l of more) { expect(l).toMatch(/text-ds-body/); expect(l).not.toMatch(/text-xs/); }
    expect(lineWith(read('components/docs/doc-editor.tsx'), 'rounded-lg border px-2.5 py-1')).toMatch(/text-ds-body/);
    const gates = read('components/inbox/approvals-queue.tsx');
    for (const a of ['order-1 h-8 flex-1 gap-1', 'order-2 h-8 flex-1', 'order-1 h-9 w-full gap-1.5']) {
      expect(lineWith(gates, a), a).toMatch(/text-ds-body/);
    }
  });

  it('the sidebar switcher trigger is tall enough for its 14 + 13 two-line stack (min 48, grows with content) and a toolbar button never wraps its label', () => {
    // story 5233: the trigger's frame moved into the switcher's parts (the list column's switcher and the stories cell press the same one) — the height rule is read where it now lives, and the body still uses that frame
    expect(lineWith(read('components/nav/project-switcher-parts.tsx'), '<SidebarMenuButton size="lg"')).toMatch(/h-auto min-h-ds-control-xl/);
    expect(lineWith(read('components/nav/unified-switcher.tsx'), '<SwitcherTrigger ')).toMatch(/className=\{className\}/);
    const btn = lineWith(read('components/docs/doc-editor.tsx'), 'rounded-lg border px-2.5 py-1');
    expect(btn).toMatch(/shrink-0 whitespace-nowrap/);
  });

  it('inbox tab buttons (홈 · 알림 · 결재함)', () => {
    expect(lineWith(read('app/(authenticated)/inbox/page.tsx'), 'border-b-2 px-4 py-2.5 touch:min-h-ds-touch')).toMatch(/text-ds-body/);
  });

  it('the «에이전트» pill is a tag (meta) and says so for the measuring script', () => {
    expect(read('components/ui/agent-identity.tsx')).toContain('data-slot="agent-identity"');
  });
});
