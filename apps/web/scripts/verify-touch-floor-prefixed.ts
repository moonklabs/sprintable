/**
 * story 5094 — `verify:touch-floor-prefixed` : «누름 44는 터치에서만» 규칙의 소스 가드.
 *
 * 규칙(design-system.css `touch:` 변형 · 5048 T0 ① · 5070 · 5079 · 5085 · 5091): 조작 높이는 데스크톱 마우스에서 40 하나, 폰(터치)에서만 바닥 44 — 그래서 44 바닥은 `touch:min-h-ds-touch`처럼
 * `touch:` 접두로만 쓴다. 기존 가드(touch-variant.test.tsx)는 «컴파일된 CSS에 변형이 있는가»만 지켜서, 컴포넌트가 접두 없이 `min-h-ds-touch`를 쓰는 것은 못 막았고 그래서 채팅 카드 부품 열 곳(5094)이
 * 11-30에 규칙 뒤에 접두 없이 들어왔다. 이 가드가 그 «소스 쪽»을 지킨다.
 *
 * 세는 것: src 아래 .ts/.tsx(시험 · stories · 가드 제외)의 문자열 · 템플릿 조각 속 클래스 낱말 `min-h-ds-touch` · `min-w-ds-touch` · `h-ds-touch` · `w-ds-touch` · `size-ds-touch`가 «앞에 변형 접두(`:`)가 없을 때».
 * (story 5099: 숫자 꼴 «바닥» `min-h-11` · `min-w-11`(· `min-h-[44px]` · `min-w-[44px]`)도 같은 규칙으로 센다 — 옛 `ui/button`이 `h-9 min-h-11 min-w-11`로 모든 포인터에 44를 줬던 꼴이다. 고정 크기 `h-11` · `w-11` · `size-11`은 안 센다: 입력칸 · 아바타 · 스켈레톤 ·
 *  아이콘 타일이 섞여 «누름 바닥»이 아니다 → 그 구분은 사람이 한다.)
 * 통과하는 두 길(둘 다 아니면 RED):
 *   ㉮ 까닭 주석 — 그 줄 또는 앞 두 줄에 `all-pointers-44: <까닭>`(마우스에서도 44여야 하는 일부러 쓴 자리 · 까닭 6자 이상).
 *   ㉯ 같은 문자열에서 마우스를 풀어 둠 — `[@media(pointer:fine)]:min-h-0`(correction-lines.tsx 꼴).
 * 채팅 카드 부품(`src/components/chat/`)은 0이어야 하고 얼림 목록에 못 오른다. 채팅 밖의 «지금 있는 접두 없는 자리»는 `touch-floor-prefixed-frozen.json`에 파일 이름 + 개수 + 까닭으로 얼린다 —
 * 늘면 RED(새 자리) · 줄어도 RED(고쳤으면 목록에서 개수를 맞출 것 · 줄기만 하는 톱니). 목록을 올리는 diff는 PO 확인 대상.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(HERE, '../src');
const FROZEN_PATH = path.join(HERE, 'touch-floor-prefixed-frozen.json');
const SKIP_FILE = /(\.test\.|\.spec\.|\.guard\.|\.stories\.|\/__tests__\/|\.d\.ts$)/;
const EXT = /\.(ts|tsx)$/;
export const CHAT_PREFIX = 'src/components/chat/';

/** 앞에 `:`(변형) · 낱말 글자 · `-`가 없는 44 바닥 낱말 — `touch:min-h-ds-touch` · `sm:h-ds-touch` · `max-h-ds-touch-x`는 안 걸린다. story 5099: 숫자 꼴 «바닥» `min-h-11` · `min-w-11`(· `min-h-[44px]` · `min-w-[44px]`)도 센다 — 고정 크기 `h-11` · `w-11` · `size-11`은 안 센다(입력칸 · 아바타 · 스켈레톤이 섞여 누름 바닥이 아님) */
const BARE = /(?<![:\w-])(?:(?:min-h|min-w|h|w|size)-ds-touch|min-[hw]-(?:11|\[44px\]))(?![\w./-])/g; // (story 5099: `.` and `/` after the word are NOT a word end — `min-h-11.5` (46 px) and `min-h-11/50` are other utilities)
/** story 5099 — the cheap «can this file hold a hit at all» test (the prefilter below): every word BARE can match carries one of these pieces */
const HAS_WORD = /ds-touch|min-[hw]-(?:11|\[44px\])/;
const RELEASED = /\[@media\(pointer:fine\)\]:min-h-0/;
const REASON = /all-pointers-44:\s*\S.{5,}/;

export interface Hit { line: number; token: string; ok: 'reason' | 'released' | null }

/** the whole AST reading of one file — no shortcut (the reference the pre-filter must equal) */
export function findBareAst(text: string, fileName = 'x.tsx'): Hit[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const lines = text.split('\n');
  const hits: Hit[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const raw = node.getText(sf);
      BARE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = BARE.exec(raw)) !== null) {
        const pos = node.getStart(sf) + m.index;
        const line = sf.getLineAndCharacterOfPosition(pos).line; // 0-based
        const near = [lines[line], lines[line - 1], lines[line - 2]].filter((l): l is string => typeof l === 'string').join('\n');
        const ok = REASON.test(near) ? 'reason' : RELEASED.test(raw) ? 'released' : null;
        hits.push({ line: line + 1, token: m[0], ok });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

export function findBare(text: string, fileName = 'x.tsx'): Hit[] {
  // story 5098 — the AST parse of ~3800 files was the whole cost of the real-tree run (1.1–1.6 s alone · 5.2 s on a busy CI worker = the default 5 s test limit). The word this guard looks for is `<utility>-ds-touch`, so a file whose text has no `ds-touch` at all cannot hold a hit:
  // skipping its parse is EXACT (same hits · same order — a test pins it against `findBareAst`), not a weaker check; a file that does carry the word still goes through the AST.
  if (!HAS_WORD.test(text)) return [];
  return findBareAst(text, fileName);
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else if (EXT.test(entry) && !SKIP_FILE.test(full)) out.push(full);
  }
  return out;
}

/** 파일(저장소 기준 `src/...` 경로) → 통과 길이 없는 접두 없는 낱말 수 */
export function measureTree(srcRoot = SRC_ROOT): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of listFiles(srcRoot)) {
    const bad = findBare(readFileSync(f, 'utf8'), f).filter((h) => h.ok === null).length;
    if (bad > 0) counts[`src/${path.relative(srcRoot, f).split(path.sep).join('/')}`] = bad;
  }
  return counts;
}

export interface FrozenEntry { count: number; why: string }
export function loadFrozen(p = FROZEN_PATH): Record<string, FrozenEntry> {
  return (JSON.parse(readFileSync(p, 'utf8')) as { files: Record<string, FrozenEntry> }).files;
}

/** 실측과 얼림 목록을 견준다 — 돌려주는 줄이 비면 통과 */
export function compare(actual: Record<string, number>, frozen: Record<string, FrozenEntry>): string[] {
  const problems: string[] = [];
  for (const [file, n] of Object.entries(actual).sort()) {
    if (file.startsWith(CHAT_PREFIX)) { problems.push(`${file}: 접두 없는 44 바닥 ${n}곳 — 채팅 카드 부품은 \`touch:\` 접두로(마우스에서도 44여야 하면 \`all-pointers-44: <까닭>\` 주석).`); continue; }
    const f = frozen[file];
    if (!f) problems.push(`${file}: 접두 없는 44 바닥 ${n}곳 — 새 자리. \`touch:\` 접두로 쓸 것(마우스에서도 44여야 하면 \`all-pointers-44: <까닭>\` 주석).`);
    else if (n > f.count) problems.push(`${file}: 접두 없는 44 바닥 ${f.count} → ${n}(+${n - f.count}) — 늘었다. \`touch:\` 접두로 쓸 것.`);
    else if (n < f.count) problems.push(`${file}: 접두 없는 44 바닥 ${f.count} → ${n} — 고쳤으면 touch-floor-prefixed-frozen.json에서 개수를 맞출 것(줄기만 하게 못 박는 톱니).`);
  }
  for (const [file, f] of Object.entries(frozen).sort()) {
    if (file.startsWith(CHAT_PREFIX)) problems.push(`${file}: 얼림 목록에 채팅 카드 부품이 올라 있음 — 채팅은 0이어야 함.`);
    if (!f.why || f.why.trim().length < 6) problems.push(`${file}: 얼림 목록 항목에 까닭(why)이 없음.`);
    if (!(file in actual) && !file.startsWith(CHAT_PREFIX)) problems.push(`${file}: 얼림 목록에 있는데 실측 0(고쳤거나 파일이 없어짐) — 목록에서 지울 것.`);
  }
  return problems;
}

function main(): number {
  const actual = measureTree();
  if (process.argv.includes('--print')) { console.log(JSON.stringify(actual, null, 2)); return 0; }
  const frozen = loadFrozen();
  const problems = compare(actual, frozen);
  const total = Object.values(actual).reduce((a, b) => a + b, 0);
  console.log(`[5094] 접두 없는 44 바닥 — 채팅 ${Object.keys(actual).filter((f) => f.startsWith(CHAT_PREFIX)).length}파일 · 얼림 ${Object.keys(frozen).length}파일 · 합 ${total}곳`);
  if (problems.length === 0) { console.log('OK: 누름 44는 touch: 접두로만(얼림 목록 안은 늘지 않음).'); return 0; }
  for (const p of problems) console.error(`❌ ${p}`);
  return 1;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main());
