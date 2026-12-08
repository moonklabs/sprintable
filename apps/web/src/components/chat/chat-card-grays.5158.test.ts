// story 5158 — PR ② (chat cards): the cards the layout spec cannot mount (they read the server: the pulse card, the embed card, the asset embed, the intent suggestion) keep no plain grey face of
// their own in light. A «plain face» = a `bg-muted` / `bg-secondary` / `bg-accent` / `bg-ds-surface-*` / `bg-ds-action-soft` class with NO state or theme prefix (hover: · focus: · dark: · data-[…]: · [&_pre]: …).
// What stays on purpose is listed by its surrounding words below: a track under 8px, a code block, an inline code. Anything else turns this red; to keep one, name it here with the reason.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = __dirname;
const PLAIN_FACE = /(?:^|[\s"'`{])((?:[^\s"'`{}:]*:)?)(bg-(?:muted|secondary|accent|sidebar-accent|ds-surface-(?:sunk|high|highest|soft)|ds-action-soft))(?=[\s"'`}]|$)/g;

function plainFaces(file: string): string[] {
  const out: string[] = [];
  for (const line of readFileSync(path.join(DIR, file), 'utf8').split('\n')) {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    for (const m of line.matchAll(PLAIN_FACE)) if (m[1] === '') out.push(line.trim().slice(0, 140));
  }
  return out;
}

describe('5158 ② · the cards that read the server keep no plain grey face', () => {
  it('⭐intent suggestion · asset embed: none', () => {
    expect(plainFaces('intent-suggestion-card.tsx')).toEqual([]);
    expect(plainFaces('asset-embed-card.tsx')).toEqual([]);
  });

  it('⭐pulse card: only the progress track (1.5 high) keeps its grey — the icon tile and the five count cells are gone', () => {
    const faces = plainFaces('pulse-card.tsx');
    expect(faces).toHaveLength(1);
    expect(faces[0]).toContain('h-1.5');
    expect(faces[0]).toContain('rounded-full');
  });

  it('⭐embed card: only a code block (pre) and an inline code keep their grey — the label tag has no face', () => {
    const faces = plainFaces('embed-card.tsx');
    expect(faces).toHaveLength(2);
    expect(faces.filter((l) => l.includes('<pre '))).toHaveLength(1);
    expect(faces.filter((l) => l.includes('<code '))).toHaveLength(1);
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
