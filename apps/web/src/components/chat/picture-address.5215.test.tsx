// @vitest-environment jsdom
//
// story 5215 — a picture on a server that keeps its own files never appeared: both picture parts asked `/_next/image` for a small copy of the signed link, and that answers 400 to a local address with a query.
// The REAL next/image is used here (the other tests of these parts replace it): what counts is the address the browser is told to read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { AttachmentImage } from './attachment-image';
import { ImageLightbox } from './image-lightbox';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LOCAL = '/api/storage/local/sprintable-memo-attachments/org/a/chat/b/p.jpg?exp=1&sig=x&disposition=inline';
const DIRECT: Array<[string, string]> = [
  ['its own files, a relative link', LOCAL],
  ['its own files, a link with the address', `http://127.0.0.1:53065${LOCAL}`],
  ['an S3-compatible storage', 'https://bucket.s3.us-east-1.amazonaws.com/p.jpg?X-Amz-Signature=x'],
];
const GOOGLE = 'https://storage.googleapis.com/sprintable-memo-attachments/p.jpg?X-Goog-Signature=x';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal('IntersectionObserver', undefined); // (the parts then read at once)
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', window.location.pathname);
});

const PARTS: Array<[string, React.ReactNode]> = [
  ['the picture in a message', <AttachmentImage key="a" storedUrl="p.jpg" conversationId="c" alt="사진" />],
  ['the picture in a message that opens large', <AttachmentImage key="b" storedUrl="p.jpg" conversationId="c" alt="사진" onOpen={() => {}} />],
  ['the picture in a story', <AttachmentImage key="c" storedUrl="p.jpg" storyId="s" alt="사진" />],
  ['the large view', <ImageLightbox key="d" items={[{ storedUrl: 'p.jpg', alt: '사진' }]} startIndex={0} conversationId="c" onClose={() => {}} />],
];

/** the whole address: next/image writes a picture's own full address back when the part listens for its failure */
const whole = (address: string) => new URL(address, window.location.href).href;

async function drawn(part: React.ReactNode, signed: string): Promise<{ src: string; srcset: string | null }> {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: { url: signed } }) })));
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{part}</NextIntlClientProvider>); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  const pictures = document.querySelectorAll('img');
  expect(pictures).toHaveLength(1);
  return { src: whole(pictures[0]!.getAttribute('src') ?? ''), srcset: pictures[0]!.getAttribute('srcset') };
}

describe.each(PARTS)('%s', (_name, part) => {
  it.each(DIRECT)('%s: the browser reads the signed link itself', async (_where, signed) => {
    expect(await drawn(part, signed)).toEqual({ src: whole(signed), srcset: null });
  });

  it('Google\'s storage: still a small copy', async () => {
    const { src, srcset } = await drawn(part, GOOGLE);
    const copy = `/_next/image?url=${encodeURIComponent(GOOGLE)}&w=`;
    expect(src.startsWith(whole(copy))).toBe(true);
    expect(srcset?.split(', ').every((one) => one.startsWith(copy))).toBe(true);
  });
});
