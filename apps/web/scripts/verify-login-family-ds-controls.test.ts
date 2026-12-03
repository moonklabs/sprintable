// story 5103 — the login-family guard: a hand-built press height (`py-3` + `font-medium`/`bg-brand`) or a `ui/input` import in a login-family file is RED; a reason comment lets a deliberate place through;
// the real tree is clean and every listed file exists.
import { describe, expect, it } from 'vitest';
import { FAMILY_FILES, check, findHits } from './verify-login-family-ds-controls';

const bad = (src: string) => findHits(src).filter((h) => !h.ok).length;

describe('verify-login-family-ds-controls — the two forbidden forms', () => {
  it.each([
    ['a hand button with py-3 + font-medium', '<button className="flex w-full items-center justify-center rounded-lg bg-brand px-4 py-3 text-sm font-medium text-brand-foreground">x</button>'],
    ['py-3 + bg-brand without font-medium', 'const a = "rounded-lg bg-brand px-4 py-3";'],
    ['a template literal', 'const a = `inline-flex py-3 font-medium ${x}`;'],
    ['the OLD invite/accept page button (py-2 with a bg-primary fill)', 'const a = "inline-block rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground";'],
    ['py-2.5 with a brand fill', 'const a = "rounded-lg bg-brand px-4 py-2.5";'],
    ['class pieces in one clsx() call', "const a = clsx('flex py-3', 'text-sm', 'font-medium');"],
    ['class pieces in one twMerge() call', "const a = twMerge('py-3 font-medium', 'text-sm');"],
    ['a template literal with a substitution inside className', '<a className={`flex py-3 ${x} font-medium`}>x</a>'],
    ['a ui/input import', "import { Input } from '@/components/ui/input';"],
    ['bg-primary hand button (the invite/accept page form)', 'const a = "inline-block rounded-lg bg-primary px-4 py-3 text-sm font-medium";'],
    ['class pieces in one cn() call', "const a = cn('flex py-3', 'text-sm', cond && 'font-medium', 'bg-brand');"],
    ['class pieces in one className attribute', '<button className={cond ? \'py-3 text-sm\' : \'font-medium bg-brand\'}>x</button>'],
  ])('%s is RED', (_n, src) => { expect(bad(src)).toBe(1); });

  it.each([
    ['py-3 alone (a panel · an alert box)', 'const a = "rounded-lg border bg-muted px-4 py-3 text-sm";'],
    ['py-2 without a fill (the invite tabs: px-3 py-2 font-medium)', 'const a = "relative -mb-px px-3 py-2 text-sm font-medium";'],
    ['a fill without a vertical padding step', 'const a = "rounded-lg bg-brand px-4";'],
    ['font-medium alone (a text link)', 'const a = "font-medium text-brand-text";'],
    ['two unrelated class lists in different elements', '<><div className="py-3">a</div><div className="font-medium bg-brand">b</div></>'],
    ['a prefixed py-3 (not the base height)', 'const a = "lg:py-3 font-medium";'],
    ['the ds Input import', "import { Input } from '@/components/ds/input';"],
    ['the ds Button import', "import { Button } from '@/components/ds/button';"],
    ['a comment that mentions the words', '// py-3 font-medium bg-brand @/components/ui/input\nexport const a = 1;'],
  ])('%s is fine', (_n, src) => { expect(bad(src)).toBe(0); });

  it('a reason comment («login-family-allow: <reason>») on the line or two above lets a deliberate place through; a short reason does not', () => {
    expect(bad('// login-family-allow: a printed receipt row, not a press\nconst a = "py-3 font-medium";')).toBe(0);
    expect(bad("// login-family-allow: legacy field\nimport { Input } from '@/components/ui/input';")).toBe(0);
    expect(bad('// login-family-allow: x\nconst a = "py-3 font-medium";')).toBe(1);
    expect(bad('// login-family-allow: a printed receipt row, not a press\n\n\n\nconst a = "py-3 font-medium";')).toBe(1);
  });
});

describe('verify-login-family-ds-controls — the real tree', () => {
  it('lists 13 files (the invite/accept server page and the MFA screen too) and every one exists and is clean', () => {
    expect(FAMILY_FILES.length).toBeGreaterThanOrEqual(13);
    expect(FAMILY_FILES).toContain('app/invite/accept/page.tsx');
    expect(FAMILY_FILES).toContain('app/mfa/mfa-client.tsx');
    expect(check()).toEqual([]);
  });
  it('a missing listed file is reported (a rename must not turn the guard into a silent pass)', () => {
    const p = check(['app/login/page.tsx', 'app/does-not-exist/page.tsx']);
    expect(p.length).toBe(1);
    expect(p[0]).toMatch(/does-not-exist.*파일이 없다/);
  });
});
