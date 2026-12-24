// [SID:5229] The phone's bottom bar is drawn once (phone-bar.tsx). The web's bar (MobileTabBar) and the paired window's bar (paired-chat/screen-bar.tsx) take their look from it: neither may carry a hand-written copy of the frame,
// the cell, the icon size or the lit-cell tone. Revert either file to its own copy and this goes RED.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cn } from '@/lib/utils';
import { PHONE_BAR_CELL, PHONE_BAR_FRAME, PHONE_BAR_ICON, phoneBarCellTone } from './phone-bar';

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const MOBILE_TAB_BAR = read('mobile-tab-bar.tsx');
const SCREEN_BAR = read('../../paired-chat/screen-bar.tsx');
const SHARED = ['min-h-12', 'flex-col items-center justify-center', 'border-border', 'bg-card', 'font-semibold text-primary', 'text-muted-foreground', 'size-ds-icon-lg'];

describe('phone-bar.tsx — the bottom bar is drawn once', () => {
  it('⭐ the lit cell is colour AND weight, the others only the muted colour (never colour alone)', () => {
    expect(phoneBarCellTone(true)).toContain('font-semibold'); expect(phoneBarCellTone(true)).toContain('text-primary');
    expect(phoneBarCellTone(false)).toBe('text-muted-foreground');
  });
  it('⭐ the web\'s bar draws exactly what it drew before the parts were pulled out (the class text, letter for letter)', () => {
    expect(cn(PHONE_BAR_FRAME, 'lg:hidden kbd:hidden')).toBe('flex h-[var(--mobile-tab-bar-h)] shrink-0 border-t border-border bg-card lg:hidden kbd:hidden');
    expect(cn(PHONE_BAR_CELL, phoneBarCellTone(true))).toBe('relative flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 text-ds-body font-semibold text-primary');
    expect(cn(PHONE_BAR_CELL, phoneBarCellTone(false))).toBe('relative flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 text-ds-body text-muted-foreground');
    expect(PHONE_BAR_ICON).toBe('size-ds-icon-lg');
  });
  it('⭐ both bars APPLY the parts in their class expressions (an import alone is not enough)', () => {
    expect(MOBILE_TAB_BAR).toMatch(/className=\{cn\(PHONE_BAR_FRAME,/);
    expect(MOBILE_TAB_BAR).toMatch(/className=\{cn\(PHONE_BAR_CELL, phoneBarCellTone\(active\)\)\}/);
    expect(MOBILE_TAB_BAR).toMatch(/<Icon className=\{PHONE_BAR_ICON\} \/>/);
    expect(SCREEN_BAR).toMatch(/className=\{cn\(PHONE_BAR_FRAME,/);
    expect(SCREEN_BAR).toMatch(/className=\{cn\(PHONE_BAR_CELL, phoneBarCellTone\(screen\.id === active\)\)\}/);
    expect(SCREEN_BAR).toMatch(/<Icon className=\{PHONE_BAR_ICON\} \/>/);
    expect(PHONE_BAR_FRAME).toContain('h-[var(--mobile-tab-bar-h)]');
  });
  it('⭐ neither bar carries its own copy of the look (the words of the parts are written in phone-bar.tsx only)', () => {
    for (const word of SHARED) {
      expect(MOBILE_TAB_BAR, `mobile-tab-bar.tsx: ${word}`).not.toContain(word);
      expect(SCREEN_BAR, `screen-bar.tsx: ${word}`).not.toContain(word);
    }
  });
});
