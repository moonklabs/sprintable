// story 5158 — «AI 냄새» 규칙 하나(impeccable `bounce-easing`): 튕기는 움직임을 제품 소스에 쓰지 않는다. 입력 중 점은 맥박(opacity)으로 말한다.
// 시험 파일 · 스토리는 훑지 않는다. 되돌려 `animate-bounce`가 한 곳이라도 돌아오면 RED.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name === 'node_modules') continue; yield* sources(p); continue; }
    if (!/\.(tsx|ts|css)$/.test(name) || /\.(test|spec|stories)\./.test(name)) continue;
    yield p;
  }
}

describe('튕기는 움직임 0 — 5158', () => {
  it('⭐제품 소스에 animate-bounce · bounce 키프레임이 없다', () => {
    const hits: string[] = [];
    for (const file of sources(SRC)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((l, i) => { if (/animate-bounce|@keyframes\s+\w*bounce/i.test(l)) hits.push(`${relative(SRC, file)}:${i + 1}`); });
    }
    expect(hits).toEqual([]);
  });

  it('입력 중 점은 있고(기능 그대로) 맥박으로 움직인다', () => {
    const src = readFileSync(join(SRC, 'components/chat/chat-view.tsx'), 'utf8');
    expect((src.match(/motion-safe:animate-pulse/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});
