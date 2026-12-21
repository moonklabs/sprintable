/**
 * story #5165 AC4 — `messages/ko.json` 사용자 문구 값에 «팀 안에서만 쓰는 말»이 새로 들어오는 것을 막는다.
 *
 * 배경: 화면 글에 지어낸 말(자산 · 봉인 해시 · 납품 신호 · 관측 저하 · 자기보고 …)이 섞여 있어 처음 보는 사람이
 * 읽지 못했다. 5165가 그 자리를 Notion · Slack · Linear · 토스에서 사람들이 실제로 보는 말로 바꿨다 — 이 가드는
 * «바꾼 말이 다시 돌아오는 것»과 «같은 부류 후보가 새로 들어오는 것»을 CI에서 빨갛게 만든다.
 *
 * 판정은 값(value)만이다 — 키 이름 · 주석은 대상이 아니다(화면에 뜨는 것은 값뿐 · 같은 구조의
 * `verify-no-agent-tone-korean-ui-text.ts`와 한 짝: 값만 판정 · 재귀 walk · file+key+match 예외).
 *
 * 예외(TEAM_WORD_EXCEPTIONS)는 key + match + reason + addedBy를 모두 채워야 한다. 사유 없는 예외 금지.
 * 예외는 «can-only-shrink»: 예외가 가리키는 값에서 그 낱말이 사라지면(stale) 시험이 빨개져 목록에서 지우게 한다.
 *
 * 후보를 더하려면 TEAM_WORDS에 한 줄(패턴 · 왜 · 대신 쓸 말)을 더하고 ko.json이 깨끗한지 본다 — 깨끗하지 않으면 값을 고치거나
 * 예외로 등록한다(예외는 PO가 읽는다).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MESSAGES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../messages');
const LOCALE_FILES = ['ko.json'];

export interface TeamWord {
  /** 사람이 읽는 이름(출력용). */
  label: string;
  pattern: RegExp;
  /** 대신 쓸 말 · 근거 한 줄. */
  instead: string;
}

// ⛔ g 플래그 없이 둔다 — 한 값에서 같은 낱말이 여러 번 나와도 한 번만 보고하고, lastIndex 상태가 샐 일이 없다.
export const TEAM_WORDS: TeamWord[] = [
  { label: '자산', pattern: /자산/, instead: '«파일» — 올려 둔 것은 파일이다(5165 ⑥).' },
  { label: '봉인', pattern: /봉인/, instead: '«본문 확인값» · «승인한 …» — 암호 도장 비유는 화면 말이 아니다(5165 ⑤⑦).' },
  { label: '납품', pattern: /납품/, instead: '«수정 없이 통과» · «CI · 자동 확인» — 카드가 세는 것을 그대로 이름으로(5165 ⑦).' },
  { label: '관측 저하·관측 정보', pattern: /관측 (저하|정보)/, instead: '«상태 일부 못 읽음» · «상태 정보가 없어요»(5165 ⑦).' },
  { label: '자기보고', pattern: /자기보고/, instead: '«에이전트 보고 · 미확인»(5165 ⑦).' },
  { label: '게이트', pattern: /게이트/, instead: '사람이 결정하는 자리는 «결재». 자동 통과·차단 검사만 «게이트»를 쓰고 예외로 등록한다(5165 ⑤).' },
  { label: '팀에 넣다·빼다', pattern: /팀에서? ?(넣|빼|뺀|뺐|들어)/, instead: '«프로젝트에 추가 · 제거»(5165 ④).' },
  { label: '머지', pattern: /(?<!나)머지(?!않)/, instead: '«병합» — 한 화면에 둘이 섞이지 않게(5165 ⑦). «나머지»는 해당 없다.' },
  { label: '출퇴근', pattern: /출퇴근|출근|퇴근/, instead: '에이전트에게 출퇴근은 없다 — 무슨 일인지 풀어 쓴다(5165 ④).' },
  // story 5188 D1 (PO 12-11): 같은 뜻에 macOS · GitHub · VS Code 한국어판이 쓰는 말, 없으면 처음 보는 사람이 바로 아는 말.
  { label: '손 필요', pattern: /손(?:이)? ?필요/, instead: '사람이 보고 정할 때는 «확인 필요» · «확인이 필요한 일», 빈 칸을 채울 때는 «입력 필요» · «입력이 필요한 N개» — 한 문장 안 동사가 하나가 되게. 사람의 손은 은유다(5188 D1).' },
  { label: '독(Dock)', pattern: /(?<![가-힣])독 (아이콘|배지)/, instead: '«Dock» — macOS 한국어판도 «Dock»(5188 D1).' },
  { label: '띠(막대)', pattern: /(?<![가-힣])띠(?:으로|이|은|을|를|과|와|의|도|에|만)?(?![가-힣])/, instead: '«막대» — macOS의 메뉴 막대 · 상태 막대와 같은 말(5188 D1).' },
  { label: '작업 공간', pattern: /작업 ?공간/, instead: '«워크스페이스» — 웹 · Slack · Notion이 쓰는 말(5188 D1).' },
];

export interface TeamWordException {
  file: string;
  key: string;
  /** TeamWord.label */
  match: string;
  reason: string;
  addedBy: string;
}

// 5165 ⑤(PO 12-08): 자동 통과·차단 검사는 «게이트»를 그대로 쓴다 — 사람이 결정하는 자리만 «결재».
const AUTO_CHECK = '자동 통과·차단 검사를 가리키는 말이라 «게이트» 유지(PO 12-08 · 5165 ⑤)';
export const TEAM_WORD_EXCEPTIONS: TeamWordException[] = [
  { file: 'ko.json', key: 'dashboard.ccGateGeneric', match: '게이트', reason: '알 수 없는 종류의 일반 라벨 — ' + AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'board.trustLockedDropHint', match: '게이트', reason: AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'settings.workflowPoliciesDescription', match: '게이트', reason: AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'settings.simAxisGates', match: '게이트', reason: AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'eventCard.gateVerdictHeader', match: '게이트', reason: AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'gateConfig.title', match: '게이트', reason: '설정 화면 이름 — ' + AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'gateConfig.titleOrg', match: '게이트', reason: '설정 화면 이름 — ' + AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'cage.lineGrandfathered', match: '게이트', reason: AUTO_CHECK, addedBy: '유나' },
  { file: 'ko.json', key: 'recipePreset.systemGateVerdictName', match: '게이트', reason: AUTO_CHECK, addedBy: '유나' },
];

function isExempt(file: string, key: string, label: string): boolean {
  return TEAM_WORD_EXCEPTIONS.some((e) => e.file === file && e.key === key && e.match === label);
}

export interface TeamWordFinding {
  file: string;
  key: string;
  matches: string[];
  value: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function findTeamWordsInMessages(root: Record<string, unknown>, filename: string): TeamWordFinding[] {
  const findings: TeamWordFinding[] = [];
  function walk(node: unknown, prefix: string): void {
    if (isPlainObject(node)) {
      for (const [k, v] of Object.entries(node)) walk(v, prefix ? `${prefix}.${k}` : k);
      return;
    }
    if (typeof node !== 'string') return;
    const matches = TEAM_WORDS.filter((w) => w.pattern.test(node) && !isExempt(filename, prefix, w.label)).map((w) => w.label);
    if (matches.length > 0) findings.push({ file: filename, key: prefix, matches, value: node });
  }
  walk(root, '');
  return findings;
}

/** 예외가 가리키는 값에 그 낱말이 아직 있는지 — 없으면 stale(목록에서 지운다). */
export function findStaleExceptions(root: Record<string, unknown>, filename: string): TeamWordException[] {
  return TEAM_WORD_EXCEPTIONS.filter((e) => {
    if (e.file !== filename) return false;
    let node: unknown = root;
    for (const part of e.key.split('.')) node = isPlainObject(node) ? node[part] : undefined;
    const word = TEAM_WORDS.find((w) => w.label === e.match);
    return !(typeof node === 'string' && word !== undefined && word.pattern.test(node));
  });
}

export function scanLocaleFile(filePath: string, filename: string): TeamWordFinding[] {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  return findTeamWordsInMessages(parsed, filename);
}

function main(): void {
  const all: TeamWordFinding[] = [];
  const stale: TeamWordException[] = [];
  for (const filename of LOCALE_FILES) {
    const filePath = path.join(MESSAGES_DIR, filename);
    all.push(...scanLocaleFile(filePath, filename));
    stale.push(...findStaleExceptions(JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>, filename));
  }
  if (all.length > 0 || stale.length > 0) {
    if (all.length > 0) {
      console.log(`❌ 사용자 문구 값에 팀 안에서만 쓰는 말 ${all.length}건 발견:`);
      for (const f of all) {
        console.log(`  - ${f.file} :: "${f.key}" [${f.matches.join(', ')}] → ${JSON.stringify(f.value)}`);
        for (const label of f.matches) console.log(`      ${label} → ${TEAM_WORDS.find((w) => w.label === label)?.instead}`);
      }
      console.log('\n→ 사람들이 Notion · Slack · Linear · 토스에서 실제로 보는 말로 바꿔라. 정말 그 낱말이어야 하면 TEAM_WORD_EXCEPTIONS에 key · match · reason · addedBy를 모두 채워 등록한다(PO가 읽는다).');
    }
    if (stale.length > 0) {
      console.log(`❌ 값에서 이미 사라진 예외 ${stale.length}건 — TEAM_WORD_EXCEPTIONS에서 지워라(can-only-shrink):`);
      for (const e of stale) console.log(`  - ${e.file} :: "${e.key}" [${e.match}]`);
    }
    process.exit(1);
  }
  console.log(`OK: ${LOCALE_FILES.join(', ')} 사용자 문구 값에 새 팀말 0건(예외 ${TEAM_WORD_EXCEPTIONS.length}건은 key · 사유와 함께 등록됨)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
