import { describe, expect, it } from 'vitest';
import { changedOldValues, findPins, fragmentsOf } from './find-pinned-old-copy';

describe('find-pinned-old-copy', () => {
  it('바뀐 키의 옛 값만 뽑는다(안 바뀐 키 · 새 키는 아니다)', () => {
    expect(changedOldValues({ a: { x: '옛 글', y: '그대로' } }, { a: { x: '새 글', y: '그대로', z: '새 키' } })).toEqual([{ key: 'a.x', old: '옛 글' }]);
  });

  it('자리표시자로 쪼개 5자 이상 조각만 쓴다', () => {
    expect(fragmentsOf('{count}개 자산 · {size}')).toEqual(['개 자산 ·']);
    expect(fragmentsOf('{a}{b} 네 글')).toEqual([]);
    expect(fragmentsOf('프로젝트 생성에 실패했어요')).toEqual(['프로젝트 생성에 실패했어요']);
    expect(fragmentsOf('{name} 만들기 완료')).toEqual(['만들기 완료']);
  });

  it('옛 글을 글자째 담은 파일을 찾고, 새 글만 있는 파일은 건너뛴다(양성대조)', () => {
    const changes = [{ key: 'onboarding.createProjectFailed', old: '프로젝트 생성에 실패했어요' }];
    const hits = findPins(changes, [
      { file: 'e2e/a.spec.ts', text: "toHaveText(/프로젝트 생성에 실패했어요/)" },
      { file: 'e2e/b.spec.ts', text: "toHaveText(/프로젝트를 만들지 못했어요/)" },
    ]);
    expect(hits).toEqual([{ key: 'onboarding.createProjectFailed', fragment: '프로젝트 생성에 실패했어요', file: 'e2e/a.spec.ts' }]);
  });
});
