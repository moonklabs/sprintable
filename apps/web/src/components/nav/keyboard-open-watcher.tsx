'use client';

import { useEffect } from 'react';
import { watchKeyboardOpen } from '@/lib/keyboard-open';

/** story 5148: sets `<html data-keyboard-open>` while the soft keyboard is up (lib/keyboard-open.ts) — the CSS variant `kbd:` folds what a typing person does not need. Draws nothing. */
export function KeyboardOpenWatcher() {
  useEffect(() => watchKeyboardOpen(window, document, (open) => {
    const root = document.documentElement;
    if (open) root.setAttribute('data-keyboard-open', ''); else root.removeAttribute('data-keyboard-open');
  }), []);
  return null;
}
