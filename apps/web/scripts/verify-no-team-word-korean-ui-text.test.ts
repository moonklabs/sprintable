import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TEAM_WORDS,
  TEAM_WORD_EXCEPTIONS,
  findStaleExceptions,
  findTeamWordsInMessages,
  scanLocaleFile,
} from './verify-no-team-word-korean-ui-text';

const messagesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../messages');
const koPath = path.join(messagesDir, 'ko.json');

describe('findTeamWordsInMessages — 순수 판정 함수', () => {
  it('값에 섞인 팀말을 키 경로와 함께 잡는다', () => {
    expect(findTeamWordsInMessages({ a: { b: '{count}개 자산 · {size}' } }, 'f.json')).toEqual([
      { file: 'f.json', key: 'a.b', matches: ['자산'], value: '{count}개 자산 · {size}' },
    ]);
  });

  it('한 값에 여러 팀말이 있으면 한 줄로 모아 보고한다', () => {
    const f = findTeamWordsInMessages({ a: '봉인 해시 · 납품 신호' }, 'f.json');
    expect(f).toHaveLength(1);
    expect(f[0]!.matches.sort()).toEqual(['납품', '봉인'].sort());
  });

  it('«나머지»는 «머지»가 아니다(과잉 탐지 없음) — 진짜 «머지»는 잡는다', () => {
    expect(findTeamWordsInMessages({ a: '나머지 3건 보기' }, 'f.json')).toEqual([]);
    expect(findTeamWordsInMessages({ a: '머지 준비' }, 'f.json')).toHaveLength(1);
    expect(findTeamWordsInMessages({ a: '머지않아 끝나요' }, 'f.json')).toEqual([]); // «머지않아» = 곧
  });

  it('5188 D1: 손 필요 계열 · 독 · 띠 · 작업 공간을 잡고, 고친 말은 잡지 않는다', () => {
    for (const bad of ['내 손이 필요해요', '손 필요 · 2', '사람 손이 필요한 일', '독 아이콘에 보기', '독 배지', '앱 띠 [폰 페어링]', '혼자 쓰는 작업 공간', '데스크톱 앱 아래쪽 띠의 [폰 페어링]']) expect(findTeamWordsInMessages({ a: bad }, 'f.json'), bad).toHaveLength(1);
    for (const fine of ['확인이 필요해요', '확인 필요 · 2', 'Dock 아이콘에 보기', '앱 아래 막대의 [폰 페어링]', '혼자 쓰는 워크스페이스', '단독 실행', '독립 작업', '손쉽게 바꿔요', '내 손으로 직접 해요', '내 손가락 모양', '사람 손바닥 모양', '띠동갑 이야기']) expect(findTeamWordsInMessages({ a: fine }, 'f.json'), fine).toEqual([]);
  });

  it('키 이름은 보지 않는다 — 값만 판정한다', () => {
    expect(findTeamWordsInMessages({ assetListTitle: '파일 목록' }, 'f.json')).toEqual([]);
  });

  it('중첩 객체를 끝까지 훑는다', () => {
    expect(findTeamWordsInMessages({ a: { b: { c: '이 에이전트는 자기보고만 했어요' } } }, 'f.json')[0]?.key).toBe('a.b.c');
  });
});

describe('TEAM_WORD_EXCEPTIONS — 사유 없는 예외 금지', () => {
  it('모든 예외가 file · key · match · reason · addedBy를 채웠고 match는 실제 후보 이름이다', () => {
    expect(TEAM_WORD_EXCEPTIONS.length).toBeGreaterThan(0);
    const labels = new Set(TEAM_WORDS.map((w) => w.label));
    for (const e of TEAM_WORD_EXCEPTIONS) {
      expect(e.file).toBeTruthy();
      expect(e.key).toBeTruthy();
      expect(e.reason.length).toBeGreaterThan(10);
      expect(e.addedBy).toBeTruthy();
      expect(labels.has(e.match), `${e.key}: match «${e.match}»가 후보 목록에 없다`).toBe(true);
    }
  });

  it('등록된 예외는 file · key · match가 모두 맞을 때만 건너뛴다', () => {
    const e = TEAM_WORD_EXCEPTIONS[0]!;
    const root: Record<string, unknown> = {};
    let cur = root;
    const parts = e.key.split('.');
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = '게이트';
      else cur = (cur[p] = {}) as Record<string, unknown>;
    });
    expect(findTeamWordsInMessages(root, e.file)).toEqual([]);
    expect(findTeamWordsInMessages(root, 'other.json')).toHaveLength(1);
  });
});

// 되돌리면 RED — 5165가 바꾼 말을 옛 말로 되돌린 값을 넣으면 가드가 빨개져야 한다(가드가 «실패할 수 있음»을 고정).
describe('AC4 — 5165가 바꾼 말을 되돌리면 빨개진다(양성대조)', () => {
  const REVERTS: Array<[string, string]> = [
    ['storage.summary', '{count}개 자산 · {size}'],
    ['cage.recipeApprovalSealedHashLabel', '봉인 해시'],
    ['cage.deliverySignalLabel', '납품 신호'],
    ['cage.lineEngineDegraded', '관측 저하'],
    ['cage.selfReportTag', '자기보고'],
    ['board.trustMergeReady', '머지 준비'],
    ['cage.gateRejectTitle', '게이트 반려'],
    ['desktop.setup.putOnTeamFailed', '이 컴퓨터를 프로젝트 팀에 넣지 못했어요'],
    ['glance.exceptionActionRelay', '출퇴근 · 기록 키 전달'],
  ];
  for (const [key, value] of REVERTS) {
    it(`${key} = «${value}» → 잡는다`, () => {
      const [ns, leaf] = [key.slice(0, key.lastIndexOf('.')), key.slice(key.lastIndexOf('.') + 1)];
      const root: Record<string, unknown> = {};
      let cur = root;
      for (const p of ns.split('.')) cur = (cur[p] = {}) as Record<string, unknown>;
      cur[leaf] = value;
      expect(findTeamWordsInMessages(root, 'ko.json').length).toBeGreaterThan(0);
    });
  }
});

describe('실 ko.json — 새 팀말 0건 · stale 예외 0건', () => {
  it('ko.json 값에 예외 밖 팀말이 없다', () => {
    expect(scanLocaleFile(koPath, 'ko.json')).toEqual([]);
  });

  it('예외가 가리키는 값에서 그 낱말이 사라지면(stale) 빨개진다 — 지금은 0건', () => {
    const ko = JSON.parse(readFileSync(koPath, 'utf8')) as Record<string, unknown>;
    expect(findStaleExceptions(ko, 'ko.json')).toEqual([]);
  });

  it('stale 판정은 실제로 잡는다(양성대조) — 값에 낱말이 없는 예외는 stale', () => {
    const e = TEAM_WORD_EXCEPTIONS[0]!;
    const root: Record<string, unknown> = {};
    let cur = root;
    const parts = e.key.split('.');
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = '결재';
      else cur = (cur[p] = {}) as Record<string, unknown>;
    });
    expect(findStaleExceptions(root, e.file)).toContainEqual(e);
  });
});
