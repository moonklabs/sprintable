import { FileSendError, sendFile, type StoredFile } from './file-pieces';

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

/** would the message, with what its files add, still go in one request? Asked BEFORE a file is sent. */
export function bodyWithFilesFit(content: string, mentionedIds: string[], names: string[]): boolean {
  const body = JSON.stringify({ content, mentioned_ids: mentionedIds, attachments: names.map((name) => ({ name: name.slice(0, NAME_SHOWN_CHARS), w: FILE_WORDS })), e: ENVELOPE });
  return new TextEncoder().encode(body).length <= MESSAGE_BODY_CAP;
}

export type FileTrouble = 'main_too_old' | 'empty' | 'too_large' | 'day_limit' | 'failed';

export function fileTrouble(e: unknown): FileTrouble {
  return e instanceof FileSendError ? e.kind : 'failed';
}

/** one file, as it is, sent in pieces. It keeps the person's name and kind for it. */
export async function sendPairedFile(conversationId: string, file: File, options: { signal: AbortSignal; onProgress: (part: number) => void }): Promise<StoredFile> {
  options.onProgress(0);
  options.signal.throwIfAborted();
  return sendFile(conversationId, file, options);
}
