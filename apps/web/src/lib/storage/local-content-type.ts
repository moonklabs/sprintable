// story 5170 — the type a local-storage object is served with.
//
// The cloud services keep the type the uploader declared next to the object and answer with it. The local disk keeps only the bytes, so until now every signed read came back
// `application/octet-stream` (a picture would not open, a PDF would not open in the browser) and the stored type read as «none» — which makes the read address `attachment` too
// (`sign-disposition.ts`). A file moved from a cloud bucket has no stored type either, so the type cannot depend on something written at upload: it is derived from the object's
// own file name, from an ALLOW list of types that are safe to draw. Everything not on the list (an html or svg or xml file, an unknown or missing extension, a name with no dot)
// is `application/octet-stream` — the same «cannot tell» answer as before — and is never made into a type a browser would run from our origin.
const LOCAL_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  // markdown: agents upload it often (dev holds many). It is served as PLAIN TEXT — `text/markdown` is not a type a browser draws, and plain text with `nosniff` has no way to run anything.
  md: 'text/plain; charset=utf-8',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

export const LOCAL_UNKNOWN_TYPE = 'application/octet-stream';

/** the safe type for an object path judged by its last name's extension, or null when it is not on the list */
export function localKnownContentType(objectPath: string): string | null {
  const name = objectPath.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return LOCAL_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** what a signed read answers with: the safe type, or `application/octet-stream` */
export function localServedContentType(objectPath: string): string {
  return localKnownContentType(objectPath) ?? LOCAL_UNKNOWN_TYPE;
}
