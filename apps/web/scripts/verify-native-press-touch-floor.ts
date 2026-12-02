/**
 * story 5109 — `verify:native-press-touch-floor` : 손으로 지은 «네이티브 누름 요소»는 폰(터치)에서 44 바닥을 가진다 — 새로 생기는 바닥 없는 자리는 RED.
 *
 * 왜: 5099 ~ 5108이 `ui/button` · ds `Button` · `ui/input` · 손 `<textarea>` 둘 같은 «부품 / 몇몇 자리»를 44로 올렸지만, 손으로 쓴 `<button className="size-7 …">` · `div role=button` · 체크박스 `span` ·
 * `<a>` 같은 **네이티브 누름 요소**는 한 번도 전수로 안 쟀다(5105 dev 대본이 `[data-slot=button|input]`만 읽었다). 5109 AC0 센서스가 이걸 드러냈다(진짜 DOM 6곳 중 5곳 · dev 12화면 4650곳 미달).
 *
 * 세는 것(src 아래 .tsx · 시험 · stories · showcase · internal-dogfood 제외 · AST):
 *   JSX 요소 `button` · `a` · `Link` · `input[type=checkbox|radio]` · `role="button|switch|checkbox|tab|menuitem|option|link"` · `onClick`이 달린 `div|span|li|tr|td|summary|label|section|article`.
 *   그 요소의 className(문자열 · 템플릿 조각 · `cn(...)` 인자 속 낱말을 한 줄로 이은 것)에 **폰 바닥 낱말이 하나도 없으면** «바닥 없는 누름»으로 센다.
 * 폰 바닥 낱말(이 중 하나면 통과): `touch:min-h-(11|12|ds-touch|[44px])` · `touch:h-(11|12|ds-touch)` · `touch:size-(11|12|ds-touch)` · `touch:after:(absolute|inset…)`(누름 자리를 ::after로 넓힌 꼴 · 앞에 변형이 더 붙어도 됨) ·
 *   마우스에도 44인 `min-h-(11|12|ds-touch)` · `h-(11|12|ds-touch)` · `size-(11|12|ds-touch)`. 아니면 그 줄 또는 앞 두 줄의 `native-press-allow: <까닭>`(까닭 6자 이상 — 줄글 속 링크 · 더 큰 누름 칸 안의 자리 · 부품이 바닥을 대신 주는 자리).
 *   ds/ui `Button`의 `asChild` 아래 있는 `<a>` · `<button>`은 그 Button이 바닥을 주므로 안 센다.
 * 지금 있는 «바닥 없는 자리»는 `native-press-touch-floor-frozen.json`에 파일 이름 + 개수 + 까닭으로 얼린다(5094 방식) — 늘면 RED(새 자리 · 바닥을 달 것) · 줄어도 RED(고쳤으면 목록에서 개수를 맞출 것 · 줄기만 하는 톱니).
 * 목록을 올리는 diff는 PO 확인 대상.
 * 이 가드는 `<textarea>`를 세지 않는다(손 한 줄 입력칸 둘은 5108이 시험으로 잠금). `touch:py-*`는 바닥 낱말이 아니다(패딩은 줄 높이에 따라 44가 안 될 수 있다 — 한 줄 글 칸이 아닌 요소는 `touch:min-h-…`를 쓰거나 허용 주석으로 까닭을 밝힌다).
 * 이미 알고 있는 눈 밖(선언): 펼침 속성(`{...props}`)이 숨기는 `onClick` · `role` · `className` · `type` · `React.createElement('button', …)` · 이름 바꿔 가져온 `Link as RouterLink`는 AST에 안 보인다. `render={<Link … />}`(메뉴 항목 등이 껍질 · 바닥을 주는 렌더 속성) 안의 요소는 껍질이 바닥을 대신 주므로 안 센다.
 * 못 잡는 것(선언): 한 파일 안에서 «바닥 없는 자리 하나를 고치고 다른 하나를 새로 만든» 경우(개수 같음) · 줄 높이 + 패딩이 우연히 44 이상인 자리(바닥 낱말이 없으면 센다 — 그건 허용 주석으로 밝힌다) · className이 변수에서만 오는 요소(센다).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(HERE, '../src');
const FROZEN_PATH = path.join(HERE, 'native-press-touch-floor-frozen.json');
const SKIP_FILE = /(\.test\.|\.spec\.|\.guard\.|\.stories\.|\/__tests__\/|\.d\.ts$|showcase|internal-dogfood)/;

/** a phone floor word: a `touch:`-prefixed floor, a hit stretched by `touch:after:…`, or a fixed 44+ box (a mouse gets it too) */
const TOUCH_FLOOR = /(?<![\w-])(?:[\w@()[\].-]+:)*touch:(?:min-h-(?:11|12|ds-touch|\[4[4-9]px\])|h-(?:11|12|ds-touch)|size-(?:11|12|ds-touch)|after:(?:absolute|-?inset))(?![\w./-])/;
/** a fixed 44+ box with NO variant in front (`sm:h-11` is a mouse-width rule, not a floor everywhere) */
const ALL_POINTERS = /(?<![\w:-])(?:min-h-(?:11|12|ds-touch)|h-(?:11|12|ds-touch)|size-(?:11|12|ds-touch))(?![\w./-])/;
export const FLOOR = { test: (cls: string) => TOUCH_FLOOR.test(cls) || ALL_POINTERS.test(cls) };
const REASON = /native-press-allow:\s*\S.{5,}/;
const ONCLICK_TAGS = /^(div|span|li|tr|td|summary|label|section|article)$/;
const ROLES = /^(button|switch|checkbox|tab|menuitem|option|link)$/;
const BUTTON_COMPONENTS = new Set(['Button', 'IconButton', 'DsButton', 'UiButton']);

export interface Hit { line: number; what: string; ok: 'floor' | 'label-floor' | 'reason' | 'button-asChild' | 'render-prop' | null }

export function findHits(text: string, fileName = 'x.tsx'): Hit[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split('\n');
  const reasoned = (line0: number) => [lines[line0], lines[line0 - 1], lines[line0 - 2]].filter((l): l is string => typeof l === 'string').some((l) => REASON.test(l));
  const isText = (n: ts.Node) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n);
  const classText = (node: ts.Node | undefined): string => { if (!node) return ''; const parts: string[] = []; const walk = (n: ts.Node) => { if (isText(n)) parts.push((n as ts.StringLiteral).text); ts.forEachChild(n, walk); }; walk(node); return parts.join(' '); };
  const hits: Hit[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      let cls = ''; let role = ''; let type = ''; let onClick = false;
      for (const a of node.attributes.properties) if (ts.isJsxAttribute(a) && ts.isIdentifier(a.name)) {
        const nm = a.name.text;
        if (nm === 'className') cls = classText(a.initializer);
        else if (nm === 'role') role = classText(a.initializer);
        else if (nm === 'type') type = classText(a.initializer);
        else if (nm === 'onClick') onClick = true;
      }
      let what = '';
      if (tag === 'button') what = 'button';
      else if (tag === 'a' || tag === 'Link') what = 'link';
      else if (tag === 'input' && /^(checkbox|radio)$/.test(type)) what = `input[${type}]`;
      else if (ROLES.test(role)) what = `role=${role}`;
      else if (onClick && ONCLICK_TAGS.test(tag)) what = `onClick on <${tag}>`;
      if (what) {
        const line0 = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
        // an element that is a direct child of `<Button asChild>` gets its floor from that Button
        const opening = ts.isJsxOpeningElement(node) ? node.parent : node;
        const parentEl = opening.parent && ts.isJsxElement(opening.parent) ? opening.parent : null;
        const parentIsAsChildButton = !!parentEl && BUTTON_COMPONENTS.has(parentEl.openingElement.tagName.getText(sf)) && parentEl.openingElement.attributes.properties.some((p) => ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.name.text === 'asChild');
        // an element inside a `render={<… />}` prop (a menu item / trigger supplies the interactive shell and its floor) is not a stand-alone press
        let inRenderProp = false; for (let p: ts.Node | undefined = node.parent; p; p = p.parent) { if (ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.name.text === 'render') { inRenderProp = true; break; } }
        // story 5114 — a raw checkbox / radio inside a `<label>` is pressed THROUGH that label (the whole label row is the hand): when the NEAREST wrapping label carries a phone floor word, the input is floored.
        // (A floor word on any other element does not count: the label itself is the press the finger lands on.)
        let inFlooredLabel = false;
        if (what.startsWith('input[')) for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
          if (ts.isJsxElement(p) && p.openingElement.tagName.getText(sf) === 'label') {
            const lc = p.openingElement.attributes.properties.find((a) => ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === 'className');
            inFlooredLabel = !!lc && ts.isJsxAttribute(lc) && FLOOR.test(classText(lc.initializer));
            break;
          }
        }
        const ok: Hit['ok'] = FLOOR.test(cls) ? 'floor' : inFlooredLabel ? 'label-floor' : reasoned(line0) ? 'reason' : parentIsAsChildButton ? 'button-asChild' : inRenderProp ? 'render-prop' : null;
        hits.push({ line: line0 + 1, what, ok });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else if (entry.endsWith('.tsx') && !SKIP_FILE.test(full)) out.push(full);
  }
  return out;
}

/** file (`src/...` path) → count of native presses with no phone floor and no reason */
export function measureTree(srcRoot = SRC_ROOT): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of listFiles(srcRoot)) {
    const text = readFileSync(f, 'utf8');
    if (!/<(button|a|Link|input|div|span|li|tr|td|summary|label|section|article)\b/.test(text)) continue;
    const bad = findHits(text, f).filter((h) => h.ok === null).length;
    if (bad > 0) counts[`src/${path.relative(srcRoot, f).split(path.sep).join('/')}`] = bad;
  }
  return counts;
}

export interface FrozenEntry { count: number; why: string }
export function loadFrozen(p = FROZEN_PATH): Record<string, FrozenEntry> {
  return (JSON.parse(readFileSync(p, 'utf8')) as { files: Record<string, FrozenEntry> }).files;
}

/** the measure against the frozen list — an empty result passes */
export function compare(actual: Record<string, number>, frozen: Record<string, FrozenEntry>): string[] {
  const problems: string[] = [];
  for (const [file, n] of Object.entries(actual).sort()) {
    const f = frozen[file];
    if (!f) problems.push(`${file}: 폰 바닥 없는 네이티브 누름 ${n}곳 — 새 자리. \`touch:min-h-ds-touch\` 같은 폰 바닥을 달 것(줄글 속 링크 · 더 큰 칸 안의 자리면 \`native-press-allow: <까닭>\` 주석). 부품(ds \`Button\` · \`IconButton\`)을 쓰면 바닥은 부품이 준다.`);
    else if (n > f.count) problems.push(`${file}: 폰 바닥 없는 네이티브 누름 ${f.count} → ${n}(+${n - f.count}) — 늘었다. 폰 바닥을 달 것(또는 \`native-press-allow: <까닭>\`).`);
    else if (n < f.count) problems.push(`${file}: 폰 바닥 없는 네이티브 누름 ${f.count} → ${n} — 고쳤으면 native-press-touch-floor-frozen.json에서 개수를 맞출 것(줄기만 하게 못 박는 톱니).`);
  }
  for (const [file, f] of Object.entries(frozen).sort()) {
    if (!f.why || f.why.trim().length < 6) problems.push(`${file}: 얼림 목록 항목에 까닭(why)이 없음.`);
    if (!(file in actual)) problems.push(`${file}: 얼림 목록에 있는데 실측 0(고쳤거나 파일이 없어짐) — 목록에서 지울 것.`);
  }
  return problems;
}

function main(): number {
  const actual = measureTree();
  if (process.argv.includes('--print')) { console.log(JSON.stringify(actual, null, 2)); return 0; }
  const frozen = loadFrozen();
  const problems = compare(actual, frozen);
  const total = Object.values(actual).reduce((a, b) => a + b, 0);
  console.log(`[5109] 폰 바닥 없는 네이티브 누름 — 얼림 ${Object.keys(frozen).length}파일 · 합 ${total}곳`);
  if (problems.length === 0) { console.log('OK: 새 네이티브 누름은 폰 바닥을 가진다(얼림 목록 안은 늘지 않음).'); return 0; }
  for (const p of problems) console.error(`❌ ${p}`);
  return 1;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main());
