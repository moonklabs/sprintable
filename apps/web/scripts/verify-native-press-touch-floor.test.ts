// story 5109 — the native-press guard: a hand-built native press element (button · a · role=… · onClick div · checkbox) with no phone 44 floor is RED; a floor word, a reason comment, a `Button asChild` parent
// or a `touch:after:` stretch lets it through; the frozen list ratchets (up = RED · down = RED); the real tree equals the frozen list.
import { describe, expect, it } from 'vitest';
import { compare, findHits, loadFrozen, measureTree } from './verify-native-press-touch-floor';

const bad = (src: string) => findHits(src).filter((h) => h.ok === null).length;

describe('verify-native-press-touch-floor — what is a bare native press', () => {
  it.each([
    ['a hand button with a tiny size', '<button type="button" className="flex size-7 items-center justify-center">x</button>'],
    ['a button with no class at all', '<button type="button" onClick={go}>x</button>'],
    ['a plain link', '<a href="/x" className="text-sm underline">x</a>'],
    ['a next/link', '<Link href="/x" className="block">x</Link>'],
    ['a role=button div', '<div role="button" tabIndex={0} className="flex h-8">x</div>'],
    ['a role=checkbox span', '<span role="checkbox" aria-checked={on} className="inline-flex size-4">x</span>'],
    ['a role=switch button', '<button role="switch" className="relative h-[22px] w-[38px]">x</button>'],
    ['an onClick div', '<div onClick={pick} className="cursor-pointer px-2 py-1">x</div>'],
    ['a checkbox input', '<input type="checkbox" className="size-4" />'],
    ['a summary with onClick', '<summary onClick={x} className="px-3 py-2">x</summary>'],
    ['a mouse-only floor prefix (sm:) is no phone floor', '<button className="sm:min-h-ds-touch h-6">x</button>'],
    ['a base h-10 (40 · not a 44 floor)', '<button className="h-10 px-3">x</button>'],
    ['touch:py-2.5 is NOT a floor word (padding does not make 44 on every element)', '<div role="button" className="touch:py-2.5">x</div>'],
    ['touch:py-3 on a button', '<button className="touch:py-3">x</button>'],
    ['an after: stretch WITHOUT the touch: prefix is no phone floor', '<a href="/x" className="after:absolute after:-inset-3">x</a>'],
    ['class pieces that carry no floor word', "<button className={cn('flex size-6', cond && 'rounded')}>x</button>"],
  ])('%s is RED', (_n, src) => { expect(bad(src)).toBe(1); });

  it.each([
    ['touch:min-h-ds-touch', '<button className="h-6 touch:min-h-ds-touch touch:min-w-ds-touch">x</button>'],
    ['touch:size-ds-touch', '<button className="flex h-5 w-5 touch:size-ds-touch">x</button>'],
    ['touch:min-h-11', '<a href="/x" className="touch:min-h-11 touch:inline-flex">x</a>'],
    ['touch:h-11', '<button className="h-7 touch:h-11">x</button>'],
    ['a stretched ::after hit (touch:after:absolute)', '<a href="/x" className="block hover:underline touch:after:absolute touch:after:-inset-3">x</a>'],
    ['a fixed 44 box (all pointers)', '<button className="size-11">x</button>'],
    ['min-h-11 (all pointers)', '<button className="min-h-11 px-3">x</button>'],
    ['the floor inside a cn() piece', "<button className={cn('flex h-6', active && 'bg-x', 'touch:min-h-ds-touch')}>x</button>"],
    ['the floor inside a template literal with a substitution', '<button className={`flex h-6 touch:min-h-ds-touch ${x}`}>x</button>'],
    ['a div with no onClick and no role', '<div className="h-5 w-5">x</div>'],
    ['a plain input (not a checkbox)', '<input type="text" className="h-8" />'],
    ['the words in a comment', '// <button className="size-6">x</button>\nexport const a = 1;'],
  ])('%s is fine', (_n, src) => { expect(bad(src)).toBe(0); });

  it('a Button asChild parent gives the floor to its direct child; a Button WITHOUT asChild does not', () => {
    expect(bad('<Button asChild variant="outline"><a href="/x">x</a></Button>')).toBe(0);
    expect(bad('<Button asChild><button className="h-5">x</button></Button>')).toBe(0);
    expect(bad('<Button variant="outline"><a href="/x">x</a></Button>')).toBe(1);
    expect(bad('<div><a href="/x">x</a></div>')).toBe(1);
  });

  it('an element inside a render={<… />} prop (a menu item supplies the shell and the floor) is not a stand-alone press; the same element outside it is', () => {
    expect(bad('<DropdownMenuItem render={<Link href="/x">x</Link>} />')).toBe(0);
    expect(bad('<DropdownMenuTrigger render={<button type="button" className="size-7">x</button>}>x</DropdownMenuTrigger>')).toBe(0);
    expect(bad('<DropdownMenuItem><Link href="/x">x</Link></DropdownMenuItem>')).toBe(1);
  });

  it('a reason comment («native-press-allow: <reason>») on the line or two above lets a deliberate place through; a short reason or a far one does not', () => {
    expect(bad('// native-press-allow: an inline link inside a paragraph, not a stand-alone press\n<a href="/x" className="underline">x</a>')).toBe(0);
    expect(bad('{/* native-press-allow: the whole row is the press (a 56 px cell) */}\n<div onClick={x} className="py-4">x</div>')).toBe(0);
    expect(bad('// native-press-allow: x\n<a href="/x">x</a>')).toBe(1);
    expect(bad('// native-press-allow: an inline link inside a paragraph, not a stand-alone press\n\n\n\n<a href="/x">x</a>')).toBe(1);
  });

  it('counts each element once and reports its line', () => {
    const hits = findHits('<div>\n  <button className="size-6">a</button>\n  <a href="/x">b</a>\n</div>');
    expect(hits.map((h) => `${h.line}:${h.what}:${h.ok}`)).toEqual(['2:button:null', '3:link:null']);
  });
});

describe('verify-native-press-touch-floor — a raw checkbox / radio inside a floored <label> (story 5114)', () => {
  it('inside a <label> whose className has a phone floor word: floored (the label row is the hand)', () => {
    expect(bad('<label className="flex items-center gap-2 text-sm touch:min-h-ds-touch"><input type="checkbox" className="size-4" /> x</label>')).toBe(0);
    expect(bad('<label className="flex gap-2 touch:min-h-11"><input type="radio" name="a" /> x</label>')).toBe(0);
    expect(findHits('<label className="touch:min-h-ds-touch"><input type="checkbox" /></label>').map((h) => h.ok)).toEqual(['label-floor']);
  });
  it('inside a <label> WITHOUT a floor word: still bare', () => {
    expect(bad('<label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" /> x</label>')).toBe(1);
  });
  it('with no <label> at all: still bare', () => {
    expect(bad('<div><input type="checkbox" className="size-4" /></div>')).toBe(1);
  });
  it('the floor word on ANOTHER element (not the wrapping label) does not count', () => {
    expect(bad('<div className="touch:min-h-ds-touch"><label className="flex gap-2"><input type="checkbox" /> x</label></div>')).toBe(1);
    expect(bad('<label className="flex gap-2"><span className="touch:min-h-ds-touch"><input type="radio" name="a" /></span> x</label>')).toBe(1);
  });
  it('only the NEAREST label counts (a floored outer label does not floor an input in a bare inner label)', () => {
    expect(bad('<label className="touch:min-h-ds-touch"><label className="flex"><input type="checkbox" /></label></label>')).toBe(1);
  });
  it('a button inside a floored label is NOT floored by it (the rule is for checkbox / radio inputs only)', () => {
    expect(bad('<label className="touch:min-h-ds-touch"><button type="button" className="size-6">x</button></label>')).toBe(1);
  });
});

describe('verify-native-press-touch-floor — the frozen list ratchets', () => {
  const frozen = { 'src/a.tsx': { count: 3, why: 'census freeze (5109)' }, 'src/b.tsx': { count: 1, why: 'census freeze (5109)' } };
  it('equal = pass', () => { expect(compare({ 'src/a.tsx': 3, 'src/b.tsx': 1 }, frozen)).toEqual([]); });
  it('a new file with bare presses is RED', () => { expect(compare({ 'src/a.tsx': 3, 'src/b.tsx': 1, 'src/new.tsx': 1 }, frozen).join('\n')).toMatch(/new\.tsx: .*새 자리/); });
  it('a bigger count is RED', () => { expect(compare({ 'src/a.tsx': 4, 'src/b.tsx': 1 }, frozen).join('\n')).toMatch(/a\.tsx: .*3 → 4/); });
  it('a smaller count is RED too (the ratchet only goes down — adjust the list)', () => { expect(compare({ 'src/a.tsx': 2, 'src/b.tsx': 1 }, frozen).join('\n')).toMatch(/a\.tsx: .*3 → 2/); });
  it('a listed file with nothing bare left is RED (remove it from the list)', () => { expect(compare({ 'src/a.tsx': 3 }, frozen).join('\n')).toMatch(/b\.tsx: .*실측 0/); });
  it('a frozen entry without a reason is RED', () => { expect(compare({ 'src/a.tsx': 3 }, { 'src/a.tsx': { count: 3, why: '' } }).join('\n')).toMatch(/까닭/); });
});

describe('verify-native-press-touch-floor — the real tree', () => {
  it('equals the frozen list (so a new bare native press anywhere in src is RED)', () => {
    const actual = measureTree();
    expect(compare(actual, loadFrozen())).toEqual([]);
    expect(Object.keys(actual).length).toBeGreaterThan(100); // the freeze is the census, not an empty list
  });
  it('the 5109 ⓒ fix is in: the kanban column header buttons carry a phone floor (nothing of them is left in the frozen count beyond the other natives)', () => {
    const frozen = loadFrozen();
    const col = frozen['src/components/kanban/kanban-column.tsx'];
    // before the fix the column had the 4 header buttons PLUS the other natives; the header's four `h-5 w-5` buttons are not bare any more
    expect(col === undefined || col.count < 10).toBe(true);
  });
});
