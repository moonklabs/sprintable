/** story 5232 C — the words between the page and the app that saves a received file (the app's side is `desktop-electron` / the phone's; the page's is attachment-pieces.ts). One place holds the numbers and the shapes. */
import { ATTACHMENT_MAX_BYTES } from '@/lib/attachment-limit';

/** a piece of the original bytes — the same number as the server's `PIECE_BYTES` (backend/app/services/chat_attachment_service.py): a file of 100 MB is 147 pieces, each answer under the 1 MiB of an answer */
export const PIECE_BYTES = 700 * 1024;

/** the most a file may be: the main computer's own 100 MB (backend `HUMAN_ATTACHMENT_MAX_BYTES`) — a page never takes a file that says it is more, whatever the answer claims */
export const FILE_MAX_BYTES = ATTACHMENT_MAX_BYTES; // (story 5263: the one place of the attachment limit — src/lib/attachment-limit.ts; the app's own `received-files.ts` keeps its mirror, pinned by the app's tests)

/** what piece 0 tells about the whole file */
export interface PieceAnswer { name: string; contentType: string; size: number; of: number; sum: string }

export type Why = 'not_available' | 'too_large' | 'failed' | 'bad_sum';
export type Result = { ok: true; id: string; name: string; contentType: string; size: number; openable: boolean } | { ok: false; why: Why };

/** the app's side of a received file. It writes where the app chooses (never a path of the sender), makes the sha256 of the joined bytes and compares it with `sum`; `finish` says `bad_sum` and has deleted the file when they differ. */
export interface Saver {
  begin(id: string, file: PieceAnswer): Promise<void>;
  piece(id: string, n: number, bytes: Uint8Array): Promise<void>;
  /** `openable`: the app's own judgement that the file may be opened by the system (a safe kind by its name AND by its bytes) — otherwise the person is only offered «show in folder» */
  finish(id: string): Promise<{ ok: true; openable: boolean } | { ok: false; why: 'bad_sum' | 'failed' }>;
  /** drop whatever the app holds for this id — a file half received or one that is finished and not yet opened */
  abort(id: string): Promise<void>;
  /** the person pressed «open» — refused (false) for a file that is not openable */
  open(id: string): Promise<boolean>;
  /** the person pressed «show in folder» */
  reveal(id: string): Promise<void>;
}

/** the name under which the app's preload hands the page its saver (none on a screen whose app cannot save: the page then keeps its line «on the main computer») */
export const SAVER_MARK = '__sprintableFiles';

export type ReceivedFile = Extract<Result, { ok: true }>;
