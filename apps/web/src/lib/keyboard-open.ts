// story 5148 (선생님 12-04 14:08Z · 폰 · 에이전트 DM): with the soft keyboard up the room's reading column was ~200 of ~890 px — the bars below and above it stayed at full height.
// ONE place says «the keyboard is up» (`<html data-keyboard-open>`), and the CSS folds what the typing person does not need (the tab bar · the strip's notes · the composer's tool row) — it is back when the keyboard goes.
//
// «Up» = a text field has the focus AND the visible height is under 80% of the height the page had at rest. Both halves matter: the height alone also drops for a rotated phone · a split screen · the browser's own bar;
// the focus alone is a desktop's every click. The visible height is the SMALLER of the layout viewport's (a WebView that resizes for the keyboard) and the visual viewport's (a browser that only draws a smaller window).
export const KEYBOARD_OPEN_RATIO = 0.8;

const NON_TEXT_INPUT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** a field a soft keyboard opens for */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT.has(el.type) && !el.readOnly && !el.disabled;
  return el instanceof HTMLElement && el.isContentEditable === true;
}

/** the decision, pure: `rest` = the visible height before the keyboard · `now` = the visible height now */
export function keyboardOpen(rest: number, now: number, focused: boolean): boolean {
  return focused === true && rest > 0 && now > 0 && now < rest * KEYBOARD_OPEN_RATIO;
}

/**
 * Watches the window and tells `onChange(open)` when the answer changes (never twice the same). Returns the stop. `rest` only grows while nothing is typed in (a keyboard that is going away has not given the height back
 * yet when the field loses its focus — it must not become the new «rest»), and starts over when the width changes (a turned phone).
 */
export function watchKeyboardOpen(win: Window, doc: Document, onChange: (open: boolean) => void): () => void {
  const visible = () => Math.min(win.innerHeight, win.visualViewport?.height ?? win.innerHeight);
  let rest = visible();
  let width = win.innerWidth;
  let open = false;
  const update = () => {
    const focused = isTextField(doc.activeElement);
    const now = visible();
    if (win.innerWidth !== width) { width = win.innerWidth; rest = now; } // turned: this is the new rest
    else if (!focused) rest = Math.max(rest, now);
    const next = keyboardOpen(rest, now, focused);
    if (next !== open) { open = next; onChange(open); }
  };
  // a focus moves in two steps (the old field's focusout, then the new one's focusin) — the answer is read once it has settled
  let settle: ReturnType<typeof setTimeout> | undefined;
  const later = () => { if (settle) clearTimeout(settle); settle = setTimeout(update, 0); };
  win.addEventListener('resize', update);
  win.visualViewport?.addEventListener('resize', update);
  doc.addEventListener('focusin', later);
  doc.addEventListener('focusout', later);
  update();
  return () => {
    if (settle) clearTimeout(settle);
    win.removeEventListener('resize', update);
    win.visualViewport?.removeEventListener('resize', update);
    doc.removeEventListener('focusin', later);
    doc.removeEventListener('focusout', later);
    if (open) onChange(false);
  };
}
