import { cutName, FileSendError, NO_NAME, OLD_MAIN_FILE_MAX_BYTES, sendFile, type StoredFile } from './file-pieces';
import { ShrinkError, shrinkPicture } from './shrink-picture';

/** story 5232 (5215 for pictures) — what the message box of a second computer's page needs for files (contract §4 · §6 · §7) */
export const FILES_PER_MESSAGE = 10; // the main computer's own: backend/app/routers/conversations.py `_MAX_ATTACHMENTS` (and services/paired_file.py FILES_PER_MESSAGE)
/** the most one message's request body may weigh on the way to the main computer (contracts/wp-gateway-allow-v1.json, the message row's `body_cap_bytes`) */
export const MESSAGE_BODY_CAP = 65_432;
/** what a file adds beside its name, counted for the worst the server can write: a place in storage (≤ 300 characters), a kind (≤ 255), the size, the picture's width and height and the field names */
const FILE_WORDS = 'x'.repeat(700);
/** the nonce, the field names, a chosen delivery */
const ENVELOPE = 'x'.repeat(240);
/** a name is shown at most this long (the server cuts it so — backend/app/services/paired_file.py shown_name) */
const NAME_SHOWN_CHARS = 255;
/** a kind is the shape of a media type (at most 253 characters), else the file goes as a generic one — what the server keeps (backend/app/services/paired_file.py shown_type) */
const MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;

/** would the message, with what its files add, still go in one request? Asked BEFORE a file is sent. */
export function bodyWithFilesFit(content: string, mentionedIds: string[], names: string[]): boolean {
  const body = JSON.stringify({ content, mentioned_ids: mentionedIds, attachments: names.map((name) => ({ name: cutName(name || NO_NAME, NAME_SHOWN_CHARS), w: FILE_WORDS })), e: ENVELOPE });
  return new TextEncoder().encode(body).length <= MESSAGE_BODY_CAP;
}

export type FileTrouble = 'main_too_old' | 'empty' | 'too_large' | 'day_limit' | 'failed';

export function fileTrouble(e: unknown): FileTrouble {
  if (e instanceof FileSendError) return e.kind === 'old_main' ? 'main_too_old' : e.kind;
  return 'failed';
}

/** what the message says of a file: the person's own name and the kind their device gave it (the server makes both safe when it writes the message); the main computer's app does not know either */
const asTheyNamedIt = (stored: StoredFile, file: File): StoredFile => ({ ...stored, name: cutName(file.name || NO_NAME, NAME_SHOWN_CHARS), content_type: MEDIA_TYPE.test(file.type) ? file.type : 'application/octet-stream' });

/**
 * one file, as it is, sent in pieces. Not made smaller. A main computer whose app still knows only the pictures of story 5215 (the five keys, at most 750 KB) refuses a piece that names the file or is bigger: a picture is then
 * asked again the old way (a small one as it is, a bigger one made small, one try), anything else is told to wait for the app's update — the old way stays open while the devices are updated one after the other.
 */
export async function sendPairedFile(conversationId: string, file: File, options: { signal: AbortSignal; onProgress: (part: number) => void }): Promise<StoredFile> {
  options.onProgress(0);
  const { signal } = options;
  signal.throwIfAborted();
  try {
    return asTheyNamedIt(await sendFile(conversationId, file, options), file);
  } catch (e) {
    if (!(e instanceof FileSendError) || e.kind !== 'old_main') throw e;
    if (!file.type.startsWith('image/')) throw new FileSendError('main_too_old');
  }
  // (a main computer with the story 5215 app: pictures only, the five keys, at most 750 KB — a small one goes as it is, a bigger one is made small once)
  signal.throwIfAborted(); // (taken away between the first try and here: the listener below would never hear it)
  // (taken away while it is being made small: the box is free at once, whatever the browser is still doing with it)
  let onAbort = () => {};
  const taken = new Promise<never>((_, reject) => { onAbort = () => reject(signal.reason); signal.addEventListener('abort', onAbort, { once: true }); });
  let small: File = file;
  try {
    if (file.size > OLD_MAIN_FILE_MAX_BYTES) small = await Promise.race([shrinkPicture(file, OLD_MAIN_FILE_MAX_BYTES), taken]);
  } catch (e) {
    if (e instanceof ShrinkError) throw new FileSendError('main_too_old'); // (a picture this window cannot make small, a HEIC in Chrome: it waits for the app's update)
    throw e;
  } finally { signal.removeEventListener('abort', onAbort); }
  return asTheyNamedIt(await sendFile(conversationId, small, { ...options, plain: true }), small);
}
