import { describe, expect, it } from 'vitest';
import { localKnownContentType, localServedContentType } from './local-content-type';
import { isSafeInlineType } from './sign-disposition';

// story 5170 — the allow list behind the local disk's content type.
describe('local-content-type', () => {
  it.each([
    ['a/b/x.png', 'image/png'], ['x.jpeg', 'image/jpeg'], ['x.PDF', 'application/pdf'], ['u-n.txt', 'text/plain; charset=utf-8'], ['README.md', 'text/plain; charset=utf-8'], ['x.webm', 'video/webm'],
  ])('%s → %s', (path, want) => {
    expect(localKnownContentType(path)).toBe(want);
    expect(localServedContentType(path)).toBe(want);
  });

  it.each(['x.html', 'x.htm', 'x.svg', 'x.xml', 'x.xhtml', 'x.js', 'x.json', 'x.css', 'x.shtml', 'noext', 'x.', '.png', 'dir.png/file', 'a.png/'])(
    '%s → not on the list → octet-stream',
    (path) => {
      expect(localKnownContentType(path)).toBeNull();
      expect(localServedContentType(path)).toBe('application/octet-stream');
    },
  );

  it('every type on the list is one the inline rule already trusts (nothing here can be opened as a script-capable document)', () => {
    for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'pdf', 'txt', 'md', 'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'mov']) {
      expect(isSafeInlineType(localKnownContentType(`x.${ext}`)), ext).toBe(true);
    }
  });
});
