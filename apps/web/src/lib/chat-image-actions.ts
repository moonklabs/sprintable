'use client';

/**
 * story 5073 — copy a chat picture to the clipboard / save it as a file, from the picture's ORIGINAL (the storage service's signed link), never from the thumbnail the screen draws.
 *
 * Measured facts this is built on (real Chromium · `~/.sprintable-shared/mirko/5073/probe-download-copy.json`):
 *  · `<a download="name.png" href=signed-link>` to another origin is IGNORED (the browser navigates to the picture) — so a save fetches the bytes and downloads a local blob under the ORIGINAL name
 *  · the bucket answers the app's origins with `access-control-allow-origin` (live check on the dev bucket) → the page may `fetch` a signed link
 *  · the clipboard takes `image/png` only: a JPEG · WebP · GIF is redrawn on a canvas and written as PNG (a GIF gives its first frame); a file that cannot be read as a picture fails with a decode error
 *  · the screen's own `<img>` is a `/_next/image` thumbnail (resized · re-compressed) — copying that would paste a small copy
 * A signed link lives 5 minutes: a fetch that fails is retried ONCE with a freshly signed link.
 */
import { fetchWithAuth } from '@/lib/db/client';

export type ImageActionErrorKind =
  /** the signing road refused or failed (no access · the server down) */
  | 'sign'
  /** the bytes could not be fetched (an expired link that a new signing did not fix · the network · no CORS) */
  | 'fetch'
  /** the file is not a picture this browser can read */
  | 'decode'
  /** this window has no clipboard that takes a picture */
  | 'clipboard';

export class ImageActionError extends Error {
  constructor(readonly kind: ImageActionErrorKind, message?: string) {
    super(message ?? kind);
    this.name = 'ImageActionError';
  }
}

/** where a picture lives: its room or its story (what the signing road needs next to the stored link) */
export interface ImageScope {
  conversationId?: string;
  storyId?: string;
}

/** a freshly signed read link for a stored attachment (the same road the picture frame and the lightbox use) */
export async function signAttachmentUrl(storedUrl: string, scope: ImageScope): Promise<string> {
  const params = new URLSearchParams({ path: storedUrl });
  if (scope.conversationId) params.set('conversation_id', scope.conversationId);
  else if (scope.storyId) params.set('story_id', scope.storyId);
  let res: Response;
  try {
    res = await fetchWithAuth(`/api/attachments/sign?${params.toString()}`);
  } catch {
    throw new ImageActionError('sign');
  }
  if (!res.ok) throw new ImageActionError('sign');
  const json = (await res.json().catch(() => null)) as { data?: { url?: string } } | null;
  const url = json?.data?.url;
  if (!url) throw new ImageActionError('sign');
  return url;
}

async function fetchBlob(url: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new ImageActionError('fetch');
  }
  if (!res.ok) throw new ImageActionError('fetch');
  try {
    return await res.blob(); // (a body stream that resets after the headers is a failed fetch too — it takes the same one re-signing)
  } catch {
    throw new ImageActionError('fetch');
  }
}

/** the picture's bytes: from the link the screen already holds (if any), and — when that fails — once more from a link signed just now */
export async function fetchImageBlob(storedUrl: string, scope: ImageScope, knownSignedUrl?: string | null): Promise<Blob> {
  if (knownSignedUrl) {
    try {
      return await fetchBlob(knownSignedUrl);
    } catch (e) {
      if (!(e instanceof ImageActionError) || e.kind !== 'fetch') throw e;
      // an expired (or refused) link: sign again below
    }
  }
  const fresh = await signAttachmentUrl(storedUrl, scope);
  return fetchBlob(fresh);
}

/** the clipboard takes PNG: every file is first READ as a picture (a file that is not one fails here with «decode», whatever type it declares); a PNG then passes through as its own bytes, anything else is redrawn on a canvas (a GIF: its first frame) */
export async function blobToPng(blob: Blob): Promise<Blob> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    if (blob.type === 'image/png') return blob;
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('canvas gave no png');
    return png;
  } catch {
    throw new ImageActionError('decode');
  } finally {
    bitmap?.close?.(); // (the decoded picture is native memory: let it go on every road out, a failed draw too)
  }
}

/** the file name a save uses: the attachment's own name; when it has no extension one is added from the picture's type; with no name at all, the stored link's last part without the upload's id prefix */
export function imageFileName(name: string | undefined, storedUrl: string, type: string): string {
  const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/bmp': 'bmp' };
  const last = decodeURIComponent((storedUrl.split('?')[0] ?? '').split('/').pop() ?? '');
  const fromLink = last.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, '');
  const base = (name && name.trim()) || fromLink || 'image';
  if (/\.[A-Za-z0-9]{2,5}$/.test(base)) return base;
  const ext = EXT[type];
  return ext ? `${base}.${ext}` : base;
}

/**
 * Copy the picture. The clipboard item is made at once with a PROMISE of the PNG (the fetch and the conversion happen inside it): a browser that wants the write to start inside the
 * person's click (Safari) accepts that, and the others do not care.
 */
export async function copyImageToClipboard(storedUrl: string, scope: ImageScope, knownSignedUrl?: string | null): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new ImageActionError('clipboard');
  let inner: ImageActionError | null = null;
  const png = (async () => {
    try {
      return await blobToPng(await fetchImageBlob(storedUrl, scope, knownSignedUrl));
    } catch (e) {
      inner = e instanceof ImageActionError ? e : new ImageActionError('fetch');
      throw inner;
    }
  })();
  png.catch(() => {}); // (the rejection is reported through the write below)
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch {
    throw inner ?? new ImageActionError('clipboard');
  }
}

/** Save the picture as a file under its own name: the bytes are fetched and downloaded from a local blob (a link to another origin would only open the picture in the tab) */
export async function saveImageAsFile(storedUrl: string, scope: ImageScope, name: string | undefined, knownSignedUrl?: string | null): Promise<string> {
  const blob = await fetchImageBlob(storedUrl, scope, knownSignedUrl);
  const fileName = imageFileName(name, storedUrl, blob.type);
  const href = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // the download has started by the time the click returns; the blob is let go a moment later
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  }
  return fileName;
}
