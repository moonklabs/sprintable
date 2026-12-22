'use client';

/**
 * story 5215 — a picture made small enough for the second computer's road (one request holds it), in the window itself.
 *
 * The picture is ALWAYS drawn again, even when the file is small already: what a camera writes beside it (the place, the time, the camera) is not in what comes out, and it stands the way the camera was held.
 * A PNG stays a PNG when that fits (a screenshot keeps its sharp letters); everything else, and a PNG that does not fit, becomes a JPEG on white. The first of the steps that fits is taken, the best looking first.
 * It never answers with something over the limit, and never with the file as it was: what cannot be done is said (`ShrinkError`).
 */
export const PICTURE_EDGES = [2048, 1568, 1024] as const;
export const PICTURE_QUALITIES = [0.85, 0.7, 0.55] as const;

export class ShrinkError extends Error {
  /** `decode`: not a picture this browser can read (an iPhone's HEIC in Chrome, a damaged file) · `size`: still over the limit after the last step */
  constructor(readonly kind: 'decode' | 'size') {
    super(kind);
    this.name = 'ShrinkError';
  }
}

export async function shrinkPicture(file: File, maxBytes: number): Promise<File> {
  let picture: ImageBitmap;
  try { picture = await createImageBitmap(file); } catch { throw new ShrinkError('decode'); }
  try {
    const base = file.name.replace(/\.[^.]+$/, '') || 'picture';
    let lastEdge = 0;
    for (const most of PICTURE_EDGES) {
      const edge = Math.min(most, Math.max(picture.width, picture.height)); // never made larger
      if (edge === lastEdge) continue; // a small picture: the same size again would give the same bytes
      lastEdge = edge;
      const scale = edge / Math.max(picture.width, picture.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      const pen = canvas.getContext('2d');
      if (!pen) throw new ShrinkError('decode');
      const as = (type: string, quality?: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));
      pen.imageSmoothingQuality = 'high';
      pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
      if (file.type === 'image/png') {
        const png = await as('image/png');
        if (png && png.size <= maxBytes) return new File([png], `${base}.png`, { type: 'image/png' });
      }
      pen.globalCompositeOperation = 'destination-over'; // white BEHIND what is drawn: a JPEG has no see-through, and would turn it black
      pen.fillStyle = 'white';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      for (const quality of PICTURE_QUALITIES) {
        const jpeg = await as('image/jpeg', quality);
        if (jpeg && jpeg.size <= maxBytes) return new File([jpeg], `${base}.jpg`, { type: 'image/jpeg' });
      }
    }
    throw new ShrinkError('size');
  } finally { picture.close(); }
}
