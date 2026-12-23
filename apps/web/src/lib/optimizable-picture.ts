/**
 * story 5215 — which picture addresses `next/image` can make a small copy of. Every other address must be drawn as it is (`unoptimized`), or the picture never appears.
 *
 * A stored picture is drawn from a signed link, and where the link leads depends on the storage: Google's (the hosted product) is on the optimizer's list in next.config.ts. A server that keeps its own files
 * signs `/api/storage/local/…?exp=…&sig=…`, and the optimizer answers 400 to it: a local address with a query is not on its list. Listing it would not help there: the optimizer reads the picture through a request of
 * its own, which the own server's Host check refuses. An S3-compatible storage has a host the build cannot know. For both the signed link itself is right: same picture, same signature check, only not made smaller.
 *
 * The list is the same as `images.remotePatterns` in next.config.ts — optimizable-picture.test.ts asks Next's own matcher and fails when the two differ.
 */
export const OPTIMIZED_PICTURE_HOSTS: readonly string[] = ['storage.googleapis.com'];

export function canOptimizePicture(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false; // an address on this server (`/api/…`)
  }
  return url.protocol === 'https:' && OPTIMIZED_PICTURE_HOSTS.includes(url.hostname);
}
