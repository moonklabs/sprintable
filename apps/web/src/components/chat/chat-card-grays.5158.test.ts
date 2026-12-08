// story 5158 — PR ② (chat cards): the files that draw a card in the chat keep no plain grey face of their own in light. The layout spec next door (e2e/chat-card-grays.5158.layout.spec.ts) measures the cards it can mount;
// this guard reads the SOURCE of every card file — the ones that read the server and cannot be mounted there included.
// A «plain face» = a `bg-muted` / `bg-secondary` / `bg-accent` / `bg-ds-surface-*` / `bg-ds-action-soft` class with NO state or theme prefix (hover: · focus: · dark: · data-[…]: · [&_pre]: …).
// What stays on purpose is named below, per file, by the words on its line: a progress track, a code block / inline code, a button's own quiet face, a loading skeleton, a tinted tone.
// Anything else turns this red; to keep one, name it here with the reason. A dark face is written as `dark:bg-…` (dark does not move) and is not a plain face.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const COMPONENTS = path.join(__dirname, '..');
const PLAIN_FACE = /(?:^|[\s"'`{])((?:[^\s"'`{}:]*:)?)(bg-(?:muted|secondary|accent|sidebar-accent|ds-surface-(?:sunk|high|highest|soft)|ds-action-soft))(?=[\s"'`}]|$)/g;

/** the files that draw a card in a chat message (relative to src/components) */
const CARD_FILES = [
  ...readdirSync(path.join(COMPONENTS, 'chat', 'blocks')).filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f)).map((f) => `chat/blocks/${f}`),
  ...readdirSync(path.join(COMPONENTS, 'chat', 'cards')).filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f)).map((f) => `chat/cards/${f}`),
  'chat/pulse-card.tsx', 'chat/embed-card.tsx', 'chat/embed-group.tsx', 'chat/asset-embed-card.tsx', 'chat/intent-suggestion-card.tsx',
  'chat/now-strip.tsx', 'chat/reference-suggestion-row.tsx', 'chat/report-message-summary.tsx', 'chat/event-block-card.tsx', 'chat/approval-request-card.tsx', 'ds/approval-card.tsx',
];

/** file → the words of each line whose plain face stays (each must match exactly one line) */
const KEPT: Record<string, string[]> = {
  'chat/blocks/choices-card-face.tsx': ['touch:min-h-ds-touch'], // a choice row: the secondary button's quiet face (#f4f4f4), chosen one step darker
  'chat/blocks/status-bars.tsx': ["pending: 'bg-ds-surface-highest'", 'const TRACK'], // progress track · bar
  'chat/blocks/v2-blocks.tsx': ['data-block="code"', 'mt-1 flex min-w-0 items-center gap-2'], // a code figure · a progress bar's track
  'chat/embed-card.tsx': ['pre: ({ children }', 'code: ({ children }'], // a code block · an inline code
  'chat/event-block-card.tsx': ['<code key={i}'], // an inline code
  'chat/pulse-card.tsx': ['h-1.5 overflow-hidden rounded-full'], // the progress track
  'ds/approval-card.tsx': ['role="status"'], // the loading skeleton
};

function plainFaces(file: string): string[] {
  const out: string[] = [];
  for (const line of readFileSync(path.join(COMPONENTS, file), 'utf8').split('\n')) {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    for (const m of line.matchAll(PLAIN_FACE)) if (m[1] === '') { out.push(t.slice(0, 160)); break; }
  }
  return out;
}

describe('5158 ② · no card file keeps a plain grey face except the ones named here', () => {
  it('the card file list is real (a renamed file must not make the guard empty)', () => {
    expect(CARD_FILES.length).toBeGreaterThan(14);
    for (const f of CARD_FILES) expect(() => readFileSync(path.join(COMPONENTS, f), 'utf8'), f).not.toThrow();
  });

  it('⭐every plain face in a card file is one that stays on purpose', () => {
    const stray: string[] = [];
    for (const f of CARD_FILES) {
      const faces = plainFaces(f);
      const kept = KEPT[f] ?? [];
      for (const w of kept) expect(faces.filter((l) => l.includes(w)), `${f}: «${w}» must match exactly one plain-face line`).toHaveLength(1);
      for (const l of faces) if (!kept.some((w) => l.includes(w))) stray.push(`${f}: ${l}`);
    }
    expect(stray, `plain grey faces in a card file: ${stray.join(' | ')}`).toEqual([]);
  });

  it('the pattern itself: sees a plain face, leaves state / theme / selector variants alone', () => {
    const hit = (s: string) => [...s.matchAll(PLAIN_FACE)].filter((m) => m[1] === '').length;
    expect(hit('<div className="rounded-lg bg-muted p-2">')).toBe(1);
    expect(hit('<div className="flex bg-ds-surface-sunk">')).toBe(1);
    expect(hit('<div className="hover:bg-muted">')).toBe(0);
    expect(hit('<div className="dark:bg-ds-action-soft">')).toBe(0);
    expect(hit('<div className="[&_pre]:bg-muted">')).toBe(0);
    expect(hit('<div className="bg-card">')).toBe(0);
  });
});
