// story 5158 — PR ③ (document): the files that draw a document keep no plain grey face of their own in light, except the ones named below.
// The layout spec next door (e2e/doc-grays.5158.layout.spec.ts) measures the renderer and the editor styles; this guard reads the SOURCE of every document file, the ones that read the server and cannot be mounted there included.
// A «plain face» = a `bg-muted` / `bg-secondary` / `bg-accent` / `bg-ds-surface-*` / `bg-ds-action-soft` class with NO state or theme prefix (hover: · focus: · dark: · data-[…]: · [&_pre]: …).
// Kept on purpose, by the words on the line: code (a block, an inline code, the copy shell), a loading skeleton / progress, the picked / current state, an avatar, a search highlight, a drag ghost, an inline mention chip.
// A selector variant (`[&_thead]:bg-…`) is not read here: the layout spec measures the quote, the table and the editor styles by computed colour (each restored fill turns it red).
// A dark face is written `dark:bg-…` (dark does not move) and is not a plain face. Anything else turns this red; to keep one, name it here with the reason.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DOCS = __dirname;
const PLAIN_FACE = /(?:^|[\s"'`{])((?:[^\s"'`{}:]*:)?)(bg-(?:muted|secondary|accent|sidebar-accent|ds-surface-(?:sunk|high|highest|soft)|ds-action-soft))(?=[\s"'`}]|$)/g;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const f = path.join(dir, n);
    if (statSync(f).isDirectory()) return walk(f);
    return /\.(tsx|ts)$/.test(n) && !/\.test\./.test(n) ? [path.relative(DOCS, f)] : [];
  });
}

/** every source file that draws part of a document */
const DOC_FILES = walk(DOCS);

/** file → the words of each line whose plain face stays (a word must match exactly as many lines as it is listed) */
const KEPT: Record<string, string[]> = {
  'doc-assignee-control.tsx': ['rounded-full border border-border bg-muted'], // an avatar face
  'doc-content-renderer.tsx': ['animate-pulse', 'data-doc-code-shell'], // a loading skeleton · the code shell
  'doc-editor.tsx': ['inline-flex gap-0.5 rounded-ds-control', "? 'bg-ds-action-soft text-primary'", "? 'border-ds-action bg-ds-surface-sunk text-primary'"], // the read / edit switch tray · picked states
  'doc-gate-section.tsx': ["resubmit: { dot:"], // the small audit-trail dot
  'doc-mode-switch.tsx': ['data-slot="doc-mode-switch"'], // the read / edit switch tray
  'doc-search-results.tsx': ['<mark key={i}'], // a search highlight
  'doc-tree.tsx': ['data-drag-copy'], // the drag ghost
  'extensions/code-block-copy.tsx': ['rounded-xl border border-border bg-muted', 'rounded-xl border border-border bg-muted'], // the code block shell (two spots)
  'extensions/column-layout.tsx': ["? 'border-ds-line-control bg-ds-surface-sunk text-brand-text'", "? 'border-ds-line-control bg-ds-surface-sunk text-brand-text'"], // the picked column count
  'extensions/image-node.tsx': ["tone === 'error'", 'animate-pulse bg-muted" aria-hidden', 'animate-pulse bg-muted" aria-busy'], // an image's loading / error frame
  'extensions/math-node.tsx': ['as="span"'], // inline math reads as code
  'extensions/page-embed-node.tsx': ['rounded-lg bg-ds-action-soft'], // the «open» action button's own face
  'extensions/slash-command.tsx': ["? 'bg-ds-action-soft text-brand-text'"], // the picked row
  'extensions/story-mention.tsx': ["class: 'inline-flex items-center gap-1 rounded px-1 py-0.5", "? 'bg-ds-action-soft text-primary'"], // an inline mention reads as a chip · the picked suggestion
  'extensions/wiki-link.tsx': ["? 'bg-ds-action-soft text-primary'"], // the picked suggestion
  'lib/doc-status-tone.ts': ["draft: { bg:"], // the tone map (only its dot is drawn)
  'mobile-selection-menu.tsx': ["? 'bg-ds-action-soft text-primary'"], // the picked item
  'policy-doc-browser.tsx': ["? 'border-ds-line-control bg-ds-surface-high text-brand-text'", "? 'border-ds-line-control bg-ds-surface-high text-brand-text'"], // the picked sprint / item
};

function plainFaces(file: string): string[] {
  const out: string[] = [];
  for (const line of readFileSync(path.join(DOCS, file), 'utf8').split('\n')) {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    for (const m of line.matchAll(PLAIN_FACE)) if (m[1] === '') { out.push(t.slice(0, 170)); break; }
  }
  return out;
}

describe('5158 ③ · no document file keeps a plain grey face except the ones named here', () => {
  it('the file list is real', () => {
    expect(DOC_FILES.length).toBeGreaterThan(20);
    expect(DOC_FILES).toContain('doc-content-renderer.tsx');
    expect(DOC_FILES).toContain('doc-table.tsx');
  });

  it('⭐every plain face in a document file is one that stays on purpose', () => {
    const stray: string[] = [];
    for (const f of DOC_FILES) {
      const faces = plainFaces(f);
      const kept = KEPT[f] ?? [];
      for (const w of new Set(kept)) expect(faces.filter((l) => l.includes(w)), `${f}: «${w}» must match exactly ${kept.filter((k) => k === w).length} plain-face line(s) (a word listed twice stands for two lines)`).toHaveLength(kept.filter((k) => k === w).length);
      for (const l of faces) if (!kept.some((w) => l.includes(w))) stray.push(`${f}: ${l}`);
    }
    expect(stray, `plain grey faces in a document file:\n${stray.join('\n')}`).toEqual([]);
  });

  it('the pattern itself: sees a plain face, leaves state / theme / selector variants alone', () => {
    const hit = (s: string) => [...s.matchAll(PLAIN_FACE)].filter((m) => m[1] === '').length;
    expect(hit('<div className="rounded-lg bg-muted p-2">')).toBe(1);
    expect(hit('<div className="hover:bg-muted">')).toBe(0);
    expect(hit('<div className="dark:bg-ds-action-soft">')).toBe(0);
    expect(hit('<div className="dark:[&_thead]:bg-ds-surface-sunk">')).toBe(0);
    expect(hit('<div className="bg-card">')).toBe(0);
  });
});
