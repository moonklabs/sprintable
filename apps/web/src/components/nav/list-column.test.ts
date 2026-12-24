// [SID:5228] The shell's list column frame is drawn once (list-column.ts). The main window's sidebar (app-sidebar.tsx) and the paired window's wide menu (paired-chat/wide-menu.tsx) take the frame from it:
// neither may carry a hand-written copy. Revert either file to its own words and this goes RED.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cn } from '@/lib/utils';
import { LIST_COLUMN_CONTENT, LIST_COLUMN_FRAME, LIST_COLUMN_GROUP, LIST_COLUMN_MENU } from './list-column';

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const APP_SIDEBAR = read('app-sidebar.tsx');
const WIDE_MENU = read('../../paired-chat/wide-menu.tsx');

describe('list-column.ts — the list column\'s frame is drawn once', () => {
  it('⭐ the main window\'s sidebar draws exactly what it drew before the parts were pulled out (the class text, letter for letter)', () => {
    expect(LIST_COLUMN_FRAME).toBe('data-[side=left]:left-14 data-[side=left]:group-data-[collapsible=offcanvas]:left-[calc(3.5rem-var(--sidebar-width))]');
    expect(LIST_COLUMN_CONTENT).toBe('scrollbar-visible');
    expect(LIST_COLUMN_GROUP).toBe('p-0');
    expect(LIST_COLUMN_MENU).toBe('gap-1');
  });
  it('⭐ the paired window\'s column adds only what is its own (the top padding of a column with no header) to the shared content class', () => {
    expect(cn(LIST_COLUMN_CONTENT, 'pt-3')).toBe('scrollbar-visible pt-3');
  });
  it('⭐ both columns APPLY the parts where they draw the frame (an import alone is not enough)', () => {
    for (const [name, src] of [['app-sidebar.tsx', APP_SIDEBAR], ['wide-menu.tsx', WIDE_MENU]] as const) {
      expect(src, name).toMatch(/className=\{LIST_COLUMN_FRAME\}/);
      expect(src, name).toMatch(/<SidebarContent className=\{(cn\()?LIST_COLUMN_CONTENT[,}]/);
      expect(src, name).toMatch(/<SidebarGroup className=\{LIST_COLUMN_GROUP\}>/);
      expect(src, name).toMatch(/<SidebarMenu className=\{LIST_COLUMN_MENU\}/);
    }
  });
  it('⭐ neither column carries its own copy of the frame (the words are written in list-column.ts only)', () => {
    for (const word of ['data-[side=left]:left-14', 'left-[calc(3.5rem-var(--sidebar-width))]', 'className="scrollbar-visible', 'className="p-0"', 'className="gap-1"']) {
      expect(APP_SIDEBAR, `app-sidebar.tsx: ${word}`).not.toContain(word);
      expect(WIDE_MENU, `wide-menu.tsx: ${word}`).not.toContain(word);
    }
  });
});
