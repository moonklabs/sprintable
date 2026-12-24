/**
 * story 5228 (PR 3) — the chat's first screen must not read the editor: the main computer's editor (tiptap · ProseMirror · its blocks) is its own chunk, read only when a document is opened for editing,
 * and what the READING side imports from the editor's block files are three small helpers that live apart from them (a block file pulls the whole editor library in with it).
 * Read from the syntax tree (an import is an import — not a word in a comment).
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '..');
const parse = (rel: string) => ts.createSourceFile(rel, fs.readFileSync(path.join(src, rel), 'utf8'), ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const staticImports = (rel: string): string[] => parse(rel).statements.filter(ts.isImportDeclaration).filter((d) => !d.importClause?.isTypeOnly).map((d) => (d.moduleSpecifier as ts.StringLiteral).text);
const dynamicImports = (rel: string): string[] => {
  const found: string[] = [];
  const visit = (n: ts.Node) => { if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(n.arguments[0]!)) found.push((n.arguments[0] as ts.StringLiteral).text); ts.forEachChild(n, visit); };
  visit(parse(rel));
  return found;
};

describe('the editor is read only when a document is opened for editing', () => {
  it('⭐the editing screen reaches the editor by a dynamic import only (a static import would put it in the first screen)', () => {
    expect(staticImports('paired-chat/doc-edit.tsx').filter((m) => m.includes('components/docs/doc-editor'))).toEqual([]);
    expect(dynamicImports('paired-chat/doc-edit.tsx')).toContain('@/components/docs/doc-editor');
  });

  it('⭐no other file of the paired app imports the editor statically', () => {
    for (const f of ['paired-chat/app.tsx', 'paired-chat/docs-screen.tsx', 'paired-chat/main.tsx']) {
      expect(staticImports(f).filter((m) => m.includes('components/docs/doc-editor')), f).toEqual([]);
    }
  });

  it('⭐the reading side takes its three helpers from the small modules, not from the editor\'s block files', () => {
    const blockFiles = /extensions\/(file|embed|math)-node$/;
    for (const f of ['components/docs/doc-content-renderer.tsx', 'components/chat/embed-card.tsx', 'components/chat/asset-embed-card.tsx', 'components/chat/asset-picker-popover.tsx']) {
      expect(staticImports(f).filter((m) => blockFiles.test(m)), f).toEqual([]);
    }
  });

  it('the small helper modules import no editor library', () => {
    for (const f of ['components/docs/lib/format-file-size.ts', 'components/docs/lib/embed-service.ts', 'components/docs/lib/render-katex.ts']) {
      expect(staticImports(f).filter((m) => /tiptap|prosemirror|react/.test(m)), f).toEqual([]);
    }
  });
});
