// story 5148: the composer reads «the soft keyboard is up» from the attribute the watcher sets on <html> (lib/keyboard-open.ts) — one source, no second detector
export const KEYBOARD_OPEN_ATTR = 'data-keyboard-open';
export function getKeyboardOpen(): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute(KEYBOARD_OPEN_ATTR);
}
export function subscribeKeyboardOpen(onChange: () => void): () => void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => undefined;
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: [KEYBOARD_OPEN_ATTR] });
  return () => mo.disconnect();
}
