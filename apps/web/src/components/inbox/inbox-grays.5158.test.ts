// story 5158 — PR ④ (approvals inbox): the files that draw the inbox list, its detail pane and the shared section band / label keep no plain grey face of their own in light, except the ones named below.
// The layout spec next door (e2e/inbox-grays.5158.layout.spec.ts) measures the section band and the labels by computed colour; this guard reads the SOURCE of every inbox file, the ones that read the server and cannot be mounted there included.
// A «plain face» = a `bg-muted` / `bg-secondary` / `bg-accent` / `bg-ds-surface-*` / `bg-ds-action-soft` class with NO state or theme prefix (hover: · focus: · dark: · data-[…]: · [&_pre]: …).
// Kept on purpose, by the words on the line: a loading skeleton, the picked / current state. A dark face is written `dark:bg-…` (dark does not move) and is not a plain face.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.join(__dirname, '..', '..');
const PLAIN_FACE = /(?:^|[\s"'`{])((?:[^\s"'`{}:]*:)?)(bg-(?:muted|secondary|accent|sidebar-accent|ds-surface-(?:sunk|high|highest|soft)|ds-action-soft))(?:\/\d+)?(?=[\s"'`}]|$)/g; // opacity forms (bg-…/60) count too

/** every source file that draws part of the inbox (relative to src) */
const INBOX_FILES = [
  'app/(authenticated)/inbox/page.tsx',
  'components/inbox/approvals-queue.tsx',
  'components/inbox/agent-permission-requests.tsx',
  'components/inbox/gate-queue-list.tsx',
  'components/home/home-list.tsx',
  'components/home/home-detail.tsx',
  'components/home/home-screen.tsx',
  'components/attention-queue/attention-queue-view.tsx',
  'components/ds/section-header.tsx',
  'components/ui/badge.tsx',
  'components/ui/empty-state.tsx',
  'components/ds/chip.tsx',
];

/** file → the words of each line whose plain face stays (a word must match exactly as many lines as it is listed) */
const KEPT: Record<string, string[]> = {
  'components/attention-queue/attention-queue-view.tsx': ['animate-pulse'], // a loading skeleton row
  'components/ds/chip.tsx': ["action: 'border-transparent bg-ds-action-soft"], // the chip with a meaning keeps its soft tint
  'app/(authenticated)/inbox/page.tsx': ['animate-pulse', "isSelected ? 'bg-accent'"], // a loading skeleton · the picked row
};

function plainFaces(file: string): string[] {
  const out: string[] = [];
  for (const line of readFileSync(path.join(SRC, file), 'utf8').split('\n')) {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    for (const m of line.matchAll(PLAIN_FACE)) if (m[1] === '') { out.push(t.slice(0, 170)); break; }
  }
  return out;
}

describe('5158 ④ · no inbox file keeps a plain grey face except the ones named here', () => {
  it('the file list is real', () => {
    for (const f of INBOX_FILES) expect(() => readFileSync(path.join(SRC, f), 'utf8'), f).not.toThrow();
  });

  it('⭐every plain face in an inbox file is one that stays on purpose', () => {
    const stray: string[] = [];
    for (const f of INBOX_FILES) {
      const faces = plainFaces(f);
      const kept = KEPT[f] ?? [];
      for (const w of new Set(kept)) expect(faces.filter((l) => l.includes(w)), `${f}: «${w}» must match exactly ${kept.filter((k) => k === w).length} plain-face line(s) (a word listed twice stands for two lines)`).toHaveLength(kept.filter((k) => k === w).length);
      for (const l of faces) if (!kept.some((w) => l.includes(w))) stray.push(`${f}: ${l}`);
      // a kept line holds ONE plain face — a second forbidden face on the same line does not ride along
      for (const l of faces) if (kept.some((w) => l.includes(w)) && [...l.matchAll(PLAIN_FACE)].filter((m) => m[1] === '').length > 1) stray.push(`${f}: two plain faces on a kept line: ${l}`);
    }
    expect(stray, `plain grey faces in an inbox file:\n${stray.join('\n')}`).toEqual([]);
  });

  it('the pattern itself: sees a plain face, leaves state / theme / selector variants alone', () => {
    const hit = (s: string) => [...s.matchAll(PLAIN_FACE)].filter((m) => m[1] === '').length;
    expect(hit('<div className="rounded-lg bg-muted p-2">')).toBe(1);
    expect(hit('<div className="hover:bg-muted">')).toBe(0);
    expect(hit('<div className="dark:bg-ds-action-soft">')).toBe(0);
    expect(hit('<div className="dark:[&_thead]:bg-ds-surface-sunk">')).toBe(0);
    expect(hit('<div className="bg-ds-surface-high/60">')).toBe(1);
    expect(hit('<div className="bg-card">')).toBe(0);
  });
});
