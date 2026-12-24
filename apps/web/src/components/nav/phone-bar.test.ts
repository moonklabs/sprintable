// [SID:5229] The phone's bottom bar is drawn once (phone-bar.tsx). The web's bar (MobileTabBar) and the paired window's bar (paired-chat/screen-bar.tsx) take their look from it: neither may carry a hand-written copy of the frame,
// the cell, the icon size or the lit-cell tone. Revert either file to its own copy and this goes RED.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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
  it('⭐ both bars import the parts, and the parts are what they say (frame · cell · icon)', () => {
    for (const src of [MOBILE_TAB_BAR, SCREEN_BAR]) expect(src).toMatch(/from '(?:\.\/|@\/components\/nav\/)phone-bar'/);
    expect(MOBILE_TAB_BAR).toMatch(/PHONE_BAR_FRAME[\s\S]*PHONE_BAR_CELL[\s\S]*PHONE_BAR_ICON|PHONE_BAR_CELL[\s\S]*PHONE_BAR_FRAME/);
    for (const part of ['PHONE_BAR_FRAME', 'PHONE_BAR_CELL', 'PHONE_BAR_ICON']) { expect(MOBILE_TAB_BAR).toContain(part); expect(SCREEN_BAR).toContain(part); }
    expect(MOBILE_TAB_BAR).toContain('phoneBarCellTone'); expect(SCREEN_BAR).toContain('phoneBarCellTone');
    expect([PHONE_BAR_FRAME, PHONE_BAR_CELL, PHONE_BAR_ICON].join(' ')).toContain('h-[var(--mobile-tab-bar-h)]');
  });
  it('⭐ neither bar carries its own copy of the look (the words of the parts are written in phone-bar.tsx only)', () => {
    for (const word of SHARED) {
      expect(MOBILE_TAB_BAR, `mobile-tab-bar.tsx: ${word}`).not.toContain(word);
      expect(SCREEN_BAR, `screen-bar.tsx: ${word}`).not.toContain(word);
    }
  });
});
