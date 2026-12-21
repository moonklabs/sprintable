// story 5173 piece 7: the Mac app is a file the person downloads (a dmg) — every place that offers it says «Mac 앱 다운로드»
// (the loanword Korean apps use), never the coined «받기». The English pair stays «Get the Mac app». The phone app's own «폰 앱 받기» is a different
// thing (an app store button) and is not this word.
import { describe, expect, it } from 'vitest';
import ko from '../../messages/ko.json';
import en from '../../messages/en.json';

type Tree = { [key: string]: Tree | string };
const PLACES = ['nav.switcherMacActionNone', 'login.macAppGet', 'onboarding.first.macCta', 'chats.agentWakeAppLink'];
const at = (tree: Tree, path: string): Tree | string | undefined => path.split('.').reduce<Tree | string | undefined>((node, key) => (typeof node === 'object' ? node[key] : undefined), tree);
const leaves = (node: Tree | string, out: string[] = []): string[] => {
  if (typeof node === 'string') out.push(node);
  else for (const child of Object.values(node)) leaves(child, out);
  return out;
};

describe('story 5173 — the Mac app download word', () => {
  it.each(PLACES)('%s says «Mac 앱 다운로드» in Korean and keeps «Get the Mac app» in English', (path) => {
    expect(at(ko as Tree, path)).toBe('Mac 앱 다운로드');
    expect(at(en as Tree, path)).toBe('Get the Mac app');
  });

  it('no Korean line offers the Mac app with the old word «Mac 앱 받기»', () => {
    expect(leaves(ko as Tree).filter((line) => line.includes('Mac 앱 받기'))).toEqual([]);
  });
});
