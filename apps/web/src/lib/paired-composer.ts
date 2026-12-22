import { PICTURE_MAX_BYTES, PictureSendError, sendPicture, type StoredPicture } from './picture-pieces';
import { ShrinkError, shrinkPicture } from './shrink-picture';

/** story 5215 — what the message box of a second computer's page needs for pictures (contract §4 · §6 · §7) */
export const PICTURES_PER_MESSAGE = 4; // backend/app/services/paired_picture.py PICTURES_PER_MESSAGE
/** the most one message's request body may weigh on the way to the main computer (contracts/wp-gateway-allow-v1.json, the message row's `body_cap_bytes`) */
export const MESSAGE_BODY_CAP = 65_432;
/** what a picture adds beside its name: its place in storage and the words round it, counted high (a place is ~200 characters) */
const PICTURE_WORDS = 'x'.repeat(420);
/** the nonce, the field names, a chosen delivery */
const ENVELOPE = 'x'.repeat(240);

/** would the message, with what its pictures add, still go in one request? Asked BEFORE a picture is sent. */
export function bodyWithPicturesFits(content: string, mentionedIds: string[], names: string[]): boolean {
  const body = JSON.stringify({ content, mentioned_ids: mentionedIds, attachments: names.map((name) => ({ name, w: PICTURE_WORDS })), e: ENVELOPE });
  return new TextEncoder().encode(body).length <= MESSAGE_BODY_CAP;
}

export type PictureTrouble = 'main_too_old' | 'cannot_open' | 'too_large' | 'day_limit' | 'failed';

export function pictureTrouble(e: unknown): PictureTrouble {
  if (e instanceof ShrinkError) return e.kind === 'size' ? 'too_large' : 'cannot_open';
  if (e instanceof PictureSendError) return e.kind === 'not_a_picture' ? 'cannot_open' : e.kind;
  return 'failed';
}

/** one picture, made small in the window and sent in pieces. It keeps the person's name for it. */
export async function sendPairedPicture(conversationId: string, file: File, options: { signal: AbortSignal; onProgress: (part: number) => void }): Promise<StoredPicture> {
  options.onProgress(0);
  const { signal } = options;
  signal.throwIfAborted();
  // (taken away while it is being made small: the box is free at once, whatever the browser is still doing with it)
  let onAbort = () => {};
  const taken = new Promise<never>((_, reject) => { onAbort = () => reject(signal.reason); signal.addEventListener('abort', onAbort, { once: true }); });
  const small = await Promise.race([shrinkPicture(file, PICTURE_MAX_BYTES), taken]).finally(() => signal.removeEventListener('abort', onAbort));
  const stored = await sendPicture(conversationId, small, options);
  return { ...stored, name: small.name };
}
