/**
 * story 5103 — `verify:login-family-ds-controls` : 로그인류 화면의 단추 · 입력칸은 디자인 시스템 부품(ds `Button` · ds `Input`)만 쓴다.
 *
 * 규칙(design-system.css «조작 높이는 40 하나 · 폰 바닥 44는 `touch:`만» · 5094 · 5099 · 5102): 로그인류 화면(login · register · forgot-password · reset-password · auth/reset-required · verify-email · invite ·
 * native/oauth-return · native/continue)의 마우스 높이가 «ds 단추 40 · 손으로 지은 `py-3` 단추 44~46 · `ui/input` + `h-auto py-3` 입력칸 46»으로 한 화면에 섞여 있었다. 그 44~46은 «바닥» 클래스가 아니라
 * 패딩 + 글줄 높이라 5094 · 5099 · 5102의 바닥 가드가 못 봤다. 이 가드가 그 두 꼴이 이 파일들에 다시 생기는 것을 막는다.
 *
 * 금지 꼴 둘(이 파일들의 문자열 · 템플릿 조각 · import 안):
 *   ① 손으로 지은 단추 높이 — 한 클래스 글에 `py-3`와 `font-medium`(또는 `bg-brand`/`bg-primary`)이 같이 있거나, 어떤 세로 패딩(`py-2` · `py-2.5` · `py-3`)과 브랜드/주색 채움(`bg-brand` · `bg-primary`)이 같이 있는 것. 단추는 ds `<Button size="lg">`(링크는 `asChild`)로 쓴다.
 *   ② `@/components/ui/input` import — 입력칸은 ds `Input`(마우스 40 · 폰 44 · 폰 글자 16)으로 쓴다.
 * 통과하는 길(둘 다 아니면 RED): 그 줄 또는 앞 두 줄의 `login-family-allow: <까닭>`(까닭 6자 이상) 주석.
 * 이 가드가 «못 잡는» 것(선언): 파일 목록 밖 화면 · `py-2.5` 같은 다른 손 패딩 꼴 · 폰 44 미달(글자 링크 · 탭은 `touch:min-h-ds-touch`로 시험이 잡는다).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(HERE, '../src');
/** 로그인류 파일(src 기준) — 새 로그인류 화면이 생기면 여기에 올린다(시험이 이 목록의 파일이 실제로 있는지 지킨다) */
export const FAMILY_FILES = [
  'app/login/page.tsx',
  'app/login/mac-app-offer.tsx',
  'app/register/page.tsx',
  'app/forgot-password/page.tsx',
  'app/reset-password/page.tsx',
  'app/auth/reset-required/page.tsx',
  'app/verify-email/page.tsx',
  'app/invite/invite-client.tsx',
  'app/invite/accept/page.tsx',
  'app/invite/accept/invite-accept-client.tsx',
  'app/native/oauth-return/page.tsx',
  'app/native/continue/page.tsx',
  'app/mfa/mfa-client.tsx',
] as const;

const PY3 = /(?<![:\w-])py-3(?![\w./-])/;
const PY_STEP = /(?<![:\w-])py-(?:2|2\.5|3)(?![\w./-])/;
const FILL_WORD = /(?<![:\w-])(?:bg-brand|bg-primary)(?![\w./-])/;
const PRESS_WORD = /(?<![:\w-])(?:font-medium|bg-brand|bg-primary)(?![\w./-])/;
const REASON = /login-family-allow:\s*\S.{5,}/;
const UI_INPUT = /^@\/components\/ui\/input$/;

export interface Hit { line: number; kind: 'hand-height' | 'ui-input'; ok: boolean }

export function findHits(text: string, fileName = 'x.tsx'): Hit[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split('\n');
  const hits: Hit[] = [];
  const seen = new Set<string>();
  const reasoned = (line0: number) => [lines[line0], lines[line0 - 1], lines[line0 - 2]].filter((l): l is string => typeof l === 'string').some((l) => REASON.test(l));
  const add = (line0: number, kind: Hit['kind']) => { const key = `${line0}:${kind}`; if (seen.has(key)) return; seen.add(key); hits.push({ line: line0 + 1, kind, ok: reasoned(line0) }); };
  const isText = (n: ts.Node) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n);
  /** every class-text literal under one node, joined — `cn('py-3', 'font-medium', 'bg-brand')` and a className built from pieces read as ONE class list */
  const joined = (node: ts.Node): string => { const parts: string[] = []; const walk = (n: ts.Node) => { if (isText(n) && !ts.isImportDeclaration(n.parent)) parts.push(n.getText(sf)); ts.forEachChild(n, walk); }; walk(node); return parts.join(' '); };
  // a hand-built button: `py-3` with a press word (font-medium · a brand/primary fill), or ANY padding step (`py-2` · `py-2.5` · `py-3`) with a brand/primary FILL (the old invite/accept page: `bg-primary px-4 py-2`)
  const isHand = (raw: string) => (PY3.test(raw) && PRESS_WORD.test(raw)) || (PY_STEP.test(raw) && FILL_WORD.test(raw));
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && UI_INPUT.test(node.moduleSpecifier.text)) {
      add(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line, 'ui-input');
    } else if (isText(node) && !ts.isImportDeclaration(node.parent)) {
      if (isHand(node.getText(sf))) add(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line, 'hand-height');
    }
    // a whole className attribute / a cn() · clsx() · twMerge() call: the literals inside it are ONE class list
    const isClassAttr = ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === 'className' && node.initializer !== undefined;
    const isClassCall = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(cn|clsx|twMerge)$/.test(node.expression.text);
    if ((isClassAttr || isClassCall) && isHand(joined(node))) add(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line, 'hand-height');
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** 파일 목록 → 문제 줄(비면 통과) */
export function check(files: ReadonlyArray<string> = FAMILY_FILES, srcRoot = SRC_ROOT, read: (p: string) => string = (p) => readFileSync(p, 'utf8')): string[] {
  const problems: string[] = [];
  for (const f of files) {
    let text: string;
    try { text = read(path.join(srcRoot, f)); } catch { problems.push(`${f}: 로그인류 목록에 있는데 파일이 없다 — 목록을 맞출 것.`); continue; }
    for (const h of findHits(text, f)) {
      if (h.ok) continue;
      problems.push(h.kind === 'ui-input'
        ? `${f}:${h.line}: \`@/components/ui/input\` import — 로그인류 입력칸은 ds Input(\`@/components/ds/input\`)으로(마우스 40 · 폰 44 · 폰 글자 16).`
        : `${f}:${h.line}: 손으로 지은 단추 높이(\`py-3\` + \`font-medium\`/\`bg-brand\`) — ds \`<Button size="lg" className="w-full">\`(링크는 \`asChild\`)로 쓸 것.`);
    }
  }
  return problems;
}

function main(): number {
  const problems = check();
  console.log(`[5103] 로그인류 단추 · 입력칸은 ds 부품만 — ${FAMILY_FILES.length}파일`);
  if (problems.length === 0) { console.log('OK: 손으로 지은 단추 높이 0 · ui/input import 0.'); return 0; }
  for (const p of problems) console.error(`❌ ${p}`);
  console.error('\n통과하는 길: 그 줄 또는 앞 두 줄에 `login-family-allow: <까닭 6자 이상>` 주석(일부러 손으로 지은 자리일 때만).');
  return 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exit(main());
